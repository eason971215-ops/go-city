import { clamp } from '../utils/math.js';
import { WAIT_INSET } from './SidewalkNetwork.js';

const CELL = 40; // 找最近人行道用的格子大小
const CROSS_REACH = 22; // 路口附近多遠以內的斑馬線算這個路口的
// [北台灣] 沒有人行道的巷子：行人走在路邊
const LANE_BAND = 1.5; // 走路的範圍多寬（從車道裡面到路的外緣）
const LANE_OUT = 0.1; // 平常走在路緣外面多遠（建築的牆離路緣 0.4 公尺）
const LANE_EDGE = 0.45; // 和 OsmPedestrianSystem 一樣：離範圍外緣多遠
const LANE_STEP = 1.5;
const LANE_MIN = 8; // 太短的不走

/** 折線上離 (x, z) 最近的點（只看 s0～s1 這一段）：s、往右為正的側向距離、切線方向 */
function projectLine(line, x, z, s0, s1, out) {
  let best = Infinity;
  const { x: xs, z: zs, s: ss, count } = line;
  for (let i = 0; i < count - 1; i++) {
    if (ss[i + 1] < s0 - 0.01 || ss[i] > s1 + 0.01) continue;
    const ax = xs[i];
    const az = zs[i];
    const dx = xs[i + 1] - ax;
    const dz = zs[i + 1] - az;
    const len2 = dx * dx + dz * dz;
    if (len2 < 1e-9) continue;
    const len = Math.sqrt(len2);
    const segS0 = Math.max(0, s0 - ss[i]);
    const segS1 = Math.min(len, s1 - ss[i]);
    const t = clamp((x - ax) * dx + (z - az) * dz, segS0 * len, segS1 * len) / len2;
    const px = ax + dx * t;
    const pz = az + dz * t;
    const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (d2 < best) {
      best = d2;
      out.s = ss[i] + len * t;
      out.tx = dx / len;
      out.tz = dz / len;
      out.lateral = (x - px) * -out.tz + (z - pz) * out.tx; // 右邊為正
    }
  }
  out.distance = Math.sqrt(best);
  return out;
}

/** 這條人行道的外框離 (x, z) 不到 r */
export function near(strip, x, z, r) {
  const dx = clamp(x, strip.minX, strip.maxX) - x;
  const dz = clamp(z, strip.minZ, strip.maxZ) - z;
  return dx * dx + dz * dz <= r * r;
}

/**
 * 真實地圖的人行道網：
 *   strip 一條人行道（某個路段的左邊或右邊），兩端各接一個轉角；
 *   corner 路口的一個轉角（兩條路的人行道在這裡相接），可以從這裡過斑馬線；
 *   crossing 一條斑馬線（有分隔島的大馬路會先走到分隔島、再過另一半）。
 */
