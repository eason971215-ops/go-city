import { CapsuleGeometry, Matrix4, Quaternion, SphereGeometry, Vector3 } from 'three';
import { PartBuilder, fullOutline, loft } from '../PartBuilder.js';
import { CH_HEAD, CH_TAIL, COLORS, newParts, plate, rectZ, rgb } from './common.js';
import { lerp } from '../../utils/math.js';

const INNER = rgb('#2b2d30'); // 擋風板內側、座墊前方的灰色塑膠
const MAT = rgb('#18191b'); // 腳踏板的橡膠墊
const SKIN = rgb('#d6a07a');
const PANTS = rgb('#2c3646');
const SHOES = rgb('#e6e6e2');

export const SCOOTER_PIVOT_Z = -0.53; // 龍頭轉動的軸

/**
 * 主車身的關鍵斷面：z、半寬 w、底 yb、頂 yt、圓角 r。
 * 由前到後：前擋風板（龍頭下方）→ 腳踏板 → 座墊下的車身 → 車尾。
 */
const BODY_KEYS = [
  [-0.62, 0.13, 0.62, 0.9, 0.06],
  [-0.6, 0.16, 0.57, 0.94, 0.07],
  [-0.55, 0.19, 0.52, 0.97, 0.08],
  [-0.48, 0.21, 0.46, 0.98, 0.08],
  [-0.42, 0.21, 0.38, 0.97, 0.08],
  [-0.4, 0.2, 0.3, 0.95, 0.07],
  [-0.37, 0.17, 0.2, 0.36, 0.04],
  [-0.15, 0.17, 0.2, 0.355, 0.04],
  [0.06, 0.17, 0.2, 0.36, 0.04],
  [0.1, 0.17, 0.22, 0.72, 0.06],
  [0.16, 0.19, 0.24, 0.79, 0.07],
  [0.3, 0.2, 0.3, 0.8, 0.08],
  [0.42, 0.2, 0.42, 0.8, 0.08],
  [0.55, 0.185, 0.5, 0.8, 0.08],
  [0.7, 0.165, 0.54, 0.79, 0.07],
  [0.82, 0.14, 0.56, 0.77, 0.06],
  [0.9, 0.11, 0.6, 0.74, 0.05],
  [0.93, 0.09, 0.63, 0.71, 0.04],
];

const SEAT_KEYS = [
  [0.03, 0.12, 0.76, 0.83, 0.04],
  [0.07, 0.15, 0.76, 0.86, 0.04],
  [0.25, 0.155, 0.76, 0.865, 0.04],
  [0.42, 0.15, 0.76, 0.865, 0.04],
  [0.48, 0.14, 0.76, 0.895, 0.04],
  [0.66, 0.13, 0.76, 0.9, 0.04],
  [0.76, 0.115, 0.76, 0.875, 0.04],
  [0.8, 0.09, 0.76, 0.84, 0.035],
];

const BAR_KEYS = [
  [-0.58, 0.12, 0.97, 1.03, 0.03],
  [-0.56, 0.17, 0.965, 1.06, 0.035],
  [-0.5, 0.2, 0.96, 1.08, 0.035],
  [-0.44, 0.19, 0.965, 1.07, 0.035],
  [-0.42, 0.16, 0.97, 1.05, 0.03],
];

/** 在關鍵斷面之間線性內插 */
function keyAt(keys, z) {
  if (z <= keys[0][0]) return keys[0];
  for (let k = 1; k < keys.length; k++) {
    const b = keys[k];
    if (z <= b[0]) {
      const a = keys[k - 1];
      const t = (z - a[0]) / (b[0] - a[0]);
      return a.map((v, n) => lerp(v, b[n], t));
    }
  }
  return keys[keys.length - 1];
}

/** 圓角長方形的斷面（右半邊 8 個點） */
function roundedSection(keys, crown = 0.012) {
  return (z) => {
    const [, w, yb, yt, r] = keyAt(keys, z);
    return [
      [0, yb, 'under'],
      [w - r, yb, 'edge'],
      [w - r * 0.3, yb + r * 0.3, 'side'],
      [w, yb + r, 'side'],
      [w, yt - r, 'sideTop'],
      [w - r * 0.3, yt - r * 0.3, 'top'],
      [w - r, yt, 'top'],
      [0, yt + crown, 'end'],
    ];
  };
}

