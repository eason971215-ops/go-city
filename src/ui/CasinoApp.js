import './casino.css';

/**
 * [娛樂場] GO Phone 的「GO 娛樂場」App：拉霸機、21 點、輪盤、百家樂、骰寶。
 *
 * - 用遊戲裡的現金下注（不能用存款），贏了用 life.earn 拿回來。全部是遊戲裡的假錢，不能換成真錢。
 * - 一定要標示「作者不支持賭博」：第一次打開要先看完警語按「我知道了」；大廳上面、每個遊戲下面也都有。
 * - 每個遊戲都有「📖 說明書」：怎麼玩、賠率、莊家優勢（長期玩一定輸，照實寫）。
 * - 規則和賠率照一般賭場常見的版本（歐式輪盤一個 0、21 點莊家軟 17 停、百家樂莊家抽 5%），
 *   拉霸機的賠率表算過：長期平均每下注 $100 拿回約 $95。
 */

const CHIPS = [10, 50, 100, 500, 1000];

const WARNING_SHORT = '⚠ 作者不支持任何形式的賭博。這裡用的是遊戲裡的假錢，不能換成真錢；現實中賭博會上癮、傷害自己和家人。';

const WARNING_FULL = `
  <p><b>作者不支持任何形式的賭博。</b></p>
  <p>GO 娛樂場只是遊戲的一部分：下注用的是 GO CITY 裡的假錢，不能用真錢買，也不能換成真錢。</p>
  <p>現實中的賭博很容易上癮，會讓人輸光積蓄、欠債、傷害家人。在台灣，除了公益彩券這類合法彩券，賭博是違法的。</p>
  <p>這裡每個遊戲的說明書都寫了「莊家優勢」：玩越久，輸掉的錢越多，這是數學決定的，沒有必勝的方法。</p>
  <p>如果你或身邊的人有賭博的困擾，請告訴家人、老師，或撥打 <b>1925 安心專線</b>（24 小時，免付費）找專業的人幫忙。</p>`;

// 拉霸機：每個轉輪的符號和出現機率（權重），三個一樣的賠率；兩個櫻桃（不是三個）賠 3 倍。
// 算過：長期平均拿回 95.1%（莊家優勢約 4.9%），每轉約 16.7% 會中。
const SLOT_SYMBOLS = [
  { id: 'cherry', icon: '🍒', weight: 5, pays: 8 },
  { id: 'lemon', icon: '🍋', weight: 6, pays: 8 },
  { id: 'bell', icon: '🔔', weight: 5, pays: 15 },
  { id: 'star', icon: '⭐', weight: 3, pays: 30 },
  { id: 'seven', icon: '7', weight: 2, pays: 80 },
  { id: 'diamond', icon: '💎', weight: 1, pays: 250 },
];
const SLOT_TWO_CHERRIES = 3;

const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

