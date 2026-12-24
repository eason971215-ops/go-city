import { BatchedMesh, Color, Euler, Group, Matrix4, Quaternion, Vector3 } from 'three';
import { Vehicle } from './Vehicle.js';
import { CAR_TYPES, RIDER_HELMETS, RIDER_SHIRTS, pickPaint } from './carTypes.js';
import { createVehicleMaterials, getVehicleModel, getWheelGeometry } from './VehicleModel.js';
import { SvjModel } from './svj/SvjModel.js';
import { SvjDrivetrain } from './svj/Drivetrain.js';
import { P1Model } from './p1/P1Model.js'; // [P1 超跑]
import { P1Drivetrain } from './p1/Drivetrain.js'; // [P1 超跑]
import { distanceToObb, obbVsAabb, obbVsObb } from '../physics/obb.js';
import { clamp } from '../utils/math.js';
import { createRandom, pickWeighted } from '../utils/random.js';

const SUBSTEP = 1 / 120; // 車速很快，物理切得比角色更細，才不會穿過路燈桿
const CLIMBABLE = 0.5; // 低於車底這個高度的東西（例如人行道邊緣）可以直接開上去
const ENTER_MAX_SPEED = 3; // 車速低於這個值才能上車（等紅燈的車也搶得到）

/** 玩家騎機車時，騎士的衣服（和走路的角色一樣是橘色外套）與安全帽顏色 */
export const PLAYER_RIDER = { shirt: '#e8613c', helmet: '#f4f4f2' };

const ONE = new Vector3(1, 1, 1);
const _position = new Vector3();
const _quaternion = new Quaternion();
const _euler = new Euler(0, 0, 0, 'YXZ');
const _matrix = new Matrix4();
const _chassis = new Matrix4();
const _local = new Matrix4();
const _steer = new Matrix4();
const _rotation = new Matrix4();
const _axis = new Vector3();
const _wheelPosition = new Vector3();
const _wheelScale = new Vector3();
const _color = new Color();
const _boxes = [];
const _hit = { nx: 0, nz: 0, depth: 0, px: 0, pz: 0 };

/**
 * 一種材質的批次繪製（three.js 的 BatchedMesh）：所有車款的幾何體放在同一個物件裡，
 * 每台車只是其中的一個「實例」（位置、顏色各自不同），整座城市的車幾次就畫完了。
 */
class Batch {
  constructor(name, material, { shadows = true, cast = shadows, sort = true } = {}) {
    this.name = name;
    this.material = material;
    this.shadows = shadows;
    this.cast = cast;
    this.sort = sort;
    this.geometries = new Map(); // 名稱 → 幾何體
    this.ids = new Map(); // 名稱 → BatchedMesh 裡的幾何體編號
    this.instances = 0;
    this.mesh = null;
  }

  /** 第一輪：登記需要的幾何體，並預留實例數量 */
  need(key, geometry) {
    if (!this.geometries.has(key)) this.geometries.set(key, geometry);
    this.instances++;
  }

  /** 第二輪：依照登記的數量建立 BatchedMesh */
  create(root) {
    let vertices = 0;
    let indices = 0;
    for (const geometry of this.geometries.values()) {
      vertices += geometry.attributes.position.count;
      indices += geometry.index.count;
    }
    const mesh = new BatchedMesh(Math.max(1, this.instances), Math.max(3, vertices), Math.max(3, indices), this.material);
    mesh.name = this.name;
    for (const [key, geometry] of this.geometries) this.ids.set(key, mesh.addGeometry(geometry));
    // 車子會移動、分散在整座城市：整體不做視錐裁切，改成每台車各自裁切（BatchedMesh 預設就會）
    mesh.frustumCulled = false;
    mesh.castShadow = this.cast;
    mesh.receiveShadow = this.shadows;
    mesh.sortObjects = this.sort;
    root.add(mesh);
    this.mesh = mesh;
  }

  add(key) {
    return this.mesh.addInstance(this.ids.get(key));
  }
}

