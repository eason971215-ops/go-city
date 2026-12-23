import { BufferGeometry, Color, Float32BufferAttribute, Matrix4, Quaternion, Vector3 } from 'three';

/**
 * [人物細緻] 人物的身體零件：頭、頭髮、上衣、外套、手、腿、鞋子，全部用程式算出圓滑的曲面。
 *
 * 玩家、店員、客人（CharacterModel，detail 1：細）和路人（PedestrianCrowd，detail 0：省效能）共用這一份。
 * 座標和關節：面向 -Z、右手在 +X；torso／頭的原點在骨盆，肩膀 y 0.49，頭的中心 y 0.75；
 * 手臂、腿的零件原點在關節，往 -Y 長；手肘 -0.29、膝蓋 -0.42、鞋底 -0.46。
 *
 * 每個頂點記著要用哪個顏色：mask (1,0) 主色、(0,1) 副色、(0,0) 固定的顏色（眼白、鞋底…），
 * color 是乘上去的明暗。CharacterModel 用 bake() 直接算好顏色；路人在顯示卡上算（每個人自己的顏色）。
 * 臉的 region 記著五官，morphFace() 依照臉型參數移動頂點（路人在顯示卡上用一樣的公式，見 FACE_GLSL）。
 */

const TAU = Math.PI * 2;
const { sin, cos, abs, max, min, PI, hypot, exp, sign, sqrt, pow } = Math;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp01 = (t) => max(0, min(1, t));
const ss = (a, b, t) => {
  const k = clamp01((t - a) / (b - a));
  return k * k * (3 - 2 * k);
};
const gauss = (t) => exp(-t * t);

const _c = new Color();
const rgb = (hex) => _c.set(hex).toArray();
const MAIN = (s = 1) => ({ m: [1, 0], c: [s, s, s] });
const ALT = (s = 1) => ({ m: [0, 1], c: [s, s, s] });
const FIX = (hex) => ({ m: [0, 0], c: rgb(hex) });
const TINT = (r, g, b) => ({ m: [1, 0], c: [r, g, b] }); // 主色再染一點別的顏色（嘴唇、耳朵裡面）

/** 五官的編號（region） */
export const R = { body: 0, nose: 1, eye: 2, brow: 3, mouth: 4, ear: 5, jaw: 6 };

/** 照著一串 [t, 值, 值…] 平滑內插 */
function curve(keys) {
  return (t) => {
    const n = keys.length;
    if (t <= keys[0][0]) return keys[0].slice(1);
    if (t >= keys[n - 1][0]) return keys[n - 1].slice(1);
    let k = 0;
    while (t > keys[k + 1][0]) k++;
    const a = keys[max(0, k - 1)];
    const b = keys[k];
    const c = keys[k + 1];
    const d = keys[min(n - 1, k + 2)];
    const h = c[0] - b[0];
    const u = (t - b[0]) / h;
    return b.slice(1).map((v, i) => {
      const j = i + 1;
      const m0 = ((c[j] - a[j]) / (c[0] - a[0])) * h;
      const m1 = ((d[j] - b[j]) / (d[0] - b[0])) * h;
      const u2 = u * u;
      const u3 = u2 * u;
      return (2 * u3 - 3 * u2 + 1) * v + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * c[j] + (u3 - u2) * m1;
    });
  };
}

const range = (a, b, n) => Array.from({ length: n + 1 }, (_, k) => a + ((b - a) * k) / n);

/** 組零件：頂點位置、法線、明暗、顏色編號、五官編號 */
class Builder {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.col = [];
    this.mask = [];
    this.reg = [];
    this.idx = [];
    this.region = R.body;
  }

  _vertex(p, n, paint) {
    this.pos.push(p[0], p[1], p[2]);
    this.nor.push(n[0], n[1], n[2]);
    this.col.push(...paint.c);
    this.mask.push(...paint.m);
    this.reg.push(this.region);
    return this.reg.length - 1;
  }

  /** 三角形，正面朝法線那一邊 */
  _tri(a, b, c) {
    const P = this.pos;
    const N = this.nor;
    const ux = P[b * 3] - P[a * 3];
    const uy = P[b * 3 + 1] - P[a * 3 + 1];
    const uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3];
    const vy = P[c * 3 + 1] - P[a * 3 + 1];
    const vz = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    if (nx * nx + ny * ny + nz * nz < 1e-18) return;
    const d = nx * (N[a * 3] + N[b * 3] + N[c * 3]) + ny * (N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1]) + nz * (N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2]);
    if (d >= 0) this.idx.push(a, b, c);
    else this.idx.push(a, c, b);
  }

  /**
   * 曲面：us × vs 的格子，fn(u, v) 回傳位置；法線用微小的差距算（朝外，flip 反過來）。
   * paint：一種顏色，或 (u, v) => 顏色；bands：在這些 v 換顏色（那一圈的頂點各放一份，邊緣才銳利）
   */
  surface(us, vs, fn, paint, { flip = false, bands = null } = {}) {
    const at = typeof paint === 'function' ? paint : () => paint;
    const eu = (us[us.length - 1] - us[0]) * 1e-3;
    const v0 = vs[0];
    const v1 = vs[vs.length - 1];
    const ev = (v1 - v0) * 1e-3;
    const inside = (v) => max(min(v0, v1), min(max(v0, v1), v));
    const normal = (u, v) => {
      for (const vv of [v, v + (abs(v - v0) < abs(v - v1) ? 8 : -8) * ev]) {
        const a = fn(u - eu, vv);
        const b = fn(u + eu, vv);
        const c = fn(u, inside(vv - ev)); // 不要算到曲面外面去
        const d = fn(u, inside(vv + ev));
        const ax = b[0] - a[0];
        const ay = b[1] - a[1];
        const az = b[2] - a[2];
        const bx = d[0] - c[0];
        const by = d[1] - c[1];
        const bz = d[2] - c[2];
        let nx = by * az - bz * ay;
        let ny = bz * ax - bx * az;
        let nz = bx * ay - by * ax;
        const l = hypot(nx, ny, nz);
        if (l < 1e-13) continue;
        const s = (flip ? -1 : 1) / l;
        nx *= s;
        ny *= s;
        nz *= s;
        return [nx, ny, nz];
      }
      return [0, flip ? -1 : 1, 0];
    };
    const rows = [];
    vs.forEach((v, j) => {
      const row = (shade) => us.map((u) => this._vertex(fn(u, v), normal(u, v), at(u, shade)));
      if (bands && j > 0 && j < vs.length - 1 && bands.some((b) => abs(b - v) < 1e-6)) rows.push([row((vs[j - 1] + v) / 2), row((v + vs[j + 1]) / 2)]);
      else {
        const r = row(v);
        rows.push([r, r]);
      }
    });
    for (let j = 0; j < vs.length - 1; j++) {
      const a = rows[j][1];
      const b = rows[j + 1][0];
      for (let i = 0; i < us.length - 1; i++) {
        this._tri(a[i], a[i + 1], b[i + 1]);
        this._tri(a[i], b[i + 1], b[i]);
      }
    }
    return this;
  }

  /** 一圈一圈疊起來的形狀：shape(y) → { rx, rz, x, z, p }；a = 0 是正面（-Z） */
  loft(ys, shape, paint, { seg = 16, from = 0, to = TAU, warp = null, bands = null, flip = false } = {}) {
    const fn = (a, y) => {
      const { rx, rz, x = 0, z = 0, p = 2 } = shape(y);
      const s = sin(a);
      const c = cos(a);
      const e = 2 / p;
      const q = [x + sign(s) * pow(abs(s), e) * rx, y, z - sign(c) * pow(abs(c), e) * rz];
      return warp ? warp(q, a, y) : q;
    };
    return this.surface(range(from, to, seg), ys, fn, paint, { bands, flip: ys[0] < ys[ys.length - 1] ? flip : !flip });
  }

  ellipsoid(c, r, paint, { seg = 12, rows = 8, from = 0, to = PI, rot = null, a0 = 0, a1 = TAU } = {}) {
    const q = rot ? new Quaternion(...rot) : null;
    const v = new Vector3();
    const fn = (a, t) => {
      v.set(sin(t) * sin(a) * r[0], cos(t) * r[1], -sin(t) * cos(a) * r[2]);
      if (q) v.applyQuaternion(q);
      return [c[0] + v.x, c[1] + v.y, c[2] + v.z];
    };
    return this.surface(range(a0, a1, seg), range(from, to, rows), fn, paint, { flip: true });
  }

  /** 沿著一串點的管子（手指、繩子、眉毛、馬尾）：radii 每個點的半徑或 [寬, 厚]；兩頭是圓的 */
  tube(points, radii, paint, { seg = 8, up = [0, 0, 1], caps = true } = {}) {
    const P = points.map((p) => new Vector3(...p));
    const n = P.length;
    const T = P.map((_, i) => new Vector3().subVectors(P[min(n - 1, i + 1)], P[max(0, i - 1)]).normalize());
    const U = new Vector3(...up);
    const frame = T.map((t) => {
      const side = new Vector3().crossVectors(t, U);
      if (side.lengthSq() < 1e-6) side.crossVectors(t, new Vector3(1, 0, 0));
      side.normalize();
      return [side, new Vector3().crossVectors(side, t)];
    });
    const rad = (i) => {
      const r = Array.isArray(radii) ? radii[i] : radii;
      return Array.isArray(r) ? r : [r, r];
    };
    // 每一圈：[中心, 半徑倍數, 用第幾個點的方向]
    const rings = [];
    const round = seg > 5 ? [0, 0.4, 0.8] : [0]; // 省效能的版本：尖尖的就好
    if (caps) for (const k of round) rings.push([0, sin((k * PI) / 2), -cos((k * PI) / 2)]);
    for (let i = 0; i < n; i++) rings.push([i, 1, 0]);
    if (caps) for (const k of [...round].reverse()) rings.push([n - 1, sin((k * PI) / 2), cos((k * PI) / 2)]);
    let prev = null;
    for (const [i, k, off] of rings) {
      const [w, h] = rad(i);
      const [side, top] = frame[i];
      const r = min(w, h);
      const row = [];
      for (let j = 0; j <= seg; j++) {
        const a = (j / seg) * TAU;
        const s = sin(a);
        const c = cos(a);
        const nx = side.x * c * h + top.x * s * w;
        const ny = side.y * c * h + top.y * s * w;
        const nz = side.z * c * h + top.z * s * w;
        const l = hypot(nx, ny, nz) || 1;
        const t = T[i];
        row.push(
          this._vertex(
            [P[i].x + (side.x * c * w + top.x * s * h) * k + t.x * off * r, P[i].y + (side.y * c * w + top.y * s * h) * k + t.y * off * r, P[i].z + (side.z * c * w + top.z * s * h) * k + t.z * off * r],
            [(nx / l) * k + t.x * off, (ny / l) * k + t.y * off, (nz / l) * k + t.z * off],
            paint,
          ),
        );
      }
      if (prev) for (let j = 0; j < seg; j++) {
        this._tri(prev[j], prev[j + 1], row[j + 1]);
        this._tri(prev[j], row[j + 1], row[j]);
      }
      prev = row;
    }
    return this;
  }

  /** 圓角盒子（背包、口袋、皮帶頭） */
  box(c, s, paint, { p = 5, seg = 12, rot = null } = {}) {
    const [hx, hy, hz] = s.map((v) => v / 2);
    const q = rot ? new Quaternion(...rot) : null;
    const v = new Vector3();
    const e = 2 / p;
    const se = (t) => sign(t) * pow(abs(t), e);
    const fn = (a, t) => {
      const k = pow(sin(t), e);
      v.set(k * se(sin(a)) * hx, se(cos(t)) * hy, -k * se(cos(a)) * hz);
      if (q) v.applyQuaternion(q);
      return [c[0] + v.x, c[1] + v.y, c[2] + v.z];
    };
    const rows = seg > 12 ? [0, 0.12, 0.35, 0.7, 1.1, PI / 2, PI - 1.1, PI - 0.7, PI - 0.35, PI - 0.12, PI] : [0, 0.2, 0.7, PI - 0.7, PI - 0.2, PI];
    return this.surface(range(0, TAU, seg), rows, fn, paint, { flip: true });
  }

  /** 平面小圓片（虹膜、瞳孔、鈕扣）：朝 -Z */
  disc(c, r, paint, seg = 12, ry = r) {
    const mid = this._vertex(c, [0, 0, -1], paint);
    let first = null;
    let prev = null;
    for (let j = 0; j < seg; j++) {
      const a = (j / seg) * TAU;
      const v = this._vertex([c[0] + cos(a) * r, c[1] + sin(a) * ry, c[2] + 0.0012], [cos(a) * 0.35, sin(a) * 0.35, -0.94], paint);
      if (prev !== null) this._tri(mid, prev, v);
      else first = v;
      prev = v;
    }
    this._tri(mid, prev, first);
    return this;
  }

  build() {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new Float32BufferAttribute(this.col, 3));
    g.setAttribute('mask', new Float32BufferAttribute(this.mask, 2));
    g.setAttribute('region', new Float32BufferAttribute(this.reg, 1));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

