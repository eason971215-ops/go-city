/**
 * [北台灣] 路燈照在地上的光圈（在背景執行緒算）：信義區很平，光圈是一片平的；
 * 外面有山坡，所以每盞燈鋪一小片網子，每個點都貼著地面的高度，才不會有一半埋進土裡。
 * 形狀和 NightLights 的一樣：人行道上一塊、馬路上一塊，路緣在燈桿前面 0.6 公尺。
 */
const RADIUS = 9; // 照亮的半徑
const HEAD = 1.5; // 燈頭在燈桿前方多遠
const LIFT = 0.03; // 比路面高一點點
const COLUMNS = [-1, -0.5, 0, 0.5, 1]; // 沿著路
const WALK_ROWS = [-3.4, 0.6]; // 離燈桿多遠（往馬路是正的）
const ROAD_ROWS = [0.6, 3.6, 7, RADIUS + HEAD];
const OPEN_ROWS = [-3, 0.3, 3.6, 7, RADIUS + HEAD]; // 沒有人行道的路：前後是平的

/** lamps：[x, y, z, 方向, 種類（0 人行道、1 路邊、2 牆上）]…；roadY：路面比地形高多少 */
export function lampPools(lamps, { sample, roadY }) {
  const position = [];
  const uv = [];
  const index = [];
  const sheet = (x, z, rotation, half, rows, height) => {
    const sin = Math.sin(rotation);
    const cos = Math.cos(rotation);
    const base = position.length / 3;
    for (const row of rows) {
      for (const c of COLUMNS) {
        const a = c * half;
        const px = x + a * cos + row * sin;
        const pz = z - a * sin + row * cos;
        position.push(px, sample(px, pz) + height, pz);
        uv.push(Math.round(((a + RADIUS) / (2 * RADIUS)) * 65535), Math.round(Math.max(0, 1 - (row - HEAD + RADIUS) / (2 * RADIUS)) * 65535));
      }
    }
    const n = COLUMNS.length;
    for (let r = 0; r < rows.length - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const k = base + r * n + c;
        index.push(k, k + n, k + 1, k + 1, k + n, k + n + 1);
      }
    }
  };
  for (let k = 0; k < lamps.length; k += 5) {
    const x = lamps[k];
    const z = lamps[k + 2];
    const rotation = lamps[k + 3];
    if (lamps[k + 4] === 0) {
      sheet(x, z, rotation, 8, WALK_ROWS, lamps[k + 1] - sample(x, z) + 0.01);
      sheet(x, z, rotation, RADIUS, ROAD_ROWS, roadY + LIFT);
    } else sheet(x, z, rotation, RADIUS, lamps[k + 4] === 2 ? OPEN_ROWS.slice(1) : OPEN_ROWS, roadY + LIFT);
  }
  const wide = position.length / 3 > 65535;
  return { position: new Float32Array(position), uv: new Uint16Array(uv), index: wide ? new Uint32Array(index) : new Uint16Array(index) };
}
