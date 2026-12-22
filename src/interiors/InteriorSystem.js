import { Color, DirectionalLight, Group, HemisphereLight, Mesh, PMREMGenerator, PerspectiveCamera, Quaternion, Scene, Vector3 } from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { planInterior } from './InteriorLayouts.js';
import { CharacterModel } from '../player/CharacterModel.js';
import { completeLook } from '../player/People.js'; // [人物細緻]
import { getVehicleModel, getWheelGeometry } from '../vehicles/VehicleModel.js';
import { nightFill } from '../utils/nightFill.js';
import { createRandom } from '../utils/random.js';

const EXPOSURE = 0.95; // 室內固定的曝光（不跟著外面的日夜變化，室內一直開著燈）
const HEMI_INTENSITY = 1.3;
const LIGHT_INTENSITY = 1.5;
const ENV_INTENSITY = 0.45;
const PERSON_RADIUS = 0.24; // 店員、客人的碰撞（玩家不會穿過人）
const SHOW_COLORS = ['#c41e1e', '#1d4fa8', '#f2f2f2', '#1b1d20', '#9aa0a6', '#2f7a1f', '#f2b134'];
const _fill = new Color();
const _up = new Vector3(0, 1, 0);
const _turn = new Quaternion();
const _eyeQuaternion = new Quaternion();
const _shift = new Vector3();
const EYE_HEIGHT = 1.6; // skyView 的高度是站著的眼睛高度

/**
 * 室內：走進建築之後的房間（超商、銀行、警察局、百貨公司…）。
 *
 * - 室內是另一個獨立的 Scene，有自己的燈光（固定亮度）和碰撞世界；外面的城市先不畫、車流和行人暫停。
 * - 房間由 InteriorLayouts.js 依照建築用途擺設；房間座標 x ∈ [−W/2, W/2]、z ∈ [−D, 0]，門在 z = 0。
 * - 站點（櫃台、提款機、出口…）：玩家走到旁邊會出現 E 的提示，由 Game 呼叫 Shops 打開選單。
 *   還沒有功能的站點（例如服飾店的試衣間）不顯示提示，不會有按了沒反應的假按鈕。
 * - 離開時釋放這個房間的幾何體、貼圖和人物。
 *
 * canUse(station, door)：這個站點現在能不能用（由 Shops 判斷）。
 * outdoor：外面城市的 Scene；skyView：台北 101 觀景台的位置 { x, y, z, hide }（hide：畫窗外時要藏起來的物件名稱，例如塔身）。
 *   兩個都有時，觀景台（room.sky）的窗外每格畫面都畫出從那裡看出去的真實城市（時間、天氣、夕陽都是即時的）。
 */
export class InteriorSystem {
  constructor({ renderer, vehicles = null, canUse = () => true, outdoor = null, skyView = null }) {
    this.renderer = renderer;
    this.vehicles = vehicles;
    this.canUse = canUse;
    this.outdoor = outdoor;
    this.skyView = skyView;
    this._eye = null; // 觀景台：畫窗外城市的鏡頭
    this._yaw = 0; // 房間的 −Z 在外面世界的方向（Game 的 _roomYaw）
    this._viewObjects = null; // 畫窗外時要藏起來、搬動的物件（第一次用到時找）

    this.scene = new Scene();
    this.scene.name = 'Interior';
    this.scene.background = new Color('#0c0d10');
    this._dark = this.scene.background;
    this.hemisphere = new HemisphereLight('#fffaf0', '#a89c8a', HEMI_INTENSITY);
    // 天花板的燈：幾乎從正上方照下來，家具和人物底下有柔和的影子
    this.light = new DirectionalLight('#fff4e4', LIGHT_INTENSITY);
    this.light.castShadow = true;
    const shadow = this.light.shadow;
    shadow.mapSize.set(1024, 1024);
    shadow.bias = -0.0005;
    shadow.normalBias = 0.03;
    shadow.camera.near = 0.5;
    shadow.camera.far = 40;
    this.scene.add(this.hemisphere, this.light, this.light.target);
    this.shadows = true;

    this.door = null; // 從哪個門走進來的
    this.room = null;
    this.variant = null; // 同一棟建築裡的其他房間（'observatory' 101 觀景台）
    this.stations = []; // 可以用的站點
    this.nearest = null; // 玩家旁邊的站點
    this.time = 0; // 進來多久了（秒）
    this._meshes = [];
    this._objects = [];
    this._people = [];
    this._cars = [];
    this._carMaterials = [];
    this._envTarget = null;
  }

