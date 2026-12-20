import { Color, ConeGeometry, Euler, Group, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, Vector3 } from 'three';
import { MeshBuilder } from '../svj/geometry.js';
import { createWheel } from '../svj/wheels.js';
import {
  EXHAUST,
  FLAPS,
  HINGE,
  MIRROR_HEAD,
  MIRROR_SIZE,
  MIRROR_YAW,
  REAR,
  WING_HOME,
  buildDetails,
  buildDoorCard,
  buildFlap,
  buildFront,
  buildRear,
  buildShell,
  buildWing,
} from './body.js';
import { CENTER_SCREEN, CLUSTER, CLUSTER_N, EYE, REARVIEW, ROOF_FRONT, STEERING, buildInterior } from './interior.js';
import { P1Displays } from './displays.js';
import { buildLights, buildWingLight } from './lights.js';
import { MODE_GLOW_KEYS, createP1Materials } from './materials.js';
import { buildP1WheelGeometry } from './wheels.js';
import { P1_SPEC } from './spec.js';
import { MODE_ORDER } from './Drivetrain.js';

/**
 * V8 油電超跑的 3D 模型：車身、會開的蝴蝶門、主動尾翼、車頭主動襟翼、車輪、車燈、駕駛艙、儀表與中控螢幕。
 *
 *   body      跟著車身走（含點頭、側傾、競賽模式的降低）：矩陣用 car.bodyMatrix
 *   chassis   貼著地面（只有地面的坡度）：四個車輪在這裡
 *   doors     兩扇車門各自繞 A 柱轉（往上往外打開）
 *   wing      尾翼：升高、改變角度（DRS 放平、空氣煞車立起來）
 */

const GLASS_KEYS = new Set(['glass', 'glassSide', 'glassDark']);
const NO_SHADOW = new Set(['lens', 'lining', 'innerDark', 'void', 'mesh', 'drl', 'beam', 'tail', 'brake', 'indicatorL', 'indicatorR', 'reverse', 'plate', 'emblem', 'flame']);
const GLOW_KEYS = new Set(['glowWhite', 'glowAmber', 'glowRed', 'glowStart', 'glowIpas', 'glowDrs', ...MODE_GLOW_KEYS]);
const CABIN_KEYS = new Set(['alcantara', 'leather', 'flute', 'cabinCarbon', 'cabinPlastic', 'cabinMetal', 'cabinDark', 'stitch', 'belt', 'button']);
const DOOR_ANGLE = 1.2; // 車門全開的角度（約 69°）

const MODE_ON = {
  modeE: new Color('#3fe0b0'),
  modeN: new Color('#dfe9ff'),
  modeS: new Color('#ffb547'),
  modeT: new Color('#ff7a2a'),
  modeR: new Color('#ff3b4e'),
};
const MODE_OFF = new Color('#15171b');
const START_OFF = new Color('#2a1206');
const START_ON = new Color('#ff7a1a');
const IPAS_OFF = new Color('#1a1d22');
const IPAS_ON = new Color('#ff3030');
const DRS_ON = new Color('#3fe05a');

const LIGHT_OFF = {
  drl: new Color('#2e3238'),
  beam: new Color('#25282c'),
  tail: new Color('#5c1418'), // 關著的時候也看得到 C 字形的尾燈
  brake: new Color('#4a1013'),
  indicator: new Color('#3d2a0c'),
  reverse: new Color('#2b2d30'),
};
const LIGHT_ON = {
  drl: new Color('#eef6ff'),
  beam: new Color('#fff8ec'),
  tail: new Color('#d01820'),
  brake: new Color('#ff3a36'),
  indicator: new Color('#ffa01c'),
  reverse: new Color('#f4f8ff'),
};

const _basis = new Matrix4();
const _lower = new Matrix4();
const _euler = new Euler(0, 0, 0, 'YXZ');

