// [北台灣] 來回分開畫的兩條路（對向的單行道）有些地方中線靠得比路寬還近：路寬縮過（widths.mjs）還是疊在一起的，
// 1) 把兩條路的中線各往外側挪一點點。路口的點是大家共用的：挪了點，接在上面的路一起跟著動，不會斷開。
// 2) 旁邊有房子、挪不開的那一小段，路畫窄一點（切成另一條路，路寬寫在 fit）。
//
// 挪的做法：每 6 公尺看一次兩條路離多遠，太近就把兩邊線段的端點往外推，反覆做到不再動（position based dynamics）。
// 限制：最多挪 MOST 公尺、每前進 1 公尺最多偏 SLOPE、不要擠到旁邊的路、不要靠到房子、信義區和它外圍（接縫）不動。
const CELL = 30;
const STEP = 6; // 每幾公尺看一次
const PIECE = 16; // 長的直線切成這麼長，才能只挪中間一段
const GAP = 0.3; // 兩條路中間至少留多少
const MOST = 3; // 一個點最多挪幾公尺
const SLOPE = 0.09; // 每往前 1 公尺最多偏多少（路才不會歪歪扭扭）
const MEET = 14; // 兩條單行道會合成一條的地方：本來就會碰在一起，這麼近不管
const FREE = 55; // 離會合點這麼遠以後才要完全分開（中間慢慢拉開）
const HOUSE = 0.6; // 路邊離房子至少這麼遠（本來就更近的，不要再更近）
const ROUNDS = 240;
const SAMPLE = 3; // 房子的牆每幾公尺放一個點
const LANE = 2.45; // 縮窄以後一條車道至少這麼寬
const LEAST = 3.2; // 一條路至少這麼寬

const keyOf = (x, z) => x * 4194304 + z; // 公寸
const put = (map, key, value) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};
const cellOf = (x, z) => Math.floor(x / CELL) * 100003 + Math.floor(z / CELL);
const levelOf = (r) => (r.b || r.y > 0 ? r.y || 1 : 0);

function register(map, s, pad) {
  for (let i = Math.floor((Math.min(s.ax, s.bx) - pad) / CELL); i <= Math.floor((Math.max(s.ax, s.bx) + pad) / CELL); i++) {
    for (let j = Math.floor((Math.min(s.az, s.bz) - pad) / CELL); j <= Math.floor((Math.max(s.az, s.bz) + pad) / CELL); j++) put(map, i * 100003 + j, s);
  }
}

function near(map, x, z) {
  const out = new Set();
  const i = Math.floor(x / CELL);
  const j = Math.floor(z / CELL);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const s of map.get((i + a) * 100003 + j + b) ?? []) out.add(s);
  return out;
}

function segments(way, p) {
  const out = [];
  for (let k = 0; k + 3 < p.length; k += 2) {
    const len = Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
    if (len < 0.3) continue;
    out.push({ way, k, ax: p[k], az: p[k + 1], bx: p[k + 2], bz: p[k + 3], tx: (p[k + 2] - p[k]) / len, tz: (p[k + 3] - p[k + 1]) / len, len });
  }
  return out;
}

const opposite = (s, o) => (s.tx * o.tx + s.tz * o.tz) * s.way.dir * o.way.dir < -0.94;
/** (x, z) 在線段 o 的哪一邊、多遠；不在 o 旁邊回傳 NaN */
function sideOf(o, x, z) {
  const u = (x - o.ax) * o.tx + (z - o.az) * o.tz;
  if (u < -0.5 || u > o.len + 0.5) return NaN;
  return (x - o.ax) * -o.tz + (z - o.az) * o.tx;
}

