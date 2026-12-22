import { Vector3 } from 'three';
import { CharacterModel } from '../player/CharacterModel.js';
import { completeLook } from '../player/People.js';
import { DRIVING, HANDS_UP, SCARED_SEAT, STAND, applyPose, mixPose, walkPose } from '../player/Poses.js';
import { createRandom } from '../utils/random.js';
import { COCKPIT_EYE, COCKPIT_LOOK_DOWN } from './PlaneCockpit.js';

/**
 * [劫機] 劫機的劇情動作（兩段）：
 *
 * 1. CabinScene（觀光飛行的客艙，室內）：玩家衝到駕駛艙門前 → 空服員轉過來、舉起雙手 →
 *    往旁邊退開 → 刷卡把駕駛艙門打開。Airport 在這段時間設 hijackScene，Game._busy 會擋住玩家的操作。
 * 2. CockpitScene（外面世界的那架飛機，駕駛艙內飾 PlaneCockpit）：鏡頭從門口走進駕駛艙 →
 *    機長、副駕駛回頭 → 舉起雙手 → 一個一個站起來、舉著手從駕駛艙門走出去 → 門關上 →
 *    玩家坐上機長的座位，接手開飛機（PlanePilot）。這段時間飛機自己平飛（沒有人操作），按 F 可以跳過。
 *
 * 對白是遊戲原創的。人物用和室內店員一樣的 CharacterModel，姿勢用 Poses.js（上下車共用的那一套）。
 */

const smooth = (t) => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};
const span = (t, a, b) => smooth((t - a) / (b - a));

/** CharacterModel 的關節（applyPose 用） */
function rigOf(model) {
  return {
    hips: [model.leftLeg.hip, model.rightLeg.hip],
    knees: [model.leftLeg.knee, model.rightLeg.knee],
    shoulders: [model.leftArm.shoulder, model.rightArm.shoulder],
    elbows: [model.leftArm.elbow, model.rightArm.elbow],
    body: model.body,
    torso: model.torso,
  };
}

/** 往目標走（每秒 speed 公尺），回傳到了沒有；actor.yaw 面向走的方向（CharacterModel 面向 −Z） */
function walkTo(actor, x, z, speed, dt, face = true) {
  const dx = x - actor.x;
  const dz = z - actor.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.02) return true;
  const step = Math.min(d, speed * dt);
  actor.x += (dx / d) * step;
  actor.z += (dz / d) * step;
  actor.phase += step * 5.2;
  if (face) {
    let want = Math.atan2(-dx, -dz);
    let diff = Math.atan2(Math.sin(want - actor.yaw), Math.cos(want - actor.yaw));
    actor.yaw += diff * Math.min(1, dt * 8);
  }
  return false;
}

// ---------------------------------------------------------------------------
// 1. 客艙：空服員讓開、開門

export class CabinScene {
  /** room：InteriorSystem 現在的房間；people：InteriorSystem 建好的人物（和 room.people 同一個順序） */
  constructor(game, onDone) {
    this.game = game;
    this.onDone = onDone;
    this.t = 0;
    this.done = false;
    this._said = new Set();
    const interiors = game.interiors;
    const room = interiors.room;
    const index = room?.people.findIndex((p) => p.tag === 'attendant') ?? -1;
    const model = index >= 0 ? interiors._people?.[index] : null;
    this.door = room?.objects.find((o) => o.name === 'CockpitDoor') ?? null;
    this.attendant = model
      ? { model, rig: rigOf(model), x: room.people[index].x, z: room.people[index].z, yaw: room.people[index].yaw, phase: 0, pose: { ...STAND }, from: { ...STAND } }
      : null;
    // 玩家站到門前、面向駕駛艙門
    const p = game.player.position;
    this._player = { x: p.x, z: p.z };
    game.player.teleport({ x: 0, y: 0, z: -game.interiors.room.D + 2.45, yaw: 0, pitch: game.view === 'third' ? -0.2 : -0.05 });
    game.character?.setFacing?.(0);
    game.player.velocity.set(0, 0, 0);
  }

  _say(at, text, ms = 2200) {
    if (this.t < at || this._said.has(at)) return;
    this._said.add(at);
    this.game.hud.showToast(text, ms);
  }

