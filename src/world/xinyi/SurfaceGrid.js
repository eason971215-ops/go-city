/**
 * 可以站上去的「貼地平台」（人行道、分隔島）：用格子索引一堆凸四邊形，
 * 查詢某一點時只檢查那一格裡的四邊形，很快。
 * 高度 = 地形高度 + 平台高度（斜坡上的人行道也會跟著斜）。
 */
export class SurfaceGrid {
  constructor(heightAt, cellSize = 8) {
    this.heightAt = heightAt;
    this.cellSize = cellSize;
    this.cells = new Map();
    this.count = 0;
  }

  _key(ix, iz) {
    return (ix + 32768) * 65536 + (iz + 32768);
  }

  /** 加一個凸四邊形（或三角形：最後兩點相同也可以）；top：高出地形多少 */
  add(points, top) {
    const xs = points.map((p) => p[0]);
    const zs = points.map((p) => p[1]);
    const quad = { xs, zs, top };
    const size = this.cellSize;
    const minX = Math.floor(Math.min(...xs) / size);
    const maxX = Math.floor(Math.max(...xs) / size);
    const minZ = Math.floor(Math.min(...zs) / size);
    const maxZ = Math.floor(Math.max(...zs) / size);
    if (maxX - minX > 40 || maxZ - minZ > 40) return; // 異常的大面（資料錯誤）不收
    for (let ix = minX; ix <= maxX; ix++) {
      for (let iz = minZ; iz <= maxZ; iz++) {
        const key = this._key(ix, iz);
        let cell = this.cells.get(key);
        if (!cell) {
          cell = [];
          this.cells.set(key, cell);
        }
        cell.push(quad);
      }
    }
    this.count++;
  }

  /** (x, z) 這一點的平台高出地形多少；不在任何平台上回傳 -1 */
  topOffset(x, z) {
    const cell = this.cells.get(this._key(Math.floor(x / this.cellSize), Math.floor(z / this.cellSize)));
    if (!cell) return -1;
    let best = -1;
    for (const quad of cell) {
      if (quad.top > best && inside(quad, x, z)) best = quad.top;
    }
    return best;
  }

  /** 給碰撞系統用：不高於 maxTop 的平台頂面高度；沒有就回傳 -Infinity */
  surfaceAt(x, z, maxTop) {
    const offset = this.topOffset(x, z);
    if (offset < 0) return -Infinity;
    const y = this.heightAt(x, z) + offset;
    return y <= maxTop ? y : -Infinity;
  }
}

/** 點在凸多邊形裡面：每一邊的外積同號 */
function inside(quad, x, z) {
  const { xs, zs } = quad;
  const n = xs.length;
  let sign = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ex = xs[j] - xs[i];
    const ez = zs[j] - zs[i];
    if (ex === 0 && ez === 0) continue;
    const c = ex * (z - zs[i]) - ez * (x - xs[i]);
    if (c === 0) continue;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}
