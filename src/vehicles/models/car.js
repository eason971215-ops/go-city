import { fullOutline, loft } from '../PartBuilder.js';
import { DECAL_UV } from '../decals.js';
import { clamp, lerp } from '../../utils/math.js';
import {
  CH_SIGN,
  CH_TAIL,
  COLORS,
  archBottom,
  archStations,
  headlight,
  makeStations,
  newParts,
  plate,
  rectX,
  rectZ,
  roundIn,
  taillight,
} from './common.js';

/**
 * 小客車的車身輪廓（小貨車的駕駛室也用這一套）。
 * 座標：x 往右、y 往上、車頭朝 -z；車輪在 z = ±軸距/2。
 *
 * 每一個斷面（右半邊，從底部中線繞到車頂中線）：
 *   車底 → 側裙 → 車身側面 → 肩線 → 車窗 → 車頂邊緣 → 車頂
 * 在引擎蓋、後車廂的位置，車窗那一圈的高度是 0，那幾個點會平鋪在引擎蓋上。
 */
export function carProfile(spec, opts = {}) {
  const zF = opts.zF ?? -spec.length / 2;
  const zR = opts.zR ?? spec.length / 2;
  const W2 = spec.width / 2;
  const zWs = zF + spec.hood; // 前擋風玻璃底部
  const zRf = zWs + spec.windshield; // 車頂前緣
  const zRr = zRf + spec.roof; // 車頂後緣
  const zRg = Math.min(zRr + spec.rearGlass, zR - 0.05); // 後擋風玻璃底部
  const roofLine = spec.height - spec.crown;
  const axles = opts.axles ?? [-spec.wheelbase / 2, spec.wheelbase / 2];
  const archR = spec.wheelRadius + 0.065;
  const front = opts.front ?? { cx: 0.13, cz: 0.42, top: 0.06, topZ: 0.1, bottom: 0.05 };
  const rear = opts.rear ?? { cx: 0.1, cz: 0.3, top: 0.045, topZ: 0.07, bottom: 0.05 };

  // 平面圖：車頭、車尾的四個角是圓的
  const halfW = (z) => W2 - front.cx * roundIn(z - zF, front.cz) - rear.cx * roundIn(zR - z, rear.cz);
  // 擋風玻璃的側面形狀：稍微往外凸，接到車頂時比較圓順
  const ramp = (u) => u * (1.25 - 0.25 * u);

  /** 下半部車身的上緣：引擎蓋 → 腰線 → 後車廂蓋 */
  function topY(z) {
    let y;
    if (z <= zWs) {
      const t = clamp((z - zF) / (zWs - zF), 0, 1);
      y = spec.hoodFront + (spec.belt - spec.hoodFront) * (1 - (1 - t) * (1 - t));
    } else if (z <= zRg) {
      y = spec.belt + (spec.beltRear - spec.belt) * ((z - zWs) / Math.max(0.01, zRg - zWs));
    } else {
      const t = clamp((z - zRg) / Math.max(0.01, zR - zRg), 0, 1);
      y = spec.beltRear + (spec.deckY - spec.beltRear) * t * t;
    }
    return y - front.top * roundIn(z - zF, front.topZ) - rear.top * roundIn(zR - z, rear.topZ);
  }

  /** 車頂高度（中間最高，前後稍微低一點） */
  function roofY(z) {
    const mid = (zRf + zRr) / 2;
    const half = Math.max(0.05, (zRr - zRf) / 2);
    const t = clamp((z - mid) / half, -1, 1);
    return roofLine - 0.03 * t * t;
  }

  /** 車廂（車窗那一圈）從腰線往上有多高 */
  function cabinH(z) {
    if (z <= zWs || z >= zRg) return 0;
    const yt = topY(z);
    if (z < zRf) return Math.max(0, (roofY(zRf) - yt) * ramp((z - zWs) / (zRf - zWs)));
    if (z <= zRr) return Math.max(0, roofY(z) - yt);
    return Math.max(0, (roofY(zRr) - yt) * ramp(1 - (z - zRr) / (zRg - zRr)));
  }

  /** 車身底部（含輪拱、前後保險桿往上收） */
  function bottomY(z) {
    const base = spec.sill + front.bottom * roundIn(z - zF, 0.25) + rear.bottom * roundIn(zR - z, 0.22);
    return archBottom(z, base, axles, spec.wheelRadius, archR);
  }

  const crown = spec.crown;
  function section(z) {
    const w = halfW(z);
    const yb = bottomY(z);
    const yt = topY(z);
    const h = cabinH(z);
    const rocker = Math.min(0.1, Math.max(0.12, yt - yb) * 0.25);
    const points = [
      [0, yb, 'under'],
      [w - 0.1, yb, 'rocker'],
      [w - 0.025, yb + 0.03, 'skirt'],
      [w, yb + rocker, 'side'],
      [w + spec.bulge, lerp(yb + rocker, yt - 0.07, 0.45), 'side'],
      [w + spec.bulge * 0.5, yt - 0.07, 'upper'],
      [w - 0.025, yt - 0.012, 'shoulder'],
    ];
    const gbx = w - spec.shoulder;
    const gtx = w - spec.tumble;
    const cr = spec.roofRadius;
    const c = Math.min(cr, h);
    const xs = [gbx, lerp(gbx, gtx, 0.5), gtx, gtx - cr * 0.29, gtx - cr, (gtx - cr) * 0.5, 0];
    const raise = [0, Math.max(0, h - c) * 0.5, Math.max(0, h - c), h - c * 0.29, h, h, h];
    const tags = ['gh', 'gh', 'rail', 'rail', 'roof', 'roof', 'end'];
    for (let k = 0; k < 7; k++) points.push([xs[k], yt + crown * (1 - (xs[k] / gbx) ** 2) + raise[k], tags[k]]);
    return points;
  }

  /** 前擋風玻璃、車頂、後擋風玻璃表面的高度（x 在車頂範圍內） */
  const surfaceY = (x, z) => {
    const gbx = halfW(z) - spec.shoulder;
    return topY(z) + crown * (1 - (x / gbx) ** 2) + cabinH(z);
  };

  // 車窗那一圈的側面怎麼分：後照鏡座、前車窗、B 柱、後車窗、三角窗、C 柱
  const zB = zRf + spec.roof * spec.bPillar;
  const zDoorEnd = zRr + spec.rearDoorEnd;
  const zQEnd = Math.min(zRr + 0.1, zRg - 0.06);
  const inCabin = (z) => z > zWs && z < zRg;
  function sideZone(z) {
    if (z < zWs + 0.16) return 'black';
    if (spec.doors === 4 && Math.abs(z - zB) < 0.045) return 'gloss';
    if (z < zDoorEnd) return 'glass';
    if (spec.quarterGlass) {
      if (z < zDoorEnd + 0.06) return 'gloss';
      if (z < zQEnd) return 'glass';
    }
    return 'paint';
  }
  const rearGlassWindow = opts.rearGlassWindow ?? true;
  /** 這一格是不是車窗（車內那一層在車窗的地方要挖洞） */
  function isWindow(tag, z) {
    if (!inCabin(z)) return false;
    if (tag === 'gh') return sideZone(z) === 'glass';
    if (tag === 'roof') return z < zRf || (rearGlassWindow && z > zRr);
    return false;
  }

  const important = [
    zF + 0.012,
    zF + 0.035,
    zF + 0.07,
    zF + 0.12,
    zF + 0.2,
    zF + 0.3,
    zWs,
    zWs + 0.16,
    zRf,
    zRr,
    zRg,
    zB - 0.045,
    zB + 0.045,
    zDoorEnd,
    zDoorEnd + 0.06,
    zQEnd,
    zR - 0.2,
    zR - 0.12,
    zR - 0.06,
    zR - 0.025,
    zR - 0.008,
  ];
  for (let k = 1; k < 6; k++) important.push(lerp(zWs, zRf, k / 6));
  for (let k = 1; k < 4; k++) important.push(lerp(zRr, zRg, k / 4));
  for (const za of axles) if (za > zF + archR && za < zR - archR) important.push(...archStations(za, archR, 8));
  const stations = makeStations(zF, zR, important, 0.3);

  return {
    spec,
    zF,
    zR,
    zWs,
    zRf,
    zRr,
    zRg,
    zB,
    zDoorEnd,
    axles,
    archR,
    halfW,
    topY,
    roofY,
    cabinH,
    bottomY,
    surfaceY,
    section,
    stations,
    sideZone,
    inCabin,
    isWindow,
  };
}

