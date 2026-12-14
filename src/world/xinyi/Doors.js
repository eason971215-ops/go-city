import { CanvasTexture, Group, MeshStandardMaterial, SRGBColorSpace } from 'three';
import { GeometryBuilder } from '../../utils/GeometryBuilder.js';
import { staticMesh } from '../../utils/meshes.js';
import { createRandom } from '../../utils/random.js';
import { distanceToObb } from '../../physics/obb.js';
import { ARCADE_DEPTH, ARCADE_HEIGHT } from './Streetscape.js';
import { SIGN_USES, USES, buildingUse, homePrice, placeAddress, placeName } from '../../game/Places.js';

const REGION = 480;
const STEP_OUT = 0.9; // 站在門前多遠可以按 E 進去
const BIG = new Set(['mall', 'bank', 'hotel', 'hospital', 'police', 'government', 'post', 'school', 'office', 'fire', 'cinema', 'car_dealer']);
const HOME_DOORS = ['#6b3a2a', '#7a2f22', '#4a3b2f', '#3d4a3f', '#5b5f63', '#8a6a4a', '#6e2a26'];
const FRAMES = ['#d8d4cc', '#b9b4aa', '#3b3b3d', '#8e8a82'];
const SIGN_COLUMNS = 2;
const SIGN_W = 256;
const SIGN_H = 64;

const rgb = (hex) => {
  const v = parseInt(hex.slice(1), 16);
  // 貼圖顏色是 sRGB，頂點顏色要線性空間：簡單平方近似
  const c = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((x) => (x / 255) ** 2.2);
  return c;
};

/** 招牌貼圖：每一種地點一格（底色 + 名稱） */
function createSignAtlas() {
  const rows = Math.ceil(SIGN_USES.length / SIGN_COLUMNS);
  const canvas = document.createElement('canvas');
  canvas.width = SIGN_W * SIGN_COLUMNS;
  canvas.height = 2 ** Math.ceil(Math.log2(rows * SIGN_H));
  const ctx = canvas.getContext('2d');
  const cells = {};
  SIGN_USES.forEach((use, i) => {
    const info = USES[use];
    const x = (i % SIGN_COLUMNS) * SIGN_W;
    const y = Math.floor(i / SIGN_COLUMNS) * SIGN_H;
    const [bg, fg] = info.sign;
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, SIGN_W, SIGN_H);
    ctx.strokeStyle = fg;
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 5, y + 5, SIGN_W - 10, SIGN_H - 10);
    ctx.globalAlpha = 1;
    ctx.fillStyle = fg;
    ctx.font = '800 34px "Microsoft JhengHei", "Noto Sans TC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text = info.icon && info.icon.length === 1 && !/[一-鿿]/.test(info.icon) ? `${info.icon} ${info.label}` : info.label;
    ctx.fillText(text, x + SIGN_W / 2, y + SIGN_H / 2 + 2, SIGN_W - 24);
    cells[use] = {
      u0: x / canvas.width,
      u1: (x + SIGN_W) / canvas.width,
      v0: 1 - (y + SIGN_H) / canvas.height,
      v1: 1 - y / canvas.height,
    };
  });
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return { texture, cells };
}

function polygonArea(ring) {
  let area = 0;
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1];
  }
  return Math.abs(area) / 2;
}

/** 道路名稱的格子索引：找某一點最近的路名（門牌、分店名用） */
function roadNameIndex(graph) {
  const CELL = 24;
  const grid = new Map();
  for (const e of graph.edges) {
    if (!e.name || e.internal) continue;
    const { x, z, count } = e.line;
    for (let i = 0; i < count - 1; i++) {
      const length = Math.hypot(x[i + 1] - x[i], z[i + 1] - z[i]);
      const steps = Math.max(1, Math.ceil(length / 6));
      for (let k = 0; k <= steps; k++) {
        const px = x[i] + ((x[i + 1] - x[i]) * k) / steps;
        const pz = z[i] + ((z[i + 1] - z[i]) * k) / steps;
        const key = Math.floor(px / CELL) * 100003 + Math.floor(pz / CELL);
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push({ x: px, z: pz, half: e.half, name: e.name, edge: e });
      }
    }
  }
  return (px, pz, maxDistance = 40) => {
    let best = null;
    let bestD = maxDistance;
    const r = Math.ceil(maxDistance / CELL);
    const cx = Math.floor(px / CELL);
    const cz = Math.floor(pz / CELL);
    for (let ix = cx - r; ix <= cx + r; ix++) {
      for (let iz = cz - r; iz <= cz + r; iz++) {
        for (const p of grid.get(ix * 100003 + iz) ?? []) {
          const d = Math.hypot(p.x - px, p.z - pz) - p.half;
          if (d < bestD) {
            bestD = d;
            best = p;
          }
        }
      }
    }
    return best ? { name: best.name, distance: Math.max(0, bestD), edge: best.edge } : null;
  };
}

