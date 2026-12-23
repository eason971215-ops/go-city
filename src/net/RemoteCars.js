import { Euler, Group, Matrix4, Mesh, Quaternion, Vector3 } from 'three';
import { SvjModel } from '../vehicles/svj/SvjModel.js';
import { P1Model } from '../vehicles/p1/P1Model.js';
import { CAR_TYPES } from '../vehicles/carTypes.js';
import { buildCopLook } from '../police/copLook.js';
import { createVehicleMaterials, getVehicleModel, getWheelGeometry } from '../vehicles/VehicleModel.js';

/**
 * [多人連線] 別的玩家的車（影子，撞不到）：
 * - buildShadowCar：做一台車的模型（開車中的玩家、停著的車都用這個）。
 * - RemoteCars：朋友停著的車（他買的車、超跑、剛剛開過停在路邊的車），他還沒上車我也看得到。
 */
let materials = null;

const ONE = new Vector3(1, 1, 1);
const _q = new Quaternion();
const _e = new Euler();

/** 超跑（自己一套完整模型）：用一台假的車子資料讓模型擺到位置上 */
function buildCustom(type) {
  const model = type === 'p1' ? new P1Model() : new SvjModel();
  const fake = { position: new Vector3(), bodyMatrix: new Matrix4(), yaw: 0, groundPitch: 0, groundRoll: 0, steer: 0, spec: CAR_TYPES[type] };
  const group = new Group();
  group.add(model.group);
  const place = (x, y, z, yaw) => {
    fake.position.set(x, y, z);
    fake.yaw = yaw;
    fake.bodyMatrix.compose(fake.position, _q.setFromEuler(_e.set(0, yaw, 0)), ONE);
    model.sync(fake);
  };
  // 模型自己用世界座標：group 不能再移動，position 只是讓別的程式知道車在哪裡
  const anchor = { group, model, paint: { dispose() {} }, height: (model.spec?.height ?? 1.2) + 0.6, place, custom: true };
  return anchor;
}

/** cop：這台是警車（加上車頂警示燈和「警察」字樣） */
export function buildShadowCar(type, color, cop = false) {
  if (CAR_TYPES[type]?.custom) return buildCustom(type);
  materials ??= createVehicleMaterials();
  const model = getVehicleModel(CAR_TYPES[type] ? type : 'sports');
  const group = new Group();
  const paint = materials.paint.clone();
  paint.color.set(color || '#c8ccd2');
  for (const [geometry, material] of [[model.paint, paint], [model.trim, materials.trim], [model.glass, materials.glass]]) {
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = true;
    group.add(mesh);
  }
  for (const w of model.wheels) {
    const wheel = new Mesh(getWheelGeometry(w.style), materials.wheel);
    wheel.position.set(w.x, w.y, w.z);
    wheel.scale.set(w.width, w.radius, w.radius);
    if (w.x < -0.01) wheel.rotation.y = Math.PI;
    group.add(wheel);
  }
  const skin = cop ? buildCopLook(model.spec) : null;
  if (skin) group.add(skin.group);
  const place = (x, y, z, yaw) => {
    group.position.set(x, y, z);
    group.rotation.y = yaw;
  };
  return { group, paint, skin, model, height: (model.spec.height ?? 1.5) + 0.6, place };
}

const STALE = 8000; // 這麼久沒消息就收起來

export class RemoteCars {
  constructor(scene) {
    this.scene = scene;
    this.cars = new Map(); // key → { key, type, color, shadow }
    this.seen = 0;
  }

  /** list：[[key, 車款, 顏色, x, y, z, yaw, 是不是警車], …] */
  receive(list) {
    this.seen = performance.now();
    const keep = new Set();
    for (const item of Array.isArray(list) ? list.slice(0, 12) : []) {
      const [key, type, color, x, y, z, yaw, isCop] = item;
      const cop = isCop === 1;
      const k = String(key);
      keep.add(k);
      let car = this.cars.get(k);
      if (car && (car.type !== type || car.color !== color || car.cop !== cop)) {
        this._drop(car);
        car = null;
      }
      if (!car) {
        car = { key: k, type, color, cop, shadow: buildShadowCar(String(type), String(color), cop) };
        this.cars.set(k, car);
        this.scene.add(car.shadow.group);
      }
      car.at = { x: +x || 0, y: +y || 0, z: +z || 0 };
      car.shadow.place(car.at.x, car.at.y, car.at.z, +yaw || 0);
    }
    for (const [k, car] of this.cars) {
      if (!keep.has(k)) {
        this._drop(car);
        this.cars.delete(k);
      }
    }
  }

  /** drivingKey：他現在正在開的那台（不畫停著的，畫開著的影子） */
  update(hidden, drivingKey, mine = []) {
    if (!this.cars.size) return;
    if (performance.now() - this.seen > STALE) {
      this.clear();
      return;
    }
    for (const car of this.cars.values()) {
      const at = car.at;
      const onMine = mine.some((c) => (c.position.x - at.x) ** 2 + (c.position.z - at.z) ** 2 < 2.5 * 2.5);
      car.shadow.group.visible = !hidden && car.key !== drivingKey && !onMine;
    }
  }

  *spots() {
    for (const car of this.cars.values()) if (car.shadow.group.visible) yield car.at;
  }

  _drop(car) {
    this.scene.remove(car.shadow.group);
    car.shadow.paint.dispose();
    car.shadow.skin?.dispose();
  }

  clear() {
    for (const car of this.cars.values()) this._drop(car);
    this.cars.clear();
  }
}
