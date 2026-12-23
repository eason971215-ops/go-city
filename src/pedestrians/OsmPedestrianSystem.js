import { clamp, damp, dampAngle } from '../utils/math.js';
import { PedestrianSystem } from './PedestrianSystem.js';
import { WAIT_INSET } from './SidewalkNetwork.js';

const CELL = 40; // 找最近人行道用的格子大小
const SAMPLE = 5; // 沿著人行道每幾公尺放一個路線點
const MAX_ROUTE = 40; // 一次最多排幾個路線點（更長的人行道分段走）
const BAND_MIN = 0.3; // 走路時離路緣至少這麼遠
const BAND_EDGE = 0.3; // 離建築那一側至少這麼遠
const MIN_WALK_TIME = 6; // 綠燈至少還剩幾秒，才開始過馬路（和格子城市一樣）
const CROSS_REACH = 22; // 路口附近多遠以內的斑馬線算這個路口的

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

/**
 * 真實地圖的人行道網：
 *   strip 一條人行道（某個路段的左邊或右邊），兩端各接一個轉角；
 *   corner 路口的一個轉角（兩條路的人行道在這裡相接），可以從這裡過斑馬線；
 *   crossing 一條斑馬線（有分隔島的大馬路會先走到分隔島、再過另一半）。
 */