/**
 * 管理城市裡所有的車：建立 3D 模型（五個批次：烤漆、飾件、玻璃、車燈、車輪）、
 * 執行物理、處理車與建築／車與車的碰撞，並提供上下車需要的查詢。
 */
export class VehicleSystem {
  constructor({ scene, collision, groundHeightAt, bounds, config }) {
    this.collision = collision;
    this.groundHeightAt = groundHeightAt;
    this.bounds = bounds;
    this.config = config;
    this.cars = [];
    this.root = new Group();
    this.root.name = 'Vehicles';
    scene.add(this.root);

    this.batches = null;
    this.night = 0; // 0 白天～1 晚上：晚上有人開的車會開頭燈與尾燈
    this.hiddenRider = null; // 玩家第一人稱騎機車時，不畫自己那台車的騎士
    this.heightAt = (x, z, maxTop) => collision.topAt(x, z, maxTop, groundHeightAt(x, z, maxTop)); // maxTop：[北台灣隧道] 車子在隧道裡面
    this._rand = createRandom(8317);
  }

  /**
   * 建立車輛。plan 的每一項：{ type, color, x, z, yaw, pool }
   * pool 'parked' 是路邊停車；'traffic' 是路上車流（位置由 TrafficSystem 決定）
   */
  build(plan) {
    const materials = createVehicleMaterials();
    this.materials = materials;
    const B = {
      paint: new Batch('VehiclePaint', materials.paint),
      trim: new Batch('VehicleTrim', materials.trim),
      glass: new Batch('VehicleGlass', materials.glass, { cast: false }), // 陽光可以穿過車窗照進車裡
      lights: new Batch('VehicleLights', materials.lights, { shadows: false, sort: false }),
      wheels: new Batch('VehicleWheels', materials.wheel),
    };
    this.batches = B;

    // 1) 建立每台車，登記需要的幾何體與實例數量
    let riders = 0;
    plan.forEach((entry, index) => {
      const spec = CAR_TYPES[entry.type];
      const car = new Vehicle({ id: index, type: entry.type, spec, color: entry.color, config: this.config });
      if (spec.custom) {
        // 玩家專屬的超跑：自己一套完整的 3D 模型（含車內）、引擎與變速箱，不放進下面的批次繪製
        const p1 = spec.custom === 'p1'; // [P1 超跑] V8 油電超跑：自己的模型與油電傳動
        car.custom = p1 ? new P1Model() : new SvjModel();
        car.model = car.custom;
        car.drivetrain = p1 ? new P1Drivetrain(spec.drivetrain) : new SvjDrivetrain(spec.drivetrain);
        this.root.add(car.custom.group);
      } else car.model = getVehicleModel(entry.type);
      const model = car.model;
      car.pool = entry.pool ?? 'parked';
      car.place(entry.x, this.startHeight(entry.x, entry.z), entry.z, entry.yaw);
      car.followGround(this.heightAt, 0, true);
      car.setHome();
      car.sleeping = true;
      car.bodyRoll = car.restRoll;
      this.cars.push(car);
      if (car.custom) return;

      const t = entry.type;
      B.paint.need(t, model.paint);
      B.trim.need(t, model.trim);
      B.glass.need(t, model.glass);
      B.lights.need(t, model.lights);
      for (const wheel of model.wheels) B.wheels.need(wheel.style, getWheelGeometry(wheel.style));
      if (model.steer) {
        const k = `${t}:steer`;
        B.paint.need(k, model.steer.paint);
        B.trim.need(k, model.steer.trim);
        B.glass.need(k, model.steer.glass);
        B.lights.need(k, model.steer.lights);
      }
      if (model.rider) {
        const v = (car.riderVariant = riders++ % model.rider.length); // [人物細緻] 騎士有好幾種人
        B.trim.need(`rider:fixed:${v}`, model.rider[v].fixed);
        B.trim.need(`rider:shirt:${v}`, model.rider[v].shirt);
        B.paint.need(`rider:helmet:${v}`, model.rider[v].helmet);
      }
    });
    for (const batch of Object.values(B)) batch.create(this.root);

    // 2) 每台車放進各個批次
    for (const car of this.cars) {
      if (car.custom) {
        car.inst = null;
        this._writeMatrices(car);
        continue;
      }
      const t = car.type;
      const { model } = car;
      const inst = {
        paint: B.paint.add(t),
        trim: B.trim.add(t),
        glass: B.glass.add(t),
        lights: B.lights.add(t),
        wheels: model.wheels.map((wheel) => B.wheels.add(wheel.style)),
        steer: null,
        rider: null,
      };
      if (model.steer) {
        const k = `${t}:steer`;
        inst.steer = { paint: B.paint.add(k), trim: B.trim.add(k), glass: B.glass.add(k), lights: B.lights.add(k) };
      }
      if (model.rider) {
        const v = car.riderVariant;
        inst.rider = { fixed: B.trim.add(`rider:fixed:${v}`), shirt: B.trim.add(`rider:shirt:${v}`), helmet: B.paint.add(`rider:helmet:${v}`) };
      }
      car.inst = inst;
      car.riderShown = Boolean(inst.rider); // 有騎士的先當作看得到，下面第一次更新時再依狀況隱藏
      car.tailLight = -1; // 強制寫入一次燈光顏色
      this.setColor(car, car.color);
      if (inst.rider) this.setRiderColors(car, pickWeighted(this._rand, RIDER_SHIRTS), pickWeighted(this._rand, RIDER_HELMETS));
      this._updateLights(car);
      this._updateRider(car);
      this._writeMatrices(car);
    }
  }

