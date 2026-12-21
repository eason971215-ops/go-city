// 下載地圖的真實資料（只需要執行一次）：
//   node tools/download-map.mjs data/raw
// 1) OpenStreetMap（透過 Overpass API）：道路、建築、公園、綠地、水道、路口號誌、公車站、捷運出入口、機場（跑道、滑行道、停機坪、航廈）…
// 2) 商家與公共設施地點（決定每棟建築的用途）
// 3) 地形高度：AWS Terrain Tiles（Terrarium 格式的 PNG，每格像素存一個高度）
// 地圖資料 © OpenStreetMap 貢獻者，以 ODbL 授權；遊戲裡要標示出處。
//
// 2026-12-21 範圍擴大：原本只有信義區（北到 25.045、西到 121.552），現在往北包到松山機場、往西到復興南北路。
// 原點（座標 0,0）固定在原本信義區的中心，所以舊的座標（家、任務、測試用的位置）都不會變。
// 範圍大，Overpass 一次查會逾時：切成幾塊分開下載再合併；主伺服器忙的時候換備用伺服器。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const outDir = resolve(process.argv[2] ?? 'data/raw');
// 範圍：西到復興南北路、東到象山、北到松山機場跑道北邊、南到象山步道（約 4.2 × 5.6 公里）
export const BBOX = { south: 25.024, west: 121.538, north: 25.0745, east: 121.58 };
export const ORIGIN = { lat: 25.0345, lon: 121.566 }; // 原本信義區的中心（不要改）
const TILES = { rows: 4, cols: 2 }; // 分塊下載
const ZOOM = 15;
const USER_AGENT = 'GO-CITY-game-map-builder/0.2 (offline game prototype)';
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

const mapQuery = (bb) => `[out:json][timeout:180][bbox:${bb}];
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
  way[aeroway];
  relation[aeroway];
  node[highway~"^(traffic_signals|bus_stop|crossing|stop|street_lamp)$"];
  node[railway=subway_entrance];
  node[natural=tree];
);
out body;
>;
out skel qt;`;

const poiQuery = (bb) => `[out:json][timeout:180][bbox:${bb}];
(
  node[amenity];
  node[shop];
  node[tourism];
  node[office][name];
  way[amenity][name];
  way[shop];
  way[tourism];
  relation[amenity][name];
);
out center tags;`;

const tileX = (lon) => Math.floor(((lon + 180) / 360) * 2 ** ZOOM);
const tileY = (lat) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** ZOOM);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function download(url, options = {}) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, { ...options, headers: { 'User-Agent': USER_AGENT, ...(options.headers ?? {}) } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      console.warn(`  第 ${attempt} 次失敗：${error.message}`);
      if (attempt === 3) throw error;
      await sleep(5000 * attempt);
    }
  }
}

/** 問 Overpass：每台伺服器輪流試，回傳解析好的 JSON */
async function overpass(query, rounds = 4) {
  for (let round = 1; round <= rounds; round++) {
    for (const server of SERVERS) {
      try {
        const response = await fetch(server, {
          method: 'POST',
          headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: query }).toString(),
        });
        const text = await response.text();
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const json = JSON.parse(text);
        if (json.remark && /runtime error|timed out|Too many/i.test(json.remark)) throw new Error(json.remark.slice(0, 120));
        return json;
      } catch (error) {
        console.warn(`  ${new URL(server).host} 失敗：${error.message}`);
      }
    }
    if (round < rounds) await sleep(15000 * round);
  }
  throw new Error('所有 Overpass 伺服器都失敗了');
}

/** 合併幾塊的資料（同一個元素只留一份；帶標籤的版本優先） */
function merge(parts) {
  const seen = new Map();
  for (const part of parts) {
    for (const e of part.elements) {
      const key = `${e.type}/${e.id}`;
      const old = seen.get(key);
      if (!old || (!old.tags && e.tags) || (old.nodes && e.nodes && e.nodes.length > old.nodes.length)) seen.set(key, e);
    }
  }
  return { version: 0.6, generator: 'GO CITY download-map (merged)', elements: [...seen.values()] };
}

