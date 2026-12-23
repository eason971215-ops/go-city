import { Euler, Quaternion, Raycaster, Vector3 } from 'three';
import { LIVERIES, makeAirliner } from '../transit/Airport.js';
import { PlaneSystems, SWITCHES } from '../transit/PlaneSystems.js';
import { COCKPIT_LOOK_DOWN } from '../transit/PlaneCockpit.js';
import { DRIVING, SEATED, applyPose } from '../player/Poses.js';
import { MIN_JUMP_HEIGHT } from '../player/Skydive.js';
import { damp } from '../utils/math.js';

/**
 * [副駕駛] 多人連線的飛機：一個人開（機長），一個人坐副駕駛。
 *
 * - 別的玩家開的飛機：我這邊畫一架「影子飛機」跟著他傳來的位置飛（塗裝一樣、起落架、外部燈光也一樣）；
 *   他開走的是停機坪上哪一架，我這邊那一架就先藏起來（不會疊兩架），他停好後搬到他停的地方。
 * - 走到別人停著（或慢慢滑行）的飛機旁邊按 F：坐上副駕駛座（右邊），看到的儀表、開關和機長一樣。
 * - 副駕駛可以幫忙按開關（數字鍵 1～9、點左邊的檢查表，或按住滑鼠右鍵看頭頂、對準按 E），機長那邊真的會打開。
 * - 飛機在空中、離地 60 公尺以上時按 F 跳傘；機長跳傘或下飛機，副駕駛也一起下（空中就跳傘）。
 * - 機長、副駕駛坐在駕駛艙裡給大家看（機長在左、副駕駛在右）。
 */

const BOARD_REACH = 24; // 離機身中心多近可以按 F 上副駕駛
const STALE = 6000;
const PILOT_SEAT = new Vector3(-0.62, 2.605, -15.07); // 腳底的位置（飛機座標；眼睛在 3.86）
const COPILOT_SEAT = new Vector3(0.62, 2.605, -15.07);
export const COPILOT_EYE = new Vector3(0.62, 3.86, -15.05);

const _euler = new Euler(0, 0, 0, 'YXZ');
const _q = new Quaternion();
const _v = new Vector3();
const _offset = new Vector3();
const _target = new Vector3();
const _ray = new Raycaster();
const _center = { x: 0, y: 0 };
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const num = (v, d = 0) => (Number.isFinite(+v) ? +v : d);

export class SharedPlanes {
  constructor(mp) {
    this.mp = mp;
    this.game = mp.game;
    this.shadows = new Map(); // 玩家 id → { plane, cur, slot, last }
    this.cop = null; // 我坐副駕駛：{ id, name, lookYaw, lookPitch, camReady }
    this.sys = new PlaneSystems(); // 副駕駛看到的開關（照機長傳來的）
    this.panel = null;
    this._camPos = new Vector3();
    this._state = {};
  }

  get airport() {
    return this.game.transit?.airport ?? null;
  }

  get pilot() {
    return this.game.transit?.pilot ?? null;
  }

  // ---------- 每格：影子飛機、坐在駕駛艙裡的人 ----------

