// 檢查用：橋、匝道、隧道的端點和接在一起的路，高度有沒有對上（沒對上就是一面牆，車子過不去）。
// node tools/north/cliffs.mjs [資料夾] [差多少公尺才算] [印幾個] [1 = 也列出大路的斷頭]
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { makeSampler } from '../../src/world/region/regionHeights.js';
import { parseTile } from '../../src/world/region/tileFormat.js';

const dir = (process.argv[2] ?? 'public/data/north').replace(/\/$/, '');
const MIN = Number(process.argv[3] ?? 1);
const SHOW = Number(process.argv[4] ?? 40);
const RANK = { motorway: 10, trunk: 9, motorway_link: 8, trunk_link: 7, primary: 6, secondary: 5, tertiary: 4 };

const m = JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8'));
const load = (i, j) => {
  const b = readFileSync(`${dir}/t/${i}_${j}.bin`);
  return parseTile(new Uint8Array(b[0] === 0x1f ? gunzipSync(b) : b), m.heightOffset);
};
const keyOf = (x, z) => (Math.round(x * 10) + 2e6) * 4e6 + (Math.round(z * 10) + 2e6);
/** 每一條路：fn(路, 格子左上角 x, z, 地面高度) */
const eachRoad = (fn) => {
  for (let k = 0; k < m.tiles.length; k += 2) {
    const [i, j] = [m.tiles[k], m.tiles[k + 1]];
    const t = load(i, j);
    const ground = makeSampler(t.heights, t.grid, 1000 / (t.grid - 1));
    for (const r of t.roads) if (!r.ghost) fn(r, i * 1000, j * 1000, ground);
  }
};

const ends = new Map(); // 有橋面的路的端點
eachRoad((r, ox, oz) => {
  if (!r.deck) return;
  for (const k of [0, r.p.length - 2]) {
    const [x, z] = [ox + r.p[k], oz + r.p[k + 1]];
    if (!ends.has(keyOf(x, z))) ends.set(keyOf(x, z), { x, z, list: [] });
  }
});
eachRoad((r, ox, oz, ground) => {
  for (let k = 0; k < r.p.length; k += 2) {
    const e = ends.get(keyOf(ox + r.p[k], oz + r.p[k + 1]));
    e?.list.push({ h: r.deck ? r.deck[k / 2] : ground(r.p[k], r.p[k + 1]), kind: m.roadClasses[r.cls], deck: Boolean(r.deck), layer: r.layer });
  }
});

const rankOf = (q) => RANK[q.kind] ?? 0;
const out = [];
for (const e of ends.values()) {
  if (e.list.length < 2) continue;
  e.list.sort((a, b) => a.h - b.h);
  const [low, high] = [e.list[0], e.list[e.list.length - 1]];
  if (high.h - low.h >= MIN) out.push({ ...e, low, high, rank: Math.max(rankOf(low), rankOf(high)) * 100 + Math.min(rankOf(low), rankOf(high)) });
}
out.sort((a, b) => b.rank - a.rank || b.high.h - b.low.h - (a.high.h - a.low.h));
const name = (q) => `${q.kind}${q.deck ? `（層 ${q.layer}）` : '（地面）'} ${q.h.toFixed(1)}`;
console.log(`有橋面的端點 ${ends.size} 個，高度差 ${MIN} 公尺以上 ${out.length} 個（大路 ${out.filter((o) => o.rank >= 400).length} 個）`);
for (const o of out.slice(0, SHOW)) console.log(`${Math.round(o.x)},${Math.round(o.z)}: 差 ${(o.high.h - o.low.h).toFixed(1)}  ${name(o.high)} / ${name(o.low)}  接 ${o.list.length} 條`);
if (process.argv[5]) {
  const lone = [...ends.values()].filter((e) => e.list.length === 1 && rankOf(e.list[0]) >= 4);
  console.log(`大路的斷頭 ${lone.length} 個`);
  for (const e of lone) console.log(`${Math.round(e.x)},${Math.round(e.z)}: ${name(e.list[0])}`);
}
