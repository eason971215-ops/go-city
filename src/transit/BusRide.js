import { lookColors } from '../game/Outfits.js';
import { randomLook, stopName, stopPoint } from '../jobs/BusJob.js';
import { createRandom } from '../utils/random.js';
import { BusTap } from './BusTap.js'; // [公車刷卡] 上下車用手機感應
import { Crowd } from './Crowd.js'; // [人流] 站牌等車、下車走掉的人

/**
 * [交通] 搭公車（玩家當乘客，信義區）。
 *
 * [公車逼卡] 2026-12-22 改成和真實世界一樣：
 * - 走到路邊的公車站牌按 E：等公車（不用先選目的地）。城市裡的一台公車（司機是 NPC）照路線開過來，
 *   路線是沿著路往前的好幾站（最多 MAX_STOPS 站）。剛好有公車開過來時按 E 可以揮手攔它。
 * - 公車每一站都會停：開門停 DWELL 秒，有人下車（從車門走到人行道再走掉）、站牌等車的人上車。
 * - 上車：公車停在站上時，在站牌按 E →「上車逼卡」，拿手機感應讀卡機扣一段票 $15（先扣現金，不夠扣存款）。
 * - 下車：公車停在站上時按 F →「下車逼卡」，坐超過 SEGMENT 站算兩段，再扣 $15；沒超過就是 $0（只逼卡記錄）。
 *   開車中按 F：按下車鈴，下一站停好就自動逼卡下車。坐到最後一站（終點站）一定要下車。
 * - 你下車以後公車照樣開完剩下的站（多人連線時每個人上下車的站不一樣），最後停到路邊。
 *
 * 公車的位置每一格畫面直接沿著路線擺好（不靠油門、方向盤），所以不會開歪；但不會停紅燈、不會讓行人。
 */

const CRUISE = 10; // 巡航速度（公尺/秒，時速 36 公里）
const ACCEL = 1.5; // 加速（公尺/秒²）
const BRAKE = 3; // 一般減速
const LANE = 1.9; // 開在道路中心線右邊多遠（公尺）
const DWELL = 15; // [公車逼卡] 每一站開門停多久（秒；真實世界大約 30 秒～1 分鐘，遊戲裡縮短）
const APPROACH_BACK = 110; // 公車從站牌後面多遠開過來（公尺）
const MAX_STOPS = 8;
const FARE = 15; // 一段票
const SEGMENT = 5; // 坐超過這麼多站算兩段
const LEAVE_DISTANCE = 90; // 開完最後一站再往前開多遠，停到路邊
const BOARD_NEAR = 9; // 離站牌多近才能上車（公尺）
const TAP_READ = 1.0; // 手機靠近讀卡機多久才嗶（秒）
const TAP_DONE = 2.1; // 嗶完再過多久上車／下車
const TAP_FAIL = 3.2; // 錢不夠的畫面留多久
const HAIL_NEAR = 9; // [公車刷卡] 離站牌多近才能攔車（公尺）
const HAIL_MIN = 22; // [公車刷卡] 路過的公車離站牌多遠以內才攔得到（太近來不及停）
const HAIL_MAX = 140;
const DOCK = 24; // [公車逼卡] 進站前這麼遠就開始靠向路邊，停好時車身和路緣平行（公尺）
const UNDOCK = 14; // 開出站時這麼遠才回到車道

export class BusRide {
  constructor(game) {
    this.game = game;
    this.rand = createRandom(4049);
    this.state = null; // null | 'approach'（開往第一站）| 'stop'（停在站上開門）| 'ride'（開往下一站）| 'leave'（開完了，停到路邊）
    this.onBoard = false; // [公車逼卡] 玩家在車上
    this.stopIdx = -1; // 現在停的／開往的站：−1 = 叫車的站，0… = legs[i].stop
    this.boardIdx = null; // 玩家在哪一站上車（算段數）
    this.tapping = null; // 'on' 上車逼卡 | 'off' 下車逼卡 | null
    this.bus = null;
    this._names = new Map();
    this._near = [];
    this.tap = new BusTap(); // [公車刷卡]
    this.hailable = null; // [公車刷卡] 現在攔得到的路過公車
    this._hailTimer = 0;
    this._hailTold = null;
    this.crowd = new Crowd(createRandom(9127)); // [人流]
    this.waiting = []; // 站牌旁邊等車的人
  }

  /** 玩家坐在這台公車上 */
  get riding() {
    return this.onBoard;
  }

  /** 現在停的（或開往的）站 */
  get currentStop() {
    return this.stopIdx < 0 ? this.from : this.legs?.[this.stopIdx]?.stop ?? null;
  }

