import {
  BoxGeometry,
  CapsuleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Euler,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  SphereGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, lerp } from '../utils/math.js';
import { pickWeighted } from '../utils/random.js';
import { paintedPart as part } from '../utils/paint.js';
import { addNightFill } from '../utils/nightFill.js';
import { applyPose } from '../player/Poses.js'; // [上下車]

const HIP_HEIGHT = 0.92; // 骨盆離地高度（和玩家角色一樣，腳才會剛好踩在地上）
const WHITE = '#ffffff'; // 白色的部分會被每個行人自己的顏色取代
const EYES = '#1b1b1d';
const SOLE = '#5a5a5e';

// 行人的穿著（玩家是橘色外套加背包，路人刻意不用同樣的打扮，才認得出玩家）
const SKIN = ['#f1c9a5', '#e2b48d', '#d2a27a', '#b47d55', '#8a5a3a', '#5e3f2a'];
const HAIR = ['#1c1714', '#2e221b', '#4a3324', '#7a5434', '#b08a58', '#d9c394', '#8f8f8f', '#6b2f24'];
const SHIRTS = [
  '#3d7cc9', '#2f9e6e', '#f2c14e', '#d94f70', '#7d5ba6', '#f4f1ea', '#2b2f36', '#5fb7c7',
  '#b8323a', '#8fbf4d', '#e9e2d0', '#4a5a78', '#c76b98', '#6f8f72', '#e0a458', '#9aa5b1',
];
const PANTS = ['#2c3646', '#1f2228', '#4b5563', '#6b4f3a', '#3a5a8c', '#c9b48a', '#59604f', '#7a2e3a'];
const SHOES = ['#f3f3f0', '#2b2b2b', '#6b4a32', '#3a4a6b', '#b8323a', '#d8d2c4'];
// 雨傘（黑色和深藍色最常見）
const UMBRELLAS = ['#222326', '#222326', '#1f2a44', '#1f2a44', '#b8323a', '#f2c14e', '#3d7cc9', '#2f9e6e', '#7d5ba6', '#d94f70', '#e9e2d0'];
const SHAFT = '#2e2e30';
// [人物細節] 外套（天氣冷的時候穿的人多）、口罩、帽子、眼鏡、斜背包、購物袋
const JACKETS = ['#2b2f36', '#1f2228', '#4a5a78', '#2f4f6f', '#6b4f3a', '#59604f', '#8a8f96', '#a33a3a', '#c9b48a', '#e9e2d0', '#3f5f4a'];
const MASKS = ['#f4f6f8', '#f4f6f8', '#bcd7ea', '#bcd7ea', '#2a2b2e', '#f2c6cf', '#cfd3d6'];
const CAPS = ['#1f2228', '#2b2f36', '#f4f1ea', '#3a5a8c', '#b8323a', '#59604f', '#c9b48a', '#2f9e6e'];
const GLASSES = ['#1b1b1d', '#1b1b1d', '#5a3a26', '#a2a8ae'];
const BAGS = ['#2b2420', '#1f2228', '#6b4a32', '#8a6a48', '#c9b48a', '#2f3e5c', '#7a2e3a'];
// [手機] 手機螢幕的顏色（亮的桌布、App 畫面；用衣服顏色決定，不多用亂數，其他人的外表才不會變）
const SCREENS = ['#8fd3ff', '#ffb7d5', '#b9f5c8', '#ffe28a', '#c9b8ff', '#ffd0a1', '#9ff0ec'];
const SHOPPING = ['#f4f1ea', '#c8a477', '#1f2228', '#b8323a', '#2f4f6f', '#d94f70', '#e9e2d0'];
// 髮型：短髮、長髮、丸子頭、馬尾、平頭（[值, 權重]）
const HAIR_STYLES = [['short', 40], ['long', 22], ['bun', 8], ['pony', 12], ['buzz', 18]];
const HAIR_MESHES = [['hairShort', 'short'], ['hairLong', 'long'], ['hairBun', 'bun'], ['hairPony', 'pony'], ['hairBuzz', 'buzz']];
const CANOPY_HEIGHT = 0.6; // 傘面邊緣在手上方多高（公尺）
// 傘柄相對身體的方向：往後、往內各斜一點，傘面才會剛好在頭頂上
const UMBRELLA_TILT = new Quaternion().setFromEuler(new Euler(0.3, 0, -0.25));
const _armQ = new Quaternion();
const _elbowQ = new Quaternion();

