import {
  BoxGeometry,
  Color,
  SphereGeometry,
  TorusGeometry,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Euler,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  Quaternion,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, lerp } from '../utils/math.js';
import { paintedPart as piece } from '../utils/paint.js';
import { BEARD_IDS, FACE_GLSL, HAIR_IDS, HAT_IDS, HEAD_DROP, HEAD_SIZE, JACKET_IDS, NECK, TOP_IDS, part } from '../player/Anatomy.js'; // [人物細緻]
import { addNightFill } from '../utils/nightFill.js';
import { applyPose } from '../player/Poses.js'; // [上下車]

const HIP_HEIGHT = 0.92; // 骨盆離地高度（和玩家角色一樣，腳才會剛好踩在地上）
const WHITE = '#ffffff'; // 白色的部分會被每個行人自己的顏色取代
const SHAFT = '#2e2e30';
const CANOPY_HEIGHT = 0.6; // 傘面邊緣在手上方多高（公尺）
// 傘柄相對身體的方向：往後、往內各斜一點，傘面才會剛好在頭頂上
const UMBRELLA_TILT = new Quaternion().setFromEuler(new Euler(0.3, 0, -0.25));
const _armQ = new Quaternion();
const _elbowQ = new Quaternion();

/** 隨機的外表（臉型、身材、髮型、衣服…，見 player/People.js） */
export { randomPerson as randomLook } from '../player/People.js';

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
  return piece(new BoxGeometry(width, length, thick).applyMatrix4(_basis), color);
}

/** [人物細節] 斜背包：背在左後方的腰上，背帶從右肩斜過胸口 */
function bagGeometry() {
  return mergeGeometries([
    piece(new BoxGeometry(0.21, 0.18, 0.07), WHITE, -0.095, 0.045, 0.135),
    piece(new BoxGeometry(0.215, 0.075, 0.076), '#c4c4c4', -0.095, 0.1, 0.136), // 蓋子
    strap([0.13, 0.527, -0.127], [0.13, 0.527, 0.124], 0.035, 0.01, [0, 1, 0], WHITE), // 肩膀上
    strap([0.13, 0.527, 0.124], [-0.04, 0.13, 0.13], 0.035, 0.01, [0, 0, 1], WHITE), // 背後
    strap([0.13, 0.527, -0.127], [-0.045, 0.22, -0.127], 0.035, 0.008, [0, 0, -1], WHITE), // 胸前
    strap([-0.045, 0.22, -0.127], [-0.165, 0.04, -0.113], 0.035, 0.008, [0, 0, -1], WHITE),
  ]);
}

