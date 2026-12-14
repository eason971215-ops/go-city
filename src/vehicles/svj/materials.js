import {
  CanvasTexture,
  Color,
  DataTexture,
  DoubleSide,
  FrontSide,
  BackSide,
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
 * 超跑的材質與貼圖：全部用程式即時畫出來（不下載任何圖檔）。
 *   碳纖維（2x2 斜紋編織＋異向性反光）、金屬珍珠烤漆（亮光漆＋金屬顆粒）、
 *   麂皮（Alcantara 風格的絨面）、皮革紋、蜂巢網、輪胎胎壁、碳陶瓷煞車碟、原創的盾形標誌與虛構車牌。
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

/** 高度圖（0～1 的陣列）→ 法線貼圖 */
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
// 碳纖維：2x2 斜紋（twill），每一束纖維有自己的光澤方向

function carbonTextures() {
  const size = 256;
  const cells = 8; // 每張貼圖 8 x 8 束
  const cell = size / cells;
  const color = makeCanvas(size, size);
  const aniso = makeCanvas(size, size);
  const height = new Float32Array(size * size);
  const ci = color.ctx.createImageData(size, size);
  const ai = aniso.ctx.createImageData(size, size);
  const rand = random(17);
  const tone = [];
  for (let k = 0; k < cells * cells; k++) tone.push(0.85 + rand() * 0.3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      // 斜紋：每一列往右錯開一格，兩格一組換方向
      const horizontal = ((cx + cy) >> 1) % 2 === 0;
      const u = (x % cell) / cell;
      const v = (y % cell) / cell;
      const across = horizontal ? v : u; // 垂直於纖維方向的位置
      const along = horizontal ? u : v;
      const bundle = Math.sin(across * Math.PI); // 一束纖維中間比較亮、比較高
      const fibers = 0.92 + 0.08 * Math.sin(across * Math.PI * 14 + along * 0.6);
      const edge = Math.min(1, Math.min(u, 1 - u, v, 1 - v) * 10);
      const t = tone[cy * cells + cx];
      const base = (0.075 + 0.07 * bundle * fibers) * t * (0.75 + 0.25 * edge);
      const value = Math.round(Math.min(1, base) * 255);
      const p = (y * size + x) * 4;
      ci.data[p] = value;
      ci.data[p + 1] = value;
      ci.data[p + 2] = Math.round(value * 1.06);
      ci.data[p + 3] = 255;
      // 異向性方向：橫的纖維 (1,0)，直的 (0,1)；強度在纖維束中間最大
      ai.data[p] = horizontal ? 255 : 128;
      ai.data[p + 1] = horizontal ? 128 : 255;
      ai.data[p + 2] = Math.round(255 * (0.35 + 0.65 * bundle));
      ai.data[p + 3] = 255;
      height[y * size + x] = bundle * edge;
    }
  }
  color.ctx.putImageData(ci, 0, 0);
  aniso.ctx.putImageData(ai, 0, 0);
  return {
    map: canvasTexture(color.canvas),
    anisotropyMap: canvasTexture(aniso.canvas, { color: false }),
    normalMap: normalFromHeight(height, size, size, 1.2),
  };
}

