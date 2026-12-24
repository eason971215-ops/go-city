// [北台灣] 地形高度：兩個背景執行緒（地形、街道）用同一套算法，路面、腳底、車輪才會對齊。
import { isSunken } from './tunnelShape.js';

const BAND = 150; // 信義區外圍這麼寬的範圍，地形慢慢接到信義區的高度
export const SEA_LEVEL = -1.5; // 海面的高度（公尺；海底在更下面）

export const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 信義區原本的地形（和 Terrain.sampleHeight 一樣的算法）；t：{ half, cell, segments, heights } */
export function xinyiHeight(t, x, z) {
  if (!t) return 0;
  const gx = (x + t.half) / t.cell;
  const gz = (z + t.half) / t.cell;
  if (gx < 0 || gz < 0 || gx >= t.segments || gz >= t.segments) return 0;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const row = t.segments + 1;
  const h = t.heights;
  const a = h[iz * row + ix];
  const b = h[(iz + 1) * row + ix];
  const c = h[(iz + 1) * row + ix + 1];
  const d = h[iz * row + ix + 1];
  if (fx + fz <= 1) return a + (d - a) * fx + (b - a) * fz;
  return c + (b - c) * (1 - fx) + (d - c) * (1 - fz);
}

/** 靠近信義區的格子：地形慢慢接到信義區原本的高度（直接改 heights） */
export function blendToCore(heights, grid, i, j, cfg) {
  const size = cfg.tile;
  const cell = size / (grid - 1);
  const ox = i * size;
  const oz = j * size;
  const c = cfg.core;
  const gapX = Math.max(c.minX - (ox + size), 0, ox - c.maxX);
  const gapZ = Math.max(c.minZ - (oz + size), 0, oz - c.maxZ);
  if (Math.hypot(gapX, gapZ) >= BAND) return;
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const x = ox + gx * cell;
      const z = oz + gz * cell;
      const d = Math.hypot(Math.max(c.minX - x, 0, x - c.maxX), Math.max(c.minZ - z, 0, z - c.maxZ));
      if (d >= BAND) continue;
      const t = smoothstep(0, BAND, d);
      const k = gz * grid + gx;
      const xh = xinyiHeight(cfg.xinyi, x, z);
      heights[k] = xh + (heights[k] - xh) * t;
    }
  }
}

/**
 * 橋降到地面的地方（引道、和地面的路接起來的那一頭）：地圖資料裡最低比地面高 0.15 公尺，
 * 街道的路面只比地面高 0.04 公尺，慢慢降下來，開過去才不會有一階（橋面畫在 deck + 0.05）
 */
export function settleDecks(tile, sample) {
  for (const r of tile.roads) {
    if (!r.bridge || isSunken(r)) continue;
    for (let k = 0; k < r.deck.length; k++) {
      const lift = r.deck[k] - sample(r.p[k * 2], r.p[k * 2 + 1]);
      if (lift < 1.2) r.deck[k] -= 0.16 * (1 - smoothstep(0.15, 1.2, lift));
    }
  }
}

/** 第 i、j 格的地面高度（格子裡的座標）：落在信義區裡面的用信義區自己的地形（隧道的引道、洞口才會貼著看得到的地面） */
export function realGround(sample, i, j, cfg) {
  const ox = i * cfg.tile;
  const oz = j * cfg.tile;
  const c = cfg.core;
  if (ox > c.maxX + 60 || ox + cfg.tile < c.minX - 60 || oz > c.maxZ + 60 || oz + cfg.tile < c.minZ - 60) return sample;
  return (x, z) => (x + ox > c.minX && x + ox < c.maxX && z + oz > c.minZ && z + oz < c.maxZ ? xinyiHeight(cfg.xinyi, x + ox, z + oz) : sample(x, z));
}

/** 格子裡某一點的高度（和地形網格同樣的三角形切法：腳底、車輪、路面都貼著看到的地面） */
export function makeSampler(heights, grid, cell) {
  const last = grid - 1;
  return (x, z) => {
    const gx = Math.min(last - 1e-6, Math.max(0, x / cell));
    const gz = Math.min(last - 1e-6, Math.max(0, z / cell));
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const a = heights[iz * grid + ix];
    const b = heights[(iz + 1) * grid + ix];
    const c = heights[(iz + 1) * grid + ix + 1];
    const d = heights[iz * grid + ix + 1];
    if (fx + fz <= 1) return a + (d - a) * fx + (b - a) * fz;
    return c + (b - c) * (1 - fx) + (d - c) * (1 - fz);
  };
}
