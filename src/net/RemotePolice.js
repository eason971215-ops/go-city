import { BoxGeometry, Group, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { CharacterModel } from '../player/CharacterModel.js';
import { CAR_TYPES } from '../vehicles/carTypes.js';
import { createVehicleMaterials, getVehicleModel, getWheelGeometry } from '../vehicles/VehicleModel.js';
import { damp } from '../utils/math.js';

/**
 * [多人連線] 別的玩家那邊的警察（追他的警車、下車跑步的警察），畫在我的畫面上。
 *
 * - 誰被通緝，追他的警察就由「他的遊戲」控制（和自己玩的時候一樣），位置每秒傳幾次給大家。
 * - 我這邊只是畫出來（影子，撞不到我、也不會抓我）；追我的警察只有我自己遊戲裡的那些。
 * - 所以沒犯罪的人不會被追：每個人的通緝星星是自己的。
 */
const UNIFORM = { jacket: '#7fa6d1', collar: '#7fa6d1', pants: '#1c2a44', backpack: null };
const STALE = 3000; // 這麼久沒消息：警察都收起來
const COP_PAINT = '#f3f5f7';

let materials = null;
let barGeometry = null;
let lampGeometry = null;
const darkMaterial = new MeshBasicMaterial({ color: '#15171b' });

/** 一台警車的影子：白色車身＋車頂紅藍警示燈 */
function buildCopCar(type) {
  materials ??= createVehicleMaterials();
  const model = getVehicleModel(CAR_TYPES[type] ? type : 'sedan');
  const group = new Group();
  const paint = materials.paint.clone();
  paint.color.set(COP_PAINT);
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
  const roof = model.spec.height ?? 1.5;
  barGeometry ??= new BoxGeometry(1.15, 0.1, 0.26);
  lampGeometry ??= new BoxGeometry(0.5, 0.12, 0.22);
  const bar = new Mesh(barGeometry, darkMaterial);
  bar.position.set(0, roof + 0.05, 0.25);
  const red = new MeshBasicMaterial({ color: '#4a0a0a', toneMapped: false });
  const blue = new MeshBasicMaterial({ color: '#0a1a4a', toneMapped: false });
  const left = new Mesh(lampGeometry, red);
  left.position.set(-0.29, roof + 0.13, 0.25);
  const right = new Mesh(lampGeometry, blue);
  right.position.set(0.29, roof + 0.13, 0.25);
  group.add(bar, left, right);
  return { group, paint, red, blue, type, target: { x: 0, y: 0, z: 0, yaw: 0 }, fresh: true };
}

export class RemotePolice {
  constructor(scene) {
    this.scene = scene;
    this.cars = [];
    this.officers = [];
    this.seen = 0;
    this._blink = 0;
  }

  /** 收到他那邊的警察：c = [[車款, x, y, z, yaw], …]，o = [[x, y, z, yaw], …] */
  receive(data) {
    this.seen = performance.now();
    const cars = Array.isArray(data.c) ? data.c.slice(0, 8) : [];
    const officers = Array.isArray(data.o) ? data.o.slice(0, 12) : [];
    // 警車
    for (let i = 0; i < cars.length; i++) {
      const [type, x, y, z, yaw] = cars[i];
      let car = this.cars[i];
      if (car && car.type !== type) {
        this._dropCar(car);
        car = null;
      }
      if (!car) {
        car = buildCopCar(String(type));
        this.cars[i] = car;
        this.scene.add(car.group);
      }
      Object.assign(car.target, { x: +x || 0, y: +y || 0, z: +z || 0, yaw: +yaw || 0 });
    }
    while (this.cars.length > cars.length) this._dropCar(this.cars.pop());
    // 下車跑步的警察
    for (let i = 0; i < officers.length; i++) {
      const [x, y, z, yaw] = officers[i];
      let o = this.officers[i];
      if (!o) {
        const character = new CharacterModel({ colors: UNIFORM });
        o = {
          character,
          fake: { position: new Vector3(+x || 0, +y || 0, +z || 0), velocity: new Vector3(), moveDirection: new Vector3(), hasMoveInput: false, onGround: true },
          target: new Vector3(),
          yaw: 0,
        };
        this.officers[i] = o;
        this.scene.add(character.root);
      }
      const t = o.target;
      // 速度：用兩次消息之間移動的距離估計（給跑步動作用）
      o.fake.velocity.set(((+x || 0) - t.x) / 0.15, 0, ((+z || 0) - t.z) / 0.15);
      if (o.fake.velocity.lengthSq() > 200) o.fake.velocity.set(0, 0, 0);
      t.set(+x || 0, +y || 0, +z || 0);
      o.yaw = +yaw || 0;
    }
    while (this.officers.length > officers.length) this._dropOfficer(this.officers.pop());
  }

  update(dt, hidden) {
    if (this.cars.length + this.officers.length === 0) return;
    if (performance.now() - this.seen > STALE) {
      this.clear();
      return;
    }
    this._blink += dt;
    const phase = Math.floor(this._blink * 6) % 2 === 0;
    for (const car of this.cars) {
      const g = car.group;
      g.visible = !hidden;
      const t = car.target;
      if (car.fresh || (g.position.x - t.x) ** 2 + (g.position.z - t.z) ** 2 > 900) {
        g.position.set(t.x, t.y, t.z);
        g.rotation.y = t.yaw;
        car.fresh = false;
      }
      g.position.x = damp(g.position.x, t.x, 10, dt);
      g.position.y = damp(g.position.y, t.y, 10, dt);
      g.position.z = damp(g.position.z, t.z, 10, dt);
      let d = t.yaw - g.rotation.y;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      g.rotation.y += d * Math.min(1, dt * 10);
      car.red.color.set(phase ? '#ff2a2a' : '#4a0a0a');
      car.blue.color.set(phase ? '#0a1a4a' : '#2f6bff');
    }
    for (const o of this.officers) {
      o.character.root.visible = !hidden;
      const p = o.fake.position;
      if (p.distanceToSquared(o.target) > 400) p.copy(o.target);
      p.x = damp(p.x, o.target.x, 10, dt);
      p.y = damp(p.y, o.target.y, 10, dt);
      p.z = damp(p.z, o.target.z, 10, dt);
      const v = o.fake.velocity;
      const speed = Math.hypot(v.x, v.z);
      o.fake.hasMoveInput = speed > 0.5;
      if (speed > 0.5) o.fake.moveDirection.set(v.x / speed, 0, v.z / speed);
      else o.character.setFacing(o.yaw);
      o.character.update(dt, o.fake);
    }
  }

  /** 地圖上的標記（出動中的警車紅藍交替，下車的警察淡藍色） */
  markers(out) {
    const phase = Math.floor(this._blink * 3) % 2 === 0;
    for (const car of this.cars) out.push({ x: car.group.position.x, z: car.group.position.z, color: phase ? '#ff4040' : '#3f7bff', label: '' });
    for (const o of this.officers) out.push({ x: o.fake.position.x, z: o.fake.position.z, color: '#7fb0ff', label: '' });
    return out;
  }

  /** 我這邊路邊停的車如果和他的警車疊在一起，要藏起來：回傳警車的位置 */
  *carSpots() {
    for (const car of this.cars) yield car.group.position;
  }

  _dropCar(car) {
    this.scene.remove(car.group);
    car.paint.dispose();
    car.red.dispose();
    car.blue.dispose();
  }

  _dropOfficer(o) {
    this.scene.remove(o.character.root);
    o.character.dispose?.();
  }

  clear() {
    while (this.cars.length) this._dropCar(this.cars.pop());
    while (this.officers.length) this._dropOfficer(this.officers.pop());
  }
}
