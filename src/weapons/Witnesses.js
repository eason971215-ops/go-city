import { CanvasTexture, Sprite, SpriteMaterial } from 'three';
import { pose } from '../player/Poses.js';
import { CRIME } from '../police/crimes.js';

/**
 * [武器] 目擊者和報警。
 *
 * - 開槍、攻擊時：聽得到的人（槍聲很遠、刀和球棒很近）都會尖叫逃跑；
 *   其中「看得到你」的人（距離內、沒有被建築擋住，安靜的攻擊還要大概面向你）才是目擊者。
 * - 目擊者先跑開幾秒，再停下來拿出手機打 110（頭上的紅色電話、小地圖的紅點），打完警察局就通緝你（police.report）。
 *   被打傷的人爬起來以後自己也會報警。
 * - 阻止報警：在他打完之前用槍指著他（準心對準）、拿著武器靠近他（4.5 公尺內），他會嚇得收起手機跑走、不敢報警；
 *   或是把他打倒。沒有目擊者、沒有人報警，就不會被通緝。
 * - 警察（警車、下車追你的警察）看到就直接通緝，不用等人報警。
 */

const SEVERITY = { gunfire: 1, assault: 2, murder: 3 };
const SIGHT_GUN = 55; // 開槍：這麼遠以內看得到的人
const SIGHT_QUIET = 24; // 刀、球棒
const COP_SIGHT = 45; // 警察看得到的距離
const FLEE_MIN = 2.2; // 先跑幾秒才打電話
const FLEE_MAX = 4.2;
const CALL_TIME = 5; // 打電話要幾秒
const SCARE_NEAR = 4.5; // 拿武器靠這麼近會嚇跑
const SCARE_AIM = 0.11; // 槍口對準（弧度）
const SCARE_RANGE = 70; // 用槍指著：這麼遠以內都會嚇到（比看得到的距離遠，看得到你的人都攔得到）
const SILENT = 60; // 嚇跑的人這麼多秒內不會再當目擊者
const CALL_POSE = pose({ armR: 1.05, outR: 0.62, elbowR: 2.45, armL: 0.1, elbowL: 0.3, lean: 0.04 });

function iconTexture(text, bg, fg) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const g = canvas.getContext('2d');
  g.fillStyle = bg;
  g.beginPath();
  g.arc(32, 32, 28, 0, Math.PI * 2);
  g.fill();
  g.lineWidth = 4;
  g.strokeStyle = '#ffffff';
  g.stroke();
  g.fillStyle = fg;
  g.font = 'bold 34px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 32, 34);
  return new CanvasTexture(canvas);
}

export class Witnesses {
  constructor(weapons) {
    this.weapons = weapons;
    this.game = weapons.game;
    this.list = []; // { ped, look, crime, sev, phase: 'hurt'|'flee'|'call', t, sprite }
    this._silent = new Map(); // ped.index → { look, until }
    this._time = 0;
    this._noWitnessToast = -99;
    this._copReport = null;
    this.reports = 0; // 報警幾次（測試用）
    this._mats = {
      seen: new SpriteMaterial({ map: iconTexture('!', '#f2b134', '#1a1a1a'), depthTest: false, transparent: true }),
      call: new SpriteMaterial({ map: iconTexture('☎', '#e0302b', '#ffffff'), depthTest: false, transparent: true }),
    };
  }

  get calling() {
    return this.list.filter((w) => w.phase === 'call' && !w.offscreen);
  }

  /** 這個人是不是還沒報警的目擊者 */
  isWitness(ped) {
    return this.list.some((w) => w.ped === ped && !w.offscreen && ped.look === w.look);
  }

  isCalling(ped) {
    return this.list.some((w) => w.ped === ped && w.phase === 'call' && !w.offscreen && ped.look === w.look);
  }

