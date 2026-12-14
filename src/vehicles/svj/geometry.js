import { BufferGeometry, Float32BufferAttribute, Matrix3, Matrix4, Quaternion, Vector3 } from 'three';

/**
 * 超跑模型用的幾何工具。
 *
 * MeshBuilder：把零件依「材質」分組收集起來（位置、法線、貼圖座標），最後每種材質輸出一個幾何體，
 * 整台車只有二、三十個網格（draw call 少，效能好）。
 *
 * loftPanel：沿著 z 軸（車頭 → 車尾）排一串斷面，連成平滑的曲面；
 * 標記為「稜線」的列與斷面會分開法線，做出跑車銳利的摺線。
 */

const _p = new Vector3();
const _n = new Vector3();
const _nm = new Matrix3();
const _m = new Matrix4();
const _q = new Quaternion();
const _s = new Vector3();

export const v3 = (x, y, z) => [x, y, z];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a) => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a) => {
  const l = length(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const mirrorX = (p) => [-p[0], p[1], p[2]];

/**
 * 單調三次曲線內插（不會在關鍵點之間過衝）：points = [[x, y], ...]（x 遞增）
 * 回傳 f(x)；超出範圍時取端點值。
 */
export function curve(points) {
  const n = points.length;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const d = new Array(n - 1);
  for (let k = 0; k < n - 1; k++) d[k] = (ys[k + 1] - ys[k]) / (xs[k + 1] - xs[k]);
  const m = new Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let k = 1; k < n - 1; k++) m[k] = d[k - 1] * d[k] <= 0 ? 0 : (d[k - 1] + d[k]) / 2;
  for (let k = 0; k < n - 1; k++) {
    if (d[k] === 0) {
      m[k] = 0;
      m[k + 1] = 0;
      continue;
    }
    const a = m[k] / d[k];
    const b = m[k + 1] / d[k];
    const h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[k] = t * a * d[k];
      m[k + 1] = t * b * d[k];
    }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let k = 0;
    while (k < n - 2 && x > xs[k + 1]) k++;
    const h = xs[k + 1] - xs[k];
    const t = (x - xs[k]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[k] + (t3 - 2 * t2 + t) * h * m[k] + (-2 * t3 + 3 * t2) * ys[k + 1] + (t3 - t2) * h * m[k + 1];
  };
}

export const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Catmull-Rom 曲線上的一點（2D 或 3D 都可以） */
function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return p1.map((_, k) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3));
}

/**
 * 把關鍵點細分成平滑的點列：稜線（crease）上的點不平滑（相鄰兩段各自是平滑曲線）。
 * 回傳 { points, band }：band[k] = 第 k 個點所在的原本那一段（給分類用）
 */
export function subdivide(keys, creases, sub) {
  const points = [];
  const band = [];
  const R = keys.length;
  for (let k = 0; k < R - 1; k++) {
    const prev = k > 0 && !creases.has(k) ? keys[k - 1] : keys[k];
    const next = k + 2 < R && !creases.has(k + 1) ? keys[k + 2] : keys[k + 1];
    const flat = Math.abs(keys[k][0] - keys[k + 1][0]) + Math.abs(keys[k][1] - keys[k + 1][1]) < 1e-6;
    for (let s = 0; s < sub; s++) {
      points.push(flat ? keys[k].slice() : catmull(prev, keys[k], keys[k + 1], next, s / sub));
      band.push(k);
    }
  }
  points.push(keys[R - 1]);
  band.push(R - 1);
  return { points, band };
}

// ---------------------------------------------------------------------------

class Group {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.indices = [];
    this.count = 0;
  }

  vertex(p, n, uv) {
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    this.uvs.push(uv[0], uv[1]);
    return this.count++;
  }
}

export class MeshBuilder {
  constructor() {
    this.groups = new Map();
  }

  group(key) {
    let g = this.groups.get(key);
    if (!g) {
      g = new Group();
      this.groups.set(key, g);
    }
    return g;
  }

  /** 三角形（頂點逆時針＝朝向觀看者），法線、uv 各自給 */
  tri(key, a, b, c, na, nb, nc, ua = [0, 0], ub = [1, 0], uc = [0, 1]) {
    const g = this.group(key);
    const i = g.vertex(a, na, ua);
    g.vertex(b, nb, ub);
    g.vertex(c, nc, uc);
    g.indices.push(i, i + 1, i + 2);
  }