/** 身體以外、拿在手上的東西（身體的零件在 player/Anatomy.js） */
function createProps() {
  return {
    bag: bagGeometry(),
    // [人物細節] 手機（拿在右手，螢幕朝自己的臉）
    // [手機] 和玩家的 GO Phone 同一款：大螢幕、細邊框（螢幕是另一個零件 phoneScreen，會發亮），背面三顆鏡頭
    phone: mergeGeometries([
      piece(new BoxGeometry(0.076, 0.162, 0.008), '#2a2c31', 0, -0.3, -0.052),
      piece(new BoxGeometry(0.036, 0.036, 0.003), '#3c3f46', -0.015, -0.36, -0.0465), // 鏡頭模組（背面）
      ...[[-0.024, -0.351], [-0.024, -0.369], [-0.006, -0.36]].map(([x, y]) =>
        piece(new CylinderGeometry(0.0068, 0.0068, 0.004, 8).rotateX(Math.PI / 2), '#0d0e11', x, y, -0.0445),
      ),
    ]),
    phoneScreen: piece(new BoxGeometry(0.071, 0.156, 0.0015), WHITE, 0, -0.3, -0.0565), // [手機] 螢幕（細邊框）
    // [人物細節] 購物袋：提把＋袋子（掛在右手下面，一直保持直立）
    shopping: mergeGeometries([
      piece(new BoxGeometry(0.006, 0.07, 0.006), WHITE, 0, -0.035, -0.05),
      piece(new BoxGeometry(0.006, 0.07, 0.006), WHITE, 0, -0.035, 0.05),
      piece(new BoxGeometry(0.085, 0.28, 0.24), WHITE, 0, -0.21, 0),
      piece(new BoxGeometry(0.087, 0.035, 0.242), '#d0d0d0', 0, -0.088, 0), // 袋口反摺
    ]),
    // 雨傘：傘柄從手掌往上；傘面是 8 片的圓錐，邊緣在 y=0（張開時用縮放做動畫）
    umbrellaShaft: mergeGeometries([
      piece(new CylinderGeometry(0.011, 0.011, CANOPY_HEIGHT + 0.3, 6), WHITE, 0, (CANOPY_HEIGHT + 0.3) / 2 - 0.08, 0),
      piece(new CylinderGeometry(0.019, 0.019, 0.11, 6), WHITE, 0, -0.05, 0), // 握把
    ]),
    umbrellaCanopy: piece(new ConeGeometry(0.6, 0.22, 8, 1, true), WHITE, 0, 0.11, 0),
    // [職業] 公事包（右手提著，一直保持直立）
    briefcase: mergeGeometries([
      piece(new BoxGeometry(0.075, 0.27, 0.38), WHITE, 0, -0.2, 0),
      piece(new BoxGeometry(0.077, 0.012, 0.382), '#9a9a9a', 0, -0.1, 0), // 蓋子的縫
      piece(new BoxGeometry(0.012, 0.012, 0.11), '#2a2a2a', 0, -0.045, 0), // 提把
      piece(new BoxGeometry(0.012, 0.03, 0.012), '#2a2a2a', 0, -0.055, -0.05),
      piece(new BoxGeometry(0.012, 0.03, 0.012), '#2a2a2a', 0, -0.055, 0.05),
      piece(new BoxGeometry(0.079, 0.02, 0.03), '#c9a84a', 0, -0.105, -0.12), // 扣環
      piece(new BoxGeometry(0.079, 0.02, 0.03), '#c9a84a', 0, -0.105, 0.12),
    ]),
    // [職業] 籃球（右手拿在腰邊）
    ball: mergeGeometries([
      piece(new SphereGeometry(0.12, 14, 10), '#d8661f', 0.11, 0.02, 0),
      piece(new TorusGeometry(0.121, 0.004, 4, 24), '#2a1a10', 0.11, 0.02, 0),
      piece(new TorusGeometry(0.121, 0.004, 4, 24).rotateY(Math.PI / 2), '#2a1a10', 0.11, 0.02, 0),
      piece(new TorusGeometry(0.121, 0.004, 4, 24).rotateX(Math.PI / 2), '#2a1a10', 0.11, 0.02, 0),
    ]),
    // [職業] 外送員背的保溫箱
    deliveryBox: mergeGeometries([
      piece(new BoxGeometry(0.4, 0.4, 0.34), WHITE, 0, 0.3, 0.27),
      piece(new BoxGeometry(0.405, 0.05, 0.345), '#bdbdbd', 0, 0.475, 0.27), // 蓋子
      piece(new BoxGeometry(0.3, 0.12, 0.006), '#f4f1ea', 0, 0.3, 0.443), // 背面的白色方塊（沒有字）
      strap([0.11, 0.527, -0.127], [0.11, 0.53, 0.1], 0.04, 0.01, [0, 1, 0], '#222222'),
      strap([-0.11, 0.527, -0.127], [-0.11, 0.53, 0.1], 0.04, 0.01, [0, 1, 0], '#222222'),
      strap([0.11, 0.527, -0.127], [0.1, 0.2, -0.128], 0.04, 0.008, [0, 0, -1], '#222222'),
      strap([-0.11, 0.527, -0.127], [-0.1, 0.2, -0.128], 0.04, 0.008, [0, 0, -1], '#222222'),
    ]),
  };
}

