import { damp, dampAngle } from '../utils/math.js';

/**
 * [多人連線] 大家看到同一批路上的車和路人。
 *
 * 每個人的遊戲本來各自產生車流和路人（只在自己附近）。兩個人靠近時：
 * - 「帶頭的人」（房主優先，不然是 id 比較小的）照常跑車流和路人的 AI，
 *   每 0.1 秒把自己附近（和跟著他的人附近）的車、路人位置傳出去；
 * - 「跟著的人」停掉自己的車流和路人 AI，把同一台車、同一個人擺到收到的位置。
 *   車子是真的車（撞得到、上得去），路人也是真的路人模型（穿一樣的衣服）。
 * 兩邊的車本來就用同一個亂數種子排好：第 i 台車在大家的遊戲裡都是同一款（顏色會換，所以顏色另外傳）。
 * 路邊停車格的車也一樣：跟著的人不自己搬停車格的車，照帶頭的人那邊擺（每秒傳一次）。
 * 走遠了（超過 NEAR_OUT）就各自跑自己的車流。
 */
const NEAR_IN = 220; // 這麼近就開始共用
const NEAR_OUT = 300; // 共用中，離這麼遠才分開
const SEND_RATE = 0.1;
const LOOK_RATE = 5; // 路人的衣服、車漆每隔幾秒重傳一輪（分散在每一次傳，不會一次塞一大包）
const LOOK_SLOTS = Math.round(LOOK_RATE / 0.1);
const SEND_RANGE = 320; // 只傳離某個玩家這麼近的車和路人
const SNAP = 8; // 車子差這麼多公尺就直接搬過去
const STALE = 1.5; // 這麼久沒收到帶頭的人的資料：先自己跑
const PARK_RATE = 1; // 停車格的車每隔幾秒傳一次（幾乎不會動）

const r2 = (v) => Math.round(v * 100) / 100;

export class SharedTraffic {
  constructor(mp) {
    this.mp = mp;
    this.leaderId = null; // 我跟著誰（null：我自己帶頭）
    this.followers = [];
    this._pick = 0;
    this._send = 0;
    this._slot = 0;
    this._all = true; // 下一次把全部的衣服、車漆都傳出去（有新的人跟著我）
    this._sentLook = new Map(); // 路人 index → 上次傳過的衣服（物件）
    this._sentPaint = new Map(); // 車 index → 上次傳過的車漆
    this.snap = null; // 收到的最新資料
    this.snapAt = 0;
    this.lookOf = new Map(); // 路人 index → 衣服
    this.hidden = new Set(); // 我藏起來的車（帶頭的人那邊沒有、或被別的玩家開走）
    this.claimed = new Set(); // 我開走的路上的車、停車格的車（vehicles.cars 的 index）
    this.parked = null; // 收到的停車格的車：vehicles index → [index, x, y, z, yaw, 顏色]
    this._park = 0;
    this._parkedSave = null; // 開始跟著別人之前，我這邊停車格的車停在哪裡（分開時放回去）
    this._index = null;
  }

  /** 車子在 vehicles.cars 裡是第幾台（大家的遊戲裡同一台車是同一個數字） */
  _vi(car) {
    const cars = this.mp.game.vehicles?.cars ?? [];
    if (!this._index || this._index.size !== cars.length) this._index = new Map(cars.map((c, i) => [c, i]));
    return this._index.get(car) ?? -1;
  }

  get following() {
    return this.leaderId !== null && this.snap !== null && performance.now() - this.snapAt < STALE * 1000;
  }

  // ---------- 決定誰帶頭 ----------

  _priority(id, host) {
    return [host ? 0 : 1, id];
  }

  _better(a, b) {
    if (a[0] !== b[0]) return a[0] < b[0];
    return a[1] < b[1];
  }

  _myPos() {
    const s = this.mp._myState?.();
    return s && s.m !== 'none' && Number.isFinite(s.x) ? s : null;
  }

