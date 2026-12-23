import { formatMoney } from '../game/Shops.js';
import { CRIME, MAX_STARS } from './crimes.js';
import { Messages } from './Messages.js';
import { PoliceCars } from './PoliceCars.js';
import { Officers } from './Officers.js'; // [警察追人]
import { Jail, clockText } from './Jail.js'; // [監獄]
import './police.css';

/**
 * [警察] 警察系統：打擊犯罪。
 *
 * - 通緝星等（右上角的星星，0～5 顆）：犯罪的評分標準在 crimes.js（罰單逾期、撞警車 1 星；搶商店、搶銀行、偷警車 2 星；
 *   綁架路人、偷開飛機 3 星；被通緝時又犯罪再多 1 星）。
 * - 罰單：撞車、撞到行人會開罰單，警察局用手機簡訊通知，3 分鐘內沒繳（警察局、郵局、便利商店）就被通緝 1 星，
 *   之後每拖 3 分鐘再多 1 星。
 * - 警車：星星越多，出動的警車越多、開越快（PoliceCars.js）。小地圖上是紅藍色的點。
 * - [警察追人] 警察會一直追到抓到你為止，不會自己放棄：開車追、下車跑步追、衝進建築裡抓（Officers.js）。
 *   只有罰單逾期的通緝，把罰單繳清就撤銷。關掉網頁再打開也還在通緝。
 * - 被逮捕：停下來被警車包圍幾秒 → 關進最近警察局的拘留室（Jail.js：刑期、假釋金看犯了什麼罪），人質放走。
 * - 昏倒送醫也會撤銷通緝（[逃獄] 逃犯不會撤銷）。
 */

const FINE_DUE = 180; // 罰單幾秒內要繳（遊戲進行中的秒數）
const FINE_REMIND = 120; // 開罰單後多久提醒一次
const CRASH_FINE = 400; // 開車撞到別的車的罰單
const CRASH_IMPACT = 5; // 撞擊速度超過這個（公尺/秒）才算車禍
const CRASH_COOLDOWN = 8; // 幾秒內只開一張車禍罰單
const RAM_COOLDOWN = 4;
const WANT = [0, 1, 2, 3, 4, 4]; // 出動幾台警車
const ARREST_SPEED = 2.5; // 玩家慢於這個（公尺/秒）
const ARREST_REACH = 3.4; // 警車車身外這麼近
const ARREST_TIME = 2.6; // 被包圍這麼久就被逮捕
const GRAB_RATE = 2; // [警察追人] 被警察抓住時快幾倍
const BUSTED_SWAP = 1.1; // 被逮捕：畫面變黑後幾秒換到警察局
const BUSTED_END = 1.5;
const KIDNAP_REACH = 5.5; // 路人離車子多近才拉得上車
const KIDNAP_GUN_REACH = 9; // [武器] 身上有槍時
const STATION = '信義分局';

export class PoliceSystem {
  constructor(game) {
    this.game = game;
    this.messages = new Messages(game);
    this.cars = game.world.graph ? new PoliceCars(game) : null;
    this.stars = 0;
    this.sinceCrime = Infinity;
    this.arrest = 0;
    this.busted = null;
    this.hostage = null;
    this.record = []; // [監獄] 這次通緝犯了哪些罪（crimes.js 的 id）
    this.jail = new Jail(this); // [監獄]
    this.officers = new Officers(this); // [警察追人]
    const wanted = this.data.wanted; // [警察追人] 上次離開遊戲時還在通緝
    if (wanted && !this.jail.active && this.cars?.available) {
      this.stars = Math.min(MAX_STARS, Math.max(1, Math.round(wanted.stars) || 1));
      this.record = Array.isArray(wanted.record) ? wanted.record.filter((id) => CRIME[id]) : [];
    }
    this._crash = 0;
    this._ram = 0;
    this._stolen = null; // 已經算過「偷警車」的那台
    this._markers = [];
    this._lastFines = game.life.fines;
    this._buildHud();
    this._renderHud(true);
  }

  get data() {
    return this.messages.data;
  }

  /** 被逮捕的畫面中：角色不能動（Game._busy） */
  get busy() {
    return this.busted !== null;
  }

