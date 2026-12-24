/**
 * [北台灣] 小地圖、全螢幕地圖上的北台灣（信義區以外）：
 * - 底圖：遠景地形的分類（海、都市、樹林、農田…，每 300 公尺一格）畫成一張小圖，放大來用
 * - 主要道路（整個北台灣，簡化過，roads.bin）：全螢幕地圖縮小看的時候畫
 * - 已經載入的格子：地面的圖（和 3D 一樣的那張）＋所有道路（中心線），放大看的時候畫
 * 信義區範圍內不畫（信義區有自己畫好的地圖）。
 */

// 和 3D 遠景地形同一組顏色（RegionWorld 的 OV_COLORS），稍微暗一點，標誌比較清楚
const BASE_COLORS = ['#7b8268', '#3e6e8b', '#7d7b77', '#3f5d31', '#87955a', '#3e6e8b', '#6f9449'];
const ROAD_STYLE = [
  // 依道路等級（regionWorker 的 ROAD_RANK）分成幾組：寬度（公尺）、顏色
  { min: 9, width: 18, color: '#f2c14e', edge: '#6b5a2a' }, // 國道、快速道路
  { min: 7, width: 13, color: '#e8e2d2', edge: '#5d5a52' }, // 省道、大馬路
  { min: 5, width: 9, color: '#d6d2c8', edge: null },
  { min: 3, width: 6, color: '#bdbab3', edge: null },
  { min: 0, width: 4, color: '#a9a7a2', edge: null },
];
// 全螢幕地圖的主要道路：等級 → 線寬（像素）、顏色
const MAJOR_STYLE = {
  5: { px: 3.2, color: '#f2c14e' },
  4: { px: 2.6, color: '#f0d27a' },
  3: { px: 2, color: '#ece6d6' },
  2: { px: 1.5, color: '#d9d4c7' },
  1: { px: 1.1, color: '#c9c5ba' },
};

export class RegionMap {
  /** fetchBytes：讀檔（會自動解 gzip），RegionWorld 給的 */
  constructor(region, fetchBytes) {
    this.region = region;
    this._fetch = fetchBytes;
    this.base = null; // 底圖 canvas
    this.roads = null; // 主要道路 [{ rank, pts: Float32Array, minX, minZ, maxX, maxZ }]
    this.labels = null; // 地名、車站、山 [種類, 名字, x, z]
    this._loading = null;
  }

  /** 整個北台灣的範圍（世界座標，公尺） */
  get bounds() {
    return this.region.bounds;
  }

  /** 主要道路、地名（全螢幕地圖用）：第一次需要時才下載 */
  loadRoads() {
    if (this._loading) return this._loading;
    this._fetch(`${this.region.base}labels.json`)
      .then((bytes) => {
        const c = this.region.core;
        const list = JSON.parse(new TextDecoder().decode(bytes));
        // 信義區裡面有自己的地點標誌：這裡不重複
        this.labels = list.filter(([, , x, z]) => !(x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ)).sort((a, b) => labelRank(b) - labelRank(a));
      })
      .catch(() => {});
    const info = this.region.m?.mapRoads;
    if (!info) return (this._loading = Promise.resolve(null));
    this._loading = this._fetch(`${this.region.base}${info.file}`)
      .then((bytes) => {
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        let pos = 0;
        const count = dv.getUint32(pos, true);
        pos += 4;
        const roads = [];
        for (let r = 0; r < count; r++) {
          const rank = dv.getUint8(pos);
          const n = dv.getUint32(pos + 1, true);
          pos += 5;
          const pts = new Float32Array(n * 2);
          let minX = Infinity;
          let minZ = Infinity;
          let maxX = -Infinity;
          let maxZ = -Infinity;
          for (let k = 0; k < n; k++) {
            const x = info.x0 + dv.getUint16(pos, true) * info.unit;
            const z = info.z0 + dv.getUint16(pos + 2, true) * info.unit;
            pos += 4;
            pts[k * 2] = x;
            pts[k * 2 + 1] = z;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (z < minZ) minZ = z;
            if (z > maxZ) maxZ = z;
          }
          roads.push({ rank, pts, minX, minZ, maxX, maxZ });
        }
        roads.sort((a, b) => a.rank - b.rank); // 大路最後畫（蓋在小路上面）
        this.roads = roads;
        return roads;
      })
      .catch((error) => {
        console.warn('[北台灣] 全螢幕地圖的道路讀不到', error);
        return null;
      });
    return this._loading;
  }

