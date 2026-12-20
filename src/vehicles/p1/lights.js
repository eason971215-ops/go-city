import { add, cross, normalize, scale, sub } from '../svj/geometry.js';
import { FRONT, HEADLIGHT, REAR, REAR_OPEN, WING_CHORD, WING_SPAN, surfaceNormal, surfacePoint } from './body.js';

/**
 * 車燈：
 *   頭燈：車頭角落的迴力鏢形燈殼＋透明燈罩，上緣一道彎的 LED 日行燈、兩顆 LED 投射燈、下緣的方向燈
 *   尾燈：車尾外圍一圈細細的 C 字形 LED（沿著散熱網的上緣和外側），煞車時整圈變亮；下端是方向燈
 *   倒車燈：散熱網下方中間兩顆；第三煞車燈：尾翼後緣（在尾翼群組裡，跟著尾翼升降）
 * 會亮的部分各自用不同的材質（drl、beam、tail、brake、indicatorL/R、reverse），P1Model 每格調整亮度。
 */

/** 沿著車身表面畫一條發光的細條：path = [[z, u], ...]（u＝斷面關鍵點索引） */
function surfaceStrip(builder, key, path, width, lift, samples = 24) {
  const pts = [];
  for (let k = 0; k <= samples; k++) {
    const t = (k / samples) * (path.length - 1);
    const i = Math.min(path.length - 2, Math.floor(t));
    const f = t - i;
    const z = path[i][0] + (path[i + 1][0] - path[i][0]) * f;
    const u = path[i][1] + (path[i + 1][1] - path[i][1]) * f;
    const n = surfaceNormal(z, u);
    pts.push({ p: add(surfacePoint(z, u), scale(n, lift)), n });
  }
  for (let k = 0; k < pts.length - 1; k++) {
    const a = pts[k];
    const b = pts[k + 1];
    const dir = normalize(sub(b.p, a.p));
    const sa = scale(normalize(cross(a.n, dir)), width / 2);
    const sb = scale(normalize(cross(b.n, dir)), width / 2);
    builder.smoothQuad(key, [sub(a.p, sa), sub(b.p, sb), add(b.p, sb), add(a.p, sa)], [a.n, b.n, b.n, a.n], [[0, 0], [1, 0], [1, 1], [0, 1]]);
  }
}

/** 車身表面上一塊曲面（燈罩用）：z 從 z0 到 z1、u 從 u0(z) 到 u1(z)，往外抬高 lift */
function surfacePatch(builder, key, z0, z1, u0, u1, lift, nz = 16, nu = 10) {
  const grid = [];
  for (let a = 0; a <= nz; a++) {
    const row = [];
    const z = z0 + ((z1 - z0) * a) / nz;
    const ua = typeof u0 === 'function' ? u0(z) : u0;
    const ub = typeof u1 === 'function' ? u1(z) : u1;
    for (let b = 0; b <= nu; b++) {
      const u = ua + ((ub - ua) * b) / nu;
      const n = surfaceNormal(z, u);
      row.push({ p: add(surfacePoint(z, u), scale(n, lift)), n });
    }
    grid.push(row);
  }
  for (let a = 0; a < nz; a++) {
    for (let b = 0; b < nu; b++) {
      const q = [grid[a][b], grid[a + 1][b], grid[a + 1][b + 1], grid[a][b + 1]];
      builder.smoothQuad(key, q.map((v) => v.p), q.map((v) => v.n), [[a / nz, b / nu], [(a + 1) / nz, b / nu], [(a + 1) / nz, (b + 1) / nu], [a / nz, (b + 1) / nu]]);
    }
  }
}

/** LED 投射燈：一圈鍍鉻反射杯＋會亮的鏡片，貼在燈殼表面上 */
function projector(builder, z, u, radius) {
  const c = surfacePoint(z, u);
  const n = surfaceNormal(z, u);
  const helper = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = normalize(cross(n, helper));
  const e2 = normalize(cross(n, e1));
  const ring = [];
  const lens = [];
  const segs = 20;
  for (let k = 0; k < segs; k++) {
    const a = (k / segs) * Math.PI * 2;
    const d = add(scale(e1, Math.cos(a)), scale(e2, Math.sin(a)));
    ring.push(add(add(c, scale(d, radius)), scale(n, 0.002)));
    lens.push(add(add(c, scale(d, radius * 0.62)), scale(n, 0.004)));
  }
  for (let k = 0; k < segs; k++) builder.polygon('reflector', [ring[k], ring[(k + 1) % segs], lens[(k + 1) % segs], lens[k]], n);
  builder.polygon('beam', lens, n);
}

