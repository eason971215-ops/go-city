import { CylinderGeometry, ExtrudeGeometry, Matrix4, Quaternion, Shape, SphereGeometry, Vector2, Vector3 } from 'three';
import { add, cross, curve, evalSection, gridSurface, loftPanel, normalize, scale, smooth, sub } from '../svj/geometry.js';
import { P1_SPEC } from './spec.js';

/**
 * V8 油電超跑的車身外型（原創車款，用程式自己建模；沒有任何真實廠牌的名稱、標誌或文字）。
 *
 * 造型重點：很低、很寬的中置引擎車身；車頭短，兩個角落是大進氣口，引擎蓋上兩個散熱出風口；
 * 水滴形的座艙（黑色碳纖維車頂＋車頂進氣管），車門往上往前打開（蝴蝶門），車門有很深的導流凹面，
 * 接到車門後方的大側進氣口；後輪拱上的肩線很高；車尾幾乎整片都是散熱網，外圍一圈細細的 C 字形尾燈，
 * 中間一支大排氣管，下面是大型擴散器，上面是可以升降的主動尾翼。
 *
 * 座標：x 往右、y 往上、z 往車尾（車頭朝 -Z），原點在車身正中央的地面上，單位公尺。
 * 主體是放樣曲面：沿著 z 每隔幾公分一個斷面。斷面上的關鍵點（右半邊，從下往上，再往中間）：
 *   0 側裙底　1 側裙外緣　2 側裙頂（稜線，也是車門下緣）　3～6 車門下半部（導流凹面、側進氣口）
 *   7 肩線（最寬處，稜線）　8～9 肩線上方　10 腰線＝葉子板稜線＝車窗下緣
 *   11 車窗上緣／A 柱外緣　12 擋風玻璃／車頂邊緣（引擎蓋板上是百葉窗外緣）　13 中間　14 中線
 */

export const FRONT = -2.294;
export const REAR = 2.294;
export const FA = P1_SPEC.frontAxle;
export const RA = P1_SPEC.rearAxle;
export const COWL = -0.86; // 擋風玻璃下緣
export const HEADER = -0.12; // 擋風玻璃上緣（車頂開始）
export const ROOF_END = 0.58; // 車頂結束、後窗開始
export const CABIN_END = 0.82; // 後窗結束、引擎蓋板開始
export const WINDOW_END = 0.5; // 側窗最後面的尖角
export const DOOR_Z0 = -0.8; // 車門前緣
export const DOOR_Z1 = 0.3; // 車門下半部的後緣（車窗那一段延伸到 WINDOW_END）
export const WING_BAY = 1.93; // 尾翼收起來時的前緣

// ---- 側面輪廓曲線 ----
export const W = curve([
  [FRONT, 0.6], [-2.27, 0.74], [-2.21, 0.83], [-2.1, 0.9], [-1.92, 0.942], [-1.68, 0.965], [-1.38, 0.973], [-1.08, 0.963],
  [-0.84, 0.94], [-0.55, 0.91], [-0.25, 0.896], [0.05, 0.904], [0.35, 0.928], [0.7, 0.958], [1.05, 0.972], [1.45, 0.972],
  [1.8, 0.958], [2.05, 0.94], [2.2, 0.922], [REAR, 0.905],
]);
// 肩線（側面最寬的稜線）：在前後輪拱上方隆起，一定要比輪拱開口高（不然車身表面會往內折）
export const SH = curve([
  [FRONT, 0.42], [-2.22, 0.455], [-2.0, 0.48], [-1.82, 0.575], [-1.62, 0.672], [-1.45, 0.732], [-1.3, 0.752], [-1.15, 0.735],
  [-1.0, 0.682], [-0.86, 0.61], [-0.72, 0.54], [-0.5, 0.505], [-0.35, 0.51], [0.0, 0.56], [0.3, 0.655], [0.55, 0.715],
  [0.85, 0.745], [1.05, 0.782], [1.25, 0.802], [1.5, 0.802], [1.7, 0.772], [1.85, 0.728], [2.05, 0.66], [2.2, 0.615], [REAR, 0.6],
]);
export const TOP = curve([
  [FRONT, 0.5], [-2.27, 0.53], [-2.22, 0.56], [-2.12, 0.595], [-1.95, 0.628], [-1.7, 0.662], [-1.4, 0.698], [-1.15, 0.735],
  [-0.98, 0.77], [COWL, 0.8], [-0.62, 0.935], [-0.38, 1.045], [HEADER, 1.135], [0.08, 1.172], [0.28, 1.186], [0.45, 1.18],
  [ROOF_END, 1.165], [CABIN_END, 1.12], [1.05, 1.08], [1.35, 1.045], [1.65, 1.02], [1.88, 1.006], [WING_BAY, 0.99],
  [2.0, 0.978], [2.15, 0.974], [REAR, 0.972],
]);
export const BELT_X = curve([
  [FRONT, 0.53], [-2.25, 0.65], [-2.15, 0.76], [-2.0, 0.83], [-1.75, 0.862], [-1.45, 0.87], [-1.15, 0.855], [COWL, 0.815],
  [-0.6, 0.8], [-0.2, 0.79], [0.2, 0.778], [WINDOW_END, 0.775], [0.75, 0.84], [1.05, 0.885], [1.5, 0.895], [1.9, 0.878],
  [2.15, 0.855], [REAR, 0.84],
]);
// 腰線高度：前葉子板在前輪上方隆起（比引擎蓋中間高，引擎蓋是往中間凹的）
export const BELT_Y = curve([
  [FRONT, 0.47], [-2.25, 0.54], [-2.15, 0.6], [-2.0, 0.66], [-1.82, 0.728], [-1.62, 0.792], [-1.45, 0.826], [-1.3, 0.838],
  [-1.15, 0.834], [-1.0, 0.82], [COWL, 0.8],
  [-0.6, 0.84], [-0.2, 0.875], [0.2, 0.915], [WINDOW_END, 0.95], [0.75, 0.975], [1.05, 0.988], [1.5, 0.99], [1.9, 0.982],
  [2.15, 0.972], [REAR, 0.962],
]);
const RAIL_X = curve([
  [FRONT, 0.47], [COWL, 0.758], [-0.6, 0.692], [HEADER, 0.6], [0.15, 0.578], [0.35, 0.592], [WINDOW_END, 0.66], [0.75, 0.765],
  [1.1, 0.805], [1.6, 0.806], [2.0, 0.79], [REAR, 0.775],
]);
const RAIL_Y = curve([
  [FRONT, 0.48], [COWL, 0.825], [-0.6, 0.962], [HEADER, 1.1], [0.15, 1.132], [0.35, 1.118], [WINDOW_END, 1.04], [0.75, 0.998],
  [1.1, 0.998], [1.6, 0.994], [2.0, 0.984], [REAR, 0.968],
]);
const PIL_X = curve([
  [FRONT, 0.36], [COWL, 0.665], [-0.6, 0.605], [HEADER, 0.525], [0.15, 0.505], [0.35, 0.505], [ROOF_END, 0.48], [CABIN_END, 0.45],
  [1.2, 0.43], [1.7, 0.45], [2.1, 0.465], [REAR, 0.47],
]);
const PIL_DROP = curve([
  [FRONT, 0.002], [COWL, 0.016], [-0.6, 0.024], [HEADER, 0.03], [0.2, 0.034], [ROOF_END, 0.04], [CABIN_END, 0.045], [1.2, 0.04],
  [1.8, 0.028], [REAR, 0.01],
]);
const MID_F = curve([[FRONT, 0.5], [CABIN_END, 0.5], [CABIN_END + 0.15, 0.32], [REAR, 0.32]]);

