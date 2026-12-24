// [北台灣隧道] 背景執行緒：畫出隧道、地下道——露天的引道（路面、擋土牆、牆頂）、有蓋子的隧道（路面、牆、拱頂、燈）、洞口，
// 順便算好碰撞的牆和路面的高度。地面上的洞在 regionWorker.js 挖（tunnelShape.js 的 Holes）。
// 形狀的定義見 tunnelShape.js；路面高度由 tools/north/tunnels.mjs 算好放在格子檔裡。
import { CUT, INNER, ROOF, TUBE, WALL, WALL_GAP } from './tunnelShape.js';
import { dashed, densify, frames, hex, strip } from './workerGeo.js';

const PARAPET = 0.9; // 牆頂比地面高多少（人、車才不會掉下去）
const CURB = 0.14; // 引道剛開始、還很淺的地方：只有矮矮的路緣
const MEDIAN = 0.85; // 來回兩條引道中間的護欄
const WING = 1.2; // 洞口兩邊多做一點牆
const LAMP_PERIOD = 12; // 隧道的貼圖每幾公尺重複一次（兩盞燈）
const APRON = 2.5; // 引道接到地面的那一頭，路面往外多鋪幾公尺
const FORK_ROOM = 1.3; // 中間的牆離車道中心至少要這麼遠，車子才過得去
const LEDGE = 0.6; // 旁邊那條路和自己差這麼多高：中間要有牆
const TALL = 3.6; // 洞口上面的牆，碰撞從路面上面這麼高開始（公車 3.3 公尺，不要卡在比較矮的洞口）
const CONCRETE = hex('#aaa69d'); // 乘上水泥的貼圖
const CONCRETE_DARK = hex('#8f8c86');
const PORTAL = hex('#b8b2a6');
const PANEL = 6; // 水泥貼圖一張是幾公尺
const WHITE = hex('#f2f2ee');
const YELLOW = hex('#f0c43a');
const PLAIN = [1, 1, 1];
/** 隧道貼圖直的方向：0～WALL_V 是牆（底到頂）、WALL_V～CEIL_V 是天花板（角落到正中間）、最上面一條是全白的（標線用） */
export const WALL_V = 0.5;
export const CEIL_V = 0.94;
const WHITE_V = 0.98;

const heading = (r) => (r.oneway === 1 ? 1 : r.oneway === 2 ? -1 : 0);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** 附近別條隧道的車道（匝道分出去的地方不能有牆；來回兩條貼在一起的中間要有牆） */
class Beside {
  constructor(list) {
    this.cell = 20;
    this.cells = new Map();
    this.segs = [];
    for (const r of list) {
      const half = r.width / 2;
      for (let k = 0; k + 3 < r.p.length; k += 2) {
        const id = this.segs.length;
        const s = [r.p[k], r.p[k + 1], r.p[k + 2], r.p[k + 3], r.deck[k / 2], r.deck[k / 2 + 1], half, r, heading(r)];
        this.segs.push(s);
        const c = this.cell;
        const m = half + 3;
        for (let i = Math.floor((Math.min(s[0], s[2]) - m) / c); i <= Math.floor((Math.max(s[0], s[2]) + m) / c); i++) {
          for (let j = Math.floor((Math.min(s[1], s[3]) - m) / c); j <= Math.floor((Math.max(s[1], s[3]) + m) / c); j++) {
            const key = i * 100003 + j;
            const at = this.cells.get(key);
            if (at) at.push(id);
            else this.cells.set(key, [id]);
          }
        }
      }
    }
  }

