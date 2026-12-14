import { Group } from 'three';
import { GeometryBuilder } from '../../utils/GeometryBuilder.js';
import { staticMesh } from '../../utils/meshes.js';
import { FACADE_CELL, FACADE_LAYOUT } from '../textures.js';
import { ARCADE_HEIGHT, SHOP_TOP } from './Streetscape.js';

/**
 * [建築細節] 公寓外牆的立體細節：照著外牆貼圖每一格畫的東西，做出真的凸出來的
 *   鐵窗（鐵籠＋浪板遮雨棚）、陽台（樓板＋矮牆）、冷氣機。
 * 貼圖本來就畫著這些東西，立體的版本剛好蓋在畫的位置上，正面用同一塊貼圖（晚上的窗戶燈光也一樣），
 * 遠處還是看平面貼圖，所以只有玩家附近才做（分區做好、走遠了拆掉），手機也跑得動。
 * 不加在：1 樓（門、店面）、店面招牌的高度、直立招牌旁邊、被隔壁建築擋住的牆、凹進去的轉角。
 */

const ZONE = 96; // 分區大小（公尺）
const RANGE = { 高: 180, 中: 140, 低: 100, 極低: 0 }; // 畫質 → 多遠以內有立體細節（公尺；再遠就看不太出來了）
const KEEP = 48; // 超過範圍再多這麼多才拆掉（不會在邊界一直蓋了又拆）
const BUDGET_MS = 3; // 每格畫面最多花多少時間蓋（毫秒；一個分區可以分好幾格畫面蓋完）
const MIN_Y = 3.3; // 離地面至少這麼高（不會碰到門的雨遮和門牌）
const SIGN_CLEARANCE = 1.45; // 店面上方的橫式招牌高度
const TEX = FACADE_CELL * FACADE_LAYOUT.columns; // 貼圖大小（像素）

// 尺寸（公尺）
const CAGE_DEPTH = 0.42; // 鐵窗凸出
const AWNING_DEPTH = 0.6; // 遮雨棚凸出
const BALCONY_DEPTH = 0.85; // 陽台凸出
const SLAB = 0.12; // 陽台樓板厚度
const PARAPET = 0.12; // 陽台矮牆厚度
const AC_DEPTH = 0.36; // 冷氣機凸出

// 貼圖裡（每一格 64×64 像素，左上角是 0,0）各部分的位置，和 textures.js 的 drawApartmentFacade 一致
const CAGE = { x0: 6, x1: 58, y0: 13, y1: 49 }; // 鐵窗正面（含上下的橫桿）
const CAGE_SIDE_L = { x0: 6, x1: 15 };
const CAGE_SIDE_R = { x0: 49, x1: 58 };
const CAGE_BOTTOM = { x0: 6, x1: 58, y0: 47, y1: 49 };
const AWNING = { x0: 4, x1: 60, y0: 7, y1: 13 }; // 浪板遮雨棚
const BALCONY = { x0: 3, x1: 61, y0: 38, y1: 64 }; // 陽台矮牆（到樓板線）
const PARAPET_FILL = { x0: 8, x1: 56, y0: 44, y1: 58 }; // 矮牆的磁磚（側面、底面用）
const PARAPET_CAP = { x0: 3, x1: 61, y0: 38, y1: 40 };
const AC = { w: 14, h: 10 }; // 冷氣機（左上角位置在 cells 裡）
const AC_BODY = { dx0: 9, dx1: 13, dy0: 1, dy1: 9 }; // 冷氣機外殼的素色部分（側面用）

export class BuildingDetails {
  /** cells：公寓外牆貼圖每一格的內容；footprints：找隔壁建築（被擋住的牆不加） */
  constructor({ cells, footprints }) {
    this.cells = cells;
    this.footprints = footprints;
    this.material = null; // 和公寓外牆同一個材質（晚上窗戶的燈也會亮）
    this.group = new Group();
    this.group.name = 'BuildingDetails';
    this.zones = new Map();
    this.range = RANGE['高'];
    this.stats = { walls: 0, zones: 0, built: 0, quads: 0 }; // quads：現在畫面上有幾個面（每面 2 個三角形）
    this._queue = [];
  }

