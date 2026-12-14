import { Polyline, lanesPerDirection } from '../world/xinyi/RoadGraph.js';
import { clamp } from '../utils/math.js';

const STRAIGHT = 0.42; // 轉向角小於這個（弧度）算直走
const UTURN = 2.4; // 大於這個算迴轉
const STEP = 1.5; // 路徑取樣間距（和 TrafficSystem 一樣）
const SIGNAL_ARM = 3;
const SHIFT_RATIO = 5; // 路口直走要往旁邊錯開 1 公尺時，至少用幾公尺的距離慢慢移過去
const NARROW_LANE = 3.4; // 單一車道寬度不超過這個的雙向道路算窄巷
const NARROW_SETBACK = 2.5; // 窄巷的停止線往後退幾公尺
const WALK_COVERED = 0.3; // 車道有超過這個比例壓在人行道或分隔島上，NPC 就不開
const CURB_CLEAR = 1.1; // 轉彎時車身內側離路緣至少多遠（半個車寬再多一點） // 紅綠燈橫桿長度
/** 不同等級道路的速度倍率（巷子開慢一點，大馬路開快一點） */
const SPEED = { 1: 0.55, 2: 0.8, 3: 1, 4: 1.1, 5: 1.2, 6: 1.3 };

/** 往右平移的折線（right normal = (-tz, tx)，轉角用斜接） */
function offsetLine(line, offset) {
  const { x, z, count } = line;
  const xs = new Array(count);
  const zs = new Array(count);
  for (let i = 0; i < count; i++) {
    let tx = 0;
    let tz = 0;
    if (i > 0) {
      const dx = x[i] - x[i - 1];
      const dz = z[i] - z[i - 1];
      const l = Math.hypot(dx, dz) || 1;
      tx += dx / l;
      tz += dz / l;
    }
    if (i < count - 1) {
      const dx = x[i + 1] - x[i];
      const dz = z[i + 1] - z[i];
      const l = Math.hypot(dx, dz) || 1;
      tx += dx / l;
      tz += dz / l;
    }
    const l = Math.hypot(tx, tz) || 1;
    tx /= l;
    tz /= l;
    let scale = 1;
    if (i > 0 && i < count - 1) {
      const dx = x[i + 1] - x[i];
      const dz = z[i + 1] - z[i];
      scale = 1 / Math.max(0.5, (tx * dx + tz * dz) / (Math.hypot(dx, dz) || 1));
    }
    xs[i] = x[i] - tz * offset * scale;
    zs[i] = z[i] + tx * offset * scale;
  }
  return new Polyline(xs, zs);
}

/** 從 a 轉到 b 的角度（往右為正；x 往東、z 往南） */
function turnAngle(ax, az, bx, bz) {
  return Math.atan2(ax * bz - az * bx, ax * bx + az * bz);
}

/**
 * 真實道路的車道網（給 TrafficSystem 用）：
 *   每個路段依車道數分成一條條車道（台灣靠右行駛），車道停在停止線前；
 *   路口（同一個路口群算一個）用平滑曲線把進來的車道接到出去的車道。
 *
 *   node { index, x, z, exits, approaches, exitGroups, approachGroups, signalized, signals }
 *   lane { index, edge, forward, k（0 = 最左邊）, count, line, length, from, to, x0, z0, x1, z1,
 *          tx0, tz0（起點方向）, tx1, tz1（終點方向）, width, curbGap（到右側路緣）, speed, rank, group（紅綠燈組）}
 */
