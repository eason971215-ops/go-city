import { HEADINGS } from './RoadNetwork.js';
import { pickPaint, typeWeights } from '../vehicles/carTypes.js';
import { createRandom, pickWeighted } from '../utils/random.js';
import { clamp } from '../utils/math.js';
import { distanceToObb } from '../physics/obb.js';
import { ViewCheck } from '../world/ViewCheck.js';

const STEP = 1.5; // 路徑取樣間距（公尺）
const STOP_BACK = 4.6; // 紅燈時車頭停在路口邊緣前幾公尺（停止線前）
const MIN_GAP = 2.6; // 停下來時和前車保持的距離
const PEDESTRIAN_GAP = 3.5; // 停下來時和行人保持的距離
const HEADWAY = 1.1; // 行駛時和前車保持「幾秒鐘」的距離
const COMFORT_DECEL = 2.8; // 平常減速的力道（公尺/秒²）
const HARD_DECEL = 6; // 緊急煞車的力道
const STEER_GAIN = 1.6; // 偏離路線時修正的力道
const STEER_SOFTENING = 1.5; // 低速時修正不要太猛
const RECYCLE_INTERVAL = 0.5; // 每隔幾秒檢查一次要不要把遠方的車移到玩家附近
const HW_WINDOW = 180; // 高速公路上的車：路徑一次排多少個點（270 公尺）
const HW_REPLAN = 60; // 開過這麼多個點（90 公尺）就往前重排路徑
const HW_CHUNK = 50; // 高速公路車道每 75 公尺算一個「出生候選段」
const HW_VISIBLE_SPAWN = 150; // 高速公路上視野開闊：這個距離以外，玩家看得到的地方也可以出現新車
const HW_SPAWN_EXTRA = 40; // 高速公路上的車可以出現在比平常遠一點的地方
const HW_SHARE = 0.3; // 玩家在高速公路附近時，大約幾成的車開在高速公路上
const HW_THROTTLE = 0.8; // 高速公路上的司機油門踩得比較深
const CONFLICT = 1.8; // 兩條穿過路口的路線靠這麼近就算會撞（真實地圖）
const YIELD_HORIZON = 4; // 幾秒內會開到路口的車要讓
const YIELD_PATIENCE = 3.5; // 讓太久（大家互相讓）就先走
const CORNER_ACCEL = 2.4; // 過彎時最多承受多少側向加速度（和路口轉彎一樣）
const CORNER_MIN_SPEED = 3.2; // 再急的彎也用這個速度慢慢轉過去
const CORNER_WINDOW = 6; // 看彎道有多急：前後各看幾公尺
const TIGHT_TURN_SPEED = 4.5; // 轉彎速度低於這個算急轉彎
const TIGHT_TURN_MARGIN = 0.9; // 急轉彎時，路線兩旁多看幾公尺有沒有車
const JAM_TIME = 3; // 想往前開卻開不動多久，才算被樹、燈桿、路緣卡住
const REVERSE_SPEED = 1.8; // 卡住倒車時最快多快（公尺/秒）
const REAR_CHECK = 3.5; // 倒車前檢查車尾後方多遠
const LOST_SETTLE = 1.5; // 司機放棄後，等車停穩幾秒再試著回到車道
const LOST_REMOVE = 10; // 沒人開的車：回不了車道又擋在路上幾秒後，等玩家看不到時移走
const READOPT_DISTANCE = 3.5; // 離車道中心這麼近才能接回去
const READOPT_AHEAD = 15; // 停在路口裡時，前方這麼遠以內的車道起點也可以接
const STUCK_FORCE = 60; // 卡住（或沒人開擋在路上）這麼久，玩家看得到也移走（但不在玩家身邊）
const STUCK_FORCE_DISTANCE = 30;
const READOPT_ALIGN = 0.55; // 車頭方向和車道方向的夾角餘弦至少這麼多（約 57 度以內）

/** 兩條穿過路口的路線（[x0, z0, x1, z1, …]）會不會撞在一起 */
function pathsConflict(a, b) {
  const r2 = CONFLICT * CONFLICT;
  for (let i = 0; i < a.length; i += 2) {
    const ax = a[i];
    const az = a[i + 1];
    for (let k = 0; k < b.length; k += 2) {
      const dx = b[k] - ax;
      const dz = b[k + 1] - az;
      if (dx * dx + dz * dz < r2) return true;
    }
  }
  return false;
}

/** 一條折線路徑：沿著車道走、轉彎、再接下一條車道 */
class Path {
  constructor() {
    this.x = [];
    this.z = [];
    this.s = []; // 從起點算起的距離
    this.count = 0;
  }

  clear() {
    this.count = 0;
  }

  get length() {
    return this.count > 0 ? this.s[this.count - 1] : 0;
  }

  push(x, z) {
    const n = this.count;
    if (n > 0) {
      const d = Math.hypot(x - this.x[n - 1], z - this.z[n - 1]);
      if (d < 0.05) return;
      this.s[n] = this.s[n - 1] + d;
    } else {
      this.s[0] = 0;
    }
    this.x[n] = x;
    this.z[n] = z;
    this.count = n + 1;
  }

  line(x0, z0, x1, z1) {
    if (this.count === 0) this.push(x0, z0);
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / STEP));
    for (let k = 1; k <= n; k++) this.push(x0 + ((x1 - x0) * k) / n, z0 + ((z1 - z0) * k) / n);
  }

  arc(cx, cz, radius, startAngle, sweep) {
    const n = Math.max(3, Math.ceil(Math.abs(sweep) * radius));
    for (let k = 1; k <= n; k++) {
      const a = startAngle + (sweep * k) / n;
      this.push(cx + Math.cos(a) * radius, cz + Math.sin(a) * radius);
    }
  }

  /** 路徑上離 (px, pz) 最近的點；只在 hint 附近找（車子每格畫面只會前進一點點） */
  project(px, pz, hint, out) {
    let best = Infinity;
    const to = Math.min(this.count - 1, hint + 14);
    for (let i = Math.max(0, hint - 3); i < to; i++) {
      const ax = this.x[i];
      const az = this.z[i];
      const dx = this.x[i + 1] - ax;
      const dz = this.z[i + 1] - az;
      const len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1) : 0;
      const qx = ax + dx * t - px;
      const qz = az + dz * t - pz;
      const d2 = qx * qx + qz * qz;
      if (d2 < best) {
        best = d2;
        const len = Math.sqrt(len2) || 1;
        out.index = i;
        out.s = this.s[i] + (this.s[i + 1] - this.s[i]) * t;
        out.x = ax + dx * t;
        out.z = az + dz * t;
        out.tx = dx / len;
        out.tz = dz / len;
      }
    }
    out.distance = Math.sqrt(best);
    return out;
  }
}

/**
 * 高速公路的一條環狀車道：算出每個點「從這裡開始要慢下來」的建議速度，
 * 司機看到前面有彎道，會提早慢慢減速，不會到了彎道才急煞。
 */
