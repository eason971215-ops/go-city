// [北台灣隧道] 隧道、地下道的形狀：格子檔裡只有路中線和路面的高度，牆、洞口、地面要挖開哪裡都從這裡算。
// 背景執行緒（畫隧道、挖地面）、主執行緒（車子站在哪裡、挖信義區的地面）、tools/north（產生地圖檔）都用這一份。
//
//   露天的引道（CUT）：地面挖開，兩邊是擋土牆，牆頂比地面高一點
//   有蓋子的隧道（TUBE）：地面不動，下面是一條管子

/** 格子檔的 layer（一般的路是 -5～5） */
export const CUT = -9;
export const TUBE = -8;
export const WALL_GAP = 0.6; // 地面挖開的範圍：車道邊再往外多遠（＝牆的外側）
export const WALL = 0.35; // 牆多厚
export const INNER = WALL_GAP - WALL; // 牆的內側離車道邊多遠

export const isSunken = (r) => r.layer <= TUBE;

/**
 * 折線每個點往左、往右偏 half 公尺的兩條邊線（轉角接好）：[左 x, 左 z, 右 x, 右 z, …]
 * t0、t1：頭尾的方向（接著下一條隧道的時候，見 joinEnds）；算法和 workerGeo.js 的 frames 一樣
 */
export function sideLines(p, half, t0 = null, t1 = null) {
  const n = p.length / 2;
  const out = new Float64Array(n * 4);
  for (let k = 0; k < n; k++) {
    const a = Math.max(0, k - 1);
    const b = Math.min(n - 1, k + 1);
    const end = k === 0 ? t0 : k === n - 1 ? t1 : null;
    let tx = end ? end[0] : p[b * 2] - p[a * 2];
    let tz = end ? end[1] : p[b * 2 + 1] - p[a * 2 + 1];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    let miter = 1;
    if ((k > 0 && k < n - 1) || end) {
      const q = Math.max(1, k);
      const ux = p[q * 2] - p[q * 2 - 2];
      const uz = p[q * 2 + 1] - p[q * 2 - 1];
      miter = Math.min(2.5, 1 / Math.max(0.4, (ux * tx + uz * tz) / (Math.hypot(ux, uz) || 1)));
    }
    const w = half * miter;
    // 左邊 = (tz, -tx)
    out[k * 4] = p[k * 2] + tz * w;
    out[k * 4 + 1] = p[k * 2 + 1] - tx * w;
    out[k * 4 + 2] = p[k * 2] - tz * w;
    out[k * 4 + 3] = p[k * 2 + 1] + tx * w;
  }
  return out;
}

const spot = (x, z) => Math.round(x * 10) * 65536 + Math.round(z * 10);

/**
 * 一條接一條的隧道、引道（一條路切成露天的、有蓋子的好幾段，或跨到隔壁那一格）：接頭的地方方向取平均，
 * 牆和地面的洞才會接得剛剛好。記在 r.t0（頭）、r.t1（尾），都是照 r.p 的方向；岔路不管（只記 r.link0、r.link1：後面還有隧道）。
 */
export function joinEnds(roads) {
  const ends = new Map();
  for (const r of roads) {
    const p = r.p;
    const n = p.length;
    if (n < 4) continue;
    for (const atStart of [true, false]) {
      const [x, z, qx, qz] = atStart ? [p[0], p[1], p[2], p[3]] : [p[n - 2], p[n - 1], p[n - 4], p[n - 3]];
      const len = Math.hypot(qx - x, qz - z) || 1;
      const key = spot(x, z);
      const end = { r, atStart, x: (qx - x) / len, z: (qz - z) / len }; // 從接頭往這條路裡面的方向
      const list = ends.get(key);
      if (list) list.push(end);
      else ends.set(key, [end]);
    }
  }
  for (const list of ends.values()) {
    for (const e of list) if (list.some((o) => o.r !== e.r && o.x * e.x + o.z * e.z < 0.999)) e.r[e.atStart ? 'link0' : 'link1'] = true; // 後面還有隧道
    // 隔壁那一格伸過來的（ghost）可能和自己的重複：方向一樣的只算一次
    const arms = list.filter((e, k) => !list.some((o, q) => q < k && o.x * e.x + o.z * e.z > 0.999));
    if (arms.length !== 2) continue;
    const [a, b] = arms;
    if (a.x * b.x + a.z * b.z > -0.8) continue; // 不是直直接下去
    const tx = b.x - a.x; // 從 a 那條過來、往 b 那條走
    const tz = b.z - a.z;
    const len = Math.hypot(tx, tz) || 1;
    for (const e of list) {
      const s = (e.x * tx + e.z * tz > 0 ? 1 : -1) * (e.atStart ? 1 : -1);
      e.r[e.atStart ? 't0' : 't1'] = [(tx / len) * s, (tz / len) * s];
    }
  }
}