/** 金屬漆裡的金屬顆粒：每個小格子的法線稍微歪一點，陽光下會閃閃發亮 */
function flakeNormal() {
  const size = 256;
  const { canvas, ctx } = makeCanvas(size, size);
  const image = ctx.createImageData(size, size);
  const rand = random(91);
  for (let y = 0; y < size; y += 2) {
    for (let x = 0; x < size; x += 2) {
      const a = rand() * Math.PI * 2;
      const tilt = Math.pow(rand(), 2) * 0.55;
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

/** 皮革的細紋（法線貼圖） */
function grainNormal(seed, size = 256, scale = 1) {
  const rand = random(seed);
  const height = new Float32Array(size * size);
  // 幾層不同大小的雜訊疊起來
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

/** 座椅中間的六角形縫線（菱格紋的變化版）：顏色貼圖＋法線貼圖 */
function hexQuiltTextures(stitch) {
  const w = 256;
  const h = 222; // 六角形的寬高比
  const color = makeCanvas(w, h);
  const ctx = color.ctx;
  ctx.fillStyle = '#313236';
  ctx.fillRect(0, 0, w, h);
  // 絨面的細微顏色變化
  const rand = random(5);
  for (let k = 0; k < 2400; k++) {
    ctx.fillStyle = `rgba(${rand() > 0.5 ? '255,255,255' : '0,0,0'},${0.02 + rand() * 0.03})`;
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 2, 1 + rand() * 2);
  }
  // 一個貼圖裡的四個六角形中心（貼圖會重複，所以找最近的中心時也要看上下左右八個鄰居）
  const centers = [[0, h * 0.25], [w / 2, h * 0.25], [w / 4, h * 0.75], [(w * 3) / 4, h * 0.75]];
  const offsets = [];
  for (const ox of [-w, 0, w]) for (const oy of [-h, 0, h]) offsets.push([ox, oy]);
  const height = new Float32Array(w * h);
  // 每個像素到最近六角形中心的距離 → 中間鼓起、邊緣凹下（縫線）
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let best = Infinity;
      let second = Infinity;
      for (const [cx, cy] of centers) {
        for (const [ox, oy] of offsets) {
          const d = Math.hypot(x - cx - ox, y - cy - oy);
          if (d < best) {
            second = best;
            best = d;
          } else if (d < second) second = d;
        }
      }
      const edge = Math.min(1, (second - best) / 14);
      height[y * w + x] = Math.sqrt(edge);
    }
  }
  // 縫線：沿著六角形邊緣的短虛線
  const image = ctx.getImageData(0, 0, w, h);
  const sc = new Color(stitch);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const e = height[y * w + x];
      const p = (y * w + x) * 4;
      if (e < 0.42) {
        const dash = (Math.floor((x + y) / 3) % 3) !== 0;
        if (dash) {
          image.data[p] = Math.round(sc.r * 255);
          image.data[p + 1] = Math.round(sc.g * 255);
          image.data[p + 2] = Math.round(sc.b * 255);
        }
      } else {
        const shade = 0.75 + 0.25 * e;
        image.data[p] *= shade;
        image.data[p + 1] *= shade;
        image.data[p + 2] *= shade;
      }
    }
  }
  ctx.putImageData(image, 0, 0);
  return { map: canvasTexture(color.canvas), normalMap: normalFromHeight(height, w, h, 3) };
}

/** 蜂巢網（進氣口、水箱罩）：透明度貼圖，六角形的洞 */
function honeycombAlpha() {
  const w = 128;
  const h = 148;
  const { canvas, ctx } = makeCanvas(w, h);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#000000';
  const r = w / 4 - 3;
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

/** 輪胎胎壁：細的同心圓紋＋規格文字（只有尺寸，沒有任何品牌） */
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
  ctx.fillStyle = '#2a2b2e';
  ctx.font = '700 34px "Segoe UI", Arial, sans-serif';
  ctx.textBaseline = 'middle';
  for (const x of [180, 1204]) ctx.fillText(label, x, h / 2 + 2);
  ctx.font = '600 22px "Segoe UI", Arial, sans-serif';
  for (const x of [720, 1744]) ctx.fillText('V12 · RADIAL', x, h / 2 + 2);
  return canvasTexture(canvas, { anisotropy: 4 });
}

/** 胎面花紋（法線貼圖）：四條直溝＋斜的細紋 */
function treadNormal() {
  const w = 128;
  const h = 128;
  const height = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const u = x / w;
      let value = 1;
      for (const groove of [0.2, 0.4, 0.6, 0.8]) if (Math.abs(u - groove) < 0.025) value = 0;
      const slant = ((x * 0.5 + y) % 32) / 32;
      if ((u < 0.18 || u > 0.82) && slant < 0.08) value = 0.2;
      height[y * w + x] = value;
    }
  }
  return normalFromHeight(height, w, h, 1.5);
}

