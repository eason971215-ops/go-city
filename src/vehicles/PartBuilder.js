import { BufferGeometry, Float32BufferAttribute, Matrix3, Vector3 } from 'three';
import { WHITE_UV } from './decals.js';

const _p = new Vector3();
const _n = new Vector3();
const _normalMatrix = new Matrix3();

/** 多邊形的法線（Newell 方法，點的順序是逆時針時朝向觀看者） */
function newell(points) {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let k = 0; k < points.length; k++) {
    const a = points[k];
    const b = points[(k + 1) % points.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return [nx, ny, nz];
}

function normalize(v) {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  v[0] /= length;
  v[1] /= length;
  v[2] /= length;
  return v;
}

/**
 * 組合車輛零件的工具：所有零件都放進同一份頂點資料（位置、法線、uv、頂點色），最後輸出一個幾何體。
 * 面的正反由呼叫時給的「朝外方向」決定，所以點的順序不用自己算。
 */
export class PartBuilder {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.colors = [];
    this.indices = [];
    this.count = 0;
  }

  get isEmpty() {
    return this.indices.length === 0;
  }

  vertex(p, n, uv, c) {
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    this.uvs.push(uv[0], uv[1]);
    this.colors.push(c[0], c[1], c[2]);
    return this.count++;
  }

  /** 平面多邊形（凸多邊形）；outward：這一面朝外的方向；uvs：每個點的貼圖座標（省略就是白色） */
  face(points, outward, color, uvs = null) {
    const n = newell(points);
    let pts = points;
    let uv = uvs;
    if (n[0] * outward[0] + n[1] * outward[1] + n[2] * outward[2] < 0) {
      pts = points.slice().reverse();
      uv = uvs ? uvs.slice().reverse() : null;
      n[0] = -n[0];
      n[1] = -n[1];
      n[2] = -n[2];
    }
    normalize(n);
    const base = this.count;
    for (let k = 0; k < pts.length; k++) this.vertex(pts[k], n, uv ? uv[k] : WHITE_UV, color);
    for (let k = 1; k < pts.length - 1; k++) this.indices.push(base, base + k, base + k + 1);
  }

  /** 雙面的薄片（兩面都看得到） */
  sheet(points, outward, color, uvs = null) {
    this.face(points, outward, color, uvs);
    this.face(points, [-outward[0], -outward[1], -outward[2]], color, uvs);
  }

  /** 平滑曲面的四邊形：每個頂點有自己的法線（正反面由法線決定） */
  smoothQuad(points, normals, color, uvs = null) {
    const g = newell(points);
    let ax = 0;
    let ay = 0;
    let az = 0;
    for (const n of normals) {
      ax += n[0];
      ay += n[1];
      az += n[2];
    }
    const flip = g[0] * ax + g[1] * ay + g[2] * az < 0;
    const base = this.count;
    for (let k = 0; k < 4; k++) this.vertex(points[k], normals[k], uvs ? uvs[k] : WHITE_UV, color);
    if (flip) this.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    else this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** 與座標軸對齊的方塊；skip：不畫的面（'top' 'bottom' 'left' 'right' 'front' 'back'，front 是 -Z） */
  box(x0, y0, z0, x1, y1, z1, color, skip = null) {
    const faces = [
      ['right', [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0]],
      ['left', [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0]],
      ['top', [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], [0, 1, 0]],
      ['bottom', [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]],
      ['back', [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]],
      ['front', [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], [0, 0, -1]],
    ];
    for (const [name, points, outward] of faces) {
      if (skip && skip.includes(name)) continue;
      this.face(points, outward, color);
    }
  }

  /** 任意方向的方塊：c 中心，ax / ay / az 三個「半邊長」向量（互相垂直） */
  obox(c, ax, ay, az, color, skip = null) {
    const corner = (sx, sy, sz) => [
      c[0] + sx * ax[0] + sy * ay[0] + sz * az[0],
      c[1] + sx * ax[1] + sy * ay[1] + sz * az[1],
      c[2] + sx * ax[2] + sy * ay[2] + sz * az[2],
    ];
    const neg = (v) => [-v[0], -v[1], -v[2]];
    const faces = [
      ['right', [corner(1, -1, -1), corner(1, 1, -1), corner(1, 1, 1), corner(1, -1, 1)], ax],
      ['left', [corner(-1, -1, -1), corner(-1, -1, 1), corner(-1, 1, 1), corner(-1, 1, -1)], neg(ax)],
      ['top', [corner(-1, 1, -1), corner(-1, 1, 1), corner(1, 1, 1), corner(1, 1, -1)], ay],
      ['bottom', [corner(-1, -1, -1), corner(1, -1, -1), corner(1, -1, 1), corner(-1, -1, 1)], neg(ay)],
      ['back', [corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1)], az],
      ['front', [corner(-1, -1, -1), corner(-1, 1, -1), corner(1, 1, -1), corner(1, -1, -1)], neg(az)],
    ];
    for (const [name, points, outward] of faces) {
      if (skip && skip.includes(name)) continue;
      this.face(points, outward, color);
    }
  }

  /** 連接兩點的方塊（例如支架、扶手）：thickness = [寬, 高]，up 決定「高」的方向 */
  beam(a, b, width, height, color, up = [0, 1, 0]) {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const length = Math.hypot(d[0], d[1], d[2]) || 1;
    const az = [d[0] / 2, d[1] / 2, d[2] / 2];
    const dir = [d[0] / length, d[1] / length, d[2] / length];
    // side = dir × up；真正的 up = side × dir
    let side = [dir[1] * up[2] - dir[2] * up[1], dir[2] * up[0] - dir[0] * up[2], dir[0] * up[1] - dir[1] * up[0]];
    if (Math.hypot(side[0], side[1], side[2]) < 1e-5) side = [1, 0, 0];
    normalize(side);
    const realUp = normalize([side[1] * dir[2] - side[2] * dir[1], side[2] * dir[0] - side[0] * dir[2], side[0] * dir[1] - side[1] * dir[0]]);
    const c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    this.obox(c, side.map((v) => (v * width) / 2), realUp.map((v) => (v * height) / 2), az, color);
  }

  /** 圓柱：c 中心，axis 方向（單位向量），radius 半徑（可以給 [底, 頂]），length 長度 */
  cylinder(c, axis, radius, length, segments, color, caps = true) {
    const [r0, r1] = Array.isArray(radius) ? radius : [radius, radius];
    const a = normalize([...axis]);
    const helper = Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = normalize([a[1] * helper[2] - a[2] * helper[1], a[2] * helper[0] - a[0] * helper[2], a[0] * helper[1] - a[1] * helper[0]]);
    const v = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]];
    const h = length / 2;
    const ring = (k, r, s) => {
      const t = (k / segments) * Math.PI * 2;
      const cx = Math.cos(t);
      const sy = Math.sin(t);
      return [c[0] + a[0] * s + (u[0] * cx + v[0] * sy) * r, c[1] + a[1] * s + (u[1] * cx + v[1] * sy) * r, c[2] + a[2] * s + (u[2] * cx + v[2] * sy) * r];
    };
    const radial = (k) => {
      const t = (k / segments) * Math.PI * 2;
      return [u[0] * Math.cos(t) + v[0] * Math.sin(t), u[1] * Math.cos(t) + v[1] * Math.sin(t), u[2] * Math.cos(t) + v[2] * Math.sin(t)];
    };
    for (let k = 0; k < segments; k++) {
      this.smoothQuad([ring(k, r0, -h), ring(k + 1, r0, -h), ring(k + 1, r1, h), ring(k, r1, h)], [radial(k), radial(k + 1), radial(k + 1), radial(k)], color);
    }
    if (caps) {
      const bottom = [];
      const top = [];
      for (let k = 0; k < segments; k++) {
        bottom.push(ring(k, r0, -h));
        top.push(ring(k, r1, h));
      }
      if (r0 > 0) this.face(bottom, [-a[0], -a[1], -a[2]], color);
      if (r1 > 0) this.face(top, a, color);
    }
  }

  /** 加入現成的 three.js 幾何體（例如球、膠囊），套用矩陣後塗上顏色 */
  addGeometry(geometry, matrix, color) {
    const source = geometry.index ? geometry : geometry;
    const position = source.attributes.position;
    const normal = source.attributes.normal;
    _normalMatrix.getNormalMatrix(matrix);
    const base = this.count;
    for (let i = 0; i < position.count; i++) {
      _p.fromBufferAttribute(position, i).applyMatrix4(matrix);
      _n.fromBufferAttribute(normal, i).applyMatrix3(_normalMatrix).normalize();
      this.vertex([_p.x, _p.y, _p.z], [_n.x, _n.y, _n.z], WHITE_UV, color);
    }
    if (source.index) {
      const index = source.index.array;
      for (let i = 0; i < index.length; i++) this.indices.push(base + index[i]);
    } else {
      for (let i = 0; i < position.count; i++) this.indices.push(base + i);
    }
  }

  append(other) {
    const base = this.count;
    this.positions.push(...other.positions);
    this.normals.push(...other.normals);
    this.uvs.push(...other.uvs);
    this.colors.push(...other.colors);
    for (const i of other.indices) this.indices.push(base + i);
    this.count += other.count;
  }

  build() {
    if (this.isEmpty) {
      // 空的零件：放一個看不到的小三角形，避免批次繪製時出錯
      const zero = [0, 0, 0];
      this.vertex(zero, [0, 1, 0], WHITE_UV, [0, 0, 0]);
      this.vertex(zero, [0, 1, 0], WHITE_UV, [0, 0, 0]);
      this.vertex(zero, [0, 1, 0], WHITE_UV, [0, 0, 0]);
      this.indices.push(0, 1, 2);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute('color', new Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/**
 * 放樣曲面：沿著 z 軸排一串斷面，把相鄰的斷面連成曲面（左右對稱，只要給右半邊）。
 *   stations：每一個斷面的 z（由小到大）
 *   section(z)：右半邊的斷面點 [[x, y, tag], ...]，從底部中線繞到頂部中線；每個斷面的點數要一樣
 *   classify(cell)：這一格要畫成什麼 → { builder, color } 或 null（不畫，例如車窗的洞）
 *       cell = { i 第幾段, j 第幾格, tag 這一格起點的標籤, z, y 這一格中心, side 1 右／-1 左 }
 *   crease：相鄰兩格的夾角超過這個角度（弧度）就當作稜線，不做平滑（例如輪拱邊緣、車身腰線）
 * 回傳每個斷面的點（車頭、車尾的封口用）。
 */
export function loft({ stations, section, classify, crease = 0.75 }) {
  const S = stations.length;
  const rings = stations.map((z) => section(z));
  const K = rings[0].length;
  const Q = K - 1;
  const P = (i, j) => [rings[i][j][0], rings[i][j][1], stations[i]];

  // 1) 每一格的法線：用斷面的中心高度判斷哪邊是外面
  let cy = 0;
  for (const ring of rings) for (const p of ring) cy += p[1];
  cy /= S * K;
  const qn = new Float32Array((S - 1) * Q * 3);
  const valid = new Uint8Array((S - 1) * Q);
  let orient = 0;
  for (let i = 0; i < S - 1; i++) {
    for (let j = 0; j < Q; j++) {
      const a = P(i, j);
      const b = P(i + 1, j);
      const c = P(i + 1, j + 1);
      const d = P(i, j + 1);
      const e = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const f = [d[0] - b[0], d[1] - b[1], d[2] - b[2]];
      const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
      const length = Math.hypot(n[0], n[1], n[2]);
      if (length < 1e-9) continue; // 退化成線的格子（例如車窗收合成一條線的地方）
      const q = i * Q + j;
      valid[q] = 1;
      qn[q * 3] = n[0] / length;
      qn[q * 3 + 1] = n[1] / length;
      qn[q * 3 + 2] = n[2] / length;
      const mx = (a[0] + b[0] + c[0] + d[0]) / 4;
      const my = (a[1] + b[1] + c[1] + d[1]) / 4;
      orient += n[0] * mx + n[1] * (my - cy);
    }
  }
  if (orient < 0) for (let k = 0; k < qn.length; k++) qn[k] = -qn[k];

  // 2) 頂點法線：只和夾角小於 crease 的相鄰格子平均
  const cosCrease = Math.cos(crease);
  const vertexNormal = (ii, jj, q) => {
    const rx = qn[q * 3];
    const ry = qn[q * 3 + 1];
    const rz = qn[q * 3 + 2];
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (const [qi, qj] of [[ii - 1, jj - 1], [ii - 1, jj], [ii, jj - 1], [ii, jj]]) {
      if (qi < 0 || qj < 0 || qi >= S - 1 || qj >= Q) continue;
      const o = qi * Q + qj;
      if (!valid[o]) continue;
      const ox = qn[o * 3];
      const oy = qn[o * 3 + 1];
      const oz = qn[o * 3 + 2];
      if (ox * rx + oy * ry + oz * rz < cosCrease) continue;
      nx += ox;
      ny += oy;
      nz += oz;
    }
    // 中線上的點：法線不能有 x 分量，左右兩半才會平滑地接在一起
    if (Math.abs(rings[ii][jj][0]) < 1e-6) nx = 0;
    const length = Math.hypot(nx, ny, nz);
    return length > 1e-6 ? [nx / length, ny / length, nz / length] : [rx, ry, rz];
  };

  // 3) 輸出每一格（右邊一次、鏡射到左邊一次）
  const cell = { i: 0, j: 0, tag: '', z: 0, y: 0, side: 1 };
  for (let i = 0; i < S - 1; i++) {
    for (let j = 0; j < Q; j++) {
      const q = i * Q + j;
      if (!valid[q]) continue;
      const corners = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
      const pts = corners.map(([ii, jj]) => P(ii, jj));
      const ns = corners.map(([ii, jj]) => vertexNormal(ii, jj, q));
      cell.i = i;
      cell.j = j;
      cell.tag = rings[i][j][2];
      cell.z = (stations[i] + stations[i + 1]) / 2;
      cell.y = (pts[0][1] + pts[1][1] + pts[2][1] + pts[3][1]) / 4;
      for (const side of [1, -1]) {
        cell.side = side;
        const target = classify(cell);
        if (!target) continue;
        target.builder.smoothQuad(
          pts.map((p) => [p[0] * side, p[1], p[2]]),
          ns.map((n) => [n[0] * side, n[1], n[2]]),
          target.color,
        );
      }
    }
  }
  return rings;
}

/** 右半邊的斷面 → 完整的封口多邊形（車頭、車尾那一面） */
export function fullOutline(ring, z) {
  const right = ring.map(([x, y]) => [x, y, z]);
  const left = ring
    .slice(1, -1)
    .reverse()
    .map(([x, y]) => [-x, y, z]);
  return [...right, ...left];
}

/** 把凸多邊形切成 y0～y1 之間的一段（例如公車車頭分成保險桿、車頭板、擋風玻璃） */
export function clipPolygonY(polygon, y0, y1) {
  const clip = (points, inside, yLine) => {
    const out = [];
    for (let k = 0; k < points.length; k++) {
      const a = points[k];
      const b = points[(k + 1) % points.length];
      const inA = inside(a);
      const inB = inside(b);
      if (inA) out.push(a);
      if (inA !== inB) {
        const t = (yLine - a[1]) / (b[1] - a[1]);
        out.push([a[0] + (b[0] - a[0]) * t, yLine, a[2] + (b[2] - a[2]) * t]);
      }
    }
    return out;
  };
  const lower = clip(polygon, (p) => p[1] >= y0, y0);
  return lower.length < 3 ? [] : clip(lower, (p) => p[1] <= y1, y1);
}
