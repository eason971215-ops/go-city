// [北台灣] 背景執行緒：下載、解開一格（1 公里）地圖，算好地形、道路、橋、建築的頂點和碰撞方塊，
// 畫好地表的貼圖（樹林、水、公園…）。主執行緒只要把結果放進場景，開車經過時不會卡。
// 資料格式見 tools/north/build-tiles.mjs。座標：格子左上角是 (0, 0)，x 往東、z 往南，公尺。
import { ShapeUtils, Vector2 } from 'three';
import { buildRoofData, roofBuffers } from '../roofIndex.js';

const BAND = 150; // 信義區外圍這麼寬的範圍，地形慢慢接到信義區的高度
let TEX = 512; // 地表貼圖每格 512 × 512 像素（約 2 公尺一個像素；手機 256）
let cfg = null;

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    cfg = msg;
    TEX = msg.texture ?? TEX;
    return;
  }
  if (msg.type === 'load') {
    loadTile(msg.i, msg.j)
      .then(({ result, transfer }) => self.postMessage(result, transfer))
      .catch((error) => self.postMessage({ type: 'error', i: msg.i, j: msg.j, error: String(error?.stack ?? error) }));
  }
};

// ---------------------------------------------------------------------------
// 讀檔
async function loadTile(i, j) {
  const response = await fetch(`${cfg.base}t/${i}_${j}.bin`);
  if (!response.ok) throw new Error(`讀不到 ${i}_${j}（${response.status}）`);
  let bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return buildTile(parse(bytes));
}

function parse(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  const u8 = () => dv.getUint8(o++);
  const i8 = () => dv.getInt8(o++);
  const u16 = () => {
    const v = dv.getUint16(o, true);
    o += 2;
    return v;
  };
  const i16 = () => {
    const v = dv.getInt16(o, true);
    o += 2;
    return v;
  };
  const u32 = () => {
    const v = dv.getUint32(o, true);
    o += 4;
    return v;
  };
  const pts = () => {
    const n = u32();
    const a = new Float32Array(n * 2);
    for (let k = 0; k < n * 2; k++) a[k] = i16() / 10;
    return a;
  };
  if (u32() !== 0x32544347) throw new Error('不是北台灣的地圖格子');
  u16();
  const i = i16();
  const j = i16();
  const grid = u16();
  const off = cfg.heightOffset;
  const heights = new Float32Array(grid * grid);
  for (let k = 0; k < grid * grid; k++) heights[k] = u16() / 10 - off;
  const roads = [];
  for (let n = u32(); n > 0; n--) {
    const cls = u8();
    const flags = u8();
    const width = u16() / 10;
    const layer = i8();
    const p = pts();
    let deck = null;
    if (flags & 4) {
      deck = new Float32Array(p.length / 2);
      for (let k = 0; k < deck.length; k++) deck[k] = u16() / 10 - off;
    }
    roads.push({ cls, oneway: flags & 3, bridge: (flags & 4) !== 0, link: (flags & 8) !== 0, ghost: (flags & 16) !== 0, width, layer, p, deck });
  }
  const buildings = [];
  for (let n = u32(); n > 0; n--) {
    const style = u8();
    const levels = u8();
    const h = u16() / 10;
    const mh = u16() / 10;
    buildings.push({ style, levels, h, mh, p: pts() });
  }
  const areas = [];
  for (let n = u32(); n > 0; n--) {
    const cls = u8();
    const rings = [];
    for (let r = u16(); r > 0; r--) {
      const hole = u8();
      rings.push({ hole, p: pts() });
    }
    areas.push({ cls, rings });
  }
  const lines = [];
  for (let n = u32(); n > 0; n--) {
    const cls = u8();
    const bridge = u8();
    const width = u16() / 10;
    const p = pts();
    let deck = null;
    if (bridge === 1) {
      // 高架鐵路：每點的橋面高度
      deck = new Float32Array(p.length / 2);
      for (let k = 0; k < deck.length; k++) deck[k] = u16() / 10 - off;
    }
    lines.push({ cls, bridge: bridge === 1, width, p, deck });
  }
  return { i, j, grid, heights, roads, buildings, areas, lines };
}

// ---------------------------------------------------------------------------
// 高度
const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 信義區原本的地形（和 Terrain.sampleHeight 一樣的算法） */
function xinyiHeight(x, z) {
  const t = cfg.xinyi;
  if (!t) return 0;
  const gx = (x + t.half) / t.cell;
  const gz = (z + t.half) / t.cell;
  if (gx < 0 || gz < 0 || gx >= t.segments || gz >= t.segments) return 0;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const row = t.segments + 1;
  const h = t.heights;
  const a = h[iz * row + ix];
  const b = h[(iz + 1) * row + ix];
  const c = h[(iz + 1) * row + ix + 1];
  const d = h[iz * row + ix + 1];
  if (fx + fz <= 1) return a + (d - a) * fx + (b - a) * fz;
  return c + (b - c) * (1 - fx) + (d - c) * (1 - fz);
}

function coreDistance(x, z) {
  const c = cfg.core;
  const dx = Math.max(c.minX - x, 0, x - c.maxX);
  const dz = Math.max(c.minZ - z, 0, z - c.maxZ);
  return Math.hypot(dx, dz);
}

/** 格子裡某一點的高度（和地形網格同樣的三角形切法：腳底、車輪、路面都貼著看到的地面） */
function makeSampler(heights, grid, cell) {
  const last = grid - 1;
  return (x, z) => {
    const gx = Math.min(last - 1e-6, Math.max(0, x / cell));
    const gz = Math.min(last - 1e-6, Math.max(0, z / cell));
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const a = heights[iz * grid + ix];
    const b = heights[(iz + 1) * grid + ix];
    const c = heights[(iz + 1) * grid + ix + 1];
    const d = heights[iz * grid + ix + 1];
    if (fx + fz <= 1) return a + (d - a) * fx + (b - a) * fz;
    return c + (b - c) * (1 - fx) + (d - c) * (1 - fz);
  };
}

// ---------------------------------------------------------------------------
// 幾何
class Geo {
  constructor(colors = true) {
    this.p = [];
    this.n = [];
    this.uv = [];
    this.c = colors ? [] : null;
    this.idx = [];
    this.count = 0;
  }

  vertex(x, y, z, nx, ny, nz, u, v, color) {
    this.p.push(x, y, z);
    this.n.push(nx, ny, nz);
    this.uv.push(u, v);
    if (this.c) this.c.push(color[0], color[1], color[2]);
    return this.count++;
  }

