import { clamp } from '../utils/math.js';
import './touch.css';

/**
 * [手機觸控] 手機、平板用的觸控操作。
 *
 * - 左下角的搖桿：走路、開車（往上推是前進／油門，往下是後退／煞車，推到最邊邊會跑步）。
 *   手指放在左下角任何地方，搖桿就會移到手指下面（不用剛好按在圓圈上）。
 * - 在畫面其他地方滑動：轉動視角（和滑鼠一樣）。
 * - 右下角的按鈕：走路時「跳」，旁邊有車、店家、櫃台時出現「上車」「互動」；開車時「手煞車」「喇叭」「下車」「引擎」（V12 超跑）、「自動」（導航中，[自動駕駛]）。
 * - 右上角的按鈕：地圖、視角、快轉時間、天氣、聲音、暫停。
 * - 畫面下方的提示（「E 回家」「F 上車」）也可以直接點。
 *
 * 做法：按鈕和搖桿直接改 Input 的按鍵狀態（virtualKeys = 按住、tap = 按一下），
 * 遊戲其他地方照樣用 input.isDown／wasPressed，不用知道是鍵盤還是手指。
 */

const STICK_RADIUS = 56; // 搖桿可以推多遠（像素）
const DEAD_ZONE = 0.2; // 推不到這麼遠不算（避免手指輕輕放著就走）
const DIAGONAL = 0.38; // sin(22.5°)：8 個方向
const RUN_AT = 0.9; // 推到邊緣：跑步
const LOOK_SCALE = 1.5; // 手指滑動轉視角的靈敏度（相對於滑鼠移動同樣的距離）
const STICK_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft'];
const TOUCH_QUALITY = 2; // 手機、平板從「低」畫質開始（很順的話會自動調高）

/**
 * 按鈕：key 是對應的鍵盤按鍵（event.code）；hold 表示按住才有效；
 * mode 'foot'／'drive' 只在走路／開車時顯示；slot 是右下角的位置；
 * when：'F'／'E' 表示畫面下方的提示有這個鍵時才出現，'svj' 表示開 V12 超跑時才出現，
 *   'jobs' 表示有打工的地圖（信義區）才出現（[打工]）。
 */
const BUTTONS = [
  { id: 'jump', key: 'Space', label: '跳', mode: 'foot', slot: 'big', hold: true },
  { id: 'enter', key: 'KeyF', label: '上車', mode: 'foot', slot: 'a', when: 'F' },
  { id: 'interact', key: 'KeyE', label: '互動', mode: 'foot', slot: 'b', when: 'E' },
  { id: 'handbrake', key: 'Space', label: '手煞車', mode: 'drive', slot: 'big', hold: true },
  { id: 'horn', key: 'KeyH', label: '喇叭', mode: 'drive', slot: 'a', hold: true },
  { id: 'exit', key: 'KeyF', label: '下車', mode: 'drive', slot: 'b' },
  { id: 'engine', key: 'KeyI', label: '引擎', mode: 'drive', slot: 'c', when: 'svj' },
  // [飛機] 開飛機時的按鈕（搖桿：上下 = 油門、左右 = 傾斜轉彎）
  { id: 'planeBrake', key: 'Space', label: '煞車', mode: 'fly', slot: 'big', hold: true },
  { id: 'planeUp', key: 'ArrowUp', label: '抬頭', mode: 'fly', slot: 'b', hold: true },
  { id: 'planeDown', key: 'ArrowDown', label: '壓低', mode: 'fly', slot: 'a', hold: true },
  { id: 'planeExit', key: 'KeyF', label: '下飛機', mode: 'fly', slot: 'c' },
  { id: 'autopilot', key: 'KeyP', label: '自動', mode: 'drive', slot: 'd', when: 'autopilot' }, // [自動駕駛] 導航中才出現，和 P 一樣：自動駕駛開／關
  { id: 'kidnap', key: 'KeyU', label: '綁架', mode: 'drive', slot: 'e', when: 'kidnap' }, // [警察] 停在路人旁邊才出現，和 U 一樣：綁架／放人
  // [武器] 有武器才出現：換武器（＝Q）；拿著武器時「攻擊」（按住＝G，衝鋒槍連發）；拿著槍時「換彈」（＝C）
  { id: 'weapon', key: 'KeyQ', label: '武器', mode: 'foot', slot: 'w2', when: 'weapons' },
  { id: 'attack', key: 'KeyG', label: '攻擊', mode: 'foot', slot: 'w1', when: 'armed', hold: true },
  { id: 'reload', key: 'KeyC', label: '換彈', mode: 'foot', slot: 'w3', when: 'gun' },
  { id: 'view', key: 'KeyV', label: '視角', bar: true },
  { id: 'time', key: 'KeyT', label: '快轉', bar: true, hold: true },
  { id: 'weather', key: 'KeyR', label: '天氣', bar: true },
  { id: 'sound', key: 'KeyN', label: '聲音', bar: true },
  { id: 'sync', key: 'KeyY', label: '同步', bar: true }, // [即時天氣] 台北現在的時間和天氣
  { id: 'job', key: 'KeyJ', label: '打工', bar: true, when: 'jobs', ground: true }, // [打工] 信義區的打工選單
  { id: 'phone', key: 'KeyK', label: '手機', bar: true }, // [手機] GO Phone（再按一次收起來）
  { id: 'home', key: 'Digit0', label: '回家', bar: true, ground: true }, // [回家] 一鍵傳送回家（和 0 一樣）
  { id: 'pause', label: '暫停', bar: true, action: 'pause' },
];

