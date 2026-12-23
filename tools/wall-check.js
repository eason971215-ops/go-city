/**
 * 開發用測試小工具（不會被打包進遊戲）：找「空氣牆」—— 大樓的碰撞方塊凸到大樓外面的地方。
 * 用法（開發伺服器開著時，在測試分頁 `?save=memory` 的主控台）：
 *   const w = await import('/tools/wall-check.js');
 *   const rings = w.loadRings();
 *   w.check(rings);   // 每個方塊四個角離最近的大樓外牆多遠；列出凸出最多的
 */
export function loadRings() {
  // 用遊戲裡實際的外框：載入時有些大樓會往後推、讓開馬路，和 xinyi-map.json 不一樣
  const cells = new Map();
  for (const b of window.__GO_CITY__.world.map.buildings) {
    if (b.minH > 3) continue;
    const xs = b.ring.filter((_, i) => i % 2 === 0);
    const zs = b.ring.filter((_, i) => i % 2 === 1);
    const box = [Math.min(...xs) - 6, Math.min(...zs) - 6, Math.max(...xs) + 6, Math.max(...zs) + 6];
    for (let ix = Math.floor(box[0] / 32); ix <= Math.floor(box[2] / 32); ix++) {
      for (let iz = Math.floor(box[1] / 32); iz <= Math.floor(box[3] / 32); iz++) {
        const key = `${ix},${iz}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(b.ring);
      }
    }
  }
  return cells;
}

/** 點到最近一棟大樓的距離（在裡面 = 0） */
function outside(cells, x, z) {
  let best = 6;
  for (const ring of cells.get(`${Math.floor(x / 32)},${Math.floor(z / 32)}`) ?? []) {
    const n = ring.length;
    let inside = false;
    for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
      const [ax, az, bx, bz] = [ring[j], ring[j + 1], ring[i], ring[i + 1]];
      if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
      const l2 = (bx - ax) ** 2 + (bz - az) ** 2 || 1;
      const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / l2));
      best = Math.min(best, Math.hypot(x - ax - (bx - ax) * t, z - az - (bz - az) * t));
    }
    if (inside) return 0;
  }
  return best;
}

export function check(cells, limit = 0.5) {
  const list = [];
  let total = 0;
  for (const box of window.__GO_CITY__.world.collision.boxes) {
    if (box.tag !== 'building' || !box.obb || box.obb.halfWidth !== 0.3 || box.obb.halfLength === 0.3) continue; // 柱子不算
    total++;
    const o = box.obb;
    let worst = 0;
    let at = null;
    for (const [s, t] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const x = o.position.x + o.fx * o.halfLength * s + o.rx * o.halfWidth * t;
      const z = o.position.z + o.fz * o.halfLength * s + o.rz * o.halfWidth * t;
      const d = outside(cells, x, z);
      if (d > worst) [worst, at] = [d, [Math.round(x), Math.round(z)]];
    }
    if (worst > limit) list.push([+worst.toFixed(2), ...at]);
  }
  list.sort((a, b) => b[0] - a[0]);
  return { total, bad: list.length, over1m: list.filter((l) => l[0] > 1).length, worst: list.slice(0, 12) };
}