  /**
   * 登記一棟公寓（OsmBuildings 建外牆時呼叫）：ring 外框、col0 第一面牆從貼圖第幾欄開始、
   * floor 每層樓高、ground 地面、top 屋頂、color 外牆顏色、kinds 哪幾面是店面／騎樓、signs 直立招牌的位置
   */
  add(ring, { col0, floor, ground, top, color, kinds = null, signs = null }) {
    const n = ring.length / 2;
    const cols = FACADE_LAYOUT.columns;
    let col = col0;
    // 每個轉角是不是凹進去的（凹角兩邊的東西會互相撞到）
    const reflex = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const p = (i - 1 + n) % n;
      const j = (i + 1) % n;
      const ax = ring[i * 2] - ring[p * 2];
      const az = ring[i * 2 + 1] - ring[p * 2 + 1];
      const bx = ring[j * 2] - ring[i * 2];
      const bz = ring[j * 2 + 1] - ring[i * 2 + 1];
      const cross = ax * bz - az * bx; // 外框是逆時針：凸角 < 0、凹角 > 0
      if (cross > 1e-6 * Math.hypot(ax, az) * Math.hypot(bx, bz)) reflex[i] = 1;
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = ring[i * 2];
      const az = ring[i * 2 + 1];
      const length = Math.hypot(ring[j * 2] - ax, ring[j * 2 + 1] - az);
      if (length < 0.05) continue; // 和 OsmBuildings 的 addWalls 一樣（貼圖的欄位要對得上）
      const bays = Math.max(1, Math.round(length / FACADE_LAYOUT.bayWidth));
      const start = col;
      col = (col + bays) % cols;
      if (length < 2.5) continue;
      const tx = (ring[j * 2] - ax) / length;
      const tz = (ring[j * 2 + 1] - az) / length;
      const shop = kinds?.[i] ? ground + (kinds[i] === 2 ? ARCADE_HEIGHT : SHOP_TOP) + SIGN_CLEARANCE : 0; // 店面那一面：招牌以上才加
      const wall = {
        ax, az, tx, tz, nx: -tz, nz: tx, length, bays, col: start, floor, ground, top, color,
        minY: Math.max(ground + MIN_Y, shop),
        signs: signs?.filter((s) => s.i === i) ?? null,
        skipFirst: reflex[i] === 1,
        skipLast: reflex[j] === 1,
      };
      const key = `${Math.floor((ax + tx * length * 0.5) / ZONE)},${Math.floor((az + tz * length * 0.5) / ZONE)}`;
      let zone = this.zones.get(key);
      if (!zone) {
        const [zx, zz] = key.split(',').map(Number);
        zone = { key, x: (zx + 0.5) * ZONE, z: (zz + 0.5) * ZONE, walls: [], built: false, mesh: null };
        this.zones.set(key, zone);
      }
      zone.walls.push(wall);
      this.stats.walls++;
    }
  }

  /** 每格畫面：玩家附近的分區蓋好細節，走遠了拆掉（level：畫質，決定範圍） */
  update(camera, level) {
    if (!this.material) return;
    const range = RANGE[level?.name] ?? RANGE['高'];
    this.range = range;
    const { x, z } = camera.position;
    const half = ZONE * 0.71; // 分區中心到角落的距離
    const want = [];
    for (const zone of this.zones.values()) {
      const d = Math.hypot(zone.x - x, zone.z - z) - half;
      if (zone.built) {
        if (range === 0 || d > range + KEEP) this._dispose(zone); // 畫質「極低」：全部拆掉
      } else if (range > 0 && d < range) want.push([d, zone]);
    }
    // 正在蓋的分區已經離開範圍：放棄
    const job = this._job;
    if (job && !want.some(([, zone]) => zone === job.zone)) this._job = null;
    if (want.length === 0) return;
    want.sort((a, b) => a[0] - b[0]); // 近的先蓋
    const start = performance.now();
    const deadline = () => performance.now() - start > BUDGET_MS;
    if (this._job && !this._step(this._job, deadline)) return; // 先把蓋到一半的蓋完
    for (const [, zone] of want) {
      if (zone.built || zone === this._job?.zone) continue;
      this._job = { zone, builder: new GeometryBuilder({ colors: true }), next: 0 };
      if (!this._step(this._job, deadline)) return;
    }
  }

  /** 繼續蓋一個分區（一面牆一面牆蓋，時間到就停，下一格畫面接著蓋）；蓋完回傳 true */
  _step(job, deadline) {
    const { zone, builder } = job;
    while (job.next < zone.walls.length) {
      this._wall(builder, zone.walls[job.next++]);
      if (deadline()) return false;
    }
    this._finish(zone, builder);
    this._job = null;
    return !deadline();
  }

  /** 把範圍內的分區一次全部蓋好（測試、或一開始用） */
  buildAll(camera, level) {
    this._job = null;
    const range = RANGE[level?.name] ?? RANGE['高'];
    const { x, z } = camera.position;
    for (const zone of this.zones.values()) {
      if (!zone.built && range > 0 && Math.hypot(zone.x - x, zone.z - z) - ZONE * 0.71 < range) this._build(zone);
    }
  }

  _dispose(zone) {
    if (zone.mesh) {
      this.group.remove(zone.mesh);
      zone.mesh.geometry.dispose();
      zone.mesh = null;
    }
    this.stats.quads -= zone.quads ?? 0;
    zone.quads = 0;
    zone.built = false;
    this.stats.zones--;
  }

  _build(zone) {
    const builder = new GeometryBuilder({ colors: true });
    for (const wall of zone.walls) this._wall(builder, wall);
    this._finish(zone, builder);
  }

  _finish(zone, builder) {
    zone.quads = builder.vertexCount / 4;
    this.stats.quads += zone.quads;
    zone.built = true; // 沒有細節的分區也算蓋好了，才不會每格畫面都重新算一次
    if (!builder.isEmpty) {
      zone.mesh = staticMesh(builder.build(), this.material, { cast: true, receive: true, name: `BuildingDetails ${zone.key}` });
      this.group.add(zone.mesh);
    }
    this.stats.zones++;
    this.stats.built++;
  }

  /** 一面牆：每一層樓（1 樓以上）、每一個開間，看貼圖那一格畫什麼就做什麼 */
  _wall(g, w) {
    const cols = FACADE_LAYOUT.columns;
    const rows = FACADE_LAYOUT.rows;
    const bw = w.length / w.bays; // 這面牆一個開間的寬度
    const fh = w.floor;
    const floors = Math.floor((w.top - w.ground) / fh + 1e-6);
    const footprints = this.footprints;
    for (let k = 0; k < w.bays; k++) {
      if ((k === 0 && w.skipFirst) || (k === w.bays - 1 && w.skipLast)) continue;
      const col = (w.col + k) % cols;
      const s0 = k * bw;
      // 隔壁的建築（牆外 0.6 公尺）有多高：那個高度以下被擋住，不用加
      const mid = s0 + bw / 2;
      const neighbour = footprints?.buildingAt(w.ax + w.tx * mid + w.nx * 0.6, w.az + w.tz * mid + w.nz * 0.6);
      const blockedBelow = neighbour ? (neighbour._top ?? w.ground + neighbour.h) : -Infinity;
      for (let f = 1; f < floors; f++) {
        const cellTop = w.ground + (f + 1) * fh;
        if (cellTop > w.top - 0.15) break;
        const row = rows - 1 - (f % rows);
        const cell = this.cells[row * cols + col];
        if (!cell) continue;
        const frame = { w, s0, bw, fh, cellTop, col, row, blockedBelow };
        if (cell.kind === 'grille') this._cage(g, frame);
        else if (cell.kind === 'balcony') this._balcony(g, frame);
        if (cell.ac) this._airConditioner(g, frame, cell.ac);
      }
    }
  }

  /** 這個範圍（牆上的 s、高度 y）能不能放：夠高、沒被隔壁擋住、旁邊沒有直立招牌 */
  _clear(frame, s0, s1, y0, y1) {
    const { w } = frame;
    if (y0 < w.minY || y0 < frame.blockedBelow + 0.05) return false;
    if (w.signs) for (const sign of w.signs) if (s1 > sign.s - 0.35 && s0 < sign.s + 0.35 && y1 > sign.y0 - 0.2 && y0 < sign.y1 + 0.2) return false;
    return true;
  }

  // ---------- 三種細節 ----------

  /** 鐵窗：正面（窗戶＋欄杆，用貼圖同一塊）、兩側、底面，上面一片斜斜的浪板遮雨棚 */
  _cage(g, frame) {
    const p = this._px(frame);
    const s0 = p.s(CAGE.x0);
    const s1 = p.s(CAGE.x1);
    const yb = p.y(CAGE.y1);
    const yt = p.y(CAGE.y0);
    const ya0 = p.y(AWNING.y0);
    const ya1 = p.y(AWNING.y1) + 0.02;
    if (!this._clear(frame, p.s(AWNING.x0), p.s(AWNING.x1), yb, ya0)) return;
    const q = this._quads(frame.w, g);
    q.front(s0, s1, yb, yt, CAGE_DEPTH, p.uv(CAGE));
    q.sideStart(s0, 0, CAGE_DEPTH, yb, yt, p.uv({ ...CAGE, ...CAGE_SIDE_L }));
    q.sideEnd(s1, 0, CAGE_DEPTH, yb, yt, p.uv({ ...CAGE, ...CAGE_SIDE_R }));
    q.bottom(s0, s1, 0, CAGE_DEPTH, yb, p.uv(CAGE_BOTTOM));
    // 遮雨棚：從牆上往外、往下斜
    const a0 = p.s(AWNING.x0);
    const a1 = p.s(AWNING.x1);
    q.awning(a0, a1, ya0, ya1, AWNING_DEPTH, p.uv(AWNING));
  }

  /** 陽台：樓板（凸出來）、矮牆的正面、內面、頂面、兩側 */
  _balcony(g, frame) {
    const p = this._px(frame);
    const s0 = p.s(BALCONY.x0);
    const s1 = p.s(BALCONY.x1);
    const floorY = frame.cellTop - frame.fh; // 這層樓的樓板
    const yb = floorY - SLAB;
    const yt = p.y(BALCONY.y0);
    if (!this._clear(frame, s0, s1, yb, yt)) return;
    const q = this._quads(frame.w, g);
    const D = BALCONY_DEPTH;
    const fill = p.uv(PARAPET_FILL);
    q.front(s0, s1, yb, yt, D, p.uv(BALCONY));
    q.sideStart(s0, 0, D, yb, yt, fill);
    q.sideEnd(s1, 0, D, yb, yt, fill);
    q.top(s0, s1, D - PARAPET, D, yt, p.uv(PARAPET_CAP));
    q.back(s0 + 0.02, s1 - 0.02, floorY, yt, D - PARAPET, fill);
    q.top(s0, s1, 0, D - PARAPET, floorY, fill);
    q.bottom(s0, s1, 0, D, yb, fill);
  }

  /** 冷氣機：一個凸出來的箱子，正面是貼圖上的風扇格柵 */
  _airConditioner(g, frame, at) {
    const p = this._px(frame);
    const s0 = p.s(at.x);
    const s1 = p.s(at.x + AC.w);
    const yb = p.y(at.y + AC.h);
    const yt = p.y(at.y);
    if (!this._clear(frame, s0, s1, yb, yt)) return;
    const q = this._quads(frame.w, g);
    const body = p.uv({ x0: at.x + AC_BODY.dx0, x1: at.x + AC_BODY.dx1, y0: at.y + AC_BODY.dy0, y1: at.y + AC_BODY.dy1 });
    q.front(s0, s1, yb, yt, AC_DEPTH, p.uv({ x0: at.x, x1: at.x + AC.w, y0: at.y, y1: at.y + AC.h }));
    q.sideStart(s0, 0, AC_DEPTH, yb, yt, body);
    q.sideEnd(s1, 0, AC_DEPTH, yb, yt, body);
    q.top(s0, s1, 0, AC_DEPTH, yt, body);
    q.bottom(s0, s1, 0, AC_DEPTH, yb, body);
  }

  // ---------- 座標換算 ----------

  /** 貼圖格子裡的像素 → 牆上的位置 s（公尺）、高度 y、貼圖座標 */
  _px(frame) {
    const { s0, bw, fh, cellTop, col, row } = frame;
    const sx = bw / FACADE_CELL;
    const sy = fh / FACADE_CELL;
    return {
      s: (px) => s0 + px * sx,
      y: (py) => cellTop - py * sy,
      // 貼圖座標：u 往右、v 往上（canvas 的 y 往下，所以 v = 1 - y）
      uv: (r) => [(col * FACADE_CELL + r.x0) / TEX, 1 - (row * FACADE_CELL + r.y1) / TEX, (col * FACADE_CELL + r.x1) / TEX, 1 - (row * FACADE_CELL + r.y0) / TEX],
    };
  }

  /**
   * 牆的座標系：s 沿著牆（從外框的第 i 點往第 i+1 點）、d 往外、y 往上。
   * 每一個面用 addQuad(原點, U, V)：法線 = U × V，要朝外才看得到。
   */
  _quads(w, g) {
    const { ax, az, tx, tz, nx, nz, color } = w;
    const at = (s, d) => [ax + tx * s + nx * d, az + tz * s + nz * d];
    const add = (o, y, ux, uy, uz, vx, vy, vz, uv) => g.addQuad(o[0], y, o[1], ux, uy, uz, vx, vy, vz, uv[0], uv[1], uv[2], uv[3], color);
    return {
      // 朝外（法線 n）
      front: (s0, s1, y0, y1, d, uv) => add(at(s0, d), y0, tx * (s1 - s0), 0, tz * (s1 - s0), 0, y1 - y0, 0, uv),
      // 朝牆（法線 -n）
      back: (s0, s1, y0, y1, d, uv) => add(at(s1, d), y0, -tx * (s1 - s0), 0, -tz * (s1 - s0), 0, y1 - y0, 0, [uv[2], uv[1], uv[0], uv[3]]),
      // 開頭那一側（法線 -t）
      sideStart: (s, d0, d1, y0, y1, uv) => add(at(s, d0), y0, nx * (d1 - d0), 0, nz * (d1 - d0), 0, y1 - y0, 0, uv),
      // 結尾那一側（法線 +t）
      sideEnd: (s, d0, d1, y0, y1, uv) => add(at(s, d1), y0, -nx * (d1 - d0), 0, -nz * (d1 - d0), 0, y1 - y0, 0, uv),
      // 朝下
      bottom: (s0, s1, d0, d1, y, uv) => add(at(s0, d0), y, tx * (s1 - s0), 0, tz * (s1 - s0), nx * (d1 - d0), 0, nz * (d1 - d0), uv),
      // 朝上（從外緣往牆：貼圖的橫向沿著牆）
      top: (s0, s1, d0, d1, y, uv) => add(at(s0, d1), y, tx * (s1 - s0), 0, tz * (s1 - s0), -nx * (d1 - d0), 0, -nz * (d1 - d0), uv),
      // 斜的遮雨棚：上面（朝上、朝外）和下面（朝下）；浪板的直條紋沿著斜坡，靠牆那邊是貼圖的上緣
      awning: (s0, s1, y0, y1, d, uv) => {
        add(at(s1, 0), y0, -tx * (s1 - s0), 0, -tz * (s1 - s0), nx * d, y1 - y0, nz * d, [uv[2], uv[3], uv[0], uv[1]]);
        add(at(s0, 0), y0, tx * (s1 - s0), 0, tz * (s1 - s0), nx * d, y1 - y0, nz * d, [uv[0], uv[3], uv[2], uv[1]]);
      },
    };
  }
}
