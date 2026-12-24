// [北台灣] 從台灣的 OpenStreetMap 檔（.osm.pbf）抽出北台灣的道路、建築、水、綠地、鐵路、地點
//
//   node tools/north/extract.mjs data/raw-north/osm/taiwan-latest.osm.pbf data/raw-north/features
//
// 三趟：
//   1) relation：多邊形（建築、水、綠地…）用到哪些 way
//   2) node：範圍內每個點的座標（換成公尺，和信義區同一個原點）、有用的點（紅綠燈、公車站、地點）
//   3) way：道路、建築、水、綠地、鐵路的形狀
// 輸出（一行一筆 JSON，座標是公寸整數：x 往東、z 往南）：roads / buildings / areas / lines / points .ndjson
// 地圖資料 © OpenStreetMap 貢獻者，以 ODbL 授權。
import { createWriteStream, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { blockKind, parseBlock, readBlocks } from './pbf.mjs';

/** 標籤看起來像在地下（layer 是負的、還在蓋），其實在地面上的：瑞芳、三姓橋、基隆（北站）、雪隧文物館、海山漁港、機車停車場＆公車站 */
const ABOVE_GROUND = new Set([193622251, 428129076, 1069178919, 678061149, 1420300335, 337356919]);

const input = resolve(process.argv[2] ?? 'data/raw-north/osm/taiwan-latest.osm.pbf');
const outDir = resolve(process.argv[3] ?? 'data/raw-north/features');
mkdirSync(outDir, { recursive: true });

// 北台灣（台北、新北、基隆、桃園、新竹、宜蘭北部）；外面多留一點（跨邊界的路、多邊形）
export const REGION = { south: 24.3, west: 120.85, north: 25.32, east: 122.02 };
const MARGIN = 0.01;
export const ORIGIN = { lat: 25.0345, lon: 121.566 }; // 和信義區一樣（不要改）
const phi = (ORIGIN.lat * Math.PI) / 180;
export const M_LAT = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi) - 0.0023 * Math.cos(6 * phi);
export const M_LON = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + 0.118 * Math.cos(5 * phi);
const toX = (lon) => (lon - ORIGIN.lon) * M_LON;
const toZ = (lat) => -(lat - ORIGIN.lat) * M_LAT;

const inBox = (lat, lon) => lat >= REGION.south - MARGIN && lat <= REGION.north + MARGIN && lon >= REGION.west - MARGIN && lon <= REGION.east + MARGIN;

// ---------------------------------------------------------------------------
// 要哪些東西
const ROAD = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'pedestrian', 'track', 'busway']);
const RAIL = new Set(['rail', 'subway', 'light_rail', 'monorail', 'narrow_gauge', 'funicular']);
const WATERWAY = new Set(['river', 'stream', 'canal', 'drain', 'ditch']);