/** 在車尾平面上（z 固定）沿著折線畫一條發光細條 */
function rearStrip(builder, key, points, width, z) {
  for (let k = 0; k < points.length - 1; k++) {
    const [ax, ay] = points[k];
    const [bx, by] = points[k + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const l = Math.hypot(dx, dy) || 1;
    const nx = (-dy / l) * (width / 2);
    const ny = (dx / l) * (width / 2);
    builder.polygon(key, [[ax - nx, ay - ny, z], [bx - nx, by - ny, z], [bx + nx, by + ny, z], [ax + nx, ay + ny, z]], [0, 0, 1]);
  }
}

/** 圓角折線：把轉角用二次貝茲曲線磨圓 */
function rounded(points, r = 0.04, steps = 5) {
  const out = [points[0]];
  for (let k = 1; k < points.length - 1; k++) {
    const p = points[k];
    const a = points[k - 1];
    const b = points[k + 1];
    const da = Math.min(r, Math.hypot(p[0] - a[0], p[1] - a[1]) / 2);
    const db = Math.min(r, Math.hypot(b[0] - p[0], b[1] - p[1]) / 2);
    const la = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1;
    const lb = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
    const s = [p[0] - ((p[0] - a[0]) / la) * da, p[1] - ((p[1] - a[1]) / la) * da];
    const e = [p[0] + ((b[0] - p[0]) / lb) * db, p[1] + ((b[1] - p[1]) / lb) * db];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      out.push([(1 - t) ** 2 * s[0] + 2 * (1 - t) * t * p[0] + t * t * e[0], (1 - t) ** 2 * s[1] + 2 * (1 - t) * t * p[1] + t * t * e[1]]);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

/** 尾燈 C 字形的路徑（右邊）：沿著散熱網上緣往外，再沿著外側往下，最後往內彎 */
export const TAIL_PATH = rounded([
  [0.16, REAR_OPEN[1] - 0.022],
  [0.6, REAR_OPEN[1] - 0.022],
  [0.788, REAR_OPEN[1] - 0.03],
  [0.79, 0.5],
  [0.77, REAR_OPEN[0] + 0.035],
  [0.6, REAR_OPEN[0] + 0.03],
], 0.06, 8);

export function buildLights(builder) {
  // ---- 頭燈（右邊做好再鏡射；方向燈左右用不同材質）----
  const [hz0, hz1] = HEADLIGHT;
  const marks = builder.mark();
  // 燈殼的形狀：前端高（u 7.2～9.8）、後端變窄往上收（迴力鏢形）
  const lower = (z) => 7.15 + 0.9 * ((z - hz0) / (hz1 - hz0)) ** 1.6;
  const upper = (z) => 9.85 - 0.25 * ((z - hz0) / (hz1 - hz0));
  surfacePatch(builder, 'lens', hz0 + 0.004, hz1 - 0.006, lower, upper, 0.007, 16, 10);
  // 上緣的 LED 日行燈：一道彎的細條，後端往下勾
  surfaceStrip(builder, 'drl', [[hz0 + 0.02, 9.55], [hz0 + 0.12, 9.62], [hz1 - 0.07, 9.5], [hz1 - 0.025, 9.15], [hz1 - 0.03, 8.55]], 0.009, 0.004, 26);
  // 兩顆 LED 投射燈（近光、遠光）
  projector(builder, hz0 + 0.11, 8.45, 0.032);
  projector(builder, hz0 + 0.2, 8.6, 0.028);
  // 投射燈之間的黑色隔板
  surfaceStrip(builder, 'lampHousing', [[hz0 + 0.155, 7.6], [hz0 + 0.155, 9.3]], 0.012, 0.003, 6);
  builder.mirrorSince(marks);
  // 下緣的方向燈（琥珀色）
  const indStart = builder.group('indicatorR').count;
  surfaceStrip(builder, 'indicatorR', [[hz0 + 0.03, 7.42], [hz0 + 0.14, 7.35], [hz1 - 0.08, 7.55]], 0.008, 0.004, 14);
  builder.mirrorInto('indicatorR', 'indicatorL', indStart);

  // ---- 尾燈：C 字形細條（尾燈材質）＋外側那一段（煞車燈材質，煞車時特別亮）----
  const zt = REAR + 0.009;
  const tailMarks = builder.mark();
  // 燈條後面的黑色燈座
  rearStrip(builder, 'lampHousing', TAIL_PATH, 0.024, zt - 0.003);
  rearStrip(builder, 'tail', TAIL_PATH, 0.01, zt);
  const outer = TAIL_PATH.filter(([x, y]) => x > 0.7 && y > 0.45 && y < REAR_OPEN[1] - 0.05);
  rearStrip(builder, 'brake', outer.map(([x, y]) => [x - 0.014, y]), 0.008, zt + 0.001);
  // 倒車燈（散熱網下方中間兩顆）
  for (const x of [0.25]) {
    builder.box('lampHousing', x - 0.035, 0.345, REAR - 0.03, x + 0.035, 0.375, REAR + 0.004);
    builder.polygon('reverse', [[x - 0.03, 0.35, REAR + 0.006], [x + 0.03, 0.35, REAR + 0.006], [x + 0.03, 0.37, REAR + 0.006], [x - 0.03, 0.37, REAR + 0.006]], [0, 0, 1]);
  }
  builder.mirrorSince(tailMarks);
  // 下端往內彎那一段的方向燈
  const rearInd = builder.group('indicatorR').count;
  const lowerEnd = TAIL_PATH.filter(([x, y]) => y < REAR_OPEN[0] + 0.05);
  rearStrip(builder, 'indicatorR', lowerEnd.map(([x, y]) => [x, y - 0.012]), 0.008, zt + 0.001);
  builder.mirrorInto('indicatorR', 'indicatorL', rearInd);
}

/** 尾翼後緣的第三煞車燈（在尾翼的座標裡：原點＝翼片前緣中間） */
export function buildWingLight(builder) {
  const z = WING_CHORD + 0.0035;
  const w = WING_SPAN * 0.42;
  builder.polygon('brake', [[-w, 0.004, z], [w, 0.004, z], [w, 0.013, z], [-w, 0.013, z]], [0, 0, 1]);
}

export { FRONT };
