// [北台灣] 在 node 裡跑遊戲的背景執行緒（src/world/region/regionWorker.js），只要每一格的牆（房子、護欄、橋墩、隧道）。
// 檢查車道的工具用（drivable.mjs、blocked.mjs）。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const NEAR = 80; // 旁邊格子的牆看多遠（和 RegionStreets 一樣）

/** 回傳 { walls(i, j)：這一格和旁邊一點點的牆，每個方塊 7 個數字（格子座標）、forget()：這一批做完，記憶體還回去 } */
export async function wallMaker(dir, man) {
  const nothing = new Proxy(() => nothing, { get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : nothing), set: () => true, apply: () => nothing });
  globalThis.OffscreenCanvas ??= class {
    getContext() {
      return nothing;
    }
  };
  const waiting = new Map();
  globalThis.fetch = async (url) => new Response(readFileSync(new URL(url)));
  globalThis.self = {
    postMessage: (m) => {
      waiting.get(`${m.i},${m.j}`)?.(m);
      waiting.delete(`${m.i},${m.j}`);
    },
  };
  await import('../../src/world/region/regionWorker.js');
  const ask = globalThis.self.onmessage;
  ask({ data: { ...man, type: 'init', only: 'walls', base: `${pathToFileURL(resolve(dir)).href}/`, facade: { columns: 4, rows: 4, bayWidth: 3 }, xinyi: null } });
  const have = new Set();
  for (let k = 0; k < man.tiles.length; k += 2) have.add(`${man.tiles[k]},${man.tiles[k + 1]}`);
  const done = new Map();
  const tile = (i, j) => {
    const key = `${i},${j}`;
    if (!have.has(key)) return null;
    if (!done.has(key)) {
      done.set(key, new Promise((ok, fail) => {
        waiting.set(key, (m) => (m.type === 'error' ? fail(new Error(`${key} ${m.error}`)) : ok(m.colliders)));
        ask({ data: { type: 'load', i, j } });
      }));
    }
    return done.get(key);
  };
  const { tile: size, core: c } = man;
  /** 信義區的地形在別的檔案裡，碰到信義區的格子不算 */
  const touchesCore = (i, j) => (i + 1) * size > c.minX && i * size < c.maxX && (j + 1) * size > c.minZ && j * size < c.maxZ;
  return {
    touchesCore,
    async walls(i, j) {
      const out = [];
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (touchesCore(i + di, j + dj)) continue;
          const b = await tile(i + di, j + dj);
          for (let k = 0; b && k < b.length; k += 7) {
            if (b[k + 3] < 0) continue; // 隧道的天花板
            const x = b[k] + di * size;
            const z = b[k + 1] + dj * size;
            if (x > -NEAR && x < size + NEAR && z > -NEAR && z < size + NEAR) out.push(x, z, b[k + 2], b[k + 3], b[k + 4], b[k + 5], b[k + 6]);
          }
        }
      }
      return new Float32Array(out);
    },
    forget: () => done.clear(),
  };
}