  update(dt) {
    if (this.done) return;
    this.t += dt;
    const t = this.t;
    const game = this.game;
    const armed = Boolean(game.weapons?.hasGun); // [武器] 亮出槍
    this._say(0, armed ? '你（亮出槍）：「不准動！打開駕駛艙門！」' : '你：「讓開！我要進駕駛艙！」', 1600);
    this._say(0.7, armed ? '空服員：「好、好！不要開槍……」' : '空服員：「請、請不要衝動！」', 1800);
    this._say(1.9, '空服員：「好……我幫你開門……」', 1800);
    const a = this.attendant;
    if (a) {
      const p = game.player.position;
      const toPlayer = Math.atan2(-(p.x - a.x), -(p.z - a.z));
      if (t < 1.2) {
        // 轉過來、舉起雙手
        let diff = Math.atan2(Math.sin(toPlayer - a.yaw), Math.cos(toPlayer - a.yaw));
        a.yaw += diff * Math.min(1, dt * 6);
        mixPose(STAND, HANDS_UP, span(t, 0.3, 0.9), a.pose);
      } else if (t < 2.2) {
        // 舉著手往旁邊退（面向玩家，倒退走）
        const arrived = walkTo(a, -1.45, game.interiors.room.D * -1 + 1.35, 0.8, dt, false);
        a.yaw = toPlayer;
        if (arrived) Object.assign(a.pose, HANDS_UP);
        else walkPose(a.phase, 0, a.pose, HANDS_UP);
      } else {
        // 一隻手伸去刷卡開門
        a.yaw += (Math.atan2(-(0 - a.x), -(-game.interiors.room.D - a.z)) - a.yaw) * Math.min(1, dt * 4);
        mixPose(HANDS_UP, { ...HANDS_UP, armR: 1.4, elbowR: 0.2, outR: -0.2 }, span(t, 2.2, 2.6), a.pose);
      }
      a.model.root.position.set(a.x, 0, a.z);
      a.model.setFacing(a.yaw);
      a.model.head.rotation.set(0, 0, 0);
      applyPose(a.rig, a.pose);
    }
    if (this.door) this.door.rotation.y = -1.45 * span(t, 2.3, 3.1); // 門往客艙這邊打開
    // 玩家的視線：先看空服員，她去開門時再看門
    if (a) {
      const p = game.player.position;
      const atHer = Math.atan2(-(a.x - p.x), -(a.z - p.z));
      const look = atHer * span(t, 0.1, 0.6) * (1 - span(t, 2.2, 2.8));
      game.player.yaw = look;
      game.character?.setFacing?.(look);
    }
    game.player.velocity.set(0, 0, 0);
    if (t >= 3.4) {
      this.done = true;
      this.onDone();
    }
  }
}

// ---------------------------------------------------------------------------
// 2. 駕駛艙：機長、副駕駛舉手出去，玩家坐上機長座位

const DOOR_Z = -13.5;
const STAND_EYE = new Vector3(0.5, 4.12, -13.72); // 站在駕駛艙門內側的右邊（機組員從左邊走出去）
const ENTRY_EYE = new Vector3(0.05, 4.0, -12.95); // 從門外走進來
const LOOK_AT = new Vector3(-0.2, 3.5, -16.4);
const SEAT_ROOT_Y = 2.47; // 坐著時人物原點的高度（骨盆在座墊上）
const FLOOR_Y = 2.4;
const END = 8.4;

const _eye = new Vector3();
const _look = new Vector3();
const _seatLook = new Vector3();

export class CockpitScene {
  constructor(cockpit) {
    this.cockpit = cockpit;
    this.t = 0;
    this.done = false;
    this._said = new Set();
    this.crew = [];
    const rand = createRandom(20261222);
    const uniform = { jacket: '#1b2537', pants: '#1b2537', collar: '#ffffff', uniform: true, top: 'suit', backpack: null };
    // 機長（左）、副駕駛（右）。delay：副駕駛晚一點站起來；path：走出去的路（座位前面 → 中央操縱台旁邊 → 門，不會撞到鏡頭）
    const captainPath = [[-0.31, -15.2], [-0.31, -14.45], [-0.28, DOOR_Z - 0.05]];
    const officerPath = [[0.3, -15.2], [0.3, -14.55], [-0.25, -14.35], [-0.28, DOOR_Z - 0.05]];
    for (const [seatX, delay, path, look] of [[-0.62, 0, captainPath, -1.1], [0.62, 1.2, officerPath, -1.0]]) {
      const model = new CharacterModel({ colors: completeLook(uniform, rand) });
      model.root.traverse((o) => {
        o.castShadow = false;
      });
      this.crew.push({ model, rig: rigOf(model), seatX, delay, path, look, x: seatX, y: SEAT_ROOT_Y, z: -14.86, yaw: 0, phase: 0, pose: { ...DRIVING }, gone: false, stage: 0 });
    }
  }