// ---------------------------------------------------------------------------
// 頭和臉

const EYE = { x: 0.033, y: 0.763, z: -0.0705, r: 0.0152 };

/** 頭的表面：d 是從頭中心出去的方向（單位向量） */
function skull(dx, dy, dz) {
  const low = ss(0.1, -0.9, dy);
  const front = max(0, -dz);
  let x = dx * 0.0815 * (1 + 0.05 * low * (1 - low) * 4 - 0.17 * low * low) * (1 + 0.03 * gauss((dy + 0.12) / 0.25));
  const y = 0.754 + dy * (dy > 0 ? 0.113 : 0.106);
  let z = dz < 0 ? dz * 0.093 : dz * 0.106 * (1 - 0.3 * low) * (1 + 0.05 * gauss((dy - 0.2) / 0.5));
  z += 0.004 - 0.016 * low * front;
  if (dz < 0) {
    const ex = abs(x) - EYE.x;
    z += 0.0085 * gauss(ex / 0.021) * gauss((y - EYE.y) / 0.0145) * front; // 眼窩
    z -= 0.004 * gauss((abs(x) - 0.042) / 0.02) * gauss((y - 0.733) / 0.018); // 臉頰
    z -= 0.0035 * gauss(x / 0.055) * gauss((y - 0.795) / 0.012); // 眉骨
    z -= 0.005 * gauss(x / 0.024) * gauss((y - 0.656) / 0.013); // 下巴
  }
  return [x, y, z];
}

const skullAt = (a, t, grow = 0) => {
  const dx = sin(t) * sin(a);
  const dy = cos(t);
  const dz = -sin(t) * cos(a);
  const p = skull(dx, dy, dz);
  return grow ? [p[0] + dx * grow, p[1] + dy * grow, p[2] + dz * grow] : p;
};

/** 高度 y 是從頭頂往下幾度 */
const polar = (y) => Math.acos(max(-1, min(1, (y - 0.754) / (y > 0.754 ? 0.113 : 0.106))));

/** 臉在 (x, y) 的表面 z（貼五官用） */
function faceZ(x, y) {
  const dx = x / 0.08;
  const dy = (y - 0.754) / (y > 0.754 ? 0.113 : 0.106);
  return skull(dx, dy, -sqrt(max(0.05, 1 - dx * dx - dy * dy)))[2];
}

function headGeometry(detail) {
  const b = new Builder();
  const hi = detail > 0;
  // 臉的正面格子比較密
  const half = hi ? 22 : 8;
  const us = range(-1, 1, half * 2).map((u) => PI * (0.62 * u + 0.38 * u * u * u));
  b.region = R.jaw;
  b.surface(us, range(0, PI, hi ? 30 : 11), (a, t) => skullAt(a, t), (a, t) => {
    const p = skullAt(a, t);
    const blush = cos(a) > 0 ? 0.09 * gauss((abs(p[0]) - 0.046) / 0.016) * gauss((p[1] - 0.728) / 0.015) : 0;
    return TINT(1, 1 - blush, 1 - blush);
  }, { flip: true });
  // 脖子
  b.region = R.body;
  b.loft([0.5, 0.55, 0.6, 0.65, 0.7], (y) => ({ rx: lerp(0.066, 0.0525, ss(0.5, 0.62, y)), rz: lerp(0.064, 0.055, ss(0.5, 0.62, y)), z: lerp(0.008, 0.018, ss(0.5, 0.7, y)) }), MAIN(0.95), { seg: hi ? 20 : 9 });

  for (const s of [-1, 1]) {
    const ex = s * EYE.x;
    // 眼睛：眼白、虹膜、瞳孔、反光、上眼皮、睫毛
    b.region = R.eye;
    b.ellipsoid([ex, EYE.y, EYE.z], [EYE.r * 0.97, EYE.r * 0.66, EYE.r], FIX('#f3efe9'), { seg: hi ? 16 : 7, rows: hi ? 10 : 4, rot: [0, -s * 0.13, 0, 0.9915] });
    const zf = EYE.z - EYE.r;
    b.disc([ex - s * 0.0008, EYE.y, zf - 0.0004], 0.0074, FIX('#4a2f1e'), hi ? 18 : 8, 0.0078);
    b.disc([ex - s * 0.0008, EYE.y, zf - 0.0011], 0.0036, FIX('#0c0a0a'), hi ? 12 : 6);
    if (hi) b.disc([ex - s * 0.0008 + 0.0022, EYE.y + 0.0026, zf - 0.0018], 0.0014, FIX('#ffffff'), 8);
    const lid = range(-1, 1, hi ? 8 : 4);
    const arc = (h, out) => lid.map((k) => [ex + k * EYE.r * 1.06, EYE.y + h * (1 - k * k) - 0.0015 * k * k + 0.0012 * k * s, EYE.z - sqrt(max(0, 1 - k * k * 0.92)) * EYE.r * out + s * k * 0.0046]);
    b.tube(arc(0.0102, 0.94), lid.map((k) => [0.003 * (1 - 0.4 * k * k), 0.0026]), TINT(0.95, 0.87, 0.85), { seg: hi ? 8 : 4 });
    b.tube(arc(0.0078, 1.03), 0.0013, FIX('#1a1412'), { seg: hi ? 6 : 3 });
    if (hi) b.tube(arc(-0.0098, 0.92), lid.map((k) => [0.0019 * (1 - 0.4 * k * k), 0.0018]), TINT(0.96, 0.9, 0.88), { seg: 8 });
    // 眉毛（副色＝髮色）
    b.region = R.brow;
    const brow = range(0, 1, hi ? 7 : 3).map((k) => {
      const x = s * lerp(0.014, 0.053, k);
      const y = 0.7865 + 0.0055 * sin(k * 2.3) - 0.003 * k;
      return [x, y, faceZ(x, y) - 0.0012];
    });
    b.tube(brow, range(0, 1, hi ? 7 : 3).map((k) => [0.0026, 0.0042 * (1 - 0.6 * k)]), ALT(0.9), { seg: hi ? 8 : 4 });
    // 耳朵
    b.region = R.ear;
    b.ellipsoid([s * 0.0865, 0.752, 0.012], [0.0085, 0.0275, 0.0165], MAIN(0.98), { seg: hi ? 14 : 7, rows: hi ? 10 : 5, rot: [0.1, -s * 0.18, 0, 0.98] });
    if (hi) b.ellipsoid([s * 0.0915, 0.754, 0.008], [0.0045, 0.017, 0.0085], TINT(0.82, 0.68, 0.64), { seg: 10, rows: 8, rot: [0.1, -s * 0.18, 0, 0.98] });
  }
  // 鼻子：鼻樑＋鼻頭＋鼻翼
  b.region = R.nose;
  const ny = range(0, 1, hi ? 10 : 4);
  b.surface(range(-1, 1, hi ? 16 : 6), ny, (u, t) => {
    const y = lerp(0.778, 0.7225, t);
    const w = lerp(0.0135, 0.0215, t * t) * (1 - 0.25 * ss(0.88, 1, t));
    const out = lerp(0.0005, 0.0195, pow(t, 1.3)) * (1 - 0.7 * ss(0.86, 1, t));
    const x = u * w;
    return [x, y, faceZ(x, y) + 0.0012 - (out + 0.0012) * (gauss(u * 1.75) - 0.047) * 1.049];
  }, MAIN(1.0), { flip: true });
  b.ellipsoid([0, 0.7298, faceZ(0, 0.73) - 0.0062], [0.0098, 0.0078, 0.0116], MAIN(1), { seg: hi ? 16 : 6, rows: hi ? 12 : 4 });
  if (hi) for (const s of [-1, 1]) {
    b.ellipsoid([s * 0.0092, 0.728, faceZ(0.011, 0.7285) - 0.001], [0.0056, 0.0058, 0.0095], MAIN(0.985), { seg: 12, rows: 10 });
    b.ellipsoid([s * 0.0062, 0.7218, faceZ(0, 0.722) - 0.0075], [0.0026, 0.0012, 0.0034], TINT(0.4, 0.25, 0.23), { seg: 8, rows: 6 });
  }
  // 嘴巴：上唇、下唇、中間的線
  b.region = R.mouth;
  const mk = range(-1, 1, hi ? 10 : 4);
  const lip = (dy, out) => mk.map((k) => {
    const x = k * 0.0235;
    const y = 0.7 + dy * (1 - k * k) + 0.0022 * k * k;
    return [x, y, faceZ(x, y) - out * (1 - k * k * 0.8)];
  });
  b.tube(lip(0.003, 0.0012), mk.map((k) => [0.0034 * (1 - 0.7 * k * k), 0.003]), TINT(0.83, 0.5, 0.52), { seg: hi ? 8 : 4 });
  b.tube(lip(-0.0036, 0.0014), mk.map((k) => [0.0042 * (1 - 0.7 * k * k), 0.0034]), TINT(0.9, 0.57, 0.58), { seg: hi ? 8 : 4 });
  b.tube(lip(0, 0.0035), 0.0008, TINT(0.42, 0.24, 0.24), { seg: 4 });
  return b.build();
}

/** 眨眼用的眼皮（平常不畫；眨眼的那一下出現） */
function lidsGeometry() {
  const b = new Builder();
  b.region = R.eye;
  for (const s of [-1, 1]) b.ellipsoid([s * EYE.x, EYE.y, EYE.z - 0.0006], [EYE.r * 1.02, EYE.r * 0.74, EYE.r * 1.1], TINT(0.95, 0.89, 0.87), { seg: 16, rows: 10, rot: [0, -s * 0.13, 0, 0.9915] });
  return b.build();
}

/**
 * 依照臉型移動頂點（x, y, z 是頭的座標）。
 * a：[下巴寬, 下巴長, 鼻子寬, 鼻子高]、b：[眼睛大小, 眼距, 眉毛高低, 嘴巴寬]，都是 0 附近的小數
 */
export function morphFace(p, region, a, b) {
  let [x, y, z] = p;
  const s = x < 0 ? -1 : 1;
  const low = 1 - ss(0.665, 0.745, y);
  if (region === R.jaw) {
    x *= 1 + a[0] * low;
    y -= a[1] * low * (1 - ss(-0.02, 0.05, z));
  } else if (region === R.nose) {
    x *= 1 + a[2];
    z = -0.083 + (z + 0.083) * (1 + a[3]);
    y = 0.775 + (y - 0.775) * (1 + a[3] * 0.35);
  } else if (region === R.eye) {
    const c = s * EYE.x;
    x = c + (x - c) * (1 + b[0]) + s * b[1];
    y = EYE.y + (y - EYE.y) * (1 + b[0]);
  } else if (region === R.brow) {
    x += s * b[1];
    y += b[2];
  } else if (region === R.mouth) {
    x *= 1 + b[3];
    y -= a[1] * 0.45;
  }
  return [x, y, z];
}

/** 和 morphFace 一樣的公式（路人的頂點著色器） */
export const FACE_GLSL = /* glsl */ `
{
  float s = transformed.x < 0.0 ? -1.0 : 1.0;
  float low = 1.0 - smoothstep(0.665, 0.745, transformed.y);
  if (region > 5.5) {
    transformed.x *= 1.0 + faceA.x * low;
    transformed.y -= faceA.y * low * (1.0 - smoothstep(-0.02, 0.05, transformed.z));
  } else if (region > 4.5) {
  } else if (region > 3.5) {
    transformed.x *= 1.0 + faceB.w;
    transformed.y -= faceA.y * 0.45;
  } else if (region > 2.5) {
    transformed.x += s * faceB.y;
    transformed.y += faceB.z;
  } else if (region > 1.5) {
    float c = s * ${EYE.x.toFixed(4)};
    transformed.x = c + (transformed.x - c) * (1.0 + faceB.x) + s * faceB.y;
    transformed.y = ${EYE.y.toFixed(4)} + (transformed.y - ${EYE.y.toFixed(4)}) * (1.0 + faceB.x);
  } else if (region > 0.5) {
    transformed.x *= 1.0 + faceA.z;
    transformed.z = -0.083 + (transformed.z + 0.083) * (1.0 + faceA.w);
    transformed.y = 0.775 + (transformed.y - 0.775) * (1.0 + faceA.w * 0.35);
  }
}
`;

// ---------------------------------------------------------------------------
// 頭髮：從頭頂的髮旋長到髮際線；每種髮型決定髮際線的高度、頭髮的厚度、披下來的部分

/** 髮際線的高度（a 方位角 0 正面、±π 後面） */
function hairline(a, { front = 0.822, side = 0.775, burn = 0.742, back = 0.69 }) {
  const t = abs(((a + PI * 3) % TAU) - PI); // 0 正面～π 後面
  if (t < 0.8) return lerp(front, front - 0.004, t / 0.8);
  if (t < 1.18) return lerp(front - 0.004, side, ss(0.8, 1.18, t));
  if (t < 1.42) return lerp(side, burn, ss(1.18, 1.34, t));
  if (t < 1.95) return lerp(burn, 0.752, ss(1.42, 1.62, t));
  return lerp(0.752, back, ss(1.95, 2.5, t));
}

