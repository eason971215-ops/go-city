import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from 'three';
import { createRandom } from '../utils/random.js';

/**
 * 程式產生的材質貼圖（不需要下載任何圖片檔）。
 *
 * 建築外牆貼圖：一張圖 = 8 個開間（每間 3 公尺）× 8 層樓（每層 3.5 公尺），
 * 貼到牆上時會依照實際尺寸重複，所以窗戶大小永遠符合比例。
 */
export const FACADE_LAYOUT = { columns: 8, rows: 8, bayWidth: 3, floorHeight: 3.5 };

const CELL = 64; // 每個窗格在貼圖上的像素
export const FACADE_CELL = CELL; // [建築細節]
const FACADE_SIZE = CELL * FACADE_LAYOUT.columns;

function createCanvas(width, height = width) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

const gray = (value) => {
  const c = Math.round(Math.min(1, Math.max(0, value)) * 255);
  return `rgb(${c}, ${c}, ${c})`;
};

const hsl = (h, s, l) => `hsl(${h}, ${s}%, ${l}%)`;

/** 加上細微顆粒，讓表面看起來不那麼塑膠 */
function addGrain(ctx, size, strength, rand) {
  const image = ctx.getImageData(0, 0, size, size);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    const n = (rand.next() - 0.5) * strength;
    data[i] += n;
    data[i + 1] += n;
    data[i + 2] += n;
  }
  ctx.putImageData(image, 0, 0);
}

