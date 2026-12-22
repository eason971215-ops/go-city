import {
  BoxGeometry,
  CanvasTexture,
  CylinderGeometry,
  DoubleSide,
  Euler,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * [駕駛艙] 客機的駕駛艙內飾（自己開飛機、劫機時的第一人稱視角）。
 *
 * 全部用程式產生的幾何和 canvas 畫的儀表，是原創的造型（不照抄任何真實機型、航空公司或遊戲）：
 * 儀表板（左右各一組 主飛行顯示器 PFD＋導航顯示器 ND、中間引擎顯示器）、備用儀表（空速、姿態、高度）、
 * 遮光板上的自動駕駛面板、中央操縱台（兩支油門桿、襟翼桿）、兩支操縱桿（駕駛盤）、頭頂面板、
 * 擋風玻璃窗框、側窗、兩個座位。油門桿、駕駛盤、所有儀表都跟著真的飛行數值動。
 *
 * 座標是飛機模型本身的座標（Airport 的 makeAirliner：機頭朝 −Z、機身中心離地 3.4 公尺、半徑 2 公尺）。
 * 整組內飾是飛機的子物件，所以會跟著飛機移動、傾斜；外面的機身只畫外側的面，從裡面看不到，
 * 窗戶就是內飾上留下來的洞（看出去是真的台北）。
 */

const FONT = '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
const MONO = 'Consolas, "Courier New", monospace';
const DISPLAY_INTERVAL = 1 / 20; // 螢幕每秒畫 20 次
const FLOOR = 2.4;
/** 機長（左座）的眼睛位置（飛機座標） */
export const COCKPIT_EYE = new Vector3(-0.62, 3.86, -15.05);
export const COCKPIT_LOOK_DOWN = 0.1; // 稍微往下看（儀表和窗外都看得到）

const _m = new Matrix4();
const _q = new Quaternion();
const _e = new Euler();
const _s = new Vector3();
const _p = new Vector3();

const RAD = 180 / Math.PI;

function canvasTexture(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return { canvas, ctx: canvas.getContext('2d'), texture };
}

/** 很多方塊合併成一個 Mesh（每種材質一個） */
class Batch {
  constructor() {
    this.parts = new Map();
  }

  /** 對齊軸的方塊：兩個角 */
  box(x0, y0, z0, x1, y1, z1, mat) {
    return this.slab((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0), mat);
  }

  /** 中心＋大小＋旋轉的方塊 */
  slab(x, y, z, w, h, d, mat, rx = 0, ry = 0, rz = 0) {
    const g = new BoxGeometry(w, h, d);
    return this.add(g, mat, x, y, z, rx, ry, rz);
  }

  add(geometry, mat, x, y, z, rx = 0, ry = 0, rz = 0) {
    _q.setFromEuler(_e.set(rx, ry, rz));
    _m.compose(_p.set(x, y, z), _q, _s.set(1, 1, 1));
    geometry.applyMatrix4(_m);
    if (!this.parts.has(mat)) this.parts.set(mat, []);
    this.parts.get(mat).push(geometry.index ? geometry.toNonIndexed() : geometry);
    return this;
  }

  build(parent, name) {
    for (const [mat, list] of this.parts) {
      const mesh = new Mesh(mergeGeometries(list), mat);
      mesh.name = name;
      parent.add(mesh);
      for (const g of list) g.dispose();
    }
    this.parts.clear();
  }
}

export class PlaneCockpit {
  constructor() {
    this.root = null;
    this.plane = null;
    this._timer = 0;
    this._yoke = 0;
    this._column = 0;
    this._n1 = [20, 20];
    this._blink = 0;
  }

  /** 把內飾裝到這架飛機上（第一人稱視角時） */
  attach(planeObject) {
    if (!this.root) this._build();
    if (this.plane === planeObject) return;
    this.detach();
    this.plane = planeObject;
    planeObject.add(this.root);
    this._glass = planeObject.getObjectByName('CockpitGlass') ?? null; // 外面那片黑色的駕駛艙窗：從裡面會擋住擋風玻璃
    if (this._glass) this._glass.visible = false;
    this._timer = 0;
  }

  detach() {
    if (!this.plane) return;
    this.plane.remove(this.root);
    if (this._glass) this._glass.visible = true;
    this._glass = null;
    this.plane = null;
  }

  // ---------------------------------------------------------------------------
  // 造型

  _build() {
    const root = new Group();
    root.name = 'PlaneCockpit';
    this.root = root;
    const m = (color, opts = {}) => new MeshStandardMaterial({ color, roughness: 0.8, metalness: 0, ...opts });
    const mat = {
      lining: m('#c9ccd1', { roughness: 0.85, emissive: '#26282c' }),
      liningDark: m('#9ea3a9', { roughness: 0.85, emissive: '#1c1e21' }),
      panel: m('#363a40', { roughness: 0.7, emissive: '#101114' }),
      glare: m('#1c1e21', { roughness: 0.95, emissive: '#08090a' }),
      floor: m('#3b4049', { roughness: 0.95, emissive: '#0c0d0f' }),
      seat: m('#3d4a60', { roughness: 0.95, emissive: '#0e1116' }),
      seatTrim: m('#23272e', { roughness: 0.8, emissive: '#08090b' }),
      sheep: m('#d8d2c4', { roughness: 1, emissive: '#2a2824' }), // 座椅上的毛皮椅套
      metal: m('#a3a9b0', { roughness: 0.35, metalness: 0.6, emissive: '#1a1b1d' }),
      black: m('#111214', { roughness: 0.5, emissive: '#050506' }),
      white: m('#e9ebee', { roughness: 0.5, emissive: '#3a3b3d' }),
      red: m('#b8241d', { roughness: 0.5, emissive: '#3a0b08' }),
    };
    this.mats = mat;
    const b = new Batch();

    // ---- 地板、後牆、天花板 ----
    b.box(-1.65, FLOOR - 0.05, -16.98, 1.65, FLOOR, -13.5, mat.floor);
    // 後牆（中間留駕駛艙門的洞，門在下面另外做，[劫機] 時會打開）
    b.box(-1.65, FLOOR, -13.55, -0.45, 4.8, -13.5, mat.lining);
    b.box(0.45, FLOOR, -13.55, 1.65, 4.8, -13.5, mat.lining);
    b.box(-0.45, 4.36, -13.55, 0.45, 4.8, -13.5, mat.lining);
    b.box(-0.47, FLOOR, -13.58, -0.44, 4.38, -13.5, mat.glare); // 門框
    b.box(0.44, FLOOR, -13.58, 0.47, 4.38, -13.5, mat.glare);
    b.box(-0.47, 4.35, -13.58, 0.47, 4.38, -13.5, mat.glare);
    // 門外的小走道（門開著時看得到，暗暗的）
    b.box(-0.6, FLOOR - 0.05, -13.5, 0.6, FLOOR, -12.3, mat.floor);
    b.box(-0.62, FLOOR, -13.5, -0.6, 4.4, -12.3, mat.liningDark);
    b.box(0.6, FLOOR, -13.5, 0.62, 4.4, -12.3, mat.liningDark);
    b.box(-0.62, 4.4, -13.5, 0.62, 4.42, -12.3, mat.liningDark);
    b.box(-0.62, FLOOR, -12.32, 0.62, 4.4, -12.3, mat.lining);
    b.box(-1.2, 4.75, -16.25, 1.2, 4.8, -13.5, mat.lining);

    // ---- 兩邊的機身牆：下半部、側窗那一圈、往上收的斜板 ----
    for (const side of [-1, 1]) {
      const x0 = side * 1.65;
      const x1 = side * 1.7;
      const lo = Math.min(x0, x1);
      const hi = Math.max(x0, x1);
      b.box(lo, FLOOR, -16.98, hi, 3.62, -13.5, mat.lining);
      // 側窗（兩片）：前柱、中間的窗框、後面
      b.box(lo, 3.62, -16.98, hi, 4.2, -16.5, mat.lining);
      b.box(lo, 3.62, -15.75, hi, 4.2, -15.62, mat.lining);
      b.box(lo, 3.62, -14.92, hi, 4.2, -13.5, mat.lining);
      // 窗框的內緣（深色的橡膠條）
      for (const [z0, z1] of [[-16.5, -15.75], [-15.62, -14.92]]) {
        b.box(side * 1.63, 3.6, z0, side * 1.66, 3.64, z1, mat.glare);
        b.box(side * 1.63, 4.18, z0, side * 1.66, 4.22, z1, mat.glare);
      }
      // 往上收到天花板的斜板（x ±1.65、y 4.2 → x ±1.2、y 4.78）
      b.slab(side * 1.425, 4.49, -15.24, 0.74, 0.05, 3.48, mat.lining, 0, 0, side * -0.91);
      // 擋風玻璃和側窗之間的角柱
      b.box(side * 1.45, 3.6, -17.02, side * 1.68, 4.46, -16.5, mat.lining);
      // 儀表板兩邊的空隙
      b.box(side * 1.43, FLOOR, -16.98, side * 1.66, 3.6, -16.3, mat.panel);
      // 側邊操縱台（前輪轉向的小方向盤、扶手）
      b.box(side * 1.2, FLOOR, -16.3, side * 1.65, 3.02, -14.5, mat.panel);
      b.box(side * 1.22, 3.02, -15.5, side * 1.6, 3.06, -14.6, mat.seatTrim);
      b.add(new CylinderGeometry(0.09, 0.09, 0.03, 18), mat.black, side * 1.42, 3.06, -15.95);
      b.add(new CylinderGeometry(0.015, 0.015, 0.06, 6), mat.metal, side * 1.47, 3.1, -15.9);
    }

    // ---- 擋風玻璃上方的橫樑、窗框（斜的，上面往駕駛那邊靠） ----
    b.box(-1.55, 4.4, -16.7, 1.55, 4.8, -16.2, mat.lining);
    const tilt = 0.43;
    for (const [x, w] of [[0, 0.08], [-0.82, 0.1], [0.82, 0.1]]) b.slab(x, 4.03, -16.8, w, 0.88, 0.07, mat.lining, tilt);
    b.slab(0, 3.63, -16.98, 2.95, 0.04, 0.06, mat.glare); // 窗框下緣
    b.slab(0, 4.42, -16.63, 2.95, 0.04, 0.06, mat.glare); // 窗框上緣

    // ---- 遮光板（儀表板上面那塊黑色的蓋子） ----
    b.box(-1.45, 3.55, -16.98, 1.45, 3.64, -16.48, mat.glare);
    b.slab(0, 3.595, -16.47, 2.9, 0.09, 0.03, mat.glare);

    // ---- 儀表板下面（膝蓋前面）、方向舵踏板 ----
    b.box(-1.43, FLOOR, -16.98, 1.43, 2.76, -16.62, mat.panel);
    for (const x of [-0.62, 0.62]) {
      for (const dx of [-0.12, 0.12]) b.slab(x + dx, FLOOR + 0.14, -16.48, 0.1, 0.24, 0.04, mat.metal, -0.5);
    }

    // ---- 中央操縱台 ----
    b.box(-0.25, FLOOR, -16.6, 0.25, 2.95, -14.7, mat.panel);
    b.box(-0.23, 2.95, -16.58, 0.23, 3.1, -15.92, mat.panel); // 油門那一段比較高
    for (const x of [-0.17, 0.17]) b.box(x - 0.012, 3.1, -16.5, x + 0.012, 3.112, -16.0, mat.metal); // 油門桿的滑槽邊
    // 襟翼桿（右邊）、減速板桿（左邊）
    b.slab(0.2, 3.2, -16.1, 0.02, 0.2, 0.02, mat.metal, -0.2);
    b.slab(0.2, 3.3, -16.12, 0.07, 0.04, 0.05, mat.white);
    b.slab(-0.2, 3.2, -16.3, 0.02, 0.2, 0.02, mat.metal, 0.25);
    b.slab(-0.2, 3.3, -16.27, 0.08, 0.035, 0.04, mat.black);

    // ---- 座位（機長在左、副駕駛在右） ----
    for (const x of [-0.62, 0.62]) {
      b.box(x - 0.08, FLOOR, -15.2, x + 0.08, 2.78, -14.8, mat.metal); // 座椅的支柱
      b.box(x - 0.28, 2.78, -15.28, x + 0.28, 2.95, -14.72, mat.seat); // 座墊
      b.slab(x, 3.38, -14.68, 0.54, 0.82, 0.13, mat.seat, 0.17); // 椅背
      b.slab(x, 3.38, -14.62, 0.4, 0.7, 0.04, mat.sheep, 0.17); // 椅背的毛皮椅套
      b.slab(x, 3.93, -14.55, 0.34, 0.22, 0.12, mat.seat, 0.17); // 頭枕
      for (const dx of [-0.31, 0.31]) b.box(x + dx - 0.035, 3.1, -15.12, x + dx + 0.035, 3.16, -14.72, mat.seatTrim); // 扶手
      b.box(x - 0.29, 2.95, -15.3, x + 0.29, 3.0, -15.22, mat.seatTrim); // 座墊前緣
    }
    // 第三個座位（觀察員，摺起來靠在後牆）
    b.box(1.0, 2.9, -13.72, 1.5, 3.7, -13.56, mat.seat);

    // ---- 頭頂面板（斜的，前面低） ----
    b.slab(0, 4.65, -15.4, 1.36, 0.08, 1.62, mat.panel, -0.17);
    b.build(root, 'PlaneCockpit-shell');

    // [劫機] 駕駛艙門（鉸鏈在左邊，往駕駛艙裡面開）
    const door = new Group();
    door.position.set(-0.44, 0, -13.56);
    root.add(door);
    const db = new Batch();
    db.box(0, FLOOR, -0.03, 0.88, 4.35, 0.03, mat.liningDark);
    db.box(0.26, 3.75, -0.04, 0.62, 4.05, -0.03, mat.black); // 門上的小窗
    db.box(0.74, 3.3, -0.08, 0.82, 3.34, -0.03, mat.metal); // 門把
    db.box(0.3, 2.6, -0.035, 0.58, 2.64, -0.03, mat.metal); // 踢板
    db.build(door, 'PlaneCockpit-door');
    this._door = door;

    // 頭頂面板的開關（畫在面板下面那一面）
    const overhead = this._staticTexture(512, 600, drawOverhead);
    const oh = new Mesh(new PlaneGeometry(1.3, 1.56), new MeshBasicMaterial({ map: overhead, color: '#b8bcc2' }));
    oh.position.set(0, 4.605, -15.4);
    oh.rotation.set(Math.PI / 2 - 0.17, 0, 0);
    root.add(oh);
    // 中央操縱台上面的無線電面板
    const pedestal = this._staticTexture(256, 512, drawPedestal);
    const ped = new Mesh(new PlaneGeometry(0.48, 1.18), new MeshBasicMaterial({ map: pedestal, color: '#c4c8cd' }));
    ped.position.set(0, 2.955, -15.3);
    ped.rotation.x = -Math.PI / 2;
    root.add(ped);
    // 側邊操縱台的小面板
    for (const side of [-1, 1]) {
      const side_ = new Mesh(new PlaneGeometry(0.4, 0.75), new MeshBasicMaterial({ map: pedestal, color: '#9da2a8' }));
      side_.position.set(side * 1.42, 3.025, -16.0 + 0.35);
      side_.rotation.x = -Math.PI / 2;
      root.add(side_);
    }

    // ---- 儀表板（稍微往後仰的一大片，螢幕裝在上面） ----
    const panel = new Group();
    panel.position.set(0, 3.15, -16.66);
    panel.rotation.x = -0.15;
    root.add(panel);
    const pb = new Batch();
    pb.slab(0, 0, -0.04, 2.88, 0.82, 0.08, mat.panel);
    // 每個螢幕的外框
    for (const x of SCREENS) pb.slab(x, 0.03, 0.005, 0.47, 0.47, 0.012, mat.black);
    pb.slab(0, -0.29, 0.005, 0.5, 0.17, 0.012, mat.black);
    pb.build(panel, 'PlaneCockpit-panel');

    this.pfd = canvasTexture(384, 384);
    this.nd = canvasTexture(384, 384);
    this.eng = canvasTexture(384, 384);
    this.stby = canvasTexture(384, 128);
    this.mcp = canvasTexture(768, 64);
    const screen = (tex, w, h, x, y, flip = false) => {
      const mesh = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ map: tex.texture, toneMapped: false }));
      mesh.position.set(x, y, 0.013);
      if (flip) mesh.scale.x = 1;
      panel.add(mesh);
      return mesh;
    };
    // 左：機長 PFD、ND｜中：引擎｜右：副駕駛 ND、PFD（同一張畫面）
    screen(this.pfd, 0.42, 0.42, SCREENS[0], 0.03);
    screen(this.nd, 0.42, 0.42, SCREENS[1], 0.03);
    screen(this.eng, 0.42, 0.42, SCREENS[2], 0.03);
    screen(this.nd, 0.42, 0.42, SCREENS[3], 0.03);
    screen(this.pfd, 0.42, 0.42, SCREENS[4], 0.03);
    screen(this.stby, 0.45, 0.15, 0, -0.29);
    // 遮光板前面的自動駕駛面板
    const mcp = new Mesh(new PlaneGeometry(1.2, 0.1), new MeshBasicMaterial({ map: this.mcp.texture, toneMapped: false }));
    mcp.position.set(0, 3.595, -16.452);
    root.add(mcp);
    // 主警告燈（左右兩邊，失速時閃）
    this._warn = [];
    for (const x of [-0.95, 0.95]) {
      const lamp = new Mesh(new BoxGeometry(0.07, 0.045, 0.02), new MeshBasicMaterial({ color: '#3a0d0a', toneMapped: false }));
      lamp.position.set(x, 3.595, -16.45);
      root.add(lamp);
      this._warn.push(lamp);
    }

    // ---- 會動的：兩支駕駛盤、兩支油門桿 ----
    this._yokes = [];
    for (const x of [-0.62, 0.62]) {
      const column = new Group(); // 從地板伸上來的操縱桿（往前推 = 壓機頭）
      column.position.set(x, FLOOR + 0.02, -16.45);
      root.add(column);
      const cb = new Batch();
      cb.slab(0, 0.3, 0, 0.07, 0.6, 0.07, mat.black);
      cb.slab(0, 0.6, 0.06, 0.06, 0.08, 0.16, mat.black);
      cb.build(column, 'PlaneCockpit-column');
      const wheel = new Group(); // 駕駛盤（左右轉 = 傾斜）
      wheel.position.set(0, 0.62, 0.15);
      column.add(wheel);
      const wb = new Batch();
      wb.add(new CylinderGeometry(0.04, 0.04, 0.06, 14), mat.black, 0, 0, 0, Math.PI / 2);
      wb.slab(0, 0, 0.02, 0.34, 0.045, 0.045, mat.black);
      for (const dx of [-0.17, 0.17]) {
        wb.slab(dx, 0.07, 0.02, 0.05, 0.16, 0.05, mat.black);
        wb.slab(dx, 0.14, 0.02, 0.052, 0.03, 0.052, mat.metal);
      }
      wb.slab(0, 0.0, 0.05, 0.08, 0.05, 0.01, mat.white); // 中間的小標牌
      wb.slab(-0.13, 0.02, 0.046, 0.025, 0.018, 0.01, mat.red); // 自動駕駛解除鈕
      wb.build(wheel, 'PlaneCockpit-yoke');
      this._yokes.push({ column, wheel });
    }
    this._levers = [];
    for (const x of [-0.07, 0.07]) {
      const lever = new Group(); // 油門桿（往前推 = 加油門）
      lever.position.set(x, 3.06, -16.22);
      root.add(lever);
      const lb = new Batch();
      lb.slab(0, 0.12, 0, 0.03, 0.24, 0.03, mat.metal);
      lb.add(new CylinderGeometry(0.028, 0.028, 0.11, 12), mat.black, x < 0 ? -0.03 : 0.03, 0.25, 0, 0, 0, Math.PI / 2);
      lb.slab(x < 0 ? -0.07 : 0.07, 0.25, 0, 0.02, 0.05, 0.05, mat.white);
      lb.build(lever, 'PlaneCockpit-throttle');
      this._levers.push(lever);
    }

    // 擋風玻璃（很淡的一層，看得出有玻璃）
    const glass = new Mesh(
      new PlaneGeometry(2.9, 0.86),
      new MeshBasicMaterial({ color: '#a9cbe0', transparent: true, opacity: 0.06, depthWrite: false, side: DoubleSide }),
    );
    glass.position.set(0, 4.03, -16.82);
    glass.rotation.x = tilt;
    glass.renderOrder = 2;
    root.add(glass);

    root.traverse((o) => {
      o.castShadow = false;
      o.receiveShadow = false;
    });
  }

  _staticTexture(w, h, draw) {
    const t = canvasTexture(w, h);
    draw(t.ctx, w, h);
    t.texture.needsUpdate = true;
    return t.texture;
  }

  /** [劫機] 駕駛艙門：0 關著～1 打開 */
  setDoor(open) {
    if (!this.root) this._build();
    this._door.rotation.y = 1.5 * open;
  }

  // ---------------------------------------------------------------------------
  // 每格畫面

  /**
   * state：{ speed m/s、height 離地公尺、vs 爬升率 m/s、pitch、roll（往右傾為正）、heading 度、
   *          throttle 0～1、rollIn、pitchIn（−1～1）、airborne、stall、brake、x、z（世界座標）、runway、hijacked、night 0～1 }
   */
  update(dt, state) {
    if (!this.root || !this.plane) return;
    const k = Math.min(1, dt * 8);
    this._yoke += (state.rollIn * 0.75 - this._yoke) * k;
    this._column += (state.pitchIn * 0.16 - this._column) * k;
    for (const { column, wheel } of this._yokes) {
      wheel.rotation.z = -this._yoke;
      column.rotation.x = this._column; // 拉回來（抬頭）= 往駕駛這邊倒
    }
    const lever = 0.5 - state.throttle * 1.0; // 收油門：往後（駕駛這邊）；全開：往前
    for (const l of this._levers) l.rotation.x = lever;
    for (let i = 0; i < 2; i++) this._n1[i] += (22 + state.throttle * 76 - this._n1[i]) * Math.min(1, dt * (0.9 + i * 0.1));
    this._blink += dt;
    // 晚上：駕駛艙的燈（儀表板背光、頂燈）讓內裝看得清楚（只調自發光，不加真的燈，免得整個城市的材質重新編譯）
    const night = Math.round((state.night ?? 0) * 20) / 20;
    if (night !== this._night) {
      this._night = night;
      for (const mat of Object.values(this.mats)) mat.emissiveIntensity = 1 + night * 3.5;
    }
    const on = state.stall && Math.floor(this._blink * 3) % 2 === 0;
    for (const lamp of this._warn) lamp.material.color.set(on ? '#ff3a2a' : '#3a0d0a');

    this._timer -= dt;
    if (this._timer > 0) return;
    this._timer = DISPLAY_INTERVAL;
    drawPfd(this.pfd.ctx, state, this._blink);
    this.pfd.texture.needsUpdate = true;
    drawNd(this.nd.ctx, state);
    this.nd.texture.needsUpdate = true;
    drawEngines(this.eng.ctx, state, this._n1);
    this.eng.texture.needsUpdate = true;
    drawStandby(this.stby.ctx, state);
    this.stby.texture.needsUpdate = true;
    drawMcp(this.mcp.ctx, state);
    this.mcp.texture.needsUpdate = true;
  }
}

