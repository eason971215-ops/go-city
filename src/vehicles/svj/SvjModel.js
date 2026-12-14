import { Color, Euler, Group, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Vector3 } from 'three';
import { MeshBuilder } from './geometry.js';
import { buildDetails, buildFront, buildRear, buildShell, MIRROR_HEAD, MIRROR_SIZE, MIRROR_YAW } from './body.js';
import { buildInterior, CENTER_SCREEN, CLUSTER, CLUSTER_N, EYE, REARVIEW, ROOF_FRONT, STACK_N, STEERING } from './interior.js';
import { SvjDisplays } from './displays.js';
import { buildLights } from './lights.js';
import { createSvjMaterials } from './materials.js';
import { buildWheelGeometry, createWheel } from './wheels.js';
import { SVJ_SPEC } from './spec.js';

/**
 * 整台超跑的 3D 模型（車身、車輪、車燈；駕駛艙由 interior 模組加進 body 群組）。
 *
 *   body      跟著車身走（含點頭、側傾）：矩陣直接用 car.bodyMatrix，和第一人稱鏡頭一致
 *   chassis   貼著地面（只有地面的坡度）：四個車輪在這裡，車身晃動時車輪還是踩在地上
 */

const GLASS_KEYS = new Set(['glass', 'glassSide', 'glassDark']);
const NO_SHADOW = new Set(['lens', 'lining', 'innerDark', 'void', 'mesh', 'drl', 'beam', 'tail', 'brake', 'indicatorL', 'indicatorR', 'reverse', 'plate', 'emblem']);
const GLOW_KEYS = new Set(['glowGreen', 'glowRed', 'glowWhite', 'glowAmber', 'glowStart', 'modeA', 'modeB', 'modeC']);
const MODE_KEYS = { strada: 'modeA', sport: 'modeB', corsa: 'modeC' };
const MODE_ON = { modeA: new Color('#8fe3a8'), modeB: new Color('#ffb547'), modeC: new Color('#ff5468') };
const MODE_OFF = { modeA: new Color('#1a221d'), modeB: new Color('#241c10'), modeC: new Color('#26131a') };
const START_OFF = new Color('#3a0505');
const START_ON = new Color('#ff2a22');
const _basis = new Matrix4();
const _euler = new Euler(0, 0, 0, 'YXZ');

