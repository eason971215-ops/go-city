import { gaugeOnSightLine, pitchForGauge } from './car.js';
import { clipPolygonY, fullOutline, loft } from '../PartBuilder.js';
import { DECAL_UV } from '../decals.js';
import {
  CH_SIGN,
  CH_TAIL,
  COLORS,
  archBottom,
  archStations,
  headlight,
  makeStations,
  newParts,
  plate,
  rectX,
  rectZ,
  rgb,
  roundIn,
} from './common.js';

const TEAL = rgb('#0f8f86');
const ORANGE = rgb('#ef7d22');
const AC_UNIT = rgb('#d3d7da');
const FLOOR = 0.32; // 低地板公車：車身底部離地高度
const WIN0 = 1.12; // 側窗下緣
const WIN1 = 2.6; // 側窗上緣
const ROOF = 3.0;

/**
 * 市區公車（11 公尺）：大片側窗、右側前門與中門、車頭 LED 路線看板、車頂冷氣。
 * 台灣靠右行駛，車門在右邊（x > 0）。
 */
export function buildBus(spec) {
  const parts = newParts();
  const hl = spec.length / 2;
  const W2 = spec.width / 2;
  const zF = -hl;
  const zR = hl;
  const axles = [-spec.wheelbase / 2, spec.wheelbase / 2];
  const archR = spec.wheelRadius + 0.05;
  const halfW = (z) => W2 - 0.07 * roundIn(z - zF, 0.3) - 0.06 * roundIn(zR - z, 0.25);
  const bottomY = (z) => archBottom(z, FLOOR + 0.06 * roundIn(z - zF, 0.4) + 0.08 * roundIn(zR - z, 0.6), axles, spec.wheelRadius, archR);

  function section(z) {
    const w = halfW(z);
    const points = [];
    let last = -Infinity;
    const push = (x, y, tag) => {
      last = Math.max(y, last + 0.002);
      points.push([x, last, tag]);
    };
    const yb = bottomY(z);
    push(0, yb, 'under');
    push(w - 0.07, yb, 'rocker');
    push(w, yb + 0.07, 'low');
    push(w, 0.44, 'stripe');
    push(w, 0.74, 'side');
    push(w, WIN0, 'win');
    push(w, WIN1, 'top');
    push(w, 2.8, 'corner');
    push(w - 0.06, 2.94, 'corner');
    push(w - 0.2, ROOF, 'roof');
    push(0, ROOF + 0.04, 'end');
    return points;
  }

  // 側面的分段：右側車門、窗框柱子、車窗
  const doors = [
    [zF + 0.2, zF + 1.22],
    [-0.1, 1.15],
  ];
  const winStart = zF + 0.2;
  const winEnd = zR - 0.4;
  const posts = [winStart, zF + 1.27];
  const count = 7;
  for (let k = 1; k <= count; k++) posts.push(zF + 1.27 + ((winEnd - (zF + 1.27)) * k) / count);
  function zone(z, side) {
    if (side > 0) {
      for (const [a, b] of doors) {
        if (z > a && z < b) {
          if (z < a + 0.05 || z > b - 0.05 || Math.abs(z - (a + b) / 2) < 0.025) return 'doorFrame';
          return 'door';
        }
      }
    }
    if (z < winStart || z > winEnd) return 'paint';
    for (const p of posts) if (Math.abs(z - p) < 0.045) return 'post';
    return 'glass';
  }
  const isWindow = (tag, z, side) => {
    const zn = zone(z, side);
    if (zn === 'door') return tag === 'stripe' || tag === 'side' || tag === 'win';
    return tag === 'win' && zn === 'glass';
  };

  const T = {
    paint: { builder: parts.paint, color: COLORS.white },
    teal: { builder: parts.trim, color: TEAL },
    black: { builder: parts.trim, color: COLORS.black },
    gloss: { builder: parts.trim, color: COLORS.gloss },
    under: { builder: parts.trim, color: COLORS.under },
    glass: { builder: parts.glass, color: COLORS.glass },
  };
  const important = [zF + 0.02, zF + 0.06, zF + 0.12, zF + 0.2, zF + 0.3, zR - 0.25, zR - 0.15, zR - 0.08, zR - 0.03, zR - 0.01];
  for (const [a, b] of doors) important.push(a, a + 0.05, (a + b) / 2 - 0.025, (a + b) / 2 + 0.025, b - 0.05, b);
  for (const p of posts) important.push(p - 0.045, p + 0.045);
  important.push(winEnd);
  for (const za of axles) important.push(...archStations(za, archR, 8));
  const stations = makeStations(zF, zR, important, 0.5);

  const rings = loft({
    stations,
    section,
    classify(cell) {
      const { tag, z, side } = cell;
      if (tag === 'under') return T.under;
      if (tag === 'rocker') return T.black;
      const zn = zone(z, side);
      if (zn === 'door' || zn === 'doorFrame') {
        if (tag === 'low') return T.gloss;
        if (tag === 'stripe' || tag === 'side' || tag === 'win') return zn === 'doorFrame' ? T.gloss : T.glass;
      }
      if (tag === 'stripe') return T.teal;
      if (tag === 'win') return zn === 'glass' ? T.glass : zn === 'post' ? T.gloss : T.paint;
      return T.paint;
    },
  });

  // ---- 車頭：下半部烤漆、擋風玻璃、路線看板 ----
  const front = fullOutline(rings[0], zF);
  const wF = halfW(zF);
  const band = (polygon, outward, y0, y1, builder, color) => {
    const piece = clipPolygonY(polygon, y0, y1);
    if (piece.length >= 3) builder.face(piece, outward, color);
  };
  band(front, [0, 0, -1], -1, 0.98, parts.paint, COLORS.white);
  band(front, [0, 0, -1], 0.98, 1.04, parts.trim, COLORS.gloss);
  band(front, [0, 0, -1], 1.04, 2.56, parts.glass, COLORS.windshield);
  band(front, [0, 0, -1], 2.56, 2.98, parts.trim, COLORS.gloss);
  band(front, [0, 0, -1], 2.98, 9, parts.paint, COLORS.white);
  const zf = zF - 0.003;
  for (const side of [1, -1]) {
    rectZ(parts.trim, side * (wF - 0.04), 1.8, 0.08, 1.52, zf, -1, COLORS.gloss);
    headlight(parts, side * (wF - 0.32), 0.64, 0.38, 0.15, zf, -1);
    rectZ(parts.trim, side * (wF - 0.07), 0.64, 0.08, 0.13, zf, -1, COLORS.amber);
  }
  rectZ(parts.trim, 0, 2.77, 1.92, 0.24, zf - 0.002, -1, COLORS.white, DECAL_UV.busSign);
  rectZ(parts.lights, 0, 2.77, 1.92, 0.24, zf - 0.006, -1, CH_SIGN, DECAL_UV.busSign);
  parts.trim.box(-W2 + 0.04, 0.28, zF - 0.06, W2 - 0.04, 0.47, zF + 0.08, COLORS.black);
  plate(parts, 'bus', 0, 0.375, zF - 0.065, -1, 0.3, 0.125);
  // 雨刷
  parts.trim.beam([-1.0, 1.1, zF - 0.012], [-0.08, 1.12, zF - 0.012], 0.03, 0.016, COLORS.wiper, [0, 0, 1]);
  parts.trim.beam([0.06, 1.12, zF - 0.012], [0.98, 1.1, zF - 0.012], 0.03, 0.016, COLORS.wiper, [0, 0, 1]);

  // ---- 車尾：保險桿、引擎散熱格柵、後窗、尾燈、路線號碼 ----
  const back = fullOutline(rings[rings.length - 1], zR);
  const wR = halfW(zR);
  band(back, [0, 0, 1], -1, 0.56, parts.trim, COLORS.black);
  band(back, [0, 0, 1], 0.56, 1.95, parts.paint, COLORS.white);
  band(back, [0, 0, 1], 1.95, 2.55, parts.glass, COLORS.glass);
  band(back, [0, 0, 1], 2.55, 9, parts.paint, COLORS.white);
  const zr = zR + 0.003;
  rectZ(parts.trim, 0, 1.15, 1.5, 0.72, zr, 1, COLORS.grille);
  for (let k = 0; k < 6; k++) rectZ(parts.trim, 0, 0.85 + k * 0.12, 1.44, 0.03, zr + 0.003, 1, COLORS.slat);
  for (const side of [1, -1]) {
    rectZ(parts.trim, side * (wR - 0.1), 1.2, 0.15, 0.9, zr, 1, COLORS.lampTail);
    rectZ(parts.trim, side * (wR - 0.1), 1.38, 0.13, 0.4, zr + 0.003, 1, COLORS.lampTailBright);
    rectZ(parts.trim, side * (wR - 0.1), 0.86, 0.13, 0.14, zr + 0.003, 1, COLORS.amber);
    rectZ(parts.lights, side * (wR - 0.1), 1.32, 0.17, 0.6, zr + 0.007, 1, CH_TAIL);
  }
  rectZ(parts.trim, 0, 2.72, 0.62, 0.31, zr + 0.002, 1, COLORS.white, DECAL_UV.busRoute);
  rectZ(parts.lights, 0, 2.72, 0.62, 0.31, zr + 0.006, 1, CH_SIGN, DECAL_UV.busRoute);
  parts.trim.box(-W2 + 0.06, 0.3, zR - 0.08, W2 - 0.06, 0.5, zR + 0.06, COLORS.black);
  plate(parts, 'bus', 0, 0.72, zr + 0.002, 1, 0.3, 0.125);

  // ---- 車身側面：橘色飾條、車身文字 ----
  for (const side of [1, -1]) {
    const x = side * (W2 + 0.003);
    const runs = side > 0 ? [[zF + 1.24, -0.12], [1.17, zR - 0.12]] : [[zF + 0.12, zR - 0.12]];
    for (const [a, b] of runs) rectX(parts.trim, x, (a + b) / 2, 0.78, b - a, 0.04, side, ORANGE);
    rectX(parts.trim, x + side * 0.002, -1.2, 0.93, 2.2, 0.26, side, COLORS.white, DECAL_UV.busSide);
  }

  // ---- 車頂冷氣、外後照鏡 ----
  parts.trim.box(-0.85, ROOF, -2.8, 0.85, ROOF + 0.24, 1.0, AC_UNIT, ['bottom']);
  for (const zz of [-2.1, -0.7]) rectZ(parts.trim, 0, ROOF + 0.12, 1.2, 0.14, zz, -1, COLORS.grille);
  parts.trim.box(-0.4, ROOF + 0.24, -1.45, 0.4, ROOF + 0.245, -0.45, COLORS.grille);
  const mirrors = [];
  for (const side of [1, -1]) {
    const x = side * (W2 + 0.12);
    const zm = zF - 0.3;
    parts.trim.beam([side * (W2 - 0.08), 2.58, zF + 0.12], [x, 2.64, zm], 0.04, 0.04, COLORS.gloss);
    parts.trim.beam([x, 2.64, zm], [x, 2.2, zm], 0.035, 0.035, COLORS.gloss, [0, 0, 1]);
    parts.trim.box(x - 0.07, 1.82, zm - 0.04, x + 0.07, 2.2, zm + 0.03, COLORS.gloss);
    rectZ(parts.glass, x, 2.01, 0.12, 0.34, zm + 0.033, 1, COLORS.mirror);
    mirrors.push({ x, y: 2.01, z: zm + 0.036, w: 0.12, h: 0.34, side });
  }

  const wheels = [];
  for (const z of axles) {
    const rear = z > 0;
    for (const side of [1, -1]) {
      wheels.push({
        x: side * (spec.track / 2 + (rear ? 0.05 : 0)),
        y: spec.wheelRadius,
        z,
        radius: spec.wheelRadius,
        width: rear ? spec.wheelWidth * 1.6 : spec.wheelWidth,
        steer: !rear,
        style: 'bus',
      });
    }
  }

  // 公車司機坐得高、方向盤幾乎是平的，儀表在方向盤前面的儀表台上
  const eye = [-0.68, spec.eyeHeight, zF + 1.15];
  // 方向盤幾乎是平的，儀表在方向盤上緣和中心之間；手握在 10 點和 2 點的位置
  const gauge = gaugeOnSightLine(eye, 0.66, 35, 0.42, 0.14);
  const cabin = {
    kind: 'bus',
    eye,
    viewPitch: pitchForGauge(eye, gauge, 0.3),
    fov: 72,
    steering: { center: [eye[0], eye[1] - 0.48, zF + 0.72], radius: 0.24, tilt: 1.0, hands: [Math.PI * 0.78, Math.PI * 0.22] },
    dash: { top: 1.02, rearZ: zF + 0.5, bottom: 0.62, frontZ: zF + 0.02, podTop: gauge.center[1] + 0.09, halfWidth: null, right: 0.2 },
    gauge,
    sideMirrors: mirrors,
    roofFrontZ: zF + 0.1,
    rearViewMirror: [0.15, 2.5, zF + 0.3],
    rearCamera: [0, 2.35, zR - 0.4],
    interior: {
      section,
      stations: stations.filter((z) => z > zF + 0.04 && z < zR - 0.04),
      isWindow,
      start: zF + 0.04,
      end: zR - 0.04,
      floorY: 0.5,
      frontBands: [[-9, 1.0], [2.58, 9]],
      rearBands: [[-9, 1.93], [2.57, 9]],
    },
  };
  return { parts, wheels, cabin, frontZ: zF, rearZ: zR };
}