function stationsOf(keys, extra = 3) {
  const out = [];
  for (let k = 0; k < keys.length; k++) {
    out.push(keys[k][0]);
    if (k < keys.length - 1) {
      const gap = keys[k + 1][0] - keys[k][0];
      const n = gap > 0.1 ? extra : 1;
      for (let m = 1; m < n; m++) out.push(keys[k][0] + (gap * m) / n);
    }
  }
  return out;
}

/** 放樣一個圓角零件，前後封口 */
function roundedPart(keys, classify, capColor, capBuilder, crown) {
  const section = roundedSection(keys, crown);
  const stations = stationsOf(keys);
  const rings = loft({ stations, section, classify });
  capBuilder.face(fullOutline(rings[0], stations[0]), [0, 0, -1], capColor);
  capBuilder.face(fullOutline(rings[rings.length - 1], stations[stations.length - 1]), [0, 0, 1], capColor);
}

/** 沿著車輪外圍的弧形擋泥板（前後輪用） */
function fender(builder, center, radius, from, to, width, color, segments = 6) {
  const point = (phi) => [0, center[1] + Math.cos(phi) * radius, center[2] - Math.sin(phi) * radius];
  for (let k = 0; k < segments; k++) {
    const a = from + ((to - from) * k) / segments;
    const b = from + ((to - from) * (k + 1)) / segments;
    const mid = (a + b) / 2;
    builder.beam(point(a), point(b), width, 0.014, color, [0, Math.cos(mid), -Math.sin(mid)]);
  }
}

const _m = new Matrix4();
const _q = new Quaternion();
const _a = new Vector3();
const _b = new Vector3();
const UP = new Vector3(0, 1, 0);

/** 圓柱形的肢體（膠囊）：從 a 到 b，半徑 r */
function limb(builder, a, b, r, color, scale = [1, 1, 1]) {
  _a.fromArray(a);
  _b.fromArray(b);
  const length = _a.distanceTo(_b);
  const geometry = new CapsuleGeometry(r, Math.max(0.001, length), 3, 8);
  const dir = _b.clone().sub(_a).normalize();
  _q.setFromUnitVectors(UP, dir);
  _m.compose(_a.clone().add(_b).multiplyScalar(0.5), _q, new Vector3(...scale));
  builder.addGeometry(geometry, _m, color);
  geometry.dispose();
}

function sphere(builder, c, r, color, scale = [1, 1, 1], options = null) {
  const geometry = options
    ? new SphereGeometry(r, 14, 10, options.phiStart, options.phiLength, options.thetaStart, options.thetaLength)
    : new SphereGeometry(r, 12, 9);
  _m.compose(new Vector3(...c), _q.identity(), new Vector3(...scale));
  builder.addGeometry(geometry, _m, color);
  geometry.dispose();
}

/**
 * 機車騎士（坐在前座）：三個部分分開，顏色才能每台不一樣
 *   fixed 皮膚、褲子、鞋子（固定顏色）；shirt 上衣（每台車換顏色）；helmet 安全帽（每台車換顏色）
 */