  /** 四個角 a-b-c-d 繞一圈；f 是希望正面朝向的方向（自動決定繞的方向） */
  quad(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, u0, v0, u1, v1, color, fx, fy, fz) {
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = dx - ax;
    const vy = dy - ay;
    const vz = dz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const flip = nx * fx + ny * fy + nz * fz < 0;
    const len = (Math.hypot(nx, ny, nz) || 1) * (flip ? -1 : 1);
    nx /= len;
    ny /= len;
    nz /= len;
    // 三角形 (a, b, d)、(b, c, d)：正面 = (b - a) × (d - a)；反過來就倒著繞
    const i0 = this.vertex(ax, ay, az, nx, ny, nz, u0, v0, color);
    const i1 = this.vertex(bx, by, bz, nx, ny, nz, u1, v0, color);
    const i2 = this.vertex(cx, cy, cz, nx, ny, nz, u1, v1, color);
    const i3 = this.vertex(dx, dy, dz, nx, ny, nz, u0, v1, color);
    if (flip) this.idx.push(i0, i3, i1, i1, i3, i2);
    else this.idx.push(i0, i1, i3, i1, i2, i3);
  }

  /** 和 GeometryBuilder.addQuad 一樣：從 o 沿 U、V 展開，正面 = U × V */
  quadUV(ox, oy, oz, ux, uy, uz, vx, vy, vz, u0, v0, u1, v1, color) {
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    const i = this.count;
    this.vertex(ox, oy, oz, nx, ny, nz, u0, v0, color);
    this.vertex(ox + ux, oy + uy, oz + uz, nx, ny, nz, u1, v0, color);
    this.vertex(ox + ux + vx, oy + uy + vy, oz + uz + vz, nx, ny, nz, u1, v1, color);
    this.vertex(ox + vx, oy + vy, oz + vz, nx, ny, nz, u0, v1, color);
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  box(cx, cz, hx, hz, angle, y0, y1, color) {
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const corner = (sx, sz) => [cx + ca * hx * sx - sa * hz * sz, cz + sa * hx * sx + ca * hz * sz];
    const c = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    for (let k = 0; k < 4; k++) {
      const [ax, az] = c[k];
      const [bx, bz] = c[(k + 1) % 4];
      // 從外面看逆時針：底 a → 底 b → 頂 b → 頂 a
      this.quadUV(bx, y0, bz, ax - bx, 0, az - bz, 0, y1 - y0, 0, 0, 0, 1, 1, color);
    }
    this.quadUV(c[0][0], y1, c[0][1], c[3][0] - c[0][0], 0, c[3][1] - c[0][1], c[1][0] - c[0][0], 0, c[1][1] - c[0][1], 0, 0, 1, 1, color);
  }

  get empty() {
    return this.count === 0;
  }

  /** 傳給主執行緒（可轉移的 typed array） */
  pack(transfer) {
    if (this.count === 0) return null;
    const out = {
      position: new Float32Array(this.p),
      normal: new Float32Array(this.n),
      uv: new Float32Array(this.uv),
      color: this.c ? new Float32Array(this.c) : null,
      index: this.count > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx),
    };
    for (const a of [out.position, out.normal, out.uv, out.color, out.index]) if (a) transfer.push(a.buffer);
    return out;
  }
}

const hex = (s) => [parseInt(s.slice(1, 3), 16) / 255, parseInt(s.slice(3, 5), 16) / 255, parseInt(s.slice(5, 7), 16) / 255];

// ---------------------------------------------------------------------------
// 地表顏色
const AREA_COLOR = {
  residential: '#8d8a84',
  commercial: '#928b85',
  industrial: '#8a8781',
  military: '#7f8572',
  airport: '#9a9c94',
  campus: '#8f8d83',
  cemetery: '#7f8f69',
  farm: '#93a25a',
  scrub: '#5b7040',
  forest: '#36552a',
  grass: '#7aa04f',
  park: '#699746',
  pitch: '#66a04a',
  parking: '#77767a',
  sand: '#d6c99b',
  rock: '#847b70',
  wetland: '#6b8a66',
  water: '#3e6e8b',
};
const AREA_ORDER = ['residential', 'commercial', 'industrial', 'military', 'airport', 'campus', 'cemetery', 'farm', 'scrub', 'forest', 'grass', 'park', 'pitch', 'parking', 'sand', 'rock', 'wetland', 'water'];
const LOWLAND = hex('#878e72');
const FOREST = hex('#3b5a2c');
const FOREST_LIGHT = hex('#4c6c35');
const ROCK = hex('#6f685e');
const SEABED = hex('#59685f');

function noise(x, z) {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

function paintGround(tile, heights, normals, ox, oz) {
  const { grid } = tile;
  const scale = TEX / cfg.tile;
  const canvas = new OffscreenCanvas(TEX, TEX);
  const ctx = canvas.getContext('2d');
  // 1) 底色：平地灰綠、山坡樹林、陡坡岩石（每個地形點一個顏色，放大時平滑內插）
  const small = new OffscreenCanvas(grid, grid);
  const sctx = small.getContext('2d');
  const img = sctx.createImageData(grid, grid);
  for (let k = 0; k < grid * grid; k++) {
    const h = heights[k];
    const slope = 1 - normals[k * 3 + 1];
    const gx = k % grid;
    const gz = (k - gx) / grid;
    const v = noise(ox + gx * 25, oz + gz * 25);
    let r;
    let g;
    let b;
    if (h < cfg.sea + 1) [r, g, b] = SEABED;
    else {
      // 山坡（看坡度）是樹林；平的地方是平地的顏色，就算在高的台地上（桃園、林口）。很高的山頂也算樹林
      const f = Math.max(smoothstep(250, 450, h), smoothstep(0.06, 0.2, slope));
      const fr = FOREST[0] + (FOREST_LIGHT[0] - FOREST[0]) * v;
      const fg = FOREST[1] + (FOREST_LIGHT[1] - FOREST[1]) * v;
      const fb = FOREST[2] + (FOREST_LIGHT[2] - FOREST[2]) * v;
      r = LOWLAND[0] + (fr - LOWLAND[0]) * f;
      g = LOWLAND[1] + (fg - LOWLAND[1]) * f;
      b = LOWLAND[2] + (fb - LOWLAND[2]) * f;
      const rock = smoothstep(0.45, 0.7, slope) * 0.7;
      r += (ROCK[0] - r) * rock;
      g += (ROCK[1] - g) * rock;
      b += (ROCK[2] - b) * rock;
    }
    img.data[k * 4] = r * 255;
    img.data[k * 4 + 1] = g * 255;
    img.data[k * 4 + 2] = b * 255;
    img.data[k * 4 + 3] = 255;
  }
  sctx.putImageData(img, 0, 0);
  const cellPx = (cfg.tile / (grid - 1)) * scale;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(small, -cellPx / 2, -cellPx / 2, grid * cellPx, grid * cellPx);

  // 2) 地表：住宅區、農田、樹林、公園、水…（後面的蓋前面的）
  const byClass = new Map();
  for (const a of tile.areas) {
    const name = cfg.areaClasses[a.cls];
    if (!byClass.has(name)) byClass.set(name, []);
    byClass.get(name).push(a);
  }
  for (const name of AREA_ORDER) {
    const list = byClass.get(name);
    if (!list) continue;
    ctx.fillStyle = AREA_COLOR[name];
    for (const a of list) {
      const path = new Path2D();
      for (const ring of a.rings) {
        const p = ring.p;
        path.moveTo(p[0] * scale, p[1] * scale);
        for (let k = 2; k < p.length; k += 2) path.lineTo(p[k] * scale, p[k + 1] * scale);
        path.closePath();
      }
      ctx.fill(path, 'evenodd');
    }
  }
  // 3) 建築的地基（3D 裡被房子蓋住；地圖上看得到房子的形狀）
  ctx.fillStyle = '#9ea4ab';
  ctx.strokeStyle = '#7e848b';
  ctx.lineWidth = 0.8;
  for (const b of tile.buildings) {
    if (b.mh > 3) continue; // 騎樓、天橋之類懸空的部分
    const p = b.p;
    ctx.beginPath();
    ctx.moveTo(p[0] * scale, p[1] * scale);
    for (let k = 2; k < p.length; k += 2) ctx.lineTo(p[k] * scale, p[k + 1] * scale);
    ctx.closePath();
    ctx.fill();
    if (scale >= 0.25) ctx.stroke();
  }
  // 4) 河道、水溝、跑道、鐵路
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const l of tile.lines) {
    const name = cfg.lineClasses[l.cls];
    if (name.startsWith('water:')) ctx.strokeStyle = AREA_COLOR.water;
    else if (name === 'aero:runway') ctx.strokeStyle = '#5c5e61';
    else if (name === 'aero:taxiway') ctx.strokeStyle = '#66686b';
    else if (!l.bridge) ctx.strokeStyle = '#6d665d';
    else continue;
    ctx.lineWidth = Math.max(1, (name.startsWith('rail:') ? 3.6 : l.width) * scale);
    ctx.beginPath();
    ctx.moveTo(l.p[0] * scale, l.p[1] * scale);
    for (let k = 2; k < l.p.length; k += 2) ctx.lineTo(l.p[k] * scale, l.p[k + 1] * scale);
    ctx.stroke();
  }
  return canvas.transferToImageBitmap();
}