/**
 * 每個零件：
 *   name 名字（Anatomy 的零件名，或 createProps 的）、at 跟著哪個關節、main／alt 主色和副色（從 look 拿）、
 *   when 這個人有沒有這個零件、shadow 要不要影子、sides 左右各一個（[-1, 1] 的其中幾邊）
 * 沒有這個零件的人不會排進去畫，所以畫面上沒有人穿的款式不花時間
 */
const sleeveOf = (look) => look.sleeves ?? 'long';
const legsOf = (look) => (look.bottom === 'skirt' ? 'bare' : (look.bottom ?? 'pants'));
const shoeOf = (look) => (look.shoe === 'leather' || look.shoe === 'heel' ? 'leather' : 'sneaker');
const PARTS = [{ name: 'head', at: 'head', main: 'skin', alt: 'hair', when: () => true }];
for (const id of HAIR_IDS) PARTS.push({ name: `hair:${id}`, at: 'head', main: 'hair', when: (l) => !l.helmet && (HAIR_IDS.includes(l.hairStyle) ? l.hairStyle : 'short') === id, shadow: ['long', 'wavy', 'puff', 'bob', 'bobFringe'].includes(id) });
for (const id of BEARD_IDS) PARTS.push({ name: `beard:${id}`, at: 'head', main: 'hair', when: (l) => l.beard === id && !l.mask, shadow: false });
for (const name of ['mask', 'cap', 'glasses', 'helmet']) PARTS.push({ name, at: 'head', main: name, when: (l) => Boolean(l[name]) && (name !== 'cap' || !l.hat), shadow: name === 'cap' || name === 'helmet' });
for (const id of HAT_IDS) PARTS.push({ name: `hat:${id}`, at: 'head', main: 'hatColor', when: (l) => l.hat === id && !l.helmet }); // [職業] 安全帽、草帽、毛帽、警帽
for (const body of ['man', 'woman']) {
  const is = (l) => (l.woman ? 'woman' : 'man') === body;
  for (const id of TOP_IDS) PARTS.push({ name: `top:${id}:${body}`, at: 'torso', main: 'shirt', alt: 'accent', when: (l) => is(l) && (TOP_IDS.includes(l.top) ? l.top : 'tee') === id });
  for (const id of JACKET_IDS) PARTS.push({ name: `jacket:${id}:${body}`, at: 'torso', main: 'jacket', when: (l) => is(l) && l.jacket && (l.jacketStyle ?? 'open') === id });
  PARTS.push({ name: `pelvis:${body}`, at: 'pelvis', main: 'pants', when: is });
  // [職業] 胸前的東西：領帶、蝴蝶結、聽診器、相機
  for (const id of ['tie', 'bowtie', 'stethoscope', 'camera']) PARTS.push({ name: `wear:${id}:${body}`, at: 'torso', main: id, when: (l) => is(l) && Boolean(l[id]), shadow: false });
}
PARTS.push({ name: 'backpack', at: 'torso', main: 'backpack', when: (l) => Boolean(l.backpack) && !l.deliveryBox }, { name: 'bag', at: 'torso', main: 'bag', when: (l) => Boolean(l.bag) });
PARTS.push(
  { name: 'wear:chain', at: 'torso', main: 'chain', when: (l) => Boolean(l.chain), shadow: false },
  { name: 'deliveryBox', at: 'torso', main: 'deliveryBox', when: (l) => Boolean(l.deliveryBox) },
  { name: 'briefcase', at: 'carry', main: 'briefcase', when: (l) => Boolean(l.briefcase) && !l.shopping && !l.phone },
  { name: 'ball', at: 'carry', main: null, when: (l) => Boolean(l.ball) && !l.shopping && !l.phone },
);
for (const id of ['pleated', 'straight', 'long']) PARTS.push({ name: `skirt:${id}`, at: 'pelvis', main: 'pants', when: (l) => l.skirt === id });
for (const id of ['long', 'short', 'puffy']) PARTS.push({ name: `upperArm:${id}`, at: 'shoulder', main: 'arm', alt: 'skin', when: (l) => sleeveOf(l) === id, sides: [-1, 1] });
for (const id of ['long', 'bare', 'puffy']) for (const side of [-1, 1]) PARTS.push({ name: `forearm:${id}:${side}`, at: 'elbow', main: 'sleeve', alt: 'skin', when: (l) => (sleeveOf(l) === 'short' ? 'bare' : sleeveOf(l)) === id, sides: [side] });
for (const id of ['pants', 'shorts', 'bare']) PARTS.push({ name: `thigh:${id}`, at: 'hip', main: 'thigh', alt: 'skin', when: (l) => (legsOf(l) === 'wide' ? 'pants' : legsOf(l)) === id, sides: [-1, 1] });
for (const id of ['pants', 'wide', 'bare']) for (const shoe of ['sneaker', 'leather']) PARTS.push({ name: `shin:${id}:${shoe}`, at: 'knee', main: 'legs', alt: 'shoes', when: (l) => (legsOf(l) === 'shorts' ? 'bare' : legsOf(l)) === id && shoeOf(l) === shoe, sides: [-1, 1] });
PARTS.push(
  { name: 'phone', at: 'elbow', main: null, when: (l) => Boolean(l.phone), sides: [1], shadow: false },
  { name: 'phoneScreen', at: 'elbow', main: 'screen', when: (l) => Boolean(l.phone), sides: [1], shadow: false }, // [手機]
  { name: 'shopping', at: 'carry', main: 'shopping', when: (l) => Boolean(l.shopping) },
  { name: 'umbrellaShaft', at: 'umbrella', main: null, when: (l) => Boolean(l.umbrella) },
  { name: 'umbrellaCanopy', at: 'canopy', main: 'umbrella', when: (l) => Boolean(l.umbrella) },
);
const PLAIN_FACE = { a: [0, 0, 0, 0], b: [0, 0, 0, 0], head: [1, 1, 1] };
const PLAIN_SHAPE = { shoulder: 1, chest: 1, belly: 1, hip: 1, limb: 1 };
const SHOULDER_X = 0.196;
const HIP_X = 0.084;

