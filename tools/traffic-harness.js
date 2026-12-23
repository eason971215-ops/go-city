/**
 * 開發用測試小工具（不會被打包進遊戲）：量 NPC 車流的車禍、卡住、司機放棄開車的次數，
 * 以及晚上畫一格畫面要多久（效能）。改車流程式前後用同樣的方法量，才比得出差別。
 *
 * 用法（開發伺服器開著時，在測試分頁 `?save=memory` 的主控台）：
 *   const t = await import('/tools/traffic-harness.js');
 *   await t.setup();                              // 等載入、存檔改到記憶體、停掉自動迴圈、開始遊戲
 *   const r = t.measure({ x: -240, z: -840 });   // 在這附近跑 30 秒熱身 + 240 秒車流，回傳統計
 *   t.suite();                                   // 固定的幾個地點一起量
 *
 * 玩家站在附近的人行道上（不擋車），鏡頭不動。車流的亂數每次重新設定（同一個地點起始狀態一樣）。
 */
import { createRandom } from '/src/utils/random.js';
import { RoadArea } from '/src/world/xinyi/RoadWidening.js';

let roadArea = null;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// 讓出主執行緒一下：用 MessageChannel，不用 setTimeout（Browser 窗格藏起來超過 5 分鐘時，
// 瀏覽器會把背景分頁的 setTimeout 延到一分鐘才跑一次，一個地點要跑一個多小時）
const _channel = new MessageChannel();
const _pending = [];
_channel.port1.onmessage = () => _pending.shift()?.();
const yieldNow = () => new Promise((resolve) => { _pending.push(resolve); _channel.port2.postMessage(0); });
export const game = () => window.__GO_CITY__;

/** 固定的測試地點：家附近、101、市府路、基隆路、忠孝東路的窄巷、松仁路、吳興街 */
export const SPOTS = [
  { name: '出生點（市府路、101）', x: -160, z: 162 },
  { name: '忠孝東路四段559巷（窄巷）', x: -240, z: -840 },
  { name: '基隆路一段（分隔島）', x: -231, z: -549 },
  { name: '松仁路、信義路五段', x: 243, z: 150 },
  { name: '家附近（松智路）', x: -14, z: 381 },
  { name: '吳興街住宅區', x: 120, z: 700 },
];

/** 自動駕駛測試時看到 NPC 塞死的三個地方（radius：附近幾公尺內的車算進 near 統計） */
export const JAM_SPOTS = [
  { name: '基隆路一段380巷（路邊停車擋住車道）', x: -605, z: -6, radius: 50 },
  { name: '信義路四段 × 光復南路473巷11弄（緊鄰大路口）', x: -691, z: 150, radius: 40 },
  { name: '莊敬路 × 莊敬路325巷', x: -245, z: 715, radius: 45 },
  { name: '松智路 × 松智路31巷（家門口）', x: -57, z: 380, radius: 45 },
];

export async function ready(timeout = 60000) {
  const start = performance.now();
  while (performance.now() - start < timeout) {
    const g = game();
    if (g?.input && g.traffic && g.vehicles?.cars?.length) return g;
    await wait(250);
  }
  throw new Error('遊戲沒有在時間內載入');
}

