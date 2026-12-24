import { NODE_CROSSING, NODE_SIGNAL } from './MapData.js';
import { clamp } from '../../utils/math.js';
import { PARK, widenRoads } from './RoadWidening.js';

const TWO_PI = Math.PI * 2;
const SIGNAL_REACH = 26; // 紅綠燈標記離路口多近，算這個路口有紅綠燈
const CROSSWALK_WIDTH = 4; // 斑馬線寬度（沿著道路方向）
const CROSSWALK_GAP = 0.5; // 斑馬線和路口（路緣轉角）之間留的距離
const STOP_GAP = 1.2; // 停止線在斑馬線外多遠
const MIN_TWO_WAY = 6.4; // 雙向道路最窄的寬度（公尺）
const MIN_ONE_WAY = 3.6; // 單行道最窄的寬度

/**
 * 信義區的地圖不做立體交叉：高架的國道、快速道路與匝道由北台灣的地圖畫（src/world/region，有真正的高度），地下道先不放。
 * 規則要和 tools/north/build-tiles.mjs 的 elevated 一樣
 */
export function skipRoad(road) {
  if (road.raised) return false; // [北台灣街道] 有真正高度的橋、高架道路
  if (road.layer < 0) return true;
  if (/地下道/.test(road.name)) return true; // 車行地下道：真實世界在地底下（資料常常沒標成隧道）
  if (/^(motorway|trunk)(_link)?$/.test(road.kind) && (road.bridge || road.layer > 0 || /高架|匝道/.test(road.name))) return true;
  return false;
}

/**
 * 一段路每個方向有幾條車道。畫路面標線和 NPC 開車都用這個，車子才會開在標線中間。
 * 雙向道路：總車道數的一半（無條件捨去）；單行道：全部。每條車道至少 2.4 公尺寬。
 */
export function lanesPerDirection(e) {
  const total = Math.max(1, Math.round(e.lanes));
  const span = travelSpan(e);
  const width = e.oneway ? span.max - span.min : (span.max - span.min) / 2; // 這個方向可以用的路面寬度
  const count = e.oneway ? total : Math.floor(total / 2);
  return Math.max(1, Math.min(count, Math.floor(width / 2.4)));
}

/**
 * [路寬] 車子可以開的範圍（扣掉路邊停車格），離中線多遠（往右為正）：
 * min 左緣、max 右緣、mid 雙向道路中間那條黃線（只有一邊有停車格時會偏一點）
 */
export function travelSpan(e) {
  const min = -(e.half - (e.parkLeft ?? 0));
  const max = e.half - (e.parkRight ?? 0);
  return { min, max, mid: e.oneway ? 0 : (min + max) / 2 };
}

export const BAY_LENGTH = 6.5; // 路邊停車格一格多長
const BAY_CORNER = 10; // 離路口轉角、停止線、接進來的路至少多遠才有停車格（路口 10 公尺內禁止停車）
const BAY_BEND = 12 * (Math.PI / 180); // 停車格前後 BAY_CORNER 公尺內，路一共轉超過這個角度就不放（彎道、轉角）
const BAY_STRAIGHT = 3 * (Math.PI / 180); // 一格的範圍內路要幾乎是直的
const BAY_BUS_STOP = 17; // 公車站牌前後多遠不能停車

