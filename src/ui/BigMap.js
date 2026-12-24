import { USES } from '../game/Places.js';
import { NAV_COLOR, formatDistance } from '../game/Navigation.js';
import { clamp } from '../utils/math.js';
import './bigmap.css';

/**
 * [地圖導航] 全螢幕地圖（按 M 打開；再按 M 或 Esc 關閉）：
 * - 拖曳移動、滾輪縮放（也可以用方向鍵／WASD 移動、＋／－ 縮放）
 * - 地點標誌：真實地圖的醫院、警察局、銀行、超商、餐廳…（名稱和遊戲裡的招牌一樣）、捷運出入口；
 *   還有自己的家、自己的車、任務標記、導航目的地
 * - 點標誌：顯示名稱、地址、沿著道路的距離和路線預覽，按「導航到這裡」就開始導航
 *   （地圖會關掉，馬上出發，小地圖上會有藍色路線）；點地圖上空白的地方也可以導航到那個位置
 * - 左邊的分類可以開關；標誌太擠時只畫比較重要的，放大就會看到更多
 * 打開時遊戲暫停；放開／鎖定滑鼠由 Game.js 處理（_openMap、_closeMap，關掉時呼叫 onClose）。
 */

const OPEN_ZOOM = 1.1; // 第一次打開時的比例：每公尺幾個像素
const MAX_ZOOM = 4;
const FIT = 0.92; // 最小比例：整張地圖剛好放得下再小一點
const MARKER_R = 11; // 標誌半徑（像素）
const MARKER_GAP = 25; // 兩個標誌至少隔幾個像素，太擠就只畫比較重要的
const CLICK_SLOP = 6; // 按下到放開移動不到幾個像素算「點一下」（不是拖曳）
const HIT_R = 15; // 點在標誌附近幾個像素內都算點到
const PAN_SPEED = 650; // 方向鍵移動速度（像素／秒）
const HELP = '拖曳移動・滾輪縮放・點標誌（或地圖上任何地方）可以導航・M／Esc 關閉';
const TOUCH_HELP = '拖曳移動・兩指拉開放大、捏合縮小・點標誌（或地圖上任何地方）可以導航'; // [手機觸控]
const LEGEND_KEY = 'gocity.mapLegend'; // 標誌分類收起來／打開（記在瀏覽器裡）
const OUTSIDE = '#2f3a30';
const MISSION_ROUTE = '#b56cff';
const FONT = '"Microsoft JhengHei", "PingFang TC", "Noto Sans TC", "Segoe UI", sans-serif';
const TAU = Math.PI * 2;

const PAN_KEYS = {
  ArrowUp: [0, -1],
  KeyW: [0, -1],
  ArrowDown: [0, 1],
  KeyS: [0, 1],
  ArrowLeft: [-1, 0],
  KeyA: [-1, 0],
  ArrowRight: [1, 0],
  KeyD: [1, 0],
};

/** 標誌分類（左邊可以開關）：越前面越重要，太擠時先畫；地圖縮得比 minZoom 小就先不畫 */
const GROUPS = [
  { id: 'airport', label: '松山機場', uses: ['airport'], show: true, minZoom: 0 }, // [機場] 航廈和停機坪（開飛機）：地圖縮到最小也看得到
  { id: 'health', label: '醫院／診所／藥局', uses: ['hospital', 'clinic', 'pharmacy'], show: true, minZoom: 0 },
  { id: 'safety', label: '警察局／消防局', uses: ['police', 'fire'], show: true, minZoom: 0 },
  { id: 'money', label: '銀行／郵局', uses: ['bank', 'post'], show: true, minZoom: 0 },
  { id: 'car', label: '汽車行（買車）', uses: ['car_dealer'], show: true, minZoom: 0 },
  { id: 'scooter', label: '機車行（只賣機車）', uses: ['scooter_dealer'], show: true, minZoom: 0 },
  { id: 'weapons', label: '武器行（刀、槍、子彈）', uses: ['weapons'], show: true, minZoom: 0 }, // [武器]
  { id: 'daily', label: '便利商店／超市', uses: ['convenience', 'supermarket'], show: true, minZoom: 0.45 },
  { id: 'mrt', label: '捷運出入口', uses: ['station'], show: true, minZoom: 0.45 },
  { id: 'shop', label: '購物', uses: ['mall', 'clothes', 'electronics', 'books', 'store'], show: true, minZoom: 0.6 },
  { id: 'fun', label: '旅館／電影院／美髮', uses: ['hotel', 'cinema', 'gym', 'salon'], show: true, minZoom: 0.6 },
  { id: 'food', label: '餐廳／咖啡／酒吧', uses: ['restaurant', 'cafe', 'bar'], show: true, minZoom: 0.8 },
  { id: 'other', label: '學校／廟宇／機關', uses: ['school', 'temple', 'government', 'office'], show: false, minZoom: 0.8 },
];

export class BigMap {
  /** game 需要：world、minimap（mapImage()、home、markers、route）、navigation、playerCar、mode、vehicle、_worldPosition() */
  constructor(game) {
    this.game = game;
    this.isOpen = false;
    this.onClose = null; // Game.js：關掉地圖後繼續遊戲
    this.cx = 0; // 畫面中心（世界座標，公尺）
    this.cz = 0;
    this.zoom = OPEN_ZOOM; // 每公尺幾個像素
    this._image = game.minimap.mapImage();
    this._corePlaces = collectPlaces(game.world);
    this._places = this._corePlaces; // [北台灣] 打開地圖時加上玩家附近、信義區外面的店（_refreshPlaces）
    this._chipCounts = new Map(); // 分類 → 顯示有幾個的文字
    this._visible = new Set(GROUPS.filter((group) => group.show).map((group) => group.id));
    this._w = 1;
    this._h = 1;
    this._dpr = 1;
    this._minZoom = 0.2;
    this._drawn = []; // 這次畫出來、可以點的標誌 { x, y, item }
    this._cells = new Map(); // 已經畫了標誌的位置（避免重疊）
    this._hover = null;
    this._popup = null; // { item, preview, loading（北台灣的路網還在下載）, beyond（整個地圖外面） }
    this._press = null;
    this._held = new Set();
    this._dirty = false;
    this._raf = 0;
    this._last = 0;
    this._openedAt = 0;
    this._loop = this._loop.bind(this);
    this._build();
  }

