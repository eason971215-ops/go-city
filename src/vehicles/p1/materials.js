import {
  BackSide,
  CanvasTexture,
  Color,
  DataTexture,
  DoubleSide,
  FrontSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  ShaderChunk,
  Vector2,
} from 'three';

/**
 * V8 油電超跑的材質與貼圖：全部用程式即時畫出來（不下載任何圖檔，貼圖都很小，最大 1024 x 128）。
 *   火山橘金屬漆（亮光漆＋細金屬顆粒）、亮面／霧面碳纖維（2x2 斜紋）、麂皮、細紋皮革、
 *   座椅的橫條縫線（橘色縫線）、進氣格柵的網、輪胎胎壁、碳陶瓷煞車碟、原創的標誌、虛構車牌。
 * 和 V12 超跑分開：自己的貼圖清單、自己的車內補光（P1_CABIN_FILL），釋放時只釋放自己的。
 */

const textures = [];
const track = (texture) => {
  textures.push(texture);
  return texture;
};

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return { canvas, ctx: canvas.getContext('2d') };
}

function canvasTexture(canvas, { color = true, repeat = true, anisotropy = 8 } = {}) {
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = color ? SRGBColorSpace : NoColorSpace;
  if (repeat) texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.anisotropy = anisotropy;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  return track(texture);
}

/** 固定亂數（每次產生的花紋都一樣） */
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 高度圖（0～1）→ 法線貼圖 */
function normalFromHeight(height, width, rows, strength) {
  const { canvas, ctx } = makeCanvas(width, rows);
  const image = ctx.createImageData(width, rows);
  const at = (x, y) => height[((y + rows) % rows) * width + ((x + width) % width)];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const length = Math.hypot(dx, dy, 1);
      const p = (y * width + x) * 4;
      image.data[p] = Math.round(((-dx / length) * 0.5 + 0.5) * 255);
      image.data[p + 1] = Math.round(((dy / length) * 0.5 + 0.5) * 255);
      image.data[p + 2] = Math.round(((1 / length) * 0.5 + 0.5) * 255);
      image.data[p + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvasTexture(canvas, { color: false });
}

// ---------------------------------------------------------------------------

/** 碳纖維：2x2 斜紋，每一束纖維中間亮、邊緣暗（顏色貼圖＋法線貼圖） */
function carbonTextures() {
  const size = 256;
  const cells = 8;
  const cell = size / cells;
  const color = makeCanvas(size, size);
  const height = new Float32Array(size * size);
  const ci = color.ctx.createImageData(size, size);
  const rand = random(29);
  const tone = [];
  for (let k = 0; k < cells * cells; k++) tone.push(0.86 + rand() * 0.28);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      const horizontal = ((cx + cy) >> 1) % 2 === 0;
      const u = (x % cell) / cell;
      const v = (y % cell) / cell;
      const across = horizontal ? v : u;
      const along = horizontal ? u : v;
      const bundle = Math.sin(across * Math.PI);
      const fibers = 0.9 + 0.1 * Math.sin(across * Math.PI * 16 + along * 0.8);
      const edge = Math.min(1, Math.min(u, 1 - u, v, 1 - v) * 10);
      const t = tone[cy * cells + cx];
      const base = (0.07 + 0.075 * bundle * fibers) * t * (0.74 + 0.26 * edge);
      const value = Math.round(Math.min(1, base) * 255);
      const p = (y * size + x) * 4;
      ci.data[p] = value;
      ci.data[p + 1] = value;
      ci.data[p + 2] = Math.round(value * 1.07);
      ci.data[p + 3] = 255;
      height[y * size + x] = bundle * edge;
    }
  }
  color.ctx.putImageData(ci, 0, 0);
  return { map: canvasTexture(color.canvas), normalMap: normalFromHeight(height, size, size, 1.2) };
}