  /**
   * (x, z) 落在別條隧道的車道裡嗎（高度差不多的）。[tx, tz]：自己的方向（單行道才有）。
   * 沒有：null；有：{ oncoming：對向的（中間要有牆）, h：那條路的路面高度, s：那一段 }
   */
  at(x, z, h, self, tx = 0, tz = 0, reach = INNER) {
    let found = null;
    for (const id of this.cells.get(Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell)) ?? []) {
      const s = this.segs[id];
      if (s[7] === self) continue;
      const dx = s[2] - s[0];
      const dz = s[3] - s[1];
      const len2 = dx * dx + dz * dz || 1;
      const u = ((x - s[0]) * dx + (z - s[1]) * dz) / len2;
      if (u < -0.02 || u > 1.02) continue;
      const t = clamp(u, 0, 1);
      if (Math.hypot(x - s[0] - dx * t, z - s[1] - dz * t) > s[6] + reach) continue;
      const y = s[4] + (s[5] - s[4]) * t;
      if (Math.abs(y - h) > LEDGE) continue;
      const oncoming = s[8] !== 0 && (tx || tz) && (dx * tx + dz * tz) * s[8] < -0.9 * Math.sqrt(len2);
      if (!oncoming) return { oncoming: false, h: y, s };
      found = { oncoming: true, h: y, s };
    }
    return found;
  }

  /**
   * 旁邊有一條方向一樣（或相反）、但是比較高或比較低的隧道，近到兩邊的牆會伸到對方那裡：
   * 回傳兩條路的路邊離多遠（負的：路面疊到）；沒有就是 null。[nx, nz]：往那一邊的方向，o：查的地方離中線多遠
   */
  step(x, z, nx, nz, o, h, self, half) {
    let gap = null;
    const qx = x + nx * o;
    const qz = z + nz * o;
    for (const id of this.cells.get(Math.floor(qx / this.cell) * 100003 + Math.floor(qz / this.cell)) ?? []) {
      const s = this.segs[id];
      const other = s[7];
      if (other === self) continue;
      const dx = s[2] - s[0];
      const dz = s[3] - s[1];
      const len = Math.hypot(dx, dz) || 1;
      if (Math.abs(dx * nx + dz * nz) > 0.4 * len) continue; // 交叉的：上下錯開，不是並排
      const u = ((x - s[0]) * dx + (z - s[1]) * dz) / (len * len);
      if (u < -0.02 || u > 1.02) continue;
      const apart = (s[0] + dx * u - x) * nx + (s[1] + dz * u - z) * nz;
      const between = apart - half - s[6];
      if (apart < 0.5 || between > 2 * WALL_GAP || (gap !== null && between >= gap)) continue;
      const y = s[4] + (s[5] - s[4]) * clamp(u, 0, 1);
      if (Math.abs(y - h) <= LEDGE) continue;
      const low = y < h ? other : self;
      if (low.layer === TUBE && Math.abs(y - h) > low.clear + ROOF) continue; // 從上面過去
      gap = between;
    }
    return gap;
  }
}

/**
 * tunnels：prepareTunnels 的 list；ctx：
 *   sample 地面高度、rankOf(r)、lanesOf(r) 每個方向幾線、skinOf(r) 路面比 deck 高多少、
 *   open { roads, marks } 露天的路面和標線、concrete 水泥（擋土牆、洞口）、floor 隧道裡的路面、shell 隧道裡面的牆和天花板、
 *   colliders、decks（站得上去的頂蓋）、floors（路面高度，格式見 FloorIndex）、lamps（燈的位置 [x, y, z, …]）
 */
export function buildTunnels(tunnels, ctx) {
  const beside = new Beside(tunnels);
  for (const r of tunnels) if (!r.ghost) (r.layer === CUT ? buildCut : buildTube)(shapeOf(r, beside, ctx), ctx);
}

