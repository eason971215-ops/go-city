import { CLOUD_URL } from './cloudConfig.js';
import { SVJ_STORAGE_KEY, P1_STORAGE_KEY, SAVE_KEY, LEGACY_MONEY } from './saveKeys.js';

/**
 * [雲端帳號] 用代碼登入帳號：進度存在雲端，換手機、換電腦輸入同一組代碼就能接著玩。
 *
 * - 代碼 12 個字（約 60 位元的亂數，猜不到），就是帳號的鑰匙；雲端只看得到代碼的 SHA-256，看不到代碼。
 * - 整份存檔都存（錢、房子、武器、車、衣服、道具、罰單、坐牢…，加上兩台超跑的里程數）；畫質、按鍵這類設定跟著裝置。
 * - 每次寫入版本加 1，資料庫的規則只收「剛好多 1」的版本：兩台裝置同時玩時，後登入的那台為準，
 *   先前那台會發現版本不對，停下來問玩家（onTaken），不會互相蓋掉。
 * - 連不上雲端時照常玩，進度先留在瀏覽器裡，連上再補傳。
 * - 登入、登出都是「換掉瀏覽器裡的存檔 → 重新整理」：遊戲從頭用新的存檔打開，最不容易漏掉東西。
 */
const META_KEY = 'gocity.account.v1'; // { code, rev, dirty, dev }
const GUEST_KEY = 'gocity.account.guest'; // 登入前這台裝置自己的進度（登出時還原）
const BACKUP_KEY = 'gocity.account.backup'; // 選了另一份進度時，沒被選的那份
const DEVICE_KEY = 'gocity.account.device';
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 沒有容易看錯的 I、O、0、1
const CODE_LENGTH = 12;
const SYNC_EVERY = 20000; // 有變動時最多多久傳一次（毫秒）
const TIMEOUT = 8000;
const EXTRA = [SVJ_STORAGE_KEY, P1_STORAGE_KEY];

export function normalizeAccountCode(text) {
  return String(text ?? '').normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatAccountCode(code) {
  return code.match(/.{1,4}/g)?.join('-') ?? '';
}

function randomCode(length) {
  // 256 是 32 的倍數：每個字出現的機會一樣
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (v) => CHARS[v % CHARS.length]).join('');
}

async function idFor(code) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`gocity-account:${code}`));
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
}

/** 本機測試可以用網址指定假的雲端（tools/cloud/fake-cloud.mjs）；正式網站不理會 */
function cloudUrl() {
  const local = /^(localhost|127\.0\.0\.1)$/;
  if (local.test(location.hostname)) {
    try {
      const url = new URL(new URLSearchParams(location.search).get('cloud'));
      if (local.test(url.hostname)) return url.origin;
    } catch {
      // 沒有指定
    }
  }
  return CLOUD_URL.replace(/\/+$/, '');
}

export class CloudAccount {
  constructor(storage) {
    this.storage = storage;
    this.url = cloudUrl();
    this.available = Boolean(this.url && globalThis.crypto?.subtle && globalThis.fetch);
    this.meta = this.available ? this._read(META_KEY) : null;
    if (this.meta && !(typeof this.meta.code === 'string' && this.meta.code.length === CODE_LENGTH)) this.meta = null;
    this.state = 'idle'; // idle｜saving｜saved｜offline｜taken
    this.syncedAt = 0;
    this.onChange = null; // 帳號視窗重畫
    this.onTaken = null; // 帳號在別的裝置登入了
    this._seq = 0; // 本機存檔變動幾次了
    this._text = null; // 上次寫進瀏覽器的內容
    this._next = 0;
    this._busy = null;
    this._fails = 0;
  }

  get loggedIn() {
    return this.meta !== null;
  }

  get code() {
    return this.meta ? formatAccountCode(this.meta.code) : '';
  }

  /** 這台裝置的代號：分得出是「別的裝置」還是自己剛剛傳的 */
  get device() {
    let id = this.storage.getItem(DEVICE_KEY);
    if (!id) {
      id = randomCode(16);
      this._write(DEVICE_KEY, id, true);
    }
    return id;
  }

  // ---------- 打開遊戲時 ----------

  /**
   * 建立遊戲之前呼叫：雲端比較新就換成雲端的進度。
   * choose({ cloud, local })：兩邊都有對方沒有的進度，問玩家用哪一份（回傳 'cloud' 或 'local'）
   */
  async prepare(choose) {
    if (!this.meta) return;
    let remote;
    try {
      remote = await this._get(this.meta.code);
    } catch {
      this._setState('offline');
      return;
    }
    if (!remote) {
      this.meta.rev = 0; // 雲端沒有這個帳號了：用這台的進度重新建立
    } else if (remote.rev !== this.meta.rev) {
      let useCloud = remote.dev !== this.device; // 自己這台關網頁時最後傳的：瀏覽器裡的就是最新的
      if (useCloud && this.meta.dirty) useCloud = (await choose({ cloud: summary(remote.save), local: summary(this._bundle()) })) === 'cloud';
      if (useCloud) {
        if (this.meta.dirty) this._write(BACKUP_KEY, this._bundle(), true);
        this._apply(remote.save);
      } else if (this.meta.dirty && remote.dev !== this.device) this._write(BACKUP_KEY, remote.save, true);
      this.meta.rev = remote.rev;
    }
    this.meta.dirty = true; // 一開始就傳一次：告訴別的裝置現在換這台玩
    this._saveMeta();
    this._seq++;
    await this.sync(); // 馬上占住帳號：載入要十幾秒，這段時間別的裝置再存就會被搶回去
  }