  get active() {
    return this.room !== null;
  }

  /** 房間的碰撞世界（給角色和鏡頭用） */
  get collision() {
    return this.room?.collision ?? null;
  }

  /** 玩家可以走動的範圍 */
  get bounds() {
    return this.room?.bounds ?? null;
  }

  /**
   * [交通] 換窗外的視角（觀光飛行：每一幀跟著飛機走）。yaw：房間的 −Z 在外面世界的方向；null = 不改。
   * view 換成別的物件時，要藏起來的東西重新找。
   */
  setSkyView(view, yaw = null) {
    if (view !== this.skyView) this._viewObjects = null;
    this.skyView = view;
    if (yaw !== null) this._yaw = yaw;
  }

  /** 觀景台的窗外能不能畫出真實的城市 */
  get canSky() {
    return Boolean(this.outdoor && this.skyView);
  }

  /**
   * 走進這個門：建好房間，回傳玩家進門的位置 { x, y, z, yaw }（門內一點點，面向房間裡面）。
   * night：外面的天色（窗戶的顏色用）；isHome：玩家自己的家；wake：昏倒送醫後在家裡的床邊醒來；
   * variant：同一棟建築裡的其他房間（'observatory' 101 觀景台，見 InteriorLayouts 的 planInterior）。
   * 建房間失敗會丟出錯誤，呼叫的人要處理。
   */
  enter(door, { night = 0, isHome = false, wake = false, variant = null, items = null } = {}) {
    if (this.room) this.leave();
    const room = planInterior(door, { night, isHome, variant, items });
    this.door = door;
    this.room = room;
    this.variant = variant;
    this.time = 0;
    this._yaw = Math.atan2(door.nx, door.nz);
    this.scene.background = room.sky && this.canSky ? null : this._dark; // 觀景台：窗外先畫城市，室內畫在上面

    for (const mesh of room.build()) {
      // 牆和天花板不擋光（燈在天花板外面），家具會投下影子
      mesh.castShadow = mesh.name === 'InteriorProps' || mesh.name === 'InteriorGloss';
      mesh.receiveShadow = mesh.name !== 'InteriorGlow';
      this.scene.add(mesh);
      this._meshes.push(mesh);
    }
    for (const object of room.objects) {
      this.scene.add(object);
      this._objects.push(object);
    }

    // 店員和客人：站著或坐著，有呼吸起伏；加上碰撞，玩家不會穿過去
    const rand = createRandom((door.id ?? 0) * 31 + 5);
    const looks = []; // [人物細緻] 同一間房間裡的人不要長得太像
    for (const person of room.people) {
      const colors = completeLook(person.colors, rand, looks);
      looks.push(colors);
      const model = new CharacterModel({ colors });
      model.setPose(person.pose);
      model.root.position.set(person.x, person.y ?? 0, person.z);
      model.setFacing(person.yaw);
      model.idle(rand.range(0, 4)); // 每個人呼吸的節奏不一樣
      this.scene.add(model.root);
      this._people.push(model);
      const top = (person.y ?? 0) + (person.pose === 'sit' ? 1.3 : 1.75);
      room.collision.addBox(person.x - PERSON_RADIUS, person.y ?? 0, person.z - PERSON_RADIUS, person.x + PERSON_RADIUS, top, person.z + PERSON_RADIUS, 'person');
    }

    for (const car of room.cars) this._addCar(car, rand);

    // 燈光：依照房間大小調整影子的範圍；酒吧、電影院比較暗
    const level = room.lightLevel ?? 1;
    this.hemisphere.intensity = HEMI_INTENSITY * level;
    this.light.intensity = LIGHT_INTENSITY * level;
    this.light.position.set(room.W * 0.12, room.H + 8, -room.D * 0.35);
    this.light.target.position.set(0, 0, -room.D * 0.5);
    const camera = this.light.shadow.camera;
    const half = Math.max(room.W, room.D) * 0.6 + 1;
    camera.left = -half;
    camera.right = half;
    camera.top = half;
    camera.bottom = -half;
    camera.updateProjectionMatrix();
    this.light.castShadow = this.shadows;
    this.scene.environment = this._environment();
    this.scene.environmentIntensity = ENV_INTENSITY * level;

    this.stations = room.stations.filter((station) => station.action === 'exit' || this.canUse(station, door));
    this.nearest = null;
    if (wake && room.wakeSpot) return { y: 0, ...room.wakeSpot }; // 在床邊醒來
    if (room.startSpot) return { y: 0, ...room.startSpot }; // [交通] 捷運：上車後站在車廂裡、下車後站在月台上
    return { x: 0, y: 0, z: -2.1, yaw: 0 }; // 離門口 2 公尺：第三人稱鏡頭才不會貼在背後
  }