/** 補點、方向、兩邊的牆離中線多遠、哪幾段的外面接著別條隧道（沒有牆） */
function shapeOf(r, beside, ctx) {
  const half = r.width / 2;
  // 旁邊有別條隧道的要看細一點
  let close = false;
  for (let k = 0; k < r.p.length && !close; k += 2) {
    for (const [dx, dz] of [[0, 0], [half + 1, 0], [-half - 1, 0], [0, half + 1], [0, -half - 1]]) {
      if (beside.at(r.p[k] + dx, r.p[k + 1] + dz, r.deck[k / 2], r, 0, 0, 2)) close = true;
    }
  }
  const { p, extra: deck } = densify(r.p, close ? 3 : r.layer === CUT ? 6 : LAMP_PERIOD, r.deck);
  const f = frames(p, r.t0, r.t1);
  const n = f.n;
  const one = heading(r);
  const skin = ctx.skinOf(r);
  const h = deck.map((v) => v + skin);
  const inner = [new Float32Array(n).fill(half + INNER), new Float32Array(n).fill(half + INNER)]; // 左、右
  const tight = [new Uint8Array(n), new Uint8Array(n)]; // 1：和對向的那一條共用一道薄薄的牆；2：旁邊那一條比較高或比較低，牆不能伸到它那裡
  const none = [new Uint8Array(n), new Uint8Array(n)]; // 第 k 段（k～k+1）沒有牆
  const fork = [new Uint8Array(n), new Uint8Array(n)]; // 剛分岔、兩條路還疊在一起：中間放不下牆
  if (close) {
    for (let k = 0; k < n; k++) {
      const tx = f.nz[k] * -1 * one; // 前進方向 = (-nz, nx)
      const tz = f.nx[k] * one;
      for (const side of [0, 1]) {
        const s = side ? -1 : 1;
        const o = half + WALL_GAP;
        const q = beside.at(p[k * 2] + f.nx[k] * o * s, p[k * 2 + 1] + f.nz[k] * o * s, deck[k], r, tx, tz);
        if (!q?.oncoming) {
          const gap = q ? null : beside.step(p[k * 2], p[k * 2 + 1], f.nx[k] * s, f.nz[k] * s, o, deck[k], r, half);
          if (gap === null) continue;
          inner[side][k] = half + clamp(gap / 2 - 0.06, -0.9, INNER);
          tight[side][k] = 2;
          continue;
        }
        const [ax, az, bx, bz, , , nb] = q.s;
        const len = Math.hypot(bx - ax, bz - az) || 1;
        const apart = Math.abs((p[k * 2] - ax) * (bz - az) - (p[k * 2 + 1] - az) * (bx - ax)) / len;
        const room = (apart - half - nb) / 2 - 0.06; // 負的：兩條路疊在一起，牆放在正中間
        inner[side][k] = half + clamp(room, -0.65, INNER);
        tight[side][k] = 1;
        if (half + room < FORK_ROOM) fork[side][k] = 1;
      }
    }
    for (let k = 0; k < n - 1; k++) {
      const x = (p[k * 2] + p[k * 2 + 2]) / 2;
      const z = (p[k * 2 + 1] + p[k * 2 + 3]) / 2;
      const nx = (f.nx[k] + f.nx[k + 1]) / 2;
      const nz = (f.nz[k] + f.nz[k + 1]) / 2;
      for (const side of [0, 1]) {
        const o = (half + WALL_GAP) * (side ? -1 : 1);
        const q = beside.at(x + nx * o, z + nz * o, (deck[k] + deck[k + 1]) / 2, r, -nz * one, nx * one);
        if ((q && !q.oncoming) || fork[side][k] || fork[side][k + 1]) none[side][k] = 1;
      }
    }
  }
  const at = (k, o) => [p[k * 2] + f.nx[k] * o * f.miter[k], p[k * 2 + 1] + f.nz[k] * o * f.miter[k]];
  return { r, p, f, n, h, half, inner, tight, none, at, skin, beside };
}

/** 旁邊那條路比較高或比較低：牆的背面（那條路快要併進來、已經沒有牆的地方看得到），頂到 ta、tb */
function backing({ f, h, inner, at }, { concrete }, k, side, ta, tb) {
  const s = side ? -1 : 1;
  const a = at(k, (inner[side][k] + 0.05) * s);
  const b = at(k + 1, (inner[side][k + 1] + 0.05) * s);
  const [ya, yb] = [h[k] - LEDGE - 0.4, h[k + 1] - LEDGE - 0.4];
  if (ta > ya && tb > yb) wall(concrete, a, ya, b, yb, ta, tb, f.s[k], f.s[k + 1], CONCRETE_DARK, (f.nx[k] + f.nx[k + 1]) * s, (f.nz[k] + f.nz[k + 1]) * s);
}

/** 這一段的方向（給碰撞方塊用） */
const angleOf = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);

/** 一道牆的碰撞：從 a 到 b（牆的中線），t 半厚；負的是天花板（車子不會撞到，見 RegionWorld._addBoxes） */
function wallBox(ctx, a, b, t, y0, y1) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len > 0.05 && y1 > y0) ctx.colliders.push((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, len / 2 + 0.05, t, angleOf(a, b), y0, y1);
}

/** 一面直的水泥牆：a、b 是兩頭 [x, z]，底 ya、yb，頂 ta、tb；貼圖橫的照 sa～sb、直的照高度（公尺） */
function wall(geo, a, ya, b, yb, ta, tb, sa, sb, color, fx, fz) {
  const at = geo.count * 2;
  geo.quad(a[0], ya, a[1], b[0], yb, b[1], b[0], tb, b[1], a[0], ta, a[1], 0, 0, 1, 1, color, fx, 0, fz);
  const u0 = sa / PANEL;
  const u1 = sb / PANEL;
  // 直的從牆頂往下算：水痕才會從頂上流下來
  const top = Math.max(ta, tb);
  geo.uv.splice(at, 8, u0, (ya - top) / PANEL, u1, (yb - top) / PANEL, u1, (tb - top) / PANEL, u0, (ta - top) / PANEL);
}

/** 平的水泥（牆頂、頂蓋） */
function slab(geo, a, ya, b, yb, c, yc, d, yd, sa, sb) {
  const at = geo.count * 2;
  geo.quad(a[0], ya, a[1], b[0], yb, b[1], c[0], yc, c[1], d[0], yd, d[1], 0, 0, 1, 1, CONCRETE, 0, 1, 0);
  const w = Math.hypot(d[0] - a[0], d[1] - a[1]) / PANEL;
  geo.uv.splice(at, 8, sa / PANEL, -0.5, sb / PANEL, -0.5, sb / PANEL, -0.5 - w, sa / PANEL, -0.5 - w);
}

