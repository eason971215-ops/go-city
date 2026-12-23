import { CURB } from '../world/xinyi/OsmRoads.js';

/**
 * [打工] 公車司機的站牌位置。
 *
 * 地圖上的站牌是 Streetscape.busStops 蓋的（地圖資料的站牌點 → 最近那條路、同一側的人行道）。
 * 這裡用**同一套規則、同樣的資料**（world.map.points.busStops、world.graph、地形高度）再算一次位置，
 * 所以算出來的就是畫面上站牌的位置；地圖的程式和資料都不用改，也不會多蓋東西。
 * Streetscape.busStops 的擺放規則如果改了，這裡也要跟著改。
 *
 * 回傳 [{ x, z, y（路緣上的點）, tx, tz（車子在這一站的行進方向）, ox, oz（往人行道）, edge, s, side（1 右側／−1 左側）, road（路名）, rank（道路等級）}]
 */
/**
 * [路面] 站牌和候車亭底下真的是人行道嗎（人行道壓到別條路時那段沒做，站牌也不要立在車道上）。
 * 地圖上的站牌（Streetscape）和公車路線的站（這裡）用同一個判斷，才會一一對上。
 */
export function stopOnWalk(surface, cx, cz, tx, tz, ox, oz, width) {
  if (!surface) return true;
  const on = (along, out) => surface.topOffset(cx + tx * along + ox * out, cz + tz * along + oz * out) >= 0;
  return on(-2.3, 0.45) && on(-2.3, 0.2) && on(2, 0.3) && on(-2, 0.3) && on(0, Math.min(width - 0.35, 3.2));
}

export function findBusStops(graph, points, heightAt, surface = null) {
  const placed = [];
  if (!graph || !points?.length) return placed;
  const p = { x: 0, z: 0, tx: 1, tz: 0 };
  for (let k = 0; k < points.length; k += 2) {
    const x = points[k];
    const z = points[k + 1];
    let best = null;
    for (const e of graph.edges) {
      if (e.internal || e.rank < 2) continue;
      const { x: xs, z: zs, count, s } = e.line;
      for (let i = 0; i < count - 1; i++) {
        const dx = xs[i + 1] - xs[i];
        const dz = zs[i + 1] - zs[i];
        const l2 = dx * dx + dz * dz;
        if (l2 < 1e-6) continue;
        const t = Math.max(0, Math.min(1, ((x - xs[i]) * dx + (z - zs[i]) * dz) / l2));
        const d = Math.hypot(x - xs[i] - dx * t, z - zs[i] - dz * t);
        if (d < 25 && (!best || d < best.d)) best = { d, e, s: s[i] + Math.sqrt(l2) * t, right: (x - xs[i]) * -dz + (z - zs[i]) * dx > 0 };
      }
    }
    if (!best) continue;
    const { e } = best;
    const side = best.right ? 'right' : 'left';
    const walk = e[side];
    if (walk?.kind !== 'sidewalk') continue;
    const s0 = graph.trim(e, true, side) + 6;
    const s1 = e.length - graph.trim(e, false, side) - 6;
    if (s1 - s0 < 5) continue;
    const s = Math.max(s0 + 2.5, Math.min(s1 - 2.5, best.s));
    if (e.crosswalks.some((c) => Math.abs(c.s - s) < 7)) continue;
    e.line.at(s, p);
    const dir = side === 'right' ? 1 : -1;
    // 離開馬路的方向（往建築那邊）
    const ox = -p.tz * dir;
    const oz = p.tx * dir;
    const curb = e.half;
    const cx = p.x + ox * curb;
    const cz = p.z + oz * curb;
    if (placed.some((q) => Math.hypot(q.x - cx, q.z - cz) < 14)) continue;
    if (!stopOnWalk(surface, cx, cz, p.tx, p.tz, ox, oz, walk.width)) continue;
    const y = heightAt(cx, cz) + CURB;
    placed.push({ x: cx, z: cz, y, tx: p.tx * dir, tz: p.tz * dir, ox, oz, edge: e, s, side: dir, road: e.name ?? null, rank: e.rank });
  }
  return placed;
}
