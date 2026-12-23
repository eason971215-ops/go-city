import { CanvasTexture, Group, Mesh, Sprite, SpriteMaterial, Vector3 } from 'three';
import { CharacterModel } from '../player/CharacterModel.js';
import { CAR_TYPES } from '../vehicles/carTypes.js';
import { createVehicleMaterials, getVehicleModel, getWheelGeometry } from '../vehicles/VehicleModel.js';
import { lookColors } from '../game/Outfits.js';
import { damp } from '../utils/math.js';
import { Signal } from './Signal.js';
import './net.css';

/**
 * [多人連線] 建立世界、輸入世界代碼加入（第一版）。
 *
 * - 建立世界的人是「房主」：其他人都直接連到房主的瀏覽器（WebRTC），房主再把每個人的位置轉給大家。
 * - 看得到別人走路、開車（車子是「影子」，撞不到）、穿的衣服；可以打字聊天；時間和天氣跟著房主。
 * - 路上的 NPC 車流、行人、警察、任務、錢還是每個人自己的（之後的版本再同步）。
 * - 房主關掉遊戲（或離開），世界就結束了。
 * - 有些網路（例如部分行動網路）不允許瀏覽器直接連線，會連不上：換 Wi-Fi 再試。
 */

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_PLAYERS = 6;
const SEND_RATE = 1 / 10;
const ENV_RATE = 4;
const ICE = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }, { urls: 'stun:global.stun.twilio.com:3478' }];
const NAME_KEY = 'gocity.netName';
const worldId = (code) => `gocity-world-${code.toLowerCase()}`;
/** 公開伺服器只轉送長得像 PeerJS 的 CANDIDATE 訊息（要有 candidate、type、connectionId），邀請和回覆包在裡面 */
const wrap = (kind, sdp) => ({ candidate: { candidate: '' }, type: 'data', connectionId: 'gocity', kind, sdp });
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
    this.pc.addEventListener('connectionstatechange', () => {
      if (['failed', 'closed'].includes(this.pc.connectionState)) this.close();
    });
    this.pc.addEventListener('datachannel', (event) => this._use(event.channel));
  }

  _use(channel) {
    this.channel = channel;
    channel.onopen = () => this._events.onOpen?.(this);
    channel.onclose = () => this.close();
    channel.onmessage = (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      this._events.onMessage?.(this, data);
    };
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

  send(data) {
    if (this.open) this.channel.send(typeof data === 'string' ? data : JSON.stringify(data));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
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
    this.carTarget = { x: 0, y: 0, z: 0, yaw: 0 };
    this.state = null;
    this.seen = 0;
  }

  setLook(look) {
    this.character.setColors(look ?? null);
  }

  /** 收到他的最新位置 */
  receive(s) {
    const first = !this.state || this.state.m !== s.m;
    this.state = s;
    this.seen = performance.now();
    if (s.m === 'foot') {
      this.target.set(s.x, s.y, s.z);
      if (first) {
        this.fake.position.copy(this.target);
        this.character.setFacing(s.yaw ?? 0);
      }
      this.fake.velocity.set(s.vx ?? 0, 0, s.vz ?? 0);
    } else if (s.m === 'car') {
      this._useCar(s.type, s.color);
      Object.assign(this.carTarget, { x: s.x, y: s.y, z: s.z, yaw: s.yaw });
      if (first) {
        this.car.position.set(s.x, s.y, s.z);
        this.car.rotation.y = s.yaw;
      }
    }
  }

  _useCar(type, color) {
    const key = `${type}|${color}`;
    if (key === this.carKey) return;
    this._dropCar();
    this.carKey = key;
    materials ??= createVehicleMaterials();
    const model = getVehicleModel(CAR_TYPES[type] ? type : 'sports');
    const group = new Group();
    const paint = materials.paint.clone();
    paint.color.set(color || '#c8ccd2');
    this._paint = paint;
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
    this.carHeight = (model.spec.height ?? 1.5) + 0.6;
    this.car = group;
    this.scene.add(group);
  }

  _dropCar() {
    if (!this.car) return;
    this.scene.remove(this.car);
    this._paint?.dispose();
    this.car = null;
    this.carKey = '';
  }

  update(dt) {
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
      this.character.update(dt, this.fake);
      this.tag.position.set(p.x, p.y + 2.15, p.z);
    } else if (driving) {
      const c = this.car;
      const t = this.carTarget;
      if ((c.position.x - t.x) ** 2 + (c.position.z - t.z) ** 2 > 900) c.position.set(t.x, t.y, t.z);
      c.position.x = damp(c.position.x, t.x, 10, dt);
      c.position.y = damp(c.position.y, t.y, 10, dt);
      c.position.z = damp(c.position.z, t.z, 10, dt);
      let d = t.yaw - c.rotation.y;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      c.rotation.y += d * Math.min(1, dt * 10);
      this.tag.position.set(c.position.x, c.position.y + this.carHeight, c.position.z);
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
    this.onChange = null; // 手機 App 重畫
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
      const signal = new Signal(worldId(code), (m) => this._onSignalHost(m));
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
      onOpen: () => link.send({ t: 'hello', id: this.id, name: this.name, look: this._look() }),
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
    if (this.role === 'host') this._broadcast({ t: 'end' });
    else this.link?.send({ t: 'bye', id: this.id });
    const links = [...this.links.values(), this.link].filter(Boolean);
    this.links.clear();
    this.link = null;
    for (const link of links) {
      link._events.onClose = null;
      link.close();
    }
    this.signal?.close();
    this.signal = null;
    for (const p of this.players.values()) p.avatar?.dispose();
    this.players.clear();
    this.role = null;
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
      if (this.players.size + 1 >= MAX_PLAYERS) {
        link.send({ t: 'full' });
        setTimeout(() => link.close(), 500);
        return;
      }
      const info = { id: String(data.id).slice(0, 12), name: String(data.name ?? '玩家').slice(0, 12), look: data.look ?? null };
      link.player = info.id;
      const others = [{ id: this.id, name: this.name, look: this._look() }, ...[...this.players.values()].map(({ id, name, look }) => ({ id, name, look }))];
      link.send({ t: 'welcome', players: others, env: this._env() });
      this._addPlayer(info);
      this._broadcast({ t: 'join', ...info }, link);
      this._system(`${info.name} 加入了世界`);
      return;
    }
    if (!link.player || data.id !== link.player) return;
    if (data.t === 's') {
      this.players.get(data.id)?.avatar.receive(data);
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
    } else if (data.t === 'bye') {
      link.close();
    }
  }

  _dropLink(link) {
    this.links.delete(link.remote);
    if (!link.player) return;
    const p = this.players.get(link.player);
    this._removePlayer(link.player);
    this._broadcast({ t: 'left', id: link.player });
    if (p) this._system(`${p.name} 離開了世界`);
  }

  _env() {
    return { hour: this.game.dayNight.hour, weather: this.game.weather.state };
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
      this.role = 'guest';
      this.busy = false;
      this.signal?.close(); // 連上了就不用介紹人
      this.signal = null;
      for (const info of data.players ?? []) this._addPlayer(info);
      this._applyEnv(data.env);
      this._setStatus('');
      this._system(`加入了世界 ${this.code}！`);
      return;
    }
    if (data.t === 'full') {
      this._failJoin('這個世界已經滿了（最多 6 個人）');
      return;
    }
    if (this.role !== 'guest') return;
    if (data.t === 's') this.players.get(data.id)?.avatar.receive(data);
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
    else if (data.t === 'end') {
      this.link._events.onClose = null;
      this.leave('房主結束了這個世界');
    }
  }

  _lostHost() {
    if (this.role === 'guest') this.leave('和世界的連線中斷了');
    else if (this.busy) this._failJoin('連線失敗：這個網路可能不允許直接連線，換 Wi-Fi 試試');
  }

  /** 時間和天氣跟著房主（離開世界後按 Y 可以換回台北現在的時間和天氣） */
  _applyEnv(env) {
    if (!env) return;
    const g = this.game;
    g.sync.time = false;
    g.sync.weather = false;
    g.weather.clearLive?.();
    if (Number.isFinite(env.hour)) {
      let d = env.hour - g.dayNight.hour;
      d = ((d + 36) % 24) - 12;
      if (Math.abs(d) > 0.05) g.dayNight.setHour(env.hour);
    }
    if (env.weather && g.weather.state !== env.weather) g.weather.set(env.weather, false);
  }

  // ---------- 玩家、聊天 ----------

  _addPlayer(info) {
    if (!info?.id || info.id === this.id || this.players.has(info.id)) return;
    const avatar = new Avatar(this.game.scene, info);
    this.players.set(info.id, { id: info.id, name: info.name, look: info.look ?? null, avatar });
    this._changed();
  }

  _removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    p.avatar.dispose();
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
      const old = p.avatar.tag;
      p.avatar.tag = nameTag(p.name);
      p.avatar.tag.visible = old.visible;
      this.game.scene.add(p.avatar.tag);
      this.game.scene.remove(old);
      old.material.map.dispose();
      old.material.dispose();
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
    for (const p of this.players.values()) p.avatar.update(dt);
    this._sendTimer -= dt;
    if (this._sendTimer <= 0) {
      this._sendTimer = SEND_RATE;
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

  _myState() {
    const g = this.game;
    const r = (v) => Math.round(v * 100) / 100;
    const s = { t: 's', id: this.id };
    const car = g.vehicle;
    if (g.interiors?.active) s.m = 'none';
    else if (g.mode === 'driving' && car?.position) {
      Object.assign(s, { m: 'car', type: car.custom || !CAR_TYPES[car.type] ? 'sports' : car.type, color: car.color ?? '#c8ccd2', x: r(car.position.x), y: r(car.position.y), z: r(car.position.z), yaw: r(car.yaw) });
    } else if (g.mode === 'onFoot' && g.player?.position) {
      const p = g.player.position;
      const v = g.player.velocity;
      Object.assign(s, { m: 'foot', x: r(p.x), y: r(p.y), z: r(p.z), vx: r(v.x), vz: r(v.z), yaw: r(g.character?.root.rotation.y ?? 0) });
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
      for (const link of this.links.values()) if (link !== except && link.player) link.send(text);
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
