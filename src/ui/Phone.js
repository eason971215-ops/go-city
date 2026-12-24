import { PerspectiveCamera, Vector2, Vector3 } from 'three';
import { formatDistance } from '../game/Navigation.js';
import './phone.css';
import { CasinoApp } from './CasinoApp.js'; // [娛樂場] 拉霸機、21 點、輪盤、百家樂、骰寶（有警語和說明書）
import { BusApp } from './BusApp.js'; // [公車到站]
import { FestivalApp } from '../game/Festivals.js'; // [節日活動]
import { MultiplayerApp } from './MultiplayerApp.js'; // [多人連線]
import { GalleryApp } from './CameraApp.js'; // [相機] 相簿

/**
 * [手機] GO Phone：遊戲裡的手機（按 K，觸控模式右上角「手機」）。
 *
 * 外型只參考現在大螢幕手機的比例：細邊框、螢幕頂部的藥丸形挖孔、背面三顆鏡頭（路人和玩家手上的 3D 手機）。
 * 名稱、圖示、桌布、介面都是 GO CITY 原創的。
 *
 * - 打開時世界照樣在動（車流、路人），但角色不吃按鍵；開車時車子自動煞停（Game.js 的 _busy）。
 *   開車要先停下來（時速 10 公里以下）才能拿手機，和打工選單（J）一樣。
 * - App：打工（和 J 選單同一份清單、同樣的動作）、GO 短片（遊戲裡即時產生的影片：即時鏡頭、程式畫的動畫）、
 *   地圖（小地圖：拖曳、縮放、點一下導航；也可以打開全螢幕地圖）、電話（通訊錄、撥號；還沒有多人連線，所以不會撥出）、
 *   兌換碼、設定。
 * - K、Esc、點手機外面：收起手機；Backspace：回主畫面。
 */

const OPEN_SPEED = 3; // 車速超過這個（公尺／秒）不能拿手機（和打工選單一樣）
const FEED_FPS = 15; // 即時鏡頭每秒畫幾張（畫面要多畫一次城市，不要太多）
const FEED_WIDTH = 360; // 即時鏡頭最多借用畫面多寬（CSS 像素；照手機螢幕上的大小畫，不會糊）
const ANIM_FPS = 30;
const MAP_ZOOM = [0.6, 4]; // 手機地圖：每公尺幾個 CSS 像素
const MAP_ZOOM_FAR = 0.004; // [北台灣] 可以縮小到看得到整個北台灣

const APPS = [
  { id: 'jobs', name: '打工', glyph: '💼', bg: 'linear-gradient(150deg, #ffb347, #ff6a3d)' },
  { id: 'videos', name: 'GO 短片', glyph: '▶', bg: 'linear-gradient(150deg, #ff4f8b, #7b3fe4)' },
  { id: 'map', name: '地圖', glyph: '🧭', bg: 'linear-gradient(150deg, #3fd18b, #1b8ee6)' },
  { id: 'bus', name: '公車捷運', glyph: '🚏', bg: 'linear-gradient(150deg, #4fd1c5, #1f7ae0)' }, // [公車到站] 最近的公車站牌、捷運站，公車幾秒到
  { id: 'phone', name: '電話', glyph: '📞', bg: 'linear-gradient(150deg, #5ee07a, #1fa64a)' },
  { id: 'sms', name: '簡訊', glyph: '💬', bg: 'linear-gradient(150deg, #6fd3ff, #2f6bff)' }, // [警察] 警察局的罰單、通緝簡訊
  { id: 'camera', name: '相機', glyph: '📷', bg: 'linear-gradient(150deg, #5c6b80, #222a36)' }, // [相機] 拍照、錄影
  { id: 'gallery', name: '相簿', glyph: '🖼', bg: 'linear-gradient(150deg, #ffcf5c, #ff6f61)' }, // [相機]
  { id: 'flashlight', name: '手電筒', glyph: '🔦', bg: 'linear-gradient(150deg, #48506a, #12151f)' }, // [相機] 走路時也可以按 L
  { id: 'net', name: '多人連線', glyph: '🌏', bg: 'linear-gradient(150deg, #5ad0ff, #2a52d8)' }, // [多人連線] 建立世界、輸入代碼加入
  { id: 'events', name: '活動', glyph: '🎆', bg: 'linear-gradient(150deg, #ff7ab6, #6a3df0)' }, // [節日活動] 跨年煙火
  { id: 'shop', name: 'GO 購物', glyph: '🛒', bg: 'linear-gradient(150deg, #5be3a0, #1f9d63)' }, // [網購] 吃的、用品、武器、車、房子送到家
  { id: 'items', name: '我的東西', glyph: '🎒', bg: 'linear-gradient(150deg, #b58cff, #6a4bd8)' }, // [我的東西]
  { id: 'casino', name: 'GO 娛樂場', glyph: '🎲', bg: 'linear-gradient(150deg, #ff5f6d, #8e2de2)' }, // [娛樂場] 遊戲裡的假錢；作者不支持賭博
  { id: 'redeem', name: '兌換碼', glyph: '🎁', bg: 'linear-gradient(150deg, #ffd84d, #f08a1c)' },
  { id: 'settings', name: '設定', glyph: '⚙', bg: 'linear-gradient(150deg, #9aa6b8, #59647a)' },
];

// 通訊錄（虛構的人物）。之後有多人連線時，線上的朋友會加在最上面。
const CONTACTS = [
  { name: '媽媽', note: '家人', number: '0900-118-520' },
  { name: '阿凱', note: '大學同學', number: '0911-204-377' },
  { name: '小林', note: '外送站站長', number: '0922-835-016' },
  { name: '計程車行 調度台', note: '打工', number: '02-2700-1688' },
  { name: '陳先生', note: '房東', number: '0933-641-205' },
  { name: 'GO 汽車行', note: '車行', number: '02-2758-9900' },
];

// GO 短片：每一支都是遊戲裡即時產生的（不是網路上的影片）
const CLIPS = [
  { id: 'drone', live: true, title: '空拍：你附近的城市', author: '@gocity_sky', text: '無人機在你頭上繞圈，路上的車和行人都是現在的樣子。' },
  { id: 'fireworks', title: '城市夜空煙火秀', author: '@go_fireworks', text: '程式畫的煙火，每一發的顏色和位置都是隨機的。' },
  { id: 'follow', live: true, title: '跟拍：路上的一台車', author: '@gocity_road', text: '隨機挑一台正在跑的車跟在後面，紅綠燈、塞車都是真的。' },
  { id: 'weather', title: 'GO CITY 氣象台', author: '@gocity_weather', text: '遊戲裡現在的時間和天氣。' },
  { id: 'cat', title: '方塊貓跳箱子', author: '@box_cat', text: '程式畫的方塊貓，今天也很努力地跳。' },
  { id: 'stats', title: '你的 GO CITY 成績單', author: '@gocity_bank', text: '你的存檔裡的現金、存款和打工次數。' },
];

/** 手指移出元件也繼續收到移動、放開（假的或已經放開的指標會丟錯：忽略） */
function capture(el, pointerId) {
  try {
    el.setPointerCapture?.(pointerId);
  } catch {
    // 沒關係：只是收不到元件外面的移動
  }
}

const _v = new Vector3();
const _size = new Vector2();