/** 標線：和地面的大馬路一樣的規則 */
function drawMarks(shape, ctx, geo, vOf) {
  const { r, p, f, half, h } = shape;
  if (ctx.rankOf(r) < 4 || r.width < 5) return;
  const lift = 0.02;
  const height = (q) => (Array.isArray(q) ? h[q[0]] + (h[Math.min(q[0] + 1, h.length - 1)] - h[q[0]]) * q[1] : h[q]) + lift;
  const before = geo.uv.length;
  const lanes = ctx.lanesOf(r);
  if (r.oneway === 0) {
    strip(geo, p, f, 0.11, 0.06, height, YELLOW, 6);
    strip(geo, p, f, -0.11, 0.06, height, YELLOW, 6);
    for (let l = 1; l < lanes; l++) {
      dashed(geo, p, f, (half / lanes) * l, 0.07, height, WHITE, 4, 10);
      dashed(geo, p, f, (-half / lanes) * l, 0.07, height, WHITE, 4, 10);
    }
  } else for (let l = 1; l < lanes; l++) dashed(geo, p, f, half - (r.width / lanes) * l, 0.07, height, WHITE, 4, 10);
  for (const side of [1, -1]) strip(geo, p, f, side * (half - 0.2), 0.07, height, WHITE, 6);
  if (vOf) for (let k = before; k < geo.uv.length; k += 2) geo.uv[k + 1] = vOf; // 貼圖上全白的地方
}

/** 路面：一路鋪到牆腳（接著別條隧道、沒有牆的那一邊多鋪一點，中間才不會有縫） */
function pave({ f, n, h, half, inner, none, at }, geo) {
  const reach = (side, k) => (none[side][k] || (k > 0 && none[side][k - 1]) ? half + WALL_GAP + 0.1 : inner[side][k]);
  let prev = -1;
  for (let k = 0; k < n; k++) {
    const l = reach(0, k);
    const r = reach(1, k);
    const a = at(k, l);
    const b = at(k, -r);
    const v = f.s[k] / 6;
    const id = geo.vertex(a[0], h[k], a[1], 0, 1, 0, 0, v, PLAIN);
    geo.vertex(b[0], h[k], b[1], 0, 1, 0, (l + r) / 6, v, PLAIN);
    if (prev >= 0) geo.idx.push(prev, prev + 1, id, prev + 1, id + 1, id);
    prev = id;
  }
  // 沒有牆的那一邊，隔壁可能低一點點：邊邊往下補一小段，才不會看到縫
  for (const side of [0, 1]) {
    const s = side ? -1 : 1;
    for (let k = 0; k < n - 1; k++) {
      if (!none[side][k] && !none[side][k - 1] && !none[side][k + 1]) continue;
      const a = at(k, reach(side, k) * s);
      const b = at(k + 1, reach(side, k + 1) * s);
      geo.quad(a[0], h[k] - LEDGE - 0.1, a[1], b[0], h[k + 1] - LEDGE - 0.1, b[1], b[0], h[k + 1], b[1], a[0], h[k], a[1], f.s[k] / 6, 0, f.s[k + 1] / 6, 0.1, PLAIN, (f.nx[k] + f.nx[k + 1]) * s, 0, (f.nz[k] + f.nz[k + 1]) * s);
    }
  }
}

function addFloors(shape, ctx, reach, clearOf) {
  const { r, h, n, inner, tight, at } = shape;
  for (let k = 0; k < n - 1; k++) {
    const flat = (k === 0 && !r.link0 ? 1 : 0) | (k === n - 2 && !r.link1 ? 2 : 0);
    // 旁邊那一條高度不一樣：只到中間那道牆
    const [left, right] = [0, 1].map((side) => (tight[side][k] === 2 || tight[side][k + 1] === 2 ? Math.min(inner[side][k], inner[side][k + 1]) + 0.05 : reach));
    const c = (left - right) / 2;
    const a = at(k, c);
    const b = at(k + 1, c);
    ctx.floors.push(a[0], a[1], b[0], b[1], h[k], h[k + 1], (left + right) / 2, clearOf(k), flat);
  }
}