export class OsmWalks {
  constructor(graph, network, { surface, heightAt, runs = null }) {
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
        const strip = {
          index: this.strips.length,
          edge: e,
          line: e.line,
          side,
          sign: side === 'right' ? 1 : -1,
          s0,
          s1,
          half: e.half,
          width: info.width,
          corners: [null, null], // 起點（s0）和終點（s1）的轉角
          detached, // [路面] 這一頭離路口太遠，不接轉角
          minX: Infinity,
          maxX: -Infinity,
          minZ: Infinity,
          maxZ: -Infinity,
        };
        bySide.set(sideKey(e, side), strip);
        this.strips.push(strip);
        // 外框與找人行道用的格子
        const p = { x: 0, z: 0 };
        const cellsTouched = new Set();
        for (let s = s0; ; s = Math.min(s1, s + 8)) {
          this.point(strip, s, info.width / 2, p);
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
        const corner = { index: this.corners.length, junction: j, A, B, crossings: [], node: network.nodeFor(j), x: 0, z: 0 };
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
    const add = (from, to, points, node, tx, tz, edge) => {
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
      if (!reach(points[0], points[1]) || !reach(points[last], points[last - 1])) {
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
        if (!cw) continue;
        const outX = Math.cos(E.angle);
        const outZ = Math.sin(E.angle);
        const sideA = E.atStart ? 'right' : 'left';
        const sideB = E.atStart ? 'left' : 'right';
        const SA = stripOf(e, sideA);
        const SB = stripOf(e, sideB);
        const CA = cornerAt.get(`${j.id}:${k}`);
        const CB = cornerAt.get(`${j.id}:${(k - 1 + n) % n}`);
        const node = network.nodeFor(j);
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
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const cell = this.cells.get(this._cellKey(ix + dx, iz + dz));
        if (!cell) continue;
        for (const strip of cell) {
          this.project(strip, x, z, out);
          const outside = out.inset < 0 ? -out.inset : out.inset > strip.width ? out.inset - strip.width : 0;
          const d = Math.hypot(outside, Math.max(0, out.distance - Math.abs(out.lateral)));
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
    return out;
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

/**
 * 真實地圖的行人：沿著人行道散步、走到轉角決定轉彎或過斑馬線、等紅綠燈；
 * 閃車、被撞倒、爬起來、撐傘等等都和格子城市的行人一樣。
 */
export class OsmPedestrianSystem extends PedestrianSystem {
  constructor(options) {
    super(options);
    for (const ped of this.peds) {
      while (ped.route.length < MAX_ROUTE + 2) ped.route.push({ x: 0, z: 0 });
      ped.strip = null;
      ped.dir = 1;
      ped.corner = null;
      ped.came = null; // 從哪條人行道或斑馬線走到這個轉角的（不要馬上走回去）
      ped.more = false; // 人行道太長，這段路線走完還要繼續
      ped.crossTo = null;
      ped.crossForward = true;
      ped.crossShiftX = 0;
      ped.crossShiftZ = 0;
      ped.best = Infinity; // 離目前路線點最近到過多近（判斷是不是被擋住走不過去）
      ped.slow = 0;
    }
    this._proj = { s: 0, tx: 1, tz: 0, lateral: 0, inset: 0, distance: 0, strip: null };
    this._cand = { x: Infinity, z: Infinity, max: -1, list: [] };
  }

  /** 走路；被車子或人擋住、一直走不到下一個點時，換一條路 */
  _stepWalk(ped, dt) {
    const wp = ped.wp;
    const target = ped.route[wp];
    const tx = target.x;
    const tz = target.z;
    super._stepWalk(ped, dt);
    if (ped.mode !== 'walk' || ped.wp !== wp || target.x !== tx || target.z !== tz) {
      ped.best = Infinity;
      ped.slow = 0;
      return;
    }
    const d = Math.hypot(tx - ped.position.x, tz - ped.position.z);
    if (d < ped.best - 0.3) {
      ped.best = d;
      ped.slow = 0;
    } else if ((ped.slow += dt) > 5) {
      ped.best = Infinity;
      ped.slow = 0;
      this._replan(ped);
    }
  }

  /** 走到路線的終點：決定下一步 */
  _arrive(ped) {
    if (ped.plan === 'side') {
      if (ped.more && ped.strip) {
        const pr = this.walks.project(ped.strip, ped.position.x, ped.position.z, this._proj);
        this._walkStrip(ped, ped.strip, ped.dir, pr.s);
      } else this._chooseAtCorner(ped);
    } else if (ped.plan === 'curb') {
      ped.mode = 'wait';
      ped.timer = -1;
    } else if (ped.plan === 'cross') {
      ped.came = ped.crossing;
      ped.corner = ped.crossTo;
      ped.crossing = null;
      this.stats.crossings++;
      this._chooseAtCorner(ped);
    } else this._replan(ped);
  }

  /** 在轉角：沿著另一條人行道走、或過斑馬線（不會馬上走回頭） */
  _chooseAtCorner(ped) {
    const corner = ped.corner;
    if (!corner) {
      this._replan(ped);
      return;
    }
    const options = this._options;
    options.length = 0;
    if (corner.A && corner.A !== ped.came) options.push(corner.A, 1);
    if (corner.B && corner.B !== ped.came) options.push(corner.B, 1);
    if (ped.flee <= 0) for (const crossing of corner.crossings) if (crossing !== ped.came) options.push(crossing, 0.8);
    if (options.length === 0) {
      // 死路：往回走
      const back = ped.came ?? corner.A ?? corner.B;
      options.push(back, 1);
    }
    let total = 0;
    for (let k = 1; k < options.length; k += 2) total += options[k];
    let roll = this.rand.next() * total;
    let choice = options[0];
    for (let k = 0; k < options.length; k += 2) {
      roll -= options[k + 1];
      if (roll <= 0) {
        choice = options[k];
        break;
      }
    }
    if (choice.corners && choice.points) this._startCrossing(ped, choice);
    else {
      const atStart = choice.corners[0] === corner;
      this._walkStrip(ped, choice, atStart ? 1 : -1, atStart ? choice.s0 : choice.s1);
    }
  }

  /** 沿著人行道走到下一個轉角（靠右走：右手邊是建築就走內側，是馬路就走外側） */
  _walkStrip(ped, strip, dir, fromS) {
    const w = this.walks;
    const inner = strip.sign * dir > 0;
    const inset = clamp((inner ? strip.width * 0.68 : strip.width * 0.32) + ped.laneJitter, 0.45, strip.width - 0.45);
    const endS = dir > 0 ? strip.s1 : strip.s0;
    const remaining = Math.max(0, (endS - fromS) * dir);
    const count = Math.min(MAX_ROUTE, Math.ceil(remaining / SAMPLE));
    let n = 0;
    for (let i = 1; i <= count; i++) w.point(strip, fromS + dir * Math.min(remaining, i * SAMPLE), inset, ped.route[n++]);
    ped.more = count * SAMPLE < remaining - 0.01;
    if (!ped.more) {
      const corner = strip.corners[dir > 0 ? 1 : 0];
      ped.corner = corner;
      if (corner) {
        const hub = ped.route[n++];
        hub.x = corner.x;
        hub.z = corner.z;
      } else if (n === 0) w.point(strip, endS, inset, ped.route[n++]);
    }
    ped.strip = strip;
    ped.dir = dir;
    ped.came = strip;
    ped.routeLength = n;
    ped.wp = 0;
    ped.plan = 'side';
    ped.mode = 'walk';
    ped.crossing = null;
  }

  /** 走到斑馬線的路邊等紅綠燈 */
  _startCrossing(ped, crossing) {
    const forward = crossing.corners[0] === ped.corner;
    const pts = crossing.points;
    const first = forward ? pts[0] : pts[pts.length - 1];
    const second = forward ? pts[1] : pts[pts.length - 2];
    const dx = second[0] - first[0];
    const dz = second[1] - first[1];
    const length = Math.hypot(dx, dz) || 1;
    const ux = dx / length;
    const uz = dz / length;
    const along = this.rand.range(-0.8, 0.8); // 不要每個人都站在同一個點
    const back = this.rand.range(0, 0.35);
    ped.crossShiftX = -uz * along;
    ped.crossShiftZ = ux * along;
    const wait = ped.route[0];
    wait.x = first[0] + ped.crossShiftX - ux * back;
    wait.z = first[1] + ped.crossShiftZ - uz * back;
    ped.faceYaw = Math.atan2(-ux, -uz);
    ped.crossing = crossing;
    ped.crossForward = forward;
    ped.crossTo = forward ? crossing.corners[1] : crossing.corners[0];
    ped.came = crossing;
    ped.routeLength = 1;
    ped.wp = 0;
    ped.plan = 'curb';
    ped.mode = 'walk';
  }

  _stepWait(ped, dt) {
    const pos = ped.position;
    ped.vx = damp(ped.vx, ped.sepX * 0.6, 6, dt);
    ped.vz = damp(ped.vz, ped.sepZ * 0.6, 6, dt);
    // [車流] 等紅綠燈的人被旁邊的人擠開時，不要被擠下人行道：站到車道上的人，轉彎的車會一直停下來等他，
    // 整個路口跟著塞住（莊敬路 × 吳興街99巷 一台機車因此等了兩分多鐘）
    const walks = this.walks;
    const nx = pos.x + ped.vx * dt;
    const nz = pos.z + ped.vz * dt;
    if (walks.blockAt(nx, nz) || !walks.blockAt(pos.x, pos.z)) {
      pos.x = nx;
      pos.z = nz;
    } else {
      ped.vx = 0;
      ped.vz = 0;
    }
    if (ped.plan === 'curb' && !walks.blockAt(pos.x, pos.z)) {
      // 已經站到馬路上了：走回路邊等的地方
      const home = ped.route[0];
      const dx = home.x - pos.x;
      const dz = home.z - pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.05) {
        const step = Math.min(d, ped.walkSpeed * dt);
        pos.x += (dx / d) * step;
        pos.z += (dz / d) * step;
      }
    }
    ped.yaw = dampAngle(ped.yaw, ped.faceYaw, 5, dt);
    const crossing = ped.crossing;
    if (!crossing) {
      this._replan(ped);
      return;
    }
    // 綠燈亮了（而且剩下的時間夠走完）才過馬路；每個人反應快慢不同
    const left = this.lights.greenLeft(crossing.node, crossing.group);
    if (ped.timer < 0) {
      if (left >= MIN_WALK_TIME) ped.timer = this.rand.range(0.15, 1.1);
    } else if (left <= 2) ped.timer = -1;
    else {
      ped.timer -= dt;
      if (ped.timer <= 0) {
        // 踏出去之前先看一下：有車子正在轉彎開過來就再等等
        const fx = -Math.sin(ped.faceYaw);
        const fz = -Math.cos(ped.faceYaw);
        if (this._carComing(pos.x + fx * 3.5, pos.z + fz * 3.5, 2.2) || this._carWaiting(crossing)) {
          ped.timer = 0.4;
          return;
        }
        const pts = crossing.points;
        let n = 0;
        for (let i = 1; i < pts.length; i++) {
          const q = pts[ped.crossForward ? i : pts.length - 1 - i];
          const r = ped.route[n++];
          r.x = q[0] + ped.crossShiftX;
          r.z = q[1] + ped.crossShiftZ;
        }
        const to = ped.crossTo;
        const hub = ped.route[n++];
        hub.x = to.x;
        hub.z = to.z;
        ped.routeLength = n;
        ped.wp = 0;
        ped.plan = 'cross';
        ped.mode = 'walk';
      }
    }
  }

  /** 斑馬線旁有車子為了讓行人已經等很久了：先讓車子過 */
  _carWaiting(crossing) {
    const pts = crossing.points;
    for (const car of this._cars) {
      const ai = car.ai;
      if (!ai || ai.blocked < 3) continue;
      const x = car.position.x;
      const z = car.position.z;
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i][0];
        const az = pts[i][1];
        const dx = pts[i + 1][0] - ax;
        const dz = pts[i + 1][1] - az;
        const l2 = dx * dx + dz * dz || 1;
        const t = clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1);
        if (Math.hypot(ax + dx * t - x, az + dz * t - z) < 9) return true;
      }
    }
    return false;
  }

  /** 從現在的位置重新找路：不在人行道上就先走回人行道；有危險時往遠離危險的方向走 */
  _replan(ped, awayX = NaN, awayZ = NaN) {
    const pos = ped.position;
    const near = this.walks.nearest(pos.x, pos.z, this._proj);
    const strip = near.strip;
    if (!strip) {
      ped.active = false; // 附近沒有人行道（不應該發生）：之後會被換到玩家附近
      return;
    }
    const s = near.s;
    if (near.inset < -0.6 || near.inset > strip.width + 0.6 || near.distance - Math.abs(near.lateral) > 1) {
      // 先走回人行道
      this.walks.point(strip, s, clamp(near.inset, 0.6, strip.width - 0.5), ped.route[0]);
      ped.strip = strip;
      ped.routeLength = 1;
      ped.wp = 0;
      ped.plan = 'return';
      ped.mode = 'walk';
      ped.crossing = null;
      return;
    }
    let dir = this.rand.chance(0.5) ? 1 : -1;
    if (Number.isFinite(awayX)) dir = near.tx * (pos.x - awayX) + near.tz * (pos.z - awayZ) > 0 ? 1 : -1;
    this._walkStrip(ped, strip, dir, s);
  }

  /** 人行道的範圍：不會走進建築，平常也不會踩下馬路 */
  _keepOnSidewalk(ped) {
    const strip = ped.strip;
    if (!strip || ped.plan === 'cross' || ped.plan === 'curb' || ped.plan === 'return') return;
    const pos = ped.position;
    const pr = this.walks.project(strip, pos.x, pos.z, this._proj);
    if (pr.s <= strip.s0 + 0.5 || pr.s >= strip.s1 - 0.5) return; // 轉角附近不限制
    if (pr.inset < -0.2 && ped.mode !== 'walk') return; // 閃車閃到馬路上了
    const lo = ped.mode === 'walk' ? BAND_MIN : 0;
    const hi = strip.width - BAND_EDGE;
    if (pr.inset >= lo && pr.inset <= hi) return;
    const p = this.walks.point(strip, pr.s, clamp(pr.inset, lo, hi), this._point);
    pos.x = p.x;
    pos.z = p.z;
  }

  /** 要閃人時往哪邊比較有空間：+1 右邊、-1 左邊（不要往建築或馬路那邊擠） */
  _freeSide(ped, dirX, dirZ) {
    const strip = ped.strip;
    if (!strip) return 1;
    const pr = this.walks.project(strip, ped.position.x, ped.position.z, this._proj);
    const inX = -pr.tz * strip.sign;
    const inZ = pr.tx * strip.sign;
    const rightIsInward = -dirZ * inX + dirX * inZ > 0;
    const goInward = strip.width - BAND_EDGE - pr.inset > pr.inset - BAND_MIN;
    return goInward === rightIsInward ? 1 : -1;
  }

  /** 玩家附近的人行道（玩家移動不到 10 公尺時沿用上次的結果） */
  _candidates(focus, maxDistance) {
    const cache = this._cand;
    if (cache.max === maxDistance && Math.hypot(focus.x - cache.x, focus.z - cache.z) < 10) return cache.list;
    const list = cache.list;
    list.length = 0;
    for (const strip of this.walks.strips) {
      if (strip.s1 - strip.s0 < 4) continue;
      const nx = clamp(focus.x, strip.minX, strip.maxX);
      const nz = clamp(focus.z, strip.minZ, strip.maxZ);
      if (Math.hypot(nx - focus.x, nz - focus.z) <= maxDistance) list.push(strip);
    }
    cache.x = focus.x;
    cache.z = focus.z;
    cache.max = maxDistance;
    return list;
  }

  _spawn(ped, focus, minDistance, maxDistance, hidden) {
    const list = this._candidates(focus, Math.min(maxDistance, 420));
    if (list.length === 0) return false;
    const w = this.walks;
    for (let attempt = 0; attempt < 30; attempt++) {
      const strip = list[Math.floor(this.rand.next() * list.length)];
      if (!this.rand.chance(clamp((strip.s1 - strip.s0) / 50, 0.15, 1))) continue; // 長的人行道人比較多
      const s = this.rand.range(strip.s0 + 1.5, strip.s1 - 1.5);
      const dir = this.rand.chance(0.5) ? 1 : -1;
      const jitter = this.rand.range(-0.2, 0.2);
      const inner = strip.sign * dir > 0;
      const inset = clamp((inner ? strip.width * 0.68 : strip.width * 0.32) + jitter, 0.45, strip.width - 0.45);
      const p = w.point(strip, s, inset, this._point);
      const distance = Math.hypot(p.x - focus.x, p.z - focus.z);
      if (distance < minDistance || distance > maxDistance) continue;
      if (this._crowded(ped, p.x, p.z)) continue;
      if (hidden && this.view.visible(p.x, w.groundAt(p.x, p.z) + 1.2, p.z)) continue;
      this._place(ped, strip, dir, s, jitter, p.x, p.z);
      return true;
    }
    return false;
  }

  _place(ped, strip, dir, s, laneJitter, x, z) {
    const cfg = this.config;
    const rand = this.rand;
    ped.active = true;
    ped.position.x = x;
    ped.position.y = this.walks.groundAt(x, z);
    ped.position.z = z;
    ped.vx = 0;
    ped.vz = 0;
    ped.vy = 0;
    ped.flee = 0;
    ped.fall = 0;
    ped.timer = 0;
    ped.stuck = 0;
    ped.mode = 'walk';
    ped.laneJitter = laneJitter;
    ped.look = this._newLook(ped);
    ped.walkSpeed = rand.range(cfg.walkSpeed[0], cfg.walkSpeed[1]) * (ped.look.phone ? 0.85 : 1);
    ped.runSpeed = rand.range(cfg.runSpeed[0], cfg.runSpeed[1]);
    ped.alert = rand.range(0.7, 1.4);
    ped.phase = rand.range(0, Math.PI * 2);
    ped.breath = rand.range(0, Math.PI * 2);
    ped.move = 0;
    ped.run = 0;
    ped.umbrella = ped.look.umbrella && this.rain > 0.1 ? 1 : 0;
    this.crowd.setLook(ped.index, ped.look);
    this._walkStrip(ped, strip, dir, s);
    const next = ped.route[0];
    ped.yaw = Math.atan2(-(next.x - x), -(next.z - z));
  }
}
