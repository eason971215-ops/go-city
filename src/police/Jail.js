import { formatMoney } from '../game/Shops.js';
import { lookColors } from '../game/Outfits.js';
import { CRIME } from './crimes.js';

/**
 * [監獄] 被逮捕後關進拘留室（InteriorLayouts 的 jail），刑期和假釋金依照犯了什麼罪來算（crimes.js 的 jail、parole）。
 *
 * - 刑期：最重的罪全算，其他的罪算一半；被關過的人每次多 15%（最多多 60%）。
 * - 假釋：在牢房裡按 E 可以付錢馬上出去；關得越久假釋金越便宜。沒繳的罰單一起付清。
 * - 關滿：時間到自動放人，不用付錢，罰單也抵掉。
 * - [逃獄] 坐牢時用傳送陣（Teleporter.js）逃出去：通緝 4 星，沒關完的刑期記在 data.police.escaped，
 *   被抓回來時加在新的刑期上（假釋金、罰單也是），而且送醫不會撤銷通緝。
 * - 存在存檔裡（data.police.jail）：關掉網頁再打開，還是關著，從剩下的時間繼續（遊戲暫停時不算時間）。
 */
const MAX_TIME = 300; // 最多關幾秒
const MAX_ESCAPED = 600; // [逃獄] 被抓回來的逃犯最多關幾秒
const OTHER = 0.5; // 最重的罪以外的罪算幾成
const REPEAT = 0.15; // 每被關過一次多幾成
const REPEAT_MAX = 4;
const PAROLE_MIN = 0.2; // 快關完時假釋金最少還要幾成
const UNIFORM = { top: 'shirt', jacket: '#d9782d', pants: '#d9782d', collar: '#b8601f', backpack: null, wear: {} };

/** 依照犯罪紀錄（crimes.js 的 id，可以重複）算刑期（秒）和假釋金 */
export function sentenceFor(record, priors = 0) {
  const crimes = record.map((id) => CRIME[id]).filter(Boolean);
  if (!crimes.length) crimes.push(CRIME.fine);
  const sum = (key) => {
    const values = crimes.map((c) => c[key]).sort((a, b) => b - a);
    return values.reduce((total, value, i) => total + value * (i ? OTHER : 1), 0);
  };
  const factor = 1 + REPEAT * Math.min(REPEAT_MAX, Math.max(0, priors));
  return {
    time: Math.min(MAX_TIME, Math.round((sum('jail') * factor) / 5) * 5),
    parole: Math.round((sum('parole') * factor) / 100) * 100,
  };
}

/** 罪名清單：同一種罪合併成「搶商店 ×2」 */
function crimeNames(record) {
  const count = new Map();
  for (const id of record) count.set(id, (count.get(id) ?? 0) + 1);
  return [...count].map(([id, n]) => `${CRIME[id]?.name ?? id}${n > 1 ? ` ×${n}` : ''}`).join('、');
}

export function clockText(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  return s >= 60 ? `${Math.floor(s / 60)} 分 ${String(s % 60).padStart(2, '0')} 秒` : `${s} 秒`;
}

export class Jail {
  constructor(police) {
    this.police = police;
    this.game = police.game;
    this._car = null; // 被抓時開的車（出獄時停在門口）
    this._leaving = false;
    this._shown = -1;
    this._el = document.createElement('div');
    this._el.className = 'jail-hud';
    this._el.hidden = true;
    this._el.innerHTML = '<b>服刑中</b><span class="jail-crimes"></span><strong></strong><i><u></u></i><small></small><small class="jail-escape" hidden>打開地圖可以用傳送陣逃獄</small>';
    (document.getElementById('hud') ?? document.body).append(this._el);
  }

  /** 存檔裡的刑期 { door, crimes, time, left, parole, fines }；沒被關是 null */
  get term() {
    return this.police.data.jail ?? null;
  }

  get active() {
    return this.term !== null;
  }

  /** 現在付多少可以假釋：剩越少越便宜，加上沒繳的罰單 */
  get price() {
    const t = this.term;
    if (!t) return 0;
    const share = Math.max(PAROLE_MIN, t.left / t.time);
    return Math.ceil((t.parole * share) / 100) * 100 + t.fines;
  }

  /** 關進去；回傳刑期。door：警察局的門 */
  start(door, record, fines, car = null) {
    const data = this.police.data;
    let { time, parole } = sentenceFor(record, data.arrests ?? 0);
    let crimes = record.length ? [...record] : ['fine'];
    const old = this.escaped;
    if (old) {
      // [逃獄] 上次沒關完的刑期、假釋金、罰單加上去
      time = Math.min(MAX_ESCAPED, time + old.left);
      parole += old.parole;
      fines += old.fines;
      crimes = [...old.crimes, ...crimes];
      data.escaped = null;
    }
    data.arrests = (data.arrests ?? 0) + 1;
    data.jail = { door: door.id, crimes, time, left: time, parole, fines };
    this._car = car;
    this.game.save.markDirty();
    if (!this._enter(door)) this._free(door);
    return { time, parole };
  }

  /** [逃獄] 逃獄還沒被抓回來：沒關完的 { crimes, left, parole, fines }；不是逃犯是 null */
  get escaped() {
    const old = this.police.data.escaped;
    return old && Array.isArray(old.crimes) && [old.left, old.parole, old.fines].every(Number.isFinite) ? old : null;
  }

