// [北台灣街道] 把一格（1 公里）和它周圍 250 公尺的路、房子接成一張連續的道路圖，
// 格式和信義區的 MapData 一樣，接著就能用同一套程式（RoadGraph、OsmRoads、OsmRoadNetwork、OsmWalks）
// 做出一樣細緻的街道：人行道、斑馬線、紅綠燈、停車格、NPC 的車道和行人的路線。
//
// 每一格各自計算（只看自己和隔壁），結果要和隔壁那一格算出來的對得起來：
//   - 路在格子邊界被切開。離路口 60 公尺以上的切口留著（兩格各做一段）；太靠近路口的切口接回去，整段歸其中一格
//   - 一段路歸「中點所在的那一格」，一個路口歸「路口所在的那一格」
// 座標：這一格的左上角是 (0, 0)，x 往東、z 往南，公尺。

import { clearBuildingsFromRoads } from '../xinyi/RoadClearance.js';
import { TUBE } from './tunnelShape.js';

const DM = 10; // 地圖資料的單位：公寸
const SIZE = 10000; // 一格幾公寸
const MARGIN = 2500; // 旁邊的格子看多遠（公寸）
const BUILDING_MARGIN = 120; // 旁邊的格子，房子看多遠（公尺）
const SAFE = 60; // 格子邊界的切口離路口至少這麼遠才留著（公尺）
const SPLIT_GAP = 12; // 兩個切口至少隔這麼遠（公尺）
const STUB = 12; // 不在格子邊界上的切口（OSM 自己分段）：離路口比這個近，也跟著另一邊
const SEAM = 6; // 切口離格子邊界多近（公寸）：邊界旁邊剛好有一個點時，地圖就切在那個點，不一定剛好在邊界上
const BIG_BUILDING = 900; // 比這個大（平方公尺）的房子，馬路穿過去也不整棟拿掉（車站、學校、工廠）
const RAISED = 1.5; // 橋面比地面高多少才算「在上面」（同一個位置，上面的橋和下面的路不相通）；隧道一樣，比地面低這麼多算「在下面」
export const SUNKEN = 2; // 路口在哪一層：0 地面、1 上面（橋）、2 下面（隧道、引道）
const NODE_SIGNAL = 1; // 和 MapData.js 一樣
const NODE_CROSSING = 2;

/** 每種道路：等級（和信義區 build-map 一樣 1～6）、一條車道多寬、預設幾線（雙向／單行）、地圖預設的寬度 */
const KINDS = {
  motorway: { rank: 6, lane: 3.6, edge: 2.4, two: 6, one: 3, width: 11 },
  trunk: { rank: 6, lane: 3.4, edge: 2.4, two: 4, one: 2, width: 13, narrow: true },
  primary: { rank: 5, lane: 3.3, edge: 0.8, two: 4, one: 2, width: 14, narrow: true },
  secondary: { rank: 4, lane: 3.2, edge: 0.8, two: 4, one: 2, width: 11, narrow: true },
  tertiary: { rank: 3, lane: 3.1, edge: 0.8, two: 2, one: 2, width: 8 },
  unclassified: { rank: 2, lane: 3, edge: 0.8, two: 2, one: 1, width: 6 },
  residential: { rank: 2, lane: 3, edge: 0.8, two: 2, one: 1, width: 5.5 },
  living_street: { rank: 1, lane: 3, edge: 0.8, two: 2, one: 1, width: 4.5, min: 5 },
  service: { rank: 1, lane: 3, edge: 0.8, two: 2, one: 1, width: 3.6, min: 4.6 },
  motorway_link: { rank: 5, lane: 3, edge: 0.8, two: 2, one: 1, width: 6.5 },
  trunk_link: { rank: 5, lane: 3, edge: 0.8, two: 2, one: 1, width: 6.5 },
  primary_link: { rank: 4, lane: 3, edge: 0.8, two: 2, one: 1, width: 6.5 },
  secondary_link: { rank: 3, lane: 3, edge: 0.8, two: 2, one: 1, width: 6 },
  tertiary_link: { rank: 2, lane: 3, edge: 0.8, two: 2, one: 1, width: 5.5 },
  busway: { rank: 3, lane: 3.3, edge: 0.8, two: 2, one: 1, width: 7 },
};
/** 沒有人行道的路：國道、快速道路和它們的匝道、公車專用道 */
const NO_SIDEWALK = new Set(['motorway', 'trunk', 'motorway_link', 'trunk_link', 'busway']);