export class P1Model {
  constructor() {
    this.spec = P1_SPEC;
    this.materials = createP1Materials();
    const m = this.materials;
    this.group = new Group();
    this.group.name = 'P1';
    this.body = new Group();
    this.body.name = 'P1 body';
    this.body.matrixAutoUpdate = false;
    this.chassis = new Group();
    this.chassis.name = 'P1 chassis';
    this.group.add(this.body, this.chassis);
    this.geometries = [];
    this.meshes = [];

    // ---- 車門（兩扇各一個轉軸群組）----
    this.doors = [1, -1].map((side) => {
      const pivot = new Group();
      pivot.name = side > 0 ? 'P1 door R' : 'P1 door L';
      pivot.position.set(HINGE.point[0] * side, HINGE.point[1], HINGE.point[2]);
      const inner = new Group();
      inner.position.set(-HINGE.point[0] * side, -HINGE.point[1], -HINGE.point[2]);
      pivot.add(inner);
      this.body.add(pivot);
      return { side, pivot, inner, axis: new Vector3(HINGE.axis[0] * side, HINGE.axis[1], HINGE.axis[2]), open: 0 };
    });

    // ---- 車身 ----
    const builder = new MeshBuilder();
    const { rings } = buildShell(builder);
    buildFront(builder, rings);
    buildRear(builder, rings);
    buildDetails(builder);
    buildLights(builder);
    buildDoorCard(builder, 'doorR:', 1);
    buildDoorCard(builder, 'doorL:', -1);
    // 排氣管口的火焰（鬆油門放炮時一閃）
    const flame = new ConeGeometry(EXHAUST.r * 0.8, 0.32, 16, 1, true);
    builder.place('flame', flame, [EXHAUST.x, EXHAUST.y, REAR + 0.2], new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2));
    flame.dispose();
    this._addMeshes(builder.build(), this.body);

    // ---- 駕駛艙 ----
    const inside = buildInterior();
    this._addMeshes(inside.main.build(), this.body, true);
    this.steeringTilt = new Group();
    this.steeringTilt.position.fromArray(STEERING.center);
    this.steeringTilt.rotation.x = -STEERING.tilt;
    this.steeringSpin = new Group();
    this.steeringTilt.add(this.steeringSpin);
    this.body.add(this.steeringTilt);
    this._addMeshes(inside.wheelFixed.build(), this.steeringTilt, true);
    this._addMeshes(inside.wheelSpin.build(), this.steeringSpin, true);
    // 數位儀表與中控螢幕
    this.displays = new P1Displays();
    m.cluster = new MeshBasicMaterial({ name: 'P1Cluster', map: this.displays.clusterTexture, toneMapped: false });
    m.screen = new MeshBasicMaterial({ name: 'P1Screen', map: this.displays.screenTexture, toneMapped: false });
    this.clusterMesh = this._screen(new PlaneGeometry(CLUSTER.width, CLUSTER.height), m.cluster, CLUSTER.center, CLUSTER_N);
    this.screenMesh = this._screen(new PlaneGeometry(CENTER_SCREEN.width, CENTER_SCREEN.height), m.screen, CENTER_SCREEN.center, CENTER_SCREEN.normal);
    this.cabin = makeCabin();

    // ---- 主動尾翼 ----
    this.wing = new Group();
    this.wing.name = 'P1 wing';
    this.wing.position.fromArray(WING_HOME);
    this.body.add(this.wing);
    const wingBuilder = new MeshBuilder();
    buildWing(wingBuilder);
    buildWingLight(wingBuilder);
    this._addMeshes(wingBuilder.build(), this.wing);
    // ---- 車頭的主動襟翼（左右各兩片）----
    this.flaps = [];
    for (const def of FLAPS) {
      const flapBuilder = new MeshBuilder();
      buildFlap(flapBuilder, def.span);
      const geometries = flapBuilder.build();
      for (const side of [1, -1]) {
        const pivot = new Group();
        pivot.position.set(def.x * side, def.y, def.z);
        this.body.add(pivot);
        this._addMeshes(geometries, pivot, false, false);
        this.flaps.push(pivot);
      }
      for (const g of geometries.values()) this.geometries.push(g);
    }
    this.aero = { height: 0, angle: 0, flap: 0 };

