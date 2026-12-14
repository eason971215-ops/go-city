import { Color, Group, MeshStandardMaterial } from 'three';
import { staticMesh } from '../utils/meshes.js';
import { MeshData } from '../utils/MeshData.js';

/** 環城高架快速道路的尺寸（公尺） */
export const HIGHWAY = {
  deckTop: 5, // 橋面高度
  thickness: 0.9, // 橋面厚度（橋下淨高 4.1 公尺，一般車輛都過得去）
  halfWidth: 9, // 橋面半寬：中央分隔島兩邊各兩線道
  cornerRadius: 76, // 四個角落的彎道半徑
  lanes: [2.7, 6.3], // 兩條車道中心離中線多遠
};

const BARRIER_HEIGHT = 0.9;
const RAMP_FOOT = 10; // 匝道在交叉路口旁邊這個距離落地（人行道內緣）
const RAMP_TOP = 66; // 爬到橋面高度的位置
const RAMP_MERGE = 45; // 和橋面並排、可以切換車道的長度
const RAMP_TAPER = 20; // 匝道最後慢慢收窄的長度
const RAMP_INNER = 9; // 匝道內側（貼著橋面邊緣）
const RAMP_OUTER = 17.35; // 匝道外側
const WALL = 0.35; // 匝道擋土牆厚度
const PILLAR_SPACING = 19;
const LAMP_SPACING = 40;
const CURVE_ACCEL = 4; // AI 過彎時的側向加速度上限（公尺/秒²）

const rgb = (hex) => new Color(hex).toArray();
const COLORS = {
  barrier: rgb('#c9c6be'), // 護欄（淺色水泥）
  fascia: rgb('#b5b1a8'), // 橋面側面
  under: rgb('#8f8b84'), // 橋面底部
  pillar: rgb('#bab6ae'), // 橋墩
  wall: rgb('#aca79e'), // 匝道擋土牆
  white: rgb('#ece9df'),
  yellow: rgb('#e6b43c'),
};

/** 匝道的縱斷面：兩端坡度比較緩，中間比較陡 */
function rampProfile(t) {
  const c = Math.min(1, Math.max(0, t));
  return 0.5 * c + 0.5 * c * c * (3 - 2 * c);
}

/**
 * 環城高架快速道路：繞著市中心一圈（圓角正方形），橋下可以通車。
 * 四邊中間各有一組菱形交流道（上下匝道各兩條），落地在橫越高架的那條路旁邊。
 *
 * 座標慣例：中線上的距離 s 沿「外側車道」的行駛方向增加；
 * d 是離中線的距離（往環外為正）：外側車道 d > 0、內側車道 d < 0（台灣靠右行駛）。
 */
export class Highway {
  constructor(layout, ring) {
    const { settings, bounds } = layout;
    const { blockSize, roadWidth, sidewalkWidth, curbHeight } = settings;
    this.pitch = blockSize + roadWidth;
    this.blockSize = blockSize;
    this.sidewalk = sidewalkWidth;
    this.curb = curbHeight;
    this.originX = bounds.minX + roadWidth; // 第 0 個街區的西邊
    this.originZ = bounds.minZ + roadWidth;
    this.blocksX = settings.blocksX;
    this.blocksZ = settings.blocksZ;

    // 高架走在第 ring 圈街區的正中間
    const H = -(this.originX + ring * this.pitch + blockSize / 2);
    const R = HIGHWAY.cornerRadius;
    const a = H - R;
    this.H = H;
    this.R = R;
    this.a = a;
    this.deckTop = HIGHWAY.deckTop;
    this.bottom = HIGHWAY.deckTop - HIGHWAY.thickness;
    this.halfWidth = HIGHWAY.halfWidth;

    const straight = 2 * a;
    const arc = (Math.PI / 2) * R;
    this.segments = [
      { type: 'line', x0: -H, z0: -a, dx: 0, dz: 1, nx: -1, nz: 0, length: straight }, // 西邊，往南
      { type: 'arc', cx: -a, cz: a, a0: Math.PI, sweep: -Math.PI / 2, length: arc },
      { type: 'line', x0: -a, z0: H, dx: 1, dz: 0, nx: 0, nz: 1, length: straight }, // 南邊，往東
      { type: 'arc', cx: a, cz: a, a0: Math.PI / 2, sweep: -Math.PI / 2, length: arc },
      { type: 'line', x0: H, z0: a, dx: 0, dz: -1, nx: 1, nz: 0, length: straight }, // 東邊，往北
      { type: 'arc', cx: a, cz: -a, a0: 0, sweep: -Math.PI / 2, length: arc },
      { type: 'line', x0: a, z0: -H, dx: -1, dz: 0, nx: 0, nz: -1, length: straight }, // 北邊，往西
      { type: 'arc', cx: -a, cz: -a, a0: -Math.PI / 2, sweep: -Math.PI / 2, length: arc },
    ];
    let s0 = 0;
    for (const seg of this.segments) {
      seg.s0 = s0;
      s0 += seg.length;
    }
    this.length = s0;

    // 四條直線段：axis 沿哪個軸、c 中線位置、out 往環外是 +1 還是 -1、dir 外側車道沿著軸的行駛方向
    this.sides = [
      { name: 'west', axis: 'z', c: -H, out: -1, dir: 1, s0: this.segments[0].s0 },
      { name: 'south', axis: 'x', c: H, out: 1, dir: 1, s0: this.segments[2].s0 },
      { name: 'east', axis: 'z', c: H, out: 1, dir: -1, s0: this.segments[4].s0 },
      { name: 'north', axis: 'x', c: -H, out: -1, dir: -1, s0: this.segments[6].s0 },
    ];

    // 每邊四條匝道：外側、內側車道各一條下匝道（交叉路口之前）和一條上匝道（路口之後）
    this.ramps = [];
    for (const side of this.sides) {
      for (const carriage of [1, -1]) {
        for (const end of [-1, 1]) this.ramps.push(this._makeRamp(side, carriage, end));
      }
    }
  }

