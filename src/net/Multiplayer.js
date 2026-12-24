import { swimStateAt } from '../player/Swimming.js'; // [游泳]
import { CanvasTexture, Group, Matrix4, Mesh, Quaternion, Sprite, SpriteMaterial, Vector3 } from 'three';
import { CharacterModel } from '../player/CharacterModel.js';
import { CAR_TYPES } from '../vehicles/carTypes.js';
import { createVehicleMaterials, getVehicleModel, getWheelGeometry } from '../vehicles/VehicleModel.js';
import { lookColors } from '../game/Outfits.js';
import { damp } from '../utils/math.js';
import { makeWeaponModel } from '../weapons/WeaponModels.js';
import { WEAPON } from '../weapons/weaponDefs.js';
import { seatLabel, seatsFor } from '../vehicles/Seats.js';
import { Signal } from './Signal.js';
import { RemotePolice } from './RemotePolice.js';
import { RemoteCars, buildShadowCar } from './RemoteCars.js';
import { SharedTraffic } from './SharedTraffic.js';
import { Track } from './Track.js';
import { DRIVING, RIDING, SEATED, STAND, applyPose } from '../player/Poses.js';
import { seatEye } from '../vehicles/Seats.js';
import { SharedPlanes, seatAvatarInPlane } from './SharedPlanes.js'; // [副駕駛] 別人開的飛機、坐副駕駛
import './net.css';

/**
 * [多人連線] 建立世界、輸入世界代碼加入（第一版）。
 *
 * - 建立世界的人是「房主」：其他人都直接連到房主的瀏覽器（WebRTC），房主再把每個人的位置轉給大家。
 * - 看得到別人走路、開車、穿的衣服、手上的武器；可以打字聊天；時間和天氣跟著房主。
 * - 別人開的車：我這邊城市裡「同一台」停著的車會藏起來（不會疊兩台）；走到他的車旁邊按 F 可以坐上去。
 * - 武器打得到別的玩家（血是被打的人自己那邊扣）。
 * - 警察：誰被通緝，追他的警察由他自己的遊戲控制，位置傳給大家（RemotePolice.js），大家看得到同一批警察；
 *   沒犯罪的人不會被追（通緝星星是每個人自己的），名字旁邊顯示他的通緝星星。
 * - 路上的 NPC 車流、行人、警察、任務、錢還是每個人自己的（之後的版本再同步）。
 * - 房主關掉遊戲（或離開），世界就結束了。
 * - 網路斷一下（換基地台、Wi-Fi 不穩、手機切出去）：不會離開世界，自動重新連線，房主幫他留位子（REJOIN_TIME）。
 * - 網路塞車時先不送會過期的東西（位置、車流），不讓瀏覽器把連線塞爆關掉。
 * - 有些網路（例如部分行動網路）不允許瀏覽器直接連線，會連不上：換 Wi-Fi 再試。
 */

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS = 6;
const SEND_RATE = 1 / 10;
const CAR_SEND_RATE = 1 / 20; // 開車時傳快一點，別人看起來才順
const REJOIN_TIME = 75000; // 斷線後幾毫秒內重新連上都算沒離開
const LOST_AFTER = 5000; // 瀏覽器說「斷斷續續」超過這麼久：不等了，直接重新連
const DIAL_TIME = 12000; // 重新連線一次最多等多久
/** 塞車時可以不送的東西（馬上就會有新的）：還沒送出去的資料超過這麼多 bytes 就先跳過 */
const SKIP_OVER = { s: 48000, traffic: 24000, cops: 48000, cars: 96000, env: 96000 };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const COP_RATE = 0.15; // 自己的警察多久傳一次
const ENV_RATE = 4;
const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }, { urls: 'stun:global.stun.twilio.com:3478' }];
const NAME_KEY = 'gocity.netName';
const worldId = (code) => `gocity-world-${code.toLowerCase()}`;
/** 公開伺服器只轉送長得像 PeerJS 的 CANDIDATE 訊息（要有 candidate、type、connectionId），邀請和回覆包在裡面 */
const wrap = (kind, sdp) => ({ candidate: { candidate: '' }, type: 'data', connectionId: 'gocity', kind, sdp });
const PLAYER_COLOR = '#ff5fa2'; // 地圖上別的玩家的顏色
const RIDE_REACH = 4.5; // 離別人的車多近可以按 F 坐上去
const _fxA = new Vector3();
const _fxB = new Vector3();
const num = (v) => Number.isFinite(v) ? v : 0;
const CARS_RATE = 2; // 自己停著的車多久傳一次
const _seatV = new Vector3();
const _seatQ = new Quaternion();
const _seatEye = [0, 0, 0];
const _up = new Vector3(0, 1, 0);
const _one = new Vector3(1, 1, 1);

/** 這個座位上的人腳底的位置（車身座標，和 Boarding.js 一樣）；沒有駕駛艙資料的車回傳 null */
function seatRoot(model, spec, seat) {
  const cabin = model?.cabin;
  if (spec?.kind === 'scooter') return seat === 'driver' ? [0, 0.47, 0.3] : cabin ? [0, cabin.eye[1] - 1.18, cabin.eye[2] + 0.42] : [0, 0.5, 0.75];
  if (!cabin?.eye) return null;
  seatEye({ model, spec }, seat, _seatEye);
  const x = seat === 'rear' && spec.kind !== 'bus' ? -Math.abs(cabin.eye[0]) : _seatEye[0];
  return [x, _seatEye[1] - 1.255, _seatEye[2] - 0.02];
}
const randomId = (n = 8) => Array.from({ length: n }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');

/** 等瀏覽器找好「怎麼連到我」的資料（最多等 3 秒） */
function gathered(pc) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

/** 和另一台瀏覽器之間的一條直接連線 */
class Link {
  constructor(remote, { onMessage, onOpen, onClose }) {
    this.remote = remote; // 對方在介紹人那裡的代號
    this.pc = new RTCPeerConnection({ iceServers: ICE });
    this.channel = null;
    this.player = null; // 房主：這條線上是哪位玩家
    this._events = { onMessage, onOpen, onClose };
    this.closed = false;
    this.fast = null; // 位置用的通道：掉了就算了，不用等重送（才不會一卡一卡）
    this.bye = false; // 對方是自己離開的（不是斷線）
    this.pc.addEventListener('connectionstatechange', () => {
      const state = this.pc.connectionState;
      clearTimeout(this._lostTimer);
      if (state === 'failed' || state === 'closed') this.close();
      else if (state === 'disconnected') this._lostTimer = setTimeout(() => this.close(), LOST_AFTER);
    });
    this.pc.addEventListener('datachannel', (event) => (event.channel.label === 'fast' ? this._useFast(event.channel) : this._use(event.channel)));
  }

  _useFast(channel) {
    this.fast = channel;
    channel.onmessage = (event) => this._receive(event);
  }

  /** 加入的人：房主也是新版時，多開一條送位置的通道 */
  openFast() {
    if (!this.fast && !this.closed) this._useFast(this.pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 }));
  }

  _receive(event) {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }
    this._events.onMessage?.(this, data);
  }

  _use(channel) {
    this.channel = channel;
    channel.onopen = () => this._events.onOpen?.(this);
    channel.onclose = () => this.close();
    channel.onmessage = (event) => this._receive(event);
  }

  /** 加入的人：開一條資料通道，產生邀請 */
  async offer() {
    this._use(this.pc.createDataChannel('game'));
    await this.pc.setLocalDescription(await this.pc.createOffer());
    await gathered(this.pc);
    return this.pc.localDescription.toJSON();
  }

  /** 房主：收到邀請，回覆 */
  async answer(offer) {
    await this.pc.setRemoteDescription(offer);
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    await gathered(this.pc);
    return this.pc.localDescription.toJSON();
  }

  accept(answer) {
    return this.pc.setRemoteDescription(answer);
  }

  get open() {
    return this.channel?.readyState === 'open';
  }

  /** kind：data 已經是文字時，告訴我是哪一種（塞車時可不可以跳過） */
  send(data, kind = data?.t) {
    if (!this.open) return;
    const channel = kind === 's' && this.fast?.readyState === 'open' ? this.fast : this.channel;
    if (channel.bufferedAmount > (SKIP_OVER[kind] ?? Infinity)) return;
    try {
      channel.send(typeof data === 'string' ? data : JSON.stringify(data));
    } catch {
      // 剛好斷線或塞滿了：這一則不送
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this._lostTimer);
    try {
      this.channel?.close();
      this.pc.close();
    } catch {
      // 已經關了
    }
    this._events.onClose?.(this);
  }
}

