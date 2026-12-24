import { HEADINGS } from './RoadNetwork.js';
import { pickPaint, typeWeights } from '../vehicles/carTypes.js';
import { createRandom, pickWeighted } from '../utils/random.js';
import { clamp } from '../utils/math.js';
import { distanceToObb } from '../physics/obb.js';
import { ViewCheck } from '../world/ViewCheck.js';
import { laneHeight } from './RegionLanes.js'; // [北台灣]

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
const FAST_LANE = 1.5; // [北台灣] 速度倍率比這個高的車道（國道、快速道路）：油門踩深一點、遠一點的地方看得到也可以出現新車
// [北台灣] 信義區外面，每種等級的路平均幾公尺車道放一台車（山路、鄉下的車比市區少很多）；信義區裡面照舊（全部的車）
const LANE_PER_CAR = { 6: 40, 5: 42, 4: 48, 3: 60, 2: 125, 1: 400 };
const BLOCK_LENGTH = 110; // 比一個街區長的路（郊區、山路）：超過的部分車比較少
const roadRoom = (lane, reach) => (Math.min(lane.length, BLOCK_LENGTH) + Math.max(0, Math.min(lane.length, reach) - BLOCK_LENGTH) * 0.2) / (LANE_PER_CAR[lane.rank] ?? 200);
const MIN_CARS = 3; // 路再少也有這麼多台（真的有路的話）
const STORE_Y = -60; // 收起來的車放在這個高度（海底下）
const stored = (car) => car.position.y < STORE_Y + 5;
const REFILL = 14; // 一次最多拿出幾台收起來的車
const REFILL_MISSES = 3; // 找不到位置這麼多次就下次再試
const CONFLICT = 1.8; // 兩條穿過路口的路線靠這麼近就算會撞（真實地圖）
const CONFLICT_MARGIN = 0.6; // [車流] 除了兩台車的半個車寬，路線之間還要多隔這麼多
const OPPOSING_LEFT_MARGIN = 1; // [車流] 面對面的兩台左轉車再多隔這麼多（見 clearance）
const YIELD_HORIZON = 4; // 幾秒內會開到路口的車要讓
const YIELD_PATIENCE = 3.5; // 讓太久（大家互相讓）就先走
const IMMINENT_SPEED = 2.5; // [車流] 讓太久也還是要讓的車：速度超過這個（公尺/秒）
const IMMINENT_TIME = 2.2; // 而且這麼多秒內就會開到停止線
const DEADLOCK_TIME = 4; // [車流] 兩台車互相等這麼久（秒）才算卡死
const FIFO_PATIENCE = 15; // [車流] 等不耐煩的車還是會讓「在停止線等得比自己久」的車，直到自己等了這麼久（秒）
const FIFO_LIMIT = 30; // 對方已經在停止線等這麼久（秒）：大概是被別的東西擋住了，不用再讓它
const COURTESY_TIME = 8; // [車流] 沒有紅綠燈的路口：小路的車停在停止線等這麼久（秒）、要和自己併進同一條車道，排隊的車讓它先進來
const COURTESY_LIMIT = 40; // 對方等超過這麼久還沒走：大概是被別的東西擋住，不用再讓
const FEEDER_COURTESY = 4; // 小路和大路同一組燈的路口（node.feeder）：小路的車這次綠燈等了這麼久（秒），排隊的大路車讓它先進來
const CLEAR_WAIT = 2; // [車流] 綠燈時在停止線等著左轉至少這麼久（秒）：變黃燈時可以趁對向停下來轉過去
const RUSH_DECEL = 3; // 黃燈時趁機左轉：從很短的出口開過來的車，要用超過這個力道（公尺/秒²）才煞得住，就當成會衝進路口
const COURTESY_HOLD = 6; // [車流] 有紅綠燈的路口、右轉讓對向左轉進同一條車道時，自己最多停下來讓這麼久（秒）
const LONG_VEHICLE = 8; // [車流] 比這個長（公尺）的車（公車、卡車）：盡頭是紅綠燈的短出口上，前面的車還沒決定開過那個路口，就當成會停在那裡（見 _exitRoom）
const STARVED = 45; // [車流] 有紅綠燈的路口：直走的車在停止線停了這麼久（秒，好幾次綠燈都輪不到），路線和它交叉的車讓它先走
const STARVED_HOLD = 10; // 最多停下來讓這麼久（秒）
const BOX_PATIENCE = 6; // [車流] 在停止線等路口裡的車等了這麼久（秒）：路口裡停著不動的車，只看它車身附近
const BOX_REACH = 3; // 只看到它車頭前方幾公尺
const BOX_STALL = 8; // [車流] 路口裡的車停著不動這麼久（秒，卡在牆角、路緣或前面塞死）：只看它的車身有沒有擋到路
const BOX_BODY_MARGIN = 0.6; // 車身離自己的路線（中心）至少半個車寬再多這麼多才算沒擋到
const BOX_LINGER = 20; // [車流] 開進路口這麼久（秒）還沒開出去（停停走走、一直慢慢往前挪）也算停在路口裡（見 BOX_STALL）
const BOX_SETTLE = 1.5; // [車流] 開進路口後停著不動這麼久（秒）才算停在路口裡（剛從停止線起步的車不算，見 _mustWait）
const BACKOFF_TIME = 1.6; // [車流] 兩台車在路口裡面對面互相擋住：路權小的那台倒車幾秒
const BACKOFF_CHECK = 2.6; // 倒車前車尾後方要空出幾公尺
const SQUEEZE_WAIT = 8; // [北台灣] 幾台車一個等一個、繞成一圈卡死這麼久（秒），後面也有車不能倒：路權大的那台慢慢擠過去
const SQUEEZE_TIME = 5; // 擠多久（秒）
const SQUEEZE_SPEED = 1.3; // 多快（公尺/秒）
const SQUEEZE_RING = 8; // 最多看幾台車
const ASIDE_GAP = 0.45; // [車流] 和對面的車錯車時，兩台車身中間至少留多少（探測會多看 0.3 公尺）
const ASIDE_OVER = 0.3; // 靠邊時車身最多超出車道邊線多少
const ASIDE_HOLD = 3; // 前面看不到對面的車以後，再靠邊開幾秒（等兩台車真的錯開）
const TIE_TIME = 0.3; // [車流] 兩台車都沒有路權時，開到停止線的時間差這麼多（秒）以內算一樣快
const EXIT_LOOK = 70; // [車流] 停在停止線前決定要不要開進路口時，往前看到路口出口多遠（出口塞住就不進去）
const EXIT_ROOM_LOOK = 35; // [車流] 算路口出口後面還有沒有空位時，看到出口過去多遠的車（見 _exitRoom）
const EXIT_SLACK = 0.5; // 停下來時車尾還壓在路口裡這麼多也可以（公尺）
const WALL_SPEED = 4; // [車流] 估計多久開到短出口盡頭的紅綠燈時，車速至少當成這麼快（公尺/秒，見 _exitWall）
const WALL_MARGIN = 2; // 綠燈至少要多剩這麼多秒才當成開得過去
const SHORT_EXIT = 12; // [車流] 出口比這個還短（公尺，放不下兩台車）、盡頭有紅綠燈：前面的車還沒決定開過那個路口，就當成會停在盡頭的停止線（見 _exitRoom）
const FREE_SPEED = 1; // 前面的車開得比這個快（公尺/秒）、又不用停紅燈或讓車：當成會一直開走
const MERGE_LINK = 25; // [車流] 出口車道比這個短（公尺）：開上去的車停不下來讓盡頭的路口裡併線的車，要提早決定（見 _mergeAhead）
const MERGE_WAIT = 2; // 併線的車在停止線等了這麼久（秒），短出口開過來的車就停下來讓它
const MERGE_LIMIT = 15; // 已經等這麼久（秒）還沒走：大概是被別的東西擋住（行人、路口裡卡住的車），不用再停下來讓它
const MERGE_GAP = 3; // 短出口開過來、這麼多秒內會開到停止線又不會停下來讓的車：在停止線等著併線的車要讓它先過
const MERGE_FOLLOW = 3; // 路口裡和自己併進同一條車道、開得比這個快（公尺/秒）又在自己前面的車：跟在後面就好，不用等它開出路口
const STILL_HIDDEN = 45; // [車流] 停著不動（不管原因）這麼久、玩家又看不到：移到別的地方（解開塞死的車陣）
const STILL_FORCE = 120; // 停著不動這麼久：玩家看得到也移走（但不在玩家身邊）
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
const REJOIN_TIME = 7; // 剛接回車道的幾秒：車頭還斜斜的，讓司機慢慢轉正，不要馬上又放棄
const REJOIN_LIMIT = 4; // 連續接回幾次都開不走：不再試了，等著被移走
const TURN_GRACE = 2; // 剛轉出路口、換到下一條車道的幾秒也一樣
const BEND_BACK = 6; // 車頭的方向和路線剛走過的這幾公尺裡任何一段差不多：還在轉彎，不算歪掉
const READOPT_DISTANCE = 3.5; // 離車道中心這麼近才能接回去
const READOPT_AHEAD = 15; // 停在路口裡時，前方這麼遠以內的車道起點也可以接
const STUCK_FORCE = 60; // 卡住（或沒人開擋在路上）這麼久，玩家看得到也移走（但不在玩家身邊）
const STUCK_FORCE_DISTANCE = 30;
const READOPT_ALIGN = 0.55; // 車頭方向和車道方向的夾角餘弦至少這麼多（約 57 度以內）
// [車流] 斜著停在路中間、上面的條件都接不回去的車（玩家在旁邊看著，不能移走）：先放寬條件，還是不行就自己把車喬正
const LOST_WIDE = 5; // 幾秒後放寬
const WIDE = { align: 0.1, near: 6, ahead: 22, cone: 0.35 };
const LOST_TURN = 14; // 幾秒後慢慢轉到車道的方向（車頭朝著反方向、頂著護欄）
const TURN_REACH = 22; // 找多近的車道（停在大路口裡時，前面的車道要遠一點才有）
const TURN_NEAR = 6; // 這麼近的車道就直接挪過去；再遠的只把車頭轉向車道的起點
const TURN_RATE = 0.9; // 每秒轉幾弧度
const TURN_SLIDE = 1.2; // 每秒往車道挪幾公尺
const TURN_LIMIT = 9; // 最多轉幾秒