  get wanted() {
    return this.stars > 0;
  }

  /** 犯罪：依照評分標準加星，通知警察出動 */
  report(id, { where = null } = {}) {
    const crime = CRIME[id];
    if (!crime || !this.cars?.available) return;
    const before = this.stars;
    this.record.push(id); // [監獄] 刑期用
    this.stars = Math.min(MAX_STARS, before > 0 ? Math.max(before + 1, crime.stars) : crime.stars);
    this.sinceCrime = 0;
    this.data.wanted = { stars: this.stars, record: this.record }; // [警察追人]
    const star = '★'.repeat(this.stars);
    const place = where ? `（${where}）` : '';
    this.messages.send(STATION, before > 0 ? `你又犯了「${crime.name}」${place}，通緝升到 ${star}。警車增援中，立刻停車投降！` : `你因為「${crime.name}」${place}被列為通緝（${star}）。警車已經出動，請立刻停車投降。`);
    this._renderHud(true);
  }

  /** 昏倒送醫：撤銷通緝、人質放走 */
  onWasted() {
    this.jail.cancel(); // [監獄]
    if (this.hostage) this.hostage = null;
    // [逃獄] 逃犯送醫後還是通緝中（不然昏倒一次就不用回去關了）；追你的警車先離開，會再派新的來
    if (this.stars > 0 && this.jail.escaped) {
      this.arrest = 0;
      this.officers.clear();
      this.cars?.dismissAll();
      this.messages.send(STATION, '你被送醫了，但你是逃犯，通緝不會撤銷。警車正在趕過去。');
    } else if (this.stars > 0) this._clear(`你被送醫了，${STATION}撤銷了對你的通緝。`);
  }

  /** 每格畫面（Game._frame，遊戲進行中） */
  update(dt) {
    const game = this.game;
    const inside = game.interiors.active;
    const p = game._worldPosition();
    this.sinceCrime += dt;
    this._ram = Math.max(0, this._ram - dt);
    this._crash = Math.max(0, this._crash - dt);

    if (this.busted) {
      this._updateBusted(dt);
    } else if (!game._busy) {
      if (game.input.wasPressed('KeyU') && !this.jail.active) this._onKidnapKey();
    }

    this.jail.update(dt); // [監獄] 刑期倒數、時間到放人
    this._updateFines(dt);
    // [飛機] 坐進停機坪的飛機（Game.mode 變成 'flying'）= 偷開飛機，3 星
    const flying = game.mode === 'flying';
    if (flying && !this._wasFlying && !game.transit?.pilot?.hijacked) this.report('plane', { where: '松山機場' }); // [劫機] 劫機已經用「劫機」通報過了，不要再報一次
    this._wasFlying = flying;
    if (!inside && !this.busted) this._checkCrash();
    this._checkStolenCop();
    this._kidnapTimer = (this._kidnapTimer ?? 0) - dt;
    if (this._kidnapTimer <= 0) {
      // 觸控的「綁架／放人」按鈕要不要出現（每 0.3 秒看一次）
      this._kidnapTimer = 0.3;
      const car = game.mode === 'driving' ? game.vehicle : null;
      this.kidnapReady = Boolean(this.hostage) || Boolean(car && !inside && this.cars?.available && car.spec.kind !== 'scooter' && Math.abs(car.forwardSpeed) < 2 && this._nearestPed(car));
    }

    if (this.stars > 0) {
      const gone = game.teleporter?.active && game.teleporter.phase !== 'cast'; // [傳送陣] 已經變成光：抓不到（陣法還在展開時抓得到）
      if (gone) this.arrest = 0;
      else if (!this.busted && !flying && !game._wasted) this._checkArrest(dt, p); // 開飛機時抓不到（降落、下飛機才會被抓）
      else if (flying) this.arrest = 0;
    } else this.arrest = 0;

    const chasing = this.stars > 0 && !this.busted;
    this.cars?.update(dt, {
      want: chasing ? WANT[this.stars] : 0,
      target: chasing ? { x: p.x, z: p.z } : null, // [警察追人] 一直知道你在哪
      stars: this.stars,
      playerPos: p,
      inside,
    });
    this.officers.update(dt, chasing); // [警察追人]
    if (game.minimap) game.minimap.police = this.cars ? this.officers.markers(this.cars.markers(this._markers)) : [];
    this._renderHud();
    // 記下這一格玩家車子的速度（下一格判斷撞車是不是玩家撞過去的）
    const car = game.mode === 'driving' ? game.vehicle : null;
    if (car) this._pv = { x: car.vx, z: car.vz };
    else this._pv = null;
  }

