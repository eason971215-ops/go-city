import { skipRoad } from './RoadGraph.js';

/**
 * [北台灣] 信義區的路（OpenStreetMap 整條路一起下載）有的伸到範圍外好幾公里，和北台灣的格子畫的路疊在一起。
 * 切在範圍的邊界上：裡面的歸信義區、外面的歸北台灣。tools/north/build-tiles.mjs 也切在同一個地方，兩邊剛好接起來。
 *
 * 直接改 map.roads、map.roadNodes。切口的節點編號放在 map.edgeNodes（後面還有路，不是死路），
 * 匝道、隧道的引道接到地面道路的節點放在 map.rampNodes。
 * takes：信義區自己畫的路，有一段變成隧道的引道（manifest.json 的 coreTakes，[頭 x, z, 尾 x, z]）：那一段拿掉，兩頭當作切口。
 * ramps：北台灣的格子畫的地下道，兩頭在哪裡（coreRamps，[x, z, …]）。停車場的車道之類沒有畫的不算。
 * 沒有北台灣地圖時不要呼叫（路照原本的伸出去）。
 */
export function cutRoadsAtBounds(map, { takes = [], ramps = [] } = {}) {
  const b = map.bounds;
  const N = map.roadNodes;
  const inside = (x, z) => x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ;
  const cutNodes = new Map(); // 位置（公寸）→ 節點編號
  map.edgeNodes = new Set();
  const cutAt = (x, z) => {
    const key = Math.round(x * 10) * 200003 + Math.round(z * 10);
    let id = cutNodes.get(key);
    if (id === undefined) {
      id = N.length / 3;
      N.push(x, z, 0);
      cutNodes.set(key, id);
      map.edgeNodes.add(id);
    }
    return id;
  };

  /** 這一段的開頭：切口離第一個點不到 1 公尺，就把那個點當切口（不然多出來的一小段太短、沒有車道）；剛好壓在邊界上的點也是切口 */
  const moves = [];
  const closeCut = (ids) => {
    if (ids.length < 2) return;
    const at = (id) => [N[id * 3], N[id * 3 + 1]];
    const [x, z] = at(ids[0]);
    if (map.edgeNodes.has(ids[0])) {
      const [px, pz] = at(ids[1]);
      if (Math.hypot(px - x, pz - z) >= 1) return;
      ids.shift();
      map.edgeNodes.add(ids[0]);
      moves.push([ids[0], x, z]);
    } else if (!inside(x, z)) map.edgeNodes.add(ids[0]);
  };

  const roads = [];
  let cuts = 0;
  let dropped = 0;
  for (const road of map.roads) {
    const { nodes } = road;
    if (nodes.every((id) => inside(N[id * 3], N[id * 3 + 1]))) {
      roads.push(road);
      continue;
    }
    const runs = [];
    let run = null;
    const add = (id0, id1) => {
      if (run && run[run.length - 1] === id0) run.push(id1);
      else runs.push((run = [id0, id1]));
    };
    for (let k = 1; k < nodes.length; k++) {
      const ax = N[nodes[k - 1] * 3];
      const az = N[nodes[k - 1] * 3 + 1];
      const dx = N[nodes[k] * 3] - ax;
      const dz = N[nodes[k] * 3 + 1] - az;
      const ts = [];
      for (const x of [b.minX, b.maxX]) {
        const t = dx !== 0 ? (x - ax) / dx : -1;
        const z = az + dz * t;
        if (t > 0 && t < 1 && z >= b.minZ && z <= b.maxZ) ts.push(t);
      }
      for (const z of [b.minZ, b.maxZ]) {
        const t = dz !== 0 ? (z - az) / dz : -1;
        const x = ax + dx * t;
        if (t > 0 && t < 1 && x >= b.minX && x <= b.maxX) ts.push(t);
      }
      ts.sort((p, q) => p - q);
      let t0 = 0;
      let id0 = nodes[k - 1];
      for (let q = 0; q <= ts.length; q++) {
        const t1 = q < ts.length ? ts[q] : 1;
        const id1 = q < ts.length ? cutAt(ax + dx * t1, az + dz * t1) : nodes[k];
        const mid = (t0 + t1) / 2;
        if (id1 !== id0 && inside(ax + dx * mid, az + dz * mid)) add(id0, id1);
        else if (id1 !== id0) run = null;
        t0 = t1;
        id0 = id1;
      }
    }
    for (const ids of runs) {
      closeCut(ids);
      closeCut(ids.reverse());
      ids.reverse();
    }
    if (!runs.length) dropped++;
    else cuts++;
    for (const ids of runs) if (ids.length > 1) roads.push({ ...road, nodes: ids });
  }
  for (const [id, x, z] of moves) [N[id * 3], N[id * 3 + 1]] = [x, z]; // 挪到邊界上，兩邊的路面才會接起來
  map.roads = roads;
  const joints = takes.flatMap((take) => takeOut(map, take));

  // 高架道路的匝道降到地面、接到信義區的路上的地方（匝道由北台灣的格子畫）：那裡要有路口，車子才能上下匝道
  const ground = new Set();
  for (const road of roads) if (!skipRoad(road)) for (const id of road.nodes) ground.add(id);
  map.rampNodes = new Set(joints);
  for (const road of roads) {
    if (!skipRoad(road)) continue;
    const sunken = road.layer < 0 || /地下道/.test(road.name);
    for (const id of road.nodes) {
      if (!ground.has(id) || map.edgeNodes.has(id)) continue;
      if (sunken && !ramps.some((v, k) => k % 2 === 0 && Math.hypot(v - N[id * 3], ramps[k + 1] - N[id * 3 + 1]) < 0.6)) continue;
      map.rampNodes.add(id);
    }
  }
  // 隧道本身沒有放在信義區的地圖檔裡（信義快速道路的象山隧道）：照北台灣畫的隧道的兩頭找
  for (const id of ground) {
    if (map.edgeNodes.has(id) || map.rampNodes.has(id)) continue;
    const x = N[id * 3];
    const z = N[id * 3 + 1];
    if (ramps.some((v, k) => k % 2 === 0 && Math.abs(v - x) < 0.6 && Math.abs(ramps[k + 1] - z) < 0.6)) map.rampNodes.add(id);
  }
  return { cuts, dropped, taken: joints.length / 2, edges: map.edgeNodes.size, ramps: map.rampNodes.size };
}

