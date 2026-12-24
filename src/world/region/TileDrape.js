import { DrapeBuilder } from '../xinyi/DrapeBuilder.js';

const FLAT = 0.012; // 路面和地形差不到這麼多（公尺）就不用切
const PIECE = 24; // 每段最長幾公尺（人行道平台的格子索引用，太長的一塊會蓋到太多格）

/**
 * [北台灣街道] 貼著地形的路面、人行道：北台灣有山有坡，地形是 25 公尺一格的三角形，
 * 寬的路面只在兩邊取高度的話，中間會被地形的稜線穿過去，或浮在半空中。
 * 這裡把每一塊沿著地形三角形的邊（x、z、x + z 都是格子的整數倍）切開，路面到處都剛好貼著地面；平地不用切，頂點很少。
 */
export class TileDrape extends DrapeBuilder {
  /** cell：地形一格幾公尺 */
  constructor(heightAt, options, cell) {
    super(heightAt, options);
    this.cell = cell;
  }

  /** 不用因為斜坡切細（交給 tri 切），只切太長的 */
  densify(line) {
    const { x, z, count } = line;
    const out = [x[0], z[0]];
    for (let i = 0; i < count - 1; i++) {
      const pieces = Math.max(1, Math.ceil(Math.hypot(x[i + 1] - x[i], z[i + 1] - z[i]) / PIECE));
      for (let k = 1; k <= pieces; k++) out.push(x[i] + ((x[i + 1] - x[i]) * k) / pieces, z[i] + ((z[i + 1] - z[i]) * k) / pieces);
    }
    return out;
  }

  _drapeTriangle(ax, az, bx, bz, cx, cz, y, color) {
    this.tri(this.vertex(ax, az, y, color), this.vertex(bx, bz, y, color), this.vertex(cx, cz, y, color));
  }

  tri(a, b, c) {
    const p = this.positions;
    const ax = p[a * 3];
    const az = p[a * 3 + 2];
    const bx = p[b * 3];
    const bz = p[b * 3 + 2];
    const cx = p[c * 3];
    const cz = p[c * 3 + 2];
    const n = this.cell;
    const same = (u, v, w) => Math.floor(u / n) === Math.floor(v / n) && Math.floor(v / n) === Math.floor(w / n);
    if (same(ax, bx, cx) && same(az, bz, cz) && same(ax + az, bx + bz, cx + cz)) {
      super.tri(a, b, c);
      return;
    }
    // 跨過地形三角形的邊：看看中間和地形差多少
    const h = this.heightAt;
    const ya = p[a * 3 + 1];
    const yb = p[b * 3 + 1];
    const yc = p[c * 3 + 1];
    const lift = ya - h(ax, az);
    const off = (x, z, y) => Math.abs(h(x, z) + lift - y);
    if (
      off((ax + bx) / 2, (az + bz) / 2, (ya + yb) / 2) < FLAT &&
      off((bx + cx) / 2, (bz + cz) / 2, (yb + yc) / 2) < FLAT &&
      off((cx + ax) / 2, (cz + az) / 2, (yc + ya) / 2) < FLAT &&
      off((ax + bx + cx) / 3, (az + bz + cz) / 3, (ya + yb + yc) / 3) < FLAT
    ) {
      super.tri(a, b, c);
      return;
    }
    const color = this.colors ? [this.colors[a * 3], this.colors[a * 3 + 1], this.colors[a * 3 + 2]] : null;
    let pieces = [[ax, az, bx, bz, cx, cz]];
    for (const f of [(x) => x, (x, z) => z, (x, z) => x + z]) pieces = pieces.flatMap((q) => cutPolygon(q, f, n));
    for (const q of pieces) {
      const first = this.vertex(q[0], q[1], lift, color);
      let last = this.vertex(q[2], q[3], lift, color);
      for (let k = 4; k < q.length; k += 2) {
        const next = this.vertex(q[k], q[k + 1], lift, color);
        super.tri(first, last, next);
        last = next;
      }
    }
  }

  /** 路緣也一樣：跨過地形三角形的邊就切開，底邊和頂邊都貼著地面 */
  wall(x0, z0, x1, z1, bottom, top, nx, nz, color = null) {
    const h = this.heightAt;
    if (Math.abs(h((x0 + x1) / 2, (z0 + z1) / 2) - (h(x0, z0) + h(x1, z1)) / 2) < FLAT) {
      super.wall(x0, z0, x1, z1, bottom, top, nx, nz, color);
      return;
    }
    const n = this.cell;
    const ts = [0, 1];
    for (const [u, v] of [[x0, x1], [z0, z1], [x0 + z0, x1 + z1]]) {
      const lo = Math.min(u, v);
      const hi = Math.max(u, v);
      for (let k = Math.ceil(lo / n); k * n < hi; k++) {
        const t = (k * n - u) / (v - u);
        if (t > 0.001 && t < 0.999) ts.push(t);
      }
    }
    ts.sort((p, q) => p - q);
    for (let k = 1; k < ts.length; k++) {
      if (ts[k] - ts[k - 1] < 1e-4) continue;
      const a = ts[k - 1];
      const b = ts[k];
      super.wall(x0 + (x1 - x0) * a, z0 + (z1 - z0) * a, x0 + (x1 - x0) * b, z0 + (z1 - z0) * b, bottom, top, nx, nz, color);
    }
  }
}

/** 凸多邊形 [x, z, …] 沿著 f(x, z) = k × n 的線切成一條條 */
function cutPolygon(poly, f, n) {
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k < poly.length; k += 2) {
    const v = f(poly[k], poly[k + 1]);
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  const out = [];
  let rest = poly;
  for (let k = Math.floor(lo / n) + 1; k * n < hi - 1e-6; k++) {
    if (k * n <= lo + 1e-6) continue;
    const [low, high] = splitPolygon(rest, f, k * n);
    if (low.length >= 6) out.push(low);
    rest = high;
    if (rest.length < 6) break;
  }
  if (rest.length >= 6) out.push(rest);
  return out;
}

function splitPolygon(poly, f, value) {
  const low = [];
  const high = [];
  const n = poly.length;
  for (let k = 0; k < n; k += 2) {
    const x = poly[k];
    const z = poly[k + 1];
    const q = (k + 2) % n;
    const v = f(x, z) - value;
    const w = f(poly[q], poly[q + 1]) - value;
    if (v <= 0) low.push(x, z);
    if (v >= 0) high.push(x, z);
    if ((v < 0 && w > 0) || (v > 0 && w < 0)) {
      const t = v / (v - w);
      const ix = x + (poly[q] - x) * t;
      const iz = z + (poly[q + 1] - z) * t;
      low.push(ix, iz);
      high.push(ix, iz);
    }
  }
  return [low, high];
}