const GAMES = [
  {
    id: 'slots',
    name: '拉霸機',
    icon: '🎰',
    short: '三個轉輪停下來，三個一樣就贏',
    edge: '約 4.9%',
    manual: `
      <h4>怎麼玩</h4>
      <ol><li>選下注金額（下面的籌碼）。</li><li>按「拉霸」：三個轉輪會轉動，依序停下來。</li><li>看中間那一排：符合下面的賠率表就贏。</li></ol>
      <h4>賠率（贏了拿回「下注 × 倍數」）</h4>
      <table><tr><td>💎 💎 💎</td><td>250 倍</td></tr><tr><td>7 7 7</td><td>80 倍</td></tr><tr><td>⭐ ⭐ ⭐</td><td>30 倍</td></tr><tr><td>🔔 🔔 🔔</td><td>15 倍</td></tr><tr><td>🍋 🍋 🍋</td><td>8 倍</td></tr><tr><td>🍒 🍒 🍒</td><td>8 倍</td></tr><tr><td>任兩個 🍒</td><td>3 倍</td></tr></table>
      <h4>機率和莊家優勢</h4>
      <p>每個轉輪 22 格：🍋 6、🍒 5、🔔 5、⭐ 3、7 2、💎 1。大約每 6 次中 1 次；三個 💎 大約 10,648 次才 1 次。</p>
      <p>長期平均每下注 $100 只拿回約 $95（<b>莊家優勢約 4.9%</b>）。結果完全是隨機的，前面輸多少都不會讓下一次比較容易中。</p>`,
  },
  {
    id: 'blackjack',
    name: '21 點',
    icon: '🃏',
    short: '牌點加起來比莊家接近 21，但不能超過',
    edge: '約 0.6%～2%（看你怎麼打）',
    manual: `
      <h4>目標</h4>
      <p>手上的牌點數加起來比莊家大，但不能超過 21（超過叫「爆牌」，直接輸）。</p>
      <h4>點數</h4>
      <p>2～10 照牌面；J、Q、K 都算 10；A 可以算 1 或 11（自動選對你比較好的）。</p>
      <h4>怎麼玩</h4>
      <ol>
        <li>選下注金額，按「發牌」：你兩張牌都看得到，莊家一張朝上、一張蓋著。</li>
        <li><b>要牌</b>：再拿一張。<b>停牌</b>：不拿了，換莊家。<b>加倍</b>：只能在前兩張時用，再付一次下注金額，只再拿一張牌就停。</li>
        <li>莊家翻開蓋著的牌，點數 16 以下一定要牌，17 以上（包括軟 17）一定停。</li>
      </ol>
      <h4>賠率</h4>
      <table><tr><td>前兩張就是 21（A＋10 點牌，叫「黑傑克」）</td><td>贏 1.5 倍（3:2）</td></tr><tr><td>比莊家大，或莊家爆牌</td><td>贏 1 倍（1:1）</td></tr><tr><td>一樣大</td><td>平手，退回下注</td></tr></table>
      <p>用 6 副牌，用掉大約四分之三就重新洗牌。這個版本<b>沒有分牌和保險</b>。</p>
      <h4>莊家優勢</h4>
      <p>照「基本策略」打，莊家優勢約 0.6%；隨便打會到 2% 以上。不管怎麼打，長期都是輸。</p>`,
  },
  {
    id: 'roulette',
    name: '輪盤',
    icon: '🎡',
    short: '猜珠子會停在哪一格（0～36）',
    edge: '2.7%',
    manual: `
      <h4>怎麼玩</h4>
      <ol><li>選一種下注方式（顏色、單雙、大小、一打，或猜一個號碼）。</li><li>選下注金額，按「轉輪盤」。</li><li>珠子停在 0～36 其中一格，猜中就贏。</li></ol>
      <h4>這是「歐式輪盤」：37 格（1～36 加一個綠色的 0）</h4>
      <table>
        <tr><td>紅／黑</td><td>1 賠 1</td></tr>
        <tr><td>單／雙</td><td>1 賠 1</td></tr>
        <tr><td>小（1～18）／大（19～36）</td><td>1 賠 1</td></tr>
        <tr><td>一打（1～12、13～24、25～36）</td><td>1 賠 2</td></tr>
        <tr><td>單一號碼（0～36）</td><td>1 賠 35</td></tr>
      </table>
      <p>開出 <b>0</b> 時，紅黑、單雙、大小、一打全部都輸（只有剛好押 0 的會贏）。</p>
      <h4>莊家優勢</h4>
      <p>因為多了那個 0，每一種押法的莊家優勢都是 <b>2.7%</b>：押 $100，長期平均輸 $2.7。</p>`,
  },
  {
    id: 'baccarat',
    name: '百家樂',
    icon: '🀄',
    short: '押「閒」「莊」誰的點數比較接近 9',
    edge: '莊 1.06%、閒 1.24%、和 14.4%',
    manual: `
      <h4>目標</h4>
      <p>你不用做決定，只要猜「閒家」和「莊家」哪一邊的牌點比較接近 9，或是「和局」。</p>
      <h4>點數</h4>
      <p>A 算 1，2～9 照牌面，10、J、Q、K 算 0。加起來只看個位數（例如 7＋8＝15，算 5 點）。</p>
      <h4>發牌（自動照固定規則）</h4>
      <ol>
        <li>閒、莊各兩張。任一邊 8 或 9 點（「天生贏家」）就直接比。</li>
        <li>閒家 0～5 點補一張，6、7 點不補。</li>
        <li>莊家補不補牌，看莊家點數和閒家第三張牌（例如莊家 3 點、閒家第三張是 8 就不補），全部照標準規則自動進行。</li>
      </ol>
      <h4>賠率</h4>
      <table><tr><td>押閒，閒贏</td><td>1 賠 1</td></tr><tr><td>押莊，莊贏</td><td>1 賠 0.95（抽 5% 佣金）</td></tr><tr><td>押和，和局</td><td>1 賠 8</td></tr><tr><td>押閒或莊，結果和局</td><td>退回下注</td></tr></table>
      <h4>莊家優勢</h4>
      <p>押莊約 1.06%、押閒約 1.24%、押和高達約 14.4%。每一局都重新洗牌，「路」（前面開什麼）不會影響下一局。</p>`,
  },
  {
    id: 'sicbo',
    name: '骰寶',
    icon: '🎲',
    short: '猜三顆骰子擲出來的結果',
    edge: '大小 2.8%、全圍 16.7%、單點 7.9%',
    manual: `
      <h4>怎麼玩</h4>
      <ol><li>選一種下注方式，選下注金額，按「擲骰子」。</li><li>三顆骰子同時擲出，照結果算輸贏。</li></ol>
      <h4>押法和賠率</h4>
      <table>
        <tr><td>小：總和 4～10</td><td>1 賠 1</td></tr>
        <tr><td>大：總和 11～17</td><td>1 賠 1</td></tr>
        <tr><td>全圍：三顆一樣（任何點數）</td><td>1 賠 30</td></tr>
        <tr><td>單點：押一個點數（1～6）</td><td>出現 1 顆 1 賠 1、2 顆 1 賠 2、3 顆 1 賠 3</td></tr>
      </table>
      <p>押大或小時，如果三顆骰子一樣（例如 4 4 4），<b>大小都算輸</b>，這就是莊家的優勢。</p>
      <h4>莊家優勢</h4>
      <p>大小約 2.8%、全圍約 16.7%、單點約 7.9%。</p>`,
  },
];

