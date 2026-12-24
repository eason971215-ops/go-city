// [北台灣導航] 把整個北台灣的路做成導航用的路網檔（nav.bin）：路口是節點、路段是邊。
// 遊戲端：src/world/region/navWorker.js 解開、RegionRouter.js 找路。build-tiles.mjs 會呼叫；也可以單獨跑：
//   node --max-old-space-size=3000 tools/north/nav.mjs data/raw-north/features/roads.ndjson public/data/north/nav.bin
//
// 做法：同一個位置（公寸）的點就是同一個路口 → 停車場車道、短短的死巷拿掉 → 中間沒有岔路的接成一條 →
// 只留連在一起的主路網 → 形狀簡化（誤差 1.5 公尺以內）→ 用「和前一個的差」存成一兩個位元組，再 gzip。
import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

/** 路的種類（順序就是檔案裡的編號，RegionRouter.js 要一樣） */
export const NAV_CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link'];
const SKIP_SERVICE = new Set(['parking_aisle', 'emergency_access', 'emergency', 'drive-through', 'driving_learning', 'driving_exercise', 'yard']);
const LEAF = { 8: 70, 7: 0, 6: 0 }; // 服務道路：這麼短（公尺）的死巷不放（家門口的車道）
const TOLERANCE = 1.5;
const UNIT = 0.5; // 座標的單位（公尺）
const FLAG = { oneway: 16, bridge: 32, tunnel: 64, closed: 128 };

/**
 * roads()：每一條路（格式見 extract.mjs，座標是公寸）；skip(r)：遊戲裡沒有畫的路（挖不出來的隧道）；
 * tunnelOf(r)、bridgeOf(r)：是不是隧道、地下道／高架、橋；inside(x, z)：在不在地圖裡面（公尺）。回傳 { data（gzip 過）, stats }
 */