  /** 發生攻擊：crime 'gunfire'／'assault'／'murder'（'none' = 揮空，只會嚇到人）；loud 聲音傳多遠；victim 被打的人 */
  incident({ crime, loud = 20, quiet = false, victim = null }) {
    if (!crime) return;
    const game = this.game;
    if (game.interiors.active) return; // 室內：只有衝進來的警察（WeaponSystem 直接通報）
    const pedestrians = game.pedestrians;
    if (!pedestrians) return;
    const p = game.player.position;
    const sev = SEVERITY[crime] ?? 0;
    const sight = quiet ? SIGHT_QUIET : SIGHT_GUN;
    const officers = new Set((game.police?.officers?.list ?? []).map((o) => o.ped));
    let added = 0;
    let screams = 0;
    for (const ped of pedestrians.peds) {
      if (!ped.active || officers.has(ped)) continue;
      const state = this.weapons._peds.get(ped.index);
      if (state?.dead && state.look === ped.look) continue;
      if (victim?.ped === ped) continue;
      if (this.weapons.surrender?.isHeld(ped) && Math.hypot(ped.position.x - p.x, ped.position.z - p.z) <= Math.max(loud, sight)) this.weapons.surrender.release(ped, true); // [投降] 舉著手的人嚇得逃跑（看到了一樣會報警）
      const busy = ped.act && !this.isCalling(ped);
      if (busy) continue;
      const dx = ped.position.x - p.x;
      const dz = ped.position.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > Math.max(loud, sight)) continue;
      const down = ped.mode === 'down' || ped.mode === 'getup';
      // 聽到了：嚇得逃跑（尖叫幾聲）
      if (d <= loud && !down && !ped.act) {
        ped.flee = Math.max(ped.flee, 6 + Math.random() * 4);
        pedestrians._replan?.(ped, p.x, p.z);
        if (screams < 2 && Math.random() < 0.6) {
          screams++;
          this.weapons._scream(ped, false);
        }
      }
      if (sev === 0 || d > sight) continue;
      const silent = this._silent.get(ped.index);
      if (silent && silent.look === ped.look && silent.until > this._time) continue;
      if (quiet && d > 7) {
        // 安靜的攻擊：要大概面向你才看得到
        const fx = -Math.sin(ped.yaw);
        const fz = -Math.cos(ped.yaw);
        if ((-dx * fx - dz * fz) / (d || 1) < -0.15) continue;
      }
      const h = 1.6 * (ped.look?.height ?? 1);
      if (!this.weapons._canSee(ped.position.x, ped.position.y + h, ped.position.z, p.x, p.y + 1.3, p.z)) continue;
      if (this._add(ped, crime, sev, 'flee')) added++;
    }
    // 被打傷（還活著）的人：爬起來以後自己報警
    if (victim?.type === 'ped' && !victim.dead && !victim.officer && sev > 0) {
      if (this._add(victim.ped, crime, sev, 'hurt')) added++;
    }
    if (sev === 0) return;
    // 警察看到了：直接通緝
    if (this._copsSee(p, sev, crime)) return;
    if (added > 0 && this._time - (this._seenToast ?? -99) > 4) {
      this._seenToast = this._time;
      const n = this.list.filter((w) => !w.offscreen).length;
      game.hud.showToast(`被 ${n} 個人看到了！他們會打電話報警：用槍指著他、拿武器靠近或把他打倒，就能阻止他報警`, 3400);
    } else if (!this.list.length && this._time - this._noWitnessToast > 12) {
      this._noWitnessToast = this._time;
      game.hud.showToast('沒有人看到你（沒有目擊者就不會被通緝）', 2200);
    }
  }

  _add(ped, crime, sev, phase) {
    let w = this.list.find((x) => x.ped === ped && x.look === ped.look);
    if (w) {
      if (sev > w.sev) {
        w.sev = sev;
        w.crime = crime;
      }
      if (phase === 'hurt' && w.phase !== 'call') w.phase = 'hurt';
      return false;
    }
    w = { ped, look: ped.look, crime, sev, phase, t: FLEE_MIN + Math.random() * (FLEE_MAX - FLEE_MIN), sprite: null, offscreen: false };
    this.list.push(w);
    return true;
  }

  /** 警車、下車的警察看得到你：馬上通報（同一種罪 8 秒內只算一次） */
  _copsSee(p, sev, crime) {
    const game = this.game;
    const police = game.police;
    if (!police?.cars?.available) return false;
    const eyes = [];
    for (const cop of police.cars.active ?? []) eyes.push(cop.car.position);
    for (const o of police.officers?.list ?? []) if (!o.down) eyes.push(o.body.position);
    for (const cop of police.cars.cops ?? []) if (!cop.active && cop.car !== game.vehicle) eyes.push(cop.car.position); // 路邊停著的警車裡也有人
    let seen = false;
    for (const e of eyes) {
      const d = Math.hypot(e.x - p.x, e.z - p.z);
      if (d > COP_SIGHT) continue;
      if (this.weapons._canSee(e.x, e.y + 1.4, e.z, p.x, p.y + 1.3, p.z)) {
        seen = true;
        break;
      }
    }
    if (!seen) return false;
    const last = this._copReport;
    if (last && last.sev >= sev && this._time - last.time < 8) return true;
    this._copReport = { sev, time: this._time };
    police.report(crime, { where: game.navigation?.roadNameAt?.(p.x, p.z) || null });
    game.hud.showToast(`警察親眼看到你${CRIME[crime]?.name ?? '犯罪'}！馬上通緝`, 2600);
    this.clearAll();
    return true;
  }

  update(dt) {
    this._time += dt;
    const game = this.game;
    const weapons = this.weapons;
    const p = game.player.position;
    const inside = game.interiors.active;
    let aimDir = null;
    const def = weapons.drawn;
    if (def?.kind === 'gun' && game.mode === 'onFoot') {
      aimDir = game.camera.getWorldDirection(this._dir ?? (this._dir = game.camera.position.clone()));
    }
    for (let i = this.list.length - 1; i >= 0; i--) {
      const w = this.list[i];
      if (!w) continue; // 前一個人報警時，同一件事的其他目擊者已經一起移走了
      const ped = w.ped;
      // 被行人系統換成別人了：他已經跑遠，照樣會打電話報警（看不到他就攔不到了）
      if (!w.offscreen && (ped.look !== w.look || !ped.active)) {
        w.offscreen = true;
        if (w.phase !== 'call') w.t += CALL_TIME;
        else w.t = Math.max(w.t, 1);
        w.phase = 'call';
        this._hideSprite(w);
      }
      if (w.offscreen) {
        w.t -= dt;
        if (w.t <= 0) this._report(i);
        continue;
      }
      const state = weapons._peds.get(ped.index);
      if (state?.dead && state.look === ped.look) {
        this._remove(i, false);
        continue;
      }
      const down = ped.mode === 'down' || ped.mode === 'getup';
      if (down) {
        if (w.phase === 'call') w.phase = 'hurt';
        if (w.phase === 'flee') w.phase = 'hurt';
      }
      // 嚇跑：拿武器靠近、用槍指著他
      if (!inside && def && game.mode === 'onFoot' && !down) {
        const dx = ped.position.x - p.x;
        const dy = ped.position.y + 1.1 - (p.y + 1.4);
        const dz = ped.position.z - p.z;
        const d = Math.hypot(dx, dz);
        let scared = d < SCARE_NEAR;
        if (!scared && aimDir && d < SCARE_RANGE) {
          const cam = game.camera.position;
          const cx = ped.position.x - cam.x;
          const cy = ped.position.y + 1.1 - cam.y;
          const cz = ped.position.z - cam.z;
          const cd = Math.hypot(cx, cy, cz) || 1;
          const angle = Math.acos(Math.max(-1, Math.min(1, (cx * aimDir.x + cy * aimDir.y + cz * aimDir.z) / cd)));
          scared = angle < Math.max(SCARE_AIM, 0.9 / cd) && weapons._canSee(p.x, p.y + 1.4, p.z, ped.position.x, ped.position.y + 1.2, ped.position.z);
        }
        void dy;
        if (scared) {
          this._scare(i);
          continue;
        }
      }
      if (w.phase === 'hurt') {
        if (!down) {
          w.phase = 'flee';
          w.t = 1.2 + Math.random();
        }
      } else if (w.phase === 'flee') {
        ped.flee = Math.max(ped.flee, 1);
        w.t -= dt;
        if (w.t <= 0) this._startCall(w);
      } else if (w.phase === 'call') {
        w.t -= dt;
        // 面向你、一直講電話
        ped.yaw = Math.atan2(ped.position.x - p.x, ped.position.z - p.z);
        if (w.t <= 0) {
          this._report(i);
          continue;
        }
      }
      this._updateSprite(w, inside);
    }
  }

  _startCall(w) {
    const ped = w.ped;
    const game = this.game;
    w.phase = 'call';
    w.t = CALL_TIME;
    ped.vx = 0;
    ped.vz = 0;
    ped.flee = 0;
    ped.move = 0;
    const look = { ...ped.look, phone: true, umbrella: null };
    ped.look = look;
    game.pedestrians.crowd?.setLook?.(ped.index, look);
    const state = this.weapons._peds.get(ped.index);
    if (state && state.look === w.look) state.look = look;
    w.look = look;
    ped.act = { pose: CALL_POSE, quaternion: null };
    if (!this._callToast || this._time - this._callToast > 6) {
      this._callToast = this._time;
      game.hud.showToast('目擊者拿出手機打 110 了！快阻止他（用槍指著他、靠近他或打倒他）', 3000);
    }
  }

  /** 報警了：通緝（接到 police.report） */
  _report(i) {
    const w = this.list[i];
    const game = this.game;
    const police = game.police;
    this._remove(i, true);
    this.reports++;
    const where = game.navigation?.roadNameAt?.(w.ped.position.x, w.ped.position.z) || null;
    police?.report(w.crime, { where });
    game.hud.showToast(`有人報警了！你因為「${CRIME[w.crime]?.name ?? '犯罪'}」被通緝`, 3200);
    // 警察已經知道了：同一件事其他目擊者不用再報
    for (let k = this.list.length - 1; k >= 0; k--) if (this.list[k].sev <= w.sev) this._remove(k, true);
  }

  _scare(i) {
    const w = this.list[i];
    const game = this.game;
    this._silent.set(w.ped.index, { look: w.ped.look, until: this._time + SILENT });
    this._remove(i, true, 14);
    game.hud.showToast('目擊者嚇得收起手機跑走了，不敢報警', 2400);
  }

  /** 移走一個目擊者；release：放開他（跑走） */
  _remove(i, release, flee = 8) {
    const [w] = this.list.splice(i, 1);
    this._hideSprite(w);
    const ped = w.ped;
    if (!release || w.offscreen || ped.look !== w.look) return;
    if (ped.act && ped.act.pose === CALL_POSE) ped.act = null;
    if (ped.mode === 'down' || ped.mode === 'getup') return;
    const p = this.game.player.position;
    ped.flee = Math.max(ped.flee, flee);
    this.game.pedestrians?._replan?.(ped, p.x, p.z);
  }

  /** 警察已經知道了（攻擊警察、被警察看到）：其他目擊者不用報了 */
  clearAll() {
    for (let i = this.list.length - 1; i >= 0; i--) this._remove(i, true);
  }

  _updateSprite(w, inside) {
    if (inside) {
      this._hideSprite(w);
      return;
    }
    const mat = w.phase === 'call' ? this._mats.call : this._mats.seen;
    if (!w.sprite) {
      w.sprite = new Sprite(mat);
      w.sprite.renderOrder = 20;
      w.sprite.scale.setScalar(0.55);
    }
    if (w.sprite.material !== mat) w.sprite.material = mat;
    if (w.sprite.parent !== this.game.scene) this.game.scene.add(w.sprite);
    const ped = w.ped;
    const h = ped.mode === 'down' ? 0.9 : 2.25 * (ped.look?.height ?? 1);
    w.sprite.position.set(ped.position.x, ped.position.y + h, ped.position.z);
    const pulse = w.phase === 'call' ? 0.55 + 0.1 * Math.sin(this._time * 10) : 0.5;
    w.sprite.scale.setScalar(pulse);
  }

  _hideSprite(w) {
    w.sprite?.removeFromParent();
  }

  /** 畫面上方的警告 */
  warningText() {
    const active = this.list.filter((w) => !w.offscreen);
    const calls = active.filter((w) => w.phase === 'call');
    const away = this.list.filter((w) => w.offscreen).length;
    if (calls.length) {
      const t = Math.min(...calls.map((w) => w.t));
      return `☎ 目擊者正在打 110 報警！還有 ${Math.ceil(t)} 秒（用槍指著他、靠近他或打倒他就能阻止）`;
    }
    if (active.length) return `目擊者 ${active.length} 人（頭上有「!」）：幾秒後會打電話報警`;
    if (away) return `跑走的目擊者 ${away} 人正在報警…`;
    return '';
  }

  /** 小地圖：目擊者黃點、打電話的紅點 */
  markers(out) {
    for (const w of this.list) {
      if (w.offscreen) continue;
      out.push({ x: w.ped.position.x, z: w.ped.position.z, color: w.phase === 'call' ? '#ff3b3b' : '#ffd23f', label: '' });
    }
    return out;
  }
}