/** 用輪廓做出車殼：烤漆、黑色飾條、車窗玻璃，以及車頭、車尾的封口 */
export function buildShell(profile, parts, { chromeBelt = false, cladding = false } = {}) {
  const T = {
    paint: { builder: parts.paint, color: COLORS.white },
    black: { builder: parts.trim, color: COLORS.black },
    gloss: { builder: parts.trim, color: COLORS.gloss },
    under: { builder: parts.trim, color: COLORS.under },
    glass: { builder: parts.glass, color: COLORS.glass },
    windshield: { builder: parts.glass, color: COLORS.windshield },
    chrome: { builder: parts.glass, color: COLORS.chrome },
  };
  const { sideZone, inCabin, zRf, zRr } = profile;
  const rings = loft({
    stations: profile.stations,
    section: profile.section,
    classify(cell) {
      const { tag, z } = cell;
      const cabin = inCabin(z);
      switch (tag) {
        case 'under':
          return T.under;
        case 'rocker':
        case 'skirt':
          return T.black;
        case 'side':
          return cladding && cell.j === 3 ? T.black : T.paint;
        case 'shoulder':
          return cabin && sideZone(z) === 'glass' ? (chromeBelt ? T.chrome : T.gloss) : T.paint;
        case 'gh': {
          if (!cabin) return T.paint;
          const zone = sideZone(z);
          return T[zone] ?? T.paint;
        }
        case 'rail':
          return cabin && cell.j === 9 && sideZone(z) === 'glass' ? T.gloss : T.paint;
        case 'roof':
          if (!cabin) return T.paint;
          if (z < zRf) return T.windshield;
          if (z > zRr) return profile.isWindow('roof', z) ? T.glass : T.paint;
          return T.paint;
        default:
          return T.paint;
      }
    },
  });
  parts.paint.face(fullOutline(rings[0], profile.zF), [0, 0, -1], COLORS.white);
  parts.paint.face(fullOutline(rings[rings.length - 1], profile.zR), [0, 0, 1], COLORS.white);

  // 輪拱內側塗黑，從側面看不會透過輪拱看到另一邊
  const { spec, archR } = profile;
  const inner = spec.track / 2 - spec.wheelWidth / 2 - 0.03;
  for (const za of profile.axles) {
    if (za < profile.zF + archR || za > profile.zR - archR) continue;
    parts.trim.box(-inner, spec.wheelRadius * 0.4, za - archR * 0.92, inner, spec.wheelRadius + archR * 0.97, za + archR * 0.92, COLORS.under, ['bottom']);
  }
  return rings;
}

