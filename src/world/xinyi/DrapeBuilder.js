import { BufferGeometry, Float32BufferAttribute, ShapeUtils, Vector2 } from 'three';

const WHITE = [1, 1, 1];

/**
 * 貼著地形的幾何（道路、人行道、草地、標線…）。
 *
 * - 頂點高度 = 地形高度 + 一點點偏移，斜坡上會自動切細，貼著山坡走
 * - 貼圖座標用世界座標：相鄰或重疊的面（例如兩條路在路口重疊）花紋完全對齊，看不出接縫
 * - 法線用地形的坡度計算，所有貼地的東西光線都一致
 */
export class DrapeBuilder {
  /**
   * @param {(x: number, z: number) => number} heightAt 地形高度
   * @param {{ uvScale?: number, colors?: boolean, maxSegment?: number }} options
   *   uvScale：貼圖每幾公尺重複一次；maxSegment：斜坡上每段最長幾公尺
   */
  constructor(heightAt, { uvScale = 8, colors = false, maxSegment = 4 } = {}) {
    this.heightAt = heightAt;
    this.uvScale = uvScale;
    this.maxSegment = maxSegment;
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.colors = colors ? [] : null;
    this.indices = [];
    this.count = 0;
  }

  get isEmpty() {
    return this.count === 0;
  }

  /** 這一段路底下的地形是不是平的（平的就不用切細） */
  isFlat(x0, z0, x1, z1) {
    const h = this.heightAt;
    const a = h(x0, z0);
    const b = h(x1, z1);
    const m = h((x0 + x1) / 2, (z0 + z1) / 2);
    return Math.abs(a) < 0.005 && Math.abs(b) < 0.005 && Math.abs(m) < 0.005;
  }

  /** 加一個貼地的頂點，回傳編號 */
  vertex(x, z, offsetY, color = null) {
    const h = this.heightAt;
    const y = h(x, z);
    // 地形坡度 → 法線
    const gx = h(x + 1, z) - h(x - 1, z);
    const gz = h(x, z + 1) - h(x, z - 1);
    const length = Math.hypot(gx, 2, gz);
    this.positions.push(x, y + offsetY, z);
    this.normals.push(-gx / length, 2 / length, -gz / length);
    this.uvs.push(x / this.uvScale, -z / this.uvScale);
    if (this.colors) {
      const [r, g, b] = color ?? WHITE;
      this.colors.push(r, g, b);
    }
    return this.count++;
  }

  /** 朝上的三角形（自動調整頂點順序，正面一定朝上） */
  tri(a, b, c) {
    const p = this.positions;
    const ax = p[a * 3];
    const az = p[a * 3 + 2];
    const cross = (p[b * 3 + 2] - az) * (p[c * 3] - ax) - (p[b * 3] - ax) * (p[c * 3 + 2] - az);
    if (cross >= 0) this.indices.push(a, b, c);
    else this.indices.push(a, c, b);
  }

  /**
   * 直立的牆面（例如人行道的路緣）：從 (x0,z0) 到 (x1,z1)，
   * 底部高度 = 地形 + bottom、頂部 = 地形 + top；(nx, nz) 是牆面朝外的方向。
   */
  wall(x0, z0, x1, z1, bottom, top, nx, nz, color = null) {
    const y0 = this.heightAt(x0, z0);
    const y1 = this.heightAt(x1, z1);
    const length = Math.hypot(x1 - x0, z1 - z0);
    if (length < 1e-4) return;
    const i = this.count;
    const s = this.uvScale;
    const [r, g, b] = color ?? WHITE;
    const ux = (x1 - x0) / length;
    const uz = (z1 - z0) / length;
    const corners = [
      [x0, y0 + bottom, z0],
      [x1, y1 + bottom, z1],
      [x1, y1 + top, z1],
      [x0, y0 + top, z0],
    ];
    for (const [x, y, z] of corners) {
      this.positions.push(x, y, z);
      this.normals.push(nx, 0, nz);
      this.uvs.push((x * ux + z * uz) / s, y / s); // 沿著牆面的距離：同一直線上的牆會連續
      if (this.colors) this.colors.push(r, g, b);
    }
    this.count += 4;
    // 三角形 (i, i+1, i+2) 的正面朝 (-uz, ux)；要朝 (nx, nz) 就照順序，否則反過來
    if (-uz * nx + ux * nz >= 0) this.indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
    else this.indices.push(i, i + 2, i + 1, i, i + 3, i + 2);
  }