/** 圓柱（站著的人）會不會撞到碰撞方塊 */
function blockedAt(collision, x, z, radius, y0, y1, out) {
  collision.query(x - radius, z - radius, x + radius, z + radius, out);
  for (const box of out) {
    if (box.maxY <= y0 || box.minY >= y1) continue;
    if (box.obb) {
      if (distanceToObb(box.obb, x, z) < radius) return true;
      continue;
    }
    const dx = x - Math.max(box.minX, Math.min(x, box.maxX));
    const dz = z - Math.max(box.minZ, Math.min(z, box.maxZ));
    if (dx * dx + dz * dz < radius * radius) return true;
  }
  return false;
}

/**
 * 每棟可以進去的建築：在面向街道的那一面牆上開一扇門（騎樓的店面門開在騎樓裡面），
 * 門口掛上招牌（銀行、超商、餐廳…）；住宅是公寓大門和雨遮。
 * 回傳門的清單（走到門口按 E 進去）與門、招牌的 3D 模型。
 */
export function buildDoors(map, { heightAt, surface, collision, footprints, graph, seed }) {
  const rand = createRandom(seed);
  const nearestRoad = roadNameIndex(graph);
  const atlas = createSignAtlas();
  const regions = new Map();
  const region = (x, z) => {
    const key = `${Math.floor(x / REGION)},${Math.floor(z / REGION)}`;
    let r = regions.get(key);
    if (!r) {
      r = { doors: new GeometryBuilder({ colors: true }), signs: new GeometryBuilder() };
      regions.set(key, r);
    }
    return r;
  };
  const boxes = [];
  const doors = [];
  const stats = { doors: 0, skipped: 0 };

  for (const b of map.buildings) {
    if (b._top === undefined) continue; // 沒有蓋（台北 101 主塔等特別模型）
    if (b.part === 1 || b.minH >= 3) continue; // 建築部件沒有碰撞：門開在外框上
    const use = buildingUse(b);
    if (!use) continue;
    const ring = b.ring;
    const n = ring.length / 2;
    const area = polygonArea(ring);
    if (area < 20 || n < 3) continue;
    const top = b._top;
    const kinds = b._kinds;
    const wanted = use === 'home' ? 1.3 : BIG.has(use) || area > 900 ? 2.6 : 1.9;

    let best = null;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = ring[i * 2];
      const az = ring[i * 2 + 1];
      const dx = ring[j * 2] - ax;
      const dz = ring[j * 2 + 1] - az;
      const length = Math.hypot(dx, dz);
      if (length < 2.2) continue;
      const tx = dx / length;
      const tz = dz / length;
      const nx = -tz; // 外側法線
      const nz = tx;
      const kind = kinds?.[i] ?? 0;
      const arcade = kind === 2;
      const usable = arcade ? length - 2 * ARCADE_DEPTH : length;
      const width = Math.min(wanted, usable - 0.6);
      if (width < 1.1) continue;
      const inset = arcade ? ARCADE_DEPTH : 0;
      const px = ax + dx / 2 - nx * inset;
      const pz = az + dz / 2 - nz * inset;
      const qx = px + nx * STEP_OUT;
      const qz = pz + nz * STEP_OUT;
      // 門前要有空地：不在別棟建築裡（騎樓裡面算自己這棟）、再往外也不是別棟的牆
      const here = footprints.buildingAt(qx, qz);
      if (here && !(arcade && here === b)) continue;
      const farX = qx + nx * 1.4;
      const farZ = qz + nz * 1.4;
      const far = footprints.buildingAt(farX, farZ);
      if (far && far !== b) continue;
      const walk = surface.topOffset(qx, qz);
      const y = heightAt(qx, qz) + Math.max(0, walk);
      if (y + 2.7 > top) continue;
      if (y < b._lowest - 0.5) continue; // 門前的地比建築還低很多（陡坡）
      if (blockedAt(collision, qx, qz, 0.3, y + 0.35, y + 1.7, boxes)) continue;
      if (blockedAt(collision, px + nx * 0.35, pz + nz * 0.35, 0.25, y + 0.35, y + 1.7, boxes)) continue;
      const road = nearestRoad(qx + nx * 2, qz + nz * 2, 30);
      let score = Math.min(length, 14) + (walk >= 0 ? 20 : 0) + (kind ? 12 : 0) + (road ? 10 - Math.min(10, road.distance / 2) : 0);
      if (best && score <= best.score) continue;
      best = { score, i, px, pz, qx, qz, nx, nz, tx, tz, y, width, arcade, kind, road, length };
    }
    if (!best) {
      stats.skipped++;
      continue;
    }

    const roadInfo = best.road ?? nearestRoad(best.qx, best.qz, 80);
    const roadName = roadInfo?.name ?? '';
    const levels = Math.max(1, b.levels || Math.round((b.h - b.minH) / 3.2));
    const door = {
      id: b.id,
      building: b,
      use,
      name: placeName(b, use, roadName),
      address: placeAddress(b, roadName),
      road: roadName,
      x: best.px,
      z: best.pz,
      y: best.y,
      nx: best.nx,
      nz: best.nz,
      tx: best.tx,
      tz: best.tz,
      ax: best.qx,
      az: best.qz,
      width: best.width,
      arcade: best.arcade,
      area,
      levels,
      height: b.h,
      price: use === 'home' ? homePrice(area, levels) : 0,
    };
    doors.push(door);
    stats.doors++;
    addDoorMesh(region(door.x, door.z), door, rand, atlas.cells);
  }

  const group = new Group();
  group.name = 'Doors';
  const doorMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.2 });
  const signMaterial = new MeshStandardMaterial({
    map: atlas.texture,
    emissiveMap: atlas.texture,
    emissive: '#ffffff',
    emissiveIntensity: 0,
    roughness: 0.55,
  });
  for (const [key, r] of regions) {
    if (!r.doors.isEmpty) group.add(staticMesh(r.doors.build(), doorMaterial, { cast: false, receive: true, name: `Doors ${key}` }));
    if (!r.signs.isEmpty) group.add(staticMesh(r.signs.build(), signMaterial, { cast: false, receive: false, name: `DoorSigns ${key}` }));
  }
  return { group, doors, index: new DoorIndex(doors), signMaterial, stats };
}