/** 金屬漆裡的金屬顆粒：每個小格子的法線稍微歪一點，陽光下會閃 */
function flakeNormal() {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const image = ctx.createImageData(size, size);
  const rand = random(131);
  for (let y = 0; y < size; y += 2) {
    for (let x = 0; x < size; x += 2) {
      const a = rand() * Math.PI * 2;
      const tilt = Math.pow(rand(), 2) * 0.5;
      const nx = Math.cos(a) * tilt;
      const ny = Math.sin(a) * tilt;
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
      for (let k = 0; k < 4; k++) {
        const p = ((y + (k >> 1)) * size + x + (k & 1)) * 4;
        image.data[p] = Math.round((nx * 0.5 + 0.5) * 255);
        image.data[p + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        image.data[p + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        image.data[p + 3] = 255;
      }
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvasTexture(canvas, { color: false });
}

/** 皮革、麂皮的細紋（法線貼圖）：幾層不同大小的雜訊 */
function grainNormal(seed, size = 256, scale = 1) {
  const rand = random(seed);
  const height = new Float32Array(size * size);
  for (const [step, weight] of [[16, 0.5], [8, 0.3], [4, 0.2]]) {
    const n = size / step;
    const grid = new Float32Array(n * n).map(() => rand());
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const gx = x / step;
        const gy = y / step;
        const x0 = Math.floor(gx) % n;
        const y0 = Math.floor(gy) % n;
        const x1 = (x0 + 1) % n;
        const y1 = (y0 + 1) % n;
        const fx = gx - Math.floor(gx);
        const fy = gy - Math.floor(gy);
        const sx = fx * fx * (3 - 2 * fx);
        const sy = fy * fy * (3 - 2 * fy);
        const top = grid[y0 * n + x0] * (1 - sx) + grid[y0 * n + x1] * sx;
        const bottom = grid[y1 * n + x0] * (1 - sx) + grid[y1 * n + x1] * sx;
        height[y * size + x] += (top * (1 - sy) + bottom * sy) * weight;
      }
    }
  }
  return normalFromHeight(height, size, size, 2.4 * scale);
}

/** 座椅薄墊：一條條橫的鼓起（中間有橘色縫線）：顏色貼圖＋法線貼圖。v 方向是座椅的長度 */
function fluteTextures(stitch) {
  const w = 128;
  const h = 128;
  const ribs = 4; // 每張貼圖 4 條
  const color = makeCanvas(w, h);
  const ctx = color.ctx;
  ctx.fillStyle = '#2e2f33';
  ctx.fillRect(0, 0, w, h);
  const rand = random(41);
  for (let k = 0; k < 900; k++) {
    ctx.fillStyle = `rgba(${rand() > 0.5 ? '255,255,255' : '0,0,0'},${0.02 + rand() * 0.03})`;
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 2, 1 + rand() * 2);
  }
  const height = new Float32Array(w * h);
  const period = h / ribs;
  const image = ctx.getImageData(0, 0, w, h);
  const sc = new Color(stitch);
  for (let y = 0; y < h; y++) {
    const f = (y % period) / period;
    const bulge = Math.sin(f * Math.PI);
    const seam = f < 0.06 || f > 0.94;
    for (let x = 0; x < w; x++) {
      height[y * w + x] = Math.sqrt(bulge);
      const p = (y * w + x) * 4;
      if (seam && Math.floor(x / 4) % 2 === 0) {
        image.data[p] = Math.round(sc.r * 255);
        image.data[p + 1] = Math.round(sc.g * 255);
        image.data[p + 2] = Math.round(sc.b * 255);
      } else {
        const shade = 0.72 + 0.28 * bulge;
        image.data[p] *= shade;
        image.data[p + 1] *= shade;
        image.data[p + 2] *= shade;
      }
    }
  }
  ctx.putImageData(image, 0, 0);
  return { map: canvasTexture(color.canvas), normalMap: normalFromHeight(height, w, h, 2.5) };
}

/** 進氣格柵、車尾散熱網：細的六角形網（透明度貼圖） */
function meshAlpha() {
  const w = 128;
  const h = 148;
  const { canvas, ctx } = makeCanvas(w, h);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#000000';
  const r = w / 4 - 2.2;
  const hex = (cx, cy) => {
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
      ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
  };
  const dx = w / 2;
  const dy = h / 2;
  for (let row = -1; row <= 2; row++) {
    for (let col = -1; col <= 2; col++) hex(col * dx + (row % 2 ? dx / 2 : 0) + dx / 4, row * dy + dy / 2);
  }
  return canvasTexture(canvas, { color: false });
}

/** 輪胎胎壁：同心圓紋＋規格文字（只有尺寸，沒有任何品牌） */
function sidewallTexture(label) {
  const w = 2048;
  const h = 64;
  const { canvas, ctx } = makeCanvas(w, h);
  ctx.fillStyle = '#1a1b1d';
  ctx.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += 4) {
    ctx.fillStyle = y % 8 ? '#1d1e20' : '#17181a';
    ctx.fillRect(0, y, w, 2);
  }
  ctx.fillStyle = '#2b2c2f';
  ctx.font = '700 34px "Segoe UI", Arial, sans-serif';
  ctx.textBaseline = 'middle';
  for (const x of [180, 1204]) ctx.fillText(label, x, h / 2 + 2);
  ctx.font = '600 22px "Segoe UI", Arial, sans-serif';
  for (const x of [720, 1744]) ctx.fillText('HYBRID · RADIAL', x, h / 2 + 2);
  return canvasTexture(canvas, { anisotropy: 4 });
}