/** 碳陶瓷煞車碟：灰色帶點顆粒、一圈圈的鑽孔（貼圖座標：u 繞一圈、v 從內到外） */
function discTexture() {
  const w = 1024;
  const h = 128;
  const { canvas, ctx } = makeCanvas(w, h);
  ctx.fillStyle = '#5d5a57';
  ctx.fillRect(0, 0, w, h);
  const rand = random(33);
  for (let k = 0; k < 9000; k++) {
    const g = 70 + Math.floor(rand() * 50);
    ctx.fillStyle = `rgb(${g},${g - 3},${g - 6})`;
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 3, 1);
  }
  // 摩擦面磨亮的同心圓
  for (let y = 18; y < h - 8; y += 3) {
    ctx.fillStyle = `rgba(200,200,200,${0.03 + rand() * 0.05})`;
    ctx.fillRect(0, y, w, 1);
  }
  // 鑽孔：三圈錯開的孔
  ctx.fillStyle = '#121212';
  for (let k = 0; k < 72; k++) {
    const ring = k % 3;
    const x = ((k + ring * 0.33) / 72) * w;
    const y = 34 + ring * 26;
    ctx.beginPath();
    ctx.ellipse(x, y, 4.5, 7, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // 內圈：連接帽的金屬
  ctx.fillStyle = '#9da2a8';
  ctx.fillRect(0, 0, w, 12);
  return canvasTexture(canvas, { anisotropy: 4 });
}

/**
 * 原創的盾形標誌：六角盾牌、裡面一道閃電形的「V」與三條橫線（不是任何真實廠牌的標誌）。
 */
export function drawEmblem(ctx, cx, cy, size, { gold = '#d8b25a', dark = '#0d0e10', glow = false } = {}) {
  const s = size / 2;
  ctx.save();
  ctx.translate(cx, cy);
  const shield = () => {
    ctx.beginPath();
    ctx.moveTo(-s * 0.78, -s * 0.92);
    ctx.lineTo(s * 0.78, -s * 0.92);
    ctx.lineTo(s * 0.9, -s * 0.2);
    ctx.lineTo(0, s);
    ctx.lineTo(-s * 0.9, -s * 0.2);
    ctx.closePath();
  };
  shield();
  ctx.fillStyle = gold;
  if (glow) {
    ctx.shadowColor = gold;
    ctx.shadowBlur = s * 0.4;
  }
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.scale(0.86, 0.86);
  shield();
  ctx.fillStyle = dark;
  ctx.fill();
  // 閃電形的 V
  ctx.beginPath();
  ctx.moveTo(-s * 0.55, -s * 0.62);
  ctx.lineTo(-s * 0.18, -s * 0.62);
  ctx.lineTo(s * 0.02, s * 0.1);
  ctx.lineTo(s * 0.22, -s * 0.62);
  ctx.lineTo(s * 0.55, -s * 0.62);
  ctx.lineTo(s * 0.06, s * 0.62);
  ctx.lineTo(-s * 0.06, s * 0.62);
  ctx.closePath();
  ctx.fillStyle = gold;
  ctx.fill();
  for (let k = 0; k < 3; k++) ctx.fillRect(-s * 0.6, -s * 0.82 + k * s * 0.07, s * 1.2, s * 0.035);
  ctx.restore();
}

function emblemTexture() {
  const { canvas, ctx } = makeCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);
  drawEmblem(ctx, 128, 128, 240);
  const texture = canvasTexture(canvas, { repeat: false });
  return texture;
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

/** 1 x 1 的灰色貼圖：車廂裡的環境光打折（只有車窗透進來的光） */
function shadeTexture(value) {
  const texture = new DataTexture(new Uint8Array([value, value, value, 255]), 1, 1);
  texture.needsUpdate = true;
  return track(texture);
}

/**
 * 車廂裡的材質：太陽陰影不加偏移（車頂才擋得住照進來的陽光），路燈（沒有陰影）照進來的光打 2 折。
 * 和 Cockpit.js 的做法一樣。
 */
const CABIN_LIGHTS = ShaderChunk.lights_fragment_begin.replace('directionalLightShadow.shadowBias', '0.0').replace(
  'getPointLightInfo( pointLight, geometryPosition, directLight );',
  'getPointLightInfo( pointLight, geometryPosition, directLight ); directLight.color *= 0.2;',
);
/**
 * 車廂補光：陽光照在路面、儀表板上再反射進車內的光，加上眼睛在車裡會自己適應亮度（遊戲沒有真的算光線反彈）。
 * 從上面來的比較多（擋風玻璃、天窗方向），朝下的面只有 35%。會乘上材質本身的顏色，所以黑色皮革、麂皮、
 * 碳纖維看得出質感，又不會變成發光。PlayerCar 每格依太陽、天空的亮度更新（晚上剩一點路燈的光）。
 */
export const CABIN_FILL = { value: new Color(0, 0, 0) };
const CABIN_FILL_CODE = `${CABIN_LIGHTS}
#if defined( RE_IndirectDiffuse )
	irradiance += cabinFill * ( 0.675 + 0.325 * dot( geometryNormal, normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz ) ) );
#endif`;
function cabin(material, key) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.cabinFill = CABIN_FILL;
    shader.fragmentShader = `uniform vec3 cabinFill;\n${shader.fragmentShader.replace('#include <lights_fragment_begin>', CABIN_FILL_CODE)}`;
  };
  material.customProgramCacheKey = () => `svj-cabin-${key}`;
  return material;
}