/** 有蓋子的隧道，這個斷面的地面最低比天花板的頂高多少（負的：頂露在外面，例如斜斜的山坡） */
export const ROOF = 0.35; // 天花板多厚
function coverAt(x, z, nx, nz, half, roof, sample) {
  let least = Infinity;
  for (const t of [-1, -0.5, 0, 0.5, 1]) least = Math.min(least, sample(x + nx * half * t, z + nz * half * t) - roof);
  return least;
}

/** 隧道的第幾段（p 的第 k～k+1 點）頂露在外面：地面也要挖開，頂蓋做成看得到的水泥（明隧道） */
export function exposedSegments(r, sample) {
  const n = r.p.length / 2;
  const out = new Uint8Array(Math.max(0, n - 1));
  const half = r.width / 2 + WALL_GAP;
  for (let k = 0; k < n - 1; k++) {
    const ax = r.p[k * 2];
    const az = r.p[k * 2 + 1];
    const dx = r.p[k * 2 + 2] - ax;
    const dz = r.p[k * 2 + 3] - az;
    const len = Math.hypot(dx, dz) || 1;
    const steps = Math.max(1, Math.ceil(len / 6));
    for (let q = 0; q <= steps && !out[k]; q++) {
      const t = q / steps;
      const roof = r.deck[k] + (r.deck[k + 1] - r.deck[k]) * t + r.clear + ROOF;
      if (coverAt(ax + dx * t, az + dz * t, dz / len, -dx / len, half, roof, sample) < -0.22) out[k] = 1;
    }
  }
  return out;
}

/**
 * 這一格裡（和隔壁伸過來的 ghost）的隧道：接頭接好、算出頂露在外面的幾段（r.exposed）、地面要挖開的洞。
 * sample(x, z)：地面高度。回傳 { list, holes }
 */
export function prepareTunnels(roads, sample) {
  const list = roads.filter((r) => isSunken(r) && r.deck && r.p.length >= 4);
  const holes = new Holes();
  if (!list.length) return { list, holes };
  joinEnds(list);
  for (const r of list) {
    settleEnds(r, sample);
    const half = r.width / 2 + WALL_GAP;
    if (r.layer === CUT) {
      holes.addStrip(r.p, half, r.t0, r.t1);
      continue;
    }
    r.exposed = exposedSegments(r, sample);
    if (!r.exposed.includes(1)) continue;
    const s = sideLines(r.p, half, r.t0, r.t1);
    r.exposed.forEach((on, k) => {
      const q = k * 4;
      if (on) holes.addQuad([s[q], s[q + 1], s[q + 2], s[q + 3], s[q + 6], s[q + 7], s[q + 4], s[q + 5]]);
    });
  }
  return { list, holes };
}

const SETTLE = 14; // 引道接到地面的那一頭，這麼長的一段慢慢貼到看得到的地面上

/** 引道接到地面的路的那一頭：高度貼著地面（地圖檔的高度和遊戲裡的地形差一點點），開過去才不會有一階 */
function settleEnds(r, sample) {
  if (r.layer !== CUT || r.ghost) return;
  const { p, deck } = r;
  const n = deck.length;
  for (const [k0, step, linked] of [[0, 1, r.link0], [n - 1, -1, r.link1]]) {
    if (linked) continue;
    const lift = deck[k0] - sample(p[k0 * 2], p[k0 * 2 + 1]);
    if (Math.abs(lift) > 0.6) continue; // 接在橋上的
    let s = 0;
    for (let k = k0; k >= 0 && k < n; k += step) {
      if (k !== k0) s += Math.hypot(p[k * 2] - p[(k - step) * 2], p[k * 2 + 1] - p[(k - step) * 2 + 1]);
      if (s >= SETTLE) break;
      deck[k] -= lift * (1 - s / SETTLE);
    }
  }
}

const CELL = 32;

/** 地面要挖開的範圍：一塊一塊凸四邊形（露天的引道，每一段一塊） */
export class Holes {
  constructor() {
    this.quads = []; // Float64Array(8)：四個角，逆時針（x 往右、z 往下看是順時針）
    this.boxes = []; // [x0, z0, x1, z1]
    this.cells = new Map();
  }

  get empty() {
    return this.quads.length === 0;
  }

