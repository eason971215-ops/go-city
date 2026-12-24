/**
 * 建築不能蓋到馬路上。
 * OpenStreetMap 的道路寬度多半是估計值，建築輪廓常常和車道重疊，車子會被牆卡住。
 * 這裡把落在車道（加上 0.4 公尺路緣）裡的建築頂點，沿著道路的法線往外推；
 * 道路中心線整段穿過的低矮建築（資料錯誤或有頂的通道）整棟拿掉。
 */
const CELL = 24;
const MARGIN = 0.4; // 車道外再留的距離（路緣）
const THROUGH = 5; // 道路中心線在建築裡超過這麼長（公尺），算「穿過」

/**
 * [北台灣街道] edge.push：只把牆往外推，不會因為這條路穿過建築就把整棟拿掉（社區裡的小路、車道出入口）；
 * graph.through：同一條路加起來穿過這麼長（公尺）就拿掉（彎路切得很短，一小段一小段看不出來）；沒有就是一小段超過 THROUGH
 */
export function clearBuildingsFromRoads(buildings, graph) {
  const cells = new Map();
  const key = (x, z) => Math.floor(x / CELL) * 100003 + Math.floor(z / CELL);
  for (const e of graph.edges) {
    if (e.internal) continue;
    const line = e.line;
    const reach = e.half + MARGIN;
    for (let i = 0; i < line.count - 1; i++) {
      const ax = line.x[i];
      const az = line.z[i];
      const bx = line.x[i + 1];
      const bz = line.z[i + 1];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.01) continue;
      const seg = { ax, az, dx: (bx - ax) / len, dz: (bz - az) / len, len, reach, push: e.push === true, edge: e };
      const x0 = Math.floor((Math.min(ax, bx) - reach) / CELL);
      const x1 = Math.floor((Math.max(ax, bx) + reach) / CELL);
      const z0 = Math.floor((Math.min(az, bz) - reach) / CELL);
      const z1 = Math.floor((Math.max(az, bz) + reach) / CELL);
      for (let ix = x0; ix <= x1; ix++) {
        for (let iz = z0; iz <= z1; iz++) {
          const k = ix * 100003 + iz;
          let list = cells.get(k);
          if (!list) cells.set(k, (list = []));
          list.push(seg);
        }
      }
    }
  }

  let moved = 0;
  let removed = 0;
  for (const b of buildings) {
    if (b.minH > 3) continue; // 懸空的部分不影響地面
    const ring = b.ring;
    const n = ring.length / 2;
    if (n < 3) continue;
    // 1) 道路穿過建築：低矮建築整棟拿掉（高樓、建築的一部分不動）
    if (!b.part && !(b.h >= 60) && crossedByRoad(ring, cells, graph.through)) {
      b.removed = true;
      removed++;
      continue;
    }
    // 2) 頂點落在車道裡：推到路緣外
    for (let i = 0; i < n; i++) {
      let x = ring[i * 2];
      let z = ring[i * 2 + 1];
      let changed = false;
      for (let pass = 0; pass < 3; pass++) {
        let best = null;
        let depth = 0;
        let side = 1;
        for (const seg of cells.get(key(x, z)) ?? []) {
          const px = x - seg.ax;
          const pz = z - seg.az;
          const t = px * seg.dx + pz * seg.dz;
          if (t < -0.5 || t > seg.len + 0.5) continue;
          const lateral = -px * seg.dz + pz * seg.dx; // 道路右手邊為正
          const d = seg.reach - Math.abs(lateral);
          if (d > depth) {
            depth = d;
            best = seg;
            side = lateral >= 0 ? 1 : -1;
          }
        }
        if (!best) break;
        x += -best.dz * side * (depth + 0.02);
        z += best.dx * side * (depth + 0.02);
        changed = true;
      }
      if (changed) {
        ring[i * 2] = x;
        ring[i * 2 + 1] = z;
        moved++;
      }
    }
    // 推完之後只剩薄薄一片：拿掉
    if (!b.part && Math.abs(ringArea(ring)) < 8) {
      b.removed = true;
      removed++;
    }
  }
  return { moved, removed };
}

/** 有沒有道路中心線在建築裡走了超過 THROUGH 公尺；sum：同一條路加起來超過這麼多公尺 */
function crossedByRoad(ring, cells, sum = 0) {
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
  if (maxX - minX < 3 || maxZ - minZ < 3) return false;
  const seen = new Set();
  const total = new Map(); // 路 → 走了幾公尺
  for (let ix = Math.floor(minX / CELL); ix <= Math.floor(maxX / CELL); ix++) {
    for (let iz = Math.floor(minZ / CELL); iz <= Math.floor(maxZ / CELL); iz++) {
      for (const seg of cells.get(ix * 100003 + iz) ?? []) {
        if (seen.has(seg) || seg.push) continue;
        seen.add(seg);
        let inside = 0;
        if (sum) {
          const steps = Math.ceil(seg.len);
          for (let k = 0; k < steps; k++) {
            const t = ((k + 0.5) / steps) * seg.len;
            if (insideRing(seg.ax + seg.dx * t, seg.az + seg.dz * t, ring)) inside += seg.len / steps;
          }
          if (!inside) continue;
          inside += total.get(seg.edge) ?? 0;
          if (inside >= sum) return true;
          total.set(seg.edge, inside);
          continue;
        }
        for (let t = 0; t <= seg.len; t += 1) {
          const x = seg.ax + seg.dx * t;
          const z = seg.az + seg.dz * t;
          if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
          if (insideRing(x, z, ring) && ++inside >= THROUGH) return true;
        }
      }
    }
  }
  return false;
}

function insideRing(x, z, ring) {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2];
    const zi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const zj = ring[j * 2 + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function ringArea(ring) {
  let sum = 0;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) sum += ring[j * 2] * ring[i * 2 + 1] - ring[i * 2] * ring[j * 2 + 1];
  return sum / 2;
}
