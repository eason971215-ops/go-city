// [北台灣] 地圖格子檔（public/data/north/t/{i}_{j}.bin）的下載和解開。
// 兩個背景執行緒都用：regionWorker.js（地形、建築、遠看的路）、streetWorker.js（玩家附近的街道）。
// 格式見 tools/north/build-tiles.mjs。座標：格子左上角是 (0, 0)，x 往東、z 往南，公尺。
import { TUBE } from './tunnelShape.js';

/**
 * 地圖檔（public/data/north）的版本。檔名一樣、內容換過就要改這個字：瀏覽器會把檔案留 10 分鐘，
 * 剛玩過的人重新整理後，新的程式會拿到舊的檔案，讀不懂。
 */
const DATA_VERSION = '20261225';

/** 下載一個檔案；是 gzip 就解開 */
export async function fetchBytes(url) {
  const response = await fetch(`${url}?v=${DATA_VERSION}`);
  if (!response.ok) throw new Error(`讀不到 ${url}（${response.status}）`);
  return inflate(new Uint8Array(await response.arrayBuffer()));
}

export async function inflate(bytes) {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** heightOffset：檔案裡的高度加了多少（公尺） */
export function parseTile(bytes, heightOffset) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  const u8 = () => dv.getUint8(o++);
  const i8 = () => dv.getInt8(o++);
  const u16 = () => {
    const v = dv.getUint16(o, true);
    o += 2;
    return v;
  };
  const i16 = () => {
    const v = dv.getInt16(o, true);
    o += 2;
    return v;
  };
  const u32 = () => {
    const v = dv.getUint32(o, true);
    o += 4;
    return v;
  };
  const pts = () => {
    const n = u32();
    const a = new Float32Array(n * 2);
    for (let k = 0; k < n * 2; k++) a[k] = i16() / 10;
    return a;
  };
  if (u32() !== 0x33544347) throw new Error('不是北台灣的地圖格子');
  u16();
  const i = i16();
  const j = i16();
  const grid = u16();
  const off = heightOffset;
  const heights = new Float32Array(grid * grid);
  for (let k = 0; k < grid * grid; k++) heights[k] = u16() / 10 - off;
  const roads = [];
  for (let n = u32(); n > 0; n--) {
    const cls = u8();
    const flags = u8();
    const width = u16() / 10;
    const layer = i8();
    const p = pts();
    let deck = null;
    if (flags & 4) {
      deck = new Float32Array(p.length / 2);
      for (let k = 0; k < deck.length; k++) deck[k] = u16() / 10 - off;
    }
    const road = { cls, oneway: flags & 3, bridge: (flags & 4) !== 0, link: (flags & 8) !== 0, ghost: (flags & 16) !== 0, lanes: flags >> 5, width, layer, p, deck };
    if (deck && layer > TUBE) {
      // 橋面兩頭比較寬（接著寬的路）：每邊多幾公尺，往前慢慢變窄（見 roadShape.js 的 flareAt）
      const flare = [u8() / 10, u8() / 10];
      if (flare[0] || flare[1]) road.flare = flare;
    }
    if (layer === TUBE) {
      // 有蓋子的隧道：洞口在哪一頭（1 頭、2 尾）、頂是不是拱形的、裡面多高
      const tube = u8();
      road.mouths = tube & 3;
      road.arch = (tube & 4) !== 0;
      road.clear = 2.8 + (tube >> 3) / 10;
    }
    roads.push(road);
  }
  const buildings = [];
  for (let n = u32(); n > 0; n--) {
    const style = u8();
    const levels = u8();
    const h = u16() / 10;
    const mh = u16() / 10;
    buildings.push({ style, levels, h, mh, p: pts() });
  }
  const areas = [];
  for (let n = u32(); n > 0; n--) {
    const cls = u8();
    const rings = [];
    for (let r = u16(); r > 0; r--) {
      const hole = u8();
      rings.push({ hole, p: pts() });
    }
    areas.push({ cls, rings });
  }
  const lines = [];
  for (let n = u32(); n > 0; n--) {
    const cls = u8();
    const bridge = u8();
    const width = u16() / 10;
    const p = pts();
    let deck = null;
    if (bridge === 1) {
      // 高架鐵路：每點的橋面高度
      deck = new Float32Array(p.length / 2);
      for (let k = 0; k < deck.length; k++) deck[k] = u16() / 10 - off;
    }
    lines.push({ cls, bridge: bridge === 1, width, p, deck });
  }
  // 每棟房子的用途（manifest 的 uses 的編號 + 1，0 = 不能進去）、公家機關的名字
  if (o + buildings.length + 2 <= bytes.byteLength) {
    for (const b of buildings) b.use = u8();
    const text = new TextDecoder();
    for (let n = u16(); n > 0; n--) {
      const b = buildings[u16()];
      const length = u8();
      b.label = text.decode(bytes.subarray(o, o + length));
      o += length;
    }
  }
  return { i, j, grid, heights, roads, buildings, areas, lines };
}