function toTexture(canvas, { srgb = true, anisotropy = 1 } = {}) {
  const texture = new CanvasTexture(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  if (srgb) texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = anisotropy;
  return texture;
}

// ---------- 建築外牆 ----------

// 晚上窗戶的燈光顏色（色相、彩度、亮度）：住家偏暖色，辦公室偏白
const GLOW_COLORS = {
  warm: [[42, 85, 62], [36, 80, 56], [48, 75, 70], [30, 70, 50]],
  office: [[50, 40, 78], [205, 35, 74], [45, 60, 70], [200, 25, 82]],
};

/** 夜景貼圖：有些窗戶亮著燈（沒亮的地方是黑色，不會發光） */
function paintGlow(ctx, rand, x, y, w, h, chance, palette) {
  if (!rand.chance(chance)) return;
  const [hue, sat, light] = rand.pick(GLOW_COLORS[palette]);
  const l = light * rand.range(0.7, 1.05);
  const gradient = ctx.createLinearGradient(0, y, 0, y + h);
  gradient.addColorStop(0, hsl(hue, sat, l * 0.8));
  gradient.addColorStop(1, hsl(hue, sat, l));
  ctx.fillStyle = gradient;
  ctx.fillRect(x, y, w, h);
  if (rand.chance(0.25)) {
    // 窗簾拉下一半
    ctx.fillStyle = hsl(hue, sat * 0.6, l * 0.45);
    ctx.fillRect(x, y, w, h * rand.range(0.25, 0.6));
  }
}

function drawGlassFacade(color, rough, glow, rand, glowRand) {
  const frame = '#1c2531';
  color.fillStyle = frame;
  color.fillRect(0, 0, FACADE_SIZE, FACADE_SIZE);
  rough.fillStyle = gray(0.45);
  rough.fillRect(0, 0, FACADE_SIZE, FACADE_SIZE);

  for (let row = 0; row < FACADE_LAYOUT.rows; row++) {
    for (let col = 0; col < FACADE_LAYOUT.columns; col++) {
      const x = col * CELL;
      const y = row * CELL;
      // 每層樓底部的樓板帶
      color.fillStyle = '#2a3644';
      color.fillRect(x, y + CELL - 10, CELL, 10);
      // 玻璃帷幕（每片亮度略有不同，模擬反光）
      const light = 30 + rand.range(-5, 9) + (rand.chance(0.08) ? 14 : 0);
      const hue = 203 + rand.range(-6, 6);
      const gradient = color.createLinearGradient(0, y, 0, y + CELL - 10);
      gradient.addColorStop(0, hsl(hue, 32, light + 10));
      gradient.addColorStop(1, hsl(hue + 4, 30, light - 6));
      color.fillStyle = gradient;
      color.fillRect(x + 2, y + 2, CELL - 4, CELL - 13);
      color.fillStyle = frame;
      color.fillRect(x + CELL / 2 - 1, y + 2, 2, CELL - 13);
      rough.fillStyle = gray(rand.range(0.05, 0.14));
      rough.fillRect(x + 2, y + 2, CELL - 4, CELL - 13);
      paintGlow(glow, glowRand, x + 2, y + 2, CELL - 4, CELL - 13, 0.42, 'office');
      glow.fillStyle = '#000';
      glow.fillRect(x + CELL / 2 - 1, y + 2, 2, CELL - 13);
    }
  }
}

function drawOfficeFacade(color, rough, glow, rand, glowRand) {
  color.fillStyle = '#d2cbbb';
  color.fillRect(0, 0, FACADE_SIZE, FACADE_SIZE);
  addGrain(color, FACADE_SIZE, 14, rand);
  rough.fillStyle = gray(0.88);
  rough.fillRect(0, 0, FACADE_SIZE, FACADE_SIZE);

  for (let row = 0; row < FACADE_LAYOUT.rows; row++) {
    for (let col = 0; col < FACADE_LAYOUT.columns; col++) {
      const x = col * CELL;
      const y = row * CELL;
      const glassX = x + 9;
      const glassY = y + 11;
      const glassW = CELL - 18;
      const glassH = CELL - 27;
      const light = 20 + rand.range(0, 12);

      color.fillStyle = '#bcb4a3'; // 樓層分隔帶
      color.fillRect(x, y + CELL - 7, CELL, 7);
      color.fillStyle = '#7d848c'; // 窗框
      color.fillRect(x + 7, y + 9, CELL - 14, CELL - 23);
      color.fillStyle = hsl(208, 20, light);
      color.fillRect(glassX, glassY, glassW, glassH);
      if (rand.chance(0.18)) {
        // 拉下一半的百葉窗
        color.fillStyle = hsl(38, 14, 66 + rand.range(-6, 6));
        color.fillRect(glassX, glassY, glassW, glassH * rand.range(0.3, 0.8));
      }
      color.fillStyle = '#7d848c';
      color.fillRect(x + CELL / 2 - 1, glassY, 2, glassH);
      rough.fillStyle = gray(0.12);
      rough.fillRect(glassX, glassY, glassW, glassH);
      paintGlow(glow, glowRand, glassX, glassY, glassW, glassH, 0.38, glowRand.chance(0.5) ? 'office' : 'warm');
      glow.fillStyle = '#000';
      glow.fillRect(x + CELL / 2 - 1, glassY, 2, glassH);
    }
  }
}

function drawBrickFacade(color, rough, glow, rand, glowRand) {
  color.fillStyle = '#b9ab9b'; // 磚縫
  color.fillRect(0, 0, FACADE_SIZE, FACADE_SIZE);
  for (let y = 0; y < FACADE_SIZE; y += 4) {
    const offset = (y / 4) % 2 === 0 ? 0 : 4;
    for (let x = -offset; x < FACADE_SIZE; x += 8) {
      color.fillStyle = hsl(12 + rand.range(-4, 5), 45 + rand.range(-6, 6), 34 + rand.range(-5, 5));
      color.fillRect(x, y, 7, 3);
    }
  }
  rough.fillStyle = gray(0.92);
  rough.fillRect(0, 0, FACADE_SIZE, FACADE_SIZE);

  for (let row = 0; row < FACADE_LAYOUT.rows; row++) {
    for (let col = 0; col < FACADE_LAYOUT.columns; col++) {
      const wx = col * CELL + 15;
      const wy = row * CELL + 12;
      const ww = CELL - 30;
      const wh = CELL - 26;
      color.fillStyle = '#e7e1d5'; // 白色窗框
      color.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);
      color.fillStyle = hsl(210, 18, 20 + rand.range(0, 12));
      color.fillRect(wx, wy, ww, wh);
      color.fillStyle = '#e7e1d5'; // 十字窗格
      color.fillRect(wx + ww / 2 - 1, wy, 2, wh);
      color.fillRect(wx, wy + wh * 0.45, ww, 2);
      color.fillStyle = '#cfc5b6'; // 窗台
      color.fillRect(wx - 5, wy + wh + 3, ww + 10, 4);
      rough.fillStyle = gray(0.15);
      rough.fillRect(wx, wy, ww, wh);
      paintGlow(glow, glowRand, wx, wy, ww, wh, 0.45, 'warm');
      glow.fillStyle = '#000';
      glow.fillRect(wx + ww / 2 - 1, wy, 2, wh);
      glow.fillRect(wx, wy + wh * 0.45, ww, 2);
    }
  }
}