// ---------------------------------------------------------------------------
// 露天的引道
function buildCut(shape, ctx) {
  const { r, p, f, n, h, half, inner, tight, none, at } = shape;
  const { concrete, sample } = ctx;
  pave(shape, ctx.open.roads);
  drawMarks(shape, ctx, ctx.open.marks, 0);
  addFloors(shape, ctx, half + WALL_GAP, () => 0);
  // 接到地面的那一頭：往外多鋪一點（兩條路的方向差一點點，中間會有三角形的縫），前面往下補一小段
  for (const [k, linked, s] of [[0, r.link0, 1], [n - 1, r.link1, -1]]) {
    if (linked) continue;
    const a = at(k, half);
    const b = at(k, -half);
    const dx = f.nz[k] * s * APRON; // 往外 = 往回走
    const dz = -f.nx[k] * s * APRON;
    const y = h[k];
    const ya = sample(a[0] + dx, a[1] + dz) + shape.skin;
    const yb = sample(b[0] + dx, b[1] + dz) + shape.skin;
    if (Math.max(Math.abs(ya - y), Math.abs(yb - y)) < 0.5) ctx.open.roads.quad(a[0], y, a[1], b[0], y, b[1], b[0] + dx, yb - 0.02, b[1] + dz, a[0] + dx, ya - 0.02, a[1] + dz, 0, 0, r.width / 6, APRON / 6, PLAIN, 0, 1, 0);
    wall(concrete, at(k, half + WALL_GAP), y - 0.6, at(k, -half - WALL_GAP), y - 0.6, y - 0.01, y - 0.01, 0, r.width, CONCRETE_DARK, dx, dz);
  }
  for (const side of [0, 1]) {
    const s = side ? -1 : 1;
    // 每個點：內側、外側、牆頂、外面的地面、要不要擋
    const row = [];
    for (let k = 0; k < n; k++) {
      const w = inner[side][k];
      const W = tight[side][k] === 1 ? w + 0.06 : half + WALL_GAP;
      const a = at(k, w * s);
      const b = at(k, W * s);
      const g = sample(b[0], b[1]);
      const depth = g - h[k];
      const top = tight[side][k] === 1 ? h[k] + MEDIAN : Math.max(g, h[k]) + CURB + (PARAPET - CURB) * clamp((depth - 0.2) / 0.4, 0, 1);
      const t = tight[side][k] === 2 ? 0.06 : (W - w) / 2;
      row.push({ a, b, g, top, block: tight[side][k] || depth > 0.3, t, mid: at(k, (w + t) * s) });
    }
    for (let k = 0; k < n - 1; k++) {
      if (none[side][k]) continue;
      const u = row[k];
      const v = row[k + 1];
      const nx = (f.nx[k] + f.nx[k + 1]) * s;
      const nz = (f.nz[k] + f.nz[k + 1]) * s;
      wall(concrete, u.a, h[k] - 0.1, v.a, h[k + 1] - 0.1, u.top, v.top, f.s[k], f.s[k + 1], CONCRETE_DARK, -nx, -nz);
      slab(concrete, u.a, u.top, v.a, v.top, v.b, v.top, u.b, u.top, f.s[k], f.s[k + 1]);
      const step = tight[side][k] === 2 || tight[side][k + 1] === 2; // 外面的那一面只到地面下一點點（再下去是旁邊那條隧道）
      if (step) backing(shape, ctx, k, side, u.g - 0.3, v.g - 0.3);
      if (tight[side][k] !== 1) wall(concrete, u.b, step ? u.g - 0.3 : Math.min(u.g, h[k]) - 0.5, v.b, step ? v.g - 0.3 : Math.min(v.g, h[k + 1]) - 0.5, u.top, v.top, f.s[k], f.s[k + 1], CONCRETE, nx, nz);
      if (u.block || v.block) wallBox(ctx, u.mid, v.mid, Math.max(u.t, 0.06), Math.min(h[k], h[k + 1]) - 0.6, Math.max(u.top, v.top));
    }
    // 牆的兩頭（接到地面的那一頭看得到）
    for (const [k, linked, seg, o] of [[0, r.link0, 0, 1], [n - 1, r.link1, n - 2, -1]]) {
      if (linked || none[side][seg]) continue;
      const u = row[k];
      wall(concrete, u.a, h[k] - 0.6, u.b, h[k] - 0.6, u.top, u.top, 0, 0.6, CONCRETE_DARK, f.nz[k] * o, -f.nx[k] * o);
    }
  }
}

