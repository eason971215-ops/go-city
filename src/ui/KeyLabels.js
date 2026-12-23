import { keyName } from '../core/KeyBindings.js';
import { isTouchUI } from './touchHint.js';

/**
 * [自定義按鍵] 玩家改了按鍵之後，畫面上寫的按鍵（「F 上車」「按 M 打開地圖」）也跟著換。
 *
 * 說明文字散在很多檔案裡，寫的都是原本的按鍵；這裡在文字顯示到畫面上時才換掉，其他程式不用管。
 * 沒有改過按鍵、或用觸控玩的時候完全不做事。
 */

// 這些地方的英文字母不是按鍵：座標、檔位、改按鍵的視窗、聊天
const SKIP = '.hud-stats, .hud-speed, .hud-money, .minimap, .keybind, .net-body, .gophone-status, input, textarea, script, style';
const ONE = '空白鍵|Space|Shift|[A-Z]';
const LIST = `(?:${ONE})(?:\\s?[／/、]\\s?(?:${ONE}))*`;
// 「按 F」「按住 T」「快捷鍵 N」，或一段開頭的「W／S 油門」「V 換視角」
const PATTERN = new RegExp(
  `(按住?\\s?|鍵 )(${LIST}|0)(?![A-Za-z0-9])|(^|[\\s｜|（(，。：；、！／/])(${LIST})(?=\\s[\\u4e00-\\u9fff])`,
  'g',
);
const CODES = { 空白鍵: 'Space', Space: 'Space', Shift: 'ShiftLeft', 0: 'Digit0' };
const codeOf = (token) => CODES[token] ?? (/^[A-Z]$/.test(token) ? `Key${token}` : null);

export class KeyLabels {
  constructor(bindings, root = document.getElementById('app')) {
    this.bindings = bindings;
    this.root = root;
    this._seen = new Map(); // 文字節點 → { shown, original }
    this._observer = new MutationObserver((list) => this._onMutations(list));
    this._watching = false;
    this._touch = isTouchUI();
    new MutationObserver(() => {
      if (this._touch !== isTouchUI()) this.refresh(); // 換成觸控（或換回來）
    }).observe(root, { attributes: true, attributeFilter: ['class'] });
  }

  /** 把一段文字裡的按鍵換成玩家現在的按鍵 */
  text(text) {
    const swap = (token) => {
      const code = codeOf(token);
      if (!code) return token;
      const key = this.bindings.keyFor(code);
      return key === code ? token : keyName(key);
    };
    const swapAll = (list) => list.replace(new RegExp(ONE + '|0', 'g'), swap);
    return text.replace(PATTERN, (all, press, a, lead, b) => (press !== undefined ? press + swapAll(a) : lead + swapAll(b)));
  }

  /** 按鍵改了：整個畫面重新換一次 */
  refresh() {
    this._touch = isTouchUI();
    this._observer.disconnect();
    for (const [node, { shown, original }] of this._seen) if (node.data === shown) node.data = original;
    this._seen.clear();
    if (!this.bindings.changed || this._touch) return;
    this._scan(this.root);
    this._observe();
  }

  _observe() {
    this._observer.observe(this.root, { childList: true, subtree: true, characterData: true });
  }

  _onMutations(list) {
    for (const m of list) {
      if (m.type === 'characterData') this._node(m.target);
      else {
        for (const node of m.addedNodes) this._scan(node);
        for (const node of m.removedNodes) this._forget(node);
      }
    }
    this._observer.takeRecords(); // 自己剛剛改的不用再處理
  }

  _forget(node) {
    if (node.isConnected || this._seen.size === 0) return;
    if (node.nodeType === Node.TEXT_NODE) this._seen.delete(node);
    else for (const text of this._seen.keys()) if (node.contains(text)) this._seen.delete(text);
  }

  _scan(node) {
    if (node.nodeType === Node.TEXT_NODE) return this._node(node);
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) this._node(walker.currentNode);
  }

  _node(node) {
    const parent = node.parentElement;
    const { data } = node;
    if (!parent || !data.trim() || this._seen.get(node)?.shown === data || parent.closest(SKIP)) return;
    let shown;
    if (parent.tagName === 'KBD') {
      const code = codeOf(data.trim());
      shown = code && this.bindings.keyFor(code) !== code ? keyName(this.bindings.keyFor(code)) : data;
    } else shown = this.text(data);
    if (shown === data) {
      this._seen.delete(node);
      return;
    }
    this._seen.set(node, { shown, original: data });
    node.data = shown;
  }
}
