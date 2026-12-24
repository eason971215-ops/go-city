// [北台灣] 檢查大馬路有沒有斷掉：照遊戲的做法產生車道，看每一條的終點有沒有車道可以接下去（NPC、自動駕駛會卡在那裡）。
//   node --max-old-space-size=1500 tools/north/ends.mjs public/data/north [幾個執行緒] [最多印幾個] [只看哪裡 x0,z0,x1,z1]
// 印出來的分兩種：「沒有路」＝完全沒有下一段；「只剩匝道」＝國道、快速道路的主線走到這裡只能下匝道。
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';
import { decodeNav } from '../../src/world/region/navFormat.js';
import { NAV_CLASSES } from './nav.mjs';

const BLOCK = 4; // 一次做 4 × 4 格
const MAIN = { motorway: 9, trunk: 8, motorway_link: 7, trunk_link: 6, primary: 5, primary_link: 4, secondary: 3, secondary_link: 2 };
const flat = (b) => (b[0] === 0x1f ? gunzipSync(b) : b);
const bytesOf = (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

if (isMainThread) await main();
else await work();

async function main() {
  const dir = process.argv[2];
  const threads = Number(process.argv[3]) || Math.max(1, Math.min(6, availableParallelism() - 2));
  const most = Number(process.argv[4]) || 60;
  const [bx0, bz0, bx1, bz1] = process.argv[5]?.split(',').map(Number) ?? [-1e9, -1e9, 1e9, 1e9];
  const t0 = Date.now();
  const man = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'));
  const have = new Set();
  for (let k = 0; k < man.tiles.length; k += 2) have.add(`${man.tiles[k]},${man.tiles[k + 1]}`);
  const net = decodeNav(bytesOf(flat(readFileSync(`${dir}/${man.nav.file}`))));
  // 有大馬路經過的格子
  const main = new Set();
  const { ea, info, px, pz, start } = net;
  for (let e = 0; e < ea.length; e++) {
    if (!(MAIN[NAV_CLASSES[info[e] & 15]] > 3)) continue;
    for (let p = start[e]; p < start[e + 1]; p++) if (px[p] > bx0 && px[p] < bx1 && pz[p] > bz0 && pz[p] < bz1) main.add(`${Math.floor(px[p] / man.tile)},${Math.floor(pz[p] / man.tile)}`);
  }
  const nodes = new Map(); // 路口編號 → { in: [], out: [], open }
  const done = new Set();
  const run = async (tiles) => {
    const blocks = new Map();
    for (const key of tiles) {
      if (!have.has(key) || done.has(key)) continue;
      done.add(key);
      const [i, j] = key.split(',').map(Number);
      const b = `${Math.floor(i / BLOCK)},${Math.floor(j / BLOCK)}`;
      if (!blocks.has(b)) blocks.set(b, []);
      blocks.get(b).push([i, j]);
    }
    const jobs = [...blocks.values()].sort((a, b) => b.length - a.length);
    await Promise.all(Array.from({ length: Math.min(threads, jobs.length) }, () => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { dir }, resourceLimits: { maxOldGenerationSizeMb: 900 } });
      const send = () => (jobs.length ? worker.postMessage(jobs.shift()) : worker.terminate().then(resolve));
      worker.on('error', reject);
      worker.on('message', (list) => {
        for (const l of list) {
          for (const [key, open, into] of [[l.to, l.toOpen, true], [l.from, l.fromOpen, false]]) {
            let n = nodes.get(key);
            if (!n) nodes.set(key, (n = { in: [], out: [], open: false }));
            n.open ||= open;
            (into ? n.in : n.out).push(l);
          }
        }
        send();
      });
      send();
    })));
  };
  const c = man.core;
  const edge = (x, z) => {
    const nearCore = x > c.minX - 40 && x < c.maxX + 40 && z > c.minZ - 40 && z < c.maxZ + 40;
    const b = man.bounds;
    return nearCore || x < b.minX - 600 || x > b.maxX + 600 || z < b.minZ - 600 || z > b.maxZ + 600;
  };
  const around = (x, z) => [[0, 0], [60, 0], [-60, 0], [0, 60], [0, -60]].map(([dx, dz]) => `${Math.floor((x + dx) / man.tile)},${Math.floor((z + dz) / man.tile)}`);
  const look = (all = false) => {
    const out = [];
    for (const n of nodes.values()) {
      if (n.open) continue;
      for (const l of n.in) {
        if (!l.ai || !MAIN[l.kind] || edge(l.x1, l.z1) || !(l.x1 > bx0 && l.x1 < bx1 && l.z1 > bz0 && l.z1 < bz1)) continue;
        if (!all && around(l.x1, l.z1).some((t) => have.has(t) && !done.has(t))) continue; // 隔壁那一格沒有做：不知道有沒有接上
        const ahead = l.kind === 'motorway' || l.kind === 'trunk' ? 0 : -0.75; // 一般的路可以轉彎，國道要往前
        const on = n.out.filter((o) => o.edge !== l.edge && l.tx1 * o.tx0 + l.tz1 * o.tz0 > ahead);
        const open = on.filter((o) => o.ai);
        if (!open.length) out.push({ why: on.length ? '被擋住' : '沒有路', l, on });
        else if ((l.kind === 'motorway' || l.kind === 'trunk') && l.raised && !open.some((o) => o.kind === l.kind || o.kind === 'motorway' || o.kind === 'trunk')) out.push({ why: '只剩匝道', l, on: open });
      }
    }
    return out;
  };
  await run(main);
  // 斷在格子邊界附近的：隔壁那一格可能還沒做
  const more = new Set();
  for (const { l } of look(true)) for (const t of around(l.x1, l.z1)) more.add(t);
  await run(more);
  const list = look().sort((a, b) => MAIN[b.l.kind] - MAIN[a.l.kind] || b.l.len - a.l.len);
  const count = {};
  for (const { why, l } of list) count[`${l.kind} ${why}`] = (count[`${l.kind} ${why}`] ?? 0) + 1;
  console.log(`${done.size} 格、${nodes.size} 個路口，${((Date.now() - t0) / 1000).toFixed(0)} 秒`, count);
  for (const { why, l, on } of list.slice(0, most)) console.log(`${l.x1.toFixed(0)},${l.z1.toFixed(0)} ${l.kind}${l.raised ? '（高架）' : ''} ${l.name} 長${l.len.toFixed(0)} ${why}`, on.length ? on.map((o) => `${o.kind}${o.ai ? '' : '✗' + o.why}`).join(' ') : '');
}

