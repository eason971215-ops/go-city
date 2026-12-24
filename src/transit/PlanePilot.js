import { Euler, Quaternion, Raycaster, Vector3 } from 'three';
import { PlaneEngine } from './PlaneEngine.js';
import { COCKPIT_EYE, COCKPIT_LOOK_DOWN, PlaneCockpit } from './PlaneCockpit.js'; // [駕駛艙] 第一人稱的駕駛艙內飾
import { CockpitScene } from './HijackScene.js'; // [劫機] 機長、副駕駛舉手出去的劇情
import { MIN_JUMP_HEIGHT } from '../player/Skydive.js'; // [跳傘]
import { PlaneSystems, SWITCHES } from './PlaneSystems.js'; // [飛機啟動] 電瓶、APU、燃油泵、引擎啟動…

const _ray = new Raycaster();
const _center = { x: 0, y: 0 };

/**
 * [飛機] 自己開飛機：走到停機坪上的飛機旁邊按 F 坐進駕駛艙（Game 的 mode = 'flying'）。
 *
 * 操作（鍵盤）：W／S 油門加減｜A／D 機身左右傾斜（傾斜就會轉彎；在地上是轉前輪）｜
 *              滑鼠往上／↑ 抬頭、滑鼠往下／↓ 壓機頭｜空白鍵 煞車（地上）｜V 換駕駛艙／機外視角｜F 停下來後下飛機
 * [駕駛艙] 駕駛艙視角坐在機長座位上：儀表板、油門桿、駕駛盤都跟著真的數值動（PlaneCockpit.js）。
 * [劫機] 觀光飛行的客艙走到最前面按 E →「劫機」：takeOver() 從那架飛機現在的位置、速度接手開。
 * 手機：左邊搖桿（上下 = 油門、左右 = 傾斜），畫面滑動上下 = 機頭。
 *
 * 飛行是簡化過的街機式物理：速度 = 推力 − 阻力 − 爬升時的重力分量；速度到 65 m/s 才飛得起來，
 * 太慢會失速掉下去；傾斜轉彎的轉彎率 = g × tan(傾斜角) ÷ 速度。
 * 撞到地面（下降太快、機身太斜、機頭朝下）或撞到建築：墜毀，玩家受重傷。
 * 飛機是 Airport 停在停機位上的那幾架（偷開走以後，停機位的碰撞拿掉；下飛機的地方重新加碰撞）。
 */

const G = 9.8;
const THRUST = 4.2; // 油門全開的加速度（m/s²，客機大約這樣）
const DRAG = 0.00036; // 空氣阻力係數（平飛最高速約 108 m/s，時速 390 公里）
const ROLL_FRICTION = 0.35; // 地上的滾動阻力（m/s²）
const BRAKE = 4.5; // 煞車（m/s²）
const LIFTOFF = 65; // 抬頭起飛的速度（m/s）
const LIFTOFF_FLAPS = 60; // [飛機啟動] 襟翼放到起飛位置（時速 215 公里）
const LIFTOFF_CLEAN = 72; // [飛機啟動] 襟翼收起（時速 260 公里）
const STALL = 55; // 低於這個速度在空中會失速
const MAX_ROLL = 1.05; // 最大傾斜角（60 度）
const MAX_PITCH = 0.6;
const ENTER_DISTANCE = 16; // 離機身中心多近可以按 F
const SAFE_SINK = 7; // 落地時最多可以下降多快（m/s）
const CEILING = 1500; // 最高飛到幾公尺
const GEAR_HEIGHT = 0; // 飛機模型的原點就在輪子底下

const _forward = new Vector3();
const _q = new Quaternion();
const _euler = new Euler(0, 0, 0, 'YXZ');
const _offset = new Vector3();
const _target = new Vector3();

