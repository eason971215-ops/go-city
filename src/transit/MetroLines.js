/**
 * [交通] 地圖裡的捷運：四條線（真實的站名和位置），出入口用地圖資料的捷運出入口點（world.map.points.subway）。
 *
 * 經營者、路線名稱都是虛構的（「GO 捷運」藍線／紅線／棕線／綠線），站名是真實的地名。
 * 2026-12-21 地圖擴大到松山機場：多了忠孝復興、忠孝敦化、大安、科技大樓、南京復興、中山國中、松山機場、台北小巨蛋、南京三民、松山。
 * 同名的站是轉乘站（例如忠孝復興：藍線＋棕線），在同一個月台選單裡可以選任何一條線。
 * 地圖範圍外的站不會出現（例如原本信義區地圖的時候，北邊、西邊的站都沒有出入口資料）。
 */

// 地圖原點（和 xinyi-map.json 的 origin 一樣），經緯度換成公尺
const ORIGIN = { lat: 25.0345, lon: 121.566 };
const M_PER_DEG = { lat: 110773.4, lon: 100921.9 };
const toXZ = (lat, lon) => ({ x: (lon - ORIGIN.lon) * M_PER_DEG.lon, z: -(lat - ORIGIN.lat) * M_PER_DEG.lat });

export const METRO_LINES = [
  {
    id: 'blue',
    name: '藍線',
    color: '#1f6fd1',
    road: '忠孝東路',
    ends: ['頂埔', '南港展覽館'], // 往西、往東的終點站（地圖外）
    stations: [
      { name: '忠孝復興', lat: 25.0416, lon: 121.5438 },
      { name: '忠孝敦化', lat: 25.0414, lon: 121.551 },
      { name: '國父紀念館', lat: 25.0413, lon: 121.5577 },
      { name: '市政府', lat: 25.0411, lon: 121.5651 },
      { name: '永春', lat: 25.0408, lon: 121.5764 },
    ],
  },
  {
    id: 'red',
    name: '紅線',
    color: '#d6283a',
    road: '信義路',
    ends: ['淡水', '象山'],
    stations: [
      { name: '大安', lat: 25.033, lon: 121.5435 },
      { name: '信義安和', lat: 25.0334, lon: 121.5527 },
      { name: '台北101/世貿', lat: 25.0331, lon: 121.5633 },
      { name: '象山', lat: 25.0328, lon: 121.5697 },
    ],
  },
  {
    id: 'brown',
    name: '棕線',
    color: '#a5682a',
    road: '復興南北路',
    ends: ['動物園', '南港展覽館'], // 往南、往北（再往東）的終點站
    stations: [
      { name: '科技大樓', lat: 25.0261, lon: 121.5436 },
      { name: '大安', lat: 25.033, lon: 121.5435 },
      { name: '忠孝復興', lat: 25.0416, lon: 121.5438 },
      { name: '南京復興', lat: 25.052, lon: 121.5441 },
      { name: '中山國中', lat: 25.0608, lon: 121.5442 },
      { name: '松山機場', lat: 25.063, lon: 121.5519 },
    ],
  },
  {
    id: 'green',
    name: '綠線',
    color: '#2f9e6a',
    road: '南京東路',
    ends: ['新店', '松山'],
    stations: [
      { name: '南京復興', lat: 25.052, lon: 121.5441 },
      { name: '台北小巨蛋', lat: 25.0518, lon: 121.552 },
      { name: '南京三民', lat: 25.0516, lon: 121.5641 },
      { name: '松山', lat: 25.05, lon: 121.5778 },
    ],
  },
];

const ASSIGN_RANGE = 320; // 出入口離站這麼近以內才算這個站的（公尺）
const ID_BASE = 950000; // 出入口當作「門」用的編號（不會和地圖上的建築重複）

/**
 * 找出每個站和它的出入口。出入口就是一扇「門」（和建築的門同樣的欄位），按 E 走進站裡。
 * 回傳 [{ name, line, index, x, z, entrances: [門] }]（地圖上沒有出入口的站不會出現）
 */
