export const clamp = (value, min, max) => (value < min ? min : value > max ? max : value);

export const lerp = (a, b, t) => a + (b - a) * t;

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** 與影格率無關的平滑趨近：不管 30 FPS 還是 144 FPS，手感都一樣 */
export const damp = (current, target, lambda, dt) => lerp(current, target, 1 - Math.exp(-lambda * dt));

/** 把角度換算到 -π ～ π 之間 */
export const wrapAngle = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** 角度版的 damp：永遠從比較近的那一邊轉過去 */
export const dampAngle = (current, target, lambda, dt) =>
  current + wrapAngle(target - current) * (1 - Math.exp(-lambda * dt));

/** 以固定速度逼近目標值，不會超過目標 */
export const approach = (current, target, maxDelta) =>
  current < target ? Math.min(current + maxDelta, target) : Math.max(current - maxDelta, target);