/** 兩條單行道（一來一往）會合成一條的點：[x, z, 往哪個方向分開] */
function mergePoints(list) {
  const ends = new Map();
  for (const way of list) {
    const { p } = way;
    const n = p.length;
    const add = (x, z, qx, qz, out) => {
      const len = Math.hypot(qx - x, qz - z) || 1;
      put(ends, keyOf(Math.round(x * 10), Math.round(z * 10)), { x, z, tx: (qx - x) / len, tz: (qz - z) / len, out, way });
    };
    // out：車子從這裡開出去
    add(p[0], p[1], p[2], p[3], way.dir > 0);
    add(p[n - 2], p[n - 1], p[n - 4], p[n - 3], way.dir < 0);
  }
  const cells = new Map();
  for (const at of ends.values()) {
    for (const a of at) {
      if (!a.out) continue;
      for (const b of at) {
        if (b.out || b.way === a.way || a.tx * b.tx + a.tz * b.tz < 0.7) continue;
        const len = Math.hypot(a.tx + b.tx, a.tz + b.tz);
        put(cells, Math.floor(a.x / FREE) * 100003 + Math.floor(a.z / FREE), { x: a.x, z: a.z, tx: (a.tx + b.tx) / len, tz: (a.tz + b.tz) / len });
      }
    }
  }
  /** (x, z) 離會合點多遠（在會合點分開的那一側、旁邊 side 公尺內才算） */
  return (x, z, side) => {
    let best = Infinity;
    const i = Math.floor(x / FREE);
    const j = Math.floor(z / FREE);
    for (let a = -1; a <= 1; a++) {
      for (let b = -1; b <= 1; b++) {
        for (const m of cells.get((i + a) * 100003 + j + b) ?? []) {
          const along = (x - m.x) * m.tx + (z - m.z) * m.tz;
          if (along < -4 || along > FREE) continue;
          if (Math.abs((x - m.x) * -m.tz + (z - m.z) * m.tx) > side) continue;
          best = Math.min(best, Math.max(0, along));
        }
      }
    }
    return best;
  };
}

/**
 * roads()、buildings()：重新讀一次（座標是公寸）；widthOf(r)：路寬；fixed(x, z)：不能動的地方（公尺）；ignore(r)：不管的路（信義區自己畫的）。
 * 回傳 { at(x, z)：路口的點挪到哪裡（公寸；沒有挪就是 undefined）、roads()：挪過、切過的路（fit：這一段的路寬） }
 */
