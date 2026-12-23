/**
 * [自定義按鍵] 玩家改過的按鍵對照。
 *
 * 遊戲的程式一律用「原本的按鍵」（例如 KeyM = 地圖）判斷動作；玩家把地圖改成 Tab 之後，
 * Input 在最前面就把 Tab 換成 KeyM，後面的程式（遊戲、選單、地圖、手機）都不用改。
 *
 * 每個動作一定有一個鍵、一個鍵只對應一個動作：選到別的動作正在用的鍵時，兩個動作互換。
 */

/** 可以改的動作；code 是原本的按鍵 */
export const ACTION_GROUPS = [
  {
    title: '移動、開車',
    actions: [
      { code: 'KeyW', label: '往前走／油門' },
      { code: 'KeyS', label: '往後走／煞車、倒車' },
      { code: 'KeyA', label: '往左走／左轉' },
      { code: 'KeyD', label: '往右走／右轉' },
      { code: 'ShiftLeft', label: '奔跑' },
      { code: 'Space', label: '跳躍／手煞車／開降落傘' },
      { code: 'KeyH', label: '喇叭' },
      { code: 'KeyP', label: '自動駕駛' },
    ],
  },
  {
    title: '互動',
    actions: [
      { code: 'KeyF', label: '上車、下車／開飛機' },
      { code: 'KeyE', label: '進門、互動／超跑升檔' },
      { code: 'KeyU', label: '綁架、放人' },
      { code: 'Digit0', label: '傳送回家' },
    ],
  },
  {
    title: '武器',
    actions: [
      { code: 'KeyQ', label: '換武器／超跑降檔' },
      { code: 'KeyG', label: '攻擊／超跑自動、手動換檔' },
      { code: 'KeyC', label: '換彈匣／超跑警示燈' },
      { code: 'KeyX', label: '收起武器／超跑右方向燈' },
    ],
  },
  {
    title: '手機、地圖、選單',
    actions: [
      { code: 'KeyM', label: '全螢幕地圖' },
      { code: 'KeyK', label: '手機' },
      { code: 'KeyJ', label: '打工選單' },
      { code: 'KeyB', label: '我的東西／V8 超跑 DRS' },
    ],
  },
  {
    title: '畫面、時間、聲音',
    actions: [
      { code: 'KeyV', label: '切換視角' },
      { code: 'KeyT', label: '快轉時間（按住）' },
      { code: 'KeyR', label: '切換天氣' },
      { code: 'KeyY', label: '同步台北時間和天氣' },
      { code: 'KeyN', label: '聲音開關' },
    ],
  },
  {
    title: '超跑、手電筒',
    actions: [
      { code: 'KeyI', label: '超跑發動、熄火' },
      { code: 'KeyL', label: '手電筒／超跑遠光燈' },
      { code: 'KeyZ', label: '超跑左方向燈' },
      { code: 'KeyO', label: 'V8 超跑車門' },
    ],
  },
];

const ACTIONS = new Map(ACTION_GROUPS.flatMap((g) => g.actions).map((a) => [a.code, a]));

/** 字母以外還可以選的鍵（顯示的名字） */
const NAMES = {
  Space: 'Space',
  ShiftLeft: 'Shift',
  Tab: 'Tab',
  Digit0: '0',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};

/** 左右兩個 Shift 當成同一個鍵 */
const same = (code) => (code === 'ShiftRight' ? 'ShiftLeft' : code);

export function keyName(code) {
  return NAMES[code] ?? code.replace(/^Key/, '');
}

export function actionLabel(code) {
  return ACTIONS.get(code)?.label ?? '';
}

/** 不能選的鍵回傳原因，可以選回傳 null */
export function whyNotBindable(code) {
  if (/^Key[A-Z]$/.test(code) || same(code) in NAMES) return null;
  if (/^(Digit|Numpad)/.test(code)) return '數字鍵要用來選選單、切駕駛模式和飛機開關，請選別的鍵';
  if (/^Arrow/.test(code)) return '方向鍵本來就可以走路、開車，不能改給別的動作';
  if (/^(Control|Alt|Meta|OS)/.test(code)) return 'Ctrl、Alt、Windows 鍵會觸發瀏覽器快速鍵（Ctrl＋W 會關掉網頁），請選別的鍵';
  return '這個鍵不能用，請選英文字母、空白鍵、Shift、Tab 或標點符號';
}

export class KeyBindings {
  constructor() {
    this.onChange = null;
    this._keyOf = new Map(); // 動作（原本的按鍵）→ 現在的按鍵
    this._actionOf = new Map(); // 現在的按鍵 → 動作
    this.reset();
  }

  /** 有沒有改過 */
  get changed() {
    return this._changed;
  }

  /** 這個動作現在用哪個鍵 */
  keyFor(action) {
    return this._keyOf.get(action) ?? action;
  }

  /** 實際按下的鍵 → 遊戲認得的按鍵；原本的鍵被改走、沒有動作時是 'Unbound' */
  translate(physical) {
    if (!this._changed) return physical;
    const code = same(physical);
    const action = this._actionOf.get(code);
    if (action) return action === code ? physical : action;
    return ACTIONS.has(code) ? 'Unbound' : physical;
  }

  /** 把動作改成 key；key 已經有動作在用就互換，回傳被換掉的那個動作（沒有就是 null） */
  bind(action, key) {
    const code = same(key);
    if (!ACTIONS.has(action) || whyNotBindable(code)) return null;
    const old = this.keyFor(action);
    if (old === code) return null;
    const other = this._actionOf.get(code) ?? null;
    if (other) this._keyOf.set(other, old);
    this._keyOf.set(action, code);
    this._update();
    return other;
  }

  reset() {
    for (const code of ACTIONS.keys()) this._keyOf.set(code, code);
    this._update();
  }

  /** 存檔用：只記改過的 { 動作: 按鍵 } */
  toJSON() {
    return Object.fromEntries([...this._keyOf].filter(([action, key]) => action !== key));
  }

  /** 讀存檔；資料壞掉（不能用的鍵、兩個動作同一個鍵）就用原本的按鍵 */
  load(saved) {
    const next = new Map([...ACTIONS.keys()].map((code) => [code, code]));
    if (saved && typeof saved === 'object') {
      for (const [action, key] of Object.entries(saved)) {
        if (next.has(action) && typeof key === 'string' && !whyNotBindable(key)) next.set(action, same(key));
      }
    }
    if (new Set(next.values()).size !== next.size) return this.reset();
    this._keyOf = next;
    this._update();
  }

  _update() {
    this._actionOf = new Map([...this._keyOf].map(([action, key]) => [key, action]));
    this._changed = [...this._keyOf].some(([action, key]) => action !== key);
    this.onChange?.();
  }
}
