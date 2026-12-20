import './settings.css';

/**
 * [設定] 開始／暫停畫面的「設定」按鈕，點了打開設定視窗：
 * - 聲音：總音量、引擎聲（V12、V8 油電超跑和一般車）、環境音（雨、風、城市、車流）、靜音（和 N 鍵是同一個開關）
 * - 畫面：畫質（自動／高／中／低／極低）、FPS 上限、右上角顯示 FPS、視野角度
 * - 操作：視角靈敏度（滑鼠和手指滑動都適用）
 * - 兌換碼：打開兌換碼小視窗（RedeemPanel：game.redeem.open()）
 * 設定存在存檔的 settings 裡（網址加 ?save=memory 測試時只放在記憶體裡），下次打開遊戲還在。
 */

const DEFAULTS = {
  masterVolume: 100, // 百分比
  engineVolume: 100,
  ambientVolume: 100,
  quality: 'auto', // 'auto' 或 QualityManager 的等級（0 高 … 3 極低）
  fpsCap: 0, // 0：不限制
  showFps: true,
  fov: null, // null：用 config.camera.fov
  lookSpeed: 100, // 百分比
};

const QUALITY_OPTIONS = [
  { value: 'auto', label: '自動' },
  { value: 0, label: '高' },
  { value: 1, label: '中' },
  { value: 2, label: '低' },
  { value: 3, label: '極低' },
];
const FPS_OPTIONS = [
  { value: 0, label: '不限制' },
  { value: 120, label: '120' },
  { value: 60, label: '60' },
  { value: 30, label: '30' },
];
const SLIDERS = {
  masterVolume: { label: '總音量', min: 0, max: 100, step: 5, unit: '%' },
  engineVolume: { label: '引擎聲', min: 0, max: 100, step: 5, unit: '%' },
  ambientVolume: { label: '環境音（雨、風、城市、車流）', min: 0, max: 100, step: 5, unit: '%' },
  fov: { label: '視野角度', min: 55, max: 95, step: 1, unit: '°' },
  lookSpeed: { label: '視角靈敏度（滑鼠、手指滑動）', min: 30, max: 250, step: 5, unit: '%' },
};

export class SettingsPanel {
  constructor(game) {
    this.game = game;
    this.fpsCap = 0;
    this._lastFrame = 0;
    // 原本的數值（設定是乘上去的，不要越乘越大）
    this._base = {
      fov: game.config.camera.fov,
      look: game.player.config.mouseSensitivity,
      vehicleLook: game.vehicleRig?.sensitivity ?? game.config.player.mouseSensitivity,
      adaptive: game.config.graphics.adaptiveQuality,
    };
    this.values = this._load();
    this._buildButton();
    this._buildPanel();
    for (const key of Object.keys(DEFAULTS)) this._apply(key);
  }

  get isOpen() {
    return !this.root.hidden;
  }

  // ---------- 存檔 ----------

  _defaults() {
    return { ...DEFAULTS, fov: this._base.fov };
  }

  _load() {
    const values = this._defaults();
    const saved = this.game.save?.data?.settings ?? {};
    for (const key of Object.keys(values)) {
      if (!(key in saved)) continue;
      const value = saved[key];
      if (key === 'quality') {
        if (QUALITY_OPTIONS.some((o) => o.value === value)) values.quality = value;
      } else if (key === 'fpsCap') {
        if (FPS_OPTIONS.some((o) => o.value === value)) values.fpsCap = value;
      } else if (key === 'showFps') values.showFps = value !== false;
      else if (Number.isFinite(value)) {
        const s = SLIDERS[key];
        values[key] = Math.min(s.max, Math.max(s.min, value));
      }
    }
    return values;
  }

  _store() {
    const save = this.game.save;
    if (!save?.data) return;
    save.data.settings = { ...save.data.settings, ...this.values };
    save.markDirty();
  }

  // ---------- 套用到遊戲 ----------

