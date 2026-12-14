/**
 * 玩家的家：存檔記住房子（門的 id），每次打開遊戲都從家門口出發，昏倒送醫後在家裡醒來。
 * 第一次玩（或地圖資料換過、找不到原本的房子）時，在出生點附近隨機挑一間公寓。
 */
const HOME_RADIUS = 300; // 在出生點附近多遠以內挑房子（公尺）
const MIN_CHOICES = 8; // 附近的住宅太少時，至少從最近的幾間裡面挑
const EDGE = 40; // 離地圖邊界至少多遠（邊界外面走不到）
const STREET_DISTANCE = 10; // 門口離路邊多近才算「面向馬路或巷子」（超跑停得近）
const STREET_SEARCH = 40; // 找路邊時只看這個距離內的路

/** 家的分配規則版本（存在存檔的 homeRule）：2 = 只分配公寓（2026-12-14）。改了挑選規則、想讓舊存檔重新分配時才加 1 */
export const HOME_RULE = 2;

/** 公寓、大樓（3 層以上）：家裡的室內是公寓的格局（客廳、臥室、廚房） */
export const isApartment = (door) => (door.levels ?? 1) >= 3;

/** 存檔裡的家（門的 id）還在不在地圖上；不在就回傳 null */
export function findHome(world, id) {
  if (id == null || !world.doors) return null;
  return world.doors.find((door) => door.id === id && door.use === 'home') ?? null;
}

/** 門口到最近的路邊（車道邊緣）有多遠；沒有道路資料時回傳 0 */
function streetDistance(graph, door) {
  if (!graph) return 0;
  const p = { x: 0, z: 0, tx: 1, tz: 0 };
  let best = Infinity;
  for (const e of graph.edges) {
    if (e.internal) continue;
    e.line.at(0, p);
    if (Math.hypot(p.x - door.ax, p.z - door.az) > e.length + STREET_SEARCH) continue; // 整條路都太遠
    for (let s = 0; s <= e.length; s += 2) {
      e.line.at(s, p);
      const d = Math.hypot(p.x - door.ax, p.z - door.az) - e.half;
      if (d < best) best = d;
    }
  }
  return best;
}

/**
 * 在 near 附近隨機挑一間住宅，優先順序：門口面向馬路的公寓 → 公寓 → 其他住宅。
 * fits(door)：門口站不站得下人（被柱子、樹、招牌擋住的不要）。
 * apartmentsOnly：只挑公寓（沒有就回傳 null）。
 * random 預設是 Math.random：每個玩家拿到的家都不一樣。
 */
export function pickHome(world, near, { fits = () => true, apartmentsOnly = false, random = Math.random } = {}) {
  const b = world.playBounds;
  const inside = (d) => !b || (d.ax > b.minX + EDGE && d.ax < b.maxX - EDGE && d.az > b.minZ + EDGE && d.az < b.maxZ - EDGE);
  const distance = (d) => Math.hypot(d.ax - near.x, d.az - near.z);
  const homes = (world.doors ?? []).filter((d) => d.use === 'home' && inside(d) && (!apartmentsOnly || isApartment(d)));
  if (!homes.length) return null;
  homes.sort((a, c) => distance(a) - distance(c));
  let pool = homes.filter((d) => distance(d) <= HOME_RADIUS);
  if (pool.length < MIN_CHOICES) pool = homes.slice(0, MIN_CHOICES);
  const choose = (list) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];
  const tiers = [
    (d) => isApartment(d) && fits(d) && streetDistance(world.graph, d) <= STREET_DISTANCE,
    (d) => isApartment(d) && fits(d),
    (d) => fits(d),
  ];
  for (const ok of tiers) {
    const list = pool.filter(ok);
    if (list.length) return choose(list);
  }
  return apartmentsOnly ? null : choose(pool);
}
