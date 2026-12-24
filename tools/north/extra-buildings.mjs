// [北台灣] 補上 OpenStreetMap 沒畫的房子（台北市以外的市區，OSM 的房子很少，街上看起來空空的）
//
//   node --max-old-space-size=4096 tools/north/extra-buildings.mjs [shapefile 資料夾] [features 資料夾]
//   預設：data/raw-north/globfp（2412.zip、2413.zip）  data/raw-north/features
//
// 資料：3D-GloBFP（Che et al. 2024，ESSD 16, 5357–5374；CC BY 4.0，https://doi.org/10.5281/zenodo.11319912）——
// 從衛星影像辨識的房子輪廓和估計的高度。下載：figshare 28906499 的 2412_…zip、2413_…zip（改名成 2412.zip、2413.zip）。
// OSM 已經有的房子用 OSM 的（有名字、高度比較準），重疊的不要。輸出 features/extra.ndjson，build-tiles.mjs 會讀。
import { createReadStream, createWriteStream, readFileSync, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { inflateRawSync } from 'node:zlib';
import { join, resolve } from 'node:path';

const srcDir = resolve(process.argv[2] ?? 'data/raw-north/globfp');
const featDir = resolve(process.argv[3] ?? 'data/raw-north/features');
const t0 = Date.now();
const log = (text) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${text}`);

// 座標和 build-tiles.mjs 一樣（公寸，x 往東、z 往南）
const REGION = { south: 24.3, west: 120.85, north: 25.32, east: 122.02 };
const ORIGIN = { lat: 25.0345, lon: 121.566 };
const phi = (ORIGIN.lat * Math.PI) / 180;
const M_LAT = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi) - 0.0023 * Math.cos(6 * phi);
const M_LON = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + 0.118 * Math.cos(5 * phi);

const MIN_AREA = 18; // 太小的（平方公尺）：水塔、棚子、辨識錯的
const CELL = 40; // 查重疊的格子（公尺）
const COVERED = 0.3; // 蓋到 OSM 的房子這麼多就不要
const COVERED_SELF = 0.5; // 和自己人重疊這麼多就不要

function unzip(file) {
  const b = readFileSync(file);
  let e = b.length - 22;
  while (b.readUInt32LE(e) !== 0x06054b50) e--;
  const out = {};
  let o = b.readUInt32LE(e + 16);
  for (let n = b.readUInt16LE(e + 10); n > 0; n--) {
    const method = b.readUInt16LE(o + 10);
    const size = b.readUInt32LE(o + 20);
    const name = b.toString('utf8', o + 46, o + 46 + b.readUInt16LE(o + 28));
    const at = b.readUInt32LE(o + 42);
    const from = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28);
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    if (ext === 'shp' || ext === 'dbf') out[ext] = method === 8 ? inflateRawSync(b.subarray(from, from + size)) : b.subarray(from, from + size);
    o += 46 + b.readUInt16LE(o + 28) + b.readUInt16LE(o + 30) + b.readUInt16LE(o + 32);
  }
  return out;
}

function area(p) {
  let a = 0;
  for (let k = 0, n = p.length; k < n; k += 2) {
    const j = (k + 2) % n;
    a += p[k] * p[j + 1] - p[j] * p[k + 1];
  }
  return a / 2;
}
function inside(p, x, z) {
  let hit = false;
  for (let k = 0, n = p.length, j = n - 2; k < n; j = k, k += 2) {
    if (p[k + 1] > z !== p[j + 1] > z && x < ((p[j] - p[k]) * (z - p[k + 1])) / (p[j + 1] - p[k + 1]) + p[k]) hit = !hit;
  }
  return hit;
}
function boxOf(p) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (let k = 0; k < p.length; k += 2) {
    b[0] = Math.min(b[0], p[k]);
    b[1] = Math.min(b[1], p[k + 1]);
    b[2] = Math.max(b[2], p[k]);
    b[3] = Math.max(b[3], p[k + 1]);
  }
  return b;
}

class Grid {
  constructor() {
    this.cells = new Map();
  }
  add(q) {
    const [x0, z0, x1, z1] = q.box;
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) {
      for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) {
        const key = i * 100003 + j;
        const list = this.cells.get(key);
        if (list) list.push(q);
        else this.cells.set(key, [q]);
      }
    }
  }
  at(x, z) {
    for (const q of this.cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)) ?? []) {
      if (x >= q.box[0] && x <= q.box[2] && z >= q.box[1] && z <= q.box[3] && inside(q.p, x, z)) return q;
    }
    return null;
  }
}

/** 房子裡面撒一些點（大約 6×6） */
function samples(p, box) {
  const out = [];
  for (const n of [6, 12]) {
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        const x = box[0] + ((a + 0.5) / n) * (box[2] - box[0]);
        const z = box[1] + ((b + 0.5) / n) * (box[3] - box[1]);
        if (inside(p, x, z)) out.push(x, z);
      }
    }
    if (out.length >= 16) break;
  }
  return out;
}

// 1) OSM 的房子
const osm = new Grid();
let osmCount = 0;
for await (const line of createInterface({ input: createReadStream(join(featDir, 'buildings.ndjson')), crlfDelay: Infinity })) {
  if (!line) continue;
  const b = JSON.parse(line);
  if (b.u) continue;
  const p = b.p.map((v) => v / 10);
  if (p.length < 6) continue;
  osm.add({ p, box: boxOf(p), h: b.h > 0 ? b.h : b.lv > 0 ? b.lv * 3.2 + 0.4 : 0 });
  osmCount++;
}
log(`OSM 的房子 ${osmCount} 棟`);

// 2) 補充的房子：先讀進來，大的先放
const found = [];
const stats = { read: 0, small: 0, osm: 0, self: 0 };
const pairs = []; // [估計高度, OSM 高度, 面積]：看估計得準不準
for (const file of readdirSync(srcDir).filter((f) => f.endsWith('.zip'))) {
  const { shp, dbf } = unzip(join(srcDir, file));
  const head = dbf.readUInt16LE(8);
  const row = dbf.readUInt16LE(10);
  let field = null;
  for (let p = 32, at = 1; dbf[p] !== 13; p += 32) {
    const name = dbf.toString('latin1', p, p + 11).replace(/\0.*/s, '');
    if (name === 'Height') field = [at, dbf[p + 16]];
    at += dbf[p + 16];
  }
  for (let at = 100, n = 0; at < shp.length; n++) {
    const c = at + 8;
    at = c + shp.readInt32BE(at + 4) * 2;
    if (shp.readInt32LE(c) === 0) continue;
    const lon = shp.readDoubleLE(c + 4);
    const lat = shp.readDoubleLE(c + 12);
    if (lon < REGION.west || lon > REGION.east || lat < REGION.south || lat > REGION.north) continue;
    const parts = shp.readInt32LE(c + 36);
    const points = shp.readInt32LE(c + 40);
    const h = parseFloat(dbf.toString('latin1', head + n * row + field[0], head + n * row + field[0] + field[1]));
    for (let q = 0; q < parts; q++) {
      const from = shp.readInt32LE(c + 44 + q * 4);
      const to = q + 1 < parts ? shp.readInt32LE(c + 48 + q * 4) : points;
      const p = [];
      for (let k = from; k < to - 1; k++) {
        const o = c + 44 + parts * 4 + k * 16;
        p.push((shp.readDoubleLE(o) - ORIGIN.lon) * M_LON, -(shp.readDoubleLE(o + 8) - ORIGIN.lat) * M_LAT);
      }
      if (p.length < 6) continue;
      const size = area(p); // 順時針（從北方在上的地圖看）的是外框、逆時針的是中間的洞
      if (size < 0) continue;
      stats.read++;
      if (size < MIN_AREA) {
        stats.small++;
        continue;
      }
      found.push({ p, box: boxOf(p), size, h: Number.isFinite(h) ? h : 0 });
    }
  }
  log(`${file}：${found.length} 棟`);
}
found.sort((a, b) => b.size - a.size);
const mine = new Grid();
const out = createWriteStream(join(featDir, 'extra.ndjson'));
let kept = 0;
for (const b of found) {
  const pts = samples(b.p, b.box);
  let covered = 0;
  let self = 0;
  let tall = 0;
  for (let k = 0; k < pts.length; k += 2) {
    const q = osm.at(pts[k], pts[k + 1]);
    if (q) {
      covered++;
      tall += q.h;
    } else if (mine.at(pts[k], pts[k + 1])) self++;
  }
  const n = pts.length / 2 || 1;
  if (covered / n > 0.7 && tall > 0) pairs.push([b.h, tall / covered, b.size]);
  if (covered / n >= COVERED) {
    stats.osm++;
    continue;
  }
  if (self / n >= COVERED_SELF) {
    stats.self++;
    continue;
  }
  mine.add(b);
  out.write(`${JSON.stringify({ id: ++kept, h: Math.round(b.h * 10) / 10, p: b.p.map((v) => Math.round(v * 10)) })}\n`);
}
await new Promise((done) => out.end(done));
log(`留下 ${kept} 棟（讀到 ${stats.read}；太小 ${stats.small}、OSM 已經有 ${stats.osm}、自己重疊 ${stats.self}）`);

// 估計的高度和 OSM 標的高度差多少（只是印出來看）
for (const [name, lo, hi] of [['小房子 <150㎡', 0, 150], ['150～600', 150, 600], ['600～2000', 600, 2000], ['>2000', 2000, Infinity]]) {
  const list = pairs.filter((q) => q[2] >= lo && q[2] < hi);
  const q = (k, t) => list.map((v) => v[k]).sort((a, b) => a - b)[Math.floor(t * (list.length - 1))]?.toFixed(1);
  console.log(`  ${name}：${list.length} 對；估計 ${[0.1, 0.5, 0.9].map((t) => q(0, t)).join('/')}、OSM ${[0.1, 0.5, 0.9].map((t) => q(1, t)).join('/')}`);
}
