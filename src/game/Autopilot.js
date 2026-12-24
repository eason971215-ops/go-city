import { clamp } from '../utils/math.js';
import { distanceToObb } from '../physics/obb.js';
import { laneHeight } from '../traffic/RegionLanes.js';
import { pickAhead, planAlong } from './farPlan.js';
import { RouteLine } from './RouteLine.js';
import '../ui/autopilot.css';

/**
 * [自動駕駛] 在全螢幕地圖（M）點一個地方按「自動駕駛到這裡」，或導航中按 P：車子自己開到目的地。
 *
 * 開法就是路上 NPC 司機的程式（TrafficSystem）：沿著車道開、紅燈停、黃燈來不及停就過、和前車保持距離、
 * 路口讓車（左轉讓直行、支道讓幹道）、遇到過馬路的行人停下來、彎道前減速、卡住時倒車再試。
 * 只有「到了路口要轉去哪裡」改成照路線走（NPC 是隨機選的）：
 * 在車道網上找最快的路線（照單行道、不迴轉、只走 NPC 會開的路，不走穿過路口會撞到房子的轉彎、盡量不走被路邊停車擋住的路），導航的路線也換成這條，
 * 小地圖和全螢幕地圖上畫的就是車子要開的路。
 *
 * - 車子離車道有點遠（例如停在路邊）：先慢慢併進最近的車道，再交給 NPC 司機開。
 * - 快到的時候慢慢減速，停在目的地旁邊的車道上，然後換回玩家自己開。
 * - 玩家踩油門、煞車、轉方向盤或拉手煞車（鍵盤、觸控都算），或按 P、按「停止」，就馬上換回自己開。
 * - 被撞歪、偏離車道：先停下來，再接回車道繼續開；一直接不回去、或前面一直過不去，就換回玩家開。
 * - 前面有不會動的車擋路（撞壞沒人開的 NPC 車、路邊停的車、玩家丟下的車、卡在它們後面的 NPC 車）：NPC 司機只會停下來一直等，
 *   自動駕駛會換到旁邊的車道繞過去；擋在路口另一邊就轉進別條車道或改走別條路；都不行才換回玩家開。
 * - 路口裡有卡住不動、車身沒擋到自己路線的車：等一陣子就不等它了；和 NPC 車互相等（並排卡住）：倒車讓一下。
 * - 塞車：一直不動就試著改路；3 分鐘前進不到 30 公尺就換回玩家開；目的地附近塞住就當作到了。
 * - 公車、卡車：路線盡量不迴轉、不鑽巷子（車身長，轉不過去、轉彎時車尾會掃到路燈和旁邊的車）。
 * - 打工的目的地（計程車接送客、公車站）：停好等下一站，打工換了目的地就自己開過去（打工自己判斷有沒有到）。
 * - 選單開著（例如 J 打工選單）時照遊戲原本的規則煞停；按 F 下車時先停車。
 * - 超跑沒發動會先幫忙發動，並換成自動換檔（自動駕駛不會用撥片）。
 * - [北台灣] 信義區外面也可以（跨縣市、國道、隧道）：全程的主線用整個北台灣的路網算（RegionRouter），外面的車道只有附近的有載入，
 *   所以沿著主線一段一段排（farPlan.js）；開到哪裡、附近的街道載入了，就再往前排一段。前面的街道還沒載入好就先停下來等。
 * - 只有真實地圖有：棋盤城市的道路網是另一套。
 *
 * 不改 TrafficSystem 本身：用 Object.create(traffic) 做一個「分身」，它的道路網的 chooseNext 換成照路線選，
 * 其他（開車、跟車、紅綠燈、路口規則）都直接用 NPC 的程式。開車的時候玩家的車帶著 car.ai，
 * 路上的 NPC 和行人也會把它當成一般的 AI 車（路口讓車、行人過馬路的判斷都一樣）。
 */

const STRAIGHT = 0.42; // 轉向角小於這個（弧度）算直走（和 OsmRoadNetwork 一樣）
const UTURN = 2.4; // 大於這個算髮夾彎（和 OsmRoadNetwork 一樣）
const ADOPT_RANGE = 12; // 車子離車道多遠以內才接得上（公尺）
const ADOPT_AHEAD = 25; // 在大路口中間：路口另一邊、車頭前方的車道起點這麼遠以內也接得上（公尺）
const ADOPT_ALIGN = 0.45; // 車頭和車道方向夾角的餘弦至少這麼多（約 63 度以內）
const HANDOVER_OFFSET = 0.8; // 離車道中心這麼近、方向也對了，就交給 NPC 司機開
const HANDOVER_ALIGN = 0.94;
const MERGE_SPEED = 4; // 併進車道時開多快（公尺/秒）
const MERGE_TIMEOUT = 20; // 這麼久還併不進去就放棄（秒）
const WEDGE_TIME = 1.2; // 併車道時踩油門卻開不動（卡在路樹、燈桿、路緣）這麼久：方向盤打反邊倒車一下（三點迴轉）
const BACK_TIME = 1.4; // 倒車多久
const BACK_TRIES = 4; // 最多倒車幾次
const MERGE_DEADLOCK = 4; // 併車道時和旁邊的 NPC 車互相等這麼久（秒；它在等我、我也在等它）：先倒車讓一下
const MUTUAL_WAIT = 3; // 開車時和前面、旁邊的 NPC 車互相等這麼久（秒；例如並排停著的機車）：倒車讓一下
const MUTUAL_BACK = 1.2; // 倒車多久（秒）
const START_TIMEOUT = 8; // 等超跑發動最多幾秒
const GOAL_SLACK = 30; // 終點車道：離目的地不比最近的車道遠超過這麼多（公尺）
const GOAL_MAX = 250; // 離目的地更遠的車道不當終點
const SIDE_COST = 2; // 終點車道離目的地每遠 1 公尺多算幾秒（優先停在目的地旁邊、目的地那一側）
const TURN_COST = { straight: 0, right: 3, left: 7, sharp: 45 }; // 路口轉彎多算幾秒
const BIG_SHARP_COST = 900; // 公車、卡車在路口迴轉（例如有分隔島的大路）：車身太長轉不過去，沒有別條路才這樣走
const SIGNAL_COST = 5; // 有紅綠燈的路口多算幾秒（平均要等一下紅燈）
const NONCORE_FACTOR = 1.6; // 不在主要路網的車道（死巷、只進不出）：時間乘上這個
const NONCORE_COST = 15;
const MINOR_FACTOR = 1.3; // 巷弄（等級 2 以下）：常有機車、行人、路邊停車，開不快；時間乘上這個（優先走大馬路）
const JUNCTION_COST = 2; // 每過一個路口多算幾秒（減速、讓車）
const BLOCKED_COST = 600; // 整個方向都被路邊停車擋住（停的車就在車道上，NPC 司機過不去，只會排在後面）：沒有別條路才走
const NARROW_COST = 40; // 公車、卡車開進窄巷
const BIG_MINOR_COST = 120; // 公車、卡車開進巷子（車身長，轉彎時車尾會掃到路燈、路邊的車）：盡量走大路
const STOP_DECEL = 2.2; // 快到目的地時減速的力道（公尺/秒²）
const ARRIVE_GAP = 1.6; // 停在離終點幾公尺內就算到了
const STUCK_LIMIT = 25; // 卡住多久（等紅燈、排隊不算）就換回玩家開（秒）
const SCRAPE_LIMIT = 3; // NPC 司機倒車重試三次還是轉不過去（卡在路樹、燈桿、路緣）：再卡這麼久就自己倒車接回車道
const SCRAPE_TRIES = 2; // 一分鐘內最多這樣接回幾次，再卡住就換回玩家開
const LOST_LIMIT = 5; // NPC 司機放棄（被撞歪、偏離車道）後，多久接不回車道就換回玩家開（秒）
const LOST_RETRY = 0.25; // 接回車道時，每隔幾秒找一次
const LOSE_WINDOW = 4; // 接上車道後這麼快（秒）又放棄，算是一直接不回去
const LOSE_LIMIT = 8; // 連續這樣幾次就換回玩家開
const GOAL_MOVE = 10; // 導航的目的地移動超過這麼多（公尺）才重新找路
const JOB_SLACK = 4; // 打工的目的地在路邊（接客、公車站）：只停在目的地那一側的車道
const BLOCK_SEE = 60; // 前面這麼近以內有不會動的車擋路才處理（公尺；NPC 司機開到路口前就會看到路口另一邊）
const BLOCK_DELAY = 0.4; // 擋住這麼久才處理（秒），之後每次再試多等一下
const BLOCK_RETRY = 1.5;
const BLOCK_TRIES = 3; // 同一台車最多試幾次繞過去
const BLOCK_GIVEUP = 6; // 繞不過去、停著等這麼久就換回玩家開（秒）
const MUTUAL_STILL = 6; // 互相等的車停著這麼久（秒）：當成停著的車處理
const BLOCK_MUTUAL_GAP = 10; // 互相等的車、沒人開的車離我這麼近以內（公尺）：停在路口裡也從旁邊繞過去
const BLOCK_NEAR_GOAL = 12; // 擋路的車就在目的地前面：停在這裡就算到了
const NEAR_STOP = 30; // 被擋住或塞住時，離要停的地方（沿著路）這麼近也算到了（公尺）
const JOB_NEAR = 5; // 打工的上下車點要停得準（計程車、公車站）：離這麼近才算
const JAM_ARRIVE = 6; // 目的地就在前面、塞住這麼久（秒）：停在這裡就算到了
const WALK_HINT = 1.2; // 外送、快遞到了門口：停這麼久（秒）打工還沒在車上取貨／交貨，就提醒玩家下車走過去
const BOX_PATIENCE = 6; // 在停止線讓路口裡的車這麼久（秒）：看看是不是在等卡在路口裡不會動的車
const BOX_STILL = 8; // 路口裡的車停著不動這麼久（秒）：當成卡住了，車身沒擋到自己的路線就不等它
const BLOCK_JAMMED = 3; // 前面的 NPC 車想開卻開不動這麼久（秒；卡在路樹、燈桿、路緣）：也算不會動的車
const BLOCK_CHAIN = 10; // 往前追幾台車：排在不會動的車後面的一整排車（例如巷子裡停著的車後面卡了 5 台 NPC）也算不會動
const BLOCK_STILL = 10; // 前面的 NPC 車停著不動這麼久（秒；不是在等紅燈，例如在路口一直讓車）：試著換車道繞過去（不放棄，可能只是塞車）
const JAM_PROGRESS = 6; // 塞車時往前開了這麼多（公尺）就重新算停了多久
const SLOW_DISTANCE = 30; // 要往前開這麼遠（公尺）才算有在前進
const SLOW_GIVEUP = 60; // 這麼久（秒，等紅燈、讓車也算）都沒前進這麼遠：塞死了（車陣偶爾挪一點也一樣），改走別條路或倒車重新找路
const AVOID_TIME = 120; // 被擋住的路，這段時間內找路時先不走（秒）
const AVOID_COST = 400;
const JAM_REROUTE = 12; // 停著不動（不是在等紅燈、不是在路口讓車）這麼久：試試看改走別條路（秒），之後每次多等一倍
const JAM_DETOUR_MAX = 60; // 塞車時改走的路最多比原本的路多花這麼久（秒），不然繼續等
const JAM_GIVEUP = 40; // 塞住這麼久就換回玩家開
// 過不去的時候不交還給玩家，自己想辦法（只有玩家自己踩油門、煞車、轉方向才結束）
const RESCUE_BACK = 1.2; // 倒車多久（秒），每多救一次多倒一點
const RESCUE_BACK_MAX = 3.6;
const RESCUE_RESET = 90; // 這麼久（秒）沒再出事，就從頭算「救了幾次」
const RESCUE_BOX = 75; // 在很大的路口中間：路口另一邊、車頭前方的車道這麼遠以內也接（公尺）
const RESCUE_FAR = 45; // 附近找不到車道時，往外找到這麼遠（公尺）
// 同一個地方救了很多次還是出不來（例如大路口塞車時被擠上人行道，卡在路樹後面、旁邊的車道又一直有車）：拖回附近空著的車道上
const TOW_AFTER = 5; // 在同一個地方救了幾次
const TOW_NEAR = 45; // 離第一次救的地方多近算同一個地方（公尺）
const TOW_FAR = 90; // 拖到多遠以內的車道（公尺）
const TOW_ROOM = 9; // 那裡前後要空出多少（公尺，再加上車長的一半）
const BOLD_AFTER = 3; // 救了這麼多次還過不去：大膽一點（路口裡停著不動、不在自己路線上的車就不等，路口讓車等太久就慢慢開過去）
const BOLD_TIME = 45; // 大膽多久（秒）
const YIELD_STUCK = 15; // 在路口讓車讓了這麼久（秒）還在讓：大膽一點
const DEAD_STILL = 25; // 前面的 NPC 車停著不動這麼久（秒，不是在等紅燈）：當成停著的車（卡死了）
const BYPASS_SPEED = 3; // 繞過停著的車時開多快（公尺/秒）
const BYPASS_MARGIN = 0.7; // 繞過去時和停著的車保持多遠（公尺）
const BYPASS_TIMEOUT = 25; // 繞這麼久還沒繞過去就重新找路（秒）
const BYPASS_LOOK = 70; // 對向來車：這麼近以內、會開到繞行路線上的就先等（公尺）
// [北台灣] 信義區外面
const EXTEND_LEFT = 350; // 排好的路剩不到這麼多（公尺）就再往前排
const EXTEND_EVERY = 0.7; // 最快幾秒排一次
const OFF_LINE = 45; // 離主線這麼遠（公尺）：從現在的地方重新算主線
const LINE_TRIES = 5; // 主線走不通：最多換幾條
const LINE_UTURN = 600; // 主線一開始就要迴轉：多算幾秒（NPC 司機不會在路中間迴轉，繞一圈比較好）
const ROAD_WAIT = 5; // 開到底、前面的街道也載入了，還是沒有路可以接：等這麼久（秒）就換條路
const HANDS_OFF_TIME = 0.9; // 開始自動駕駛後，手花幾秒從方向盤移到腿上
const HANDS_ON_TIME = 0.3; // 換回自己開時，手花幾秒握回方向盤
/** 玩家自己操作：按住這些鍵（觸控的搖桿、踏板也是這些鍵）就換回自己開 */
const MANUAL_KEYS = ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'];

