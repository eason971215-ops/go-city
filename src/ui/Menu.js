/**
 * 選單（商店、銀行、車行、工作…）：畫面中間的清單，用鍵盤操作：
 *   ↑↓ 或 W S 選擇、Enter 或 E 確定、數字鍵直接選、Esc／Q／Backspace 離開。
 * 也可以用滑鼠點（「按住左鍵拖曳」模式時看得到滑鼠）。
 *
 * open({ title, subtitle, items, footer, onClose })
 *   items：[{ label, detail, price, note, disabled, action }]
 *   action(menu) 回傳 'keep' 表示選單留著（例如買了一樣還要繼續買），其他值會關閉選單。
 */
export class Menu {
  constructor(root) {
    this.root = root;
    this.titleEl = root.querySelector('.menu-title');
    this.subtitleEl = root.querySelector('.menu-subtitle');
    this.listEl = root.querySelector('.menu-list');
    this.footerEl = root.querySelector('.menu-footer');
    // [手機觸控] 右上角的 ✕：手機沒有 Esc 鍵也能離開（滑鼠也可以點）
    root.querySelector('.menu-close')?.addEventListener('click', (event) => {
      event.stopPropagation();
      this.close();
    });
    this.items = [];
    this.index = 0;
    this._onClose = null;
    this._onKey = this._onKey.bind(this);
    this._openedAt = 0;
    // [手機觸控] 手指點「F 上車」打開選單，放開時瀏覽器補送的 click 會落在剛跳出來的選項上（自己選了後座）。
    // 打開以後要在選單上重新按下去才算；detail 0 是鍵盤或輔助工具送的 click，照常算。
    this._pressed = false;
    root.addEventListener('pointerdown', () => (this._pressed = true), true);
    root.addEventListener(
      'click',
      (event) => {
        if (this._pressed || event.detail === 0) return;
        event.stopPropagation();
        event.preventDefault();
      },
      true,
    );
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open({ title, subtitle = '', items = [], footer = '', onClose = null, confirmKey = null }) {
    this._confirmKey = confirmKey; // [座位] 額外的確定鍵（選座位選單：再按一次 F 就是駕駛座）
    this.titleEl.textContent = title;
    this.subtitleEl.textContent = subtitle;
    const touch = document.getElementById('app')?.classList.contains('is-touch'); // [手機觸控]
    // 手機、平板沒有鍵盤：不管店家寫了哪些按鍵說明，都換成「點一下」的說明
    this.footerEl.textContent = touch ? '點一下選項就會執行　右上角 ✕ 離開' : footer || '↑↓ 選擇　Enter／E 確定　Esc／Q 離開';
    this._onClose = onClose;
    this.root.hidden = false;
    this._openedAt = performance.now();
    this._pressed = false; // [手機觸控]
    this.setItems(items, 0);
    window.addEventListener('keydown', this._onKey, true);
  }

  /** 換一份清單（例如買了東西之後價格或餘額變了） */
  setItems(items, index = this.index) {
    this.items = items;
    this.index = Math.min(Math.max(0, index), Math.max(0, items.length - 1));
    this._render();
  }

  setSubtitle(text) {
    this.subtitleEl.textContent = text;
  }

  close() {
    if (!this.isOpen) return;
    this.root.hidden = true;
    window.removeEventListener('keydown', this._onKey, true);
    const done = this._onClose;
    this._onClose = null;
    done?.();
  }

  _render() {
    const list = this.listEl;
    list.textContent = '';
    this.items.forEach((item, i) => {
      const row = document.createElement('li');
      row.className = 'menu-item';
      if (i === this.index) row.classList.add('is-selected');
      if (item.disabled) row.classList.add('is-disabled');
      const key = document.createElement('span');
      key.className = 'menu-key';
      key.textContent = i < 9 ? String(i + 1) : '·';
      const text = document.createElement('span');
      text.className = 'menu-text';
      const label = document.createElement('span');
      label.className = 'menu-label';
      label.textContent = item.label;
      text.appendChild(label);
      if (item.detail) {
        const detail = document.createElement('span');
        detail.className = 'menu-detail';
        detail.textContent = item.detail;
        text.appendChild(detail);
      }
      row.append(key, text);
      if (item.price !== undefined || item.note) {
        const price = document.createElement('span');
        price.className = 'menu-price';
        price.textContent = item.note ?? (item.price > 0 ? `$${item.price.toLocaleString('en-US')}` : '免費');
        row.appendChild(price);
      }
      row.addEventListener('mouseenter', () => {
        this.index = i;
        this._highlight();
      });
      row.addEventListener('click', (event) => {
        event.stopPropagation();
        this.index = i;
        this._choose();
      });
      list.appendChild(row);
    });
    this._highlight();
  }

  _highlight() {
    const rows = this.listEl.children;
    for (let i = 0; i < rows.length; i++) rows[i].classList.toggle('is-selected', i === this.index);
    rows[this.index]?.scrollIntoView({ block: 'nearest' });
  }

  _choose() {
    const item = this.items[this.index];
    if (!item || item.disabled) return;
    const result = item.action?.(this);
    if (result !== 'keep') this.close();
  }

  _onKey(event) {
    if (!this.isOpen) return;
    const code = event.code;
    // 剛打開的一瞬間不要把「打開選單的那個 E」當成確定
    // 按住不放的重複按鍵：確定鍵不要連買好幾次；走路時按著的 W／S 也不要讓選項一直跳
    const held = event.repeat && (/^(KeyE|Enter|Space|KeyW|KeyS|Digit[1-9])$/.test(code) || code === this._confirmKey);
    if (held || (performance.now() - this._openedAt < 150 && (code === 'KeyE' || code === 'Enter' || code === this._confirmKey))) {
      event.stopPropagation();
      event.preventDefault();
      return;
    }
    let handled = true;
    if (code === 'ArrowUp' || code === 'KeyW') this.index = (this.index - 1 + this.items.length) % Math.max(1, this.items.length);
    else if (code === 'ArrowDown' || code === 'KeyS') this.index = (this.index + 1) % Math.max(1, this.items.length);
    else if (code === 'Enter' || code === 'KeyE' || code === 'Space' || (this._confirmKey && code === this._confirmKey)) this._choose();
    else if (code === 'Escape' || code === 'KeyQ' || code === 'Backspace') this.close();
    else if (/^Digit[1-9]$/.test(code)) {
      const i = Number(code.slice(5)) - 1;
      if (i < this.items.length) {
        this.index = i;
        this._choose();
      }
    } else handled = false;
    if (code === 'ArrowUp' || code === 'ArrowDown' || code === 'KeyW' || code === 'KeyS') this._highlight();
    if (handled) {
      event.stopPropagation();
      event.preventDefault();
    }
  }
}
