import { clamp } from '../utils/math.js';
import { touchHint } from './touchHint.js'; // [手機觸控]

const PROMPTS = {
  enter: '<kbd>F</kbd> 上車',
  exiting: '減速中…停下後就會下車（再按 <kbd>F</kbd> 取消）',
};

/**
 * 遊戲介面：載入畫面、開始／暫停畫面、準心、狀態列、操作提示、車速表與提示訊息。
 * 畫面結構寫在 index.html，這裡只負責切換顯示與更新文字。
 */
export class HUD {
  constructor() {
    const byId = (id) => document.getElementById(id);
    this.el = {
      hud: byId('hud'),
      statsMain: byId('hud-stats-main'),
      statsSub: byId('hud-stats-sub'),
      crosshair: byId('crosshair'),
      prompt: byId('hud-prompt'),
      speed: byId('hud-speed'),
      speedValue: byId('hud-speed-value'),
      gear: byId('hud-gear'),
      hintFoot: byId('hint-foot'),
      hintDrive: byId('hint-drive'),
      overlay: byId('overlay'),
      subtitle: byId('overlay-subtitle'),
      mapCredit: byId('map-credit'),
      overlayCredit: byId('overlay-credit'),
      loading: byId('loading'),
      loadingFill: byId('loading-fill'),
      loadingText: byId('loading-text'),
      start: byId('start-button'),
      error: byId('overlay-error'),
      toast: byId('toast'),
      minimap: byId('minimap'),
      money: byId('hud-money'),
      moneyDelta: byId('hud-money-delta'),
      mission: byId('hud-mission'),
      missionTitle: byId('hud-mission-title'),
      missionText: byId('hud-mission-text'),
      missionTime: byId('hud-mission-time'),
      health: byId('hud-health'),
      healthFill: byId('hud-health-fill'),
      fade: byId('fade'),
      wasted: byId('wasted'),
      wastedText: byId('wasted-text'),
      hintDoor: byId('hint-door'),
      controlsDoor: byId('controls-door'),
      hintJob: byId('hint-job'), // [打工]
      hintJobDrive: byId('hint-job-drive'), // [打工]
      controlsJob: byId('controls-job'), // [打工]
    };
    this._missionKey = '';
    this.showFps = true; // [設定] 右上角顯示 FPS 和畫質
    this._ready = false;
    this._startHandler = null;
    this._toastTimer = 0;
    this._wastedTimer = 0;
    this._fadeTimer = 0;
    this._speed = null;
    this._reverse = null;

    // 準備完成後，點擊畫面任何地方都能開始
    this.el.overlay.addEventListener('click', () => {
      if (this._ready) this._startHandler?.();
    });
  }

  onStart(handler) {
    this._startHandler = handler;
  }

  setLoading(progress, text) {
    this.el.loadingFill.style.width = `${Math.round(clamp(progress, 0, 1) * 100)}%`;
    this.el.loadingText.textContent = text;
  }

  showReady() {
    this._ready = true;
    this.el.loading.hidden = true;
    this.el.start.hidden = false;
    this.el.start.textContent = '點擊開始探索';
    this.el.overlay.classList.add('is-ready');
  }

  showPlaying() {
    this.el.overlay.classList.add('is-hidden');
    this.el.hud.classList.remove('is-hidden');
    this.el.start.blur();
  }

  /** 地圖名稱（開始畫面的副標題）與資料來源標示（開放資料授權規定要標示） */
  setMap(name, credit) {
    this._mapName = name;
    if (name) this.el.subtitle.textContent = name;
    this.el.overlay.classList.toggle('is-real-map', Boolean(name)); // [預設地圖] 真實地圖：藏起只有棋盤城市才有的說明（光柱任務）
    this._mapCredit = credit ?? '';
    this._renderCredit();
  }

  /** [即時天氣] 用了即時天氣時，資料來源加上「天氣：Open-Meteo.com」（CC BY 4.0 規定要標示） */
  setWeatherCredit(credit) {
    this._weatherCredit = credit ?? '';
    this._renderCredit();
  }

  _renderCredit() {
    const credit = [this._mapCredit, this._weatherCredit].filter(Boolean).join(' · ');
    for (const el of [this.el.mapCredit, this.el.overlayCredit]) {
      el.textContent = credit;
      el.hidden = !credit;
    }
  }

  showPaused() {
    this.el.subtitle.textContent = '已暫停';
    this.el.start.textContent = '繼續探索';
    this.el.overlay.classList.remove('is-hidden');
    this.el.hud.classList.add('is-hidden');
  }

  setStats({ time, fps, quality, x, z, speedKmh, state }) {
    this.el.statsMain.textContent = this.showFps ? `${time} · ${Math.round(fps)} FPS · 畫質 ${quality}` : time; // [設定] 可以關掉 FPS 顯示
    this.el.statsSub.textContent = `X ${Math.round(x)}  Z ${Math.round(z)} · ${Math.round(speedKmh)} km/h · ${state}`;
  }

  /** 切換走路／開車的操作提示；crosshair 控制準心（只有第一人稱走路時顯示）；speed 畫面上的時速表（駕駛座視角看儀表板，不用顯示） */
  setMode({ driving, crosshair, speed = driving }) {
    this.el.hintFoot.hidden = driving;
    this.el.hintDrive.hidden = !driving;
    this.el.speed.hidden = !speed;
    this.el.crosshair.hidden = !crosshair;
    this._speed = null;
  }

  /** 畫面下方的互動提示：'enter' 可以上車、'exiting' 正在減速準備下車、null 隱藏 */
  setPrompt(kind, custom = null) {
    const html = custom ?? (kind ? PROMPTS[kind] : null);
    this.el.prompt.hidden = !html;
    // [手機觸控] 每一段「<kbd>E</kbd> 回家」包成可以點的區塊：手機上直接點提示，就等於按那個鍵
    if (html) this.el.prompt.innerHTML = html.split('　').map(wrapPromptAction).join('　');
  }