  /** 手機「簡訊」App 上面的一行狀態 */
  statusText() {
    const parts = [];
    if (this.stars > 0) parts.push(`通緝中 ${'★'.repeat(this.stars)}`);
    else parts.push('沒有被通緝');
    const fines = this.game.life.fines;
    if (fines > 0) parts.push(`罰單 ${formatMoney(fines)}（${this._fineLeftText()} 內要繳）`);
    if (this.hostage) parts.push('車上有人質（U 放人）');
    return parts.join('・');
  }

  // ---------- 罰單 ----------

  _updateFines(dt) {
    const game = this.game;
    const data = this.data;
    const fines = game.life.fines;
    if (!Number.isFinite(data.fineAge)) data.fineAge = 0;
    if (fines > this._lastFines) {
      // 新的罰單：簡訊通知期限
      const add = fines - this._lastFines;
      if (this._lastFines <= 0) data.fineAge = 0;
      data.reminded = false;
      this.messages.send(STATION, `罰單通知：你有一張 ${formatMoney(add)} 的罰單（一共 ${formatMoney(fines)}）。請在 ${this._fineLeftText()} 內繳清（手機「簡訊」可以直接繳，也可以到警察局、郵局或便利商店），逾期不繳會被通緝。`);
      game.save.markDirty();
    } else if (fines <= 0 && this._lastFines > 0) {
      data.fineAge = 0;
      data.reminded = false;
      // [警察追人] 只是罰單逾期：繳清就不追了
      if (this.stars > 0 && !this.busted && this.record.every((id) => id === 'fine')) this._clear('罰單已經繳清，通緝撤銷。謝謝你的配合。');
      else this.messages.send(STATION, '罰單已經繳清，謝謝你的配合。');
    }
    this._lastFines = fines;
    if (fines <= 0 || this.busted) return;
    data.fineAge += dt;
    if (!data.reminded && data.fineAge >= FINE_REMIND) {
      data.reminded = true;
      this.messages.send(STATION, `提醒：罰單 ${formatMoney(fines)} 還沒繳，剩 ${this._fineLeftText()}。打開手機「簡訊」就能繳，逾期會被通緝！`);
    }
    if (data.fineAge >= FINE_DUE) {
      data.fineAge = 0;
      data.reminded = false;
      this.report('fine');
    }
  }

  _fineLeftText() {
    const left = Math.max(0, Math.ceil(FINE_DUE - (this.data.fineAge ?? 0)));
    return `${Math.floor(left / 60)} 分 ${String(left % 60).padStart(2, '0')} 秒`;
  }

  /** 開車撞到別的車：車禍罰單；撞到警車：通緝 */
  _checkCrash() {
    const game = this.game;
    const car = game.mode === 'driving' ? game.vehicle : null;
    if (!car || car.impact < CRASH_IMPACT) return;
    if (game.passenger && car.ai) return; // [座位] 坐 NPC 開的車：撞車不是你的錯
    let other = null;
    for (const c of game.vehicles.query(car.position.x - 8, car.position.z - 8, car.position.x + 8, car.position.z + 8, this._near ?? (this._near = []))) {
      if (c === car || c.impact < CRASH_IMPACT * 0.6) continue;
      if (Math.hypot(c.position.x - car.position.x, c.position.z - car.position.z) > c.radius + car.radius + 0.8) continue;
      other = c;
      break;
    }
    if (!other) return;
    // 是不是玩家撞過去的：玩家的車朝對方開過去的速度夠快（停著被撞、被警車追撞不算）
    const dx = other.position.x - car.position.x;
    const dz = other.position.z - car.position.z;
    const d = Math.hypot(dx, dz) || 1;
    const pv = this._pv ?? { x: car.vx, z: car.vz }; // 撞之前那一格的速度
    if ((pv.x * dx + pv.z * dz) / d < CRASH_IMPACT * 0.7) return;
    if (this.cars?.isCop(other)) {
      if (this._ram > 0) return;
      this._ram = RAM_COOLDOWN;
      if (this.stars === 0 || this.sinceCrime > RAM_COOLDOWN) this.report('ramCop');
      return;
    }
    if (this._crash > 0 || !game.world.doorIndex) return;
    this._crash = CRASH_COOLDOWN;
    game.life.addFine(CRASH_FINE);
    game.hud.showToast(`撞車了！交通事故罰單 ${formatMoney(CRASH_FINE)}（警察局會傳簡訊給你）`, 3000);
  }

