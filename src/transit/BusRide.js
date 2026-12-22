import { lookColors } from '../game/Outfits.js';
import { randomLook, stopName, stopPoint } from '../jobs/BusJob.js';
import { createRandom } from '../utils/random.js';
import { BusTap } from './BusTap.js'; // [公車刷卡] 上車用手機感應付錢

/**
 * [交通] 搭公車（玩家當乘客，信義區）。
 *
 * - 走到路邊的公車站牌按 E：選要坐到哪一站（沿著這條路往前的 1～5 站），票價 $15。
 * - [公車刷卡] 選站的時候不扣錢；公車進站、上車時拿出手機感應讀卡機才扣（先扣現金，不夠扣銀行存款），錢不夠就不能上車。
 * - [公車刷卡] 站在站牌旁邊、剛好有路過的公車開過來：按 E 可以「揮手攔這台公車」。
 * - 城市裡的一台公車（從車流借來，司機是 NPC）從站牌後面的路開過來、靠站停好，畫面一暗玩家就坐上車。
 * - 坐車時鏡頭在車外，車窗是透明的：看得到自己坐在位子上、其他乘客、開車的司機。
 *   公車沿著真實的道路開（照導航的路線、靠右邊的車道），前面有車會減速，中間的站會停一下讓別人上下車。
 * - 到站自動下車，站在站牌旁邊。坐車中按 F：按下車鈴，下一站提前下車（停在站上時按 F 直接下車）。
 * - 公車放你下車後繼續往前開，停到前面的路邊。
 *
 * 公車的位置每一格畫面直接沿著路線擺好（不靠油門、方向盤），所以不會開歪；但不會停紅燈、不會讓行人。
 */

const CRUISE = 10; // 巡航速度（公尺/秒，時速 36 公里）
const ACCEL = 1.5; // 加速（公尺/秒²）
const BRAKE = 3; // 一般減速
const LANE = 1.9; // 開在道路中心線右邊多遠（公尺）
const DWELL = 3.5; // 中間的站停多久（秒）
const BOARD_RANGE = 40; // 等車時走離站牌超過這麼遠，公車就不等了
const APPROACH_BACK = 110; // 公車從站牌後面多遠開過來（公尺）
const MAX_STOPS = 5;
const FARE = 15;
const LEAVE_DISTANCE = 90; // 放乘客下車後再往前開多遠，停到路邊
const TAP_READ = 1.0; // [公車刷卡] 手機靠近讀卡機多久才嗶（秒）
const TAP_DONE = 2.1; // [公車刷卡] 嗶完再過多久上車（看得到扣了多少錢）
const TAP_FAIL = 3.2; // [公車刷卡] 錢不夠的畫面留多久
const HAIL_NEAR = 9; // [公車刷卡] 離站牌多近才能攔車（公尺）
const HAIL_MIN = 22; // [公車刷卡] 路過的公車離站牌多遠以內才攔得到（太近來不及停）
const HAIL_MAX = 140;

export class BusRide {
  constructor(game) {
    this.game = game;
    this.rand = createRandom(4049);
    this.state = null; // null | 'approach' | 'board' | 'ride' | 'dwell' | 'leave'
    this.bus = null;
    this._names = new Map();
    this._near = [];
    this.tap = new BusTap(); // [公車刷卡]
    this.tapping = false; // [公車刷卡] 拿著手機感應中（Phone.update 用這個讓角色舉起手機）
    this.hailable = null; // [公車刷卡] 現在攔得到的路過公車
    this._hailTimer = 0;
    this._hailTold = null;
  }

  get riding() {
    return this.state === 'board' || this.state === 'ride' || this.state === 'dwell'; // （'tap' 是在車門口刷卡，還沒上車）
  }

  /** 站名（第一次用到才算） */
  nameOf(stop) {
    if (!this._names.has(stop)) this._names.set(stop, stopName(this.game.jobs, stop));
    return this._names.get(stop);
  }

