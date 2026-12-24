/**
 * [北台灣自動駕駛] 信義區外面的車道只有玩家附近的有載入，沒辦法一次排好全程：
 * 全程的主線（RouteLine）先用整個北台灣的路網算好，這裡從現在的車道沿著主線往前，在載入的車道裡找出接下來要開的一段。
 * 開了一段、又載入了新的街道，就從那裡再往前排（Autopilot._extend）。
 *
 * 方法是 Dijkstra，算的是「開過去要幾秒」；離主線越遠的路、和主線不同層的路（主線走高架，這條在橋下）算得越貴。
 * 選的是「沿著主線前進最多、又不用繞路」的那一條；目的地附近的街道載入了，就直接排到目的地。
 */
const STRAIGHT = 0.42; // 和 OsmRoadNetwork 一樣
const UTURN = 2.4;
const TURN_COST = { straight: 0, right: 3, left: 7, sharp: 45 };
const JUNCTION_COST = 2;
const SIGNAL_COST = 5;
const BIG_COST = 900; // 公車、貨車：髮夾彎、比較矮的隧道
const BIG_MINOR_COST = 120; // 公車、貨車：巷子
const BLOCKED_COST = 600; // 整個方向都被路邊停車擋住
const AVOID_COST = 400; // 剛剛過不去的路
const NONCORE_FACTOR = 1.6; // 死巷、只進不出的路
const MINOR_FACTOR = 1.3;
const ACROSS_COST = 60; // 橫切過旁邊同方向的車道（從外側的慢車道左轉、從裡面的快車道右轉）：旁邊的車也是綠燈，常常等不到空檔
const ACROSS_BACK_COST = 400; // 還要迴轉：轉不過去
const SIDE_COST = 2; // 終點車道離目的地每遠 1 公尺多算幾秒
const WORTH = 0.6; // 沿著主線每前進 1 公尺，值得花幾秒
const OFF_LINE = 7; // 離主線這麼近以內不算離開（公尺；主線是路的中心，車道在旁邊）
const OFF_SCALE = 12;
const LEVEL_FACTOR = 2.5; // 和主線不同層、不同種類的路
const HORIZON = 2600; // 最多往前排多遠（公尺）
const MAX_GROUPS = 3000;
const SAMPLE = 50;

/** 主線在這裡是國道、高架的快速道路（和車道的 lane.highway 同一種） */
const fastInfo = (info) => {
  const c = info & 15;
  return c === 0 || c === 9 || ((c === 1 || c === 10) && (info & 32) !== 0);
};

/**
 * lane、s：從哪條車道的第幾公尺開始；at：那條車道的盡頭在主線的第幾公尺；ends：目的地附近可以停的車道組（Map：組 → { s, d }）。
 * 回傳 { groups 一組組車道, reach 排到主線的第幾公尺, final 排到目的地了, cost, cut 還可以再往前排（只是先排到這裡）, node 最後的路口 }；
 * 找不到回傳 null
 */
