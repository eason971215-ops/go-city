import { BoxGeometry, BufferGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial } from 'three';
import { applyPose, mixPose, pose } from './Poses.js';

/**
 * [跳傘] 從飛機上跳下來：自由落體 → 打開降落傘 → 滑翔 → 落地。
 *
 * - 自己開的飛機：飛行中（離地 60 公尺以上）按 F（手機「跳傘」）→ 從左邊機門跳出去，飛機沒人開會慢慢往下栽、墜毀。
 * - 觀光飛行：客艙後面的艙門按 E → 「打開艙門跳傘」。
 * 自由落體：W/A/S/D 往鏡頭的前後左右飄、滑鼠轉鏡頭；空白鍵或 F（手機「開傘」）打開降落傘。
 * 降落傘：A/D 轉彎、W 拉低（下降比較快、往前比較快）、S 煞車（下降比較慢）；碰到地面或屋頂就落地。
 * 沒開傘掉到地上會昏倒（送醫）；離地 150 公尺還沒開傘會提醒。
 * Game.mode 維持 'onFoot'（小地圖、鏡頭、多人連線都照走路處理），這裡代替 _updateOnFoot 移動玩家、擺角色的姿勢。
 */

const G = 9.8;
const TERMINAL = 55; // 自由落體的終端速度（m/s，大約時速 200 公里）
const FREE_MOVE = 14; // 自由落體時往旁邊飄的速度
const CANOPY_FORWARD = 10; // 開傘後往前滑的速度
const CANOPY_SINK = 5; // 開傘後下降的速度
const OPEN_TIME = 1.6; // 降落傘打開要幾秒
const TURN = 0.9; // 開傘時的轉彎速度（rad/s）
const WARN_HEIGHT = 150;
const MIN_JUMP_HEIGHT = 60; // 離地至少這麼高才能跳

/** 自由落體：趴著、手腳張開，膝蓋彎起來 */
const FREEFALL = pose({ hipL: -0.3, hipR: -0.3, kneeL: -1.15, kneeR: -1.15, legL: 0.25, legR: 0.25, armL: -0.15, armR: -0.15, outL: 1.35, outR: 1.35, elbowL: 1.25, elbowR: 1.25, lean: 0.3 });
/** 降落傘：吊在下面，兩手往上拉著操縱繩 */
const HANGING = pose({ hipL: 0.3, hipR: 0.15, kneeL: -0.35, kneeR: -0.25, armL: 2.55, armR: 2.55, outL: 0.32, outR: 0.32, elbowL: 0.45, elbowR: 0.45, y: 0.92 });
/** 落地前：腳併攏往前、膝蓋微彎 */
const FLARE = pose({ hipL: 0.45, hipR: 0.45, kneeL: -0.55, kneeR: -0.55, armL: 1.6, armR: 1.6, outL: 0.4, outR: 0.4, elbowL: 0.6, elbowR: 0.6, y: 0.88 });

export { MIN_JUMP_HEIGHT };

export class Skydive {
  constructor(game) {
    this.game = game;
    this.state = null; // null｜'free' 自由落體｜'canopy' 開傘
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.heading = 0; // 降落傘往哪個方向飛
    this.open = 0; // 降落傘打開了多少（0～1）
    this.bank = 0;
    this._warned = false;
    this._height = 0; // 離正下方的屋頂或地面多高
    this._pose = pose();
    this.chute = null; // 降落傘的模型（第一次開傘才建立）
    this.panel = document.createElement('div');
    this.panel.className = 'plane-panel skydive-panel';
    this.panel.hidden = true;
    (document.getElementById('hud') ?? document.body).appendChild(this.panel);
    this._panelTimer = 0;
  }

  get active() {
    return this.state !== null;
  }

