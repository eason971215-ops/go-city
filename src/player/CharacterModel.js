import { BoxGeometry, CapsuleGeometry, CylinderGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, SphereGeometry } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, damp, dampAngle, lerp } from '../utils/math.js';
import { paintedPart as part } from '../utils/paint.js';
import { addNightFill } from '../utils/nightFill.js';

const HIP_HEIGHT = 0.92; // 骨盆離地高度（公尺）
const SIT_HIP_HEIGHT = 0.58; // 坐在椅子上時骨盆的高度
const STEP_MARKS = [Math.PI / 2, Math.PI * 1.5]; // 步伐循環中兩隻腳各踩地一次的位置

/** 角色配色：GO CITY 的探險者，橘色外套、深藍褲子、白色球鞋 */
const COLORS = {
  skin: '#e2b48d',
  hair: '#2a201b',
  eyes: '#1b1b1d',
  jacket: '#e8613c',
  collar: '#f2efe8',
  pants: '#2c3646',
  shoes: '#f3f3f0',
  soles: '#3b3b3d',
  backpack: '#2e4b5a',
};

/**
 * 頭髮（美髮店可以換）：C.hairStyle 'short' 短髮（原本的）、'buzz' 平頭、'long' 長髮、'bun' 丸子頭；顏色 C.hair。
 * 角色面向 -Z，後腦勺在 +Z。
 */
function hairParts(C) {
  const style = C.hairStyle ?? 'short';
  if (style === 'buzz') {
    // 貼著頭皮的短髮：前面的髮際線在眉毛上面，後面剃到脖子
    return [part(new SphereGeometry(0.119, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.5).rotateX(0.38), C.hair, 0, 0.758, 0.008)];
  }
  const cap = part(new SphereGeometry(0.124, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.56), C.hair, 0, 0.765, 0.01);
  if (style === 'long') {
    return [
      cap,
      part(new BoxGeometry(0.22, 0.26, 0.075), C.hair, 0, 0.665, 0.08), // 披在背後
      part(new BoxGeometry(0.035, 0.17, 0.11), C.hair, -0.108, 0.705, 0.035), // 蓋住耳朵
      part(new BoxGeometry(0.035, 0.17, 0.11), C.hair, 0.108, 0.705, 0.035),
    ];
  }
  if (style === 'bun') return [cap, part(new SphereGeometry(0.058, 12, 10), C.hair, 0, 0.885, 0.045)];
  return [cap];
}

function createGeometries(C) {
  const pelvis = part(new BoxGeometry(0.34, 0.2, 0.22), C.pants, 0, -0.05, 0);

  const handGeometry = new SphereGeometry(0.052, 10, 8);
  handGeometry.scale(0.85, 1.1, 1);

  const parts = [
    part(new BoxGeometry(0.34, 0.27, 0.21), C.jacket, 0, 0.13, 0), // 腹部
    part(new BoxGeometry(0.42, 0.31, 0.25), C.jacket, 0, 0.37, 0), // 胸口
    part(new CylinderGeometry(0.075, 0.085, 0.08, 12), C.collar, 0, 0.55, 0), // 衣領
    part(new CylinderGeometry(0.05, 0.056, 0.12, 10), C.skin, 0, 0.61, 0), // 脖子
    part(new SphereGeometry(0.115, 18, 14), C.skin, 0, 0.75, 0), // 頭
    ...hairParts(C), // 頭髮
    part(new BoxGeometry(0.026, 0.032, 0.02), C.eyes, -0.043, 0.765, -0.106), // 眼睛
    part(new BoxGeometry(0.026, 0.032, 0.02), C.eyes, 0.043, 0.765, -0.106),
  ];
  if (C.backpack) parts.push(part(new BoxGeometry(0.3, 0.34, 0.12), C.backpack, 0, 0.3, 0.185)); // 背包（店員沒有）
  const torso = mergeGeometries(parts);

  return {
    pelvis,
    torso,
    upperArm: part(new CapsuleGeometry(0.06, 0.18, 4, 10), C.jacket, 0, -0.15, 0),
    forearm: mergeGeometries([
      part(new CapsuleGeometry(0.052, 0.17, 4, 10), C.jacket, 0, -0.125, 0),
      part(handGeometry, C.skin, 0, -0.29, 0),
    ]),
    thigh: part(new CapsuleGeometry(0.078, 0.27, 4, 10), C.pants, 0, -0.21, 0),
    shin: mergeGeometries([
      part(new CapsuleGeometry(0.065, 0.27, 4, 10), C.pants, 0, -0.19, 0),
      part(new BoxGeometry(0.12, 0.06, 0.27), C.shoes, 0, -0.41, -0.045),
      part(new BoxGeometry(0.125, 0.025, 0.275), C.soles, 0, -0.4475, -0.045),
    ]),
  };
}