/** 一段折線：x、z 座標與累積長度 s */
export class Polyline {
  constructor(x, z) {
    this.x = x;
    this.z = z;
    this.count = x.length;
    this.s = new Float64Array(this.count);
    for (let i = 1; i < this.count; i++) this.s[i] = this.s[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
    this.length = this.s[this.count - 1];
  }

  /** 沿線距離 s 的位置與切線方向 */
  at(s, out = { x: 0, z: 0, tx: 1, tz: 0 }) {
    const { x, z } = this;
    const n = this.count;
    s = clamp(s, 0, this.length);
    let i = 0;
    while (i < n - 2 && this.s[i + 1] < s) i++;
    const segment = this.s[i + 1] - this.s[i] || 1;
    const t = (s - this.s[i]) / segment;
    const dx = x[i + 1] - x[i];
    const dz = z[i + 1] - z[i];
    const length = Math.hypot(dx, dz) || 1;
    out.x = x[i] + dx * t;
    out.z = z[i] + dz * t;
    out.tx = dx / length;
    out.tz = dz / length;
    return out;
  }

  /** 從 s0 到 s1 的一段（s0 > s1 時是反方向） */
  slice(s0, s1) {
    const reverse = s0 > s1;
    const a = clamp(Math.min(s0, s1), 0, this.length);
    const b = clamp(Math.max(s0, s1), 0, this.length);
    const xs = [];
    const zs = [];
    const p = this.at(a);
    xs.push(p.x);
    zs.push(p.z);
    for (let i = 1; i < this.count - 1; i++) {
      if (this.s[i] > a + 0.01 && this.s[i] < b - 0.01) {
        xs.push(this.x[i]);
        zs.push(this.z[i]);
      }
    }
    this.at(b, p);
    xs.push(p.x);
    zs.push(p.z);
    if (reverse) {
      xs.reverse();
      zs.reverse();
    }
    return new Polyline(xs, zs);
  }
}

/** 兩個方向的夾角 (0, 2π) */
function turnAngle(from, to) {
  let d = to - from;
  while (d <= 0) d += TWO_PI;
  while (d > TWO_PI) d -= TWO_PI;
  return d;
}

/**
 * 路口轉角：兩條路的路緣線交點，離路口中心（沿著自己這條路）多遠。
 * h：自己的半寬、hn：旁邊那條路的半寬、theta：兩條路的夾角
 */
function cornerDistance(h, hn, theta) {
  if (theta >= Math.PI * 0.9) return 0; // 幾乎是直線延續
  const t = (hn + h * Math.cos(theta)) / Math.max(Math.sin(theta), 0.3);
  return clamp(t, 0, 3 * Math.max(h, hn) + 4);
}

/** [路寬] 路從 s0 到 s1 一共轉了多少角度（左彎右彎都算，弧度） */
function bendBetween(line, s0, s1) {
  let total = 0;
  for (let i = 1; i < line.count - 1; i++) {
    if (line.s[i] <= s0 || line.s[i] >= s1) continue;
    const ax = line.x[i] - line.x[i - 1];
    const az = line.z[i] - line.z[i - 1];
    const bx = line.x[i + 1] - line.x[i];
    const bz = line.z[i + 1] - line.z[i];
    total += Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz));
  }
  return total;
}

/** [路寬] 這一格（中心、方向、半長）是不是在轉角旁邊：BAY_CORNER 公尺內有別的方向的路，或壓到任何別的路 */
function nearCorner(near, edge, x, z, tx, tz, half) {
  const layer = edge.road?.layer ?? 0;
  for (const { e, ax, az, bx, bz } of near(x, z)) {
    if (e === edge || (e.road?.layer ?? 0) !== layer) continue; // 高架道路在上面，不算
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz;
    if (len2 < 1e-6) continue;
    // 斜斜併進來的小路方向差不多，用路口的位置判斷
    for (const j of [e.a, e.b]) if (j.degree >= 3 && Math.hypot(j.x - x, j.z - z) < half + BAY_CORNER) return true;
    const crossing = Math.abs(dx * tx + dz * tz) / Math.sqrt(len2) < 0.85;
    const limit = e.half + (crossing ? BAY_CORNER : 0.8);
    for (const k of [-half, 0, half]) {
      const px = x + tx * k;
      const pz = z + tz * k;
      const t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
      if (Math.hypot(ax + dx * t - px, az + dz * t - pz) < limit) return true;
    }
  }
  return false;
}

/**
 * 真實道路網：OpenStreetMap 的一條路可能經過很多路口，這裡切成「路口到路口」的路段（edge），
 * 並算出每個路口的形狀：路緣轉角在哪、斑馬線和停止線放哪、有沒有紅綠燈、
 * 哪些路是分隔島兩側各一條的雙向道路（中間要做分隔島，只有外側有人行道）。
 *
 *   junction { id, x, z, ends: [{ edge, atStart, angle, clearLeft, clearRight, clear }], signal, cluster }
 *   edge { id, a, b, line, length, half, lanes, oneway, rank, name, internal, left, right, ... }
 *     left/right：道路兩側（以 a→b 方向看）的人行道或分隔島 { kind: 'sidewalk'|'median', width }
 */