// 市區還是鄉下：看路兩旁的房子多不多。鄉下、山上的路沒有人行道、停車格，路邊也沒有人走
const TOWN_CELL = 25; // 公尺
const TOWN_REACH = 2; // 往外看幾格（5×5 格，125 公尺見方）
const TOWN_COVER = 0.075; // 房子蓋住這麼多比例的地就算市區
const TOWN_MIN = 90; // 比這個短的一段（公尺）跟著前後一樣

/** 每 25 公尺一格：附近的地有多少比例蓋了房子（只看這一格自己的房子，每個視窗算出來都一樣） */
function townGrid(tile, ti, tj, core) {
  const n = SIZE / DM / TOWN_CELL;
  const cover = new Float32Array(n * n);
  // 信義區裡面的房子不在這份資料裡：那邊不算
  const inCore = (gx, gz) => {
    const x = (ti * SIZE) / DM + (gx + 0.5) * TOWN_CELL;
    const z = (tj * SIZE) / DM + (gz + 0.5) * TOWN_CELL;
    return x > core.minX && x < core.maxX && z > core.minZ && z < core.maxZ;
  };
  for (const b of tile.buildings) {
    if (b.removed) continue;
    let x = 0;
    let z = 0;
    const count = b.p.length / 2;
    for (let k = 0; k < b.p.length; k += 2) {
      x += b.p[k] / count;
      z += b.p[k + 1] / count;
    }
    // 大房子（工廠、賣場）不要把整區都變成市區
    const at = (v) => Math.min(n - 1, Math.max(0, Math.floor(v / TOWN_CELL)));
    cover[at(z) * n + at(x)] += Math.min(1500, area(b.p));
  }
  const out = new Float32Array(n * n);
  for (let gz = 0; gz < n; gz++) {
    for (let gx = 0; gx < n; gx++) {
      let sum = 0;
      let cells = 0;
      for (let dz = -TOWN_REACH; dz <= TOWN_REACH; dz++) {
        for (let dx = -TOWN_REACH; dx <= TOWN_REACH; dx++) {
          const x = gx + dx;
          const z = gz + dz;
          if (x < 0 || z < 0 || x >= n || z >= n || inCore(x, z)) continue;
          sum += cover[z * n + x];
          cells++;
        }
      }
      out[gz * n + gx] = cells ? sum / (cells * TOWN_CELL * TOWN_CELL) : 1;
    }
  }
  return { n, cover: out };
}

/** 這條路的每一小段（第 k 點到第 k+1 點）是不是市區 */
function townSegments(tile, r, ti, tj, core) {
  const { n, cover } = (tile.townGrid ??= townGrid(tile, ti, tj, core));
  const count = r.p.length / 2 - 1;
  const town = new Uint8Array(count);
  const length = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    const x = r.p[k * 2];
    const z = r.p[k * 2 + 1];
    const dx = r.p[k * 2 + 2] - x;
    const dz = r.p[k * 2 + 3] - z;
    length[k] = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(length[k] / TOWN_CELL));
    let sum = 0;
    for (let q = 0; q < steps; q++) {
      const f = (q + 0.5) / steps;
      const gx = Math.min(n - 1, Math.max(0, Math.floor((x + dx * f) / TOWN_CELL)));
      const gz = Math.min(n - 1, Math.max(0, Math.floor((z + dz * f) / TOWN_CELL)));
      sum += cover[gz * n + gx];
    }
    town[k] = sum / steps >= TOWN_COVER ? 1 : 0;
  }
  // 太短的一段併到旁邊
  for (let guard = 0; guard < 50; guard++) {
    let short = null;
    let runs = 0;
    for (let a = 0; a < count; ) {
      let b = a;
      let total = 0;
      while (b < count && town[b] === town[a]) total += length[b++];
      runs++;
      if (total < TOWN_MIN && (!short || total < short.total)) short = { a, b, total };
      a = b;
    }
    if (runs < 2 || !short) break;
    town.fill(1 - town[short.a], short.a, short.b);
  }
  return town;
}

/** 這條路幾線道（lanes：地圖上寫的；沒寫就用寬度推算） */
function laneCount(spec, width, oneway, lanes) {
  if (lanes) return lanes;
  const base = spec.width * (oneway && spec.narrow ? 0.62 : 1);
  if (Math.abs(width - base) < 0.06) return oneway ? spec.one : spec.two;
  return Math.max(1, Math.round((width - spec.edge) / spec.lane));
}

