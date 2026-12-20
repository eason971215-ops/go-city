import { CanvasTexture, SRGBColorSpace } from 'three';
import { drawP1Emblem } from './materials.js';
import { touchHint } from '../../ui/touchHint.js'; // [手機觸控] 手機上顯示「點「發動」」

/**
 * V8 油電超跑的數位儀表（方向盤上方）與直立的中控螢幕：用 2D canvas 畫，再當成貼圖貼在 3D 平面上。
 *   儀表：上方一整排轉速燈條（紅區、換檔燈）、中間大大的車速、檔位、左邊電池電量與電動馬達出力（＋輔助／－回充）、
 *         IPAS、EV、READY 指示，右邊駕駛模式、主動空力狀態、油量、水溫，下方里程、時間、氣溫與警示燈。
 *   中控螢幕（直的）：時間氣溫、駕駛模式、油電能量流向圖（引擎／馬達／電池／後輪，箭頭會流動）、
 *         引擎與馬達功率、電池電量、尾翼的高度與角度、方位與 G 值。
 * 畫面全部是原創設計（標誌是原創的，不是任何真實廠牌）。
 */

const FONT = '"Bahnschrift", "Segoe UI", "Microsoft JhengHei", sans-serif';
const CJK = '"Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';

export const P1_MODE_STYLE = {
  e: { label: 'E-MODE', zh: '純電', color: '#3fe0b0' },
  normal: { label: 'NORMAL', zh: '一般', color: '#cfe3ff' },
  sport: { label: 'SPORT', zh: '運動', color: '#ffb547' },
  track: { label: 'TRACK', zh: '賽道', color: '#ff7a2a' },
  race: { label: 'RACE', zh: '競賽', color: '#ff3b4e' },
};
const ELECTRIC = '#38c8ff';
const REGEN = '#5ee07a';
const FUEL = '#ff9a3c';

const CW = 768;
const CH = 288;
const SW = 300;
const SH = 488;
const RPM_MAX = 9000;
const RPM_RED = 8250;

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

const ease = (t) => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function arrow(ctx, x, y, dir, size, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x + dir * size, y);
  ctx.lineTo(x, y - size * 0.7);
  ctx.lineTo(x, y - size * 0.28);
  ctx.lineTo(x - dir * size * 0.8, y - size * 0.28);
  ctx.lineTo(x - dir * size * 0.8, y + size * 0.28);
  ctx.lineTo(x, y + size * 0.28);
  ctx.lineTo(x, y + size * 0.7);
  ctx.closePath();
  ctx.fill();
}

export class P1Displays {
  constructor() {
    this.clusterCanvas = makeCanvas(CW, CH);
    this.screenCanvas = makeCanvas(SW, SH);
    this.cluster = this.clusterCanvas.getContext('2d');
    this.screen = this.screenCanvas.getContext('2d');
    this.clusterTexture = makeTexture(this.clusterCanvas);
    this.screenTexture = makeTexture(this.screenCanvas);
    this._background = new Map();
    this._flow = 0;
    this.blank();
  }

  /** 沒電：兩個螢幕都全黑 */
  blank() {
    for (const [ctx, w, h] of [[this.cluster, CW, CH], [this.screen, SW, SH]]) {
      ctx.fillStyle = '#020203';
      ctx.fillRect(0, 0, w, h);
    }
    this.clusterTexture.needsUpdate = true;
    this.screenTexture.needsUpdate = true;
  }