// 輪拱：圓弧形的開口，dz 相對於輪軸
const FRONT_ARCH = curve([[-0.47, 0.2], [-0.44, 0.36], [-0.39, 0.49], [-0.31, 0.59], [-0.18, 0.67], [0, 0.705], [0.18, 0.67], [0.31, 0.59], [0.39, 0.49], [0.44, 0.36], [0.47, 0.2]]);
const REAR_ARCH = curve([[-0.5, 0.22], [-0.47, 0.38], [-0.42, 0.52], [-0.33, 0.63], [-0.2, 0.71], [0, 0.742], [0.2, 0.71], [0.33, 0.63], [0.42, 0.52], [0.47, 0.38], [0.5, 0.22]]);
export const FRONT_ARCH_SPAN = [-0.47, 0.47];
export const REAR_ARCH_SPAN = [-0.5, 0.5];

/** 車身側面最下緣的高度（輪拱的地方往上挖空） */
export function bottomY(z) {
  let y = z < FA ? 0.15 : z > RA + 0.5 ? 0.27 : 0.125;
  const df = z - FA;
  if (df > FRONT_ARCH_SPAN[0] && df < FRONT_ARCH_SPAN[1]) y = Math.max(y, FRONT_ARCH(df));
  const dr = z - RA;
  if (dr > REAR_ARCH_SPAN[0] && dr < REAR_ARCH_SPAN[1]) y = Math.max(y, REAR_ARCH(dr));
  return y;
}
export const inFrontArch = (z) => z - FA > FRONT_ARCH_SPAN[0] && z - FA < FRONT_ARCH_SPAN[1];
export const inRearArch = (z) => z - RA > REAR_ARCH_SPAN[0] && z - RA < REAR_ARCH_SPAN[1];

// 車門後方的大側進氣口：前緣是斜的（上面比較前面），一直到後輪拱前
export const INTAKE_DEPTH = 0.19;
export const intakeStart = (t) => 0.42 - 0.1 * t; // t：0 下緣 → 1 上緣
export const INTAKE_END = RA + REAR_ARCH_SPAN[0] - 0.02;
// 車頭兩個角落的大進氣口：包住車頭的轉角，到 FRONT_INTAKE_END 為止
export const FRONT_INTAKE_END = -2.04;
export const FRONT_INTAKE_DEPTH = 0.12;
const frontIntake = (z) => (z > FRONT_INTAKE_END + 0.006 ? 0 : FRONT_INTAKE_DEPTH * (1 - smooth(FRONT_INTAKE_END - 0.006, FRONT_INTAKE_END + 0.006, z)));
// 車門下半部的導流凹面（越往後越深，接到側進氣口）
const scoop = (z) => 0.062 * smooth(-0.75, 0.3, z) * (1 - smooth(0.4, 0.5, z));

export const CREASE_ROWS = new Set([1, 2, 7, 10, 11, 12]);

/** 斷面的關鍵點（右半邊） */
export function sectionKeys(z) {
  const w = W(z);
  const sh = SH(z);
  const top = TOP(z);
  const by = bottomY(z);
  const bx = BELT_X(z);
  const byl = BELT_Y(z);
  const lip = by > 0.17;
  const lb = lip ? by : 0.24;
  const lowY = (t) => lb + (sh - lb) * t;
  const sc = scoop(z);
  const keys = [
    lip ? [w - 0.08, by] : [w - 0.095, Math.max(0.125, by)],
    lip ? [w - 0.012, by] : [w - 0.05, 0.165],
    lip ? [w - 0.012, by] : [w - 0.04, 0.24],
    [w - 0.03, lowY(0.2)],
    [w - 0.04 - sc, lowY(0.42)],
    [w - 0.05 - sc * 1.2, lowY(0.66)],
    [w - 0.024 - sc * 0.45, lowY(0.87)],
    [w, sh],
    [w - 0.03, sh + (byl - sh) * 0.4],
    [w + (bx - w) * 0.7, sh + (byl - sh) * 0.8],
    [bx, byl],
  ];
  let rail = [RAIL_X(z), RAIL_Y(z)];
  let pil = [PIL_X(z), top - PIL_DROP(z)];
  const f = MID_F(z);
  let mid = [pil[0] * f, top - (top - pil[1]) * f * f];
  if (z < COWL) {
    // 引擎蓋：從葉子板稜線往中間下降（中間比兩邊低），接近擋風玻璃時才轉成 A 柱的形狀
    const hood = (s, drop) => [bx * (1 - s), byl + (top - byl) * drop];
    const w2 = smooth(COWL - 0.32, COWL, z);
    const blend = (a, b) => [a[0] + (b[0] - a[0]) * w2, a[1] + (b[1] - a[1]) * w2];
    const cabinTop = TOP(COWL);
    const atCowl = (xc, yc) => [xc, yc - cabinTop + top];
    rail = blend(hood(0.07, 0.22), atCowl(RAIL_X(COWL), RAIL_Y(COWL)));
    pil = blend(hood(0.2, 0.62), atCowl(PIL_X(COWL), cabinTop - PIL_DROP(COWL)));
    mid = blend(hood(0.6, 0.97), [pil[0] * 0.5, top - (top - pil[1]) * 0.25]);
  }
  keys.push(rail, pil, mid, [0, top]);
  return keys;
}

