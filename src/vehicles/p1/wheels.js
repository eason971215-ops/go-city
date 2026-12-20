import { MeshBuilder, add, scale } from '../svj/geometry.js';
import { annulus, lathe, polar, prism } from '../svj/wheels.js';

/**
 * V8 油電超跑的車輪：10 支細輻條的鍛造輪圈（深灰色）、半熱熔胎（胎壁有尺寸文字）、
 * 碳陶瓷打孔煞車碟、橘色的大卡鉗（前 6 活塞、後 4 活塞的造型）。
 * 座標和 V12 超跑的車輪一樣：x 是輪軸（+x＝外側），y 往上，z 往車尾；原點在車輪中心。
 * 回傳 { spin, fixed }（材質→幾何），用 svj/wheels.js 的 createWheel 組起來。
 */
export function buildP1WheelGeometry({ radius: R, width: W, rimRadius: RR, discRadius: DR, front }) {
  const spin = new MeshBuilder();
  const fixed = new MeshBuilder();
  const hw = W / 2;
  const SEG = 72;

  // ---- 輪胎 ----
  const shoulder = 0.026;
  const tread = [];
  for (let k = 0; k <= 8; k++) {
    const t = k / 8;
    tread.push([R - 0.003 * (2 * t - 1) ** 2, -hw + shoulder + (W - 2 * shoulder) * t]);
  }
  lathe(spin, 'tire', tread, SEG, { uvMode: 'across' });
  const side = (dir) => {
    const pts = [];
    for (let k = 0; k <= 5; k++) {
      const a = (k / 5) * (Math.PI / 2);
      pts.push([R - shoulder + Math.cos(a) * shoulder - 0.004, dir * (hw - shoulder + Math.sin(a) * shoulder)]);
    }
    const flank = R - shoulder - RR - 0.012;
    for (let k = 1; k <= 6; k++) {
      const t = k / 6;
      pts.push([R - shoulder - flank * t, dir * (hw + 0.005 * Math.sin(Math.PI * t))]);
    }
    pts.push([RR + 0.006, dir * (hw - 0.004)]);
    return dir > 0 ? pts : pts.reverse();
  };
  lathe(spin, front ? 'sidewallFront' : 'sidewall', side(1), SEG, { uvMode: 'around', vRange: [1, 0], flipU: true });
  lathe(spin, 'tire', side(-1), SEG, { uvMode: 'across' });

  // ---- 輪圈：外緣（深灰金屬）、筒身 ----
  const lipX = hw - 0.012;
  lathe(spin, 'rimEdge', [[RR + 0.014, lipX], [RR + 0.009, lipX + 0.011], [RR - 0.004, lipX + 0.011], [RR - 0.02, lipX + 0.003]], SEG, { uvMode: 'across' });
  lathe(spin, 'rim', [[RR - 0.02, lipX + 0.003], [RR - 0.028, lipX - 0.02], [RR - 0.028, -hw + 0.03], [RR - 0.01, -hw + 0.01]], SEG, { uvMode: 'across' });

  // ---- 10 支細輻條：從中心往外凹進去再往前到輪緣（凹面輪圈），每支外端稍微往前掃 ----
  const hubX = hw - 0.075;
  const hubR = 0.068;
  const rimR = RR - 0.024;
  const spokeX = (r) => hubX + (lipX - 0.006 - hubX) * Math.pow(Math.max(0, (r - hubR) / (rimR - hubR)), 0.65);
  const depth = 0.024;
  const spokes = 10;
  for (let s = 0; s < spokes; s++) {
    const a0 = (s / spokes) * Math.PI * 2;
    // 每支輻條分兩段：內段直、外段往旋轉方向稍微彎（看起來像渦輪葉片）
    const seg = (ra, aa, rb, ab, wa, wb) => {
      const pa = polar(spokeX(ra), ra, aa);
      const pb = polar(spokeX(rb), rb, ab);
      const ta = [0, -Math.sin(aa), Math.cos(aa)];
      const tb = [0, -Math.sin(ab), Math.cos(ab)];
      const out = [1, 0, 0];
      const c = (p, t, w, d) => add(add(p, scale(t, w / 2)), scale(out, d));
      prism(spin, 'rim', [
        c(pa, ta, -wa, -depth), c(pa, ta, wa, -depth), c(pb, tb, wb, -depth), c(pb, tb, -wb, -depth),
        c(pa, ta, -wa * 0.78, 0), c(pa, ta, wa * 0.78, 0), c(pb, tb, wb * 0.78, 0), c(pb, tb, -wb * 0.78, 0),
      ]);
    };
    const mid = hubR + (rimR - hubR) * 0.45;
    seg(hubR - 0.004, a0, mid, a0 + 0.02, 0.026, 0.022);
    seg(mid - 0.004, a0 + 0.02, rimR, a0 + 0.09, 0.022, 0.024);
  }
  // 中心：輪轂、5 顆螺帽、中心蓋（原創標誌）
  lathe(spin, 'rim', [[0.02, hubX + 0.016], [hubR, hubX + 0.016], [hubR + 0.004, hubX - 0.01]], SEG / 2, { uvMode: 'across', inward: true });
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + Math.PI / 5;
    const [, y, z] = polar(0, 0.048, a);
    const nut = [];
    for (let h = 0; h < 6; h++) {
      const b = (h / 6) * Math.PI * 2;
      nut.push([y + Math.cos(b) * 0.0105, z + Math.sin(b) * 0.0105]);
    }
    const x0 = hubX + 0.016;
    const x1 = hubX + 0.031;
    for (let h = 0; h < 6; h++) {
      const p = nut[h];
      const q = nut[(h + 1) % 6];
      spin.polygon('rimEdge', [[x0, p[0], p[1]], [x0, q[0], q[1]], [x1, q[0], q[1]], [x1, p[0], p[1]]], [0, (p[0] + q[0]) / 2 - y, (p[1] + q[1]) / 2 - z]);
    }
    spin.polygon('rimEdge', nut.map(([py, pz]) => [x1, py, pz]), [1, 0, 0]);
  }
  const capX = hubX + 0.028;
  const capR = 0.029;
  const cap = [];
  const capUv = [];
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    cap.push([capX, Math.cos(a) * capR, Math.sin(a) * capR]);
    capUv.push([0.5 - Math.sin(a) * 0.5, 0.5 + Math.cos(a) * 0.5]);
  }
  spin.polygon('emblem', cap, [1, 0, 0], { uvs: capUv });
  annulus(spin, 'gloss', capX - 0.0005, capR - 0.001, capR + 0.004, 24, 1);

  // ---- 煞車碟（打孔碳陶瓷）＋鋁合金帽 ----
  const discX = front ? -0.018 : -0.028;
  const discT = front ? 0.036 : 0.032;
  const discIn = DR - 0.07;
  annulus(spin, 'disc', discX + discT / 2, discIn, DR, SEG, 1, { v0: 1, v1: 0 });
  annulus(spin, 'disc', discX - discT / 2, discIn, DR, SEG, -1, { v0: 1, v1: 0 });
  lathe(spin, 'satin', [[DR, discX - discT / 2], [DR, discX + discT / 2]], SEG, { uvMode: 'across' });
  lathe(spin, 'aluminium', [[discIn + 0.002, discX + discT / 2], [discIn - 0.008, discX + discT / 2 + 0.012], [0.1, hubX - 0.004]], SEG / 2, { uvMode: 'across' });

  // ---- 卡鉗（固定，不跟著轉）：跨在煞車碟外緣的後上方 ----
  const ca = Math.PI / 2 - 0.6;
  const span = front ? 0.56 : 0.46;
  const r0 = DR - 0.06;
  const r1 = DR + 0.022;
  const x0 = discX - discT / 2 - 0.03;
  const x1 = discX + discT / 2 + 0.03;
  const n = 12;
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const a = ca - span / 2 + (span * k) / n;
    const e = Math.sin((Math.PI * k) / n) ** 0.35;
    pts.push({ a, rin: r0 + (1 - e) * 0.02, rout: r1 - (1 - e) * 0.012, xo: x1 - (1 - e) * 0.006 });
  }
  for (let k = 0; k < n; k++) {
    const p = pts[k];
    const q = pts[k + 1];
    const mid = (p.a + q.a) / 2;
    fixed.polygon('caliper', [polar(p.xo, p.rin, p.a), polar(q.xo, q.rin, q.a), polar(q.xo, q.rout, q.a), polar(p.xo, p.rout, p.a)], [1, 0, 0]);
    fixed.polygon('caliper', [polar(p.xo, p.rout, p.a), polar(q.xo, q.rout, q.a), polar(x0, q.rout, q.a), polar(x0, p.rout, p.a)], [0, Math.cos(mid), Math.sin(mid)]);
    fixed.polygon('caliper', [polar(p.xo, p.rin, p.a), polar(q.xo, q.rin, q.a), polar(x1 - 0.03, q.rin, q.a), polar(x1 - 0.03, p.rin, p.a)], [0, -Math.cos(mid), -Math.sin(mid)]);
    fixed.polygon('caliper', [polar(x0, p.rin + 0.03, p.a), polar(x0, q.rin + 0.03, q.a), polar(x0, q.rout, q.a), polar(x0, p.rout, p.a)], [-1, 0, 0]);
  }
  for (const [p, dir] of [[pts[0], -1], [pts[n], 1]]) {
    fixed.polygon('caliper', [polar(p.xo, p.rin, p.a), polar(p.xo, p.rout, p.a), polar(x0, p.rout, p.a), polar(x0, p.rin + 0.03, p.a)], [0, -Math.sin(p.a) * dir, Math.cos(p.a) * dir]);
  }
  // 卡鉗外側的兩條散熱溝（黑色），沒有任何品牌字樣
  for (const off of [-0.012, 0.012]) {
    const lr = (r0 + r1) / 2 + off;
    const half = span * 0.32;
    fixed.polygon('gloss', [polar(x1 + 0.0015, lr - 0.003, ca - half), polar(x1 + 0.0015, lr - 0.003, ca + half), polar(x1 + 0.0015, lr + 0.003, ca + half), polar(x1 + 0.0015, lr + 0.003, ca - half)], [1, 0, 0]);
  }
  return { spin: spin.build(), fixed: fixed.build() };
}
