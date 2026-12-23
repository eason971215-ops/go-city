// 把下載的原始地圖資料整理成遊戲用的地圖檔（只在資料更新時執行）：
//   node tools/build-map.mjs data/raw data/xinyi-map.json
//   然後 node tools/split-map.mjs data/xinyi-map.json public/data/xinyi（[分區載入] 切成小塊給遊戲讀）
// 輸入：data/raw/xinyi-osm.json（OpenStreetMap）、data/raw/terrain/*.png（地形高度）、data/raw/source.json
// 輸出：遊戲直接讀取的 JSON（座標已換成公尺，x 往東、z 往南）
// 原點：source.json 的 origin（2026-12-21 地圖擴大到松山機場後，原點仍固定在原本信義區的中心，舊座標都不變）；沒有 origin 時用範圍中心。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { decodePng } from './png.mjs';

const rawDir = resolve(process.argv[2] ?? 'data/raw');
const outFile = resolve(process.argv[3] ?? 'data/xinyi-map.json');
const source = JSON.parse(readFileSync(join(rawDir, 'source.json'), 'utf8'));
const osm = JSON.parse(readFileSync(join(rawDir, source.osm.file), 'utf8'));
const { bbox } = source;

// ---------------------------------------------------------------------------
// 座標換算：經緯度 → 公尺
const lat0 = source.origin?.lat ?? (bbox.south + bbox.north) / 2;
const lon0 = source.origin?.lon ?? (bbox.west + bbox.east) / 2;
const phi = (lat0 * Math.PI) / 180;
const M_LAT = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi) - 0.0023 * Math.cos(6 * phi);
const M_LON = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + 0.118 * Math.cos(5 * phi);
const toX = (lon) => (lon - lon0) * M_LON;
const toZ = (lat) => -(lat - lat0) * M_LAT;
const toLon = (x) => lon0 + x / M_LON;
const toLat = (z) => lat0 - z / M_LAT;
const r1 = (v) => Math.round(v * 10) / 10;
const bounds = { minX: r1(toX(bbox.west)), maxX: r1(toX(bbox.east)), minZ: r1(toZ(bbox.north)), maxZ: r1(toZ(bbox.south)) };

