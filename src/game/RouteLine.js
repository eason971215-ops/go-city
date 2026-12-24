/**
 * [北台灣] 一條規劃好的路線（RegionRouter.route 的結果）：查「離路線多遠、走到第幾公尺」、「第幾公尺是什麼路」。
 * 自動駕駛開到信義區外面時，用它當主線，再把附近載入的車道一段一段接上去（見 farPlan.js、Autopilot.js）。
 */
export class RouteLine {
  /** path：[[x, z, 種類和旗標, 轉彎提示, 路段編號], …]；頭、尾是出發的地方和目的地（可能不在路上） */
  constructor(path) {
    const n = path.length;
    this.path = path;
    this.count = n;
    this.s = new Float64Array(n);
    for (let k = 1; k < n; k++) this.s[k] = this.s[k - 1] + Math.hypot(path[k][0] - path[k - 1][0], path[k][1] - path[k - 1][1]);
    this.length = this.s[n - 1];
    this.road = this.s[Math.max(1, n - 2)]; // 在路上的部分有多長（最後一段是從路邊走到目的地）
    const last = path[Math.max(1, n - 2)];
    this.end = { x: last[0], z: last[1] }; // 路上離目的地最近的地方
    this.gap = this.length - this.road;
  }

  /** 第 s 公尺在哪一小段（0 ～ count - 2） */
  index(s) {
    let a = 0;
    let b = this.count - 2;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (this.s[m] <= s) a = m;
      else b = m - 1;
    }
    return a;
  }

  /** 第 s 公尺的位置、方向、是什麼路 */
  at(s) {
    const i = this.index(s);
    const a = this.path[i];
    const b = this.path[i + 1];
    const l = this.s[i + 1] - this.s[i] || 1;
    const t = Math.min(1, Math.max(0, (s - this.s[i]) / l));
    return { x: a[0] + (b[0] - a[0]) * t, z: a[1] + (b[1] - a[1]) * t, tx: (b[0] - a[0]) / l, tz: (b[1] - a[1]) / l, info: b[2], edge: b[4] ?? -1 };
  }

  /** 路線第 s0 ～ s1 公尺裡離 (x, z) 最近的地方：{ s, d } */
  near(x, z, s0, s1) {
    const { path, s, count } = this;
    let best = Infinity;
    let at = Math.max(0, s0);
    for (let i = this.index(Math.max(0, s0)); i < count - 1 && s[i] <= s1; i++) {
      const ax = path[i][0];
      const az = path[i][1];
      const dx = path[i + 1][0] - ax;
      const dz = path[i + 1][1] - az;
      const l2 = dx * dx + dz * dz;
      const t = l2 > 1e-9 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
      const ex = x - ax - dx * t;
      const ez = z - az - dz * t;
      const d = ex * ex + ez * ez;
      if (d < best) {
        best = d;
        at = s[i] + Math.sqrt(l2) * t;
      }
    }
    return { s: at, d: Math.sqrt(best) };
  }

  /** 第 s 公尺以後的點（畫導航路線用） */
  from(s) {
    const i = this.index(s);
    const p = this.at(s);
    return [[p.x, p.z, p.info], ...this.path.slice(i + 1)];
  }
}
