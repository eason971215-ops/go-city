// [北台灣街道] 算出一格（1 公里）的街道：用信義區同一套程式做路面、路口、人行道、斑馬線、停車格、路燈、行道樹，
// 再加上 NPC 的車道、紅綠燈和行人的路線，打包成可以直接傳給主執行緒的陣列。
// 在背景執行緒（streetWorker.js）裡跑；沒有用到瀏覽器的東西，node 也能測試。
import { FootprintIndex } from '../xinyi/FootprintIndex.js';
import { RoadGraph } from '../xinyi/RoadGraph.js';
import { layoutOsmRoads, ROAD_SURFACE_Y } from '../xinyi/OsmRoads.js';
import { OsmRoadNetwork } from '../../traffic/OsmRoadNetwork.js';
import { OsmWalks } from '../../pedestrians/OsmWalks.js';
import { alignFeeders, syncNearby } from '../../traffic/signalPlan.js';
import { createRandom } from '../../utils/random.js';
import { TileDrape } from './TileDrape.js';
import { lampPools } from './lampPools.js';
import { avoidWalls } from './avoidWalls.js';
import { shiftLanes, WallIndex } from './laneShift.js';
import { LowDecks, ON_GROUND, WALK_CLEAR } from './lowDecks.js';
import { makeSampler, xinyiHeight } from './regionHeights.js';
import { assembleWindow, inTile, SUNKEN } from './streetWindow.js';
import { CUT, cutPacked, Holes, isSunken, WALL_GAP } from './tunnelShape.js';
import { growWoods } from './woods.js';
import { findDoors } from './doorBuild.js';

const SIZE = 1000;
const NEAR = 60; // 旁邊格子的人行道看到多遠（公尺）：路口的車道、紅綠燈要知道人行道在哪
const SURFACE_CELL = 8; // 人行道平台索引的格子（公尺）
const SURFACE_PAD = 88; // 索引往外多留多少（歸這一格的路可能伸到隔壁一點點）
const THROUGH_STEP = 1.5;

/** 只要形狀（登記人行道平台），不做幾何 */
class DryDrape extends TileDrape {
  vertex() {
    return 0;
  }

  tri() {}
}

/** 位置（全部地圖的公寸）→ 不會重複的數字；同一個路口在隔壁那一格算出來也一樣。level：0 地面、1 橋上、2 隧道裡 */
const placeKey = (gx, gz, level) => ((gx + 1e6) * 4e6 + (gz + 1e6)) * 2 + (level === 1 ? 1 : 0) + (level === SUNKEN ? 2 ** 45 : 0);

