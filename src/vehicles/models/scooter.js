import { Color, Matrix3, Matrix4, Object3D, Vector3 } from 'three';
import { PartBuilder, fullOutline, loft } from '../PartBuilder.js';
import { CH_HEAD, CH_TAIL, COLORS, newParts, plate, rectZ, rgb } from './common.js';
import { lerp } from '../../utils/math.js';
import { createRandom } from '../../utils/random.js';
import { HEAD_DROP, HEAD_SIZE, NECK, morphFace, part } from '../../player/Anatomy.js'; // [人物細緻]
import { distinct, randomPerson } from '../../player/People.js';
import { RIDING, applyPose } from '../../player/Poses.js';
import { WHITE_UV } from '../decals.js';

const INNER = rgb('#2b2d30'); // 擋風板內側、座墊前方的灰色塑膠
const MAT = rgb('#18191b'); // 腳踏板的橡膠墊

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

const RIDERS = 10; // 幾種不同的騎士

/**
 * [人物細緻] 機車騎士：和路人同一套身體零件（player/Anatomy.js），擺成騎車的姿勢。做 RIDERS 個長得不一樣的人，每台車挑一個。
 * 每個人分成三個部分，顏色才能每台不一樣：
 *   fixed 臉、手、褲子、鞋子；shirt 外套（每台車換顏色）；helmet 安全帽（每台車換顏色）
 */
function buildRiders() {
  const rand = createRandom(2718);
  const looks = [];
  // 骨架：root（腳底）→ body → torso → 頭、手臂；body → 腿
  const node = (parent, x = 0, y = 0, z = 0) => {
    const o = new Object3D();
    o.position.set(x, y, z);
    parent?.add(o);
    return o;
  };
  const root = node(null, 0, 0.47, 0.3);
  const body = node(root);
  const torso = node(body);
  const head = node(torso, NECK[0], NECK[1] - HEAD_DROP, NECK[2]);
  const shoulders = [-1, 1].map((s) => node(torso, s * 0.196, 0.482, 0.005));
  const elbows = shoulders.map((o) => node(o, 0, -0.29, 0));
  const hips = [-1, 1].map((s) => node(body, s * 0.084, -0.04, 0));
  const knees = hips.map((o) => node(o, 0, -0.42, 0));
  applyPose({ hips, knees, shoulders, elbows, body, torso }, RIDING);
  head.rotation.x = 0.2; // 身體往前傾，頭抬起來看前面
  root.updateMatrixWorld(true);
  const matrix = new Matrix4();
  const scale = new Matrix4();
  const normalMatrix = new Matrix3();
  const p = new Vector3();
  const n = new Vector3();
  const c = new Color();

  return Array.from({ length: RIDERS }, () => {
    const look = distinct(() => randomPerson(rand, 18), looks);
    looks.push(look);
    const out = { look, fixed: new PartBuilder(), shirt: new PartBuilder(), helmet: new PartBuilder() };
    /** main、alt：顏色，或 'shirt'／'helmet'（每台車自己的顏色，放進另一個零件） */
    const add = (name, at, main, alt, size = [1, 1, 1], pivot = null) => {
      const g = part(name, 0);
      const { position, normal, color, mask, region } = g.attributes;
      matrix.copy(at.matrixWorld).multiply(scale.makeScale(...size));
      if (pivot) matrix.multiply(scale.makeTranslation(-pivot[0], -pivot[1], -pivot[2]));
      normalMatrix.getNormalMatrix(matrix);
      const paint = [main, alt].map((v) => (v === 'shirt' || v === 'helmet' ? [1, 1, 1] : c.set(v).toArray()));
      const index = g.index.array;
      const maps = { fixed: new Map(), shirt: new Map(), helmet: new Map() };
      for (let t = 0; t < index.length; t += 3) {
        const slot = mask.getX(index[t]) ? main : mask.getY(index[t]) ? alt : 'fixed';
        const kind = slot === 'shirt' || slot === 'helmet' ? slot : 'fixed';
        const builder = out[kind];
        for (let k = 0; k < 3; k++) {
          const i = index[t + k];
          let v = maps[kind].get(i);
          if (v === undefined) {
            p.fromBufferAttribute(position, i);
            if (region.getX(i) > 0) p.set(...morphFace([p.x, p.y, p.z], region.getX(i), look.face.a, look.face.b));
            p.applyMatrix4(matrix);
            n.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize();
            const tone = mask.getX(i) ? paint[0] : mask.getY(i) ? paint[1] : [1, 1, 1];
            v = builder.vertex([p.x, p.y, p.z], [n.x, n.y, n.z], WHITE_UV, [color.getX(i) * tone[0], color.getY(i) * tone[1], color.getZ(i) * tone[2]]);
            maps[kind].set(i, v);
          }
          builder.indices.push(v);
        }
      }
    };
    const { shape } = look;
    const limb = [shape.limb, 1, shape.limb];
    const headSize = look.face.head.map((v) => v * HEAD_SIZE);
    const sex = look.woman ? 'woman' : 'man';
    add('head', head, look.skin, look.hair, headSize, NECK);
    if (look.beard) add(`beard:${look.beard}`, head, look.hair, look.hair, headSize, NECK);
    if (look.glasses) add('glasses', head, look.glasses, look.glasses, headSize, NECK);
    if (look.mask) add('mask', head, look.mask, look.mask, headSize, NECK);
    add('helmet', head, 'helmet', 'helmet', headSize.map((v) => v * 1.01), NECK);
    add(`top:zip:${sex}`, torso, 'shirt', '#e8e6e0', [shape.shoulder, 1, shape.chest]);
    if (look.backpack) add('backpack', torso, look.backpack, look.backpack, [shape.shoulder, 1, shape.chest]);
    add(`pelvis:${sex}`, body, look.pants, look.pants, [shape.hip, 1, shape.belly]);
    for (const k of [0, 1]) {
      add('upperArm:long', shoulders[k], 'shirt', look.skin, limb);
      add(`forearm:long:${k ? 1 : -1}`, elbows[k], 'shirt', look.skin, limb);
      add('thigh:pants', hips[k], look.pants, look.skin, limb);
      add('shin:pants:sneaker', knees[k], look.pants, look.shoes, limb);
    }
    return out;
  });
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

  const rider = buildRiders();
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