  update(dt, inside) {
    const now = performance.now();
    for (const [id, sh] of this.shadows) {
      if (!this.mp.players.has(id)) this._dropShadow(id, sh);
    }
    for (const p of this.mp.players.values()) {
      const a = p.avatar;
      const s = a.state;
      const fresh = s && now - a.seen < STALE;
      if (fresh && s.m === 'plane' && this.airport) {
        const sh = this._shadow(p.id, num(s.lv));
        this._claimSlot(sh, s.si);
        if (sh.posed) sh.posed = false; // 我坐在這架上：這一格已經先擺好了（updateCopilot）
        else this._pose(sh, s, dt);
        sh.plane.visible = !inside;
        sh.plane.userData.lightsOn = Boolean(s.sy?.[5]);
        const gear = sh.plane.userData.gear;
        const down = !s.gd ? false : true;
        if (gear && gear[0].visible !== down) for (const m of gear) m.visible = down;
        sh.last = s;
        if (!inside) {
          a.seatPlane(sh.plane.matrixWorld, PILOT_SEAT, DRIVING);
          a.tag.visible = true;
          a.tag.position.copy(sh.plane.position).y += 9;
        }
      } else {
        const sh = this.shadows.get(p.id);
        if (sh) this._dropShadow(p.id, sh, !fresh);
      }
    }
    this.near = this._findBoard();
    // 副駕駛（別人，或我）坐在誰的飛機上
    for (const p of this.mp.players.values()) {
      const a = p.avatar;
      const s = a.state;
      if (!s || s.m !== 'copilot' || now - a.seen > STALE || inside) continue;
      const plane = this._planeOf(s.of);
      if (!plane) {
        a.character.root.visible = false;
        continue;
      }
      a.seatPlane(plane.matrixWorld, COPILOT_SEAT, SEATED);
      a.tag.visible = !this._isMine(s.of); // 坐在我的飛機上：名字不用飄在駕駛艙裡
      a.tag.position.copy(plane.position).y += 11;
    }
  }

  /** 某位玩家（或我）正在開的飛機，在我的畫面上是哪一架 */
  _planeOf(id) {
    if (this._isMine(id)) {
      const o = this.pilot.plane.object;
      o.updateMatrixWorld(true); // 這一格飛機已經動了（還沒畫）：座位跟著這一格的位置
      return o;
    }
    const sh = this.shadows.get(id);
    return sh?.plane.visible ? sh.plane : null;
  }

  _isMine(id) {
    return id === this.mp.id && this.game.mode === 'flying' && Boolean(this.pilot?.plane);
  }

  _shadow(id, lv) {
    let sh = this.shadows.get(id);
    if (sh && sh.lv === lv) return sh;
    if (sh) this.airport.group.remove(sh.plane);
    const plane = makeAirliner(LIVERIES[lv % LIVERIES.length] ?? LIVERIES[0]);
    plane.name = 'RemoteAirliner';
    this.airport.group.add(plane); // 放在機場的 group：遠的時候不畫窗戶線條、外部燈光會閃（Airport._lod）
    sh = { ...(sh ?? {}), id, plane, lv, cur: null };
    this.shadows.set(id, sh);
    return sh;
  }

  /** 他開的是停機坪上的哪一架：我這邊那一架先藏起來（每個人一開始停的飛機一樣） */
  _claimSlot(sh, si) {
    const air = this.airport;
    const index = Number.isInteger(si) && si >= 0 && si < (air.baseSlots ?? 0) ? si : -1;
    const slot = index >= 0 ? air.slots[index] : null;
    if (sh.slot === slot) return;
    this._releaseSlot(sh);
    if (!slot || slot === this.pilot?.plane || slot.remote) return; // 我也在開同一架：不藏
    sh.slot = slot;
    slot.remote = true;
    air.takeSlot(slot);
    slot.object.visible = false;
  }

  /** 他不開了：我這邊那一架停到他最後停的地方（在空中不見了 = 墜毀，過一陣子停機位補一架） */
  _releaseSlot(sh, crashed = false) {
    const slot = sh.slot;
    if (!slot) return;
    sh.slot = null;
    slot.remote = false;
    const air = this.airport;
    const s = this._lastPlane?.get(sh.id) ?? sh.last; // 他最後傳來的位置（不一定畫過）
    if (crashed || (s && s.ab)) {
      air.wreckSlot(slot);
      return;
    }
    if (s) {
      slot.object.position.set(num(s.x), this.game.world.groundHeightAt(num(s.x), num(s.z)), num(s.z));
      slot.object.rotation.set(0, num(s.yaw), 0);
    }
    slot.object.visible = true;
    for (const m of slot.object.userData.gear ?? []) m.visible = true;
    air.parkSlot(slot);
  }