export class OsmWalks {
  /** lanes（選用，北台灣的街道）：{ walkable(e) 這條巷子有沒有人走, blocked(x, z) 這一點是不是牆, island(e, side, s0, s1, width) 是不是夾在兩條路中間 } */
  constructor(graph, network, { surface, heightAt, runs = null, lanes = null }) {
    this.surface = surface;
    this.heightAt = heightAt;
    this.strips = [];
    this.corners = [];
    this.crossings = [];
    this.cells = new Map();
    this._p = { x: 0, z: 0, tx: 1, tz: 0 };

    const bySide = new Map();
    const sideKey = (e, side) => e.id * 2 + (side === 'right' ? 1 : 0);
    const stripOf = (e, side) => (e.internal ? null : bySide.get(sideKey(e, side)) ?? null);
    for (const e of graph.edges) {
      if (e.internal) continue;
      for (const side of ['left', 'right']) {
        const info = e[side];
        if (lanes && !info && lanes.walkable(e)) {
          const strip = this._laneStrip(graph, e, side, lanes);
          if (strip) bySide.set(sideKey(e, side), this._register(strip));
          continue;
        }
        if (info?.kind !== 'sidewalk') continue;
        let s0 = graph.trim(e, true, side);
        let s1 = e.length - graph.trim(e, false, side);
        // [路面] 頭尾壓到別條路車道、所以沒做出來的人行道，行人也不走（中間斷掉的一小段照走，像穿過巷口）
        // 中間斷掉超過 12 公尺（例如被另一條路整段蓋住）：只走最長的那一段，那一頭離路口太遠就不接轉角（走到底會掉頭）
        const built = runs?.get(sideKey(e, side));
        const detached = [false, false];
        if (built) {
          if (!built.length) continue;
          let a = built[0][0];
          let b = built[built.length - 1][1];
          if (built.some((r, i) => i > 0 && r[0] - built[i - 1][1] > 12)) [a, b] = built.reduce((best, r) => (r[1] - r[0] > best[1] - best[0] ? r : best));
          detached[0] = a - s0 > 8;
          detached[1] = s1 - b > 8;
          s0 = a;
          s1 = b;
        }
        if (s1 - s0 < 2) continue;
        if (lanes?.island?.(e, side, s0, s1, info.width)) continue;
        bySide.set(sideKey(e, side), this._register({ edge: e, line: e.line, side, s0, s1, half: e.half, width: info.width, detached }));
      }
    }

    // 轉角：路口每兩條相鄰的路之間一個
    const cornerAt = new Map();
    const p = { x: 0, z: 0 };
    for (const j of graph.junctions) {
      const n = j.ends.length;
      for (let k = 0; k < n; k++) {
        const E = j.ends[k];
        const R = j.ends[(k + 1) % n];
        let A = stripOf(E.edge, E.atStart ? 'right' : 'left'); // E 從路口看出去的右手邊
        let B = stripOf(R.edge, R.atStart ? 'left' : 'right'); // R 從路口看出去的左手邊
        if (A?.detached[E.atStart ? 0 : 1]) A = null; // [路面] 人行道沒有做到路口
        if (B?.detached[R.atStart ? 0 : 1]) B = null;
        if (!A && !B) continue;
        const corner = { index: this.corners.length, junction: j, order: k, A, B, crossings: [], node: network.nodeFor(j), x: 0, z: 0 };
        let count = 0;
        if (A) {
          A.corners[E.atStart ? 0 : 1] = corner;
          this.point(A, E.atStart ? A.s0 : A.s1, Math.min(A.width / 2, 1.6), p);
          corner.x += p.x;
          corner.z += p.z;
          count++;
        }
        if (B) {
          B.corners[R.atStart ? 0 : 1] = corner;
          this.point(B, R.atStart ? B.s0 : B.s1, Math.min(B.width / 2, 1.6), p);
          corner.x += p.x;
          corner.z += p.z;
          count++;
        }
        corner.x /= count;
        corner.z /= count;
        cornerAt.set(`${j.id}:${k}`, corner);
        this.corners.push(corner);
      }
    }

    // 斑馬線
    const seen = new Set();
    const crosswalkNear = (end) => {
      const e = end.edge;
      let best = null;
      for (const c of e.crosswalks) {
        if (c.mid) continue;
        const d = end.atStart ? c.s : e.length - c.s;
        if (d > end.clear + CROSS_REACH) continue;
        if (best === null || d < best.d) best = { s: c.s, d };
      }
      return best;
    };
    const onWalk = (p) => surface.topOffset(p[0], p[1]) >= 0;
    const add = (from, to, points, node, tx, tz, edge, free = false) => {
      if (!from || !to || from === to) return;
      // 等紅燈的位置（斑馬線兩端）要在人行道上
      // [路面] 轉角是圓弧路緣，斑馬線頭剛好在圓弧上時路緣比較後面：沿著斑馬線往外找，最多 2.5 公尺
      // 也可以沿著路往遠離路口的方向（tx, tz）找，最多 6 公尺（窄巷口的人行道在轉角往後退了）
      const reach = (end, prev) => {
        if (onWalk(end)) return true;
        const dx = end[0] - prev[0];
        const dz = end[1] - prev[1];
        const len = Math.hypot(dx, dz) || 1;
        for (let k = 0; k < 9 * 21; k++) {
          const d = 0.3 * (1 + (k % 9)); // 往外 0.3～2.7 公尺
          const along = 0.3 * Math.floor(k / 9); // 往後 0～6 公尺
          if (along === 0 && d > 2.5) continue;
          const x = end[0] + (dx / len) * d + tx * along;
          const z = end[1] + (dz / len) * d + tz * along;
          if (surface.topOffset(x, z) < 0) continue;
          // 站上路緣再往裡面一點（裡面沒有人行道就站在剛好上得去的地方）
          const inX = x + (dx / len) * 0.3;
          const inZ = z + (dz / len) * 0.3;
          const deeper = surface.topOffset(inX, inZ) >= 0;
          end[0] = deeper ? inX : x;
          end[1] = deeper ? inZ : z;
          return true;
        }
        return false;
      };
      const last = points.length - 1;
      if (!free && (!reach(points[0], points[1]) || !reach(points[last], points[last - 1]))) {
        this.skipped = (this.skipped ?? 0) + 1;
        return;
      }
      const key = from.index < to.index ? `${from.index}-${to.index}` : `${to.index}-${from.index}`;
      if (seen.has(key)) return;
      seen.add(key);
      const road = network.groupFor(node, tx, tz);
      const crossing = {
        index: this.crossings.length,
        corners: [from, to],
        points,
        node,
        group: road === 'ns' ? 'ew' : 'ns', // 和要穿過的道路交叉的那一組綠燈時才能走
        edge,
      };
      this.crossings.push(crossing);
      from.crossings.push(crossing);
      to.crossings.push(crossing);
    };
    for (const j of graph.junctions) {
      if (j.degree < 3) continue;
      const n = j.ends.length;
      for (let k = 0; k < n; k++) {
        const E = j.ends[k];
        const e = E.edge;
        if (e.internal) continue;
        const cw = crosswalkNear(E);
        if (!cw && !lanes) continue;
        const outX = Math.cos(E.angle);
        const outZ = Math.sin(E.angle);
        const sideA = E.atStart ? 'right' : 'left';
        const sideB = E.atStart ? 'left' : 'right';
        const SA = stripOf(e, sideA);
        const SB = stripOf(e, sideB);
        const CA = cornerAt.get(`${j.id}:${k}`);
        const CB = cornerAt.get(`${j.id}:${(k - 1 + n) % n}`);
        const node = network.nodeFor(j);
        if (!cw) {
          // [北台灣] 沒有斑馬線的巷口：直接走過去（看有沒有車）
          const at = E.atStart ? 0 : 1;
          if (e.rank > 2 || !SA || !SB || SA.detached[at] || SB.detached[at]) continue;
          const s = E.atStart ? Math.max(SA.s0, SB.s0) + 0.8 : Math.min(SA.s1, SB.s1) - 0.8;
          if (s < 0 || s > e.length) continue;
          const off = (strip) => e.half + (strip.lane ? LANE_OUT : WAIT_INSET);
          add(CA, CB, [this.edgePoint(e, s, sideA, off(SA)), this.edgePoint(e, s, sideB, off(SB))], node, outX, outZ, e, true);
          continue;
        }
        if (SA && SB) {
          add(CA, CB, [this.edgePoint(e, cw.s, sideA, e.half + WAIT_INSET), this.edgePoint(e, cw.s, sideB, e.half + WAIT_INSET)], node, outX, outZ, e);
          continue;
        }
        // 有分隔島的大馬路：過一半到分隔島，再過對面那一半
        const walkSide = SA ? sideA : SB ? sideB : null;
        if (!walkSide || !j.cluster) continue;
        const medianSide = walkSide === 'right' ? 'left' : 'right';
        if (e[medianSide]?.kind !== 'median') continue;
        let partner = null;
        for (const j2 of j.cluster.junctions) {
          for (const P of j2.ends) {
            const q = P.edge;
            if (q === e || q.internal || !q.dual) continue;
            const same = (q.name && q.name === e.name) || q === e.partner || q.partner === e;
            if (!same) continue;
            if (Math.cos(P.angle) * outX + Math.sin(P.angle) * outZ < 0.7) continue;
            partner = { P, j2 };
          }
        }
        if (!partner) continue;
        const { P, j2 } = partner;
        const q = P.edge;
        const qWalk = q.right?.kind === 'sidewalk' ? 'right' : q.left?.kind === 'sidewalk' ? 'left' : null;
        if (!qWalk || !stripOf(q, qWalk)) continue;
        const qMedian = qWalk === 'right' ? 'left' : 'right';
        const n2 = j2.ends.length;
        const k2 = j2.ends.indexOf(P);
        const qCorner = qWalk === (P.atStart ? 'right' : 'left') ? cornerAt.get(`${j2.id}:${k2}`) : cornerAt.get(`${j2.id}:${(k2 - 1 + n2) % n2}`);
        const qCross = crosswalkNear(P);
        const s2 = qCross ? qCross.s : clamp(P.atStart ? cw.d : q.length - cw.d, 0, q.length);
        const points = [
          this.edgePoint(e, cw.s, walkSide, e.half + WAIT_INSET),
          this.edgePoint(e, cw.s, medianSide, e.half + 0.6),
          this.edgePoint(q, s2, qMedian, q.half + 0.6),
          this.edgePoint(q, s2, qWalk, q.half + WAIT_INSET),
        ];
        if (Math.hypot(points[2][0] - points[1][0], points[2][1] - points[1][1]) > 26) continue;
        add(SA ? CA : CB, qCorner, points, node, outX, outZ, e);
      }
    }
  }

