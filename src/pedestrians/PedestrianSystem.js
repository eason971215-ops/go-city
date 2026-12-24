import { circleVsObb } from '../physics/obb.js';
import { clamp, damp, dampAngle } from '../utils/math.js';
import { createRandom } from '../utils/random.js';
import { ViewCheck } from '../world/ViewCheck.js';
import { PedestrianCrowd, randomLook } from './PedestrianModel.js';
import { distinct } from '../player/People.js'; // [人物細緻]
import { estimateTemperature, taipeiNow } from '../world/LiveWeather.js';
import { CURB_LANE, HUB_INSET, INNER_LANE, SidewalkNetwork, WAIT_INSET } from './SidewalkNetwork.js';

const RADIUS = 0.26; // 行人的碰撞半徑
const ARRIVE = 0.4; // 離路線上的點這麼近就算走到了
const MIN_WALK_TIME = 6; // 綠燈至少還剩幾秒，才開始過馬路
const GRAVITY = 9.8;
const KNOCK_SPEED = 2.6; // 車子以超過這個速度（公尺/秒）撞上來，人就會被撞倒
const NEIGHBOR = 1.1; // 和其他行人保持的距離
const PLAYER_SPACE = 1.5; // 和玩家保持的距離
const BAND_MIN = 0.3; // 走路時離路緣至少這麼遠（不會不小心踩下馬路）
const BAND_MAX = 3.65; // 人行道的內側邊界（再進去就是建築）
const RECYCLE_INTERVAL = 0.5;
const RECYCLE_BUDGET = 12; // 每次最多搬幾個人（避免一次做太多檢查造成卡頓）
const GONE = 600; // 找不到新的位置時，離玩家這麼遠的行人先拿掉
const FAR_LOD = 70; // 超過這個距離的行人，每 3 格畫面才更新一次姿勢
const BEHIND = 18; // 在鏡頭後面超過這個距離的行人不畫
const INWARD = [
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 0],
]; // 人行道四邊往建築的方向（北、東、南、西）

function createPedestrian(index) {
  const waypoint = () => ({ x: 0, z: 0 });
  return {
    index,
    active: false,
    position: { x: 0, y: 0, z: 0 },
    radius: RADIUS,
    vx: 0,
    vz: 0,
    vy: 0,
    yaw: 0,
    walkSpeed: 1.4,
    runSpeed: 4,
    alert: 1, // 看到車子衝過來時，提早幾秒反應
    mode: 'walk', // walk 走路｜wait 等紅燈｜dodge 閃開｜down 被撞倒｜getup 爬起來
    plan: 'side', // side 沿著人行道｜curb 走到路邊等｜cross 過馬路｜return 從馬路走回人行道
    flee: 0, // 還要驚慌地跑幾秒
    timer: 0,
    stuck: 0,
    route: [waypoint(), waypoint(), waypoint(), waypoint()],
    routeLength: 0,
    wp: 0,
    block: null, // 要前往的轉角在哪個街區
    corner: 0,
    from: '', // 怎麼走到這個轉角的（cw、ccw、v、h），用來避免掉頭
    crossing: null,
    crossFar: waypoint(),
    crossHub: waypoint(),
    faceYaw: 0,
    laneJitter: 0,
    threatX: NaN,
    threatZ: NaN,
    sepX: 0,
    sepZ: 0,
    hidden: true,
    // 動作
    phase: 0,
    breath: 0,
    move: 0,
    run: 0,
    fall: 0,
    umbrella: 0, // 雨傘張開的程度 0～1
    look: null,
    act: null, // [上下車] 被拉下車、被綁架的人：{ pose, x, y, z, quaternion }，由 Boarding 控制
  };
}

/**
 * 路上的行人：沿著人行道散步、在路口等紅綠燈走斑馬線、互相讓路、閃開衝過來的車，
 * 被車撞到會跌倒，過一下再爬起來跑走。
 *
 * 和車流一樣，行人只出現在玩家附近：走太遠而且玩家看不到時，就換到玩家附近另一個地方。
 * 走到馬路上的行人會放進 onRoad，AI 司機看到會停車。
 */