function prepareHighwayLane(lane) {
  const n = lane.count;
  const vsafe = Float32Array.from(lane.vmax);
  for (let pass = 0; pass < 2; pass++) {
    for (let k = n - 1; k >= 0; k--) {
      const next = (k + 1) % n;
      const ds = Math.hypot(lane.x[next] - lane.x[k], lane.z[next] - lane.z[k]);
      const limit = Math.sqrt(vsafe[next] * vsafe[next] + 2 * COMFORT_DECEL * ds);
      if (limit < vsafe[k]) vsafe[k] = limit;
    }
  }
  lane.vsafe = vsafe;
  return lane;
}

function createDriver() {
  return {
    mode: 'grid', // 'grid' 市區道路｜'highway' 高速公路
    loop: null, // 高速公路車道
    loopStart: 0, // 路徑第 0 個點是車道的第幾個點
    path: new Path(),
    lane: null, // 目前的車道
    next: null, // 過了路口要接的車道
    conn: null, // 穿過路口的路徑
    turn: 'straight',
    node: null, // 前方的路口
    group: 'ns', // 看哪一組紅綠燈
    index: 0,
    s: 0, // 目前在路徑上的位置
    stopS: 0, // 停止線（車頭）
    turnStartS: 0,
    turnEndS: 0,
    turnSpeed: Infinity,
    rampSpeed: Infinity, // 剛轉完彎：從這個速度慢慢加速
    committed: false, // 已經決定開過這個路口
    stopping: false, // 正在為紅燈／黃燈停車
    cruise: 12,
    speedScale: 1, // 這條路的速度倍率（真實地圖：巷子慢、大馬路快）
    pause: 0, // 被撞後愣住的時間
    stuck: 0, // 卡住多久了（等紅燈不算）
    blocked: 0, // 被玩家擋住多久了（之後按喇叭用）
    lateral: 0, // 偏離車道中心往右多少公尺（機車靠右騎）
    lateralBase: 0, // 平常靠右多少（真實地圖轉彎時回到車道中央，才不會擦到路角）
    avoidRight: false, // 公車太長，路口盡量不右轉（會壓到人行道）
    // 真實地圖的路口規則
    connPts: [], // 這次穿過路口的路線（取樣點）
    boxPts: [], // 已經開進路口時的路線
    boxNode: null, // 現在佔用哪個路口
    boxLane: null, // 從哪條車道開進路口
    yielding: false, // 正在讓別的車
    yieldTime: 0,
    blockedBy: null, // 前面擋住自己的車
  };
}

/** 路上車輛的清單（車款、顏色）；位置由 TrafficSystem.populate 決定。scooters：另外加幾台機車 */
export function planTrafficCars(count, seed, scooters = 0) {
  const rand = createRandom(seed);
  const types = typeWeights('traffic');
  const entry = (type) => ({ type, color: pickPaint(rand, type), x: 0, z: 0, yaw: 0, pool: 'traffic' });
  const list = Array.from({ length: count }, () => entry(pickWeighted(rand, types)));
  for (let k = 0; k < scooters; k++) list.push(entry('scooter'));
  return list;
}

/** 機車和市區公車不上高速公路 */
const allowedOnHighway = (car) => car.spec.kind !== 'scooter' && car.spec.kind !== 'bus';

/**
 * 車流：每台車有一位 AI 司機，決定油門、煞車與方向盤，真正的移動仍交給車輛物理，
 * 所以被玩家撞到時會真的被撞開。
 *
 * 司機會：沿著車道開、在路口直走或轉彎、紅燈停車、和前車保持距離、
 * 前方路口塞住時不開進去、遇到路中間的行人會停下來。
 *
 * 為了效能，車子只出現在玩家附近：離太遠而且玩家看不到時，就把它移到玩家附近另一條路上。
 */
export class TrafficSystem {
  constructor({ vehicles, network, lights, collision, highway = null, config, vehicleConfig, seed }) {
    this.vehicles = vehicles;
    this.network = network;
    this.lights = lights;
    this.collision = collision;
    this.config = config;
    this.vehicleConfig = vehicleConfig;
    this.rand = createRandom(seed);
    this.osm = Boolean(network.buildPath); // 真實道路（路口形狀不規則，要用路口淨空與讓車規則）
    this.cars = vehicles.cars.filter((car) => car.pool === 'traffic');
    // 高速公路的四條環狀車道（外側兩條、內側兩條）
    this.highwayLanes = highway ? highway.trafficLanes(STEP).map(prepareHighwayLane) : [];
    this._candidates = { grid: [], highway: [], x: Infinity, z: Infinity, min: -1, max: -1 };

    this.view = new ViewCheck(collision);
    this.speedFactor = 1; // 下雨時 AI 司機開慢一點（天氣系統會調整）
    this._recycleTimer = RECYCLE_INTERVAL;
    this._near = [];
    this._nearPeople = [];
    this._proj = { s: 0, index: 0, distance: 0, x: 0, z: 0, tx: 0, tz: 0 };
    this._frontProj = { s: 0, index: 0, distance: 0, x: 0, z: 0, tx: 0, tz: 0 };
    this._obstacle = { gap: Infinity, speed: 0, s: 0, car: null, pedestrian: null };
    this._spawnPoint = { x: 0, z: 0, tx: 1, tz: 0 };
  }

  /** 遊戲開始時，把車子散布在玩家附近的道路上（一開始就看得到車流） */
  populate(focus) {
    for (const car of this.cars) {
      if (!this._spawn(car, focus, 18, this.config.spawnMax, false)) this._spawn(car, focus, 18, Infinity, false);
    }
  }

  /**
   * 司機不開了：車子變成停在路上的車。
   * lost = false：玩家搶車（車子之後歸玩家，不會再有 NPC 來開）；
   * lost = true：被撞歪或偏離路線（車停穩後會試著回到最近的車道繼續開，回不去就等玩家看不到時移走）
   */
  release(car, lost = false) {
    car.ai = null;
    car.driven = false;
    car.lost = lost;
    car.lostTime = 0;
    Object.assign(car.controls, { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: false });
  }

  /**
   * 每格畫面在車輛物理之前呼叫。
   * ctx：focus 玩家位置、playerCar 玩家開的車、camera、pedestrians 路上的行人 [{ position, radius }]
   */
  update(dt, ctx) {
    if (!(dt > 0)) return;
    this._recycleTimer -= dt;
    if (this._recycleTimer <= 0) {
      this._recycleTimer = RECYCLE_INTERVAL;
      this._recycle(ctx);
    }
    for (const car of this.cars) {
      if (!car.ai || car === ctx.playerCar) continue;
      if (car.ai.mode === 'highway') this._driveHighway(car, car.ai, dt, ctx);
      else this._drive(car, car.ai, dt, ctx);
    }
  }

