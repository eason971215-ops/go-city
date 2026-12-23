// [北台灣] 下載地形高度圖（AWS Terrain Tiles，Terrarium 格式的 PNG：每個像素存一個高度）
//
//   node tools/north/terrain.mjs data/raw-north/terrain
//
// 第 13 層（每個像素約 17 公尺），範圍和 extract.mjs 一樣。已經下載過的跳過（可以中斷後再跑）。
// 資料來源：https://registry.opendata.aws/terrain-tiles/
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const ZOOM = 13;
export const REGION = { south: 24.3, west: 120.85, north: 25.32, east: 122.02 };
const outDir = resolve(process.argv[2] ?? 'data/raw-north/terrain');
const USER_AGENT = 'GO-CITY-game-map-builder/0.3 (offline game prototype)';

export const tileX = (lon, z = ZOOM) => Math.floor(((lon + 180) / 360) * 2 ** z);
export const tileY = (lat, z = ZOOM) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

async function download(url, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
      if (res.status === 404) return null; // 沒有這一塊（海上）
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (error) {
      if (i === tries - 1) throw error;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  return null;
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}`) {
  mkdirSync(outDir, { recursive: true });
  const x0 = tileX(REGION.west);
  const x1 = tileX(REGION.east);
  const y0 = tileY(REGION.north);
  const y1 = tileY(REGION.south);
  const jobs = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) jobs.push({ x, y });
  console.log(`第 ${ZOOM} 層：x ${x0}～${x1}、y ${y0}～${y1}，共 ${jobs.length} 塊`);
  let done = 0;
  let fetched = 0;
  let missing = 0;
  const worker = async () => {
    for (;;) {
      const job = jobs.shift();
      if (!job) return;
      const file = join(outDir, `z${ZOOM}_${job.x}_${job.y}.png`);
      if (!existsSync(file)) {
        const png = await download(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${ZOOM}/${job.x}/${job.y}.png`);
        if (png) {
          writeFileSync(file, png);
          fetched++;
        } else missing++;
      }
      done++;
      if (done % 50 === 0) console.log(`  ${done} 塊…`);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  writeFileSync(join(outDir, 'info.json'), JSON.stringify({ zoom: ZOOM, x: [x0, x1], y: [y0, y1], region: REGION, source: 'https://registry.opendata.aws/terrain-tiles/ (Terrarium encoding)' }, null, 1));
  console.log(`完成：新下載 ${fetched} 塊，沒有資料 ${missing} 塊`);
}