  /** 站牌按 E：選目的地 */
  open(door) {
    const game = this.game;
    const jobs = game.jobs;
    if (this.state) {
      if (this.state === 'approach') game.hud.showToast(`公車快到了，在「${this.nameOf(this.from)}」等一下`, 2400);
      return;
    }
    if (jobs?.active) {
      game.hud.showToast('打工中不能搭公車（按 J 可以收工）', 2600);
      return;
    }
    const stop = door.busStop;
    const hail = this._hailFor(stop); // [公車刷卡] 剛好有公車開過來
    const route = this._plan(stop);
    if (route.length === 0) {
      game.hud.showToast('這個站牌往前沒有別的站，換一個站牌試試', 2600);
      return;
    }
    let total = 0;
    const items = route.map((leg, i) => {
      total += leg.length;
      const meters = Math.round(total / 10) * 10;
      return {
        label: `到「${this.nameOf(leg.stop)}」`,
        detail: `第 ${i + 1} 站，約 ${meters >= 1000 ? `${(meters / 1000).toFixed(1)} 公里` : `${meters} 公尺`}`,
        price: FARE,
        action: () => {
          // [公車刷卡] 選站時先看錢夠不夠（真的扣錢是上車刷手機的時候）
          if (game.life.spendable < FARE) {
            game.hud.showToast(`錢不夠：公車要 $${FARE}，你的現金＋存款只有 $${game.life.spendable}`, 3000);
            game.audio?.chime('fail');
            return 'keep';
          }
          const now = hail ? this._hailFor(stop) : null; // 選單開著的時候公車可能開過頭了
          this._call(stop, route.slice(0, i + 1), now && now.car === hail.car ? now : null);
          return undefined;
        },
      };
    });
    const sub = hail ? `🚌 有一台公車正開過來（${Math.round(hail.distance)} 公尺）：選目的地就揮手攔它` : '上車時用手機刷卡（先扣現金，不夠扣存款）';
    game.menu.open({ title: hail ? `揮手攔公車「${this.nameOf(stop)}」` : `公車站「${this.nameOf(stop)}」`, subtitle: `${stop.road || ''}｜GO 公車市區線・$${FARE}（坐幾站都一樣）｜${sub}`, items }); // [公車刷卡]
  }