// ---------------------------------------------------------------------------
// 道路
const ROAD_RANK = { motorway: 10, trunk: 9, primary: 8, secondary: 7, tertiary: 6, motorway_link: 8, trunk_link: 7, primary_link: 7, secondary_link: 6, tertiary_link: 5, busway: 6, unclassified: 4, residential: 3, living_street: 2, service: 1, pedestrian: 1, track: 0 };
const ROAD_COLOR = {
  pedestrian: hex('#c9c0b3'),
  track: hex('#a38f72'),
  service: hex('#e2e2e2'),
  default: [1, 1, 1],
};
const WHITE = hex('#f2f2ee');
const YELLOW = hex('#f0c43a');
const CONCRETE = hex('#a7a39b');
const CONCRETE_DARK = hex('#8d8a84');
const GRAVEL = hex('#7b7369');
const STEEL = hex('#4a4744');
const MARK_LIFT = 0.018;

/** 折線（扁平陣列）每段不超過 step 公尺；extra 跟著內插 */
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
  return { p: out, extra: ex };
}

/** 每個點的切線、左邊的法線（含轉角加長）、累積距離 */
function frames(p) {
  const n = p.length / 2;
  const nx = new Float32Array(n);
  const nz = new Float32Array(n);
  const miter = new Float32Array(n);
  const s = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    if (k > 0) s[k] = s[k - 1] + Math.hypot(p[k * 2] - p[k * 2 - 2], p[k * 2 + 1] - p[k * 2 - 1]);
    const a = Math.max(0, k - 1);
    const b = Math.min(n - 1, k + 1);
    let tx = p[b * 2] - p[a * 2];
    let tz = p[b * 2 + 1] - p[a * 2 + 1];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    // 左邊 = (tz, -tx)
    nx[k] = tz;
    nz[k] = -tx;
    miter[k] = 1;
    if (k > 0 && k < n - 1) {
      const ux = p[k * 2] - p[k * 2 - 2];
      const uz = p[k * 2 + 1] - p[k * 2 - 1];
      const ul = Math.hypot(ux, uz) || 1;
      const cos = (ux / ul) * tx + (uz / ul) * tz;
      miter[k] = Math.min(2.5, 1 / Math.max(0.4, cos));
    }
  }
  return { n, nx, nz, miter, s };
}

/**
 * 沿著折線的帶子：offset 是往左偏多少（負的往右），half 是半寬。
 * height(k, x, z) 回傳那一點的高度。segments（選用）收集每一段的範圍（給橋面碰撞用）。
 */
function strip(geo, p, f, offset, half, height, color, uvScale = 6, k0 = 0, k1 = f.n - 1) {
  let prevL = -1;
  let prevR = -1;
  for (let k = k0; k <= k1; k++) {
    const m = f.miter[k];
    const lx = p[k * 2] + f.nx[k] * (offset + half) * m;
    const lz = p[k * 2 + 1] + f.nz[k] * (offset + half) * m;
    const rx = p[k * 2] + f.nx[k] * (offset - half) * m;
    const rz = p[k * 2 + 1] + f.nz[k] * (offset - half) * m;
    const v = f.s[k] / uvScale;
    const L = geo.vertex(lx, height(k, lx, lz), lz, 0, 1, 0, 0, v, color);
    const R = geo.vertex(rx, height(k, rx, rz), rz, 0, 1, 0, (half * 2) / uvScale, v, color);
    if (prevL >= 0) geo.idx.push(prevL, prevR, L, prevR, R, L);
    prevL = L;
    prevR = R;
  }
}

/** 虛線：每 period 公尺畫 dash 公尺 */
function dashed(geo, p, f, offset, half, height, color, dash, period) {
  // 找出每一段虛線包含哪些點：在折線上切出 [s, s + dash] 的子折線（用內插補端點）
  const total = f.s[f.n - 1];
  for (let s0 = period * 0.3; s0 + dash <= total; s0 += period) {
    const s1 = s0 + dash;
    const sub = [];
    const subH = [];
    let k = 0;
    while (k < f.n - 1 && f.s[k + 1] < s0) k++;
    const at = (s) => {
      let q = k;
      while (q < f.n - 1 && f.s[q + 1] < s) q++;
      const t = f.s[q + 1] > f.s[q] ? (s - f.s[q]) / (f.s[q + 1] - f.s[q]) : 0;
      return [q, t];
    };
    const [q0, t0] = at(s0);
    const [q1, t1] = at(s1);
    const push = (q, t) => {
      const x = p[q * 2] + (p[q * 2 + 2] - p[q * 2]) * t;
      const z = p[q * 2 + 1] + (p[q * 2 + 3] - p[q * 2 + 1]) * t;
      sub.push(x, z);
      subH.push([q, t]);
    };
    push(q0, t0);
    for (let q = q0 + 1; q <= q1; q++) push(q, 0);
    push(q1, t1);
    if (sub.length < 4) continue;
    const sf = frames(sub);
    strip(geo, sub, sf, offset, half, (kk, x, z) => height(subH[kk], x, z), color);
  }
}

