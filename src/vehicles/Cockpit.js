import {
  BackSide,
  CanvasTexture,
  CircleGeometry,
  CylinderGeometry,
  DataTexture,
  Euler,
  Group,
  HalfFloatType,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  SRGBColorSpace,
  ShaderChunk,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  WebGLRenderTarget,
} from 'three';
import { PartBuilder, clipPolygonY, fullOutline, loft } from './PartBuilder.js';
import { engineState } from './engine.js';
import { rgb } from './models/common.js';
import { clamp, damp, lerp } from '../utils/math.js';

const UP = new Vector3(0, 1, 0);
const IDENTITY = new Matrix4();
const MIRROR_INTERVAL = 1 / 30; // 後照鏡畫面每秒最多更新 30 次
const DISPLAY_INTERVAL = 0.25; // 儀表數字、中控螢幕每秒更新 4 次（指針每格都動）
const DIAL_START = Math.PI * 1.25; // 指針從左下（7 點半方向）開始
const DIAL_SWEEP = Math.PI * 1.5; // 順時針轉 270 度到右下
const FONT = '"Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif';
const BACKWARD = new Quaternion().setFromEuler(new Euler(-0.035, Math.PI, 0, 'YXZ')); // 後照鏡的鏡頭朝後、稍微往下

const _v = new Vector3();
const _d = new Vector3();
const _m = new Matrix4();
const _q = new Quaternion();
const _axis = new Vector3();
const _engine = {};
// [自動駕駛] 手放開方向盤時用的暫存
const _e = new Vector3();
const _m2 = new Matrix4();
const _p1 = new Vector3();
const _p2 = new Vector3();
const _q1 = new Quaternion();
const _q2 = new Quaternion();
const _s1 = new Vector3();
const _s2 = new Vector3();

const palette = (entries) => Object.fromEntries(Object.entries(entries).map(([key, hex]) => [key, rgb(hex)]));

/** 車內那一層（車門內板、車頂內襯）的顏色：依照斷面的標籤 */
const CAR_LINING = palette({
  under: '#1b1c1e',
  rocker: '#1b1c1e',
  skirt: '#222326',
  side: '#2a2b2f',
  upper: '#3a3b40',
  shoulder: '#1e1f22',
  gh: '#99958d',
  rail: '#a8a49b',
  roof: '#b3afa6',
  end: '#b3afa6',
  cap: '#1e1f22',
  default: '#2a2b2f',
});
const BUS_LINING = palette({
  under: '#55595d',
  rocker: '#55595d',
  low: '#8e949a',
  stripe: '#b7bcc1',
  side: '#c2c6ca',
  win: '#cdd1d4',
  top: '#d8dbdd',
  corner: '#e0e2e3',
  roof: '#e8e9ea',
  end: '#e8e9ea',
  cap: '#b7bcc1',
  default: '#c2c6ca',
});

const C = palette({
  dashTop: '#2c2e32',
  dash: '#3a3c41',
  dashLow: '#2a2b2f',
  strip: '#5a5f66',
  vent: '#0b0c0e',
  slat: '#2c2e32',
  binnacle: '#121315',
  pod: '#34363b',
  console: '#1c1d20',
  seat: '#2a2b2f',
  seatSide: '#1f2023',
  stitch: '#3b3d42',
  visor: '#b8b4ab',
  housing: '#18191b',
  bezel: '#0a0b0c',
  knob: '#18191b',
  chrome: '#a4aab1',
  rim: '#151618',
  hub: '#1c1d20',
  spoke: '#585d64',
  pad: '#18191b',
  emblem: '#8d939a',
  column: '#17181a',
  busSeat: '#2c5a9a',
  busFrame: '#8e959c',
  pole: '#e2b21c',
  fare: '#3a3d42',
  partition: '#a2a8ae',
  meter: '#121314',
  meterRed: '#d0261c',
});

/**
 * 車廂裡的材質：太陽陰影不加偏移。
 * 整座城市的陰影偏移很大（約 0.5 公尺，避免大樓、地面出現陰影條紋），
 * 但這樣離車頂只有半公尺的方向盤、雙手就照不到車頂的影子，看起來像車頂不存在。
 * 駕駛艙的零件自己不投射陰影，偏移設成 0 也不會出現條紋。
 * 另外路燈沒有陰影，照進車裡的光要自己打折。
 */
const CABIN_LIGHTS = ShaderChunk.lights_fragment_begin.replace('directionalLightShadow.shadowBias', '0.0')
  // 路燈（點光源）沒有陰影，會直接照進車裡：車頂擋掉大部分，只留 2 成
  .replace('getPointLightInfo( pointLight, geometryPosition, directLight );', 'getPointLightInfo( pointLight, geometryPosition, directLight ); directLight.color *= 0.2;');
function cabinShadows(material) {
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <lights_fragment_begin>', CABIN_LIGHTS);
  };
  material.customProgramCacheKey = () => 'cabin-shadows';
  return material;
}

// ---------------------------------------------------------------------------
// 幾何工具

/** 把車身的斷面往內縮一點，變成車內那一層；地板不低於 floorY */
function insetSection(points, inset, floorY) {
  const n = points.length;
  const out = new Array(n);
  let nx = 0;
  let ny = 1;
  for (let k = 0; k < n; k++) {
    const a = points[Math.max(0, k - 1)];
    const c = points[Math.min(n - 1, k + 1)];
    const tx = c[0] - a[0];
    const ty = c[1] - a[1];
    const length = Math.hypot(tx, ty);
    if (length > 1e-6) {
      // 斷面由底部繞到頂部（逆時針），車內在前進方向的左手邊
      nx = -ty / length;
      ny = tx / length;
    }
    let x = points[k][0] + nx * inset;
    const y = points[k][1] + ny * inset;
    if (k === 0 || k === n - 1) x = 0;
    out[k] = [Math.max(0, x), Math.max(y, floorY), points[k][2]];
  }
  return out;
}

/** 車內在高度 y 的半寬（從斷面找到 y 那個高度的牆壁位置） */
function innerHalfWidth(interior, inset, z, y) {
  const ring = insetSection(interior.section(z), inset, interior.floorY);
  let best = 0;
  for (let k = 0; k < ring.length - 1; k++) {
    const [x0, y0] = ring[k];
    const [x1, y1] = ring[k + 1];
    if ((y0 - y) * (y1 - y) > 0 || y0 === y1) continue;
    const t = (y - y0) / (y1 - y0);
    best = Math.max(best, lerp(x0, x1, t));
  }
  return best;
}

/** 車內頂棚在 z 位置的高度 */
function headlinerY(interior, inset, z) {
  const ring = insetSection(interior.section(z), inset, interior.floorY);
  return ring[ring.length - 1][1];
}

/** 讓物體的 +Z 面朝向 target（在車身座標裡） */
function faceToward(object, target) {
  _m.lookAt(_v.fromArray(target), object.position, UP);
  object.quaternion.setFromRotationMatrix(_m);
}

/**
 * 後照鏡的鏡面：顯示後方畫面的其中一段（左右翻轉，像真的鏡子）。
 * vScale 小於 1：上下只取中間一段（扁長的鏡子畫面才不會被左右拉太寬）；ellipse：橢圓形的鏡面
 */
function mirrorGeometry(width, height, u0, u1, vScale = 1, ellipse = false) {
  const geometry = ellipse ? new CircleGeometry(0.5, 40).scale(width, height, 1) : new PlaneGeometry(width, height);
  const uv = geometry.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setX(i, lerp(u0, u1, uv.getX(i)));
    uv.setY(i, 0.5 + (uv.getY(i) - 0.5) * vScale);
  }
  return geometry;
}