/**
 * 兩條穿過路口的路線（[x0, z0, x1, z1, …]）會不會撞在一起（b 從第 start 個座標開始看）。
 * clear：兩條路線至少要隔多遠（見 clearance）；end：b 看到第幾個座標為止
 */
function pathsConflict(a, b, start = 0, clear = CONFLICT, end = b.length) {
  const r2 = clear * clear;
  for (let i = 0; i < a.length; i += 2) {
    const ax = a[i];
    const az = a[i + 1];
    for (let k = start; k < end; k += 2) {
      const dx = b[k] - ax;
      const dz = b[k + 1] - az;
      if (dx * dx + dz * dz < r2) return true;
    }
  }
  return false;
}

/**
 * [車流] 已經在路口裡的車（other）還沒開過的那段路線，會不會撞到 mine：
 * 從對方車尾所在的位置往後看（已經開過衝突點的車不用再等）。
 * reach：只看到對方車頭前方幾公尺（對方停在路口裡不動時，只要它的車身沒擋到自己的路線就可以先走）
 */
function conflictAhead(mine, other, clear = CONFLICT, reach = Infinity) {
  const theirs = other.ai.boxPts;
  const rx = other.position.x - other.fx * other.halfLength;
  const rz = other.position.z - other.fz * other.halfLength;
  let start = 0;
  let best = 9; // 車尾離路線超過 3 公尺（還沒開上這段路線）：整段都看
  for (let k = 0; k < theirs.length; k += 2) {
    const dx = theirs[k] - rx;
    const dz = theirs[k + 1] - rz;
    const d = dx * dx + dz * dz;
    if (d < best) {
      best = d;
      start = k;
    }
  }
  const end = reach === Infinity ? theirs.length : Math.min(theirs.length, start + 2 * Math.ceil((other.spec.length + reach) / STEP) + 2);
  return pathsConflict(mine, theirs, start, clear, end);
}

/** [車流] other（離停止線 distance 公尺）會比 car 先開到停止線：時間差 TIE_TIME 秒以內算一樣快，看編號 */
function arrivesFirst(other, distance, car, ai) {
  const mine = Math.max(0, ai.stopS - (ai.s + car.halfLength)) / Math.max(car.forwardSpeed, 1);
  const theirs = Math.max(0, distance) / Math.max(other.forwardSpeed, 1);
  return theirs < mine - TIE_TIME || (Math.abs(theirs - mine) <= TIE_TIME && other.id < car.id);
}

/** [車流] 這台車（car）的車身離路線（[x0, z0, x1, z1, …]）上任何一點不到 r 公尺 */
function bodyOnPath(car, pts, r) {
  for (let i = 0; i < pts.length; i += 2) if (distanceToObb(car, pts[i], pts[i + 1]) < r) return true;
  return false;
}

/**
 * [車流] 兩台車穿過路口的路線至少要隔多遠才不會擦撞：兩台車的半個車寬加起來，再多留一點（轉彎時車子不會剛好照著路線開）。
 * 以前固定 1.8 公尺，兩台轎車的路線隔 2 公尺就會被當成不會撞（例如窄巷口兩邊同時左轉）。
 */
function clearance(a, b, otherLane = null) {
  const clear = Math.max(CONFLICT, a.halfWidth + b.halfWidth + CONFLICT_MARGIN);
  // [車流] 面對面的兩台左轉車：兩條路線是斜斜地擦身而過，車頭車尾會甩出去、車子又會切進彎道內側，要多隔一點
  // （松智路 32 巷 × 33 巷：兩條左轉路線隔 3.3 公尺，車子還是撞在一起）
  const mine = a.ai?.lane;
  if (otherLane && mine && a.ai.turn === 'left' && b.ai?.turn === 'left' && mine.tx1 * otherLane.tx1 + mine.tz1 * otherLane.tz1 < -0.5) return clear + OPPOSING_LEFT_MARGIN;
  return clear;
}

/**
 * [車流] 這台車在路口轉彎時跟得上的最小半徑（車身中心）：用轉彎速度（約 3.5 m/s）時前輪最大轉角算，
 * 再多留一成。路口的轉彎路線比這個急，車子會轉不過去、甩到對向車道。
 */