function buildRoads(tile, sample, out) {
  const roads = new Geo();
  const marks = new Geo();
  const bridges = new Geo();
  const decks = []; // 橋面：ax, az, bx, bz, ha, hb, half
  const colliders = []; // cx, cz, halfLength, halfWidth, angle, y0, y1
  const centerlines = []; // 給小地圖：[rank, x0, z0, x1, z1, …]
  const piers = []; // 橋墩先記下來，最後再看會不會擋到別的路
  const occupied = new SegmentGrid(20); // 地面的路、別的橋面：橋墩不能立在上面
  const bridgeJobs = []; // 橋的側面、欄杆、橋墩等全部的路都登記好再做（要知道旁邊有沒有接著別的橋面）
  const joints = new Map();
  let roadIndex = 0;
  for (const r of tile.roads) {
    roadIndex++;
    if (r.ghost) {
      // 信義區自己畫的地面道路：只登記位置（橋墩不要立在上面）
      for (let k = 0; k + 3 < r.p.length; k += 2) occupied.add(r.p[k], r.p[k + 1], r.p[k + 2], r.p[k + 3], r.width / 2 + 0.8, -Infinity, roadIndex);
      continue;
    }
    const name = cfg.roadClasses[r.cls];
    const rank = ROAD_RANK[name] ?? 2;
    const half = r.width / 2;
    const lift = 0.1 + rank * 0.012;
    const { p, extra: deck } = densify(r.p, r.bridge ? 6 : 7, r.deck);
    const f = frames(p);
    if (f.n < 2) continue;
    const color = ROAD_COLOR[name] ?? ROAD_COLOR.default;
    // 高度：橋面用算好的高度，地面的路貼著地形（左右兩邊各自取樣，斜坡上也貼地）
    const ground = (k, x, z) => (r.bridge ? deck[k] + 0.05 : sample(x, z) + lift);
    strip(roads, p, f, 0, half, ground, color);
    centerlines.push({ rank, p });
    for (let k = 0; k < f.n - 1; k++) {
      const top = r.bridge ? Math.min(deck[k], deck[k + 1]) : -Infinity;
      occupied.add(p[k * 2], p[k * 2 + 1], p[k * 2 + 2], p[k * 2 + 3], half + 0.8, top, roadIndex, r.bridge ? deck[k] : 0, r.bridge ? deck[k + 1] : 0, half);
    }

    // 標線：大馬路才畫
    if (rank >= 6 && r.width >= 6 && name !== 'busway') {
      const mh = (q, x, z) => {
        // q 是 [段, 比例] 或點的編號
        if (Array.isArray(q)) {
          const [k, t] = q;
          if (r.bridge) return deck[k] + (deck[Math.min(k + 1, deck.length - 1)] - deck[k]) * t + 0.05 + MARK_LIFT;
          return sample(x, z) + lift + MARK_LIFT;
        }
        return r.bridge ? deck[q] + 0.05 + MARK_LIFT : sample(x, z) + lift + MARK_LIFT;
      };
      const twoWay = r.oneway === 0;
      const lanes = Math.max(1, Math.round(r.width / 3.3));
      if (twoWay) {
        const perSide = Math.max(1, Math.floor(lanes / 2));
        if (rank >= 7) {
          strip(marks, p, f, 0.11, 0.06, mh, YELLOW, 6);
          strip(marks, p, f, -0.11, 0.06, mh, YELLOW, 6);
        } else dashed(marks, p, f, 0, 0.07, mh, YELLOW, 4, 10);
        const laneW = half / perSide;
        for (let l = 1; l < perSide; l++) {
          dashed(marks, p, f, laneW * l, 0.07, mh, WHITE, 4, 10);
          dashed(marks, p, f, -laneW * l, 0.07, mh, WHITE, 4, 10);
        }
      } else {
        const laneW = r.width / lanes;
        for (let l = 1; l < lanes; l++) dashed(marks, p, f, half - laneW * l, 0.07, mh, WHITE, 4, 10);
      }
      if (rank >= 9 || (rank >= 7 && r.width >= 10)) {
        strip(marks, p, f, half - 0.35, 0.08, mh, WHITE, 6);
        strip(marks, p, f, -half + 0.35, 0.08, mh, WHITE, 6);
      }
    }

    if (r.bridge) {
      bridgeJobs.push({ p, f, deck, half, roadIndex });
      // 橋的兩端（接到別的橋的地方）：記下來，等一下補接縫
      for (const e of [0, f.n - 1]) {
        const x = p[e * 2];
        const z = p[e * 2 + 1];
        if (deck[e] - sample(x, z) < 1) continue; // 降到地面的引道：不用補
        const key = Math.round(x * 5) * 1e6 + Math.round(z * 5);
        const j = joints.get(key);
        if (j) {
          j.half = Math.max(j.half, half);
          j.count++;
        } else joints.set(key, { x, z, h: deck[e], half, color, count: 1 });
      }
    }
  }
  // 橋和橋接起來的地方（匝道分出去、兩條高架併在一起）：兩條路的邊之間會有一塊三角形的缺口，補一塊圓的橋面
  for (const j of joints.values()) {
    const R = j.half + 0.4;
    decks.push(j.x, j.z, j.x, j.z, j.h + 0.05, j.h + 0.05, R);
    const N = 18;
    const c = roads.vertex(j.x, j.h - 0.03, j.z, 0, 1, 0, 0, 0, j.color);
    const ring = [];
    for (let q = 0; q < N; q++) {
      const a = (q / N) * Math.PI * 2;
      const x = j.x + Math.cos(a) * R;
      const z = j.z + Math.sin(a) * R;
      const h = occupied.deckHeight(x, z, j.h) ?? j.h;
      ring.push(roads.vertex(x, h - 0.03, z, 0, 1, 0, Math.cos(a) * 0.5, Math.sin(a) * 0.5, j.color));
    }
    for (let q = 0; q < N; q++) roads.idx.push(c, ring[(q + 1) % N], ring[q]);
  }
  for (const { p, f, deck, half, roadIndex } of bridgeJobs) {
    // 橋：側面、底面、欄杆、橋墩；碰撞：欄杆（車子不會掉下去）、橋墩
    const THICK = 1.3;
    const RAIL = 0.85;
    for (let k = 0; k < f.n - 1; k++) {
      const ax = p[k * 2];
      const az = p[k * 2 + 1];
      const bx = p[k * 2 + 2];
      const bz = p[k * 2 + 3];
      const ha = deck[k] + 0.05;
      const hb = deck[k + 1] + 0.05;
      decks.push(ax, az, bx, bz, ha, hb, half + 0.2);
      const la = [ax + f.nx[k] * half * f.miter[k], az + f.nz[k] * half * f.miter[k]];
      const lb = [bx + f.nx[k + 1] * half * f.miter[k + 1], bz + f.nz[k + 1] * half * f.miter[k + 1]];
      const ra = [ax - f.nx[k] * half * f.miter[k], az - f.nz[k] * half * f.miter[k]];
      const rb = [bx - f.nx[k + 1] * half * f.miter[k + 1], bz - f.nz[k + 1] * half * f.miter[k + 1]];
      const lift0 = ha - sample(ax, az);
      if (lift0 < 0.6 && hb - sample(bx, bz) < 0.6) continue; // 貼地的引道：不用側面
      // 底面（朝下）
      bridges.quad(la[0], ha - THICK, la[1], ra[0], ha - THICK, ra[1], rb[0], hb - THICK, rb[1], lb[0], hb - THICK, lb[1], 0, 0, 1, 1, CONCRETE_DARK, 0, -1, 0);
      // 左右兩邊的側面＋欄杆：每 2 公尺看一次外面是不是接著別的橋面（匝道分出去、兩條高架併在一起），
      // 接著的地方不做欄杆（車子可以開過去），其他地方連成一段一段
      railSide(bridges, colliders, occupied, roadIndex, la, lb, ha, hb, f.nx[k], f.nz[k], f.nx[k + 1], f.nz[k + 1], 1, THICK, RAIL);
      railSide(bridges, colliders, occupied, roadIndex, rb, ra, hb, ha, -f.nx[k + 1], -f.nz[k + 1], -f.nx[k], -f.nz[k], 1, THICK, RAIL);
    }
    // 橋墩：每 36 公尺一根（橋面離地 3 公尺以上）
    for (let s = 18; s < f.s[f.n - 1]; s += 36) {
      let k = 0;
      while (k < f.n - 2 && f.s[k + 1] < s) k++;
      const t = f.s[k + 1] > f.s[k] ? (s - f.s[k]) / (f.s[k + 1] - f.s[k]) : 0;
      const x = p[k * 2] + (p[k * 2 + 2] - p[k * 2]) * t;
      const z = p[k * 2 + 1] + (p[k * 2 + 3] - p[k * 2 + 1]) * t;
      const top = deck[k] + (deck[k + 1] - deck[k]) * t - THICK;
      const g = sample(x, z);
      if (top - g < 2.2) continue;
      const angle = Math.atan2(f.nx[k], -f.nz[k]);
      const hw = Math.min(1.1, half * 0.35);
      const hl = Math.min(half * 0.7, 3);
      piers.push({ x, z, hw, hl, angle, g, top, road: roadIndex });
    }
  }
  // 橋墩不要立在別的路上（地面的路、比較低的橋面）：真實的橋墩在分隔島或路邊，地圖上沒有這麼細，擋路的就不放
  for (const q of piers) {
    if (occupied.blocks(q.x, q.z, Math.max(q.hw, q.hl), q.top - 0.5, q.road)) continue;
    bridges.box(q.x, q.z, q.hw, q.hl, q.angle, q.g - 1, q.top, CONCRETE_DARK);
    colliders.push(q.x, q.z, q.hw, q.hl, q.angle, q.g - 1, q.top);
  }
  out.roads = roads;
  out.marks = marks;
  out.bridges = bridges;
  out.decks = decks;
  out.colliders.push(...colliders);
  out.occupied = occupied; // 高架鐵路的橋墩也要避開道路
  out.centerlines = centerlines;
}

