// [北台灣街道] 解開的一格地圖 → 算街道用的樣子。背景執行緒（streetWorker.js）和檢查工具（tools/north/drivable.mjs）共用。
import { parseTile } from './tileFormat.js';
import { blendToCore, makeSampler, realGround, settleDecks } from './regionHeights.js';
import { roundBends } from './roadShape.js';
import { clearTileBuildings } from './streetWindow.js';
import { prepareTunnels } from './tunnelShape.js';

/** 紅綠燈、斑馬線的位置不能動（用位置和路的點對在一起） */
function fixedPoints(lists) {
  if (!lists) return null;
  const set = new Set();
  for (const list of [lists[0], lists[1]]) for (let k = 0; k < list.length; k += 2) set.add(list[k] * 65536 + list[k + 1]);
  return (x, z) => set.has(Math.round(x * 10) * 65536 + Math.round(z * 10));
}

/** bytes：解壓縮過的格子檔；points：readStreetPoints 的結果；cfg：{ heightOffset, tile, core, xinyi, roadClasses, … } */
export function prepareStreetTile(bytes, i, j, cfg, points) {
  const t = parseTile(bytes, cfg.heightOffset);
  // 和 regionWorker.js 一樣的步驟：彎路修圓、高度接到信義區、橋降到地面、房子讓開馬路
  roundBends(t, fixedPoints(points(i, j)));
  blendToCore(t.heights, t.grid, i, j, cfg);
  const sample = makeSampler(t.heights, t.grid, cfg.tile / (t.grid - 1));
  settleDecks(t, sample);
  clearTileBuildings(t, cfg.roadClasses, sample);
  t.holes = prepareTunnels(t.roads, realGround(sample, i, j, cfg)).holes; // 隧道的引道：地面挖開的地方
  return t;
}