// 同一個編號永遠得到同一個亂數（建築高度預設值用）
function hash01(n) {
  let x = Math.imul((n % 2147483647) ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// 1) 地形：Terrarium 高度圖 → 去掉雜訊 → 只留下山的起伏（城市平地 = 0）
function buildHeightField() {
  const Z = source.terrain.zoom;
  const [x0, x1] = source.terrain.x;
  const [y0, y1] = source.terrain.y;
  const W = (x1 - x0 + 1) * 256;
  const H = (y1 - y0 + 1) * 256;
  const raw = new Float32Array(W * H);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const { pixels, channels, width } = decodePng(readFileSync(join(rawDir, 'terrain', `z${Z}_${tx}_${ty}.png`)));
      for (let py = 0; py < 256; py++) {
        for (let px = 0; px < 256; px++) {
          const i = (py * width + px) * channels;
          raw[((ty - y0) * 256 + py) * W + (tx - x0) * 256 + px] = pixels[i] * 256 + pixels[i + 1] + pixels[i + 2] / 256 - 32768;
        }
      }
    }
  }
  // 中位數濾波（去掉尖刺）＋ 高斯模糊（去掉小起伏）
  const median = new Float32Array(W * H);
  const R = 5;
  const window = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      window.length = 0;
      for (let dy = -R; dy <= R; dy++) {
        const yy = Math.min(H - 1, Math.max(0, y + dy));
        for (let dx = -R; dx <= R; dx++) window.push(raw[yy * W + Math.min(W - 1, Math.max(0, x + dx))]);
      }
      window.sort((a, b) => a - b);
      median[y * W + x] = window[window.length >> 1];
    }
  }
  const blur = (src, sigma) => {
    const radius = Math.ceil(sigma * 2.5);
    const kernel = [];
    let sum = 0;
    for (let k = -radius; k <= radius; k++) {
      const w = Math.exp((-k * k) / (2 * sigma * sigma));
      kernel.push(w);
      sum += w;
    }
    for (let k = 0; k < kernel.length; k++) kernel[k] /= sum;
    const tmp = new Float32Array(W * H);
    const out = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let v = 0;
        for (let k = -radius; k <= radius; k++) v += src[y * W + Math.min(W - 1, Math.max(0, x + k))] * kernel[k + radius];
        tmp[y * W + x] = v;
      }
    }
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let v = 0;
        for (let k = -radius; k <= radius; k++) v += tmp[Math.min(H - 1, Math.max(0, y + k)) * W + x] * kernel[k + radius];
        out[y * W + x] = v;
      }
    }
    return out;
  };
  const smooth = blur(median, 3);

  const n = 2 ** Z * 256;
  const sample = (lat, lon) => {
    const r = (lat * Math.PI) / 180;
    const fx = ((lon + 180) / 360) * n - x0 * 256 - 0.5;
    const fy = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n - y0 * 256 - 0.5;
    const ix = Math.max(0, Math.min(W - 2, Math.floor(fx)));
    const iy = Math.max(0, Math.min(H - 2, Math.floor(fy)));
    const tx = Math.max(0, Math.min(1, fx - ix));
    const ty = Math.max(0, Math.min(1, fy - iy));
    const a = smooth[iy * W + ix];
    const b = smooth[iy * W + ix + 1];
    const c = smooth[(iy + 1) * W + ix];
    const d = smooth[(iy + 1) * W + ix + 1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  };

  // 高度圖涵蓋範圍（公尺）
  const lonW = (x0 * 256) / n * 360 - 180;
  const lonE = (((x1 + 1) * 256) / n) * 360 - 180;
  const latOf = (py) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / n))) * 180) / Math.PI;
  const latN = latOf(y0 * 256);
  const latS = latOf((y1 + 1) * 256);
  const cell = 10;
  const gx0 = Math.ceil(toX(lonW) / cell) * cell;
  const gx1 = Math.floor(toX(lonE) / cell) * cell;
  const gz0 = Math.ceil(toZ(latN) / cell) * cell;
  const gz1 = Math.floor(toZ(latS) / cell) * cell;
  const cols = Math.round((gx1 - gx0) / cell) + 1;
  const rows = Math.round((gz1 - gz0) / cell) + 1;
  // 城市平地的雜訊大約到 30 公尺；超過的部分才是山。用平滑的「軟最大值」接起來，山腳不會有折角
  const FLOOR = 32;
  const KNEE = 8;
  const relief = (h) => {
    const r = h - FLOOR;
    return Math.max(0, (r + Math.sqrt(r * r + KNEE * KNEE)) / 2 - KNEE / 2);
  };
  const data = new Int16Array(cols * rows);
  let maxRelief = 0;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const h = relief(sample(toLat(gz0 + j * cell), toLon(gx0 + i * cell)));
      maxRelief = Math.max(maxRelief, h);
      data[j * cols + i] = Math.round(h * 10); // 單位：公寸
    }
  }
  // 高度資料在市區有大樓造成的假山丘（數十公尺）：只保留「又大又高」的真山（象山、四獸山），其他一律壓平
  const label = new Int32Array(cols * rows).fill(-1);
  let removed = 0;
  for (let start = 0; start < cols * rows; start++) {
    if (label[start] !== -1 || data[start] < 5) continue;
    const stack = [start];
    const members = [];
    label[start] = start;
    let peak = 0;
    while (stack.length > 0) {
      const k = stack.pop();
      members.push(k);
      peak = Math.max(peak, data[k]);
      const i = k % cols;
      const j = (k - i) / cols;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ni = i + di;
        const nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
        const nk = nj * cols + ni;
        if (label[nk] !== -1 || data[nk] < 5) continue;
        label[nk] = start;
        stack.push(nk);
      }
    }
    const real = peak >= 600 && members.length >= 2000; // 最高點至少高出 60 公尺、面積至少 0.2 平方公里
    if (!real) {
      for (const k of members) data[k] = 0;
      removed += members.length;
    }
  }
  for (let k = 0; k < data.length; k++) if (data[k] < 5) data[k] = 0;
  maxRelief = 0;
  for (let k = 0; k < data.length; k++) maxRelief = Math.max(maxRelief, data[k] / 10);
  console.log(`地形：${cols}×${rows} 格（每格 ${cell} 公尺），最高的山 ${maxRelief.toFixed(0)} 公尺（高於市區平地），壓平假山丘 ${removed} 格`);
  return { x0: gx0, z0: gz0, cell, cols, rows, scale: 0.1, data: Buffer.from(data.buffer).toString('base64') };
}

// ---------------------------------------------------------------------------
// 2) OpenStreetMap
const nodes = new Map(); // 節點編號 → { x, z, tags }
const ways = new Map();
const relations = [];
for (const e of osm.elements) {
  if (e.type === 'node') {
    const existing = nodes.get(e.id);
    if (existing) {
      if (e.tags) existing.tags = e.tags;
    } else {
      nodes.set(e.id, { x: toX(e.lon), z: toZ(e.lat), tags: e.tags ?? null });
    }
  } else if (e.type === 'way') {
    ways.set(e.id, e);
  } else if (e.type === 'relation') {
    relations.push(e);
  }
}
const coordsOf = (ids) => ids.map((id) => nodes.get(id)).filter(Boolean);
const flat = (points) => points.flatMap((p) => [r1(p.x), r1(p.z)]);

