/**
 * [北台灣隧道] 信義區的車道避開地下道的擋土牆。
 * 地下道是北台灣的格子畫的，信義區自己的車道不知道旁邊多了一道牆：照原本的線開會擦到，自動駕駛、車流都卡在那裡。
 * 和北台灣的車道用同一套方法：先往旁邊挪（laneShift.js），挪了還是過不去的 NPC 不走（avoidWalls.js）。
 */
import { avoidWalls } from '../world/region/avoidWalls.js';
import { shiftLanes, WallIndex } from '../world/region/laneShift.js';
import { WALL } from '../world/region/tunnelShape.js';
import { Polyline } from '../world/xinyi/RoadGraph.js';

const CELL = 40;
const AROUND = 45; // 離引道這麼近的車道才看（接在一起的車道要挪一樣多，所以看遠一點）
const TOUCH = 8; // 這麼近的才檢查會不會撞到
const TALL = 20; // 只看平面的位置：牆當成很高

/**
 * network：信義區的車道（OsmRoadNetwork）；quads：引道挖開的地面（manifest.json 的 coreCuts，一塊四個角）。
 * 一塊的兩條長邊就是兩道擋土牆的外側。回傳 { shifted, lanes, turns }：挪過幾條車道、過不去的車道和路口路線有幾條
 */
export function keepOffPits(network, quads) {
  const boxes = [];
  const areas = [];
  for (const q of quads ?? []) {
    if (q.length !== 8) continue;
    const mx = (q[0] + q[2] + q[4] + q[6]) / 4;
    const mz = (q[1] + q[3] + q[5] + q[7]) / 4;
    for (const [a, b] of [[2, 4], [6, 0]]) {
      const dx = q[b] - q[a];
      const dz = q[b + 1] - q[a + 1];
      const length = Math.hypot(dx, dz);
      if (length < 0.05) continue;
      const x = (q[a] + q[b]) / 2;
      const z = (q[a + 1] + q[b + 1]) / 2;
      const side = (mx - x) * -dz + (mz - z) * dx > 0 ? 1 : -1; // 牆在這條邊的裡面那一側
      const inward = (WALL / 2 / length) * side;
      boxes.push(x - dz * inward, z + dx * inward, length / 2, WALL / 2, Math.atan2(dz, dx), -TALL, TALL);
    }
    areas.push([Math.min(q[0], q[2], q[4], q[6]), Math.min(q[1], q[3], q[5], q[7]), Math.max(q[0], q[2], q[4], q[6]), Math.max(q[1], q[3], q[5], q[7])]);
  }
  if (!boxes.length) return null;
  const walls = new WallIndex(boxes);
  const near = lanesAround(network.lanes, areas, AROUND);
  const level = () => 0;
  const shifted = shiftLanes(near, walls, level);
  for (const [lane, { x, z }] of shifted) moveLane(lane, new Polyline(x, z));
  const count = avoidWalls(network, lanesAround(near, areas, TOUCH), new Map(), walls, level);
  if (count.lanes || count.turns) network.refreshCore();
  return { shifted: shifted.size, ...count };
}

/** 哪些地面的車道離這些範圍 r 公尺以內 */
function lanesAround(lanes, areas, r) {
  const cells = new Set();
  for (const [x0, z0, x1, z1] of areas) {
    for (let i = Math.floor((x0 - r) / CELL); i <= Math.floor((x1 + r) / CELL); i++) {
      for (let j = Math.floor((z0 - r) / CELL); j <= Math.floor((z1 + r) / CELL); j++) cells.add(i * 100003 + j);
    }
  }
  const inside = (lane) => {
    for (let i = Math.floor(lane.minX / CELL); i <= Math.floor(lane.maxX / CELL); i++) {
      for (let j = Math.floor(lane.minZ / CELL); j <= Math.floor(lane.maxZ / CELL); j++) if (cells.has(i * 100003 + j)) return true;
    }
    return false;
  };
  const close = (lane) => areas.some(([x0, z0, x1, z1]) => lane.maxX > x0 - r && lane.minX < x1 + r && lane.maxZ > z0 - r && lane.minZ < z1 + r);
  return lanes.filter((lane) => lane.ai && !lane.edge.raised && inside(lane) && close(lane));
}

export function moveLane(lane, line) {
  const a = line.at(0);
  const b = line.at(line.length);
  Object.assign(lane, { line, length: line.length, x0: a.x, z0: a.z, tx0: a.tx, tz0: a.tz, x1: b.x, z1: b.z, tx1: b.tx, tz1: b.tz });
  lane.minX = Math.min(...line.x);
  lane.maxX = Math.max(...line.x);
  lane.minZ = Math.min(...line.z);
  lane.maxZ = Math.max(...line.z);
}
