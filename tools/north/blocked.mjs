// [北台灣] 檢查 NPC 的車道、路口的轉彎有沒有被牆（護欄、橋墩、房子）擋住：車子開到那裡會卡住，後面整排塞住。
// 用的是和遊戲同一套程式（regionWorker.js 的牆、streetBuild.js 的車道），整個北台灣大約 5 ～ 10 分鐘。
//   node --max-old-space-size=1500 tools/north/blocked.mjs public/data/north 報告.json [幾個執行緒] [x0,z0,x1,z1 只看這個範圍（公尺）]
import { readFileSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';

const BLOCK = 5; // 一次做 5 × 5 格
const HALF = 0.85; // 車子的一半寬（公尺）
const STEP = 1.5; // 每幾公尺看一次
const UTURN = 2.4;

const flat = (b) => (b[0] === 0x1f ? gunzipSync(b) : b);
const bytesOf = (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

if (isMainThread) await main();
else await work();

async function main() {
  const [, , dir, report, count = '3', range] = process.argv;
  const t0 = Date.now();
  const man = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'));
  const box = range?.split(',').map(Number);
  const blocks = new Map();
  for (let k = 0; k < man.tiles.length; k += 2) {
    const [i, j] = [man.tiles[k], man.tiles[k + 1]];
    if (box && ((i + 1) * man.tile < box[0] || (j + 1) * man.tile < box[1] || i * man.tile > box[2] || j * man.tile > box[3])) continue;
    const key = `${Math.floor(i / BLOCK)},${Math.floor(j / BLOCK)}`;
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push([i, j]);
  }
  const jobs = [...blocks.values()].sort((a, b) => b.length - a.length);
  const total = jobs.reduce((n, b) => n + b.length, 0);
  const spots = [];
  const errors = [];
  const sum = { tiles: 0, lanes: 0, turns: 0, km: 0 };
  const shut = { lanes: 0, turns: 0, ai: 0, core: 0 };
  const closed = [];
  await Promise.all(
    Array.from({ length: Number(count) }, () => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { dir }, resourceLimits: { maxOldGenerationSizeMb: 700 } });
      const send = () => (jobs.length ? worker.postMessage(jobs.shift()) : worker.terminate().then(resolve));
      worker.on('error', reject);
      worker.on('message', (m) => {
        spots.push(...m.spots);
        errors.push(...m.errors);
        closed.push(...m.closed);
        for (const k of Object.keys(shut)) shut[k] += m.shut[k];
        for (const k of Object.keys(sum)) sum[k] += m[k];
        if (Math.floor(sum.tiles / 1000) !== Math.floor((sum.tiles - m.tiles) / 1000)) console.log(`${sum.tiles} / ${total} 格，${((Date.now() - t0) / 1000).toFixed(0)} 秒，${spots.length} 個`);
        send();
      });
      send();
    })),
  );
  spots.sort((a, b) => b.rank - a.rank || b.metres - a.metres);
  closed.sort((a, b) => b.rank - a.rank || b.length - a.length);
  writeFileSync(report, JSON.stringify({ sum, shut, closed, spots, errors }));
  const by = {};
  for (const s of spots) {
    const k = `${s.what} ${s.deck ? '橋上' : '地面'} ${s.by.replace(/[\d.×]+/g, '')} ${s.kind}`;
    by[k] = (by[k] ?? 0) + 1;
  }
  console.log('有牆擋住、NPC 不走的：車道', shut.lanes, '路口路線', shut.turns, '；NPC 的車道', shut.ai, '其中走得通', shut.core, '；整個方向都不能走', closed.length, closed.slice(0, 12).map((c) => `${c.kind}${c.deck ? '(橋)' : ''} ${c.x},${c.z} ${c.length}m`).join('；'));
  console.log(sum, `被擋住 ${spots.length} 個、錯誤 ${errors.length}，${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
  console.log(Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join('\n'));
  if (errors.length) console.log(errors.slice(0, 3).join('\n'));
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
  const cfg = { ...man, xinyi: null, signals: { green: 14, greenMain: 26, yellow: 3, allRed: 2 } };
  const maker = await wallMaker(dir, man);

  parentPort.on('message', async (block) => {
    const out = { tiles: block.length, lanes: 0, turns: 0, km: 0, spots: [], errors: [], closed: [], shut: { lanes: 0, turns: 0, ai: 0, core: 0 } };
    maker.forget();
    const streets = new Map();
    const street = (i, j) => {
      const key = `${i},${j}`;
      if (!streets.has(key)) streets.set(key, have.has(key) ? prepareStreetTile(bytesOf(flat(readFileSync(`${dir}/t/${i}_${j}.bin`))), i, j, cfg, points) : null);
      return streets.get(key);
    };
    for (const [i, j] of block) {
      if (maker.touchesCore(i, j)) continue; // 信義區的地形在別的檔案裡
      try {
        const window = new Map();
        for (let dj = -1; dj <= 1; dj++) {
          for (let di = -1; di <= 1; di++) {
            const t = street(i + di, j + dj);
            if (t) window.set(`${i + di},${j + dj}`, t);
          }
        }
        cfg.inspect = (q) => look(q, i, j, out);
        buildStreets({ i, j, tiles: window, cfg, points, walls: await maker.walls(i, j), doors: false });
      } catch (error) {
        out.errors.push(`${i},${j} ${error.stack}`);
      }
    }
    parentPort.postMessage(out);
  });

  /** 沿著折線看有沒有牆：回傳擋住幾公尺、第一個位置 */
  function scan(count, at, wallIndex, height) {
    const spans = [];
    let hit = 0;
    let where = null;
    for (let k = 0; k < count; k++) {
      const p = at(k);
      wallIndex.spans(p.x, p.z, p.tx, p.tz, () => height(p.x, p.z), spans);
      let bad = false;
      for (let q = 0; q < spans.length; q += 2) if (spans[q] < HALF && spans[q + 1] > -HALF) bad = true;
      if (!bad) continue;
      hit += STEP;
      where ??= { x: p.x, z: p.z, by: blocker(wallIndex.boxes, p, height(p.x, p.z)) };
    }
    return { hit, where };
  }

  /** 擋住的是什麼：看方塊的大小（護欄和引道的側面厚 0.28、房子的牆、橋墩、其他） */
  function blocker(boxes, p, h) {
    let best = Infinity;
    let what = '?';
    for (let k = 0; k < boxes.length; k += 7) {
      if (boxes[k + 6] < h + 0.45 || boxes[k + 5] > h + 1.5) continue;
      const dx = p.x - boxes[k];
      const dz = p.z - boxes[k + 1];
      if (Math.abs(dx) > boxes[k + 2] + 4 || Math.abs(dz) > boxes[k + 2] + 4) continue;
      const c = Math.cos(boxes[k + 4]);
      const s = Math.sin(boxes[k + 4]);
      const d = Math.hypot(Math.max(0, Math.abs(dx * c + dz * s) - boxes[k + 2]), Math.max(0, Math.abs(dz * c - dx * s) - boxes[k + 3]));
      if (d >= best) continue;
      best = d;
      const w = boxes[k + 3];
      what = w < 0.15 ? '護欄' : w < 0.21 ? '橋台' : w < 0.3 ? '房子' : '橋墩';
      what += `${w.toFixed(2)}×${boxes[k + 2].toFixed(1)}`;
    }
    return what;
  }

  function look({ network, shifted, wallIndex, heightOf, shut }, i, j, out) {
    if (!wallIndex) return;
    if (shut) for (const k of ['lanes', 'turns']) out.shut[k] += shut[k];
    for (const lane of network.lanes) {
      if (!lane.edge.mine) continue;
      out.shut.ai += lane.ai ? 1 : 0;
      out.shut.core += lane.core ? 1 : 0;
      if (lane.blocked && !lane.ai && lane.siblings.every((l) => l.blocked) && lane.k === 0) {
        const p = lane.line.at(lane.length / 2);
        out.closed.push({ x: Math.round(p.x + i * man.tile), z: Math.round(p.z + j * man.tile), kind: lane.edge.kind, rank: lane.rank, length: Math.round(lane.length), deck: Boolean(lane.edge.raised) });
      }
    }
    const p = { x: 0, z: 0, tx: 1, tz: 0 };
    const add = (what, lane, r, extra = {}) => {
      const e = lane.edge;
      out.spots.push({ what, by: r.where.by, x: Math.round((r.where.x + i * man.tile) * 10) / 10, z: Math.round((r.where.z + j * man.tile) * 10) / 10, metres: r.hit, kind: e.kind, rank: e.rank ?? lane.rank, deck: Boolean(e.raised), k: `${lane.k}/${lane.count}`, y: Math.round(heightOf(lane, r.where.x, r.where.z) * 10) / 10, ...extra });
    };
    const lineOf = (lane) => {
      const s = shifted.get(lane);
      if (!s) return lane.line;
      return { x: s.x, z: s.z, count: s.x.length };
    };
    const walk = (line) => {
      const list = [];
      for (let k = 0; k + 1 < line.count; k++) {
        const dx = line.x[k + 1] - line.x[k];
        const dz = line.z[k + 1] - line.z[k];
        const len = Math.hypot(dx, dz);
        if (len < 0.01) continue;
        for (let s = 0; s < len; s += STEP) list.push({ x: line.x[k] + (dx * s) / len, z: line.z[k] + (dz * s) / len, tx: dx / len, tz: dz / len });
      }
      return list;
    };
    const path = { x: [], z: [], count: 0, s: [], length: 0 };
    for (const lane of network.lanes) {
      if (!lane.ai || !lane.core || lane.blocked || !lane.edge.mine) continue;
      out.lanes++;
      out.km += lane.length / 1000;
      const list = walk(lineOf(lane));
      const r = scan(list.length, (k) => list[k], wallIndex, (x, z) => heightOf(lane, x, z));
      if (r.hit) add('車道', lane, r);
      // 路口：直走、轉彎的路線
      const node = lane.to;
      for (const group of node?.exitGroups ?? []) {
        const first = group[0];
        if (first.edge === lane.edge || !first.ai || (lane.core && !first.core)) continue;
        const angle = Math.atan2(lane.tx1 * first.tz0 - lane.tz1 * first.tx0, lane.tx1 * first.tx0 + lane.tz1 * first.tz0);
        if (Math.abs(angle) > UTURN) continue;
        const next = network.straightExit(lane, first) ?? group[Math.min(group.length - 1, angle > 0 ? group.length - 1 : lane.k)];
        if (lane.count > 1 && ((angle > 0.6 && lane.k < lane.count - 1) || (angle < -0.6 && lane.k > 0))) continue; // 內側車道不右轉、外側不左轉
        if (lane.walled?.has(next.index)) continue;
        out.turns++;
        // 路口裡的路線：從車道的尾巴到下一條車道的頭（用挪過的位置）
        const a = lineOf(lane);
        const b = lineOf(next);
        const ax = a.x[a.count - 1];
        const az = a.z[a.count - 1];
        const bx = b.x[0];
        const bz = b.z[0];
        const d = Math.hypot(bx - ax, bz - az);
        if (d < 1) continue;
        const h = d * 0.4;
        const n = Math.max(2, Math.ceil(d / STEP));
        const at = (k) => {
          const t = k / n;
          const u = 1 - t;
          const c1x = ax + lane.tx1 * h;
          const c1z = az + lane.tz1 * h;
          const c2x = bx - next.tx0 * h;
          const c2z = bz - next.tz0 * h;
          p.x = u * u * u * ax + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * bx;
          p.z = u * u * u * az + 3 * u * u * t * c1z + 3 * u * t * t * c2z + t * t * t * bz;
          const dx = u * u * (c1x - ax) + 2 * u * t * (c2x - c1x) + t * t * (bx - c2x);
          const dz = u * u * (c1z - az) + 2 * u * t * (c2z - c1z) + t * t * (bz - c2z);
          const l = Math.hypot(dx, dz) || 1;
          p.tx = dx / l;
          p.tz = dz / l;
          return { ...p };
        };
        const ha = heightOf(lane, ax, az);
        const hb = heightOf(next, bx, bz);
        const r2 = scan(n + 1, at, wallIndex, (x, z) => {
          const t = Math.hypot(x - ax, z - az) / (Math.hypot(x - ax, z - az) + Math.hypot(x - bx, z - bz) || 1);
          return ha + (hb - ha) * t;
        });
        if (r2.hit) add(Math.abs(angle) < 0.6 ? '直走' : '轉彎', lane, r2, { to: next.edge.kind, angle: Math.round(angle * 57), d: Math.round(d) });
      }
    }
    void path;
  }
}