  /** 跳出去：位置、往哪個方向、帶著飛機的速度 */
  start({ x, y, z, yaw = 0, vx = 0, vy = 0, vz = 0 }) {
    const game = this.game;
    game.weapons?.holster?.(true); // 跳傘時手要張開
    game.player.teleport({ x, y, z, yaw, pitch: -0.45 });
    game.player.onGround = false;
    this.vx = vx;
    this.vy = vy;
    this.vz = vz;
    this.heading = yaw;
    this.open = 0;
    this.bank = 0;
    this.state = 'free';
    this._warned = false;
    game.mode = 'onFoot';
    game.character.root.rotation.order = 'YXZ';
    game.character.setFacing(yaw);
    game.view = 'third'; // 第三人稱才看得到自己飛下去
    const rig = game.thirdPersonRig;
    this._rig ??= { distance: rig.distance, pivot: rig.pivotHeight }; // 鏡頭拉遠一點（落地後換回來）
    rig.distance = Math.max(this._rig.distance, 7);
    game._applyView?.();
    game.hud.setMode?.({ driving: false, crosshair: false, speed: false });
    game.audio?.door?.();
    game.hud.showToast(game.touchMode ? '跳傘！搖桿控制方向｜點「開傘」打開降落傘' : '跳傘！W/A/S/D 控制方向、滑鼠轉鏡頭｜空白鍵或 F 打開降落傘', 5000);
    this.panel.hidden = false;
  }

  /** 空白鍵／F：打開降落傘 */
  pull() {
    if (this.state !== 'free') return false;
    this.state = 'canopy';
    this.open = 0;
    // 降落傘往現在飄的方向（沒在飄就往鏡頭的方向）
    const h = Math.hypot(this.vx, this.vz);
    this.heading = h > 2 ? Math.atan2(-this.vx, -this.vz) : this.game.player.yaw;
    this._ensureChute();
    this.chute.visible = true;
    const player = this.game.player;
    player.pitch = Math.max(player.pitch, 0.05); // 鏡頭抬一點、拉遠、往上：看得到頭上的傘
    const rig = this.game.thirdPersonRig;
    if (this._rig) {
      rig.distance = Math.max(this._rig.distance, 13);
      rig.pivotHeight = this._rig.pivot + 3;
    }
    this.game.audio?.door?.();
    this.game.hud.showToast(this.game.touchMode ? '降落傘打開了！搖桿左右轉彎、上 加速、下 煞車' : '降落傘打開了！A/D 轉彎、W 加速下降、S 煞車', 3500);
    return true;
  }

  /** 中斷（送醫、傳送回家、被逮捕）：降落傘收起來 */
  cancel() {
    if (!this.state) return;
    this.state = null;
    this._finish();
  }

