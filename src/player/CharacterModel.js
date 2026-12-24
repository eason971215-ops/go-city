import { AdditiveBlending, BoxGeometry, CanvasTexture, ConeGeometry, CylinderGeometry, DoubleSide, Euler, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Quaternion, Sprite, SpriteMaterial } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, damp, dampAngle, lerp } from '../utils/math.js';
import { addNightFill } from '../utils/nightFill.js';
import { HAIR_IDS, HEAD_DROP, HEAD_SIZE, NECK, bake, part } from './Anatomy.js'; // [人物細緻]

const HIP_HEIGHT = 0.92; // 骨盆離地高度（公尺）
const SIT_HIP_HEIGHT = 0.58; // 坐在椅子上時骨盆的高度
const SHOULDER_X = 0.196; // 肩膀、髖部的關節離身體中間多遠
const HIP_X = 0.084;
const UMBRELLA_TILT = new Quaternion().setFromEuler(new Euler(0.3, 0, -0.25)); // 傘柄往後、往內各斜一點，傘面在頭頂上
const _q = new Quaternion();
const _q2 = new Quaternion();
const STEP_MARKS = [Math.PI / 2, Math.PI * 1.5]; // 步伐循環中兩隻腳各踩地一次的位置

/** 角色配色：GO CITY 的探險者，橘色外套、深藍褲子、白色球鞋 */
const COLORS = {
  skin: '#e2b48d',
  hair: '#2a201b',
  jacket: '#e8613c',
  collar: '#f2efe8',
  pants: '#2c3646',
  shoes: '#f3f3f0',
  soles: '#e4e1da',
  backpack: '#2e4b5a',
};

/** 主角的臉（NPC 的臉由 People.js 抽，不會用到這一張） */
const PLAYER_FACE = { a: [0.02, 0.001, 0, 0.02], b: [0.04, 0, 0, 0.04], head: [1, 1, 1] };

