// [北台灣] 每棟房子是做什麼的（銀行、超商、餐廳、住宅…）：遊戲裡門口的招牌、走進去看到的室內。
// 規則和信義區一樣（build-map.mjs）：房子裡面（或 12 公尺內）有店家、公家機關就用那個，沒有就看房子的種類。
// 地點的資料來自 OpenStreetMap；商家的名字不用（遊戲裡換成虛構的），只有公家機關、學校、醫院、廟宇用真的名字。
import { buildingUse, USES } from '../../src/game/Places.js';

const CELL = 40; // 找店家用的格子（公尺）
const NEAR = 12; // 店家的點離房子這麼近，就算在那棟裡面
const NAME_MAX = 24; // 名字最多幾個字
const WEAPONS = 0.035; // 一般商店裡，幾成改成武器行（遊戲自己加的，不是地圖資料）
export const USE_NAMES = Object.keys(USES);

/** 同一棟有好幾家店：用數字大的（和 build-map.mjs 一樣） */
const PRIORITY = {
  mall: 20, police: 19, hospital: 18, bank: 17, hotel: 16, car_dealer: 15, scooter_dealer: 14, supermarket: 13, cinema: 12,
  convenience: 11, restaurant: 10, cafe: 9, clothes: 8, electronics: 7, pharmacy: 7, clinic: 6, bar: 6, books: 6, post: 6,
  fire: 6, government: 6, school: 5, temple: 5, salon: 4, store: 4, gym: 4, office: 2,
};

/** OpenStreetMap 的 amenity／shop／tourism → 遊戲裡的種類 */
const USE_OF = {};
for (const [use, values] of Object.entries({
  mall: 'mall department_store',
  police: 'police',
  bank: 'bank',
  hospital: 'hospital',
  clinic: 'clinic dentist doctors',
  pharmacy: 'pharmacy chemist',
  hotel: 'hotel hostel guest_house motel chalet apartment',
  car_dealer: 'car',
  scooter_dealer: 'motorcycle',
  supermarket: 'supermarket greengrocer deli marketplace',
  convenience: 'convenience',
  restaurant: 'restaurant fast_food food_court',
  cafe: 'cafe ice_cream bakery beverages coffee tea pastry confectionery',
  bar: 'bar pub nightclub biergarten karaoke_box karaoke',
  clothes: 'clothes shoes jewelry bag fashion boutique watches optician cosmetics perfumery sports',
  electronics: 'electronics mobile_phone computer appliance hifi camera telecommunication',
  books: 'books stationery library',
  post: 'post_office',
  fire: 'fire_station',
  cinema: 'cinema theatre arts_centre',
  school: 'school university college kindergarten',
  temple: 'place_of_worship monastery',
  government: 'townhall community_centre courthouse',
  salon: 'hairdresser beauty massage',
  gym: 'fitness_centre sports_centre',
})) for (const v of values.split(' ')) USE_OF[v] = use;
// 不是可以走進去的店：設施、景點、停車場…
const NOTHING = new Set(('bicycle_rental information parcel_locker parking_entrance artwork attraction viewpoint shelter parking prep_school language_school '
  + 'music_school driving_school cram_school museum gallery checkpoint camp_site camp_pitch atm toilets charging_station vending_machine bench recycling waste_basket waste_disposal '
  + 'waste_transfer_station post_box drinking_water water_point telephone bicycle_parking motorcycle_parking parking_space taxi fountain picnic_site vacant clock social_facility childcare '
  + 'nursing_home studio car_rental car_sharing car_wash fuel events_venue conference_centre exhibition_centre grave_yard crematorium funeral_hall place_of_mourning mortuary public_bath '
  + 'public_bookcase bbq shower locker luggage_locker telephone prison zoo aquarium theme_park alpine_hut wilderness_hut caravan_site hunting_stand ranger_station bus_station ferry_terminal '
  + 'vehicle_inspection weighbridge reception_desk security_booth security_control smoking_area photo_booth animal_shelter animal_boarding storage_rental bicycle_repair_station '
  + 'social_centre planetarium dojo coworking_space internet_cafe payment_terminal payment_centre letter_box check_point fixme').split(' '));