  // ---------- 建立、登入、登出 ----------

  /** 把現在的進度變成帳號。save：SaveGame。回傳代碼 */
  async create(save) {
    if (!this.available || this.meta) throw new Error('已經登入了');
    save.flush();
    const code = randomCode(CODE_LENGTH);
    const result = await this._put(code, 1, this._bundle()).catch(() => 'offline');
    if (result === 'offline') throw new Error('連不上雲端，檢查網路後再試一次');
    if (result !== 'ok') throw new Error('建立帳號失敗，請再試一次');
    this.meta = { code, rev: 1, dirty: false };
    this._saveMeta();
    this.storage.removeItem(GUEST_KEY); // 這台的進度已經變成帳號的了
    this.syncedAt = Date.now();
    this._setState('saved');
    return this.code;
  }

  /** 檢查代碼。回傳 { code, about 進度的簡介 }；沒有這個帳號就丟出錯誤 */
  async lookup(input) {
    const code = normalizeAccountCode(input);
    if (code.length !== CODE_LENGTH) throw new Error(`帳號代碼是 ${CODE_LENGTH} 個英文字母或數字`);
    if (this.meta?.code === code) throw new Error('現在就是登入這個帳號');
    let remote;
    try {
      remote = await this._get(code);
    } catch {
      throw new Error('連不上雲端，檢查網路後再試一次');
    }
    if (!remote) throw new Error('沒有這個帳號，請檢查代碼有沒有打錯');
    const about = summary(remote.save);
    if (!about) throw new Error('這個帳號的進度讀不出來');
    return { code, remote, about };
  }

  /** 登入 lookup 找到的帳號：換掉瀏覽器裡的存檔。之後要重新整理網頁 */
  async login(found, save) {
    await this._leaveCurrent(save);
    save.lock();
    if (!this.meta) this._write(GUEST_KEY, this._bundle(), true);
    // 按下登入到現在可能過了一下：拿最新的
    const remote = (await this._get(found.code).catch(() => null)) ?? found.remote;
    this._apply(remote.save);
    this.meta = { code: found.code, rev: remote.rev, dirty: false };
    this._saveMeta();
  }

  /** 登出：先傳完，再換回登入前這台裝置自己的進度（沒有就是新的開始）。之後要重新整理網頁 */
  async logout(save) {
    await this._leaveCurrent(save);
    save.lock();
    const guest = this.storage.getItem(GUEST_KEY);
    if (guest) this._apply(guest, false);
    else for (const key of [SAVE_KEY, LEGACY_MONEY, ...EXTRA]) this.storage.removeItem(key);
    this.storage.removeItem(GUEST_KEY);
    this.storage.removeItem(META_KEY);
    this.meta = null;
  }

  /** 換帳號、登出之前：把現在帳號的進度傳完；傳不上去就不能換（不然會不見） */
  async _leaveCurrent(save) {
    if (!this.meta || this.state === 'taken') return;
    save.flush();
    while (this._busy) await this._busy;
    if (this.meta.dirty) await this.sync();
    if (this.meta.dirty) throw new Error('現在的進度還沒存到雲端（連不上網路），等一下再試');
  }

  // ---------- 遊戲進行中 ----------

  /** SaveGame 每次寫進瀏覽器後呼叫 */
  noteSaved(text) {
    if (!this.meta || this.state === 'taken' || text === this._text) return;
    this._text = text;
    this._seq++;
    if (!this.meta.dirty) {
      this.meta.dirty = true;
      this._saveMeta();
    }
  }

  /** 每秒呼叫：到時間就傳 */
  tick() {
    if (!this.meta?.dirty || this._busy || this.state === 'taken' || Date.now() < this._next) return;
    this.sync();
  }

  /** 馬上傳到雲端。leaving：正在關網頁（keepalive 讓瀏覽器關掉後也傳完） */
  sync({ leaving = false } = {}) {
    if (!this.meta || this.state === 'taken') return Promise.resolve();
    if (this._busy) return this._busy;
    this._busy = this._sync(leaving).finally(() => {
      this._busy = null;
    });
    return this._busy;
  }