  _dropShadow(id, sh, stale = false) {
    this._releaseSlot(sh, stale && (this._lastPlane?.get(id) ?? sh.last)?.ab);
    this._lastPlane?.delete(id);
    this.airport?.group.remove(sh.plane);
    this.shadows.delete(id);
  }

  /** 影子飛機的位置：照著速度往前推（每 0.1 秒才收到一次），再慢慢靠過去，不會一頓一頓 */
  _pose(sh, s, dt) {
    const age = Math.min(0.4, (performance.now() - (s._at ??= performance.now())) / 1000);
    const yaw = num(s.yaw);
    const pt = num(s.pt);
    const sp = num(s.sp);
    const tx = num(s.x) - Math.sin(yaw) * Math.cos(pt) * sp * age;
    const ty = num(s.y) + num(s.vs) * age;
    const tz = num(s.z) - Math.cos(yaw) * Math.cos(pt) * sp * age;
    let c = sh.cur;
    if (!c || (c.x - tx) ** 2 + (c.z - tz) ** 2 > 3600) c = sh.cur = { x: tx, y: ty, z: tz, yaw, pt, rl: num(s.rl) };
    c.x = damp(c.x, tx, 8, dt);
    c.y = damp(c.y, ty, 8, dt);
    c.z = damp(c.z, tz, 8, dt);
    const k = Math.min(1, dt * 8);
    c.yaw += wrap(yaw - c.yaw) * k;
    c.pt += (pt - c.pt) * k;
    c.rl += (num(s.rl) - c.rl) * k;
    const o = sh.plane;
    o.position.set(c.x, c.y, c.z);
    _euler.set(c.pt, c.yaw, -c.rl, 'YXZ');
    o.quaternion.setFromEuler(_euler);
    o.updateMatrixWorld(true);
  }

  /** 收到別人的位置（記下收到的時間，給 _pose 往前推） */
  note(s) {
    if (s?.m !== 'plane') return;
    s._at = performance.now();
    this._lastPlane ??= new Map();
    this._lastPlane.set(s.id, s); // 機長最後一次傳來的飛機位置（他跳傘時，副駕駛照這個位置跳）
  }

  /** 機長最後的飛機位置：{ x, y, z, yaw, height, sp, vs } */
  _lastOf(id) {
    const s = this._lastPlane?.get(id);
    if (!s) return null;
    const x = num(s.x);
    const z = num(s.z);
    const y = num(s.y);
    return { x, y, z, yaw: num(s.yaw), sp: num(s.sp), vs: num(s.vs), height: y - this.game.world.groundHeightAt(x, z) };
  }

  // ---------- 我是機長：傳給大家 ----------

  /** 我在開飛機：要傳的資料（Multiplayer._myState 用） */
  myPlane() {
    const pp = this.pilot;
    if (!pp?.plane) return null;
    const o = pp.plane.object;
    const air = this.airport;
    const r = (v) => Math.round(v * 100) / 100;
    const r3 = (v) => Math.round(v * 1000) / 1000;
    const index = air.slots.indexOf(pp.plane);
    const gear = o.userData.gear;
    return {
      m: 'plane',
      si: index >= 0 && index < (air.baseSlots ?? 0) ? index : -1,
      lv: o.userData.liveryIndex ?? 0,
      x: r(o.position.x),
      y: r(o.position.y),
      z: r(o.position.z),
      yaw: r3(pp.yaw),
      pt: r3(pp.pitch),
      rl: r3(pp.roll),
      sp: r(pp.speed),
      vs: r(pp.vs ?? 0),
      th: r(pp.throttle),
      ri: r(pp.rollIn ?? 0),
      pi: r(pp.pitchIn ?? 0),
      br: pp.brake ? 1 : 0,
      ab: pp.airborne ? 1 : 0,
      gd: !gear || gear[0].visible ? 1 : 0,
      hj: pp.hijacked ? 1 : 0,
      ft: Math.round(pp.flightTime ?? 0),
      sy: pp.sys.snapshot(),
    };
  }