  /** 開走警車：偷警車 */
  _checkStolenCop() {
    const car = this.game.mode === 'driving' ? this.game.vehicle : null;
    if (!car || !this.cars?.isCop(car)) return;
    if (this.game.multiplayer?.riding?.car === car) return; // [多人連線] 坐在朋友的車上（借來的車剛好是警車款）不算偷
    if (this._stolen === car) return;
    this._stolen = car;
    this.report('copCar');
  }

  // ---------- 逮捕 ----------

  _checkArrest(dt, p) {
    const game = this.game;
    const speed = game.mode === 'driving' ? Math.abs(game.vehicle.forwardSpeed) : Math.hypot(game.player.velocity.x, game.player.velocity.z);
    let close = false;
    if (speed < ARREST_SPEED && this.cars && !game.interiors.active) {
      for (const cop of this.cars.active) {
        const car = cop.car;
        if (car.speed > 5) continue;
        if (Math.hypot(car.position.x - p.x, car.position.z - p.z) < car.radius + ARREST_REACH) close = true;
      }
    }
    const grabbed = this.officers.grabbing; // [警察追人] 警察抓到你了：比較快
    if (close || grabbed) {
      this.arrest += grabbed ? dt * GRAB_RATE : dt;
      if (this.arrest >= ARREST_TIME) this._startBusted();
    } else this.arrest = Math.max(0, this.arrest - dt * 1.5);
  }

  _startBusted() {
    const game = this.game;
    this.busted = { t: 0, swapped: false };
    this.arrest = 0;
    game.teleporter?.cancel(); // [傳送陣] 陣法還沒完成就被抓到：傳送失敗
    game.menu?.close();
    game.phone?.close({ resume: false });
    game.autopilot?.stop();
    game.hud.setFade(true);
    this._bustedEl.hidden = false;
    this._bustedEl.classList.add('is-visible');
    this._bustedText.textContent = '';
    game.audio?.chime('fail');
  }

  _updateBusted(dt) {
    const game = this.game;
    const b = this.busted;
    b.t += dt;
    if (game.mode === 'driving') Object.assign(game.vehicle.controls, { throttle: 0, brake: 1, steer: 0, handbrake: true, autoBrake: true });
    if (!b.swapped && b.t >= BUSTED_SWAP) {
      b.swapped = true;
      const life = game.life;
      const fines = life.fines; // 沒繳的罰單併到刑期裡：假釋時一起付，關滿就抵掉
      if (fines > 0) life.reduceFines(fines);
      this.data.fineAge = 0;
      this._lastFines = 0;
      const freed = this.hostage ? '，人質已經平安回家' : '';
      this.hostage = null;
      const { where, time } = this._toStation(fines); // [監獄] 關進拘留室
      const text = time ? `關進${where}的拘留室，刑期 ${clockText(time)}${freed}` : `被帶到${where}${freed}`;
      this._bustedText.textContent = text;
      this.stars = 0;
      this.record = [];
      this.data.wanted = null;
      this.officers.clear();
      this.cars?.dismissAll();
      this.messages.send(STATION, `你已經被逮捕，${text}。通緝已撤銷。${time ? `想早點出來，可以付假釋金 ${formatMoney(this.jail.price)}（在牢房裡按 E）。` : ''}`);
      game.hud.setFade(false);
    }
    if (b.t >= BUSTED_SWAP + BUSTED_END + 1.6) {
      this.busted = null;
      this._bustedEl.classList.remove('is-visible');
      setTimeout(() => {
        if (!this.busted) this._bustedEl.hidden = true;
      }, 600);
    }
  }

