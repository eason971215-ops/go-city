// [北台灣] 隧道、車行地下道的路面高度（build-tiles.mjs 用）
//
// 兩種：
// - 山裡的隧道：兩頭洞口的高度是真的（接外面的路、橋），中間直直連過去；中間有山谷、上面有路的地方壓低
// - 平地的地下道（從別的路、鐵路底下穿過去）：從接外面的路開始往下挖引道，挖到夠深，再爬上來
// 離地面夠深的一段有蓋子（隧道的壁、天花板），不夠深的是露天的（兩邊擋土牆），洞口就在交界的地方。
// 引道從隧道口往外延長到地面的路上（最多到下一個路口、紅綠燈）；真的挖不下去就放棄（和以前一樣不畫）。
//
// 路的格式和 roads.ndjson 一樣：{ id, k 種類, p 公寸座標, o 單行, b 橋, t 隧道, y layer, v 服務道路的種類, x 不能開 }
import { roundLine } from '../../src/world/region/roadShape.js';
import { keyOf, onDeck } from './decks.mjs';

export const CLEAR = 4.9; // 隧道裡面多高（公尺）
export const SLAB = 0.5; // 天花板到地面至少多厚
export { CUT, TUBE, WALL_GAP } from '../../src/world/region/tunnelShape.js';
const LOWEST = 3.6; // 真的不夠深的時候，最矮可以多高
const LOWEST_SMALL = 3; // 小路（穿過鐵路、高速公路底下的箱涵）
const THIN = 0.3; // 這時候天花板多厚
const STEP = 8; // 地下道每幾公尺一個點
const LONG_STEP = 16; // 長隧道
const FINE = 80; // 離洞口這麼近的地方，點加密一倍
const REACH = 150; // 引道最多往外延長多遠
const EDGE = 110; // 離洞口這麼近，山不夠高也沒關係（露天的一段）
const NEAR = 60; // 附近的格子（找跨過去的路）
const RIM = 0.9; // 上面那條路的路邊再往外多遠才可以是洞口
const UNDER = 1.4; // 橋面到橋底多厚
const STEEP = [0.1, 0.12, 0.14, 0.17]; // 挖不下去的時候一次一次加陡
const STEEPEST = 0.2; // 小路
const STRAIGHT = 0.55; // 直直連過去，中間有這麼多比例夠深：山裡的隧道

const DRIVE = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|busway)(_link)?$/;
const SKIP_SERVICE = new Set(['parking_aisle', 'driveway', 'drive-through', 'emergency_access']);
/** 跨在上面的路有多重要（小的先放棄）：10 別的隧道、鐵路，9 國道…，0 步道 */
const RANK = { motorway: 9, trunk: 8, motorway_link: 8, trunk_link: 7, primary: 6, secondary: 5, primary_link: 5, busway: 5, tertiary: 4, secondary_link: 4, tertiary_link: 3, unclassified: 3, residential: 3, living_street: 2, service: 1, pedestrian: 0, track: 0 };
const rankOf = (k) => (k.startsWith('rail:') ? 10 : (RANK[k] ?? 3));
const slopeOf = (k) => (k === 'motorway' ? 0.055 : k === 'trunk' ? 0.06 : k === 'primary' || k === 'secondary' || k === 'motorway_link' ? 0.075 : 0.09);

/**
 * roads()、rails()：重新讀一次；decks：solveDecks 的結果（橋面高度、哪些地面的路已經變成引道）；heightAt(x, z)：地面高度；
 * keep：有紅綠燈、斑馬線的點（引道不能延長過去）；drawn(r, x, z)：地面的路在這裡是不是我們畫的（信義區的引道另外處理）
 * low：上面那座橋太低、改成地下道的地方 [[x, z], …]（橋面高度還沒算的時候，先當作貼著地面）
 * 回傳 { road：Map（id → 一段一段 [{ p, deck, cut, clear（0 露天、公尺：隧道多高）, ends（1 開頭是洞口、2 結尾是洞口）, arch }]，
 * deck 是 null 的在地面；cut 是 false 的比地面高，是一般的橋） }
 */