export class PlanePilot {
  constructor(game, airport) {
    this.game = game;
    this.airport = airport;
    this.plane = null; // 開著的飛機 { object, slot }
    this.nearby = null;
    this.speed = 0;
    this.throttle = 0;
    this.engine = new PlaneEngine(game.audio); // 噴射引擎聲
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;
    this.sink = 0; // 失速時往下掉的速度
    this.airborne = false;
    this._camPos = new Vector3();
    this._camReady = false;
    this._prev = { yaw: 0 };
    this.panel = document.createElement('div');
    this.panel.className = 'plane-panel';
    this.panel.hidden = true;
    (document.getElementById('hud') ?? document.body).appendChild(this.panel);
    this._panelTimer = 0;
    this.cockpit = new PlaneCockpit(); // [駕駛艙]
    this.hijacked = false; // [劫機] 這一趟是劫機來的（警察已經用「劫機」通報，不要再報「偷開飛機」）
    this.rollIn = 0; // [駕駛艙] 駕駛盤、操縱桿跟著玩家的操作
    this.pitchIn = 0;
    this.vs = 0; // [駕駛艙] 爬升率（m/s）
    this.flightTime = 0;
    this._cockpitState = {};
    // [飛機啟動] 系統開關＋左邊的檢查表（手機點得到）
    this.sys = new PlaneSystems();
    this.checklist = document.createElement('div');
    this.checklist.className = 'plane-checklist';
    this.checklist.hidden = true;
    this.checklist.addEventListener('pointerdown', (event) => {
      const btn = event.target.closest('[data-sw], [data-list]');
      if (!btn) return;
      event.preventDefault();
      event.stopPropagation();
      if (btn.dataset.list) {
        this._listOpen = btn.dataset.list === 'open'; // 手機：打開／收起檢查表
        this._listVersion = -1;
        return;
      }
      if (this.plane) this.press(btn.dataset.sw);
      else this.game.multiplayer?.planes?.press(btn.dataset.sw); // [副駕駛] 幫機長按
    });
    (document.getElementById('hud') ?? document.body).appendChild(this.checklist);
    this._listVersion = -1;
    this._listOpen = false; // 手機：檢查表平常收成小按鈕，點了才打開
    this._listDone = false;
  }

  /** [飛機啟動] 抬頭起飛要多快（看襟翼） */
  get liftoff() {
    return this.sys.flaps ? LIFTOFF_FLAPS : LIFTOFF_CLEAN;
  }

  /** [飛機啟動] 按一個開關（數字鍵 1～9、點檢查表） */
  press(id, by = '') {
    const game = this.game;
    if (!this.plane || this.scene) return;
    if (by && !SWITCHES.some((s) => s.id === id) && id !== 'auto') return;
    const say = (text, ms) => game.hud.showToast(by ? `副駕駛 ${by}：${text}` : text, ms); // [副駕駛] 別的玩家幫忙按
    if (id === 'auto') {
      say(this.sys.startAuto(), 2200);
      return;
    }
    if (id === 'flaps' && this.airborne && this.speed > 90 && !this.sys.flaps) {
      say('太快了，時速 320 公里以上不能放襟翼', 2000);
      return;
    }
    const r = this.sys.toggle(id, { airborne: this.airborne });
    if (r.text) say(r.text, 2200);
    if (r.ok) game.audio?.chime?.('toggle');
  }

  /** [飛機啟動] 駕駛艙視角：準心對到頭頂面板、操縱台的開關 → 按 E（或滑鼠左鍵）撥它 */
  _aimSwitch(input) {
    const game = this.game;
    const cockpit = this.cockpit;
    let id = null;
    if (game.view === 'first' && !this.scene && cockpit.hotspots?.length && cockpit.plane) {
      _ray.setFromCamera(_center, game.camera);
      _ray.far = 2.2;
      const hit = _ray.intersectObjects(cockpit.hotspots, false)[0];
      id = hit?.object.userData.sw ?? null;
    }
    if (id !== cockpit.hover) {
      cockpit.hover = id;
      cockpit._ohKey = null; // 重畫頭頂面板（框起來）
      const sw = SWITCHES.find((s) => s.id === id);
      game.hud.setPrompt(sw ? 'custom' : null, sw ? `<kbd>E</kbd> ${sw.label}（${this.sys.status(id) === 'on' ? '關掉' : '打開'}）` : null);
    }
    if (id && (input.wasPressed('KeyE') || input.wasPressed('Mouse0'))) {
      this.press(id);
      const sw = SWITCHES.find((s) => s.id === id);
      game.hud.setPrompt('custom', `<kbd>E</kbd> ${sw.label}（${this.sys.status(id) === 'on' ? '關掉' : '打開'}）`);
    }
  }

  /** [飛機啟動] 檢查表：每一項的狀態（有變才重畫） */
  _updateChecklist(sys = this.sys, show = Boolean(this.plane) && !this.scene && !(this.airborne && this.sys.running) && this.game.playing, title = '啟動檢查表') {
    const el = this.checklist;
    if (el.hidden === show) el.hidden = !show;
    const touch = this.game.touchMode;
    const key = `${title}|${sys.version}|${touch}|${sys.autoRunning}`;
    if (!show) this._listOpen = false;
    if (!show || this._listVersion === key) return;
    this._listVersion = key;
    if (touch) {
      this._drawTouchList(sys, title);
      return;
    }
    el.classList.remove('is-mini', 'is-open');
    const mark = { on: '✔', busy: '…', off: '○', blocked: '－' };
    const rows = SWITCHES.map((sw) => {
      const st = sys.status(sw.id);
      return `<button type="button" class="pc-row is-${st}" data-sw="${sw.id}"><kbd>${sw.key}</kbd><span>${sw.label}<small>${sw.en}</small></span><i>${mark[st]}</i></button>`;
    }).join('');
    const auto = sys.autoRunning ? '自動檢查中…' : '自動檢查（照順序全部打開）';
    el.innerHTML = `<b>${title}</b>${rows}<button type="button" class="pc-row pc-auto" data-sw="auto"><kbd>9</kbd><span>${auto}</span></button><small class="pc-tip">${touch ? '點一下開關' : '按數字鍵 1～9，或按住滑鼠右鍵看頭頂、操縱台的開關，對準按 E'}</small>`;
  }

