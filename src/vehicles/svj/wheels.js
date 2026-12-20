import { Group, Mesh } from 'three';
import { MeshBuilder, normalize, sub, cross, dot, scale, add } from './geometry.js';

/**
 * 車輪：鍛造 Y 字輻條輪圈、輪胎（胎面花紋＋胎壁上的規格文字）、碳陶瓷打孔煞車碟、卡鉗。
 * 車輪座標：x 是輪軸（+x＝外側），y 往上，z 往車尾；原點在車輪中心。
 * 輪胎、輪圈、煞車碟會跟著轉（spinner），卡鉗固定在轉向節上不會轉。
 */

/** 繞 x 軸的車床曲面：profile = [[r, x], ...]；uv 模式 'across'（u 沿著斷面、v 繞一圈）或 'around'（u 繞一圈、v 沿著斷面） */
function lathe(builder, key, profile, segments, { uvMode = 'across', inward = false, vRange = [0, 1], flipU = false } = {}) {
  const n = profile.length;
  // 斷面每一點的法線（在 r-x 平面上）
  const normals2 = profile.map((p, k) => {
    const a = profile[Math.max(0, k - 1)];
    const b = profile[Math.min(n - 1, k + 1)];
    const dr = b[0] - a[0];
    const dx = b[1] - a[1];
    const l = Math.hypot(dr, dx) || 1;
    // 斷面沿著 x 增加時，往外（r 增加）的方向是 (dx, -dr) 轉成 (r, x)
    let nr = dx / l;
    let nx = -dr / l;
    if (inward) {
      nr = -nr;
      nx = -nx;
    }
    return [nr, nx];
  });
  let total = 0;
  const along = [0];
  for (let k = 1; k < n; k++) {
    total += Math.hypot(profile[k][0] - profile[k - 1][0], profile[k][1] - profile[k - 1][1]);
    along.push(total);
  }
  const g = builder.group(key);
  const base = g.count;
  for (let s = 0; s <= segments; s++) {
    const a = (s / segments) * Math.PI * 2;
    const c = Math.cos(a);
    const si = Math.sin(a);
    for (let k = 0; k < n; k++) {
      const [r, x] = profile[k];
      const [nr, nx] = normals2[k];
      const t = total > 0 ? along[k] / total : 0;
      const v = vRange[0] + (vRange[1] - vRange[0]) * t;
      const u = flipU ? 1 - s / segments : s / segments;
      g.vertex([x, r * c, r * si], [nx, nr * c, nr * si], uvMode === 'across' ? [t, s / segments] : [u, v]);
    }
  }
  for (let s = 0; s < segments; s++) {
    for (let k = 0; k < n - 1; k++) {
      const a = base + s * n + k;
      const b = base + (s + 1) * n + k;
      // 法線＝角度方向 × 斷面方向（和上面算的法線同一邊）
      if (!inward) g.indices.push(a, b, a + 1, b, b + 1, a + 1);
      else g.indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
}

/** 平的圓環（垂直於 x 軸），face = +1 朝外側、-1 朝內側 */
function annulus(builder, key, x, r0, r1, segments, face, { v0 = 0, v1 = 1 } = {}) {
  const g = builder.group(key);
  const base = g.count;
  for (let s = 0; s <= segments; s++) {
    const a = (s / segments) * Math.PI * 2;
    const c = Math.cos(a);
    const si = Math.sin(a);
    g.vertex([x, r0 * c, r0 * si], [face, 0, 0], [s / segments, v0]);
    g.vertex([x, r1 * c, r1 * si], [face, 0, 0], [s / segments, v1]);
  }
  for (let s = 0; s < segments; s++) {
    const a = base + s * 2;
    const b = a + 2;
    // 從 +x 看過去逆時針
    if (face > 0) g.indices.push(a, a + 1, b, a + 1, b + 1, b);
    else g.indices.push(a, b, a + 1, a + 1, b, b + 1);
  }
}

/** 八個角的實心塊（每個面平的）：corners = 下面四個、上面四個（同樣順序） */
function prism(builder, key, corners) {
  const center = corners.reduce((s, p) => add(s, p), [0, 0, 0]).map((v) => v / 8);
  const faces = [
    [0, 1, 2, 3],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ];
  for (const f of faces) {
    const pts = f.map((k) => corners[k]);
    const fc = pts.reduce((s, p) => add(s, p), [0, 0, 0]).map((v) => v / 4);
    builder.polygon(key, pts, sub(fc, center));
  }
}

/** 圓周上的一點：x、半徑 r、角度 a（0＝正上方，π/2＝車尾方向） */
const polar = (x, r, a) => [x, r * Math.cos(a), r * Math.sin(a)];

/**
 * 建立一種尺寸的車輪幾何（前輪、後輪各一次）。
 * 回傳 { spin: Map(材質→幾何), fixed: Map(材質→幾何) }
 */
export function buildWheelGeometry({ radius: R, width: W, rimRadius: RR, discRadius: DR, front }) {
  const spin = new MeshBuilder();
  const fixed = new MeshBuilder();
  const hw = W / 2;
  const SEG = 72;

  // ---- 輪胎 ----
  const shoulder = 0.028;
  const tread = [];
  for (let k = 0; k <= 8; k++) {
    const t = k / 8;
    const x = -hw + shoulder + (W - 2 * shoulder) * t;
    tread.push([R - 0.004 * (2 * t - 1) ** 2, x]); // 胎面中間稍微鼓起
  }
  lathe(spin, 'tire', tread, SEG, { uvMode: 'across' });
  const side = (dir) => {
    // 胎肩圓角＋胎壁（稍微鼓出來），dir = +1 外側、-1 內側
    const pts = [];
    for (let k = 0; k <= 5; k++) {
      const a = (k / 5) * (Math.PI / 2);
      pts.push([R - shoulder + Math.cos(a) * shoulder - 0.004, dir * (hw - shoulder + Math.sin(a) * shoulder)]);
    }
    const flank = R - shoulder - RR - 0.012;
    for (let k = 1; k <= 6; k++) {
      const t = k / 6;
      pts.push([R - shoulder - flank * t, dir * (hw + 0.006 * Math.sin(Math.PI * t))]);
    }
    pts.push([RR + 0.006, dir * (hw - 0.004)]);
    return dir > 0 ? pts : pts.reverse();
  };
  // 外側胎壁（有文字）：從胎肩往下到輪圈；文字的上緣朝外、從右側看是由左往右讀
  lathe(spin, front ? 'sidewallFront' : 'sidewall', side(1), SEG, { uvMode: 'around', vRange: [1, 0], flipU: true });
  lathe(spin, 'tire', side(-1), SEG, { uvMode: 'across' });

  // ---- 輪圈 ----
  const lipX = hw - 0.012;
  // 外緣的拋光圈（輪緣）
  lathe(spin, 'rimLip', [[RR + 0.016, lipX], [RR + 0.01, lipX + 0.012], [RR - 0.004, lipX + 0.012], [RR - 0.022, lipX + 0.004]], SEG, { uvMode: 'across' });
  // 輪圈筒身（從外面透過輻條看到的內側）
  lathe(spin, 'rim', [[RR - 0.022, lipX + 0.004], [RR - 0.03, lipX - 0.02], [RR - 0.03, -hw + 0.03], [RR - 0.01, -hw + 0.01]], SEG, { uvMode: 'across' });
  // 輻條：5 組 Y 字形（每組一根主幹分成兩支），從中心往外凹進去再往前到輪緣（凹面輪圈）
  const hubX = hw - 0.085;
  const hubR = 0.072;
  const forkR = 0.135;
  const rimR = RR - 0.026;
  const spokeX = (r) => hubX + (lipX - 0.006 - hubX) * Math.pow(Math.max(0, (r - hubR) / (rimR - hubR)), 0.7);
  const depth = 0.028;
  for (let s = 0; s < 5; s++) {
    const a0 = (s / 5) * Math.PI * 2;
    const arm = (ra, aa, rb, ab, wa, wb) => {
      const pa = polar(spokeX(ra), ra, aa);
      const pb = polar(spokeX(rb), rb, ab);
      const ta = [0, -Math.sin(aa), Math.cos(aa)]; // 圓周方向（輻條寬度方向）
      const tb = [0, -Math.sin(ab), Math.cos(ab)];
      const front = [1, 0, 0];
      const c = (p, t, w, d) => add(add(p, scale(t, w / 2)), scale(front, d));
      prism(spin, 'rim', [
        c(pa, ta, -wa, -depth), c(pa, ta, wa, -depth), c(pb, tb, wb, -depth), c(pb, tb, -wb, -depth),
        c(pa, ta, -wa * 0.82, 0), c(pa, ta, wa * 0.82, 0), c(pb, tb, wb * 0.82, 0), c(pb, tb, -wb * 0.82, 0),
      ]);
    };
    arm(hubR - 0.004, a0, forkR, a0, 0.05, 0.046);
    arm(forkR - 0.01, a0, rimR, a0 - 0.2, 0.03, 0.026);
    arm(forkR - 0.01, a0, rimR, a0 + 0.2, 0.03, 0.026);
  }
  // 中心：輪轂、5 顆螺帽、中心蓋（原創的盾形標誌）
  lathe(spin, 'rim', [[0.02, hubX + 0.018], [hubR, hubX + 0.018], [hubR + 0.004, hubX - 0.01]], SEG / 2, { uvMode: 'across', inward: true });
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2 + Math.PI / 5;
    const [, y, z] = polar(0, 0.05, a);
    const nut = [];
    for (let h = 0; h < 6; h++) {
      const b = (h / 6) * Math.PI * 2;
      nut.push([y + Math.cos(b) * 0.011, z + Math.sin(b) * 0.011]);
    }
    const x0 = hubX + 0.018;
    const x1 = hubX + 0.034;
    for (let h = 0; h < 6; h++) {
      const p = nut[h];
      const q = nut[(h + 1) % 6];
      spin.polygon('chrome', [[x0, p[0], p[1]], [x0, q[0], q[1]], [x1, q[0], q[1]], [x1, p[0], p[1]]], [0, (p[0] + q[0]) / 2 - y, (p[1] + q[1]) / 2 - z]);
    }
    spin.polygon('chrome', nut.map(([py, pz]) => [x1, py, pz]), [1, 0, 0]);
  }
  // 中心蓋：圓形，貼上標誌
  const capX = hubX + 0.03;
  const capR = 0.03;
  const cap = [];
  const capUv = [];
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    cap.push([capX, Math.cos(a) * capR, Math.sin(a) * capR]);
    capUv.push([0.5 - Math.sin(a) * 0.5, 0.5 + Math.cos(a) * 0.5]);
  }
  spin.polygon('emblem', cap, [1, 0, 0], { uvs: capUv });
  annulus(spin, 'gloss', capX - 0.0005, capR - 0.001, capR + 0.004, 24, 1);

  // ---- 煞車碟（打孔碳陶瓷）＋碟盤中間的鋁合金帽 ----
  const discX = front ? -0.02 : -0.03;
  const discT = front ? 0.038 : 0.034;
  const discIn = DR - 0.075;
  annulus(spin, 'disc', discX + discT / 2, discIn, DR, SEG, 1, { v0: 1, v1: 0 });
  annulus(spin, 'disc', discX - discT / 2, discIn, DR, SEG, -1, { v0: 1, v1: 0 });
  lathe(spin, 'satin', [[DR, discX - discT / 2], [DR, discX + discT / 2]], SEG, { uvMode: 'across' });
  lathe(spin, 'aluminium', [[discIn + 0.002, discX + discT / 2], [discIn - 0.008, discX + discT / 2 + 0.012], [0.1, hubX - 0.004]], SEG / 2, { uvMode: 'across' });

  // ---- 卡鉗（固定，不跟著轉）：跨在煞車碟外緣，上後方 ----
  const ca = Math.PI / 2 - 0.55; // 卡鉗中心角度（0＝正上方、π/2＝車尾方向）
  const span = front ? 0.5 : 0.42;
  const r0 = DR - 0.062;
  const r1 = DR + 0.02;
  const x0 = discX - discT / 2 - 0.03;
  const x1 = discX + discT / 2 + 0.028;
  const n = 12;
  const outerPts = [];
  for (let k = 0; k <= n; k++) {
    const a = ca - span / 2 + (span * k) / n;
    // 兩端收圓：越靠近端點越窄
    const e = Math.sin((Math.PI * k) / n) ** 0.35;
    outerPts.push({ a, rin: r0 + (1 - e) * 0.02, rout: r1 - (1 - e) * 0.012, xo: x1 - (1 - e) * 0.006 });
  }
  for (let k = 0; k < n; k++) {
    const p = outerPts[k];
    const q = outerPts[k + 1];
    // 外側面（朝 +x）
    fixed.polygon('caliper', [polar(p.xo, p.rin, p.a), polar(q.xo, q.rin, q.a), polar(q.xo, q.rout, q.a), polar(p.xo, p.rout, p.a)], [1, 0, 0]);
    // 外圈（朝外）
    const mid = (p.a + q.a) / 2;
    fixed.polygon('caliper', [polar(p.xo, p.rout, p.a), polar(q.xo, q.rout, q.a), polar(x0, q.rout, q.a), polar(x0, p.rout, p.a)], [0, Math.cos(mid), Math.sin(mid)]);
    // 內圈（朝輪軸，只有碟盤外面的部分看得到）
    fixed.polygon('caliper', [polar(p.xo, p.rin, p.a), polar(q.xo, q.rin, q.a), polar(x1 - 0.03, q.rin, q.a), polar(x1 - 0.03, p.rin, p.a)], [0, -Math.cos(mid), -Math.sin(mid)]);
    // 內側面
    fixed.polygon('caliper', [polar(x0, p.rin + 0.03, p.a), polar(x0, q.rin + 0.03, q.a), polar(x0, q.rout, q.a), polar(x0, p.rout, p.a)], [-1, 0, 0]);
  }
  // 兩端
  for (const [p, dir] of [[outerPts[0], -1], [outerPts[n], 1]]) {
    fixed.polygon('caliper', [polar(p.xo, p.rin, p.a), polar(p.xo, p.rout, p.a), polar(x0, p.rout, p.a), polar(x0, p.rin + 0.03, p.a)], [0, -Math.sin(p.a) * dir, Math.cos(p.a) * dir]);
  }
  // 卡鉗上的黑色字樣條（原創，沒有品牌）
  const la = ca;
  const lr = (r0 + r1) / 2 + 0.006;
  const labelH = 0.012;
  const labelSpan = span * 0.55;
  fixed.polygon('gloss', [polar(x1 + 0.0015, lr - labelH, la - labelSpan / 2), polar(x1 + 0.0015, lr - labelH, la + labelSpan / 2), polar(x1 + 0.0015, lr + labelH, la + labelSpan / 2), polar(x1 + 0.0015, lr + labelH, la - labelSpan / 2)], [1, 0, 0]);

  return { spin: spin.build(), fixed: fixed.build() };
}