/** 好幾個整數混成一個數字（53 位元；cyrb53 的做法） */
function hashInts(list) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const v of list) {
    h1 = Math.imul(h1 ^ (v & 0xffff), 2654435761);
    h2 = Math.imul(h2 ^ (v & 0xffff), 1597334677);
    h1 = Math.imul(h1 ^ ((v >> 16) & 0xffff), 2654435761);
    h2 = Math.imul(h2 ^ ((v >> 16) & 0xffff), 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * tiles：Map（"i,j" → 解開的格子；高度已經接好信義區、房子已經讓開馬路）；
 * cfg：{ tile, core, xinyi, roadClasses, signals 紅綠燈秒數 }；points：見 readStreetPoints；
 * walls：這一格附近的牆（碰撞方塊，見 WallIndex），NPC 的車道避開用。
 * doors：要不要找每棟房子的大門（檢查車道的工具不用）。
 * 回傳 { result, transfer }。
 */
export function buildStreets({ i, j, tiles, cfg, points, walls = null, doors = true }) {
  const t0 = performance.now();
  const ox = i * SIZE;
  const oz = j * SIZE;
  const { core } = cfg;
  const inCore = (x, z) => x + ox >= core.minX && x + ox <= core.maxX && z + oz >= core.minZ && z + oz <= core.maxZ;
  const here = tiles.get(`${i},${j}`);
  const samplers = new Map();
  for (const t of tiles.values()) samplers.set((t.i - i) * 8 + (t.j - j), makeSampler(t.heights, t.grid, SIZE / (t.grid - 1)));
  const own = samplers.get(0);
  /** 這一格座標的地面高度（旁邊的格子用它自己的地形；信義區裡面用信義區的） */
  const sample = (x, z) => {
    if (x >= 0 && z >= 0 && x <= SIZE && z <= SIZE) return own(x, z);
    const di = Math.floor(x / SIZE);
    const dj = Math.floor(z / SIZE);
    const s = samplers.get(di * 8 + dj);
    if (s) return s(x - di * SIZE, z - dj * SIZE);
    return inCore(x, z) ? xinyiHeight(cfg.xinyi, x + ox, z + oz) : own(x, z);
  };

  const low = lowDecksAround(tiles, i, j, cfg, sample);
  const holes = holesAround(tiles, i, j); // 隧道的引道：地面挖開的地方
  const map = assembleWindow({ i, j, tiles, roadClasses: cfg.roadClasses, sample, points, core });
  const graph = new RoadGraph(map, { widen: true, push: 0 });
  const footprints = new FootprintIndex(map.buildings);

  // 這一段路、這個路口歸不歸這一格
  const p = { x: 0, z: 0, tx: 1, tz: 0 };
  const dm = (v) => Math.round(v * 10);
  for (const junction of graph.junctions) {
    const level = map.level[junction.node];
    junction.raised = level !== 0; // 不在地面上（橋上、隧道裡）
    // 後面還有路：被計算範圍截斷、在信義區的邊界上、信義區裡面的匝道降到地面（接信義區自己的路）
    junction.open = map.open[junction.node] || onCoreEdge(junction.x + ox, junction.z + oz, core) || (!junction.raised && inCore(junction.x, junction.z));
    junction.key = placeKey(dm(junction.x) + i * 10000, dm(junction.z) + j * 10000, level);
  }
  for (const cluster of graph.clusters) cluster.lead = cluster.junctions.reduce((a, b) => (b.key < a.key ? b : a));
  for (const e of graph.edges) {
    e.line.at(e.length / 2, p);
    e.mine = inTile(p.x, p.z);
    e.near = e.mine || touches(e.line, -NEAR, SIZE + NEAR);
    if (!e.raised) markThrough(e, footprints, p);
  }
  const cell = SIZE / (here.grid - 1);
  const layout = layoutOsmRoads(graph, map, {
    heightAt: sample,
    footprints,
    createBuilder: (options) => (options.dry ? new DryDrape(sample, options, cell) : new TileDrape(sample, options, cell)),
    seed: hashInts([i, j, 11]) % 2147483647,
    low,
    own: { edge: (e) => e.mine, junction: (q) => inTile(q.x, q.z), near: (e) => e.near, bare: inCore },
    regionSize: SIZE / 2,
    uvWalk: 6.25, // 1000 ÷ 6.25 是整數：人行道的花紋在格子交界剛好接起來
  });
  const { surface, roadArea } = layout;
  const t1 = performance.now();

  // 車道、紅綠燈
  const isWalk = (x, z) => surface.topOffset(x, z) >= 0;
  const offRoad = (x, z) => !(roadArea.depthFlat(x, z).depth > -0.4);
  const open = (junction) => junction.open;
  const network = new OsmRoadNetwork(graph, {
    isWalk,
    onSidewalk: (x, z) => isWalk(x, z) && offRoad(x, z),
    onShoulder: (x, z) => offRoad(x, z) && !footprints.blocked(x, z, 0.35), // 沒有人行道的路口：燈桿立在路邊
    open,
  });
  planSignals(network, cfg.signals);
  const wallIndex = walls?.length ? new WallIndex(walls) : null;
  const lanes = wallIndex ? network.lanes.filter((lane) => lane.ai && lane.edge.near) : [];
  const laneHeight = (lane, x, z) => (lane.edge.raised ? deckHeight(lane.edge, x, z) : sample(x, z));
  const shifted = lanes.length ? shiftLanes(lanes, wallIndex, laneHeight) : new Map();
  const shut = lanes.length ? avoidWalls(network, lanes, shifted, wallIndex, laneHeight) : null; // 挪了還是會撞到牆的不走
  if (shut?.lanes || shut?.turns) network._markOpen(open);
  const walks = new OsmWalks(graph, network, {
    surface,
    heightAt: sample,
    runs: layout.sidewalkRuns,
    // 市區的巷子沒有人行道，行人走在路邊
    lanes: {
      walkable: (e) => e.near && e.rank <= 3 && !e.raised && !e.throughBuilding && !e.road.noCars && e.road.town,
      blocked: (x, z) => footprints.blocked(x, z, 0.2) || low.covers(x, z, WALK_CLEAR, 0.4),
      island: (e, side, s0, s1, width) => isIsland(e, side, s0, s1, width, roadArea, p),
    },
  });
  const t2 = performance.now();
  cfg.inspect?.({ network, shifted, wallIndex, shut, heightOf: laneHeight }); // 檢查工具用（tools/north/blocked.mjs）

  const transfer = [];
  const send = (array) => {
    transfer.push(array.buffer);
    return array;
  };
  // 伸進信義區的匝道旁邊是信義區自己的路：路燈、樹、停車格都不放（會站在它的車道上）
  const { tracks } = network; // [車流] 車子穿過路口會開過的地方
  const lamps = packLamps(layout.lamps.filter((l) => !inCore(l.x, l.z)), { roadArea, low, tracks }, send);
  const pools = lampPools(lamps, { sample, roadY: ROAD_SURFACE_Y });
  send(pools.position);
  send(pools.uv);
  send(pools.index);
  const woods = growWoods(here, { i, j, sample, cfg });
  for (const array of Object.values(woods)) send(array);
  const trees = packTrees(layout.streetTrees.filter((t) => !inCore(t.x, t.z)), { roadArea, footprints, surface, sample, low, tracks, i, j }, send);
  const t3 = performance.now();
  const gates = doors ? findDoors({ i, j, map, graph, footprints, surface, sample, walls: wallIndex, low, holes, lamps, trees, uses: cfg.uses }) : null;
  if (gates) for (const array of [gates.num, gates.use, gates.ids]) send(array);
  const result = {
    type: 'streets',
    i,
    j,
    meshes: packMeshes(layout.builders, holes, send),
    surface: packSurface(layout.ownQuads, send),
    ...packRoads({ network, shifted, dm, i, j, send, explain: cfg.explain }),
    ...packWalks({ walks, streets: map.walks, dm, i, j, send }),
    lamps,
    pools, // 晚上路燈的光圈
    woods, // 山坡、公園的樹
    trees,
    doors: gates, // 每棟房子的大門
    signals: packSignals(network, { sample, low }, send),
    bays: packBays(graph, { footprints, low, inCore }, send),
    busStops: null,
  };
  const t4 = performance.now();
  result.stats = {
    edges: graph.edges.reduce((n, e) => n + (e.mine ? 1 : 0), 0),
    buildings: here.buildings.length,
    shifted: shifted.size, // 為了避開牆，挪過的車道
    shut, // 挪了還是會撞到牆的車道、路口路線
    ms: { streets: Math.round(t1 - t0), traffic: Math.round(t2 - t1), pack: Math.round(t4 - t2 - (gates ? gates.ms : 0)), doors: Math.round(gates?.ms ?? 0) },
  };
  return { result, transfer };
}

/** 折線 p 的第 k 點開始的那一段，離這一格近不近 */
function nearHere(p, k, ox, oz) {
  return Math.max(p[k], p[k + 2]) + ox > -NEAR && Math.min(p[k], p[k + 2]) + ox < SIZE + NEAR && Math.max(p[k + 1], p[k + 3]) + oz > -NEAR && Math.min(p[k + 1], p[k + 3]) + oz < SIZE + NEAR;
}

/** 這一格和旁邊一點點的地面，哪些地方挖開了（隧道的引道、頂露在外面的隧道；streetWorker.js 算好放在 t.holes） */
function holesAround(tiles, i, j) {
  const out = new Holes();
  for (const t of tiles.values()) {
    if (!t.holes || t.holes.empty || Math.abs(t.i - i) > 1 || Math.abs(t.j - j) > 1) continue;
    const ox = (t.i - i) * SIZE;
    const oz = (t.j - j) * SIZE;
    t.holes.quads.forEach((q, k) => {
      const b = t.holes.boxes[k];
      if (b[0] + ox > SIZE + SURFACE_PAD || b[2] + ox < -SURFACE_PAD || b[1] + oz > SIZE + SURFACE_PAD || b[3] + oz < -SURFACE_PAD) return;
      out.addQuad(q.map((v, n) => v + (n % 2 ? oz : ox)));
    });
  }
  return out;
}

/** 這一格和旁邊離地不高的橋面（匝道、引道） */
function lowDecksAround(tiles, i, j, cfg, sample) {
  const low = new LowDecks();
  for (const t of tiles.values()) {
    const ox = (t.i - i) * SIZE;
    const oz = (t.j - j) * SIZE;
    if (Math.abs(t.i - i) > 1 || Math.abs(t.j - j) > 1) continue;
    for (const r of t.roads) {
      if (!r.bridge || r.ghost) continue;
      if (isSunken(r)) {
        // 隧道的引道：地面挖開了，上面什麼都不能放（有蓋子的隧道在地底下，沒有關係）
        const half = r.width / 2 + WALL_GAP + 0.4;
        if (r.layer === CUT) for (let k = 0; k + 3 < r.p.length; k += 2) if (nearHere(r.p, k, ox, oz)) low.add(r.p[k] + ox, r.p[k + 1] + oz, r.p[k + 2] + ox, r.p[k + 3] + oz, half, 0.3, 0.3);
        continue;
      }
      let ax = r.p[0] + ox;
      let az = r.p[1] + oz;
      let ha = r.deck[0] - sample(ax, az);
      for (let k = 1; k < r.deck.length; k++) {
        const bx = r.p[k * 2] + ox;
        const bz = r.p[k * 2 + 1] + oz;
        const hb = r.deck[k] - sample(bx, bz);
        if (Math.min(ha, hb) < 9 && Math.max(ax, bx) > -NEAR && Math.min(ax, bx) < SIZE + NEAR && Math.max(az, bz) > -NEAR && Math.min(az, bz) < SIZE + NEAR) low.add(ax, az, bx, bz, r.width / 2, ha, hb);
        ax = bx;
        az = bz;
        ha = hb;
      }
    }
  }
  return low;
}

/** 每個路口什麼時候變燈：由位置決定（每個玩家、隔壁那一格算出來都一樣），離得很近的路口一起變燈 */
function planSignals(network, timing) {
  const greenNs = timing.greenMain ?? timing.green;
  const greenEw = timing.green;
  const cycle = greenNs + greenEw + 2 * (timing.yellow + timing.allRed);
  const nodes = network.nodes.filter((node) => node.signalized).sort((a, b) => keyOfNode(a) - keyOfNode(b));
  for (const node of nodes) node.signalOffset = ((hashInts([Math.floor(node.key / 4294967296), node.key | 0, 19]) % 10007) / 10007) * cycle;
  const plan = { nodes, timing, greenNs, greenEw, cycle };
  syncNearby(plan, network);
  alignFeeders(plan, network);
}

/** 剛好在信義區的邊界上：路接到信義區裡面，不是死路 */
function onCoreEdge(x, z, core) {
  const inX = x > core.minX - 0.3 && x < core.maxX + 0.3;
  const inZ = z > core.minZ - 0.3 && z < core.maxZ + 0.3;
  return (inZ && (Math.abs(x - core.minX) < 0.3 || Math.abs(x - core.maxX) < 0.3)) || (inX && (Math.abs(z - core.minZ) < 0.3 || Math.abs(z - core.maxZ) < 0.3));
}

function touches(line, lo, hi) {
  for (let k = 0; k < line.count - 1; k++) {
    if (Math.max(line.x[k], line.x[k + 1]) >= lo && Math.min(line.x[k], line.x[k + 1]) <= hi && Math.max(line.z[k], line.z[k + 1]) >= lo && Math.min(line.z[k], line.z[k + 1]) <= hi) return true;
  }
  return false;
}

/** 人行道外面緊接著另一條路：是夾在兩條並排的路中間的窄分隔島，行人不走（不然會全部擠在島頭，擋住兩邊的車） */
function isIsland(e, side, s0, s1, width, roadArea, p) {
  const sign = side === 'right' ? 1 : -1;
  let hit = 0;
  let n = 0;
  for (let s = s0 + 1; s < s1; s += 4) {
    e.line.at(s, p);
    n++;
    for (const out of [0.2, 1.4]) {
      const d = (e.half + width + out) * sign;
      const at = roadArea.depthFlat(p.x - p.tz * d, p.z + p.tx * d);
      if (at.depth < 0 || at.e === e) continue;
      hit++;
      break;
    }
  }
  return hit > n * 0.5;
}

/** 路中線穿過房子超過 3 公尺：NPC 不開進去（和信義區 markRoadsThroughBuildings 一樣） */
function markThrough(e, footprints, p) {
  let inside = 0;
  for (let s = 0; s <= e.length; s += THROUGH_STEP) {
    e.line.at(s, p);
    if (footprints.buildingAt(p.x, p.z)) inside += THROUGH_STEP;
  }
  if (inside >= 3) e.throughBuilding = true;
}

// ---------------------------------------------------------------------------
// 打包
function packMeshes(builders, holes, send) {
  const out = {};
  for (const [layer, regions] of Object.entries(builders)) {
    const list = [];
    for (const b of regions.map.values()) {
      if (b.isEmpty) continue;
      const g = cutPacked(
        {
          position: new Float32Array(b.positions),
          normal: new Float32Array(b.normals),
          uv: new Float32Array(b.uvs),
          color: b.colors ? new Float32Array(b.colors) : null,
          index: b.count > 65535 ? new Uint32Array(b.indices) : new Uint16Array(b.indices),
        },
        holes,
      );
      if (!g.index.length) continue; // 整塊都在引道裡
      for (const array of Object.values(g)) if (array) send(array);
      list.push(g);
    }
    if (list.length) out[layer] = list;
  }
  return out;
}

/** 可以站上去的人行道、分隔島：凸多邊形＋格子索引（查詢見 RegionStreets.topOffset） */
function packSurface(quads, send) {
  const side = Math.ceil((SIZE + SURFACE_PAD * 2) / SURFACE_CELL);
  const cells = new Map();
  const start = [0];
  const pts = [];
  const tops = [];
  quads.forEach(({ points, top }, q) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const [x, z] of points) {
      pts.push(x, z);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
    start.push(pts.length / 2);
    tops.push(top);
    const at = (v) => Math.min(side - 1, Math.max(0, Math.floor((v + SURFACE_PAD) / SURFACE_CELL)));
    for (let gz = at(minZ); gz <= at(maxZ); gz++) {
      for (let gx = at(minX); gx <= at(maxX); gx++) {
        const key = gz * side + gx;
        const list = cells.get(key);
        if (list) list.push(q);
        else cells.set(key, [q]);
      }
    }
  });
  const cellStart = new Uint32Array(side * side + 1);
  const items = [];
  for (let k = 0; k < side * side; k++) {
    const list = cells.get(k);
    if (list) for (const q of list) items.push(q);
    cellStart[k + 1] = items.length;
  }
  return { cell: SURFACE_CELL, pad: SURFACE_PAD, side, cellStart: send(cellStart), items: send(new Uint32Array(items)), start: send(new Uint32Array(start)), points: send(new Float32Array(pts)), tops: send(new Float32Array(tops)) };
}

/** 從路口看出去的那一條路：用路口和下一個點認（兩格算出來一樣） */
function armInts(e, atStart, dm, i, j) {
  const { x, z, count } = e.line;
  const a = atStart ? 0 : count - 1;
  const b = atStart ? 1 : count - 2;
  return [dm(x[a]) + i * 10000, dm(z[a]) + j * 10000, dm(x[b]) + i * 10000, dm(z[b]) + j * 10000, e.raised ? 1 : 0];
}

const FLAG = { ai: 1, core: 2, deadEnd: 4, raised: 8, oneway: 16, signal: 32, highway: 64, low: 128, blocked: 256 };
const TALL = 3.6; // 隧道裡面比這個矮：公車、貨車不進去

function packRoads({ network, shifted, dm, i, j, send, explain = false }) {
  const nodeIndex = new Map();
  const nodeKeys = [];
  const nodeNum = [];
  const nodeOf = (node) => {
    let n = nodeIndex.get(node);
    if (n === undefined) {
      n = nodeKeys.length;
      nodeIndex.set(node, n);
      nodeKeys.push(keyOfNode(node));
      const raised = node.junctions.some((q) => q.raised);
      const open = node.junctions.some((q) => q.open);
      nodeNum.push(node.x, node.z, node.mainTx, node.mainTz, (node.signalized ? 1 : 0) | (raised ? 2 : 0) | (open ? 4 : 0) | (node.feeder ? 8 : 0) | (node.exits.length << 8), node.signalOffset ?? 0);
    }
    return n;
  };
  const laneId = (lane) => (lane.id ??= hashInts([...armInts(lane.edge, lane.forward, dm, i, j), lane.k, 7]));
  const meta = [];
  const num = [];
  const ids = [];
  const start = [0];
  const pts = [];
  const ys = [];
  const walled = [];
  const why = []; // 檢查用（tools/north/drivable.mjs、ends.mjs）：NPC 為什麼不開這條車道、是哪一種路
  const kinds = [];
  let anyRaised = false;
  let n = 0;
  const edgeIndex = new Map();
  for (const lane of network.lanes) {
    const e = lane.edge;
    if (!e.mine) continue;
    if (!edgeIndex.has(e)) edgeIndex.set(e, edgeIndex.size);
    const flags = (lane.ai ? FLAG.ai : 0) | (lane.core ? FLAG.core : 0) | (lane.deadEnd && !lane.to.junctions.some((q) => q.open) ? FLAG.deadEnd : 0) | (e.raised ? FLAG.raised : 0) | (e.oneway ? FLAG.oneway : 0) | (lane.group === 'ew' ? FLAG.signal : 0) | (/^motorway/.test(e.kind) || (e.raised && /^trunk/.test(e.kind)) ? FLAG.highway : 0) | (e.road.clear < TALL || lane.low ? FLAG.low : 0) | (lane.blocked ? FLAG.blocked : 0);
    meta.push(nodeOf(lane.from), nodeOf(lane.to), lane.k, lane.count, flags, lane.rank, edgeIndex.get(e), lane.forward ? 1 : 0);
    num.push(lane.width, lane.curbGap, laneSpeed(e), e.half);
    ids.push(laneId(lane));
    if (explain) {
      why.push(lane.ai ? 0 : e.throughBuilding || lane.blocked ? 16 : e.road.noCars ? 32 : e.kind === 'service' && !e.name ? 64 : 128);
      kinds.push(e.kind);
    }
    const { x, z } = shifted.get(lane) ?? lane.line;
    for (let k = 0; k < x.length; k++) {
      pts.push(x[k], z[k]);
      ys.push(e.raised ? deckHeight(e, x[k], z[k]) : NaN);
    }
    if (e.raised) anyRaised = true;
    start.push(pts.length / 2);
    if (lane.walled) for (const index of lane.walled) walled.push(n, laneId(network.lanes[index]));
    n++;
  }
  return {
    lanes: {
      count: n,
      meta: send(new Int32Array(meta)),
      num: send(new Float32Array(num)),
      ids: send(new Float64Array(ids)),
      start: send(new Uint32Array(start)),
      points: send(new Float32Array(pts)),
      ys: anyRaised ? send(new Float32Array(ys)) : null,
      walled: send(new Float64Array(walled)),
      ...(explain && { why, kinds }),
    },
    nodes: { keys: send(new Float64Array(nodeKeys)), num: send(new Float32Array(nodeNum)) },
  };
}

function keyOfNode(node) {
  if (node.key === undefined) node.key = node.junctions.reduce((k, q) => Math.min(k, q.key), Infinity);
  return node.key;
}

/** 車速（相對於市區巡航速度的倍率）：國道、快速道路快很多，匝道慢一點 */
const LANE_SPEED = { motorway: 2.1, trunk: 1.65, primary: 1.2, secondary: 1.1, tertiary: 1, unclassified: 0.85, residential: 0.75, living_street: 0.55, service: 0.5, motorway_link: 1.25, trunk_link: 1.15, primary_link: 0.95, secondary_link: 0.9, tertiary_link: 0.85, busway: 1 };
function laneSpeed(e) {
  const base = LANE_SPEED[e.kind] ?? 1;
  // 市區平面的「快速道路」（台一線這種省道，路上有紅綠燈）和一般大馬路一樣快
  if ((e.kind === 'trunk' || e.kind === 'trunk_link') && !e.raised) return 1.3;
  return base;
}

/** 橋面高度：最近的路中心線那一點 */
function deckHeight(e, px, pz) {
  const { x, z, count } = e.line;
  let best = Infinity;
  let h = e.ys[0];
  for (let k = 0; k < count - 1; k++) {
    const dx = x[k + 1] - x[k];
    const dz = z[k + 1] - z[k];
    const len2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((px - x[k]) * dx + (pz - z[k]) * dz) / len2));
    const d = (x[k] + dx * t - px) ** 2 + (z[k] + dz * t - pz) ** 2;
    if (d < best) {
      best = d;
      h = e.ys[k] + (e.ys[k + 1] - e.ys[k]) * t;
    }
  }
  return h;
}