/** 每個方向幾線車道：和 RoadGraph 的 lanesPerDirection 一樣（橋上的標線和 NPC 開的車道才會對在一起） */
export function laneLayout(name, width, oneway, lanes = 0) {
  const spec = KINDS[name];
  if (!spec) return 1;
  const total = laneCount(spec, width, oneway, lanes);
  const full = Math.max(width, minRoadWidth(name, oneway));
  return Math.max(1, Math.min(oneway ? total : Math.floor(total / 2), Math.floor((oneway ? full : full / 2) / 2.4)));
}

/** 路面最窄的寬度：和 RoadGraph 一樣，但小巷子（兩旁的房子貼很近）不用那麼寬 */
export function minRoadWidth(name, oneway) {
  return KINDS[name]?.min && !oneway ? KINDS[name].min : oneway ? 3.6 : 6.4;
}

/**
 * tiles：Map（"i,j" → 解開的格子，roads 和已經讓開馬路的 buildings）；sample(x, z)：這一格座標的地面高度；
 * points(gi, gj)：那一格的紅綠燈、斑馬線、樹、公車站牌（[[x, z, …], …]，格子座標，公寸；見 readStreetPoints）
 */
export function assembleWindow({ i, j, tiles, roadClasses, sample, points, core }) {
  const nodeAt = new Map(); // 位置（公寸）＋上下層 → 節點編號
  const nodeX = [];
  const nodeZ = [];
  const nodeLevel = []; // 在哪一層：0 地面、1 橋上、2 隧道裡
  const nodeOpen = []; // 被視窗邊界截斷的那一頭（後面其實還有路）
  const nodeGrid = []; // 剛好在格子邊界上
  const node = (xi, zi, level) => {
    const key = ((xi + 30000) * 65536 + (zi + 30000)) * 4 + level;
    let n = nodeAt.get(key);
    if (n === undefined) {
      n = nodeX.length;
      nodeAt.set(key, n);
      nodeX.push(xi);
      nodeZ.push(zi);
      nodeLevel.push(level);
      nodeOpen.push(false);
      nodeGrid.push(xi % SIZE === 0 || zi % SIZE === 0);
    }
    return n;
  };

  // 1) 每一格的路 → 一條條「節點編號的折線」
  /** 這一段在信義區裡面（匝道的引道伸進去）：兩旁是信義區自己的路，只畫路面，沒有人行道、停車格 */
  const coreAt = (ids) => {
    const [a, b] = [ids[(ids.length - 1) >> 1], ids[ids.length >> 1]];
    const x = ((nodeX[a] + nodeX[b]) / 2 + i * SIZE) / DM;
    const z = ((nodeZ[a] + nodeZ[b]) / 2 + j * SIZE) / DM;
    return x > core.minX && x < core.maxX && z > core.minZ && z < core.maxZ;
  };
  let ways = [];
  const walks = [];
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) {
      const tile = tiles.get(`${i + di},${j + dj}`);
      if (!tile) continue;
      const own = di === 0 && dj === 0;
      for (const r of tile.roads) {
        if (r.ghost) continue;
        const name = roadClasses[r.cls];
        const n = r.p.length / 2;
        const xs = new Int32Array(n);
        const zs = new Int32Array(n);
        for (let k = 0; k < n; k++) {
          xs[k] = Math.round(r.p[k * 2] * DM) + di * SIZE;
          zs[k] = Math.round(r.p[k * 2 + 1] * DM) + dj * SIZE;
        }
        // 旁邊的格子：只留靠近這一格的幾段
        const runs = own ? [[0, n - 1]] : nearRuns(xs, zs);
        if (!runs.length) continue;
        // 路剛好在視窗外面換到下一段（OSM 分段）：下一段不在視窗裡，看起來像死路，其實後面還有路
        const beyond = (k) => xs[k] < -MARGIN || xs[k] > SIZE + MARGIN || zs[k] < -MARGIN || zs[k] > SIZE + MARGIN;
        if (name === 'pedestrian' || name === 'track') {
          if (!own || r.bridge) continue;
          const pts = [];
          for (let k = 0; k < n; k++) pts.push(xs[k] / DM, zs[k] / DM);
          walks.push({ kind: name, width: r.width, layer: 0, bridge: 0, area: 0, pts });
          continue;
        }
        const spec = KINDS[name];
        if (!spec) continue;
        const town = townSegments(tile, r, i + di, j + dj, core);
        const seam = (k) => [xs[k] - di * SIZE, zs[k] - dj * SIZE].some((v) => v <= SEAM || v >= SIZE - SEAM);
        for (const [k0, k1] of townRuns(runs, town)) {
          const ids = [];
          const decks = r.bridge ? [] : null;
          for (let k = k0; k <= k1; k++) {
            const above = r.bridge ? r.deck[k] - sample(xs[k] / DM, zs[k] / DM) : 0;
            const id = node(xs[k], zs[k], above > RAISED ? 1 : above < -RAISED ? SUNKEN : 0);
            if (ids.length && ids[ids.length - 1] === id) continue;
            ids.push(id);
            decks?.push(r.deck[k]);
          }
          if (ids.length < 2) continue;
          if (k0 === 0 && seam(0)) nodeGrid[ids[0]] = true;
          if (k1 === n - 1 && seam(n - 1)) nodeGrid[ids[ids.length - 1]] = true;
          if (runs.some((q) => q[0] === k0) && (k0 > 0 || beyond(0))) nodeOpen[ids[0]] = true;
          if (runs.some((q) => q[1] === k1) && (k1 < n - 1 || beyond(n - 1))) nodeOpen[ids[ids.length - 1]] = true;
          if (r.oneway === 2) {
            ids.reverse();
            decks?.reverse();
          }
          ways.push({ name, oneway: r.oneway !== 0, width: r.width, lanes: r.lanes, layer: r.layer, bridge: r.bridge, clear: r.layer === TUBE ? r.clear : Infinity, town: town[k0] === 1, bare: coreAt(ids), ids, decks });
        }
      }
    }
  }

  // 信義區裡面、地面上，兩條匝道在這裡折返（永吉路的入口、出口匝道都接到信義區自己的一小段路）：不是同一條路，不要接起來
  const turnsBack = (id, a, b) => {
    if (nodeLevel[id] !== 0) return false;
    const x = (nodeX[id] + i * SIZE) / DM;
    const z = (nodeZ[id] + j * SIZE) / DM;
    if (x < core.minX || x > core.maxX || z < core.minZ || z > core.maxZ) return false;
    return (nodeX[a] - nodeX[id]) * (nodeX[b] - nodeX[id]) + (nodeZ[a] - nodeZ[id]) * (nodeZ[b] - nodeZ[id]) > 0;
  };
  ways = matchTown(ways, { nodeX, nodeZ, nodeGrid, i, j });
  ways = joinWays(ways, nodeX.length, turnsBack);
  ways = splitAtBorders(ways, { nodeX, nodeZ, nodeOpen, nodeGrid });

  // 2) 紅綠燈、斑馬線標記；行道樹、公車站牌
  const flags = new Uint8Array(nodeX.length);
  const trees = [];
  const busStops = [];
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) {
      const lists = points?.(i + di, j + dj);
      if (!lists) continue;
      [NODE_SIGNAL, NODE_CROSSING].forEach((flag, q) => {
        const list = lists[q];
        for (let k = 0; k < list.length; k += 2) {
          const key = ((list[k] + di * SIZE + 30000) * 65536 + (list[k + 1] + dj * SIZE + 30000)) * 4;
          const n = nodeAt.get(key) ?? nodeAt.get(key + 1);
          if (n !== undefined) flags[n] |= flag;
        }
      });
      if (di === 0 && dj === 0) for (const v of lists[2]) trees.push(v / DM);
      for (let k = 0; k < lists[3].length; k += 2) busStops.push(lists[3][k] / DM + (di * SIZE) / DM, lists[3][k + 1] / DM + (dj * SIZE) / DM);
    }
  }

  const roadNodes = new Array(nodeX.length * 3);
  for (let n = 0; n < nodeX.length; n++) {
    roadNodes[n * 3] = nodeX[n] / DM;
    roadNodes[n * 3 + 1] = nodeZ[n] / DM;
    roadNodes[n * 3 + 2] = flags[n];
  }
  const roads = ways.map((w) => {
    const spec = KINDS[w.name];
    const deckOf = w.decks ? new Map(w.ids.map((id, k) => [id, w.decks[k]])) : null;
    return {
      kind: w.name,
      rank: spec.rank,
      name: '',
      lanes: laneCount(spec, w.width, w.oneway, w.lanes),
      oneway: w.oneway ? 1 : 0,
      width: w.width,
      minWidth: minRoadWidth(w.name, w.oneway),
      layer: 0, // 一樣高的路才會連在一起；高架的用 raised
      bridge: w.bridge ? 1 : 0,
      raised: Boolean(w.bridge),
      deckOf,
      clear: w.clear, // 隧道裡面多高（最低的地方）
      town: w.town, // 市區（兩旁有房子）
      sidewalk: NO_SIDEWALK.has(w.name) || !w.town || w.bare ? 'no' : '',
      noCars: w.name === 'busway' ? 1 : 0,
      park: spec.rank >= 2 && !w.name.endsWith('_link') && w.town && !w.bare, // 可不可以有路邊停車格
      nodes: w.ids,
    };
  });

  // 3) 房子（只用來看路旁邊有多少空間、路燈和樹不要種進房子裡）
  const buildings = [];
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) {
      const tile = tiles.get(`${i + di},${j + dj}`);
      if (!tile) continue;
      const ox = di * (SIZE / DM);
      const oz = dj * (SIZE / DM);
      for (const b of tile.buildings) {
        if (b.removed) continue;
        const p = b.p;
        const n = p.length;
        if (n < 6) continue;
        if (di || dj) {
          const x = p[0] + ox;
          const z = p[1] + oz;
          if (x < -BUILDING_MARGIN || z < -BUILDING_MARGIN || x > SIZE / DM + BUILDING_MARGIN || z > SIZE / DM + BUILDING_MARGIN) continue;
        }
        const ring = new Array(n);
        for (let k = 0; k < n; k += 2) {
          ring[k] = p[k] + ox;
          ring[k + 1] = p[k + 1] + oz;
        }
        buildings.push({ ring, minH: b.mh, h: b.h, mine: di || dj ? null : b });
      }
    }
  }

  return { roadNodes, roads, walks, areas: [], buildings, points: { trees, busStops }, open: nodeOpen, level: nodeLevel };
}