function parseMeters(value) {
  if (value === undefined || value === null) return null;
  const m = String(value).match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}

function polygonArea(points) {
  let a = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) a += (points[j].x + points[i].x) * (points[j].z - points[i].z);
  return a / 2;
}

function centroid(points) {
  let x = 0;
  let z = 0;
  for (const p of points) {
    x += p.x;
    z += p.z;
  }
  return { x: x / points.length, z: z / points.length };
}

function insidePolygon(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

/** 封閉多邊形：去掉重複的最後一點，統一成逆時針（從上往下看，x 往東、z 往南） */
function cleanRing(points) {
  const ring = points.slice();
  if (ring.length > 1 && ring[0] === ring[ring.length - 1]) ring.pop();
  if (ring.length < 3) return null;
  if (polygonArea(ring) < 0) ring.reverse();
  return ring;
}

/** 把多邊形關係（multipolygon）的線段接成完整的外框 */
function assembleRings(memberWays) {
  const pending = memberWays.map((w) => w.nodes.slice());
  const rings = [];
  while (pending.length > 0) {
    let current = pending.shift();
    let guard = 0;
    while (current[0] !== current[current.length - 1] && guard++ < 1000) {
      const end = current[current.length - 1];
      const index = pending.findIndex((p) => p[0] === end || p[p.length - 1] === end);
      if (index < 0) break;
      const next = pending.splice(index, 1)[0];
      current = current.concat(next[0] === end ? next.slice(1) : next.slice(0, -1).reverse());
    }
    if (current[0] === current[current.length - 1]) rings.push(coordsOf(current));
  }
  return rings;
}

// --- 道路 ---------------------------------------------------------------
// 每種道路的預設車道數（雙向的總數）與車道寬
const ROAD_KINDS = {
  motorway: { lanes: 4, laneWidth: 3.5, rank: 6 },
  trunk: { lanes: 4, laneWidth: 3.4, rank: 6 },
  primary: { lanes: 4, laneWidth: 3.3, rank: 5 },
  secondary: { lanes: 4, laneWidth: 3.2, rank: 4 },
  tertiary: { lanes: 2, laneWidth: 3.2, rank: 3 },
  unclassified: { lanes: 2, laneWidth: 3.0, rank: 2 },
  residential: { lanes: 2, laneWidth: 2.9, rank: 2 },
  living_street: { lanes: 2, laneWidth: 2.7, rank: 1 },
  service: { lanes: 2, laneWidth: 2.6, rank: 1 },
  busway: { lanes: 2, laneWidth: 3.3, rank: 3 },
};
const LINK = /^(motorway|trunk|primary|secondary|tertiary)_link$/;
const WALK_KINDS = { footway: 2.2, path: 1.8, steps: 2.0, pedestrian: 6, cycleway: 2.2, track: 3 };

const roadNodeIndex = new Map(); // OSM 節點 → 道路節點編號
const roadNodes = []; // [x, z, 旗標]
const NODE_SIGNAL = 1;
const NODE_CROSSING = 2;
const NODE_STOP = 4;
function roadNode(id) {
  let index = roadNodeIndex.get(id);
  if (index !== undefined) return index;
  const n = nodes.get(id);
  if (!n) return -1;
  let flags = 0;
  const hw = n.tags?.highway;
  if (hw === 'traffic_signals' || n.tags?.crossing === 'traffic_signals') flags |= NODE_SIGNAL;
  if (hw === 'crossing') flags |= NODE_CROSSING;
  if (hw === 'stop') flags |= NODE_STOP;
  index = roadNodes.length / 3;
  roadNodes.push(r1(n.x), r1(n.z), flags);
  roadNodeIndex.set(id, index);
  return index;
}

const roads = [];
const walks = [];
const stats = { roads: 0, skippedTunnel: 0, walks: 0 };
for (const way of ways.values()) {
  const t = way.tags;
  if (!t?.highway) continue;
  const hw = t.highway;
  const link = LINK.exec(hw);
  const kindKey = link ? link[1] : hw;
  const indoor = t.indoor === 'yes' || hw === 'corridor' || (t.level && parseFloat(t.level) < 0);
  const tunnel = t.tunnel && t.tunnel !== 'no';
  if (ROAD_KINDS[kindKey]) {
    if (t.service === 'parking_aisle' || t.access === 'private' && hw === 'service' || t.area === 'yes') continue;
    if (tunnel || indoor) {
      stats.skippedTunnel++;
      continue;
    }
    const spec = ROAD_KINDS[kindKey];
    const oneway = t.oneway === 'yes' || t.oneway === '1' || t.junction === 'roundabout' ? 1 : t.oneway === '-1' ? -1 : 0;
    let lanes = parseInt(t.lanes, 10);
    if (!Number.isFinite(lanes) || lanes <= 0) lanes = link ? 1 : oneway ? Math.max(1, Math.round(spec.lanes / 2)) : spec.lanes;
    if (hw === 'service') lanes = oneway ? 1 : Math.min(lanes, 2);
    let width = parseMeters(t.width);
    if (!width || width < 2.5) width = lanes * spec.laneWidth + (spec.rank >= 4 ? 1.2 : 0.4);
    const ids = way.nodes.map(roadNode).filter((i) => i >= 0);
    if (ids.length < 2) continue;
    // 一般車輛不能開的路（公園裡的路、私人道路、送貨專用、車道出入口…）：照樣畫出來，但 NPC 車不開進去
    const access = t.motor_vehicle ?? t.motorcar ?? t.vehicle ?? t.access ?? '';
    const noCars = /^(no|private|permit|delivery|agricultural|forestry|emergency|military)$/.test(access) || t.service === 'driveway' || t.service === 'emergency_access' ? 1 : 0;
    roads.push({
      kind: link ? `${kindKey}_link` : hw,
      rank: link ? Math.max(2, spec.rank - 1) : spec.rank,
      name: t.name ?? '',
      lanes,
      oneway,
      width: r1(width),
      layer: parseInt(t.layer, 10) || 0,
      bridge: t.bridge && t.bridge !== 'no' ? 1 : 0,
      sidewalk: t.sidewalk ?? '',
      noCars,
      nodes: ids,
    });
    stats.roads++;
  } else if (WALK_KINDS[hw]) {
    if (tunnel || indoor) continue;
    if (t.footway === 'sidewalk' || t.footway === 'crossing' || t.footway === 'traffic_island') continue; // 人行道、斑馬線由道路自動產生
    const pts = coordsOf(way.nodes);
    if (pts.length < 2) continue;
    walks.push({ kind: hw, width: r1(parseMeters(t.width) ?? WALK_KINDS[hw]), area: t.area === 'yes' ? 1 : 0, layer: parseInt(t.layer, 10) || 0, bridge: t.bridge && t.bridge !== 'no' ? 1 : 0, pts: flat(pts) });
    stats.walks++;
  }
}

// --- 建築 ---------------------------------------------------------------
const LEVEL = 3.3;
function defaultLevels(kind, id) {
  const r = hash01(id);
  switch (kind) {
    case 'apartments':
      return r < 0.68 ? 4 + Math.floor(r * 4.4) : 7 + Math.floor((r - 0.68) * 40);
    case 'residential':
      return 3 + Math.floor(r * 4);
    case 'house':
    case 'detached':
      return 2 + Math.floor(r * 2);
    case 'commercial':
    case 'office':
    case 'retail':
    case 'hotel':
      return 6 + Math.floor(r * 10);
    case 'school':
    case 'university':
    case 'college':
    case 'kindergarten':
      return 3 + Math.floor(r * 3);
    case 'hospital':
      return 6 + Math.floor(r * 6);
    case 'temple':
    case 'shrine':
    case 'church':
      return 1 + Math.floor(r * 2);
    case 'garage':
    case 'garages':
    case 'shed':
    case 'kiosk':
    case 'greenhouse':
    case 'hut':
    case 'service':
      return 1;
    case 'industrial':
    case 'warehouse':
      return 2 + Math.floor(r * 2);
    default:
      return 3 + Math.floor(r * 4);
  }
}

const STYLE = {
  apartments: 'home',
  residential: 'home',
  house: 'home',
  detached: 'home',
  dormitory: 'home',
  commercial: 'office',
  office: 'office',
  retail: 'shop',
  hotel: 'office',
  school: 'public',
  university: 'public',
  college: 'public',
  kindergarten: 'public',
  hospital: 'public',
  public: 'public',
  government: 'public',
  civic: 'public',
  train_station: 'public',
  transportation: 'public',
  temple: 'temple',
  shrine: 'temple',
  church: 'temple',
  industrial: 'industrial',
  warehouse: 'industrial',
  garage: 'industrial',
  hangar: 'industrial',
  garages: 'industrial',
};

function heightInfo(t, id, kind) {
  let levels = parseMeters(t['building:levels']);
  let height = parseMeters(t.height);
  const minLevel = parseMeters(t['building:min_level']);
  let minHeight = parseMeters(t.min_height);
  if (minHeight === null && minLevel !== null) minHeight = minLevel * LEVEL;
  if (height === null) {
    if (levels === null) levels = defaultLevels(kind, id);
    height = (levels + (minLevel ?? 0)) * LEVEL + (parseMeters(t['roof:levels']) ?? 0) * LEVEL * 0.6;
  }
  if (levels === null) levels = Math.max(1, Math.round((height - (minHeight ?? 0)) / LEVEL));
  return { height: Math.max(2.5, height), minHeight: Math.max(0, minHeight ?? 0), levels };
}

/**
 * 地下的建築或建築部件（捷運站大廳、地下街、地下停車場）：地面上不畫。
 * 判斷方式：location=underground、layer 是負的、level 全部是負的（例如 "-1"、"-2;-1"），
 * 或地上 0 層、只有地下樓層（building:levels=0 加上 building:levels:underground）。
 */
const underground = { count: 0 };
function isUnderground(t) {
  if (t.location === 'underground') return true;
  if (t.layer && parseInt(t.layer, 10) < 0) return true;
  if (t.level !== undefined) {
    const levels = String(t.level).match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
    if (levels.length > 0 && levels.every((v) => v < 0)) return true;
  }
  const above = parseMeters(t['building:levels']);
  const below = parseMeters(t['building:levels:underground']);
  if (above === 0 && below !== null && below !== 0) return true;
  return false;
}

const buildingShapes = []; // { id, ring, holes, tags, part }
function addShape(id, rings, holes, tags, part) {
  for (const ringPoints of rings) {
    const ring = cleanRing(ringPoints);
    if (!ring) continue;
    const area = polygonArea(ring);
    if (area < 4) continue; // 太小（不到 2×2 公尺）就略過
    buildingShapes.push({ id, ring, area, holes: holes.map(cleanRing).filter(Boolean), tags, part });
  }
}
for (const way of ways.values()) {
  const t = way.tags;
  if (!t) continue;
  const isPart = Boolean(t['building:part']) && t['building:part'] !== 'no';
  // 機場的航廈、機棚：有些只標 aeroway 沒標 building，也當建築
  const isBuilding = (Boolean(t.building) && t.building !== 'no') || t.aeroway === 'terminal' || t.aeroway === 'hangar';
  if (!isPart && !isBuilding) continue;
  if (t.building === 'roof' || t['building:part'] === 'roof') continue; // 遮雨棚，先不做
  if (isUnderground(t)) {
    underground.count++;
    continue;
  }
  addShape(way.id, [coordsOf(way.nodes)], [], t, isPart);
}
for (const rel of relations) {
  const t = rel.tags ?? {};
  const isPart = Boolean(t['building:part']);
  if (!t.building && !isPart) continue;
  if (t.type !== 'multipolygon') continue;
  if (isUnderground(t)) {
    underground.count++;
    continue;
  }
  const outer = rel.members.filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => ways.get(m.ref)).filter(Boolean);
  const inner = rel.members.filter((m) => m.type === 'way' && m.role === 'inner').map((m) => ways.get(m.ref)).filter(Boolean);
  addShape(rel.id, assembleRings(outer), assembleRings(inner), t, isPart);
}

