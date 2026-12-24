import { clamp } from '../utils/math.js';
import { Polyline } from '../world/xinyi/RoadGraph.js';
import { near } from './OsmWalks.js';

/**
 * [北台灣] 行人走的路：信義區自己的人行道（OsmWalks），加上外面跟著街道載入的人行道、巷子路邊、行人徒步區。
 * 用法和 OsmWalks 一樣，行人不用知道自己在哪一張地圖；走到信義區邊界會直接接到另一邊的人行道。
 *
 * 街道一格一格載入：人行道的兩頭、轉角都有用位置算出來的編號（streetBuild.js 的 packWalks），
 * 每次載入或拆掉一格就把轉角和斑馬線重新接一次。
 */
const KINDS = ['sidewalk', 'lane', 'street']; // 和 streetBuild.js 的 WALK 一樣：人行道、沒有人行道的巷子路邊、行人徒步區
/** 每一公尺站幾個人（信義區大約 7 公尺一個人） */
const DENSITY = { sidewalk: 1 / 7.5, lane: 1 / 45, street: 1 / 5 };
const EDGE = 1; // 離信義區邊界這麼近（公尺）的人行道頭，才會接到另一邊
const LINK = 3.5; // 兩邊的人行道頭離這麼近就接起來
const REACH = 45; // 找最近的人行道找多遠
const LEAVE = 14; // 徒步區走到底：這麼近有別的人行道就走過去
const CHUNK = 80; // 一次做幾條
const NO_SIGNAL = { signalized: false };

export class RegionWalks {
  constructor({ core, lanes, streets, bounds }) {
    this.core = core; // 信義區的 OsmWalks
    this.lanes = lanes; // RegionLanes：斑馬線看哪個路口的紅綠燈
    this.streets = streets;
    this.bounds = bounds; // 信義區的範圍
    this.tiles = new Map(); // t.key → { strips, corners, crossings, minX… }
    this.version = 0; // 有變：找附近人行道的快取要重算
    this._proj = { s: 0, tx: 1, tz: 0, lateral: 0, inset: 0, distance: 0, away: 0, strip: null };
    this.edgeEnds = this._edgeEnds();
    streets.listen(this);
  }