/** 胎面花紋（法線貼圖）：半熱熔胎，兩條直溝＋外側的斜紋 */
function treadNormal() {
  const w = 128;
  const h = 128;
  const height = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w;
      let value = 1;
      for (const groove of [0.33, 0.67]) if (Math.abs(u - groove) < 0.022) value = 0;
      const slant = ((x * 0.6 + y) % 40) / 40;
      if ((u < 0.16 || u > 0.84) && slant < 0.07) value = 0.25;
      height[y * w + x] = value;
    }
  }
  return normalFromHeight(height, w, h, 1.5);
}

/** 碳陶瓷煞車碟：深灰帶點顆粒、鑽孔（u 繞一圈、v 從內到外） */
function discTexture() {
  const w = 1024;
  const h = 128;
  const { canvas, ctx } = makeCanvas(w, h);
  ctx.fillStyle = '#4f4d4b';
  ctx.fillRect(0, 0, w, h);
  const rand = random(57);
  for (let k = 0; k < 9000; k++) {
    const g = 60 + Math.floor(rand() * 50);
    ctx.fillStyle = `rgb(${g},${g - 2},${g - 5})`;
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 3, 1);
  }
  for (let y = 18; y < h - 8; y += 3) {
    ctx.fillStyle = `rgba(200,200,200,${0.03 + rand() * 0.05})`;
    ctx.fillRect(0, y, w, 1);
  }
  // 鑽孔：四圈錯開的小孔
  ctx.fillStyle = '#101010';
  for (let k = 0; k < 96; k++) {
    const ring = k % 4;
    const x = ((k + ring * 0.25) / 96) * w;
    const y = 30 + ring * 21;
    ctx.beginPath();
    ctx.ellipse(x, y, 3.6, 6, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#8f949a';
  ctx.fillRect(0, 0, w, 12);
  return canvasTexture(canvas, { anisotropy: 4 });
}

/**
 * 原創的標誌：圓角六角形的外框，裡面一道往前衝的箭頭（兩道斜線組成，像一個「>」再加一條電流）。
 * 不是任何真實廠牌的標誌。
 */
export function drawP1Emblem(ctx, cx, cy, size, { color = '#e8e9ec', dark = '#141518', glow = false } = {}) {
  const s = size / 2;
  ctx.save();
  ctx.translate(cx, cy);
  const hexagon = (r) => {
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r * 0.86);
    }
    ctx.closePath();
  };
  if (glow) {
    ctx.shadowColor = color;
    ctx.shadowBlur = s * 0.35;
  }
  hexagon(s);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.shadowBlur = 0;
  hexagon(s * 0.84);
  ctx.fillStyle = dark;
  ctx.fill();
  // 往右的箭頭（兩道）
  ctx.fillStyle = color;
  for (const offset of [-0.28, 0.12]) {
    ctx.beginPath();
    ctx.moveTo(s * (offset - 0.2), -s * 0.5);
    ctx.lineTo(s * (offset + 0.02), -s * 0.5);
    ctx.lineTo(s * (offset + 0.32), 0);
    ctx.lineTo(s * (offset + 0.02), s * 0.5);
    ctx.lineTo(s * (offset - 0.2), s * 0.5);
    ctx.lineTo(s * (offset + 0.1), 0);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function emblemTexture() {
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);
  drawP1Emblem(ctx, 128, 128, 236);
  return canvasTexture(canvas, { repeat: false });
}