// 建築外框裡面如果有「建築部件」（例如台北 101 一節一節的造型），就畫部件、外框只用來算碰撞
const outlines = buildingShapes.filter((s) => !s.part);
const parts = buildingShapes.filter((s) => s.part);
for (const part of parts) {
  const c = centroid(part.ring);
  part.parent = null;
  for (const outline of outlines) {
    if (outline.area < part.area * 0.5) continue;
    if (insidePolygon(c, outline.ring)) {
      outline.hasParts = true;
      part.parent = outline;
      break;
    }
  }
}

const buildings = [];
const kindCounts = {};
for (const shape of buildingShapes) {
  const t = shape.tags;
  let kind = shape.part ? (t.building && t.building !== 'yes' ? t.building : shape.parent?.tags.building ?? 'yes') : t.building;
  if (!kind || kind === 'yes') kind = t.aeroway === 'terminal' ? 'transportation' : t.aeroway === 'hangar' ? 'hangar' : kind ?? 'yes';
  const info = heightInfo(t, shape.id, kind);
  const style = STYLE[kind] ?? (info.height > 30 ? 'office' : 'home');
  kindCounts[style] = (kindCounts[style] ?? 0) + 1;
  buildings.push({
    id: shape.id,
    style,
    kind,
    h: r1(info.height),
    minH: r1(info.minHeight),
    levels: info.levels,
    roof: t['roof:shape'] ?? '',
    color: t['building:colour'] ?? t.colour ?? '',
    // 1：建築部件（外框負責碰撞）；2：沒有外框的部件（自己負責碰撞）
    part: shape.part ? (shape.parent ? 1 : 2) : 0,
    // 有部件的外框：只用來算碰撞和畫小地圖，畫面上不畫（避免和部件重疊）
    outline: shape.hasParts ? 1 : 0,
    ring: flat(shape.ring),
    holes: shape.holes.map(flat),
    name: t.name ?? '',
    ...(t.aeroway === 'terminal' || t.aeroway === 'hangar' ? { aero: t.aeroway } : {}),
  });
}