/** 面的種類（地表顏色、水面）；null = 不要 */
function areaKind(t) {
  if (!t) return null;
  if (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir' || t.landuse === 'basin' || t.water) return 'water';
  if (t.natural === 'wood' || t.landuse === 'forest') return 'forest';
  if (t.natural === 'scrub' || t.natural === 'heath') return 'scrub';
  if (t.natural === 'grassland' || t.landuse === 'grass' || t.landuse === 'meadow' || t.landuse === 'recreation_ground' || t.landuse === 'village_green') return 'grass';
  if (t.landuse === 'farmland' || t.landuse === 'orchard' || t.landuse === 'plant_nursery' || t.landuse === 'farmyard' || t.landuse === 'aquaculture') return 'farm';
  if (t.leisure === 'park' || t.leisure === 'garden' || t.leisure === 'nature_reserve' || t.leisure === 'golf_course') return 'park';
  if (t.leisure === 'pitch' || t.leisure === 'stadium' || t.leisure === 'track' || t.leisure === 'sports_centre') return 'pitch';
  if (t.natural === 'beach' || t.natural === 'sand') return 'sand';
  if (t.natural === 'wetland') return 'wetland';
  if (t.natural === 'bare_rock' || t.natural === 'scree' || t.landuse === 'quarry') return 'rock';
  if (t.landuse === 'cemetery') return 'cemetery';
  if (t.landuse === 'residential') return 'residential';
  if (t.landuse === 'commercial' || t.landuse === 'retail') return 'commercial';
  if (t.landuse === 'industrial' || t.landuse === 'railway' || t.landuse === 'port') return 'industrial';
  if (t.amenity === 'parking' || t.landuse === 'garages') return 'parking';
  if (t.amenity === 'school' || t.amenity === 'university' || t.amenity === 'college' || t.amenity === 'hospital' || t.landuse === 'education') return 'campus';
  if (t.aeroway === 'aerodrome') return 'airport';
  if (t.landuse === 'military') return 'military';
  return null;
}

const isBuilding = (t) => Boolean(t?.building) && t.building !== 'no';

const num = (v) => {
  const n = parseFloat(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

// ---------------------------------------------------------------------------
// 1) relation：多邊形用到的 way
const t0 = Date.now();
const log = (text) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${text}`);
const memberOf = new Map(); // way id → [relation index]
const relations = []; // { tags, kind, members: [{ ref, role }] }
let blocks = 0;
for (const buf of readBlocks(input)) {
  blocks++;
  if (blockKind(buf) !== 'relation') continue;
  parseBlock(buf, {
    relation(id, tags, members) {
      if (!tags || (tags.type !== 'multipolygon' && tags.type !== 'building')) return;
      const building = isBuilding(tags);
      const kind = building ? 'building' : areaKind(tags);
      if (!kind) return;
      const index = relations.length;
      const ways = members.filter((m) => m.type === 'way').map((m) => ({ ref: m.ref, role: m.role }));
      relations.push({ id, tags, kind, members: ways });
      for (const m of ways) {
        const list = memberOf.get(m.ref);
        if (list) list.push(index);
        else memberOf.set(m.ref, [index]);
      }
    },
  });
}
log(`第 1 趟：${blocks} 個區塊，${relations.length} 個多邊形 relation，用到 ${memberOf.size} 條 way`);

// ---------------------------------------------------------------------------
// 2) node：範圍內的點（id 由小到大，二分搜尋找座標）
let cap = 1 << 22;
let ids = new Float64Array(cap);
let xs = new Float32Array(cap);
let zs = new Float32Array(cap);
let count = 0;
const points = createWriteStream(join(outDir, 'points.ndjson'));
let pointCount = 0;
const r1 = (v) => Math.round(v * 10); // 公寸
for (const buf of readBlocks(input)) {
  if (blockKind(buf) !== 'node') continue;
  parseBlock(buf, {
    node(id, lat, lon, tags) {
      if (!inBox(lat, lon)) return;
      if (count === cap) {
        cap *= 2;
        const a = new Float64Array(cap);
        a.set(ids);
        ids = a;
        const b = new Float32Array(cap);
        b.set(xs);
        xs = b;
        const c = new Float32Array(cap);
        c.set(zs);
        zs = c;
      }
      ids[count] = id;
      const x = toX(lon);
      const z = toZ(lat);
      xs[count] = x;
      zs[count] = z;
      count++;
      if (!tags) return;
      // 有用的點：紅綠燈、公車站、捷運出入口、地點（有名字的店家、設施）
      const p = pointKind(tags);
      if (p) {
        points.write(`${JSON.stringify({ k: p, n: tags['name:zh'] ?? tags.name ?? '', a: tags.amenity ?? tags.shop ?? tags.tourism ?? tags.highway ?? tags.railway ?? '', x: r1(x), z: r1(z) })}\n`);
        pointCount++;
      }
    },
  });
}
points.end();
log(`第 2 趟：範圍內 ${count} 個點，${pointCount} 個有用的點`);
// 檢查排序（Geofabrik 的檔案是排好的；保險起見）
for (let i = 1; i < count; i++) {
  if (ids[i] <= ids[i - 1]) throw new Error('node id 沒有排序，這個工具需要排好的檔案');
}

function pointKind(t) {
  if (t.highway === 'traffic_signals' || t.crossing === 'traffic_signals') return 'signal';
  if (t.highway === 'crossing') return 'cross';
  if (t.natural === 'tree') return 'tree';
  if (t.highway === 'bus_stop') return 'bus';
  if (t.railway === 'subway_entrance' || t.railway === 'train_station_entrance') return 'entrance';
  if (t.railway === 'station' || t.public_transport === 'station') return 'station';
  if (t.amenity === 'fuel') return 'fuel';
  if (t.name && (t.amenity || t.shop || t.tourism)) return 'poi';
  if (t.place && t.name && ['city', 'town', 'suburb', 'village', 'neighbourhood', 'quarter'].includes(t.place)) return 'place';
  if (t.natural === 'peak' && t.name) return 'peak';
  return null;
}

function find(id) {
  let lo = 0;
  let hi = count - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = ids[mid];
    if (v === id) return mid;
    if (v < id) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** way 的座標（公寸整數，扁平陣列）；範圍外的點跳過。回傳 null = 完全在範圍外 */
function coords(refs, closed = false) {
  const out = [];
  let inside = 0;
  for (const ref of refs) {
    const i = find(ref);
    if (i < 0) continue;
    inside++;
    out.push(r1(xs[i]), r1(zs[i]));
  }
  if (inside < 2) return null;
  if (closed && inside < refs.length) return null; // 面被範圍切到一半：不要（範圍外圍多留了一圈，不影響）
  return out;
}

// ---------------------------------------------------------------------------
// 3) way
const out = {
  roads: createWriteStream(join(outDir, 'roads.ndjson')),
  buildings: createWriteStream(join(outDir, 'buildings.ndjson')),
  areas: createWriteStream(join(outDir, 'areas.ndjson')),
  lines: createWriteStream(join(outDir, 'lines.ndjson')),
};
const stats = { roads: 0, buildings: 0, areas: 0, lines: 0 };
const memberGeom = new Map(); // way id → 座標（給 relation 組多邊形）
const write = (kind, obj) => {
  stats[kind]++;
  out[kind].write(`${JSON.stringify(obj)}\n`);
};
let pending = 0;
for (const buf of readBlocks(input)) {
  if (blockKind(buf) !== 'way') continue;
  parseBlock(buf, {
    way(id, tags, refs) {
      const member = memberOf.has(id);
      if (!tags && !member) return;
      const closed = refs.length > 3 && refs[0] === refs[refs.length - 1];
      if (member) {
        const p = coords(refs);
        if (p) memberGeom.set(id, p);
      }
      if (!tags) return;
      const hw = tags.highway;
      if (hw && ROAD.has(hw) && !(tags.area === 'yes')) {
        const p = coords(refs);
        if (!p) return;
        write('roads', {
          k: hw,
          n: tags['name:zh'] ?? tags.name ?? '',
          r: tags.ref ?? '',
          l: num(tags.lanes) ?? 0,
          o: tags.oneway === 'yes' || tags.oneway === '1' ? 1 : tags.oneway === '-1' ? -1 : hw === 'motorway' || tags.junction === 'roundabout' ? 1 : 0,
          b: tags.bridge && tags.bridge !== 'no' ? 1 : 0,
          t: tags.tunnel && tags.tunnel !== 'no' && tags.tunnel !== 'building_passage' ? 1 : 0,
          u: tags.tunnel === 'building_passage' ? 1 : 0, // 從房子底下穿過去的通道（還在地面上）
          y: num(tags.layer) ?? 0,
          w: num(tags.width) ?? 0,
          s: tags.sidewalk ?? tags['sidewalk:both'] ?? '', // 人行道標籤
          v: tags.service ?? '', // 服務道路的種類（parking_aisle、driveway、alley…）
          x: /^(no|private|permit|delivery|agricultural|forestry|emergency|military)$/.test(tags.motor_vehicle ?? tags.motorcar ?? tags.vehicle ?? tags.access ?? '') ? 1 : 0, // 一般車子不能開
          id,
          p,
        });
        return;
      }
      if (isBuilding(tags) && closed) {
        const p = coords(refs.slice(0, -1), true);
        if (!p) return;
        write('buildings', buildingInfo(tags, id, p));
        return;
      }
      const ak = closed ? areaKind(tags) : null;
      if (ak) {
        const p = coords(refs.slice(0, -1), true);
        if (!p) return;
        write('areas', { k: ak, n: tags['name:zh'] ?? tags.name ?? '', id, rings: [p] });
        return;
      }
      if ((tags.railway && RAIL.has(tags.railway)) || (tags.waterway && WATERWAY.has(tags.waterway)) || tags.aeroway === 'runway' || tags.aeroway === 'taxiway') {
        const p = coords(refs);
        if (!p) return;
        write('lines', {
          k: tags.railway ? `rail:${tags.railway}` : tags.waterway ? `water:${tags.waterway}` : `aero:${tags.aeroway}`,
          n: tags['name:zh'] ?? tags.name ?? '',
          b: tags.bridge && tags.bridge !== 'no' ? 1 : 0,
          t: tags.tunnel && tags.tunnel !== 'no' ? 1 : 0,
          y: num(tags.layer) ?? 0,
          w: num(tags.width) ?? 0,
          id,
          p,
        });
      }
    },
  });
  pending++;
}
log(`第 3 趟：道路 ${stats.roads}、建築 ${stats.buildings}、面 ${stats.areas}、線 ${stats.lines}；多邊形的 way ${memberGeom.size}`);

/** 整棟都在地下的建築（地下街、捷運地下車站）：不能畫在地面上 */
function underground(tags, id) {
  if (ABOVE_GROUND.has(id)) return false;
  const name = tags['name:zh'] ?? tags.name ?? '';
  if (tags.location === 'underground' || /地下街/.test(name) || (/地下停車場$/.test(name) && !/大樓|暨/.test(name))) return true;
  const levels = String(tags.level ?? '').split(/[;,]/).map((v) => v.trim()).filter(Boolean);
  if (levels.length && levels.every((v) => parseFloat(v) < 0)) return true;
  // layer 是負的：車站才算地下（一般的大樓有時候只是用 layer 表示畫在別的東西下面，例如南港展覽館）
  const station = tags.building === 'transportation' || tags.building === 'train_station' || tags.station === 'subway' || /站$/.test(name);
  if (num(tags.layer) < 0 && station) return true;
  return tags.building === 'construction' && station; // 還在蓋的捷運站（萬大線都在地下）
}

function buildingInfo(tags, id, p) {
  return {
    u: underground(tags, id) ? 1 : undefined,
    h: num(tags.height) ?? 0,
    lv: num(tags['building:levels']) ?? 0,
    mh: num(tags.min_height) ?? 0,
    k: tags.building,
    n: tags['name:zh'] ?? tags.name ?? '',
    a: tags.amenity ?? tags.shop ?? '',
    id,
    p,
  };
}

// ---------------------------------------------------------------------------
// relation 的多邊形：把 outer、inner 的 way 接成封閉的環
function assemble(parts) {
  const rings = [];
  const open = parts.map((p) => p.slice());
  while (open.length) {
    let ring = open.pop();
    let guard = 0;
    while (guard++ < 10000) {
      const sx = ring[0];
      const sz = ring[1];
      const ex = ring[ring.length - 2];
      const ez = ring[ring.length - 1];
      if (ring.length >= 6 && sx === ex && sz === ez) break;
      let joined = false;
      for (let i = 0; i < open.length; i++) {
        const q = open[i];
        const qs = [q[0], q[1]];
        const qe = [q[q.length - 2], q[q.length - 1]];
        if (qs[0] === ex && qs[1] === ez) ring = ring.concat(q.slice(2));
        else if (qe[0] === ex && qe[1] === ez) ring = ring.concat(reversePts(q).slice(2));
        else if (qe[0] === sx && qe[1] === sz) ring = q.concat(ring.slice(2));
        else if (qs[0] === sx && qs[1] === sz) ring = reversePts(q).concat(ring.slice(2));
        else continue;
        open.splice(i, 1);
        joined = true;
        break;
      }
      if (!joined) break;
    }
    if (ring.length >= 8 && ring[0] === ring[ring.length - 2] && ring[1] === ring[ring.length - 1]) rings.push(ring.slice(0, -2));
  }
  return rings;
}

function reversePts(p) {
  const r = [];
  for (let i = p.length - 2; i >= 0; i -= 2) r.push(p[i], p[i + 1]);
  return r;
}

let relOut = 0;
for (const rel of relations) {
  const outer = [];
  const inner = [];
  for (const m of rel.members) {
    const g = memberGeom.get(m.ref);
    if (!g) continue;
    (m.role === 'inner' ? inner : outer).push(g);
  }
  if (!outer.length) continue;
  const outerRings = assemble(outer);
  if (!outerRings.length) continue;
  const innerRings = assemble(inner);
  if (rel.kind === 'building') {
    for (const ring of outerRings) write('buildings', { ...buildingInfo(rel.tags, rel.id, ring), holes: innerRings.length ? innerRings : undefined });
  } else write('areas', { k: rel.kind, n: rel.tags['name:zh'] ?? rel.tags.name ?? '', id: rel.id, rings: outerRings, holes: innerRings.length ? innerRings : undefined });
  relOut++;
}
log(`多邊形 relation 組好 ${relOut} 個`);
await Promise.all(Object.values(out).map((s) => new Promise((done) => s.end(done))));
log(`完成：道路 ${stats.roads}、建築 ${stats.buildings}、面 ${stats.areas}、線 ${stats.lines} → ${outDir}`);