  /** 車速表（km/h，倒車時為負） */
  setSpeed(kmh) {
    const value = Math.round(Math.abs(kmh));
    const reverse = kmh < -1;
    if (value !== this._speed) {
      this._speed = value;
      this.el.speedValue.textContent = String(value);
    }
    if (reverse !== this._reverse) {
      this._reverse = reverse;
      this.el.gear.textContent = reverse ? 'R' : 'D';
      this.el.gear.classList.toggle('is-reverse', reverse);
    }
  }

  /** 'pointer'：鎖定滑鼠轉動視角；'drag'：按住左鍵拖曳轉動視角（備用模式） */
  setLookMode(mode) {
    const drag = mode === 'drag';
    const label = drag ? '<kbd>左鍵拖曳</kbd>' : '<kbd>滑鼠</kbd>';
    document.getElementById('hud-hint-look').innerHTML = `${label} 轉動視角`;
    document.getElementById('controls-look').innerHTML = `<span class="keys">${label}</span>轉動視角`;
    document.getElementById('app').classList.toggle('is-drag-look', drag);
  }

  /** 右上角的錢；delta 是剛剛賺到的錢（會跳出「+$350」） */
  setMoney(amount, delta = 0) {
    this.el.money.textContent = `$${amount.toLocaleString('en-US')}`;
    if (delta !== 0) {
      const el = this.el.moneyDelta;
      el.textContent = `${delta > 0 ? '+' : '-'}$${Math.abs(delta).toLocaleString('en-US')}`;
      el.classList.toggle('is-negative', delta < 0);
      el.classList.remove('is-visible');
      void el.offsetWidth; // 重新播放動畫
      el.classList.add('is-visible');
    }
  }

  /** 右上角的生命值（0～1）；hurt 為 true 時閃一下紅光 */
  setHealth(fraction, hurt = false) {
    const value = clamp(fraction, 0, 1);
    const { health, healthFill } = this.el;
    healthFill.style.width = `${Math.round(value * 100)}%`;
    health.classList.toggle('is-low', value < 0.3);
    if (hurt) {
      health.classList.remove('is-hurt');
      void health.offsetWidth; // 重新播放動畫
      health.classList.add('is-hurt');
    }
  }

  /** 左上角的任務說明；null 表示沒有任務 */
  setMission(mission) {
    const { el } = this;
    if (!mission) {
      el.mission.hidden = true;
      this._missionKey = '';
      return;
    }
    const key = `${mission.title}|${mission.text}|${mission.time}|${mission.warn}`;
    if (key === this._missionKey) return;
    this._missionKey = key;
    el.mission.hidden = false;
    el.missionTitle.textContent = mission.title;
    el.missionText.textContent = mission.text;
    el.missionTime.textContent = mission.time;
    el.missionTime.classList.toggle('is-warning', mission.warn);
  }

  showToast(message, duration = 2800) {
    const { toast } = this.el;
    toast.textContent = touchHint(message); // [手機觸控] 手機上「按 I 發動」→「點「發動」」
    toast.classList.add('is-visible');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => toast.classList.remove('is-visible'), duration);
  }

  /** 生命值歸零時畫面慢慢變暗，顯示「送醫中…」；text 是下面的小字（null 表示不改） */
  setWasted(visible, text = null) {
    const { wasted, wastedText } = this.el;
    clearTimeout(this._wastedTimer);
    if (text !== null) wastedText.textContent = text;
    if (visible) {
      wasted.hidden = false;
      void wasted.offsetWidth; // 先顯示再加 class，淡入動畫才會播放
      wasted.classList.add('is-visible');
    } else {
      wasted.classList.remove('is-visible');
      this._wastedTimer = setTimeout(() => (wasted.hidden = true), 1300);
    }
  }

  /** 進出建築時畫面先變黑、換好場景再亮回來 */
  setFade(visible) {
    const { fade } = this.el;
    clearTimeout(this._fadeTimer);
    if (visible) {
      fade.hidden = false;
      void fade.offsetWidth; // 先顯示再加 class，淡入動畫才會播放
      fade.classList.add('is-visible');
    } else {
      fade.classList.remove('is-visible');
      this._fadeTimer = setTimeout(() => (fade.hidden = true), 400);
    }
  }

  /** 這張地圖有沒有可以按 E 使用的店家（操作說明裡的 E 鍵） */
  setDoorsAvailable(available) {
    this.el.hintDoor.hidden = !available;
    this.el.controlsDoor.hidden = !available;
  }

  /** [打工] 有打工的地圖（信義區）才顯示 J 鍵說明 */
  setJobsAvailable(available) {
    for (const el of [this.el.hintJob, this.el.hintJobDrive, this.el.controlsJob]) if (el) el.hidden = !available;
  }

  showError(message) {
    this._ready = false;
    this.el.loading.hidden = true;
    this.el.start.hidden = true;
    this.el.error.hidden = false;
    this.el.error.textContent = message;
    this.el.overlay.classList.remove('is-hidden', 'is-ready');
    this.el.hud.classList.add('is-hidden');
  }
}

/** [手機觸控] 「<kbd>E</kbd> 回家」→ 加上 data-key="KeyE"（TouchControls 點這一段就是按 E） */
function wrapPromptAction(part) {
  const key = /<kbd>([A-Z])<\/kbd>/.exec(part)?.[1];
  return key ? `<span class="hud-prompt-action" data-key="Key${key}">${part}</span>` : part;
}
