import { DoubleSide, Group, Mesh, MeshStandardMaterial } from 'three';
import { CharacterModel } from '../player/CharacterModel.js';
import { lookColors } from '../game/Outfits.js';

/**
 * [打工] 公車司機開的那台公車：從車外看得到車廂和車上的乘客。
 *
 * 一般的車窗是不透明的深色玻璃（全部的車共用一批），所以開公車打工時：
 * - 這台公車原本的玻璃先藏起來（BatchedMesh.setVisibleAt），換成半透明的玻璃（同一份幾何體）
 * - 車廂（座椅、扶手、車內內襯）借用駕駛座視角的車廂（Cockpit._buildCabinKit），手臂和後照鏡不要
 * - 乘客坐在座位上（CharacterModel 的坐姿），司機座位上坐著玩家
 * 駕駛座視角時（Cockpit 已經畫了同一個車廂）只畫乘客，不重複畫車廂。
 *
 * attach(bus) 開始、detach() 結束（把玻璃還原）；每格畫面 update(dt)。
 * board(colors) 一位乘客坐到空位上（回傳座位編號，滿了回傳 -1）；leave(seat) 下車。
 */

const MAX_SEATS = 16;

export class BusCabin {
  constructor(game) {
    this.game = game;
    this.root = new Group();
    this.root.name = 'JobBusCabin';
    this.root.matrixAutoUpdate = false;
    this.root.visible = false;
    game.scene.add(this.root);
    this.people = new Group(); // 乘客和司機（駕駛座視角也要畫）
    this.root.add(this.people);
    this.glassMaterial = new MeshStandardMaterial({
      vertexColors: true,
      metalness: 0.2,
      roughness: 0.05,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      side: DoubleSide,
    });
    this.bus = null;
    this.kit = null; // 車廂（Cockpit 的零件）
    this.glass = null;
    this.seats = []; // [{ x, y, z, model, colors }]
    this.driver = null;
    this.driverColors = null; // [交通] 搭公車時 NPC 司機的衣服（null：司機是玩家）
  }

  get riders() {
    return this.seats.filter((seat) => seat.colors).length;
  }

  get capacity() {
    return this.seats.length;
  }

  attach(bus) {
    if (this.bus === bus) return;
    if (this.bus) this.detach();
    this.bus = bus;
    if (!this.kit) this._build(bus);
    this.root.visible = true;
    this._sync();
  }

  /** 公車還給城市：玻璃還原、乘客都下車 */
  detach() {
    const bus = this.bus;
    if (!bus) return;
    for (const seat of this.seats) this.leave(seat);
    this.root.visible = false;
    this.bus = null;
    if (bus.inst) this.game.vehicles.batches.glass.mesh.setVisibleAt(bus.inst.glass, true);
  }

  /** 第一次用：車廂、玻璃、座位（座位的位置和 Cockpit._busInterior 的座椅一樣） */
  _build(bus) {
    const cockpit = this.game.cockpit;
    const kit = cockpit._buildCabinKit(bus);
    const hidden = new Set([cockpit.materials.skin, cockpit.materials.sleeve, cockpit.materials.mirror]);
    kit.group.traverse((obj) => {
      if (obj.isMesh && hidden.has(obj.material)) obj.visible = false;
    });
    for (const mirror of kit.mirrors) mirror.visible = false;
    this.kit = kit;
    this.root.add(kit.group);
    this.glass = new Mesh(bus.model.glass, this.glassMaterial);
    this.glass.renderOrder = 2; // 透明的玻璃在車廂和乘客之後畫
    this.root.add(this.glass);

    const cabin = bus.model.cabin;
    const floorY = cabin.interior.floorY;
    const zF = bus.model.frontZ;
    const zR = bus.model.rearZ;
    const doorRanges = [
      [zF + 0.15, zF + 1.27],
      [-0.15, 1.2],
    ];
    const nearDoor = (z, side) => side > 0 && doorRanges.some(([a, c]) => z > a - 0.3 && z < c + 0.3);
    for (let z = zF + 2.3; z < zR - 0.8; z += 0.82) {
      for (const side of [1, -1]) {
        if (nearDoor(z, side) || this.seats.length >= MAX_SEATS) continue;
        this.seats.push({ x: side * 0.83, y: floorY - 0.02, z: z + 0.1, model: null, colors: null });
      }
    }
    // 司機（玩家）：坐在駕駛座
    const eye = cabin.eye;
    this.driver = this._person(eye[0], floorY - 0.1, eye[2] + 0.12);
  }

  _person(x, y, z) {
    const model = new CharacterModel({ colors: { backpack: null } });
    model.setPose('sit');
    model.root.position.set(x, y, z);
    model.root.rotation.set(0, 0, 0);
    model.visible = false;
    this.people.add(model.root);
    return model;
  }

  /** 一位乘客上車：隨機挑一個空位坐下（回傳座位，滿了回傳 null） */
  board(colors, rand) {
    const free = this.seats.filter((seat) => !seat.colors);
    if (free.length === 0) return null;
    const seat = free[Math.floor(rand.next() * free.length)];
    if (!seat.model) seat.model = this._person(seat.x, seat.y, seat.z);
    seat.colors = colors;
    seat.model.setColors(colors);
    seat.model.visible = true;
    return seat;
  }

  /** 這位乘客下車 */
  leave(seat) {
    if (!seat?.colors) return;
    seat.colors = null;
    if (seat.model) seat.model.visible = false;
  }

  update(dt) {
    if (!this.bus) return;
    this._sync();
    for (const seat of this.seats) if (seat.colors) seat.model.idle(dt);
    if (this.driver?.visible) this.driver.idle(dt);
  }

  _sync() {
    const bus = this.bus;
    const game = this.game;
    this.root.matrix.copy(bus.bodyMatrix);
    this.root.matrixWorldNeedsUpdate = true;
    // 駕駛座視角：Cockpit 已經畫了車廂和司機的手
    const cockpitView = game.cockpit.root.visible && game.cockpit.car === bus;
    this.kit.group.visible = !cockpitView;
    this.glass.visible = !cockpitView;
    const driving = game.mode === 'driving' && game.vehicle === bus;
    const npc = this.driverColors; // [交通] 搭公車：司機是 NPC，玩家坐在後面
    const show = (driving || Boolean(npc)) && (!cockpitView || (Boolean(npc) && game.passenger)); // [座位] 坐在後面用第一人稱：看得到前面的 NPC 司機
    if (show && !this.driver.visible) this.driver.setColors(npc ?? lookColors(game.life.data)); // 司機穿玩家現在的衣服
    this.driver.visible = show;
    // 方向盤跟著前輪轉
    const wheel = this.kit.wheel;
    if (wheel && !cockpitView) {
      wheel.spin.rotation.z = (bus.steer / (bus.spec.maxSteer ?? 0.62)) * wheel.turns;
      wheel.spin.updateMatrix();
    }
    // 原本不透明的玻璃藏起來（全部的車共用一個 BatchedMesh）
    if (bus.inst) game.vehicles.batches.glass.mesh.setVisibleAt(bus.inst.glass, false);
  }
}