  /** 還不知道高度的車先放在多高（接著 followGround 會貼到地面）：比地面低一點，不會站到人行道上，也不會掉進底下的隧道 */
  startHeight(x, z) {
    return Math.max(0, this.groundHeightAt(x, z) - 0.5);
  }

  /**
   * 給角色碰撞用：找出和指定範圍重疊的車（回傳格式見 physics/obb.js）
   */
  query(minX, minZ, maxX, maxZ, out) {
    out.length = 0;
    for (const car of this.cars) {
      if (car.ghost) continue; // [多人連線]
      const { x, z } = car.position;
      const r = car.radius;
      if (x + r < minX || x - r > maxX || z + r < minZ || z - r > maxZ) continue;
      out.push(car);
    }
    return out;
  }

  /** 改變車漆顏色（路上車流重新出現時換個顏色） */
  setColor(car, color) {
    car.color = color;
    if (car.custom) return; // 超跑的車漆在自己的材質裡
    _color.set(color);
    const paint = this.batches.paint.mesh;
    paint.setColorAt(car.inst.paint, _color);
    if (car.inst.steer) paint.setColorAt(car.inst.steer.paint, _color);
  }

  /** 機車騎士的上衣與安全帽顏色 */
  setRiderColors(car, shirt, helmet) {
    const rider = car.inst?.rider;
    if (!rider) return;
    car.riderColors = { shirt, helmet }; // [上下車] 被拉下車的人穿一樣的
    this.batches.trim.mesh.setColorAt(rider.shirt, _color.set(shirt));
    this.batches.paint.mesh.setColorAt(rider.helmet, _color.set(helmet));
  }

  /** 路上車流重新出現時：換車漆顏色，機車也換一個騎士 */
  randomizeLook(car, rand) {
    this.setColor(car, pickPaint(rand, car.type));
    if (car.inst.rider) this.setRiderColors(car, pickWeighted(rand, RIDER_SHIRTS), pickWeighted(rand, RIDER_HELMETS));
  }

  /** 玩家第一人稱騎機車時隱藏自己的騎士（鏡頭就在騎士的頭裡面） */
  setHiddenRider(car) {
    if (car === this.hiddenRider) return;
    const previous = this.hiddenRider;
    this.hiddenRider = car;
    if (previous) this._updateRider(previous);
    if (car) this._updateRider(car);
  }