  /** 離開房間：從場景移除並釋放這個房間用到的資源（共用的材質留著） */
  leave() {
    if (!this.room) return;
    for (const mesh of this._meshes) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
    }
    for (const object of this._objects) {
      this.scene.remove(object);
      object.geometry?.dispose();
      object.material?.dispose();
    }
    for (const texture of this.room.textures) texture.dispose();
    for (const person of this._people) {
      this.scene.remove(person.root);
      person.dispose();
    }
    for (const car of this._cars) this.scene.remove(car); // 車子的幾何體和城市裡的車共用，不能釋放
    for (const material of this._carMaterials) material.dispose();
    this._meshes.length = 0;
    this._objects.length = 0;
    this._people.length = 0;
    this._cars.length = 0;
    this._carMaterials.length = 0;
    this.room = null;
    this.door = null;
    this.variant = null;
    this.stations = [];
    this.nearest = null;
    this.scene.background = this._dark;
  }

  /** 每格畫面：人物呼吸、找出玩家旁邊的站點 */
  update(dt, player) {
    if (!this.room) return;
    this.time += dt;
    for (const person of this._people) person.idle(dt);
    const p = player.position;
    let best = null;
    let bestDistance = Infinity;
    for (const station of this.stations) {
      const d = Math.hypot(station.x - p.x, station.z - p.z);
      if (d <= station.radius && d < bestDistance) {
        best = station;
        bestDistance = d;
      }
    }
    this.nearest = best;
  }

  /** 玩家是不是正往門外走（走到門口、還按著往門外的方向鍵就離開） */
  isWalkingOut(player) {
    if (!this.room || this.time < 0.8 || !player.hasMoveInput) return false;
    const p = player.position;
    return Math.abs(p.x) < 1.1 && p.z > -0.7 && player.moveDirection.z > 0.5;
  }

  setShadows(enabled) {
    this.shadows = enabled;
    if (this.room) this.light.castShadow = enabled;
  }

  /** 畫室內：曝光固定、不加夜晚的人物補光（室內一直開著燈）；觀景台先畫窗外的城市（用外面的曝光） */
  render(camera) {
    const renderer = this.renderer;
    const sky = Boolean(this.room?.sky) && this.canSky;
    if (sky) this._renderView(camera);
    const exposure = renderer.toneMappingExposure;
    const autoClear = renderer.autoClear;
    _fill.copy(nightFill.value);
    renderer.toneMappingExposure = EXPOSURE;
    nightFill.value.setRGB(0, 0, 0);
    if (sky) {
      renderer.autoClear = false; // 留著窗外的城市，只清掉深度
      renderer.clearDepth();
    }
    renderer.render(this.scene, camera);
    renderer.autoClear = autoClear;
    renderer.toneMappingExposure = exposure;
    nightFill.value.copy(_fill);
  }

  /**
   * 觀景台的窗外：用一台跟著房間鏡頭轉的鏡頭，從 101 的觀景台高度畫外面的城市（和平常外面用同一套材質，不用另外編譯）。
   * 房間裡往哪邊看，窗外就是真實世界的那個方向；房間的 (0, 0) 在塔的正中央。
   */
  _renderView(camera) {
    const renderer = this.renderer;
    const outdoor = this.outdoor;
    const view = this.skyView;
    const eye = (this._eye ??= new PerspectiveCamera());
    eye.copy(camera, false);
    _turn.setFromAxisAngle(_up, this._yaw);
    camera.getWorldPosition(eye.position);
    eye.position.y -= EYE_HEIGHT;
    eye.position.applyQuaternion(_turn);
    eye.position.x += view.x;
    eye.position.y += view.y;
    eye.position.z += view.z;
    eye.quaternion.copy(camera.getWorldQuaternion(_eyeQuaternion)).premultiply(_turn);
    eye.updateMatrixWorld(true);
    // 鏡頭在塔身裡面：先把塔身藏起來；星星和月亮平常跟著玩家的鏡頭，先搬到這台鏡頭這裡
    const objects = (this._viewObjects ??= {
      hide: (view.hide ?? []).map((name) => outdoor.getObjectByName(name)).filter(Boolean),
      stars: outdoor.getObjectByName('Stars') ?? null,
      moon: outdoor.getObjectByName('Moon') ?? null,
    });
    const hidden = objects.hide.filter((object) => object.visible);
    for (const object of hidden) object.visible = false;
    const { stars, moon } = objects;
    if (stars) {
      _shift.copy(eye.position).sub(stars.position);
      stars.position.add(_shift);
      moon?.position.add(_shift);
    }
    const shadows = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false; // 外面的東西沒在動（在室內時車流暫停），用現在的影子就好
    try {
      renderer.render(outdoor, eye);
    } finally {
      renderer.shadowMap.autoUpdate = shadows;
      if (stars) {
        stars.position.sub(_shift);
        moon?.position.sub(_shift);
      }
      for (const object of hidden) object.visible = true;
    }
  }

  /** 室內的環境反射（白色房間的光），第一次進門時產生一次 */
  _environment() {
    if (!this._envTarget) {
      const pmrem = new PMREMGenerator(this.renderer);
      const room = new RoomEnvironment();
      this._envTarget = pmrem.fromScene(room, 0.04);
      room.dispose();
      pmrem.dispose();
    }
    return this._envTarget.texture;
  }

  /** 車行的展示車：和路上的車用同一套模型與材質，只有車漆是自己的顏色 */
  _addCar(entry, rand) {
    const materials = this.vehicles?.materials;
    if (!materials) return;
    let model;
    try {
      model = getVehicleModel(entry.type);
    } catch {
      return; // 沒有這款車
    }
    if (!model?.paint) return;
    const paint = materials.paint.clone();
    paint.color.set(entry.color ?? rand.pick(SHOW_COLORS));
    this._carMaterials.push(paint);

    const group = new Group();
    group.name = 'ShowroomCar';
    group.position.set(entry.x, entry.y ?? 0, entry.z);
    group.rotation.y = entry.yaw ?? 0;
    const add = (geometry, material) => {
      if (!geometry) return;
      const mesh = new Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    };
    add(model.paint, paint);
    add(model.trim, materials.trim);
    add(model.glass, materials.glass);
    if (model.steer) {
      add(model.steer.paint, paint);
      add(model.steer.trim, materials.trim);
      add(model.steer.glass, materials.glass);
    }
    for (const wheel of model.wheels) {
      const mesh = new Mesh(getWheelGeometry(wheel.style), materials.wheel);
      mesh.position.set(wheel.x, wheel.y, wheel.z);
      mesh.rotation.y = wheel.x < -0.01 ? Math.PI : 0; // 左邊的車輪轉過來，輪圈朝外
      mesh.scale.set(wheel.width, wheel.radius, wheel.radius);
      mesh.castShadow = true;
      group.add(mesh);
    }
    this.scene.add(group);
    this._cars.push(group);
  }
}