    // ---- 車輪 ----
    const s = P1_SPEC;
    const front = buildP1WheelGeometry({ radius: s.wheelRadiusFront, width: s.wheelWidthFront, rimRadius: s.rimRadiusFront, discRadius: 0.185, front: true });
    const rear = buildP1WheelGeometry({ radius: s.wheelRadiusRear, width: s.wheelWidthRear, rimRadius: s.rimRadiusRear, discRadius: 0.19, front: false });
    for (const set of [front, rear]) for (const map of [set.spin, set.fixed]) for (const g of map.values()) this.geometries.push(g);
    const leftMaterials = { ...m, sidewall: mirroredMap(m.sidewall), sidewallFront: mirroredMap(m.sidewallFront) };
    this._leftSidewalls = [leftMaterials.sidewall, leftMaterials.sidewallFront];
    this.wheels = [];
    const layout = [
      { geo: front, x: s.trackFront / 2, y: s.wheelRadiusFront, z: s.frontAxle, front: true, left: false },
      { geo: front, x: -s.trackFront / 2, y: s.wheelRadiusFront, z: s.frontAxle, front: true, left: true },
      { geo: rear, x: s.trackRear / 2, y: s.wheelRadiusRear, z: s.rearAxle, front: false, left: false },
      { geo: rear, x: -s.trackRear / 2, y: s.wheelRadiusRear, z: s.rearAxle, front: false, left: true },
    ];
    for (const w of layout) {
      const wheel = createWheel(w.geo, w.left ? leftMaterials : m, w);
      wheel.front = w.front;
      wheel.left = w.left;
      wheel.camber = (w.front ? 0.015 : 0.022) * (w.left ? -1 : 1);
      wheel.carrier.rotation.z = wheel.camber;
      this.chassis.add(wheel.carrier);
      this.meshes.push(...wheel.meshes);
      this.wheels.push(wheel);
    }

