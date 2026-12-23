import { CanvasTexture, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry } from 'three';
import { Fireworks, buildShow } from '../world/Fireworks.js';
import './festivals.css';

/**
 * [節日活動] 台灣的節日活動，照「台北現在」的真實日期。
 *
 * 目前有：跨年（12/31 23:59:50 倒數 10 秒 → 1/1 00:00 台北 101 放 5 分鐘煙火）。
 * 跨年夜晚上 8 點起提醒；手機「活動」App 可以看倒數、導航到 101、隨時預覽一次煙火（90 秒）。
 * 其他節日（元宵、端午、中秋…）之後再加進 FESTIVALS。
 */

const TAIPEI_OFFSET = 8 * 3600 * 1000;
const SHOW_SECONDS = 300; // 跨年煙火 5 分鐘
const PREVIEW_SECONDS = 90;
const COUNTDOWN = 10;

/** 台北現在的日期時間（不管電腦設定在哪個時區） */
export function taipeiClock(now = Date.now()) {
  const d = new Date(now + TAIPEI_OFFSET);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds() };
}

/** 台北某年 1 月 1 日 00:00 是什麼時候（毫秒） */
function newYearAt(year) {
  return Date.UTC(year, 0, 1) - TAIPEI_OFFSET;
}

export class Festivals {
  constructor(game) {
    this.game = game;
    const tower = game.world.landmark; // 台北 101（只有信義區地圖有）
    this.tower = tower ? { ...tower, ground: game.world.groundHeightAt?.(tower.cx, tower.cz) ?? 0 } : null;
    this.fireworks = new Fireworks(game.scene, {
      audio: game.audio,
      listener: () => game.camera.getWorldPosition(this._ear),
    });
    this._ear = game.camera.position.clone();
    this.show = null; // { events, index, time, duration, kind }
    this._checkTimer = 0;
    this._doneYear = 0; // 今年的跨年煙火已經放過（不要重複）
    this._remindedYear = 0;
    this._lastCount = 0;
    this._buildOverlay();
    this._buildFacade();
  }

  // ---------- 畫面上的倒數 ----------

  _buildOverlay() {
    const el = document.createElement('div');
    el.className = 'festival-overlay';
    el.hidden = true;
    el.innerHTML = '<div class="festival-count"></div><div class="festival-text"></div>';
    (document.getElementById('hud') ?? document.body).append(el);
    this.overlay = el;
    this.countEl = el.querySelector('.festival-count');
    this.textEl = el.querySelector('.festival-text');
  }

  _showOverlay(count, text) {
    this.overlay.hidden = false;
    this.countEl.textContent = count;
    this.textEl.textContent = text;
    this.countEl.classList.remove('is-pop');
    void this.countEl.offsetWidth; // 重新播放動畫
    this.countEl.classList.add('is-pop');
  }

  _hideOverlay() {
    this.overlay.hidden = true;
  }

  // ---------- 101 外牆的倒數數字 ----------

  _buildFacade() {
    if (!this.tower) return;
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    this._facadeCanvas = canvas;
    this._facadeTexture = new CanvasTexture(canvas);
    const material = new MeshBasicMaterial({ map: this._facadeTexture, transparent: true, side: DoubleSide, fog: false, toneMapped: false, depthWrite: false });
    const { cx, cz, half, angle, ground } = this.tower;
    const group = new Group();
    const width = half * 1.3;
    const geometry = new PlaneGeometry(width, width / 2);
    for (let k = 0; k < 4; k++) {
      const a = angle + (k * Math.PI) / 2;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      const mesh = new Mesh(geometry, material);
      const out = half * 0.98 + 1.5; // 在塔身外牆外面一點點
      mesh.position.set(cx + nx * out, ground + 300, cz + nz * out);
      mesh.rotation.y = Math.atan2(nx, nz); // 面朝外
      group.add(mesh);
    }
    group.visible = false;
    group.renderOrder = 4;
    this.game.scene.add(group);
    this.facade = group;
  }