function tiles() {
  const list = [];
  const dLat = (BBOX.north - BBOX.south) / TILES.rows;
  const dLon = (BBOX.east - BBOX.west) / TILES.cols;
  for (let r = 0; r < TILES.rows; r++) {
    for (let c = 0; c < TILES.cols; c++) {
      const s = BBOX.south + r * dLat;
      const w = BBOX.west + c * dLon;
      list.push(`${s.toFixed(5)},${w.toFixed(5)},${(s + dLat).toFixed(5)},${(w + dLon).toFixed(5)}`);
    }
  }
  return list;
}

/**
 * 下載一塊：先看有沒有已經下載好的（data/raw-…/blocks/），沒有才問伺服器；
 * 一直失敗（資料太多、伺服器逾時）就切成 4 小塊再試。
 */
async function block(kind, bb, makeQuery, depth = 0) {
  const file = join(outDir, 'blocks', `${kind}_${bb.replaceAll(',', '_')}.json`);
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {}
  try {
    const json = await overpass(makeQuery(bb), depth >= 2 ? 4 : 2);
    await writeFile(file, JSON.stringify(json));
    console.log(`  ${kind} ${bb}：${json.elements.length} 筆`);
    await sleep(3000);
    return json;
  } catch (error) {
    if (depth >= 2) throw error;
    console.log(`  ${bb} 太大或伺服器忙，切成 4 小塊…`);
    const [s, w, n, e] = bb.split(',').map(Number);
    const ms = (s + n) / 2;
    const mw = (w + e) / 2;
    const f = (v) => v.toFixed(5);
    const parts = [];
    for (const [a, b, c, d] of [[s, w, ms, mw], [s, mw, ms, e], [ms, w, n, mw], [ms, mw, n, e]]) parts.push(await block(kind, `${f(a)},${f(b)},${f(c)},${f(d)}`, makeQuery, depth + 1));
    return merge(parts);
  }
}

async function main() {
  await mkdir(join(outDir, 'blocks'), { recursive: true });
  await mkdir(join(outDir, 'terrain'), { recursive: true });
  const blocks = tiles();

  console.log(`下載 OpenStreetMap 資料（分成 ${blocks.length} 塊）…`);
  const parts = [];
  for (const bb of blocks) parts.push(await block('map', bb, mapQuery));
  const osm = merge(parts);
  await writeFile(join(outDir, 'xinyi-osm.json'), JSON.stringify(osm));
  const counts = {};
  for (const e of osm.elements) counts[e.type] = (counts[e.type] ?? 0) + 1;
  console.log('  合併完成', counts);

  console.log('下載商家與公共設施地點…');
  const poiParts = [];
  for (const bb of blocks) poiParts.push(await block('poi', bb, poiQuery));
  const pois = merge(poiParts);
  await writeFile(join(outDir, 'xinyi-pois.json'), JSON.stringify(pois));
  console.log(`  完成：${pois.elements.length} 筆`);

  console.log('下載地形高度圖…');
  const x0 = tileX(BBOX.west);
  const x1 = tileX(BBOX.east);
  const y0 = tileY(BBOX.north);
  const y1 = tileY(BBOX.south);
  const files = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const name = `z${ZOOM}_${x}_${y}.png`;
      const png = await download(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${ZOOM}/${x}/${y}.png`);
      if (png.readUInt32BE(0) !== 0x89504e47) throw new Error(`不是 PNG：${x},${y}`);
      await writeFile(join(outDir, 'terrain', name), png);
      files.push(name);
    }
  }
  console.log(`  完成：${files.length} 張`);

  const source = {
    downloaded: new Date().toISOString(),
    bbox: BBOX,
    origin: ORIGIN,
    osm: { file: 'xinyi-osm.json', source: 'Overpass API（overpass-api.de 或備用伺服器）', license: 'ODbL 1.0 — © OpenStreetMap contributors' },
    terrain: { zoom: ZOOM, x: [x0, x1], y: [y0, y1], files, source: 'https://registry.opendata.aws/terrain-tiles/ (Terrarium encoding)' },
  };
  await writeFile(join(outDir, 'source.json'), JSON.stringify(source, null, 2));
  console.log('全部完成。');
}

main().catch((error) => {
  console.error('下載失敗：', error.message);
  process.exit(1);
});
