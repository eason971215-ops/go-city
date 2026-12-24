/**
 * [北台灣] 離地不高的橋面（匝道、引道）在哪裡：路燈、行道樹、紅綠燈不能從橋面穿出來，人行道不能鋪進實心的引道裡。
 * 信義區裡面的高架道路是北台灣的格子畫的，信義區自己不知道：位置寫在 manifest.json 的 lowDecks。
 */
const CELL = 40;
export const ON_GROUND = -1; // covers 的 least：貼在地面上的（匝道剛降到地面的那一段）也算
export const WALK_CLEAR = 3.4; // 橋面離地不到這麼高：底下走不過去（橋厚 1.3 公尺；引道 3.4 公尺以下是實心的）
const PASS = 3.5; // 橋底下盡量留這麼高給車子過
const THIN = 0.35; // 最薄的橋板
export const BUS_CLEAR = 3.45; // 上面的橋離路面不到這麼高：公車、貨車不走（公車高 3.25 公尺）
export const CAR_CLEAR = 1.95; // 不到這麼高：全部的車都不走（最高的休旅車 1.84 公尺）
export const THICK = 1.3; // 一般的橋多厚
const CAR_HALF = 0.9; // 車子一半寬

/** 橋板多厚：離地不高的橋薄一點，下面的車才過得去（lift 橋面離地多高，most 一般的橋多厚） */
export const slab = (lift, most) => Math.max(THIN, Math.min(most, lift - PASS));

/** 信義區自己的車道從離地不高的橋面（匝道）下面經過：公車、貨車不走；連轎車都過不去的那一條車道，大家都不走 */
export function markLowLanes(lanes, low) {
  const p = {};
  let shut = 0;
  for (const lane of lanes) {
    if (!lane.line) continue;
    for (let s = 0; s <= lane.length; s += 1.5) {
      lane.line.at(s, p);
      if (!low.near(p.x, p.z)) {
        s += 1.5;
        continue;
      }
      const room = Math.min(low.room(p.x, p.z), low.room(p.x - p.tz * CAR_HALF, p.z + p.tx * CAR_HALF), low.room(p.x + p.tz * CAR_HALF, p.z - p.tx * CAR_HALF));
      if (room < BUS_CLEAR) for (const l of lane.siblings) l.low = true;
      if (room >= CAR_CLEAR) continue;
      lane.blocked = lane.shut = true;
      shut++;
      break;
    }
  }
  return shut;
}

export class LowDecks {
  /** list：每段 7 個數字 [x0, z0, x1, z1, 半寬, 兩頭離地多高] */
  constructor(list = []) {
    this.cells = new Map();
    this.count = 0;
    for (let k = 0; k + 6 < list.length; k += 7) this.add(list[k], list[k + 1], list[k + 2], list[k + 3], list[k + 4], list[k + 5], list[k + 6]);
  }

  add(x0, z0, x1, z1, half, h0, h1) {
    const seg = [x0, z0, x1 - x0, z1 - z0, half, h0, h1];
    this.count++;
    for (let i = Math.floor((Math.min(x0, x1) - half - 1) / CELL); i <= Math.floor((Math.max(x0, x1) + half + 1) / CELL); i++) {
      for (let j = Math.floor((Math.min(z0, z1) - half - 1) / CELL); j <= Math.floor((Math.max(z0, z1) + half + 1) / CELL); j++) {
        const key = i * 100003 + j;
        const list = this.cells.get(key);
        if (list) list.push(seg);
        else this.cells.set(key, [seg]);
      }
    }
  }

  /** (x, z) 附近有沒有離地不高的橋面（粗略的） */
  near(x, z) {
    return this.cells.has(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
  }

  /** (x, z) 上面的橋，底下有多高（沒有橋回傳 Infinity；貼在地面上的不算） */
  room(x, z) {
    let room = Infinity;
    for (const [ax, az, dx, dz, half, h0, h1] of this.cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL)) ?? []) {
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) > half) continue;
      const h = h0 + (h1 - h0) * t;
      if (h > 0.6) room = Math.min(room, h - slab(h, THICK));
    }
    return room;
  }

  /** (x, z) 的位置有沒有離地 least～height 公尺的橋面（margin：橋面旁邊幾公尺也算，最多 1） */
  covers(x, z, height, margin = 0, least = 0.25) {
    const list = this.cells.get(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
    if (!list) return false;
    for (const [ax, az, dx, dz, half, h0, h1] of list) {
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - ax - dx * t, z - az - dz * t) > half + margin) continue;
      const h = h0 + (h1 - h0) * t;
      if (h > least && h < height) return true;
    }
    return false;
  }
}