  // ---------- 幾何 ----------

  /** 中線上 s 處的位置、行進方向 (tx, tz)、往環外的法線 (nx, nz)、彎道半徑 */
  frame(s, out = {}) {
    const L = this.length;
    const wrapped = ((s % L) + L) % L;
    let seg = this.segments[this.segments.length - 1];
    for (const candidate of this.segments) {
      if (wrapped < candidate.s0 + candidate.length) {
        seg = candidate;
        break;
      }
    }
    const u = wrapped - seg.s0;
    if (seg.type === 'line') {
      out.x = seg.x0 + seg.dx * u;
      out.z = seg.z0 + seg.dz * u;
      out.tx = seg.dx;
      out.tz = seg.dz;
      out.nx = seg.nx;
      out.nz = seg.nz;
      out.radius = Infinity;
    } else {
      const theta = seg.a0 + (seg.sweep * u) / seg.length;
      const c = Math.cos(theta);
      const sn = Math.sin(theta);
      out.x = seg.cx + this.R * c;
      out.z = seg.cz + this.R * sn;
      out.tx = sn;
      out.tz = -c;
      out.nx = c;
      out.nz = sn;
      out.radius = this.R;
    }
    out.s = s;
    return out;
  }

  /** s 從 sA 到 sB 的一串取樣點（直線段稀、彎道密，轉角一定有取樣點） */
  framesBetween(sA, sB, straightStep = 8, arcStep = 2) {
    const L = this.length;
    const frames = [this.frame(sA)];
    let s = sA;
    while (s < sB - 1e-6) {
      // 目前在哪一段（剛好落在兩段交界、或差一點點到交界時，算下一段，才不會用直線的步長跨進彎道）
      let wrapped = ((s % L) + L) % L;
      if (wrapped > L - 1e-6) wrapped -= L;
      const seg = this.segments.find((g) => wrapped < g.s0 + g.length - 1e-6) ?? this.segments[0];
      const boundary = s - wrapped + seg.s0 + seg.length;
      const next = Math.min(s + (seg.type === 'line' ? straightStep : arcStep), boundary, sB);
      s = next;
      frames.push(this.frame(s));
    }
    return frames;
  }

  /** (x, z) 離中線的距離（往環外為正）：圓角正方形的距離函數 */
  signedDistance(x, z) {
    const qx = Math.abs(x) - this.a;
    const qz = Math.abs(z) - this.a;
    const outside = Math.hypot(Math.max(qx, 0), Math.max(qz, 0));
    const inside = Math.min(Math.max(qx, qz), 0);
    return outside + inside - this.R;
  }

  _toWorld(side, along, d) {
    const lateral = side.c + side.out * d;
    return side.axis === 'z' ? { x: lateral, z: along } : { x: along, z: lateral };
  }

  _toLocal(side, x, z) {
    const along = side.axis === 'z' ? z : x;
    const lateral = side.axis === 'z' ? x : z;
    return { along, d: (lateral - side.c) * side.out };
  }