/**
 * 第三人稱看到的玩家角色：用簡單幾何體組成的人形，加上程式產生的走路、奔跑、跳躍動作。
 *
 * 結構（括號內是關節）：
 *   root（腳底，面向 -Z）→ body（骨盆）→ torso（上半身，可前傾）→ 左右 shoulder → elbow
 *                                     → 左右 hip → knee
 *
 * 之後要換成美術做的角色模型與動畫，只要保留 update(dt, player) 與 setFacing(yaw) 即可。
 *
 * colors（選用）：換掉部分顏色，例如 { jacket, pants, skin, hair, collar, backpack }；backpack: null 就不背背包；
 *   hairStyle：'short'（原本的）、'buzz' 平頭、'long' 長髮、'bun' 丸子頭。
 * 室內的店員、客人用 setPose('stand' | 'sit') 和 idle(dt)（只有呼吸起伏，不會走動）。
 * setColors(colors)：換衣服（家裡的衣櫃），顏色的寫法和 colors 一樣。
 */
export class CharacterModel {
  constructor({ colors = null } = {}) {
    const geometry = createGeometries(colors ? { ...COLORS, ...colors } : COLORS);
    this._geometries = Object.values(geometry);
    const material = addNightFill(new MeshStandardMaterial({ vertexColors: true, roughness: 0.72 }));
    this._material = material;
    this._parts = []; // { mesh, key }：換衣服時把幾何體換掉
    const mesh = (key) => {
      const m = new Mesh(geometry[key], material);
      m.castShadow = true;
      m.receiveShadow = true;
      this._parts.push({ mesh: m, key });
      return m;
    };

    this.root = new Group();
    this.root.name = 'PlayerCharacter';
    this.body = new Group();
    this.body.position.y = HIP_HEIGHT;
    this.root.add(this.body);
    this.body.add(mesh('pelvis'));

    this.torso = new Group();
    this.torso.add(mesh('torso'));
    this.body.add(this.torso);

    // 角色面向 -Z，所以右手在 +X、左手在 -X
    const makeArm = (side) => {
      const shoulder = new Group();
      shoulder.position.set(side * 0.235, 0.49, 0);
      shoulder.add(mesh('upperArm'));
      const elbow = new Group();
      elbow.position.y = -0.29;
      elbow.add(mesh('forearm'));
      shoulder.add(elbow);
      this.torso.add(shoulder);
      return { shoulder, elbow };
    };
    const makeLeg = (side) => {
      const hip = new Group();
      hip.position.set(side * 0.1, -0.04, 0);
      hip.add(mesh('thigh'));
      const knee = new Group();
      knee.position.y = -0.42;
      knee.add(mesh('shin'));
      hip.add(knee);
      this.body.add(hip);
      return { hip, knee };
    };
    this.leftArm = makeArm(-1);
    this.rightArm = makeArm(1);
    this.leftLeg = makeLeg(-1);
    this.rightLeg = makeLeg(1);

    this._facing = 0;
    this._phase = 0;
    this.steps = 0; // 走了幾步（每踩一步加一，腳步聲用）
    this._time = 0;
    this._move = 0; // 0 站著 → 1 走路
    this._run = 0; // 0 走路 → 1 奔跑
    this._air = 0; // 0 地上 → 1 空中
    this._sitting = false;
    // [手機] 拿出手機（Game 每格依照 phone.isOpen 設定 holdingPhone）：右手舉到胸前，手上的手機出現
    this.holdingPhone = false;
    this._phoneHold = 0;
    this._phoneMesh = null; // 第一次拿出手機才建立（店員、客人用不到）
  }

  /** 室內的人物：'stand' 站著、'sit' 坐在椅子上 */
  setPose(pose) {
    this._sitting = pose === 'sit';
    this._move = 0;
    this._run = 0;
    this._air = 0;
    if (this._sitting) this._poseSitting();
    else this._pose();
  }

