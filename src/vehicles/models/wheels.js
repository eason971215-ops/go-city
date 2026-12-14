import { PartBuilder } from '../PartBuilder.js';
import { COLORS, rgb } from './common.js';

const TIRE = rgb('#1b1c1e');
const SIDEWALL = rgb('#232426');
const ALLOY = rgb('#b8bec5');
const INSIDE = rgb('#16171a');
const DISC = rgb('#6c7075');
const STEEL = rgb('#d8dbde');
const SCOOTER_RIM = rgb('#2a2c2f');

/**
 * 繞著 x 軸旋轉一條輪廓線做出圓形的面（輪胎、輪圈）。
 * profile：[[半徑, x], ...]；segments：一圈分幾段
 */
function lathe(builder, profile, segments, color) {
  // 每個輪廓點的法線（相鄰兩段的平均，輪胎表面看起來是圓滑的）
  const segNormals = [];
  for (let p = 0; p < profile.length - 1; p++) {
    const dr = profile[p + 1][0] - profile[p][0];
    const dx = profile[p + 1][1] - profile[p][1];
    const length = Math.hypot(dr, dx) || 1;
    segNormals.push([dx / length, -dr / length]); // [半徑方向, x 方向]
  }
  const pointNormals = profile.map((_, p) => {
    const a = segNormals[Math.max(0, p - 1)];
    const b = segNormals[Math.min(segNormals.length - 1, p)];
    const nr = a[0] + b[0];
    const nx = a[1] + b[1];
    const length = Math.hypot(nr, nx) || 1;
    return [nr / length, nx / length];
  });
  const P = (r, x, angle) => [x, Math.cos(angle) * r, Math.sin(angle) * r];
  const N = ([nr, nx], angle) => [nx, Math.cos(angle) * nr, Math.sin(angle) * nr];
  for (let k = 0; k < segments; k++) {
    const a0 = (k / segments) * Math.PI * 2;
    const a1 = ((k + 1) / segments) * Math.PI * 2;
    for (let p = 0; p < profile.length - 1; p++) {
      const [r0, x0] = profile[p];
      const [r1, x1] = profile[p + 1];
      const n0 = pointNormals[p];
      const n1 = pointNormals[p + 1];
      builder.smoothQuad([P(r0, x0, a0), P(r0, x0, a1), P(r1, x1, a1), P(r1, x1, a0)], [N(n0, a0), N(n0, a1), N(n1, a1), N(n1, a0)], color);
    }
  }
}

/** 平的圓盤（朝 +x 或 -x） */
function disc(builder, x, r0, r1, segments, color, facing = 1) {
  for (let k = 0; k < segments; k++) {
    const a0 = (k / segments) * Math.PI * 2;
    const a1 = ((k + 1) / segments) * Math.PI * 2;
    const p = (r, a) => [x, Math.cos(a) * r, Math.sin(a) * r];
    if (r0 <= 0.0001) builder.face([p(0, a0), p(r1, a0), p(r1, a1)], [facing, 0, 0], color);
    else builder.face([p(r0, a0), p(r1, a0), p(r1, a1), p(r0, a1)], [facing, 0, 0], color);
  }
}

/** 輪胎：內外兩側的胎壁是圓的，胎面平的 */
function tire(builder, segments, rim = 0.66) {
  lathe(
    builder,
    [
      [rim, -0.42],
      [0.8, -0.5],
      [0.94, -0.47],
      [1, -0.34],
      [1, 0.34],
      [0.94, 0.47],
      [0.8, 0.5],
      [rim, 0.42],
    ],
    segments,
    TIRE,
  );
  // 胎壁上的一圈細線（看得出輪胎在轉）
  disc(builder, 0.497, 0.78, 0.8, segments, SIDEWALL);
  disc(builder, -0.42, 0, rim, 12, INSIDE, -1);
}

/** 依照款式產生車輪幾何體：半徑 1、寬度 1、輪軸沿著 x 軸、輪圈朝 +x（左邊的車輪會轉 180 度） */
export function createWheel(style) {
  const b = new PartBuilder();
  if (style === 'alloy' || style === 'scooter') {
    const rimColor = style === 'scooter' ? SCOOTER_RIM : ALLOY;
    const segments = style === 'scooter' ? 18 : 20;
    tire(b, segments);
    disc(b, 0.43, 0.6, 0.67, segments, rimColor); // 輪圈外緣
    lathe(b, [[0.6, 0.43], [0.6, -0.25]], segments, INSIDE); // 輪圈內側
    disc(b, -0.25, 0, 0.6, 12, INSIDE); // 輪圈深處
    if (style === 'alloy') disc(b, -0.05, 0.27, 0.52, 16, DISC); // 煞車碟盤
    for (let k = 0; k < 5; k++) {
      const angle = (k / 5) * Math.PI * 2;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const width = style === 'scooter' ? 0.09 : 0.15;
      b.beam([0.4, c * 0.15, s * 0.15], [0.4, c * 0.62, s * 0.62], width, 0.07, rimColor, [1, 0, 0]);
    }
    disc(b, 0.445, 0, 0.17, 10, rimColor);
    disc(b, 0.45, 0, 0.065, 8, COLORS.gloss);
    if (style === 'alloy') {
      for (let k = 0; k < 5; k++) {
        const angle = ((k + 0.5) / 5) * Math.PI * 2;
        b.box(0.444, Math.cos(angle) * 0.11 - 0.015, Math.sin(angle) * 0.11 - 0.015, 0.462, Math.cos(angle) * 0.11 + 0.015, Math.sin(angle) * 0.11 + 0.015, COLORS.chrome);
      }
    }
  } else {
    // 貨車、公車：鋼圈（白色烤漆，上面有幾個洞），中間凸出的輪轂
    const segments = 20;
    const holes = style === 'bus' ? 8 : 6;
    tire(b, segments, 0.7);
    disc(b, 0.4, 0.64, 0.71, segments, STEEL);
    lathe(b, [[0.64, 0.4], [0.6, 0.3]], segments, STEEL);
    disc(b, 0.3, 0.2, 0.6, segments, STEEL);
    for (let k = 0; k < holes; k++) {
      const angle = ((k + 0.5) / holes) * Math.PI * 2;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      b.obox([0.303, c * 0.42, s * 0.42], [0.002, 0, 0], [0, c * 0.07, s * 0.07], [0, -s * 0.045, c * 0.045], INSIDE);
    }
    lathe(b, [[0.2, 0.3], [0.19, 0.44], [0.12, 0.47]], 12, style === 'bus' ? COLORS.chrome : rgb('#3c4045'));
    disc(b, 0.47, 0, 0.12, 10, COLORS.darkMetal);
    for (let k = 0; k < holes; k++) {
      const angle = (k / holes) * Math.PI * 2;
      const c = Math.cos(angle) * 0.25;
      const s = Math.sin(angle) * 0.25;
      b.box(0.3, c - 0.018, s - 0.018, 0.34, c + 0.018, s + 0.018, COLORS.chrome);
    }
  }
  return b;
}