let materials = null;

/** 頭上的名字 */
function nameTag(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.font = 'bold 30px sans-serif';
  const w = Math.min(248, ctx.measureText(text).width + 28);
  ctx.fillStyle = 'rgba(12, 16, 28, 0.72)';
  ctx.beginPath();
  ctx.roundRect((256 - w) / 2, 10, w, 44, 22);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 33, 236);
  const sprite = new Sprite(new SpriteMaterial({ map: new CanvasTexture(canvas), depthTest: false, transparent: true }));
  sprite.scale.set(1.6, 0.4, 1);
  sprite.renderOrder = 10;
  return sprite;
}

/** 別的玩家在我的畫面上：走路時是人，開車時是一台車（影子，撞不到） */
class Avatar {
  constructor(scene, info) {
    this.scene = scene;
    this.id = info.id;
    this.name = info.name;
    this.character = new CharacterModel({ colors: info.look ?? null });
    this.character.root.visible = false;
    scene.add(this.character.root);
    this.fake = { position: new Vector3(), velocity: new Vector3(), moveDirection: new Vector3(), hasMoveInput: false, onGround: true };
    this.target = new Vector3();
    this.tag = nameTag(info.name);
    scene.add(this.tag);
    this.tag.visible = false;
    this.car = null;
    this.carKey = '';
    this.track = new Track(); // 他的車最近的位置（平滑播放）
    this.state = null;
    this.seen = 0;
    this.weaponId = '';
    this.weapon = null;
    this.swing = 0;
  }

  /** 手上的武器（和自己拿武器時一樣掛在右手前臂上） */
  _useWeapon(id) {
    const want = WEAPON[id] ? id : '';
    if (want === this.weaponId) return;
    this.weaponId = want;
    this.weapon?.removeFromParent();
    this.weapon = null;
    if (!want) return;
    const holder = new Group();
    holder.position.set(0, -0.285, -0.02);
    holder.rotation.x = -Math.PI / 2;
    holder.add(makeWeaponModel(want));
    this.character.rightArm.elbow.add(holder);
    this.weapon = holder;
  }

  /** 拿槍：雙手舉槍瞄準；近戰：手握在前面，揮的時候由上往下 */
  _poseWeapon(dt) {
    const ch = this.character;
    const R = ch.rightArm;
    const L = ch.leftArm;
    const lean = ch.torso.rotation.x;
    this.swing = Math.max(0, this.swing - dt / 0.36);
    if (WEAPON[this.weaponId]?.kind === 'gun') {
      const yaw = this.state.yaw ?? 0;
      ch._facing = yaw;
      ch.root.rotation.y = yaw;
      const up = Math.PI / 2 + (this.state.pt ?? 0) - lean;
      R.shoulder.rotation.set(up, 0, 0.12);
      R.elbow.rotation.x = 0.05;
      L.shoulder.rotation.set(up - 0.12, 0, 0.55);
      L.elbow.rotation.x = 0.45;
    } else {
      const s = this.swing;
      const lerp = (a, b, t) => a + (b - a) * t;
      const swing = s > 0 ? (s > 0.55 ? lerp(0.6, 2.5, (1 - s) / 0.45) : lerp(2.5, 0.9, (0.55 - s) / 0.55)) : 0.55;
      const elbow = s > 0 ? (s > 0.55 ? 1.6 : lerp(1.6, 0.3, (0.55 - s) / 0.55)) : 1.1;
      R.shoulder.rotation.set(swing - lean * 0.5, 0, 0.18);
      R.elbow.rotation.x = elbow;
    }
  }

  setLook(look) {
    this.character.setColors(look ?? null);
  }

  /** 頭上的名字（被通緝時後面加上星星） */
  retag() {
    const old = this.tag;
    const stars = this.stars ?? 0;
    this.tag = nameTag(stars > 0 ? `${this.name} ${'★'.repeat(Math.min(5, stars))}` : this.name);
    this.tag.visible = old.visible;
    this.tag.position.copy(old.position);
    this.scene.add(this.tag);
    this.scene.remove(old);
    old.material.map.dispose();
    old.material.dispose();
  }

  /** 收到他的最新位置 */
  receive(s) {
    const first = !this.state || this.state.m !== s.m || (s.m === 'car' && this.state.k !== s.k);
    const stars = Math.max(0, Math.min(5, Number(s.st) || 0));
    if (stars !== (this.stars ?? 0)) {
      this.stars = stars;
      this.retag();
    }
    this.state = s;
    this.seen = performance.now();
    if (s.m === 'foot') {
      this.target.set(s.x, s.y, s.z);
      if (first) {
        this.fake.position.copy(this.target);
        this.character.setFacing(s.yaw ?? 0);
      }
      this.fake.velocity.set(s.vx ?? 0, 0, s.vz ?? 0);
      this._useWeapon(s.w);
    } else if (s.m === 'car') {
      this._useCar(s.type, s.color, s.pc === 1);
      if (first) {
        this.track.reset();
        this._place(s.x, s.y, s.z, s.yaw);
      }
      this.track.push(s, this.seen);
    }
  }

  /** cop：他開的是警車（車頂警示燈、「警察」字樣跟著車子走） */
  _useCar(type, color, cop = false) {
    const key = `${type}|${color}|${cop ? 1 : 0}`;
    if (key === this.carKey) return;
    this._dropCar();
    this.carKey = key;
    const shadow = buildShadowCar(type, color, cop);
    this._paint = shadow.paint;
    this.carModel = shadow.model;
    this.carHeight = shadow.height;
    this.car = shadow.group;
    this._shadow = shadow;
    this.carAt = new Vector3();
    this.scene.add(shadow.group);
  }

  /** 影子車擺到 (x, y, z)；超跑的模型用世界座標，所以位置另外記在 carAt */
  _place(x, y, z, yaw) {
    this.carAt.set(x, y, z);
    this.carYaw = yaw;
    this._shadow.place(x, y, z, yaw);
  }

  /** 坐在車上（給別人看）：matrix 是車身的位置和方向，model／spec 用來找座位 */
  seatIn(matrix, model, spec, seat) {
    const ch = this.character;
    this._rig ??= {
      hips: [ch.leftLeg.hip, ch.rightLeg.hip],
      knees: [ch.leftLeg.knee, ch.rightLeg.knee],
      shoulders: [ch.leftArm.shoulder, ch.rightArm.shoulder],
      elbows: [ch.leftArm.elbow, ch.rightArm.elbow],
      body: ch.body,
      torso: ch.torso,
    };
    const root = seatRoot(model, spec, seat);
    if (!root) return;
    _seatV.fromArray(root).applyMatrix4(matrix);
    ch.root.position.copy(_seatV);
    _seatQ.setFromRotationMatrix(matrix);
    ch.root.quaternion.copy(_seatQ);
    applyPose(this._rig, spec.kind === 'scooter' ? RIDING : seat === 'driver' ? DRIVING : SEATED);
    ch.root.visible = true;
    this.weapon && (this.weapon.visible = false);
    this.seated = true;
  }

  /** [副駕駛] 坐在飛機駕駛艙的座位上 */
  seatPlane(matrix, seat, pose) {
    seatAvatarInPlane(this, matrix, seat, pose);
  }

  /** 下車：姿勢換回站著 */
  unseat() {
    if (!this.seated) return;
    this.seated = false;
    if (this._rig) applyPose(this._rig, STAND);
    this.character.root.quaternion.identity();
    if (this.weapon) this.weapon.visible = true;
  }