export async function solveTunnels({ roads, rails, decks, heightAt, widthOf, keep, low = [], log }) {
  const len2 = (p) => {
    let s = 0;
    for (let k = 2; k < p.length; k += 2) s += Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]);
    return s;
  };

  // 1) 隧道，和接著它的「layer 是負的」路（露天的引道、地下道中間沒有標成隧道的一段）
  const tubes = [];
  const sunk = [];
  const armAt = new Map(); // 位置 → 接在這裡的（隧道以外的）路 [{ r, end }]（end：是不是頭尾）
  for await (const r of roads()) {
    if (r.p.length < 4 || !DRIVE.test(r.k)) continue;
    if (r.t) {
      if (r.k === 'service' && (r.x || SKIP_SERVICE.has(r.v))) continue;
      tubes.push(r);
    } else if (r.y < 0 && !r.b && !(r.k === 'service' && SKIP_SERVICE.has(r.v))) sunk.push(r);
  }
  const ends = (r) => [keyOf(r.p[0], r.p[1]), keyOf(r.p[r.p.length - 2], r.p[r.p.length - 1])];
  const touch = new Set();
  for (const r of tubes) for (let k = 0; k < r.p.length; k += 2) touch.add(keyOf(r.p[k], r.p[k + 1]));
  const below = tubes.map((r) => ({ r, open: false }));
  for (let more = true; more; ) {
    more = false;
    for (let q = sunk.length - 1; q >= 0; q--) {
      const r = sunk[q];
      if (!ends(r).some((key) => touch.has(key))) continue;
      for (let k = 0; k < r.p.length; k += 2) touch.add(keyOf(r.p[k], r.p[k + 1]));
      below.push({ r, open: true });
      sunk.splice(q, 1);
      more = true;
    }
  }
  const isBelow = new Set(below.map((w) => w.r.id));

  // 2) 附近地面的路、鐵路（跨在上面的、接在洞口的）
  const cell = (x, z) => Math.floor(x / NEAR) * 100003 + Math.floor(z / NEAR);
  const minor = (k) => k === 'service';
  const near = new Set();
  for (const { r } of below) {
    for (let k = 0; k < r.p.length; k += 2) {
      const n = k ? Math.max(1, Math.ceil(Math.hypot(r.p[k] - r.p[k - 2], r.p[k + 1] - r.p[k - 1]) / 10 / NEAR)) : 1;
      for (let q = 0; q < n; q++) {
        const x = (k ? r.p[k - 2] + ((r.p[k] - r.p[k - 2]) * (q + 1)) / n : r.p[k]) / 10;
        const z = (k ? r.p[k - 1] + ((r.p[k + 1] - r.p[k - 1]) * (q + 1)) / n : r.p[k + 1]) / 10;
        const w = 4;
        for (let i = -w; i <= w; i++) for (let j = -w; j <= w; j++) near.add(cell(x + i * NEAR, z + j * NEAR));
      }
    }
  }
  /** 這一段路（公尺）有沒有經過地下道附近。很長的直線（高速公路）兩頭都很遠，中間也要看 */
  const passesBy = (ax, az, bx, bz) => {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (NEAR * 2)));
    for (let q = 0; q <= n; q++) if (near.has(cell(ax + ((bx - ax) * q) / n, az + ((bz - az) * q) / n))) return true;
    return false;
  };
  const surface = new Map(); // 格子 → [{ ax, az, bx, bz, half, id, k, ka, kb, clear }]
  const ground = new Map(); // id → 地面的路
  const put = (map, key, value) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  const addSurface = (r, half, clear) => {
    for (let k = 0; k + 3 < r.p.length; k += 2) {
      const s = { ax: r.p[k] / 10, az: r.p[k + 1] / 10, bx: r.p[k + 2] / 10, bz: r.p[k + 3] / 10, half, id: r.id, k: r.k, ka: keyOf(r.p[k], r.p[k + 1]), kb: keyOf(r.p[k + 2], r.p[k + 3]), clear };
      if (!passesBy(s.ax, s.az, s.bx, s.bz)) continue;
      for (let i = Math.floor(Math.min(s.ax, s.bx) / NEAR); i <= Math.floor(Math.max(s.ax, s.bx) / NEAR); i++) {
        for (let j = Math.floor(Math.min(s.az, s.bz) / NEAR); j <= Math.floor(Math.max(s.az, s.bz) / NEAR); j++) put(surface, i * 100003 + j, s);
      }
    }
  };
  /** 離地不高的橋：地下道要從橋面底下穿過去 */
  const addDeck = (piece, half, r) => {
    const { p, deck } = piece;
    for (let k = 1; k < deck.length; k++) {
      const s = { ax: p[k * 2 - 2], az: p[k * 2 - 1], bx: p[k * 2], bz: p[k * 2 + 1], ha: deck[k - 1], hb: deck[k], half, id: r.id, k: r.k, deck: true, clear: 0 };
      if (!passesBy(s.ax, s.az, s.bx, s.bz)) continue;
      if (Math.min(s.ha - heightAt(s.ax, s.az), s.hb - heightAt(s.bx, s.bz)) > CLEAR + UNDER) continue;
      s.ka = keyOf(Math.round(s.ax * 10), Math.round(s.az * 10));
      s.kb = keyOf(Math.round(s.bx * 10), Math.round(s.bz * 10));
      for (let i = Math.floor(Math.min(s.ax, s.bx) / NEAR); i <= Math.floor(Math.max(s.ax, s.bx) / NEAR); i++) {
        for (let j = Math.floor(Math.min(s.az, s.bz) / NEAR); j <= Math.floor(Math.max(s.az, s.bz) / NEAR); j++) put(surface, i * 100003 + j, s);
      }
    }
  };
  const isLow = (r) => {
    for (let k = 0; k + 3 < r.p.length; k += 2) {
      const ax = r.p[k] / 10;
      const az = r.p[k + 1] / 10;
      const dx = r.p[k + 2] / 10 - ax;
      const dz = r.p[k + 3] / 10 - az;
      for (const [x, z] of low) {
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(ax + dx * t - x, az + dz * t - z) < 2) return true;
      }
    }
    return false;
  };
  const deckAt = new Map(); // 橋的點 → 高度
  for await (const r of roads()) {
    if (isBelow.has(r.id) || r.t || r.p.length < 4) continue;
    let hit = false;
    for (let k = 0; k + 3 < r.p.length && !hit; k += 2) hit = passesBy(r.p[k] / 10, r.p[k + 1] / 10, r.p[k + 2] / 10, r.p[k + 3] / 10);
    if (!hit) continue;
    const foot = r.k === 'track' || r.k === 'pedestrian';
    const deck = onDeck(r);
    if (!deck && !(r.y < 0)) addSurface(r, widthOf(r) / 2, foot || r.k === 'service' ? 0.8 : 0);
    else if (deck) {
      const known = decks.road.get(r.id);
      // 一條路可能只有一段是橋（或接到橋的引道），其他還是地面的路：兩種都要算
      if (known) for (const piece of known) piece.deck ? addDeck(piece, widthOf(r) / 2, r) : addSurface({ ...r, p: piece.p.map((v) => Math.round(v * 10)) }, widthOf(r) / 2, foot || r.k === 'service' ? 0.8 : 0);
      else if (isLow(r)) addSurface(r, widthOf(r) / 2, 0);
    }
    if (foot || !DRIVE.test(r.k)) continue;
    const n = r.p.length / 2;
    for (let v = 0; v < n; v++) put(armAt, keyOf(r.p[v * 2], r.p[v * 2 + 1]), { r, v, end: v === 0 || v === n - 1, deck });
    if (!deck) ground.set(r.id, r);
    for (const piece of decks.road.get(r.id) ?? []) {
      if (!piece.deck) continue;
      const e = piece.p.length - 2;
      deckAt.set(keyOf(Math.round(piece.p[0] * 10), Math.round(piece.p[1] * 10)), piece.deck[0]);
      deckAt.set(keyOf(Math.round(piece.p[e] * 10), Math.round(piece.p[e + 1] * 10)), piece.deck[piece.deck.length - 1]);
    }
  }
  for await (const r of rails()) {
    if (!r.k.startsWith('rail:') || r.t || r.p.length < 4 || r.y < 0) continue;
    if (!r.b) addSurface(r, 2.6, 0);
    else if (decks.rail?.get(r.id)) for (const piece of decks.rail.get(r.id)) piece.deck && addDeck(piece, 2.6, r);
    else if (isLow(r)) addSurface(r, 2.6, 0);
  }

  // 3) 點和線段
  const X = [];
  const Z = [];
  const G = []; // 地面高度
  const Y = []; // 路面高度（算出來的）
  const cap = []; // 上面有路：[最高可以多高, 那條路多重要, 在哪裡, 那條路, 路面蓋到離交叉點多遠], …
  const roofed = []; // 上面有路經過：一定要有蓋子
  const adj = []; // [鄰居, 距離, …]
  const comp = [];
  const newNode = (x, z) => {
    X.push(x);
    Z.push(z);
    G.push(heightAt(x, z));
    Y.push(NaN);
    cap.push([]);
    roofed.push(0);
    adj.push([]);
    comp.push(-1);
    return X.length - 1;
  };
  const link = (a, b) => {
    if (a === b) return;
    const d = Math.hypot(X[a] - X[b], Z[a] - Z[b]);
    adj[a].push(b, d);
    adj[b].push(a, d);
  };
  /** 折線（公寸）→ 補過點的公尺座標；corner：原始的點是第幾個 */
  const refine = (src, step, fine = false) => {
    const p = [src[0] / 10, src[1] / 10];
    const corner = [0];
    const total = len2(src) / 10;
    let s = 0;
    for (let v = 2; v < src.length; v += 2) {
      const ax = src[v - 2] / 10;
      const az = src[v - 1] / 10;
      const dx = src[v] / 10 - ax;
      const dz = src[v + 1] / 10 - az;
      const len = Math.hypot(dx, dz);
      // 洞口附近（fine）要細一點：山坡很陡，洞口在哪裡才準
      const cuts = [0, len];
      if (fine) for (const c of [FINE - s, total - FINE - s]) if (c > 1 && c < len - 1) cuts.push(c);
      cuts.sort((a, b) => a - b);
      for (let c = 1; c < cuts.length; c++) {
        const mid = s + (cuts[c - 1] + cuts[c]) / 2;
        const n = Math.max(1, Math.ceil((cuts[c] - cuts[c - 1]) / (fine && Math.min(mid, total - mid) < FINE ? STEP / 2 : step)));
        for (let q = 1; q <= n; q++) {
          const t = (cuts[c - 1] + ((cuts[c] - cuts[c - 1]) * q) / n) / (len || 1);
          p.push(ax + dx * t, az + dz * t);
        }
      }
      s += len;
      corner.push(p.length / 2 - 1);
    }
    return { p, corner };
  };
  const nodeAt = new Map();
  const ways = [];
  for (const { r, open } of below) {
    const { p, corner } = refine(r.p, len2(r.p) / 10 > 900 ? LONG_STEP : STEP, true);
    const nodes = new Array(p.length / 2);
    corner.forEach((k, v) => {
      const key = keyOf(r.p[v * 2], r.p[v * 2 + 1]);
      let id = nodeAt.get(key);
      if (id === undefined) nodeAt.set(key, (id = newNode(p[k * 2], p[k * 2 + 1])));
      nodes[k] = id;
    });
    for (let k = 0; k < nodes.length; k++) if (nodes[k] === undefined) nodes[k] = newNode(p[k * 2], p[k * 2 + 1]);
    for (let k = 1; k < nodes.length; k++) link(nodes[k - 1], nodes[k]);
    ways.push({ r, open, nodes, half: widthOf(r) / 2, approach: false });
  }

  // 4) 一組一組（接在一起的隧道）
  const groups = [];
  for (let k = 0; k < X.length; k++) {
    if (comp[k] >= 0) continue;
    const g = groups.length;
    const nodes = [k];
    comp[k] = g;
    for (let q = 0; q < nodes.length; q++) {
      const a = adj[nodes[q]];
      for (let i = 0; i < a.length; i += 2) {
        if (comp[a[i]] >= 0) continue;
        comp[a[i]] = g;
        nodes.push(a[i]);
      }
    }
    groups.push({ nodes, ways: [], portals: [] });
  }
  for (const w of ways) groups[comp[w.nodes[0]]].ways.push(w);
  const keyOfNode = new Map([...nodeAt].map(([key, id]) => [id, key]));

  /** 這一組裡，從 seeds（點 → 起始值）往外最短的「值＋坡度 × 距離」 */
  const spread = (seeds, g) => {
    const out = new Map(seeds);
    let queue = [...out.keys()];
    while (queue.length) {
      const next = new Set();
      for (const a of queue) {
        const v = out.get(a);
        const list = adj[a];
        for (let i = 0; i < list.length; i += 2) {
          const w = v + g * list[i + 1];
          if (w < (out.get(list[i]) ?? Infinity) - 1e-6) {
            out.set(list[i], w);
            next.add(list[i]);
          }
        }
      }
      queue = [...next];
    }
    return out;
  };

  const stats = { through: 0, under: 0, skip: {}, reach: 0, steep: 0, low: 0, km: 0, openKm: 0 };
  const skip = (g, why) => {
    g.skip = why;
    const q = (stats.skip[why] ??= [0, 0]);
    q[0]++;
    q[1] += g.length;
  };
  // 深的（layer 比較低的）後做：要從淺的那一條底下穿過去
  const levelOf = (g) => Math.min(...g.ways.map((w) => w.r.y || 0));
  for (const g of groups) {
    g.length = g.ways.reduce((s, w) => s + len2(w.r.p) / 10, 0);
    g.level = levelOf(g);
    g.main = g.ways.some((w) => w.r.k !== 'service');
    g.small = g.ways.every((w) => /^(tertiary|unclassified|residential|living_street|service)$/.test(w.r.k));
  }
  const floors = new Map(); // 格子 → 已經算好的隧道 [{ ax, az, bx, bz, ha, hb, half, id }]
  const order = groups.slice().sort((a, b) => levelOf(b) - levelOf(a) || b.length - a.length);
  const pieces = new Map(); // 路的編號 → 這條路被切成幾段
  const taken = new Set(); // 已經當成引道的路

  for (const g of order) {
    // 洞口
    for (const id of g.nodes) {
      const key = keyOfNode.get(id);
      if (key === undefined) continue;
      const arms = armAt.get(key);
      if (!arms) continue;
      const decked = deckAt.get(key);
      g.portals.push({ id, key, arms, fixed: decked !== undefined && arms.some((a) => a.deck), h: decked ?? G[id] });
    }
    const main = g.ways.some((w) => w.r.k !== 'service');
    if (!main && (g.portals.length < 2 || g.length < 20)) {
      skip(g, '停車場、死路');
      continue;
    }
    if (!g.portals.length) {
      skip(g, '沒有接到地面的路');
      continue;
    }
    // 上面有路、鐵路經過的地方
    const over = (a, b, own, mine) => {
      const list = [];
      const seen = new Set();
      for (let i = Math.floor((Math.min(X[a], X[b]) - 1) / NEAR); i <= Math.floor((Math.max(X[a], X[b]) + 1) / NEAR); i++) {
        for (let j = Math.floor((Math.min(Z[a], Z[b]) - 1) / NEAR); j <= Math.floor((Math.max(Z[a], Z[b]) + 1) / NEAR); j++) {
          for (const s of surface.get(i * 100003 + j) ?? []) {
            if (seen.has(s) || own.has(s.id)) continue;
            seen.add(s);
            const t = cross(X[a], Z[a], X[b], Z[b], s.ax, s.az, s.bx, s.bz);
            if (t === null) continue;
            if (s.ka === keyOfNode.get(a) || s.ka === keyOfNode.get(b) || s.kb === keyOfNode.get(a) || s.kb === keyOfNode.get(b)) continue;
            const x = X[a] + (X[b] - X[a]) * t;
            const z = Z[a] + (Z[b] - Z[a]) * t;
            const sin = Math.abs((X[b] - X[a]) * (s.bz - s.az) - (Z[b] - Z[a]) * (s.bx - s.ax)) / (Math.hypot(X[b] - X[a], Z[b] - Z[a]) * Math.hypot(s.bx - s.ax, s.bz - s.az) || 1);
            const reach = Math.min(24, (s.half + RIM + (mine + 0.5) * Math.sqrt(Math.max(0, 1 - sin * sin))) / Math.max(sin, 0.3));
            const g0 = heightAt(x, z);
            if (s.deck) {
              // 橋面離地 1 公尺以內：和地面的路一樣要有蓋子；高一點的底下是露天的，過得去就好
              const l2 = (s.bx - s.ax) ** 2 + (s.bz - s.az) ** 2 || 1;
              const h = s.ha + ((s.hb - s.ha) * ((x - s.ax) * (s.bx - s.ax) + (z - s.az) * (s.bz - s.az))) / l2;
              if (h - UNDER - CLEAR > g0) continue;
              const flat = h < g0 + 1;
              list.push([flat ? Math.min(g0, h) - CLEAR - SLAB : h - UNDER - CLEAR, rankOf(s.k), x, z, s, flat ? reach : 0, !flat]);
            } else list.push([g0 + s.clear - CLEAR - SLAB, rankOf(s.k), x, z, s, reach]);
          }
          for (const s of floors.get(i * 100003 + j) ?? []) {
            const t = cross(X[a], Z[a], X[b], Z[b], s.ax, s.az, s.bx, s.bz);
            if (t === null) continue;
            // 一樣深的兩條在洞口附近會合、分開：不是上下交叉
            const x = X[a] + (X[b] - X[a]) * t;
            const z = Z[a] + (Z[b] - Z[a]) * t;
            if (s.level <= g.level && [...g.portals, ...s.g.portals].some((q) => Math.hypot(X[q.id] - x, Z[q.id] - z) < 60)) continue;
            list.push([Math.min(s.ha, s.hb) - 0.1 - CLEAR - SLAB, 10, x, z, null]);
          }
        }
      }
      return list;
    };
    const own = new Set(g.ways.map((w) => w.r.id));
    const limit = (w) => {
      for (let k = 1; k < w.nodes.length; k++) {
        const a = w.nodes[k - 1];
        const b = w.nodes[k];
        const list = over(a, b, own, w.half);
        cap[a].push(...list);
        cap[b].push(...list);
      }
    };
    for (const w of g.ways) limit(w);
    /** 上面那條路 c 的路面蓋到的點（從交叉的地方往兩邊走）：點 → 離交叉點多遠 */
    const under = (c) => {
      const far = new Map(g.nodes.filter((q) => cap[q].includes(c)).map((q) => [q, Math.hypot(X[q] - c[2], Z[q] - c[3])]));
      const queue = [...far.keys()];
      while (queue.length) {
        const k = queue.shift();
        if (far.get(k) >= c[5]) continue;
        for (let q = 0; q < adj[k].length; q += 2) {
          const n = adj[k][q];
          const d = far.get(k) + adj[k][q + 1];
          if (d >= (far.get(n) ?? Infinity)) continue;
          far.set(n, d);
          queue.push(n);
        }
      }
      return far;
    };
    const wide = new Map(); // 點 → 上面那條路的路面蓋到這裡（只有中線夠深的話，洞口的矮牆會站在它的車道上）
    const widen = () => {
      wide.clear();
      const done = new Set();
      for (const id of g.nodes) {
        for (const c of cap[id]) {
          if (!c[5] || done.has(c)) continue;
          done.add(c);
          const top = c[0] - heightAt(c[2], c[3]);
          for (const n of under(c).keys()) if (!cap[n].includes(c)) put(wide, n, [G[n] + top, c[1], c[2], c[3], c[4]]);
        }
      }
    };
    /** 點 id 最高可以多高（只看重要程度 rank 以上的路）；soft：1 只看中線、2 連低的橋也不管 */
    const mostAt = (id, rank, soft = 1) => {
      let v = Infinity;
      for (const c of cap[id]) if (c[1] >= rank && !(soft > 1 && c[4]?.deck)) v = Math.min(v, c[0]);
      if (!soft) for (const c of wide.get(id) ?? []) if (c[1] >= rank) v = Math.min(v, c[0]);
      return v;
    };
    const cover = (rank) => {
      const done = new Set();
      for (const id of g.nodes) {
        for (const c of cap[id]) {
          if (c[1] < rank || c[6]) continue;
          roofed[id] = 1;
          if (!c[5] || done.has(c)) continue;
          done.add(c);
          // 整個路面底下都要有蓋子：夠深的話才蓋，見 roofAt
          for (const n of under(c).keys()) roofed[n] = 1;
        }
      }
    };

    // 直直連過去，山夠不夠高
    const toPortal = spread(g.portals.map((q) => [q.id, 0]), 1);
    const line = harmonic(g, adj, g.portals.map((q) => [q.id, q.h]));
    let deep = 0;
    let all = 0;
    for (const id of g.nodes) {
      if (toPortal.get(id) < 14) continue;
      all++;
      if (G[id] - line.get(id) >= CLEAR + SLAB) deep++;
    }
    const slope = Math.min(...g.ways.map((w) => slopeOf(w.r.k)));
    if (all && deep / all >= STRAIGHT) {
      g.kind = 'through';
      stats.through++;
      // 有山谷、有路的地方壓低
      const caps = [];
      for (const id of g.nodes) {
        const d = toPortal.get(id);
        const v = Math.min(d > EDGE ? G[id] - CLEAR - SLAB : d > 30 ? G[id] : Infinity, mostAt(id, 1));
        if (line.get(id) > v) caps.push([id, v]);
      }
      const fixed = new Map(g.portals.map((q) => [q.id, q.h]));
      let y = line;
      if (caps.length) {
        const lower = spread([...fixed].map(([id, h]) => [id, -h]), Math.max(slope, 0.08));
        const upper = spread(caps, Math.max(slope, 0.06));
        y = new Map(g.nodes.map((id) => [id, fixed.get(id) ?? Math.max(-lower.get(id), Math.min(line.get(id), upper.get(id) ?? Infinity))]));
      }
      for (const id of g.nodes) Y[id] = y.get(id);
      cover(1);
    } else {
      g.kind = 'under';
      stats.under++;
      // 引道：從洞口沿著外面的路往外
      g.approach = [];
      for (const q of g.portals) {
        if (q.fixed) continue;
        q.out = lay(q, g);
      }
      const anchors = [];
      for (const q of g.portals) anchors.push(q.out ? [q.out.end, G[q.out.end]] : [q.id, q.h]);
      // 引道接到大路：到大路的路邊就要爬回地面（不然大路的路口中間會有一個坑、擋土牆會站在車道上）
      const firm = g.portals.some((q) => q.out?.flat.length) ? g.portals.flatMap((q) => (q.out ? [q.out.end, ...q.out.flat].map((id) => [id, G[id]]) : [[q.id, q.h]])) : null;
      for (const w of g.approach) {
        for (const id of w.nodes) if (!g.nodes.includes(id)) g.nodes.push(id);
        limit(w);
      }
      // 坡度：越來越陡，直到從上面的路底下過得去
      let best = null;
      const lowest = g.small ? LOWEST_SMALL : LOWEST;
      const allowed = CLEAR + SLAB - lowest - THIN;
      const grades = [slope, ...STEEP.filter((v) => v > slope), ...(g.small ? [STEEPEST] : [])];
      // 先讓所有的路都留著；過不去的話放棄步道、巷子，再放棄比隧道小的路
      const mine = Math.max(...g.ways.map((w) => RANK[w.r.k] ?? 3));
      const ranks = [0, 2, Math.max(2, Math.min(mine, 8))].filter((v, k, a) => !k || (v > a[k - 1] && g.nodes.some((id) => cap[id].some((c) => c[1] >= a[k - 1] && c[1] < v))));
      widen();
      const tries = (firm ? [firm, anchors] : [anchors]).flatMap((ends) => [0, 1, 2].flatMap((soft) => ranks.flatMap((rank) => grades.map((grade) => [grade, rank, soft, ends]))));
      for (const [grade, rank, soft, ends] of tries) {
        if (best && (rank !== best.rank || soft !== best.soft || ends !== best.ends) && best.miss <= allowed) break; // 矮一點就過得去：小路也留著
        const lower = spread(ends.map(([id, h]) => [id, -h]), grade);
        const room = [];
        let miss = 0;
        for (const id of g.nodes) {
          const low = -lower.get(id);
          const most = mostAt(id, rank, soft);
          if (most < Infinity) {
            miss = Math.max(miss, low - most);
            room.push([id, Math.max(most, low)]);
          }
        }
        // 兩頭的洞口高度差太多：這個坡度接不到，要再陡一點
        const off = ends.reduce((v, [id, h]) => Math.max(v, -lower.get(id) - h), 0);
        const upper = room.length ? spread(room, grade) : null;
        const inside = new Set(g.ways.flatMap((w) => (w.open ? [] : w.nodes)));
        const y = new Map();
        for (const id of g.nodes) {
          const want = inside.has(id) ? G[id] - CLEAR - SLAB : G[id];
          y.set(id, Math.max(-lower.get(id), Math.min(want, upper?.get(id) ?? Infinity)));
        }
        const smooth = spread([...y], grade);
        best = { grade, miss, y: smooth, rank, lower, soft, ends };
        if (miss < 0.05 && off < 0.05) break;
      }
      if (process.env.NORTH_DEBUG) {
        for (const [x, z] of process.env.NORTH_DEBUG.split(';').map((v) => v.split(',').map(Number))) {
          if (!g.nodes.some((id) => Math.hypot(X[id] - x, Z[id] - z) < 12)) continue;
          console.log('DEBUG', x, z, JSON.stringify({ ways: g.ways.map((w) => `${w.r.id} ${w.r.k}`), portals: g.portals.map((q) => [Math.round(X[q.id]), Math.round(Z[q.id]), q.h.toFixed(1), !!q.fixed, q.out ? Math.round(X[q.out.end]) + ',' + Math.round(Z[q.out.end]) : null, q.arms.length]), grade: best.grade, miss: best.miss.toFixed(2), allowed, rank: best.rank, soft: best.soft, firm: firm ? best.ends === firm : null, caps: [...new Set(g.nodes.flatMap((id) => cap[id]))].map((c) => [c[0].toFixed(1), c[1], Math.round(c[2]), Math.round(c[3]), c[4]?.k, c[4]?.id, c[5]?.toFixed?.(1), !!c[4]?.deck]) }));
        }
      }
      // 勉強挖得過去，可是洞口、引道會壓到大路的車道：小路就不挖了（大路要緊；洞口在鐵軌中間沒關係，沒有人在鐵軌上開車）
      // 大路的路面底下不夠深，放不了蓋子（見 roofAt）：那裡會是露天的，矮牆站在車道上
      const onRoad = () => g.nodes.some((id) => G[id] - best.y.get(id) < LOWEST_SMALL + THIN - 0.01 && [...(wide.get(id) ?? []), ...cap[id]].some((c) => c[1] >= 4 && c[4] && !c[4].deck && !c[4].k.startsWith('rail:')));
      const rough = best.miss <= allowed && (best.soft > 1 || onRoad() || (firm !== null && best.ends !== firm));
      if (best.miss > allowed || (rough && g.small)) {
        g.miss = best.miss;
        skip(g, '挖不下去');
        // 挖不下去：換成上面的路架橋、這條路留在地面（liftOver）
        const crossings = new Map();
        for (const id of g.nodes) for (const c of cap[id]) crossings.set(`${c[2]},${c[3]}`, c);
        if ([...crossings.values()].every((c) => c[4])) {
          g.crossings = [...crossings.values()].map((c) => ({ x: c[2], z: c[3], rank: c[1], id: c[4].id, deck: c[4].deck, rail: c[4].k.startsWith('rail:'), half: Math.max(...g.ways.map((w) => w.half)) }));
        }
        continue;
      }
      if (rough) stats.narrow = (stats.narrow ?? 0) + 1;
      cover(best.rank);
      if (best.rank) stats.cutSmall = (stats.cutSmall ?? 0) + 1;
      if (best.grade > 0.1) stats.steep++;
      if (best.miss > 0.05) stats.low++;
      g.grade = best.grade;
      // 接在橋上的洞口：橋可能比地面高一點，慢慢降下來；其他的地方不會高過地面
      const hung = g.portals.filter((q) => q.fixed && q.h > G[q.id]).map((q) => [q.id, -q.h]);
      const above = hung.length ? spread(hung, best.grade) : null;
      for (const id of g.nodes) Y[id] = Math.min(best.y.get(id), Math.max(G[id], above ? -above.get(id) : -Infinity));
      for (const w of g.approach) taken.add(w.r.id);
    }
    // 給更深的隧道看
    for (const w of [...g.ways, ...(g.approach ?? [])]) {
      for (let k = 1; k < w.nodes.length; k++) {
        const a = w.nodes[k - 1];
        const b = w.nodes[k];
        const s = { ax: X[a], az: Z[a], bx: X[b], bz: Z[b], ha: Y[a], hb: Y[b], half: w.half, g, level: g.level };
        for (let i = Math.floor(Math.min(s.ax, s.bx) / NEAR); i <= Math.floor(Math.max(s.ax, s.bx) / NEAR); i++) {
          for (let j = Math.floor(Math.min(s.az, s.bz) / NEAR); j <= Math.floor(Math.max(s.az, s.bz) / NEAR); j++) put(floors, i * 100003 + j, s);
        }
      }
    }
  }

  /** 從洞口 q 沿著外面地面的路往外走，變成引道的點；走不了回傳 null */
  function lay(q, g) {
    if (q.arms.some((a) => a.deck) || keep.has(q.key)) return null;
    const main = g.main ? q.arms.filter((a) => !minor(a.r.k)) : q.arms;
    const arms = main.length ? main : q.arms;
    if (arms.length !== 1 || !arms[0].end) return null;
    let { r, v } = arms[0];
    const small = (a) => g.main && minor(a.r.k) && a.r !== r;
    let key = q.key;
    let prev = q.id;
    let total = 0;
    const trail = [[q.id, 0]]; // 走過的點，離洞口多遠
    for (let guard = 0; guard < 20; guard++) {
      if (taken.has(r.id) || g.approach.some((w) => w.r.id === r.id) || (decks.road.get(r.id)?.length ?? 0) > 1 || decks.road.get(r.id)?.[0].deck) break;
      const rev = v !== 0;
      const src = rev ? reverse(r.p) : r.p;
      const { p, corner } = refine(src, STEP);
      const nodes = [prev];
      const way = { r, rev, nodes, half: widthOf(r) / 2, approach: true, open: true, upTo: 0 };
      let stop = false;
      let c = 1; // 下一個原始的點
      for (let k = 1; k < p.length / 2; k++) {
        const d = Math.hypot(p[k * 2] - p[k * 2 - 2], p[k * 2 + 1] - p[k * 2 - 1]);
        const id = newNode(p[k * 2], p[k * 2 + 1]);
        comp[id] = comp[q.id];
        link(prev, id);
        nodes.push(id);
        prev = id;
        total += d;
        trail.push([id, total]);
        way.upTo = k;
        if (k === corner[c]) {
          key = keyOf(src[c * 2], src[c * 2 + 1]);
          keyOfNode.set(id, key);
          c++;
          const here = armAt.get(key) ?? [];
          if (keep.has(key) || touch.has(key) || here.some((a) => a.deck) || here.reduce((s, a) => s + (small(a) ? 0 : a.end ? 1 : 2), 0) !== 2) {
            stop = true;
            break;
          }
        }
        if (total >= REACH) {
          stop = true;
          break;
        }
      }
      way.whole = way.upTo === p.length / 2 - 1;
      g.approach.push(way);
      if (stop || !way.whole) break;
      const next = armAt.get(key).find((a) => a.r !== r && a.end && !small(a));
      if (!next) break;
      ({ r, v } = next);
    }
    if (prev === q.id) return null;
    stats.reach++;
    // 接到大路的路口：大路的路面有多寬，就提早多少回到地面
    const last = trail[trail.length - 1];
    let half = 0;
    if (keyOfNode.get(last[0]) === key) for (const a of armAt.get(key) ?? []) if (a.r !== r && !a.deck && rankOf(a.r.k) >= 4) half = Math.max(half, widthOf(a.r) / 2 + 0.8);
    if (!half) return { end: prev, flat: [] };
    let k = trail.length - 1;
    while (k > 0 && last[1] - trail[k][1] < half) k--;
    return { end: prev, flat: trail.slice(k).map(([id]) => id).filter((id) => id !== prev) };
  }

  // 分出去的匝道、並排的機車地下道：車道還和旁邊的疊在一起的時候要一樣高（不然中間會有一階），分開以後才各走各的
  const level = new Set(); // 有改到的組
  {
    const cells = new Map();
    const lanes = []; // [way, 組]
    const still = new Set(); // 接到外面的路的地方：高度不能動
    for (const g of order) {
      if (g.skip) continue;
      for (const w of [...g.ways, ...(g.approach ?? [])]) {
        lanes.push([w, g]);
        for (let k = 1; k < w.nodes.length; k++) {
          const s = { a: w.nodes[k - 1], b: w.nodes[k], w, len: Math.hypot(X[w.nodes[k]] - X[w.nodes[k - 1]], Z[w.nodes[k]] - Z[w.nodes[k - 1]]) || 1 };
          for (let i = Math.floor((Math.min(X[s.a], X[s.b]) - 14) / NEAR); i <= Math.floor((Math.max(X[s.a], X[s.b]) + 14) / NEAR); i++) {
            for (let j = Math.floor((Math.min(Z[s.a], Z[s.b]) - 14) / NEAR); j <= Math.floor((Math.max(Z[s.a], Z[s.b]) + 14) / NEAR); j++) put(cells, i * 100003 + j, s);
          }
        }
      }
      for (const q of g.portals) for (const id of q.out ? [q.out.end, ...q.out.flat] : [q.id]) still.add(id);
    }
    const way = (w) => (w.rev ? -1 : 1) * (w.r.o < 0 ? -1 : 1);
    for (let pass = 0; pass < 6; pass++) {
      const lows = new Map(); // 組 → Map(點 → 最高可以多高)
      for (const [w, g] of lanes) {
        for (let k = 0; k < w.nodes.length; k++) {
          const id = w.nodes[k];
          if (still.has(id)) continue;
          const p = w.nodes[Math.max(0, k - 1)];
          const q = w.nodes[Math.min(w.nodes.length - 1, k + 1)];
          const len = Math.hypot(X[q] - X[p], Z[q] - Z[p]) || 1;
          for (const s of cells.get(Math.floor(X[id] / NEAR) * 100003 + Math.floor(Z[id] / NEAR)) ?? []) {
            if (s.w === w || s.a === id || s.b === id) continue;
            const dx = X[s.b] - X[s.a];
            const dz = Z[s.b] - Z[s.a];
            const dot = ((X[q] - X[p]) * dx + (Z[q] - Z[p]) * dz) / len / s.len;
            if (Math.abs(dot) < 0.85 || (w.r.o && s.w.r.o && dot * way(w) * way(s.w) < 0)) continue; // 對向的中間有牆
            const t = ((X[id] - X[s.a]) * dx + (Z[id] - Z[s.a]) * dz) / (s.len * s.len);
            if (t < 0 || t > 1) continue;
            if (Math.hypot(X[id] - X[s.a] - dx * t, Z[id] - Z[s.a] - dz * t) > w.half + s.w.half + 0.3) continue;
            const h = Y[s.a] + (Y[s.b] - Y[s.a]) * t;
            if (Y[id] - h < 0.04 || Y[id] - h > CLEAR) continue;
            if (!lows.has(g)) lows.set(g, new Map());
            const low = lows.get(g);
            low.set(id, Math.min(low.get(id) ?? Infinity, h));
          }
        }
      }
      if (!lows.size) break;
      for (const [g, low] of lows) {
        level.add(g);
        const base = g.grade ?? 0.06;
        const ends = g.portals.map((q) => (q.out ? q.out.end : q.id));
        let up = null;
        let steep = base;
        for (const grade of [base, ...[0.1, 0.12, 0.14, 0.17].filter((v) => v > base)]) {
          up = spread([...low], grade);
          steep = grade;
          if (ends.every((id) => (up.get(id) ?? Infinity) > Y[id] - 0.05)) break;
        }
        const hold = spread(ends.map((id) => [id, -Y[id]]), Math.max(steep, 0.17));
        for (const id of g.nodes) if (!still.has(id)) Y[id] = Math.min(Y[id], Math.max(up.get(id) ?? Infinity, -(hold.get(id) ?? Infinity)));
      }
    }
  }

  // 5) 輸出：每一段有沒有蓋子
  const parallel = [];
  for (const g of order) {
    if (g.skip) continue;
    const roofAt = (id) => {
      const d = G[id] - Y[id];
      if (d >= CLEAR + SLAB) return CLEAR;
      if (roofed[id] && d >= LOWEST_SMALL + THIN - 0.01) return Math.min(CLEAR, d - THIN);
      return 0;
    };
    // 先看整組哪些點有蓋子；很短的一段露天（兩邊都有蓋子）也蓋起來，很短的一段蓋子拿掉
    const roof = new Map(g.nodes.map((id) => [id, roofAt(id)]));
    for (const w of [...g.ways, ...(g.approach ?? [])]) {
      const { nodes } = w;
      for (let pass = 0; pass < 2; pass++) {
        let a = 0;
        while (a < nodes.length) {
          let b = a;
          const on = roof.get(nodes[a]) > 0;
          let s = 0;
          while (b + 1 < nodes.length && roof.get(nodes[b + 1]) > 0 === on) {
            s += Math.hypot(X[nodes[b + 1]] - X[nodes[b]], Z[nodes[b + 1]] - Z[nodes[b]]);
            b++;
          }
          if (a > 0 && b < nodes.length - 1) {
            const low = Math.min(...nodes.slice(a, b + 1).map((id) => G[id] - Y[id]));
            if (!on && s < 24 && low >= LOWEST_SMALL + THIN) for (let k = a; k <= b; k++) roof.set(nodes[k], Math.min(CLEAR, G[nodes[k]] - Y[nodes[k]] - THIN));
            if (on && s < 6 && !nodes.slice(a, b + 1).some((id) => roofed[id])) for (let k = a; k <= b; k++) roof.set(nodes[k], 0);
          }
          a = b + 1;
        }
      }
    }
    /** 點 id 往 other 以外的方向，還有沒有有蓋子的一段（沒有的話這裡就是洞口） */
    const covered = (a, b) => roof.get(a) > 0 && roof.get(b) > 0;
    const goesOn = (id, other) => {
      for (let q = 0; q < adj[id].length; q += 2) if (adj[id][q] !== other && covered(id, adj[id][q])) return true;
      return false;
    };
    const doors = new Set(g.portals.map((q) => q.id));
    for (const w of [...g.ways, ...(g.approach ?? [])]) {
      const { nodes } = w;
      const list = [];
      const locked = new Set(nodes.filter((id) => adj[id].length !== 4 || doors.has(id)).map((id) => `${X[id]},${Z[id]}`)); // 路口、洞口的點不動
      let a = 0;
      // 引道：貼著地面的一段還是地面的路
      let last = nodes.length - 1;
      if (w.approach) while (last > 0 && G[nodes[last - 1]] - Y[nodes[last - 1]] < 0.04) last--;
      // 每一段：2 有蓋子、1 露天、0 貼著地面、-1 比地面高（接在橋上的洞口）
      const kinds = [];
      for (let k = 0; k < last; k++) {
        const depth = [nodes[k], nodes[k + 1]].map((id) => G[id] - Y[id]);
        kinds.push(covered(nodes[k], nodes[k + 1]) ? 2 : Math.min(...depth) < -0.4 && Math.max(...depth) < 0.4 ? -1 : Math.max(...depth) < 0.1 && Math.min(...depth) > -0.1 ? 0 : 1);
      }
      while (a < last) {
        const kind = kinds[a];
        let b = a + 1;
        while (b < last && kinds[b] === kind) b++;
        const ids = nodes.slice(a, b + 1);
        const on = kind === 2;
        const clear = on ? Math.min(...ids.map((id) => roof.get(id))) : 0;
        const s = ids.reduce((sum, id, k) => (k ? sum + Math.hypot(X[id] - X[ids[k - 1]], Z[id] - Z[ids[k - 1]]) : 0), 0);
        if (on) stats.km += s / 1000;
        else if (kind === 1) stats.openKm += s / 1000;
        let p = ids.flatMap((id) => [X[id], Z[id]]);
        let deck = kind ? ids.map((id) => Y[id]) : null;
        // 折角修圓（別的路在遊戲裡才修；隧道的牆、地面的洞要和隔壁那一格對齊，先修好）
        const round = kind > 0 ? roundLine(p, deck, (x, z) => locked.has(`${x},${z}`)) : null;
        if (round) ({ p, deck } = round);
        list.push({
          p,
          deck,
          clear,
          ends: on ? (goesOn(ids[0], ids[1]) ? 0 : 1) | (goesOn(ids[ids.length - 1], ids[ids.length - 2]) ? 0 : 2) : 0,
          cut: kind > 0,
          arch: on && g.kind === 'through',
        });
        a = b;
      }
      if (w.approach) {
        // 剩下的還是地面的路
        const { p } = refine(w.rev ? reverse(w.r.p) : w.r.p, STEP);
        const rest = p.slice(last * 2);
        if (rest.length >= 4) list.push({ p: plain(rest, w.rev ? reverse(w.r.p) : w.r.p, last ? [X[nodes[last]], Z[nodes[last]]] : null), deck: null });
        if (w.rev) {
          list.reverse();
          for (const q of list) {
            q.p = reverse(q.p);
            q.deck?.reverse();
            if (q.ends) q.ends = ((q.ends & 1) << 1) | (q.ends >> 1);
          }
        }
        if (!last) continue; // 整條都還在地面
      }
      pieces.set(w.r.id, list);
      parallel.push(w);
    }
  }
  const skips = Object.entries(stats.skip).map(([why, [n, m]]) => `${why} ${n} 組 ${(m / 1000).toFixed(1)} 公里`).join('、');
  log(`隧道 ${groups.length} 組：山裡 ${stats.through}、地下道 ${stats.under}；有蓋子 ${stats.km.toFixed(1)} 公里、露天 ${stats.openKm.toFixed(1)} 公里；引道 ${stats.reach} 條、坡度超過 10% 的 ${stats.steep} 組、比較矮的 ${stats.low} 組、切斷小路的 ${stats.cutSmall ?? 0} 組、洞口太靠近別的路 ${stats.narrow ?? 0} 組；和旁邊的車道接平的 ${level.size} 組；不做：${skips || '無'}`);
  return { road: pieces, groups: order };
}