  /** 儀表的背景（每種駕駛模式各畫一次存起來） */
  _clusterBackground(modeId) {
    let canvas = this._background.get(modeId);
    if (canvas) return canvas;
    const style = P1_MODE_STYLE[modeId] ?? P1_MODE_STYLE.normal;
    canvas = makeCanvas(CW, CH);
    const ctx = canvas.getContext('2d');
    const bg = ctx.createLinearGradient(0, 0, 0, CH);
    bg.addColorStop(0, '#0b0d11');
    bg.addColorStop(1, '#030405');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, CW, CH);
    // 細的斜線紋路
    ctx.strokeStyle = 'rgba(255,255,255,0.03)';
    ctx.lineWidth = 1;
    for (let x = -CH; x < CW; x += 14) {
      ctx.beginPath();
      ctx.moveTo(x, CH);
      ctx.lineTo(x + CH, 0);
      ctx.stroke();
    }
    // 轉速燈條的底（暗的格子）與刻度數字
    ctx.font = `600 13px ${FONT}`;
    ctx.textAlign = 'center';
    for (let k = 0; k < SEGMENTS; k++) {
      const { x, y, w, h } = segment(k);
      const rpm = ((k + 1) / SEGMENTS) * RPM_MAX;
      ctx.fillStyle = rpm > RPM_RED ? 'rgba(255,59,78,0.16)' : 'rgba(255,255,255,0.07)';
      ctx.fillRect(x, y, w, h);
    }
    for (let k = 0; k <= 9; k++) {
      const { x, y } = segment(Math.min(SEGMENTS - 1, Math.round((k * 1000 * SEGMENTS) / RPM_MAX) - (k > 0 ? 1 : 0)));
      ctx.fillStyle = k * 1000 >= RPM_RED ? '#ff5a68' : 'rgba(230,236,244,0.55)';
      ctx.fillText(String(k), k === 0 ? x + 4 : x + 6, y + 36);
    }
    // 左右面板的分隔線（模式顏色）
    ctx.strokeStyle = style.color;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 2;
    for (const x of [236, CW - 236]) {
      ctx.beginPath();
      ctx.moveTo(x, 92);
      ctx.lineTo(x, CH - 52);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(0, CH - 40, CW, 1);
    // 標籤
    ctx.font = `600 13px ${FONT}`;
    ctx.fillStyle = 'rgba(230,236,244,0.5)';
    ctx.textAlign = 'left';
    ctx.fillText('BATTERY', 34, 104);
    ctx.fillText('E-MOTOR  kW', 34, 168);
    ctx.textAlign = 'right';
    ctx.fillText('AERO', CW - 34, 150);
    ctx.fillText('FUEL', CW - 34, 196);
    ctx.fillText('°C', CW - 34, 222);
    this._background.set(modeId, canvas);
    return canvas;
  }