const SCREENS = [-1.06, -0.56, 0, 0.56, 1.06];

// ---------------------------------------------------------------------------
// 螢幕的畫面

const kmh = (s) => s.speed * 3.6;

/** 主飛行顯示器：中間姿態儀（天空／地面、俯仰刻度、傾斜刻度），左邊空速帶、右邊高度帶、下面航向 */
function drawPfd(ctx, s, blink) {
  const W = 384;
  ctx.fillStyle = '#05070a';
  ctx.fillRect(0, 0, W, W);
  const cx = 192;
  const cy = 170;
  const PX = 5.2; // 每度俯仰幾個像素
  // ---- 姿態儀 ----
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(74, 34, 236, 270, 18);
  ctx.clip();
  ctx.translate(cx, cy);
  ctx.rotate(-s.roll);
  const off = s.pitch * RAD * PX;
  ctx.fillStyle = '#2d7fd4';
  ctx.fillRect(-400, -800 + off, 800, 800);
  ctx.fillStyle = '#8a5a2b';
  ctx.fillRect(-400, off, 800, 800);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(-400, off);
  ctx.lineTo(400, off);
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = `600 13px ${MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let deg = -30; deg <= 30; deg += 5) {
    if (deg === 0) continue;
    const y = off - deg * PX;
    const w = deg % 10 === 0 ? 34 : 16;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-w, y);
    ctx.lineTo(w, y);
    ctx.stroke();
    if (deg % 10 === 0) {
      ctx.fillText(String(Math.abs(deg)), -w - 14, y);
      ctx.fillText(String(Math.abs(deg)), w + 14, y);
    }
  }
  ctx.restore();
  // 傾斜刻度（上面的弧）＋指標
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 112, Math.PI * 1.25, Math.PI * 1.75);
  ctx.stroke();
  for (const deg of [-45, -30, -20, -10, 0, 10, 20, 30, 45]) {
    const a = (deg / RAD) - Math.PI / 2;
    const r1 = deg % 30 === 0 || deg === 0 ? 126 : 120;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 112, Math.sin(a) * 112);
    ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
    ctx.stroke();
  }
  ctx.rotate(-s.roll);
  ctx.fillStyle = Math.abs(s.roll) > 0.6 ? '#ffb020' : '#ffffff';
  ctx.beginPath();
  ctx.moveTo(0, -110);
  ctx.lineTo(-8, -96);
  ctx.lineTo(8, -96);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  // 飛機符號（固定不動，黃色）
  ctx.fillStyle = '#ffd23a';
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1.5;
  for (const sx of [-1, 1]) {
    ctx.beginPath();
    ctx.rect(cx + sx * 26 - (sx < 0 ? 44 : 0), cy - 3, 44, 7);
    ctx.fill();
    ctx.stroke();
  }
  ctx.fillRect(cx - 4, cy - 4, 8, 8);

  // ---- 空速帶（km/h） ----
  tape(ctx, 6, 34, 62, 270, kmh(s), 20, 20, 'left');
  ctx.fillStyle = '#ff5ad1';
  ctx.font = `600 12px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText('km/h', 37, 24);
  // 失速速度以下畫紅色
  const stallY = 169 + (kmh(s) - 55 * 3.6); // 1 像素 = 1 km/h
  ctx.fillStyle = '#d12a1d';
  ctx.fillRect(60, Math.max(34, Math.min(304, stallY)), 6, Math.max(0, 304 - Math.max(34, stallY)));

  // ---- 高度帶（公尺） ----
  tape(ctx, 316, 34, 62, 270, s.height, 50, 25, 'right');
  ctx.fillStyle = '#ff5ad1';
  ctx.font = `600 12px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText('公尺', 347, 24);
  // 爬升率
  const vs = Math.round(s.vs);
  ctx.fillStyle = vs < -6 ? '#ffb020' : '#ffffff';
  ctx.font = `600 13px ${MONO}`;
  ctx.fillText(`${vs > 0 ? '+' : ''}${vs} m/s`, 347, 318);

  // ---- 航向（下面） ----
  ctx.save();
  ctx.beginPath();
  ctx.rect(74, 324, 236, 56);
  ctx.clip();
  ctx.fillStyle = '#1a1e24';
  ctx.fillRect(74, 324, 236, 56);
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.font = `600 13px ${MONO}`;
  ctx.textAlign = 'center';
  const PXD = 3.2;
  const start = Math.floor((s.heading - 40) / 5) * 5;
  for (let d = start; d <= s.heading + 40; d += 5) {
    const x = cx + (d - s.heading) * PXD;
    const hd = ((d % 360) + 360) % 360;
    ctx.beginPath();
    ctx.moveTo(x, 324);
    ctx.lineTo(x, hd % 10 === 0 ? 336 : 331);
    ctx.stroke();
    if (hd % 30 === 0) ctx.fillText(headingLabel(hd), x, 350);
  }
  ctx.restore();
  ctx.fillStyle = '#000000';
  ctx.strokeStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect(cx - 26, 356, 52, 22, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 16px ${MONO}`;
  ctx.fillText(String(Math.round(s.heading) % 360).padStart(3, '0'), cx, 368);

  // ---- 狀態字 ----
  ctx.font = `700 14px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#3fe06a';
  ctx.fillText(s.airborne ? 'THR MAN' : s.brake ? 'BRAKE' : 'TAXI', 80, 18);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#c9d3de';
  ctx.fillText(s.airborne ? 'A/P OFF' : 'GND', 304, 18);
  if (s.stall && Math.floor(blink * 3) % 2 === 0) {
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ff2b1f';
    ctx.font = `800 30px ${FONT}`;
    ctx.fillText('失速 STALL', cx, cy + 70);
  }
  if (s.airborne && s.height < 80 && s.vs < -7) {
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffb020';
    ctx.font = `800 22px ${FONT}`;
    ctx.fillText('SINK RATE', cx, cy - 70);
  }
}

function headingLabel(d) {
  return { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[d] ?? String(d / 10);
}

/** 捲動的刻度帶（空速、高度）：每 step 單位一格（perStep 像素），中間的框顯示目前的數值 */
function tape(ctx, x, y, w, h, value, step, perStep, align) {
  const cy = y + h / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = '#3a4048';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.font = `600 14px ${MONO}`;
  ctx.textBaseline = 'middle';
  const range = Math.ceil(h / 2 / perStep) + 1;
  const first = Math.floor(value / step) * step - range * step;
  for (let v = first; v <= value + range * step; v += step) {
    if (v < 0) continue;
    const ty = cy - ((v - value) / step) * perStep;
    const tick = align === 'left' ? [x + w - 12, x + w] : [x, x + 12];
    ctx.beginPath();
    ctx.moveTo(tick[0], ty);
    ctx.lineTo(tick[1], ty);
    ctx.stroke();
    if (v % (step * 2) === 0) {
      ctx.textAlign = align === 'left' ? 'right' : 'left';
      ctx.fillText(String(v), align === 'left' ? x + w - 16 : x + 16, ty);
    }
  }
  ctx.restore();
  // 目前的數值
  ctx.fillStyle = '#000000';
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(x - 2, cy - 15, w + 4, 30, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 19px ${MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(Math.max(0, Math.round(value))), x + w / 2, cy + 1);
}

/** 導航顯示器：航向朝上的羅盤、松山機場跑道的位置（找得到回去的路） */
function drawNd(ctx, s) {
  const W = 384;
  ctx.fillStyle = '#05070a';
  ctx.fillRect(0, 0, W, W);
  const cx = 192;
  const cy = 250;
  const R = 170;
  const scale = 22; // 每個像素幾公尺（半徑 170 像素 ≈ 3.7 公里）
  const yaw = s.yaw;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const toScreen = (wx, wz) => {
    const dx = wx - s.x;
    const dz = wz - s.z;
    return [cx + (dx * rx + dz * rz) / scale, cy - (dx * fx + dz * fz) / scale];
  };
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 30, W, W - 30);
  ctx.clip();
  // 距離圈
  ctx.strokeStyle = '#3b4652';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 6]);
  for (const r of [R / 2]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  // 跑道
  if (s.runway) {
    const [a, b] = s.runway;
    const pa = toScreen(a.x, a.z);
    const pb = toScreen(b.x, b.z);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(pa[0], pa[1]);
    ctx.lineTo(pb[0], pb[1]);
    ctx.stroke();
    ctx.fillStyle = '#3fe0ff';
    ctx.font = `700 13px ${FONT}`;
    ctx.textAlign = 'center';
    const mx = Math.max(16, Math.min(W - 16, (pa[0] + pb[0]) / 2));
    const my = Math.max(44, Math.min(W - 10, (pa[1] + pb[1]) / 2 - 14));
    ctx.fillText('松山機場', mx, my);
  }
  if (s.tower) {
    const [tx, ty] = toScreen(s.tower.x, s.tower.z);
    ctx.fillStyle = '#ff5ad1';
    ctx.beginPath();
    ctx.arc(tx, ty, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `700 12px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText('101', tx + 7, ty + 4);
  }
  // 羅盤（航向朝上）
  ctx.translate(cx, cy);
  ctx.strokeStyle = '#ffffff';
  ctx.fillStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  ctx.stroke();
  ctx.font = `600 14px ${MONO}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let d = 0; d < 360; d += 10) {
    const a = ((d - s.heading) / RAD) - Math.PI / 2;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    const r0 = d % 30 === 0 ? R - 14 : R - 8;
    ctx.beginPath();
    ctx.moveTo(c * r0, sn * r0);
    ctx.lineTo(c * R, sn * R);
    ctx.stroke();
    if (d % 30 === 0) ctx.fillText(headingLabel(d), c * (R - 26), sn * (R - 26));
  }
  ctx.restore();
  // 自己的飛機（三角形）
  ctx.strokeStyle = '#ffd23a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 14);
  ctx.lineTo(cx - 10, cy + 12);
  ctx.lineTo(cx + 10, cy + 12);
  ctx.closePath();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy - 14);
  ctx.lineTo(cx, cy - R);
  ctx.setLineDash([4, 6]);
  ctx.stroke();
  ctx.setLineDash([]);
  // 上面的數字
  ctx.fillStyle = '#05070a';
  ctx.fillRect(0, 0, W, 30);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 15px ${MONO}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`GS ${Math.round(kmh(s))}`, 8, 16);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#3fe06a';
  ctx.fillText(`HDG ${String(Math.round(s.heading) % 360).padStart(3, '0')}°`, cx, 16);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#c9d3de';
  ctx.font = `600 13px ${FONT}`;
  if (s.runway) {
    const [a, b] = s.runway;
    const d = Math.hypot((a.x + b.x) / 2 - s.x, (a.z + b.z) / 2 - s.z);
    ctx.fillText(`機場 ${(d / 1000).toFixed(1)} km`, W - 8, 16);
  }
}

/** 引擎顯示器：兩具引擎的推力（N1）錶、油門、起落架、機上的訊息 */
function drawEngines(ctx, s, n1) {
  const W = 384;
  ctx.fillStyle = '#05070a';
  ctx.fillRect(0, 0, W, W);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 2; i++) {
    const cx = 100 + i * 184;
    const cy = 90;
    const r = 58;
    const frac = n1[i] / 110;
    ctx.strokeStyle = '#5a636e';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, r, Math.PI, Math.PI * 2.1);
    ctx.stroke();
    ctx.strokeStyle = '#ff3a2a';
    ctx.beginPath();
    ctx.arc(cx, cy, r, Math.PI * 2.0, Math.PI * 2.1);
    ctx.stroke();
    ctx.fillStyle = '#2b3138';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r - 4, Math.PI, Math.PI + Math.PI * 1.1 * frac);
    ctx.closePath();
    ctx.fill();
    const a = Math.PI + Math.PI * 1.1 * frac;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * (r - 6), cy + Math.sin(a) * (r - 6));
    ctx.stroke();
    ctx.fillStyle = '#000000';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(cx - 4, cy + 4, 60, 26, 3);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 18px ${MONO}`;
    ctx.fillText(n1[i].toFixed(1), cx + 26, cy + 18);
    ctx.fillStyle = '#9aa3ad';
    ctx.font = `600 12px ${FONT}`;
    ctx.fillText(`引擎 ${i + 1}`, cx - 30, cy + 18);
  }
  ctx.fillStyle = '#3fe0ff';
  ctx.font = `700 14px ${FONT}`;
  ctx.fillText('N1 %', W / 2, 40);
  // 油門
  ctx.fillStyle = '#c9d3de';
  ctx.font = `600 15px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.fillText('油門', 24, 172);
  ctx.fillStyle = '#2b3138';
  ctx.fillRect(80, 162, 220, 20);
  ctx.fillStyle = '#3fe06a';
  ctx.fillRect(80, 162, 220 * s.throttle, 20);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 16px ${MONO}`;
  ctx.fillText(`${Math.round(s.throttle * 100)}%`, 310, 172);
  // 燃油（隨著油門慢慢少一點，純裝飾）
  ctx.fillStyle = '#c9d3de';
  ctx.font = `600 15px ${FONT}`;
  ctx.fillText('燃油', 24, 206);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 16px ${MONO}`;
  ctx.fillText(`${(8.4 - s.flightTime * 0.0006 * (0.4 + s.throttle)).toFixed(2)} t`, 80, 206);
  // 起落架：飛低的時候放下來（綠色），飛高收起來
  const down = !s.airborne || s.height < 250;
  ctx.fillStyle = '#c9d3de';
  ctx.font = `600 15px ${FONT}`;
  ctx.fillText('起落架', 200, 206);
  ctx.fillStyle = down ? '#3fe06a' : '#ffffff';
  ctx.font = `700 15px ${MONO}`;
  ctx.fillText(down ? 'DOWN' : 'UP', 262, 206);
  // 訊息
  ctx.strokeStyle = '#3b4652';
  ctx.beginPath();
  ctx.moveTo(16, 228);
  ctx.lineTo(W - 16, 228);
  ctx.stroke();
  const lines = [];
  if (s.stall) lines.push(['失速：加油門、壓機頭', '#ff3a2a']);
  if (s.airborne && s.height < 80 && s.vs < -7) lines.push(['下降太快：拉機頭', '#ffb020']);
  if (Math.abs(s.roll) > 0.75) lines.push(['傾斜太大', '#ffb020']);
  if (s.hijacked) lines.push(['塔台：GO 航空 劫機，請立刻降落！', '#ffb020']);
  if (s.brake && !s.airborne) lines.push(['煞車中', '#3fe0ff']);
  if (!s.airborne && s.speed * 3.6 > 230) lines.push(['可以起飛：拉機頭', '#3fe06a']);
  if (!lines.length) lines.push([s.airborne ? '飛行中　一切正常' : '地面滑行', '#3fe06a']);
  ctx.font = `700 15px ${FONT}`;
  lines.slice(0, 5).forEach(([text, color], i) => {
    ctx.fillStyle = color;
    ctx.fillText(text, 24, 252 + i * 24);
  });
}

/** 備用儀表：三個圓形的指針錶（空速、姿態、高度） */
function drawStandby(ctx, s) {
  ctx.fillStyle = '#111316';
  ctx.fillRect(0, 0, 384, 128);
  const dial = (cx, label) => {
    ctx.fillStyle = '#050607';
    ctx.strokeStyle = '#59616b';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, 64, 54, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#9aa3ad';
    ctx.font = `600 10px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(label, cx, 96);
  };
  const needle = (cx, frac, color = '#ffffff', len = 46) => {
    const a = frac * Math.PI * 2 - Math.PI / 2;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx, 64);
    ctx.lineTo(cx + Math.cos(a) * len, 64 + Math.sin(a) * len);
    ctx.stroke();
  };
  const ticks = (cx, n) => {
    ctx.strokeStyle = '#dfe3e8';
    ctx.lineWidth = 1.5;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 46, 64 + Math.sin(a) * 46);
      ctx.lineTo(cx + Math.cos(a) * 52, 64 + Math.sin(a) * 52);
      ctx.stroke();
    }
  };
  // 空速（一圈 500 km/h）
  dial(64, 'km/h');
  ticks(64, 10);
  needle(64, Math.min(1, kmh(s) / 500));
  // 姿態（小的）
  ctx.save();
  ctx.beginPath();
  ctx.arc(192, 64, 52, 0, Math.PI * 2);
  ctx.clip();
  ctx.translate(192, 64);
  ctx.rotate(-s.roll);
  const off = s.pitch * RAD * 2.2;
  ctx.fillStyle = '#2d7fd4';
  ctx.fillRect(-80, -160 + off, 160, 160);
  ctx.fillStyle = '#8a5a2b';
  ctx.fillRect(-80, off, 160, 160);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(-80, off);
  ctx.lineTo(80, off);
  ctx.stroke();
  ctx.restore();
  ctx.strokeStyle = '#59616b';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(192, 64, 54, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = '#ffd23a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(166, 64);
  ctx.lineTo(184, 64);
  ctx.moveTo(200, 64);
  ctx.lineTo(218, 64);
  ctx.stroke();
  // 高度（長針一圈 1000 公尺）
  dial(320, '公尺');
  ticks(320, 10);
  needle(320, (Math.max(0, s.height) % 1000) / 1000);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 13px ${MONO}`;
  ctx.textAlign = 'center';
  ctx.fillText(String(Math.max(0, Math.round(s.height))).padStart(4, '0'), 320, 44);
}

/** 遮光板上的自動駕駛面板（數字窗：速度、航向、高度、爬升率；自動駕駛沒有接上） */
function drawMcp(ctx, s) {
  ctx.fillStyle = '#2a2e34';
  ctx.fillRect(0, 0, 768, 64);
  const win = (x, label, value) => {
    ctx.fillStyle = '#c9ccd1';
    ctx.font = `700 13px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, 13);
    ctx.fillStyle = '#060707';
    ctx.fillRect(x - 54, 24, 108, 32);
    ctx.fillStyle = '#ffb347';
    ctx.font = `700 24px ${MONO}`;
    ctx.fillText(value, x, 41);
  };
  win(90, 'SPD km/h', String(Math.round(kmh(s))).padStart(3, '0'));
  win(260, 'HDG', String(Math.round(s.heading) % 360).padStart(3, '0'));
  win(430, 'ALT m', String(Math.max(0, Math.round(s.height / 10) * 10)).padStart(4, '0'));
  win(600, 'V/S m/s', `${s.vs >= 0 ? '+' : '-'}${String(Math.abs(Math.round(s.vs))).padStart(2, '0')}`);
  // 自動駕駛按鈕（沒亮：自己開）
  ctx.fillStyle = '#16191d';
  ctx.fillRect(690, 18, 60, 36);
  ctx.fillStyle = '#5a636e';
  ctx.font = `700 13px ${MONO}`;
  ctx.fillText('A/P', 720, 36);
}