  /** 登記一條人行道：外框、找人行道用的格子 */
  _register(strip) {
    Object.assign(strip, {
      index: this.strips.length,
      sign: strip.side === 'right' ? 1 : -1,
      lane: strip.lane === true, // [北台灣] 沒有人行道的巷子路邊
      corners: [null, null], // 起點（s0）和終點（s1）的轉角
      // detached：[路面] 這一頭離路口太遠，不接轉角
      minX: Infinity,
      maxX: -Infinity,
      minZ: Infinity,
      maxZ: -Infinity,
    });
    this.strips.push(strip);
    const { s0, s1 } = strip;
    const p = { x: 0, z: 0 };
    const cellsTouched = new Set();
    for (let s = s0; ; s = Math.min(s1, s + 8)) {
      this.point(strip, s, strip.width / 2, p);
      strip.minX = Math.min(strip.minX, p.x);
      strip.maxX = Math.max(strip.maxX, p.x);
      strip.minZ = Math.min(strip.minZ, p.z);
      strip.maxZ = Math.max(strip.maxZ, p.z);
      const key = this._cellKey(Math.floor(p.x / CELL), Math.floor(p.z / CELL));
      if (!cellsTouched.has(key)) {
        cellsTouched.add(key);
        let cell = this.cells.get(key);
        if (!cell) this.cells.set(key, (cell = []));
        cell.push(strip);
      }
      if (s >= s1) break;
    }
    return strip;
  }

