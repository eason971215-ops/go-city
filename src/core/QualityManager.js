/**
 * 畫質等級。數字越後面越省效能。
 * pixelRatio：繪製解析度（相對於螢幕）；shadows：是否有陰影；shadowMapSize：陰影精細度
 */
const LEVELS = [
  { name: '高', maxPixelRatio: 1.5, scale: 1, shadows: true, shadowMapSize: 2048 },
  { name: '中', maxPixelRatio: 1, scale: 1, shadows: true, shadowMapSize: 1024 },
  { name: '低', maxPixelRatio: 1, scale: 0.8, shadows: false, shadowMapSize: 1024 },
  { name: '極低', maxPixelRatio: 1, scale: 0.6, shadows: false, shadowMapSize: 512 },
];

const LOW_FPS = 40; // 連續幾秒低於這個值就降低畫質
const HIGH_FPS = 57; // 連續很多秒高於這個值才嘗試提高畫質
const SECONDS_BEFORE_DOWNGRADE = 3;
const SECONDS_BEFORE_UPGRADE = 8;
const UPGRADE_COOLDOWN = 20;

/**
 * 效能管理：測量每秒影格數（FPS），太卡時自動降低畫質，順暢時再慢慢恢復。
 */
export class QualityManager {
  constructor({ maxPixelRatio = 1.5, adaptive = true, onChange = null } = {}) {
    this.maxPixelRatio = maxPixelRatio;
    this.adaptive = adaptive;
    this.onChange = onChange;
    this.index = 0;
    this.fps = 0;
    this.fpsCap = 0; // [設定] FPS 上限（0：不限制）：自動畫質判斷「太卡」的標準跟著上限調整

    this._frames = 0;
    this._time = 0;
    this._lowSeconds = 0;
    this._highSeconds = 0;
    this._cooldown = 0;
  }

  get level() {
    return LEVELS[this.index];
  }

  get pixelRatio() {
    const level = this.level;
    const device = window.devicePixelRatio || 1;
    return Math.min(device, this.maxPixelRatio, level.maxPixelRatio) * level.scale;
  }

  setLevel(index) {
    const next = Math.min(LEVELS.length - 1, Math.max(0, index));
    if (next === this.index) return;
    this.index = next;
    this.onChange?.(this.level);
  }

  /**
   * @param {number} dt 這一格畫面實際經過的時間
   * @param {boolean} active 遊戲進行中才自動調整（暫停畫面不算）
   */
  update(dt, active) {
    this._frames++;
    this._time += dt;
    if (this._time < 1) return;

    this.fps = this._frames / this._time;
    this._frames = 0;
    this._time = 0;

    if (!this.adaptive || !active) {
      this._lowSeconds = 0;
      this._highSeconds = 0;
      return;
    }

    this._cooldown = Math.max(0, this._cooldown - 1);
    // [設定] 有 FPS 上限時（例如 30），用上限的比例判斷太卡／很順，不然會一直以為太卡而降低畫質
    const cap = this.fpsCap > 0 ? this.fpsCap : Infinity;
    const lowFps = Math.min(LOW_FPS, cap * 0.7);
    const highFps = Math.min(HIGH_FPS, cap * 0.93);
    if (this.fps < lowFps) {
      this._lowSeconds++;
      this._highSeconds = 0;
    } else if (this.fps > highFps) {
      this._highSeconds++;
      this._lowSeconds = 0;
    } else {
      this._lowSeconds = 0;
      this._highSeconds = 0;
    }

    if (this._lowSeconds >= SECONDS_BEFORE_DOWNGRADE && this.index < LEVELS.length - 1) {
      this._lowSeconds = 0;
      this._cooldown = UPGRADE_COOLDOWN;
      this.setLevel(this.index + 1);
    } else if (this._highSeconds >= SECONDS_BEFORE_UPGRADE && this._cooldown === 0 && this.index > 0) {
      this._highSeconds = 0;
      this._cooldown = UPGRADE_COOLDOWN;
      this.setLevel(this.index - 1);
    }
  }
}