export class Autopilot {
  constructor(game) {
    this.game = game;
    this.available = Boolean(game.roads?.buildPath && game.traffic); // 真實地圖才有
    this.state = 'off'; // off｜start 等超跑發動｜merge 併進車道｜drive NPC 司機在開
    this.car = null; // 正在自動駕駛的車
    this.goal = null; // { x, z, name } 目的地
    this.route = null; // 路線：一組組車道（同一段路、同一個方向的幾條車道），第 0 組是出發的那一組
    this._step = 0; // 現在開在路線的第幾組
    this._lane = null; // 併進車道時，要併進哪一條
    this._timer = 0;
    this._lostTime = 0;
    this._retry = 0;
    this._cranked = false;
    this._cruise = 12;
    this._stop = null; // { pathS, x, z } 終點：NPC 司機的路徑上要停在哪裡
    this._stopLane = undefined; // 算終點時的車道（換了車道就重算）
    this._stopNext = undefined;
    this._reroute = false; // 路線改了：等一下也更新導航畫的路線
    this._ends = null; // 目的地附近可以停的車道組
    this._graph = null; // 車道組的路網（第一次用到時建立）
    this._pilot = null; // 照路線選路口的 NPC 司機（TrafficSystem 的分身）
    this._planner = (x, z) => this._navPath(x, z); // 給導航用（Navigation.planner）
    this._clock = 0; // 自動駕駛開了多久（秒；避開被擋住的路用）
    this._job = false; // 目的地是打工的（停好等下一站）
    this._navDone = false; // 導航已經說過「已抵達」了
    this._blockTime = 0; // 被不會動的車擋住多久了
    this._blocker = null; // 擋路的是哪一台車
    this._tries = 0; // 試過幾次繞過它
    this._avoid = new Map(); // 被擋住的路（車道組 → 到什麼時候以前先不走）
    // [北台灣] 信義區外面
    this._line = null; // 全程的主線（RouteLine）；在信義區裡面開就是 null
    this._at = 0; // 車子在主線的第幾公尺
    this._reach = 0; // 已經排到主線的第幾公尺
    this._partial = false; // 只排好一段（前面還沒載入）
    this._cut = false; // 還可以再往前排
    this._planVersion = -1; // 排的時候，外面的車道是第幾版（載入、拆掉都會變）
    this._extendTimer = 0;
    this._roadWait = 0; // 開到排好的路的盡頭，等了多久
    this._badEdges = new Map(); // 走不通的路段（主線避開）→ 到什麼時候以前
    this._forceLane = null; // 下一個路口一定要轉進這條車道（另一條被擋住了）
    this._still = 0; // 停著不動多久了（等紅燈不算）
    this._wedged = 0; // 併車道時踩油門卻開不動多久了
    this._backing = 0; // 還要倒車多久
    this._backSteer = 0;
    this._backs = 0; // 這次併車道倒車過幾次
    this._scrapes = 0; // NPC 司機轉不過去、自己接回車道的次數
    this._scrapeClock = -Infinity;
    this._loses = 0; // 連續接不回車道幾次
    this._mutual = 0; // 和 NPC 車互相等多久了
    this._mutualBacks = 0; // 為了讓 NPC 車倒車過幾次
    this._loseClock = -Infinity;
    this._jams = 0; // 塞車時試過幾次改走別條路
    this._jamAt = null; // 從哪裡開始停著不動（往前挪一段就重新算）
    this._slowAt = null; // 上次「有在前進」的地方和時間
    this._badge = null;
    this._badgeText = '';
    this._rescues = 0; // 最近救了幾次（倒車重新找路）
    this._rescueClock = -Infinity;
    this._stuckAt = null; // 一直在救的地方 { x, z, n }
    this._boldUntil = -Infinity; // 這個時間以前大膽一點
    this._heldKeys = new Set(); // 開始自動駕駛時已經按著的鍵：放開之前不算接手（例如從地圖回來時按鍵卡住）
    this.stats = { rescues: 0, bypasses: 0, detours: 0, why: {} }; // 測試用：這次自動駕駛自己解決了幾次
    if (this.available) {
      // 開車提示列、說明裡的「P 自動駕駛」
      for (const id of ['hint-autopilot-drive', 'controls-autopilot', 'touch-autopilot']) {
        const el = document.getElementById(id);
        if (el) el.hidden = false;
      }
    }
  }

  get active() {
    return this.state !== 'off';
  }

  /**
   * 每格（Game._updateCockpit）：自動駕駛中雙手慢慢離開方向盤、放到腿上；結束時（玩家接手）很快握回去。
   * 回傳 0（握著）～1（放在腿上），駕駛座視角的手（Cockpit）和第三人稱的姿勢（Boarding）都用這個。機車不放手（放開把手騎不合理）
   */
  tickHands(dt) {
    const game = this.game;
    const car = game.mode === 'driving' ? game.vehicle : null;
    const want = this.active && car === this.car && car.spec.kind !== 'scooter' && !game.passenger;
    const rate = want ? 1 / HANDS_OFF_TIME : 1 / HANDS_ON_TIME;
    this._hands = clamp((this._hands ?? 0) + (want ? 1 : -1) * rate * dt, 0, 1);
    const t = this._hands;
    this.handsOff = t * t * (3 - 2 * t);
    return this.handsOff;
  }

  /** P 鍵：開始或結束 */
  toggle() {
    if (this.active) this.stop('自動駕駛結束，換你開');
    else this.start();
  }

  /** 開始自動駕駛（開去導航的目的地）；不能開始時顯示原因，回傳 false */
  start() {
    const game = this.game;
    const hud = game.hud;
    if (this.active) return true;
    if (!this.available) {
      hud.showToast('自動駕駛只有真實地圖才有', 2400);
      return false;
    }
    const car = game.mode === 'driving' && !game.interiors?.active ? game.vehicle : null;
    if (!car) {
      hud.showToast('上車後才能自動駕駛', 2000);
      return false;
    }
    if (game.passenger && car.ai) {
      hud.showToast('這台車是 NPC 司機在開，不能自動駕駛（坐駕駛座才能自己決定去哪）', 2800); // [座位]
      return false;
    }
    const target = game.navigation?.target;
    if (!target) {
      hud.showToast('先按 M 打開地圖，選一個地方再自動駕駛', 2600);
      return false;
    }
    // 附近的車道接不上（停在路邊、車頭歪、在停車場）：往外找遠一點的車道慢慢開過去
    const pick = this._findLane(car) ?? this._findLane(car, RESCUE_FAR) ?? this._findLane(car, RESCUE_BOX); // 在很大的路口中間也接得上
    if (!pick) {
      hud.showToast('自動駕駛：附近找不到可以接上的車道，先把車開到馬路上（車頭朝行車方向）', 3400);
      return false;
    }
    const kind = car.spec.kind;
    this._cruise = game.config.traffic.cruiseSpeed * (kind === 'scooter' ? 1.05 : kind === 'bus' ? 0.8 : kind === 'truck' ? 0.9 : 1);
    this.car = car;
    this.goal = { x: target.x, z: target.z, name: target.name };
    this._job = Boolean(target.job);
    this._ends = null;
    this._line = null;
    this._badEdges.clear();
    if (this._needsWide(pick.lane) && !game.navigation.wide?.ready) {
      this.car = null;
      this.goal = null;
      game.navigation.wide?.load();
      hud.showToast('正在載入北台灣的道路，等一下再按一次', 2600); // [北台灣]
      return false;
    }
    if (!this._planFrom(pick.lane, pick.s)) {
      this.car = null;
      this.goal = null;
      hud.showToast('自動駕駛：找不到開得到那裡的路線', 2600);
      return false;
    }
    this._pilot ??= this._makePilot();
    this._lane = pick.lane;
    this._timer = 0;
    this._resetMerge();
    this._scrapes = 0;
    this._lostTime = 0;
    this._cranked = false;
    this._reroute = false;
    this._navDone = false;
    this._clearBlock();
    this._rescues = 0;
    this._rescueClock = -Infinity;
    this._stuckAt = null;
    this._boldUntil = -Infinity;
    this._note = '';
    this.stats = { rescues: 0, bypasses: 0, detours: 0, why: {} };
    // 現在已經按著的鍵（例如從地圖回來時沒收到放開的訊號）：放開以前不算接手
    this._heldKeys = new Set(MANUAL_KEYS.filter((code) => game.input.isDown(code)));
    car.ai = null;
    this.state = this._prepareEngine(car) ? 'merge' : 'start';
    const nav = game.navigation;
    nav.planner = this._planner;
    nav.reroute?.(); // 導航改畫自動駕駛的路線
    hud.showToast(`自動駕駛：前往${this.goal.name}（踩油門、煞車或轉方向就換回自己開）`, 3400);
    game.audio?.chime('toggle');
    this._showBadge(true);
    return true;
  }

  /** 結束自動駕駛，換回玩家自己開；message 有值就顯示 */
  stop(message = null, { hold = false } = {}) {
    if (this.state === 'off') return;
    const game = this.game;
    const car = this.car;
    this.state = 'off';
    if (car) {
      car.ai = null; // NPC 司機下車：路口的佔用、讓車都會自動解除
      car.lost = false;
      if (game.vehicle === car) car.driven = true;
      Object.assign(car.controls, { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: hold });
    }
    this.car = null;
    this.route = null;
    this._line = null;
    this._partial = false;
    this._lane = null;
    this._stop = null;
    this._stopLane = undefined;
    this._clearBlock();
    const nav = game.navigation;
    if (nav?.planner === this._planner) {
      nav.planner = null;
      nav.reroute?.(); // 還在導航的話，換回一般的導航路線
    }
    this._showBadge(false);
    if (message) game.hud.showToast(message, 2600);
  }

  /** 開車時每格畫面呼叫（Game._updateDriving：鍵盤設定油門方向盤之後、車輛物理之前） */
  update(dt) {
    if (this.state === 'off') return;
    const game = this.game;
    if (game.vehicle !== this.car || game.mode !== 'driving' || game.interiors?.active) {
      this.stop();
      return;
    }
    if (game._wasted) {
      this.stop('自動駕駛結束');
      return;
    }
    // 選單開著（例如 J 打工選單）或拿著手機：照 _updateDriving 的規則煞停，自動駕駛先暫停（方向鍵是在選選項，不算接手）
    if (game.menu?.isOpen || game.phone?.isOpen) return;
    // 按了 F 要下車：先停車（_updateDriving 會自動煞車，停下來就下車）
    if (game._exitPending) {
      this.stop('自動駕駛結束：停車準備下車', { hold: true });
      return;
    }
    // 玩家自己踩油門、煞車、轉方向：換回自己開
    if (this._manual()) {
      this.stop('你接手了：自動駕駛結束');
      return;
    }
    this._clock += dt;
    this._dt = dt;
    if (!this._syncGoal()) return;
    if (this.state === 'start') this._waitEngine(dt);
    else if (this.state === 'merge') this._merge(dt);
    else if (this.state === 'wait') this._waiting(dt);
    else if (this.state === 'rescue') this._rescueStep(dt);
    else if (this.state === 'bypass') this._bypassStep(dt);
    else this._drive(dt);
    if (this._reroute && this.state !== 'off') {
      this._reroute = false;
      game.navigation.reroute?.();
    }
    this._updateBadge();
  }

  // ---------- 開車 ----------

  _manual() {
    if (this.game.passenger) return false; // [座位] 坐副駕駛座、後座：按方向鍵不算接手
    const input = this.game.input;
    const held = this._heldKeys;
    if (held.size) for (const code of held) if (!input.isDown(code)) held.delete(code); // 放開了：之後再按就算接手
    return MANUAL_KEYS.some((code) => input.isDown(code) && !held.has(code));
  }

  /** NPC 司機的分身：開車的程式都和路上的 NPC 一樣，只有路口怎麼轉改成照路線 */
  _makePilot() {
    const traffic = this.game.traffic;
    const network = Object.create(traffic.network);
    network.chooseNext = (lane, rand, avoidRight, big, slow) => this._choose(lane, rand, avoidRight, big, slow);
    const pilot = Object.create(traffic);
    pilot.network = network;
    // NPC 司機放棄時會把車變成「沒人開」：玩家還坐在車上，車子要保持可以開
    pilot.release = (car, lost = false) => {
      traffic.release(car, lost);
      if (car === this.car && this.game.vehicle === car) car.driven = true;
    };
    // 路口裡有卡住不動的車（卡在路樹上、互相擋住），NPC 司機會在停止線一直等（整個路口塞死）：
    // 等一陣子之後，車身沒擋到自己路線的就不等它，小心開過去（前面真的有車或有人，NPC 司機還是會停）
    const mustWait = traffic._mustWait;
    pilot._mustWait = (car, ai) => {
      const node = ai.node;
      const box = node.box;
      // 大膽的時候（一直過不去、救了好幾次）：等 2 秒就不等停著不動、車身沒擋到路線的車
      const bold = this._clock < this._boldUntil;
      if (!box || ai.yieldTime < (bold ? 2 : BOX_PATIENCE)) return mustWait.call(pilot, car, ai);
      const still = bold ? 1.5 : BOX_STILL;
      const ignore = box.filter((other) => other !== car && other.speed < 0.3 && (other.ai?.still ?? 0) > still && !this._onPath(other, ai.connPts, car));
      if (!ignore.length) return mustWait.call(pilot, car, ai);
      node.box = box.filter((other) => !ignore.includes(other));
      try {
        return mustWait.call(pilot, car, ai);
      } finally {
        node.box = box;
      }
    };
    return pilot;
  }

  /** 這台車的車身有沒有擋在路線（[x0, z0, x1, z1, …]）上 */
  _onPath(other, pts, car) {
    const margin = car.halfWidth + 0.6;
    for (let i = 0; i < pts.length; i += 2) if (distanceToObb(other, pts[i], pts[i + 1]) < margin) return true;
    return false;
  }