  /**
   * 平面多邊形（凸的）：outward 指定朝外的方向（點的順序不用管）。
   * uv：平面投影（每 uvScale 公尺重複一次），也可以直接給每個點的 uv。
   */
  polygon(key, points, outward, { uvs = null, uvScale = 1 } = {}) {
    let n = [0, 0, 0];
    for (let k = 0; k < points.length; k++) {
      const a = points[k];
      const b = points[(k + 1) % points.length];
      n[0] += (a[1] - b[1]) * (a[2] + b[2]);
      n[1] += (a[2] - b[2]) * (a[0] + b[0]);
      n[2] += (a[0] - b[0]) * (a[1] + b[1]);
    }
    let pts = points;
    let uv = uvs;
    if (dot(n, outward) < 0) {
      pts = points.slice().reverse();
      uv = uvs ? uvs.slice().reverse() : null;
      n = scale(n, -1);
    }
    n = normalize(n);
    if (!uv) uv = planarUv(pts, n, uvScale);
    const g = this.group(key);
    const base = g.count;
    for (let k = 0; k < pts.length; k++) g.vertex(pts[k], n, uv[k]);
    for (let k = 1; k < pts.length - 1; k++) g.indices.push(base, base + k, base + k + 1);
  }

  /** 四邊形，四個點各自的法線（平滑曲面用）；朝外的方向由法線決定 */
  smoothQuad(key, pts, normals, uvs) {
    const a = sub(pts[1], pts[0]);
    const b = sub(pts[2], pts[0]);
    const face = cross(a, b);
    const avg = normals.reduce((s, n) => add(s, n), [0, 0, 0]);
    const g = this.group(key);
    const base = g.count;
    for (let k = 0; k < 4; k++) g.vertex(pts[k], normals[k], uvs ? uvs[k] : [0, 0]);
    if (dot(face, avg) >= 0) g.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else g.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }

