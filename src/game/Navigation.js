import { planRoute, routeLength } from '../ui/Minimap.js';
import { clamp, wrapAngle } from '../utils/math.js';
import { RegionRouter } from '../world/region/RegionRouter.js';
import '../ui/bigmap.css';

/**
 * 導航（GPS）：在全螢幕地圖（M）選一個地點後，沿著道路規劃路線，畫在小地圖和全螢幕地圖上，
 * 小地圖上方顯示「120 公尺後右轉」。
 *
 * - 真實地圖（信義區）：在 OpenStreetMap 道路網上找最短路線；開車時照單行道的方向、優先走車頭的方向，走路時不用管。
 * - 北台灣（信義區外面）：起點或終點在信義區外面時改用整個北台灣的路網（RegionRouter.js），會走國道、快速道路、隧道。
 * - 棋盤城市：沿著棋盤式道路（和任務的 GPS 一樣，最多轉兩次彎）。
 * - 走過的路會被剪掉；偏離路線太遠會自動重新規劃；上下車也會重新規劃（單行道規則不同）。
 * - 到了目的地附近會顯示「已抵達」並結束導航。
 */

const UPDATE_INTERVAL = 0.2; // 每秒檢查 5 次
const ARRIVE_FOOT = 10; // 走路：離目的地幾公尺算到了
const ARRIVE_DRIVE = 24; // 開車：開到門口前面的路上就算到了
const OFF_ROUTE = 30; // 離路線超過幾公尺算偏離路線
const OFF_ROUTE_TIME = 1.5; // 偏離多久才重新規劃（秒）
const REROUTE_GAP = 4; // 兩次重新規劃至少隔幾秒
const FOLLOW_MOVE = 15; // 會動的目的地（自己的車）移動超過幾公尺就重新規劃
const SEARCH_AHEAD = 220; // 找「現在走到路線的哪裡」時只看前面這麼遠（路線繞回來時才不會跳過一段）
const TURN_ANGLE = (40 * Math.PI) / 180; // 轉角超過這個角度才提示左轉／右轉
const UTURN_ANGLE = (150 * Math.PI) / 180;
const TURN_LOOK = 12; // 判斷轉彎時，轉角前後各看幾公尺
const CELL = 40; // 找最近道路用的格子大小（公尺）
const UTURN_COST = 250; // 開車時，一開始就要迴轉的路線多算這麼多公尺（優先往車頭的方向走）
const START_SLACK = 40; // 起點附近幾公尺內的路都考慮
const END_SLACK = 25; // 目的地附近幾公尺內的路都考慮（分隔島兩邊的車道是兩條路）
const SIDE_COST = 3; // 路離目的地每遠 1 公尺，多算幾公尺（優先停在門口那一側）

export const NAV_COLOR = '#38b6ff';

/** 距離的文字：350 公尺、1.2 公里 */
export function formatDistance(meters) {
  if (meters < 1000) return `${Math.max(10, Math.round(meters / 10) * 10)} 公尺`;
  return `${(meters / 1000).toFixed(1)} 公里`;
}

export class Navigation {
  /**
   * game 需要：world（graph 或 layout）、minimap、hud、audio、mode、vehicle、_worldPosition()
   */
  constructor(game) {
    this.game = game;
    this.target = null; // { x, z, name, key?, color?, icon?, follow? }
    this.route = null; // 畫在地圖上的路線 [[x, z], ...]（從玩家到目的地）
    this.remaining = 0; // 剩下的距離（公尺）
    this.instruction = null; // { text, arrow }
    this._path = null; // 還沒走完的道路路線（從玩家投影到路線上的點開始）
    this._driving = false;
    this._timer = 0;
    this._off = 0;
    this._sinceReplan = 0;
    const graph = game.world.graph;
    this._router = graph ? new GraphRouter(graph) : new GridRouter(game.world.layout);
    this.wide = game.world.region ? new RegionRouter(game.world.region) : null; // [北台灣] 整個北台灣的路網（用到才下載）
    const doors = game.world.region?.doors;
    if (doors) doors.roadAt = (x, z) => (this.wide.ready ? this.wide.roadName(x, z) : undefined); // 外面的店名、地址用的路名
    this._waiting = false; // [北台灣] 目的地設好了，還在等路網下載
    this._panel = buildPanel();
    this.planner = null; // [自動駕駛] 自動駕駛中：路線改用車子要開的路（Autopilot.js 設定；回傳 null 就照原本的方法規劃）
  }