/** 一束一束的感覺：方位角方向的細紋 */
const strands = (a, t, n, amp) => amp * (sin(a * n + t * 3) * 0.6 + sin(a * n * 1.9 + 1.3 - t * 5) * 0.4);

function hairCap(b, detail, line, thick, { shade = 0.1, n = 17, amp = 0.0022 } = {}) {
  const hi = detail > 0;
  const fn = (a, k) => {
    const y = hairline(a, line) + (line.jag ?? 0.0035) * (abs(sin(a * 11.3 + 0.6)) - 0.5) * (1 + 0.6 * sin(a * 5));
    const end = polar(y);
    const t = k * end;
    const edge = 1 - ss(0.86, 1, k);
    const t0 = abs(((a + PI * 3) % TAU) - PI);
    const temple = 1 - 0.85 * gauss((t0 - 1.24) / 0.24) * ss(0.4, 0.75, k); // 太陽穴、鬢角貼著頭
    const g = thick(a, k) * temple * (0.25 + 0.75 * edge) + strands(a, k, n, hi ? amp : amp * 0.7) * ss(0.05, 0.3, k) * edge;
    return skullAt(a, t, max(0.0016, g + 0.002));
  };
  b.surface(range(-PI, PI, hi ? 72 : 22), range(0, 1, hi ? 18 : 7), fn, (a, k) => MAIN(1 + strands(a, k, n * 1.7, shade) - 0.12 * k), { flip: true });
}

/** 披下來的頭髮：從耳朵上面往下到 yEnd，正面空出 open（弧度）；wave 波浪 */
function hairCurtain(b, detail, { open = 1.05, y0 = 0.8, yEnd = 0.6, out = 0.012, flare = 0, wave = 0, tip = 0.5 }) {
  const hi = detail > 0;
  const outer = (a, k) => {
    const y = lerp(y0, yEnd + 0.012 * sin(a * 9), k);
    const top = lerp(0.8, 1, ss(0, 0.32, k)); // 上緣收進頭髮裡面
    const rx = (0.086 + out) * top + flare * k + wave * sin(k * 9 + a * 2) * k;
    const rz = (0.1 + out) * top + flare * k * 0.6 + wave * cos(k * 8) * k;
    const g = strands(a, k, 14, 0.0022);
    return [sin(a) * (rx + g), y, 0.012 - cos(a) * (rz + g) + (y < 0.62 ? 0.012 * (0.62 - y) * 10 : 0)];
  };
  const us = range(open, TAU - open, hi ? 48 : 16);
  const vs = range(0, 1, hi ? 14 : 5);
  const paint = (a, k) => MAIN(1 + strands(a, k, 25, 0.1) - 0.1 * k);
  b.surface(us, vs, outer, paint, { flip: true });
  // 裡面那一層（從前面看得到）
  b.surface(us, vs, (a, k) => {
    const p = outer(a, k);
    const s = 1 - (0.014 * (1 - tip * k)) / 0.1;
    return [p[0] * s, p[1], 0.012 + (p[2] - 0.012) * s];
  }, MAIN(0.7));
  // 前緣封起來
  for (const a of [open, TAU - open]) {
    b.surface([0, 1], vs, (u, k) => {
      const p = outer(a, k);
      const s = 1 - (u * 0.014) / 0.1;
      return [p[0] * s, p[1], 0.012 + (p[2] - 0.012) * s];
    }, MAIN(0.9), { flip: a > PI });
  }
}

const HAIR = {
  /** 清爽短髮 */
  short: (b, d) => hairCap(b, d, { front: 0.826, jag: 0.008 }, (a, k) => 0.005 + 0.019 * ss(0.95, 0.35, k * (0.75 + 0.45 * abs(sin(a)))) + 0.009 * max(0, cos(a)) * gauss((k - 0.72) / 0.25) - 0.004 * gauss((sin(a) + 0.35) / 0.16) * ss(0.75, 0.3, k), { amp: 0.0032, n: 15 }),
  /** 平頭 */
  buzz: (b, d) => hairCap(b, d, { front: 0.83 }, () => 0.0028, { amp: 0.0004, shade: 0.05 }),
  /** 旁分 */
  part: (b, d) => hairCap(b, d, { front: 0.818 }, (a, k) => 0.007 + 0.018 * ss(-0.3, 0.8, sin(a) + 0.5 * cos(a)) * gauss((k - 0.42) / 0.36) + 0.004 * cos(a) - 0.008 * gauss((sin(a) + 0.42) / 0.12) * ss(0.7, 0.2, k)),
  /** 瀏海（蓋住額頭） */
  fringe: (b, d) => hairCap(b, d, { front: 0.8, side: 0.774, jag: 0.012 }, (a, k) => 0.011 + 0.007 * gauss((k - 0.5) / 0.4) + 0.006 * max(0, cos(a)) * k),
  /** 蘑菇頭 */
  bowl: (b, d) => hairCap(b, d, { front: 0.8, side: 0.782, burn: 0.738, back: 0.705 }, (a, k) => 0.012 + 0.017 * ss(0.2, 0.75, k), { amp: 0.0015 }),
  /** 刺刺的短髮 */
  spiky: (b, d) => {
    hairCap(b, d, { front: 0.826 }, (a, k) => 0.009 + 0.004 * ss(0.8, 0.2, k), { amp: 0.004, n: 13 });
    const rings = d > 0 ? [[0.12, 5], [0.38, 11], [0.68, 15], [0.98, 17]] : [[0.2, 5], [0.62, 9]];
    for (const [t, n] of rings) for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + t * 4;
      if (t > 0.9 && cos(a) > 0.75) continue;
      const p = skullAt(a, t, 0.004);
      const q = skullAt(a + 0.12 * sin(i * 7), t * 0.86, 0.034 + 0.006 * sin(i * 5));
      b.tube([p, [lerp(p[0], q[0], 0.55), lerp(p[1], q[1], 0.55), lerp(p[2], q[2], 0.55) - 0.002], q], [0.014, 0.009, 0.001], MAIN(0.94 + 0.08 * sin(i * 3)), { seg: d > 0 ? 7 : 4, caps: false });
    }
  },
  /** 捲髮 */
  curly: (b, d) => {
    hairCap(b, d, { front: 0.812 }, () => 0.014, { amp: 0.002 });
    const n = d > 0 ? 170 : 34;
    for (let i = 0; i < n; i++) {
      const t = Math.acos(1 - (i + 0.5) / n * 1.25);
      const a = i * 2.39996;
      const p = skullAt(a, t, 0.0105 + 0.003 * sin(i * 2.3));
      if (p[1] < hairline(a, { front: 0.812 }) + 0.006) continue;
      const r = (d > 0 ? 0.0145 : 0.024) + 0.003 * sin(i * 3.1);
      b.ellipsoid(p, [r, r, r], MAIN(0.94 + 0.08 * sin(i * 1.7)), { seg: d > 0 ? 8 : 5, rows: d > 0 ? 6 : 3 });
    }
  },
  /** 蓬鬆的大捲髮 */
  puff: (b, d) => hairCap(b, d, { front: 0.815, side: 0.785, burn: 0.752 }, (a, k) => 0.045 * (1 - 0.4 * pow(k, 6)) * (1 - 0.35 * max(0, cos(a)) * k) + 0.003 * sin(a * 13 + k * 21) * sin(k * 17), { amp: 0.004, n: 21 }),
  /** 往後梳的油頭 */
  slick: (b, d) => hairCap(b, d, { front: 0.827, side: 0.785 }, (a, k) => 0.009 + 0.017 * gauss((k - 0.7) / 0.35) * max(0, cos(a)) + 0.004 * max(0, -cos(a)), { amp: 0.0016, n: 23 }),
  /** 兩側剃短、上面留長 */
  undercut: (b, d) => hairCap(b, d, { front: 0.822 }, (a, k) => 0.003 + 0.026 * ss(0.62, 0.42, k + 0.35 * abs(sin(a)) - 0.25 * max(0, cos(a)))),
  /** 頭頂禿、旁邊一圈（年紀大的人） */
  balding: (b, d) => {
    const hi = d > 0;
    b.surface(range(0.95, TAU - 0.95, hi ? 48 : 16), range(0, 1, hi ? 8 : 4), (a, k) => {
      const lo = polar(hairline(a, {}));
      const up = polar(lerp(0.8, 0.812, ss(1.2, 2.4, min(a, TAU - a))));
      return skullAt(a, lerp(up, lo, k), 0.0015 + 0.009 * sin(PI * min(1, k * 1.15)) + strands(a, k, 17, 0.001));
    }, (a, k) => MAIN(1 + strands(a, k, 29, 0.1)), { flip: true });
  },
  /** 鮑伯頭 */
  bob: (b, d) => {
    hairCap(b, d, { front: 0.812, side: 0.79, burn: 0.77 }, (a, k) => 0.014 + 0.005 * k);
    hairCurtain(b, d, { open: 1.02, yEnd: 0.662, out: 0.009, flare: 0.008 });
  },
  /** 有瀏海的鮑伯頭 */
  bobFringe: (b, d) => {
    hairCap(b, d, { front: 0.796, side: 0.785, burn: 0.77 }, (a, k) => 0.015 + 0.005 * k);
    hairCurtain(b, d, { open: 0.95, yEnd: 0.675, out: 0.011, flare: 0.002 });
  },
  /** 長直髮 */
  long: (b, d) => {
    hairCap(b, d, { front: 0.815, side: 0.79, burn: 0.77 }, (a, k) => 0.013 + 0.004 * k);
    hairCurtain(b, d, { open: 1.15, yEnd: 0.5, out: 0.008, flare: 0.006 });
  },
  /** 長捲髮 */
  wavy: (b, d) => {
    hairCap(b, d, { front: 0.812, side: 0.79, burn: 0.77 }, (a, k) => 0.016 + 0.006 * k, { amp: 0.003 });
    hairCurtain(b, d, { open: 1.0, yEnd: 0.52, out: 0.013, flare: 0.02, wave: 0.009 });
  },
  /** 馬尾 */
  pony: (b, d) => {
    hairCap(b, d, { front: 0.824, side: 0.785 }, () => 0.0085, { amp: 0.0014, n: 25 });
    b.tube([[0, 0.8, 0.112], [0, 0.805, 0.128]], 0.013, FIX('#b8323a'), { seg: d > 0 ? 12 : 6 });
    b.tube([[0, 0.805, 0.122], [0, 0.808, 0.148], [0, 0.775, 0.166], [0, 0.71, 0.165], [0, 0.64, 0.155], [0, 0.59, 0.15]], [0.012, 0.022, 0.026, 0.025, 0.018, 0.005], MAIN(0.95), { seg: d > 0 ? 14 : 7 });
  },
  /** 丸子頭 */
  bun: (b, d) => {
    hairCap(b, d, { front: 0.824, side: 0.785 }, () => 0.009, { amp: 0.0014, n: 25 });
    b.ellipsoid([0, 0.888, 0.045], [0.04, 0.034, 0.04], (a, t) => MAIN(1 + 0.12 * sin(a * 6 + t * 5)), { seg: d > 0 ? 20 : 9, rows: d > 0 ? 14 : 6 });
    b.tube(range(0, TAU, d > 0 ? 16 : 8).map((a) => [0.026 * sin(a), 0.862, 0.042 - 0.026 * cos(a)]), 0.0055, FIX('#2a2a2e'), { seg: 6, caps: false });
  },
  /** 低髮髻 */
  lowbun: (b, d) => {
    hairCap(b, d, { front: 0.82, side: 0.78 }, (a, k) => 0.01 + 0.004 * max(0, sin(a)), { amp: 0.0016 });
    b.ellipsoid([0, 0.715, 0.12], [0.038, 0.032, 0.03], (a, t) => MAIN(1 + 0.12 * sin(a * 5 + t * 6)), { seg: d > 0 ? 20 : 9, rows: d > 0 ? 14 : 6 });
  },
  /** 兩條辮子 */
  braids: (b, d) => {
    hairCap(b, d, { front: 0.812, side: 0.785 }, () => 0.011);
    for (const s of [-1, 1]) {
      const pts = [];
      const r = [];
      const n = d > 0 ? 17 : 8;
      for (let i = 0; i <= n; i++) {
        const k = i / n;
        pts.push([s * (0.078 + 0.018 * sin(k * PI)), lerp(0.72, 0.52, k), lerp(0.045, -0.05, ss(0.2, 0.9, k)) - (k > 0.4 ? 0.045 * ss(0.4, 1, k) : 0)]);
        r.push(lerp(0.016, 0.009, k) * (1 + 0.22 * sin(k * PI * 9)));
      }
      b.tube(pts, r, MAIN(0.96), { seg: d > 0 ? 10 : 5 });
      b.ellipsoid(pts[n], [0.01, 0.007, 0.01], FIX('#d94f70'), { seg: 8, rows: 6 });
    }
  },
};
export const HAIR_IDS = Object.keys(HAIR);