  /** [監獄] 帶到最近的警察局、關進拘留室；回傳 { where 地點名稱, time 刑期（秒；0 = 沒有警察局可以關） } */
  _toStation(fines) {
    const game = this.game;
    const p = game._worldPosition();
    const px = p.x;
    const pz = p.z;
    const was = game.mode === 'driving' ? game.vehicle : null; // 被抓時開的車（自己的車就把那台開到警察局門口）
    if (game.mode === 'driving') game._leaveVehicle();
    game._leaveInterior();
    let best = null;
    let bestD = Infinity;
    for (const door of game.world.doors ?? []) {
      if (door.use !== 'police') continue;
      const d = Math.hypot(door.ax - px, door.az - pz);
      if (d < bestD) {
        bestD = d;
        best = door;
      }
    }
    if (!best) return { where: '警察局', time: 0 };
    game.player.velocity.set(0, 0, 0);
    const { time } = this.jail.start(best, this.record, fines, was); // 車子等出獄時再停到門口
    return { where: best.name || '警察局', time };
  }

  /**
   * 放出警察局時，把玩家的一台車停在門口附近的路邊：被抓時開的是自己的車就停那台
   * （V12 超跑、V8 油電超跑、車行買的車），不是的話（偷來的車、警車、走路）停 V12 超跑。回傳說明文字
   */
  _parkAtStation(was, spot) {
    const game = this.game;
    const near = (car) => car && Math.hypot(car.position.x - spot.x, car.position.z - spot.z) < 80;
    const p1 = game.p1Car?.car;
    if (was && was === p1) {
      game.p1Car.respawnNear(spot.x, spot.z, false);
      if (near(p1)) return 'V8 油電超跑';
    }
    const garage = game.garage;
    if (was && garage?.owns?.(was)) {
      const entry = garage.entries.find((e) => garage.carFor(e) === was);
      if (entry && garage.summon(entry, spot.x, spot.z)) return entry.name;
    }
    const svj = game.playerCar?.car;
    if (svj) {
      game.playerCar.respawnNear(spot.x, spot.z);
      if (near(svj)) return 'V12 超跑';
    }
    return '';
  }

  _clear(text) {
    this.stars = 0;
    this.record = []; // [監獄]
    this.data.wanted = null; // [警察追人]
    this.game.save.markDirty();
    this.arrest = 0;
    this.cars?.dismissAll();
    this.messages.send(STATION, text);
    this.game.audio?.chime('success');
    this._renderHud(true);
  }

  // ---------- 搶劫 ----------

  /** Shops 的選單多一個「搶劫」（銀行、郵局、商店、餐廳的櫃台）；不能搶的地方回傳 [] */
  robItems(place, station = null) {
    const kind = this._robKind(place, station);
    if (!kind || !this.cars?.available) return [];
    const game = this.game;
    const data = this.data;
    if (!data.robbed || typeof data.robbed !== 'object') data.robbed = {};
    const key = String(place.id ?? place.name ?? `${place.ax},${place.az}`);
    const today = game.day ?? 0;
    const done = data.robbed[key] === today;
    const bank = kind === 'bank';
    // [武器] 身上有武器：可以亮出武器搶，店員不敢拖延，搶得比較多（罪比較重 ★★★）
    const weapons = game.weapons;
    const armed = weapons?.hasWeapon ? [
      {
        label: bank ? '持械搶銀行' : '持械搶劫',
        detail: done ? '今天已經搶過了，錢都鎖起來了' : `亮出${(weapons.drawn ?? weapons.ownedList.at(-1)).short}逼店員把錢交出來：搶得比較多，會被通緝 ★★★`,
        note: bank ? '約 $6,000～11,000' : '約 $800～1,800',
        disabled: done,
        action: () => {
          const amount = bank ? 6000 + Math.round(Math.random() * 50) * 100 : 800 + Math.round(Math.random() * 100) * 10;
          data.robbed[key] = today;
          game.life.earn(amount);
          this.report('armedRob', { where: place.name });
          weapons.startRobbery?.(station); // [投降] 店員舉手把錢推出來、客人蹲下抱頭
          game.hud.showToast(`店員嚇得把錢都交出來：${formatMoney(amount)}！警鈴響了，快逃！`, 3200);
        },
      },
    ] : [];
    return [
      ...armed,
      {
        label: bank ? '搶銀行' : '搶劫',
        detail: done ? '今天已經搶過了，錢都鎖起來了' : `搶走${bank ? '櫃台' : '收銀台'}的現金，會被通緝 ★★（警察馬上就到）`,
        note: bank ? '約 $3,000～6,000' : '約 $300～900',
        disabled: done,
        action: () => {
          const amount = bank ? 3000 + Math.round(Math.random() * 30) * 100 : 300 + Math.round(Math.random() * 60) * 10;
          data.robbed[key] = today;
          game.life.earn(amount);
          this.report(bank ? 'robBank' : 'robStore', { where: place.name });
          game.hud.showToast(`搶到 ${formatMoney(amount)}！店員按了警鈴，快逃！`, 3200);
        },
      },
    ];
  }

