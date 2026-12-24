import { formatMoney } from '../game/Shops.js';
import './redeem.css';
import './account.css';

/**
 * [雲端帳號] 暫停畫面的「帳號」按鈕和視窗：建立帳號拿到代碼、用代碼登入、看存檔狀態、登出。
 * 規則和存檔在 src/game/CloudAccount.js。登入、登出後會重新整理網頁。
 */
const about = (s) => (s ? `現金加存款 ${formatMoney(s.money)}・房子 ${s.homes} 間・買的車 ${s.cars} 台・武器 ${s.weapons} 種` : '');

export class AccountPanel {
  constructor(game) {
    this.game = game;
    this.account = game.account;
    if (!this.account?.available) return; // 雲端還沒設定：不顯示按鈕
    this.found = null;
    this.busy = false;
    this.showCode = false;
    this.leaving = false;
    this._buildButton();
    this._buildPanel();
    this.account.onChange = () => this._refresh();
    this.account.onTaken = () => this._taken();
    setInterval(() => {
      if (!document.hidden) this.account.tick();
    }, 1000);
    // 切到別的分頁、關掉網頁：馬上傳（Game 先把存檔寫進瀏覽器，這裡再接著傳）
    const leave = () => {
      game.save.flush();
      if (this.account.meta?.dirty) this.account.sync({ leaving: true });
    };
    document.addEventListener('visibilitychange', () => document.hidden && leave());
    window.addEventListener('pagehide', leave);
    this._refresh();
    if (this.account.state === 'taken') this._taken(); // 載入時就被別的裝置搶走
  }

  get isOpen() {
    return Boolean(this.root && !this.root.hidden);
  }