  /** 任意方向的方塊：c 中心、ax / ay / az 三個互相垂直的「半邊長」向量；skip 不畫的面 */
  obox(key, c, ax, ay, az, { skip = null, uvScale = 1 } = {}) {
    const corner = (sx, sy, sz) => [
      c[0] + sx * ax[0] + sy * ay[0] + sz * az[0],
      c[1] + sx * ax[1] + sy * ay[1] + sz * az[1],
      c[2] + sx * ax[2] + sy * ay[2] + sz * az[2],
    ];
    const faces = [
      ['right', [corner(1, -1, -1), corner(1, 1, -1), corner(1, 1, 1), corner(1, -1, 1)], ax],
      ['left', [corner(-1, -1, -1), corner(-1, -1, 1), corner(-1, 1, 1), corner(-1, 1, -1)], scale(ax, -1)],
      ['top', [corner(-1, 1, -1), corner(-1, 1, 1), corner(1, 1, 1), corner(1, 1, -1)], ay],
      ['bottom', [corner(-1, -1, -1), corner(1, -1, -1), corner(1, -1, 1), corner(-1, -1, 1)], scale(ay, -1)],
      ['back', [corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1)], az],
      ['front', [corner(-1, -1, -1), corner(-1, 1, -1), corner(1, 1, -1), corner(1, -1, -1)], scale(az, -1)],
    ];
    for (const [name, points, outward] of faces) {
      if (skip && skip.includes(name)) continue;
      this.polygon(key, points, outward, { uvScale });
    }
  }

  /** 與座標軸對齊的方塊 */
  box(key, x0, y0, z0, x1, y1, z1, options) {
    this.obox(key, [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2], [(x1 - x0) / 2, 0, 0], [0, (y1 - y0) / 2, 0], [0, 0, (z1 - z0) / 2], options);
  }

  /** 連接兩點的方塊（支架、桿子）：寬 width、高 height，up 決定「高」的方向 */
  beam(key, a, b, width, height, up = [0, 1, 0], options) {
    const d = sub(b, a);
    const dir = normalize(d);
    let side = cross(dir, up);
    if (length(side) < 1e-5) side = [1, 0, 0];
    side = normalize(side);
    const realUp = normalize(cross(side, dir));
    this.obox(key, lerp3(a, b, 0.5), scale(side, width / 2), scale(realUp, height / 2), scale(d, 0.5), options);
  }

  /**
   * 加入現成的 three.js 幾何體（圓柱、圓環、車床曲面…），套用矩陣。
   * 矩陣是鏡射（行列式 < 0）時自動把三角形反過來；flip＝把整個物體裡外翻轉（從裡面看，例如排氣管內壁）
   */
  geometry(key, geometry, matrix = null, { flip = false } = {}) {
    const g = this.group(key);
    const position = geometry.attributes.position;
    const normal = geometry.attributes.normal;
    const uv = geometry.attributes.uv;
    const m = matrix ?? _m.identity();
    _nm.getNormalMatrix(m);
    const reverse = (m.determinant() < 0) !== flip;
    const base = g.count;
    for (let i = 0; i < position.count; i++) {
      _p.fromBufferAttribute(position, i).applyMatrix4(m);
      _n.fromBufferAttribute(normal, i).applyMatrix3(_nm).normalize();
      if (flip) _n.negate();
      g.vertex([_p.x, _p.y, _p.z], [_n.x, _n.y, _n.z], uv ? [uv.getX(i), uv.getY(i)] : [0, 0]);
    }
    const index = geometry.index ? geometry.index.array : null;
    const count = index ? index.length : position.count;
    for (let i = 0; i < count; i += 3) {
      const a = index ? index[i] : i;
      const b = index ? index[i + 1] : i + 1;
      const c = index ? index[i + 2] : i + 2;
      if (reverse) g.indices.push(base + a, base + c, base + b);
      else g.indices.push(base + a, base + b, base + c);
    }
  }

  /** 方便的寫法：位置、旋轉（尤拉角 YXZ 以外用 quaternion）、縮放 */
  place(key, geometry, position, quaternion = null, scaleV = null, options) {
    _m.compose(_p.set(...position), quaternion ?? _q.identity(), scaleV ? _s.set(...scaleV) : _s.set(1, 1, 1));
    this.geometry(key, geometry, _m, options);
  }

  /** 同一群組複製一份到左邊（x 取負值，三角形方向反過來） */
  mirrorGroup(key, fromIndex = 0) {
    const g = this.group(key);
    const startVertex = fromIndex;
    const vertexCount = g.count;
    const indexCount = g.indices.length;
    const firstIndex = g.indices.findIndex((i) => i >= startVertex);
    for (let v = startVertex; v < vertexCount; v++) {
      g.vertex(
        [-g.positions[v * 3], g.positions[v * 3 + 1], g.positions[v * 3 + 2]],
        [-g.normals[v * 3], g.normals[v * 3 + 1], g.normals[v * 3 + 2]],
        [g.uvs[v * 2], g.uvs[v * 2 + 1]],
      );
    }
    const offset = vertexCount - startVertex;
    for (let i = firstIndex < 0 ? indexCount : firstIndex; i < indexCount; i += 3) {
      g.indices.push(g.indices[i] + offset, g.indices[i + 2] + offset, g.indices[i + 1] + offset);
    }
  }

  /** 記下目前每個群組的頂點數（之後用 mirrorSince 只鏡射後來加的） */
  mark() {
    const marks = new Map();
    for (const [key, g] of this.groups) marks.set(key, g.count);
    return marks;
  }

  /** 把 mark() 之後新增的所有零件鏡射到左邊 */
  mirrorSince(marks) {
    for (const [key, g] of this.groups) {
      const from = marks.get(key) ?? 0;
      if (g.count > from) this.mirrorGroup(key, from);
    }
  }

  /** 把 fromKey 群組（從第 fromIndex 個頂點開始）鏡射一份到 toKey 群組（左右方向燈用不同的材質） */
  mirrorInto(fromKey, toKey, fromIndex = 0) {
    const g = this.group(fromKey);
    const t = this.group(toKey);
    const base = t.count;
    for (let v = fromIndex; v < g.count; v++) {
      t.vertex([-g.positions[v * 3], g.positions[v * 3 + 1], g.positions[v * 3 + 2]], [-g.normals[v * 3], g.normals[v * 3 + 1], g.normals[v * 3 + 2]], [g.uvs[v * 2], g.uvs[v * 2 + 1]]);
    }
    for (let i = 0; i < g.indices.length; i += 3) {
      if (g.indices[i] < fromIndex) continue;
      t.indices.push(g.indices[i] - fromIndex + base, g.indices[i + 2] - fromIndex + base, g.indices[i + 1] - fromIndex + base);
    }
  }

  /** 輸出：材質名稱 → BufferGeometry */
  build() {
    const out = new Map();
    for (const [key, g] of this.groups) {
      if (g.indices.length === 0) continue;
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new Float32BufferAttribute(g.positions, 3));
      geometry.setAttribute('normal', new Float32BufferAttribute(g.normals, 3));
      geometry.setAttribute('uv', new Float32BufferAttribute(g.uvs, 2));
      geometry.setIndex(g.indices);
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      out.set(key, geometry);
    }
    return out;
  }
}