  /** [北台灣] 巷子的路邊：從轉角到轉角，被牆擋住的地方斷開，走最長的那一段 */
  _laneStrip(graph, e, side, lanes) {
    const from = graph.trim(e, true, side);
    const to = e.length - graph.trim(e, false, side);
    const p = { x: 0, z: 0 };
    let best = null;
    let start = null;
    for (let s = from; s <= to + LANE_STEP; s += LANE_STEP) {
      const at = Math.min(s, to);
      const [x, z] = this.edgePoint(e, at, side, e.half + LANE_OUT);
      const wall = lanes.blocked(x, z);
      if (!wall && start === null) start = at;
      if (start !== null && (wall || at >= to)) {
        const end = wall ? at - LANE_STEP : at;
        if (end - start >= LANE_MIN && (!best || end - start > best[1] - best[0])) best = [start, end];
        start = null;
      }
      if (at >= to) break;
    }
    if (!best) return null;
    return { edge: e, line: e.line, side, lane: true, s0: best[0], s1: best[1], half: e.half + LANE_OUT + LANE_EDGE - LANE_BAND, width: LANE_BAND, detached: [best[0] - from > 8, to - best[1] > 8] };
  }

  /** 離 (x, z) 不到 r 的人行道，放進 out */
  stripsNear(x, z, r, out) {
    for (const strip of this.strips) if (near(strip, x, z, r)) out.push(strip);
    return out;
  }

  _cellKey(ix, iz) {
    return (ix + 32768) * 65536 + (iz + 32768);
  }

  /** 人行道上的一點：沿線距離 s、離路緣 inset 公尺 */
  point(strip, s, inset, out) {
    const p = strip.line.at(s, this._p);
    const offset = strip.sign * (strip.half + inset);
    out.x = p.x - p.tz * offset;
    out.z = p.z + p.tx * offset;
    return out;
  }

  /** 路段某一側離中線 offset 公尺的點 [x, z] */
  edgePoint(e, s, side, offset) {
    const p = e.line.at(s, this._p);
    const o = side === 'right' ? offset : -offset;
    return [p.x - p.tz * o, p.z + p.tx * o];
  }

  /** (x, z) 在這條人行道上的位置：s、離路緣多遠（inset，負的表示在馬路上）、切線方向 */
  project(strip, x, z, out) {
    projectLine(strip.line, x, z, strip.s0, strip.s1, out);
    out.inset = out.lateral * strip.sign - strip.half;
    out.strip = strip;
    return out;
  }

  /** 離 (x, z) 最近的人行道 */
  nearest(x, z, out) {
    const ix = Math.floor(x / CELL);
    const iz = Math.floor(z / CELL);
    let best = Infinity;
    let bestStrip = null;
    let bestS = 0;
    out.away = Infinity; // [北台灣] 離那條人行道多遠
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const cell = this.cells.get(this._cellKey(ix + dx, iz + dz));
        if (!cell) continue;
        for (const strip of cell) {
          const d = this.awayFrom(strip, x, z, out);
          if (d < best) {
            best = d;
            bestStrip = strip;
            bestS = out.s;
          }
        }
      }
    }
    if (!bestStrip) {
      out.strip = null;
      return out;
    }
    this.project(bestStrip, x, z, out);
    out.s = clamp(bestS, bestStrip.s0, bestStrip.s1);
    out.away = best;
    return out;
  }

  /** (x, z) 離這條人行道多遠（在上面是 0）；out 是投影的結果 */
  awayFrom(strip, x, z, out) {
    this.project(strip, x, z, out);
    const outside = out.inset < 0 ? -out.inset : out.inset > strip.width ? out.inset - strip.width : 0;
    return Math.hypot(outside, Math.max(0, out.distance - Math.abs(out.lateral)));
  }

  /** 地面高度：人行道（或騎樓地板）上就是平台頂面 */
  groundAt(x, z) {
    const offset = this.surface.topOffset(x, z);
    return this.heightAt(x, z) + (offset >= 0 ? offset : 0.04);
  }

  /** 在人行道上（不是在馬路上） */
  blockAt(x, z) {
    return this.surface.topOffset(x, z) >= 0;
  }
}