/** 人行道的種類：一般的人行道、沒有人行道的巷子路邊、行人徒步區 */
const WALK = { sidewalk: 0, lane: 1, street: 2 };

function packWalks({ walks, streets, dm, i, j, send }) {
  const lineIndex = new Map();
  const lineStart = [0];
  const linePts = [];
  const lineOf = (e) => {
    let n = lineIndex.get(e);
    if (n === undefined) {
      n = lineIndex.size;
      lineIndex.set(e, n);
      for (let k = 0; k < e.line.count; k++) linePts.push(e.line.x[k], e.line.z[k]);
      lineStart.push(linePts.length / 2);
    }
    return n;
  };
  // 人行道的一頭：從那個路口看出去，在路的右手邊（1）還是左手邊（0）
  const endId = (strip, atStart) => {
    const right = (strip.side === 'right') === atStart;
    return hashInts([...armInts(strip.edge, atStart, dm, i, j), right ? 1 : 0, 13]);
  };
  const cornerKey = (corner) => (corner.key ??= hashInts([Math.floor(corner.junction.key / 4294967296), corner.junction.key | 0, corner.order, 17]));
  const strips = { ends: [], num: [], meta: [] };
  for (const s of walks.strips) {
    if (!s.edge.mine) continue;
    strips.ends.push(endId(s, true), endId(s, false));
    strips.meta.push(lineOf(s.edge), s.side === 'right' ? 1 : 0, s.lane ? WALK.lane : WALK.sidewalk);
    strips.num.push(s.s0, s.s1, s.half, s.width, s.minX, s.maxX, s.minZ, s.maxZ);
  }
  // 行人徒步區（老街、廣場）：整條路都可以走；兩頭用位置認，接得起來的一條接一條走
  for (const w of streets) {
    if (w.kind !== 'pedestrian') continue;
    const n = w.pts.length / 2;
    let length = 0;
    const box = [Infinity, -Infinity, Infinity, -Infinity];
    for (let k = 0; k < n; k++) {
      const x = w.pts[k * 2];
      const z = w.pts[k * 2 + 1];
      if (k) length += Math.hypot(x - w.pts[k * 2 - 2], z - w.pts[k * 2 - 1]);
      box[0] = Math.min(box[0], x);
      box[1] = Math.max(box[1], x);
      box[2] = Math.min(box[2], z);
      box[3] = Math.max(box[3], z);
      linePts.push(x, z);
    }
    lineStart.push(linePts.length / 2);
    const width = Math.min(12, Math.max(2.5, w.width));
    const endAt = (k) => hashInts([dm(w.pts[k * 2]) + i * 10000, dm(w.pts[k * 2 + 1]) + j * 10000, 23]);
    strips.ends.push(endAt(0), endAt(n - 1));
    strips.meta.push(lineStart.length - 2, 1, WALK.street);
    strips.num.push(0, length, -width / 2, width, ...box);
  }
  const corners = { ids: [], num: [] };
  for (const c of walks.corners) {
    if (!inTile(c.junction.x, c.junction.z)) continue;
    if (c.junction.open && c.junction.degree < 2) continue; // 路還沒完（接到信義區）：不要從路的盡頭繞到對面
    const a = c.A ? endId(c.A, c.A.corners[0] === c) : 0;
    const b = c.B ? endId(c.B, c.B.corners[0] === c) : 0;
    corners.ids.push(cornerKey(c), a, b);
    corners.num.push(c.x, c.z);
  }
  const crossings = { ids: [], group: [], points: [] };
  for (const c of walks.crossings) {
    const key = c.node.junctions ? keyOfNode(c.node) : 0;
    const lead = c.corners[0].junction;
    if (!inTile(lead.x, lead.z)) continue;
    crossings.ids.push(cornerKey(c.corners[0]), cornerKey(c.corners[1]), key);
    crossings.group.push(c.group === 'ew' ? 1 : 0, c.points.length);
    for (let k = 0; k < 4; k++) {
      const q = c.points[k] ?? [0, 0];
      crossings.points.push(q[0], q[1]);
    }
  }
  return {
    walkLines: { start: send(new Uint32Array(lineStart)), points: send(new Float32Array(linePts)) },
    strips: { count: strips.meta.length / 3, ends: send(new Float64Array(strips.ends)), num: send(new Float32Array(strips.num)), meta: send(new Int32Array(strips.meta)) },
    corners: { count: corners.num.length / 2, ids: send(new Float64Array(corners.ids)), num: send(new Float32Array(corners.num)) },
    crossings: { count: crossings.group.length / 2, ids: send(new Float64Array(crossings.ids)), group: send(new Uint8Array(crossings.group)), points: send(new Float32Array(crossings.points)) },
  };
}