/** 一扇門：門框、門板（玻璃門有中間的分隔與把手）、雨遮、招牌 */
function addDoorMesh(r, door, rand, cells) {
  const { x, z, y, nx, nz, tx, tz, width: w, use } = door;
  const g = r.doors;
  const home = use === 'home';
  const h = home ? 2.15 : 2.35;
  const info = USES[use];
  // 朝外的長方形：中心 (cx, cz) 沿牆往外 offset，寬 width、高 height（底部 y0）
  const face = (builder, offset, width, y0, height, color, uv = null) => {
    const ox = x - (tx * width) / 2 + nx * offset;
    const oz = z - (tz * width) / 2 + nz * offset;
    if (uv) builder.addQuad(ox, y0, oz, tx * width, 0, tz * width, 0, height, 0, uv.u0, uv.v0, uv.u1, uv.v1);
    else builder.addQuad(ox, y0, oz, tx * width, 0, tz * width, 0, height, 0, 0, 0, 1, 1, color);
  };
  // 往外凸出的板子（雨遮、招牌的盒子）：上、下、前、左右
  const slab = (along, width, y0, thick, depth, color, front = true) => {
    const cx = x + tx * along;
    const cz = z + tz * along;
    const lx = cx - (tx * width) / 2;
    const lz = cz - (tz * width) / 2;
    g.addQuad(lx, y0 + thick, lz, nx * depth, 0, nz * depth, tx * width, 0, tz * width, 0, 0, 1, 1, color); // 上
    g.addQuad(lx, y0, lz, tx * width, 0, tz * width, nx * depth, 0, nz * depth, 0, 0, 1, 1, color); // 下
    if (front) g.addQuad(lx + nx * depth, y0, lz + nz * depth, tx * width, 0, tz * width, 0, thick, 0, 0, 0, 1, 1, color);
    g.addQuad(lx, y0, lz, nx * depth, 0, nz * depth, 0, thick, 0, 0, 0, 1, 1, color); // 左
    const rx = lx + tx * width + nx * depth;
    const rz = lz + tz * width + nz * depth;
    g.addQuad(rx, y0, rz, -nx * depth, 0, -nz * depth, 0, thick, 0, 0, 0, 1, 1, color); // 右
  };

  const frame = rgb(home ? rand.pick(FRAMES) : '#2e3236');
  face(g, 0.02, w + 0.24, y, h + 0.12, frame);
  if (home) {
    const leaf = rgb(rand.pick(HOME_DOORS));
    face(g, 0.035, w, y, h, leaf);
    // 鐵門的橫條紋與把手
    const line = leaf.map((c) => c * 0.65);
    for (let k = 1; k <= 3; k++) face(g, 0.04, w * 0.86, y + (h * k) / 4, 0.035, line);
    const hx = x + tx * (w * 0.32);
    const hz = z + tz * (w * 0.32);
    g.addQuad(hx - tx * 0.03 + nx * 0.05, y + 0.95, hz - tz * 0.03 + nz * 0.05, tx * 0.06, 0, tz * 0.06, 0, 0.16, 0, 0, 0, 1, 1, rgb('#c9c4b8'));
    // 雨遮
    slab(0, w + 0.9, y + h + 0.28, 0.08, 0.75, rgb('#d9d6cf'));
    // 門牌（藍底白字的小牌子）
    const px = x + tx * (w / 2 + 0.35);
    const pz = z + tz * (w / 2 + 0.35);
    g.addQuad(px + nx * 0.03, y + 1.75, pz + nz * 0.03, tx * 0.22, 0, tz * 0.22, 0, 0.14, 0, 0, 0, 1, 1, rgb('#1f4fa0'));
    return;
  }

  // 玻璃門：深色玻璃、中間的分隔、兩個把手
  face(g, 0.035, w, y, h, rgb('#22323c'));
  face(g, 0.04, 0.06, y, h, rgb('#6f767c'));
  for (const side of [-1, 1]) {
    const hx = x + tx * side * 0.12;
    const hz = z + tz * side * 0.12;
    g.addQuad(hx - tx * 0.02 + nx * 0.05, y + 0.8, hz - tz * 0.02 + nz * 0.05, tx * 0.04, 0, tz * 0.04, 0, 0.45, 0, 0, 0, 1, 1, rgb('#d8d8d8'));
  }
  face(g, 0.04, w, y + h - 0.02, 0.04, rgb('#6f767c'));

  const cell = cells[use];
  if (!cell) return;
  const signW = Math.min(w + 1.4, 3.8);
  const signH = 0.6;
  const signY = y + h + 0.25;
  const maxTop = door.arcade ? y + ARCADE_HEIGHT - 0.15 : Infinity;
  if (signY + signH > maxTop) return;
  const bg = rgb(info.sign[0]);
  slab(0, signW + 0.08, signY - 0.04, signH + 0.08, 0.16, bg.map((c) => c * 0.7), false);
  face(r.signs, 0.165, signW, signY, signH, null, cell);
  if (!door.arcade) slab(0, w + 0.6, y + h + 0.06, 0.07, 0.55, rgb('#8f969c'));
}

