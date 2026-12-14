import { createRandom, pickWeighted } from '../../utils/random.js';
import { smoothstep } from '../../utils/math.js';
import { CAR_TYPES, pickPaint, typeWeights } from '../../vehicles/carTypes.js';

const SLOT_SPACING = 7.5; // 路邊停車格間距（公尺）
const END_CLEARANCE = 10; // 離路口至少多遠才停車（避開斑馬線與轉角）
const CURB_GAP = 0.28; // 車身和路緣的距離
const SCOOTER_GAP = 0.86; // 機車停車格的間距（一台挨著一台）
const SCOOTER_CURB_GAP = 0.2; // 機車車尾（或車頭）和路緣的距離

/** 車子停在路邊時，車身中心離道路中線多遠 */
export function curbOffset(roadWidth, type) {
  return roadWidth / 2 - CURB_GAP - CAR_TYPES[type].width / 2;
}

/**
 * 規劃路邊停放的車輛（純資料，不含 3D 物件）。
 *
 * 台灣靠右行駛，所以停在路邊的車順著車流方向：
 *   南北向道路：東側車頭朝北、西側車頭朝南
 *   東西向道路：南側車頭朝東、北側車頭朝西
 * 越靠近市中心停的車越多。
 *
 * 有些停車格改成一排機車（台灣路邊常見的機車停車格）：機車和路緣垂直，一排 4～7 台。
 *
 * @param {object} options
 * @param {number} options.count 路邊停車數量
 * @param {number} [options.scooterRows] 改成機車停車格的格數
 * @param {number} options.seed 亂數種子
 * @param {object} [options.starter] 一定要有的車（玩家出生點旁邊那台），會放在清單第一個
 * @param {{ x: number, z: number }[]} [options.keepClear] 附近不要停車的位置（例如玩家出生點）
 * @returns {{ type: string, color: string, x: number, z: number, yaw: number }[]}
 */
export function planParkedCars(layout, { count, seed, starter = null, keepClear = [], scooterRows = 0 }) {
  const rand = createRandom(seed);
  const typeEntries = typeWeights('parked');
  const roadWidth = layout.settings.roadWidth;
  const cars = [];
  if (starter) cars.push(starter);

  // 1) 列出所有可以停車的位置，並依照離市中心的距離給權重
  const slots = [];
  for (const segment of layout.roadSegments) {
    for (const side of [-1, 1]) {
      for (let along = segment.from + END_CLEARANCE; along <= segment.to - END_CLEARANCE + 0.01; along += SLOT_SPACING) {
        const x = segment.axis === 'z' ? segment.center : along;
        const z = segment.axis === 'z' ? along : segment.center;
        const weight = 0.12 + 0.88 * (1 - smoothstep(80, 420, Math.hypot(x, z)));
        // 加權隨機抽樣：權重越高，排序鍵越大
        slots.push({ segment, side, along, key: Math.pow(rand.next(), 1 / weight) });
      }
    }
  }
  slots.sort((a, b) => b.key - a.key);

  // 2) 依序取出停車位，避開起始車輛與玩家出生點附近；一部分停車格改成一排機車
  const clearSpots = starter ? [starter, ...keepClear] : keepClear;
  const blocked = (x, z) => clearSpots.some((p) => Math.hypot(p.x - x, p.z - z) < (p.radius ?? 9));
  const total = count + (starter ? 1 : 0);
  let carCount = cars.length;
  let rows = 0;
  const scooters = [];
  for (const slot of slots) {
    if (carCount >= total && rows >= scooterRows) break;
    if (rows < scooterRows && (carCount >= total || rand.chance(0.22))) {
      if (scooterRow(slot, roadWidth, rand, blocked, scooters)) rows++;
      continue;
    }
    const type = pickWeighted(rand, typeEntries);
    const offset = curbOffset(roadWidth, type) * slot.side;
    const along = slot.along + rand.range(-0.6, 0.6);
    const { segment } = slot;
    const car = { type, color: pickPaint(rand, type) };
    if (segment.axis === 'z') {
      car.x = segment.center + offset;
      car.z = along;
      car.yaw = slot.side > 0 ? 0 : Math.PI;
    } else {
      car.x = along;
      car.z = segment.center + offset;
      car.yaw = slot.side > 0 ? -Math.PI / 2 : Math.PI / 2;
    }
    car.yaw += rand.range(-0.02, 0.02);
    if (blocked(car.x, car.z)) continue;
    cars.push(car);
    carCount++;
  }
  return [...cars, ...scooters];
}

/**
 * 一排機車：和路緣垂直，大多車頭朝人行道（騎進去停），少數車頭朝馬路（倒車停進去）。
 * 每台的位置、角度都有一點點不整齊，比較像真的。
 */
function scooterRow(slot, roadWidth, rand, blocked, out) {
  const length = CAR_TYPES.scooter.length;
  const n = rand.int(4, 7);
  const { segment, side } = slot;
  const offset = (roadWidth / 2 - SCOOTER_CURB_GAP - length / 2) * side;
  // 車頭朝向路緣的方向：南北向道路是 ±X，東西向道路是 ±Z
  const toCurbX = segment.axis === 'z' ? side : 0;
  const toCurbZ = segment.axis === 'z' ? 0 : side;
  const noseIn = rand.chance(0.7);
  const baseYaw = Math.atan2(noseIn ? -toCurbX : toCurbX, noseIn ? -toCurbZ : toCurbZ);
  const start = slot.along - ((n - 1) * SCOOTER_GAP) / 2;
  const row = [];
  for (let k = 0; k < n; k++) {
    if (rand.chance(0.12)) continue; // 中間偶爾空一格
    const along = start + k * SCOOTER_GAP + rand.range(-0.06, 0.06);
    const inset = rand.range(-0.08, 0.12) * side;
    const x = segment.axis === 'z' ? segment.center + offset - inset : along;
    const z = segment.axis === 'z' ? along : segment.center + offset - inset;
    if (blocked(x, z)) return false;
    row.push({ type: 'scooter', color: pickPaint(rand, 'scooter'), x, z, yaw: baseYaw + rand.range(-0.12, 0.12) });
  }
  if (row.length === 0) return false;
  out.push(...row);
  return true;
}

/**
 * 郊區住宅車道上停的車（車庫門前，一半車頭朝馬路、一半車頭朝車庫）。
 * @returns {{ type: string, color: string, x: number, z: number, yaw: number }[]}
 */
export function planDrivewayCars(layout, { count, seed }) {
  const rand = createRandom(seed);
  const typeEntries = typeWeights('parked');
  const candidates = layout.houses.filter((house) => house.garage && house.driveway);
  const cars = [];
  for (let n = candidates.length - 1; n > 0; n--) {
    const k = Math.floor(rand.next() * (n + 1));
    [candidates[n], candidates[k]] = [candidates[k], candidates[n]];
  }
  for (const house of candidates) {
    if (cars.length >= count) break;
    const type = pickWeighted(rand, typeEntries);
    const length = CAR_TYPES[type].length;
    const d = house.driveway;
    if (d.maxZ - d.minZ < length + 0.8) continue; // 車道太短
    const f = house.facing; // -1：房子朝北（馬路在北邊）
    const doorZ = house.garage.frontZ;
    const z = doorZ + f * (length / 2 + 0.5);
    const noseOut = rand.chance(0.5);
    cars.push({
      type,
      color: pickPaint(rand, type),
      x: (d.minX + d.maxX) / 2 + rand.range(-0.15, 0.15),
      z,
      yaw: (f < 0 === noseOut ? 0 : Math.PI) + rand.range(-0.03, 0.03),
    });
  }
  return cars;
}