/**
 * 建立一個車輪的物件結構：carrier（轉向節：位置、轉向、外傾角）→ mirror（左輪鏡射）→ 卡鉗＋spinner（會轉的部分）
 */
export function createWheel(geometry, materials, { x, y, z, left }) {
  const carrier = new Group();
  carrier.position.set(x, y, z);
  const mirror = new Group();
  if (left) mirror.scale.x = -1;
  carrier.add(mirror);
  const spinner = new Group();
  mirror.add(spinner);
  const meshes = [];
  for (const [key, geo] of geometry.spin) {
    const mesh = new Mesh(geo, materials[key]);
    mesh.castShadow = key === 'tire' || key === 'rim';
    mesh.receiveShadow = true;
    spinner.add(mesh);
    meshes.push(mesh);
  }
  for (const [key, geo] of geometry.fixed) {
    const mesh = new Mesh(geo, materials[key]);
    mesh.receiveShadow = true;
    mirror.add(mesh);
    meshes.push(mesh);
  }
  return { carrier, mirror, spinner, meshes, radius: y };
}

export { dot, cross, normalize };
// [P1 超跑] 車床曲面、圓環、實心塊這幾個小工具也給 V8 油電超跑的車輪用（src/vehicles/p1/wheels.js）
export { lathe, annulus, prism, polar };