  _robKind(place, station) {
    if (!place || place.use === 'home' || this.game.shops?.isHome?.(place)) return null;
    if (station) {
      if (station.action === 'bank') return 'bank';
      if (station.action === 'shop' || station.action === 'food') return 'store';
      return null;
    }
    if (place.use === 'bank' || place.use === 'post') return 'bank';
    if (place.use === 'convenience' || place.use === 'supermarket') return 'store';
    return null;
  }

  // ---------- 綁架 ----------

  _onKidnapKey() {
    const game = this.game;
    if (game.interiors.active) return;
    const driving = game.mode === 'driving';
    const car = game.vehicle;
    if (this.hostage) {
      if (driving && Math.abs(car.forwardSpeed) > 2) {
        game.hud.showToast('先停車才能放人（U）', 2000);
        return;
      }
      this._release(driving ? car.position : game.player.position);
      return;
    }
    if (!driving) {
      game.hud.showToast(game.weapons?.hasGun ? '綁架要開車：停在路人旁邊按 U（身上有槍，9 公尺內的路人都不敢跑）' : '綁架要開車：停在路人旁邊再按 U', 2400); // [武器]
      return;
    }
    if (car.spec.kind === 'scooter') {
      game.hud.showToast('機車載不了人質', 2000);
      return;
    }
    if (Math.abs(car.forwardSpeed) > 2) {
      game.hud.showToast('先停車，才能把路人拉上車（U）', 2000);
      return;
    }
    const ped = this._nearestPed(car);
    if (!ped) {
      game.hud.showToast('車子旁邊沒有路人', 1800);
      return;
    }
    if (!this.cars?.available) return;
    if (game.passenger) {
      game.hud.showToast('要坐在駕駛座才能綁架', 2000);
      return;
    }
    // [上下車] 玩家下車抓住路人、押進車裡；抓到的那一刻開始通緝
    const grabbed = () => {
      this.hostage = { look: ped.look };
      if (game.weapons?.hasGun) game.hud.showToast('你亮出槍：路人嚇得不敢反抗，乖乖上車', 2400); // [武器]
      this.report('kidnap', { where: game.navigation?.roadNameAt?.(car.position.x, car.position.z) || null });
    };
    if (!game.boarding.kidnap(car, ped, grabbed)) game.hud.showToast('這裡太擠了，沒辦法下車抓人', 2200);
  }

  _nearestPed(car) {
    let best = null;
    let bestD = (this.game.weapons?.hasGun ? KIDNAP_GUN_REACH : KIDNAP_REACH) + car.halfWidth; // [武器] 有槍：比較遠的路人也不敢跑，乖乖過來
    for (const ped of this.game.pedestrians?.peds ?? []) {
      if (!ped.active || ped.mode === 'down' || ped.mode === 'getup') continue;
      const d = Math.hypot(ped.position.x - car.position.x, ped.position.z - car.position.z);
      if (d < bestD) {
        bestD = d;
        best = ped;
      }
    }
    return best;
  }