export class PedestrianSystem {
  constructor({ scene, layout, roads, lights, collision, config, seed, walks = null }) {
    this.config = config;
    this.lights = lights;
    this.walks = walks ?? new SidewalkNetwork(layout, roads); // 真實地圖用自己的人行道網
    this.view = new ViewCheck(collision);
    this.rand = createRandom(seed);
    this.crowd = new PedestrianCrowd(scene, config.count);
    this.peds = Array.from({ length: config.count }, (_, i) => createPedestrian(i));
    this.onRoad = [];
    this.stats = { knockdowns: 0, dodges: 0, crossings: 0 };
    this.rain = 0; // 雨有多大 0～1：有帶傘的人會撐傘，沒帶傘的人走比較快
    // [人物細節] 氣溫（°C）：越冷穿外套的人越多。一開始用台北現在這個時間的平均氣溫，之後跟著遊戲的天氣
    const now = taipeiNow();
    this.temperature = estimateTemperature(now.hour, now.month, 0);
    this.onKnockDown = null; // (行人, 撞到他的車, 撞擊速度) => void：玩家撞到人要開罰單

    this._recycleTimer = RECYCLE_INTERVAL;
    this._recycleStart = 0;
    this._frame = 0;
    this._threats = [];
    this._cars = [];
    this._player = null;
    this._options = [];
    this._point = { x: 0, z: 0 };
    this._loc = { side: 0, along: 0, inset: 0 };
    this._hit = { nx: 0, nz: 0, depth: 0, px: 0, pz: 0 };
  }

  /** 遊戲開始時，把行人散布在玩家附近的人行道上 */
  populate(focus) {
    for (const ped of this.peds) {
      if (!this._spawn(ped, focus, 6, this.config.spawnMax, false)) this._spawn(ped, focus, 6, Infinity, false);
    }
    this._render(null);
  }

  /**
   * 每格畫面在車輛物理之後呼叫（這樣才知道車子這一格開到哪裡）。
   * ctx：focus 玩家位置、player、playerOnFoot、cars 所有車輛、camera
   */
  update(dt, ctx) {
    if (!(dt > 0)) return;
    this._frame++;
    this.rain = ctx.rain ?? 0;
    if (Number.isFinite(ctx.temperature)) this.temperature = ctx.temperature;
    this._recycleTimer -= dt;
    if (this._recycleTimer <= 0) {
      this._recycleTimer = RECYCLE_INTERVAL;
      this._recycle(ctx);
    }

    // 會衝上人行道的只有沒有 AI 司機的車（玩家開的、或被撞開滑走的車）
    this._cars = ctx.cars;
    this._player = ctx.playerOnFoot ? ctx.player : null;
    const threats = this._threats;
    threats.length = 0;
    for (const car of ctx.cars) if (!car.ai && car.speed > 4) threats.push(car);

    this._separate(ctx);
    for (const ped of this.peds) {
      if (!ped.active || ped.act) continue; // [上下車] 位置和姿勢由 Boarding 決定
      if (ped.mode === 'down') this._stepDown(ped, dt);
      else if (ped.mode === 'getup') this._stepGetUp(ped, dt);
      else {
        if (ped.mode === 'wait') this._stepWait(ped, dt);
        else if (ped.mode === 'dodge') this._stepDodge(ped, dt);
        else this._stepWalk(ped, dt);
        if (ped.mode === 'walk' || ped.mode === 'wait') this._watchForCars(ped);
      }
      this._touchCars(ped, ctx.cars);
      if (ped.mode !== 'down') ped.position.y = damp(ped.position.y, this.walks.groundAt(ped.position.x, ped.position.z), 25, dt);
      this._animate(ped, dt);
    }

    const onRoad = this.onRoad;
    onRoad.length = 0;
    for (const ped of this.peds) {
      if (ped.active && !ped.act && !this.walks.blockAt(ped.position.x, ped.position.z)) onRoad.push(ped);
    }
    this._render(ctx.camera);
  }

  // ---------- 走路 ----------

  _stepWalk(ped, dt) {
    const pos = ped.position;
    const target = ped.route[ped.wp];
    const dx = target.x - pos.x;
    const dz = target.z - pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist < ARRIVE) {
      pos.x += ped.vx * dt;
      pos.z += ped.vz * dt;
      ped.wp++;
      if (ped.wp >= ped.routeLength) this._arrive(ped);
      return;
    }

    const dirX = dx / dist;
    const dirZ = dz / dist;
    // 下雨時沒帶傘的人趕路（雨越大走越快，暴風雨時會小跑步）
    let speed = ped.flee > 0 ? ped.runSpeed : ped.walkSpeed * (ped.look.umbrella ? 1 : 1 + 0.8 * this.rain);
    if (ped.flee > 0) ped.flee -= dt;
    if (ped.plan === 'cross') {
      // 過馬路走快一點；綠燈結束了還沒走完就小跑步；有車子正要開過面前就先停一下
      speed *= this.lights.greenLeft(ped.crossing.node, ped.crossing.group) > 0 ? 1.15 : 1.7;
      if (this._carComing(pos.x + dirX * 1.8, pos.z + dirZ * 1.8, 1.6, pos.y)) speed = 0;
    } else if (ped.strip?.lane && ped.plan === 'side' && this._carComing(pos.x + dirX * 0.7, pos.z + dirZ * 0.7, 1.2, pos.y, 0.5)) {
      speed = 0; // [北台灣] 巷子路邊：車子貼著開過來，先停一下讓它過
    } else if (ped.plan === 'curb' && ped.wp === ped.routeLength - 1) {
      speed *= clamp(dist / 1.2, 0.35, 1); // 快到路邊時放慢
    }