export class RoadGraph {
  /**
   * widen：太窄的路依兩旁的空間加寬（[路寬]，見 RoadWidening.js）；push：加寬時兩旁的房子最多可以往後退幾公尺
   * [北台灣街道] road.raised：橋、高架道路（路面高度在 road.deckOf），只給車子開，沒有人行道、斑馬線、停車格，
   * 也不影響底下地面道路的形狀；road.minWidth：這條路最窄的寬度。
   * taken(x, z)：[北台灣] 這裡被別的東西佔住了（高架道路的匝道），不能畫停車格
   */
  constructor(map, { widen = false, push, taken = null } = {}) {
    this.map = map;
    this.junctions = [];
    this.edges = [];
    this.clusters = [];
    this.midCrossings = []; // 路段中間的斑馬線 { edge, s }

    const N = map.roadNodes;
    const roads = map.roads.filter((road) => !skipRoad(road));
    const uses = new Uint16Array(N.length / 3);
    for (const road of roads) {
      for (const i of road.nodes) uses[i]++;
      uses[road.nodes[0]] += 2;
      uses[road.nodes[road.nodes.length - 1]] += 2;
    }
    for (const i of map.rampNodes ?? []) uses[i] += 2; // [北台灣] 高架道路的匝道接到這裡（匝道本身由北台灣的格子畫，見 cutRoads.js）
    const byNode = new Map();
    const junction = (i) => {
      let j = byNode.get(i);
      if (!j) {
        j = { id: this.junctions.length, node: i, x: N[i * 3], z: N[i * 3 + 1], flags: N[i * 3 + 2], ends: [], signal: false, cluster: null };
        byNode.set(i, j);
        this.junctions.push(j);
      }
      return j;
    };

    for (const road of roads) {
      const ids = road.oneway === -1 ? road.nodes.slice().reverse() : road.nodes;
      let start = 0;
      for (let k = 1; k < ids.length; k++) {
        if (uses[ids[k]] < 2 && k < ids.length - 1) continue;
        this._addEdge(road, ids.slice(start, k + 1), junction(ids[start]), junction(ids[k]));
        start = k;
      }
    }

    this.widening = widen ? widenRoads(this.edges, map.buildings, { push }) : null; // [路寬]
    this._shapeJunctions();
    this._findDualCarriageways();
    this._findClusters();
    this._findSignals();
    this._assignSides();
    this._placeCrossings();
    this.bays = []; // [路寬] 路邊停車格 { x, z, yaw, edge, s, side }
    this._placeBays(taken);
  }

  _addEdge(road, ids, a, b) {
    const N = this.map.roadNodes;
    const xs = [];
    const zs = [];
    const ys = road.deckOf ? [] : null; // [北台灣街道] 橋面高度
    const marks = [];
    for (let k = 0; k < ids.length; k++) {
      const x = N[ids[k] * 3];
      const z = N[ids[k] * 3 + 1];
      if (xs.length > 0 && Math.hypot(x - xs[xs.length - 1], z - zs[zs.length - 1]) < 0.3) continue;
      xs.push(x);
      zs.push(z);
      ys?.push(road.deckOf.get(ids[k]));
      const flags = N[ids[k] * 3 + 2];
      if (flags && k > 0 && k < ids.length - 1) marks.push({ index: xs.length - 1, flags });
    }
    if (xs.length < 2) return;
    const line = new Polyline(xs, zs);
    if (line.length < 0.5) return;
    const edge = {
      id: this.edges.length,
      road,
      a,
      b,
      line,
      length: line.length,
      half: Math.max(road.width, road.minWidth ?? (road.oneway ? MIN_ONE_WAY : MIN_TWO_WAY)) / 2, // 太窄的路加寬，大車才過得去
      raised: road.raised === true, // [北台灣街道] 橋、高架道路
      ys,
      lanes: road.lanes,
      oneway: road.oneway !== 0,
      rank: road.rank,
      kind: road.kind,
      name: road.name,
      internal: false, // 路口群內部的短路段（例如兩條雙向分隔道路交叉時，夾在中間的那幾段）
      dual: false, // 雙向分隔道路的其中一側
      partner: null, // 分隔島對面那一側的路段
      median: 0, // 分隔島寬度
      left: null,
      right: null,
      startEnd: null,
      endEnd: null,
      marks: marks.map((m) => ({ s: line.s[m.index], flags: m.flags })),
      crosswalks: [], // { s }：斑馬線中心離起點多遠
      stopLines: [], // { s, from, to }：停止線位置與橫跨的範圍（離中線，往右為正）
      markFrom: 0, // 標線從哪裡畫到哪裡（避開路口）
      markTo: line.length,
    };
    this.edges.push(edge);
    const startEnd = { edge, atStart: true, junction: a, angle: 0, half: edge.half, clearLeft: 0, clearRight: 0, clear: 0, thetaLeft: Math.PI, thetaRight: Math.PI };
    const endEnd = { edge, atStart: false, junction: b, angle: 0, half: edge.half, clearLeft: 0, clearRight: 0, clear: 0, thetaLeft: Math.PI, thetaRight: Math.PI };
    edge.startEnd = startEnd;
    edge.endEnd = endEnd;
    a.ends.push(startEnd);
    b.ends.push(endEnd);
  }

