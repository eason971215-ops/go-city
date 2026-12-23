import { clamp } from '../../utils/math.js';

/**
 * 真實地圖資料（由 tools/build-map.mjs 從 OpenStreetMap 與地形高度圖整理出來）。
 * 座標單位是公尺：x 往東、z 往南，原點在地圖範圍的中央。
 */
export async function loadMapData(url, { onProgress = null } = {}) {
  if (!url.endsWith('.json')) return loadTiledMap(url, { onProgress }); // [分區載入] 資料夾：manifest＋小塊
  const response = await fetch(url);
  if (!response.ok) throw new Error(`讀不到地圖資料（${response.status}）：${url}`);
  const map = await response.json();
  return new MapData(map);
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`讀不到地圖資料（${response.status}）：${url}`);
  return response.json();
}

/**
 * [分區載入] 讀切好的地圖：manifest.json → core.json（道路、地形…）＋每一格的建築（同時下載，離中心近的先）。
 * 讀完照原本的順序排回去，和一整個檔案讀進來的結果一樣。onProgress(已完成, 總共)。
 * manifest.tiles 留在 map.tiles 裡：之後可以只載入玩家附近的格子（下一步）。
 */
async function loadTiledMap(dir, { onProgress }) {
  const base = dir.endsWith('/') ? dir : `${dir}/`;
  const manifest = await fetchJson(`${base}manifest.json`);
  const tiles = [...manifest.tiles].sort((a, b) => Math.hypot(a.i + 0.5, a.j + 0.5) - Math.hypot(b.i + 0.5, b.j + 0.5));
  const total = tiles.length + 1;
  let done = 0;
  const tick = (value) => {
    done++;
    onProgress?.(done, total);
    return value;
  };
  const [core, ...parts] = await Promise.all([
    fetchJson(`${base}${manifest.core}`).then(tick),
    ...tiles.map((t) => fetchJson(`${base}${t.file}`).then(tick)),
  ]);
  const buildings = new Array(manifest.buildings);
  for (const part of parts) {
    for (const b of part) {
      const { o, ...rest } = b;
      buildings[o] = rest;
    }
  }
  const map = new MapData({ ...core, buildings: buildings.filter(Boolean) });
  map.tiles = { size: manifest.tile, list: manifest.tiles };
  return map;
}

export const NODE_SIGNAL = 1;
export const NODE_CROSSING = 2;

export class MapData {
  constructor(raw) {
    Object.assign(this, raw);
    // 地形高度：base64 → Int16（公寸）→ 公尺
    const h = raw.height;
    const binary = atob(h.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const values = new Int16Array(bytes.buffer);
    this.heights = new Float32Array(values.length);
    for (let i = 0; i < values.length; i++) this.heights[i] = values[i] * h.scale;
    this.heightGrid = { x0: h.x0, z0: h.z0, cell: h.cell, cols: h.cols, rows: h.rows };
    delete this.height;
  }

  /** 真實地形高度（雙線性內插；超出範圍時用最近的邊緣） */
  terrainHeight(x, z) {
    const { x0, z0, cell, cols, rows } = this.heightGrid;
    const fx = clamp((x - x0) / cell, 0, cols - 1.001);
    const fz = clamp((z - z0) / cell, 0, rows - 1.001);
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const h = this.heights;
    const a = h[iz * cols + ix];
    const b = h[iz * cols + ix + 1];
    const c = h[(iz + 1) * cols + ix];
    const d = h[(iz + 1) * cols + ix + 1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  }

  /** 離地形資料範圍多遠（在範圍裡面是 0 或負數） */
  outsideTerrain(x, z) {
    const { x0, z0, cell, cols, rows } = this.heightGrid;
    const x1 = x0 + (cols - 1) * cell;
    const z1 = z0 + (rows - 1) * cell;
    const dx = Math.max(x0 - x, 0, x - x1);
    const dz = Math.max(z0 - z, 0, z - z1);
    if (dx === 0 && dz === 0) return -Math.min(x - x0, x1 - x, z - z0, z1 - z);
    return Math.hypot(dx, dz);
  }

  roadNode(i) {
    const n = this.roadNodes;
    return { x: n[i * 3], z: n[i * 3 + 1], flags: n[i * 3 + 2] };
  }
}