  open() {
    if (this.isOpen) return;
    this.isOpen = true;
    this._openedAt = performance.now();
    this.el.root.hidden = false;
    const touch = document.getElementById('app')?.classList.contains('is-touch');
    this.el.help.textContent = touch ? TOUCH_HELP : HELP; // [手機觸控]
    if (this._legendOpen === undefined) this._setLegendOpen(readLegend() ?? !touch); // 第一次打開：手機預設收起來
    this._refreshPlaces();
    this._resize();
    this._centerOnPlayer();
    this.game.world.region?.map.loadRoads().then(() => (this._dirty = true)); // [北台灣] 主要道路：第一次打開才下載
    this.game.navigation.wide?.load(); // [北台灣] 導航用的路網也先下載
    this._closePopup();
    this._setHover(null);
    this._updateNav();
    this._updateCredit();
    this._dirty = true;
    this._last = performance.now();
    if (!this._raf) this._raf = requestAnimationFrame(this._loop);
  }

  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.root.hidden = true;
    this._held.clear();
    this._endPress();
    this._touches.clear(); // [手機觸控]
    this._pinch = null;
    this._closePopup();
    this._setHover(null);
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this.onClose?.();
  }

  // ---------- 畫面 ----------

  _build() {
    const root = div('bigmap');
    root.hidden = true;
    const canvas = document.createElement('canvas');
    canvas.className = 'bigmap-canvas';
    canvas.setAttribute('aria-label', '全螢幕地圖');

    // 上方：標題與說明、導航中、按鈕
    const bar = div('bigmap-bar');
    const heading = div('bigmap-heading');
    const help = div('bigmap-help', HELP);
    heading.append(div('bigmap-title', '地圖'), help);
    const nav = div('bigmap-nav');
    nav.hidden = true;
    const navText = span('bigmap-nav-text');
    nav.append(navText, button('取消導航', 'bigmap-btn bigmap-btn-small bigmap-btn-cancel', () => this._cancelNav()));
    const tools = div('bigmap-tools');
    tools.append(
      button('＋', 'bigmap-btn', () => this._zoomBy(1.4), '放大（＋）'),
      button('－', 'bigmap-btn', () => this._zoomBy(1 / 1.4), '縮小（－）'),
      button('◎ 我的位置', 'bigmap-btn', () => this._centerOnPlayer()),
      button('✕ 關閉', 'bigmap-btn', () => this.close(), '關閉地圖（M 或 Esc）'),
    );
    bar.append(heading, nav, tools);

    // 左邊：標誌分類（點一下隱藏／顯示）
    // 標題可以點：整個分類收起來（手機螢幕小，不要擋住地圖）
    const legend = div('bigmap-legend');
    const legendToggle = button('', 'bigmap-legend-toggle', () => this._setLegendOpen(!this._legendOpen), '收起／打開標誌分類');
    const legendList = div('bigmap-legend-list');
    legendList.append(div('bigmap-legend-title', '點一下隱藏／顯示'));
    legend.append(legendToggle, legendList);
    const counts = new Map();
    for (const place of this._places) counts.set(place.group.id, (counts.get(place.group.id) ?? 0) + 1);
    for (const group of GROUPS) {
      const count = counts.get(group.id) ?? 0;
      if (!count) continue;
      const use = USES[group.uses.find((u) => USES[u]) ?? 'store'];
      const chip = button('', 'bigmap-chip', () => this._toggleGroup(group, chip));
      const number = span('bigmap-chip-count', String(count));
      this._chipCounts.set(group.id, number);
      chip.append(dot(use.color, use.icon || use.label[0]), span('', group.label), number);
      chip.classList.toggle('is-off', !this._visible.has(group.id));
      legendList.append(chip);
    }
    legend.hidden = counts.size === 0; // 棋盤城市沒有店家

    // 點標誌後的卡片
    const popup = div('bigmap-popup');
    popup.hidden = true;
    const head = div('bigmap-popup-head');
    const popupDot = dot('#888', '');
    const names = div('bigmap-popup-names');
    const popupTitle = div('bigmap-popup-title');
    const popupType = div('bigmap-popup-type');
    names.append(popupTitle, popupType);
    head.append(popupDot, names, button('✕', 'bigmap-popup-close', () => this._closePopup(), '關閉'));
    const popupInfo = div('bigmap-popup-info');
    const actions = div('bigmap-popup-actions');
    const go = button('導航到這裡', 'bigmap-btn bigmap-btn-primary', () => this._navigate());
    const stop = button('取消導航', 'bigmap-btn bigmap-btn-cancel', () => this._cancelNav());
    const auto = button('自動駕駛到這裡', 'bigmap-btn bigmap-btn-auto', () => this._autopilot(), '車子照路上 NPC 的開法自己開過去（P）'); // [自動駕駛]
    const warp = button('✦ 傳送到這裡', 'bigmap-btn bigmap-btn-teleport', () => this._teleport(), '用傳送陣直接過去（不限次數）'); // [傳送陣]
    actions.append(go, auto, stop, warp);
    popup.append(head, popupInfo, actions);

    const tip = div('bigmap-tip');
    tip.hidden = true;
    const credit = div('bigmap-credit');
    credit.hidden = true;
    root.append(canvas, bar, legend, popup, tip, credit);
    (document.getElementById('app') ?? document.body).appendChild(root);
    this.el = { root, canvas, help, nav, navText, legend, legendToggle, popup, popupDot, popupTitle, popupType, popupInfo, go, stop, auto, warp, tip, credit }; // [自動駕駛] auto
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this._touches = new Map(); // [手機觸控] 正在碰地圖的手指（兩指縮放用）
    this._pinch = null;

    canvas.addEventListener('pointerdown', (e) => this._onPointerDown(e));
    canvas.addEventListener('pointermove', (e) => this._onPointerMove(e));
    canvas.addEventListener('pointerup', (e) => this._onPointerUp(e));
    canvas.addEventListener('pointercancel', (e) => this._onPointerCancel(e));
    canvas.addEventListener('pointerleave', () => {
      if (!this._press) this._setHover(null);
    });
    canvas.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    // [手機觸控] iPhone 的 Safari 不管網頁設定，兩指會把整個網頁放大：地圖開著時擋掉
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) root.addEventListener(type, (e) => e.preventDefault());
    // 捕獲階段：地圖開著時，先處理 M／Esc／方向鍵，不要傳給遊戲（放開按鍵的事件照樣傳，遊戲才不會以為一直按著）
    window.addEventListener('keydown', (e) => this._onKeyDown(e), true);
    window.addEventListener('keyup', (e) => this._held.delete(e.code), true);
    window.addEventListener('blur', () => this._held.clear());
    window.addEventListener('resize', () => {
      if (!this.isOpen) return;
      this._resize();
      this._dirty = true;
    });
  }

  _loop(now) {
    this._raf = 0;
    if (!this.isOpen) return;
    const dt = Math.min(0.05, Math.max(0, (now - this._last) / 1000));
    this._last = now;
    let dx = 0;
    let dy = 0;
    for (const code of this._held) {
      const d = PAN_KEYS[code];
      if (d) {
        dx += d[0];
        dy += d[1];
      }
    }
    if (dx || dy) {
      this.cx += (dx * PAN_SPEED * dt) / this.zoom;
      this.cz += (dy * PAN_SPEED * dt) / this.zoom;
      this._clampView();
      this._dirty = true;
    }
    // [多人連線] 別的玩家會移動：每半秒重畫一次
    if (this.game.multiplayer?.players.size && performance.now() - (this._netDrawn ?? 0) > 500) {
      this._netDrawn = performance.now();
      this._dirty = true;
    }
    if (this._dirty) this._draw();
    this._raf = requestAnimationFrame(this._loop);
  }

  _resize() {
    const rect = this.el.root.getBoundingClientRect();
    this._w = Math.max(1, rect.width);
    this._h = Math.max(1, rect.height);
    this._dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(this._w * this._dpr);
    const height = Math.round(this._h * this._dpr);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const m = this._extent();
    this._minZoom = Math.min(MAX_ZOOM, Math.min(this._w / m.width, this._h / m.height) * FIT);
    this.zoom = clamp(this.zoom, this._minZoom, MAX_ZOOM);
  }

  _draw() {
    this._dirty = false;
    const { ctx, game } = this;
    const dpr = this._dpr;
    const W = this._w;
    const H = this._h;
    const zoom = this.zoom;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = OUTSIDE;
    ctx.fillRect(0, 0, W, H);

    // 城市地圖（和小地圖同一張）、任務路線（紫色）、導航路線（藍色）：用世界座標畫
    ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * (W / 2 - this.cx * zoom), dpr * (H / 2 - this.cz * zoom));
    const m = this._image;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(m.image, m.x, m.z, m.width, m.height);
    // [北台灣] 信義區外面：底圖、主要道路、附近載入的格子（地面和所有道路）
    const region = game.world.region?.map;
    if (region) {
      const halfW = W / 2 / zoom;
      const halfH = H / 2 / zoom;
      region.draw(ctx, { minX: this.cx - halfW, minZ: this.cz - halfH, maxX: this.cx + halfW, maxZ: this.cz + halfH }, zoom);
    }
    const minimap = game.minimap;
    if (minimap.route && minimap.route.length > 1) this._line(minimap.route, MISSION_ROUTE, 'rgba(20, 10, 30, 0.55)', 5);
    const popup = this._popup;
    if (popup?.preview && !this._isTarget(popup.item)) this._line(popup.preview.path, NAV_COLOR, 'rgba(4, 18, 32, 0.5)', 4, [10, 8]);
    const route = game.navigation?.route;
    if (route && route.length > 1) this._line(route, NAV_COLOR, 'rgba(4, 18, 32, 0.65)', 6);

    // 標誌：用螢幕座標畫（不管縮放，大小都一樣）
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._drawn.length = 0;
    this._cells.clear();
    const player = game._worldPosition();
    const px = this._sx(player.x);
    const py = this._sy(player.z);
    this._reserve(px, py);
    const specials = this._specials().map((item) => [this._sx(item.x), this._sy(item.z), item]);
    for (const [x, y] of specials) this._reserve(x, y);
    game.world.region?.map.drawLabels(ctx, (x) => this._sx(x), (z) => this._sy(z), zoom, W, H, (x, y) => this._reserve(x, y)); // [北台灣] 地名、車站、山
    this._drawPlaces();
    for (const [x, y, item] of specials) {
      const big = this._hover?.key === item.key || popup?.item.key === item.key;
      if (item.kind === 'point') this._drawPoint(x, y);
      else this._marker(x, y, item.color, item.icon, big ? 1.35 : 1.15);
      this._drawn.push({ x, y, item });
    }
    this._drawTarget();
    this._drawPlayer(px, py);
    this._drawScale();
    this._drawNorth();
    this._placePopup();
  }

  _sx(x) {
    return (x - this.cx) * this.zoom + this._w / 2;
  }

  _sy(z) {
    return (z - this.cz) * this.zoom + this._h / 2;
  }

  /** 路線（世界座標；線寬是像素） */
  _line(points, color, shadow, width, dash = null) {
    const { ctx } = this;
    const zoom = this.zoom;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash(dash ? dash.map((v) => v / zoom) : []);
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
    ctx.strokeStyle = shadow;
    ctx.lineWidth = (width + 4) / zoom;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = width / zoom;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  /** [北台灣] 信義區外面的店：玩家附近載入好的才知道在哪裡 */
  _refreshPlaces() {
    const far = this.game.world.region?.doors;
    if (!far) return;
    const near = [];
    for (const door of far.loaded()) {
      const place = placeOf(door);
      if (place) near.push(place);
    }
    this._places = near.length ? [...this._corePlaces, ...near].sort((a, b) => a.rank - b.rank) : this._corePlaces;
    const counts = new Map();
    for (const place of this._places) counts.set(place.group.id, (counts.get(place.group.id) ?? 0) + 1);
    for (const [id, el] of this._chipCounts) el.textContent = String(counts.get(id) ?? 0);
  }

  /** 店家、醫院…：重要的先畫，太擠的就不畫（放大才看得到） */
  _drawPlaces() {
    const W = this._w;
    const H = this._h;
    const zoom = this.zoom;
    const hover = this._hover?.key;
    const selected = this._popup?.item.key;
    for (const place of this._places) {
      const group = place.group;
      if (zoom < group.minZoom || !this._visible.has(group.id)) continue;
      const x = this._sx(place.x);
      const y = this._sy(place.z);
      if (x < -MARKER_R || y < -MARKER_R || x > W + MARKER_R || y > H + MARKER_R) continue;
      const focused = place.key === hover || place.key === selected;
      if (!focused && this._crowded(x, y)) continue;
      this._reserve(x, y);
      this._marker(x, y, place.color, place.icon, (focused ? 1.3 : 1) * (group.id === 'airport' ? 1.25 : 1)); // [機場] 大一點
      if (place.caption) this._caption(x, y, place.caption); // [機場] 標誌下面寫名字
      this._drawn.push({ x, y, item: place });
    }
  }

  _crowded(x, y) {
    const gx = Math.floor(x / MARKER_GAP);
    const gy = Math.floor(y / MARKER_GAP);
    const gap2 = MARKER_GAP * MARKER_GAP;
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iy = gy - 1; iy <= gy + 1; iy++) {
        const list = this._cells.get(screenCell(ix, iy));
        if (!list) continue;
        for (let k = 0; k < list.length; k += 2) {
          const dx = list[k] - x;
          const dy = list[k + 1] - y;
          if (dx * dx + dy * dy < gap2) return true;
        }
      }
    }
    return false;
  }

  _reserve(x, y) {
    const key = screenCell(Math.floor(x / MARKER_GAP), Math.floor(y / MARKER_GAP));
    let list = this._cells.get(key);
    if (!list) this._cells.set(key, (list = []));
    list.push(x, y);
  }

  /** [機場] 標誌下面的名字（白字黑邊） */
  _caption(x, y, text) {
    const { ctx } = this;
    ctx.font = `800 12px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.strokeText(text, x, y + MARKER_R + 3);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, x, y + MARKER_R + 3);
  }

  /** 圓形標誌：底色＋白框＋圖示文字 */
  _marker(x, y, color, icon, scale = 1) {
    const { ctx } = this;
    const r = MARKER_R * scale;
    ctx.beginPath();
    ctx.arc(x, y + 1, r + 1.5, 0, TAU);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    if (!icon) return;
    const size = (icon.length > 2 ? 8 : icon.length > 1 ? 10 : 12) * scale;
    ctx.fillStyle = inkFor(color);
    ctx.font = `800 ${size}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(icon, x, y + 0.5 * scale);
  }

  /** 剛點的位置（還沒按導航）：藍色小圈 */
  _drawPoint(x, y) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, TAU);
    ctx.fillStyle = 'rgba(56, 182, 255, 0.25)';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = NAV_COLOR;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, TAU);
    ctx.fillStyle = NAV_COLOR;
    ctx.fill();
  }

  /** 導航目的地：藍色大頭針（針尖在目的地上） */
  _drawTarget() {
    const target = this.game.navigation?.target;
    if (!target) return;
    const { ctx } = this;
    const x = this._sx(target.x);
    const y = this._sy(target.z);
    const headY = y - 24;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - 7, headY + 7);
    ctx.arc(x, headY, 11, Math.PI * 0.8, Math.PI * 0.2);
    ctx.closePath();
    ctx.fillStyle = NAV_COLOR;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, headY, 4, 0, TAU);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    this._drawn.push({
      x,
      y: headY,
      item: { kind: 'target', key: target.key ?? 'target', x: target.x, z: target.z, name: target.name, type: '目前的導航目的地', icon: '◎', color: NAV_COLOR },
    });
  }

  /** 玩家：白色箭頭（指向面對的方向）＋淡淡的光圈 */
  _drawPlayer(x, y) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.arc(0, 0, 20, 0, TAU);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.17)';
    ctx.fill();
    ctx.rotate(-this._facing());
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(10, 11);
    ctx.lineTo(0, 5.5);
    ctx.lineTo(-10, 11);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fill();
    ctx.restore();
  }

  /** 左下角比例尺 */
  _drawScale() {
    const { ctx } = this;
    const want = 110 / this.zoom; // 大約 110 像素代表幾公尺
    const pow = 10 ** Math.floor(Math.log10(want));
    const meters = [5, 2, 1].map((k) => k * pow).find((v) => v <= want) ?? pow;
    const length = meters * this.zoom;
    // [手機觸控] 矮的螢幕上，左邊的標誌分類會蓋到比例尺：改畫在它右邊
    let x = 20;
    const legend = this.el.legend;
    if (!legend.hidden) {
      const lr = legend.getBoundingClientRect();
      const cr = this.canvas.getBoundingClientRect();
      if (lr.bottom > cr.top + this._h - 44) x = lr.right - cr.left + 16;
    }
    const y = this._h - 22;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.lineWidth = 5;
    this._scalePath(x, y, length);
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    this._scalePath(x, y, length);
    ctx.stroke();
    ctx.font = `700 12px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    const label = meters >= 1000 ? `${meters / 1000} 公里` : `${meters} 公尺`;
    ctx.fillText(label, x + 1, y - 7);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, x, y - 8);
  }

  _scalePath(x, y, length) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.moveTo(x, y - 6);
    ctx.lineTo(x, y);
    ctx.lineTo(x + length, y);
    ctx.lineTo(x + length, y - 6);
  }

  /** 右上角：北方（地圖永遠是北方朝上） */
  _drawNorth() {
    const { ctx } = this;
    const x = this._w - 34;
    const y = 96;
    ctx.beginPath();
    ctx.arc(x, y, 15, 0, TAU);
    ctx.fillStyle = 'rgba(10, 16, 28, 0.85)';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x, y - 12);
    ctx.lineTo(x + 4, y - 6);
    ctx.lineTo(x - 4, y - 6);
    ctx.closePath();
    ctx.fillStyle = '#ffc247';
    ctx.fill();
    ctx.font = `800 12px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', x, y + 3);
  }

  /** 玩家面對的方向（和小地圖一樣：開車看車頭，第三人稱看角色） */
  _facing() {
    const game = this.game;
    let facing = game.player.yaw;
    if (game.mode === 'driving') facing = game.vehicle.yaw;
    else if (game.view === 'third') facing = game.character.root.rotation.y;
    return game._worldYaw(facing);
  }

  /** 家、自己的車、任務標記、剛點的位置：一定會畫（不會被分類隱藏） */
  _specials() {
    const game = this.game;
    const minimap = game.minimap;
    const list = [];
    const home = minimap.home;
    if (home) {
      list.push({ kind: 'home', key: 'home', x: home.x, z: home.z, name: '我的家', type: '你的家', address: game._home?.address ?? '', icon: home.label || '家', color: home.color || '#ffb02e' });
    }
    for (const other of minimap.homes ?? []) list.push({ kind: 'home', key: `home:${other.id}`, x: other.x, z: other.z, name: '我的家', type: '你的另一個家（我的東西 → 我的房子可以換成主要的家）', address: other.address ?? '', icon: other.label, color: other.color }); // [我的房子]
    const car = game.playerCar?.car;
    if (car && !(game.mode === 'driving' && game.vehicle === car)) {
      list.push({ kind: 'car', key: 'car', x: car.position.x, z: car.position.z, name: '我的車（V12 超跑）', type: '你的車停在這裡', icon: 'V12', color: '#8fdc32', follow: () => car.position });
    }
    // [P1 超跑] V8 油電超跑（正在開的時候不畫）
    const p1 = game.p1Car?.car;
    if (p1 && !(game.mode === 'driving' && game.vehicle === p1)) {
      list.push({ kind: 'car', key: 'p1', x: p1.position.x, z: p1.position.z, name: '我的車（V8 油電超跑）', type: '你的車停在這裡', icon: 'V8', color: '#ff7a1a', follow: () => p1.position });
    }
    // [消費] 車行、機車行買的車（Garage.js；正在開的那台不畫）
    for (const marker of minimap.owned ?? []) {
      const owned = marker.car;
      list.push({ kind: 'car', key: `owned:${marker.entry.id}`, x: marker.x, z: marker.z, name: `我的車（${marker.entry.name}）`, type: '你的車停在這裡', icon: marker.label, color: marker.color, follow: () => owned.position });
    }
    // [多人連線] 世界裡別的玩家：點了可以導航過去（目的地跟著他移動）
    for (const p of game.multiplayer?.mapPlayers() ?? []) {
      list.push({ kind: 'player', key: `player:${p.id}`, x: p.x, z: p.z, name: p.name, type: p.what, icon: p.label, color: p.color, follow: p.follow });
    }
    for (const marker of minimap.markers) {
      if (marker.label === 'V12') continue; // 超跑：上面已經畫了
      const info = markerInfo(marker.label ?? '');
      list.push({ kind: 'mission', key: `mission:${info.name}:${Math.round(marker.x)}:${Math.round(marker.z)}`, x: marker.x, z: marker.z, color: marker.color, ...info });
    }
    // [打工] 打工、任務的標記（JobSystem.js 放在 minimap.jobs）
    for (const marker of minimap.jobs ?? []) {
      const info = marker.name ? { name: marker.name, type: '打工', icon: marker.label } : markerInfo(marker.label ?? '');
      list.push({ kind: 'mission', key: marker.key ?? `job:${info.name}:${Math.round(marker.x)}:${Math.round(marker.z)}`, x: marker.x, z: marker.z, color: marker.color, ...info });
    }
    const picked = this._popup?.item;
    if (picked?.kind === 'point') list.push(picked);
    return list;
  }

  // ---------- 卡片（點標誌後） ----------

  _openPopup(item) {
    const beyond = item.kind === 'point' && this._beyond(item.x, item.z);
    const x = item.tx ?? item.x;
    const z = item.tz ?? item.z;
    const loading = beyond ? null : this.game.navigation.loadFor(x, z); // [北台灣] 導航的路網還在下載
    this._popup = { item, preview: beyond || loading ? null : this.game.navigation.preview(x, z), loading: Boolean(loading), beyond };
    loading?.then((ok) => {
      if (this._popup?.item !== item) return;
      if (item.kind === 'point') item.name = this._pointName(item.x, item.z);
      if (ok) this._openPopup(item);
      else {
        this._popup.loading = false;
        this._fillPopup();
      }
    });
    this._setHover(null);
    this._fillPopup();
    this.el.popup.hidden = false;
    this._dirty = true;
  }

  _fillPopup() {
    const { item, preview, loading, beyond } = this._popup;
    const { el, game } = this;
    el.popupDot.style.background = item.color;
    el.popupDot.style.color = inkFor(item.color);
    el.popupDot.textContent = item.icon ?? '';
    el.popupTitle.textContent = item.name;
    el.popupType.textContent = item.type ?? '';
    const p = game._worldPosition();
    const straight = Math.hypot((item.tx ?? item.x) - p.x, (item.tz ?? item.z) - p.z);
    const lines = [];
    if (item.address) lines.push(div('', `地址：${item.address}`));
    if (beyond) lines.push(div('', '這裡在地圖範圍外面，沒辦法導航'));
    else if (loading) lines.push(div('', `直線 ${formatDistance(straight)}。正在載入北台灣的道路…`)); // [北台灣]
    else if (!preview && game.navigation.wide?.failed) lines.push(div('', `直線 ${formatDistance(straight)}。道路資料下載失敗，檢查網路後再點一次`)); // [北台灣]
    else if (preview) lines.push(div('', `沿著道路 ${formatDistance(preview.length)}（直線 ${formatDistance(straight)}）`));
    else lines.push(div('', '找不到可以到這裡的路線'));
    if (preview && !this._isTarget(item)) {
      const oneway = game.world.graph && !preview.path.ignoresOneway ? '（會照單行道的方向）' : '';
      const how = game.mode === 'driving' ? `開車路線${oneway}` : '走路路線';
      lines.push(div('bigmap-popup-note', `虛線是預覽的${how}`));
      if (preview.path.ignoresOneway) lines.push(div('bigmap-popup-note', '照單行道開不到這裡，這條路線沒有照單行道'));
    }
    // [自動駕駛] 開車時可以讓車子自己開過去（信義區才有）；走路時提示上車後可以用
    const autopilot = game.autopilot;
    const driving = game.mode === 'driving';
    if (autopilot?.available && !driving && preview && !this._isTarget(item)) lines.push(div('bigmap-popup-note', '上車後可以按「自動駕駛到這裡」，車子會自己開過去'));
    if (game.police?.jail.active && game.teleporter?.owned) lines.push(div('bigmap-popup-note', '現在傳送算逃獄：通緝 ★★★★，被抓回來時，沒關完的刑期會再加上去')); // [逃獄]
    el.popupInfo.replaceChildren(...lines);
    const isTarget = this._isTarget(item);
    el.go.hidden = isTarget;
    el.go.disabled = !preview;
    el.stop.hidden = !isTarget;
    el.auto.hidden = !autopilot?.available || !driving || (isTarget && autopilot.active); // [自動駕駛]
    el.auto.disabled = !preview;
    const jailed = Boolean(game.police?.jail.active); // [逃獄]
    el.warp.textContent = jailed ? '✦ 逃獄，傳送到這裡' : '✦ 傳送到這裡';
    el.warp.hidden = !game.teleporter?.owned || beyond; // [傳送陣] 有傳送陣才出現；找不到路線的地方也可以傳送
  }

  _placePopup() {
    const popup = this._popup;
    if (!popup) return;
    const el = this.el.popup;
    const x = this._sx(popup.item.x);
    const y = this._sy(popup.item.z);
    const w = el.offsetWidth || 296;
    const h = el.offsetHeight || 170;
    const left = clamp(x - w / 2, 12, Math.max(12, this._w - w - 12));
    const maxTop = Math.max(74, this._h - h - 12);
    const above = clamp(y - h - 26, 74, maxTop);
    const below = clamp(y + 26, 74, maxTop);
    // 卡片放在標誌上面；蓋到標誌或玩家（路線的起點）時改放下面
    const player = this.game._worldPosition();
    const px = this._sx(player.x);
    const py = this._sy(player.z);
    const covers = (top, sx, sy, pad) => sx > left - pad && sx < left + w + pad && sy > top - pad && sy < top + h + pad;
    const bad = (top) => covers(top, x, y, 4) || covers(top, px, py, 16);
    const top = bad(above) && !bad(below) ? below : above;
    el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }

  _closePopup() {
    if (!this._popup) return;
    this._popup = null;
    this.el.popup.hidden = true;
    this._dirty = true;
  }

  _isTarget(item) {
    const target = this.game.navigation?.target;
    return !!target && (target.key ?? 'target') === item.key;
  }

  /** 「導航到這裡」：開始導航，關掉地圖馬上出發 */
  _navigate() {
    const popup = this._popup;
    if (!popup || !popup.preview) return;
    const { item } = popup;
    const ok = this.game.navigation.setTarget({
      x: item.tx ?? item.x,
      z: item.tz ?? item.z,
      name: item.name,
      key: item.key,
      color: item.color,
      icon: item.icon,
      follow: item.follow ?? null,
    });
    if (ok) this.close();
  }

  /** [自動駕駛] 「自動駕駛到這裡」：開始導航（還沒導航到這裡的話）、關掉地圖，車子照 NPC 的開法自己開過去 */
  _autopilot() {
    const popup = this._popup;
    if (!popup || !popup.preview) return;
    const { item } = popup;
    if (!this._isTarget(item)) {
      const ok = this.game.navigation.setTarget({
        x: item.tx ?? item.x,
        z: item.tz ?? item.z,
        name: item.name,
        key: item.key,
        color: item.color,
        icon: item.icon,
        follow: item.follow ?? null,
      });
      if (!ok) return;
    }
    this.close();
    this.game.autopilot?.start();
  }

  /** [傳送陣] 「傳送到這裡」：現在不能傳送就在卡片上說明原因，可以就關掉地圖開始傳送 */
  _teleport() {
    const popup = this._popup;
    if (!popup || popup.beyond) return;
    const { item } = popup;
    const { teleporter } = this.game;
    const why = teleporter.blocked();
    if (why) {
      this.game.hud.showToast(why, 2600);
      return;
    }
    const at = item.follow?.() ?? { x: item.tx ?? item.x, z: item.tz ?? item.z }; // 會動的東西（車子、別的玩家）：現在的位置
    this.close();
    teleporter.start({ x: at.x, z: at.z, name: item.name, gap: item.kind === 'player' ? 1.6 : 0 });
  }

  _cancelNav() {
    this.game.navigation?.clear('已取消導航');
    this._updateNav();
    if (this._popup) this._fillPopup();
    this._dirty = true;
  }

  _updateNav() {
    const nav = this.game.navigation;
    const active = !!nav?.target;
    this.el.nav.hidden = !active;
    if (active) this.el.navText.textContent = `${this.game.autopilot?.active ? '自動駕駛中' : '導航中'}：${nav.target.name}・剩 ${formatDistance(nav.remaining)}`; // [自動駕駛]
  }

  /** 真實地圖要標示資料來源：照抄 HUD 上的那一行 */
  _updateCredit() {
    const source = document.getElementById('map-credit');
    const text = source && !source.hidden ? source.textContent.trim() : '';
    this.el.credit.textContent = text;
    this.el.credit.hidden = !text;
  }

  /** 標誌分類打開／收起來 */
  _setLegendOpen(open) {
    this._legendOpen = open;
    this.el.legend.classList.toggle('is-collapsed', !open);
    this.el.legendToggle.textContent = open ? '標誌 ▲ 收起' : '標誌 ▼';
    try {
      localStorage.setItem(LEGEND_KEY, open ? '1' : '0');
    } catch {
      // 存不了也沒關係
    }
    this._dirty = true;
  }

  _toggleGroup(group, chip) {
    if (this._visible.has(group.id)) this._visible.delete(group.id);
    else this._visible.add(group.id);
    chip.classList.toggle('is-off', !this._visible.has(group.id));
    if (this._popup?.item.group === group && !this._visible.has(group.id)) this._closePopup();
    this._dirty = true;
  }

  // ---------- 滑鼠、鍵盤 ----------

  _local(event) {
    const rect = this.canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  _onPointerDown(event) {
    if (event.button !== 0) return;
    const [x, y] = this._local(event);
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // 有些瀏覽器（或合成的事件）不支援，拖曳出畫面外時就停下來而已
    }
    // [手機觸控] 第二根手指放下：兩指縮放（第一根手指的拖曳取消，也不算點一下）
    this._touches.set(event.pointerId, { x, y });
    if (this._touches.size >= 2) {
      this._startPinch();
      return;
    }
    this._press = { id: event.pointerId, x, y, cx: this.cx, cz: this.cz, moved: false };
  }

  _onPointerMove(event) {
    const [x, y] = this._local(event);
    if (this._touches.has(event.pointerId)) this._touches.set(event.pointerId, { x, y }); // [手機觸控]
    if (this._pinch) {
      this._updatePinch();
      return;
    }
    const press = this._press;
    if (press && event.pointerId === press.id) {
      const dx = x - press.x;
      const dy = y - press.y;
      if (!press.moved && Math.hypot(dx, dy) > CLICK_SLOP) {
        press.moved = true;
        this.canvas.classList.add('is-dragging');
        this._setHover(null);
      }
      if (press.moved) {
        this.cx = press.cx - dx / this.zoom;
        this.cz = press.cz - dy / this.zoom;
        this._clampView();
        this._dirty = true;
      }
      return;
    }
    this._setHover(this._hit(x, y), x, y);
  }

  _onPointerUp(event) {
    this._touches.delete(event.pointerId); // [手機觸控]
    if (this._pinch) {
      if (this._touches.size < 2) this._endPinch(); // 放開一根手指就結束縮放（剩下那根繼續拖曳，不會變成點一下）
      return;
    }
    const press = this._press;
    if (!press || event.pointerId !== press.id) return;
    this._endPress();
    if (press.moved) return;
    const [x, y] = this._local(event);
    this._openPopup(this._hit(x, y) ?? this._pointAt(x, y));
  }

  /** [手機觸控] 兩指縮放開始：記下兩指的距離、中點底下的世界座標 */
  _startPinch() {
    const [a, b] = [...this._touches.values()];
    this._endPress();
    this._setHover(null);
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    this._pinch = {
      dist: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
      zoom: this.zoom,
      wx: this.cx + (mx - this._w / 2) / this.zoom,
      wz: this.cz + (my - this._h / 2) / this.zoom,
    };
  }

  /** [手機觸控] 兩指張開／捏合是縮放；兩指一起移動是拖曳（開始時中點底下的地方一直跟著手指） */
  _updatePinch() {
    const [a, b] = [...this._touches.values()];
    if (!b) return;
    const p = this._pinch;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    this.zoom = clamp(p.zoom * (Math.hypot(b.x - a.x, b.y - a.y) / p.dist), this._minZoom, MAX_ZOOM);
    this.cx = p.wx - (mx - this._w / 2) / this.zoom;
    this.cz = p.wz - (my - this._h / 2) / this.zoom;
    this._clampView();
    this._dirty = true;
  }

  /** [手機觸控] 兩指縮放結束：還放在地圖上的那根手指接著拖曳地圖 */
  _endPinch() {
    this._pinch = null;
    const [id, rest] = [...this._touches.entries()][0] ?? [];
    if (rest) this._press = { id, x: rest.x, y: rest.y, cx: this.cx, cz: this.cz, moved: true };
  }

  _onPointerCancel(event) {
    this._touches.delete(event.pointerId); // [手機觸控]
    if (this._touches.size < 2) this._pinch = null;
    this._endPress();
  }

  _endPress() {
    const press = this._press;
    if (!press) return;
    this._press = null;
    this.canvas.classList.remove('is-dragging');
    try {
      if (this.canvas.hasPointerCapture?.(press.id)) this.canvas.releasePointerCapture(press.id);
    } catch {
      // 已經放開了
    }
  }

  _onWheel(event) {
    event.preventDefault();
    const [x, y] = this._local(event);
    const delta = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaY;
    this._zoomAt(x, y, Math.exp(-delta * 0.0015));
  }

  _onKeyDown(event) {
    if (!this.isOpen) return;
    const code = event.code;
    let handled = true;
    if (code === 'Escape') {
      if (!event.repeat) {
        if (this._popup) this._closePopup();
        else this.close();
      }
    } else if (code === 'KeyM') {
      if (!event.repeat && performance.now() - this._openedAt > 200) this.close();
    } else if (code === 'Enter' || code === 'NumpadEnter') {
      if (!event.repeat) this._navigate();
    } else if (code === 'Equal' || code === 'NumpadAdd') this._zoomBy(1.25);
    else if (code === 'Minus' || code === 'NumpadSubtract') this._zoomBy(0.8);
    else if (PAN_KEYS[code]) this._held.add(code);
    else handled = false;
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  /** 點到哪個標誌（最近的那個） */
  _hit(x, y) {
    let best = null;
    let bestD = HIT_R * HIT_R;
    for (const drawn of this._drawn) {
      const d = (drawn.x - x) ** 2 + (drawn.y - y) ** 2;
      if (d <= bestD) {
        best = drawn.item;
        bestD = d;
      }
    }
    return best;
  }

  /** 點在地圖上空白的地方：那個位置（附近的路名） */
  _pointAt(x, y) {
    const wx = this.cx + (x - this._w / 2) / this.zoom;
    const wz = this.cz + (y - this._h / 2) / this.zoom;
    return { kind: 'point', key: `point:${Math.round(wx)}:${Math.round(wz)}`, x: wx, z: wz, name: this._pointName(wx, wz), type: '你選的地點', icon: '★', color: NAV_COLOR };
  }

  /** 點的地方叫什麼：附近的路名；[北台灣] 信義區外面再加上附近的地名 */
  _pointName(x, z) {
    const road = this.game.navigation.roadNameAt(x, z);
    const place = this._inside(x, z) ? null : this.game.world.region?.map.placeNear(x, z);
    const name = [place, road].filter(Boolean).join(' ');
    return name ? `${name}附近` : '地圖上的這個位置';
  }

  _inside(x, z) {
    const { bounds } = this.game.world.layout;
    return x > bounds.minX - 30 && x < bounds.maxX + 30 && z > bounds.minZ - 30 && z < bounds.maxZ + 30;
  }

  /** 玩家到不了的地方（整個地圖的外面） */
  _beyond(x, z) {
    const { roamBounds: b } = this.game.world;
    return b ? x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ : !this._inside(x, z);
  }

  _setHover(item, x = 0, y = 0) {
    if ((item?.key ?? null) !== (this._hover?.key ?? null)) {
      this._hover = item;
      this._dirty = true;
      this.canvas.classList.toggle('is-pointing', !!item);
    }
    const tip = this.el.tip;
    if (!item) {
      tip.hidden = true;
      return;
    }
    tip.textContent = item.name;
    tip.hidden = false;
    const w = tip.offsetWidth;
    const left = x + 16 + w > this._w - 8 ? x - 16 - w : x + 16;
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(y + 14)}px)`;
  }

  _zoomBy(factor) {
    this._zoomAt(this._w / 2, this._h / 2, factor);
  }

  /** 縮放，滑鼠指著的地方不動 */
  _zoomAt(x, y, factor) {
    const wx = this.cx + (x - this._w / 2) / this.zoom;
    const wz = this.cz + (y - this._h / 2) / this.zoom;
    this.zoom = clamp(this.zoom * factor, this._minZoom, MAX_ZOOM);
    this.cx = wx - (x - this._w / 2) / this.zoom;
    this.cz = wz - (y - this._h / 2) / this.zoom;
    this._clampView();
    this._dirty = true;
  }

  _centerOnPlayer() {
    const p = this.game._worldPosition();
    this.cx = p.x;
    this.cz = p.z;
    this._clampView();
    this._dirty = true;
  }

  /** 畫面中心不要跑出地圖外 */
  /** [北台灣] 地圖可以看的範圍：有北台灣就是整個北台灣，不然是信義區那張圖 */
  _extent() {
    const b = this.game.world.region?.ready ? this.game.world.region.bounds : null;
    return b ? { x: b.minX, z: b.minZ, width: b.maxX - b.minX, height: b.maxZ - b.minZ } : this._image;
  }

  _clampView() {
    const m = this._extent();
    // 地圖整張放得進畫面的方向就置中（縮到最小時看得到整張地圖，包括最北邊的松山機場）
    this.cx = m.width * this.zoom <= this._w ? m.x + m.width / 2 : clamp(this.cx, m.x, m.x + m.width);
    this.cz = m.height * this.zoom <= this._h ? m.z + m.height / 2 : clamp(this.cz, m.z, m.z + m.height);
  }
}

const groupOf = {};
GROUPS.forEach((group, rank) => group.uses.forEach((use, k) => (groupOf[use] = { group, rank: rank * 100 + k })));

/** 一扇門在地圖上的標誌；住宅不畫（null） */
function placeOf(door) {
  const info = groupOf[door.use];
  const use = USES[door.use];
  if (!info || !use) return null;
  return {
    kind: 'place',
    key: `door:${door.id}`,
    x: door.x, // 標誌畫在門口
    z: door.z,
    tx: door.ax ?? door.x, // 導航到門口前面的人行道
    tz: door.az ?? door.z,
    get name() {
      return door.name || use.label; // [北台灣] 外面的店名要查路名，用到才查
    },
    type: use.label,
    get address() {
      return door.address || '';
    },
    icon: use.icon || use.label[0],
    color: use.color,
    group: info.group,
    rank: info.rank,
  };
}

/** 真實地圖的地點：每個店家／醫院／銀行…的門口一個標誌，加上捷運出入口；重要的排前面 */
function collectPlaces(world) {
  const places = [];
  for (const door of world.doors ?? []) {
    const place = door.region ? null : placeOf(door);
    if (place) places.push(place);
  }
  const subway = world.map?.points?.subway;
  const station = USES.station;
  if (subway && station && groupOf.station) {
    for (let i = 0; i + 1 < subway.length; i += 2) {
      places.push({
        kind: 'place',
        key: `mrt:${i / 2}`,
        x: subway[i],
        z: subway[i + 1],
        name: '捷運出入口',
        type: station.label,
        address: '',
        icon: station.icon || 'M',
        color: station.color,
        group: groupOf.station.group,
        rank: groupOf.station.rank,
      });
    }
  }
  // [機場] 停機坪：走到飛機旁邊按 F 可以開飛機（標在登機門那一排中間）
  const gates = world.map?.aeroways?.gates;
  const airport = USES.airport;
  if (gates?.length >= 4 && airport && groupOf.airport) {
    const k = Math.floor(gates.length / 8) * 4;
    places.push({
      kind: 'place',
      key: 'apron',
      x: gates[k],
      z: gates[k + 1],
      tx: gates[k],
      tz: gates[k + 1],
      name: '松山機場 停機坪',
      type: '可以開飛機（走到飛機旁邊按 F）',
      address: '',
      icon: '✈',
      color: airport.color,
      caption: '松山機場',
      group: groupOf.airport.group,
      rank: groupOf.airport.rank - 1,
    });
  }
  places.sort((a, b) => a.rank - b.rank);
  return places;
}

/** 任務標記（棋盤城市）的名稱 */
function markerInfo(label) {
  if (label === '$') return { name: '送貨任務', type: '任務：走進或開進光柱就開始', icon: '$' };
  if (label === '★') return { name: '街頭競速', type: '任務：走進或開進光柱就開始', icon: '★' };
  if (label === '▼') return { name: '任務目的地', type: '任務', icon: '▼' };
  if (/^\d+$/.test(label)) return { name: `檢查點 ${label}`, type: '街頭競速', icon: label };
  return { name: label ? `標記 ${label}` : '標記', type: '標記', icon: label };
}

/** 上次標誌分類是打開還是收起來（沒記過回傳 null） */
function readLegend() {
  try {
    const v = localStorage.getItem(LEGEND_KEY);
    return v === null ? null : v === '1';
  } catch {
    return null;
  }
}

const inkCache = new Map();

/** 標誌上的字：淺色底用深色字，深色底用白字 */
function inkFor(color) {
  let ink = inkCache.get(color);
  if (ink) return ink;
  let hex = String(color).replace('#', '');
  if (hex.length === 3) hex = [...hex].map((h) => h + h).join('');
  const n = parseInt(hex.slice(0, 6), 16);
  const luma = Number.isFinite(n) ? 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255) : 0;
  ink = luma > 150 ? '#10151f' : '#ffffff';
  inkCache.set(color, ink);
  return ink;
}

const screenCell = (ix, iy) => (ix + 512) * 4096 + (iy + 512);

function div(className, text) {
  const el = document.createElement('div');
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function span(className, text) {
  const el = document.createElement('span');
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

function button(text, className, onClick, title = '') {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  if (text) el.textContent = text;
  if (title) el.title = title;
  el.addEventListener('click', (event) => {
    event.preventDefault();
    onClick(event);
  });
  return el;
}

function dot(color, icon) {
  const el = span('bigmap-dot', icon);
  el.style.background = color;
  el.style.color = inkFor(color);
  return el;
}
