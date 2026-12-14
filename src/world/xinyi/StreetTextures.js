import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from 'three';
import { createRandom } from '../../utils/random.js';

const FONT = '"Microsoft JhengHei", "PingFang TC", "Noto Sans CJK TC", "Noto Sans TC", "Heiti TC", sans-serif';

/** 虛構的店名（一般的行業名稱，不使用真實品牌） */
const SHOP_NAMES = [
  '阿美髮廊', '老王牛肉麵', '日日藥局', '安心牙醫', '永福五金行', '幸福烘焙坊', '大眾眼鏡', '明星補習班',
  '好味便當', '長青中醫', '嘉嘉服飾', '旺來水果行', '阿婆豆花', '鴻運彩券行', '飛達機車行', '平價自助餐',
  '家庭理髮', '麻辣火鍋', '養生按摩', '鍋貼水餃', '古早味滷肉飯', '晨光早餐', '手機通訊行', '房屋仲介',
  '動物醫院', '瑜珈教室', '書局文具', '鮮花坊', '水電行', '鐵板燒', '小籠湯包', '茶飲專賣',
];
const SHORT_NAMES = [
  '早餐店', '牛肉麵', '自助餐', '眼鏡行', '藥局', '髮廊', '五金行', '機車行',
  '便當', '診所', '洗衣店', '麵包店', '豆花', '火鍋', '咖啡', '小吃部',
];
/** 招牌配色：底色、字色 */
const SIGN_COLORS = [
  ['#c8102e', '#ffffff'], ['#ffffff', '#c8102e'], ['#ffd400', '#1a1a1a'], ['#0b4ea2', '#ffffff'],
  ['#ffffff', '#0b4ea2'], ['#1f7a3a', '#ffffff'], ['#f28c00', '#ffffff'], ['#f4f1e8', '#1a1a1a'],
  ['#6a1b9a', '#ffffff'], ['#e91e63', '#ffffff'], ['#111111', '#ffd400'], ['#00838f', '#ffffff'],
];

function canvas(width, height) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

function texture(c, anisotropy) {
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
}

/** 畫布上的一塊（像素）→ 貼圖座標（畫布的上方是 v = 1） */
function rect(x, y, w, h, size, height = size) {
  return { u0: x / size, u1: (x + w) / size, v0: 1 - (y + h) / height, v1: 1 - y / height };
}

function drawVerticalSign(ctx, x, y, w, h, name, [bg, fg]) {
  ctx.fillStyle = bg;
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
  ctx.strokeStyle = fg;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = 3;
  ctx.strokeRect(x + 7, y + 7, w - 14, h - 14);
  ctx.globalAlpha = 1;
  const chars = [...name];
  const room = h - 44;
  const step = room / chars.length;
  ctx.font = `bold ${Math.min(44, step * 0.86)}px ${FONT}`;
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  chars.forEach((ch, k) => ctx.fillText(ch, x + w / 2, y + 22 + step * (k + 0.5)));
}

function drawHorizontalSign(ctx, x, y, w, h, name, [bg, fg], rand) {
  ctx.fillStyle = bg;
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
  // 招牌下緣一條色帶
  ctx.fillStyle = fg;
  ctx.globalAlpha = 0.25;
  ctx.fillRect(x + 2, y + h - 12, w - 4, 6);
  ctx.globalAlpha = 1;
  let size = 38;
  ctx.font = `bold ${size}px ${FONT}`;
  while (ctx.measureText(name).width > w - 30 && size > 18) {
    size -= 2;
    ctx.font = `bold ${size}px ${FONT}`;
  }
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, x + w / 2 + (rand.chance(0.5) ? 0 : 8), y + h / 2 - 3);
}