export class Phone {
  constructor(game) {
    this.game = game;
    this.view = 'home';
    this._clip = 0;
    this._liked = new Set();
    this._feedTimer = 0;
    this._animTimer = 0;
    this._statusTimer = 0;
    this._resumeTimer = 0;
    this._hold = 0;
    this._feedCam = new PerspectiveCamera(55, 9 / 16, 0.5, 4000);
    this._feedCar = null;
    this._feedDir = { x: 0, z: -1 };
    this._clipTime = 0;
    this._clipState = null;
    this._map = { cx: 0, cz: 0, zoom: 1.6, follow: true, pick: null, dirty: true, timer: 0 };
    this._dial = '';

    this._build();
    this._onKey = this._onKey.bind(this);
    window.addEventListener('resize', () => this.isOpen && this._layout());
  }

  get isOpen() {
    return !this.root.hidden;
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  /** 拿出手機；不能拿的時候（開車太快、選單開著…）顯示原因，回傳 false */
  open() {
    const game = this.game;
    if (this.isOpen) return true;
    if (game.mode === 'driving' && Math.abs(game.vehicle?.forwardSpeed ?? 0) > OPEN_SPEED) {
      game.hud.showToast('開車時不能滑手機！先停下來再按 K', 2400);
      return false;
    }
    if (game.menu?.isOpen || game.bigMap?.isOpen || game._wasted || game._transition) return false;
    this.root.hidden = false;
    this._layout();
    this._show('home');
    game.touch?.releaseAll(); // [手機觸控] 搖桿、按鈕先放開
    if (game.input.isLocked) game.input.releaseLock(); // 放開滑鼠才能點手機（遊戲照樣在跑，見 Game.js 的 onLockChange）
    window.addEventListener('keydown', this._onKey, true);
    this._justOpened = true; // 同一格的 K 不要又把手機收起來
    this._openedAt = performance.now();
    game.audio?.chime('toggle');
    return true;
  }

  /** 收起手機。resume：要不要接著玩（重新鎖定滑鼠）；換成別的畫面（全螢幕地圖、兌換碼）時是 false */
  close({ resume = true } = {}) {
    if (!this.isOpen) return;
    this.root.hidden = true;
    this._hideNotice();
    this.casino?.leave(); // [娛樂場] 收起手機：轉到一半的馬上開出結果
    window.removeEventListener('keydown', this._onKey, true);
    const game = this.game;
    if (!resume || !game.playing) return;
    const input = game.input;
    if (input.dragLook || input.isLocked) return;
    // 按 Esc 不算「使用者操作」，瀏覽器不讓程式鎖定滑鼠：改成顯示暫停畫面，點一下就繼續（和全螢幕地圖一樣）
    if (navigator.userActivation?.isActive === false) {
      game._setPlaying(false);
      return;
    }
    game._lastUnlockTime = performance.now(); // 鎖定失敗時只提示「等一秒」，不要換成拖曳模式
    input.requestLock();
    clearTimeout(this._resumeTimer);
    this._resumeTimer = setTimeout(() => {
      if (game.playing && !this.isOpen && !input.isLocked && !input.dragLook) game._setPlaying(false);
    }, 800);
  }

  // ---------- 畫面 ----------

  _build() {
    const root = document.createElement('div');
    root.className = 'gophone';
    root.hidden = true;
    root.innerHTML = `
      <div class="gophone-device" role="dialog" aria-modal="true" aria-label="GO Phone 手機">
        <span class="gophone-side gophone-side-l1"></span><span class="gophone-side gophone-side-l2"></span>
        <span class="gophone-side gophone-side-l3"></span><span class="gophone-side gophone-side-r1"></span>
        <div class="gophone-screen">
          <div class="gophone-status">
            <span class="gophone-time">--:--</span>
            <span class="gophone-island" aria-hidden="true"></span>
            <span class="gophone-signal">GO 電信 <i></i><i></i><i></i><i></i></span>
          </div>
          <div class="gophone-views"></div>
          <div class="gophone-notice" hidden></div>
          <button class="gophone-homebar" type="button" aria-label="回主畫面"></button>
        </div>
      </div>`;
    (document.getElementById('app') ?? document.body).append(root);
    this.root = root;
    this.device = root.querySelector('.gophone-device');
    this.screen = root.querySelector('.gophone-screen');
    this.timeEl = root.querySelector('.gophone-time');
    this.viewsEl = root.querySelector('.gophone-views');
    this.noticeEl = root.querySelector('.gophone-notice');

    root.addEventListener('pointerdown', (event) => {
      if (event.target === root) this.close(); // 點手機外面：收起來
    });
    root.querySelector('.gophone-homebar').addEventListener('click', () => {
      if (this.view === 'home') this.close();
      else this._show('home');
    });

    this.views = {};
    this.views.home = this._buildHome();
    this.views.jobs = this._buildJobs();
    this.views.videos = this._buildVideos();
    this.views.map = this._buildMap();
    this.views.phone = this._buildCalls();
    this.casino = new CasinoApp(this); // [娛樂場]
    this.views.casino = this.casino.build();
    this.busApp = new BusApp(this); // [公車到站]
    this.views.bus = this.busApp.build();
    this.festivalApp = new FestivalApp(this); // [節日活動]
    this.views.events = this.festivalApp.build();
    this.galleryApp = new GalleryApp(this); // [相機]
    if (this.game.multiplayer) {
      this.netApp = new MultiplayerApp(this); // [多人連線]
      this.views.net = this.netApp.build();
    }
    this.views.gallery = this.galleryApp.build();
    if (this.game.messages) this.views.sms = this.game.messages.buildView(this); // [警察]
    for (const [id, el] of Object.entries(this.views)) {
      el.dataset.view = id;
      el.hidden = true;
      this.viewsEl.append(el);
    }
  }

  /** 手機的大小：大螢幕手機的比例（高 ≈ 寬 × 2.1），放得進視窗就好；文字跟著手機大小縮放 */
  _layout() {
    // 橫的手機（畫面很矮）：直的手機會太窄看不清楚，改成把手機橫著拿
    const landscape = window.innerHeight < 520 && window.innerWidth > window.innerHeight * 1.3;
    let h;
    let w;
    let font;
    if (landscape) {
      h = Math.min(window.innerHeight * 0.94, 480);
      w = Math.min(h * 2.1, window.innerWidth * 0.96);
      font = Math.max(9, h / 26);
    } else {
      h = Math.min(window.innerHeight * 0.92, 800);
      w = h / 2.1;
      if (w > window.innerWidth * 0.94) {
        w = window.innerWidth * 0.94;
        h = w * 2.1;
      }
      font = Math.max(9, h / 50);
    }
    this.device.classList.toggle('is-landscape', landscape);
    this.device.style.width = `${Math.round(w)}px`;
    this.device.style.height = `${Math.round(h)}px`;
    this.device.style.fontSize = `${font.toFixed(2)}px`;
    this._map.dirty = true;
    this._sizeCanvas(this.videoCanvas);
    this._sizeCanvas(this.mapCanvas);
  }

  _sizeCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
  }

  _show(view) {
    this.view = view;
    for (const [id, el] of Object.entries(this.views)) el.hidden = id !== view;
    this._hideNotice();
    this.screen.classList.toggle('is-dark', view === 'videos');
    if (view === 'home') this._fillHome();
    if (view === 'jobs') this._fillJobs();
    if (view === 'videos') {
      this._sizeCanvas(this.videoCanvas);
      this._enterClip(this._clip, 0);
    }
    if (view === 'map') {
      this._sizeCanvas(this.mapCanvas);
      this._map.follow = true;
      this._map.pick = null;
      this._map.dirty = true;
      this._fillMapBar();
      this._regionMap()?.loadRoads().then(() => (this._map.dirty = true)); // [北台灣] 主要道路：第一次打開才下載
    }
    if (view === 'phone') this._showCallTab('contacts');
    if (view === 'casino') this.casino.fill(); // [娛樂場]
    else this.casino?.leave(); // [娛樂場] 離開 App：轉到一半的馬上開出結果
    if (view === 'bus') this.busApp.fill(); // [公車到站]
    if (view === 'events') this.festivalApp.fill(); // [節日活動]
    if (view === 'gallery') this.galleryApp.fill(); // [相機]
    if (view === 'net') this.netApp?.fill(); // [多人連線]
    if (view === 'sms') this.game.messages?.fill(); // [警察]
    this._updateStatus();
  }