  _apply(key) {
    const g = this.game;
    const v = this.values;
    switch (key) {
      case 'masterVolume':
        g.audio.masterVolume = v.masterVolume / 100;
        break;
      case 'engineVolume':
        g.audio.engineVolume = v.engineVolume / 100;
        break;
      case 'ambientVolume':
        g.audio.ambientVolume = v.ambientVolume / 100;
        break;
      case 'quality': {
        const q = g.quality;
        if (v.quality === 'auto') q.adaptive = this._base.adaptive;
        else {
          q.adaptive = false;
          q.setLevel(v.quality);
        }
        break;
      }
      case 'fpsCap':
        this.fpsCap = v.fpsCap;
        this._lastFrame = 0;
        g.quality.fpsCap = v.fpsCap; // 自動畫質判斷「太卡」的標準跟著上限調整
        break;
      case 'showFps':
        g.hud.showFps = v.showFps;
        break;
      case 'fov':
        for (const rig of [g.firstPersonRig, g.thirdPersonRig, g.vehicleRig]) if (rig) rig.baseFov = v.fov; // 駕駛座視角維持每台車調好的視野
        break;
      case 'lookSpeed': {
        const k = v.lookSpeed / 100;
        g.player.config.mouseSensitivity = this._base.look * k;
        if (g.vehicleRig) g.vehicleRig.sensitivity = this._base.vehicleLook * k;
        break;
      }
      default:
        break;
    }
  }

  _set(key, value) {
    this.values[key] = value;
    this._apply(key);
    this._store();
    this._render();
  }

  /**
   * FPS 上限：每一格畫面開始前問一次，太早的畫面就跳過（now：requestAnimationFrame 的時間，毫秒）。
   * 60 Hz 螢幕選 30 → 每兩格畫一格；144 Hz 螢幕選 60 → 平均每秒 60 格。
   */
  skipFrame(now) {
    if (!this.fpsCap || !(now > 0)) return false;
    const interval = 1000 / this.fpsCap;
    const elapsed = now - this._lastFrame;
    if (elapsed < interval - 1) return true;
    this._lastFrame = elapsed > interval * 2 ? now : this._lastFrame + interval;
    return false;
  }

  // ---------- 畫面 ----------

  _buildButton() {
    // 暫停畫面上的按鈕：放在「點擊開始探索／繼續探索」下面（兌換碼按鈕的上面）
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'settings-open';
    button.innerHTML = '<span aria-hidden="true">⚙</span> 設定';
    button.addEventListener('click', (event) => {
      event.stopPropagation(); // 點這個按鈕不是要繼續遊戲
      this.open();
    });
    const start = document.getElementById('start-button');
    if (start) start.after(button);
    else document.querySelector('#overlay .overlay-card')?.append(button);
    this.button = button;
  }

