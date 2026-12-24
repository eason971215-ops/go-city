import { smoothstep } from '../../utils/math.js';
import { TUBE } from './tunnelShape.js';

/**
 * [北台灣] 樹林的樹種在哪裡（在街道的背景執行緒算，沒有用到瀏覽器的東西）。
 * 先畫一張 4 公尺一格的「這裡長不長樹」：山坡、地圖上的樹林是密的，灌木、公園比較疏，農田、草地偶爾一棵；
 * 馬路、鐵軌、水、房子和它們旁邊挖掉。再照每 8 公尺一棵的位置（用位置算出來的亂數，每個玩家都一樣）種下去。
 */
const SIZE = 1000;
const PX = 4;
const N = SIZE / PX;
const STEP = 8; // 每 8 公尺最多一棵
export const WOOD_CHUNK = 125; // 125 公尺一區（一次畫一區）
const CHUNKS = SIZE / WOOD_CHUNK;
/** 每種地長樹的機會；順序和 regionWorker 畫地面的顏色一樣（後面的蓋前面的） */
const GROWS = [
  ['residential', 0.03], ['commercial', 0], ['industrial', 0], ['military', 0.12], ['airport', 0], ['campus', 0.12], ['cemetery', 0.08], ['farm', 0.012], ['scrub', 0.45], ['forest', 1],
  ['grass', 0.08], ['park', 0.3], ['pitch', 0], ['parking', 0], ['sand', 0], ['rock', 0.05], ['wetland', 0.06], ['water', 0],
];
const PLAIN = 0.02; // 沒有標什麼的平地
const WIDE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']); // 旁邊可能有人行道的路

