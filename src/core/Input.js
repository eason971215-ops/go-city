import { KeyBindings } from './KeyBindings.js'; // [自定義按鍵]

/** 遊戲會用到的按鍵：遊戲進行中，阻止瀏覽器對這些按鍵的預設動作（例如捲動頁面） */
const GAME_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Space', 'ShiftLeft', 'ShiftRight',
  'KeyF', 'KeyV', 'KeyT', 'KeyR', 'KeyH', 'KeyM', 'KeyN', // [地圖導航] M 地圖、N 聲音
  'KeyY', // [即時天氣] Y：台北現在的時間和天氣（同步開／關）
  'KeyJ', // [打工] J：打工選單
  'KeyK', // [手機] K：GO Phone
  'KeyL', // [相機] L：手電筒（開車時是車燈）
  'Digit0', 'Numpad0', 'Home', // [回家] 0：一鍵傳送回家
  'KeyQ', 'KeyX', 'KeyC', 'KeyG', // [武器] Q 換武器、X 收起、C 換彈匣、G 攻擊
]);

/** 部分瀏覽器偶爾會回報異常巨大的滑鼠位移，超過這個值就忽略 */
const MAX_MOUSE_DELTA = 300;
const LOCK_TIMEOUT = 2000;

/**
 * [自定義按鍵] 把 event.code 換成遊戲認得的按鍵；玩家實際按的鍵留在 event.physicalCode。打字的時候不換。
 * 程式一載入就註冊（在捕獲階段）：一定要比所有聽鍵盤的程式（地圖比 Input 更早建立）先執行，它們拿到的才是換過的按鍵。
 */
const bindings = new KeyBindings();
function translateKey(event) {
  const physical = event.code;
  const code = bindings.translate(physical);
  if (code === physical) return;
  const { target } = event;
  if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !/^(range|checkbox)$/.test(target.type))) return;
  Object.defineProperty(event, 'physicalCode', { value: physical });
  Object.defineProperty(event, 'code', { value: code });
}
for (const type of ['keydown', 'keyup']) window.addEventListener(type, translateKey, true);

/**
 * 鍵盤與滑鼠輸入。
 *
 * - 使用 event.code（實體按鍵位置），不受中文輸入法或鍵盤配置影響。
 * - 滑鼠視角使用 Pointer Lock：點擊畫面後游標會隱藏並鎖定，按 Esc 解除。
 * - 備用模式（dragLook）：瀏覽器不支援鎖定滑鼠時，改用「按住左鍵拖曳」轉動視角。
 */
export class Input {
  constructor(lockElement) {
    this.lockElement = lockElement;
    this.bindings = bindings; // [自定義按鍵]
    this.keys = new Set();
    this.pressed = new Set();
    this.isLocked = false;
    this.dragLook = false;
    this.virtualKeys = new Set(); // [手機觸控] 搖桿、觸控按鈕按住的鍵（TouchControls 管理）

    this.onLockChange = null;
    this.onLockError = null;
    this.onEscape = null;

    this._mouse = { x: 0, y: 0 };
    this._mouseOut = { x: 0, y: 0 };
    this._dragging = false;
    this._lockPending = false;
    this._lockTimer = 0;

    this._listeners = [
      [window, 'keydown', (e) => this._onKeyDown(e)],
      [window, 'keyup', (e) => this.keys.delete(e.code)],
      [window, 'blur', () => this._clear()],
      [window, 'mouseup', (e) => this._onMouseUp(e)],
      [document, 'mousemove', (e) => this._onMouseMove(e)],
      [document, 'pointerlockchange', () => this._onLockChange()],
      [document, 'pointerlockerror', (e) => this._reportLockError(e)],
      [lockElement, 'mousedown', (e) => this._onMouseDown(e)],
      [lockElement, 'contextmenu', (e) => e.preventDefault()],
    ];
    for (const [target, type, handler] of this._listeners) target.addEventListener(type, handler);
  }

  /** 按鍵目前是否被按住 */
  isDown(code) {
    return this.keys.has(code) || this.virtualKeys.has(code); // [手機觸控] 觸控按鈕按住也算
  }