/**
 * [人物細緻] 路人的材質：每個人的主色（instanceColor）、副色（color2），臉的零件再加上臉型（faceA、faceB）。
 * 顏色怎麼混、臉怎麼變形和 Anatomy 的 bake()、morphFace() 一樣
 */
function crowdMaterial(face = false) {
  const material = addNightFill(new MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
  const base = material.onBeforeCompile;
  material.onBeforeCompile = (shader) => {
    base(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec2 mask;\nattribute vec3 color2;${face ? '\nattribute float region;\nattribute vec4 faceA;\nattribute vec4 faceB;' : ''}`)
      .replace('#include <color_vertex>', 'vColor = vec4( color * mix( mix( vec3( 1.0 ), instanceColor.rgb, mask.x ), color2, mask.y ), 1.0 );');
    if (face) shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n${FACE_GLSL}`);
  };
  material.customProgramCacheKey = () => (face ? 'crowd-face' : 'crowd');
  return material;
}

const _slotMatrix = new Matrix4();
const _color = new Color();
const _scale = new Matrix4();
const HEAD_ORIGIN = new Matrix4().makeTranslation(-NECK[0], -NECK[1], -NECK[2]);
const ZERO = new Matrix4().makeScale(0, 0, 0);

/**
 * 一大群行人的畫面：所有人共用同一組零件，每個零件是一個 InstancedMesh（沒有人用的款式不畫）。
 * 每個人的姿勢用一副「骨架」算好後，把各關節的位置寫進去。
 */
export class PedestrianCrowd {
  constructor(scene, count) {
    this.count = count;
    const props = createProps();
    const plain = addNightFill(new MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
    const body = crowdMaterial();
    const face = crowdMaterial(true);
    // 傘面：從下面也看得到（雙面），一片一片的平面光影
    const canopy = addNightFill(new MeshStandardMaterial({ vertexColors: true, roughness: 0.45, side: DoubleSide, flatShading: true }));
    // [手機] 手機螢幕：不受光影響（自己會亮，晚上看得到）
    const screen = new MeshBasicMaterial({ vertexColors: true });
    const white = new Color('#ffffff');
    this.parts = PARTS.map((def) => {
      const per = def.sides?.length ?? 1;
      const prop = props[def.name];
      const geometry = prop ?? part(def.name, 0).clone();
      const material = def.name === 'umbrellaCanopy' ? canopy : def.name === 'phoneScreen' ? screen : prop ? plain : def.name === 'head' ? face : body;
      const size = count * per;
      const extra = {};
      if (!prop) {
        extra.color2 = new InstancedBufferAttribute(new Float32Array(size * 3).fill(1), 3);
        if (def.name === 'head') {
          extra.faceA = new InstancedBufferAttribute(new Float32Array(size * 4), 4);
          extra.faceB = new InstancedBufferAttribute(new Float32Array(size * 4), 4);
        }
        for (const [name, attribute] of Object.entries(extra)) geometry.setAttribute(name, attribute);
      }
      const mesh = new InstancedMesh(geometry, material, size);
      mesh.name = `Pedestrian_${def.name}`;
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false; // 行人會到處走，用整群的範圍判斷會出錯
      mesh.castShadow = def.shadow !== false;
      mesh.receiveShadow = true;
      for (let i = 0; i < size; i++) {
        mesh.setMatrixAt(i, ZERO);
        mesh.setColorAt(i, white);
      }
      mesh.count = 0;
      mesh.visible = false;
      scene.add(mesh);
      // owner：第幾個位置是誰；of：每個人排在哪裡（-1 = 沒有）；一個人佔連續 per 個位置
      return { ...def, per, mesh, extra: Object.values(extra), ...extra, owner: new Int32Array(count), of: new Int32Array(count).fill(-1), size: 0, sides: def.sides ?? [0] };
    });
    this.looks = new Array(count).fill(null);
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
      shoulder.position.set(side * SHOULDER_X, 0.482, 0.005);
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
      hip.position.set(side * HIP_X, -0.04, 0);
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
    // [人物細緻] 頭：原點在脖子（可以縮放頭的大小、轉頭）
    this.head = new Object3D();
    this.head.position.set(NECK[0], NECK[1] - HEAD_DROP, NECK[2]);
    this.torso.add(this.head);
    const pair = () => [new Matrix4(), new Matrix4()];
    this._at = { torso: new Matrix4(), pelvis: new Matrix4(), head: new Matrix4(), carry: new Matrix4(), umbrella: new Matrix4(), canopy: new Matrix4(), shoulder: pair(), elbow: pair(), hip: pair(), knee: pair() };
  }

  /** 換上這個人的外表 */
  setLook(index, look) {
    this.looks[index] = look;
    const face = look.face ?? PLAIN_FACE;
    for (const p of this.parts) {
      this._release(p, index);
      if (!p.when(look)) continue;
      const slot = this._allocate(p, index);
      for (let k = 0; k < p.per; k++) {
        const i = slot * p.per + k;
        p.mesh.setColorAt(i, _color.set((p.main && look[p.main]) || (p.main === 'thigh' ? look.pants : p.main ? WHITE : p.name === 'umbrellaShaft' ? SHAFT : WHITE)));
        p.mesh.setMatrixAt(i, ZERO);
        if (p.color2) _color.set((p.alt && look[p.alt]) || look[p.main] || WHITE).toArray(p.color2.array, i * 3);
        if (p.faceA) {
          p.faceA.array.set(face.a, i * 4);
          p.faceB.array.set(face.b, i * 4);
        }
      }
    }
    this._colorDirty = true;
    this._dirty = true;
  }

  hide(index) {
    for (const p of this.parts) this._release(p, index);
    this.looks[index] = null; // 再出現時 write 會重新排進去
    this._dirty = true;
  }

  /** [人物細節] 幫這個人在零件 p 裡排一個位置（排在最後面） */
  _allocate(p, index) {
    const slot = p.size++;
    p.owner[slot] = index;
    p.of[index] = slot;
    p.mesh.count = p.size * p.per;
    p.mesh.visible = true;
    return slot;
  }

  /** [人物細節] 這個人不用零件 p 了：最後一個人搬到他的位置，保持前面沒有空位 */
  _release(p, index) {
    const slot = p.of[index];
    if (slot < 0) return;
    const { mesh, per } = p;
    const last = --p.size;
    if (slot !== last) {
      const moved = p.owner[last];
      for (let k = 0; k < per; k++) {
        const from = last * per + k;
        const to = slot * per + k;
        mesh.getMatrixAt(from, _slotMatrix);
        mesh.setMatrixAt(to, _slotMatrix);
        mesh.getColorAt(from, _color);
        mesh.setColorAt(to, _color);
        for (const { array, itemSize } of p.extra) array.copyWithin(to * itemSize, from * itemSize, (from + 1) * itemSize);
      }
      p.owner[slot] = moved;
      p.of[moved] = slot;
    }
    p.of[index] = -1;
    mesh.count = p.size * per;
    mesh.visible = p.size > 0;
    this._dirty = true;
    this._colorDirty = true;
  }

  /** 依照行人的位置與動作擺好骨架，寫進各個零件 */
  write(index, ped) {
    if (this.looks[index] !== ped.look) this.setLook(index, ped.look);
    const { look } = ped;
    const shape = look.shape ?? PLAIN_SHAPE;
    const headSize = look.face?.head ?? PLAIN_FACE.head;
    for (let k = 0; k < 2; k++) {
      const side = k * 2 - 1;
      this.shoulders[k].position.x = side * SHOULDER_X * shape.shoulder;
      this.hips[k].position.x = side * HIP_X * shape.hip;
    }
    this._pose(ped);
    this.root.updateMatrixWorld(true);
    // 每個關節的位置，加上這個人的身材（只縮放零件本身，不影響下面的關節）
    const at = this._at;
    at.torso.copy(this.torso.matrixWorld).multiply(_scale.makeScale(shape.shoulder, 1, shape.chest));
    at.pelvis.copy(this.body.matrixWorld).multiply(_scale.makeScale(shape.hip, 1, shape.belly));
    at.head.copy(this.head.matrixWorld).multiply(_scale.makeScale(headSize[0] * HEAD_SIZE, headSize[1] * HEAD_SIZE, headSize[2] * HEAD_SIZE)).multiply(HEAD_ORIGIN);
    _scale.makeScale(shape.limb, 1, shape.limb);
    for (let k = 0; k < 2; k++) {
      at.shoulder[k].copy(this.shoulders[k].matrixWorld).multiply(_scale);
      at.elbow[k].copy(this.elbows[k].matrixWorld).multiply(_scale);
      at.hip[k].copy(this.hips[k].matrixWorld).multiply(_scale);
      at.knee[k].copy(this.knees[k].matrixWorld).multiply(_scale);
    }
    at.carry.copy(this.carry.matrixWorld);
    const holding = ped.umbrella > 0.03;
    at.umbrella.copy(holding ? this.umbrella.matrixWorld : ZERO);
    at.canopy.copy(holding ? this.canopy.matrixWorld : ZERO);
    for (const p of this.parts) {
      const slot = p.of[index];
      if (slot < 0) continue;
      const m = at[p.at];
      for (let k = 0; k < p.per; k++) p.mesh.setMatrixAt(slot * p.per + k, p.sides[k] ? m[p.sides[k] < 0 ? 0 : 1] : m);
    }
    this._dirty = true;
  }

  /** 這一格畫面改過的資料一起送到顯示卡（沒有人用的零件不用送） */
  commit() {
    if (this._dirty) {
      for (const p of this.parts) if (p.size > 0) p.mesh.instanceMatrix.needsUpdate = true;
      this._dirty = false;
    }
    if (this._colorDirty) {
      for (const p of this.parts) {
        if (p.size === 0) continue;
        p.mesh.instanceColor.needsUpdate = true;
        for (const attribute of p.extra) attribute.needsUpdate = true;
      }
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
    if (look.shopping || look.briefcase || look.ball) {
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