/** 這個人的每個零件（同樣的關節合併成一個幾何體）。C：顏色和款式，見 CharacterModel 的說明 */
function createGeometries(C) {
  const body = C.woman ? 'woman' : 'man';
  const shape = C.shape ?? { shoulder: 1, chest: 1, belly: 1, hip: 1, limb: 1 };
  const top = C.top ?? 'zip';
  const short = C.sleeves === 'short';
  const bottom = C.bottom ?? 'pants';
  const arm = top === 'suit' ? C.jacket : (C.arms ?? C.jacket); // arms：袖子的顏色和身體不一樣（棒球外套）
  const face = C.face ?? PLAYER_FACE;
  const head = { face, scale: face.head.map((v) => v * HEAD_SIZE), pivot: NECK };
  const limb = [shape.limb, 1, shape.limb];

  const headParts = [bake(part('head'), C.skin, C.hair, head), bake(part(`hair:${HAIR_IDS.includes(C.hairStyle) ? C.hairStyle : 'short'}`), C.hair, C.hair, head)];
  if (C.beard) headParts.push(bake(part(`beard:${C.beard}`), C.hair, C.hair, head));
  if (C.glasses) headParts.push(bake(part('glasses'), C.glasses, C.glasses, head));

  const wear = C.wear ?? {}; // [我的東西] 耳機、手錶、飾品
  for (const name of ['headphones', 'earrings']) if (wear[name]) headParts.push(bake(part(`wear:${name}`), wear[name], wear[name], head));
  const torsoParts = [bake(part(`top:${top}:${body}`), C.jacket, C.collar, { scale: [shape.shoulder, 1, shape.chest] })];
  if (C.backpack) torsoParts.push(bake(part('backpack'), C.backpack, C.backpack, { scale: [shape.shoulder, 1, shape.chest] })); // 背包（店員沒有）

  if (wear.necklace) torsoParts.push(bake(part('wear:necklace'), wear.necklace));

  const pelvisParts = [bake(part(`pelvis:${body}`), C.pants, C.pants, { scale: [shape.hip, 1, shape.belly] })];
  if (C.skirt) pelvisParts.push(bake(part(`skirt:${C.skirt}`), C.pants, C.pants, { scale: [shape.hip, 1, shape.belly] }));

  const thigh = bottom === 'skirt' ? 'bare' : bottom === 'shorts' ? 'shorts' : 'pants';
  const shin = bottom === 'skirt' || bottom === 'shorts' ? 'bare' : bottom === 'wide' ? 'wide' : 'pants';
  const sleeve = short ? 'bare' : 'long';
  const withWear = (geometry, name) => (wear[name] ? mergeGeometries([geometry, bake(part(`wear:${name}`), wear[name], wear[name], { scale: limb })]) : geometry);
  return {
    pelvis: mergeGeometries(pelvisParts),
    torso: mergeGeometries(torsoParts),
    head: mergeGeometries(headParts),
    lids: bake(part('lids'), C.skin, C.skin, head),
    upperArm: bake(part(`upperArm:${short ? 'short' : 'long'}`), arm, C.skin, { scale: limb }),
    forearmL: withWear(bake(part(`forearm:${sleeve}:-1`), arm, C.skin, { scale: limb }), 'watch'),
    forearmR: withWear(bake(part(`forearm:${sleeve}:1`), arm, C.skin, { scale: limb }), 'ring'),
    thigh: bake(part(`thigh:${thigh}`), thigh === 'bare' ? C.skin : C.pants, C.skin, { scale: limb }),
    shin: bake(part(`shin:${shin}:${C.shoe ?? 'sneaker'}`, 1, C.soles), shin === 'bare' ? C.skin : C.pants, C.shoes, { scale: limb }),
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
 * colors（選用）：換掉部分顏色，例如 { jacket, pants, skin, hair, collar, backpack }；backpack: null 就不背背包。
 *   款式（零件都在 Anatomy.js）：top 上衣（'zip' 拉鍊外套、'tee'、'shirt'、'suit'…）、sleeves 'long'｜'short'、
 *   bottom 'pants'｜'wide'｜'shorts'｜'skirt'、skirt、shoe、hairStyle（HAIR_IDS）、beard、glasses；
 *   woman、face、shape、height：NPC 每個人不一樣（People.js 的 completeLook 抽的）
 * 室內的店員、客人用 setPose('stand' | 'sit') 和 idle(dt)（只有呼吸起伏，不會走動）。
 * setColors(colors)：換衣服（家裡的衣櫃），顏色的寫法和 colors 一樣。
 */
export class CharacterModel {
  constructor({ colors = null } = {}) {
    const geometry = createGeometries(colors ? { ...COLORS, ...colors } : COLORS);
    this._geometries = Object.values(geometry);
    const material = addNightFill(new MeshStandardMaterial({ vertexColors: true, roughness: 0.72, side: DoubleSide }));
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
    // [人物細緻] 頭可以轉（原點在脖子）；眼皮平常不畫，眨眼時才出現
    this.head = new Group();
    this.head.position.set(NECK[0], NECK[1] - HEAD_DROP, NECK[2]);
    this.headInner = new Group();
    this.headInner.position.set(...NECK).negate();
    this.headInner.add(mesh('head'));
    this._lids = mesh('lids');
    this._lids.castShadow = false;
    this._lids.visible = false;
    this.headInner.add(this._lids);
    this.head.add(this.headInner);
    this.torso.add(this.head);
    this._blink = 1.5;
    this._glance = 0; // 頭轉向哪裡
    this._glanceTo = 0;
    this._glanceTimer = 2;

    // 角色面向 -Z，所以右手在 +X、左手在 -X
    const makeArm = (side) => {
      const shoulder = new Group();
      shoulder.position.set(side * SHOULDER_X, 0.482, 0.005);
      shoulder.add(mesh('upperArm'));
      const elbow = new Group();
      elbow.position.y = -0.29;
      elbow.add(mesh(side < 0 ? 'forearmL' : 'forearmR'));
      shoulder.add(elbow);
      this.torso.add(shoulder);
      return { shoulder, elbow };
    };
    const makeLeg = (side) => {
      const hip = new Group();
      hip.position.set(side * HIP_X, -0.04, 0);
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

    this._applyShape(colors);
    this._facing = 0;
    this._phase = 0;
    this.steps = 0; // 走了幾步（每踩一步加一，腳步聲用）
    this._time = 0;
    this._move = 0; // 0 站著 → 1 走路
    this._run = 0; // 0 走路 → 1 奔跑
    this._air = 0; // 0 地上 → 1 空中
    this._sitting = false;
    this._swim = 0; // [游泳] 0 站著 → 1 在水裡游
    this._crawl = 0; // [游泳] 0 原地踩水 → 1 往前游自由式
    this._stroke = 0; // [游泳] 划水循環
    // [手機] 拿出手機（Game 每格依照 phone.isOpen 設定 holdingPhone）：右手舉到胸前，手上的手機出現
    this.holdingPhone = false;
    this._phoneHold = 0;
    this._phoneMesh = null; // 第一次拿出手機才建立（店員、客人用不到）
    this.holdingTorch = false; // [相機] 手電筒：手機拿在手上往前照，背面的閃光燈亮著
    this._torchHold = 0;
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

  /** NPC 的身高、肩膀和髖部的寬度 */
  _applyShape(colors) {
    this._umbrellaColor = colors?.wear?.umbrella ?? null; // [我的東西] 撐著的雨傘
    if (this._umbrella) this._umbrella.visible = false;
    const { shape = null, height = 1, width = 1 } = colors ?? {};
    this.leftArm.shoulder.position.x = -SHOULDER_X * (shape?.shoulder ?? 1);
    this.rightArm.shoulder.position.x = SHOULDER_X * (shape?.shoulder ?? 1);
    this.leftLeg.hip.position.x = -HIP_X * (shape?.hip ?? 1);
    this.rightLeg.hip.position.x = HIP_X * (shape?.hip ?? 1);
    this.body.scale.set(1, 1, 1);
    this.root.scale.set(width, height, width);
  }

  /** [人物細緻] 眨眼、偶爾轉頭看一下旁邊。moving：走路時看前面 */
  _live(dt, moving) {
    this._blink -= dt;
    if (this._blink < 0) this._blink = 1.8 + Math.random() * 3.6;
    this._lids.visible = this._blink < 0.12;
    this._glanceTimer -= dt;
    if (this._glanceTimer < 0) {
      this._glanceTimer = 1.6 + Math.random() * 4;
      this._glanceTo = Math.random() < 0.45 ? (Math.random() - 0.5) * 1.1 : 0;
    }
    this._glance = damp(this._glance, moving ? 0 : this._glanceTo, 4, dt);
    this.head.rotation.set(0, this._glance, 0);
  }

  /** 不會走動的人物（店員、客人）：呼吸起伏、眨眼、偶爾轉頭 */
  idle(dt) {
    this._time += dt;
    this._live(dt, false);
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
    this._applyShape(colors);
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
    this._live(dt, speed > 0.4);
    this._move = damp(this._move, clamp(speed / 2, 0, 1), 10, dt);
    this._run = damp(this._run, clamp((speed - 4.8) / 4, 0, 1), 6, dt);
    this._air = damp(this._air, player.onGround ? 0 : 1, player.onGround ? 14 : 8, dt);
    this._phoneHold = damp(this._phoneHold, this.holdingPhone ? 1 : 0, 10, dt); // [手機]
    this._torchHold = damp(this._torchHold, this.holdingTorch && !this.holdingPhone ? 1 : 0, 10, dt); // [相機] 手電筒
    if ((this.holdingPhone || this.holdingTorch) && !this._phoneMesh) {
      this._phoneMesh = createPhoneMesh();
      this.rightArm.elbow.add(this._phoneMesh);
    }
    if (this._phoneMesh) {
      this._phoneMesh.visible = Math.max(this._phoneHold, this._torchHold) > 0.5;
      this._phoneMesh.userData.led.visible = this.holdingTorch; // 閃光燈的亮點
      // 手電筒：手機繞著手掌轉成直立、背面（閃光燈）朝前
      const tilt = this._torchHold * TORCH_TILT;
      const m = this._phoneMesh;
      if (m.rotation.x !== tilt) {
        m.rotation.x = tilt;
        const c = Math.cos(tilt);
        const sn = Math.sin(tilt);
        // 繞著 (0, HAND_Y, HAND_Z) 轉：位置要補回來，手機才會留在手上
        m.position.set(0, HAND_Y - (HAND_Y * c - HAND_Z * sn), HAND_Z - (HAND_Y * sn + HAND_Z * c));
      }
    }
    // [我的東西] 撐傘：左手舉在胸前，傘柄保持直立
    this._umbrellaHold = damp(this._umbrellaHold ?? 0, this._umbrellaColor ? 1 : 0, 9, dt);
    if (this._umbrellaColor && !this._umbrella) {
      this._umbrella = createUmbrella();
      this.leftArm.elbow.add(this._umbrella);
    }
    if (this._umbrella) {
      if (this._umbrellaColor) this._umbrella.userData.canopy.material.color.set(this._umbrellaColor);
      this._umbrella.visible = this._umbrellaHold > 0.4;
    }

    // 速度越快，步伐頻率越高
    const cyclesPerSecond = 0.9 + 0.11 * speed;
    const before = this._phase;
    this._phase = (this._phase + dt * cyclesPerSecond * Math.PI * 2) % (Math.PI * 2);
    // 腳踩到地面的瞬間（腿擺到最前面）：給腳步聲用
    // [游泳] 趴在水面划水；每划一下也算一步（聲音用）
    const swim = player.swim?.active;
    this._swim = damp(this._swim, swim ? 1 : 0, swim ? 7 : 9, dt);
    if (this._swim < 0.002) this._swim = 0;
    this._crawl = damp(this._crawl, swim && speed > 0.6 ? 1 : 0, 4, dt);
    const strokeBefore = this._stroke;
    this._stroke = (this._stroke + dt * (2.6 + speed * 0.75)) % (Math.PI * 2);
    if (swim && speed > 0.6 && (this._stroke < strokeBefore || (strokeBefore < Math.PI && this._stroke >= Math.PI))) this.steps++;
    if (!swim && this._move > 0.35 && player.onGround) {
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

    // [相機] 手電筒：右手往前伸，手機背面朝前照路
    const torch = this._torchHold * (1 - air) * (1 - hold);
    if (torch > 0) {
      shoulderR = lerp(shoulderR, 1.15, torch);
      elbowR = lerp(elbowR, 0.55, torch);
      spreadR = lerp(spreadR, 0.12, torch);
    }

    const umbrella = (this._umbrellaHold ?? 0) * (1 - air) * (1 - this._swim);
    let spreadL = spread;
    if (umbrella > 0.01) {
      shoulderL = lerp(shoulderL, 0.25, umbrella);
      elbowL = lerp(elbowL, 2.2, umbrella);
      spreadL = lerp(spread, -0.12, umbrella);
    }
    this.leftLeg.hip.rotation.x = hipL;
    this.rightLeg.hip.rotation.x = hipR;
    this.leftLeg.knee.rotation.x = kneeL;
    this.rightLeg.knee.rotation.x = kneeR;
    this.leftArm.shoulder.rotation.set(shoulderL, 0, -spreadL);
    this.rightArm.shoulder.rotation.set(shoulderR, 0, spreadR); // [手機] spreadR：拿手機時手往內收
    this.leftArm.elbow.rotation.x = elbowL;
    this.rightArm.elbow.rotation.x = elbowR;
    if (this._umbrella?.visible) {
      _q.setFromEuler(this.leftArm.shoulder.rotation).multiply(_q2.setFromEuler(this.leftArm.elbow.rotation));
      this._umbrella.quaternion.copy(_q.invert()).multiply(UMBRELLA_TILT);
    }

    // 身體：每一步上下起伏，跑步時往前傾，上半身隨手臂輕微扭轉；站著時有呼吸起伏
    const bob = move * (0.02 + 0.045 * run) * s * s * (1 - air);
    this.body.position.y = HIP_HEIGHT - bob + idle * breath * 0.004;
    this.torso.rotation.set(-(0.05 * move + 0.2 * run) + idle * breath * 0.012 - air * 0.08, s * 0.1 * move, 0);
    if (this._swim > 0) this._poseSwim();
    else if (this.body.rotation.x !== 0) this.body.rotation.x = 0;
  }

  /** [游泳] 停著：直立踩水、雙手在水面劃開；往前：趴平游自由式，雙手輪流划、雙腳打水、身體左右轉 */
  _poseSwim() {
    const w = this._swim;
    const crawl = this._crawl;
    const t = this._time;
    const mix = (rotation, axis, tread, stroke) => {
      rotation[axis] = lerp(rotation[axis], lerp(tread, stroke, crawl), w);
    };
    const arm = (part, side, phase) => {
      // 自由式：手從頭前面（π）往下划到大腿（0），再從水面上（負的）甩回前面
      const angle = Math.PI - phase;
      const lifted = Math.max(0, -Math.sin(angle)); // 手在水面上往前甩的那一半
      const scull = Math.sin(t * 3.1);
      const target = lerp(0.95 + 0.12 * scull, angle, crawl);
      part.shoulder.rotation.x = lerp(part.shoulder.rotation.x, target, w);
      mix(part.shoulder.rotation, 'z', side * (0.75 + 0.3 * scull), side * (0.1 + 0.4 * lifted));
      mix(part.elbow.rotation, 'x', 0.75, 0.15 + 0.95 * lifted + 0.35 * Math.max(0, Math.sin(angle)));
    };
    arm(this.leftArm, -1, this._stroke);
    arm(this.rightArm, 1, (this._stroke + Math.PI) % (Math.PI * 2));
    const kick = Math.sin(this._stroke * 3);
    const pedal = Math.sin(t * 3.4);
    mix(this.leftLeg.hip.rotation, 'x', 0.5 + 0.4 * pedal, kick * 0.24);
    mix(this.rightLeg.hip.rotation, 'x', 0.5 - 0.4 * pedal, -kick * 0.24);
    mix(this.leftLeg.knee.rotation, 'x', -0.85 - 0.35 * pedal, -0.16 - 0.16 * kick);
    mix(this.rightLeg.knee.rotation, 'x', -0.85 + 0.35 * pedal, -0.16 + 0.16 * kick);
    const roll = Math.sin(this._stroke) * 0.32;
    this.body.rotation.x = -1.42 * crawl * w;
    this.body.position.y = lerp(this.body.position.y, lerp(HIP_HEIGHT, 1.24, crawl), w);
    mix(this.torso.rotation, 'x', 0.05, 0.1);
    mix(this.torso.rotation, 'y', 0, roll);
    this.head.rotation.x = 0.75 * crawl * w; // 抬頭看前面
    this.head.rotation.y -= roll * crawl * w * 0.7;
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

/** [我的東西] 手上的雨傘：傘柄從手掌往上，傘面在頭頂上 */
function createUmbrella() {
  const group = new Group();
  group.name = 'PlayerUmbrella';
  group.position.y = -0.3;
  const dark = new MeshStandardMaterial({ color: '#2e2e30', roughness: 0.5 });
  const shaft = new Mesh(new CylinderGeometry(0.009, 0.009, 0.94, 8), dark);
  shaft.position.y = 0.38;
  const grip = new Mesh(new CylinderGeometry(0.017, 0.017, 0.12, 10), dark);
  grip.position.y = -0.06;
  const canopy = new Mesh(new ConeGeometry(0.62, 0.24, 8, 1, true), new MeshStandardMaterial({ color: '#24407a', roughness: 0.45, side: DoubleSide, flatShading: true }));
  canopy.position.y = 0.74;
  canopy.castShadow = true;
  group.add(shaft, grip, canopy);
  group.userData.canopy = canopy;
  return group;
}

/** [手機] 玩家手上的 GO Phone：大螢幕、細邊框、背面三顆鏡頭（和路人的手機同一款，見 PedestrianModel.js） */
const TORCH_TILT = Math.PI / 2; // [相機] 手電筒時手機轉幾度
const HAND_Y = -0.3;
const HAND_Z = -0.05;
let glow = null;
/** 圓形光暈的貼圖（中間白、往外透明） */
function glowTexture() {
  if (glow) return glow;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,245,215,0.7)');
  g.addColorStop(1, 'rgba(255,240,200,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  glow = new CanvasTexture(canvas);
  return glow;
}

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
  // [相機] 閃光燈：手電筒打開時亮（白色小點＋光暈，遠遠也看得到）
  const led = new Group();
  led.position.set(-0.006, -0.342, -0.0425);
  const dot = new Mesh(new CylinderGeometry(0.005, 0.005, 0.003, 10).rotateX(Math.PI / 2), new MeshBasicMaterial({ color: '#ffffff', toneMapped: false }));
  led.add(dot);
  const halo = new Sprite(new SpriteMaterial({ map: glowTexture(), color: '#fff4d6', blending: AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }));
  halo.scale.set(0.16, 0.16, 0.16);
  led.add(halo);
  led.visible = false;
  group.add(led);
  group.userData.led = led;
  return group;
}
