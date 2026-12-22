import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Raycaster, Vector3 } from 'three';
import { HANDS_UP, SEATED, STAND, applyPose, mixPose, pose } from '../player/Poses.js';

/**
 * [武器] 舉手投降：
 *
 * - 街上：拿槍近距離指著路人，他會停下來、面向你舉起雙手（發抖）；槍口移開一下子他就拔腿逃跑。
 *   舉著手的人照樣打得到；這時候在附近開槍、打人，他會馬上逃跑並且當目擊者。
 *   只是用槍指著人不算犯罪，不會報警（打人才會，規則和 Witnesses 一樣）。
 * - 持械搶劫（PoliceSystem.robItems 的「持械搶劫／持械搶銀行」）：店裡的人照劇本動：
 *   店員轉過來舉起雙手，離你最近的店員一隻手把一疊鈔票推到櫃台上，再把手舉回去；
 *   客人站著的蹲下抱頭，坐著的縮起來抱頭。一直到你離開這個房間。
 *
 * 路人的動作用 ped.act（和 Boarding、打電話的目擊者一樣：行人系統不會動他，也不會把他換掉）；
 * 室內的人是 InteriorSystem 建好的 CharacterModel，每格在 poseCharacter（室內人物呼吸之後）蓋過他們的姿勢。
 */

const HOLD_RANGE = 12; // 這麼近用槍指著才會舉手（再遠的話他會直接跑掉：Witnesses 的嚇跑）
const HOLD_MAX = 4; // 同時舉手的最多人數
const HOLD_LOST = 1.4; // 槍口移開這麼久就逃跑
const RAISE_TIME = 0.45;

/** 蹲下、雙手抱頭 */
export const CROUCH_COVER = pose({ hipL: 1.75, hipR: 1.75, kneeL: -2.25, kneeR: -2.25, y: 0.42, lean: -0.7, armL: 2.35, armR: 2.35, outL: 0.3, outR: 0.3, elbowL: 2.35, elbowR: 2.35 });
/** 坐著縮起來、雙手抱頭 */
export const SEAT_COVER = pose({ ...SEATED, armL: 2.35, armR: 2.35, outL: 0.3, outR: 0.3, elbowL: 2.35, elbowR: 2.35, lean: -0.75 });
/** 舉著左手，右手往前下方把錢推出去 */
const HAND_OVER = pose({ ...HANDS_UP, armR: 1.15, outR: 0.05, elbowR: 0.35, lean: -0.16 });

const smooth = (t) => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};
const span = (t, a, b) => smooth((t - a) / (b - a));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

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

export class Surrender {
  constructor(weapons) {
    this.weapons = weapons;
    this.game = weapons.game;
    this.held = new Map(); // ped.index → { ped, look, act, t, lost }
    this.robbery = null; // { room, t, actors, cash }
    this._toast = -99;
    this._time = 0;
    this._fled = new Map(); // ped.index → { look, until }：剛逃跑的人一陣子內不會再舉手
  }

  isHeld(ped) {
    const h = this.held.get(ped.index);
    return Boolean(h && h.ped === ped && ped.act === h.act);
  }

  // ---------- 街上：用槍指著路人 ----------

  update(dt) {
    this._time += dt;
    const game = this.game;
    const weapons = this.weapons;
    const p = game.player.position;
    const gun = weapons.drawn?.kind === 'gun' && game.mode === 'onFoot' && !game.interiors.active;
    const aimed = gun ? this._aimedPed(p) : null;
    if (aimed && !this.held.has(aimed.index) && this.held.size < HOLD_MAX) this._hold(aimed);
    for (const [key, h] of this.held) {
      const ped = h.ped;
      if (ped.act !== h.act || ped.look !== h.look || !ped.active) {
        this.held.delete(key); // 被別的系統接走了（被打倒、被抓上車…）
        continue;
      }
      const d = Math.hypot(ped.position.x - p.x, ped.position.z - p.z);
      if (ped === aimed) h.lost = 0;
      else h.lost += gun ? dt : dt * 3;
      if (h.lost > HOLD_LOST || d > HOLD_RANGE + 6) {
        this.release(ped, true);
        continue;
      }
      h.t += dt;
      ped.vx = 0;
      ped.vz = 0;
      ped.flee = 0;
      ped.yaw = Math.atan2(ped.position.x - p.x, ped.position.z - p.z); // 面向你
      const k = smooth(h.t / RAISE_TIME);
      mixPose(STAND, HANDS_UP, k, h.act.pose);
      const shake = Math.sin(h.t * 31) * 0.035 * k; // 嚇得發抖
      h.act.pose.armL += shake;
      h.act.pose.armR -= shake;
      h.act.pose.lean = 0.06 + 0.04 * Math.sin(h.t * 2.3);
    }
    this._updateRobbery(dt);
  }

