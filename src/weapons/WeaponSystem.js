import {
  AdditiveBlending,
  BoxGeometry,
  CanvasTexture,
  CircleGeometry,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Sprite,
  SpriteMaterial,
  Vector3,
} from 'three';
import { formatMoney } from '../game/Shops.js';
import { clamp, damp, lerp } from '../utils/math.js';
import { HEADSHOT, WEAPON, WEAPONS } from './weaponDefs.js';
import { MUZZLE, makeWeaponModel } from './WeaponModels.js';
import { Surrender } from './Surrender.js';
import { Witnesses } from './Witnesses.js';
import './weapons.css';

/**
 * [武器] 武器系統：刀、球棒、手槍、衝鋒槍。
 *
 * - 取得：信義區的「武器行」（大地圖的「武器行」標誌）用遊戲裡的錢買，子彈也在那裡買。買的東西存在存檔（life.data.weapons）。
 * - 按鍵（走路時）：Q 換武器（空手 → 有的武器輪流）、X 收起來、滑鼠左鍵或 G 攻擊（衝鋒槍按住連發）、C 換彈匣。
 *   觸控：右下角的「武器」「攻擊」「換彈」按鈕（TouchControls.js 的 [武器]）。
 * - 攻擊路人：會受傷倒地（爬起來逃跑），生命歸零就倒在地上不動；附近聽到、看到的人會尖叫逃跑。
 * - 目擊、報警（Witnesses.js）：看得到你的人才是目擊者，過幾秒拿出手機打 110；打完才通緝（接 police.report）。
 *   報警前用槍指著他、拿著武器靠近他、或打倒他，就能阻止他報警。沒有人看到就不會被通緝。
 * - 攻擊警察：馬上通緝並加重（attackCop、killCop）；被通緝而且你拿著槍時，下車追你的警察會開槍還擊。
 * - 劫機（拿著槍：機組員嚇得沒辦法馬上通報）、綁架（有槍時路人比較遠也能拉上車）、搶劫（「持械搶劫」搶得比較多）。
 */

const AIM_ASSIST = 0.06; // 觸控時：準心附近這麼多弧度以內的人算瞄到
const AIM_HOLD = 1.6; // 開槍、揮完之後角色還面向準心幾秒
const COP_SHOOT_RANGE = 26; // 警察在這個距離以內會開槍還擊
const COP_DAMAGE = 7;
const COP_HIT = 0.32;
const BLOOD_LIFE = 150; // 血跡留多久（秒）

const _v = new Vector3();
const _dir = new Vector3();
const _org = new Vector3();
const _m = new Matrix4();
const _hit = new Vector3();
const _muzzle = new Vector3();

function makeTexture(draw, size = 64) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d'), size);
  return new CanvasTexture(canvas);
}

export class WeaponSystem {
  constructor(game) {
    this.game = game;
    this.current = null; // 拿在手上的武器 id（null = 空手）
    this.cooldown = 0;
    this.reloading = 0;
    this.swing = 0; // 近戰揮動的動畫（1 → 0）
    this._swingHit = false;
    this._aimTimer = 0;
    this._aim = 0; // 角色舉槍的程度 0～1
    this._recoil = 0;
    this._peds = new Map(); // ped.index → { look, hp, dead, blood }
    this._effects = []; // { mesh, life, max, kind }
    this._delayed = []; // 晚一點才通報的犯罪（持槍劫機）
    this._copShots = new Map();
    this.stats = { shots: 0, hits: 0, kills: 0 };
    this.witnesses = new Witnesses(this);
    this.surrender = new Surrender(this); // 用槍指著路人舉手投降、持械搶劫時店裡的人
    this._buildAssets();
    this._buildHud();
    this._render(true);
  }

  // ---------- 存檔 ----------

  get data() {
    const d = this.game.life.data;
    if (!d.weapons || typeof d.weapons !== 'object') d.weapons = {};
    const w = d.weapons;
    if (!w.owned || typeof w.owned !== 'object') w.owned = {};
    if (!w.ammo || typeof w.ammo !== 'object') w.ammo = {};
    return w;
  }

  owns(id) {
    return Boolean(this.data.owned[id]) && Boolean(WEAPON[id]);
  }

  get ownedList() {
    return WEAPONS.filter((w) => this.owns(w.id));
  }

  /** 身上有沒有任何武器 */
  get hasWeapon() {
    return this.ownedList.length > 0;
  }

  /** 身上有沒有槍 */
  get hasGun() {
    return this.ownedList.some((w) => w.kind === 'gun');
  }

  /** 現在拿在手上的武器（定義） */
  get drawn() {
    return this.current ? WEAPON[this.current] : null;
  }

  _ammo(id) {
    const def = WEAPON[id];
    const all = this.data.ammo;
    if (!all[id] || typeof all[id] !== 'object') all[id] = { mag: 0, reserve: 0 };
    const a = all[id];
    a.mag = clamp(Math.floor(a.mag) || 0, 0, def.mag ?? 0);
    a.reserve = Math.max(0, Math.floor(a.reserve) || 0);
    return a;
  }

  /** [網購] 拆開包裹：拿到一把武器（槍附送和武器行一樣多的子彈） */
  grant(id) {
    const def = WEAPON[id];
    if (!def) return;
    if (!this.owns(id)) {
      this.data.owned[id] = true;
      if (def.kind === 'gun') {
        const a = this._ammo(id);
        a.mag = def.mag;
        a.reserve += Math.max(0, def.start - def.mag);
      }
    }
    this.game.save.markDirty();
    this._render(true);
  }

  /** [網購] 拆開包裹：子彈 */
  addAmmo(id, rounds) {
    if (!WEAPON[id] || !(rounds > 0)) return;
    this._ammo(id).reserve += rounds;
    this.game.save.markDirty();
    this._render(true);
  }

  // ---------- 武器行 ----------