  get active() {
    return this.target !== null;
  }

  /** [打工] 路線規劃（GraphRouter 或 GridRouter）：打工找路邊、算路線長度用 */
  get router() {
    return this._router;
  }

  /** 預覽：從現在的位置到 (x, z) 的路線 { path, length }；找不到回傳 null（不會開始導航） */
  preview(x, z) {
    const path = this._planFromPlayer(x, z);
    return path ? { path, length: routeLength(path) } : null;
  }

  /** (x, z) 旁邊的路名（真實地圖才有）；沒有就回傳 null */
  roadNameAt(x, z) {
    if (this.wide && !this.game.world.region.inCore(x, z)) return this.wide.roadName(x, z); // [北台灣]
    return this._router.roadName ? this._router.roadName(x, z) : null;
  }

  // ---------- [北台灣] 整個北台灣的路網 ----------

  /** 目的地設好了，還在等路網下載 */
  get waiting() {
    return this._waiting;
  }

  /** 從玩家的位置到 (x, z) 要不要用整個北台灣的路網：有一頭在信義區外面，或車子在高架道路上、隧道裡 */
  _needsWide(p, x, z) {
    if (!this.wide) return false;
    const { region } = this.game.world;
    return !region.inCore(p.x, p.z) || !region.inCore(x, z) || this.level() !== 0;
  }

  /** 玩家的車在哪一層：1 在高架道路、橋上，-1 在隧道、地下道裡，0 在地面 */
  level() {
    const game = this.game;
    const { region } = game.world;
    const car = game.mode === 'driving' && !game.interiors?.active ? game.vehicle : null;
    if (!region?.ready || !car) return 0;
    const { x, y, z } = car.position;
    if (region.tunnels.tubeAt(x, y + 0.5, z) !== null) return -1;
    const above = y - region.terrainAt(x, z);
    return above > 2.5 ? 1 : above < -2 ? -1 : 0;
  }

  /** 要到 (x, z)，但是路網還沒下載好：開始下載，回傳 Promise（好了是 true）；已經可以規劃路線就回傳 null */
  loadFor(x, z) {
    const p = this.game._worldPosition();
    const { region } = this.game.world;
    if (!this.wide || this.wide.ready || (region.inCore(p.x, p.z) && region.inCore(x, z))) return null;
    this.wide.retry(); // 上次沒有下載成功：再試一次
    return this.wide.available ? this.wide.load() : null;
  }

  /**
   * 開始導航到 target：{ x, z, name, key?, color?, icon?, follow? }
   * follow()（選用）回傳目的地目前的位置（例如自己的車），會跟著更新。
   * [打工] job: true：打工的目的地，到了也不會自己結束（由打工決定）；quiet: true：開始時不顯示提示、不響提示音。
   * 找不到路線時回傳 false。
   */
  setTarget(target) {
    const loading = this.loadFor(target.x, target.z);
    if (loading) return this._setLater(target, loading); // [北台灣]
    this._waiting = false;
    const path = this._planFromPlayer(target.x, target.z);
    if (!path) {
      this.game.hud.showToast('找不到可以到那裡的路線', 2200);
      return false;
    }
    this.target = { ...target };
    this._path = path;
    this._driving = this.game.mode === 'driving';
    this._timer = 0;
    this._off = 0;
    this._sinceReplan = 0;
    this._refresh(this.game._worldPosition());
    if (target.quiet) return true; // [打工] 打工自己會說要去哪裡
    this.game.hud.showToast(`導航：${target.name}（${formatDistance(this.remaining)}）`, 2400);
    this.game.audio?.chime('start');
    return true;
  }

  /** [北台灣] 路網還在下載：目的地先標出來，下載好了再規劃路線 */
  _setLater(target, loading) {
    const p = this.game._worldPosition();
    const mine = { ...target };
    this.target = mine;
    this._waiting = true;
    this._driving = this.game.mode === 'driving';
    this._path = [[p.x, p.z], [target.x, target.z]];
    this._refresh(p);
    loading.then((ok) => {
      if (this.target !== mine) return; // 等的時候取消了、換了別的目的地
      this._waiting = false;
      if (!ok) this.clear('北台灣的道路資料下載失敗，檢查網路後再試一次');
      else if (!this.setTarget(mine)) this.clear();
    });
    return true;
  }