function buildRider() {
  const fixed = new PartBuilder();
  const shirt = new PartBuilder();
  const helmet = new PartBuilder();
  const W = COLORS.white;
  // 下半身
  fixed.obox([0, 0.93, 0.3], [0.16, 0, 0], [0, 0.07, 0], [0, 0, 0.11], PANTS);
  for (const s of [1, -1]) {
    limb(fixed, [s * 0.1, 0.93, 0.3], [s * 0.15, 0.83, -0.12], 0.075, PANTS);
    limb(fixed, [s * 0.15, 0.83, -0.12], [s * 0.13, 0.44, -0.19], 0.06, PANTS);
    fixed.obox([s * 0.13, 0.395, -0.25], [0.05, 0, 0], [0, 0.035, 0], [0, 0, 0.1], SHOES);
    // 手
    sphere(fixed, [s * 0.27, 1.045, -0.455], 0.042, SKIN, [1, 0.85, 1.1]);
  }
  // 脖子、臉
  limb(fixed, [0, 1.4, 0.17], [0, 1.49, 0.15], 0.05, SKIN);
  sphere(fixed, [0, 1.585, 0.135], 0.1, SKIN, [0.92, 1.05, 1]);
  // 上衣：身體、手臂
  limb(shirt, [0, 0.98, 0.29], [0, 1.33, 0.19], 0.13, W, [1.35, 1, 1]);
  for (const s of [1, -1]) {
    limb(shirt, [s * 0.19, 1.35, 0.17], [s * 0.24, 1.17, -0.1], 0.052, W);
    limb(shirt, [s * 0.24, 1.17, -0.1], [s * 0.265, 1.06, -0.4], 0.045, W);
  }
  // 安全帽（3/4 罩，前面留臉的開口）
  sphere(helmet, [0, 1.615, 0.15], 0.138, W, [1, 0.96, 1.08], {
    phiStart: Math.PI * 1.5 + 0.75,
    phiLength: Math.PI * 2 - 1.5,
    thetaStart: 0,
    thetaLength: Math.PI * 0.62,
  });
  helmet.beam([-0.12, 1.66, 0.04], [0.12, 1.66, 0.04], 0.04, 0.02, W); // 帽簷
  return { fixed, shirt, helmet };
}

