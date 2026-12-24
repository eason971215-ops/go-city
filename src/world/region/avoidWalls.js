// [北台灣] NPC 不走會撞到牆的車道、路口路線（房子的牆角、護欄、橋墩、隧道的牆）。
// 車道先往旁邊挪（laneShift.js），挪了還是會撞到的在這裡標出來：車子開到那裡會卡住，後面整排跟著塞。
import { SamplePath } from '../../traffic/OsmRoadNetwork.js';
import { Polyline } from '../xinyi/RoadGraph.js';

const BODY = 0.8; // 車子從中間到旁邊（公尺；真的是 0.95，擦到一點點過得去）
const STEP = 1.5; // 每幾公尺看一次
const RADIUS = 5.3; // 一般轎車的最小轉彎半徑（和 OsmRoadNetwork 檢查房子時一樣）
const FROM = 25; // 從路口前面這麼遠開過來（轉大彎的車會提早開始轉）

/**
 * lanes：要看的車道；shifted：挪過的車道（shiftLanes 的結果）；heightAt(lane, x, z)：路面高度。
 * 整條車道開不過去：lane.blocked（車子換到旁邊的車道）；那個方向每一條都是：lane.ai = false，NPC 不進去。
 * 路口裡會撞到的路線：記在 lane.walled。上面的橋比較低：lane.low（公車、貨車不走）。回傳 { lanes, turns } 幾條
 */
export function avoidWalls(network, lanes, shifted, walls, heightAt) {
  const spans = [];
  const p = { x: 0, z: 0, tx: 1, tz: 0 };
  const hits = (x, z, tx, tz, y) => {
    walls.spans(x, z, tx, tz, y, spans);
    for (let k = 0; k < spans.length; k += 2) if (spans[k] < BODY && spans[k + 1] > -BODY) return true;
    return false;
  };
  const views = new Map();
  /** 挪過以後的車道（只給 buildPath 用） */
  const view = (lane) => {
    const s = shifted.get(lane);
    if (!s) return lane;
    let v = views.get(lane);
    if (!v) {
      const line = new Polyline(s.x, s.z);
      const a = line.at(0);
      const b = line.at(line.length);
      v = Object.assign(Object.create(lane), { line, length: line.length, x0: a.x, z0: a.z, tx0: a.tx, tz0: a.tz, x1: b.x, z1: b.z, tx1: b.tx, tz1: b.tz });
      views.set(lane, v);
    }
    return v;
  };

  const count = { lanes: 0, turns: 0 };
  for (const lane of lanes) {
    const { line } = view(lane);
    walls.low = false;
    for (let s = 0; s <= line.length; s += STEP) {
      line.at(s, p);
      if (!hits(p.x, p.z, p.tx, p.tz, () => heightAt(lane, p.x, p.z))) continue;
      lane.blocked = lane.shut = true;
      count.lanes++;
      break;
    }
    if (walls.low) for (const l of lane.siblings) l.low = true;
  }
  for (const lane of lanes) {
    if (!lane.blocked || !lane.ai || lane.siblings.some((l) => l.ai && !l.blocked)) continue;
    for (const l of lane.siblings) l.ai = false;
  }

  const path = new SamplePath();
  for (const lane of lanes) {
    if (!lane.ai) continue;
    const from = view(lane);
    const entry = from.line.at(Math.max(0, from.length - FROM));
    const [ex, ez] = [entry.x, entry.z];
    const ha = heightAt(lane, from.x1, from.z1);
    for (const group of lane.to.exitGroups) {
      if (group[0].edge === lane.edge) continue; // 同一條路掉頭
      for (const exit of group) {
        if (!exit.ai || lane.walled?.has(exit.index)) continue;
        const to = view(exit);
        const plan = network.buildPath(path, from, ex, ez, { turn: 'check', lane: to }, RADIUS);
        const hb = heightAt(exit, to.x0, to.z0);
        const length = plan.turnEndS - plan.turnStartS || 1;
        walls.low = false;
        for (let k = 1; k < path.count; k++) {
          const s = path.s[k];
          if (s < plan.turnStartS || s > plan.turnEndS) continue;
          const dx = path.x[k] - path.x[k - 1];
          const dz = path.z[k] - path.z[k - 1];
          const d = Math.hypot(dx, dz) || 1;
          if (!hits(path.x[k], path.z[k], dx / d, dz / d, () => ha + ((hb - ha) * (s - plan.turnStartS)) / length)) continue;
          (lane.walled ??= new Set()).add(exit.index);
          count.turns++;
          break;
        }
        if (walls.low) for (const l of exit.siblings) l.low = true;
      }
    }
  }
  return count;
}