/**
 * 橋的一邊：從 a 走到 b，外側的法向量 (nax, naz) → (nbx, nbz)（朝外）。
 * 每 2 公尺檢查外面是不是別條橋的橋面，連續沒接東西的部分做成側面＋欄杆＋碰撞
 */
function railSide(geo, colliders, occupied, road, a, b, ha, hb, nax, naz, nbx, nbz, _unused, THICK, RAIL) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(1, Math.ceil(len / 2));
  const open = [];
  for (let q = 0; q < n; q++) {
    const t = (q + 0.5) / n;
    const nx = nax + (nbx - nax) * t;
    const nz = naz + (nbz - naz) * t;
    const x = a[0] + (b[0] - a[0]) * t + nx * 0.6;
    const z = a[1] + (b[1] - a[1]) * t + nz * 0.6;
    open.push(occupied.deckCover(x, z, ha + (hb - ha) * t, road));
  }
  const inset = 0.25;
  let q = 0;
  while (q < n) {
    if (open[q]) {
      q++;
      continue;
    }
    let e = q;
    while (e < n && !open[e]) e++;
    // 這一段：t0 → t1
    const t0 = q / n;
    const t1 = e / n;
    const lerp = (u) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, ha + (hb - ha) * u, nax + (nbx - nax) * u, naz + (nbz - naz) * u];
    const [x0, z0, h0, nx0, nz0] = lerp(t0);
    const [x1, z1, h1, nx1, nz1] = lerp(t1);
    const ix0 = x0 - nx0 * inset;
    const iz0 = z0 - nz0 * inset;
    const ix1 = x1 - nx1 * inset;
    const iz1 = z1 - nz1 * inset;
    const ox = (nx0 + nx1) / 2;
    const oz = (nz0 + nz1) / 2;
    // 外側（朝外）、欄杆內側（朝內）、欄杆頂
    geo.quad(x0, h0 - THICK, z0, x1, h1 - THICK, z1, x1, h1 + RAIL, z1, x0, h0 + RAIL, z0, 0, 0, 1, 1, CONCRETE, ox, 0, oz);
    geo.quad(ix1, h1, iz1, ix0, h0, iz0, ix0, h0 + RAIL, iz0, ix1, h1 + RAIL, iz1, 0, 0, 1, 1, CONCRETE_DARK, -ox, 0, -oz);
    geo.quad(ix0, h0 + RAIL, iz0, ix1, h1 + RAIL, iz1, x1, h1 + RAIL, z1, x0, h0 + RAIL, z0, 0, 0, 1, 1, CONCRETE, 0, 1, 0);
    const segLen = Math.hypot(x1 - x0, z1 - z0);
    colliders.push((x0 + x1) / 2 - ox * 0.12, (z0 + z1) / 2 - oz * 0.12, segLen / 2 + 0.05, 0.14, Math.atan2(z1 - z0, x1 - x0), Math.min(h0, h1) - THICK, Math.max(h0, h1) + RAIL + 0.1);
    q = e;
  }
}

/** 線段的格子索引：某一點附近有沒有路（橋墩用） */
class SegmentGrid {
  constructor(cell) {
    this.cell = cell;
    this.map = new Map();
    this.segs = [];
  }

  add(ax, az, bx, bz, half, top, road, ha = 0, hb = 0, deckHalf = half) {
    const k = this.segs.length;
    this.segs.push(ax, az, bx, bz, half, top, road, ha, hb, deckHalf);
    const c = this.cell;
    for (let gx = Math.floor((Math.min(ax, bx) - half) / c); gx <= Math.floor((Math.max(ax, bx) + half) / c); gx++) {
      for (let gz = Math.floor((Math.min(az, bz) - half) / c); gz <= Math.floor((Math.max(az, bz) + half) / c); gz++) {
        const key = gx * 100000 + gz;
        let list = this.map.get(key);
        if (!list) this.map.set(key, (list = []));
        list.push(k);
      }
    }
  }