/** 鬍子（主色＝髮色） */
const BEARD = {
  /** 鬍渣：貼著下巴薄薄一層 */
  goatee: (b, d) => {
    b.surface(range(-0.42, 0.42, d > 0 ? 16 : 6), range(0, 1, d > 0 ? 8 : 4), (a, k) => skullAt(a, lerp(2.08, 2.75, k), 0.0012 + 0.0075 * sin(PI * k) * cos(a * 2.6)), (a, k) => MAIN(0.95 + strands(a, k, 40, 0.12)), { flip: true });
    moustache(b, d, 0.8);
  },
  full: (b, d) => {
    b.surface(range(-1.42, 1.42, d > 0 ? 44 : 14), range(0, 1, d > 0 ? 9 : 4), (a, k) => {
      const top = lerp(2.05, 1.52, ss(0.42, 1.3, abs(a)));
      return skullAt(a, lerp(top, 2.72, k), 0.001 + 0.0105 * pow(sin(PI * min(1, k * 0.92 + 0.08)), 0.7) * (1 - 0.6 * ss(1, 1.42, abs(a))));
    }, (a, k) => MAIN(0.95 + strands(a, k, 38, 0.12)), { flip: true });
    moustache(b, d, 1);
  },
  moustache: (b, d) => moustache(b, d, 1.05),
};
export const BEARD_IDS = Object.keys(BEARD);

function moustache(b, d, size) {
  for (const s of [-1, 1]) {
    const pts = range(0, 1, d > 0 ? 6 : 3).map((k) => {
      const x = s * lerp(0.001, 0.027 * size, k);
      const y = lerp(0.7125, 0.703, k * k);
      return [x, y, faceZ(x, y) - 0.002];
    });
    b.tube(pts, pts.map((_, i) => [0.0042 * (1 - (0.75 * i) / (pts.length - 1)), 0.0052 * (1 - (0.7 * i) / (pts.length - 1))]), MAIN(0.9), { seg: d > 0 ? 8 : 4 });
  }
}

// ---------------------------------------------------------------------------
// 戴在頭上的東西

function glassesGeometry(d) {
  const b = new Builder();
  const hi = d > 0;
  for (const s of [-1, 1]) {
    const ring = range(0, TAU, hi ? 24 : 10).map((a) => [s * EYE.x + cos(a) * 0.0205, EYE.y - 0.001 + sin(a) * 0.0165, -0.0945 + 0.35 * abs(s * EYE.x + cos(a) * 0.0205) * abs(s * EYE.x + cos(a) * 0.0205) * 6]);
    b.tube(ring, 0.0016, MAIN(), { seg: hi ? 6 : 3, caps: false });
    b.tube([[s * 0.0535, EYE.y + 0.003, -0.0885], [s * 0.078, EYE.y + 0.003, -0.05], [s * 0.0895, EYE.y + 0.002, 0.004], [s * 0.0885, EYE.y - 0.014, 0.022]], 0.0016, MAIN(), { seg: hi ? 6 : 3 });
  }
  b.tube([[-0.0135, EYE.y + 0.002, -0.0935], [0, EYE.y + 0.005, -0.0975], [0.0135, EYE.y + 0.002, -0.0935]], 0.0016, MAIN(), { seg: hi ? 6 : 3 });
  return b.build();
}

/** 口罩：包住鼻子到下巴，中間凸起來，兩邊的耳帶 */
function maskGeometry(d) {
  const b = new Builder();
  const hi = d > 0;
  b.surface(range(-1.22, 1.22, hi ? 30 : 12), range(0, 1, hi ? 14 : 5), (a, k) => {
    const t = lerp(1.46 + 0.1 * abs(a), 2.62 - 0.22 * abs(a), k);
    const p = skullAt(a, t, 0.0045);
    p[2] -= 0.017 * gauss(a / 0.34) * gauss((k - 0.28) / 0.42);
    return p;
  }, (a, k) => MAIN(1 - 0.05 * (hi ? abs(sin(k * 16)) : 0)), { flip: true });
  for (const s of [-1, 1]) for (const y of [0.742, 0.7]) b.tube([[s * 0.074, y, -0.03], [s * 0.0885, lerp(y, 0.75, 0.4), 0.004], [s * 0.09, y + 0.012, 0.026]], 0.0014, MAIN(0.95), { seg: 4 });
  return b.build();
}

/** 機車安全帽（3/4 罩）：露出臉，蓋住頭髮和耳朵；帽簷、下巴的扣帶 */
function helmetGeometry(d) {
  const b = new Builder();
  const hi = d > 0;
  const edge = (a) => {
    const t = abs(((a + PI * 3) % TAU) - PI);
    return polar(lerp(lerp(0.812, 0.7, ss(0.85, 1.35, t)), 0.685, ss(1.6, 2.4, t)));
  };
  const us = range(-PI, PI, hi ? 56 : 20);
  b.surface(us, range(0, 1, hi ? 14 : 6), (a, k) => skullAt(a, k * edge(a), 0.034 + 0.004 * sin(k * PI)), MAIN(), { flip: true });
  b.surface(us, [0, 0.5, 1], (a, k) => skullAt(a, edge(a), lerp(0.034, 0.012, k)), FIX('#202226')); // 邊緣的膠條
  b.surface(us, [0, 1], (a, k) => skullAt(a, lerp(edge(a), edge(a) - 0.35, k), 0.012), FIX('#2a2c31')); // 內襯
  const brim = (lift) => (u, k) => {
    const p = skullAt(u * 0.95, polar(0.822), 0.036);
    return [p[0] * (1 + 0.06 * k), p[1] + 0.004 - 0.01 * k + lift, p[2] - 0.045 * k * sqrt(max(0, 1 - u * u * 0.8))];
  };
  b.surface(range(-1, 1, hi ? 20 : 8), [0, 0.5, 1], brim(0.004), MAIN(0.85));
  b.surface(range(-1, 1, hi ? 20 : 8), [0, 0.5, 1], brim(0), FIX('#202226'), { flip: true });
  for (const s of [-1, 1]) b.tube([[s * 0.1, 0.715, -0.004], [s * 0.074, 0.67, -0.024], [s * 0.028, 0.637, -0.044], [0, 0.634, -0.046]], [0, 1, 2, 3].map(() => [0.006, 0.002]), FIX('#26282c'), { seg: hi ? 6 : 4, up: [0, 1, -0.6] });
  return b.build();
}

/** [我的東西] 戴在身上的東西：headphones 耳罩式耳機、earrings 耳環（頭）；necklace 項鍊（上半身）；watch 手錶（左前臂）；ring 戒指（右前臂） */
const WEAR = {
  headphones: (b) => {
    b.tube(range(-1, 1, 18).map((k) => [sin(k * 1.5) * 0.108, 0.768 + cos(k * 1.5) * 0.124, 0.008]), range(-1, 1, 18).map(() => [0.0095, 0.0045]), MAIN(), { seg: 10, up: [0, 0, 1] });
    for (const s of [-1, 1]) {
      b.ellipsoid([s * 0.102, 0.756, 0.01], [0.0145, 0.034, 0.03], MAIN(0.9), { seg: 18, rows: 12 });
      b.ellipsoid([s * 0.092, 0.756, 0.01], [0.012, 0.036, 0.032], FIX('#15161a'), { seg: 18, rows: 12 });
      b.ellipsoid([s * 0.1155, 0.756, 0.01], [0.003, 0.012, 0.012], FIX('#c9ced4'), { seg: 12, rows: 8 });
    }
  },
  earrings: (b) => {
    for (const s of [-1, 1]) b.ellipsoid([s * 0.092, 0.7265, 0.006], [0.0042, 0.0042, 0.0042], MAIN(), { seg: 6, rows: 4 });
  },
  necklace: (b) => {
    b.tube(range(0, TAU, 30).map((a) => [sin(a) * 0.082, 0.535 - 0.05 * max(0, cos(a)), 0.012 - cos(a) * (0.082 + 0.028 * max(0, cos(a)))]), 0.0026, MAIN(), { seg: 6, caps: false, up: [0, 1, 0] });
    b.ellipsoid([0, 0.474, -0.104], [0.008, 0.011, 0.004], MAIN(1.1), { seg: 10, rows: 8 });
  },
  watch: (b) => {
    b.loft([-0.246, -0.228], () => ({ rx: 0.0262, rz: 0.0315 }), MAIN(0.8), { seg: 22 });
    b.ellipsoid([-0.0275, -0.237, 0], [0.0065, 0.0165, 0.0165], MAIN(), { seg: 16, rows: 10 });
    b.ellipsoid([-0.0315, -0.237, 0], [0.0035, 0.0135, 0.0135], FIX('#9fe8ff'), { seg: 16, rows: 10 });
  },
  // [職業] 這幾個貼在胸前，第三段是體型（wear:tie:man）
  /** 領帶（襯衫外面） */
  tie: (b, d, body = 'man') => {
    b.tube([[0, 0.53, -0.07], onFront(body, 0, 0.49, 0.007), onFront(body, 0, 0.36, 0.007), onFront(body, 0, 0.22, 0.006)], [[0.011, 0.007], [0.007, 0.004], [0.0125, 0.004], [0.017, 0.003]], MAIN(), { seg: d > 0 ? 8 : 5 });
  },
  /** 蝴蝶結（學生制服） */
  bowtie: (b, d, body = 'man') => {
    const c = onFront(body, 0, 0.5, 0.008);
    for (const s of [-1, 1]) b.ellipsoid([s * 0.022, c[1], c[2]], [0.02, 0.012, 0.007], MAIN(), { seg: d > 0 ? 10 : 6, rows: 6 });
    b.ellipsoid([0, c[1], c[2] - 0.004], [0.008, 0.009, 0.006], MAIN(0.85), { seg: 8, rows: 5 });
  },
  /** 聽診器：掛在脖子上，兩邊垂到胸前（穿白袍） */
  stethoscope: (b, d, body = 'man') => {
    const g = 0.014;
    const pts = [onFront(body, -0.05, 0.3, 0.012, g), onFront(body, -0.066, 0.43, 0.012, g), [-0.07, 0.545, -0.02], [0, 0.565, 0.085], [0.07, 0.545, -0.02], onFront(body, 0.066, 0.43, 0.012, g), onFront(body, 0.058, 0.33, 0.012, g)];
    b.tube(pts, 0.0042, FIX('#24262b'), { seg: d > 0 ? 6 : 4 });
    b.ellipsoid(onFront(body, -0.05, 0.29, 0.016, g), [0.013, 0.013, 0.006], FIX('#c9ced4'), { seg: 10, rows: 6 });
  },
  /** 相機：帶子掛在脖子上，相機在胸前（觀光客） */
  camera: (b, d, body = 'man') => {
    const c = onFront(body, 0, 0.3, 0.042);
    b.tube([[-0.055, 0.32, c[2] + 0.01], onFront(body, -0.07, 0.44, 0.006), [-0.07, 0.545, -0.01], [0, 0.56, 0.085], [0.07, 0.545, -0.01], onFront(body, 0.07, 0.44, 0.006), [0.055, 0.32, c[2] + 0.01]], 0.004, FIX('#1d1e22'), { seg: 4 });
    b.box(c, [0.12, 0.074, 0.05], FIX('#1b1c1f'), { p: 4, seg: d > 0 ? 16 : 8 });
    b.box([c[0] - 0.035, c[1] + 0.04, c[2]], [0.03, 0.014, 0.034], FIX('#2b2d31'), { p: 4, seg: 8 });
    b.tube([[c[0] + 0.01, c[1] - 0.004, c[2] - 0.02], [c[0] + 0.01, c[1] - 0.004, c[2] - 0.06]], 0.022, FIX('#2e3036'), { seg: d > 0 ? 14 : 8 });
    b.disc([c[0] + 0.01, c[1] - 0.004, c[2] - 0.0605], 0.016, FIX('#4a6c8c'), 12);
  },
  /** 粗項鍊（金色、銀色） */
  chain: (b, d) => {
    b.tube(range(0, TAU, 26).map((a) => [sin(a) * 0.088, 0.53 - 0.085 * max(0, cos(a)), 0.012 - cos(a) * (0.088 + 0.03 * max(0, cos(a)))]), 0.0055, MAIN(), { seg: 6, caps: false, up: [0, 1, 0] });
  },
  ring: (b) => {
    b.tube(range(0, TAU, 14).map((a) => [-0.0015 + sin(a) * 0.0102, -0.324, 0.0088 + cos(a) * 0.0102]), 0.0021, MAIN(), { seg: 6, caps: false, up: [0, 1, 0] });
  },
};