  /** 到了路口要轉去哪一條車道：照路線走；不在路線上（被撞到別條車道）就從這裡重新找路 */
  _choose(lane, rand, avoidRight, big, slow = false) {
    const base = this.game.roads;
    if (this.state === 'off' || !this.route) return base.chooseNext(lane, rand, avoidRight, big, slow);
    let i = this.route.indexOf(lane.siblings, this._step);
    if (i < 0 || (this._partial && i === this.route.length - 1)) {
      // [北台灣] 只排好一段的話，開到最後一條車道以前再往前排
      if (this._planFrom(lane, 0)) {
        i = 0;
        this._reroute = true;
      } else if (i < 0) return this._line ? { turn: 'stop', lane } : base.chooseNext(lane, rand, avoidRight, big, slow);
    }
    this._step = i;
    const route = this.route;
    if (i === route.length - 1) return { turn: 'stop', lane }; // 最後一段：開到目的地旁邊停下來
    const next = route[i + 1];
    // 從這條車道轉過去都會撞到房子（只有隔壁的車道轉得過去）：這個路口照 NPC 的選法走，下一段再重新找路
    if (lane.walled && next.every((exit) => lane.walled.has(exit.index))) return base.chooseNext(lane, rand, avoidRight, big, slow);
    const turn = turnOf(lane, next[0]);
    const force = this._forceLane;
    this._forceLane = null;
    if (force && force.siblings === next && !lane.walled?.has(force.index)) return { turn, lane: force }; // 原本要轉進的車道被擋住了
    const after = i + 2 < route.length ? turnOf(next[0], route[i + 2][0]) : null;
    if (this._line && turn === 'straight' && (after === null || after === 'straight')) return { turn, lane: pickAhead(lane, route, i) }; // [北台灣] 交流道、匝道前先換車道
    return { turn, lane: pickLane(lane, next, turn, after) };
  }

  /** 超跑：沒發動就先發動、換成自動換檔；回傳現在能不能開 */
  _prepareEngine(car) {
    const game = this.game;
    const dtr = car.drivetrain;
    if (!dtr) return true;
    if (dtr.manual) dtr.manual = false; // 自動駕駛不會用撥片換檔
    if (game.p1Car?.car === car) {
      if (!dtr.ready && !this._cranked && !(game.p1Car.startTimer >= 0)) {
        this._cranked = true;
        game.p1Car._power?.(true);
      }
      return Boolean(dtr.ready);
    }
    if (game.playerCar?.car === car) {
      if ((dtr.state === 'off' || dtr.state === 'stopping') && !game.playerCar.pending && !this._cranked) {
        this._cranked = true;
        game.playerCar._press?.('start');
      }
      return Boolean(dtr.running);
    }
    return true;
  }

  /** 停著不動（放開油門、自動煞車） */
  _hold() {
    Object.assign(this.car.controls, { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: true });
  }

  /** 停著等打工的下一站；外送、快遞到了門口，打工沒有在車上取貨／交貨：提醒玩家下車走過去 */
  _waiting(dt) {
    this._hold();
    this._waitTime += dt;
    if (this._walkHint || this._waitTime < WALK_HINT) return;
    const walk = this._walkGoal();
    if (!walk) return;
    this._walkHint = true;
    const touch = this._touch();
    const exit = touch ? '下車' : '下車（F）';
    const name = this.goal?.name ?? '目的地';
    const text =
      walk === 'shop'
        ? `到了${name}：${exit}走到店門口取貨，回到車上再按 ${touch ? '「自動」' : 'P'} 繼續自動駕駛`
        : `到了${name}：${exit}把東西拿到門口`;
    this.game.hud.showToast(text, 4000);
  }

  /** 導航的目的地是外送、快遞的門口（開汽車要下車走過去）：'shop' 取貨、'stop' 送貨，都不是就回傳 null */
  _walkGoal() {
    const key = this.game.navigation.target?.key ?? '';
    return key === 'job:shop' ? 'shop' : key.startsWith('job:stop:') ? 'stop' : null;
  }

  /** 停著等的時候，導航提示那一行寫什麼 */
  _waitText(hint) {
    const walk = this._walkGoal();
    if (walk === 'shop') return '自動駕駛：到了・下車走到店門口取貨';
    if (walk === 'stop') return '自動駕駛：到了・下車把東西拿到門口';
    return `自動駕駛：等下一站…・${hint}`;
  }

  _touch() {
    return Boolean(document.getElementById('app')?.classList.contains('is-touch'));
  }

  _waitEngine(dt) {
    this._hold();
    const car = this.car;
    this._timer += dt;
    if (this._prepareEngine(car)) {
      this.state = 'merge';
      this._timer = 0;
    } else if (this._timer > START_TIMEOUT) {
      // 引擎沒有發動：再按一次發動
      this._timer = 0;
      this._cranked = false;
      this._say('引擎沒有發動，再試一次', 3);
    }
  }

  /** 併進車道：往車道前方的一點開過去；夠近、方向也對了就交給 NPC 司機 */
  _merge(dt) {
    const car = this.car;
    const lane = this._lane;
    const p = car.position;
    const hit = projectLine(lane.line, p.x, p.z);
    const align = car.fx * hit.tx + car.fz * hit.tz;
    if (hit.d < HANDOVER_OFFSET && align > HANDOVER_ALIGN && hit.s > 0.3) {
      this._handover(lane, hit);
      return;
    }
    if (lane.length - hit.s < 5) {
      // 車道快到盡頭（前面是路口）還沒完全併好：差不多了就交給 NPC 司機，不然重新找一條
      if (hit.d < 2.5 && align > 0.8) this._handover(lane, hit);
      else this._lose();
      return;
    }
    this._timer += dt;
    if (this._timer > MERGE_TIMEOUT) {
      this._rescue('併不進車道');
      return;
    }
    if (this._backing > 0) {
      this._back(dt);
      return;
    }
    // 往車道前方的一點開過去（離得越遠瞄得越前面，併得比較平順）；純追蹤：前輪轉角 = atan(2L·sinα / 距離)
    const look = clamp(4 + hit.d * 2.2, 5, 16);
    const aim = lane.line.at(Math.min(lane.length, Math.max(0, hit.s) + look));
    const dx = aim.x - p.x;
    const dz = aim.z - p.z;
    const distance = Math.hypot(dx, dz) || 1;
    const alpha = Math.atan2(car.fx * dz - car.fz * dx, car.fx * dx + car.fz * dz); // 目標在右邊為正
    const v = car.forwardSpeed;
    const cfg = this.game.config.vehicle;
    const spec = car.spec;
    const limit = (spec.maxSteer ?? cfg.maxSteer) / (1 + Math.abs(v) / (spec.steerFalloff ?? cfg.steerFalloff));
    const wheel = Math.atan2(2 * (spec.wheelbase ?? 2.6) * Math.sin(alpha), distance);
    car.controls.steer = clamp(-wheel / limit, -1, 1); // 方向盤往左為正
    let target = align > 0.85 ? Math.max(MERGE_SPEED, Math.min(v, 9)) : MERGE_SPEED * clamp(1.2 - Math.abs(alpha), 0.4, 1);
    let blocked = this._pilot._carNear(car, 0.3, 3 + Math.max(0, v) * 1.2);
    // [路寬] 前面是停在停車格裡的車：方向盤打多一點繞出去；真的過不去就先直直倒車一點
    const parked = this._parkedAhead(car);
    if (parked.length && align > 0.3) {
      const steer = this._pullOut(car, parked, lane, look, limit);
      if (steer !== null) {
        car.controls.steer = steer;
        target = Math.min(target, 2.5);
        if (blocked) blocked = this._movingAhead(car, 3 + Math.max(0, v) * 1.2);
      } else if (Math.abs(v) < 0.5 && this._backs < BACK_TRIES) {
        this._backs++;
        this._backing = BACK_TIME;
        this._backSteer = 0;
        return;
      }
    }
    if (blocked || this._personAhead(car, 4 + Math.max(0, v))) target = 0;
    this._pilot._applySpeed(car, v, target, 0.4);
    // 前面的 NPC 車也在等我（例如斜斜地停在旁邊車道的卡車）：互相等會卡死，先倒車讓一下
    this._mergeWait = blocked && Math.abs(v) < 0.3 ? this._mergeWait + dt : 0;
    if (this._mergeWait > MERGE_DEADLOCK && this._backs < BACK_TRIES && this._waitingForMe()) {
      this._mergeWait = 0;
      this._backs++;
      this._backing = BACK_TIME;
      this._backSteer = 0;
      return;
    }
    // 踩油門卻開不動：卡在路樹、燈桿或路緣，方向盤打反邊倒車一下再往前（三點迴轉）
    this._wedged = car.controls.throttle > 0.2 && Math.abs(v) < 0.3 ? this._wedged + dt : 0;
    if (this._wedged > WEDGE_TIME && this._backs < BACK_TRIES) {
      this._wedged = 0;
      this._backs++;
      this._backing = BACK_TIME;
      this._backSteer = -Math.sign(car.controls.steer || 1);
    }
  }

  /** [路寬] 車頭前方 12 公尺內停著、沒有人開的車 */
  _parkedAhead(car) {
    const p = car.position;
    return this.game.vehicles.cars.filter((other) => {
      if (other === car || other.pool === 'traffic' || other.speed > 0.3 || Math.abs(other.position.y - p.y) > 2.5) return false;
      const dx = other.position.x - p.x;
      const dz = other.position.z - p.z;
      const along = dx * car.fx + dz * car.fz;
      return along > 0 && along < 12 + car.halfLength && Math.abs(dx * car.rx + dz * car.rz) < 6;
    });
  }

  /** [路寬] 前面路上有會動的（NPC 在開的）車嗎：停車格裡的車不算 */
  _movingAhead(car, distance) {
    const p = car.position;
    return this.game.vehicles.cars.some((other) => {
      if (other === car || other.pool !== 'traffic' || Math.abs(other.position.y - p.y) > 2.5) return false;
      const dx = other.position.x - p.x;
      const dz = other.position.z - p.z;
      const along = dx * car.fx + dz * car.fz;
      return along > 0 && along < car.halfLength + distance + other.halfLength && Math.abs(dx * car.rx + dz * car.rz) < car.halfWidth + other.halfWidth + 0.3;
    });
  }

  /** [路寬] 從停車格開出來：瞄得越近、方向盤打得越多。找一個整段開過去都不會碰到停著的車的，回傳方向盤；都不行回傳 null */
  _pullOut(car, parked, lane, look, limit) {
    for (const reach of [look, 6, 5, 4, 3.2]) {
      if (reach > look) continue;
      const steer = this._mergePath(car, parked, lane, reach, limit);
      if (steer !== null) return steer;
    }
    return null;
  }

  /** [路寬] 模擬用這個瞄準距離併進車道的 12 公尺；車身會碰到停著的車就回傳 null，不會就回傳現在的方向盤 */
  _mergePath(car, parked, lane, reach, limit) {
    const base = car.spec.wheelbase ?? 2.6;
    const step = 0.6;
    let { x, z } = car.position;
    let { fx, fz } = car;
    let first = null;
    for (let d = 0; d < 12; d += step) {
      const hit = projectLine(lane.line, x, z);
      const aim = lane.line.at(Math.min(lane.length, Math.max(0, hit.s) + reach));
      const dx = aim.x - x;
      const dz = aim.z - z;
      const angle = Math.atan2(fx * dz - fz * dx, fx * dx + fz * dz); // 目標在右邊為正
      const wheel = clamp(Math.atan2(2 * base * Math.sin(angle), Math.hypot(dx, dz) || 1), -limit, limit);
      first ??= -wheel / limit;
      const turn = (Math.tan(wheel) / base) * step; // 往右為正
      // 繞著後輪轉：車子中心先往前走，再跟著車頭轉
      const bx = x - (fx * base) / 2 + fx * step;
      const bz = z - (fz * base) / 2 + fz * step;
      const c = Math.cos(turn);
      const n = Math.sin(turn);
      [fx, fz] = [fx * c - fz * n, fz * c + fx * n];
      x = bx + (fx * base) / 2;
      z = bz + (fz * base) / 2;
      for (const along of [0, car.halfLength * 0.5, car.halfLength]) {
        for (const across of [-car.halfWidth, 0, car.halfWidth]) {
          const px = x + fx * along - fz * across;
          const pz = z + fz * along + fx * across;
          if (parked.some((other) => distanceToObb(other, px, pz) < 0.2)) return null;
        }
      }
    }
    return first;
  }

  /**
   * 和前面（或並排、車身疊到一點）的 NPC 車互相等：它在等我讓開、我也在等它（例如鑽到車旁邊停著的機車），
   * 兩邊都不會動。NPC 司機倒車一下（後面有車就不倒），讓對方先走。有處理回傳 true
   */
  _checkMutual(ai, dt, ob) {
    const car = this.car;
    const other = ob.car;
    if (Math.abs(car.forwardSpeed) > 2) this._mutualBacks = 0;
    const stuck = other && ob.gap < 2 && other.ai?.blockedBy === car && other.speed < 0.3 && Math.abs(car.forwardSpeed) < 0.3;
    this._mutual = stuck ? this._mutual + dt : 0;
    if (this._mutual < MUTUAL_WAIT || ai.unstick > 0 || this._mutualBacks >= BACK_TRIES) return false;
    this._mutual = 0;
    this._mutualBacks++;
    ai.unstick = MUTUAL_BACK; // NPC 司機的倒車（確認後面沒車才倒）
    return true;
  }

  /** 附近有停住的 NPC 車在等我讓開嗎 */
  _waitingForMe() {
    const car = this.car;
    const p = car.position;
    return this.game.vehicles.cars.some((other) => other !== car && other.ai?.blockedBy === car && other.speed < 0.3 && Math.hypot(other.position.x - p.x, other.position.z - p.z) < 12);
  }

  /** 倒車一下（方向盤打反邊，車頭會轉向要去的車道）；後面有車或有人就停 */
  _back(dt) {
    const car = this.car;
    const c = car.controls;
    this._backing -= dt;
    c.throttle = 0;
    c.handbrake = false;
    c.steer = this._backSteer;
    if (!this._pilot._clearBehind(car, 2.5, this.game._trafficContext)) {
      this._backing = 0; // 後面有車或有人：不倒了
      this._askBack(car);
      c.brake = 0;
      c.autoBrake = true;
      return;
    }
    c.autoBrake = false;
    c.brake = car.forwardSpeed > -1.5 ? 0.6 : 0; // 停下後繼續踩煞車 = 倒車
    if (this._backing <= 0) {
      c.brake = 0;
      c.autoBrake = true;
    }
  }

  /** 後面停著的 NPC 車太近，倒不了車：請它也往後退一點（它後面也有車，就請更後面的先退） */
  _askBack(car, depth = 0) {
    const p = car.position;
    for (const other of this.game.vehicles.cars) {
      const oa = other.ai;
      if (other === car || oa?.mode !== 'grid' || oa.unstick > 0 || other.speed > 0.5 || Math.abs(other.position.y - p.y) > 2.5) continue;
      if (other.fx * car.fx + other.fz * car.fz < 0.5) continue; // 橫著的車幫不上忙
      const dx = other.position.x - p.x;
      const dz = other.position.z - p.z;
      const behind = -(dx * car.fx + dz * car.fz) - car.halfLength - other.halfLength;
      if (behind < -1 || behind > 4 || Math.abs(dx * car.rx + dz * car.rz) > car.halfWidth + other.halfWidth + 0.5) continue;
      if (this._pilot._clearBehind(other, 2.5, this.game._trafficContext)) oa.unstick = MUTUAL_BACK;
      else if (depth < 6) this._askBack(other, depth + 1);
    }
  }