  /** 武器行櫃台的選單（Shops 的 'weapons' 站點；shops 用來付錢、顯示結果） */
  shopItems(shops) {
    const items = [];
    for (const def of WEAPONS) {
      const owned = this.owns(def.id);
      if (!owned) {
        items.push({
          label: `買 ${def.name}`,
          detail: `${def.detail}${def.kind === 'gun' ? `（附 ${def.start} 發子彈）` : ''}`,
          price: def.price,
          action: () => {
            if (!shops._pay(def.price, def.name)) return 'keep';
            this.data.owned[def.id] = true;
            if (def.kind === 'gun') {
              const a = this._ammo(def.id);
              a.mag = def.mag;
              a.reserve += Math.max(0, def.start - def.mag);
            }
            this.game.save.markDirty();
            this._render(true);
            shops._done(`買了${def.name}！走路時按 Q 拿出來（手機是「武器」按鈕）`);
            return 'keep';
          },
        });
      } else if (def.kind === 'gun') {
        const a = this._ammo(def.id);
        items.push({
          label: `${def.short}子彈 ${def.ammo.count} 發`,
          detail: `${def.name}：彈匣 ${a.mag}／${def.mag}，備用 ${a.reserve} 發`,
          price: def.ammo.price,
          action: () => {
            if (!shops._pay(def.ammo.price, `${def.short}子彈`)) return 'keep';
            this._ammo(def.id).reserve += def.ammo.count;
            this.game.save.markDirty();
            this._render(true);
            shops._done(`買了 ${def.ammo.count} 發${def.short}子彈`);
            return 'keep';
          },
        });
      }
    }
    if (this.hasWeapon) {
      items.push({
        label: '賣回武器',
        detail: '原價的一半收回（子彈一起收）',
        action: () => {
          const list = this.ownedList;
          let total = 0;
          for (const def of list) {
            total += Math.round(def.price / 2);
            delete this.data.owned[def.id];
            delete this.data.ammo[def.id];
          }
          this.holster(true);
          this.game.life.earn(total);
          this.game.save.markDirty();
          this._render(true);
          shops._done(`賣掉 ${list.map((d) => d.short).join('、')}，拿回 ${formatMoney(total)}`);
          return 'keep';
        },
      });
    }
    return items;
  }

  // ---------- 每格畫面 ----------

  /** Game._frame（遊戲進行中）：按鍵、攻擊、特效、目擊者 */
  update(dt) {
    const game = this.game;
    const input = game.input;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this._aimTimer = Math.max(0, this._aimTimer - dt);
    this._recoil = damp(this._recoil, 0, 12, dt);
    const onFoot = game.mode === 'onFoot' && !game.boarding?.active;
    const jailed = game.police?.jail?.active;
    const banned = game.multiplayer?.noWeapons; // [多人連線] 房主設定「禁止武器」
    const swimming = game.mode === 'onFoot' && game.player.swim?.active; // [游泳] 游泳時收起武器
    if (!onFoot || jailed || game._wasted || banned || swimming) {
      if (this.current) this.holster(true);
    }

    const free = onFoot && !jailed && !game._busy && !swimming;
    if (free) {
      if (input.wasPressed('KeyQ')) {
        if (banned) game.hud.showToast('這個世界禁止武器（房主設定的）', 1800);
        else this.cycle();
      }
      if (input.wasPressed('KeyX') && this.current) this.holster();
      if (input.wasPressed('KeyC')) this.reload();
      const def = this.drawn;
      if (def) {
        const trigger = input.isDown('KeyG') || input.isDown('Mouse0');
        const pressed = input.wasPressed('KeyG') || input.wasPressed('Mouse0');
        if ((def.auto ? trigger : pressed) && this.cooldown <= 0 && this.reloading <= 0) this._attack(def);
      }
    } else if (onFoot && jailed && input.wasPressed('KeyQ')) game.hud.showToast('武器被警察保管，出獄後才能用', 1800);

    // 換彈匣
    if (this.reloading > 0) {
      this.reloading -= dt;
      if (this.reloading <= 0) this._finishReload();
    }
    // 近戰：揮到一半才算打中
    if (this.swing > 0) {
      const before = this.swing;
      this.swing = Math.max(0, this.swing - dt / 0.36);
      if (!this._swingHit && before > 0.55 && this.swing <= 0.55) {
        this._swingHit = true;
        this._meleeHit(this.drawn);
      }
    }

    this._updatePeds(dt);
    this._updateRaid(dt);
    this._updateCopsShooting(dt);
    this._updateDelayed(dt);
    this.witnesses.update(dt);
    this.surrender.update(dt);
    this._updateEffects(dt);
    if (Array.isArray(game.minimap?.police)) this.markers(game.minimap.police); // 警察系統每格重新填，接在後面
    this._render();
  }

  /** 換下一把武器（空手 → 武器 → … → 空手） */
  cycle() {
    const list = this.ownedList;
    if (!list.length) {
      this.game.hud.showToast('你還沒有武器：到「武器行」買（按 M 地圖找「武器行」）', 2600);
      return;
    }
    const ids = [null, ...list.map((w) => w.id)];
    const next = ids[(ids.indexOf(this.current) + 1) % ids.length];
    if (next) this.draw(next);
    else this.holster();
  }

  draw(id) {
    if (!this.owns(id)) return;
    if (this.game.multiplayer?.noWeapons) {
      this.game.hud.showToast('這個世界禁止武器（房主設定的）', 1800);
      return;
    }
    this.current = id;
    this.reloading = 0;
    this.cooldown = 0.25;
    this.swing = 0;
    this._attachModel();
    const def = WEAPON[id];
    const how = this.game.touch?.enabled ? '按「攻擊」' : def.auto ? '按住滑鼠左鍵（或 G）連發' : '滑鼠左鍵（或 G）';
    this.game.hud.showToast(`拿出${def.name}：${how}攻擊${def.kind === 'gun' ? '、C 換彈匣' : ''}、X 收起來`, 2400);
    this._sound('draw');
    this._render(true);
  }

  holster(silent = false) {
    if (!this.current) return;
    this.current = null;
    this.reloading = 0;
    this.swing = 0;
    this._attachModel();
    if (!silent) this.game.hud.showToast('收起武器', 1200);
    this._render(true);
  }