/** 車門縫：沿著車身側面畫一條細黑線 */
function doorSeam(profile, parts, z) {
  const ring = profile.section(z);
  for (const side of [1, -1]) {
    for (let k = 3; k < 7; k++) {
      const a = ring[k];
      const b = ring[k + 1];
      const ax = (a[0] + 0.003) * side;
      const bx = (b[0] + 0.003) * side;
      parts.trim.face(
        [
          [ax, a[1], z - 0.004],
          [ax, a[1], z + 0.004],
          [bx, b[1], z + 0.004],
          [bx, b[1], z - 0.004],
        ],
        [side, 0, 0],
        COLORS.gloss,
      );
    }
  }
}

/** 外後照鏡：烤漆的鏡殼、黑色支架、朝後的鏡面；回傳鏡面的位置（駕駛艙要在上面畫後方的畫面） */
function sideMirrors(profile, parts, zm) {
  const ym = profile.topY(zm) + 0.1;
  const xm = profile.halfW(zm) + 0.1;
  const mirrors = [];
  for (const side of [1, -1]) {
    const cx = side * xm;
    // [汽車細節] 鏡殼：前面圓、後面平（鏡面在後面），外側下緣有一條方向燈
    mirrorHousing(parts.paint, cx - 0.1, cx + 0.1, ym, zm - 0.07, zm + 0.04, 0.055, COLORS.white);
    rectZ(parts.trim, cx + side * 0.045, ym - 0.014, 0.09, 0.014, zm - 0.0715, -1, COLORS.amber);
    const x0 = side * (profile.halfW(zm) - 0.02);
    parts.trim.box(Math.min(x0, cx), ym - 0.06, zm - 0.03, Math.max(x0, cx), ym - 0.025, zm + 0.02, COLORS.black);
    rectZ(parts.glass, cx, ym, 0.18, 0.09, zm + 0.042, 1, COLORS.mirror);
    mirrors.push({ x: cx, y: ym, z: zm + 0.046, w: 0.18, h: 0.09, side });
  }
  return mirrors;
}

/**
 * [汽車細節] 後照鏡殼：沿著 x 的八角柱（前面的兩個角切得多、看起來是圓的；後面的角切得少，鏡面才放得下）。
 * x0～x1 寬度、cy 中心高度、zf 前緣、zb 後緣、hy 半高
 */