  /** 不會走動的人物（店員、客人）：只有呼吸起伏 */
  idle(dt) {
    this._time += dt;
    if (this._sitting) this._poseSitting();
    else this._pose();
  }

  /** 釋放幾何體與材質（離開室內時） */
  dispose() {
    for (const geometry of this._geometries) geometry.dispose();
    this._material.dispose();
  }

  /** 換衣服：colors 和 constructor 的一樣（null = 原本的衣服）。顏色畫在幾何體上，所以重新產生幾何體，材質不變 */
  setColors(colors = null) {
    const geometry = createGeometries(colors ? { ...COLORS, ...colors } : COLORS);
    for (const { mesh, key } of this._parts) mesh.geometry = geometry[key];
    for (const old of this._geometries) old.dispose();
    this._geometries = Object.values(geometry);
  }

  get visible() {
    return this.root.visible;
  }

  set visible(value) {
    this.root.visible = value;
  }

  /** 直接設定角色面向（例如下車時面向車頭方向） */
  setFacing(yaw) {
    this._facing = yaw;
    this.root.rotation.y = yaw;
  }

  update(dt, player) {
    const vx = player.velocity.x;
    const vz = player.velocity.z;
    const speed = Math.hypot(vx, vz);
    this.root.position.copy(player.position);

    // 角色轉向按鍵指定的方向（被牆擋住時也一樣）；放開按鍵後跟著滑行方向，停下來時保持原本的面向
    const wish = player.moveDirection;
    if (player.hasMoveInput && (player.onGround || speed > 0.4)) {
      this._facing = dampAngle(this._facing, Math.atan2(-wish.x, -wish.z), 12, dt);
    } else if (speed > 0.4) {
      this._facing = dampAngle(this._facing, Math.atan2(-vx, -vz), 12, dt);
    }
    this.root.rotation.y = this._facing;

    this._time += dt;
    this._move = damp(this._move, clamp(speed / 2, 0, 1), 10, dt);
    this._run = damp(this._run, clamp((speed - 4.8) / 4, 0, 1), 6, dt);
    this._air = damp(this._air, player.onGround ? 0 : 1, player.onGround ? 14 : 8, dt);
    this._phoneHold = damp(this._phoneHold, this.holdingPhone ? 1 : 0, 10, dt); // [手機]
    if (this.holdingPhone && !this._phoneMesh) {
      this._phoneMesh = createPhoneMesh();
      this.rightArm.elbow.add(this._phoneMesh);
    }
    if (this._phoneMesh) this._phoneMesh.visible = this._phoneHold > 0.5;

    // 速度越快，步伐頻率越高
    const cyclesPerSecond = 0.9 + 0.11 * speed;
    const before = this._phase;
    this._phase = (this._phase + dt * cyclesPerSecond * Math.PI * 2) % (Math.PI * 2);
    // 腳踩到地面的瞬間（腿擺到最前面）：給腳步聲用
    if (this._move > 0.35 && player.onGround) {
      for (const mark of STEP_MARKS) {
        const crossed = this._phase >= before ? before < mark && mark <= this._phase : mark > before || mark <= this._phase;
        if (crossed) this.steps++;
      }
    }
    this._pose();
  }