  /**
   * 沿著折線的帶狀面：offsetA、offsetB 是離中線的距離（往右為正），
   * 例如道路 = (-半寬, +半寬)、右側人行道 = (+半寬, +半寬 + 人行道寬)。
   * line：{ x, z, count }（已經切好、不需要再裁切的折線）
   * sink（選用）：每一小塊四邊形的四個角 [[x, z], …] 都會傳給它（例如登記成可以站上去的平台）
   */
  ribbon(line, offsetA, offsetB, y, color = null, sink = null) {
    const pts = this.densify(line);
    const n = pts.length / 2;
    if (n < 2) return;
    let prevA = -1;
    let prevB = -1;
    let pax = 0;
    let paz = 0;
    let pbx = 0;
    let pbz = 0;
    for (let k = 0; k < n; k++) {
      const [nx, nz, miter] = miterAt(pts, k);
      const x = pts[k * 2];
      const z = pts[k * 2 + 1];
      const ax = x + nx * offsetA * miter;
      const az = z + nz * offsetA * miter;
      const bx = x + nx * offsetB * miter;
      const bz = z + nz * offsetB * miter;
      const a = this.vertex(ax, az, y, color);
      const b = this.vertex(bx, bz, y, color);
      if (k > 0) {
        this.tri(prevA, prevB, b);
        this.tri(prevA, b, a);
        if (sink) sink([[pax, paz], [pbx, pbz], [bx, bz], [ax, az]]);
      }
      prevA = a;
      prevB = b;
      pax = ax;
      paz = az;
      pbx = bx;
      pbz = bz;
    }
  }

  /** 沿著折線的直立面（路緣），offset 是離中線的距離（往右為正），outward 是朝外的方向（+1 右、-1 左） */
  curb(line, offset, bottom, top, outward, color = null) {
    const pts = this.densify(line);
    const n = pts.length / 2;
    for (let k = 0; k < n - 1; k++) {
      const [ax, az, am] = miterAt(pts, k);
      const [bx, bz, bm] = miterAt(pts, k + 1);
      const x0 = pts[k * 2] + ax * offset * am;
      const z0 = pts[k * 2 + 1] + az * offset * am;
      const x1 = pts[k * 2 + 2] + bx * offset * bm;
      const z1 = pts[k * 2 + 3] + bz * offset * bm;
      const dx = pts[k * 2 + 2] - pts[k * 2];
      const dz = pts[k * 2 + 3] - pts[k * 2 + 1];
      const length = Math.hypot(dx, dz) || 1;
      // 線段往右的法線 = (-dz, dx)
      this.wall(x0, z0, x1, z1, bottom, top, (-dz / length) * outward, (dx / length) * outward, color);
    }
  }

  /** 在斜坡上把折線切細（平地不切），回傳 [x0, z0, x1, z1, …] */
  densify(line) {
    const out = [];
    const { x, z, count } = line;
    out.push(x[0], z[0]);
    for (let i = 0; i < count - 1; i++) {
      const length = Math.hypot(x[i + 1] - x[i], z[i + 1] - z[i]);
      const pieces = length > this.maxSegment && !this.isFlat(x[i], z[i], x[i + 1], z[i + 1]) ? Math.ceil(length / this.maxSegment) : 1;
      for (let k = 1; k <= pieces; k++) out.push(x[i] + ((x[i + 1] - x[i]) * k) / pieces, z[i] + ((z[i + 1] - z[i]) * k) / pieces);
    }
    return out;
  }

  /**
   * 貼地的多邊形（可以有洞）：ring、holes 都是 [x0, z0, x1, z1, …]。
   * 斜坡上的大三角形會切小，才不會穿進山坡或浮在空中。
   */
  polygon(ring, holes, y, color = null, maxEdge = 10) {
    const contour = [];
    for (let i = 0; i < ring.length; i += 2) contour.push(new Vector2(ring[i], ring[i + 1]));
    const holePoints = holes.map((hole) => {
      const list = [];
      for (let i = 0; i < hole.length; i += 2) list.push(new Vector2(hole[i], hole[i + 1]));
      return list;
    });
    let faces;
    try {
      faces = ShapeUtils.triangulateShape(contour, holePoints);
    } catch {
      return;
    }
    const all = contour.concat(...holePoints);
    for (const [a, b, c] of faces) {
      this._drapeTriangle(all[a].x, all[a].y, all[b].x, all[b].y, all[c].x, all[c].y, y, color, maxEdge, 0);
    }
  }