  _makeRamp(side, carriage, end) {
    const travel = side.dir * carriage; // 這個方向的車沿著軸往哪邊開
    const ramp = { side, carriage, end, kind: end === -travel ? 'off' : 'on' };
    const a = this._toWorld(side, end * RAMP_FOOT, carriage * RAMP_INNER);
    const b = this._toWorld(side, end * (RAMP_TOP + RAMP_MERGE), carriage * RAMP_OUTER);
    ramp.minX = Math.min(a.x, b.x);
    ramp.maxX = Math.max(a.x, b.x);
    ramp.minZ = Math.min(a.z, b.z);
    ramp.maxZ = Math.max(a.z, b.z);
    // 匝道落地處（給路邊停車避開用）：人行道外緣、匝道寬度中間
    ramp.foot = this._toWorld(side, end * (RAMP_FOOT - this.sidewalk - 1), carriage * (RAMP_INNER + RAMP_OUTER) * 0.5);
    return ramp;
  }

  /** 匝道外緣（最後一段慢慢收窄，接回橋面） */
  _rampOuter(u) {
    const start = RAMP_TOP + RAMP_MERGE - RAMP_TAPER;
    if (u <= start) return RAMP_OUTER;
    return RAMP_OUTER - ((RAMP_OUTER - RAMP_INNER) * (u - start)) / RAMP_TAPER;
  }

  _rampHeight(u) {
    if (u >= RAMP_TOP) return this.deckTop;
    return this.curb + (this.deckTop - this.curb) * rampProfile((u - RAMP_FOOT) / (RAMP_TOP - RAMP_FOOT));
  }

  _rampPoint(ramp, u, w) {
    return this._toWorld(ramp.side, ramp.end * u, ramp.carriage * w);
  }

  /** 匝道上 (x, z) 的路面高度；不在匝道上回傳 NaN */
  rampHeightAt(ramp, x, z) {
    const { along, d } = this._toLocal(ramp.side, x, z);
    const u = along * ramp.end;
    const w = d * ramp.carriage;
    if (u < RAMP_FOOT || u > RAMP_TOP + RAMP_MERGE || w < RAMP_INNER || w > this._rampOuter(u)) return NaN;
    return this._rampHeight(u);
  }

  // ---------- 給物理、城市規劃用的查詢 ----------

  /**
   * (x, z) 上高架或匝道的路面高度，只考慮不高於 maxTop 的路面（太高的是頭頂上的橋）；沒有就回傳 -Infinity。
   * 碰撞系統會把它當成可以站上去的地面。
   */
  surfaceAt(x, z, maxTop) {
    let best = -Infinity;
    if (this.deckTop <= maxTop && Math.abs(this.signedDistance(x, z)) <= this.halfWidth) best = this.deckTop;
    for (const ramp of this.ramps) {
      if (x < ramp.minX || x > ramp.maxX || z < ramp.minZ || z > ramp.maxZ) continue;
      const h = this.rampHeightAt(ramp, x, z);
      if (h <= maxTop && h > best) best = h;
    }
    return best;
  }

  /** (x, z) 是不是在高架或匝道底下／上面（margin：往外多留幾公尺）；路燈、樹、停車都要避開 */
  covers(x, z, margin = 0) {
    if (Math.abs(this.signedDistance(x, z)) <= this.halfWidth + margin) return true;
    for (const ramp of this.ramps) {
      if (x >= ramp.minX - margin && x <= ramp.maxX + margin && z >= ramp.minZ - margin && z <= ramp.maxZ + margin) return true;
    }
    return false;
  }

  /** 這一點是不是在某個街區裡面的草地上（不是馬路、也不是人行道） */
  onLawn(x, z, margin) {
    const i = Math.floor((x - this.originX) / this.pitch);
    const j = Math.floor((z - this.originZ) / this.pitch);
    if (i < 0 || j < 0 || i >= this.blocksX || j >= this.blocksZ) return false;
    const lx = x - this.originX - i * this.pitch;
    const lz = z - this.originZ - j * this.pitch;
    const lo = this.sidewalk + margin;
    const hi = this.blockSize - this.sidewalk - margin;
    return lx >= lo && lx <= hi && lz >= lo && lz <= hi;
  }

  /** 中央分隔島上的路燈（背對背兩盞，各照一個方向的車道） */
  lampSpots() {
    const spots = [];
    for (let s = 12; s < this.length; s += LAMP_SPACING) {
      const f = this.frame(s);
      spots.push({ x: f.x, y: this.deckTop, z: f.z, rotation: Math.atan2(f.nx, f.nz), deck: true });
      spots.push({ x: f.x, y: this.deckTop, z: f.z, rotation: Math.atan2(-f.nx, -f.nz), deck: true });
    }
    return spots;
  }

  /** 匝道落地處（路邊不要停車擋住出口） */
  rampFeet() {
    return this.ramps.map((ramp) => ramp.foot);
  }

