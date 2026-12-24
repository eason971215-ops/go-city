// [北台灣] 整地：地面的道路、鐵路經過的地方，把地形修成路的高度（build-tiles.mjs 用）
//
// 衛星的地形高度是整座山，山腰的路直接貼上去會整條往山谷那一邊歪。真實的山路是挖山壁、填路基做出來的，這裡也一樣：
// 1) 沿著路取地形的高度，整個路網一起修順（小起伏磨平、太陡的地方削山頭、填山溝；每種路有自己的坡度上限和最多挖填幾公尺）
// 2) 路經過的地形點（25 公尺一個）改成最近那段路的高度，再往外慢慢接回原本的山坡
import { keyOf, onDeck } from './decks.mjs';

const STEP = 12.5; // 沿著路每 12.5 公尺一個點
const FLAT = 0.025; // 地形的坡度比這小：本來就是平的，不用整
const REACH = 60; // 影響到離路多遠的地形點
const SHORE = 0; // 路最低在這個高度（不會泡在海裡）
/** [坡度上限, 最多挖填幾公尺, 份量（兩條路靠很近時聽誰的）] */
const RULES = {
  motorway: [0.055, 35, 8],
  trunk: [0.07, 22, 6],
  motorway_link: [0.08, 16, 3],
  trunk_link: [0.09, 12, 3],
  primary: [0.1, 9, 4],
  secondary: [0.11, 8, 3.5],
  tertiary: [0.13, 6, 3],
  primary_link: [0.12, 6, 2],
  secondary_link: [0.13, 5, 2],
  tertiary_link: [0.14, 5, 2],
  busway: [0.1, 8, 3],
  rail: [0.03, 20, 7],
};
const SMALL = [0.18, 3, 1];
const SERVICE = [0.22, 2, 0.4];

/**
 * grid：{ h 高度（直接改）, cols, rows, x0, z0, cell }；at(x, z)：現在的地面高度；widthOf(r)：路寬；
 * skip(x, z)：不用整的地方（信義區）。回傳每個地形點是不是路經過的（橋下挖地時不能動）
 */
