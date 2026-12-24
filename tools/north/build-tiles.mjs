// [北台灣] 把抽出來的 OpenStreetMap 資料和地形高度圖切成 1 公里一格的小檔案（遊戲邊走邊載入）
//
//   node --max-old-space-size=4096 tools/north/build-tiles.mjs [features 資料夾] [terrain 資料夾] [輸出資料夾] [信義區 core.json]
//   預設：data/raw-north/features  data/raw-north/terrain  public/data/north  public/data/xinyi/core.json
//
// 座標和信義區一樣（原點 25.0345N 121.566E，x 往東、z 往南，公尺）。信義區＋松山機場的範圍（core）裡面的
// 道路、建築不放進來（那裡用原本做得很細的地圖）。
// 每一格（t/{i}_{j}.bin，gzip 壓縮）：地形高度 41×41、道路（含高架的橋面高度）、建築、地表（樹林、水、公園…）、
// 線（鐵路、河道、跑道）。格式見下面的「3) 寫檔」；遊戲端在 src/world/region/tileFormat.js 讀。
// 地圖資料 © OpenStreetMap 貢獻者（ODbL）；OpenStreetMap 沒有的房子：3D-GloBFP（Che et al. 2024，CC BY 4.0，見 extra-buildings.mjs）；地形：AWS Terrain Tiles。
import { createReadStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { gzipSync } from 'node:zlib';
import { join, resolve } from 'node:path';
import { decodePng } from '../png.mjs';
import { keyOf, placeOf, solveDecks } from './decks.mjs';
import { flareDecks, flareParts } from './flare.mjs';
import { fitWidths } from './widths.mjs';
import { spreadRoads } from './spread.mjs';
import { flareAt } from '../../src/world/region/roadShape.js';
import { laneLayout } from '../../src/world/region/streetWindow.js';
import { carveUnder, gradeTerrain } from './grade.mjs';
import { CUT, liftOver, sinkUnder, solveTunnels, TUBE, WALL_GAP } from './tunnels.mjs';
import { runtimeGround } from './run-ground.mjs';
import { buildNav } from './nav.mjs';
import { assignUses, USE_NAMES } from './uses.mjs';
import { prepareTunnels } from '../../src/world/region/tunnelShape.js';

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
const coreMap = JSON.parse(readFileSync(corePath, 'utf8'));
const core = coreMap.bounds;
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
// 遊戲用的地形點（每 25 公尺一個，整個北台灣）；路經過的地方會整地（見 grade.mjs）
const land = { cols: (I1 - I0 + 1) * (GRID - 1) + 1, rows: (J1 - J0 + 1) * (GRID - 1) + 1, x0: I0 * TILE, z0: J0 * TILE, cell: CELL, h: null };
land.h = new Float32Array(land.cols * land.rows);
for (let gz = 0; gz < land.rows; gz++) for (let gx = 0; gx < land.cols; gx++) land.h[gz * land.cols + gx] = heightAt(land.x0 + gx * CELL, land.z0 + gz * CELL);
/** 地面高度：和遊戲裡的地形網格同樣的三角形切法 */
function groundAt(x, z) {
  const { cols, rows, h } = land;
  const gx = Math.min(cols - 1.001, Math.max(0, (x - land.x0) / CELL));
  const gz = Math.min(rows - 1.001, Math.max(0, (z - land.z0) / CELL));
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const k = iz * cols + ix;
  if (fx + fz <= 1) return h[k] + (h[k + 1] - h[k]) * fx + (h[k + cols] - h[k]) * fz;
  const c = h[k + cols + 1];
  return c + (h[k + cols] - c) * (1 - fx) + (h[k + 1] - c) * (1 - fz);
}
log(`地形點 ${land.cols}×${land.rows}`);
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

// 不要的路：便道的一頭接在高架道路上，又從另一條高架上面低低地跨過去，把主線擋住（八里新店線）
const DROP = new Set([307257318]);
async function* lines(file) {
  const rl = createInterface({ input: createReadStream(join(featDir, file)), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (file !== 'roads.ndjson' || !DROP.has(row.id)) yield row;
  }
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
    if (skipCore) {
      // 信義區的邊界也要切：遊戲會把信義區的路切在同一個地方，兩邊剛好接起來
      for (const x of [core.minX, core.maxX]) {
        const t = dx !== 0 ? (x - ax) / dx : 0;
        const z = az + dz * t;
        if (t > 0 && t < 1 && z >= core.minZ && z <= core.maxZ) ts.push(t);
      }
      for (const z of [core.minZ, core.maxZ]) {
        const t = dz !== 0 ? (z - az) / dz : 0;
        const x = ax + dx * t;
        if (t > 0 && t < 1 && x >= core.minX && x <= core.maxX) ts.push(t);
      }
    }
    // 格子的邊界離原本的點很近：就切在那個點（不然會多一小段幾公分的路，方向是歪的，畫出來的護欄會橫過車道）
    const near = 0.45 / (Math.hypot(dx, dz) || 1);
    if (dx !== 0) {
      for (let g = Math.ceil(Math.min(ax, bx) / TILE); g * TILE < Math.max(ax, bx); g++) {
        const t = (g * TILE - ax) / dx;
        if (t > near && t < 1 - near) ts.push(t);
      }
    }
    if (dz !== 0) {
      for (let g = Math.ceil(Math.min(az, bz) / TILE); g * TILE < Math.max(az, bz); g++) {
        const t = (g * TILE - az) / dz;
        if (t > near && t < 1 - near) ts.push(t);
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

function guessWidth(r) {
  if (r.w >= 2 && r.w <= 60) return r.w;
  const lane = LANE[r.k] ?? 3;
  if (r.l >= 1 && r.l <= 12) return r.l * lane + (r.k === 'motorway' || r.k === 'trunk' ? 2.4 : 0.8);
  const w = ROAD_DEFAULT[r.k] ?? 5;
  // 雙向的大馬路常常畫成兩條單行道（每條只有一半寬）
  if (r.o && (r.k === 'trunk' || r.k === 'primary' || r.k === 'secondary')) return w * 0.62;
  return w;
}

// 信義區的地圖沒有做高架的國道、快速道路（中山高、市民大道高架、建國高架、環東…）：這些在信義區裡面也由這裡畫
//（規則要和 src/world/xinyi/RoadGraph.js 的 skipRoad 一樣）
const isElevated = (r) => /^(motorway|trunk)(_link)?$/.test(r.k) && (r.b || r.y > 0 || /高架|匝道/.test(r.n)) && !(r.y < 0) && !/地下道/.test(r.n);
// 信義區沒有做隧道、車行地下道（規則要和 skipRoad 一樣）：也由這裡畫，包含接到地面的引道
const isSunken = (r) => r.t || r.y < 0 || /地下道/.test(r.n);
let roadCount = 0;
let bridgeCount = 0;
let tunnelCount = 0;
let tunnelSkipped = 0;
let ghostCount = 0;
// 全螢幕地圖用的主要道路（整個北台灣；簡化過，檔案才不會太大）
const MAP_RANK = { motorway: 5, trunk: 4, primary: 3, secondary: 2, tertiary: 1, motorway_link: 4, trunk_link: 3, primary_link: 2 };
const mapRoads = [];
// [北台灣街道] 紅綠燈、斑馬線：只留剛好在車道上的點（人行步道上的用不到）
const streetPoint = new Map(); // 位置（公寸）→ 1 紅綠燈、2 斑馬線、4 確定在路上
const pointKey = keyOf;
for await (const p of lines('points.ndjson')) {
  const flag = p.k === 'signal' ? (p.a === 'crossing' ? 3 : 1) : p.k === 'cross' ? 2 : 0;
  if (flag) streetPoint.set(pointKey(p.x, p.z), (streetPoint.get(pointKey(p.x, p.z)) ?? 0) | flag);
}
// 來回分開的兩條路疊在一起：路寬縮到剛好碰在一起
const fitted = await fitWidths({ roads: () => lines('roads.ndjson'), widthOf: guessWidth, log });
// 還是疊到的：中線往兩邊挪一點，挪不開的那一小段畫窄一點（路會切成好幾條，路寬在 fit）
const spread = await spreadRoads({
  roads: () => lines('roads.ndjson'),
  async *buildings() {
    yield* lines('buildings.ndjson');
    if (existsSync(join(featDir, 'extra.ndjson'))) yield* lines('extra.ndjson');
  },
  widthOf: (r) => fitted.get(r.id) ?? guessWidth(r),
  fixed: (x, z) => x > core.minX - 40 && x < core.maxX + 40 && z > core.minZ - 40 && z < core.maxZ + 40,
  ignore: (r) => inCore(r.p[0] / 10, r.p[1] / 10) && !isElevated(r),
  log,
});
const { roads } = spread;
for (const [key, flag] of [...streetPoint]) {
  // 路口挪了，那裡的紅綠燈、斑馬線也跟著
  const to = spread.at(...placeOf(key));
  if (!to) continue;
  streetPoint.delete(key);
  streetPoint.set(pointKey(...to), flag);
}
const roadWidth = (r) => r.fit ?? fitted.get(r.id) ?? fitted.get(Math.floor(r.id)) ?? guessWidth(r); // 切成好幾條的，編號是原本的加上小數
/** 幾線道（存在格子檔裡；0：地圖上沒寫，遊戲用路寬推算） */
const laneTotal = (r) => (r.l >= 1 && r.l <= 7 ? r.l : fitted.has(Math.floor(r.id)) ? Math.min(7, laneLayout(r.k, guessWidth(r), true)) : 0);
// 整地：山坡上的路、鐵路經過的地方，地形修成路的高度
const touched = await gradeTerrain({
  grid: land,
  at: groundAt,
  roads,
  rails: () => lines('lines.ndjson'),
  roadClasses: ROAD_CLASSES,
  widthOf: roadWidth,
  skip: inCore,
  log,
});
// 地下道挖不下去的地方（洞口就是路口、上面就是鐵路）：換成上面的路架橋。先試算一次才知道是哪些
const rawRails = () => lines('lines.ndjson');
// 橋頭就是路口、抬不高的橋（sunk.json：用 --decks 找出來的）：下面的路改成地下道
const low = process.argv.includes('--decks') ? [] : JSON.parse(readFileSync(new URL('./sunk.json', import.meta.url), 'utf8'));
const dug = await sinkUnder({ low, roads, rails: rawRails, widthOf: roadWidth, log });
const trial = await solveTunnels({ roads: dug.roads, rails: rawRails, decks: { road: new Map(), rail: new Map() }, heightAt: runtimeGround({ grid: land, mapHeight: coreMap.height, core }), widthOf: roadWidth, keep: streetPoint, low, log: () => {} });
const lifted = liftOver({ groups: trial.groups, roads: dug.roads, rails: rawRails, skip: inCore, log });
// 高架道路、橋、匝道、高架鐵路的橋面高度（見 decks.mjs）
const decks = await solveDecks({
  roads: lifted.roads,
  rails: lifted.rails,
  roadClasses: ROAD_CLASSES,
  heightAt: groundAt,
  carve: (points) => carveUnder(points, { grid: land, touched }),
  widthOf: roadWidth,
  drawn: (r, x, z) => !inCore(x, z) || isElevated(r),
  keep: streetPoint,
  log,
});
if (process.argv.includes('--decks')) {
  // 只檢查橋面高度：哪些橋太低
  writeFileSync(join(outDir, 'low-decks.json'), JSON.stringify({ low: decks.low, steps: decks.steps }));
  process.exit(0);
}
// 隧道、地下道的路面高度（見 tunnels.mjs）
const runGround = runtimeGround({ grid: land, mapHeight: coreMap.height, core });
const tunnels = await solveTunnels({ roads: lifted.roads, rails: lifted.rails, decks, heightAt: runGround, widthOf: roadWidth, keep: streetPoint, log });
const coreTakes = []; // 信義區自己畫的路，變成引道的那一段（改由這裡畫）：[頭 x, z, 尾 x, z]
const tunnelNames = []; // 洞口上面的名字：[x, z, 洞口上緣多高, 朝外的方向 x, z, 半寬, 名字]
const coreRamps = []; // 信義區裡面的地下道，兩頭在哪裡（接到信義區的路）：[x, z, …]
/** 橋面離格線很近的部分：隔壁那一格也登記一份（不畫，只給護欄、橋墩參考） */
const copies = []; // 隔壁登記的那一份是從哪一條來的（橋面變寬的部分也要一樣）
function borderDecks(road, run, cls, width, oneway, tunnel = null) {
  const near = width / 2 + 9;
  const x0 = run.i * TILE;
  const z0 = run.j * TILE;
  for (let di = -1; di <= 1; di++) {
    for (let dj = -1; dj <= 1; dj++) {
      if (!di && !dj) continue;
      const close = (k) => {
        const x = run.p[k * 2] - x0;
        const z = run.p[k * 2 + 1] - z0;
        return (di === 0 || (di < 0 ? x < near : x > TILE - near)) && (dj === 0 || (dj < 0 ? z < near : z > TILE - near));
      };
      let from = -1;
      const n = run.p.length / 2;
      for (let k = 0; k <= n; k++) {
        const on = k < n && (close(k) || (k + 1 < n && close(k + 1)) || (k > 0 && close(k - 1)));
        if (on && from < 0) from = k;
        if (on || from < 0) continue;
        if (k - from >= 2) {
          const ghost = { cls, oneway, bridge: 1, link: 0, ghost: 1, width, layer: tunnel?.layer ?? 0, tube: tunnel?.tube, p: run.p.slice(from * 2, k * 2), deck: run.e.slice(from, k) };
          tileOf(run.i + di, run.j + dj).roads.push(ghost);
          if (!tunnel) copies.push({ ghost, road, from, to: k - 1 });
        }
        from = -1;
      }
    }
  }
}
/** 名牌只放在開進去的那一頭（單行道的出口不用） */
function nameMouths({ p, deck, clear, ends }, r, width) {
  const n = deck.length;
  for (const [bit, a, b, exit] of [[1, 0, 1, r.o < 0], [2, n - 1, n - 2, r.o === 1]]) {
    if (!(ends & bit) || exit) continue;
    const dx = p[a * 2] - p[b * 2];
    const dz = p[a * 2 + 1] - p[b * 2 + 1];
    const len = Math.hypot(dx, dz) || 1;
    tunnelNames.push([Math.round(p[a * 2] * 10) / 10, Math.round(p[a * 2 + 1] * 10) / 10, Math.round((deck[a] + clear) * 100) / 100, Math.round((dx / len) * 1000) / 1000, Math.round((dz / len) * 1000) / 1000, Math.round(width * 5) / 10, r.n]);
  }
}
for await (const r of lifted.roads()) {
  if (r.k !== 'track' && r.k !== 'pedestrian') {
    for (let k = 0; k < r.p.length; k += 2) {
      const key = pointKey(r.p[k], r.p[k + 1]);
      const flag = streetPoint.get(key);
      if (flag) streetPoint.set(key, flag | 4);
    }
  }
  const tunnel = tunnels.road.get(r.id);
  if (r.t && !tunnel) {
    tunnelSkipped++; // 停車場、死路，或是真的挖不下去的：不畫（免得畫在山頂上）
    continue;
  }
  const cls = ROAD_CLASSES.indexOf(r.k);
  if (cls < 0) continue;
  const p = meters(r.p);
  const width = roadWidth(r);
  const pieces = tunnel ?? decks.road.get(r.id) ?? [{ p, deck: null }]; // 橋、隧道；引道延長過來的地面的路切成幾段
  if (tunnel) tunnelCount++;
  else if (pieces.some((q) => q.deck)) bridgeCount++;
  if (MAP_RANK[r.k] && !inCore(p[0], p[1])) mapRoads.push({ rank: MAP_RANK[r.k], p: simplify(p, 10) });
  const elevated = isElevated(r);
  const sunken = isSunken(r) && r.k !== 'pedestrian' && r.k !== 'track' && (tunnel || /地下道/.test(r.n)); // 信義區自己沒有畫的
  if (sunken && !elevated) for (const k of [0, p.length - 2]) if (inCore(p[k], p[k + 1])) coreRamps.push(Math.round(p[k] * 10) / 10, Math.round(p[k + 1] * 10) / 10);
  for (const piece of tunnel ?? []) if (piece.clear && /隧道|地下道/.test(r.n ?? '')) nameMouths(piece, r, width);
  for (const piece of pieces) {
    const cut = piece.cut ? (piece.clear ? TUBE : CUT) : 0;
    if (cut === CUT && !sunken && !elevated && inCore(piece.p[0], piece.p[1])) coreTakes.push([piece.p[0], piece.p[1], piece.p[piece.p.length - 2], piece.p[piece.p.length - 1]].map((v) => Math.round(v * 10) / 10));
    const runs = splitLine(piece.p, piece.deck, !elevated && !sunken && !cut);
    runs.forEach((run, n) => {
      if (run.p.length < 4) return;
      // 隧道的洞口只有真正的頭尾才是（切在格子邊界上的不是）
      const ends = cut === TUBE ? (n === 0 ? piece.ends & 1 : 0) | (n === runs.length - 1 ? piece.ends & 2 : 0) : 0;
      const tube = cut === TUBE ? ends | (piece.arch ? 4 : 0) | (Math.max(0, Math.min(31, Math.round((piece.clear - 2.8) * 10))) << 3) : 0;
      const layer = cut || r.y;
      const road = { cls, oneway: r.o, bridge: piece.deck ? 1 : 0, link: r.k.endsWith('_link') ? 1 : 0, width, lanes: laneTotal(r), layer, tube, p: run.p, deck: piece.deck ? run.e : null };
      tileOf(run.i, run.j).roads.push(road);
      if (piece.deck) borderDecks(road, run, cls, width, r.o, cut ? { layer, tube } : null);
    });
  }
  // 信義區裡面地面的路：不畫（信義區自己有），只給高架橋的橋墩參考，不要立在車道上。
  // 地圖上是橋的（麥帥一橋、大直橋）信義區也畫在地面上；有名字的服務道路（199 巷）有車在走
  if (!elevated && !sunken && (r.k !== 'service' || r.n) && r.k !== 'track' && r.k !== 'pedestrian') {
    for (const run of splitLine(p, null, 'only')) {
      if (run.p.length < 4) continue;
      tileOf(run.i, run.j).roads.push({ cls, oneway: r.o, bridge: 0, link: 0, ghost: 1, width, layer: 0, p: run.p, deck: null });
      ghostCount++;
    }
  }
  roadCount++;
}
log(`道路 ${roadCount} 條（高架／橋 ${bridgeCount}、隧道／地下道 ${tunnelCount}，停車場之類不做的隧道 ${tunnelSkipped}；信義區地面的路給橋墩參考 ${ghostCount} 段）`);
{
  // 橋面在接頭慢慢變寬、變窄（見 flare.mjs）
  const all = [...tiles.values()].flatMap((t) => t.roads.filter((r) => !r.ghost));
  const { count, widest } = flareDecks(all, (r) => r.bridge && r.layer > TUBE, groundAt);
  for (const { ghost, road, from, to } of copies) {
    if (!road.flare) continue;
    const s = [0];
    for (let k = 1; k < road.p.length / 2; k++) s.push(s[k - 1] + Math.hypot(road.p[k * 2] - road.p[k * 2 - 2], road.p[k * 2 + 1] - road.p[k * 2 - 1]));
    const flare = [from, to].map((k) => flareAt(road, s[k], s[s.length - 1]) - road.width / 2);
    if (flare[0] > 0 || flare[1] > 0) ghost.flare = flare;
  }
  log(`橋面在接頭慢慢變寬：${count} 個，最多每邊寬 ${widest.toFixed(1)} 公尺`);
}

// 信義區裡面要挖開的地面（露天的引道、頂露在外面的隧道）：一塊一塊四邊形 [x, z, …]，和遊戲裡北台灣的地形挖的一樣
const coreCuts = [];
{
  const seen = new Set();
  for (const t of tiles.values()) {
    const list = t.roads.filter((r) => r.layer <= TUBE && r.deck).map((r) => ({ ...r, deck: r.deck.slice(), clear: 2.8 + (r.tube >> 3) / 10 }));
    if (!list.length) continue;
    for (const q of prepareTunnels(list, runGround).holes.quads) {
      if (!q.some((v, k) => k % 2 === 0 && inCore(q[k], q[k + 1]))) continue;
      const quad = q.map((v) => Math.round(v * 100) / 100);
      const key = quad.map((v) => Math.round(v * 2)).join(',');
      if (seen.has(key)) continue; // 隔壁那一格伸過來的同一塊
      seen.add(key);
      coreCuts.push(quad);
    }
  }
}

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
  // 雨棚、車棚：只有屋頂那一片，底下是空的（車子可以從下面過）
  const mh = style === 'roof' ? Math.max(0, h - 0.3) : Math.max(0, Math.min(b.mh || 0, h - 1));
  return { style: STYLES.indexOf(style), h: Math.min(h, 600), mh, levels: levels || Math.max(1, Math.round((h - mh) / 3.2)) };
}
let buildingCount = 0;
let buildingCore = 0;
let buildingUnder = 0;
/** 房子的外框 → { p, cx, cz }；碰到信義區的、太小的回傳 null */
function footprint(raw, tolerance) {
  let p = meters(raw);
  const n = p.length / 2;
  if (n < 3) return null;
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
    return null;
  }
  p = simplify(p.concat(p[0], p[1]), tolerance, true);
  p.length -= 2; // 拿掉重複的終點
  if (p.length < 6 || Math.abs(ringArea(p)) < 4) return null;
  if (ringArea(p) > 0) {
    // 統一成和信義區一樣的方向（從上往下看、北方在上是逆時針：這個公式算出來是負的；外側法線 = (-dz, dx)）
    const q = [];
    for (let k = p.length - 2; k >= 0; k -= 2) q.push(p[k], p[k + 1]);
    p = q;
  }
  return { p, cx, cz };
}
for await (const b of lines('buildings.ndjson')) {
  if (b.u) {
    buildingUnder++; // 地下街、捷運地下車站：不畫在地面上
    continue;
  }
  const f = footprint(b.p, 0.3);
  if (!f) continue;
  tileOf(tileIndex(f.cx), tileIndex(f.cz)).buildings.push({ ...buildingShape(b, f.p), p: f.p, station: b.k === 'train_station' || b.k === 'transportation' || /站/.test(b.n ?? ''), kind: b.k, name: b.n, tag: b.a, hash: b.id });
  buildingCount++;
}
log(`建築 ${buildingCount} 棟（信義區裡面的 ${buildingCore} 棟用原本的地圖；地下的 ${buildingUnder} 棟不畫）`);

// 路、鐵軌和房子撞在一起的地方：先把線段放進格子裡查
// [x0, z0, x1, z1, 半寬, 離地多高（地面的是 0）, 兩頭的橋面高度, 1 道路的橋／2 鐵路的橋, 1 道路／2 鐵路]
const SEG = 40;
const segs = new Map();
const small = new Set(['service', 'track', 'pedestrian'].map((k) => ROAD_CLASSES.indexOf(k)));
const addSegs = (p, half, deck, kind = 0) => {
  for (let k = 0; k + 3 < p.length; k += 2) {
    const above = deck ? Math.min(deck[k / 2], deck[k / 2 + 1]) - groundAt((p[k] + p[k + 2]) / 2, (p[k + 1] + p[k + 3]) / 2) : 0;
    const s = [p[k], p[k + 1], p[k + 2], p[k + 3], half, above, deck ? deck[k / 2] : 0, deck ? deck[k / 2 + 1] : 0, deck ? kind : 0, kind];
    for (let i = Math.floor(Math.min(s[0], s[2]) / SEG); i <= Math.floor(Math.max(s[0], s[2]) / SEG); i++) {
      for (let j = Math.floor(Math.min(s[1], s[3]) / SEG); j <= Math.floor(Math.max(s[1], s[3]) / SEG); j++) {
        const id = i * 100003 + j;
        const list = segs.get(id);
        if (list) list.push(s);
        else segs.set(id, [s]);
      }
    }
  }
};
for (const t of tiles.values()) {
  for (const r of t.roads) {
    if (r.ghost || r.layer === TUBE || (small.has(r.cls) && !r.bridge)) continue;
    if (r.layer === CUT) addSegs(r.p, r.width / 2 + WALL_GAP + 0.4, null, 1); // 露天的引道：房子要讓開
    else addSegs(r.p, r.width / 2 + 0.6, r.bridge ? r.deck : null, 1);
    if (r.flare) for (const q of flareParts(r)) addSegs(q.p, q.half + 0.6, q.deck, 1);
  }
}
for await (const l of lifted.rails()) {
  if (l.t || !l.k.startsWith('rail:')) continue;
  for (const q of decks.rail.get(l.id) ?? [{ p: meters(l.p), deck: null }]) addSegs(q.p, q.deck ? 4 : 2.4, q.deck, 2);
}
/** 地面的路（和比房子低的高架橋）在這棟 h 公尺高的房子裡面走多長（公尺）：[總長, 最長的那一段路] */
const roadInside = (p, h) => {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (let k = 0; k < p.length; k += 2) {
    x0 = Math.min(x0, p[k]);
    x1 = Math.max(x1, p[k]);
    z0 = Math.min(z0, p[k + 1]);
    z1 = Math.max(z1, p[k + 1]);
  }
  const seen = new Set();
  let total = 0;
  let most = 0;
  let worst = null;
  for (let i = Math.floor(x0 / SEG); i <= Math.floor(x1 / SEG); i++) {
    for (let j = Math.floor(z0 / SEG); j <= Math.floor(z1 / SEG); j++) {
      for (const s of segs.get(i * 100003 + j) ?? []) {
        if (seen.has(s)) continue;
        seen.add(s);
        if (s[5] > h + 1.5) continue; // 高架橋從房子上面過去
        const length = Math.hypot(s[2] - s[0], s[3] - s[1]);
        const steps = Math.ceil(length);
        let own = 0;
        for (let k = 0; k < steps; k++) {
          const f = (k + 0.5) / steps;
          const x = s[0] + (s[2] - s[0]) * f;
          const z = s[1] + (s[3] - s[1]) * f;
          if (x > x0 && x < x1 && z > z0 && z < z1 && pointInRings(x, z, [p])) own += length / steps;
        }
        total += own;
        if (own > most) {
          most = own;
          worst = s;
        }
      }
    }
  }
  return [total, worst];
};
/** 只留 depth(x, z) ≥ 0 的那一邊 */
const clipHalf = (p, depth) => {
  const out = [];
  for (let k = 0, n = p.length; k < n; k += 2) {
    const j = (k + 2) % n;
    const a = depth(p[k], p[k + 1]);
    const b = depth(p[j], p[j + 1]);
    if (a >= 0) out.push(p[k], p[k + 1]);
    if (a >= 0 !== b >= 0) out.push(p[k] + ((p[j] - p[k]) * a) / (a - b), p[k + 1] + ((p[j + 1] - p[k + 1]) * a) / (a - b));
  }
  return out;
};
/** (x, z) 在路 s 中線的哪一邊、多遠（右手邊是正的） */
const sideOf = (s) => {
  const length = Math.hypot(s[2] - s[0], s[3] - s[1]) || 1;
  const nx = -(s[3] - s[1]) / length;
  const nz = (s[2] - s[0]) / length;
  return (x, z) => (x - s[0]) * nx + (z - s[1]) * nz;
};
/** 沿著路 s 切成兩半，中間留出馬路 */
const halves = (p, s) => {
  const side = sideOf(s);
  return [clipHalf(p, (x, z) => side(x, z) - s[4]), clipHalf(p, (x, z) => -side(x, z) - s[4])];
};
/** 在馬路 s 正上方的那一條 */
const overRoad = (p, s) => {
  const side = sideOf(s);
  return clipHalf(clipHalf(p, (x, z) => s[4] - side(x, z)), (x, z) => s[4] + side(x, z));
};
/** 切剩的一塊：太小、太薄（平均不到 1.8 公尺寬，像一片牆）的不要 */
const scrap = (p, least) => {
  if (p.length < 6) return true;
  const area = Math.abs(ringArea(p));
  let around = 0;
  for (let k = 0, n = p.length; k < n; k += 2) around += Math.hypot(p[(k + 2) % n] - p[k], p[(k + 3) % n] - p[k + 1]);
  return area < least || (area * 2) / around < 1.8;
};
const splitByRoads = (p, h, depth = 0) => {
  if (depth ? scrap(p, 20) : p.length < 6 || Math.abs(ringArea(p)) < 20) return [];
  const [total, worst] = roadInside(p, h);
  if (total <= 2) return [p];
  if (depth >= 5) return total <= 6 ? [p] : [];
  return halves(p, worst).flatMap((q) => splitByRoads(q, h, depth + 1));
};
/** 高架橋從這棟房子裡面穿過去的面積、最重疊的那一段、橋底離房子的地面多高（base：房子的地面高度） */
const decksInside = (p, base, h, mh, rails) => {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (let k = 0; k < p.length; k += 2) {
    x0 = Math.min(x0, p[k]);
    x1 = Math.max(x1, p[k]);
    z0 = Math.min(z0, p[k + 1]);
    z1 = Math.max(z1, p[k + 1]);
  }
  const hit = { area: 0, clear: Infinity, worst: null };
  const seen = new Set();
  let most = 0;
  const REACH = 12; // 線段在格子外面，但路面很寬、伸進來
  for (let i = Math.floor((x0 - REACH) / SEG); i <= Math.floor((x1 + REACH) / SEG); i++) {
    for (let j = Math.floor((z0 - REACH) / SEG); j <= Math.floor((z1 + REACH) / SEG); j++) {
      for (const s of segs.get(i * 100003 + j) ?? []) {
        if (!s[8] || (s[8] === 2 && !rails) || seen.has(s)) continue;
        seen.add(s);
        const length = Math.hypot(s[2] - s[0], s[3] - s[1]);
        if (length < 0.1) continue;
        const nx = -(s[3] - s[1]) / length;
        const nz = (s[2] - s[0]) / length;
        const along = Math.ceil(length);
        const across = Math.ceil(s[4] * 2);
        let own = 0;
        for (let a = 0; a < along; a++) {
          const f = (a + 0.5) / along;
          const y = s[6] + (s[7] - s[6]) * f;
          if (y - 1.4 > base + h || y + 4.5 < base + mh) continue; // 橋在房子上面（或下面）過去
          for (let b = 0; b < across; b++) {
            const o = ((b + 0.5) / across) * 2 * s[4] - s[4];
            const x = s[0] + (s[2] - s[0]) * f + nx * o;
            const z = s[1] + (s[3] - s[1]) * f + nz * o;
            if (x < x0 || x > x1 || z < z0 || z > z1 || !pointInRings(x, z, [p])) continue;
            own += (length / along) * ((2 * s[4]) / across);
            hit.clear = Math.min(hit.clear, y - 1.4 - base);
          }
        }
        hit.area += own;
        if (own > most) {
          most = own;
          hit.worst = s;
        }
      }
    }
  }
  return hit;
};
// OSM 的房子擋到高架道路（橋下的市場、停車場沒有標高度；路旁的大樓邊邊碰到）：
// 大部分在橋下的壓低到橋底；只碰到一邊的把那一邊切掉；高架鐵路也一樣（車站除外，軌道本來就在裡面）
const blocking = { low: 0, cut: 0, gone: 0 };
const clearDecks = (b, depth = 0) => {
  const area = Math.abs(ringArea(b.p));
  let base = 0;
  for (let k = 0; k < b.p.length; k += 2) base += (groundAt(b.p[k], b.p[k + 1]) * 2) / b.p.length;
  const bottom = STYLES[b.style] === 'roof' ? b.h - 0.3 : b.mh; // 雨棚只有屋頂那一片
  const { area: hit, clear, worst } = decksInside(b.p, base, b.h, bottom, !b.station);
  if (hit < 0.6) return [b];
  const room = clear - 0.3;
  if (room >= 2.6 && room > b.mh + 2 && (hit > area * 0.3 || area < 60 || depth >= 6)) {
    blocking.low++;
    return [{ ...b, h: room, levels: Math.max(1, Math.round((room - b.mh) / 3.2)) }];
  }
  if (depth >= 6) return [];
  if (!depth) blocking.cut++;
  const pieces = halves(b.p, worst)
    .filter((p) => !scrap(p, 20))
    .flatMap((p) => clearDecks({ ...b, p }, depth + 1));
  if (!pieces.length && !depth) blocking.gone++;
  return pieces;
};
/** 地面的車道壓到這棟房子：[壓到的面積, 壓最多的那一段, 路中線在房子裡走多長] */
const roadsInside = (p) => {
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (let k = 0; k < p.length; k += 2) {
    x0 = Math.min(x0, p[k]);
    x1 = Math.max(x1, p[k]);
    z0 = Math.min(z0, p[k + 1]);
    z1 = Math.max(z1, p[k + 1]);
  }
  let area = 0;
  let through = 0;
  let most = 0;
  let worst = null;
  const seen = new Set();
  const rings = [p];
  for (let i = Math.floor((x0 - 10) / SEG); i <= Math.floor((x1 + 10) / SEG); i++) {
    for (let j = Math.floor((z0 - 10) / SEG); j <= Math.floor((z1 + 10) / SEG); j++) {
      for (const s of segs.get(i * 100003 + j) ?? []) {
        if (s[9] !== 1 || s[8] || seen.has(s)) continue;
        seen.add(s);
        const half = s[4] - 0.45; // 車道邊再留一點點
        if (Math.max(s[0], s[2]) + half < x0 || Math.min(s[0], s[2]) - half > x1 || Math.max(s[1], s[3]) + half < z0 || Math.min(s[1], s[3]) - half > z1) continue;
        const length = Math.hypot(s[2] - s[0], s[3] - s[1]);
        if (length < 0.1) continue;
        const nx = -(s[3] - s[1]) / length;
        const nz = (s[2] - s[0]) / length;
        const along = Math.ceil(length);
        const across = Math.ceil(half);
        const cell = (length / along) * (half / across);
        let own = 0;
        for (let a = 0; a < along; a++) {
          const f = (a + 0.5) / along;
          const cx = s[0] + (s[2] - s[0]) * f;
          const cz = s[1] + (s[3] - s[1]) * f;
          for (let q = -across; q <= across; q++) {
            const o = (q / across) * half;
            const x = cx + nx * o;
            const z = cz + nz * o;
            if (x < x0 || x > x1 || z < z0 || z > z1 || !pointInRings(x, z, rings)) continue;
            if (q) own += cell;
            else through += length / along;
          }
        }
        area += own;
        if (own > most) {
          most = own;
          worst = s;
        }
      }
    }
  }
  return [area, worst, through];
};
/**
 * 房子的邊邊壓到地面的車道（房子的輪廓、路寬都有誤差）：切掉壓到的那一條，車子才不會撞牆。
 * 整條路從中間穿過去的：高架的車站整棟離地；比較高的樓，馬路上面那一條離地（過街樓）；其他的切開，馬路上的不要
 */
const PASS = 5; // 過街樓的底離地多高（公尺；公車過得去）
const trimmed = { count: 0, area: 0, through: 0, raised: 0, stations: 0 };
const clearRoads = (b) => {
  if (b.mh > 4 || STYLES[b.style] === 'roof') return [b];
  const full = Math.abs(ringArea(b.p));
  const [hit, , through] = roadsInside(b.p);
  if (hit < 0.5) return [b];
  const lift = (p, least) => {
    const h = Math.max(b.h, least);
    return { ...b, p, mh: PASS, h, levels: Math.max(1, Math.round((h - PASS) / 3.2)) };
  };
  if (through > 3 && b.station) {
    trimmed.stations++;
    return [lift(b.p, PASS + 6)];
  }
  const over = through > 3 && b.h - b.mh >= 9 && full >= 250; // 過街樓
  const pieces = [];
  let left = 0;
  const cut = (p, depth) => {
    const [area, worst, inside] = roadsInside(p);
    if (area < 0.5) {
      pieces.push({ ...b, p });
      left += Math.abs(ringArea(p));
      return;
    }
    if (depth >= 7) return;
    for (const q of halves(p, worst)) if (!scrap(q, 12)) cut(q, depth + 1);
    const q = over && inside > 3 ? overRoad(p, worst) : [];
    if (!scrap(q, 12)) {
      pieces.push(lift(q, b.h));
      trimmed.raised++;
    }
  };
  cut(b.p, 0);
  // 只碰到邊邊，切掉以後卻剩不到一半：不動（遊戲裡會把牆往外推）。衛星影像辨識的小房子位置不準：大半在馬路上的不要
  if (through < 0.5 && left < full * 0.5 && !b.extra) return [b];
  if (through > 3) trimmed.through++;
  else trimmed.count++;
  trimmed.area += full - left;
  return pieces;
};
for (const t of tiles.values()) if (t.buildings.length) t.buildings = t.buildings.flatMap((b) => clearDecks(b)).flatMap((b) => clearRoads(b));

// OSM 沒畫的房子：衛星影像辨識的輪廓和高度（3D-GloBFP，見 extra-buildings.mjs；沒有這個檔案就跳過）
if (existsSync(join(featDir, 'extra.ndjson'))) {
  const stats = { added: 0, split: 0, road: 0, sea: 0 };
  for await (const b of lines('extra.ndjson')) {
    const f = footprint(b.p, 0.5);
    if (!f) continue;
    if (heightAt(f.cx, f.cz) <= SEA + 0.5) {
      stats.sea++;
      continue;
    }
    const area = Math.abs(ringArea(f.p));
    const levels = Math.max(1, Math.round(b.h / 3.2));
    const pieces = splitByRoads(f.p, levels * 3.2 + 0.4);
    if (!pieces.length) stats.road++;
    else if (pieces.length > 1) stats.split++;
    const r = hash(b.id + 7e8);
    // 又大又矮的是工廠、倉庫；很高的一部分是辦公大樓；其他是住家
    const style = area > 1200 && levels <= 4 ? 'brick' : levels >= 14 && r < 0.35 ? 'office' : 'apartment';
    for (const p of pieces) {
      let cx = 0;
      let cz = 0;
      for (let k = 0; k < p.length; k += 2) {
        cx += (p[k] * 2) / p.length;
        cz += (p[k + 1] * 2) / p.length;
      }
      tileOf(tileIndex(cx), tileIndex(cz)).buildings.push(...clearDecks({ extra: true, style: STYLES.indexOf(style), h: levels * 3.2 + 0.4, mh: 0, levels, p, kind: style === 'brick' ? 'industrial' : 'yes', hash: b.id + 7e8 }).flatMap((q) => clearRoads(q)));
      stats.added++;
    }
  }
  log(`邊邊壓到車道、切掉一條的房子 ${trimmed.count} 棟；馬路從中間穿過去、切開的 ${trimmed.through} 棟（過街樓 ${trimmed.raised} 段）、離地的車站 ${trimmed.stations} 棟（一共切掉 ${Math.round(trimmed.area)} 平方公尺）`);
  log(`擋到高架橋的房子：壓低到橋下 ${blocking.low} 棟、切開 ${blocking.cut} 棟（其中整棟不要的 ${blocking.gone} 棟）`);
  log(`補上 OSM 沒畫的房子 ${stats.added} 棟（${stats.split} 棟沿著馬路切開；整棟壓在馬路上的 ${stats.road} 棟、海上的 ${stats.sea} 棟不要）`);
}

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
const LINE_WIDTH = { 'water:river': 18, 'water:stream': 2.4, 'water:canal': 6, 'water:drain': 1.8, 'water:ditch': 1.2, 'aero:runway': 50, 'aero:taxiway': 22 };
let lineCount = 0;
for await (const l of lifted.rails()) {
  const cls = LINE_CLASSES.indexOf(l.k);
  if (cls < 0 || l.t) continue; // 地下的不要
  const width = l.w >= 1 && l.w <= 120 ? l.w : (LINE_WIDTH[l.k] ?? 3.2);
  for (const { p, deck } of (l.k.startsWith('rail:') && decks.rail.get(l.id)) || [{ p: meters(l.p), deck: null }]) {
    for (const run of splitLine(deck ? p : simplify(p, 0.5), deck)) {
      if (run.p.length < 4) continue;
      tileOf(run.i, run.j).lines.push({ cls, bridge: deck ? 1 : 0, width, p: run.p, deck: deck ? run.e : null });
    }
  }
  lineCount++;
}
log(`線 ${lineCount} 條`);

// 每棟房子是做什麼的（走進去看到的室內、門口的招牌）
{
  const all = [];
  for (const t of tiles.values()) for (const b of t.buildings) all.push(b);
  await assignUses({ buildings: all, points: lines('points.ndjson'), areas: lines('areas.ndjson'), roof: STYLES.indexOf('roof'), hash, log });
}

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
  /**
   * 點：相對格子左上角的公寸。剛好在一半的（原始資料就是公寸，切一半會這樣）一律往上進位：
   * 兩條路接在一起的點算法不一樣時，才不會一個進位、一個捨去，差 0.1 公尺就接不起來
   */
  pts(p, ox, oz) {
    const n = p.length / 2;
    const dm = (v) => Math.floor(v * 10 + 0.5001);
    this.u32(n);
    for (let k = 0; k < n; k++) {
      this.i16(dm(p[k * 2]) - ox * 10);
      this.i16(dm(p[k * 2 + 1]) - oz * 10);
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
    let dry = false; // 有沒有陸地
    for (let gz = 0; gz < GRID; gz++) {
      for (let gx = 0; gx < GRID; gx++) {
        const h = land.h[((j - J0) * (GRID - 1) + gz) * land.cols + (i - I0) * (GRID - 1) + gx];
        heights[gz * GRID + gx] = h;
        if (h > SEA + 0.5) dry = true;
      }
    }
    const empty = !t || (!t.roads.some((r) => !r.ghost) && !t.buildings.length && !t.areas.length && !t.lines.length);
    if (!dry && empty) continue; // 整格都是海：不用檔案（遊戲用遠景地形＋海面）
    // 整格在信義區裡面：只有高架道路經過的才要（信義區自己的地圖沒有高架）
    if (ox + TILE <= core.maxX && ox >= core.minX && oz + TILE <= core.maxZ && oz >= core.minZ && !t?.roads.some((r) => !r.ghost)) continue;
    const w = new Writer();
    w.u32(0x33544347); // 'GCT3'（格式改了就要換：開著舊版的分頁才不會讀錯）
    w.u16(1);
    w.i16(i);
    w.i16(j);
    w.u16(GRID);
    for (let k = 0; k < GRID * GRID; k++) w.u16(encodeH(heights[k]));
    const roads = t?.roads ?? [];
    w.u32(roads.length);
    for (const r of roads) {
      w.u8(r.cls);
      // 單行 2 位元、橋、匝道、只登記不畫（ghost）各 1 位元，最上面 3 位元是車道總數（0：沒有寫）
      w.u8((r.oneway === 1 ? 1 : r.oneway === -1 ? 2 : 0) | (r.bridge ? 4 : 0) | (r.link ? 8 : 0) | (r.ghost ? 16 : 0) | ((r.lanes ?? 0) << 5));
      w.u16(r.width * 10);
      w.i8(r.layer);
      w.pts(r.p, ox, oz);
      if (r.bridge) for (const h of r.deck) w.u16(encodeH(h));
      if (r.bridge && r.layer > TUBE) for (const k of [0, 1]) w.u8(Math.round((r.flare?.[k] ?? 0) * 10)); // 橋面兩頭每邊多寬多少（公寸）
      if (r.layer === TUBE) w.u8(r.tube); // 隧道：洞口在哪一頭（1、2）、4 拱形的頂、其他 5 位元是裡面多高（2.8 公尺＋0.1 公尺 × n）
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
    // 每棟房子的用途（USE_NAMES 的編號 + 1，0 = 不能進去）、公家機關的名字。放在最後面：舊版的遊戲讀不到這裡，不會壞掉
    for (const b of buildings) w.u8(b.use);
    const named = buildings.map((b, n) => [n, Buffer.from(b.label, 'utf8')]).filter(([, text]) => text.length);
    w.u16(named.length);
    for (const [n, text] of named) {
      w.u16(n);
      w.u8(text.length);
      for (const c of text) w.u8(c);
    }
    const data = gzipSync(w.done(), { level: 9 });
    writeFileSync(join(outDir, 't', `${i}_${j}.bin`), data);
    totalBytes += data.length;
    list.push(i, j);
    if (dry) landTiles++;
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

// 街道用的點：每一格的紅綠燈、斑馬線、行道樹、公車站牌（街道的背景執行緒一次讀進來）
{
  const cells = new Map(); // "i,j" → [紅綠燈, 斑馬線, 樹, 公車站]（格子裡的座標，公寸）
  const add = (x, z, kind) => {
    const i = Math.floor(x / (TILE * 10));
    const j = Math.floor(z / (TILE * 10));
    if (!have.has(`${i},${j}`)) return;
    let cell = cells.get(`${i},${j}`);
    if (!cell) cells.set(`${i},${j}`, (cell = { i, j, lists: [[], [], [], []] }));
    cell.lists[kind].push(x - i * TILE * 10, z - j * TILE * 10);
  };
  const have = new Set();
  for (let k = 0; k < list.length; k += 2) have.add(`${list[k]},${list[k + 1]}`);
  for (const [key, flag] of streetPoint) {
    if (!(flag & 4)) continue;
    const [x, z] = placeOf(key);
    if (flag & 1) add(x, z, 0);
    if (flag & 2) add(x, z, 1);
  }
  for await (const p of lines('points.ndjson')) {
    if (inCore(p.x / 10, p.z / 10)) continue;
    if (p.k === 'tree') add(p.x, p.z, 2);
    else if (p.k === 'bus') add(p.x, p.z, 3);
  }
  const w = new Writer();
  w.u32(0x31504347); // 'GCP1'
  const order = [...cells.values()].sort((a, b) => a.j - b.j || a.i - b.i);
  w.u32(order.length);
  const total = [0, 0, 0, 0];
  for (const c of order) {
    w.i16(c.i);
    w.i16(c.j);
    c.lists.forEach((l, k) => {
      w.u16(l.length / 2);
      total[k] += l.length / 2;
    });
    for (const l of c.lists) for (const v of l) w.i16(v);
  }
  const data = gzipSync(w.done(), { level: 9 });
  writeFileSync(join(outDir, 'street.bin'), data);
  log(`街道用的點：紅綠燈 ${total[0]}、斑馬線 ${total[1]}、樹 ${total[2]}、公車站牌 ${total[3]}（${(data.length / 1e3).toFixed(0)} KB）`);
}

// 導航用的路網（整個北台灣，包含信義區；沒有畫的隧道不走）
{
  const { data } = await buildNav({
    roads: lifted.roads,
    skip: (r) => r.t && !tunnels.road.has(r.id),
    tunnelOf: (r) => Boolean(r.t || tunnels.road.get(r.id)?.some((q) => q.clear)),
    bridgeOf: (r) => Boolean(r.b || isElevated(r)),
    inside: (x, z) => x >= I0 * TILE && x < (I1 + 1) * TILE && z >= J0 * TILE && z < (J1 + 1) * TILE,
    log,
  });
  writeFileSync(join(outDir, 'nav.bin'), data);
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

// 信義區裡面離地不高的橋面（匝道）：信義區自己的路燈、樹、紅綠燈不要從橋面穿出來（見 LowDecks.js）
// 每段 [x0, z0, x1, z1, 半寬, 兩頭離地多高]
const lowDecks = [];
let flatRoads = 0;
for (const t of tiles.values()) {
  for (const r of t.roads) {
    if (r.ghost) continue;
    for (let k = 0; k + 3 < r.p.length; k += 2) {
      if (!inCore((r.p[k] + r.p[k + 2]) / 2, (r.p[k + 1] + r.p[k + 3]) / 2)) continue;
      if (!r.bridge) {
        // 信義區裡面、由北台灣畫的平面匝道：信義區的樹、路燈、人行道也要讓開
        lowDecks.push(...[r.p[k], r.p[k + 1], r.p[k + 2], r.p[k + 3], r.width / 2, 0.3, 0.3].map((v) => Math.round(v * 10) / 10));
        flatRoads++;
        continue;
      }
      if (r.layer === TUBE) continue;
      if (r.layer === CUT) {
        // 露天的引道：地面挖開了，樹、路燈、人行道也不能在上面
        lowDecks.push(...[r.p[k], r.p[k + 1], r.p[k + 2], r.p[k + 3], r.width / 2 + WALL_GAP + 0.4, 0.3, 0.3].map((v) => Math.round(v * 10) / 10));
        continue;
      }
      const h0 = r.deck[k / 2] - groundAt(r.p[k], r.p[k + 1]);
      const h1 = r.deck[k / 2 + 1] - groundAt(r.p[k + 2], r.p[k + 3]);
      if (Math.min(h0, h1) > 7.2) continue;
      lowDecks.push(...[r.p[k], r.p[k + 1], r.p[k + 2], r.p[k + 3], r.width / 2, h0, h1].map((v) => Math.round(v * 10) / 10));
    }
  }
}
log(`信義區裡面離地不高的橋面、平面匝道 ${lowDecks.length / 7} 段（平面的 ${flatRoads} 段）`);
writeFileSync(
  join(outDir, 'manifest.json'),
  JSON.stringify({
    version: 1,
    name: '北台灣',
    attribution: '地圖資料 © OpenStreetMap 貢獻者（ODbL）；部分房子：3D-GloBFP（Che et al. 2024，CC BY 4.0）；地形：AWS Terrain Tiles',
    origin: ORIGIN,
    metersPerDegree: { lat: M_LAT, lon: M_LON },
    tile: TILE,
    grid: GRID,
    heightOffset: H_OFFSET,
    sea: SEA,
    bounds,
    core,
    overview: { file: 'overview.bin', x0: bounds.minX, z0: bounds.minZ, cell: OV_CELL, cols: OV_COLS, rows: OV_ROWS },
    street: { file: 'street.bin' },
    nav: { file: 'nav.bin' },
    mapRoads: { file: 'roads.bin', x0: bounds.minX, z0: bounds.minZ, unit: 2 },
    roadClasses: ROAD_CLASSES,
    areaClasses: AREA_CLASSES,
    lineClasses: LINE_CLASSES,
    styles: STYLES,
    uses: USE_NAMES,
    lowDecks,
    coreCuts, // 信義區裡面，隧道的引道要挖開的地面（一塊一塊四邊形）
    coreTakes, // 信義區自己畫的路，變成引道的那幾段
    tunnelNames, // 隧道口的名牌
    coreRamps, // 信義區裡面的地下道，兩頭接到信義區的路的地方
    tiles: list,
  }),
);
log(`完成 → ${outDir}`);
