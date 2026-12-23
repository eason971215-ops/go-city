/**
 * [建築] 補上「只有二樓以上」的建築。
 *
 * 地圖資料裡很多大樓是用「建築部件」畫的：外框（整棟的範圍，不畫出來）＋幾個部件（各自的高度）。
 * 有些大樓只畫了上半部的部件（例如從 12 樓開始的退縮樓層），下面幾層沒有人畫，
 * 遊戲裡就變成一樓空空的、建築浮在半空中。
 *
 * 這裡找出「底下沒有任何東西撐著」的部件，如果它在某棟大樓的外框裡面（或本身是住宅、辦公大樓），就讓它從地面蓋起來。
 * 真的懸空的東西不動：捷運高架車站、天橋、雨棚（它們不在外框裡，或是本來就是交通建築）。
 */

const KEEP_FLOATING = new Set(['train_station', 'transportation', 'bridge', 'roof', 'carport', 'canopy']);
// 住宅、辦公這類一定是從地面蓋起來的：就算地圖沒畫外框也補到地面（類型寫「yes」的可能是天橋、雨棚，不動）
const ALWAYS_GROUNDED = new Set(['apartments', 'residential', 'house', 'dormitory', 'office', 'commercial', 'hotel', 'industrial', 'hospital', 'school']);

function inside(px, pz, ring) {
  let c = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2];
    const zi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const zj = ring[j * 2 + 1];
    if (zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

function bounds(ring) {
  const bb = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < ring.length; i += 2) {
    bb[0] = Math.min(bb[0], ring[i]);
    bb[1] = Math.min(bb[1], ring[i + 1]);
    bb[2] = Math.max(bb[2], ring[i]);
    bb[3] = Math.max(bb[3], ring[i + 1]);
  }
  return bb;
}

/** 部件裡面的幾個取樣點：中心，以及中心往每個角落走 1/3 的地方 */
function samplePoints(ring) {
  const n = ring.length / 2;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    cx += ring[i * 2] / n;
    cz += ring[i * 2 + 1] / n;
  }
  const points = [[cx, cz]];
  const step = Math.max(1, Math.floor(n / 6));
  for (let i = 0; i < n; i += step) points.push([(ring[i * 2] + cx * 2) / 3, (ring[i * 2 + 1] + cz * 2) / 3]);
  return points;
}

/**
 * 把底下沒有東西撐著、又在大樓外框裡的部件改成從地面蓋起（minH = 0）。回傳改了幾個。
 * 要在 clearBuildingsFromRoads 之前呼叫：補到地面的部件如果壓到馬路，會跟一般建築一樣被往後推。
 */
export function groundFloatingParts(buildings) {
  const CELL = 40;
  const grid = new Map();
  const add = (b) => {
    b._fbb = bounds(b.ring);
    for (let i = Math.floor(b._fbb[0] / CELL); i <= Math.floor(b._fbb[2] / CELL); i++) {
      for (let j = Math.floor(b._fbb[1] / CELL); j <= Math.floor(b._fbb[3] / CELL); j++) {
        const k = i * 100003 + j;
        let list = grid.get(k);
        if (!list) grid.set(k, (list = []));
        list.push(b);
      }
    }
  };
  for (const b of buildings) add(b);
  const covering = (x, z, test) => {
    for (const o of grid.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)) ?? []) {
      if (x < o._fbb[0] || x > o._fbb[2] || z < o._fbb[1] || z > o._fbb[3]) continue;
      if (test(o) && inside(x, z, o.ring)) return true;
    }
    return false;
  };

  const changes = [];
  for (const b of buildings) {
    if (b.outline || !(b.minH > 0.5) || KEEP_FLOATING.has(b.kind)) continue;
    const points = samplePoints(b.ring);
    let supported = 0;
    let inOutline = 0;
    for (const [x, z] of points) {
      if (covering(x, z, (o) => o !== b && !o.outline && (o.minH || 0) < b.minH - 0.3)) supported++;
      if (covering(x, z, (o) => o.outline && !((o.minH || 0) > 0.5))) inOutline++;
    }
    // 一半以上的地方底下沒有東西，而且整個部件幾乎都在某棟大樓的外框裡
    if (supported / points.length < 0.5 && (inOutline / points.length >= 0.8 || ALWAYS_GROUNDED.has(b.kind))) changes.push(b);
  }
  // 最後才改（改的過程中不會影響其他部件的判斷）
  for (const b of changes) {
    // 樓層數跟著變多（例如原本是 12～25 樓的 13 層，補到地面變 25 層），窗戶才不會被拉長
    if (b.levels && b.h > b.minH) b.levels = Math.max(b.levels, Math.round((b.levels * b.h) / (b.h - b.minH)));
    b.minH = 0;
    b.grounded = true; // 記下來（檢查用）
  }
  for (const b of buildings) delete b._fbb;
  return changes.length;
}
