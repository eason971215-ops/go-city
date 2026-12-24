// [車流] 車子穿過路口會開過的地方。大路口中間的分隔島、三角島常常剛好在直行、轉彎的路線上，
// 站在那裡的路燈、樹、紅綠燈桿會把車子頂住，後面整個路口跟著塞死：這些東西不放在路線上。

const CELL = 32; // 找附近路口用的格子（公尺）
const PAD = 12; // 兩邊車道沒對齊的路口，路線會伸到停止線外面一段
const RADIUS = 5.7; // 一般轎車的轉彎半徑
const BODY = 1.25; // 車身中間到旁邊（公尺；轎車 0.95），加上轉彎時的誤差

export class TurnTracks {
  /** network：OsmRoadNetwork。每個路口的路線等到附近真的有東西要問的時候才算（大部分的路口都沒有） */
  constructor(network) {
    this.network = network;
    this.cells = new Map(); // 格子 → 附近的路口
    for (const node of network.nodes) {
      const box = { node, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity, points: null };
      const add = (x, z) => {
        box.minX = Math.min(box.minX, x - PAD);
        box.maxX = Math.max(box.maxX, x + PAD);
        box.minZ = Math.min(box.minZ, z - PAD);
        box.maxZ = Math.max(box.maxZ, z + PAD);
      };
      for (const lane of node.approaches) if (lane.ai && !lane.edge.raised) add(lane.x1, lane.z1);
      if (box.minX === Infinity) continue;
      for (const lane of node.exits) if (lane.ai && !lane.edge.raised) add(lane.x0, lane.z0);
      for (let i = Math.floor(box.minX / CELL); i <= Math.floor(box.maxX / CELL); i++) {
        for (let j = Math.floor(box.minZ / CELL); j <= Math.floor(box.maxZ / CELL); j++) {
          const key = i * 65536 + j;
          if (!this.cells.has(key)) this.cells.set(key, []);
          this.cells.get(key).push(box);
        }
      }
    }
  }

  /** 站在 (x, z)、半徑 r 公尺的東西會不會擋到穿過路口的車 */
  hit(x, z, r) {
    const list = this.cells.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL));
    if (!list) return false;
    const reach = (BODY + r) ** 2;
    for (const box of list) {
      if (x < box.minX || x > box.maxX || z < box.minZ || z > box.maxZ) continue;
      const points = (box.points ??= this._trace(box.node));
      for (let k = 0; k < points.length; k += 2) if ((points[k] - x) ** 2 + (points[k + 1] - z) ** 2 < reach) return true;
    }
    return false;
  }

  /** 這個路口裡 NPC 會走的每一條路線：x, z, x, z…（大約每 1.5 公尺一個點） */
  _trace(node) {
    const { network } = this;
    const points = [];
    for (const lane of node.approaches) {
      if (!lane.ai || lane.edge.raised) continue;
      for (const group of node.exitGroups) {
        if (group[0].edge.raised) continue;
        for (const exit of network.exitLanes(lane, group)) {
          if (!exit.ai) continue;
          const path = network.turnPath(lane, exit, RADIUS);
          for (let k = 0; k < path.count; k++) points.push(path.x[k], path.z[k]);
        }
      }
    }
    return points;
  }
}