  /** 儀表（s：P1Car 給的狀態） */
  drawCluster(s) {
    const ctx = this.cluster;
    const style = P1_MODE_STYLE[s.mode] ?? P1_MODE_STYLE.normal;
    ctx.drawImage(this._clusterBackground(s.mode), 0, 0);
    const boot = s.boot;
    if (boot < 0.7) {
      // 開機：原創標誌淡入
      ctx.fillStyle = `rgba(2,2,3,${1 - ease(boot / 0.35) * 0.4})`;
      ctx.fillRect(0, 0, CW, CH);
      ctx.globalAlpha = ease(boot / 0.35) * (1 - ease((boot - 0.5) / 0.2));
      drawP1Emblem(ctx, CW / 2, CH / 2, 120, { color: style.color, glow: true });
      ctx.globalAlpha = 1;
      this.clusterTexture.needsUpdate = true;
      return;
    }
    // 轉速燈條：開機時掃一次到底再回來
    let rpm = s.rpm;
    if (boot < 1.5) rpm = Math.sin(ease((boot - 0.7) / 0.8) * Math.PI) * RPM_MAX;
    const lit = (rpm / RPM_MAX) * SEGMENTS;
    const flash = s.shiftLight > 0.95 && Math.floor(performance.now() / 70) % 2 === 0;
    for (let k = 0; k < SEGMENTS; k++) {
      if (k >= lit) break;
      const { x, y, w, h } = segment(k);
      const segRpm = ((k + 1) / SEGMENTS) * RPM_MAX;
      ctx.fillStyle = flash ? '#4aa8ff' : segRpm > RPM_RED ? '#ff3b4e' : segRpm > RPM_RED - 1500 ? style.color : '#e8edf3';
      ctx.fillRect(x, y, w, h);
    }
    // 中間：車速、檔位
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f2f5f8';
    ctx.font = `600 112px ${FONT}`;
    ctx.fillText(String(Math.round(s.kmh)), CW / 2 - 30, 196);
    ctx.font = `500 16px ${FONT}`;
    ctx.fillStyle = 'rgba(230,236,244,0.6)';
    ctx.fillText('km/h', CW / 2 - 30, 222);
    roundRect(ctx, CW / 2 + 92, 106, 76, 96, 10);
    ctx.strokeStyle = style.color;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = style.color;
    ctx.font = `700 76px ${FONT}`;
    ctx.fillText(s.gear, CW / 2 + 130, 182);
    if (s.manual) {
      ctx.font = `700 14px ${FONT}`;
      ctx.fillText('MANUAL', CW / 2 + 130, 222);
    }

    // 左邊：電池、電動馬達、READY／EV／IPAS
    const soc = Math.round(s.soc * 100);
    const bw = 170;
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.fillRect(34, 114, bw, 18);
    ctx.fillStyle = s.soc < 0.15 ? '#ff5a3c' : ELECTRIC;
    ctx.fillRect(34, 114, bw * s.soc, 18);
    ctx.textAlign = 'left';
    ctx.font = `600 18px ${FONT}`;
    ctx.fillStyle = '#e9edf2';
    ctx.fillText(`${soc}%`, 34, 152);
    // 馬達出力：中間是 0，往右是輔助（藍）、往左是回充（綠）
    const kw = s.motorKw;
    const mid = 34 + bw * 0.35;
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.fillRect(34, 178, bw, 12);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(mid - 1, 174, 2, 20);
    if (kw > 0.5) {
      ctx.fillStyle = s.ipasActive ? '#ffffff' : ELECTRIC;
      ctx.fillRect(mid, 178, (bw * 0.65 * Math.min(kw, 132)) / 132, 12);
    } else if (kw < -0.5) {
      ctx.fillStyle = REGEN;
      const w = (bw * 0.35 * Math.min(-kw, 60)) / 60;
      ctx.fillRect(mid - w, 178, w, 12);
    }
    ctx.font = `600 18px ${FONT}`;
    ctx.fillStyle = kw < -0.5 ? REGEN : '#e9edf2';
    ctx.fillText(`${kw > 0 ? '+' : ''}${Math.round(kw)}`, 34, 214);
    // 狀態標籤
    let tx = 34;
    const tag = (text, color, filled = false) => {
      ctx.font = `700 14px ${FONT}`;
      const w = ctx.measureText(text).width + 14;
      roundRect(ctx, tx, 226, w, 20, 4);
      if (filled) {
        ctx.fillStyle = color;
        ctx.fill();
        ctx.fillStyle = '#05070a';
      } else {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = color;
      }
      ctx.fillText(text, tx + 7, 241);
      tx += w + 6;
    };
    if (s.ready) tag('READY', REGEN);
    if (s.electric && s.ready) tag('EV', ELECTRIC, true);
    if (s.ipasActive) tag('IPAS', '#ffffff', true);
    else if (s.ipas) tag('IPAS', '#ffffff');

    // 右邊：駕駛模式、主動空力、油量、水溫
    ctx.textAlign = 'right';
    ctx.font = `700 30px ${FONT}`;
    ctx.fillStyle = style.color;
    ctx.fillText(style.label, CW - 34, 128);
    ctx.font = `700 15px ${FONT}`;
    ctx.fillStyle = s.drs ? REGEN : s.airbrake ? '#ffb547' : '#e9edf2';
    ctx.fillText(s.aeroLabel, CW - 80, 150);
    drawWingIcon(ctx, CW - 230, 140, s.wingHeight, s.wingAngle, style.color);
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.fillRect(CW - 200, 184, 120, 8);
    ctx.fillStyle = s.fuel < 0.12 ? '#ff5a3c' : FUEL;
    ctx.fillRect(CW - 200, 184, 120 * s.fuel, 8);
    ctx.font = `600 16px ${FONT}`;
    ctx.fillStyle = '#e9edf2';
    ctx.fillText(String(Math.round(s.coolant)), CW - 58, 222);

    // 沒有 READY：提示啟動
    if (!s.ready) {
      ctx.fillStyle = 'rgba(3,4,6,0.72)';
      ctx.fillRect(CW / 2 - 150, 100, 300, 120);
      ctx.textAlign = 'center';
      ctx.font = `600 22px ${CJK}`;
      ctx.fillStyle = s.cranking ? '#e9edf2' : '#ffb02e';
      ctx.fillText(s.cranking ? '系統啟動中…' : touchHint('按 I 發動'), CW / 2, 168);
    }

    // 下方：里程、時間、氣溫、警示燈
    ctx.textAlign = 'left';
    ctx.font = `500 15px ${FONT}`;
    ctx.fillStyle = 'rgba(230,236,244,0.7)';
    ctx.fillText(`ODO ${Math.floor(s.odometer).toLocaleString('en-US')} km   TRIP ${s.trip.toFixed(1)}`, 30, CH - 14);
    ctx.textAlign = 'right';
    ctx.fillText(`${s.clock}   ${Math.round(s.temperature)}°C`, CW - 30, CH - 14);
    const blinkOn = (on, x, dir) => arrow(ctx, x, 30 + 46, dir, 13, on ? '#3fe05a' : 'rgba(255,255,255,0.08)');
    blinkOn(s.left, CW / 2 - 70, -1);
    blinkOn(s.right, CW / 2 + 70, 1);
    ctx.textAlign = 'center';
    ctx.font = `700 13px ${FONT}`;
    const warn = [
      [s.high, 'HIGH', '#4aa8ff'],
      [s.tc, 'TC', '#ffb547'],
      [s.launch, 'LAUNCH', '#ff7a2a'],
      [s.brake, 'P-BRAKE', '#ff4b4b'],
    ];
    let wx = CW / 2 - 110;
    for (const [on, label, color] of warn) {
      if (on) {
        ctx.fillStyle = color;
        ctx.fillText(label, wx, CH - 14);
      }
      wx += 74;
    }
    if (boot < 0.95) {
      ctx.fillStyle = `rgba(2,2,3,${1 - ease((boot - 0.7) / 0.25)})`;
      ctx.fillRect(0, 0, CW, CH);
    }
    this.clusterTexture.needsUpdate = true;
  }

