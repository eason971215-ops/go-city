import { CanvasTexture, SRGBColorSpace } from 'three';

/**
 * 車輛用的「貼圖集」：一張畫布上畫好車牌、計程車頂燈、公車路線看板等文字圖案。
 * 車身零件的 uv 平常指向左上角的白色區塊（＝不改變顏色），需要文字的零件才指向對應的區塊。
 * 全部是虛構的號碼與路線，不使用真實業者的名稱或標誌。
 */

const SIZE = 1024;

// 每個區塊：[x, y, 寬, 高]（像素，原點在左上角）
const REGIONS = {
  white: [0, 0, 48, 48],
  plates: [
    [64, 0, 240, 100],
    [320, 0, 240, 100],
    [576, 0, 240, 100],
    [64, 112, 240, 100],
    [320, 112, 240, 100],
    [576, 112, 240, 100],
  ],
  taxiPlate: [832, 0, 180, 75],
  busPlate: [832, 88, 180, 75],
  scooterPlate: [832, 176, 150, 90],
  taxiSign: [0, 230, 320, 96],
  busSign: [0, 340, 768, 96],
  busRoute: [784, 340, 192, 96],
  busSide: [0, 450, 1024, 120],
};

/** 像素區塊 → uv 四個角（左下、右下、右上、左上；畫布的 y 軸往下，uv 的 v 軸往上） */
function rectUv([x, y, w, h], inset = 1) {
  const u0 = (x + inset) / SIZE;
  const u1 = (x + w - inset) / SIZE;
  const v0 = 1 - (y + h - inset) / SIZE;
  const v1 = 1 - (y + inset) / SIZE;
  return [
    [u0, v0],
    [u1, v0],
    [u1, v1],
    [u0, v1],
  ];
}

const white = REGIONS.white;
/** 白色區塊中間的一點：一般零件的 uv 都用這一點 */
export const WHITE_UV = [(white[0] + white[2] / 2) / SIZE, 1 - (white[1] + white[3] / 2) / SIZE];

export const DECAL_UV = {
  plates: REGIONS.plates.map((r) => rectUv(r)),
  taxiPlate: rectUv(REGIONS.taxiPlate),
  busPlate: rectUv(REGIONS.busPlate),
  scooterPlate: rectUv(REGIONS.scooterPlate),
  taxiSign: rectUv(REGIONS.taxiSign),
  busSign: rectUv(REGIONS.busSign),
  busRoute: rectUv(REGIONS.busRoute),
  busSide: rectUv(REGIONS.busSide),
};

const PLATE_TEXTS = ['BKR-5826', 'AMT-3071', 'RDF-6419', 'BQS-7712', 'ALW-2053', 'RCN-8840'];

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 台灣樣式的車牌：白底、黑框、黑字（營業用車輛是紅字）；機車車牌是上下兩行 */
function drawPlate(ctx, [x, y, w, h], text, color = '#141414', twoRows = false) {
  ctx.fillStyle = '#f4f4f0';
  roundRect(ctx, x + 2, y + 2, w - 4, h - 4, 8);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  roundRect(ctx, x + 6, y + 6, w - 12, h - 12, 6);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (twoRows) {
    const [top, bottom] = text.split('-');
    ctx.font = `bold ${Math.round(h * 0.3)}px Arial, sans-serif`;
    ctx.fillText(top, x + w / 2, y + h * 0.33);
    ctx.font = `bold ${Math.round(h * 0.36)}px Arial, sans-serif`;
    ctx.fillText(bottom, x + w / 2, y + h * 0.7);
  } else {
    ctx.font = `bold ${Math.round(h * 0.5)}px Arial, sans-serif`;
    ctx.fillText(text, x + w / 2, y + h * 0.54, w - 24);
  }
}

/** LED 看板：深色底、橘色字，蓋一層細格線看起來像一顆顆的 LED */
function drawLed(ctx, [x, y, w, h], draw) {
  ctx.fillStyle = '#0b0b0c';
  ctx.fillRect(x, y, w, h);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = '#ffae2b';
  ctx.textBaseline = 'middle';
  draw();
  ctx.fillStyle = 'rgba(11, 11, 12, 0.55)';
  for (let gx = x; gx < x + w; gx += 4) ctx.fillRect(gx, y, 1, h);
  for (let gy = y; gy < y + h; gy += 4) ctx.fillRect(x, gy, w, 1);
  ctx.restore();
}

function drawAtlas() {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, SIZE, SIZE);

  REGIONS.plates.forEach((region, k) => drawPlate(ctx, region, PLATE_TEXTS[k]));
  drawPlate(ctx, REGIONS.taxiPlate, 'TDK-6237', '#c4161c');
  drawPlate(ctx, REGIONS.busPlate, 'KKA-0372', '#c4161c');
  drawPlate(ctx, REGIONS.scooterPlate, 'MKX-275', '#141414', true);

  // 計程車頂燈：白底黑字 TAXI，下面一行小字
  {
    const [x, y, w, h] = REGIONS.taxiSign;
    ctx.fillStyle = '#fbf7e8';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#151515';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 54px Arial, sans-serif';
    ctx.fillText('TAXI', x + w / 2, y + h * 0.42);
    ctx.font = 'bold 22px "Microsoft JhengHei", "PingFang TC", sans-serif';
    ctx.fillText('計 程 車', x + w / 2, y + h * 0.83);
  }

  // 公車：前方路線看板、側面路線號碼（虛構的路線）
  drawLed(ctx, REGIONS.busSign, () => {
    const [x, y, , h] = REGIONS.busSign;
    ctx.textAlign = 'left';
    ctx.font = 'bold 74px Arial, sans-serif';
    ctx.fillText('G1', x + 18, y + h / 2 + 3);
    ctx.font = 'bold 58px "Microsoft JhengHei", "PingFang TC", sans-serif';
    ctx.fillText('市區循環', x + 150, y + h * 0.38);
    ctx.font = 'bold 28px Arial, sans-serif';
    ctx.fillText('CITY LOOP', x + 152, y + h * 0.8);
  });
  drawLed(ctx, REGIONS.busRoute, () => {
    const [x, y, w, h] = REGIONS.busRoute;
    ctx.textAlign = 'center';
    ctx.font = 'bold 78px Arial, sans-serif';
    ctx.fillText('G1', x + w / 2, y + h / 2 + 4);
  });

  // 公車側面：白底上的彩色字（虛構的「GO CITY 公車」）
  {
    const [x, y, , h] = REGIONS.busSide;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x, y, SIZE, h);
    ctx.fillStyle = '#0f8f86';
    ctx.font = 'bold 64px Arial, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('GO CITY BUS', x + 30, y + h * 0.42);
    ctx.fillStyle = '#ef7d22';
    ctx.font = 'bold 40px "Microsoft JhengHei", "PingFang TC", sans-serif';
    ctx.fillText('市區公車', x + 470, y + h * 0.45);
    ctx.fillStyle = '#5f6770';
    ctx.font = '26px "Microsoft JhengHei", "PingFang TC", sans-serif';
    ctx.fillText('低地板 無障礙', x + 700, y + h * 0.47);
  }
  return canvas;
}

let texture = null;

/** 共用的貼圖（第一次用到時才畫） */
export function getDecalTexture() {
  if (!texture) {
    texture = new CanvasTexture(drawAtlas());
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = 4;
  }
  return texture;
}
