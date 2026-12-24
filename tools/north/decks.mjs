// [北台灣] 橋面高度：高架道路、橋、匝道、高架鐵路（build-tiles.mjs 用）
//
// 所有的橋一起算，接到同一點的橋高度會連續：
// - 橋的兩頭（接地面的路）在地面上，中間依 layer 抬高（layer 1 = 7 公尺、2 = 14 公尺…），從兩頭慢慢爬上去
// - 跨過路、鐵路、別的橋的地方一定比下面高（車子、火車過得去）；爬不上去就把引道往外延長到地面的路上（最多到下一個路口）
// - 坡度有上限（國道 5.5%、一般的路 9%、鐵路 4.5%）；引道真的不夠長時，最陡 15%
// - 兩座橋中間很短的平地：連成一座，不要一直上上下下
// - 地面的匝道接到高架道路的中間：從高架的高度慢慢降到地面
// - 匝道分出去、併進來的地方，還有並排的兩條高架，路面疊在一起的一段一樣高（不然一條的護欄會擋在另一條的車道上）；
//   只疊到一點點、高度又不一樣的，往旁邊挪開（圖上的路寬是估計的）；
//   從地面的路分出去的匝道也一樣，和地面的路分開以後才開始爬
//
// 路的格式和 roads.ndjson、lines.ndjson 一樣：{ id, k 種類, p 公寸座標, b 橋, t 隧道, y layer }

const STEP = 15; // 橋面每 15 公尺至少一個點
const LAYER = 7; // 每一層 7 公尺（橋底 5.7 公尺；6.7 公尺高的路燈不會從橋面穿出來）
const RISE = 14; // 沒有要跨過什麼的時候：每抬高 1 公尺用 14 公尺慢慢爬（7 公尺用 98 公尺）
const MERGE = 300; // 匝道和主線併在一起的地方，最多往外看多遠
const OVERLAP = 1; // 路面疊在一起超過這麼多（公尺）：一樣高；比這少的往旁邊挪開
const APART = 1.2; // 來回兩條高架中間空這麼少：一樣高（同一座橋）
const DESCENT = 0.11; // 匝道剩下的長度用這個坡度還降得到地面，才繼續和主線一樣高
const REACH = { road: 150, rail: 260 }; // 引道最多往外延長多遠
const SHARE = 8; // 同一條路的兩頭都是引道：中間至少留這麼長的平地
const GAP = { main: 260, road: 45, rail: 150 }; // 兩座橋中間的平地比這短：連成一座
const STEEP = { road: 0.15, rail: 0.08 };
const NEAR = 150; // 橋附近的格子大小（只留橋附近的地面的路）
const MAX_LIFT = 36;
const RANK = { motorway: 10, trunk: 9, primary: 8, secondary: 7, tertiary: 6, motorway_link: 8, trunk_link: 7, primary_link: 7, secondary_link: 6, tertiary_link: 5, busway: 6, unclassified: 4, residential: 3, living_street: 2, service: 1, pedestrian: 1, track: 0 };

const isMain = (k) => /^(motorway|trunk)(_link)?$/.test(k);
/** 畫成橋的路：標了橋的；國道、快速道路標了 layer 1 以上的（路堤，和下面的路不同高） */
export const onDeck = (r) => !r.t && Boolean(r.b || (r.y >= 1 && isMain(r.k)));
const slopeOf = (k) => (k.startsWith('rail:') ? 0.045 : k === 'motorway' ? 0.055 : k === 'trunk' ? 0.065 : k.endsWith('_link') ? 0.12 : 0.09);
const roadLift = (r) => (r.y >= 1 ? LAYER * Math.min(r.y, 4) : r.y < 0 ? 0 : 1.5);
const railLift = (r) => (r.y < 0 ? 0 : Math.max(8.5, LAYER * Math.min(r.y || 1, 4)));
const LOW = 3.8; // 橋面離下面的路不到這麼高：車子過不去

/** 上面那條比下面那條至少高多少（橋面厚 1.3 公尺） */
const CLEAR = { road: 5.5, small: 5, walk: 4, rail: 6.8 };
const clearOver = (k) => (k.startsWith('rail:') ? CLEAR.rail : k === 'pedestrian' ? CLEAR.walk : RANK[k] <= 1 ? CLEAR.small : CLEAR.road);

/** 位置（公寸）→ 編號 */
export const keyOf = (x, z) => (x + 2e6) * 4e6 + (z + 2e6);
/** 編號 → [x, z]（公寸） */
export const placeOf = (key) => [Math.floor(key / 4e6) - 2e6, (key % 4e6) - 2e6];
/** 0 → 1：頭尾各 e 的一段慢慢彎，中間是直的（e = 0.5 時中間最陡是平均的 2 倍；0.15 時是 1.18 倍） */
const ease = (t, e) => {
  if (e >= 0.5) return smooth(t);
  const u = Math.min(1, Math.max(0, t));
  const k = 1 / (1 - e);
  if (u < e) return (k * u * u) / (2 * e);
  if (u > 1 - e) return 1 - (k * (1 - u) * (1 - u)) / (2 * e);
  return k * (u - e / 2);
};
const smooth = (t) => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};

/** 最小堆（數字小的先出來） */
class Heap {
  constructor() {
    this.v = [];
    this.n = [];
  }

  get size() {
    return this.v.length;
  }

  push(value, node) {
    const { v, n } = this;
    let i = v.length;
    v.push(value);
    n.push(node);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (v[p] <= value) break;
      v[i] = v[p];
      n[i] = n[p];
      i = p;
    }
    v[i] = value;
    n[i] = node;
  }

  /** 拿出最小的：值放在 this.value，回傳 node */
  pop() {
    const { v, n } = this;
    const node = n[0];
    this.value = v[0];
    const value = v.pop();
    const last = n.pop();
    const size = v.length;
    if (size) {
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= size) break;
        if (c + 1 < size && v[c + 1] < v[c]) c++;
        if (v[c] >= value) break;
        v[i] = v[c];
        n[i] = n[c];
        i = c;
      }
      v[i] = value;
      n[i] = last;
    }
    return node;
  }
}

/**
 * roads()、rails()：重新讀一次道路、鐵路（非同步）；heightAt(x, z)：地面高度；
 * carve(points)：橋面比地面低的地方把地形挖低；widthOf(r)：路寬；drawn(r, x, z)：地面的路在這裡是不是我們畫的（信義區裡面的不是）；keep：有紅綠燈、斑馬線的點（引道不能延長過去）
 * 回傳 { road, rail }：Map（id → 一段一段 [{ p 公尺座標, deck 每點的橋面高度（地面的是 null） }]），沒有列出來的就是整條在地面
 */
export async function solveDecks(options) {
  const quiet = { ...options, probe: true, log: () => {} };
  const { through } = await solveOnce({ ...quiet, through: new Set() });
  // 穿過去以後，接上來的匝道變不成坡道的（會有一個高低差）：那座橋維持原本的樣子
  for (let k = 0; k < 2 && through.size; k++) {
    const { bad } = await solveOnce({ ...quiet, through });
    if (!bad.size) break;
    for (const key of bad) through.delete(key);
  }
  return solveOnce({ ...options, probe: false, through });
}

/**
 * through：引道可以穿過匝道口的橋頭（位置）；
 * probe：只試算（地形不動），回傳 { through 太低的橋的橋頭, bad 穿過以後匝道接不平的橋頭 }
 */