/**
 * 台灣公寓外牆：二丁掛磁磚、加裝鐵窗（上面有遮雨棚、裡面放盆栽）、陽台（晾衣服）、窗型冷氣。
 * 底色是淺米色，每棟樓會再乘上自己的顏色（米白、淺灰、粉紅磚、淡綠…）。
 */
function drawApartmentFacade(color, rough, glow, rand, glowRand, layout) {
  const cells = (layout.cells = []); // [建築細節] 記下每一格畫了什麼（BuildingDetails 照著做出立體的鐵窗、陽台、冷氣）
  color.fillStyle = '#ddd6ca';
  color.fillRect(0, 0, FACADE_SIZE, FACADE_SIZE);
  // 磁磚縫：橫縫每 3 像素、直縫交錯
  color.fillStyle = 'rgba(110, 100, 88, 0.16)';
  for (let y = 0; y < FACADE_SIZE; y += 3) {
    color.fillRect(0, y, FACADE_SIZE, 1);
    const offset = (y / 3) % 2 === 0 ? 0 : 6;
    for (let x = offset; x < FACADE_SIZE; x += 12) color.fillRect(x, y, 1, 3);
  }
  addGrain(color, FACADE_SIZE, 12, rand);
  rough.fillStyle = gray(0.8);
  rough.fillRect(0, 0, FACADE_SIZE, FACADE_SIZE);
  // 雨水留下的污漬（從窗台往下流）
  for (let i = 0; i < 26; i++) {
    const x = rand.range(0, FACADE_SIZE);
    const y = rand.range(0, FACADE_SIZE);
    const gradient = color.createLinearGradient(0, y, 0, y + 40);
    gradient.addColorStop(0, 'rgba(70, 64, 56, 0.16)');
    gradient.addColorStop(1, 'rgba(70, 64, 56, 0)');
    color.fillStyle = gradient;
    color.fillRect(x, y, rand.range(3, 9), 40);
  }

  const awnings = ['#5f8fae', '#6f9b69', '#d6d6cf', '#b36a4b', '#4f6f8f'];
  const clothes = ['#c8413b', '#3c6fb4', '#e9e4d8', '#e3b33d', '#7a5aa0', '#2f2f33'];
  for (let row = 0; row < FACADE_LAYOUT.rows; row++) {
    for (let col = 0; col < FACADE_LAYOUT.columns; col++) {
      const x = col * CELL;
      const y = row * CELL;
      color.fillStyle = 'rgba(90, 82, 72, 0.22)'; // 樓板線
      color.fillRect(x, y + CELL - 3, CELL, 3);
      const kind = rand.next();
      const cell = (cells[row * FACADE_LAYOUT.columns + col] = { kind: 'grille', ac: null });
      if (kind < 0.5) {
        // 鐵窗：窗戶外面一個凸出的鐵籠，上面有遮雨棚
        const wx = x + 9;
        const wy = y + 16;
        const ww = CELL - 18;
        const wh = 30;
        color.fillStyle = '#9ea2a3'; // 鋁窗框
        color.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);
        color.fillStyle = hsl(205, 14, 22 + rand.range(0, 10));
        color.fillRect(wx, wy, ww, wh);
        if (rand.chance(0.5)) {
          color.fillStyle = hsl(rand.range(20, 60), 25, rand.range(55, 75)); // 窗簾
          color.fillRect(wx + rand.range(0, ww * 0.5), wy, ww * rand.range(0.3, 0.5), wh);
        }
        rough.fillStyle = gray(0.15);
        rough.fillRect(wx, wy, ww, wh);
        paintGlow(glow, glowRand, wx, wy, ww, wh, 0.42, 'warm');
        // 鐵窗欄杆
        const bar = rand.chance(0.7) ? '#d2d3cf' : '#6d5f52';
        color.fillStyle = bar;
        glow.fillStyle = '#000';
        for (let bx = wx - 2; bx <= wx + ww + 1; bx += 4) {
          color.fillRect(bx, wy - 2, 1, wh + 5);
          glow.fillRect(bx, wy - 2, 1, wh + 5);
        }
        color.fillRect(wx - 3, wy - 3, ww + 6, 2);
        color.fillRect(wx - 3, wy + wh * 0.55, ww + 6, 1);
        color.fillRect(wx - 3, wy + wh + 1, ww + 6, 2);
        if (rand.chance(0.4)) {
          // 盆栽
          for (let k = 0; k < 3; k++) {
            color.fillStyle = hsl(rand.range(90, 130), 40, rand.range(25, 40));
            color.beginPath();
            color.arc(wx + rand.range(4, ww - 4), wy + wh - 3, rand.range(2.5, 4.5), 0, Math.PI * 2);
            color.fill();
          }
        }
        // 遮雨棚（浪板）
        color.fillStyle = rand.pick(awnings);
        color.fillRect(wx - 5, wy - 9, ww + 10, 6);
        color.fillStyle = 'rgba(0, 0, 0, 0.2)';
        for (let bx = wx - 5; bx < wx + ww + 5; bx += 3) color.fillRect(bx, wy - 9, 1, 6);
        color.fillStyle = 'rgba(0, 0, 0, 0.25)'; // 遮雨棚的影子
        color.fillRect(wx - 3, wy - 3, ww + 6, 2);
      } else if (kind < 0.74) {
        // 陽台：下半是矮牆，上半是落地窗，常常晾著衣服
        cell.kind = 'balcony';
        const bx = x + 5;
        const by = y + 8;
        const bw = CELL - 10;
        color.fillStyle = hsl(30, 8, 16 + rand.range(0, 8));
        color.fillRect(bx, by, bw, 34);
        color.fillStyle = hsl(205, 12, 30 + rand.range(0, 8));
        color.fillRect(bx + 4, by + 4, bw - 8, 26);
        rough.fillStyle = gray(0.2);
        rough.fillRect(bx, by, bw, 34);
        paintGlow(glow, glowRand, bx + 4, by + 4, bw - 8, 26, 0.36, 'warm');
        if (rand.chance(0.6)) {
          // 曬衣桿上的衣服
          color.fillStyle = '#8d8f90';
          color.fillRect(bx + 2, by + 5, bw - 4, 1);
          for (let cx = bx + 4; cx < bx + bw - 8; cx += rand.range(6, 10)) {
            color.fillStyle = rand.pick(clothes);
            const cw = rand.range(4, 7);
            const ch = rand.range(8, 15);
            color.fillRect(cx, by + 6, cw, ch);
            glow.fillStyle = '#000';
            glow.fillRect(cx, by + 6, cw, ch);
          }
        }
        // 矮牆（磁磚顏色稍深）
        color.fillStyle = '#cfc6b8';
        color.fillRect(bx - 2, by + 30, bw + 4, CELL - 41);
        color.fillStyle = 'rgba(0, 0, 0, 0.12)';
        color.fillRect(bx - 2, by + 30, bw + 4, 2);
        glow.fillStyle = '#000';
        glow.fillRect(bx - 2, by + 30, bw + 4, CELL - 41);
      } else if (kind < 0.9) {
        // 一般鋁窗加窗型冷氣
        cell.kind = 'window';
        cell.ac = { x: CELL - 17, y: 30 };
        const wx = x + 12;
        const wy = y + 14;
        const ww = CELL - 30;
        const wh = 28;
        color.fillStyle = '#a6aaab';
        color.fillRect(wx - 2, wy - 2, ww + 4, wh + 4);
        color.fillStyle = hsl(205, 14, 24 + rand.range(0, 10));
        color.fillRect(wx, wy, ww, wh);
        color.fillStyle = '#a6aaab';
        color.fillRect(wx + ww / 2 - 1, wy, 2, wh);
        rough.fillStyle = gray(0.15);
        rough.fillRect(wx, wy, ww, wh);
        paintGlow(glow, glowRand, wx, wy, ww, wh, 0.42, 'warm');
        glow.fillStyle = '#000';
        glow.fillRect(wx + ww / 2 - 1, wy, 2, wh);
        drawAirConditioner(color, glow, x + CELL - 17, y + 30);
      } else {
        // 小窗（浴室、樓梯間）與冷氣室外機
        cell.kind = 'small';
        const wx = x + 22;
        const wy = y + 18;
        color.fillStyle = '#a6aaab';
        color.fillRect(wx - 1, wy - 1, 20, 14);
        color.fillStyle = hsl(200, 10, 45);
        color.fillRect(wx, wy, 18, 12);
        paintGlow(glow, glowRand, wx, wy, 18, 12, 0.25, 'warm');
        if (rand.chance(0.7)) {
          drawAirConditioner(color, glow, x + 8, y + 40);
          cell.ac = { x: 8, y: 40 };
        }
      }
    }
  }
}