  /** [逃獄] 用傳送陣離開牢房（Teleporter 搬移玩家的時候）：變成逃犯、馬上通緝。回傳有沒有逃獄 */
  escape() {
    const t = this.term;
    if (!t) return false;
    const where = this.game.world.doors?.find((d) => d.id === t.door)?.name || null;
    this.police.data.escaped = { crimes: [...t.crimes], left: Math.ceil(t.left), parole: this.price - t.fines, fines: t.fines };
    this._car = null;
    this._forget();
    this.game._applyLook(); // 換回自己的衣服
    this.police.report('escape', { where });
    return true;
  }

  /** 打開遊戲時：上次還沒關完，回到牢房 */
  resume() {
    const t = this.term;
    if (!t) return;
    const door = this.game.world.doors?.find((d) => d.id === t.door);
    if (!door || !(t.time > 0) || !Number.isFinite(t.left) || !Number.isFinite(t.parole)) {
      this._forget();
      return;
    }
    if (!Array.isArray(t.crimes)) t.crimes = ['fine'];
    if (!Number.isFinite(t.fines)) t.fines = 0;
    if (!this._enter(door)) this._free(door);
  }

  _enter(door) {
    this._leaving = false;
    this._shown = -1;
    if (!this.game._enterInterior(door, { variant: 'jail' })) return false;
    this.game._applyLook(); // 換上囚服
    return true;
  }

  /** 囚服（Game._applyLook 用）；沒被關是 null */
  get look() {
    return this.active ? { ...(lookColors(this.game.life.data) ?? {}), ...UNIFORM } : null;
  }

  /** 每格畫面（遊戲進行中）：時間到就放人 */
  update(dt) {
    const t = this.term;
    if (!t) return;
    if (this.game.teleporter?.active) return; // [逃獄] 正在傳送：先不倒數，不會剛好同時被放出去
    if (!this._leaving) {
      t.left = Math.max(0, t.left - dt);
      this._saveTimer = (this._saveTimer ?? 0) + dt;
      if (this._saveTimer > 5) {
        this._saveTimer = 0;
        this.game.save.markDirty();
      }
      if (t.left <= 0 && !this.police.busted) this._release('刑期服滿');
    }
    const left = Math.ceil(t.left);
    if (left === this._shown) return;
    this._shown = left;
    const el = this._el;
    el.hidden = false;
    el.querySelector('.jail-crimes').textContent = crimeNames(t.crimes);
    el.querySelector('strong').textContent = `還要關 ${clockText(left)}`;
    el.querySelector('u').style.width = `${(1 - t.left / t.time) * 100}%`;
    el.querySelector('small').textContent = `假釋金 ${formatMoney(this.price)}（關越久越便宜）`;
    el.querySelector('.jail-escape').hidden = !this.game.teleporter?.owned; // [逃獄]
  }

  /** 牢房鐵門的選單（Shops 的 'jail' 站點） */
  items() {
    const t = this.term;
    if (!t) return [];
    const price = this.price;
    const money = this.game.life.spendable;
    const fines = t.fines > 0 ? `，含罰單 ${formatMoney(t.fines)}` : '';
    return [
      {
        label: '付假釋金，馬上出獄',
        detail: money >= price ? `先扣現金，不夠再扣銀行存款${fines}` : `錢不夠：現金加存款只有 ${formatMoney(money)}${fines}`,
        note: formatMoney(price),
        disabled: money < price,
        action: () => this._payParole(),
      },
      {
        label: '繼續服刑',
        detail: `罪名：${crimeNames(t.crimes)}。關滿就放你走，不用付錢`,
        note: `剩 ${clockText(t.left)}`,
        action: () => this.game.menu.close(),
      },
    ];
  }

  _payParole() {
    if (!this.active || this._leaving) return;
    const price = this.price;
    if (!this.game.life.pay(price)) {
      this.game.hud.showToast('錢不夠付假釋金', 2000);
      return;
    }
    this._release(`付了假釋金 ${formatMoney(price)}`);
  }

  /** 出獄：畫面淡出 → 站在警察局門口，車子停在路邊 */
  _release(reason) {
    const game = this.game;
    if (this._leaving || game._transition) return; // 正在淡入淡出：下一格再試
    this._leaving = true;
    game.menu.close();
    const door = game.interiors.door;
    game._startTransition(() => this._free(door, reason));
  }

  _free(door, reason = '') {
    const game = this.game;
    this._forget();
    game._leaveInterior();
    game._applyLook(); // 換回自己的衣服
    const spot = game._doorSpot(door);
    game._placePlayer(spot);
    game.player.velocity.set(0, 0, 0);
    const car = this.police._parkAtStation(this._car, spot);
    this._car = null;
    const text = `${reason ? `${reason}，` : ''}你出獄了${car ? `。你的${car}停在門口` : ''}`;
    game.hud.showToast(text, 4600);
    this.police.messages.send('信義分局', `${text}。下次別再犯了。`);
    game.audio?.chime('success');
  }

  /** 昏倒送醫等情況：不再關著（人由別的程式移走） */
  cancel() {
    if (!this.active) return;
    this._forget();
    this.game._applyLook();
  }

  _forget() {
    this.police.data.jail = null;
    this._leaving = false;
    this._el.hidden = true;
    this.game.save.markDirty();
  }
}
