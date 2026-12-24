/**
 * [北台灣] NPC 的車道避開旁邊的牆。
 * 地圖上的路寬是估計的，兩條高架（或匝道和平面道路）靠得很近的地方，路面會疊到一點點：
 * 高的那一條的側面、護欄會站在低的那一條的車道邊邊，車子會一直撞。車道在那裡往旁邊挪一點，過去以後再慢慢回來。
 *
 * 牆是 regionWorker.js 算好的碰撞方塊（房子的外牆、護欄、橋墩），和玩家撞到的是同一份。
 */
import { BUS_CLEAR, CAR_CLEAR } from './lowDecks.js';

const STEP = 2; // 每幾公尺看一次
const CLEAR = 1.2; // 車道中心離牆至少多遠（車寬的一半 0.95 公尺，再留一點）
const MAX = 1.1; // 最多挪這麼多（再多就碰到隔壁車道的車了）
const TRY = 0.1;
const HALF = 1.6; // 前後多長的牆要看
const CELL = 8;
const SLOPE = { raised: 0.05, ground: 0.09 }; // 每往前 1 公尺最多挪多少
const LOW = 0.45; // 車身的高度範圍（離路面）
const HIGH = CAR_CLEAR;
const WIDE = 1.3; // 公車、貨車的一半寬
const JOINT = 0.6; // 兩條車道的頭尾離這麼近：接在一起，挪的量要一樣
const ROUNDS = 3;

export class WallIndex {
  /** boxes：每個方塊 7 個數字 [x, z, 半長, 半寬, 角度, 底, 頂]（格子座標） */
  constructor(boxes) {
    this.boxes = boxes;
    this.cells = new Map();
    for (let k = 0; k < boxes.length; k += 7) {
      const c = Math.abs(Math.cos(boxes[k + 4]));
      const s = Math.abs(Math.sin(boxes[k + 4]));
      const hx = boxes[k + 2] * c + boxes[k + 3] * s;
      const hz = boxes[k + 2] * s + boxes[k + 3] * c;
      for (let gx = Math.floor((boxes[k] - hx) / CELL); gx <= Math.floor((boxes[k] + hx) / CELL); gx++) {
        for (let gz = Math.floor((boxes[k + 1] - hz) / CELL); gz <= Math.floor((boxes[k + 1] + hz) / CELL); gz++) {
          const key = gx * 100003 + gz;
          const list = this.cells.get(key);
          if (list) list.push(k);
          else this.cells.set(key, [k]);
        }
      }
    }
    this._seen = new Set();
    this.low = false; // spans() 看過的地方，上面有沒有比較低的橋（要看之前自己設回 false）
  }

  /** 站在 (x, z)、半徑 radius 的人，腳到頭 y0～y1，會不會撞到牆 */
  hit(x, z, radius, y0, y1) {
    const b = this.boxes;
    for (let gx = Math.floor((x - radius) / CELL); gx <= Math.floor((x + radius) / CELL); gx++) {
      for (let gz = Math.floor((z - radius) / CELL); gz <= Math.floor((z + radius) / CELL); gz++) {
        for (const k of this.cells.get(gx * 100003 + gz) ?? []) {
          if (b[k + 6] <= y0 || b[k + 5] >= y1) continue;
          const ux = Math.cos(b[k + 4]);
          const uz = Math.sin(b[k + 4]);
          const dx = x - b[k];
          const dz = z - b[k + 1];
          const along = Math.max(0, Math.abs(dx * ux + dz * uz) - b[k + 2]);
          const across = Math.max(0, Math.abs(dz * ux - dx * uz) - b[k + 3]);
          if (along * along + across * across < radius * radius) return true;
        }
      }
    }
    return false;
  }

  /** 從 (x, z) 往左右看：牆佔住哪些範圍 [左, 右, 左, 右, …]（右手邊為正）；y：路面高度（函式，真的有牆才算） */
  spans(x, z, tx, tz, y, out) {
    out.length = 0;
    const b = this.boxes;
    const reach = MAX + CLEAR;
    const seen = this._seen;
    seen.clear();
    let h = NaN;
    for (let gx = Math.floor((x - reach) / CELL); gx <= Math.floor((x + reach) / CELL); gx++) {
      for (let gz = Math.floor((z - reach) / CELL); gz <= Math.floor((z + reach) / CELL); gz++) {
        const list = this.cells.get(gx * 100003 + gz);
        if (!list) continue;
        for (const k of list) {
          if (seen.has(k)) continue;
          seen.add(k);
          const span = clip(b, k, x, z, tx, tz);
          if (!span || span[0] > reach || span[1] < -reach) continue;
          if (Number.isNaN(h)) h = y();
          if (b[k + 6] < h + LOW) continue;
          if (b[k + 5] > h + HIGH) {
            if (b[k + 5] < h + BUS_CLEAR && span[0] < WIDE && span[1] > -WIDE) this.low = true; // 從下面過得去，可是公車、貨車會卡住
            continue;
          }
          out.push(span[0], span[1]);
        }
      }
    }
    return out;
  }
}