    // 和別人保持距離；前面有人擋住時往空的那一邊閃（右手方向是 (-dirZ, dirX)）
    const opposition = Math.max(0, -(ped.sepX * dirX + ped.sepZ * dirZ));
    let sidestep = 0;
    if (opposition > 0.02) {
      const lateral = -ped.sepX * dirZ + ped.sepZ * dirX;
      sidestep = (Math.abs(lateral) > 0.08 ? Math.sign(lateral) : this._freeSide(ped, dirX, dirZ)) * opposition * 0.9;
    }
    // 玩家站在前面幾公尺的路上：提早繞開
    const player = this._player;
    if (player) {
      const ax = player.position.x - pos.x;
      const az = player.position.z - pos.z;
      const ahead = ax * dirX + az * dirZ;
      const lateral = -ax * dirZ + az * dirX; // 玩家在右邊為正
      if (ahead > 0.3 && ahead < 4 && Math.abs(lateral) < 0.9) {
        const side = Math.abs(lateral) > 0.15 ? -Math.sign(lateral) : this._freeSide(ped, dirX, dirZ);
        sidestep += side * (1 - ahead / 4) * 0.9;
      }
    }
    let wx = dirX + ped.sepX * 0.9 - dirZ * sidestep;
    let wz = dirZ + ped.sepZ * 0.9 + dirX * sidestep;
    const length = Math.hypot(wx, wz) || 1;
    const slow = clamp(1 - opposition * 0.7, 0.3, 1);
    wx = (wx / length) * speed * slow;
    wz = (wz / length) * speed * slow;
    ped.vx = damp(ped.vx, wx, 7, dt);
    ped.vz = damp(ped.vz, wz, 7, dt);
    pos.x += ped.vx * dt;
    pos.z += ped.vz * dt;
    this._keepOnSidewalk(ped);

