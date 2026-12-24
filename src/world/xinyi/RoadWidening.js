/**
 * [路寬] 載入地圖時把太窄的路加寬，並在路邊留出停車格。
 * OpenStreetMap 很多路沒寫車道數和寬度，build-map 用預設值估出來的路偏窄，晚上看不清楚、NPC 轉彎也容易擦撞對向的車。
 *   - 每條車道 3.4～3.7 公尺（依道路等級）
 *   - 雙向只有 2 線、但兩旁空間很寬的大路（例如松智路、松高路）改成雙向 4 線道
 *   - 路邊停車格（PARK 公尺寬）：放得下兩邊就兩邊都有，不然只放一邊；車道和停車格分開（e.parkLeft、e.parkRight）
 *   - 空間不夠時：人行道縮到 WALK_MIN、分隔島縮到 MEDIAN_MIN、兩旁的房子最多往後退 PUSH（RoadClearance 會推牆）
 *   - 不會比原本窄
 * 在 RoadGraph 算路口形狀之前做，路口、標線、人行道、NPC 的車道都會跟著新的寬度。
 */
import { FootprintIndex } from './FootprintIndex.js';

const CELL = 16;
const STEP = 3; // 沿著道路每幾公尺量一次兩旁的空間
const END_SKIP = 2; // 兩端（路口）幾公尺內不量
const WALL_GAP = 0.4; // 路面或人行道外緣離建築至少多遠
const ROAD_GAP = 0.3; // 兩條平行道路（含人行道）之間至少留多遠
const PUSH = 1; // 為了讓路夠寬，兩旁的房子最多往後退幾公尺
const WALK_MIN = 2.4; // 人行道最窄縮到幾公尺
const MEDIAN_MIN = 1.6; // 分隔島最窄
export const PARK = 2.3; // 路邊停車格的寬度
const WALL_REACH = 20; // 建築找多遠
const ROAD_REACH = 34; // 平行道路找多遠
/** 每條車道的寬度（依道路等級 0～6）；停車格旁邊的窄巷最少 LANE_MIN */
const LANE = [3.4, 3.4, 3.5, 3.6, 3.6, 3.7, 3.7];
const LANE_MIN = [2.9, 2.9, 3, 3.2, 3.3, 3.3, 3.3];
const UPGRADE_SHARE = 0.6; // 同名道路有這個比例（長度）放得下雙向 4 線，整條才改
const TIGHT_LANE = 3; // 改 4 線時，空間不夠的路段每條車道最窄幾公尺
const PARK_MIN_LENGTH = 24; // 太短的路段不放停車格

/** 兩側人行道原本的寬度 [左, 右]（和 RoadGraph._assignSides 一樣的規則；分隔道路的內側先當成人行道） */
function walkWidths(e) {
  const tag = e.road.sidewalk;
  if (e.rank >= 3) {
    const w = e.rank >= 4 ? 4 : 3;
    if (tag === 'no' || tag === 'none') return [0, 0];
    if (tag === 'right') return [0, w];
    if (tag === 'left') return [w, 0];
    return [w, w];
  }
  if (e.rank <= 1) return [0, 0];
  return [tag === 'both' || tag === 'left' ? 2 : 0, tag === 'both' || tag === 'right' ? 2 : 0];
}

const squeezed = (w) => Math.min(w, WALK_MIN);

/** 這條路可不可以有路邊停車格：橋上、沒名字的出入口、快速道路、隧道裡不要 */
function canPark(e) {
  if (e.raised) return false; // [北台灣街道] 橋上
  return e.length >= PARK_MIN_LENGTH && e.rank >= 1 && e.rank <= 4 && (e.road.park ?? Boolean(e.name)) && !e.road.bridge && !(e.road.layer > 0);
}

/**
 * 路面的全寬。per：每個方向幾條車道；park：停車格有幾排（0、1、2）；lane：每條車道多寬
 */
function fullWidth(e, per, park, lane) {
  return (e.oneway ? per : per * 2) * lane + park * PARK + (e.oneway && per === 1 && park === 0 ? 0.9 : 0.6);
}