// ---------------------------------------------------------------------------
// 有蓋子的隧道
/** 斷面的一半，從牆腳到頂的正中間：[離中線的比例（1 牆、0 正中間）, 高度, 貼圖的 v] */
function profile(clear, inner, arch) {
  if (!arch) return [[1, 0, 0], [1, clear, WALL_V], [0, clear, CEIL_V]];
  const rise = Math.min(1.7, inner * 0.4, clear - 2.6);
  const out = [[1, 0, 0]];
  const N = 5;
  for (let q = 0; q <= N; q++) {
    const a = (q / N) * (Math.PI / 2);
    out.push([Math.cos(a), clear - rise + Math.sin(a) * rise, WALL_V + (CEIL_V - WALL_V) * (q / N)]);
  }
  return out;
}

function buildTube(shape, ctx) {
  const { r, p, f, n, h, half, inner, tight, none, at } = shape;
  const { shell, floor, sample } = ctx;
  const { clear } = r;
  const W = half + WALL_GAP;
  pave(shape, floor);
  drawMarks(shape, ctx, shell, WHITE_V);

  // 補過點以後的每一段，原本是第幾段（頂有沒有露在外面）
  const exposed = new Uint8Array(n);
  for (let k = 0, q = 0; k < n - 1; k++) {
    const mx = (p[k * 2] + p[k * 2 + 2]) / 2;
    const mz = (p[k * 2 + 1] + p[k * 2 + 3]) / 2;
    while (q < r.exposed.length - 1 && !onSegment(r.p, q, mx, mz)) q++;
    exposed[k] = r.exposed[q];
  }
  addFloors(shape, ctx, half + INNER + 0.1, (k) => (exposed[k] ? -clear : clear));

  // 牆、天花板：左右各一半
  for (const side of [0, 1]) {
    const s = side ? -1 : 1;
    const rings = [];
    for (let k = 0; k < n; k++) {
      const w = inner[side][k];
      rings.push(
        profile(clear, w, r.arch).map(([o, y, v]) => {
          const [x, z] = at(k, o * w * s);
          return [x, h[k] + y, z, v];
        }),
      );
    }
    for (let k = 0; k < n - 1; k++) {
      const A = rings[k];
      const B = rings[k + 1];
      const nx = (f.nx[k] + f.nx[k + 1]) * s;
      const nz = (f.nz[k] + f.nz[k + 1]) * s;
      const u0 = f.s[k] / LAMP_PERIOD;
      const u1 = f.s[k + 1] / LAMP_PERIOD;
      for (let q = none[side][k] ? 1 : 0; q + 1 < A.length; q++) {
        const up = q === 0 ? 0 : 1; // 牆朝裡面，天花板朝下
        const a = A[q];
        const b = B[q];
        const c = B[q + 1];
        const d = A[q + 1];
        shell.quad(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2], u0, a[3] + 0.005, u1, d[3] - 0.005, PLAIN, -nx, -up * 2, -nz);
      }
      if (none[side][k]) continue;
      if (tight[side][k] === 2 || tight[side][k + 1] === 2) backing(shape, ctx, k, side, h[k] + clear, h[k + 1] + clear);
      // 碰撞：牆（不要高過地面，免得走在上面的人撞到看不見的牆）
      const o = [(inner[side][k] + (tight[side][k] ? 0.06 : WALL / 2)) * s, (inner[side][k + 1] + (tight[side][k + 1] ? 0.06 : WALL / 2)) * s];
      const a = at(k, o[0]);
      const b = at(k + 1, o[1]);
      const low = Math.min(h[k], h[k + 1]);
      const ground = Math.min(sample(a[0], a[1]), sample(b[0], b[1]));
      const top = exposed[k] ? Math.max(h[k], h[k + 1]) + clear + ROOF - 0.05 : Math.max(Math.max(h[k], h[k + 1]) + 1.8, Math.min(low + clear, ground - 0.3));
      wallBox(ctx, a, b, tight[side][k] ? 0.06 : WALL / 2, low - 0.6, top);
    }
  }
  // 天花板的碰撞（鏡頭不會穿到地面上）
  for (let k = 0; k < n - 1; k++) {
    const pieces = Math.max(1, Math.ceil(Math.abs(h[k + 1] - h[k]) / 0.35));
    for (let q = 0; q < pieces; q++) {
      const [t0, t1] = [q / pieces, (q + 1) / pieces];
      const a = [p[k * 2] + (p[k * 2 + 2] - p[k * 2]) * t0, p[k * 2 + 1] + (p[k * 2 + 3] - p[k * 2 + 1]) * t0];
      const b = [p[k * 2] + (p[k * 2 + 2] - p[k * 2]) * t1, p[k * 2 + 1] + (p[k * 2 + 3] - p[k * 2 + 1]) * t1];
      const y = Math.max(h[k] + (h[k + 1] - h[k]) * t0, h[k] + (h[k + 1] - h[k]) * t1) + clear;
      const top = exposed[k] ? y + ROOF - 0.08 : Math.min(y + 0.4, Math.min(sample(a[0], a[1]), sample(b[0], b[1])) - 0.05);
      if (top > y + 0.05) wallBox(ctx, a, b, -Math.max(inner[0][k], inner[1][k]), y, top);
    }
  }
  // 燈：每 12 公尺一盞（玩家附近的幾盞會放真的光源，見 RegionTunnels）
  for (let s = LAMP_PERIOD / 2, k = 0; s < f.s[n - 1]; s += LAMP_PERIOD) {
    while (k < n - 2 && f.s[k + 1] < s) k++;
    const t = (s - f.s[k]) / (f.s[k + 1] - f.s[k] || 1);
    ctx.lamps.push(p[k * 2] + (p[k * 2 + 2] - p[k * 2]) * t, h[k] + (h[k + 1] - h[k]) * t + clear - 0.5, p[k * 2 + 1] + (p[k * 2 + 3] - p[k * 2 + 1]) * t);
  }
  if (exposed.includes(1)) roofShell(shape, ctx, exposed);
  if (r.mouths & 1) portal(shape, ctx, 0, W);
  if (r.mouths & 2) portal(shape, ctx, n - 1, W);
}