/** 讀 street.bin（格式見 tools/north/build-tiles.mjs）：回傳 (格子 i, j) → [紅綠燈, 斑馬線, 樹, 公車站牌] */
export function readStreetPoints(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x31504347) throw new Error('不是街道的點');
  const cells = new Map();
  let o = 8;
  for (let n = dv.getUint32(4, true); n > 0; n--) {
    const i = dv.getInt16(o, true);
    const j = dv.getInt16(o + 2, true);
    const counts = [0, 1, 2, 3].map((k) => dv.getUint16(o + 4 + k * 2, true));
    o += 12;
    cells.set(
      `${i},${j}`,
      counts.map((c) => {
        const list = new Int16Array(c * 2);
        for (let k = 0; k < c * 2; k++, o += 2) list[k] = dv.getInt16(o, true);
        return list;
      }),
    );
  }
  return (i, j) => cells.get(`${i},${j}`) ?? null;
}

/**
 * 房子讓開馬路（和信義區一樣的做法）：外牆蓋到車道上的往後推，直接改 tile.buildings 的形狀；
 * 馬路從中間穿過去的小房子（資料錯誤、有頂的通道）拿掉，標記 removed。
 * 兩個背景執行緒都先做這一步，看到的房子和街道用的房子才會一樣。sample(x, z)：這一格的地面高度。
 */