    // 外觀狀態
    this.spinFront = 0;
    this.spinRear = 0;
    this.pitch = 0;
    this.pitchVel = 0;
    this.roll = 0;
    this.rollVel = 0;
    this.nod = 0;
    this.lower = 0; // 競賽模式車身降低（公尺）
    this.lights = { drl: 0, low: 0, high: 0, tail: 0, brake: 0, reverse: 0, left: 0, right: 0 };
    this.mirrorHead = MIRROR_HEAD;
    this.setDoors(0);
  }

  /** 加進場景：doorR:／doorL: 開頭的放進車門群組 */
  _addMeshes(geometries, parent, interior = false, track = true) {
    const m = this.materials;
    for (const [fullKey, geometry] of geometries) {
      let key = fullKey;
      let target = parent;
      if (fullKey.startsWith('doorR:') || fullKey.startsWith('doorL:')) {
        target = this.doors[fullKey.startsWith('doorR:') ? 0 : 1].inner;
        key = fullKey.slice(6);
      }
      if (track) this.geometries.push(geometry);
      const list = GLASS_KEYS.has(key) ? [m.glassOut, m.glassIn] : [m[key]];
      const inside = interior || CABIN_KEYS.has(key);
      for (const material of list) {
        if (!material) {
          console.warn('P1: 沒有這個材質', key);
          continue;
        }
        const mesh = new Mesh(geometry, material);
        mesh.name = `p1-${fullKey}`;
        mesh.castShadow = !inside && !GLASS_KEYS.has(key) && !NO_SHADOW.has(key);
        mesh.receiveShadow = inside ? !GLOW_KEYS.has(key) && key !== 'void' : !NO_SHADOW.has(key) || key === 'lining' || key === 'innerDark';
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        target.add(mesh);
        this.meshes.push(mesh);
      }
    }
  }

  /** 螢幕平面：中心 center、朝向 normal（往上的方向盡量保持朝上） */
  _screen(geometry, material, center, normal) {
    this.geometries.push(geometry);
    const mesh = new Mesh(geometry, material);
    const n = new Vector3(...normal).normalize();
    const right = new Vector3(0, 1, 0).cross(n).normalize();
    const up = new Vector3().crossVectors(n, right);
    mesh.quaternion.setFromRotationMatrix(_basis.makeBasis(right, up, n));
    mesh.position.fromArray(center).addScaledVector(n, 0.001);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    this.body.add(mesh);
    this.meshes.push(mesh);
    return mesh;
  }

  /** 每格畫面：車身、車輪的位置與角度（car：Vehicle） */
  sync(car) {
    // 競賽模式：整個車身（含駕駛艙、鏡頭）降低，車輪留在地上
    if (this.lower > 1e-4) car.bodyMatrix.multiply(_lower.makeTranslation(0, -this.lower, 0));
    this.body.matrix.copy(car.bodyMatrix);
    this.body.matrixWorldNeedsUpdate = true;
    this.chassis.position.copy(car.position);
    _euler.set(car.groundPitch, car.yaw, car.groundRoll, 'YXZ');
    this.chassis.quaternion.setFromEuler(_euler);
    const delta = car.steer;
    const L = P1_SPEC.wheelbase;
    const T = P1_SPEC.trackFront;
    let left = delta;
    let right = delta;
    if (Math.abs(delta) > 1e-4) {
      const t = Math.tan(Math.abs(delta));
      const inner = Math.atan((L * t) / (L - 0.5 * T * t));
      const outer = Math.atan((L * t) / (L + 0.5 * T * t));
      const sign = Math.sign(delta);
      left = sign * (delta > 0 ? inner : outer);
      right = sign * (delta > 0 ? outer : inner);
    }
    for (const w of this.wheels) {
      if (w.front) w.carrier.rotation.set(0, w.left ? left : right, w.camber, 'YXZ');
      w.spinner.rotation.x = w.front ? this.spinFront : this.spinRear;
    }
    this.steeringSpin.rotation.z = (car.steer / (car.spec?.maxSteer ?? P1_SPEC.maxSteer)) * STEERING.turns;
  }

  /** 車門：0 關 → 1 全開（right、left 可以分開） */
  setDoors(right, left = right) {
    for (const door of this.doors) {
      const open = Math.max(0, Math.min(1, door.side > 0 ? right : left));
      door.open = open;
      const e = open * open * (3 - 2 * open);
      door.pivot.quaternion.setFromAxisAngle(door.axis, e * DOOR_ANGLE * door.side);
    }
  }

  /** 主動空力：尾翼升高 height（公尺）、角度 angle（弧度，後緣往上為正），車頭襟翼角度 flap */
  setAero(height, angle, flap) {
    this.aero.height = height;
    this.aero.angle = angle;
    this.aero.flap = flap;
    this.wing.position.set(WING_HOME[0], WING_HOME[1] + height, WING_HOME[2] + height * 0.12);
    this.wing.rotation.x = -angle;
    for (const pivot of this.flaps) pivot.rotation.x = flap;
  }

  /** 排氣管火焰（0～1） */
  setFlame(value) {
    const mat = this.materials.flame;
    mat.opacity = Math.max(0, Math.min(1, value)) * 0.85;
    mat.visible = mat.opacity > 0.01;
  }

  /** 車內按鍵的燈：啟動鈕（0～1）、選到的駕駛模式、IPAS、DRS；dim：整體亮度（沒電時 0） */
  setCabinLights(start, modeId, ipas, drs, dim = 1) {
    const m = this.materials;
    m.glowStart.color.copy(START_OFF).lerp(START_ON, Math.max(0, Math.min(1, start)));
    MODE_GLOW_KEYS.forEach((key, k) => {
      m[key].color.copy(MODE_OFF);
      if (MODE_ORDER[k] === modeId) m[key].color.lerp(MODE_ON[key], dim);
      else if (dim > 0.05) m[key].color.lerp(MODE_ON[key], 0.12 * dim);
    });
    m.glowIpas.color.copy(IPAS_OFF).lerp(IPAS_ON, Math.max(0, Math.min(1, ipas)) * dim);
    m.glowDrs.color.copy(IPAS_OFF).lerp(DRS_ON, Math.max(0, Math.min(1, drs)) * dim);
    for (const key of ['glowWhite', 'glowAmber', 'glowRed']) m[key].visible = dim > 0.05;
  }

  /** 懸吊與車輪轉動：彈簧＋阻尼，加速時車尾下沉、煞車時點頭、換檔時頭往前點一下 */
  updateVisuals(car, dt) {
    const vf = car.forwardSpeed;
    const lateral = vf * car.yawRate;
    const stiff = this.lower > 0.02 ? 0.6 : 1; // 競賽模式懸吊比較硬：晃動比較小
    const targetPitch = Math.max(-0.02, Math.min(0.014, (car.longAccel * 0.0015 + this.nod) * stiff));
    const targetRoll = Math.max(-0.03, Math.min(0.03, -lateral * 0.0019 * stiff));
    const step = Math.min(dt, 0.05);
    const wp = 10;
    const wr = 8;
    this.pitchVel += (wp * wp * (targetPitch - this.pitch) - 2 * 0.45 * wp * this.pitchVel) * step;
    this.pitch += this.pitchVel * step;
    this.rollVel += (wr * wr * (targetRoll - this.roll) - 2 * 0.5 * wr * this.rollVel) * step;
    this.roll += this.rollVel * step;
    this.nod *= Math.exp(-step * 9);
    car.bodyPitch = this.pitch;
    car.bodyRoll = this.roll;
    const slip = car.drivetrain ? car.drivetrain.wheelSlip : 0;
    this.spinFront = (this.spinFront - (vf * step) / P1_SPEC.wheelRadiusFront) % (Math.PI * 2);
    this.spinRear = (this.spinRear - ((vf + slip * 2.5) * step) / P1_SPEC.wheelRadiusRear) % (Math.PI * 2);
    car.wheelSpin = this.spinRear;
  }

  kick(amount) {
    this.nod += amount;
  }

  /** 車燈亮度（0～1）：drl 日行燈、low 近光、high 遠光、tail 尾燈、brake 煞車、reverse 倒車、left/right 方向燈 */
  setLights(state) {
    const m = this.materials;
    const L = this.lights;
    Object.assign(L, state);
    mix(m.drl.color, LIGHT_OFF.drl, LIGHT_ON.drl, Math.max(L.drl, L.low * 0.7));
    mix(m.beam.color, LIGHT_OFF.beam, LIGHT_ON.beam, Math.max(L.low, L.high));
    mix(m.tail.color, LIGHT_OFF.tail, LIGHT_ON.tail, Math.max(L.tail * 0.62, L.brake));
    mix(m.brake.color, LIGHT_OFF.brake, LIGHT_ON.brake, L.brake);
    mix(m.indicatorL.color, LIGHT_OFF.indicator, LIGHT_ON.indicator, L.left);
    mix(m.indicatorR.color, LIGHT_OFF.indicator, LIGHT_ON.indicator, L.right);
    mix(m.reverse.color, LIGHT_OFF.reverse, LIGHT_ON.reverse, L.reverse);
  }

  setVisible(visible) {
    this.group.visible = visible;
  }

  dispose() {
    this.group.removeFromParent();
    this.displays.dispose();
    for (const g of this.geometries) g.dispose();
    this.geometries.length = 0;
    for (const material of this._leftSidewalls) {
      material.map.dispose();
      material.dispose();
    }
    this.materials.dispose();
    this.meshes.length = 0;
  }
}