function mirrorHousing(builder, x0, x1, cy, zf, zb, hy, color) {
  const bf = 0.035; // 前面的倒角
  const bb = 0.01; // 後面的倒角
  const ring = [
    [cy - hy + bf, zf],
    [cy + hy - bf, zf],
    [cy + hy, zf + bf],
    [cy + hy, zb - bb],
    [cy + hy - bb, zb],
    [cy - hy + bb, zb],
    [cy - hy, zb - bb],
    [cy - hy, zf + bf],
  ];
  const cz = (zf + zb) / 2;
  for (let k = 0; k < ring.length; k++) {
    const [ya, za] = ring[k];
    const [yb, zb2] = ring[(k + 1) % ring.length];
    builder.face([[x0, ya, za], [x1, ya, za], [x1, yb, zb2], [x0, yb, zb2]], [0, (ya + yb) / 2 - cy, (za + zb2) / 2 - cz], color);
  }
  builder.face(ring.map(([y, z]) => [x0, y, z]), [-1, 0, 0], color);
  builder.face(ring.map(([y, z]) => [x1, y, z]), [1, 0, 0], color);
}

/**
 * [汽車細節] 車身上的細節：引擎蓋和後車廂（或尾門）的縫、油箱蓋、天窗。
 * 縫是貼在車身表面上一條很細的黑線（離表面 2 公釐），沿著表面的弧度分成好幾段。
 */
function bodyDetails(profile, parts, spec) {
  const { zF, zR, zWs, zRf, zRr, zRg, zDoorEnd, axles, archR } = profile;
  const W = 0.009; // 縫的寬度
  const lift = 0.002;
  const gbx = (z) => profile.halfW(z) - spec.shoulder;
  const deckY = (x, z) => profile.topY(z) + spec.crown * (1 - (x / gbx(z)) ** 2) + lift; // 引擎蓋、後車廂蓋的表面
  const seamX = (z) => gbx(z) * 0.8;
  // 沿著 z 的縫（x 跟著車身變窄）
  const alongZ = (side, z0, z1, n = 8) => {
    for (let k = 0; k < n; k++) {
      const za = lerp(z0, z1, k / n);
      const zb = lerp(z0, z1, (k + 1) / n);
      const xa = side * seamX(za);
      const xb = side * seamX(zb);
      parts.trim.face([[xa - W / 2, deckY(xa, za), za], [xa + W / 2, deckY(xa, za), za], [xb + W / 2, deckY(xb, zb), zb], [xb - W / 2, deckY(xb, zb), zb]], [0, 1, 0], COLORS.gloss);
    }
  };
  // 橫的縫（固定 z）
  const acrossX = (z, surface, x0, x1, n = 8) => {
    for (let k = 0; k < n; k++) {
      const xa = lerp(x0, x1, k / n);
      const xb = lerp(x0, x1, (k + 1) / n);
      parts.trim.face([[xa, surface(xa, z), z - W / 2], [xb, surface(xb, z), z - W / 2], [xb, surface(xb, z), z + W / 2], [xa, surface(xa, z), z + W / 2]], [0, 1, 0], COLORS.gloss);
    }
  };

  // 引擎蓋：前緣一條橫的、兩側沿著翼子板各一條
  const zh = zF + 0.14;
  if (zWs - zh > 0.3) {
    acrossX(zh, deckY, -seamX(zh), seamX(zh));
    for (const side of [1, -1]) alongZ(side, zh, zWs - 0.03);
  }
  // 後車廂：轎車是車廂蓋（上面一圈）；掀背、休旅車是尾門（車頂後緣一條橫的，車尾兩側各一條直的）
  if (zR - zRg >= 0.4) {
    const zt = zRg + 0.06;
    acrossX(zt, deckY, -seamX(zt), seamX(zt));
    for (const side of [1, -1]) alongZ(side, zt, zR - 0.08, 6);
  } else {
    const zt = zRr - 0.02;
    const roof = (x, z) => profile.surfaceY(x, z) + lift;
    const xr = profile.halfW(zt) - spec.tumble - spec.roofRadius - 0.04;
    if (xr > 0.2) acrossX(zt, roof, -xr, xr);
    const rb = profile.bottomY(zR);
    const rt = profile.topY(zR);
    const wR = profile.halfW(zR);
    const y0 = rb + (rt - rb) * 0.36;
    for (const side of [1, -1]) rectZ(parts.trim, side * (wR - 0.07), (y0 + rt - 0.02) / 2, W, rt - 0.02 - y0, zR + 0.002, 1, COLORS.gloss);
  }

  // 油箱蓋：左後方，後車門的縫後面、後輪拱上方（碰到輪拱或尾燈就不做）
  const L = 0.17;
  const H = 0.13;
  const za = axles[axles.length - 1];
  const archTop = (z) => (Math.abs(z - za) < archR ? spec.wheelRadius + Math.sqrt(archR * archR - (z - za) ** 2) : 0);
  const zc = zDoorEnd + 0.06 + L / 2;
  const yc = profile.topY(zc) - 0.17;
  if (zc + L / 2 < zR - 0.35 && yc - H / 2 > Math.max(archTop(zc - L / 2), archTop(zc), archTop(zc + L / 2)) + 0.04) {
    const x = -(profile.halfW(zc) + spec.bulge + 0.003);
    rectX(parts.trim, x, zc, yc + H / 2, L, W, -1, COLORS.gloss);
    rectX(parts.trim, x, zc, yc - H / 2, L, W, -1, COLORS.gloss);
    rectX(parts.trim, x, zc - L / 2, yc, W, H, -1, COLORS.gloss);
    rectX(parts.trim, x, zc + L / 2, yc, W, H, -1, COLORS.gloss);
  }

  // 天窗：車頂前半部一片深色玻璃，四周黑色的框
  if (spec.sunroof) {
    const z0 = zRf + 0.14;
    const z1 = Math.min(z0 + 0.72, lerp(zRf, zRr, 0.62));
    const xr = Math.min(0.42, profile.halfW((z0 + z1) / 2) - spec.tumble - spec.roofRadius - 0.1);
    if (z1 - z0 > 0.3 && xr > 0.25) {
      const roof = (x, z) => profile.surfaceY(x, z) + 0.004;
      const nx = 4;
      const nz = 3;
      for (let i = 0; i < nx; i++) {
        for (let j = 0; j < nz; j++) {
          const xa = lerp(-xr, xr, i / nx);
          const xb = lerp(-xr, xr, (i + 1) / nx);
          const za = lerp(z0, z1, j / nz);
          const zb = lerp(z0, z1, (j + 1) / nz);
          parts.glass.face([[xa, roof(xa, za), za], [xb, roof(xb, za), za], [xb, roof(xb, zb), zb], [xa, roof(xa, zb), zb]], [0, 1, 0], COLORS.glass);
        }
      }
      // 框：四條黑邊（和玻璃不重疊，遠看才不會閃）
      const F = 0.028;
      const frame = (x, z) => profile.surfaceY(x, z) + 0.003;
      acrossFrame(parts, frame, -xr - F, xr + F, z0 - F, z0);
      acrossFrame(parts, frame, -xr - F, xr + F, z1, z1 + F);
      sideFrame(parts, frame, -xr - F, -xr, z0, z1);
      sideFrame(parts, frame, xr, xr + F, z0, z1);
    }
  }
}