export function clearTileBuildings(tile, roadClasses, sample) {
  const edges = [];
  for (const r of tile.roads) {
    if (r.ghost || r.bridge) continue;
    const name = roadClasses[r.cls];
    const spec = KINDS[name];
    if (!spec) continue;
    const count = r.p.length / 2;
    const x = new Float64Array(count);
    const z = new Float64Array(count);
    for (let k = 0; k < count; k++) {
      x[k] = r.p[k * 2];
      z[k] = r.p[k * 2 + 1];
    }
    edges.push({ internal: false, line: { x, z, count }, half: Math.max(r.width, minRoadWidth(name, r.oneway !== 0)) / 2, push: spec.rank <= 1 });
  }
  const list = tile.buildings.map((b) => ({ ring: b.p, minH: b.mh, h: b.h, part: area(b.p) > BIG_BUILDING, source: b }));
  const decks = deckStrips(tile);
  const before = decks.length ? list.map((q) => q.ring.slice()) : null;
  const stats = clearBuildingsFromRoads(list, { edges, through: 2.5 });
  list.forEach((q, n) => {
    if (q.removed) q.source.removed = true;
    // 被推到旁邊的高架橋上：放回原來的位置（原始資料已經把擋到橋面、車道的部分切掉了）
    else if (before && q.ring.some((v, k) => v !== before[n][k]) && hitsDeck(q, decks, sample)) q.ring.set(before[n]);
  });
  return stats;
}

