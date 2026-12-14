import { CylinderGeometry, Matrix4 } from 'three';
import { MeshBuilder, add, cross, gridSurface, normalize, scale, smooth, sub } from './geometry.js';
import { BELT_X, BELT_Y, TOP } from './body.js';

/**
 * 駕駛艙內裝（左駕）：
 *   儀表板（麂皮、綠色縫線、碳纖維飾條、六角形出風口）與儀表燈罩
 *   中控台斜面（中控螢幕、出風口、撥桿開關、紅色翻蓋的引擎啟動鈕、空調按鍵）
 *   中央通道（駕駛模式按鈕、倒車撥桿、扶手）、平底方向盤（按鍵、換檔撥片、撥桿）
 *   碳纖維桶型座椅（六角形縫線）、收好的三點式安全帶、車門內飾板、金屬踏板、地毯、後隔板、遮陽板、車內後照鏡
 *
 * 座標和車身一樣（車頭朝 -Z，原點在地面中心），單位公尺。
 * 會動、會亮的東西（儀表螢幕、方向盤、啟動鈕翻蓋、模式按鈕的燈）只決定位置，由 SvjModel 處理。
 */

export const DRIVER_X = -0.37;
export const EYE = [DRIVER_X, 0.95, 0.3];
const FLOOR = 0.15;
export const STEERING = { center: [DRIVER_X, 0.55, -0.225], radius: 0.176, tilt: 0.4, turns: 2.1 };
export const CLUSTER = { center: [DRIVER_X, 0.69, -0.555], width: 0.27, height: 0.1 };
// 儀表面朝向眼睛的方向
export const CLUSTER_N = normalize(sub(EYE, CLUSTER.center));
const clusterPlaneZ = (y, offset = 0) => CLUSTER.center[2] - ((y - CLUSTER.center[1]) * CLUSTER_N[1]) / CLUSTER_N[2] - offset / CLUSTER_N[2];

// 中控台斜面：上緣 STACK_T、往下的方向 STACK_D、朝外的法線 STACK_N（都在 y-z 平面上）
const STACK_T = [0, 0.736, -0.558];
export const STACK_D = normalize([0, -0.305, 0.218]);
export const STACK_N = normalize([0, 0.218, 0.305]);
const STACK_FACE = 0.012; // 中控台面板比斷面基準凸出多少
export const stackPoint = (x, s, out = 0) => [x, STACK_T[1] + STACK_D[1] * s + STACK_N[1] * out, STACK_T[2] + STACK_D[2] * s + STACK_N[2] * out];
export const CENTER_SCREEN = { s: 0.07, width: 0.2, height: 0.108, center: stackPoint(0, 0.07, STACK_FACE + 0.007) };
const START_S = 0.238;
export const REARVIEW = { center: [0, 1.0, -0.215], width: 0.24, height: 0.058 };
// 車內後照鏡的鏡面法線：「往後」和「往駕駛眼睛」的中間（和 Cockpit 的算法一樣）
REARVIEW.normal = normalize(add(normalize(sub(EYE, REARVIEW.center)), [0, 0, 1]));
export const ROOF_FRONT = -0.13;

const _m = new Matrix4();

// ---------------------------------------------------------------------------
// 儀表板斷面（y, z）：從下前方開始，往上、沿著上緣往後、沿著後面往下，再回到起點（封閉）

const DASH_PLAIN = [
  [0.46, -0.94], [0.7, -0.99], [0.783, -0.972], [0.797, -0.8], [0.796, -0.63], [0.787, -0.578], [0.763, -0.556],
  [0.7, -0.551], [0.58, -0.6], [0.46, -0.72], [0.46, -0.94],
];
// 駕駛前方：儀表燈罩（上面凸出一片遮光罩，後面那一面順著儀表的角度）
const DASH_VISOR = [
  [0.36, -0.94], [0.7, -0.99], [0.783, -0.972], [0.806, -0.8], [0.812, -0.6], [0.803, -0.508], [0.784, -0.497],
  [0.766, clusterPlaneZ(0.766, 0.014)], [0.62, clusterPlaneZ(0.62, 0.014)], [0.36, -0.62], [0.36, -0.94],
];
const VISOR_FULL = 0.155;
const VISOR_EDGE = 0.2;

function dashSection(x) {
  const v = 1 - smooth(VISOR_FULL, VISOR_EDGE, Math.abs(x - DRIVER_X));
  // 越靠近車門，儀表板越往前收、越低（配合擋風玻璃與 A 柱）
  const end = smooth(0.55, 0.77, Math.abs(x));
  return DASH_PLAIN.map((p, k) => {
    const q = DASH_VISOR[k];
    const y = p[0] + (q[0] - p[0]) * v - (k >= 2 && k <= 6 ? end * 0.02 : 0);
    const z = p[1] + (q[1] - p[1]) * v - (k >= 4 && k <= 9 ? end * 0.04 : 0);
    return [x, y, z];
  });
}

