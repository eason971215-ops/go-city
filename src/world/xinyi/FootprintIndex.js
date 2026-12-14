/**
 * 建築佔地的索引：快速回答「這一點在不在建築裡（或離牆太近）」，
 * 種行道樹、放路燈、找出生點時用來避開建築。
 */
export class FootprintIndex {
  constructor(buildings, cellSize = 32) {
    this.cellSize = cellSize;
    this.cells = new Map();
    for (const b of buildings) {
      if (b.minH > 3) continue; // 懸空的部分（例如大樓頂端）不影響地面
      const ring = b.ring;
      let minX = Infinity;
      let minZ = Infinity;
      let maxX = -Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < ring.length; i += 2) {
        minX = Math.min(minX, ring[i]);
        maxX = Math.max(maxX, ring[i]);
        minZ = Math.min(minZ, ring[i + 1]);
        maxZ = Math.max(maxZ, ring[i + 1]);
      }
      const entry = { ring, minX, minZ, maxX, maxZ, building: b };
      for (let ix = Math.floor(minX / cellSize); ix <= Math.floor(maxX / cellSize); ix++) {
        for (let iz = Math.floor(minZ / cellSize); iz <= Math.floor(maxZ / cellSize); iz++) {
          const key = ix * 100000 + iz;
          if (!this.cells.has(key)) this.cells.set(key, []);
          this.cells.get(key).push(entry);
        }
      }
    }
  }

  /** (x, z) 在建築裡面，或離建築外牆不到 margin 公尺 */
  blocked(x, z, margin = 0) {
    const size = this.cellSize;
    const seen = new Set();
    for (let ix = Math.floor((x - margin) / size); ix <= Math.floor((x + margin) / size); ix++) {
      for (let iz = Math.floor((z - margin) / size); iz <= Math.floor((z + margin) / size); iz++) {
        for (const entry of this.cells.get(ix * 100000 + iz) ?? []) {
          if (seen.has(entry)) continue;
          seen.add(entry);
          if (x < entry.minX - margin || x > entry.maxX + margin || z < entry.minZ - margin || z > entry.maxZ + margin) continue;
          if (insideRing(entry.ring, x, z)) return true;
          if (margin > 0 && distanceToRing(entry.ring, x, z) < margin) return true;
        }
      }
    }
    return false;
  }

  /** 包含 (x, z) 的建築（沒有就回傳 null） */
  buildingAt(x, z) {
    const size = this.cellSize;
    for (const entry of this.cells.get(Math.floor(x / size) * 100000 + Math.floor(z / size)) ?? []) {
      if (x < entry.minX || x > entry.maxX || z < entry.minZ || z > entry.maxZ) continue;
      if (insideRing(entry.ring, x, z)) return entry.building;
    }
    return null;
  }
}

export function insideRing(ring, x, z) {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = ring[i * 2];
    const az = ring[i * 2 + 1];
    const bx = ring[j * 2];
    const bz = ring[j * 2 + 1];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

function distanceToRing(ring, x, z) {
  let best = Infinity;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = ring[j * 2];
    const az = ring[j * 2 + 1];
    const dx = ring[i * 2] - ax;
    const dz = ring[i * 2 + 1] - az;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
    best = Math.min(best, Math.hypot(ax + dx * t - x, az + dz * t - z));
  }
  return best;
}