/** 沿著一條斷面輪廓（z, y）往 x 方向擠出（儀表板用） */
function extrudeX(b, x0, x1, profile, colors) {
  for (let k = 0; k < profile.length - 1; k++) {
    const [za, ya] = profile[k];
    const [zb, yb] = profile[k + 1];
    const outward = [0, zb - za, -(yb - ya)];
    b.face(
      [
        [x0, ya, za],
        [x1, ya, za],
        [x1, yb, zb],
        [x0, yb, zb],
      ],
      outward,
      colors[Math.min(k, colors.length - 1)],
    );
  }
}

// ---------------------------------------------------------------------------
// 儀表、螢幕的畫面（canvas）

function canvasTexture(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return { canvas, ctx: canvas.getContext('2d'), texture };
}

/** 指針錶的角度（數學角度，逆時針為正）：0 → 左下，1 → 右下 */
const dialAngle = (fraction) => DIAL_START - DIAL_SWEEP * clamp(fraction, 0, 1);

function drawDial(ctx, cx, cy, r, { max, major, minor, label, unit, red = Infinity, scale = 1 }) {
  const face = ctx.createRadialGradient(cx, cy, r * 0.1, cx, cy, r);
  face.addColorStop(0, '#1a1e23');
  face.addColorStop(1, '#07080a');
  ctx.fillStyle = face;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#4b525b';
  ctx.stroke();
  if (red < max) {
    ctx.beginPath();
    ctx.arc(cx, cy, r - 13, -dialAngle(red / max), -dialAngle(1));
    ctx.lineWidth = 9;
    ctx.strokeStyle = '#b3201a';
    ctx.stroke();
  }
  for (let v = 0; v <= max + 1e-6; v += minor) {
    const a = dialAngle(v / max);
    const isMajor = Math.abs(v / major - Math.round(v / major)) < 1e-6;
    const r0 = r - (isMajor ? 24 : 15);
    const r1 = r - 7;
    const c = Math.cos(a);
    const s = Math.sin(a);
    ctx.beginPath();
    ctx.moveTo(cx + c * r0, cy - s * r0);
    ctx.lineTo(cx + c * r1, cy - s * r1);
    ctx.lineWidth = isMajor ? 4 : 2;
    ctx.strokeStyle = v >= red ? '#ff4b3e' : '#e6eaef';
    ctx.stroke();
    if (isMajor) {
      const rn = r - 44;
      ctx.fillStyle = v >= red ? '#ff4b3e' : '#f2f4f7';
      ctx.font = `600 ${Math.round(r * 0.19)}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(Math.round(v / scale)), cx + c * rn, cy - s * rn);
    }
  }
  ctx.fillStyle = '#9aa3ad';
  ctx.font = `500 ${Math.round(r * 0.13)}px ${FONT}`;
  ctx.fillText(unit, cx, cy + r * 0.42);
  if (label) ctx.fillText(label, cx, cy + r * 0.6);
}

/** 汽車的儀表板：左邊轉速表、右邊速度表、中間數位顯示（檔位、時速、里程、時間、油量） */
class ClusterDisplay {
  constructor() {
    Object.assign(this, canvasTexture(768, 256));
    this.layout = { tach: [146, 128], speed: [622, 128], radius: 116 };
    this._bases = new Map();
  }

  _base(speedoMax) {
    let base = this._bases.get(speedoMax);
    if (base) return base;
    base = document.createElement('canvas');
    base.width = 768;
    base.height = 256;
    const ctx = base.getContext('2d');
    ctx.fillStyle = '#050607';
    ctx.fillRect(0, 0, 768, 256);
    const { tach, speed, radius } = this.layout;
    drawDial(ctx, tach[0], tach[1], radius, { max: 8000, major: 1000, minor: 500, unit: 'x1000 r/min', red: 6300, scale: 1000 });
    const step = speedoMax > 180 ? 20 : speedoMax > 130 ? 20 : 10;
    drawDial(ctx, speed[0], speed[1], radius, { max: speedoMax, major: step * 2, minor: step, unit: 'km/h' });
    // 中間的數位區
    ctx.fillStyle = '#0c1014';
    ctx.strokeStyle = '#27313b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(284, 22, 200, 212, 14);
    ctx.fill();
    ctx.stroke();
    this._bases.set(speedoMax, base);
    return base;
  }

  draw({ speedoMax, kmh, gear, odometer, trip, clock, temperature, fuel, lightsOn }) {
    const { ctx } = this;
    ctx.drawImage(this._base(speedoMax), 0, 0);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#e9eef3';
    ctx.font = `600 22px ${FONT}`;
    ctx.fillText(clock, 330, 52);
    ctx.fillStyle = '#9fb1c2';
    ctx.fillText(`${temperature}°C`, 440, 52);
    ctx.fillStyle = '#ffffff';
    ctx.font = `700 64px ${FONT}`;
    ctx.fillText(String(Math.round(kmh)), 384, 122);
    ctx.fillStyle = '#93a2b1';
    ctx.font = `500 16px ${FONT}`;
    ctx.fillText('km/h', 384, 142);
    // 檔位
    ctx.font = `700 34px ${FONT}`;
    ctx.fillStyle = gear === 'R' ? '#ff6b4a' : '#7ee0ff';
    ctx.fillText(gear, 384, 186);
    ctx.font = `500 15px ${FONT}`;
    ctx.fillStyle = '#c3ccd6';
    ctx.fillText(`ODO ${String(Math.floor(odometer)).padStart(6, '0')} km`, 384, 212);
    ctx.fillText(`TRIP ${trip.toFixed(1)}`, 384, 228);
    // 油量（左下的小格子）
    for (let k = 0; k < 8; k++) {
      ctx.fillStyle = k < Math.round(fuel * 8) ? (fuel < 0.2 ? '#ff9b2e' : '#e9eef3') : '#2a323b';
      ctx.fillRect(300 + k * 9, 160, 6, 14);
    }
    ctx.fillStyle = '#7b8794';
    ctx.font = `500 12px ${FONT}`;
    ctx.fillText('FUEL', 334, 154);
    // 頭燈指示燈
    if (lightsOn) {
      ctx.fillStyle = '#3fd46a';
      ctx.beginPath();
      ctx.arc(458, 164, 8, 0, Math.PI * 2);
      ctx.fill();
    }
    this.texture.needsUpdate = true;
  }
}

/** 中控螢幕：導航（小地圖）、時間、方向、虛構的廣播電台 */
class NavDisplay {
  constructor(minimap) {
    Object.assign(this, canvasTexture(320, 180));
    this.minimap = minimap;
  }

  draw({ clock, heading, kmh, weather, temperature }) {
    const { ctx } = this;
    ctx.fillStyle = '#0b1015';
    ctx.fillRect(0, 0, 320, 180);
    ctx.fillStyle = '#16212b';
    ctx.fillRect(8, 8, 164, 164);
    const map = this.minimap;
    if (map && map.width > 0) ctx.drawImage(map, 8, 8, 164, 164);
    ctx.strokeStyle = '#2c3a47';
    ctx.lineWidth = 2;
    ctx.strokeRect(8, 8, 164, 164);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#f3f6f9';
    ctx.font = `700 30px ${FONT}`;
    ctx.fillText(clock, 184, 42);
    ctx.fillStyle = '#8fd3ff';
    ctx.font = `600 17px ${FONT}`;
    ctx.fillText(`往 ${heading}`, 184, 70);
    ctx.fillStyle = '#c9d2db';
    ctx.font = `500 15px ${FONT}`;
    ctx.fillText(`${weather} ${temperature}°C`, 184, 94);
    ctx.fillText(`${Math.round(kmh)} km/h`, 184, 116);
    ctx.fillStyle = '#ffcf6b';
    ctx.font = `600 15px ${FONT}`;
    ctx.fillText('♪ GO FM 98.7', 184, 146);
    ctx.fillStyle = '#8d99a5';
    ctx.font = `500 13px ${FONT}`;
    ctx.fillText('城市之聲', 184, 166);
    this.texture.needsUpdate = true;
  }
}

/** 機車的液晶儀表：大大的時速、油量格、里程、時間 */
class ScooterDisplay {
  constructor() {
    Object.assign(this, canvasTexture(256, 160));
  }

  draw({ kmh, fuel, odometer, clock, lightsOn }) {
    const { ctx } = this;
    ctx.fillStyle = '#0a0e11';
    ctx.fillRect(0, 0, 256, 160);
    ctx.strokeStyle = '#33414c';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, 252, 156);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#e8f7ff';
    ctx.font = `700 76px ${FONT}`;
    ctx.fillText(String(Math.round(kmh)), 176, 92);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#8fd3ff';
    ctx.font = `600 18px ${FONT}`;
    ctx.fillText('km/h', 184, 90);
    ctx.fillStyle = '#c4d0da';
    ctx.font = `500 16px ${FONT}`;
    ctx.fillText(clock, 16, 30);
    ctx.textAlign = 'right';
    ctx.fillText(`ODO ${String(Math.floor(odometer)).padStart(5, '0')}`, 240, 30);
    for (let k = 0; k < 6; k++) {
      ctx.fillStyle = k < Math.round(fuel * 6) ? '#e8f7ff' : '#26313a';
      ctx.fillRect(16 + k * 22, 122, 18, 22);
    }
    ctx.textAlign = 'left';
    ctx.fillStyle = '#7f8c98';
    ctx.font = `500 13px ${FONT}`;
    ctx.fillText('E', 16, 116);
    ctx.fillText('F', 136, 116);
    if (lightsOn) {
      ctx.fillStyle = '#4fa3ff';
      ctx.fillRect(206, 124, 34, 18);
    }
    this.texture.needsUpdate = true;
  }
}

// ---------------------------------------------------------------------------
// 駕駛艙的零件

/** 車內那一層：車門內板、地毯、車頂內襯、A/B/C 柱（車窗的地方是空的） */
function buildLining(interior, kind) {
  const b = new PartBuilder();
  const inset = kind === 'bus' ? 0.05 : 0.035;
  const colors = kind === 'bus' ? BUS_LINING : CAR_LINING;
  const section = (z) => insetSection(interior.section(z), inset, interior.floorY);
  const rings = loft({
    stations: interior.stations,
    section,
    classify(cell) {
      if (interior.isWindow(cell.tag, cell.z, cell.side)) return null;
      return { builder: b, color: colors[cell.tag] ?? colors.default };
    },
  });
  const first = interior.stations[0];
  const last = interior.stations[interior.stations.length - 1];
  const front = fullOutline(rings[0], first);
  for (const [y0, y1] of interior.frontBands) {
    const piece = clipPolygonY(front, y0, y1);
    if (piece.length >= 3) b.face(piece, [0, 0, -1], colors.cap);
  }
  const back = fullOutline(rings[rings.length - 1], last);
  for (const [y0, y1] of interior.rearBands) {
    const piece = clipPolygonY(back, y0, y1);
    if (piece.length >= 3) b.face(piece, [0, 0, 1], colors.cap);
  }
  return { builder: b, inset };
}

/** 出風口：深色框＋幾條橫的葉片 */
function vent(b, cx, cy, z, w, h) {
  b.box(cx - w / 2, cy - h / 2, z - 0.006, cx + w / 2, cy + h / 2, z + 0.004, C.vent, ['front']);
  for (let k = 1; k < 4; k++) {
    const y = cy - h / 2 + (h * k) / 4;
    b.box(cx - w / 2 + 0.006, y - 0.002, z + 0.004, cx + w / 2 - 0.006, y + 0.002, z + 0.009, C.slat, ['front']);
  }
}

/** 一張座椅：座墊、側翼、椅背、頭枕（x 中心，hipZ 臀部位置） */
function seat(b, x, floorY, hipZ, { width = 0.5, headrest = true, back = 0.62 } = {}) {
  const w = width / 2;
  const cushionY = floorY + 0.27;
  b.obox([x, cushionY, hipZ - 0.06], [w, 0, 0], [0, 0.06, 0.01], [0, -0.012, 0.25], C.seat);
  for (const s of [1, -1]) b.obox([x + s * (w - 0.03), cushionY + 0.05, hipZ - 0.04], [0.035, 0, 0], [0, 0.05, 0], [0, 0, 0.22], C.seatSide);
  const lean = 0.22;
  const ay = [0, Math.cos(lean) * (back / 2), Math.sin(lean) * (back / 2)];
  const az = [0, -Math.sin(lean) * 0.065, Math.cos(lean) * 0.065];
  const center = [x, cushionY + 0.05 + ay[1], hipZ + 0.2 + ay[2]];
  b.obox(center, [w * 0.96, 0, 0], ay, az, C.seat);
  for (const s of [1, -1]) b.obox([x + s * (w - 0.025), center[1] - 0.05, center[2] - 0.035], [0.03, 0, 0], [0, ay[1] * 0.8, ay[2] * 0.8], [0, az[1], az[2] + 0.02], C.seatSide);
  if (headrest) {
    const top = [x, center[1] + ay[1] + 0.12, center[2] + ay[2] + 0.04];
    b.obox(top, [0.13, 0, 0], [0, 0.09, 0.01], [0, -0.01, 0.06], C.seat);
    for (const s of [1, -1]) b.cylinder([x + s * 0.07, top[1] - 0.11, top[2] - 0.012], [0, 1, 0], 0.006, 0.06, 6, C.chrome);
  }
}

/**
 * 握拳的手（右手；s = -1 時是左手）。手的座標：x 往外（離開方向盤中心）、y 沿著方向盤（逆時針）、z 朝向駕駛。
 * 拳頭包住方向盤，大拇指壓在方向盤內側、指向上方。
 */
function buildFist(s) {
  const b = new PartBuilder();
  const sphere = new SphereGeometry(1, 14, 10);
  const part = (x, y, z, sx, sy, sz, rz = 0) => {
    _m.compose(_v.set(x, y, z), _q.setFromAxisAngle(_axis.set(0, 0, 1), rz), _d.set(sx, sy, sz));
    b.addGeometry(sphere, _m, C.knob);
  };
  part(0.006, 0, 0.002, 0.03, 0.044, 0.031); // 拳頭
  part(0.016, 0.006 * s, 0.014, 0.022, 0.036, 0.02); // 手背
  part(-0.02, 0.016 * s, 0.021, 0.011, 0.026, 0.012, -0.45 * s); // 大拇指
  sphere.dispose();
  return b.build();
}

/** 方向盤：轉動的部分（輪圈、輻條、中間的安全氣囊蓋）與固定的方向機柱、撥桿 */
function buildSteeringWheel(radius) {
  const spin = new PartBuilder();
  const torus = new TorusGeometry(radius, radius * 0.085, 10, 40);
  spin.addGeometry(torus, IDENTITY, C.rim);
  torus.dispose();
  spin.cylinder([0, 0, 0.004], [0, 0, 1], radius * 0.3, 0.05, 18, C.hub);
  spin.obox([0, -radius * 0.04, 0.034], [radius * 0.34, 0, 0], [0, radius * 0.27, 0], [0, 0, 0.012], C.pad);
  spin.cylinder([0, radius * 0.02, 0.0475], [0, 0, 1], radius * 0.075, 0.004, 14, C.emblem);
  for (const s of [1, -1]) spin.beam([s * radius * 0.26, -radius * 0.05, 0.012], [s * radius * 0.93, -radius * 0.1, 0.0], radius * 0.3, 0.016, C.spoke, [0, 0, 1]);
  spin.beam([0, -radius * 0.26, 0.012], [0, -radius * 0.93, 0.0], radius * 0.26, 0.016, C.spoke, [0, 0, 1]);
  const fixed = new PartBuilder();
  fixed.cylinder([0, 0, -0.17], [0, 0, 1], 0.042, 0.26, 12, C.column);
  for (const s of [1, -1]) fixed.beam([s * 0.04, 0.025, -0.065], [s * radius * 0.78, 0.045, -0.075], 0.012, 0.012, C.column);
  return { spin, fixed };
}

// ---------------------------------------------------------------------------

/**
 * 駕駛座視角的駕駛艙（只有玩家正在開的那台車才有）：
 * 車內內裝、儀表板、會動的指針、中控螢幕、方向盤與雙手、遮陽板、座椅，
 * 以及真的會映出後方畫面的車內後照鏡與左右後照鏡（從車尾往後拍一張，分成三段）。
 * 機車則是龍頭上的液晶儀表、握著把手的雙手和兩支後照鏡。
 */
export class Cockpit {
  constructor({ scene, minimap }) {
    this.scene = scene;
    this.root = new Group();
    this.root.name = 'Cockpit';
    this.root.matrixAutoUpdate = false;
    this.root.visible = false;
    scene.add(this.root);

    this.cluster = new ClusterDisplay();
    this.nav = new NavDisplay(minimap);
    this.lcd = new ScooterDisplay();

    // 後照鏡：從車尾往後拍的畫面（寬 3：高 1，中間給車內後照鏡、兩邊給左右後照鏡）
    this.target = new WebGLRenderTarget(768, 256, { type: HalfFloatType });
    this.target.texture.name = 'MirrorView';
    this.mirrorCamera = new PerspectiveCamera(20, 3, 0.15, 900);

    // 車廂裡只有車窗透進來的光：環境光（天空、反射）打折，陽光照得到的地方照常（陰影會擋住）
    const shade = new DataTexture(new Uint8Array([56, 56, 56, 255]), 1, 1); // 只剩約 2 成的天空光
    shade.needsUpdate = true;
    const inside = { aoMap: shade, aoMapIntensity: 1 };
    this.materials = {
      lining: cabinShadows(new MeshStandardMaterial({ vertexColors: true, side: BackSide, roughness: 0.92, metalness: 0, envMapIntensity: 0.4, ...inside })),
      cabin: cabinShadows(new MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.06, envMapIntensity: 0.45, ...inside })),
      skin: cabinShadows(new MeshStandardMaterial({ color: '#e2b48d', roughness: 0.7, envMapIntensity: 0.5, ...inside })),
      sleeve: cabinShadows(new MeshStandardMaterial({ color: '#e8613c', roughness: 0.85, envMapIntensity: 0.5, ...inside })),
      // 騎機車時手在車外，不用打折
      skinOpen: new MeshStandardMaterial({ color: '#e2b48d', roughness: 0.7, envMapIntensity: 0.5 }),
      sleeveOpen: new MeshStandardMaterial({ color: '#e8613c', roughness: 0.85, envMapIntensity: 0.5 }),
      needle: new MeshBasicMaterial({ color: '#ff5a26', toneMapped: false }),
      hubCap: new MeshBasicMaterial({ color: '#1b1d20', toneMapped: false }),
      cluster: new MeshBasicMaterial({ map: this.cluster.texture, toneMapped: false }),
      nav: new MeshBasicMaterial({ map: this.nav.texture, toneMapped: false }),
      lcd: new MeshBasicMaterial({ map: this.lcd.texture, toneMapped: false }),
      mirror: new MeshBasicMaterial({ map: this.target.texture, color: '#d9dde1', fog: false }),
    };
    this._fists = { right: buildFist(1), left: buildFist(-1) };
    this._armGeometry = new CylinderGeometry(0.037, 0.045, 1, 12, 1, true);
    this._needleGeometry = new PlaneGeometry(0.0042, 0.05).translate(0, 0.017, 0);
    this._capGeometry = new CircleGeometry(0.0065, 14);

    this._kits = new Map();
    this.kit = null;
    this.car = null;
    this.mirrorsOn = true;
    this.odometer = 18000 + Math.floor(Math.random() * 60000);
    this.trip = 0;
    this.fuel = 0.78;
    this._mirrorTimer = 0;
    this._displayTimer = 0;
    this._speedNeedle = 0;
    this._rpmNeedle = 0;
  }

  /** 遊戲開始前先建好一台的駕駛艙並顯示，讓著色器一起預先編譯（第一次上車不會卡一下） */
  prewarm(car) {
    this._attach(car);
    this.root.matrix.copy(car.bodyMatrix);
    this.root.matrixWorldNeedsUpdate = true;
    this.root.visible = true;
  }

  /** 每格畫面：active 是不是駕駛座視角；info：時間、天氣、晚上與否 */
  update(dt, car, active, info) {
    if (!active || !car) {
      if (this.root.visible) this.root.visible = false;
      this.car = null;
      return;
    }
    if (this.car !== car || !this.kit || this.kit.type !== car.type) this._attach(car);
    this.root.visible = true;
    this.root.matrix.copy(car.bodyMatrix);
    this.root.matrixWorldNeedsUpdate = true;
    const kit = this.kit;
    const spec = car.spec;
    const speed = Math.abs(car.forwardSpeed);
    const kmh = speed * 3.6;
    this.odometer += (speed * dt) / 1000;
    this.trip += (speed * dt) / 1000;
    this.fuel = Math.max(0.08, this.fuel - speed * dt * 0.0000015);

    // 方向盤（機車是整個龍頭）跟著前輪轉
    const maxSteer = spec.maxSteer ?? 0.62;
    if (kit.wheel) {
      kit.wheel.spin.rotation.z = (car.steer / maxSteer) * kit.wheel.turns;
      kit.wheel.spin.updateMatrix();
    }
    if (kit.steerNode) {
      const p = car.model.steerPivot;
      _axis.fromArray(car.model.steerAxis);
      const node = kit.steerNode;
      node.matrix.makeTranslation(p[0], p[1], p[2]).multiply(_m.makeRotationAxis(_axis, car.steer));
      node.matrix.multiply(_m.makeTranslation(-p[0], -p[1], -p[2]));
      node.matrixWorldNeedsUpdate = true;
    }
    this._updateHands(kit, info.handsOff ?? 0); // [自動駕駛] 自動駕駛中：手離開方向盤，放在腿上
    this._updateArms(kit);
    // [座位] 坐副駕駛座、後座：方向盤上沒有玩家的手
    const handsVisible = !info.passenger;
    if (kit._handsVisible !== handsVisible) {
      kit._handsVisible = handsVisible;
      kit.group.traverse((obj) => {
        if (obj.isMesh && (obj.geometry === this._fists?.left || obj.geometry === this._fists?.right || obj.material === this.materials.skin || obj.material === this.materials.sleeve || obj.material === this.materials.sleeveOpen || kit.arms.some((arm) => arm.mesh === obj))) obj.visible = handsVisible;
      });
    }

    // 指針：時速、轉速
    const engine = engineState(car.forwardSpeed, car.controls.throttle, true, _engine);
    this._speedNeedle = damp(this._speedNeedle, kmh, 10, dt);
    this._rpmNeedle = damp(this._rpmNeedle, engine.rpm, 7, dt);
    if (kit.needles) {
      kit.needles.speed.rotation.z = dialAngle(this._speedNeedle / kit.speedoMax) - Math.PI / 2;
      kit.needles.rpm.rotation.z = dialAngle(this._rpmNeedle / 8000) - Math.PI / 2;
    }

    // 數字與螢幕（每秒幾次就夠了）
    this._displayTimer -= dt;
    if (this._displayTimer <= 0) {
      this._displayTimer = kit.kind === 'scooter' ? DISPLAY_INTERVAL * 0.6 : DISPLAY_INTERVAL;
      const lightsOn = info.night > 0.05;
      const temperature = Math.round(info.temperature);
      if (kit.kind === 'scooter') {
        this.lcd.draw({ kmh, fuel: this.fuel, odometer: this.odometer, clock: info.clock, lightsOn: true });
      } else if (kit.kind !== 'svj') {
        // 一般車的指針儀表與導航螢幕（超跑的數位儀表、中控螢幕由 PlayerCar 自己畫）
        this.cluster.draw({
          speedoMax: kit.speedoMax,
          kmh,
          gear: engine.label,
          odometer: this.odometer,
          trip: this.trip,
          clock: info.clock,
          temperature,
          fuel: this.fuel,
          lightsOn,
        });
        if (kit.hasNav) this.nav.draw({ clock: info.clock, heading: headingName(car.yaw), kmh, weather: info.weather, temperature });
      }
    }
  }

  /** 在主畫面之前呼叫：從車尾往後拍一張，貼到三面後照鏡上 */
  renderMirrors(renderer, scene, dt) {
    const kit = this.kit;
    if (!kit || !this.root.visible || kit.mirrors.length === 0) return;
    for (const mirror of kit.mirrors) mirror.visible = this.mirrorsOn;
    if (!this.mirrorsOn) return;
    this._mirrorTimer -= dt;
    if (this._mirrorTimer > 0) return;
    this._mirrorTimer = MIRROR_INTERVAL;

    const camera = this.mirrorCamera;
    const body = this.car.bodyMatrix;
    camera.position.copy(kit.rearCamera).applyMatrix4(body);
    camera.quaternion.setFromRotationMatrix(body).multiply(BACKWARD);
    // 鏡面本身不能出現在自己的畫面裡（會變成無限反射，WebGL 也不允許）
    for (const mirror of kit.mirrors) mirror.visible = false;
    const autoUpdate = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false; // 陰影沿用主畫面的，不重算
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(previous);
    renderer.shadowMap.autoUpdate = autoUpdate;
    for (const mirror of kit.mirrors) mirror.visible = true;
  }

  _attach(car) {
    if (this.kit) this.root.remove(this.kit.group);
    let kit = this._kits.get(car.type);
    if (!kit) {
      const kind = car.model.cabin.kind;
      if (kind === 'scooter') kit = this._buildScooterKit(car);
      else if (kind === 'svj' || kind === 'p1') kit = this._buildSvjKit(car); // [P1 超跑] 油電超跑的車內也都在自己的模型裡
      else kit = this._buildCabinKit(car);
      this._kits.set(car.type, kit);
    }
    this.root.add(kit.group);
    this.kit = kit;
    this.car = car;
    this._mirrorTimer = 0;
    this._displayTimer = 0;
    this._speedNeedle = Math.abs(car.forwardSpeed) * 3.6;
    this.trip = 0;
  }

  _mesh(geometry, material, parent, { shadows = true } = {}) {
    const mesh = new Mesh(geometry, material);
    mesh.castShadow = false;
    mesh.receiveShadow = shadows;
    parent.add(mesh);
    return mesh;
  }

  /** 前臂：從手肘（車身座標，固定）連到手腕（跟著方向盤或龍頭動） */
  _arm(kit, elbow, wrist, chain, material = this.materials.sleeve) {
    const mesh = this._mesh(this._armGeometry, material, kit.group);
    kit.arms.push({ mesh, elbow: new Vector3(...elbow), wrist: new Vector3(...wrist), chain });
  }

  _updateArms(kit) {
    const off = kit._handsOff ?? 0; // [自動駕駛] 手放在腿上：手肘、手腕也跟著移過去
    for (const arm of kit.arms) {
      _v.copy(arm.wrist);
      for (const node of arm.chain) _v.applyMatrix4(node.matrix);
      _e.copy(arm.elbow);
      if (off > 0 && arm.rest) {
        _v.lerp(arm.rest.wrist, off);
        _e.lerp(arm.rest.elbow, off);
      }
      _d.subVectors(_v, _e);
      const length = _d.length();
      if (length < 1e-4) continue;
      _d.divideScalar(length);
      arm.mesh.position.copy(_e).addScaledVector(_d, length / 2);
      arm.mesh.quaternion.setFromUnitVectors(UP, _d);
      arm.mesh.scale.set(1, length, 1);
    }
  }

  /**
   * [自動駕駛] 記下這隻手「放在腿上」的位置（車身座標）：自動駕駛中手離開方向盤，放鬆地擱在大腿上，方向盤自己轉。
   * 手還是方向盤（chain）的子物件，握著時照原本的位置；放開時每格把腿上的位置換算回方向盤座標（_updateHands）。
   * 剛剛 _arm 加的那一支前臂，手肘、手腕也一起移到腿上。
   */
  _restHand(kit, hand, chain, eye, side) {
    hand.updateMatrix();
    hand.matrixAutoUpdate = false;
    // 大腿上、膝蓋後面一點，兩手稍微往內；手背朝上、指節朝前
    const pos = new Vector3(eye[0] + side * 0.15, eye[1] - 0.6, eye[2] - 0.36);
    const quat = new Quaternion().setFromEuler(new Euler(-Math.PI / 2 + 0.25, 0, side < 0 ? Math.PI * 0.55 : Math.PI * 0.45, 'XYZ'));
    const arm = kit.arms[kit.arms.length - 1];
    arm.rest = {
      wrist: new Vector3(eye[0] + side * 0.17, eye[1] - 0.57, eye[2] - 0.27),
      elbow: new Vector3(eye[0] + side * 0.24, eye[1] - 0.5, eye[2] - 0.02),
    };
    kit.hands ??= [];
    kit.hands.push({ mesh: hand, chain, grip: hand.matrix.clone(), rest: new Matrix4().compose(pos, quat, new Vector3(1, 1, 1)) });
  }

  /** [自動駕駛] off：0 握著方向盤～1 放在腿上 */
  _updateHands(kit, off) {
    if (!kit.hands?.length) return;
    if (off <= 0 && !(kit._handsOff > 0)) return; // 一直握著：不用算
    kit._handsOff = off;
    for (const h of kit.hands) {
      if (off <= 0) {
        h.mesh.matrix.copy(h.grip);
        h.mesh.matrixWorldNeedsUpdate = true;
        continue;
      }
      // 方向盤在車身座標的矩陣 M（chain 是 [spin, tilt]，M = tilt × spin）：握著時手在車身座標是 M × grip
      _m.identity();
      for (let i = h.chain.length - 1; i >= 0; i--) _m.multiply(h.chain[i].matrix);
      _m2.multiplyMatrices(_m, h.grip);
      _m2.decompose(_p1, _q1, _s1);
      h.rest.decompose(_p2, _q2, _s2);
      _p1.lerp(_p2, off);
      _q1.slerp(_q2, off);
      _m2.compose(_p1, _q1, _s1);
      h.mesh.matrix.copy(_m.invert()).multiply(_m2);
      h.mesh.matrixWorldNeedsUpdate = true;
    }
  }

  /** 後照鏡鏡面：中間（車內後照鏡）或左右（外後照鏡），顯示對應的那一段畫面 */
  _mirrorPlane(kit, parent, width, height, part, vScale = 1, ellipse = false) {
    const ranges = { center: [2 / 3, 1 / 3], left: [1, 2 / 3], right: [1 / 3, 0] };
    const [u0, u1] = ranges[part];
    const mesh = this._mesh(mirrorGeometry(width, height, u0, u1, vScale, ellipse), this.materials.mirror, parent, { shadows: false });
    kit.mirrors.push(mesh);
    return mesh;
  }

  /** 儀表（錶面＋兩支指針）：center 錶面中心、width/height 大小，朝向駕駛的眼睛 */
  _gauges(kit, gauge, eye) {
    const face = this._mesh(new PlaneGeometry(gauge.width, gauge.height), this.materials.cluster, kit.group, { shadows: false });
    face.position.fromArray(gauge.center);
    faceToward(face, eye);
    const { tach, speed, radius } = this.cluster.layout;
    const scale = gauge.width / 768;
    const needle = (center) => {
      const pivot = new Object3D();
      pivot.position.set((center[0] - 384) * scale, (128 - center[1]) * scale, 0.002);
      const mesh = new Mesh(this._needleGeometry, this.materials.needle);
      mesh.scale.setScalar((radius / 116) * (gauge.width / 0.33));
      pivot.add(mesh);
      const cap = new Mesh(this._capGeometry, this.materials.hubCap);
      cap.position.z = 0.001;
      cap.scale.setScalar(gauge.width / 0.33);
      pivot.add(cap);
      face.add(pivot);
      return pivot;
    };
    kit.needles = { rpm: needle(tach), speed: needle(speed) };
  }

  /** 汽車、小貨車、公車的駕駛艙 */
  _buildCabinKit(car) {
    const cabin = car.model.cabin;
    const spec = car.spec;
    const kind = cabin.kind;
    const bus = kind === 'bus';
    const kit = {
      type: car.type,
      kind,
      group: new Group(),
      wheel: null,
      steerNode: null,
      arms: [],
      mirrors: [],
      needles: null,
      speedoMax: spec.speedoMax ?? 220,
      rearCamera: new Vector3(...cabin.rearCamera),
      hasNav: !bus,
    };
    kit.group.name = `Cockpit_${car.type}`;
    const { interior, eye, dash } = cabin;

    // 1) 車內那一層
    const lining = buildLining(interior, kind);
    this._mesh(lining.builder.build(), this.materials.lining, kit.group);
    const inset = lining.inset;

    // 2) 儀表板、中控台、座椅、遮陽板、後照鏡座……（同一個網格）
    const b = new PartBuilder();
    const wDash = innerHalfWidth(interior, inset, dash.rearZ, dash.top - 0.02) - 0.004;
    const xRight = bus ? dash.right : wDash;
    extrudeX(
      b,
      -wDash,
      xRight,
      [
        [dash.frontZ - 0.04, dash.top - 0.012],
        [dash.rearZ - 0.07, dash.top + 0.012],
        [dash.rearZ - 0.012, dash.top - 0.004],
        [dash.rearZ, dash.top - 0.04],
        [dash.rearZ - 0.03, dash.top - 0.15],
        [dash.rearZ - 0.13, dash.bottom],
        [dash.frontZ - 0.04, dash.bottom - 0.04],
      ],
      [C.dashTop, C.dashTop, C.dash, C.dash, C.dashLow, C.dashLow],
    );
    // 飾條、出風口（儀表板後緣那一面稍微往前斜：高度 y 的地方，面在 faceZ(y)）
    const faceZ = (y) => dash.rearZ - (0.03 * (dash.top - 0.04 - y)) / 0.11;
    b.box(-wDash + 0.04, dash.top - 0.118, faceZ(dash.top - 0.108) - 0.008, xRight - 0.04, dash.top - 0.1, faceZ(dash.top - 0.108) + 0.006, C.strip, ['front']);
    vent(b, -wDash + 0.12, dash.top - 0.065, faceZ(dash.top - 0.065), 0.13, 0.05);
    if (!bus) {
      vent(b, wDash - 0.12, dash.top - 0.065, faceZ(dash.top - 0.065), 0.13, 0.05);
      for (const s of [1, -1]) vent(b, s * 0.07, dash.top - 0.07, faceZ(dash.top - 0.07), 0.08, 0.045);
    }

    // 儀表的燈罩（一般車）或凸起的儀表台（貨車、公車）
    const g = cabin.gauge;
    const gx = g.center[0];
    const half = g.width / 2 + 0.035;
    if (dash.podTop) {
      // 凸起的儀表台：後面那一面在儀表的正前方，上面有一片遮光罩蓋住儀表
      const top = dash.podTop;
      const rear = Math.min(dash.rearZ - 0.01, g.center[2] - 0.05);
      const front = Math.max(dash.frontZ + 0.03, rear - 0.25);
      b.box(gx - half - 0.03, dash.top - 0.05, front, gx + half + 0.03, top, rear, C.pod, ['bottom']);
      b.obox([gx, top + 0.008, rear - 0.02], [half + 0.045, 0, 0], [0, 0.009, 0], [0, 0, 0.1], C.dashTop);
      for (const s of [1, -1]) b.box(gx + s * (half + 0.03) - 0.008, g.center[1] - g.height / 2 - 0.02, rear - 0.01, gx + s * (half + 0.03) + 0.008, top + 0.012, g.center[2] + 0.03, C.dashTop);
    } else {
      b.box(gx - half, dash.top - 0.03, dash.rearZ - 0.17, gx + half, dash.top + 0.105, dash.rearZ - 0.005, C.binnacle, ['bottom']);
      b.obox([gx, dash.top + 0.114, dash.rearZ - 0.055], [half + 0.012, 0, 0], [0, 0.009, 0.003], [0, -0.004, 0.115], C.dashTop);
      // 燈罩兩側、下緣，把錶面圍起來
      for (const s of [1, -1]) b.box(gx + s * half - 0.008, dash.top - 0.03, dash.rearZ - 0.17, gx + s * half + 0.008, dash.top + 0.11, dash.rearZ + 0.05, C.dashTop);
      b.box(gx - half, dash.top - 0.03, dash.rearZ - 0.01, gx + half, dash.top - 0.012, dash.rearZ + 0.05, C.dashTop);
    }
    this._gauges(kit, g, eye);

    // 中控台、排檔桿、座椅
    const floorY = interior.floorY;
    const seatHip = eye[2] + 0.08;
    if (!bus) {
      b.box(-0.115, floorY, dash.rearZ - 0.22, 0.115, dash.top - 0.15, dash.rearZ - 0.02, C.console, ['bottom']);
      const consoleTop = floorY + 0.34;
      b.box(-0.1, floorY, dash.rearZ - 0.05, 0.1, consoleTop, seatHip + 0.3, C.console, ['bottom']);
      b.box(-0.095, consoleTop, seatHip + 0.02, 0.095, consoleTop + 0.03, seatHip + 0.3, C.stitch, ['bottom']);
      const shifter = [0, consoleTop, eye[2] - 0.22];
      b.box(-0.035, consoleTop, shifter[2] - 0.045, 0.035, consoleTop + 0.012, shifter[2] + 0.045, C.bezel);
      b.cylinder([shifter[0], consoleTop + 0.06, shifter[2]], [0, 1, 0.12], 0.011, 0.1, 8, C.chrome);
      const knob = new SphereGeometry(0.03, 12, 9);
      b.addGeometry(knob, _m.makeScale(1, 1.25, 1).setPosition(0, consoleTop + 0.125, shifter[2] + 0.008), C.knob);
      knob.dispose();
      for (const s of [1, -1]) b.cylinder([s * 0.045, consoleTop - 0.01, eye[2] - 0.02], [0, 1, 0], 0.03, 0.022, 12, C.bezel);
      seat(b, eye[0], floorY, seatHip, { headrest: false });
      seat(b, -eye[0], floorY, seatHip);
      if (cabin.rearSeatZ !== null && cabin.rearSeatZ !== undefined) {
        const w = innerHalfWidth(interior, inset, cabin.rearSeatZ, floorY + 0.4) - 0.06;
        seat(b, 0, floorY, cabin.rearSeatZ, { width: w * 2, headrest: false, back: 0.56 });
        const backTop = floorY + 0.95;
        for (const x of [-w * 0.62, 0, w * 0.62]) b.obox([x, backTop, cabin.rearSeatZ + 0.36], [0.12, 0, 0], [0, 0.075, 0.01], [0, -0.01, 0.055], C.seat);
      }
    } else {
      this._busInterior(b, car, cabin, floorY);
    }

    // 遮陽板（貼著車頂內襯）
    const visorZ = cabin.roofFrontZ + 0.16;
    const visorY = headlinerY(interior, inset, visorZ) - 0.012;
    const visorX = bus ? [eye[0]] : [eye[0], -eye[0]];
    for (const x of visorX) b.obox([x, visorY, visorZ], [0.17, 0, 0], [0, 0.009, 0], [0, 0, 0.1], C.visor);

    // 車內後照鏡
    const rvm = cabin.rearViewMirror;
    const toEye = _v.fromArray(eye).sub(_d.fromArray(rvm)).normalize();
    const normal = toEye.clone().add(new Vector3(0, 0, 1)).normalize(); // 鏡面法線＝「往後」和「往眼睛」的中間
    const right = new Vector3().crossVectors(UP, normal).normalize();
    const up = new Vector3().crossVectors(normal, right);
    b.obox(rvm, right.clone().multiplyScalar(0.135).toArray(), up.clone().multiplyScalar(0.038).toArray(), normal.clone().multiplyScalar(0.016).toArray(), C.housing);
    b.beam([rvm[0], headlinerY(interior, inset, rvm[2] - 0.03) + 0.01, rvm[2] - 0.03], [rvm[0], rvm[1] + 0.02, rvm[2] - 0.005], 0.018, 0.018, C.housing);
    const rvmMesh = this._mirrorPlane(kit, kit.group, 0.25, 0.062, 'center');
    rvmMesh.position.fromArray(rvm).addScaledVector(normal, 0.0172);
    rvmMesh.quaternion.setFromRotationMatrix(_m.makeBasis(right, up, normal));

    // 中控螢幕（立在儀表板上方中間，朝向駕駛）
    if (kit.hasNav) {
      // 大車的儀表板很低：螢幕用支架抬高到儀表的高度，才看得到
      const navCenter = [0.02, Math.max(dash.top + 0.065, g.center[1] - 0.02), dash.rearZ - 0.035];
      const nav = this._mesh(new PlaneGeometry(0.23, 0.13), this.materials.nav, kit.group, { shadows: false });
      nav.position.fromArray(navCenter);
      faceToward(nav, eye);
      const n = new Vector3(0, 0, 1).applyQuaternion(nav.quaternion);
      const r = new Vector3(1, 0, 0).applyQuaternion(nav.quaternion);
      const u = new Vector3(0, 1, 0).applyQuaternion(nav.quaternion);
      const back = nav.position.clone().addScaledVector(n, -0.012);
      b.obox(back.toArray(), r.multiplyScalar(0.124).toArray(), u.multiplyScalar(0.072).toArray(), n.multiplyScalar(0.011).toArray(), C.bezel);
      b.box(-0.02 + navCenter[0], dash.top - 0.01, navCenter[2] - 0.05, 0.02 + navCenter[0], navCenter[1] - 0.05, navCenter[2] - 0.01, C.bezel);
    }
    if (spec.taxiSign) {
      // 計程車的計費表（儀表板中間偏右）
      const mx = 0.3;
      b.box(mx - 0.09, dash.top, dash.rearZ - 0.12, mx + 0.09, dash.top + 0.06, dash.rearZ - 0.04, C.meter);
      b.box(mx - 0.07, dash.top + 0.018, dash.rearZ - 0.039, mx + 0.07, dash.top + 0.046, dash.rearZ - 0.036, C.meterRed);
    }
    this._mesh(b.build(), this.materials.cabin, kit.group);

    // 3) 方向盤與雙手
    const st = cabin.steering;
    const wheel = buildSteeringWheel(st.radius);
    const tilt = new Group();
    tilt.position.fromArray(st.center);
    tilt.rotation.x = -st.tilt;
    tilt.updateMatrix();
    kit.group.add(tilt);
    this._mesh(wheel.fixed.build(), this.materials.cabin, tilt);
    const spin = new Group();
    spin.matrixAutoUpdate = true;
    tilt.add(spin);
    this._mesh(wheel.spin.build(), this.materials.cabin, spin);
    kit.wheel = { tilt, spin, turns: bus ? 2.6 : kind === 'truck' ? 2.2 : 1.9 };
    spin.updateMatrix();
    const [leftAngle, rightAngle] = st.hands ?? [Math.PI * 0.93, Math.PI * 0.07];
    for (const [angle, side] of [
      [leftAngle, -1],
      [rightAngle, 1],
    ]) {
      const hand = this._mesh(side < 0 ? this._fists.left : this._fists.right, this.materials.skin, spin);
      const r = st.radius;
      hand.position.set(Math.cos(angle) * r, Math.sin(angle) * r, 0.004);
      hand.rotation.z = angle;
      const wrist = [Math.cos(angle) * (r + 0.012), Math.sin(angle) * r - 0.035, 0.05];
      // 手肘在畫面外（往下看不到的地方），前臂才不會太長
      const elbow = [eye[0] + side * 0.25, eye[1] - 0.47, eye[2] - 0.18];
      this._arm(kit, elbow, wrist, [spin, tilt]);
      this._restHand(kit, hand, [spin, tilt], eye, side); // [自動駕駛] 放開方向盤時手放到腿上
    }

    // 4) 外後照鏡的鏡面
    for (const m of cabin.sideMirrors) {
      const mesh = this._mirrorPlane(kit, kit.group, m.w * 0.92, m.h * 0.88, m.side < 0 ? 'left' : 'right');
      mesh.position.set(m.x, m.y, m.z + 0.002);
    }
    kit.group.updateMatrixWorld(true);
    return kit;
  }

  /** 公車車廂：藍色座椅、黃色扶手柱與吊環橫桿、駕駛座、司機後面的隔板、收費機 */
  _busInterior(b, car, cabin, floorY) {
    const { eye } = cabin;
    const zF = car.model.frontZ;
    const zR = car.model.rearZ;
    seat(b, eye[0], floorY + 0.38, eye[2] + 0.08, { headrest: true });
    b.box(eye[0] - 0.3, floorY, eye[2] - 0.35, eye[0] + 0.3, floorY + 0.38, eye[2] + 0.45, C.console, ['bottom']);
    b.box(eye[0] - 0.55, floorY, eye[2] + 0.5, eye[0] + 0.28, floorY + 1.25, eye[2] + 0.53, C.partition);
    b.box(0.3, floorY, zF + 1.25, 0.48, floorY + 0.85, zF + 1.45, C.fare);
    b.box(0.31, floorY + 0.85, zF + 1.26, 0.47, floorY + 0.95, zF + 1.44, C.bezel);
    const doorRanges = [
      [zF + 0.15, zF + 1.27],
      [-0.15, 1.2],
    ];
    const nearDoor = (z, side) => side > 0 && doorRanges.some(([a, c]) => z > a - 0.3 && z < c + 0.3);
    for (let z = zF + 2.3; z < zR - 0.8; z += 0.82) {
      for (const side of [1, -1]) {
        if (nearDoor(z, side)) continue;
        const x = side * 0.83;
        b.obox([x, floorY + 0.45, z], [0.42, 0, 0], [0, 0.04, 0], [0, 0, 0.21], C.busSeat);
        b.obox([x, floorY + 0.74, z + 0.21], [0.42, 0, 0], [0, 0.28, 0.04], [0, -0.006, 0.04], C.busSeat);
        b.box(x - 0.4, floorY, z - 0.02, x - 0.37, floorY + 0.44, z + 0.02, C.busFrame);
        b.box(x + 0.37, floorY, z - 0.02, x + 0.4, floorY + 0.44, z + 0.02, C.busFrame);
      }
    }
    // 扶手柱、頭頂的橫桿
    const ceiling = 2.9;
    for (let z = zF + 1.6; z < zR - 0.6; z += 1.64) {
      for (const side of [1, -1]) b.cylinder([side * 0.42, (floorY + ceiling) / 2, z], [0, 1, 0], 0.018, ceiling - floorY, 8, C.pole, false);
    }
    for (const side of [1, -1]) b.cylinder([side * 0.5, 2.25, (zF + 1.4 + zR - 0.6) / 2], [0, 0, 1], 0.016, zR - zF - 2, 8, C.pole);
  }

  /**
   * 玩家的 V12 超跑：車內（儀表板、座椅、方向盤、數位儀表、中控螢幕）都在車子自己的模型裡，從車外也看得到；
   * 這裡只加駕駛座視角才需要的東西：握著方向盤的雙手與前臂，以及三面映出後方畫面的鏡面。
   */
  _buildSvjKit(car) {
    const svjMaterials = car.custom?.materials; // 手和袖子用超跑自己的材質（有車內補光）
    const cabin = car.model.cabin;
    const kit = {
      type: car.type,
      kind: 'svj',
      group: new Group(),
      wheel: null,
      steerNode: null,
      arms: [],
      mirrors: [],
      needles: null,
      speedoMax: car.spec.speedoMax ?? 360,
      rearCamera: new Vector3(...cabin.rearCamera),
      hasNav: false,
    };
    kit.group.name = 'Cockpit_svj';
    const { eye } = cabin;
    // 雙手：方向盤本身在車子的模型裡，這裡用同一個中心、傾角和轉法，手就會一直握在方向盤上
    const st = cabin.steering;
    const tilt = new Group();
    tilt.position.fromArray(st.center);
    tilt.rotation.x = -st.tilt;
    tilt.updateMatrix();
    kit.group.add(tilt);
    const spin = new Group();
    tilt.add(spin);
    spin.updateMatrix();
    kit.wheel = { tilt, spin, turns: st.turns };
    const [leftAngle, rightAngle] = st.hands;
    for (const [angle, side] of [
      [leftAngle, -1],
      [rightAngle, 1],
    ]) {
      const hand = this._mesh(side < 0 ? this._fists.left : this._fists.right, svjMaterials?.skin ?? this.materials.skin, spin);
      const r = st.radius;
      hand.position.set(Math.cos(angle) * r, Math.sin(angle) * r, 0.004);
      hand.rotation.z = angle;
      const wrist = [Math.cos(angle) * (r + 0.012), Math.sin(angle) * r - 0.035, 0.05];
      const elbow = [eye[0] + side * 0.24, eye[1] - 0.45, eye[2] - 0.16];
      this._arm(kit, elbow, wrist, [spin, tilt], svjMaterials?.sleeve ?? this.materials.sleeve);
      this._restHand(kit, hand, [spin, tilt], eye, side); // [自動駕駛] 放開方向盤時手放到腿上
    }
    // 車內後照鏡（鏡面貼在車子模型的鏡子上，稍微往外一點）
    const n = new Vector3(...cabin.rearViewNormal);
    const right = new Vector3().crossVectors(UP, n).normalize();
    const up = new Vector3().crossVectors(n, right);
    const [w, h] = cabin.rearViewSize;
    const rvm = this._mirrorPlane(kit, kit.group, w * 0.96, h * 0.9, 'center', 0.45);
    rvm.position.fromArray(cabin.rearViewMirror).addScaledVector(n, 0.0175);
    rvm.quaternion.setFromRotationMatrix(_m.makeBasis(right, up, n));
    // 左右後照鏡：橢圓形的鏡面，跟著鏡座往內轉一點
    for (const m of cabin.sideMirrors) {
      const mesh = this._mirrorPlane(kit, kit.group, m.w, m.h, m.side < 0 ? 'left' : 'right', 0.6, m.shape === 'ellipse');
      mesh.rotation.y = m.yaw;
      mesh.position.set(m.x + Math.sin(m.yaw) * 0.0015, m.y, m.z + Math.cos(m.yaw) * 0.0015);
    }
    kit.group.updateMatrixWorld(true);
    return kit;
  }

  /** 機車：龍頭上的液晶儀表、握著把手的雙手、兩支後照鏡 */
  _buildScooterKit(car) {
    const cabin = car.model.cabin;
    const kit = {
      type: car.type,
      kind: 'scooter',
      group: new Group(),
      wheel: null,
      steerNode: new Object3D(),
      arms: [],
      mirrors: [],
      needles: null,
      speedoMax: car.spec.speedoMax ?? 120,
      rearCamera: new Vector3(...cabin.rearCamera),
      hasNav: false,
    };
    kit.group.name = 'Cockpit_scooter';
    const node = kit.steerNode;
    node.matrixAutoUpdate = false;
    kit.group.add(node);
    // 液晶儀表：貼在龍頭的儀表座上，朝上方偏後
    const sp = cabin.speedo;
    const lcd = this._mesh(new PlaneGeometry(0.15, 0.09), this.materials.lcd, node, { shadows: false });
    lcd.rotation.x = -0.98;
    lcd.position.set(sp.center[0], sp.center[1] + 0.006, sp.center[2] + 0.004);
    // 握著把手的雙手、前臂
    for (const grip of cabin.grips) {
      const side = Math.sign(grip[0]);
      // 握著把手：拳頭的長邊沿著把手（左右方向），手背朝上
      const hand = this._mesh(side < 0 ? this._fists.left : this._fists.right, this.materials.skinOpen, node);
      hand.position.set(grip[0] - side * 0.01, grip[1] + 0.004, grip[2]);
      hand.rotation.set(0.35, 0, Math.PI / 2, 'YXZ'); // 兩隻手的手背都朝上（左右手的形狀已經各自對好拇指）
      const wrist = [grip[0] - side * 0.02, grip[1] + 0.02, grip[2] + 0.05];
      const elbow = [side * 0.27, 1.2, -0.12];
      this._arm(kit, elbow, wrist, [node], this.materials.sleeveOpen);
    }
    for (const m of cabin.sideMirrors) {
      const mesh = this._mirrorPlane(kit, node, m.w * 0.94, m.h * 0.88, m.side < 0 ? 'left' : 'right');
      mesh.position.set(m.x, m.y, m.z + 0.002);
    }
    kit.group.updateMatrixWorld(true);
    return kit;
  }
}

/** 車頭朝向 → 方位（yaw 0 是北，往左轉 yaw 變大） */
function headingName(yaw) {
  const names = ['北', '西北', '西', '西南', '南', '東南', '東', '東北'];
  const k = Math.round((((yaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 4)) % 8;
  return names[k];
}
