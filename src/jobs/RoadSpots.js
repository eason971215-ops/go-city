import { distanceToObb } from '../physics/obb.js';

/**
 * [打工] 真實道路（信義區）上的「路邊」位置：計程車乘客站哪裡、任務光柱放哪裡、送貨的車停哪裡。
 *
 * spot（路邊的一個位置）：
 *   edge、s、side       在哪一段路（RoadGraph 的 edge）、離起點多遠、哪一邊（1 = a→b 的右邊、-1 = 左邊）
 *   x、z、y             車子靠邊停的地方（靠路緣的那條車道中間，路面上）
 *   tx、tz、yaw         停在這裡的車頭方向（台灣靠右行駛：右邊順著 a→b，左邊反過來）
 *   nx、nz              從馬路往人行道的方向
 *   wx、wz、wy          人行道上離路緣一點點的地方（乘客、行人站的地方；有人行道時才有）
 *   cx、cz、y           道路中心線上的點（競速的檢查點用）
 *   half                路的半寬
 */

const STEP = 10; // 沿著路每幾公尺取一個候選點
const CELL = 100; // 候選點的格子大小（公尺）
const END_GAP = 10; // 離路口至少幾公尺（不在路口裡面）
const CORNER_GAP = 8; // 離路緣轉角至少幾公尺
const CROSSWALK_GAP = 7; // 離斑馬線至少幾公尺
const BOUNDS_GAP = 30; // 離地圖邊界至少幾公尺
const CURB_LANE = 1.5; // 車子停在離路緣多遠（車道中間）
const STAND_OUT = 0.75; // 人站在離路緣多遠的人行道上
const PERSON_RADIUS = 0.35;

export class RoadSpots {
  /**
   * world：信義區（graph、sidewalks、collision、footprints、playBounds、groundHeightAt）
   * router：Navigation 的 GraphRouter（inMain：有沒有接到主路網、nearest：最近的路段）
   * vehicles：VehicleSystem（選用：人行道上停著的機車會擋住乘客站的地方）
   */
  constructor({ world, router, vehicles = null }) {
    this.world = world;
    this.graph = world.graph;
    this.router = router;
    this.vehicles = vehicles;
    this.bounds = world.playBounds;
    this._boxes = [];
    this._cars = [];
    this._p = { x: 0, z: 0, tx: 1, tz: 0 };
    // 玩家開得到、NPC 也會開的路（不是私人車道、不是路口裡的小段、有接到主路網）
    this.drivable = (e) => !e.internal && !e.road?.noCars && !(e.kind === 'service' && !e.name) && !e.throughBuilding && router.inMain(e);
    this.points = [];
    this.grid = new Map();
    for (const edge of this.graph.edges) {
      if (!this.drivable(edge) || edge.length < END_GAP * 2 + 4) continue;
      for (let s = END_GAP; s <= edge.length - END_GAP; s += STEP) {
        const p = edge.line.at(s, this._p);
        if (!this.inside(p.x, p.z, BOUNDS_GAP)) continue;
        const point = { edge, s, x: p.x, z: p.z };
        this.points.push(point);
        const key = cellKey(Math.floor(p.x / CELL), Math.floor(p.z / CELL));
        let list = this.grid.get(key);
        if (!list) this.grid.set(key, (list = []));
        list.push(point);
      }
    }
  }

  inside(x, z, margin = 0) {
    const b = this.bounds;
    return !b || (x > b.minX + margin && x < b.maxX - margin && z > b.minZ + margin && z < b.maxZ - margin);
  }

  groundAt(x, z) {
    return this.world.groundHeightAt(x, z);
  }

  /** 人行道上的高度（不在人行道上回傳路面高度） */
  walkHeight(x, z) {
    return this.world.groundHeightAt(x, z) + Math.max(0, this.world.sidewalks.topOffset(x, z));
  }

  /**
   * 在 (cx, cz) 周圍 minR～maxR 公尺內隨機找一個路邊的位置。
   * options：rank（最小道路等級：2 巷弄、3 次要道路、4 主要道路）、sidewalk（要有人行道、站得下人）、
   *   oneSide（單行道只用右邊）、test(spot)（額外條件）、tries
   */
  sample(cx, cz, minR, maxR, rand, { rank = 2, sidewalk = false, test = null, tries = 80, weight = null } = {}) {
    const list = this._gather(cx, cz, minR, maxR, rank);
    if (list.length === 0) return null;
    for (let i = 0; i < tries; i++) {
      const point = weight ? pickBy(list, weight, rand) : list[Math.floor(rand.next() * list.length)];
      const edge = point.edge;
      const side = edge.oneway || rand.chance(0.5) ? 1 : -1;
      const s = point.s + rand.range(-STEP / 2, STEP / 2);
      const spot = this.spotAt(edge, s, side, { sidewalk });
      if (spot && (!test || test(spot))) return spot;
    }
    return null;
  }