export async function setup() {
  const g = await ready();
  const data = new Map();
  g.save.storage = {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
  g.renderer.setAnimationLoop(null);
  if (!g.playing) g._requestPlay();
  for (let i = 0; i < 20 && !g.playing; i++) await wait(100);
  if (!g.playing) g._setPlaying(true);
  install(g);
  return g;
}

/** 掛上計數器（只掛一次） */
export function install(g = game()) {
  if (g.__trafficHarness) return g.__trafficHarness;
  const state = { on: false, hits: [], pairs: new Map(), releases: [], removals: [], readopts: 0, respawns: 0, blockedEntries: [] };
  g.__trafficHarness = state;
  // 下面包起來的方法每次都呼叫「現在」的 prototype 上的版本（測試時可以把 g.traffic 的 prototype 換成改過的版本）
  const call = (obj, name, args) => Object.getPrototypeOf(obj)[name].apply(obj, args);
  // 開進被路邊停車擋住的車道（lane.blocked）：記下來
  {
    const tr = g.traffic;
    // 用 function 和 this：自動駕駛的「分身」（Object.create(traffic)，道路網換成照路線選）也會呼叫到這裡，
    // 要用分身自己的道路網排路徑；以前固定用 tr，自動駕駛在測試時會變成照 NPC 的選法亂開
    tr._plan = function (...args) {
      const [ai, lane, x, z] = args;
      const out = Object.getPrototypeOf(tr)._plan.apply(this, args); // 「現在」的 prototype（見上面的 call）
      if (state.on && lane?.blocked && lane.line) state.blockedEntries.push({ lane: lane.index, road: lane.edge?.name || `#${lane.edge?.id}`, x: Math.round(x), z: Math.round(z), t: +g.clock.toFixed(1), core: lane.core });
      return out;
    };
  }
  const vs = g.vehicles;
  const resolve = vs._resolvePair.bind(vs);
  vs._resolvePair = (a, b, hit) => {
    if (state.on && (a.ai || b.ai) && a !== g.vehicle && b !== g.vehicle) {
      const rel = Math.hypot(a.vx - b.vx, a.vz - b.vz);
      if (rel > 1) {
        const key = a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`;
        const last = state.pairs.get(key);
        if (last === undefined || g.clock - last > 3) state.hits.push(describeHit(g, a, b, hit, rel));
        state.pairs.set(key, g.clock);
      }
    }
    return resolve(a, b, hit);
  };
  const tr = g.traffic;
  tr.release = (car, lost = false) => {
    if (state.on && lost && car.ai && car !== g.vehicle) {
      const ai = car.ai;
      state.releases.push({ x: Math.round(car.position.x), z: Math.round(car.position.z), t: +g.clock.toFixed(1), kind: car.spec.kind, impact: +car.impact.toFixed(1), road: ai.lane?.edge?.name || `#${ai.lane?.edge?.id}`, turn: ai.turn, inTurn: ai.s > ai.turnStartS && ai.s < ai.turnEndS });
    }
    return call(tr, 'release', [car, lost]);
  };
  tr._readopt = (car) => {
    const ok = call(tr, '_readopt', [car]);
    if (ok && state.on) state.readopts++;
    return ok;
  };
  const spawn = (...args) => call(tr, '_spawn', args);
  tr._spawn = (car, focus, min, max, hidden) => {
    if (state.on && hidden) {
      state.respawns++;
      const stuck = car.ai ? car.ai.stuck : 0;
      const still = car.ai?.still ?? 0; // 新版車流：停著不動太久也會移走，一樣算「移走」
      if (car.lost || stuck > 30 || still > 40) state.removals.push({ x: Math.round(car.position.x), z: Math.round(car.position.z), t: +g.clock.toFixed(1), lost: Boolean(car.lost), stuck: +stuck.toFixed(1), still: +still.toFixed(1), kind: car.spec.kind });
    }
    return spawn(car, focus, min, max, hidden);
  };
  return state;
}

/** 一次碰撞的說明：位置、相對速度、兩台車在做什麼、最近的路口 */
function describeHit(g, a, b, hit, rel) {
  const who = (car) => {
    const ai = car.ai;
    return {
      id: car.id,
      kind: car.spec.kind,
      pool: car.pool,
      v: +car.forwardSpeed.toFixed(1),
      ai: Boolean(ai),
      lost: Boolean(car.lost),
      turn: ai?.turn ?? null,
      inTurn: ai ? ai.s > ai.turnStartS - 1 && ai.s < ai.turnEndS + 1 : false,
      unstick: ai ? ai.unstick > 0 : false,
      road: ai?.lane?.edge?.name || (ai ? `#${ai.lane?.edge?.id}` : null),
      laneW: ai?.lane?.width != null ? +ai.lane.width.toFixed(2) : null, // 棋盤城市的車道沒有這些欄位
      k: ai?.lane?.k != null ? `${ai.lane.k + 1}/${ai.lane.count}` : null,
      // 真實地圖：在哪條車道、要去哪條、路口狀態（找碰撞原因用）
      lane: ai?.lane?.index ?? null,
      next: ai?.next?.index ?? null,
      nextLen: ai?.next?.length != null ? +ai.next.length.toFixed(1) : null,
      node: ai?.node?.index ?? null,
      sig: ai?.node?.signalized ?? null,
      state: ai ? [ai.committed ? 'C' : '', ai.mergeStop ? 'MS' : '', ai.yielding ? 'Y' : '', ai.full ? 'F' : '', ai.stopping ? 'STOP' : '', ai.boxNode ? 'box' + ai.boxNode.index : ''].filter(Boolean).join(',') : null,
      s: ai ? +(ai.s ?? 0).toFixed(1) : null,
      turnEndS: ai && Number.isFinite(ai.turnEndS) ? +ai.turnEndS.toFixed(1) : null,
      blockedBy: ai?.blockedBy?.id ?? null,
    };
  };
  const dot = a.fx * b.fx + a.fz * b.fz;
  const type = dot > 0.85 ? 'same' : dot < -0.85 ? 'opposite' : 'cross';
  const node = nearestNode(g, hit.px, hit.pz);
  return { t: +g.clock.toFixed(1), x: Math.round(hit.px), z: Math.round(hit.pz), rel: +rel.toFixed(1), type, node: node?.label ?? null, nodeDist: node ? Math.round(node.d) : null, a: who(a), b: who(b) };
}

function nearestNode(g, x, z) {
  const nodes = g.roads?.nodes;
  if (!nodes) return null;
  let best = null;
  let bd = 30;
  for (const n of nodes) {
    const d = Math.hypot(n.x - x, n.z - z);
    if (d < bd) {
      bd = d;
      best = n;
    }
  }
  if (!best) return null;
  if (!Array.isArray(best.approaches)) return { label: `路口 @(${Math.round(best.x)},${Math.round(best.z)})`, d: bd }; // 棋盤城市的路口沒有 approaches 清單
  const names = [...new Set(best.approaches.map((l) => l.edge?.name || 'unnamed'))].slice(0, 3).join('×');
  return { label: `${names} @(${Math.round(best.x)},${Math.round(best.z)})`, d: bd };
}

/** 附近的人行道（玩家站在這裡不會擋到車） */
export function sidewalkNear(g, x, z) {
  const surface = g.world.sidewalks;
  if (!surface) return { x, z };
  roadArea ??= new RoadArea(g.world.graph.edges);
  // 車道離這一點夠遠：道路拓寬之後，地圖的路面範圍和車道的位置不一定一樣，
  // 只看路面範圍的話，基隆路一段380巷會讓玩家站在車道邊上，騎在路邊的機車一直停著等玩家
  const lanes = (g.roads?.lanes ?? []).filter((l) => l.line && x > l.minX - 45 && x < l.maxX + 45 && z > l.minZ - 45 && z < l.maxZ + 45);
  const clearOfLanes = (px, pz) => {
    for (const l of lanes) {
      const { x: lx, z: lz, count } = l.line;
      for (let i = 0; i + 1 < count; i++) {
        const dx = lx[i + 1] - lx[i];
        const dz = lz[i + 1] - lz[i];
        const u = Math.max(0, Math.min(1, ((px - lx[i]) * dx + (pz - lz[i]) * dz) / (dx * dx + dz * dz || 1e-9)));
        if (Math.hypot(lx[i] + u * dx - px, lz[i] + u * dz - pz) < l.width / 2 + 2.5) return false; // 機車騎在車道右邊 1 公尺多
      }
    }
    return true;
  };
  for (let r = 0; r <= 40; r += 1) {
    for (let a = 0; a < 16; a++) {
      const px = x + Math.cos((a / 16) * Math.PI * 2) * r;
      const pz = z + Math.sin((a / 16) * Math.PI * 2) * r;
      // 站在人行道裡面一點（四周 1.3 公尺都是人行道），NPC 才不會把玩家當成路上的行人停下來
      // 沒有寬人行道的地方：離路邊 1.2 公尺以上也可以
      const deep = roadArea.depth(px, pz).depth < -1.2;
      if (deep && !g.world.footprints?.blocked(px, pz, 0.6) && clearOfLanes(px, pz)) return { x: px, z: pz };
    }
  }
  return { x, z };
}

/** 跑車流（不畫圖）：紅綠燈、AI、車輛物理、行人 */
export function sim(seconds, dt = 1 / 30, onSample = null) {
  const g = game();
  const n = Math.round(seconds / dt);
  const every = Math.max(1, Math.round(0.5 / dt));
  for (let i = 0; i < n; i++) {
    g.clock += dt;
    g.trafficLights.update(g.clock);
    g.traffic.update(dt, g._getTrafficContext());
    g.vehicles.update(dt);
    g.pedestrians.update(dt, g._getPedestrianContext());
    if (onSample && i % every === 0) onSample(every * dt);
  }
}

/**
 * 在 (x, z) 附近量車流：熱身 warm 秒，再量 seconds 秒。
 * 回傳：互撞次數（每分鐘）、司機放棄開車、卡住、被強制移走、平均車速
 */
export async function measure({ x, z, name = '', warm = 30, seconds = 240, dt = 1 / 30, seed = 1234, radius = 60 } = {}) {
  // 每跑遊戲時間 4 秒就讓出主執行緒一下（分頁不會卡住太久）
  const run = async (total, step, onSample) => {
    for (let left = total; left > 1e-6; left -= 4) {
      sim(Math.min(4, left), step, onSample);
      await yieldNow();
    }
  };
  const g = game();
  const state = install(g);
  if (g.vehicle) g._leaveVehicle?.();
  const spot = sidewalkNear(g, x, z);
  const y = g.world.groundHeightAt(spot.x, spot.z) + Math.max(0, g.world.sidewalks?.topOffset(spot.x, spot.z) ?? 0) + 0.05;
  g.player.teleport({ x: spot.x, y, z: spot.z, yaw: 0, pitch: -0.1 });
  g._updateCamera(1 / 60);
  g.traffic.rand = createRandom(seed);
  g.traffic._candidates.min = -1;
  for (const car of g.traffic.cars) if (car !== g.vehicle) car.lost = false;
  g.traffic.populate(spot);
  state.on = false;
  await run(warm, dt);
  state.on = true;
  state.hits.length = 0;
  state.pairs.clear();
  state.releases.length = 0;
  state.removals.length = 0;
  state.readopts = 0;
  state.respawns = 0;
  state.blockedEntries.length = 0;
  let samples = 0;
  let speedSum = 0;
  let stuckSeconds = 0; // AI 自己判定「卡住」（不是等紅燈、讓車、排隊）超過 5 秒之後的時間
  let stillSeconds = 0; // 停著不動超過 40 秒之後的時間（不管原因）
  const stalls = [];
  const still = new Map();
  // 這個地點附近（radius 公尺內）：停在路口裡面不動、排在路邊停車後面、停最久的車
  const near = { maxStill: 0, maxStillCar: null, boxStill: 0, boxStallMax: 0, boxStallCar: null, over60: new Set(), parkedQueueMax: 0, parkedQueueSeconds: 0, boxByNode: {}, waitByNode: {} };
  const boxStall = new Map();
  const describe = (car, extra) => {
    const ai = car.ai;
    return { id: car.id, kind: car.spec.kind, x: Math.round(car.position.x), z: Math.round(car.position.z), road: ai.lane?.edge?.name || `#${ai.lane?.edge?.id}`, lane: ai.lane?.index, turn: ai.turn, node: ai.node?.index, stopping: ai.stopping, yielding: ai.yielding, committed: ai.committed, box: ai.boxNode?.index ?? null, blockedBy: ai.blockedBy ? ai.blockedBy.id : null, t: +g.clock.toFixed(1), ...extra };
  };
  const t0 = performance.now();
  await run(seconds, dt, (h) => {
    for (const car of g.traffic.cars) {
      const ai = car.ai;
      if (!ai || car === g.vehicle) continue;
      const v = Math.abs(car.forwardSpeed);
      samples++;
      speedSum += v;
      if (ai.stuck > 5) stuckSeconds += h;
      const s = v < 0.3 ? (still.get(car) ?? 0) + h : 0;
      still.set(car, s);
      if (s > 40) {
        stillSeconds += h;
        if (s - h <= 40) stalls.push({ x: Math.round(car.position.x), z: Math.round(car.position.z), t: +g.clock.toFixed(1), kind: car.spec.kind, road: ai.lane?.edge?.name || `#${ai.lane?.edge?.id}`, stopping: ai.stopping, yielding: ai.yielding, blockedBy: ai.blockedBy ? ai.blockedBy.id : null, node: nearestNode(g, car.position.x, car.position.z)?.label ?? null });
      }
      if (Math.hypot(car.position.x - x, car.position.z - z) > radius) continue;
      if (s > near.maxStill) {
        near.maxStill = s;
        near.maxStillCar = describe(car, { still: +s.toFixed(1) });
      }
      if (s > 60) near.over60.add(car.id);
      const inBox = ai.committed && ai.boxNode !== null && v < 0.3;
      const b = inBox ? (boxStall.get(car) ?? 0) + h : 0;
      boxStall.set(car, b);
      if (inBox) {
        near.boxStill += h;
        const key = ai.boxNode.index;
        near.boxByNode[key] = (near.boxByNode[key] ?? 0) + h;
      } else if (s > 0 && ai.node && !ai.committed) {
        // 在停止線前等（紅燈、讓車、排隊）：每個路口等最久的那台等了多久
        const key = ai.node.index;
        if (s > (near.waitByNode[key] ?? 0)) near.waitByNode[key] = s;
      }
      if (b > near.boxStallMax) {
        near.boxStallMax = b;
        near.boxStallCar = describe(car, { boxStall: +b.toFixed(1) });
      }
      // 沿著「被誰擋住」找到最前面那台：是路邊停的車（沒有司機）就算排在停車後面
      if (v < 0.3) {
        let cur = car;
        let n = 0;
        while (cur.ai?.blockedBy && n < 30) {
          cur = cur.ai.blockedBy;
          n++;
        }
        if (n > 0 && !cur.ai && !cur.driven && cur !== g.vehicle) {
          near.parkedQueueSeconds += h;
          if (n > near.parkedQueueMax) near.parkedQueueMax = n;
        }
      }
    }
  });
  const ms = performance.now() - t0;
  state.on = false;
  const minutes = seconds / 60;
  const aiHits = state.hits.filter((hit) => hit.a.ai && hit.b.ai);
  const byNode = {};
  for (const hit of state.hits) {
    const key = hit.node ?? `路段 (${hit.x},${hit.z})`;
    byNode[key] = (byNode[key] ?? 0) + 1;
  }
  return {
    name,
    spot: { x: Math.round(spot.x), z: Math.round(spot.z) },
    seconds,
    hits: state.hits.length,
    hitsPerMinute: +(state.hits.length / minutes).toFixed(2),
    aiVsAi: aiHits.length,
    severe: state.hits.filter((hit) => hit.rel > 4).length,
    releases: state.releases.length,
    readopts: state.readopts,
    removals: state.removals.length,
    stuckSeconds: Math.round(stuckSeconds),
    stillSeconds: Math.round(stillSeconds),
    longStalls: stalls.length,
    avgSpeed: +(speedSum / Math.max(1, samples)).toFixed(2),
    aiCars: Math.round(samples / (seconds / 0.5)),
    near: { radius, maxStill: Math.round(near.maxStill), over60: near.over60.size, boxStill: Math.round(near.boxStill), boxStallMax: Math.round(near.boxStallMax), parkedQueueMax: near.parkedQueueMax, parkedQueueSeconds: Math.round(near.parkedQueueSeconds), boxByNode: roundAll(near.boxByNode), waitByNode: roundAll(near.waitByNode), maxStillCar: near.maxStillCar, boxStallCar: near.boxStallCar },
    blockedEntries: state.blockedEntries.length,
    blockedEntryList: state.blockedEntries.slice(0, 40),
    byNode,
    hitList: state.hits.slice(),
    releaseList: state.releases.slice(),
    removalList: state.removals.slice(),
    stallList: stalls,
    simMs: Math.round(ms),
  };
}

/** { key: 秒數 } 四捨五入，只留超過 1 秒的 */
function roundAll(map) {
  const out = {};
  for (const [key, value] of Object.entries(map)) if (value >= 1) out[key] = Math.round(value);
  return out;
}

/**
 * 測試改過的車流程式（tools/_dev/ 裡的副本，import 路徑改成 /src/...）：把 g.traffic、g.roads 的 prototype 換成副本的。
 * 不用先改 src/（改 src/ 會讓別的分頁的開發伺服器自動重新整理）。之後再量一次就是新程式的結果
 */
export async function useDev(tag = Date.now()) {
  const g = game();
  const ts = await import(`/tools/_dev/TrafficSystem.js?v=${tag}`);
  Object.setPrototypeOf(g.traffic, ts.TrafficSystem.prototype);
  let roads = false;
  if (g.roads?.buildPath) {
    const rn = await import(`/tools/_dev/OsmRoadNetwork.js?v=${tag}`);
    Object.setPrototypeOf(g.roads, rn.OsmRoadNetwork.prototype);
    g.roads._markCore();
    roads = true;
    const tl = await import(`/tools/_dev/TrafficLights.js?v=${tag}`);
    Object.setPrototypeOf(g.traffic.lights, tl.TrafficLights.prototype);
    g.traffic.lights._syncNearby(g.roads);
    g.traffic.lights._alignFeeders?.(g.roads);
  }
  return { traffic: true, roads, coreLanes: g.roads?.coreLanes, synced: g.traffic.lights.synced, aligned: g.traffic.lights.aligned };
}

/** 固定的幾個地點一起量；回傳每個地點的摘要和總計 */
export async function suite({ seconds = 240, warm = 30, spots = SPOTS } = {}) {
  const rows = [];
  for (const spot of spots) rows.push(await measure({ ...spot, seconds, warm }));
  const total = { hits: 0, aiVsAi: 0, severe: 0, releases: 0, removals: 0, stuckSeconds: 0, stillSeconds: 0, longStalls: 0, minutes: 0 };
  let speed = 0;
  for (const r of rows) {
    for (const key of Object.keys(total)) if (key !== 'minutes') total[key] += r[key];
    total.minutes += r.seconds / 60;
    speed += r.avgSpeed;
  }
  total.hitsPerMinute = +(total.hits / total.minutes).toFixed(2);
  total.avgSpeed = +(speed / rows.length).toFixed(2);
  return { total, rows };
}

/** 摘要（不含詳細清單），比較好讀 */
export function brief(result) {
  const pick = ({ name, hits, hitsPerMinute, aiVsAi, severe, releases, readopts, removals, stuckSeconds, stillSeconds, longStalls, avgSpeed, aiCars, simMs, near, blockedEntries }) => ({ name, hits, hitsPerMinute, aiVsAi, severe, releases, readopts, removals, stuckSeconds, stillSeconds, longStalls, avgSpeed, aiCars, simMs, near, blockedEntries });
  if (result.rows) return { total: result.total, rows: result.rows.map(pick) };
  return pick(result);
}

/**
 * 畫一格畫面平均要幾毫秒（用 readPixels 等 GPU 畫完）。先自己把時間、天氣、鏡頭設好。
 * frames：量幾格；回傳 { ms, fps }
 */
export function frameCost(frames = 90) {
  const g = game();
  const gl = g.renderer.getContext();
  const px = new Uint8Array(4);
  const timer = g.timer;
  const getDelta = timer.getDelta;
  timer.getDelta = () => 1 / 60;
  try {
    for (let i = 0; i < 10; i++) g._frame();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const t0 = performance.now();
    for (let i = 0; i < frames; i++) {
      g._frame();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    }
    const ms = (performance.now() - t0) / frames;
    return { ms: +ms.toFixed(2), fps: +(1000 / ms).toFixed(1), calls: g.renderer.info.render.calls, triangles: g.renderer.info.render.triangles, lights: countLights(g) };
  } finally {
    timer.getDelta = getDelta;
  }
}

function countLights(g) {
  let n = 0;
  g.scene.traverse((o) => {
    if (o.isLight && o.intensity > 0 && o.visible) n++;
  });
  return n;
}

/** 設定時間（關掉「跟著台北現在」）和天氣：weather 是 'clear'｜'rain'｜'storm'｜'cloudy' 等 Weather.js 的名稱 */
export function setTime(hour) {
  const g = game();
  g.sync.time = false;
  g.dayNight.setHour(hour);
}

/** 立刻換天氣（不慢慢變）：'clear'｜'rain' */
export function setWeather(state) {
  const g = game();
  g.sync.weather = false;
  g.weather._live = null;
  g.weather.set(state);
  const rain = state === 'rain' ? 0.55 : state === 'storm' ? 1 : 0;
  g.weather.rain = rain;
  g.weather.wetness = rain > 0 ? 1 : 0;
  g.weather.overcast = state === 'clear' ? 0 : 1;
  g.weather._quick = false;
}

/** 某條路（name 可省略）離 (x, z) 最近的車道和位置 */
export function laneNear(x, z, name = null) {
  let best = null;
  let bestD = Infinity;
  for (const l of game().roads.lanes) {
    if (name && l.edge.name !== name) continue;
    if (x < l.minX - 30 || x > l.maxX + 30 || z < l.minZ - 30 || z > l.maxZ + 30) continue;
    for (let s = 0; s <= l.length; s += 1) {
      const p = l.line.at(s);
      const d = Math.hypot(p.x - x, p.z - z);
      if (d < bestD) {
        bestD = d;
        best = { lane: l, s };
      }
    }
  }
  return best;
}

/** 跑 n 格（不畫，最後畫一格） */
function steps(g, n, render = true) {
  const timer = g.timer;
  const getDelta = timer.getDelta;
  const draw = g.renderer.render;
  const mirrors = g.cockpit.renderMirrors;
  timer.getDelta = () => 1 / 60;
  g.renderer.render = () => {};
  g.cockpit.renderMirrors = () => {};
  try {
    for (let i = 0; i < n; i++) g._frame();
  } finally {
    g.renderer.render = draw;
    g.cockpit.renderMirrors = mirrors;
  }
  if (render) g._frame();
  timer.getDelta = getDelta;
}

/**
 * 晚上的固定畫面（改之前、改之後用同一個地方比）：
 *   'drive-third'：23:00 晴天，在松智路上坐在超跑裡（第三人稱）
 *   'drive-first'：同上，第一人稱
 *   'drive-rain'：23:00 下雨，第三人稱
 *   'walk-alley'：01:00 晴天，走在莊敬路423巷6弄（沒有路燈的窄巷）
 * 回傳 frameCost()（畫一格要幾毫秒）
 */
export function nightScene(name) {
  const g = game();
  const car = g.vehicles.cars.find((c) => c.custom);
  const walk = name === 'walk-alley';
  setTime(walk ? 1 : 23);
  setWeather(name === 'drive-rain' ? 'rain' : 'clear');
  if (walk) {
    if (g.vehicle) g._exitVehicle();
    const r = laneNear(120, 700);
    const p = r.lane.line.at(r.s);
    const off = r.lane.width * 0.5 + 0.6;
    const x = p.x - p.tz * off;
    const z = p.z + p.tx * off;
    g.player.teleport({ x, y: g.world.groundHeightAt(x, z) + 1, z, yaw: Math.atan2(-p.tx, -p.tz), pitch: -0.05 });
  } else {
    const r = laneNear(-61, 440, '松智路');
    const p = r.lane.line.at(r.s);
    if (g.vehicle !== car) g._enterVehicle(car);
    car.place(p.x, g.world.groundHeightAt(p.x, p.z) + 0.6, p.z, Math.atan2(-p.tx, -p.tz));
  }
  const view = name === 'drive-first' ? 'first' : 'third';
  if (g.view !== view) g._toggleView();
  steps(g, 150);
  const cost = frameCost(90);
  steps(g, 0);
  return { scene: name, ...cost };
}

/**
 * 停著不動的車為什麼不動：沿著「被誰擋住」一路找到最前面那台（或繞一圈的互相擋住），
 * 再看最前面那台在等什麼（紅燈、讓車、路口裡有車、前面有人…）。
 */
export function diagnose({ minStill = 8 } = {}) {
  const g = game();
  const tr = g.traffic;
  const ctx = g._getTrafficContext();
  const reason = (car) => {
    const ai = car.ai;
    if (!ai) return { why: car.lost ? 'lost' : 'no-ai' };
    const v = car.forwardSpeed;
    const front = ai.s + car.halfLength;
    const beforeLine = ai.stopS - front;
    const ob = tr._probe(car, ai, v, ctx);
    const info = { id: car.id, kind: car.spec.kind, x: Math.round(car.position.x), z: Math.round(car.position.z), road: ai.lane?.edge?.name || '#' + ai.lane?.edge?.id, turn: ai.turn, committed: ai.committed, stopping: ai.stopping, yielding: ai.yielding, yieldTime: +ai.yieldTime.toFixed(1), beforeLine: +beforeLine.toFixed(1), stuck: +ai.stuck.toFixed(1), jammed: +(ai.jammed ?? 0).toFixed(1), unstick: +ai.unstick.toFixed(1), pause: +ai.pause.toFixed(1), box: ai.boxNode ? ai.boxNode.index : null, node: ai.node?.index, signal: ai.node?.signalized ? tr.lights.state(ai.node, ai.group) : null };
    if (ob.gap < Infinity) {
      info.obstacle = ob.car ? { car: ob.car.id, ai: Boolean(ob.car.ai), pool: ob.car.pool, gap: +ob.gap.toFixed(1), s: +ob.s.toFixed(1), turnEndS: +ai.turnEndS.toFixed(1) } : { ped: ob.pedestrian === g.player ? 'player' : 'pedestrian', gap: +ob.gap.toFixed(1) };
    }
    if (!ai.committed && ai.turn !== 'stop') {
      const box = (ai.node.box ?? []).filter((o) => o !== car && o.ai && o.ai.boxNode === ai.node);
      info.boxCars = box.map((o) => o.id);
      info.mustWait = tr._mustWait(car, ai);
    }
    return info;
  };
  const still = tr.cars.filter((car) => car.ai && car !== g.vehicle && Math.abs(car.forwardSpeed) < 0.3 && car.ai.stuck + 0 >= 0);
  const out = [];
  const seenRoots = new Set();
  for (const car of still) {
    if ((car.__stillFor ?? 0) < minStill) continue;
    const chain = [car.id];
    let cur = car;
    let cycle = false;
    for (let k = 0; k < 40; k++) {
      const next = cur.ai?.blockedBy;
      if (!next) break;
      if (chain.includes(next.id)) {
        cycle = true;
        chain.push(next.id);
        break;
      }
      chain.push(next.id);
      cur = next;
    }
    const root = cur;
    const key = cycle ? 'cycle:' + chain.slice().sort().join(',') : 'root:' + root.id;
    if (seenRoots.has(key)) continue;
    seenRoots.add(key);
    out.push({ chain: chain.length, cycle, root: reason(root), first: chain.length > 1 ? reason(car) : null });
  }
  return out;
}

/**
 * 在 (x, z) 附近跑 seconds 秒（不畫圖），把停了超過 minStill 秒的車（r 公尺內）每 12 秒記一行：
 * 在等什麼（紅燈、讓車、前面的車或行人、路口裡的車）。在背景跑，結果在 window.__watchJob（done、notes）
 */
export function watch({ x, z, r = 25, seconds = 270, seed = 1234, minStill = 12, nodes = null, at = null } = {}) {
  const job = { done: false, notes: [], err: null };
  window.__watchJob = job;
  (async () => {
    try {
      const g = game();
      const tr = g.traffic;
      install(g);
      const spot = sidewalkNear(g, at?.x ?? x, at?.z ?? z); // at：玩家站的地方（預設就是要看的地方）
      const y = g.world.groundHeightAt(spot.x, spot.z) + Math.max(0, g.world.sidewalks?.topOffset(spot.x, spot.z) ?? 0) + 0.05;
      g.player.teleport({ x: spot.x, y, z: spot.z, yaw: 0, pitch: -0.1 });
      job.player = { x: +spot.x.toFixed(1), z: +spot.z.toFixed(1) };
      tr.rand = createRandom(seed);
      tr._candidates.min = -1;
      for (const car of tr.cars) car.__stillFor = 0;
      tr.populate(spot);
      const last = new Map();
      for (let k = 0; k < seconds / 2; k++) {
        sim(2, 1 / 30, (h) => {
          for (const car of tr.cars) car.__stillFor = Math.abs(car.forwardSpeed) < 0.3 ? (car.__stillFor ?? 0) + h : 0;
        });
        await yieldNow();
        for (const car of tr.cars) {
          const ai = car.ai;
          if (!ai || ai.mode !== 'grid') continue;
          if (Math.hypot(car.position.x - x, car.position.z - z) > r) continue;
          if (nodes && !nodes.includes(ai.node?.index) && !nodes.includes(ai.boxNode?.index)) continue;
          if ((car.__stillFor ?? 0) < minStill) continue;
          if (last.has(car.id) && g.clock - last.get(car.id) < 12) continue;
          last.set(car.id, g.clock);
          const v = car.forwardSpeed;
          const beforeLine = ai.stopS - (ai.s + car.halfLength);
          const ob = tr._probe(car, ai, v, g._getTrafficContext());
          let o = '-';
          if (ob.gap < Infinity && ob.car) {
            const oa = ob.car.ai;
            o = `car${ob.car.id}${oa ? '' : '(noAI:' + ob.car.pool + ')'}/v${ob.car.forwardSpeed.toFixed(1)}/s${ob.s.toFixed(1)}/L${oa?.lane?.index}/box${oa?.boxNode?.index ?? '-'}${oa?.stopping ? '/STOP' : ''}${oa?.yielding ? '/Y' : ''}${oa?.full ? '/FULL' : ''}`;
          } else if (ob.gap < Infinity) o = `${ob.pedestrian === g.player ? 'PLAYER' : 'ped'}@${ob.pedestrian.position.x.toFixed(1)},${ob.pedestrian.position.z.toFixed(1)}/g${ob.gap.toFixed(1)}`;
          const box = (ai.node.box ?? []).filter((o) => o !== car && o.ai && o.ai.boxNode === ai.node).map((o) => `${o.id}/L${o.ai.boxLane?.index}/st${(o.ai.still ?? 0).toFixed(0)}/bt${(o.ai.boxTime ?? 0).toFixed(0)}`).join(',');
          const room = tr._exitRoom && !ai.committed ? tr._exitRoom(car, ai) : null;
          job.notes.push([+g.clock.toFixed(0), car.id, car.spec.kind, `@${car.position.x.toFixed(0)},${car.position.z.toFixed(0)}`, `${ai.lane.index}>${ai.next?.index}`, ai.turn, 'n' + ai.node.index, 'still' + car.__stillFor.toFixed(0), ai.committed ? 'C' : '', ai.boxNode ? 'inbox' + ai.boxNode.index + '/bt' + (ai.boxTime ?? 0).toFixed(0) : '', 'bl' + beforeLine.toFixed(1), ai.node.signalized ? tr.lights.state(ai.node, ai.group) : 'nosig', ai.yielding ? 'Y' + ai.yieldTime.toFixed(0) : '', ai.stopping ? 'STOP' : '', ai.full ? 'FULL' : '', room !== null && room < Infinity ? 'room' + room.toFixed(1) : '', 'ob:' + o, 'end' + ai.turnEndS.toFixed(1), !ai.committed ? 'mw' + tr._mustWait(car, ai) : '', 'box:' + box].filter(Boolean).join(' '));
        }
      }
    } catch (error) {
      job.err = String(error.stack || error);
    }
    job.done = true;
  })();
  return job;
}

/** 跑 seconds 秒，每台車記下停了多久（diagnose 用） */
export function simTrack(seconds, dt = 1 / 30) {
  const g = game();
  sim(seconds, dt, (h) => {
    for (const car of g.traffic.cars) {
      car.__stillFor = Math.abs(car.forwardSpeed) < 0.3 ? (car.__stillFor ?? 0) + h : 0;
    }
  });
}


/**
 * 在背景跑 suite（不用等工具回傳），結果每跑完一個地點就存進 localStorage（'__trafficSuite:' + tag）。
 * 只在測試伺服器（例如 5183）的分頁用，和遊戲存檔無關。用 status() 看進度。
 */
export function startSuite({ seconds = 240, warm = 30, spots = SPOTS, tag = 'run', seed = 1234 } = {}) {
  const job = { tag, done: false, rows: [], started: Date.now(), error: null };
  window.__suiteJob = job;
  (async () => {
    try {
      for (const spot of spots) {
        await yieldNow();
        const r = await measure({ seed, ...spot, seconds, warm });
        job.rows.push(r);
        localStorage.setItem('__trafficSuite:' + tag, JSON.stringify(job.rows.map(brief)));
        localStorage.setItem('__trafficSuiteHits:' + tag, JSON.stringify(job.rows.map((row) => ({ name: row.name, hits: row.hitList, releases: row.releaseList, stalls: row.stallList.slice(0, 60), removals: row.removalList, blockedEntries: row.blockedEntryList, near: row.near }))));
      }
    } catch (error) {
      job.error = String(error.stack || error);
    }
    job.done = true;
  })();
  return status();
}

export function status() {
  const job = window.__suiteJob;
  if (!job) return null;
  return { tag: job.tag, done: job.done, n: job.rows.length, error: job.error, elapsed: Math.round((Date.now() - job.started) / 1000) };
}

/** 存在 localStorage 的結果（分頁重新載入後也讀得到） */
export function saved(tag = 'run') {
  const rows = JSON.parse(localStorage.getItem('__trafficSuite:' + tag) ?? 'null');
  if (!rows) return null;
  const total = { hits: 0, aiVsAi: 0, severe: 0, releases: 0, removals: 0, stuckSeconds: 0, stillSeconds: 0, longStalls: 0 };
  let speed = 0;
  for (const r of rows) {
    for (const key of Object.keys(total)) total[key] += r[key];
    speed += r.avgSpeed;
  }
  total.minutes = rows.length * 4;
  total.hitsPerMinute = +(total.hits / total.minutes).toFixed(2);
  total.avgSpeed = +(speed / rows.length).toFixed(2);
  return { total, rows };
}