  /** 某個方向的匝道和橋面並排的那一段（這一段的橋面護欄要拿掉），以 s 表示 */
  mergeGaps(carriage) {
    const gaps = [];
    for (const ramp of this.ramps) {
      if (ramp.carriage !== carriage) continue;
      const { side } = ramp;
      const s1 = side.s0 + this.a + side.dir * ramp.end * RAMP_TOP;
      const s2 = side.s0 + this.a + side.dir * ramp.end * (RAMP_TOP + RAMP_MERGE);
      gaps.push([Math.min(s1, s2), Math.max(s1, s2)]);
    }
    return gaps.sort((p, q) => p[0] - q[0]);
  }

  /**
   * AI 車道：四條環狀車道（外側兩條沿 s 增加的方向開，內側兩條反方向）。
   * 每隔 step 公尺一個點；vmax 是過彎時的安全速度。
   */
  trafficLanes(step) {
    const n = Math.ceil(this.length / step);
    const lanes = [];
    const f = {};
    for (const carriage of [1, -1]) {
      for (const offset of HIGHWAY.lanes) {
        const d = carriage * offset;
        const x = new Float32Array(n);
        const z = new Float32Array(n);
        const vmax = new Float32Array(n);
        for (let k = 0; k < n; k++) {
          const index = carriage > 0 ? k : n - 1 - k;
          this.frame((index * this.length) / n, f);
          x[k] = f.x + f.nx * d;
          z[k] = f.z + f.nz * d;
          vmax[k] = f.radius === Infinity ? 99 : Math.sqrt(CURVE_ACCEL * (f.radius + d));
        }
        lanes.push({ x, z, vmax, count: n, carriage, offset, y: this.deckTop });
      }
    }
    return lanes;
  }

  /** 橋墩位置：只蓋在街區內的草地上（不能擋到底下的馬路和人行道） */
  _pillarSpots() {
    const spots = [];
    let last = -Infinity;
    for (let s = 0; s < this.length - PILLAR_SPACING * 0.5; s += 1) {
      if (s - last < PILLAR_SPACING) continue;
      const f = this.frame(s);
      if (!this.onLawn(f.x, f.z, 2.2)) continue;
      spots.push(f);
      last = s;
    }
    return spots;
  }
}

// ---------- 建造 3D 模型與碰撞 ----------

const worldUV = (p) => [p[0] / 8, -p[2] / 8]; // 和城市柏油路面一樣的貼圖比例

/**
 * 沿著一串取樣點（frames：x, z, nx, nz）掃出斷面 profile（[d, y] 的折線）。
 * 斷面法線取每段邊的左側 (-dy, dd)：點的順序決定哪一面朝外。
 */
function sweep(mesh, frames, profile, color, uvFn = null) {
  for (let k = 0; k < profile.length - 1; k++) {
    const [d0, y0] = profile[k];
    const [d1, y1] = profile[k + 1];
    let pd = -(y1 - y0);
    let py = d1 - d0;
    const len = Math.hypot(pd, py) || 1;
    pd /= len;
    py /= len;
    for (let i = 0; i < frames.length - 1; i++) {
      const A = frames[i];
      const B = frames[i + 1];
      const pts = [
        [A.x + A.nx * d0, y0, A.z + A.nz * d0],
        [A.x + A.nx * d1, y1, A.z + A.nz * d1],
        [B.x + B.nx * d1, y1, B.z + B.nz * d1],
        [B.x + B.nx * d0, y0, B.z + B.nz * d0],
      ];
      const nA = [A.nx * pd, py, A.nz * pd];
      const nB = [B.nx * pd, py, B.nz * pd];
      mesh.face(pts, [nA, nA, nB, nB], uvFn ? pts.map(uvFn) : null, color);
    }
  }
}

/** 把中線取樣點平移到離中線 d 的地方；sign = -1 時法線反過來（左邊的護欄朝左） */
function offsetFrames(frames, d, sign = 1) {
  return frames.map((f) => ({ x: f.x + f.nx * d, z: f.z + f.nz * d, nx: f.nx * sign, nz: f.nz * sign, s: f.s }));
}

/** 一段 frames 之間的護欄碰撞方塊（彎道上每一小段一個方塊） */
function barrierBoxes(collision, frames, dIn, dOut, y0, y1) {
  for (let i = 0; i < frames.length - 1; i++) {
    const A = frames[i];
    const B = frames[i + 1];
    const xs = [A.x + A.nx * dIn, A.x + A.nx * dOut, B.x + B.nx * dIn, B.x + B.nx * dOut];
    const zs = [A.z + A.nz * dIn, A.z + A.nz * dOut, B.z + B.nz * dIn, B.z + B.nz * dOut];
    collision.addBox(Math.min(...xs), y0, Math.min(...zs), Math.max(...xs), y1, Math.max(...zs), 'barrier');
  }
}