// --- 綠地、水面、運動場、停車場… --------------------------------------------
function areaKind(t) {
  const { leisure, landuse, natural, amenity } = t;
  if (natural === 'water' || landuse === 'reservoir' || leisure === 'swimming_pool') return 'water';
  if (natural === 'wood' || landuse === 'forest' || natural === 'scrub') return 'forest';
  if (leisure === 'pitch' || leisure === 'track' || leisure === 'stadium' || leisure === 'sports_centre') return 'pitch';
  if (leisure === 'park' || leisure === 'garden' || leisure === 'playground' || leisure === 'common' || landuse === 'grass' || landuse === 'village_green' || landuse === 'recreation_ground' || natural === 'grassland' || landuse === 'cemetery' || landuse === 'allotments' || landuse === 'farmland')
    return 'grass';
  if (amenity === 'parking' && t.parking !== 'underground' && t.parking !== 'multi-storey') return 'parking';
  if (landuse === 'construction' || landuse === 'brownfield') return 'dirt';
  if (amenity === 'school' || amenity === 'university' || amenity === 'college' || amenity === 'kindergarten') return 'campus';
  return null;
}
const AREA_ORDER = { campus: 0, dirt: 1, parking: 2, grass: 3, forest: 4, pitch: 5, water: 6 };
const areas = [];
function addArea(rings, t) {
  const kind = areaKind(t);
  if (!kind) return;
  for (const points of rings) {
    const ring = cleanRing(points);
    if (!ring || polygonArea(ring) < 12) continue;
    areas.push({ kind, ring: flat(ring) });
  }
}
for (const way of ways.values()) {
  const t = way.tags;
  if (!t || t.building || t.highway) continue;
  if (way.nodes[0] !== way.nodes[way.nodes.length - 1]) continue;
  addArea([coordsOf(way.nodes)], t);
}
for (const rel of relations) {
  const t = rel.tags ?? {};
  if (t.type !== 'multipolygon' || t.building) continue;
  const outer = rel.members.filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => ways.get(m.ref)).filter(Boolean);
  addArea(assembleRings(outer), t);
}
areas.sort((a, b) => AREA_ORDER[a.kind] - AREA_ORDER[b.kind]);