/** 進氣口在某個高度（t：0 下緣 → 1 上緣）往內凹多深 */
export function intakeDepth(z, t) {
  let d = 0;
  const front = frontIntake(z);
  if (front > 0) d = front * smooth(0.015, 0.045, t) * (1 - smooth(0.9, 0.93, t));
  const start = intakeStart(t);
  if (z >= start - 0.006 && z <= INTAKE_END) {
    const win = smooth(0.1, 0.14, t) * (1 - smooth(0.93, 0.96, t));
    d = Math.max(d, INTAKE_DEPTH * win * smooth(start - 0.006, start + 0.006, z) * (1 - smooth(INTAKE_END - 0.012, INTAKE_END, z)));
  }
  return d;
}

function displaceIntake(z, x, y) {
  const by = bottomY(z);
  const lb = by > 0.17 ? by : 0.24;
  const t = (y - lb) / Math.max(0.01, SH(z) - lb);
  if (t <= 0 || t >= 1) return 0;
  return intakeDepth(z, t);
}

/** 車身表面上的一點與法線：u＝關鍵點索引（可以有小數） */
export function surfacePoint(z, u, side = 1) {
  const p = evalSection(sectionKeys(z), CREASE_ROWS, u);
  return [p[0] * side, p[1], z];
}
export function surfaceNormal(z, u, side = 1) {
  const d = 0.004;
  const a = surfacePoint(z, u - 0.02);
  const b = surfacePoint(z, u + 0.02);
  const c = surfacePoint(z - d, u);
  const e = surfacePoint(z + d, u);
  const n = normalize(cross(sub(b, a), sub(e, c)));
  return [n[0] * side, n[1], n[2]];
}

/** 引擎蓋、車頂、引擎蓋板上，橫向位置 x 的表面高度（從腰線往中間找） */
export function topSurfaceY(z, x) {
  const keys = sectionKeys(z);
  let prev = evalSection(keys, CREASE_ROWS, 10);
  for (let u = 10.05; u <= 14.001; u += 0.05) {
    const p = evalSection(keys, CREASE_ROWS, u);
    if ((prev[0] - x) * (p[0] - x) <= 0 && prev[0] !== p[0]) return prev[1] + ((p[1] - prev[1]) * (x - prev[0])) / (p[0] - prev[0]);
    prev = p;
  }
  return TOP(z);
}

/** 這一格是不是車門（車門下半部到 DOOR_Z1，車窗到 WINDOW_END） */
export function isDoorCell(band, z) {
  if (band >= 2 && band <= 9) return z > DOOR_Z0 && z < DOOR_Z1;
  if (band === 10) return z > DOOR_Z0 && z < WINDOW_END;
  return false;
}

/** 斷面所在的 z：平均每 3.5 公分一個，造型變化大的地方更密 */
function makeStations() {
  const z = new Set();
  const range = (a, b, step) => {
    for (let v = a; v <= b + 1e-9; v += step) z.add(+v.toFixed(4));
  };
  range(FRONT, REAR, 0.035);
  range(FRONT, FRONT + 0.14, 0.012);
  range(REAR - 0.1, REAR, 0.014);
  range(COWL - 0.03, COWL + 0.04, 0.008);
  range(HEADER - 0.04, HEADER + 0.04, 0.012);
  range(0.3, 0.46, 0.006); // 側進氣口斜的前緣
  range(0.4, 0.62, 0.014); // 車窗後端尖角
  range(INTAKE_END - 0.03, INTAKE_END + 0.02, 0.006);
  range(FRONT_INTAKE_END - 0.03, FRONT_INTAKE_END + 0.02, 0.006);
  range(DOOR_Z0 - 0.02, DOOR_Z0 + 0.02, 0.008);
  range(DOOR_Z1 - 0.02, DOOR_Z1 + 0.02, 0.008);
  range(WING_BAY - 0.04, WING_BAY + 0.03, 0.01);
  for (const [axle, span] of [[FA, FRONT_ARCH_SPAN], [RA, REAR_ARCH_SPAN]]) {
    range(axle + span[0] - 0.012, axle + span[0] + 0.13, 0.01);
    range(axle + span[1] - 0.13, axle + span[1] + 0.012, 0.01);
  }
  const fixed = [COWL, COWL + 0.018, HEADER, ROOF_END, CABIN_END, INTAKE_END, FRONT, REAR, DOOR_Z0, DOOR_Z1, WINDOW_END];
  for (const v of fixed) z.add(v);
  const list = [...z].filter((v) => v >= FRONT - 1e-9 && v <= REAR + 1e-9).sort((a, b) => a - b);
  const out = [];
  for (const v of list) {
    const last = out[out.length - 1];
    if (out.length && v - last < 0.0035) {
      if (fixed.includes(v) && !fixed.includes(last)) out[out.length - 1] = v;
      continue;
    }
    out.push(v);
  }
  return out;
}

export const HEADLIGHT = [FRONT + 0.03, -1.93];

/**
 * 建立車身外殼。
 * 材質群組：paint 車身漆、carbon 碳纖維、gloss 亮黑、satin 霧黑、void 進氣口深處、glass/glassSide/glassDark 玻璃、
 *           lining 車內頂篷、innerDark 外殼內側、lampHousing 頭燈底座。
 * 車門的部分用 doorR:／doorL: 開頭的群組（P1Model 放進會轉的車門群組裡）。
 */
export function buildShell(builder) {
  const all = makeStations();
  const parts = [
    { from: FRONT, to: COWL, normals: new Set([1, 2, 7, 10]) },
    { from: COWL, to: CABIN_END, normals: CREASE_ROWS },
    { from: CABIN_END, to: REAR, normals: new Set([1, 2, 7, 10, 12]) },
  ];
  const ringsOut = [];
  for (const part of parts) {
    const stations = all.filter((v) => v >= part.from - 1e-9 && v <= part.to + 1e-9);
    const creaseStations = new Set([COWL + 0.018, HEADER, ROOF_END, DOOR_Z0, DOOR_Z1].map((v) => stations.indexOf(v)).filter((i) => i > 0));
    const shell = loftPanel(builder, {
      stations,
      creaseStations,
      section: sectionKeys,
      creaseRows: CREASE_ROWS,
      normalCreaseRows: part.normals,
      sub: 3,
      uvScale: 1,
      displace: displaceIntake,
      classify: classifyShell,
    });
    ringsOut.push(shell.rings);
  }
  return { rings: [ringsOut[0][0], ringsOut[2][ringsOut[2].length - 1]] };
}