  /** 交給 NPC 司機：從車子在車道上的位置開始排路徑 */
  _handover(lane, hit) {
    const car = this.car;
    const pilot = this._pilot;
    const ai = pilot._initDriver(car);
    ai.mode = 'grid';
    ai.loop = null;
    ai.cruise = this._cruise;
    ai.pause = 0;
    ai.stuck = 0;
    ai.blocked = 0;
    car.lost = false;
    car.driven = true;
    this._step = 0;
    this._stopLane = undefined;
    // 起點用車子在車道上的投影點（從車子的位置開始的話，第一段路線可能斜得很厲害，NPC 司機會以為車頭歪掉了）
    pilot._plan(ai, lane, hit.x, hit.z, Math.max(2, car.forwardSpeed));
    this.state = 'drive';
    this._lostTime = 0;
  }

  /** NPC 司機在開：快到目的地時慢慢減速停好；被撞歪了先停下來再接回車道 */
  _drive(dt) {
    const car = this.car;
    const pilot = this._pilot;
    const ai = car.ai;
    if (!ai) {
      this._recover(dt);
      return;
    }
    if (this._line && this._followLine(ai, dt)) return; // [北台灣] 往前排路、等前面的街道載入
    if (ai.lane !== this._stopLane || ai.next !== this._stopNext) this._findStop(ai);
    let limit = Infinity;
    const stop = this._stop;
    if (stop) {
      const remain = stop.pathS - ai.s;
      if (remain < ARRIVE_GAP && Math.abs(car.forwardSpeed) < 0.6) {
        this._arrive();
        return;
      }
      limit = Math.sqrt(2 * STOP_DECEL * Math.max(0, remain - 0.4));
    }
    // NPC 司機的目標速度 = cruise × 這條路的速度倍率 × 天氣（下雨開慢一點）
    ai.cruise = Math.min(this._cruise, limit / Math.max(0.05, ai.speedScale * pilot.speedFactor));
    pilot._drive(car, ai, dt, this.game._trafficContext);
    if (!car.ai) {
      this._lose(); // 被撞歪或偏離車道：NPC 司機放棄了
      return;
    }
    const ob = this._pilot._probe(car, ai, Math.max(0, car.forwardSpeed), this.game._trafficContext);
    if (this._checkMutual(ai, dt, ob)) return;
    if (ai.unstick <= 0 && this._checkBlocked(ai, dt, ob)) return;
    if (this._checkJam(ai, dt)) return;
    if (ai.unsticks >= 3 && ai.stuck > SCRAPE_LIMIT) {
      // NPC 司機倒車重試三次還是轉不過去（卡在路樹、燈桿、路緣）：自己倒車、重新接回車道；一直這樣就換回玩家開
      if (this._clock - this._scrapeClock > 60) this._scrapes = 0;
      this._scrapeClock = this._clock;
      if (++this._scrapes > SCRAPE_TRIES) {
        this._scrapes = 0;
        this._rescue('轉不過去（卡到路邊的東西）');
      } else this._lose();
    } else if (ai.stuck > STUCK_LIMIT) this._rescue('前面好像過不去');
    else if (ai.yielding && ai.yieldTime > YIELD_STUCK && this._clock > this._boldUntil) {
      // 在路口讓車讓太久（路口裡的車卡住、車流一直不斷）：大膽一點
      this._boldUntil = this._clock + BOLD_TIME;
      this._say('路口等太久了，小心開過去', 4);
    }
  }

  // ---------- 過不去的時候：自己想辦法，不交還給玩家 ----------

  /**
   * 過不去（卡住、接不回車道、前面一直不動、被停著的車擋住…）：以前是換回玩家開，現在自己處理：
   * 這附近的路先不走（找路時多算時間），倒車一段（後面有車或有人就不倒），接回最近的車道、重新找路。
   * 一直救不起來就倒得多一點，並大膽一點（路口裡停著不動、不擋路線的車不等）。
   */
  _rescue(why) {
    const car = this.car;
    if (this._clock - this._rescueClock > RESCUE_RESET) {
      this._rescues = 0;
      this._stuckAt = null;
    }
    this._rescueClock = this._clock;
    this._rescues++;
    const stuck = this._stuckAt;
    if (stuck && Math.hypot(car.position.x - stuck.x, car.position.z - stuck.z) < TOW_NEAR) stuck.n++;
    else this._stuckAt = { x: car.position.x, z: car.position.z, n: 1 };
    this.stats.rescues++;
    this.stats.why[why] = (this.stats.why[why] ?? 0) + 1;
    const ai = car.ai;
    const groups = [ai?.next?.siblings, this._rescues > 1 ? (ai?.lane ?? this._lane)?.siblings : null];
    for (const group of groups) if (group) this._avoid.set(group, this._clock + AVOID_TIME);
    if (car.ai) car.ai = null;
    car.driven = true;
    car.lost = false;
    this.state = 'rescue';
    this._rescueTime = 0;
    this._lane = null;
    this._stop = null;
    this._stopLane = undefined;
    this._clearBlock();
    this._resetMerge();
    this._backing = Math.min(RESCUE_BACK * this._rescues, RESCUE_BACK_MAX);
    // 第二次以後倒車時方向盤打一點（換個角度再接回車道）
    this._backSteer = this._rescues % 2 === 0 ? (this._rescues % 4 === 0 ? -0.5 : 0.5) : 0;
    if (this._rescues >= BOLD_AFTER) this._boldUntil = this._clock + BOLD_TIME;
    if (this._stuckAt.n >= TOW_AFTER && this._tow()) return;
    this._say(`${why}：倒車、重新找路`, 5);
  }

  /** 同一個地方救了很多次還是出不來：把車拖到附近空著、又開得到目的地的車道上。成功回傳 true */
  _tow() {
    const { game, car } = this;
    const { roads, vehicles } = game;
    const p = car.position;
    const level = roads.region ? game.navigation.level() : 0;
    const spots = [];
    for (const lane of roads.region ? roads.lanesNear(p.x, p.z, TOW_FAR) : roads.lanes) {
      if (!lane.ai || lane.blocked || lane.deadEnd || lane.length < 20) continue;
      if (p.x < lane.minX - TOW_FAR || p.x > lane.maxX + TOW_FAR || p.z < lane.minZ - TOW_FAR || p.z > lane.maxZ + TOW_FAR) continue;
      const near = projectLine(lane.line, p.x, p.z).s;
      for (const off of [0, -12, 12, -25, 25, -45, 45, -70, 70]) {
        const s = near + off;
        if (s < 5 || s > lane.length - 12) continue; // 不要停在路口、停止線
        const { x, z, tx, tz } = lane.line.at(s);
        const d = Math.hypot(x - p.x, z - p.z);
        if (d > TOW_FAR || (lane.ys ? Math.abs(laneHeight(lane, s) - p.y) > 4 : level !== 0)) continue;
        spots.push({ lane, s, x, z, yaw: Math.atan2(-tx, -tz), d: d + (this._avoided(lane) ? 40 : 0) });
      }
    }
    spots.sort((a, b) => a.d - b.d);
    const people = game._trafficContext?.pedestrians ?? [];
    let tries = 0;
    for (const { lane, s, x, z, yaw } of spots) {
      const y = lane.ys ? laneHeight(lane, s) : roads.region ? game.world.groundHeightAt(x, z, p.y + 2) : 0;
      if (vehicles.cars.some((q) => q !== car && Math.abs(q.position.y - y) < 3 && Math.hypot(q.position.x - x, q.position.z - z) < TOW_ROOM + car.halfLength)) continue;
      if (people.some((q) => Math.hypot(q.position.x - x, q.position.z - z) < car.halfLength + 1.5)) continue;
      if (!this._planFrom(lane, s)) {
        if (++tries >= 6) break;
        continue;
      }
      car.place(x, y, z, yaw);
      car.followGround(vehicles.heightAt, 0, true);
      car.wake();
      vehicles.refresh(car);
      if (game.vehicle === car) game.vehicleRig.reset(car);
      this.stats.tows = (this.stats.tows ?? 0) + 1;
      this._rescues = 0;
      this._stuckAt = null;
      this._backing = 0;
      this._lane = lane;
      this._timer = 0;
      this._resetMerge();
      this.state = 'merge';
      this._reroute = true;
      this._say('卡住出不來：請拖吊車把車拖回馬路上', 6);
      return true;
    }
    return false;
  }

  _rescueStep(dt) {
    const car = this.car;
    this._rescueTime += dt;
    if (this._backing > 0) {
      this._back(dt);
      if (this._backing > 0) return;
    }
    this._hold();
    if (Math.hypot(car.vx, car.vz) > 1 && this._rescueTime < 4) return; // 先停下來
    // 附近、遠一點都找不到同方向的車道（車頭轉歪了、開進停車場）：方向不對的車道也接（併車道時倒車、轉過去）
    // 同一個地方救了好幾次（同方向的路都走不通）：先找別的方向、不是剛剛過不去的車道（迴轉走另一條路）
    // 一個一個試：接得上、而且從那裡找得到路的第一條
    const tries = [
      () => (this._rescues >= BOLD_AFTER ? this._findLane(car, RESCUE_FAR, true) : null),
      () => this._findLane(car),
      () => this._findLane(car, RESCUE_FAR),
      () => (this._rescueTime > 1 ? this._findLane(car, RESCUE_FAR, true) : null),
      () => (this._rescueTime > 1 ? this._findLane(car, RESCUE_FAR, true, false) : null),
      // 在很大的路口中間（例如忠孝東路 × 基隆路，路口 60 公尺寬；繞過停著的車之後停在路口裡）：再往前找遠一點
      () => (this._rescueTime > 1 ? this._findLane(car, RESCUE_BOX) : null),
    ];
    let pick = null;
    for (const find of tries) {
      const found = find();
      if (found && this._planFrom(found.lane, found.s)) {
        pick = found;
        break;
      }
    }
    if (pick) {
      this._lane = pick.lane;
      this._timer = 0;
      this._resetMerge();
      this.state = 'merge';
      this._reroute = true;
      return;
    }
    // 接不上車道、找不到路：等一下再救一次（倒得更多）
    if (this._rescueTime > 3) this._rescue('找不到可以接上的車道');
  }

  /** 這條車道所在的路，是不是剛剛過不去、先不走的 */
  _avoided(lane) {
    return (this._avoid.get(lane.siblings) ?? -1) > this._clock;
  }

  /** 從 p 到 (x, z) 中間有沒有房子、牆（高過車身一半的東西） */
  _wallBetween(p, x, z) {
    const dx = x - p.x;
    const dz = z - p.z;
    const d = Math.hypot(dx, dz);
    if (d < 1) return false;
    const collision = this.game.vehicles.collision;
    return collision.raycast(p.x, p.y + 0.9, p.z, dx / d, 0, dz / d, d) < d - 0.5;
  }

  /**
   * 前面有停著的車擋住、旁邊沒有同方向的車道：像真的司機一樣從旁邊慢慢繞過去（通常是借一點對向車道）。
   * 先排一條往旁邊偏的路線，整條路線上沒有停著的車、路樹燈桿、行人，對向也沒有車開過來才繞；不然繼續等。
   */
  _startBypass(ai, blocker) {
    const car = this.car;
    const lane = ai.lane;
    const p = car.position;
    const me = projectLine(lane.line, p.x, p.z);
    const b = projectBeyond(lane, blocker.position.x, blocker.position.z); // 停在路口裡（車道盡頭之後）也算得出前後、左右
    if (b.s < me.s) return false;
    const blat = (blocker.position.x - b.x) * -b.tz + (blocker.position.z - b.z) * b.tx; // 停著的車在車道中心右邊多少（公尺）
    const reach = blockerReach(blocker, b.tx, b.tz); // 停著的車沿著車道方向、左右各佔多寬
    const need = reach.side + car.halfWidth + BYPASS_MARGIN;
    const sides = [blat - need, blat + need].sort((u, v) => Math.abs(u) - Math.abs(v)); // 偏得少的那邊先試
    const half = reach.along + car.halfLength;
    const from = b.s - half - 7;
    const to = b.s + half + 7;
    for (const offset of sides) {
      if (Math.abs(offset) > 5) continue;
      const pts = [];
      for (let s = me.s; s <= to + 0.01; s += 1) {
        let o = 0;
        if (s >= from && s <= b.s - half) o = offset * smooth((s - from) / Math.max(1, b.s - half - from));
        else if (s > b.s - half && s < b.s + half) o = offset;
        else if (s >= b.s + half) o = offset * (1 - smooth((s - b.s - half) / 7));
        const q = pointBeyond(lane, s); // 車道盡頭之後沿著最後的方向延伸（停著的車就在路口前）
        pts.push({ x: q.x - q.tz * o, z: q.z + q.tx * o, o, s });
      }
      const check = this._bypassClear(pts, blocker, 0);
      if (check === 'blocked') continue;
      if (check === 'wait') {
        this._say('前面有停著的車，等對向沒車再繞過去', 3);
        return false;
      }
      this.state = 'bypass';
      this._bypass = { pts, i: 0, time: 0, blocker, lane, wait: 0 };
      if (car.ai) car.ai = null;
      car.driven = true;
      this.stats.bypasses++;
      this._say('前面有停著的車，從旁邊慢慢繞過去', 5);
      return true;
    }
    return false;
  }