// --- 機場：跑道、滑行道（線，有寬度）、停機坪、直升機坪（面）、機場範圍 -------------------
const AERO_WIDTH = { runway: 60, taxiway: 23, stopway: 60 };
const aeroways = { lines: [], areas: [], gates: [], boundary: [] };
for (const way of ways.values()) {
  const t = way.tags;
  if (!t?.aeroway) continue;
  const pts = coordsOf(way.nodes);
  if (pts.length < 2) continue;
  const closed = way.nodes[0] === way.nodes[way.nodes.length - 1];
  if (AERO_WIDTH[t.aeroway] && !(closed && t.area === 'yes')) {
    const width = parseMeters(t.width) ?? AERO_WIDTH[t.aeroway];
    aeroways.lines.push({ kind: t.aeroway, width: r1(width), ref: t.ref ?? '', pts: flat(pts) });
  } else if ((t.aeroway === 'apron' || t.aeroway === 'helipad') && closed) {
    const ring = cleanRing(pts);
    if (ring) aeroways.areas.push({ kind: t.aeroway, ring: flat(ring) });
  } else if (t.aeroway === 'aerodrome' && closed) {
    const ring = cleanRing(pts);
    if (ring) aeroways.boundary.push(flat(ring));
  } else if (t.aeroway === 'jet_bridge') {
    aeroways.lines.push({ kind: 'jet_bridge', width: 3.5, ref: '', pts: flat(pts) });
  }
}
for (const n of nodes.values()) {
  const t = n.tags;
  if (t?.aeroway === 'parking_position' || t?.aeroway === 'gate') aeroways.gates.push(r1(n.x), r1(n.z), 0, 0); // 4 個一組：停機點 x, z、機頭朝向 dx, dz（0,0 = 不知道）
}
// 停機位有些畫成線（從滑行道到停機的點）：取最後一點
for (const way of ways.values()) {
  if (way.tags?.aeroway !== 'parking_position') continue;
  const pts = coordsOf(way.nodes);
  if (pts.length < 2) continue;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  aeroways.gates.push(r1(b.x), r1(b.z), Math.round(((a.x - b.x) / l) * 100) / 100, Math.round(((a.z - b.z) / l) * 100) / 100); // 機頭朝向滑行道
}
for (const rel of relations) {
  const t = rel.tags ?? {};
  if (t.aeroway !== 'aerodrome') continue;
  const outer = rel.members.filter((m) => m.type === 'way' && m.role !== 'inner').map((m) => ways.get(m.ref)).filter(Boolean);
  for (const ring of assembleRings(outer)) {
    const clean = cleanRing(ring);
    if (clean) aeroways.boundary.push(flat(clean));
  }
}

