// [北台灣] 信義區外面：玩家自己的車（超跑、買的車）要停在哪裡。先找停車格，沒有的話找路邊。
const CURB = 130; // 路邊找多遠（公尺）
const STEP = 4; // 路邊每幾公尺看一個位置
const END = 9; // 離路口至少多遠
const EDGE = 1.35; // 車子中心離路緣多遠
const BUSY = 70; // 只有一條車道、有車流的路：停了會擋到後面的車，最後才考慮
const MAIN = 8; // 大馬路晚一點考慮

/** 給 RoadGraph.baysNear 用：(x, z) 在信義區裡面回傳 null（用原本的）；外面回傳 [{ d, x, z, yaw }]，好的排前面 */
export function farParking(region, roads) {
  return (x, z, range) => {
    if (region.inCore(x, z)) return null;
    const bays = [];
    const curbs = [];
    for (const t of region.streets?.tiles.values() ?? []) {
      const list = t.state === 'ready' ? t.data.bays : [];
      for (let k = 0; k < list.length; k += 3) {
        const d = Math.hypot(list[k] + t.ox - x, list[k + 1] + t.oz - z);
        if (d <= range) bays.push({ d, x: list[k] + t.ox, z: list[k + 1] + t.oz, yaw: list[k + 2] });
      }
    }
    for (const lane of roads.lanesNear(x, z, CURB)) {
      if (!lane.tile || lane.edge.raised || lane.highway || lane.k !== lane.count - 1 || lane.length < END * 2 + STEP) continue;
      if (x < lane.minX - CURB || x > lane.maxX + CURB || z < lane.minZ - CURB || z > lane.maxZ + CURB) continue;
      const side = Math.max(0, lane.curbGap - EDGE);
      const late = lane.ai && lane.count === 1 ? BUSY : lane.rank >= 3 ? MAIN : 0;
      for (let s = END; s <= lane.length - END; s += STEP) {
        const p = lane.line.at(s);
        const cx = p.x - p.tz * side;
        const cz = p.z + p.tx * side;
        const d = Math.hypot(cx - x, cz - z);
        if (d <= CURB) curbs.push({ d: d + late, x: cx, z: cz, yaw: Math.atan2(-p.tx, -p.tz) });
      }
    }
    const near = (a, b) => a.d - b.d;
    return [...bays.sort(near), ...curbs.sort(near).slice(0, 160)];
  };
}