  reload() {
    const def = this.drawn;
    if (!def || def.kind !== 'gun' || this.reloading > 0) return;
    const a = this._ammo(def.id);
    if (a.mag >= def.mag) return;
    if (a.reserve <= 0) {
      this.game.hud.showToast('沒有子彈了：到「武器行」買', 2000);
      return;
    }
    this.reloading = def.reload;
    this._sound('reload');
  }

  _finishReload() {
    const def = this.drawn;
    this.reloading = 0;
    if (!def || def.kind !== 'gun') return;
    const a = this._ammo(def.id);
    const take = Math.min(def.mag - a.mag, a.reserve);
    a.mag += take;
    a.reserve -= take;
    this.game.save.markDirty();
    this._render(true);
  }

  // ---------- 攻擊 ----------

  _attack(def) {
    this._aimTimer = AIM_HOLD;
    this.cooldown = def.rate;
    if (def.kind === 'melee') {
      this.swing = 1;
      this._swingHit = false;
      this._sound('swing');
      this.game.multiplayer?.weaponFx(def.id); // [多人連線] 別的玩家看到你揮武器
      return;
    }
    const a = this._ammo(def.id);
    if (a.mag <= 0) {
      this._sound('empty');
      if (a.reserve > 0) this.reload();
      else this.game.hud.showToast('沒有子彈了：到「武器行」買', 1800);
      return;
    }
    a.mag--;
    this.game.save.markDirty();
    this._recoil = 1;
    this.stats.shots++;
    this._fire(def);
    this._render(true);
    if (a.mag === 0 && a.reserve > 0) setTimeout(() => this.reload(), 250);
  }

  /** 開槍：從鏡頭中間（準心）射出去，打到最近的人或牆 */
  _fire(def) {
    const game = this.game;
    const camera = game.camera;
    camera.getWorldDirection(_dir);
    const run = Math.hypot(game.player.velocity.x, game.player.velocity.z) > 5 ? 2 : 1;
    const spread = def.spread * run;
    _dir.x += (Math.random() - 0.5) * spread * 2;
    _dir.y += (Math.random() - 0.5) * spread * 2;
    _dir.z += (Math.random() - 0.5) * spread * 2;
    _dir.normalize();
    // 第三人稱：鏡頭在角色後面，從角色胸口的高度那一段開始算（不要打到背後的東西）
    const p = game.player.position;
    _org.copy(camera.position);
    const chestT = Math.max(0, (p.x - _org.x) * _dir.x + (p.y + 1.4 - _org.y) * _dir.y + (p.z - _org.z) * _dir.z);
    if (game.view !== 'first') _org.addScaledVector(_dir, chestT);

    if (game.touch?.enabled) this._assist(_org, _dir, def.range);
    let best = this._wallDistance(_org, _dir, def.range);
    let target = null;
    let head = false;
    for (const t of this._targets()) {
      const r = this._rayPerson(_org, _dir, t, best);
      if (r) {
        best = r.t;
        target = t;
        head = r.head;
      }
    }
    _hit.copy(_org).addScaledVector(_dir, best);
    this._muzzleWorld(_muzzle);
    this._tracer(_muzzle, _hit);
    this._flash(_muzzle);
    this._sound('shot', 0, def.id);
    this.game.multiplayer?.weaponFx(def.id, _muzzle, _hit, Boolean(target)); // [多人連線] 別的玩家看到槍口火光、子彈的線、聽到槍聲
    if (target) {
      this.stats.hits++;
      this._blood(_hit);
      this._damage(target, def.damage * (head ? HEADSHOT : 1), _dir.x, _dir.z, def);
      this._hitMarker(head);
    } else if (best < def.range - 0.5) this._spark(_hit);
    // 槍聲：附近的人都會嚇到，看到的人是目擊者（打中人的話在 _damage 裡記成傷人、殺人）
    this.witnesses.incident({ crime: target?.officer ? 'none' : 'gunfire', loud: def.loud, quiet: false }); // 打到警察已經算「攻擊警察」了
  }

  /** 觸控沒辦法瞄得很準：準心附近有人就幫忙對準 */
  _assist(org, dir, range) {
    let best = null;
    let bestA = AIM_ASSIST;
    for (const t of this._targets()) {
      if (t.dead) continue;
      const c = t.center;
      _v.set(c.x - org.x, c.y + 0.9 - org.y, c.z - org.z);
      const d = _v.length();
      if (d > range || d < 0.5) continue;
      const angle = Math.acos(clamp(_v.dot(dir) / d, -1, 1));
      if (angle < bestA) {
        bestA = angle;
        best = _v.clone().normalize();
      }
    }
    if (best) dir.copy(best);
  }

  /** 牆、車子擋住子彈的距離 */
  _wallDistance(org, dir, range) {
    const game = this.game;
    let best = range;
    if (!game.interiors.active && game.world.collision?.raycast) {
      const d = game.world.collision.raycast(org.x, org.y, org.z, dir.x, dir.y, dir.z, range, null);
      if (Number.isFinite(d) && d < best) best = d;
    }
    if (!game.interiors.active) {
      // 車子：當成一個長方體（水平方向用車身的方向）
      const near = game.vehicles.query(Math.min(org.x, org.x + dir.x * best) - 3, Math.min(org.z, org.z + dir.z * best) - 3, Math.max(org.x, org.x + dir.x * best) + 3, Math.max(org.z, org.z + dir.z * best) + 3, (this._near ??= []));
      for (const car of near) {
        const t = rayBox(org, dir, car);
        if (t !== null && t < best) best = t;
      }
    }
    return best;
  }

  /** 可以被打到的人：路人（包含下車追你的警察）、室內衝進來的警察 */
  *_targets() {
    const game = this.game;
    if (game.interiors.active) {
      const raid = game.police?.officers?.raid;
      for (const man of raid?.men ?? []) {
        if (man.dead) continue;
        const s = this._raidState(man);
        s.center = man.body.position;
        yield s;
      }
      return;
    }
    const officers = new Map();
    for (const o of game.police?.officers?.list ?? []) officers.set(o.ped, o);
    for (const ped of game.pedestrians?.peds ?? []) {
      if (!ped.active) continue;
      const officer = officers.get(ped) ?? null;
      if (ped.act && !officer && !this.witnesses.isCalling(ped) && !this.surrender.isHeld(ped)) continue; // 被借去演司機、人質的人（正在打電話報警的目擊者打得到）
      const s = this._state(ped);
      s.officer = officer;
      s.center = ped.position;
      yield s;
    }
    yield* game.multiplayer?.targets() ?? []; // [多人連線] 別的玩家（走路的）也打得到
  }

