import { CanvasTexture, SRGBColorSpace } from 'three';
import { drawEmblem } from './materials.js';
import { touchHint } from '../../ui/touchHint.js'; // [手機觸控] 手機上顯示「點「發動」」

/**
 * 數位儀表（駕駛正前方）與中控螢幕（中控台）：用 2D canvas 畫，再當成貼圖貼在 3D 平面上。
 *
 * 狀態 power：
 *   'off'   沒電（下車後）：全黑
 *   'on'    上電：先播開機動畫（標誌 → 刻度淡入 → 指針掃到底再回來 → 警示燈自我檢查），然後即時顯示
 * 引擎熄火（上電但沒發動）時：轉速 0、檔位 N，中間顯示「按 I 發動」。
 *
 * 畫面全部是原創設計（標誌是原創的盾形，不是任何真實廠牌）。
 */

const FONT = '"Bahnschrift", "Segoe UI", "Microsoft JhengHei", sans-serif';
const CJK = '"Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';

export const MODE_STYLE = {
  strada: { label: 'STRADA', zh: '街道', color: '#8fe3a8', dim: 'rgba(143,227,168,0.22)', glow: 'rgba(143,227,168,0.7)' },
  sport: { label: 'SPORT', zh: '運動', color: '#ffb547', dim: 'rgba(255,181,71,0.22)', glow: 'rgba(255,181,71,0.7)' },
  corsa: { label: 'CORSA', zh: '賽道', color: '#ff5468', dim: 'rgba(255,84,104,0.22)', glow: 'rgba(255,84,104,0.7)' },
};

const CW = 1024;
const CH = 380;
const SW = 640;
const SH = 346;
const TACH = { cx: 512, cy: 206, r: 158, max: 9000, red: 8500, a0: Math.PI * 0.75, a1: Math.PI * 2.25 };
const rpmAngle = (rpm) => TACH.a0 + (TACH.a1 - TACH.a0) * Math.min(1, Math.max(0, rpm / TACH.max));
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const ease = (x) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};

function makeCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function makeTexture(canvas) {
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** 六角形路徑（中心、外接圓半徑） */
function hexPath(ctx, x, y, r, rot = 0) {
  ctx.beginPath();
  for (let k = 0; k < 6; k++) {
    const a = rot + (k / 6) * Math.PI * 2;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (k === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

/** 細長的橫條量表（水溫、油溫、油量） */
function bar(ctx, x, y, w, value, color, warn = false) {
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(x, y, w, 8);
  ctx.fillStyle = warn ? '#ff4b4b' : color;
  ctx.fillRect(x, y, w * clamp01(value), 8);
  for (let k = 1; k < 8; k++) {
    ctx.fillStyle = '#05060a';
    ctx.fillRect(x + (w * k) / 8 - 1, y, 2, 8);
  }
}

export class SvjDisplays {
  constructor() {
    this.clusterCanvas = makeCanvas(CW, CH);
    this.screenCanvas = makeCanvas(SW, SH);
    this.cluster = this.clusterCanvas.getContext('2d');
    this.screen = this.screenCanvas.getContext('2d');
    this.clusterTexture = makeTexture(this.clusterCanvas);
    this.screenTexture = makeTexture(this.screenCanvas);
    this._static = new Map();
    this._trail = [];
    this._peak = 0;
    this.blank();
  }

  /** 沒電：兩個螢幕都全黑（只在狀態改變時畫一次） */
  blank() {
    for (const [ctx, w, h] of [[this.cluster, CW, CH], [this.screen, SW, SH]]) {
      ctx.fillStyle = '#020203';
      ctx.fillRect(0, 0, w, h);
    }
    this.clusterTexture.needsUpdate = true;
    this.screenTexture.needsUpdate = true;
    this._trail.length = 0;
  }

  // ---------------------------------------------------------------------------
  // 儀表

  /** 不會變的部分（背景、轉速刻度、標籤）：每種駕駛模式各畫一次存起來 */
  _staticLayer(modeId) {
    let canvas = this._static.get(modeId);
    if (canvas) return canvas;
    const style = MODE_STYLE[modeId] ?? MODE_STYLE.strada;
    canvas = makeCanvas(CW, CH);
    const ctx = canvas.getContext('2d');
    const bg = ctx.createRadialGradient(CW / 2, CH * 0.55, 40, CW / 2, CH * 0.55, CW * 0.6);
    bg.addColorStop(0, '#11141a');
    bg.addColorStop(1, '#030405');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, CW, CH);
    // 淡淡的六角形紋路
    ctx.strokeStyle = 'rgba(255,255,255,0.035)';
    ctx.lineWidth = 1;
    for (let row = 0; row < 12; row++) {
      for (let col = 0; col < 34; col++) {
        hexPath(ctx, col * 33 + (row % 2) * 16.5, row * 29 + 8, 17, Math.PI / 6);
        ctx.stroke();
      }
    }
    // 左右面板的斜邊
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 2;
    for (const s of [1, -1]) {
      ctx.beginPath();
      ctx.moveTo(CW / 2 + s * 330, 40);
      ctx.lineTo(CW / 2 + s * 300, CH - 30);
      ctx.stroke();
    }
    // 轉速表：外圈、刻度、數字、紅區
    const { cx, cy, r } = TACH;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 22;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 14, TACH.a0, TACH.a1);
    ctx.stroke();
    ctx.strokeStyle = '#c4161f';
    ctx.lineWidth = 22;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 14, rpmAngle(TACH.red), TACH.a1);
    ctx.stroke();
    for (let v = 0; v <= TACH.max; v += 250) {
      const a = rpmAngle(v);
      const major = v % 1000 === 0;
      const r0 = r - (major ? 16 : 7);
      ctx.strokeStyle = v >= TACH.red ? '#ff5050' : major ? '#e9edf2' : 'rgba(233,237,242,0.55)';
      ctx.lineWidth = major ? 4 : 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * (r + 2), cy + Math.sin(a) * (r + 2));
      ctx.stroke();
      if (major) {
        ctx.fillStyle = v >= TACH.red ? '#ff5050' : '#e9edf2';
        ctx.font = `600 30px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(v / 1000), cx + Math.cos(a) * (r - 38), cy + Math.sin(a) * (r - 38));
      }
    }
    ctx.fillStyle = 'rgba(233,237,242,0.55)';
    ctx.font = `500 16px ${FONT}`;
    ctx.fillText('×1000 r/min', cx, cy + r * 0.78);
    // 面板標籤
    ctx.textAlign = 'left';
    ctx.font = `500 17px ${CJK}`;
    ctx.fillStyle = 'rgba(233,237,242,0.62)';
    ctx.fillText('水溫', 60, 150);
    ctx.fillText('油溫', 60, 210);
    ctx.textAlign = 'right';
    ctx.fillText('油量', CW - 60, 150);
    ctx.fillText('里程', CW - 60, 232);
    ctx.fillText('單程', CW - 60, 268);
    // 模式色的細線
    ctx.strokeStyle = style.dim;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 60, TACH.a0 + 0.2, TACH.a1 - 0.2);
    ctx.stroke();
    this._static.set(modeId, canvas);
    return canvas;
  }

  /**
   * 畫儀表。s：{ boot（上電後幾秒）, rpm, gear, kmh, mode, manual, shiftLight, coolant, oil, fuel,
   *   odometer, trip, clock, temperature, running, cranking, left, right, low, high, tc, launch, brake }
   */
  drawCluster(s) {
    const ctx = this.cluster;
    const style = MODE_STYLE[s.mode] ?? MODE_STYLE.strada;
    const boot = s.boot;
    ctx.textBaseline = 'middle';
    // 1) 開機：原創標誌淡入、淡出
    if (boot < 0.6) {
      ctx.fillStyle = '#010102';
      ctx.fillRect(0, 0, CW, CH);
      const a = ease(boot / 0.28) * (1 - ease((boot - 0.42) / 0.18));
      ctx.globalAlpha = a;
      drawEmblem(ctx, CW / 2, CH / 2 - 18, 200, { glow: true });
      ctx.font = `600 30px ${FONT}`;
      ctx.fillStyle = '#d8b25a';
      ctx.textAlign = 'center';
      ctx.fillText('V 1 2', CW / 2, CH / 2 + 118);
      ctx.globalAlpha = 1;
      this.clusterTexture.needsUpdate = true;
      return;
    }
    ctx.drawImage(this._staticLayer(s.mode), 0, 0);

    // 2) 指針自我檢查：掃到底再回來；警示燈全亮
    let rpm = s.rpm;
    if (boot < 1.75) rpm = Math.max(rpm, TACH.max * Math.sin(Math.PI * clamp01((boot - 0.75) / 0.95)));
    const check = boot < 1.45;
    const { cx, cy, r } = TACH;
    const a = rpmAngle(rpm);

    // 轉速光帶
    ctx.lineCap = 'butt';
    ctx.shadowColor = style.glow;
    ctx.shadowBlur = 14;
    ctx.strokeStyle = rpm >= TACH.red ? '#ff4040' : style.color;
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 14, TACH.a0, Math.max(TACH.a0 + 0.001, a));
    ctx.stroke();
    ctx.shadowBlur = 0;
    // 指針
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(a);
    ctx.shadowColor = style.glow;
    ctx.shadowBlur = 10;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(r * 0.52, -4);
    ctx.lineTo(r + 20, -1.5);
    ctx.lineTo(r + 20, 1.5);
    ctx.lineTo(r * 0.52, 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.shadowBlur = 0;

    // 換檔燈：轉速表上方一排六角形，從兩邊往中間亮
    const shift = check ? 1 : s.shiftLight;
    const flash = shift >= 0.98 && Math.floor(performance.now() / 70) % 2 === 0;
    for (let k = 0; k < 10; k++) {
      const x = cx - 135 + k * 30;
      const order = Math.min(k, 9 - k) / 4.5; // 0 外側 → 1 中間
      const lit = shift > 0 && shift >= order * 0.9 && !flash;
      hexPath(ctx, x, 22, 10, Math.PI / 6);
      ctx.fillStyle = lit ? (order < 0.35 ? '#46e070' : order < 0.75 ? '#ffd23a' : '#ff3b3b') : 'rgba(255,255,255,0.07)';
      ctx.fill();
    }

    // 中間：檔位、時速、模式
    ctx.textAlign = 'center';
    if (s.running || check) {
      ctx.fillStyle = style.color;
      ctx.font = `600 22px ${FONT}`;
      ctx.fillText(`${style.label}  ${s.manual ? 'M' : 'A'}`, cx, cy - 92);
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 132px ${FONT}`;
      ctx.fillText(s.gear, cx, cy - 12);
      ctx.font = `600 52px ${FONT}`;
      ctx.fillText(String(Math.round(s.kmh)), cx, cy + 82);
      ctx.fillStyle = 'rgba(233,237,242,0.6)';
      ctx.font = `500 16px ${FONT}`;
      ctx.fillText('km/h', cx, cy + 116);
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.font = `600 34px ${CJK}`;
      ctx.fillText(s.cranking ? '發動中…' : '引擎熄火', cx, cy - 18);
      ctx.fillStyle = 'rgba(233,237,242,0.7)';
      ctx.font = `500 20px ${CJK}`;
      if (!s.cranking) ctx.fillText(touchHint('按 I 發動'), cx, cy + 24);
      ctx.font = `600 46px ${FONT}`;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(Math.round(s.kmh)), cx, cy + 82);
    }

    // 左邊：水溫、油溫、時鐘、外面溫度
    const coldWarn = s.coolant < 60;
    bar(ctx, 60, 168, 220, (s.coolant - 40) / 90, coldWarn ? '#5ab0ff' : style.color, s.coolant > 118);
    bar(ctx, 60, 228, 220, (s.oil - 40) / 100, style.color, s.oil > 135);
    ctx.textAlign = 'right';
    ctx.font = `600 20px ${FONT}`;
    ctx.fillStyle = '#e9edf2';
    ctx.fillText(`${Math.round(s.coolant)}°C`, 280, 150);
    ctx.fillText(`${Math.round(s.oil)}°C`, 280, 210);
    ctx.textAlign = 'left';
    ctx.font = `600 34px ${FONT}`;
    ctx.fillText(s.clock, 60, 300);
    ctx.font = `500 20px ${FONT}`;
    ctx.fillStyle = 'rgba(233,237,242,0.7)';
    ctx.fillText(`${Math.round(s.temperature)}°C`, 60, 336);

    // 右邊：油量、里程
    bar(ctx, CW - 280, 168, 220, s.fuel, style.color, s.fuel < 0.12);
    ctx.textAlign = 'right';
    ctx.font = `600 20px ${FONT}`;
    ctx.fillStyle = '#e9edf2';
    ctx.fillText(`${Math.round(s.fuel * 100)}%  ·  ${Math.round(s.fuel * 85 * 4.2)} km`, CW - 60, 196);
    ctx.font = `600 24px ${FONT}`;
    ctx.fillText(`${Math.floor(s.odometer).toLocaleString('en-US')} km`, CW - 120, 232);
    ctx.fillText(`${s.trip.toFixed(1)} km`, CW - 120, 268);

    // 警示燈：方向燈、頭燈、遠光、循跡控制、彈射起步、手煞車、引擎檢查
    const lamp = (x, y, on, color, draw) => {
      ctx.globalAlpha = on ? 1 : 0.13;
      ctx.fillStyle = on ? color : '#9aa3ad';
      ctx.strokeStyle = ctx.fillStyle;
      if (on) {
        ctx.shadowColor = color;
        ctx.shadowBlur = 10;
      }
      draw(x, y);
      ctx.shadowBlur = 0;
      ctx.globalAlpha = 1;
    };
    const arrow = (dir) => (x, y) => {
      ctx.beginPath();
      ctx.moveTo(x + dir * 22, y);
      ctx.lineTo(x, y - 16);
      ctx.lineTo(x, y - 7);
      ctx.lineTo(x - dir * 18, y - 7);
      ctx.lineTo(x - dir * 18, y + 7);
      ctx.lineTo(x, y + 7);
      ctx.lineTo(x, y + 16);
      ctx.closePath();
      ctx.fill();
    };
    lamp(92, 56, check || s.left, '#46e070', arrow(-1));
    lamp(CW - 92, 56, check || s.right, '#46e070', arrow(1));
    const beam = (lines) => (x, y) => {
      ctx.beginPath();
      ctx.ellipse(x - 6, y, 9, 12, 0, Math.PI * 0.5, Math.PI * 1.5);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 3;
      for (let k = -1; k <= 1; k++) {
        ctx.beginPath();
        ctx.moveTo(x + 6, y + k * 7);
        ctx.lineTo(x + 22, y + k * 7 + lines);
        ctx.stroke();
      }
    };
    lamp(170, 56, check || s.low, '#46e070', beam(4));
    lamp(230, 56, check || s.high, '#3c8bff', beam(0));
    const tc = (x, y) => {
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(x - 14, y - 14, 28, 20, 5);
      ctx.stroke();
      for (const s2 of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(x + s2 * 10, y + 10);
        ctx.quadraticCurveTo(x + s2 * 14, y + 14, x + s2 * 8, y + 18);
        ctx.stroke();
      }
    };
    lamp(CW - 170, 56, check || s.tc, '#ffb02e', tc);
    const launch = (x, y) => {
      ctx.font = `700 18px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText('LC', x, y);
    };
    lamp(CW - 230, 56, check || s.launch, '#ffb02e', launch);
    const park = (x, y) => {
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(x, y, 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = `700 16px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText('P', x, y + 1);
    };
    lamp(CW - 290, 56, check || s.brake, '#ff4040', park);
    const engine = (x, y) => {
      ctx.fillRect(x - 14, y - 8, 24, 16);
      ctx.fillRect(x - 18, y - 4, 4, 8);
      ctx.fillRect(x + 10, y - 2, 8, 4);
      ctx.fillRect(x - 8, y - 13, 10, 5);
    };
    lamp(290, 56, check || s.cranking, '#ffb02e', engine);

    // 開機時刻度慢慢亮起
    if (boot < 0.9) {
      ctx.fillStyle = `rgba(1,1,2,${1 - ease((boot - 0.6) / 0.3)})`;
      ctx.fillRect(0, 0, CW, CH);
    }
    this.clusterTexture.needsUpdate = true;
  }

  // ---------------------------------------------------------------------------
  // 中控螢幕

  /**
   * s：{ boot, mode, clock, temperature, weather, heading, gLat, gLong, power（kW）, torque（Nm）,
   *   coolant, oil, fuel, running, kmh, rpm, gear }
   */
  drawScreen(s) {
    const ctx = this.screen;
    const style = MODE_STYLE[s.mode] ?? MODE_STYLE.strada;
    ctx.textBaseline = 'middle';
    const bg = ctx.createLinearGradient(0, 0, 0, SH);
    bg.addColorStop(0, '#0c0f14');
    bg.addColorStop(1, '#040507');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, SW, SH);
    if (s.boot < 1.1) {
      const a = ease(s.boot / 0.4) * (1 - ease((s.boot - 0.8) / 0.3));
      ctx.globalAlpha = a;
      drawEmblem(ctx, SW / 2, SH / 2 - 16, 130, { glow: true });
      ctx.fillStyle = '#d8b25a';
      ctx.font = `600 20px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.fillText('V 1 2', SW / 2, SH / 2 + 74);
      ctx.globalAlpha = 1;
      this.screenTexture.needsUpdate = true;
      return;
    }
    // 上方狀態列
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fillRect(0, 0, SW, 40);
    ctx.fillStyle = style.color;
    ctx.fillRect(0, 38, SW, 2);
    ctx.textAlign = 'left';
    ctx.font = `600 19px ${FONT}`;
    ctx.fillText(`${style.label} · ${style.zh}`, 16, 20);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f2f5f8';
    ctx.font = `600 22px ${FONT}`;
    ctx.fillText(s.clock, SW / 2, 20);
    ctx.textAlign = 'right';
    ctx.font = `500 17px ${CJK}`;
    ctx.fillText(`${s.weather}  ${Math.round(s.temperature)}°C`, SW - 16, 20);

    // 左：G 值圓盤（側向、前後加速度）
    const gx = 150;
    const gy = 196;
    const gr = 112;
    ctx.strokeStyle = 'rgba(255,255,255,0.14)';
    ctx.lineWidth = 2;
    for (const k of [1 / 3, 2 / 3, 1]) {
      ctx.beginPath();
      ctx.arc(gx, gy, gr * k, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(gx - gr, gy);
    ctx.lineTo(gx + gr, gy);
    ctx.moveTo(gx, gy - gr);
    ctx.lineTo(gx, gy + gr);
    ctx.stroke();
    ctx.fillStyle = 'rgba(233,237,242,0.5)';
    ctx.font = `500 13px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText('0.5', gx + 4, gy - gr / 3 - 7);
    ctx.fillText('1.0', gx + 4, gy - (gr * 2) / 3 - 7);
    ctx.fillText('1.5 G', gx + 4, gy - gr - 7);
    const px = gx + Math.max(-1.5, Math.min(1.5, s.gLat)) * (gr / 1.5);
    const py = gy - Math.max(-1.5, Math.min(1.5, s.gLong)) * (gr / 1.5);
    this._trail.push([px, py]);
    if (this._trail.length > 24) this._trail.shift();
    for (let k = 0; k < this._trail.length; k++) {
      const [tx, ty] = this._trail[k];
      ctx.globalAlpha = (k / this._trail.length) * 0.5;
      ctx.fillStyle = style.color;
      ctx.beginPath();
      ctx.arc(tx, ty, 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.shadowColor = style.glow;
    ctx.shadowBlur = 12;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(px, py, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    const g = Math.hypot(s.gLat, s.gLong);
    this._peak = Math.max(this._peak * 0.995, g);
    ctx.fillStyle = '#f2f5f8';
    ctx.font = `600 18px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText(`${g.toFixed(2)} G`, gx, gy + gr + 16);

    // 右：出力、扭力、溫度、羅盤
    const x0 = 300;
    const row = (y, label, value, unit, frac, color = style.color) => {
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(233,237,242,0.65)';
      ctx.font = `500 16px ${CJK}`;
      ctx.fillText(label, x0, y);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#f2f5f8';
      ctx.font = `600 22px ${FONT}`;
      ctx.fillText(`${value}`, SW - 64, y);
      ctx.fillStyle = 'rgba(233,237,242,0.6)';
      ctx.font = `500 14px ${FONT}`;
      ctx.textAlign = 'left';
      ctx.fillText(unit, SW - 58, y + 2);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(x0, y + 15, SW - 16 - x0, 6);
      ctx.fillStyle = color;
      ctx.fillRect(x0, y + 15, (SW - 16 - x0) * clamp01(frac), 6);
    };
    row(68, '出力', Math.max(0, Math.round(s.power)), 'kW', s.power / 566);
    row(118, '扭力', Math.max(0, Math.round(s.torque)), 'Nm', s.torque / 720);
    row(168, '引擎轉速', Math.round(s.rpm), 'rpm', s.rpm / 8700, s.rpm > 8500 ? '#ff4040' : style.color);
    row(218, '水溫／油溫', `${Math.round(s.coolant)}／${Math.round(s.oil)}`, '°C', (s.oil - 40) / 100);
    // 羅盤
    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(233,237,242,0.65)';
    ctx.font = `500 16px ${CJK}`;
    ctx.fillText('方位', x0, 276);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0 + 50, 258, SW - 16 - x0 - 50, 40);
    ctx.clip();
    const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const center = x0 + 50 + (SW - 16 - x0 - 50) / 2;
    for (let k = -12; k <= 12; k++) {
      const deg = Math.round(s.heading / 15) * 15 + k * 15;
      const x = center + (deg - s.heading) * 3.2;
      const norm = ((deg % 360) + 360) % 360;
      ctx.fillStyle = 'rgba(233,237,242,0.55)';
      if (norm % 45 === 0) {
        ctx.fillStyle = norm === 0 ? style.color : '#f2f5f8';
        ctx.font = `600 17px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.fillText(names[norm / 45], x, 284);
      } else {
        ctx.fillRect(x - 1, 278, 2, 10);
      }
    }
    ctx.restore();
    ctx.fillStyle = style.color;
    ctx.beginPath();
    ctx.moveTo(center - 7, 258);
    ctx.lineTo(center + 7, 258);
    ctx.lineTo(center, 268);
    ctx.closePath();
    ctx.fill();
    // 下方：引擎狀態
    ctx.textAlign = 'center';
    ctx.font = `500 15px ${CJK}`;
    ctx.fillStyle = s.running ? 'rgba(233,237,242,0.55)' : '#ffb02e';
    ctx.fillText(s.running ? 'V12 6.5 L 自然進氣 · 566 kW · 720 Nm' : touchHint('引擎熄火 · 按 I 發動'), SW / 2 + 140, SH - 18);
    if (s.boot < 1.4) {
      ctx.fillStyle = `rgba(4,5,7,${1 - ease((s.boot - 1.1) / 0.3)})`;
      ctx.fillRect(0, 0, SW, SH);
    }
    this.screenTexture.needsUpdate = true;
  }

  dispose() {
    this.clusterTexture.dispose();
    this.screenTexture.dispose();
    this._static.clear();
  }
}

export const CLUSTER_ASPECT = CW / CH;
export const SCREEN_ASPECT = SW / SH;