/** 天窗框的橫邊（x 方向，z0～z1 寬） */
function acrossFrame(parts, surface, x0, x1, z0, z1, n = 6) {
  for (let k = 0; k < n; k++) {
    const xa = lerp(x0, x1, k / n);
    const xb = lerp(x0, x1, (k + 1) / n);
    parts.trim.face([[xa, surface(xa, z0), z0], [xb, surface(xb, z0), z0], [xb, surface(xb, z1), z1], [xa, surface(xa, z1), z1]], [0, 1, 0], COLORS.gloss);
  }
}

/** 天窗框的直邊（z 方向，x0～x1 寬） */
function sideFrame(parts, surface, x0, x1, z0, z1, n = 4) {
  for (let k = 0; k < n; k++) {
    const za = lerp(z0, z1, k / n);
    const zb = lerp(z0, z1, (k + 1) / n);
    parts.trim.face([[x0, surface(x0, za), za], [x1, surface(x1, za), za], [x1, surface(x1, zb), zb], [x0, surface(x0, zb), zb]], [0, 1, 0], COLORS.gloss);
  }
}

/** 雨刷：躺在前擋風玻璃底部的兩支黑色細桿（駕駛座看得到） */
function wipers(profile, parts) {
  const { zWs, zRf } = profile;
  const at = (x, t) => {
    const z = lerp(zWs, zRf, t);
    return [x, profile.surfaceY(x, z) + 0.012, z];
  };
  parts.trim.beam(at(-0.6, 0.07), at(0.02, 0.12), 0.022, 0.012, COLORS.wiper);
  parts.trim.beam(at(-0.02, 0.07), at(0.56, 0.12), 0.022, 0.012, COLORS.wiper);
}