  /** 每個路口：各條路的方向、路緣轉角離路口多遠 */
  _shapeJunctions() {
    const p = { x: 0, z: 0, tx: 0, tz: 0 };
    for (const j of this.junctions) {
      for (const end of j.ends) {
        const { line } = end.edge;
        const s = Math.min(6, line.length * 0.5);
        line.at(end.atStart ? s : line.length - s, p);
        end.angle = Math.atan2(p.z - j.z, p.x - j.x);
      }
      j.ends.sort((u, v) => u.angle - v.angle);
      const n = j.ends.length;
      j.degree = n;
      if (n < 2) continue;
      for (let k = 0; k < n; k++) {
        const e = j.ends[k];
        const right = j.ends[(k + 1) % n]; // 角度較大 = 在右手邊（x 往東、z 往南）
        const left = j.ends[(k - 1 + n) % n];
        e.thetaRight = turnAngle(e.angle, right.angle);
        e.thetaLeft = turnAngle(left.angle, e.angle);
        e.clearRight = cornerDistance(e.half, right.half, e.thetaRight);
        e.clearLeft = cornerDistance(e.half, left.half, e.thetaLeft);
        e.clear = Math.max(e.clearLeft, e.clearRight);
      }
    }
  }

  /** 雙向分隔道路：單行道的左手邊不遠處，有一條同名、反方向的單行道 */
  _findDualCarriageways() {
    const CELL = 30;
    const grid = new Map();
    const key = (ix, iz) => ix * 100000 + iz;
    const oneways = this.edges.filter((e) => e.oneway && e.rank >= 3 && !e.raised);
    for (const e of oneways) {
      const { x, z, count } = e.line;
      for (let i = 0; i < count - 1; i++) {
        const minX = Math.floor(Math.min(x[i], x[i + 1]) / CELL);
        const maxX = Math.floor(Math.max(x[i], x[i + 1]) / CELL);
        const minZ = Math.floor(Math.min(z[i], z[i + 1]) / CELL);
        const maxZ = Math.floor(Math.max(z[i], z[i + 1]) / CELL);
        for (let ix = minX; ix <= maxX; ix++) {
          for (let iz = minZ; iz <= maxZ; iz++) {
            const k = key(ix, iz);
            if (!grid.has(k)) grid.set(k, []);
            grid.get(k).push({ e, i });
          }
        }
      }
    }
    // 所有路段（任何等級、任何方向）：分隔島不能蓋到夾在兩側之間的其他道路（例如基隆路中間的慢車道）
    const all = new Map();
    for (const e of this.edges) {
      if (e.raised) continue;
      const { x, z, count } = e.line;
      for (let i = 0; i < count - 1; i++) {
        const ix = Math.floor((x[i] + x[i + 1]) / 2 / CELL);
        const iz = Math.floor((z[i] + z[i + 1]) / 2 / CELL);
        const k = key(ix, iz);
        if (!all.has(k)) all.set(k, []);
        all.get(k).push({ e, i });
      }
    }
    /** (px, pz) 左手邊（lx, lz）limit 公尺內最近的平行道路，回傳兩條路之間的空隙（沒有就是 Infinity） */
    const gapToLeft = (e, partner, px, pz, tx, tz, lx, lz, limit) => {
      let gap = Infinity;
      const ix0 = Math.floor((px - 45) / CELL);
      const iz0 = Math.floor((pz - 45) / CELL);
      for (let ix = ix0; ix <= ix0 + 3; ix++) {
        for (let iz = iz0; iz <= iz0 + 3; iz++) {
          for (const { e: o, i } of all.get(key(ix, iz)) ?? []) {
            if (o === e || o === partner) continue;
            const ax = o.line.x[i];
            const az = o.line.z[i];
            const dx = o.line.x[i + 1] - ax;
            const dz = o.line.z[i + 1] - az;
            const len2 = dx * dx + dz * dz;
            if (len2 < 1e-6) continue;
            if (Math.abs(dx * tx + dz * tz) / Math.sqrt(len2) < 0.8) continue; // 要和自己平行（橫向的路不算）
            const t = clamp(((px - ax) * dx + (pz - az) * dz) / len2, 0, 1);
            const qx = ax + dx * t - px;
            const qz = az + dz * t - pz;
            const side = qx * lx + qz * lz;
            const distance = Math.hypot(qx, qz);
            if (side <= 0 || distance >= limit || side < distance * 0.85) continue;
            gap = Math.min(gap, distance - e.half - o.half);
          }
        }
      }
      return gap;
    };

    const p = { x: 0, z: 0, tx: 0, tz: 0 };
    for (const e of oneways) {
      if (e.length < 4) continue;
      const found = [];
      let squeezed = Infinity; // 中間夾著別的路：分隔島最多這麼寬
      const partners = new Map();
      for (const f of [0.25, 0.5, 0.75]) {
        e.line.at(e.length * f, p);
        const lx = p.tz; // 左手邊 = 往右的反方向
        const lz = -p.tx;
        let best = Infinity;
        let bestEdge = null;
        const ix0 = Math.floor((p.x - 45) / CELL);
        const iz0 = Math.floor((p.z - 45) / CELL);
        for (let ix = ix0; ix <= ix0 + 3; ix++) {
          for (let iz = iz0; iz <= iz0 + 3; iz++) {
            for (const { e: o, i } of grid.get(key(ix, iz)) ?? []) {
              if (o === e || (e.name && o.name && o.name !== e.name)) continue;
              const ax = o.line.x[i];
              const az = o.line.z[i];
              const dx = o.line.x[i + 1] - ax;
              const dz = o.line.z[i + 1] - az;
              const len2 = dx * dx + dz * dz;
              if (len2 < 1e-6) continue;
              const len = Math.sqrt(len2);
              if ((dx * p.tx + dz * p.tz) / len > -0.75) continue; // 要反方向
              const t = clamp(((p.x - ax) * dx + (p.z - az) * dz) / len2, 0, 1);
              const qx = ax + dx * t - p.x;
              const qz = az + dz * t - p.z;
              const side = qx * lx + qz * lz;
              const distance = Math.hypot(qx, qz);
              if (side <= 0 || distance > 45 || side < distance * 0.85) continue;
              if (distance < best) {
                best = distance;
                bestEdge = o;
              }
            }
          }
        }
        if (bestEdge) {
          found.push(best - e.half - bestEdge.half);
          partners.set(bestEdge, (partners.get(bestEdge) ?? 0) + 1);
          squeezed = Math.min(squeezed, gapToLeft(e, bestEdge, p.x, p.z, p.tx, p.tz, lx, lz, best));
        }
      }
      if (found.length < 2) continue;
      found.sort((u, v) => u - v);
      const median = Math.max(0, Math.min(found[found.length >> 1], squeezed));
      if (median > (e.name ? 24 : 10)) continue;
      e.dual = true;
      e.median = median;
      e.partner = [...partners.entries()].sort((u, v) => v[1] - u[1])[0][0];
    }
  }