  /** 數一數有幾台車在高速公路上（測試用） */
  get highwayCount() {
    return this.cars.filter((car) => car.ai && car.ai.mode === 'highway').length;
  }

  // ---------- 司機 ----------

  _drive(car, ai, dt, ctx) {
    const path = ai.path;

    // 被撞了：先停下來愣一下
    if (car.impact > 2) ai.pause = Math.max(ai.pause, 1 + car.impact * 0.15);
    ai.pause = Math.max(0, ai.pause - dt);

    // 目前在路徑上的哪裡；過了路口就換到下一條車道，並決定下一個路口怎麼走
    let proj = path.project(car.position.x, car.position.z, ai.index, this._proj);
    ai.index = proj.index;
    ai.s = proj.s;
    if (ai.s >= ai.turnEndS) {
      this._plan(ai, ai.next, ai.conn.entryX, ai.conn.entryZ, ai.turnSpeed);
      proj = path.project(car.position.x, car.position.z, 0, this._proj);
      ai.index = proj.index;
      ai.s = proj.s;
    }
    // 車尾離開路口了：讓出路口
    if (ai.boxNode && ai.boxNode !== ai.node && ai.s > car.halfLength + 0.5) ai.boxNode = null;
    // 被撞得偏離車道太多或車頭歪掉：不開了（之後玩家看不到時會被移走）
    if (ai.pause <= 0 && (proj.distance > 4.5 || car.fx * proj.tx + car.fz * proj.tz < 0.35)) {
      this.release(car, true);
      return;
    }
    // 卡住了（撞到行道樹、燈桿或路緣）：慢慢倒車一小段，再重新開。後面有車或有人就馬上停
    if (ai.unstick > 0) {
      ai.unstick -= dt;
      const c = car.controls;
      c.throttle = 0;
      c.handbrake = false;
      c.steer = 0;
      if (!this._clearBehind(car, REAR_CHECK * 0.6, ctx)) {
        ai.unstick = 0; // 後面有車：不倒了，原地等
        c.brake = 0;
        c.autoBrake = true;
      } else if (car.forwardSpeed > -REVERSE_SPEED) {
        c.brake = 0.6; // 停下後繼續踩煞車 = 倒車
        c.autoBrake = false;
      } else {
        c.brake = 0; // 倒車夠快了：放開，讓它滑
        c.autoBrake = false;
      }
      if (ai.unstick <= 0) {
        ai.stuck = 0;
        ai.jammed = 0;
      }
      return;
    }

    // 真實地圖：機車轉彎前慢慢回到車道中央（路角有行道樹、燈桿）
    if (this.osm && ai.lateralBase !== 0) {
      const turning = ai.turn !== 'straight' && ai.s > ai.turnStartS - 8 && ai.s < ai.turnEndS + 4;
      ai.lateral += clamp((turning ? 0 : ai.lateralBase) - ai.lateral, -dt * 0.9, dt * 0.9);
    }

    const v = car.forwardSpeed;
    const front = ai.s + car.halfLength;
    let target = ai.cruise * ai.speedScale * this.speedFactor;

    // 轉彎前先減速；轉完彎慢慢加速（一邊轉一邊猛踩油門會甩出去）
    if (ai.turnSpeed < target && ai.s < ai.turnEndS) {
      const distance = Math.max(0, ai.turnStartS - front);
      target = Math.min(target, Math.sqrt(ai.turnSpeed * ai.turnSpeed + 2 * COMFORT_DECEL * distance));
    }
    if (ai.rampSpeed < target) target = Math.min(target, ai.rampSpeed + Math.max(0, ai.s) * 0.6);
    // 真實地圖：路段中間的急彎（OSM 的路有轉角）也要先減速，不然會衝出去
    if (this.osm) target = Math.min(target, this._cornerSpeed(ai, front, v));

    // 紅綠燈：紅燈停；黃燈來得及停就停，太近就直接開過去
    let stopAt = Infinity;
    const beforeLine = ai.stopS - front;
    if (!ai.committed) {
      if (beforeLine < -0.8) ai.committed = true;
      else if (ai.node.signalized) {
        const light = this.lights.state(ai.node, ai.group);
        if (light === 'green') ai.stopping = false;
        else if (light === 'red') ai.stopping = true;
        else if (!ai.stopping) {
          const needed = (v * v) / (2 * Math.max(beforeLine, 0.1));
          if (needed > 4) ai.committed = true;
          else ai.stopping = true;
        }
        if (ai.stopping) stopAt = beforeLine;
      }
    }

    if (ai.turn === 'stop') stopAt = Math.min(stopAt, beforeLine); // 死巷：開到底停下來

    // 前方的車與行人
    const obstacle = this._probe(car, ai, v, ctx);
    if (obstacle.gap < Infinity) {
      // 前面的路口塞住了：停在停止線等，不要卡在路口中間擋到別人
      if (!ai.committed && obstacle.speed < 2 && obstacle.s < ai.turnEndS + car.spec.length + MIN_GAP && beforeLine > -0.8) {
        stopAt = Math.min(stopAt, beforeLine);
      }
      const minGap = obstacle.pedestrian ? PEDESTRIAN_GAP : MIN_GAP;
      const desired = minGap + Math.max(0, v) * HEADWAY;
      const follow = obstacle.speed + (obstacle.gap - desired) * 0.7;
      const safe = Math.sqrt(Math.max(0, 2 * HARD_DECEL * (obstacle.gap - minGap)));
      target = Math.min(target, Math.max(0, Math.min(follow, safe)));
      // 真實地圖：被路上的行人擋住太久（行人卡在車前面）：慢慢往前推進，行人會被擠開
      if (this.osm && obstacle.pedestrian && obstacle.pedestrian.plan !== undefined && ai.blocked > 5) target = Math.max(target, 1);
    }
    // 真實地圖的路口：路口裡有會撞到的車就在停止線等；左轉讓直行、支道讓幹道、右方車先行
    if (this.osm) {
      // 已經決定要開過路口、卻在停止線前排隊停住了（前面塞車）：先讓出路口
      if (ai.committed && beforeLine > 0.5 && v < 0.5 && ai.boxNode === ai.node) {
        ai.committed = false;
        ai.boxNode = null;
      }
      if (!ai.committed && !ai.stopping && ai.turn !== 'stop') {
        const decide = beforeLine < (v * v) / (2 * COMFORT_DECEL) + 6;
        if (decide && this._mustWait(car, ai)) {
          stopAt = Math.min(stopAt, beforeLine);
          ai.yielding = true;
          ai.yieldTime += dt;
        } else {
          ai.yielding = false;
          ai.yieldTime = 0;
          if (decide && stopAt === Infinity && beforeLine < Math.max(1.5, (v * v) / (2 * HARD_DECEL) + 1)) ai.committed = true;
        }
      } else if (ai.committed) ai.yielding = false;
      if (ai.committed && ai.boxNode !== ai.node && ai.turn !== 'stop') this._enterBox(car, ai);
    }

    if (stopAt < Infinity) target = Math.min(target, Math.sqrt(2 * COMFORT_DECEL * Math.max(0, stopAt - 0.3)));
    if (ai.pause > 0) target = 0;

    this._applySpeed(car, v, target);
    this._applySteer(car, ai, v);

    // 卡住偵測：等紅燈、讓車、排隊等前面的車都不算（但兩台車互相擋住要算）
    const leader = obstacle.car;
    ai.blockedBy = leader;
    const queued = (ai.stopping && beforeLine < 20) || ai.yielding || (leader !== null && leader.ai !== null && leader.ai.stuck === 0 && leader.ai.blockedBy !== car);
    ai.stuck = v < 0.5 && !queued ? ai.stuck + dt : 0;
    // 「想往前開（目標速度夠快、在踩油門）卻開不動」才算被卡住；等紅燈、讓車、等前面的路口淨空都不算
    ai.jammed = target > 1.2 && v < 0.4 && car.controls.throttle > 0 ? (ai.jammed ?? 0) + dt : 0;
    // 前面沒有車也沒有人卻開不動：被樹、燈桿或路緣卡住，確認後面沒車才倒車再試
    // （最多三次，之後等玩家看不到時移走）。被別的車擋住就只是等，不倒車
    if (
      this.osm &&
      ai.jammed > JAM_TIME &&
      ai.unsticks < 3 &&
      obstacle.pedestrian === null &&
      (leader === null || obstacle.gap > 3) &&
      !this._carNear(car, 1, 3) &&
      this._clearBehind(car, REAR_CHECK, ctx)
    ) {
      ai.unstick = 1.6;
      ai.unsticks++;
      ai.jammed = 0;
    }
    const blockedByPlayer = obstacle.pedestrian !== null || (leader !== null && leader === ctx.playerCar);
    ai.blocked = blockedByPlayer && obstacle.gap < 8 && v < 1 ? ai.blocked + dt : 0;
  }

