// [北台灣導航] 檢查整個北台灣的每一條路：遊戲裡那段路上有沒有 NPC、自動駕駛可以開的車道，結果寫回 nav.bin（NAV_DRIVE）。
// 用的是和遊戲同一套程式（buildStreets；牆也是遊戲的背景執行緒算的，見 headless.mjs），
// 所以房子、護欄、橋墩擋住、被分隔島蓋住、沒有名字的服務道路…都算得出來。
//   node --max-old-space-size=2000 tools/north/drivable.mjs public/data/north [報告.json] [幾個執行緒]
// 要先跑完 build-tiles.mjs。整個北台灣大約 3 ～ 5 分鐘。
import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { gunzipSync, gzipSync } from 'node:zlib';
import { decodeNav, NAV_DRIVE } from '../../src/world/region/navFormat.js';

const STEP = 8; // 導航的路每幾公尺看一次
const REACH = 6.5; // 車道離路的中心這麼近以內就算同一條路（公尺）
const END = 24; // 離路口這麼近的不看（路口裡沒有車道）
const GAP = 22; // 連續這麼長都是 NPC 不開的車道：過不去
const EMPTY = 80; // 中間連續這麼長完全沒有車道：過不去（短的是大路口）
const BLOCK = 6; // 一次做 6 × 6 格
// 每個取樣點的紀錄：有沒有 NPC 會開的車道（往前、往後）、有沒有 NPC 不開的車道、為什麼不開
const BIT = { ai: 1, aiBack: 2, off: 4, offBack: 8, wall: 16, bus: 32, service: 64, walk: 128 };

const flat = (b) => (b[0] === 0x1f ? gunzipSync(b) : b);
const bytesOf = (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);

if (isMainThread) await main();
else await work();