  pick() {
    const mp = this.mp;
    const me = this._myPos();
    let best = null;
    let bestP = this._priority(mp.id, mp.role === 'host');
    const followers = [];
    if (me) {
      for (const p of mp.players.values()) {
        const s = p.avatar.state;
        if (!s || s.m === 'none' || s.bg || performance.now() - p.avatar.seen > 6000 || !Number.isFinite(s.x)) continue;
        const d = Math.hypot(s.x - me.x, s.z - me.z);
        if (s.lead === mp.id && d < NEAR_OUT) followers.push(p);
        const reach = this.leaderId === p.id ? NEAR_OUT : NEAR_IN;
        if (s.lead !== p.id || d > reach) continue; // 只跟「自己帶頭」的人
        const pr = this._priority(p.id, s.h);
        if (this._better(pr, bestP)) {
          best = p;
          bestP = pr;
        }
      }
    }
    const next = best ? best.id : null;
    if (next !== this.leaderId) {
      const was = this.leaderId;
      this.leaderId = next;
      this.snap = null;
      if (was !== null) this._resume();
    }
    if (followers.some((p) => !this.followers.includes(p))) this.followersChanged();
    this.followers = next ? [] : followers;
  }

  /** 有新的人跟著我（或斷線回來）：全部的衣服、車漆重傳一次 */
  followersChanged() {
    this._all = true;
  }

  // ---------- 帶頭的人：傳出去 ----------

  update(dt) {
    const mp = this.mp;
    this._pick -= dt;
    if (this._pick <= 0) {
      this._pick = 0.5;
      this.pick();
    }
    // 跟著的人很久沒收到：先自己跑（_resume 讓車子和路人接回 AI）
    if (this.leaderId !== null && this._wasFollowing && !this.following) this._resume();
    this._wasFollowing = this.following;
    if (this.leaderId !== null || !this.followers.length) return;
    this._send -= dt;
    if (this._send > 0) return;
    this._send = SEND_RATE;
    this._slot = (this._slot + 1) % LOOK_SLOTS;
    this._park -= SEND_RATE;
    const parked = this._park <= 0;
    if (parked) this._park = PARK_RATE;
    mp._broadcast(this._snapshot(parked));
    this._all = false;
  }

  _near(x, z, spots) {
    for (const s of spots) if ((s.x - x) ** 2 + (s.z - z) ** 2 < SEND_RANGE * SEND_RANGE) return true;
    return false;
  }

  _spots() {
    const g = this.mp.game;
    const spots = [{ x: g.player.position.x, z: g.player.position.z }];
    for (const p of this.followers) spots.push(p.avatar.state);
    return spots;
  }

  /** 別的玩家從車流裡開走、還留著的車（他們的 tk） */
  _takenByOthers() {
    const out = new Set();
    for (const p of this.mp.players.values()) for (const i of p.avatar.state?.tk ?? []) out.add(i);
    return out;
  }

  _snapshot(withParked) {
    const g = this.mp.game;
    const again = (i) => this._all || i % LOOK_SLOTS === this._slot;
    const traffic = g.traffic;
    const spots = this._spots();
    const skip = new Set([g.vehicle, this.mp._lastCar]);
    for (const i of this.claimed) skip.add(g.vehicles.cars[i]);
    for (const i of this._takenByOthers()) skip.add(g.vehicles.cars[i]);
    const c = [];
    const paints = [];
    traffic?.cars.forEach((car, i) => {
      if (skip.has(car) || car.ghost) return;
      const p = car.position;
      if (!this._near(p.x, p.z, spots)) return;
      const ctl = car.controls;
      const flags = (car.driven ? 1 : 0) | (ctl.brake > 0 || ctl.autoBrake ? 2 : 0);
      c.push([i, r2(p.x), r2(p.y), r2(p.z), r2(car.yaw), r2(car.vx), r2(car.vz), r2(car.steer), flags]);
      // 車漆（重新出現的車會換顏色）、機車騎士的衣服：換了才傳，每 5 秒輪流重傳一次
      const paint = `${car.color}|${car.riderColors?.shirt ?? ''}|${car.riderColors?.helmet ?? ''}`;
      if (again(i) || this._sentPaint.get(i) !== paint) {
        this._sentPaint.set(i, paint);
        paints.push([i, car.color, car.riderColors?.shirt ?? null, car.riderColors?.helmet ?? null]);
      }
    });
    const peds = g.pedestrians?.peds ?? [];
    const o = [];
    const looks = [];
    for (const ped of peds) {
      if (!ped.active || ped.act) continue;
      const p = ped.position;
      if (!this._near(p.x, p.z, spots)) continue;
      o.push([ped.index, r2(p.x), r2(p.y), r2(p.z), r2(ped.yaw), r2(ped.move), r2(ped.run), r2(ped.fall ?? 0), r2(ped.vx), r2(ped.vz)]);
      if (again(ped.index) || this._sentLook.get(ped.index) !== ped.look) {
        this._sentLook.set(ped.index, ped.look);
        looks.push([ped.index, ped.look]);
      }
    }
    const data = { t: 'traffic', id: this.mp.id, clock: r2(g.clock), c, o, l: looks, p: paints };
    if (withParked) {
      // 停車格的車：位置、方向、顏色（被藏起來的也不傳）
      const k = [];
      g.vehicles.cars.forEach((car, vi) => {
        if (car.pool !== 'parked' || skip.has(car) || car.ghost || car.driven || car.ai) return;
        const q = car.position;
        if (!this._near(q.x, q.z, spots)) return;
        k.push([vi, r2(q.x), r2(q.y), r2(q.z), r2(car.yaw), car.color]);
      });
      data.k = k;
    }
    return data;
  }