    // 被擋住走不動太久：換一條路走
    ped.stuck = Math.hypot(ped.vx, ped.vz) < 0.15 ? ped.stuck + dt : Math.max(0, ped.stuck - dt);
    if (ped.stuck > 6) {
      ped.stuck = 0;
      this._replan(ped);
    }
  }

  /** 走到路線的終點：決定下一步 */
  _arrive(ped) {
    if (ped.plan === 'side') this._chooseAtHub(ped);
    else if (ped.plan === 'curb') {
      ped.mode = 'wait';
      ped.timer = -1;
    } else if (ped.plan === 'cross') {
      const crossing = ped.crossing;
      ped.block = crossing.block;
      ped.corner = crossing.corner;
      ped.from = crossing.vertical ? 'v' : 'h';
      this.stats.crossings++;
      this._chooseAtHub(ped);
    } else this._replan(ped);
  }

  /** 在轉角：沿著人行道轉彎、繼續走，或過馬路（不會掉頭走回去） */
  _chooseAtHub(ped) {
    const options = this._options;
    options.length = 0;
    const crossings = this.walks.crossingsAt(ped.block, ped.corner);
    if (ped.from !== 'ccw') options.push('cw', 1);
    if (ped.from !== 'cw') options.push('ccw', 1);
    if (ped.flee <= 0) {
      if (crossings[0] && ped.from !== 'v') options.push('v', 0.75);
      if (crossings[1] && ped.from !== 'h') options.push('h', 0.75);
    }
    let total = 0;
    for (let k = 1; k < options.length; k += 2) total += options[k];
    let roll = this.rand.next() * total;
    let choice = options[0];
    for (let k = 0; k < options.length; k += 2) {
      roll -= options[k + 1];
      if (roll <= 0) {
        choice = options[k];
        break;
      }
    }
    if (choice === 'cw') this._routeAlongSide(ped, ped.block, ped.corner, HUB_INSET, true);
    else if (choice === 'ccw') this._routeAlongSide(ped, ped.block, (ped.corner + 3) % 4, this.walks.size - HUB_INSET, false);
    else this._startCrossing(ped, choice === 'v' ? crossings[0] : crossings[1]);
  }

  /** 沿著街區的某一邊走到下一個轉角（cw：順時針、走內側；逆時針走外側） */
  _routeAlongSide(ped, block, side, along, cw) {
    const w = this.walks;
    const lane = (cw ? INNER_LANE : CURB_LANE) + ped.laneJitter;
    const near = HUB_INSET + 2.5;
    const far = w.size - HUB_INSET - 2.5;
    let n = 0;
    if (cw) {
      const start = Math.max(along + 1.5, near);
      if (start < far) {
        w.point(block, side, start, lane, ped.route[n++]);
        w.point(block, side, far, lane, ped.route[n++]);
      }
    } else {
      const start = Math.min(along - 1.5, far);
      if (start > near) {
        w.point(block, side, start, lane, ped.route[n++]);
        w.point(block, side, near, lane, ped.route[n++]);
      }
    }
    ped.corner = cw ? (side + 1) % 4 : side;
    w.hub(block, ped.corner, ped.route[n++]);
    ped.block = block;
    ped.from = cw ? 'cw' : 'ccw';
    ped.routeLength = n;
    ped.wp = 0;
    ped.plan = 'side';
    ped.mode = 'walk';
    ped.crossing = null;
  }

  /** 走到斑馬線的路邊等紅綠燈 */
  _startCrossing(ped, crossing) {
    const w = this.walks;
    const hub = w.hub(ped.block, ped.corner, this._point);
    const along = this.rand.range(-0.8, 0.8); // 不要每個人都站在同一個點
    const inset = WAIT_INSET + this.rand.range(0, 0.35);
    const wait = ped.route[0];
    const far = ped.crossFar;
    const block = ped.block;
    if (crossing.vertical) {
      const curb = crossing.sx > 0 ? block.maxX : block.minX;
      wait.x = curb - crossing.sx * inset;
      far.x = curb + crossing.sx * (w.roadWidth + WAIT_INSET);
      wait.z = far.z = hub.z + along;
      ped.faceYaw = Math.atan2(-crossing.sx, 0);
    } else {
      const curb = crossing.sz > 0 ? block.maxZ : block.minZ;
      wait.z = curb - crossing.sz * inset;
      far.z = curb + crossing.sz * (w.roadWidth + WAIT_INSET);
      wait.x = far.x = hub.x + along;
      ped.faceYaw = Math.atan2(0, -crossing.sz);
    }
    w.hub(crossing.block, crossing.corner, ped.crossHub);
    ped.crossing = crossing;
    ped.routeLength = 1;
    ped.wp = 0;
    ped.plan = 'curb';
    ped.mode = 'walk';
  }

  _stepWait(ped, dt) {
    const pos = ped.position;
    ped.vx = damp(ped.vx, ped.sepX * 0.6, 6, dt);
    ped.vz = damp(ped.vz, ped.sepZ * 0.6, 6, dt);
    pos.x += ped.vx * dt;
    pos.z += ped.vz * dt;
    this._keepOnSidewalk(ped);
    ped.yaw = dampAngle(ped.yaw, ped.faceYaw, 5, dt);

    // 綠燈亮了（而且剩下的時間夠走完）才過馬路；每個人反應快慢不同
    const left = this.lights.greenLeft(ped.crossing.node, ped.crossing.group);
    if (ped.timer < 0) {
      if (left >= MIN_WALK_TIME) ped.timer = this.rand.range(0.15, 1.1);
    } else if (left <= 2) ped.timer = -1;
    else {
      ped.timer -= dt;
      if (ped.timer <= 0) {
        // 踏出去之前先看一下：有車子正在轉彎開過來就再等等
        const ahead = 3.5;
        const fx = -Math.sin(ped.faceYaw);
        const fz = -Math.cos(ped.faceYaw);
        if (this._carComing(pos.x + fx * ahead, pos.z + fz * ahead, 2.2, pos.y)) {
          ped.timer = 0.4;
          return;
        }
        const route = ped.route;
        route[0].x = ped.crossFar.x;
        route[0].z = ped.crossFar.z;
        route[1].x = ped.crossHub.x;
        route[1].z = ped.crossHub.z;
        ped.routeLength = 2;
        ped.wp = 0;
        ped.plan = 'cross';
        ped.mode = 'walk';
      }
    }
  }

  /** 從現在的位置重新找路：在馬路上就先走回人行道；有危險時往遠離危險的方向走 */
  _replan(ped, awayX = NaN, awayZ = NaN) {
    const w = this.walks;
    const pos = ped.position;
    const block = w.blockAt(pos.x, pos.z);
    if (!block) {
      const nearest = w.nearestBlock(pos.x, pos.z);
      ped.route[0].x = clamp(pos.x, nearest.minX + CURB_LANE, nearest.maxX - CURB_LANE);
      ped.route[0].z = clamp(pos.z, nearest.minZ + CURB_LANE, nearest.maxZ - CURB_LANE);
      ped.routeLength = 1;
      ped.wp = 0;
      ped.plan = 'return';
      ped.mode = 'walk';
      ped.crossing = null;
      return;
    }
    const loc = w.locate(block, pos.x, pos.z, this._loc);
    let cw = this.rand.chance(0.5);
    if (Number.isFinite(awayX)) {
      const ahead = w.point(block, loc.side, loc.along + 1, loc.inset, this._point); // 順時針方向前方一公尺
      cw = (ahead.x - pos.x) * (pos.x - awayX) + (ahead.z - pos.z) * (pos.z - awayZ) > 0;
    }
    this._routeAlongSide(ped, block, loc.side, loc.along, cw);
  }

  /** 人行道的範圍：不會走進建築，平常也不會踩下馬路 */
  _keepOnSidewalk(ped) {
    const w = this.walks;
    const pos = ped.position;
    const block = w.blockAt(pos.x, pos.z);
    if (!block) return;
    const loc = w.locate(block, pos.x, pos.z, this._loc);
    const minInset = ped.plan === 'cross' || ped.mode !== 'walk' ? 0 : BAND_MIN;
    let inset = loc.inset;
    if (inset > BAND_MAX) inset = BAND_MAX;
    else if (inset < minInset) inset = minInset;
    else return;
    const p = w.point(block, loc.side, loc.along, inset, this._point);
    pos.x = p.x;
    pos.z = p.z;
  }

  // ---------- 和別人、和車子的互動 ----------

  /** 行人之間互相保持距離；玩家走過來時會讓開，撞到時會被推開 */
  _separate(ctx) {
    const peds = this.peds;
    for (const ped of peds) {
      ped.sepX = 0;
      ped.sepZ = 0;
    }
    for (let i = 0; i < peds.length; i++) {
      const a = peds[i];
      if (!a.active || a.act) continue; // [上下車] act：正在演上下車的人
      for (let j = i + 1; j < peds.length; j++) {
        const b = peds[j];
        if (!b.active || b.act) continue; // [上下車]
        const dx = b.position.x - a.position.x;
        const dz = b.position.z - a.position.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > NEIGHBOR * NEIGHBOR || d2 < 1e-8) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d;
        const nz = dz / d;
        const push = (1 - d / NEIGHBOR) * 1.2;
        a.sepX -= nx * push;
        a.sepZ -= nz * push;
        b.sepX += nx * push;
        b.sepZ += nz * push;
        const overlap = 2 * RADIUS - d;
        if (overlap > 0) {
          a.position.x -= nx * overlap * 0.5;
          a.position.z -= nz * overlap * 0.5;
          b.position.x += nx * overlap * 0.5;
          b.position.z += nz * overlap * 0.5;
        }
      }
    }
    if (!ctx.playerOnFoot) return;
    const p = ctx.player.position;
    const reach = RADIUS + ctx.player.radius;
    for (const ped of peds) {
      if (!ped.active || ped.act) continue; // [上下車]
      const dx = ped.position.x - p.x;
      const dz = ped.position.z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > PLAYER_SPACE * PLAYER_SPACE || d2 < 1e-8) continue;
      const d = Math.sqrt(d2);
      const nx = dx / d;
      const nz = dz / d;
      const push = (1 - d / PLAYER_SPACE) * 2;
      ped.sepX += nx * push;
      ped.sepZ += nz * push;
      if (d < reach) {
        ped.position.x += nx * (reach - d);
        ped.position.z += nz * (reach - d);
      }
    }
  }

  /** 要閃人時往哪邊比較有空間：+1 右邊、-1 左邊（不要往建築或馬路那邊擠） */
  _freeSide(ped, dirX, dirZ) {
    const w = this.walks;
    const block = w.blockAt(ped.position.x, ped.position.z);
    if (!block) return 1;
    const loc = w.locate(block, ped.position.x, ped.position.z, this._loc);
    const [inX, inZ] = INWARD[loc.side];
    const rightIsInward = -dirZ * inX + dirX * inZ > 0;
    const goInward = BAND_MAX - loc.inset > loc.inset - BAND_MIN;
    return goInward === rightIsInward ? 1 : -1;
  }

  /** 接下來 horizon 秒內，有沒有行駛中的車會經過 (x, z) 附近（離車身不到 side 公尺）；y：行人站的高度 */
  _carComing(x, z, horizon, y, side = 1.3) {
    for (const car of this._cars) {
      if (car.speed < 1.5 || Math.abs(car.position.y - y) > 2) continue; // 高架橋上的車不用管
      const px = x - car.position.x;
      const pz = z - car.position.z;
      if (px * px + pz * pz > 400) continue;
      const t = (px * car.vx + pz * car.vz) / (car.vx * car.vx + car.vz * car.vz);
      if (t < -0.3 || t > horizon) continue;
      const ox = px - car.vx * t;
      const oz = pz - car.vz * t;
      const clearance = car.halfWidth + side;
      if (ox * ox + oz * oz < clearance * clearance) return true;
    }
    return false;
  }

  /** 看到車子朝自己衝過來：往旁邊跳開，然後跑走 */
  _watchForCars(ped) {
    const pos = ped.position;
    for (const car of this._threats) {
      if (Math.abs(car.position.y - pos.y) > 2) continue; // 高架橋上的車
      const px = pos.x - car.position.x;
      const pz = pos.z - car.position.z;
      if (px * px + pz * pz > 20 * 20) continue;
      const vv = car.vx * car.vx + car.vz * car.vz;
      const t = (px * car.vx + pz * car.vz) / vv; // 幾秒後車子離自己最近
      if (t <= 0 || t > ped.alert) continue;
      const ox = px - car.vx * t;
      const oz = pz - car.vz * t;
      const miss = Math.hypot(ox, oz);
      if (miss > car.halfWidth + 1.2) continue;
      let nx;
      let nz;
      if (miss > 0.05) {
        nx = ox / miss;
        nz = oz / miss;
      } else {
        const side = this.rand.chance(0.5) ? 1 : -1;
        const speed = Math.sqrt(vv);
        nx = (-car.vz / speed) * side;
        nz = (car.vx / speed) * side;
      }
      ped.mode = 'dodge';
      ped.timer = 0.55;
      ped.vx = nx * ped.runSpeed * 1.1;
      ped.vz = nz * ped.runSpeed * 1.1;
      ped.threatX = car.position.x;
      ped.threatZ = car.position.z;
      this.stats.dodges++;
      return;
    }
  }

  _stepDodge(ped, dt) {
    ped.position.x += ped.vx * dt;
    ped.position.z += ped.vz * dt;
    this._keepOnSidewalk(ped);
    ped.timer -= dt;
    if (ped.timer <= 0) {
      ped.flee = this.rand.range(3, 5);
      this._replan(ped, ped.threatX, ped.threatZ);
    }
  }

  /** 和車子的碰撞：車速快就被撞倒，慢慢靠過來只會被推開 */
  _touchCars(ped, cars) {
    const pos = ped.position;
    for (const car of cars) {
      const dx = pos.x - car.position.x;
      const dz = pos.z - car.position.z;
      const reach = car.radius + RADIUS;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (pos.y > car.position.y + 1.6) continue; // 從車頂上飛過去
      if (car.position.y > pos.y + 1.9) continue; // 車子在頭頂上的高架橋
      const hit = circleVsObb(car, pos.x, pos.z, RADIUS, this._hit);
      if (!hit) continue;
      pos.x += hit.nx * hit.depth;
      pos.z += hit.nz * hit.depth;
      const closing = car.vx * hit.nx + car.vz * hit.nz; // 車子朝人移動的速度
      if (ped.mode === 'down' || ped.mode === 'getup') {
        if (closing > 0) {
          ped.vx += hit.nx * closing;
          ped.vz += hit.nz * closing;
        }
      } else if (closing > KNOCK_SPEED) this._knockDown(ped, car, hit, closing);
      else if (!car.ai && closing > 0.5 && ped.flee <= 0) {
        ped.flee = 3;
        this._replan(ped, car.position.x, car.position.z);
      }
    }
  }

  _knockDown(ped, car, hit, closing) {
    ped.mode = 'down';
    ped.timer = this.rand.range(2.8, 4.2);
    ped.vx = car.vx * 0.85 + hit.nx * closing * 0.3;
    ped.vz = car.vz * 0.85 + hit.nz * closing * 0.3;
    ped.vy = 1.4 + closing * 0.14;
    ped.yaw = Math.atan2(hit.nx, hit.nz); // 面向車子，往後倒
    ped.flee = 0;
    ped.crossing = null;
    ped.threatX = car.position.x;
    ped.threatZ = car.position.z;
    car.vx *= 0.94;
    car.vz *= 0.94;
    this.stats.knockdowns++;
    this.onKnockDown?.(ped, car, closing);
  }

  _stepDown(ped, dt) {
    const pos = ped.position;
    ped.vy -= GRAVITY * dt;
    pos.x += ped.vx * dt;
    pos.z += ped.vz * dt;
    pos.y += ped.vy * dt;
    const ground = this.walks.groundAt(pos.x, pos.z);
    if (pos.y <= ground) {
      pos.y = ground;
      ped.vy = ped.vy < -2.5 ? -ped.vy * 0.25 : 0; // 落地時彈一下
      const speed = Math.hypot(ped.vx, ped.vz);
      if (speed > 0) {
        const slowed = Math.max(0, speed - 7 * dt);
        ped.vx *= slowed / speed;
        ped.vz *= slowed / speed;
      }
      ped.timer -= dt;
    }
    ped.fall = Math.min(1, ped.fall + dt * 3.2);
    this._keepOnSidewalk(ped);
    if (ped.timer <= 0 && ped.vy === 0) ped.mode = 'getup';
  }

  _stepGetUp(ped, dt) {
    ped.vx = 0;
    ped.vz = 0;
    ped.fall = Math.max(0, ped.fall - dt / 0.9);
    if (ped.fall === 0) {
      ped.flee = this.rand.range(4, 6);
      this._replan(ped, ped.threatX, ped.threatZ);
    }
  }

  // ---------- 動作與畫面 ----------

  _animate(ped, dt) {
    const speed = ped.mode === 'down' || ped.mode === 'getup' ? 0 : Math.hypot(ped.vx, ped.vz);
    if (speed > 0.15 && ped.mode !== 'wait') ped.yaw = dampAngle(ped.yaw, Math.atan2(-ped.vx, -ped.vz), 10, dt);
    ped.move = damp(ped.move, clamp(speed / 2, 0, 1), 8, dt);
    ped.run = damp(ped.run, clamp((speed - 2.4) / 1.6, 0, 1), 6, dt);
    ped.phase = (ped.phase + dt * (0.9 + 0.11 * speed) * Math.PI * 2) % (Math.PI * 2);
    ped.breath += dt * 1.8;
    // 開始下雨就撐傘、雨停了收傘；被撞倒時傘會掉
    if (ped.fall > 0) ped.umbrella = 0;
    else if (ped.look.umbrella && this.rain > 0.1) ped.umbrella = Math.min(1, ped.umbrella + dt * 1.6);
    else ped.umbrella = Math.max(0, ped.umbrella - dt * 2.5);
  }

  _render(camera) {
    const cam = camera?.position;
    const e = camera?.matrixWorld.elements; // 鏡頭朝 -Z
    for (const ped of this.peds) {
      // [人物細緻] 在鏡頭後面、離得夠遠（影子也照不進畫面）：先不畫
      if (cam && ped.active && !ped.act) {
        const dx = ped.position.x - cam.x;
        const dz = ped.position.z - cam.z;
        if (dx * dx + dz * dz > BEHIND * BEHIND && -(dx * e[8] + dz * e[10]) < 0) {
          if (!ped.hidden) this.crowd.hide(ped.index);
          ped.hidden = true;
          continue;
        }
      }
      if (!ped.active) {
        if (!ped.hidden) this.crowd.hide(ped.index);
        ped.hidden = true;
        continue;
      }
      const back = ped.hidden; // 剛轉到畫面裡的人這一格就要畫
      ped.hidden = false;
      if (cam && !back && !ped.act && ped.mode !== 'down' && (this._frame + ped.index) % 3 !== 0) {
        const dx = ped.position.x - cam.x;
        const dz = ped.position.z - cam.z;
        if (dx * dx + dz * dz > FAR_LOD * FAR_LOD) continue;
      }
      this.crowd.write(ped.index, ped);
    }
    this.crowd.commit();
  }

  // ---------- [上下車] 借人來演司機、人質 ----------

  /** 借一個人（沒在用的，或離 (x, z) 最遠的），換成 look 的外表；由 Boarding 控制到 giveBack 為止 */
  borrow(x, z, look) {
    let best = null;
    let far = -1;
    for (const ped of this.peds) {
      if (ped.act) continue;
      const d = ped.active ? Math.hypot(ped.position.x - x, ped.position.z - z) : Infinity;
      if (d > far) {
        far = d;
        best = ped;
      }
    }
    if (!best || far < 15) return null;
    this.takeOver(best, look);
    return best;
  }

  /** [人物細緻] 抽一個和路上其他人都不像的人 */
  _newLook(ped) {
    return distinct(() => randomLook(this.rand, this.temperature), this.peds.map((other) => (other !== ped && other.active ? other.look : null)));
  }

  /** 這個人開始由 Boarding 控制 */
  takeOver(ped, look = ped.look) {
    ped.active = true;
    ped.mode = 'walk';
    ped.crossing = null;
    ped.flee = 0;
    ped.fall = 0;
    ped.umbrella = 0;
    ped.move = 0;
    ped.run = 0;
    ped.vx = 0;
    ped.vz = 0;
    ped.vy = 0;
    ped.look = look;
    this.crowd.setLook(ped.index, look);
    ped.act = { pose: null, quaternion: null };
  }

  /** 還給城市：knock = { vx, vz } 時往後跌倒、爬起來再跑走；flee 秒數：直接跑走（0 = 用走的） */
  giveBack(ped, awayX, awayZ, { knock = null, flee = 6 } = {}) {
    ped.act = null;
    ped.threatX = awayX;
    ped.threatZ = awayZ;
    ped.plan = 'return'; // 在馬路上：不要被拉回原本的人行道
    if (knock) {
      ped.mode = 'down';
      ped.timer = 1.1;
      ped.vx = knock.vx;
      ped.vz = knock.vz;
      ped.vy = 1.0;
      ped.fall = 0.15;
      return;
    }
    ped.flee = flee;
    this._replan(ped, awayX, awayZ);
  }

  // ---------- 出現與移走 ----------

  _recycle(ctx) {
    const cfg = this.config;
    const all = [ctx.focus, ...(ctx.extra ?? [])]; // [多人連線] 跟著我的玩家附近也要有路人
    const focus = ctx.focus;
    const peds = this.peds;
    this.view.read(ctx.camera);
    let budget = RECYCLE_BUDGET;
    // [北台灣] 附近還站得下幾個人（人行道很少的地方不要擠一堆人）
    let space = this._room(focus);
    if (space < peds.length) for (const ped of peds) if (ped.active && !ped.act && Math.hypot(ped.position.x - focus.x, ped.position.z - focus.z) < cfg.despawnRadius) space--;
    for (let n = 0; n < peds.length && budget > 0; n++) {
      const ped = peds[(this._recycleStart + n) % peds.length];
      if (ped.act) continue; // [上下車]
      const pos = ped.position;
      const distance = ped.active ? Math.min(...all.map((f) => Math.hypot(pos.x - f.x, pos.z - f.z))) : Infinity;
      let move = distance > cfg.despawnFar;
      if (!move && distance > cfg.despawnRadius) move = !this.view.visible(pos.x, pos.y + 1, pos.z);
      if (move) {
        budget--;
        const target = all.length > 1 ? all[Math.floor(this.rand.next() * all.length)] : focus;
        if (space > 0 && this._spawn(ped, target, cfg.spawnMin, cfg.spawnMax, true)) space--;
        else if (space <= 0 || ped.strip?.gone || distance > GONE) ped.active = false; // 附近站不下了、腳下的街道已經拆掉
      }
    }
    this._recycleStart = (this._recycleStart + 7) % peds.length;
  }

  /** 玩家附近最多幾個行人 */
  _room() {
    return this.peds.length;
  }

  _spawn(ped, focus, minDistance, maxDistance, hidden) {
    const w = this.walks;
    const range = Math.min(maxDistance, 420);
    for (let attempt = 0; attempt < 30; attempt++) {
      const block = w.nearestBlock(focus.x + this.rand.range(-range, range), focus.z + this.rand.range(-range, range));
      const side = this.rand.int(0, 3);
      const along = this.rand.range(HUB_INSET + 3, w.size - HUB_INSET - 3);
      const cw = this.rand.chance(0.5);
      const laneJitter = this.rand.range(-0.2, 0.2);
      const p = w.point(block, side, along, (cw ? INNER_LANE : CURB_LANE) + laneJitter, this._point);
      const distance = Math.hypot(p.x - focus.x, p.z - focus.z);
      if (distance < minDistance || distance > maxDistance) continue;
      if (this._crowded(ped, p.x, p.z)) continue;
      if (hidden && this.view.visible(p.x, 1.2, p.z)) continue;
      this._place(ped, block, side, along, cw, laneJitter, p.x, p.z);
      return true;
    }
    return false;
  }

  _crowded(self, x, z) {
    for (const other of this.peds) {
      if (other === self || !other.active) continue;
      const dx = other.position.x - x;
      const dz = other.position.z - z;
      if (dx * dx + dz * dz < 2.25) return true;
    }
    return false;
  }

  _place(ped, block, side, along, cw, laneJitter, x, z) {
    const cfg = this.config;
    const rand = this.rand;
    ped.active = true;
    ped.position.x = x;
    ped.position.y = this.walks.curbHeight;
    ped.position.z = z;
    ped.vx = 0;
    ped.vz = 0;
    ped.vy = 0;
    ped.flee = 0;
    ped.fall = 0;
    ped.timer = 0;
    ped.stuck = 0;
    ped.laneJitter = laneJitter;
    ped.look = this._newLook(ped);
    ped.walkSpeed = rand.range(cfg.walkSpeed[0], cfg.walkSpeed[1]) * (ped.look.phone ? 0.85 : 1);
    ped.runSpeed = rand.range(cfg.runSpeed[0], cfg.runSpeed[1]);
    ped.alert = rand.range(0.7, 1.4);
    ped.phase = rand.range(0, Math.PI * 2);
    ped.breath = rand.range(0, Math.PI * 2);
    ped.move = 0;
    ped.run = 0;
    ped.umbrella = ped.look.umbrella && this.rain > 0.1 ? 1 : 0;
    this.crowd.setLook(ped.index, ped.look);
    this._routeAlongSide(ped, block, side, along, cw);
    const next = ped.route[0];
    ped.yaw = Math.atan2(-(next.x - x), -(next.z - z));
  }
}