export class CasinoApp {
  constructor(phone) {
    this.phone = phone;
    this.game = phone.game;
    this.bet = 50;
    this.agreed = false; // 這次開遊戲之後看過警語了嗎
    this.tally = { bet: 0, back: 0, rounds: 0 }; // 這次開遊戲之後：總共下注、拿回多少
    this.current = null; // 正在玩的遊戲 id
    this._timers = [];
    this._intervals = [];
    this.shoe = [];
  }

  // ---------- 畫面 ----------

  build() {
    const el = document.createElement('section');
    el.className = 'gophone-page casino';
    el.innerHTML = `
      <header class="gophone-head"><button type="button" class="gophone-back casino-back">‹ 主畫面</button><h2 class="casino-title">GO 娛樂場</h2></header>
      <div class="casino-body"></div>
      <div class="casino-manual" hidden><div class="casino-manual-card"><div class="casino-manual-head"><b></b><button type="button" class="gophone-btn casino-manual-close">關閉</button></div><div class="casino-manual-text"></div></div></div>`;
    this.el = el;
    this.body = el.querySelector('.casino-body');
    this.titleEl = el.querySelector('.casino-title');
    this.backEl = el.querySelector('.casino-back');
    this.manualEl = el.querySelector('.casino-manual');
    el.querySelector('.casino-back').addEventListener('click', () => {
      if (this.current) this._lobby();
      else this.phone._show('home');
    });
    el.querySelector('.casino-manual-close').addEventListener('click', () => (this.manualEl.hidden = true));
    el.addEventListener('click', (event) => {
      const t = event.target.closest('[data-act]');
      if (t) this._act(t.dataset.act, t);
    });
    return el;
  }

  /** 打開 App */
  fill() {
    this.manualEl.hidden = true;
    if (!this.agreed) this._gate();
    else if (this.current) this._renderGame();
    else this._lobby();
  }

  /** 第一次打開：先看警語 */
  _gate() {
    this.current = null;
    this.backEl.textContent = '‹ 主畫面';
    this.titleEl.textContent = 'GO 娛樂場';
    this.body.innerHTML = `
      <div class="casino-gate">
        <div class="casino-gate-icon">⚠️</div>
        <h3>進入之前請先看完</h3>
        <div class="casino-gate-text">${WARNING_FULL}</div>
        <button type="button" class="gophone-btn is-primary" data-act="agree">我知道了，這只是遊戲</button>
        <button type="button" class="gophone-btn" data-act="leave">不玩了，回主畫面</button>
      </div>`;
  }

  _lobby() {
    this._stopTimers();
    this.current = null;
    this.backEl.textContent = '‹ 主畫面';
    this.titleEl.textContent = 'GO 娛樂場';
    this.body.innerHTML = `
      <div class="casino-warning">${WARNING_SHORT}</div>
      <div class="casino-wallet"></div>
      <div class="gophone-list casino-games">
        ${GAMES.map((g) => `
          <div class="casino-game">
            <span class="casino-game-icon">${g.icon}</span>
            <span class="casino-game-main"><b>${g.name}</b><small>${g.short}</small><small class="casino-edge">莊家優勢 ${g.edge}</small></span>
            <span class="casino-game-btns">
              <button type="button" class="gophone-btn" data-act="manual" data-game="${g.id}">📖 說明書</button>
              <button type="button" class="gophone-btn is-primary" data-act="play" data-game="${g.id}">開始玩</button>
            </span>
          </div>`).join('')}
        <button type="button" class="gophone-btn casino-warning-again" data-act="warning">再看一次警語</button>
      </div>`;
    this._fillWallet();
  }

  _fillWallet() {
    const wallet = this.body.querySelector('.casino-wallet');
    if (!wallet) return;
    const t = this.tally;
    const net = t.back - t.bet;
    wallet.innerHTML = `現金 <b>$${this._money(this.cash)}</b>（只能用現金下注）<br>這次玩了 ${t.rounds} 局：下注 $${this._money(t.bet)}、拿回 $${this._money(t.back)}、<span class="${net < 0 ? 'is-loss' : net > 0 ? 'is-win' : ''}">${net < 0 ? '輸' : '贏'} $${this._money(Math.abs(net))}</span>`;
  }

