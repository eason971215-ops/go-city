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
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  SphereGeometry,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { lerp } from '../utils/math.js';
import { paintedPart as part } from '../utils/paint.js';
import { addNightFill } from '../utils/nightFill.js';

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
const CANOPY_HEIGHT = 0.6; // 傘面邊緣在手上方多高（公尺）
// 傘柄相對身體的方向：往後、往內各斜一點，傘面才會剛好在頭頂上
const UMBRELLA_TILT = new Quaternion().setFromEuler(new Euler(0.3, 0, -0.25));
const _armQ = new Quaternion();
const _elbowQ = new Quaternion();

/** 隨機的外表：膚色、髮型、衣服、褲子、鞋子、身高胖瘦，有些人邊走邊看手機 */
export function randomLook(rand) {
  const skin = rand.pick(SKIN);
  const shirt = rand.pick(SHIRTS);
  const pants = rand.pick(PANTS);
  return {
    skin,
    shirt,
    pants,
    hair: rand.pick(HAIR),
    shoes: rand.pick(SHOES),
    sleeve: rand.chance(0.35) ? skin : shirt, // 短袖
    legs: rand.chance(0.15) ? skin : pants, // 短褲
    longHair: rand.chance(0.35),
    phone: rand.chance(0.15),
    height: rand.range(0.92, 1.08),
    width: rand.range(0.94, 1.1),
    umbrella: rand.chance(0.6) ? rand.pick(UMBRELLAS) : null, // 有帶傘的人下雨時會撐傘，沒帶的會趕路
  };
}

function createGeometries() {
  const cap = () => part(new SphereGeometry(0.12, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.56), WHITE, 0, 0.765, 0.01);
  const hand = new SphereGeometry(0.047, 8, 6);
  hand.scale(0.85, 1.1, 1);
  return {
    pelvis: part(new BoxGeometry(0.32, 0.2, 0.21), WHITE, 0, -0.05, 0),
    torso: mergeGeometries([
      part(new BoxGeometry(0.32, 0.27, 0.2), WHITE, 0, 0.13, 0), // 腹部
      part(new BoxGeometry(0.39, 0.3, 0.23), WHITE, 0, 0.37, 0), // 胸口
      part(new CylinderGeometry(0.07, 0.08, 0.06, 10), WHITE, 0, 0.545, 0), // 衣領
    ]),
    head: mergeGeometries([
      part(new CylinderGeometry(0.048, 0.054, 0.12, 8), WHITE, 0, 0.61, 0), // 脖子
      part(new SphereGeometry(0.11, 12, 10), WHITE, 0, 0.75, 0),
      part(new BoxGeometry(0.024, 0.03, 0.02), EYES, -0.041, 0.765, -0.101),
      part(new BoxGeometry(0.024, 0.03, 0.02), EYES, 0.041, 0.765, -0.101),
    ]),
    hairShort: cap(),
    hairLong: mergeGeometries([cap(), part(new BoxGeometry(0.22, 0.24, 0.07), WHITE, 0, 0.66, 0.085)]),
    upperArm: part(new CapsuleGeometry(0.054, 0.17, 2, 8), WHITE, 0, -0.15, 0),
    forearm: part(new CapsuleGeometry(0.047, 0.16, 2, 8), WHITE, 0, -0.125, 0),
    hand: part(hand, WHITE, 0, -0.28, 0),
    thigh: part(new CapsuleGeometry(0.072, 0.27, 2, 8), WHITE, 0, -0.21, 0),
    shin: part(new CapsuleGeometry(0.06, 0.27, 2, 8), WHITE, 0, -0.19, 0),
    shoe: mergeGeometries([
      part(new BoxGeometry(0.11, 0.06, 0.26), WHITE, 0, -0.41, -0.045),
      part(new BoxGeometry(0.115, 0.022, 0.265), SOLE, 0, -0.4475, -0.045),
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
  ['head', 1, 'skin'],
  ['hairShort', 1, 'hair'],
  ['hairLong', 1, 'hair'],
  ['upperArm', 2, 'shirt'],
  ['forearm', 2, 'sleeve'],
  ['hand', 2, 'skin'],
  ['thigh', 2, 'pants'],
  ['shin', 2, 'legs'],
  ['shoe', 2, 'shoes'],
  ['umbrellaShaft', 1, 'shaft'],
  ['umbrellaCanopy', 1, 'umbrella'],
];
const DEFAULT_COLORS = { shaft: SHAFT, umbrella: SHAFT };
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
    const white = new Color('#ffffff');
    this.meshes = {};
    for (const [name, perPerson] of PARTS) {
      const mesh = new InstancedMesh(geometry[name], name === 'umbrellaCanopy' ? canopyMaterial : material, count * perPerson);
      mesh.name = `Pedestrian_${name}`;
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false; // 行人會到處走，用整群的範圍判斷會出錯
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      for (let i = 0; i < count * perPerson; i++) {
        mesh.setMatrixAt(i, ZERO);
        mesh.setColorAt(i, white);
      }
      scene.add(mesh);
      this.meshes[name] = mesh;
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
  }

  /** 換上這個人的外表 */
  setLook(index, look) {
    for (const [name, perPerson, key] of PARTS) {
      this._color.set(look[key] ?? DEFAULT_COLORS[key]);
      for (let k = 0; k < perPerson; k++) this.meshes[name].setColorAt(index * perPerson + k, this._color);
    }
    this._colorDirty = true;
  }

  hide(index) {
    for (const [name, perPerson] of PARTS) {
      for (let k = 0; k < perPerson; k++) this.meshes[name].setMatrixAt(index * perPerson + k, ZERO);
    }
    this._dirty = true;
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
    m.hairShort.setMatrixAt(index, ped.look.longHair ? ZERO : torso);
    m.hairLong.setMatrixAt(index, ped.look.longHair ? torso : ZERO);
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