function classifyShell(cell) {
  const { band, z, y, side } = cell;
  const arch = (inFrontArch(z) || inRearArch(z)) && y <= bottomY(z) + 0.004;
  const cabin = z > COWL - 0.03 && z < CABIN_END + 0.05;
  let key = 'paint';
  if (band <= 1) key = arch ? 'satin' : 'carbon'; // 碳纖維側裙
  else if (band <= 6) {
    if (cell.dmax > 0.01) key = cell.dmin > 0.06 ? 'void' : 'satin'; // 進氣口：深處黑色、四周的牆霧黑
    else if (arch) key = 'satin';
    else if (z > RA + 0.55 && y < 0.5) key = 'carbon'; // 後保桿下半部
  } else if (band <= 9) {
    if (z > HEADLIGHT[0] && z < HEADLIGHT[1]) key = 'lampHousing';
  } else if (band === 10) {
    if (z > DOOR_Z0 && z < WINDOW_END) key = 'glassSide';
    else if (z > COWL && z <= DOOR_Z0) key = 'carbon';
  } else if (band === 11) {
    if (z > COWL && z < CABIN_END) key = 'carbon'; // 黑色碳纖維的 A 柱、車頂側邊
  } else {
    if (z > COWL && z < COWL + 0.018) key = 'satin';
    else if (z > COWL + 0.018 && z < HEADER) key = 'glass';
    else if (z > HEADER && z < ROOF_END) key = 'carbon'; // 碳纖維車頂
    else if (z > ROOF_END && z < CABIN_END) key = 'glassDark';
    else if (z > CABIN_END + 0.08 && z < 1.84) key = band === 12 ? 'void' : 'carbon'; // 引擎蓋板：百葉窗底下＋中間的碳纖維脊
  }
  const prefix = isDoorCell(band, z) ? (side > 0 ? 'doorR:' : 'doorL:') : '';
  if (key === 'glass' || key === 'glassSide' || key === 'glassDark') return prefix + key;
  return [prefix + key, prefix + (cabin && band >= 9 ? 'lining' : 'innerDark')];
}

// ---------------------------------------------------------------------------

const _m = new Matrix4();
const _q = new Quaternion();
const X_AXIS = new Vector3(1, 0, 0);

/** 擠出一個 2D 形狀（在 x-y 平面上），厚度往 +z 方向 depth，從 z0 開始 */
export function extrudeXY(builder, key, outline, z0, depth, bevel = 0.004) {
  const shape = new Shape(outline.map(([x, y]) => new Vector2(x, y)));
  const geometry = new ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 6 });
  _m.makeTranslation(0, 0, z0);
  builder.geometry(key, geometry, _m);
  geometry.dispose();
}

/** 擠出 2D 形狀（側面看的形狀：[z, y]），往 +x 方向厚度 depth，從 x0 開始 */
export function extrudeZY(builder, key, outline, x0, depth, bevel = 0.003) {
  const shape = new Shape(outline.map(([z, y]) => new Vector2(z, y)));
  const geometry = new ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 6 });
  _m.set(0, 0, 1, x0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1);
  builder.geometry(key, geometry, _m);
  geometry.dispose();
}

/** 凸多邊形切出 y0～y1 之間的部分 */
export function clipY(polygon, y0, y1) {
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
        out.push([a[0] + (b[0] - a[0]) * t, yLine]);
      }
    }
    return out;
  };
  const lower = clip(polygon, (p) => p[1] >= y0, y0);
  return lower.length < 3 ? [] : clip(lower, (p) => p[1] <= y1, y1);
}

export function circle(c, r, n, start = 0) {
  const out = [];
  for (let k = 0; k < n; k++) {
    const a = start + (k / n) * Math.PI * 2;
    out.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r]);
  }
  return out;
}

/** 斷面外框（左右兩邊）當成一個多邊形 */
function outlineOf(ring) {
  return [...ring.map(([x, y]) => [x, y]), ...ring.slice(1, -1).reverse().map(([x, y]) => [-x, y])];
}

/** 車頭鼻子正面那一面的上緣高度 */
export const NOSE_LOW = 0.43;

/**
 * 車頭：鼻子正面（車身色）、下方橫跨整個車頭的黑色進氣口（中間網、兩側接到轉角的大進氣口）、
 * 兩片斜的車身色導流刀片、深處的黑牆、碳纖維前擾流（兩端往上翹的小翼片）、原創標誌
 */