// ---------------------------------------------------------------------------
// 不會動的面板（畫一次）

function drawOverhead(ctx, w, h) {
  ctx.fillStyle = '#4a4f57';
  ctx.fillRect(0, 0, w, h);
  const rand = mulberry(7);
  const labels = ['電力', '燃油', '液壓', '空調', '防冰', '燈光', '引擎啟動', '氧氣'];
  let y = 14;
  let row = 0;
  while (y < h - 40) {
    const cols = 3;
    const bw = (w - 24) / cols;
    for (let c = 0; c < cols; c++) {
      const x = 12 + c * bw;
      const bh = 64;
      ctx.strokeStyle = '#d8dce0';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 3, y, bw - 6, bh);
      ctx.fillStyle = '#e6e9ec';
      ctx.font = `600 12px ${FONT}`;
      ctx.textAlign = 'left';
      ctx.fillText(labels[(row * cols + c) % labels.length], x + 8, y + 14);
      const n = 3 + Math.floor(rand() * 3);
      for (let k = 0; k < n; k++) {
        const sx = x + 16 + k * ((bw - 30) / n);
        const kind = rand();
        if (kind < 0.45) {
          // 撥桿開關
          ctx.fillStyle = '#1b1d20';
          ctx.beginPath();
          ctx.arc(sx + 6, y + 42, 7, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#c8ccd0';
          ctx.fillRect(sx + 4, y + 26, 4, 16);
        } else if (kind < 0.8) {
          // 亮燈按鈕
          const lit = rand() < 0.35;
          ctx.fillStyle = '#16181b';
          ctx.fillRect(sx - 2, y + 24, 24, 28);
          ctx.fillStyle = lit ? (rand() < 0.5 ? '#3fe0ff' : '#f2f4f7') : '#2a2d31';
          ctx.fillRect(sx, y + 40, 20, 9);
          ctx.fillStyle = '#5a6068';
          ctx.fillRect(sx, y + 27, 20, 9);
        } else {
          // 旋鈕
          ctx.fillStyle = '#16181b';
          ctx.beginPath();
          ctx.arc(sx + 8, y + 40, 10, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = '#ffffff';
          ctx.beginPath();
          ctx.moveTo(sx + 8, y + 40);
          ctx.lineTo(sx + 8 + Math.cos(rand() * 6) * 9, y + 40 + Math.sin(rand() * 6) * 9);
          ctx.stroke();
        }
      }
    }
    y += 74;
    row += 1;
  }
  ctx.fillStyle = '#e6e9ec';
  ctx.font = `700 14px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.fillText('GO CITY 航空工業　GC-200', w / 2, h - 14);
}

function drawPedestal(ctx, w, h) {
  ctx.fillStyle = '#3a3f46';
  ctx.fillRect(0, 0, w, h);
  const rand = mulberry(11);
  for (let y = 10; y < h - 40; y += 70) {
    ctx.strokeStyle = '#cfd3d8';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(8, y, w - 16, 60);
    // 小螢幕（無線電頻率）
    ctx.fillStyle = '#060707';
    ctx.fillRect(18, y + 8, 100, 22);
    ctx.fillStyle = '#ffb347';
    ctx.font = `700 15px ${MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText((118 + rand() * 18).toFixed(3), 24, y + 19);
    ctx.fillStyle = '#060707';
    ctx.fillRect(138, y + 8, 100, 22);
    ctx.fillStyle = '#e6e9ec';
    ctx.fillText((118 + rand() * 18).toFixed(3), 144, y + 19);
    for (let k = 0; k < 5; k++) {
      ctx.fillStyle = '#16181b';
      ctx.beginPath();
      ctx.arc(30 + k * 46, y + 45, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#c8ccd0';
      ctx.fillRect(28 + k * 46, y + 37, 4, 8);
    }
  }
}

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
