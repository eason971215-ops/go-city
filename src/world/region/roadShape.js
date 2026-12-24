// [北台灣] 彎路修圓：OpenStreetMap 的山路、交流道只用幾個點描一個彎，直接照著畫會一折一折的。
// 兩個背景執行緒讀完格子都先做這一步，遠看的路面、橋面、細緻的街道、NPC 開的車道才會是同一條線。
import { isSunken } from './tunnelShape.js';

const MIN_TURN = 0.13; // 轉這麼多（弧度，約 7 度）以上的折角才修
const STEP = 0.2; // 圓弧每轉這麼多（弧度）放一個點
const RADIUS = 30; // 最大半徑（公尺）
const SHIFT = 1.4; // 折角最多往彎道內側移幾公尺（兩旁可能有房子）
const MIN_TANGENT = 0.8; // 圓弧太短就不修了

/** 橋面在接頭從隔壁的路那麼寬開始，每往前 1 公尺兩邊各窄多少（見 tools/north/flare.mjs） */
export const FLARE_SLOPE = 0.14;
/** 橋面沿路 s 公尺的地方，從中線到邊邊多寬；total：整條多長 */
export const flareAt = (r, s, total) => r.width / 2 + (r.flare ? Math.max(0, r.flare[0] - s * FLARE_SLOPE, r.flare[1] - (total - s) * FLARE_SLOPE) : 0);

const round = (v) => Math.round(v * 10) / 10;
const keyOf = (x, z) => Math.round(x * 10) * 65536 + Math.round(z * 10);

/**
 * tile：解開的格子（tileFormat.js）；直接換掉 road.p、road.deck。
 * 別條路也會經過的點（路口）、格子邊界的切口、keep(x, z)（紅綠燈、斑馬線，格子座標）不動。
 * 隧道、引道在產生地圖檔的時候就修圓了（隔壁那一格、地面要挖開的範圍才會對齊）。
 */
export function roundBends(tile, keep = null) {
  const uses = new Map();
  for (const r of tile.roads) {
    if (r.ghost) continue;
    for (let k = 0; k < r.p.length; k += 2) {
      const key = keyOf(r.p[k], r.p[k + 1]);
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  const fixed = (x, z) => uses.get(keyOf(x, z)) > 1 || keep?.(x, z);
  for (const r of tile.roads) {
    if (r.ghost || r.p.length < 6 || isSunken(r)) continue;
    const line = roundLine(r.p, r.deck, fixed);
    if (!line) continue;
    r.p = new Float32Array(line.p);
    if (line.deck) r.deck = new Float32Array(line.deck);
  }
}

/** 把一條折線的折角修圓：回傳 { p, deck }，不用修就是 null；fixed(x, z)：不能動的點 */
export function roundLine(p, deck, fixed) {
  const n = p.length / 2;
  const out = [p[0], p[1]];
  const high = deck ? [deck[0]] : null;
  let changed = false;
  for (let k = 1; k < n - 1; k++) {
    const x = p[k * 2];
    const z = p[k * 2 + 1];
    const ax = x - p[k * 2 - 2];
    const az = z - p[k * 2 - 1];
    const bx = p[k * 2 + 2] - x;
    const bz = p[k * 2 + 3] - z;
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    const turn = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz));
    const plain = () => {
      out.push(x, z);
      high?.push(deck[k]);
    };
    if (la < 0.2 || lb < 0.2 || turn < MIN_TURN || turn > 2.7 || fixed(x, z)) {
      plain();
      continue;
    }
    const radius = Math.min(RADIUS, SHIFT / (1 / Math.cos(turn / 2) - 1));
    const t = Math.min(la * 0.49, lb * 0.49, radius * Math.tan(turn / 2));
    if (t < MIN_TANGENT) {
      plain();
      continue;
    }
    const x0 = x - (ax / la) * t;
    const z0 = z - (az / la) * t;
    const x1 = x + (bx / lb) * t;
    const z1 = z + (bz / lb) * t;
    const steps = Math.max(2, Math.ceil(turn / STEP));
    for (let q = 0; q <= steps; q++) {
      const f = q / steps;
      const u = (1 - f) * (1 - f);
      const v = 2 * f * (1 - f);
      const w = f * f;
      out.push(round(x0 * u + x * v + x1 * w), round(z0 * u + z * v + z1 * w));
      if (high) {
        const h0 = deck[k] + ((deck[k - 1] - deck[k]) * t) / la;
        const h1 = deck[k] + ((deck[k + 1] - deck[k]) * t) / lb;
        high.push(h0 * u + deck[k] * v + h1 * w);
      }
    }
    changed = true;
  }
  if (!changed) return null;
  out.push(p[n * 2 - 2], p[n * 2 - 1]);
  high?.push(deck[n - 1]);
  return { p: out, deck: high };
}