  /** 手機、平板：檢查表收成小按鈕（不擋駕駛艙）；點「檢查表」才打開，全部打勾後自動收起來 */
  _drawTouchList(sys, title) {
    const el = this.checklist;
    const states = SWITCHES.map((sw) => sys.status(sw.id));
    const on = states.filter((s) => s === 'on').length;
    const done = on === SWITCHES.length;
    const ready = done || (sys.running && !sys.autoRunning && on === SWITCHES.length - 1 && sys.park); // 只剩放開煞車
    if (ready && !this._listDone) this._listOpen = false;
    this._listDone = ready;
    const open = this._listOpen;
    el.classList.toggle('is-open', open);
    el.classList.toggle('is-mini', !open);
    // 最前面一顆是「下一步」：先自動啟動，引擎好了換成放開煞車，都好了就不顯示
    const auto = !sys.running || sys.autoRunning ? `<button type="button" class="pc-row pc-auto" data-sw="auto">${sys.autoRunning ? '啟動中…' : '▶ 自動啟動'}</button>` : sys.park ? '<button type="button" class="pc-row pc-auto" data-sw="park">放開煞車</button>' : '';
    if (!open) {
      el.innerHTML = `${auto}<button type="button" class="pc-row pc-more${done ? ' is-done' : ''}" data-list="open">檢查表 ${done ? '✔' : `${on}/${SWITCHES.length}`}</button>`;
      return;
    }
    const mark = { on: '✔', busy: '…', off: '○', blocked: '－' };
    const rows = SWITCHES.map((sw, i) => `<button type="button" class="pc-row is-${states[i]}" data-sw="${sw.id}"><span>${sw.touch ?? sw.label}</span><i>${mark[states[i]]}</i></button>`).join('');
    el.innerHTML = `<div class="pc-head"><b>${title}</b>${auto}<button type="button" class="pc-row pc-close" data-list="close" aria-label="收起檢查表">✕</button></div>${rows}`;
  }

  get active() {
    return Boolean(this.plane);
  }

  /** 走路時：旁邊有沒有可以開的飛機（給 Game 顯示「F 開飛機」） */
  scan() {
    const game = this.game;
    this.nearby = null;
    if (this.plane || game.mode !== 'onFoot' || game.interiors.active) return null;
    const p = game.player.position;
    let best = ENTER_DISTANCE;
    for (const slot of this.airport.slots) {
      if (!slot.object.visible || slot.remote) continue; // [副駕駛] 別的玩家正在開的那架（藏起來了）
      const o = slot.object.position;
      const d = Math.hypot(o.x - p.x, o.z - p.z);
      if (d < best && Math.abs(o.y - p.y) < 6) {
        best = d;
        this.nearby = slot;
      }
    }
    return this.nearby;
  }

  /** F：上飛機／下飛機。回傳 true = 這個按鍵處理掉了 */
  onUse() {
    const game = this.game;
    if (this.scene) {
      this.scene.skip(); // [劫機] 劇情中按 F：跳過
      return true;
    }
    if (this.plane) {
      if (this.airborne) {
        // [跳傘] 飛行中按 F：從機門跳出去（太低跳不了）
        const o = this.plane.object.position;
        if (this.scene || o.y - game.world.groundHeightAt(o.x, o.z) < MIN_JUMP_HEIGHT) game.hud.showToast(`太低了，不能跳傘（離地至少 ${MIN_JUMP_HEIGHT} 公尺）`, 2000);
        else this._bail();
        return true;
      }
      if (this.speed > 3) {
        game.hud.showToast('先停下來（空白鍵煞車）再下飛機', 2000);
        return true;
      }
      this._exit();
      return true;
    }
    if (game.mode !== 'onFoot' || game.interiors.active) return false;
    const slot = this.scan();
    if (!slot) return false;
    this._enter(slot);
    return true;
  }

  /**
   * [劫機] 從觀光飛行的客艙闖進駕駛艙：接手開這架飛機（slot 是 Airport.hijackSlot 放在飛機現在位置的那架）。
   * state：{ speed m/s、pitch、airborne }。油門放在剛好維持現在速度的位置，不會一接手就掉下去。
   */
  takeOver(slot, { speed = 0, pitch = 0, airborne = false } = {}) {
    this._enter(slot, { hijack: true });
    this.speed = speed;
    this.pitch = pitch;
    this.airborne = airborne;
    this.throttle = Math.min(1, Math.max(0, (DRAG * speed * speed + G * Math.sin(pitch)) / THRUST));
    const game = this.game;
    game.view = 'first'; // 一進去就是駕駛艙
    // 先演機長、副駕駛舉手出去（飛機自己平飛），演完才換玩家操作；按 F 跳過
    this.scene = new CockpitScene(this.cockpit);
    this.cockpit.attach(slot.object);
    this.scene.start();
    game.hud.showToast(game.touchMode ? '點「下飛機」可以跳過' : '按 F 跳過', 1500);
  }