  /**
   * [多人連線] 藏起一台車（別的玩家正在開「他那邊的同一台車」，我這邊的這台就不要畫、不要撞、不能上車，才不會疊在一起）
   */
  setGhost(car, on) {
    const ghost = Boolean(on);
    if (Boolean(car.ghost) === ghost) return;
    car.ghost = ghost;
    if (car.custom) car.custom.group.visible = !ghost;
    else if (car.inst) {
      const B = this.batches;
      const i = car.inst;
      const show = (batch, id) => batch.mesh.setVisibleAt(id, !ghost);
      show(B.paint, i.paint);
      show(B.trim, i.trim);
      show(B.glass, i.glass);
      show(B.lights, i.lights);
      for (const w of i.wheels) show(B.wheels, w);
      if (i.steer) {
        show(B.paint, i.steer.paint);
        show(B.trim, i.steer.trim);
        show(B.glass, i.steer.glass);
        show(B.lights, i.steer.lights);
      }
      if (i.rider) {
        const rider = !ghost && car.riderShown;
        B.trim.mesh.setVisibleAt(i.rider.fixed, rider);
        B.trim.mesh.setVisibleAt(i.rider.shirt, rider);
        B.paint.mesh.setVisibleAt(i.rider.helmet, rider);
      }
    }
    if (!ghost) {
      car.wake?.();
      this.refresh(car);
    }
  }

  /** 車子被直接搬到新位置後，立刻更新畫面上的模型 */
  refresh(car) {
    this._updateLights(car);
    this._updateRider(car);
    this._writeMatrices(car);
  }

  /** 0 白天～1 晚上 */
  setNight(value) {
    if (value === this.night) return;
    this.night = value;
    for (const car of this.cars) if (car.driven) this._updateLights(car);
  }