  /** 開過來的公車還要幾秒到這一站（null：不會停這一站） */
  etaTo(stop) {
    if (!this.state || this.state === 'leave') return null;
    const idx = stop === this.from ? -1 : this.legs?.findIndex((leg) => leg.stop === stop);
    if (idx == null || (idx < -1) || (idx === -1 && stop !== this.from)) return null;
    if (idx < this.stopIdx || (idx === this.stopIdx && this.state === 'stop')) return idx === this.stopIdx ? 0 : null;
    let left = Math.max(0, (this.path?.total ?? 0) - (this.d ?? 0));
    for (let i = this.stopIdx + 1; i <= idx; i++) left += this.legs[i].length;
    return left / CRUISE + (idx - this.stopIdx) * DWELL * (this.state === 'stop' ? 1 : 0.9) + 3;
  }

  /** 站名（第一次用到才算） */
  nameOf(stop) {
    if (!this._names.has(stop)) this._names.set(stop, stopName(this.game.jobs, stop));
    return this._names.get(stop);
  }

  /** 站牌按 E：公車停在這裡 → 上車逼卡；不然叫一台公車（或揮手攔開過來的那台） */
  open(door) {
    const game = this.game;
    const jobs = game.jobs;
    const stop = door.busStop;
    if (this.tapping) return;
    if (this.state === 'stop' && this.currentStop === stop && !this.onBoard) {
      this._startTap('on');
      return;
    }
    if (this.state && this.state !== 'leave') {
      const eta = this.etaTo(stop);
      if (eta != null) game.hud.showToast(`公車大約 ${Math.max(1, Math.round(eta))} 秒後到「${this.nameOf(stop)}」，在站牌旁邊等`, 2400);
      else game.hud.showToast('城市裡的公車正在跑別的路線，等一下再叫', 2400);
      return;
    }
    if (jobs?.active) {
      game.hud.showToast('打工中不能搭公車（按 J 可以收工）', 2600);
      return;
    }
    if (game.life.spendable < FARE) {
      game.hud.showToast(`錢不夠：公車一段票 $${FARE}，你的現金＋存款只有 $${game.life.spendable}`, 3000);
      game.audio?.chime('fail');
      return;
    }
    const route = this._plan(stop);
    if (route.length === 0) {
      game.hud.showToast('這個站牌往前沒有別的站，換一個站牌試試', 2600);
      return;
    }
    this._call(stop, route, this._hailFor(stop));
  }

  /** 坐公車時按 F：停在站上 → 下車逼卡；開車中 → 按下車鈴（下一站停好自動逼卡下車）。回傳有沒有處理 */
  requestStop() {
    if (!this.onBoard || this.game.vehicle !== this.bus) return false;
    if (this.tapping) return true;
    if (this.state === 'stop') {
      this._startTap('off');
      return true;
    }
    if (!this.stopRequested) {
      this.stopRequested = true;
      const next = this.currentStop;
      this.game.hud.showToast(`叮咚！下車鈴響了，在「${this.nameOf(next)}」下車（停好會自動逼卡）`, 2400);
      this.game.audio?.chime('toggle');
    }
    return true;
  }

  /** 從這一站沿著路往前排 1～5 站 */
  _plan(from) {
    const jobs = this.game.jobs;
    const stops = jobs.busStops;
    const legs = [];
    let at = from;
    let dir = { x: from.tx, z: from.tz };
    const used = new Set([from]);
    for (let n = 0; n < MAX_STOPS; n++) {
      const a = stopPoint(jobs, at);
      const candidates = [];
      for (const stop of stops) {
        if (used.has(stop)) continue;
        const dx = stop.x - at.x;
        const dz = stop.z - at.z;
        const d = Math.hypot(dx, dz);
        if (d < 150 || d > 700) continue;
        if ((dx * dir.x + dz * dir.z) / d < 0.35) continue; // 往前
        if (stop.tx * dir.x + stop.tz * dir.z < -0.2) continue; // 同一個方向的站牌
        candidates.push({ stop, d });
      }
      candidates.sort((p, q) => p.d - q.d);
      let best = null;
      for (const { stop, d } of candidates.slice(0, 4)) {
        const b = stopPoint(jobs, stop);
        const path = jobs.router?.route(a.x, a.z, b.x, b.z, true, dir);
        if (!path || path.length < 2) continue;
        if (!arrivesAlong(path, stop)) continue; // [公車逼卡] 要順著那個站牌的車道方向開到（不能開到對面車道的站牌）
        const length = pathLength(path);
        if (length > Math.max(d * 1.7, d + 250)) continue;
        if (!best || length < best.length) best = { stop, path, length };
      }
      if (!best) break;
      legs.push(best);
      used.add(best.stop);
      dir = { x: best.stop.tx, z: best.stop.tz };
      at = best.stop;
    }
    return legs;
  }