  /** 副駕駛幫我按了開關 */
  onSwitch(data) {
    const p = this.mp.players.get(data.id);
    const s = p?.avatar.state;
    if (!p || s?.m !== 'copilot' || s.of !== this.mp.id || !this._isMine(this.mp.id)) return;
    this.pilot.press(String(data.sw ?? ''), p.name);
  }

  // ---------- 我是副駕駛 ----------

  /** 走路時按 F：旁邊有別人的飛機（停著或慢慢滑行）就坐上副駕駛座 */
  tryBoard() {
    const g = this.game;
    const best = this._findBoard();
    if (!best) return false;
    const s = best.avatar.state;
    if (s.ab || num(s.sp) > 4) {
      g.hud.showToast(`${best.name} 的飛機在動，等它停下來再上`, 2200);
      return true;
    }
    if ((g.police?.stars ?? 0) > 0) {
      g.hud.showToast('被通緝時不能上別人的飛機，先甩掉警察', 2400);
      return true;
    }
    for (const o of this.mp.players.values()) {
      if (o.avatar.state?.m === 'copilot' && o.avatar.state.of === best.id) {
        g.hud.showToast(`${best.name} 的副駕駛座有人了`, 2000);
        return true;
      }
    }
    this.cop = { id: best.id, name: best.name, lookYaw: 0, lookPitch: 0, camReady: false };
    g.weapons?.holster?.(true);
    g.mode = 'copilot';
    g.player.velocity.set(0, 0, 0);
    g._nearbyVehicle = null;
    g._nearbyDoor = null;
    g.view = 'first';
    g._applyView();
    g.audio?.door();
    this.pilot?.engine.start();
    this.sys.load(s.sy);
    this._panel().hidden = false;
    g.hud.showToast(
      g.touchMode
        ? `你坐上 ${best.name} 的飛機（副駕駛）。點左邊的檢查表幫忙開開關，「下飛機」離開`
        : `你坐上 ${best.name} 的飛機（副駕駛）。按住滑鼠右鍵看四周、對準開關按 E（或 1～9）幫忙按；F 下飛機`,
      4500,
    );
    return true;
  }

  /** 旁邊（24 公尺內）有沒有別人的飛機（給畫面提示「F 坐 ○○ 的飛機」） */
  _findBoard() {
    const g = this.game;
    if (this.cop || g.mode !== 'onFoot' || g.interiors?.active || g.skydive?.active) return null;
    const p = g.player.position;
    let best = null;
    let bestD = BOARD_REACH;
    for (const pl of this.mp.players.values()) {
      const sh = this.shadows.get(pl.id);
      if (!sh?.plane.visible || pl.avatar.state?.m !== 'plane') continue;
      const o = sh.plane.position;
      const d = Math.hypot(o.x - p.x, o.z - p.z);
      if (d < bestD && Math.abs(o.y - p.y) < 8) {
        bestD = d;
        best = pl;
      }
    }
    return best;
  }

  /** 畫面下方：走路、開車的按鍵說明都收起來（副駕駛的說明在右下角的面板）；第一人稱有準心可以對準開關 */
  applyHud() {
    const hud = this.game.hud;
    hud.setMode({ driving: true, crosshair: this.game.view === 'first', speed: false });
    hud.el.hintDrive.hidden = true;
  }

  /** 副駕駛幫機長按開關 */
  press(id) {
    const c = this.cop;
    if (!c || (!SWITCHES.some((s) => s.id === id) && id !== 'auto')) return;
    this.mp.send({ t: 'psw', id: this.mp.id, to: c.id, sw: id });
    this.game.audio?.chime?.('toggle');
  }

  /** 副駕駛按 F：地上下飛機（右邊機門）、空中跳傘 */
  onUse() {
    const c = this.cop;
    if (!c) return false;
    const g = this.game;
    const s = this.mp.players.get(c.id)?.avatar.state;
    const at = this._at(c.id);
    if (!s || !at) {
      this._leave(null);
      return true;
    }
    if (s.ab) {
      if (at.height < MIN_JUMP_HEIGHT) g.hud.showToast(`太低了，不能跳傘（離地至少 ${MIN_JUMP_HEIGHT} 公尺）`, 2000);
      else this._leave(at, true);
      return true;
    }
    if (num(s.sp) > 4) {
      g.hud.showToast('飛機還在滑行，停下來再下', 2000);
      return true;
    }
    this._leave(at, false);
    return true;
  }