export async function spreadRoads({ roads, buildings, widthOf, fixed, ignore = () => false, log }) {
  const usable = (r) => !r.t && !(r.y < 0) && r.k !== 'pedestrian' && r.k !== 'track' && !ignore(r);

  // 1) 哪些地方的對向單行道疊在一起
  const ones = [];
  const cells = new Map();
  for await (const r of roads()) {
    if (!r.o || !usable(r)) continue;
    const way = { id: r.id, p: r.p.map((v) => v / 10), half: widthOf(r) / 2, level: levelOf(r), dir: r.o < 0 ? -1 : 1 };
    way.segs = segments(way, way.p);
    ones.push(way);
    for (const s of way.segs) register(cells, s, way.half);
  }
  const meetAt = mergePoints(ones);
  const hot = new Set(); // 要處理的格子
  let before = 0;
  for (const way of ones) {
    for (const s of way.segs) {
      for (let d = Math.min(STEP / 2, s.len / 2); d < s.len; d += STEP) {
        const x = s.ax + s.tx * d;
        const z = s.az + s.tz * d;
        for (const o of near(cells, x, z)) {
          if (o.way === way || o.way.level !== way.level || !opposite(s, o)) continue;
          const g = Math.abs(sideOf(o, x, z));
          if (!(g > 0.2) || g > way.half + o.way.half + GAP - 0.1) continue;
          if (meetAt(x, z, way.half + o.way.half + 2) > MEET) before += STEP;
          for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) hot.add((Math.floor(x / CELL) + i) * 100003 + Math.floor(z / CELL) + j);
          break;
        }
      }
    }
  }

  // 2) 附近所有的路：端點編號（同一個位置就是同一個點）；單行道的長直線切成小段
  const nodes = new Map();
  const X = [];
  const Z = [];
  const still = [];
  const ways = [];
  const grid = new Map();
  const addNode = (x, z) => {
    X.push(x);
    Z.push(z);
    still.push(fixed(x, z) ? 1 : 0);
    return X.length - 1;
  };
  const nodeOf = (x, z) => {
    const key = keyOf(x, z);
    let id = nodes.get(key);
    if (id === undefined) nodes.set(key, (id = addNode(x / 10, z / 10)));
    return id;
  };
  const isHot = (ax, az, bx, bz) => {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (CELL / 2)));
    for (let q = 0; q <= n; q++) if (hot.has(cellOf(ax + ((bx - ax) * q) / n, az + ((bz - az) * q) / n))) return true;
    return false;
  };
  for await (const r of roads()) {
    if (r.k === 'track' || r.k === 'pedestrian') continue;
    const p = r.p.map((v) => v / 10);
    let touch = false;
    for (let k = 0; k + 3 < p.length && !touch; k += 2) touch = isHot(p[k], p[k + 1], p[k + 2], p[k + 3]);
    if (!touch) continue;
    const way = { id: r.id, half: widthOf(r) / 2, level: levelOf(r), one: !!r.o, dir: r.o < 0 ? -1 : 1, ids: [], extra: [], solid: usable(r), lanes: r.l || 1 };
    const q = [];
    for (let k = 0; k < p.length; k += 2) {
      if (k && fixed(p[k - 2], p[k - 1]) !== fixed(p[k], p[k + 1])) still[nodeOf(r.p[k - 2], r.p[k - 1])] = still[nodeOf(r.p[k], r.p[k + 1])] = 1; // 穿過接縫的那一段
      if (k && r.o && way.solid) {
        const len = Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
        const n = isHot(p[k - 2], p[k - 1], p[k], p[k + 1]) ? Math.ceil(len / PIECE) : 1;
        for (let c = 1; c < n; c++) {
          const x = p[k - 2] + ((p[k] - p[k - 2]) * c) / n;
          const z = p[k - 1] + ((p[k + 1] - p[k - 1]) * c) / n;
          way.ids.push(addNode(x, z));
          way.extra.push(1);
          q.push(x, z);
        }
      }
      way.ids.push(nodeOf(r.p[k], r.p[k + 1]));
      way.extra.push(0);
      q.push(p[k], p[k + 1]);
    }
    way.p = q;
    way.segs = segments(way, q);
    for (const s of way.segs) {
      s.a = way.ids[s.k / 2];
      s.b = way.ids[s.k / 2 + 1];
      if (way.solid) register(grid, s, way.half);
    }
    ways.push(way);
  }
  const N = X.length;

  // 3) 限制：[線段一的端點, 位置, 線段二的端點, 位置, 要離多遠, 哪一邊]
  const limits = [];
  /** 對向的兩條路在這裡應該離多遠（會合的地方慢慢拉開）；g：現在離多遠 */
  const wanted = (x, z, need, g) => {
    const meet = meetAt(x, z, need + 2);
    if (meet >= FREE) return need;
    if (meet < MEET) return Math.min(g, need);
    return Math.max(Math.min(g, need), (need * (meet - MEET)) / (FREE - MEET));
  };
  for (const way of ways) {
    if (!way.solid) continue;
    for (const s of way.segs) {
      if (still[s.a] && still[s.b]) continue;
      for (let d = Math.min(STEP / 2, s.len / 2); d < s.len; d += STEP) {
        const x = s.ax + s.tx * d;
        const z = s.az + s.tz * d;
        if (!hot.has(cellOf(x, z))) continue;
        for (const o of near(grid, x, z)) {
          if (o.way === way || o.way.level !== way.level || Math.abs(s.tx * o.tx + s.tz * o.tz) < 0.9) continue;
          const side = sideOf(o, x, z);
          const g = Math.abs(side);
          const need = way.half + o.way.half + GAP;
          if (!(g > 0.2) || g > need + 2) continue;
          const u = (x - o.ax) * o.tx + (z - o.az) * o.tz;
          // 旁邊同方向的、雙向的路：只要不變得更近
          const want = way.one && o.way.one && opposite(s, o) ? wanted(x, z, need, g) : Math.min(g, need);
          limits.push({ a: s.a, b: s.b, t: d / s.len, c: o.a, d: o.b, v: Math.min(1, Math.max(0, u / o.len)), want, side: Math.sign(side) });
        }
      }
    }
  }

  // 4) 房子的牆
  const walls = new Map();
  const small = 12;
  for await (const { p } of buildings()) {
    const mid = (p.length >> 2) << 1;
    if (!hot.has(cellOf(p[0] / 10, p[1] / 10)) && !hot.has(cellOf(p[mid] / 10, p[mid + 1] / 10))) continue;
    for (let k = 0, n = p.length; k < n; k += 2) {
      const ax = p[k] / 10;
      const az = p[k + 1] / 10;
      const bx = p[(k + 2) % n] / 10;
      const bz = p[(k + 3) % n] / 10;
      const m = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / SAMPLE));
      for (let q = 0; q < m; q++) {
        const x = ax + ((bx - ax) * q) / m;
        const z = az + ((bz - az) * q) / m;
        put(walls, Math.floor(x / small) * 100003 + Math.floor(z / small), [x, z]);
      }
    }
  }
  for (const way of ways) {
    if (!way.solid) continue;
    for (const s of way.segs) {
      if (still[s.a] && still[s.b]) continue;
      const done = new Set();
      for (let d = 0; d <= s.len + small; d += small) {
        const x = s.ax + s.tx * Math.min(d, s.len);
        const z = s.az + s.tz * Math.min(d, s.len);
        for (let i = -1; i <= 1; i++) {
          for (let j = -1; j <= 1; j++) {
            for (const w of walls.get((Math.floor(x / small) + i) * 100003 + Math.floor(z / small) + j) ?? []) {
              if (done.has(w)) continue;
              done.add(w);
              const u = (w[0] - s.ax) * s.tx + (w[1] - s.az) * s.tz;
              if (u < 0 || u > s.len) continue;
              const side = (w[0] - s.ax) * -s.tz + (w[1] - s.az) * s.tx;
              const g = Math.abs(side);
              if (g > way.half + HOUSE + MOST) continue;
              limits.push({ a: s.a, b: s.b, t: u / s.len, c: -1, wx: w[0], wz: w[1], want: Math.min(g, way.half + HOUSE), side: -Math.sign(side) });
            }
          }
        }
      }
    }
  }

  // 5) 反覆推開
  const dx = new Float64Array(N);
  const dz = new Float64Array(N);
  const px = (id) => X[id] + dx[id];
  const pz = (id) => Z[id] + dz[id];
  const links = [];
  const linked = new Set();
  for (const way of ways) {
    for (const s of way.segs) {
      const key = s.a < s.b ? s.a * 4194304 + s.b : s.b * 4194304 + s.a;
      if (linked.has(key)) continue;
      linked.add(key);
      links.push(s.a, s.b, s.len);
    }
  }
  const push = (id, x, z) => {
    if (still[id]) return;
    dx[id] += x;
    dz[id] += z;
  };
  for (let round = 0; round < ROUNDS; round++) {
    for (const c of limits) {
      const x = px(c.a) * (1 - c.t) + px(c.b) * c.t;
      const z = pz(c.a) * (1 - c.t) + pz(c.b) * c.t;
      const wall = c.c < 0;
      const from = wall ? c.a : c.c;
      const to = wall ? c.b : c.d;
      let tx = px(to) - px(from);
      let tz = pz(to) - pz(from);
      const len = Math.hypot(tx, tz) || 1;
      tx /= len;
      tz /= len;
      const g = wall ? ((x - c.wx) * -tz + (z - c.wz) * tx) * c.side : ((x - px(from)) * -tz + (z - pz(from)) * tx) * c.side;
      if (g >= c.want - 0.01) continue;
      // 往旁邊推：線段的端點照位置分
      const wa = still[c.a] ? 0 : 1 - c.t;
      const wb = still[c.b] ? 0 : c.t;
      const wc = wall || still[c.c] ? 0 : 1 - c.v;
      const wd = wall || still[c.d] ? 0 : c.v;
      const sum = wa * (1 - c.t) + wb * c.t + (wall ? 0 : wc * (1 - c.v) + wd * c.v);
      if (sum < 1e-6) continue;
      const f = ((wall ? 0.7 : 0.5) * (c.want - g)) / sum;
      const nx = -tz * c.side * f;
      const nz = tx * c.side * f;
      push(c.a, nx * wa, nz * wa);
      push(c.b, nx * wb, nz * wb);
      if (wall) continue;
      push(c.c, -nx * wc, -nz * wc);
      push(c.d, -nx * wd, -nz * wd);
    }
    // 不要歪太快：相鄰的點挪的量差太多就拉近
    for (let k = 0; k < links.length; k += 3) {
      const a = links[k];
      const b = links[k + 1];
      const ex = dx[b] - dx[a];
      const ez = dz[b] - dz[a];
      const e = Math.hypot(ex, ez);
      const most = links[k + 2] * SLOPE;
      if (e <= most) continue;
      const f = ((e - most) / e) * (still[a] || still[b] ? 1 : 0.5);
      push(a, ex * f, ez * f);
      push(b, -ex * f, -ez * f);
    }
    for (let id = 0; id < N; id++) {
      const d = Math.hypot(dx[id], dz[id]);
      if (d > MOST) {
        dx[id] *= MOST / d;
        dz[id] *= MOST / d;
      }
    }
  }

  // 6) 挪好的位置
  const moved = new Map();
  let far = 0;
  for (const [key, id] of nodes) {
    const x = Math.round(px(id) * 10);
    const z = Math.round(pz(id) * 10);
    if (x === Math.round(X[id] * 10) && z === Math.round(Z[id] * 10)) continue;
    moved.set(key, [x, z]);
    if (Math.hypot(dx[id], dz[id]) > 1) far++;
  }

  // 7) 還是疊到的地方：那一小段畫窄一點
  const after = new Map();
  for (const way of ways) {
    if (!way.one || !way.solid) continue;
    way.q = way.ids.flatMap((id) => [px(id), pz(id)]);
    way.segs = segments(way, way.q);
    for (const s of way.segs) register(after, s, way.half);
  }
  const paths = new Map(); // 路的編號 → [{ p（公寸）, fit }]
  let left = 0;
  let thin = 0;
  for (const way of ways) {
    const { ids, extra } = way;
    const n = ids.length;
    const half = new Float64Array(n - 1).fill(way.half); // 每一小段可以多寬
    if (way.q) {
      for (const s of way.segs) {
        for (let d = Math.min(STEP / 2, s.len / 2); d < s.len; d += STEP) {
          const x = s.ax + s.tx * d;
          const z = s.az + s.tz * d;
          for (const o of near(after, x, z)) {
            if (o.way === way || o.way.level !== way.level || !opposite(s, o)) continue;
            const g = Math.abs(sideOf(o, x, z));
            const need = way.half + o.way.half + 0.1;
            if (!(g > 0.2) || g > need || meetAt(x, z, need + 2) < (MEET + FREE) / 2) continue;
            const room = ((g - 0.1) * way.half) / (way.half + o.way.half);
            const k = s.k / 2;
            half[k] = Math.min(half[k], room);
          }
        }
      }
      const least = Math.min(way.half, Math.max(LEAST, way.lanes * LANE) / 2);
      for (let k = 0; k < n - 1; k++) {
        const len = Math.hypot(way.q[k * 2 + 2] - way.q[k * 2], way.q[k * 2 + 3] - way.q[k * 2 + 1]);
        if (half[k] < way.half - 0.05) thin += len;
        if (half[k] < least) {
          left += len;
          half[k] = least;
        }
      }
    }
    // 相鄰、差不多寬的併在一起（短短一段太寬的也併進去）
    const cut = [];
    for (let k = 0; k < n - 1; k++) {
      const len = Math.hypot(px(ids[k + 1]) - px(ids[k]), pz(ids[k + 1]) - pz(ids[k]));
      const last = cut[cut.length - 1];
      if (last && (Math.abs(last.half - half[k]) < 0.3 || last.len < 20)) {
        last.half = Math.min(last.half, half[k]);
        last.to = k + 1;
        last.len += len;
      } else cut.push({ from: k, to: k + 1, half: half[k], len });
    }
    if (cut.length > 1 && cut[cut.length - 1].len < 20) {
      const last = cut.pop();
      const prev = cut[cut.length - 1];
      prev.half = Math.min(prev.half, last.half);
      prev.to = last.to;
    }
    const pieces = cut.map((c) => {
      const p = [];
      for (let k = c.from; k <= c.to; k++) {
        // 切出來的點：沒有真的彎就不用留
        if (extra[k] && k > c.from && k < c.to && Math.abs(bend(px, pz, p, ids[k], ids[k + 1])) < 0.15) continue;
        p.push(Math.round(px(ids[k]) * 10), Math.round(pz(ids[k]) * 10));
      }
      return { p, fit: Math.round(c.half * 20) / 10 };
    });
    if (pieces.length === 1 && Math.abs(pieces[0].fit - way.half * 2) < 0.1 && pieces[0].p.length === (n - extra.reduce((a, b) => a + b, 0)) * 2 && ids.every((id, k) => extra[k] || !moved.has(keyOf(Math.round(X[id] * 10), Math.round(Z[id] * 10))))) continue;
    paths.set(way.id, pieces);
  }
  log(`對向的路疊在一起 ${(before / 1000).toFixed(1)} 公里（會合處不算）；挪了 ${moved.size} 個點（超過 1 公尺的 ${far} 個），${(thin / 1000).toFixed(1)} 公里再畫窄一點；還有 ${(left / 1000).toFixed(1)} 公里太擠分不開`);
  const at = (x, z) => moved.get(keyOf(x, z));
  return {
    at,
    async *roads() {
      for await (const r of roads()) {
        const pieces = paths.get(r.id);
        if (pieces) {
          for (let k = 0; k < pieces.length; k++) yield { ...r, id: k ? r.id + k / 64 : r.id, p: pieces[k].p, fit: pieces[k].fit };
          continue;
        }
        let p = r.p;
        for (let k = 0; k < p.length; k += 2) {
          const to = at(r.p[k], r.p[k + 1]);
          if (!to) continue;
          if (p === r.p) p = r.p.slice();
          p[k] = to[0];
          p[k + 1] = to[1];
        }
        yield p === r.p ? r : { ...r, p };
      }
    },
  };
}

/** 從上一個留下的點到 b，中間的點 a 偏離直線多少 */
function bend(px, pz, p, a, b) {
  const x = p[p.length - 2] / 10;
  const z = p[p.length - 1] / 10;
  const tx = px(b) - x;
  const tz = pz(b) - z;
  const len = Math.hypot(tx, tz) || 1;
  return ((px(a) - x) * -tz + (pz(a) - z) * tx) / len;
}