/** 平面多邊形的 uv：投影到多邊形所在的平面 */
function planarUv(points, n, uvScale) {
  const helper = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize(cross(helper, n));
  const v = cross(n, u);
  return points.map((p) => [dot(p, u) / uvScale, dot(p, v) / uvScale]);
}

// ---------------------------------------------------------------------------

/**
 * 放樣曲面（左右對稱）。
 *   stations          斷面的 z（由小到大）
 *   creaseStations    哪些斷面是稜線（索引）：前後兩邊的法線分開
 *   section(z, i)     右半邊的關鍵點 [[x, y], ...]（每個斷面的點數一樣）
 *   creaseRows        哪些關鍵點是稜線（索引）
 *   sub               每一段關鍵點之間再細分幾份（平滑曲面）
 *   classify(cell)    這一格用哪個材質（null 不畫；也可以回傳陣列＝同一格畫在好幾個材質裡）
 *                     cell = { i, j, band, z, y, x, side }
 *   mirror            是否鏡射到左邊（預設是）
 *   uvScale           貼圖座標每幾公尺重複一次
 * 同一塊平滑曲面裡的格子共用頂點（頂點數只有四分之一）。
 * 回傳 { rings, bands }：每個斷面細分後的點
 */
export function loftPanel(builder, { stations, creaseStations = new Set(), section, creaseRows = new Set(), normalCreaseRows = null, sub = 3, classify, mirror = true, uvScale = 1, displace = null }) {
  const S = stations.length;
  const rings = [];
  const depths = [];
  let bands = null;
  for (let i = 0; i < S; i++) {
    const keys = section(stations[i], i);
    const { points, band } = subdivide(keys, creaseRows, sub);
    const dep = new Float32Array(points.length);
    if (displace) {
      // 細分之後再把點往內推（側面進氣口）：邊緣的解析度是細分後的每一列，而不是關鍵點
      for (let j = 0; j < points.length; j++) {
        const d = displace(stations[i], points[j][0], points[j][1]);
        if (d > 0) {
          points[j] = [points[j][0] - d, points[j][1]];
          dep[j] = d;
        }
      }
    }
    rings.push(points);
    depths.push(dep);
    bands = band;
  }
  const K = rings[0].length;
  const rowCrease = new Set([...(normalCreaseRows ?? creaseRows)].map((k) => k * sub));
  const arc = rings.map((ring) => {
    const out = [0];
    for (let j = 1; j < K; j++) out.push(out[j - 1] + Math.hypot(ring[j][0] - ring[j - 1][0], ring[j][1] - ring[j - 1][1]));
    return out;
  });
  const P = (i, j) => [rings[i][j][0], rings[i][j][1], stations[i]];
  const quadNormal = (i, j) => {
    const e1 = sub3(P(i + 1, j + 1), P(i, j));
    const e2 = sub3(P(i + 1, j), P(i, j + 1));
    return cross(e1, e2);
  };

  const iCuts = [0, ...[...creaseStations].filter((i) => i > 0 && i < S - 1).sort((a, b) => a - b), S - 1];
  const jCuts = [0, ...[...rowCrease].filter((j) => j > 0 && j < K - 1).sort((a, b) => a - b), K - 1];
  const cell = { i: 0, j: 0, band: 0, z: 0, y: 0, x: 0, side: 1, dmin: 0, dmax: 0 };

  for (let a = 0; a < iCuts.length - 1; a++) {
    for (let b = 0; b < jCuts.length - 1; b++) {
      const i0 = iCuts[a];
      const i1 = iCuts[a + 1];
      const j0 = jCuts[b];
      const j1 = jCuts[b + 1];
      const nj = j1 - j0 + 1;
      const normals = new Array((i1 - i0 + 1) * nj).fill(null).map(() => [0, 0, 0]);
      for (let i = i0; i < i1; i++) {
        for (let j = j0; j < j1; j++) {
          const n = quadNormal(i, j);
          for (const [di, dj] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
            const k = (i + di - i0) * nj + (j + dj - j0);
            normals[k] = add(normals[k], n);
          }
        }
      }
      const cache = new Map();
      const vertex = (key, side, i, j) => {
        const id = `${key}|${side}|${i}|${j}`;
        let v = cache.get(id);
        if (v === undefined) {
          const p = P(i, j);
          const raw = normals[(i - i0) * nj + (j - j0)];
          const l = length(raw);
          const n = l > 1e-12 ? [raw[0] / l, raw[1] / l, raw[2] / l] : [0, 1, 0];
          v = builder.group(key).vertex([p[0] * side, p[1], p[2]], [n[0] * side, n[1], n[2]], [stations[i] / uvScale, arc[i][j] / uvScale]);
          cache.set(id, v);
        }
        return v;
      };
      for (let i = i0; i < i1; i++) {
        for (let j = j0; j < j1; j++) {
          if (length(quadNormal(i, j)) < 1e-9) continue; // 退化的格子（輪拱把好幾列壓在一起的地方）
          const p0 = P(i, j);
          const p1 = P(i + 1, j);
          const p2 = P(i + 1, j + 1);
          const p3 = P(i, j + 1);
          cell.i = i;
          cell.j = j;
          cell.band = bands[j];
          cell.z = (p0[2] + p1[2]) / 2;
          cell.y = (p0[1] + p1[1] + p2[1] + p3[1]) / 4;
          cell.x = (p0[0] + p1[0] + p2[0] + p3[0]) / 4;
          const d0 = depths[i][j];
          const d1 = depths[i + 1][j];
          const d2 = depths[i + 1][j + 1];
          const d3 = depths[i][j + 1];
          cell.dmin = Math.min(d0, d1, d2, d3);
          cell.dmax = Math.max(d0, d1, d2, d3);
          for (const side of mirror ? [1, -1] : [1]) {
            cell.side = side;
            const result = classify(cell);
            if (!result) continue;
            for (const key of Array.isArray(result) ? result : [result]) {
              const g = builder.group(key);
              const A = vertex(key, side, i, j);
              const B = vertex(key, side, i + 1, j);
              const C = vertex(key, side, i + 1, j + 1);
              const D = vertex(key, side, i, j + 1);
              if (side > 0) g.indices.push(A, C, B, A, D, C);
              else g.indices.push(A, B, C, A, C, D);
            }
          }
        }
      }
    }
  }
  return { rings, bands };
}