export class OsmRoadNetwork {
  /** onSidewalk(x, z)：這一點在人行道上（紅綠燈桿只立在人行道上） */
  constructor(graph, { onSidewalk = () => true, isWalk = () => false } = {}) {
    this.graph = graph;
    this.onSidewalk = onSidewalk;
    this.isWalk = isWalk; // (x, z) 在人行道或分隔島上（轉彎路線不能切過去）
    this.nodes = [];
    this.lanes = [];

    // 靠得很近的兩個路口（中間那段路短到放不下停止線和斑馬線）：合併成一個大路口
    const parent = new Map();
    const find = (k) => {
      let p = parent.get(k) ?? k;
      if (p !== k) {
        p = find(p);
        parent.set(k, p);
      }
      return p;
    };
    const keyOf = (j) => j.cluster ?? j;
    const squeezed = new Set();
    for (const e of graph.edges) {
      if (e.internal || e.a === e.b || e.a.degree < 3 || e.b.degree < 3) continue;
      if (e.length > 32 || e.markTo - e.markFrom >= 3) continue;
      squeezed.add(e);
      const ka = find(keyOf(e.a));
      const kb = find(keyOf(e.b));
      if (ka !== kb) parent.set(ka, kb);
    }
    // 合併後的路口位置：所有成員路口的平均；有一個有紅綠燈就算有
    const members = new Map();
    for (const j of graph.junctions) {
      const root = find(keyOf(j));
      if (!members.has(root)) members.set(root, []);
      members.get(root).push(j);
    }

    const nodes = new Map();
    this._nodes = nodes;
    this._find = (j) => find(keyOf(j));
    const nodeOf = (j) => {
      const key = find(keyOf(j));
      let node = nodes.get(key);
      if (!node) {
        const group = members.get(key) ?? [j];
        let x = 0;
        let z = 0;
        let signal = false;
        for (const m of group) {
          x += m.x / group.length;
          z += m.z / group.length;
          if (m.cluster && m.cluster.signal) signal = true;
        }
        node = {
          index: this.nodes.length,
          x,
          z,
          exits: [],
          approaches: [],
          exitGroups: [],
          approachGroups: [],
          signalized: signal,
          signals: [],
          mainTx: 1, // 主要道路的方向（紅綠燈分組用）
          mainTz: 0,
        };
        nodes.set(key, node);
        this.nodes.push(node);
      }
      return node;
    };

    for (const e of graph.edges) {
      if (e.internal || squeezed.has(e) || e.a === e.b || e.length < 0.5) continue;
      let s0 = e.markFrom;
      let s1 = e.markTo;
      if (s1 - s0 < 1) {
        const mid = clamp((s0 + s1) / 2, 0.5, e.length - 0.5);
        s0 = Math.max(0, mid - 0.5);
        s1 = Math.min(e.length, mid + 0.5);
      }
      // 車道數和寬度跟路面標線一模一樣（標線把路面平均分成幾條）
      const perDirection = lanesPerDirection(e);
      const w = (e.oneway ? 2 * e.half : e.half) / perDirection;
      for (const forward of e.oneway ? [true] : [true, false]) {
        const center = forward ? e.line.slice(s0, s1) : e.line.slice(s1, s0);
        if (center.length < 0.3) continue;
        const from = nodeOf(forward ? e.a : e.b);
        const to = nodeOf(forward ? e.b : e.a);
        const group = [];
        for (let k = 0; k < perDirection; k++) {
          // 雙向道路：從中線往右數；單行道：從左邊路緣往右數
          const offset = e.oneway ? -e.half + (k + 0.5) * w : (k + 0.5) * w;
          const line = offsetLine(center, offset);
          const n = line.count;
          let minX = Infinity;
          let maxX = -Infinity;
          let minZ = Infinity;
          let maxZ = -Infinity;
          for (let i = 0; i < n; i++) {
            minX = Math.min(minX, line.x[i]);
            maxX = Math.max(maxX, line.x[i]);
            minZ = Math.min(minZ, line.z[i]);
            maxZ = Math.max(maxZ, line.z[i]);
          }
          const start = line.at(0);
          const end = line.at(line.length);
          const lane = {
            index: this.lanes.length,
            edge: e,
            forward,
            k,
            count: perDirection,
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
            width: w,
            curbGap: (perDirection - 1 - k) * w + w / 2,
            speed: SPEED[e.rank] ?? 1,
            rank: e.rank,
            // NPC 車會不會開進來（沒名字的服務道路多半是車道出入口、公園道路；穿過建築的窄巷會撞牆）
            ai: !e.road.noCars && !(e.kind === 'service' && !e.name) && !e.throughBuilding,
            group: 'ns',
            siblings: group,
          };
          group.push(lane);
          this.lanes.push(lane);
          from.exits.push(lane);
          to.approaches.push(lane);
        }
        if (group.length) {
          from.exitGroups.push(group);
          to.approachGroups.push(group);
        }
      }
    }

    // 被人行道或分隔島蓋住大半的車道（OSM 上兩條路靠太近，例如主線旁邊的連絡道）：NPC 不開進去，
    // 不然看起來就是開上人行道或分隔島
    for (const lane of this.lanes) {
      if (!lane.ai) continue;
      let covered = 0;
      let samples = 0;
      for (let s = 0; s <= lane.length; s += 2) {
        const p = lane.line.at(s);
        samples++;
        if (this.isWalk(p.x, p.z)) covered++;
      }
      if (covered / samples > WALK_COVERED) lane.ai = false;
    }

    // 死巷：開到底只能迴轉（車子不會往裡面開，也不在裡面出生）
    for (const lane of this.lanes) {
      lane.deadEnd = lane.to.exitGroups.every((group) => group[0].edge === lane.edge);
    }
    // NPC 只在「開得進去也開得出來」的最大一群車道裡開（不會開進死巷、公園道路卡住）
    this._markCore();

    // 紅綠燈分組：和主要道路（等級最高的進入方向）平行的一組（'ns'），交叉的一組（'ew'）
    for (const node of this.nodes) {
      if (node.approachGroups.length < 2) node.signalized = false;
      if (!node.signalized) continue;
      let main = null;
      for (const group of node.approachGroups) {
        const lane = group[0];
        if (!main || lane.rank > main.rank || (lane.rank === main.rank && lane.length > main.length)) main = lane;
      }
      node.mainTx = main.tx1;
      node.mainTz = main.tz1;
      for (const group of node.approachGroups) {
        const lane = group[0];
        const parallel = Math.abs(lane.tx1 * main.tx1 + lane.tz1 * main.tz1) >= 0.6;
        for (const l of group) l.group = parallel ? 'ns' : 'ew';
      }
    }
  }

