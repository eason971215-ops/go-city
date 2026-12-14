// 下載補充地圖資料（只需要執行一次）：
//   node tools/download-extra.mjs data/raw
// 1) 信義區的商家與公共設施地點（銀行、警察局、超商、餐廳…）：決定每棟建築的用途
// 2) 松山機場一帶：跑道、滑行道、停機坪、航廈
// 地圖資料 © OpenStreetMap 貢獻者，以 ODbL 授權；遊戲裡要標示出處。
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const outDir = resolve(process.argv[2] ?? 'data/raw');
const USER_AGENT = 'GO-CITY-game-map-builder/0.1 (offline game prototype)';
const XINYI = '25.024,121.552,25.045,121.58';

const POI_QUERY = `[out:json][timeout:180][bbox:${XINYI}];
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

// 松山機場：機場範圍裡的跑道、滑行道、停機坪、航廈與其他建築
const AIRPORT_QUERY = `[out:json][timeout:180];
nwr[aeroway=aerodrome](25.05,121.52,25.08,121.58)->.ap;
.ap map_to_area->.a;
(
  .ap;
  way[aeroway](area.a);
  relation[aeroway](area.a);
  way[building](area.a);
  node[railway=subway_entrance](25.056,121.54,25.07,121.56);
);
out body;
>;
out skel qt;`;

async function overpass(query) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch('https://overpass-api.de/api/interpreter', {
        method: 'POST',
        headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ data: query }).toString(),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      JSON.parse(buffer.toString('utf8')); // 確認是正確的 JSON
      return buffer;
    } catch (error) {
      console.warn(`  第 ${attempt} 次失敗：${error.message}`);
      if (attempt === 3) throw error;
      await new Promise((r) => setTimeout(r, 8000 * attempt));
    }
  }
}

async function main() {
  await mkdir(outDir, { recursive: true });
  console.log('下載信義區的商家與公共設施地點…');
  const pois = await overpass(POI_QUERY);
  await writeFile(join(outDir, 'xinyi-pois.json'), pois);
  console.log(`  完成：${(pois.length / 1024).toFixed(0)} KB，${JSON.parse(pois.toString('utf8')).elements.length} 筆`);

  console.log('下載松山機場的跑道與航廈…');
  const airport = await overpass(AIRPORT_QUERY);
  await writeFile(join(outDir, 'airport-osm.json'), airport);
  console.log(`  完成：${(airport.length / 1024).toFixed(0)} KB，${JSON.parse(airport.toString('utf8')).elements.length} 筆`);
}

main().catch((error) => {
  console.error('下載失敗：', error.message);
  process.exit(1);
});