/** 給第一人稱駕駛艙（Cockpit）與鏡頭（VehicleRig）用的資訊 */
function makeCabin() {
  const [hx, hy, hz] = MIRROR_HEAD;
  const sy = Math.sin(MIRROR_YAW);
  const cy = Math.cos(MIRROR_YAW);
  const glass = (side) => ({
    x: side * (hx + 0.0035 * sy),
    y: hy,
    z: hz + 0.0035 * cy,
    w: MIRROR_SIZE[0] * 0.96,
    h: MIRROR_SIZE[1] * 0.9,
    yaw: side * MIRROR_YAW,
    side,
    shape: 'ellipse',
  });
  return {
    kind: 'p1',
    eye: EYE.slice(),
    viewPitch: -0.12,
    steering: { center: STEERING.center, radius: STEERING.radius, tilt: STEERING.tilt, turns: STEERING.turns, hands: [Math.PI * 0.92, Math.PI * 0.08] },
    rearViewMirror: REARVIEW.center,
    rearViewNormal: REARVIEW.normal,
    rearViewSize: [REARVIEW.width, REARVIEW.height],
    rearCamera: [0, 1.34, 2.46],
    sideMirrors: [glass(1), glass(-1)],
    gauge: { center: CLUSTER.center, width: CLUSTER.width, height: CLUSTER.height },
    roofFrontZ: ROOF_FRONT,
    rearSeatZ: null,
  };
}

function mix(target, off, on, t) {
  const k = Math.max(0, Math.min(1, t));
  target.copy(off).lerp(on, k);
}

/** 左右相反的貼圖（左邊輪胎的胎壁文字） */
function mirroredMap(material) {
  const copy = material.clone();
  const map = material.map.clone();
  map.repeat.x = -1;
  map.needsUpdate = true;
  copy.map = map;
  return copy;
}