  _header(title, extra = '') {
    return `<header class="gophone-head"><button type="button" class="gophone-back">‹ 主畫面</button><h2>${title}</h2>${extra}</header>`;
  }

  _wireBack(el) {
    el.querySelector('.gophone-back').addEventListener('click', () => this._show('home'));
  }

  // ---------- 主畫面 ----------

  _buildHome() {
    const el = document.createElement('section');
    el.className = 'gophone-home';
    el.innerHTML = `
      <div class="gophone-widget">
        <div class="gophone-widget-time">--:--</div>
        <div class="gophone-widget-line"></div>
        <div class="gophone-widget-cash"></div>
      </div>
      <div class="gophone-grid">
        ${APPS.map((app) => `
          <button type="button" class="gophone-app" data-app="${app.id}">
            <span class="gophone-icon" style="background:${app.bg}">${app.glyph}</span>
            <span class="gophone-app-name">${app.name}</span>
          </button>`).join('')}
      </div>
      <p class="gophone-hint"></p>`;
    el.addEventListener('click', (event) => {
      // [手機觸控] 剛打開手機的那一下不算：手指按「手機」按鈕放開時，常常剛好落在手機畫面的圖示上（公車捷運）
      if (performance.now() - (this._openedAt ?? 0) < 450) return;
      const button = event.target.closest('.gophone-app');
      if (button) this._launch(button.dataset.app);
    });
    this.homeEl = el;
    return el;
  }

  _fillHome() {
    const game = this.game;
    const el = this.homeEl;
    el.querySelector('.gophone-widget-time').textContent = game.dayNight.label;
    const temp = game.weather.temperature?.(game.dayNight.hour);
    const tempText = Number.isFinite(temp) ? `・${Math.round(temp)}°C` : '';
    el.querySelector('.gophone-widget-line').textContent = `第 ${game.day + 1} 天・${game.weather.label}${tempText}${game.weather.isLive ? '（台北現在）' : ''}`;
    const touch = document.getElementById('app')?.classList.contains('is-touch');
    el.querySelector('.gophone-hint').textContent = touch ? 'GO Phone ・ 點下面的橫條或手機外面收起來' : 'GO Phone ・ K 或 Esc 收起手機';
    el.querySelector('.gophone-widget-cash').textContent = `現金 $${Math.round(game.life.cash).toLocaleString('en-US')}`;
    game.messages?.badge(el); // [警察] 簡訊的未讀數字
  }

  _launch(id) {
    const game = this.game;
    if (id === 'shop') {
      // [網購]
      this.close();
      if (!game.onlineShop?.open()) game.hud.showToast('現在不能網購', 1800);
      return;
    }
    if (id === 'items') {
      this.close();
      if (!game.belongings?.open()) game.hud.showToast('現在不能拿東西', 1800);
      return;
    }
    if (id === 'camera') {
      // [相機] 收起手機，整個畫面變成取景框
      this.close();
      game.cameraMode?.open();
      return;
    }
    if (id === 'flashlight') {
      game.flashlight?.toggle();
      this._fillHome();
      return;
    }
    if (id === 'redeem') {
      this.close({ resume: false });
      game.redeem.open();
      return;
    }
    if (id === 'settings') {
      this.close({ resume: false });
      game.settings.open();
      return;
    }
    this._show(id);
  }

  // ---------- 打工 ----------

  _buildJobs() {
    const el = document.createElement('section');
    el.className = 'gophone-page';
    el.innerHTML = `${this._header('打工')}<p class="gophone-sub"></p><div class="gophone-list"></div>`;
    this._wireBack(el);
    this.jobsSub = el.querySelector('.gophone-sub');
    this.jobsList = el.querySelector('.gophone-list');
    this.jobsList.addEventListener('click', (event) => {
      const row = event.target.closest('.gophone-row');
      if (!row || row.disabled) return;
      const item = this._jobItems?.[Number(row.dataset.index)];
      if (!item || item.disabled) return;
      this.close(); // 先收起手機（工作的提示、導航才看得到）
      item.action?.();
    });
    return el;
  }

  /** 和打工選單（J）同一份清單：JobSystem.openMenu 的三種情況 */
  _jobsMenu() {
    const jobs = this.game.jobs;
    if (!jobs) return { subtitle: '打工只有信義區（真實地圖）才有；這裡可以走進 $、★ 光柱接任務。', items: [] };
    if (!jobs._ready && !jobs._init()) return { subtitle: '打工系統還在準備中，等一下再打開。', items: [] };
    const game = this.game;
    const p = jobs._readStatus({ ...game._worldPosition(), driving: game.mode === 'driving' });
    if (jobs.active) return { subtitle: `目前：${jobs.active.title}・${jobs.active.statusText(p)}`, items: jobs._activeItems(p) };
    if (jobs.missions?.active) {
      const name = jobs.missions.active.type === 'race' ? '街頭競速' : '送貨任務';
      return {
        subtitle: `目前：${name}（做完或放棄之後才能接別的工作）`,
        items: [{ label: '放棄任務', detail: `目前的「${name}」不做了（不會拿到獎金）`, action: () => jobs.missions.abandon() }],
      };
    }
    const shift = jobs.shift;
    return {
      subtitle: shift.jobs > 0 ? `這次打工賺了 $${shift.earned.toLocaleString('en-US')}（完成 ${shift.jobs} 份）` : '選一份工作，做完就拿現金。',
      items: jobs._jobItems(p),
    };
  }

