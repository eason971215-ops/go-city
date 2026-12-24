// [北台灣] 遊戲裡真正的地面高度：信義區裡面用信義區自己的地形，外圍 150 公尺慢慢接過去
//（和遊戲的 src/world/region/regionHeights.js blendToCore 一樣）。隧道、地下道的路面高度要用這個算，洞口才會對齊。
import { smoothstep, xinyiHeight } from '../../src/world/region/regionHeights.js';

const BAND = 150;
const HALF = 3000; // 信義區的地形：6 公里見方、每格 12.5 公尺（見 XinyiWorld.js）
const SEGMENTS = 480;

/** grid：{ h, cols, rows, x0, z0, cell }（整個北台灣的地形點）；mapHeight：core.json 的 height；core：信義區的範圍 */
export function runtimeGround({ grid, mapHeight, core }) {
  const { cols, rows, x0, z0, cell, h } = grid;
  const xinyi = { half: HALF, cell: (HALF * 2) / SEGMENTS, segments: SEGMENTS, heights: coreTerrain(mapHeight) };
  const inCore = (x, z) => x > core.minX && x < core.maxX && z > core.minZ && z < core.maxZ;
  // 信義區和外圍的地形點
  const near = new Map();
  for (let gz = Math.floor((core.minZ - BAND - z0) / cell); gz <= Math.ceil((core.maxZ + BAND - z0) / cell); gz++) {
    for (let gx = Math.floor((core.minX - BAND - x0) / cell); gx <= Math.ceil((core.maxX + BAND - x0) / cell); gx++) {
      const x = x0 + gx * cell;
      const z = z0 + gz * cell;
      const d = Math.hypot(Math.max(core.minX - x, 0, x - core.maxX), Math.max(core.minZ - z, 0, z - core.maxZ));
      if (d >= BAND) continue;
      const k = gz * cols + gx;
      const base = xinyiHeight(xinyi, x, z);
      near.set(k, base + (h[k] - base) * smoothstep(0, BAND, d));
    }
  }
  const at = (k) => near.get(k) ?? h[k];
  const lo = { x: core.minX - BAND - cell, z: core.minZ - BAND - cell };
  const hi = { x: core.maxX + BAND + cell, z: core.maxZ + BAND + cell };
  return (x, z) => {
    if (inCore(x, z)) return xinyiHeight(xinyi, x, z);
    const gx = Math.min(cols - 1.001, Math.max(0, (x - x0) / cell));
    const gz = Math.min(rows - 1.001, Math.max(0, (z - z0) / cell));
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const k = iz * cols + ix;
    const close = x > lo.x && x < hi.x && z > lo.z && z < hi.z;
    const a = close ? at(k) : h[k];
    const b = close ? at(k + 1) : h[k + 1];
    const c = close ? at(k + cols) : h[k + cols];
    if (fx + fz <= 1) return a + (b - a) * fx + (c - a) * fz;
    const d = close ? at(k + cols + 1) : h[k + cols + 1];
    return d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
  };
}

/** 信義區的地形網格（每 12.5 公尺一點；和 Terrain.build 一樣從地圖檔的高度內插） */
function coreTerrain({ data, scale, x0, z0, cell, cols, rows }) {
  const bytes = Buffer.from(data, 'base64');
  const values = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  const at = (x, z) => {
    const fx = Math.min(cols - 1.001, Math.max(0, (x - x0) / cell));
    const fz = Math.min(rows - 1.001, Math.max(0, (z - z0) / cell));
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const k = iz * cols + ix;
    return ((values[k] * (1 - tx) + values[k + 1] * tx) * (1 - tz) + (values[k + cols] * (1 - tx) + values[k + cols + 1] * tx) * tz) * scale;
  };
  const n = SEGMENTS + 1;
  const step = (HALF * 2) / SEGMENTS;
  const out = new Float32Array(n * n);
  for (let gz = 0; gz < n; gz++) for (let gx = 0; gx < n; gx++) out[gz * n + gx] = at(-HALF + gx * step, -HALF + gz * step);
  return out;
}