  /**
   * 路邊停的車（巷子兩旁、出生點旁邊那台）會擋到哪些車道：標記起來，AI 司機不會開進去
   * （真的司機會繞過去，這裡先簡單處理）。cars：[{ type, x, z }]
   */
  markParked(cars) {
    const out = { s: 0, x: 0, z: 0 };
    for (const car of cars) {
      if (car.type === 'scooter') continue; // 機車停在人行道上
      for (const lane of this.lanes) {
        if (car.x < lane.minX - 3 || car.x > lane.maxX + 3 || car.z < lane.minZ - 3 || car.z > lane.maxZ + 3) continue;
        if (lateralDistance(lane.line, car.x, car.z, out) < 2.1) lane.blocked = true;
      }
    }
  }

  /** 路口（或路口群）對應的節點；沒有車道經過的路口給一個沒有紅綠燈的替身 */
  nodeFor(junction) {
    return this._nodes.get(this._find(junction)) ?? { signalized: false, x: junction.x, z: junction.z };
  }

  /** 方向 (tx, tz) 的道路屬於哪一組紅綠燈：和主要道路平行為 'ns'，交叉為 'ew' */
  groupFor(node, tx, tz) {
    if (node.mainTx === undefined) return 'ns';
    return Math.abs(tx * node.mainTx + tz * node.mainTz) >= 0.6 ? 'ns' : 'ew';
  }