  /** 路人的生命狀態（行人系統把這個人換成別的路人時重來） */
  _state(ped) {
    let s = this._peds.get(ped.index);
    if (!s || s.look !== ped.look) {
      if (s?.bloodMesh) this._removeEffectMesh(s.bloodMesh);
      s = { type: 'ped', ped, look: ped.look, hp: 100, dead: false, officer: null, center: ped.position, bloodMesh: null };
      this._peds.set(ped.index, s);
    }
    return s;
  }

  _raidState(man) {
    man.weapon ??= { type: 'raid', man, hp: 100, dead: false, officer: true, center: man.body.position, downT: 0 };
    return man.weapon;
  }

  /** 子彈和一個人：人當成直立的圓柱（倒在地上的人當成扁扁的一塊） */
  _rayPerson(org, dir, t, maxT) {
    const c = t.center;
    let base = c.y;
    let top = c.y + 1.75 * (t.ped?.look?.height ?? 1);
    let r = 0.32;
    const down = t.type === 'ped' ? t.ped.mode === 'down' || t.ped.mode === 'getup' : t.man?.down;
    if (down) {
      top = base + 0.45;
      r = 0.55;
    }
    const ox = org.x - c.x;
    const oz = org.z - c.z;
    const a = dir.x * dir.x + dir.z * dir.z;
    if (a < 1e-6) return null;
    const b = 2 * (ox * dir.x + oz * dir.z);
    const cc = ox * ox + oz * oz - r * r;
    const disc = b * b - 4 * a * cc;
    if (disc < 0) return null;
    const sq = Math.sqrt(disc);
    for (const tt of [(-b - sq) / (2 * a), (-b + sq) / (2 * a)]) {
      if (tt < 0.2 || tt > maxT) continue;
      const y = org.y + dir.y * tt;
      if (y >= base && y <= top) return { t: tt, head: !down && y > top - 0.27 };
    }
    return null;
  }

  /** 近戰：打角色正前方最近的人 */
  _meleeHit(def) {
    if (!def) return;
    const game = this.game;
    const p = game.player.position;
    const yaw = this._facingYaw();
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    let best = null;
    let bestD = def.range + 0.35;
    for (const t of this._targets()) {
      if (t.dead) continue;
      const c = t.center;
      const dx = c.x - p.x;
      const dz = c.z - p.z;
      const d = Math.hypot(dx, dz);
      if (d > bestD || Math.abs(c.y - p.y) > 1.6) continue;
      if (d > 0.4 && (dx * fx + dz * fz) / d < 0.45) continue; // 要在前面
      best = t;
      bestD = d;
    }
    if (best) {
      const c = best.center;
      _hit.set(c.x, c.y + 1.2, c.z);
      this._blood(_hit, def.id === 'bat' ? 0.4 : 1);
      this._damage(best, def.damage, fx, fz, def);
      this._sound('hit');
      this._hitMarker(false);
    }
    this.witnesses.incident({ crime: best ? null : 'none', loud: def.loud, quiet: true });
  }

  /** 打中一個人：扣血、倒地、死亡；目擊者、警察 */
  _damage(t, amount, dx, dz, def) {
    const game = this.game;
    if (t.dead) return;
    if (t.type === 'player') {
      game.multiplayer?.hit(t.id, amount, def.id); // [多人連線] 打中別的玩家：告訴他扣血（血是他自己那邊算）
      return;
    }
    t.hp -= amount;
    const killed = t.hp <= 0;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    const force = def.kind === 'gun' ? 2.2 : def.id === 'bat' ? 3.4 : 2.0;
    if (t.type === 'raid') {
      const man = t.man;
      man.down = true;
      t.downT = killed ? Infinity : 3.2;
      if (killed) {
        t.dead = true;
        man.dead = true;
      }
      man.model.root.rotation.x = -Math.PI / 2;
      man.model.root.position.y = man.body.position.y + 0.15;
      this._copAttacked(killed, '室內');
      if (killed) this.stats.kills++;
      return;
    }
    const ped = t.ped;
    const officer = t.officer;
    if (officer) officer.down = true; // Officers.js：倒地時先不追，爬起來再追
    this._knock(ped, dx, dz, force, killed);
    if (killed) {
      t.dead = true;
      this.stats.kills++;
      this._pool(ped);
      if (officer) {
        // 讓 Officers.js 把他當成「已經被行人系統拿走」：不再追人，人留在地上
        ped.look = { ...ped.look };
        game.pedestrians.crowd?.setLook?.(ped.index, ped.look);
        t.look = ped.look;
      }
      this._scream(ped, true);
    } else this._scream(ped, false);
    if (officer) this._copAttacked(killed, game.navigation?.roadNameAt?.(ped.position.x, ped.position.z) || null);
    else this.witnesses.incident({ crime: killed ? 'murder' : 'assault', loud: def.loud, quiet: def.kind !== 'gun', victim: t });
  }

  /** 攻擊警察：馬上通緝；同一陣子打很多下只算一次 */
  _copAttacked(killed, where) {
    const police = this.game.police;
    if (!police) return;
    const now = performance.now() / 1000;
    if (killed) {
      police.report('killCop', { where });
      this._copTime = now;
    } else if (!(now - (this._copTime ?? -99) < 10)) {
      police.report('attackCop', { where });
      this._copTime = now;
    }
    this.witnesses.clearAll('police'); // 警察已經知道了
    this.witnesses._copReport = { sev: 9, time: this.witnesses._time ?? 0 }; // 同一槍、接下來幾秒的槍聲不要再多算一次
  }

