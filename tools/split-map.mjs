// [分區載入] 把一整個地圖檔切成「核心資料」＋「1 公里一塊的建築資料」（只在地圖資料更新時執行）：
//   node tools/split-map.mjs data/xinyi-map.json public/data/xinyi
// 輸出：
//   manifest.json  有哪些小塊、每塊的範圍和大樓數量（遊戲先讀這個）
//   core.json      道路、地形高度、綠地、公車站、商家等（除了建築以外的全部）
//   b/<i>_<j>.json 這一格（1 公里 × 1 公里）裡的建築（照建築中心點分格）
// 每棟建築記下原本的順序（o），遊戲讀完會照原本的順序排回去，蓋出來的城市和切之前一模一樣。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const TILE = 1000; // 一格幾公尺

const inFile = resolve(process.argv[2] ?? 'data/xinyi-map.json');
const outDir = resolve(process.argv[3] ?? 'public/data/xinyi');
const map = JSON.parse(readFileSync(inFile, 'utf8'));

const tiles = new Map();
map.buildings.forEach((b, o) => {
  const ring = b.ring;
  const n = ring.length / 2;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    cx += ring[i * 2] / n;
    cz += ring[i * 2 + 1] / n;
  }
  const i = Math.floor(cx / TILE);
  const j = Math.floor(cz / TILE);
  const key = `${i}_${j}`;
  let tile = tiles.get(key);
  if (!tile) {
    tile = { i, j, buildings: [] };
    tiles.set(key, tile);
  }
  tile.buildings.push({ o, ...b });
});

rmSync(outDir, { recursive: true, force: true });
mkdirSync(join(outDir, 'b'), { recursive: true });

const { buildings, ...core } = map;
writeFileSync(join(outDir, 'core.json'), JSON.stringify(core));
let total = 0;
const list = [];
for (const [key, tile] of [...tiles].sort()) {
  const file = `b/${key}.json`;
  const json = JSON.stringify(tile.buildings);
  writeFileSync(join(outDir, file), json);
  total += json.length;
  list.push({ key, i: tile.i, j: tile.j, file, count: tile.buildings.length, bytes: json.length });
}
const manifest = { version: map.version, name: map.name, tile: TILE, buildings: buildings.length, core: 'core.json', tiles: list };
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 1));
console.log(`核心資料 ${(JSON.stringify(core).length / 1048576).toFixed(2)} MB；建築 ${buildings.length} 棟分成 ${list.length} 格，共 ${(total / 1048576).toFixed(2)} MB`);
console.log(`最大的一格 ${Math.max(...list.map((t) => t.count))} 棟；輸出到 ${outDir}`);