export function poiUse(value) {
  if (!value || NOTHING.has(value)) return null;
  return USE_OF[value] ?? 'store'; // 其他的都是商店（花店、五金行、寵物店…）
}

/** 房子的種類（building=*）：遊戲的規則（buildingUse）不認識、或不能進去的 */
const KIND_USE = { supermarket: 'supermarket', restaurant: 'restaurant', religious: 'temple', monastery: 'temple', clinic: 'clinic', sports_hall: 'gym', sports_centre: 'gym', library: 'books' };
const KIND_AS = { factory: 'industrial', manufacture: 'industrial', semidetached_house: 'house', bungalow: 'house', farm: 'house' };
const SHUT = new Set(['storage_tank', 'silo', 'transformer_tower', 'bridge', 'bunker', 'hangar', 'depot', 'ground_station', 'farm_auxiliary', 'barn', 'cabin', 'canopy', 'water_tower', 'tower', 'guardhouse', 'gatehouse',
  'container', 'tent', 'pavilion', 'gazebo', 'cowshed', 'stable', 'sty', 'digester', 'chimney', 'museum', 'train_station', 'transportation', 'triumphal_arch', 'gate', 'pagoda', 'monument']);

const middle = (p) => {
  let x = 0;
  let z = 0;
  const n = p.length / 2;
  for (let k = 0; k < p.length; k += 2) {
    x += p[k] / n;
    z += p[k + 1] / n;
  }
  return [x, z];
};
const inside = (x, z, p) => {
  let hit = false;
  for (let k = 0, n = p.length, j = n - 2; k < n; j = k, k += 2) {
    if (p[k + 1] > z !== p[j + 1] > z && x < ((p[j] - p[k]) * (z - p[k + 1])) / (p[j + 1] - p[k + 1]) + p[k]) hit = !hit;
  }
  return hit;
};
const edgeDistance = (x, z, p) => {
  let best = Infinity;
  for (let k = 0, n = p.length; k < n; k += 2) {
    const j = (k + 2) % n;
    const dx = p[j] - p[k];
    const dz = p[j + 1] - p[k + 1];
    const t = Math.max(0, Math.min(1, ((x - p[k]) * dx + (z - p[k + 1]) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(p[k] + dx * t - x, p[k + 1] + dz * t - z));
  }
  return best;
};
const key = (i, j) => i * 100003 + j;

/**
 * buildings：所有房子（{ p 外框, h, mh, style, kind 種類, name 名字, tag 店家種類 }）；points、areas：features 的資料（非同步的一筆一筆）；
 * roof：哪一種 style 只有屋頂。每一棟加上 use（USE_NAMES 的編號 + 1，0 = 不能進去）和 label（真的名字，只有公家機關…）
 */
export async function assignUses({ buildings, points, areas, roof, hash, log }) {
  // 店家的點放進格子裡
  const grid = new Map();
  const pois = [];
  for await (const p of points) {
    if (p.k !== 'poi') continue;
    const use = poiUse(p.a);
    if (!use) continue;
    const poi = { x: p.x / 10, z: p.z / 10, use, name: p.n ?? '', in: null, near: null, d: NEAR };
    pois.push(poi);
    const c = key(Math.floor(poi.x / CELL), Math.floor(poi.z / CELL));
    if (!grid.has(c)) grid.set(c, []);
    grid.get(c).push(poi);
  }
  // 校園、軍營：裡面沒有寫種類的房子
  const zones = new Map();
  const ZONE = 250;
  for await (const a of areas) {
    if (a.k !== 'campus' && a.k !== 'military') continue;
    const ring = a.rings[0].map((v) => v / 10);
    const xs = ring.filter((_, k) => k % 2 === 0);
    const zs = ring.filter((_, k) => k % 2 === 1);
    const zone = { k: a.k, n: a.n ?? '', ring };
    for (let i = Math.floor(Math.min(...xs) / ZONE); i <= Math.floor(Math.max(...xs) / ZONE); i++) {
      for (let j = Math.floor(Math.min(...zs) / ZONE); j <= Math.floor(Math.max(...zs) / ZONE); j++) {
        if (!zones.has(key(i, j))) zones.set(key(i, j), []);
        zones.get(key(i, j)).push(zone);
      }
    }
  }
  const canEnter = (b) => b.style !== roof && !(b.mh >= 3) && !SHUT.has(b.kind);
  for (const b of buildings) {
    b.use = 0;
    b.label = '';
    if (!canEnter(b)) continue;
    let x0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let z1 = -Infinity;
    for (let k = 0; k < b.p.length; k += 2) {
      x0 = Math.min(x0, b.p[k]);
      x1 = Math.max(x1, b.p[k]);
      z0 = Math.min(z0, b.p[k + 1]);
      z1 = Math.max(z1, b.p[k + 1]);
    }
    for (let i = Math.floor((x0 - NEAR) / CELL); i <= Math.floor((x1 + NEAR) / CELL); i++) {
      for (let j = Math.floor((z0 - NEAR) / CELL); j <= Math.floor((z1 + NEAR) / CELL); j++) {
        for (const q of grid.get(key(i, j)) ?? []) {
          if (q.x < x0 - NEAR || q.x > x1 + NEAR || q.z < z0 - NEAR || q.z > z1 + NEAR) continue;
          if (inside(q.x, q.z, b.p)) {
            if (!q.in || b.h < q.in.h) q.in = b; // 重疊時選比較矮的（通常是店面那棟）
          } else if (!q.in) {
            const d = edgeDistance(q.x, q.z, b.p);
            if (d < q.d) {
              q.d = d;
              q.near = b;
            }
          }
        }
      }
    }
  }
  const best = new Map(); // 房子 → 最重要的那一家
  let placed = 0;
  for (const q of pois) {
    const b = q.in ?? q.near;
    if (!b) continue;
    placed++;
    const old = best.get(b);
    if (!old || PRIORITY[q.use] > PRIORITY[old.use]) best.set(b, q);
  }
  const count = {};
  for (const b of buildings) {
    if (!canEnter(b)) continue;
    const poi = best.get(b);
    let use = KIND_USE[b.kind] ?? poiUse(b.tag);
    let name = b.name ?? '';
    if (poi && !(use && PRIORITY[use] >= PRIORITY[poi.use])) {
      use = poi.use;
      if (!USES[use].real || !name) name = poi.name;
    }
    let kind = KIND_AS[b.kind] ?? b.kind;
    if (!use) {
      const [x, z] = middle(b.p);
      const zone = zones.get(key(Math.floor(x / ZONE), Math.floor(z / ZONE)))?.find((q) => inside(x, z, q.ring));
      if (zone?.k === 'military') continue;
      if (zone && (!kind || kind === 'yes' || kind === 'school' || kind === 'university' || kind === 'college')) {
        kind = 'school';
        name = zone.n || name;
      }
    }
    let result = buildingUse({ use: use ?? undefined, kind, name, h: b.h });
    if (!result) continue;
    if (result === 'store' && hash(b.hash ?? 1) < WEAPONS) result = 'weapons';
    b.use = USE_NAMES.indexOf(result) + 1;
    if (USES[result].real) b.label = name.slice(0, NAME_MAX);
    count[result] = (count[result] ?? 0) + 1;
  }
  const list = Object.entries(count).sort((a, b) => b[1] - a[1]);
  log(`可以走進去的房子 ${list.reduce((n, [, v]) => n + v, 0)} 棟（${placed} 個店家、公家機關的點）：${list.map(([k, v]) => `${USES[k].label} ${v}`).join('、')}`);
}
