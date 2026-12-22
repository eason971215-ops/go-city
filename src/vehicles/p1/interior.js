import { CylinderGeometry, Matrix4, Quaternion, TorusGeometry, Vector3 } from 'three';
import { MeshBuilder, add, cross, gridSurface, normalize, scale, smooth, sub } from '../svj/geometry.js';
import { COWL } from './body.js';

/**
 * V8 油電超跑的駕駛艙（左駕）：
 *   碳纖維座艙（地板、中央通道、門檻都是外露的碳纖維）、細長的儀表板（上面麂皮、下面碳纖維、圓形出風口）
 *   方向盤上方的儀表罩（數位儀表跟著轉向柱）、儀表板中間直立的中控螢幕、往下斜的碳纖維中控台
 *   （啟動鈕、五個駕駛模式鍵、D／N／R 檔位鍵、空調旋鈕）、圓形方向盤（麂皮握把、IPAS 與 DRS 按鍵、換檔撥片）
 *   碳纖維桶型座椅（橫條縫線的薄墊、橘色縫線）、橘色的三點式安全帶、金屬踏板、遮陽板、車內後照鏡
 *
 * 座標和車身一樣（車頭朝 -Z，原點在地面中心），單位公尺。
 * 會動、會亮的東西（儀表、中控螢幕、方向盤、按鍵的燈）只決定位置，由 P1Model 處理。
 */

export const DRIVER_X = -0.33;
export const EYE = [DRIVER_X, 0.96, 0.26];
const FLOOR = 0.14;
export const STEERING = { center: [DRIVER_X, 0.6, -0.21], radius: 0.172, tilt: 0.38, turns: 2.0 };
// 數位儀表：在方向盤上緣上面，面朝眼睛
export const CLUSTER = { center: [DRIVER_X, 0.752, -0.47], width: 0.235, height: 0.088 };
export const CLUSTER_N = normalize(sub(EYE, CLUSTER.center));
// 中控螢幕：直立（直的長方形），在儀表板中間稍微朝駕駛
export const CENTER_SCREEN = { center: [0, 0.655, -0.548], width: 0.108, height: 0.176, normal: normalize([-0.08, 0.38, 0.92]) };
export const REARVIEW = { center: [0, 1.04, -0.16], width: 0.22, height: 0.055 };
REARVIEW.normal = normalize(add(normalize(sub(EYE, REARVIEW.center)), [0, 0, 1]));
export const ROOF_FRONT = -0.12;

// 中控台斜面：上端 SPINE_TOP（螢幕下面）往後往下到中央通道
const SPINE_TOP = [0, 0.565, -0.585];
const SPINE_D = normalize([0, -0.235, 0.485]);
const SPINE_N = normalize(cross([1, 0, 0], SPINE_D)).map((v) => -v); // 朝上、朝後
export const spinePoint = (x, s, out = 0) => add(add(add(SPINE_TOP, [x, 0, 0]), scale(SPINE_D, s)), scale(SPINE_N, out));
export const SPINE = { d: SPINE_D, n: SPINE_N };
/** 啟動鈕、駕駛模式鍵、檔位鍵在中控台斜面上的位置（s：從上端往下的距離） */
export const START_BUTTON = { s: 0.075, radius: 0.019 };
export const MODE_BUTTONS = { s: 0.135, xs: [-0.064, -0.032, 0, 0.032, 0.064], w: 0.024, h: 0.016 };
export const GEAR_BUTTONS = { s: 0.215, xs: [-0.034, 0, 0.034], w: 0.026, h: 0.02 };

const _m = new Matrix4();
const _q = new Quaternion();
const _v = new Vector3();

// ---------------------------------------------------------------------------
// 小零件