  _fillJobs() {
    const { subtitle, items } = this._jobsMenu();
    this._jobItems = items;
    this.jobsSub.textContent = subtitle;
    this.jobsList.replaceChildren(
      ...items.map((item, index) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'gophone-row';
        row.dataset.index = String(index);
        row.disabled = !!item.disabled;
        row.innerHTML = `<span class="gophone-row-main"><b></b><small></small></span><span class="gophone-row-note"></span>`;
        row.querySelector('b').textContent = item.label;
        row.querySelector('small').textContent = item.detail ?? '';
        row.querySelector('.gophone-row-note').textContent = item.note ?? item.price ?? '';
        return row;
      }),
    );
  }

  // ---------- GO 短片 ----------

  _buildVideos() {
    const el = document.createElement('section');
    el.className = 'gophone-videos';
    el.innerHTML = `
      <div class="gophone-video-stage"><canvas class="gophone-video-canvas"></canvas></div>
      <button type="button" class="gophone-back gophone-video-back">‹</button>
      <div class="gophone-video-badge"></div>
      <div class="gophone-video-side">
        <button type="button" class="gophone-like" aria-label="喜歡">♥<small>喜歡</small></button>
        <span class="gophone-video-count"></span>
      </div>
      <div class="gophone-video-info"><b></b><span></span><p></p></div>
      <div class="gophone-video-tip">上下滑動換下一支</div>`;
    el.querySelector('.gophone-video-back').addEventListener('click', () => this._show('home'));
    this.videoCanvas = el.querySelector('canvas');
    this.videoStage = el.querySelector('.gophone-video-stage');
    this.videoBadge = el.querySelector('.gophone-video-badge');
    this.videoInfo = el.querySelector('.gophone-video-info');
    this.videoCount = el.querySelector('.gophone-video-count');
    this.likeButton = el.querySelector('.gophone-like');
    this.likeButton.addEventListener('click', () => {
      const id = CLIPS[this._clip].id;
      if (this._liked.has(id)) this._liked.delete(id);
      else this._liked.add(id);
      this._fillClipInfo();
    });

    // 上下滑：手指或滑鼠拖曳、滑鼠滾輪
    let drag = null;
    this.videoStage.addEventListener('pointerdown', (event) => {
      drag = { id: event.pointerId, y: event.clientY };
      capture(this.videoStage, event.pointerId);
    });
    const end = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      const dy = event.clientY - drag.y;
      drag = null;
      const limit = this.videoStage.clientHeight * 0.12;
      if (dy < -limit) this._nextClip(1);
      else if (dy > limit) this._nextClip(-1);
    };
    this.videoStage.addEventListener('pointerup', end);
    this.videoStage.addEventListener('pointercancel', () => (drag = null));
    let wheelAt = 0;
    el.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const now = performance.now();
        if (now - wheelAt < 450 || Math.abs(event.deltaY) < 8) return;
        wheelAt = now;
        this._nextClip(event.deltaY > 0 ? 1 : -1);
      },
      { passive: false },
    );
    return el;
  }

  _nextClip(step) {
    const next = (this._clip + step + CLIPS.length) % CLIPS.length;
    this._enterClip(next, step);
  }

  _enterClip(index, step) {
    this._clip = index;
    this._clipTime = 0;
    this._clipState = null;
    this._feedTimer = 1; // 即時鏡頭：馬上畫第一張
    this._feedCar = null;
    const stage = this.videoStage;
    stage.classList.remove('is-up', 'is-down');
    if (step) {
      void stage.offsetWidth; // 重新播放滑動的動畫
      stage.classList.add(step > 0 ? 'is-up' : 'is-down');
    }
    const ctx = this.videoCanvas.getContext('2d');
    ctx.fillStyle = '#05060a';
    ctx.fillRect(0, 0, this.videoCanvas.width, this.videoCanvas.height);
    this._fillClipInfo();
    this._drawClip(0);
  }

  _fillClipInfo() {
    const clip = CLIPS[this._clip];
    this.videoBadge.textContent = clip.live ? '● 遊戲內影片・即時鏡頭' : '遊戲內影片・程式動畫';
    this.videoBadge.classList.toggle('is-live', !!clip.live);
    this.videoInfo.querySelector('b').textContent = clip.author;
    this.videoInfo.querySelector('span').textContent = clip.title;
    this.videoInfo.querySelector('p').textContent = clip.text;
    this.videoCount.textContent = `${this._clip + 1} / ${CLIPS.length}`;
    const liked = this._liked.has(clip.id);
    this.likeButton.classList.toggle('is-liked', liked);
    this.likeButton.querySelector('small').textContent = liked ? '已喜歡' : '喜歡';
  }

  /** 程式動畫：每格畫一次（即時鏡頭在 renderFeed 裡畫） */
  _drawClip(dt) {
    const clip = CLIPS[this._clip];
    const canvas = this.videoCanvas;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    if (w < 2 || h < 2) return;
    this._clipTime += dt;
    const t = this._clipTime;
    if (clip.live) {
      if (this.game.interiors?.active) {
        ctx.fillStyle = '#0b0d14';
        ctx.fillRect(0, 0, w, h);
        this._centerText(ctx, w, h, ['在室內收不到即時鏡頭', '走到外面再看，或往上滑看別支']);
      }
      return;
    }
    if (clip.id === 'fireworks') this._drawFireworks(ctx, w, h, t, dt);
    else if (clip.id === 'weather') this._drawWeather(ctx, w, h, t);
    else if (clip.id === 'cat') this._drawCat(ctx, w, h, t);
    else if (clip.id === 'stats') this._drawStats(ctx, w, h, t);
  }

  _centerText(ctx, w, h, lines) {
    ctx.fillStyle = 'rgba(255,255,255,0.86)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    lines.forEach((line, i) => {
      ctx.font = `${i === 0 ? 700 : 400} ${Math.round(w * (i === 0 ? 0.062 : 0.045))}px "Segoe UI", "Microsoft JhengHei", sans-serif`;
      ctx.fillText(line, w / 2, h * 0.46 + i * w * 0.09);
    });
  }

  /** 城市剪影（每支影片固定一組，用簡單的亂數產生） */
  _skyline(w, h, seed) {
    let s = seed;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const list = [];
    let x = -w * 0.05;
    while (x < w * 1.05) {
      const bw = w * (0.07 + rnd() * 0.1);
      const bh = h * (0.12 + rnd() * 0.3);
      const windows = [];
      for (let wy = h - bh + h * 0.02; wy < h - h * 0.02; wy += h * 0.025) {
        for (let wx = x + bw * 0.15; wx < x + bw * 0.85; wx += bw * 0.22) if (rnd() < 0.35) windows.push([wx, wy]);
      }
      list.push({ x, w: bw, h: bh, windows });
      x += bw + w * 0.005;
    }
    return list;
  }

  _drawSkyline(ctx, w, h, list, body, lit) {
    for (const b of list) {
      ctx.fillStyle = body;
      ctx.fillRect(b.x, h - b.h, b.w, b.h);
      if (!lit) continue;
      ctx.fillStyle = lit;
      for (const [x, y] of b.windows) ctx.fillRect(x, y, w * 0.012, h * 0.01);
    }
  }

  _drawFireworks(ctx, w, h, t, dt) {
    const st = (this._clipState ??= { sky: this._skyline(w, h, 4242), rockets: [], sparks: [], next: 0 });
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#050816');
    g.addColorStop(1, '#1a1440');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    st.next -= dt;
    if (st.next <= 0) {
      st.next = 0.55 + Math.random() * 0.7;
      st.rockets.push({ x: w * (0.15 + Math.random() * 0.7), y: h, vy: -h * (0.75 + Math.random() * 0.25), top: h * (0.15 + Math.random() * 0.3), hue: Math.floor(Math.random() * 360) });
    }
    ctx.fillStyle = '#ffe9b0';
    for (const r of st.rockets) {
      r.y += r.vy * dt;
      ctx.fillRect(r.x - w * 0.004, r.y, w * 0.008, h * 0.02);
      if (r.y <= r.top) {
        r.done = true;
        const n = 46;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          const sp = w * (0.25 + Math.random() * 0.12);
          st.sparks.push({ x: r.x, y: r.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1.4 + Math.random() * 0.5, age: 0, hue: r.hue + Math.random() * 40 });
        }
      }
    }
    st.rockets = st.rockets.filter((r) => !r.done);
    ctx.globalCompositeOperation = 'lighter';
    for (const s of st.sparks) {
      s.age += dt;
      s.vy += h * 0.18 * dt;
      s.vx *= 1 - 0.9 * dt;
      s.vy *= 1 - 0.9 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      const a = Math.max(0, 1 - s.age / s.life);
      ctx.fillStyle = `hsla(${s.hue}, 95%, 65%, ${a})`;
      ctx.beginPath();
      ctx.arc(s.x, s.y, w * 0.008 * (0.5 + a), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
    st.sparks = st.sparks.filter((s) => s.age < s.life);
    this._drawSkyline(ctx, w, h, st.sky, '#0a0b18', 'rgba(255, 214, 120, 0.8)');
  }

  _drawWeather(ctx, w, h, t) {
    const game = this.game;
    const hour = game.dayNight.hour;
    const night = hour < 6 || hour >= 18.5;
    const overcast = game.weather.overcast ?? 0;
    const rain = game.weather.rain ?? 0;
    const st = (this._clipState ??= { sky: this._skyline(w, h, 777), drops: Array.from({ length: 120 }, () => [Math.random(), Math.random()]) });
    const g = ctx.createLinearGradient(0, 0, 0, h);
    const top = night ? '#0a1330' : overcast > 0.5 ? '#6f7c8f' : '#3f8fe0';
    const bottom = night ? '#243a6b' : overcast > 0.5 ? '#aab4c2' : '#a9d6ff';
    g.addColorStop(0, top);
    g.addColorStop(1, bottom);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // 太陽或月亮
    const cx = w * 0.72;
    const cy = h * 0.24 + Math.sin(t * 0.8) * h * 0.008;
    ctx.fillStyle = night ? '#f2f0d8' : '#ffd23f';
    ctx.globalAlpha = 1 - overcast * 0.7;
    ctx.beginPath();
    ctx.arc(cx, cy, w * 0.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    // 雲
    const clouds = 2 + Math.round(overcast * 4);
    for (let i = 0; i < clouds; i++) {
      const x = ((i * 0.37 + t * 0.02 * (1 + i * 0.2)) % 1.4) * w - w * 0.2;
      const y = h * (0.16 + i * 0.05);
      ctx.fillStyle = overcast > 0.5 ? 'rgba(200,205,215,0.9)' : 'rgba(255,255,255,0.92)';
      for (const [dx, dy, r] of [[0, 0, 0.09], [0.08, -0.02, 0.07], [-0.08, 0.01, 0.06], [0.15, 0.01, 0.05]]) {
        ctx.beginPath();
        ctx.arc(x + dx * w, y + dy * w, r * w, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    this._drawSkyline(ctx, w, h, st.sky, night ? '#121a30' : '#3b4a62', night ? 'rgba(255, 214, 120, 0.85)' : null);
    // 雨
    if (rain > 0.02) {
      ctx.strokeStyle = 'rgba(200, 225, 255, 0.6)';
      ctx.lineWidth = w * 0.004;
      ctx.beginPath();
      const count = Math.round(st.drops.length * Math.min(1, rain * 1.4));
      for (let i = 0; i < count; i++) {
        const [rx, ry] = st.drops[i];
        const x = rx * w;
        const y = ((ry + t * 1.6) % 1) * h;
        ctx.moveTo(x, y);
        ctx.lineTo(x - w * 0.012, y + h * 0.03);
      }
      ctx.stroke();
    }
    // 文字
    const temp = game.weather.temperature?.(hour);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(0, h * 0.5, w, h * 0.2);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `800 ${Math.round(w * 0.16)}px "Segoe UI", sans-serif`;
    ctx.fillText(game.dayNight.label, w / 2, h * 0.565);
    ctx.font = `700 ${Math.round(w * 0.07)}px "Segoe UI", "Microsoft JhengHei", sans-serif`;
    ctx.fillText(`${game.weather.label}${Number.isFinite(temp) ? `　${Math.round(temp)}°C` : ''}`, w / 2, h * 0.645);
    ctx.font = `400 ${Math.round(w * 0.042)}px "Segoe UI", "Microsoft JhengHei", sans-serif`;
    ctx.fillText(game.weather.isLive ? '跟著台北現在的天氣（Y 可以切換）' : '遊戲裡的天氣（按 Y 跟著台北現在）', w / 2, h * 0.69);
  }

  _drawCat(ctx, w, h, t) {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#ffe7c2');
    g.addColorStop(1, '#ffc58a');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const floor = h * 0.72;
    ctx.fillStyle = '#d9925a';
    ctx.fillRect(0, floor, w, h - floor);
    // 三個箱子，貓每 1.6 秒跳到下一個
    const boxes = [0.2, 0.5, 0.8].map((x, i) => ({ x: x * w, top: floor - h * (0.08 + i * 0.06) }));
    for (const b of boxes) {
      ctx.fillStyle = '#b8743f';
      ctx.fillRect(b.x - w * 0.11, b.top, w * 0.22, floor - b.top);
      ctx.strokeStyle = '#8a5229';
      ctx.lineWidth = w * 0.006;
      ctx.strokeRect(b.x - w * 0.11, b.top, w * 0.22, floor - b.top);
      ctx.beginPath();
      ctx.moveTo(b.x, b.top);
      ctx.lineTo(b.x, b.top + h * 0.03);
      ctx.stroke();
    }
    const period = 1.6;
    const step = Math.floor(t / period);
    const f = (t % period) / period;
    const order = [0, 1, 2, 1];
    const from = boxes[order[step % 4]];
    const to = boxes[order[(step + 1) % 4]];
    const jump = Math.min(1, Math.max(0, (f - 0.35) / 0.5)); // 先蹲一下再跳
    const x = from.x + (to.x - from.x) * jump;
    const base = from.top + (to.top - from.top) * jump;
    const y = base - Math.sin(jump * Math.PI) * h * 0.16;
    const squash = f < 0.35 ? 1 - Math.sin((f / 0.35) * Math.PI) * 0.18 : 1;
    const dir = to.x >= from.x ? 1 : -1;
    const s = w * 0.07;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(dir, squash);
    ctx.fillStyle = '#3a3a44';
    ctx.fillRect(-s * 1.1, -s * 1.1, s * 2.2, s * 1.1); // 身體
    ctx.fillRect(s * 0.6, -s * 2.0, s * 1.2, s * 1.0); // 頭
    ctx.beginPath(); // 耳朵
    ctx.moveTo(s * 0.65, -s * 2.0);
    ctx.lineTo(s * 0.85, -s * 2.45);
    ctx.lineTo(s * 1.05, -s * 2.0);
    ctx.moveTo(s * 1.35, -s * 2.0);
    ctx.lineTo(s * 1.55, -s * 2.45);
    ctx.lineTo(s * 1.75, -s * 2.0);
    ctx.fill();
    ctx.strokeStyle = '#3a3a44'; // 尾巴
    ctx.lineWidth = s * 0.3;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-s * 1.05, -s * 0.9);
    ctx.quadraticCurveTo(-s * 1.9, -s * 1.4 + Math.sin(t * 6) * s * 0.4, -s * 1.6, -s * 2.1);
    ctx.stroke();
    ctx.fillStyle = '#ffd84d'; // 眼睛
    ctx.fillRect(s * 0.95, -s * 1.65, s * 0.18, s * 0.22);
    ctx.fillRect(s * 1.4, -s * 1.65, s * 0.18, s * 0.22);
    ctx.restore();
    ctx.fillStyle = '#5a3416';
    ctx.textAlign = 'center';
    ctx.font = `800 ${Math.round(w * 0.075)}px "Segoe UI", "Microsoft JhengHei", sans-serif`;
    ctx.fillText(`第 ${step + 1} 跳！`, w / 2, h * 0.2);
  }

  _drawStats(ctx, w, h, t) {
    const life = this.game.life;
    const stats = life.data.stats ?? {};
    const rows = [
      ['現金', Math.round(life.cash), '#ffb347'],
      ['存款', Math.round(life.bank), '#4fc3f7'],
      ['總共賺了', Math.round(stats.earned ?? 0), '#7ee787'],
      ['總共花了', Math.round(stats.spent ?? 0), '#ff7b9c'],
    ];
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, '#101a33');
    g.addColorStop(1, '#2b1747');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#fff';
    ctx.font = `800 ${Math.round(w * 0.075)}px "Segoe UI", "Microsoft JhengHei", sans-serif`;
    ctx.fillText('你的 GO CITY 成績單', w * 0.08, h * 0.16);
    const max = Math.max(1, ...rows.map((r) => r[1]));
    const grow = Math.min(1, t / 1.6);
    const ease = 1 - (1 - grow) ** 3;
    rows.forEach(([label, value, color], i) => {
      const y = h * (0.27 + i * 0.12);
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.font = `600 ${Math.round(w * 0.048)}px "Segoe UI", "Microsoft JhengHei", sans-serif`;
      ctx.fillText(label, w * 0.08, y);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(w * 0.08, y + h * 0.015, w * 0.84, h * 0.03);
      ctx.fillStyle = color;
      ctx.fillRect(w * 0.08, y + h * 0.015, w * 0.84 * (value / max) * ease, h * 0.03);
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'right';
      ctx.fillText(`$${Math.round(value * ease).toLocaleString('en-US')}`, w * 0.92, y);
      ctx.textAlign = 'left';
    });
    const jobs = (stats.jobs ?? 0) + (stats.missions ?? 0);
    ctx.fillStyle = '#fff';
    ctx.font = `800 ${Math.round(w * 0.13)}px "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(String(Math.round(jobs * ease)), w / 2, h * 0.82);
    ctx.font = `500 ${Math.round(w * 0.045)}px "Segoe UI", "Microsoft JhengHei", sans-serif`;
    ctx.fillText('完成的打工和任務', w / 2, h * 0.87);
  }

  /**
   * 即時鏡頭：Game._frame 在畫主畫面之前呼叫。借主畫面左下角的一小塊先畫一次城市（同一台 WebGL 繪圖器，
   * 顏色、天氣、燈光都一樣），馬上複製到手機的畫布，接著主畫面整個重畫蓋掉，所以玩家看不到那一塊。
   */
  renderFeed(renderer, scene, camera) {
    if (!this.isOpen || this.view !== 'videos' || !CLIPS[this._clip].live || this.game.interiors?.active) return;
    const now = performance.now();
    if (now - this._feedTimer < 1000 / FEED_FPS) return;
    this._feedTimer = now;
    const canvas = this.videoCanvas;
    if (canvas.width < 2 || canvas.height < 2) return;
    renderer.getSize(_size);
    const pr = renderer.getPixelRatio();
    const fw = Math.min(canvas.clientWidth || FEED_WIDTH, FEED_WIDTH, _size.x);
    const fh = Math.min(Math.round((fw * canvas.height) / canvas.width), _size.y);
    if (!this._aimFeed(camera, fw / fh)) return;
    const shadows = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false; // 陰影用主畫面算好的就好
    renderer.setScissorTest(true);
    renderer.setScissor(0, 0, fw, fh);
    renderer.setViewport(0, 0, fw, fh);
    renderer.render(scene, this._feedCam);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, _size.x, _size.y);
    renderer.shadowMap.autoUpdate = shadows;
    const source = renderer.domElement;
    const sw = Math.round(fw * pr);
    const sh = Math.round(fh * pr);
    canvas.getContext('2d').drawImage(source, 0, source.height - sh, sw, sh, 0, 0, canvas.width, canvas.height);
  }

  /** 決定即時鏡頭的位置：空拍在玩家上空繞圈；跟拍跟在一台路上的車後面 */
  _aimFeed(camera, aspect) {
    const cam = this._feedCam;
    const game = this.game;
    cam.aspect = aspect;
    cam.far = camera.far;
    cam.near = 0.5;
    const t = this._clipTime;
    const clip = CLIPS[this._clip];
    if (clip.id === 'drone') {
      const p = game._worldPosition();
      const a = t * 0.12 + 0.6;
      cam.position.set(p.x + Math.cos(a) * 95, p.y + 70, p.z + Math.sin(a) * 95);
      cam.lookAt(p.x, p.y + 4, p.z);
    } else {
      const car = this._pickFeedCar();
      if (!car) return false;
      const speed = Math.hypot(car.vx ?? 0, car.vz ?? 0);
      if (speed > 1) {
        const k = 0.15;
        this._feedDir.x += ((car.vx / speed) - this._feedDir.x) * k;
        this._feedDir.z += ((car.vz / speed) - this._feedDir.z) * k;
        const len = Math.hypot(this._feedDir.x, this._feedDir.z) || 1;
        this._feedDir.x /= len;
        this._feedDir.z /= len;
      }
      const d = this._feedDir;
      const p = car.position;
      _v.set(p.x - d.x * 11, p.y + 4.5, p.z - d.z * 11);
      if (this._feedFresh) {
        cam.position.copy(_v);
        this._feedFresh = false;
      } else cam.position.lerp(_v, 0.35);
      cam.lookAt(p.x + d.x * 8, p.y + 1, p.z + d.z * 8);
    }
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    return true;
  }

  _pickFeedCar() {
    const car = this._feedCar;
    if (car && car.pool === 'traffic' && !car.sleeping) return car;
    const cars = this.game.traffic?.cars ?? [];
    const p = this.game._worldPosition();
    const moving = cars.filter((c) => !c.sleeping && Math.hypot(c.vx ?? 0, c.vz ?? 0) > 3);
    const near = moving.filter((c) => Math.hypot(c.position.x - p.x, c.position.z - p.z) < 350);
    const list = near.length ? near : moving.length ? moving : cars;
    if (!list.length) return null;
    const pick = list[Math.floor(Math.random() * list.length)];
    this._feedCar = pick;
    this._feedFresh = true;
    const s = Math.hypot(pick.vx ?? 0, pick.vz ?? 0);
    if (s > 0.5) this._feedDir = { x: pick.vx / s, z: pick.vz / s };
    else this._feedDir = { x: -Math.sin(pick.yaw ?? 0), z: -Math.cos(pick.yaw ?? 0) };
    return pick;
  }

  // ---------- 地圖 ----------

  _buildMap() {
    const el = document.createElement('section');
    el.className = 'gophone-page gophone-mappage';
    el.innerHTML = `
      ${this._header('地圖')}
      <div class="gophone-map"><canvas class="gophone-map-canvas"></canvas>
        <div class="gophone-map-zoom"><button type="button" data-zoom="1">＋</button><button type="button" data-zoom="-1">－</button><button type="button" data-zoom="0">◎</button></div>
      </div>
      <p class="gophone-map-info"></p>
      <div class="gophone-map-pick" hidden><span></span><button type="button" class="gophone-btn is-primary" data-act="go">導航到這裡</button></div>
      <div class="gophone-map-actions">
        <button type="button" class="gophone-btn" data-act="home">導航回家</button>
        <button type="button" class="gophone-btn" data-act="car">導航到我的車</button>
        <button type="button" class="gophone-btn" data-act="clear">取消導航</button>
        <button type="button" class="gophone-btn" data-act="big">全螢幕地圖（M）</button>
      </div>`;
    this._wireBack(el);
    this.mapCanvas = el.querySelector('canvas');
    this.mapInfo = el.querySelector('.gophone-map-info');
    this.mapPick = el.querySelector('.gophone-map-pick');
    el.querySelector('.gophone-map-zoom').addEventListener('click', (event) => {
      const z = event.target.closest('button')?.dataset.zoom;
      if (z === undefined) return;
      const m = this._map;
      if (z === '0') m.follow = true;
      else m.zoom = Math.min(MAP_ZOOM[1], Math.max(this._minZoom(), m.zoom * (z === '1' ? 1.4 : 1 / 1.4)));
      m.dirty = true;
    });
    el.addEventListener('click', (event) => {
      const act = event.target.closest('[data-act]')?.dataset.act;
      if (act) this._mapAction(act);
    });

    // 拖曳移動、點一下選地點、滾輪縮放
    const canvas = this.mapCanvas;
    let drag = null;
    canvas.addEventListener('pointerdown', (event) => {
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: 0 };
      capture(canvas, event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag.x = event.clientX;
      drag.y = event.clientY;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (drag.moved < 6) return;
      const m = this._map;
      m.follow = false;
      m.cx -= dx / m.zoom;
      m.cz -= dy / m.zoom;
      m.dirty = true;
    });
    canvas.addEventListener('pointerup', (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      const tap = drag.moved < 6;
      drag = null;
      if (!tap) return;
      const rect = canvas.getBoundingClientRect();
      const m = this._map;
      const x = m.cx + (event.clientX - rect.left - rect.width / 2) / m.zoom;
      const z = m.cz + (event.clientY - rect.top - rect.height / 2) / m.zoom;
      this._pickPoint(x, z);
    });
    canvas.addEventListener('pointercancel', () => (drag = null));
    canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const m = this._map;
        m.zoom = Math.min(MAP_ZOOM[1], Math.max(this._minZoom(), m.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15)));
        m.dirty = true;
      },
      { passive: false },
    );
    return el;
  }

  /** [北台灣] 信義區外面的地圖；沒有就是 null */
  _regionMap() {
    const { region } = this.game.world;
    return region?.ready ? region.map : null;
  }

  _minZoom() {
    return this._regionMap() ? MAP_ZOOM_FAR : MAP_ZOOM[0];
  }

  _mapBounds() {
    if (this._regionMap()) return this.game.world.region.bounds;
    const img = this.game.minimap?.mapImage?.();
    return img ? { minX: img.x, minZ: img.z, maxX: img.x + img.width, maxZ: img.z + img.height } : null;
  }

  _pickPoint(x, z) {
    const b = this._mapBounds();
    if (b && (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ)) {
      this.mapPick.hidden = true;
      this._map.pick = null;
      this.mapInfo.textContent = '那裡在地圖外面，選地圖裡面的地方';
      return;
    }
    const road = this.game.navigation.roadNameAt?.(x, z);
    const p = this.game._worldPosition();
    const d = Math.hypot(x - p.x, z - p.z);
    const { region } = this.game.world;
    const place = region?.ready && !region.inCore(x, z) ? region.map.placeNear(x, z) : null; // [北台灣] 地名
    const name = [place, road ? `${road}附近` : ''].filter(Boolean).join(' ');
    this._map.pick = { x, z, name: name || '地圖上選的位置' };
    this.mapPick.querySelector('span').textContent = `${this._map.pick.name}・直線 ${formatDistance(d)}`;
    this.mapPick.hidden = false;
    this._map.dirty = true;
  }

  _mapAction(act) {
    const game = this.game;
    const nav = game.navigation;
    if (act === 'go') {
      const pick = this._map.pick;
      if (!pick) return;
      if (nav.setTarget({ x: pick.x, z: pick.z, name: pick.name, key: `point:${Math.round(pick.x)}:${Math.round(pick.z)}` })) {
        this._map.pick = null;
        this.mapPick.hidden = true;
      }
    } else if (act === 'home') {
      const home = game.minimap.home;
      if (!home) this.mapInfo.textContent = '這張地圖沒有家';
      else nav.setTarget({ x: home.x, z: home.z, name: '我的家', key: 'home' });
    } else if (act === 'car') {
      const car = this._myCar();
      if (!car) this.mapInfo.textContent = '你正在開你的車';
      else nav.setTarget({ x: car.position.x, z: car.position.z, name: '我的車', key: 'car', follow: () => car.position });
    } else if (act === 'clear') {
      nav.clear(nav.target ? '已取消導航' : null);
    } else if (act === 'big') {
      this.close({ resume: false });
      game._openMap();
      return;
    }
    this._map.dirty = true;
    this._fillMapBar();
  }

  /** 最近的一台自己的車（V12、V8 油電、買的車；正在開的不算） */
  _myCar() {
    const game = this.game;
    const p = game._worldPosition();
    const cars = [game.playerCar?.car, game.p1Car?.car, ...(game.minimap.owned ?? []).map((m) => m.car)].filter(
      (car) => car && !(game.mode === 'driving' && game.vehicle === car),
    );
    let best = null;
    let bestD = Infinity;
    for (const car of cars) {
      const d = Math.hypot(car.position.x - p.x, car.position.z - p.z);
      if (d < bestD) {
        bestD = d;
        best = car;
      }
    }
    return best;
  }

  _fillMapBar() {
    const nav = this.game.navigation;
    if (nav.target) this.mapInfo.textContent = `導航中：${nav.target.name}（還有 ${formatDistance(nav.remaining)}）`;
    else this.mapInfo.textContent = '拖曳移動、滾輪或 ＋－ 縮放，點一下地圖選目的地';
  }

  _drawMap() {
    const canvas = this.mapCanvas;
    const ctx = canvas.getContext('2d');
    const game = this.game;
    const w = canvas.width;
    const h = canvas.height;
    if (w < 2 || h < 2) return;
    const dpr = w / Math.max(1, canvas.clientWidth);
    const m = this._map;
    const p = game._worldPosition();
    if (m.follow) {
      m.cx = p.x;
      m.cz = p.z;
    }
    const k = m.zoom * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#20242c';
    ctx.fillRect(0, 0, w, h);
    ctx.setTransform(k, 0, 0, k, w / 2 - m.cx * k, h / 2 - m.cz * k);
    const region = this._regionMap(); // [北台灣] 信義區外面
    if (region) {
      const halfW = w / 2 / k;
      const halfH = h / 2 / k;
      region.draw(ctx, { minX: m.cx - halfW, minZ: m.cz - halfH, maxX: m.cx + halfW, maxZ: m.cz + halfH }, k);
    }
    const img = game.minimap.mapImage?.();
    if (img) ctx.drawImage(img.image, img.x, img.z, img.width, img.height);
    const route = game.minimap.navRoute;
    if (route && route.length > 1) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#2f9bff';
      ctx.lineWidth = 5 / m.zoom;
      ctx.beginPath();
      ctx.moveTo(route[0][0], route[0][1]);
      for (let i = 1; i < route.length; i++) ctx.lineTo(route[i][0], route[i][1]);
      ctx.stroke();
    }
    if (region) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      region.drawLabels(ctx, (x) => w / dpr / 2 + (x - m.cx) * m.zoom, (z) => h / dpr / 2 + (z - m.cz) * m.zoom, m.zoom, w / dpr, h / dpr);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const sx = (x) => w / 2 + (x - m.cx) * k;
    const sy = (z) => h / 2 + (z - m.cz) * k;
    const dot = (x, z, color, label) => {
      const r = 9 * dpr;
      ctx.beginPath();
      ctx.arc(sx(x), sy(z), r, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2 * dpr;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.stroke();
      ctx.fillStyle = '#10151f';
      ctx.font = `800 ${Math.round(8 * dpr)}px "Segoe UI", "Microsoft JhengHei", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, sx(x), sy(z) + 0.5 * dpr);
    };
    const home = game.minimap.home;
    if (home) dot(home.x, home.z, home.color || '#ffb02e', home.label || '家');
    const car = this._myCar();
    if (car) dot(car.position.x, car.position.z, '#8fdc32', '車');
    const target = game.minimap.navTarget ?? game.navigation.target;
    if (target) dot(target.x, target.z, '#2f9bff', '★');
    if (m.pick) dot(m.pick.x, m.pick.z, '#ff4f6d', '?');
    // 玩家：箭頭朝鏡頭的方向
    const yaw = game._worldYaw(game.camera.rotation.y);
    ctx.save();
    ctx.translate(sx(p.x), sy(p.z));
    ctx.rotate(-yaw);
    ctx.beginPath();
    ctx.moveTo(0, -11 * dpr);
    ctx.lineTo(8 * dpr, 8 * dpr);
    ctx.lineTo(0, 4 * dpr);
    ctx.lineTo(-8 * dpr, 8 * dpr);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = '#ff6a3d';
    ctx.stroke();
    ctx.restore();
  }

  // ---------- 電話 ----------

  _buildCalls() {
    const el = document.createElement('section');
    el.className = 'gophone-page';
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];
    el.innerHTML = `
      ${this._header('電話')}
      <div class="gophone-tabs"><button type="button" data-tab="contacts">通訊錄</button><button type="button" data-tab="dial">撥號</button></div>
      <div class="gophone-tab" data-panel="contacts">
        <p class="gophone-sub">線上的朋友：多人連線推出之後，這裡會出現可以打電話的玩家。</p>
        <div class="gophone-list">
          ${CONTACTS.map((c, i) => `<button type="button" class="gophone-row gophone-contact" data-contact="${i}"><span class="gophone-avatar">${c.name[0]}</span><span class="gophone-row-main"><b>${c.name}</b><small>${c.note}・${c.number}</small></span><span class="gophone-row-note">📞</span></button>`).join('')}
        </div>
      </div>
      <div class="gophone-tab" data-panel="dial">
        <div class="gophone-dial-number"></div>
        <div class="gophone-pad">${keys.map((k) => `<button type="button" data-key="${k}">${k}</button>`).join('')}</div>
        <div class="gophone-pad-row"><span></span><button type="button" class="gophone-call" data-call="dial" aria-label="撥出">📞</button><button type="button" class="gophone-del" aria-label="刪除">⌫</button></div>
      </div>`;
    this._wireBack(el);
    this.callsEl = el;
    this.dialEl = el.querySelector('.gophone-dial-number');
    el.querySelector('.gophone-tabs').addEventListener('click', (event) => {
      const tab = event.target.closest('[data-tab]')?.dataset.tab;
      if (tab) this._showCallTab(tab);
    });
    el.querySelector('.gophone-pad').addEventListener('click', (event) => {
      const key = event.target.closest('[data-key]')?.dataset.key;
      if (key) this._dialKey(key);
    });
    el.querySelector('.gophone-del').addEventListener('click', () => this._dialKey('del'));
    el.querySelector('.gophone-call').addEventListener('click', () => {
      if (this._dial) this._callNotice(this._dial);
      else this.dialEl.textContent = '先輸入號碼';
    });
    el.querySelector('.gophone-list').addEventListener('click', (event) => {
      const row = event.target.closest('[data-contact]');
      if (row) this._callNotice(CONTACTS[Number(row.dataset.contact)].name);
    });
    return el;
  }

  _showCallTab(tab) {
    this._callTab = tab;
    for (const button of this.callsEl.querySelectorAll('[data-tab]')) button.classList.toggle('is-active', button.dataset.tab === tab);
    for (const panel of this.callsEl.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== tab;
    if (tab === 'dial') this.dialEl.textContent = this._dial;
  }

  _dialKey(key) {
    if (key === 'del') this._dial = this._dial.slice(0, -1);
    else if (this._dial.length < 15) this._dial += key;
    this.dialEl.textContent = this._dial;
  }

  /** 按了撥出：清楚說明現在還不能打（沒有多人連線），不假裝撥通 */
  _callNotice(who) {
    const el = this.noticeEl;
    el.innerHTML = `
      <div class="gophone-notice-card">
        <div class="gophone-notice-icon">📵</div>
        <h3>多人連線之後才能打電話</h3>
        <p class="gophone-notice-who"></p>
        <p>GO CITY 現在還沒有多人連線，所以這通電話<b>沒有撥出去</b>。之後加入多人連線，就可以打給線上的朋友。</p>
        <button type="button" class="gophone-btn is-primary">知道了</button>
      </div>`;
    el.querySelector('.gophone-notice-who').textContent = `要打給：${who}`;
    el.querySelector('button').addEventListener('click', () => this._hideNotice());
    el.hidden = false;
    this.game.audio?.chime('toggle');
  }

  _hideNotice() {
    this.noticeEl.hidden = true;
    this.noticeEl.replaceChildren();
  }

  // ---------- 鍵盤 ----------

  _onKey(event) {
    if (!this.isOpen) return;
    const code = event.code;
    if (event.ctrlKey || event.metaKey || event.altKey || /^F\d+$/.test(code)) return; // 瀏覽器的快速鍵照常
    const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
    if (typing) {
      // [多人連線] 在手機裡打字（聊天、世界代碼）：按鍵交給輸入框（K、Backspace、空白鍵照常打字），Esc 只是不打了
      if (code === 'Escape') {
        event.preventDefault();
        event.target.blur();
      }
      return;
    }
    event.stopPropagation(); // 手機開著：按鍵不傳給遊戲（放開按鍵照樣傳，按鍵才不會卡住）
    if (event.repeat) {
      event.preventDefault();
      return;
    }
    if (code === 'Escape' || code === 'KeyK') {
      event.preventDefault();
      if (!this.noticeEl.hidden) this._hideNotice();
      else this.close();
      return;
    }
    if (code === 'Backspace') {
      event.preventDefault();
      if (!this.noticeEl.hidden) this._hideNotice();
      else if (this.view === 'phone' && this._callTab === 'dial' && this._dial) this._dialKey('del');
      else this._show('home');
      return;
    }
    if (this.view === 'videos' && ['ArrowUp', 'ArrowDown', 'KeyW', 'KeyS', 'Space'].includes(code)) {
      event.preventDefault();
      this._nextClip(code === 'ArrowUp' || code === 'KeyW' ? -1 : 1);
      return;
    }
    if (this.view === 'phone' && this._callTab === 'dial' && /^(Digit|Numpad)\d$/.test(code)) {
      event.preventDefault();
      this._dialKey(code.slice(-1));
      return;
    }
    if (code === 'Space' || code.startsWith('Arrow')) event.preventDefault();
  }

  // ---------- 每格畫面 ----------

  /** Game._frame 每格呼叫（在 input.endFrame 之前） */
  update(dt) {
    const game = this.game;
    const open = this.isOpen;
    // 玩家角色拿手機的動作（第三人稱看得到）
    if (game.character) game.character.holdingPhone = (open || Boolean(game.transit?.tapping)) && game.mode === 'onFoot'; // [公車刷卡] 上公車感應時也舉起手機
    if (!open) return;
    if (!game.playing) {
      this.close({ resume: false }); // 被暫停了（例如切到暫停畫面）：手機收起來
      return;
    }
    if (this._justOpened) this._justOpened = false;
    else if (game.input.wasPressed('KeyK')) {
      // [手機觸控] 右上角的「手機」按鈕（input.tap）
      this.close();
      return;
    }
    this._statusTimer -= dt;
    if (this._statusTimer <= 0) {
      this._statusTimer = 0.5;
      this._updateStatus();
      if (this.view === 'home') this._fillHome();
      if (this.view === 'map') this._fillMapBar();
      if (this.view === 'bus') this.busApp.fill(); // [公車到站] 每 0.5 秒重新定位、更新到站時間
      if (this.view === 'events') this.festivalApp.fill(); // [節日活動] 倒數
    }
    if (this.view === 'videos') {
      this._animTimer += dt;
      if (this._animTimer >= 1 / ANIM_FPS) {
        this._drawClip(this._animTimer);
        this._animTimer = 0;
      }
    } else if (this.view === 'map') {
      const m = this._map;
      m.timer -= dt;
      if (m.dirty || (m.timer <= 0)) {
        m.timer = m.zoom < 0.15 ? 0.6 : 0.1; // 縮得很小時要畫很多路，慢一點重畫
        m.dirty = false;
        this._drawMap();
      }
    }
  }

  _updateStatus() {
    this.timeEl.textContent = this.game.dayNight.label;
  }
}