/** 車頭：保險桿、進氣口、水箱罩、頭燈、霧燈、車牌 */
function frontFascia(profile, parts, plateKey) {
  const { zF } = profile;
  const fb = profile.bottomY(zF);
  const ft = profile.topY(zF);
  const fh = ft - fb;
  const wF = profile.halfW(zF);
  const z = zF - 0.003;
  rectZ(parts.trim, 0, fb + fh * 0.06, wF * 2 - 0.12, fh * 0.12, z, -1, COLORS.black);
  rectZ(parts.trim, 0, fb + fh * 0.25, wF * 1.15, fh * 0.2, z, -1, COLORS.grille);
  rectZ(parts.trim, 0, fb + fh * 0.6, wF * 0.82, fh * 0.28, z, -1, COLORS.grille);
  for (let k = 0; k < 3; k++) rectZ(parts.trim, 0, fb + fh * (0.5 + k * 0.09), wF * 0.78, fh * 0.025, z - 0.003, -1, COLORS.slat);
  rectZ(parts.glass, 0, fb + fh * 0.755, wF * 0.84, fh * 0.03, z - 0.002, -1, COLORS.chrome);
  const hw = Math.min(0.4, wF * 0.42);
  const hh = Math.min(0.13, fh * 0.24);
  for (const side of [1, -1]) {
    headlight(parts, side * (wF - hw / 2 - 0.04), fb + fh * 0.8, hw, hh, z - 0.001, -1);
    rectZ(parts.glass, side * (wF - 0.16), fb + fh * 0.25, 0.09, 0.05, z - 0.004, -1, COLORS.lens);
  }
  plate(parts, plateKey, 0, fb + fh * 0.25, z - 0.006, -1);
}

/** 車尾：保險桿、反光片、尾燈、車牌、排氣管 */
function rearFascia(profile, parts, plateKey, exhaust) {
  const { zR } = profile;
  const rb = profile.bottomY(zR);
  const rt = profile.topY(zR);
  const rh = rt - rb;
  const wR = profile.halfW(zR);
  const z = zR + 0.003;
  rectZ(parts.trim, 0, rb + rh * 0.08, wR * 2 - 0.1, rh * 0.16, z, 1, COLORS.black);
  const tw = Math.min(0.36, wR * 0.42);
  const th = Math.min(0.14, rh * 0.28);
  for (const side of [1, -1]) {
    rectZ(parts.trim, side * (wR - 0.12), rb + rh * 0.2, 0.12, 0.03, z + 0.002, 1, COLORS.reflector);
    taillight(parts, side * (wR - tw / 2 - 0.03), rt - th / 2 - 0.035, tw, th, z, -side, 1);
  }
  plate(parts, plateKey, 0, rb + rh * 0.45, z + 0.001, 1);
  for (let k = 0; k < exhaust; k++) {
    const x = (k === 0 ? 1 : -1) * wR * 0.55;
    parts.glass.cylinder([x, rb + 0.035, zR - 0.03], [0, 0, 1], 0.034, 0.14, 10, COLORS.chrome);
    parts.trim.cylinder([x, rb + 0.035, zR + 0.041], [0, 0, 1], 0.026, 0.004, 10, COLORS.gloss, true);
  }
}

/** 計程車車頂燈：兩面有 TAXI 字樣，晚上會亮 */
function taxiSign(profile, parts) {
  const zc = (profile.zRf + profile.zRr) / 2 + 0.05;
  const y0 = profile.roofY(zc) + profile.spec.crown - 0.01;
  const w = 0.62;
  const h = 0.17;
  const d = 0.22;
  parts.trim.box(-w / 2, y0, zc - d / 2, w / 2, y0 + h, zc + d / 2, [0.83, 0.78, 0.62], ['bottom', 'front', 'back']);
  for (const facing of [-1, 1]) {
    const z = zc + (facing * d) / 2;
    rectZ(parts.trim, 0, y0 + h / 2, w, h, z, facing, COLORS.white, DECAL_UV.taxiSign);
    rectZ(parts.lights, 0, y0 + h / 2, w, h, z + facing * 0.004, facing, CH_SIGN, DECAL_UV.taxiSign);
  }
}

/**
 * 小客車（轎車、掀背車、休旅車、廂型車、計程車、跑車）。
 * 回傳 { parts, wheels, cabin }：cabin 是駕駛艙需要的資訊（眼睛、方向盤、儀表板、後照鏡的位置）。
 */