async function main() {
  const [, , dir, report] = process.argv;
  const t0 = Date.now();
  const man = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'));
  const raw = bytesOf(flat(readFileSync(`${dir}/${man.nav.file}`)));
  const net = decodeNav(raw);
  const E = net.ea.length;

  // 1) 取樣：照格子排好
  const tileOf = (x, z) => (Math.floor(x / man.tile) + 500) * 1000 + Math.floor(z / man.tile) + 500;
  const count = new Int32Array(1e6 + 1);
  const first = new Int32Array(E + 1); // 每一段的第一個取樣點（照路段的順序）
  let total = 0;
  const each = (e, fn) => {
    const n = Math.max(1, Math.round(net.len[e] / STEP));
    let k = net.start[e];
    let s = 0;
    let d = Math.hypot(net.px[k + 1] - net.px[k], net.pz[k + 1] - net.pz[k]);
    for (let q = 0; q < n; q++) {
      const at = ((q + 0.5) / n) * net.len[e];
      while (s + d < at && k + 2 < net.start[e + 1]) {
        s += d;
        k++;
        d = Math.hypot(net.px[k + 1] - net.px[k], net.pz[k + 1] - net.pz[k]);
      }
      const t = Math.min(1, (at - s) / (d || 1));
      const dx = net.px[k + 1] - net.px[k];
      const dz = net.pz[k + 1] - net.pz[k];
      fn(net.px[k] + dx * t, net.pz[k] + dz * t, dx / (d || 1), dz / (d || 1));
    }
    return n;
  };
  for (let e = 0; e < E; e++) {
    first[e] = total;
    total += each(e, (x, z) => count[tileOf(x, z) + 1]++);
  }
  first[E] = total;
  for (let k = 0; k < 1e6; k++) count[k + 1] += count[k];
  const share = (Type, n) => new Type(new SharedArrayBuffer(n * Type.BYTES_PER_ELEMENT));
  const samples = { raised: share(Uint8Array, total), start: share(Int32Array, 1e6 + 1), x: share(Float32Array, total), z: share(Float32Array, total), tx: share(Int8Array, total), tz: share(Int8Array, total), cover: share(Uint8Array, total) };
  samples.start.set(count);
  const next = count.slice();
  const place = new Int32Array(total); // 路段的第幾個取樣點 → 排好以後在哪裡
  for (let e = 0; e < E; e++) {
    let q = first[e];
    each(e, (x, z, tx, tz) => {
      const p = next[tileOf(x, z)]++;
      samples.x[p] = x;
      samples.z[p] = z;
      samples.tx[p] = Math.round(tx * 127);
      samples.tz[p] = Math.round(tz * 127);
      samples.raised[p] = net.info[e] & 96 ? 1 : 0;
      place[q++] = p;
    });
  }

  // 2) 分給幾個執行緒做
  const blocks = new Map();
  for (let k = 0; k < man.tiles.length; k += 2) {
    const key = `${Math.floor(man.tiles[k] / BLOCK)},${Math.floor(man.tiles[k + 1] / BLOCK)}`;
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push([man.tiles[k], man.tiles[k + 1]]);
  }
  const jobs = [...blocks.values()].sort((a, b) => b.length - a.length);
  const lanes = [];
  const errors = [];
  let done = 0;
  const threads = Number(process.argv[4]) || Math.max(1, Math.min(6, availableParallelism() - 2));
  await Promise.all(
    Array.from({ length: threads }, () => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { dir, samples }, resourceLimits: { maxOldGenerationSizeMb: 900 } });
      const send = () => (jobs.length ? worker.postMessage(jobs.shift()) : worker.terminate().then(resolve));
      worker.on('error', reject);
      worker.on('message', (m) => {
        lanes.push(...m.lanes);
        errors.push(...m.errors);
        done += m.tiles;
        if (Math.floor(done / 1000) !== Math.floor((done - m.tiles) / 1000)) console.log(`${done} / ${man.tiles.length / 2} 格，${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
        send();
      });
      send();
    })),
  );

  // 3) 每一段路：中間有一段沒有車道就是過不去
  const drive = new Uint8Array(E);
  const c = man.core;
  const inCore = (x, z) => x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ;
  const stats = { edges: E, noForward: 0, noBack: 0, wall: 0, km: 0, badKm: 0, wallKm: 0 };
  const list = [];
  for (let e = 0; e < E; e++) {
    const n = first[e + 1] - first[e];
    const step = net.len[e] / n;
    const oneway = (net.info[e] & 16) !== 0;
    const kind = net.info[e] & 15;
    let flags = 0;
    let why = 0;
    let where = -1;
    for (const [ai, shut, flag] of oneway ? [[BIT.ai, BIT.off, NAV_DRIVE.noForward]] : [[BIT.ai, BIT.off, NAV_DRIVE.noForward], [BIT.aiBack, BIT.offBack, NAV_DRIVE.noBack]]) {
      let run = 0;
      let off = 0;
      let bad = 0;
      for (let q = 0; q < n; q++) {
        const p = place[first[e] + q];
        const bits = samples.cover[p];
        if (inCore(samples.x[p], samples.z[p])) {
          run = off = 0; // 信義區有自己的路網
          continue;
        }
        const at = (q + 0.5) * step;
        if (bits & ai) {
          run = off = 0;
          continue;
        }
        // 有車道，可是 NPC 不開；或中間連車道都沒有（兩頭是路口，本來就沒有車道）
        if (bits & shut) off += step;
        else if (at < END || at > net.len[e] - END) continue;
        run += step;
        if (off > GAP || run > EMPTY || off > net.len[e] * 0.6) {
          bad = 1;
          why |= bits & (BIT.wall | BIT.bus | BIT.service | BIT.walk);
          if (where < 0) where = p;
        }
      }
      if (bad) flags |= flag;
    }
    if (oneway) flags |= NAV_DRIVE.noBack;
    if (why & BIT.wall) flags |= NAV_DRIVE.wall;
    drive[e] = flags;
    const km = net.len[e] / 1000;
    stats.km += km;
    if (flags & NAV_DRIVE.noForward) stats.noForward++;
    if (flags & NAV_DRIVE.noBack && !oneway) stats.noBack++;
    if (flags & NAV_DRIVE.wall) {
      stats.wall++;
      stats.wallKm += km;
    }
    if (flags & NAV_DRIVE.noForward || (!oneway && flags & NAV_DRIVE.noBack)) {
      stats.badKm += km;
      if (kind !== 8 && kind !== 7) list.push({ e, kind, len: Math.round(net.len[e]), flags, why, oneway, bridge: Boolean(net.info[e] & 32), tunnel: Boolean(net.info[e] & 64), closed: Boolean(net.info[e] & 128), x: Math.round(samples.x[where]), z: Math.round(samples.z[where]) });
    }
  }

  // 4) 寫回去：接在最後面，一段路一個位元組
  const size = raw.length - (raw.length > net.end ? raw.length - net.end : 0);
  writeFileSync(`${dir}/${man.nav.file}`, gzipSync(Buffer.concat([raw.subarray(0, size), drive]), { level: 9 }));
  console.log(stats, `錯誤 ${errors.length}`, `${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
  for (const e of errors.slice(0, 5)) console.log(e);
  if (report) writeFileSync(report, JSON.stringify({ stats, errors, list, lanes }));
}

async function work() {
  const { dir, samples } = workerData;
  const { buildStreets } = await import('../../src/world/region/streetBuild.js');
  const { prepareStreetTile } = await import('../../src/world/region/streetTile.js');
  const { readStreetPoints } = await import('../../src/world/region/streetWindow.js');
  const { wallMaker } = await import('./headless.mjs');
  const man = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'));
  const have = new Set();
  for (let k = 0; k < man.tiles.length; k += 2) have.add(`${man.tiles[k]},${man.tiles[k + 1]}`);
  const points = readStreetPoints(bytesOf(flat(readFileSync(`${dir}/${man.street.file}`))));
  const cfg = { ...man, xinyi: null, signals: { green: 14, greenMain: 26, yellow: 3, allRed: 2 }, explain: true };
  const { start, x: X, z: Z, tx: TX, tz: TZ, raised, cover } = samples;
  const CELL = 16;
  const maker = await wallMaker(dir, man);
  parentPort.on('message', async (block) => {
    maker.forget();
    const tiles = new Map(); // 這一塊用到的格子
    const tile = (i, j) => {
      const key = `${i},${j}`;
      if (!tiles.has(key)) tiles.set(key, have.has(key) ? prepareStreetTile(bytesOf(flat(readFileSync(`${dir}/t/${key.replace(',', '_')}.bin`))), i, j, cfg, points) : null);
      return tiles.get(key);
    };
    const lanes = [];
    const errors = [];
    for (const [i, j] of block) {
      const window = new Map();
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const t = tile(i + di, j + dj);
          if (t) window.set(`${i + di},${j + dj}`, t);
        }
      }
      let result;
      try {
        ({ result } = buildStreets({ i, j, tiles: window, cfg, points, walls: await maker.walls(i, j), doors: false }));
      } catch (error) {
        errors.push(`${i},${j} ${error.stack}`);
        continue;
      }
      // 附近的取樣點
      const grid = new Map();
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const key = (i + di + 500) * 1000 + j + dj + 500;
          for (let p = start[key]; p < start[key + 1]; p++) {
            const c = Math.floor(X[p] / CELL) * 1e5 + Math.floor(Z[p] / CELL);
            const l = grid.get(c);
            if (l) l.push(p);
            else grid.set(c, [p]);
          }
        }
      }
      const { lanes: L } = result;
      const ox = i * man.tile;
      const oz = j * man.tile;
      for (let n = 0; n < L.count; n++) {
        const m = n * 8;
        const flags = L.meta[m + 4];
        const k = L.meta[m + 2];
        const ai = (flags & 1) !== 0;
        const why = ai ? 0 : L.why?.[n] ?? 0;
        // 雙向的路看最靠中間的車道，單行道每一條都看
        if (k > 0 && !(flags & 16)) continue;
        const reach = REACH + (flags & 16 ? L.num[n * 4] * (L.meta[m + 3] - 1) * 0.5 : 0);
        for (let q = L.start[n]; q + 1 < L.start[n + 1]; q++) {
          const ax = L.points[q * 2] + ox;
          const az = L.points[q * 2 + 1] + oz;
          const dx = L.points[q * 2 + 2] + ox - ax;
          const dz = L.points[q * 2 + 3] + oz - az;
          const l = Math.hypot(dx, dz);
          if (l < 0.01) continue;
          const tx = dx / l;
          const tz = dz / l;
          for (let cx = Math.floor((Math.min(ax, ax + dx) - reach) / CELL); cx <= Math.floor((Math.max(ax, ax + dx) + reach) / CELL); cx++) {
            for (let cz = Math.floor((Math.min(az, az + dz) - reach) / CELL); cz <= Math.floor((Math.max(az, az + dz) + reach) / CELL); cz++) {
              for (const p of grid.get(cx * 1e5 + cz) ?? []) {
                const ex = X[p] - ax;
                const ez = Z[p] - az;
                const s = ex * tx + ez * tz;
                if (s < -3 || s > l + 3 || Math.abs(ez * tx - ex * tz) > reach) continue;
                const dot = (TX[p] * tx + TZ[p] * tz) / 127;
                if (Math.abs(dot) < 0.8) continue;
                if (!ai && raised[p] !== (flags & 8 ? 1 : 0)) continue; // 橋下的小路不算
                const back = dot < 0;
                Atomics.or(cover, p, ai ? (back ? BIT.aiBack : BIT.ai) : (back ? BIT.offBack : BIT.off) | why);
              }
            }
          }
        }
      }
      if (result.stats.edges) lanes.push([i, j, L.count, result.stats.ms.streets + result.stats.ms.traffic + result.stats.ms.pack]);
    }
    parentPort.postMessage({ lanes, errors, tiles: block.length });
  });
}