  _openManual(id) {
    const g = GAMES.find((x) => x.id === id);
    if (!g) return;
    this.manualEl.querySelector('.casino-manual-head b').textContent = `📖 ${g.name}・說明書`;
    this.manualEl.querySelector('.casino-manual-text').innerHTML = `${g.manual}<p class="casino-manual-warn">${WARNING_SHORT}</p>`;
    this.manualEl.hidden = false;
    this.manualEl.querySelector('.casino-manual-text').scrollTop = 0;
  }

  _openWarning() {
    this.manualEl.querySelector('.casino-manual-head b').textContent = '⚠️ 警語';
    this.manualEl.querySelector('.casino-manual-text').innerHTML = WARNING_FULL;
    this.manualEl.hidden = false;
  }

  _play(id) {
    this._stopTimers();
    this.current = id;
    this.state = null;
    this._renderGame();
  }

  /** 遊戲畫面：上面是遊戲，下面是下注金額、結果、警語 */
  _renderGame() {
    const g = GAMES.find((x) => x.id === this.current);
    this.titleEl.textContent = `${g.icon} ${g.name}`;
    this.backEl.textContent = '‹ 娛樂場';
    this.body.innerHTML = `
      <div class="casino-top"><button type="button" class="gophone-btn" data-act="manual" data-game="${g.id}">📖 說明書</button><span class="casino-cash"></span></div>
      <div class="casino-table" data-game="${g.id}"></div>
      <div class="casino-result" role="status"></div>
      <div class="casino-chips">${CHIPS.map((c) => `<button type="button" data-act="chip" data-chip="${c}">$${c}</button>`).join('')}</div>
      <div class="casino-actions"></div>
      <p class="casino-foot">${WARNING_SHORT}</p>`;
    this.table = this.body.querySelector('.casino-table');
    this.resultEl = this.body.querySelector('.casino-result');
    this.actionsEl = this.body.querySelector('.casino-actions');
    this[`_init_${g.id}`]();
    this._refresh();
  }

  _refresh() {
    const cashEl = this.body.querySelector('.casino-cash');
    if (cashEl) cashEl.innerHTML = `現金 <b>$${this._money(this.cash)}</b>・下注 <b>$${this._money(this.bet)}</b>`;
    for (const b of this.body.querySelectorAll('[data-chip]')) {
      b.classList.toggle('is-active', Number(b.dataset.chip) === this.bet);
      b.disabled = this.busy;
    }
  }

  _result(text, kind = '') {
    this.resultEl.textContent = text;
    this.resultEl.className = `casino-result ${kind ? `is-${kind}` : ''}`;
  }

  _actions(list) {
    this.actionsEl.replaceChildren(
      ...list.map(([label, act, opts = {}]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `gophone-btn ${opts.primary ? 'is-primary' : ''}`;
        b.dataset.act = act;
        if (opts.value !== undefined) b.dataset.value = String(opts.value);
        if (opts.active) b.classList.add('is-active');
        b.disabled = !!opts.disabled;
        b.textContent = label;
        return b;
      }),
    );
  }

  // ---------- 錢 ----------

  get cash() {
    return Math.max(0, Math.floor(this.game.life?.cash ?? 0));
  }

  _money(n) {
    return Math.round(n).toLocaleString('en-US');
  }

  /** 下注：只扣現金；不夠就回傳 false */
  _take(amount) {
    const life = this.game.life;
    if (!life || amount <= 0) return false;
    if (life.data.cash < amount) {
      this._result(`現金不夠下注 $${this._money(amount)}（可以去提款，或換小一點的籌碼）`, 'loss');
      this.game.audio?.chime('toggle');
      return false;
    }
    life.data.cash -= amount;
    life.data.stats.spent = (life.data.stats.spent ?? 0) + amount;
    life.addStat('casinoBet', amount);
    this.game.hud.setMoney(life.data.cash, -amount);
    this.game.save?.markDirty();
    this.tally.bet += amount;
    this._refresh();
    return true;
  }

  /** 拿回錢（包括本金） */
  _give(amount) {
    amount = Math.floor(amount);
    if (amount <= 0) return;
    this.game.life.earn(amount);
    this.game.life.addStat('casinoBack', amount);
    this.tally.back += amount;
    this._refresh();
  }

  _round(back, staked, text) {
    this.tally.rounds++;
    if (back > 0) this._give(back);
    const net = back - staked;
    const kind = net > 0 ? 'win' : net < 0 ? 'loss' : 'push';
    const tail = net > 0 ? `贏 $${this._money(net)}` : net < 0 ? `輸 $${this._money(-net)}` : '平手，退回下注';
    this._result(`${text}・${tail}`, kind);
    this.game.audio?.chime(net > 0 ? 'success' : 'toggle');
    this._refresh();
  }

  _later(ms, fn) {
    const id = setTimeout(() => {
      this._timers = this._timers.filter((t) => t !== id);
      fn();
    }, ms);
    this._timers.push(id);
  }