export async function gradeTerrain({ grid, at, roads, rails, roadClasses, widthOf, skip, log }) {
  const { h, cols, rows, x0, z0, cell } = grid;
  const X = [];
  const Z = [];
  const ea = [];
  const eb = [];
  const es = []; // 坡度上限
  const el = []; // 多長
  const cut = []; // 最多挖填
  const weight = [];
  const half = [];
  /** 附近的地形平不平 */
  const steepNear = (x, z) => {
    const gx = Math.floor((x - x0) / cell);
    const gz = Math.floor((z - z0) / cell);
    if (gx < 1 || gz < 1 || gx > cols - 3 || gz > rows - 3) return false;
    let lo = Infinity;
    let hi = -Infinity;
    for (let b = -1; b <= 2; b++) {
      for (let a = -1; a <= 2; a++) {
        const v = h[(gz + b) * cols + gx + a];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    return hi - lo > FLAT * cell * 3;
  };
  let ways = 0;
  let length = 0;
  for (const [source, rail] of [[roads, false], [rails, true]]) {
    const nodeAt = new Map();
    for await (const r of source()) {
      if (r.t || r.p.length < 4) continue;
      if (rail ? !r.k.startsWith('rail:') || r.b : !roadClasses.includes(r.k) || r.k === 'track' || r.k === 'pedestrian' || onDeck(r)) continue;
      let hilly = false;
      for (let k = 0; k < r.p.length && !hilly; k += 2) hilly = steepNear(r.p[k] / 10, r.p[k + 1] / 10);
      if (!hilly) continue;
      ways++;
      const [slope, most, w] = rail ? RULES.rail : (RULES[r.k] ?? (r.k === 'service' ? SERVICE : SMALL));
      const reach = rail ? 2.5 : widthOf(r) / 2;
      let prev = -1;
      for (let v = 0; v < r.p.length; v += 2) {
        const x = r.p[v] / 10;
        const z = r.p[v + 1] / 10;
        const key = keyOf(r.p[v], r.p[v + 1]);
        let id = nodeAt.get(key);
        if (id === undefined) {
          nodeAt.set(key, (id = X.length));
          X.push(x);
          Z.push(z);
          cut.push(most);
          weight.push(w);
          half.push(reach);
        } else {
          cut[id] = Math.max(cut[id], most);
          weight[id] = Math.max(weight[id], w);
          half[id] = Math.max(half[id], reach);
        }
        if (prev >= 0) {
          const ax = X[prev];
          const az = Z[prev];
          const d = Math.hypot(x - ax, z - az);
          const n = Math.max(1, Math.ceil(d / STEP));
          length += d;
          for (let q = 1; q <= n; q++) {
            let next = id;
            if (q < n) {
              next = X.length;
              X.push(ax + ((x - ax) * q) / n);
              Z.push(az + ((z - az) * q) / n);
              cut.push(most);
              weight.push(w);
              half.push(reach);
            }
            if (next !== prev) {
              ea.push(prev);
              eb.push(next);
              es.push(slope);
              el.push(d / n);
            }
            prev = next;
          }
        }
        prev = id;
      }
    }
    // 橋：兩頭接到地面的路時，兩頭的高度也要一起修（不然橋會變成很陡的坡）
    for await (const r of source()) {
      if (r.t || r.p.length < 4 || (rail ? !r.k.startsWith('rail:') || !r.b : !onDeck(r))) continue;
      const a = nodeAt.get(keyOf(r.p[0], r.p[1]));
      const b = nodeAt.get(keyOf(r.p[r.p.length - 2], r.p[r.p.length - 1]));
      if (a === undefined || b === undefined || a === b) continue;
      let d = 0;
      for (let v = 2; v < r.p.length; v += 2) d += Math.hypot(r.p[v] - r.p[v - 2], r.p[v + 1] - r.p[v - 1]) / 10;
      ea.push(a);
      eb.push(b);
      es.push((rail ? RULES.rail : (RULES[r.k] ?? SMALL))[0]);
      el.push(d);
    }
  }
  const N = X.length;
  const E = ea.length;
  // 鄰居（CSR）
  const start = new Uint32Array(N + 1);
  for (let e = 0; e < E; e++) {
    start[ea[e] + 1]++;
    start[eb[e] + 1]++;
  }
  for (let k = 0; k < N; k++) start[k + 1] += start[k];
  const fill = start.slice(0, N);
  const to = new Uint32Array(E * 2);
  const rise = new Float32Array(E * 2); // 這一段最多爬幾公尺
  const pull = new Float32Array(E * 2); // 修順的時候聽鄰居多少（越遠越少）
  for (let e = 0; e < E; e++) {
    const a = ea[e];
    const b = eb[e];
    const d = Math.max(0.5, el[e]);
    for (const [p, q] of [[a, b], [b, a]]) {
      const n = fill[p]++;
      to[n] = q;
      rise[n] = d * es[e];
      pull[n] = 1 / Math.max(6, d);
    }
  }

  // 1) 路的高度
  const raw = new Float64Array(N);
  for (let k = 0; k < N; k++) raw[k] = Math.max(SHORE, at(X[k], Z[k]));
  const smoothAlong = (src, times) => {
    let v = src;
    for (let i = 0; i < times; i++) {
      const next = new Float64Array(N);
      for (let k = 0; k < N; k++) {
        const s0 = start[k];
        const s1 = start[k + 1];
        if (s1 === s0) {
          next[k] = v[k];
          continue;
        }
        let sum = 0;
        let all = 0;
        for (let q = s0; q < s1; q++) {
          sum += v[to[q]] * pull[q];
          all += pull[q];
        }
        next[k] = v[k] * 0.4 + (sum / all) * 0.6;
      }
      v = next;
    }
    return v;
  };
  /** 坡度不超過上限、貼著 src 下面（sign 1）或上面（sign -1）的線 */
  const envelope = (src, sign) => {
    const v = new Float64Array(N);
    for (let k = 0; k < N; k++) v[k] = src[k] * sign;
    // 一直往鄰居傳，直到不變（佇列；坡度沒超過的地方完全不用動）
    let queue = [];
    const queued = new Uint8Array(N);
    for (let k = 0; k < N; k++) {
      for (let q = start[k]; q < start[k + 1]; q++) {
        if (v[to[q]] > v[k] + rise[q] + 1e-3) {
          queue.push(k);
          queued[k] = 1;
          break;
        }
      }
    }
    for (let guard = 0; queue.length && guard < 4000; guard++) {
      const next = [];
      for (const k of queue) {
        queued[k] = 0;
        for (let q = start[k]; q < start[k + 1]; q++) {
          const n = to[q];
          if (v[n] <= v[k] + rise[q] + 1e-3) continue;
          v[n] = v[k] + rise[q];
          if (!queued[n]) {
            queued[n] = 1;
            next.push(n);
          }
        }
      }
      queue = next;
    }
    for (let k = 0; k < N; k++) v[k] *= sign;
    return v;
  };
  const level = smoothAlong(raw, 8);
  const low = envelope(level, 1);
  const high = envelope(level, -1);
  let height = new Float64Array(N);
  for (let k = 0; k < N; k++) height[k] = Math.min(raw[k] + cut[k], Math.max(raw[k] - cut[k], (low[k] + high[k]) / 2));
  height = smoothAlong(height, 4);
  for (let k = 0; k < N; k++) height[k] = Math.max(SHORE, height[k]);

  // 2) 地形點
  const touched = new Uint8Array(cols * rows); // 路經過的格子的四個角
  const sum = new Float32Array(cols * rows);
  const total = new Float32Array(cols * rows);
  const near = new Float32Array(cols * rows).fill(Infinity);
  const spread = (k, fn) => {
    const gx0 = Math.max(0, Math.ceil((X[k] - REACH - x0) / cell));
    const gx1 = Math.min(cols - 1, Math.floor((X[k] + REACH - x0) / cell));
    const gz0 = Math.max(0, Math.ceil((Z[k] - REACH - z0) / cell));
    const gz1 = Math.min(rows - 1, Math.floor((Z[k] + REACH - z0) / cell));
    for (let gz = gz0; gz <= gz1; gz++) {
      const dz = z0 + gz * cell - Z[k];
      for (let gx = gx0; gx <= gx1; gx++) {
        const dx = x0 + gx * cell - X[k];
        const d2 = dx * dx + dz * dz;
        if (d2 < REACH * REACH) fn(gz * cols + gx, d2);
      }
    }
  };
  for (let k = 0; k < N; k++) {
    if (skip(X[k], Z[k])) continue;
    const r = half[k] + 3;
    // 路面碰到的格子
    for (let gz = Math.floor((Z[k] - r - z0) / cell); gz <= Math.floor((Z[k] + r - z0) / cell); gz++) {
      for (let gx = Math.floor((X[k] - r - x0) / cell); gx <= Math.floor((X[k] + r - x0) / cell); gx++) {
        if (gx < 0 || gz < 0 || gx > cols - 2 || gz > rows - 2) continue;
        const n = gz * cols + gx;
        touched[n] = touched[n + 1] = touched[n + cols] = touched[n + cols + 1] = 1;
      }
    }
    const w = weight[k];
    spread(k, (n, d2) => {
      const f = w / ((d2 + 30) * (d2 + 30));
      sum[n] += f * height[k];
      total[n] += f;
      if (d2 < near[n]) near[n] = d2;
    });
  }
  let moved = 0;
  let most = 0;
  for (let n = 0; n < h.length; n++) {
    if (!total[n]) continue;
    const b = touched[n] ? 1 : Math.min(1, Math.max(0, (REACH - Math.sqrt(near[n])) / 35)) * 0.7;
    const d = (sum[n] / total[n] - h[n]) * b;
    h[n] += d;
    if (Math.abs(d) > 0.5) moved++;
    most = Math.max(most, Math.abs(d));
  }
  // 再修幾次：路中間的高度對準
  for (let i = 0; i < 3; i++) {
    sum.fill(0);
    total.fill(0);
    for (let k = 0; k < N; k++) {
      if (skip(X[k], Z[k])) continue;
      const e = height[k] - at(X[k], Z[k]);
      const w = weight[k];
      spread(k, (n, d2) => {
        if (!touched[n] || d2 > 1600) return;
        const f = w / ((d2 + 30) * (d2 + 30));
        sum[n] += f * e;
        total[n] += f;
      });
    }
    for (let n = 0; n < h.length; n++) if (total[n]) h[n] += sum[n] / total[n];
  }
  log(`整地：山坡上的路 ${ways} 條（${(length / 1000).toFixed(0)} 公里、${N} 個點），動了 ${moved} 個地形點，最多 ${most.toFixed(1)} 公尺`);
  return touched;
}

/** 橋面比地面低的地方（橋從山坡旁邊、小山頭穿過去）：把地形挖低。points：[x, z, 橋面高度, 半寬]… */
export function carveUnder(points, { grid, touched, gap = 1.6 }) {
  const { h, cols, rows, x0, z0, cell } = grid;
  let count = 0;
  for (let k = 0; k < points.length; k += 4) {
    const r = points[k + 3] + 2;
    const top = points[k + 2] - gap;
    for (let gz = Math.floor((points[k + 1] - r - z0) / cell); gz <= Math.floor((points[k + 1] + r - z0) / cell) + 1; gz++) {
      for (let gx = Math.floor((points[k] - r - x0) / cell); gx <= Math.floor((points[k] + r - x0) / cell) + 1; gx++) {
        if (gx < 0 || gz < 0 || gx >= cols || gz >= rows) continue;
        const n = gz * cols + gx;
        if (touched[n] || h[n] <= top) continue;
        h[n] = top;
        count++;
      }
    }
  }
  return count;
}