  /** 高速公路上的司機：沿著環狀車道開、彎道前減速、和前車保持距離（沒有紅綠燈和路口） */
  _driveHighway(car, ai, dt, ctx) {
    const loop = ai.loop;
    if (car.impact > 2) ai.pause = Math.max(ai.pause, 1 + car.impact * 0.15);
    ai.pause = Math.max(0, ai.pause - dt);

    let proj = ai.path.project(car.position.x, car.position.z, ai.index, this._proj);
    if (proj.index > HW_REPLAN) {
      this._planHighway(ai, (ai.loopStart + proj.index - 2) % loop.count);
      proj = ai.path.project(car.position.x, car.position.z, 0, this._proj);
    }
    ai.index = proj.index;
    ai.s = proj.s;
    // 被撞得偏離車道、車頭歪掉、或掉下橋：不開了
    if (car.position.y < loop.y - 1.5 || (ai.pause <= 0 && (proj.distance > 4.5 || car.fx * proj.tx + car.fz * proj.tz < 0.35))) {
      this.release(car, true);
      return;
    }

    const v = car.forwardSpeed;
    const front = (ai.loopStart + ai.index + Math.ceil(car.halfLength / STEP)) % loop.count;
    let target = Math.min(ai.cruise * this.speedFactor, loop.vsafe[front]);
    const obstacle = this._probe(car, ai, v, ctx);
    if (obstacle.gap < Infinity) {
      const minGap = obstacle.pedestrian ? PEDESTRIAN_GAP : MIN_GAP;
      const desired = minGap + Math.max(0, v) * HEADWAY;
      const follow = obstacle.speed + (obstacle.gap - desired) * 0.5;
      const safe = Math.sqrt(Math.max(0, 2 * HARD_DECEL * (obstacle.gap - minGap)));
      target = Math.min(target, Math.max(0, Math.min(follow, safe)));
    }
    if (ai.pause > 0) target = 0;

    this._applySpeed(car, v, target, HW_THROTTLE);
    this._applySteer(car, ai, v);

    const leader = obstacle.car;
    const queued = leader !== null && leader.ai !== null && leader.ai.stuck === 0;
    ai.stuck = v < 0.5 && !queued ? ai.stuck + dt : 0;
    const blockedByPlayer = obstacle.pedestrian !== null || (leader !== null && leader === ctx.playerCar);
    ai.blocked = blockedByPlayer && obstacle.gap < 8 && v < 1 ? ai.blocked + dt : 0;
  }

  /** 高速公路的路徑：從環狀車道第 k0 個點開始，往前排 HW_WINDOW 個點 */
  _planHighway(ai, k0) {
    const loop = ai.loop;
    const path = ai.path;
    path.clear();
    for (let m = 0; m <= HW_WINDOW; m++) {
      const k = (k0 + m) % loop.count;
      path.push(loop.x[k], loop.z[k]);
    }
    ai.loopStart = k0;
    ai.index = 0;
    ai.s = 0;
    ai.rampSpeed = Infinity;
  }

  /** 沿著自己的路徑往前看，找出最近的車或行人 */
  _probe(car, ai, v, ctx) {
    const result = this._obstacle;
    result.gap = Infinity;
    result.speed = 0;
    result.s = 0;
    result.car = null;
    result.pedestrian = null;

    const range = Math.max(18, v * 3.2 + 12);
    const px = car.position.x;
    const pz = car.position.z;
    const reach = range + 6;
    const near = this._near;
    near.length = 0;
    const py = car.position.y;
    for (const other of this.vehicles.cars) {
      if (other === car) continue;
      const dx = other.position.x - px;
      const dz = other.position.z - pz;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (Math.abs(other.position.y - py) > 2.5) continue; // 高架橋上和橋下互不影響
      if (dx * car.fx + dz * car.fz < -other.radius) continue; // 在後面的不用管
      near.push(other);
    }
    const pedestrians = this._nearPeople;
    pedestrians.length = 0;
    for (const person of ctx.pedestrians) {
      const dx = person.position.x - px;
      const dz = person.position.z - pz;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (Math.abs(person.position.y - py) > 2.5) continue;
      if (dx * car.fx + dz * car.fz < -2) continue;
      pedestrians.push(person);
    }
    if (near.length === 0 && pedestrians.length === 0) return result;

    const path = ai.path;
    const baseWidth = car.halfWidth + 0.3;
    // 急轉彎（窄巷路口）：車身會甩出路線外，轉彎那一段要看寬一點，才不會擦撞停在停止線的車
    const tight = this.osm && ai.turnSpeed < TIGHT_TURN_SPEED;
    const wideFrom = ai.turnStartS - car.halfLength;
    const wideTo = ai.turnEndS + car.halfLength;
    const front = ai.s + car.halfLength;
    const startS = ai.s + car.halfLength * 0.5;
    const endS = ai.s + range;
    const lateral = ai.lateral;
    for (let i = ai.index + 1; i < path.count; i++) {
      const sv = path.s[i];
      if (sv < startS) continue;
      if (sv > endS) break;
      let x = path.x[i];
      let z = path.z[i];
      if (lateral !== 0) {
        // 機車看的是自己那條線（車道中心往右偏）
        const tx = x - path.x[i - 1];
        const tz = z - path.z[i - 1];
        const length = Math.hypot(tx, tz) || 1;
        x -= (tz / length) * lateral;
        z += (tx / length) * lateral;
      }
      const halfWidth = tight && sv >= wideFrom && sv <= wideTo ? baseWidth + TIGHT_TURN_MARGIN : baseWidth;
      for (const other of near) {
        if (distanceToObb(other, x, z) < halfWidth) {
          result.gap = Math.max(0, sv - front - STEP * 0.5);
          result.speed = Math.max(0, other.vx * car.fx + other.vz * car.fz);
          result.s = sv;
          result.car = other;
          return result;
        }
      }
      for (const person of pedestrians) {
        const r = halfWidth + person.radius + 0.8;
        const dx = person.position.x - x;
        const dz = person.position.z - z;
        if (dx * dx + dz * dz < r * r) {
          result.gap = Math.max(0, sv - front - STEP * 0.5);
          result.s = sv;
          result.pedestrian = person;
          return result;
        }
      }
    }
    return result;
  }

