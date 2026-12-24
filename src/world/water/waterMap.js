// [水面] 一格地圖（1 公里）裡哪裡是水、水往哪裡流。背景執行緒（regionWorker.js）算，畫面和游泳用同一份。
export const FLOW_CELLS = 64; // 水流圖每邊幾格
export const FLOW_SCALE = 2; // 水流圖的 ±1 是每秒幾公尺
const MIN_WIDTH = 5; // 比這個窄的小溪、水溝只有畫在地上，不能游泳
const REACH = 800; // 離河道中線多遠還有水流

/** 回傳 { size, mask（0～255：這一點是水的比例）, flow（兩個一組：往東、往南，128 是不動） }；沒有水回傳 null */
export function waterMap(tile, cfg, size) {
  const areas = tile.areas.filter((a) => cfg.areaClasses[a.cls] === 'water');
  const lines = tile.lines.filter((l) => l.width >= MIN_WIDTH && cfg.lineClasses[l.cls].startsWith('water:'));
  if (!areas.length && !lines.length) return null;
  const scale = size / cfg.tile;
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const trace = (p) => {
    ctx.moveTo(p[0] * scale, p[1] * scale);
    for (let k = 2; k < p.length; k += 2) ctx.lineTo(p[k] * scale, p[k + 1] * scale);
  };
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#fff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const a of areas) {
    ctx.beginPath();
    for (const { p } of a.rings) {
      trace(p);
      ctx.closePath();
    }
    ctx.fill('evenodd');
  }
  for (const l of lines) {
    ctx.lineWidth = l.width * scale;
    ctx.beginPath();
    trace(l.p);
    ctx.stroke();
  }
  // 地面上的馬路從水上面過去（下面是涵洞）：那裡不是水
  ctx.globalCompositeOperation = 'destination-out';
  for (const r of tile.roads) {
    if (r.bridge || r.ghost || r.deck) continue;
    ctx.lineWidth = (r.width + 1) * scale;
    ctx.beginPath();
    trace(r.p);
    ctx.stroke();
  }
  const data = ctx.getImageData(0, 0, size, size).data;
  const mask = new Uint8Array(size * size);
  let any = false;
  for (let k = 0; k < mask.length; k++) {
    mask[k] = data[k * 4 + 3];
    any ||= mask[k] > 128;
  }
  return any ? { size, mask, flow: flowField(lines, cfg.tile) } : null;
}

/** 河道中線的方向就是水流的方向（OpenStreetMap 的河川是從上游畫到下游） */
function flowField(lines, tileSize) {
  const n = FLOW_CELLS;
  const flow = new Uint8Array(n * n * 2).fill(128);
  if (!lines.length) return flow;
  const cell = tileSize / n;
  for (let gz = 0; gz < n; gz++) {
    for (let gx = 0; gx < n; gx++) {
      const x = (gx + 0.5) * cell;
      const z = (gz + 0.5) * cell;
      let sx = 0;
      let sz = 0;
      let sum = 0;
      let nearest = Infinity;
      for (const { p } of lines) {
        for (let k = 0; k + 3 < p.length; k += 2) {
          const dx = p[k + 2] - p[k];
          const dz = p[k + 3] - p[k + 1];
          const len = Math.hypot(dx, dz);
          if (len < 0.01) continue;
          const u = Math.min(1, Math.max(0, ((x - p[k]) * dx + (z - p[k + 1]) * dz) / (len * len)));
          const d = Math.hypot(x - p[k] - dx * u, z - p[k + 1] - dz * u);
          if (d > REACH) continue;
          nearest = Math.min(nearest, d);
          const w = len / (d + 8) ** 3; // 近的那幾段說了算，轉彎的地方平滑地轉
          sx += (dx / len) * w;
          sz += (dz / len) * w;
          sum += w;
        }
      }
      if (!sum) continue;
      // 靠近格子邊緣慢慢變成 0：隔壁那一格的水流可能不一樣，這樣才沒有接縫
      const edge = Math.min(1, Math.min(x, z, tileSize - x, tileSize - z) / 70);
      const speed = 1.1 * (1 - (nearest / REACH) ** 2) * (edge * edge * (3 - 2 * edge));
      const k = (gz * n + gx) * 2;
      const length = Math.hypot(sx, sz) || 1;
      flow[k] = Math.round(128 + (sx / length) * (speed / FLOW_SCALE) * 127);
      flow[k + 1] = Math.round(128 + (sz / length) * (speed / FLOW_SCALE) * 127);
    }
  }
  return flow;
}