/** 店面（1 樓）的 8 種樣子：鐵捲門、玻璃店面、小吃店、明亮的商店、機車行、藥局、半開的鐵捲門 */
function drawShopfront(ctx, glow, x, y, s, variant, rand) {
  const box = (c, gx, gy, w, h, color, light = 0) => {
    c.fillStyle = color;
    c.fillRect(x + gx, y + gy, w, h);
    if (light > 0) {
      glow.globalAlpha = light;
      glow.fillStyle = color;
      glow.fillRect(x + gx, y + gy, w, h);
      glow.globalAlpha = 1;
    }
  };
  const shutter = (top, bottom, base) => {
    box(ctx, 4, top, s - 8, bottom - top, base);
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    for (let gy = top + 4; gy < bottom; gy += 7) ctx.fillRect(x + 4, y + gy, s - 8, 2);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    for (let gy = top + 6; gy < bottom; gy += 7) ctx.fillRect(x + 4, y + gy, s - 8, 1);
    box(ctx, 4, bottom - 8, s - 8, 8, 'rgba(40,40,40,0.55)');
  };
  const interior = (top, bottom, wall, light) => {
    box(ctx, 4, top, s - 8, bottom - top, wall, light);
    // 貨架與商品
    for (let gy = top + 24; gy < bottom - 30; gy += 34) {
      box(ctx, 14, gy, s - 28, 4, '#8a8a8a', light * 0.6);
      for (let gx = 16; gx < s - 24; gx += rand.int(9, 16)) {
        const h = rand.int(10, 22);
        box(ctx, gx, gy - h, rand.int(6, 10), h, `hsl(${rand.int(0, 360)}, ${rand.int(40, 80)}%, ${rand.int(40, 70)}%)`, light * 0.8);
      }
    }
  };
  // 上方的樑
  box(ctx, 0, 0, s, 18, '#4a4844');
  box(ctx, 0, 18, 4, s - 18, '#5a5853');
  box(ctx, s - 4, 18, 4, s - 18, '#5a5853');
  switch (variant) {
    case 0:
      shutter(18, s, '#a9adb0');
      break;
    case 1:
      shutter(18, s, rand.pick(['#6f8f86', '#7d93ad', '#b59a72']));
      break;
    case 2: {
      interior(18, s, '#efe6d2', 0.75);
      // 鋁門窗框
      for (const gx of [4, s / 3, (2 * s) / 3, s - 8]) box(ctx, gx, 18, 4, s - 18, '#c9ccce');
      box(ctx, 4, 18, s - 8, 4, '#c9ccce');
      box(ctx, s / 3 + 4, 30, s / 3 - 4, s - 30, 'rgba(60,70,80,0.35)');
      break;
    }
    case 3: {
      // 小吃店：開放式，裡面是廚房和菜單
      box(ctx, 4, 18, s - 8, s - 18, '#3b2f28', 0.5);
      for (let k = 0; k < 4; k++) box(ctx, 14 + k * 58, 30, 50, 46, rand.pick(['#f4efe0', '#ffe28a', '#ffffff']), 0.9);
      ctx.fillStyle = '#c8102e';
      for (let k = 0; k < 4; k++) for (let r = 0; r < 4; r++) ctx.fillRect(x + 20 + k * 58, y + 38 + r * 10, rand.int(20, 38), 4);
      box(ctx, 4, s - 70, s - 8, 70, '#b9bcbe', 0.35); // 不鏽鋼工作台
      box(ctx, 4, s - 74, s - 8, 6, '#e2e4e5', 0.5);
      // 紅燈籠
      for (const gx of [24, s - 44]) {
        ctx.fillStyle = '#d32222';
        ctx.beginPath();
        ctx.ellipse(x + gx + 10, y + 34, 12, 15, 0, 0, Math.PI * 2);
        ctx.fill();
        glow.fillStyle = '#ff3a2a';
        glow.beginPath();
        glow.ellipse(x + gx + 10, y + 34, 12, 15, 0, 0, Math.PI * 2);
        glow.fill();
      }
      break;
    }
    case 4: {
      interior(18, s, '#fbfbf7', 1);
      for (let k = 0; k < 3; k++) box(ctx, 20 + k * 78, 26, 60, 30, `hsl(${rand.int(0, 360)}, 70%, 55%)`, 0.9);
      box(ctx, s / 2 - 30, 70, 60, s - 70, 'rgba(70,90,110,0.3)');
      break;
    }
    case 5: {
      // 機車行／五金行：開放式，裡面暗暗的，有輪胎和箱子
      box(ctx, 4, 18, s - 8, s - 18, '#2f2d2a', 0.25);
      for (let k = 0; k < 5; k++) {
        ctx.fillStyle = '#151515';
        ctx.beginPath();
        ctx.arc(x + 30 + k * 46, y + s - 40, 18, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let k = 0; k < 6; k++) box(ctx, rand.int(10, s - 50), rand.int(40, 120), rand.int(20, 40), rand.int(16, 36), `hsl(${rand.int(20, 50)}, 35%, ${rand.int(30, 55)}%)`, 0.3);
      box(ctx, 4, s - 8, s - 8, 8, '#555');
      break;
    }
    case 6: {
      // 藥局：玻璃門，下半部霧面，綠色十字
      interior(18, s, '#f6fbf7', 0.9);
      box(ctx, 4, s - 80, s - 8, 80, 'rgba(235,245,240,0.85)', 0.5);
      for (const gx of [4, s / 2 - 2, s - 8]) box(ctx, gx, 18, 4, s - 18, '#d0d4d6');
      ctx.fillStyle = '#18a34a';
      ctx.fillRect(x + s / 2 - 34, y + s - 62, 20, 44);
      ctx.fillRect(x + s / 2 - 46, y + s - 50, 44, 20);
      glow.fillStyle = '#18c454';
      glow.fillRect(x + s / 2 - 34, y + s - 62, 20, 44);
      glow.fillRect(x + s / 2 - 46, y + s - 50, 44, 20);
      break;
    }
    default: {
      interior(18, s, '#f1e3c8', 0.8);
      shutter(18, Math.round(s * 0.58), '#a3a7aa');
      break;
    }
  }
}

/**
 * 台灣街景用的貼圖：
 *   signs：招牌圖集（直立招牌 32 種、橫式招牌 16 種），白天看得清楚，晚上會發光
 *   shops：店面圖集（8 種，含晚上亮燈的部分）
 *   metalRoof：頂樓加蓋的浪板屋頂
 */
export function createStreetTextures(seed, anisotropy = 1) {
  const rand = createRandom(seed);

  const size = 1024;
  const signCanvas = canvas(size, size);
  const ctx = signCanvas.getContext('2d');
  ctx.fillStyle = '#202020';
  ctx.fillRect(0, 0, size, size);
  const vertical = [];
  const names = [...SHOP_NAMES];
  for (let i = names.length - 1; i > 0; i--) {
    const j = rand.int(0, i);
    [names[i], names[j]] = [names[j], names[i]];
  }
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 16; col++) {
      const x = col * 64;
      const y = row * 384;
      drawVerticalSign(ctx, x, y, 64, 384, names[(row * 16 + col) % names.length], SIGN_COLORS[(row * 16 + col * 5) % SIGN_COLORS.length]);
      vertical.push(rect(x + 2, y + 2, 60, 380, size));
    }
  }
  const horizontal = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const x = col * 256;
      const y = 768 + row * 64;
      const k = row * 4 + col;
      drawHorizontalSign(ctx, x, y, 256, 64, k % 3 === 0 ? SHORT_NAMES[k] : SHOP_NAMES[(k * 7 + 3) % SHOP_NAMES.length], SIGN_COLORS[(k * 7 + 2) % SIGN_COLORS.length], rand);
      horizontal.push(rect(x + 2, y + 2, 252, 60, size));
    }
  }

  // 最後一格改成公車站牌（藍底白字）
  const busStop = horizontal.pop();
  ctx.fillStyle = '#202020';
  ctx.fillRect(768, 960, 256, 64);
  drawHorizontalSign(ctx, 768, 960, 256, 64, '公車站 BUS', ['#0b4ea2', '#ffffff'], { chance: () => true });

  const shopSize = 256;
  const shopCanvas = canvas(shopSize * 4, shopSize * 2);
  const glowCanvas = canvas(shopSize * 4, shopSize * 2);
  const shopCtx = shopCanvas.getContext('2d');
  const glowCtx = glowCanvas.getContext('2d');
  glowCtx.fillStyle = '#000';
  glowCtx.fillRect(0, 0, glowCanvas.width, glowCanvas.height);
  const variants = [];
  for (let k = 0; k < 8; k++) {
    const x = (k % 4) * shopSize;
    const y = Math.floor(k / 4) * shopSize;
    drawShopfront(shopCtx, glowCtx, x, y, shopSize, k, rand);
    variants.push(rect(x + 1, y + 1, shopSize - 2, shopSize - 2, shopSize * 4, shopSize * 2));
  }

  const roofCanvas = canvas(64, 64);
  const roofCtx = roofCanvas.getContext('2d');
  for (let x = 0; x < 64; x += 8) {
    const g = roofCtx.createLinearGradient(x, 0, x + 8, 0);
    g.addColorStop(0, '#d8d8d8');
    g.addColorStop(0.5, '#ffffff');
    g.addColorStop(1, '#b8b8b8');
    roofCtx.fillStyle = g;
    roofCtx.fillRect(x, 0, 8, 64);
  }
  const metalRoof = texture(roofCanvas, anisotropy);
  metalRoof.wrapS = RepeatWrapping;
  metalRoof.wrapT = RepeatWrapping;

  return {
    signs: { map: texture(signCanvas, anisotropy), vertical, horizontal, busStop },
    shops: { map: texture(shopCanvas, anisotropy), glow: texture(glowCanvas, anisotropy), variants },
    metalRoof,
  };
}
