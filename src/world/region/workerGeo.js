// [北台灣] 背景執行緒做幾何用的工具：頂點收集器、沿著折線的帶子、虛線（道路、橋、鐵路、隧道都用）

/** 一個網格的頂點和三角形 */
export class Geo {
  constructor(colors = true) {
    this.p = [];
    this.n = [];
    this.uv = [];
    this.c = colors ? [] : null;
    this.idx = [];
    this.count = 0;
  }

  vertex(x, y, z, nx, ny, nz, u, v, color) {
    this.p.push(x, y, z);
    this.n.push(nx, ny, nz);
    this.uv.push(u, v);
    if (this.c) this.c.push(color[0], color[1], color[2]);
    return this.count++;
  }

  /** 四個角 a-b-c-d 繞一圈；f 是希望正面朝向的方向（自動決定繞的方向） */
  quad(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, u0, v0, u1, v1, color, fx, fy, fz) {
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = dx - ax;
    const vy = dy - ay;
    const vz = dz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const flip = nx * fx + ny * fy + nz * fz < 0;
    const len = (Math.hypot(nx, ny, nz) || 1) * (flip ? -1 : 1);
    nx /= len;
    ny /= len;
    nz /= len;
    // 三角形 (a, b, d)、(b, c, d)：正面 = (b - a) × (d - a)；反過來就倒著繞
    const i0 = this.vertex(ax, ay, az, nx, ny, nz, u0, v0, color);
    const i1 = this.vertex(bx, by, bz, nx, ny, nz, u1, v0, color);
    const i2 = this.vertex(cx, cy, cz, nx, ny, nz, u1, v1, color);
    const i3 = this.vertex(dx, dy, dz, nx, ny, nz, u0, v1, color);
    if (flip) this.idx.push(i0, i3, i1, i1, i3, i2);
    else this.idx.push(i0, i1, i3, i1, i2, i3);
  }

  /** 和 GeometryBuilder.addQuad 一樣：從 o 沿 U、V 展開，正面 = U × V */
  quadUV(ox, oy, oz, ux, uy, uz, vx, vy, vz, u0, v0, u1, v1, color) {
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    const i = this.count;
    this.vertex(ox, oy, oz, nx, ny, nz, u0, v0, color);
    this.vertex(ox + ux, oy + uy, oz + uz, nx, ny, nz, u1, v0, color);
    this.vertex(ox + ux + vx, oy + uy + vy, oz + uz + vz, nx, ny, nz, u1, v1, color);
    this.vertex(ox + vx, oy + vy, oz + vz, nx, ny, nz, u0, v1, color);
    this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }

  box(cx, cz, hx, hz, angle, y0, y1, color) {
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const corner = (sx, sz) => [cx + ca * hx * sx - sa * hz * sz, cz + sa * hx * sx + ca * hz * sz];
    const c = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    for (let k = 0; k < 4; k++) {
      const [ax, az] = c[k];
      const [bx, bz] = c[(k + 1) % 4];
      // 從外面看逆時針：底 a → 底 b → 頂 b → 頂 a
      this.quadUV(bx, y0, bz, ax - bx, 0, az - bz, 0, y1 - y0, 0, 0, 0, 1, 1, color);
    }
    this.quadUV(c[0][0], y1, c[0][1], c[3][0] - c[0][0], 0, c[3][1] - c[0][1], c[1][0] - c[0][0], 0, c[1][1] - c[0][1], 0, 0, 1, 1, color);
  }

  get empty() {
    return this.count === 0;
  }

  /** 傳給主執行緒（可轉移的 typed array） */
  pack(transfer) {
    if (this.count === 0) return null;
    const out = {
      position: new Float32Array(this.p),
      normal: new Float32Array(this.n),
      uv: new Float32Array(this.uv),
      color: this.c ? new Float32Array(this.c) : null,
      index: this.count > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx),
    };
    for (const a of [out.position, out.normal, out.uv, out.color, out.index]) if (a) transfer.push(a.buffer);
    return out;
  }
}

/** 檢查車道的工具用（tools/north/headless.mjs）：什麼都不畫，只要碰撞的方塊 */
export class NoGeo extends Geo {
  vertex() {
    return 0;
  }
  quad() {}
  quadUV() {}
  box() {}
}

/** '#rrggbb' → [r, g, b]（0～1） */
export const hex = (s) => [parseInt(s.slice(1, 3), 16) / 255, parseInt(s.slice(3, 5), 16) / 255, parseInt(s.slice(5, 7), 16) / 255];