  /** 開始：人物坐到座位上（內飾已經裝在飛機上） */
  start() {
    for (const c of this.crew) this.cockpit.root.add(c.model.root);
    this.cockpit.setDoor(1);
    this._apply();
  }

  skip() {
    this.t = Math.max(this.t, END);
  }

  _say(at, text, ms = 2200) {
    if (this.t < at || this._said.has(at)) return;
    this._said.add(at);
    this.game?.hud.showToast(text, ms);
  }

  update(dt, game) {
    if (this.done) return;
    this.game = game;
    this.t += dt;
    const t = this.t;
    this._say(0.3, '機長：「誰？！駕駛艙不能進來！」', 1900);
    this._say(1.6, '你：「這架飛機我來開。你們兩個，舉起手，出去！」', 2400);
    this._say(3.4, '副駕駛：「好、好……不要衝動……」', 1900);
    this._say(6.4, '（駕駛艙門關上了）', 1400);
    for (const c of this.crew) this._updateCrew(c, t - c.delay, dt);
    // 門：一開始開著（從門口進來），兩個人都出去以後關上
    const out = this.crew.every((c) => c.gone);
    if (out) this._closing = (this._closing ?? 0) + dt;
    this.cockpit.setDoor(out ? 1 - smooth(this._closing / 0.7) : 1);
    this._apply();
    if (t >= END) this.finish();
  }

  _updateCrew(c, t, dt) {
    if (c.gone) return;
    const head = c.model.head;
    if (t < 1.2) {
      // 回頭看
      Object.assign(c.pose, DRIVING);
      const k = span(t, 0.25, 0.75);
      head.rotation.set(0, c.look * k, 0);
      c.pose.twist = c.look * 0.35 * k;
    } else if (t < 2.4) {
      // 舉起手
      mixPose(DRIVING, SCARED_SEAT, span(t, 1.3, 1.9), c.pose);
      c.pose.twist = c.look * 0.35;
      head.rotation.set(0, c.look, 0);
    } else if (t < 3.3) {
      // 站起來（手還是舉著）
      const k = span(t, 2.4, 3.2);
      mixPose(SCARED_SEAT, HANDS_UP, k, c.pose);
      c.pose.twist = c.look * 0.35 * (1 - k);
      c.y = SEAT_ROOT_Y + (FLOOR_Y - SEAT_ROOT_Y) * k;
      c.z = -14.86 - 0.12 * k;
      head.rotation.set(0, c.look * (1 - k * 0.6), 0);
    } else {
      // 舉著手走到走道，再從駕駛艙門出去
      c.y = FLOOR_Y;
      head.rotation.set(0, 0, 0);
      const target = c.path[c.stage];
      if (target && walkTo(c, target[0], target[1], 0.95, dt)) c.stage += 1;
      walkPose(c.phase, 0, c.pose, HANDS_UP);
      if (c.z > DOOR_Z - 0.2 || c.stage >= c.path.length) {
        c.gone = true;
        c.model.root.visible = false;
      }
    }
  }

  _apply() {
    for (const c of this.crew) {
      if (c.gone) continue;
      c.model.root.position.set(c.x, c.y, c.z);
      c.model.root.rotation.set(0, c.yaw, 0);
      applyPose(c.rig, c.pose);
    }
  }

  /** 鏡頭（飛機座標）：從門口走進來 → 站在右後方看 → 坐到機長座位上 */
  camera(eye, look) {
    const t = this.t;
    _eye.copy(ENTRY_EYE).lerp(STAND_EYE, span(t, 0, 1.0));
    _look.copy(LOOK_AT);
    const sit = span(t, END - 1.6, END - 0.1);
    if (sit > 0) {
      _seatLook.set(COCKPIT_EYE.x, COCKPIT_EYE.y - Math.sin(COCKPIT_LOOK_DOWN) * 10, COCKPIT_EYE.z - Math.cos(COCKPIT_LOOK_DOWN) * 10);
      // 先走到座位旁邊，再坐下去（高度最後才降）
      _eye.x += (COCKPIT_EYE.x - _eye.x) * sit;
      _eye.z += (COCKPIT_EYE.z - _eye.z) * sit;
      _eye.y += (COCKPIT_EYE.y - _eye.y) * span(t, END - 0.9, END - 0.1);
      _look.lerp(_seatLook, sit);
    }
    eye.copy(_eye);
    look.copy(_look);
  }

  finish() {
    if (this.done) return;
    this.done = true;
    for (const c of this.crew) {
      c.model.root.parent?.remove(c.model.root);
      c.model.dispose();
    }
    this.crew.length = 0;
    this.cockpit.setDoor(0);
  }
}