  _facadeText(text, color = '#ffffff') {
    if (!this.facade) return;
    const canvas = this._facadeCanvas;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 24;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${text.length > 2 ? 150 : 210}px "Segoe UI", "Microsoft JhengHei", sans-serif`;
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 8);
    this._facadeTexture.needsUpdate = true;
    this.facade.visible = true;
  }

  // ---------- 表演 ----------

  get running() {
    return Boolean(this.show);
  }

  /** 開始放煙火。kind：'newyear' 跨年、'preview' 預覽；offset：已經過了幾秒（半途加入） */
  startShow(kind, { offset = 0 } = {}) {
    if (!this.tower) return false;
    const duration = kind === 'newyear' ? SHOW_SECONDS : PREVIEW_SECONDS;
    const events = buildShow(this.tower, { duration, finale: kind === 'newyear' ? 50 : 22, seed: kind === 'newyear' ? taipeiClock().year : Math.floor(Math.random() * 1e6) });
    let index = 0;
    while (index < events.length && events[index].at < offset) index++;
    this.show = { kind, events, index, time: offset, duration };
    this.fireworks.begin();
    const year = taipeiClock().year;
    this._facadeText(kind === 'newyear' ? String(year) : 'GO', kind === 'newyear' ? '#ffd36a' : '#7fe0ff');
    return true;
  }

  stopShow() {
    if (!this.show) return;
    this.show = null;
    this.fireworks.end();
    if (this.facade) this.facade.visible = false;
  }

  /** 手機「活動」App 的「預覽煙火」 */
  preview() {
    const game = this.game;
    if (!this.tower) {
      game.hud.showToast('煙火在台北 101 放，只有信義區地圖才看得到', 2600);
      return false;
    }
    if (this.show?.kind === 'newyear') {
      game.hud.showToast('跨年煙火正在放！', 2000);
      return false;
    }
    if (game.dayNight.lights < 0.5) {
      // 白天看不清楚：換成晚上 11 點（遊戲時間，按 Y 換回台北現在）
      game.sync.time = false;
      game.dayNight.setHour(23);
      game.hud.showToast('煙火預覽：時間換成晚上 11 點（按 Y 換回台北現在的時間）', 3200);
    } else {
      game.hud.showToast('煙火預覽開始！往台北 101 的方向看', 2600);
    }
    this.stopShow();
    return this.startShow('preview');
  }

  /** 導航到台北 101 */
  navigateTo101() {
    const tower = this.tower;
    if (!tower) return false;
    // 從 101 往外 120 公尺、比較空的地方看（導航會找最近的路）
    return this.game.navigation.setTarget({ x: tower.cx + Math.cos(tower.angle) * 160, z: tower.cz + Math.sin(tower.angle) * 160, name: '台北 101（看煙火）', key: 'festival:101' });
  }

  // ---------- 每格 ----------

  update(dt) {
    const fw = this.fireworks;
    const h = this.game.renderer.domElement.clientHeight;
    if (h && h !== this._viewH) {
      this._viewH = h;
      fw.setViewportHeight(h, this.game.camera.fov);
    }
    this._checkTimer -= dt;
    if (this._checkTimer <= 0) {
      this._checkTimer = 0.25;
      this._checkCalendar();
    }
    const show = this.show;
    if (show) {
      show.time += dt;
      while (show.index < show.events.length && show.events[show.index].at <= show.time) {
        show.events[show.index].fire(fw);
        show.index++;
      }
      if (show.time > show.duration + 1) {
        const kind = show.kind;
        this.stopShow();
        if (kind === 'newyear') this.game.hud.showToast('跨年煙火結束，新年快樂！', 3000);
      }
    }
    fw.update(dt);
  }

  _checkCalendar() {
    const game = this.game;
    const now = Date.now();
    const c = taipeiClock(now);
    // 跨年夜晚上 8 點以後提醒一次
    if (c.month === 12 && c.day === 31 && c.hour >= 20 && this._remindedYear !== c.year && this.tower) {
      this._remindedYear = c.year;
      game.hud.showToast('🎆 今晚 00:00 台北 101 跨年煙火！手機「活動」App 可以導航過去', 5000);
    }
    // 倒數 10 秒
    const target = newYearAt(c.month === 12 ? c.year + 1 : c.year);
    const left = (target - now) / 1000;
    if (left > 0 && left <= COUNTDOWN) {
      const count = Math.ceil(left);
      if (count !== this._lastCount) {
        this._lastCount = count;
        this._showOverlay(String(count), '跨年倒數');
        this._facadeText(String(count));
        game.audio?.chime('checkpoint');
      }
      return;
    }
    // 新年：放 5 分鐘（半途進來也看得到剩下的）
    const since = (now - newYearAt(c.year)) / 1000;
    if (since >= 0 && since < SHOW_SECONDS && this._doneYear !== c.year) {
      this._doneYear = c.year;
      this._lastCount = 0;
      if (this.show) this.stopShow();
      if (!game.sync.time) {
        game.sync.time = true; // 跟著台北現在的時間（半夜）
        game.hud.showToast('跨年煙火：時間換回台北現在', 2400);
      }
      if (this.startShow('newyear', { offset: since })) {
        this._showOverlay(String(c.year), '新年快樂！');
        game.audio?.chime('success');
        clearTimeout(this._hideTimer);
        this._hideTimer = setTimeout(() => this._hideOverlay(), 6000);
      }
      return;
    }
    if (this._lastCount) {
      this._lastCount = 0;
      this._hideOverlay();
    }
  }

  // ---------- 手機「活動」App ----------

  /** 給手機的 App 用：目前的活動清單 */
  appInfo() {
    const now = Date.now();
    const c = taipeiClock(now);
    const next = newYearAt(c.year + 1);
    const left = Math.max(0, next - now);
    const days = Math.floor(left / 86400000);
    const hours = Math.floor((left % 86400000) / 3600000);
    const minutes = Math.floor((left % 3600000) / 60000);
    const seconds = Math.floor((left % 60000) / 1000);
    const pad = (n) => String(n).padStart(2, '0');
    let status;
    if (this.show?.kind === 'newyear') status = '🎆 現在正在放！往台北 101 看';
    else if (days >= 1) status = `還有 ${days} 天 ${hours} 小時`;
    else status = `還有 ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
    return { year: c.year + 1, status, hasTower: Boolean(this.tower), previewing: this.show?.kind === 'preview' };
  }
}