  /** [劫機] 劇情演完：換玩家開 */
  _endScene() {
    this.scene?.finish();
    this.scene = null;
    const game = this.game;
    const wanted = game.weapons?._delayed?.some((d) => d.id === 'hijack') ? '機組員 30 秒後通報塔台（之後通緝 ★★★★）' : '警察通緝 ★★★★'; // [武器] 持槍劫機
    game.hud.showToast(game.touchMode ? `你劫持了這架飛機！搖桿上下 油門｜左右 轉彎｜按住「抬頭」「壓低」控制機頭｜${wanted}` : `你劫持了這架飛機！W／S 油門｜A／D 轉彎｜滑鼠上下 機頭｜V 換視角｜${wanted}`, 6500);
  }

  _enter(slot, { hijack = false } = {}) {
    const game = this.game;
    this.hijacked = hijack; // [劫機]
    this.flightTime = 0;
    this.plane = slot;
    this.airport.takeSlot(slot); // 停機位的碰撞拿掉
    const o = slot.object;
    this.yaw = o.rotation.y;
    this.pitch = 0;
    this.roll = 0;
    this.speed = 0;
    this.throttle = 0;
    this.sink = 0;
    this.airborne = false;
    this._camReady = false;
    game.mode = 'flying';
    game.player.velocity.set(0, 0, 0);
    game._nearbyVehicle = null;
    game._nearbyDoor = null;
    game.hud.setMode({ driving: true, crosshair: false, speed: false });
    game.hud.setPrompt(null);
    game._prompt = null;
    game.audio?.door();
    this.engine.start();
    // [飛機啟動] 停機坪上的飛機是冷艙：照檢查表打開電瓶、APU、燃油泵、引擎…（劫機接手時已經在飛，全部是開的）
    if (hijack) this.sys.hot();
    else this.sys.cold();
    this._look = { yaw: 0, pitch: 0, on: false };
    this._listVersion = -1;
    if (!hijack) {
      game.view = 'first'; // 一上飛機先坐在駕駛艙，看得到開關
      game.hud.showToast(game.touchMode ? '冷艙：點上面的「自動啟動」，或打開「檢查表」一個一個開' : '冷艙：照左邊的檢查表按 1～8 啟動，或按 9 自動檢查（按住滑鼠右鍵看頭頂的開關、對準按 E）｜引擎轉起來後 8 放開停留煞車、W 加油門', 7000);
    }
    this.panel.hidden = false;
    this._syncPlayer();
  }

  _exit() {
    const game = this.game;
    const o = this.plane.object;
    for (const m of o.userData.gear ?? []) m.visible = true; // [飛機] 停好：起落架放下來
    this.airport.parkSlot(this.plane); // 停在這裡（重新加碰撞）
    this.engine.stop();
    this.cockpit.detach(); // [駕駛艙]
    this.hijacked = false; // [劫機]
    this.plane = null;
    this.panel.hidden = true;
    this.checklist.hidden = true; // [飛機啟動]
    this.cockpit.hover = null;
    o.userData.lightsOn = false;
    game.mode = 'onFoot';
    // 從左邊機門下來
    const side = { x: Math.cos(this.yaw), z: -Math.sin(this.yaw) };
    const x = o.position.x - side.x * 6;
    const z = o.position.z - side.z * 6;
    const y = game.world.groundHeightAt(x, z);
    game.player.teleport({ x, y, z, yaw: this.yaw, pitch: game.view === 'third' ? -0.25 : 0 });
    game.character?.setFacing?.(this.yaw);
    game._applyView();
    game.audio?.door();
  }