  /**
   * 從 lane 開到路口後要轉去哪一條車道：直走機會最大，右轉其次，左轉最少。
   * 不迴轉；死巷開到底停下來（turn = 'stop'）。
   */
  chooseNext(lane, rand, avoidRight = false, big = false) {
    const node = lane.to;
    const options = [];
    let total = 0;
    let sharp = null;
    let sharpAngle = 0;
    for (const group of node.exitGroups) {
      const first = group[0];
      if (first.edge === lane.edge) continue; // 同一條路掉頭
      if (lane.core && !first.core) continue; // 不開進死巷、公園道路、私人道路
      const angle = turnAngle(lane.tx1, lane.tz1, first.tx0, first.tz0);
      if (Math.abs(angle) > UTURN) {
        // 髮夾彎：沒有別條路可走時才走
        sharp = group;
        sharpAngle = angle;
        continue;
      }
      const turn = Math.abs(angle) < STRAIGHT ? 'straight' : angle > 0 ? 'right' : 'left';
      let weight = turn === 'straight' ? 1 : turn === 'right' ? 0.45 : 0.3;
      weight *= first.rank >= 3 ? 1 : first.rank === 2 ? 0.45 : 0.12;
      if (first.deadEnd) weight *= 0.03;
      if (!first.core) weight *= 0.05;
      if (big && (first.rank <= 1 || first.width < 3)) weight *= 0.03; // 卡車、公車不進窄巷
      if (big && turn !== 'straight') weight *= 0.35; // 大車轉彎不方便，盡量直走
      if (group.every((l) => l.blocked)) weight *= 0.02; // 整個方向都被路邊停車擋住
      if (turn === 'right' && avoidRight) weight *= 0.2;
      // 車道紀律：內側車道不右轉、外側車道不左轉（真的沒得選才轉）
      if (lane.count > 1 && turn === 'right' && lane.k < lane.count - 1) weight *= 0.15;
      if (lane.count > 1 && turn === 'left' && lane.k > 0) weight *= 0.15;
      options.push({ group, turn, weight });
      total += weight;
    }
    if (options.length === 0) {
      if (!sharp) return { turn: 'stop', lane };
      return sharpAngle > 0 ? { turn: 'right', lane: sharp[sharp.length - 1] } : { turn: 'left', lane: sharp[0] };
    }
    let roll = rand.next() * total;
    let pick = options[options.length - 1];
    for (const option of options) {
      roll -= option.weight;
      if (roll <= 0) {
        pick = option;
        break;
      }
    }
    const { group, turn } = pick;
    let k;
    if (turn === 'right') k = group.length - 1;
    else if (turn === 'left') k = 0;
    else k = lane.count > 1 ? Math.round((lane.k * (group.length - 1)) / (lane.count - 1)) : Math.floor(rand.next() * group.length);
    k = clamp(k, 0, group.length - 1);
    // 這條車道被路邊停車擋住：換到最近的另一條
    if (group[k].blocked) {
      for (let d = 1; d < group.length; d++) {
        if (k - d >= 0 && !group[k - d].blocked) {
          k -= d;
          break;
        }
        if (k + d < group.length && !group[k + d].blocked) {
          k += d;
          break;
        }
      }
    }
    return { turn, lane: group[k] };
  }

  /**
   * 把車子要走的路徑寫進 path：目前車道剩下的部分 → 穿過路口的曲線 → 下一條車道。
   * 回傳停止線、轉彎起訖（路徑上的距離）與轉彎速度。
   */
  buildPath(path, lane, entryX, entryZ, choice, minRadius = 0) {
    path.clear();
    const line = lane.line;
    let best = Infinity;
    let entryS = 0;
    for (let i = 0; i < line.count - 1; i++) {
      const ax = line.x[i];
      const az = line.z[i];
      const dx = line.x[i + 1] - ax;
      const dz = line.z[i + 1] - az;
      const l2 = dx * dx + dz * dz || 1;
      const t = clamp(((entryX - ax) * dx + (entryZ - az) * dz) / l2, 0, 1);
      const d = Math.hypot(ax + dx * t - entryX, az + dz * t - entryZ);
      if (d < best) {
        best = d;
        entryS = line.s[i] + Math.sqrt(l2) * t;
      }
    }
    path.push(entryX, entryZ);
    if (choice.turn === 'stop') {
      appendLine(path, line, entryS);
      const stopS = Math.max(0, path.length - 0.3);
      return { stopS, turnStartS: Infinity, turnEndS: Infinity, turnSpeed: Infinity, conn: { entryX: lane.x1, entryZ: lane.z1 } };
    }

    const next = choice.lane;
    const angle = turnAngle(lane.tx1, lane.tz1, next.tx0, next.tz0);
    // 直走但下一條車道往旁邊錯開很多（路口兩邊的車道沒對齊）：提早開始換線、晚一點接上，
    // 不要在路口裡急轉成 S 形（機車、車子跟不上就會歪掉）
    let back = 0;
    let fwd = 0;
    if (Math.abs(angle) < STRAIGHT) {
      const dx = next.x0 - lane.x1;
      const dz = next.z0 - lane.z1;
      const side = Math.abs(-dx * lane.tz1 + dz * lane.tx1);
      const ahead = Math.max(0, dx * lane.tx1 + dz * lane.tz1);
      const want = side * SHIFT_RATIO;
      if (side > 0.8 && ahead < want) {
        const extra = want - ahead;
        back = clamp(extra / 2, 0, Math.max(0, lane.length - entryS - 0.5));
        fwd = clamp(extra - back, 0, next.length * 0.5);
      }
    }
    appendLine(path, line, entryS, lane.length - back);
    // 停止線還是在原本車道的盡頭；窄的雙向巷子再往後退一點，留空間給轉進來的車（車身會甩到對向車道）
    const narrow = !lane.edge.oneway && lane.count === 1 && lane.width <= NARROW_LANE;
    const stopS = Math.max(0, path.length + back - 0.3 - (narrow ? NARROW_SETBACK : 0));
    const turnStartS = path.length;
    const from = back > 0 ? line.at(lane.length - back) : { x: lane.x1, z: lane.z1, tx: lane.tx1, tz: lane.tz1 };
    const to = fwd > 0 ? next.line.at(fwd) : { x: next.x0, z: next.z0, tx: next.tx0, tz: next.tz0 };
    const chord = Math.hypot(to.x - from.x, to.z - from.z);
    let radius = Infinity;
    if (chord > 0.3) radius = this._turnCurve(path, from, to, angle, chord, minRadius);
    const turnEndS = path.length;
    appendLine(path, next.line, fwd);

    let turnSpeed = Infinity;
    if (Math.abs(angle) >= STRAIGHT) turnSpeed = clamp(Math.sqrt(2.4 * radius), 3.2, 11);
    return { stopS, turnStartS, turnEndS, turnSpeed, conn: { entryX: to.x, entryZ: to.z } };
  }