  update(dt, mouse) {
    const game = this.game;
    const { player, input } = game;
    player.look(mouse.x, mouse.y);
    if (input.wasPressed('Space')) this.pull();
    const intent = game._readWalkIntent();
    const forward = intent.forward ?? 0;
    const right = intent.right ?? 0;
    const p = player.position;
    const world = game.world;
    const collision = world.collision;
    const floor = (x, z) => game.water?.above(x, z, world.groundHeightAt(x, z)) ?? world.groundHeightAt(x, z); // [水面] 海上：落在海面，不是海底
    const height = p.y - collision.topAt(p.x, p.z, p.y + 0.6, floor(p.x, p.z)); // 離正下方的屋頂或地面多高

    if (this.state === 'free') {
      // 往下：重力 − 空氣阻力（越快阻力越大，到終端速度就不會再快）
      const k = G / (TERMINAL * TERMINAL);
      this.vy += (-G + k * this.vy * this.vy) * dt;
      // 往旁邊：照鏡頭方向的 W/A/S/D 飄，飛機帶出來的速度慢慢被空氣吃掉
      const yaw = player.yaw;
      const fx = -Math.sin(yaw);
      const fz = -Math.cos(yaw);
      const tx = (fx * forward + -fz * right) * FREE_MOVE;
      const tz = (fz * forward + fx * right) * FREE_MOVE;
      const a = Math.min(1, dt * 0.7);
      this.vx += (tx - this.vx) * a;
      this.vz += (tz - this.vz) * a;
      if (!this._warned && height < WARN_HEIGHT) {
        this._warned = true;
        game.hud.showToast(game.touchMode ? '太低了！快點「開傘」！' : '太低了！快按空白鍵打開降落傘！', 2200);
      }
    } else {
      this.open = Math.min(1, this.open + dt / OPEN_TIME);
      this.heading -= right * TURN * dt;
      this.bank += (right * 0.35 - this.bank) * Math.min(1, dt * 3);
      const fast = Math.max(0, forward);
      const brake = Math.max(0, -forward);
      const speed = CANOPY_FORWARD * (1 + 0.35 * fast - 0.5 * brake);
      const sink = CANOPY_SINK * (1 + 0.45 * fast - 0.35 * brake);
      const a = Math.min(1, dt * (0.6 + 2.4 * this.open)); // 傘越開越慢
      this.vx += (-Math.sin(this.heading) * speed - this.vx) * a;
      this.vz += (-Math.cos(this.heading) * speed - this.vz) * a;
      this.vy += (-sink - this.vy) * a;
    }

    // 移動：撞到大樓的牆就貼著牆往下滑（腳比屋頂高的時候不算撞牆，會落在屋頂上）
    const nx = p.x + this.vx * dt;
    const nz = p.z + this.vz * dt;
    const ny = p.y + this.vy * dt;
    const reach = Math.max(p.y, ny) + 0.6; // 從這麼高往下找：掉得很快時，一格畫面也不會跨過屋頂
    const wall = (x, z) => collision.solidAt(x, z, reach, reach + 1.2);
    if (!wall(nx, nz) || wall(p.x, p.z)) {
      p.x = nx;
      p.z = nz;
    } else {
      this.vx *= -0.2;
      this.vz *= -0.2;
    }
    p.y = ny;
    player.velocity.set(this.vx, this.vy, this.vz);
    player.onGround = false;

    // 落地：地面、人行道或屋頂
    const surface = collision.topAt(p.x, p.z, reach, floor(p.x, p.z));
    this._height = p.y - surface;
    if (p.y <= surface) this._land(surface);
    else this._updatePanel(dt, p.y - surface);
  }

  _land(surface) {
    const game = this.game;
    const { player } = game;
    const impact = -this.vy;
    const opened = this.state === 'canopy' && this.open > 0.6;
    player.position.y = surface;
    player.velocity.set(this.vx * 0.3, 0, this.vz * 0.3);
    player.onGround = true;
    this.state = null;
    this._finish();
    if (!opened) {
      game.audio?.thud?.();
      game.hud.showToast('沒有打開降落傘……', 3000);
      game.life.hurt(impact > 25 ? 100000 : impact * 40, 0); // 從高空掉下來：昏倒送醫
      return;
    }
    game.audio?.chime?.('success');
    game.hud.showToast('安全落地！', 2200);
  }

  _finish() {
    const game = this.game;
    if (this.chute) this.chute.visible = false;
    this.panel.hidden = true;
    if (this._rig) {
      const rig = game.thirdPersonRig;
      rig.distance = this._rig.distance;
      rig.pivotHeight = this._rig.pivot;
      this._rig = null;
    }
    const root = game.character.root;
    root.rotation.set(0, root.rotation.y, 0);
    root.rotation.order = 'XYZ';
    game.character.setFacing(this.state === null ? this.heading : game.player.yaw);
  }