/** 儀表板後面那一面在高度 y 的位置與朝外的方向 */
function dashFace(x, y) {
  const s = dashSection(x);
  for (let k = 5; k < 9; k++) {
    const a = s[k];
    const b = s[k + 1];
    if ((a[1] - y) * (b[1] - y) <= 0 && a[1] !== b[1]) {
      const t = (y - a[1]) / (b[1] - a[1]);
      const d = normalize(sub(b, a));
      return { point: [x, y, a[2] + (b[2] - a[2]) * t], normal: [0, -d[2], d[1]] };
    }
  }
  return { point: [x, y, s[6][2]], normal: [0, 0, 1] };
}

// ---------------------------------------------------------------------------
// 小零件

/** 六角形出風口：鋁框、黑色的洞、三片橫的葉片（center 在表面上） */
function hexVent(b, center, right, up, normal, w, h) {
  const at = (cx, cy, out) => add(add(add(center, scale(right, cx)), scale(up, cy)), scale(normal, out));
  const outer = [];
  const inner = [];
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    const cx = Math.cos(a) * w * 0.5;
    const cy = Math.max(-h / 2, Math.min(h / 2, Math.sin(a) * h * 0.58));
    outer.push([cx, cy]);
    inner.push([cx * 0.84, cy * 0.8]);
  }
  for (let k = 0; k < 6; k++) {
    const n = (k + 1) % 6;
    b.polygon('cabinDark', [at(...outer[k], 0.003), at(...outer[n], 0.003), at(...inner[n], 0.003), at(...inner[k], 0.003)], normal);
    // 外框的側面
    b.polygon('cabinMetal', [at(...outer[k], 0.003), at(...outer[n], 0.003), at(...outer[n], 0), at(...outer[k], 0)], add(scale(right, outer[k][0] + outer[n][0]), scale(up, outer[k][1] + outer[n][1])));
  }
  b.polygon('void', inner.map((p) => at(p[0], p[1], 0.0015)), normal);
  for (let k = -1; k <= 1; k++) b.obox('cabinDark', at(0, k * h * 0.22, 0.0028), scale(right, w * 0.4), scale(up, 0.0022), scale(normal, 0.0012));
}

/** 撥桿開關（飛機座艙風格）：底座、金屬撥桿、上面一顆小燈 */
function toggle(b, base, right, up, normal, glowKey) {
  b.obox('cabinDark', add(base, scale(normal, 0.004)), scale(right, 0.011), scale(up, 0.016), scale(normal, 0.004));
  const tipDir = normalize(add(scale(normal, 0.9), scale(up, -0.45)));
  b.beam('cabinMetal', add(base, scale(normal, 0.008)), add(base, scale(tipDir, 0.03)), 0.006, 0.006, up);
  b.obox('cabinMetal', add(base, scale(tipDir, 0.032)), scale(right, 0.005), scale(up, 0.004), scale(normal, 0.004));
  b.obox(glowKey, add(add(base, scale(up, 0.024)), scale(normal, 0.0025)), scale(right, 0.004), scale(up, 0.0022), scale(normal, 0.0008));
}

/** 沿著一條折線的扁帶子（安全帶、縫線）：up 決定帶子厚度的方向 */
function strap(b, key, points, width, up, thickness = 0.003) {
  for (let k = 0; k < points.length - 1; k++) b.beam(key, points[k], points[k + 1], width, thickness, up);
}

// ---------------------------------------------------------------------------

/**
 * 桶型座椅（碳纖維外殼）：沿著座椅中線的路徑掃出斷面（中間低、兩側的包覆高起來）
 * x：座椅中心；side：1 右邊（乘客座）、-1 左邊（駕駛座）
 */