  /** 把路人打倒：往後倒，活著的話過幾秒爬起來逃跑（PedestrianSystem 的 down → getup） */
  _knock(ped, dx, dz, force, killed) {
    const p = this.game.player.position;
    ped.act = null;
    ped.mode = 'down';
    ped.timer = killed ? 1e9 : 2.6 + Math.random() * 1.4;
    ped.vx = dx * force;
    ped.vz = dz * force;
    ped.vy = 1.1;
    ped.flee = 0;
    ped.crossing = null;
    ped.yaw = Math.atan2(dx, dz);
    ped.threatX = p.x;
    ped.threatZ = p.z;
  }

  /** 每格：死掉的人一直躺著；血跡慢慢變大 */
  _updatePeds(dt) {
    for (const s of this._peds.values()) {
      const ped = s.ped;
      if (s.look !== ped.look || !ped.active) {
        // 行人系統把這個人換成別的路人了（或收起來了）：血跡也收掉
        if (s.bloodMesh) this._removeEffectMesh(s.bloodMesh);
        s.bloodMesh = null;
        continue;
      }
      if (s.dead) {
        if (ped.mode !== 'down') ped.mode = 'down';
        ped.timer = 1e9;
        ped.flee = 0;
      }
    }
    // 清掉換成別人的紀錄
    if ((this._cleanTimer = (this._cleanTimer ?? 5) - dt) <= 0) {
      this._cleanTimer = 5;
      for (const [key, s] of this._peds) if (s.look !== s.ped.look) this._peds.delete(key);
    }
  }

  /** 室內被打倒的警察：過幾秒爬起來 */
  _updateRaid(dt) {
    const raid = this.game.police?.officers?.raid;
    for (const man of raid?.men ?? []) {
      const s = man.weapon;
      if (!s || !man.down || s.dead) continue;
      s.downT -= dt;
      if (s.downT <= 0) {
        man.down = false;
        man.model.root.rotation.x = 0;
      }
    }
  }

  // ---------- 警察開槍還擊 ----------

  _updateCopsShooting(dt) {
    const game = this.game;
    const police = game.police;
    if (!police || police.stars < 2 || police.busted || game.mode !== 'onFoot') return;
    const violent = police.record.some((id) => ['gunfire', 'assault', 'murder', 'attackCop', 'killCop', 'armedRob'].includes(id));
    if (!violent && !(this.drawn?.kind === 'gun')) return;
    const p = game.player.position;
    const shooters = [];
    if (game.interiors.active) {
      for (const man of police.officers?.raid?.men ?? []) if (!man.down) shooters.push({ key: man, pos: man.body.position });
    } else {
      for (const o of police.officers?.list ?? []) if (!o.down && o.mode === 'chase') shooters.push({ key: o, pos: o.body.position });
    }
    for (const { key, pos } of shooters) {
      const d = Math.hypot(pos.x - p.x, pos.z - p.z);
      if (d > COP_SHOOT_RANGE || d < 1.4) continue;
      let t = this._copShots.get(key) ?? 0.8 + Math.random();
      t -= dt;
      if (t <= 0) {
        t = 1.1 + Math.random() * 0.9;
        if (this._canSee(pos.x, pos.y + 1.5, pos.z, p.x, p.y + 1.3, p.z)) this._copShot(pos, d);
      }
      this._copShots.set(key, t);
    }
  }

  _copShot(pos, d) {
    const game = this.game;
    const p = game.player.position;
    _muzzle.set(pos.x, pos.y + 1.35, pos.z);
    const hit = Math.random() < COP_HIT * clamp(1.4 - d / COP_SHOOT_RANGE, 0.4, 1.2);
    _hit.set(p.x + (hit ? 0 : (Math.random() - 0.5) * 3), p.y + 1.1 + (hit ? 0 : Math.random()), p.z + (hit ? 0 : (Math.random() - 0.5) * 3));
    this._tracer(_muzzle, _hit, '#ffd27a');
    this._flash(_muzzle);
    this._sound('shot', d, 'cop');
    if (hit && game.life.hurt(COP_DAMAGE, 0.15)) {
      this._blood(_hit, 0.5);
      game.hud.showToast('警察開槍了！你中彈了', 1200);
    }
  }

  /** 從 a 看不看得到 b（沒有被建築擋住） */
  _canSee(ax, ay, az, bx, by, bz) {
    const game = this.game;
    if (game.interiors.active) return true;
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const d = Math.hypot(dx, dy, dz);
    if (d < 1) return true;
    const hit = game.world.collision?.raycast?.(ax, ay, az, dx / d, dy / d, dz / d, d, SEE_IGNORE);
    return !(Number.isFinite(hit) && hit < d - 0.6);
  }

  // ---------- 劫機：晚一點才通報 ----------

  /** [劫機] 拿著槍劫機：機組員被槍指著，過一陣子才通報塔台 */
  /** [投降] 持械搶劫：亮出武器（還沒拿出來的話），店裡的人舉手、蹲下 */
  startRobbery(station = null) {
    if (!this.current) {
      const list = this.ownedList;
      const best = list.find((w) => w.kind === 'gun') ?? list[0];
      if (best) this.draw(best.id);
    }
    this.surrender.startRobbery(station);
  }

  delayReport(id, seconds, where, text) {
    this._delayed.push({ id, t: seconds, where, text });
  }

  _updateDelayed(dt) {
    for (let i = this._delayed.length - 1; i >= 0; i--) {
      const item = this._delayed[i];
      item.t -= dt;
      if (item.t <= 0) {
        this._delayed.splice(i, 1);
        this.game.police?.report(item.id, { where: item.where });
        if (item.text) this.game.hud.showToast(item.text, 3000);
      }
    }
  }

  get delayedText() {
    const item = this._delayed[0];
    return item ? `機組員還沒通報塔台：${Math.ceil(item.t)} 秒` : '';
  }

  // ---------- 角色拿武器的樣子 ----------

  /** 角色面向哪裡：拿著槍（或剛攻擊完）面向準心 */
  _facingYaw() {
    const game = this.game;
    game.camera.getWorldDirection(_v);
    if (this._aimTimer > 0 || this.drawn?.kind === 'gun') return Math.atan2(-_v.x, -_v.z);
    return game.character.root.rotation.y;
  }