  /** p：路中線；half：挖開的範圍的一半（車道半寬 + WALL_GAP） */
  addStrip(p, half, t0 = null, t1 = null) {
    const s = sideLines(p, half, t0, t1);
    for (let k = 0; k + 7 < s.length; k += 4) this.addQuad([s[k], s[k + 1], s[k + 2], s[k + 3], s[k + 6], s[k + 7], s[k + 4], s[k + 5]]);
  }

  addQuad(q) {
    // 統一方向；凹的（很急的彎）拆成兩個三角形
    let area = 0;
    for (let k = 0; k < q.length; k += 2) {
      const e = (k + 2) % q.length;
      area += q[k] * q[e + 1] - q[e] * q[k + 1];
    }
    if (Math.abs(area) < 0.02) return;
    const ring = area > 0 ? q.slice() : reversed(q);
    if (ring.length === 8 && !convex(ring)) {
      this.addQuad(ring.slice(0, 6));
      this.addQuad([ring[0], ring[1], ring[4], ring[5], ring[6], ring[7]]);
      return;
    }
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (let k = 0; k < ring.length; k += 2) {
      box[0] = Math.min(box[0], ring[k]);
      box[1] = Math.min(box[1], ring[k + 1]);
      box[2] = Math.max(box[2], ring[k]);
      box[3] = Math.max(box[3], ring[k + 1]);
    }
    const id = this.quads.push(ring) - 1;
    this.boxes.push(box);
    for (let i = Math.floor(box[0] / CELL); i <= Math.floor(box[2] / CELL); i++) {
      for (let j = Math.floor(box[1] / CELL); j <= Math.floor(box[3] / CELL); j++) {
        const key = i * 100003 + j;
        const list = this.cells.get(key);
        if (list) list.push(id);
        else this.cells.set(key, [id]);
      }
    }
  }

  /** 和這個範圍重疊的洞 */
  near(x0, z0, x1, z1, out) {
    out.length = 0;
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) {
      for (let j = Math.floor(z0 / CELL); j <= Math.floor(z1 / CELL); j++) {
        const list = this.cells.get(i * 100003 + j);
        if (!list) continue;
        for (const id of list) {
          const b = this.boxes[id];
          if (b[0] < x1 && b[2] > x0 && b[1] < z1 && b[3] > z0 && !out.includes(id)) out.push(id);
        }
      }
    }
    return out;
  }

  /** (x, z) 在不在洞裡（margin：往外幾公尺也算） */
  has(x, z, margin = 0) {
    for (let i = Math.floor((x - margin) / CELL); i <= Math.floor((x + margin) / CELL); i++) {
      for (let j = Math.floor((z - margin) / CELL); j <= Math.floor((z + margin) / CELL); j++) {
        for (const id of this.cells.get(i * 100003 + j) ?? []) {
          const q = this.quads[id];
          let inside = true;
          for (let k = 0; k < q.length && inside; k += 2) {
            const e = (k + 2) % q.length;
            const dx = q[e] - q[k];
            const dz = q[e + 1] - q[k + 1];
            if (dx * (z - q[k + 1]) - dz * (x - q[k]) < -margin * Math.hypot(dx, dz)) inside = false;
          }
          if (inside) return true;
        }
      }
    }
    return false;
  }
}

function reversed(q) {
  const out = [];
  for (let k = q.length - 2; k >= 0; k -= 2) out.push(q[k], q[k + 1]);
  return out;
}

function convex(q) {
  for (let k = 0, n = q.length; k < n; k += 2) {
    const b = (k + 2) % n;
    const c = (k + 4) % n;
    if ((q[b] - q[k]) * (q[c + 1] - q[b + 1]) - (q[b + 1] - q[k + 1]) * (q[c] - q[b]) < 0) return false;
  }
  return true;
}

const EPS = 1e-4;

/** 多邊形（點是 [x, z, a, b, c]，a b c 是原本三角形三個角的比重）留在線 (q, k) 左邊（sign 1）或右邊（-1）的部分 */
function clipLine(poly, qx, qz, dx, dz, sign) {
  const out = [];
  const n = poly.length;
  const s = sign / (Math.hypot(dx, dz) || 1);
  for (let k = 0; k < n; k++) {
    const p = poly[k];
    const r = poly[(k + 1) % n];
    const dp = (dx * (p[1] - qz) - dz * (p[0] - qx)) * s;
    const dr = (dx * (r[1] - qz) - dz * (r[0] - qx)) * s;
    if (dp >= -EPS) out.push(p); // 剛好在線上的也要留著
    if ((dp > EPS && dr < -EPS) || (dp < -EPS && dr > EPS)) {
      const t = dp / (dp - dr);
      out.push([p[0] + (r[0] - p[0]) * t, p[1] + (r[1] - p[1]) * t, p[2] + (r[2] - p[2]) * t, p[3] + (r[3] - p[3]) * t, p[4] + (r[4] - p[4]) * t]);
    }
  }
  return out.length >= 3 && polyArea(out) > 1e-4 ? out : null;
}