/** 這一格的橋面：[x0, z0, 方向, 長度, 半寬, 兩頭的高度] */
function deckStrips(tile) {
  const out = [];
  for (const r of tile.roads) {
    if (!r.bridge || r.layer === TUBE) continue;
    for (let k = 0; k + 3 < r.p.length; k += 2) {
      const dx = r.p[k + 2] - r.p[k];
      const dz = r.p[k + 3] - r.p[k + 1];
      const len = Math.hypot(dx, dz);
      if (len > 0.1) out.push([r.p[k], r.p[k + 1], dx / len, dz / len, len, r.width / 2, r.deck[k / 2], r.deck[k / 2 + 1]]);
    }
  }
  return out;
}

/** 房子的外牆有沒有伸到橋面上（橋在房子上面、下面過去的不算） */
function hitsDeck({ ring, minH, h }, decks, sample) {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (let k = 0; k < ring.length; k += 2) {
    x0 = Math.min(x0, ring[k]);
    x1 = Math.max(x1, ring[k]);
    z0 = Math.min(z0, ring[k + 1]);
    z1 = Math.max(z1, ring[k + 1]);
  }
  const ground = sample(ring[0], ring[1]);
  for (const [ax, az, tx, tz, len, half, ha, hb] of decks) {
    if (Math.max(ax, ax + tx * len) + half < x0 || Math.min(ax, ax + tx * len) - half > x1 || Math.max(az, az + tz * len) + half < z0 || Math.min(az, az + tz * len) - half > z1) continue;
    if (Math.min(ha, hb) - 1.4 > ground + h || Math.max(ha, hb) + 4.5 < ground + minH) continue;
    for (let k = 0, n = ring.length; k < n; k += 2) {
      const q = (k + 2) % n;
      const wx = ring[q] - ring[k];
      const wz = ring[q + 1] - ring[k + 1];
      const steps = Math.max(1, Math.ceil(Math.hypot(wx, wz)));
      for (let s = 0; s < steps; s++) {
        const px = ring[k] + (wx * s) / steps - ax;
        const pz = ring[k + 1] + (wz * s) / steps - az;
        const along = px * tx + pz * tz;
        if (along >= 0 && along <= len && Math.abs(pz * tx - px * tz) < half - 0.1) return true;
      }
    }
  }
  return false;
}

function area(p) {
  let a = 0;
  for (let k = 0, n = p.length; k < n; k += 2) {
    const q = (k + 2) % n;
    a += p[k] * p[q + 1] - p[q] * p[k + 1];
  }
  return Math.abs(a / 2);
}

/** 折線上靠近中間那一格的幾段：[[從第幾點, 到第幾點], …] */
function nearRuns(xs, zs) {
  const runs = [];
  let start = -1;
  const lo = -MARGIN;
  const hi = SIZE + MARGIN;
  for (let k = 0; k < xs.length - 1; k++) {
    const near = Math.max(xs[k], xs[k + 1]) >= lo && Math.min(xs[k], xs[k + 1]) <= hi && Math.max(zs[k], zs[k + 1]) >= lo && Math.min(zs[k], zs[k + 1]) <= hi;
    if (near && start < 0) start = k;
    if (!near && start >= 0) {
      runs.push([start, k]);
      start = -1;
    }
  }
  if (start >= 0) runs.push([start, xs.length - 1]);
  return runs;
}

/** 市區、鄉下交界的地方再切開 */
function townRuns(runs, town) {
  const out = [];
  for (const [k0, k1] of runs) {
    let start = k0;
    for (let k = k0 + 1; k <= k1; k++) {
      if (k < k1 && town[k] === town[k - 1]) continue;
      out.push([start, k]);
      start = k;
    }
  }
  return out;
}

/** 除了是不是市區，兩段路的樣子一不一樣 */
const sameRoad = (a, b) => a.name === b.name && a.oneway === b.oneway && a.bridge === b.bridge && a.bare === b.bare && a.lanes === b.lanes && Math.abs(a.width - b.width) < 0.05;

/**
 * 切口（格子邊界、OSM 自己分段）離路口很近、兩邊只差在「是不是市區」（每一格、每一段各自算）：從切口到路口的那一小段跟著另一邊。
 * 不然接不起來，路口旁邊剩下 1～5 公尺的路，車子轉不進去。照位置的順序做，兩格算出來的才會一樣
 */