  async _sync(leaving) {
    const { meta } = this;
    const seq = this._seq;
    this._setState('saving');
    try {
      let result = await this._put(meta.code, meta.rev + 1, this._bundle(), leaving);
      if (result === 'conflict') {
        const remote = await this._get(meta.code);
        if (remote && remote.dev !== this.device) {
          // 剛剛才傳過：差幾秒而已，直接用雲端的。很久沒連上：留著，重新整理後問玩家要用哪一份
          if (Date.now() - this.syncedAt < 45000) {
            this._write(BACKUP_KEY, this._bundle(), true);
            meta.dirty = false;
            this._saveMeta();
          }
          this._setState('taken');
          this.onTaken?.();
          return;
        }
        // 上一次其實有傳到（只是沒收到回覆）、或同一個瀏覽器的另一個分頁傳的：接著它的版本再傳
        meta.rev = remote?.rev ?? 0;
        result = await this._put(meta.code, meta.rev + 1, this._bundle(), leaving);
        if (result === 'conflict') throw new Error('conflict');
      }
      if (this.meta !== meta) return;
      meta.rev += 1;
      meta.dirty = this._seq !== seq;
      this._saveMeta();
      this._fails = 0;
      this.syncedAt = Date.now();
      this._next = Date.now() + SYNC_EVERY;
      this._setState('saved');
    } catch {
      this._fails++;
      this._next = Date.now() + Math.min(120000, 5000 * 2 ** Math.min(5, this._fails));
      this._setState('offline');
    }
  }

  // ---------- 內部 ----------

  /** 瀏覽器裡現在的進度（整包文字） */
  _bundle() {
    const keep = {};
    for (const key of [SAVE_KEY, ...EXTRA]) {
      const text = this.storage.getItem(key);
      if (text !== null) keep[key] = text;
    }
    return JSON.stringify(keep);
  }

  /** 把一包進度寫進瀏覽器。keepSettings：設定（畫質、音量、按鍵…）留這台裝置的 */
  _apply(text, keepSettings = true) {
    const pack = JSON.parse(text);
    const save = JSON.parse(pack[SAVE_KEY]);
    if (!save || typeof save !== 'object' || !Number.isFinite(save.cash)) throw new Error('雲端的進度讀不出來');
    if (keepSettings) {
      const mine = this._read(SAVE_KEY)?.settings;
      if (mine && typeof mine === 'object') save.settings = { ...save.settings, ...mine };
    }
    this._write(SAVE_KEY, JSON.stringify(save), true);
    this.storage.removeItem(LEGACY_MONEY); // 舊版的錢不要再加進來
    for (const key of EXTRA) {
      if (typeof pack[key] === 'string') this._write(key, pack[key], true);
      else this.storage.removeItem(key);
    }
  }

  _read(key) {
    try {
      const value = JSON.parse(this.storage.getItem(key) ?? 'null');
      return value && typeof value === 'object' ? value : null;
    } catch {
      return null;
    }
  }

  _write(key, value, raw = false) {
    this.storage.setItem(key, raw ? value : JSON.stringify(value));
  }

  _saveMeta() {
    try {
      this._write(META_KEY, this.meta);
    } catch {
      // 空間滿了：下次打開會再和雲端對一次
    }
  }

  _setState(state) {
    this.state = state;
    this.onChange?.();
  }

  async _fetch(code, options = {}) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), TIMEOUT);
    try {
      const id = await idFor(code);
      const { silent, ...rest } = options;
      return await fetch(`${this.url}/accounts/${id}.json${silent ? '?print=silent' : ''}`, { cache: 'no-store', referrerPolicy: 'no-referrer', ...rest, signal: abort.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  /** 雲端的 { save, rev, dev, at }；沒有這個帳號回傳 null；連不上丟出錯誤 */
  async _get(code) {
    const response = await this._fetch(code);
    if (!response.ok) throw new Error(`cloud ${response.status}`);
    const data = await response.json();
    if (data === null) return null;
    if (typeof data.save !== 'string' || !Number.isFinite(data.rev)) throw new Error('cloud data');
    return data;
  }

  /** 'ok'；'conflict'：版本不對，規則不收。其他問題丟出錯誤 */
  async _put(code, rev, save, leaving = false) {
    const body = JSON.stringify({ save, rev, dev: this.device, at: { '.sv': 'timestamp' } });
    const response = await this._fetch(code, { method: 'PUT', body, silent: true, keepalive: leaving && body.length < 20000 });
    if (response.ok) return 'ok';
    if (response.status === 401 || response.status === 403) return 'conflict';
    throw new Error(`cloud ${response.status}`);
  }
}

/** 一份進度的簡介（登入前給玩家確認）：{ money, homes, cars, weapons } */
export function summary(text) {
  try {
    const save = JSON.parse(JSON.parse(text)[SAVE_KEY]);
    const guns = save.weapons?.owned;
    return {
      money: Math.round((save.cash || 0) + (save.bank || 0)),
      homes: Array.isArray(save.homes) ? save.homes.length : save.home ? 1 : 0,
      cars: Array.isArray(save.vehicles) ? save.vehicles.length : 0,
      weapons: Array.isArray(guns) ? guns.length : Object.keys(guns ?? {}).length,
    };
  } catch {
    return null;
  }
}