  /**
   * 路口群：兩條雙向分隔道路交叉時會有 2～4 個路口點，中間夾著分隔島的開口，
   * 整個區域要一起鋪成路口（中間那幾小段不畫標線、不放人行道）。
   */
  _findClusters() {
    const duals = (j) => j.ends.filter((end) => end.edge.dual);
    for (const edge of this.edges) {
      const { a, b } = edge;
      if (a === b || a.degree < 3 || b.degree < 3 || edge.length > 45) continue;
      // a、b 分別在同一條分隔道路的兩側（同名或互為對面，而且方向相反）
      let crossing = false;
      for (const da of duals(a)) {
        for (const db of duals(b)) {
          if (da.edge === edge || db.edge === edge || da.edge === db.edge) continue;
          const sameRoad = (da.edge.name && da.edge.name === db.edge.name) || da.edge.partner === db.edge || db.edge.partner === da.edge;
          if (!sameRoad) continue;
          const ua = edgeDirection(da.edge);
          const ub = edgeDirection(db.edge);
          if (ua[0] * ub[0] + ua[1] * ub[1] < -0.6) crossing = true;
        }
      }
      if (crossing) edge.internal = true;
    }
    // 用內部路段把路口串成一群
    const parent = this.junctions.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (const edge of this.edges) if (edge.internal) parent[find(edge.a.id)] = find(edge.b.id);
    const groups = new Map();
    for (const j of this.junctions) {
      if (j.degree < 3) continue;
      const root = find(j.id);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(j);
    }
    for (const members of groups.values()) {
      const cluster = { id: this.clusters.length, junctions: members, x: 0, z: 0, signal: false };
      for (const j of members) {
        cluster.x += j.x / members.length;
        cluster.z += j.z / members.length;
        j.cluster = cluster;
      }
      this.clusters.push(cluster);
    }
  }