async function solveOnce({ roads, rails, roadClasses, heightAt, carve, widthOf, drawn, keep, log, through, probe }) {
  // 點
  const X = [];
  const Z = [];
  const ground = [];
  const target = []; // 想要抬高多少
  const fixed = []; // 一定在地面
  const foot = []; // 橋的端點（基準高度＝地面）
  const adj = []; // [鄰居, 距離, 坡度…]
  const half = []; // 路面半寬
  const newNode = (x, z, lift, wide) => {
    X.push(x);
    Z.push(z);
    half.push(wide);
    ground.push(heightAt(x, z));
    target.push(lift);
    fixed.push(0);
    foot.push(0);
    adj.push([]);
    return X.length - 1;
  };
  const segs = []; // 橋面的線段：{ a, b, k 種類, layer, ramp 是不是延長出去的引道, o 單行道（a → b） }
  const link = (a, b, k, layer, ramp, o = false, low = false) => {
    if (a === b) return;
    const d = Math.hypot(X[a] - X[b], Z[a] - Z[b]);
    const s = slopeOf(k);
    adj[a].push(b, d, s);
    adj[b].push(a, d, s);
    segs.push({ a, b, k, layer, ramp, o, low });
  };
  /** 折線（公寸）→ 補過點的公尺座標，和每一點離起點多遠 */
  const refine = (src) => {
    const p = [src[0] / 10, src[1] / 10];
    const at = [0];
    const corner = [0]; // 原始的點是第幾個
    for (let v = 2; v < src.length; v += 2) {
      const ax = src[v - 2] / 10;
      const az = src[v - 1] / 10;
      const dx = src[v] / 10 - ax;
      const dz = src[v + 1] / 10 - az;
      const d = Math.hypot(dx, dz);
      const n = Math.max(1, Math.ceil(d / STEP));
      const s0 = at[at.length - 1];
      for (let q = 1; q <= n; q++) {
        p.push(ax + (dx * q) / n, az + (dz * q) / n);
        at.push(s0 + (d * q) / n);
      }
      corner.push(at.length - 1);
    }
    return { p, at, corner };
  };

  const out = { road: new Map(), rail: new Map() };
  const nets = {
    road: { source: roads, accept: (r) => roadClasses.includes(r.k), deck: onDeck, lift: roadLift },
    rail: { source: rails, accept: (r) => r.k.startsWith('rail:'), deck: (r) => !r.t && Boolean(r.b), lift: railLift },
  };
  const cell = (x, z) => Math.floor(x / NEAR) * 100000 + Math.floor(z / NEAR);
  const near = new Set();
  const stats = { ends: 0, chains: 0, gaps: 0, ramps: 0, noRamp: 0, crossings: 0, free: 0, blocked: 0, beside: 0, rungs: 0, untied: 0, dropped: 0, twins: 0, moved: 0, under: 0, flat: 0, passed: 0, forks: 0, spans: 0 };

  // 1) 橋
  for (const [kind, net] of Object.entries(nets)) {
    net.kind = kind;
    net.nodeAt = new Map(); // 位置 → 點
    net.arms = new Map(); // 位置 → 有幾條橋的手臂（端點 1、中間 2）
    net.rank = new Map();
    net.ways = [];
    for await (const r of net.source()) {
      if (!net.accept(r) || !net.deck(r) || r.p.length < 4) continue;
      const lift = net.lift(r);
      const wide = kind === 'rail' ? 2.5 : widthOf(r) / 2;
      const { p, corner } = refine(r.p);
      const nodes = new Array(p.length / 2);
      corner.forEach((k, v) => {
        const key = keyOf(r.p[v * 2], r.p[v * 2 + 1]);
        let id = net.nodeAt.get(key);
        if (id === undefined) net.nodeAt.set(key, (id = newNode(p[k * 2], p[k * 2 + 1], lift, wide)));
        else {
          target[id] = Math.max(target[id], lift);
          half[id] = Math.max(half[id], wide);
        }
        nodes[k] = id;
        net.arms.set(key, (net.arms.get(key) ?? 0) + (v === 0 || v === corner.length - 1 ? 1 : 2));
        net.rank.set(key, Math.max(net.rank.get(key) ?? 0, RANK[r.k] ?? 0));
      });
      for (let k = 0; k < nodes.length; k++) if (nodes[k] === undefined) nodes[k] = newNode(p[k * 2], p[k * 2 + 1], lift, wide);
      for (let k = 1; k < nodes.length; k++) link(nodes[k - 1], nodes[k], r.k, r.y || 0, false, r.o === 1, !!r.lifted);
      // 信義區自己畫的橋都畫在地面上（大直橋、麥帥一橋）：伸到外面的那一段要從邊界的地面慢慢爬上去
      if (kind === 'road') for (let k = 0; k < nodes.length; k++) if (!drawn(r, p[k * 2], p[k * 2 + 1])) fixed[nodes[k]] = 1;
      for (let k = 0; k < p.length; k += 2) {
        for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) near.add(cell(p[k] + dx * NEAR, p[k + 1] + dz * NEAR));
      }
      net.ways.push({ id: r.id, k: r.k, half: wide, p, nodes, ends: [keyOf(r.p[0], r.p[1]), keyOf(r.p[r.p.length - 2], r.p[r.p.length - 1])] });
    }
  }
  // 2) 橋附近的地面的路、鐵路
  for (const net of Object.values(nets)) {
    net.ground = [];
    net.gArms = new Map();
    net.gRank = new Map(); // 位置 → 接在這裡的地面的路，最大的等級
    net.gEnds = new Map(); // 位置 → 從這裡開始或結束的路
    net.paths = new Set(); // 步道經過的位置
    for await (const r of net.source()) {
      if (r.t || !net.accept(r) || net.deck(r) || r.p.length < 4) continue;
      let hit = false;
      // 很長的直線（高速公路）兩頭都離橋很遠，中間也要看
      for (let k = 0; k + 3 < r.p.length && !hit; k += 2) {
        const [ax, az, bx, bz] = [r.p[k] / 10, r.p[k + 1] / 10, r.p[k + 2] / 10, r.p[k + 3] / 10];
        const parts = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / NEAR));
        for (let q = 0; q <= parts && !hit; q++) hit = near.has(cell(ax + ((bx - ax) * q) / parts, az + ((bz - az) * q) / parts));
      }
      if (!hit) continue;
      const n = r.p.length / 2;
      const index = net.ground.length;
      let length = 0;
      for (let v = 2; v < r.p.length; v += 2) length += Math.hypot(r.p[v] - r.p[v - 2], r.p[v + 1] - r.p[v - 1]) / 10;
      // head、tail：從頭、從尾算起有幾公尺變成引道；whole：整條連成橋
      net.ground.push({ id: r.id, k: r.k, y: r.y || 0, n: r.n, src: r.p, b: r.b, half: net.kind === 'rail' ? 2.5 : widthOf(r) / 2, length, head: 0, tail: 0, whole: false });
      if (r.k === 'track' || r.k === 'pedestrian') {
        for (let v = 0; v < n; v++) net.paths.add(keyOf(r.p[v * 2], r.p[v * 2 + 1])); // 步道接在路上：不影響引道
        continue;
      }
      for (let v = 0; v < n; v++) {
        const key = keyOf(r.p[v * 2], r.p[v * 2 + 1]);
        const end = v === 0 || v === n - 1;
        net.gArms.set(key, (net.gArms.get(key) ?? 0) + (end ? 1 : 2));
        net.gRank.set(key, Math.max(net.gRank.get(key) ?? 0, RANK[r.k] ?? 0));
        if (end) {
          if (!net.gEnds.has(key)) net.gEnds.set(key, []);
          net.gEnds.get(key).push(index);
        }
      }
    }
  }
  log(`橋面：道路 ${nets.road.ways.length} 條、鐵路 ${nets.rail.ways.length} 條，${X.length} 個點；附近的地面道路 ${nets.road.ground.length} 條`);

  // 3) 橋的端點：往外沿著地面的路走，找可以延長引道的一段
  /** 地面的路 g 從這一頭（rev：從尾巴）算起，還有幾公尺可以當引道 */
  const roomOf = (g, rev) => {
    if (g.whole || (rev ? g.tail : g.head)) return 0;
    const other = rev ? g.head : g.tail;
    return other ? g.length - other - SHARE : g.length;
  };
  const revOf = (g, key) => keyOf(g.src[0], g.src[1]) !== key;
  /** 從 key 沿著地面的路 index 往外走，最多 limit 公尺。parts：[{ index, rev, p, at, upTo }]（at：離橋多遠） */
  const walk = (net, key, index, limit) => {
    const pass = net.kind === 'road' && through.has(key); // 可以穿過匝道口
    const parts = [];
    const passed = []; // 穿過的匝道口：{ key, part, k 第幾個點 }
    let total = 0;
    const seen = new Set();
    for (;;) {
      const g = net.ground[index];
      const rev = revOf(g, key);
      const room = roomOf(g, rev);
      if (seen.has(index) || room < 4) return { parts, passed, total, stop: 'used' };
      seen.add(index);
      const n = g.src.length / 2;
      let src = g.src;
      if (rev) {
        src = [];
        for (let v = n - 1; v >= 0; v--) src.push(g.src[v * 2], g.src[v * 2 + 1]);
      }
      const { p, at, corner } = refine(src);
      const part = { index, rev, p, at, base: total, upTo: 0 };
      parts.push(part);
      for (let v = 1; v < n; v++) {
        const x = src[v * 2];
        const z = src[v * 2 + 1];
        if (net.kind === 'road' && !drawn(g, (x + src[v * 2 - 2]) / 20, (z + src[v * 2 - 1]) / 20)) return { parts, passed, total: total + part.upTo, stop: 'core' };
        part.upTo = at[corner[v]];
        if (part.upTo > room + 0.01) return { parts, passed, total: total + room, stop: 'shared' }; // 另一頭的橋已經用了後面那一段
        const here = keyOf(x, z);
        const length = total + part.upTo;
        if (net.nodeAt.has(here)) return { parts, passed, total: length, stop: 'bridge', key: here, last: g.k };
        if (keep.has(here)) return { parts, passed, total: length, stop: 'crossing' };
        let next;
        if (net.gArms.get(here) !== 2) {
          next = pass ? beyond(net, here, { k: g.k, index }, v === n - 1, [src[v * 2 - 2], src[v * 2 - 1], x, z]) : null;
          if (next === null) return { parts, passed, total: length, stop: 'junction', key: here };
          passed.push({ key: here, part, k: corner[v] });
        }
        if (length >= limit) return { parts, passed, total: length, stop: 'limit' };
        if (v === n - 1) {
          next ??= net.gEnds.get(here).find((q) => q !== index);
          if (next === undefined) return { parts, passed, total: length, stop: 'junction' };
          total = length;
          key = here;
          index = next;
        }
      }
      if (parts[parts.length - 1] === part && index === part.index) return { parts, passed, total: total + part.upTo, stop: 'junction' };
    }
  };
  /**
   * 匝道口：主線（k 種類、編號 index）從這裡穿過去，旁邊只有匝道的頭尾接上來。
   * 回傳主線的下一條（還在同一條路上回傳 undefined），不能穿過回傳 null
   */
  const beyond = (net, here, { k, index = -1 }, last, [ax, az, x, z]) => {
    if (!/^(motorway|trunk|primary)(_link)?$/.test(k)) return null;
    let next;
    let sides = 0;
    for (const q of net.gEnds.get(here) ?? []) {
      if (q === index) continue;
      const o = net.ground[q];
      const at = keyOf(o.src[0], o.src[1]) === here ? 2 : o.src.length - 4;
      const [bx, bz] = [o.src[at], o.src[at + 1]];
      const cos = ((x - ax) * (bx - x) + (z - az) * (bz - z)) / (Math.hypot(x - ax, z - az) * Math.hypot(bx - x, bz - z) || 1);
      if (last && next === undefined && o.k === k && cos > 0.9 && roomOf(o, revOf(o, here)) >= 4) next = q;
      else if (o.k.endsWith('_link') || RANK[o.k] <= 4) sides++;
      else return null;
    }
    if ((last && next === undefined) || sides > 2 || net.gArms.get(here) !== (index < 0 ? 1 : 2) + sides) return null;
    return next;
  };
  /** 走過的路變成橋面的點（從 start 這個點開始）；回傳 [{ part, nodes }] */
  const lay = (net, start, parts, limit, { lift, layer, ramp, end = null }) => {
    let prev = start;
    const list = [];
    for (const part of parts) {
      const g = net.ground[part.index];
      const nodes = [prev];
      let k = 1;
      for (; k < part.at.length && part.at[k] <= part.upTo + 1e-6; k++) {
        const s = part.base + part.at[k];
        const stop = s > limit + 1e-6;
        let x = part.p[k * 2];
        let z = part.p[k * 2 + 1];
        if (stop) {
          // 停在路的中間
          const f = (limit - part.base - part.at[k - 1]) / (part.at[k] - part.at[k - 1]);
          if (f < 0.02) break;
          x = part.p[k * 2 - 2] + (x - part.p[k * 2 - 2]) * f;
          z = part.p[k * 2 - 1] + (z - part.p[k * 2 - 1]) * f;
        }
        const last = part === parts[parts.length - 1] && Math.abs(part.at[k] - part.upTo) < 1e-6;
        const id = last && end !== null && !stop ? end : newNode(x, z, lift, g.half);
        link(prev, id, g.k, layer, ramp);
        nodes.push(id);
        prev = id;
        if (stop) break;
      }
      if (nodes.length > 1) list.push({ index: part.index, rev: part.rev, nodes, done: nodes.length });
      const taken = Math.min(part.upTo, limit - part.base);
      if (part.rev) g.tail = Math.max(g.tail, taken);
      else g.head = Math.max(g.head, taken);
      if (part.base + part.upTo >= limit) break;
    }
    return { list, last: prev };
  };

  /**
   * 橋頭剛好是分岔：兩條以上的橋從這一點分開（或併在一起），地面的路只有一條、在正對面。
   * 和一般的橋頭一樣要做引道，不然主線會停在一面牆前面
   */
  const forkHead = (net, key, node) => {
    const g = net.ground[net.gEnds.get(key)?.[0]];
    if (!g) return false;
    const at = revOf(g, key) ? g.src.length - 4 : 2;
    const way = (x, z) => {
      const d = Math.hypot(x - X[node], z - Z[node]) || 1;
      return [(x - X[node]) / d, (z - Z[node]) / d];
    };
    const [gx, gz] = way(g.src[at] / 10, g.src[at + 1] / 10);
    const arms = [];
    for (let q = 0; q < adj[node].length; q += 3) arms.push(way(X[adj[node][q]], Z[adj[node][q]]));
    if (arms.some(([x, z], i) => x * gx + z * gz > 0.25 || arms.some(([u, v], j) => j > i && x * u + z * v < -0.3))) return false;
    return true;
  };
  /** 橋頭就是平面路口：好幾座橋接在這裡，地面的路過去一點點就是紅綠燈、斑馬線 */
  const flatHead = (net, key) => {
    const index = net.gEnds.get(key)?.[0];
    if (index === undefined) return false;
    const w = walk(net, key, index, 45);
    return w.stop === 'crossing' && w.total < 40;
  };

  /** 這幾段路都變成橋了；只用到前面一段的（橋接在路的中間）剩下的還是地面 */
  const allUsed = (net, parts) => {
    for (const part of parts) if (part.upTo > net.ground[part.index].length - 0.5) net.ground[part.index].whole = true;
  };

  const chains = []; // 橋頭往外延長：{ key, node, stop 停在什麼地方, total 走了多遠 }（檢查用）
  const jobs = []; // 延長出去的引道：{ net, list }
  const thru = []; // 地面的路接在橋的中間：{ net, node, index }
  const joined = new Map(); // 引道穿過的匝道口（點）→ 接好了的路
  const headOf = new Map(); // 引道穿過的匝道口（點）→ 是哪一座橋的橋頭
  const free = []; // 橋的盡頭沒有地面的路（隧道口、斷頭）：高度可以配合另一頭
  for (const net of Object.values(nets)) {
    // 兩座橋中間很短的平地先連起來
    const open = [];
    const heads = new Set(); // 橋頭
    for (const [key, arms] of net.arms) {
      const node = net.nodeAt.get(key);
      const ga = net.gArms.get(key) ?? 0;
      const fork = arms > 1 && ga === 1 && forkHead(net, key, node);
      if (fork) stats.forks++;
      if (arms === 1 || fork) {
        heads.add(key);
        stats.ends++;
        foot[node] = 1;
        if (ga === 1) open.push([key, node]);
        else if (ga === 0 && !net.paths.has(key)) free.push(node);
        else {
          const s = through.has(key) ? segs.find((q) => q.a === node || q.b === node) : null;
          const from = s ? (s.a === node ? s.b : s.a) : -1;
          const next = s ? beyond(net, key, { k: s.k }, true, [X[from] * 10, Z[from] * 10, X[node] * 10, Z[node] * 10]) : null;
          if (next === null) {
            fixed[node] = 1; // 路口（引道不能延長過去）
            if (net.kind === 'road') chains.push({ key, node, stop: 'junction', total: 0 });
          } else {
            open.push([key, node, next]);
            thru.push({ net, key, node, main: false });
            joined.set(node, new Set([next]));
            headOf.set(node, key);
            stats.passed++;
          }
        }
      } else if (ga >= 2 && net.rank.get(key) >= 6 && net.gRank.get(key) <= 1) {
        stats.under++; // 大路的高架，底下只有便道穿過去（圖上畫成接在一起）：高架不用降到地面
      } else if (net.rank.get(key) < 9 && (ga >= 2 || (ga === 1 && flatHead(net, key)))) {
        fixed[node] = 1; // 橋和橋中間的平面路口
        foot[node] = 1;
        stats.flat++;
      } else if (ga >= 1) thru.push({ net, key, node, main: net.rank.get(key) >= 9 });
    }
    const crossed = new Map(); // 引道穿過的匝道口 → 點
    /** 引道穿過的匝道口：匝道從這裡接上來，跟著變成坡道 */
    const passBy = (key, passed, list, last) => {
      for (const q of passed) {
        const at = list.find((o) => o.index === q.part.index)?.nodes[q.k];
        if (at === undefined || at === last) continue;
        thru.push({ net, key: q.key, node: at, main: false });
        crossed.set(q.key, at);
        joined.set(at, new Set(list.map((o) => o.index)));
        headOf.set(at, key);
        stats.passed++;
      }
    };
    for (const [key, node, next] of open) {
      const index = next ?? net.gEnds.get(key)?.[0];
      if (index === undefined || net.ground[index].whole) continue;
      const g = net.ground[index];
      const main = net.kind === 'road' && isMain(g.k) && net.rank.get(key) >= 7;
      const limit = net.kind === 'rail' ? GAP.rail : main ? GAP.main : GAP.road;
      const w = walk(net, key, index, limit);
      if (w.stop !== 'bridge' || w.total > limit || w.key === key) continue;
      const other = net.nodeAt.get(w.key);
      if (!heads.has(w.key) && !(main && !g.k.endsWith('_link'))) continue; // 另一頭接在橋的中間：當作匝道
      const lift = Math.min(target[node], target[other]);
      const { list } = lay(net, node, w.parts, w.total, { lift, layer: 1, ramp: false, end: other });
      allUsed(net, w.parts);
      passBy(key, w.passed, list, other);
      joined.get(node)?.add(w.parts[0].index);
      joined.get(other)?.add(w.parts[w.parts.length - 1].index);
      jobs.push({ net, list, whole: true });
      foot[node] = 0;
      foot[other] = 0;
      stats.gaps++;
    }
    // 要穿過匝道口的先走，接到那個匝道口的引道才知道要接到哪裡
    for (const [key, node, next] of open.sort((a, b) => through.has(b[0]) - through.has(a[0]))) {
      if (!foot[node]) continue; // 剛剛連起來了
      const index = next ?? net.gEnds.get(key)?.[0];
      const w = index === undefined ? null : walk(net, key, index, REACH[net.kind]);
      // 另一頭也是橋：一人一半
      const limit = !w ? 0 : Math.min(REACH[net.kind], w.stop === 'bridge' ? w.total * 0.48 : w.total);
      if (net.kind === 'road') chains.push({ key, node, stop: w?.stop ?? 'none', total: w?.total ?? 0 });
      if (limit < 4) {
        fixed[node] = 1;
        continue;
      }
      const end = (w.stop === 'junction' && limit === w.total && crossed.get(w.key)) || null;
      const { list, last } = lay(net, node, w.parts, limit, { lift: 0, layer: 0, ramp: true, end });
      passBy(key, w.passed, list, last);
      if (last !== end) fixed[last] = 1;
      else joined.get(end).add(list[list.length - 1].index);
      jobs.push({ net, list });
      stats.chains++;
    }
  }

  const N = X.length;
  const plain = adj.map((a) => a.length); // 真的接在一起的鄰居（後面的是綁在一起的）
  /** 從 from 往 next 那一邊一直走最直的，最多 limit 公尺 */
  const follow = (from, next, limit) => {
    const list = [from, next];
    let a = from;
    let b = next;
    let s = Math.hypot(X[b] - X[a], Z[b] - Z[a]);
    while (s < limit) {
      const dx = X[b] - X[a];
      const dz = Z[b] - Z[a];
      const d = Math.hypot(dx, dz) || 1;
      let best = -1;
      let straight = 0.5;
      for (let q = 0; q < plain[b]; q += 3) {
        const c = adj[b][q];
        if (c === a) continue;
        const ex = X[c] - X[b];
        const ez = Z[c] - Z[b];
        const cos = (dx * ex + dz * ez) / (d * (Math.hypot(ex, ez) || 1));
        if (cos > straight) {
          straight = cos;
          best = c;
        }
      }
      if (best < 0) break;
      s += Math.hypot(X[best] - X[b], Z[best] - Z[b]);
      list.push(best);
      a = b;
      b = best;
    }
    return list;
  };
  /** 折線（點的編號）上離 (x, z) 最近的地方：{ d, a, b, t } */
  const nearestOn = (list, x, z) => {
    const hit = { d: Infinity, a: 0, b: 0, t: 0 };
    for (let v = 1; v < list.length; v++) {
      const a = list[v - 1];
      const b = list[v];
      const dx = X[b] - X[a];
      const dz = Z[b] - Z[a];
      const t = Math.min(1, Math.max(0, ((x - X[a]) * dx + (z - Z[a]) * dz) / (dx * dx + dz * dz || 1)));
      const d = Math.hypot(x - X[a] - dx * t, z - Z[a] - dz * t);
      if (d < hit.d) Object.assign(hit, { d, a, b, t });
    }
    return hit;
  };
  // 4) 從地面的路分出去的匝道：路面還疊在地面的路上的一段留在地面
  const beside = new Set();
  {
    const net = nets.road;
    const ends = new Map(); // 位置 → 點
    for (let k = 0; k < N; k++) if (fixed[k]) ends.set(keyOf(Math.round(X[k] * 10), Math.round(Z[k] * 10)), k);
    const arms = new Map();
    for (const g of net.ground) {
      if (g.k === 'track' || g.k === 'pedestrian') continue;
      for (let v = 0; v < g.src.length; v += 2) {
        const k = ends.get(keyOf(g.src[v], g.src[v + 1]));
        if (k === undefined || !adj[k].length) continue;
        if (!arms.has(k)) arms.set(k, []);
        const list = arms.get(k);
        // 地面的路從這一點往兩邊的折線（公尺）
        for (const step of [2, -2]) {
          const line = [g.src[v] / 10, g.src[v + 1] / 10];
          let s = 0;
          for (let u = v + step; u >= 0 && u < g.src.length && s < 120; u += step) {
            const x = g.src[u] / 10;
            const z = g.src[u + 1] / 10;
            s += Math.hypot(x - line[line.length - 2], z - line[line.length - 1]);
            line.push(x, z);
          }
          if (line.length > 2) list.push({ line, half: g.half, used: Boolean(g.whole || g.head || g.tail) });
        }
      }
    }
    const reach = (line, x, z) => {
      let best = Infinity;
      for (let v = 2; v < line.length; v += 2) {
        const dx = line[v] - line[v - 2];
        const dz = line[v + 1] - line[v - 1];
        const t = Math.min(1, Math.max(0, ((x - line[v - 2]) * dx + (z - line[v - 1]) * dz) / (dx * dx + dz * dz || 1)));
        best = Math.min(best, Math.hypot(x - line[v - 2] - dx * t, z - line[v - 1] - dz * t));
      }
      return best;
    };
    for (const [k, list] of arms) {
      for (let q = 0; q < adj[k].length; q += 3) {
        const nodes = follow(k, adj[k][q], 100);
        for (const { line, half: wide, used } of list) {
          if (used && reach(line, X[nodes[1]], Z[nodes[1]]) < 0.2) continue; // 引道自己佔用的那條路
          for (let v = 1; v < nodes.length; v++) {
            if (reach(line, X[nodes[v]], Z[nodes[v]]) > half[nodes[v]] + wide - 0.6) break;
            if (!fixed[nodes[v]]) stats.beside++, beside.add(nodes[v]);
            fixed[nodes[v]] = 1;
          }
        }
      }
    }
  }
  // 5) 匝道和主線併在一起的一段、並排的兩條高架：綁在一起（一樣高）
  let rungs = []; // 匝道的點、主線的兩個點、比例
  const reach = new Float64Array(N).fill(Infinity); // 從地面用 DESCENT 的坡度爬得到多高
  {
    const heap = new Heap();
    for (let k = 0; k < N; k++) if (fixed[k] || foot[k]) heap.push((reach[k] = 0), k);
    while (heap.size) {
      const k = heap.pop();
      const v = heap.value;
      if (v > reach[k]) continue;
      for (let q = 0; q < plain[k]; q += 3) {
        const nv = v + adj[k][q + 1] * DESCENT;
        if (nv < reach[adj[k][q]]) heap.push((reach[adj[k][q]] = nv), adj[k][q]);
      }
    }
  }
  /** 點 k 和線段 a–b 一樣高的話，兩邊都還降得到自己的地面 */
  const canTie = (k, a, b) => {
    const h = Math.min(reach[a], reach[b]);
    return reach[k] > Math.min(target[a], h) - 1 && h > Math.min(target[k], reach[k]) - 1;
  };
  for (let j = 0; j < N; j++) {
    const n = adj[j].length / 3;
    if (n < 3) continue;
    const arms = [];
    for (let q = 0; q < n; q++) arms.push(follow(j, adj[j][q * 3], MERGE));
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        let [main, side] = [arms[p], arms[q]];
        const cos = ((X[main[1]] - X[j]) * (X[side[1]] - X[j]) + (Z[main[1]] - Z[j]) * (Z[side[1]] - Z[j])) / (Math.hypot(X[main[1]] - X[j], Z[main[1]] - Z[j]) * Math.hypot(X[side[1]] - X[j], Z[side[1]] - Z[j]) || 1);
        if (cos < 0.5) continue;
        if (half[side[1]] > half[main[1]]) [main, side] = [side, main];
        for (let v = 1; v < side.length; v++) {
          const k = side[v];
          const hit = nearestOn(main, X[k], Z[k]);
          if (hit.d > half[k] + Math.min(half[main[1]], Math.max(half[hit.a], half[hit.b])) - OVERLAP * 0.5) break;
          if (k === hit.a || k === hit.b || !canTie(k, hit.a, hit.b)) break;
          rungs.push([k, hit.a, hit.b, hit.t]);
        }
      }
    }
  }
  // 並排的（不一定接在一起）：同一層、方向一樣、疊在一起超過 OVERLAP
  const layerOf = new Int8Array(N).fill(-9);
  const isRail = new Uint8Array(N);
  const oneWay = new Uint8Array(N).fill(1); // 單行道上的點（adj 的第一個鄰居是前一點、第二個是下一點）
  for (const q of segs) {
    if (!q.o) oneWay[q.a] = oneWay[q.b] = 0;
    layerOf[q.a] = Math.max(layerOf[q.a], q.layer);
    layerOf[q.b] = Math.max(layerOf[q.b], q.layer);
    if (q.k.startsWith('rail:')) isRail[q.a] = isRail[q.b] = 1;
  }
  const C = 30;
  const near2 = (list, pad) => {
    const grid = new Map();
    for (const q of list) {
      for (let i = Math.floor((Math.min(X[q.a], X[q.b]) - pad) / C); i <= Math.floor((Math.max(X[q.a], X[q.b]) + pad) / C); i++) {
        for (let j = Math.floor((Math.min(Z[q.a], Z[q.b]) - pad) / C); j <= Math.floor((Math.max(Z[q.a], Z[q.b]) + pad) / C); j++) {
          const key = i * 1000000 + j;
          if (grid.has(key)) grid.get(key).push(q);
          else grid.set(key, [q]);
        }
      }
    }
    return (x, z) => grid.get(Math.floor(x / C) * 1000000 + Math.floor(z / C)) ?? [];
  };
  /** 點 k 旁邊方向差不多的橋面：[線段, 比例, 離多遠, 疊到多少, 在左邊（1）還是右邊（-1）, 是不是對向的單行道] */
  const besides = (k, lookup) => {
    const n0 = adj[k][0];
    const n1 = plain[k] > 3 ? adj[k][3] : k;
    let tx = X[n1] - X[n0];
    let tz = Z[n1] - Z[n0];
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const out = [];
    for (const q of lookup(X[k], Z[k])) {
      if (q.a === k || q.b === k) continue;
      const dx = X[q.b] - X[q.a];
      const dz = Z[q.b] - Z[q.a];
      const ll = dx * dx + dz * dz;
      if (ll < 0.1 || Math.abs(dx * tx + dz * tz) < 0.94 * Math.sqrt(ll)) continue;
      const t = ((X[k] - X[q.a]) * dx + (Z[k] - Z[q.a]) * dz) / ll;
      if (t < -0.02 || t > 1.02) continue;
      const px = X[k] - X[q.a] - dx * t;
      const pz = Z[k] - Z[q.a] - dz * t;
      const d = Math.hypot(px, pz);
      const over = half[k] + Math.min(half[q.a], half[q.b]) - d;
      if (over > -APART) out.push([q, Math.min(1, Math.max(0, t)), d, over, px * -tz + pz * tx > 0 ? 1 : -1, q.o && oneWay[k] === 1 && dx * tx + dz * tz < 0]);
    }
    return out;
  };
  {
    const lookup = near2(segs.filter((q) => !q.k.startsWith('rail:')), 14);
    const tiedTo = new Set(rungs.map(([k]) => k));
    for (let k = 0; k < N; k++) {
      if (!plain[k] || isRail[k] || tiedTo.has(k)) continue;
      let best = null;
      for (const [q, t, d, over, , facing] of besides(k, lookup)) {
        const wide = Math.min(half[q.a], half[q.b]);
        if (over < (facing ? -APART : OVERLAP) || q.layer !== layerOf[k] || wide < half[k] || (wide === half[k] && Math.min(q.a, q.b) > k)) continue;
        if (!canTie(k, q.a, q.b) || (best && best[3] <= d)) continue;
        best = [q.a, q.b, t, d];
      }
      if (!best) continue;
      rungs.push([k, best[0], best[1], best[2]]);
      stats.twins++;
    }
  }
  stats.rungs = rungs.length;
  const wish = target.slice();
  const tie = () => {
    for (let k = 0; k < N; k++) {
      adj[k].length = plain[k];
      target[k] = wish[k];
    }
    for (const [k, a, b, t] of rungs) {
      const d = Math.hypot(X[a] - X[b], Z[a] - Z[b]);
      const slope = adj[k][2];
      target[k] = Math.max(target[k], Math.min(target[a], target[b]));
      for (const [n, along] of [[a, t * d], [b, (1 - t) * d]]) {
        adj[k].push(n, along + 0.1, slope);
        adj[n].push(k, along + 0.1, slope);
      }
    }
  };

  // 6) 跨過什麼：地面的路、鐵路（need：至少多高），別的橋（pairs：上面、下面）
  const needed = new Float64Array(N).fill(-Infinity);
  let pairs = [];
  const overs = []; // 跨過的地面的路：[橋的兩點, 比例, x, z, 橋的種類, 下面的種類]（最後檢查夠不夠高）
  const hold = new Set(); // 平交道：引道不能抬高
  {
    const C = 40;
    const grid = new Map();
    const put = (i, ax, az, bx, bz) => {
      for (let gx = Math.floor(Math.min(ax, bx) / C); gx <= Math.floor(Math.max(ax, bx) / C); gx++) {
        for (let gz = Math.floor(Math.min(az, bz) / C); gz <= Math.floor(Math.max(az, bz) / C); gz++) {
          const key = gx * 1000000 + gz;
          const list = grid.get(key);
          if (list) list.push(i);
          else grid.set(key, [i]);
        }
      }
    };
    segs.forEach((s, i) => put(i, X[s.a], Z[s.a], X[s.b], Z[s.b]));
    const cross = (ax, az, bx, bz, cx, cz, dx, dz) => {
      const det = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
      if (Math.abs(det) < 1e-9) return null;
      const u = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / det;
      const v = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / det;
      return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? [u, v] : null;
    };
    const visit = (ax, az, bx, bz, fn) => {
      const seen = new Set();
      for (let gx = Math.floor(Math.min(ax, bx) / C); gx <= Math.floor(Math.max(ax, bx) / C); gx++) {
        for (let gz = Math.floor(Math.min(az, bz) / C); gz <= Math.floor(Math.max(az, bz) / C); gz++) {
          for (const i of grid.get(gx * 1000000 + gz) ?? []) {
            if (seen.has(i)) continue;
            seen.add(i);
            fn(i);
          }
        }
      }
    };
    for (const net of Object.values(nets)) {
      for (const g of net.ground) {
        if (g.k === 'track') continue;
        const p = g.src;
        for (let v = 2; v < p.length; v += 2) {
          const cx = p[v - 2] / 10;
          const cz = p[v - 1] / 10;
          const dx = p[v] / 10;
          const dz = p[v + 1] / 10;
          visit(cx, cz, dx, dz, (i) => {
            const s = segs[i];
            const hit = cross(X[s.a], Z[s.a], X[s.b], Z[s.b], cx, cz, dx, dz);
            if (!hit) return;
            const x = cx + (dx - cx) * hit[1];
            const z = cz + (dz - cz) * hit[1];
            // 接在一起的路（同一個點）：不是跨過去
            if (s.k.startsWith('rail:') === g.k.startsWith('rail:') && (Math.hypot(X[s.a] - x, Z[s.a] - z) < 0.6 || Math.hypot(X[s.b] - x, Z[s.b] - z) < 0.6) && (Math.hypot(cx - x, cz - z) < 0.6 || Math.hypot(dx - x, dz - z) < 0.6)) return;
            if (s.ramp) {
              if (s.k.startsWith('rail:') !== g.k.startsWith('rail:')) hold.add(s.a).add(s.b); // 平交道
              return;
            }
            if (s.layer < 0 || g.y > Math.max(s.layer, 0)) return;
            const h = heightAt(x, z) + clearOver(g.k);
            needed[s.a] = Math.max(needed[s.a], h);
            needed[s.b] = Math.max(needed[s.b], h);
            overs.push([s.a, s.b, hit[0], x, z, s.k, g.k]);
            stats.crossings++;
          });
        }
      }
    }
    const order = (s) => (s.ramp ? -0.5 : s.layer + (s.k.startsWith('rail:') ? 0.5 : 0) - (s.low ? 0.6 : 0)); // low：地下道改成地面的路才架起來的，比真的橋低
    segs.forEach((s, i) => {
      visit(X[s.a], Z[s.a], X[s.b], Z[s.b], (j) => {
        if (j <= i) return;
        const t = segs[j];
        if (s.a === t.a || s.a === t.b || s.b === t.a || s.b === t.b) return;
        const hit = cross(X[s.a], Z[s.a], X[s.b], Z[s.b], X[t.a], Z[t.a], X[t.b], Z[t.b]);
        if (!hit) return;
        const o = order(s) - order(t);
        if (!o) return;
        if (o > 0) pairs.push([s.a, s.b, t.a, t.b, hit[1], clearOver(t.k), hit[0]]);
        else pairs.push([t.a, t.b, s.a, s.b, hit[0], clearOver(s.k), hit[1]]);
      });
    });
  }
  for (const k of hold) fixed[k] = 1;

  // 7) 基準高度：橋的端點、引道是地面，中間用鄰居的平均（跨山谷、河道時兩岸直線連過去）
  const base = new Float64Array(N);
  const level = new Uint8Array(N); // 基準高度固定在地面
  const settleBase = () => {
    for (let k = 0; k < N; k++) {
      base[k] = Math.max(ground[k], 0);
      level[k] = fixed[k] || foot[k] ? 1 : 0;
    }
    for (const s of segs) if (s.ramp) level[s.a] = level[s.b] = 1;
    for (let k = 0; k < N; k++) if (level[k]) base[k] = ground[k];
    // 隧道口：衛星的地形在峭壁上差很多，坡度太陡時改成配合另一頭的高度（地形之後會挖開）
    stats.free = 0;
    if (free.length) {
      const isFree = new Uint8Array(N);
      for (const k of free) isFree[k] = 1;
      /** 從 from 的點出發，依坡度上限傳出去：sign 1 → 最高可以多高、-1 → 最低要多低 */
      const bound = (from, value, sign) => {
        const v = new Float64Array(N).fill(Infinity);
        const heap = new Heap();
        for (const k of from) heap.push((v[k] = value[k] * sign), k);
        while (heap.size) {
          const k = heap.pop();
          if (heap.value > v[k]) continue;
          const a = adj[k];
          for (let q = 0; q < a.length; q += 3) {
            const n = v[k] + a[q + 1] * a[q + 2];
            if (n < v[a[q]]) heap.push((v[a[q]] = n), a[q]);
          }
        }
        return v;
      };
      const lo = bound(free, ground, 1);
      const hi = bound(free, ground, -1);
      const pinned = [];
      for (let k = 0; k < N; k++) if (level[k] && !isFree[k]) pinned.push(k);
      const top = bound(pinned, ground, 1);
      const bottom = bound(pinned, ground, -1);
      for (const k of free) {
        const h = Math.max(-bottom[k], Math.min(top[k], (lo[k] - hi[k]) / 2));
        if (Math.abs(h - ground[k]) > 0.5) stats.free++;
        base[k] = h;
      }
    }
    for (let iter = 0; iter < 300; iter++) {
      for (let k = 0; k < N; k++) {
        if (level[k]) continue;
        const a = adj[k];
        if (!a.length) continue;
        let sum = 0;
        for (let q = 0; q < a.length; q += 3) sum += base[a[q]];
        base[k] = sum / (a.length / 3);
      }
    }

    for (const k of free) level[k] = 0; // 可以抬高、地形可以挖
  };
  // 8) 想要的高度：依 layer，從兩頭慢慢爬上去
  const dist = new Float64Array(N); // 離橋的端點多遠
  const trunk = new Uint8Array(N); // 主線上的點（不是匝道）
  for (const s of segs) if (!s.k.endsWith('_link')) trunk[s.a] = trunk[s.b] = 1;
  const want = new Float64Array(N); // 坡度不超過上限、又不超過想要的高度
  const heap = new Heap();
  const setWant = () => {
    dist.fill(Infinity);
    // 主線只看主線自己的端點：旁邊有匝道降到地面，主線不用跟著往下凹
    for (let k = 0; k < N; k++) if (foot[k] || fixed[k]) (dist[k] = 0), heap.push(0, k);
    while (heap.size) {
      const k = heap.pop();
      const d = heap.value;
      if (d > dist[k]) continue;
      const a = adj[k];
      for (let q = 0; q < a.length; q += 3) {
        if (trunk[a[q]] && !trunk[k]) continue;
        const nd = d + a[q + 1];
        if (nd < dist[a[q]]) heap.push((dist[a[q]] = nd), a[q]);
      }
    }
    for (let k = 0; k < N; k++) heap.push((want[k] = level[k] ? 0 : target[k]), k);
    while (heap.size) {
      const k = heap.pop();
      const v = heap.value;
      if (v > want[k]) continue;
      const a = adj[k];
      for (let q = 0; q < a.length; q += 3) {
        const nv = v + a[q + 1] * a[q + 2];
        if (nv < want[a[q]]) heap.push((want[a[q]] = nv), a[q]);
      }
    }
    for (let k = 0; k < N; k++) if (target[k] > 0 && dist[k] < Infinity) want[k] = Math.min(want[k], target[k] * smooth(dist[k] / (target[k] * RISE)));
    // 匝道：從主線的高度慢慢降下來
    for (let k = 0; k < N; k++) if (trunk[k]) heap.push(-want[k], k);
    while (heap.size) {
      const k = heap.pop();
      const v = -heap.value;
      if (v < want[k]) continue;
      const a = adj[k];
      for (let q = 0; q < a.length; q += 3) {
        const nv = v - a[q + 1] * a[q + 2];
        if (!trunk[a[q]] && !level[a[q]] && nv > want[a[q]] + 1e-6) heap.push(-(want[a[q]] = nv), a[q]);
      }
    }
  };

  // 9) 解高度：想要的高度、跨過東西需要的高度（往兩邊依坡度降下來）取高的；不能超過從地面爬得上來的高度
  const cap = new Float64Array(N);
  const steep = (k) => (slopeOf(k) < 0.05 ? STEEP.rail : STEEP.road);
  const steepAt = new Float64Array(N).fill(STEEP.road);
  for (const s of segs) if (s.k.startsWith('rail:')) steepAt[s.a] = steepAt[s.b] = steep(s.k);
  const setCap = () => {
    cap.fill(Infinity);
    for (let k = 0; k < N; k++) if (fixed[k]) heap.push((cap[k] = 0), k);
    while (heap.size) {
      const k = heap.pop();
      const v = heap.value;
      if (v > cap[k]) continue;
      const a = adj[k];
      for (let q = 0; q < a.length; q += 3) {
        const nv = v + a[q + 1] * steepAt[k];
        if (nv < cap[a[q]]) heap.push((cap[a[q]] = nv), a[q]);
      }
    }
  };
  const need = new Float64Array(N);
  const lift = new Float64Array(N);
  const must = new Float64Array(N);
  const solve = () => {
    // 需要的高度往兩邊降（最高的先算）
    for (let k = 0; k < N; k++) {
      must[k] = Math.min(MAX_LIFT, cap[k], need[k] - base[k]);
      if (must[k] > 0) heap.push(-must[k], k);
      else must[k] = 0;
    }
    while (heap.size) {
      const k = heap.pop();
      const v = -heap.value;
      if (v < must[k]) continue;
      const a = adj[k];
      for (let q = 0; q < a.length; q += 3) {
        const nv = v - a[q + 1] * a[q + 2];
        if (!fixed[a[q]] && nv > must[a[q]] + 1e-6) heap.push(-(must[a[q]] = nv), a[q]);
      }
    }
    for (let k = 0; k < N; k++) lift[k] = Math.min(cap[k], Math.max(want[k], must[k]));
  };
  let rounds = 0;
  const deck = new Float64Array(N);
  /** 回傳一直解不出來的交叉（互相要求比對方高） */
  const settle = () => {
    let stuck = [];
    for (let turn = 0; turn < 12; turn++) {
      solve();
      rounds++;
      stuck = [];
      for (const pair of pairs) {
        const [ua, ub, la, lb, v, clear] = pair;
        const h = (base[la] + lift[la]) * (1 - v) + (base[lb] + lift[lb]) * v + clear;
        if (h > Math.min(need[ua], need[ub]) + 0.05 || h - Math.min(base[ua], base[ub]) > MAX_LIFT) stuck.push(pair);
        need[ua] = Math.max(need[ua], h);
        need[ub] = Math.max(need[ub], h);
      }
      if (!stuck.length) break;
      if (turn === 11 || stuck.some(([ua, ub]) => need[ua] < base[ua] + MAX_LIFT || need[ub] < base[ub] + MAX_LIFT)) continue;
      break;
    }
    // 坡道的頭尾修圓（跨過東西的地方不能變低）
    for (let iter = 0; iter < 4; iter++) {
      const next = Float64Array.from(lift);
      for (let k = 0; k < N; k++) {
        const a = adj[k];
        if (fixed[k] || a.length < 6) continue;
        let sum = 0;
        for (let q = 0; q < a.length; q += 3) sum += lift[a[q]];
        const mean = (lift[k] * 2 + (sum / (a.length / 3)) * 2) / 4;
        next[k] = Math.max(mean, Math.min(cap[k], need[k] - base[k]));
      }
      lift.set(next);
    }
    for (let k = 0; k < N; k++) deck[k] = level[k] ? Math.max(ground[k] + 0.15, base[k] + lift[k]) : base[k] + lift[k];
    return stuck;
  };
  /** 從 from 的點沿著路走 limit 公尺以內的點 */
  const around = (from, limit) => {
    const far = new Map();
    for (const k of from) far.set(k, 0), heap.push(0, k);
    while (heap.size) {
      const k = heap.pop();
      const d = heap.value;
      if (d > far.get(k)) continue;
      for (let q = 0; q < plain[k]; q += 3) {
        const nd = d + adj[k][q + 1];
        if (nd <= limit && nd < (far.get(adj[k][q]) ?? Infinity)) far.set(adj[k][q], nd), heap.push(nd, adj[k][q]);
      }
    }
    return far;
  };
  const run = () => {
    tie();
    settleBase();
    setWant();
    setCap();
    need.set(needed);
    return settle();
  };
  /** 每一點離需要的高度還差多少 */
  const shortage = () => Float64Array.from(need, (v, k) => Math.max(0, v - base[k] - lift[k]));
  // 先算一次沒有綁在一起、也沒有留在地面的：橋下淨高最好能到多少。
  // 綁在一起以後變差的地方（匝道才分出去，馬上又從主線底下穿過去…），那附近的拆開重算；
  // 還是互相要求比對方高的，不管那個交叉
  {
    const all = rungs;
    rungs = [];
    for (const k of beside) fixed[k] = 0;
    run();
    const best = shortage();
    rungs = all;
    for (const k of beside) fixed[k] = 1;
    for (let trial = 0; trial < 10; trial++) {
      const stuck = run();
      const short = shortage();
      const poor = [];
      for (let k = 0; k < N; k++) if (short[k] > best[k] + 0.6) poor.push(k);
      if (!stuck.length && !poor.length) break;
      const low = new Set(poor);
      const from = pairs.filter((p) => low.has(p[0]) || low.has(p[1])).concat(stuck).flatMap(([a, b, c, d]) => [a, b, c, d]);
      const zone = around([...from, ...poor], 60 + trial * 20);
      const keep = rungs.filter(([k, a, b]) => !zone.has(k) && !zone.has(a) && !zone.has(b));
      const back = [...beside].filter((k) => zone.has(k));
      for (const k of back) {
        fixed[k] = 0;
        beside.delete(k);
      }
      if (keep.length < rungs.length || back.length) {
        stats.untied += rungs.length - keep.length + back.length;
        rungs = keep;
      } else if (stuck.length) {
        const drop = new Set(stuck);
        pairs = pairs.filter((p) => !drop.has(p));
        stats.dropped += drop.size;
      }
    }
  }
  /** 橋面離下面的路不到 LOW：[橋的兩點, 差多少, x, z, 上面的種類, 下面的種類] */
  const tooLow = () => {
    const list = [];
    const at = (a, b, t) => deck[a] + (deck[b] - deck[a]) * t;
    for (const [a, b, t, x, z, over, below] of overs) {
      const gap = at(a, b, t) - heightAt(x, z);
      if (gap < LOW && !below.startsWith('rail:')) list.push([a, b, gap, x, z, over, below]);
    }
    for (const [ua, ub, la, lb, v, , u] of pairs) {
      if (isRail[la]) continue;
      const gap = at(ua, ub, u) - at(la, lb, v);
      if (gap < LOW) list.push([ua, ub, gap, X[la] + (X[lb] - X[la]) * v, Z[la] + (Z[lb] - Z[la]) * v, '橋', '橋']);
    }
    return list;
  };
  const lowHeads = new Set();
  if (probe) {
    const heads = new Map(chains.filter((c) => c.stop === 'junction').map((c) => [c.node, c]));
    for (const [a, b] of tooLow()) for (const k of around([a, b], 220).keys()) if (heads.has(k)) lowHeads.add(heads.get(k).key);
    if (!through.size) return { through: lowHeads, bad: new Set() };
  }
  // 橋面比地面低的地方：先把地形挖低；挖不掉的（旁邊有地面的路）橋面提早慢慢爬上去
  const under = [];
  for (const net of Object.values(nets)) {
    for (const w of net.ways) {
      w.nodes.forEach((k) => {
        if (!level[k] && ground[k] > deck[k] - 1.6 && ground[k] > 1) under.push(X[k], Z[k], deck[k], w.half);
      });
    }
  }
  const carved = under.length && !probe ? carve(under) : 0;
  for (let k = 0; k < N; k++) {
    ground[k] = heightAt(X[k], Z[k]);
    if (level[k] || ground[k] + 0.3 < deck[k]) continue;
    need[k] = Math.max(need[k], ground[k] + 0.6);
    stats.blocked++;
  }
  if (stats.blocked) settle();
  // 併在一起的一段：匝道的高度對準主線（靠近自己的橋頭：慢慢回到自己那邊的地面）
  for (const [k, a, b, t] of rungs) {
    if (fixed[k]) continue;
    const w = smooth((Math.min(reach[k], reach[a], reach[b]) / DESCENT - 8) / 60);
    deck[k] += (deck[a] + (deck[b] - deck[a]) * t - deck[k]) * w;
  }
  for (let k = 0; k < N; k++) deck[k] = Math.max(deck[k], ground[k] + 0.15);

  // 疊到一點點、高度又不一樣的（一條的護欄會擋在另一條的車道上）：匝道往旁邊挪開；一樣大的兩條各讓一半
  {
    const still = new Uint8Array(N); // 不能動的點：接在地面的路上、引道、路口
    for (const q of segs) if (q.ramp) still[q.a] = still[q.b] = 1;
    for (const { list } of jobs) for (const { nodes } of list) for (const k of nodes) still[k] = 1;
    for (const { node } of thru) still[node] = 1;
    for (let k = 0; k < N; k++) if (fixed[k] || foot[k] || isRail[k] || plain[k] !== 6) still[k] = 1;
    const link = new Uint8Array(N);
    for (const q of segs) if (q.k.endsWith('_link')) link[q.a] = link[q.b] = 1;
    const roadSegs = segs.filter((q) => !q.k.startsWith('rail:'));
    const x0 = X.slice();
    const z0 = Z.slice();
    const shift = new Float64Array(N);
    for (let round = 0; round < 4; round++) {
      const lookup = near2(roadSegs, 14);
      const push = new Float64Array(N);
      for (let k = 0; k < N; k++) {
        if (still[k]) continue;
        let left = 0;
        let right = 0;
        for (const [q, t, , over, side, facing] of besides(k, lookup)) {
          const dh = Math.abs(deck[q.a] + (deck[q.b] - deck[q.a]) * t - deck[k]);
          if (dh > 3 || (dh < 0.35 && !facing)) continue; // 同方向、一樣高：匝道併進來的地方，本來就疊在一起
          const other = link[q.a] && link[q.b];
          const mine = link[k];
          const share = still[q.a] && still[q.b] ? 1 : mine === other ? 0.5 : mine ? 1 : 0;
          const move = (over + 0.35) * share;
          if (move <= 0) continue;
          if (side > 0) left = Math.max(left, move);
          else right = Math.max(right, move);
        }
        push[k] = left && right ? (left - right) / 2 : left - right;
      }
      // 旁邊的點跟著挪一點，才不會折一下
      for (let iter = 0; iter < 3; iter++) {
        const next = push.slice();
        for (let k = 0; k < N; k++) {
          if (still[k]) continue;
          const a = adj[k][0];
          const b = adj[k][3];
          // 旁邊那一點的左邊是不是我的左邊：看兩點的走向（adj 的順序不一定一樣）
          const mean = (signed(push, a, k) + signed(push, b, k)) / 2;
          if (Math.abs(mean) > Math.abs(next[k])) next[k] = mean;
        }
        push.set(next);
      }
      for (let k = 0; k < N; k++) {
        if (!push[k]) continue;
        const room = Math.max(-3 - shift[k], Math.min(3 - shift[k], push[k]));
        const tx = X[adj[k][3]] - X[adj[k][0]];
        const tz = Z[adj[k][3]] - Z[adj[k][0]];
        const len = Math.hypot(tx, tz) || 1;
        shift[k] += room;
        x0[k] += (-tz / len) * room;
        z0[k] += (tx / len) * room;
      }
      for (let k = 0; k < N; k++) {
        X[k] = x0[k];
        Z[k] = z0[k];
      }
    }
    for (let k = 0; k < N; k++) if (Math.abs(shift[k]) > 0.05) stats.moved++;
    /** 旁邊那一點 n 要挪的量，換成 k 的左右 */
    function signed(push, n, k) {
      if (!push[n] || still[n]) return 0;
      const ax = X[adj[n][3]] - X[adj[n][0]];
      const az = Z[adj[n][3]] - Z[adj[n][0]];
      const bx = X[adj[k][3]] - X[adj[k][0]];
      const bz = Z[adj[k][3]] - Z[adj[k][0]];
      return ax * bx + az * bz < 0 ? -push[n] : push[n];
    }
  }

  // 10) 地面的匝道接到橋的中間：從橋的高度慢慢降到地面
  out.steps = []; // 穿過的匝道口，接上來的匝道變不成坡道：會有一個高低差
  out.short = []; // 接到橋中間的地面的路，太短了做不成坡道：會有一個高低差（檢查用）
  const bad = new Set();
  const debug = process.env.NORTH_DEBUG && !probe ? process.env.NORTH_DEBUG.split(';').map((v) => v.split(',').map(Number)) : [];
  /** 從點 node 往外的路（points：[{ x, z, s 離 node 多遠, half }]）和橋面疊在一起到第幾公尺；at(x, z)：最近的橋面 */
  const overlapOf = (node, points, spare = 0.8) => {
    const mains = [];
    for (let q = 0; q < plain[node]; q += 3) mains.push(follow(node, adj[node][q], 160));
    const at = (x, z) => {
      let best = null;
      for (const list of mains) {
        const hit = nearestOn(list, x, z);
        if (!best || hit.d < best.d) best = hit;
      }
      return best;
    };
    let hold = 0;
    for (const p of points) {
      const hit = at(p.x, p.z);
      if (hit.d > p.half + Math.max(half[hit.a], half[hit.b]) + spare) break;
      hold = p.s;
    }
    return { hold, at };
  };
  const heightOn = (hit) => deck[hit.a] + (deck[hit.b] - deck[hit.a]) * hit.t;
  /** 一段一段的地面道路 → 點：[{ x, z, s, half }]（不含起點） */
  const pointsOf = (net, parts) => {
    const list = [];
    for (const part of parts) {
      for (let k = 1; k < part.at.length && part.at[k] <= part.upTo + 1e-6; k++) list.push({ x: part.p[k * 2], z: part.p[k * 2 + 1], s: part.base + part.at[k], half: net.ground[part.index].half });
    }
    return list;
  };
  /** 折線 points（有高度 h）抬高以後，會不會和別的橋、底下的路太近 */
  const clashes = (points) => {
    let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const p of points) {
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      z0 = Math.min(z0, p.z);
      z1 = Math.max(z1, p.z);
    }
    const outside = (ax, az, bx, bz) => Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1 || Math.max(az, bz) < z0 || Math.min(az, bz) > z1;
    const meet = (ax, az, bx, bz, test) => {
      for (let v = 1; v < points.length; v++) {
        const [p, q] = [points[v - 1], points[v]];
        const det = (q.x - p.x) * (bz - az) - (q.z - p.z) * (bx - ax);
        if (Math.abs(det) < 1e-9) continue;
        const u = ((ax - p.x) * (bz - az) - (az - p.z) * (bx - ax)) / det;
        const t = ((ax - p.x) * (q.z - p.z) - (az - p.z) * (q.x - p.x)) / det;
        if (u < 0.001 || u > 0.999 || t < 0.001 || t > 0.999) continue;
        if (test(p.h + (q.h - p.h) * u, t, p.x + (q.x - p.x) * u, p.z + (q.z - p.z) * u)) return true;
      }
      return false;
    };
    for (const s of segs) {
      if (s.a >= N || s.b >= N || outside(X[s.a], Z[s.a], X[s.b], Z[s.b])) continue;
      if (meet(X[s.a], Z[s.a], X[s.b], Z[s.b], (h, t) => Math.abs(h - deck[s.a] - (deck[s.b] - deck[s.a]) * t) < 5)) return true;
    }
    for (const net of Object.values(nets)) {
      for (const g of net.ground) {
        if (g.k === 'track' || g.k === 'pedestrian' || g.whole) continue;
        const p = g.src;
        for (let v = 2; v < p.length; v += 2) {
          if (outside(p[v - 2] / 10, p[v - 1] / 10, p[v] / 10, p[v + 1] / 10)) continue;
          if (meet(p[v - 2] / 10, p[v - 1] / 10, p[v] / 10, p[v + 1] / 10, (h, t, x, z) => h - heightAt(x, z) < clearOver(g.k) - 0.6)) return true;
        }
      }
    }
    return false;
  };
  /**
   * 兩頭都接在橋的中間、又太短的地面的路：不要降下去又爬上來，整條抬起來變成橋。
   * 和旁邊的橋疊在一起的部分和它一樣高，中間直直接過去。抬不起來回傳 false
   */
  const span = (net, w, node, far) => {
    const rise = Math.abs(deck[far] - deck[node]);
    if (w.passed.length || w.parts.some((q) => net.ground[q.index].whole || net.ground[q.index].head || net.ground[q.index].tail)) return false;
    const points = pointsOf(net, w.parts);
    const head = overlapOf(node, points);
    const back = points.slice(0, -1).reverse().map((p) => ({ ...p, s: w.total - p.s }));
    const tail = overlapOf(far, back);
    let from = Math.min(head.hold, w.total * 0.45);
    let to = Math.min(tail.hold, w.total * 0.45);
    if (rise / (w.total - from - to) > 0.12) from = to = 0;
    if (rise / w.total > 0.15) return false;
    const h0 = from ? heightOn(head.at(...pointAt(points, node, from))) : deck[node];
    const h1 = to ? heightOn(tail.at(...pointAt(points, node, w.total - to))) : deck[far];
    for (const p of points) {
      const h = p.s <= from ? heightOn(head.at(p.x, p.z)) : p.s >= w.total - to ? heightOn(tail.at(p.x, p.z)) : h0 + ((h1 - h0) * (p.s - from)) / (w.total - from - to);
      p.h = Math.max(h, heightAt(p.x, p.z) + 0.15);
    }
    points[points.length - 1].h = deck[far];
    if (clashes([{ x: X[node], z: Z[node], h: deck[node] }, ...points])) return false;
    const first = X.length;
    const start = newNode(X[node], Z[node], 0, 0);
    const { list } = lay(net, start, w.parts, w.total, { lift: 0, layer: 1, ramp: false, end: far });
    const h = [deck[node]];
    let v = 0;
    for (const { nodes } of list) for (let q = 1; q < nodes.length; q++, v++) if (nodes[q] >= first) h[nodes[q] - first] = points[v].h;
    allUsed(net, w.parts);
    joined.get(node)?.add(w.parts[0].index);
    joined.get(far)?.add(w.parts[w.parts.length - 1].index);
    jobs.push({ net, list, whole: true, heights: { first, h } });
    return true;
  };
  /** 折線上第 s 公尺的位置 */
  const pointAt = (points, node, s) => {
    let a = { x: X[node], z: Z[node], s: 0 };
    for (const b of points) {
      if (b.s >= s) {
        const f = (s - a.s) / (b.s - a.s || 1);
        return [a.x + (b.x - a.x) * f, a.z + (b.z - a.z) * f];
      }
      a = b;
    }
    return [a.x, a.z];
  };
  for (const { net, key, node, main } of thru) {
    for (const index of net.gEnds.get(key) ?? []) {
      const high = deck[node] - ground[node];
      if (debug.some(([x, z]) => Math.hypot(X[node] - x, Z[node] - z) < 4)) console.log('DEBUG 匝道口', Math.round(X[node]), Math.round(Z[node]), JSON.stringify({ id: net.ground[index].id, k: net.ground[index].k, high: +high.toFixed(1), length: Math.round(net.ground[index].length), head: Math.round(net.ground[index].head), tail: Math.round(net.ground[index].tail), whole: net.ground[index].whole, main }));
      const step = (why) => {
        if (!joined.has(node) || joined.get(node).has(index)) return;
        out.steps.push([Math.round(X[node]), Math.round(Z[node]), Math.round(high * 10) / 10, net.ground[index].k, why]);
        bad.add(headOf.get(node));
      };
      const free = roomOf(net.ground[index], revOf(net.ground[index], key)) >= 4;
      if (high >= 0.4 && !free) step(`用掉了 長${Math.round(net.ground[index].length)} 頭${Math.round(net.ground[index].head)} 尾${Math.round(net.ground[index].tail)} ${net.ground[index].whole}`);
      if (high < 0.4 || !free) continue;
      // 路面還疊在主線上的一段：和主線一樣高，離開以後才開始降
      const want = high * RISE * 1.3 + 90;
      const w = walk(net, key, index, want * 2);
      const slope = slopeOf(net.ground[index].k);
      const far = w.stop === 'bridge' && w.key !== key ? net.nodeAt.get(w.key) : undefined;
      const farHigh = far === undefined ? 0 : deck[far] - ground[far];
      const path = pointsOf(net, w.parts);
      let { hold, at: onMain } = overlapOf(node, path);
      if (farHigh >= 0.4 && ((high + farHigh) * 1.5) / slope + hold + 20 > w.total && span(net, w, node, far)) {
        stats.spans++;
        continue;
      }
      const room = Math.min(want, farHigh >= 0.4 ? w.total * 0.48 : w.total); // 另一頭也是橋：一人一半
      let length = Math.min(room - hold, (high * 1.5) / slope);
      let bend = 0.5; // 頭尾彎的部分（0.5 = 整條都是彎的）
      let fits = length >= 10 && (high * 1.5) / length <= 0.24;
      for (const spare of fits ? [] : [0.8, -0.4, -1.2]) {
        hold = Math.min(hold, overlapOf(node, path, spare).hold);
        length = room - hold;
        bend = 0.15;
        fits = length >= 10 && high / (1 - bend) / length <= 0.26;
        if (fits) break;
      }
      if (!fits) {
        stats.noRamp++;
        out.short.push([Math.round(X[node]), Math.round(Z[node]), Math.round(high * 10) / 10, net.ground[index].k, `走${Math.round(w.total)}m ${w.stop} 併在一起${Math.round(hold)}m`]);
        step(`太短 走${Math.round(w.total)}m ${w.stop} 併在一起${Math.round(hold)}m`);
        continue;
      }
      const first = X.length;
      const start = newNode(X[node], Z[node], 0, 0);
      const { list } = lay(net, start, w.parts, hold + length, { lift: 0, layer: 0, ramp: true });
      const h = [deck[node]];
      let s = 0;
      for (const { nodes } of list) {
        for (let q = 1; q < nodes.length; q++) {
          const k = nodes[q];
          s += Math.hypot(X[k] - X[nodes[q - 1]], Z[k] - Z[nodes[q - 1]]);
          const hit = s <= hold + 0.1 ? onMain(X[k], Z[k]) : null;
          h[k - first] = hit ? deck[hit.a] + (deck[hit.b] - deck[hit.a]) * hit.t : ground[k] + Math.max(0.15, high * (1 - ease((s - hold) / length, bend)));
        }
      }
      jobs.push({ net, list, heights: { first, h } });
      stats.ramps++;
      if (main) stats.mainRamps = (stats.mainRamps ?? 0) + 1;
    }
  }

  if (probe) return { through: lowHeads, bad };

  // 11) 輸出：橋一整條；延長的引道把地面的路切開
  for (const net of Object.values(nets)) {
    for (const w of net.ways) out[net.kind].set(w.id, [{ p: w.nodes.flatMap((k) => [X[k], Z[k]]), deck: w.nodes.map((k) => deck[k]) }]);
  }
  const cuts = { road: new Map(), rail: new Map() }; // 地面的路 id → [從頭切, 從尾切]
  let rampLength = 0;
  for (const { net, list, whole, heights } of jobs) {
    const at = (k) => (heights && k >= heights.first ? heights.h[k - heights.first] : deck[k]);
    for (const { index, rev, nodes } of list) {
      // 只留真的有抬高的部分（外面貼著地面的不用變成橋）
      let n = nodes.length;
      if (!whole) while (n > 1 && at(nodes[n - 1]) - ground[nodes[n - 1]] < 0.17 && at(nodes[n - 2]) - ground[nodes[n - 2]] < 0.17) n--;
      if (n < 2) continue;
      const p = [];
      const h = [];
      let s = 0;
      for (let q = 0; q < n; q++) {
        const k = nodes[q];
        if (q) s += Math.hypot(X[k] - p[p.length - 2], Z[k] - p[p.length - 1]);
        p.push(X[k], Z[k]);
        h.push(at(k));
      }
      rampLength += s;
      const g = net.ground[index];
      const map = cuts[net.kind];
      if (!map.has(g.id)) map.set(g.id, { g, parts: [] });
      map.get(g.id).parts.push({ rev, p, h, s });
    }
  }
  for (const kind of ['road', 'rail']) {
    for (const [id, { g, parts }] of cuts[kind]) {
      const { p, at } = refine(g.src);
      const total = at[at.length - 1];
      let from = 0;
      let to = total;
      const pieces = [];
      for (const part of parts) {
        if (part.rev) {
          to = Math.min(to, total - part.s);
          const rp = [];
          for (let q = part.p.length - 2; q >= 0; q -= 2) rp.push(part.p[q], part.p[q + 1]);
          pieces.push({ s: total, p: rp, deck: part.h.slice().reverse() });
        } else {
          from = Math.max(from, part.s);
          pieces.push({ s: 0, p: part.p, deck: part.h });
        }
      }
      if (to - from > 0.5) {
        const mid = [];
        const point = (s) => {
          let k = 1;
          while (k < at.length - 1 && at[k] < s) k++;
          const f = (s - at[k - 1]) / (at[k] - at[k - 1] || 1);
          return [p[k * 2 - 2] + (p[k * 2] - p[k * 2 - 2]) * f, p[k * 2 - 1] + (p[k * 2 + 1] - p[k * 2 - 1]) * f];
        };
        mid.push(...point(from));
        for (let k = 0; k < at.length; k++) if (at[k] > from + 0.3 && at[k] < to - 0.3) mid.push(p[k * 2], p[k * 2 + 1]);
        mid.push(...point(to));
        pieces.push({ s: (from + to) / 2, p: mid, deck: null });
      }
      pieces.sort((a, b) => a.s - b.s);
      out[kind].set(id, pieces.map(({ p: q, deck: h }) => ({ p: q, deck: h })));
    }
  }
  // 還是太低、下面的車過不去的
  const heads = new Map(chains.map((c) => [c.node, c]));
  out.low = tooLow().map(([a, b, gap, x, z, over, below]) => {
    const near = [];
    const pins = [...around([a, b], 120)].filter(([k]) => fixed[k]).sort((p, q) => p[1] - q[1]);
    if (pins.length) near.push(`${hold.has(pins[0][0]) ? '平交道' : beside.has(pins[0][0]) ? '貼著地面的路' : '接地'}離${Math.round(pins[0][1])}m`);
    for (const [k, d] of around([a, b], 220)) if (heads.has(k)) near.push(`${heads.get(k).stop} ${Math.round(heads.get(k).total)}m 離${Math.round(d)}m`);
    return { x: Math.round(x), z: Math.round(z), gap: Math.round(gap * 10) / 10, over, below, near };
  });
  log(`橋面高度：端點 ${stats.ends}（往外延長 ${stats.chains} 個，用到 ${(rampLength / 1000).toFixed(1)} 公里）、中間連起來 ${stats.gaps} 處、橋中間的平面路口 ${stats.flat} 個（便道不算 ${stats.under}）、匝道接到高架 ${stats.ramps} 處（太短 ${stats.noRamp}、整條抬起來 ${stats.spans}）；跨過路和鐵路 ${stats.crossings}、跨過別的橋 ${pairs.length}（解不開、不管的 ${stats.dropped}）；匝道和主線、並排的高架一樣高 ${stats.rungs} 點（並排的 ${stats.twins}，拆開 ${stats.untied}）、留在地面 ${stats.beside} 點、往旁邊挪 ${stats.moved} 點；太低、下面的車過不去的 ${out.low.length} 處（引道穿過匝道口 ${stats.passed} 個，匝道接不平的 ${out.steps.length} 個）；算了 ${rounds} 輪；隧道口改高度 ${stats.free} 個，橋下挖低 ${carved} 個地形點（挖不掉、橋面抬高 ${stats.blocked} 點）`);
  return out;
}
