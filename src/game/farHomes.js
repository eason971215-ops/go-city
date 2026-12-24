// [北台灣] 在信義區外面買的房子。那裡的地圖要走近才會載入，所以門的資料一起記在存檔裡，
// 打開遊戲時先把門放回去：小地圖上的「家」、導航、傳送回家、從家門口出發，都和信義區裡面的房子一樣。

const round = (v, d) => Math.round(v * d) / d;

/** 存檔裡的一筆：門在哪裡、房子多大 */
export const doorRecord = (door) => ({
  use: door.use,
  x: round(door.x, 100),
  y: round(door.y, 100),
  z: round(door.z, 100),
  nx: round(door.nx, 1e4),
  nz: round(door.nz, 1e4),
  width: round(door.width, 100),
  area: Math.round(door.area),
  levels: door.levels,
  height: round(door.height, 10),
  road: door.road,
});

const valid = (d) => Boolean(d) && ['x', 'y', 'z', 'nx', 'nz', 'width', 'area', 'levels', 'height'].every((key) => Number.isFinite(d[key]));

/** 名下在信義區外面的房子都放回地圖上（world.doors、doorIndex）；已經在的不動 */
export function restoreHomes(world, homes) {
  const far = world.region?.doors;
  if (!far) return;
  for (const home of homes ?? []) {
    if (!valid(home.door)) continue;
    const door = far.restore(home.id, home.door);
    if (!world.doors.includes(door)) world.doors.push(door);
  }
}

/** 主要的家在信義區外面，但是這次沒有北台灣的地圖（下載失敗、網址加了 ?region=0）：回傳存檔裡的那一筆 */
export const missingHome = (life) => (life.data.homes ?? []).find((home) => home.id === life.home && valid(home.door)) ?? null;