  /** 凸多邊形（點的順序不限，會自己排序）：用中心點做扇形 */
  convexFan(points, y, color = null) {
    if (points.length < 3) return;
    let cx = 0;
    let cz = 0;
    for (const p of points) {
      cx += p[0];
      cz += p[1];
    }
    cx /= points.length;
    cz /= points.length;
    const sorted = points.slice().sort((p, q) => Math.atan2(p[1] - cz, p[0] - cx) - Math.atan2(q[1] - cz, q[0] - cx));
    for (let i = 0; i < sorted.length; i++) {
      const p = sorted[i];
      const q = sorted[(i + 1) % sorted.length];
      this._drapeTriangle(cx, cz, p[0], p[1], q[0], q[1], y, color, 10, 0);
    }
  }

  _drapeTriangle(ax, az, bx, bz, cx, cz, y, color, maxEdge, depth) {
    const longest = Math.max(Math.hypot(bx - ax, bz - az), Math.hypot(cx - bx, cz - bz), Math.hypot(ax - cx, az - cz));
    if (depth < 6 && longest > maxEdge) {
      const h = this.heightAt;
      const ha = h(ax, az);
      const hb = h(bx, bz);
      const hc = h(cx, cz);
      const flat = Math.abs(ha) + Math.abs(hb) + Math.abs(hc) + Math.abs(h((ax + bx + cx) / 3, (az + bz + cz) / 3)) < 0.01;
      if (!flat) {
        const abx = (ax + bx) / 2;
        const abz = (az + bz) / 2;
        const bcx = (bx + cx) / 2;
        const bcz = (bz + cz) / 2;
        const cax = (cx + ax) / 2;
        const caz = (cz + az) / 2;
        const d = depth + 1;
        this._drapeTriangle(ax, az, abx, abz, cax, caz, y, color, maxEdge, d);
        this._drapeTriangle(abx, abz, bx, bz, bcx, bcz, y, color, maxEdge, d);
        this._drapeTriangle(cax, caz, bcx, bcz, cx, cz, y, color, maxEdge, d);
        this._drapeTriangle(abx, abz, bcx, bcz, cax, caz, y, color, maxEdge, d);
        return;
      }
    }
    this.tri(this.vertex(ax, az, y, color), this.vertex(bx, bz, y, color), this.vertex(cx, cz, y, color));
  }

  build() {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(this.uvs, 2));
    if (this.colors) geometry.setAttribute('color', new Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** 折線第 k 個點的「往右」方向與斜接長度（轉角處兩邊的帶子才會接得剛好） */
function miterAt(pts, k) {
  const n = pts.length / 2;
  const x = pts[k * 2];
  const z = pts[k * 2 + 1];
  let ax = 0;
  let az = 0;
  let bx = 0;
  let bz = 0;
  if (k > 0) {
    const dx = x - pts[k * 2 - 2];
    const dz = z - pts[k * 2 - 1];
    const l = Math.hypot(dx, dz) || 1;
    ax = -dz / l;
    az = dx / l;
  }
  if (k < n - 1) {
    const dx = pts[k * 2 + 2] - x;
    const dz = pts[k * 2 + 3] - z;
    const l = Math.hypot(dx, dz) || 1;
    bx = -dz / l;
    bz = dx / l;
  }
  if (k === 0) return [bx, bz, 1];
  if (k === n - 1) return [ax, az, 1];
  let mx = ax + bx;
  let mz = az + bz;
  const ml = Math.hypot(mx, mz);
  if (ml < 1e-6) return [bx, bz, 1];
  mx /= ml;
  mz /= ml;
  const cos = mx * bx + mz * bz;
  return [mx, mz, Math.min(2.5, 1 / Math.max(cos, 0.4))];
}