/** 虛構車牌（台灣自用車牌的樣式：白底黑字） */
function plateTexture(text) {
  const { canvas, ctx } = makeCanvas(512, 240);
  ctx.fillStyle = '#f2f3f0';
  ctx.fillRect(0, 0, 512, 240);
  ctx.strokeStyle = '#1b1c1e';
  ctx.lineWidth = 8;
  ctx.strokeRect(10, 10, 492, 220);
  ctx.fillStyle = '#16171a';
  ctx.font = '700 128px "DIN Alternate", "Arial Narrow", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 138);
  ctx.font = '600 26px "Microsoft JhengHei", "Noto Sans TC", sans-serif';
  ctx.fillText('臺 灣', 256, 42);
  return canvasTexture(canvas, { repeat: false });
}

function shadeTexture(value) {
  const texture = new DataTexture(new Uint8Array([value, value, value, 255]), 1, 1);
  texture.needsUpdate = true;
  return track(texture);
}

/**
 * 車廂裡的材質：太陽陰影不加偏移、路燈照進來的光打 2 折（和 V12 超跑、Cockpit.js 一樣）。
 * P1_CABIN_FILL：車廂補光（陽光、天空反射進車內的光），P1Car 每格依太陽與天空的亮度更新。
 */
const CABIN_LIGHTS = ShaderChunk.lights_fragment_begin.replace('directionalLightShadow.shadowBias', '0.0').replace(
  'getPointLightInfo( pointLight, geometryPosition, directLight );',
  'getPointLightInfo( pointLight, geometryPosition, directLight ); directLight.color *= 0.2;',
);
export const P1_CABIN_FILL = { value: new Color(0, 0, 0) };
const CABIN_FILL_CODE = `${CABIN_LIGHTS}
#if defined( RE_IndirectDiffuse )
	irradiance += p1CabinFill * ( 0.675 + 0.325 * dot( geometryNormal, normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ) ) );
#endif`;
function cabin(material, key) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.p1CabinFill = P1_CABIN_FILL;
    shader.fragmentShader = `uniform vec3 p1CabinFill;\n${shader.fragmentShader.replace('#include <lights_fragment_begin>', CABIN_FILL_CODE)}`;
  };
  material.customProgramCacheKey = () => `p1-cabin-${key}`;
  return material;
}

// ---------------------------------------------------------------------------

export const P1_PAINT = '#ff5a10'; // 火山橘（金屬漆）
export const P1_STITCH = '#ff6a1f'; // 內裝的橘色縫線
export const P1_PLATE = 'HVR-0916'; // 虛構的車牌號碼

/** 駕駛模式按鈕的材質名稱（MODE_ORDER 的順序） */
export const MODE_GLOW_KEYS = ['modeE', 'modeN', 'modeS', 'modeT', 'modeR'];