  // ---------- 跟著的人：收到、擺好 ----------

  receive(data) {
    if (data.id !== this.leaderId) return;
    for (const [i, look] of Array.isArray(data.l) ? data.l : []) if (look && typeof look === 'object') this.lookOf.set(i | 0, look);
    const vehicles = this.mp.game.vehicles;
    const list = this.mp.game.traffic?.cars ?? [];
    let painted = false;
    for (const [i, color, shirt, helmet] of Array.isArray(data.p) ? data.p : []) {
      const car = list[i | 0];
      if (!car || this.claimed.has(this._vi(car)) || car === this.mp.game.vehicle || typeof color !== 'string') continue;
      if (car.color !== color) {
        vehicles.setColor(car, color);
        painted = true;
      }
      if (typeof shirt === 'string' && typeof helmet === 'string' && (car.riderColors?.shirt !== shirt || car.riderColors?.helmet !== helmet)) {
        vehicles.setRiderColors(car, shirt, helmet);
        painted = true;
      }
    }
    if (painted) {
      for (const key of ['paint', 'trim']) {
        const mesh = vehicles.batches?.[key]?.mesh;
        if (mesh?.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }
    const cars = new Map();
    for (const row of Array.isArray(data.c) ? data.c : []) if (Array.isArray(row)) cars.set(row[0] | 0, row);
    const peds = new Map();
    for (const row of Array.isArray(data.o) ? data.o : []) if (Array.isArray(row)) peds.set(row[0] | 0, row);
    if (Array.isArray(data.k)) {
      const parked = new Map();
      for (const row of data.k) if (Array.isArray(row)) parked.set(row[0] | 0, row);
      this.parked = parked;
    }
    this.snap = { cars, peds, clock: +data.clock || 0 };
    this.snapAt = performance.now();
    this._clockAt = this.snap.clock;
  }

  /** Game 在跑車流 AI 的地方呼叫：跟著別人時回傳 true（不要跑自己的車流） */
  driveCars(dt) {
    if (!this.following) return false;
    const g = this.mp.game;
    const vehicles = g.vehicles;
    // 紅綠燈和帶頭的人一樣
    this._clockAt = (this._clockAt ?? g.clock) + dt;
    g.clock = this._clockAt;
    const snap = this.snap;
    const age = Math.min(0.3, (performance.now() - this.snapAt) / 1000);
    g.traffic.cars.forEach((car, i) => {
      if (car === g.vehicle || this.claimed.has(this._vi(car))) {
        this._show(car, vehicles);
        return;
      }
      const row = snap.cars.get(i);
      if (!row) {
        this._hide(car, vehicles);
        return;
      }
      this._show(car, vehicles);
      const [, x, y, z, yaw, vx, vz, steer, flags] = row;
      car.ai = null;
      car.lost = false;
      car.driven = Boolean(flags & 1);
      const tx = x + vx * age;
      const tz = z + vz * age;
      const p = car.position;
      if (car.sleeping || (p.x - tx) ** 2 + (p.z - tz) ** 2 > SNAP * SNAP) {
        car.place(tx, y, tz, yaw);
        car.wake();
      }
      car.vx = vx + (tx - p.x) * 4;
      car.vz = vz + (tz - p.z) * 4;
      let d = yaw - car.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      car.yaw += d * Math.min(1, dt * 8);
      car.yawRate = 0;
      car.steer = steer;
      car.updateAxes();
      const ctl = car.controls;
      ctl.throttle = 0;
      ctl.brake = flags & 2 ? 0.05 : 0;
      ctl.steer = 0;
      ctl.handbrake = false;
      ctl.autoBrake = false;
      car.wake();
    });
    this._mirrorParked();
    return true;
  }

  /** 停車格的車：照帶頭的人那邊擺（沒有的就藏起來） */
  _mirrorParked() {
    const parked = this.parked;
    if (!parked) return;
    const g = this.mp.game;
    const vehicles = g.vehicles;
    const mine = new Set([g.vehicle, this.mp._lastCar, this.mp.riding?.car]);
    if (!this._parkedSave) {
      this._parkedSave = new Map();
      for (const car of vehicles.cars) if (car.pool === 'parked' && !car.driven) this._parkedSave.set(car, { x: car.position.x, y: car.position.y, z: car.position.z, yaw: car.yaw, color: car.color });
    }
    vehicles.cars.forEach((car, vi) => {
      if (car.pool !== 'parked' || mine.has(car) || this.claimed.has(vi) || car.driven || this.mp._hidden?.has(car)) return;
      const row = parked.get(vi);
      if (!row) {
        this._hide(car, vehicles);
        return;
      }
      this._show(car, vehicles);
      const [, x, y, z, yaw, color] = row;
      if (typeof color === 'string' && car.color !== color && !car.custom) {
        vehicles.setColor(car, color);
        const mesh = vehicles.batches?.paint?.mesh;
        if (mesh?.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
      if ((car.position.x - x) ** 2 + (car.position.z - z) ** 2 > 0.09 || Math.abs(car.yaw - yaw) > 0.05) {
        car.place(x, y, z, yaw);
        vehicles.refresh?.(car);
      }
    });
  }

  /** Game 在跑路人 AI 的地方呼叫：跟著別人時回傳 true */
  movePeople(dt, camera) {
    if (!this.following) return false;
    const system = this.mp.game.pedestrians;
    if (!system?.peds) return false;
    const snap = this.snap;
    const age = Math.min(0.3, (performance.now() - this.snapAt) / 1000);
    system._frame = (system._frame ?? 0) + 1;
    for (const ped of system.peds) {
      if (ped.act) continue; // 被我自己的上下車動作借走的人
      const row = snap.peds.get(ped.index);
      const look = this.lookOf.get(ped.index);
      if (!row || !look) {
        ped.active = false;
        continue;
      }
      const [, x, y, z, yaw, move, run, fall, vx, vz] = row;
      const tx = x + vx * age;
      const tz = z + vz * age;
      const p = ped.position;
      if (!ped.active || (p.x - tx) ** 2 + (p.z - tz) ** 2 > 16) {
        p.x = tx;
        p.y = y;
        p.z = tz;
      }
      ped.active = true;
      ped.look = look;
      ped.mode = fall > 0.5 ? 'down' : 'walk';
      p.x = damp(p.x, tx, 10, dt);
      p.y = damp(p.y, y, 10, dt);
      p.z = damp(p.z, tz, 10, dt);
      ped.vx = vx;
      ped.vz = vz;
      ped.yaw = dampAngle(ped.yaw, yaw, 12, dt);
      ped.move = damp(ped.move, move, 8, dt);
      ped.run = damp(ped.run, run, 6, dt);
      ped.fall = fall;
      const speed = Math.hypot(vx, vz);
      ped.phase = (ped.phase + dt * (0.9 + 0.11 * speed) * Math.PI * 2) % (Math.PI * 2);
      ped.breath += dt * 1.8;
      if (ped.look.umbrella && system.rain > 0.1) ped.umbrella = Math.min(1, ped.umbrella + dt * 1.6);
      else ped.umbrella = Math.max(0, ped.umbrella - dt * 2.5);
    }
    system.onRoad.length = 0;
    system._render(camera);
    return true;
  }

  _hide(car, vehicles) {
    if (this.hidden.has(car)) return;
    this.hidden.add(car);
    vehicles.setGhost(car, true);
  }

  _show(car, vehicles) {
    if (!this.hidden.has(car)) return;
    this.hidden.delete(car);
    vehicles.setGhost(car, false);
  }

  /** 不再跟著別人：車子接回自己的 AI（接不回車道的移到看不到的地方），路人重新找路 */
  _resume() {
    const g = this.mp.game;
    const traffic = g.traffic;
    this.snap = null;
    if (!traffic) return;
    const focus = g.player.position;
    const cfg = traffic.config;
    traffic.cars.forEach((car, i) => {
      this._show(car, g.vehicles);
      if (car === g.vehicle || this.claimed.has(i) || car.ai) return;
      car.driven = false;
      if (!traffic._readopt(car)) traffic._spawn(car, focus, cfg.spawnMin, cfg.spawnMax, true);
    });
    // 停車格的車放回我原本的格子（停車格的管理才接得回去）
    if (this._parkedSave) {
      for (const [car, at] of this._parkedSave) {
        if (car === g.vehicle || car.driven || this.claimed.has(this._vi(car))) continue;
        this._show(car, g.vehicles);
        if (car.color !== at.color && !car.custom) g.vehicles.setColor(car, at.color);
        car.place(at.x, at.y, at.z, at.yaw);
        g.vehicles.refresh?.(car);
      }
      const mesh = g.vehicles.batches?.paint?.mesh;
      if (mesh?.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    this._parkedSave = null;
    this.parked = null;
    const system = g.pedestrians;
    for (const ped of system?.peds ?? []) {
      if (ped.act) continue;
      ped.mode = 'walk';
      ped.fall = 0;
      if (ped.active && system._replan) system._replan(ped);
    }
  }

  /** 我開走了車流裡的車：記下來（帶頭的人那邊會把那台藏起來，不會疊兩台） */
  noteTaken(car) {
    if (car.pool !== 'traffic' && car.pool !== 'parked') return;
    const i = this._vi(car);
    if (i >= 0) this.claimed.add(i);
  }

  /** 帶頭的人：別的玩家開走的車，我這邊藏起來、AI 也不要開 */
  hideTaken() {
    const g = this.mp.game;
    const taken = this._takenByOthers();
    if (!taken.size && !this.hidden.size) return;
    g.vehicles.cars.forEach((car, vi) => {
      if (car === g.vehicle || (car.pool !== 'traffic' && car.pool !== 'parked')) return;
      if (taken.has(vi)) {
        if (car.ai) g.traffic.release(car);
        this._hide(car, g.vehicles);
      } else if (this.hidden.has(car) && !this.following) {
        this._show(car, g.vehicles);
        if (car.pool === 'traffic' && !car.ai) traffic_readopt(g.traffic, car);
      }
    });
  }

  /** 別的玩家在路上：AI 司機也要停下來讓他（走路的人、開的車都當成擋路的人） */
  obstacles(out) {
    for (const p of this.mp.players.values()) {
      const a = p.avatar;
      const s = a.state;
      if (!s || performance.now() - a.seen > 3000) continue;
      if (s.m === 'foot') {
        a._footObstacle ??= { position: a.fake.position, radius: 0.45 };
        out.push(a._footObstacle);
      }
      else if (s.m === 'car' && a.carAt) {
        a._obstacle ??= { position: a.carAt, radius: 1.6 };
        out.push(a._obstacle);
      }
    }
  }

  /** 帶頭的人：跟著我的人在哪裡（車流、路人也要在他們附近出現） */
  extraFocus(out) {
    out.length = 0;
    if (this.leaderId !== null) return out;
    for (const p of this.followers) if (Number.isFinite(p.avatar.state?.x)) out.push(p.avatar.state);
    return out;
  }

  clear() {
    const was = this.leaderId;
    this.leaderId = null;
    this.followers = [];
    if (was !== null) this._resume();
    this.claimed.clear();
    this.lookOf.clear();
    this._sentLook.clear();
    this._sentPaint.clear();
  }
}

function traffic_readopt(traffic, car) {
  const g = traffic;
  if (!g._readopt(car)) g._spawn(car, car.position, g.config.spawnMin, g.config.spawnMax, true);
}