  /** 紅綠燈：路口本身或附近有紅綠燈標記；同一個路口群共用 */
  _findSignals() {
    for (const j of this.junctions) {
      if (j.degree < 3) continue;
      let signal = (j.flags & NODE_SIGNAL) !== 0;
      for (const end of j.ends) {
        for (const mark of end.edge.marks) {
          if (!(mark.flags & NODE_SIGNAL)) continue;
          const d = end.atStart ? mark.s : end.edge.length - mark.s;
          if (d <= SIGNAL_REACH || end.edge.internal) signal = true;
        }
        const other = end.atStart ? end.edge.b : end.edge.a;
        if (other.degree <= 2 && other.flags & NODE_SIGNAL && end.edge.length <= SIGNAL_REACH) signal = true;
      }
      if (signal) j.cluster.signal = true;
    }
    for (const j of this.junctions) if (j.cluster) j.signal = j.cluster.signal;
  }

  /** 道路兩側：人行道（主要道路）、分隔島（雙向分隔道路的內側） */
  _assignSides() {
    for (const e of this.edges) {
      if (e.internal || e.rank <= 1 || e.raised) continue;
      const walkWidth = e.walkWidth ?? (e.rank >= 4 ? 4 : 3); // [路寬] 空間不夠的路段人行道會窄一點
      const tag = e.road.sidewalk;
      if (e.rank >= 3) {
        e.right = { kind: 'sidewalk', width: walkWidth };
        if (e.dual) {
          if (e.median > 0.6) e.left = { kind: 'median', width: Math.min(e.median / 2, 12) };
        } else {
          e.left = { kind: 'sidewalk', width: walkWidth };
        }
        if (tag === 'no' || tag === 'none') e.left = e.right = null;
        else if (tag === 'right' && !e.dual) e.left = null;
        else if (tag === 'left' && !e.dual) e.right = null;
      } else if (tag === 'both' || tag === 'left' || tag === 'right') {
        if (tag !== 'left') e.right = { kind: 'sidewalk', width: 2 };
        if (tag !== 'right') e.left = { kind: 'sidewalk', width: 2 };
      }
    }
  }