const _span = [0, 0];

/** 方塊在車子前後 HALF 公尺內的部分，左右佔住多寬 */
function clip(b, k, x, z, tx, tz) {
  const ux = Math.cos(b[k + 4]);
  const uz = Math.sin(b[k + 4]);
  const dx = b[k] - x;
  const dz = b[k + 1] - z;
  // 方塊的中心、兩個方向，換成（往前, 往右）
  const cs = dx * tx + dz * tz;
  const cd = -dx * tz + dz * tx;
  const ls = (ux * tx + uz * tz) * b[k + 2];
  const ld = (-ux * tz + uz * tx) * b[k + 2];
  const ws = (-uz * tx + ux * tz) * b[k + 3];
  const wd = (uz * tz + ux * tx) * b[k + 3];
  if (Math.abs(cs) > Math.abs(ls) + Math.abs(ws) + HALF) return null;
  let lo = Infinity;
  let hi = -Infinity;
  let ps = cs - ls - ws;
  let pd = cd - ld - wd;
  for (const [i, j] of CORNERS) {
    const qs = cs + ls * i + ws * j;
    const qd = cd + ld * i + wd * j;
    // 這一邊 p → q 切到 -HALF～HALF
    let t0 = 0;
    let t1 = 1;
    const d = qs - ps;
    if (Math.abs(d) < 1e-9) {
      if (ps < -HALF || ps > HALF) t0 = 2;
    } else {
      const a = (-HALF - ps) / d;
      const c = (HALF - ps) / d;
      t0 = Math.max(0, Math.min(a, c));
      t1 = Math.min(1, Math.max(a, c));
    }
    if (t0 <= t1) {
      const a = pd + (qd - pd) * t0;
      const c = pd + (qd - pd) * t1;
      lo = Math.min(lo, a, c);
      hi = Math.max(hi, a, c);
    }
    ps = qs;
    pd = qd;
  }
  if (lo > hi) return null;
  _span[0] = lo;
  _span[1] = hi;
  return _span;
}

const CORNERS = [
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
];

/** 挪到 s 的話離最近的牆多遠（在牆裡面是負的） */
function room(spans, s) {
  let best = Infinity;
  for (let k = 0; k < spans.length; k += 2) {
    const lo = spans[k] - s;
    const hi = spans[k + 1] - s;
    best = Math.min(best, lo > 0 ? lo : hi < 0 ? -hi : -Math.min(-lo, hi));
  }
  return best;
}

/** 離 from 最近、夠寬的位置；都不夠寬就選最寬的（沒有比原本好就不動） */
function free(spans, from) {
  if (room(spans, from) >= CLEAR) return from;
  let best = from;
  let bestRoom = room(spans, from) + 0.1;
  for (let d = TRY; d <= MAX * 2; d += TRY) {
    for (const s of [from + d, from - d]) {
      if (Math.abs(s) > MAX + 1e-6) continue;
      const r = room(spans, s);
      if (r >= CLEAR) return s;
      if (r > bestRoom) {
        bestRoom = r;
        best = s;
      }
    }
  }
  return bestRoom > 0.5 ? best : 0; // 整條路被擋住：不動
}

/**
 * lanes：OsmRoadNetwork 的車道；heightAt(lane, x, z)：車道的路面高度。
 * 回傳 Map：車道 → { x, z }（挪過、補了點的折線）；沒有挪的不在裡面。
 */