function bucketSeat(b, x, side) {
  const path = [
    { y: 0.29, z: -0.16, w: 0.44, bolster: 0.045 },
    { y: 0.262, z: -0.08, w: 0.47, bolster: 0.06 },
    { y: 0.24, z: 0.05, w: 0.48, bolster: 0.075 },
    { y: 0.228, z: 0.2, w: 0.48, bolster: 0.08 },
    { y: 0.235, z: 0.33, w: 0.47, bolster: 0.075 },
    { y: 0.3, z: 0.42, w: 0.48, bolster: 0.085 },
    { y: 0.45, z: 0.46, w: 0.5, bolster: 0.1 },
    { y: 0.62, z: 0.5, w: 0.52, bolster: 0.105 },
    { y: 0.78, z: 0.535, w: 0.5, bolster: 0.08 },
    { y: 0.88, z: 0.555, w: 0.36, bolster: 0.04 },
    { y: 0.97, z: 0.575, w: 0.3, bolster: 0.035 },
    { y: 1.04, z: 0.59, w: 0.28, bolster: 0.02 },
    { y: 1.075, z: 0.6, w: 0.24, bolster: 0.008 },
  ];
  // 每一站「朝向乘坐者」的方向（垂直於路徑）
  const normals = path.map((p, i) => {
    const a = path[Math.max(0, i - 1)];
    const c = path[Math.min(path.length - 1, i + 1)];
    const dy = c.y - a.y;
    const dz = c.z - a.z;
    const l = Math.hypot(dy, dz);
    return [0, dz / l, -dy / l];
  });
  const along = path.map((p, i) => {
    const a = path[Math.max(0, i - 1)];
    const c = path[Math.min(path.length - 1, i + 1)];
    return normalize([0, c.y - a.y, c.z - a.z]);
  });
  // 斷面：[橫向比例（1 右～-1 左）, 往乘坐者方向的高度（側翼比例）, 是否為背面]
  const across = [
    [1.0, -0.07, 1], [1.0, -0.02, 1], [0.98, 0.02, 0], [0.92, 1, 0], [0.82, 0.95, 0], [0.7, 0.35, 0], [0.62, 0.08, 0],
    [0.5, 0.0, 0], [0.25, -0.01, 0], [0, -0.012, 0],
  ];
  const profile = [...across, ...across.slice(0, -1).reverse().map(([t, h, back]) => [-t, h, back])];
  const thickness = (i) => (i <= 4 ? 0.055 : 0.07);
  const point = (i, t, lift) => [x + t * (path[i].w / 2), path[i].y + normals[i][1] * lift, path[i].z + normals[i][2] * lift];
  const rows = path.map((p, i) => {
    const row = profile.map(([t, h, back]) => point(i, t, back ? -thickness(i) + h * 0.3 : h * p.bolster));
    const backCenter = point(i, 0, -thickness(i) - 0.012);
    return [backCenter, ...row, backCenter];
  });
  // 前後兩端封起來（座墊前緣、頭枕頂端）
  const cap = (row, dir) => {
    const c = row.reduce((s, p) => add(s, p), [0, 0, 0]).map((v) => v / row.length);
    const apex = add(c, scale(dir, 0.006));
    return row.map(() => apex);
  };
  const grid = [cap(rows[0], scale(along[0], -1)), ...rows, cap(rows[rows.length - 1], along[along.length - 1])];
  const J = grid[0].length;
  const half = (J - 1) / 2;
  const I = grid.length;
  gridSurface(b, grid, {
    creaseI: new Set([1, I - 2]),
    creaseJ: new Set([2, 3, J - 4, J - 3]),
    classify: ({ i, j }) => {
      if (j < 3 || j >= J - 4) return 'cabinCarbon'; // 碳纖維外殼
      const p = i - 1; // 路徑上的第幾段
      const center = Math.abs(j + 0.5 - half) < 3;
      if (center && ((p >= 1 && p <= 3) || (p >= 5 && p <= 8))) return 'quilt'; // 中間：六角形縫線
      return 'leather';
    },
  });
  // 側翼與中間交界的綠色縫線
  for (const s of [1, -1]) {
    const pts = [];
    for (let i = 1; i <= 9; i++) pts.push(point(i, s * 0.62, 0.08 * path[i].bolster + 0.0025));
    for (let k = 0; k < pts.length - 1; k++) b.beam('stitch', pts[k], pts[k + 1], 0.0032, 0.002, normals[k + 1]);
  }
  // 椅背上方的安全帶開口
  for (const s of [1, -1]) {
    const c = point(9, s * 0.42, 0.006);
    b.obox('void', c, [0.026, 0, 0], scale(along[9], 0.04), scale(normals[9], 0.003));
  }
  // 座椅滑軌
  for (const s of [1, -1]) b.box('cabinDark', x + s * 0.17 - 0.015, FLOOR, -0.12, x + s * 0.17 + 0.015, FLOOR + 0.06, 0.42);
  // 安全帶（沒有人坐，收在座椅外側）：從肩膀後方的捲收器垂到門檻旁邊的固定點
  const outer = side;
  const top = [x + outer * 0.3, 0.99, 0.64];
  const belt = [top, [x + outer * 0.272, 0.93, 0.585], [x + outer * 0.268, 0.62, 0.525], [x + outer * 0.262, 0.4, 0.475], [x + outer * 0.255, 0.27, 0.43]];
  strap(b, 'belt', belt, 0.046, [outer, 0, 0]);
  b.obox('cabinMetal', [x + outer * 0.27, 0.56, 0.515], [0.004, 0, 0], [0, 0.03, 0.006], [0, -0.004, 0.02]); // 扣環舌片
  b.box('cabinDark', top[0] - 0.022, top[1] - 0.02, top[2] - 0.01, top[0] + 0.022, top[1] + 0.03, top[2] + 0.035);
  // 安全帶扣（座椅內側，中央通道旁邊）
  const bx = x - outer * 0.247;
  b.beam('cabinDark', [bx, 0.2, 0.42], [bx, 0.33, 0.37], 0.028, 0.02, [1, 0, 0]);
  b.obox('redCover', [bx, 0.335, 0.367], [0.011, 0, 0], [0, 0.004, -0.002], [0, 0.002, 0.01]);
}

// ---------------------------------------------------------------------------

