import { Polyline } from '../world/xinyi/RoadGraph.js';
import { moveLane } from './pitLanes.js';

/**
 * [北台灣] 信義區外面的車道：玩家附近的街道（RegionStreets）載入時，把背景執行緒算好的車道變成和 OsmRoadNetwork
 * 一樣的 lane、node 物件，接到隔壁格子和信義區的車道上；格子拆掉時拿走。NPC 的車、公車、警車都不用知道自己在哪一張地圖。
 *
 * node 用位置算出來的編號（key）認：隔壁兩格算出來的同一個路口、同一個切口編號一樣，會接到同一個 node 上。
 * lane.index 也是位置算出來的編號（53 位元，不會和信義區的 0、1、2… 重複）：lane.walled 裡面記的是同一種編號。
 * 橋上、高架道路的車道有 lane.ys（每個點的路面高度）。
 */
const LANE = { ai: 1, core: 2, deadEnd: 4, raised: 8, oneway: 16, ew: 32, highway: 64, low: 128, blocked: 256 }; // 和 streetBuild.js 的 FLAG 一樣
const NODE = { signal: 1, raised: 2, open: 4, feeder: 8 };
const NODE_STRIDE = 6;
const GATE_REACH = 1.6; // 和信義區的路接起來：兩邊的切口離這麼近（公尺）就是同一個
const CHUNK = 120; // 一次做幾條車道
const BEND = 30; // 信義區的車道接匝道之前，最後這麼長慢慢對準
const BACKWARD = Math.cos(2.4); // 方向差這麼多算迴轉（和 OsmRoadNetwork 的 UTURN 一樣）

export class RegionLanes {
  constructor({ network, streets, core }) {
    this.network = network;
    this.core = core; // 信義區的範圍
    this.tiles = new Map(); // t.key → { lanes, nodes, minX, maxX, minZ, maxZ }
    this.nodes = new Map(); // key → node
    this.version = 0; // 車道有變：快取要重算
    this.changed = []; // 有變的 node（TrafficSystem 看完清掉）
    network.region = this;
    streets.listen(this);
  }

  *add(t) {
    const { lanes: L, nodes: N } = t.data;
    const lines = new Array(L.count);
    for (let n = 0; n < L.count; n++) {
      const a = L.start[n];
      const count = L.start[n + 1] - a;
      const xs = new Float64Array(count);
      const zs = new Float64Array(count);
      for (let k = 0; k < count; k++) {
        xs[k] = L.points[(a + k) * 2] + t.ox;
        zs[k] = L.points[(a + k) * 2 + 1] + t.oz;
      }
      lines[n] = new Polyline(xs, zs);
      if (n % CHUNK === CHUNK - 1) yield;
    }
    yield;
    // 接上去：一次做完（不會有接到一半的路口）
    const rec = { lanes: [], nodes: new Map(), minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    const nodes = Array.from({ length: N.keys.length }, (_, n) => this._node(N, n, t, rec));
    const edges = [];
    let group = null;
    let groupKey = -1;
    const walled = new Map();
    for (let k = 0; k < L.walled.length; k += 2) {
      const n = L.walled[k];
      if (!walled.has(n)) walled.set(n, new Set());
      walled.get(n).add(L.walled[k + 1]);
    }
    for (let n = 0; n < L.count; n++) {
      const m = n * 8;
      const flags = L.meta[m + 4];
      const edgeIndex = L.meta[m + 6];
      const forward = L.meta[m + 7] === 1;
      const raised = (flags & LANE.raised) !== 0;
      const edge = (edges[edgeIndex] ??= { raised, oneway: (flags & LANE.oneway) !== 0, half: L.num[n * 4 + 3], name: '', kind: '', road: { noCars: false } });
      const from = nodes[L.meta[m]];
      const to = nodes[L.meta[m + 1]];
      const line = lines[n];
      const start = line.at(0);
      const end = line.at(line.length);
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let k = 0; k < line.count; k++) {
        minX = Math.min(minX, line.x[k]);
        maxX = Math.max(maxX, line.x[k]);
        minZ = Math.min(minZ, line.z[k]);
        maxZ = Math.max(maxZ, line.z[k]);
      }
      const key = edgeIndex * 2 + (forward ? 1 : 0);
      if (key !== groupKey) {
        group = [];
        groupKey = key;
        from.exitGroups.push(group);
        to.approachGroups.push(group);
      }
      const lane = {
        index: L.ids[n],
        edge,
        forward,
        k: L.meta[m + 2],
        count: L.meta[m + 3],
        line,
        length: line.length,
        from,
        to,
        x0: start.x,
        z0: start.z,
        x1: end.x,
        z1: end.z,
        tx0: start.tx,
        tz0: start.tz,
        tx1: end.tx,
        tz1: end.tz,
        minX,
        maxX,
        minZ,
        maxZ,
        width: L.num[n * 4],
        curbGap: L.num[n * 4 + 1],
        speed: L.num[n * 4 + 2],
        rank: L.meta[m + 5],
        ai: (flags & LANE.ai) !== 0,
        blocked: (flags & LANE.blocked) !== 0, // 有牆（護欄、橋墩、房子的牆角）擋住：車子走旁邊的車道
        group: flags & LANE.ew ? 'ew' : 'ns',
        siblings: group,
        core: (flags & LANE.core) !== 0,
        leaves: (flags & LANE.core) !== 0, // 只看這一格的範圍：走得出去（core 還要看隔壁，見 _closeDeadEnds）
        deadEnd: (flags & LANE.deadEnd) !== 0,
        highway: (flags & LANE.highway) !== 0, // 國道、高架的快速道路和匝道：機車不能上去
        low: (flags & LANE.low) !== 0, // 比較矮的隧道、地下道：公車、貨車不能進去
        walled: walled.get(n),
        ys: raised && L.ys ? L.ys.subarray(L.start[n], L.start[n + 1]) : null,
        tile: rec,
      };
      // 接到信義區有紅綠燈的路口（下匝道）：看那個路口的燈
      if (to.gate && to.signalized) lane.group = this.network.groupFor(to, lane.tx1, lane.tz1);
      group.push(lane);
      from.exits.push(lane);
      to.approaches.push(lane);
      rec.lanes.push(lane);
      rec.minX = Math.min(rec.minX, minX);
      rec.maxX = Math.max(rec.maxX, maxX);
      rec.minZ = Math.min(rec.minZ, minZ);
      rec.maxZ = Math.max(rec.maxZ, maxZ);
    }
    for (const node of nodes) {
      node.joint = node.fit = null;
      if (node.gate) this._fitGate(node);
    }
    this.tiles.set(t.key, rec);
    this._closeDeadEnds();
    if (this._closeGates(nodes)) this._closeDeadEnds();
    this.version++;
    this.changed.push(...nodes);
  }