  /** (x, z) 的橋面高度（離 h 最近、差 1.5 公尺以內的那一條），沒有就是 null */
  deckHeight(x, z, h) {
    const list = this.map.get(Math.floor(x / this.cell) * 100000 + Math.floor(z / this.cell));
    if (!list) return null;
    const s = this.segs;
    let best = null;
    for (const k of list) {
      if (s[k + 5] === -Infinity) continue;
      const ax = s[k];
      const az = s[k + 1];
      const dx = s[k + 2] - ax;
      const dz = s[k + 3] - az;
      const len2 = dx * dx + dz * dz;
      const u = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
      if (Math.hypot(x - (ax + dx * u), z - (az + dz * u)) > s[k + 9]) continue;
      const y = s[k + 7] + (s[k + 8] - s[k + 7]) * u;
      if (Math.abs(y - h) < 1.5 && (best === null || Math.abs(y - h) < Math.abs(best - h))) best = y;
    }
    return best;
  }

  /** (x, z) 在不在別條橋的橋面上，而且高度差不多（h ± 1.2 公尺） */
  deckCover(x, z, h, road) {
    const list = this.map.get(Math.floor(x / this.cell) * 100000 + Math.floor(z / this.cell));
    if (!list) return false;
    const s = this.segs;
    for (const k of list) {
      if (s[k + 6] === road || s[k + 5] === -Infinity) continue;
      const ax = s[k];
      const az = s[k + 1];
      const dx = s[k + 2] - ax;
      const dz = s[k + 3] - az;
      const len2 = dx * dx + dz * dz;
      const u = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
      if (Math.hypot(x - (ax + dx * u), z - (az + dz * u)) > s[k + 9] - 0.2) continue;
      if (Math.abs(s[k + 7] + (s[k + 8] - s[k + 7]) * u - h) < 1.2) return true;
    }
    return false;
  }

  /** (x, z) 半徑 radius 內有沒有別的路（地面的路，或是低於 below 的橋面） */
  blocks(x, z, radius, below, road) {
    const list = this.map.get(Math.floor(x / this.cell) * 100000 + Math.floor(z / this.cell));
    if (!list) return false;
    const s = this.segs;
    for (const k of list) {
      if (s[k + 6] === road) continue;
      const top = s[k + 5];
      if (top !== -Infinity && top >= below) continue; // 比這座橋還高的橋：不影響
      const ax = s[k];
      const az = s[k + 1];
      const dx = s[k + 2] - ax;
      const dz = s[k + 3] - az;
      const len2 = dx * dx + dz * dz;
      const u = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
      const d = Math.hypot(x - (ax + dx * u), z - (az + dz * u));
      if (d < s[k + 4] + radius) return true;
    }
    return false;
  }
}

function buildRails(tile, sample, out) {
  const rails = new Geo();
  for (const l of tile.lines) {
    const name = cfg.lineClasses[l.cls];
    if (!name.startsWith('rail:')) continue;
    if (l.bridge) {
      buildViaduct(rails, out.bridges, out.colliders, out.occupied, l, name, sample);
      continue;
    }
    const { p } = densify(l.p, 7);
    const f = frames(p);
    if (f.n < 2) continue;
    strip(rails, p, f, 0, 1.7, (k, x, z) => sample(x, z) + 0.08, GRAVEL, 3);
    const gauge = name === 'rail:rail' || name === 'rail:subway' ? 0.72 : 0.54;
    strip(rails, p, f, gauge, 0.05, (k, x, z) => sample(x, z) + 0.2, STEEL, 3);
    strip(rails, p, f, -gauge, 0.05, (k, x, z) => sample(x, z) + 0.2, STEEL, 3);
  }
  out.rails = rails;
}

/**
 * 高架的鐵路、捷運、高鐵：箱型的橋面（兩邊矮牆）＋上面的軌道＋每 30 公尺一根橋墩（不立在路上）。
 * 碰撞只有橋墩（不能開上去；從旁邊撞會被橋墩擋住）
 */
