import { CRIMES } from './crimes.js';
import { clockText } from './Jail.js'; // [監獄]
import { formatMoney } from '../game/Shops.js';

/**
 * [警察] 手機簡訊：警察局（和之後別的人）傳來的簡訊。
 * - 存在存檔裡（data.police.sms，最多 40 則），關掉網頁再打開還在。
 * - 收到時畫面右上角跳出通知（手機收著也看得到），GO Phone 的「簡訊」App 顯示未讀數字。
 * - 「簡訊」App 裡也有「通緝規則」：哪些犯罪幾顆星、怎麼撤銷。
 */

const MAX = 40;
const SHOW = 5200; // 通知顯示幾毫秒

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export class Messages {
  constructor(game) {
    this.game = game;
    this._banner = document.createElement('div');
    this._banner.className = 'police-sms';
    this._banner.hidden = true;
    (document.getElementById('hud') ?? document.body).append(this._banner);
    this._timer = 0;
    this.view = null;
  }

  get data() {
    const d = this.game.life.data;
    if (!d.police || typeof d.police !== 'object') d.police = {};
    if (!Array.isArray(d.police.sms)) d.police.sms = [];
    return d.police;
  }

  get list() {
    return this.data.sms;
  }

  get unread() {
    return this.list.filter((m) => !m.read).length;
  }

  /** 收到一則簡訊 */
  send(from, text) {
    const game = this.game;
    const msg = { from, text, day: game.day ?? 0, time: game.dayNight?.label ?? '', read: false };
    const list = this.list;
    list.unshift(msg);
    if (list.length > MAX) list.length = MAX;
    game.save.markDirty();
    // 正在看簡訊：直接算已讀
    if (game.phone?.isOpen && game.phone.view === 'sms') {
      msg.read = true;
      this.fill();
    }
    this._show(msg);
    game.audio?.chime?.('checkpoint');
    return msg;
  }

  _show(msg) {
    const el = this._banner;
    const touch = document.getElementById('app')?.classList.contains('is-touch');
    el.innerHTML = `<b>💬 ${escapeHtml(msg.from)}</b><span>${escapeHtml(msg.text)}</span><small>${touch ? '打開手機「簡訊」看全部' : '按 K 打開手機「簡訊」看全部'}</small>`;
    el.hidden = false;
    el.classList.remove('is-in');
    void el.offsetWidth;
    el.classList.add('is-in');
    clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      el.classList.remove('is-in');
      this._timer = setTimeout(() => (el.hidden = true), 400);
    }, SHOW);
  }

  // ---------- GO Phone 的「簡訊」App ----------

  /** Phone._build 呼叫：建立 App 的畫面 */
  buildView(phone) {
    const el = document.createElement('section');
    el.className = 'gophone-page';
    el.innerHTML = `${phone._header('簡訊')}
      <div class="gophone-tabs"><button type="button" data-tab="inbox">收件匣</button><button type="button" data-tab="rules">通緝規則</button></div>
      <div class="gophone-tab" data-panel="inbox"><p class="gophone-sub sms-status"></p><div class="sms-fine" hidden><span class="sms-fine-text"></span><button type="button" class="gophone-btn is-primary sms-pay">用手機繳罰單</button><small class="sms-fine-note"></small></div><div class="gophone-list sms-list"></div></div>
      <div class="gophone-tab" data-panel="rules"><div class="gophone-list sms-rules"></div></div>`;
    phone._wireBack(el);
    el.querySelector('.gophone-tabs').addEventListener('click', (event) => {
      const tab = event.target.closest('[data-tab]')?.dataset.tab;
      if (tab) this._tab(tab);
    });
    el.querySelector('.sms-pay').addEventListener('click', () => this._payFines());
    this.view = el;
    this._tabName = 'inbox';
    return el;
  }

  _tab(tab) {
    this._tabName = tab;
    const el = this.view;
    for (const b of el.querySelectorAll('[data-tab]')) b.classList.toggle('is-active', b.dataset.tab === tab);
    for (const p of el.querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== tab;
  }

  /** 打開「簡訊」App：顯示簡訊，全部標成已讀 */
  fill() {
    const el = this.view;
    if (!el) return;
    this._tab(this._tabName ?? 'inbox');
    const police = this.game.police;
    el.querySelector('.sms-status').textContent = police?.statusText() ?? '';
    this._fillFine();
    const list = this.list;
    el.querySelector('.sms-list').innerHTML = list.length
      ? list
          .map(
            (m) => `<div class="gophone-row sms-row${m.read ? '' : ' is-unread'}"><span class="gophone-avatar">${escapeHtml(m.from[0] ?? '?')}</span><span class="gophone-row-main"><b>${escapeHtml(m.from)}</b><small>${escapeHtml(m.text)}</small></span><span class="gophone-row-note">第 ${m.day + 1} 天<br>${escapeHtml(m.time)}</span></div>`,
          )
          .join('')
      : '<p class="gophone-sub">還沒有簡訊。</p>';
    let changed = false;
    for (const m of list) {
      if (!m.read) {
        m.read = true;
        changed = true;
      }
    }
    if (changed) this.game.save.markDirty();
    const stars = (n) => '★'.repeat(n);
    el.querySelector('.sms-rules').innerHTML = `
      <p class="gophone-sub">犯罪會被通緝（右上角的星星），星星越多，出動的警車越多、開越快。</p>
      ${CRIMES.map((c) => `<div class="gophone-row"><span class="gophone-row-main"><b>${escapeHtml(c.name)}</b><small>${escapeHtml(c.how)}</small><small>被抓：關 ${clockText(c.jail)}，假釋金 ${formatMoney(c.parole)}</small></span><span class="gophone-row-note sms-stars">${stars(c.stars)}</span></div>`).join('')}
      <div class="gophone-row"><span class="gophone-row-main"><b>被通緝時又犯罪</b><small>再多 1 顆星，最多 5 顆星</small></span><span class="gophone-row-note sms-stars">+★</span></div>
      <p class="gophone-sub">警察會一直追到抓到你為止，不會自己放棄：警車追到你附近，警察會下車跑過來；躲進建築，過幾秒他們會衝進去抓你。只是罰單逾期的話，把罰單繳清就不追了。</p>
      <p class="gophone-sub">繳罰單：手機「簡訊」收件匣上面的「用手機繳罰單」，或到警察局、郵局、便利商店繳。</p>
      <p class="gophone-sub">被逮捕：被警察抓住、或停下來被警車包圍幾秒，就會被帶到警察局，關進拘留室。刑期和假釋金看犯了什麼罪；犯好幾種罪、被關過好幾次會更重。可以等時間到，也可以在牢房裡按 E 付假釋金馬上出來（關越久越便宜，沒繳的罰單一起付）。昏倒送醫也會撤銷通緝。</p>`;
  }

  /** 收件匣上面的「用手機繳罰單」：有罰單才出現 */
  _fillFine(note = '') {
    const el = this.view;
    const life = this.game.life;
    const due = life.fines;
    const box = el.querySelector('.sms-fine');
    box.hidden = due <= 0 && !note;
    el.querySelector('.sms-fine-text').textContent = due > 0 ? `未繳罰單 ${formatMoney(due)}` : '';
    const button = el.querySelector('.sms-pay');
    button.hidden = due <= 0;
    button.textContent = `用手機繳罰單 ${formatMoney(due)}`;
    el.querySelector('.sms-fine-note').textContent = note || (life.spendable >= due ? '先扣現金，不夠的部分從銀行存款扣' : `錢不夠：現金加存款只有 ${formatMoney(life.spendable)}`);
  }

  /** 用手機繳罰單（和警察局、郵局、便利商店的「繳交罰單」一樣：先付現金，不夠從銀行扣） */
  _payFines() {
    const game = this.game;
    const paid = game.life.payFines();
    if (paid < 0) {
      game.audio?.chime?.('fail');
      this._fillFine(`錢不夠，罰單一共 ${formatMoney(game.life.fines)}（現金加存款 ${formatMoney(game.life.spendable)}）`);
      return;
    }
    if (paid === 0) return;
    game.audio?.chime?.('success');
    game.hud.showToast(`已經用手機繳清罰單 ${formatMoney(paid)}`, 2600);
    // 下一格 PoliceSystem 看到罰單變 0，會傳「罰單已經繳清」的簡訊（fill 會重畫收件匣）
    this.fill();
    this._fillFine(`已繳清 ${formatMoney(paid)}`);
  }

  /** Phone._fillHome 呼叫：「簡訊」圖示上的未讀數字 */
  badge(homeEl) {
    const icon = homeEl.querySelector('[data-app="sms"] .gophone-icon');
    if (!icon) return;
    const n = this.unread;
    let dot = icon.querySelector('.sms-badge');
    if (!n) {
      dot?.remove();
      return;
    }
    if (!dot) {
      dot = document.createElement('span');
      dot.className = 'sms-badge';
      icon.append(dot);
    }
    dot.textContent = n > 9 ? '9+' : String(n);
  }
}