function reverse(p) {
  const out = [];
  for (let k = p.length - 2; k >= 0; k -= 2) out.push(p[k], p[k + 1]);
  return out;
}

/** 補過點的折線 → 只留原始的點（和切口） */
function plain(rest, src, start) {
  const keep = new Set();
  for (let k = 0; k < src.length; k += 2) keep.add(`${src[k]},${src[k + 1]}`);
  const out = start ? [...start] : [rest[0], rest[1]];
  for (let k = 2; k < rest.length; k += 2) if (keep.has(`${Math.round(rest[k] * 10)},${Math.round(rest[k + 1] * 10)}`)) out.push(rest[k], rest[k + 1]);
  if (out.length < 4) out.push(rest[rest.length - 2], rest[rest.length - 1]);
  return out;
}

/** 兩條線段交叉：回傳在第一條的位置（0～1），沒有交叉是 null */
function cross(ax, az, bx, bz, cx, cz, dx, dz) {
  const rx = bx - ax;
  const rz = bz - az;
  const sx = dx - cx;
  const sz = dz - cz;
  const d = rx * sz - rz * sx;
  if (Math.abs(d) < 1e-9) return null;
  const t = ((cx - ax) * sz - (cz - az) * sx) / d;
  const u = ((cx - ax) * rz - (cz - az) * rx) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

/** 固定幾個點的高度，其他的點是鄰居的平均（一條線的話就是直線） */
function harmonic(g, adj, fixed) {
  const value = new Map(fixed);
  const pinned = new Set(value.keys());
  // 先把中間沒有岔路的一串縮成一段，再解岔路的高度
  const joints = new Set([...pinned, ...g.nodes.filter((id) => adj[id].length !== 4)]);
  if (!joints.size) joints.add(g.nodes[0]);
  const chains = [];
  for (const a of joints) {
    for (let q = 0; q < adj[a].length; q += 2) {
      const list = [a];
      const at = [0];
      let prev = a;
      let id = adj[a][q];
      let s = adj[a][q + 1];
      list.push(id);
      at.push(s);
      while (!joints.has(id)) {
        const k = adj[id][0] === prev ? 2 : 0;
        prev = id;
        s += adj[id][k + 1];
        id = adj[id][k];
        list.push(id);
        at.push(s);
      }
      if (a <= id) chains.push({ a, b: id, list, at, s });
    }
  }
  const free = [...joints].filter((id) => !pinned.has(id));
  const mean = fixed.reduce((sum, [, h]) => sum + h, 0) / (fixed.length || 1);
  for (const id of free) value.set(id, mean);
  const next = new Map(free.map((id) => [id, []]));
  for (const c of chains) {
    if (c.a === c.b) continue;
    next.get(c.a)?.push([c.b, 1 / c.s]);
    next.get(c.b)?.push([c.a, 1 / c.s]);
  }
  for (let i = 0; i < 400; i++) {
    for (const id of free) {
      let sum = 0;
      let all = 0;
      for (const [b, w] of next.get(id)) {
        sum += value.get(b) * w;
        all += w;
      }
      if (all) value.set(id, sum / all);
    }
  }
  for (const c of chains) {
    const ha = value.get(c.a);
    const hb = value.get(c.b);
    c.list.forEach((id, k) => {
      if (!joints.has(id)) value.set(id, ha + ((hb - ha) * c.at[k]) / c.s);
    });
  }
  return value;
}

/**
 * 挖不下去的地下道（洞口就是路口、離鐵路太近…）：換成上面的鐵路、大路架橋跨過去，地下道變成地面的路；上面是小路就變成平面路口。
 * 真實的地方大多是路堤底下的箱涵，衛星的地形看不出路堤。回傳 { roads(), rails() }：改過的路和鐵路
 */
export function liftOver({ groups, roads, rails, skip, log }) {
  const flat = new Map(); // 地下道的編號 → 要插進去的點（平面路口）
  const over = { road: new Map(), rail: new Map() }; // 上面的路 → [{ x, z, half, bridge }]
  let count = 0;
  let bridges = 0;
  for (const g of groups) {
    if (!g.crossings || g.crossings.some((c) => skip(c.x, c.z))) continue;
    count++;
    for (const w of g.ways) flat.set(w.r.id, []);
    for (const c of g.crossings) {
      const map = c.rail ? over.rail : over.road;
      if (!map.has(c.id)) map.set(c.id, []);
      const bridge = c.rank >= 4 || !!c.deck;
      if (bridge) bridges++;
      map.get(c.id).push({ x: c.x, z: c.z, half: c.half, bridge });
      if (!bridge) for (const w of g.ways) flat.get(w.r.id).push(c);
    }
  }
  log(`挖不下去的地下道 ${count} 組改成地面的路：上面架 ${bridges} 座橋`);
  const { insert, split } = cutter(8192, (r) => ({ b: 1, y: Math.max(1, r.y || 0), lifted: !r.b }));
  return {
    count,
    async *roads() {
      for await (const r of roads()) {
        if (flat.has(r.id)) {
          let { p } = r;
          for (const c of flat.get(r.id)) p = insert(p, Math.round(c.x * 10), Math.round(c.z * 10));
          yield { ...r, t: 0, b: 0, y: 0, p };
        } else if (over.road.has(r.id)) yield* split(r, over.road.get(r.id));
        else yield r;
      }
    },
    async *rails() {
      for await (const r of rails()) {
        if (r.k.startsWith('rail:') && over.rail.has(r.id)) yield* split(r, over.rail.get(r.id));
        else yield r;
      }
    },
  };
}

/**
 * 橋太低、下面的車過不去，橋又抬不高的地方（橋頭就是路口、匝道口）：下面的路改成地下道，從橋底下挖過去。
 * low：[[x, z], …]（build-tiles.mjs --decks 找出來的，見 sunk.json）。回傳 { roads() }：改過的路
 */
export async function sinkUnder({ low, roads, rails, widthOf, log }) {
  const C = 200;
  const cells = new Map();
  for (const c of low) cells.set(`${Math.floor(c[0] / C)},${Math.floor(c[1] / C)}`, [...(cells.get(`${Math.floor(c[0] / C)},${Math.floor(c[1] / C)}`) ?? []), c]);
  /** 折線經過哪幾個地方：[[地方, 方向 x, z], …] */
  const passes = (p) => {
    const out = [];
    for (let k = 0; k + 3 < p.length; k += 2) {
      const ax = p[k] / 10;
      const az = p[k + 1] / 10;
      const dx = p[k + 2] / 10 - ax;
      const dz = p[k + 3] / 10 - az;
      const len = Math.hypot(dx, dz);
      if (len < 0.1) continue;
      for (let i = Math.floor((Math.min(ax, ax + dx) - 2) / C); i <= Math.floor((Math.max(ax, ax + dx) + 2) / C); i++) {
        for (let j = Math.floor((Math.min(az, az + dz) - 2) / C); j <= Math.floor((Math.max(az, az + dz) + 2) / C); j++) {
          for (const c of cells.get(`${i},${j}`) ?? []) {
            const t = Math.min(1, Math.max(0, ((c[0] - ax) * dx + (c[1] - az) * dz) / (len * len)));
            if (Math.hypot(ax + dx * t - c[0], az + dz * t - c[1]) < 1.6 && !out.some((o) => o[0] === c)) out.push([c, dx / len, dz / len]);
          }
        }
      }
    }
    return out;
  };
  const above = new Map(); // 地方 → 上面的橋 [{ half, tx, tz }, …]
  const add = (r, half) => {
    for (const [c, tx, tz] of passes(r.p)) above.set(c, [...(above.get(c) ?? []), { half, tx, tz }]);
  };
  for await (const r of roads()) if (!r.t && onDeck(r)) add(r, widthOf(r) / 2);
  for await (const r of rails()) if (r.k.startsWith('rail:') && !r.t && r.b) add(r, 2.6);
  const { split } = cutter(1048576, () => ({ t: 1, b: 0, y: -1 }));
  const plan = new Map();
  for await (const r of roads()) {
    if (r.t || onDeck(r) || !DRIVE.test(r.k)) continue;
    const list = [];
    for (const [c, tx, tz] of passes(r.p)) {
      for (const o of above.get(c) ?? []) list.push({ x: c[0], z: c[1], half: (o.half + 2) / Math.max(Math.abs(tx * o.tz - tz * o.tx), 0.3) - 6, bridge: true });
    }
    if (list.length) plan.set(r.id, list);
  }
  log(`太低的橋 ${low.length} 處：下面的 ${plan.size} 條路改成地下道（上面找不到橋的 ${low.filter((c) => !above.has(c)).length} 處）`);
  return {
    async *roads() {
      for await (const r of roads()) {
        if (plan.has(r.id)) yield* split(r, plan.get(r.id));
        else yield r;
      }
    },
  };
}

/** 把一條路切成幾段：step 編號的小數（1 / step 一號）；made(r) 中間那一段（{ x, z, half } 的地方）改成什麼 */
function cutter(step, made) {
  /** 折線上離 (x, z) 最近的地方：[第幾段, 段裡的位置, 距離] */
  const nearest = (p, x, z) => {
    let best = [0, 0, Infinity];
    for (let k = 0; k + 3 < p.length; k += 2) {
      const dx = p[k + 2] - p[k];
      const dz = p[k + 3] - p[k + 1];
      const t = Math.min(1, Math.max(0, ((x - p[k]) * dx + (z - p[k + 1]) * dz) / (dx * dx + dz * dz || 1)));
      const d = Math.hypot(p[k] + dx * t - x, p[k + 1] + dz * t - z);
      if (d < best[2]) best = [k, t, d];
    }
    return best;
  };
  /** 把點（公寸）插進折線；離現有的點很近就不用 */
  const insert = (p, x, z) => {
    const [k, t, d] = nearest(p, x, z);
    if (d > 15) return p;
    if (Math.hypot(p[k] - x, p[k + 1] - z) < 5) return [...p.slice(0, k), x, z, ...p.slice(k + 2)];
    if (Math.hypot(p[k + 2] - x, p[k + 3] - z) < 5) return [...p.slice(0, k + 2), x, z, ...p.slice(k + 4)];
    return t > 0 && t < 1 ? [...p.slice(0, k + 2), x, z, ...p.slice(k + 2)] : p;
  };
  function* split(r, list) {
    let { p } = r;
    for (const c of list) if (!c.bridge) p = insert(p, Math.round(c.x * 10), Math.round(c.z * 10));
    const at = [0];
    for (let k = 2; k < p.length; k += 2) at.push(at[at.length - 1] + Math.hypot(p[k] - p[k - 2], p[k + 1] - p[k - 1]));
    const total = at[at.length - 1];
    const spans = [];
    for (const c of list) {
      if (!c.bridge) continue;
      const [k, t] = nearest(p, c.x * 10, c.z * 10);
      const s = at[k / 2] + (at[k / 2 + 1] - at[k / 2]) * t;
      const w = Math.max(step > 8192 ? 50 : 110, (c.half + 6) * 10);
      spans.push([s - w < 80 ? 0 : s - w, s + w > total - 80 ? total : s + w]);
    }
    if (!spans.length) {
      yield { ...r, p };
      return;
    }
    spans.sort((a, b) => a[0] - b[0]);
    const merged = [spans[0]];
    for (const q of spans.slice(1)) {
      const last = merged[merged.length - 1];
      if (q[0] - last[1] < 400) last[1] = Math.max(last[1], q[1]);
      else merged.push(q);
    }
    const point = (s) => {
      let k = 1;
      while (k < at.length - 1 && at[k] < s) k++;
      const f = (s - at[k - 1]) / (at[k] - at[k - 1] || 1);
      return [Math.round(p[k * 2 - 2] + (p[k * 2] - p[k * 2 - 2]) * f), Math.round(p[k * 2 - 1] + (p[k * 2 + 1] - p[k * 2 - 1]) * f)];
    };
    const part = (a, b) => {
      const out = [...(a > 0 ? point(a) : p.slice(0, 2))];
      for (let k = 0; k < at.length; k++) if (at[k] > a + 5 && at[k] < b - 5) out.push(p[k * 2], p[k * 2 + 1]);
      out.push(...(b < total ? point(b) : p.slice(-2)));
      return out;
    };
    let from = 0;
    let n = 1;
    for (const [a, b] of merged) {
      if (a > from) yield { ...r, id: r.id + n++ / step, p: part(from, a) };
      yield { ...r, id: r.id + n++ / step, p: part(a, b), ...made(r) };
      from = b;
    }
    if (total > from) yield { ...r, id: r.id + n++ / step, p: part(from, total) };
  }
  return { insert, split };
}