  /** 叫車：借一台公車，從站牌後面開過來 */
  _call(stop, legs, hail = null) { // [公車逼卡] legs：這台公車接下來要停的站（不是玩家選的）
    const game = this.game;
    const jobs = game.jobs;
    const bus = hail ? this._take(hail.car) : this._takeBus(stop); // [公車刷卡] 攔車：就是開過來的那台
    if (!bus) {
      game.hud.showToast('現在城市裡沒有空的公車，等一下再試', 2800);
      return;
    }
    const at = stopPoint(jobs, stop);
    const start = hail ? { x: bus.position.x, z: bus.position.z } : this._behind(stop);
    const dir = hail ? { x: bus.fx, z: bus.fz } : { x: stop.tx, z: stop.tz };
    const approach = jobs.router?.route(start.x, start.z, at.x, at.z, true, dir);
    if (!approach) {
      game.hud.showToast('公車找不到路開過來，換一個站牌試試', 2800);
      return;
    }
    this.bus = bus;
    this.from = stop;
    this.legs = legs;
    this.stopIdx = -1;
    this.onBoard = false;
    this.boardIdx = null;
    this.to = legs[legs.length - 1].stop; // 這一趟的終點站
    this.speed = 0;
    this.timer = 0;
    this.stopRequested = false;
    this._setPath(approach, start, at, null, stop); // [公車逼卡] 靠站停好
    if (hail) {
      this.yaw = bus.yaw; // [公車刷卡] 攔下來的公車：接著原本的方向和速度慢慢停進站
      this.speed = Math.min(CRUISE, Math.abs(bus.forwardSpeed));
    }
    this.hailable = null;
    this.state = 'approach';
    // 車上的司機和乘客
    const cabin = jobs.busCabin;
    cabin.attach(bus);
    cabin.driverColors = randomLook(this.rand);
    this.riders = [];
    for (let i = this.rand.int(2, 7); i > 0; i--) this._riderOn();
    this._spawnWaiting(stop, this.rand.int(0, 2));
    const eta = Math.round(this.path.total / CRUISE + 4);
    const head = `GO 公車市區線・往「${this.nameOf(this.to)}」`;
    if (hail) game.hud.showToast(`你揮手攔車，公車要靠站了（${head}）｜停好後按 E 逼卡上車`, 3600); // [公車刷卡]
    else game.hud.showToast(`公車大約 ${eta} 秒後進站（${head}）｜停好後在站牌按 E 逼卡上車`, 3600);
    game.audio?.chime('start');
  }

  /** 從城市裡找一台公車（優先找離玩家遠的），不再讓車流管 */
  _takeBus(stop) {
    const game = this.game;
    const { vehicles, traffic } = game;
    const list = vehicles.cars.filter((car) => car.type === 'bus' && car !== game.vehicle && car.pool !== 'owned' && (!car.driven || car.ai));
    if (list.length === 0) return null;
    list.sort((a, b) => far(b) - far(a));
    function far(car) {
      const d = Math.hypot(car.position.x - stop.x, car.position.z - stop.z);
      return Math.min(d, 600) + (car.ai ? 0 : 100);
    }
    return this._take(list[0]);
  }

  /** 把這台公車從車流拿過來（[公車刷卡] 攔車也用） */
  _take(car) {
    const { traffic } = this.game;
    if (!car || car === this.game.vehicle) return null;
    if (car.pool === 'traffic') {
      traffic.release(car);
      const index = traffic.cars.indexOf(car);
      if (index >= 0) traffic.cars.splice(index, 1);
      car.pool = 'parked';
    }
    car.lost = false;
    Object.assign(car.controls, { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: false });
    car.wake();
    return car;
  }

  /** 站牌後面（公車開過來的方向）路上的一點 */
  _behind(stop) {
    const line = stop.edge.line;
    const t = line.at(stop.s);
    const forward = t.tx * stop.tx + t.tz * stop.tz > 0;
    const s = forward ? stop.s - APPROACH_BACK : stop.s + APPROACH_BACK;
    if (s > 0 && s < line.length) {
      const p = line.at(s);
      return { x: p.x, z: p.z };
    }
    return { x: stop.x - stop.tx * APPROACH_BACK, z: stop.z - stop.tz * APPROACH_BACK };
  }