export function buildCar(spec) {
  const parts = newParts();
  const profile = carProfile(spec);
  const { zF, zR, zWs, zRf, zRr, zRg, zB, zDoorEnd } = profile;
  buildShell(profile, parts, { chromeBelt: spec.taxiSign || spec.doors === 4, cladding: spec.cladding });

  // 車門縫與門把
  const seams = spec.doors === 4 ? [zWs + 0.08, zB, zDoorEnd] : [zWs + 0.08, zDoorEnd];
  for (const z of seams) doorSeam(profile, parts, z);
  const handles = spec.doors === 4 ? [zB - 0.24, zDoorEnd - 0.26] : [zDoorEnd - 0.3];
  for (const z of handles) {
    const y = profile.topY(z) - 0.1;
    const x = profile.halfW(z) + spec.bulge * 0.5 + 0.004;
    for (const side of [1, -1]) {
      parts.glass.box(side > 0 ? x - 0.01 : -x - 0.012, y - 0.015, z - 0.08, side > 0 ? x + 0.012 : -x + 0.01, y + 0.015, z + 0.08, COLORS.chrome);
    }
  }

  const mirrors = sideMirrors(profile, parts, zWs + 0.12);
  wipers(profile, parts);
  frontFascia(profile, parts, spec.plate);
  rearFascia(profile, parts, spec.plate, spec.exhaust);
  bodyDetails(profile, parts, spec); // [汽車細節] 引擎蓋、後車廂的縫、油箱蓋、天窗

  // 第三煞車燈：轎車在後車廂蓋前緣；掀背、休旅車在後擋風玻璃上方
  const hatchback = zR - zRg < 0.4;
  if (hatchback) {
    const y = profile.roofY(zRr) + spec.crown * 0.5;
    if (spec.spoiler) {
      parts.paint.obox([0, y + 0.01, zRr + 0.06], [profile.halfW(zRr) - spec.tumble - 0.05, 0, 0], [0, 0.022, 0], [0, 0, 0.1], COLORS.white);
    }
    rectZ(parts.trim, 0, y - 0.03, 0.34, 0.03, zRr + 0.17, 1, COLORS.lampTail);
    rectZ(parts.lights, 0, y - 0.03, 0.36, 0.04, zRr + 0.174, 1, CH_TAIL);
    // 後雨刷
    const zw = lerp(zRr, zRg, 0.85);
    parts.trim.beam([0, profile.surfaceY(0, zw) + 0.012, zw], [-0.42, profile.surfaceY(-0.42, zw - 0.02) + 0.012, zw - 0.02], 0.02, 0.012, COLORS.wiper);
  } else {
    const y = profile.topY(zRg + 0.03) + 0.025;
    rectZ(parts.trim, 0, y, 0.3, 0.03, zRg + 0.03, 1, COLORS.lampTail);
    rectZ(parts.lights, 0, y, 0.32, 0.04, zRg + 0.034, 1, CH_TAIL);
  }
  if (spec.spoiler && !hatchback) {
    // 跑車尾翼
    const y = spec.deckY + 0.15;
    const zw = zR - 0.2;
    parts.paint.obox([0, y, zw], [profile.halfW(zw) - 0.12, 0, 0], [0, 0.014, 0], [0, 0, 0.11], COLORS.white);
    for (const side of [1, -1]) parts.trim.box(side * 0.45 - 0.02, profile.topY(zw), zw - 0.04, side * 0.45 + 0.02, y, zw + 0.04, COLORS.black);
  }

  // 鯊魚鰭天線
  const za = zRr - 0.18;
  parts.trim.obox([0, profile.roofY(za) + spec.crown + 0.025, za], [0.03, 0, 0], [0, 0.03, 0], [0, 0, 0.08], COLORS.gloss);
  // 休旅車的車頂行李架
  if (spec.roofRails) {
    for (const side of [1, -1]) {
      const x = side * (profile.halfW(0) - spec.tumble - 0.13);
      const a = [x, profile.surfaceY(Math.abs(x), zRf + 0.15) + 0.05, zRf + 0.15];
      const b = [x, profile.surfaceY(Math.abs(x), zRr - 0.05) + 0.05, zRr - 0.05];
      parts.trim.beam(a, b, 0.035, 0.03, COLORS.gloss);
      for (const p of [a, b]) parts.trim.box(p[0] - 0.015, p[1] - 0.05, p[2] - 0.04, p[0] + 0.015, p[1], p[2] + 0.04, COLORS.gloss);
    }
  }
  if (spec.taxiSign) taxiSign(profile, parts);

  const wheels = [];
  for (const z of profile.axles) {
    for (const side of [1, -1]) {
      wheels.push({ x: (side * spec.track) / 2, y: spec.wheelRadius, z, radius: spec.wheelRadius, width: spec.wheelWidth, steer: z < 0, style: 'alloy' });
    }
  }

  // 駕駛艙：左駕，眼睛在前擋風玻璃上緣後方 0.6 公尺
  const eyeZ = zRf + 0.6;
  const eye = [-(profile.halfW(eyeZ) - spec.tumble) * 0.52, spec.eyeHeight, eyeZ];
  const cabin = cabinInfo(profile, eye, mirrors, { wheelRadius: 0.185, wheelTilt: 0.42 });
  return { parts, wheels, cabin, doors: doorInfo(profile), frontZ: zF, rearZ: zR };
}