  /** Game._updateCharacter 之後：手臂舉槍、揮刀；第一人稱手上的武器 */
  poseCharacter(dt) {
    this.surrender.poseInterior(); // [投降] 持械搶劫：店員舉手、客人蹲下（蓋過室內人物的呼吸動作）
    const game = this.game;
    const def = this.drawn;
    const ch = game.character;
    const gun = def?.kind === 'gun';
    this._aim = damp(this._aim, gun ? 1 : 0, 12, dt);
    const rig = game.thirdPersonRig;
    if (rig) rig.shoulder = damp(rig.shoulder ?? 0, gun && game.mode === 'onFoot' ? 1 : 0, 8, dt); // 拿槍：鏡頭移到右肩
    if (this._model) this._model.visible = Boolean(def) && game.mode === 'onFoot';
    this._updateViewModel(dt);
    if (!def || game.mode !== 'onFoot' || game.boarding?.active) return;
    game.camera.getWorldDirection(_v);
    const pitch = Math.asin(clamp(_v.y, -1, 1));
    if (gun || this._aimTimer > 0) {
      const yaw = Math.atan2(-_v.x, -_v.z);
      ch._facing = yaw;
      ch.root.rotation.y = yaw;
    }
    const R = ch.rightArm;
    const L = ch.leftArm;
    const lean = ch.torso.rotation.x;
    if (gun) {
      const a = this._aim;
      const up = Math.PI / 2 + pitch - lean + this._recoil * 0.18;
      R.shoulder.rotation.set(lerp(R.shoulder.rotation.x, up, a), 0, lerp(R.shoulder.rotation.z, 0.12, a));
      R.elbow.rotation.x = lerp(R.elbow.rotation.x, 0.05 + this._recoil * 0.15, a);
      L.shoulder.rotation.set(lerp(L.shoulder.rotation.x, up - 0.12, a), 0, lerp(L.shoulder.rotation.z, 0.55, a));
      L.elbow.rotation.x = lerp(L.elbow.rotation.x, 0.45, a);
      if (this.reloading > 0) {
        L.shoulder.rotation.x = up - 0.6;
        L.elbow.rotation.x = 1.4;
      }
    } else {
      // 近戰：手握在身體前面，攻擊時由上往前下揮
      const s = this.swing;
      const swing = s > 0 ? (s > 0.55 ? lerp(0.6, 2.5, (1 - s) / 0.45) : lerp(2.5, 0.9, (0.55 - s) / 0.55)) : 0.55;
      const elbow = s > 0 ? (s > 0.55 ? 1.6 : lerp(1.6, 0.3, (0.55 - s) / 0.55)) : 1.1;
      R.shoulder.rotation.set(swing - lean * 0.5, 0, 0.18);
      R.elbow.rotation.x = elbow;
    }
  }

  _attachModel() {
    const ch = this.game.character;
    if (this._model) {
      this._model.removeFromParent();
      this._model = null;
    }
    if (!this.current) return;
    const holder = new Group();
    holder.name = 'HeldWeapon';
    holder.position.set(0, -0.285, -0.02);
    holder.rotation.x = -Math.PI / 2; // 槍的 -Z（槍管）轉到手臂往下的方向
    holder.add(makeWeaponModel(this.current));
    ch.rightArm.elbow.add(holder);
    this._model = holder;
    // 第一人稱：鏡頭前面的武器
    if (this._view) {
      this._view.removeFromParent();
      this._view = null;
    }
    const view = new Group();
    view.name = 'WeaponViewModel';
    const inner = makeWeaponModel(this.current);
    inner.traverse((o) => {
      o.castShadow = false;
      o.renderOrder = 10;
    });
    view.add(inner);
    view.userData.inner = inner;
    this._view = view;
  }

  _updateViewModel(dt) {
    const game = this.game;
    const view = this._view;
    if (!view) return;
    const show = Boolean(this.current) && game.mode === 'onFoot' && game.view === 'first' && !game.boarding?.active;
    const scene = game.interiors.active ? game.interiors.scene : game.scene;
    if (!show) {
      view.removeFromParent();
      return;
    }
    if (view.parent !== scene) scene.add(view);
    const def = this.drawn;
    const cam = game.camera;
    cam.updateMatrixWorld();
    view.matrixAutoUpdate = false;
    const gun = def.kind === 'gun';
    const s = this.swing;
    const bob = Math.sin(performance.now() / 160) * Math.min(1, game.player.horizontalSpeed / 4) * 0.012;
    const x = gun ? 0.16 : 0.22;
    const y = (gun ? -0.17 : -0.2) + bob + (this.reloading > 0 ? -0.08 : 0);
    const z = gun ? -0.42 + this._recoil * 0.05 : -0.42;
    _m.makeTranslation(x, y, z);
    const rx = gun ? this._recoil * 0.25 : s > 0 ? (s > 0.55 ? lerp(0.2, 1.0, (1 - s) / 0.45) : lerp(1.0, -0.9, (0.55 - s) / 0.55)) : 0.25;
    view.matrix.copy(cam.matrixWorld).multiply(_m).multiply(new Matrix4().makeRotationX(rx));
    if (!gun) view.matrix.multiply(new Matrix4().makeRotationY(-0.25));
    view.matrixWorldNeedsUpdate = true;
  }

  /** 槍口在世界的哪裡 */
  _muzzleWorld(out) {
    const game = this.game;
    const off = MUZZLE[this.current] ?? [0, 0, -0.2];
    const holder = game.view === 'first' ? this._view?.userData.inner : this._model?.children[0];
    if (holder && (game.view !== 'first' || this._view?.parent)) {
      holder.updateWorldMatrix(true, false);
      return out.set(off[0], off[1], off[2]).applyMatrix4(holder.matrixWorld);
    }
    const p = game.player.position;
    return out.set(p.x, p.y + 1.4, p.z);
  }

  // ---------- 特效 ----------