/** 平底方向盤：會轉的部分（spin）與固定的部分（方向機柱、換檔撥片、撥桿）。座標：方向盤平面，z 朝向駕駛 */
function steeringWheel() {
  const spin = new MeshBuilder();
  const fixed = new MeshBuilder();
  const R = STEERING.radius;
  const N = 72;
  const path = [];
  for (let k = 0; k <= N; k++) {
    const a = (k / N) * Math.PI * 2;
    let px = Math.cos(a) * R;
    let py = Math.sin(a) * R;
    const flat = -R * 0.8;
    if (py < flat) {
      // 平底：下面壓平，兩邊轉角保持圓滑
      const t = (flat - py) / (R + flat);
      py = flat - (R + flat) * 0.12 * t;
      px *= 1 + 0.08 * t;
    }
    path.push([px, py, a]);
  }
  const sections = 14;
  const grid = path.map(([px, py]) => {
    const radial = normalize([px, py, 0]);
    const row = [];
    for (let s = 0; s <= sections; s++) {
      const b = (s / sections) * Math.PI * 2;
      row.push([px + radial[0] * Math.cos(b) * 0.0165, py + radial[1] * Math.cos(b) * 0.0165, Math.sin(b) * 0.0195]);
    }
    return row;
  });
  gridSurface(spin, grid, {
    flip: true,
    classify: ({ i }) => {
      const a = path[i][2];
      if (Math.abs(a - Math.PI / 2) < 0.055) return 'stitch'; // 12 點鐘方向的綠色標記
      if (Math.abs(a - Math.PI * 0.32) < 0.22 || Math.abs(a - Math.PI * 0.68) < 0.22) return 'cabinCarbon'; // 上半部兩段碳纖維
      return 'alcantara';
    },
  });
  // 輻條（前面碳纖維、側面與背面黑色）
  const spoke = (a, c, w0, w1) => {
    const d = normalize(sub(c, a));
    const side = normalize(cross(d, [0, 0, 1]));
    const corners = [add(a, scale(side, w0 / 2)), add(c, scale(side, w1 / 2)), add(c, scale(side, -w1 / 2)), add(a, scale(side, -w0 / 2))];
    const front = corners.map((p) => add(p, [0, 0, 0.011]));
    const back = corners.map((p) => add(p, [0, 0, -0.008]));
    spin.polygon('cabinCarbon', front, [0, 0, 1]);
    spin.polygon('cabinDark', back, [0, 0, -1]);
    for (let k = 0; k < 4; k++) {
      const p = front[k];
      const q = front[(k + 1) % 4];
      spin.polygon('cabinDark', [p, q, back[(k + 1) % 4], back[k]], cross(sub(q, p), [0, 0, 1]));
    }
  };
  for (const s of [1, -1]) {
    spoke([s * 0.045, -0.012, 0], [s * (R - 0.012), -0.02, 0], 0.062, 0.03);
    // 輻條上的按鍵（左：燈光、方向燈、喇叭；右：模式、雨刷、語音）
    for (let k = 0; k < 3; k++) {
      const bx = s * (0.07 + k * 0.024);
      spin.obox('button', [bx, -0.0135, 0.0135], [0.0085, 0, 0], [0, 0.0085, 0], [0, 0, 0.0028]);
      spin.obox(k === 1 ? 'glowWhite' : 'cabinMetal', [bx, -0.0135, 0.0168], [0.0032, 0, 0], [0, 0.0008, 0], [0, 0, 0.0006]);
    }
  }
  for (const s of [1, -1]) spoke([s * 0.022, -0.045, 0], [s * 0.05, -R * 0.8 + 0.006, 0], 0.03, 0.022);
  // 中間：六角形的碳纖維蓋＋原創盾形標誌
  const hub = [];
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
    hub.push([Math.cos(a) * 0.058, Math.sin(a) * 0.05 - 0.005, 0.018]);
  }
  spin.polygon('cabinCarbon', hub, [0, 0, 1]);
  const hubBack = hub.map(([px, py]) => [px * 1.05, py * 1.05, -0.012]);
  for (let k = 0; k < 6; k++) {
    const n = (k + 1) % 6;
    spin.polygon('leather', [hub[k], hub[n], hubBack[n], hubBack[k]], [hub[k][0] + hub[n][0], hub[k][1] + hub[n][1], 0]);
  }
  const emblem = [];
  const emblemUv = [];
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    emblem.push([Math.cos(a) * 0.018, Math.sin(a) * 0.018 - 0.003, 0.0186]);
    emblemUv.push([0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5]);
  }
  spin.polygon('emblem', emblem, [0, 0, 1], { uvs: emblemUv });

  // ---- 固定的部分 ----
  const column = new CylinderGeometry(0.036, 0.048, 0.43, 16, 1, false);
  _m.makeRotationX(Math.PI / 2).setPosition(0, -0.005, -0.235);
  fixed.geometry('leather', column, _m);
  column.dispose();
  fixed.obox('cabinDark', [0, -0.005, -0.03], [0.05, 0, 0], [0, 0.045, 0], [0, 0, 0.01]);
  for (const s of [1, -1]) {
    // 鋁合金換檔撥片：固定在方向機柱上，比方向盤還大
    const paddle = [[s * 0.06, 0.02, -0.034], [s * 0.2, 0.065, -0.038], [s * 0.222, -0.005, -0.038], [s * 0.205, -0.07, -0.038], [s * 0.06, -0.04, -0.034]];
    const back = paddle.map(([px, py, pz]) => [px, py, pz - 0.006]);
    fixed.polygon('cabinMetal', paddle, [0, 0, 1]);
    fixed.polygon('cabinDark', back, [0, 0, -1]);
    for (let k = 0; k < paddle.length; k++) {
      const p = paddle[k];
      const q = paddle[(k + 1) % paddle.length];
      const mid = scale(add(p, q), 0.5);
      fixed.polygon('cabinMetal', [p, q, back[(k + 1) % paddle.length], back[k]], [mid[0] - s * 0.13, mid[1] + 0.003, 0]);
    }
    // 撥桿（左：方向燈、右：雨刷）
    fixed.beam('cabinDark', [s * 0.04, -0.035, -0.055], [s * 0.135, -0.05, -0.048], 0.012, 0.01, [0, 1, 0]);
    fixed.obox('cabinDark', [s * 0.14, -0.051, -0.048], [0.012, 0, 0], [0, 0.009, 0], [0, 0, 0.009]);
  }
  return { spin, fixed };
}