// --- 點：樹、公車站、捷運出口、路燈 ----------------------------------------
const trees = [];
const busStops = [];
const subway = [];
const lamps = [];
for (const n of nodes.values()) {
  const t = n.tags;
  if (!t) continue;
  if (t.natural === 'tree') trees.push(r1(n.x), r1(n.z));
  else if (t.highway === 'bus_stop') busStops.push(r1(n.x), r1(n.z));
  else if (t.railway === 'subway_entrance') subway.push(r1(n.x), r1(n.z));
  else if (t.highway === 'street_lamp') lamps.push(r1(n.x), r1(n.z));
}
// 行道樹（tree_row）：沿線每 8 公尺一棵
for (const way of ways.values()) {
  if (way.tags?.natural !== 'tree_row') continue;
  const pts = coordsOf(way.nodes);
  let carry = 4;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    for (let s = carry; s < length; s += 8) trees.push(r1(a.x + ((b.x - a.x) * s) / length), r1(a.z + ((b.z - a.z) * s) / length));
    carry = (carry - length) % 8;
    if (carry < 0) carry += 8;
  }
}

// ---------------------------------------------------------------------------
// --- 建築的用途：用商家與公共設施的地點（POI）決定（銀行、警察局、超商、餐廳…） ---------
const POI_PRIORITY = {
  mall: 20, police: 19, hospital: 18, bank: 17, hotel: 16, car_dealer: 15, scooter_dealer: 14, supermarket: 13, cinema: 12,
  convenience: 11, restaurant: 10, cafe: 9, clothes: 8, electronics: 7, pharmacy: 7, clinic: 6, bar: 6, books: 6, post: 6,
  fire: 6, government: 6, school: 5, temple: 5, salon: 4, store: 4, gym: 4, office: 2,
};
function poiUse(t) {
  const a = t.amenity;
  const s = t.shop;
  const tr = t.tourism;
  if (s === 'mall' || s === 'department_store') return 'mall';
  if (a === 'police') return 'police';
  if (a === 'bank') return 'bank';
  if (a === 'hospital') return 'hospital';
  if (a === 'clinic' || a === 'dentist' || a === 'doctors') return 'clinic';
  if (a === 'pharmacy' || s === 'chemist') return 'pharmacy';
  if (tr === 'hotel' || tr === 'hostel' || tr === 'guest_house' || tr === 'motel') return 'hotel';
  if (s === 'car') return 'car_dealer';
  if (s === 'motorcycle') return 'scooter_dealer';
  if (s === 'supermarket' || s === 'greengrocer' || s === 'deli') return 'supermarket';
  if (s === 'convenience') return 'convenience';
  if (a === 'restaurant' || a === 'fast_food' || a === 'food_court') return 'restaurant';
  if (a === 'cafe' || a === 'ice_cream' || s === 'bakery' || s === 'beverages' || s === 'coffee' || s === 'tea' || s === 'pastry' || s === 'confectionery') return 'cafe';
  if (a === 'bar' || a === 'pub' || a === 'nightclub') return 'bar';
  if (s === 'clothes' || s === 'shoes' || s === 'jewelry' || s === 'bag' || s === 'fashion' || s === 'boutique' || s === 'watches' || s === 'optician' || s === 'cosmetics' || s === 'perfumery' || s === 'sports') return 'clothes';
  if (s === 'electronics' || s === 'mobile_phone' || s === 'computer' || s === 'appliance') return 'electronics';
  if (s === 'books' || s === 'stationery' || a === 'library') return 'books';
  if (a === 'post_office') return 'post';
  if (a === 'fire_station') return 'fire';
  if (a === 'cinema' || a === 'theatre' || a === 'arts_centre') return 'cinema';
  if (a === 'school' || a === 'university' || a === 'college' || a === 'kindergarten') return 'school';
  if (a === 'place_of_worship') return 'temple';
  if (a === 'townhall' || a === 'community_centre' || t.office === 'government') return 'government';
  if (s === 'hairdresser' || s === 'beauty' || s === 'massage') return 'salon';
  if (t.leisure === 'fitness_centre' || t.leisure === 'sports_centre') return 'gym';
  if (s && s !== 'vacant') return 'store';
  if (t.office) return 'office';
  return null;
}
const pois = [];
const poiStats = {};
{
  let raw = null;
  try {
    raw = JSON.parse(readFileSync(join(rawDir, 'xinyi-pois.json'), 'utf8'));
  } catch {
    console.log('（沒有 xinyi-pois.json：建築用途改用建築種類推測）');
  }
  if (raw) {
    // 建築的格網（只算地面上的單純建築）
    const CELL = 40;
    const grid = new Map();
    const cellKey = (x, z) => Math.floor(x / CELL) * 100003 + Math.floor(z / CELL);
    buildings.forEach((b, index) => {
      if (b.part === 1 || b.minH > 3) return;
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < b.ring.length; i += 2) {
        minX = Math.min(minX, b.ring[i]); maxX = Math.max(maxX, b.ring[i]);
        minZ = Math.min(minZ, b.ring[i + 1]); maxZ = Math.max(maxZ, b.ring[i + 1]);
      }
      for (let ix = Math.floor((minX - 12) / CELL); ix <= Math.floor((maxX + 12) / CELL); ix++)
        for (let iz = Math.floor((minZ - 12) / CELL); iz <= Math.floor((maxZ + 12) / CELL); iz++) {
          const k = ix * 100003 + iz;
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k).push(index);
        }
    });
    const inside = (x, z, ring) => {
      let hit = false;
      const n = ring.length / 2;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = ring[i * 2], zi = ring[i * 2 + 1], xj = ring[j * 2], zj = ring[j * 2 + 1];
        if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
      }
      return hit;
    };
    const edgeDistance = (x, z, ring) => {
      let best = Infinity;
      const n = ring.length / 2;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ax = ring[i * 2], az = ring[i * 2 + 1], dx = ring[j * 2] - ax, dz = ring[j * 2 + 1] - az;
        const l2 = dx * dx + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
      }
      return best;
    };
    for (const e of raw.elements) {
      const t = e.tags ?? {};
      const use = poiUse(t);
      if (!use) continue;
      const lat = e.lat ?? e.center?.lat;
      const lon = e.lon ?? e.center?.lon;
      if (lat === undefined || lon === undefined) continue;
      const x = toX(lon);
      const z = toZ(lat);
      if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) continue;
      let found = -1;
      let nearest = -1;
      let nearestD = 12;
      for (const index of grid.get(cellKey(x, z)) ?? []) {
        const b = buildings[index];
        if (inside(x, z, b.ring)) {
          if (found < 0 || b.h < buildings[found].h) found = index; // 重疊時選比較矮的（通常是店面那棟）
          continue;
        }
        const d = edgeDistance(x, z, b.ring);
        if (d < nearestD) {
          nearestD = d;
          nearest = index;
        }
      }
      const index = found >= 0 ? found : nearest;
      poiStats[use] = (poiStats[use] ?? 0) + 1;
      const name = (t.name ?? '').slice(0, 24);
      if (index >= 0) {
        const b = buildings[index];
        if (!b.use || POI_PRIORITY[use] > POI_PRIORITY[b.use]) {
          b.use = use;
          b.poi = name;
        }
      }
      if (POI_PRIORITY[use] >= 4) pois.push([use, name, r1(x), r1(z), index >= 0 ? buildings[index].id : 0]);
    }
  }
}

