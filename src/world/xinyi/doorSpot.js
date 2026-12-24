// 每棟建築的大門開在哪一面牆：信義區（Doors.js）和北台灣（region/doorBuild.js，背景執行緒）共用。沒有用到 three。

export const STEP_OUT = 0.9; // 站在門前多遠可以按 E 進去
const ARCADE_SIDE = 2; // 牆的種類：2 = 騎樓
const BIG = new Set(['mall', 'bank', 'hotel', 'hospital', 'police', 'government', 'post', 'school', 'office', 'fire', 'cinema', 'car_dealer']);

/** 門多寬（公尺） */
export const doorWidth = (use, area) => (use === 'home' ? 1.3 : BIG.has(use) || area > 900 ? 2.6 : 1.9);

export function ringArea(ring) {
  let area = 0;
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1];
  }
  return Math.abs(area) / 2;
}

/** 道路的格子索引：找某一點最近的路（named：只看有路名的；門牌、分店名用） */
export function roadIndex(edges, named = true) {
  const CELL = 24;
  const grid = new Map();
  for (const e of edges) {
    if ((named && !e.name) || e.internal) continue;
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

/**
 * 在建築 building（外框 ring，從上往下看、外側在 (-dz, dx) 那一邊）的牆上挑一面開門：
 * 門前要有空地，面向人行道、馬路、店面的牆優先。都不行回傳 null。
 *   kinds       每面牆的種類（信義區：1 店面、2 騎樓；北台灣沒有）
 *   wanted      門想要多寬；top：建築頂端的高度；lowest：建築腳下最低的地面
 *   blocked(x, z, 半徑, y0, y1)：這裡有沒有東西擋住
 */
export function findDoor(building, ring, { kinds = null, wanted, top, lowest, arcadeDepth = 0, heightAt, surface, footprints, blocked, nearestRoad }) {
  const n = ring.length / 2;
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
    const arcade = kind === ARCADE_SIDE;
    const usable = arcade ? length - 2 * arcadeDepth : length;
    const width = Math.min(wanted, usable - 0.6);
    if (width < 1.1) continue;
    const inset = arcade ? arcadeDepth : 0;
    const px = ax + dx / 2 - nx * inset;
    const pz = az + dz / 2 - nz * inset;
    const qx = px + nx * STEP_OUT;
    const qz = pz + nz * STEP_OUT;
    const walk = surface.topOffset(qx, qz);
    const base = Math.min(length, 14) + (walk >= 0 ? 20 : 0) + (kind ? 12 : 0);
    if (best && base + 10 <= best.score) continue; // 離馬路再近也贏不了（馬路最多加 10 分）
    // 門前要有空地：不在別棟建築裡（騎樓裡面算自己這棟）、再往外也不是別棟的牆
    const here = footprints.buildingAt(qx, qz);
    if (here && !(arcade && here === building)) continue;
    const farX = qx + nx * 1.4;
    const farZ = qz + nz * 1.4;
    const far = footprints.buildingAt(farX, farZ);
    if (far && far !== building) continue;
    const y = heightAt(qx, qz) + Math.max(0, walk);
    if (y + 2.7 > top) continue;
    if (y < lowest - 0.5) continue; // 門前的地比建築還低很多（陡坡）
    if (blocked(qx, qz, 0.3, y + 0.35, y + 1.7)) continue;
    if (blocked(px + nx * 0.35, pz + nz * 0.35, 0.25, y + 0.35, y + 1.7)) continue;
    const road = nearestRoad(qx + nx * 2, qz + nz * 2, 30);
    const score = base + (road ? 10 - Math.min(10, road.distance / 2) : 0);
    if (best && score <= best.score) continue;
    best = { score, i, px, pz, qx, qz, nx, nz, tx, tz, y, width, arcade, kind, road, length };
  }
  return best;
}