/** 手機「活動」App */
export class FestivalApp {
  constructor(phone) {
    this.phone = phone;
    this.game = phone.game;
  }

  build() {
    const el = document.createElement('section');
    el.className = 'gophone-page gophone-festival';
    el.innerHTML = `${this.phone._header('活動')}
      <div class="gophone-list">
        <div class="festival-card">
          <div class="festival-card-title">🎆 台北 101 跨年煙火</div>
          <div class="festival-card-date"></div>
          <div class="festival-card-left"></div>
          <p class="festival-card-about">照台北現在的真實時間：12 月 31 日 23:59:50 開始倒數，00:00 從 101 放 5 分鐘煙火。跨年夜在信義區哪裡都看得到，靠近 101 最震撼。</p>
          <div class="festival-card-actions">
            <button type="button" class="gophone-btn is-primary" data-act="nav">導航到台北 101</button>
            <button type="button" class="gophone-btn" data-act="preview">現在預覽一次（90 秒）</button>
          </div>
        </div>
        <p class="festival-foot">其他台灣節日（元宵燈會、端午、中秋…）之後會陸續加入。</p>
      </div>`;
    this.phone._wireBack(el);
    this.dateEl = el.querySelector('.festival-card-date');
    this.leftEl = el.querySelector('.festival-card-left');
    this.navBtn = el.querySelector('[data-act="nav"]');
    this.previewBtn = el.querySelector('[data-act="preview"]');
    el.querySelector('.festival-card-actions').addEventListener('click', (event) => {
      const act = event.target.closest('[data-act]')?.dataset.act;
      const festivals = this.game.festivals;
      if (!act || !festivals) return;
      if (act === 'nav') {
        if (festivals.navigateTo101()) this.phone.close();
      } else if (act === 'preview') {
        if (festivals.preview()) this.phone.close();
      }
    });
    return el;
  }

  fill() {
    const info = this.game.festivals?.appInfo();
    if (!info) return;
    this.dateEl.textContent = `${info.year - 1} 年 12 月 31 日 → ${info.year} 年 1 月 1 日 00:00`;
    this.leftEl.textContent = info.status;
    this.navBtn.disabled = !info.hasTower;
    this.previewBtn.disabled = !info.hasTower;
    if (!info.hasTower) this.leftEl.textContent += '（只有信義區地圖看得到）';
  }
}