  /**
   * 繞行路線 pts（從第 from 點開始）安不安全：'ok'；'blocked' 有停著的車、路樹、燈桿、牆擋住（這條走不了）；
   * 'wait' 有會動的車或行人在路線上、或對向有車開過來（等一下再走）
   */
  _bypassClear(pts, blocker, from) {
    const car = this.car;
    const game = this.game;
    const collision = game.vehicles.collision;
    const y = car.position.y;
    const hw = car.halfWidth + 0.25;
    const boxes = this._boxes ?? (this._boxes = []);
    const people = game._trafficContext?.pedestrians ?? [];
    const cars = game.vehicles.cars;
    for (let i = from; i < pts.length; i++) {
      const pt = pts[i];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const prev = pts[Math.max(0, i - 1)];
      let tx = next.x - prev.x;
      let tz = next.z - prev.z;
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      for (const side of [-hw, 0, hw]) {
        const x = pt.x - tz * side;
        const z = pt.z + tx * side;
        collision.query(x - 0.2, z - 0.2, x + 0.2, z + 0.2, boxes);
        for (const box of boxes) {
          if (box.maxY <= y + 0.35 || box.minY >= y + 1.6) continue; // 路緣（開得上去）、天橋
          if (box.obb ? distanceToObb(box.obb, x, z) < 0.2 : x > box.minX - 0.2 && x < box.maxX + 0.2 && z > box.minZ - 0.2 && z < box.maxZ + 0.2) return 'blocked';
        }
        for (const other of cars) {
          if (other === car) continue;
          const dx = other.position.x - x;
          const dz = other.position.z - z;
          if (dx * dx + dz * dz > 64 || Math.abs(other.position.y - y) > 2.5) continue;
          if (distanceToObb(other, x, z) < 0.35) return other.speed < 0.3 && !other.ai ? 'blocked' : 'wait';
        }
      }
      for (const person of people) {
        const dx = person.position.x - pt.x;
        const dz = person.position.z - pt.z;
        if (dx * dx + dz * dz < (hw + (person.radius ?? 0.4) + 0.6) ** 2) return 'wait';
      }
    }
    // 對向或後面開過來的車：照現在的速度開幾秒內會開到繞行路線上（借道的那一段）就等
    const p = car.position;
    const seconds = pts.length / BYPASS_SPEED + 2;
    for (const other of cars) {
      if (other === car || other === blocker || other.speed < 0.8) continue;
      const dx = other.position.x - p.x;
      const dz = other.position.z - p.z;
      if (dx * dx + dz * dz > BYPASS_LOOK * BYPASS_LOOK || Math.abs(other.position.y - p.y) > 2.5) continue;
      for (let t = 0; t <= seconds; t += 0.5) {
        const ox = other.position.x + other.vx * t;
        const oz = other.position.z + other.vz * t;
        for (let i = from; i < pts.length; i += 2) {
          if (Math.abs(pts[i].o) < 0.5) continue;
          const ddx = pts[i].x - ox;
          const ddz = pts[i].z - oz;
          if (ddx * ddx + ddz * ddz < (hw + other.halfWidth + 1.2) ** 2) return 'wait';
        }
      }
    }
    return 'ok';
  }

  /** 照繞行路線慢慢開（純追蹤）；前面有東西就停下來等，繞完了接回車道交給 NPC 司機 */
  _bypassStep(dt) {
    const car = this.car;
    const by = this._bypass;
    const p = car.position;
    by.time += dt;
    // 走到路線的哪一點了
    while (by.i < by.pts.length - 1) {
      const a = by.pts[by.i + 1];
      if ((a.x - p.x) * car.fx + (a.z - p.z) * car.fz > 0.5) break;
      by.i++;
    }
    if (by.i >= by.pts.length - 3) {
      // 繞過去了：接回車道
      this._bypass = null;
      const pick = this._findLane(car) ?? this._findLane(car, RESCUE_FAR) ?? this._findLane(car, RESCUE_BOX); // 繞完停在大路口裡：往前找遠一點
      if (pick && this._planFrom(pick.lane, pick.s)) {
        this._lane = pick.lane;
        this._timer = 0;
        this._resetMerge();
        this.state = 'merge';
        this._reroute = true;
      } else this._rescue('繞過去之後接不回車道');
      return;
    }
    if (by.time > BYPASS_TIMEOUT) {
      this._bypass = null;
      this._rescue('繞不過停著的車');
      return;
    }
    const v = car.forwardSpeed;
    const aimAt = by.pts[Math.min(by.pts.length - 1, by.i + 4)];
    const dx = aimAt.x - p.x;
    const dz = aimAt.z - p.z;
    const distance = Math.hypot(dx, dz) || 1;
    const alpha = Math.atan2(car.fx * dz - car.fz * dx, car.fx * dx + car.fz * dz);
    const cfg = this.game.config.vehicle;
    const spec = car.spec;
    const limit = (spec.maxSteer ?? cfg.maxSteer) / (1 + Math.abs(v) / (spec.steerFalloff ?? cfg.steerFalloff));
    const wheel = Math.atan2(2 * (spec.wheelbase ?? 2.6) * Math.sin(alpha), distance);
    car.controls.steer = clamp(-wheel / limit, -1, 1);
    // 一路上一直看：前面幾公尺有車或有人就停
    let target = BYPASS_SPEED;
    const check = this._bypassClear(by.pts.slice(by.i, by.i + 12), by.blocker, 0);
    // 前面的車：要繞過去的那台不算（繞行路線已經確認過離它夠遠；車頭還沒轉過去時，正前方的探測會一直看到它而停著不動）
    if (check !== 'ok' || this._carAhead(car, 0.2, 2 + Math.max(0, v), by.blocker) || this._personAhead(car, 3 + Math.max(0, v))) {
      target = 0;
      by.wait += dt;
      if (check === 'blocked' && by.wait > 3) {
        this._bypass = null;
        this._rescue('繞行的路上有東西擋住');
        return;
      }
    } else by.wait = 0;
    this._pilot._applySpeed(car, v, target, 0.35);
  }