  /**
   * [跳傘] 飛行中跳出去：玩家從左邊機門跳下（帶著一部分飛機的速度），
   * 飛機沒人開：油門保持、機頭慢慢往下栽，撞到地面或大樓就墜毀（updateDrone）
   */
  _bail() {
    const game = this.game;
    const o = this.plane.object;
    _euler.set(this.pitch, this.yaw, 0, 'YXZ');
    _forward.set(0, 0, -1).applyQuaternion(_q.setFromEuler(_euler));
    this.drone = { slot: this.plane, speed: this.speed, yaw: this.yaw, pitch: this.pitch, roll: this.roll, sink: this.sink };
    this.engine.stop();
    this.scene?.finish();
    this.scene = null;
    this.cockpit.detach();
    this.hijacked = false;
    this.plane = null;
    this.panel.hidden = true;
    this.checklist.hidden = true; // [飛機啟動]
    this.cockpit.hover = null;
    o.userData.lightsOn = false;
    const side = { x: Math.cos(this.yaw), z: -Math.sin(this.yaw) };
    const keep = 0.35; // 跳出去的瞬間帶著的飛機速度（往後被風吹慢）
    game.skydive.start({
      x: o.position.x - side.x * 7,
      y: o.position.y - 2,
      z: o.position.z - side.z * 7,
      yaw: this.yaw,
      vx: _forward.x * this.speed * keep,
      vy: Math.min(0, _forward.y * this.speed * keep),
      vz: _forward.z * this.speed * keep,
    });
  }

  /** [跳傘] 沒人開的飛機：機頭越來越低、慢慢傾斜，撞到東西就墜毀 */
  updateDrone(dt) {
    const d = this.drone;
    if (!d) return;
    const game = this.game;
    const o = d.slot.object;
    d.pitch = Math.max(-0.7, d.pitch - 0.05 * dt);
    d.roll = Math.min(0.6, d.roll + 0.04 * dt);
    d.yaw -= (G * Math.tan(d.roll) / Math.max(d.speed, 30)) * dt;
    d.speed = Math.min(120, d.speed + G * Math.sin(-d.pitch) * dt * 0.5);
    _euler.set(d.pitch, d.yaw, 0, 'YXZ');
    _forward.set(0, 0, -1).applyQuaternion(_q.setFromEuler(_euler));
    o.position.addScaledVector(_forward, d.speed * dt);
    _euler.set(d.pitch, d.yaw, -d.roll, 'YXZ');
    o.quaternion.setFromEuler(_euler);
    const world = game.world;
    const pos = o.position;
    const ground = world.groundHeightAt(pos.x, pos.z);
    const building = world.footprints?.buildingAt(pos.x, pos.z);
    const hit = pos.y <= ground || (building && !building.aero && pos.y < ground + (building.h ?? 10));
    if (!hit) return;
    this.drone = null;
    this.airport.wreckSlot(d.slot);
    const p = game.player.position;
    const far = Math.hypot(pos.x - p.x, pos.z - p.z);
    if (far < 900) game.audio?.crash?.(14, far);
    game.hud.showToast('沒人開的飛機墜毀了', 2400);
  }

  /** 墜毀：飛機不見、玩家受重傷，掉在旁邊 */
  _crash(reason) {
    const game = this.game;
    const o = this.plane.object;
    this.airport.wreckSlot(this.plane);
    this.engine.stop();
    this.scene?.finish(); // [劫機]
    this.scene = null;
    this.cockpit.detach(); // [駕駛艙]
    this.hijacked = false; // [劫機]
    game.audio?.crash?.(14);
    this.plane = null;
    this.panel.hidden = true;
    this.checklist.hidden = true; // [飛機啟動]
    this.cockpit.hover = null;
    o.userData.lightsOn = false;
    game.mode = 'onFoot';
    const x = o.position.x;
    const z = o.position.z;
    const ground = game.world.groundHeightAt(x, z);
    let spot = { x, z };
    for (let r = 4; r < 60; r += 4) {
      const a = r * 0.7;
      const tx = x + Math.cos(a) * r;
      const tz = z + Math.sin(a) * r;
      if (!game.world.footprints?.blocked(tx, tz, 0.6)) {
        spot = { x: tx, z: tz };
        break;
      }
    }
    game.player.teleport({ x: spot.x, y: game.world.groundHeightAt(spot.x, spot.z) || ground, z: spot.z, yaw: this.yaw, pitch: -0.25 });
    game._applyView();
    game.audio?.chime?.('fail');
    game.hud.showToast(`飛機墜毀了！（${reason}）`, 4000);
    game.life.hurt(85, 0);
  }