  _buildAssets() {
    this._flashTex = makeTexture((g, s) => {
      const grad = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      grad.addColorStop(0, 'rgba(255,255,230,1)');
      grad.addColorStop(0.3, 'rgba(255,200,90,0.9)');
      grad.addColorStop(1, 'rgba(255,120,20,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, s, s);
    });
    this._bloodTex = makeTexture((g, s) => {
      g.fillStyle = 'rgba(0,0,0,0)';
      g.fillRect(0, 0, s, s);
      for (let i = 0; i < 9; i++) {
        g.fillStyle = `rgba(${120 + Math.random() * 40},0,0,0.9)`;
        g.beginPath();
        g.arc(s / 2 + (Math.random() - 0.5) * s * 0.5, s / 2 + (Math.random() - 0.5) * s * 0.5, s * (0.08 + Math.random() * 0.14), 0, Math.PI * 2);
        g.fill();
      }
    });
    this._mats = {
      flash: new SpriteMaterial({ map: this._flashTex, blending: AdditiveBlending, depthWrite: false, transparent: true }),
      spark: new SpriteMaterial({ map: this._flashTex, color: '#ffe0a0', blending: AdditiveBlending, depthWrite: false, transparent: true }),
      blood: new SpriteMaterial({ map: this._bloodTex, color: '#a00000', depthWrite: false, transparent: true }),
      pool: new MeshBasicMaterial({ color: '#4a0000', transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
    };
    this._tracerGeo = new BoxGeometry(0.02, 0.02, 1).translate(0, 0, -0.5);
    this._poolGeo = new CircleGeometry(1, 18).rotateX(-Math.PI / 2);
  }

  _scene() {
    return this.game.interiors.active ? this.game.interiors.scene : this.game.scene;
  }

  _addEffect(mesh, life, kind) {
    this._scene().add(mesh);
    this._effects.push({ mesh, life, max: life, kind });
    if (this._effects.length > 80) this._removeEffect(0);
  }

  _removeEffect(i) {
    const [e] = this._effects.splice(i, 1);
    e.mesh.removeFromParent();
    if (e.kind === 'tracer') e.mesh.material.dispose();
  }

  _removeEffectMesh(mesh) {
    const i = this._effects.findIndex((e) => e.mesh === mesh);
    if (i >= 0) this._removeEffect(i);
    else mesh.removeFromParent();
  }

  _flash(at) {
    const s = new Sprite(this._mats.flash);
    s.position.copy(at);
    s.scale.setScalar(0.55);
    this._addEffect(s, 0.06, 'flash');
  }

  _spark(at) {
    const s = new Sprite(this._mats.spark);
    s.position.copy(at);
    s.scale.setScalar(0.35);
    this._addEffect(s, 0.12, 'spark');
  }

  _blood(at, size = 1) {
    const s = new Sprite(this._mats.blood);
    s.position.copy(at);
    s.scale.setScalar(0.45 * size);
    this._addEffect(s, 0.35, 'blood');
  }

  _tracer(from, to, color = '#fff3b0') {
    const d = from.distanceTo(to);
    if (d < 0.3) return;
    const mesh = new Mesh(this._tracerGeo, new MeshBasicMaterial({ color, transparent: true, opacity: 0.85, blending: AdditiveBlending, depthWrite: false }));
    mesh.position.copy(from);
    mesh.lookAt(to);
    mesh.rotateY(Math.PI); // lookAt 讓 +Z 朝目標；幾何體往 -Z 長
    mesh.scale.set(1, 1, d);
    this._addEffect(mesh, 0.06, 'tracer');
  }

  /** 倒地死掉的人身下的一攤血 */
  _pool(ped) {
    const s = this._peds.get(ped.index);
    if (!s || s.bloodMesh) return;
    const mesh = new Mesh(this._poolGeo, this._mats.pool);
    mesh.position.set(ped.position.x + ped.vx * 0.3, ped.position.y + 0.03, ped.position.z + ped.vz * 0.3);
    mesh.scale.setScalar(0.05);
    mesh.userData.grow = 0.9 + Math.random() * 0.4;
    this._addEffect(mesh, BLOOD_LIFE, 'pool');
    s.bloodMesh = mesh;
  }

  _updateEffects(dt) {
    for (let i = this._effects.length - 1; i >= 0; i--) {
      const e = this._effects[i];
      e.life -= dt;
      if (e.life <= 0) {
        this._removeEffect(i);
        continue;
      }
      const k = e.life / e.max;
      if (e.kind === 'pool') {
        const grow = e.mesh.userData.grow;
        e.mesh.scale.setScalar(Math.min(grow, e.mesh.scale.x + dt * 0.25));
      } else if (e.kind === 'blood') e.mesh.scale.multiplyScalar(1 + dt * 1.5);
      else if (e.kind === 'tracer') e.mesh.material.opacity = 0.85 * k;
    }
  }

  // ---------- 聲音 ----------

  _sound(kind, distance = 0, id = '') {
    const audio = this.game.audio;
    if (!audio?.ready || audio.muted || !audio.ctx) return;
    const t = audio.ctx.currentTime;
    const v = clamp(1 - distance / 120, 0.05, 1);
    if (kind === 'shot') {
      const big = id === 'smg' ? 0.8 : 1;
      audio._noiseBurst({ time: t, duration: 0.18, volume: 0.95 * v * big, type: 'lowpass', frequency: 2600, endFrequency: 500 });
      audio._noiseBurst({ time: t, duration: 0.05, volume: 0.6 * v, type: 'highpass', frequency: 3000 });
      audio._tone({ time: t, frequency: 150, endFrequency: 45, duration: 0.16, volume: 0.6 * v, type: 'sine' });
    } else if (kind === 'swing') {
      audio._noiseBurst({ time: t, duration: 0.18, volume: 0.25, type: 'bandpass', frequency: 1800, endFrequency: 600 });
    } else if (kind === 'hit') {
      audio._tone({ time: t, frequency: 120, endFrequency: 60, duration: 0.14, volume: 0.5, type: 'sine' });
      audio._noiseBurst({ time: t, duration: 0.08, volume: 0.35, type: 'lowpass', frequency: 800 });
    } else if (kind === 'empty') {
      audio._tone({ time: t, frequency: 2200, duration: 0.03, volume: 0.15, type: 'square' });
    } else if (kind === 'reload') {
      audio._tone({ time: t, frequency: 900, duration: 0.04, volume: 0.15, type: 'square' });
      audio._tone({ time: t + 0.5, frequency: 1300, duration: 0.05, volume: 0.18, type: 'square' });
    } else if (kind === 'draw') {
      audio._noiseBurst({ time: t, duration: 0.08, volume: 0.15, type: 'bandpass', frequency: 2600 });
    }
  }

  /** 尖叫（合成的，越遠越小聲）；dying：短一點、低一點 */
  _scream(ped, dying) {
    const audio = this.game.audio;
    if (!audio?.ready || audio.muted || !audio.ctx) return;
    const p = this.game.player.position;
    const d = Math.hypot(ped.position.x - p.x, ped.position.z - p.z);
    const v = clamp(1 - d / 60, 0, 1) * 0.22;
    if (v < 0.01) return;
    const ctx = audio.ctx;
    const t = ctx.currentTime + Math.random() * 0.1;
    const base = (ped.index % 2 ? 620 : 380) * (0.9 + Math.random() * 0.25) * (dying ? 0.8 : 1);
    const dur = dying ? 0.5 : 0.9 + Math.random() * 0.4;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(base, t);
    osc.frequency.linearRampToValueAtTime(base * 1.6, t + 0.12);
    osc.frequency.linearRampToValueAtTime(base * (dying ? 0.7 : 1.25), t + dur);
    const vib = ctx.createOscillator();
    vib.frequency.value = 7;
    const vibGain = ctx.createGain();
    vibGain.gain.value = base * 0.04;
    vib.connect(vibGain).connect(osc.frequency);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = base * 2.2;
    filter.Q.value = 1.4;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(v, t + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(filter).connect(gain).connect(audio.master);
    osc.start(t);
    vib.start(t);
    osc.stop(t + dur + 0.05);
    vib.stop(t + dur + 0.05);
  }

  // ---------- 畫面 ----------

  _buildHud() {
    const hud = document.getElementById('hud') ?? document.body;
    const el = document.createElement('div');
    el.className = 'weapon-hud';
    el.hidden = true;
    el.innerHTML = '<div class="weapon-name"></div><div class="weapon-ammo"></div><div class="weapon-keys"></div>';
    hud.append(el);
    const cross = document.createElement('div');
    cross.className = 'weapon-cross';
    cross.hidden = true;
    cross.innerHTML = '<i></i><i></i><i></i><i></i><b></b>';
    hud.append(cross);
    const warn = document.createElement('div');
    warn.className = 'weapon-witness';
    warn.hidden = true;
    hud.append(warn);
    this._el = { root: el, name: el.querySelector('.weapon-name'), ammo: el.querySelector('.weapon-ammo'), keys: el.querySelector('.weapon-keys'), cross, warn };
  }

  _hitMarker(head) {
    const cross = this._el.cross;
    cross.classList.remove('is-hit', 'is-head');
    void cross.offsetWidth;
    cross.classList.add(head ? 'is-head' : 'is-hit');
  }

  _render(force = false) {
    this._hudTimer = (this._hudTimer ?? 0) - 1 / 60;
    if (!force && this._hudTimer > 0) return;
    this._hudTimer = 0.1;
    const game = this.game;
    const def = this.drawn;
    const el = this._el;
    const show = Boolean(def) && game.mode === 'onFoot';
    if (el.root.hidden === show) el.root.hidden = !show;
    const cross = show && (def.kind === 'gun' || game.touch?.enabled);
    if (el.cross.hidden === cross) el.cross.hidden = !cross;
    if (show) {
      const name = def.name;
      if (el.name.textContent !== name) el.name.textContent = name;
      let ammo = '';
      if (def.kind === 'gun') {
        const a = this._ammo(def.id);
        ammo = this.reloading > 0 ? '換彈匣中…' : `${a.mag} / ${a.reserve}`;
      } else ammo = '近戰';
      if (el.ammo.textContent !== ammo) el.ammo.textContent = ammo;
      const keys = game.touch?.enabled ? '' : def.kind === 'gun' ? '左鍵／G 開槍　C 換彈匣　Q 換武器　X 收起' : '左鍵／G 攻擊　Q 換武器　X 收起';
      if (el.keys.textContent !== keys) el.keys.textContent = keys;
    }
    const warn = this.witnesses.warningText() || this.delayedText;
    if (el.warn.textContent !== warn) el.warn.textContent = warn;
    if (el.warn.hidden === Boolean(warn)) el.warn.hidden = !warn;
  }

  /** 小地圖：目擊者（黃色）、正在報警的人（紅色） */
  markers(out) {
    return this.witnesses.markers(out);
  }
}

const SEE_IGNORE = new Set(['streetLight', 'tree', 'trafficLight']);

/** 子彈（射線）和一台車（有方向的長方體）：回傳距離或 null */
function rayBox(org, dir, car) {
  const fx = car.fx ?? -Math.sin(car.yaw ?? 0);
  const fz = car.fz ?? -Math.cos(car.yaw ?? 0);
  const rx = car.rx ?? -fz;
  const rz = car.rz ?? fx;
  const ox = org.x - car.position.x;
  const oz = org.z - car.position.z;
  const oy = org.y - car.position.y;
  const axes = [
    [ox * fx + oz * fz, dir.x * fx + dir.z * fz, car.halfLength],
    [ox * rx + oz * rz, dir.x * rx + dir.z * rz, car.halfWidth],
    [oy - car.height / 2, dir.y, car.height / 2],
  ];
  let t0 = 0;
  let t1 = Infinity;
  for (const [o, d, h] of axes) {
    if (Math.abs(d) < 1e-6) {
      if (Math.abs(o) > h) return null;
      continue;
    }
    let a = (-h - o) / d;
    let b = (h - o) / d;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a);
    t1 = Math.min(t1, b);
    if (t0 > t1) return null;
  }
  return t0 > 0.3 ? t0 : null;
}
