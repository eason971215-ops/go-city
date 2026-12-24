// [北台灣] 橋面的寬度慢慢變：三線道分成兩線道和一條匝道、車道變少的地方，窄的那一條從接頭一樣寬的地方開始，
// 每往前 1 公尺兩邊各窄 0.2 公尺，到自己的寬度為止。不然橋面在接頭突然變窄，護欄會站在車道中間，車子開過去就撞上。
import { FLARE_SLOPE, flareAt } from '../../src/world/region/roadShape.js';
import { keyOf } from './decks.mjs';

const LEVEL = 1.2; // 高度差不到這麼多（公尺）才算接在一起
const AHEAD = -0.8; // 平面道路要差不多直直接上來的才算（方向的內積）
const LEAST = 0.15; // 差不到這麼多就不用

/**
 * roads：全部切好的路 { p 公尺, deck, width, bridge }；要變寬的橋 wants(r) 為真。
 * 直接寫 r.flare = [頭多寬多少, 尾多寬多少]（半寬，公尺；都是 0 就不寫）
 */
export function flareDecks(roads, wants, groundAt) {
  const at = new Map(); // 位置 → 經過這裡的路 [{ r, k }]
  const place = (r, k) => keyOf(Math.round(r.p[k * 2] * 10), Math.round(r.p[k * 2 + 1] * 10));
  const jobs = roads.filter(wants);
  // 只看橋的頭尾那些位置
  for (const r of jobs) for (const k of [0, r.p.length / 2 - 1]) at.set(place(r, k), []);
  for (const r of roads) {
    for (let k = 0; k < r.p.length / 2; k++) at.get(place(r, k))?.push({ r, k });
  }
  const heightOf = ({ r, k }) => (r.deck ? r.deck[k] : groundAt(r.p[k * 2], r.p[k * 2 + 1]));
  /** 從 k 沿著路往外走的方向（兩邊都有就兩個） */
  const ways = ({ r, k }) => {
    const list = [];
    for (const q of [k - 1, k + 1]) {
      if (q < 0 || q >= r.p.length / 2) continue;
      const x = r.p[q * 2] - r.p[k * 2];
      const z = r.p[q * 2 + 1] - r.p[k * 2 + 1];
      const len = Math.hypot(x, z);
      if (len > 0.01) list.push([x / len, z / len]);
    }
    return list;
  };
  const ends = []; // 每一條橋的頭、尾
  const nodes = new Map(); // 位置＋高度 → 接在這裡的橋的頭尾
  for (const r of jobs) {
    const n = r.p.length / 2;
    let length = 0;
    for (let k = 1; k < n; k++) length += Math.hypot(r.p[k * 2] - r.p[k * 2 - 2], r.p[k * 2 + 1] - r.p[k * 2 - 1]);
    const pair = [0, n - 1].map((k) => ({ r, k, w: r.width / 2, length, other: null, node: null }));
    pair[0].other = pair[1];
    pair[1].other = pair[0];
    for (const e of pair) {
      const h = heightOf(e);
      const own = ways(e)[0];
      const key = place(r, e.k);
      for (const q of at.get(key)) {
        if (q.r === r || Math.abs(heightOf(q) - h) > LEVEL) continue;
        if (!q.r.deck && !(own && ways(q).some((d) => d[0] * own[0] + d[1] * own[1] < AHEAD))) continue;
        e.w = Math.max(e.w, q.r.width / 2);
      }
      const list = nodes.get(key) ?? [];
      if (!list.length) nodes.set(key, list);
      e.node = list;
      e.h = h;
      list.push(e);
      ends.push(e);
    }
  }
  // 路很短（還沒變完就到下一個接頭）：剩下的寬度傳給接著的路
  const queue = ends.filter((e) => e.w > e.r.width / 2);
  while (queue.length) {
    const e = queue.pop();
    const pass = (q, w) => {
      if (w <= q.w + 0.05) return;
      q.w = w;
      queue.push(q);
    };
    pass(e.other, e.w - e.length * FLARE_SLOPE);
    for (const q of e.node) if (q !== e && Math.abs(q.h - e.h) <= LEVEL) pass(q, e.w);
  }
  let count = 0;
  let widest = 0;
  for (const e of ends) {
    const more = e.w - e.r.width / 2;
    if (more < LEAST) continue;
    e.r.flare ??= [0, 0];
    e.r.flare[e.k ? 1 : 0] = Math.min(25, more);
    widest = Math.max(widest, more);
    count++;
  }
  return { count, widest };
}

/** 比較寬的那幾段（房子要讓開）：[{ p: [x0, z0, x1, z1], deck: [h0, h1], half }] */
export function flareParts(r) {
  const parts = [];
  const n = r.p.length / 2;
  let total = 0;
  for (let k = 1; k < n; k++) total += Math.hypot(r.p[k * 2] - r.p[k * 2 - 2], r.p[k * 2 + 1] - r.p[k * 2 - 1]);
  let s = 0;
  for (let k = 0; k < n - 1; k++) {
    const [x0, z0, x1, z1] = r.p.slice(k * 2, k * 2 + 4);
    const len = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.ceil(len / 5));
    for (let q = 0; q < steps; q++) {
      const [a, b] = [q / steps, (q + 1) / steps];
      const half = Math.max(flareAt(r, s + len * a, total), flareAt(r, s + len * b, total));
      if (half < r.width / 2 + 0.3) continue;
      const at = (t) => [x0 + (x1 - x0) * t, z0 + (z1 - z0) * t];
      const h = (t) => r.deck[k] + (r.deck[k + 1] - r.deck[k]) * t;
      parts.push({ p: [...at(a), ...at(b)], deck: [h(a), h(b)], half });
    }
    s += len;
  }
  return parts;
}