  /** 找出離 (x, z) 最近、距離車身 maxDistance 以內、停著的車（上車用）；y：玩家腳的高度（高架橋上、橋下分開） */
  findEnterable(x, z, maxDistance, y = null) {
    let best = null;
    let bestDistance = maxDistance;
    for (const car of this.cars) {
      if (car.speed > ENTER_MAX_SPEED) continue;
      if (car.ghost) continue; // [多人連線] 別的玩家正在開的車
      if (car.noBoard) continue; // [公車逼卡] 搭公車要在站牌逼卡上車，不能按 F 直接坐上去
      if (y !== null && Math.abs(car.position.y - y) > 1.6) continue;
      const dx = x - car.position.x;
      const dz = z - car.position.z;
      const reach = car.radius + maxDistance;
      if (dx * dx + dz * dz > reach * reach) continue;
      const distance = distanceToObb(car, x, z);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = car;
      }
    }
    return best;
  }

  /**
   * 找下車的位置：依序嘗試駕駛座側（左）、副駕駛座側（右）、車尾、車頭，
   * 第一個沒有被建築、路燈、其他車擋住的位置就用它；都不行回傳 null。
   */
  findExitSpot(car, motor, radius, height, seat = 'driver') {
    const side = car.halfWidth + radius + 0.25;
    const end = car.halfLength + radius + 0.3;
    // [座位] 副駕駛座、後座從右邊（人行道那邊）下車；後座在車身後半段
    const along = seat === 'rear' && car.spec.kind !== 'scooter' ? -Math.min(1.2, car.halfLength * 0.35) : 0.2;
    const first = seat === 'driver' ? -side : side;
    const candidates = [
      [along, first],
      [along, -first],
      [-end, 0],
      [end, 0],
      [0.2, -side - 1],
      [0.2, side + 1],
    ];
    for (const [along, across] of candidates) {
      const x = car.position.x + car.fx * along + car.rx * across;
      const z = car.position.z + car.fz * along + car.rz * across;
      const y = motor.groundHeight(x, z, car.position.y + CLIMBABLE, radius * 0.5);
      if (Math.abs(y - car.position.y) > 1) continue;
      if (motor.fits(x, y, z, radius, height)) return { x, y, z };
    }
    return null;
  }

  update(dt) {
    if (!(dt > 0)) return;
    const cars = this.cars;
    for (const car of cars) car.impact = 0;

    const steps = Math.max(1, Math.ceil(dt / SUBSTEP));
    const h = dt / steps;
    for (let s = 0; s < steps; s++) {
      for (const car of cars) if (!car.sleeping) car.integrate(h);
      for (const car of cars) if (!car.sleeping) this._collideWithWorld(car);
      this._collideCars();
      for (const car of cars) {
        if (car.sleeping) continue;
        car.followGround(this.heightAt, h);
        this._applyBounds(car);
      }
    }

    for (const car of cars) {
      if (car.sleeping) continue;
      if (!car.isFiniteState()) car.resetToHome(); // 保險：數值異常就回到原本停車的位置
      car.updateVisuals(dt);
      car.updateSleep(dt);
      this._updateLights(car);
      this._updateRider(car);
      this._writeMatrices(car);
    }
  }

  /**
   * 車燈：踩煞車時煞車燈亮；晚上有人開的車會開頭燈，尾燈也微微亮著；
   * 機車白天也開大燈（台灣的機車都是這樣）；公車路線看板、計程車車頂燈白天也微亮
   */
  _updateLights(car) {
    if (car.custom) return; // 超跑的車燈由 PlayerCar 控制（方向燈、倒車燈、遠光燈……）
    const c = car.controls;
    const spec = car.spec;
    const driven = car.driven;
    const braking = driven && (c.autoBrake || (c.brake > 0 && car.forwardSpeed > 0.3));
    const tail = braking ? 1 : driven ? this.night * 0.35 : 0;
    const head = driven ? Math.max(this.night, spec.kind === 'scooter' ? 0.3 : 0) : 0;
    const sign = driven && spec.signDay !== undefined ? spec.signDay + (1 - spec.signDay) * this.night : 0;
    if (tail === car.tailLight && head === car.headLight && sign === car.signLight) return;
    car.tailLight = tail;
    car.headLight = head;
    car.signLight = sign;
    _color.setRGB(tail, head, sign);
    const lights = this.batches.lights.mesh;
    lights.setColorAt(car.inst.lights, _color);
    if (car.inst.steer) lights.setColorAt(car.inst.steer.lights, _color);
  }

  /** 機車騎士：有人騎的時候才看得到（停在路邊的機車沒有人） */
  _updateRider(car) {
    const rider = car.inst?.rider;
    if (!rider) return;
    const shown = car.driven && car !== this.hiddenRider && !car.noRider; // [上下車] noRider：騎士換成 Boarding 控制的人
    if (shown === car.riderShown) return;
    car.riderShown = shown;
    if (car.ghost) return; // [多人連線] 藏起來的車：騎士也不畫
    const { trim, paint } = this.batches;
    trim.mesh.setVisibleAt(rider.fixed, shown);
    trim.mesh.setVisibleAt(rider.shirt, shown);
    paint.mesh.setVisibleAt(rider.helmet, shown);
  }

  /** 車與建築、路燈、樹幹等固定物體的碰撞 */
  _collideWithWorld(car) {
    const { x, z, y } = car.position;
    const r = car.radius;
    this.collision.query(x - r, z - r, x + r, z + r, _boxes);
    for (const box of _boxes) {
      if (box.maxY <= car.position.y + CLIMBABLE || box.minY >= y + car.height || box.tag === 'ceiling') continue; // [北台灣隧道] 天花板不擋車（公車比有的地下道高）
      const hit = box.obb ? obbVsObb(car, box.obb, _hit) : obbVsAabb(car, box, _hit);
      if (hit) this._resolveStatic(car, hit);
    }
  }

  _resolveStatic(car, hit) {
    const { nx, nz, depth } = hit;
    car.position.x += nx * depth;
    car.position.z += nz * depth;

    // 接觸點的速度 = 車身速度 + 旋轉造成的速度
    const rx = hit.px - car.position.x;
    const rz = hit.pz - car.position.z;
    const vn = (car.vx + car.yawRate * rz) * nx + (car.vz - car.yawRate * rx) * nz;
    if (vn >= 0) return; // 已經在分開了

    const invMass = 1 / car.mass;
    const invInertia = 1 / car.inertia;
    const rn = rz * nx - rx * nz;
    const j = (-(1 + this.config.restitution) * vn) / (invMass + rn * rn * invInertia);
    car.vx += j * nx * invMass;
    car.vz += j * nz * invMass;
    car.yawRate += rn * j * invInertia;

    // 摩擦：沿著牆面擦過去時會減速
    const tx = -nz;
    const tz = nx;
    const vt = (car.vx + car.yawRate * rz) * tx + (car.vz - car.yawRate * rx) * tz;
    const rt = rz * tx - rx * tz;
    const limit = this.config.friction * j;
    const jt = clamp(-vt / (invMass + rt * rt * invInertia), -limit, limit);
    car.vx += jt * tx * invMass;
    car.vz += jt * tz * invMass;
    car.yawRate += rt * jt * invInertia;

    this._registerImpact(car, -vn);
  }

  /** 車與車的碰撞（至少一台醒著才檢查） */
  _collideCars() {
    const cars = this.cars;
    for (let i = 0; i < cars.length; i++) {
      const a = cars[i];
      for (let k = i + 1; k < cars.length; k++) {
        const b = cars[k];
        if (a.sleeping && b.sleeping) continue;
        if (a.ghost || b.ghost) continue; // [多人連線] 藏起來的車撞不到
        const dx = a.position.x - b.position.x;
        const dz = a.position.z - b.position.z;
        const reach = a.radius + b.radius;
        if (dx * dx + dz * dz > reach * reach) continue;
        if (Math.abs(a.position.y - b.position.y) > 2) continue; // 一台在高架橋上、一台在橋下
        const hit = obbVsObb(a, b, _hit);
        if (hit) this._resolvePair(a, b, hit);
      }
    }
  }

  _resolvePair(a, b, hit) {
    const { nx, nz, depth } = hit;
    a.wake();
    b.wake();
    const invMassA = 1 / a.mass;
    const invMassB = 1 / b.mass;
    const share = depth / (invMassA + invMassB);
    a.position.x += nx * share * invMassA;
    a.position.z += nz * share * invMassA;
    b.position.x -= nx * share * invMassB;
    b.position.z -= nz * share * invMassB;

    const rax = hit.px - a.position.x;
    const raz = hit.pz - a.position.z;
    const rbx = hit.px - b.position.x;
    const rbz = hit.pz - b.position.z;
    const relVx = a.vx + a.yawRate * raz - (b.vx + b.yawRate * rbz);
    const relVz = a.vz - a.yawRate * rax - (b.vz - b.yawRate * rbx);
    const vn = relVx * nx + relVz * nz;
    if (vn >= 0) return;

    const invInertiaA = 1 / a.inertia;
    const invInertiaB = 1 / b.inertia;
    const rnA = raz * nx - rax * nz;
    const rnB = rbz * nx - rbx * nz;
    const j = (-(1 + this.config.restitution) * vn) / (invMassA + invMassB + rnA * rnA * invInertiaA + rnB * rnB * invInertiaB);
    a.vx += j * nx * invMassA;
    a.vz += j * nz * invMassA;
    a.yawRate += rnA * j * invInertiaA;
    b.vx -= j * nx * invMassB;
    b.vz -= j * nz * invMassB;
    b.yawRate -= rnB * j * invInertiaB;

    const tx = -nz;
    const tz = nx;
    const vt =
      (a.vx + a.yawRate * raz - (b.vx + b.yawRate * rbz)) * tx + (a.vz - a.yawRate * rax - (b.vz - b.yawRate * rbx)) * tz;
    const rtA = raz * tx - rax * tz;
    const rtB = rbz * tx - rbx * tz;
    const limit = this.config.friction * j;
    const jt = clamp(-vt / (invMassA + invMassB + rtA * rtA * invInertiaA + rtB * rtB * invInertiaB), -limit, limit);
    a.vx += jt * tx * invMassA;
    a.vz += jt * tz * invMassA;
    a.yawRate += rtA * jt * invInertiaA;
    b.vx -= jt * tx * invMassB;
    b.vz -= jt * tz * invMassB;
    b.yawRate -= rtB * jt * invInertiaB;

    this._registerImpact(a, -vn);
    this._registerImpact(b, -vn);
  }

  _registerImpact(car, speed) {
    car.impact = Math.max(car.impact, speed);
    if (speed > 2) car.impactTimer = 0.35; // 被撞歪的瞬間，方向盤暫時拉不回來
  }

  _applyBounds(car) {
    const b = this.bounds;
    const p = car.position;
    if (p.x < b.minX || p.x > b.maxX) {
      p.x = clamp(p.x, b.minX, b.maxX);
      car.vx = 0;
    }
    if (p.z < b.minZ || p.z > b.maxZ) {
      p.z = clamp(p.z, b.minZ, b.maxZ);
      car.vz = 0;
    }
  }

  /**
   * 把車身、龍頭、騎士與車輪的位置寫進批次。
   * 車身矩陣也存在 car.bodyMatrix，駕駛艙和第一人稱鏡頭會用到。
   */
  _writeMatrices(car) {
    const B = this.batches;
    const { inst, model } = car;
    _position.copy(car.position);

    // 車身：地面坡度 + 加速、過彎造成的晃動（機車是整台車壓車）
    _euler.set(car.groundPitch + car.bodyPitch, car.yaw, car.groundRoll + car.bodyRoll);
    const body = car.bodyMatrix.compose(_position, _quaternion.setFromEuler(_euler), ONE);
    if (car.custom) {
      car.custom.sync(car); // 超跑：車身、四個車輪、方向盤
      return;
    }
    B.paint.mesh.setMatrixAt(inst.paint, body);
    B.trim.mesh.setMatrixAt(inst.trim, body);
    B.glass.mesh.setMatrixAt(inst.glass, body);
    B.lights.mesh.setMatrixAt(inst.lights, body);

    const scooter = inst.steer !== null;
    if (scooter) {
      // 龍頭：繞著傾斜的轉向軸轉動
      const p = model.steerPivot;
      _axis.fromArray(model.steerAxis);
      _steer.makeTranslation(p[0], p[1], p[2]).multiply(_rotation.makeRotationAxis(_axis, car.steer));
      _steer.multiply(_rotation.makeTranslation(-p[0], -p[1], -p[2]));
      _matrix.multiplyMatrices(body, _steer);
      B.paint.mesh.setMatrixAt(inst.steer.paint, _matrix);
      B.trim.mesh.setMatrixAt(inst.steer.trim, _matrix);
      B.glass.mesh.setMatrixAt(inst.steer.glass, _matrix);
      B.lights.mesh.setMatrixAt(inst.steer.lights, _matrix);
    }
    if (inst.rider && car.riderShown) {
      B.trim.mesh.setMatrixAt(inst.rider.fixed, body);
      B.trim.mesh.setMatrixAt(inst.rider.shirt, body);
      B.paint.mesh.setMatrixAt(inst.rider.helmet, body);
    }

    // 車輪：汽車跟著底盤（只有地面坡度，不跟著車身晃）；機車整台一起壓車
    let chassis = body;
    if (!scooter) {
      _euler.set(car.groundPitch, car.yaw, car.groundRoll);
      chassis = _chassis.compose(_position, _quaternion.setFromEuler(_euler), ONE);
    }
    const wheels = model.wheels;
    for (let k = 0; k < wheels.length; k++) {
      const w = wheels[k];
      // 左邊的車輪轉 180 度，輪圈才會朝外；轉動方向也要反過來
      const left = w.x < -0.01;
      _wheelPosition.set(w.x, w.y, w.z);
      _euler.set(left ? -car.wheelSpin : car.wheelSpin, (w.steer && !scooter ? car.steer : 0) + (left ? Math.PI : 0), 0);
      _local.compose(_wheelPosition, _quaternion.setFromEuler(_euler), _wheelScale.set(w.width, w.radius, w.radius));
      if (scooter && w.steer) _matrix.multiplyMatrices(body, _steer).multiply(_local);
      else _matrix.multiplyMatrices(chassis, _local);
      B.wheels.mesh.setMatrixAt(inst.wheels[k], _matrix);
    }
  }
}