const height = buildHeightField();
const map = {
  version: 1,
  name: '台北信義區',
  attribution: '地圖資料 © OpenStreetMap 貢獻者（ODbL）',
  origin: { lat: lat0, lon: lon0 },
  metersPerDegree: { lat: r1(M_LAT), lon: r1(M_LON) },
  bounds,
  height,
  roadNodes,
  roads,
  walks,
  buildings,
  areas,
  points: { trees, busStops, subway, lamps },
  pois,
  aeroways,
};
mkdirSync(dirname(outFile), { recursive: true });
const json = JSON.stringify(map);
writeFileSync(outFile, json);
const signals = roadNodes.filter((_, i) => i % 3 === 2).filter((f) => f & NODE_SIGNAL).length;
console.log(`範圍：東西 ${(bounds.maxX - bounds.minX).toFixed(0)} 公尺 × 南北 ${(bounds.maxZ - bounds.minZ).toFixed(0)} 公尺`);
console.log(`道路 ${stats.roads} 條（略過地下道 ${stats.skippedTunnel}），道路節點 ${roadNodes.length / 3}（紅綠燈 ${signals}），步道 ${stats.walks} 條`);
console.log(`建築 ${buildings.length} 個（外框 ${outlines.length}，部件 ${parts.length}，有部件的外框 ${outlines.filter((o) => o.hasParts).length}，略過地下建築 ${underground.count} 個）`, kindCounts);
console.log(`綠地等區域 ${areas.length} 個；樹 ${trees.length / 2}、公車站 ${busStops.length / 2}、捷運出口 ${subway.length / 2}、路燈 ${lamps.length / 2}`);
console.log(`商家與公共設施 ${pois.length} 筆：`, poiStats, `；有用途的建築 ${buildings.filter((b) => b.use).length} 棟`);
console.log(`輸出：${outFile}（${(json.length / 1048576).toFixed(2)} MB）`);