function polyArea(poly) {
  let a = 0;
  for (let k = 0, n = poly.length; k < n; k++) {
    const p = poly[k];
    const r = poly[(k + 1) % n];
    a += p[0] * r[1] - r[0] * p[1];
  }
  return Math.abs(a / 2);
}

/** 完全分開（中間有一條直線隔開） */
function apart(poly, q) {
  for (let k = 0, n = q.length; k < n; k += 2) {
    const e = (k + 2) % n;
    const dx = q[e] - q[k];
    const dz = q[e + 1] - q[k + 1];
    const eps = 1e-3 * Math.hypot(dx, dz);
    if (poly.every((p) => dx * (p[1] - q[k + 1]) - dz * (p[0] - q[k]) <= eps)) return true;
  }
  const n = poly.length;
  let area = 0;
  for (let k = 0; k < n; k++) area += poly[k][0] * poly[(k + 1) % n][1] - poly[(k + 1) % n][0] * poly[k][1];
  const s = area > 0 ? 1 : -1;
  for (let k = 0; k < n; k++) {
    const p = poly[k];
    const r = poly[(k + 1) % n];
    const dx = (r[0] - p[0]) * s;
    const dz = (r[1] - p[1]) * s;
    const eps = 1e-3 * Math.hypot(dx, dz);
    let out = true;
    for (let e = 0; e < q.length && out; e += 2) if (dx * (q[e + 1] - p[1]) - dz * (q[e] - p[0]) > eps) out = false;
    if (out) return true;
  }
  return false;
}

/** 多邊形扣掉凸多邊形 q：剩下的幾塊（沒碰到就原封不動） */
function subtract(poly, q, out) {
  if (apart(poly, q)) {
    out.push(poly);
    return false;
  }
  let rest = poly;
  for (let k = 0, n = q.length; k < n && rest; k += 2) {
    const e = (k + 2) % n;
    const dx = q[e] - q[k];
    const dz = q[e + 1] - q[k + 1];
    const outside = clipLine(rest, q[k], q[k + 1], dx, dz, -1);
    if (outside) out.push(outside);
    rest = clipLine(rest, q[k], q[k + 1], dx, dz, 1);
  }
  return true;
}

/**
 * 把網格落在洞裡的部分挖掉（從上往下看）。attributes：{ 名字: { array, size } }，一定要有 position；index：三角形。
 * 回傳 { attributes, index }；一個洞都沒碰到就回傳 null。
 */
export function cutMesh(attributes, index, holes) {
  if (holes.empty || !index?.length) return null;
  const pos = attributes.position.array;
  const names = Object.keys(attributes);
  const extra = Object.fromEntries(names.map((name) => [name, []]));
  const base = pos.length / 3;
  let added = 0;
  let touched = false;
  const out = [];
  const near = [];
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t];
    const b = index[t + 1];
    const c = index[t + 2];
    const ax = pos[a * 3];
    const az = pos[a * 3 + 2];
    const bx = pos[b * 3];
    const bz = pos[b * 3 + 2];
    const cx = pos[c * 3];
    const cz = pos[c * 3 + 2];
    holes.near(Math.min(ax, bx, cx), Math.min(az, bz, cz), Math.max(ax, bx, cx), Math.max(az, bz, cz), near);
    if (!near.length) {
      out.push(a, b, c);
      continue;
    }
    let pieces = [[[ax, az, 1, 0, 0], [bx, bz, 0, 1, 0], [cx, cz, 0, 0, 1]]];
    let cut = false;
    for (const id of near) {
      const next = [];
      for (const poly of pieces) if (subtract(poly, holes.quads[id], next)) cut = true;
      pieces = next;
    }
    if (!cut) {
      out.push(a, b, c);
      continue;
    }
    touched = true;
    for (const poly of pieces) {
      const first = base + added;
      for (const v of poly) {
        for (const name of names) {
          const { array, size } = attributes[name];
          for (let k = 0; k < size; k++) extra[name].push(array[a * size + k] * v[2] + array[b * size + k] * v[3] + array[c * size + k] * v[4]);
        }
        added++;
      }
      for (let k = 2; k < poly.length; k++) out.push(first, first + k - 1, first + k);
    }
  }
  if (!touched) return null;
  const result = {};
  for (const name of names) {
    const { array, size } = attributes[name];
    const merged = new Float32Array(array.length + extra[name].length);
    merged.set(array);
    merged.set(extra[name], array.length);
    result[name] = { array: merged, size };
  }
  return { attributes: result, index: base + added > 65535 ? new Uint32Array(out) : new Uint16Array(out) };
}