  /** 結束導航；message 有值就顯示（例如「已抵達」） */
  clear(message = null) {
    if (!this.target) return;
    this.target = null;
    this._waiting = false;
    this.route = null;
    this._path = null;
    this.instruction = null;
    this.remaining = 0;
    const minimap = this.game.minimap;
    minimap.navRoute = null;
    minimap.navTarget = null;
    this._panel.root.hidden = true;
    if (message) this.game.hud.showToast(message, 2600);
  }

  /** [自動駕駛] 照現在的位置重新規劃路線（不顯示提示、不響提示音）：自動駕駛開始、結束、換路線時用 */
  reroute() {
    if (this.target && !this._waiting) this._replan(this.game._worldPosition(), this.game.mode === 'driving');
  }

  /** 每格畫面呼叫 */
  update(dt) {
    if (!this.target || this._waiting) return;
    this._sinceReplan += dt;
    this._timer -= dt;
    if (this._timer > 0) return;
    const step = UPDATE_INTERVAL - this._timer;
    this._timer = UPDATE_INTERVAL;

    const game = this.game;
    const target = this.target;
    const p = game._worldPosition();
    const driving = game.mode === 'driving';
    if (target.follow) {
      const q = target.follow();
      if (q) {
        target.x = q.x;
        target.z = q.z;
      }
    }

    // 到了
    if (!target.job && Math.hypot(target.x - p.x, target.z - p.z) < (driving ? ARRIVE_DRIVE : ARRIVE_FOOT)) { // [打工] 打工的目的地由打工自己結束
      this.clear(`已抵達：${target.name}`);
      game.audio?.chime('success');
      return;
    }

    // 上下車：開車要照單行道，走路不用 → 重新規劃
    if (driving !== this._driving) {
      this._replan(p, driving);
      return;
    }

    // 目的地會動（例如自己的車）：移動太多就重新規劃
    const end = this._path[this._path.length - 1];
    if (Math.hypot(end[0] - target.x, end[1] - target.z) > FOLLOW_MOVE && this._sinceReplan > REROUTE_GAP) {
      this._replan(p, driving);
      return;
    }

    const near = closestOnPath(this._path, p.x, p.z, SEARCH_AHEAD);
    if (near.distance > OFF_ROUTE) {
      this._off += step;
      if (this._off > OFF_ROUTE_TIME && this._sinceReplan > REROUTE_GAP) {
        this._replan(p, driving);
        game.hud.showToast('偏離路線，重新規劃', 1600);
        return;
      }
    } else {
      this._off = 0;
      // 剪掉走過的部分
      if (near.index > 0 || near.t > 0) {
        const { marked } = this._path;
        this._path = [[near.x, near.z], ...this._path.slice(near.index + 1)];
        this._path.marked = marked;
      }
    }
    this._refresh(p);
  }

  // ---------- 內部 ----------

  /** 從玩家現在的位置規劃到 (x, z)；開車時照單行道、優先往車頭方向 */
  _planFromPlayer(x, z) {
    const custom = this.planner?.(x, z); // [自動駕駛] 自動駕駛中：照車子要開的路線
    if (custom) return custom;
    const game = this.game;
    const p = game._worldPosition();
    const driving = game.mode === 'driving';
    const car = driving && !game.interiors?.active ? game.vehicle : null;
    const forward = car ? { x: car.fx, z: car.fz } : null;
    if (this._needsWide(p, x, z)) {
      // [北台灣] 整個北台灣的路網（還沒下載好、兩頭都在信義區裡面的話，先用信義區的）
      const path = this.planWide(p, x, z, { driving, forward });
      const { region } = game.world;
      if (path || !region.inCore(p.x, p.z) || !region.inCore(x, z)) return path;
      if (!this.wide.ready) this.wide.load();
    }
    let path = this._router.route(p.x, p.z, x, z, driving, forward);
    if (!path && driving) {
      // 照單行道開不到（例如單行道的死巷）：改用不管單行道的路線，至少知道往哪裡走
      path = this._router.route(p.x, p.z, x, z, false, null);
      if (path) path.ignoresOneway = true;
    }
    return path && path.length >= 2 ? path : null;
  }