  /** 車頭正前方 distance 公尺內有沒有車（和 NPC 司機的探測一樣），skip 那台不算 */
  _carAhead(car, margin, distance, skip) {
    const front = car.halfLength;
    const halfWidth = car.halfWidth + margin;
    const px = car.position.x;
    const pz = car.position.z;
    const reach = front + distance + 6;
    for (const other of this.game.vehicles.cars) {
      if (other === car || other === skip) continue;
      const dx = other.position.x - px;
      const dz = other.position.z - pz;
      if (dx * dx + dz * dz > reach * reach || Math.abs(other.position.y - car.position.y) > 2.5) continue;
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

  // ---------- 被不會動的車擋住 ----------

  _clearBlock() {
    this._blockTime = 0;
    this._blocker = null;
    this._tries = 0;
    this._forceLane = null;
    this._still = 0;
    this._jams = 0;
    this._jamAt = null;
    this._slowAt = null;
  }

  /** 離目的地夠近了嗎（被擋住、塞住時用）：直線很近，或沿著路離要停的地方不遠（打工要停得準） */
  _nearGoal(ai) {
    const p = this.car.position;
    if (!this._job && Math.hypot(this.goal.x - p.x, this.goal.z - p.z) < BLOCK_NEAR_GOAL) return true;
    const stop = this._stop;
    return !!stop && stop.pathS - ai.s < (this._job ? JOB_NEAR : NEAR_STOP);
  }

  /** 塞車（前面的車都停著不動、不是在等紅燈）：等一陣子就試試看改走別條路；塞太久就換回玩家開 */
  _checkJam(ai, dt) {
    const p = this.car.position;
    const v = Math.abs(this.car.forwardSpeed);
    if (!this._slowAt || Math.hypot(p.x - this._slowAt.x, p.z - this._slowAt.z) > SLOW_DISTANCE) {
      this._slowAt = { x: p.x, z: p.z, time: this._clock };
    } else if (this._clock - this._slowAt.time > SLOW_GIVEUP) {
      // 好久都沒前進多少（大塞車）：不管多繞都試試別條路；沒有別條路就繼續慢慢跟著車流
      this._slowAt = { x: p.x, z: p.z, time: this._clock };
      if (!ai.committed && this._detour(ai, Infinity)) {
        this._say('塞車塞很久了，改走別條路', 5);
        return true;
      }
      // 沒有別條路（或已經開進路口）：倒車、這附近的路先不走，重新找路（在路口讓車、出口一直塞住時也會走到這裡）
      this._rescue('一直過不去');
      return true;
    }
    // 開起來了，或是塞車時慢慢往前挪了一段：重新算
    if (v > 1 || !this._jamAt || Math.hypot(p.x - this._jamAt.x, p.z - this._jamAt.z) > JAM_PROGRESS) {
      this._still = 0;
      this._jams = 0;
      this._jamAt = { x: p.x, z: p.z };
      return false;
    }
    if (v > 0.3 || ai.stopping || ai.yielding) return false; // 等紅燈、在路口讓車不算
    this._still += dt;
    if (this._still > JAM_ARRIVE && this._nearGoal(ai)) {
      this._arrive(); // 目的地就在前面（前面的車停在目的地前、死巷底有車）：停在這裡就好
      return true;
    }
    if (this._still > JAM_GIVEUP) {
      // 完全不動（不是紅燈、不是在讓車）這麼久：倒車、這條路先不走，重新找路
      this._rescue('前面一直不動');
      return true;
    }
    if (this._still > JAM_REROUTE * 2 ** this._jams) {
      this._jams++;
      if (!ai.committed && this._detour(ai, JAM_DETOUR_MAX)) {
        this._say('前面塞住了，改走別條路', 4);
        return true;
      }
    }
    return false;
  }

  /**
   * 前面被不會動的車擋住（撞壞沒人開的 NPC 車、路邊停的車、玩家丟下的車）：NPC 司機只會停下來一直等，
   * 這裡換到旁邊的車道繞過去，或是改走別條路；都不行就換回玩家開。有處理（改了路線或結束了）回傳 true。
   */
  _checkBlocked(ai, dt, ob) {
    const car = this.car;
    const blocker = ob.car;
    const ahead = blocker?.ai;
    const still = blocker && blocker.speed < 0.4;
    // NPC 車停著不動很久（不是在等紅燈）：多半是卡死了（例如瑞湖街停了 4 分多鐘的車），也當成停著的車處理（換車道、改路、從旁邊繞過去）
    // 互相等（對方在等我讓開、我也在等它；例如路口裡轉彎轉太大、停在我前面的車）：也當成停著的車；
    // 後面又有車倒不了車的話，停在路口裡也從旁邊繞過去（以前只繞同一條車道上停著的車，在路口裡的就一直倒車、併車道、再倒車）
    const mutual = still && !!ahead && ahead.blockedBy === car && (ahead.still ?? 0) > MUTUAL_STILL && ob.gap < BLOCK_MUTUAL_GAP;
    const parked = still && (mutual || this._parked(blocker) || (!ahead.stopping && (ahead.still ?? 0) > DEAD_STILL));
    // 停很久的 NPC 車（不是在等紅燈：在路口等行人、等路口淨空、一直讓車）：可能等一下就開走，只試著換車道，不放棄
    const waiting = still && !parked && !ahead.stopping && (ahead.still ?? 0) > BLOCK_STILL;
    if (!(parked || waiting) || ob.gap > BLOCK_SEE) {
      this._blockTime = 0;
      return false;
    }
    const at = ob.s; // 擋在路徑上的哪裡（ob 是共用的，先記下來）
    this._blockTime += dt;
    if (blocker !== this._blocker) {
      this._blocker = blocker;
      this._tries = 0;
    }
    const v = Math.abs(car.forwardSpeed);
    if (this._tries < BLOCK_TRIES && this._blockTime >= BLOCK_DELAY + this._tries * BLOCK_RETRY) {
      this._tries++;
      // 擋在這條車道上：換到旁邊的車道；擋在路口另一邊：轉進別條車道或改走別條路
      // （已經決定開過路口、但離停止線還夠遠，來得及停下來或轉彎，也可以改）
      const beforeLine = ai.stopS - (ai.s + car.halfLength);
      const canTurn = !ai.committed || beforeLine > 1 + (v * v) / 8;
      const handled = at < ai.turnStartS - 1 ? this._passLane(ai) : parked && canTurn && this._detour(ai);
      if (handled) {
        this._blockTime = 0;
        this._say('前面有停著的車，換車道／換條路', 4);
        return true;
      }
    }
    if (v < 0.6 && this._nearGoal(ai)) {
      this._arrive(); // 目的地就在擋路的車前面：停在這裡就好
      return true;
    }
    if (parked && this._blockTime > BLOCK_GIVEUP && v < 0.5) {
      // 換不了車道、也沒有別條路：從旁邊慢慢繞過去（對向沒車、旁邊沒東西才繞）；繞不過去就倒車重新找路
      // 停在路口裡、就在前面不遠：互相等的車、沒人開的車也從旁邊繞過去
      const inBox = (mutual || !ahead) && ob.gap < BLOCK_MUTUAL_GAP;
      if ((at < ai.turnStartS - 1 || inBox) && this._startBypass(ai, blocker)) return true;
      if (this._blockTime > BLOCK_GIVEUP * 3) {
        this._rescue('前面的路被停著的車擋住了');
        return true;
      }
    }
    return false;
  }

  /**
   * 不會動的車：沒人開的車（撞壞的 NPC 車、路邊停的車、玩家丟下的車）、想開卻開不動的 NPC 車（卡在路樹、燈桿、路緣上），
   * 或是排在這種車後面的 NPC 車。在路口等行人、等前面淨空、等紅燈的車不算（等一下就會開走）
   */
  _parked(other, depth = 0) {
    if (other.speed > 0.4) return false;
    const ai = other.ai;
    if (!ai) return true;
    if (ai.unsticks >= 3 || (ai.jammed ?? 0) > BLOCK_JAMMED) return true;
    const next = ai.blockedBy;
    return depth < BLOCK_CHAIN && !!next && next !== this.car && next !== other && this._parked(next, depth + 1);
  }

  /** 換到同一條路、同方向旁邊的車道（前後都沒有車才換）：讓 NPC 司機從旁邊那條車道重新開 */
  _passLane(ai) {
    const car = this.car;
    const lane = ai.lane;
    const group = lane.siblings;
    if (!group || group.length < 2) return false;
    const p = car.position;
    let best = null;
    for (const other of group) {
      if (other === lane || other.blocked) continue;
      const hit = projectLine(other.line, p.x, p.z);
      // 只換到隔壁的車道（離太遠 NPC 司機會以為偏離車道而放棄），前面也要夠長
      if (hit.d > 4.2 || other.length - hit.s < 12) continue;
      if (!this._laneClear(other, hit.s - 10, hit.s + 30)) continue;
      if (!best || Math.abs(other.k - lane.k) < Math.abs(best.lane.k - lane.k)) best = { lane: other, hit };
    }
    if (!best) return false;
    this._stopLane = undefined;
    this._pilot._plan(ai, best.lane, best.hit.x, best.hit.z, Math.max(3, car.forwardSpeed));
    return true;
  }

  /** 擋在路口另一邊（下一條車道）：同一條路還有別的車道就轉進那一條，不然這條路先不走，改走別條 */
  _detour(ai, maxExtra = Infinity) {
    const next = ai.next;
    if (!next || ai.turn === 'stop') return false;
    const group = next.siblings ?? [next];
    let best = null;
    for (const lane of group) {
      if (lane === next || lane.blocked || !this._laneClear(lane, 0, 25)) continue;
      if (!best || Math.abs(lane.k - next.k) < Math.abs(best.k - next.k)) best = lane;
    }
    if (best) {
      this._forceLane = best;
      this._replanHere(ai);
      return ai.next === best;
    }
    const car = this.car;
    const hit = projectLine(ai.lane.line, car.position.x, car.position.z);
    const route = this.route;
    const step = this._step;
    // 原本的路要開多久（塞車時用來比較：繞太遠就不繞了）
    const base = maxExtra < Infinity && this._planFrom(ai.lane, hit.s) ? this._routeCost : Infinity;
    this._avoid.set(group, this._clock + AVOID_TIME);
    const line = [this._line, this._reach, this._partial, this._cut];
    const restore = () => {
      this._avoid.delete(group);
      this.route = route;
      this._step = step;
      [this._line, this._reach, this._partial, this._cut] = line;
      this._stopLane = undefined;
      return false;
    };
    if (!this._planFrom(ai.lane, hit.s)) return maxExtra < Infinity ? restore() : false;
    if (this.route[1] === group) return false; // 沒有別條路可以走
    if (this._routeCost - base > maxExtra) return restore(); // 繞路比在這裡等還久：繼續等
    this._replanHere(ai);
    this._reroute = true;
    return true;
  }

  /** 從車子現在的位置重排 NPC 司機的路徑（下一個路口照現在的路線轉） */
  _replanHere(ai) {
    const car = this.car;
    const hit = projectLine(ai.lane.line, car.position.x, car.position.z);
    this._stopLane = undefined;
    if (ai.boxNode === ai.node) ai.boxNode = null; // 路線換了：等一下開進路口時重新登記（別的車照新的路線讓車）
    this._pilot._plan(ai, ai.lane, hit.x, hit.z, Math.max(2, car.forwardSpeed));
  }

  /** 車道 lane 上 s0 到 s1 這一段有沒有車（車身寬度再多留一點） */
  _laneClear(lane, s0, s1) {
    const me = this.car;
    const cars = this.game.vehicles.cars;
    const half = me.halfWidth + 0.4;
    const from = clamp(s0, 0, lane.length);
    const to = clamp(s1, 0, lane.length);
    for (let s = from; s <= to + 0.01; s += 1.5) {
      const q = lane.line.at(s);
      for (const other of cars) {
        if (other === me) continue;
        const dx = other.position.x - q.x;
        const dz = other.position.z - q.z;
        if (dx * dx + dz * dz > 49) continue;
        if (distanceToObb(other, q.x, q.z) < half) return false;
      }
    }
    return true;
  }

  /** NPC 司機放棄了：先停下來，等一下再接回車道 */
  _lose() {
    const car = this.car;
    // 一直接不回車道（剛接上又放棄）：換回玩家開，不要原地一直重試
    this._loses = this._clock - this._loseClock < LOSE_WINDOW ? this._loses + 1 : 1;
    this._loseClock = this._clock;
    if (this._loses > LOSE_LIMIT) {
      this._loses = 0;
      this._rescue('一直接不回車道');
      return;
    }
    if (car.ai) car.ai = null;
    car.driven = true;
    car.lost = false;
    this.state = 'drive';
    this._lane = null;
    this._lostTime = 0;
    this._retry = 0;
  }

  _recover(dt) {
    const car = this.car;
    this._hold();
    this._lostTime += dt;
    this._retry -= dt;
    if (this._retry <= 0 && this._lostTime > 0.5 && Math.hypot(car.vx, car.vz) < 1.5) {
      this._retry = LOST_RETRY;
      const pick = this._findLane(car) ?? (this._lostTime > 2 ? this._findLane(car, RESCUE_FAR) : null); // 附近接不上：找遠一點的
      if (pick && this._planFrom(pick.lane, pick.s)) {
        this._lane = pick.lane;
        this._timer = 0;
        this._resetMerge();
        this.state = 'merge';
        this._reroute = true;
        return;
      }
    }
    if (this._lostTime > LOST_LIMIT) this._rescue('車子偏離車道了');
  }

  /** 到了：停好，換回玩家開；打工的目的地就停著等下一站 */
  _arrive() {
    const game = this.game;
    const nav = game.navigation;
    const name = this.goal?.name ?? '目的地';
    const car = this.car;
    if (nav.target?.job) {
      // 打工自己判斷有沒有到（乘客上下車、公車靠站）；換了下一站（_syncGoal）就繼續開，打工結束就換回玩家開
      car.ai = null;
      car.driven = true;
      this.state = 'wait';
      this.route = null;
      this._stop = null;
      this._stopLane = undefined;
      this._clearBlock();
      this._hold();
      this._waitTime = 0;
      this._walkHint = false;
      // 外送、快遞的門口：打工自己判斷能不能在車上取貨／交貨，不行的話過一下再提醒玩家下車（_waiting）
      game.hud.showToast(this._walkGoal() ? `自動駕駛：到了${name}` : `自動駕駛：到了${name}，等下一站（要自己開就踩油門）`, 2600);
      nav.reroute?.();
      return;
    }
    if (nav.target) nav.clear(); // 導航還沒說「已抵達」的話也一起結束
    if (!this._navDone) game.audio?.chime('success'); // 導航已經響過「已抵達」了就不再響
    this.stop(`自動駕駛：已抵達${name}，換你開`, { hold: true });
  }

  /** 停著等下一站的時候，打工換了目的地：從這裡接回車道開過去 */
  _resume() {
    const pick = this._findLane(this.car);
    if (!pick || !this._planFrom(pick.lane, pick.s)) {
      // 找不到路（附近接不上車道）：停著，等一下再找（goal 清掉，下一格 _syncGoal 會再試）
      this.goal = { x: Infinity, z: Infinity, name: this.goal?.name };
      this._say('找不到開往下一站的路，等一下再找', 3);
      return true;
    }
    this._lane = pick.lane;
    this._timer = 0;
    this._resetMerge();
    this.state = 'merge';
    this._reroute = true;
    return true;
  }

  _resetMerge() {
    this._mergeWait = 0;
    this._wedged = 0;
    this._backing = 0;
    this._backs = 0;
  }

  /** 終點在現在這條或下一條車道上：算出 NPC 司機的路徑上要停在哪裡 */
  _findStop(ai) {
    this._stopLane = ai.lane;
    this._stopNext = ai.next;
    this._stop = null;
    const route = this.route;
    if (!route || this._partial) return; // [北台灣] 還沒排到目的地
    const last = route.length - 1;
    const here = route[this._step] === ai.lane.siblings ? this._step : this._step - 1; // 開進路口時路線可能已經從下一條車道算起
    let lane = null;
    if (here === last) lane = ai.lane;
    else if (here + 1 === last && ai.next?.siblings === route[last]) lane = ai.next;
    if (!lane) return;
    const goal = this._goalOn(lane);
    const path = ai.path;
    let best = Infinity;
    let bestS = 0;
    for (let i = 0; i < path.count; i++) {
      const d = (path.x[i] - goal.x) ** 2 + (path.z[i] - goal.z) ** 2;
      if (d < best) {
        best = d;
        bestS = path.s[i];
      }
    }
    if (best > 2.5 * 2.5) return; // 停車的地方還不在路徑上（下一條車道只排了開頭一段）：轉過彎再算
    this._stop = { pathS: bestS, x: goal.x, z: goal.z };
  }

  /** 這條車道上離目的地最近、可以停車的位置（不停在路口裡）：沿線距離 */
  _goalS(lane) {
    const goal = this._line?.end ?? this.goal; // [北台灣] 目的地離路很遠的話（山上、海邊）：停在路上最近的地方
    const hit = projectLine(lane.line, goal.x, goal.z);
    return clamp(hit.s, Math.min(6, lane.length * 0.3), lane.length - 2);
  }

  _goalOn(lane) {
    return lane.line.at(this._goalS(lane));
  }

  _personAhead(car, range) {
    const people = this.game._trafficContext?.pedestrians ?? [];
    const p = car.position;
    for (const person of people) {
      const dx = person.position.x - p.x;
      const dz = person.position.z - p.z;
      const along = dx * car.fx + dz * car.fz;
      if (along < 0 || along > car.halfLength + range) continue;
      if (Math.abs(dx * car.rx + dz * car.rz) < car.halfWidth + (person.radius ?? 0.4) + 0.6) return true;
    }
    return false;
  }

  // ---------- 目的地與路線 ----------

  /** 導航的目的地換了（在地圖上選了別的地方、打工換了下一站）：改開去那裡；導航被取消了就結束 */
  _syncGoal() {
    const target = this.game.navigation.target;
    const car = this.car;
    if (!target) {
      if (this.state === 'wait') {
        this.stop('打工的目的地沒了：自動駕駛結束，換你開', { hold: true }); // 打工結束或收班了
        return false;
      }
      // 導航已經說「已抵達」了：繼續開到停好；離目的地還很遠，就是玩家取消了導航
      if (Math.hypot(this.goal.x - car.position.x, this.goal.z - car.position.z) > 80) {
        this.stop('導航取消了：自動駕駛結束');
        return false;
      }
      this._navDone = true;
      return true;
    }
    if (Math.hypot(target.x - this.goal.x, target.z - this.goal.z) < GOAL_MOVE) return true;
    if (this.game.navigation.waiting) return true; // [北台灣] 新的目的地還在載入路網：先照原本的開
    this.goal = { x: target.x, z: target.z, name: target.name };
    this._job = Boolean(target.job);
    this._ends = null;
    this._line = null;
    this._badEdges.clear();
    this._navDone = false;
    if (this.state === 'wait') return this._resume(); // 打工換了下一站：開過去
    if (this.state === 'drive' && !car.ai) return true; // 正在接回車道：接回去時會照新的目的地找路
    const from = this._anchor();
    if (!from || !this._planFrom(from.lane, from.s)) {
      // 從這裡找不到路：倒車重新接回車道，從那裡再找
      this._rescue('找不到開往新目的地的路');
      return true;
    }
    this._replanTurn();
    this._reroute = true;
    return true;
  }

  /** 重新找路要從哪裡算起：已經開進路口的話，下一條車道已經決定了 */
  _anchor() {
    const car = this.car;
    const p = car.position;
    const ai = car.ai;
    if (this.state === 'drive' && ai) {
      if (ai.committed || ai.s >= ai.turnStartS - 1) return { lane: ai.next, s: 0 };
      return { lane: ai.lane, s: projectLine(ai.lane.line, p.x, p.z).s };
    }
    if (this._lane) return { lane: this._lane, s: Math.max(0, projectLine(this._lane.line, p.x, p.z).s) };
    return null;
  }

  /** 路線改了、還沒開進路口：重排 NPC 司機的路徑，路口照新的路線轉 */
  _replanTurn() {
    const car = this.car;
    const ai = car.ai;
    if (this.state !== 'drive' || !ai || ai.committed || this.route[0] !== ai.lane.siblings) return;
    const want = this.route[1] ?? null;
    if (want ? ai.next?.siblings === want && ai.turn !== 'stop' : ai.turn === 'stop') return; // 一樣，不用重排
    this._step = 0;
    this._replanHere(ai);
  }

  /** 車子附近、方向差不多、接得上的車道：{ lane, s }；找不到回傳 null */
  _findLane(car, range = ADOPT_RANGE, anyDir = false, skipAvoided = anyDir) {
    const p = car.position;
    const far = range > ADOPT_RANGE; // [自動駕駛] 往外找遠一點（附近接不上的時候）：方向也放寬一點
    const ahead = Math.max(range, ADOPT_AHEAD);
    const { roads } = this.game;
    const level = roads.region ? this.game.navigation.level() : 0; // [北台灣] 高架道路、隧道、底下的路疊在一起：只接車子在的那一層
    let best = null;
    let bestScore = Infinity;
    for (const lane of roads.region ? roads.lanesNear(p.x, p.z, ahead) : roads.lanes) {
      if (p.x < lane.minX - ahead || p.x > lane.maxX + ahead || p.z < lane.minZ - ahead || p.z > lane.maxZ + ahead) continue;
      if (!lane.ai && (lane.edge?.road?.noCars || lane.edge?.throughBuilding)) continue; // 不能開車、會撞牆的路
      const hit = projectLine(lane.line, p.x, p.z);
      // 太遠，或已經開過車道盡頭（在路口裡）；停在停止線（等紅燈）的車道還可以接。
      // 車子在大路口中間（例如公車轉彎轉到一半）：前面路口另一邊的車道遠一點也可以接
      if (hit.d > (hit.s <= 0.01 ? ahead : range) || lane.length - hit.s < 1.5) continue;
      if (lane.ys ? Math.abs(laneHeight(lane, hit.s) - p.y) > 2 + hit.d * 0.1 : level !== 0) continue; // [北台灣]
      const align = car.fx * hit.tx + car.fz * hit.tz;
      if (align < (anyDir ? -1.01 : far ? 0.1 : ADOPT_ALIGN)) continue; // anyDir：車頭方向不對也可以（併車道時會倒車、迴轉過去）
      if (skipAvoided && this._avoided(lane)) continue; // 剛剛過不去的路不要再接
      if (far && hit.d > ADOPT_RANGE && this._wallBetween(p, hit.x, hit.z)) continue; // 中間隔著房子
      // 車道快到盡頭（停在停止線）：來不及換車道，車子要已經在這條車道上才接得上
      if (lane.length - hit.s < 6 && (hit.d > 2.5 || align < 0.8)) continue;
      if (hit.s <= 0.01) {
        // 車子在路口裡、車道在前面：車道的起點要在車頭前方
        const dx = lane.x0 - p.x;
        const dz = lane.z0 - p.z;
        const d = Math.hypot(dx, dz);
        if (d > 1 && (car.fx * dx + car.fz * dz) / d < (d > ADOPT_RANGE ? 0.3 : 0.6)) continue;
        if (far && this._wallBetween(p, lane.x0, lane.z0)) continue;
      }
      const score = hit.d + (1 - align) * 8 + (lane.ai ? 0 : 6) + (lane.core ? 0 : 3) + (lane.blocked ? 5 : 0) + (lane.length - hit.s < 6 ? 4 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = { lane, s: Math.max(0, hit.s) };
      }
    }
    return best;
  }

  /**
   * 從 lane 上距離 s 的地方找路到目的地（Dijkstra，算的是開過去要幾秒）：照單行道、不在同一條路上迴轉，
   * 只走 NPC 會開的路；轉彎、紅綠燈、死巷、被路邊停車擋住的路多算一點時間。找到就更新 this.route。
   */
  _planFrom(lane, s) {
    if (this._needsWide(lane)) return this._planWide(lane, s); // [北台灣]
    if (this._line) this._ends = null; // 回到信義區的路網了
    this._line = null;
    this._partial = false;
    const graph = this._graph ?? (this._graph = buildGraph(this.game.roads));
    const start = graph.index.get(lane.siblings);
    if (start === undefined) return false;
    const ends = this._goalEnds(graph);
    if (ends.size === 0) return false;
    const big = this.car && (this.car.spec.kind === 'bus' || this.car.spec.kind === 'truck');
    const n = graph.groups.length;
    const cost = graph.cost;
    const prev = graph.prev;
    cost.fill(Infinity);
    prev.fill(-1);
    const heap = graph.heap;
    heap.clear();
    const avoid = this._avoid;
    const speed = (g) => this._cruise * (graph.groups[g][0].speed ?? 1);
    const travel = (g, length) => (length / speed(g)) * (graph.core[g] ? 1 : NONCORE_FACTOR) * (graph.minor[g] ? MINOR_FACTOR : 1);
    cost[start] = travel(start, Math.max(0, lane.length - s));
    heap.push(cost[start], start);
    let best = null;
    const here = ends.get(start);
    if (here && here.s > s + 10) best = { cost: travel(start, here.s - s) + here.d * SIDE_COST, id: start, via: -1 };
    while (heap.size > 0) {
      const g = heap.pop();
      const c = heap.lastKey;
      if (c > cost[g]) continue;
      if (best && c >= best.cost) break;
      for (const link of graph.out[g]) {
        const h = link.to;
        const turnCost = big && link.turn === 'sharp' ? BIG_SHARP_COST : TURN_COST[link.turn];
        let enter = c + JUNCTION_COST + turnCost + (link.signal ? SIGNAL_COST : 0);
        if (graph.blocked[h]) enter += BLOCKED_COST;
        if (big && (graph.narrow[h] || graph.groups[h][0].low)) enter += NARROW_COST; // low：[北台灣] 上面的匝道太低
        if (big && graph.minor[h]) enter += BIG_MINOR_COST;
        if (avoid.size > 0 && (avoid.get(graph.groups[h]) ?? -1) > this._clock) enter += AVOID_COST; // 剛剛被擋住的路
        const end = ends.get(h);
        if (end) {
          // 停在這一段：目的地在死巷裡也沒關係（不用從那裡再開出去），不多算死巷的時間
          const total = enter + (end.s / speed(h)) * (graph.minor[h] ? MINOR_FACTOR : 1) + end.d * SIDE_COST;
          if (!best || total < best.cost) best = { cost: total, id: h, via: g };
        }
        if (!graph.core[h]) enter += NONCORE_COST;
        const exit = enter + travel(h, graph.groups[h][0].length);
        if (exit < cost[h]) {
          cost[h] = exit;
          prev[h] = g;
          heap.push(exit, h);
        }
      }
    }
    if (!best) return false;
    const ids = [best.id];
    for (let g = best.via; g >= 0 && ids.length <= n; g = prev[g]) ids.push(g);
    ids.reverse();
    this.route = ids.map((id) => graph.groups[id]);
    this._routeCost = best.cost;
    this._step = 0;
    this._stopLane = undefined;
    return true;
  }

  // ---------- [北台灣] 信義區外面 ----------

  /** 從 lane 開到目的地要不要用整個北台灣的路網：目的地在外面，或現在不在信義區自己的路上 */
  _needsWide(lane) {
    const { region } = this.game.world;
    if (!region || !this.goal || !this.game.navigation.wide) return false;
    if (!region.inCore(this.goal.x, this.goal.z)) return true;
    this._graph ??= buildGraph(this.game.roads);
    return !this._graph.index.has(lane.siblings);
  }

  /** (x, z) 附近的街道載入了嗎。信義區自己的路一直都在，可是裡面的高架道路、匝道、隧道也是一格一格載入的 */
  _streetsReady(x, z) {
    const { region } = this.game.world;
    const { size } = region;
    const key = (Math.floor(x / size) + 500) * 1000 + (Math.floor(z / size) + 500);
    return this.game.roads.region.tiles.has(key) || (region.inCore(x, z) && !region.available.has(key));
  }

  /**
   * 主線第 s 公尺再過去的路，街道都載入了嗎。一段路的車道歸在它中間點的那一格，可能是還沒載入的隔壁那一格，
   * 所以要看整段路經過的地方
   */
  _lineReady(line, s) {
    const { wide } = this.game.navigation;
    const ready = (x, z) => this._streetsReady(x, z);
    const far = Math.min(700, this.game.world.region.streets.radius - 40); // 街道只載入到這麼遠（低畫質比較近）
    const seen = new Set();
    for (const d of [5, 20, 45]) {
      const p = line.at(Math.min(line.road, s + d));
      if (!ready(p.x, p.z)) return false;
      if (p.edge < 0 || seen.has(p.edge)) continue;
      seen.add(p.edge);
      if (!wide.every(p.edge, p.x, p.z, far, ready)) return false;
    }
    return true;
  }

  /** 從 lane 的盡頭到目的地的主線 */
  _makeLine(lane) {
    const { game } = this;
    const { region } = game.world;
    const y = lane.ys ? lane.ys[lane.ys.length - 1] - region.terrainAt(lane.x1, lane.z1) : 0;
    // 從這個方向所有車道的正中間出發（單行道就是路的中心），不會接到旁邊平行的路
    const n = lane.siblings.length;
    const x = lane.siblings.reduce((v, l) => v + l.x1 / n, 0);
    const z = lane.siblings.reduce((v, l) => v + l.z1 / n, 0);
    const path = game.navigation.wide.route(x, z, this.goal.x, this.goal.z, {
      snap: true,
      forward: { x: lane.tx1, z: lane.tz1 },
      level: y > 2.5 ? 1 : y < -2 ? -1 : 0,
      scooter: this.car.spec.kind === 'scooter',
      uturn: LINE_UTURN,
      avoid: this._badEdges,
      auto: true,
    });
    return path ? new RouteLine(path) : null;
  }

  /**
   * 信義區外面：沿著主線，在載入的車道裡從 lane 的第 s 公尺往前排一段（目的地附近的街道載入了就排到目的地）。
   * 離開主線了（被撞到別條路、繞路）、主線走不通，就重新算主線
   */
  _planWide(lane, s) {
    const { game, car } = this;
    const lanes = game.roads.region;
    if (!lanes || !game.navigation.wide?.ready) return false;
    for (const [group, until] of this._avoid) if (until < this._clock) this._avoid.delete(group);
    for (const [edge, until] of this._badEdges) if (until < this._clock) this._badEdges.delete(edge);
    const { kind } = car.spec;
    const p = car.position;
    if (this._line) {
      const here = this._line.near(p.x, p.z, this._at - 80, this._at + 160);
      if (here.d < OFF_LINE) this._at = here.s;
    }
    let plan = null;
    for (let tries = 0; tries < LINE_TRIES; tries++) {
      let at = 0;
      let line = this._line;
      if (line) {
        const rest = Math.max(0, lane.length - s);
        const end = line.near(lane.x1, lane.z1, this._at - 60, this._at + rest * 1.4 + 160);
        const way = line.at(end.s);
        at = end.s;
        if (end.d > OFF_LINE || way.tx * lane.tx1 + way.tz * lane.tz1 < -0.5) line = null; // 離開主線了、方向相反
      }
      if (!line) {
        line = this._makeLine(lane);
        if (!line) return false;
        this._line = line;
        this._at = 0;
        this._ends = null;
        at = 0;
      }
      if (lanes.version !== this._planVersion) this._ends = null;
      this._planVersion = lanes.version;
      plan = planAlong({
        lane,
        s,
        line,
        at,
        ends: this._streetsReady(line.end.x, line.end.z) ? this._wideEnds(line) : NO_ENDS,
        cruise: this._cruise,
        big: kind === 'bus' || kind === 'truck',
        scooter: kind === 'scooter',
        avoid: this._avoid,
        clock: this._clock,
      });
      if (!plan) return false;
      if (plan.final || (plan.cut && plan.groups.length > 1) || plan.reach > line.road - 60) break;
      // 排到的地方再過去還沒載入（或試了好幾條主線都一樣）：先開到那裡
      if (tries === LINE_TRIES - 1 || !this._lineReady(line, plan.reach)) break;
      // 街道都載入了卻接不過去（地圖上有路、遊戲裡沒有車道，或轉不過去）：這幾段不走，重新算主線。
      // 剛剛有路被擋住（塞車、停著的車）：可能只是因為這樣才接不過去，過一陣子就可以再走
      const until = this._avoid.size ? this._clock + AVOID_TIME : Infinity;
      for (const d of [22, 40, 60]) {
        const { edge } = line.at(Math.min(line.road, plan.reach + d));
        if (edge >= 0) this._badEdges.set(edge, until);
      }
      this._line = null;
    }
    this.route = plan.groups;
    this._reach = plan.reach;
    // 目的地就在旁邊了，可是剛好那一條路開不進去（社區裡面、單行道）：停在最近的地方
    const { end, road } = this._line;
    this._partial = !plan.final && !(plan.reach > road - 60 && this._streetsReady(end.x, end.z));
    this._cut = plan.cut;
    this._routeCost = plan.cost;
    this._step = 0;
    this._stopLane = undefined;
    if (plan.final || plan.groups.length > 1) this._roadWait = 0; // 還是只有腳下這一段：繼續算等了多久（等太久就換條路，見 _followLine）
    return true;
  }

  /** 目的地附近可以停的車道組（地面上的；真的沒有才停在高架道路、國道上） */
  _wideEnds(line) {
    if (this._ends) return this._ends;
    const { x, z } = line.end;
    const hits = [];
    for (const lane of this.game.roads.lanesNear(x, z, GOAL_MAX)) {
      if (!lane.ai || lane.length < 10) continue;
      const hit = projectLine(lane.line, x, z);
      if (hit.d <= GOAL_MAX) hits.push({ lane, s: hit.s, d: hit.d });
    }
    const calm = hits.filter(({ lane }) => !lane.highway && !lane.ys);
    const list = calm.length ? calm : hits;
    const nearest = list.reduce((m, h) => Math.min(m, h.d), Infinity);
    const ends = new Map();
    for (const { lane, s, d } of list) {
      if (d > nearest + (this._job ? JOB_SLACK : GOAL_SLACK)) continue;
      const old = ends.get(lane.siblings);
      if (old && old.d <= d) continue;
      ends.set(lane.siblings, { s: clamp(s, Math.min(6, lane.length * 0.3), lane.length - 2), d });
    }
    this._ends = ends;
    return ends;
  }

  /** 照主線開的時候每一格：往前排路；開到盡頭、前面的街道還沒載入就停著等。這一格不用再開車了回傳 true */
  _followLine(ai, dt) {
    const lanes = this.game.roads.region;
    const p = this.car.position;
    const here = this._line.near(p.x, p.z, this._at - 30, this._at + 60);
    if (here.d < OFF_LINE) this._at = here.s;
    this._extendTimer -= dt;
    if (this._partial && this._extendTimer <= 0) {
      const fresh = lanes.version !== this._planVersion;
      if (fresh || (this._cut && this._routeLeft(ai) < EXTEND_LEFT)) {
        this._extendTimer = EXTEND_EVERY;
        if (ai.turn === 'stop') ai.committed = false; // 停在盡頭等的時候稍微超過停止線也一樣可以重排
        const from = this._anchor();
        if (from && this._planFrom(from.lane, from.s)) {
          this._replanTurn();
          this._reroute = true;
        }
      }
    }
    if (!this._partial || ai.turn !== 'stop') {
      this._roadWait = 0;
      return false;
    }
    // 排好的路開完了：停在盡頭等
    if (Math.abs(this.car.forwardSpeed) > 0.5 || ai.stopS - ai.s - this.car.halfLength > 3) return false;
    this._roadWait += dt;
    this._say('等前面的街道載入', 2);
    if (this._roadWait > ROAD_WAIT && this._lineReady(this._line, this._reach)) {
      this._roadWait = 0;
      this._rescue('前面沒有路可以接'); // 倒車、重新找路
      return true;
    }
    this._hold();
    return true;
  }

  /** 排好的路還剩幾公尺 */
  _routeLeft(ai) {
    let left = ai.lane.length - projectLine(ai.lane.line, this.car.position.x, this.car.position.z).s;
    const { route } = this;
    for (let i = route.indexOf(ai.lane.siblings) + 1; i < route.length; i++) left += route[i][0].length;
    return left;
  }

  /** 目的地附近可以停的車道組：Map(組的編號 → { s 停在哪裡, d 離目的地多遠 }) */
  _goalEnds(graph) {
    if (this._ends) return this._ends;
    const { x, z } = this.goal;
    const hits = [];
    let nearest = Infinity;
    for (const lane of this.game.roads.lanes) {
      if (!lane.ai || lane.length < 10) continue;
      if (x < lane.minX - GOAL_MAX || x > lane.maxX + GOAL_MAX || z < lane.minZ - GOAL_MAX || z > lane.maxZ + GOAL_MAX) continue;
      const hit = projectLine(lane.line, x, z);
      if (hit.d > GOAL_MAX) continue;
      hits.push({ lane, s: hit.s, d: hit.d });
      if (hit.d < nearest) nearest = hit.d;
    }
    const ends = new Map();
    const slack = this._job ? JOB_SLACK : GOAL_SLACK; // 打工：乘客、公車站在路邊，要停在那一側
    for (const { lane, s, d } of hits) {
      if (d > nearest + slack) continue;
      const id = graph.index.get(lane.siblings);
      const old = ends.get(id);
      if (old && old.d <= d) continue;
      ends.set(id, { s: clamp(s, Math.min(6, lane.length * 0.3), lane.length - 2), d });
    }
    this._ends = ends;
    return ends;
  }

  /**
   * 給導航畫的路線（Navigation.planner）：自動駕駛中、而且是開去自動駕駛的目的地時，回傳車子要開的路 [[x, z], …]；
   * 不然回傳 null，導航照原本的方法規劃（例如在地圖上預覽別的地方）。
   */
  _navPath(x, z) {
    if (this.state === 'off' || !this.route || !this.goal) return null;
    if (Math.hypot(x - this.goal.x, z - this.goal.z) > GOAL_MOVE) return null;
    const car = this.car;
    const p = car.position;
    const route = this.route;
    const pts = [[p.x, p.z]];
    const add = (lane, s0, s1) => {
      const line = lane.line;
      const a = line.at(s0);
      pts.push([a.x, a.z]);
      for (let i = 1; i < line.count - 1; i++) if (line.s[i] > s0 + 0.5 && line.s[i] < s1 - 0.5) pts.push([line.x[i], line.z[i]]);
      const b = line.at(s1);
      pts.push([b.x, b.z]);
    };
    // 現在這條車道（如果在路線上）：從車子的位置開始
    const ai = car.ai;
    const current = this.state === 'drive' && ai ? ai.lane : this._lane;
    let i = this._step;
    if (current && route[i] === current.siblings) {
      const s0 = Math.max(0, projectLine(current.line, p.x, p.z).s);
      add(current, s0, i === route.length - 1 ? Math.max(s0, this._goalS(current)) : current.length);
      i++;
    }
    for (; i < route.length; i++) {
      const group = route[i];
      const lane = group[Math.min(group.length - 1, Math.floor(group.length / 2))];
      add(lane, 0, i === route.length - 1 && !this._partial ? this._goalS(lane) : lane.length);
    }
    if (this._line && this._partial) pts.push(...this._line.from(this._reach)); // [北台灣] 後面還沒排的：照主線畫
    pts.push([this.goal.x, this.goal.z]);
    // 去掉重複的點
    const clean = [pts[0]];
    for (let k = 1; k < pts.length; k++) {
      const last = clean[clean.length - 1];
      if (Math.abs(pts[k][0] - last[0]) + Math.abs(pts[k][1] - last[1]) > 0.3) clean.push(pts[k]);
    }
    if (this._line) this._markTurns(clean);
    return clean.length >= 2 ? clean : null;
  }

  /** [北台灣] 主線上的轉彎提示，標到畫出來的路線上（後面沒排的那一段本來就有） */
  _markTurns(points) {
    points.marked = true;
    const { path, s } = this._line;
    let from = 1;
    for (let k = this._line.index(this._at); k < path.length && s[k] < this._reach; k++) {
      const mark = path[k][3];
      if (!mark) continue;
      let best = -1;
      let bestD = 35 * 35;
      for (let i = from; i < points.length - 1; i++) {
        const d = (points[i][0] - path[k][0]) ** 2 + (points[i][1] - path[k][1]) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        } else if (best >= 0 && d > 250 * 250) break;
      }
      if (best < 0) continue;
      points[best][3] = mark;
      from = best + 1;
    }
  }

  // ---------- 畫面 ----------

  /** 導航提示（小地圖上方）裡多一行「自動駕駛中」和「停止」按鈕 */
  _showBadge(on) {
    if (on && !this._badge) {
      const text = document.querySelector('.nav-panel .nav-panel-text');
      if (!text) return;
      const row = document.createElement('div');
      row.className = 'autopilot-row';
      const label = document.createElement('span');
      label.className = 'autopilot-label';
      const stop = document.createElement('button');
      stop.type = 'button';
      stop.className = 'autopilot-stop';
      stop.textContent = '停止';
      stop.title = '停止自動駕駛（P）';
      stop.addEventListener('pointerdown', (event) => event.stopPropagation()); // 觸控：不要變成轉視角
      stop.addEventListener('click', (event) => {
        event.stopPropagation();
        this.stop('自動駕駛結束，換你開');
      });
      row.append(label, stop);
      text.append(row);
      this._badge = { row, label };
    }
    // 畫面中間的大標示只在找不到導航提示時才用（兩個一起出現太重複）
    this._showBanner(on && !this._badge);
    if (!this._badge) return;
    this._badge.row.hidden = !on;
    if (on) this._updateBadge(true);
  }

  /** 畫面上方中間的大標示：「自動駕駛中」、還有多遠、大約幾分鐘、現在在做什麼（塞車繞路、倒車再試…） */
  _showBanner(on) {
    if (on && !this._banner) {
      const host = document.getElementById('hud') ?? document.getElementById('app');
      if (!host) return;
      const el = document.createElement('div');
      el.className = 'autopilot-banner';
      el.setAttribute('role', 'status');
      const title = document.createElement('div');
      title.className = 'autopilot-banner-title';
      title.textContent = '自動駕駛中';
      const info = document.createElement('div');
      info.className = 'autopilot-banner-info';
      const note = document.createElement('div');
      note.className = 'autopilot-banner-note';
      el.append(title, info, note);
      host.append(el);
      this._banner = { el, title, info, note, text: '', noteText: '', timer: 0 };
    }
    if (!this._banner) return;
    this._banner.el.hidden = !on;
    if (on) {
      this._banner.timer = 0;
      this._updateBanner(0);
    }
  }

  _updateBanner(dt) {
    const b = this._banner;
    if (!b || b.el.hidden) return;
    b.timer -= dt;
    if (b.timer > 0) return;
    b.timer = 0.25;
    const nav = this.game.navigation;
    const name = this.goal?.name ?? '目的地';
    let remain = nav?.target ? nav.remaining : 0;
    if (!(remain > 0) && this.goal) remain = Math.hypot(this.goal.x - this.car.position.x, this.goal.z - this.car.position.z);
    const minutes = Math.max(1, Math.round(remain / (this._cruise * 0.55) / 60));
    const info = this.state === 'wait' ? `到了${name}` : `前往${name}・剩 ${formatMeters(remain)}・約 ${minutes} 分鐘`;
    if (info !== b.text) {
      b.text = info;
      b.info.textContent = info;
    }
    const note = this._note && this._clock < this._noteUntil ? this._note : '';
    if (note !== b.noteText) {
      b.noteText = note;
      b.note.textContent = note;
      b.note.hidden = !note;
    }
  }

  /** 橫幅下面那一行：現在在處理什麼（seconds 秒後自己消失） */
  _say(text, seconds = 4) {
    this._note = text;
    this._noteUntil = this._clock + seconds;
  }

  _updateBadge(force = false) {
    this._updateBanner(force ? 0 : this._dt ?? 0);
    if (!this._badge) return;
    const touch = document.getElementById('app')?.classList.contains('is-touch');
    const hint = touch ? '碰搖桿就換回自己開' : '踩油門、煞車或轉方向就換回自己開';
    const text =
      this.state === 'start'
        ? '自動駕駛：發動引擎…'
        : this.state === 'merge'
          ? '自動駕駛：併入車道…'
          : this.state === 'wait'
            ? this._waitText(hint)
            : this.state === 'rescue'
              ? '自動駕駛：倒車、重新找路…'
              : this.state === 'bypass'
                ? '自動駕駛：繞過停著的車…'
                : `自動駕駛中・${hint}`;
    if (!force && text === this._badgeText) return;
    this._badgeText = text;
    this._badge.label.textContent = text;
  }
}

// ---------------------------------------------------------------------------

const NO_ENDS = new Map(); // [北台灣] 目的地附近還沒載入

/** 0～1 的平滑曲線（繞過停著的車時慢慢偏出去、再慢慢偏回來） */
function smooth(t) {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

/** 投影到車道上；點在車道盡頭之後（路口裡）時沿著最後的方向延伸，s 會大於車道長度 */
function projectBeyond(lane, px, pz) {
  const hit = projectLine(lane.line, px, pz);
  if (hit.s < lane.length - 0.01) return hit;
  const end = lane.line.at(lane.length);
  const along = (px - end.x) * end.tx + (pz - end.z) * end.tz;
  if (along <= 0) return hit;
  return { s: lane.length + along, x: end.x + end.tx * along, z: end.z + end.tz * along, tx: end.tx, tz: end.tz, d: Math.abs((px - end.x) * -end.tz + (pz - end.z) * end.tx) };
}

/** 車道上距離 s 的點和方向；超過車道盡頭就沿著最後的方向延伸 */
function pointBeyond(lane, s) {
  if (s <= lane.length) return lane.line.at(Math.max(0, s));
  const end = lane.line.at(lane.length);
  const extra = s - lane.length;
  return { x: end.x + end.tx * extra, z: end.z + end.tz * extra, tx: end.tx, tz: end.tz };
}

/** 停著的車在 (tx, tz) 方向上前後各佔多長（along）、左右各佔多寬（side）：斜停的車佔得比較多 */
function blockerReach(other, tx, tz) {
  const c = Math.abs(other.fx * tx + other.fz * tz);
  const n = Math.abs(other.fx * -tz + other.fz * tx);
  return { along: other.halfLength * c + other.halfWidth * n, side: other.halfLength * n + other.halfWidth * c };
}

/** 公尺 → 「850 公尺」「1.2 公里」 */
function formatMeters(m) {
  if (m >= 1000) return `${(m / 1000).toFixed(1)} 公里`;
  return `${Math.max(10, Math.round(m / 10) * 10)} 公尺`;
}

/** 從車道 a 開到車道 b 要怎麼轉：'straight'｜'right'｜'left'（髮夾彎也算左轉或右轉） */
function turnOf(a, b) {
  const angle = Math.atan2(a.tx1 * b.tz0 - a.tz1 * b.tx0, a.tx1 * b.tx0 + a.tz1 * b.tz0); // 往右為正（x 往東、z 往南）
  if (Math.abs(angle) < STRAIGHT) return 'straight';
  return angle > 0 ? 'right' : 'left';
}

/**
 * 下一組車道要開進哪一條：右轉進最右邊、左轉進最左邊；直走時，下一個路口要右轉就先開到最右邊，
 * 要左轉就開到最左邊，不然照原本的位置（和 NPC 一樣）。被路邊停車擋住就換到最近的另一條。
 */
function pickLane(from, group, turn, after) {
  const n = group.length;
  let k;
  if (turn === 'right') k = n - 1;
  else if (turn === 'left') k = 0;
  else if (after === 'right') k = n - 1;
  else if (after === 'left') k = 0;
  else k = from.count > 1 ? Math.round((from.k * (n - 1)) / (from.count - 1)) : Math.floor(n / 2);
  k = clamp(k, 0, n - 1);
  // 被路邊停車擋住、或轉過去會撞到房子（lane.walled）的車道：換到最近的另一條；兩種都避不開時，先避開房子
  const walled = (l) => from.walled?.has(l.index) ?? false;
  const bad = (l) => l.blocked || walled(l);
  if (bad(group[k])) {
    for (const avoid of [bad, walled]) {
      let found = -1;
      for (let d = 1; d < n && found < 0; d++) {
        if (k - d >= 0 && !avoid(group[k - d])) found = k - d;
        else if (k + d < n && !avoid(group[k + d])) found = k + d;
      }
      if (found >= 0) {
        k = found;
        break;
      }
    }
  }
  return group[k];
}

/**
 * 車道組的路網：同一段路、同一個方向的幾條車道算一組（lane.siblings），
 * 組和組之間在路口相連（不在同一條路上掉頭、只接 NPC 會開的路）。
 */
function buildGraph(network) {
  const groups = [];
  const index = new Map();
  for (const lane of network.lanes) {
    const group = lane.siblings;
    if (group && !index.has(group)) {
      index.set(group, groups.length);
      groups.push(group);
    }
  }
  const out = groups.map((group) => {
    const first = group[0];
    const node = first.to;
    const list = [];
    for (const next of node.exitGroups ?? []) {
      const lane = next[0];
      if (lane.edge === first.edge || !lane.ai) continue;
      const to = index.get(next);
      if (to === undefined) continue;
      // 穿過路口會撞到房子的路線（車流標的 lane.walled，NPC 也不走）：每條車道開過去都會撞到就不接
      if (group.every((from) => next.every((exit) => from.walled?.has(exit.index)))) continue;
      const angle = Math.atan2(first.tx1 * lane.tz0 - first.tz1 * lane.tx0, first.tx1 * lane.tx0 + first.tz1 * lane.tz0);
      const turn = Math.abs(angle) > UTURN ? 'sharp' : Math.abs(angle) < STRAIGHT ? 'straight' : angle > 0 ? 'right' : 'left';
      list.push({ to, turn, signal: Boolean(node.signalized) });
    }
    return list;
  });
  const n = groups.length;
  return {
    groups,
    index,
    out,
    core: groups.map((group) => Boolean(group[0].core)),
    blocked: groups.map((group) => group.every((lane) => lane.blocked)),
    narrow: groups.map((group) => group[0].rank <= 1 || group[0].width < 3),
    minor: groups.map((group) => (group[0].rank ?? 3) <= 2),
    cost: new Float64Array(n),
    prev: new Int32Array(n),
    heap: new MinHeap(),
  };
}

/** 點 (px, pz) 投影到折線上：{ s 沿線距離, x, z, tx, tz 方向, d 距離 } */
function projectLine(line, px, pz) {
  const { x, z, s, count } = line;
  const out = { s: 0, x: x[0], z: z[0], tx: 1, tz: 0, d: Infinity };
  let best = Infinity;
  for (let i = 0; i < count - 1; i++) {
    const ax = x[i];
    const az = z[i];
    const dx = x[i + 1] - ax;
    const dz = z[i + 1] - az;
    const l2 = dx * dx + dz * dz;
    if (l2 < 1e-9) continue;
    const t = clamp(((px - ax) * dx + (pz - az) * dz) / l2, 0, 1);
    const qx = ax + dx * t;
    const qz = az + dz * t;
    const d2 = (px - qx) * (px - qx) + (pz - qz) * (pz - qz);
    if (d2 < best) {
      best = d2;
      const l = Math.sqrt(l2);
      out.s = s[i] + l * t;
      out.x = qx;
      out.z = qz;
      out.tx = dx / l;
      out.tz = dz / l;
    }
  }
  out.d = Math.sqrt(best);
  return out;
}

/** 最小堆積（Dijkstra 用）：pop() 回傳值，lastKey 是它的距離 */
class MinHeap {
  constructor() {
    this.keys = [];
    this.values = [];
    this.lastKey = 0;
  }

  get size() {
    return this.keys.length;
  }

  clear() {
    this.keys.length = 0;
    this.values.length = 0;
  }

  push(key, value) {
    const keys = this.keys;
    const values = this.values;
    let i = keys.length;
    keys.push(key);
    values.push(value);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= key) break;
      keys[i] = keys[parent];
      values[i] = values[parent];
      i = parent;
    }
    keys[i] = key;
    values[i] = value;
  }

  pop() {
    const keys = this.keys;
    const values = this.values;
    const topKey = keys[0];
    const topValue = values[0];
    const lastKey = keys.pop();
    const lastValue = values.pop();
    const n = keys.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= n) break;
        if (child + 1 < n && keys[child + 1] < keys[child]) child++;
        if (keys[child] >= lastKey) break;
        keys[i] = keys[child];
        values[i] = values[child];
        i = child;
      }
      keys[i] = lastKey;
      values[i] = lastValue;
    }
    this.lastKey = topKey;
    return topValue;
  }
}
