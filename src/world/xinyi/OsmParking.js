import { createRandom, pickWeighted } from '../../utils/random.js';
import { CAR_TYPES, pickPaint, typeWeights } from '../../vehicles/carTypes.js';

const SLOT_SPACING = 6.8; // 路邊停車格間距
const CURB_GAP = 0.3; // 車身和路邊的距離
const SCOOTER_GAP = 0.86; // 機車一台挨著一台

/**
 * 真實道路上的路邊停車（純資料）：
 *   汽車：停在巷子（住宅區道路）兩旁，順著那一側的車流方向
 *   機車：大馬路人行道外側一整排（台灣街頭最常見的景象），和道路垂直
 * starter：一定要有的車（玩家出生點旁邊那台），放在清單第一個
 */
export function planOsmParking(graph, footprints, { count, seed, starter = null, scooterRows = 0, keepClear = [] }) {
  const rand = createRandom(seed);
  const types = typeWeights('parked');
  const cars = [];
  if (starter) cars.push(starter);
  const clear = starter ? [starter, ...keepClear] : keepClear;
  const blocked = (x, z) => clear.some((c) => Math.hypot(c.x - x, c.z - z) < (c.radius ?? 9));
  const p = { x: 0, z: 0, tx: 1, tz: 0 };

  // 1) 汽車停車位：巷子兩旁
  const slots = [];
  for (const e of graph.edges) {
    if (e.internal || e.rank !== 2 || e.half < 2.6 || e.length < 26 || e.oneway) continue;
    for (const side of e.half >= 3.4 ? ['right', 'left'] : ['right']) {
      const s0 = graph.trim(e, true, side) + 8;
      const s1 = e.length - graph.trim(e, false, side) - 8;
      for (let s = s0; s < s1; s += SLOT_SPACING) {
        if (e.crosswalks.some((c) => Math.abs(c.s - s) < 7)) continue;
        slots.push({ e, side, s, key: rand.next() });
      }
    }
  }
  slots.sort((a, b) => a.key - b.key);
  const total = count + cars.length;
  for (const slot of slots) {
    if (cars.length >= total) break;
    const type = pickWeighted(rand, types);
    const { e, side } = slot;
    const sign = side === 'right' ? 1 : -1;
    e.line.at(slot.s + rand.range(-0.5, 0.5), p);
    const offset = sign * (e.half - CURB_GAP - CAR_TYPES[type].width / 2);
    const x = p.x - p.tz * offset;
    const z = p.z + p.tx * offset;
    if (blocked(x, z) || footprints.blocked(x, z, CAR_TYPES[type].width / 2 + 0.1)) continue;
    // 右側順著路段方向、左側反方向（各自順著那一側的車流）
    const yaw = Math.atan2(-p.tx * sign, -p.tz * sign) + rand.range(-0.02, 0.02);
    cars.push({ type, color: pickPaint(rand, type), x, z, yaw });
  }

  // 2) 機車：大馬路人行道外側，一排 5～9 台
  const scooters = [];
  const walks = [];
  for (const e of graph.edges) {
    if (e.internal || e.rank < 3 || e.length < 40) continue;
    for (const side of ['right', 'left']) {
      if (e[side]?.kind === 'sidewalk' && e[side].width >= 3) walks.push({ e, side, key: rand.next() });
    }
  }
  walks.sort((a, b) => a.key - b.key);
  const length = CAR_TYPES.scooter.length;
  let rows = 0;
  for (const { e, side } of walks) {
    if (rows >= scooterRows) break;
    const s0 = graph.trim(e, true, side) + 6;
    const s1 = e.length - graph.trim(e, false, side) - 6;
    if (s1 - s0 < 12) continue;
    const n = rand.int(5, 9);
    const start = rand.range(s0, s1 - n * SCOOTER_GAP);
    const sign = side === 'right' ? 1 : -1;
    const offset = sign * (e.half + e[side].width - 0.25 - length / 2); // 靠人行道外緣（建築那一側）
    const noseOut = rand.chance(0.3); // 大多車頭朝建築（騎上去停）
    const row = [];
    let ok = true;
    for (let k = 0; k < n && ok; k++) {
      if (rand.chance(0.1)) continue;
      const s = start + k * SCOOTER_GAP + rand.range(-0.05, 0.05);
      if (e.crosswalks.some((c) => Math.abs(c.s - s) < 4)) {
        ok = false;
        break;
      }
      e.line.at(s, p);
      const inset = rand.range(-0.08, 0.1);
      const x = p.x - p.tz * (offset - sign * inset);
      const z = p.z + p.tx * (offset - sign * inset);
      if (blocked(x, z) || footprints.blocked(x, z, 0.3)) {
        ok = false;
        break;
      }
      // 車頭方向：朝建築（往外）或朝馬路
      const out = noseOut ? -sign : sign;
      const fx = -p.tz * out;
      const fz = p.tx * out;
      row.push({ type: 'scooter', color: pickPaint(rand, 'scooter'), x, z, yaw: Math.atan2(-fx, -fz) + rand.range(-0.12, 0.12) });
    }
    if (!ok || row.length === 0) continue;
    scooters.push(...row);
    rows++;
  }
  return [...cars, ...scooters];
}
