// 下載台北信義區的真實地圖資料（只需要執行一次）：
//   node tools/download-map.mjs data/raw
// 1) OpenStreetMap（透過 Overpass API）：道路、建築、公園、綠地、水道、路口號誌、公車站…
// 2) 地形高度：AWS Terrain Tiles（Terrarium 格式的 PNG，每格像素存一個高度）
// 地圖資料 © OpenStreetMap 貢獻者，以 ODbL 授權；遊戲裡要標示出處。
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const outDir = resolve(process.argv[2] ?? 'data/raw');
// 範圍：西到基隆路、東到象山、北到松山文創園區、南到象山步道（約 2.8 × 2.3 公里）
export const BBOX = { south: 25.024, west: 121.552, north: 25.045, east: 121.58 };
const ZOOM = 15;
const USER_AGENT = 'GO-CITY-game-map-builder/0.1 (offline game prototype)';

const QUERY = `[out:json][timeout:180][bbox:${BBOX.south},${BBOX.west},${BBOX.north},${BBOX.east}];
(
  way[highway];
  way[building];
  way["building:part"];
  relation[building];
  relation["building:part"];
  way[landuse];
  relation[landuse];
  way[leisure];
  relation[leisure];
  way[natural];
  relation[natural];
  way[amenity];
  way[waterway];
  way[railway];
  way[barrier];
  node[highway~"^(traffic_signals|bus_stop|crossing|stop|street_lamp)$"];
  node[railway=subway_entrance];
  node[natural=tree];
);
out body;
>;
out skel qt;`;

const tileX = (lon) => Math.floor(((lon + 180) / 360) * 2 ** ZOOM);
const tileY = (lat) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** ZOOM);
};

async function download(url, options = {}) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, { ...options, headers: { 'User-Agent': USER_AGENT, ...(options.headers ?? {}) } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      console.warn(`  第 ${attempt} 次失敗：${error.message}`);
      if (attempt === 3) throw error;
      await new Promise((r) => setTimeout(r, 5000 * attempt));
    }
  }
}

async function main() {
  await mkdir(join(outDir, 'terrain'), { recursive: true });

  console.log('下載 OpenStreetMap 資料（可能要等 1～2 分鐘）…');
  const osm = await download('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ data: QUERY }).toString(),
  });
  const parsed = JSON.parse(osm.toString('utf8')); // 確認是正確的 JSON
  await writeFile(join(outDir, 'xinyi-osm.json'), osm);
  const counts = {};
  for (const e of parsed.elements) counts[e.type] = (counts[e.type] ?? 0) + 1;
  console.log(`  完成：${(osm.length / 1048576).toFixed(1)} MB`, counts);

  console.log('下載地形高度圖…');
  const x0 = tileX(BBOX.west);
  const x1 = tileX(BBOX.east);
  const y0 = tileY(BBOX.north);
  const y1 = tileY(BBOX.south);
  const tiles = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const png = await download(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${ZOOM}/${x}/${y}.png`);
      if (png.readUInt32BE(0) !== 0x89504e47) throw new Error(`不是 PNG：${x},${y}`);
      const name = `z${ZOOM}_${x}_${y}.png`;
      await writeFile(join(outDir, 'terrain', name), png);
      tiles.push(name);
      console.log(`  ${name}  ${(png.length / 1024).toFixed(0)} KB`);
    }
  }

  const source = {
    downloaded: new Date().toISOString(),
    bbox: BBOX,
    osm: { file: 'xinyi-osm.json', source: 'https://overpass-api.de/api/interpreter', license: 'ODbL 1.0 — © OpenStreetMap contributors' },
    terrain: { zoom: ZOOM, x: [x0, x1], y: [y0, y1], files: tiles, source: 'https://registry.opendata.aws/terrain-tiles/ (Terrarium encoding)' },
  };
  await writeFile(join(outDir, 'source.json'), JSON.stringify(source, null, 2));
  const size = (await stat(join(outDir, 'xinyi-osm.json'))).size;
  console.log(`全部完成。OSM ${(size / 1048576).toFixed(1)} MB，地形 ${tiles.length} 張。`);
}

main().catch((error) => {
  console.error('下載失敗：', error.message);
  process.exit(1);
});