/** [上下車] 車門的範圍（DoorRig 沿著這裡把車門切出來）：zB 是前後車門的分界（兩門車是 null） */
export function doorInfo(profile) {
  const { spec, zWs, zRf, zRr, zB, zDoorEnd } = profile;
  const halfW = spec.width / 2;
  return {
    halfW,
    zWs,
    zRf,
    zB: spec.doors === 4 ? zB : null,
    zEnd: zDoorEnd,
    belt: spec.belt,
    y0: spec.sill + 0.12,
    y1: profile.roofY((zRf + zRr) / 2) - spec.roofRadius + 0.01,
    xLow: halfW - 0.17,
    xTop: halfW - spec.tumble - 0.05,
  };
}

/**
 * 駕駛艙需要的資訊（小客車、小貨車共用；公車在 bus.js 自己組）：
 *   eye 眼睛、steering 方向盤、dash 儀表板、sideMirrors 外後照鏡鏡面、rearViewMirror 車內後照鏡、
 *   rearCamera 後照鏡畫面的取景位置、interior 車內那一層（車門內板、車頂內襯，車窗的地方挖洞）
 */
/**
 * 大車（貨車、公車）方向盤很平、儀表板很低：儀表要放在「從眼睛看過去、方向盤上緣和中心之間的縫」，
 * 才不會被方向盤中心擋住。angle 是往下看的角度（度），distance 是往前的距離。
 */
export function gaugeOnSightLine(eye, distance, angle, width, height) {
  const y = eye[1] - distance * Math.tan((angle * Math.PI) / 180);
  return { center: [eye[0], y, eye[2] - distance], width, height };
}

/** 鏡頭往下看的角度：儀表要落在畫面中心下方 below（弧度）的地方 */
export function pitchForGauge(eye, gauge, below = 0.44) {
  return Math.min(-0.05, Math.atan2(gauge.center[1] - eye[1], eye[2] - gauge.center[2]) + below);
}

export function cabinInfo(profile, eye, sideMirrors, options) {
  const { wheelRadius, wheelTilt, wheelDistance = 0.5, wheelDrop = 0.27, dashDrop = 0.01, kind = 'car', end = profile.zRg, pod = 0 } = options;
  const { zWs, zRf, zRr, zRg } = profile;
  const wheelZ = eye[2] - wheelDistance;
  const dashTop = profile.topY(zWs) - dashDrop;
  const dashRear = wheelZ - 0.13;
  const start = zWs - 0.06;
  // 儀表：一般車放在儀表板上方的燈罩裡；貨車的儀表板比較低，儀表裝在凸起的儀表台上
  const podTop = pod > 0 ? dashTop + pod : null;
  const gaugeY = podTop !== null ? podTop - 0.075 : dashTop + 0.045;
  const gauge = { center: [eye[0], gaugeY, dashRear + 0.02], width: 0.33, height: 0.11 };
  // 鏡頭稍微往下看，至少要看得到儀表
  const viewPitch = Math.min(-0.05, Math.atan2(gaugeY - eye[1], eye[2] - gauge.center[2]) + 0.44);
  // 車內後照鏡的取景位置：後擋風玻璃內側的中間（小貨車另外指定）
  const zMid = (zRr + zRg) / 2;
  return {
    kind,
    eye,
    viewPitch,
    steering: { center: [eye[0], eye[1] - wheelDrop, wheelZ], radius: wheelRadius, tilt: wheelTilt, hands: [Math.PI * 0.93, Math.PI * 0.07] },
    dash: { top: dashTop, rearZ: dashRear, bottom: dashTop - 0.34, frontZ: zWs, podTop, halfWidth: null },
    gauge,
    sideMirrors,
    roofFrontZ: zRf,
    rearViewMirror: [0, profile.roofY(zRf) - 0.075, zRf + 0.1],
    rearCamera: [0, profile.surfaceY(0, zMid) - 0.09, zMid],
    rearSeatZ: kind === 'car' && end - eye[2] > 1.2 ? Math.min(zRr - 0.12, eye[2] + 0.95) : null,
    interior: {
      section: profile.section,
      stations: [start, ...profile.stations.filter((z) => z > start + 0.002 && z < end - 0.002), end],
      isWindow: (tag, z) => profile.isWindow(tag, z),
      start,
      end,
      floorY: profile.spec.sill + 0.12,
      frontBands: [[-9, dashTop]],
      rearBands: [[-9, 9]],
    },
  };
}