  /** 路線（道路中心線）往右偏到車道上；第一點、最後一點用真正的起點、終點（站牌前） */
  /** fromStop／toStop：[公車逼卡] 從站牌開出去、開進站牌：最後（最前）一段改成和路緣平行，車頭不會插進人行道 */
  _setPath(points, start, end, fromStop = null, toStop = null) {
    const pts = points.map(([x, z]) => ({ x, z }));
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const l = Math.hypot(dx, dz) || 1;
      // 右邊 = (−tz, tx)
      out.push({ x: pts[i].x - (dz / l) * LANE, z: pts[i].z + (dx / l) * LANE });
    }
    if (start) out[0] = { x: start.x, z: start.z };
    if (end) out[out.length - 1] = { x: end.x, z: end.z };
    if (end && toStop) {
      // 進站：把最後 DOCK 公尺換成「先切到路邊的車道，再直直地停到站牌前」
      const tx = toStop.tx;
      const tz = toStop.tz;
      while (out.length > 2 && (out[out.length - 2].x - end.x) * tx + (out[out.length - 2].z - end.z) * tz > -(DOCK + 14)) out.splice(out.length - 2, 1);
      out.splice(out.length - 1, 0, { x: end.x - tx * DOCK, z: end.z - tz * DOCK }, { x: end.x - tx * 8, z: end.z - tz * 8 });
    }
    if (start && fromStop) {
      // 出站：先直直地往前開一段，再切回車道
      const tx = fromStop.tx;
      const tz = fromStop.tz;
      while (out.length > 2 && (out[1].x - start.x) * tx + (out[1].z - start.z) * tz < UNDOCK + 10) out.splice(1, 1);
      out.splice(1, 0, { x: start.x + tx * 4, z: start.z + tz * 4 }, { x: start.x + tx * UNDOCK * 0.6, z: start.z + tz * UNDOCK * 0.6 });
    }
    // 去掉太近的點，算累計長度
    const clean = [out[0]];
    for (const p of out.slice(1)) {
      const q = clean[clean.length - 1];
      if (Math.hypot(p.x - q.x, p.z - q.z) > 0.8) clean.push(p);
    }
    if (clean.length < 2) clean.push({ x: clean[0].x + 0.5, z: clean[0].z });
    const cum = [0];
    for (let i = 1; i < clean.length; i++) cum.push(cum[i - 1] + Math.hypot(clean[i].x - clean[i - 1].x, clean[i].z - clean[i - 1].z));
    this.path = { pts: clean, cum, total: cum[cum.length - 1] };
    this.d = 0;
    const p0 = clean[0];
    const p1 = clean[1];
    this.yaw = Math.atan2(-(p1.x - p0.x), -(p1.z - p0.z));
    this._place(0);
  }

  _pointAt(d) {
    const { pts, cum, total } = this.path;
    d = Math.max(0, Math.min(total, d));
    let i = 0;
    while (i < pts.length - 2 && cum[i + 1] < d) i++;
    const seg = cum[i + 1] - cum[i] || 1;
    const t = (d - cum[i]) / seg;
    return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, z: pts[i].z + (pts[i + 1].z - pts[i].z) * t };
  }

  update(dt) {
    this.crowd.update(dt); // [人流]
    if (!this.state) {
      this._scanHail(dt); // [公車刷卡]
      return;
    }
    const game = this.game;
    const bus = this.bus;
    const cabin = game.jobs.busCabin;
    if (!bus || (game.jobs.active && !this.onBoard)) {
      this._end();
      return;
    }
    cabin.update(dt);
    bus.noBoard = !this.onBoard; // [公車逼卡] 沒逼卡不能按 F 直接坐上去
    this._promptTimer = (this._promptTimer ?? 0) - dt;
    if (this._promptTimer <= 0) {
      this._promptTimer = 0.5;
      if (game._prompt?.startsWith('door:')) game._prompt = null; // 站牌提示（幾秒後進站／上車逼卡）重畫
    }
    if (this.onBoard && !(game.mode === 'driving' && game.vehicle === bus) && !game._transition) {
      // 玩家自己離開了（例如被送醫）
      this.onBoard = false;
      if (this.seat) cabin.leave(this.seat);
      this.seat = null;
    }
    if (this.tapping) this._updateTap(dt);

    if (this.state === 'approach' || this.state === 'ride') {
      if (this._drive(dt)) this._arrive();
    } else if (this.state === 'stop') {
      this._hold(dt);
      this.timer += dt;
      const last = this.stopIdx >= this.legs.length - 1;
      if (this.onBoard && last && !this.tapping && this.timer > 2.5) this._startTap('off'); // 終點站：一定要下車
      if (this.timer >= DWELL && !this.tapping && !(this.onBoard && last)) {
        if (last) this._leave();
        else this._nextLeg();
      }
    } else if (this.state === 'leave') {
      if (this._drive(dt)) {
        // 停在路邊，之後就是一台普通停著的車
        bus.vx = 0;
        bus.vz = 0;
        bus.setHome();
        this._end();
      }
    }
  }

  /** [公車逼卡] 到站：開門、有人下車、等車的人上車 */
  _arrive() {
    const game = this.game;
    const stop = this.currentStop;
    this.state = 'stop';
    this.timer = 0;
    game.audio?.door?.();
    const last = this.stopIdx >= this.legs.length - 1;
    if (this.stopIdx >= 0) this._shuffleRiders(last);
    this._boardWaiting(stop);
    if (this.onBoard) {
      if (this.stopRequested || last) {
        game.hud.showToast(last ? `「${this.nameOf(stop)}」到了，終點站，請逼卡下車` : `「${this.nameOf(stop)}」到了，逼卡下車`, 2600);
        this.stopRequested = false;
        this._startTap('off');
      } else game.hud.showToast(`「${this.nameOf(stop)}」到了｜要下車按 F（逼卡下車），${DWELL} 秒後關門`, 3000);
    } else if (this.stopIdx === -1) {
      game.hud.showToast(`公車進站了！走到站牌按 E 逼卡上車（${DWELL} 秒後開走）`, 3200);
      game.audio?.chime('checkpoint');
    }
  }

  /** 沿著路線往前開；開到終點（停好）回傳 true */
  _drive(dt) {
    const bus = this.bus;
    const game = this.game;
    const { total } = this.path;
    const left = total - this.d;
    // 目標速度：彎道、快到站、前面有車都要慢下來
    let target = CRUISE;
    const here = this._pointAt(this.d);
    const ahead = this._pointAt(this.d + 14);
    const ahead2 = this._pointAt(this.d + 28);
    const turn = Math.abs(angleDiff(Math.atan2(ahead.x - here.x, ahead.z - here.z), Math.atan2(ahead2.x - ahead.x, ahead2.z - ahead.z)));
    if (turn > 0.6) target = 4;
    else if (turn > 0.3) target = 6.5;
    target = Math.min(target, Math.sqrt(Math.max(0, 2 * BRAKE * 0.8 * (left - 0.3))) + 0.4);
    // 前面有車：跟著停；停了 3 秒還過不去（例如路口的車在等公車先走），就慢慢開過去
    const clear = this._clearance(bus);
    if (clear < 0.5 && this.speed < 0.5) this._stuck = (this._stuck ?? 0) + dt;
    else if (clear >= 0.5) this._stuck = 0;
    target = Math.min(target, this._stuck > 3 ? 2.5 : clear);
    if (left < 0.6) target = 0;
    if (target > this.speed) this.speed = Math.min(target, this.speed + ACCEL * dt);
    else this.speed = Math.max(target, this.speed - Math.max(BRAKE, (this.speed - target) * 2) * dt);
    this.d = Math.min(total, this.d + this.speed * dt);
    this._place(dt);
    return this.d >= total - 0.6 && this.speed < 0.3;
  }

  /** 前面有車：越近開越慢 */
  _clearance(bus) {
    const game = this.game;
    const fx = bus.fx;
    const fz = bus.fz;
    const x = bus.position.x + fx * 10;
    const z = bus.position.z + fz * 10;
    let limit = CRUISE;
    for (const other of game.vehicles.query(x - 12, z - 12, x + 12, z + 12, this._near)) {
      if (other === bus) continue;
      const dx = other.position.x - bus.position.x;
      const dz = other.position.z - bus.position.z;
      const along = dx * fx + dz * fz;
      const side = Math.abs(dx * bus.rx + dz * bus.rz);
      if (along < bus.halfLength || along > 22 || side > 2.2) continue;
      const gap = along - bus.halfLength - other.halfLength;
      limit = Math.min(limit, Math.max(0, (gap - 2) * 0.7));
    }
    return limit;
  }

  /** 停著：每格畫面都擺回原位（玩家在車上按油門也不會動） */
  _hold() {
    this.speed = 0;
    this._place(0);
  }

  _place(dt) {
    const bus = this.bus;
    const game = this.game;
    const p = this._pointAt(this.d);
    const q = this._pointAt(this.d + 3);
    if (Math.hypot(q.x - p.x, q.z - p.z) > 0.05) {
      const want = Math.atan2(-(q.x - p.x), -(q.z - p.z));
      this.yaw += angleDiff(this.yaw, want) * Math.min(1, dt * 6 || 1);
    }
    bus.place(p.x, game.world.groundHeightAt(p.x, p.z), p.z, this.yaw);
    bus.followGround(game.vehicles.heightAt, 0, true);
    bus.vx = bus.fx * this.speed;
    bus.vz = bus.fz * this.speed;
    bus.wake();
    game.vehicles.refresh(bus);
  }

  /** 畫面暗下來時：玩家坐上公車 */
  _boardPlayer() {
    const game = this.game;
    const bus = this.bus;
    if (!bus || this.state !== 'stop') return;
    game._enterVehicle(bus, 'rear'); // [座位] 坐在後面的乘客座位（第一人稱從自己的位子看出去）
    if (game.view !== 'third') {
      game.view = 'third';
      game._applyView();
    }
    this.onBoard = true;
    this.boardIdx = this.stopIdx;
    this.stopRequested = false;
    this.seat = game.jobs.busCabin.board(lookColors(game.life.data) ?? {}, this.rand);
    game.life.addStat?.('busRides');
  }

  _nextLeg() {
    const game = this.game;
    this.stopIdx++;
    const leg = this.legs[this.stopIdx];
    const from = this.stopIdx === 0 ? this.from : this.legs[this.stopIdx - 1].stop;
    this._setPathKeepYaw(leg.path, stopPoint(game.jobs, from), stopPoint(game.jobs, leg.stop), from, leg.stop);
    this.state = 'ride';
    game.audio?.door?.();
    if (this.onBoard) {
      const last = this.stopIdx >= this.legs.length - 1;
      game.hud.showToast(last ? `下一站：「${this.nameOf(leg.stop)}」（終點站）` : `下一站：「${this.nameOf(leg.stop)}」｜按 F 按下車鈴`, 3000);
    }
  }

  _setPathKeepYaw(points, start, end, fromStop = null, toStop = null) {
    const yaw = this.yaw;
    this._setPath(points, start, end, fromStop, toStop);
    this.yaw = yaw;
    this._place(0);
  }

  /** [公車逼卡] 下車：玩家站到站牌旁邊，公車繼續開它的路線 */
  _alight() {
    const game = this.game;
    const stop = this.currentStop;
    const cabin = game.jobs.busCabin;
    if (this.seat) cabin.leave(this.seat);
    this.seat = null;
    this.onBoard = false;
    this.boardIdx = null;
    game._startTransition(() => {
      if (game.vehicle === this.bus) game._leaveVehicle();
      this._toCurb(stop);
      game.audio?.door();
    });
    game.hud.showToast(`在「${this.nameOf(stop)}」下車了`, 2400);
  }

  /** 玩家站到站牌旁邊的人行道上 */
  _toCurb(stop) {
    const game = this.game;
    const x = stop.x + stop.ox * 1.2;
    const z = stop.z + stop.oz * 1.2;
    const ground = game.world.groundHeightAt(x, z);
    const y = game.world.collision.topAt(x, z, ground + 1, ground);
    const yaw = Math.atan2(-stop.ox, -stop.oz);
    game.player.teleport({ x, y, z, yaw, pitch: game.view === 'third' ? -0.2 : 0 });
    game.character.setFacing(yaw);
    game._applyView();
  }

  /** 放乘客下車後往前開一段，停到路邊 */
  _leave() {
    const game = this.game;
    const bus = this.bus;
    const cabin = game.jobs.busCabin;
    if (this.seat) {
      cabin.leave(this.seat);
      this.seat = null;
    }
    if (!bus) {
      this._end();
      return;
    }
    const fx = bus.fx;
    const fz = bus.fz;
    const end = { x: bus.position.x + fx * LEAVE_DISTANCE + bus.rx * 1.2, z: bus.position.z + fz * LEAVE_DISTANCE + bus.rz * 1.2 };
    const path = game.jobs.router?.route(bus.position.x, bus.position.z, end.x, end.z, true, { x: fx, z: fz });
    if (!path) {
      this._end();
      return;
    }
    this._setPathKeepYaw(path, { x: bus.position.x, z: bus.position.z }, null);
    this.state = 'leave';
  }

  _end() {
    this._stopTap(); // [公車刷卡]
    if (this.bus) this.bus.noBoard = false;
    for (const w of this.waiting) this.crowd.remove(w);
    this.waiting.length = 0;
    this.onBoard = false;
    const cabin = this.game.jobs?.busCabin;
    if (cabin && this.bus && cabin.bus === this.bus) {
      cabin.driverColors = null;
      cabin.detach();
    }
    this.state = null;
    this.bus = null;
    this.seat = null;
  }

  // ---------- [公車逼卡] 上車、下車用手機感應 ----------

  /** kind：'on' 上車（扣一段票）| 'off' 下車（坐超過 SEGMENT 站再扣一段，不然 $0） */
  _startTap(kind) {
    const game = this.game;
    if (kind === 'on') {
      const p = game.player.position;
      const stop = this.currentStop;
      if (game.mode !== 'onFoot' || Math.hypot(p.x - stop.x, p.z - stop.z) > BOARD_NEAR) return;
      this.fare = FARE;
    } else {
      const ridden = this.stopIdx - (this.boardIdx ?? this.stopIdx);
      this.fare = ridden > SEGMENT ? FARE : 0;
    }
    this.tapping = kind;
    this.tapT = 0;
    this.paid = false;
    this.timer = Math.min(this.timer, DWELL - 3); // 逼卡的時候司機等你
    this.tap.show(this.fare, 'GO 公車');
    this.tap.title.textContent = kind === 'on' ? '上車逼卡：請把手機靠近讀卡機' : '下車逼卡：請把手機靠近讀卡機';
    if (kind === 'off') this.tap.detail.textContent = this.fare > 0 ? `坐了超過 ${SEGMENT} 站：第二段 $${FARE}` : `坐 ${SEGMENT} 站以內：一段票，下車不扣錢`;
    if (kind === 'on') {
      const v = game.player.velocity;
      v.x = 0;
      v.z = 0;
    }
  }

  _updateTap(dt) {
    const game = this.game;
    const life = game.life;
    this.tapT += dt;
    if (this.tapping === 'on' && this.paid !== true) {
      const v = game.player.velocity;
      v.x = 0;
      v.z = 0;
    }
    if (this.paid === false && this.tapT >= TAP_READ) {
      const cash = life.cash;
      if (this.fare === 0 || life.pay(this.fare)) {
        this.paid = true;
        this.tap.success(this.fare, Math.min(cash, this.fare), life);
        if (this.fare === 0) this.tap.title.textContent = '嗶！下車逼卡（不扣錢）';
        else this.tap.title.textContent = `嗶！${this.tapping === 'on' ? '上車' : '下車'}扣款 $${this.fare}`;
        game.audio?.chime('success');
        if (this.tapping === 'on') game.life.addStat?.('busFares');
      } else {
        this.paid = 'fail';
        this.tap.fail(this.fare, life);
        game.audio?.chime('fail');
        if (this.tapping === 'on') game.hud.showToast(`逼卡失敗：一段票 $${FARE}，現金加存款不夠，不能上車（去打工賺錢吧，按 J）`, 3600);
        else game.hud.showToast('餘額不足：司機讓你先下車，這次沒扣錢', 3000);
      }
    }
    if (this.tapT >= TAP_DONE && this.paid === true) {
      const kind = this.tapping;
      this._stopTap();
      if (kind === 'on') game._startTransition(() => this._boardPlayer());
      else this._alight();
    } else if (this.paid === 'fail' && this.tapT >= TAP_FAIL) {
      const kind = this.tapping;
      this._stopTap();
      if (kind === 'off') this._alight();
    }
  }

  _stopTap() {
    this.tapping = null;
    this.tap.hide();
  }

  /** 站在站牌旁邊時，每 0.4 秒找一次開過來的公車 */
  _scanHail(dt) {
    const game = this.game;
    this._hailTimer -= dt;
    if (this._hailTimer > 0) return;
    this._hailTimer = 0.4;
    const stop = game.mode === 'onFoot' && !game.interiors.active && !game.jobs.active ? game._nearbyDoor?.busStop : null;
    const p = game.player.position;
    const hail = stop && Math.hypot(p.x - stop.x, p.z - stop.z) < HAIL_NEAR ? this._hailFor(stop) : null;
    this.hailable = hail;
    if (hail && this._hailTold !== hail.car) {
      this._hailTold = hail.car;
      game.hud.showToast('有公車開過來了！按 E 揮手攔車', 2600);
    }
  }

  /** 正往這個站牌開過來的公車（路上 NPC 開的），回傳 { car, distance } 或 null */
  _hailFor(stop) {
    const game = this.game;
    let best = null;
    for (const car of game.vehicles.cars) {
      if (car.type !== 'bus' || !car.ai || car.pool !== 'traffic' || car === game.vehicle) continue;
      if (game.jobs?.busCabin?.bus === car) continue;
      const dx = stop.x - car.position.x;
      const dz = stop.z - car.position.z;
      const d = Math.hypot(dx, dz);
      if (d < HAIL_MIN || d > HAIL_MAX) continue;
      if (car.fx * stop.tx + car.fz * stop.tz < 0.75) continue; // 和站牌同一個方向
      const along = dx * car.fx + dz * car.fz;
      const side = Math.abs(dx * car.rx + dz * car.rz);
      if (along < d * 0.9 || side > 9) continue; // 站牌在車子正前方
      if (Math.abs(car.forwardSpeed) < 0.5 && d > 60) continue;
      if (!best || d < best.distance) best = { car, distance: d };
    }
    return best;
  }

  // ---------- 其他乘客 ----------

  _riderOn() {
    const seat = this.game.jobs.busCabin.board(randomLook(this.rand), this.rand);
    if (seat) this.riders.push(seat);
    return seat;
  }

  /** 公車前門、後門外面的人行道（世界座標） */
  _doorSpots() {
    const bus = this.bus;
    const half = bus.halfLength ?? 5.5;
    const at = (along, side) => ({ x: bus.position.x + bus.fx * along + bus.rx * side, z: bus.position.z + bus.fz * along + bus.rz * side });
    return { front: at(half - 1.4, 1.5), rear: at(-0.4, 1.5), frontOut: at(half - 1.4, 3.4), rearOut: at(-0.4, 3.4) };
  }

  /** [人流] 站牌旁邊等車的人 */
  _spawnWaiting(stop, n) {
    const game = this.game;
    for (let i = 0; i < n; i++) {
      const x = stop.x + stop.ox * 1.4 + stop.tx * this.rand.range(-3, 3);
      const z = stop.z + stop.oz * 1.4 + stop.tz * this.rand.range(-3, 3);
      const y = game.world.groundHeightAt(x, z) + 0.15;
      const w = this.crowd.add(game.scene, x, y, z, Math.atan2(stop.ox, stop.oz), randomLook(this.rand));
      w.data = { stop };
      this.waiting.push(w);
    }
  }

  /** [人流] 到站：等車的人走到前門上車 */
  _boardWaiting(stop) {
    const spots = this._doorSpots();
    for (const w of [...this.waiting]) {
      if (w.data.stop !== stop) continue;
      this.waiting.splice(this.waiting.indexOf(w), 1);
      w.walk([spots.frontOut, spots.front], {
        delay: 2.5 + this.rand.range(0, 2),
        onDone: (walker) => {
          this.crowd.remove(walker);
          this._riderOn();
        },
      });
    }
    // 下一站也先放幾個人在站牌等
    const next = this.legs?.[this.stopIdx + 1]?.stop;
    if (next && this.rand.chance(0.7)) this._spawnWaiting(next, this.rand.int(1, 2));
  }

  /** [人流] 到站：有人從後門下車，走到人行道再走掉 */
  _shuffleRiders(all = false) {
    const game = this.game;
    const cabin = game.jobs.busCabin;
    const spots = this._doorSpots();
    let k = 0;
    for (let i = this.riders.length - 1; i >= 0; i--) {
      if (!(all || this.rand.chance(0.35))) continue;
      const seat = this.riders[i];
      const colors = seat.colors;
      cabin.leave(seat);
      this.riders.splice(i, 1);
      const y = game.world.groundHeightAt(spots.rear.x, spots.rear.z) + 0.15;
      const w = this.crowd.add(game.scene, spots.rear.x, y, spots.rear.z, 0, colors ?? randomLook(this.rand));
      const away = { x: spots.rearOut.x - this.bus.fx * this.rand.range(6, 14), z: spots.rearOut.z - this.bus.fz * this.rand.range(6, 14) };
      w.hideWhileWaiting = true; // 還在車上：等輪到他下車才看得到
      w.walk([spots.rearOut, away], {
        delay: 0.8 + k * 0.7,
        onDone: (walker) => this.crowd.remove(walker),
      });
      k++;
    }
  }
}

/** [公車逼卡] 路線最後 12 公尺的方向和站牌的行車方向一樣（站牌在路的右邊）才算 */
function arrivesAlong(path, stop) {
  const [ex, ez] = path[path.length - 1];
  let i = path.length - 2;
  while (i > 0 && Math.hypot(path[i][0] - ex, path[i][1] - ez) < 12) i--;
  const dx = ex - path[i][0];
  const dz = ez - path[i][1];
  const l = Math.hypot(dx, dz);
  if (l < 3) return false;
  return (dx * stop.tx + dz * stop.tz) / l > 0.6;
}

function pathLength(path) {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  return total;
}

function angleDiff(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