export function planAlong({ lane, s, line, at, ends, cruise, big = false, scooter = false, avoid, clock = 0 }) {
  const total = line.road;
  const travel = (l, length) => (length / (cruise * (l.speed || 1))) * (l.core ? 1 : NONCORE_FACTOR) * ((l.rank ?? 3) <= 2 ? MINOR_FACTOR : 1);
  const recs = [];
  const known = new Map(); // 車道組 → 第幾筆
  const heap = new Heap();
  let best = null;
  const consider = (score, k, final) => {
    if (!best || score < best.score) best = { score, k, final };
  };
  const first = { group: lane.siblings, cost: travel(lane, Math.max(0, lane.length - s)), prev: -1, at, d: 0, len: Math.max(0, lane.length - s), done: false };
  recs.push(first);
  known.set(lane.siblings, 0);
  heap.push(first.cost, 0);
  const here = ends.get(lane.siblings);
  if (here && here.s > s + 10) consider(travel(lane, here.s - s) + here.d * SIDE_COST, 0, true);
  consider(first.cost + Math.max(0, total - at) * WORTH, 0, false);
  let popped = 0;
  while (heap.size > 0 && popped < MAX_GROUPS) {
    const k = heap.pop();
    const rec = recs[k];
    if (rec.done) continue;
    rec.done = true;
    popped++;
    if (best.final && rec.cost > best.score) break;
    if (rec.len > HORIZON) continue;
    const { group } = rec;
    const from = group[0];
    const node = from.to;
    for (const next of node.exitGroups ?? []) {
      const l = next[0];
      if (l.edge === from.edge || !l.ai || (scooter && l.highway)) continue;
      if (group.every((a) => a.walled && next.every((b) => a.walled.has(b.index)))) continue; // 穿過路口會撞到房子
      const angle = Math.atan2(from.tx1 * l.tz0 - from.tz1 * l.tx0, from.tx1 * l.tx0 + from.tz1 * l.tz0);
      const turn = Math.abs(angle) > UTURN ? 'sharp' : Math.abs(angle) < STRAIGHT ? 'straight' : angle > 0 ? 'right' : 'left';
      let enter = rec.cost + (l.highway && from.highway ? 0 : JUNCTION_COST) + (big && turn === 'sharp' ? BIG_COST : TURN_COST[turn]) + (node.signalized ? SIGNAL_COST : 0);
      if (next.every((b) => b.blocked)) enter += BLOCKED_COST;
      if (turn !== 'straight' && cutsAcross(group, angle, node)) enter += turn === 'sharp' ? ACROSS_BACK_COST : ACROSS_COST;
      if (big && l.low) enter += BIG_COST;
      if (big && (l.rank ?? 3) <= 2) enter += BIG_MINOR_COST;
      if ((avoid.get(next) ?? -1) > clock) enter += AVOID_COST;
      const m = measure(line, next[next.length >> 1], rec.at);
      const factor = (1 + Math.max(0, m.off - OFF_LINE) / OFF_SCALE) * (m.off < 40 && fastInfo(m.info) !== Boolean(l.highway) ? LEVEL_FACTOR : 1);
      const end = ends.get(next);
      if (end) consider(enter + travel(l, end.s) * factor + end.d * SIDE_COST, [k, next], true);
      const cost = enter + travel(l, l.length) * factor;
      let to = known.get(next);
      if (to === undefined) {
        to = recs.length;
        recs.push({ group: next, cost: Infinity, prev: -1, at: 0, d: 0, len: 0, done: false });
        known.set(next, to);
      }
      const r = recs[to];
      if (r.done || cost >= r.cost) continue;
      Object.assign(r, { cost, prev: k, at: m.at, d: m.d, len: rec.len + l.length });
      heap.push(cost, to);
      consider(cost + Math.max(0, total - m.at) * WORTH + m.d + (l.deadEnd ? 200 : 0), to, false);
    }
  }
  if (!best) return null;
  const groups = [];
  let k = best.k;
  if (Array.isArray(k)) {
    groups.push(k[1]);
    [k] = k;
  }
  const last = recs[k];
  for (let n = 0; k >= 0 && n <= recs.length; n++) {
    groups.push(recs[k].group);
    k = recs[k].prev;
  }
  groups.reverse();
  return { groups, reach: best.final ? total : last.at, final: best.final, cost: best.score, cut: last.len > HORIZON || popped >= MAX_GROUPS, node: last.group[0].to };
}

/** 從車道組 group 往旁邊轉（angle > 0 往右）：那一邊還有另一條同方向、開到同一個路口的路嗎 */
function cutsAcross(group, angle, node) {
  const a = group[angle > 0 ? group.length - 1 : 0];
  for (const other of node.approachGroups ?? []) {
    const b = other[0];
    if (other === group || !b.ai || b.edge === a.edge || a.tx1 * b.tx1 + a.tz1 * b.tz1 < 0.85) continue;
    const side = -(b.x1 - a.x1) * a.tz1 + (b.z1 - a.z1) * a.tx1; // 在右邊幾公尺
    if (angle > 0 ? side > 1.5 : side < -1.5) return true;
  }
  return false;
}