function onSegment(p, q, x, z) {
  const dx = p[q * 2 + 2] - p[q * 2];
  const dz = p[q * 2 + 3] - p[q * 2 + 1];
  const t = ((x - p[q * 2]) * dx + (z - p[q * 2 + 1]) * dz) / (dx * dx + dz * dz || 1);
  return t <= 1 && Math.hypot(x - p[q * 2] - dx * t, z - p[q * 2 + 1] - dz * t) < 0.3;
}

const ACROSS = [-1, -0.5, 0, 0.5, 1];

/** 頂露在外面的幾段（斜坡、淺淺的地方）：看得到的水泥頂蓋和側面；人可以站上去 */
function roofShell(shape, ctx, exposed) {
  const { f, n, h, half, at, r, p } = shape;
  const { concrete, sample } = ctx;
  const W = half + WALL_GAP;
  const R = (k) => h[k] + r.clear + ROOF;
  for (let k = 0; k < n - 1; k++) {
    if (!exposed[k]) continue;
    const la = at(k, W);
    const lb = at(k + 1, W);
    const ra = at(k, -W);
    const rb = at(k + 1, -W);
    slab(concrete, la, R(k), lb, R(k + 1), rb, R(k + 1), ra, R(k), f.s[k], f.s[k + 1]);
    ctx.decks.push(p[k * 2], p[k * 2 + 1], p[k * 2 + 2], p[k * 2 + 3], R(k), R(k + 1), W);
    for (const [a, b, s] of [[la, lb, 1], [ra, rb, -1]]) {
      const ga = sample(a[0], a[1]);
      const gb = sample(b[0], b[1]);
      const nx = (f.nx[k] + f.nx[k + 1]) * s;
      const nz = (f.nz[k] + f.nz[k + 1]) * s;
      // 外面比頂低：側面；比頂高：擋土牆
      wall(concrete, a, Math.min(ga, R(k)) - 0.6, b, Math.min(gb, R(k + 1)) - 0.6, R(k), R(k + 1), f.s[k], f.s[k + 1], CONCRETE_DARK, nx, nz);
      if (ga > R(k) + 0.05 || gb > R(k + 1) + 0.05) {
        const ta = Math.max(ga + 0.25, R(k));
        const tb = Math.max(gb + 0.25, R(k + 1));
        wall(concrete, a, R(k), b, R(k + 1), ta, tb, f.s[k], f.s[k + 1], CONCRETE, -nx, -nz);
        wall(concrete, a, ga - 0.5, b, gb - 0.5, ta, tb, f.s[k], f.s[k + 1], CONCRETE, nx, nz);
      }
    }
  }
  // 和埋在地下的一段交界：頂蓋上面的土要擋住
  for (let k = 1; k < n - 1; k++) {
    if (exposed[k - 1] === exposed[k]) continue;
    const s = exposed[k] ? 1 : -1; // 朝露在外面的那一邊
    const dx = -f.nz[k] * s;
    const dz = f.nx[k] * s;
    for (let q = 0; q + 1 < ACROSS.length; q++) {
      const a = at(k, ACROSS[q] * W);
      const b = at(k, ACROSS[q + 1] * W);
      const ta = Math.max(sample(a[0], a[1]) + 0.25, R(k));
      const tb = Math.max(sample(b[0], b[1]) + 0.25, R(k));
      wall(concrete, a, R(k) - 0.3, b, R(k) - 0.3, ta, tb, ACROSS[q] * W, ACROSS[q + 1] * W, CONCRETE, dx, dz);
      wall(concrete, a, Math.min(ta, sample(a[0], a[1])) - 0.4, b, Math.min(tb, sample(b[0], b[1])) - 0.4, ta, tb, ACROSS[q] * W, ACROSS[q + 1] * W, CONCRETE, -dx, -dz);
    }
  }
}