/** 圓形出風口：金屬外圈、黑色的洞、三片葉片（center 在表面上，normal 朝外） */
function roundVent(b, center, normal, radius) {
  const helper = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = normalize(cross(helper, normal));
  const e2 = normalize(cross(normal, e1));
  const at = (a, r, out) => add(add(center, add(scale(e1, Math.cos(a) * r), scale(e2, Math.sin(a) * r))), scale(normal, out));
  const n = 20;
  for (let k = 0; k < n; k++) {
    const a0 = (k / n) * Math.PI * 2;
    const a1 = ((k + 1) / n) * Math.PI * 2;
    b.polygon('cabinMetal', [at(a0, radius, 0.006), at(a1, radius, 0.006), at(a1, radius * 0.8, 0.006), at(a0, radius * 0.8, 0.006)], normal);
    b.polygon('cabinMetal', [at(a0, radius, 0.006), at(a1, radius, 0.006), at(a1, radius, 0), at(a0, radius, 0)], add(scale(e1, Math.cos((a0 + a1) / 2)), scale(e2, Math.sin((a0 + a1) / 2))));
  }
  const hole = [];
  for (let k = 0; k < n; k++) hole.push(at((k / n) * Math.PI * 2, radius * 0.8, 0.002));
  b.polygon('void', hole, normal);
  for (const off of [-0.4, 0, 0.4]) b.obox('cabinDark', add(center, add(scale(e2, off * radius), scale(normal, 0.004))), scale(e1, radius * 0.74), scale(e2, 0.0018), scale(normal, 0.0025));
  b.obox('cabinMetal', add(center, scale(normal, 0.006)), scale(e1, 0.004), scale(e2, radius * 0.5), scale(normal, 0.003));
}

/** 沿著折線的扁帶子（安全帶）：up 決定帶子厚度的方向 */
function strap(b, key, points, width, up, thickness = 0.003) {
  for (let k = 0; k < points.length - 1; k++) b.beam(key, points[k], points[k + 1], width, thickness, up);
}