const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/**
 * 在斷面上取一點：u 是「關鍵點索引」（可以有小數，例如 7.5＝第 7 和第 8 點中間），
 * 用和放樣一樣的曲線計算，所以點會落在曲面上。
 */
export function evalSection(keys, creaseRows, u) {
  const R = keys.length;
  const k = Math.min(R - 2, Math.max(0, Math.floor(u)));
  const t = Math.min(1, Math.max(0, u - k));
  if (Math.abs(keys[k][0] - keys[k + 1][0]) + Math.abs(keys[k][1] - keys[k + 1][1]) < 1e-6) return keys[k].slice();
  const prev = k > 0 && !creaseRows.has(k) ? keys[k - 1] : keys[k];
  const next = k + 2 < R && !creaseRows.has(k + 1) ? keys[k + 2] : keys[k + 1];
  return catmull(prev, keys[k], keys[k + 1], next, t);
}

/** 在斷面上找高度 y 的那一點的 x（從外側往上找第一個） */
export function ringXAt(ring, y) {
  for (let j = 0; j < ring.length - 1; j++) {
    const [x0, y0] = ring[j];
    const [x1, y1] = ring[j + 1];
    if ((y0 - y) * (y1 - y) <= 0 && y0 !== y1) return x0 + ((x1 - x0) * (y - y0)) / (y1 - y0);
  }
  return null;
}