/** 棒球帽：帽身、帽簷、頂扣 */
function capGeometry(d) {
  const b = new Builder();
  const hi = d > 0;
  const edge = (a) => 1.2 + 0.24 * ss(-0.2, -1, cos(a));
  b.surface(range(-PI, PI, hi ? 48 : 18), range(0, 1, hi ? 12 : 5), (a, k) => skullAt(a, k * edge(a), 0.021 + 0.005 * sin(k * PI)), (a) => MAIN(hi && abs(sin(a * 3)) < 0.06 ? 0.75 : 1), { flip: true });
  b.surface(range(-PI, PI, hi ? 48 : 18), [0, 1], (a, k) => skullAt(a, edge(a) - k * 0.05, lerp(0.021, 0.012, k)), MAIN(0.6));
  const brim = (up) => (u, k) => {
    const a = u * 0.98;
    const p = skullAt(a, 1.2, 0.02);
    const out = 0.075 * k * sqrt(max(0, 1 - u * u * 0.72));
    return [p[0] * (1 + 0.1 * k), p[1] - 0.012 * k - 0.02 * u * u * k + up, p[2] - out];
  };
  b.surface(range(-1, 1, hi ? 24 : 8), range(0, 1, hi ? 8 : 3), brim(0.0035), MAIN(0.92));
  b.surface(range(-1, 1, hi ? 24 : 8), range(0, 1, hi ? 8 : 3), brim(0), MAIN(0.6), { flip: true });
  b.ellipsoid([0, 0.8925, 0.004], [0.008, 0.005, 0.008], MAIN(0.8), { seg: 8, rows: 5 });
  return b.build();
}

/** [職業] 頭上戴的帽子（路人的職業）：hardhat 工地安全帽、sunhat 寬邊草帽、beanie 毛帽、police 警帽 */
const around = (hi, n) => range(-PI, PI, hi ? n : max(12, n / 3));
/** 帽子的邊：前面 front、後面 back（從頭頂往下幾度） */
const brimEdge = (front, back) => (a) => lerp(front, back, ss(-0.2, -1, cos(a)));
/** 帽簷：從帽子的邊往外伸 out(a)，往下垂 drop */
function hatBrim(b, us, edge, grow, out, drop, top, bottom) {
  const at = (a, k, dy) => {
    const p = skullAt(a, edge(a), grow);
    const o = out(a) * k;
    return [p[0] + sin(a) * o, p[1] - drop * k * k + dy, p[2] - cos(a) * o];
  };
  b.surface(us, [0, 0.5, 1], (a, k) => at(a, k, 0.003), top);
  b.surface(us, [0, 0.5, 1], (a, k) => at(a, k, 0), bottom, { flip: true });
}
const HATS = {
  hardhat: (b, d) => {
    const hi = d > 0;
    const us = around(hi, 40);
    const edge = brimEdge(1.22, 1.42);
    b.surface(us, range(0, 1, hi ? 10 : 5), (a, k) => skullAt(a, k * edge(a), 0.03 + 0.008 * sin(k * PI)), MAIN(), { flip: true });
    hatBrim(b, us, edge, 0.032, (a) => 0.018 + 0.04 * ss(0.3, 1, cos(a)), 0.006, MAIN(0.92), MAIN(0.6));
    b.tube(range(-1.15, 1.25, hi ? 10 : 5).map((t) => skullAt(0, t, 0.038 + 0.006 * cos(t))), 0.009, MAIN(0.96), { seg: hi ? 8 : 4 }); // 中間的凸條
  },
  sunhat: (b, d) => {
    const hi = d > 0;
    const us = around(hi, 40);
    const edge = brimEdge(1.08, 1.2);
    b.surface(us, range(0, 1, hi ? 8 : 4), (a, k) => skullAt(a, k * edge(a), 0.03 + 0.012 * sin(k * PI) * ss(0.2, 0.6, k)), MAIN(), { flip: true });
    b.surface(us, [0, 1], (a, k) => skullAt(a, edge(a) - 0.16 + k * 0.16, 0.034), FIX('#4a3326')); // 帽帶
    hatBrim(b, us, edge, 0.032, () => 0.115, 0.03, MAIN(0.95), MAIN(0.75));
  },
  beanie: (b, d) => {
    const hi = d > 0;
    const us = around(hi, 40);
    const edge = brimEdge(1.3, 1.55);
    b.surface(us, range(0, 1, hi ? 10 : 5), (a, k) => skullAt(a, k * edge(a), 0.016 + 0.01 * sin(k * PI) * (1 - k)), (a) => MAIN(hi && abs(sin(a * 14)) < 0.25 ? 0.88 : 1), { flip: true });
    b.surface(us, range(0, 1, 3), (a, k) => skullAt(a, edge(a) - 0.24 * (1 - k), 0.024), MAIN(0.82), { flip: true }); // 反摺
  },
  police: (b, d) => {
    const hi = d > 0;
    const us = around(hi, 36);
    const edge = brimEdge(1.2, 1.36);
    const band = (a, k) => skullAt(a, edge(a) - 0.3 * k, 0.018);
    b.surface(us, [0, 1], band, FIX('#121419'), { flip: true }); // 黑色帽帶
    // 帽頂往外撐開
    const rim = (a) => [sin(a) * 0.118, 0.9, 0.006 - cos(a) * 0.126];
    b.surface(us, range(0, 1, 3), (a, k) => {
      const p = band(a, 1);
      const q = rim(a);
      return [lerp(p[0], q[0], k), lerp(p[1], q[1], k) + 0.01 * sin(k * PI), lerp(p[2], q[2], k)];
    }, MAIN(0.9), { flip: true });
    b.surface(us, range(0, 1, 3), (a, k) => {
      const q = rim(a);
      return [q[0] * (1 - k), 0.9 + 0.006 * k, 0.006 + (q[2] - 0.006) * (1 - k)];
    }, MAIN(), { flip: true });
    hatBrim(b, range(-1.1, 1.1, hi ? 14 : 6), edge, 0.02, (a) => 0.05 * cos(a / 1.25), 0.014, FIX('#0c0d10'), FIX('#0c0d10')); // 帽簷
    b.ellipsoid(skullAt(0, edge(0) - 0.42, 0.026), [0.013, 0.016, 0.004], FIX('#d8b25a'), { seg: 10, rows: 6 }); // 帽徽
  },
};
export const HAT_IDS = Object.keys(HATS);

// ---------------------------------------------------------------------------
// 上半身

const TORSO = {
  /** 一般的上衣：[y, 半寬, 前後半厚, 前後偏移, 方圓] */
  man: curve([
    [-0.08, 0.176, 0.123, 0.004, 2.5],
    [0.02, 0.169, 0.113, 0.002, 2.5],
    [0.12, 0.161, 0.105, 0, 2.5],
    [0.22, 0.164, 0.105, -0.002, 2.5],
    [0.33, 0.177, 0.112, -0.002, 2.5],
    [0.4, 0.189, 0.111, 0.001, 2.4],
    [0.45, 0.2, 0.1, 0.005, 2.3],
    [0.485, 0.192, 0.085, 0.009, 2.1],
    [0.51, 0.158, 0.075, 0.012, 2],
    [0.53, 0.105, 0.07, 0.013, 2],
    [0.552, 0.07, 0.066, 0.013, 2],
  ]),
  woman: curve([
    [-0.08, 0.178, 0.125, 0.005, 2.3],
    [0.02, 0.165, 0.11, 0.003, 2.3],
    [0.12, 0.14, 0.092, 0, 2.3],
    [0.22, 0.144, 0.094, 0, 2.3],
    [0.33, 0.159, 0.1, 0, 2.3],
    [0.4, 0.171, 0.099, 0.002, 2.3],
    [0.45, 0.184, 0.091, 0.006, 2.2],
    [0.485, 0.178, 0.079, 0.009, 2.1],
    [0.51, 0.146, 0.071, 0.012, 2],
    [0.53, 0.098, 0.067, 0.013, 2],
    [0.552, 0.067, 0.063, 0.013, 2],
  ]),
};

const torsoShape = (body, grow = 0) => (y) => {
  const [rx, rz, z, p] = TORSO[body](y);
  return { rx: rx + grow, rz: rz + grow, z, p };
};

/** 胸部的弧度和衣服的皺褶 */
const torsoWarp = (body, folds = 0.0022) => (q, a, y) => {
  const c = cos(a);
  if (body === 'woman' && c > 0) q[2] -= 0.03 * gauss((abs(q[0]) - 0.066) / 0.046) * gauss((y - 0.335) / 0.058) * c;
  if (body === 'man' && c > 0) q[2] -= 0.007 * gauss((abs(q[0]) - 0.075) / 0.06) * gauss((y - 0.37) / 0.05) * c;
  const f = folds * (sin(y * 46 + a * 3) * gauss((y - 0.1) / 0.11) + 0.8 * sin(a * 7 + y * 18) * gauss((y - 0.2) / 0.2));
  q[0] += sin(a) * f;
  q[2] -= c * f;
  return q;
};

function torsoBase(b, d, body, paint, { grow = 0, y0 = -0.075, y1 = 0.545, bands = null, folds } = {}) {
  const hi = d > 0;
  const ys = new Set(range(y0, y1, hi ? 30 : 11));
  for (const y of bands ?? []) ys.add(y);
  b.loft([...ys].sort((p, q) => p - q), torsoShape(body, grow), paint, { seg: hi ? 48 : 16, warp: torsoWarp(body, folds), bands });
}

/** 正面貼著衣服的一點 */
function onFront(body, x, y, out = 0.002, grow = 0) {
  const { rx, rz, z, p } = torsoShape(body, grow)(y);
  const c = pow(max(0, 1 - pow(abs(x) / rx, p)), 1 / p);
  const q = torsoWarp(body, 0)([x, y, z - c * rz], Math.asin(max(-1, min(1, x / rx))), y);
  return [x, y, q[2] - out];
}

/** 圓領的邊 */
function neckRing(b, d, paint, { y = 0.535, r = 0.075, t = 0.007 } = {}) {
  b.tube(range(0, TAU, d > 0 ? 28 : 10).map((a) => [sin(a) * r, y - 0.016 * cos(a), 0.012 - cos(a) * r * 0.95]), t, paint, { seg: d > 0 ? 8 : 4, caps: false, up: [0, 1, 0] });
}

/** 襯衫領：脖子後面一圈立起來，前面兩片翻下來 */
function shirtCollar(b, d, paint, body) {
  const hi = d > 0;
  b.surface(range(0.28, TAU - 0.28, hi ? 28 : 10), range(0, 1, 3), (a, k) => {
    const r = lerp(0.064, 0.078, k);
    return [sin(a) * r, lerp(0.585, 0.54, k) - 0.02 * max(0, cos(a)), 0.013 - cos(a) * r * 0.98];
  }, paint, { flip: true });
  for (const s of [-1, 1]) {
    const tip = onFront(body, s * 0.052, 0.468, 0.007);
    const inner = [s * 0.012, 0.545, -0.062];
    const outer = [s * 0.066, 0.542, -0.03];
    b.surface(range(0, 1, 4), range(0, 1, 4), (u, v) => {
      const top = [lerp(inner[0], outer[0], u), lerp(inner[1], outer[1], u), lerp(inner[2], outer[2], u) - 0.006 * sin(u * PI)];
      const w = [tip[0] + (u - 0.5) * 0.018 * s, tip[1] + 0.012 * u, tip[2] + 0.004 * u];
      return [lerp(top[0], w[0], v), lerp(top[1], w[1], v), lerp(top[2], w[2], v) - 0.006 * sin(v * PI)];
    }, paint, { flip: s < 0 });
  }
}

/** 前面一排鈕扣 */
function buttons(b, body, ys, paint, grow = 0, x = 0) {
  for (const y of ys) b.disc(onFront(body, x, y, 0.0055, grow), 0.0052, paint, 10);
}

/** 貼在正面的一條（門襟、拉鍊） */
function frontStrip(b, d, body, w, y0, y1, paint, { grow = 0, out = 0.0025, x = 0 } = {}) {
  b.surface([-1, 0, 1], range(y0, y1, d > 0 ? 16 : 6), (u, y) => onFront(body, x + u * w, y, out * (1.4 - 0.4 * u * u), grow), paint);
}

function pocket(b, body, x, y, w, h, paint, grow = 0) {
  const s = [];
  for (const [i, k] of [[-1, 1], [-1, -1], [1, -1], [1, 1], [-1, 1]]) s.push(onFront(body, x + (i * w) / 2, y + (k * h) / 2, 0.002, grow));
  b.tube(s, 0.0017, paint, { seg: 4 });
}