export function buildFront(builder, rings) {
  const outline = outlineOf(rings[0]);
  const capTop = clipY(outline, NOSE_LOW, 1);
  if (capTop.length >= 3) builder.polygon('paint', capTop.map(([x, y]) => [x, y, FRONT]), [0, 0, -1]);
  const depth = 0.16;
  const wv = W(FRONT + depth) - FRONT_INTAKE_DEPTH - 0.05;
  builder.polygon('void', [[-wv, 0.15, FRONT + depth], [wv, 0.15, FRONT + depth], [wv, NOSE_LOW, FRONT + depth], [-wv, NOSE_LOW, FRONT + depth]], [0, 0, -1]);

  const m0 = builder.mark();
  // 鼻子正面下緣往前凸一點的唇（車身色），下面是進氣口
  extrudeXY(builder, 'paint', [[0, NOSE_LOW + 0.002], [0.5, NOSE_LOW + 0.002], [0.46, NOSE_LOW - 0.03], [0, NOSE_LOW - 0.034]], FRONT - 0.01, depth - 0.02, 0.004);
  // 中間的進氣網（後面是黑牆）
  builder.polygon('mesh', [[0, 0.16, FRONT + 0.06], [0.27, 0.16, FRONT + 0.06], [0.3, NOSE_LOW - 0.035, FRONT + 0.06], [0, NOSE_LOW - 0.035, FRONT + 0.06]], [0, 0, -1], { uvScale: 0.1 });
  // 斜的導流刀片（車身色）：把中間進氣口和角落的大進氣口分開
  extrudeXY(builder, 'paint', [[0.29, NOSE_LOW - 0.03], [0.335, NOSE_LOW - 0.03], [0.37, 0.165], [0.325, 0.165]], FRONT - 0.006, depth - 0.01, 0.004);
  // 角落進氣口後面的網
  builder.polygon('mesh', [[0.34, 0.16, FRONT + 0.11], [0.72, 0.16, FRONT + 0.11], [0.72, NOSE_LOW - 0.02, FRONT + 0.11], [0.32, NOSE_LOW - 0.02, FRONT + 0.11]], [0, 0, -1], { uvScale: 0.12 });
  // 角落進氣口裡兩片直立的小鰭
  for (const x of [0.5, 0.6]) extrudeXY(builder, 'satin', [[x, 0.18], [x + 0.006, 0.18], [x + 0.012, NOSE_LOW - 0.03], [x + 0.006, NOSE_LOW - 0.03]], FRONT + 0.03, 0.09, 0.001);
  // 前擾流（碳纖維）：往前伸，外側往上翹成小翼片
  extrudeXY(builder, 'carbon', [[0, 0.095], [0.74, 0.095], [0.88, 0.12], [0.9, 0.2], [0.86, 0.205], [0.82, 0.14], [0.7, 0.135], [0, 0.135]], FRONT - 0.075, 0.42, 0.003);
  // 擾流下方的導流鰭
  for (const x of [0.2, 0.45]) builder.box('carbon', x - 0.005, 0.07, FRONT - 0.05, x + 0.005, 0.095, FRONT + 0.3);
  builder.mirrorSince(m0);

  // 原創標誌：鼻子正面中間
  const ew = 0.055;
  const ey = NOSE_LOW + 0.035;
  builder.polygon('emblem', [[-ew, ey - ew * 0.86, FRONT - 0.004], [ew, ey - ew * 0.86, FRONT - 0.004], [ew, ey + ew * 0.86, FRONT - 0.004], [-ew, ey + ew * 0.86, FRONT - 0.004]], [0, 0, -1], {
    uvs: [[0, 0.07], [1, 0.07], [1, 0.93], [0, 0.93]],
  });
}

/** 車尾開口的上下緣（中間是整片散熱網，外圍一圈尾燈） */
export const REAR_OPEN = [0.32, 0.9];
export const EXHAUST = { x: 0, y: 0.7, r: 0.088 };

/** 車尾：上方封口、整片散熱網（後面是黑色深處）、側板、排氣管、擴散器、車牌 */
export function buildRear(builder, rings) {
  const outline = outlineOf(rings[1]);
  const capTop = clipY(outline, REAR_OPEN[1], 2);
  if (capTop.length >= 3) builder.polygon('paint', capTop.map(([x, y]) => [x, y, REAR]), [0, 0, 1]);
  const open = clipY(outline, REAR_OPEN[0], REAR_OPEN[1]);
  builder.polygon('void', open.map(([x, y]) => [x * 0.97, y, REAR - 0.2]), [0, 0, 1]);
  builder.polygon('mesh', open.map(([x, y]) => [x * 0.95, y, REAR - 0.05]), [0, 0, 1], { uvScale: 0.1 });

  const m0 = builder.mark();
  const wr = W(REAR);
  // 外側的側板（車身色）：包住後輪後面，尾燈的 C 字形沿著它的內緣
  extrudeXY(builder, 'paint', [[wr - 0.11, REAR_OPEN[1] + 0.004], [wr + 0.004, REAR_OPEN[1] + 0.004], [wr + 0.004, REAR_OPEN[0] - 0.02], [wr - 0.06, REAR_OPEN[0] - 0.02], [wr - 0.09, 0.5]], REAR - 0.1, 0.1);
  // 散熱網上緣的橫樑（車身色，尾燈的上半段貼在它下面）
  extrudeXY(builder, 'paint', [[0, REAR_OPEN[1] + 0.004], [wr - 0.1, REAR_OPEN[1] + 0.004], [wr - 0.1, REAR_OPEN[1] - 0.03], [0, REAR_OPEN[1] - 0.03]], REAR - 0.08, 0.08);
  // 後擴散器（碳纖維）：從底盤往後往上翹，五片直立的導流鰭
  const dz0 = 1.66;
  builder.polygon('carbon', [[0, 0.125, dz0], [0.84, 0.125, dz0], [0.88, 0.34, REAR + 0.02], [0, 0.34, REAR + 0.02]], [0, -1, -0.5]);
  builder.polygon('carbon', [[0, 0.34, REAR + 0.02], [0.88, 0.34, REAR + 0.02], [0.88, 0.375, REAR - 0.02], [0, 0.375, REAR - 0.02]], [0, 0, 1]);
  for (const x of [0.12, 0.32, 0.52, 0.7, 0.84]) {
    extrudeZY(builder, 'carbon', [[dz0 + 0.1, 0.125], [REAR + 0.04, 0.345], [REAR + 0.04, 0.24], [dz0 + 0.34, 0.085]], x - 0.004, 0.008, 0.002);
  }
  builder.box('carbon', 0.26, 0.375, REAR - 0.06, wr - 0.04, 0.41, REAR + 0.004);
  builder.mirrorSince(m0);

  // 中間一支大排氣管（耐熱合金，管口有一圈）＋外框
  const { y: ey, r: er } = EXHAUST;
  const pipe = new CylinderGeometry(er, er, 0.22, 36, 1, true);
  const inner = new CylinderGeometry(er - 0.012, er - 0.012, 0.22, 36, 1, true);
  _q.setFromAxisAngle(X_AXIS, Math.PI / 2);
  builder.place('inconel', pipe, [0, ey, REAR - 0.07], _q);
  builder.place('exhaustInner', inner, [0, ey, REAR - 0.07], _q, null, { flip: true });
  const ring = circle([0, ey], er + 0.004, 36);
  const hole = circle([0, ey], er - 0.012, 36);
  const frame = circle([0, ey], er + 0.035, 36);
  for (let k = 0; k < 36; k++) {
    const a = ring[k];
    const b = ring[(k + 1) % 36];
    const c = hole[(k + 1) % 36];
    const d = hole[k];
    builder.polygon('inconel', [[a[0], a[1], REAR + 0.04], [b[0], b[1], REAR + 0.04], [c[0], c[1], REAR + 0.04], [d[0], d[1], REAR + 0.04]], [0, 0, 1]);
    const fa = frame[k];
    const fb = frame[(k + 1) % 36];
    builder.polygon('carbon', [[fa[0], fa[1], REAR - 0.02], [fb[0], fb[1], REAR - 0.02], [b[0], b[1], REAR - 0.02], [a[0], a[1], REAR - 0.02]], [0, 0, 1]);
  }
  builder.polygon('void', hole.map(([px, py]) => [px, py, REAR - 0.12]), [0, 0, 1]);
  pipe.dispose();
  inner.dispose();

  // 車牌（虛構號碼）：散熱網下方中間
  const pw = 0.34;
  const ph = 0.15;
  const py = 0.42;
  builder.box('satin', -pw / 2 - 0.012, py - 0.012, REAR - 0.07, pw / 2 + 0.012, py + ph + 0.012, REAR + 0.006);
  builder.polygon('plate', [[-pw / 2, py, REAR + 0.007], [pw / 2, py, REAR + 0.007], [pw / 2, py + ph, REAR + 0.007], [-pw / 2, py + ph, REAR + 0.007]], [0, 0, 1], {
    uvs: [[0, 0], [1, 0], [1, 1], [0, 1]],
  });
}