  _stopTimers() {
    for (const id of this._timers) clearTimeout(id);
    for (const id of this._intervals ?? []) clearInterval(id);
    this._timers = [];
    this._intervals = [];
    this.busy = false;
  }

  /** 手機收起來、離開 App：轉到一半的拉霸、輪盤馬上開出結果（錢已經扣了，結果照樣算） */
  leave() {
    if (this._finish) {
      const finish = this._finish;
      this._finish = null;
      this._stopTimers();
      finish();
    }
    this._stopTimers();
  }

  // ---------- 按鈕 ----------

  _act(act, t) {
    if (act === 'agree') {
      this.agreed = true;
      this._lobby();
    } else if (act === 'leave') this.phone._show('home');
    else if (act === 'warning') this._openWarning();
    else if (act === 'manual') this._openManual(t.dataset.game);
    else if (act === 'play') this._play(t.dataset.game);
    else if (act === 'chip') {
      if (this.busy) return;
      this.bet = Number(t.dataset.chip);
      this._refresh();
    } else if (this.current) this[`_act_${this.current}`]?.(act, t);
  }

  // ---------- 拉霸機 ----------

  _init_slots() {
    this.table.innerHTML = `<div class="slots-machine"><div class="slots-reels">${[0, 1, 2].map(() => '<span class="slots-reel">7</span>').join('')}</div><div class="slots-line"></div></div>`;
    this.reels = [...this.table.querySelectorAll('.slots-reel')];
    this._actions([['拉霸', 'spin', { primary: true }]]);
    this._result('選好籌碼，按「拉霸」');
  }

  _slotSymbol() {
    const total = SLOT_SYMBOLS.reduce((s, x) => s + x.weight, 0);
    let r = Math.random() * total;
    for (const s of SLOT_SYMBOLS) {
      r -= s.weight;
      if (r < 0) return s;
    }
    return SLOT_SYMBOLS[0];
  }

  _act_slots(act) {
    if (act !== 'spin' || this.busy) return;
    const bet = this.bet;
    if (!this._take(bet)) return;
    const result = [this._slotSymbol(), this._slotSymbol(), this._slotSymbol()];
    const finish = () => {
      this._finish = null;
      this.busy = false;
      result.forEach((s, i) => (this.reels[i].textContent = s.icon));
      for (const r of this.reels) r.classList.remove('is-spinning');
      let mult = 0;
      let text = result.map((s) => s.icon).join(' ');
      if (result[0].id === result[1].id && result[1].id === result[2].id) mult = result[0].pays;
      else if (result.filter((s) => s.id === 'cherry').length === 2) mult = SLOT_TWO_CHERRIES;
      if (mult) text += `：${mult} 倍！`;
      else text += '：沒中';
      this._round(bet * mult, bet, text);
      this._actions([['拉霸', 'spin', { primary: true }]]);
    };
    this._finish = finish;
    this.busy = true;
    this._refresh();
    this._actions([['轉動中…', 'spin', { disabled: true }]]);
    this._result('轉動中…');
    for (const r of this.reels) r.classList.add('is-spinning');
    const spin = setInterval(() => {
      this.reels.forEach((r, i) => {
        if (r.classList.contains('is-spinning')) r.textContent = SLOT_SYMBOLS[Math.floor(Math.random() * SLOT_SYMBOLS.length)].icon;
        void i;
      });
    }, 70);
    this._intervals.push(spin);
    // 一個一個停下來
    [700, 1000, 1300].forEach((ms, i) =>
      this._later(ms, () => {
        this.reels[i].classList.remove('is-spinning');
        this.reels[i].textContent = result[i].icon;
        if (i === 2) {
          clearInterval(spin);
          finish();
        }
      }),
    );
  }

  // ---------- 撲克牌 ----------

  _card(rank, suit) {
    return { rank, suit, red: suit === '♥' || suit === '♦' };
  }

  _randomCard() {
    return this._card(RANKS[Math.floor(Math.random() * 13)], SUITS[Math.floor(Math.random() * 4)]);
  }

  /** 21 點的牌靴：6 副牌，用掉約四分之三就重新洗牌 */
  _draw() {
    if (this.shoe.length < 78) {
      this.shoe = [];
      for (let d = 0; d < 6; d++) for (const s of SUITS) for (const r of RANKS) this.shoe.push(this._card(r, s));
      for (let i = this.shoe.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [this.shoe[i], this.shoe[j]] = [this.shoe[j], this.shoe[i]];
      }
      this._shuffled = true;
    }
    return this.shoe.pop();
  }

  _cardsHtml(cards, hideSecond = false) {
    return cards
      .map((c, i) => (hideSecond && i === 1 ? '<span class="card is-back"></span>' : `<span class="card ${c.red ? 'is-red' : ''}">${c.rank}<small>${c.suit}</small></span>`))
      .join('');
  }

  // ---------- 21 點 ----------