const REACH = 1; // take 的兩頭離路中線最多幾公尺

/** 把 take 那一段從原本的路上拿掉：路切成前後兩段。回傳兩個切口的節點（接到引道的地方）；找不到那條路回傳 [] */
function takeOut(map, [x0, z0, x1, z1]) {
  const N = map.roadNodes;
  /** 折線上離 (x, z) 最近的地方：[第幾段, 0～1, 距離] */
  const nearest = (nodes, x, z) => {
    let best = [0, 0, Infinity];
    for (let k = 0; k + 1 < nodes.length; k++) {
      const ax = N[nodes[k] * 3];
      const az = N[nodes[k] * 3 + 1];
      const dx = N[nodes[k + 1] * 3] - ax;
      const dz = N[nodes[k + 1] * 3 + 1] - az;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      const d = Math.hypot(ax + dx * t - x, az + dz * t - z);
      if (d < best[2]) best = [k, t, d];
    }
    return best;
  };
  let pick = null;
  for (const road of map.roads) {
    if (skipRoad(road)) continue;
    const a = nearest(road.nodes, x0, z0);
    if (a[2] > REACH) continue;
    const b = nearest(road.nodes, x1, z1);
    if (b[2] > REACH || (pick && pick.d <= a[2] + b[2])) continue;
    pick = { road, a, b, d: a[2] + b[2] };
  }
  if (!pick) return [];
  const { road } = pick;
  const { nodes } = road;
  const [from, to] = pick.a[0] + pick.a[1] <= pick.b[0] + pick.b[1] ? [pick.a, pick.b] : [pick.b, pick.a];
  const nodeAt = ([k, t]) => {
    const length = Math.hypot(N[nodes[k + 1] * 3] - N[nodes[k] * 3], N[nodes[k + 1] * 3 + 1] - N[nodes[k] * 3 + 1]);
    if (t * length < 0.4) return [k, nodes[k]];
    if ((1 - t) * length < 0.4) return [k + 1, nodes[k + 1]];
    const id = N.length / 3;
    N.push(N[nodes[k] * 3] + (N[nodes[k + 1] * 3] - N[nodes[k] * 3]) * t, N[nodes[k] * 3 + 1] + (N[nodes[k + 1] * 3 + 1] - N[nodes[k] * 3 + 1]) * t, 0);
    return [k + 1, id];
  };
  const [i0, id0] = nodeAt(from);
  const [i1, id1] = nodeAt(to);
  const before = nodes.slice(0, i0);
  if (before[before.length - 1] !== id0) before.push(id0);
  const after = nodes.slice(i1);
  if (after[0] !== id1) after.unshift(id1);
  const rest = [];
  for (const ids of [before, after]) if (ids.length >= 2) rest.push({ ...road, nodes: ids });
  map.roads = map.roads.flatMap((r) => (r === road ? rest : [r]));
  return [id0, id1];
}