/** 要不要用觸控操作：網址加 ?touch=1 一定用、?touch=0 一定不用；否則看主要的指標是不是手指（手機、平板） */
export function wantsTouch() {
  const param = new URLSearchParams(location.search).get('touch');
  if (param === '1') return true;
  if (param === '0') return false;
  return window.matchMedia?.('(pointer: coarse)').matches ?? false;
}

export class TouchControls {
  static QUALITY = TOUCH_QUALITY;

  constructor(game) {
    this.game = game;
    this.input = game.input;
    this.enabled = false;

    this._stick = null; // { id, cx, cy, x, y }：正在推搖桿的手指
    this._look = null; // { id, x, y }：正在轉視角的手指
    this._held = new Map(); // pointerId → 按住的鍵
    this._driving = null;
    this._promptHtml = null;
    this._promptKeys = new Set();
    this._shown = new Map(); // 按鈕 → 目前有沒有顯示
    this._engineOff = null;
    this._triedFullscreen = false;

    this._build();

    // 觸控筆電：本來用滑鼠，手指一碰螢幕就換成觸控操作
    this._autoEnable = (event) => {
      if (event.pointerType !== 'touch') return;
      window.removeEventListener('pointerdown', this._autoEnable, true);
      this.enable();
    };
    window.addEventListener('pointerdown', this._autoEnable, true);

    // 跳出視窗再回來：瀏覽器會自己離開全螢幕（上面多出網址列，畫面變矮）。手指再碰一下螢幕就切回全螢幕
    window.addEventListener('pointerdown', (event) => {
      if (!this._wantFullscreen || event.pointerType !== 'touch') return;
      if (document.fullscreenElement || document.webkitFullscreenElement) return;
      this._triedFullscreen = false;
      this.enterFullscreen();
    }, true);

    // 切到別的 App、來電：手指的狀態不會再傳過來，全部放開，角色才不會一直往前走
    window.addEventListener('blur', () => this.releaseAll());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.releaseAll();
    });
  }

  enable() {
    if (this.enabled) return;
    this.enabled = true;
    window.removeEventListener('pointerdown', this._autoEnable, true);
    document.getElementById('app')?.classList.add('is-touch');
    this.root.hidden = false;
    this.input.dragLook = true; // 沒有滑鼠可以鎖定：開始、關地圖時直接繼續遊戲
  }

  /** 第一次開始遊戲時切換成全螢幕（瀏覽器規定要在手指點擊的當下呼叫）；手機順便轉成橫的 */
  enterFullscreen() {
    if (this._triedFullscreen || !this.enabled) return;
    this._triedFullscreen = true;
    const el = document.documentElement;
    const request = el.requestFullscreen ?? el.webkitRequestFullscreen;
    if (!request || document.fullscreenElement || document.webkitFullscreenElement) return;
    try {
      const result = request.call(el, { navigationUI: 'hide' });
      result?.then?.(() => {
        this._wantFullscreen = true; // 全螢幕成功過：之後被切出去（跳出 App、轉螢幕）手指一碰就切回來
        const phone = Math.min(screen.width, screen.height) < 600; // 平板直的也能玩，只有手機轉橫的
        if (phone) screen.orientation?.lock?.('landscape')?.catch?.(() => {});
      })?.catch?.(() => {});
    } catch {
      // iPhone 的 Safari 不支援網頁全螢幕：照樣可以玩
    }
  }

  /** 每格畫面呼叫：走路／開車換一組按鈕，依照畫面下方的提示顯示「上車」「互動」 */
  update() {
    if (!this.enabled) return;
    const game = this.game;
    const copilot = game.mode === 'copilot'; // [副駕駛] 坐別人的飛機：只有「下飛機／跳傘」
    const flying = game.mode === 'flying' || copilot; // [飛機]
    const driving = game.mode === 'driving' || flying; // [飛機] 開飛機也算「在交通工具上」（走路的按鈕收起來）
    if (driving !== this._driving || flying !== this._flying) {
      this._driving = driving;
      this._flying = flying; // [飛機]
      this.root.classList.toggle('is-driving', driving);
      this.root.classList.toggle('is-flying', flying); // [飛機]
      this.releaseButtons(); // 上下車的瞬間按著的按鈕（跳、手煞車）放開
      this._applyStick();
    }

    const prompt = game.hud.el.prompt;
    const html = prompt.hidden ? '' : prompt.innerHTML;
    if (html !== this._promptHtml) {
      this._promptHtml = html;
      this._promptKeys = new Set([...html.matchAll(/<kbd>([A-Z])<\/kbd>/g)].map((m) => m[1]));
    }

    const car = driving ? game.vehicle : null;
    const autopilot = game.autopilot; // [自動駕駛]
    for (const { def, el } of this._buttons) {
      let show = !def.mode || def.mode === (flying ? 'fly' : driving ? 'drive' : 'foot'); // [飛機] 'fly'
      if (show && flying && def.ground) show = false; // [飛機] 開飛機時不能打工、不能傳送回家：不要佔位置
      if (show && copilot && def.mode === 'fly' && def.id !== 'planeExit') show = false; // [副駕駛]
      if (show && def.when === 'autopilot') show = Boolean(autopilot?.available && (autopilot.active || game.navigation?.target)); // [自動駕駛] 信義區、導航中（或已經在自動駕駛）
      else if (show && def.when === 'kidnap') show = Boolean(game.police?.kidnapReady); // [警察] 停在路人旁邊、或車上有人質
      else if (show && def.when === 'weapons') show = Boolean(game.weapons?.hasWeapon); // [武器]
      else if (show && def.when === 'armed') show = Boolean(game.weapons?.drawn); // [武器]
      else if (show && def.when === 'gun') show = game.weapons?.drawn?.kind === 'gun'; // [武器]
      else if (show && def.when) show = def.when === 'jobs' ? Boolean(game.jobs) : def.when === 'svj' ? Boolean(car?.custom) : this._promptKeys.has(def.when); // [打工] 'jobs'
      if (this._shown.get(el) !== show) {
        this._shown.set(el, show);
        el.hidden = !show;
      }
    }

    // [飛機] 停機坪的飛機旁邊：「上車」按鈕改成「開飛機」
    const plane = Boolean(!driving && game.transit?.pilot?.nearby && !game._nearbyVehicle);
    if (plane !== this._planeNear && this._byId.enter) {
      this._planeNear = plane;
      this._byId.enter.querySelector('.touch-btn-label').textContent = plane ? '開飛機' : '上車';
    }

    // [劫機] 觀光飛行客艙的駕駛艙門前：「互動」按鈕改成「劫機」（[跳傘] 艙門前是「跳傘」）
    const cabinDoor = game.interiors?.nearest?.data;
    const interactLabel = cabinDoor === 'cockpit' ? '劫機' : cabinDoor === 'jump' ? '跳傘' : '互動';
    if (interactLabel !== this._cockpitDoor && this._byId.interact) {
      this._cockpitDoor = interactLabel;
      this._byId.interact.querySelector('.touch-btn-label').textContent = interactLabel;
    }
    // [跳傘] 飛行中「下飛機」變「跳傘」；自由落體時「跳」變「開傘」
    const bail = flying && Boolean(copilot ? game.multiplayer?.players.get(game.multiplayer.planes.cop?.id)?.avatar.state?.ab : game.transit?.pilot?.airborne);
    if (bail !== this._bail && this._byId.planeExit) {
      this._bail = bail;
      this._byId.planeExit.querySelector('.touch-btn-label').textContent = bail ? '跳傘' : '下飛機';
    }
    const chute = game.skydive?.state === 'free';
    if (chute !== this._chute && this._byId.jump) {
      this._chute = chute;
      this._byId.jump.querySelector('.touch-btn-label').textContent = chute ? '開傘' : '跳';
    }

    // V12 超跑的引擎按鈕：熄火時顯示「發動」並且閃一下提醒
    const off = car?.custom ? (car.spec.custom === 'p1' ? !car.drivetrain.ready : ['off', 'stopping'].includes(car.drivetrain?.state)) : null; // [P1 超跑] 油電超跑看 READY（純電模式引擎不轉也算發動）
    if (off !== this._engineOff) {
      this._engineOff = off;
      const el = this._byId.engine;
      el.querySelector('.touch-btn-label').textContent = off ? '發動' : '熄火';
      el.classList.toggle('is-attention', Boolean(off));
    }

    // [自動駕駛] 自動駕駛中：按鈕變成「停止」並亮藍色
    const auto = Boolean(autopilot?.active);
    if (auto !== this._autoOn) {
      this._autoOn = auto;
      const el = this._byId.autopilot;
      el.querySelector('.touch-btn-label').textContent = auto ? '停止' : '自動';
      el.classList.toggle('is-autopilot', auto);
    }
    // [警察] 車上有人質：按鈕變成「放人」
    const hostage = Boolean(game.police?.hostage);
    if (hostage !== this._hostageOn && this._byId.kidnap) {
      this._hostageOn = hostage;
      this._byId.kidnap.querySelector('.touch-btn-label').textContent = hostage ? '放人' : '綁架';
    }
  }

  /** 放開所有手指（切換 App、暫停） */
  releaseAll() {
    this.releaseButtons();
    this._endStick();
    this._look = null;
  }

  releaseButtons() {
    for (const key of this._held.values()) this.input.virtualKeys.delete(key);
    this._held.clear();
    for (const { el } of this._buttons) el.classList.remove('is-pressed');
  }

  // ---------- 畫面 ----------

  _build() {
    const root = document.createElement('div');
    root.className = 'touch-ui';
    root.hidden = true;

    // 左下角：搖桿（手指放在這一區任何地方都可以）
    const zone = document.createElement('div');
    zone.className = 'touch-stick-zone';
    const base = document.createElement('div');
    base.className = 'touch-stick';
    const knob = document.createElement('div');
    knob.className = 'touch-stick-knob';
    base.append(knob);
    zone.append(base);
    zone.addEventListener('pointerdown', (e) => this._onStickDown(e));
    zone.addEventListener('pointermove', (e) => this._onStickMove(e));
    zone.addEventListener('pointerup', (e) => this._onStickUp(e));
    zone.addEventListener('pointercancel', (e) => this._onStickUp(e));
    zone.addEventListener('contextmenu', (e) => e.preventDefault());

    // 右下角：動作按鈕；右上角：地圖、視角…
    const actions = document.createElement('div');
    actions.className = 'touch-actions';
    const bar = document.createElement('div');
    bar.className = 'touch-bar';
    this._buttons = [];
    this._byId = {};
    for (const def of BUTTONS) {
      const el = this._makeButton(def);
      (def.bar ? bar : actions).append(el);
      this._buttons.push({ def, el });
      this._byId[def.id] = el;
    }

    root.append(zone, actions, bar);
    (document.getElementById('hud') ?? document.body).append(root);
    this.root = root;
    this.el = { zone, base, knob };

    // 在畫面空白的地方滑動：轉動視角（滑鼠由 Input 處理，這裡只管手指和觸控筆）
    const canvas = this.game.renderer.domElement;
    canvas.addEventListener('pointerdown', (e) => this._onLookDown(e));
    canvas.addEventListener('pointermove', (e) => this._onLookMove(e));
    canvas.addEventListener('pointerup', (e) => this._onLookUp(e));
    canvas.addEventListener('pointercancel', (e) => this._onLookUp(e));

    // [地圖導航] 點左上角的小地圖：打開全螢幕地圖（和 M 一樣；手機不用另外一顆「地圖」按鈕）
    const minimap = document.getElementById('minimap');
    minimap?.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      e.stopPropagation();
      this.input.tap('KeyM');
    });

    // 畫面下方的提示（「E 回家」「F 上車」）可以直接點
    const prompt = this.game.hud.el.prompt;
    prompt.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      const action = e.target.closest?.('[data-key]') ?? prompt.querySelector('[data-key]');
      if (action) this.input.tap(action.dataset.key);
    });
  }

  _makeButton(def) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = def.bar ? 'touch-btn touch-bar-btn' : `touch-btn touch-act touch-slot-${def.slot}`;
    if (def.mode) el.dataset.mode = def.mode;
    const label = document.createElement('span');
    label.className = 'touch-btn-label';
    label.textContent = def.label;
    el.append(label);
    const letter = /^Key([A-Z])$/.exec(def.key ?? '')?.[1];
    if (letter) {
      const key = document.createElement('span');
      key.className = 'touch-btn-key';
      key.textContent = letter; // 和畫面上的提示對得起來（例如「按 I 發動」）
      el.append(key);
    }
    el.addEventListener('pointerdown', (e) => this._onButtonDown(e, def, el));
    el.addEventListener('pointerup', (e) => this._onButtonUp(e, def, el));
    el.addEventListener('pointercancel', (e) => this._onButtonUp(e, def, el));
    el.addEventListener('lostpointercapture', (e) => this._onButtonUp(e, def, el));
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    return el;
  }

  // ---------- 按鈕 ----------

  _onButtonDown(event, def, el) {
    event.preventDefault();
    event.stopPropagation();
    capture(el, event.pointerId);
    el.classList.add('is-pressed');
    if (def.action === 'pause') {
      this.releaseAll();
      if (this.game.playing) this.game._setPlaying(false);
      return;
    }
    this.input.tap(def.key);
    if (def.hold) {
      this._held.set(event.pointerId, def.key);
      this.input.virtualKeys.add(def.key);
    }
  }

  _onButtonUp(event, def, el) {
    el.classList.remove('is-pressed');
    const key = this._held.get(event.pointerId);
    if (key === undefined) return;
    this._held.delete(event.pointerId);
    if (![...this._held.values()].includes(key)) this.input.virtualKeys.delete(key);
  }

  // ---------- 搖桿 ----------

  _onStickDown(event) {
    if (this._stick) return; // 已經有一根手指在推了
    event.preventDefault();
    const rect = this.el.zone.getBoundingClientRect();
    const r = STICK_RADIUS + 8;
    // 搖桿移到手指下面（整個圓圈留在這一區裡面）
    const cx = clamp(event.clientX, rect.left + r, Math.max(rect.left + r, rect.right - r));
    const cy = clamp(event.clientY, rect.top + r, Math.max(rect.top + r, rect.bottom - r));
    this._stick = { id: event.pointerId, cx, cy, x: 0, y: 0 };
    capture(this.el.zone, event.pointerId);
    const base = this.el.base;
    base.classList.add('is-active');
    base.style.left = `${cx - rect.left}px`;
    base.style.top = `${cy - rect.top}px`;
    base.style.bottom = 'auto';
    this._onStickMove(event);
  }

  _onStickMove(event) {
    const stick = this._stick;
    if (!stick || event.pointerId !== stick.id) return;
    let dx = event.clientX - stick.cx;
    let dy = event.clientY - stick.cy;
    const length = Math.hypot(dx, dy);
    if (length > STICK_RADIUS) {
      dx *= STICK_RADIUS / length;
      dy *= STICK_RADIUS / length;
    }
    stick.x = dx / STICK_RADIUS;
    stick.y = dy / STICK_RADIUS;
    this.el.knob.style.transform = `translate(${dx}px, ${dy}px)`;
    this._applyStick();
  }

  _onStickUp(event) {
    if (!this._stick || event.pointerId !== this._stick.id) return;
    this._endStick();
  }

  _endStick() {
    this._stick = null;
    const { base, knob } = this.el;
    base.classList.remove('is-active', 'is-running');
    base.style.left = '';
    base.style.top = '';
    base.style.bottom = '';
    knob.style.transform = '';
    this._applyStick();
  }

  /** 搖桿的方向 → 按住哪些方向鍵（8 個方向；走路時推到邊緣再加上 Shift 跑步） */
  _applyStick() {
    const keys = new Set();
    const stick = this._stick;
    if (stick) {
      const m = Math.hypot(stick.x, stick.y);
      if (m > DEAD_ZONE) {
        const nx = stick.x / m;
        const ny = stick.y / m;
        if (ny < -DIAGONAL) keys.add('KeyW');
        if (ny > DIAGONAL) keys.add('KeyS');
        if (nx < -DIAGONAL) keys.add('KeyA');
        if (nx > DIAGONAL) keys.add('KeyD');
        if (m > RUN_AT && this.game.mode === 'onFoot') keys.add('ShiftLeft'); // [飛機] 開飛機時也不加 Shift
      }
    }
    for (const key of STICK_KEYS) {
      if (keys.has(key)) this.input.virtualKeys.add(key);
      else this.input.virtualKeys.delete(key);
    }
    this.el.base.classList.toggle('is-running', keys.has('ShiftLeft'));
  }

  // ---------- 轉動視角 ----------

  _onLookDown(event) {
    if (!this.enabled || event.pointerType === 'mouse' || this._look) return;
    event.preventDefault();
    this._look = { id: event.pointerId, x: event.clientX, y: event.clientY };
    capture(event.currentTarget, event.pointerId);
  }

  _onLookMove(event) {
    const look = this._look;
    if (!look || event.pointerId !== look.id) return;
    this.input.addLook((event.clientX - look.x) * LOOK_SCALE, (event.clientY - look.y) * LOOK_SCALE);
    look.x = event.clientX;
    look.y = event.clientY;
  }

  _onLookUp(event) {
    if (this._look && event.pointerId === this._look.id) this._look = null;
  }
}

/** 手指滑出按鈕外也繼續追蹤（合成的事件或舊瀏覽器不支援時就算了） */
function capture(el, pointerId) {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // 不支援：手指滑出去時 pointerup 可能收不到，lostpointercapture／blur 會補放開
  }
}