  /** 每格（Game 在 mode === 'copilot' 時呼叫） */
  updateCopilot(dt, mouse) {
    const c = this.cop;
    const g = this.game;
    if (!c) {
      g.mode = 'onFoot';
      return;
    }
    const pl = this.mp.players.get(c.id);
    const a = pl?.avatar;
    const s = a?.state;
    const sh = this.shadows.get(c.id);
    if (!this.mp.connected || !s || s.m !== 'plane' || performance.now() - a.seen > STALE || !sh) {
      // 機長下飛機、跳傘、離開：空中就跟著跳傘（照他最後傳來的飛機位置）
      const last = this._lastOf(c.id);
      const air = Boolean(last) && last.height > MIN_JUMP_HEIGHT * 0.5;
      g.hud.showToast(air ? `${c.name} 跳出去了！你也跳傘了，記得開傘（空白鍵）` : `${c.name} 下飛機了`, 3000);
      this._leave(last, air);
      return;
    }
    // 鏡頭在 Multiplayer.update 之前算：先把這一格的飛機擺好，不然鏡頭會落後一格（飛快的時候差好幾公尺）
    if (sh.cur) {
      this._pose(sh, s, dt);
      sh.posed = true;
    }
    const plane = sh.plane;
    g.player.position.copy(plane.position);
    g.player.velocity.set(0, 0, 0);
    // 看四周：滑鼠（手機拖曳）
    c.lookYaw = Math.max(-2.4, Math.min(2.4, c.lookYaw - (mouse?.x ?? 0) * 0.0025));
    c.lookPitch = Math.max(-1, Math.min(1.35, c.lookPitch - (mouse?.y ?? 0) * 0.0025));
    // 開關：數字鍵、對準按 E
    const input = g.input;
    for (const sw of SWITCHES) if (input.wasPressed(`Digit${sw.key}`) || input.wasPressed(`Numpad${sw.key}`)) this.press(sw.id);
    if (input.wasPressed('Digit9') || input.wasPressed('Numpad9')) this.press('auto');
    this.sys.load(s.sy);
    this._aim(input, plane);
    // 儀表、聲音
    const cockpit = this.pilot.cockpit;
    const ground = g.world.groundHeightAt(plane.position.x, plane.position.z);
    const st = this._state;
    const cur = sh.cur;
    st.speed = num(s.sp);
    st.height = Math.max(0, plane.position.y - ground - 3);
    st.vs = num(s.vs);
    st.pitch = cur.pt;
    st.roll = cur.rl;
    st.yaw = cur.yaw;
    st.heading = (((-cur.yaw * 180) / Math.PI) % 360 + 360) % 360;
    st.throttle = num(s.th);
    st.rollIn = num(s.ri);
    st.pitchIn = num(s.pi);
    st.airborne = Boolean(s.ab);
    st.stall = Boolean(s.ab) && st.speed < 55;
    st.brake = Boolean(s.br);
    st.x = plane.position.x;
    st.z = plane.position.z;
    st.flightTime = num(s.ft);
    st.hijacked = Boolean(s.hj);
    st.sys = this.sys;
    st.night = g.dayNight?.lights ?? 0;
    const pts = this.airport.runway?.pts;
    st.runway = pts ? [pts[0], pts[pts.length - 1]] : null;
    st.tower = this.pilot._tower ?? null;
    if (g.view === 'first') cockpit.update(dt, st);
    this.pilot.engine.update(dt, { throttle: st.throttle, speed: st.speed, cockpit: g.view === 'first', power: (this.sys.eng[0] + this.sys.eng[1]) / 2 });
    this.pilot._updateChecklist(this.sys, g.playing && !(st.airborne && this.sys.running), `副駕駛（${c.name} 駕駛）`);
    this._updatePanel(st, c);
  }