// ---------------------------------------------------------------------------

export const PAINT_COLOR = '#78c11f'; // 亮黃綠色珍珠漆（照片裡的那種螳螂綠）
export const STITCH_COLOR = '#7fcf2a'; // 內裝的綠色縫線

/**
 * 建立整台車用到的材質（只建一次）。
 * 回傳的物件也包含 dispose()，把所有材質和貼圖釋放掉（避免記憶體洩漏）。
 */
export function createSvjMaterials() {
  const carbon = carbonTextures();
  carbon.map.repeat.set(9, 9);
  carbon.anisotropyMap.repeat.set(9, 9);
  carbon.normalMap.repeat.set(9, 9);
  const flakes = flakeNormal();
  flakes.repeat.set(26, 26);
  const leatherGrain = grainNormal(7, 256, 0.8);
  leatherGrain.repeat.set(10, 10);
  const suede = grainNormal(23, 128, 0.35);
  suede.repeat.set(18, 18);
  const quilt = hexQuiltTextures(STITCH_COLOR);
  quilt.map.repeat.set(9, 9);
  quilt.normalMap.repeat.set(9, 9);
  const honeycomb = honeycombAlpha();
  honeycomb.repeat.set(30, 26);
  const treadN = treadNormal();
  treadN.repeat.set(1, 40);
  const shade = shadeTexture(66);
  const inside = { aoMap: shade, aoMapIntensity: 0.6 }; // 車廂裡的天空光打折（車窗不大）；車內主要的亮度來自 CABIN_FILL

  const paint = new MeshPhysicalMaterial({
    name: 'SvjPaint',
    color: PAINT_COLOR,
    metalness: 0.55,
    roughness: 0.32,
    clearcoat: 1,
    clearcoatRoughness: 0.035,
    normalMap: flakes,
    normalScale: new Vector2(0.07, 0.07),
    iridescence: 0.18, // 珍珠漆：角度不同時顏色稍微偏移
    iridescenceIOR: 1.45,
    envMapIntensity: 1.25,
    shadowSide: DoubleSide,
  });

  const carbonGloss = new MeshPhysicalMaterial({
    name: 'SvjCarbon',
    color: '#ffffff',
    map: carbon.map,
    normalMap: carbon.normalMap,
    normalScale: new Vector2(0.25, 0.25),
    metalness: 0.3,
    roughness: 0.38,
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    envMapIntensity: 1.1,
    shadowSide: DoubleSide,
  });
  const carbonMatte = carbonGloss.clone();
  carbonMatte.name = 'SvjCarbonMatte';
  carbonMatte.clearcoat = 0.25;
  carbonMatte.clearcoatRoughness = 0.35;
  carbonMatte.roughness = 0.5;

  const glassOut = new MeshPhysicalMaterial({
    name: 'SvjGlass',
    color: '#0b1014',
    metalness: 0,
    roughness: 0.02,
    transparent: true,
    opacity: 0.42,
    envMapIntensity: 2.2,
    specularIntensity: 1,
    depthWrite: false,
    side: FrontSide,
  });
  // 從車內看出去的那一面幾乎透明（擋風玻璃不能把外面的景色變暗太多）
  const glassIn = new MeshPhysicalMaterial({
    name: 'SvjGlassInside',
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
    gloss: new MeshPhysicalMaterial({ name: 'SvjGlossBlack', color: '#060708', roughness: 0.12, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.03 }),
    satin: new MeshStandardMaterial({ name: 'SvjSatinBlack', color: '#0c0d0f', roughness: 0.58, metalness: 0.1, shadowSide: DoubleSide }),
    plastic: new MeshStandardMaterial({ name: 'SvjPlastic', color: '#131416', roughness: 0.72, metalness: 0 }),
    mesh: new MeshStandardMaterial({
      name: 'SvjHoneycomb',
      color: '#0b0b0c',
      roughness: 0.6,
      metalness: 0.2,
      alphaMap: honeycomb,
      alphaTest: 0.5,
      side: DoubleSide,
    }),
    void: new MeshBasicMaterial({ name: 'SvjVoid', color: '#020203' }), // 進氣口深處（看起來像黑洞）
    innerDark: new MeshStandardMaterial({ name: 'SvjInnerDark', color: '#050506', roughness: 0.9, metalness: 0, side: BackSide }), // 外殼內側
    chrome: new MeshStandardMaterial({ name: 'SvjChrome', color: '#dfe3e7', metalness: 1, roughness: 0.14 }),
    mirrorGlass: new MeshStandardMaterial({ name: 'SvjMirrorGlass', color: '#aab3bc', metalness: 1, roughness: 0.04 }),
    aluminium: new MeshStandardMaterial({ name: 'SvjAluminium', color: '#b9bec4', metalness: 1, roughness: 0.32 }),
    titanium: new MeshStandardMaterial({ name: 'SvjTitanium', color: '#8a8780', metalness: 1, roughness: 0.28 }),
    exhaustInner: new MeshStandardMaterial({ name: 'SvjExhaustInner', color: '#1a1512', metalness: 0.8, roughness: 0.55 }),
    rim: new MeshPhysicalMaterial({ name: 'SvjRim', color: '#1a1c1f', metalness: 0.75, roughness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.1 }),
    rimLip: new MeshStandardMaterial({ name: 'SvjRimLip', color: '#c9ced3', metalness: 1, roughness: 0.2 }),
    tire: new MeshStandardMaterial({ name: 'SvjTire', color: '#151617', roughness: 0.9, metalness: 0, normalMap: treadN }),
    sidewall: new MeshStandardMaterial({ name: 'SvjSidewall', map: sidewallTexture('355/25 ZR21'), roughness: 0.86, metalness: 0 }),
    sidewallFront: new MeshStandardMaterial({ name: 'SvjSidewallFront', map: sidewallTexture('255/30 ZR20'), roughness: 0.86, metalness: 0 }),
    disc: new MeshStandardMaterial({ name: 'SvjDisc', map: discTexture(), metalness: 0.55, roughness: 0.42 }),
    caliper: new MeshPhysicalMaterial({ name: 'SvjCaliper', color: '#e3b51c', metalness: 0.1, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.08 }),
    wellLiner: new MeshStandardMaterial({ name: 'SvjWheelWell', color: '#0a0a0b', roughness: 0.9, metalness: 0, side: DoubleSide }),
    emblem: new MeshStandardMaterial({ name: 'SvjEmblem', map: emblemTexture(), transparent: true, metalness: 0.6, roughness: 0.3, alphaTest: 0.05 }),
    plate: new MeshStandardMaterial({ name: 'SvjPlate', map: plateTexture('VLX-8700'), roughness: 0.45, metalness: 0.1 }),
    // 車燈：外殼、透明燈罩、會亮的燈（亮度每格畫面由 SvjModel 調整）
    lens: new MeshPhysicalMaterial({ name: 'SvjLens', color: '#ffffff', metalness: 0, roughness: 0.02, transparent: true, opacity: 0.16, envMapIntensity: 2.5, depthWrite: false }),
    reflector: new MeshStandardMaterial({ name: 'SvjReflector', color: '#c6ccd2', metalness: 1, roughness: 0.22 }),
    lampHousing: new MeshStandardMaterial({ name: 'SvjLampHousing', color: '#121315', metalness: 0.4, roughness: 0.45 }),
    drl: new MeshBasicMaterial({ name: 'SvjDRL', color: '#30343a', toneMapped: false }),
    beam: new MeshBasicMaterial({ name: 'SvjLowBeam', color: '#2a2d31', toneMapped: false }),
    tail: new MeshBasicMaterial({ name: 'SvjTail', color: '#3a0708', toneMapped: false }),
    brake: new MeshBasicMaterial({ name: 'SvjBrake', color: '#3a0708', toneMapped: false }),
    indicatorL: new MeshBasicMaterial({ name: 'SvjIndicatorL', color: '#3a2508', toneMapped: false }),
    indicatorR: new MeshBasicMaterial({ name: 'SvjIndicatorR', color: '#3a2508', toneMapped: false }),
    reverse: new MeshBasicMaterial({ name: 'SvjReverse', color: '#2b2d30', toneMapped: false }),
    flame: new MeshBasicMaterial({ name: 'SvjFlame', color: '#ff8a2a', transparent: true, opacity: 0, depthWrite: false, toneMapped: false }),
    // 車內（環境光打折、陰影不加偏移）
    alcantara: cabin(
      new MeshPhysicalMaterial({ name: 'SvjAlcantara', color: '#36373b', roughness: 0.95, metalness: 0, sheen: 1, sheenRoughness: 0.75, sheenColor: new Color('#4a4c52'), normalMap: suede, normalScale: new Vector2(0.4, 0.4), envMapIntensity: 0.5, ...inside }),
      'alcantara',
    ),
    leather: cabin(
      new MeshPhysicalMaterial({ name: 'SvjLeather', color: '#323336', roughness: 0.55, metalness: 0, sheen: 0.4, sheenRoughness: 0.5, sheenColor: new Color('#3e3f44'), normalMap: leatherGrain, normalScale: new Vector2(0.5, 0.5), envMapIntensity: 0.6, ...inside }),
      'leather',
    ),
    quilt: cabin(
      new MeshPhysicalMaterial({ name: 'SvjQuilt', color: '#ffffff', map: quilt.map, normalMap: quilt.normalMap, normalScale: new Vector2(0.9, 0.9), roughness: 0.9, sheen: 0.8, sheenRoughness: 0.7, sheenColor: new Color('#45474d'), envMapIntensity: 0.5, ...inside }),
      'quilt',
    ),
    lining: cabin(new MeshStandardMaterial({ name: 'SvjLining', color: '#38393c', roughness: 0.95, metalness: 0, side: BackSide, envMapIntensity: 0.35, ...inside }), 'lining'),
    cabinCarbon: cabin(
      new MeshPhysicalMaterial({ name: 'SvjCabinCarbon', color: new Color(2.2, 2.2, 2.2) /* 碳纖維貼圖很暗，車內的調亮一點 */, map: carbon.map, normalMap: carbon.normalMap, normalScale: new Vector2(0.2, 0.2), metalness: 0.3, roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.08, envMapIntensity: 0.7, ...inside }),
      'carbon',
    ),
    cabinPlastic: cabin(new MeshStandardMaterial({ name: 'SvjCabinPlastic', color: '#2d2e31', roughness: 0.6, metalness: 0.05, envMapIntensity: 0.5, ...inside }), 'plastic'),
    cabinMetal: cabin(new MeshStandardMaterial({ name: 'SvjCabinMetal', color: '#b4b9bf', roughness: 0.3, metalness: 1, envMapIntensity: 0.8, ...inside }), 'metal'),
    cabinDark: cabin(new MeshStandardMaterial({ name: 'SvjCabinDark', color: '#2c2f33', roughness: 0.4, metalness: 0.9, envMapIntensity: 0.6, ...inside }), 'darkmetal'),
    stitch: cabin(new MeshStandardMaterial({ name: 'SvjStitch', color: new Color(STITCH_COLOR).multiplyScalar(0.6), roughness: 0.7, metalness: 0, ...inside }), 'stitch'),
    belt: cabin(new MeshStandardMaterial({ name: 'SvjBelt', color: '#303135', roughness: 0.85, metalness: 0, side: DoubleSide, ...inside }), 'belt'),
    redCover: cabin(new MeshPhysicalMaterial({ name: 'SvjStartCover', color: '#c3141b', roughness: 0.25, metalness: 0.2, clearcoat: 1, ...inside }), 'red'),
    // 駕駛的手和袖子（駕駛座視角，Cockpit.js 用）：顏色和一般車一樣，但這台車的車內補光比較亮，所以調暗一點
    skin: cabin(new MeshStandardMaterial({ name: 'SvjDriverSkin', color: new Color('#e2b48d').multiplyScalar(0.7), roughness: 0.7, envMapIntensity: 0.5, ...inside }), 'skin'),
    sleeve: cabin(new MeshStandardMaterial({ name: 'SvjDriverSleeve', color: new Color('#e8613c').multiplyScalar(0.7), roughness: 0.85, envMapIntensity: 0.5, ...inside }), 'sleeve'),
    button: cabin(new MeshStandardMaterial({ name: 'SvjButton', color: '#35373b', roughness: 0.4, metalness: 0.2, ...inside }), 'button'),
    // 開關、按鍵上會亮的小燈
    glowGreen: new MeshBasicMaterial({ name: 'SvjGlowGreen', color: '#59d43a', toneMapped: false }),
    glowRed: new MeshBasicMaterial({ name: 'SvjGlowRed', color: '#ff2b2b', toneMapped: false }),
    glowWhite: new MeshBasicMaterial({ name: 'SvjGlowWhite', color: '#e8eef5', toneMapped: false }),
    glowAmber: new MeshBasicMaterial({ name: 'SvjGlowAmber', color: '#ffad2b', toneMapped: false }),
    // 會變亮暗的：引擎啟動鈕（熄火時慢慢閃）、駕駛模式按鈕（選到的那顆亮）
    glowStart: new MeshBasicMaterial({ name: 'SvjGlowStart', color: '#3a0505', toneMapped: false }),
    modeA: new MeshBasicMaterial({ name: 'SvjModeStrada', color: '#1a221d', toneMapped: false }),
    modeB: new MeshBasicMaterial({ name: 'SvjModeSport', color: '#241c10', toneMapped: false }),
    modeC: new MeshBasicMaterial({ name: 'SvjModeCorsa', color: '#26131a', toneMapped: false }),
    dispose() {
      for (const value of Object.values(materials)) if (value && value.isMaterial) value.dispose();
      for (const texture of textures) texture.dispose();
      textures.length = 0;
    },
  };
  return materials;
}
