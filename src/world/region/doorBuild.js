// [北台灣] 一格（1 公里）裡每一棟房子的大門開在哪一面牆（和信義區同一套規則，見 xinyi/doorSpot.js）。
// 在背景執行緒（streetWorker.js）裡算；門的模型、走進去由 RegionDoors.js 處理。
import { doorWidth, findDoor, ringArea, roadIndex } from '../xinyi/doorSpot.js';
import { ON_GROUND, WALK_CLEAR } from './lowDecks.js';

const SIZE = 1000;
const MIN_AREA = 20; // 比這小的（電話亭、水塔）沒有門
export const DOOR_STRIDE = 9; // 每扇門幾個數字：x, y, z（格子座標）, 朝外的方向 x, z, 門寬, 佔地面積, 房子多高, 幾層樓

/** 用房子的位置（全部地圖的半公尺）當編號：每次載入都一樣，也不會和信義區（OpenStreetMap 的編號）重複 */
export const doorId = (x, z) => 1e12 + (Math.round(x * 2) + 400000) * 1e6 + (Math.round(z * 2) + 400000);

/** 路燈、行道樹：門口不要剛好開在它們前面 */
class Posts {
  constructor(lamps, trees) {
    this.cells = new Map();
    for (let k = 0; k < lamps.length; k += 5) if (lamps[k + 4] !== 2) this._add(lamps[k], lamps[k + 2], 0.18);
    for (let k = 0; k < trees.length; k += 5) this._add(trees[k], trees[k + 2], 0.3 * trees[k + 4]);
  }

  _add(x, z, r) {
    const key = Math.floor(x / 4) * 100003 + Math.floor(z / 4);
    const list = this.cells.get(key);
    if (list) list.push(x, z, r);
    else this.cells.set(key, [x, z, r]);
  }

  hit(x, z, radius) {
    for (let gx = Math.floor((x - 1) / 4); gx <= Math.floor((x + 1) / 4); gx++) {
      for (let gz = Math.floor((z - 1) / 4); gz <= Math.floor((z + 1) / 4); gz++) {
        const list = this.cells.get(gx * 100003 + gz);
        if (!list) continue;
        for (let k = 0; k < list.length; k += 3) if (Math.hypot(list[k] - x, list[k + 1] - z) < radius + list[k + 2]) return true;
      }
    }
    return false;
  }
}

export function findDoors({ i, j, map, graph, footprints, surface, sample, walls, low, holes, lamps, trees, uses }) {
  const t0 = performance.now();
  const posts = new Posts(lamps, trees);
  const nearestRoad = roadIndex(graph.edges, false);
  const blocked = (x, z, radius, y0, y1) =>
    (walls ? walls.hit(x, z, radius, y0, y1) : footprints.blocked(x, z, radius)) || posts.hit(x, z, radius) || low.covers(x, z, WALK_CLEAR, 0.4, ON_GROUND) || holes.has(x, z, 0.5);
  const num = [];
  const use = [];
  const ids = [];
  const names = []; // [第幾扇門, 名字]（公家機關、學校、醫院…）
  let skipped = 0;
  for (const b of map.buildings) {
    const own = b.mine;
    if (!own?.use || own.mh >= 3 || own.removed) continue;
    const { ring } = b;
    const area = ringArea(ring);
    if (area < MIN_AREA) continue;
    const n = ring.length / 2;
    let ground = 0;
    let lowest = Infinity;
    let cx = 0;
    let cz = 0;
    for (let k = 0; k < n; k++) {
      const h = sample(ring[k * 2], ring[k * 2 + 1]);
      ground += h / n;
      lowest = Math.min(lowest, h);
      cx += ring[k * 2] / n;
      cz += ring[k * 2 + 1] / n;
    }
    const kind = uses[own.use - 1];
    const best = findDoor(b, ring, { wanted: doorWidth(kind, area), top: ground + own.h, lowest, heightAt: sample, surface, footprints, blocked, nearestRoad });
    if (!best) {
      skipped++;
      continue;
    }
    if (own.label) names.push([use.length, own.label]);
    num.push(best.px, best.y, best.pz, best.nx, best.nz, best.width, area, own.h, Math.max(1, own.levels || Math.round((own.h - own.mh) / 3.2)));
    use.push(own.use - 1);
    ids.push(doorId(i * SIZE + cx, j * SIZE + cz));
  }
  return { count: use.length, skipped, num: new Float32Array(num), use: new Uint8Array(use), ids: new Float64Array(ids), names, ms: performance.now() - t0 };
}