/** 洞口：開口上面和兩邊的一面牆 */
function portal(shape, ctx, k, W) {
  const { r, f, h, inner, tight, none, at, beside } = shape;
  const { concrete, sample } = ctx;
  const out = k === 0 ? 1 : -1; // 朝外 = 往回走
  const seg = k === 0 ? 0 : k - 1;
  const dx = f.nz[k] * out;
  const dz = -f.nx[k] * out;
  const DEEP = 0.5;
  const roof = h[k] + r.clear + ROOF;
  /** 往左 o 公尺的地方，牆頂多高 */
  const topAt = (o) => {
    const [x, z] = at(k, o);
    return Math.max(sample(x, z), sample(x - dx * DEEP, z - dz * DEEP), roof) + PARAPET;
  };
  // 兩邊的牆：不要伸到隔壁的洞口。市區的地下道，洞口旁邊就是馬路（地面和洞頂差不多高）：不用多做，會擋到旁邊的車道
  const wing = [W, W].map((w, side) => {
    const s = side ? -1 : 1;
    if (tight[side][k] || none[side][seg]) return inner[side][k] + 0.06; // 旁邊就是另一條隧道
    const [sx, sz] = at(k, (w + 0.8) * s);
    if (sample(sx + dx * 1.5, sz + dz * 1.5) > h[k] + r.clear - 1) return w;
    let far = w;
    for (let o = w; o <= w + WING + 0.01; o += 0.2) {
      const [x, z] = at(k, (o + 0.1) * s);
      if (beside.at(x, z, h[k], r, 0, 0, INNER) || beside.at(x + dx, z + dz, h[k], r, 0, 0, INNER)) break;
      far = o;
    }
    return far;
  });
  const face = (o0, y0, o1, y1, t0, t1, color = PORTAL) => {
    const a = at(k, o0);
    const b = at(k, o1);
    wall(concrete, a, y0, b, y1, t0, t1, o0, o1, color, dx, dz);
  };
  const foot = h[k] - 0.4;
  for (const side of [0, 1]) {
    const s = side ? -1 : 1;
    const w = inner[side][k];
    const edge = wing[side];
    // 開口的邊：沿著隧道的斷面
    const ring = profile(r.clear, w, r.arch);
    for (let q = 1; q + 1 < ring.length; q++) {
      const o0 = ring[q][0] * w * s;
      const o1 = ring[q + 1][0] * w * s;
      face(o0, h[k] + ring[q][1], o1, h[k] + ring[q + 1][1], topAt(o0), topAt(o1));
    }
    if (edge > w + 0.02) {
      face(w * s, foot, edge * s, foot, topAt(w * s), topAt(edge * s));
      if (edge > W + 0.25) {
        const c = at(k, ((W + edge) / 2) * s);
        ctx.colliders.push(c[0] - dx * 0.25, c[1] - dz * 0.25, 0.25, (edge - W) / 2, Math.atan2(dz, dx), foot, topAt(edge * s));
      }
    }
  }
  // 牆頂、背面、頂上的碰撞
  const span = [wing[0], inner[0][k] * 0.5, 0, -inner[1][k] * 0.5, -wing[1]];
  for (let q = 0; q + 1 < span.length; q++) {
    const a = at(k, span[q]);
    const b = at(k, span[q + 1]);
    const ta = topAt(span[q]);
    const tb = topAt(span[q + 1]);
    const [ax, az, bx, bz] = [a[0] - dx * DEEP, a[1] - dz * DEEP, b[0] - dx * DEEP, b[1] - dz * DEEP];
    slab(concrete, a, ta, b, tb, [bx, bz], tb, [ax, az], ta, span[q], span[q + 1]);
    wall(concrete, [ax, az], Math.min(sample(ax, az), ta) - 0.4, [bx, bz], Math.min(sample(bx, bz), tb) - 0.4, ta, tb, span[q], span[q + 1], CONCRETE, -dx, -dz);
    wallBox(ctx, [(a[0] + ax) / 2, (a[1] + az) / 2], [(b[0] + bx) / 2, (b[1] + bz) / 2], DEEP / 2, h[k] + Math.max(r.clear + 0.02, TALL), Math.max(ta, tb));
  }
}