  /** 斑馬線、停止線、標線的起訖範圍 */
  _placeCrossings() {
    const used = new Set();
    for (const j of this.junctions) {
      for (const end of j.ends) {
        const e = end.edge;
        const fromEnd = (s) => (end.atStart ? s : e.length - s);
        if (j.degree < 3 || e.internal) {
          // 不是路口（路段接續、死巷）：標線畫到底；轉彎處稍微退一點
          const back = j.degree === 2 ? end.clear * 0.5 : 0;
          if (end.atStart) e.markFrom = Math.max(e.markFrom, back);
          else e.markTo = Math.min(e.markTo, e.length - back);
          continue;
        }
        const clear = end.clear;
        // 這個路口附近（路緣轉角外 18 公尺內）有斑馬線標記
        let cross = null;
        for (const mark of e.marks) {
          if (!(mark.flags & NODE_CROSSING)) continue;
          const d = fromEnd(mark.s);
          if (d < clear - 3 || d > clear + 18) continue;
          if (cross === null || d < cross) cross = d;
          used.add(mark);
        }
        if (cross === null && j.signal && e.rank >= 2) cross = clear + CROSSWALK_GAP + CROSSWALK_WIDTH / 2;
        let outer = clear + 1; // 標線從這裡開始
        if (cross !== null) {
          const center = Math.max(cross, clear + CROSSWALK_GAP + CROSSWALK_WIDTH / 2);
          if (center + CROSSWALK_WIDTH / 2 < e.length - 2) {
            e.crosswalks.push({ s: fromEnd(center) });
            outer = center + CROSSWALK_WIDTH / 2 + STOP_GAP;
          }
        } else if (j.signal) {
          outer = clear + 1.5;
        }
        // 停止線：只畫在開進路口的那半邊
        // [北台灣] 兩個路口靠得很近、中間只有一小段路：線會落在另一個路口裡面，不畫
        const far = end.atStart ? e.endEnd : e.startEnd;
        const inside = e.length - outer < (far.junction.degree >= 3 ? far.clear : 0) + 0.3;
        if ((cross !== null || j.signal) && !inside) {
          const incomingRight = !end.atStart; // 在終點：順著 a→b 開進路口，靠右（中線右邊）
          const { mid } = travelSpan(e);
          if (!e.oneway) e.stopLines.push({ s: fromEnd(outer), from: incomingRight ? mid : -e.half, to: incomingRight ? e.half : mid });
          else if (!end.atStart) e.stopLines.push({ s: fromEnd(outer), from: -e.half, to: e.half });
          outer += 0.5;
        }
        if (end.atStart) e.markFrom = Math.max(e.markFrom, outer);
        else e.markTo = Math.min(e.markTo, e.length - outer);
      }
    }
    // 路段中間的斑馬線
    for (const e of this.edges) {
      if (e.internal) continue;
      for (const mark of e.marks) {
        if (!(mark.flags & NODE_CROSSING) || used.has(mark)) continue;
        if (mark.s < 6 || mark.s > e.length - 6) continue;
        e.crosswalks.push({ s: mark.s, mid: true });
        this.midCrossings.push({ edge: e, s: mark.s });
      }
    }
  }

  /**
   * [路寬] 路邊停車格：一格 BAY_LENGTH 公尺，每一格都是直的長方形。
   * 避開路口（轉角、停止線、旁邊接進來的路 BAY_CORNER 公尺內）、彎道、斑馬線和公車站牌。
   * 每一邊連續的一排放在 e.bayRuns：{ side, sign, from, to, count, bays }
   */
  _placeBays(taken) {
    const stops = this.map.points?.busStops ?? [];
    const near = this._segmentGrid();
    const a = { x: 0, z: 0, tx: 1, tz: 0 };
    const b = { x: 0, z: 0, tx: 1, tz: 0 };
    const half = BAY_LENGTH / 2;
    for (const e of this.edges) {
      e.bayRuns = [];
      const middle = travelSpan(e).mid;
      for (const side of ['right', 'left']) {
        const key = side === 'right' ? 'parkRight' : 'parkLeft';
        if (!e[key]) continue;
        const sign = side === 'right' ? 1 : -1;
        const from = Math.max(this.trim(e, true, side), e.markFrom) + BAY_CORNER;
        const to = Math.min(e.length - this.trim(e, false, side), e.markTo) - BAY_CORNER;
        const blocked = e.crosswalks.map((c) => [c.s - 6, c.s + 6]);
        for (let i = 0; i < stops.length; i += 2) {
          const s = nearestS(e.line, stops[i], stops[i + 1], e.half + 9);
          if (s !== null) blocked.push([s - BAY_BUS_STOP, s + BAY_BUS_STOP]);
        }
        const off = sign * (e.half - PARK / 2);
        // 順著那一側的車流方向停：雙向道路的左邊車頭朝反方向
        const dir = side === 'left' && !e.oneway ? -1 : 1;
        let run = null;
        for (let at = from; at + BAY_LENGTH <= to; ) {
          const end = at + BAY_LENGTH;
          let bay = null;
          if (!blocked.some(([u, v]) => u < end && v > at) && bendBetween(e.line, at, end) <= BAY_STRAIGHT && bendBetween(e.line, at - BAY_CORNER, end + BAY_CORNER) <= BAY_BEND) {
            // 方向用這一格頭尾連成的直線
            e.line.at(at, a);
            e.line.at(end, b);
            const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
            const tx = (b.x - a.x) / length;
            const tz = (b.z - a.z) / length;
            const x = (a.x + b.x) / 2 - tz * off;
            const z = (a.z + b.z) / 2 + tx * off;
            if (!nearCorner(near, e, x, z, tx, tz, half) && !taken?.(x, z)) bay = { x, z, yaw: Math.atan2(-tx * dir, -tz * dir), edge: e, s: at + half, side, tx, tz };
          }
          if (!bay) {
            run = null;
            at += 1;
            continue;
          }
          if (!run) {
            run = { side, sign, from: at, to: at, count: 0, bays: [] };
            e.bayRuns.push(run);
          }
          run.bays.push(bay);
          run.count++;
          run.to = end;
          this.bays.push(bay);
          at = end;
        }
        if (!e.bayRuns.some((r) => r.side === side)) e[key] = 0; // 一格都放不下：這一邊還給車道
      }
      // 停車格拿掉後中線會移動，停止線跟著改
      const { mid } = travelSpan(e);
      if (mid !== middle) {
        for (const stop of e.stopLines) {
          if (stop.from === middle) stop.from = mid;
          if (stop.to === middle) stop.to = mid;
        }
      }
    }
  }