  remove(t) {
    const rec = this.tiles.get(t.key);
    if (!rec) return;
    this.tiles.delete(t.key);
    const other = (lane) => lane.tile !== rec;
    for (const [node, key] of rec.nodes) {
      node.exits = node.exits.filter(other);
      node.approaches = node.approaches.filter(other);
      node.exitGroups = node.exitGroups.filter((group) => other(group[0]));
      node.approachGroups = node.approachGroups.filter((group) => other(group[0]));
      node.joint = node.fit = null;
      if (node.gate || --node.refs > 0) continue;
      this.nodes.delete(key);
    }
    this.version++;
  }

  /** 第 n 個路口：隔壁格子已經有的用同一個；在信義區邊界上的用信義區的 */
  _node(N, n, t, rec) {
    const key = N.keys[n];
    const at = n * NODE_STRIDE;
    const x = N.num[at] + t.ox;
    const z = N.num[at + 1] + t.oz;
    const flags = N.num[at + 4];
    let node = flags & NODE.open && !(flags & NODE.raised) ? this._gate(x, z) : null;
    if (!node) node = this.nodes.get(key);
    if (!node) {
      node = {
        index: -1,
        key,
        x,
        z,
        exits: [],
        approaches: [],
        exitGroups: [],
        approachGroups: [],
        signalized: (flags & NODE.signal) !== 0,
        signals: [],
        signalOffset: N.num[at + 5],
        ownOffset: N.num[at + 5], // 由位置決定的；signalOffset 可能跟著信義區的路口改（signalPlan.js 的 syncGates）
        phase: -1,
        mainTx: N.num[at + 2],
        mainTz: N.num[at + 3],
        junctions: [],
        raised: (flags & NODE.raised) !== 0,
        feeder: (flags & NODE.feeder) !== 0,
        refs: 0,
        total: 0,
      };
      this.nodes.set(key, node);
    }
    if (!node.gate) node.total = Math.max(node.total, flags >> 8);
    if (!rec.nodes.has(node)) {
      rec.nodes.set(node, key);
      if (!node.gate) node.refs++;
    }
    return node;
  }

