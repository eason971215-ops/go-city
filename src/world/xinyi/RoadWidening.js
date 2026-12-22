/**
 * [路寬] 載入地圖時把太窄的路加寬。
 * OpenStreetMap 很多路沒寫車道數和寬度，build-map 用預設值估出來的路偏窄（巷子 6.4 公尺、
 * 信義計畫區的大路只有雙向 2 線），晚上看不清楚、NPC 轉彎也容易擦撞對向的車。
 *   - 每條車道約 3.2～3.5 公尺（依道路等級），雙向單線的巷子兩邊再留一點路肩
 *   - 雙向只有 2 線、但兩旁空間很寬的大路（例如松智路、松高路）改成雙向 4 線道
 *   - 不會比原本窄；兩旁的建築（加上人行道）、平行的其他道路碰不到才加寬
 * 在 RoadGraph 算路口形狀之前做，路口、標線、人行道、NPC 的車道都會跟著新的寬度。
 */
import { FootprintIndex } from './FootprintIndex.js';

const CELL = 16;
const STEP = 3; // 沿著道路每幾公尺量一次兩旁的空間
const END_SKIP = 2; // 兩端（路口）幾公尺內不量
const WALL_GAP = 0.4; // 路面或人行道外緣離建築至少多遠
const ROAD_GAP = 0.3; // 兩條平行道路（含人行道）之間至少留多遠
const QUANTILE = 0.05; // 用第 5 百分位（忽略零星突出的建築轉角，那裡 RoadClearance 會把牆往後推）
const WALL_REACH = 12; // 建築找多遠
const ROAD_REACH = 26; // 平行道路找多遠
/** 每條車道的寬度（依道路等級 0～6） */
const LANE = [3.2, 3.2, 3.2, 3.3, 3.4, 3.4, 3.5];
const UPGRADE_SHARE = 0.7; // 同名道路有這個比例（長度）放得下雙向 4 線，整條才改
const TIGHT_LANE = 3; // 改 4 線時，空間不夠的路段每條車道最窄幾公尺

/** 兩側人行道寬度 [左, 右]（和 RoadGraph._assignSides 一樣的規則；分隔道路的內側先當成人行道，比較保守） */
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