/** 冷氣室外機：米白色的箱子，正面有風扇格柵 */
function drawAirConditioner(color, glow, x, y) {
  color.fillStyle = 'rgba(0, 0, 0, 0.25)';
  color.fillRect(x + 1, y + 1, 14, 10);
  color.fillStyle = '#e9e5db';
  color.fillRect(x, y, 14, 10);
  color.fillStyle = '#8e8c86';
  for (let k = 1; k < 9; k += 2) color.fillRect(x + 2, y + k, 7, 1);
  color.fillRect(x - 1, y + 10, 16, 1); // 鐵架
  glow.fillStyle = '#000';
  glow.fillRect(x - 1, y, 16, 11);
}

const FACADE_PAINTERS = { glass: drawGlassFacade, office: drawOfficeFacade, brick: drawBrickFacade, apartment: drawApartmentFacade };

// ---------- 地面 ----------

function createAsphalt(rand, anisotropy) {
  const size = 256;
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#56575a';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 60; i++) {
    const tone = rand.chance(0.5) ? '0, 0, 0' : '255, 255, 255';
    ctx.fillStyle = `rgba(${tone}, ${rand.range(0.02, 0.05)})`;
    ctx.beginPath();
    ctx.arc(rand.range(0, size), rand.range(0, size), rand.range(8, 40), 0, Math.PI * 2);
    ctx.fill();
  }
  addGrain(ctx, size, 26, rand);
  return toTexture(canvas, { anisotropy });
}