// 車燈顏色：關、開
const LIGHT_OFF = {
  drl: new Color('#2e3238'),
  beam: new Color('#25282c'),
  tail: new Color('#3a0a0c'),
  brake: new Color('#3a0a0c'),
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

export class SvjModel {
  constructor() {
    this.spec = SVJ_SPEC;
    this.materials = createSvjMaterials();
    const m = this.materials;
    this.group = new Group();
    this.group.name = 'SVJ';
    this.body = new Group();
    this.body.name = 'SVJ body';
    this.body.matrixAutoUpdate = false;
    this.chassis = new Group();
    this.chassis.name = 'SVJ chassis';
    this.group.add(this.body, this.chassis);
    this.geometries = [];
    this.meshes = [];

    // ---- 車身 ----
    const builder = new MeshBuilder();
    const { rings } = buildShell(builder);
    buildFront(builder, rings);
    buildRear(builder, rings);
    buildDetails(builder);
    buildLights(builder);
    this._addMeshes(builder.build(), this.body);

    // ---- 駕駛艙（從車外隔著玻璃也看得到）----
    const inside = buildInterior();
    this._addMeshes(inside.main.build(), this.body, true);
    // 方向盤：tilt 是方向盤平面（往後仰），spin 跟著轉向轉
    this.steeringTilt = new Group();
    this.steeringTilt.position.fromArray(STEERING.center);
    this.steeringTilt.rotation.x = -STEERING.tilt;
    this.steeringSpin = new Group();
    this.steeringTilt.add(this.steeringSpin);
    this.body.add(this.steeringTilt);
    this._addMeshes(inside.wheelFixed.build(), this.steeringTilt, true);
    this._addMeshes(inside.wheelSpin.build(), this.steeringSpin, true);
    // 引擎啟動鈕的紅色翻蓋
    const f = inside.coverFrame;
    this.coverPivot = new Group();
    this.coverPivot.matrixAutoUpdate = false;
    this.coverPivot.matrix.makeBasis(new Vector3(...f.right), new Vector3(...f.up), new Vector3(...f.normal)).setPosition(...f.origin);
    this.coverHinge = new Group();
    this.coverPivot.add(this.coverHinge);
    this.body.add(this.coverPivot);
    this._addMeshes(inside.cover.build(), this.coverHinge, true);
    // 數位儀表與中控螢幕
    this.displays = new SvjDisplays();
    m.cluster = new MeshBasicMaterial({ name: 'SvjCluster', map: this.displays.clusterTexture, toneMapped: false });
    m.screen = new MeshBasicMaterial({ name: 'SvjScreen', map: this.displays.screenTexture, toneMapped: false });
    this.clusterMesh = this._screen(new PlaneGeometry(CLUSTER.width, CLUSTER.height), m.cluster, CLUSTER.center, CLUSTER_N);
    this.screenMesh = this._screen(new PlaneGeometry(CENTER_SCREEN.width, CENTER_SCREEN.height), m.screen, CENTER_SCREEN.center, STACK_N);
    this.cabin = makeCabin();

    // ---- 車輪 ----
    const s = SVJ_SPEC;
    const front = buildWheelGeometry({ radius: s.wheelRadiusFront, width: s.wheelWidthFront, rimRadius: s.rimRadiusFront, discRadius: 0.2, front: true });
    const rear = buildWheelGeometry({ radius: s.wheelRadiusRear, width: s.wheelWidthRear, rimRadius: s.rimRadiusRear, discRadius: 0.19, front: false });
    for (const set of [front, rear]) for (const map of [set.spin, set.fixed]) for (const g of map.values()) this.geometries.push(g);
    // 左邊的輪胎是鏡射的：胎壁文字要再反過來才不會變成鏡像字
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
      wheel.camber = (w.front ? 0.018 : 0.026) * (w.left ? -1 : 1);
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
    this.nod = 0; // 換檔時的點頭（衝量）
    this.lights = { drl: 0, low: 0, high: 0, tail: 0, brake: 0, reverse: 0, left: 0, right: 0 };
    this.mirrorHead = MIRROR_HEAD;
  }

  /** interior：車內的零件只接收陰影、不投射（陽光從車窗照進來時，車內不用再算一次陰影） */
  _addMeshes(geometries, parent, interior = false) {
    const m = this.materials;
    for (const [key, geometry] of geometries) {
      this.geometries.push(geometry);
      const list = GLASS_KEYS.has(key) ? [m.glassOut, m.glassIn] : [m[key]];
      for (const material of list) {
        if (!material) {
          console.warn('SVJ: 沒有這個材質', key);
          continue;
        }
        const mesh = new Mesh(geometry, material);
        mesh.name = `svj-${key}`;
        mesh.castShadow = !interior && !GLASS_KEYS.has(key) && !NO_SHADOW.has(key);
        mesh.receiveShadow = interior ? !GLOW_KEYS.has(key) && key !== 'void' : !NO_SHADOW.has(key) || key === 'lining' || key === 'innerDark';
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        parent.add(mesh);
        this.meshes.push(mesh);
      }
    }
  }

  /** 螢幕平面：中心 center、朝向 normal（往上的方向盡量保持朝上） */
  _screen(geometry, material, center, normal) {
    this.geometries.push(geometry);
    const mesh = new Mesh(geometry, material);
    const n = new Vector3(...normal);
    const right = new Vector3(0, 1, 0).cross(n).normalize();
    const up = new Vector3().crossVectors(n, right);
    mesh.quaternion.setFromRotationMatrix(_basis.makeBasis(right, up, n));
    mesh.position.fromArray(center);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    this.body.add(mesh);
    this.meshes.push(mesh);
    return mesh;
  }

  /**
   * 每格畫面：車身、車輪的位置與角度。car 是 Vehicle（用 bodyMatrix、position、yaw、地面坡度、steer）
   */
  sync(car) {
    this.body.matrix.copy(car.bodyMatrix);
    this.body.matrixWorldNeedsUpdate = true;
    this.chassis.position.copy(car.position);
    _euler.set(car.groundPitch, car.yaw, car.groundRoll, 'YXZ');
    this.chassis.quaternion.setFromEuler(_euler);
    // 前輪轉向（阿克曼：內側輪轉得比較多）
    const delta = car.steer;
    const L = SVJ_SPEC.wheelbase;
    const T = SVJ_SPEC.trackFront;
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
    // 方向盤（和 Cockpit 裡雙手的轉法一樣，所以手會握在方向盤上）
    this.steeringSpin.rotation.z = (car.steer / (car.spec?.maxSteer ?? SVJ_SPEC.maxSteer)) * STEERING.turns;
  }

  /** 啟動鈕翻蓋：0 蓋著 → 1 完全打開 */
  setCover(open) {
    this.coverHinge.rotation.x = -Math.max(0, Math.min(1, open)) * 1.9;
  }

  /** 啟動鈕的紅燈（0～1）與駕駛模式按鈕的燈（選到的那顆亮，dim：整體亮度） */
  setCabinLights(start, modeId, dim = 1) {
    const m = this.materials;
    m.glowStart.color.copy(START_OFF).lerp(START_ON, Math.max(0, Math.min(1, start)));
    for (const key of ['modeA', 'modeB', 'modeC']) {
      m[key].color.copy(MODE_OFF[key]);
      if (MODE_KEYS[modeId] === key) m[key].color.lerp(MODE_ON[key], dim);
    }
    for (const key of ['glowGreen', 'glowWhite', 'glowAmber']) m[key].visible = dim > 0.05;
  }

  /**
   * 懸吊與車輪轉動（取代 Vehicle.updateVisuals）：彈簧＋阻尼，加速時車尾下沉、煞車時點頭、換檔時頭往前點一下
   */
  updateVisuals(car, dt) {
    const vf = car.forwardSpeed;
    const lateral = vf * car.yawRate;
    const targetPitch = Math.max(-0.021, Math.min(0.015, car.longAccel * 0.0016 + this.nod));
    const targetRoll = Math.max(-0.032, Math.min(0.032, -lateral * 0.0021));
    const step = Math.min(dt, 0.05);
    // 臨界阻尼的一半左右：會稍微晃一下再停住
    const wp = 10;
    const wr = 8;
    this.pitchVel += (wp * wp * (targetPitch - this.pitch) - 2 * 0.42 * wp * this.pitchVel) * step;
    this.pitch += this.pitchVel * step;
    this.rollVel += (wr * wr * (targetRoll - this.roll) - 2 * 0.5 * wr * this.rollVel) * step;
    this.roll += this.rollVel * step;
    this.nod *= Math.exp(-step * 9);
    car.bodyPitch = this.pitch;
    car.bodyRoll = this.roll;
    // 車輪：後輪驅動，起步打滑時後輪轉得比較快
    const slip = car.drivetrain ? car.drivetrain.wheelSlip : 0;
    this.spinFront = (this.spinFront - (vf * step) / SVJ_SPEC.wheelRadiusFront) % (Math.PI * 2);
    this.spinRear = (this.spinRear - ((vf + slip) * step) / SVJ_SPEC.wheelRadiusRear) % (Math.PI * 2);
    car.wheelSpin = this.spinRear;
  }

  /** 換檔的點頭：升檔斷油那一下車身往前點 */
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
    w: MIRROR_SIZE[0] * 0.97,
    h: MIRROR_SIZE[1] * 0.97,
    yaw: side * MIRROR_YAW,
    side,
    shape: 'ellipse',
  });
  return {
    kind: 'svj',
    eye: EYE,
    viewPitch: -0.11, // 駕駛座視角往下看一點：方向盤上半圈、雙手和儀表都看得到（方向盤中心在眼睛下方約 37°）
    steering: { center: STEERING.center, radius: STEERING.radius, tilt: STEERING.tilt, turns: STEERING.turns, hands: [Math.PI * 0.9, Math.PI * 0.1] },
    rearViewMirror: REARVIEW.center,
    rearViewNormal: REARVIEW.normal,
    rearViewSize: [REARVIEW.width, REARVIEW.height],
    rearCamera: [0, 1.3, 2.62],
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

export const _v = new Vector3();
