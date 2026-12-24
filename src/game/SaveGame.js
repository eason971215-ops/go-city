import { SAVE_KEY as KEY, LEGACY_MONEY } from './saveKeys.js';

/**
 * 存檔：錢、銀行存款、生命值、罰單、家、買的車和衣服、設定…存在瀏覽器的 localStorage。
 * 關掉網頁再打開，進度都還在。改了資料呼叫 markDirty()，幾秒內會自動寫入。
 * 測試用：網址加上 ?save=memory，存檔只放在記憶體裡，不會讀寫瀏覽器裡真的存檔（重新整理後是新的存檔）。
 * ?save=test-名字：存在瀏覽器裡，但是和真的存檔分開（測試重新整理、雲端帳號用）。
 */

function defaults() {
  return {
    version: 1,
    cash: 800, // 身上的現金（一開始給一點零用錢）
    bank: 0, // 銀行存款（昏倒時不會被扣）
    health: 100,
    fines: 0, // 還沒繳的罰單
    home: null, // 家：門的 id（world.doors），第一次玩時在出生點附近隨機給一間
    homeRule: 0, // 家是用第幾版規則分配的（Home.js 的 HOME_RULE；舊規則分到的平房會搬到公寓一次）
    homes: null, // [我的房子] 名下全部的房子 [{ id, paid }]（paid 0 = 一開始住的）；null = 還沒整理過的舊存檔
    worn: [], // [我的東西] 戴在身上的東西（Belongings.js 的名稱）
    phoneCase: null, // [我的東西] 手機殼的顏色
    homePaid: 0, // 家是花多少錢買的（0 = 一開始分配的租屋；搬家時買的房子可以用八成賣掉）
    outfit: null, // 身上穿的衣服（Outfits.js 的 id；null = 原本的衣服）
    wardrobe: [], // 買過的衣服和配件（Outfits.js 的 id）
    gear: null, // 身上的配件：鞋子＋包包（Outfits.js 的 GEAR id；null = 衣服原本的鞋子、背包）
    hair: null, // 髮型與髮色 { style, color }（Outfits.js 的 HAIR_STYLES、HAIR_COLORS；null = 原本的黑色短髮）
    appearance: null, // [外型] 膚色和臉型 { skin, face }（Outfits.js 的 SKIN_TONES、FACE_SHAPES；null = 原本的樣子）
    fitness: 0, // 體能 0～10（健身房練出來的：自己慢慢回血的上限變高）
    gymPasses: 0, // 健身房的次數卡還剩幾次
    vehicles: [], // 買的車：{ id, type, color, paint, name, price }（Garage.js）
    items: {}, // 買的東西：{ 名稱: 數量 }
    stats: { earned: 0, spent: 0, jobs: 0, meals: 0 },
    settings: { realTime: true, realWeather: true },
  };
}

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

export function safeStorage() {
  const mode = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('save') : null;
  if (mode === 'memory') return memoryStorage();
  try {
    const s = window.localStorage;
    s.setItem('gocity.test', '1');
    s.removeItem('gocity.test');
    if (/^test-\w+$/.test(mode ?? '')) {
      const at = (k) => `${mode}:${k}`;
      return { getItem: (k) => s.getItem(at(k)), setItem: (k, v) => s.setItem(at(k), v), removeItem: (k) => s.removeItem(at(k)) };
    }
    return s;
  } catch {
    return memoryStorage(); // 無痕模式等不能存檔的情況：這次遊戲還是能玩，只是不會留下來
  }
}

export class SaveGame {
  constructor(storage = safeStorage()) {
    this.storage = storage;
    this.data = this._load();
    this._dirty = false;
    this._timer = 0;
    this.locked = false;
    this.onFlush = null; // [雲端帳號] 寫進瀏覽器之後呼叫
  }

  /** [雲端帳號] 換帳號、登出：之後這一頁不能再寫存檔（馬上要重新整理，不能蓋掉新的進度） */
  lock() {
    this.locked = true;
    this.storage = memoryStorage(); // 超跑的里程數也不再寫
  }

  _load() {
    const base = defaults();
    let saved = null;
    try {
      saved = JSON.parse(this.storage.getItem(KEY) ?? 'null');
    } catch {
      saved = null;
    }
    if (!saved || typeof saved !== 'object') {
      // 第一次玩：沿用舊版存的錢
      const legacy = Number(this.storage.getItem(LEGACY_MONEY));
      if (Number.isFinite(legacy) && legacy > 0) base.cash += Math.round(legacy);
      return base;
    }
    const data = { ...base, ...saved };
    data.stats = { ...base.stats, ...(saved.stats ?? {}) };
    data.settings = { ...base.settings, ...(saved.settings ?? {}) };
    data.items = { ...(saved.items ?? {}) };
    data.vehicles = Array.isArray(saved.vehicles) ? saved.vehicles : [];
    data.wardrobe = Array.isArray(saved.wardrobe) ? saved.wardrobe : [];
    data.worn = Array.isArray(saved.worn) ? saved.worn : [];
    data.homes = Array.isArray(saved.homes) ? saved.homes : null;
    data.parcels = Array.isArray(saved.parcels) ? saved.parcels.filter((p) => p && Array.isArray(p.items)) : []; // [網購]
    if (data.hair !== null && typeof data.hair !== 'object') data.hair = null;
    for (const key of ['cash', 'bank', 'health', 'fines', 'fitness', 'gymPasses', 'homePaid']) if (!Number.isFinite(data[key])) data[key] = base[key];
    return data;
  }

  markDirty() {
    this._dirty = true;
  }

  /** 現在存在瀏覽器裡的資料（同時開著的別的分頁可能剛寫過）；讀不到回傳 null */
  stored() {
    try {
      const saved = JSON.parse(this.storage.getItem(KEY) ?? 'null');
      return saved && typeof saved === 'object' ? saved : null;
    } catch {
      return null;
    }
  }

  /** 每格畫面呼叫：有變動時最多 4 秒寫入一次 */
  update(dt) {
    this._timer += dt;
    if (this._dirty && this._timer > 4) this.flush();
  }

  flush() {
    this._timer = 0;
    this._dirty = false;
    if (this.locked) return;
    try {
      const text = JSON.stringify(this.data);
      this.storage.setItem(KEY, text);
      this.onFlush?.(text);
    } catch {
      // 存不下（空間滿了）：不影響遊戲
    }
  }
}
