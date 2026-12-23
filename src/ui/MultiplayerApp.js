/**
 * [多人連線] GO Phone 的「多人連線」App：建立世界、輸入世界代碼加入、玩家名單、聊天、離開。
 */
const esc = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export class MultiplayerApp {
  constructor(phone) {
    this.phone = phone;
    this.game = phone.game;
    this.net = phone.game.multiplayer;
  }

  build() {
    const el = document.createElement('section');
    el.className = 'gophone-page gophone-net';
    el.innerHTML = `${this.phone._header('多人連線')}
      <div class="gophone-list net-body">
        <div class="net-off">
          <div class="net-card">
            <div class="net-label">你的名字（別人看到的）</div>
            <div class="net-row"><input class="net-input" data-field="name" maxlength="12" /><button type="button" class="gophone-btn" data-act="name">儲存</button></div>
          </div>
          <div class="net-card">
            <div class="net-title">🌏 建立世界</div>
            <p class="net-about">拿到一組世界代碼，給朋友輸入就能來你的世界。</p>
            <button type="button" class="gophone-btn is-primary" data-act="host">建立世界</button>
          </div>
          <div class="net-card">
            <div class="net-title">🔑 加入世界</div>
            <div class="net-row"><input class="net-input net-code" data-field="code" maxlength="6" placeholder="輸入 6 碼世界代碼" autocapitalize="characters" autocomplete="off" /><button type="button" class="gophone-btn is-primary" data-act="join">加入</button></div>
          </div>
          <p class="net-status"></p>
          <p class="net-foot">看得到彼此走路、開車、穿的衣服和手上的武器，武器打得到別的玩家（房主可以設定禁止武器）；走到朋友的車旁邊按 F 可以坐他的車；可以聊天，時間和天氣跟著房主（最多 6 人）。別人的車撞不到；路上的車流、行人、任務、錢還是各自的。房主離開世界就結束。有些行動網路不允許直接連線，連不上時換 Wi-Fi 試試。</p>
        </div>
        <div class="net-on" hidden>
          <div class="net-card net-world">
            <div class="net-label">世界代碼</div>
            <div class="net-codebig"></div>
            <div class="net-role"></div>
            <button type="button" class="gophone-btn" data-act="copy">複製代碼</button>
          </div>
          <div class="net-card">
            <div class="net-label">世界規則</div>
            <div class="net-row net-rule"><span class="net-rule-text"></span><button type="button" class="gophone-btn" data-act="weapons"></button></div>
          </div>
          <div class="net-card">
            <div class="net-label">在這個世界的人</div>
            <div class="net-players"></div>
          </div>
          <div class="net-card">
            <div class="net-label">聊天</div>
            <div class="net-chat"></div>
            <div class="net-row"><input class="net-input" data-field="say" maxlength="120" placeholder="打字…" /><button type="button" class="gophone-btn is-primary" data-act="say">送出</button></div>
          </div>
          <button type="button" class="gophone-btn net-leave" data-act="leave">離開世界</button>
        </div>
      </div>`;
    this.phone._wireBack(el);
    this.el = el;
    this.off = el.querySelector('.net-off');
    this.on = el.querySelector('.net-on');
    this.nameInput = el.querySelector('[data-field="name"]');
    this.codeInput = el.querySelector('[data-field="code"]');
    this.sayInput = el.querySelector('[data-field="say"]');
    this.statusEl = el.querySelector('.net-status');
    this.codeEl = el.querySelector('.net-codebig');
    this.roleEl = el.querySelector('.net-role');
    this.playersEl = el.querySelector('.net-players');
    this.chatEl = el.querySelector('.net-chat');
    this.leaveBtn = el.querySelector('[data-act="leave"]');
    this.ruleText = el.querySelector('.net-rule-text');
    this.ruleBtn = el.querySelector('[data-act="weapons"]');
    // 打字的時候，按鍵不要傳到遊戲（W、A、S、D、K…）
    for (const input of el.querySelectorAll('input')) {
      for (const type of ['keydown', 'keyup', 'keypress']) input.addEventListener(type, (event) => event.stopPropagation());
      input.addEventListener('pointerdown', (event) => event.stopPropagation());
    }
    this.codeInput.addEventListener('input', () => {
      this.codeInput.value = this.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    });
    this.codeInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') this._act('join');
    });
    this.sayInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') this._act('say');
    });
    this.nameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') this._act('name');
    });
    el.addEventListener('click', (event) => {
      const button = event.target.closest('[data-act]');
      if (button) this._act(button.dataset.act, button.dataset.id);
    });
    this.net.onChange = () => {
      if (this.phone.view === 'net') this.fill();
    };
    return el;
  }

  async _act(act, id) {
    const net = this.net;
    if (act === 'name') {
      net.setName(this.nameInput.value);
      this.game.hud.showToast(`名字改成 ${net.name}`, 1800);
    } else if (act === 'host') {
      await net.host();
    } else if (act === 'join') {
      await net.join(this.codeInput.value);
    } else if (act === 'say') {
      if (net.say(this.sayInput.value)) this.sayInput.value = '';
    } else if (act === 'copy') {
      try {
        await navigator.clipboard.writeText(net.code);
        this.game.hud.showToast('代碼複製好了', 1600);
      } catch {
        this.game.hud.showToast(`世界代碼：${net.code}`, 3000);
      }
    } else if (act === 'weapons') {
      net.setNoWeapons(!net.noWeapons);
    } else if (act === 'leave') {
      net.leave(net.role === 'host' ? '世界結束了' : '已經離開世界');
    } else if (act === 'nav') {
      if (net.navigateTo(id)) this.phone.close();
    }
    this.fill();
  }

  fill() {
    if (!this.el) return;
    const net = this.net;
    const on = net.connected;
    this.off.hidden = on;
    this.on.hidden = !on;
    if (document.activeElement !== this.nameInput) this.nameInput.value = net.name;
    this.statusEl.textContent = net.status;
    this.statusEl.hidden = !net.status;
    for (const button of this.off.querySelectorAll('[data-act="host"], [data-act="join"]')) button.disabled = net.busy;
    if (!on) return;
    this.codeEl.textContent = net.code;
    this.roleEl.textContent = net.role === 'host' ? '你是房主：把代碼給朋友，在他的 GO Phone →「多人連線」輸入。你離開世界就結束了。' : '你在朋友的世界裡（時間和天氣跟著房主）';
    this.leaveBtn.textContent = net.role === 'host' ? '結束這個世界' : '離開世界';
    this.ruleText.textContent = net.noWeapons ? '🚫 禁止武器（誰都不能拿出武器）' : '🔫 可以用武器';
    this.ruleBtn.hidden = net.role !== 'host'; // 只有房主可以改
    this.ruleBtn.textContent = net.noWeapons ? '允許武器' : '禁止武器';
    const rows = [`<div class="net-player"><span>👤 ${esc(net.name)}（你${net.role === 'host' ? '・房主' : ''}）</span></div>`];
    for (const p of net.players.values()) {
      rows.push(`<div class="net-player"><span>🧍 ${esc(p.name)}</span><button type="button" class="gophone-btn" data-act="nav" data-id="${esc(p.id)}">導航過去</button></div>`);
    }
    if (!net.players.size) rows.push('<div class="net-empty">還沒有別人，把代碼給朋友吧</div>');
    this.playersEl.innerHTML = rows.join('');
    this.chatEl.innerHTML = net.chat.length
      ? net.chat.map((m) => (m.system ? `<div class="net-msg is-system">${esc(m.text)}</div>` : `<div class="net-msg${m.mine ? ' is-mine' : ''}"><b>${esc(m.name)}</b>${esc(m.text)}</div>`)).join('')
      : '<div class="net-empty">還沒有訊息</div>';
    this.chatEl.scrollTop = this.chatEl.scrollHeight;
  }
}