export async function buildNav({ roads, skip = () => false, tunnelOf = (r) => Boolean(r.t), bridgeOf = (r) => Boolean(r.b), inside = () => true, log = () => {} }) {
  // 1) 收集：每一條路 → 點的編號
  const ids = new Map(); // 位置 → 點的編號
  const X = [];
  const Z = [];
  const uses = []; // 接了幾條（頭尾 1、中間 2）
  const ways = [];
  const names = new Map([['', 0]]);
  for await (const r of roads()) {
    const cls = NAV_CLASSES.indexOf(r.k);
    if (cls < 0 || r.p.length < 4 || (r.k === 'service' && SKIP_SERVICE.has(r.v)) || skip(r)) continue;
    const runs = [[]]; // 地圖外面的點不要：從那裡斷開
    for (let k = 0; k < r.p.length; k += 2) {
      const x = Math.round(r.p[k]);
      const z = Math.round(r.p[k + 1]);
      if (!inside(x / 10, z / 10)) {
        runs.push([]);
        continue;
      }
      const list = runs[runs.length - 1];
      const key = (x + 2000000) * 4000037 + (z + 2000000);
      let id = ids.get(key);
      if (id === undefined) {
        id = X.length;
        ids.set(key, id);
        X.push(x / 10);
        Z.push(z / 10);
        uses.push(0);
      }
      if (list[list.length - 1] !== id) list.push(id);
    }
    let name = names.get(r.n ?? '');
    if (name === undefined) names.set(r.n, (name = names.size));
    const flags = (r.o ? FLAG.oneway : 0) | (bridgeOf(r) ? FLAG.bridge : 0) | (tunnelOf(r) ? FLAG.tunnel : 0) | (r.x ? FLAG.closed : 0);
    for (const list of runs) {
      if (list.length < 2) continue;
      if (r.o < 0) list.reverse(); // 地圖上寫「反方向的單行道」
      list.forEach((id, k) => (uses[id] += k === 0 || k === list.length - 1 ? 1 : 2));
      ways.push({ info: cls | flags, name, list });
    }
  }
  ids.clear();

  // 2) 在路口切開
  let edges = []; // { info, name, list: 點的編號 }
  for (const w of ways) {
    let from = 0;
    for (let k = 1; k < w.list.length; k++) {
      if (k < w.list.length - 1 && uses[w.list[k]] <= 2) continue;
      edges.push({ info: w.info, name: w.name, list: w.list.slice(from, k + 1) });
      from = k;
    }
  }
  const before = edges.length;

  const lengthOf = (list) => {
    let s = 0;
    for (let k = 1; k < list.length; k++) s += Math.hypot(X[list[k]] - X[list[k - 1]], Z[list[k]] - Z[list[k - 1]]);
    return s;
  };
  // 3) 短短的死巷（服務道路）拿掉：拿掉一段以後，前一段可能也變成死巷，做到沒有為止
  const at = () => {
    const map = new Map();
    edges.forEach((e, k) => {
      for (const id of [e.list[0], e.list[e.list.length - 1]]) {
        const l = map.get(id);
        if (l) l.push(k);
        else map.set(id, [k]);
      }
    });
    return map;
  };
  {
    const touch = at();
    const gone = new Uint8Array(edges.length);
    const degree = (id) => touch.get(id).reduce((n, k) => n + (gone[k] ? 0 : 1), 0);
    const stack = [...edges.keys()];
    while (stack.length) {
      const k = stack.pop();
      if (gone[k]) continue;
      const e = edges[k];
      const least = LEAF[e.info & 15];
      if (!least) continue;
      const a = e.list[0];
      const b = e.list[e.list.length - 1];
      if (degree(a) !== 1 && degree(b) !== 1) continue;
      if (lengthOf(e.list) > least) continue;
      gone[k] = 1;
      for (const id of [a, b]) for (const q of touch.get(id)) if (!gone[q]) stack.push(q);
    }
    edges = edges.filter((e, k) => !gone[k]);
  }

  // 4) 中間沒有岔路、種類和路名一樣的接成一條
  {
    const touch = at();
    const done = new Uint8Array(edges.length);
    const out = [];
    /** 從 e 的 end 點接著走，一路接到有岔路的地方 */
    const extend = (list, info, name, end) => {
      for (let guard = 0; guard < 5000; guard++) {
        const id = end ? list[list.length - 1] : list[0];
        const l = touch.get(id);
        if (l.length !== 2) return;
        const k = l.find((q) => !done[q]);
        if (k === undefined) return;
        const e = edges[k];
        if (e.info !== info || e.name !== name) return;
        const first = e.list[0] === id;
        if (e.list[0] === e.list[e.list.length - 1]) return; // 圈圈
        // 單行道：方向要接得起來
        if (info & FLAG.oneway && first !== end) return;
        done[k] = 1;
        const more = first ? e.list.slice() : e.list.slice().reverse();
        if (end) list.push(...more.slice(1));
        else list.unshift(...more.slice(1).reverse());
      }
    };
    edges.forEach((e, k) => {
      if (done[k]) return;
      done[k] = 1;
      const list = e.list.slice();
      extend(list, e.info, e.name, true);
      extend(list, e.info, e.name, false);
      out.push({ info: e.info, name: e.name, list });
    });
    edges = out;
  }

  // 5) 只留最大的一塊
  {
    const parent = new Int32Array(X.length).map((v, k) => k);
    const find = (v) => {
      while (parent[v] !== v) v = parent[v] = parent[parent[v]];
      return v;
    };
    for (const e of edges) parent[find(e.list[0])] = find(e.list[e.list.length - 1]);
    const size = new Map();
    for (const e of edges) size.set(find(e.list[0]), (size.get(find(e.list[0])) ?? 0) + 1);
    let main = -1;
    for (const [root, n] of size) if (main < 0 || n > size.get(main)) main = root;
    edges = edges.filter((e) => find(e.list[0]) === main);
  }

  // 6) 節點照位置排（250 公尺一格，蛇行），編號重新給
  const CELL = 250;
  const nodes = [...new Set(edges.flatMap((e) => [e.list[0], e.list[e.list.length - 1]]))];
  const order = (id) => {
    const j = Math.floor(Z[id] / CELL);
    const x = X[id] + 200000;
    return (j + 2000) * 1e6 + (j % 2 ? 4e5 - x : x);
  };
  nodes.sort((a, b) => order(a) - order(b));
  const index = new Map(nodes.map((id, k) => [id, k]));
  // 路名：常用的編號小
  const count = new Map();
  for (const e of edges) count.set(e.name, (count.get(e.name) ?? 0) + 1);
  const nameText = [...names.keys()];
  const used = [0, ...[...count.keys()].filter((k) => k !== 0).sort((a, b) => count.get(b) - count.get(a))];
  const nameIndex = new Map(used.map((id, k) => [id, k]));

  // 7) 寫檔
  const bytes = [];
  const varint = (v) => {
    while (v > 127) {
      bytes.push((v & 127) | 128);
      v = Math.floor(v / 128);
    }
    bytes.push(v);
  };
  const signed = (v) => varint(v < 0 ? -v * 2 - 1 : v * 2);
  const q = (v) => Math.round(v / UNIT);
  let px = 0;
  let pz = 0;
  for (const id of nodes) {
    const x = q(X[id]);
    const z = q(Z[id]);
    signed(x - px);
    signed(z - pz);
    px = x;
    pz = z;
  }
  const list = edges.map((e) => {
    let l = e.list;
    // 編號小的在前面（單行道的方向不能換）
    if (!(e.info & FLAG.oneway) && index.get(l[0]) > index.get(l[l.length - 1])) l = l.slice().reverse();
    return { ...e, list: l, a: index.get(l[0]), b: index.get(l[l.length - 1]) };
  });
  list.sort((e, f) => e.a - f.a || e.b - f.b);
  let last = 0;
  let points = 0;
  let km = 0;
  for (const e of list) {
    const p = simplify(e.list.flatMap((id) => [X[id], Z[id]]), TOLERANCE);
    km += lengthOf(e.list) / 1000;
    varint(e.a - last);
    signed(e.b - e.a);
    last = e.a;
    bytes.push(e.info);
    varint(nameIndex.get(e.name));
    const n = p.length / 2 - 2;
    varint(n);
    points += n + 2;
    let x = q(p[0]);
    let z = q(p[1]);
    for (let k = 1; k <= n; k++) {
      const nx = q(p[k * 2]);
      const nz = q(p[k * 2 + 1]);
      signed(nx - x);
      signed(nz - z);
      x = nx;
      z = nz;
    }
  }
  const text = Buffer.from(JSON.stringify(used.map((id) => nameText[id])), 'utf8');
  const head = Buffer.alloc(20);
  head.writeUInt32LE(0x3156414e, 0); // 'NAV1'
  head.writeUInt32LE(nodes.length, 4);
  head.writeUInt32LE(list.length, 8);
  head.writeUInt32LE(points, 12);
  head.writeUInt32LE(text.length, 16);
  const raw = Buffer.concat([head, text, Buffer.from(bytes)]);
  const data = gzipSync(raw, { level: 9 });
  const stats = { roads: ways.length, before, nodes: nodes.length, edges: list.length, points, names: used.length, km: Math.round(km), raw: raw.length, gzip: data.length };
  log(`導航路網：${stats.nodes} 個路口、${stats.edges} 段路、${stats.km} 公里（${(data.length / 1e6).toFixed(1)} MB）`);
  return { data, stats };
}