function buildViaduct(rails, bridges, colliders, occupied, l, name, sample) {
  const { p, extra: deck } = densify(l.p, 6, l.deck);
  const f = frames(p);
  if (f.n < 2) return;
  const half = name === 'rail:rail' ? 3.2 : 2.8; // 一條軌道的高架寬度（雙軌常常畫成兩條線，會併在一起）
  const THICK = 1.8;
  const WALL = 1.0;
  const top = (k) => deck[k];
  // 上面：道碴、兩條鋼軌
  strip(rails, p, f, 0, half, (k) => top(k) + 0.02, CONCRETE_DARK, 4);
  strip(rails, p, f, 0, 1.5, (k) => top(k) + 0.06, GRAVEL, 3);
  const gauge = name === 'rail:rail' || name === 'rail:subway' ? 0.72 : 0.54;
  strip(rails, p, f, gauge, 0.05, (k) => top(k) + 0.2, STEEL, 3);
  strip(rails, p, f, -gauge, 0.05, (k) => top(k) + 0.2, STEEL, 3);
  for (let k = 0; k < f.n - 1; k++) {
    const ha = deck[k];
    const hb = deck[k + 1];
    if (ha - sample(p[k * 2], p[k * 2 + 1]) < 1 && hb - sample(p[k * 2 + 2], p[k * 2 + 3]) < 1) continue; // 貼地的部分
    const nxa = f.nx[k] * half * f.miter[k];
    const nza = f.nz[k] * half * f.miter[k];
    const nxb = f.nx[k + 1] * half * f.miter[k + 1];
    const nzb = f.nz[k + 1] * half * f.miter[k + 1];
    const ax = p[k * 2];
    const az = p[k * 2 + 1];
    const bx = p[k * 2 + 2];
    const bz = p[k * 2 + 3];
    const lx = f.nx[k];
    const lz = f.nz[k];
    // 左右側面（含矮牆）、底面
    bridges.quad(ax + nxa, ha - THICK, az + nza, bx + nxb, hb - THICK, bz + nzb, bx + nxb, hb + WALL, bz + nzb, ax + nxa, ha + WALL, az + nza, 0, 0, 1, 1, CONCRETE, lx, 0, lz);
    bridges.quad(bx - nxb, hb - THICK, bz - nzb, ax - nxa, ha - THICK, az - nza, ax - nxa, ha + WALL, az - nza, bx - nxb, hb + WALL, bz - nzb, 0, 0, 1, 1, CONCRETE, -lx, 0, -lz);
    bridges.quad(ax + nxa, ha - THICK, az + nza, ax - nxa, ha - THICK, az - nza, bx - nxb, hb - THICK, bz - nzb, bx + nxb, hb - THICK, bz + nzb, 0, 0, 1, 1, CONCRETE_DARK, 0, -1, 0);
    // 矮牆內側、頂
    const ia = 0.25 / half;
    bridges.quad(bx + nxb * (1 - ia), hb, bz + nzb * (1 - ia), ax + nxa * (1 - ia), ha, az + nza * (1 - ia), ax + nxa * (1 - ia), ha + WALL, az + nza * (1 - ia), bx + nxb * (1 - ia), hb + WALL, bz + nzb * (1 - ia), 0, 0, 1, 1, CONCRETE_DARK, -lx, 0, -lz);
    bridges.quad(ax - nxa * (1 - ia), ha, az - nza * (1 - ia), bx - nxb * (1 - ia), hb, bz - nzb * (1 - ia), bx - nxb * (1 - ia), hb + WALL, bz - nzb * (1 - ia), ax - nxa * (1 - ia), ha + WALL, az - nza * (1 - ia), 0, 0, 1, 1, CONCRETE_DARK, lx, 0, lz);
    bridges.quad(ax + nxa * (1 - ia), ha + WALL, az + nza * (1 - ia), bx + nxb * (1 - ia), hb + WALL, bz + nzb * (1 - ia), bx + nxb, hb + WALL, bz + nzb, ax + nxa, ha + WALL, az + nza, 0, 0, 1, 1, CONCRETE, 0, 1, 0);
    bridges.quad(ax - nxa, ha + WALL, az - nza, bx - nxb, hb + WALL, bz - nzb, bx - nxb * (1 - ia), hb + WALL, bz - nzb * (1 - ia), ax - nxa * (1 - ia), ha + WALL, az - nza * (1 - ia), 0, 0, 1, 1, CONCRETE, 0, 1, 0);
  }
  // 橋墩：每 30 公尺一根，橋面離地 4 公尺以上、底下不是路
  for (let s = 15; s < f.s[f.n - 1]; s += 30) {
    let k = 0;
    while (k < f.n - 2 && f.s[k + 1] < s) k++;
    const t = f.s[k + 1] > f.s[k] ? (s - f.s[k]) / (f.s[k + 1] - f.s[k]) : 0;
    const x = p[k * 2] + (p[k * 2 + 2] - p[k * 2]) * t;
    const z = p[k * 2 + 1] + (p[k * 2 + 3] - p[k * 2 + 1]) * t;
    const h = deck[k] + (deck[k + 1] - deck[k]) * t - THICK;
    const g = sample(x, z);
    if (h - g < 4) continue;
    if (occupied?.blocks(x, z, 1.2, h - 0.5, -1)) continue;
    const angle = Math.atan2(f.nx[k], -f.nz[k]);
    bridges.box(x, z, 0.9, 1.2, angle, g - 1, h, CONCRETE_DARK);
    colliders.push(x, z, 0.9, 1.2, angle, g - 1, h);
  }
}

// ---------------------------------------------------------------------------
// 建築（和信義區 OsmBuildings.js 一樣的外牆貼圖做法）
const TINTS = {
  apartment: ['#ffffff', '#f2efe8', '#e9e2d6', '#f3d9cf', '#e6d2bd', '#d8e0d2', '#d9e0e8', '#efe3c8', '#d8d4cf', '#e8c9bb'],
  office: ['#ffffff', '#efece4', '#e6e6e6', '#f1e2d0', '#d9dde2'],
  glass: ['#dceef8', '#d3ece8', '#e2e2e2', '#cfd8ef', '#e9e1d2'],
  brick: ['#ffffff', '#e3c7b8', '#f1dcc4', '#cfc0b6'],
};
const TINT_RGB = Object.fromEntries(Object.entries(TINTS).map(([k, list]) => [k, list.map(hex)]));
const SINK = 0.6;
const WALL = 0.6;