  _bjValue(cards) {
    let total = 0;
    let aces = 0;
    for (const c of cards) {
      if (c.rank === 'A') {
        aces++;
        total += 11;
      } else total += ['J', 'Q', 'K'].includes(c.rank) ? 10 : Number(c.rank);
    }
    while (total > 21 && aces > 0) {
      total -= 10;
      aces--;
    }
    return { total, soft: aces > 0 };
  }

  _init_blackjack() {
    this.state = this.state ?? { phase: 'bet', player: [], dealer: [], bet: 0 };
    this._bjRender();
  }

  _bjRender() {
    const s = this.state;
    const hide = s.phase === 'play';
    const dv = hide ? this._bjValue([s.dealer[0]]).total : this._bjValue(s.dealer).total;
    const pv = this._bjValue(s.player).total;
    this.table.innerHTML = `
      <div class="bj-row"><span class="bj-label">莊家 ${s.dealer.length ? (hide ? `${dv} + ?` : dv) : ''}</span><div class="cards">${this._cardsHtml(s.dealer, hide)}</div></div>
      <div class="bj-row"><span class="bj-label">你 ${s.player.length ? pv : ''}</span><div class="cards">${this._cardsHtml(s.player)}</div></div>`;
    if (s.phase === 'play') {
      this._actions([
        ['要牌', 'hit', { primary: true }],
        ['停牌', 'stand'],
        ['加倍', 'double', { disabled: s.player.length !== 2 || this.cash < s.bet }],
      ]);
    } else {
      this._actions([['發牌', 'deal', { primary: true }]]);
      if (s.phase === 'bet') this._result('選好籌碼，按「發牌」');
    }
    this.busy = s.phase === 'play';
    this._refresh();
  }

  _act_blackjack(act) {
    const s = this.state;
    if (act === 'deal' && s.phase !== 'play') {
      if (!this._take(this.bet)) return;
      this._shuffled = false;
      s.bet = this.bet;
      s.player = [this._draw(), this._draw()];
      s.dealer = [this._draw(), this._draw()];
      s.phase = 'play';
      const pBJ = this._bjValue(s.player).total === 21;
      const dBJ = this._bjValue(s.dealer).total === 21;
      if (pBJ || dBJ) {
        s.phase = 'done';
        this._bjRender();
        if (pBJ && dBJ) this._round(s.bet, s.bet, '兩邊都是黑傑克');
        else if (pBJ) this._round(s.bet * 2.5, s.bet, '黑傑克！賠 1.5 倍');
        else this._round(0, s.bet, '莊家是黑傑克');
        return;
      }
      this._bjRender();
      this._result(this._shuffled ? '重新洗牌了。要牌還是停牌？' : '要牌還是停牌？');
      return;
    }
    if (s.phase !== 'play') return;
    if (act === 'hit') {
      s.player.push(this._draw());
      const v = this._bjValue(s.player).total;
      if (v > 21) {
        s.phase = 'done';
        this._bjRender();
        this._round(0, s.bet, `${v} 點，爆牌了`);
      } else if (v === 21) this._bjDealer();
      else this._bjRender();
    } else if (act === 'stand') this._bjDealer();
    else if (act === 'double' && s.player.length === 2) {
      if (!this._take(s.bet)) return;
      s.bet *= 2;
      s.player.push(this._draw());
      if (this._bjValue(s.player).total > 21) {
        s.phase = 'done';
        this._bjRender();
        this._round(0, s.bet, `加倍後 ${this._bjValue(s.player).total} 點，爆牌了`);
      } else this._bjDealer();
    }
  }

  /** 莊家：16 以下要牌，17 以上（包括軟 17）停 */
  _bjDealer() {
    const s = this.state;
    while (this._bjValue(s.dealer).total < 17) s.dealer.push(this._draw());
    s.phase = 'done';
    this._bjRender();
    const p = this._bjValue(s.player).total;
    const d = this._bjValue(s.dealer).total;
    if (d > 21) this._round(s.bet * 2, s.bet, `莊家 ${d} 點爆牌`);
    else if (p > d) this._round(s.bet * 2, s.bet, `你 ${p} 點 vs 莊家 ${d} 點`);
    else if (p === d) this._round(s.bet, s.bet, `都是 ${p} 點`);
    else this._round(0, s.bet, `你 ${p} 點 vs 莊家 ${d} 點`);
  }

  // ---------- 輪盤 ----------

  _init_roulette() {
    this.state = this.state ?? { kind: 'red', number: 17, last: [] };
    this._rlRender();
  }

  _rlColor(n) {
    return n === 0 ? 'green' : RED.has(n) ? 'red' : 'black';
  }