function matchTown(ways, { nodeX, nodeZ, nodeGrid, i, j }) {
  const arms = new Uint8Array(nodeX.length); // 這個點接了幾段路
  const ends = new Map(); // 節點 → [{ way, atStart }]
  for (const w of ways) {
    const last = w.ids.length - 1;
    w.ids.forEach((id, k) => {
      arms[id] += k === 0 || k === last ? 1 : 2;
    });
    for (const atStart of [true, false]) {
      const id = atStart ? w.ids[0] : w.ids[last];
      if (!ends.has(id)) ends.set(id, []);
      ends.get(id).push({ way: w, atStart });
    }
  }
  /** 從切口沿著這段路走，多遠遇到路口：{ d, k 第幾個點 } */
  const reach = ({ way, atStart }) => {
    const { ids } = way;
    const step = atStart ? 1 : -1;
    let d = 0;
    for (let k = atStart ? 0 : ids.length - 1; ; k += step) {
      const next = k + step;
      if (next < 0 || next >= ids.length) return { d, k, whole: true };
      d += Math.hypot(nodeX[ids[next]] - nodeX[ids[k]], nodeZ[ids[next]] - nodeZ[ids[k]]) / DM;
      if (arms[ids[next]] !== 2) return { d, k: next, whole: next === 0 || next === ids.length - 1 };
    }
  };
  const cuts = [...ends].filter(([id, list]) => arms[id] === 2 && list.length === 2 && list[0].way !== list[1].way && list[0].way.town !== list[1].way.town && sameRoad(list[0].way, list[1].way));
  const place = (id) => [nodeX[id] + i * SIZE, nodeZ[id] + j * SIZE];
  cuts.sort(([a], [b]) => {
    const [ax, az] = place(a);
    const [bx, bz] = place(b);
    return ax - bx || az - bz || a - b;
  });
  const out = ways.slice();
  for (const [id, list] of cuts) {
    const [a, b] = list;
    if (a.way.town === b.way.town) continue; // 前面已經改過
    const ra = reach(a);
    const rb = reach(b);
    if (Math.min(ra.d, rb.d) >= (nodeGrid[id] ? SAFE : STUB)) continue;
    const near = ra.d < rb.d || (ra.d === rb.d && a.way.town) ? a : b;
    const { k, whole } = near === a ? ra : rb;
    const { way, atStart } = near;
    if (whole) {
      way.town = !way.town;
      continue;
    }
    // 路口在這段路的中間：從路口切開，只改切口這一邊
    const rest = { ...way, ids: atStart ? way.ids.slice(k) : way.ids.slice(0, k + 1), decks: way.decks && (atStart ? way.decks.slice(k) : way.decks.slice(0, k + 1)) };
    const far = atStart ? way.ids[way.ids.length - 1] : way.ids[0];
    way.ids = atStart ? way.ids.slice(0, k + 1) : way.ids.slice(k);
    way.decks = way.decks && (atStart ? way.decks.slice(0, k + 1) : way.decks.slice(k));
    way.town = !way.town;
    for (const end of ends.get(far) ?? []) if (end.way === way && end.atStart !== atStart) end.way = rest;
    out.push(rest);
  }
  return out;
}