function rand01(a, b) {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function buildBuildings(tile, sample, ox, oz, out) {
  const { columns, rows, bayWidth } = cfg.facade;
  const metersU = columns * bayWidth;
  const walls = {};
  const roofs = new Geo();
  const colliders = out.colliders;
  const roofList = []; // [屋頂] 可以站上去的屋頂
  let count = 0;
  for (const b of tile.buildings) {
    const style = cfg.styles[b.style];
    const ring = b.p;
    const n = ring.length / 2;
    if (n < 3) continue;
    let ground = 0;
    let lowest = Infinity;
    for (let k = 0; k < n; k++) {
      const h = sample(ring[k * 2], ring[k * 2 + 1]);
      ground += h / n;
      lowest = Math.min(lowest, h);
    }
    const r = rand01(ox + ring[0], oz + ring[1]);
    const y1 = ground + b.h;
    if (style === 'roof') {
      // 雨遮、車棚：只有屋頂
      addRoof(roofs, ring, y1, [0.62, 0.62, 0.6]);
      addRoof(roofs, ring, y1 - 0.25, [0.5, 0.5, 0.5], true);
      roofList.push({ rings: [ring], base: y1 - 0.25, top: y1 });
      continue;
    }
    const y0 = b.mh > 0 ? ground + b.mh : lowest - SINK;
    if (y1 - y0 < 0.5) continue;
    const tints = TINT_RGB[style] ?? TINT_RGB.apartment;
    const tint = tints[Math.floor(r * tints.length) % tints.length];
    const shade = 0.92 + rand01(r, 3) * 0.11;
    const color = [Math.min(1, tint[0] * shade), Math.min(1, tint[1] * shade), Math.min(1, tint[2] * shade)];
    const levels = Math.max(1, b.levels || Math.round((b.h - b.mh) / 3.2));
    const floor = Math.min(4.6, Math.max(2.6, (b.h - b.mh) / levels));
    const metersV = floor * rows;
    const geo = (walls[style] ??= new Geo());
    let u = Math.floor(rand01(r, 7) * columns) / columns;
    const v0 = (y0 - ground) / metersV;
    const v1 = (y1 - ground) / metersV;
    for (let k = 0; k < n; k++) {
      const q = (k + 1) % n;
      // 和 OsmBuildings.addWalls 一樣：交換後從 b 往 a 展開，法線朝外
      const bx = ring[k * 2];
      const bz = ring[k * 2 + 1];
      const ax = ring[q * 2];
      const az = ring[q * 2 + 1];
      const length = Math.hypot(bx - ax, bz - az);
      if (length < 0.05) continue;
      const bays = Math.max(1, Math.round(length / bayWidth));
      const span = (bays * bayWidth) / metersU;
      geo.quadUV(bx, y0, bz, ax - bx, 0, az - bz, 0, y1 - y0, 0, u, v0, u + span, v1, color);
      u += span;
      // 碰撞：每一面牆一個斜的方塊（往建築內側加厚）
      if (b.mh < 3 && length >= 0.2) {
        const dx = ax - bx;
        const dz = az - bz;
        // 原本的方向是 b → a（ring 的 k → q）：內側 = (dz, -dx)（對 k → q 而言）
        const ex = ring[q * 2] - ring[k * 2];
        const ez = ring[q * 2 + 1] - ring[k * 2 + 1];
        const ix = ((ez / length) * WALL) / 2;
        const iz = ((-ex / length) * WALL) / 2;
        colliders.push((ax + bx) / 2 + ix, (az + bz) / 2 + iz, length / 2 + 0.05, WALL / 2, Math.atan2(dz, dx), lowest - SINK, y1);
      }
    }
    const roofShade = 0.62 + rand01(r, 11) * 0.24;
    addRoof(roofs, ring, y1, [roofShade, roofShade * 0.98, roofShade * 0.95]);
    roofList.push({ rings: [ring], base: y0, top: y1 });
    if (b.mh > 2) addRoof(roofs, ring, y0, [0.5, 0.5, 0.5], true);
    count++;
  }
  out.walls = walls;
  out.roofs = roofs;
  out.roofData = buildRoofData(roofList);
  out.buildingCount = count;
}

function addRoof(geo, ring, y, color, down = false) {
  const contour = [];
  for (let k = 0; k < ring.length; k += 2) contour.push(new Vector2(ring[k], ring[k + 1]));
  let faces;
  try {
    faces = ShapeUtils.triangulateShape(contour, []);
  } catch {
    return;
  }
  for (const [a, b, c] of faces) {
    const pa = contour[a];
    let pb = contour[b];
    let pc = contour[c];
    const up = (pb.y - pa.y) * (pc.x - pa.x) - (pb.x - pa.x) * (pc.y - pa.y) > 0;
    if (up === down) [pb, pc] = [pc, pb];
    const ny = down ? -1 : 1;
    const i = geo.vertex(pa.x, y, pa.y, 0, ny, 0, pa.x / 8, -pa.y / 8, color);
    geo.vertex(pb.x, y, pb.y, 0, ny, 0, pb.x / 8, -pb.y / 8, color);
    geo.vertex(pc.x, y, pc.y, 0, ny, 0, pc.x / 8, -pc.y / 8, color);
    geo.idx.push(i, i + 1, i + 2);
  }
}

// ---------------------------------------------------------------------------
// 一整格
function buildTile(tile) {
  const { i, j, grid } = tile;
  const size = cfg.tile;
  const cell = size / (grid - 1);
  const ox = i * size;
  const oz = j * size;
  const heights = tile.heights;
  // 靠近信義區：慢慢接到信義區原本的地形
  const c = cfg.core;
  const gapX = Math.max(c.minX - (ox + size), 0, ox - c.maxX);
  const gapZ = Math.max(c.minZ - (oz + size), 0, oz - c.maxZ);
  if (Math.hypot(gapX, gapZ) < BAND) {
    for (let gz = 0; gz < grid; gz++) {
      for (let gx = 0; gx < grid; gx++) {
        const x = ox + gx * cell;
        const z = oz + gz * cell;
        const d = coreDistance(x, z);
        if (d >= BAND) continue;
        const t = smoothstep(0, BAND, d);
        const k = gz * grid + gx;
        const xh = xinyiHeight(x, z);
        heights[k] = xh + (heights[k] - xh) * t;
      }
    }
  }
  const sample = makeSampler(heights, grid, cell);

  // 地形網格（整格都在信義區裡面的小格不畫）
  const count = grid * grid;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const k = gz * grid + gx;
      position[k * 3] = gx * cell;
      position[k * 3 + 1] = heights[k];
      position[k * 3 + 2] = gz * cell;
      const hl = heights[gz * grid + Math.max(0, gx - 1)];
      const hr = heights[gz * grid + Math.min(grid - 1, gx + 1)];
      const hu = heights[Math.max(0, gz - 1) * grid + gx];
      const hd = heights[Math.min(grid - 1, gz + 1) * grid + gx];
      const sx = (hr - hl) / ((Math.min(grid - 1, gx + 1) - Math.max(0, gx - 1)) * cell);
      const sz = (hd - hu) / ((Math.min(grid - 1, gz + 1) - Math.max(0, gz - 1)) * cell);
      const len = Math.hypot(sx, 1, sz);
      normal[k * 3] = -sx / len;
      normal[k * 3 + 1] = 1 / len;
      normal[k * 3 + 2] = -sz / len;
      uv[k * 2] = gx / (grid - 1);
      uv[k * 2 + 1] = gz / (grid - 1);
    }
  }
  const index = [];
  const inside = (x, z) => x >= c.minX && x <= c.maxX && z >= c.minZ && z <= c.maxZ;
  for (let gz = 0; gz < grid - 1; gz++) {
    for (let gx = 0; gx < grid - 1; gx++) {
      const x0 = ox + gx * cell;
      const z0 = oz + gz * cell;
      if (inside(x0, z0) && inside(x0 + cell, z0 + cell)) continue;
      const a = gz * grid + gx;
      const b = (gz + 1) * grid + gx;
      const cc = (gz + 1) * grid + gx + 1;
      const d = gz * grid + gx + 1;
      index.push(a, b, d, b, cc, d);
    }
  }
  // 每一步花多久（除錯用，跟著結果傳回去）
  const ms = {};
  let t = performance.now();
  const lap = (name) => {
    const now = performance.now();
    ms[name] = Math.round(now - t);
    t = now;
  };
  const ground = paintGround(tile, heights, normal, ox, oz);
  lap('ground');
  const out = { colliders: [] };
  buildRoads(tile, sample, out);
  lap('roads');
  buildRails(tile, sample, out);
  buildBuildings(tile, sample, ox, oz, out);
  lap('buildings');
  out.ms = ms;

  const transfer = [ground];
  const terrain = { position, normal, uv, index: new Uint16Array(index) };
  transfer.push(position.buffer, normal.buffer, uv.buffer, terrain.index.buffer);
  const walls = {};
  for (const [style, geo] of Object.entries(out.walls)) walls[style] = geo.pack(transfer);
  const heightsOut = new Float32Array(heights);
  transfer.push(heightsOut.buffer);
  const colliders = new Float32Array(out.colliders);
  const decks = new Float32Array(out.decks);
  transfer.push(colliders.buffer, decks.buffer, ...roofBuffers(out.roofData));
  // 小地圖用的道路中心線（每 20 公尺一點就夠）
  const lineData = [];
  for (const { rank, p } of out.centerlines) {
    lineData.push(rank, p.length / 2, ...p);
  }
  const lines = new Float32Array(lineData);
  transfer.push(lines.buffer);
  return {
    result: {
      type: 'tile',
      i,
      j,
      grid,
      heights: heightsOut,
      terrain,
      ground,
      roads: out.roads.pack(transfer),
      marks: out.marks.pack(transfer),
      bridges: out.bridges.pack(transfer),
      rails: out.rails.pack(transfer),
      walls,
      roofs: out.roofs.pack(transfer),
      colliders,
      roofData: out.roofData,
      decks,
      lines,
      stats: { buildings: out.buildingCount, roads: tile.roads.length, ms: out.ms },
    },
    transfer,
  };
}
