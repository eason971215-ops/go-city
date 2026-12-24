// [北台灣街道] 第二個背景執行緒：算玩家附近的街道（路面、人行道、紅綠燈、NPC 的車道、行人的路線）。
// 和地形、建築的背景執行緒（regionWorker.js）分開：街道比較花時間（一格最多 0.3 秒），不要擋到地形的載入。
import { fetchBytes } from './tileFormat.js';
import { readStreetPoints } from './streetWindow.js';
import { buildStreets } from './streetBuild.js';
import { prepareStreetTile } from './streetTile.js';

const KEEP = 24; // 解開的格子留幾個（開車往前時，旁邊的格子會重複用到）
let cfg = null;
let points = null; // 紅綠燈、斑馬線、樹、公車站牌
const tiles = new Map(); // "i,j" → Promise（解開的格子；沒有這一格是 null）
let queue = Promise.resolve();

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    cfg = { ...msg, available: new Set(msg.available) };
    points = fetchBytes(cfg.base + cfg.street).then(readStreetPoints);
    return;
  }
  if (msg.type === 'load') {
    // 一格一格照順序做
    queue = queue.then(() => load(msg.i, msg.j, msg.walls)).then(
      ({ result, transfer }) => self.postMessage(result, transfer),
      (error) => self.postMessage({ type: 'error', i: msg.i, j: msg.j, error: String(error?.stack ?? error) }),
    );
  }
};

async function load(i, j, walls) {
  const near = [];
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) near.push([i + di, j + dj]);
  const list = await Promise.all(near.map(([a, b]) => tile(a, b)));
  const window = new Map();
  list.forEach((t, k) => t && window.set(near[k].join(','), t));
  return buildStreets({ i, j, tiles: window, cfg, points: await points, walls });
}

function tile(i, j) {
  const key = `${i},${j}`;
  let t = tiles.get(key);
  if (t) tiles.delete(key); // 重新放到最後面（最近用過的）
  else t = read(i, j).catch((error) => {
    tiles.delete(key); // 沒讀到：下次再試
    throw error;
  });
  tiles.set(key, t);
  if (tiles.size > KEEP) tiles.delete(tiles.keys().next().value);
  return t;
}

async function read(i, j) {
  if (!cfg.available.has(`${i},${j}`)) return null;
  return prepareStreetTile(await fetchBytes(`${cfg.base}t/${i}_${j}.bin`), i, j, cfg, await points);
}