  _dropCar() {
    if (!this.car) return;
    this.scene.remove(this.car);
    this._paint?.dispose();
    this._shadow?.skin?.dispose();
    this.car = null;
    this.carKey = '';
  }

  /** 他的車這一格該在哪裡（now：Multiplayer.frameNow） */
  carPose(now) {
    return this.state?.m === 'car' ? this.track.sample(now) : null;
  }

  update(dt, now) {
    const s = this.state;
    const stale = performance.now() - this.seen > 6000; // 6 秒沒消息就先藏起來
    const foot = s?.m === 'foot' && !stale;
    const driving = s?.m === 'car' && !stale && this.car;
    this.character.root.visible = foot;
    if (this.car) this.car.visible = Boolean(driving);
    this.tag.visible = foot || Boolean(driving);
    if (foot) {
      const p = this.fake.position;
      if (p.distanceToSquared(this.target) > 400) p.copy(this.target); // 距離太遠（傳送、重生）就直接跳過去
      p.x = damp(p.x, this.target.x, 10, dt);
      p.y = damp(p.y, this.target.y, 10, dt);
      p.z = damp(p.z, this.target.z, 10, dt);
      const v = this.fake.velocity;
      const speed = Math.hypot(v.x, v.z);
      this.fake.hasMoveInput = speed > 0.3;
      if (speed > 0.3) this.fake.moveDirection.set(v.x / speed, 0, v.z / speed);
      else this.character.setFacing(s.yaw ?? 0);
      this.fake.swim = swimStateAt(this.water, p, this.fake.hasMoveInput); // [游泳] 他在水裡：做游泳的動作
      this.character.update(dt, this.fake);
      this.effects?.trail(dt, this.fake, this.character.root.rotation.y);
      if (this.weaponId) this._poseWeapon(dt);
      this.tag.position.set(p.x, p.y + 2.15, p.z);
    } else if (driving) {
      const c = this.carAt;
      const t = this.carPose(now);
      if (t) this._place(t.x, t.y, t.z, t.yaw);
      this.tag.position.set(c.x, c.y + this.carHeight, c.z);
    }
  }

  /** 現在在哪裡（導航用） */
  get where() {
    const s = this.state;
    if (!s || s.m === 'none') return null;
    return { x: s.x, z: s.z };
  }

  dispose() {
    this._dropCar();
    this.scene.remove(this.character.root);
    this.scene.remove(this.tag);
    this.tag.material.map.dispose();
    this.tag.material.dispose();
    this.character.dispose?.();
  }
}

export class Multiplayer {
  constructor(game) {
    this.game = game;
    this.role = null; // null 沒連線｜'host' 房主｜'guest' 加入的人
    this.code = '';
    this.busy = false;
    this.status = '';
    this.id = randomId(6);
    this.name = localStorage.getItem(NAME_KEY) || `玩家${Math.floor(100 + Math.random() * 900)}`;
    this.players = new Map(); // id → { id, name, look, avatar }
    this.chat = []; // { name, text, mine }
    this.signal = null;
    this.links = new Map(); // 房主：對方代號 → Link
    this.link = null; // 加入的人：連到房主的那條
    this._sendTimer = 0;
    this._envTimer = 0;
    this.noWeapons = false; // 房主設定「禁止武器」：這個世界裡誰都不能拿武器
    this.riding = null; // 坐在別的玩家的車上：{ id, car, seat, borrowed }
    this.shared = new SharedTraffic(this); // 靠近的玩家看到同一批路上的車和路人
    this.planes = new SharedPlanes(this); // [副駕駛] 別人開的飛機（影子飛機）、坐副駕駛
    this.rideNear = null; // 旁邊可以坐的別人的車（畫面提示「F 坐 ○○ 的車」）
    this.onChange = null; // 手機 App 重畫
    this.key = randomId(16); // 重新連線時證明是同一個人（只給房主）
    this.reconnecting = false; // 加入的人：斷線了，正在重新連
    this.away = new Map(); // 房主：斷線中的人 id → 計時器（時間到才算離開）
    // 分頁被蓋住時瀏覽器不跑畫面：每秒還是告訴大家我在哪裡，才不會從別人的畫面上消失
    setInterval(() => {
      if (this.connected && document.hidden) this._broadcast({ ...this._myState(), bg: 1 });
    }, 1000);
    // 關掉網頁：馬上告訴大家（不然大家會以為是斷線，一直等）
    window.addEventListener('pagehide', (event) => {
      if (event.persisted || !this.connected) return;
      this._broadcast(this.role === 'host' ? { t: 'end' } : { t: 'bye', id: this.id });
    });
  }

  /** 這一格的時間（毫秒，和 performance.now() 同一個起點）：同一格裡都一樣，格和格之間剛好差 dt */
  get frameNow() {
    const now = performance.now();
    const elapsed = (this.game.timer?.getElapsed() ?? 0) * 1000;
    if (this._clockBase === undefined || Math.abs(elapsed + this._clockBase - now) > 60 || elapsed + this._clockBase > now) this._clockBase = now - elapsed;
    return elapsed + this._clockBase;
  }

  get connected() {
    return this.role !== null;
  }

  setName(name) {
    const clean = String(name ?? '').trim().slice(0, 12);
    if (!clean) return;
    this.name = clean;
    localStorage.setItem(NAME_KEY, clean);
    this._broadcast({ t: 'rename', id: this.id, name: clean });
    this._changed();
  }

  // ---------- 建立、加入、離開 ----------