  /** 槍口正對著、夠近、看得到的路人 */
  _aimedPed(p) {
    const game = this.game;
    const weapons = this.weapons;
    const dir = game.camera.getWorldDirection(this._dir ?? (this._dir = game.camera.position.clone()));
    const cam = game.camera.position;
    const officers = new Set((game.police?.officers?.list ?? []).map((o) => o.ped));
    let best = null;
    let bestA = Infinity;
    for (const ped of game.pedestrians?.peds ?? []) {
      if (!ped.active || officers.has(ped)) continue;
      if (ped.mode === 'down' || ped.mode === 'getup') continue;
      if (ped.act && !this.isHeld(ped)) continue; // 打電話的目擊者、人質…交給別的系統
      if (weapons.witnesses.isWitness?.(ped)) continue; // 目擊者被指著會嚇跑（Witnesses）
      const fled = this._fled.get(ped.index);
      if (fled && fled.look === ped.look && fled.until > this._time) continue;
      const state = weapons._peds.get(ped.index);
      if (state?.dead && state.look === ped.look) continue;
      const d = Math.hypot(ped.position.x - p.x, ped.position.z - p.z);
      if (d > HOLD_RANGE || d < 0.6) continue;
      const cx = ped.position.x - cam.x;
      const cy = ped.position.y + 1.1 - cam.y;
      const cz = ped.position.z - cam.z;
      const cd = Math.hypot(cx, cy, cz) || 1;
      const angle = Math.acos(Math.max(-1, Math.min(1, (cx * dir.x + cy * dir.y + cz * dir.z) / cd)));
      if (angle > Math.max(0.1, 0.75 / cd) || angle >= bestA) continue;
      if (!weapons._canSee(p.x, p.y + 1.4, p.z, ped.position.x, ped.position.y + 1.2, ped.position.z)) continue;
      best = ped;
      bestA = angle;
    }
    return best;
  }

  _hold(ped) {
    const act = { pose: { ...STAND }, quaternion: null };
    ped.act = act;
    ped.vx = 0;
    ped.vz = 0;
    ped.move = 0;
    ped.flee = 0;
    ped.crossing = null;
    this.held.set(ped.index, { ped, look: ped.look, act, t: 0, lost: 0 });
    if (Math.random() < 0.7) this.weapons._scream(ped, false);
    if (this._time - this._toast > 20) {
      this._toast = this._time;
      this.game.hud.showToast('路人嚇得舉手投降！槍口移開，他就會趁機逃跑', 2600);
    }
  }

  /** 放開：flee = true 拔腿就跑（往離你遠的方向） */
  release(ped, flee = true) {
    const h = this.held.get(ped.index);
    if (!h || h.ped !== ped) return;
    this.held.delete(ped.index);
    if (ped.act !== h.act) return;
    ped.act = null;
    this._fled.set(ped.index, { look: ped.look, until: this._time + 12 });
    if (this._fled.size > 64) for (const [k, v] of this._fled) if (v.until < this._time) this._fled.delete(k);
    if (!flee) return;
    const p = this.game.player.position;
    ped.flee = Math.max(ped.flee, 8 + Math.random() * 4);
    this.game.pedestrians?._replan?.(ped, p.x, p.z);
    if (Math.random() < 0.5) this.weapons._scream(ped, false);
  }

  releaseAll(flee = true) {
    for (const h of [...this.held.values()]) this.release(h.ped, flee);
  }

  // ---------- 室內：持械搶劫 ----------

  /** PoliceSystem 的持械搶劫按下去時：店裡的人開始照劇本動 */
  startRobbery(station = null) {
    const game = this.game;
    const interiors = game.interiors;
    const room = interiors.room;
    if (!room || !interiors.active) return;
    this.endRobbery();
    const p = game.player.position;
    const actors = [];
    let teller = null;
    let tellerD = Infinity;
    room.people.forEach((person, i) => {
      const model = interiors._people?.[i];
      if (!model || person.colors?.plain) return; // 假人模特兒不會動
      const staff = Boolean(person.colors?.uniform);
      const seated = person.pose === 'sit';
      const a = { model, rig: rigOf(model), staff, seated, x: person.x, y: person.y ?? 0, z: person.z, yaw: person.yaw, yaw0: person.yaw, delay: Math.random() * 0.35, pose: seated ? { ...SEATED } : { ...STAND }, teller: false };
      actors.push(a);
      if (staff) {
        const d = Math.hypot(person.x - p.x, person.z - p.z);
        if (d < tellerD) {
          tellerD = d;
          teller = a;
        }
      }
    });
    if (teller) teller.teller = true;
    this.robbery = { room, t: 0, actors, cash: teller ? this._makeCash(teller, station) : null };
  }

  endRobbery() {
    const r = this.robbery;
    if (!r) return;
    if (r.cash) {
      r.cash.group.removeFromParent();
      r.cash.geometry.dispose();
      for (const m of r.cash.materials) m.dispose();
    }
    this.robbery = null;
  }