  _buildPanel() {
    const slider = (key) => {
      const s = SLIDERS[key];
      return `
        <label class="settings-row settings-slider">
          <span class="settings-label">${s.label}</span>
          <input type="range" data-key="${key}" min="${s.min}" max="${s.max}" step="${s.step}" />
          <output class="settings-value" data-value="${key}"></output>
        </label>`;
    };
    const choices = (key, label, options) => `
      <div class="settings-row settings-choice">
        <span class="settings-label">${label}</span>
        <div class="settings-buttons" role="group" aria-label="${label}">
          ${options.map((o) => `<button type="button" data-key="${key}" data-option="${o.value}">${o.label}</button>`).join('')}
        </div>
      </div>`;
    const root = document.createElement('div');
    root.className = 'settings';
    root.hidden = true;
    root.innerHTML = `
      <div class="settings-card" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <button class="settings-close" type="button" aria-label="關閉">✕</button>
        <h2 id="settings-title" class="settings-title">設定</h2>
        <p class="settings-subtitle">改了馬上生效，會自動儲存。</p>

        <h3 class="settings-section">聲音</h3>
        ${slider('masterVolume')}
        ${slider('engineVolume')}
        ${slider('ambientVolume')}
        <label class="settings-row settings-check">
          <input type="checkbox" data-check="muted" />
          <span>靜音（快捷鍵 N）</span>
        </label>

        <h3 class="settings-section">畫面</h3>
        ${choices('quality', '畫質', QUALITY_OPTIONS)}
        <p class="settings-note" data-note="quality"></p>
        ${choices('fpsCap', 'FPS 上限', FPS_OPTIONS)}
        <label class="settings-row settings-check">
          <input type="checkbox" data-check="showFps" />
          <span>右上角顯示 FPS 和畫質</span>
        </label>
        ${slider('fov')}

        <h3 class="settings-section">操作</h3>
        ${slider('lookSpeed')}

        <div class="settings-actions">
          <button class="settings-redeem" type="button">兌換碼</button>
          <button class="settings-reset" type="button">恢復預設值</button>
        </div>
      </div>`;
    (document.getElementById('app') ?? document.body).append(root);
    this.root = root;
    this.note = root.querySelector('[data-note="quality"]');

    for (const input of root.querySelectorAll('input[type="range"]')) {
      input.addEventListener('input', () => this._set(input.dataset.key, Number(input.value)));
    }
    for (const button of root.querySelectorAll('.settings-buttons button')) {
      button.addEventListener('click', () => {
        const raw = button.dataset.option;
        const value = raw === 'auto' ? 'auto' : Number(raw);
        this._set(button.dataset.key, value);
      });
    }
    root.querySelector('[data-check="showFps"]').addEventListener('change', (event) => this._set('showFps', event.target.checked));
    root.querySelector('[data-check="muted"]').addEventListener('change', (event) => {
      const audio = this.game.audio;
      if (audio.muted !== event.target.checked) audio.toggleMute();
      this._render();
    });
    root.querySelector('.settings-redeem').addEventListener('click', () => {
      this.close();
      this.game.redeem?.open(); // [兌換碼] 由另一個工作階段做的兌換碼小視窗
    });
    root.querySelector('.settings-reset').addEventListener('click', () => {
      const defaults = this._defaults();
      for (const key of Object.keys(defaults)) {
        this.values[key] = defaults[key];
        this._apply(key);
      }
      this._store();
      this._render();
    });
    root.querySelector('.settings-close').addEventListener('click', () => this.close());
    root.addEventListener('click', (event) => {
      if (event.target === root) this.close(); // 點視窗外面
    });
    // 在視窗裡按鍵（例如用方向鍵調滑桿）不要傳到遊戲
    root.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        this.close();
      }
    });
    root.addEventListener('keyup', (event) => event.stopPropagation());
    this._onWindowKey = (event) => {
      if (event.key !== 'Escape' || (event.target instanceof Node && root.contains(event.target))) return;
      event.preventDefault();
      event.stopPropagation();
      this.close();
    };
  }

  /** 把目前的數值顯示在視窗上 */
  _render() {
    const root = this.root;
    const v = this.values;
    for (const input of root.querySelectorAll('input[type="range"]')) {
      const key = input.dataset.key;
      input.value = String(v[key]);
      const out = root.querySelector(`[data-value="${key}"]`);
      if (out) out.textContent = `${v[key]}${SLIDERS[key].unit}`;
    }
    for (const button of root.querySelectorAll('.settings-buttons button')) {
      const raw = button.dataset.option;
      const value = raw === 'auto' ? 'auto' : Number(raw);
      button.setAttribute('aria-pressed', String(v[button.dataset.key] === value));
    }
    root.querySelector('[data-check="showFps"]').checked = v.showFps;
    root.querySelector('[data-check="muted"]').checked = Boolean(this.game.audio.muted);
    const q = this.game.quality;
    const fps = Math.round(q.fps || 0);
    this.note.textContent =
      v.quality === 'auto'
        ? `目前：${q.level.name}（太卡會自動降低，順暢時再調高）${fps ? ` · ${fps} FPS` : ''}`
        : `固定在「${q.level.name}」，不會自動調整${fps ? ` · ${fps} FPS` : ''}`;
  }

  open() {
    if (this.isOpen) return;
    const { game } = this;
    game.redeem?.close?.();
    if (game.playing) {
      // 遊戲進行中被打開：先暫停、放開滑鼠
      if (game.input?.isLocked) game.input.releaseLock();
      else game._setPlaying(false);
    }
    this._render();
    this.root.hidden = false;
    this.root.querySelector('.settings-close').focus({ preventScroll: true });
    window.addEventListener('keydown', this._onWindowKey, true);
  }

  close() {
    if (!this.isOpen) return;
    this.root.hidden = true;
    window.removeEventListener('keydown', this._onWindowKey, true);
    this.button.focus({ preventScroll: true });
  }
}