  /** 坐公車時按 F：開著的時候是按下車鈴（下一站下車）；停在站上就直接下車。回傳有沒有處理 */
  requestStop() {
    if (this.state !== 'ride' || this.game.vehicle !== this.bus) return false;
    if (!this.stopRequested) {
      this.stopRequested = true;
      this.game.hud.showToast(`叮咚！下車鈴響了，在「${this.nameOf(this.legs[this.leg].stop)}」下車`, 2400);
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
  _call(stop, legs, hail = null) {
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
    this.leg = -1;
    this.to = legs[legs.length - 1].stop;
    this.speed = 0;
    this.timer = 0;
    this.stopRequested = false;
    this._setPath(approach, start, at);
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
    const eta = Math.round(this.path.total / CRUISE + 4);
    if (hail) game.hud.showToast(`你揮手攔車，公車靠站停下來了（坐到「${this.nameOf(this.to)}」，上車用手機刷卡）`, 3600); // [公車刷卡]
    else game.hud.showToast(`公車大約 ${eta} 秒後進站，在站牌旁邊等（坐到「${this.nameOf(this.to)}」，上車用手機刷卡）`, 3600);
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
  _setPath(points, start, end) {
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
    if (!this.state) {
      this._scanHail(dt); // [公車刷卡]
      return;
    }
    const game = this.game;
    const bus = this.bus;
    const cabin = game.jobs.busCabin;
    if (!bus || game.jobs.active) {
      this._end();
      return;
    }
    cabin.update(dt);
    const onBus = game.mode === 'driving' && game.vehicle === bus;

    if (this.state === 'approach') {
      const p = game.player.position;
      if (game.mode !== 'onFoot' || game.interiors.active || Math.hypot(p.x - this.from.x, p.z - this.from.z) > BOARD_RANGE) {
        game.hud.showToast('你離開了站牌，公車沒等到人就開走了', 2600);
        this._leave();
      } else if (this._drive(dt)) {
        // [公車刷卡] 公車進站：拿出手機感應讀卡機
        this.state = 'tap';
        this.timer = 0;
        this.paid = false;
        this.tapping = true;
        this.tap.show(FARE);
        const v = game.player.velocity;
        v.x = 0;
        v.z = 0;
        game.audio?.chime('checkpoint');
      }
    } else if (this.state === 'tap') {
      this._updateTap(dt);
    } else if (this.state === 'board') {
      this._hold(dt);
      this.timer += dt;
      if (onBus && this.timer > 1.2) this._nextLeg();
      else if (this.timer > 4) this._leave(); // 沒上到車（例如畫面轉場被打斷）
    } else if (this.state === 'ride') {
      if (!onBus) {
        this._dropped();
        return;
      }
      if (this._drive(dt)) {
        const stop = this.legs[this.leg].stop;
        if (stop === this.to || this.stopRequested) {
          this._alight(stop);
        } else {
          this.state = 'dwell';
          this.timer = 0;
          game.hud.showToast(`「${this.nameOf(stop)}」到了（你要坐到「${this.nameOf(this.to)}」）`, 2400);
          this._shuffleRiders();
        }
      }
    } else if (this.state === 'dwell') {
      this._hold(dt);
      if (!onBus) {
        this._dropped();
        return;
      }
      this.timer += dt;
      if (this.timer >= DWELL) this._nextLeg();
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
    if (!bus || this.state !== 'board') return;
    game._enterVehicle(bus, 'rear'); // [座位] 坐在後面的乘客座位（第一人稱從自己的位子看出去）
    if (game.view !== 'third') {
      game.view = 'third';
      game._applyView();
    }
    this.seat = game.jobs.busCabin.board(lookColors(game.life.data) ?? randomLook(this.rand), this.rand);
    game.life.addStat?.('busRides');
  }

  _nextLeg() {
    const game = this.game;
    this.leg++;
    const leg = this.legs[this.leg];
    const from = this.leg === 0 ? this.from : this.legs[this.leg - 1].stop;
    this._setPathKeepYaw(leg.path, stopPoint(game.jobs, from), stopPoint(game.jobs, leg.stop));
    this.state = 'ride';
    const last = leg.stop === this.to;
    game.hud.showToast(last ? `下一站：「${this.nameOf(leg.stop)}」（你要下車的站）` : `下一站：「${this.nameOf(leg.stop)}」｜按 F 按下車鈴，在這一站提前下車`, 3000);
  }

  _setPathKeepYaw(points, start, end) {
    const yaw = this.yaw;
    this._setPath(points, start, end);
    this.yaw = yaw;
    this._place(0);
  }

  /** 到站：玩家下車，站到站牌旁邊 */
  _alight(stop) {
    const game = this.game;
    game._startTransition(() => {
      if (game.vehicle === this.bus) game._leaveVehicle();
      this._toCurb(stop);
      game.audio?.door();
    });
    game.hud.showToast(`「${this.nameOf(stop)}」到了，下車囉`, 2600);
    game.audio?.chime('success');
    this._leave();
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

  /** 玩家自己下車了（停在站上時按 F）：站到站牌旁邊，公車繼續開走 */
  _dropped() {
    const stop = this.state === 'dwell' ? this.legs[this.leg]?.stop : null;
    if (stop && this.game.mode === 'onFoot') this._toCurb(stop);
    this.game.hud.showToast('你下車了', 1600);
    this._leave();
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
    const cabin = this.game.jobs?.busCabin;
    if (cabin && this.bus && cabin.bus === this.bus) {
      cabin.driverColors = null;
      cabin.detach();
    }
    this.state = null;
    this.bus = null;
    this.seat = null;
  }

  // ---------- [公車刷卡] 上車用手機感應 ----------

  _updateTap(dt) {
    const game = this.game;
    this._hold(dt);
    this.timer += dt;
    const p = game.player.position;
    if (!this.paid && (game.mode !== 'onFoot' || game.interiors.active || Math.hypot(p.x - this.from.x, p.z - this.from.z) > BOARD_RANGE)) {
      game.hud.showToast('你離開了站牌，公車開走了（沒有扣錢）', 2600);
      this._stopTap();
      this._leave();
      return;
    }
    if (this.paid === false && this.timer >= TAP_READ) {
      const life = game.life;
      const cash = life.cash;
      if (life.pay(FARE)) {
        this.paid = true;
        this.tap.success(FARE, Math.min(cash, FARE), life);
        game.audio?.chime('success');
        game.life.addStat?.('busFares');
      } else {
        this.paid = 'fail';
        this.tap.fail(FARE, life);
        game.audio?.chime('fail');
        game.hud.showToast(`刷卡失敗：車資 $${FARE}，現金加存款不夠，不能上車（去打工賺錢吧，按 J）`, 3600);
      }
    }
    if (this.paid === true && this.timer >= TAP_DONE) {
      this._stopTap();
      this.state = 'board';
      this.timer = 0;
      game._startTransition(() => this._boardPlayer());
    } else if (this.paid === 'fail' && this.timer >= TAP_FAIL) {
      this._stopTap();
      this._leave();
    }
  }

  _stopTap() {
    this.tapping = false;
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
  }

  _shuffleRiders() {
    const cabin = this.game.jobs.busCabin;
    for (let i = this.riders.length - 1; i >= 0; i--) {
      if (this.rand.chance(0.35)) {
        cabin.leave(this.riders[i]);
        this.riders.splice(i, 1);
      }
    }
    for (let i = this.rand.int(0, 3); i > 0; i--) this._riderOn();
  }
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