export function findMetroStations(subway, graph, heightAt) {
  const stations = [];
  for (const line of METRO_LINES) {
    line.list = [];
    line.stations.forEach((info, index) => {
      const { x, z } = toXZ(info.lat, info.lon);
      const station = { name: info.name, line, index, x, z, entrances: [] };
      line.list.push(station);
      stations.push(station);
    });
  }
  if (!subway?.length) return [];
  const primary = new Map(); // 站名 → 第一個這個名字的站（出入口算它的）
  for (const station of stations) {
    const first = primary.get(station.name);
    if (first) {
      station.twin = first;
      (first.twins ??= []).push(station);
    } else primary.set(station.name, station);
  }
  let id = ID_BASE;
  for (let k = 0; k + 1 < subway.length; k += 2) {
    const x = subway[k];
    const z = subway[k + 1];
    let best = null;
    let bestD = ASSIGN_RANGE;
    for (const station of stations) {
      if (station.twin) continue;
      const d = Math.hypot(station.x - x, station.z - z);
      if (d < bestD) {
        bestD = d;
        best = station;
      }
    }
    if (!best) continue;
    const n = facing(graph, x, z);
    const number = best.entrances.length + 1;
    best.entrances.push({
      id: id++,
      ax: x,
      az: z,
      y: heightAt(x, z),
      nx: n.x,
      nz: n.z,
      name: `捷運${best.name}站`,
      address: `${number} 號出口`,
      use: 'station',
      area: 900,
      mrt: best,
      exit: number,
    });
  }
  // 出入口的中心當作站的位置（小地圖、車廂裡的位置用）
  for (const station of stations) {
    const list = station.entrances;
    if (list.length === 0) continue;
    station.x = list.reduce((sum, e) => sum + e.ax, 0) / list.length;
    station.z = list.reduce((sum, e) => sum + e.az, 0) / list.length;
  }
  for (const station of stations) {
    if (!station.twin) continue;
    station.entrances = station.twin.entrances; // 同一組出入口（門的 mrt 指向第一個同名站）
    station.x = station.twin.x;
    station.z = station.twin.z;
  }
  for (const line of METRO_LINES) {
    line.list = line.list.filter((station) => station.entrances.length > 0);
    line.list.forEach((station, i) => (station.index = i)); // 地圖外的站拿掉以後重新編號（算站數、坐車用）
  }
  return stations.filter((station) => station.entrances.length > 0 && !station.twin);
}

/** 這個站有停的所有線（轉乘站會有兩條以上），回傳每條線上的那個站 */
export function stationLines(station) {
  return [station, ...(station.twins ?? [])].filter((s) => s.line.list?.includes(s));
}

/** 出入口朝哪個方向：朝向最近的那條路（人從馬路那邊走進來） */
function facing(graph, x, z) {
  let best = null;
  let bestD = 60;
  for (const e of graph?.edges ?? []) {
    if (e.internal) continue;
    const { x: xs, z: zs, count } = e.line;
    for (let i = 0; i < count - 1; i++) {
      const dx = xs[i + 1] - xs[i];
      const dz = zs[i + 1] - zs[i];
      const l2 = dx * dx + dz * dz;
      if (l2 < 1e-6) continue;
      const t = Math.max(0, Math.min(1, ((x - xs[i]) * dx + (z - zs[i]) * dz) / l2));
      const px = xs[i] + dx * t;
      const pz = zs[i] + dz * t;
      const d = Math.hypot(px - x, pz - z);
      if (d < bestD) {
        bestD = d;
        best = { px, pz, dx, dz, l: Math.sqrt(l2) };
      }
    }
  }
  if (!best) return { x: 0, z: 1 };
  if (bestD > 0.5) return { x: (best.px - x) / bestD, z: (best.pz - z) / bestD };
  return { x: -best.dz / best.l, z: best.dx / best.l };
}

/** 票價：一站 $20，每多一站加 $5 */
export function metroFare(hops) {
  return 20 + Math.max(0, hops - 1) * 5;
}