// ---- 後照鏡（固定在車門前面的車身上：開車門時不會跟著動）----
export const MIRROR_SIZE = [0.19, 0.078];
export const MIRROR_YAW = -0.06;
export const MIRROR_BASE = (() => {
  const p = surfacePoint(DOOR_Z0 - 0.035, 10.15);
  return [p[0] - 0.01, p[1] - 0.01, DOOR_Z0 - 0.035];
})();
export const MIRROR_HEAD = [MIRROR_BASE[0] + 0.21, MIRROR_BASE[1] + 0.085, -0.7];

/** 車門的轉軸（右邊）：沿著 A 柱從擋風玻璃下緣到上緣；左邊的 x 取負值 */
export const HINGE = (() => {
  const a = surfacePoint(COWL + 0.02, 11);
  const b = surfacePoint(HEADER, 11);
  return { point: [a[0] - 0.02, a[1], a[2]], axis: normalize(sub(b, a)) };
})();

/** 輪拱內襯、底盤、碳纖維門檻（車門打開時看得到）、門框、後照鏡、引擎蓋出風口、車頂進氣管、引擎蓋板百葉窗、雨刷 */
export function buildDetails(builder) {
  // ---- 輪拱內襯 ----
  for (const [axle, cy, radius, inner, span] of [
    [FA, 0.327, 0.375, 0.56, FRONT_ARCH_SPAN],
    [RA, 0.3485, 0.4, 0.58, REAR_ARCH_SPAN],
  ]) {
    const outer = W(axle) - 0.015;
    const n = 28;
    const a0 = -0.12;
    const a1 = Math.PI + 0.12;
    const pts = [];
    for (let k = 0; k <= n; k++) {
      const a = a0 + ((a1 - a0) * k) / n;
      pts.push([cy + Math.sin(a) * radius, axle - Math.cos(a) * radius, a]);
    }
    for (const side of [1, -1]) {
      for (let k = 0; k < n; k++) {
        const [y0, z0, a] = pts[k];
        const [y1, z1, b] = pts[k + 1];
        const nA = [0, -Math.sin(a), Math.cos(a)];
        const nB = [0, -Math.sin(b), Math.cos(b)];
        builder.smoothQuad('wellLiner', [[inner * side, y0, z0], [outer * side, y0, z0], [outer * side, y1, z1], [inner * side, y1, z1]], [nA, nA, nB, nB], [[0, 0], [1, 0], [1, 1], [0, 1]]);
      }
      const wall = pts.map(([y, z]) => [inner * side, y, z]);
      wall.push([inner * side, 0.13, axle + span[1]], [inner * side, 0.13, axle + span[0]]);
      builder.polygon('wellLiner', wall, [-side, 0, 0]);
    }
  }
  // ---- 底盤 ----
  builder.box('satin', -0.86, 0.11, FRONT + 0.12, 0.86, 0.125, 1.7, { skip: ['top'] });

  const m0 = builder.mark();
  // ---- 碳纖維座艙的門檻（車門打開時看得到）與前後門框 ----
  builder.box('cabinCarbon', 0.6, 0.13, DOOR_Z0 - 0.02, 0.86, 0.37, DOOR_Z1 + 0.02);
  jamb(builder, DOOR_Z0, 2.2, 10, 0.13, -1);
  jamb(builder, DOOR_Z1, 2.2, 9.6, 0.13, 1);
  // ---- 後照鏡：碳纖維鏡座＋碳纖維外殼（前面圓、後面平的是鏡面）----
  const [hx, hy, hz] = MIRROR_HEAD;
  const [bx, by, bz] = MIRROR_BASE;
  builder.beam('carbon', [bx, by, bz], [hx - 0.06, hy - 0.016, hz - 0.035], 0.028, 0.012, [0, 1, 0]);
  builder.beam('carbon', [bx, by - 0.01, bz + 0.02], [bx + 0.05, by + 0.015, bz + 0.01], 0.04, 0.02, [0, 1, 0]);
  const shell = new SphereGeometry(1, 24, 14, Math.PI, Math.PI);
  _m.compose(new Vector3(hx, hy, hz), _q.setFromAxisAngle(new Vector3(0, 1, 0), MIRROR_YAW), new Vector3(MIRROR_SIZE[0] / 2 + 0.008, MIRROR_SIZE[1] / 2 + 0.008, 0.07));
  builder.geometry('carbon', shell, _m);
  shell.dispose();
  const glass = [];
  const rim = [];
  const cy = Math.cos(MIRROR_YAW);
  const sy = Math.sin(MIRROR_YAW);
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    // 外型：外側比較高、內側比較尖（水滴形）
    const shape = 1 - 0.25 * Math.max(0, -Math.cos(a));
    const px = Math.cos(a) * (MIRROR_SIZE[0] / 2 + 0.008);
    const py = Math.sin(a) * (MIRROR_SIZE[1] / 2 + 0.008) * shape;
    rim.push([hx + px * cy, hy + py, hz - px * sy]);
    const gx = Math.cos(a) * (MIRROR_SIZE[0] / 2);
    const gy = Math.sin(a) * (MIRROR_SIZE[1] / 2) * shape;
    glass.push([hx + gx * cy + 0.002 * sy, hy + gy, hz - gx * sy + 0.002 * cy]);
  }
  for (let k = 0; k < 24; k++) builder.polygon('gloss', [rim[k], rim[(k + 1) % 24], glass[(k + 1) % 24], glass[k]], [sy, 0, cy]);
  builder.polygon('mirrorGlass', glass, [sy, 0, cy]);
  // ---- 引擎蓋上的兩個散熱出風口：亮黑外框、黑色深處、四片斜的葉片 ----
  hoodVent(builder, -2.02, -1.74, 0.12, 0.4);
  // ---- 引擎蓋板上的百葉窗（每邊一排斜的葉片） ----
  for (let k = 0; k < 10; k++) {
    const z = CABIN_END + 0.13 + k * 0.095;
    if (z > 1.8) break;
    const a = surfacePoint(z, 12.15);
    const b = surfacePoint(z, 12.85);
    builder.beam('satin', [a[0], a[1] + 0.004, z], [b[0], b[1] + 0.004, z], 0.01, 0.026, [0, 1, 0.9]);
  }
  builder.mirrorSince(m0);

  // ---- 車頂進氣管（碳纖維）：從車頂中間往後，接到引擎蓋板中間的脊 ----
  roofSnorkel(builder);
  // ---- 雨刷（一支，停在擋風玻璃下緣）----
  const w0 = surfacePoint(COWL + 0.03, 13.6, -1);
  const w1 = surfacePoint(COWL + 0.05, 13.2, 1);
  builder.beam('satin', [w0[0], w0[1] + 0.012, w0[2]], [w1[0] * 0.6, w1[1] + 0.012, w1[2]], 0.012, 0.01, [0, 1, 0.3]);
}