/** 平面上的圓盤（按鍵、亮圈）：center、法線、半徑，內半徑 inner > 0 時是圓環 */
function disc(b, key, center, normal, radius, inner = 0, segments = 20) {
  const helper = Math.abs(normal[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = normalize(cross(helper, normal));
  const e2 = normalize(cross(normal, e1));
  const at = (a, r) => add(center, add(scale(e1, Math.cos(a) * r), scale(e2, Math.sin(a) * r)));
  if (inner <= 0) {
    const pts = [];
    for (let k = 0; k < segments; k++) pts.push(at((k / segments) * Math.PI * 2, radius));
    b.polygon(key, pts, normal);
    return;
  }
  for (let k = 0; k < segments; k++) {
    const a0 = (k / segments) * Math.PI * 2;
    const a1 = ((k + 1) / segments) * Math.PI * 2;
    b.polygon(key, [at(a0, radius), at(a1, radius), at(a1, inner), at(a0, inner)], normal);
  }
}

/** 短圓柱（旋鈕、按鍵）：底面中心 base、軸向 axis、半徑、高度 */
function knob(b, key, base, axis, radius, height, segments = 18) {
  const geometry = new CylinderGeometry(radius, radius, height, segments);
  _q.setFromUnitVectors(_v.set(0, 1, 0), new Vector3(...axis).normalize());
  const c = add(base, scale(axis, height / 2));
  _m.compose(new Vector3(...c), _q, new Vector3(1, 1, 1));
  b.geometry(key, geometry, _m);
  geometry.dispose();
}

// ---------------------------------------------------------------------------

/** 儀表板斷面（y, z）：從下前方開始，往上、沿著上緣往後、沿著後面往下，再回到起點（封閉） */
const DASH = [
  [0.46, -0.99], [0.7, -0.97], [0.79, -0.885], [0.808, -0.76], [0.806, -0.65], [0.795, -0.585], [0.77, -0.56],
  [0.7, -0.565], [0.6, -0.6], [0.5, -0.68], [0.46, -0.8], [0.46, -0.99],
];

function dashSection(x) {
  // 越靠近車門，儀表板越往前收、越低（配合擋風玻璃與 A 柱）
  const end = smooth(0.5, 0.76, Math.abs(x));
  return DASH.map(([y, z], k) => [x, y - (k >= 2 && k <= 6 ? end * 0.03 : 0), z - (k >= 4 && k <= 9 ? end * 0.05 : 0)]);
}

function buildDash(b) {
  const xs = [];
  for (let k = 0; k <= 30; k++) xs.push(-0.76 + (1.52 * k) / 30);
  const grid = xs.map((x) => dashSection(x));
  gridSurface(b, grid, {
    creaseJ: new Set([2, 6, 9]),
    classify: ({ j }) => (j >= 1 && j < 6 ? 'alcantara' : j >= 6 && j < 9 ? 'cabinCarbon' : 'cabinPlastic'),
  });
  // 兩端封口（車門那邊）
  for (const side of [1, -1]) {
    const s = dashSection(side * 0.76);
    b.polygon('cabinCarbon', s.slice(0, -1), [side, 0, 0]);
  }
  // 儀表板上的橘色縫線（沿著上緣後面）
  const seam = xs.filter((x) => Math.abs(x) < 0.74).map((x) => {
    const s = dashSection(x);
    return [s[5][0], s[5][1] + 0.0015, s[5][2] - 0.004];
  });
  for (let k = 0; k < seam.length - 1; k++) if (k % 2 === 0) b.beam('stitch', seam[k], seam[k + 1], 0.003, 0.0015, [0, 1, 0]);
  // 圓形出風口：兩端、中控螢幕兩邊
  for (const side of [1, -1]) {
    roundVent(b, [side * 0.64, 0.655, -0.596], normalize([side * 0.15, 0.25, 1]), 0.036);
    roundVent(b, [side * 0.115, 0.7, -0.582], normalize([0, 0.3, 1]), 0.028);
  }
  // 中控螢幕的碳纖維框（螢幕本身由 P1Model 放）
  const sc = CENTER_SCREEN;
  const n = sc.normal;
  const right = normalize(cross([0, 1, 0], n));
  const up = normalize(cross(n, right));
  b.obox('cabinCarbon', sub(sc.center, scale(n, 0.008)), scale(right, sc.width / 2 + 0.012), scale(up, sc.height / 2 + 0.012), scale(n, 0.008));
  b.beam('cabinCarbon', sub(sc.center, scale(n, 0.016)), [0, 0.62, -0.62], 0.04, 0.06, [0, 1, 0]);
}

/** 儀表罩：數位儀表上方與兩側的碳纖維罩子，接到轉向柱 */
function buildClusterPod(b) {
  const c = CLUSTER.center;
  const n = CLUSTER_N;
  const right = normalize(cross([0, 1, 0], n));
  const up = normalize(cross(n, right));
  const hw = CLUSTER.width / 2 + 0.018;
  const hh = CLUSTER.height / 2 + 0.014;
  // 背板
  b.obox('cabinCarbon', sub(c, scale(n, 0.012)), scale(right, hw), scale(up, hh), scale(n, 0.008));
  // 上方的遮光罩（往駕駛那邊伸出來，弧形）
  const steps = 10;
  for (let k = 0; k < steps; k++) {
    const a0 = -1 + (2 * k) / steps;
    const a1 = -1 + (2 * (k + 1)) / steps;
    const p = (a, out) => add(add(add(c, scale(right, a * hw)), scale(up, hh - 0.006 * a * a * 4 + 0.006)), scale(n, out));
    b.polygon('alcantara', [p(a0, -0.02), p(a1, -0.02), p(a1, 0.045), p(a0, 0.045)], up);
    b.polygon('cabinCarbon', [p(a0, -0.02), p(a1, -0.02), add(p(a1, -0.02), scale(up, -0.006)), add(p(a0, -0.02), scale(up, -0.006))], scale(n, -1));
  }
  // 兩側
  for (const side of [1, -1]) {
    const e = add(c, scale(right, side * hw));
    b.polygon('cabinCarbon', [add(e, scale(up, -hh)), add(e, scale(up, hh + 0.008)), add(add(e, scale(up, hh + 0.008)), scale(n, 0.045)), add(add(e, scale(up, -hh * 0.3)), scale(n, 0.02))], scale(right, side));
  }
  // 罩子接到轉向柱：支架從儀表「下緣的後面」往下接，整根都在駕駛看儀表的視線下面。
  // （以前從背板中間接出來，斜斜經過螢幕前面，會擋住儀表中間）
  const stalk = [DRIVER_X, c[1] - CLUSTER.height / 2 - 0.045, c[2] - 0.03];
  b.beam('cabinCarbon', stalk, [DRIVER_X, STEERING.center[1] + 0.02, STEERING.center[2] - 0.12], 0.06, 0.05, [0, 1, 0]);
}

/** 中控台：從螢幕下面往後往下到中央通道的碳纖維斜面，上面有啟動鈕、模式鍵、檔位鍵、空調旋鈕、扶手 */
function buildConsole(b) {
  // 斜面本體：橫斷面是梯形（上窄下寬），沿著斜面往後
  const len = 0.5;
  const grid = [];
  for (let i = 0; i <= 12; i++) {
    const s = (len * i) / 12;
    const top = 0.075 - 0.01 * (s / len);
    const base = 0.095;
    const drop = 0.11 + 0.05 * (s / len);
    const row = [
      add(spinePoint(-base, s), scale(SPINE_N, -drop)),
      spinePoint(-top - 0.004, s, -0.006),
      spinePoint(-top, s),
      spinePoint(top, s),
      spinePoint(top + 0.004, s, -0.006),
      add(spinePoint(base, s), scale(SPINE_N, -drop)),
    ];
    grid.push(row);
  }
  gridSurface(b, grid, { creaseJ: new Set([1, 2, 3, 4]), classify: ({ j }) => (j === 2 ? 'cabinCarbon' : j === 0 || j === 4 ? 'cabinCarbon' : 'cabinDark'), flip: true });
  // 中央通道（從中控台一路到座椅後面）
  b.box('cabinCarbon', -0.12, FLOOR, -0.95, 0.12, 0.31, 0.72, { skip: ['bottom'] });
  // 扶手（皮革）
  const arm0 = spinePoint(0, 0.36, 0.004);
  b.obox('leather', add(arm0, [0, 0.025, 0.09]), [0.07, 0, 0], [0, 0.022, 0], [0, 0, 0.13]);

  // 空調旋鈕（兩顆）＋中間的按鍵列
  for (const x of [-0.052, 0.052]) {
    knob(b, 'cabinMetal', spinePoint(x, 0.025, 0.001), SPINE_N, 0.016, 0.014);
    disc(b, 'cabinDark', spinePoint(x, 0.025, 0.0155), SPINE_N, 0.011);
  }
  for (const x of [-0.018, 0, 0.018]) b.obox('button', spinePoint(x, 0.022, 0.004), [0.007, 0, 0], scale(SPINE_D, 0.006), scale(SPINE_N, 0.003));

  // 啟動鈕：金屬外圈、會亮的圈（glowStart）、中間黑色按鈕
  const sc = spinePoint(0, START_BUTTON.s, 0.001);
  const r = START_BUTTON.radius;
  knob(b, 'cabinMetal', sc, SPINE_N, r + 0.004, 0.008);
  disc(b, 'glowStart', add(sc, scale(SPINE_N, 0.0085)), SPINE_N, r, r - 0.0035);
  knob(b, 'button', add(sc, scale(SPINE_N, 0.008)), SPINE_N, r - 0.004, 0.005);

  // 五個駕駛模式鍵（E N S T R）：鍵本身＋上方一條會亮的小燈
  const keys = ['modeE', 'modeN', 'modeS', 'modeT', 'modeR'];
  MODE_BUTTONS.xs.forEach((x, k) => {
    const c = spinePoint(x, MODE_BUTTONS.s, 0.004);
    b.obox('button', c, [MODE_BUTTONS.w / 2, 0, 0], scale(SPINE_D, MODE_BUTTONS.h / 2), scale(SPINE_N, 0.004));
    b.obox(keys[k], add(spinePoint(x, MODE_BUTTONS.s - MODE_BUTTONS.h / 2 - 0.006, 0.003), [0, 0, 0]), [MODE_BUTTONS.w * 0.32, 0, 0], scale(SPINE_D, 0.0016), scale(SPINE_N, 0.001));
  });
  // D／N／R 檔位鍵（金屬）
  GEAR_BUTTONS.xs.forEach((x) => {
    const c = spinePoint(x, GEAR_BUTTONS.s, 0.005);
    b.obox('cabinMetal', c, [GEAR_BUTTONS.w / 2, 0, 0], scale(SPINE_D, GEAR_BUTTONS.h / 2), scale(SPINE_N, 0.005));
  });
  // 彈射起步鍵、雨刷、警示燈小鍵
  for (const [x, key] of [[-0.06, 'button'], [0.06, 'button']]) b.obox(key, spinePoint(x, GEAR_BUTTONS.s, 0.004), [0.011, 0, 0], scale(SPINE_D, 0.009), scale(SPINE_N, 0.004));
  b.obox('glowRed', spinePoint(0.06, GEAR_BUTTONS.s, 0.0085), [0.005, 0, 0], scale(SPINE_D, 0.004), scale(SPINE_N, 0.0006));
}

/**
 * 桶型座椅：碳纖維外殼＋橫條縫線的薄墊（中間）＋麂皮側翼。沿著座椅中線的路徑掃出斷面。
 * x：座椅中心
 */
const SEAT_PATH = [
  [0.07, 0.275], [0.18, 0.255], [0.3, 0.225], [0.41, 0.205], [0.5, 0.26], [0.55, 0.4], [0.58, 0.56], [0.61, 0.72], [0.635, 0.86], [0.655, 0.97], [0.665, 1.03],
];
function seatFrame(i, n) {
  const t = (i / n) * (SEAT_PATH.length - 1);
  const k = Math.min(SEAT_PATH.length - 2, Math.floor(t));
  const f = t - k;
  const a = SEAT_PATH[Math.max(0, k - 1)];
  const p0 = SEAT_PATH[k];
  const p1 = SEAT_PATH[k + 1];
  const b = SEAT_PATH[Math.min(SEAT_PATH.length - 1, k + 2)];
  // Catmull-Rom
  const cr = (j) => {
    const v0 = a[j];
    const v1 = p0[j];
    const v2 = p1[j];
    const v3 = b[j];
    return 0.5 * (2 * v1 + (-v0 + v2) * f + (2 * v0 - 5 * v1 + 4 * v2 - v3) * f * f + (-v0 + 3 * v1 - 3 * v2 + v3) * f * f * f);
  };
  const z = cr(0);
  const y = cr(1);
  const tz = p1[0] - p0[0];
  const ty = p1[1] - p0[1];
  const l = Math.hypot(tz, ty) || 1;
  return { z, y, t: [0, ty / l, tz / l], n: [0, tz / l, -ty / l], u: i / n };
}

function bucketSeat(b, x) {
  const n = 22;
  const J = 10;
  const pad = [];
  const shell = [];
  for (let i = 0; i <= n; i++) {
    const f = seatFrame(i, n);
    const back = smooth(0.35, 0.5, f.u); // 0 座墊 → 1 椅背
    const head = smooth(0.82, 0.95, f.u);
    const hw = 0.25 - 0.03 * back - 0.06 * head + 0.02 * smooth(0.55, 0.75, f.u) * (1 - head);
    const bolster = (0.05 + 0.045 * back) * (1 - 0.6 * head);
    const prow = [];
    const srow = [];
    for (let j = 0; j <= J; j++) {
      const s = -1 + (2 * j) / J;
      const a = Math.abs(s);
      const h = bolster * smooth(0.45, 0.85, a) - 0.012 * (1 - smooth(0, 0.5, a)) - 0.025 * smooth(0.92, 1, a);
      const p = [x + s * hw, f.y + f.n[1] * h, f.z + f.n[2] * h];
      prow.push(p);
      const sh = h - 0.04 - 0.02 * a;
      srow.push([x + s * hw * 1.05, f.y + f.n[1] * sh, f.z + f.n[2] * sh]);
    }
    pad.push(prow);
    shell.push(srow);
  }
  gridSurface(b, pad, {
    flip: true,
    creaseJ: new Set([3, 7]),
    classify: ({ j }) => (j >= 3 && j < 7 ? 'flute' : 'alcantara'),
  });
  gridSurface(b, shell, { classify: () => 'cabinCarbon' });
  // 側邊與上緣：墊子和外殼之間
  const sideStrip = (a, c, outward) => {
    for (let k = 0; k < a.length - 1; k++) b.polygon('cabinCarbon', [a[k], a[k + 1], c[k + 1], c[k]], outward);
  };
  sideStrip(pad.map((r) => r[0]), shell.map((r) => r[0]), [-1, 0, 0]);
  sideStrip(pad.map((r) => r[J]), shell.map((r) => r[J]), [1, 0, 0]);
  sideStrip(pad[n], shell[n], [0, 1, 0.3]);
  sideStrip(pad[0], shell[0], [0, 0.2, -1]);
  // 椅背上的安全帶開口（兩個黑色長孔）＋座墊下的滑軌
  const top = seatFrame(Math.round(n * 0.9), n);
  for (const s of [-0.07, 0.07]) b.obox('void', [x + s, top.y + top.n[1] * 0.005, top.z + top.n[2] * 0.005], [0.018, 0, 0], scale(top.t, 0.008), scale(top.n, 0.002));
  for (const s of [-0.16, 0.16]) b.box('cabinMetal', x + s - 0.012, FLOOR, 0.0, x + s + 0.012, FLOOR + 0.035, 0.5);
}

/** 方向盤（會跟著轉的部分）：座標＝方向盤平面（x 右、y 上、+z 朝駕駛） */
function buildWheel() {
  const spin = new MeshBuilder();
  const fixed = new MeshBuilder();
  const R = STEERING.radius;
  // 握把：麂皮圓環（上方中間一段橘色標記）
  const rim = new TorusGeometry(R, 0.0165, 12, 64);
  spin.geometry('alcantara', rim);
  rim.dispose();
  const marker = new TorusGeometry(R, 0.0172, 12, 6, 0.12);
  _m.makeRotationZ(Math.PI / 2 - 0.06);
  spin.geometry('stitch', marker, _m);
  marker.dispose();
  // 輻條：左右兩支（碳纖維）＋下面一支
  for (const side of [1, -1]) {
    spin.beam('cabinCarbon', [side * 0.05, -0.005, 0.012], [side * (R - 0.012), 0.012, 0.004], 0.04, 0.014, [0, 0, 1]);
    // 輻條上的按鍵：外側一顆圓形大鍵（左 IPAS、右 DRS）＋兩顆小鍵
    const big = [side * 0.105, 0.008, 0.021];
    knob(spin, 'button', big, [0, 0, 1], 0.012, 0.006);
    disc(spin, side < 0 ? 'glowIpas' : 'glowDrs', add(big, [0, 0, 0.0065]), [0, 0, 1], 0.0125, 0.009);
    for (const dy of [-0.022, 0.03]) spin.obox('button', [side * 0.07, dy, 0.02], [0.009, 0, 0], [0, 0.006, 0], [0, 0, 0.004]);
    // 換檔撥片（碳纖維，在方向盤後面）
    spin.obox('cabinCarbon', [side * (R - 0.01), 0.04, -0.03], [0.055, 0, 0], [0, 0.035, 0], [0, 0, 0.004]);
    spin.obox('cabinMetal', [side * (R + 0.035), 0.05, -0.03], [0.012, 0, 0], [0, 0.022, 0], [0, 0, 0.0045]);
  }
  spin.beam('cabinCarbon', [0, -0.05, 0.012], [0, -R + 0.012, 0.004], 0.034, 0.012, [0, 0, 1]);
  // 中間的皮革護墊（圓角長方形）與原創標誌
  const pad = [];
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    pad.push([Math.cos(a) * 0.062, Math.sin(a) * 0.045 - 0.004, 0.026]);
  }
  spin.polygon('leather', pad, [0, 0, 1]);
  for (let k = 0; k < 24; k++) {
    const a = pad[k];
    const c = pad[(k + 1) % 24];
    spin.polygon('leather', [a, c, [c[0] * 1.05, c[1] * 1.05, 0.006], [a[0] * 1.05, a[1] * 1.05, 0.006]], [a[0] + c[0], a[1] + c[1], 0.3]);
  }
  spin.polygon('emblem', [[-0.016, -0.018, 0.027], [0.016, -0.018, 0.027], [0.016, 0.01, 0.027], [-0.016, 0.01, 0.027]], [0, 0, 1], { uvs: [[0, 0.07], [1, 0.07], [1, 0.93], [0, 0.93]] });
  // 固定的部分：轉向柱外殼
  fixed.beam('cabinCarbon', [0, 0, -0.02], [0, 0.0, -0.2], 0.075, 0.07, [0, 1, 0]);
  // 撥桿（方向燈、雨刷）
  for (const side of [1, -1]) fixed.beam('cabinDark', [side * 0.03, 0.0, -0.05], [side * 0.13, 0.02, -0.035], 0.01, 0.01, [0, 1, 0]);
  return { spin, fixed };
}

/**
 * 建立整個駕駛艙。回傳 { main, wheelSpin, wheelFixed }（MeshBuilder）
 */
export function buildInterior() {
  const b = new MeshBuilder();
  buildDash(b);
  buildClusterPod(b);
  buildConsole(b);
  bucketSeat(b, DRIVER_X);
  bucketSeat(b, -DRIVER_X);

  // ---- 碳纖維地板、前面的腳踏區斜板、側牆、後隔板 ----
  b.polygon('cabinCarbon', [[-0.62, FLOOR, -0.98], [0.62, FLOOR, -0.98], [0.62, FLOOR, 0.74], [-0.62, FLOOR, 0.74]], [0, 1, 0]);
  b.polygon('cabinCarbon', [[-0.62, FLOOR, -0.98], [0.62, FLOOR, -0.98], [0.62, 0.47, -1.08], [-0.62, 0.47, -1.08]], [0, 0.3, 1]);
  for (const side of [1, -1]) {
    b.polygon('cabinCarbon', [[side * 0.62, FLOOR, -1.08], [side * 0.62, FLOOR, -0.8], [side * 0.62, 0.62, -0.8], [side * 0.62, 0.62, -1.0]], [-side, 0, 0]);
  }
  b.polygon('cabinCarbon', [[-0.74, FLOOR, 0.74], [0.74, FLOOR, 0.74], [0.7, 1.02, 0.74], [-0.7, 1.02, 0.74]], [0, 0, -1]);
  // 後隔板上的小窗（看得到引擎室）
  b.polygon('void', [[-0.36, 0.86, 0.738], [0.36, 0.86, 0.738], [0.32, 0.98, 0.738], [-0.32, 0.98, 0.738]], [0, 0, -1]);
  // 地毯（座椅前面的腳踏區）
  for (const x of [DRIVER_X, -DRIVER_X]) b.box('cabinPlastic', x - 0.2, FLOOR, -0.96, x + 0.2, FLOOR + 0.008, -0.05, { skip: ['bottom'] });

  // ---- 踏板（金屬，有防滑的黑色顆粒）：煞車、油門、左腳的休息踏板 ----
  const pedal = (cx, cy, cz, w, h, key = 'cabinMetal') => {
    const n = normalize([0, 0.55, 1]);
    const up = normalize(cross(n, [1, 0, 0])).map((v) => -v);
    b.obox(key, [cx, cy, cz], [w / 2, 0, 0], scale(up, h / 2), scale(n, 0.006));
    for (let k = 0; k < 4; k++) b.obox('cabinDark', add([cx, cy, cz], add(scale(up, (k - 1.5) * h * 0.22), scale(n, 0.007))), [w * 0.38, 0, 0], scale(up, 0.003), scale(n, 0.0015));
    b.beam('cabinDark', add([cx, cy, cz], scale(up, h / 2)), [cx, cy + 0.2, cz - 0.07], 0.012, 0.012, [1, 0, 0]);
  };
  pedal(DRIVER_X + 0.03, 0.27, -0.9, 0.1, 0.075);
  pedal(DRIVER_X + 0.16, 0.25, -0.93, 0.05, 0.16);
  pedal(DRIVER_X - 0.15, 0.24, -0.94, 0.07, 0.15, 'cabinDark');

  // ---- 遮陽板（麂皮）＋車內後照鏡 ----
  for (const side of [1, -1]) b.obox('alcantara', [side * 0.3, 1.105, -0.05], [0.2, 0, 0], [0, 0.006, 0.004], [0, -0.03, 0.09]);
  const rv = REARVIEW;
  const rn = rv.normal;
  const rr = normalize(cross([0, 1, 0], rn));
  const ru = normalize(cross(rn, rr));
  b.obox('cabinDark', sub(rv.center, scale(rn, 0.008)), scale(rr, rv.width / 2 + 0.006), scale(ru, rv.height / 2 + 0.006), scale(rn, 0.01));
  b.beam('cabinDark', sub(rv.center, scale(rn, 0.01)), [0, 1.13, -0.14], 0.016, 0.012, [0, 0, 1]);

  // ---- 安全帶（橘色，收好在座椅外側）：肩部固定點 → 座椅外側 → 地板 ----
  for (const x of [DRIVER_X, -DRIVER_X]) {
    const s = Math.sign(x);
    const top = [s * 0.66, 1.02, 0.66];
    const mid = [x + s * 0.27, 0.62, 0.6];
    const low = [x + s * 0.28, 0.22, 0.48];
    strap(b, 'belt', [top, mid, low], 0.045, [s, 0, 0]);
    b.obox('cabinMetal', mid, [0.004, 0, 0], [0, 0.03, 0], [0, 0, 0.012]); // 扣環
    b.obox('cabinDark', [s * 0.66, 1.02, 0.665], [0.02, 0, 0], [0, 0.03, 0], [0, 0, 0.012]); // 肩部的捲收器出口
    b.obox('cabinDark', [x - s * 0.17, FLOOR + 0.12, 0.44], [0.012, 0, 0], [0, 0.04, 0], [0, 0, 0.012]); // 中間的扣座
  }

  // ---- 擋風玻璃下緣的黑色飾條（從車內看） ----
  b.box('cabinPlastic', -0.7, 0.79, COWL + 0.002, 0.7, 0.8, COWL + 0.05, { skip: ['bottom'] });

  const wheel = buildWheel();
  return { main: b, wheelSpin: wheel.spin, wheelFixed: wheel.fixed };
}