/**
 * 任意形狀的格狀曲面：grid[i][j] 是 3D 點（i 沿著路徑、j 橫跨斷面）。
 *   outward(i, j, n)   決定法線方向是否要反過來（回傳 true＝用算出來的方向）；預設不檢查
 *   creaseI / creaseJ  哪些列／行是稜線（法線分開）
 *   classify(cell)     cell = { i, j }，回傳材質名稱（或 null 不畫、或陣列）
 *   flip               整片翻面
 *   uv(i, j)           自訂貼圖座標（預設用弧長，單位公尺）
 */
export function gridSurface(builder, grid, { creaseI = new Set(), creaseJ = new Set(), classify, flip = false, uv = null, uvScale = 1 }) {
  const I = grid.length;
  const J = grid[0].length;
  const quadNormal = (i, j) => {
    const e1 = sub(grid[i + 1][j + 1], grid[i][j]);
    const e2 = sub(grid[i + 1][j], grid[i][j + 1]);
    const n = cross(e1, e2);
    return flip ? scale(n, -1) : n;
  };
  // 弧長（貼圖座標）
  const ua = grid.map(() => new Float32Array(J));
  const va = grid.map(() => new Float32Array(J));
  for (let j = 0; j < J; j++) for (let i = 1; i < I; i++) ua[i][j] = ua[i - 1][j] + length(sub(grid[i][j], grid[i - 1][j]));
  for (let i = 0; i < I; i++) for (let j = 1; j < J; j++) va[i][j] = va[i][j - 1] + length(sub(grid[i][j], grid[i][j - 1]));
  const iCuts = [0, ...[...creaseI].filter((i) => i > 0 && i < I - 1).sort((a, b) => a - b), I - 1];
  const jCuts = [0, ...[...creaseJ].filter((j) => j > 0 && j < J - 1).sort((a, b) => a - b), J - 1];
  const cell = { i: 0, j: 0 };
  for (let a = 0; a < iCuts.length - 1; a++) {
    for (let b = 0; b < jCuts.length - 1; b++) {
      const i0 = iCuts[a];
      const i1 = iCuts[a + 1];
      const j0 = jCuts[b];
      const j1 = jCuts[b + 1];
      const nj = j1 - j0 + 1;
      const normals = new Array((i1 - i0 + 1) * nj).fill(null).map(() => [0, 0, 0]);
      for (let i = i0; i < i1; i++) {
        for (let j = j0; j < j1; j++) {
          const n = quadNormal(i, j);
          for (const [di, dj] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
            const k = (i + di - i0) * nj + (j + dj - j0);
            normals[k] = add(normals[k], n);
          }
        }
      }
      const cache = new Map();
      const vertex = (key, i, j) => {
        const id = `${key}|${i}|${j}`;
        let v = cache.get(id);
        if (v === undefined) {
          const raw = normals[(i - i0) * nj + (j - j0)];
          const l = length(raw);
          const n = l > 1e-12 ? [raw[0] / l, raw[1] / l, raw[2] / l] : [0, 1, 0];
          v = builder.group(key).vertex(grid[i][j], n, uv ? uv(i, j) : [ua[i][j] / uvScale, va[i][j] / uvScale]);
          cache.set(id, v);
        }
        return v;
      };
      for (let i = i0; i < i1; i++) {
        for (let j = j0; j < j1; j++) {
          if (length(quadNormal(i, j)) < 1e-10) continue;
          cell.i = i;
          cell.j = j;
          const result = classify ? classify(cell) : 'default';
          if (!result) continue;
          for (const key of Array.isArray(result) ? result : [result]) {
            const g = builder.group(key);
            const A = vertex(key, i, j);
            const B = vertex(key, i + 1, j);
            const C = vertex(key, i + 1, j + 1);
            const D = vertex(key, i, j + 1);
            if (!flip) g.indices.push(A, C, B, A, D, C);
            else g.indices.push(A, B, C, A, C, D);
          }
        }
      }
    }
  }
}
