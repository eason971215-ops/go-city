import { BoxGeometry, Color, CylinderGeometry, Euler, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { GeometryBuilder } from '../../utils/GeometryBuilder.js';
import { staticMesh } from '../../utils/meshes.js';
import { createRandom } from '../../utils/random.js';
import { insideRing } from './FootprintIndex.js';
import { CURB } from './OsmRoads.js';
import { stopOnWalk } from '../../jobs/BusStops.js'; // [路面] 站牌和公車路線的站用同一個判斷

export const ARCADE_HEIGHT = 3.8; // 騎樓高度
export const ARCADE_DEPTH = 3.4; // 騎樓深度（店面往內退多少）
export const SHOP_TOP = 3.6; // 沒有騎樓時，店面的高度
const FLOOR_TOP = CURB + 0.03; // 騎樓地板比人行道高一點點
const SHOP_WIDTH = 4.2; // 一間店面的寬度
const COLUMN = 0.6; // 騎樓柱子的粗細
const REGION = 480;

const ARCADE = {
  column: [0.84, 0.81, 0.75],
  ceiling: [0.86, 0.84, 0.8],
  beam: [0.74, 0.72, 0.68],
  end: [0.8, 0.78, 0.73],
  floor: [0.93, 0.86, 0.78],
};
const ANY = { u0: 0, v0: 0, u1: 1, v1: 1 };
const SHACK_WALLS = ['#e8e6df', '#d9dcd8', '#cfd8de', '#e6dccb', '#c9ccc6', '#dfe3e6'];
const SHACK_ROOFS = ['#2f6db3', '#2f6db3', '#3d7fc4', '#d3d8d8', '#c4c9c9', '#9a4a32', '#3f7a55'];
const TANK_COLORS = ['#c9cdd1', '#c9cdd1', '#c9cdd1', '#d6d9dc', '#ecebe4', '#ecebe4', '#3e7cc4'];

/** 一面直立的長方形，朝向 (nx, nz)；貼圖從觀看者的左邊到右邊（字不會左右顛倒） */
function face(builder, cx, cy, cz, nx, nz, w, h, r, color) {
  const ux = nz * w;
  const uz = -nx * w;
  builder.addQuad(cx - ux / 2, cy - h / 2, cz - uz / 2, ux, 0, uz, 0, h, 0, r.u0, r.v0, r.u1, r.v1, color);
}

/** 水平的平行四邊形：up = true 正面朝上、false 朝下（自動決定方向） */
function flat(builder, ox, y, oz, ux, uz, vx, vz, up, r, color) {
  const ny = uz * vx - ux * vz; // U × V 的 y 分量
  if (ny > 0 !== up) [ux, uz, vx, vz] = [vx, vz, ux, uz];
  builder.addQuad(ox, y, oz, ux, 0, uz, vx, 0, vz, r.u0, r.v0, r.u1, r.v1, color);
}

/** 水平的四邊形（不一定是平行四邊形）：points 依序繞一圈；貼圖照世界座標，每 scale 公尺重複一次 */
function slab(builder, points, y, up, scale, color) {
  const [a, b, c, d] = points;
  for (const [p, q, r] of [[a, b, c], [a, c, d]]) {
    const ny = (q[1] - p[1]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[1] - p[1]);
    const [m, n] = ny > 0 === up ? [q, r] : [r, q];
    builder.addTriangle(p[0], y, p[1], m[0], y, m[1], n[0], y, n[1], scale, color);
  }
}

/**
 * 騎樓往內退 depth 公尺的那面牆，沿著第 i 面外牆從哪裡到哪裡（s0～s1，離起點幾公尺）。
 * 轉角不一定是 90 度：尖的轉角如果不縮短，牆會從隔壁那面穿出去、凸到人行道上（看不見的地方就變成空氣牆）。
 *   隔壁也是騎樓：到兩面內牆的交點；隔壁是普通的牆：縮到不會超出外框的地方。
 * 看得到的店面（Streetscape）和碰撞（OsmBuildings）都用這個算，兩邊才會一致
 */
export function arcadeSpan(ring, kinds, i, depth) {
  const n = ring.length / 2;
  const j = (i + 1) % n;
  const ax = ring[i * 2];
  const az = ring[i * 2 + 1];
  const dx = ring[j * 2] - ax;
  const dz = ring[j * 2 + 1] - az;
  const length = Math.hypot(dx, dz);
  const tx = dx / length;
  const tz = dz / length;
  const limit = length * 0.45;
  const end = (atStart) => {
    const k = atStart ? (i - 1 + n) % n : j;
    if (kinds[k] === 2) {
      const m = (k + 1) % n;
      const ex = ring[m * 2] - ring[k * 2];
      const ez = ring[m * 2 + 1] - ring[k * 2 + 1];
      const el = Math.hypot(ex, ez);
      // 轉角（建築裡面那一側）的角度
      const cos = -(ex * tx + ez * tz) / el;
      const sin = ((ex * tz - ez * tx) / el) * (atStart ? -1 : 1);
      if (Math.abs(sin) < 0.02) return cos > 0 ? limit : 0;
      const s = (ARCADE_DEPTH + (sin > 0 ? depth : ARCADE_DEPTH) * cos) / sin;
      return Math.min(limit, Math.max(-ARCADE_DEPTH, s));
    }
    for (let s = 0; s < limit; s += 0.05) {
      const at = atStart ? s + 0.02 : length - s - 0.02;
      if (insideRing(ring, ax + tx * at + tz * depth, az + tz * at - tx * depth)) return s;
    }
    return 0;
  };
  return { s0: end(true), s1: length - end(false) };
}

/** 圖集裡某一塊的角落（拿來當招牌側面的素色） */
function corner(r) {
  const du = (r.u1 - r.u0) * 0.02;
  const dv = (r.v1 - r.v0) * 0.004;
  return { u0: r.u0 + du, v0: r.v0 + dv, u1: r.u0 + du * 2, v1: r.v0 + dv * 2 };
}

/**
 * 台灣街景：
 *   面向人行道的公寓與店家：1 樓是店面（夠深的做成騎樓：柱子、天花板、往內退的店面），
 *   2 樓外牆掛橫式招牌，再往上是一塊塊突出的直立招牌（晚上會亮）；
 *   公寓頂樓：水塔和鐵皮加蓋。
 */
export class Streetscape {
  constructor({ textures, surface, collision, seed }) {
    this.textures = textures;
    this.surface = surface;
    this.collision = collision;
    this.rand = createRandom(seed);
    this.regions = new Map();
    this.tanks = [];
    this.shacks = [];
    this.stats = { arcades: 0, shops: 0, signs: 0, tanks: 0, shacks: 0 };
  }

  _region(x, z) {
    const key = `${Math.floor(x / REGION)},${Math.floor(z / REGION)}`;
    let r = this.regions.get(key);
    if (!r) {
      r = { signs: new GeometryBuilder(), shops: new GeometryBuilder(), arcade: new GeometryBuilder({ colors: true }), floors: new GeometryBuilder({ colors: true }) };
      this.regions.set(key, r);
    }
    return r;
  }

  /**
   * 判斷建築每一面牆：0 = 普通、1 = 店面（貼在牆上）、2 = 騎樓。
   * 只有公寓、店家（和不高的辦公室）面向人行道的牆才有店面；沒有就回傳 null。
   */
  classify(b, ring) {
    if (b.minH > 0 || b.h < 6 || b.h > 70) return null;
    const small = (b.style === 'office' || b.style === 'public') && b.h < 40;
    if (!(b.style === 'home' || b.style === 'shop' || small)) return null;
    const n = ring.length / 2;
    let kinds = null;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = ring[i * 2];
      const az = ring[i * 2 + 1];
      const dx = ring[j * 2] - ax;
      const dz = ring[j * 2 + 1] - az;
      const length = Math.hypot(dx, dz);
      if (length < 4) continue;
      const nx = -dz / length; // 外側法線（外框是逆時針）
      const nz = dx / length;
      let hits = 0;
      for (const f of [0.25, 0.5, 0.75]) {
        const px = ax + dx * f;
        const pz = az + dz * f;
        if (this.surface.topOffset(px + nx * 1.0, pz + nz * 1.0) > 0.05 || this.surface.topOffset(px + nx * 2.2, pz + nz * 2.2) > 0.05) hits++;
      }
      if (hits < 2) continue;
      let kind = 1;
      if (length >= 6 && b.h >= 8 && b.style !== 'office' && this.rand.chance(0.8)) {
        const depth = ARCADE_DEPTH + 1.2;
        kind = 2;
        for (const f of [0.15, 0.5, 0.85]) {
          if (!insideRing(ring, ax + dx * f - nx * depth, az + dz * f - nz * depth)) {
            kind = 1;
            break;
          }
        }
      }
      (kinds ??= new Uint8Array(n))[i] = kind;
    }
    return kinds;
  }

  /**
   * 店面、騎樓與招牌（kinds 來自 classify；ground 地面高度、top 屋頂高度）。
   * 回傳直立招牌的位置 [{ i 第幾面牆, s 離牆起點幾公尺, y0, y1 }]（[建築細節] 立體的鐵窗、冷氣要避開）
   */
  decorate(ring, kinds, ground, top) {
    const placedSigns = [];
    const n = ring.length / 2;
    const { signs, shops } = this.textures.street;
    const rand = this.rand;
    for (let i = 0; i < n; i++) {
      const kind = kinds[i];
      if (!kind) continue;
      const j = (i + 1) % n;
      const ax = ring[i * 2];
      const az = ring[i * 2 + 1];
      const bx = ring[j * 2];
      const bz = ring[j * 2 + 1];
      const length = Math.hypot(bx - ax, bz - az);
      const tx = (bx - ax) / length;
      const tz = (bz - az) / length;
      const nx = -tz; // 外側法線（外框是逆時針）
      const nz = tx;
      const r = this._region((ax + bx) / 2, (az + bz) / 2);
      const arcade = kind === 2;
      const shopTop = ground + (arcade ? ARCADE_HEIGHT : SHOP_TOP);
      const bottom = ground - 0.1;

      if (arcade) {
        const D = ARCADE_DEPTH;
        const prev = kinds[(i - 1 + n) % n] === 2;
        const next = kinds[j] === 2;
        const { s0, s1 } = arcadeSpan(ring, kinds, i, D);
        // 抽店面的次數照轉角都是 90 度時的間數：亂數的順序不變，整個城市的店面、騎樓、大門才會和以前一樣
        const picks = Array.from({ length: Math.max(1, Math.round((length - (prev ? D : 0) - (next ? D : 0)) / SHOP_WIDTH)) }, () => rand.pick(shops.variants));
        // 往內退的店面
        if (s1 - s0 > 0.2) {
          const count = Math.max(1, Math.round((s1 - s0) / SHOP_WIDTH));
          const w = (s1 - s0) / count;
          for (let k = 0; k < count; k++) {
            const s = s0 + (k + 0.5) * w;
            face(r.shops, ax + tx * s - nx * D, (bottom + shopTop) / 2, az + tz * s - nz * D, nx, nz, w, shopTop - bottom, picks[k % picks.length]);
          }
          this.stats.shops += count;
        }
        // 天花板（朝下）與地板（朝上，磁磚）；尖的轉角（店面要縮得比 90 度時多）裡面那一邊跟著縮，才不會凸出外牆
        const in0 = s0 > (prev ? D + 0.05 : 0.05) ? s0 : 0;
        const in1 = length - s1 > (next ? D + 0.05 : 0.05) ? s1 : length;
        const inner0 = [ax + tx * in0 - nx * D, az + tz * in0 - nz * D];
        const inner1 = [ax + tx * in1 - nx * D, az + tz * in1 - nz * D];
        const plate = [[ax, az], [bx, bz], inner1, inner0];
        if (in0 === 0 && in1 === length) {
          flat(r.arcade, ax, shopTop, az, bx - ax, bz - az, -nx * D, -nz * D, false, ANY, ARCADE.ceiling);
          flat(r.floors, ax, ground + FLOOR_TOP, az, bx - ax, bz - az, -nx * D, -nz * D, true, { u0: 0, v0: 0, u1: length / 2.4, v1: D / 2.4 }, ARCADE.floor);
        } else {
          slab(r.arcade, plate, shopTop, false, 2.4, ARCADE.ceiling);
          slab(r.floors, plate, ground + FLOOR_TOP, true, 2.4, ARCADE.floor);
        }
        this.surface.add(plate, FLOOR_TOP);
        // 外緣的樑（外面、裡面、底面）
        const mx = (ax + bx) / 2;
        const mz = (az + bz) / 2;
        face(r.arcade, mx, shopTop - 0.25, mz, nx, nz, length, 0.5, ANY, ARCADE.beam);
        face(r.arcade, mx - nx * 0.3, shopTop - 0.25, mz - nz * 0.3, -nx, -nz, length, 0.5, ANY, ARCADE.beam);
        flat(r.arcade, ax, shopTop - 0.5, az, bx - ax, bz - az, -nx * 0.3, -nz * 0.3, false, ANY, ARCADE.beam);
        // 柱子
        const columns = Math.max(2, Math.round(length / 3.8) + 1);
        const angle = Math.atan2(tz, tx);
        for (let k = 0; k < columns; k++) {
          const s = 0.35 + (k * (length - 0.7)) / (columns - 1);
          const cx = ax + tx * s - nx * 0.32;
          const cz = az + tz * s - nz * 0.32;
          const h = shopTop - 0.5 - bottom;
          const cy = bottom + h / 2;
          const half = COLUMN / 2;
          face(r.arcade, cx + nx * half, cy, cz + nz * half, nx, nz, COLUMN, h, ANY, ARCADE.column);
          face(r.arcade, cx - nx * half, cy, cz - nz * half, -nx, -nz, COLUMN, h, ANY, ARCADE.column);
          face(r.arcade, cx + tx * half, cy, cz + tz * half, tx, tz, COLUMN, h, ANY, ARCADE.column);
          face(r.arcade, cx - tx * half, cy, cz - tz * half, -tx, -tz, COLUMN, h, ANY, ARCADE.column);
          this.collision.addOrientedBox(cx, cz, half, half, angle, ground - 0.5, shopTop, 'building');
        }
        // 兩端（旁邊不是騎樓時）補一面牆，從騎樓裡面看才不會看穿
        const endH = shopTop - bottom;
        // （從外牆的轉角接到店面的邊邊；(px, pz) 是牆的方向，法線朝騎樓裡面）
        const endWall = (cx, cz, inner, side) => {
          const px = inner[0] - cx;
          const pz = inner[1] - cz;
          const pl = Math.hypot(px, pz);
          let wx = -pz / pl;
          let wz = px / pl;
          if ((wx * tx + wz * tz) * side < 0) [wx, wz] = [-wx, -wz];
          face(r.arcade, cx + px / 2 + wx * 0.02, bottom + endH / 2, cz + pz / 2 + wz * 0.02, wx, wz, pl, endH, ANY, ARCADE.end);
        };
        if (!prev) endWall(ax, az, inner0, 1);
        if (!next) endWall(bx, bz, inner1, -1);
        this.stats.arcades++;
      } else {
        // 店面直接貼在牆上
        const count = Math.max(1, Math.round(length / SHOP_WIDTH));
        const w = length / count;
        for (let k = 0; k < count; k++) {
          const s = (k + 0.5) * w;
          face(r.shops, ax + tx * s + nx * 0.04, (bottom + shopTop) / 2, az + tz * s + nz * 0.04, nx, nz, w - 0.12, shopTop - bottom, rand.pick(shops.variants));
        }
        this.stats.shops += count;
      }

      // 橫式招牌：每間店一塊，掛在店面上方的外牆
      if (top - shopTop > 1.6) {
        const count = Math.max(1, Math.round(length / SHOP_WIDTH));
        const w = length / count;
        const out = 0.22;
        for (let k = 0; k < count; k++) {
          if (rand.chance(0.12)) continue;
          const s = (k + 0.5) * w;
          const sign = rand.pick(signs.horizontal);
          const plain = corner(sign);
          const sw = w - 0.35;
          const sh = rand.range(0.95, 1.2);
          const cy = shopTop + 0.12 + sh / 2;
          const px = ax + tx * s;
          const pz = az + tz * s;
          face(r.signs, px + nx * out, cy, pz + nz * out, nx, nz, sw, sh, sign);
          // 底面與兩側
          flat(r.signs, px - tx * (sw / 2), cy - sh / 2, pz - tz * (sw / 2), tx * sw, tz * sw, nx * out, nz * out, false, plain);
          face(r.signs, px + tx * (sw / 2) + nx * (out / 2), cy, pz + tz * (sw / 2) + nz * (out / 2), tx, tz, out, sh, plain);
          face(r.signs, px - tx * (sw / 2) + nx * (out / 2), cy, pz - tz * (sw / 2) + nz * (out / 2), -tx, -tz, out, sh, plain);
          this.stats.signs++;
        }
      }

      // 直立招牌：從牆面往外突出，字直著寫
      const yb = shopTop + 1.65;
      const room = top - 0.7 - yb;
      if (room < 2.4) continue;
      let wanted = Math.min(4, Math.floor(length / 6) + (rand.chance(0.55) ? 1 : 0));
      const used = [];
      for (let attempt = 0; attempt < 8 && wanted > 0; attempt++) {
        const s = rand.range(0.9, length - 0.9);
        if (used.some((u) => Math.abs(u - s) < 1.6)) continue;
        used.push(s);
        wanted--;
        const sign = rand.pick(signs.vertical);
        const plain = corner(sign);
        const W = rand.range(0.85, 1.15);
        const H = Math.min(room, W * 6 * rand.range(0.8, 1));
        if (H < 2.4) continue;
        placedSigns.push({ i, s, y0: yb, y1: yb + H });
        const T = 0.3;
        const gap = 0.15;
        const px = ax + tx * s;
        const pz = az + tz * s;
        const cy = yb + H / 2;
        const ox = nx * (gap + W / 2);
        const oz = nz * (gap + W / 2);
        face(r.signs, px + ox + tx * (T / 2), cy, pz + oz + tz * (T / 2), tx, tz, W, H, sign);
        face(r.signs, px + ox - tx * (T / 2), cy, pz + oz - tz * (T / 2), -tx, -tz, W, H, sign);
        face(r.signs, px + nx * (gap + W), cy, pz + nz * (gap + W), nx, nz, T, H, plain);
        const x0 = px - tx * (T / 2) + nx * gap;
        const z0 = pz - tz * (T / 2) + nz * gap;
        flat(r.signs, x0, yb, z0, nx * W, nz * W, tx * T, tz * T, false, plain); // 底面（朝下）
        flat(r.signs, x0, yb + H, z0, nx * W, nz * W, tx * T, tz * T, true, plain); // 頂面（朝上）
        // 固定在牆上的鐵架
        face(r.arcade, px + nx * (gap / 2), yb + 0.3, pz + nz * (gap / 2), tx, tz, gap, 0.12, ANY, ARCADE.beam);
        face(r.arcade, px + nx * (gap / 2), yb + H - 0.3, pz + nz * (gap / 2), tx, tz, gap, 0.12, ANY, ARCADE.beam);
        this.stats.signs++;
      }
    }
    return placedSigns;
  }

  /**
   * 公車站：資料裡的每個站牌，放在最近那條路、同一側的人行道上；
   * 人行道夠寬就加一座候車亭（屋頂、背板、長椅）。
   */
  busStops(graph, points, heightAt) {
    const placed = [];
    const p = { x: 0, z: 0, tx: 1, tz: 0 };
    const sign = this.textures.street.signs.busStop;
    const plain = corner(sign);
    for (let k = 0; k < points.length; k += 2) {
      const x = points[k];
      const z = points[k + 1];
      let best = null;
      for (const e of graph.edges) {
        if (e.internal || e.rank < 2) continue;
        const { x: xs, z: zs, count, s } = e.line;
        for (let i = 0; i < count - 1; i++) {
          const dx = xs[i + 1] - xs[i];
          const dz = zs[i + 1] - zs[i];
          const l2 = dx * dx + dz * dz;
          if (l2 < 1e-6) continue;
          const t = Math.max(0, Math.min(1, ((x - xs[i]) * dx + (z - zs[i]) * dz) / l2));
          const d = Math.hypot(x - xs[i] - dx * t, z - zs[i] - dz * t);
          if (d < 25 && (!best || d < best.d)) best = { d, e, s: s[i] + Math.sqrt(l2) * t, right: (x - xs[i]) * -dz + (z - zs[i]) * dx > 0 };
        }
      }
      if (!best) continue;
      const { e } = best;
      const side = best.right ? 'right' : 'left';
      const walk = e[side];
      if (walk?.kind !== 'sidewalk') continue;
      const s0 = graph.trim(e, true, side) + 6;
      const s1 = e.length - graph.trim(e, false, side) - 6;
      if (s1 - s0 < 5) continue;
      const s = Math.max(s0 + 2.5, Math.min(s1 - 2.5, best.s));
      if (e.crosswalks.some((c) => Math.abs(c.s - s) < 7)) continue;
      e.line.at(s, p);
      const dir = side === 'right' ? 1 : -1;
      // 離開馬路的方向（往建築那邊）
      const ox = -p.tz * dir;
      const oz = p.tx * dir;
      const curb = e.half;
      const cx = p.x + ox * curb;
      const cz = p.z + oz * curb;
      if (placed.some((q) => Math.hypot(q.x - cx, q.z - cz) < 14)) continue;
      if (!stopOnWalk(this.surface, cx, cz, p.tx, p.tz, ox, oz, walk.width)) continue; // [路面] 站牌底下要真的是人行道
      placed.push({ x: cx, z: cz });
      const y = heightAt(cx, cz) + CURB;
      const r = this._region(cx, cz);
      const tx = p.tx;
      const tz = p.tz;
      const at = (along, out) => [cx + tx * along + ox * out, cz + tz * along + oz * out];
      // 站牌：路邊一根柱子，上面是藍色牌子（兩面）
      const [sx, sz] = at(-2.3, 0.45);
      this._box(r.arcade, sx, y, sz, tx, tz, 0.08, 0.08, 2.4, ARCADE.beam);
      // 牌子面向來車的方向（前後兩面）
      const [gx, gz] = at(-2.3, 0.45 + 0.5);
      face(r.signs, gx + tx * 0.05, y + 2.65, gz + tz * 0.05, tx, tz, 0.95, 0.4, sign);
      face(r.signs, gx - tx * 0.05, y + 2.65, gz - tz * 0.05, -tx, -tz, 0.95, 0.4, sign);
      flat(r.signs, gx - tx * 0.05 - ox * 0.475, y + 2.45, gz - tz * 0.05 - oz * 0.475, tx * 0.1, tz * 0.1, ox * 0.95, oz * 0.95, false, plain);
      this.collision.addOrientedBox(sx, sz, 0.1, 0.1, Math.atan2(tz, tx), y - 0.3, y + 2.9, 'busStop');
      this.stats.busStops = (this.stats.busStops ?? 0) + 1;
      if (walk.width < 2.8) continue;
      // 候車亭：背板靠建築那側，開口朝馬路
      const back = Math.min(walk.width - 0.35, 3.2);
      const depth = 1.45;
      const length = 4;
      const roofColor = this.rand.chance(0.6) ? [0.93, 0.94, 0.95] : [0.18, 0.4, 0.72];
      for (const along of [-length / 2 + 0.1, length / 2 - 0.1]) {
        for (const out of [back - 0.05, back - depth + 0.1]) {
          const [px, pz] = at(along, out);
          this._box(r.arcade, px, y, pz, tx, tz, 0.08, 0.08, 2.45, [0.35, 0.37, 0.4]);
        }
      }
      const [rx, rz] = at(0, back - depth / 2);
      this._box(r.arcade, rx, y + 2.45, rz, tx, tz, length + 0.2, depth + 0.25, 0.12, roofColor);
      const [bx, bz] = at(0, back);
      this._box(r.arcade, bx, y + 0.35, bz, tx, tz, length - 0.3, 0.05, 1.9, [0.72, 0.8, 0.86]);
      this.collision.addOrientedBox(bx, bz, length / 2, 0.08, Math.atan2(tz, tx), y - 0.3, y + 2.3, 'busStop');
      const [cx2, cz2] = at(0, back - 0.35);
      this._box(r.arcade, cx2, y + 0.42, cz2, tx, tz, 2.6, 0.42, 0.06, [0.55, 0.38, 0.24]); // 長椅
      for (const along of [-1.1, 1.1]) {
        const [lx, lz] = at(along, back - 0.35);
        this._box(r.arcade, lx, y, lz, tx, tz, 0.06, 0.36, 0.42, [0.35, 0.37, 0.4]);
      }
    }
  }

  /** 一個方塊（沿著 t 方向轉）：底面在 y，四個側面＋頂面 */
  _box(builder, cx, y, cz, tx, tz, lt, ln, h, color) {
    const nx = -tz;
    const nz = tx;
    const cy = y + h / 2;
    face(builder, cx + nx * (ln / 2), cy, cz + nz * (ln / 2), nx, nz, lt, h, ANY, color);
    face(builder, cx - nx * (ln / 2), cy, cz - nz * (ln / 2), -nx, -nz, lt, h, ANY, color);
    face(builder, cx + tx * (lt / 2), cy, cz + tz * (lt / 2), tx, tz, ln, h, ANY, color);
    face(builder, cx - tx * (lt / 2), cy, cz - tz * (lt / 2), -tx, -tz, ln, h, ANY, color);
    flat(builder, cx - tx * (lt / 2) - nx * (ln / 2), y + h, cz - tz * (lt / 2) - nz * (ln / 2), tx * lt, tz * lt, nx * ln, nz * ln, true, ANY, color);
    flat(builder, cx - tx * (lt / 2) - nx * (ln / 2), y, cz - tz * (lt / 2) - nz * (ln / 2), tx * lt, tz * lt, nx * ln, nz * ln, false, ANY, color);
  }

  /** 公寓頂樓：水塔（不鏽鋼或塑膠）和鐵皮加蓋 */
  roof(ring, top) {
    const n = ring.length / 2;
    let area = 0;
    let cx = 0;
    let cz = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const cross = ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1];
      area += cross;
      cx += (ring[i * 2] + ring[j * 2]) * cross;
      cz += (ring[i * 2 + 1] + ring[j * 2 + 1]) * cross;
    }
    area /= 2;
    if (Math.abs(area) < 40) return;
    cx /= 6 * area;
    cz /= 6 * area;
    // 主軸：最長的那條邊
    let tx = 1;
    let tz = 0;
    let longest = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const dx = ring[j * 2] - ring[i * 2];
      const dz = ring[j * 2 + 1] - ring[i * 2 + 1];
      const length = Math.hypot(dx, dz);
      if (length > longest) {
        longest = length;
        tx = dx / length;
        tz = dz / length;
      }
    }
    const nx = tz;
    const nz = -tx;
    let minT = Infinity;
    let maxT = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    for (let i = 0; i < n; i++) {
      const dx = ring[i * 2] - cx;
      const dz = ring[i * 2 + 1] - cz;
      const t = dx * tx + dz * tz;
      const s = dx * nx + dz * nz;
      minT = Math.min(minT, t);
      maxT = Math.max(maxT, t);
      minN = Math.min(minN, s);
      maxN = Math.max(maxN, s);
    }
    const rand = this.rand;
    const fits = (px, pz, ht, hn) =>
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].every(([a, c]) => insideRing(ring, px + tx * a * ht + nx * c * hn, pz + tz * a * ht + nz * c * hn));

    let shack = null;
    if (Math.abs(area) >= 70 && rand.chance(0.42)) {
      for (let attempt = 0; attempt < 3 && !shack; attempt++) {
        const shrink = 1 - attempt * 0.2;
        const lt = Math.min(12, (maxT - minT) * rand.range(0.45, 0.7) * shrink);
        const ln = Math.min(9, (maxN - minN) * rand.range(0.45, 0.7) * shrink);
        if (lt < 3 || ln < 3) break;
        const mt = (minT + maxT) / 2 + rand.range(-0.12, 0.12) * (maxT - minT);
        const mn = (minN + maxN) / 2;
        const px = cx + tx * mt + nx * mn;
        const pz = cz + tz * mt + nz * mn;
        if (!fits(px, pz, lt / 2 + 0.4, ln / 2 + 0.4)) continue;
        shack = { x: px, z: pz, y: top, lt, ln, angle: Math.atan2(tz, tx), height: rand.range(2.4, 2.9), wall: rand.pick(SHACK_WALLS), roof: rand.pick(SHACK_ROOFS), tilt: rand.range(0.03, 0.07) * (rand.chance(0.5) ? 1 : -1) };
        this.shacks.push(shack);
      }
    }
    const count = rand.chance(0.25) ? 0 : rand.chance(0.65) ? 1 : rand.chance(0.8) ? 2 : 3;
    const placed = [];
    for (let k = 0, attempt = 0; k < count && attempt < 10; attempt++) {
      const radius = rand.range(0.55, 0.78);
      const mt = rand.range(minT + 1.2, maxT - 1.2);
      const mn = rand.range(minN + 1.2, maxN - 1.2);
      const px = cx + tx * mt + nx * mn;
      const pz = cz + tz * mt + nz * mn;
      if (!fits(px, pz, radius + 0.4, radius + 0.4)) continue;
      if (placed.some((p) => Math.hypot(p.x - px, p.z - pz) < p.radius + radius + 0.4)) continue;
      // 水塔可以放在加蓋的屋頂上（很常見），也可以放在旁邊
      let y = top;
      if (shack) {
        const dx = px - shack.x;
        const dz = pz - shack.z;
        const along = Math.abs(dx * tx + dz * tz);
        const across = Math.abs(dx * nx + dz * nz);
        if (along < shack.lt / 2 + radius + 0.3 && across < shack.ln / 2 + radius + 0.3) {
          if (along > shack.lt / 2 - radius - 0.3 || across > shack.ln / 2 - radius - 0.3) continue;
          y = top + shack.height + 0.18;
        }
      }
      const tank = { x: px, z: pz, y, radius, height: rand.range(1.3, 1.75), color: rand.pick(TANK_COLORS) };
      placed.push(tank);
      this.tanks.push(tank);
      k++;
    }
  }

  build() {
    const group = new Group();
    group.name = 'Streetscape';
    const { street, sidewalk } = this.textures;
    const signMaterial = new MeshStandardMaterial({ map: street.signs.map, emissiveMap: street.signs.map, emissive: '#ffffff', emissiveIntensity: 0, roughness: 0.5 });
    const shopMaterial = new MeshStandardMaterial({ map: street.shops.map, emissiveMap: street.shops.glow, emissive: '#ffffff', emissiveIntensity: 0, roughness: 0.75 });
    const arcadeMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85 });
    const floorMaterial = new MeshStandardMaterial({ map: sidewalk, vertexColors: true, roughness: 0.9 });
    for (const [key, r] of this.regions) {
      if (!r.shops.isEmpty) group.add(staticMesh(r.shops.build(), shopMaterial, { receive: true, name: `Shopfronts ${key}` }));
      if (!r.signs.isEmpty) group.add(staticMesh(r.signs.build(), signMaterial, { cast: true, receive: false, name: `Signs ${key}` }));
      if (!r.arcade.isEmpty) group.add(staticMesh(r.arcade.build(), arcadeMaterial, { cast: true, receive: true, name: `Arcades ${key}` }));
      if (!r.floors.isEmpty) group.add(staticMesh(r.floors.build(), floorMaterial, { receive: true, name: `ArcadeFloors ${key}` }));
    }

    // 頂樓的東西：依分區做成 InstancedMesh（一區一次畫完）
    const byRegion = (items) => {
      const map = new Map();
      for (const item of items) {
        const key = `${Math.floor(item.x / 600)},${Math.floor(item.z / 600)}`;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(item);
      }
      return map;
    };
    const matrix = new Matrix4();
    const position = new Vector3();
    const rotation = new Quaternion();
    const scale = new Vector3();
    const euler = new Euler(0, 0, 0, 'YXZ');
    const color = new Color();
    const tankGeometry = new CylinderGeometry(1, 1, 1, 10).translate(0, 0.5, 0);
    const standGeometry = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const tankMaterial = new MeshStandardMaterial({ roughness: 0.35, metalness: 0.45 });
    const standMaterial = new MeshStandardMaterial({ color: '#55595d', roughness: 0.7, metalness: 0.3 });
    for (const [key, list] of byRegion(this.tanks)) {
      const tanks = new InstancedMesh(tankGeometry, tankMaterial, list.length);
      const stands = new InstancedMesh(standGeometry, standMaterial, list.length);
      list.forEach((t, i) => {
        rotation.identity();
        matrix.compose(position.set(t.x, t.y + 0.55, t.z), rotation, scale.set(t.radius, t.height, t.radius));
        tanks.setMatrixAt(i, matrix);
        tanks.setColorAt(i, color.set(t.color));
        matrix.compose(position.set(t.x, t.y, t.z), rotation, scale.set(t.radius * 1.6, 0.55, t.radius * 1.6));
        stands.setMatrixAt(i, matrix);
      });
      for (const mesh of [tanks, stands]) {
        mesh.name = `RoofTanks ${key}`;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.computeBoundingSphere();
        group.add(mesh);
      }
    }
    const boxGeometry = new BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
    const roofGeometry = new BoxGeometry(1, 1, 1);
    const shackMaterial = new MeshStandardMaterial({ roughness: 0.8 });
    const shackRoofMaterial = new MeshStandardMaterial({ map: street.metalRoof, roughness: 0.45, metalness: 0.35 });
    for (const [key, list] of byRegion(this.shacks)) {
      const walls = new InstancedMesh(boxGeometry, shackMaterial, list.length);
      const roofs = new InstancedMesh(roofGeometry, shackRoofMaterial, list.length);
      list.forEach((s, i) => {
        rotation.setFromEuler(euler.set(0, -s.angle, 0));
        matrix.compose(position.set(s.x, s.y - 0.05, s.z), rotation, scale.set(s.lt, s.height + 0.05, s.ln));
        walls.setMatrixAt(i, matrix);
        walls.setColorAt(i, color.set(s.wall));
        rotation.setFromEuler(euler.set(s.tilt, -s.angle, 0));
        matrix.compose(position.set(s.x, s.y + s.height + 0.08, s.z), rotation, scale.set(s.lt + 0.6, 0.12, s.ln + 0.6));
        roofs.setMatrixAt(i, matrix);
        roofs.setColorAt(i, color.set(s.roof));
      });
      for (const mesh of [walls, roofs]) {
        mesh.name = `RoofShacks ${key}`;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.computeBoundingSphere();
        group.add(mesh);
      }
    }
    this.stats.tanks = this.tanks.length;
    this.stats.shacks = this.shacks.length;
    return { group, glowMaterials: [signMaterial, shopMaterial] };
  }
}