  _rlRender(show = null) {
    const s = this.state;
    const n = show ?? s.last[0];
    const hist = s.last.slice(0, 10).map((x) => `<span class="rl-dot is-${this._rlColor(x)}">${x}</span>`).join('');
    this.table.innerHTML = `
      <div class="rl-wheel is-${n === undefined ? 'none' : this._rlColor(n)}">${n === undefined ? '?' : n}</div>
      <div class="rl-history">${hist || '<small>還沒有開過</small>'}</div>
      <div class="rl-number" ${s.kind === 'number' ? '' : 'hidden'}>押號碼：<button type="button" data-act="num" data-value="-1">－</button><b>${s.number}</b><button type="button" data-act="num" data-value="1">＋</button></div>`;
    const kinds = [
      ['紅', 'red'], ['黑', 'black'], ['單', 'odd'], ['雙', 'even'], ['小 1-18', 'low'], ['大 19-36', 'high'],
      ['1-12', 'd1'], ['13-24', 'd2'], ['25-36', 'd3'], ['號碼', 'number'],
    ];
    this._actions([
      ...kinds.map(([label, value]) => [label, 'kind', { value, active: s.kind === value, disabled: this.busy }]),
      ['轉輪盤', 'spin', { primary: true, disabled: this.busy }],
    ]);
    this.actionsEl.classList.add('is-grid');
    if (!show && !this.busy && !s.last.length) this._result('選押法和籌碼，按「轉輪盤」');
  }

  _rlWins(kind, n, pick) {
    if (kind === 'number') return n === pick ? 36 : 0;
    if (n === 0) return 0;
    const map = {
      red: RED.has(n), black: !RED.has(n), odd: n % 2 === 1, even: n % 2 === 0, low: n <= 18, high: n >= 19,
      d1: n <= 12, d2: n >= 13 && n <= 24, d3: n >= 25,
    };
    if (!map[kind]) return 0;
    return kind.startsWith('d') ? 3 : 2;
  }

  _act_roulette(act, t) {
    const s = this.state;
    if (this.busy) return;
    if (act === 'kind') {
      s.kind = t.dataset.value;
      this._rlRender();
    } else if (act === 'num') {
      s.number = (s.number + Number(t.dataset.value) + 37) % 37;
      this._rlRender();
    } else if (act === 'spin') {
      const bet = this.bet;
      if (!this._take(bet)) return;
      const n = Math.floor(Math.random() * 37);
      const kind = s.kind;
      const pick = s.number;
      const label = { red: '紅', black: '黑', odd: '單', even: '雙', low: '小', high: '大', d1: '1-12', d2: '13-24', d3: '25-36', number: `號碼 ${pick}` }[kind];
      const finish = () => {
        this._finish = null;
        this.busy = false;
        s.last.unshift(n);
        this._rlRender();
        const color = { red: '紅', black: '黑', green: '綠' }[this._rlColor(n)];
        this._round(bet * this._rlWins(kind, n, pick), bet, `開出 ${n}（${color}），你押「${label}」`);
      };
      this._finish = finish;
      this.busy = true;
      this._refresh();
      this._result('轉動中…');
      let k = 0;
      const tick = setInterval(() => {
        k++;
        this._rlRender(Math.floor(Math.random() * 37));
      }, 80);
      this._intervals.push(tick);
      this._later(1500, () => {
        clearInterval(tick);
        void k;
        finish();
      });
    }
  }

  // ---------- 百家樂 ----------

  _bcValue(c) {
    if (c.rank === 'A') return 1;
    if (['10', 'J', 'Q', 'K'].includes(c.rank)) return 0;
    return Number(c.rank);
  }

  _bcTotal(cards) {
    return cards.reduce((s, c) => s + this._bcValue(c), 0) % 10;
  }

  _init_baccarat() {
    this.state = this.state ?? { side: 'banker', player: [], banker: [] };
    this._bcRender();
  }

  _bcRender() {
    const s = this.state;
    this.table.innerHTML = `
      <div class="bj-row"><span class="bj-label">閒 ${s.player.length ? this._bcTotal(s.player) : ''}</span><div class="cards">${this._cardsHtml(s.player)}</div></div>
      <div class="bj-row"><span class="bj-label">莊 ${s.banker.length ? this._bcTotal(s.banker) : ''}</span><div class="cards">${this._cardsHtml(s.banker)}</div></div>`;
    this._actions([
      ['押閒', 'side', { value: 'player', active: s.side === 'player' }],
      ['押莊', 'side', { value: 'banker', active: s.side === 'banker' }],
      ['押和', 'side', { value: 'tie', active: s.side === 'tie' }],
      ['發牌', 'deal', { primary: true }],
    ]);
    if (!s.player.length) this._result('選押閒、莊或和，再按「發牌」');
  }

