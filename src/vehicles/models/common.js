import { Color } from 'three';
import { PartBuilder } from '../PartBuilder.js';
import { DECAL_UV } from '../decals.js';

/** 十六進位顏色 → 線性色彩空間的 [r, g, b]（頂點顏色一定要用線性的值） */
export const rgb = (hex) => {
  const c = new Color(hex);
  return [c.r, c.g, c.b];
};

/** 車身各部位的顏色 */
export const COLORS = {
  white: [1, 1, 1],
  under: rgb('#111214'),
  black: rgb('#1b1c1f'), // 黑色塑膠：保險桿下緣、側裙
  gloss: rgb('#0b0c0e'), // 亮黑：車窗框、B 柱
  rubber: rgb('#1c1d1f'),
  grille: rgb('#121316'),
  slat: rgb('#2a2c30'),
  wiper: rgb('#0e0f11'),
  lampHousing: rgb('#2b3036'),
  drl: rgb('#eef2f5'),
  lampTail: rgb('#5e090e'),
  lampTailBright: rgb('#a8121a'),
  amber: rgb('#cf801c'),
  reverse: rgb('#d6d6d6'),
  reflector: rgb('#7a1015'),
  plateFrame: rgb('#1d1e21'),
  metal: rgb('#8a9096'),
  darkMetal: rgb('#44484d'),
  // 玻璃批次（反光材質）
  glass: rgb('#0c1319'),
  windshield: rgb('#131d26'),
  chrome: rgb('#c2c7cd'),
  mirror: rgb('#86919b'),
  lens: rgb('#e4e9ee'),
  reflector3d: rgb('#6a737c'), // [汽車細節] 頭燈的反光罩（玻璃批次，會反光）
};

/** 燈光批次的頂點顏色＝通道：r 尾燈與煞車燈、g 頭燈、b 招牌燈（亮度由每台車的顏色決定） */
export const CH_TAIL = [1, 0, 0];
export const CH_HEAD = [0, 1, 0];
export const CH_SIGN = [0, 0, 1];

/** 一台車的四個材質批次：烤漆、飾件（黑色塑膠、車燈外殼、車牌…）、玻璃與鍍鉻、發光的燈 */
export function newParts() {
  return { paint: new PartBuilder(), trim: new PartBuilder(), glass: new PartBuilder(), lights: new PartBuilder() };
}

/**
 * 貼在車頭或車尾（z 平面上）的長方形；facing -1 朝前、+1 朝後。
 * uvs 有給的話，文字從觀看者的左邊讀到右邊（站在車子前面看，觀看者的左邊是車子的右邊）。
 */
export function rectZ(builder, cx, cy, w, h, z, facing, color, uvs = null) {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const y0 = cy - h / 2;
  const y1 = cy + h / 2;
  const points =
    facing > 0
      ? [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]]
      : [[x1, y0, z], [x0, y0, z], [x0, y1, z], [x1, y1, z]];
  builder.face(points, [0, 0, facing], color, uvs);
}

/** 貼在車身側面（x 平面上）的長方形：side +1 右側、-1 左側；文字從車尾讀向車頭（右側）或車頭讀向車尾（左側） */
export function rectX(builder, x, cz, cy, length, h, side, color, uvs = null) {
  const z0 = cz - length / 2;
  const z1 = cz + length / 2;
  const y0 = cy - h / 2;
  const y1 = cy + h / 2;
  const points =
    side > 0
      ? [[x, y0, z1], [x, y0, z0], [x, y1, z0], [x, y1, z1]]
      : [[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]];
  builder.face(points, [side, 0, 0], color, uvs);
}

/** 車牌：深色底座＋車牌貼圖 */
export function plate(parts, plateKey, cx, cy, z, facing, w = 0.33, h = 0.138) {
  const uvs = typeof plateKey === 'number' ? DECAL_UV.plates[plateKey] : DECAL_UV[`${plateKey}Plate`];
  rectZ(parts.trim, cx, cy, w + 0.03, h + 0.03, z, facing, COLORS.plateFrame);
  rectZ(parts.trim, cx, cy, w, h, z + facing * 0.004, facing, COLORS.white, uvs);
}