/** 建立整台車用到的材質（只建一次）。dispose() 釋放這台車自己的材質與貼圖 */
export function createP1Materials() {
  const carbon = carbonTextures();
  carbon.map.repeat.set(10, 10);
  carbon.normalMap.repeat.set(10, 10);
  const flakes = flakeNormal();
  flakes.repeat.set(28, 28);
  const leatherGrain = grainNormal(13, 256, 0.8);
  leatherGrain.repeat.set(10, 10);
  const suede = grainNormal(37, 128, 0.35);
  suede.repeat.set(18, 18);
  const flute = fluteTextures(P1_STITCH);
  flute.map.repeat.set(3, 6);
  flute.normalMap.repeat.set(3, 6);
  const grille = meshAlpha();
  grille.repeat.set(34, 30);
  const treadN = treadNormal();
  treadN.repeat.set(1, 40);
  const shade = shadeTexture(70);
  const inside = { aoMap: shade, aoMapIntensity: 0.6 };

  const paint = new MeshPhysicalMaterial({
    name: 'P1Paint',
    color: P1_PAINT,
    metalness: 0.42,
    roughness: 0.3,
    clearcoat: 1,
    clearcoatRoughness: 0.03,
    normalMap: flakes,
    normalScale: new Vector2(0.06, 0.06),
    envMapIntensity: 1.2,
    shadowSide: DoubleSide,
  });
  const carbonGloss = new MeshPhysicalMaterial({
    name: 'P1Carbon',
    color: '#ffffff',
    map: carbon.map,
    normalMap: carbon.normalMap,
    normalScale: new Vector2(0.25, 0.25),
    metalness: 0.3,
    roughness: 0.36,
    clearcoat: 1,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.1,
    shadowSide: DoubleSide,
  });
  const carbonMatte = carbonGloss.clone();
  carbonMatte.name = 'P1CarbonMatte';
  carbonMatte.clearcoat = 0.2;
  carbonMatte.clearcoatRoughness = 0.4;
  carbonMatte.roughness = 0.52;

  const glassOut = new MeshPhysicalMaterial({
    name: 'P1Glass',
    color: '#0a0f13',
    metalness: 0,
    roughness: 0.02,
    transparent: true,
    opacity: 0.4,
    envMapIntensity: 2.2,
    specularIntensity: 1,
    depthWrite: false,
    side: FrontSide,
  });
  const glassIn = new MeshPhysicalMaterial({
    name: 'P1GlassInside',
    color: '#26303a',
    metalness: 0,
    roughness: 0.03,
    transparent: true,
    opacity: 0.07,
    envMapIntensity: 0.25,
    depthWrite: false,
    side: BackSide,
  });

  const materials = {
    paint,
    carbon: carbonGloss,
    carbonMatte,
    glassOut,
    glassIn,
    gloss: new MeshPhysicalMaterial({ name: 'P1GlossBlack', color: '#060708', roughness: 0.12, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.03 }),
    satin: new MeshStandardMaterial({ name: 'P1SatinBlack', color: '#0c0d0f', roughness: 0.58, metalness: 0.1, shadowSide: DoubleSide }),
    plastic: new MeshStandardMaterial({ name: 'P1Plastic', color: '#131416', roughness: 0.72, metalness: 0 }),
    mesh: new MeshStandardMaterial({ name: 'P1Grille', color: '#0b0b0c', roughness: 0.55, metalness: 0.3, alphaMap: grille, alphaTest: 0.5, side: DoubleSide }),
    void: new MeshBasicMaterial({ name: 'P1Void', color: '#020203' }),
    innerDark: new MeshStandardMaterial({ name: 'P1InnerDark', color: '#050506', roughness: 0.9, metalness: 0, side: BackSide }),
    mirrorGlass: new MeshStandardMaterial({ name: 'P1MirrorGlass', color: '#aab3bc', metalness: 1, roughness: 0.04 }),
    aluminium: new MeshStandardMaterial({ name: 'P1Aluminium', color: '#b9bec4', metalness: 1, roughness: 0.32 }),
    inconel: new MeshStandardMaterial({ name: 'P1Exhaust', color: '#9d958a', metalness: 1, roughness: 0.3 }), // 耐高溫合金的排氣管（帶一點燒過的顏色）
    exhaustInner: new MeshStandardMaterial({ name: 'P1ExhaustInner', color: '#17130f', metalness: 0.8, roughness: 0.55 }),
    rim: new MeshPhysicalMaterial({ name: 'P1Rim', color: '#17181b', metalness: 0.7, roughness: 0.32, clearcoat: 0.7, clearcoatRoughness: 0.08 }),
    rimEdge: new MeshStandardMaterial({ name: 'P1RimEdge', color: '#3a3d42', metalness: 1, roughness: 0.25 }),
    tire: new MeshStandardMaterial({ name: 'P1Tire', color: '#151617', roughness: 0.9, metalness: 0, normalMap: treadN }),
    sidewall: new MeshStandardMaterial({ name: 'P1Sidewall', map: sidewallTexture('315/30 ZR20'), roughness: 0.86, metalness: 0 }),
    sidewallFront: new MeshStandardMaterial({ name: 'P1SidewallFront', map: sidewallTexture('245/35 ZR19'), roughness: 0.86, metalness: 0 }),
    disc: new MeshStandardMaterial({ name: 'P1Disc', map: discTexture(), metalness: 0.5, roughness: 0.45 }),
    caliper: new MeshPhysicalMaterial({ name: 'P1Caliper', color: '#ff6414', metalness: 0.1, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 }),
    wellLiner: new MeshStandardMaterial({ name: 'P1WheelWell', color: '#0a0a0b', roughness: 0.9, metalness: 0, side: DoubleSide }),
    emblem: new MeshStandardMaterial({ name: 'P1Emblem', map: emblemTexture(), transparent: true, metalness: 0.7, roughness: 0.25, alphaTest: 0.05 }),
    plate: new MeshStandardMaterial({ name: 'P1Plate', map: plateTexture(P1_PLATE), roughness: 0.45, metalness: 0.1 }),
    // 車燈：外殼、透明燈罩、會亮的燈（亮度每格畫面由 P1Model 調整）
    lens: new MeshPhysicalMaterial({ name: 'P1Lens', color: '#ffffff', metalness: 0, roughness: 0.02, transparent: true, opacity: 0.16, envMapIntensity: 2.5, depthWrite: false }),
    reflector: new MeshStandardMaterial({ name: 'P1Reflector', color: '#c6ccd2', metalness: 1, roughness: 0.2 }),
    lampHousing: new MeshStandardMaterial({ name: 'P1LampHousing', color: '#101113', metalness: 0.5, roughness: 0.4 }),
    drl: new MeshBasicMaterial({ name: 'P1DRL', color: '#30343a', toneMapped: false }),
    beam: new MeshBasicMaterial({ name: 'P1LowBeam', color: '#2a2d31', toneMapped: false }),
    tail: new MeshBasicMaterial({ name: 'P1Tail', color: '#3a0708', toneMapped: false }),
    brake: new MeshBasicMaterial({ name: 'P1Brake', color: '#3a0708', toneMapped: false }),
    indicatorL: new MeshBasicMaterial({ name: 'P1IndicatorL', color: '#3a2508', toneMapped: false }),
    indicatorR: new MeshBasicMaterial({ name: 'P1IndicatorR', color: '#3a2508', toneMapped: false }),
    reverse: new MeshBasicMaterial({ name: 'P1Reverse', color: '#2b2d30', toneMapped: false }),
    flame: new MeshBasicMaterial({ name: 'P1Flame', color: '#ff8a2a', transparent: true, opacity: 0, depthWrite: false, toneMapped: false }),
    // 車內
    alcantara: cabin(
      new MeshPhysicalMaterial({ name: 'P1Alcantara', color: '#333438', roughness: 0.95, metalness: 0, sheen: 1, sheenRoughness: 0.75, sheenColor: new Color('#484a50'), normalMap: suede, normalScale: new Vector2(0.4, 0.4), envMapIntensity: 0.5, ...inside }),
      'alcantara',
    ),
    leather: cabin(
      new MeshPhysicalMaterial({ name: 'P1Leather', color: '#2f3033', roughness: 0.55, metalness: 0, sheen: 0.4, sheenRoughness: 0.5, sheenColor: new Color('#3e3f44'), normalMap: leatherGrain, normalScale: new Vector2(0.5, 0.5), envMapIntensity: 0.6, ...inside }),
      'leather',
    ),
    flute: cabin(
      new MeshPhysicalMaterial({ name: 'P1SeatPad', color: '#ffffff', map: flute.map, normalMap: flute.normalMap, normalScale: new Vector2(0.9, 0.9), roughness: 0.9, sheen: 0.8, sheenRoughness: 0.7, sheenColor: new Color('#45474d'), envMapIntensity: 0.5, ...inside }),
      'flute',
    ),
    lining: cabin(new MeshStandardMaterial({ name: 'P1Lining', color: '#36373a', roughness: 0.95, metalness: 0, side: BackSide, envMapIntensity: 0.35, ...inside }), 'lining'),
    cabinCarbon: cabin(
      new MeshPhysicalMaterial({ name: 'P1CabinCarbon', color: new Color(2.2, 2.2, 2.2), map: carbon.map, normalMap: carbon.normalMap, normalScale: new Vector2(0.2, 0.2), metalness: 0.3, roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 0.7, ...inside }),
      'carbon',
    ),
    cabinPlastic: cabin(new MeshStandardMaterial({ name: 'P1CabinPlastic', color: '#2b2c2f', roughness: 0.6, metalness: 0.05, envMapIntensity: 0.5, ...inside }), 'plastic'),
    cabinMetal: cabin(new MeshStandardMaterial({ name: 'P1CabinMetal', color: '#b4b9bf', roughness: 0.3, metalness: 1, envMapIntensity: 0.8, ...inside }), 'metal'),
    cabinDark: cabin(new MeshStandardMaterial({ name: 'P1CabinDark', color: '#2a2d31', roughness: 0.4, metalness: 0.9, envMapIntensity: 0.6, ...inside }), 'darkmetal'),
    stitch: cabin(new MeshStandardMaterial({ name: 'P1Stitch', color: new Color(P1_STITCH).multiplyScalar(0.65), roughness: 0.7, metalness: 0, ...inside }), 'stitch'),
    belt: cabin(new MeshStandardMaterial({ name: 'P1Belt', color: new Color('#d8541c').multiplyScalar(0.55), roughness: 0.85, metalness: 0, side: DoubleSide, ...inside }), 'belt'), // 橘色的賽車安全帶
    button: cabin(new MeshStandardMaterial({ name: 'P1Button', color: '#323438', roughness: 0.4, metalness: 0.2, ...inside }), 'button'),
    skin: cabin(new MeshStandardMaterial({ name: 'P1DriverSkin', color: new Color('#e2b48d').multiplyScalar(0.7), roughness: 0.7, envMapIntensity: 0.5, ...inside }), 'skin'),
    sleeve: cabin(new MeshStandardMaterial({ name: 'P1DriverSleeve', color: new Color('#e8613c').multiplyScalar(0.7), roughness: 0.85, envMapIntensity: 0.5, ...inside }), 'sleeve'),
    // 開關、按鍵上會亮的小燈
    glowWhite: new MeshBasicMaterial({ name: 'P1GlowWhite', color: '#e8eef5', toneMapped: false }),
    glowAmber: new MeshBasicMaterial({ name: 'P1GlowAmber', color: '#ffad2b', toneMapped: false }),
    glowRed: new MeshBasicMaterial({ name: 'P1GlowRed', color: '#ff2b2b', toneMapped: false }),
    // 會變亮暗的：啟動鈕、IPAS、DRS、五個駕駛模式按鈕
    glowStart: new MeshBasicMaterial({ name: 'P1GlowStart', color: '#3a1405', toneMapped: false }),
    glowIpas: new MeshBasicMaterial({ name: 'P1GlowIpas', color: '#1a1d22', toneMapped: false }),
    glowDrs: new MeshBasicMaterial({ name: 'P1GlowDrs', color: '#1a1d22', toneMapped: false }),
    modeE: new MeshBasicMaterial({ name: 'P1ModeE', color: '#10201c', toneMapped: false }),
    modeN: new MeshBasicMaterial({ name: 'P1ModeN', color: '#1c1e22', toneMapped: false }),
    modeS: new MeshBasicMaterial({ name: 'P1ModeS', color: '#241a10', toneMapped: false }),
    modeT: new MeshBasicMaterial({ name: 'P1ModeT', color: '#261510', toneMapped: false }),
    modeR: new MeshBasicMaterial({ name: 'P1ModeR', color: '#26101a', toneMapped: false }),
    dispose() {
      for (const value of Object.values(materials)) if (value && value.isMaterial) value.dispose();
      for (const texture of textures) texture.dispose();
      textures.length = 0;
    },
  };
  return materials;
}