  /**
   * 路口裡從 lane 的終點接到 next 的起點的曲線（加進 path），回傳轉彎半徑。
   * 轉彎時先沿原方向開到兩條車道延長線的交點附近才開始轉；曲線（加上半個車寬）碰到人行道或分隔島，
   * 就把彎收小一點，不會切過轉角的人行道。
   */
  _turnCurve(path, from, to, angle, chord, minRadius = 0) {
    const ax = from.x;
    const az = from.z;
    const atx = from.tx;
    const atz = from.tz;
    const bx = to.x;
    const bz = to.z;
    const btx = to.tx;
    const btz = to.tz;
    const theta = Math.abs(angle);
    const det = atx * btz - btx * atz;
    if (theta >= STRAIGHT && Math.abs(det) > 0.15) {
      const dx = bx - ax;
      const dz = bz - az;
      const u = (dx * btz - btx * dz) / det; // 交點在 lane 終點前方多遠
      const v = (atx * dz - dx * atz) / det; // 交點在 next 起點後方多遠
      if (u > 0.3 && v > 0.3) {
        const ix = ax + atx * u;
        const iz = az + atz * u;
        const inside = angle > 0 ? 1 : -1; // 右轉時彎的內側在右邊
        const tanHalf = Math.tan(theta / 2);
        const k = (4 / 3) * Math.tan(theta / 4);
        const pts = [];
        let L = Math.min(u, v);
        for (let attempt = 0; ; attempt++) {
          const radius = L / tanHalf;
          const p0x = ix - atx * L;
          const p0z = iz - atz * L;
          const p3x = ix + btx * L;
          const p3z = iz + btz * L;
          const h = radius * k;
          const p1x = p0x + atx * h;
          const p1z = p0z + atz * h;
          const p2x = p3x - btx * h;
          const p2z = p3z - btz * h;
          const n = Math.max(4, Math.ceil((radius * theta) / STEP) + 1);
          pts.length = 0;
          let hit = false;
          for (let i = 1; i <= n; i++) {
            const t = i / n;
            const s = 1 - t;
            const x = s * s * s * p0x + 3 * s * s * t * p1x + 3 * s * t * t * p2x + t * t * t * p3x;
            const z = s * s * s * p0z + 3 * s * s * t * p1z + 3 * s * t * t * p2z + t * t * t * p3z;
            pts.push(x, z);
            if (hit) continue;
            let tx = 3 * s * s * (p1x - p0x) + 6 * s * t * (p2x - p1x) + 3 * t * t * (p3x - p2x);
            let tz = 3 * s * s * (p1z - p0z) + 6 * s * t * (p2z - p1z) + 3 * t * t * (p3z - p2z);
            const len = Math.hypot(tx, tz) || 1;
            tx /= len;
            tz /= len;
            if (this.isWalk(x, z) || this.isWalk(x - tz * inside * CURB_CLEAR, z + tx * inside * CURB_CLEAR)) hit = true;
          }
          if (!hit || attempt >= 6 || L * 0.72 < Math.max(1.2, minRadius * tanHalf)) {
            // 直線部分也要每 1.5 公尺一個點（前方有沒有人、車是沿著路徑上的點檢查的）
            if (u - L > 0.25) path.line(ax, az, p0x, p0z);
            for (let i = 0; i < pts.length; i += 2) path.push(pts[i], pts[i + 1]);
            if (v - L > 0.25) path.line(p3x, p3z, bx, bz);
            return radius;
          }
          L *= 0.72;
        }
      }
    }
    // 直走（或兩條車道幾乎平行）：一般的三次曲線
    const d = Math.max(1, chord * 0.42);
    const p1x = ax + atx * d;
    const p1z = az + atz * d;
    const p2x = bx - btx * d;
    const p2z = bz - btz * d;
    const n = Math.max(4, Math.ceil((chord * 1.2) / STEP));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const s = 1 - t;
      const a = s * s * s;
      const b = 3 * s * s * t;
      const c = 3 * s * t * t;
      const e = t * t * t;
      path.push(a * ax + b * p1x + c * p2x + e * bx, a * az + b * p1z + c * p2z + e * bz);
    }
    return chord / (2 * Math.max(0.2, Math.sin(Math.min(theta, Math.PI * 0.95) / 2)));
  }

  /**
   * 「開得進去也開得出來」的車道：NPC 可以開的車道之間（不含掉頭）最大的強連通群（Tarjan，非遞迴）。
   * 標記 lane.core；不在裡面的（死巷、只進不出、公園道路）NPC 不會開進去，也不會在那裡出生。
   */
  _markCore() {
    const lanes = this.lanes;
    const n = lanes.length;
    const succs = lanes.map((lane) => {
      const out = [];
      if (!lane.ai) return out;
      for (const group of lane.to.exitGroups) {
        const first = group[0];
        if (first.edge === lane.edge || !first.ai) continue;
        if (Math.abs(turnAngle(lane.tx1, lane.tz1, first.tx0, first.tz0)) > UTURN) continue;
        for (const l of group) out.push(l.index);
      }
      return out;
    });
    const order = new Int32Array(n).fill(-1);
    const low = new Int32Array(n);
    const onStack = new Uint8Array(n);
    const comp = new Int32Array(n).fill(-1);
    const stack = [];
    const sizes = [];
    let counter = 0;
    for (let root = 0; root < n; root++) {
      if (order[root] !== -1 || !lanes[root].ai) continue;
      const work = [[root, 0]];
      order[root] = low[root] = counter++;
      stack.push(root);
      onStack[root] = 1;
      while (work.length) {
        const frame = work[work.length - 1];
        const v = frame[0];
        const list = succs[v];
        if (frame[1] < list.length) {
          const w = list[frame[1]++];
          if (order[w] === -1) {
            order[w] = low[w] = counter++;
            stack.push(w);
            onStack[w] = 1;
            work.push([w, 0]);
          } else if (onStack[w]) low[v] = Math.min(low[v], order[w]);
          continue;
        }
        work.pop();
        if (work.length) {
          const u = work[work.length - 1][0];
          low[u] = Math.min(low[u], low[v]);
        }
        if (low[v] === order[v]) {
          let size = 0;
          let w;
          do {
            w = stack.pop();
            onStack[w] = 0;
            comp[w] = sizes.length;
            size++;
          } while (w !== v);
          sizes.push(size);
        }
      }
    }
    let best = -1;
    for (let c = 0; c < sizes.length; c++) if (best < 0 || sizes[c] > sizes[best]) best = c;
    let count = 0;
    for (const lane of lanes) {
      lane.core = lane.ai && comp[lane.index] === best;
      if (lane.core) count++;
    }
    this.coreLanes = count;
  }

  /** 車道上距離 along 的位置與方向（出生用） */
  pointOnLane(lane, along, out) {
    return lane.line.at(along, out);
  }

  /**
   * 紅綠燈的位置（台灣的燈多半在路口對面）：每個進入方向，在「過了路口的右前方」人行道上立一支燈桿，
   * 橫桿往左伸到車道上方，燈箱面向駛來的車。停在停止線的車也看得到。
   */
  signalPlacements(heightAt) {
    const list = [];
    this.skippedSignals = 0;
    // 從 (bx, bz) 沿著方向 (tx, tz) 往前 forwards、往右 laterals 找一個在人行道上、旁邊還沒有燈桿的位置
    const search = (bx, bz, tx, tz, laterals, forwards) => {
      for (const f of forwards) {
        for (const extra of laterals) {
          const x = bx - tz * extra + tx * f;
          const z = bz + tx * extra + tz * f;
          if (!this.onSidewalk(x, z)) continue;
          if (list.some((q) => Math.hypot(q.x - x, q.z - z) < 2.2)) continue;
          return { x, z, tx, tz };
        }
      }
      return null;
    };
    for (const node of this.nodes) {
      if (!node.signalized) continue;
      for (const group of node.approachGroups) {
        const lane = group[group.length - 1]; // 最右邊的車道
        // 1) 路口對面、方向最接近直走的出口：過了斑馬線的右手邊人行道
        let exit = null;
        let best = STRAIGHT;
        for (const g of node.exitGroups) {
          if (g[0].edge === lane.edge) continue;
          const a = Math.abs(turnAngle(lane.tx1, lane.tz1, g[0].tx0, g[0].tz0));
          if (a < best) {
            best = a;
            exit = g;
          }
        }
        let spot = null;
        if (exit) {
          const out = exit[exit.length - 1];
          spot = search(out.x0 - out.tz0 * out.curbGap, out.z0 + out.tx0 * out.curbGap, out.tx0, out.tz0, [0.7, 1.3, 2, 2.8], [0.6, 2, 3.5, 5]);
        } else {
          // 2) T 字路口的直線方向沒有路：燈桿立在對面的人行道上
          let half = 4;
          for (const g of node.exitGroups) if (g[0].edge !== lane.edge) half = Math.max(half, g[0].edge.half);
          const ahead = (node.x - lane.x1) * lane.tx1 + (node.z - lane.z1) * lane.tz1;
          const d = Math.max(3, ahead + half);
          const bx = lane.x1 + lane.tx1 * d - lane.tz1 * lane.curbGap;
          const bz = lane.z1 + lane.tz1 * d + lane.tx1 * lane.curbGap;
          spot = search(bx, bz, lane.tx1, lane.tz1, [0, 0.7, 1.4, 2.2], [0.7, 1.5, 2.5]);
        }
        // 3) 對面找不到地方：立在路口這一側（停止線前方的右手邊）
        if (!spot) spot = search(lane.x1 - lane.tz1 * lane.curbGap, lane.z1 + lane.tx1 * lane.curbGap, lane.tx1, lane.tz1, [0.7, 1.3, 2], [1, 2.5, 0, 4]);
        if (!spot) {
          this.skippedSignals++;
          continue;
        }
        list.push({ node, group: lane.group, x: spot.x, y: heightAt(spot.x, spot.z), z: spot.z, yaw: Math.atan2(-spot.tx, -spot.tz) });
      }
    }
    return { armLength: SIGNAL_ARM, list };
  }
}