/** 車道 l 沿著主線走到哪裡（上一段走到第 from 公尺）：{ at 盡頭在主線的第幾公尺, d 盡頭離主線多遠, off 平均離多遠, info 主線是什麼路 } */
function measure(line, l, from) {
  const n = Math.min(12, Math.max(2, Math.ceil(l.length / SAMPLE)));
  const step = l.length / n;
  let at = from;
  let d = 0;
  let off = 0;
  let info = 0;
  for (let k = 1; k <= n; k++) {
    const p = l.line.at(step * k);
    const hit = line.near(p.x, p.z, at - step - 30, at + step * 1.5 + 40);
    at = hit.s;
    d = hit.d;
    off += d / n;
    if (k === (n >> 1)) info = line.at(at).info;
  }
  return { at, d, off, info };
}

/**
 * 直走（包括分岔的匝道）時要開進下一段的哪一條車道：往前看幾段，出口前先換到對的車道，一次只換一點點。
 * route[i] 是現在這一段
 */
export function pickAhead(from, route, i) {
  let j = i + 1;
  for (let length = 0; j < route.length - 1 && length < 1500 && j - i < 10; j++) length += route[j][0].length;
  let next = route[j].map(() => 0);
  for (; j > i + 1; j--) {
    const b = route[j];
    const costs = next;
    next = route[j - 1].map((l) => Math.min(...b.map((m, k) => shift(l, m, route[j - 1].length, b.length) + costs[k])));
  }
  const group = route[i + 1];
  let best = 0;
  let bestCost = Infinity;
  group.forEach((m, k) => {
    const cost = shift(from, m, route[i].length, group.length) + next[k];
    if (cost < bestCost - 1e-6) {
      bestCost = cost;
      best = k;
    }
  });
  return group[best];
}

/** 從車道 l 接到 m 要往旁邊移多少（平方：分好幾次換比較好）；要轉彎的話，右轉走最右邊、左轉走最左邊 */
function shift(l, m, lanes, exits) {
  const extra = (m.blocked ? 1e4 : 0) + (l.walled?.has(m.index) ? 1e5 : 0);
  const angle = Math.atan2(l.tx1 * m.tz0 - l.tz1 * m.tx0, l.tx1 * m.tx0 + l.tz1 * m.tz0);
  if (Math.abs(angle) >= STRAIGHT) {
    const a = angle > 0 ? lanes - 1 - l.k : l.k;
    const b = angle > 0 ? exits - 1 - m.k : m.k;
    return (a * a + b * b) * 12 + extra;
  }
  const dx = m.x0 - l.x1;
  const dz = m.z0 - l.z1;
  const side = -dx * l.tz1 + dz * l.tx1;
  return side * side + extra;
}

/** 最小堆積：pop() 回傳值 */
class Heap {
  constructor() {
    this.keys = [];
    this.values = [];
  }

  get size() {
    return this.keys.length;
  }

  push(key, value) {
    const { keys, values } = this;
    let i = keys.length;
    keys.push(key);
    values.push(value);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= key) break;
      keys[i] = keys[parent];
      values[i] = values[parent];
      i = parent;
    }
    keys[i] = key;
    values[i] = value;
  }

  pop() {
    const { keys, values } = this;
    const top = values[0];
    const key = keys.pop();
    const value = values.pop();
    const n = keys.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= n) break;
        if (child + 1 < n && keys[child + 1] < keys[child]) child++;
        if (keys[child] >= key) break;
        keys[i] = keys[child];
        values[i] = values[child];
        i = child;
      }
      keys[i] = key;
      values[i] = value;
    }
    return top;
  }
}