/** 路面標線的斷面：d 從小到大排列，掃出來的面才會朝上 */
function stripe(d0, d1, y) {
  return [[Math.min(d0, d1), y], [Math.max(d0, d1), y]];
}

/** 由 s 區間扣掉缺口，得到要蓋護欄的區間 */
function subtractRanges(start, end, gaps) {
  const ranges = [];
  let cursor = start;
  for (const [a, b] of gaps) {
    if (a > cursor) ranges.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (cursor < end) ranges.push([cursor, end]);
  return ranges;
}

/** 圓柱橋墩（中心 x, z，從 y0 到 y1） */
function addColumn(mesh, x, z, radius, y0, y1, color) {
  const sides = 14;
  for (let k = 0; k < sides; k++) {
    const a0 = (k / sides) * Math.PI * 2;
    const a1 = ((k + 1) / sides) * Math.PI * 2;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    mesh.face(
      [
        [x + c0 * radius, y0, z + s0 * radius],
        [x + c1 * radius, y0, z + s1 * radius],
        [x + c1 * radius, y1, z + s1 * radius],
        [x + c0 * radius, y1, z + s0 * radius],
      ],
      [[c0, 0, s0], [c1, 0, s1], [c1, 0, s1], [c0, 0, s0]],
      null,
      color,
    );
  }
}

/** 有方向的方塊（橋墩頂部的橫樑）：中心 (x, z)，along 方向 (tx, tz)，across 方向 (nx, nz) */
function addOrientedBox(mesh, x, z, tx, tz, nx, nz, halfAlong, halfAcross, y0, y1, color) {
  const corner = (sa, sn, y) => [x + tx * halfAlong * sa + nx * halfAcross * sn, y, z + tz * halfAlong * sa + nz * halfAcross * sn];
  // 四個側面：[起點角、終點角、朝外的方向]
  const sides = [
    [[-1, 1], [1, 1], [nx, 0, nz]],
    [[1, -1], [-1, -1], [-nx, 0, -nz]],
    [[1, 1], [1, -1], [tx, 0, tz]],
    [[-1, -1], [-1, 1], [-tx, 0, -tz]],
  ];
  for (const [[a1, b1], [a2, b2], normal] of sides) {
    mesh.face([corner(a1, b1, y0), corner(a2, b2, y0), corner(a2, b2, y1), corner(a1, b1, y1)], normal, null, color);
  }
  mesh.face([corner(-1, -1, y0), corner(1, -1, y0), corner(1, 1, y0), corner(-1, 1, y0)], [0, -1, 0], null, color);
  mesh.face([corner(-1, -1, y1), corner(1, -1, y1), corner(1, 1, y1), corner(-1, 1, y1)], [0, 1, 0], null, color);
}

/**
 * 建造高架道路：橋面、護欄、中央分隔島、標線、橋墩、匝道，以及它們的碰撞方塊。
 * 回傳的 Group 帶有 userData.wetSurfaces（下雨時會變濕的材質）。
 */
export function buildHighway(hw, { textures, collision }) {
  const asphalt = new MeshData();
  const concrete = new MeshData();
  const paint = new MeshData();
  const top = hw.deckTop;
  const bottom = hw.bottom;
  const half = hw.halfWidth;
  const paintY = top + 0.012;

  // 1. 整圈的橋面、底面、中央分隔島（直線段取樣稀一點，彎道密一點）
  const loop = hw.framesBetween(0, hw.length, 12, 2);
  sweep(asphalt, loop, [[-half, top], [half, top]], null, worldUV);
  sweep(concrete, loop, [[half, bottom], [-half, bottom]], COLORS.under);
  const median = [[-0.3, top], [-0.3, top + 0.08], [-0.12, top + 0.32], [-0.1, top + BARRIER_HEIGHT], [0.1, top + BARRIER_HEIGHT], [0.12, top + 0.32], [0.3, top + 0.08], [0.3, top]];
  sweep(concrete, loop, median, COLORS.barrier);
  barrierBoxes(collision, hw.framesBetween(0, hw.length, 40, 1.5), -0.3, 0.3, top - 0.25, top + BARRIER_HEIGHT);

  // 2. 兩側的護欄與側面（匝道並排的地方沒有護欄）
  // 護欄斷面：取樣點在外側面上，往內是負的
  const edge = [[-0.4, top], [-0.4, top + 0.08], [-0.25, top + 0.32], [-0.22, top + BARRIER_HEIGHT], [0, top + BARRIER_HEIGHT], [0, bottom]];
  for (const carriage of [1, -1]) {
    const gaps = hw.mergeGaps(carriage);
    for (const [sA, sB] of subtractRanges(0, hw.length, gaps)) {
      const frames = offsetFrames(hw.framesBetween(sA, sB, 12, 2), carriage * half, carriage);
      sweep(concrete, frames, edge, COLORS.fascia);
      const boxFrames = offsetFrames(hw.framesBetween(sA, sB, 40, 1.5), carriage * half, carriage);
      barrierBoxes(collision, boxFrames, -0.4, 0, top - 0.25, top + BARRIER_HEIGHT);
    }
    // 缺口處：橋面邊線改成虛線（可以切換到匝道）
    const edgeLine = stripe(carriage * 8.1, carriage * 8.3, paintY);
    for (const [sA, sB] of gaps) {
      for (let s = sA; s < sB - 1; s += 6) sweep(paint, hw.framesBetween(s, Math.min(s + 3, sB), 12, 2), edgeLine, COLORS.white);
    }
    // 其他地方：實線邊線
    for (const [sA, sB] of subtractRanges(0, hw.length, gaps)) {
      sweep(paint, hw.framesBetween(sA, sB, 12, 2), edgeLine, COLORS.white);
    }
    // 靠中央分隔島的黃色實線、兩線道之間的白色虛線
    sweep(paint, loop, stripe(carriage * 0.62, carriage * 0.77, paintY), COLORS.yellow);
    const laneLine = stripe(carriage * 4.42, carriage * 4.58, paintY);
    for (let s = 0; s < hw.length - 1; s += 15) {
      sweep(paint, hw.framesBetween(s, Math.min(s + 6, hw.length), 12, 2), laneLine, COLORS.white);
    }
  }

  // 3. 直線段的橋面碰撞方塊（鏡頭、視線判斷用；站上去的高度由 surfaceAt 提供）
  for (const side of hw.sides) {
    const p = hw._toWorld(side, -hw.a, -half);
    const q = hw._toWorld(side, hw.a, half);
    collision.addBox(Math.min(p.x, q.x), bottom, Math.min(p.z, q.z), Math.max(p.x, q.x), top, Math.max(p.z, q.z), 'deck');
  }

  // 4. 橋墩：圓柱 + 頂部橫樑
  const capBottom = bottom - 0.8;
  for (const f of hw._pillarSpots()) {
    addColumn(concrete, f.x, f.z, 0.9, hw.curb, capBottom, COLORS.pillar);
    addOrientedBox(concrete, f.x, f.z, f.tx, f.tz, f.nx, f.nz, 1.1, 7.8, capBottom, bottom, COLORS.pillar);
    collision.addBox(f.x - 0.9, -0.5, f.z - 0.9, f.x + 0.9, bottom, f.z + 0.9, 'pillar');
  }

  // 5. 匝道
  for (const ramp of hw.ramps) buildRamp(hw, ramp, { asphalt, concrete, paint, collision });

  // 材質
  const group = new Group();
  group.name = 'Highway';
  const asphaltMaterial = new MeshStandardMaterial({ map: textures.asphalt, roughness: 0.93 });
  const concreteMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
  const paintMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.6,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  group.add(staticMesh(asphalt.build(), asphaltMaterial, { cast: true, receive: true, name: 'HighwayDeck' }));
  group.add(staticMesh(concrete.build(), concreteMaterial, { cast: true, receive: true, name: 'HighwayConcrete' }));
  group.add(staticMesh(paint.build(), paintMaterial, { receive: true, name: 'HighwayPaint' }));
  group.userData.wetSurfaces = [
    { material: asphaltMaterial, wetRoughness: 0.28, wetShade: 0.6 },
    { material: concreteMaterial, wetRoughness: 0.5, wetShade: 0.78 },
    { material: paintMaterial, wetRoughness: 0.32, wetShade: 0.8 },
  ];
  return group;
}

/** 一條匝道：實心的爬坡段（兩側擋土牆）＋ 和橋面並排的高架段（最後收窄接回橋面） */
function buildRamp(hw, ramp, { asphalt, concrete, paint, collision }) {
  const P = (u, w, y) => {
    const p = hw._rampPoint(ramp, u, w);
    return [p.x, y, p.z];
  };
  // 匝道局部方向在世界座標的單位向量
  const o = hw._rampPoint(ramp, 0, 0);
  const pu = hw._rampPoint(ramp, 1, 0);
  const pw = hw._rampPoint(ramp, 0, 1);
  const U = [pu.x - o.x, 0, pu.z - o.z]; // 往遠離路口的方向
  const W = [pw.x - o.x, 0, pw.z - o.z]; // 往匝道外側
  const neg = (v) => [-v[0], -v[1], -v[2]];
  const UP = [0, 1, 0];
  const DOWN = [0, -1, 0];
  const quad = (mesh, pts, n, color, uv = false) => mesh.face(pts, [n, n, n, n], uv ? pts.map(worldUV) : null, color);
  const curb = hw.curb;
  const top = hw.deckTop;
  const bottom = hw.bottom;
  const h = (u) => hw._rampHeight(u);

  // 爬坡段（實心）：每 2 公尺一段
  const steps = [];
  for (let u = RAMP_FOOT; u < RAMP_TOP; u += 2) steps.push(u);
  steps.push(RAMP_TOP);
  for (let i = 0; i < steps.length - 1; i++) {
    const u0 = steps[i];
    const u1 = steps[i + 1];
    const h0 = h(u0);
    const h1 = h(u1);
    quad(asphalt, [P(u0, RAMP_INNER, h0), P(u0, RAMP_OUTER, h0), P(u1, RAMP_OUTER, h1), P(u1, RAMP_INNER, h1)], UP, null, true);
    // 外側擋土牆：外面、頂面、裡面
    quad(concrete, [P(u0, RAMP_OUTER, curb), P(u1, RAMP_OUTER, curb), P(u1, RAMP_OUTER, h1 + BARRIER_HEIGHT), P(u0, RAMP_OUTER, h0 + BARRIER_HEIGHT)], W, COLORS.wall);
    quad(concrete, [P(u0, RAMP_OUTER - WALL, h0 + BARRIER_HEIGHT), P(u0, RAMP_OUTER, h0 + BARRIER_HEIGHT), P(u1, RAMP_OUTER, h1 + BARRIER_HEIGHT), P(u1, RAMP_OUTER - WALL, h1 + BARRIER_HEIGHT)], UP, COLORS.barrier);
    quad(concrete, [P(u0, RAMP_OUTER - WALL, h0), P(u1, RAMP_OUTER - WALL, h1), P(u1, RAMP_OUTER - WALL, h1 + BARRIER_HEIGHT), P(u0, RAMP_OUTER - WALL, h0 + BARRIER_HEIGHT)], neg(W), COLORS.barrier);
    // 內側擋土牆（隔開橋面底下）：朝橋面的一面、頂面、朝匝道的一面
    quad(concrete, [P(u0, RAMP_INNER, curb), P(u1, RAMP_INNER, curb), P(u1, RAMP_INNER, h1 + BARRIER_HEIGHT), P(u0, RAMP_INNER, h0 + BARRIER_HEIGHT)], neg(W), COLORS.wall);
    quad(concrete, [P(u0, RAMP_INNER, h0 + BARRIER_HEIGHT), P(u0, RAMP_INNER + WALL, h0 + BARRIER_HEIGHT), P(u1, RAMP_INNER + WALL, h1 + BARRIER_HEIGHT), P(u1, RAMP_INNER, h1 + BARRIER_HEIGHT)], UP, COLORS.barrier);
    quad(concrete, [P(u0, RAMP_INNER + WALL, h0), P(u1, RAMP_INNER + WALL, h1), P(u1, RAMP_INNER + WALL, h1 + BARRIER_HEIGHT), P(u0, RAMP_INNER + WALL, h0 + BARRIER_HEIGHT)], W, COLORS.barrier);
    // 白色邊線
    quad(paint, [P(u0, 9.55, h0 + 0.012), P(u0, 9.7, h0 + 0.012), P(u1, 9.7, h1 + 0.012), P(u1, 9.55, h1 + 0.012)], UP, COLORS.white);
    quad(paint, [P(u0, 16.65, h0 + 0.012), P(u0, 16.8, h0 + 0.012), P(u1, 16.8, h1 + 0.012), P(u1, 16.65, h1 + 0.012)], UP, COLORS.white);
  }
  // 爬坡段的盡頭（高架段底下看得到的牆面）
  quad(concrete, [P(RAMP_TOP, RAMP_INNER, curb), P(RAMP_TOP, RAMP_OUTER, curb), P(RAMP_TOP, RAMP_OUTER, bottom), P(RAMP_TOP, RAMP_INNER, bottom)], U, COLORS.wall);

  // 擋土牆的碰撞方塊（每 4 公尺一塊，高度跟著坡度）
  const box = (u0, u1, w0, w1, y0, y1, tag) => {
    const a = P(u0, w0, 0);
    const b = P(u1, w1, 0);
    collision.addBox(Math.min(a[0], b[0]), y0, Math.min(a[2], b[2]), Math.max(a[0], b[0]), y1, Math.max(a[2], b[2]), tag);
  };
  for (let u = RAMP_FOOT; u < RAMP_TOP; u += 4) {
    const u1 = Math.min(u + 4, RAMP_TOP);
    const yTop = h(u1) + BARRIER_HEIGHT;
    box(u, u1, RAMP_OUTER - WALL, RAMP_OUTER, -0.5, yTop, 'barrier');
    box(u, u1, RAMP_INNER, RAMP_INNER + WALL, -0.5, yTop, 'barrier');
  }
  box(RAMP_TOP - 0.4, RAMP_TOP, RAMP_INNER, RAMP_OUTER, -0.5, bottom, 'barrier'); // 盡頭的牆

  // 高架段：和橋面並排，最後收窄
  const end = RAMP_TOP + RAMP_MERGE;
  const taperStart = end - RAMP_TAPER;
  const elevated = [RAMP_TOP];
  for (let u = RAMP_TOP + 3; u < end; u += 3) elevated.push(u);
  if (!elevated.includes(taperStart)) elevated.push(taperStart);
  elevated.push(end);
  elevated.sort((p, q) => p - q);
  for (let i = 0; i < elevated.length - 1; i++) {
    const u0 = elevated[i];
    const u1 = elevated[i + 1];
    const w0 = hw._rampOuter(u0);
    const w1 = hw._rampOuter(u1);
    quad(asphalt, [P(u0, RAMP_INNER, top), P(u0, w0, top), P(u1, w1, top), P(u1, RAMP_INNER, top)], UP, null, true);
    quad(concrete, [P(u0, RAMP_INNER, bottom), P(u1, RAMP_INNER, bottom), P(u1, w1, bottom), P(u0, w0, bottom)], DOWN, COLORS.under);
  }
  // 高架段外緣的護欄：沿著外緣折線掃過去
  const edgeFrames = elevated.map((u) => {
    const w = hw._rampOuter(u);
    const p = hw._rampPoint(ramp, u, w);
    // 外緣的往外法線（在 u-w 平面上）
    let nu = 0;
    let nw = 1;
    if (u > taperStart) {
      const du = RAMP_TAPER;
      const dw = -(RAMP_OUTER - RAMP_INNER);
      const len = Math.hypot(du, dw);
      nu = -dw / len;
      nw = du / len;
    }
    const nx = U[0] * nu + W[0] * nw;
    const nz = U[2] * nu + W[2] * nw;
    const nlen = Math.hypot(nx, nz) || 1;
    return { x: p.x, z: p.z, nx: nx / nlen, nz: nz / nlen };
  });
  const edge = [[-0.4, top], [-0.4, top + 0.08], [-0.25, top + 0.32], [-0.22, top + BARRIER_HEIGHT], [0, top + BARRIER_HEIGHT], [0, bottom]];
  sweep(concrete, edgeFrames, edge, COLORS.fascia);
  for (let i = 0; i < edgeFrames.length - 1; i++) {
    const A = edgeFrames[i];
    const B = edgeFrames[i + 1];
    const steps2 = Math.max(1, Math.ceil(Math.hypot(B.x - A.x, B.z - A.z) / 1.5));
    for (let k = 0; k < steps2; k++) {
      const t0 = k / steps2;
      const t1 = (k + 1) / steps2;
      const f0 = { x: A.x + (B.x - A.x) * t0, z: A.z + (B.z - A.z) * t0, nx: A.nx, nz: A.nz };
      const f1 = { x: A.x + (B.x - A.x) * t1, z: A.z + (B.z - A.z) * t1, nx: B.nx, nz: B.nz };
      barrierBoxes(collision, [f0, f1], -0.4, 0, top - 0.25, top + BARRIER_HEIGHT);
    }
  }
  // 高架段和橋面之間的虛線（可以切換車道）
  for (let u = RAMP_TOP; u < end - 2; u += 6) {
    const u1 = Math.min(u + 3, end);
    quad(paint, [P(u, 9.05, top + 0.012), P(u, 9.2, top + 0.012), P(u1, 9.2, top + 0.012), P(u1, 9.05, top + 0.012)], UP, COLORS.white);
  }
  // 高架段的支柱（只蓋在草地上）
  for (const u of [RAMP_TOP + RAMP_MERGE - 19, RAMP_TOP + RAMP_MERGE - 7]) {
    const w = (RAMP_INNER + hw._rampOuter(u)) / 2;
    const p = hw._rampPoint(ramp, u, w);
    if (!hw.onLawn(p.x, p.z, 1.2)) continue;
    addColumn(concrete, p.x, p.z, 0.6, hw.curb, bottom, COLORS.pillar);
    collision.addBox(p.x - 0.6, -0.5, p.z - 0.6, p.x + 0.6, bottom, p.z + 0.6, 'pillar');
  }
}