export function shiftLanes(lanes, walls, heightAt) {
  const work = new Map();
  const p = { x: 0, z: 0, tx: 1, tz: 0 };
  const spans = [];
  for (const lane of lanes) {
    const { line } = lane;
    if (line.length < 1) continue;
    const n = Math.max(2, Math.ceil(line.length / STEP) + 1);
    let job = null;
    for (let k = 0; k < n; k++) {
      line.at((k / (n - 1)) * line.length, p);
      walls.spans(p.x, p.z, p.tx, p.tz, () => heightAt(lane, p.x, p.z), spans);
      if (!spans.length) continue;
      job ??= { lane, n, step: line.length / (n - 1), spans: new Array(n), shift: new Float32Array(n), need: false };
      job.spans[k] = spans.slice();
      if (room(spans, 0) < CLEAR) job.need = true;
    }
    if (job) work.set(lane, job);
  }
  // 接在一起的車道：前一條的尾巴、後一條的頭
  const heads = new Map();
  const key = (x, z) => Math.round(x / 4) * 100003 + Math.round(z / 4);
  for (const lane of lanes) {
    const { line } = lane;
    const at = key(line.x[0], line.z[0]);
    if (heads.has(at)) heads.get(at).push(lane);
    else heads.set(at, [lane]);
  }
  const joints = [];
  for (const lane of lanes) {
    const { line } = lane;
    const x = line.x[line.count - 1];
    const z = line.z[line.count - 1];
    let best = null;
    let bestD = JOINT;
    for (let gx = -1; gx <= 1; gx++) {
      for (let gz = -1; gz <= 1; gz++) {
        for (const next of heads.get(key(x, z) + gx * 100003 + gz) ?? []) {
          const d = Math.hypot(next.line.x[0] - x, next.line.z[0] - z);
          if (d < bestD && next !== lane) {
            bestD = d;
            best = next;
          }
        }
      }
    }
    if (best) joints.push([lane, best]);
  }
  const jobOf = (lane) => {
    let job = work.get(lane);
    if (!job) {
      const n = Math.max(2, Math.ceil(lane.line.length / STEP) + 1);
      job = { lane, n, step: lane.line.length / (n - 1), spans: new Array(n), shift: new Float32Array(n), need: false };
      work.set(lane, job);
    }
    return job;
  };
  const todo = [...work.values()].filter((job) => job.need);
  if (!todo.length) return new Map();
  for (const job of todo) {
    for (let k = 0; k < job.n; k++) if (job.spans[k]) job.shift[k] = free(job.spans[k], 0);
    ease(job);
  }
  for (let round = 0; round < ROUNDS; round++) {
    // 接在一起的兩條：接點挪一樣多
    const touched = new Set(round ? [] : todo);
    for (const [a, b] of joints) {
      const ja = work.get(a);
      const jb = work.get(b);
      const sa = ja ? ja.shift[ja.n - 1] : 0;
      const sb = jb ? jb.shift[0] : 0;
      if (Math.abs(sa - sb) < 0.05) continue;
      const s = Math.abs(sa) > Math.abs(sb) ? sa : sb;
      const A = jobOf(a);
      const B = jobOf(b);
      A.shift[A.n - 1] = s;
      B.shift[0] = s;
      touched.add(A);
      touched.add(B);
    }
    if (!touched.size) break;
    for (const job of touched) {
      ease(job);
      // 挪過去的地方，另一邊也有牆：再找最近的空位
      let moved = false;
      for (let k = 0; k < job.n; k++) {
        if (!job.spans[k]) continue;
        const s = free(job.spans[k], job.shift[k]);
        if (Math.abs(s - job.shift[k]) < 0.05) continue;
        job.shift[k] = s;
        moved = true;
      }
      if (moved) ease(job);
    }
  }
  const out = new Map();
  for (const job of work.values()) {
    if (!job.shift.some((s) => Math.abs(s) > 0.04)) continue;
    out.set(job.lane, moved(job));
  }
  return out;
}

/** 前後慢慢挪過去：每往前 1 公尺最多挪 SLOPE 公尺 */
function ease(job) {
  const limit = (job.lane.edge.raised ? SLOPE.raised : SLOPE.ground) * job.step;
  const { shift, n } = job;
  const right = new Float32Array(n);
  const left = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    right[k] = Math.max(0, shift[k]);
    left[k] = Math.max(0, -shift[k]);
  }
  for (const side of [right, left]) {
    for (let k = 1; k < n; k++) side[k] = Math.max(side[k], side[k - 1] - limit);
    for (let k = n - 2; k >= 0; k--) side[k] = Math.max(side[k], side[k + 1] - limit);
  }
  // 兩邊都要挪的地方（左邊的牆剛過、右邊又有牆）：大的贏
  for (let k = 0; k < n; k++) shift[k] = right[k] >= left[k] ? right[k] - left[k] * 0.5 : right[k] * 0.5 - left[k];
}

/** 原本的折線加上挪的量：挪的那幾段每 STEP 公尺一個點，其他地方只留原本的點 */
function moved({ lane, n, shift }) {
  const { line } = lane;
  const xs = [];
  const zs = [];
  const p = { x: 0, z: 0, tx: 1, tz: 0 };
  const shiftAt = (s) => {
    const f = (s / line.length) * (n - 1);
    const k = Math.min(n - 2, Math.floor(f));
    return shift[k] + (shift[k + 1] - shift[k]) * (f - k);
  };
  const stops = [];
  for (let k = 0; k < line.count; k++) stops.push(line.s[k]);
  for (let k = 0; k < n; k += 2) {
    const near = Math.abs(shift[k]) > 0.02 || Math.abs(shift[Math.max(0, k - 2)]) > 0.02 || Math.abs(shift[Math.min(n - 1, k + 2)]) > 0.02;
    if (near) stops.push((k / (n - 1)) * line.length);
  }
  stops.sort((a, b) => a - b);
  let last = -Infinity;
  for (const s of stops) {
    if (s - last < 0.8 && s !== line.length) continue;
    if (s === line.length && s - last < 0.8 && xs.length > 1) {
      xs.pop();
      zs.pop();
    }
    last = s;
    line.at(s, p);
    const d = shiftAt(s);
    xs.push(p.x - p.tz * d);
    zs.push(p.z + p.tx * d);
  }
  return { x: xs, z: zs };
}