/** 位置 → 0～1 的亂數（n：第幾個） */
function random(ix, iz, n) {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(n, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 多邊形（有洞）裡面填成 value */
function fill(mask, rings, value) {
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const { p } of rings) {
    for (let k = 1; k < p.length; k += 2) {
      z0 = Math.min(z0, p[k]);
      z1 = Math.max(z1, p[k]);
    }
  }
  const cuts = [];
  for (let row = Math.max(0, Math.floor(z0 / PX)); row <= Math.min(N - 1, Math.floor(z1 / PX)); row++) {
    const z = (row + 0.5) * PX;
    cuts.length = 0;
    for (const { p } of rings) {
      for (let a = 0, n = p.length, b = n - 2; a < n; b = a, a += 2) {
        if (p[a + 1] > z === p[b + 1] > z) continue;
        cuts.push(p[a] + ((p[b] - p[a]) * (z - p[a + 1])) / (p[b + 1] - p[a + 1]));
      }
    }
    cuts.sort((a, b) => a - b);
    for (let k = 0; k + 1 < cuts.length; k += 2) {
      const from = Math.max(0, Math.ceil(cuts[k] / PX - 0.5));
      const to = Math.min(N - 1, Math.floor(cuts[k + 1] / PX - 0.5));
      if (to >= from) mask.fill(value, row * N + from, row * N + to + 1);
    }
  }
}

/** 折線兩旁 reach 公尺挖掉 */
function clearLine(mask, p, reach, closed = false) {
  const r2 = reach * reach;
  const n = p.length / 2;
  for (let k = 0; k < (closed ? n : n - 1); k++) {
    const q = (k + 1) % n;
    const ax = p[k * 2];
    const az = p[k * 2 + 1];
    const dx = p[q * 2] - ax;
    const dz = p[q * 2 + 1] - az;
    const ll = dx * dx + dz * dz || 1;
    const x0 = Math.max(0, Math.floor((Math.min(ax, ax + dx) - reach) / PX));
    const x1 = Math.min(N - 1, Math.floor((Math.max(ax, ax + dx) + reach) / PX));
    const z0 = Math.max(0, Math.floor((Math.min(az, az + dz) - reach) / PX));
    const z1 = Math.min(N - 1, Math.floor((Math.max(az, az + dz) + reach) / PX));
    for (let row = z0; row <= z1; row++) {
      for (let col = x0; col <= x1; col++) {
        const px = (col + 0.5) * PX - ax;
        const pz = (row + 0.5) * PX - az;
        const f = Math.min(1, Math.max(0, (px * dx + pz * dz) / ll));
        const ex = px - dx * f;
        const ez = pz - dz * f;
        if (ex * ex + ez * ez < r2) mask[row * N + col] = 0;
      }
    }
  }
}

/** 一格（1 公里）的樹：{ start（每一區從第幾棵開始）, position [x, y, z]…, shape [方向, 寬, 高, 顏色]…（0～255） } */
export function growWoods(tile, { i, j, sample, cfg }) {
  const { grid, heights } = tile;
  const cell = SIZE / (grid - 1);
  const mask = new Uint8Array(N * N);
  // 1) 沒有標的地方：看坡度（和地面的顏色同一個算法）
  for (let row = 0; row < N; row++) {
    for (let col = 0; col < N; col++) {
      const gx = Math.min(grid - 2, Math.floor(((col + 0.5) * PX) / cell));
      const gz = Math.min(grid - 2, Math.floor(((row + 0.5) * PX) / cell));
      const k = gz * grid + gx;
      const h = heights[k];
      if (h < cfg.sea + 1) continue;
      const sx = (heights[k + 1] - h) / cell;
      const sz = (heights[k + grid] - h) / cell;
      const slope = 1 - 1 / Math.hypot(sx, 1, sz);
      const wood = Math.max(smoothstep(250, 450, h), smoothstep(0.03, 0.14, slope)) * (1 - 0.8 * smoothstep(0.45, 0.65, slope));
      mask[row * N + col] = Math.round(255 * Math.max(PLAIN, wood));
    }
  }
  // 2) 地圖上標的樹林、公園、農田、水…
  const byClass = new Map();
  for (const a of tile.areas ?? []) {
    const name = cfg.areaClasses[a.cls];
    if (!byClass.has(name)) byClass.set(name, []);
    byClass.get(name).push(a);
  }
  for (const [name, chance] of GROWS) for (const a of byClass.get(name) ?? []) fill(mask, a.rings, Math.round(chance * 255));
  // 3) 挖掉馬路、鐵軌、水、房子
  for (const b of tile.buildings) {
    if (b.removed) continue;
    fill(mask, [{ p: b.p }], 0);
    clearLine(mask, b.p, 3, true);
  }
  for (const r of tile.roads) {
    if (r.layer === TUBE && !r.exposed?.includes(1)) continue; // 隧道在地底下，上面照樣長樹
    const name = cfg.roadClasses[r.cls];
    clearLine(mask, r.p, r.width / 2 + (WIDE.has(name) ? 5.5 : 3.2));
  }
  for (const l of tile.lines ?? []) clearLine(mask, l.p, l.width / 2 + (cfg.lineClasses[l.cls].startsWith('rail:') ? 4 : 1.5));

  // 4) 種樹
  const { core } = cfg;
  const lists = Array.from({ length: CHUNKS * CHUNKS }, () => []);
  const cells = SIZE / STEP;
  let count = 0;
  for (let gz = 0; gz < cells; gz++) {
    for (let gx = 0; gx < cells; gx++) {
      const ix = i * cells + gx;
      const iz = j * cells + gz;
      const x = (gx + 0.12 + 0.76 * random(ix, iz, 1)) * STEP;
      const z = (gz + 0.12 + 0.76 * random(ix, iz, 2)) * STEP;
      const chance = mask[Math.floor(z / PX) * N + Math.floor(x / PX)];
      if (!chance || random(ix, iz, 3) * 255 >= chance) continue;
      const wx = x + i * SIZE;
      const wz = z + j * SIZE;
      if (wx > core.minX - 2 && wx < core.maxX + 2 && wz > core.minZ - 2 && wz < core.maxZ + 2) continue;
      lists[Math.floor(z / WOOD_CHUNK) * CHUNKS + Math.floor(x / WOOD_CHUNK)].push(x, z, ix, iz);
      count++;
    }
  }
  const start = new Uint32Array(CHUNKS * CHUNKS + 1);
  const position = new Float32Array(count * 3);
  const shape = new Uint8Array(count * 4);
  let n = 0;
  lists.forEach((list, k) => {
    for (let q = 0; q < list.length; q += 4) {
      const [x, z, ix, iz] = list.slice(q, q + 4);
      position[n * 3] = x;
      position[n * 3 + 1] = sample(x, z);
      position[n * 3 + 2] = z;
      for (let c = 0; c < 4; c++) shape[n * 4 + c] = Math.floor(random(ix, iz, 4 + c) * 256);
      n++;
    }
    start[k + 1] = n;
  });
  return { start, position, shape };
}