async function work() {
  const { dir } = workerData;
  const { buildStreets } = await import('../../src/world/region/streetBuild.js');
  const { prepareStreetTile } = await import('../../src/world/region/streetTile.js');
  const { readStreetPoints } = await import('../../src/world/region/streetWindow.js');
  const { wallMaker } = await import('./headless.mjs');
  const man = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'));
  const have = new Set();
  for (let k = 0; k < man.tiles.length; k += 2) have.add(`${man.tiles[k]},${man.tiles[k + 1]}`);
  const points = readStreetPoints(bytesOf(flat(readFileSync(`${dir}/${man.street.file}`))));
  const cfg = { ...man, xinyi: null, signals: { green: 14, greenMain: 26, yellow: 3, allRed: 2 }, explain: true };
  const maker = await wallMaker(dir, man);
  parentPort.on('message', async (block) => {
    maker.forget();
    const tiles = new Map();
    const tile = (i, j) => {
      const key = `${i},${j}`;
      if (!tiles.has(key)) tiles.set(key, have.has(key) ? prepareStreetTile(bytesOf(flat(readFileSync(`${dir}/t/${key.replace(',', '_')}.bin`))), i, j, cfg, points) : null);
      return tiles.get(key);
    };
    const out = [];
    for (const [i, j] of block) {
      const window = new Map();
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const t = tile(i + di, j + dj);
          if (t) window.set(`${i + di},${j + dj}`, t);
        }
      }
      const { result } = buildStreets({ i, j, tiles: window, cfg, points, walls: await maker.walls(i, j), doors: false });
      const { lanes: L, nodes: N } = result;
      const ox = i * man.tile;
      const oz = j * man.tile;
      const P = L.points;
      for (let n = 0; n < L.count; n++) {
        const m = n * 8;
        const [from, to, , , flags, , edge] = L.meta.subarray(m, m + 7);
        const a = L.start[n] * 2;
        const b = L.start[n + 1] * 2 - 2;
        let len = 0;
        for (let q = a; q < b; q += 2) len += Math.hypot(P[q + 2] - P[q], P[q + 3] - P[q + 1]);
        const way = (p, q) => {
          const d = Math.hypot(P[q] - P[p], P[q + 1] - P[p + 1]) || 1;
          return [(P[q] - P[p]) / d, (P[q + 1] - P[p + 1]) / d];
        };
        const [tx0, tz0] = way(a, a + 2);
        const [tx1, tz1] = way(b - 2, b);
        out.push({
          edge: `${i},${j},${edge}`,
          kind: L.kinds[n],
          name: '',
          ai: (flags & 1) !== 0,
          raised: (flags & 8) !== 0,
          why: L.why[n],
          from: N.keys[from],
          to: N.keys[to],
          fromOpen: (N.num[from * 6 + 4] & 4) !== 0,
          toOpen: (N.num[to * 6 + 4] & 4) !== 0,
          x1: P[b] + ox,
          z1: P[b + 1] + oz,
          tx0,
          tz0,
          tx1,
          tz1,
          len,
        });
      }
    }
    parentPort.postMessage(out);
  });
}
