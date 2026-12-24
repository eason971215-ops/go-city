// [北台灣] 道路的寬度：OpenStreetMap 很少標路寬，用車道數估計的常常太寬，
// 來回分開畫的大馬路、高架道路（兩條方向相反的單行道）會疊在一起，對向的車就面對面卡住。
// 兩條路的中線是真的，所以把路寬縮到剛好碰在一起。
const CELL = 40;
const STEP = 12; // 每幾公尺看一次
const GAP = 0.4; // 兩條路中間留的分隔島、護欄
const LEAST = 0.6; // 最多縮到原本的幾成（縮太多車道會不見）
const SHARE = 0.2; // 一條路有兩成以上疊到才縮（只有一小段的，橋面會往旁邊挪，見 decks.mjs）
const MEET = 70; // 兩條單行道會合成一條雙向道路的地方：本來就會疊在一起，離會合點這麼近的不看

/**
 * roads()：一條一條的道路（features/roads.ndjson，座標是公寸）；widthOf(r)：估計的路寬。
 * 回傳 Map：路的編號 → 縮過的寬度。
 */
export async function fitWidths({ roads, widthOf, log }) {
  const list = [];
  const cells = new Map();
  for await (const r of roads()) {
    if (!r.o || r.t || r.y < 0 || r.k === 'pedestrian' || r.k === 'track') continue;
    const half = widthOf(r) / 2;
    if (half < 2) continue;
    const p = r.p.map((v) => v / 10);
    if (r.o < 0) for (let a = 0, b = p.length - 2; a < b; a += 2, b -= 2) [p[a], p[a + 1], p[b], p[b + 1]] = [p[b], p[b + 1], p[a], p[a + 1]];
    const way = { id: r.id, p, half, level: r.b || r.y > 0 ? r.y || 1 : 0, allowed: [], n: 0 };
    list.push(way);
    for (let k = 0; k + 3 < p.length; k += 2) {
      const len = Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]);
      if (len < 0.5) continue;
      const seg = { way, ax: p[k], az: p[k + 1], tx: (p[k + 2] - p[k]) / len, tz: (p[k + 3] - p[k + 1]) / len, len };
      const pad = half + 14;
      for (let i = Math.floor((Math.min(p[k], p[k + 2]) - pad) / CELL); i <= Math.floor((Math.max(p[k], p[k + 2]) + pad) / CELL); i++) {
        for (let j = Math.floor((Math.min(p[k + 1], p[k + 3]) - pad) / CELL); j <= Math.floor((Math.max(p[k + 1], p[k + 3]) + pad) / CELL); j++) {
          const key = i * 100003 + j;
          const at = cells.get(key);
          if (at) at.push(seg);
          else cells.set(key, [seg]);
        }
      }
    }
  }
  const keyOf = (p, k) => `${Math.round(p[k] * 10)},${Math.round(p[k + 1] * 10)}`;
  for (const way of list) way.nodes = null;
  const nodesOf = (way) => (way.nodes ??= new Set(Array.from({ length: way.p.length / 2 }, (_, k) => keyOf(way.p, k * 2))));
  /** 兩條路共用的點（會合的地方） */
  const shared = new Map();
  const sharedOf = (a, b) => {
    const key = a.id < b.id ? `${a.id},${b.id}` : `${b.id},${a.id}`;
    let out = shared.get(key);
    if (!out) {
      out = [];
      const other = nodesOf(b);
      for (let k = 0; k < a.p.length; k += 2) if (other.has(keyOf(a.p, k))) out.push(a.p[k], a.p[k + 1]);
      shared.set(key, out);
    }
    return out;
  };
  let metres = 0;
  for (const way of list) {
    const { p } = way;
    let rest = STEP / 2;
    for (let k = 0; k + 3 < p.length; k += 2) {
      const dx = p[k + 2] - p[k];
      const dz = p[k + 3] - p[k + 1];
      const len = Math.hypot(dx, dz);
      if (len < 0.01) continue;
      const tx = dx / len;
      const tz = dz / len;
      for (; rest < len; rest += STEP) {
        const x = p[k] + tx * rest;
        const z = p[k + 1] + tz * rest;
        way.n++;
        let room = Infinity;
        for (const s of cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)) ?? []) {
          const o = s.way;
          if (o === way || o.level !== way.level || s.tx * tx + s.tz * tz > -0.94) continue;
          const along = (x - s.ax) * s.tx + (z - s.az) * s.tz;
          if (along < 0 || along > s.len) continue;
          const d = Math.abs((x - s.ax) * -s.tz + (z - s.az) * s.tx);
          if (d < 2.5 || d > way.half + o.half + GAP) continue;
          const meets = sharedOf(way, o);
          let near = false;
          for (let q = 0; q < meets.length; q += 2) if (Math.hypot(meets[q] - x, meets[q + 1] - z) < MEET) near = true;
          if (!near) room = Math.min(room, ((d - GAP) * way.half) / (way.half + o.half));
        }
        if (room < way.half) {
          way.allowed.push(room);
          if (room < way.half - 0.5) metres += STEP;
        }
      }
      rest -= len;
    }
  }
  const out = new Map();
  let length = 0;
  for (const way of list) {
    const { allowed, n, half } = way;
    if (!allowed.length || allowed.length < n * SHARE) continue;
    allowed.sort((a, b) => a - b);
    // 疊到的地方裡面偏窄的那一段（最窄的一成不管：常常是路口、轉彎）
    const fit = Math.max(half * LEAST, allowed[Math.floor(allowed.length * 0.1)]);
    if (fit > half - 0.1) continue;
    out.set(way.id, Math.round(fit * 20) / 10);
    length += n * STEP;
  }
  log(`路寬：來回兩條疊在一起超過 1 公尺的 ${(metres / 1000).toFixed(1)} 公里；縮窄 ${out.size} 條路（${(length / 1000).toFixed(0)} 公里）`);
  return out;
}