/**
 * 隨機的外表：膚色、髮型、衣服、褲子、鞋子、身高胖瘦，有些人邊走邊看手機。
 * temperature（°C，[人物細節]）：越冷穿外套的人越多，越熱短袖、短褲越多
 */
export function randomLook(rand, temperature = 22) {
  const t = Number.isFinite(temperature) ? temperature : 22;
  const skin = rand.pick(SKIN);
  const shirt = rand.pick(SHIRTS);
  const pants = rand.pick(PANTS);
  const jacket = rand.chance(clamp((24 - t) / 12, 0.05, 0.85)) ? rand.pick(JACKETS) : null;
  const shortSleeve = rand.chance(clamp((t - 18) / 10, 0.05, 0.75));
  const hairStyle = pickWeighted(rand, HAIR_STYLES);
  const phone = rand.chance(0.15);
  return {
    skin,
    shirt,
    pants,
    hair: rand.pick(HAIR),
    hairStyle,
    shoes: rand.pick(SHOES),
    jacket, // 敞開的外套（看得到裡面的衣服）
    arm: jacket ?? shirt, // 上臂
    sleeve: jacket ?? (shortSleeve ? skin : shirt), // 前臂：短袖就是皮膚
    legs: rand.chance(clamp((t - 22) / 12, 0.02, 0.4)) ? skin : pants, // 短褲
    mask: rand.chance(0.2) ? rand.pick(MASKS) : null, // 口罩
    cap: hairStyle !== 'bun' && rand.chance(0.12) ? rand.pick(CAPS) : null, // 棒球帽（丸子頭不戴）
    glasses: rand.chance(0.28) ? rand.pick(GLASSES) : null,
    bag: rand.chance(0.22) ? rand.pick(BAGS) : null, // 斜背包（背在左後方）
    shopping: !phone && rand.chance(0.15) ? rand.pick(SHOPPING) : null, // 右手提購物袋（看手機的人不提）
    phone,
    screen: phone ? SCREENS[SHIRTS.indexOf(shirt) % SCREENS.length] : null, // [手機] 螢幕的顏色
    height: rand.range(0.92, 1.08),
    width: rand.range(0.94, 1.1),
    umbrella: rand.chance(0.6) ? rand.pick(UMBRELLAS) : null, // 有帶傘的人下雨時會撐傘，沒帶的會趕路
  };
}

const _a = new Vector3();
const _b = new Vector3();
const _d = new Vector3();
const _n = new Vector3();
const _w = new Vector3();
const _basis = new Matrix4();