  /** 按鍵是否「在這一格畫面」剛被按下 */
  wasPressed(code) {
    return this.pressed.has(code);
  }

  /** [手機觸控] 觸控按鈕按一下：這一格畫面 wasPressed 會是 true（和鍵盤按下去一樣） */
  tap(code) {
    this.pressed.add(code);
  }

  /** [手機觸控] 手指滑動轉視角：和滑鼠移動一樣累積 */
  addLook(dx, dy) {
    this._mouse.x += dx;
    this._mouse.y += dy;
  }

  /** 取出累積的滑鼠位移（取出後歸零） */
  consumeMouseDelta() {
    this._mouseOut.x = this._mouse.x;
    this._mouseOut.y = this._mouse.y;
    this._mouse.x = 0;
    this._mouse.y = 0;
    return this._mouseOut;
  }

  /** 每格畫面結束時呼叫 */
  endFrame() {
    this.pressed.clear();
  }

  /** 鎖定滑鼠（必須在使用者點擊時呼叫）；失敗會呼叫 onLockError */
  requestLock() {
    if (this.isLocked || this._lockPending) return;
    const element = this.lockElement;
    if (typeof element.requestPointerLock !== 'function') {
      this.onLockError?.(new Error('此瀏覽器不支援 Pointer Lock'));
      return;
    }
    this._lockPending = true;
    clearTimeout(this._lockTimer);
    this._lockTimer = setTimeout(() => (this._lockPending = false), LOCK_TIMEOUT);
    try {
      const result = element.requestPointerLock();
      if (result && typeof result.catch === 'function') result.catch((error) => this._reportLockError(error));
    } catch (error) {
      this._reportLockError(error);
    }
  }

  releaseLock() {
    if (this.isLocked) document.exitPointerLock();
  }

  dispose() {
    for (const [target, type, handler] of this._listeners) target.removeEventListener(type, handler);
  }

  _onKeyDown(event) {
    if (event.code === 'Escape' && !this.isLocked) this.onEscape?.();
    if ((this.isLocked || this.dragLook) && (GAME_KEYS.has(event.code) || event.physicalCode)) event.preventDefault();
    if (!event.repeat) this.pressed.add(event.code);
    this.keys.add(event.code);
  }

  _onMouseDown(event) {
    if (this.dragLook && event.button === 0) this._dragging = true;
    // [武器] 鎖定滑鼠時：左鍵 = 'Mouse0'（攻擊）、右鍵 = 'Mouse2'，和按鍵一樣用 isDown／wasPressed
    if (this.isLocked && (event.button === 0 || event.button === 2)) {
      const code = `Mouse${event.button}`;
      this.pressed.add(code);
      this.keys.add(code);
    }
  }

  _onMouseUp(event) {
    this._dragging = false;
    this.keys.delete(`Mouse${event.button}`); // [武器]
  }

  _onMouseMove(event) {
    if (!this.isLocked && !this._dragging) return;
    const dx = event.movementX;
    const dy = event.movementY;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    if (Math.abs(dx) > MAX_MOUSE_DELTA || Math.abs(dy) > MAX_MOUSE_DELTA) return;
    this._mouse.x += dx;
    this._mouse.y += dy;
  }

  _onLockChange() {
    this._lockPending = false;
    clearTimeout(this._lockTimer);
    const locked = document.pointerLockElement === this.lockElement;
    if (locked === this.isLocked) return;
    this.isLocked = locked;
    this._clear();
    this.onLockChange?.(locked);
  }

  /** Promise 失敗與 pointerlockerror 事件可能同時發生，只回報一次 */
  _reportLockError(error) {
    if (!this._lockPending) return;
    this._lockPending = false;
    clearTimeout(this._lockTimer);
    console.warn('[GO CITY] 無法鎖定滑鼠：', error);
    this.onLockError?.(error);
  }

  /** 視窗失去焦點或切換模式時清空輸入，避免角色一直往前走停不下來 */
  _clear() {
    this.keys.clear();
    this.pressed.clear();
    this._dragging = false;
    this._mouse.x = 0;
    this._mouse.y = 0;
  }
}