/** 機車：車身、座墊、龍頭（會跟著轉向）、騎士 */
export function buildScooter(spec) {
  const parts = newParts();
  const paint = { builder: parts.paint, color: COLORS.white };
  const black = { builder: parts.trim, color: COLORS.black };
  const inner = { builder: parts.trim, color: INNER };
  const mat = { builder: parts.trim, color: MAT };

  // ---- 主車身 ----
  roundedPart(
    BODY_KEYS,
    (cell) => {
      const { tag, z } = cell;
      if (tag === 'under' || tag === 'edge') return black;
      if (z > -0.4 && z < -0.37) return inner; // 擋風板內側（面對騎士的腳）
      if (z > 0.06 && z < 0.1) return inner;
      if (z >= -0.37 && z <= 0.06) return tag === 'top' ? mat : paint;
      return paint;
    },
    COLORS.white,
    parts.paint,
  );
  // ---- 座墊 ----
  roundedPart(SEAT_KEYS, () => black, COLORS.black, parts.trim, 0.008);

  // ---- 龍頭（另外一組，跟著方向盤轉）----
  const steer = { paint: new PartBuilder(), trim: new PartBuilder(), glass: new PartBuilder(), lights: new PartBuilder() };
  roundedPart(BAR_KEYS, () => ({ builder: steer.paint, color: COLORS.white }), COLORS.white, steer.paint);
  // 頭燈
  rectZ(steer.trim, 0, 1.0, 0.19, 0.05, -0.583, -1, COLORS.lampHousing);
  rectZ(steer.glass, 0, 1.0, 0.17, 0.035, -0.586, -1, COLORS.lens);
  rectZ(steer.lights, 0, 1.0, 0.2, 0.06, -0.59, -1, CH_HEAD);
  // 儀表區（駕駛艙會在上面畫速度表）
  steer.trim.obox([0, 1.085, -0.475], [0.085, 0, 0], [0, 0.006, 0.004], [0, -0.03, 0.045], COLORS.gloss);
  for (const s of [1, -1]) {
    steer.trim.cylinder([s * 0.27, 1.04, -0.46], [1, 0, 0], 0.019, 0.13, 8, COLORS.rubber);
    steer.glass.cylinder([s * 0.34, 1.04, -0.46], [1, 0, 0], 0.016, 0.012, 8, COLORS.chrome);
    steer.glass.beam([s * 0.19, 1.055, -0.49], [s * 0.32, 1.045, -0.515], 0.012, 0.008, COLORS.chrome);
    // 後照鏡
    steer.trim.beam([s * 0.16, 1.07, -0.47], [s * 0.27, 1.27, -0.445], 0.012, 0.012, COLORS.gloss);
    steer.trim.obox([s * 0.29, 1.3, -0.445], [0.06, 0, 0], [0, 0.035, 0], [0, 0, 0.016], COLORS.gloss);
    rectZ(steer.glass, s * 0.29, 1.3, 0.105, 0.058, -0.428, 1, COLORS.mirror);
    // 前叉
    steer.trim.beam([s * 0.075, 0.96, -0.52], [s * 0.075, 0.25, -0.65], 0.034, 0.034, COLORS.darkMetal, [0, 0, 1]);
  }
  fender(steer.paint, [0, 0.25, -0.65], 0.29, -0.3, 1.15, 0.13, COLORS.white);

  // ---- 車頭的定位燈、方向燈 ----
  const zf = -0.623;
  rectZ(parts.trim, 0, 0.74, 0.12, 0.03, zf, -1, COLORS.drl);
  rectZ(parts.lights, 0, 0.74, 0.14, 0.045, zf - 0.004, -1, CH_HEAD);
  for (const s of [1, -1]) rectZ(parts.trim, s * 0.085, 0.84, 0.05, 0.035, zf, -1, COLORS.amber);

  // ---- 車尾：尾燈、方向燈、車牌、擋泥板、扶手 ----
  const zr = 0.933;
  rectZ(parts.trim, 0, 0.675, 0.13, 0.05, zr, 1, COLORS.lampTail);
  rectZ(parts.lights, 0, 0.675, 0.15, 0.06, zr + 0.004, 1, CH_TAIL);
  for (const s of [1, -1]) rectZ(parts.trim, s * 0.08, 0.675, 0.03, 0.04, zr + 0.002, 1, COLORS.amber);
  parts.trim.obox([0, 0.53, 0.95], [0.05, 0, 0], [0, 0.09, 0], [0, 0, 0.025], COLORS.black);
  plate(parts, 'scooter', 0, 0.5, 0.978, 1, 0.17, 0.1);
  fender(parts.trim, [0, 0.25, 0.65], 0.28, -1.55, -0.45, 0.12, COLORS.black, 4);
  for (const s of [1, -1]) parts.glass.beam([s * 0.13, 0.86, 0.6], [s * 0.12, 0.9, 0.86], 0.02, 0.02, COLORS.darkMetal);
  parts.glass.beam([-0.125, 0.9, 0.86], [0.125, 0.9, 0.86], 0.02, 0.02, COLORS.darkMetal);

  // ---- 引擎（左邊）、排氣管（右邊）----
  parts.trim.box(-0.2, 0.12, 0.18, -0.08, 0.36, 0.72, COLORS.darkMetal);
  parts.trim.box(-0.218, 0.15, 0.25, -0.2, 0.33, 0.68, COLORS.metal);
  parts.trim.cylinder([0.17, 0.3, 0.62], [0, 0, 1], 0.055, 0.5, 10, COLORS.gloss);
  parts.glass.box(0.2, 0.27, 0.45, 0.235, 0.35, 0.8, COLORS.chrome);
  parts.trim.box(0.08, 0.2, 0.3, 0.2, 0.26, 0.42, COLORS.darkMetal);

  const rider = buildRider();
  const wheels = [-1, 1].map((sign) => ({
    x: 0,
    y: spec.wheelRadius,
    z: (sign * spec.wheelbase) / 2,
    radius: spec.wheelRadius,
    width: spec.wheelWidth,
    steer: sign < 0,
    style: 'scooter',
  }));

  const cabin = {
    kind: 'scooter',
    eye: [0, spec.eyeHeight, 0.06],
    viewPitch: -0.3, // 往下看一點，看得到儀表和握著把手的手
    fov: 70,
    pivotZ: SCOOTER_PIVOT_Z,
    grips: [
      [-0.27, 1.04, -0.46],
      [0.27, 1.04, -0.46],
    ],
    shoulders: [
      [-0.19, 1.35, 0.17],
      [0.19, 1.35, 0.17],
    ],
    speedo: { center: [0, 1.093, -0.475], width: 0.15, height: 0.075, tilt: -0.85 },
    sideMirrors: [1, -1].map((s) => ({ x: s * 0.29, y: 1.3, z: -0.425, w: 0.1, h: 0.055, side: s, steer: true })),
    rearCamera: [0, 1.35, 1.0],
  };
  // 轉向軸：通過前輪軸心，往後上方傾斜（前叉的方向）
  const steerPivot = [0, spec.wheelRadius, -spec.wheelbase / 2];
  const steerAxis = [0, 0.9836, 0.1801];
  return { parts, steer, rider, wheels, cabin, steerPivot, steerAxis, frontZ: -0.92, rearZ: 0.98 };
}