  _act_baccarat(act, t) {
    const s = this.state;
    if (act === 'side') {
      s.side = t.dataset.value;
      this._bcRender();
      return;
    }
    if (act !== 'deal') return;
    const bet = this.bet;
    if (!this._take(bet)) return;
    // 每一局重新洗牌（8 副牌，抽到的機率幾乎一樣，用隨機牌代替）
    const p = [this._randomCard(), this._randomCard()];
    const b = [this._randomCard(), this._randomCard()];
    let pt = this._bcTotal(p);
    let bt = this._bcTotal(b);
    if (pt < 8 && bt < 8) {
      let third = null;
      if (pt <= 5) {
        third = this._randomCard();
        p.push(third);
      }
      if (third === null) {
        if (bt <= 5) b.push(this._randomCard());
      } else {
        const v = this._bcValue(third);
        const draw = bt <= 2 || (bt === 3 && v !== 8) || (bt === 4 && v >= 2 && v <= 7) || (bt === 5 && v >= 4 && v <= 7) || (bt === 6 && (v === 6 || v === 7));
        if (draw) b.push(this._randomCard());
      }
      pt = this._bcTotal(p);
      bt = this._bcTotal(b);
    }
    s.player = p;
    s.banker = b;
    this._bcRender();
    const winner = pt > bt ? 'player' : bt > pt ? 'banker' : 'tie';
    const name = { player: '閒贏', banker: '莊贏', tie: '和局' }[winner];
    const mine = { player: '閒', banker: '莊', tie: '和' }[s.side];
    let back = 0;
    if (winner === 'tie') back = s.side === 'tie' ? bet * 9 : bet;
    else if (winner === s.side) back = s.side === 'banker' ? Math.floor(bet * 1.95) : bet * 2;
    this._round(back, bet, `閒 ${pt} 點、莊 ${bt} 點：${name}（你押${mine}）`);
  }

  // ---------- 骰寶 ----------

  _init_sicbo() {
    this.state = this.state ?? { kind: 'big', face: 6, dice: [] };
    this._sbRender();
  }

  _sbRender(dice = null) {
    const s = this.state;
    const show = dice ?? s.dice;
    const faces = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
    this.table.innerHTML = `
      <div class="sb-dice">${show.length ? show.map((d) => `<span>${faces[d - 1]}</span>`).join('') : '<span>?</span><span>?</span><span>?</span>'}</div>
      <div class="sb-sum">${show.length && !dice ? `總和 ${show[0] + show[1] + show[2]}` : ''}</div>
      <div class="rl-number" ${s.kind === 'single' ? '' : 'hidden'}>押點數：<button type="button" data-act="face" data-value="-1">－</button><b>${s.face}</b><button type="button" data-act="face" data-value="1">＋</button></div>`;
    this._actions([
      ['小 4-10', 'kind', { value: 'small', active: s.kind === 'small', disabled: this.busy }],
      ['大 11-17', 'kind', { value: 'big', active: s.kind === 'big', disabled: this.busy }],
      ['全圍', 'kind', { value: 'triple', active: s.kind === 'triple', disabled: this.busy }],
      ['單點', 'kind', { value: 'single', active: s.kind === 'single', disabled: this.busy }],
      ['擲骰子', 'roll', { primary: true, disabled: this.busy }],
    ]);
    if (!dice && !s.dice.length && !this.busy) this._result('選押法和籌碼，按「擲骰子」');
  }

  _act_sicbo(act, t) {
    const s = this.state;
    if (this.busy) return;
    if (act === 'kind') {
      s.kind = t.dataset.value;
      this._sbRender();
    } else if (act === 'face') {
      s.face = ((s.face - 1 + Number(t.dataset.value) + 6) % 6) + 1;
      this._sbRender();
    } else if (act === 'roll') {
      const bet = this.bet;
      if (!this._take(bet)) return;
      const dice = [0, 0, 0].map(() => 1 + Math.floor(Math.random() * 6));
      const kind = s.kind;
      const face = s.face;
      const finish = () => {
        this._finish = null;
        this.busy = false;
        s.dice = dice;
        this._sbRender();
        const sum = dice[0] + dice[1] + dice[2];
        const triple = dice[0] === dice[1] && dice[1] === dice[2];
        let back = 0;
        let label = '';
        if (kind === 'small') {
          label = '小';
          if (!triple && sum <= 10) back = bet * 2;
        } else if (kind === 'big') {
          label = '大';
          if (!triple && sum >= 11) back = bet * 2;
        } else if (kind === 'triple') {
          label = '全圍';
          if (triple) back = bet * 31;
        } else {
          label = `單點 ${face}`;
          const hits = dice.filter((d) => d === face).length;
          if (hits) back = bet * (1 + hits);
        }
        this._round(back, bet, `${dice.join('、')}（總和 ${sum}${triple ? '，三顆一樣' : ''}），你押「${label}」`);
      };
      this._finish = finish;
      this.busy = true;
      this._refresh();
      this._result('搖骰子…');
      const tick = setInterval(() => this._sbRender([0, 0, 0].map(() => 1 + Math.floor(Math.random() * 6))), 90);
      this._intervals.push(tick);
      this._later(1100, () => {
        clearInterval(tick);
        finish();
      });
    }
  }
}