const TOPS = {
  tee: (b, d, body) => {
    torsoBase(b, d, body, MAIN());
    neckRing(b, d, MAIN(0.86));
  },
  /** 橫條紋（副色） */
  stripe: (b, d, body) => {
    const bands = range(-0.045, 0.435, 12);
    torsoBase(b, d, body, (a, y) => (y > -0.045 && y < 0.435 && Math.floor((y + 0.045) / 0.04) % 2 === 0 ? ALT() : MAIN()), { bands });
    neckRing(b, d, ALT());
  },
  /** 胸前一塊圖案 */
  print: (b, d, body) => {
    torsoBase(b, d, body, MAIN());
    neckRing(b, d, MAIN(0.86));
    b.surface(range(-1, 1, d > 0 ? 14 : 5), range(-1, 1, d > 0 ? 14 : 5), (u, v) => {
      const r = sqrt(max(0, 1 - v * v));
      return onFront(body, u * r * 0.058, 0.32 + v * 0.055, 0.003);
    }, ALT());
  },
  shirt: (b, d, body) => {
    torsoBase(b, d, body, MAIN());
    frontStrip(b, d, body, 0.013, -0.07, 0.5, MAIN(0.93));
    shirtCollar(b, d, MAIN(0.97), body);
    if (d > 0) {
      buttons(b, body, range(-0.02, 0.44, 6), FIX('#ece8e0'));
      pocket(b, body, -0.075, 0.36, 0.062, 0.066, MAIN(0.78));
    }
  },
  /** 格紋襯衫 */
  plaid: (b, d, body) => {
    const n = d > 0 ? 28 : 11;
    const ys = range(-0.075, 0.545, n);
    const bands = ys.slice(1, -1);
    torsoBase(b, d, body, (a, y) => {
      const row = Math.floor((y + 0.075) / (0.62 / 14)) % 3 === 0;
      const col = abs(sin(a * 5)) > 0.8;
      return row && col ? ALT(0.6) : row || col ? ALT(0.95) : MAIN();
    }, { bands });
    frontStrip(b, d, body, 0.012, -0.07, 0.5, MAIN(0.8));
    shirtCollar(b, d, MAIN(0.92), body);
    if (d > 0) buttons(b, body, range(-0.02, 0.44, 6), FIX('#ece8e0'));
  },
  polo: (b, d, body) => {
    torsoBase(b, d, body, MAIN());
    frontStrip(b, d, body, 0.014, 0.38, 0.5, MAIN(0.9));
    shirtCollar(b, d, ALT(), body);
    if (d > 0) buttons(b, body, [0.41, 0.45], FIX('#ece8e0'));
  },
  hoodie: (b, d, body) => {
    const hi = d > 0;
    torsoBase(b, d, body, (a, y) => (y < -0.04 ? MAIN(0.82) : MAIN()), { grow: 0.011, y0: -0.095, bands: [-0.04], folds: 0.0034 });
    // 帽子垂在背後、繞到胸前
    b.surface(range(0, TAU, hi ? 32 : 12), range(0, TAU, hi ? 12 : 6), (a, t) => {
      const back = 0.5 - 0.5 * cos(a);
      const r = lerp(0.016, 0.034, back);
      const R0 = 0.076 + 0.012 * back;
      return [sin(a) * (R0 + r * cos(t)), 0.54 - 0.028 * cos(a) * 0.6 + r * sin(t) * (1 + back * 0.4) + 0.008 * back, 0.016 - cos(a) * (R0 * 0.95 + r * cos(t))];
    }, (a) => MAIN(0.95 - 0.05 * cos(a)));
    // 袋鼠口袋
    b.surface(range(-1, 1, hi ? 12 : 4), range(0, 1, hi ? 8 : 3), (u, v) => onFront(body, u * lerp(0.115, 0.07, v), lerp(-0.02, 0.115, v), 0.0055, 0.011), MAIN(0.9));
    for (const s of [-1, 1]) b.tube([[s * 0.026, 0.505, -0.088], onFront(body, s * 0.03, 0.44, 0.007, 0.011), onFront(body, s * 0.031, 0.37, 0.006, 0.011)], 0.0028, ALT(), { seg: hi ? 6 : 3 });
  },
  turtle: (b, d, body) => {
    torsoBase(b, d, body, MAIN());
    b.loft(range(0.5, 0.6, d > 0 ? 10 : 4), (y) => ({ rx: lerp(0.1, 0.0655, ss(0.5, 0.55, y)) + 0.0025 * sin((y - 0.52) * 130), rz: lerp(0.086, 0.068, ss(0.5, 0.55, y)), z: 0.014 }), MAIN(0.92), { seg: d > 0 ? 28 : 10 });
  },
  /** 雪紡衫：胸前打一個蝴蝶結 */
  blouse: (b, d, body) => {
    torsoBase(b, d, body, MAIN(), { grow: 0.004, folds: 0.0036 });
    neckRing(b, d, MAIN(0.92), { t: 0.009 });
    const c = [0, 0.492, -0.092];
    for (const s of [-1, 1]) {
      b.ellipsoid([s * 0.026, c[1] + 0.003, c[2]], [0.023, 0.014, 0.009], ALT(), { seg: d > 0 ? 12 : 6, rows: d > 0 ? 8 : 4 });
      b.tube([c, onFront(body, s * 0.018, 0.44, 0.008), onFront(body, s * 0.026, 0.385, 0.007)], [[0.006, 0.003], [0.009, 0.003], [0.011, 0.002]], ALT(0.95), { seg: 6 });
    }
    b.ellipsoid([0, c[1] + 0.002, c[2] - 0.006], [0.009, 0.009, 0.007], ALT(0.9), { seg: 8, rows: 6 });
  },
  /** 拉鍊外套（主角的探險外套、皮衣、運動外套…） */
  zip: (b, d, body) => {
    const hi = d > 0;
    torsoBase(b, d, body, (a, y) => (y < -0.058 ? MAIN(0.8) : y > 0.41 && abs(sin(a)) > 0.2 ? MAIN(0.93) : MAIN()), { grow: 0.012, y0: -0.095, bands: [-0.058, 0.41], folds: 0.0032 });
    frontStrip(b, d, body, 0.0095, -0.09, 0.5, FIX('#2b2c30'), { grow: 0.012 });
    frontStrip(b, d, body, 0.0035, -0.088, 0.5, FIX('#b9bec4'), { grow: 0.012, out: 0.0045 });
    // 立領（裡面是副色）
    b.surface(range(0.2, TAU - 0.2, hi ? 36 : 12), range(0, 1, 4), (a, k) => {
      const r = lerp(0.083, 0.076, k);
      return [sin(a) * r, lerp(0.52, 0.588, k) - 0.022 * cos(a), 0.012 - cos(a) * r];
    }, MAIN(0.96));
    b.surface(range(0.2, TAU - 0.2, hi ? 36 : 12), range(0, 1, 4), (a, k) => {
      const r = lerp(0.078, 0.0715, k);
      return [sin(a) * r, lerp(0.51, 0.586, k) - 0.022 * cos(a), 0.012 - cos(a) * r];
    }, ALT(), { flip: true });
    if (!hi) return;
    b.box([0.006, 0.478, onFront(body, 0, 0.478, 0.012, 0.012)[2]], [0.008, 0.024, 0.004], FIX('#d5d9dd'), { seg: 8 });
    for (const s of [-1, 1]) {
      b.tube([onFront(body, s * 0.072, 0.085, 0.004, 0.012), onFront(body, s * 0.118, -0.015, 0.004, 0.012)], [[0.0052, 0.0028], [0.0052, 0.0028]], MAIN(0.62), { seg: 6 }); // 斜口袋
      b.tube(range(0, 1, 8).map((k) => onFront(body, s * lerp(0.016, 0.148, k), 0.412 + 0.012 * sin(k * PI), 0.0022, 0.012)), 0.0013, MAIN(0.66), { seg: 4 }); // 車縫線
    }
    pocket(b, body, 0.083, 0.345, 0.06, 0.062, MAIN(0.68), 0.012);
    b.box([onFront(body, 0.083, 0.372, 0, 0.012)[0], 0.372, onFront(body, 0.083, 0.372, 0.0035, 0.012)[2]], [0.063, 0.018, 0.006], MAIN(0.9), { seg: 8 });
  },
  /** 西裝：翻領、V 字領口露出襯衫、領帶 */
  suit: (b, d, body) => {
    torsoBase(b, d, body, MAIN(), { grow: 0.01, y0: -0.12, folds: 0.0014 });
    const V = (k) => 0.045 * (1 - k); // 領口的半寬：k 0 上～1 下
    b.surface(range(-1, 1, d > 0 ? 8 : 4), range(0, 1, d > 0 ? 12 : 5), (u, k) => onFront(body, u * V(k), lerp(0.52, 0.2, k), 0.0035, 0.01), ALT());
    shirtCollar(b, d, ALT(), body);
    b.tube([[0, 0.528, -0.074], onFront(body, 0, 0.49, 0.009, 0.01), onFront(body, 0, 0.36, 0.009, 0.01), onFront(body, 0, 0.235, 0.008, 0.01)], [[0.011, 0.007], [0.007, 0.004], [0.0125, 0.004], [0.017, 0.003]], FIX('#8c2f3a'), { seg: d > 0 ? 8 : 5 });
    for (const s of [-1, 1]) {
      b.surface(range(0, 1, d > 0 ? 6 : 3), range(0, 1, d > 0 ? 12 : 5), (u, k) => {
        const w = 0.042 * pow(1 - k, 0.7) * (k < 0.22 ? 0.75 + k * 1.1 : 1);
        return onFront(body, s * (V(k) - 0.002 + u * w), lerp(0.525, 0.195, k), 0.0065 + 0.004 * sin(u * PI), 0.01);
      }, MAIN(0.86), { flip: s < 0 });
      if (d > 0) b.tube([onFront(body, s * 0.068, 0.055, 0.004, 0.01), onFront(body, s * 0.128, 0.048, 0.004, 0.01)], [[0.004, 0.007], [0.004, 0.007]], MAIN(0.82), { seg: 6 });
    }
    if (d > 0) {
      buttons(b, body, [0.17, 0.095], MAIN(0.45), 0.01, 0.006);
      b.box([-0.082, 0.392, onFront(body, -0.082, 0.392, 0.003, 0.01)[2]], [0.036, 0.012, 0.005], ALT(), { seg: 8 });
    }
  },
};
export const TOP_IDS = Object.keys(TOPS);

/** 穿在上衣外面、前面敞開的外套（路人用；主色＝外套、副色＝內裡和配色） */
const JACKETS = {
  open: (b, d, body) => {
    jacketShell(b, d, body, { grow: 0.014, y0: -0.1, open: 0.36 });
    neckBand(b, d, MAIN(0.92), 0.03);
  },
  /** 羽絨衣：一節一節鼓起來 */
  puffer: (b, d, body) => {
    jacketShell(b, d, body, { grow: 0.024, y0: -0.075, open: 0.2, puff: 0.009 });
    neckBand(b, d, MAIN(0.95), 0.042);
  },
  blazer: (b, d, body) => {
    jacketShell(b, d, body, { grow: 0.013, y0: -0.13, open: 0.24 });
    for (const s of [-1, 1]) b.surface(range(0, 1, 3), range(0, 1, d > 0 ? 10 : 4), (u, k) => onFront(body, s * (lerp(0.052, 0.034, k) + u * 0.036 * (1 - k)), lerp(0.525, 0.2, k), 0.006 + 0.003 * sin(u * PI), 0.013), MAIN(0.84), { flip: s < 0 });
    neckBand(b, d, MAIN(0.88), 0.016);
  },
  /** 長版開襟衫 */
  cardigan: (b, d, body) => {
    jacketShell(b, d, body, { grow: 0.012, y0: -0.26, open: 0.42, trim: ALT(0.95) });
  },
  /** 背心 */
  vest: (b, d, body) => {
    jacketShell(b, d, body, { grow: 0.016, y0: -0.06, open: 0.16, puff: 0.006, y1: 0.47 });
  },
  /** [職業] 工地的反光背心：螢光色，腰上和胸口各一圈反光條 */
  safety: (b, d, body) => {
    jacketShell(b, d, body, { grow: 0.017, y0: -0.07, open: 0.1, y1: 0.47 });
    for (const y of [0.02, 0.3]) b.loft([y, y + 0.032], torsoShape(body, 0.021), FIX('#e4ebee'), { seg: d > 0 ? 40 : 12, from: 0.12, to: TAU - 0.12, warp: torsoWarp(body, 0) });
  },
  /** [職業] 醫生的白袍：長到大腿、翻領 */
  labcoat: (b, d, body) => {
    jacketShell(b, d, body, { grow: 0.014, y0: -0.36, open: 0.26 });
    for (const s of [-1, 1]) b.surface(range(0, 1, 3), range(0, 1, d > 0 ? 10 : 4), (u, k) => onFront(body, s * (lerp(0.05, 0.03, k) + u * 0.038 * (1 - k)), lerp(0.525, 0.21, k), 0.006 + 0.003 * sin(u * PI), 0.014), MAIN(0.9), { flip: s < 0 });
    neckBand(b, d, MAIN(0.92), 0.018);
    if (d > 0) pocket(b, body, -0.08, 0.36, 0.055, 0.06, MAIN(0.8), 0.014);
  },
};
export const JACKET_IDS = Object.keys(JACKETS);