  /** 角色的姿勢、降落傘的位置（代替 CharacterModel.update） */
  updateCharacter(dt) {
    const game = this.game;
    const c = game.character;
    const p = game.player.position;
    const root = c.root;
    const rig = game.boarding?.playerRig;
    if (this.state === 'free') {
      // 趴著往下掉：身體轉成水平，面向移動方向（沒在飄就面向鏡頭方向）
      const h = Math.hypot(this.vx, this.vz);
      const want = h > 3 ? Math.atan2(-this.vx, -this.vz) : game.player.yaw;
      let d = want - this.heading;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.heading += d * Math.min(1, dt * 3);
      root.position.set(p.x, p.y + 0.9, p.z);
      root.rotation.set(-1.3, this.heading, 0);
      const wobble = Math.sin(performance.now() / 180) * 0.05;
      if (rig) applyPose(rig, { ...FREEFALL, outL: FREEFALL.outL + wobble, outR: FREEFALL.outR - wobble });
    } else {
      root.position.set(p.x, p.y, p.z);
      root.rotation.set(0, this.heading, -this.bank * 0.6);
      const near = this._height < 6 ? 1 : 0; // 快要碰到屋頂或地面：腳往前伸
      if (rig) applyPose(rig, mixPose(HANGING, FLARE, near, this._pose));
      this._placeChute(p);
    }
    c.visible = true;
  }

  _placeChute(p) {
    const chute = this.chute;
    const s = 0.15 + 0.85 * easeOut(this.open);
    chute.position.set(p.x, p.y, p.z);
    chute.rotation.set(0, this.heading, -this.bank);
    chute.scale.set(s, 0.5 + 0.5 * s, s);
  }

  /** 降落傘：一片弧形的翼形傘（一格一格的氣室，紅白藍相間）＋傘繩 */
  _ensureChute() {
    if (this.chute) return;
    const group = new Group();
    group.name = 'Parachute';
    const colors = ['#e8452c', '#f4f1ea', '#1f6fd1'];
    const mats = colors.map((color) => new MeshStandardMaterial({ color, roughness: 0.7, side: 2 }));
    const CELLS = 9;
    const R = 4.2; // 弧的半徑
    const TOP = 7.2; // 傘頂離腳底多高
    const cell = new BoxGeometry(0.98, 0.32, 2.7);
    const anchors = [];
    for (let i = 0; i < CELLS; i++) {
      const a = (i / (CELLS - 1) - 0.5) * 1.9; // 左右 ±54 度
      const mesh = new Mesh(cell, mats[i % 3]);
      mesh.position.set(Math.sin(a) * R, TOP - R + Math.cos(a) * R, 0);
      mesh.rotation.z = -a;
      mesh.castShadow = true;
      group.add(mesh);
      for (const dz of [-1.1, 1.1]) anchors.push([mesh.position.x - Math.sin(a) * 0.16, mesh.position.y - Math.cos(a) * 0.16, dz]);
    }
    // 傘繩：每一格的下緣拉到肩膀兩邊
    const pts = [];
    for (const [x, y, z] of anchors) pts.push(x, y, z, x < 0 ? -0.22 : 0.22, 1.75, 0);
    const lines = new BufferGeometry();
    lines.setAttribute('position', new Float32BufferAttribute(pts, 3));
    group.add(new LineSegments(lines, new LineBasicMaterial({ color: '#2b2b2b', transparent: true, opacity: 0.7 })));
    group.visible = false;
    this.game.scene.add(group);
    this.chute = group;
  }

  _updatePanel(dt, height) {
    this._panelTimer -= dt;
    if (this._panelTimer > 0) return;
    this._panelTimer = 0.1;
    const kmh = Math.round(Math.hypot(this.vx, this.vy, this.vz) * 3.6);
    const free = this.state === 'free';
    const tip = free ? (this.game.touchMode ? '點「開傘」打開降落傘' : '空白鍵／F 打開降落傘') : this.game.touchMode ? '搖桿左右 轉彎・上 加速・下 煞車' : 'A/D 轉彎・W 加速下降・S 煞車';
    const state = free ? (height < WARN_HEIGHT ? '⚠ 太低了！快開傘' : '自由落體') : this.open < 1 ? '降落傘打開中…' : '降落傘';
    this.panel.innerHTML = `<b>跳傘</b><span>高度 ${Math.max(0, Math.round(height))} 公尺</span><span>時速 ${kmh} 公里</span><em>${state}</em><small>${tip}</small>`;
    this.panel.classList.toggle('warn', free && height < WARN_HEIGHT);
  }
}

function easeOut(t) {
  return 1 - (1 - t) * (1 - t);
}