  /** 準心對到頭頂、操縱台的開關：E（或滑鼠左鍵）幫機長按 */
  _aim(input, plane) {
    const g = this.game;
    const cockpit = this.pilot.cockpit;
    let id = null;
    if (g.view === 'first' && cockpit.plane === plane && cockpit.hotspots?.length) {
      _ray.setFromCamera(_center, g.camera);
      _ray.far = 2.6;
      id = _ray.intersectObjects(cockpit.hotspots, false)[0]?.object.userData.sw ?? null;
    }
    if (id !== cockpit.hover) {
      cockpit.hover = id;
      cockpit._ohKey = null;
      const sw = SWITCHES.find((x) => x.id === id);
      g.hud.setPrompt(sw ? 'custom' : null, sw ? `<kbd>E</kbd> 幫機長按：${sw.label}` : null);
    }
    if (id && (input.wasPressed('KeyE') || input.wasPressed('Mouse0'))) this.press(id);
  }

  _panel() {
    if (!this.panel) {
      this.panel = document.createElement('div');
      this.panel.className = 'plane-panel copilot-panel';
      this.panel.hidden = true;
      (document.getElementById('hud') ?? document.body).appendChild(this.panel);
    }
    return this.panel;
  }

  _updatePanel(st, c) {
    const el = this._panel();
    this._panelTimer = (this._panelTimer ?? 0) - 1;
    if (this._panelTimer > 0) return;
    this._panelTimer = 6;
    const hint = this.game.touchMode ? '拖曳畫面看四周・「下飛機」離開' : `滑鼠看四周・對準開關按 E・1～9 開關・V 視角・${st.airborne ? 'F 跳傘' : 'F 下飛機'}`;
    el.innerHTML = `<b>副駕駛　機長：${c.name}</b><span>時速 ${Math.round(st.speed * 3.6)} 公里</span><span>高度 ${Math.round(st.height)} 公尺</span><span>油門 ${Math.round(st.throttle * 100)}%</span><em>${st.airborne ? (st.stall ? '⚠ 失速！' : '飛行中') : this.sys.running ? '地面滑行' : '引擎還沒啟動'}</em><small>${hint}</small>`;
    el.classList.toggle('warn', st.stall);
    el.hidden = false;
  }

  /** 副駕駛的鏡頭：第一人稱坐在右邊座位；第三人稱在飛機後上方 */
  updateCamera(dt) {
    const g = this.game;
    const c = this.cop;
    const plane = c && this.shadows.get(c.id)?.plane;
    if (!plane) return;
    const cam = g.camera;
    const cockpit = this.pilot.cockpit;
    if (g.view === 'first') {
      cockpit.attach(plane);
      _offset.copy(COPILOT_EYE);
      const lp = c.lookPitch - COCKPIT_LOOK_DOWN;
      _target.set(COPILOT_EYE.x - Math.sin(c.lookYaw) * Math.cos(lp) * 10, COPILOT_EYE.y + Math.sin(lp) * 10, COPILOT_EYE.z - Math.cos(c.lookYaw) * Math.cos(lp) * 10);
      _offset.applyQuaternion(plane.quaternion).add(plane.position);
      _target.applyQuaternion(plane.quaternion).add(plane.position);
      cam.position.copy(_offset);
      cam.up.set(0, 1, 0).applyQuaternion(plane.quaternion);
      cam.lookAt(_target);
      cam.up.set(0, 1, 0);
      c.camReady = false;
      return;
    }
    if (cockpit.plane === plane) cockpit.detach();
    const yaw = (this.shadows.get(c.id)?.cur?.yaw ?? 0) + c.lookYaw;
    _euler.set(0, yaw, 0, 'YXZ');
    _q.setFromEuler(_euler);
    _offset.set(0, 13 + Math.max(0, c.lookPitch) * 20, 52).applyQuaternion(_q).add(plane.position);
    const groundAt = g.world.groundHeightAt(_offset.x, _offset.z) + 2;
    if (_offset.y < groundAt) _offset.y = groundAt;
    if (!c.camReady) {
      this._camPos.copy(_offset);
      c.camReady = true;
    } else this._camPos.lerp(_offset, Math.min(1, dt * 4));
    cam.position.copy(this._camPos);
    _target.set(0, 5, -30).applyQuaternion(_q).add(plane.position);
    cam.lookAt(_target);
  }

