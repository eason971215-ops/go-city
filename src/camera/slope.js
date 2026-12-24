// [北台灣] 山坡上的鏡頭：人（車）往下坡看時，鏡頭在後面的上坡那一邊，照平地的距離放會鑽進山裡
//（從地底下看出去是一大片藍色的海）。先把鏡頭抬高到地面上，抬太多還不夠才拉近。
const STEP = 0.6; // 沿著鏡頭往後退的路，每幾公尺看一次地面
const LIFT = 1.4; // 鏡頭最多抬高多少（公尺）；再高就看不到人了，改成拉近

/**
 * 從 (x, y, z) 往 (dx, dy, dz) 最多退 distance 公尺，最遠能退到哪裡（再抬高 LIFT 就在地面上）。
 * groundAt(x, z, below)：地面、橋面的高度；padding：鏡頭離地面至少多高
 */
export function slopeDistance(groundAt, x, y, z, dx, dy, dz, distance, padding) {
  let last = 0;
  let room = y + LIFT - padding - groundAt(x, z, y);
  if (room <= 0) return distance;
  while (last < distance) {
    const at = Math.min(last + STEP, distance);
    const next = y + dy * at + LIFT - padding - groundAt(x + dx * at, z + dz * at, y);
    if (next < 0) return last + ((at - last) * room) / (room - next);
    room = next;
    last = at;
  }
  return distance;
}