/** 門框：在 z 的位置，沿著斷面從 u0 到 u1，往車內延伸 depth（dir：門框面朝向 -z 或 +z） */
function jamb(builder, z, u0, u1, depth, dir) {
  const steps = 14;
  let prev = null;
  for (let k = 0; k <= steps; k++) {
    const u = u0 + ((u1 - u0) * k) / steps;
    const p = surfacePoint(z, u);
    const q = [p[0] - depth, p[1], z];
    if (prev) builder.polygon('satin', [prev.p, p, q, prev.q], [0, 0, dir]);
    prev = { p, q };
  }
}

/** 引擎蓋上的出風口（右邊；左邊由 mirrorSince 鏡射） */
function hoodVent(builder, z0, z1, x0, x1) {
  const nz = 10;
  const nx = 6;
  const lift = 0.003;
  const at = (z, x, extra = 0) => [x, topSurfaceY(z, x) + lift + extra, z];
  // 外框：四邊各一條亮黑的細框
  const frame = 0.014;
  const edge = (pts) => {
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k];
      const b = pts[k + 1];
      builder.polygon('gloss', [a.o, b.o, b.i, a.i], [0, 1, 0]);
    }
  };
  const ring = [];
  for (let k = 0; k <= nz; k++) {
    const z = z0 + ((z1 - z0) * k) / nz;
    ring.push({ o: at(z, x0), i: at(z, x0 + frame) });
  }
  edge(ring);
  ring.length = 0;
  for (let k = 0; k <= nz; k++) {
    const z = z0 + ((z1 - z0) * k) / nz;
    ring.push({ o: at(z, x1), i: at(z, x1 - frame) });
  }
  edge(ring);
  for (const [z, inward] of [[z0, frame], [z1, -frame]]) {
    ring.length = 0;
    for (let k = 0; k <= nx; k++) {
      const x = x0 + ((x1 - x0) * k) / nx;
      ring.push({ o: at(z, x), i: at(z + inward, x) });
    }
    edge(ring);
  }
  // 深處（黑色），比表面低一點
  const grid = [];
  for (let k = 0; k <= nz; k++) {
    const z = z0 + frame + ((z1 - z0 - 2 * frame) * k) / nz;
    const row = [];
    for (let j = 0; j <= nx; j++) row.push(at(z, x0 + frame + ((x1 - x0 - 2 * frame) * j) / nx, -0.001));
    grid.push(row);
  }
  gridSurface(builder, grid, { classify: () => 'void', flip: true });
  // 葉片：斜的黑色薄片
  for (let k = 1; k <= 4; k++) {
    const z = z0 + ((z1 - z0) * k) / 5;
    const a = at(z, x0 + frame);
    const b = at(z, x1 - frame);
    builder.beam('satin', [a[0], a[1] - 0.012, z], [b[0], b[1] - 0.012, z], 0.006, 0.03, [0, 1, -0.8]);
  }
}

/** 車頂進氣管：U 字形斷面沿著車頂中線，前面是黑色的開口 */
function roofSnorkel(builder) {
  const z0 = 0.16;
  const z1 = 1.1;
  const n = 26;
  const grid = [];
  const openRing = [];
  for (let i = 0; i <= n; i++) {
    const z = z0 + ((z1 - z0) * i) / n;
    const t = (z - z0) / (z1 - z0);
    const half = 0.15 - 0.03 * t;
    const h = 0.006 + 0.068 * (1 - smooth(0.3, 1, t)); // 前端開口最高，往後慢慢降下去融進引擎蓋板的脊
    const base = (x) => topSurfaceY(z, x) - 0.004;
    const yc = topSurfaceY(z, 0);
    const row = [
      [-half - 0.02, base(half + 0.02), z],
      [-half, yc + h * 0.7, z],
      [-half * 0.55, yc + h, z],
      [0, yc + h + 0.004, z],
      [half * 0.55, yc + h, z],
      [half, yc + h * 0.7, z],
      [half + 0.02, base(half + 0.02), z],
    ];
    grid.push(row);
    if (i === 0) openRing.push(...row);
  }
  gridSurface(builder, grid, { classify: () => 'carbon', creaseJ: new Set([1, 5]) });
  // 開口（往前）：黑色
  builder.polygon('void', openRing.slice(1, 6).concat([[0.13, topSurfaceY(z0, 0.13) + 0.002, z0 + 0.01], [-0.13, topSurfaceY(z0, -0.13) + 0.002, z0 + 0.01]]), [0, 0, -1]);
  // 開口的亮黑框
  for (let k = 1; k < 5; k++) {
    const a = openRing[k];
    const b = openRing[k + 1];
    builder.beam('gloss', a, b, 0.008, 0.008, [0, 0, -1]);
  }
}

// ---------------------------------------------------------------------------
// 會動的空力零件（各自一個 MeshBuilder，P1Model 放進會轉的群組）