  /** 路段 edge 上離起點 s 公尺、side 那一邊的路邊位置；離路口、斑馬線太近或（sidewalk 時）人行道站不下人回傳 null */
  spotAt(edge, s, side, { sidewalk = false, loose = false } = {}) {
    const name = side > 0 ? 'right' : 'left';
    const gap = loose ? 3 : CORNER_GAP;
    const s0 = this.graph.trim(edge, true, name) + gap;
    const s1 = edge.length - this.graph.trim(edge, false, name) - gap;
    if (s1 < s0) {
      if (!loose) return null;
      s = (s0 + s1) / 2;
    } else if (s < s0 || s > s1) {
      if (!loose) return null;
      s = Math.min(s1, Math.max(s0, s));
    }
    if (!loose && edge.crosswalks.some((c) => Math.abs(c.s - s) < CROSSWALK_GAP)) return null;
    const p = edge.line.at(s, { x: 0, z: 0, tx: 1, tz: 0 });
    const nx = -p.tz * side; // 往這一邊路緣的方向
    const nz = p.tx * side;
    const half = edge.half;
    const lane = Math.max(0.3, half - CURB_LANE);
    const tx = p.tx * side;
    const tz = p.tz * side;
    const x = p.x + nx * lane;
    const z = p.z + nz * lane;
    if (!this.inside(x, z, BOUNDS_GAP - 10)) return null;
    const spot = {
      edge,
      s,
      side,
      x,
      z,
      y: this.groundAt(x, z),
      tx,
      tz,
      yaw: Math.atan2(-tx, -tz),
      nx,
      nz,
      cx: p.x,
      cz: p.z,
      half,
      wx: null,
      wz: null,
      wy: null,
    };
    const walk = edge[name];
    if (walk?.kind === 'sidewalk') {
      const wx = p.x + nx * (half + STAND_OUT);
      const wz = p.z + nz * (half + STAND_OUT);
      if (this.canStand(wx, wz)) {
        spot.wx = wx;
        spot.wz = wz;
        spot.wy = this.walkHeight(wx, wz);
      }
    }
    if (sidewalk && spot.wx === null) return null;
    return spot;
  }

  /** (x, z) 是人行道、沒有被建築、樹、燈桿、停著的機車擋住（站得下一個人） */
  canStand(x, z) {
    const world = this.world;
    if (world.sidewalks.topOffset(x, z) < 0) return false;
    if (world.footprints?.blocked?.(x, z, PERSON_RADIUS)) return false;
    const y = this.walkHeight(x, z);
    const r = PERSON_RADIUS;
    for (const box of world.collision.query(x - r, z - r, x + r, z + r, this._boxes)) {
      if (box.maxY <= y + 0.2 || box.minY >= y + 1.7) continue;
      if (box.obb) {
        if (distanceToObb(box.obb, x, z) < r) return false;
        continue;
      }
      const dx = x - Math.max(box.minX, Math.min(x, box.maxX));
      const dz = z - Math.max(box.minZ, Math.min(z, box.maxZ));
      if (dx * dx + dz * dz < r * r) return false;
    }
    if (this.vehicles) {
      for (const car of this.vehicles.query(x - 2.5, z - 2.5, x + 2.5, z + 2.5, this._cars)) {
        if (distanceToObb(car, x, z) < r + 0.15) return false;
      }
    }
    return true;
  }

  /**
   * 最靠近 (x, z)（例如一棟建築的門口）的路邊：車子要停在哪裡。
   * 在門口那一邊的路緣；太靠近路口時往路段中間挪。找不到（附近 maxDistance 公尺內沒有路）回傳 null。
   */
  curbNear(x, z, maxDistance = 45) {
    const hit = this.router.nearest(x, z, maxDistance, this.drivable);
    if (!hit) return null;
    const edge = hit.edge;
    const p = edge.line.at(hit.s, this._p);
    const side = (x - p.x) * -p.tz + (z - p.z) * p.tx >= 0 ? 1 : -1;
    const spot = this.spotAt(edge, hit.s, side, { loose: true });
    if (spot) spot.distance = hit.distance;
    return spot;
  }

  /** (cx, cz) 周圍 minR～maxR 公尺內的候選點（道路等級至少 rank） */
  _gather(cx, cz, minR, maxR, rank) {
    const out = [];
    const r0 = Math.floor((cx - maxR) / CELL);
    const r1 = Math.floor((cx + maxR) / CELL);
    const q0 = Math.floor((cz - maxR) / CELL);
    const q1 = Math.floor((cz + maxR) / CELL);
    const min2 = minR * minR;
    const max2 = maxR * maxR;
    for (let ix = r0; ix <= r1; ix++) {
      for (let iz = q0; iz <= q1; iz++) {
        const list = this.grid.get(cellKey(ix, iz));
        if (!list) continue;
        for (const point of list) {
          if (point.edge.rank < rank) continue;
          const dx = point.x - cx;
          const dz = point.z - cz;
          const d2 = dx * dx + dz * dz;
          if (d2 >= min2 && d2 <= max2) out.push(point);
        }
      }
    }
    return out;
  }
}

const cellKey = (ix, iz) => (ix + 4096) * 8192 + (iz + 4096);

/** 依照權重抽一個（權重是 weight(point) 回傳的數字） */
function pickBy(list, weight, rand) {
  let total = 0;
  for (const item of list) total += weight(item);
  let roll = rand.next() * total;
  for (const item of list) {
    roll -= weight(item);
    if (roll <= 0) return item;
  }
  return list[list.length - 1];
}