/** 頭燈：反光罩（[汽車細節] 會反射天空，白天看得出是燈）、兩顆投射燈、日行燈、外側的方向燈，外面再貼一片會發光的片子 */
export function headlight(parts, cx, cy, w, h, z, facing = -1) {
  rectZ(parts.trim, cx, cy, w + 0.02, h + 0.02, z + facing * 0.001, facing, COLORS.lampHousing); // 燈殼邊框
  rectZ(parts.glass, cx, cy, w, h, z + facing * 0.002, facing, COLORS.reflector3d);
  const d = facing * 0.004;
  if (Math.abs(cx) > 0.1) rectZ(parts.trim, cx + Math.sign(cx) * w * 0.43, cy + h * 0.08, w * 0.12, h * 0.56, z + d, facing, COLORS.amber); // 方向燈（外側）
  const r = Math.min(h * 0.34, w * 0.15);
  for (const f of [-0.22, 0.18]) rectZ(parts.glass, cx + f * w, cy + h * 0.08, r * 2, r * 2, z + d, facing, COLORS.lens);
  rectZ(parts.trim, cx, cy - h * 0.36, w * 0.92, h * 0.14, z + d, facing, COLORS.drl);
  rectZ(parts.lights, cx, cy, w * 1.04, h * 1.1, z + d * 2, facing, CH_HEAD);
}

/** 尾燈：暗紅色燈殼、亮紅色燈條、方向燈、倒車燈，外面貼一片會發光的片子（踩煞車時變亮） */
export function taillight(parts, cx, cy, w, h, z, inner, facing = 1) {
  rectZ(parts.trim, cx, cy, w, h, z, facing, COLORS.lampTail);
  const d = facing * 0.004;
  rectZ(parts.trim, cx, cy + h * 0.22, w * 0.94, h * 0.3, z + d, facing, COLORS.lampTailBright);
  rectZ(parts.trim, cx + inner * w * 0.3, cy - h * 0.26, w * 0.3, h * 0.32, z + d, facing, COLORS.amber);
  rectZ(parts.trim, cx + inner * w * 0.02, cy - h * 0.26, w * 0.22, h * 0.32, z + d, facing, COLORS.reverse);
  rectZ(parts.lights, cx - inner * w * 0.12, cy + h * 0.05, w * 0.8, h * 1.05, z + d * 2, facing, CH_TAIL);
}

/** 依照「重要位置」和「最大間距」排出放樣用的斷面位置（重複的位置會合併） */
export function makeStations(z0, z1, important, maxStep) {
  const list = [z0, z1, ...important.filter((z) => z > z0 && z < z1)].sort((a, b) => a - b);
  const out = [];
  for (const z of list) {
    if (out.length > 0 && z - out[out.length - 1] < 0.0015) continue;
    const prev = out.length > 0 ? out[out.length - 1] : null;
    if (prev !== null && z - prev > maxStep) {
      const n = Math.ceil((z - prev) / maxStep);
      for (let k = 1; k < n; k++) out.push(prev + ((z - prev) * k) / n);
    }
    out.push(z);
  }
  return out;
}

/** 輪拱附近要多放一些斷面：拱的兩側各一對（垂直的邊）、拱頂再平均分幾段 */
export function archStations(za, radius, segments = 8) {
  const list = [za - radius - 0.003, za + radius + 0.003];
  for (let k = 0; k <= segments; k++) {
    const angle = Math.PI * (k / segments);
    list.push(za - Math.cos(angle) * (radius - 0.003));
  }
  return list;
}

/** 輪拱：車身底部在車輪附近被挖成半圓 */
export function archBottom(z, base, axles, wheelRadius, archRadius) {
  let y = base;
  for (const za of axles) {
    const dz = Math.abs(z - za);
    if (dz < archRadius) y = Math.max(y, wheelRadius + Math.sqrt(archRadius * archRadius - dz * dz));
  }
  return y;
}

/** 四分之一圓的倒角：d 是離端點的距離，r 是倒角長度；回傳要內縮的比例（端點 1 → 倒角結束 0） */
export function roundIn(d, r) {
  if (d >= r) return 0;
  const t = 1 - d / r;
  return 1 - Math.sqrt(Math.max(0, 1 - t * t));
}