function turnRadius(spec, cfg) {
  const steer = (spec.maxSteer ?? cfg.maxSteer) / (1 + 3.5 / (spec.steerFalloff ?? cfg.steerFalloff));
  const rear = spec.wheelbase / Math.tan(steer);
  return Math.hypot(rear, spec.wheelbase * 0.5) * 1.1;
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
    aside: 0, // [車流] 為了和對面的車錯開，靠右（正）或靠左（負）多少，見 _stepAside
    asideTime: 0, // 還要靠邊開幾秒
    avoidRight: false, // 公車太長，路口盡量不右轉（會壓到人行道）
    // 真實地圖的路口規則
    connPts: [], // 這次穿過路口的路線（取樣點）
    boxPts: [], // 已經開進路口時的路線
    boxNode: null, // 現在佔用哪個路口
    boxLane: null, // 從哪條車道開進路口
    yielding: false, // 正在讓別的車
    yieldTime: 0,
    blockedBy: null, // 前面擋住自己的車
    squeeze: 0, // [北台灣] 正在從 squeezeBy 旁邊慢慢擠過去，還剩幾秒（見 _ringFirst）
    squeezeBy: null,
    rejoin: 0, // 剛接回車道、剛轉出路口：還有幾秒不檢查車頭歪不歪
    boxTime: 0, // [車流] 開進路口多久了
    full: false, // [車流] 出口後面沒有空位、在停止線等
    mergeStop: false, // [車流] 要在短出口盡頭的停止線停下來，讓那裡等著併線的車先走（見 _mergeAhead）
    clearing: false, // [車流] 綠燈時等不到空檔的左轉車，黃燈、全紅時趁對向停下來轉過去
    lineWait: 0, // [車流] 這次綠燈在停止線停了多久、還沒開進路口（等著左轉的車：見 CLEAR_WAIT、_mustWait 的拉鍊式）
    openWait: 0, // [車流] 在停止線停著、出口有空位、還沒開進路口多久了（出口塞住時等的不算）
    heldBy: null, // [車流] 最近一台停下來讓自己先進去的車（見 _mustWait 的拉鍊式）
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
    this._candidates = { grid: [], highway: [], x: Infinity, z: Infinity, min: -1, max: -1, version: 0, room: Infinity };
    this._version = 0; // [北台灣] 上次看到的 network.region.version

    this.view = new ViewCheck(collision);
    this.speedFactor = 1; // 下雨時 AI 司機開慢一點（天氣系統會調整）
    this._recycleTimer = RECYCLE_INTERVAL;
    this._near = [];
    this._nearPeople = [];
    this._nearMargins = []; // [車流] 每個行人要多留多少距離
    this._proj = { s: 0, index: 0, distance: 0, x: 0, z: 0, tx: 0, tz: 0 };
    this._frontProj = { s: 0, index: 0, distance: 0, x: 0, z: 0, tx: 0, tz: 0 };
    this._asideProj = { s: 0, index: 0, distance: 0, x: 0, z: 0, tx: 0, tz: 0 };
    this._obstacle = { gap: Infinity, speed: 0, s: 0, index: 0, car: null, pedestrian: null };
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
      this._joinRegion();
      this._recycle(ctx);
    }
    for (const car of this.cars) {
      if (car.turning && !car.ai) this._turn(car, dt, ctx);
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
      car.rejoins = 0;
      ai.rejoin = Math.max(ai.rejoin, TURN_GRACE);
      this._plan(ai, ai.next, ai.conn.entryX, ai.conn.entryZ, ai.turnSpeed);
      proj = path.project(car.position.x, car.position.z, 0, this._proj);
      ai.index = proj.index;
      ai.s = proj.s;
    }
    // 車尾離開路口了：讓出路口
    if (ai.boxNode && ai.boxNode !== ai.node && ai.s > car.halfLength + 0.5) ai.boxNode = null;
    if (ai.boxNode) ai.boxTime += dt; // [車流] 開進路口多久了
    // 被撞得偏離車道太多或車頭歪掉：不開了（之後玩家看不到時會被移走）
    if (ai.rejoin > 0 && ai.pause <= 0) ai.rejoin -= dt;
    if (ai.pause <= 0) {
      const ahead = car.fx * proj.tx + car.fz * proj.tz;
      if (proj.distance > (ai.rejoin > 0 ? 7 : 4.5) || (ahead < (ai.rejoin > 0 ? -0.2 : 0.35) && !this._inBend(car, path, proj))) {
        this.release(car, true);
        return;
      }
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

    const v = car.forwardSpeed;
    // 真實地圖：機車轉彎前慢慢回到車道中央（路角有行道樹、燈桿）；和對面的車錯車時靠邊（車子要在動才靠得過去）
    if (this.osm && (ai.lateralBase !== 0 || ai.lateral !== 0 || ai.aside !== 0)) {
      const turning = ai.turn !== 'straight' && ai.s > ai.turnStartS - 8 && ai.s < ai.turnEndS + 4;
      if (ai.asideTime > 0) ai.asideTime -= dt;
      else ai.aside = 0;
      const base = turning ? 0 : ai.lateralBase;
      const want = turning || ai.aside === 0 ? base : ai.aside > 0 ? Math.max(base, ai.aside) : ai.aside;
      const rate = dt * (ai.aside !== 0 ? clamp(v * 0.35, 0, 0.9) : 0.9);
      ai.lateral += clamp(want - ai.lateral, -rate, rate);
    }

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
        // [車流] 綠燈時一直在停止線等著左轉（對向一直有車、莊敬路 × 325巷的公車等了 3 分鐘）：黃燈和之後的全紅時對向的車停下來了，
        // 趁這時候轉過去（路口裡還有車、出口塞住時一樣要等；橫向變綠燈之前沒轉成就停下來）
        ai.clearing =
          light !== 'green' && ai.turn === 'left' && !ai.stopping && (ai.clearing || (ai.lineWait > CLEAR_WAIT && beforeLine < 3)) &&
          this.lights.clearing?.(ai.node, ai.group) === true;
        if (ai.clearing) ai.stopping = false;
        else if (light === 'green') ai.stopping = false;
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
    const facing = this.osm && this._stepAside(car, ai, obstacle.car, obstacle.index);
    ai.full = false;
    // 前面的路口塞住了：停在停止線等，不要卡在路口中間擋到別人
    if (!ai.committed && beforeLine > -0.8) {
      let full = obstacle.gap < Infinity && obstacle.speed < 2 && obstacle.s < ai.turnEndS + car.spec.length + MIN_GAP;
      // 綠燈亮了好幾秒，擋在車頭前面的還是同一群行人：不是出口塞住，慢慢往前開（見下面「被路上的行人擋住太久」）
      if (full && this.osm && obstacle.pedestrian?.plan !== undefined && ai.blocked > 5 && ai.lineWait > 4) full = false;
      // [車流] 真實地圖：前車還在慢慢開、等一下就要停（前面紅燈、讓車、排隊）也算：出口後面停不下這台車就不進去。
      // 以前只看前車現在停了沒有，前車慢慢開時就跟進去，結果停在路口裡擋住橫向的車
      // （信義路四段 × 光復南路473巷11弄：出口只有 8 公尺就到信義路 × 基隆路的停止線，11弄的車等了 2 分多鐘）。
      // 出口很短、盡頭又是紅燈時，前面沒車也要算（公車、卡車停不進 8 公尺的出口）
      if (
        !full &&
        this.osm &&
        beforeLine < (v * v) / (2 * COMFORT_DECEL) + 12 &&
        ((obstacle.car !== null && obstacle.s < ai.turnEndS + EXIT_ROOM_LOOK) || this._exitWall(car, ai) < Infinity)
      ) {
        full = this._exitRoom(car, ai) < -EXIT_SLACK;
      }
      if (full) stopAt = Math.min(stopAt, beforeLine);
      ai.full = full; // [車流] 出口塞住、在停止線等（後面的車用來估計這台會停在哪裡）
    }
    // [車流] 出口很短、盡頭的路口有車在停止線等著和自己併線：開到那裡的停止線停下來讓它先走（見 _mergeAhead）
    ai.mergeStop = false;
    if (this.osm && ai.next && ai.next.length <= MERGE_LINK && ai.turn !== 'stop' && ai.turnEndS < Infinity) {
      const end = ai.path.length - 0.3 - front; // 車頭到出口盡頭的停止線還有多遠
      if (end > 0 && end < 45 && (v * v) / (2 * COMFORT_DECEL) < end && this._mergeAhead(car, ai)) {
        ai.mergeStop = true;
        stopAt = Math.min(stopAt, end);
      }
    }
    if (obstacle.gap < Infinity) {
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
      else if (ai.stopping) {
        // [車流] 等紅燈不算讓車：綠燈亮了重新算等了多久（不然上一個綠燈等的時間留下來，一變綠燈就「等不耐煩」直接插隊）
        ai.yielding = false;
        ai.yieldTime = 0;
      }
      if (ai.committed && ai.boxNode !== ai.node && ai.turn !== 'stop') this._enterBox(car, ai);
      if (ai.committed || beforeLine > 3) {
        ai.lineWait = 0;
        ai.openWait = 0;
        ai.clearing = false;
      } else if (Math.abs(v) < 0.5) {
        ai.lineWait = ai.stopping ? 0 : ai.lineWait + dt;
        if (!ai.full) ai.openWait += dt;
      }
    }

    if (stopAt < Infinity) target = Math.min(target, Math.sqrt(2 * COMFORT_DECEL * Math.max(0, stopAt - 0.3)));
    if (ai.squeeze > 0) {
      ai.squeeze -= dt;
      target = Math.min(target, SQUEEZE_SPEED);
    }
    if (ai.pause > 0) target = 0;

    this._applySpeed(car, v, target, ai.speedScale > FAST_LANE ? HW_THROTTLE : undefined);
    this._applySteer(car, ai, v);

    // 卡住偵測：等紅燈、讓車、排隊等前面的車都不算（但兩台車互相擋住要算）
    const leader = obstacle.car;
    ai.blockedBy = leader;
    const queued = (ai.stopping && beforeLine < 20) || ai.yielding || (leader !== null && leader.ai !== null && leader.ai.stuck === 0 && leader.ai.blockedBy !== car);
    ai.stuck = v < 0.5 && !queued ? ai.stuck + dt : 0;
    ai.still = v < 0.3 ? (ai.still ?? 0) + dt : 0; // [車流] 停著不動多久（不管原因；塞死的車陣用）
    // [車流] 兩台車都開進路口、在路口裡面對面互相擋住（誰都不能往前）：路權小的那台倒車一小段，讓對方先過。
    // 後面沒空間倒車就換對方倒。以前兩台一直停著，玩家在旁邊時（卡住的車不會被移走）永遠卡著（松智路 × 松智路31巷）。
    // 在路上面對面（來回兩條車道畫得太近）、太近了靠邊也錯不開：一樣一台先倒車，再靠邊開過去
    if (
      this.osm &&
      leader !== null &&
      leader.ai?.mode === 'grid' &&
      leader.ai.blockedBy === car &&
      (facing || (ai.boxNode !== null && leader.ai.boxNode !== null)) &&
      ai.still > DEADLOCK_TIME &&
      (leader.ai.still ?? 0) > DEADLOCK_TIME &&
      this._clearBehind(car, BACKOFF_CHECK, ctx) &&
      (this._givesWay(car, ai, leader) || !this._clearBehind(leader, BACKOFF_CHECK, ctx))
    ) {
      ai.unstick = BACKOFF_TIME;
      ai.still = 0;
    } else if (this.osm && leader !== null && ai.squeeze <= 0 && ai.still > SQUEEZE_WAIT && this._ringFirst(car, ai)) {
      // [北台灣] 匝道和平面道路併在一起的地方：兩台公車並排、車頭互相擋住，後面又都有車貼著不能倒
      ai.squeeze = SQUEEZE_TIME;
      ai.squeezeBy = leader;
      ai.still = 0;
    }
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

    let range = Math.max(18, v * 3.2 + 12);
    // [車流] 快到停止線、還沒決定要不要開進路口：往前看到路口出口再過去一台車的地方（出口塞住就不要進去卡在路口中間）
    if (this.osm && !ai.committed && ai.turnEndS < Infinity && ai.stopS - (ai.s + car.halfLength) < 12) {
      range = clamp(Math.max(range, ai.turnEndS + car.spec.length + MIN_GAP + 2 - ai.s), 0, EXIT_LOOK);
    }
    const px = car.position.x;
    const pz = car.position.z;
    const reach = range + 6;
    const near = this._near;
    near.length = 0;
    const py = car.position.y;
    const passing = ai.squeeze > 0 ? ai.squeezeBy : null;
    for (const other of this.vehicles.cars) {
      if (other === car || other === passing) continue;
      const dx = other.position.x - px;
      const dz = other.position.z - pz;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (Math.abs(other.position.y - py) > 2.5) continue; // 高架橋上和橋下互不影響
      if (dx * car.fx + dz * car.fz < -other.radius) continue; // 在後面的不用管
      near.push(other);
    }
    const pedestrians = this._nearPeople;
    const margins = this._nearMargins;
    pedestrians.length = 0;
    margins.length = 0;
    for (const person of ctx.pedestrians) {
      const dx = person.position.x - px;
      const dz = person.position.z - pz;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (Math.abs(person.position.y - py) > 2.5) continue;
      if (dx * car.fx + dz * car.fz < -2) continue;
      pedestrians.push(person);
      // [車流] 站在人行道上的玩家（NPC 行人只有走到馬路上才會在名單裡）：車身快碰到才停
      // （0.35：路徑點每 1.5 公尺一個，夾在兩點中間的人也量得到）。
      // 不然玩家站在路口轉角，靠邊右轉的車會一直停著等，後面整排車跟著卡住
      const onWalk = person.plan === undefined && this.osm && this.network.isWalk(person.position.x, person.position.z);
      // [北台灣] 沿著巷子路邊走的人：不用停下來跟在後面，從旁邊開過去
      const along = person.strip?.lane && person.plan !== 'cross' && person.mode !== 'down';
      margins.push(along ? -0.25 : onWalk ? 0.35 : 0.8);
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
      const turning = sv >= wideFrom && sv <= wideTo;
      const halfWidth = tight && turning ? baseWidth + TIGHT_TURN_MARGIN : baseWidth;
      for (const other of near) {
        if (distanceToObb(other, x, z) < halfWidth) {
          result.gap = Math.max(0, sv - front - STEP * 0.5);
          // [車流] 前車沿著「這一段路線」的速度（轉彎時前車的方向和自己的車頭不一樣）
          const tx = path.x[i] - path.x[i - 1];
          const tz = path.z[i] - path.z[i - 1];
          const tl = Math.hypot(tx, tz) || 1;
          result.speed = Math.max(0, (other.vx * tx + other.vz * tz) / tl);
          result.s = sv;
          result.index = i;
          result.car = other;
          return result;
        }
      }
      for (let j = 0; j < pedestrians.length; j++) {
        const person = pedestrians[j];
        // [北台灣] 巷子路邊的人：直直開過去沒關係，轉彎時車身會掃到路邊，要等人走過去
        const margin = margins[j] < 0 && turning ? (person.mode === 'wait' ? 0.1 : 0.6) : margins[j];
        const r = halfWidth + person.radius + margin;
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
   * [車流] 來回兩條車道畫得太近的地方（兩條單行道中間沒有分隔島、窄路上的大車）：和對面的車面對面時，
   * 兩台都往旁邊靠到錯得開為止。以前兩台一直面對面停著，後面的車跟著塞住（(280, -1866) 等了一分多鐘）。
   * 回傳：前面擋住自己的是不是對面來的車（路口裡的不算：那裡是倒車讓路）
   */
  _stepAside(car, ai, other, index) {
    if (other === null || other.ai?.mode !== 'grid' || other.fx * car.fx + other.fz * car.fz > -0.85) return false;
    const p = ai.path.project(other.position.x, other.position.z, index, this._asideProj);
    if (p.s > ai.turnStartS && p.s < ai.turnEndS) return false;
    const right = (other.position.z - p.z) * p.tx - (other.position.x - p.x) * p.tz; // 對面的車在自己車道中心右邊多少
    const need = car.halfWidth + other.halfWidth + ASIDE_GAP - Math.abs(right);
    if (need > 0) {
      const room = Math.max(0.3, (ai.lane?.width ?? 3.2) / 2 - car.halfWidth + ASIDE_OVER);
      ai.aside = Math.min(need, room) * (right > 0.3 ? -1 : 1);
    }
    ai.asideTime = ASIDE_HOLD;
    return true;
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

  /** 路線剛剛轉過急彎，車頭還朝著彎道裡的方向 */
  _inBend(car, path, proj) {
    for (let i = proj.index; i >= 0; i--) {
      const dx = path.x[i + 1] - path.x[i];
      const dz = path.z[i + 1] - path.z[i];
      const len = Math.hypot(dx, dz);
      if (len > 0.05 && car.fx * dx + car.fz * dz > 0.35 * len) return true;
      if (path.s[i] < proj.s - BEND_BACK) break;
    }
    return false;
  }

  /**
   * 被撞歪、偏離路線而停在路上的車（司機放棄了）：找最近、方向差不多的車道，換一位司機從這裡繼續開。
   * 找不到就回傳 false（之後等玩家看不到時移走）。只用在真實地圖。wide：放寬條件（斜著停的、離車道遠一點的）
   */
  _readopt(car, wide = false) {
    if (!this.osm || car.rejoins >= REJOIN_LIMIT) return false;
    const minAlign = wide ? WIDE.align : READOPT_ALIGN;
    const nearBy = wide ? WIDE.near : READOPT_DISTANCE;
    const reach = wide ? WIDE.ahead : READOPT_AHEAD;
    const cone = wide ? WIDE.cone : 0.8;
    const px = car.position.x;
    const pz = car.position.z;
    let best = null;
    let bestScore = Infinity;
    const ground = this.vehicles.heightAt(px, pz, -Infinity);
    for (const lane of this.network.lanesNear(px, pz, reach)) {
      if (!lane.core || (lane.highway && car.spec.kind === 'scooter')) continue;
      if (px < lane.minX - reach || px > lane.maxX + reach || pz < lane.minZ - reach || pz > lane.maxZ + reach) continue;
      if (lane.line && (car.spec.kind === 'truck' || car.spec.kind === 'bus') && (lane.low || lane.rank <= 1 || lane.width < 3 || (lane.rank === 2 && lane.count === 1))) continue;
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
        if (align < minAlign) continue;
        const t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
        const d = Math.hypot(ax + dx * t - px, az + dz * t - pz);
        if (d > reach) continue;
        const remaining = lane.length - (line.s[i] + len * t);
        if (remaining < 2) continue; // 已經在車道盡頭（路口裡）：接不回去
        if (Math.abs((laneHeight(lane, line.s[i] + len * t) ?? ground) - car.position.y) > 2.5) continue; // [北台灣] 橋上的車不接到橋下的路
        let score = d + (1 - align) * 4;
        if (d > nearBy) {
          // 停在路口裡：前方不遠處有一條方向差不多的車道起點，直直開過去接上
          if (i !== 0 || t > 0) continue;
          const toX = (ax - px) / d;
          const toZ = (az - pz) / d;
          if (car.fx * toX + car.fz * toZ < cone) continue;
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
    ai.rejoin = REJOIN_TIME;
    car.rejoins = (car.rejoins ?? 0) + 1;
    this._plan(ai, best, px, pz, 2);
    return true;
  }

  /** 接不回車道的車：找最近的車道，慢慢把車頭轉過去、挪到車道上（之後換一位司機繼續開） */
  _startTurn(car) {
    if (!this.osm) return;
    const px = car.position.x;
    const pz = car.position.z;
    const ground = this.vehicles.heightAt(px, pz, -Infinity);
    let best = null;
    let bestScore = Infinity;
    for (const lane of this.network.lanesNear(px, pz, TURN_REACH)) {
      if (!lane.core || (lane.highway && car.spec.kind === 'scooter')) continue;
      if ((car.spec.kind === 'truck' || car.spec.kind === 'bus') && (lane.low || lane.rank <= 1 || lane.width < 3 || (lane.rank === 2 && lane.count === 1))) continue;
      if (px < lane.minX - TURN_REACH || px > lane.maxX + TURN_REACH || pz < lane.minZ - TURN_REACH || pz > lane.maxZ + TURN_REACH) continue;
      const { line } = lane;
      for (let i = 0; i < line.count - 1; i++) {
        const dx = line.x[i + 1] - line.x[i];
        const dz = line.z[i + 1] - line.z[i];
        const len = Math.hypot(dx, dz);
        if (len < 0.01) continue;
        const t = clamp(((px - line.x[i]) * dx + (pz - line.z[i]) * dz) / (len * len), 0, 1);
        const x = line.x[i] + dx * t;
        const z = line.z[i] + dz * t;
        const d = Math.hypot(x - px, z - pz);
        if (d > TURN_REACH || lane.length - (line.s[i] + len * t) < 2) continue;
        const far = d > TURN_NEAR;
        if (far && (i > 0 || t > 0 || (x - px) * dx + (z - pz) * dz < 0.6 * d * len)) continue; // 遠的只看前方車道的起點
        if (Math.abs((laneHeight(lane, line.s[i] + len * t) ?? ground) - car.position.y) > 2.5) continue; // 橋上的車不接到橋下的路
        const score = d + (1 - (car.fx * dx + car.fz * dz) / len) * 4;
        if (score >= bestScore) continue;
        bestScore = score;
        best = far ? { x: px, z: pz, yaw: Math.atan2(px - x, pz - z), time: 0 } : { x, z, yaw: Math.atan2(-dx, -dz), time: 0 };
      }
    }
    car.turning = best;
  }

  _turn(car, dt, ctx) {
    const to = car.turning;
    to.time += dt;
    if (!car.lost || car.driven || car === ctx.playerCar || to.time > TURN_LIMIT) {
      car.turning = null;
      return;
    }
    const left = Math.atan2(Math.sin(to.yaw - car.yaw), Math.cos(to.yaw - car.yaw));
    const dx = to.x - car.position.x;
    const dz = to.z - car.position.z;
    const d = Math.hypot(dx, dz);
    const step = Math.min(1, (TURN_SLIDE * dt) / (d || 1));
    car.wake();
    car.yaw += Math.sign(left) * Math.min(Math.abs(left), TURN_RATE * dt);
    car.updateAxes();
    car.position.x += dx * step;
    car.position.z += dz * step;
    car.vx = car.vz = car.yawRate = 0;
    if (Math.abs(left) > 0.2 || d > 1) return;
    car.turning = null;
    car.rejoins = 0;
    this._readopt(car, true);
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
    ai.boxTime = 0;
    ai.boxPts.length = 0;
    for (const v of ai.connPts) ai.boxPts.push(v);
  }

  /**
   * [車流] 路口出口後面還有多少空位：這台車開過路口、排到隊伍後面停下來時，車尾離出口還有幾公尺
   * （負的 = 車尾會停在路口裡，擋住橫向的車）。前面沒有會停下來的車回傳 Infinity。
   *
   * 沿著自己的路線往前看到出口過去 EXIT_ROOM_LOOK 公尺，找出前面順著同一個方向開的車，估計每台會停在哪裡：
   *   要停紅燈或讓車（還沒開進下一個路口）：停在它自己的停止線；
   *   停著（被別的車擋住）、沒有司機的車：停在原地；
   *   開得動、前面沒擋住：會一直開走（不算）。
   * 後面的車會排在前面那台後面（車身加上停車距離），一台一台往回推到自己。
   * 橫越自己路線的車不算（它會開走；真的擋在前面時，探測會停車）。
   */
  _exitRoom(car, ai) {
    const path = ai.path;
    const exitS = ai.turnEndS;
    if (!(exitS < Infinity)) return Infinity;
    // 出口車道盡頭的紅綠燈不是綠燈：開過去的車（已經在路口裡的也是）最多開到那裡的停止線
    const wall = this._exitWall(car, ai);
    const startS = ai.s + car.halfLength;
    const endS = exitS + EXIT_ROOM_LOOK;
    const px = car.position.x;
    const pz = car.position.z;
    const py = car.position.y;
    const reach = endS - ai.s + 6;
    const near = this._roomNear ?? (this._roomNear = []);
    near.length = 0;
    for (const other of this.vehicles.cars) {
      if (other === car) continue;
      const dx = other.position.x - px;
      const dz = other.position.z - pz;
      if (dx * dx + dz * dz > reach * reach) continue;
      if (Math.abs(other.position.y - py) > 2.5) continue;
      if (dx * car.fx + dz * car.fz < -other.radius) continue;
      near.push(other);
    }
    if (near.length === 0 && (ai.node?.signalized || !ai.node?.box?.length)) return this._roomLeft(car, ai, wall, wall + MIN_GAP, true);
    const queue = this._roomQueue ?? (this._roomQueue = []); // [停下來時車尾的位置, 車長, ...]
    queue.length = 0;
    const seen = this._roomSeen ?? (this._roomSeen = new Set());
    seen.clear();
    const halfWidth = car.halfWidth + 0.3;
    // [車流] 出口短到放不下兩台車、盡頭有紅綠燈（11弄路口出來 8 公尺就到信義路 × 基隆路）：前面的車還沒決定開過那個路口，
    // 就當成會停在盡頭的停止線（它在那裡讓車時，跟進去的車整台卡在路口裡，橫向的車都過不去）
    // 公車、卡車（LONG_VEHICLE）出口在 EXIT_ROOM_LOOK 以內就這樣算：前面的車在那個紅綠燈停下來時，長長的車尾會卡在路口裡
    // （莊敬路上的公車停在 28 公尺的路段上等左轉，車尾在吳興街269巷1弄的路口裡停了 1 分半）
    const shortExit = ai.next.to?.signalized === true && ai.next.length <= (car.spec.length > LONG_VEHICLE ? EXIT_ROOM_LOOK : SHORT_EXIT);
    for (let i = Math.max(1, ai.index + 1); i < path.count; i++) {
      const sv = path.s[i];
      if (sv < startS) continue;
      if (sv > endS) break;
      const x = path.x[i];
      const z = path.z[i];
      const tx = x - path.x[i - 1];
      const tz = z - path.z[i - 1];
      const tl = Math.hypot(tx, tz) || 1;
      for (const other of near) {
        if (seen.has(other) || distanceToObb(other, x, z) >= halfWidth) continue;
        seen.add(other);
        if ((other.fx * tx + other.fz * tz) / tl < 0.5) continue; // 橫越過去的車
        const oa = other.ai;
        const speed = (other.vx * tx + other.vz * tz) / tl;
        let rest = Infinity; // 這台車停下來時車尾在自己路線上的位置
        if (!oa || oa.mode !== 'grid') {
          if (Math.abs(speed) < FREE_SPEED || !other.driven) rest = sv; // 沒有司機的車（路邊停車、司機放棄的車）
        } else if (oa.mergeStop || (shortExit && oa.next === ai.next && oa.lane !== ai.next)) {
          rest = sv + Math.max(0, oa.path.length - 0.3 - (oa.s + other.halfLength)); // 會停在短出口盡頭的停止線（讓別的車併線，見 _mergeAhead）
        } else if (!oa.committed && (oa.stopping || oa.yielding || oa.full || oa.turn === 'stop' || (shortExit && oa.lane === ai.next))) {
          rest = sv + Math.max(0, oa.stopS - (oa.s + other.halfLength)); // 停在它自己的停止線（紅燈、讓車、出口塞住、死巷）
        } else if (speed < FREE_SPEED && oa.blockedBy !== null) {
          rest = sv; // 被前面的車擋住
        }
        queue.push(rest, other.spec.length);
      }
    }
    // 從最前面那台往回推：每台車最多停到前一台車尾後面 MIN_GAP 的地方（最前面那台最多停到紅燈的停止線）
    let rear = wall + MIN_GAP;
    for (let k = queue.length - 2; k >= 0; k -= 2) rear = Math.min(queue[k], rear - MIN_GAP - queue[k + 1]);
    // [車流] 沒有紅綠燈的路口：從別的方向開進來、要開進同一條出口的車（不在自己的路線上）已經在路口裡，會比自己先開進去，空位要留給它。
    // 不然它卡在路口裡等出口空出來，停止線的車一有空位就先開進去，它一直等（莊敬路289巷4弄右轉進325巷的機車在路口裡停了 1 分多鐘）。
    // 有紅綠燈的路口不這樣：11弄的車會一直被算成「出口塞住」，輪不到它（見 _mustWait 的拉鍊式）
    let ahead = false;
    const box = ai.node?.signalized ? null : ai.node?.box;
    if (box) {
      for (const other of box) {
        const oa = other.ai;
        if (other === car || seen.has(other) || !oa || oa.boxNode !== ai.node || oa.next !== ai.next || oa.lane === ai.lane) continue;
        rear -= MIN_GAP + other.spec.length;
        ahead = true;
      }
    }
    return this._roomLeft(car, ai, wall, rear, queue.length === 0 && !ahead);
  }

  /**
   * [車流] 排隊的最後一台車尾在 rear 時，自己停下來車尾離路口出口還有多少空間。
   * 出口短到空著也停不下這台車（公車、卡車開進 8 公尺的出口）：裡面沒車、盡頭又可以開過去（綠燈或沒有紅綠燈）就算有空間，不然永遠過不去
   */
  _roomLeft(car, ai, wall, rear, empty) {
    const exitS = ai.turnEndS;
    const room = rear - MIN_GAP - car.spec.length - exitS;
    if (room < -EXIT_SLACK && empty && wall - car.spec.length - exitS < -EXIT_SLACK && this._exitGreen(ai.next)) return Infinity;
    return room;
  }

  /**
   * [車流] 出口車道很短（EXIT_ROOM_LOOK 以內）、盡頭有紅綠燈，而且那裡的綠燈剩下的時間不夠自己開到（快變燈、黃燈、紅燈）：
   * 前面的車（還在開的也是）都會停在那裡的停止線，回傳那條停止線在自己路線上的位置（不然 Infinity）。
   * 信義路四段 × 光復南路473巷11弄：出口只有 8 公尺就到信義路 × 基隆路的停止線。
   * 不看燈號、短出口都這樣算的話：基隆路一段往南轉進松壽路（21 公尺就到下一個紅綠燈），
   * 綠燈時前面的車明明會開走，公車也要等整段出口空出來，基隆路往南會排好幾百公尺。
   * 盡頭沒有紅綠燈的短出口：前面的車會不會停下來讓車，看它自己現在的狀態就知道（見 _exitRoom）
   */
  _exitWall(car, ai) {
    const next = ai.next;
    if (!next || !(ai.turnEndS < Infinity) || next.length > EXIT_ROOM_LOOK || !next.to?.signalized) return Infinity;
    const ahead = ai.path.length - ai.s; // 到出口盡頭的停止線還有多遠
    const time = ahead / Math.max(Math.abs(car.forwardSpeed), WALL_SPEED) + WALL_MARGIN;
    if (this.lights.greenLeft(next.to, next.group) > time) return Infinity;
    return ai.path.length - 0.3;
  }

  /**
   * [車流] 這台車的出口車道很短（MERGE_LINK 以內）、盡頭是綠燈的路口，那裡旁邊車道有車停在停止線等著直走，
   * 而且要和自己（直走的話）併進同一條車道，已經等了 MERGE_WAIT 秒以上：回傳 true（開到出口盡頭的停止線停下來，讓它先走）。
   * 信義路四段往東中間 2 線：從 11弄路口出來只有 8 公尺就到信義路 × 基隆路，兩線在路口裡併成一線。
   * 開上這 8 公尺的車都還很快、停不下來，另一線停在停止線的車整個綠燈都等不到空檔（等了 100 多秒），後面的車一路排進 11弄的路口。
   * 停下來時車身會壓到後面路口的車（公車、卡車）不停（停不進出口）
   */
  _mergeAhead(car, ai) {
    const next = ai.next;
    const node = next.to;
    if (!node?.signalized || this.lights.state(node, next.group) !== 'green') return false;
    if (car.spec.length + 0.5 > next.length) return false;
    for (const other of this.cars) {
      const oa = other.ai;
      if (other === car || !oa || oa.mode !== 'grid' || oa.node !== node || oa.lane === next) continue;
      if (oa.committed || !oa.yielding || oa.full || oa.turn !== 'straight') continue;
      if (oa.yieldTime < MERGE_WAIT || oa.yieldTime > MERGE_LIMIT || oa.stopS - (oa.s + other.halfLength) > 3) continue;
      if (this.network.straightExit(next, oa.next) === oa.next) return true;
    }
    return false;
  }

  /** [車流] other 從很短的出口開過來（還沒開到自己的路口）、停不下來或很快就到、又不會停下來讓自己：直走的話會和自己（ai）併進同一條車道 */
  _mergeRush(car, ai, other, oa) {
    const speed = other.forwardSpeed;
    if (speed < 1) return false;
    const distance = oa.path.length - 0.3 - (oa.s + other.halfLength); // 到自己這個路口停止線的距離
    if (distance < -1 || (distance / speed > MERGE_GAP && distance > (speed * speed) / (2 * COMFORT_DECEL) + 1.5)) return false;
    return this.network.straightExit(oa.next, ai.next) === ai.next;
  }

  /** [車流] 出口車道盡頭的路口現在可以開過去：沒有紅綠燈，或是綠燈 */
  _exitGreen(next) {
    return !next.to?.signalized || this.lights.state(next.to, next.group) === 'green';
  }

  /** [車流] 兩台車在路口裡互相擋住時，car 要不要讓 other：支道讓幹道、轉彎讓直行，都一樣時編號大的讓 */
  _givesWay(car, ai, other) {
    const oa = other.ai;
    if (ai.lane.rank !== oa.lane.rank) return ai.lane.rank < oa.lane.rank;
    if ((ai.turn === 'straight') !== (oa.turn === 'straight')) return ai.turn !== 'straight';
    return car.id > other.id;
  }

  /** [北台灣] 從 car 開始一個等一個，最後又等到 car（互相卡死）：這一圈裡路權最大的那台先擠過去，輪到自己就回傳 true */
  _ringFirst(car, ai) {
    let first = car;
    let other = ai.blockedBy;
    for (let n = 0; n < SQUEEZE_RING; n++) {
      if (other === car) return first === car;
      const oa = other?.ai;
      if (oa?.mode !== 'grid' || (oa.still ?? 0) < SQUEEZE_WAIT * 0.7) return false;
      if (this._givesWay(first, first.ai, other)) first = other;
      other = oa.blockedBy;
    }
    return false;
  }

  /** 要不要在停止線等：路口裡有會撞到的車，或有該先走的車快到了 */
  _mustWait(car, ai) {
    const node = ai.node;
    ai.courtesy = null; // [車流] 正在讓哪台車先進來（見下面的拉鍊式）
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
        // [車流] 和自己直走併進同一條出口車道（或已經開上那條車道）、開得動、又在自己前面的車：跟在它後面就好（探測會跟車）。
        // 不然大路口（信義路 × 基隆路：停止線到出口 50 幾公尺）併線那一邊的車要等路口裡的車全部開完，綠燈時一直等不到
        // 很短的出口（一連串很近的小路口）不這樣：自己的路線只到出口盡頭，看不到更前面停下來的車，跟太近會追撞
        if (
          node.signalized &&
          ai.next.length > MERGE_LINK &&
          other.forwardSpeed > MERGE_FOLLOW &&
          (oa.lane === ai.next ||
            (ai.turn === 'straight' && oa.turn === 'straight' && oa.next === ai.next &&
              oa.turnEndS - (oa.s + other.halfLength) + other.spec.length + MIN_GAP < ai.turnEndS - (ai.s + car.halfLength)))
        ) {
          continue;
        }
        // [車流] 兩台車都停住、對方在等自己讓開（互相等會卡死）：自己先走，前面真的有車會停
        if (oa.blockedBy === car && (oa.still ?? 0) > DEADLOCK_TIME && ai.yieldTime > DEADLOCK_TIME) continue;
        // [車流] 只看對方還沒開過的那段。等很久了、對方又停在路口裡不動（等行人、前面塞住）：
        // 只要它的車身沒擋到自己的路線就先走（不然綠燈一次又一次過去，後面整排車跟著卡住）；真的擋到時探測會停車
        // [車流] 對方停在路口裡更久了（卡在牆角或路緣、前面塞死）：只看它的車身有沒有擋到自己的路線，沒擋到就先走。
        // 不這樣的話，玩家在旁邊時（塞住的車不會被移走）整個路口會一直卡死（基隆路二段 × 光復南路）。它之後開動時探測會看到這台車
        // [車流] 一直慢慢往前挪的車（still 一直歸零）：開進路口太久也算停在路口裡（11弄左轉的車在路口裡停停走走 2 分鐘，信義路的車一直等它）
        // [車流] 「停在路口裡多久」只算開進路口之後的時間：在停止線等了很久、剛起步開進路口的車還沒開動（still 還很大）時不算。
        // 不然兩邊都等很久的車會同時開進路口，在路口中間面對面互相擋住（松智路 × 松智路31巷）
        const parked = Math.min(oa.still ?? 0, oa.boxTime ?? 0);
        if (ai.yieldTime > BOX_PATIENCE && (parked > BOX_STALL || (oa.boxTime ?? 0) > BOX_LINGER)) {
          if (bodyOnPath(other, ai.connPts, car.halfWidth + BOX_BODY_MARGIN)) return true;
          continue;
        }
        const reach = ai.yieldTime > BOX_PATIENCE && Math.abs(other.forwardSpeed) < 1 && parked > BOX_SETTLE ? BOX_REACH : Infinity;
        if (conflictAhead(ai.connPts, other, clearance(car, other, oa.boxLane), reach)) return true;
      }
    }
    // 大家互相讓：等太久就先走（路口裡有車時上面已經擋住了）。
    // [車流] 但快開到路口、速度又快的車還是要讓，不然會被撞
    const impatient = ai.yieldTime > YIELD_PATIENCE;
    const tx = ai.lane.tx1;
    const tz = ai.lane.tz1;
    const px = car.position.x;
    const pz = car.position.z;
    const rush = this.osm && node.signalized && ai.turn === 'straight' && this.network.straightExit !== undefined; // [車流] 見 _mergeRush
    // [車流] 正在讓自己先進去的車（見下面的拉鍊式）停在哪條車道、離停止線多遠：排在它後面的車也開不過來，不用讓
    const held = ai.heldBy?.ai;
    const heldLane = held && held.courtesy === car && held.yielding && held.node === node ? held.lane : null;
    const heldS = heldLane ? held.s : 0;
    for (const other of this.cars) {
      const oa = other.ai;
      if (other === car || !oa || oa.mode !== 'grid') continue;
      if (oa.node !== node) {
        // [車流] 從很短的出口開過來、等一下會和自己併進同一條車道的車：停不下來（或很快就到）又不會停下來讓自己的，要讓它先過。
        // 不然自己剛起步，它就從旁邊衝過來擠進同一條車道（短出口上的車看不到這裡在等的車）
        if (rush && !oa.mergeStop && oa.next?.to === node && oa.next !== ai.lane && oa.next.length <= MERGE_LINK) {
          const dx = other.position.x - px;
          const dz = other.position.z - pz;
          if (dx * dx + dz * dz < 70 * 70 && this._mergeRush(car, ai, other, oa)) return true;
        }
        // [車流] 黃燈、全紅時趁機左轉（ai.clearing）：從很短的出口開過來的快車（在前一個路口黃燈時衝過來的）等一下就會開進這個路口，
        // 它還沒算進這個路口，上面看不到。要等它過去（信義路 × 基隆路：公車黃燈左轉，被從 11弄路口衝過來的機車撞上）。
        // 在前一個路口停下來的車、開上短出口時還煞得住的車不用等（不然對向一直有車時，左轉的車連黃燈也轉不過去）
        if (
          ai.clearing && !oa.stopping && oa.next?.to === node && oa.next.length <= MERGE_LINK && other.forwardSpeed > IMMINENT_SPEED &&
          other.forwardSpeed * other.forwardSpeed > 2 * RUSH_DECEL * oa.next.length
        ) {
          const dx = other.position.x - px;
          const dz = other.position.z - pz;
          if (dx * dx + dz * dz < 70 * 70) return true;
        }
        continue;
      }
      if (oa.committed || oa.stopping) continue;
      if (oa.lane === ai.lane) continue;
      if (oa.courtesy === car && oa.yielding) continue; // [車流] 對方正在讓自己先進去
      if (oa.lane === heldLane && oa.s < heldS) continue; // 排在讓自己的車後面
      const dx = other.position.x - px;
      const dz = other.position.z - pz;
      if (dx * dx + dz * dz > 70 * 70) continue;
      const distance = oa.stopS - (oa.s + other.halfLength);
      // [車流] 開得很快的車（幹道上 50 公里）離停止線超過 45 公尺也要看：4 秒內會開到就算
      if (distance > Math.max(45, other.forwardSpeed * YIELD_HORIZON) || distance / Math.max(other.forwardSpeed, 2) > YIELD_HORIZON) continue;
      // [車流] 大馬路的快車道、慢車道分開，在路口裡要換到隔壁那條路的車：每次綠燈都等不到空檔（仁愛路 × 建國南路等了 3 分鐘）
      const starved =
        node.signalized && ai.turn === 'straight' && oa.turn === 'straight' && oa.yielding && !oa.full && distance < 3 &&
        (oa.still ?? 0) > STARVED && (ai.still ?? 0) < oa.still && ai.yieldTime < STARVED_HOLD;
      if (impatient && !starved) {
        // [車流] 從小路匯入幹道：幹道上開過來的車等再久也要讓（路口很長時，匯入的車還沒開完、幹道的車就追上來了）
        const major = !node.signalized && oa.lane.rank > ai.lane.rank;
        // [車流] 對方也停在停止線等（想開、被路口裡的車擋住；不是出口塞住）：還是要讓。
        // 有紅綠燈時一定讓（綠燈時對向直行車在等，左轉車不能插隊）；沒有紅綠燈時，對方等得比自己久才讓（先到先走），
        // 自己也等了很久（對方可能是被別的東西擋住）就不管了。以前等不耐煩的車不管停著的車就開，
        // 綠燈時一台接一台的對向左轉車插進路口，停在停止線等最久的直行車一直走不了（信義路 × 基隆路等了 20 幾秒）
        const waiting =
          oa.yielding &&
          !oa.full &&
          distance < 3 &&
          oa.yieldTime < FIFO_LIMIT &&
          (node.signalized || (oa.yieldTime > ai.yieldTime && ai.yieldTime < FIFO_PATIENCE));
        if (!waiting && (other.forwardSpeed < IMMINENT_SPEED || distance / other.forwardSpeed > (major ? YIELD_HORIZON : IMMINENT_TIME))) continue;
      }
      // [車流] 對方已經快到停止線、來不及停了：不管路權都讓它先過
      const cannotStop = other.forwardSpeed > IMMINENT_SPEED && distance < (other.forwardSpeed * other.forwardSpeed) / (2 * COMFORT_DECEL) + 1.5;
      // 對方有沒有路權
      // [車流] 兩條車道直走併進同一條車道（車道變少，例如基隆路一段 (-197,-679) 4 線變 2 線）：晚到的讓先到的（拉鍊式）。
      // 以前直走的車互相不讓，兩邊照開，在併線的地方擦撞、追撞
      const merge = ai.turn === 'straight' && oa.turn === 'straight' && ai.next === oa.next;
      let priority;
      if (cannotStop) priority = true;
      // [車流] 有紅綠燈的路口也一樣：以前綠燈時只看誰先開進路口，停在停止線的車要等另一邊整排車都開完
      // （信義路四段往東：中間的 2 線在信義路 × 基隆路併進外側車道，一直等不到空檔，後面排到 11弄的路口裡）。
      // 開進同一條路、同一個方向的相鄰車道（車道變少時路線會靠得很近）也算
      else if (node.signalized && ai.turn === 'straight' && oa.turn === 'straight' && (merge || (ai.next.edge === oa.next.edge && ai.next.forward === oa.next.forward))) {
        // [車流] 兩台都停在停止線（短出口開過來的車停下來讓它，見 _mergeAhead）：等比較久的先走，不看編號
        const bothWaiting = distance < 3 && ai.stopS - (ai.s + car.halfLength) < 3 && Math.abs(other.forwardSpeed) < 1 && Math.abs(car.forwardSpeed) < 1;
        if (bothWaiting && oa.yieldTime !== ai.yieldTime) priority = oa.yieldTime > ai.yieldTime && oa.yieldTime < MERGE_LIMIT;
        else priority = arrivesFirst(other, distance, car, ai);
      }
      // [車流] 小路和大路同一組燈的路口（11弄接到信義路四段，見 TrafficLights._alignFeeders）：
      // 小路轉出來要讓大路直行的車；兩台都轉彎（小路左轉出來、大路左轉進小路，路線會交叉）時先到先走
      else if (node.feeder && (ai.turn === 'straight') !== (oa.turn === 'straight')) priority = oa.turn === 'straight';
      else if (node.feeder && ai.turn !== 'straight') priority = arrivesFirst(other, distance, car, ai);
      else if (node.signalized) priority = ai.turn === 'left' && oa.turn !== 'left'; // 綠燈左轉要讓對向直行、右轉
      else if (oa.lane.rank !== ai.lane.rank) priority = oa.lane.rank > ai.lane.rank; // 支道讓幹道
      else if ((ai.turn === 'straight') !== (oa.turn === 'straight')) priority = oa.turn === 'straight'; // 轉彎讓直行
      else if (merge) priority = arrivesFirst(other, distance, car, ai);
      else {
        const side = -tz * oa.lane.tx1 + tx * oa.lane.tz1;
        if (side < -0.5) priority = true; // 左方車讓右方車
        else if (side > 0.5 || ai.turn === 'straight' || tx * oa.lane.tx1 + tz * oa.lane.tz1 > -0.5) priority = false;
        // [車流] 沒有紅綠燈、面對面開過來、兩台都要轉彎：左轉讓右轉；兩台都左轉（路線會交叉）時晚到的讓先到的，
        // 一樣快到時看編號。以前兩台都照開，等一台開進路口、另一台才發現時已經停不下來（松智路 32 巷 × 33 巷每次都撞在這裡）
        else if (ai.turn !== oa.turn) priority = ai.turn === 'left';
        else priority = arrivesFirst(other, distance, car, ai);
      }
      // [車流] 沒有紅綠燈的路口、自己在排隊（停著或慢慢開）：小路轉出來、要和自己併進同一條車道的車已經在停止線等很久了，
      // 讓它先進來（拉鍊式，一次一台）。以前排隊的車一台接一台跟上去，小路的車等不到空檔
      // （莊敬路289巷4弄右轉進325巷：325巷往莊敬路的車一直排隊，4弄的車等了 2 分鐘被移走）
      // [車流] 小路和大路同一組燈的路口（node.feeder，見 TrafficLights._alignFeeders）也一樣：綠燈時大路的車一台接一台開過來，
      // 小路轉出來的車等不到空檔（光復南路473巷11弄左轉進信義路四段：等了 1 分半以上）。有紅綠燈時看這次綠燈等了多久（紅燈時 yieldTime 歸零）
      // [車流] 沒有紅綠燈時，「等太久、大概被別的東西擋住」只算出口有空位時等的（openWait）：出口塞住時兩邊都在等同一個空位，
      // 用總共等了多久來算的話，小路的車等超過 COURTESY_LIMIT 之後就再也沒有車讓它（莊敬路289巷4弄的車一直等到被移走）。
      // 沒有紅綠燈時，對方標著「出口塞住」也讓：自己看到空位時，它下一刻也會看到（公車要比較大的空位：自己停下來等一下，出口就會空出來）。
      // 對方其實開不了時，自己等了 YIELD_PATIENCE 就不耐煩、不再看它（見上面），不會一直卡住
      // [車流] 有紅綠燈的路口：自己右轉、對向左轉的車要開進同一條車道（莊敬路 × 莊敬路325巷：對向右轉的車先把 29 公尺的出口塞滿，
      // 左轉的車整個綠燈都輪不到，等了 2 分多鐘）。出口很短（EXIT_ROOM_LOOK 以內）時輪流（看它這次綠燈在停止線等了多久），
      // 自己最多讓 COURTESY_HOLD 秒（出口長的話左轉車等得到空位：右轉車停下來，只會讓後面直走的車一起等）
      const turnMerge =
        node.signalized && !node.feeder && ai.turn === 'right' && oa.turn === 'left' && ai.next.length <= EXIT_ROOM_LOOK && ai.yieldTime < COURTESY_HOLD;
      const waited = turnMerge ? oa.lineWait : node.signalized ? oa.yieldTime : (oa.still ?? 0);
      const open = turnMerge ? oa.lineWait : node.signalized ? oa.yieldTime : (oa.openWait ?? 0);
      const courtesy =
        !priority && (!node.signalized || node.feeder || turnMerge) && ai.next === oa.next && distance < 3 &&
        (!oa.full || !node.signalized || turnMerge) &&
        waited > (node.signalized ? FEEDER_COURTESY : COURTESY_TIME) && open < COURTESY_LIMIT &&
        car.forwardSpeed < 3 && oa.lane.rank <= ai.lane.rank;
      if (!priority && !courtesy && !starved) continue;
      if (pathsConflict(ai.connPts, oa.connPts, 0, clearance(car, other, oa.lane))) {
        if (courtesy || starved) {
          ai.courtesy = other;
          oa.heldBy = car;
        }
        return true;
      }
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
    const choice = this.network.chooseNext(lane, this.rand, ai.avoidRight, ai.big, ai.slow);
    ai.unsticks = 0;
    if (this.network.buildPath) {
      // 真實道路：道路網自己排路徑（車道 → 路口曲線 → 下一條車道）
      const plan = this.network.buildPath(ai.path, lane, entryX, entryZ, choice, Math.max(ai.big ? 7 : 0, ai.turnRadius ?? 0));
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
    const extra = ctx.extra ?? []; // [多人連線] 跟著我的玩家：他們附近的車也要留著，新車也會出現在他們附近
    const focus = extra.length ? nearestFocus(ctx.focus, extra) : ctx.focus;
    const view = this.view;
    view.read(ctx.camera);
    if (this.osm) this.network.recheckParked?.(this.vehicles.cars); // [車流] 路邊停的車開走了：那條車道重新開放
    let room = this._room(ctx.focus); // [北台灣] 還可以放幾台車
    let refill = REFILL;
    let misses = 0;
    for (const car of this.cars) {
      if (car === ctx.playerCar) {
        car.lost = false; // 玩家開過的車就是玩家的，不會再有 NPC 來開
        continue;
      }
      if (stored(car)) {
        // [北台灣] 收起來的車：附近的路放得下才拿出來（一次幾台）
        if (room <= 0 || refill <= 0 || misses >= REFILL_MISSES) continue;
        if (this._spawn(car, focus.pick ? focus.pick(this.rand) : focus, cfg.spawnMin, cfg.spawnMax, true)) {
          room--;
          refill--;
        } else misses++;
        continue;
      }
      const p = car.position;
      const distance = focus.distance ? focus.distance(p) : Math.hypot(p.x - focus.x, p.z - focus.z);
      // 司機放棄的車：停穩後試著回到最近的車道繼續開；回不去、擋在路上太久，就等玩家看不到時移走
      if (!car.ai && car.lost) {
        car.lostTime += RECYCLE_INTERVAL;
        const speed = Math.hypot(car.vx, car.vz);
        if (car.turning) continue; // 正在把車喬正
        if (car.lostTime >= LOST_SETTLE && speed < 1 && this._readopt(car, car.lostTime >= LOST_WIDE)) continue;
        if (car.lostTime >= LOST_TURN && speed < 1 && distance <= STUCK_FORCE_DISTANCE) this._startTurn(car);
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
      // [車流] 一直停著不動（互相讓、排在塞死的路口後面）：玩家看不到就移走；停太久看得到也移走
      else if (car.ai && car.ai.still > STILL_FORCE && distance > STUCK_FORCE_DISTANCE) move = true;
      else if (car.ai && car.ai.still > STILL_HIDDEN && distance > 40) move = !view.visible(p.x, p.y + 1, p.z);
      if (!move) continue;
      if (room < 0) {
        this._store(car);
        room++;
      } else if (!this._spawn(car, focus.pick ? focus.pick(this.rand) : focus, cfg.spawnMin, cfg.spawnMax, true) && distance > cfg.despawnFar && this.network.region) this._store(car);
    }
  }

  /**
   * [北台灣] 附近的路還放得下幾台車（負的：太多了，走遠的收起來）。信義區裡面、方格地圖：不限制。
   * 好幾個玩家一起時照帶頭的人附近算
   */
  _room(focus) {
    if (!this.network.region) return Infinity;
    const { spawnMin, spawnMax } = this.config;
    const limit = this._spawnCandidates(focus, spawnMin, spawnMax).room;
    if (limit === Infinity) return Infinity;
    let active = 0;
    for (const car of this.cars) if (!stored(car) && !car.ghost) active++;
    return Math.round(limit) - active;
  }

  /** [北台灣] 收起來：放到地圖角落的海底下，不會被看到、也不用算 */
  _store(car) {
    this.release(car);
    const b = this.vehicles.bounds;
    car.place(b.maxX - 20 - this.cars.indexOf(car) * 9, STORE_Y, b.minZ + 20, 0);
    car.setHome();
    car.sleeping = true;
    this.vehicles.refresh(car);
  }

  /** [北台灣] 附近的街道剛載入：開到車道盡頭停下來的車（那時候後面的路還沒載入）重新找路 */
  _joinRegion() {
    const region = this.network.region;
    if (!region || region.version === this._version) return;
    this._version = region.version;
    const nodes = new Set(region.changed);
    region.changed.length = 0;
    if (!nodes.size) return;
    for (const car of this.cars) {
      const ai = car.ai;
      if (ai?.mode === 'grid' && ai.turn === 'stop' && nodes.has(ai.node)) this._plan(ai, ai.lane, car.position.x, car.position.z);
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
      if (lane.line && (car.spec.kind === 'truck' || car.spec.kind === 'bus') && (lane.low || lane.rank <= 1 || lane.width < 3 || (lane.rank === 2 && lane.count === 1))) continue; // 大車不放在窄巷、比較矮的隧道
      if (lane.highway && !allowedOnHighway(car)) continue; // [北台灣] 國道
      const fast = lane.speed > FAST_LANE;
      const along = this.rand.range(3, lane.length - 10);
      const p = this._lanePoint(lane, along);
      const distance = Math.hypot(p.x - focus.x, p.z - focus.z);
      if (distance < minDistance || distance > maxDistance + (fast ? HW_SPAWN_EXTRA : 0)) continue;
      const y = (lane.ys ? laneHeight(lane, along) : null) ?? this.vehicles.heightAt(p.x, p.z, -Infinity); // 地面高度（真實地圖有地形起伏）；[北台灣] 橋上的車道用橋面高度
      if (!this._isClear(car, p.x, y, p.z, fast ? 24 : 14)) continue;
      if (hidden && !(fast && distance > HW_VISIBLE_SPAWN) && this.view.visible(p.x, y + 1, p.z)) continue;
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
    const region = this.network.region;
    const version = region?.version ?? 0;
    if (cache.min === minDistance && cache.max === maxDistance && cache.version === version && Math.hypot(focus.x - cache.x, focus.z - cache.z) < 8) return cache;
    cache.version = version;
    const list = cache.grid;
    list.length = 0;
    cache.highway.length = 0;
    let room = 0; // [北台灣] 這些路大概放得下幾台車
    for (const lane of this.network.lanesNear?.(focus.x, focus.z, maxDistance) ?? this.network.lanes) {
      if (lane.line && (lane.length < 16 || lane.deadEnd || lane.blocked || lane.core === false)) continue; // 真實道路：太短的路段、死巷、被路邊停車擋住的車道不放車
      const nearX = clamp(focus.x, lane.minX ?? Math.min(lane.x0, lane.x1), lane.maxX ?? Math.max(lane.x0, lane.x1));
      const nearZ = clamp(focus.z, lane.minZ ?? Math.min(lane.z0, lane.z1), lane.maxZ ?? Math.max(lane.z0, lane.z1));
      if (Math.hypot(nearX - focus.x, nearZ - focus.z) > maxDistance) continue;
      const far = Math.max(Math.hypot(lane.x0 - focus.x, lane.z0 - focus.z), Math.hypot(lane.x1 - focus.x, lane.z1 - focus.z));
      if (far < minDistance) continue;
      list.push(lane);
      if (region) room += roadRoom(lane, maxDistance);
    }
    cache.room = region && !region.inCore(focus.x, focus.z) ? (list.length ? Math.max(MIN_CARS, room) : 0) : Infinity;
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
    car.rejoins = 0;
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
    ai.slow = kind === 'scooter'; // [北台灣] 機車不上國道
    ai.turnRadius = turnRadius(car.spec, this.vehicleConfig); // [車流] 路口轉彎的路線至少這麼寬（轉得過去）
    ai.unstick = 0;
    ai.unsticks = 0;
    ai.jammed = 0;
    ai.still = 0;
    ai.aside = 0;
    ai.asideTime = 0;
    ai.boxNode = null;
    ai.boxTime = 0;
    ai.mergeStop = false;
    ai.lineWait = 0;
    ai.openWait = 0;
    ai.heldBy = null;
    ai.clearing = false;
    ai.yielding = false;
    ai.yieldTime = 0;
    ai.blockedBy = null;
    ai.squeeze = 0;
    ai.squeezeBy = null;
    ai.rejoin = 0;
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

/** [多人連線] 好幾個玩家：距離算最近的那一個；新車隨機出現在其中一個人附近（沒人看得到的地方） */
function nearestFocus(main, extra) {
  const all = [main, ...extra];
  return {
    x: main.x,
    z: main.z,
    distance: (p) => Math.min(...all.map((f) => Math.hypot(p.x - f.x, p.z - f.z))),
    pick: (rand) => all[Math.floor(rand.next() * all.length)] ?? main,
  };
}
