// [北台灣導航] 解開導航的路網檔（nav.bin；格式見 tools/north/nav.mjs）：背景執行緒（navWorker.js）和工具（tools/north/drivable.mjs）共用。
const UNIT = 0.5;
const CELL = 200; // 找最近的路用的格子（公尺）

/** 每一段路能不能開（tools/north/drivable.mjs 算的，一段一個數字） */
export const NAV_DRIVE = {
  noForward: 1, // NPC、自動駕駛不能照 a → b 的方向開（沒有名字的服務道路、有東西擋住…）
  noBack: 2, // 不能照 b → a 的方向開
  wall: 4, // 有房子擋在路上，誰都過不去
};

export function decodeNav(bytes) {
  const head = new DataView(bytes.buffer, bytes.byteOffset, 20);
  if (head.getUint32(0, true) !== 0x3156414e) throw new Error('導航路網的格式不對');
  const N = head.getUint32(4, true);
  const E = head.getUint32(8, true);
  const P = head.getUint32(12, true);
  const T = head.getUint32(16, true);
  const names = bytes.slice(20, 20 + T); // 路名（JSON 文字）：用到才解開
  let o = 20 + T;
  const varint = () => {
    let v = 0;
    let scale = 1;
    for (;;) {
      const b = bytes[o++];
      v += (b & 127) * scale;
      if (b < 128) return v;
      scale *= 128;
    }
  };
  const signed = () => {
    const v = varint();
    return v % 2 ? -(v + 1) / 2 : v / 2;
  };
  const nx = new Float32Array(N);
  const nz = new Float32Array(N);
  let x = 0;
  let z = 0;
  for (let k = 0; k < N; k++) {
    x += signed();
    z += signed();
    nx[k] = x * UNIT;
    nz[k] = z * UNIT;
  }
  const ea = new Int32Array(E);
  const eb = new Int32Array(E);
  const len = new Float32Array(E);
  const info = new Uint8Array(E);
  const name = new Uint16Array(E);
  const start = new Int32Array(E + 1); // 每一段的第一個點（點包含兩頭的路口）
  const px = new Float32Array(P);
  const pz = new Float32Array(P);
  const dir = new Float32Array(E * 4); // 每一段兩頭的方向（a → b）：離開 a 時、開到 b 時（看是不是迴轉）
  const degree = new Int32Array(N + 1);
  let a = 0;
  let q = 0;
  for (let e = 0; e < E; e++) {
    a += varint();
    const b = a + signed();
    ea[e] = a;
    eb[e] = b;
    info[e] = bytes[o++];
    name[e] = varint();
    const n = varint();
    start[e] = q;
    px[q] = nx[a];
    pz[q++] = nz[a];
    x = Math.round(nx[a] / UNIT);
    z = Math.round(nz[a] / UNIT);
    let s = 0;
    for (let k = 0; k <= n; k++) {
      if (k < n) {
        x += signed();
        z += signed();
        px[q] = x * UNIT;
        pz[q] = z * UNIT;
      } else {
        px[q] = nx[b];
        pz[q] = nz[b];
      }
      s += Math.hypot(px[q] - px[q - 1], pz[q] - pz[q - 1]);
      q++;
    }
    len[e] = s;
    for (const [k, i] of [[start[e], 0], [q - 2, 2]]) {
      const l = Math.hypot(px[k + 1] - px[k], pz[k + 1] - pz[k]) || 1;
      dir[e * 4 + i] = (px[k + 1] - px[k]) / l;
      dir[e * 4 + i + 1] = (pz[k + 1] - pz[k]) / l;
    }
    degree[a]++;
    degree[b]++;
  }
  start[E] = q;
  const end = o; // 路段資料的結尾
  const drive = o + E <= bytes.length ? bytes.slice(o, o + E) : new Uint8Array(E); // NAV_DRIVE
  // 每個路口接著哪些路段：編號 × 2，倒著走（b → a）的 + 1
  const first = new Int32Array(N + 1);
  for (let k = 0; k < N; k++) first[k + 1] = first[k] + degree[k];
  const link = new Int32Array(first[N]);
  const fill = first.slice(0, N);
  for (let e = 0; e < E; e++) {
    link[fill[ea[e]]++] = e * 2;
    link[fill[eb[e]]++] = e * 2 + 1;
  }
  // 格子 → 經過的路段
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (let k = 0; k < P; k++) {
    x0 = Math.min(x0, px[k]);
    x1 = Math.max(x1, px[k]);
    z0 = Math.min(z0, pz[k]);
    z1 = Math.max(z1, pz[k]);
  }
  const cols = Math.floor((x1 - x0) / CELL) + 1;
  const rows = Math.floor((z1 - z0) / CELL) + 1;
  const cells = new Int32Array(cols * rows + 1);
  const seen = new Int32Array(cols * rows).fill(-1);
  /** 對每一段經過的格子呼叫 fn(格子, 路段) */
  const each = (fn) => {
    seen.fill(-1);
    for (let e = 0; e < E; e++) {
      for (let k = start[e]; k + 1 < start[e + 1]; k++) {
        const i0 = Math.floor((Math.min(px[k], px[k + 1]) - x0) / CELL);
        const i1 = Math.floor((Math.max(px[k], px[k + 1]) - x0) / CELL);
        const j0 = Math.floor((Math.min(pz[k], pz[k + 1]) - z0) / CELL);
        const j1 = Math.floor((Math.max(pz[k], pz[k + 1]) - z0) / CELL);
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            const c = j * cols + i;
            if (seen[c] === e) continue;
            seen[c] = e;
            fn(c, e);
          }
        }
      }
    }
  };
  each((c) => cells[c + 1]++);
  for (let c = 0; c < cols * rows; c++) cells[c + 1] += cells[c];
  const items = new Int32Array(cells[cols * rows]);
  const next = cells.slice(0, cols * rows);
  each((c, e) => (items[next[c]++] = e));
  return { end, nx, nz, ea, eb, len, info, drive, name, start, px, pz, dir, first, link, cells, items, names, grid: { x0, z0, cols, rows, cell: CELL } };
}