/** 折線（扁平陣列）每段不超過 step 公尺；extra 跟著內插 */
export function densify(p, step, extra = null) {
  const out = [p[0], p[1]];
  const ex = extra ? [extra[0]] : null;
  for (let k = 2; k < p.length; k += 2) {
    const ax = p[k - 2];
    const az = p[k - 1];
    const bx = p[k];
    const bz = p[k + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
    for (let s = 1; s <= n; s++) {
      out.push(ax + ((bx - ax) * s) / n, az + ((bz - az) * s) / n);
      if (ex) ex.push(extra[k / 2 - 1] + ((extra[k / 2] - extra[k / 2 - 1]) * s) / n);
    }
  }
  return { p: out, extra: ex };
}

/** 每個點的切線、左邊的法線（含轉角加長）、累積距離；t0、t1：頭尾的方向（[x, z]，接著下一條的時候用，轉角才接得起來） */
export function frames(p, t0 = null, t1 = null) {
  const n = p.length / 2;
  const nx = new Float32Array(n);
  const nz = new Float32Array(n);
  const miter = new Float32Array(n);
  const s = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    if (k > 0) s[k] = s[k - 1] + Math.hypot(p[k * 2] - p[k * 2 - 2], p[k * 2 + 1] - p[k * 2 - 1]);
    const a = Math.max(0, k - 1);
    const b = Math.min(n - 1, k + 1);
    let tx = p[b * 2] - p[a * 2];
    let tz = p[b * 2 + 1] - p[a * 2 + 1];
    const end = k === 0 ? t0 : k === n - 1 ? t1 : null;
    if (end) [tx, tz] = end;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    // 左邊 = (tz, -tx)
    nx[k] = tz;
    nz[k] = -tx;
    miter[k] = 1;
    if ((k > 0 && k < n - 1) || end) {
      const q = Math.max(1, k);
      const ux = p[q * 2] - p[q * 2 - 2];
      const uz = p[q * 2 + 1] - p[q * 2 - 1];
      const ul = Math.hypot(ux, uz) || 1;
      const cos = (ux / ul) * tx + (uz / ul) * tz;
      miter[k] = Math.min(2.5, 1 / Math.max(0.4, cos));
    }
  }
  return { n, nx, nz, miter, s };
}

/**
 * 沿著折線的帶子：offset 是往左偏多少（負的往右），half 是半寬（兩個都可以每一點不一樣：給陣列）。
 * height(k, x, z) 回傳那一點的高度（null：這裡不畫，斷開）。segments（選用）收集每一段的範圍（給橋面碰撞用）。
 */
export function strip(geo, p, f, offsets, halves, height, color, uvScale = 6, k0 = 0, k1 = f.n - 1) {
  if (geo instanceof NoGeo) return;
  let prevL = -1;
  let prevR = -1;
  for (let k = k0; k <= k1; k++) {
    const m = f.miter[k];
    const offset = typeof offsets === 'number' ? offsets : offsets[k];
    const half = typeof halves === 'number' ? halves : halves[k];
    const lx = p[k * 2] + f.nx[k] * (offset + half) * m;
    const lz = p[k * 2 + 1] + f.nz[k] * (offset + half) * m;
    const rx = p[k * 2] + f.nx[k] * (offset - half) * m;
    const rz = p[k * 2 + 1] + f.nz[k] * (offset - half) * m;
    const v = f.s[k] / uvScale;
    const hl = height(k, lx, lz);
    const hr = height(k, rx, rz);
    if (hl === null || hr === null) {
      prevL = -1;
      continue;
    }
    const L = geo.vertex(lx, hl, lz, 0, 1, 0, 0, v, color);
    const R = geo.vertex(rx, hr, rz, 0, 1, 0, (half * 2) / uvScale, v, color);
    if (prevL >= 0) geo.idx.push(prevL, prevR, L, prevR, R, L);
    prevL = L;
    prevR = R;
  }
}

/** 虛線：每 period 公尺畫 dash 公尺 */
export function dashed(geo, p, f, offset, half, height, color, dash, period) {
  if (geo instanceof NoGeo) return;
  // 找出每一段虛線包含哪些點：在折線上切出 [s, s + dash] 的子折線（用內插補端點）
  const total = f.s[f.n - 1];
  for (let s0 = period * 0.3; s0 + dash <= total; s0 += period) {
    const s1 = s0 + dash;
    const sub = [];
    const subH = [];
    let k = 0;
    while (k < f.n - 1 && f.s[k + 1] < s0) k++;
    const at = (s) => {
      let q = k;
      while (q < f.n - 1 && f.s[q + 1] < s) q++;
      const t = f.s[q + 1] > f.s[q] ? (s - f.s[q]) / (f.s[q + 1] - f.s[q]) : 0;
      return [q, t];
    };
    const [q0, t0] = at(s0);
    const [q1, t1] = at(s1);
    const push = (q, t) => {
      const x = p[q * 2] + (p[q * 2 + 2] - p[q * 2]) * t;
      const z = p[q * 2 + 1] + (p[q * 2 + 3] - p[q * 2 + 1]) * t;
      sub.push(x, z);
      subH.push([q, t]);
    };
    push(q0, t0);
    for (let q = q0 + 1; q <= q1; q++) push(q, 0);
    push(q1, t1);
    if (sub.length < 4) continue;
    const sf = frames(sub);
    strip(geo, sub, sf, offset, half, (kk, x, z) => height(subH[kk], x, z), color);
  }
}