  /** 中控螢幕（直的） */
  drawScreen(s, dt = 0.1) {
    const ctx = this.screen;
    const style = P1_MODE_STYLE[s.mode] ?? P1_MODE_STYLE.normal;
    this._flow = (this._flow + dt * 60) % 1000;
    const bg = ctx.createLinearGradient(0, 0, 0, SH);
    bg.addColorStop(0, '#0d1015');
    bg.addColorStop(1, '#040506');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, SW, SH);
    if (s.boot < 0.8) {
      ctx.globalAlpha = ease(s.boot / 0.4);
      drawP1Emblem(ctx, SW / 2, SH / 2 - 20, 90, { color: '#e9edf2' });
      ctx.globalAlpha = 1;
      this.screenTexture.needsUpdate = true;
      return;
    }
    // 上方：時間、天氣、氣溫
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(0, 0, SW, 34);
    ctx.font = `600 17px ${FONT}`;
    ctx.fillStyle = '#e9edf2';
    ctx.textAlign = 'left';
    ctx.fillText(s.clock, 12, 23);
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(s.temperature)}°C`, SW - 12, 23);
    ctx.textAlign = 'center';
    ctx.font = `500 13px ${CJK}`;
    ctx.fillStyle = 'rgba(233,237,242,0.65)';
    ctx.fillText(s.weather, SW / 2, 22);
    // 駕駛模式
    ctx.font = `700 30px ${FONT}`;
    ctx.fillStyle = style.color;
    ctx.fillText(style.label, SW / 2, 74);
    ctx.font = `500 14px ${CJK}`;
    ctx.fillStyle = 'rgba(233,237,242,0.7)';
    ctx.fillText(`${style.zh}模式${s.manual ? ' · 手動換檔' : ''}`, SW / 2, 96);

    // 能量流向圖
    const box = { engine: [74, 140], motor: [226, 140], battery: [74, 256], wheels: [226, 256] };
    const flows = [
      ['engine', 'wheels', s.engineKw > 2, FUEL],
      ['motor', 'wheels', s.motorKw > 1, ELECTRIC],
      ['battery', 'motor', s.motorKw > 1, ELECTRIC],
      ['wheels', 'battery', s.motorKw < -1, REGEN],
      ['engine', 'battery', s.chargeKw > 0.5 && s.running, FUEL],
    ];
    for (const [from, to, on, color] of flows) {
      const [x0, y0] = box[from];
      const [x1, y1] = box[to];
      ctx.strokeStyle = on ? color : 'rgba(255,255,255,0.08)';
      ctx.lineWidth = on ? 4 : 2;
      ctx.setLineDash(on ? [10, 8] : []);
      ctx.lineDashOffset = on ? -this._flow * 0.5 : 0;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const node = (key, label, value, color, active) => {
      const [x, y] = box[key];
      roundRect(ctx, x - 52, y - 26, 104, 52, 9);
      ctx.fillStyle = '#0b0e13';
      ctx.fill();
      ctx.strokeStyle = active ? color : 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.font = `600 12px ${FONT}`;
      ctx.fillStyle = 'rgba(233,237,242,0.6)';
      ctx.fillText(label, x, y - 8);
      ctx.font = `700 17px ${FONT}`;
      ctx.fillStyle = active ? color : '#e9edf2';
      ctx.fillText(value, x, y + 15);
    };
    node('engine', 'V8 ENGINE', s.running ? `${Math.max(0, Math.round(s.engineKw))} kW` : 'OFF', FUEL, s.running);
    node('motor', 'E-MOTOR', `${s.motorKw > 0 ? '+' : ''}${Math.round(s.motorKw)} kW`, s.motorKw < 0 ? REGEN : ELECTRIC, Math.abs(s.motorKw) > 1);
    node('battery', 'BATTERY', `${Math.round(s.soc * 100)}%`, s.motorKw < -1 || s.chargeKw > 0.5 ? REGEN : ELECTRIC, true);
    node('wheels', 'REAR AXLE', `${Math.round(s.kmh)} km/h`, '#e9edf2', s.kmh > 1);
    // 電池電量條
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.fillRect(22, 296, SW - 44, 10);
    ctx.fillStyle = s.soc < 0.15 ? '#ff5a3c' : ELECTRIC;
    ctx.fillRect(22, 296, (SW - 44) * s.soc, 10);
    ctx.font = `500 13px ${CJK}`;
    ctx.fillStyle = 'rgba(233,237,242,0.7)';
    ctx.textAlign = 'center';
    const status = !s.ready ? '系統關閉' : s.electric ? '純電行駛中' : s.motorKw < -1 ? '回充中（煞車、滑行）' : s.chargeKw > 0.5 ? '引擎幫電池充電中' : s.ipasActive ? 'IPAS 全力輔助' : s.motorKw > 1 ? '馬達輔助中' : '引擎驅動';
    ctx.fillText(status, SW / 2, 326);

    // 主動空力：側面看的車尾與尾翼
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    ctx.fillRect(0, 340, SW, 92);
    ctx.textAlign = 'left';
    ctx.font = `600 13px ${FONT}`;
    ctx.fillStyle = 'rgba(233,237,242,0.6)';
    ctx.fillText('ACTIVE AERO', 14, 360);
    ctx.textAlign = 'right';
    ctx.fillStyle = s.drs ? REGEN : s.airbrake ? '#ffb547' : style.color;
    ctx.font = `700 15px ${FONT}`;
    ctx.fillText(s.aeroLabel, SW - 14, 360);
    drawWingSide(ctx, 40, 418, s.wingHeight, s.wingAngle, style.color, s.lower);
    ctx.textAlign = 'right';
    ctx.font = `500 12px ${FONT}`;
    ctx.fillStyle = 'rgba(233,237,242,0.6)';
    ctx.fillText(`+${Math.round(s.wingHeight * 1000)} mm  ${Math.round((s.wingAngle * 180) / Math.PI)}°`, SW - 14, 424);

    // 下方：方位、G 值
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    ctx.textAlign = 'left';
    ctx.font = `600 18px ${FONT}`;
    ctx.fillStyle = '#e9edf2';
    ctx.fillText(`${dirs[Math.round(s.heading / 45) % 8]} ${Math.round(s.heading)}°`, 16, 466);
    const gx = SW - 46;
    const gy = 460;
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(gx, gy, 20, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = style.color;
    ctx.beginPath();
    ctx.arc(gx + Math.max(-1.4, Math.min(1.4, s.gLat)) * 14, gy + Math.max(-1.4, Math.min(1.4, s.gLong)) * 14, 4, 0, Math.PI * 2);
    ctx.fill();
    if (s.boot < 1.1) {
      ctx.fillStyle = `rgba(4,5,7,${1 - ease((s.boot - 0.8) / 0.3)})`;
      ctx.fillRect(0, 0, SW, SH);
    }
    this.screenTexture.needsUpdate = true;
  }

  dispose() {
    this.clusterTexture.dispose();
    this.screenTexture.dispose();
    this._background.clear();
  }
}

// 轉速燈條：45 格，排成稍微往上彎的弧
const SEGMENTS = 45;
function segment(k) {
  const x0 = 80;
  const x1 = CW - 80;
  const w = (x1 - x0) / SEGMENTS;
  const t = (k + 0.5) / SEGMENTS;
  const y = 40 - Math.sin(t * Math.PI) * 14;
  return { x: x0 + k * w + 1, y, w: w - 2, h: 18 + t * 8 };
}

/** 儀表上的小尾翼圖示：高度 h（公尺）、角度 a（弧度） */
function drawWingIcon(ctx, x, y, h, a, color) {
  ctx.save();
  ctx.translate(x, y + 6 - Math.min(1, h / 0.3) * 10);
  ctx.rotate(-a);
  ctx.fillStyle = color;
  ctx.fillRect(-16, -2, 32, 4);
  ctx.restore();
  ctx.fillStyle = 'rgba(255,255,255,0.25)';
  ctx.fillRect(x - 20, y + 10, 40, 2);
}

/** 中控螢幕：側面看的車尾、尾翼（會升降、轉角度），lower：車身降低 */
function drawWingSide(ctx, x, y, h, a, color, lower) {
  const s = 380; // 每公尺幾個像素（車尾放大）
  const dy = lower * s * 0.6;
  ctx.strokeStyle = 'rgba(233,237,242,0.45)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, y - 34 + dy);
  ctx.quadraticCurveTo(x + 70, y - 46 + dy, x + 150, y - 40 + dy);
  ctx.lineTo(x + 176, y - 40 + dy);
  ctx.lineTo(x + 180, y + 6 + dy);
  ctx.stroke();
  // 尾翼
  const wx = x + 112;
  const wy = y - 42 + dy - h * s * 0.16;
  ctx.strokeStyle = 'rgba(233,237,242,0.35)';
  ctx.beginPath();
  ctx.moveTo(wx + 14, y - 40 + dy);
  ctx.lineTo(wx + 14, wy + 2);
  ctx.stroke();
  ctx.save();
  ctx.translate(wx, wy);
  ctx.rotate(-a);
  ctx.fillStyle = color;
  ctx.fillRect(0, -3, 52, 6);
  ctx.restore();
}

export const P1_CLUSTER_ASPECT = CW / CH;
export const P1_SCREEN_ASPECT = SW / SH;