  /** 我坐的這架影子飛機現在在哪裡（畫面上的位置） */
  _at(id) {
    const sh = this.shadows.get(id);
    const s = this.mp.players.get(id)?.avatar.state;
    if (!sh?.cur) return null;
    const p = sh.plane.position;
    return { x: p.x, y: p.y, z: p.z, yaw: sh.cur.yaw, sp: num(s?.sp), vs: num(s?.vs), height: p.y - this.game.world.groundHeightAt(p.x, p.z) };
  }

  /** 下飛機（at = null：直接站在原地；不然從右邊機門下來）；jump：空中跳傘 */
  _leave(at, jump = false) {
    const g = this.game;
    const c = this.cop;
    this.cop = null;
    const cockpit = this.pilot?.cockpit;
    if (cockpit?.plane && cockpit.plane.name === 'RemoteAirliner') cockpit.detach();
    if (cockpit) cockpit.hover = null;
    this.pilot?.engine.stop();
    if (this.pilot) this.pilot.checklist.hidden = true;
    this._panel().hidden = true;
    g.hud.setPrompt(null);
    if (g.mode === 'copilot') g.mode = 'onFoot';
    if (!at) {
      g._applyView();
      return;
    }
    const yaw = at.yaw;
    const side = { x: Math.cos(yaw), z: -Math.sin(yaw) }; // 右邊
    if (jump) {
      const sp = at.sp * 0.35;
      g._applyView();
      g.skydive.start({
        x: at.x + side.x * 7,
        y: at.y - 2,
        z: at.z + side.z * 7,
        yaw,
        vx: -Math.sin(yaw) * sp,
        vy: Math.min(0, at.vs * 0.35),
        vz: -Math.cos(yaw) * sp,
      });
      return;
    }
    const x = at.x + side.x * 6;
    const z = at.z + side.z * 6;
    const y = g.world.groundHeightAt(x, z);
    g.player.teleport({ x, y, z, yaw, pitch: g.view === 'third' ? -0.25 : 0 });
    g.character?.setFacing?.(yaw);
    g._applyView();
    g.audio?.door();
  }

  /** 離開世界：影子飛機拿掉、藏起來的飛機放回去 */
  clear() {
    if (this.cop) {
      const at = this._at(this.cop.id) ?? this._lastOf(this.cop.id);
      this._leave(at, Boolean(at) && at.height > MIN_JUMP_HEIGHT * 0.5);
    }
    for (const [id, sh] of this.shadows) this._dropShadow(id, sh, true);
  }
}

/** 給 Avatar 用：坐在飛機的座位上（matrix 是飛機的 matrixWorld，seat 是腳底的位置） */
export function seatAvatarInPlane(avatar, matrix, seat, pose) {
  const ch = avatar.character;
  avatar._rig ??= {
    hips: [ch.leftLeg.hip, ch.rightLeg.hip],
    knees: [ch.leftLeg.knee, ch.rightLeg.knee],
    shoulders: [ch.leftArm.shoulder, ch.rightArm.shoulder],
    elbows: [ch.leftArm.elbow, ch.rightArm.elbow],
    body: ch.body,
    torso: ch.torso,
  };
  _v.copy(seat).applyMatrix4(matrix);
  ch.root.position.copy(_v);
  _q.setFromRotationMatrix(matrix);
  ch.root.quaternion.copy(_q);
  applyPose(avatar._rig, pose);
  ch.root.visible = true;
  if (avatar.weapon) avatar.weapon.visible = false;
  avatar.seated = true;
}