  /** 建立世界：拿到一組 6 碼的世界代碼 */
  async host() {
    if (this.connected || this.busy) return false;
    this.busy = true;
    this._setStatus('正在建立世界…');
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = randomId(6);
      const signal = new Signal(worldId(code), (m) => this._onSignalHost(m), { keep: true }); // 介紹人斷線會自己連回去：代碼一直有效
      try {
        await signal.open();
        this.signal = signal;
        this.code = code;
        this.role = 'host';
        this.busy = false;
        this._setStatus('');
        this.game.hud.showToast(`世界建立好了！世界代碼：${code}`, 4000);
        return true;
      } catch (error) {
        if (error.code !== 'taken') {
          this.busy = false;
          this._setStatus(`建立失敗：${error.message}（檢查網路後再試一次）`);
          return false;
        }
      }
    }
    this.busy = false;
    this._setStatus('建立失敗，請再試一次');
    return false;
  }

  /** 輸入世界代碼加入 */
  async join(input) {
    const code = String(input ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 6) {
      this._setStatus('世界代碼是 6 個英文字母或數字');
      return false;
    }
    if (this.connected || this.busy) return false;
    this.busy = true;
    this._setStatus(`正在連到世界 ${code}…`);
    const signal = new Signal(`gocity-p-${randomId(10).toLowerCase()}`, (m) => this._onSignalGuest(m));
    try {
      await signal.open();
    } catch (error) {
      this.busy = false;
      this._setStatus(`連不上：${error.message}`);
      return false;
    }
    this.signal = signal;
    const link = new Link(worldId(code), {
      onOpen: () => link.send(this._hello()),
      onMessage: (_, data) => this._onGuestMessage(data),
      onClose: () => this._lostHost(),
    });
    this.link = link;
    this.code = code;
    try {
      const offer = await link.offer();
      signal.send({ type: 'CANDIDATE', dst: worldId(code), payload: wrap('offer', offer) });
    } catch {
      this._failJoin('瀏覽器不支援直接連線');
      return false;
    }
    // 10 秒內沒連上：代碼錯了，或房主已經離開，或網路不允許直接連線
    this._joinTimer = setTimeout(() => {
      if (this.role !== 'guest') this._failJoin('找不到這個世界（代碼錯了、房主已經離開，或這個網路不允許直接連線，可以換 Wi-Fi 試試）');
    }, 15000);
    return true;
  }

  _hello() {
    return { t: 'hello', id: this.id, key: this.key, name: this.name, look: this._look() };
  }

  /** 加入的人：斷線了，留在世界裡，一直試到連上或超過 REJOIN_TIME */
  async _reconnect() {
    if (this.reconnecting) return;
    const run = (this.reconnecting = {});
    const until = performance.now() + REJOIN_TIME;
    this.link = null;
    this._setStatus('連線斷了，正在重新連線…');
    this.game.hud.showToast('連線斷了，正在重新連線…', 4000);
    while (this.reconnecting === run && performance.now() < until) {
      if (await this._dial(run)) return;
      if (this.reconnecting === run) await pause(1500);
    }
    if (this.reconnecting === run) this.leave('和世界的連線中斷了，重新連線沒有成功');
  }

  /** 重新連到房主一次。回傳有沒有連上（收到 welcome） */
  _dial(run) {
    return new Promise((resolve) => {
      const target = worldId(this.code);
      let signal = null;
      let link = null;
      let over = false;
      const finish = (ok) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        signal?.close();
        if (!ok && link) {
          link._events.onClose = null;
          link.close();
        }
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), DIAL_TIME);
      const alive = () => !over && this.reconnecting === run;
      signal = new Signal(`gocity-p-${randomId(10).toLowerCase()}`, (m) => {
        if (m.type === 'CANDIDATE' && m.payload?.kind === 'answer' && link && m.src === target) link.accept(m.payload.sdp).catch(() => finish(false));
        else if (m.type === 'EXPIRE' || m.type === 'ERROR') finish(false);
      });
      (async () => {
        await signal.open();
        if (!alive()) return finish(false);
        link = new Link(target, {
          onOpen: () => link.send(this._hello()),
          onMessage: (_, data) => {
            if (!over && data.t === 'welcome') {
              if (!alive()) return finish(false);
              link._events.onClose = () => this._lostHost();
              this.link = link;
              this.reconnecting = false;
              finish(true);
            }
            if (this.link === link) this._onGuestMessage(data);
            else if (data.t === 'full') finish(false);
          },
          onClose: () => finish(false),
        });
        const offer = await link.offer();
        if (!alive()) return finish(false);
        signal.send({ type: 'CANDIDATE', dst: target, payload: wrap('offer', offer) });
        return null;
      })().catch(() => finish(false));
    });
  }

  _failJoin(message) {
    clearTimeout(this._joinTimer);
    this.busy = false;
    const link = this.link;
    this.link = null;
    link?._events && (link._events.onClose = null);
    link?.close();
    this.signal?.close();
    this.signal = null;
    this.code = '';
    this._setStatus(message);
  }

  /** 離開世界（房主離開 = 世界結束） */
  leave(message = '已經離開世界') {
    if (!this.connected && !this.busy) return;
    clearTimeout(this._joinTimer);
    this.reconnecting = false;
    for (const timer of this.away.values()) clearTimeout(timer);
    this.away.clear();
    if (this.role === 'host') this._broadcast({ t: 'end' });
    else this.link?.send({ t: 'bye', id: this.id });
    const links = [...this.links.values(), this.link].filter(Boolean);
    this.links.clear();
    this.link = null;
    for (const link of links) {
      link._events.onClose = null;
      setTimeout(() => link.close(), 300); // 等「我離開了」送出去再關
    }
    this.signal?.close();
    this.signal = null;
    if (this.riding) this._stopRide('');
    for (const p of this.players.values()) {
      p.avatar?.dispose();
      p.police?.clear();
      p.cars?.clear();
    }
    this.planes.clear(); // [副駕駛]
    this.players.clear();
    this.shared.clear();
    this._hideTakenCars(true);
    this.rideNear = null;
    if (this.game.minimap) this.game.minimap.players = [];
    this.role = null;
    this.noWeapons = false;
    this.busy = false;
    this.code = '';
    this._setStatus('');
    this.game.hud.showToast(message, 2600);
  }

  // ---------- 房主 ----------

  async _onSignalHost(m) {
    if (m.type !== 'CANDIDATE' || m.payload?.kind !== 'offer' || !m.src || !m.payload?.sdp) return;
    if (this.links.has(m.src)) return;
    const link = new Link(m.src, {
      onMessage: (l, data) => this._onHostMessage(l, data),
      onClose: (l) => this._dropLink(l),
    });
    this.links.set(m.src, link);
    try {
      const answer = await link.answer(m.payload.sdp);
      this.signal?.send({ type: 'CANDIDATE', dst: m.src, payload: wrap('answer', answer) });
    } catch {
      link.close();
    }
  }

  _onHostMessage(link, data) {
    if (data.t === 'hello') {
      const id = String(data.id).slice(0, 12);
      const old = this.players.get(id);
      const back = Boolean(old && old.key && old.key === data.key); // 斷線的人回來了
      if ((old && !back) || (!old && this.players.size + 1 >= MAX_PLAYERS)) {
        link.send({ t: 'full' });
        setTimeout(() => link.close(), 500);
        return;
      }
      const info = { id, name: String(data.name ?? '玩家').slice(0, 12), look: data.look ?? null };
      if (back) {
        const before = this._linkOf(id); // 舊的那條線（可能還沒發現斷了）
        if (before) {
          before.player = null;
          before.close();
        }
        clearTimeout(this.away.get(id));
        this.away.delete(id);
      }
      link.player = info.id;
      const others = [{ id: this.id, name: this.name, look: this._look() }, ...[...this.players.values()].filter((p) => p.id !== id).map(({ id, name, look }) => ({ id, name, look }))];
      link.send({ t: 'welcome', players: others, env: this._env(), noWeapons: this.noWeapons, fast: 1 });
      this._carsTimer = 0.5; // 新來的人也要看到大家停著的車
      if (back) {
        this._applyInfo({ t: 'look', id, look: info.look });
        this._broadcast({ t: 'look', id, look: info.look }, link);
        this.shared.followersChanged();
        this._system(`${info.name} 重新連上了`);
        return;
      }
      this._addPlayer(info);
      this.players.get(id).key = typeof data.key === 'string' ? data.key : null;
      this._broadcast({ t: 'join', ...info }, link);
      this._system(`${info.name} 加入了世界`);
      return;
    }
    if (!link.player || data.id !== link.player) return;
    if (data.t === 's') {
      this._onState(data);
      this._broadcast(data, link);
    } else if (data.t === 'chat') {
      const text = String(data.text ?? '').slice(0, 120);
      if (!text) return;
      const name = this.players.get(data.id)?.name ?? '玩家';
      this._showChat(name, text);
      this._broadcast({ t: 'chat', id: data.id, name, text }, link);
    } else if (data.t === 'look' || data.t === 'rename') {
      this._applyInfo(data);
      this._broadcast(data, link);
    } else if (data.t === 'fx') {
      this._onFx(data);
      this._broadcast(data, link);
    } else if (data.t === 'cops') {
      this._onCops(data);
      this._broadcast(data, link);
    } else if (data.t === 'cars') {
      this._onCars(data);
      this._broadcast(data, link);
    } else if (data.t === 'traffic') {
      this.shared.receive(data);
      this._broadcast(data, link);
    } else if (data.t === 'hit') {
      if (data.to === this.id) this._onHit(data);
      else this._linkOf(data.to)?.send(data);
    } else if (data.t === 'psw') {
      // [副駕駛] 副駕駛幫機長按開關
      if (data.to === this.id) this.planes.onSwitch(data);
      else this._linkOf(data.to)?.send(data);
    } else if (data.t === 'bye') {
      link.bye = true;
      link.close();
    }
  }

  _dropLink(link) {
    this.links.delete(link.remote);
    if (!link.player) return;
    const id = link.player;
    const p = this.players.get(id);
    if (!p) return;
    if (link.bye || !p.key) return this._playerLeft(id);
    // 不是自己離開的：幫他留位子，等他重新連線
    clearTimeout(this.away.get(id));
    this.away.set(id, setTimeout(() => this._playerLeft(id), REJOIN_TIME + 5000));
    this._system(`${p.name} 斷線了，正在等他重新連線`);
  }

  _playerLeft(id) {
    clearTimeout(this.away.get(id));
    this.away.delete(id);
    const p = this.players.get(id);
    if (!p) return;
    this._removePlayer(id);
    this._broadcast({ t: 'left', id });
    this._system(`${p.name} 離開了世界`);
  }

  _env() {
    const w = this.game.weather;
    // 房主跟著台北現在的天氣：雲量、雨量、氣溫也一起傳（大家看到一樣亮、一樣的雲）
    return { hour: this.game.dayNight.hour, weather: w.state, live: w._live ? { ...w._live, state: w.state } : null };
  }

  // ---------- 加入的人 ----------

  async _onSignalGuest(m) {
    if (m.type === 'CANDIDATE' && m.payload?.kind === 'answer' && this.link && m.src === this.link.remote) {
      try {
        await this.link.accept(m.payload.sdp);
      } catch {
        this._failJoin('連線失敗，請再試一次');
      }
    } else if (m.type === 'EXPIRE' || (m.type === 'ERROR' && this.role !== 'guest')) {
      this._failJoin('找不到這個世界：檢查代碼是不是打錯了，或房主已經離開');
    }
  }

  _onGuestMessage(data) {
    if (data.t === 'welcome') {
      clearTimeout(this._joinTimer);
      const back = this.role === 'guest'; // 重新連上的
      this.noWeapons = Boolean(data.noWeapons);
      this.role = 'guest';
      this.busy = false;
      this.signal?.close(); // 連上了就不用介紹人
      this.signal = null;
      if (data.fast) this.link?.openFast();
      if (back) {
        // 斷線時離開的人
        const here = new Set((data.players ?? []).map((p) => p.id));
        for (const id of [...this.players.keys()]) if (!here.has(id)) this._removePlayer(id);
        this._carsTimer = 0;
      }
      for (const info of data.players ?? []) this._addPlayer(info);
      this._applyEnv(data.env);
      this._setStatus('');
      this._system(back ? '重新連上了！' : `加入了世界 ${this.code}！`);
      return;
    }
    if (data.t === 'full') {
      this._failJoin('這個世界已經滿了（最多 6 個人）');
      return;
    }
    if (this.role !== 'guest') return;
    if (data.t === 's') this._onState(data);
    else if (data.t === 'join') {
      this._addPlayer(data);
      this._system(`${data.name} 加入了世界`);
    } else if (data.t === 'left') {
      const p = this.players.get(data.id);
      this._removePlayer(data.id);
      if (p) this._system(`${p.name} 離開了世界`);
    } else if (data.t === 'chat') this._showChat(String(data.name ?? '玩家'), String(data.text ?? '').slice(0, 120));
    else if (data.t === 'env') this._applyEnv(data);
    else if (data.t === 'look' || data.t === 'rename') this._applyInfo(data);
    else if (data.t === 'fx') this._onFx(data);
    else if (data.t === 'cops') this._onCops(data);
    else if (data.t === 'cars') this._onCars(data);
    else if (data.t === 'traffic') this.shared.receive(data);
    else if (data.t === 'rules') this._applyRules(data);
    else if (data.t === 'hit' && data.to === this.id) this._onHit(data);
    else if (data.t === 'psw' && data.to === this.id) this.planes.onSwitch(data); // [副駕駛]
    else if (data.t === 'end') {
      this.link._events.onClose = null;
      this.leave('房主結束了這個世界');
    }
  }

  _lostHost() {
    if (this.role === 'guest') this._reconnect();
    else if (this.busy) this._failJoin('連線失敗：這個網路可能不允許直接連線，換 Wi-Fi 試試');
  }

  /** 時間和天氣跟著房主（離開世界後按 Y 可以換回台北現在的時間和天氣） */
  _applyEnv(env) {
    if (!env) return;
    const g = this.game;
    g.sync.time = false;
    g.sync.weather = false;
    const live = env.live;
    if (live && typeof live === 'object' && Number.isFinite(live.overcast)) {
      const now = g.weather._live;
      const same = now && now.label === live.label && Math.abs(now.temperature - live.temperature) < 0.1 && Math.abs(now.overcast - live.overcast) < 0.01;
      if (!same) g.weather.setLive({ label: String(live.label ?? ''), overcast: +live.overcast || 0, rain: +live.rain || 0, wind: +live.wind || 0, thunder: Boolean(live.thunder), temperature: +live.temperature || 20, state: live.state ?? env.weather });
    } else g.weather.clearLive?.();
    if (Number.isFinite(env.hour)) {
      let d = env.hour - g.dayNight.hour;
      d = ((d + 36) % 24) - 12;
      if (Math.abs(d) > 0.05) g.dayNight.setHour(env.hour);
    }
    if (!live && env.weather && g.weather.state !== env.weather) g.weather.set(env.weather, false);
  }

  // ---------- 玩家、聊天 ----------

  _addPlayer(info) {
    if (!info?.id || info.id === this.id || this.players.has(info.id)) return;
    this._carsTimer = Math.min(this._carsTimer ?? 0, 0.5);
    const avatar = new Avatar(this.game.scene, info);
    avatar.water = this.game.water; // [游泳]
    avatar.effects = this.game.waterEffects;
    this.players.set(info.id, { id: info.id, name: info.name, look: info.look ?? null, avatar });
    this._changed();
  }

  _removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    p.avatar.dispose();
    p.police?.clear();
    p.cars?.clear();
    this.players.delete(id);
    this._changed();
  }

  _applyInfo(data) {
    const p = this.players.get(data.id);
    if (!p) return;
    if (data.t === 'look') {
      p.look = data.look ?? null;
      p.avatar.setLook(p.look);
    } else if (data.name) {
      p.name = String(data.name).slice(0, 12);
      p.avatar.name = p.name;
      p.avatar.retag();
    }
    this._changed();
  }

  say(text) {
    const clean = String(text ?? '').trim().slice(0, 120);
    if (!clean || !this.connected) return false;
    this.chat.push({ name: this.name, text: clean, mine: true });
    if (this.chat.length > 40) this.chat.shift();
    this._broadcast({ t: 'chat', id: this.id, name: this.name, text: clean });
    this._changed();
    return true;
  }

  _showChat(name, text) {
    if (!text) return;
    this.chat.push({ name, text });
    if (this.chat.length > 40) this.chat.shift();
    this.game.hud.showToast(`💬 ${name}：${text}`, 4000);
    this._changed();
  }

  _system(text) {
    this.chat.push({ name: '', text, system: true });
    if (this.chat.length > 40) this.chat.shift();
    this.game.hud.showToast(text, 2600);
    this._changed();
  }

  /** 導航到某位玩家現在的位置 */
  navigateTo(id) {
    const p = this.players.get(id);
    const where = p?.avatar.where;
    if (!where) {
      this.game.hud.showToast(`${p?.name ?? '他'} 現在在室內或車上看不到的地方`, 2200);
      return false;
    }
    return this.game.navigation.setTarget({ x: where.x, z: where.z, name: p.name, kind: 'player' }) !== false;
  }

  /** 衣服換了（衣櫃、外型）：告訴大家 */
  lookChanged() {
    if (this.connected) this._broadcast({ t: 'look', id: this.id, look: this._look() });
  }

  // ---------- 每格 ----------

  update(dt) {
    if (!this.connected) return;
    const inside = Boolean(this.game.interiors?.active);
    const now = this.frameNow;
    for (const p of this.players.values()) {
      p.avatar.update(dt, now);
      p.police?.update(dt, inside);
      p.cars?.update(inside, p.avatar.state?.m === 'car' ? p.avatar.state.k : null, this._myCars());
    }
    this._sendCops(dt);
    this._sendCars(dt);
    const g0 = this.game;
    if (g0.mode === 'driving' && g0.seat === 'driver' && g0.vehicle && !this.riding) this.shared.noteTaken(g0.vehicle);
    this.shared.update(dt);
    if (!this.shared.leaderId) this.shared.hideTaken();
    this._updateRide();
    this._seatAvatars(inside);
    this.planes.update(dt, inside); // [副駕駛] 影子飛機、坐在駕駛艙裡的人（在 _seatAvatars 之後）
    this._hideTakenCars();
    this.rideNear = this._findRide();
    this._updateMap();
    this._sendTimer -= dt;
    if (this._sendTimer <= 0) {
      this._sendTimer = this.game.mode === 'driving' && !this.riding ? CAR_SEND_RATE : SEND_RATE;
      this._broadcast(this._myState());
    }
    if (this.role === 'host') {
      this._envTimer -= dt;
      if (this._envTimer <= 0) {
        this._envTimer = ENV_RATE;
        this._broadcast({ t: 'env', ...this._env() });
      }
    }
  }

  /**
   * 別的玩家開走的車：每個人的城市裡都有「同一台」停在路邊的車（城市是一樣的），
   * 他開的時候，我這邊那台就藏起來，才不會和他的車疊在一起；他下車後再放回原本的地方。
   * 另外，和別人的車重疊的路邊車也先藏起來。
   */
  _hideTakenCars(clear = false) {
    const vehicles = this.game.vehicles;
    if (!vehicles) return;
    const hide = new Set();
    if (!clear) {
      const mine = this.game.vehicle;
      for (const p of this.players.values()) {
        const a = p.avatar;
        const s = a.state;
        if (s?.m !== 'car' || !a.car?.visible) continue;
        const same = this._sameCar(s);
        if (same && same !== mine) {
          hide.add(same);
          (this._parkAt ??= new Map()).set(same, { x: s.x, y: s.y, z: s.z, yaw: s.yaw }); // 他下車的地方
        }
        for (const car of vehicles.cars) {
          // 不用 query：藏起來的車 query 找不到，下一格又會跑出來
          if (car !== mine && !car.driven && (car.position.x - s.x) ** 2 + (car.position.z - s.z) ** 2 < 2.5 * 2.5) hide.add(car);
        }
      }
    }
    if (!clear) {
      const mine = this.game.vehicle;
      for (const p of this.players.values()) {
        for (const spot of [...(p.police?.carSpots() ?? []), ...(p.cars?.spots() ?? [])]) {
          for (const car of vehicles.cars) if (car !== mine && !car.driven && !car.ai && (car.position.x - spot.x) ** 2 + (car.position.z - spot.z) ** 2 < 2.5 * 2.5) hide.add(car);
        }
      }
    }
    for (const car of this._hidden ?? []) {
      if (hide.has(car)) continue;
      if (this.shared?.hidden.has(car)) continue; // 共用車流藏起來的車：由 SharedTraffic 管
      const at = this._parkAt?.get(car);
      if (at && !clear) car.place(at.x, at.y, at.z, at.yaw); // 停在他下車的地方（離開世界時就放回原位）
      this._parkAt?.delete(car);
      vehicles.setGhost(car, false);
    }
    for (const car of hide) vehicles.setGhost(car, true);
    this._hidden = hide;
  }

  /** 收到某位玩家的位置；有人坐上我的車就告訴我 */
  _onState(data) {
    const p = this.players.get(data.id);
    if (!p) return;
    const was = p.avatar.state;
    if (was?.ts > data.ts && was.ts - data.ts < 5000) return; // 比較舊的位置晚到了：不要倒退
    if (data.m === 'ride' && data.of === this.id && !(was?.m === 'ride' && was.of === this.id)) this.game.hud.showToast(`${p.name} 坐上你的車了`, 2400);
    if (was?.m === 'ride' && was.of === this.id && !(data.m === 'ride' && data.of === this.id)) this.game.hud.showToast(`${p.name} 下車了`, 2000);
    // [副駕駛]
    if (data.m === 'copilot' && data.of === this.id && !(was?.m === 'copilot' && was.of === this.id)) this.game.hud.showToast(`${p.name} 坐上你的副駕駛座了（他可以幫你按開關）`, 3000);
    if (was?.m === 'copilot' && was.of === this.id && !(data.m === 'copilot' && data.of === this.id)) this.game.hud.showToast(data.m === 'foot' && this.game.transit?.pilot?.airborne ? `${p.name} 跳傘了！` : `${p.name} 下飛機了`, 2400);
    this.planes.note(data);
    p.avatar.receive(data);
  }

  // ---------- 停著的車、坐在車上的人 ----------

  /** 自己的車（超跑、買的車、剛剛開過的車）停在哪裡：傳給大家，朋友還沒上車也看得到 */
  _sendCars(dt) {
    const g = this.game;
    if (g.mode === 'driving' && g.seat === 'driver' && g.vehicle && !this.riding) this._lastCar = g.vehicle;
    this._carsTimer = (this._carsTimer ?? 0) - dt;
    if (this._carsTimer > 0) return;
    this._carsTimer = CARS_RATE;
    const vehicles = g.vehicles;
    const r = (v) => Math.round(v * 100) / 100;
    const mine = new Set(this._myCars());
    if (this._lastCar) mine.add(this._lastCar);
    const list = [];
    const p = g.player.position;
    for (const car of mine) {
      if (car === g.vehicle || car.driven || car.ghost) continue;
      if (car === this._lastCar && Math.hypot(car.position.x - p.x, car.position.z - p.z) > 400) continue; // 開過就丟在很遠的地方：不用傳
      const type = car.custom || CAR_TYPES[car.type] ? car.type : 'sports';
      list.push([`c${vehicles.cars.indexOf(car)}`, type, car.color ?? '#c8ccd2', r(car.position.x), r(car.position.y), r(car.position.z), r(car.yaw), g.police?.cars?.isCop(car) ? 1 : 0]);
    }
    this._broadcast({ t: 'cars', id: this.id, list });
  }

  /** 我自己的車（超跑、買的車）：和朋友停著的車疊在一起時，留我的、藏他的 */
  _myCars() {
    const g = this.game;
    const out = (this._mineList ??= []);
    out.length = 0;
    for (const c of [g.playerCar?.car, g.p1Car?.car, ...(g.minimap?.owned ?? []).map((m) => m.car)]) if (c && !c.ghost) out.push(c);
    return out;
  }

  _onCars(data) {
    const p = this.players.get(data.id);
    if (!p) return;
    p.cars ??= new RemoteCars(this.game.scene);
    p.cars.receive(data.list);
  }

  /** 開車、坐車的人：畫成坐在座位上（我坐他的車時，他坐在「我這邊的那台車」的駕駛座） */
  _seatAvatars(inside) {
    const g = this.game;
    for (const p of this.players.values()) {
      const a = p.avatar;
      const s = a.state;
      if (s?.m === 'plane' || s?.m === 'copilot') continue; // [副駕駛] 坐在飛機上：SharedPlanes 擺
      let target = null;
      let seat = 'driver';
      if (!inside && s && performance.now() - a.seen < 6000) {
        if (s.m === 'car') target = this._carOf(p.id);
        else if (s.m === 'ride') {
          seat = ['front', 'rear'].includes(s.seat) ? s.seat : 'front';
          target = s.of === this.id ? (g.mode === 'driving' && g.vehicle ? { matrix: g.vehicle.bodyMatrix, model: g.vehicle.model, spec: g.vehicle.spec } : null) : this._carOf(s.of);
        }
      }
      if (target) a.seatIn(target.matrix, target.model, target.spec, seat);
      else if (a.seated) {
        a.unseat();
        if (s?.m !== 'foot') a.character.root.visible = false;
      }
    }
  }

  /** 某位玩家正在開的車，在我的畫面上是哪一台（我坐他的車：我這邊的那台；不然是他的影子車） */
  _carOf(id) {
    if (this.riding?.id === id && this.game.vehicle === this.riding.car) {
      const car = this.riding.car;
      return { matrix: car.bodyMatrix, model: car.model, spec: car.spec };
    }
    const a = this.players.get(id)?.avatar;
    if (!a?.car || a.state?.m !== 'car') return null;
    a._carMatrix ??= new Matrix4();
    a._carMatrix.compose(a.carAt, _seatQ.setFromAxisAngle(_up, a.carYaw), _one);
    return { matrix: a._carMatrix, model: a.carModel, spec: a.carModel?.spec ?? {} };
  }

  // ---------- 警察 ----------

  /** 我被通緝時：把追我的警車、警察的位置傳給大家（沒有警察時傳一次空的，讓大家收起來） */
  _sendCops(dt) {
    this._copTimer = (this._copTimer ?? 0) - dt;
    if (this._copTimer > 0) return;
    this._copTimer = COP_RATE;
    const g = this.game;
    const police = g.police;
    const r = (v) => Math.round(v * 100) / 100;
    const c = [];
    const o = [];
    if (police) {
      // 我躲進室內時，外面的警車還是在路上等我：照樣傳（室內衝進來的警察不傳，別人看不到室內）
      for (const cop of police.cars?.cops ?? []) {
        if (!cop.active || cop.car === g.vehicle) continue;
        const car = cop.car;
        c.push([car.type, r(car.position.x), r(car.position.y), r(car.position.z), r(car.yaw)]);
      }
      for (const officer of police.officers?.list ?? []) {
        const b = officer.body.position;
        o.push([r(b.x), r(b.y), r(b.z), r(officer.ped?.yaw ?? 0)]);
      }
    }
    const any = c.length + o.length > 0;
    if (!any && !this._copsSent) return;
    this._copsSent = any;
    this._broadcast({ t: 'cops', id: this.id, c, o });
  }

  _onCops(data) {
    const p = this.players.get(data.id);
    if (!p) return;
    p.police ??= new RemotePolice(this.game.scene);
    p.police.receive(data);
  }

  // ---------- 世界規則 ----------

  /** 房主：開關「禁止武器」 */
  setNoWeapons(on) {
    if (this.role !== 'host') return;
    this._applyRules({ noWeapons: Boolean(on) });
    this._broadcast({ t: 'rules', noWeapons: this.noWeapons });
  }

  _applyRules(data) {
    const on = Boolean(data.noWeapons);
    if (on === this.noWeapons) return;
    this.noWeapons = on;
    if (on) this.game.weapons?.holster(true);
    this._system(on ? '房主設定：這個世界禁止武器' : '房主設定：這個世界可以用武器了');
  }

  // ---------- 地圖 ----------

  /** 小地圖：別的玩家的位置（在室內的看不到） */
  _updateMap() {
    const minimap = this.game.minimap;
    if (!minimap) return;
    const list = (minimap.players ??= []);
    list.length = 0;
    for (const p of this.mapPlayers()) list.push({ x: p.x, z: p.z, color: PLAYER_COLOR, label: p.label });
    // 別人那邊的警察也畫在小地圖上（接在自己的警察後面；警察系統每格會重新填）
    if (Array.isArray(minimap.police) && !this.game.interiors?.active) for (const p of this.players.values()) p.police?.markers(minimap.police);
  }

  /** 地圖上要畫的玩家（大地圖也用） */
  mapPlayers() {
    const out = [];
    if (!this.connected) return out;
    for (const p of this.players.values()) {
      const a = p.avatar;
      const where = a.where;
      if (!where || performance.now() - a.seen > 6000) continue;
      const m = a.state.m;
      out.push({
        id: p.id,
        name: p.name,
        label: [...p.name][0] ?? '?',
        color: PLAYER_COLOR,
        x: where.x,
        z: where.z,
        what: (m === 'car' ? '世界裡的玩家（正在開車）' : m === 'ride' ? '世界裡的玩家（坐在別人的車上）' : '世界裡的玩家') + (a.stars > 0 ? `・被通緝 ${'★'.repeat(a.stars)}` : ''),
        follow: () => a.where,
      });
    }
    return out;
  }

  // ---------- 武器 ----------

  /** WeaponSystem 的目標清單：走路中的別的玩家 */
  *targets() {
    if (!this.connected || this.game.interiors?.active) return;
    for (const p of this.players.values()) {
      const a = p.avatar;
      if (a.state?.m !== 'foot' || !a.character.root.visible) continue;
      a.hitTarget ??= { type: 'player', id: p.id, hp: 100, dead: false, center: a.fake.position };
      yield a.hitTarget;
    }
  }

  /** 我打中了某位玩家 */
  /** [副駕駛] 送給某一位玩家（房主直接送；加入的人送給房主轉過去） */
  send(data) {
    if (!this.connected) return;
    if (this.role === 'host') this._linkOf(data.to)?.send(data);
    else this.link?.send(data);
  }

  hit(id, amount, weapon) {
    if (!this.connected) return;
    const data = { t: 'hit', id: this.id, to: id, dmg: Math.round(amount), w: weapon };
    if (this.role === 'host') this._linkOf(id)?.send(data);
    else this.link?.send(data);
  }

  /** 別人打中我：扣血（和被警察打中一樣） */
  _onHit(data) {
    const g = this.game;
    if (this.noWeapons) return;
    if (g.interiors?.active || g.mode !== 'onFoot' || g._wasted) return;
    const dmg = Math.min(200, Math.max(0, Number(data.dmg) || 0));
    if (!dmg) return;
    if (g.life.hurt(dmg, 0.05)) {
      const name = this.players.get(data.id)?.name ?? '玩家';
      g.hud.showToast(`${name} 攻擊你！`, 1400);
      _fxA.set(g.player.position.x, g.player.position.y + 1.2, g.player.position.z);
      g.weapons?._blood(_fxA, 0.6);
    }
  }

  /** 我開槍、揮武器：告訴大家（他們那邊畫火光、子彈的線，播聲音） */
  weaponFx(weapon, from = null, to = null, blood = false) {
    if (!this.connected) return;
    const r = (v) => Math.round(v * 100) / 100;
    const data = { t: 'fx', id: this.id, w: weapon };
    if (from && to) {
      data.a = [r(from.x), r(from.y), r(from.z)];
      data.b = [r(to.x), r(to.y), r(to.z)];
      if (blood) data.blood = 1;
    }
    this._broadcast(data);
  }

  _onFx(data) {
    const p = this.players.get(data.id);
    const w = this.game.weapons;
    if (!p || !w || this.game.interiors?.active) return;
    const me = this.game.player.position;
    if (Array.isArray(data.a) && Array.isArray(data.b)) {
      _fxA.set(num(data.a[0]), num(data.a[1]), num(data.a[2]));
      _fxB.set(num(data.b[0]), num(data.b[1]), num(data.b[2]));
      const d = me.distanceTo(_fxA);
      if (d > 400) return;
      w._tracer(_fxA, _fxB);
      w._flash(_fxA);
      if (data.blood) w._blood(_fxB, 0.8);
      w._sound('shot', d, String(data.w ?? ''));
    } else {
      p.avatar.swing = 1;
      if (p.avatar.fake.position.distanceTo(me) < 25) w._sound('swing');
    }
  }

  // ---------- 坐別人的車 ----------

  /** 旁邊有沒有別的玩家正在開的車（走路時） */
  _findRide() {
    const g = this.game;
    if (this.riding || g.mode !== 'onFoot' || g.interiors?.active) return null;
    const p = g.player.position;
    let best = null;
    let bestD = RIDE_REACH;
    for (const pl of this.players.values()) {
      const a = pl.avatar;
      if (a.state?.m !== 'car' || !a.car?.visible) continue;
      const d = Math.hypot(a.carAt.x - p.x, a.carAt.z - p.z);
      if (d < bestD && Math.abs(a.carAt.y - p.y) < 2) {
        bestD = d;
        best = pl;
      }
    }
    return best;
  }

  /** 走路時按 F（旁邊沒有自己城市的車可以上）：坐上別的玩家的車 */
  tryRide() {
    const g = this.game;
    const pl = this._findRide();
    if (!pl) return false;
    const s = pl.avatar.state;
    const vehicles = g.vehicles;
    // 用我這邊城市裡「同一台」車（他開走之後藏起來的那台）；找不到（例如他自己買的車）就借一台一樣的車款
    let car = this._sameCar(s, true);
    let borrowed = null;
    if (!car || car.driven) {
      // 借一台同款的車（不借警車：坐進警車會被當成偷警車）；先找路邊停的車，朋友的超跑就借自己的超跑
      const free = (c) => c.type === s.real && !c.driven && !c.ai && c !== g.vehicle && c.pool !== 'police' && !g.police?.cars?.isCop?.(c);
      car = vehicles.cars.find((c) => free(c) && c.pool === 'parked') ?? vehicles.cars.find(free) ?? null;
      if (!car) {
        g.hud.showToast(`坐不上 ${pl.name} 的車（這種車你的城市裡沒有）`, 2400);
        return true;
      }
      borrowed = { x: car.position.x, y: car.position.y, z: car.position.z, yaw: car.yaw };
    }
    const taken = new Set();
    for (const o of this.players.values()) if (o.avatar.state?.m === 'ride' && o.avatar.state.of === pl.id) taken.add(o.avatar.state.seat);
    const seat = seatsFor(car).find((x) => x !== 'driver' && !taken.has(x));
    if (!seat) {
      g.hud.showToast(`${pl.name} 的車坐滿了`, 2000);
      return true;
    }
    this._parkAt?.delete(car);
    this._hidden?.delete(car);
    vehicles.setGhost(car, false);
    const c = pl.avatar.carAt;
    car.place(c.x, c.y, c.z, pl.avatar.carYaw);
    vehicles.refresh(car);
    this.riding = { id: pl.id, car, seat, borrowed };
    g._enterVehicle(car, seat);
    g.hud.showToast(`你坐上 ${pl.name} 的車（${seatLabel(car, seat)}）。按 F 下車`, 3000);
    return true;
  }

  /** 每格：車子擺到司機那台車的位置；司機下車或離開就下車 */
  _updateRide() {
    const r = this.riding;
    const g = this.game;
    if (this._restore && g.vehicle !== this._restore.car && !g.boarding?.active) {
      // 借來的車：下車後放回原本停的地方
      const { car, at } = this._restore;
      car.place(at.x, at.y, at.z, at.yaw);
      g.vehicles.refresh(car);
      this._restore = null;
    }
    if (!r) return;
    if (g.vehicle !== r.car) {
      this._stopRide(''); // 自己按 F 下車了
      return;
    }
    const a = this.players.get(r.id)?.avatar;
    // 只是暫時沒收到他的位置（斷線、他切到別的分頁）不算下車：車子停著等
    if (!a || a.state?.m !== 'car' || !a.car) {
      const name = this.players.get(r.id)?.name ?? '司機';
      this._stopRide(`${name} 下車了`);
      if (g.mode === 'driving') g._exitVehicle();
      return;
    }
    a.car.visible = false; // 我坐在「我這邊的車」裡：他的影子車就不用畫（不然疊兩台）
    if (this._rideMoved) this._rideMoved = false;
    else this._moveRide(); // 暫停、正在下車：Game._updateDriving 沒有跑
  }

  /** Game._updateDriving 在車輛物理之後、鏡頭之前呼叫：我坐的車跟著司機（鏡頭和車子才會在同一格） */
  driveRide() {
    if (this.riding && this.game.vehicle === this.riding.car) this._rideMoved = this._moveRide();
  }

  _moveRide() {
    const { car, id } = this.riding;
    const pose = this.players.get(id)?.avatar.carPose(this.frameNow);
    if (!pose) return false;
    car.place(pose.x, pose.y, pose.z, pose.yaw);
    car.vx = pose.vx; // 輪子會轉、時速表會動
    car.vz = pose.vz;
    car.yawRate = pose.yawRate;
    car.steer = pose.steer;
    car.impact = 0; // 撞車是司機那邊算的
    car.wake();
    this.game.vehicles.refresh(car);
    return true;
  }

  _stopRide(text) {
    const r = this.riding;
    this.riding = null;
    if (r?.borrowed) this._restore = { car: r.car, at: r.borrowed };
    if (text) this.game.hud.showToast(text, 2000);
  }

  /**
   * 我這邊城市裡的「同一台」車：原本停在同一個停車格（每個人的路邊車會跟著自己搬來搬去，編號、車款不一定一樣，所以用停車格找）。
   * 每個人自己買的車停的地方不同，不會被當成同一台。sameType：車款也要一樣（坐他的車時用）
   */
  _sameCar(s, sameType = false) {
    const cars = this.game.vehicles.cars;
    const guess = cars[s.ci];
    // 大家城市裡的車是同一個順序排的：同一個編號、同一款車就是同一台（停車格的車跟著帶頭的人擺之後，停車位置不一定一樣）
    if (guess && guess.type === s.real && !guess.custom && guess.pool !== 'police' && guess.pool !== 'owned') return guess;
    const match = (c) => c && (!sameType || c.type === s.real) && c._home && Math.abs(c._home.x - s.hx) < 1.5 && Math.abs(c._home.z - s.hz) < 1.5;
    if (match(guess)) return guess;
    return cars.find(match) ?? null;
  }

  /** 房主：找到某位玩家的連線 */
  _linkOf(id) {
    for (const link of this.links.values()) if (link.player === id) return link;
    return null;
  }

  _myState() {
    const g = this.game;
    const r = (v) => Math.round(v * 100) / 100;
    const r3 = (v) => Math.round(v * 1000) / 1000;
    const s = { t: 's', id: this.id, ts: Math.round(this.frameNow * 10) / 10, st: g.police?.stars || 0, lead: this.shared?.leaderId ?? this.id, h: this.role === 'host' ? 1 : 0, tk: this.shared ? [...this.shared.claimed] : [] };
    const car = g.vehicle;
    if (g.interiors?.active) s.m = 'none';
    else if (this.riding && car === this.riding.car) Object.assign(s, { m: 'ride', of: this.riding.id, seat: this.riding.seat, x: r(car.position.x), y: r(car.position.y), z: r(car.position.z) });
    else if (g.mode === 'flying' && g.transit?.pilot?.plane) Object.assign(s, this.planes.myPlane()); // [副駕駛] 我在開飛機
    else if (g.mode === 'copilot' && this.planes.cop) {
      const p = g.player.position;
      Object.assign(s, { m: 'copilot', of: this.planes.cop.id, x: r(p.x), y: r(p.y), z: r(p.z) });
    } else if (g.mode === 'driving' && car?.position) {
      Object.assign(s, { m: 'car', k: `c${g.vehicles.cars.indexOf(car)}`, ci: g.vehicles.cars.indexOf(car), real: car.type, hx: r(car._home?.x ?? 1e6), hz: r(car._home?.z ?? 1e6), type: car.custom || CAR_TYPES[car.type] ? car.type : 'sports', color: car.color ?? '#c8ccd2', x: r3(car.position.x), y: r3(car.position.y), z: r3(car.position.z), yaw: Math.round(car.yaw * 1e4) / 1e4, vx: r(car.vx), vz: r(car.vz), sr: r(car.steer) });
      if (g.police?.cars?.isCop(car)) s.pc = 1; // 警車：別人那邊也畫警示燈和「警察」字樣
    } else if (g.mode === 'onFoot' && g.player?.position) {
      const p = g.player.position;
      const v = g.player.velocity;
      Object.assign(s, { m: 'foot', x: r(p.x), y: r(p.y), z: r(p.z), vx: r(v.x), vz: r(v.z), yaw: r(g.character?.root.rotation.y ?? 0) });
      const w = g.weapons?.current;
      if (w) {
        s.w = w;
        g.camera.getWorldDirection(_fxA);
        s.pt = r(Math.asin(Math.max(-1, Math.min(1, _fxA.y)))); // 槍口往上、往下
      }
    } else s.m = 'none';
    return s;
  }

  _look() {
    try {
      return lookColors(this.game.life.data);
    } catch {
      return null;
    }
  }

  /** 送給所有人（房主：送給每個加入的人，except 除外；加入的人：送給房主） */
  _broadcast(data, except = null) {
    if (this.role === 'host') {
      const text = JSON.stringify(data);
      for (const link of this.links.values()) if (link !== except && link.player) link.send(text, data.t);
    } else if (this.role === 'guest') this.link?.send(data);
  }

  _setStatus(text) {
    this.status = text;
    this._changed();
  }

  _changed() {
    this.onChange?.();
  }
}