/** 尾翼（收起來時是車尾上緣的一部分）：座標原點＝翼片前緣中間，z 往後、y 往上；翼展 ±WING_SPAN */
export const WING_SPAN = 0.8;
export const WING_CHORD = 0.34;
/** 尾翼收起時前緣的位置（車身座標） */
export const WING_HOME = [0, 0.984, WING_BAY + 0.004];

export function buildWing(builder) {
  const chord = WING_CHORD;
  const foil = [[0, 0], [0.02, 0.012], [0.08, 0.022], [0.17, 0.026], [0.26, 0.018], [chord, 0.004], [chord, -0.004], [0.22, -0.006], [0.08, -0.008], [0.02, -0.006]];
  // 翼片（往 +x 擠出，再移到 -WING_SPAN）
  const shape = new Shape(foil.map(([c, t]) => new Vector2(c, t)));
  const geometry = new ExtrudeGeometry(shape, { depth: WING_SPAN * 2, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.003, bevelSegments: 2, curveSegments: 6 });
  _m.set(0, 0, 1, -WING_SPAN, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1);
  builder.geometry('carbon', geometry, _m);
  geometry.dispose();
  // 後緣的格尼襟翼（往上的小翻邊）
  builder.box('carbon', -WING_SPAN, 0.002, chord - 0.006, WING_SPAN, 0.016, chord + 0.002);
  // 端板（兩邊，和車尾側板一樣高的弧形）
  for (const side of [1, -1]) {
    const x0 = side > 0 ? WING_SPAN : -WING_SPAN - 0.012;
    extrudeZY(builder, 'carbon', [[-0.03, -0.05], [chord + 0.03, -0.07], [chord + 0.02, 0.035], [0.02, 0.03]], x0, 0.012, 0.002);
  }
  // 兩支液壓頂桿（收起來時藏在車身裡）
  for (const x of [-0.34, 0.34]) {
    builder.box('aluminium', x - 0.012, -0.36, 0.1, x + 0.012, -0.004, 0.124);
    builder.box('carbon', x - 0.02, -0.03, 0.07, x + 0.02, 0, 0.17); // 連接座
  }
  // 翼片下面的黑色（看起來比較有厚度）
  builder.polygon('satin', [[-WING_SPAN, -0.0085, 0.06], [WING_SPAN, -0.0085, 0.06], [WING_SPAN, -0.007, 0.24], [-WING_SPAN, -0.007, 0.24]], [0, -1, 0]);
}

/** 車頭角落進氣口裡的主動襟翼：每片一個轉軸，座標原點＝轉軸中心（x 方向是轉軸） */
export const FLAPS = [
  { x: 0.53, y: 0.33, z: FRONT + 0.07, span: 0.36 },
  { x: 0.53, y: 0.24, z: FRONT + 0.075, span: 0.38 },
];
export function buildFlap(builder, span) {
  const foil = [[-0.03, 0], [-0.02, 0.005], [0.02, 0.006], [0.04, 0.002], [0.04, -0.002], [-0.02, -0.004]];
  const shape = new Shape(foil.map(([c, t]) => new Vector2(c, t)));
  const geometry = new ExtrudeGeometry(shape, { depth: span, bevelEnabled: false, curveSegments: 4 });
  _m.set(0, 0, 1, -span / 2, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1);
  builder.geometry('gloss', geometry, _m);
  geometry.dispose();
}

/** 車門內側的內飾板（在車門群組裡，跟著車門一起打開）：碳纖維下半部、麂皮上半部、拉帶、開門把手 */
export function buildDoorCard(builder, prefix, side) {
  const za = DOOR_Z0 + 0.035;
  const zb = DOOR_Z1 - 0.02;
  const ua = 3.1;
  const ub = 9.85;
  const nz = 14;
  const nu = 12;
  const inset = 0.06;
  const grid = [];
  const outer = [];
  for (let i = 0; i <= nz; i++) {
    const z = za + ((zb - za) * i) / nz;
    const row = [];
    const outRow = [];
    for (let j = 0; j <= nu; j++) {
      const u = ua + ((ub - ua) * j) / nu;
      const p = surfacePoint(z, u, side);
      const n = surfaceNormal(z, u, side);
      // 往車內推（只用水平方向，內飾板比較直）
      const inward = normalize([-n[0], 0, 0]);
      row.push(add(p, scale(inward, inset)));
      outRow.push(add(p, scale(inward, 0.006)));
    }
    grid.push(row);
    outer.push(outRow);
  }
  const split = Math.round(nu * 0.62);
  gridSurface(builder, grid, {
    classify: (cell) => `${prefix}${cell.j >= split ? 'alcantara' : 'cabinCarbon'}`,
    flip: side > 0,
  });
  // 四個邊：內飾板到外殼之間的厚度（碳纖維）
  const edgeStrip = (a, b, outward) => {
    for (let k = 0; k < a.length - 1; k++) builder.polygon(`${prefix}cabinCarbon`, [a[k], a[k + 1], b[k + 1], b[k]], outward);
  };
  edgeStrip(grid[0], outer[0], [0, 0, -1]);
  edgeStrip(grid[nz], outer[nz], [0, 0, 1]);
  edgeStrip(grid.map((r) => r[0]), outer.map((r) => r[0]), [0, -1, 0]);
  edgeStrip(grid.map((r) => r[nu]), outer.map((r) => r[nu]), [0, 1, 0]);
  // 拉帶（橘色）與開門把手（金屬）
  const mid = (i, j, off = 0.006) => {
    const p = grid[i][j];
    return [p[0] - side * off, p[1], p[2]];
  };
  builder.beam(`${prefix}belt`, mid(4, split - 1, 0.012), mid(10, split - 1, 0.012), 0.03, 0.004, [side, 0, 0]);
  builder.beam(`${prefix}cabinMetal`, mid(3, split + 2), mid(5, split + 2), 0.014, 0.012, [side, 0, 0]);
  // 喇叭網（圓形）
  const c = mid(5, 3, 0.002);
  for (let k = 0; k < 16; k++) {
    const a0 = (k / 16) * Math.PI * 2;
    const a1 = ((k + 1) / 16) * Math.PI * 2;
    builder.polygon(`${prefix}cabinDark`, [c, [c[0], c[1] + Math.sin(a0) * 0.05, c[2] + Math.cos(a0) * 0.05], [c[0], c[1] + Math.sin(a1) * 0.05, c[2] + Math.cos(a1) * 0.05]], [-side, 0, 0]);
  }
}