  /** 放人：人質出現在旁邊的人行道上，跑走 */
  _release(at) {
    const game = this.game;
    // [上下車] 人質坐在車上：開門讓他下車跑走
    const where = game.boarding.hostageCar;
    if (where && Math.hypot(where.position.x - at.x, where.position.z - at.z) > 8) {
      game.hud.showToast('人質在車上，走近車子再放人（U）', 2200);
      return;
    }
    const freed = () => {
      this.hostage = null;
      game.hud.showToast('人質下車跑走了', 2400);
    };
    if (game.boarding.release(freed)) return;
    const system = game.pedestrians;
    const hostage = this.hostage;
    this.hostage = null;
    const peds = system?.peds ?? [];
    // 用一個沒在用、或離玩家最遠的行人
    let ped = peds.find((x) => !x.active) ?? null;
    if (!ped) {
      let far = -1;
      for (const x of peds) {
        const d = Math.hypot(x.position.x - at.x, x.position.z - at.z);
        if (d > far) {
          far = d;
          ped = x;
        }
      }
    }
    const focus = { x: at.x, z: at.z };
    if (ped && system._spawn && (system._spawn(ped, focus, 0, 9, false) || system._spawn(ped, focus, 0, 18, false))) {
      if (hostage?.look) {
        ped.look = hostage.look;
        system.crowd?.setLook?.(ped.index, ped.look);
      }
      ped.flee = 6;
    }
    game.hud.showToast('人質下車跑走了', 2400);
  }

  // ---------- 畫面 ----------

  _buildHud() {
    const hud = document.getElementById('hud') ?? document.body;
    const el = document.createElement('div');
    el.className = 'police-hud';
    el.innerHTML = '<div class="police-stars" aria-label="通緝星等"></div><div class="police-line"></div><div class="police-arrest" hidden><span>警察要抓你了！快跑</span><i></i></div>';
    hud.append(el);
    this._starsEl = el.querySelector('.police-stars');
    this._lineEl = el.querySelector('.police-line');
    this._arrestEl = el.querySelector('.police-arrest');
    this._arrestBar = el.querySelector('.police-arrest i');
    const busted = document.createElement('div');
    busted.className = 'police-busted';
    busted.hidden = true;
    busted.innerHTML = '<div class="police-busted-title">被逮捕了</div><div class="police-busted-text"></div>';
    (document.getElementById('app') ?? document.body).append(busted);
    this._bustedEl = busted;
    this._bustedText = busted.querySelector('.police-busted-text');
    this._hudTimer = 0;
  }

  _renderHud(force = false) {
    this._hudTimer -= 1 / 60;
    if (!force && this._hudTimer > 0) {
      this._renderArrest();
      return;
    }
    this._hudTimer = 0.2;
    const stars = this.stars;
    const html = stars > 0 ? `${'<b>★</b>'.repeat(stars)}${'<i>★</i>'.repeat(MAX_STARS - stars)}` : '';
    if (this._starsHtml !== html) {
      this._starsHtml = html;
      this._starsEl.innerHTML = html;
    }
    const parts = [];
    const fines = this.game.life.fines;
    if (fines > 0) parts.push(`罰單 ${formatMoney(fines)}・${this._fineLeftText()} 內繳`);
    if (this.hostage) parts.push('車上有人質（停車按 U 放人）');
    const escaped = stars > 0 ? this.jail.escaped : null;
    if (escaped) parts.push(`逃犯（還有 ${clockText(escaped.left)}沒關完）`); // [逃獄]
    if (stars > 0 && this.game.interiors.active) {
      const wait = this.officers.raidIn; // [警察追人]
      parts.push(wait === null ? '警察在外面等你' : wait > 0 ? `警察 ${Math.ceil(wait)} 秒後衝進來` : '警察進來抓你了！');
    } else if (stars > 0) parts.push('警察在追你');
    const line = parts.join('　');
    if (this._line !== line) {
      this._line = line;
      this._lineEl.textContent = line;
    }
    this._renderArrest();
  }

  _renderArrest() {
    const show = this.arrest > 0.15 && !this.busted;
    this._arrestEl.hidden = !show;
    if (show) this._arrestBar.style.width = `${Math.min(100, (this.arrest / ARREST_TIME) * 100).toFixed(0)}%`;
  }
}