  /** [北台灣] 用整個北台灣的路網規劃；開車照單行道開不到的話，不管單行道再試一次 */
  planWide(p, x, z, { driving, forward = null }) {
    if (!this.wide?.ready) return null;
    const scooter = driving && this.game.vehicle?.spec?.kind === 'scooter';
    let path = this.wide.route(p.x, p.z, x, z, { driving, forward, level: this.level(), scooter });
    if (!path && driving) {
      path = this.wide.route(p.x, p.z, x, z, { driving: false });
      if (path) path.ignoresOneway = true;
    }
    if (path) path.marked = true; // 轉彎提示已經標在路口的點上
    return path;
  }

  _replan(p, driving) {
    const path = this._planFromPlayer(this.target.x, this.target.z);
    this._sinceReplan = 0;
    this._off = 0;
    this._driving = driving;
    if (!path) return; // 暫時找不到：保留舊路線，等一下再試
    this._path = path;
    this._refresh(p);
  }

  /** 從玩家目前的位置接上路線，更新小地圖、剩餘距離、轉彎提示 */
  _refresh(p) {
    const route = [[p.x, p.z]];
    for (const point of this._path) {
      const last = route[route.length - 1];
      if (Math.abs(point[0] - last[0]) + Math.abs(point[1] - last[1]) > 0.3) route.push(point);
    }
    if (route.length < 2) route.push([this.target.x, this.target.z]);
    this.route = route;
    this.remaining = routeLength(route);
    const minimap = this.game.minimap;
    minimap.navRoute = route;
    minimap.navTarget = { x: this.target.x, z: this.target.z };
    this.instruction = this._waiting ? { arrow: '…', text: '正在載入北台灣的道路' } : nextInstruction(this._path, this.remaining); // [北台灣]
    // 開車時路線在車子後面：先迴轉
    const game = this.game;
    const car = game.mode === 'driving' && !game.interiors?.active ? game.vehicle : null;
    const dir = car && !this._waiting ? startDirection(this._path, 15) : null;
    if (dir && dir.x * car.fx + dir.z * car.fz < -0.5) this.instruction = { arrow: '↶', text: '請迴轉' };
    const { root, arrow, main, sub } = this._panel;
    root.hidden = false;
    arrow.textContent = this.instruction.arrow;
    main.textContent = this.instruction.text;
    sub.textContent = `${this.target.name}・剩 ${formatDistance(this.remaining)}`;
  }
}

/** 接下來的轉彎提示：{ text, arrow } */
function nextInstruction(path, remaining) {
  const n = path.length;
  const cum = new Float64Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  const total = cum[n - 1];
  const { marked } = path;
  for (let i = 1; i < n - 1; i++) {
    const s = cum[i];
    if (s < 8) continue; // 已經在轉了，或只是從路邊接到路中間（停在路邊的車）
    // [北台灣] 整個北台灣的路線：要轉彎、靠邊的路口已經標好了（彎彎曲曲的山路不會一直說要轉彎）
    if (marked && total - s >= 30) {
      const mark = path[i][3];
      if (!mark) continue;
      if (s > 3000) return { arrow: '↑', text: `直走 ${formatDistance(s)}` };
      return { arrow: mark.arrow, text: s < 20 ? `現在${mark.say}` : `${formatDistance(s)}後${mark.say}` };
    }
    if (s > 3000 && !marked) break;
    const a = pointAt(path, cum, s - TURN_LOOK);
    const b = pointAt(path, cum, s + TURN_LOOK);
    const v = path[i];
    // 方向角：0 是北（-z），往東轉是正的 → 轉角是正的就是右轉
    const h1 = Math.atan2(v[0] - a[0], -(v[1] - a[1]));
    const h2 = Math.atan2(b[0] - v[0], -(b[1] - v[1]));
    const turn = wrapAngle(h2 - h1);
    if (Math.abs(turn) < TURN_ANGLE) continue;
    const right = turn > 0;
    // 最後一個轉角（從馬路轉進目的地門口）：目的地在左邊／右邊
    if (total - s < 30) return { arrow: '◎', text: `${formatDistance(s)}後，目的地在${right ? '右' : '左'}邊` };
    const uturn = Math.abs(turn) > UTURN_ANGLE;
    const name = uturn ? '迴轉' : right ? '右轉' : '左轉';
    const arrow = uturn ? '↶' : right ? '↱' : '↰';
    return { arrow, text: s < 20 ? `現在${name}` : `${formatDistance(s)}後${name}` };
  }
  return { arrow: '↑', text: `直走 ${formatDistance(remaining)}` };
}