/** cutMesh 的格式轉換：regionWorker、streetBuild 打包好的 { position, normal, uv, color, index } */
export function cutPacked(data, holes) {
  if (!data || holes.empty) return data;
  const attributes = { position: { array: data.position, size: 3 }, normal: { array: data.normal, size: 3 }, uv: { array: data.uv, size: 2 } };
  if (data.color) attributes.color = { array: data.color, size: 3 };
  const cut = cutMesh(attributes, data.index, holes);
  if (!cut) return data;
  return { position: cut.attributes.position.array, normal: cut.attributes.normal.array, uv: cut.attributes.uv.array, color: cut.attributes.color?.array ?? null, index: cut.index };
}

/**
 * 查 (x, z) 在哪一條引道、隧道裡（車子、人站在哪個高度）。
 * 一段 9 個數字：[x0, z0, x1, z1, 頭的路面高度, 尾的路面高度, 半寬, 裡面多高（0 是露天）, 1 頭是盡頭＋2 尾是盡頭]
 */
export const FLOOR_STRIDE = 9;
const FLOOR_CELL = 20;

export class FloorIndex {
  constructor(segs, ox = 0, oz = 0) {
    this.segs = new Float32Array(segs.length);
    this.cells = new Map();
    for (let k = 0; k < segs.length; k += FLOOR_STRIDE) {
      const s = this.segs;
      for (let q = 0; q < FLOOR_STRIDE; q++) s[k + q] = segs[k + q] + (q < 4 ? (q % 2 ? oz : ox) : 0);
      const half = s[k + 6];
      for (let i = Math.floor((Math.min(s[k], s[k + 2]) - half) / FLOOR_CELL); i <= Math.floor((Math.max(s[k], s[k + 2]) + half) / FLOOR_CELL); i++) {
        for (let j = Math.floor((Math.min(s[k + 1], s[k + 3]) - half) / FLOOR_CELL); j <= Math.floor((Math.max(s[k + 1], s[k + 3]) + half) / FLOOR_CELL); j++) {
          const key = i * 100003 + j;
          const list = this.cells.get(key);
          if (list) list.push(k);
          else this.cells.set(key, [k]);
        }
      }
    }
  }

  /** 對每一段經過 (x, z) 的引道、隧道呼叫 fn(路面高度, 裡面多高（0 露天）, 第幾段, 這一段的哪裡 0～1) */
  each(x, z, fn, margin = 0) {
    const list = this.cells.get(Math.floor(x / FLOOR_CELL) * 100003 + Math.floor(z / FLOOR_CELL));
    if (!list) return;
    const s = this.segs;
    for (const k of list) {
      const dx = s[k + 2] - s[k];
      const dz = s[k + 3] - s[k + 1];
      const u = ((x - s[k]) * dx + (z - s[k + 1]) * dz) / (dx * dx + dz * dz || 1);
      if ((u < 0 && s[k + 8] & 1) || (u > 1 && s[k + 8] & 2)) continue; // 盡頭是平的（接到地面的路）
      const t = Math.min(1, Math.max(0, u));
      const ex = x - s[k] - dx * t;
      const ez = z - s[k + 1] - dz * t;
      const half = s[k + 6] - margin;
      if (ex * ex + ez * ez > half * half) continue;
      fn(s[k + 4] + (s[k + 5] - s[k + 4]) * t, s[k + 7], k, t);
    }
  }

  /** 把 bounds 裡面的每一段加進 path（Path2D；畫在地圖上用） */
  trace(path, bounds) {
    const s = this.segs;
    let ex = NaN;
    let ez = NaN;
    for (let k = 0; k < s.length; k += FLOOR_STRIDE) {
      const x = (s[k] + s[k + 2]) / 2;
      const z = (s[k + 1] + s[k + 3]) / 2;
      if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) continue;
      if (Math.abs(s[k] - ex) + Math.abs(s[k + 1] - ez) > 0.6) path.moveTo(s[k], s[k + 1]);
      ex = s[k + 2];
      ez = s[k + 3];
      path.lineTo(ex, ez);
    }
    return path;
  }
}