  _buildButton() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'settings-open account-open';
    button.addEventListener('click', (event) => {
      event.stopPropagation(); // 點這個按鈕不是要繼續遊戲
      this.open();
    });
    document.getElementById('start-button').after(button);
    this.button = button;
  }

  _buildPanel() {
    const root = document.createElement('div');
    root.className = 'redeem account';
    root.hidden = true;
    root.innerHTML = `
      <div class="redeem-card" role="dialog" aria-modal="true" aria-labelledby="account-title">
        <button class="redeem-close" type="button" aria-label="關閉">✕</button>
        <h2 id="account-title" class="redeem-title">帳號</h2>
        <div data-view="out">
          <p class="redeem-subtitle">有了帳號，換手機、換電腦輸入代碼就能接著玩：錢、房子、武器、車子、衣服和道具都在。</p>
          <h3 class="account-head">第一次用</h3>
          <button class="redeem-submit account-wide" type="button" data-act="create">用現在的進度建立帳號</button>
          <h3 class="account-head">已經有帳號</h3>
          <form class="redeem-row" autocomplete="off" novalidate>
            <input class="redeem-input" type="text" maxlength="20" placeholder="輸入 12 碼帳號代碼" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go" aria-label="帳號代碼" />
            <button class="redeem-submit" type="submit">登入</button>
          </form>
          <div class="account-found" hidden>
            <b>找到帳號了</b>
            <p class="account-about"></p>
            <p class="account-note">登入後會換成這個帳號的進度。這台裝置現在的進度會先收起來，登出時還給你。</p>
            <button class="redeem-submit account-wide" type="button" data-act="login">確認登入</button>
          </div>
        </div>
        <div data-view="in">
          <p class="redeem-subtitle">已經登入，進度會自動存到雲端。在別的裝置輸入這組代碼就能接著玩。</p>
          <div class="account-code"></div>
          <div class="account-buttons">
            <button class="account-plain" type="button" data-act="show"></button>
            <button class="account-plain" type="button" data-act="copy">複製代碼</button>
          </div>
          <p class="account-note">請把代碼抄下來或截圖：忘記代碼就找不回帳號。代碼就像密碼，不要給別人。</p>
          <p class="account-state"></p>
          <div class="account-buttons">
            <button class="account-plain" type="button" data-act="sync">馬上存到雲端</button>
            <button class="account-plain" type="button" data-act="logout"></button>
          </div>
        </div>
        <p class="redeem-message" role="status" aria-live="polite"></p>
      </div>`;
    (document.getElementById('app') ?? document.body).append(root);
    this.root = root;
    const $ = (s) => root.querySelector(s);
    this.el = { out: $('[data-view="out"]'), in: $('[data-view="in"]'), input: $('.redeem-input'), found: $('.account-found'), about: $('.account-about'), code: $('.account-code'), show: $('[data-act="show"]'), state: $('.account-state'), logout: $('[data-act="logout"]'), message: $('.redeem-message') };
    $('form').addEventListener('submit', (event) => {
      event.preventDefault(); // 不要重新整理網頁
      this._run(() => this._lookup());
    });
    this.el.input.addEventListener('input', () => {
      this.found = null;
      this._refresh();
    });
    root.addEventListener('click', (event) => {
      const act = event.target.closest('[data-act]')?.dataset.act;
      if (act) this._act(act);
      else if (event.target === root || event.target.closest('.redeem-close')) this.close();
    });
    // 在視窗裡打字：按鍵不要傳到遊戲
    root.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    });
    this._onWindowKey = (event) => {
      if (event.key !== 'Escape' || root.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      this.close();
    };
  }

  open() {
    if (this.isOpen) return;
    this.found = null;
    this.showCode = false;
    this.leaving = false;
    this.el.input.value = '';
    this._say('');
    this.root.hidden = false;
    this._refresh();
    window.addEventListener('keydown', this._onWindowKey, true);
  }

  close() {
    if (!this.isOpen || this.busy) return;
    this.root.hidden = true;
    window.removeEventListener('keydown', this._onWindowKey, true);
  }

  _act(act) {
    const { account, game } = this;
    if (act === 'create') {
      this._run(async () => {
        this._say('正在建立帳號…');
        await account.create(game.save);
        this.showCode = true;
        this._say('帳號建立好了！請先把代碼抄下來。', 'success');
      });
    } else if (act === 'login') {
      this._run(async () => {
        this._say('正在登入…');
        await account.login(this.found, game.save);
        location.reload();
        await new Promise(() => {}); // 等網頁重新整理
      });
    } else if (act === 'show') {
      this.showCode = !this.showCode;
      this._refresh();
    } else if (act === 'copy') {
      navigator.clipboard?.writeText(account.code).then(
        () => this._say('代碼複製好了', 'success'),
        () => this._showInstead(),
      ) ?? this._showInstead();
    } else if (act === 'sync') {
      this._run(async () => {
        game.save.flush();
        account.meta.dirty = true;
        await account.sync();
        if (account.state === 'saved') this._say('存好了', 'success');
        else if (account.state === 'offline') this._say('連不上雲端，檢查網路後再試一次', 'error');
      });
    } else if (act === 'logout') {
      if (!this.leaving) {
        this.leaving = true;
        this.showCode = true;
        this._say('登出後要用上面的代碼才能再登入，抄好了嗎？確定的話再按一次。', 'keep');
        this._refresh();
        return;
      }
      this._run(async () => {
        this._say('正在把進度存到雲端…');
        await account.logout(game.save);
        location.reload();
        await new Promise(() => {});
      });
    }
  }

  _showInstead() {
    this.showCode = true;
    this._refresh();
    this._say('瀏覽器不讓網頁複製，請自己抄下代碼', 'keep');
  }

  async _lookup() {
    this.found = null;
    this._say('正在找帳號…');
    this.found = await this.account.lookup(this.el.input.value);
    this._say('');
  }

  async _run(work) {
    if (this.busy) return;
    this.busy = true;
    this._refresh();
    try {
      await work();
    } catch (error) {
      this._say(error?.message || '發生錯誤，請再試一次', 'error');
    }
    this.busy = false;
    this._refresh();
  }

  _say(text, kind = '') {
    const { message } = this.el;
    message.textContent = text;
    for (const k of ['success', 'error', 'keep']) message.classList.toggle(`is-${k}`, k === kind);
  }

  _refresh() {
    const { account, el } = this;
    const on = account.loggedIn;
    this.button.textContent = on ? '👤 帳號（已登入）' : '👤 帳號登入';
    el.out.hidden = on;
    el.in.hidden = !on;
    el.found.hidden = !this.found;
    el.about.textContent = about(this.found?.about);
    el.code.textContent = !on ? '' : this.showCode ? account.code : '••••-••••-••••';
    el.show.textContent = this.showCode ? '隱藏代碼' : '顯示代碼';
    el.logout.textContent = this.leaving ? '確定登出' : '登出';
    const time = account.syncedAt ? new Date(account.syncedAt).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }) : '';
    el.state.textContent = { saving: '正在存到雲端…', saved: `雲端已存好（${time}）`, offline: '連不上雲端：進度先存在這台裝置，連上後會自動補存', taken: '這個帳號在別的裝置登入了' }[account.state] ?? '';
    for (const node of this.root.querySelectorAll('button, input')) node.disabled = this.busy;
  }

  /** 帳號在別的裝置登入了：停下來，不要兩邊互相蓋掉 */
  _taken() {
    const { game } = this;
    game.save.flush();
    game.save.lock();
    if (game.input?.isLocked) game.input.releaseLock();
    if (game.playing) game._setPlaying(false);
    askAccount({
      title: '帳號在別的裝置登入了',
      text: '同一個帳號一次只能在一台裝置玩，這台先停下來。要在這台繼續玩，會接著雲端上最新的進度。',
      options: [{ value: 'here', label: '在這台繼續玩' }],
    }).then(() => location.reload());
  }
}

/** 蓋住整個畫面的選擇（一定要選一個）。回傳選的 value */
export function askAccount({ title, text, options }) {
  return new Promise((resolve) => {
    const root = document.createElement('div');
    root.className = 'redeem account-ask';
    const card = document.createElement('div');
    card.className = 'redeem-card';
    card.setAttribute('role', 'alertdialog');
    card.setAttribute('aria-modal', 'true');
    const h = document.createElement('h2');
    h.className = 'redeem-title';
    h.textContent = title;
    const p = document.createElement('p');
    p.className = 'account-note';
    p.textContent = text;
    card.append(h, p);
    for (const o of options) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'redeem-submit account-wide';
      button.textContent = o.label;
      if (o.detail) {
        const small = document.createElement('small');
        small.textContent = o.detail;
        button.append(small);
      }
      button.addEventListener('click', () => {
        root.remove();
        resolve(o.value);
      });
      card.append(button);
    }
    root.append(card);
    root.addEventListener('keydown', (event) => event.stopPropagation());
    (document.getElementById('app') ?? document.body).append(root);
    card.querySelector('button').focus();
  });
}

/** 打開遊戲時，雲端和這台裝置都有新的進度：問玩家用哪一份 */
export function chooseProgress({ cloud, local }) {
  return askAccount({
    title: '要用哪一份進度？',
    text: '這個帳號在別的裝置玩過，這台裝置也有還沒存到雲端的進度，只能留一份。',
    options: [
      { value: 'cloud', label: '用雲端的進度', detail: about(cloud) },
      { value: 'local', label: '用這台裝置的進度', detail: about(local) },
    ],
  });
}
