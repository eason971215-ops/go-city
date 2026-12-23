// [北台灣] 把抽出來的 OpenStreetMap 資料和地形高度圖切成 1 公里一格的小檔案（遊戲邊走邊載入）
//
//   node --max-old-space-size=4096 tools/north/build-tiles.mjs [features 資料夾] [terrain 資料夾] [輸出資料夾] [信義區 core.json]
//   預設：data/raw-north/features  data/raw-north/terrain  public/data/north  public/data/xinyi/core.json
//
// 座標和信義區一樣（原點 25.0345N 121.566E，x 往東、z 往南，公尺）。信義區＋松山機場的範圍（core）裡面的
// 道路、建築不放進來（那裡用原本做得很細的地圖）。
// 每一格（t/{i}_{j}.bin，gzip 壓縮）：地形高度 41×41、道路（含高架的橋面高度）、建築、地表（樹林、水、公園…）、
// 線（鐵路、河道、跑道）。格式見 writeTile()；遊戲端在 src/world/region/RegionTile.js 讀。
// 地圖資料 © OpenStreetMap 貢獻者（ODbL）；地形：AWS Terrain Tiles。
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { gzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { decodePng } from '../png.mjs';

const featDir = resolve(process.argv[2] ?? 'data/raw-north/features');
const terrainDir = resolve(process.argv[3] ?? 'data/raw-north/terrain');
const outDir = resolve(process.argv[4] ?? 'public/data/north');
const corePath = resolve(process.argv[5] ?? 'public/data/xinyi/core.json');

const t0 = Date.now();
const log = (text) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${text}`);

// ---------------------------------------------------------------------------
// 座標（和 tools/download-map.mjs、tools/north/extract.mjs 一樣）
const REGION = { south: 24.3, west: 120.85, north: 25.32, east: 122.02 };
const ORIGIN = { lat: 25.0345, lon: 121.566 };
const phi = (ORIGIN.lat * Math.PI) / 180;
const M_LAT = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi) - 0.0023 * Math.cos(6 * phi);
const M_LON = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + 0.118 * Math.cos(5 * phi);
const toX = (lon) => (lon - ORIGIN.lon) * M_LON;
const toZ = (lat) => -(lat - ORIGIN.lat) * M_LAT;
const toLon = (x) => ORIGIN.lon + x / M_LON;
const toLat = (z) => ORIGIN.lat - z / M_LAT;

const TILE = 1000; // 每格 1 公里
const GRID = 41; // 每格地形 41×41 個點（每 25 公尺一個）
const CELL = TILE / (GRID - 1);
const OV_CELL = 300; // 遠景地形：每 300 公尺一個點
const H_OFFSET = 100; // 高度存成 Uint16：(高度 + 100) × 10
const SEA = -6; // 海（和河口）的地形高度；遊戲裡海面在 -1

const bounds = { minX: Math.round(toX(REGION.west)), maxX: Math.round(toX(REGION.east)), minZ: Math.round(toZ(REGION.north)), maxZ: Math.round(toZ(REGION.south)) };
const I0 = Math.floor(bounds.minX / TILE);
const I1 = Math.floor((bounds.maxX - 1) / TILE);
const J0 = Math.floor(bounds.minZ / TILE);
const J1 = Math.floor((bounds.maxZ - 1) / TILE);

// 信義區＋松山機場（core）：這裡面的道路、建築用原本的地圖
const core = JSON.parse(readFileSync(corePath, 'utf8')).bounds;
const inCore = (x, z) => x > core.minX && x < core.maxX && z > core.minZ && z < core.maxZ;
log(`範圍 x ${bounds.minX}～${bounds.maxX}、z ${bounds.minZ}～${bounds.maxZ}（${I1 - I0 + 1}×${J1 - J0 + 1} 格）；信義區 x ${core.minX}～${core.maxX}、z ${core.minZ}～${core.maxZ}`);

// ---------------------------------------------------------------------------
// 1) 地形
const info = JSON.parse(readFileSync(join(terrainDir, 'info.json'), 'utf8'));
const ZOOM = info.zoom;
const [tx0, tx1] = info.x;
const [ty0, ty1] = info.y;
const W = (tx1 - tx0 + 1) * 256;
const H = (ty1 - ty0 + 1) * 256;
let raw = new Float32Array(W * H);
for (let ty = ty0; ty <= ty1; ty++) {
  for (let tx = tx0; tx <= tx1; tx++) {
    const file = join(terrainDir, `z${ZOOM}_${tx}_${ty}.png`);
    if (!existsSync(file)) continue; // 沒有資料（海）：0
    const { pixels, channels, width } = decodePng(readFileSync(file));
    for (let py = 0; py < 256; py++) {
      const row = ((ty - ty0) * 256 + py) * W + (tx - tx0) * 256;
      for (let px = 0; px < 256; px++) {
        const k = (py * width + px) * channels;
        raw[row + px] = pixels[k] * 256 + pixels[k + 1] + pixels[k + 2] / 256 - 32768;
      }
    }
  }
}
log(`地形：${W}×${H} 個點（第 ${ZOOM} 層）`);

// 3×3 中位數（去掉尖刺）
let med = new Float32Array(W * H);
{
  const win = new Float32Array(9);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = Math.min(H - 1, Math.max(0, y + dy)) * W;
        for (let dx = -1; dx <= 1; dx++) win[n++] = raw[yy + Math.min(W - 1, Math.max(0, x + dx))];
      }
      win.sort();
      med[y * W + x] = win[4];
    }
  }
}

/** 可分離的高斯模糊（就地） */
function blur(a, sigma) {
  const radius = Math.ceil(sigma * 2.5);
  const kernel = [];
  let sum = 0;
  for (let k = -radius; k <= radius; k++) {
    const w = Math.exp((-k * k) / (2 * sigma * sigma));
    kernel.push(w);
    sum += w;
  }
  for (let k = 0; k < kernel.length; k++) kernel[k] /= sum;
  const line = new Float32Array(Math.max(W, H));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) line[x] = a[y * W + x];
    for (let x = 0; x < W; x++) {
      let v = 0;
      for (let k = -radius; k <= radius; k++) v += line[Math.min(W - 1, Math.max(0, x + k))] * kernel[k + radius];
      a[y * W + x] = v;
    }
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) line[y] = a[y * W + x];
    for (let y = 0; y < H; y++) {
      let v = 0;
      for (let k = -radius; k <= radius; k++) v += line[Math.min(H - 1, Math.max(0, y + k))] * kernel[k + radius];
      a[y * W + x] = v;
    }
  }
}
blur(med, 1.2);

// 海：從邊界往內淹，高度 ≤ 0.5 公尺、和外海連在一起的地方（河口、淡水河下游也會變成水）
const kind = new Uint8Array(W * H); // 1 = 海、2 = 已經看過的陸地
{
  let stack = new Int32Array(1 << 20);
  let top = 0;
  const push = (k) => {
    if (top === stack.length) {
      const s = new Int32Array(stack.length * 2);
      s.set(stack);
      stack = s;
    }
    stack[top++] = k;
  };
  for (let x = 0; x < W; x++) {
    for (const y of [0, H - 1]) if (med[y * W + x] <= 0.5 && !kind[y * W + x]) (kind[y * W + x] = 1), push(y * W + x);
  }
  for (let y = 0; y < H; y++) {
    for (const x of [0, W - 1]) if (med[y * W + x] <= 0.5 && !kind[y * W + x]) (kind[y * W + x] = 1), push(y * W + x);
  }
  let sea = top;
  while (top > 0) {
    const k = stack[--top];
    const x = k % W;
    const y = (k - x) / W;
    if (x > 0 && !kind[k - 1] && med[k - 1] <= 0.5) (kind[k - 1] = 1), push(k - 1), sea++;
    if (x < W - 1 && !kind[k + 1] && med[k + 1] <= 0.5) (kind[k + 1] = 1), push(k + 1), sea++;
    if (y > 0 && !kind[k - W] && med[k - W] <= 0.5) (kind[k - W] = 1), push(k - W), sea++;
    if (y < H - 1 && !kind[k + W] && med[k + W] <= 0.5) (kind[k + W] = 1), push(k + W), sea++;
  }
  log(`海：${((sea / (W * H)) * 100).toFixed(1)}% 的點`);
}

// 高度圖在市區有大樓造成的假山丘：和信義區一樣，32 公尺以下壓平（軟性的最大值，山腳不會有折角）
const FLOOR = 32;
const KNEE = 8;
const relief = (h) => {
  const r = h - FLOOR;
  return Math.max(0, (r + Math.sqrt(r * r + KNEE * KNEE)) / 2 - KNEE / 2);
};
const hmap = raw; // 重複利用記憶體
raw = null;
for (let k = 0; k < W * H; k++) hmap[k] = kind[k] === 1 ? SEA : relief(med[k]);
med = null;
// 又小又矮的「山丘」（多半是大樓群）壓平：最高不到 40 公尺、或面積不到 0.2 平方公里
{
  let stack = new Int32Array(1 << 20);
  let members = new Int32Array(1 << 20);
  let removed = 0;
  for (let start = 0; start < W * H; start++) {
    if (kind[start] || hmap[start] < 0.5) continue;
    let top = 0;
    let count = 0;
    let peak = 0;
    stack[top++] = start;
    kind[start] = 2;
    while (top > 0) {
      const k = stack[--top];
      if (count === members.length) {
        const m = new Int32Array(members.length * 2);
        m.set(members);
        members = m;
      }
      members[count++] = k;
      if (hmap[k] > peak) peak = hmap[k];
      const x = k % W;
      for (const n of [x > 0 ? k - 1 : -1, x < W - 1 ? k + 1 : -1, k - W, k + W]) {
        if (n < 0 || n >= W * H || kind[n] || hmap[n] < 0.5) continue;
        kind[n] = 2;
        if (top === stack.length) {
          const s = new Int32Array(stack.length * 2);
          s.set(stack);
          stack = s;
        }
        stack[top++] = n;
      }
    }
    if (peak < 40 || count < 690) {
      for (let m = 0; m < count; m++) hmap[members[m]] = 0;
      removed += count;
    }
  }
  log(`壓平假山丘 ${removed} 個點`);
}
blur(hmap, 1.0); // 海岸、山腳再柔一點

const PX = 2 ** ZOOM * 256;
/** 某一點（公尺）的地形高度 */
function heightAt(x, z) {
  const lat = toLat(z);
  const lon = toLon(x);
  const r = (lat * Math.PI) / 180;
  const fx = ((lon + 180) / 360) * PX - tx0 * 256 - 0.5;
  const fy = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * PX - ty0 * 256 - 0.5;
  const ix = Math.max(0, Math.min(W - 2, Math.floor(fx)));
  const iy = Math.max(0, Math.min(H - 2, Math.floor(fy)));
  const tx = Math.max(0, Math.min(1, fx - ix));
  const ty = Math.max(0, Math.min(1, fy - iy));
  const k = iy * W + ix;
  return (hmap[k] * (1 - tx) + hmap[k + 1] * tx) * (1 - ty) + (hmap[k + W] * (1 - tx) + hmap[k + W + 1] * tx) * ty;
}
const encodeH = (h) => Math.max(0, Math.min(65535, Math.round((h + H_OFFSET) * 10)));

// ---------------------------------------------------------------------------
// 2) 每一格的資料
const tiles = new Map();
const tileOf = (i, j) => {
  const key = `${i},${j}`;
  let t = tiles.get(key);
  if (!t) {
    t = { i, j, roads: [], buildings: [], areas: [], lines: [] };
    tiles.set(key, t);
  }
  return t;
};
const tileIndex = (v) => Math.floor(v / TILE);

async function* lines(file) {
  const rl = createInterface({ input: createReadStream(join(featDir, file)), crlfDelay: Infinity });
  for await (const line of rl) if (line) yield JSON.parse(line);
}

/** 公寸整數陣列 → 公尺 */
const meters = (p) => p.map((v) => v / 10);

/** Douglas-Peucker 簡化（扁平陣列 [x, z, …]，公尺） */
function simplify(p, tolerance, closed = false) {
  const n = p.length / 2;
  if (n <= (closed ? 4 : 2)) return p;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const t2 = tolerance * tolerance;
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = p[a * 2];
    const az = p[a * 2 + 1];
    const dx = p[b * 2] - ax;
    const dz = p[b * 2 + 1] - az;
    const len2 = dx * dx + dz * dz;
    let worst = -1;
    let worstD = t2;
    for (let k = a + 1; k < b; k++) {
      const px = p[k * 2] - ax;
      const pz = p[k * 2 + 1] - az;
      let d;
      if (len2 === 0) d = px * px + pz * pz;
      else {
        const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / len2));
        const ex = px - dx * t;
        const ez = pz - dz * t;
        d = ex * ex + ez * ez;
      }
      if (d > worstD) {
        worstD = d;
        worst = k;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(p[k * 2], p[k * 2 + 1]);
  if (closed && out.length < 6) return p;
  return out;
}

/** 折線每段不超過 step 公尺（橋面高度要沿路變化） */
function densify(p, step, extra = null) {
  const out = [p[0], p[1]];
  const ex = extra ? [extra[0]] : null;
  for (let k = 2; k < p.length; k += 2) {
    const ax = p[k - 2];
    const az = p[k - 1];
    const bx = p[k];
    const bz = p[k + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
    for (let s = 1; s <= n; s++) {
      out.push(ax + ((bx - ax) * s) / n, az + ((bz - az) * s) / n);
      if (ex) ex.push(extra[k / 2 - 1] + ((extra[k / 2] - extra[k / 2 - 1]) * s) / n);
    }
  }
  return ex ? { p: out, extra: ex } : out;
}

/**
 * 折線切到每一格：每一段在格線的地方切開，連續落在同一格的接成一條。
 * 落在信義區裡面的段不要。extra（選用）是每個點的附加數值（橋面高度），切的地方內插。
 * 回傳 [{ i, j, p: [...], e: [...] }]
 */
function splitLine(p, extra = null, skipCore = true) {
  const runs = [];
  let cur = null;
  for (let k = 2; k < p.length; k += 2) {
    const ax = p[k - 2];
    const az = p[k - 1];
    const bx = p[k];
    const bz = p[k + 1];
    const ea = extra ? extra[k / 2 - 1] : 0;
    const eb = extra ? extra[k / 2] : 0;
    const ts = [0, 1];
    const dx = bx - ax;
    const dz = bz - az;
    if (dx !== 0) {
      for (let g = Math.ceil(Math.min(ax, bx) / TILE); g * TILE < Math.max(ax, bx); g++) {
        const t = (g * TILE - ax) / dx;
        if (t > 0 && t < 1) ts.push(t);
      }
    }
    if (dz !== 0) {
      for (let g = Math.ceil(Math.min(az, bz) / TILE); g * TILE < Math.max(az, bz); g++) {
        const t = (g * TILE - az) / dz;
        if (t > 0 && t < 1) ts.push(t);
      }
    }
    ts.sort((a, b) => a - b);
    for (let s = 1; s < ts.length; s++) {
      const u0 = ts[s - 1];
      const u1 = ts[s];
      if (u1 - u0 < 1e-9) continue;
      const x0 = ax + dx * u0;
      const z0 = az + dz * u0;
      const x1 = ax + dx * u1;
      const z1 = az + dz * u1;
      const mx = (x0 + x1) / 2;
      const mz = (z0 + z1) / 2;
      if (skipCore === 'only' ? !inCore(mx, mz) : skipCore && inCore(mx, mz)) {
        cur = null;
        continue;
      }
      const i = tileIndex(mx);
      const j = tileIndex(mz);
      const e0 = ea + (eb - ea) * u0;
      const e1 = ea + (eb - ea) * u1;
      if (!cur || cur.i !== i || cur.j !== j) {
        cur = { i, j, p: [x0, z0], e: [e0] };
        runs.push(cur);
      }
      cur.p.push(x1, z1);
      cur.e.push(e1);
    }
  }
  return runs;
}

// --- 道路 -------------------------------------------------------------------
const ROAD_CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'pedestrian', 'track', 'busway'];
const ROAD_DEFAULT = { motorway: 11, trunk: 13, primary: 14, secondary: 11, tertiary: 8, unclassified: 6, residential: 5.5, living_street: 4.5, service: 3.6, motorway_link: 6.5, trunk_link: 6.5, primary_link: 6.5, secondary_link: 6, tertiary_link: 5.5, pedestrian: 4, track: 3, busway: 7 };
const LANE = { motorway: 3.6, trunk: 3.4, primary: 3.3, secondary: 3.2, tertiary: 3.1 };

function roadWidth(r) {
  if (r.w >= 2 && r.w <= 60) return r.w;
  const lane = LANE[r.k] ?? 3;
  if (r.l >= 1 && r.l <= 12) return r.l * lane + (r.k === 'motorway' || r.k === 'trunk' ? 2.4 : 0.8);
  const w = ROAD_DEFAULT[r.k] ?? 5;
  // 雙向的大馬路常常畫成兩條單行道（每條只有一半寬）
  if (r.o && (r.k === 'trunk' || r.k === 'primary' || r.k === 'secondary')) return w * 0.62;
  return w;
}

const key2 = (x, z) => `${x},${z}`;
// 第一趟：所有的橋（高架道路、引道、跨河的橋）先讀進來，整個網路一起算橋面高度：
// - 每條橋依 layer 抬高（layer 1 = 6 公尺、2 = 12 公尺…）；接到同一點的橋共用那一點（OSM 的節點），高度連續
// - 「錨點」：只接到一條橋的端點（另一邊是地面的路）＝ 引道降到地面的地方
// - 基準高度：錨點是地面，中間用調和內插（跨山谷、河道時兩岸直線連過去）
// - 抬高的量沿著橋平滑（layer 1 接 layer 2 的地方慢慢爬上去），離錨點 RAMP 公尺內慢慢降到 0
const RAMP = 90;
const BRIDGE_STEP = 15;
/** 一組橋（道路或鐵路）一起算橋面高度：回傳 way id → { p（補過點的公尺座標）, deck（每點的橋面高度） } */
async function solveBridges(file, accept, liftOf, label) {
  const bridgeWays = new Map(); // way id → { p, nodes }
  const nodeOfKey = new Map();
  const nodeX = [];
  const nodeZ = [];
  const adj = [];
  const ways = []; // 每個點屬於幾條橋
  const lifts = [];
  const newNode = (x, z) => {
    nodeX.push(x);
    nodeZ.push(z);
    adj.push([]);
    ways.push(0);
    lifts.push(-1);
    return nodeX.length - 1;
  };
  for await (const r of lines(file)) {
    if (!accept(r)) continue;
    const lift = liftOf(r);
    const src = r.p;
    const pts = [];
    const nodes = [];
    for (let v = 0; v < src.length / 2; v++) {
      const x = src[v * 2] / 10;
      const z = src[v * 2 + 1] / 10;
      if (v > 0) {
        // 前一個原始點到這個點之間補點（每 15 公尺）
        const px = src[v * 2 - 2] / 10;
        const pz = src[v * 2 - 1] / 10;
        const n = Math.max(1, Math.ceil(Math.hypot(x - px, z - pz) / BRIDGE_STEP));
        for (let q = 1; q < n; q++) {
          const ix = px + ((x - px) * q) / n;
          const iz = pz + ((z - pz) * q) / n;
          pts.push(ix, iz);
          nodes.push(newNode(ix, iz));
        }
      }
      // 原始的點（OSM 節點）：同一個位置的共用（橋和橋接在一起的地方）
      const key = key2(src[v * 2], src[v * 2 + 1]);
      let id = nodeOfKey.get(key);
      if (id === undefined) {
        id = newNode(x, z);
        nodeOfKey.set(key, id);
      }
      pts.push(x, z);
      nodes.push(id);
    }
    const seen = new Set();
    for (let k = 0; k < nodes.length; k++) {
      const id = nodes[k];
      if (!seen.has(id)) {
        ways[id]++;
        seen.add(id);
      }
      lifts[id] = Math.max(lifts[id], lift);
      if (k > 0) {
        const d = Math.hypot(pts[k * 2] - pts[k * 2 - 2], pts[k * 2 + 1] - pts[k * 2 - 1]);
        adj[id].push(nodes[k - 1], d);
        adj[nodes[k - 1]].push(id, d);
      }
    }
    bridgeWays.set(r.id, { p: pts, nodes, first: nodes[0], last: nodes[nodes.length - 1] });
  }
  const N = nodeX.length;
  const ground = new Float32Array(N);
  for (let k = 0; k < N; k++) ground[k] = heightAt(nodeX[k], nodeZ[k]);
  // 錨點：橋的端點只接到這一條橋
  const anchor = new Uint8Array(N);
  for (const w of bridgeWays.values()) {
    if (ways[w.first] === 1) anchor[w.first] = 1;
    if (ways[w.last] === 1) anchor[w.last] = 1;
  }
  // 離最近的錨點多遠（沿著橋走）
  const dist = new Float32Array(N).fill(Infinity);
  {
    const heap = [];
    const push = (d, k) => {
      heap.push([d, k]);
      let i = heap.length - 1;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (heap[parent][0] <= heap[i][0]) break;
        [heap[parent], heap[i]] = [heap[i], heap[parent]];
        i = parent;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const l = i * 2 + 1;
          const r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top;
    };
    for (let k = 0; k < N; k++) if (anchor[k]) (dist[k] = 0), push(0, k);
    while (heap.length) {
      const [d, k] = pop();
      if (d > dist[k]) continue;
      const a = adj[k];
      for (let q = 0; q < a.length; q += 2) {
        const nd = d + a[q + 1];
        if (nd < dist[a[q]]) {
          dist[a[q]] = nd;
          push(nd, a[q]);
        }
      }
    }
  }
  // 基準高度：錨點固定在地面，其他點是鄰居的平均（調和內插：兩岸之間直線連過去）
  const base = new Float32Array(N);
  for (let k = 0; k < N; k++) base[k] = Math.max(ground[k], 0);
  for (let iter = 0; iter < 300; iter++) {
    for (let k = 0; k < N; k++) {
      if (anchor[k]) continue;
      const a = adj[k];
      if (!a.length) continue;
      let sum = 0;
      for (let q = 0; q < a.length; q += 2) sum += base[a[q]];
      base[k] = sum / (a.length / 2);
    }
  }
  // 抬高的量沿著橋平滑（約 ±70 公尺）
  let lift = Float32Array.from(lifts);
  for (let iter = 0; iter < 24; iter++) {
    const next = new Float32Array(N);
    for (let k = 0; k < N; k++) {
      const a = adj[k];
      let sum = lift[k];
      for (let q = 0; q < a.length; q += 2) sum += lift[a[q]];
      next[k] = sum / (1 + a.length / 2);
    }
    lift = next;
  }
  const deckOf = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    const t = Math.min(1, dist[k] / RAMP);
    const ramp = t * t * (3 - 2 * t);
    deckOf[k] = Math.max(ground[k] + 0.15, base[k] + lift[k] * ramp);
  }
  for (const w of bridgeWays.values()) w.deck = Array.from(w.nodes, (k) => deckOf[k]);
  log(`${label} ${bridgeWays.size} 條、${N} 個點（錨點 ${anchor.reduce((a, b) => a + b, 0)}）`);
  return bridgeWays;
}
const bridgeWays = await solveBridges('roads.ndjson', (r) => r.b && !r.t && ROAD_CLASSES.indexOf(r.k) >= 0, (r) => (r.y >= 1 ? 6 * Math.min(r.y, 4) : r.y < 0 ? 0 : 1.5), '橋');
// 高架的鐵路、捷運、高鐵：比道路高（至少 8 公尺，跨過地面的路）
const railBridges = await solveBridges('lines.ndjson', (l) => l.b && !l.t && l.k.startsWith('rail:'), (l) => (l.y < 0 ? 0 : Math.max(8, 6 * Math.min(l.y || 1, 4))), '鐵路高架');
let roadCount = 0;
let bridgeCount = 0;
let tunnelSkipped = 0;
let ghostCount = 0;
// 全螢幕地圖用的主要道路（整個北台灣；簡化過，檔案才不會太大）
const MAP_RANK = { motorway: 5, trunk: 4, primary: 3, secondary: 2, tertiary: 1, motorway_link: 4, trunk_link: 3, primary_link: 2 };
const mapRoads = [];
for await (const r of lines('roads.ndjson')) {
  if (r.t) {
    tunnelSkipped++;
    continue; // 隧道：地形是實心的，目前開不進去（不畫，免得畫在山頂上）
  }
  const cls = ROAD_CLASSES.indexOf(r.k);
  if (cls < 0) continue;
  let p = meters(r.p);
  const width = roadWidth(r);
  let deck = null;
  const bw = r.b ? bridgeWays.get(r.id) : null;
  if (bw) {
    p = bw.p;
    deck = bw.deck;
    bridgeCount++;
  }
  if (MAP_RANK[r.k] && !inCore(p[0], p[1])) mapRoads.push({ rank: MAP_RANK[r.k], p: simplify(p, 10) });
  // 信義區的地圖沒有做高架快速道路（市民大道高架、建國高架、環東…）：這些在信義區裡面也由這裡畫
  const elevated = (r.k === 'trunk' || r.k === 'trunk_link') && (r.b || r.y > 0 || /高架|匝道/.test(r.n)) && !(r.y < 0) && !/地下道/.test(r.n);
  for (const run of splitLine(p, deck, !elevated)) {
    if (run.p.length < 4) continue;
    tileOf(run.i, run.j).roads.push({ cls, oneway: r.o, bridge: bw ? 1 : 0, link: r.k.endsWith('_link') ? 1 : 0, width, layer: r.y, p: run.p, deck: bw ? run.e : null });
  }
  // 信義區裡面地面的路：不畫（信義區自己有），只給高架橋的橋墩參考，不要立在車道上
  if (!elevated && !bw && r.k !== 'service' && r.k !== 'track' && r.k !== 'pedestrian') {
    for (const run of splitLine(p, null, 'only')) {
      if (run.p.length < 4) continue;
      tileOf(run.i, run.j).roads.push({ cls, oneway: r.o, bridge: 0, link: 0, ghost: 1, width, layer: 0, p: run.p, deck: null });
      ghostCount++;
    }
  }
  roadCount++;
}
log(`道路 ${roadCount} 條（高架／橋 ${bridgeCount}，隧道先不做 ${tunnelSkipped}；信義區地面的路給橋墩參考 ${ghostCount} 段）`);

// --- 建築 -------------------------------------------------------------------
const STYLES = ['apartment', 'office', 'glass', 'brick', 'roof'];
const hash = (id) => {
  let h = (id * 2654435761) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519) >>> 0;
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
};
function ringArea(p) {
  let a = 0;
  for (let k = 0, n = p.length; k < n; k += 2) {
    const j = (k + 2) % n;
    a += p[k] * p[j + 1] - p[j] * p[k + 1];
  }
  return a / 2;
}
function buildingShape(b, p) {
  const area = Math.abs(ringArea(p));
  const r = hash(b.id);
  const kind = b.k;
  let style = 'apartment';
  if (['commercial', 'office', 'retail', 'hotel', 'supermarket', 'public', 'government', 'civic', 'hospital', 'school', 'university', 'college', 'train_station', 'transportation', 'stadium', 'mall'].includes(kind)) style = 'office';
  else if (['industrial', 'warehouse', 'factory', 'manufacture', 'shed', 'hangar', 'barn', 'farm_auxiliary', 'greenhouse', 'temple', 'church', 'shrine', 'garage', 'garages', 'service', 'storage_tank', 'hut', 'cabin', 'kiosk', 'construction', 'ruins'].includes(kind)) style = 'brick';
  else if (kind === 'roof' || kind === 'carport' || kind === 'canopy') style = 'roof';
  let h = b.h > 0 ? b.h : 0;
  const levels = b.lv > 0 ? Math.min(b.lv, 120) : 0;
  if (!h && levels) h = levels * 3.2 + (style === 'office' ? 1 : 0.4);
  if (!h) {
    if (style === 'roof') h = 4;
    else if (['shed', 'garage', 'garages', 'hut', 'kiosk', 'cabin', 'greenhouse', 'storage_tank', 'ruins', 'farm_auxiliary', 'barn', 'service'].includes(kind)) h = 3 + r * 1.5;
    else if (['industrial', 'warehouse', 'factory', 'manufacture', 'hangar'].includes(kind)) h = 8 + r * 6;
    else if (['temple', 'church', 'shrine'].includes(kind)) h = 7 + r * 5;
    else if (['house', 'detached', 'terrace', 'semidetached_house'].includes(kind)) h = 3.2 * (3 + Math.floor(r * 2)) + 0.4; // 透天厝 3～4 樓
    else if (['apartments', 'residential', 'dormitory'].includes(kind)) h = 3.2 * (area > 600 ? 8 + Math.floor(r * 10) : 4 + Math.floor(r * 4)) + 0.4;
    else if (style === 'office') h = 3.6 * (area > 2500 ? 4 + Math.floor(r * 6) : 3 + Math.floor(r * 4));
    else if (area < 150) h = 3.2 * (3 + Math.floor(r * 2)) + 0.4; // 小房子：透天厝
    else if (area < 600) h = 3.2 * (4 + Math.floor(r * 3)) + 0.4; // 公寓
    else h = 3.2 * (5 + Math.floor(r * 7)) + 0.4; // 大樓
  }
  if (style === 'office' && h > 55) style = 'glass';
  const mh = Math.max(0, Math.min(b.mh || 0, h - 1));
  return { style: STYLES.indexOf(style), h: Math.min(h, 600), mh, levels: levels || Math.max(1, Math.round((h - mh) / 3.2)) };
}
let buildingCount = 0;
let buildingCore = 0;
for await (const b of lines('buildings.ndjson')) {
  let p = meters(b.p);
  const n = p.length / 2;
  if (n < 3) continue;
  let cx = 0;
  let cz = 0;
  let bx0 = Infinity;
  let bz0 = Infinity;
  let bx1 = -Infinity;
  let bz1 = -Infinity;
  for (let k = 0; k < n; k++) {
    cx += p[k * 2] / n;
    cz += p[k * 2 + 1] / n;
    bx0 = Math.min(bx0, p[k * 2]);
    bx1 = Math.max(bx1, p[k * 2]);
    bz0 = Math.min(bz0, p[k * 2 + 1]);
    bz1 = Math.max(bz1, p[k * 2 + 1]);
  }
  // 碰到信義區範圍的建築：信義區的地圖裡已經有了（整棟都在那邊畫）
  if (bx1 > core.minX && bx0 < core.maxX && bz1 > core.minZ && bz0 < core.maxZ) {
    buildingCore++;
    continue;
  }
  p = simplify(p.concat(p[0], p[1]), 0.3, true);
  p.length -= 2; // 拿掉重複的終點
  if (p.length < 6 || Math.abs(ringArea(p)) < 4) continue;
  if (ringArea(p) > 0) {
    // 統一成和信義區一樣的方向（從上往下看、北方在上是逆時針：這個公式算出來是負的；外側法線 = (-dz, dx)）
    const q = [];
    for (let k = p.length - 2; k >= 0; k -= 2) q.push(p[k], p[k + 1]);
    p = q;
  }
  const shape = buildingShape(b, p);
  tileOf(tileIndex(cx), tileIndex(cz)).buildings.push({ ...shape, p });
  buildingCount++;
}
log(`建築 ${buildingCount} 棟（信義區裡面的 ${buildingCore} 棟用原本的地圖）`);

// --- 地表（樹林、水、公園…） -----------------------------------------------
const AREA_CLASSES = ['residential', 'commercial', 'industrial', 'military', 'airport', 'farm', 'forest', 'scrub', 'grass', 'park', 'cemetery', 'campus', 'parking', 'pitch', 'sand', 'rock', 'wetland', 'water'];
/** Sutherland–Hodgman：多邊形切到長方形裡（凹多邊形也可以，邊界上會多出貼著邊的線，填色沒有影響） */
function clipRing(p, x0, z0, x1, z1) {
  let pts = p;
  const edges = [
    (x, z) => x >= x0,
    (x, z) => x <= x1,
    (x, z) => z >= z0,
    (x, z) => z <= z1,
  ];
  const cut = [
    (ax, az, bx, bz) => [x0, az + ((bz - az) * (x0 - ax)) / (bx - ax)],
    (ax, az, bx, bz) => [x1, az + ((bz - az) * (x1 - ax)) / (bx - ax)],
    (ax, az, bx, bz) => [ax + ((bx - ax) * (z0 - az)) / (bz - az), z0],
    (ax, az, bx, bz) => [ax + ((bx - ax) * (z1 - az)) / (bz - az), z1],
  ];
  for (let e = 0; e < 4; e++) {
    const inside = edges[e];
    const out = [];
    const n = pts.length / 2;
    if (n === 0) return pts;
    for (let k = 0; k < n; k++) {
      const ax = pts[k * 2];
      const az = pts[k * 2 + 1];
      const j = (k + 1) % n;
      const bx = pts[j * 2];
      const bz = pts[j * 2 + 1];
      const ia = inside(ax, az);
      const ib = inside(bx, bz);
      if (ia) out.push(ax, az);
      if (ia !== ib) out.push(...cut[e](ax, az, bx, bz));
    }
    pts = out;
  }
  return pts;
}
// 遠景地形的地表種類（每 300 公尺一格）：0 平地 1 海 2 都市 3 樹林 4 農田 5 水 6 草地
const OV_COLS = Math.ceil((bounds.maxX - bounds.minX) / OV_CELL) + 1;
const OV_ROWS = Math.ceil((bounds.maxZ - bounds.minZ) / OV_CELL) + 1;
const ovClass = new Uint8Array(OV_COLS * OV_ROWS);
const ovUrban = new Float32Array(OV_COLS * OV_ROWS); // 建築面積
const OV_AREA = { residential: 2, commercial: 2, industrial: 2, airport: 2, farm: 4, forest: 3, scrub: 3, grass: 6, park: 6, water: 5 };
function pointInRings(x, z, rings) {
  let inside = false;
  for (const p of rings) {
    for (let k = 0, n = p.length, j = n - 2; k < n; j = k, k += 2) {
      const xi = p[k];
      const zi = p[k + 1];
      const xj = p[j];
      const zj = p[j + 1];
      if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
    }
  }
  return inside;
}
let areaCount = 0;
let areaPieces = 0;
for await (const a of lines('areas.ndjson')) {
  const cls = AREA_CLASSES.indexOf(a.k);
  if (cls < 0) continue;
  const outer = a.rings.map((r) => simplify(meters(r).concat(r[0] / 10, r[1] / 10), 1.2, true).slice(0, -2)).filter((r) => r.length >= 6);
  const holes = (a.holes ?? []).map((r) => simplify(meters(r).concat(r[0] / 10, r[1] / 10), 1.2, true).slice(0, -2)).filter((r) => r.length >= 6);
  if (!outer.length) continue;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const r of outer) {
    for (let k = 0; k < r.length; k += 2) {
      minX = Math.min(minX, r[k]);
      maxX = Math.max(maxX, r[k]);
      minZ = Math.min(minZ, r[k + 1]);
      maxZ = Math.max(maxZ, r[k + 1]);
    }
  }
  for (let i = tileIndex(minX); i <= tileIndex(maxX); i++) {
    for (let j = tileIndex(minZ); j <= tileIndex(maxZ); j++) {
      if (i < I0 || i > I1 || j < J0 || j > J1) continue;
      const x0 = i * TILE - 2;
      const z0 = j * TILE - 2;
      const x1 = (i + 1) * TILE + 2;
      const z1 = (j + 1) * TILE + 2;
      const rings = [];
      for (const r of outer) {
        const c = clipRing(r, x0, z0, x1, z1);
        if (c.length >= 6) rings.push({ hole: 0, p: c });
      }
      if (!rings.length) continue;
      for (const r of holes) {
        const c = clipRing(r, x0, z0, x1, z1);
        if (c.length >= 6) rings.push({ hole: 1, p: c });
      }
      tileOf(i, j).areas.push({ cls, rings });
      areaPieces++;
    }
  }
  // 遠景的地表種類
  const ov = OV_AREA[a.k];
  if (ov) {
    const all = outer.concat(holes);
    for (let gz = Math.max(0, Math.ceil((minZ - bounds.minZ) / OV_CELL)); gz <= Math.min(OV_ROWS - 1, Math.floor((maxZ - bounds.minZ) / OV_CELL)); gz++) {
      for (let gx = Math.max(0, Math.ceil((minX - bounds.minX) / OV_CELL)); gx <= Math.min(OV_COLS - 1, Math.floor((maxX - bounds.minX) / OV_CELL)); gx++) {
        if (pointInRings(bounds.minX + gx * OV_CELL, bounds.minZ + gz * OV_CELL, all)) {
          const k = gz * OV_COLS + gx;
          if (ov === 5 || ovClass[k] !== 5) ovClass[k] = ov;
        }
      }
    }
  }
  areaCount++;
}
log(`地表 ${areaCount} 塊（切成 ${areaPieces} 片）`);

// --- 線（鐵路、河道、跑道） -------------------------------------------------
const LINE_CLASSES = ['rail:rail', 'rail:subway', 'rail:light_rail', 'rail:monorail', 'rail:narrow_gauge', 'rail:funicular', 'water:river', 'water:stream', 'water:canal', 'water:drain', 'water:ditch', 'aero:runway', 'aero:taxiway'];
const LINE_WIDTH = { 'water:river': 18, 'water:stream': 4, 'water:canal': 6, 'water:drain': 2.5, 'water:ditch': 1.5, 'aero:runway': 50, 'aero:taxiway': 22 };
let lineCount = 0;
for await (const l of lines('lines.ndjson')) {
  const cls = LINE_CLASSES.indexOf(l.k);
  if (cls < 0 || l.t) continue; // 地下的不要
  const width = l.w >= 1 && l.w <= 120 ? l.w : (LINE_WIDTH[l.k] ?? 3.2);
  const rb = l.b && l.k.startsWith('rail:') ? railBridges.get(l.id) : null;
  const p = rb ? rb.p : simplify(meters(l.p), 0.5);
  for (const run of splitLine(p, rb ? rb.deck : null)) {
    if (run.p.length < 4) continue;
    tileOf(run.i, run.j).lines.push({ cls, bridge: rb ? 1 : 0, width, p: run.p, deck: rb ? run.e : null });
  }
  lineCount++;
}
log(`線 ${lineCount} 條`);

// 建築密度 → 遠景的都市顏色
for (const t of tiles.values()) {
  for (const b of t.buildings) {
    const p = b.p;
    const gx = Math.round((p[0] - bounds.minX) / OV_CELL);
    const gz = Math.round((p[1] - bounds.minZ) / OV_CELL);
    if (gx >= 0 && gz >= 0 && gx < OV_COLS && gz < OV_ROWS) ovUrban[gz * OV_COLS + gx] += Math.abs(ringArea(p));
  }
}

// ---------------------------------------------------------------------------
// 3) 寫檔
if (existsSync(join(outDir, 't'))) rmSync(join(outDir, 't'), { recursive: true });
mkdirSync(join(outDir, 't'), { recursive: true });

class Writer {
  constructor() {
    this.buf = Buffer.alloc(1 << 16);
    this.pos = 0;
  }
  need(n) {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const b = Buffer.alloc(size);
    this.buf.copy(b, 0, 0, this.pos);
    this.buf = b;
  }
  u8(v) {
    this.need(1);
    this.buf.writeUInt8(v, this.pos);
    this.pos += 1;
  }
  i8(v) {
    this.need(1);
    this.buf.writeInt8(Math.max(-128, Math.min(127, v)), this.pos);
    this.pos += 1;
  }
  u16(v) {
    this.need(2);
    this.buf.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(v))), this.pos);
    this.pos += 2;
  }
  i16(v) {
    this.need(2);
    this.buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v))), this.pos);
    this.pos += 2;
  }
  u32(v) {
    this.need(4);
    this.buf.writeUInt32LE(v, this.pos);
    this.pos += 4;
  }
  /** 點：相對格子左上角的公寸 */
  pts(p, ox, oz) {
    const n = p.length / 2;
    this.u32(n);
    for (let k = 0; k < n; k++) {
      this.i16((p[k * 2] - ox) * 10);
      this.i16((p[k * 2 + 1] - oz) * 10);
    }
  }
  done() {
    return this.buf.subarray(0, this.pos);
  }
}

const list = [];
let totalBytes = 0;
let landTiles = 0;
const heights = new Float32Array(GRID * GRID);
for (let j = J0; j <= J1; j++) {
  for (let i = I0; i <= I1; i++) {
    const t = tiles.get(`${i},${j}`);
    const ox = i * TILE;
    const oz = j * TILE;
    let land = false;
    for (let gz = 0; gz < GRID; gz++) {
      for (let gx = 0; gx < GRID; gx++) {
        const h = heightAt(ox + gx * CELL, oz + gz * CELL);
        heights[gz * GRID + gx] = h;
        if (h > SEA + 0.5) land = true;
      }
    }
    const empty = !t || (!t.roads.length && !t.buildings.length && !t.areas.length && !t.lines.length);
    if (!land && empty) continue; // 整格都是海：不用檔案（遊戲用遠景地形＋海面）
    if (ox + TILE <= core.maxX && ox >= core.minX && oz + TILE <= core.maxZ && oz >= core.minZ) continue; // 整格在信義區裡面
    const w = new Writer();
    w.u32(0x32544347); // 'GCT2'
    w.u16(1);
    w.i16(i);
    w.i16(j);
    w.u16(GRID);
    for (let k = 0; k < GRID * GRID; k++) w.u16(encodeH(heights[k]));
    const roads = t?.roads ?? [];
    w.u32(roads.length);
    for (const r of roads) {
      w.u8(r.cls);
      w.u8((r.oneway === 1 ? 1 : r.oneway === -1 ? 2 : 0) | (r.bridge ? 4 : 0) | (r.link ? 8 : 0) | (r.ghost ? 16 : 0));
      w.u16(r.width * 10);
      w.i8(r.layer);
      w.pts(r.p, ox, oz);
      if (r.bridge) for (const h of r.deck) w.u16(encodeH(h));
    }
    const buildings = t?.buildings ?? [];
    w.u32(buildings.length);
    for (const b of buildings) {
      w.u8(b.style);
      w.u8(Math.min(255, b.levels));
      w.u16(b.h * 10);
      w.u16(b.mh * 10);
      w.pts(b.p, ox, oz);
    }
    const areas = t?.areas ?? [];
    w.u32(areas.length);
    for (const a of areas) {
      w.u8(a.cls);
      w.u16(a.rings.length);
      for (const r of a.rings) {
        w.u8(r.hole);
        w.pts(r.p, ox, oz);
      }
    }
    const lns = t?.lines ?? [];
    w.u32(lns.length);
    for (const l of lns) {
      w.u8(l.cls);
      w.u8(l.bridge ? 1 : 0);
      w.u16(l.width * 10);
      w.pts(l.p, ox, oz);
      if (l.bridge) for (const h of l.deck) w.u16(encodeH(h)); // 高架鐵路：每點的橋面高度
    }
    const data = gzipSync(w.done(), { level: 9 });
    writeFileSync(join(outDir, 't', `${i}_${j}.bin`), data);
    totalBytes += data.length;
    list.push(i, j);
    if (land) landTiles++;
  }
}
log(`寫了 ${list.length / 2} 格（${(totalBytes / 1e6).toFixed(1)} MB）`);

// 遠景地形：每 300 公尺一點的高度＋地表種類
{
  const w = new Writer();
  for (let gz = 0; gz < OV_ROWS; gz++) {
    for (let gx = 0; gx < OV_COLS; gx++) w.u16(encodeH(heightAt(bounds.minX + gx * OV_CELL, bounds.minZ + gz * OV_CELL)));
  }
  for (let k = 0; k < OV_COLS * OV_ROWS; k++) {
    const gx = k % OV_COLS;
    const gz = (k - gx) / OV_COLS;
    const h = heightAt(bounds.minX + gx * OV_CELL, bounds.minZ + gz * OV_CELL);
    let c = ovClass[k];
    // 坡度（看左右上下的點）：山坡是樹林，平的台地（桃園、林口）不是
    const x = bounds.minX + gx * OV_CELL;
    const z = bounds.minZ + gz * OV_CELL;
    const slope = Math.max(Math.abs(heightAt(x + OV_CELL, z) - heightAt(x - OV_CELL, z)), Math.abs(heightAt(x, z + OV_CELL) - heightAt(x, z - OV_CELL))) / (OV_CELL * 2);
    if (h <= SEA + 0.5) c = 1;
    else if (ovUrban[k] > OV_CELL * OV_CELL * 0.06) c = 2;
    else if (!c) c = slope > 0.08 || h > 300 ? 3 : 0;
    w.u8(c);
  }
  writeFileSync(join(outDir, 'overview.bin'), gzipSync(w.done(), { level: 9 }));
}
{
  // 主要道路：u32 條數；每條 u8 等級、u32 點數、u16 x、u16 z（離範圍左上角幾個 2 公尺）
  const w = new Writer();
  w.u32(mapRoads.length);
  for (const r of mapRoads) {
    w.u8(r.rank);
    w.u32(r.p.length / 2);
    for (let k = 0; k < r.p.length; k += 2) {
      w.u16((r.p[k] - bounds.minX) / 2);
      w.u16((r.p[k + 1] - bounds.minZ) / 2);
    }
  }
  const data = gzipSync(w.done(), { level: 9 });
  writeFileSync(join(outDir, 'roads.bin'), data);
  log(`全螢幕地圖的主要道路 ${mapRoads.length} 條（${(data.length / 1e6).toFixed(1)} MB）`);
}

// 地名、山、車站（之後給大地圖用）
{
  const labels = [];
  for await (const p of lines('points.ndjson')) {
    if (!p.n || !['place', 'peak', 'station'].includes(p.k)) continue;
    const x = p.x / 10;
    const z = p.z / 10;
    if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) continue;
    labels.push([p.k === 'place' ? p.a || 'place' : p.k, p.n, Math.round(x), Math.round(z)]);
  }
  writeFileSync(join(outDir, 'labels.json'), JSON.stringify(labels));
  log(`地名 ${labels.length} 個`);
}

writeFileSync(
  join(outDir, 'manifest.json'),
  JSON.stringify({
    version: 1,
    name: '北台灣',
    attribution: '地圖資料 © OpenStreetMap 貢獻者（ODbL）；地形：AWS Terrain Tiles',
    origin: ORIGIN,
    metersPerDegree: { lat: M_LAT, lon: M_LON },
    tile: TILE,
    grid: GRID,
    heightOffset: H_OFFSET,
    sea: SEA,
    bounds,
    core,
    overview: { file: 'overview.bin', x0: bounds.minX, z0: bounds.minZ, cell: OV_CELL, cols: OV_COLS, rows: OV_ROWS },
    mapRoads: { file: 'roads.bin', x0: bounds.minX, z0: bounds.minZ, unit: 2 },
    roadClasses: ROAD_CLASSES,
    areaClasses: AREA_CLASSES,
    lineClasses: LINE_CLASSES,
    styles: STYLES,
    tiles: list,
  }),
);
log(`完成 → ${outDir}`);