class SegmentGrid {
  constructor() {
    this.cells = new Map();
  }

  add(seg) {
    const x0 = Math.floor(Math.min(seg.ax, seg.ax + seg.dx) / CELL);
    const x1 = Math.floor(Math.max(seg.ax, seg.ax + seg.dx) / CELL);
    const z0 = Math.floor(Math.min(seg.az, seg.az + seg.dz) / CELL);
    const z1 = Math.floor(Math.max(seg.az, seg.az + seg.dz) / CELL);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        const k = ix * 100003 + iz;
        let list = this.cells.get(k);
        if (!list) this.cells.set(k, (list = []));
        list.push(seg);
      }
    }
  }

  /** 從 (px, pz) 往 (nx, nz) 方向的射線，reach 公尺內最先碰到的線段（accept 篩選）：{ t, seg } */
  ray(px, pz, nx, nz, reach, accept = null, out = { t: 0, seg: null }) {
    out.t = reach;
    out.seg = null;
    const x0 = Math.floor(Math.min(px, px + nx * reach) / CELL);
    const x1 = Math.floor(Math.max(px, px + nx * reach) / CELL);
    const z0 = Math.floor(Math.min(pz, pz + nz * reach) / CELL);
    const z1 = Math.floor(Math.max(pz, pz + nz * reach) / CELL);
    for (let ix = x0; ix <= x1; ix++) {
      for (let iz = z0; iz <= z1; iz++) {
        for (const seg of this.cells.get(ix * 100003 + iz) ?? []) {
          const denom = nx * seg.dz - nz * seg.dx;
          if (Math.abs(denom) < 1e-9) continue;
          const wx = seg.ax - px;
          const wz = seg.az - pz;
          const t = (wx * seg.dz - wz * seg.dx) / denom;
          if (t < 0 || t >= out.t) continue;
          const u = (wx * nz - wz * nx) / denom;
          if (u < 0 || u > 1) continue;
          if (accept && !accept(seg)) continue;
          out.t = t;
          out.seg = seg;
        }
      }
    }
    return out;
  }
}

/**
 * edges：RoadGraph 剛切好的路段（還沒算路口形狀）；buildings：地圖上的建築。
 * 直接改 edge.half、edge.lanes（以及兩端的 half）。人行道寬度放在 e.walkWidth，停車格在 e.parkLeft、e.parkRight。回傳統計 { edges, upgraded, parking, area, ms }。
 */