  /**
   * 信義區的路接到旁邊有護欄的匝道，匝道比較窄（兩線道接一線道）或沒有對齊：多的車道不走，留下來的最後一段慢慢對準匝道。
   * 只有匝道一個方向可以去的路才這樣做；信義區的車道一直都在，改一次就好
   */
  _fitGate(node) {
    const out = node.exitGroups.find((group) => group[0].tile);
    if (!out?.[0].ys) return;
    for (const inn of node.approachGroups) {
      const a = inn[0];
      if (a.tile || a.fitted || inn.length < out.length || a.tx1 * out[0].tx0 + a.tz1 * out[0].tz0 < 0.9) continue;
      if (node.exitGroups.some((group) => group !== out && group[0].edge !== a.edge)) continue;
      for (const [k, lane] of inn.entries()) {
        lane.fitted = true;
        if (k >= out.length) {
          lane.blocked = lane.shut = true;
          continue;
        }
        const to = out[k];
        const off = -(to.x0 - lane.x1) * to.tz0 + (to.z0 - lane.z1) * to.tx0; // 匝道的車道在右邊幾公尺
        if (Math.abs(off) > 0.4) moveLane(lane, bendEnd(lane.line, off));
      }
    }
  }

  /**
   * 一格只看得到旁邊 250 公尺的路，更遠的地方都以為走得出去；隔壁那一格看得比較遠，知道再過去是死路（山谷裡的路）。
   * 接起來以後從交界往回看：只會開進死路的車道，NPC 也不要開進去（不然會停在格子交界，後面跟著停一整排）
   */
  _closeDeadEnds() {
    for (const rec of this.tiles.values()) for (const lane of rec.lanes) lane.core = lane.leaves;
    const queue = [...this.nodes.values()].filter((node) => node.refs > 1);
    for (const { node } of this.network.gates) queue.push(node); // 接到信義區的死巷也一樣
    while (queue.length) {
      const node = queue.pop();
      if (node.exits.length < node.total) continue; // 旁邊還有一格沒載入
      for (const group of node.approachGroups) {
        for (const lane of group) {
          if (!lane.tile || !lane.core || node.exits.some((exit) => goesOn(lane, exit))) continue;
          lane.core = false;
          queue.push(lane.from);
        }
      }
    }
  }

  /** 信義區的路接出去只有死路：信義區的車也不要開到邊界停在那裡（服務道路、公車專用道一開始就關了，見 OsmRoadNetwork） */
  _closeGates(nodes) {
    let changed = false;
    for (const node of nodes) {
      if (!node.border || node.closed) continue;
      const out = node.exits.filter((lane) => lane.tile);
      if (!out.length || out.some((lane) => lane.core)) continue;
      node.closed = true;
      for (const lane of node.approaches) if (!lane.tile) lane.deadEnd = true;
      changed = true;
    }
    if (changed) this.network._markCore();
    return changed;
  }

  inCore(x, z) {
    const c = this.core;
    return x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ;
  }

  /** 信義區的路在這裡接出來：回傳那個路口 */
  _gate(x, z) {
    let best = null;
    let bestD = GATE_REACH;
    for (const g of this.network.gates) {
      const d = Math.hypot(g.x - x, g.z - z);
      if (d < bestD) {
        bestD = d;
        best = g.node;
      }
    }
    return best;
  }
}

/** 從 lane 開到 exit，後面還有路可以走 */
function goesOn(lane, exit) {
  return exit.core && exit.edge !== lane.edge && lane.tx1 * exit.tx0 + lane.tz1 * exit.tz0 >= BACKWARD && !lane.walled?.has(exit.index);
}

/** 車道的最後一段慢慢往右邊移 off 公尺 */
function bendEnd(line, off) {
  const xs = [];
  const zs = [];
  const p = {};
  const from = Math.max(0, line.length - BEND);
  for (let k = 0; k < line.count && line.s[k] < from - 0.5; k++) {
    xs.push(line.x[k]);
    zs.push(line.z[k]);
  }
  const n = Math.max(2, Math.ceil((line.length - from) / 2.5));
  for (let q = 0; q <= n; q++) {
    line.at(from + ((line.length - from) * q) / n, p);
    const t = q / n;
    const w = off * t * t * (3 - 2 * t);
    xs.push(p.x - p.tz * w);
    zs.push(p.z + p.tx * w);
  }
  return new Polyline(xs, zs);
}

/** 車道上離起點 along 公尺的路面高度；地面的車道回傳 null */
export function laneHeight(lane, along) {
  const { ys, line } = lane;
  if (!ys) return null;
  let i = 0;
  while (i < line.count - 2 && line.s[i + 1] < along) i++;
  const t = Math.min(1, Math.max(0, (along - line.s[i]) / (line.s[i + 1] - line.s[i] || 1)));
  return ys[i] + (ys[i + 1] - ys[i]) * t;
}