/** 找最近的門（格子索引） */
export class DoorIndex {
  constructor(doors, cellSize = 24) {
    this.cellSize = cellSize;
    this.cells = new Map();
    this.byId = new Map();
    for (const door of doors) {
      this.byId.set(door.id, door);
      const key = this._key(Math.floor(door.ax / cellSize), Math.floor(door.az / cellSize));
      if (!this.cells.has(key)) this.cells.set(key, []);
      this.cells.get(key).push(door);
    }
  }

  _key(ix, iz) {
    return ix * 100003 + iz;
  }

  /** 離 (x, z) 最近、在 maxDistance 公尺內、高度差不大的門 */
  nearest(x, z, maxDistance, y = null) {
    const size = this.cellSize;
    let best = null;
    let bestD = maxDistance;
    for (let ix = Math.floor((x - maxDistance) / size); ix <= Math.floor((x + maxDistance) / size); ix++) {
      for (let iz = Math.floor((z - maxDistance) / size); iz <= Math.floor((z + maxDistance) / size); iz++) {
        for (const door of this.cells.get(this._key(ix, iz)) ?? []) {
          if (y !== null && Math.abs(door.y - y) > 1.8) continue;
          const d = Math.hypot(door.ax - x, door.az - z);
          if (d < bestD) {
            bestD = d;
            best = door;
          }
        }
      }
    }
    return best;
  }
}