/** 點 (x, z) 到折線的側向距離（點在折線範圍外時回傳 Infinity） */
function lateralDistance(line, x, z, out) {
  let best = Infinity;
  for (let i = 0; i < line.count - 1; i++) {
    const ax = line.x[i];
    const az = line.z[i];
    const dx = line.x[i + 1] - ax;
    const dz = line.z[i + 1] - az;
    const l2 = dx * dx + dz * dz;
    if (l2 < 1e-9) continue;
    const t = ((x - ax) * dx + (z - az) * dz) / l2;
    if ((t < 0 && i > 0) || (t > 1 && i < line.count - 2)) continue;
    if (t < -0.05 || t > 1.05) continue;
    const d = Math.abs((x - ax) * dz - (z - az) * dx) / Math.sqrt(l2);
    if (d < best) {
      best = d;
      out.s = line.s[i] + Math.sqrt(l2) * clamp(t, 0, 1);
    }
  }
  return best;
}

/** 把折線從 fromS 到 toS（預設終點），依取樣間距加進路徑 */
function appendLine(path, line, fromS, toS = line.length) {
  let px = path.x[path.count - 1];
  let pz = path.z[path.count - 1];
  for (let i = 1; i < line.count; i++) {
    if (line.s[i] <= fromS + 0.05) continue;
    if (line.s[i] >= toS - 0.05) {
      const end = line.at(toS);
      if (toS > fromS + 0.05) path.line(px, pz, end.x, end.z);
      return;
    }
    path.line(px, pz, line.x[i], line.z[i]);
    px = line.x[i];
    pz = line.z[i];
  }
}