// ---------------------------------------------------------------------------

/**
 * 建立整個內裝。回傳：
 *   main         MeshBuilder（材質群組）：固定在車身上的所有內裝
 *   wheelSpin    方向盤會轉的部分（方向盤座標）
 *   wheelFixed   方向機柱、撥片
 *   cover        啟動鈕翻蓋（翻蓋座標：原點在轉軸，x 右、y 沿著面板往上、z 朝外）
 *   coverFrame   翻蓋轉軸的位置與方向 { origin, right, up, normal }
 */
export function buildInterior() {
  const b = new MeshBuilder();

  // ======== 地毯、門檻、防火牆、後隔板 ========
  const floor = [];
  for (let i = 0; i <= 8; i++) {
    const z = -1.0 + (i / 8) * 1.72;
    floor.push([-0.72, -0.4, -0.13, 0.13, 0.4, 0.72].map((x) => [x, FLOOR, z]));
  }
  gridSurface(b, floor, { flip: true, classify: ({ j }) => (j === 2 ? null : 'alcantara'), uvScale: 0.5 });
  for (const s of [1, -1]) {
    // 門檻（碳纖維車體結構，很高很寬）
    b.box('cabinCarbon', s > 0 ? 0.64 : -0.8, FLOOR, -0.95, s > 0 ? 0.8 : -0.64, 0.42, 0.7, { skip: ['bottom'] });
    // 腳踏區前面斜的防火牆
    b.polygon('alcantara', [[s * 0.12, FLOOR, -1.0], [s * 0.64, FLOOR, -1.0], [s * 0.64, 0.5, -1.08], [s * 0.12, 0.5, -1.08]], [0, 0.6, 1]);
    // 後隔板兩側（側窗後面那一段的內側）
    b.polygon('alcantara', [[s * 0.68, 0.42, 0.28], [s * 0.68, 0.42, 0.66], [s * 0.66, 0.93, 0.64], [s * 0.7, 0.9, 0.28]], [-s, 0, 0]);
  }
  // 後隔板（座椅後面），上緣一圈皮革
  b.polygon('cabinCarbon', [[-0.7, FLOOR, 0.7], [0.7, FLOOR, 0.7], [0.7, 0.92, 0.66], [-0.7, 0.92, 0.66]], [0, 0, -1]);
  b.box('leather', -0.72, 0.92, 0.62, 0.72, 0.99, 0.69, { skip: ['back'] });

  // ======== 車門內飾板 ========
  for (const s of [1, -1]) {
    const zs = [];
    for (let i = 0; i <= 16; i++) zs.push(-0.94 + (i / 16) * 1.22);
    const armAt = (z) => smooth(-0.62, -0.5, z) * (1 - smooth(0.12, 0.24, z));
    const rows = zs.map((z) => {
      const arm = armAt(z);
      const bx = BELT_X(z) - 0.03;
      const by = BELT_Y(z) - 0.004;
      return [
        [0.66, 0.42], [0.74, 0.44], [0.76, 0.5], [0.755, 0.54],
        [0.755 - 0.07 * arm, 0.552], [0.752 - 0.075 * arm, 0.592], [0.75 - 0.03 * arm, 0.612],
        [0.765, 0.72], [bx - 0.03, by - 0.03], [bx, by],
      ].map(([px, py]) => [s * px, py, z]);
    });
    const kinds = ['cabinCarbon', 'cabinCarbon', 'alcantara', 'leather', 'leather', 'leather', 'alcantara', 'cabinCarbon', 'leather'];
    gridSurface(b, rows, { flip: s > 0, creaseJ: new Set([1, 2, 3, 4, 5, 6, 7, 8]), classify: ({ j }) => kinds[j] });
    // 扶手上緣的縫線
    const seam = zs.slice(5, 14).map((z) => [s * (0.752 - 0.075 * armAt(z) - 0.003), 0.5935, z]);
    strap(b, 'stitch', seam, 0.003, [0, 1, 0], 0.002);
    // 車門把手：黑色凹槽＋鋁合金拉把
    const slope = normalize([s * 0.045, 0.108, 0]);
    const panelN = [-s * 0.108, 0.045, 0].map((v) => v / Math.hypot(0.108, 0.045));
    const handleC = [s * 0.742, 0.676, -0.38];
    b.obox('cabinDark', add(handleC, scale(panelN, 0.002)), scale(slope, 0.024), [0, 0, 0.085], scale(panelN, 0.002));
    b.beam('cabinMetal', add(add(handleC, scale(panelN, 0.012)), [0, 0, -0.07]), add(add(handleC, scale(panelN, 0.012)), [0, 0, 0.07]), 0.012, 0.01, panelN);
    for (const dz of [-0.075, 0.075]) b.beam('cabinMetal', add(handleC, [0, 0, dz]), add(add(handleC, scale(panelN, 0.014)), [0, 0, dz * 0.93]), 0.01, 0.01, [0, 1, 0]);
    // 喇叭網、車窗開關
    const sp = [];
    for (let k = 0; k < 18; k++) {
      const a = (k / 18) * Math.PI * 2;
      sp.push([s * 0.737, 0.475 + Math.sin(a) * 0.03, -0.68 + Math.cos(a) * 0.055]);
    }
    b.polygon('cabinDark', sp, [-s, 0, 0]);
    b.box('cabinDark', s > 0 ? 0.68 : -0.7, 0.594, -0.5, s > 0 ? 0.7 : -0.68, 0.602, -0.43);
    for (const dz of [-0.483, -0.447]) b.box('cabinMetal', s > 0 ? 0.684 : -0.696, 0.602, dz - 0.008, s > 0 ? 0.696 : -0.684, 0.606, dz + 0.008);
  }

  // ======== 儀表板 ========
  const dashXs = new Set();
  for (let i = 0; i <= 44; i++) dashXs.add(+(-0.77 + (i / 44) * 1.54).toFixed(4));
  for (const d of [-VISOR_EDGE, -0.18, -VISOR_FULL, VISOR_FULL, 0.18, VISOR_EDGE]) dashXs.add(+(DRIVER_X + d).toFixed(4));
  const xs = [...dashXs].sort((a, c) => a - c);
  const dashRows = xs.map((x) => dashSection(x));
  gridSurface(b, dashRows, {
    creaseJ: new Set([1, 2, 6, 7, 8, 9]),
    classify: ({ i, j }) => {
      const near = Math.abs((xs[i] + xs[i + 1]) / 2 - DRIVER_X) < VISOR_EDGE;
      if (j === 9) return 'cabinPlastic'; // 下面
      if (j === 7) return near ? 'cabinDark' : 'cabinCarbon'; // 燈罩裡面／乘客側的碳纖維飾條
      if (j >= 8) return 'leather';
      if (j <= 1) return 'cabinPlastic';
      return 'alcantara';
    },
  });
  // 上緣的綠色縫線（沿著儀表板上緣與燈罩邊緣）
  const seamDash = dashRows.map((r) => add(r[4], [0, 0.0012, 0.004]));
  strap(b, 'stitch', seamDash, 0.0028, [0, 1, 0], 0.0015);
  // 儀表外框（螢幕四周的黑框）
  {
    const c = CLUSTER.center;
    const n = CLUSTER_N;
    const right = normalize(cross([0, 1, 0], n));
    const up = cross(n, right);
    const hw = CLUSTER.width / 2 + 0.01;
    const hh = CLUSTER.height / 2 + 0.009;
    const P = (sx, sy, out) => add(add(add(c, scale(right, sx)), scale(up, sy)), scale(n, out));
    b.polygon('cabinDark', [P(-hw, -hh, -0.002), P(hw, -hh, -0.002), P(hw, hh, -0.002), P(-hw, hh, -0.002)], n);
    const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
    for (let k = 0; k < 4; k++) {
      const p = corners[k];
      const q = corners[(k + 1) % 4];
      b.polygon('cabinDark', [P(p[0], p[1], -0.002), P(q[0], q[1], -0.002), P(q[0], q[1], -0.02), P(p[0], p[1], -0.02)], add(scale(right, p[0] + q[0]), scale(up, p[1] + q[1])));
    }
  }
  // 儀表板兩端的六角形出風口、乘客側的碳纖維飾板
  for (const s of [1, -1]) {
    const f = dashFace(s * 0.635, 0.728);
    const up = cross(f.normal, [1, 0, 0]).map((v) => -v);
    hexVent(b, f.point, [1, 0, 0], up, f.normal, 0.1, 0.048);
  }
  {
    const f = dashFace(0.36, 0.705);
    b.obox('cabinCarbon', add(f.point, scale(f.normal, 0.004)), [0.15, 0, 0], scale(cross(f.normal, [-1, 0, 0]), 0.024), scale(f.normal, 0.004));
  }

  // ======== 中控台斜面 ========
  {
    const right = [1, 0, 0];
    const up = scale(STACK_D, -1);
    const n = STACK_N;
    const rows = [];
    for (let k = 0; k <= 8; k++) {
      const s = (k / 8) * 0.39;
      const hw = 0.165 - 0.035 * (s / 0.39);
      rows.push([[-hw, -0.3], [-hw, 0.0], [-hw + 0.012, STACK_FACE], [hw - 0.012, STACK_FACE], [hw, 0.0], [hw, -0.3]].map(([x, out]) => stackPoint(x, s, out)));
    }
    gridSurface(b, rows, { flip: true, creaseJ: new Set([1, 2, 3, 4]), classify: ({ j }) => (j === 2 ? 'cabinCarbon' : 'leather') });
    // 中控螢幕的黑框
    const sc = CENTER_SCREEN;
    const hw = sc.width / 2 + 0.01;
    const hh = sc.height / 2 + 0.009;
    const at = (x, dy, out) => add(stackPoint(x, sc.s, STACK_FACE + out), scale(up, dy));
    b.polygon('cabinDark', [at(-hw, -hh, 0.005), at(hw, -hh, 0.005), at(hw, hh, 0.005), at(-hw, hh, 0.005)], n);
    for (const [p, q] of [[[-hw, -hh], [hw, -hh]], [[hw, -hh], [hw, hh]], [[hw, hh], [-hw, hh]], [[-hw, hh], [-hw, -hh]]]) {
      b.polygon('cabinDark', [at(p[0], p[1], 0.005), at(q[0], q[1], 0.005), at(q[0], q[1], 0), at(p[0], p[1], 0)], add(scale(right, p[0] + q[0]), scale(up, p[1] + q[1])));
    }
    // 兩個六角形出風口
    for (const s of [1, -1]) hexVent(b, stackPoint(s * 0.068, 0.165, STACK_FACE), right, up, n, 0.1, 0.05);
    // 撥桿開關（左右各三個），中間是紅色翻蓋的引擎啟動鈕
    for (const x of [-0.135, -0.095, -0.055, 0.055, 0.095, 0.135]) toggle(b, stackPoint(x, START_S, STACK_FACE), right, up, n, x < 0 ? 'glowGreen' : 'glowWhite');
    b.obox('cabinMetal', stackPoint(0, START_S, STACK_FACE + 0.002), [0.025, 0, 0], scale(up, 0.024), scale(n, 0.002));
    b.obox('cabinDark', stackPoint(0, START_S, STACK_FACE + 0.006), [0.017, 0, 0], scale(up, 0.017), scale(n, 0.002));
    b.obox('button', stackPoint(0, START_S, STACK_FACE + 0.01), [0.011, 0, 0], scale(up, 0.011), scale(n, 0.002));
    b.obox('glowStart', stackPoint(0, START_S, STACK_FACE + 0.0122), [0.0065, 0, 0], scale(up, 0.0022), scale(n, 0.0004));
    // 空調按鍵一排
    for (let k = -3; k <= 3; k++) {
      b.obox('button', stackPoint(k * 0.036, 0.305, STACK_FACE + 0.003), [0.014, 0, 0], scale(up, 0.009), scale(n, 0.003));
      b.obox(k === 0 ? 'glowAmber' : 'glowWhite', stackPoint(k * 0.036, 0.299, STACK_FACE + 0.0064), [0.004, 0, 0], scale(up, 0.0011), scale(n, 0.0004));
    }
    b.obox('cabinMetal', stackPoint(0, 0.345, STACK_FACE + 0.001), [0.13, 0, 0], scale(up, 0.0018), scale(n, 0.0015));
  }

  // ======== 中央通道 ========
  {
    const zs = [];
    for (let i = 0; i <= 16; i++) zs.push(-1.0 + (i / 16) * 1.7);
    const topAt = (z) => 0.43 - 0.03 * smooth(-0.36, 0.6, z) + 0.035 * smooth(0.05, 0.2, z) * (1 - smooth(0.5, 0.6, z));
    const rows = zs.map((z) => {
      const top = topAt(z);
      const w = 0.12;
      return [[-w, FLOOR], [-w, top - 0.02], [-w + 0.02, top], [w - 0.02, top], [w, top - 0.02], [w, FLOOR]].map(([px, py]) => [px, py, z]);
    });
    gridSurface(b, rows, {
      flip: true,
      creaseJ: new Set([1, 4]),
      classify: ({ i, j }) => (j === 0 || j === 4 ? 'cabinCarbon' : zs[i] > 0.08 && zs[i] < 0.52 ? 'leather' : 'cabinCarbon'),
    });
    for (const s of [1, -1]) {
      const seam = [];
      for (let z = 0.1; z <= 0.5; z += 0.05) seam.push([s * 0.1, topAt(z) + 0.0012, z]);
      strap(b, 'stitch', seam, 0.003, [0, 1, 0], 0.0015);
    }
    // 駕駛模式按鈕（三顆，選到的那顆上面的燈會亮）
    for (const [k, key] of [[-1, 'modeA'], [0, 'modeB'], [1, 'modeC']]) {
      const z = -0.27;
      const x = k * 0.05;
      b.obox('button', [x, topAt(z) + 0.006, z], [0.02, 0, 0], [0, 0.006, 0], [0, 0, 0.022]);
      b.obox(key, [x, topAt(z) + 0.0125, z - 0.012], [0.012, 0, 0], [0, 0.0006, 0], [0, 0, 0.0022]);
    }
    // 倒車撥桿、駐車鈕
    b.box('cabinMetal', -0.012, topAt(-0.17), -0.19, 0.012, topAt(-0.17) + 0.02, -0.16);
    b.obox('redCover', [0, topAt(-0.17) + 0.022, -0.175], [0.015, 0, 0], [0, 0.004, 0], [0, 0, 0.018]);
    b.obox('button', [0.06, topAt(-0.16) + 0.004, -0.16], [0.016, 0, 0], [0, 0.006, 0], [0, 0, 0.016]);
  }

  // ======== 踏板（鋁合金，防滑顆粒）與左腳歇腳板 ========
  {
    const pedal = (cx, w, h, y0) => {
      const z = -0.93 + (y0 - 0.2) * 0.25;
      const up = [0, 0.94, -0.34];
      b.obox('cabinMetal', [cx, y0, z], [w / 2, 0, 0], scale(up, h / 2), [0, 0.0029, 0.008]);
      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 3; c++) {
          const p = add([cx + (c - 1) * w * 0.28, y0, z + 0.0085], scale(up, (r - 1.5) * h * 0.2));
          b.obox('cabinDark', p, [0.005, 0, 0], [0, 0.005, 0], [0, 0, 0.0015]);
        }
      }
      b.beam('cabinDark', add([cx, y0, z - 0.01], scale(up, h * 0.4)), [cx, 0.52, -1.02], 0.016, 0.012, [0, 0, 1]);
    };
    pedal(-0.42, 0.085, 0.1, 0.25); // 煞車
    pedal(-0.3, 0.05, 0.15, 0.25); // 油門
    b.obox('cabinMetal', [-0.58, 0.22, -0.9], [0.045, 0, 0], [0, 0.1, -0.04], [0, 0.01, 0.025]); // 歇腳板
  }

  // ======== 遮陽板、車內後照鏡的支架 ========
  for (const x of [DRIVER_X, -DRIVER_X]) {
    const z = -0.03;
    b.obox('alcantara', [x, TOP(z) - 0.022, z], [0.16, 0, 0], [0, 0.007, 0], [0, -0.004, 0.08]);
  }
  {
    const r = REARVIEW;
    const mount = [0, TOP(-0.3) - 0.035, -0.3];
    b.beam('cabinDark', mount, [0, r.center[1] + 0.02, r.center[2] - 0.012], 0.018, 0.014, [0, 0, 1]);
    // 外殼（鏡面在前面 1.6 公分；第一人稱時 Cockpit 再蓋上一片會映出後方的鏡面）
    const n = r.normal;
    const right = normalize(cross([0, 1, 0], n));
    const up = cross(n, right);
    b.obox('cabinDark', r.center, scale(right, r.width / 2 + 0.01), scale(up, r.height / 2 + 0.009), scale(n, 0.016));
    const P = (sx, sy) => add(add(add(r.center, scale(right, sx)), scale(up, sy)), scale(n, 0.0163));
    const hw = r.width / 2;
    const hh = r.height / 2;
    b.polygon('mirrorGlass', [P(-hw, -hh), P(hw, -hh), P(hw, hh), P(-hw, hh)], n);
  }

  // ======== 座椅 ========
  bucketSeat(b, DRIVER_X, -1);
  bucketSeat(b, -DRIVER_X, 1);

  // ======== 方向盤 ========
  const wheel = steeringWheel();

  // ======== 引擎啟動鈕的紅色翻蓋（翻蓋座標：原點在轉軸＝上緣中間，x 右、y 沿著面板往上、z 朝外） ========
  const cover = new MeshBuilder();
  const cw = 0.021;
  const ch = 0.032;
  cover.obox('redCover', [0, -ch / 2, 0.0115], [cw, 0, 0], [0, ch / 2, 0], [0, 0, 0.002]);
  cover.obox('redCover', [0, -ch + 0.002, 0.006], [cw, 0, 0], [0, 0.002, 0], [0, 0, 0.0055]);
  for (const s of [1, -1]) cover.obox('redCover', [s * (cw - 0.002), -ch / 2, 0.006], [0.002, 0, 0], [0, ch / 2, 0], [0, 0, 0.0055]);
  cover.obox('cabinMetal', [0, 0, 0.004], [cw + 0.003, 0, 0], [0, 0.003, 0], [0, 0, 0.003]); // 轉軸
  const coverFrame = { origin: stackPoint(0, START_S - ch / 2 - 0.002, STACK_FACE + 0.006), right: [1, 0, 0], up: scale(STACK_D, -1), normal: STACK_N };

  return { main: b, wheelSpin: wheel.spin, wheelFixed: wheel.fixed, cover, coverFrame };
}
