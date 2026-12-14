import { add, cross, normalize, scale, sub } from './geometry.js';
import { HEADLIGHT, REAR, W, surfaceNormal, surfacePoint } from './body.js';

/**
 * 車燈：頭燈（燈殼＋透明燈罩＋Y 字形日行燈＋兩顆投射燈）、尾燈（Y 字形）、方向燈、倒車燈、第三煞車燈。
 * 會亮的部分各自用不同的材質（drl、beam、tail、brake、indicatorL/R、reverse），SvjModel 每格調整亮度。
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
    const p = surfacePoint(z, u);
    const n = surfaceNormal(z, u);
    pts.push({ p: add(p, scale(n, lift)), n });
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

/** 車身表面上一塊曲面（燈罩用）：z 從 z0 到 z1、u 從 u0 到 u1，往外抬高 lift */
function surfacePatch(builder, key, z0, z1, u0, u1, lift, nz = 16, nu = 10) {
  const grid = [];
  for (let a = 0; a <= nz; a++) {
    const row = [];
    const z = z0 + ((z1 - z0) * a) / nz;
    for (let b = 0; b <= nu; b++) {
      const u = u0 + ((u1 - u0) * b) / nu;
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

/** 投射燈：一圈鍍鉻反射杯＋會亮的鏡片，貼在燈殼表面上 */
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
    lens.push(add(add(c, scale(d, radius * 0.66)), scale(n, 0.004)));
  }
  for (let k = 0; k < segs; k++) {
    const a = ring[k];
    const b = ring[(k + 1) % segs];
    const cc = lens[(k + 1) % segs];
    const d = lens[k];
    builder.polygon('reflector', [a, b, cc, d], n);
  }
  builder.polygon('beam', lens, n);
}

export function buildLights(builder) {
  // ======== 頭燈（右邊做好再鏡射到左邊） ========
  const m0 = builder.mark();
  const [z0, z1] = HEADLIGHT;
  surfacePatch(builder, 'lens', z0 + 0.002, z1 - 0.002, 7.05, 9.95, 0.004, 18, 12);
  // 日行燈：側躺的 Y 字（前端合在一起，往後分成上下兩條）＋往前的一小段
  surfaceStrip(builder, 'drl', [[z0 + 0.012, 8.55], [-2.405, 8.55]], 0.007, 0.0016, 3);
  surfaceStrip(builder, 'drl', [[-2.405, 8.55], [-2.3, 9.25], [-2.16, 9.55], [-2.055, 9.62]], 0.007, 0.0016, 20);
  surfaceStrip(builder, 'drl', [[-2.405, 8.55], [-2.32, 7.75], [-2.2, 7.42], [-2.09, 7.38]], 0.007, 0.0016, 20);
  // 兩顆投射燈（近光、遠光）
  projector(builder, -2.255, 8.55, 0.024);
  projector(builder, -2.155, 8.62, 0.022);
  builder.mirrorSince(m0);
  // 方向燈（琥珀色，左右分開）：日行燈下緣旁邊的一條
  const mi = builder.group('indicatorR').count;
  surfaceStrip(builder, 'indicatorR', [[-2.37, 8.1], [-2.28, 7.62], [-2.14, 7.5]], 0.006, 0.0018, 14);

  // ======== 尾燈 ========
  const m1 = builder.mark();
  const wr = W(REAR);
  const zf = REAR + 0.004; // 尾燈框後面的平面
  const bar = (key, a, b, thick = 0.012, height = 0.008) => builder.beam(key, [a[0], a[1], zf + height / 2], [b[0], b[1], zf + height / 2], thick, height, [0, 0, 1]);
  // Y 字形：上面一條橫的、下面一條斜的、中間一條把兩條連起來
  bar('tail', [0.56, 0.77], [wr - 0.03, 0.77]);
  bar('tail', [0.6, 0.735], [0.9, 0.615]);
  bar('tail', [0.7, 0.77], [0.76, 0.672]);
  // 煞車燈：Y 字裡面的兩條（踩煞車才亮）
  bar('brake', [0.62, 0.755], [0.9, 0.755], 0.008, 0.006);
  bar('brake', [0.64, 0.722], [0.88, 0.632], 0.008, 0.006);
  // 倒車燈（白）：碳纖維條上
  bar('reverse', [0.42, 0.388], [0.58, 0.388], 0.016, 0.006);
  builder.mirrorSince(m1);
  // 後方向燈：外側直的一條
  builder.beam('indicatorR', [wr - 0.018, 0.635, zf + 0.004], [wr - 0.018, 0.755, zf + 0.004], 0.014, 0.008, [0, 0, 1]);
  builder.mirrorInto('indicatorR', 'indicatorL', mi);
  // 第三煞車燈：車尾上方中間
  builder.beam('brake', [-0.24, 0.84, REAR + 0.006], [0.24, 0.84, REAR + 0.006], 0.01, 0.006, [0, 0, 1]);
}