function jacketShell(b, d, body, { grow, y0, open, puff = 0, trim = null, y1 = 0.53 }) {
  const hi = d > 0;
  const shape = (g) => (y) => {
    const s = torsoShape(body, g)(max(-0.08, y));
    if (y < -0.08) {
      s.rx += (-0.08 - y) * 0.12;
      s.rz += (-0.08 - y) * 0.12;
    }
    if (puff) {
      s.rx += puff * abs(sin((y + 0.1) * 48));
      s.rz += puff * abs(sin((y + 0.1) * 48));
    }
    return s;
  };
  const ys = range(y0, y1, hi ? (puff ? 48 : 30) : puff ? 16 : 8);
  const seg = hi ? 44 : 12;
  b.loft(ys, shape(grow), MAIN(), { seg, from: open, to: TAU - open, warp: torsoWarp(body, 0.003) });
  b.loft(ys, shape(grow - 0.008), ALT(0.8), { seg, from: open, to: TAU - open, warp: torsoWarp(body, 0.003), flip: true });
  // 前緣
  const at = (a, y, g) => {
    const { rx, rz, z, p } = shape(g)(y);
    return torsoWarp(body, 0.003)([sign(sin(a)) * pow(abs(sin(a)), 2 / p) * rx, y, z - pow(abs(cos(a)), 2 / p) * rz], a, y);
  };
  for (const a of [open, TAU - open]) b.tube(ys.filter((_, i) => i % 2 === 0 || i === ys.length - 1).map((y) => at(a, y, grow - 0.003)), 0.0052, trim ?? MAIN(0.8), { seg: hi ? 6 : 3 });
}

function neckBand(b, d, paint, h) {
  b.surface(range(0.75, TAU - 0.75, d > 0 ? 26 : 9), range(0, 1, 3), (a, k) => {
    const r = lerp(0.09, 0.082, k);
    return [sin(a) * r, lerp(0.522, 0.522 + h, k) - 0.014 * cos(a), 0.012 - cos(a) * r];
  }, paint);
  b.surface(range(0.75, TAU - 0.75, d > 0 ? 26 : 9), range(0, 1, 3), (a, k) => {
    const r = lerp(0.084, 0.077, k);
    return [sin(a) * r, lerp(0.515, 0.52 + h, k) - 0.014 * cos(a), 0.012 - cos(a) * r];
  }, ALT(0.85), { flip: true });
}

/** 後背包：主體、前袋、拉鍊、背帶 */
function backpackGeometry(d) {
  const b = new Builder();
  b.box([0, 0.29, 0.178], [0.27, 0.36, 0.13], MAIN(), { p: 4, seg: d > 0 ? 28 : 12 });
  b.box([0, 0.215, 0.243], [0.205, 0.155, 0.05], MAIN(0.85), { p: 4, seg: d > 0 ? 24 : 8 });
  b.box([0, 0.405, 0.236], [0.18, 0.012, 0.012], FIX('#26272b'), { seg: 8 });
  if (d > 0) {
    b.box([0, 0.262, 0.27], [0.165, 0.007, 0.007], FIX('#26272b'), { seg: 8 });
    b.box([0.06, 0.25, 0.272], [0.008, 0.022, 0.005], FIX('#c9cdd1'), { seg: 8 });
    b.tube([[-0.03, 0.468, 0.16], [-0.026, 0.496, 0.162], [0.026, 0.496, 0.162], [0.03, 0.468, 0.16]], 0.006, MAIN(0.8), { seg: 8 });
  }
  for (const s of [-1, 1]) {
    b.tube([[s * 0.09, 0.42, 0.118], [s * 0.098, 0.495, 0.075], [s * 0.1, 0.517, 0.012], [s * 0.102, 0.49, -0.078], [s * 0.112, 0.4, -0.12], [s * 0.13, 0.28, -0.108], [s * 0.168, 0.17, -0.03], [s * 0.13, 0.14, 0.12]], [0, 1, 2, 3, 4, 5, 6, 7].map(() => [0.017, 0.0065]), MAIN(0.8), { seg: d > 0 ? 8 : 4, up: [s * 0.35, 1, -0.6] });
  }
  return b.build();
}

// ---------------------------------------------------------------------------
// 手臂、手

/** 上臂：long 長袖、short 短袖（下半截是皮膚＝副色） */
function upperArmGeometry(d, kind) {
  const b = new Builder();
  const hi = d > 0;
  const seg = hi ? 22 : 9;
  const thick = kind === 'puffy' ? 0.012 : 0;
  const r = curve([[-0.31, 0.043], [-0.22, 0.0455], [-0.12, 0.05], [-0.04, 0.0545], [0.02, 0.0545]]);
  const fold = (q, a, y) => {
    const f = 0.0022 * sin(y * 90 + a * 2) * ss(-0.12, -0.27, y) + (kind === 'puffy' ? 0.006 * abs(sin(y * 48)) : 0);
    return [q[0] + sin(a) * f, q[1], q[2] - cos(a) * f];
  };
  const cap = (paint) => b.ellipsoid([0, -0.03, 0], [0.0545 + thick, 0.05 + thick, 0.0575 + thick], paint, { seg, rows: hi ? 10 : 5, to: PI * 0.55 });
  cap(MAIN());
  if (kind === 'short') {
    b.loft(range(-0.155, -0.03, hi ? 10 : 4), (y) => ({ rx: r(y)[0] + 0.001 + 0.011 * ss(-0.03, -0.155, y), rz: r(y)[0] + 0.003 + 0.01 * ss(-0.03, -0.155, y) }), MAIN(), { seg });
    b.tube(range(0, TAU, hi ? 20 : 8).map((a) => [sin(a) * 0.06, -0.154, cos(a) * 0.061]), 0.003, MAIN(0.8), { seg: 4, caps: false, up: [0, 1, 0] });
    b.loft(range(-0.31, -0.13, hi ? 10 : 4), (y) => ({ rx: r(y)[0] - 0.003, rz: r(y)[0] - 0.001 }), ALT(), { seg });
    return b.build();
  }
  b.loft(range(-0.305, -0.03, hi ? 18 : 6), (y) => ({ rx: r(y)[0] + thick, rz: r(y)[0] + 0.0015 + thick }), MAIN(), { seg, warp: fold });
  return b.build();
}

/** 前臂＋手：long 袖子到手腕（手＝副色）、bare 露出手臂（全部副色） */
function forearmGeometry(d, kind, side) {
  const b = new Builder();
  const hi = d > 0;
  const seg = hi ? 20 : 8;
  const r = curve([[-0.24, 0.0245], [-0.2, 0.0295], [-0.12, 0.0385], [-0.05, 0.043], [0.02, 0.042]]);
  const thick = kind === 'puffy' ? 0.012 : 0.0035;
  if (kind === 'bare') {
    b.ellipsoid([0, 0.004, 0], [0.041, 0.036, 0.0425], ALT(), { seg, rows: hi ? 8 : 4 });
    b.loft(range(-0.245, 0.0, hi ? 12 : 5), (y) => ({ rx: r(y)[0] * 0.95, rz: r(y)[0] }), ALT(), { seg });
  } else {
    b.ellipsoid([0, 0.004, 0], [0.0425 + thick, 0.036 + thick, 0.044 + thick], MAIN(), { seg, rows: hi ? 8 : 4 });
    b.loft(range(-0.226, 0.0, hi ? 16 : 6), (y) => ({ rx: r(y)[0] + thick + 0.003 * ss(-0.12, -0.22, y), rz: r(y)[0] + thick + 0.003 * ss(-0.12, -0.22, y) }), (a, y) => (y < -0.205 ? MAIN(0.82) : MAIN()), {
      seg,
      bands: null,
      warp: (q, a, y) => {
        const f = 0.0018 * sin(y * 85 + a * 2) * gauss((y + 0.03) / 0.07) + (kind === 'puffy' ? 0.005 * abs(sin(y * 48 + 1)) : 0);
        return [q[0] + sin(a) * f, q[1], q[2] - cos(a) * f];
      },
    });
    b.loft([-0.226, -0.2205, -0.215], (y) => ({ rx: y < -0.225 ? 0.02 : r(-0.2)[0] + thick + 0.002, rz: y < -0.225 ? 0.022 : r(-0.2)[0] + thick + 0.002 }), MAIN(0.7), { seg });
  }
  // 手：手腕 → 手掌 → 四根手指＋大拇指（手掌朝身體內側，大拇指在前面）
  const palm = curve([[-0.312, 0.0105, 0.031], [-0.295, 0.0135, 0.0375], [-0.265, 0.016, 0.0385], [-0.24, 0.0175, 0.029], [-0.215, 0.0185, 0.0235]]);
  b.loft(range(-0.312, -0.212, hi ? 9 : 4), (y) => ({ rx: palm(y)[0], rz: palm(y)[1], p: 2.4 }), ALT(), { seg: hi ? 18 : 8 });
  const curl = -side; // 手指往手掌內側彎
  const fingers = [[-0.0275, 0.064, 0.0082], [-0.0095, 0.073, 0.0086], [0.0085, 0.068, 0.0083], [0.0255, 0.054, 0.0072]];
  for (const [z, len, fr] of fingers) {
    const y0 = -0.302;
    b.tube([[0, y0, z], [curl * 0.002, y0 - len * 0.45, z * 1.02], [curl * 0.009, y0 - len * 0.78, z * 1.0], [curl * 0.018, y0 - len, z * 0.98]], [fr * 1.05, fr, fr * 0.92, fr * 0.75], ALT(0.98), { seg: hi ? 9 : 4, caps: true });
    if (hi) b.ellipsoid([curl * 0.0095, y0 - len * 0.98, z * 0.98 ], [fr * 0.6, fr * 0.8, fr * 0.6], { m: [0, 1], c: [1.05, 0.95, 0.93] }, { seg: 6, rows: 4 });
  }
  b.tube([[0, -0.242, -0.022], [curl * 0.004, -0.266, -0.043], [curl * 0.008, -0.29, -0.053], [curl * 0.011, -0.31, -0.055]], [0.0125, 0.0108, 0.0095, 0.0075], ALT(), { seg: hi ? 10 : 5 });
  return b.build();
}

// ---------------------------------------------------------------------------
// 下半身

function pelvisGeometry(d, body) {
  const b = new Builder();
  const hi = d > 0;
  const w = body === 'woman' ? 0.167 : 0.163;
  const s = curve([[-0.15, w * 0.62, 0.068, 0.006], [-0.11, w * 0.9, 0.09, 0.008], [-0.04, w, 0.107, 0.008], [0.03, w * 0.955, 0.1, 0.003], [0.06, w * 0.94, 0.098, 0]]);
  b.loft(range(-0.15, 0.058, hi ? 14 : 5), (y) => {
    const [rx, rz, z] = s(y);
    return { rx, rz, z, p: 2.5 };
  }, MAIN(), { seg: hi ? 40 : 14 });
  // 底部、皮帶、皮帶頭
  b.ellipsoid([0, -0.148, 0.004], [w * 0.62, 0.02, 0.068], MAIN(), { seg: hi ? 24 : 10, rows: 5, from: PI / 2 });
  b.loft([0.022, 0.05], (y) => ({ rx: s(y)[0] + 0.0015, rz: s(y)[1] + 0.0015, z: s(y)[2], p: 2.5 }), FIX('#2e2622'), { seg: hi ? 40 : 14 });
  if (hi) {
    b.box([0, 0.036, -0.0995], [0.036, 0.026, 0.006], FIX('#c4b48a'), { seg: 12 });
    b.tube([[0, 0.02, -0.0995], [0, -0.04, -0.1], [0, -0.095, -0.089]], 0.0014, MAIN(0.65), { seg: 4 });
    for (const k of [-1, 1]) {
      b.tube([[k * 0.088, 0.018, -0.094], [k * 0.12, -0.022, -0.079], [k * 0.146, -0.035, -0.045]], 0.0016, MAIN(0.65), { seg: 4 });
      b.tube([[k * 0.035, -0.02, 0.111], [k * 0.1, -0.02, 0.099], [k * 0.1, -0.095, 0.101], [k * 0.067, -0.11, 0.112], [k * 0.035, -0.095, 0.111], [k * 0.035, -0.02, 0.111]], 0.0015, MAIN(0.68), { seg: 4 });
    }
  }
  return b.build();
}

