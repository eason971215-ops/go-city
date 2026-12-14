import { RedeemCodes } from '../game/RedeemCodes.js';
import './redeem.css';

/**
 * [兌換碼] 開始／暫停畫面多一個「兌換碼」按鈕，點了打開輸入兌換碼的小視窗。
 * 兌換碼和獎勵寫在 src/game/RedeemCodes.js。
 *
 * - 小視窗開著時，打字不會觸發遊戲按鍵（例如打 M 不會打開地圖）。
 * - Esc、右上角 ✕、點小視窗外面：關掉小視窗，回到暫停畫面。
 * - 別的程式（例如之後的設定選單）可以呼叫 game.redeem.open() 打開。
 */
export class RedeemPanel {
  constructor(game) {
    this.game = game;
    this.codes = new RedeemCodes({ life: game.life, save: game.save });

    // 暫停畫面上的按鈕：放在「點擊開始探索／繼續探索」下面
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'redeem-open';
    button.textContent = '兌換碼';
    button.addEventListener('click', (event) => {
      event.stopPropagation(); // 點這個按鈕不是要繼續遊戲
      this.open();
    });
    const start = document.getElementById('start-button');
    if (start) start.after(button);
    else document.querySelector('#overlay .overlay-card')?.append(button);
    this.button = button;

    // 輸入兌換碼的小視窗
    const root = document.createElement('div');
    root.className = 'redeem';
    root.hidden = true;
    root.innerHTML = `
      <form class="redeem-card" role="dialog" aria-modal="true" aria-labelledby="redeem-title" autocomplete="off" novalidate>
        <button class="redeem-close" type="button" aria-label="關閉">✕</button>
        <h2 id="redeem-title" class="redeem-title">兌換碼</h2>
        <p class="redeem-subtitle">輸入兌換碼領獎勵。不分大小寫，每個兌換碼只能用一次。</p>
        <div class="redeem-row">
          <input class="redeem-input" type="text" name="code" maxlength="32" placeholder="在這裡輸入兌換碼"
            autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="done" aria-label="兌換碼" />
          <button class="redeem-submit" type="submit">兌換</button>
        </div>
        <p class="redeem-message" role="status" aria-live="polite"></p>
        <p class="redeem-count"></p>
      </form>`;
    (document.getElementById('app') ?? document.body).append(root);
    this.root = root;
    this.form = root.querySelector('.redeem-card');
    this.input = root.querySelector('.redeem-input');
    this.message = root.querySelector('.redeem-message');
    this.count = root.querySelector('.redeem-count');

    this.form.addEventListener('submit', (event) => {
      event.preventDefault(); // 不要重新整理網頁
      this._submit();
    });
    root.querySelector('.redeem-close').addEventListener('click', () => this.close());
    root.addEventListener('click', (event) => {
      if (event.target === root) this.close(); // 點小視窗外面
    });
    // 在小視窗裡打字：按鍵不要傳到遊戲（遊戲的按鍵是在 window 上聽的）
    root.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    });
    // 焦點不在小視窗裡的時候，Esc 也能關掉
    this._onWindowKey = (event) => {
      if (event.key !== 'Escape' || root.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      this.close();
    };
  }

  get isOpen() {
    return !this.root.hidden;
  }

  open() {
    if (this.isOpen) return;
    const { game } = this;
    if (game.playing) {
      // 遊戲進行中被打開（例如從設定選單）：先暫停、放開滑鼠
      if (game.input?.isLocked) game.input.releaseLock();
      else game._setPlaying(false);
    }
    this.root.hidden = false;
    this.input.value = '';
    this._show('', 'info');
    this._updateCount();
    this.input.focus({ preventScroll: true }); // 手機會跳出鍵盤
    window.addEventListener('keydown', this._onWindowKey, true);
  }

  close() {
    if (!this.isOpen) return;
    this.root.hidden = true;
    this.input.blur();
    window.removeEventListener('keydown', this._onWindowKey, true);
  }

  _submit() {
    const result = this.codes.redeem(this.input.value);
    this._show(result.message, result.kind);
    if (result.ok) {
      this.input.value = '';
      this._updateCount();
      this.game.audio?.chime('success');
    } else {
      this.game.audio?.chime('toggle');
      if (result.kind === 'error') this.input.select(); // 打錯了：選起來，直接重打
    }
  }

  _show(text, kind) {
    this.message.textContent = text;
    this.message.classList.toggle('is-success', kind === 'success');
    this.message.classList.toggle('is-error', kind === 'error');
    this.message.classList.toggle('is-keep', kind === 'keep');
  }

  _updateCount() {
    const used = this.codes.used.length;
    this.count.textContent = used > 0 ? `這個存檔已經兌換過 ${used} 個兌換碼` : '';
  }
}