  // ---------------------------------------------------------------------------
  // 跟著街道載入、拆掉
  *add(t) {
    const { walkLines, strips: S, corners: C, crossings: X } = t.data;
    const rec = { strips: [], corners: [], crossings: [], minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
    const lines = [];
    for (let n = 0; n < walkLines.start.length - 1; n++) {
      const a = walkLines.start[n];
      const count = walkLines.start[n + 1] - a;
      const xs = new Float64Array(count);
      const zs = new Float64Array(count);
      for (let k = 0; k < count; k++) {
        xs[k] = walkLines.points[(a + k) * 2] + t.ox;
        zs[k] = walkLines.points[(a + k) * 2 + 1] + t.oz;
      }
      lines.push(new Polyline(xs, zs));
      if (n % CHUNK === CHUNK - 1) yield;
    }
    for (let n = 0; n < S.count; n++) {
      const at = n * 8;
      const kind = KINDS[S.meta[n * 3 + 2]];
      const strip = {
        index: -1,
        region: true,
        kind,
        lane: kind === 'lane',
        street: kind === 'street',
        line: lines[S.meta[n * 3]],
        sign: S.meta[n * 3 + 1] ? 1 : -1,
        s0: S.num[at],
        s1: S.num[at + 1],
        half: S.num[at + 2],
        width: S.num[at + 3],
        minX: S.num[at + 4] + t.ox,
        maxX: S.num[at + 5] + t.ox,
        minZ: S.num[at + 6] + t.oz,
        maxZ: S.num[at + 7] + t.oz,
        ends: [S.ends[n * 2], S.ends[n * 2 + 1]],
        corners: [null, null],
        gone: false,
      };
      rec.strips.push(strip);
      rec.minX = Math.min(rec.minX, strip.minX);
      rec.maxX = Math.max(rec.maxX, strip.maxX);
      rec.minZ = Math.min(rec.minZ, strip.minZ);
      rec.maxZ = Math.max(rec.maxZ, strip.maxZ);
    }
    yield;
    for (let n = 0; n < C.count; n++) {
      rec.corners.push({ key: C.ids[n * 3], ends: [C.ids[n * 3 + 1], C.ids[n * 3 + 2]], A: null, B: null, crossings: [], x: C.num[n * 2] + t.ox, z: C.num[n * 2 + 1] + t.oz });
    }
    for (let n = 0; n < X.count; n++) {
      const points = [];
      for (let k = 0; k < X.group[n * 2 + 1]; k++) points.push([X.points[n * 8 + k * 2] + t.ox, X.points[n * 8 + k * 2 + 1] + t.oz]);
      rec.crossings.push({ keys: [X.ids[n * 3], X.ids[n * 3 + 1]], nodeKey: X.ids[n * 3 + 2], group: X.group[n * 2] ? 'ew' : 'ns', points, corners: [null, null], node: NO_SIGNAL });
    }
    yield;
    this.tiles.set(t.key, rec);
    this._link();
  }

  remove(t) {
    const rec = this.tiles.get(t.key);
    if (!rec) return;
    this.tiles.delete(t.key);
    for (const strip of rec.strips) strip.gone = true;
    this._link();
  }

  /** 把載入的每一格接起來：人行道 ↔ 轉角 ↔ 斑馬線、徒步區一段接一段、信義區的邊界 */
  _link() {
    this.version++;
    const ends = new Map(); // 人行道那一頭的編號 → [人行道, 哪一頭]
    const corners = new Map();
    const hubs = new Map(); // 徒步區的頭尾
    for (const rec of this.tiles.values()) {
      for (const strip of rec.strips) {
        strip.corners[0] = null;
        strip.corners[1] = null;
        if (!strip.street) {
          ends.set(strip.ends[0], [strip, 0]);
          ends.set(strip.ends[1], [strip, 1]);
          continue;
        }
        for (const at of [0, 1]) {
          let hub = hubs.get(strip.ends[at]);
          if (!hub) {
            const p = strip.line.at(at ? strip.s1 : strip.s0);
            hub = { A: null, B: null, crossings: [], links: [], x: p.x, z: p.z };
            hubs.set(strip.ends[at], hub);
          }
          if (!hub.links.includes(strip)) hub.links.push(strip);
          strip.corners[at] = hub;
        }
      }
      for (const corner of rec.corners) {
        corner.crossings.length = 0;
        corners.set(corner.key, corner);
      }
    }
    for (const corner of corners.values()) {
      const a = ends.get(corner.ends[0]);
      const b = ends.get(corner.ends[1]);
      corner.A = a?.[0] ?? null;
      corner.B = b?.[0] ?? null;
      if (a) a[0].corners[a[1]] = corner;
      if (b) b[0].corners[b[1]] = corner;
    }
    for (const rec of this.tiles.values()) {
      for (const crossing of rec.crossings) {
        const from = corners.get(crossing.keys[0]);
        const to = corners.get(crossing.keys[1]);
        crossing.node = this.lanes.nodes.get(crossing.nodeKey) ?? NO_SIGNAL;
        if (!from || !to) continue; // 對面那一格還沒載入
        crossing.corners[0] = from;
        crossing.corners[1] = to;
        from.crossings.push(crossing);
        to.crossings.push(crossing);
      }
    }
    // 信義區的邊界：兩邊的人行道頭接起來
    for (const end of this.edgeEnds) end.strip.corners[end.at] = end.corner;
    const free = new Set(this.edgeEnds);
    const p = { x: 0, z: 0 };
    for (const rec of this.tiles.values()) {
      if (!this._touchesCore(rec)) continue;
      for (const strip of rec.strips) {
        if (strip.lane || strip.street) continue;
        for (const at of [0, 1]) {
          this.point(strip, at ? strip.s1 : strip.s0, strip.width / 2, p);
          if (!this._onEdge(p.x, p.z)) continue;
          let best = null;
          let bestD = LINK;
          for (const end of free) {
            const d = Math.hypot(end.x - p.x, end.z - p.z);
            if (d < bestD) {
              bestD = d;
              best = end;
            }
          }
          if (!best) continue;
          free.delete(best);
          const corner = { A: strip, B: best.strip, crossings: [], x: (p.x + best.x) / 2, z: (p.z + best.z) / 2 };
          strip.corners[at] = corner;
          best.strip.corners[best.at] = corner;
        }
      }
    }
  }

  /** 信義區的人行道在邊界上被切斷的那幾頭 */
  _edgeEnds() {
    const list = [];
    const p = { x: 0, z: 0 };
    for (const strip of this.core.strips) {
      for (const at of [0, 1]) {
        this.point(strip, at ? strip.s1 : strip.s0, strip.width / 2, p);
        if (this._onEdge(p.x, p.z)) list.push({ strip, at, x: p.x, z: p.z, corner: strip.corners[at] });
      }
    }
    return list;
  }

  _onEdge(x, z) {
    const { minX, maxX, minZ, maxZ } = this.bounds;
    const outside = Math.max(minX - x, x - maxX, minZ - z, z - maxZ);
    return Math.abs(outside) < EDGE;
  }

  _touchesCore(rec) {
    const b = this.bounds;
    return rec.maxX > b.minX - LINK && rec.minX < b.maxX + LINK && rec.maxZ > b.minZ - LINK && rec.minZ < b.maxZ + LINK;
  }

  // ---------------------------------------------------------------------------
  // 和 OsmWalks 一樣的查詢
  inCore(x, z) {
    const b = this.bounds;
    return x > b.minX && x < b.maxX && z > b.minZ && z < b.maxZ;
  }

  point(strip, s, inset, out) {
    return this.core.point(strip, s, inset, out);
  }

  project(strip, x, z, out) {
    return this.core.project(strip, x, z, out);
  }

  /** 離 (x, z) 不到 r 的人行道，放進 out */
  stripsNear(x, z, r, out) {
    const b = this.bounds;
    if (x > b.minX - r && x < b.maxX + r && z > b.minZ - r && z < b.maxZ + r) this.core.stripsNear(x, z, r, out);
    for (const rec of this.tiles.values()) {
      if (!near(rec, x, z, r)) continue;
      for (const strip of rec.strips) if (near(strip, x, z, r)) out.push(strip);
    }
    return out;
  }

  /** 離 (x, z) 最近的人行道 */
  nearest(x, z, out) {
    let best = null;
    let bestS = 0;
    let bestD = Infinity;
    if (near(this.bounds, x, z, REACH)) {
      this.core.nearest(x, z, out);
      if (out.strip) {
        best = out.strip;
        bestS = out.s;
        bestD = out.away;
      }
    }
    const found = this._regionNearest(x, z, bestD, null);
    if (found) {
      best = found;
      bestS = this._proj.s;
      bestD = this._proj.away;
    }
    if (!best) {
      out.strip = null;
      return out;
    }
    this.project(best, x, z, out);
    out.s = clamp(bestS, best.s0, best.s1);
    out.away = bestD;
    return out;
  }

  /** 外面的人行道裡離 (x, z) 最近的（比 limit 近才算）；位置放在 _proj */
  _regionNearest(x, z, limit, skip) {
    const p = this._proj;
    let best = null;
    let bestD = limit;
    let bestS = 0;
    for (const rec of this.tiles.values()) {
      if (!near(rec, x, z, REACH)) continue;
      for (const strip of rec.strips) {
        if (!near(strip, x, z, Math.min(REACH, bestD + strip.width)) || skip?.(strip)) continue;
        const d = this.core.awayFrom(strip, x, z, p);
        if (d >= bestD) continue;
        best = strip;
        bestD = d;
        bestS = p.s;
      }
    }
    p.s = bestS;
    p.away = bestD;
    return best;
  }

  /** 徒步區走到底了：附近有沒有別的人行道可以接著走；回傳 { strip, s } 或 null */
  leave(hub) {
    const strip = this._regionNearest(hub.x, hub.z, LEAVE, (q) => q.street);
    return strip ? { strip, s: clamp(this._proj.s, strip.s0, strip.s1) } : null;
  }

  groundAt(x, z) {
    const offset = this._offset(x, z);
    return this.core.heightAt(x, z) + (offset >= 0 ? offset : 0.04);
  }

  blockAt(x, z) {
    return this._offset(x, z) >= 0;
  }

  _offset(x, z) {
    return this.inCore(x, z) ? this.core.surface.topOffset(x, z) : this.streets.topOffset(x, z);
  }

  /** 這條人行道離 (x, z) 不到 r 的部分站得下幾個人 */
  capacity(strip, x, z, r) {
    const p = this._p ?? (this._p = { x: 0, z: 0 });
    const step = 12;
    let length = 0;
    for (let s = strip.s0; s < strip.s1; s += step) {
      const part = Math.min(step, strip.s1 - s);
      this.point(strip, s + part / 2, strip.width / 2, p);
      if ((p.x - x) ** 2 + (p.z - z) ** 2 < r * r) length += part;
    }
    return length * DENSITY[strip.kind ?? 'sidewalk'];
  }
}