export function widenRoads(edges, buildings, { push = PUSH } = {}) {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const footprints = new FootprintIndex(buildings);
  const walls = new SegmentGrid();
  for (const b of buildings) {
    if (b.minH > 3) continue; // 懸空的部分不影響路面
    const ring = b.ring;
    const n = ring.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      walls.add({ ax: ring[j * 2], az: ring[j * 2 + 1], dx: ring[i * 2] - ring[j * 2], dz: ring[i * 2 + 1] - ring[j * 2 + 1] });
    }
  }
  const roads = new SegmentGrid();
  for (const e of edges) {
    if (e.raised) continue; // [北台灣街道] 高架道路不佔地面的空間
    const { x, z, count } = e.line;
    for (let i = 0; i < count - 1; i++) {
      const dx = x[i + 1] - x[i];
      const dz = z[i + 1] - z[i];
      const len = Math.hypot(dx, dz);
      if (len > 0.01) roads.add({ ax: x[i], az: z[i], dx, dz, len, e });
    }
  }

  const half0 = new Map(edges.map((e) => [e, e.half]));
  const walks = new Map(edges.map((e) => [e, walkWidths(e)]));
  const plan = new Map(); // edge → { half, lanes, park }
  const p = { x: 0, z: 0, tx: 1, tz: 0 };
  const hit = { t: 0, seg: null };
  let current = null;
  let tx = 0;
  let tz = 0;
  const parallel = (seg) => seg.e !== current && Math.abs(seg.dx * tx + seg.dz * tz) >= 0.8 * seg.len;
  const at = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

  // 1) 每一段路兩旁各有多少空間 → 路面最多可以多寬（半寬）
  const room = new Map(); // edge → { half 最寬的半寬, walk 人行道外緣最遠（離中線） }
  for (const e of edges) {
    const h0 = e.half;
    if (e.raised) {
      room.set(e, { half: h0, wall: h0 });
      continue;
    }
    const [walkLeft, walkRight] = walks.get(e);
    const s0 = Math.min(END_SKIP, e.length / 2);
    const s1 = Math.max(s0, e.length - END_SKIP);
    const n = Math.max(1, Math.ceil((s1 - s0) / STEP));
    const byWall = []; // 建築的限制（可以把牆往後推一點）
    let byRoad = Infinity; // 旁邊平行的路的限制（不能重疊）
    const roadSamples = [];
    current = e;
    for (let i = 0; i <= n; i++) {
      e.line.at(s0 + ((s1 - s0) * i) / n, p);
      if (footprints.buildingAt(p.x, p.z)) {
        byWall.push(h0); // 中心線在建築裡（有頂的通道等）：不加寬
        continue;
      }
      tx = p.tx;
      tz = p.tz;
      let wall = Infinity;
      let road = Infinity;
      for (const side of [-1, 1]) {
        const nx = -p.tz * side; // 往右的法線 = (-tz, tx)
        const nz = p.tx * side;
        const walk = squeezed(side > 0 ? walkRight : walkLeft);
        walls.ray(p.x, p.z, nx, nz, WALL_REACH, null, hit);
        wall = Math.min(wall, hit.t - walk - WALL_GAP);
        roads.ray(p.x, p.z, nx, nz, ROAD_REACH, parallel, hit);
        if (hit.seg) {
          // 平行的另一條路：兩條路都可能加寬，多出來的空間一人一半
          const other = hit.seg.e;
          const facing = e.oneway && other.oneway && e.name === other.name && hit.seg.dx * tx + hit.seg.dz * tz < 0;
          const between = facing && side < 0 ? MEDIAN_MIN : walk + squeezed(Math.max(...walks.get(other))) + ROAD_GAP; // 分隔道路的對面那一側：中間只要留分隔島
          const spare = hit.t - between - h0 - half0.get(other);
          road = Math.min(road, h0 + Math.max(0, spare) / 2);
        }
      }
      byWall.push(wall);
      roadSamples.push(road);
    }
    byWall.sort((u, v) => u - v);
    roadSamples.sort((u, v) => u - v);
    if (roadSamples.length) byRoad = at(roadSamples, 0.05);
    const tight = at(byWall, 0.05);
    const wall = Math.max(tight, Math.min(at(byWall, 0.35), tight + push));
    room.set(e, { half: Math.max(h0, Math.min(wall, byRoad)), wall: tight });
  }

  // 2) 雙向 2 線改成雙向 4 線：同一條路（同名）大部分路段都放得下才改，不會一段 4 線、一段 2 線交錯
  const lanesOf = new Map(edges.map((e) => [e, e.lanes]));
  const byName = new Map();
  for (const e of edges) {
    const per = Math.max(1, Math.floor(Math.max(1, Math.round(e.lanes)) / 2));
    if (e.oneway || e.rank < 3 || per !== 1 || !e.name) continue;
    const key = `${e.name}|${e.rank}`;
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(e);
  }
  for (const list of byName.values()) {
    let total = 0;
    let fits = 0;
    for (const e of list) {
      total += e.length;
      if (room.get(e).half * 2 >= fullWidth(e, 2, 0, LANE[Math.min(6, e.rank)])) fits += e.length;
    }
    if (fits < total * UPGRADE_SHARE) continue;
    for (const e of list) if (room.get(e).half * 2 >= fullWidth(e, 2, 0, TIGHT_LANE)) lanesOf.set(e, 4);
  }

  // 3) 停車格放幾排、路面多寬
  for (const e of edges) {
    const rank = Math.min(6, Math.max(0, e.rank));
    const lanes = lanesOf.get(e);
    const total = Math.max(1, Math.round(lanes));
    const per = e.oneway ? total : Math.max(1, Math.floor(total / 2));
    const width = room.get(e).half * 2;
    let park = 0;
    if (canPark(e)) while (park < 2 && width >= fullWidth(e, per, park + 1, LANE_MIN[rank])) park++;
    const half = Math.max(e.half, Math.min(width, fullWidth(e, per, park, LANE[rank])) / 2);
    plan.set(e, { half, lanes, park });
  }

  // 4) 同一條路被切成好幾段（中間沒有岔路，只是 OSM 的路分段）：相接的兩段用一樣的寬度，路面不會一段寬一段窄
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const e of edges) {
      for (const end of [e.startEnd, e.endEnd]) {
        const { ends } = end.junction;
        if (ends.length !== 2) continue;
        const other = ends[0].edge === e ? ends[1].edge : ends[0].edge;
        if (other === e || other.name !== e.name || other.oneway !== e.oneway || other.rank !== e.rank) continue;
        const a = plan.get(e);
        const b = plan.get(other);
        // 短的一段放不下停車格的話跟著對方的寬度就好（不減對方的停車格）
        const h = Math.min(a.half, b.half);
        for (const [f, item] of [[e, a], [other, b]]) {
          if (item.half <= h + 0.01) continue;
          const lower = Math.max(half0.get(f), h);
          if (lower >= item.half - 0.01) continue;
          // 長的路段留著停車格，路寬在交接處變一次就好
          if (item.park > 0 && f.length > 40) continue;
          item.half = lower;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  let count = 0;
  let upgraded = 0;
  let area = 0;
  let parking = 0;
  for (const [e, item] of plan) {
    const rank = Math.min(6, Math.max(0, e.rank));
    const total = Math.max(1, Math.round(item.lanes));
    let per = e.oneway ? total : Math.max(1, Math.floor(total / 2));
    if (item.lanes !== e.lanes && item.half * 2 < fullWidth(e, per, 0, TIGHT_LANE) - 0.01) {
      item.lanes = e.lanes; // 加寬不夠放 4 線：維持原本
      per = 1;
    }
    while (item.park > 0 && item.half * 2 < fullWidth(e, per, item.park, LANE_MIN[rank]) - 0.02) item.park--;
    // 兩排：左右各一排；一排：靠右（順著車流）
    e.parkRight = item.park >= 1 ? PARK : 0;
    e.parkLeft = item.park >= 2 ? PARK : 0;
    if (item.park) parking += item.park * e.length;
    // 人行道：空間不夠就窄一點
    const [wl, wr] = walks.get(e);
    const want = Math.max(wl, wr);
    if (want > WALK_MIN) e.walkWidth = Math.max(WALK_MIN, Math.min(want, room.get(e).wall + WALK_MIN - item.half));
    if (item.half > e.half + 0.05) {
      area += 2 * (item.half - e.half) * e.length;
      e.widened = item.half - e.half;
      e.half = item.half;
      e.startEnd.half = item.half;
      e.endEnd.half = item.half;
      count++;
    }
    if (item.lanes !== e.lanes) {
      e.lanes = item.lanes;
      upgraded++;
    }
  }
  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { edges: count, upgraded, parking: Math.round(parking), area: Math.round(area), ms: Math.round(end - start) }; // parking：路邊停車格有幾公尺；area：多出來的路面（平方公尺）
}

/**
 * [路寬] 查詢一個點在不在路面上（用最後的路寬）：depth(x, z) 回傳離路邊多深（> 0 在路面裡、< 0 在路外），
 * pushOut 把點推到路邊外 gap 公尺的地方。OpenStreetMap 標的樹有些剛好落在路面上
 * （地圖的路寬和真實的不完全一樣），車子會撞到樹，種樹前先推到路邊外。
 */
export class RoadArea {
  constructor(edges) {
    this.cells = new Map();
    for (const e of edges) {
      const line = e.line;
      const pad = e.half + 1;
      for (let i = 0; i < line.count - 1; i++) {
        const ax = line.x[i];
        const az = line.z[i];
        // first / last：路的頭尾那一段（depthFlat 用：路面是平頭的，不是圓頭）
        const seg = { e, ax, az, dx: line.x[i + 1] - ax, dz: line.z[i + 1] - az, first: i === 0, last: i === line.count - 2 };
        const x0 = Math.floor((Math.min(ax, ax + seg.dx) - pad) / CELL);
        const x1 = Math.floor((Math.max(ax, ax + seg.dx) + pad) / CELL);
        const z0 = Math.floor((Math.min(az, az + seg.dz) - pad) / CELL);
        const z1 = Math.floor((Math.max(az, az + seg.dz) + pad) / CELL);
        for (let ix = x0; ix <= x1; ix++) {
          for (let iz = z0; iz <= z1; iz++) {
            const k = ix * 100003 + iz;
            let list = this.cells.get(k);
            if (!list) this.cells.set(k, (list = []));
            list.push(seg);
          }
        }
      }
    }
    this._hit = { depth: -Infinity, e: null, fx: 0, fz: 0 };
  }

  /** 離最近的路邊多深（> 0：在路面裡），以及那條路中線上最近的點 (fx, fz) */
  depth(x, z) {
    const hit = this._hit;
    hit.depth = -Infinity;
    hit.e = null;
    for (const seg of this.cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)) ?? []) {
      const len2 = seg.dx * seg.dx + seg.dz * seg.dz || 1;
      const t = Math.max(0, Math.min(1, ((x - seg.ax) * seg.dx + (z - seg.az) * seg.dz) / len2));
      const fx = seg.ax + seg.dx * t;
      const fz = seg.az + seg.dz * t;
      const d = seg.e.half - Math.hypot(x - fx, z - fz);
      if (d > hit.depth) {
        hit.depth = d;
        hit.e = seg.e;
        hit.fx = fx;
        hit.fz = fz;
      }
    }
    return hit;
  }

  /**
   * 跟 depth 一樣，但路的頭尾照真的路面算成平頭（depth 把路尾當成圓頭，會比畫出來的柏油多出半圓）。
   * 用來判斷人行道、轉角、燈桿有沒有真的壓到車道。
   */
  depthFlat(x, z) {
    const hit = this._hit;
    hit.depth = -Infinity;
    hit.e = null;
    for (const seg of this.cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)) ?? []) {
      const len2 = seg.dx * seg.dx + seg.dz * seg.dz || 1;
      const raw = ((x - seg.ax) * seg.dx + (z - seg.az) * seg.dz) / len2;
      if ((seg.first && raw < 0) || (seg.last && raw > 1)) continue;
      const t = Math.max(0, Math.min(1, raw));
      const fx = seg.ax + seg.dx * t;
      const fz = seg.az + seg.dz * t;
      const d = seg.e.half - Math.hypot(x - fx, z - fz);
      if (d > hit.depth) {
        hit.depth = d;
        hit.e = seg.e;
        hit.fx = fx;
        hit.fz = fz;
      }
    }
    return hit;
  }

  /** 把 p（{x, z}）推到離路邊至少 gap 公尺的地方；推不出去（夾在兩條路中間、剛好在路中線上）回傳 false */
  pushOut(p, gap) {
    const hit = this.depth(p.x, p.z);
    if (hit.depth <= -gap) return true;
    const dx = p.x - hit.fx;
    const dz = p.z - hit.fz;
    const d = Math.hypot(dx, dz);
    if (d < 0.05) return false;
    const reach = hit.e.half + gap;
    const x = hit.fx + (dx / d) * reach;
    const z = hit.fz + (dz / d) * reach;
    if (this.depth(x, z).depth > -gap + 0.01) return false;
    p.x = x;
    p.z = z;
    return true;
  }
}