  /** 底圖：遠景地形分類，一格一個像素 */
  _baseImage() {
    if (this.base) return this.base;
    const ov = this.region.ov;
    if (!ov?.classes) return null;
    const canvas = document.createElement('canvas');
    canvas.width = ov.cols;
    canvas.height = ov.rows;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(ov.cols, ov.rows);
    const rgb = BASE_COLORS.map((hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]);
    for (let k = 0; k < ov.cols * ov.rows; k++) {
      const c = rgb[ov.classes[k]] ?? rgb[0];
      img.data[k * 4] = c[0];
      img.data[k * 4 + 1] = c[1];
      img.data[k * 4 + 2] = c[2];
      img.data[k * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    this.base = canvas;
    return canvas;
  }

  /**
   * 在已經換成世界座標的 ctx 上畫北台灣（信義區範圍外）：底圖 → 已載入格子的地面 → 道路。
   * view：要畫的範圍 { minX, minZ, maxX, maxZ }；pixelsPerMeter：現在的縮放（決定畫哪些東西、線多粗）
   */
  draw(ctx, view, pixelsPerMeter) {
    const region = this.region;
    if (!region?.ready) return;
    const c = region.core;
    ctx.save();
    ctx.beginPath();
    ctx.rect(view.minX, view.minZ, view.maxX - view.minX, view.maxZ - view.minZ);
    ctx.rect(c.minX, c.minZ, c.maxX - c.minX, c.maxZ - c.minZ);
    ctx.clip('evenodd');
    ctx.imageSmoothingEnabled = true;

    // 1) 底圖
    const base = this._baseImage();
    const ov = region.ov;
    if (base) ctx.drawImage(base, ov.x0 - ov.cell / 2, ov.z0 - ov.cell / 2, ov.cols * ov.cell, ov.rows * ov.cell);

    // 2) 已經載入的格子：地面的圖（和 3D 同一張）
    const size = region.size;
    const near = [];
    for (const t of region.tiles.values()) {
      if (t.state !== 'ready') continue;
      const x = t.i * size;
      const z = t.j * size;
      if (x > view.maxX || x + size < view.minX || z > view.maxZ || z + size < view.minZ) continue;
      near.push(t);
      const image = t.texture?.image;
      if (image && image.width) {
        try {
          ctx.drawImage(image, x, z, size, size);
        } catch {
          // 圖已經釋放（格子剛被拆掉）：跳過
        }
      }
    }

    // 3) 道路
    const detailed = pixelsPerMeter > 0.12; // 放大看：已載入格子的所有道路
    if (!detailed || near.length === 0) this._drawMajor(ctx, view, pixelsPerMeter);
    if (detailed) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      const minWidth = 1.6 / pixelsPerMeter; // 至少 1.6 像素寬，縮小時也看得到
      for (let s = ROAD_STYLE.length - 1; s >= 0; s--) {
        const style = ROAD_STYLE[s];
        if (pixelsPerMeter < 0.25 && style.min < 5) continue; // 不夠大：小巷子不畫
        for (const t of near) {
          const paths = (t.mapPaths ??= buildPaths(t.lines, t.i * size, t.j * size));
          const path = paths[s];
          if (!path) continue;
          if (style.edge) {
            ctx.strokeStyle = style.edge;
            ctx.lineWidth = Math.max(style.width + 3, minWidth * 1.8);
            ctx.stroke(path);
          }
          ctx.strokeStyle = style.color;
          ctx.lineWidth = Math.max(style.width, minWidth);
          ctx.stroke(path);
        }
      }
      // 沒載入的地方（遠的）還是畫主要道路
      if (near.length) this._drawMajor(ctx, view, pixelsPerMeter, near);
    }
    ctx.restore();
    if (detailed) this._drawTunnels(ctx, view, pixelsPerMeter);
  }

  /** 信義區裡面的隧道、地下道：信義區自己的地圖上沒有，畫成半透明的路（在地面下） */
  _drawTunnels(ctx, view, pixelsPerMeter) {
    const c = this.region.core;
    if (view.minX > c.maxX || view.maxX < c.minX || view.minZ > c.maxZ || view.maxZ < c.minZ) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(c.minX, c.minZ, c.maxX - c.minX, c.maxZ - c.minZ);
    ctx.clip();
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    for (const rec of this.region.tunnels?.tiles.values() ?? []) {
      const path = (rec.mapPath ??= rec.index.trace(new Path2D(), c));
      ctx.strokeStyle = 'rgba(40, 38, 34, 0.38)';
      ctx.lineWidth = Math.max(9, 3 / pixelsPerMeter);
      ctx.stroke(path);
      ctx.strokeStyle = 'rgba(242, 205, 120, 0.6)';
      ctx.lineWidth = Math.max(6, 1.8 / pixelsPerMeter);
      ctx.setLineDash([7, 3]);
      ctx.stroke(path);
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  /**
   * 全螢幕地圖的地名（螢幕座標）：縮小只看縣市，放大才有區、里、車站、山。重疊的不畫
   * sx / sy：世界座標 → 螢幕座標；zoom：每公尺幾個像素；reserve(x, y)：告訴地圖這裡有字了（店家標誌會避開）
   */
  drawLabels(ctx, sx, sy, zoom, W, H, reserve = null) {
    if (!this.labels) return;
    const used = new Set();
    const cellW = 64;
    const cellH = 20;
    const free = (x, y, w) => {
      const keys = [];
      for (let cx = Math.floor((x - w / 2) / cellW); cx <= Math.floor((x + w / 2) / cellW); cx++) {
        for (let cy = Math.floor((y - 9) / cellH); cy <= Math.floor((y + 9) / cellH); cy++) {
          const key = cx * 10000 + cy;
          if (used.has(key)) return null;
          keys.push(key);
        }
      }
      return keys;
    };
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    let drawn = 0;
    for (const label of this.labels) {
      const [kind, name, x, z] = label;
      const need = labelZoom(label);
      if (zoom < need) continue;
      const px = sx(x);
      const py = sy(z);
      if (px < -40 || px > W + 40 || py < -20 || py > H + 20) continue;
      const big = kind === 'place' && need < 0.01;
      const size = big ? 15 : kind === 'place' ? 12.5 : 11;
      const text = kind === 'peak' ? `▲ ${name}` : name;
      ctx.font = `${big ? 900 : 700} ${size}px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif`;
      const w = ctx.measureText(text).width + 6;
      const keys = free(px, py, w);
      if (!keys) continue;
      for (const key of keys) used.add(key);
      reserve?.(px, py);
      if (kind === 'station') {
        ctx.beginPath();
        ctx.arc(px, py - 9, 3.2, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#1d6fb8';
        ctx.lineWidth = 2;
        ctx.fill();
        ctx.stroke();
      }
      ctx.lineWidth = big ? 4 : 3;
      ctx.strokeStyle = 'rgba(18, 22, 26, 0.85)';
      ctx.strokeText(text, px, py + (kind === 'station' ? 2 : 0));
      ctx.fillStyle = kind === 'peak' ? '#d8efc4' : kind === 'station' ? '#cfe6ff' : big ? '#fff6dc' : '#f1f1ee';
      ctx.fillText(text, px, py + (kind === 'station' ? 2 : 0));
      if (++drawn >= 220) break;
    }
    ctx.restore();
  }

  /** (x, z) 是哪裡（點地圖上的一點時用）：車站、山就在旁邊時用它，不然用最近的地名；都很遠就回傳 null */
  placeNear(x, z) {
    let best = null;
    let bestScore = Infinity;
    for (const [kind, name, px, pz] of this.labels ?? []) {
      const d = Math.hypot(px - x, pz - z);
      if (d > (kind === 'place' ? 5000 : 400)) continue;
      const score = kind === 'place' ? d + 400 : d;
      if (score >= bestScore) continue;
      bestScore = score;
      best = kind === 'station' && !/[站場]$/.test(name) ? `${name}站` : name;
    }
    return best;
  }

  /** 主要道路（整個北台灣）；skipTiles：這些格子裡已經畫了詳細的道路，主要道路就不重複畫 */
  _drawMajor(ctx, view, pixelsPerMeter, skipTiles = null) {
    if (!this.roads) {
      this.loadRoads();
      return;
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    const size = this.region.size;
    const inSkipped = skipTiles ? new Set(skipTiles.map((t) => `${t.i},${t.j}`)) : null;
    // 同一個等級的路放在同一條 path 裡，一次畫完（一條一條畫很慢）
    let current = -1;
    const flush = () => {
      if (current >= 0) ctx.stroke();
    };
    for (const r of this.roads) {
      if (r.minX > view.maxX || r.maxX < view.minX || r.minZ > view.maxZ || r.maxZ < view.minZ) continue;
      if (pixelsPerMeter < 0.006 && r.rank < 3) continue; // 縮到很小：只畫大路
      if (inSkipped) {
        // 整條路都在已經畫好的格子裡：跳過
        const a = `${Math.floor(r.minX / size)},${Math.floor(r.minZ / size)}`;
        const b = `${Math.floor(r.maxX / size)},${Math.floor(r.maxZ / size)}`;
        if (inSkipped.has(a) && inSkipped.has(b)) continue;
      }
      if (r.rank !== current) {
        flush();
        current = r.rank;
        const style = MAJOR_STYLE[r.rank] ?? MAJOR_STYLE[1];
        ctx.strokeStyle = style.color;
        ctx.lineWidth = style.px / pixelsPerMeter;
        ctx.beginPath();
      }
      const p = r.pts;
      ctx.moveTo(p[0], p[1]);
      for (let k = 2; k < p.length; k += 2) ctx.lineTo(p[k], p[k + 1]);
    }
    flush();
  }
}

/** 地名放大到多少（每公尺幾個像素）才畫 */
function labelZoom([kind, name]) {
  if (kind === 'place') {
    if (/[市縣]$/.test(name)) return 0;
    if (/[區鎮鄉]$/.test(name)) return 0.009;
    return 0.06;
  }
  if (kind === 'peak') return 0.035;
  if (kind === 'station') return /客運|轉運|公車|巴士/.test(name) ? 0.2 : 0.05;
  return 1;
}

/** 重要的地名先畫（重疊時留下來的是重要的） */
function labelRank(label) {
  return -labelZoom(label);
}

/** 一格的道路中心線（regionWorker 給的 [等級, 點數, x, z, …]，格子裡的座標）→ 依 ROAD_STYLE 分組的 Path2D（世界座標） */
function buildPaths(lines, ox, oz) {
  const paths = ROAD_STYLE.map(() => null);
  if (!lines) return paths;
  let k = 0;
  while (k < lines.length) {
    const rank = lines[k];
    const n = lines[k + 1];
    const s = ROAD_STYLE.findIndex((style) => rank >= style.min);
    const path = (paths[s] ??= new Path2D());
    for (let q = 0; q < n; q++) {
      const x = lines[k + 2 + q * 2] + ox;
      const z = lines[k + 3 + q * 2] + oz;
      if (q === 0) path.moveTo(x, z);
      else path.lineTo(x, z);
    }
    k += 2 + n * 2;
  }
  return paths;
}