  update(dt, mouse) {
    const game = this.game;
    const o = this.plane.object;
    const input = game.input;
    const key = (code) => input.isDown?.(code) ?? input.keys?.has?.(code) ?? false;
    // ---- 操作 ----
    if (key('KeyW')) this.throttle = Math.min(1, this.throttle + dt * 0.6);
    if (key('KeyS')) this.throttle = Math.max(0, this.throttle - dt * 0.8);
    let rollIn = (key('KeyD') || key('ArrowRight') ? 1 : 0) - (key('KeyA') || key('ArrowLeft') ? 1 : 0);
    const pitchKeys = (key('ArrowUp') ? 1 : 0) - (key('ArrowDown') ? 1 : 0); // ↑ 抬頭、↓ 壓機頭（跟滑鼠一樣：往上看 = 往上飛）
    // [飛機啟動] 駕駛艙裡按住滑鼠右鍵：環顧四周（看頭頂的開關），這時候滑鼠不控制機頭
    const look = (this._look ??= { yaw: 0, pitch: 0, on: false });
    const free = !this.scene && game.view === 'first' && key('Mouse2');
    if (free) {
      look.yaw = Math.max(-2.2, Math.min(2.2, look.yaw - (mouse?.x ?? 0) * 0.0025));
      look.pitch = Math.max(-0.9, Math.min(1.35, look.pitch - (mouse?.y ?? 0) * 0.0025));
    } else {
      const k = Math.min(1, dt * 6);
      look.yaw -= look.yaw * k;
      look.pitch -= look.pitch * k;
    }
    if (free !== look.on) {
      look.on = free;
      game.hud.setMode({ driving: true, crosshair: free, speed: false });
    }
    let pitchIn = Math.max(-1, Math.min(1, pitchKeys - (free ? 0 : mouse?.y ?? 0) * 0.02));
    let brake = key('Space');
    if (this.scene) {
      // [劫機] 劇情中：沒有人操作，飛機自己平飛（在地上就煞車）
      rollIn = 0;
      pitchIn = 0;
      brake = !this.airborne;
      this.throttle = this.airborne ? (this._sceneThrottle ??= this.throttle) : 0;
      game.view = 'first';
      this.scene.update(dt, game);
      if (this.scene.done) this._endScene();
    } else this._sceneThrottle = undefined;
    this.rollIn = rollIn; // [駕駛艙]
    this.pitchIn = pitchIn;
    this.brake = brake;
    this.flightTime += dt;
    if (brake && !this.airborne) this.throttle = Math.max(0, this.throttle - dt * 2); // 地上踩煞車：油門一起收掉
    // [飛機啟動] 數字鍵：開關；APU、引擎轉速
    if (!this.scene) {
      for (const sw of SWITCHES) if (input.wasPressed(`Digit${sw.key}`) || input.wasPressed(`Numpad${sw.key}`)) this.press(sw.id);
      if (input.wasPressed('Digit9') || input.wasPressed('Numpad9')) this.press('auto');
    }
    this._aimSwitch(input);
    const autoText = this.sys.update(dt);
    if (autoText) game.hud.showToast(autoText, 2400);
    const sys = this.sys;
    if (!this.airborne && this.throttle > 0.3 && this.speed < 1 && !this._nagged) {
      this._nagged = true;
      if (!sys.running) game.hud.showToast(game.touchMode ? '引擎還沒啟動：點上面的「自動啟動」' : '引擎還沒啟動：按 9 自動檢查，或照 1～8 的順序', 3000);
      else if (sys.park) game.hud.showToast(game.touchMode ? '停留煞車還拉著：點上面的「放開煞車」' : '停留煞車還拉著：按 8 放開', 2600);
    }
    if (this.throttle < 0.1) this._nagged = false;
    this.engine.update(dt, { throttle: this.throttle, speed: this.speed, cockpit: game.view === 'first', power: (sys.eng[0] + sys.eng[1]) / 2 });
    this._updateChecklist();

    // ---- 速度 ----
    let accel = THRUST * this.throttle * sys.thrust - DRAG * this.speed * this.speed - G * Math.sin(this.pitch); // [飛機啟動] 引擎沒轉就沒有推力
    if (!this.airborne) accel -= ROLL_FRICTION + (brake ? BRAKE : 0) + (sys.park ? BRAKE * 2 : 0); // [飛機啟動] 停留煞車拉著不會動
    this.speed = Math.max(0, this.speed + accel * dt);

    // ---- 姿態 ----
    if (!this.airborne) {
      // 地上：前輪轉向（速度越快轉越少），速度夠了才能抬頭
      const steer = rollIn * Math.min(0.6, 6 / Math.max(this.speed, 6)) * Math.min(1, this.speed / 2);
      this.yaw -= steer * dt;
      this.roll += (0 - this.roll) * Math.min(1, dt * 4);
      const want = this.speed > this.liftoff ? Math.max(0, pitchIn) * 0.25 : 0;
      this.pitch += (want - this.pitch) * Math.min(1, dt * 2);
      if (this.speed > this.liftoff && this.pitch > 0.05) this.airborne = true;
    } else {
      this.roll += (rollIn * MAX_ROLL - this.roll) * Math.min(1, dt * 1.6);
      const authority = Math.min(1, this.speed / LIFTOFF);
      this.pitch += pitchIn * 0.55 * authority * dt;
      if (Math.abs(pitchIn) < 0.05) this.pitch -= this.pitch * 0.25 * dt; // 放開就慢慢回到水平（比較好開）
      // 失速：機頭往下掉、開始下沉
      if (this.speed < STALL) {
        this.pitch -= (STALL - this.speed) * 0.01 * dt;
        this.sink = Math.min(30, this.sink + (G * (1 - this.speed / STALL)) * dt);
      } else this.sink = Math.max(0, this.sink - 6 * dt);
      this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch));
      // 傾斜轉彎（往右傾 = 往右轉）
      this.yaw -= (G * Math.tan(this.roll) / Math.max(this.speed, 30)) * dt;
    }

    // ---- 位置 ----
    _euler.set(this.pitch, this.yaw, 0, 'YXZ');
    _q.setFromEuler(_euler);
    _forward.set(0, 0, -1).applyQuaternion(_q);
    const pos = o.position;
    pos.addScaledVector(_forward, this.speed * dt);
    pos.y -= this.sink * dt;
    if (pos.y > CEILING) {
      pos.y = CEILING;
      this.pitch = Math.min(this.pitch, 0);
    }
    this._keepInside(pos, dt);

    const world = game.world;
    const ground = world.groundHeightAt(pos.x, pos.z);
    const vertical = _forward.y * this.speed - this.sink; // 往上是正的
    this.vs = this.airborne ? vertical : 0; // [駕駛艙]
    if (this.airborne) {
      if (pos.y <= ground + GEAR_HEIGHT) {
        // 碰到地面：慢慢降落就是落地，太快、太斜就是墜毀
        if (-vertical > SAFE_SINK) return this._crash('下降太快');
        if (Math.abs(this.roll) > 0.35) return this._crash('機身太斜');
        if (this.pitch < -0.12) return this._crash('機頭朝下');
        pos.y = ground + GEAR_HEIGHT;
        this.airborne = false;
        this.pitch = Math.max(0, this.pitch);
        this.sink = 0;
        game.hud.showToast('落地了！空白鍵煞車，停下來按 F 下飛機', 2600);
      }
    } else {
      pos.y = ground + GEAR_HEIGHT;
    }
    // 撞到建築（機身中心那一點在建築裡面、又比屋頂低）
    const building = world.footprints?.buildingAt(pos.x, pos.z);
    if (building && pos.y < ground + (building.h ?? 10) && !building.aero && (this.airborne || this.speed > 8)) return this._crash('撞到大樓');
    if (!this.airborne && this.speed > 5 && building && !building.aero) return this._crash('撞到建築');

    o.userData.lightsOn = this.sys.lights; // [飛機啟動] 外部燈光（Airport 讓它閃）
    // ---- 模型 ----
    _euler.set(this.pitch, this.yaw, -this.roll, 'YXZ');
    o.quaternion.setFromEuler(_euler);
    this._syncPlayer();
    this._updatePanel(dt, pos.y - ground);
    // [飛機] 離地 40 公尺以上收起落架，低於 30 公尺放下來
    const gear = o.userData.gear;
    if (gear) {
      const h = pos.y - ground;
      const down = !this.airborne || h < 30 || (gear[0].visible && h < 40);
      if (gear[0].visible !== down) for (const m of gear) m.visible = down;
    }
    this._updateCockpit(dt, pos, pos.y - ground); // [駕駛艙]
  }

  /** [駕駛艙] 駕駛艙視角：儀表、油門桿、駕駛盤跟著現在的數值 */
  _updateCockpit(dt, pos, height) {
    if (this.game.view !== 'first') return;
    const s = this._cockpitState;
    s.speed = this.speed;
    s.height = Math.max(0, height);
    s.vs = this.vs;
    s.pitch = this.pitch;
    s.roll = this.roll;
    s.yaw = this.yaw;
    s.heading = (((-this.yaw * 180) / Math.PI) % 360 + 360) % 360;
    s.throttle = this.throttle;
    s.rollIn = this.rollIn;
    s.pitchIn = this.pitchIn;
    s.airborne = this.airborne;
    s.stall = this.airborne && this.speed < STALL;
    s.brake = this.brake;
    s.x = pos.x;
    s.z = pos.z;
    s.flightTime = this.flightTime;
    s.hijacked = this.hijacked;
    s.sys = this.sys; // [飛機啟動] 螢幕有沒有電、引擎轉速、開關
    s.night = this.game.dayNight?.lights ?? 0;
    const pts = this.airport.runway?.pts;
    s.runway = pts ? [pts[0], pts[pts.length - 1]] : null;
    if (!this._tower && !this.airport.tour) {
      const view = this.game.interiors?.skyView; // 台北 101 觀景台的位置（觀光飛行中會換成飛機的位置，所以不在飛行中才拿）
      if (view) this._tower = { x: view.x, z: view.z };
    }
    s.tower = this._tower ?? null;
    this.cockpit.update(dt, s);
  }

  /** 飛出地圖太遠：機頭慢慢轉回來 */
  _keepInside(pos, dt) {
    const b = this.game.world.roamBounds ?? this.game.world.playBounds; // [北台灣] 可以飛到整個北台灣
    if (!b) return;
    const margin = this.game.world.roamBounds ? 0 : 1200;
    const out = pos.x < b.minX - margin || pos.x > b.maxX + margin || pos.z < b.minZ - margin || pos.z > b.maxZ + margin;
    if (!out || !this.airborne) return;
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const want = Math.atan2(-(cx - pos.x), -(cz - pos.z));
    let diff = want - this.yaw;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    this.yaw += Math.sign(diff) * Math.min(Math.abs(diff), 0.3 * dt);
    if (!this._warned || performance.now() - this._warned > 8000) {
      this._warned = performance.now();
      this.game.hud.showToast('飛出地圖範圍了，自動轉回來', 2400);
    }
  }

  /** 玩家（看不見）跟著飛機走：小地圖、聲音、車流、存檔都用玩家的位置 */
  _syncPlayer() {
    const p = this.game.player.position;
    const o = this.plane.object.position;
    p.set(o.x, o.y, o.z);
    this.game.player.velocity.set(0, 0, 0);
  }

  updateCamera(dt) {
    const game = this.game;
    const cam = game.camera;
    const o = this.plane.object;
    if (game.view === 'first') {
      // [駕駛艙] 駕駛艙視角：坐在機長（左邊）的座位上，看得到儀表板和擋風玻璃外面
      this.cockpit.attach(o);
      if (this.scene) this.scene.camera(_offset, _target); // [劫機] 劇情中的鏡頭（飛機座標）
      else {
        _offset.copy(COCKPIT_EYE);
        const ly = this._look?.yaw ?? 0; // [飛機啟動] 按住右鍵環顧
        const lp = (this._look?.pitch ?? 0) - COCKPIT_LOOK_DOWN;
        _target.set(COCKPIT_EYE.x - Math.sin(ly) * Math.cos(lp) * 10, COCKPIT_EYE.y + Math.sin(lp) * 10, COCKPIT_EYE.z - Math.cos(ly) * Math.cos(lp) * 10);
      }
      _offset.applyQuaternion(o.quaternion).add(o.position);
      cam.position.copy(_offset);
      _target.applyQuaternion(o.quaternion).add(o.position);
      cam.up.set(0, 1, 0).applyQuaternion(o.quaternion);
      cam.lookAt(_target);
      cam.up.set(0, 1, 0);
      this._camReady = false;
      return;
    }
    this.cockpit.detach(); // [駕駛艙] 機外視角：內飾拿掉
    // 機外：在後上方跟著（只跟著方向，不跟著傾斜，比較不會暈）
    _euler.set(0, this.yaw, 0, 'YXZ');
    _q.setFromEuler(_euler);
    _offset.set(0, 13 + Math.max(0, this.pitch) * 10, 52).applyQuaternion(_q).add(o.position);
    const groundAt = game.world.groundHeightAt(_offset.x, _offset.z) + 2;
    if (_offset.y < groundAt) _offset.y = groundAt;
    if (!this._camReady) {
      this._camPos.copy(_offset);
      this._camReady = true;
    } else this._camPos.lerp(_offset, Math.min(1, dt * 4));
    cam.position.copy(this._camPos);
    _target.set(0, 5, -30).applyQuaternion(_q).add(o.position);
    cam.lookAt(_target);
  }

  _updatePanel(dt, height) {
    this._panelTimer -= dt;
    if (this._panelTimer > 0) return;
    this._panelTimer = 0.1;
    const kmh = Math.round(this.speed * 3.6);
    const sys = this.sys;
    const state = !sys.running && !this.airborne ? (this.game.touchMode ? '冷艙：點上面的「自動啟動」' : '冷艙：照左邊的檢查表啟動引擎') : sys.park && !this.airborne ? (this.game.touchMode ? '停留煞車拉著' : '停留煞車拉著（8 放開）') : !this.airborne ? (this.speed > this.liftoff ? (this.game.touchMode ? '可以起飛了：按住「抬頭」' : '可以起飛了：滑鼠往上（或按 ↑）抬頭') : '地面滑行') : this.speed < STALL ? '⚠ 失速！加油門、壓機頭' : !sys.running ? '⚠ 引擎沒有運轉：滑翔中' : '飛行中';
    this.panel.innerHTML = `<b>GO 航空 客機</b><span>時速 ${kmh} 公里</span><span>高度 ${Math.max(0, Math.round(height))} 公尺</span><span>油門 ${Math.round(this.throttle * 100)}%</span><em>${state}</em><small>W/S 油門・A/D 轉彎・滑鼠上下 機頭・空白鍵 煞車・V 視角・${this.airborne ? 'F 跳傘' : 'F 下飛機'}</small>`;
    this.panel.classList.toggle('warn', this.airborne && this.speed < STALL);
    this.panel.hidden = this.game.view === 'first'; // [駕駛艙] 駕駛艙視角看儀表板就好（右邊的螢幕不會被擋住）
  }
}