/** 同一條路被切成好幾段（格子邊界、OSM 自己分段）：中間沒有岔路、寬度等級都一樣的接回去 */
function joinWays(ways, nodeCount, turnsBack) {
  const inner = new Uint8Array(nodeCount); // 有路從中間經過
  const ends = new Map(); // 節點 → [{ way, atStart }]
  for (const w of ways) {
    for (let k = 1; k < w.ids.length - 1; k++) inner[w.ids[k]] = 1;
    for (const atStart of [true, false]) {
      const id = atStart ? w.ids[0] : w.ids[w.ids.length - 1];
      if (!ends.has(id)) ends.set(id, []);
      ends.get(id).push({ way: w, atStart });
    }
  }
  const same = (a, b) => a.town === b.town && sameRoad(a, b);
  const partner = (w, atStart) => {
    const id = atStart ? w.ids[0] : w.ids[w.ids.length - 1];
    if (inner[id]) return null;
    const list = ends.get(id);
    if (list.length !== 2) return null;
    const other = list[0].way === w && list[0].atStart === atStart ? list[1] : list[0];
    if (other.way === w || !same(w, other.way)) return null;
    if (w.oneway && other.atStart === atStart) return null; // 單行道：頭接尾
    const beside = (q, start) => (start ? q.ids[1] : q.ids[q.ids.length - 2]);
    if (turnsBack(id, beside(w, atStart), beside(other.way, other.atStart))) return null;
    return other;
  };
  const used = new Set();
  const out = [];
  for (const seed of ways) {
    if (used.has(seed)) continue;
    // 往前找到這一串的開頭（單行道往回走；雙向道路任一邊都可以）
    let head = { way: seed, atStart: true };
    for (let guard = 0; guard < 10000; guard++) {
      const back = partner(head.way, head.atStart);
      if (!back || back.way === seed) break;
      head = { way: back.way, atStart: !back.atStart };
    }
    // 從開頭一路接到底
    const chain = { ...head.way, ids: [], decks: head.way.decks ? [] : null, clear: Infinity };
    let at = head;
    for (let guard = 0; guard < 10000; guard++) {
      used.add(at.way);
      chain.clear = Math.min(chain.clear, at.way.clear);
      const ids = at.atStart ? at.way.ids : at.way.ids.slice().reverse();
      const decks = at.way.decks && (at.atStart ? at.way.decks : at.way.decks.slice().reverse());
      const from = chain.ids.length ? 1 : 0;
      for (let k = from; k < ids.length; k++) {
        chain.ids.push(ids[k]);
        if (decks) chain.decks.push(decks[k]);
      }
      const next = partner(at.way, !at.atStart);
      if (!next || used.has(next.way)) break;
      at = { way: next.way, atStart: next.atStart };
    }
    out.push(chain);
  }
  return out;
}

/** 格子邊界上的切口：離兩頭的路口都有 60 公尺以上的切開，太近的不切（整段歸其中一格） */
function splitAtBorders(ways, { nodeX, nodeZ, nodeOpen, nodeGrid }) {
  const uses = new Uint16Array(nodeX.length);
  for (const w of ways) {
    for (const id of w.ids) uses[id]++;
    uses[w.ids[0]]++;
    uses[w.ids[w.ids.length - 1]]++;
  }
  const out = [];
  for (const w of ways) {
    const { ids } = w;
    const n = ids.length;
    const s = new Float64Array(n);
    for (let k = 1; k < n; k++) s[k] = s[k - 1] + Math.hypot(nodeX[ids[k]] - nodeX[ids[k - 1]], nodeZ[ids[k]] - nodeZ[ids[k - 1]]) / DM;
    // 每個點往前、往後最近的路口（或路的盡頭）多遠；被視窗截斷的那一頭當作很遠
    const prev = new Float64Array(n);
    const next = new Float64Array(n);
    const fixed = (k) => (k === 0 || k === n - 1 ? (nodeOpen[ids[k]] ? -1 : 1) : uses[ids[k]] >= 2 ? 1 : 0);
    let last = -Infinity;
    for (let k = 0; k < n; k++) {
      prev[k] = s[k] - last;
      if (fixed(k) === 1) last = s[k];
    }
    last = Infinity;
    for (let k = n - 1; k >= 0; k--) {
      next[k] = last - s[k];
      if (fixed(k) === 1) last = s[k];
    }
    // 要切的點；靠得很近的幾個只切一個（不然中間那一小段短到沒有車道，前後就斷了）。挑哪一個只看位置，兩格才會切在同一點
    const cuts = [];
    const exact = (k) => nodeX[ids[k]] % SIZE === 0 || nodeZ[ids[k]] % SIZE === 0;
    const first = (a, b) => (exact(a) !== exact(b) ? exact(a) : nodeX[ids[a]] !== nodeX[ids[b]] ? nodeX[ids[a]] < nodeX[ids[b]] : nodeZ[ids[a]] < nodeZ[ids[b]]);
    let seen = -Infinity; // 這一群最後一個點
    for (let k = 1; k < n - 1; k++) {
      if (!nodeGrid[ids[k]] || uses[ids[k]] >= 2 || prev[k] < SAFE || next[k] < SAFE) continue;
      if (s[k] - seen >= SPLIT_GAP) cuts.push(k);
      else if (first(k, cuts[cuts.length - 1])) cuts[cuts.length - 1] = k;
      seen = s[k];
    }
    let start = 0;
    for (const k of [...cuts, n - 1]) {
      out.push({ ...w, ids: ids.slice(start, k + 1), decks: w.decks && w.decks.slice(start, k + 1) });
      start = k;
    }
  }
  return out;
}

/** 這個位置（公尺）歸不歸這一格 */
export const inTile = (x, z) => x >= 0 && z >= 0 && x < SIZE / DM && z < SIZE / DM;