/** 每個方向 perDirection 條車道時，想要的半寬（雙向：中線到路緣；單行道：全寬的一半） */
function targetHalf(e, perDirection) {
  const lane = LANE[Math.min(6, Math.max(0, e.rank))];
  if (e.oneway) return (perDirection * lane + (perDirection === 1 ? 0.9 : 0.6)) / 2;
  return perDirection * lane + (perDirection === 1 && e.rank >= 2 ? 0.5 : 0.3);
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
 * 直接改 edge.half、edge.lanes（以及兩端的 half）。回傳統計 { edges, upgraded, area, ms }。
 */
export function widenRoads(edges, buildings) {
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
  const plan = new Map(); // edge → { half, lanes }
  const upgrades = []; // 可能改成雙向 4 線的路段 { e, allowed, wantUp, want }
  const p = { x: 0, z: 0, tx: 1, tz: 0 };
  const hit = { t: 0, seg: null };
  let current = null;
  let tx = 0;
  let tz = 0;
  const parallel = (seg) => seg.e !== current && Math.abs(seg.dx * tx + seg.dz * tz) >= 0.8 * seg.len;

  for (const e of edges) {
    const h0 = e.half;
    const total = Math.max(1, Math.round(e.lanes));
    const perDirection = e.oneway ? total : Math.max(1, Math.floor(total / 2));
    const want = targetHalf(e, perDirection);
    const canUpgrade = !e.oneway && e.rank >= 3 && perDirection === 1;
    const wantUp = canUpgrade ? targetHalf(e, 2) : want;
    if (Math.max(want, wantUp) <= h0 + 0.05) continue;

    const [walkLeft, walkRight] = walks.get(e);
    const length = e.line.length;
    const s0 = Math.min(END_SKIP, length / 2);
    const s1 = Math.max(s0, length - END_SKIP);
    const n = Math.max(1, Math.ceil((s1 - s0) / STEP));
    const samples = [];
    current = e;
    for (let i = 0; i <= n; i++) {
      e.line.at(s0 + ((s1 - s0) * i) / n, p);
      if (footprints.buildingAt(p.x, p.z)) {
        samples.push(h0); // 中心線在建築裡（有頂的通道等）：不加寬
        continue;
      }
      tx = p.tx;
      tz = p.tz;
      let allowed = Infinity;
      for (const side of [-1, 1]) {
        const nx = -p.tz * side; // 往右的法線 = (-tz, tx)
        const nz = p.tx * side;
        const walk = side > 0 ? walkRight : walkLeft;
        walls.ray(p.x, p.z, nx, nz, WALL_REACH, null, hit);
        allowed = Math.min(allowed, hit.t - walk - WALL_GAP);
        roads.ray(p.x, p.z, nx, nz, ROAD_REACH, parallel, hit);
        if (hit.seg) {
          // 平行的另一條路：兩條路都可能加寬，多出來的空間一人一半
          const other = hit.seg.e;
          const otherWalk = Math.max(...walks.get(other));
          const spare = hit.t - walk - otherWalk - ROAD_GAP - h0 - half0.get(other);
          allowed = Math.min(allowed, h0 + Math.max(0, spare) / 2);
        }
      }
      samples.push(allowed);
    }
    samples.sort((u, v) => u - v);
    const allowed = samples[Math.floor(QUANTILE * samples.length)];
    if (canUpgrade) upgrades.push({ e, allowed, wantUp, want });
    if (allowed > h0 + 0.05) plan.set(e, { half: Math.min(want, allowed), lanes: e.lanes });
  }

  // 改成雙向 4 線：同一條路（同名）大部分路段都放得下才改，不會一段 4 線、一段 2 線交錯；
  // 放得下的路段改 4 線，空間差一點的路段用窄一點的車道（3 公尺）也改，真的放不下的維持原樣
  const byName = new Map();
  for (const item of upgrades) {
    const key = `${item.e.name}|${item.e.rank}`;
    if (!item.e.name) continue;
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(item);
  }
  for (const list of byName.values()) {
    let total = 0;
    let fits = 0;
    for (const item of list) {
      total += item.e.length;
      if (item.allowed >= item.wantUp) fits += item.e.length;
    }
    if (fits < total * UPGRADE_SHARE) continue;
    for (const item of list) {
      const tight = 2 * TIGHT_LANE + 0.2;
      if (item.allowed < tight) continue;
      plan.set(item.e, { half: Math.min(item.wantUp, item.allowed), lanes: 4 });
    }
  }

  // 同一條路被切成好幾段（中間沒有岔路，只是 OSM 的路分段）：相接的兩段用一樣的寬度，路面不會一段寬一段窄
  const halfOf = (e) => plan.get(e)?.half ?? e.half;
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const e of edges) {
      for (const end of [e.startEnd, e.endEnd]) {
        const ends = end.junction.ends;
        if (ends.length !== 2) continue;
        const other = ends[0].edge === e ? ends[1].edge : ends[0].edge;
        if (other === e || other.name !== e.name || other.oneway !== e.oneway || other.rank !== e.rank) continue;
        const h = Math.min(halfOf(e), halfOf(other));
        for (const f of [e, other]) {
          const item = plan.get(f);
          if (!item || item.half <= h + 0.01) continue;
          item.half = Math.max(half0.get(f), h);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  let count = 0;
  let upgraded = 0;
  let area = 0;
  for (const [e, item] of plan) {
    if (item.half <= e.half + 0.05) continue;
    if (item.lanes !== e.lanes && item.half < 2 * TIGHT_LANE + 0.2 - 0.01) item.lanes = e.lanes; // 加寬不夠放 4 線：維持原本
    area += 2 * (item.half - e.half) * e.length;
    e.widened = item.half - e.half;
    e.half = item.half;
    e.startEnd.half = item.half;
    e.endEnd.half = item.half;
    if (item.lanes !== e.lanes) {
      e.lanes = item.lanes;
      upgraded++;
    }
    count++;
  }
  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { edges: count, upgraded, area: Math.round(area), ms: Math.round(end - start) }; // area：多出來的路面（平方公尺）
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
        const seg = { e, ax, az, dx: line.x[i + 1] - ax, dz: line.z[i + 1] - az };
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