  /**
   * 車尾後方 distance 公尺內（車寬範圍）沒有別的車、也沒有行人：可以安全倒車
   */
  _clearBehind(car, distance, ctx) {
    const back = car.halfLength;
    const halfWidth = car.halfWidth;
    const px = car.position.x;
    const pz = car.position.z;
    const reach = back + distance + 6;
    for (const other of this.vehicles.cars) {
      if (other === car) continue;
      const dx = other.position.x - px;
      const dz = other.position.z - pz;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (Math.abs(other.position.y - car.position.y) > 2.5) continue;
      if (dx * car.fx + dz * car.fz > other.radius) continue; // 在前面的不用管
      for (let d = 0.3; d <= distance + 0.01; d += 0.8) {
        const bx = px - car.fx * (back + d);
        const bz = pz - car.fz * (back + d);
        for (const side of [-halfWidth, 0, halfWidth]) {
          if (distanceToObb(other, bx + car.rx * side, bz + car.rz * side) < 0.45) return false;
        }
      }
    }
    for (const person of ctx.pedestrians ?? []) {
      const dx = person.position.x - px;
      const dz = person.position.z - pz;
      const along = -(dx * car.fx + dz * car.fz);
      if (along < back - 0.5 || along > back + distance + 1) continue;
      if (Math.abs(dx * car.rx + dz * car.rz) < halfWidth + person.radius + 0.5) return false;
    }
    return true;
  }

  /** 車頭前方 distance 公尺內（車寬左右各多 margin）有沒有別的車（不在自己路線上、斜斜擋住的也算） */
  _carNear(car, margin, distance) {
    const front = car.halfLength;
    const halfWidth = car.halfWidth + margin;
    const px = car.position.x;
    const pz = car.position.z;
    const reach = front + distance + 6;
    for (const other of this.vehicles.cars) {
      if (other === car) continue;
      const dx = other.position.x - px;
      const dz = other.position.z - pz;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (Math.abs(other.position.y - car.position.y) > 2.5) continue;
      if (dx * car.fx + dz * car.fz < -other.radius) continue;
      for (let d = 0; d <= distance + 0.01; d += 0.8) {
        const fx = px + car.fx * (front + d);
        const fz = pz + car.fz * (front + d);
        for (const side of [-halfWidth, 0, halfWidth]) {
          if (distanceToObb(other, fx + car.rx * side, fz + car.rz * side) < 0.4) return true;
        }
      }
    }
    return false;
  }

  /**
   * 被撞歪、偏離路線而停在路上的車（司機放棄了）：找最近、方向差不多的車道，換一位司機從這裡繼續開。
   * 找不到就回傳 false（之後等玩家看不到時移走）。只用在真實地圖。
   */
  _readopt(car) {
    if (!this.osm) return false;
    const px = car.position.x;
    const pz = car.position.z;
    let best = null;
    let bestScore = Infinity;
    for (const lane of this.network.lanes) {
      if (!lane.core) continue;
      if (px < lane.minX - READOPT_AHEAD || px > lane.maxX + READOPT_AHEAD || pz < lane.minZ - READOPT_AHEAD || pz > lane.maxZ + READOPT_AHEAD) continue;
      if (lane.line && (car.spec.kind === 'truck' || car.spec.kind === 'bus') && (lane.rank <= 1 || lane.width < 3)) continue;
      const line = lane.line;
      for (let i = 0; i < line.count - 1; i++) {
        const ax = line.x[i];
        const az = line.z[i];
        const dx = line.x[i + 1] - ax;
        const dz = line.z[i + 1] - az;
        const len2 = dx * dx + dz * dz;
        if (len2 < 1e-6) continue;
        const len = Math.sqrt(len2);
        const align = (car.fx * dx + car.fz * dz) / len;
        if (align < READOPT_ALIGN) continue;
        const t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
        const d = Math.hypot(ax + dx * t - px, az + dz * t - pz);
        if (d > READOPT_AHEAD) continue;
        const remaining = lane.length - (line.s[i] + len * t);
        if (remaining < 2) continue; // 已經在車道盡頭（路口裡）：接不回去
        let score = d + (1 - align) * 4;
        if (d > READOPT_DISTANCE) {
          // 停在路口裡：前方不遠處有一條方向差不多的車道起點，直直開過去接上
          if (i !== 0 || t > 0 || d > READOPT_AHEAD) continue;
          const toX = (ax - px) / d;
          const toZ = (az - pz) / d;
          if (car.fx * toX + car.fz * toZ < 0.8) continue;
          score = 2 + d * 0.5 + (1 - align) * 4;
        }
        if (score < bestScore) {
          bestScore = score;
          best = lane;
        }
      }
    }
    if (!best) return false;
    car.wake();
    car.driven = true;
    car.lost = false;
    const ai = this._initDriver(car);
    const kind = car.spec.kind;
    ai.mode = 'grid';
    ai.loop = null;
    ai.cruise = this.config.cruiseSpeed * (kind === 'scooter' ? 1.05 : kind === 'bus' ? 0.8 : kind === 'truck' ? 0.9 : 1);
    ai.pause = 0.6;
    ai.stuck = 0;
    ai.blocked = 0;
    ai.lateral = 0; // 先回到車道中央（機車之後慢慢靠右）
    this._plan(ai, best, px, pz, 2);
    return true;
  }