function createSidewalk(rand, anisotropy) {
  const size = 256;
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#bab5ab';
  ctx.fillRect(0, 0, size, size);
  addGrain(ctx, size, 16, rand);
  ctx.fillStyle = 'rgba(80, 74, 66, 0.35)'; // 地磚縫（每塊 1.5 公尺）
  for (let i = 0; i < 4; i++) {
    ctx.fillRect(i * 64, 0, 2, size);
    ctx.fillRect(0, i * 64, size, 2);
  }
  return toTexture(canvas, { anisotropy });
}

function createGrass(rand, anisotropy) {
  const size = 256;
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#58803a';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 2600; i++) {
    ctx.fillStyle = hsl(rand.range(82, 105), rand.range(35, 55), rand.range(22, 40));
    ctx.fillRect(rand.range(0, size), rand.range(0, size), 1, 3);
  }
  addGrain(ctx, size, 18, rand);
  return toTexture(canvas, { anisotropy });
}

function createRoof(rand, anisotropy) {
  const size = 256;
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#8c8984';
  ctx.fillRect(0, 0, size, size);
  for (let i = 0; i < 30; i++) {
    ctx.fillStyle = `rgba(40, 38, 35, ${rand.range(0.03, 0.08)})`;
    ctx.fillRect(rand.range(0, size), rand.range(0, size), rand.range(10, 60), rand.range(10, 60));
  }
  addGrain(ctx, size, 22, rand);
  return toTexture(canvas, { anisotropy });
}

/** 地形細節貼圖：接近白色的雜訊，會乘上地形本身的顏色 */
function createTerrainDetail(rand, anisotropy) {
  const size = 256;
  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ececec';
  ctx.fillRect(0, 0, size, size);
  addGrain(ctx, size, 40, rand);
  return toTexture(canvas, { srgb: false, anisotropy });
}

export function createTextureSet(seed, anisotropy = 1) {
  const rand = createRandom(seed ^ 0x5f3759df);
  const glowRand = createRandom(seed ^ 0x2545f491); // 夜景窗戶用自己的亂數，白天的外觀不受影響

  const facades = {};
  for (const [style, paint] of Object.entries(FACADE_PAINTERS)) {
    const colorCanvas = createCanvas(FACADE_SIZE);
    const roughCanvas = createCanvas(FACADE_SIZE);
    const glowCanvas = createCanvas(FACADE_SIZE);
    const glow = glowCanvas.getContext('2d');
    glow.fillStyle = '#000';
    glow.fillRect(0, 0, FACADE_SIZE, FACADE_SIZE);
    const layout = {};
    paint(colorCanvas.getContext('2d'), roughCanvas.getContext('2d'), glow, rand, glowRand, layout);
    facades[style] = {
      cells: layout.cells ?? null, // [建築細節] 貼圖每一格的內容（目前只有公寓有）
      map: toTexture(colorCanvas, { anisotropy }),
      roughnessMap: toTexture(roughCanvas, { srgb: false, anisotropy }),
      emissiveMap: toTexture(glowCanvas, { anisotropy }),
    };
  }

  return {
    facades,
    asphalt: createAsphalt(rand, anisotropy),
    sidewalk: createSidewalk(rand, anisotropy),
    grass: createGrass(rand, anisotropy),
    roof: createRoof(rand, anisotropy),
    terrainDetail: createTerrainDetail(rand, anisotropy),
  };
}
