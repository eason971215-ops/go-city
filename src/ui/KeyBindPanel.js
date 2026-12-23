import './keybind.css';
import { ACTION_GROUPS, actionLabel, keyName, whyNotBindable } from '../core/KeyBindings.js';
import { KeyLabels } from './KeyLabels.js';

/**
 * [自定義按鍵] 暫停畫面（Esc）的「自定義按鍵」按鈕和視窗：點一個動作、按下新的鍵就改好。
 * 選到別的動作正在用的鍵，兩個動作互換。改過的按鍵存在存檔的 settings.keys。
 * 只有電腦才顯示（手機、平板用畫面上的按鈕）。
 */
export class KeyBindPanel {
  constructor(game) {
    this.game = game;
    this.bindings = game.input.bindings;
    this.labels = new KeyLabels(this.bindings);
    this._waiting = null; // 正在等玩家按新的鍵的動作
    this._buildButton();
    this._buildPanel();
    this.bindings.onChange = () => this.labels.refresh();
    this.bindings.load(game.save?.data?.settings?.keys);
  }

  get isOpen() {
    return !this.root.hidden;
  }

  _store() {
    const save = this.game.save;
    if (!save?.data) return;
    save.data.settings = { ...save.data.settings, keys: this.bindings.toJSON() };
    save.markDirty();
  }

  _buildButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'settings-open keybind-open';
    button.innerHTML = '<span aria-hidden="true">⌨</span> 自定義按鍵';
    button.addEventListener('click', (event) => {
      event.stopPropagation(); // 點這個按鈕不是要繼續遊戲
      this.open();
    });
    (this.game.settings?.button ?? document.getElementById('start-button')).after(button);
    this.button = button;
  }

  _buildPanel() {
    const root = document.createElement('div');
    root.className = 'settings keybind';
    root.hidden = true;
    const row = (a) => `
      <div class="keybind-row">
        <span id="keybind-${a.code}">${a.label}</span>
        <button type="button" class="keybind-key" data-action="${a.code}" aria-describedby="keybind-${a.code}"></button>
      </div>`;
    root.innerHTML = `
      <div class="settings-card keybind-card" role="dialog" aria-modal="true" aria-labelledby="keybind-title">
        <button class="settings-close" type="button" aria-label="關閉">✕</button>
        <h2 id="keybind-title" class="settings-title">自定義按鍵</h2>
        <p class="settings-subtitle">點右邊的按鍵，再按下你想用的鍵。改了馬上生效，會自動儲存。</p>
        <p class="keybind-message" role="status" aria-live="polite"></p>
        ${ACTION_GROUPS.map((g) => `<h3 class="settings-section">${g.title}</h3><div class="keybind-grid">${g.actions.map(row).join('')}</div>`).join('')}
        <p class="settings-note">固定不能改：方向鍵（走路、開車）、滑鼠（視角、攻擊）、數字鍵 1～9（選單、駕駛模式）、Esc（暫停）。</p>
        <div class="settings-actions"><button class="keybind-reset" type="button">全部恢復原本的按鍵</button></div>
      </div>`;
    (document.getElementById('app') ?? document.body).append(root);
    this.root = root;
    this.message = root.querySelector('.keybind-message');

    root.addEventListener('click', (event) => {
      const key = event.target.closest('.keybind-key');
      if (key) this._wait(this._waiting === key.dataset.action ? null : key.dataset.action);
      else if (event.target.closest('.keybind-reset')) this._reset();
      else if (event.target === root || event.target.closest('.settings-close')) this.close();
      else if (this._waiting) this._wait(null);
    });
    this._onKeyDown = this._onKeyDown.bind(this);
    this._onKeyUp = this._onKeyUp.bind(this);
  }

  _wait(action) {
    this._waiting = action;
    this._say(action ? `「${actionLabel(action)}」：請按下新的按鍵（Esc 取消）` : '');
    this._render();
  }

  _say(text, kind = '') {
    this.message.textContent = text;
    this.message.dataset.kind = kind;
  }

  _reset() {
    this._waiting = null;
    this.bindings.reset();
    this._store();
    this._say('已經全部恢復原本的按鍵', 'ok');
    this._render();
  }

  _onKeyDown(event) {
    event.stopPropagation(); // 視窗開著：按鍵不傳給遊戲
    const code = event.physicalCode ?? event.code; // 玩家實際按的鍵（Input 可能已經換過 code）
    const action = this._waiting;
    if (!action) {
      if (code === 'Escape') {
        event.preventDefault();
        this.close();
      }
      return;
    }
    event.preventDefault();
    if (event.repeat) return;
    this._swallow = code; // 放開這個鍵時不要又觸發按鈕（空白鍵）
    if (code === 'Escape') return this._wait(null);
    const why = whyNotBindable(code);
    if (why) return this._say(why, 'error'); // 繼續等別的鍵
    const old = this.bindings.keyFor(action);
    const other = this.bindings.bind(action, code);
    this._store();
    this._waiting = null;
    const now = `「${actionLabel(action)}」是 ${keyName(this.bindings.keyFor(action))}`;
    this._say(other ? `${now}；這個鍵原本是「${actionLabel(other)}」，已經互換成 ${keyName(old)}` : now, 'ok');
    this._render();
  }

  _onKeyUp(event) {
    if ((event.physicalCode ?? event.code) !== this._swallow) return;
    this._swallow = null;
    event.preventDefault();
  }

  _render() {
    for (const el of this.root.querySelectorAll('.keybind-key')) {
      const { action } = el.dataset;
      const waiting = action === this._waiting;
      const key = this.bindings.keyFor(action);
      el.textContent = waiting ? '請按鍵…' : keyName(key);
      el.classList.toggle('is-waiting', waiting);
      el.classList.toggle('is-changed', key !== action);
    }
  }

  open() {
    if (this.isOpen) return;
    this._wait(null);
    this.root.hidden = false;
    this.root.scrollTop = 0;
    this.root.querySelector('.settings-close').focus({ preventScroll: true });
    window.addEventListener('keydown', this._onKeyDown, true);
    window.addEventListener('keyup', this._onKeyUp, true);
  }

  close() {
    if (!this.isOpen) return;
    this._waiting = null;
    this.root.hidden = true;
    window.removeEventListener('keydown', this._onKeyDown, true);
    window.removeEventListener('keyup', this._onKeyUp, true);
    this.button.focus({ preventScroll: true });
  }
}