  /** 一疊鈔票：從店員手邊推到櫃台靠你這邊 */
  _makeCash(teller, station) {
    const game = this.game;
    void station;
    // 店員本來面向櫃台：錢沿著他面前推出去（CharacterModel 面向 −Z）
    const dx = -Math.sin(teller.yaw0);
    const dz = -Math.cos(teller.yaw0);
    const len = 1;
    const geometry = new BoxGeometry(0.17, 0.035, 0.08);
    const bill = new MeshStandardMaterial({ color: '#7fa877', roughness: 0.85 });
    const band = new MeshStandardMaterial({ color: '#f2efe2', roughness: 0.7 });
    const group = new Group();
    for (let k = 0; k < 4; k++) {
      const stack = new Mesh(geometry, bill);
      stack.position.set((k % 2) * 0.19 - 0.095, Math.floor(k / 2) * 0.036, (k % 3) * 0.02);
      stack.rotation.y = (k - 1.5) * 0.12;
      const strap = new Mesh(geometry, band);
      strap.scale.set(0.18, 1.08, 1.05);
      stack.add(strap);
      group.add(stack);
    }
    group.visible = false;
    game.interiors.scene.add(group);
    const top = counterTop(game.interiors, teller.x + (dx / len) * 0.75, teller.z + (dz / len) * 0.75); // 櫃台的高度（超市的收銀台比較矮）
    return { group, geometry, materials: [bill, band], from: { x: teller.x + (dx / len) * 0.4, z: teller.z + (dz / len) * 0.4 }, to: { x: teller.x + (dx / len) * 0.8, z: teller.z + (dz / len) * 0.8 }, y: top + 0.02 };
  }

  _updateRobbery(dt) {
    const r = this.robbery;
    if (!r) return;
    if (this.game.interiors.room !== r.room) this.endRobbery();
    else r.t += dt;
  }

  /** 每格（室內人物呼吸之後）：把搶劫中的人擺好姿勢 */
  poseInterior() {
    const r = this.robbery;
    if (!r || this.game.interiors.room !== r.room) return;
    const p = this.game.player.position;
    for (const a of r.actors) {
      const t = r.t - a.delay;
      if (a.staff) {
        // 轉過來看著你、舉起雙手；離你最近的店員把錢推出來，再把手舉回去
        if (!a.seated) {
          const want = Math.atan2(-(p.x - a.x), -(p.z - a.z));
          a.yaw += wrap(want - a.yaw) * Math.min(1, 0.12 + span(t, 0, 0.5) * 0.3);
          a.model.setFacing(a.yaw);
        }
        const base = a.seated ? { ...SEATED, ...pick(HANDS_UP) } : HANDS_UP;
        mixPose(a.seated ? SEATED : STAND, base, span(t, 0.05, 0.5), a.pose);
        if (a.teller) {
          const give = span(t, 1.0, 1.5) * (1 - span(t, 2.7, 3.2));
          if (give > 0) mixPose(a.pose, HAND_OVER, give, a.pose);
          const cash = r.cash;
          if (cash && t > 1.2) {
            cash.group.visible = true;
            const k = span(t, 1.3, 2.6);
            cash.group.position.set(cash.from.x + (cash.to.x - cash.from.x) * k, cash.y, cash.from.z + (cash.to.z - cash.from.z) * k);
            cash.group.rotation.y = a.yaw;
          }
        }
        if (t > 0.5) {
          const shake = Math.sin(r.t * 29 + a.delay * 40) * 0.03;
          a.pose.armL += shake;
          a.pose.armR -= shake;
        }
      } else if (a.seated) {
        mixPose(SEATED, SEAT_COVER, span(t, 0.1, 0.6), a.pose);
      } else {
        // 客人：轉向你，蹲下抱頭
        const want = Math.atan2(-(p.x - a.x), -(p.z - a.z));
        a.yaw += wrap(want - a.yaw) * Math.min(1, 0.1 * (1 - span(t, 0.4, 0.8)));
        a.model.setFacing(a.yaw);
        mixPose(STAND, CROUCH_COVER, span(t, 0.15, 0.7), a.pose);
      }
      a.model.head.rotation.set(a.staff ? 0 : 0.45 * span(t, 0.3, 0.7), 0, 0); // 客人低著頭
      applyPose(a.rig, a.pose);
    }
  }
}

function pick(src) {
  const out = {};
  for (const key of ['armL', 'armR', 'outL', 'outR', 'elbowL', 'elbowR']) out[key] = src[key];
  return out;
}

const _ray = new Raycaster();
const _from = new Vector3();
const _down = new Vector3(0, -1, 0);

/** 從上往下找這個位置的櫃台檯面高度（找不到就當 1 公尺） */
function counterTop(interiors, x, z) {
  _ray.set(_from.set(x, 1.7, z), _down);
  _ray.far = 1.4;
  const hits = _ray.intersectObjects([...(interiors._meshes ?? []), ...(interiors._objects ?? [])], false);
  for (const hit of hits) if (hit.point.y > 0.5 && hit.point.y < 1.5) return hit.point.y;
  return 1.0;
}