/** [人物細節] 兩點之間的一條帶子（背帶、眼鏡腳）：width 寬、thick 厚，厚的那一面朝 normal */
function strap(a, b, width, thick, normal, color) {
  _a.fromArray(a);
  _b.fromArray(b);
  _d.subVectors(_b, _a);
  const length = _d.length();
  _d.divideScalar(length);
  _n.fromArray(normal);
  _n.addScaledVector(_d, -_n.dot(_d)).normalize();
  _w.crossVectors(_d, _n);
  _basis.makeBasis(_w, _d, _n).setPosition((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
  return part(new BoxGeometry(width, length, thick).applyMatrix4(_basis), color);
}

/** [上下車] 安全帽（3/4 罩，前面留臉的開口；和 models/scooter.js 的騎士一樣） */
export function helmetGeometry(color = WHITE) {
  return mergeGeometries([
    part(new SphereGeometry(0.138, 14, 10, Math.PI * 1.5 + 0.75, Math.PI * 2 - 1.5, 0, Math.PI * 0.62).scale(1, 0.96, 1.08), color, 0, 0.78, 0.012),
    part(new BoxGeometry(0.24, 0.02, 0.05), color, 0, 0.825, -0.1),
  ]);
}

/**
 * [人物細節] 頭髮：頭頂的半球往後傾斜，前面露出額頭、後面蓋到後頸；眉毛也算頭髮（跟著髮色）。
 * 角色面向 -Z，頭的中心在 (0, 0.75, 0)、半徑 0.11
 */
function hairGeometries() {
  const brows = () => [-1, 1].map((side) => part(new BoxGeometry(0.034, 0.0075, 0.01), WHITE, side * 0.042, 0.788, -0.0965));
  const cap = () => part(new SphereGeometry(0.118, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(0.53), WHITE, 0, 0.755, 0.006);
  return {
    hairShort: mergeGeometries([cap(), ...brows()]),
    hairLong: mergeGeometries([
      cap(),
      ...brows(),
      part(new BoxGeometry(0.22, 0.27, 0.075), WHITE, 0, 0.655, 0.075), // 披在背後
      part(new BoxGeometry(0.03, 0.17, 0.1), WHITE, -0.106, 0.705, 0.035), // 蓋住耳朵
      part(new BoxGeometry(0.03, 0.17, 0.1), WHITE, 0.106, 0.705, 0.035),
    ]),
    hairBun: mergeGeometries([cap(), ...brows(), part(new SphereGeometry(0.05, 12, 8), WHITE, 0, 0.872, 0.06)]),
    hairPony: mergeGeometries([
      cap(),
      ...brows(),
      part(new SphereGeometry(0.026, 8, 6), WHITE, 0, 0.79, 0.118), // 綁頭髮的地方
      part(new CapsuleGeometry(0.028, 0.15, 3, 8).rotateX(-0.23), WHITE, 0, 0.705, 0.14), // 馬尾
    ]),
    hairBuzz: mergeGeometries([
      part(new SphereGeometry(0.1135, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(0.62), WHITE, 0, 0.757, 0.004),
      ...brows(),
    ]),
  };
}

/** [人物細節] 敞開的外套：左右兩片＋背後一片（中間露出裡面的衣服），後面有立起來的領子 */
function jacketGeometry() {
  const parts = [];
  for (const side of [-1, 1]) {
    parts.push(part(new BoxGeometry(0.17, 0.315, 0.25), WHITE, side * 0.12, 0.3725, 0)); // 胸口
    parts.push(part(new BoxGeometry(0.14, 0.28, 0.22), WHITE, side * 0.1, 0.1, 0)); // 腰
    parts.push(part(new BoxGeometry(0.035, 0.05, 0.13), WHITE, side * 0.095, 0.55, 0.02)); // 領子兩側
  }
  parts.push(part(new BoxGeometry(0.075, 0.315, 0.125), WHITE, 0, 0.3725, 0.0625));
  parts.push(part(new BoxGeometry(0.065, 0.28, 0.11), WHITE, 0, 0.1, 0.055));
  parts.push(part(new BoxGeometry(0.2, 0.055, 0.035), WHITE, 0, 0.55, 0.085)); // 領子
  return mergeGeometries(parts);
}

/** [人物細節] 斜背包：背在左後方的腰上，背帶從右肩斜過胸口 */
function bagGeometry() {
  return mergeGeometries([
    part(new BoxGeometry(0.21, 0.18, 0.07), WHITE, -0.095, 0.045, 0.135),
    part(new BoxGeometry(0.215, 0.075, 0.076), '#c4c4c4', -0.095, 0.1, 0.136), // 蓋子
    strap([0.13, 0.527, -0.127], [0.13, 0.527, 0.124], 0.035, 0.01, [0, 1, 0], WHITE), // 肩膀上
    strap([0.13, 0.527, 0.124], [-0.04, 0.13, 0.13], 0.035, 0.01, [0, 0, 1], WHITE), // 背後
    strap([0.13, 0.527, -0.127], [-0.045, 0.22, -0.127], 0.035, 0.008, [0, 0, -1], WHITE), // 胸前
    strap([-0.045, 0.22, -0.127], [-0.165, 0.04, -0.113], 0.035, 0.008, [0, 0, -1], WHITE),
  ]);
}

function createGeometries() {
  const hand = new SphereGeometry(0.047, 8, 6);
  hand.scale(0.85, 1.1, 1);
  const ear = () => new SphereGeometry(0.028, 8, 6).scale(0.4, 1.05, 0.75);
  return {
    pelvis: mergeGeometries([
      part(new BoxGeometry(0.32, 0.2, 0.21), WHITE, 0, -0.05, 0),
      part(new BoxGeometry(0.326, 0.028, 0.216), '#3a3330', 0, 0.034, 0), // [人物細節] 皮帶
    ]),
    torso: mergeGeometries([
      part(new BoxGeometry(0.32, 0.27, 0.2), WHITE, 0, 0.13, 0), // 腹部
      part(new BoxGeometry(0.39, 0.3, 0.23), WHITE, 0, 0.37, 0), // 胸口
      part(new CylinderGeometry(0.07, 0.08, 0.06, 10), WHITE, 0, 0.545, 0), // 衣領
    ]),
    jacket: jacketGeometry(),
    head: mergeGeometries([
      part(new CylinderGeometry(0.048, 0.054, 0.12, 8), WHITE, 0, 0.61, 0), // 脖子
      part(new SphereGeometry(0.11, 14, 12), WHITE, 0, 0.75, 0),
      part(new BoxGeometry(0.024, 0.03, 0.02), EYES, -0.041, 0.765, -0.101),
      part(new BoxGeometry(0.024, 0.03, 0.02), EYES, 0.041, 0.765, -0.101),
      // [人物細節] 鼻子（下面比較凸）、嘴巴、耳朵
      part(new BoxGeometry(0.022, 0.034, 0.024).rotateX(0.3), WHITE, 0, 0.742, -0.108),
      part(new BoxGeometry(0.036, 0.0065, 0.008), '#9a5a50', 0, 0.712, -0.1035),
      part(ear(), WHITE, -0.107, 0.745, 0.008),
      part(ear(), WHITE, 0.107, 0.745, 0.008),
    ]),
    ...hairGeometries(),
    // [人物細節] 口罩：包住下半臉的弧面，鼻子的地方凸起來
    mask: mergeGeometries([
      part(new CylinderGeometry(0.118, 0.107, 0.056, 14, 1, true, Math.PI - 1.3, 2.6), WHITE, 0, 0.722, 0),
      part(new BoxGeometry(0.036, 0.036, 0.02), WHITE, 0, 0.74, -0.121),
    ]),
    // [人物細節] 棒球帽：帽頂（往後傾一點）＋前面的帽簷
    cap: mergeGeometries([
      part(new SphereGeometry(0.124, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(0.2), WHITE, 0, 0.765, 0.006),
      part(new CylinderGeometry(0.125, 0.125, 0.012, 14, 1, false, Math.PI / 2, Math.PI).scale(1, 1, 1.55).rotateX(-0.08), WHITE, 0, 0.79, 0),
    ]),
    // [人物細節] 眼鏡：兩個鏡框、鼻樑架、鏡腳
    glasses: mergeGeometries(
      [-1, 1].flatMap((side) => {
        const cx = side * 0.042;
        const z = -0.116;
        return [
          part(new BoxGeometry(0.046, 0.0055, 0.005), WHITE, cx, 0.7793, z),
          part(new BoxGeometry(0.046, 0.0055, 0.005), WHITE, cx, 0.7528, z),
          part(new BoxGeometry(0.0055, 0.032, 0.005), WHITE, cx - 0.0203, 0.766, z),
          part(new BoxGeometry(0.0055, 0.032, 0.005), WHITE, cx + 0.0203, 0.766, z),
          part(new BoxGeometry(0.012, 0.005, 0.005), WHITE, side * 0.07, 0.776, -0.114), // 鉸鏈
          strap([side * 0.075, 0.776, -0.112], [side * 0.114, 0.77, -0.004], 0.004, 0.005, [side, 0, 0], WHITE),
        ];
      }).concat([part(new BoxGeometry(0.04, 0.005, 0.005), WHITE, 0, 0.772, -0.116)]),
    ),
    bag: bagGeometry(),
    helmet: helmetGeometry(), // [上下車] 機車騎士
    upperArm: part(new CapsuleGeometry(0.054, 0.17, 2, 8), WHITE, 0, -0.15, 0),
    forearm: part(new CapsuleGeometry(0.047, 0.16, 2, 8), WHITE, 0, -0.125, 0),
    hand: part(hand, WHITE, 0, -0.28, 0),
    thigh: part(new CapsuleGeometry(0.072, 0.27, 2, 8), WHITE, 0, -0.21, 0),
    shin: part(new CapsuleGeometry(0.06, 0.27, 2, 8), WHITE, 0, -0.19, 0),
    shoe: mergeGeometries([
      part(new BoxGeometry(0.11, 0.06, 0.26), WHITE, 0, -0.41, -0.045),
      part(new BoxGeometry(0.115, 0.022, 0.265), SOLE, 0, -0.4475, -0.045),
    ]),
    // [人物細節] 手機（拿在右手，螢幕朝自己的臉）
    // [手機] 和玩家的 GO Phone 同一款：大螢幕、細邊框（螢幕是另一個零件 phoneScreen，會發亮），背面三顆鏡頭
    phone: mergeGeometries([
      part(new BoxGeometry(0.076, 0.162, 0.008), '#2a2c31', 0, -0.3, -0.052),
      part(new BoxGeometry(0.036, 0.036, 0.003), '#3c3f46', -0.015, -0.36, -0.0465), // 鏡頭模組（背面）
      ...[[-0.024, -0.351], [-0.024, -0.369], [-0.006, -0.36]].map(([x, y]) =>
        part(new CylinderGeometry(0.0068, 0.0068, 0.004, 8).rotateX(Math.PI / 2), '#0d0e11', x, y, -0.0445),
      ),
    ]),
    phoneScreen: part(new BoxGeometry(0.071, 0.156, 0.0015), WHITE, 0, -0.3, -0.0565), // [手機] 螢幕（細邊框）
    // [人物細節] 購物袋：提把＋袋子（掛在右手下面，一直保持直立）
    shopping: mergeGeometries([
      part(new BoxGeometry(0.006, 0.07, 0.006), WHITE, 0, -0.035, -0.05),
      part(new BoxGeometry(0.006, 0.07, 0.006), WHITE, 0, -0.035, 0.05),
      part(new BoxGeometry(0.085, 0.28, 0.24), WHITE, 0, -0.21, 0),
      part(new BoxGeometry(0.087, 0.035, 0.242), '#d0d0d0', 0, -0.088, 0), // 袋口反摺
    ]),
    // 雨傘：傘柄從手掌往上；傘面是 8 片的圓錐，邊緣在 y=0（張開時用縮放做動畫）
    umbrellaShaft: mergeGeometries([
      part(new CylinderGeometry(0.011, 0.011, CANOPY_HEIGHT + 0.3, 6), WHITE, 0, (CANOPY_HEIGHT + 0.3) / 2 - 0.08, 0),
      part(new CylinderGeometry(0.019, 0.019, 0.11, 6), WHITE, 0, -0.05, 0), // 握把
    ]),
    umbrellaCanopy: part(new ConeGeometry(0.6, 0.22, 8, 1, true), WHITE, 0, 0.11, 0),
  };
}

// 每個部位：用哪個關節的位置、每個人有幾個（手腳有左右兩個）、用哪個顏色
const PARTS = [
  ['pelvis', 1, 'pants'],
  ['torso', 1, 'shirt'],
  ['jacket', 1, 'jacket'],
  ['head', 1, 'skin'],
  ['hairShort', 1, 'hair'],
  ['hairLong', 1, 'hair'],
  ['hairBun', 1, 'hair'],
  ['hairPony', 1, 'hair'],
  ['hairBuzz', 1, 'hair'],
  ['mask', 1, 'mask'],
  ['cap', 1, 'cap'],
  ['glasses', 1, 'glasses'],
  ['bag', 1, 'bag'],
  ['helmet', 1, 'helmet'], // [上下車]
  ['upperArm', 2, 'arm'],
  ['forearm', 2, 'sleeve'],
  ['hand', 2, 'skin'],
  ['thigh', 2, 'pants'],
  ['shin', 2, 'legs'],
  ['shoe', 2, 'shoes'],
  ['phone', 1, 'device'],
  ['phoneScreen', 1, 'screen'], // [手機]
  ['shopping', 1, 'shopping'],
  ['umbrellaShaft', 1, 'shaft'],
  ['umbrellaCanopy', 1, 'umbrella'],
];
// 沒有這樣東西的人：顏色用預設值（反正不會畫出來）
const DEFAULT_COLORS = { shaft: SHAFT, umbrella: SHAFT, jacket: WHITE, mask: WHITE, cap: WHITE, glasses: WHITE, bag: WHITE, helmet: WHITE, shopping: WHITE, device: WHITE, screen: WHITE, arm: WHITE };
// 太小的東西不投射陰影（省效能）
const NO_SHADOW = new Set(['mask', 'glasses', 'phone', 'phoneScreen']);
// [人物細節] 不是每個人都有的零件（髮型、外套、口罩…）：有的人才排進去畫（mesh.count = 幾個人有），沒有的人不花顯示卡的力氣
const SLOTTED = {
  jacket: (look) => !!look.jacket,
  mask: (look) => !!look.mask,
  cap: (look) => !!look.cap,
  glasses: (look) => !!look.glasses,
  bag: (look) => !!look.bag,
  helmet: (look) => !!look.helmet, // [上下車]
  phone: (look) => !!look.phone,
  phoneScreen: (look) => !!look.phone, // [手機]
  shopping: (look) => !!look.shopping,
};
for (const [name, style] of HAIR_MESHES) SLOTTED[name] = (look) => (look.hairStyle ?? 'short') === style;
const ON_TORSO = ['hairShort', 'hairLong', 'hairBun', 'hairPony', 'hairBuzz', 'jacket', 'mask', 'cap', 'glasses', 'bag', 'helmet']; // 跟著上半身動的零件
const _slotMatrix = new Matrix4();
const _slotColor = new Color();
const ZERO = new Matrix4().makeScale(0, 0, 0);

/**
 * 一大群行人的畫面：所有人共用同一組零件，每個零件是一個 InstancedMesh，
 * 80 個行人只要 11 次繪製。每個人的姿勢用一副「骨架」算好後，把各關節的位置寫進去。
 */
export class PedestrianCrowd {
  constructor(scene, count) {
    const geometry = createGeometries();
    const material = addNightFill(new MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
    // 傘面：從下面也看得到（雙面），一片一片的平面光影
    const canopyMaterial = addNightFill(
      new MeshStandardMaterial({ vertexColors: true, roughness: 0.45, side: DoubleSide, flatShading: true }),
    );
    // [手機] 手機螢幕：不受光影響（自己會亮，晚上看得到）
    const screenMaterial = new MeshBasicMaterial({ vertexColors: true });
    const white = new Color('#ffffff');
    this.meshes = {};
    for (const [name, perPerson] of PARTS) {
      const partMaterial = name === 'umbrellaCanopy' ? canopyMaterial : name === 'phoneScreen' ? screenMaterial : material; // [手機]
      const mesh = new InstancedMesh(geometry[name], partMaterial, count * perPerson);
      mesh.name = `Pedestrian_${name}`;
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false; // 行人會到處走，用整群的範圍判斷會出錯
      mesh.castShadow = !NO_SHADOW.has(name);
      mesh.receiveShadow = true;
      for (let i = 0; i < count * perPerson; i++) {
        mesh.setMatrixAt(i, ZERO);
        mesh.setColorAt(i, white);
      }
      scene.add(mesh);
      this.meshes[name] = mesh;
    }
    // 每個人在這些零件裡排第幾個（-1 = 沒有）
    this._slots = {};
    for (const name of Object.keys(SLOTTED)) {
      this._slots[name] = { owner: new Int32Array(count), of: new Int32Array(count).fill(-1), size: 0 };
      this.meshes[name].count = 0;
    }
    this._color = new Color();
    this._dirty = false;
    this._colorDirty = false;

    // 骨架（和玩家角色同樣的結構）：root（腳底）→ body（骨盆）→ torso → shoulder → elbow；body → hip → knee
    this.root = new Object3D();
    this.root.rotation.order = 'YXZ'; // 先轉身體方向，再往後倒
    this.body = new Object3D();
    this.root.add(this.body);
    this.torso = new Object3D();
    this.body.add(this.torso);
    this.shoulders = [-1, 1].map((side) => {
      const shoulder = new Object3D();
      shoulder.position.set(side * 0.225, 0.49, 0);
      this.torso.add(shoulder);
      return shoulder;
    });
    this.elbows = this.shoulders.map((shoulder) => {
      const elbow = new Object3D();
      elbow.position.y = -0.29;
      shoulder.add(elbow);
      return elbow;
    });
    this.hips = [-1, 1].map((side) => {
      const hip = new Object3D();
      hip.position.set(side * 0.1, -0.04, 0);
      this.body.add(hip);
      return hip;
    });
    this.knees = this.hips.map((hip) => {
      const knee = new Object3D();
      knee.position.y = -0.42;
      hip.add(knee);
      return knee;
    });
    // 雨傘拿在左手（右手可能在看手機）：傘柄從手掌往上，傘面在傘柄上方
    this.umbrella = new Object3D();
    this.umbrella.position.y = -0.28;
    this.elbows[0].add(this.umbrella);
    this.canopy = new Object3D();
    this.canopy.position.y = CANOPY_HEIGHT;
    this.umbrella.add(this.canopy);
    // [人物細節] 購物袋掛在右手下面（和傘柄一樣抵消手臂的角度，保持直立）
    this.carry = new Object3D();
    this.carry.position.y = -0.3;
    this.elbows[1].add(this.carry);
  }

  /** 換上這個人的外表 */
  setLook(index, look) {
    for (const [name, perPerson, key] of PARTS) {
      this._color.set(look[key] ?? DEFAULT_COLORS[key]);
      if (this._slots[name]) {
        this._release(name, index);
        if (SLOTTED[name](look)) {
          const slot = this._allocate(name, index);
          this.meshes[name].setColorAt(slot, this._color);
          this.meshes[name].setMatrixAt(slot, ZERO);
        }
        continue;
      }
      for (let k = 0; k < perPerson; k++) this.meshes[name].setColorAt(index * perPerson + k, this._color);
    }
    this._colorDirty = true;
    this._dirty = true;
  }

  hide(index) {
    for (const [name, perPerson] of PARTS) {
      if (this._slots[name]) {
        this._release(name, index);
        continue;
      }
      for (let k = 0; k < perPerson; k++) this.meshes[name].setMatrixAt(index * perPerson + k, ZERO);
    }
    this._dirty = true;
  }

  /** [人物細節] 幫這個人在零件 name 裡排一個位置（排在最後面） */
  _allocate(name, index) {
    const s = this._slots[name];
    const slot = s.size++;
    s.owner[slot] = index;
    s.of[index] = slot;
    this.meshes[name].count = s.size;
    return slot;
  }

  /** [人物細節] 這個人不用零件 name 了：最後一個人搬到他的位置，保持前面沒有空位 */
  _release(name, index) {
    const s = this._slots[name];
    const slot = s.of[index];
    if (slot < 0) return;
    const mesh = this.meshes[name];
    const last = --s.size;
    if (slot !== last) {
      const moved = s.owner[last];
      mesh.getMatrixAt(last, _slotMatrix);
      mesh.setMatrixAt(slot, _slotMatrix);
      mesh.getColorAt(last, _slotColor);
      mesh.setColorAt(slot, _slotColor);
      s.owner[slot] = moved;
      s.of[moved] = slot;
    }
    mesh.setMatrixAt(last, ZERO);
    s.of[index] = -1;
    mesh.count = s.size;
    this._dirty = true;
    this._colorDirty = true;
  }

  /** [人物細節] 零件 name 寫在這個人的位置上（他沒有這個零件就不寫） */
  _put(name, index, matrix) {
    const slot = this._slots[name].of[index];
    if (slot >= 0) this.meshes[name].setMatrixAt(slot, matrix);
  }

  /** 依照行人的位置與動作擺好骨架，寫進各個零件 */
  write(index, ped) {
    this._pose(ped);
    this.root.updateMatrixWorld(true);
    const m = this.meshes;
    const torso = this.torso.matrixWorld;
    m.pelvis.setMatrixAt(index, this.body.matrixWorld);
    m.torso.setMatrixAt(index, torso);
    m.head.setMatrixAt(index, torso);
    for (const name of ON_TORSO) this._put(name, index, torso);
    this._put('phone', index, this.elbows[1].matrixWorld);
    this._put('phoneScreen', index, this.elbows[1].matrixWorld); // [手機]
    this._put('shopping', index, this.carry.matrixWorld);
    for (let k = 0; k < 2; k++) {
      const i = index * 2 + k;
      m.upperArm.setMatrixAt(i, this.shoulders[k].matrixWorld);
      m.forearm.setMatrixAt(i, this.elbows[k].matrixWorld);
      m.hand.setMatrixAt(i, this.elbows[k].matrixWorld);
      m.thigh.setMatrixAt(i, this.hips[k].matrixWorld);
      m.shin.setMatrixAt(i, this.knees[k].matrixWorld);
      m.shoe.setMatrixAt(i, this.knees[k].matrixWorld);
    }
    const holding = ped.umbrella > 0.03;
    m.umbrellaShaft.setMatrixAt(index, holding ? this.umbrella.matrixWorld : ZERO);
    m.umbrellaCanopy.setMatrixAt(index, holding ? this.canopy.matrixWorld : ZERO);
    this._dirty = true;
  }

  /** 這一格畫面改過的資料一起送到顯示卡 */
  commit() {
    if (this._dirty) {
      for (const mesh of Object.values(this.meshes)) mesh.instanceMatrix.needsUpdate = true;
      this._dirty = false;
    }
    if (this._colorDirty) {
      for (const mesh of Object.values(this.meshes)) mesh.instanceColor.needsUpdate = true;
      this._colorDirty = false;
    }
  }

  /** 走路、跑步、看手機、跌倒躺在地上的姿勢（和玩家角色的動作做法相同） */
  _pose(ped) {
    if (ped.act?.pose) {
      // [上下車] 位置、方向、姿勢都由 Boarding 決定
      const look = ped.look;
      const p = ped.position;
      this._rig ??= { hips: this.hips, knees: this.knees, shoulders: this.shoulders, elbows: this.elbows, body: this.body, torso: this.torso };
      applyPose(this._rig, ped.act.pose);
      this.root.position.set(p.x, p.y, p.z);
      if (ped.act.quaternion) this.root.quaternion.copy(ped.act.quaternion);
      else this.root.rotation.set(0, ped.yaw, 0);
      this.root.scale.set(look.width, look.height, look.width);
      this.hipsMoved = true;
      return;
    }
    if (this.hipsMoved) {
      this.hipsMoved = false;
      for (const hip of this.hips) hip.rotation.set(0, 0, 0);
    }
    const { move, run, fall, look } = ped;
    const idle = 1 - move;
    const s = Math.sin(ped.phase);
    const c = Math.cos(ped.phase);
    const breath = Math.sin(ped.breath);

    const legSwing = move * (0.5 + 0.3 * run);
    const kneeLift = 0.65 + 0.75 * run;
    let hipL = s * legSwing;
    let hipR = -s * legSwing;
    let kneeL = -move * (0.07 + kneeLift * Math.pow(Math.max(0, c), 1.5));
    let kneeR = -move * (0.07 + kneeLift * Math.pow(Math.max(0, -c), 1.5));

    const armSwing = move * (0.35 + 0.45 * run);
    let shoulderL = -s * armSwing;
    let shoulderR = s * armSwing;
    const elbowBase = 0.12 + move * (0.18 + 1.0 * run);
    let elbowL = elbowBase + Math.max(0, shoulderL) * 0.5;
    let elbowR = elbowBase + Math.max(0, shoulderR) * 0.5;
    let spreadL = 0.06 + 0.05 * run + idle * breath * 0.012;
    let spreadR = spreadL;

    // 看手機：右手拿在胸前（跑步時就收起來）
    if (look.phone) {
      const hold = 1 - run;
      shoulderR = lerp(shoulderR, 0.38, hold);
      elbowR = lerp(elbowR, 2.05, hold);
      spreadR = lerp(spreadR, 0.22, hold);
    }

    // 撐傘：左手舉在胸前，傘柄保持直立（抵消手臂的角度），傘面張開的動畫用縮放
    const hold = Math.min(1, ped.umbrella * 2.5);
    if (hold > 0) {
      shoulderL = lerp(shoulderL, 0.25, hold);
      elbowL = lerp(elbowL, 2.2, hold);
      spreadL = lerp(spreadL, -0.12, hold);
    }
    const open = ped.umbrella;
    this.canopy.scale.set(0.12 + 0.88 * open, 0.4 + 0.6 * open, 0.12 + 0.88 * open);

    // 躺在地上：手腳攤開
    if (fall > 0) {
      hipL = lerp(hipL, 0.15, fall);
      hipR = lerp(hipR, -0.1, fall);
      kneeL = lerp(kneeL, -0.35, fall);
      kneeR = lerp(kneeR, -0.12, fall);
      shoulderL = lerp(shoulderL, -0.5, fall);
      shoulderR = lerp(shoulderR, -0.3, fall);
      elbowL = lerp(elbowL, 0.5, fall);
      elbowR = lerp(elbowR, 0.3, fall);
      spreadL = lerp(spreadL, 1.0, fall);
      spreadR = lerp(spreadR, 0.8, fall);
    }

    this.hips[0].rotation.x = hipL;
    this.hips[1].rotation.x = hipR;
    this.knees[0].rotation.x = kneeL;
    this.knees[1].rotation.x = kneeR;
    this.shoulders[0].rotation.set(shoulderL, 0, -spreadL);
    this.shoulders[1].rotation.set(shoulderR, 0, spreadR);
    this.elbows[0].rotation.x = elbowL;
    this.elbows[1].rotation.x = elbowR;
    if (ped.umbrella > 0.03) {
      // 傘柄掛在手上，先抵消整隻手臂的旋轉，再轉到想要的方向
      _armQ.setFromEuler(this.shoulders[0].rotation).multiply(_elbowQ.setFromEuler(this.elbows[0].rotation));
      this.umbrella.quaternion.copy(_armQ.invert()).multiply(UMBRELLA_TILT);
    }
    if (look.shopping) {
      // [人物細節] 購物袋：抵消右手的旋轉，袋子一直往下垂
      _armQ.setFromEuler(this.shoulders[1].rotation).multiply(_elbowQ.setFromEuler(this.elbows[1].rotation));
      this.carry.quaternion.copy(_armQ.invert());
    }

    const bob = move * (0.02 + 0.04 * run) * s * s;
    this.body.position.y = HIP_HEIGHT - bob * (1 - fall) + idle * breath * 0.004;
    const phoneLean = look.phone ? 0.08 * (1 - run) : 0;
    this.torso.rotation.set(-(0.04 * move + 0.2 * run) - phoneLean + idle * breath * 0.01, s * 0.08 * move, 0);

    const p = ped.position;
    this.root.position.set(p.x, p.y + fall * 0.13, p.z);
    this.root.rotation.set(fall * Math.PI * 0.5, ped.yaw, 0);
    this.root.scale.set(look.width, look.height, look.width);
  }
}