/** 裙子：straight 窄裙、pleated 百褶裙、long 長裙 */
function skirtGeometry(d, kind) {
  const b = new Builder();
  const hi = d > 0;
  const end = kind === 'long' ? -0.62 : kind === 'pleated' ? -0.36 : -0.4;
  const flare = kind === 'long' ? 0.115 : kind === 'pleated' ? 0.1 : 0.03;
  const shape = (g) => (y) => {
    const k = clamp01((0.05 - y) / (0.05 - end));
    return { rx: 0.166 + flare * k + g + 0.02 * sin(min(1, k * 3) * PI * 0.5), rz: 0.11 + (flare * 1.25 + 0.035) * k + g, p: 2.2 };
  };
  const folds = kind === 'pleated' ? 22 : kind === 'long' ? 11 : 0;
  const warp = (q, a, y) => {
    const k = clamp01((0.05 - y) / (0.05 - end));
    const f = folds ? (kind === 'pleated' ? 0.008 : 0.011) * sin(a * folds) * k : 0;
    return [q[0] + sin(a) * f, q[1], q[2] - cos(a) * f];
  };
  const seg = hi ? 88 : folds ? 33 : 16;
  const ys = range(end, 0.05, hi ? 14 : 5);
  b.loft(ys, shape(0), (a) => MAIN(folds ? 0.94 + 0.08 * sin(a * folds) : 1), { seg, warp });
  b.loft(ys, shape(-0.004), MAIN(0.55), { seg, warp, flip: true });
  b.loft([0.028, 0.054], () => ({ rx: 0.17, rz: 0.113, p: 2.3 }), MAIN(0.82), { seg: hi ? 40 : 14 });
  return b.build();
}

function thighGeometry(d, kind) {
  const b = new Builder();
  const hi = d > 0;
  const seg = hi ? 26 : 10;
  const r = curve([[-0.44, 0.0515], [-0.36, 0.0565], [-0.22, 0.0685], [-0.08, 0.078], [0.03, 0.074]]);
  const loose = kind === 'bare' ? -0.004 : 0.003;
  const warp = (q, a, y) => {
    const f = kind === 'bare' ? 0 : 0.0024 * sin(y * 75 + a * 3) * (gauss((y + 0.4) / 0.07) + 0.6 * gauss((y + 0.03) / 0.06));
    return [q[0] + sin(a) * f, q[1], q[2] - cos(a) * f];
  };
  if (kind === 'shorts') {
    b.loft(range(-0.3, 0.02, hi ? 14 : 5), (y) => ({ rx: r(y)[0] + 0.004 + 0.018 * ss(-0.05, -0.3, y), rz: r(y)[0] + 0.006 + 0.018 * ss(-0.05, -0.3, y) }), (a, y) => (y < -0.285 ? MAIN(0.8) : MAIN()), { seg, warp });
    b.loft(range(-0.3, -0.27, 2), (y) => ({ rx: r(y)[0] + 0.018, rz: r(y)[0] + 0.02 }), MAIN(0.5), { seg, flip: true });
    b.loft(range(-0.43, -0.24, hi ? 10 : 4), (y) => ({ rx: r(y)[0] - 0.003, rz: r(y)[0] }), ALT(), { seg });
    return b.build();
  }
  b.loft(range(-0.43, 0.02, hi ? 22 : 7), (y) => ({ rx: r(y)[0] + loose, rz: r(y)[0] + loose + 0.003 }), MAIN(), { seg, warp });
  return b.build();
}

/** 小腿＋鞋子：pants 長褲、wide 寬褲、bare 露出小腿；鞋子＝副色，鞋底固定顏色 */
function shinGeometry(d, kind, shoe, soleColor = '#e9e6df') {
  const b = new Builder();
  const hi = d > 0;
  const seg = hi ? 24 : 9;
  const leg = curve([[-0.4, 0.034, 0], [-0.32, 0.0375, 0.002], [-0.2, 0.0485, 0.009], [-0.1, 0.0505, 0.008], [0, 0.0495, 0]]);
  if (kind === 'bare') {
    b.ellipsoid([0, 0, 0], [0.0485, 0.046, 0.051], MAIN(), { seg, rows: hi ? 8 : 4 });
    b.loft(range(-0.4, 0.0, hi ? 16 : 6), (y) => ({ rx: leg(y)[0] * 0.96, rz: leg(y)[0], z: leg(y)[1] }), MAIN(), { seg });
    b.loft(range(-0.41, -0.355, 3), (y) => ({ rx: leg(y)[0] + 0.004, rz: leg(y)[0] + 0.004, z: leg(y)[1] }), FIX('#f0eee8'), { seg }); // 襪子
  } else {
    const wide = kind === 'wide' ? 0.028 : 0.0085;
    b.ellipsoid([0, 0, 0], [0.0545, 0.05, 0.0565], MAIN(), { seg, rows: hi ? 8 : 4 });
    b.loft(range(-0.408, 0.0, hi ? 24 : 8), (y) => {
      const [r0, z] = leg(y);
      const g = lerp(0.004, wide, ss(-0.05, -0.38, y));
      return { rx: r0 + g, rz: r0 + g + 0.003, z };
    }, (a, y) => (y < -0.392 ? MAIN(0.8) : MAIN()), {
      seg,
      warp: (q, a, y) => {
        const f = 0.0026 * sin(y * 95 + a * 2) * (gauss((y + 0.36) / 0.06) + 0.7 * gauss((y + 0.02) / 0.05));
        return [q[0] + sin(a) * f, q[1], q[2] - cos(a) * f];
      },
    });
  }
  // 鞋子：沿著腳的方向（z）一片一片疊；[z, 半寬, 上緣高度]
  const toe = shoe === 'heel' || shoe === 'leather' ? 0.012 : 0;
  const top = shoe === 'boot' ? 0.02 : 0;
  const f = curve([[-0.205 - toe, 0.012, -0.437], [-0.188, 0.034 - toe * 0.4, -0.421], [-0.15, 0.0455, -0.409], [-0.1, 0.0465, -0.396], [-0.055, 0.0425, -0.376 + top], [-0.02, 0.0395, -0.366 + top], [0.03, 0.0385, -0.368 + top], [0.056, 0.032, -0.378 + top], [0.07, 0.014, -0.41]]);
  const floor = -0.446;
  b.surface(range(0, PI, hi ? 14 : 6), range(-0.205 - toe, 0.07, hi ? 26 : 9), (t, z) => {
    const [w, h] = f(z);
    return [-cos(t) * w, floor + pow(max(0, sin(t)), 0.62) * (h - floor), z];
  }, (t, z) => (shoe === 'sneaker' && z < -0.158 ? ALT(0.93) : ALT()), {});
  // 鞋底
  const sole = (y, g) => (k) => {
    const z = lerp(-0.211 - toe, 0.077, k);
    const w = f(max(-0.203 - toe, min(0.068, z)))[0] + g;
    return [w, y, z];
  };
  const rim = [];
  const n = hi ? 22 : 8;
  for (const [y, g] of [[floor + 0.006, 0.004], [floor - 0.013, 0.005]]) {
    const pts = [];
    for (let i = 0; i <= n; i++) pts.push(sole(y, g)(i / n));
    for (let i = n; i >= 0; i--) {
      const p = sole(y, g)(i / n);
      pts.push([-p[0], p[1], p[2]]);
    }
    rim.push(pts);
  }
  const paint = FIX(shoe === 'leather' || shoe === 'heel' || shoe === 'boot' ? '#201c1a' : soleColor);
  const m = rim[0].length;
  const center = [0, floor, -0.06];
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    const q = [rim[0][i], rim[0][j], rim[1][j], rim[1][i]];
    const nx = q[0][0] + q[1][0];
    const nz = (q[0][2] + q[1][2]) / 2 - center[2];
    const l = hypot(nx, nz) || 1;
    const v = q.map((p) => b._vertex(p, [nx / l, 0, nz / l], paint));
    b._tri(v[0], v[1], v[2]);
    b._tri(v[0], v[2], v[3]);
  }
  const c = b._vertex([0, floor - 0.013, -0.06], [0, -1, 0], paint);
  const under = rim[1].map((p) => b._vertex(p, [0, -1, 0], paint));
  for (let i = 0; i < m; i++) b._tri(c, under[i], under[(i + 1) % m]);
  if (hi) {
    if (shoe === 'sneaker' || shoe === 'boot') {
      for (let i = 0; i < 4; i++) {
        const z = -0.128 + i * 0.022;
        const h = f(z)[1];
        b.tube([[-0.02, h - 0.004, z], [0, h + 0.0035, z - 0.004], [0.02, h - 0.004, z]], 0.0028, FIX('#f4f2ec'), { seg: 6 });
      }
      b.ellipsoid([0, -0.362 + top, -0.042], [0.02, 0.016, 0.012], ALT(0.85), { seg: 12, rows: 8 }); // 鞋舌
    }
    b.tube(range(0.05, 0.95, 10).map((k) => {
      const t = k * PI;
      const z = -0.158;
      const [w, h] = f(z);
      return [-cos(t) * w * 1.01, floor + pow(max(0, sin(t)), 0.62) * (h - floor) * 1.01, z];
    }), 0.0016, ALT(0.7), { seg: 4 });
  }
  return b.build();
}

// ---------------------------------------------------------------------------

const cache = new Map();

/**
 * 拿一個零件（同樣的只做一次）。name：
 *   head、lids、glasses、mask、cap、helmet、hair:髮型、beard:款式、top:款式:體型、jacket:款式:體型、backpack、
 *   upperArm:long|short|puffy、forearm:long|bare|puffy:左右（-1、1）、
 *   pelvis:體型、skirt:款式、thigh:pants|shorts|bare、shin:pants|wide|bare:sneaker|leather|heel|boot
 */
export function part(name, detail = 1, option = undefined) {
  const key = `${detail}|${name}|${option ?? ''}`;
  let geometry = cache.get(key);
  if (geometry) return geometry;
  const [kind, a, c] = name.split(':');
  const from = (table) => {
    const b = new Builder();
    (table[a] ?? Object.values(table)[0])(b, detail, c);
    return b.build();
  };
  switch (kind) {
    case 'head':
      geometry = headGeometry(detail);
      break;
    case 'lids':
      geometry = lidsGeometry();
      break;
    case 'hair':
      geometry = from(HAIR);
      break;
    case 'beard':
      geometry = from(BEARD);
      break;
    case 'top':
      geometry = from(TOPS);
      break;
    case 'jacket':
      geometry = from(JACKETS);
      break;
    case 'wear':
      geometry = from(WEAR);
      break;
    case 'glasses':
      geometry = glassesGeometry(detail);
      break;
    case 'mask':
      geometry = maskGeometry(detail);
      break;
    case 'helmet':
      geometry = helmetGeometry(detail);
      break;
    case 'cap':
      geometry = capGeometry(detail);
      break;
    case 'hat':
      geometry = from(HATS);
      break;
    case 'backpack':
      geometry = backpackGeometry(detail);
      break;
    case 'upperArm':
      geometry = upperArmGeometry(detail, a);
      break;
    case 'forearm':
      geometry = forearmGeometry(detail, a, Number(c));
      break;
    case 'pelvis':
      geometry = pelvisGeometry(detail, a);
      break;
    case 'skirt':
      geometry = skirtGeometry(detail, a);
      break;
    case 'thigh':
      geometry = thighGeometry(detail, a);
      break;
    case 'shin':
      geometry = shinGeometry(detail, a, c, option);
      break;
    default:
      throw new Error(`沒有這個人物零件：${name}`);
  }
  cache.set(key, geometry);
  return geometry;
}

const _m = new Matrix4();

/**
 * 把零件染好顏色（一般材質可以直接用）：main 主色、alt 副色；face：{ a, b } 臉型；scale：[x, y, z]（以 pivot 為中心）
 */
export function bake(geometry, main, alt = main, { face = null, scale = null, pivot = [0, 0, 0] } = {}) {
  const out = new BufferGeometry();
  const count = geometry.attributes.position.count;
  const position = new Float32Array(geometry.attributes.position.array);
  const shade = geometry.attributes.color.array;
  const mask = geometry.attributes.mask.array;
  const region = geometry.attributes.region.array;
  const color = new Float32Array(count * 3);
  const A = rgb(main);
  const B = rgb(alt);
  for (let i = 0; i < count; i++) {
    const m1 = mask[i * 2];
    const m2 = mask[i * 2 + 1];
    for (let k = 0; k < 3; k++) color[i * 3 + k] = shade[i * 3 + k] * (m1 ? A[k] : m2 ? B[k] : 1);
    if (face && region[i] > 0) position.set(morphFace([position[i * 3], position[i * 3 + 1], position[i * 3 + 2]], region[i], face.a, face.b), i * 3);
  }
  out.setAttribute('position', new Float32BufferAttribute(position, 3));
  out.setAttribute('normal', geometry.attributes.normal.clone());
  out.setAttribute('color', new Float32BufferAttribute(color, 3));
  out.setIndex(geometry.index);
  if (scale) {
    out.applyMatrix4(_m.makeTranslation(-pivot[0], -pivot[1], -pivot[2]));
    out.applyMatrix4(_m.makeScale(...scale));
    out.applyMatrix4(_m.makeTranslation(...pivot));
  }
  out.computeBoundingSphere();
  return out;
}

export const NECK = [0, 0.6, 0.012]; // 頭轉動、縮放的中心
export const HEAD_DROP = 0.03; // 頭往下移一點（脖子短一點）
export const HEAD_SIZE = 1.07;