  _pose() {
    const move = this._move;
    const run = this._run;
    const air = this._air;
    const idle = 1 - move;
    const s = Math.sin(this._phase);
    const c = Math.cos(this._phase);
    const breath = Math.sin(this._time * 1.8);

    // 腿：左右交替前後擺動；往前擺的那隻腳會彎膝蓋
    const legSwing = move * (0.55 + 0.25 * run);
    const kneeLift = 0.7 + 0.7 * run;
    let hipL = s * legSwing;
    let hipR = -s * legSwing;
    let kneeL = -move * (0.08 + kneeLift * Math.pow(Math.max(0, c), 1.5));
    let kneeR = -move * (0.08 + kneeLift * Math.pow(Math.max(0, -c), 1.5));

    // 手：和同一側的腳反方向擺動；跑步時手肘彎得比較多
    const armSwing = move * (0.4 + 0.4 * run);
    let shoulderL = -s * armSwing;
    let shoulderR = s * armSwing;
    const elbowBase = 0.15 + move * (0.2 + 1.0 * run);
    let elbowL = elbowBase + Math.max(0, shoulderL) * 0.5;
    let elbowR = elbowBase + Math.max(0, shoulderR) * 0.5;
    let spread = 0.07 + 0.05 * run + idle * breath * 0.015;

    // 空中：一腳往前縮、手往外張開保持平衡
    hipL = lerp(hipL, 0.55, air);
    kneeL = lerp(kneeL, -1.0, air);
    hipR = lerp(hipR, -0.15, air);
    kneeR = lerp(kneeR, -0.35, air);
    shoulderL = lerp(shoulderL, -0.35, air);
    shoulderR = lerp(shoulderR, 0.25, air);
    elbowL = lerp(elbowL, 0.6, air);
    elbowR = lerp(elbowR, 0.6, air);
    spread = lerp(spread, 0.55, air);
    // [手機] 看手機：右手拿在胸前（和路人看手機的姿勢一樣）
    const hold = this._phoneHold * (1 - air);
    let spreadR = spread;
    if (hold > 0) {
      shoulderR = lerp(shoulderR, 0.38, hold);
      elbowR = lerp(elbowR, 2.05, hold);
      spreadR = lerp(spread, 0.22, hold);
    }

    this.leftLeg.hip.rotation.x = hipL;
    this.rightLeg.hip.rotation.x = hipR;
    this.leftLeg.knee.rotation.x = kneeL;
    this.rightLeg.knee.rotation.x = kneeR;
    this.leftArm.shoulder.rotation.set(shoulderL, 0, -spread);
    this.rightArm.shoulder.rotation.set(shoulderR, 0, spreadR); // [手機] spreadR：拿手機時手往內收
    this.leftArm.elbow.rotation.x = elbowL;
    this.rightArm.elbow.rotation.x = elbowR;

    // 身體：每一步上下起伏，跑步時往前傾，上半身隨手臂輕微扭轉；站著時有呼吸起伏
    const bob = move * (0.02 + 0.045 * run) * s * s * (1 - air);
    this.body.position.y = HIP_HEIGHT - bob + idle * breath * 0.004;
    this.torso.rotation.set(-(0.05 * move + 0.2 * run) + idle * breath * 0.012 - air * 0.08, s * 0.1 * move, 0);
  }

  /** 坐姿：大腿往前平放、小腿垂下、手放在腿上 */
  _poseSitting() {
    const breath = Math.sin(this._time * 1.8);
    for (const leg of [this.leftLeg, this.rightLeg]) {
      leg.hip.rotation.x = 1.45;
      leg.knee.rotation.x = -1.38;
    }
    this.leftArm.shoulder.rotation.set(0.38, 0, -0.12);
    this.rightArm.shoulder.rotation.set(0.38, 0, 0.12);
    this.leftArm.elbow.rotation.x = 0.85;
    this.rightArm.elbow.rotation.x = 0.85;
    this.body.position.y = SIT_HIP_HEIGHT + breath * 0.003;
    this.torso.rotation.set(0.04 + breath * 0.01, 0, 0);
  }
}

/** [手機] 玩家手上的 GO Phone：大螢幕、細邊框、背面三顆鏡頭（和路人的手機同一款，見 PedestrianModel.js） */
function createPhoneMesh() {
  const group = new Group();
  group.name = 'PlayerPhone';
  const body = new MeshStandardMaterial({ color: '#2a2c31', metalness: 0.6, roughness: 0.35 });
  const add = (geometry, material, x, y, z) => {
    const m = new Mesh(geometry, material);
    m.position.set(x, y, z);
    group.add(m);
    return m;
  };
  add(new BoxGeometry(0.076, 0.162, 0.008), body, 0, -0.3, -0.052);
  add(new BoxGeometry(0.071, 0.156, 0.0015), new MeshBasicMaterial({ color: '#8fd3ff' }), 0, -0.3, -0.0565);
  add(new BoxGeometry(0.036, 0.036, 0.003), new MeshStandardMaterial({ color: '#3c3f46', roughness: 0.4 }), -0.015, -0.36, -0.0465);
  const lens = new MeshStandardMaterial({ color: '#0d0e11', roughness: 0.15, metalness: 0.3 });
  for (const [x, y] of [[-0.024, -0.351], [-0.024, -0.369], [-0.006, -0.36]]) {
    add(new CylinderGeometry(0.0068, 0.0068, 0.004, 10).rotateX(Math.PI / 2), lens, x, y, -0.0445);
  }
  return group;
}
