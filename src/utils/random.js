/**
 * 可重現的亂數產生器（mulberry32）。
 * 同一個 seed 每次都會得到同一串數字，所以城市每次載入都長得一樣。
 */
export function createRandom(seed) {
  let state = seed >>> 0;

  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return {
    next,
    /** min 到 max 之間的小數 */
    range: (min, max) => min + (max - min) * next(),
    /** min 到 max 之間的整數（包含兩端） */
    int: (min, max) => Math.floor(min + (max - min + 1) * next()),
    /** 以機率 p 回傳 true */
    chance: (p) => next() < p,
    pick: (items) => items[Math.floor(next() * items.length)],
  };
}

/** 依照權重抽一個：entries 是 [值, 權重] 的陣列 */
export function pickWeighted(rand, entries) {
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = rand.next() * total;
  for (const [value, weight] of entries) {
    roll -= weight;
    if (roll <= 0) return value;
  }
  return entries[entries.length - 1][0];
}