  /** 前方路線上的彎道：最快能用多快開到這裡（彎越急越慢；看得到彎道就開始慢慢減速） */
  _cornerSpeed(ai, front, v) {
    const path = ai.path;
    const horizon = front + Math.max(12, (v * v) / (2 * COMFORT_DECEL) + 6);
    let limit = Infinity;
    const n = path.count;
    let back = Math.max(0, ai.index - 8); // 往前（車後方）看的那一端
    let ahead = 0; // 往後（車前方）看的那一端
    for (let i = Math.max(1, ai.index + 1); i < n - 1; i++) {
      const sv = path.s[i];
      if (sv > horizon) break;
      // 這個點前後各 CORNER_WINDOW 公尺內，路線一共轉了多少角度（OSM 的小轉折不算急彎）
      while (back + 1 < i && path.s[back + 1] <= sv - CORNER_WINDOW) back++;
      if (ahead < i + 1) ahead = i + 1;
      while (ahead + 1 < n && path.s[ahead] < sv + CORNER_WINDOW) ahead++;
      const ax = path.x[back + 1] - path.x[back];
      const az = path.z[back + 1] - path.z[back];
      const bx = path.x[ahead] - path.x[ahead - 1];
      const bz = path.z[ahead] - path.z[ahead - 1];
      if (Math.hypot(ax, az) < 0.05 || Math.hypot(bx, bz) < 0.05) continue;
      const theta = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz));
      if (theta < 0.2) continue;
      const radius = (path.s[ahead] - path.s[back]) / theta;
      const corner = Math.max(CORNER_MIN_SPEED, Math.sqrt(CORNER_ACCEL * radius));
      const allowed = Math.sqrt(corner * corner + 2 * COMFORT_DECEL * Math.max(0, sv - front));
      if (allowed < limit) limit = allowed;
    }
    return limit;
  }

  /** 開進路口：登記佔用路口（其他會撞到的車會在停止線等） */
  _enterBox(car, ai) {
    const node = ai.node;
    const box = node.box ?? (node.box = []);
    if (!box.includes(car)) box.push(car);
    ai.boxNode = node;
    ai.boxLane = ai.lane;
    ai.boxPts.length = 0;
    for (const v of ai.connPts) ai.boxPts.push(v);
  }

  /** 要不要在停止線等：路口裡有會撞到的車，或有該先走的車快到了 */
  _mustWait(car, ai) {
    const node = ai.node;
    const box = node.box;
    if (box) {
      for (let i = box.length - 1; i >= 0; i--) {
        const other = box[i];
        if (other === car) continue;
        const oa = other.ai;
        if (!oa || oa.boxNode !== node) {
          box.splice(i, 1); // 已經開走（或被移走）的車
          continue;
        }
        if (oa.boxLane === ai.lane) continue; // 同一條車道：跟著前車就好
        if (pathsConflict(ai.connPts, oa.boxPts)) return true;
      }
    }
    if (ai.yieldTime > YIELD_PATIENCE) return false; // 大家互相讓：等太久就先走（路口裡有車時上面已經擋住了）
    const tx = ai.lane.tx1;
    const tz = ai.lane.tz1;
    const px = car.position.x;
    const pz = car.position.z;
    for (const other of this.cars) {
      const oa = other.ai;
      if (other === car || !oa || oa.mode !== 'grid' || oa.node !== node || oa.committed || oa.stopping) continue;
      if (oa.lane === ai.lane) continue;
      const dx = other.position.x - px;
      const dz = other.position.z - pz;
      if (dx * dx + dz * dz > 70 * 70) continue;
      const distance = oa.stopS - (oa.s + other.halfLength);
      if (distance > 45 || distance / Math.max(other.forwardSpeed, 2) > YIELD_HORIZON) continue;
      // 對方有沒有路權
      let priority;
      if (node.signalized) priority = ai.turn === 'left' && oa.turn !== 'left'; // 綠燈左轉要讓對向直行、右轉
      else if (oa.lane.rank !== ai.lane.rank) priority = oa.lane.rank > ai.lane.rank; // 支道讓幹道
      else if ((ai.turn === 'straight') !== (oa.turn === 'straight')) priority = oa.turn === 'straight'; // 轉彎讓直行
      else priority = -tz * oa.lane.tx1 + tx * oa.lane.tz1 < -0.5; // 左方車讓右方車
      if (!priority) continue;
      if (pathsConflict(ai.connPts, oa.connPts)) return true;
    }
    return false;
  }

  /** 依照目標速度踩油門或煞車（maxThrottle：油門最多踩幾成） */
  _applySpeed(car, v, target, maxThrottle = 0.45) {
    const c = car.controls;
    c.handbrake = false;
    if (target < 0.25 && v < 1.5) {
      // 停住（踩住煞車，不會變成倒車）
      c.throttle = 0;
      c.brake = 0;
      c.autoBrake = true;
      return;
    }
    c.autoBrake = false;
    const error = target - v;
    if (error > 0) {
      c.throttle = clamp(0.18 + error * 0.12, 0, maxThrottle); // 一般司機不會把油門踩到底
      c.brake = 0;
    } else if (error > -0.5) {
      c.throttle = 0; // 放開油門滑行
      c.brake = 0;
    } else {
      c.throttle = 0;
      if (v > 0.6) {
        c.brake = clamp(-error * 0.2, 0.05, 1);
      } else {
        c.brake = 0;
        c.autoBrake = true;
      }
    }
  }

  /**
   * 方向盤（Stanley 控制）：看前輪偏離路徑多少、車頭歪了多少，往回修正。
   * 轉小彎時也貼得住路線，不會像「瞄準遠方一點」那樣切太大圈。
   */
  _applySteer(car, ai, v) {
    const halfBase = car.spec.wheelbase * 0.5;
    const frontX = car.position.x + car.fx * halfBase;
    const frontZ = car.position.z + car.fz * halfBase;
    const p = ai.path.project(frontX, frontZ, ai.index, this._frontProj);
    // 前輪偏離路徑的距離（偏左為正）、車頭方向和路徑方向的夾角（偏左為正）
    const offset = (frontX - p.x) * p.tz - (frontZ - p.z) * p.tx + ai.lateral; // 機車要的位置在車道中心右邊
    const headingError = Math.atan2(car.fx * p.tz - car.fz * p.tx, car.fx * p.tx + car.fz * p.tz);
    const angle = -headingError - Math.atan2(STEER_GAIN * offset, Math.max(0, v) + STEER_SOFTENING); // 往左為正
    const cfg = this.vehicleConfig;
    const limit = (car.spec.maxSteer ?? cfg.maxSteer) / (1 + Math.abs(v) / cfg.steerFalloff);
    car.controls.steer = clamp(angle / limit, -1, 1);
  }

  /**
   * 規劃路徑：目前車道剩下的部分 → 穿過路口 → 下一條車道。
   * rampSpeed：剛轉完彎時的速度，接下來幾公尺從這個速度慢慢加速
   */
  _plan(ai, lane, entryX, entryZ, rampSpeed = Infinity) {
    ai.rampSpeed = rampSpeed;
    const choice = this.network.chooseNext(lane, this.rand, ai.avoidRight, ai.big);
    ai.unsticks = 0;
    if (this.network.buildPath) {
      // 真實道路：道路網自己排路徑（車道 → 路口曲線 → 下一條車道）
      const plan = this.network.buildPath(ai.path, lane, entryX, entryZ, choice, ai.big ? 7 : 0);
      ai.turnStartS = plan.turnStartS;
      ai.turnEndS = plan.turnEndS;
      ai.stopS = plan.stopS;
      ai.turnSpeed = plan.turnSpeed;
      ai.conn = plan.conn;
      ai.group = lane.group;
      ai.speedScale = lane.speed;
      // 穿過路口的路線（判斷會不會和別的車撞在一起）
      const pts = ai.connPts;
      const route = ai.path;
      pts.length = 0;
      if (plan.turnEndS < Infinity) {
        for (let i = 0; i < route.count; i++) {
          const sv = route.s[i];
          if (sv < plan.turnStartS - 1) continue;
          if (sv > plan.turnEndS + 3) break;
          pts.push(route.x[i], route.z[i]);
        }
      }
      ai.lane = lane;
      ai.next = choice.lane;
      ai.turn = choice.turn;
      ai.node = lane.to;
      ai.committed = false;
      ai.stopping = false;
      ai.index = 0;
      ai.s = 0;
      return;
    }
    ai.speedScale = 1;
    const conn = this.network.connector(lane, choice.turn, choice.lane);
    const path = ai.path;
    path.clear();
    path.line(entryX, entryZ, conn.exitX, conn.exitZ);
    ai.turnStartS = path.length;
    if (conn.arc) path.arc(conn.cx, conn.cz, conn.radius, conn.startAngle, conn.sweep);
    else path.line(conn.exitX, conn.exitZ, conn.entryX, conn.entryZ);
    ai.turnEndS = path.length;
    path.line(conn.entryX, conn.entryZ, choice.lane.x1, choice.lane.z1);

    const h = HEADINGS[lane.heading];
    ai.stopS = (lane.x1 - entryX) * h.dx + (lane.z1 - entryZ) * h.dz - STOP_BACK;
    ai.lane = lane;
    ai.next = choice.lane;
    ai.turn = choice.turn;
    ai.conn = conn;
    ai.turnSpeed =
      choice.turn === 'straight' ? Infinity : choice.turn === 'right' ? this.config.rightTurnSpeed : this.config.leftTurnSpeed;
    ai.node = lane.to;
    ai.group = h.group;
    ai.committed = false;
    ai.stopping = false;
    ai.index = 0;
    ai.s = 0;
  }

  // ---------- 車子出現與移走 ----------

  /** 離玩家太遠（而且玩家看不到）的車，移到玩家附近另一條路上 */
  _recycle(ctx) {
    const cfg = this.config;
    const focus = ctx.focus;
    const view = this.view;
    view.read(ctx.camera);
    for (const car of this.cars) {
      if (car === ctx.playerCar) {
        car.lost = false; // 玩家開過的車就是玩家的，不會再有 NPC 來開
        continue;
      }
      const p = car.position;
      const distance = Math.hypot(p.x - focus.x, p.z - focus.z);
      // 司機放棄的車：停穩後試著回到最近的車道繼續開；回不去、擋在路上太久，就等玩家看不到時移走
      if (!car.ai && car.lost) {
        car.lostTime += RECYCLE_INTERVAL;
        const speed = Math.hypot(car.vx, car.vz);
        if (car.lostTime >= LOST_SETTLE && speed < 1 && this._readopt(car)) continue;
        const force = car.lostTime >= STUCK_FORCE && distance > STUCK_FORCE_DISTANCE;
        if (car.lostTime >= LOST_REMOVE && (force || !view.visible(p.x, p.y + 1, p.z))) {
          this._spawn(car, focus, cfg.spawnMin, cfg.spawnMax, true);
          continue;
        }
      }
      let move = false;
      const radius = car.ai && car.ai.mode === 'highway' ? cfg.despawnRadius + 60 : cfg.despawnRadius; // 高速公路視野開闊，車子留久一點
      if (distance > cfg.despawnFar) move = true;
      else if (distance > radius) move = !view.visible(p.x, p.y + 1, p.z);
      else if (!car.ai && distance > 90) move = !view.visible(p.x, p.y + 1, p.z); // 沒人開的車
      else if (car.ai && car.ai.stuck > STUCK_FORCE && distance > STUCK_FORCE_DISTANCE) move = true; // 互相擋住、一直動不了
      else if (car.ai && car.ai.stuck > 30 && distance > 40) move = !view.visible(p.x, p.y + 1, p.z);
      if (move) this._spawn(car, focus, cfg.spawnMin, cfg.spawnMax, true);
    }
  }

  _spawn(car, focus, minDistance, maxDistance, hidden) {
    const { grid, highway } = this._spawnCandidates(focus, minDistance, maxDistance);
    // 高速公路上的車還不夠多：優先放到高速公路上（機車、公車不上高速公路）
    let onHighway = 0;
    let eligible = 0;
    for (const other of this.cars) {
      if (!allowedOnHighway(other)) continue;
      eligible++;
      if (other !== car && other.ai && other.ai.mode === 'highway') onHighway++;
    }
    const preferHighway = allowedOnHighway(car) && highway.length > 0 && (onHighway < eligible * HW_SHARE || grid.length === 0);
    if (preferHighway) {
      for (let attempt = 0; attempt < 30; attempt++) {
        const pick = highway[Math.floor(this.rand.next() * highway.length)];
        if (this._spawnOnHighway(car, pick, focus, minDistance, maxDistance, hidden)) return true;
      }
    }
    if (grid.length === 0) return false;
    for (let attempt = 0; attempt < 40; attempt++) {
      const lane = grid[Math.floor(this.rand.next() * grid.length)];
      if (lane.line && (car.spec.kind === 'truck' || car.spec.kind === 'bus') && (lane.rank <= 1 || lane.width < 3)) continue; // 大車不放在窄巷
      const along = this.rand.range(3, lane.length - 10);
      const p = this._lanePoint(lane, along);
      const distance = Math.hypot(p.x - focus.x, p.z - focus.z);
      if (distance < minDistance || distance > maxDistance) continue;
      const y = this.vehicles.heightAt(p.x, p.z, -Infinity); // 地面高度（真實地圖有地形起伏）
      if (!this._isClear(car, p.x, y, p.z, 14)) continue;
      if (hidden && this.view.visible(p.x, y + 1, p.z)) continue;
      this._place(car, lane, p, y);
      return true;
    }
    return false;
  }

  /** 車道上距離起點 along 的位置與方向 */
  _lanePoint(lane, along) {
    const p = this._spawnPoint;
    if (lane.line) return lane.line.at(along, p);
    const h = HEADINGS[lane.heading];
    p.x = lane.x0 + h.dx * along;
    p.z = lane.z0 + h.dz * along;
    p.tx = h.dx;
    p.tz = h.dz;
    return p;
  }

  /**
   * 可以出生的地方：離玩家 minDistance～maxDistance 之間的市區車道，以及高速公路車道上的一段段。
   * 城市很大，只挑玩家附近的（玩家移動不到 8 公尺時沿用上次的結果）。
   */
  _spawnCandidates(focus, minDistance, maxDistance) {
    const cache = this._candidates;
    if (cache.min === minDistance && cache.max === maxDistance && Math.hypot(focus.x - cache.x, focus.z - cache.z) < 8) return cache;
    const list = cache.grid;
    list.length = 0;
    cache.highway.length = 0;
    for (const lane of this.network.lanes) {
      if (lane.line && (lane.length < 16 || lane.deadEnd || lane.blocked || lane.core === false)) continue; // 真實道路：太短的路段、死巷、被路邊停車擋住的車道不放車
      const nearX = clamp(focus.x, lane.minX ?? Math.min(lane.x0, lane.x1), lane.maxX ?? Math.max(lane.x0, lane.x1));
      const nearZ = clamp(focus.z, lane.minZ ?? Math.min(lane.z0, lane.z1), lane.maxZ ?? Math.max(lane.z0, lane.z1));
      if (Math.hypot(nearX - focus.x, nearZ - focus.z) > maxDistance) continue;
      const far = Math.max(Math.hypot(lane.x0 - focus.x, lane.z0 - focus.z), Math.hypot(lane.x1 - focus.x, lane.z1 - focus.z));
      if (far < minDistance) continue;
      list.push(lane);
    }
    for (const loop of this.highwayLanes) {
      for (let k0 = 0; k0 < loop.count; k0 += HW_CHUNK) {
        const k = Math.min(loop.count - 1, k0 + HW_CHUNK / 2);
        const d = Math.hypot(loop.x[k] - focus.x, loop.z[k] - focus.z);
        if (d < minDistance - 40 || d > maxDistance + HW_SPAWN_EXTRA + 40) continue;
        cache.highway.push({ loop, k0 });
      }
    }
    cache.x = focus.x;
    cache.z = focus.z;
    cache.min = minDistance;
    cache.max = maxDistance;
    return cache;
  }

  /** 在高速公路車道的某一段上找位置放車 */
  _spawnOnHighway(car, pick, focus, minDistance, maxDistance, hidden) {
    const { loop } = pick;
    const k = (pick.k0 + Math.floor(this.rand.next() * HW_CHUNK)) % loop.count;
    const x = loop.x[k];
    const z = loop.z[k];
    const distance = Math.hypot(x - focus.x, z - focus.z);
    if (distance < minDistance || distance > maxDistance + HW_SPAWN_EXTRA) return false;
    if (!this._isClear(car, x, loop.y, z, 16)) return false;
    if (hidden && distance < HW_VISIBLE_SPAWN && this.view.visible(x, loop.y + 1, z)) return false;
    this._placeHighway(car, loop, k);
    return true;
  }

  /** 這個位置能不能放一台車：和車道上的車保持距離，也不能壓到停在路邊的車 */
  _isClear(self, x, y, z, radius) {
    for (const other of this.vehicles.cars) {
      if (other === self) continue;
      const dx = other.position.x - x;
      const dz = other.position.z - z;
      if (dx * dx + dz * dz > radius * radius) continue;
      if (Math.abs(other.position.y - y) > 2.5) continue;
      if (other.pool === 'traffic' || other.driven) return false;
      if (distanceToObb(other, x, z) < self.halfWidth + 0.4) return false;
    }
    return true;
  }

  /** 把車放到 (x, y, z)、車頭朝 yaw，準備好讓 AI 司機開 */
  _prepare(car, x, y, z, yaw) {
    car.place(x, y, z, yaw);
    car.followGround(this.vehicles.heightAt, 0, true);
    car.setHome();
    car.wake();
    car.driven = true;
    car.lost = false;
    return this._initDriver(car);
  }

  /** 準備一位新的 AI 司機（車子留在原地） */
  _initDriver(car) {
    car.impact = 0;
    car.impactTimer = 0;
    car.bodyPitch = 0;
    car.bodyRoll = 0;
    const ai = car.ai ?? (car.ai = createDriver());
    const kind = car.spec.kind;
    ai.lateral = kind === 'scooter' ? this.rand.range(0.8, 1.25) : 0;
    ai.lateralBase = ai.lateral;
    ai.avoidRight = kind === 'bus';
    ai.big = kind === 'bus' || kind === 'truck'; // 大車不進窄巷
    ai.unstick = 0;
    ai.unsticks = 0;
    ai.jammed = 0;
    ai.boxNode = null;
    ai.yielding = false;
    ai.yieldTime = 0;
    ai.blockedBy = null;
    return ai;
  }

  _placeHighway(car, loop, k) {
    const next = (k + 1) % loop.count;
    const dx = loop.x[next] - loop.x[k];
    const dz = loop.z[next] - loop.z[k];
    const length = Math.hypot(dx, dz) || 1;
    const ai = this._prepare(car, loop.x[k], loop.y, loop.z[k], Math.atan2(-dx, -dz));
    ai.mode = 'highway';
    ai.loop = loop;
    ai.cruise = (this.config.highwaySpeed ?? 26) * this.rand.range(0.85, 1.1) * (car.spec.kind === 'truck' ? 0.85 : 1);
    ai.pause = 0;
    ai.stuck = 0;
    ai.blocked = 0;
    this._planHighway(ai, (k - 2 + loop.count) % loop.count);
    const speed = Math.min(ai.cruise, loop.vsafe[k]) * 0.85;
    car.vx = (dx / length) * speed;
    car.vz = (dz / length) * speed;
    this.vehicles.randomizeLook(car, this.rand);
    this.vehicles.refresh(car);
  }

  _place(car, lane, p, y = 0) {
    const { x, z, tx, tz } = p;
    const yaw = Math.atan2(-tx, -tz);
    const ai = this._prepare(car, x, y, z, yaw);
    // 機車放在車道中心右邊（右邊 = 行進方向順時針轉 90 度）
    if (ai.lateral !== 0) car.place(x - tz * ai.lateral, car.position.y, z + tx * ai.lateral, yaw);
    const kind = car.spec.kind;
    const pace = kind === 'scooter' ? this.rand.range(0.95, 1.2) : kind === 'bus' ? 0.8 : kind === 'truck' ? 0.9 : this.rand.range(0.85, 1.12);
    ai.mode = 'grid';
    ai.loop = null;
    ai.cruise = this.config.cruiseSpeed * pace;
    ai.pause = 0;
    ai.stuck = 0;
    ai.blocked = 0;
    this._plan(ai, lane, x, z);
    const speed = ai.cruise * ai.speedScale * 0.8;
    car.vx = tx * speed;
    car.vz = tz * speed;
    this.vehicles.randomizeLook(car, this.rand);
    this.vehicles.refresh(car);
  }

}