/** 路線一開始（前 distance 公尺）的方向（單位向量）；路線太短回傳 null */
function startDirection(path, distance) {
  const n = path.length;
  const cum = new Float64Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
  if (cum[n - 1] < 3) return null;
  const q = pointAt(path, cum, Math.min(distance, cum[n - 1]));
  const dx = q[0] - path[0][0];
  const dz = q[1] - path[0][1];
  const length = Math.hypot(dx, dz);
  return length > 1 ? { x: dx / length, z: dz / length } : null;
}

/** 路線上離起點 s 公尺的位置 */
function pointAt(path, cum, s) {
  const n = path.length;
  if (s <= 0) return path[0];
  if (s >= cum[n - 1]) return path[n - 1];
  let i = 1;
  while (i < n - 1 && cum[i] < s) i++;
  const t = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
  return [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t];
}

/** 路線上離 (x, z) 最近的點（只看前面 ahead 公尺）：{ index, t, x, z, distance } */
function closestOnPath(path, x, z, ahead) {
  const best = { index: 0, t: 0, x: path[0][0], z: path[0][1], distance: Math.hypot(x - path[0][0], z - path[0][1]) };
  let walked = 0;
  for (let i = 0; i < path.length - 1 && walked < ahead; i++) {
    const [ax, az] = path[i];
    const [bx, bz] = path[i + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const length2 = dx * dx + dz * dz;
    walked += Math.sqrt(length2);
    const t = length2 > 1e-6 ? clamp(((x - ax) * dx + (z - az) * dz) / length2, 0, 1) : 0;
    const qx = ax + dx * t;
    const qz = az + dz * t;
    const d = Math.hypot(x - qx, z - qz);
    if (d < best.distance) {
      best.index = i;
      best.t = t;
      best.x = qx;
      best.z = qz;
      best.distance = d;
    }
  }
  return best;
}

/** 小地圖上方的導航提示 */
function buildPanel() {
  const root = document.createElement('div');
  root.className = 'nav-panel';
  root.hidden = true;
  const arrow = document.createElement('div');
  arrow.className = 'nav-panel-arrow';
  const text = document.createElement('div');
  text.className = 'nav-panel-text';
  const main = document.createElement('div');
  main.className = 'nav-panel-main';
  const sub = document.createElement('div');
  sub.className = 'nav-panel-sub';
  text.append(main, sub);
  root.append(arrow, text);
  (document.getElementById('hud') ?? document.body).appendChild(root);
  return { root, arrow, main, sub };
}

// ---------------------------------------------------------------------------
// 路線規劃

/** 棋盤城市：沿著棋盤式道路（最多轉兩次彎），和任務的 GPS 一樣 */
class GridRouter {
  constructor(layout) {
    this.layout = layout;
  }

  route(fx, fz, tx, tz) {
    return planRoute(this.layout, fx, fz, tx, tz);
  }
}

/**
 * 真實道路網：路口是節點、路段是邊，用 Dijkstra 找最短路線。
 * 起點和終點先投影到最近的路段上；開車時單行道只能從 a 開到 b（RoadGraph 已經把反向的單行道轉過來了）。
 */
class GraphRouter {
  constructor(graph) {
    this.count = graph.junctions.length;
    this.out = Array.from({ length: this.count }, () => []);
    this.grid = new Map();
    for (const edge of graph.edges) {
      if (!edge.line || edge.length < 0.5) continue;
      this.out[edge.a.id].push({ edge, forward: true, to: edge.b.id });
      this.out[edge.b.id].push({ edge, forward: false, to: edge.a.id });
      const { x, z, count } = edge.line;
      for (let i = 0; i < count - 1; i++) {
        const x0 = Math.floor(Math.min(x[i], x[i + 1]) / CELL);
        const x1 = Math.floor(Math.max(x[i], x[i + 1]) / CELL);
        const z0 = Math.floor(Math.min(z[i], z[i + 1]) / CELL);
        const z1 = Math.floor(Math.max(z[i], z[i + 1]) / CELL);
        for (let cx = x0; cx <= x1; cx++) {
          for (let cz = z0; cz <= z1; cz++) {
            const key = cellKey(cx, cz);
            let list = this.grid.get(key);
            if (!list) this.grid.set(key, (list = []));
            list.push(edge, i);
          }
        }
      }
    }
    // 主路網：連在一起最大的那一塊（有幾小段高架道路、停車場車道沒有接到別的路）
    const component = new Int32Array(this.count).fill(-1);
    let largest = -1;
    let largestSize = 0;
    for (let s = 0, id = 0; s < this.count; s++) {
      if (component[s] >= 0) continue;
      let size = 0;
      const stack = [s];
      component[s] = id;
      while (stack.length > 0) {
        const j = stack.pop();
        size++;
        for (const link of this.out[j]) {
          if (component[link.to] >= 0) continue;
          component[link.to] = id;
          stack.push(link.to);
        }
      }
      if (size > largestSize) {
        largestSize = size;
        largest = id;
      }
      id++;
    }
    this.inMain = (edge) => component[edge.a.id] === largest;
  }

  /** 離 (px, pz) 最近的路段：{ edge, s, x, z, distance }；filter（選用）只找符合的路段 */
  nearest(px, pz, maxDistance = 600, filter = null) {
    const cx = Math.floor(px / CELL);
    const cz = Math.floor(pz / CELL);
    const rings = Math.ceil(maxDistance / CELL);
    let best = null;
    for (let r = 0; r <= rings; r++) {
      for (let ix = cx - r; ix <= cx + r; ix++) {
        for (let iz = cz - r; iz <= cz + r; iz++) {
          if (Math.max(Math.abs(ix - cx), Math.abs(iz - cz)) !== r) continue;
          const list = this.grid.get(cellKey(ix, iz));
          if (!list) continue;
          for (let k = 0; k < list.length; k += 2) {
            if (filter && !filter(list[k])) continue;
            const hit = project(list[k], list[k + 1], px, pz);
            if (!best || hit.distance < best.distance) best = hit;
          }
        }
      }
      // 外面一圈的格子離這裡至少 r 格遠：已經找到更近的就不用再找
      if (best && best.distance <= r * CELL) break;
    }
    return best && best.distance <= maxDistance ? best : null;
  }

  /** 離 (px, pz) 不比最近的路遠 slack 公尺以上的所有路段（每條路段取最近的點），近的在前 */
  nearestAll(px, pz, slack) {
    const first = this.nearest(px, pz);
    if (!first) return [];
    const limit = first.distance + slack;
    const reach = Math.ceil(limit / CELL);
    const cx = Math.floor(px / CELL);
    const cz = Math.floor(pz / CELL);
    const byEdge = new Map();
    for (let ix = cx - reach; ix <= cx + reach; ix++) {
      for (let iz = cz - reach; iz <= cz + reach; iz++) {
        const list = this.grid.get(cellKey(ix, iz));
        if (!list) continue;
        for (let k = 0; k < list.length; k += 2) {
          const hit = project(list[k], list[k + 1], px, pz);
          if (hit.distance > limit) continue;
          const old = byEdge.get(hit.edge);
          if (!old || hit.distance < old.distance) byEdge.set(hit.edge, hit);
        }
      }
    }
    return [...byEdge.values()].sort((a, b) => a.distance - b.distance).slice(0, 8);
  }

  /** 起點／終點可以用的路段：附近的幾條路；都沒有接到主路網時，再加上最近的主路網道路 */
  candidates(x, z, slack) {
    const list = this.nearestAll(x, z, slack);
    if (!list.some((hit) => this.inMain(hit.edge))) {
      const main = this.nearest(x, z, 600, this.inMain);
      if (main) list.push(main);
    }
    return list;
  }

  /** (x, z) 旁邊的路名 */
  roadName(x, z) {
    // 最近的路常常是沒有名字的小巷、停車場車道：往外多找一點有名字的路
    for (const hit of this.nearestAll(x, z, 45)) {
      if (hit.distance > 70) break;
      if (hit.edge.name) return hit.edge.name;
    }
    return null;
  }

  /** 從 (fx, fz) 到 (tx, tz) 的路線 [[x, z], ...]；forward 是車頭方向（開車時，優先往前開、不要一開始就迴轉） */
  route(fx, fz, tx, tz, driving, forward = null) {
    // 起點、終點附近的幾條路都試（最近的那條可能是沒接到別條路的停車場車道、高架道路）
    const starts = this.candidates(fx, fz, START_SLACK);
    const ends = this.candidates(tx, tz, END_SLACK);
    if (starts.length === 0 || ends.length === 0) return null;
    const canGoBack = (edge) => !driving || !edge.oneway;

    // 起點在路段上：往 b 走或往 a 走（和車頭方向相反的那邊要先迴轉，多算一點）；離起點遠的路也多算一點
    const origins = starts.map((from) => {
      const offset = from.distance * SIDE_COST;
      let ahead = offset;
      let back = offset;
      if (forward) {
        const t = from.edge.line.at(from.s);
        const dot = forward.x * t.tx + forward.z * t.tz;
        if (dot < -0.35) ahead += UTURN_COST;
        else if (dot > 0.35) back += UTURN_COST;
      }
      return { from, ahead, back };
    });

    const dist = new Float64Array(this.count).fill(Infinity);
    const prev = new Array(this.count);
    const heap = new MinHeap();
    const relax = (j, d, step) => {
      if (d >= dist[j]) return;
      dist[j] = d;
      prev[j] = step;
      heap.push(d, j);
    };
    for (const { from, ahead, back } of origins) {
      const edge = from.edge;
      relax(edge.b.id, edge.length - from.s + ahead, { from: -1, edge, forward: true, start: from });
      if (canGoBack(edge)) relax(edge.a.id, from.s + back, { from: -1, edge, forward: false, start: from });
    }
    while (heap.size > 0) {
      const j = heap.pop();
      const d = heap.lastKey;
      if (d > dist[j]) continue;
      for (const link of this.out[j]) {
        if (!link.forward && !canGoBack(link.edge)) continue;
        relax(link.to, d + link.edge.length, { from: j, edge: link.edge, forward: link.forward });
      }
    }

    // 終點：附近幾條路都試，從哪一頭進去最近（離目的地遠的路多算一點）
    let best = null;
    const consider = (cost, option) => {
      if (Number.isFinite(cost) && (!best || cost < best.cost)) best = { cost, ...option };
    };
    for (const to of ends) {
      const eb = to.edge;
      const side = to.distance * SIDE_COST;
      consider(dist[eb.a.id] + to.s + side, { to, end: eb.a.id, forward: true });
      if (canGoBack(eb)) consider(dist[eb.b.id] + (eb.length - to.s) + side, { to, end: eb.b.id, forward: false });
      // 起點和終點在同一段路上：直接沿著這段路走
      for (const { from, ahead, back } of origins) {
        if (from.edge !== eb) continue;
        const onward = to.s >= from.s;
        if (onward || canGoBack(eb)) consider(Math.abs(to.s - from.s) + (onward ? ahead : back) + side, { to, direct: from });
      }
    }
    if (!best) return null;

    const points = [[fx, fz]];
    if (best.direct) appendLine(points, best.direct.edge.line.slice(best.direct.s, best.to.s));
    else {
      const steps = [];
      for (let j = best.end; j >= 0; ) {
        const step = prev[j];
        steps.push(step);
        j = step.from;
      }
      steps.reverse();
      const from = steps[0].start;
      appendLine(points, from.edge.line.slice(from.s, steps[0].forward ? from.edge.length : 0));
      for (let k = 1; k < steps.length; k++) appendLine(points, steps[k].edge.line, steps[k].forward);
      const eb = best.to.edge;
      appendLine(points, best.forward ? eb.line.slice(0, best.to.s) : eb.line.slice(eb.length, best.to.s));
    }
    points.push([tx, tz]);
    // 去掉重複的點
    const clean = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const last = clean[clean.length - 1];
      if (Math.abs(points[i][0] - last[0]) + Math.abs(points[i][1] - last[1]) > 0.3) clean.push(points[i]);
    }
    return clean;
  }
}

const cellKey = (cx, cz) => (cx + 4096) * 8192 + (cz + 4096);

/** 點 (px, pz) 投影到路段 edge 的第 i 小段：{ edge, s, x, z, distance } */
function project(edge, i, px, pz) {
  const { x, z, s } = edge.line;
  const dx = x[i + 1] - x[i];
  const dz = z[i + 1] - z[i];
  const length2 = dx * dx + dz * dz;
  const t = length2 > 1e-6 ? clamp(((px - x[i]) * dx + (pz - z[i]) * dz) / length2, 0, 1) : 0;
  const qx = x[i] + dx * t;
  const qz = z[i] + dz * t;
  return { edge, s: s[i] + (s[i + 1] - s[i]) * t, x: qx, z: qz, distance: Math.hypot(px - qx, pz - qz) };
}

function appendLine(points, line, forward = true) {
  const n = line.count;
  for (let k = 0; k < n; k++) {
    const i = forward ? k : n - 1 - k;
    points.push([line.x[i], line.z[i]]);
  }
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