/** 路燈：x, y, z, 方向, 種類（0 人行道上、1 路邊、2 牆上） */
function packLamps(lamps, { roadArea, low, tracks }, send) {
  const out = [];
  for (const l of lamps) {
    if (!l.wall && roadArea.depth(l.x, l.z).depth >= -0.15) continue; // 站在別條路上的不要
    if (low.covers(l.x, l.z, 6.9, 0.3, ON_GROUND)) continue; // 會從匝道的橋面穿出來
    if (!l.wall && tracks.hit(l.x, l.z, 0.18)) continue; // 會擋到穿過路口的車
    out.push(l.x, l.y, l.z, l.rotation, l.wall ? 2 : l.deck ? 1 : 0);
  }
  return send(new Float32Array(out));
}

/** 行道樹：x, y, z, 方向, 大小（和信義區 XinyiWorld 一樣的規則：不種在車道上、房子裡） */
function packTrees(trees, { roadArea, footprints, surface, sample, low, tracks, i, j }, send) {
  const rand = createRandom(hashInts([i, j, 5]) % 2147483647);
  const out = [];
  for (const t of trees) {
    if (t.mapped) {
      if (!inTile(t.x, t.z) || footprints.blocked(t.x, t.z, 0.3)) continue;
      if (!roadArea.pushOut(t, 0.6) || footprints.blocked(t.x, t.z, 0.3)) continue;
    } else if (roadArea.depth(t.x, t.z).depth > -0.6) continue;
    if (low.covers(t.x, t.z, 9, 0.6, ON_GROUND) || tracks.hit(t.x, t.z, 0.35)) continue;
    const y = sample(t.x, t.z) + Math.max(0, surface.topOffset(t.x, t.z));
    out.push(t.x, y, t.z, rand.range(0, Math.PI * 2), t.onMedian ? rand.range(1.05, 1.45) : rand.range(0.82, 1.2));
  }
  return send(new Float32Array(out));
}

/** 紅綠燈桿：路口的編號（nodes.keys 的值）、哪一組（0 ns、1 ew）、x, y, z, 方向 */
function packSignals(network, { sample, low }, send) {
  const { list } = network.signalPlacements(sample);
  const keys = [];
  const num = [];
  for (const s of list) {
    if (!inTile(s.node.x, s.node.z) || low.covers(s.x, s.z, 6, 0.3, ON_GROUND)) continue;
    keys.push(keyOfNode(s.node));
    num.push(s.group === 'ew' ? 1 : 0, s.x, s.y, s.z, s.yaw);
  }
  return { count: keys.length, keys: send(new Float64Array(keys)), num: send(new Float32Array(num)) };
}

/** 路邊停車格：x, z, 方向 */
function packBays(graph, { footprints, low, inCore }, send) {
  const out = [];
  for (const b of graph.bays) if (b.edge.mine && !inCore(b.x, b.z) && !footprints.blocked(b.x, b.z, 1) && !low.covers(b.x, b.z, WALK_CLEAR, 1, ON_GROUND)) out.push(b.x, b.z, b.yaw);
  return send(new Float32Array(out));
}