/** Douglas-Peucker 簡化（扁平陣列 [x, z, …]） */
function simplify(p, tolerance) {
  const n = p.length / 2;
  if (n <= 2) return p;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const t2 = tolerance * tolerance;
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = p[a * 2];
    const az = p[a * 2 + 1];
    const dx = p[b * 2] - ax;
    const dz = p[b * 2 + 1] - az;
    const len2 = dx * dx + dz * dz;
    let worst = -1;
    let worstD = t2;
    for (let k = a + 1; k < b; k++) {
      const ex = p[k * 2] - ax;
      const ez = p[k * 2 + 1] - az;
      const t = len2 > 0 ? Math.max(0, Math.min(1, (ex * dx + ez * dz) / len2)) : 0;
      const d = (ex - dx * t) ** 2 + (ez - dz * t) ** 2;
      if (d > worstD) {
        worstD = d;
        worst = k;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out = [];
  for (let k = 0; k < n; k++) if (keep[k]) out.push(p[k * 2], p[k * 2 + 1]);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , input, output] = process.argv;
  const t0 = Date.now();
  const { data, stats } = await buildNav({
    async *roads() {
      const rl = createInterface({ input: createReadStream(input), crlfDelay: Infinity });
      for await (const line of rl) if (line) yield JSON.parse(line);
    },
    log: console.log,
  });
  writeFileSync(output, data);
  console.log(stats, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