  /** [路寬] 所有路段的每一小段，依位置分格（找停車格旁邊有哪些路）：回傳 (x, z) 附近的小段 */
  _segmentGrid() {
    const SIZE = 40;
    const cells = new Map();
    for (const e of this.edges) {
      if (e.raised) continue;
      const { x, z, count } = e.line;
      const reach = e.half + BAY_CORNER + BAY_LENGTH;
      for (let i = 0; i < count - 1; i++) {
        const item = { e, ax: x[i], az: z[i], bx: x[i + 1], bz: z[i + 1] };
        const x1 = Math.floor((Math.max(x[i], x[i + 1]) + reach) / SIZE);
        const z1 = Math.floor((Math.max(z[i], z[i + 1]) + reach) / SIZE);
        for (let ix = Math.floor((Math.min(x[i], x[i + 1]) - reach) / SIZE); ix <= x1; ix++) {
          for (let iz = Math.floor((Math.min(z[i], z[i + 1]) - reach) / SIZE); iz <= z1; iz++) {
            const k = ix * 100000 + iz;
            if (!cells.has(k)) cells.set(k, []);
            cells.get(k).push(item);
          }
        }
      }
    }
    return (px, pz) => cells.get(Math.floor(px / SIZE) * 100000 + Math.floor(pz / SIZE)) ?? [];
  }

  /** [路寬] (x, z) 附近 range 公尺內的停車格，近的在前面（自己的車找車位用） */
  baysNear(x, z, range) {
    const far = this.elsewhere?.(x, z, range); // [北台灣] 信義區外面（region/farCurb.js）
    if (far) return far;
    const list = [];
    for (const bay of this.bays) {
      if (Math.abs(bay.x - x) > range || Math.abs(bay.z - z) > range) continue;
      list.push({ d: Math.hypot(bay.x - x, bay.z - z), x: bay.x, z: bay.z, yaw: bay.yaw });
    }
    return list.sort((a, b) => a.d - b.d);
  }

  /** 一個路段某一端的「路緣轉角」退縮距離：side 是以 a→b 方向看的左右（'left'|'right'） */
  trim(edge, atStart, side) {
    const end = atStart ? edge.startEnd : edge.endEnd;
    if (end.junction.degree < 3) return 0;
    // 在終點時，路段的右邊 = 從路口看出去的左邊
    if (atStart) return side === 'right' ? end.clearRight : end.clearLeft;
    return side === 'right' ? end.clearLeft : end.clearRight;
  }
}

/** 折線上離 (x, z) 最近的點的 s；比 reach 遠回傳 null */
function nearestS(line, x, z, reach) {
  let best = reach * reach;
  let found = null;
  for (let i = 0; i < line.count - 1; i++) {
    const ax = line.x[i];
    const az = line.z[i];
    const dx = line.x[i + 1] - ax;
    const dz = line.z[i + 1] - az;
    const len2 = dx * dx + dz * dz || 1;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / len2, 0, 1);
    const d = (ax + dx * t - x) ** 2 + (az + dz * t - z) ** 2;
    if (d < best) {
      best = d;
      found = line.s[i] + Math.sqrt(len2) * t;
    }
  }
  return found;
}

function edgeDirection(edge) {
  const { x, z, count } = edge.line;
  const dx = x[count - 1] - x[0];
  const dz = z[count - 1] - z[0];
  const length = Math.hypot(dx, dz) || 1;
  return [dx / length, dz / length];
}

export { CROSSWALK_WIDTH };
