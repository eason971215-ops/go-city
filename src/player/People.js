import { Color } from 'three';
import { pickWeighted } from '../utils/random.js';
import { clamp } from '../utils/math.js';

/**
 * [人物細緻] 每個 NPC 長什麼樣子：臉型、五官、身材、膚色、髮型、鬍子、衣服款式和顏色、配件全部分開抽。
 *
 * 不要長得太像：distinct() 抽新的人時，會和已經在附近的人一個一個比（difference），
 * 太像就重抽，抽幾次都不夠不一樣就用其中最不像的那個。
 *
 * - randomPerson(rand, 氣溫)：路人（PedestrianCrowd 的 look）
 * - completeLook(colors, rand, others)：店員、客人、乘客（CharacterModel 的 colors）：衣服照原本的，其他的補上
 */

const SKIN = ['#f6d3b3', '#f1c9a5', '#e8bd96', '#e2b48d', '#d8a57c', '#c98f66', '#b47d55', '#946142', '#744a32'];
const SKIN_WEIGHT = [2.2, 3, 3.4, 3, 2.4, 1.4, 0.8, 0.45, 0.3];
const HAIR_COLORS = [['#17130f', 34], ['#231a14', 26], ['#33241a', 14], ['#4a3324', 8], ['#6b452c', 5], ['#8d5f38', 3], ['#b5894f', 2.2], ['#7a2f2a', 1.6], ['#4b4f63', 1], ['#a2574f', 0.8], ['#7b6a9c', 0.5]];
const GREY = ['#5c5a58', '#7d7a77', '#9d9a96', '#bdbab5', '#dcd9d4'];
const HAIR_MAN = [['short', 20], ['part', 15], ['fringe', 14], ['buzz', 9], ['undercut', 11], ['slick', 7], ['spiky', 8], ['curly', 7], ['bowl', 4], ['puff', 3], ['long', 1.5], ['bun', 1]];
const HAIR_WOMAN = [['long', 17], ['wavy', 14], ['bob', 12], ['bobFringe', 11], ['pony', 14], ['bun', 7], ['lowbun', 7], ['braids', 5], ['short', 4], ['curly', 4], ['puff', 3], ['part', 3]];
const HAIR_OLD_MAN = [['balding', 34], ['short', 22], ['part', 20], ['buzz', 14], ['slick', 10]];
const HAIR_OLD_WOMAN = [['curly', 34], ['bob', 18], ['short', 20], ['lowbun', 18], ['puff', 10]];

const CLOTH = [
  '#f4f1ea', '#e9e2d0', '#dfe7ee', '#c9ced4', '#8f98a3', '#5c6470', '#2b2f36', '#17191d',
  '#3d7cc9', '#24508c', '#1f2f55', '#7fb2dd', '#5fb7c7', '#2f8f8a', '#2f9e6e', '#8fbf4d',
  '#59704a', '#a9b18a', '#f2c14e', '#e39a3b', '#d2703a', '#b8323a', '#7a2e3a', '#d94f70',
  '#eaa3b6', '#c7a3d3', '#7d5ba6', '#8a6246', '#c2a27c', '#5b4636',
];
const PANTS = ['#2c3646', '#1f2228', '#34507a', '#4b6c9c', '#7d98b8', '#4b5563', '#6b4f3a', '#c9b48a', '#a89a80', '#59604f', '#e8e4da', '#7b7f87', '#3b2f2a', '#2f4a43', '#5a2f3a'];
const SHOES = ['#f3f3f0', '#f3f3f0', '#2b2b2b', '#1b1b1d', '#6b4a32', '#3a4a6b', '#b8323a', '#d8d2c4', '#8a8f96', '#e2b13c', '#4f8f8a'];
const JACKETS = ['#2b2f36', '#17191d', '#1f3b63', '#4a5a78', '#46689a', '#6b4f3a', '#a9825a', '#59604f', '#8a8f96', '#a33a3a', '#c9b48a', '#e9e2d0', '#3f5f4a', '#6d4a7a', '#d2a23c', '#c4687e'];
const MASKS = ['#f4f6f8', '#f4f6f8', '#bcd7ea', '#bcd7ea', '#2a2b2e', '#f2c6cf', '#cfd3d6'];
const CAPS = ['#1f2228', '#2b2f36', '#f4f1ea', '#3a5a8c', '#b8323a', '#59604f', '#c9b48a', '#2f9e6e', '#d2a23c'];
const GLASSES = ['#1b1b1d', '#1b1b1d', '#5a3a26', '#a2a8ae', '#7a2e3a', '#c4a24a'];
const BAGS = ['#2b2420', '#1f2228', '#6b4a32', '#8a6a48', '#c9b48a', '#2f3e5c', '#7a2e3a', '#4f6b52', '#e2dccf'];
const SHOPPING = ['#f4f1ea', '#c8a477', '#1f2228', '#b8323a', '#2f4f6f', '#d94f70', '#e9e2d0'];
const UMBRELLAS = ['#222326', '#222326', '#1f2a44', '#1f2a44', '#b8323a', '#f2c14e', '#3d7cc9', '#2f9e6e', '#7d5ba6', '#d94f70', '#e9e2d0'];
const SCREENS = ['#8fd3ff', '#ffb7d5', '#b9f5c8', '#ffe28a', '#c9b8ff', '#ffd0a1', '#9ff0ec'];

const _a = new Color();
const _b = new Color();
const _h = { h: 0, s: 0, l: 0 };

/** 同一個顏色也要深淺不一樣 */
function shift(rand, hex, amount = 1) {
  _a.set(hex).getHSL(_h);
  return `#${_a.setHSL((_h.h + rand.range(-0.018, 0.018) * amount + 1) % 1, clamp(_h.s * rand.range(0.82, 1.12), 0, 1), clamp(_h.l + rand.range(-0.045, 0.045) * amount, 0.04, 0.95)).getHexString()}`;
}

function mix(a, b, t) {
  return `#${_a.set(a).lerp(_b.set(b), t).getHexString()}`;
}

/** 大部分的人接近平均，少數比較特別 */
const around = (rand, spread) => (rand.next() + rand.next() - 1) * spread;

/** 臉型和五官（給 Anatomy 的 morphFace）、頭的大小 */
export function randomFace(rand, woman) {
  return {
    a: [
      around(rand, 0.17) + (woman ? -0.05 : 0.05), // 下巴寬
      around(rand, 0.012) + (woman ? -0.002 : 0.002), // 下巴長
      around(rand, 0.42) + (woman ? -0.08 : 0.08), // 鼻子寬
      around(rand, 0.55) - 0.05, // 鼻子高
    ],
    b: [
      around(rand, 0.26) + (woman ? 0.08 : -0.02), // 眼睛大小
      around(rand, 0.0062), // 眼距
      around(rand, 0.0075) + (woman ? 0.0015 : -0.001), // 眉毛高低
      around(rand, 0.42), // 嘴巴寬
    ],
    head: [1 + around(rand, 0.11), 1 + around(rand, 0.1), 1 + around(rand, 0.08)],
  };
}

function randomSkin(rand) {
  const i = pickWeighted(rand, SKIN_WEIGHT.map((w, k) => [k, w]));
  return shift(rand, mix(SKIN[i], SKIN[Math.min(SKIN.length - 1, i + 1)], rand.next()), 0.35);
}

/** 性別、年紀、臉、身材、髮型、鬍子：和衣服無關的部分 */
function randomBody(rand) {
  const woman = rand.chance(0.5);
  const age = pickWeighted(rand, [['young', 62], ['middle', 24], ['old', 14]]);
  const old = age === 'old';
  const hairStyle = pickWeighted(rand, old ? (woman ? HAIR_OLD_WOMAN : HAIR_OLD_MAN) : woman ? HAIR_WOMAN : HAIR_MAN);
  const hair = old ? rand.pick(GREY) : age === 'middle' && rand.chance(0.25) ? GREY[0] : pickWeighted(rand, HAIR_COLORS);
  const heavy = pickWeighted(rand, [[0, 50], [1, 26], [2, 12], [-1, 18]]); // 瘦、普通、壯、胖
  // 上衣要蓋得住褲頭：腰、臀不能比上半身寬
  const shoulder = 1 + around(rand, 0.09) + (heavy === 1 ? 0.04 : 0);
  const belly = 1 + Math.max(0, heavy - 1) * 0.16 + (age === 'young' ? 0 : rand.range(0, 0.12));
  return {
    woman,
    age,
    skin: randomSkin(rand),
    face: randomFace(rand, woman),
    hairStyle,
    hair: shift(rand, hair, 0.5),
    beard: !woman && age !== 'young' ? (rand.chance(0.34) ? pickWeighted(rand, [['full', 4], ['goatee', 4], ['moustache', 5]]) : null) : !woman && rand.chance(0.1) ? rand.pick(['goatee', 'full']) : null,
    height: (woman ? 0.945 : 1.01) + around(rand, 0.085) - (old ? 0.025 : 0),
    width: 1 + heavy * 0.035 + around(rand, 0.045),
    shape: {
      shoulder,
      chest: Math.max(1 + heavy * 0.05 + around(rand, 0.06), belly * 0.99),
      belly,
      hip: Math.min(1 + around(rand, 0.08) + heavy * 0.025, shoulder + 0.03),
      limb: 1 + heavy * 0.05 + around(rand, 0.09),
    },
  };
}

/**
 * 路人的外表。temperature（°C）：越冷穿外套的人越多，越熱短袖、短褲、裙子越多
 */
export function randomPerson(rand, temperature = 22) {
  const t = Number.isFinite(temperature) ? temperature : 22;
  const body = randomBody(rand);
  const { woman, age } = body;
  const top = pickWeighted(
    rand,
    woman
      ? [['tee', 16], ['stripe', 9], ['print', 8], ['shirt', 10], ['blouse', 15], ['turtle', t < 20 ? 14 : 2], ['hoodie', t < 25 ? 10 : 3], ['polo', 3], ['plaid', 4]]
      : [['tee', 18], ['stripe', 7], ['print', 11], ['shirt', 15], ['polo', age === 'young' ? 6 : 16], ['plaid', 10], ['hoodie', t < 25 ? (age === 'old' ? 3 : 14) : 4], ['zip', t < 24 ? 10 : 3], ['turtle', t < 16 ? 6 : 0.5], ['suit', 5]],
  );
  const layered = top !== 'hoodie' && top !== 'zip' && top !== 'suit';
  const jacketStyle = layered && rand.chance(clamp((25 - t) / 13, 0.05, 0.85)) ? pickWeighted(rand, [['open', 10], ['blazer', 6], ['cardigan', woman ? 9 : 4], ['puffer', t < 16 ? 12 : 1], ['vest', 3]]) : null;
  const shirt = top === 'suit' ? shift(rand, rand.pick(['#1f2a44', '#2b2f36', '#4b5563', '#17191d', '#5b4636']), 0.6) : shift(rand, rand.pick(CLOTH));
  let accent = shift(rand, rand.pick(CLOTH));
  if (top === 'suit') accent = rand.pick(['#f6f5f1', '#dfe7f2', '#f0e0e2']);
  else if (top === 'stripe' && rand.chance(0.6)) accent = '#f4f1ea';
  const short = !jacketStyle && ['tee', 'stripe', 'print', 'polo', 'blouse', 'shirt', 'plaid'].includes(top) && rand.chance(clamp((t - 15) / 10, 0.04, 0.9));
  const jacket = jacketStyle ? shift(rand, rand.pick(JACKETS)) : null;

  // 下半身
  const skirt = woman && top !== 'hoodie' && rand.chance(clamp(0.18 + (t - 12) / 45, 0.12, 0.42)) ? pickWeighted(rand, [['pleated', 5], ['straight', 4], ['long', 5]]) : null;
  const shorts = !skirt && top !== 'suit' && age !== 'old' && rand.chance(clamp((t - 20) / 14, 0.02, 0.42));
  const wide = !skirt && !shorts && rand.chance(woman ? 0.35 : 0.2);
  const pants = top === 'suit' ? shirt : shift(rand, rand.pick(skirt ? CLOTH : PANTS));
  const shoe = top === 'suit' ? 'leather' : pickWeighted(rand, [['sneaker', 12], ['leather', woman ? 1 : 3], ['heel', woman && skirt ? 6 : 0.01], ['boot', t < 20 ? 3 : 0.8]]);

  // 配件
  const phone = rand.chance(0.15);
  const covered = !['short', 'buzz', 'fringe', 'long', 'wavy', 'bob', 'braids', 'balding'].includes(body.hairStyle); // 太蓬的髮型不戴帽子
  const cap = !covered && rand.chance(0.12) ? rand.pick(CAPS) : null;
  const carry = pickWeighted(rand, [[null, 52], ['bag', 24], ['backpack', 24]]);
  const { skin } = body;
  const look = {
    ...body,
    top,
    shirt,
    accent,
    jacket,
    jacketStyle,
    sleeves: short ? 'short' : jacketStyle === 'puffer' ? 'puffy' : 'long',
    bottom: skirt ? 'skirt' : shorts ? 'shorts' : wide ? 'wide' : 'pants',
    skirt,
    pants,
    shoe,
    shoes: shoe === 'sneaker' ? shift(rand, rand.pick(SHOES), 0.4) : shift(rand, rand.pick(['#1b1b1d', '#3b2318', '#6b4a32', '#7a2e3a']), 0.4),
    mask: rand.chance(0.17) ? rand.pick(MASKS) : null,
    cap,
    glasses: rand.chance(age === 'young' ? 0.24 : 0.42) ? rand.pick(GLASSES) : null,
    bag: carry === 'bag' ? shift(rand, rand.pick(BAGS), 0.5) : null,
    backpack: carry === 'backpack' ? shift(rand, rand.pick([...BAGS, '#3d7cc9', '#b8323a', '#e39a3b']), 0.5) : null,
    shopping: !phone && rand.chance(0.15) ? rand.pick(SHOPPING) : null,
    phone,
    screen: phone ? rand.pick(SCREENS) : null,
    umbrella: rand.chance(0.6) ? rand.pick(UMBRELLAS) : null, // 有帶傘的人下雨時會撐傘，沒帶的會趕路
    ...clothColors({ skin, shirt, jacket, short, pants, bottom: skirt ? 'skirt' : shorts ? 'shorts' : 'pants', jacketStyle }),
  };
  return withRole(look, rand, t);
}

// ---------------------------------------------------------------------------
// [職業] 一部分路人有職業：看衣服、帽子、拿的東西就知道是做什麼的。
// 膚色、長相、性別還是隨機抽（和職業無關），只有衣服和配件照職業換。

const HAT_HAIR_MAN = ['short', 'buzz', 'part', 'fringe', 'undercut', 'slick']; // 戴帽子不會穿出來的髮型
const HAT_HAIR_WOMAN = ['long', 'bob', 'bobFringe', 'lowbun', 'braids', 'short'];
const SUNGLASSES = '#0e0f12';

/** 戴帽子時換成蓋得住的髮型 */
function hatHair(look, rand) {
  const ok = look.woman ? HAT_HAIR_WOMAN : HAT_HAIR_MAN;
  if (!ok.includes(look.hairStyle)) look.hairStyle = rand.pick(ok);
}

/** 只換衣服的一部分，其他的照原本的；最後重算袖子、腿的顏色 */
function dress(look, rand, o) {
  Object.assign(look, { jacket: null, jacketStyle: null, cap: null, mask: null, shopping: null, briefcase: null, ball: null, chain: null }, o);
  if (look.bottom !== 'skirt') look.skirt = null;
  if (look.hat) hatHair(look, rand);
  if (look.ball || look.briefcase) {
    look.phone = false;
    look.screen = null;
  }
  Object.assign(look, clothColors({ skin: look.skin, shirt: look.shirt, jacket: look.jacket, short: look.sleeves === 'short', pants: look.pants, bottom: look.bottom === 'wide' ? 'pants' : look.bottom, jacketStyle: look.jacketStyle }));
  return look;
}

/** 各種職業：weight 多常見；ok 誰可以（年紀、性別）；make 換衣服 */
const ROLES = [
  {
    id: 'office', name: '上班族', weight: 9, ok: (l) => l.age !== 'old',
    make: (l, r) => dress(l, r, { top: r.pick(['shirt', 'shirt', 'blouse']), shirt: shift(r, r.pick(['#dfe9f5', '#f4f3ef', '#cfdcec', '#eef0f2']), 0.4), accent: '#f4f3ef', sleeves: r.chance(0.3) ? 'short' : 'long', bottom: l.woman && r.chance(0.4) ? 'skirt' : 'pants', skirt: 'straight', pants: shift(r, r.pick(['#1f2228', '#2c3646', '#3b3f46', '#4b5563']), 0.4), shoe: 'leather', shoes: '#1b1b1d', tie: !l.woman && r.chance(0.35) ? shift(r, r.pick(['#1f3b63', '#7a2e3a', '#3a3f46']), 0.4) : null, phone: r.chance(0.45), backpack: r.chance(0.35) ? '#2b2f36' : null, bag: null }),
  },
  {
    id: 'business', name: '商務人士', weight: 5, ok: (l) => l.age !== 'old',
    make: (l, r) => {
      const suit = shift(r, r.pick(['#1f2228', '#1f2a44', '#2b2f36', '#3b3f46']), 0.4);
      return dress(l, r, { top: 'suit', shirt: suit, accent: r.pick(['#f6f5f1', '#dfe7f2']), pants: suit, bottom: 'pants', sleeves: 'long', shoe: 'leather', shoes: '#141416', glasses: r.chance(0.4) ? SUNGLASSES : l.glasses, briefcase: r.chance(0.6) ? r.pick(['#2b2420', '#1b1b1d', '#5a3c24']) : null, backpack: null, bag: null });
    },
  },
  {
    id: 'worker', name: '工地工人', weight: 3, ok: (l) => l.age !== 'old',
    make: (l, r) => dress(l, r, { top: r.pick(['tee', 'polo', 'shirt']), shirt: shift(r, r.pick(['#3b3f46', '#5c6470', '#2b2f36', '#59604f', '#8f98a3']), 0.5), sleeves: r.chance(0.6) ? 'short' : 'long', jacket: r.pick(['#ff7a1a', '#ff8c1f', '#d4f02a', '#c6f03a']), jacketStyle: 'safety', hat: 'hardhat', hatColor: r.pick(['#f6c21c', '#f6c21c', '#f4f4f0', '#ff8a1c', '#3d7cc9']), bottom: 'pants', pants: shift(r, r.pick(['#59604f', '#6b5a3e', '#4b4f45', '#3b4a5c']), 0.5), shoe: 'boot', shoes: shift(r, '#6b4a2f', 0.5), glasses: null, backpack: null, bag: null, umbrella: null }),
  },
  {
    id: 'police', name: '警察', weight: 1.5, ok: (l) => l.age !== 'old',
    make: (l, r) => dress(l, r, { top: 'shirt', shirt: '#26324f', accent: '#26324f', sleeves: r.chance(0.5) ? 'short' : 'long', hat: 'police', hatColor: '#1f2a44', bottom: 'pants', pants: '#1c2233', shoe: 'leather', shoes: '#111214', glasses: r.chance(0.2) ? SUNGLASSES : null, backpack: null, bag: null, phone: false, screen: null }),
  },
  {
    id: 'doctor', name: '醫生', weight: 1.5, ok: (l) => l.age !== 'old',
    make: (l, r) => dress(l, r, { top: 'shirt', shirt: shift(r, r.pick(['#cfdcec', '#dfe9f5', '#f4f3ef']), 0.3), sleeves: 'long', jacket: '#f6f6f3', jacketStyle: 'labcoat', tie: !l.woman && r.chance(0.6) ? shift(r, r.pick(['#1f3b63', '#3a3f46', '#7a2e3a']), 0.4) : null, stethoscope: '#ffffff', bottom: 'pants', pants: shift(r, r.pick(['#1f2228', '#2c3646', '#4b5563']), 0.4), shoe: 'leather', shoes: '#1b1b1d', backpack: null, bag: null }),
  },
  {
    id: 'student', name: '學生', weight: 6, ok: (l) => l.age === 'young',
    make: (l, r) => {
      const navy = shift(r, r.pick(['#1f2a44', '#24304f', '#3a4a6b']), 0.3);
      return dress(l, r, { top: 'shirt', shirt: '#f6f6f3', accent: '#f6f6f3', sleeves: r.chance(0.6) ? 'short' : 'long', bowtie: l.woman ? r.pick([navy, '#8c2f3a']) : null, tie: !l.woman && r.chance(0.3) ? navy : null, bottom: l.woman ? 'skirt' : 'pants', skirt: 'pleated', pants: l.woman ? navy : shift(r, r.pick(['#1f2a44', '#c9b48a', '#2b2f36']), 0.3), shoe: 'leather', shoes: '#1b1b1d', backpack: shift(r, r.pick(['#1f2228', '#2f3e5c', '#3d7cc9', '#7a2e3a']), 0.4), bag: null, glasses: l.glasses });
    },
  },
  {
    id: 'delivery', name: '外送員', weight: 2, ok: (l) => l.age !== 'old',
    make: (l, r) => {
      const color = r.pick(['#c8322f', '#e2552b', '#2f9e6e', '#d94f70', '#f2c14e']);
      return dress(l, r, { top: 'zip', shirt: color, accent: '#1f2228', sleeves: 'long', cap: r.chance(0.6) ? color : null, deliveryBox: color, bottom: 'pants', pants: '#1f2228', shoe: 'sneaker', shoes: shift(r, r.pick(['#f3f3f0', '#b8323a', '#1b1b1d']), 0.3), backpack: null, bag: null });
    },
  },
  {
    id: 'tourist', name: '觀光客', weight: 3,
    make: (l, r) => dress(l, r, { top: r.pick(['tee', 'print', 'blouse', 'shirt']), shirt: shift(r, r.pick(['#f4f1ea', '#e9e2d0', '#7fb2dd', '#f2c14e', '#eaa3b6', '#8fbf4d'])), sleeves: 'short', hat: r.chance(0.6) ? 'sunhat' : null, hatColor: r.pick(['#d9c08a', '#e8d6a8', '#c9a46a', '#f1ead8']), cap: r.chance(0.3) ? r.pick(CAPS) : null, camera: r.chance(0.75) ? '#ffffff' : null, bottom: l.woman ? r.pick(['skirt', 'shorts', 'wide']) : r.pick(['shorts', 'pants']), skirt: 'long', pants: shift(r, r.pick(['#c9b48a', '#e8e4da', '#7d98b8', '#a89a80', '#e9e2d0'])), shoe: 'sneaker', shoes: '#f3f3f0', glasses: r.chance(0.5) ? SUNGLASSES : l.glasses, backpack: r.chance(0.5) ? shift(r, r.pick(BAGS), 0.4) : null, umbrella: null }),
  },
  {
    id: 'athlete', name: '運動員', weight: 2, ok: (l) => l.age === 'young',
    make: (l, r) => {
      const color = r.pick(['#c8322f', '#1f4fa8', '#1d1f24', '#f2c14e', '#2f9e6e', '#7d5ba6']);
      return dress(l, r, { top: r.pick(['tee', 'stripe']), shirt: color, accent: '#f4f4f2', sleeves: 'short', bottom: 'shorts', pants: color, shoe: 'sneaker', shoes: r.pick(['#f3f3f0', '#1b1b1d', '#e2b13c']), ball: '#ffffff', glasses: null, backpack: null, bag: null, umbrella: null });
    },
  },
  {
    id: 'biker', name: '重機騎士', weight: 1.5, ok: (l) => l.age !== 'old',
    make: (l, r) => dress(l, r, { top: r.pick(['tee', 'print']), shirt: shift(r, r.pick(['#1b1c1f', '#2b2f36', '#3b3f46']), 0.3), accent: '#9a9a9a', sleeves: r.chance(0.5) ? 'short' : 'long', jacket: '#16171a', jacketStyle: 'vest', bottom: 'pants', pants: shift(r, r.pick(['#1f2228', '#2c3646', '#34507a']), 0.3), shoe: 'boot', shoes: '#141416', glasses: r.chance(0.6) ? SUNGLASSES : l.glasses, beard: !l.woman && r.chance(0.4) ? r.pick(['goatee', 'full']) : l.beard, backpack: null, bag: null }),
  },
  {
    id: 'street', name: '街頭穿搭', weight: 2.5, ok: (l) => l.age === 'young',
    make: (l, r) => dress(l, r, { top: 'hoodie', shirt: shift(r, r.pick(['#1b1c1f', '#2b2f36', '#5c6470', '#8f98a3', '#e9e2d0']), 0.3), sleeves: 'long', hat: r.chance(0.35) ? 'beanie' : null, hatColor: shift(r, r.pick(['#1b1c1f', '#3b3f46', '#7a2e3a', '#59604f']), 0.3), cap: r.chance(0.3) ? r.pick(CAPS) : null, chain: r.chance(0.5) ? r.pick(['#c9ced4', '#d8b25a']) : null, bottom: 'wide', pants: shift(r, r.pick(['#1f2228', '#2b2f36', '#59604f', '#3b3f46']), 0.3), shoe: 'sneaker', shoes: '#f3f3f0', backpack: r.chance(0.3) ? '#1b1c1f' : null }),
  },
  {
    id: 'boss', name: '白西裝大老闆', weight: 0.6, ok: (l) => l.age !== 'young',
    make: (l, r) => dress(l, r, { top: 'suit', shirt: r.pick(['#efeee8', '#e9e2d0', '#d8cfbd']), accent: r.pick(['#2b2f36', '#3b2f2a']), pants: '#efeee8', bottom: 'pants', sleeves: 'long', shoe: 'leather', shoes: '#c9b48a', glasses: SUNGLASSES, chain: '#d8b25a', backpack: null, bag: null }),
  },
  {
    id: 'grandma', name: '阿嬤', weight: 4, ok: (l) => l.age === 'old' && l.woman,
    make: (l, r) => dress(l, r, { top: r.pick(['blouse', 'turtle', 'shirt']), shirt: shift(r, r.pick(['#f4f1ea', '#e9e2d0', '#eaa3b6'])), jacket: shift(r, r.pick(['#7d5ba6', '#6d4a7a', '#a33a3a', '#46689a', '#8a6246'])), jacketStyle: 'cardigan', sleeves: 'long', bottom: 'skirt', skirt: 'long', pants: shift(r, r.pick(['#5a2f3a', '#3b2f2a', '#6b4f3a', '#4b3a5c'])), shoe: 'leather', shoes: '#3b2318', bag: shift(r, r.pick(['#6b4a32', '#8a6a48', '#2b2420']), 0.4), backpack: null }),
  },
  {
    id: 'fashion', name: '時尚打扮', weight: 3, ok: (l) => l.age === 'young' && l.woman,
    make: (l, r) => dress(l, r, { top: r.pick(['tee', 'blouse', 'turtle']), shirt: shift(r, r.pick(['#17191d', '#f4f1ea', '#d94f70', '#eaa3b6', '#c7a3d3'])), sleeves: 'short', bottom: r.pick(['shorts', 'skirt']), skirt: 'pleated', pants: shift(r, r.pick(['#4b6c9c', '#7d98b8', '#17191d', '#f4f1ea']), 0.4), shoe: r.chance(0.5) ? 'heel' : 'sneaker', shoes: r.pick(['#f3f3f0', '#1b1b1d', '#d8d2c4']), glasses: r.chance(0.35) ? SUNGLASSES : null, bag: shift(r, r.pick(BAGS), 0.4), backpack: null }),
  },
];
export const ROLE_NAMES = Object.fromEntries(ROLES.map((role) => [role.id, role.name]));

/** 大約四成的路人有職業（冷天、熱天只影響原本的穿搭） */
function withRole(look, rand) {
  if (!rand.chance(0.42)) return look;
  const options = ROLES.filter((role) => !role.ok || role.ok(look)).map((role) => [role, role.weight]);
  const role = pickWeighted(rand, options);
  role.make(look, rand);
  look.role = role.id;
  return look;
}

/** 袖子、手臂、腿各是什麼顏色（從衣服算出來） */
function clothColors({ skin, shirt, jacket, short, pants, bottom, jacketStyle }) {
  const sleeve = jacket && jacketStyle !== 'vest' ? jacket : shirt;
  return {
    arm: sleeve, // 上臂
    sleeve: short ? skin : sleeve, // 前臂：短袖就是皮膚
    thigh: bottom === 'skirt' ? skin : pants,
    legs: bottom === 'pants' ? pants : skin, // 小腿：短褲、裙子露出來
  };
}

/** 換上制服（警察、公車司機、機車騎士）：長袖、長褲，其他的（臉、髮型、身材）不變 */
export function inUniform(look, { shirt, pants, top = 'shirt', accent = shirt }) {
  return {
    ...look,
    top,
    shirt,
    accent,
    pants,
    jacket: null,
    jacketStyle: null,
    sleeves: 'long',
    bottom: 'pants',
    skirt: null,
    backpack: null,
    hat: null, // [職業] 職業的配件拿掉
    tie: null,
    bowtie: null,
    stethoscope: null,
    camera: null,
    chain: null,
    deliveryBox: null,
    briefcase: null,
    ball: null,
    ...clothColors({ skin: look.skin, shirt, jacket: null, short: false, pants, bottom: 'pants', jacketStyle: null }),
  };
}

/**
 * 店員、客人、乘客：colors 裡有寫的（制服、外套顏色…）照用，沒寫的臉、髮型、身材、款式補上。
 * 假人模特兒（plain: true）和玩家不用。others：同一個地方已經有的人（不要長得太像）
 */
export function completeLook(colors, rand, others = []) {
  if (!colors || colors.plain) return colors;
  const make = () => {
    const body = randomBody(rand);
    const { woman } = body;
    const uniform = colors.uniform === true;
    const top = colors.top ?? (uniform ? rand.pick(['shirt', 'polo']) : pickWeighted(rand, woman ? [['tee', 5], ['stripe', 3], ['shirt', 4], ['blouse', 6], ['hoodie', 3], ['turtle', 3], ['print', 3], ['zip', 2]] : [['tee', 5], ['stripe', 3], ['shirt', 5], ['polo', 5], ['hoodie', 4], ['plaid', 4], ['print', 4], ['zip', 4], ['suit', 1.5]]));
    const jacket = uniform ? colors.jacket : shift(rand, colors.jacket ?? rand.pick(CLOTH));
    const collar = top === 'suit' ? '#f4f3ef' : ['stripe', 'plaid', 'print', 'blouse'].includes(top) ? shift(rand, rand.pick(CLOTH)) : (colors.collar ?? '#f2efe8');
    const bottom = uniform || top === 'suit' ? 'pants' : pickWeighted(rand, [['pants', 60], ['wide', 18], ['shorts', 12], ['skirt', woman ? 34 : 0.001]]);
    return {
      ...body,
      ...colors,
      skin: body.skin,
      hair: body.hair,
      jacket,
      collar,
      top,
      sleeves: top !== 'hoodie' && top !== 'zip' && top !== 'suit' && top !== 'turtle' && rand.chance(0.45) ? 'short' : 'long',
      bottom,
      skirt: bottom === 'skirt' ? rand.pick(['pleated', 'straight', 'long']) : null,
      pants: uniform || top === 'suit' ? (top === 'suit' && !uniform ? jacket : (colors.pants ?? '#2c3646')) : shift(rand, colors.pants ?? rand.pick(PANTS)),
      shoes: uniform ? (colors.shoes ?? '#1b1b1d') : shift(rand, rand.pick(SHOES), 0.4),
      shoe: uniform || top === 'suit' ? 'leather' : 'sneaker',
      glasses: rand.chance(body.age === 'young' ? 0.24 : 0.42) ? rand.pick(GLASSES) : null,
      backpack: colors.backpack ?? null,
      npc: true,
    };
  };
  return distinct(make, others);
}

// ---------------------------------------------------------------------------
// 不要長得太像

const tones = new Map(); // 算過的顏色記下來（每抽一個人要比幾百次）
/** 顯示卡用的線性顏色 → 比較接近眼睛感覺的數字 */
function tone(hex) {
  let t = tones.get(hex);
  if (!t) {
    if (tones.size > 4000) tones.clear();
    _a.set(hex);
    tones.set(hex, (t = [Math.sqrt(_a.r), Math.sqrt(_a.g), Math.sqrt(_a.b)]));
  }
  return t;
}

function colorGap(a, b) {
  if (!a || !b) return a === b ? 0 : 1;
  const p = tone(a);
  const q = tone(b);
  const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  return Math.min(1, d / 0.55);
}

/** 兩個人差多少：0 一模一樣，2 左右就一眼分得出來 */
export function difference(p, q) {
  let d = 0;
  // 遠遠看最明顯的：髮型、髮色、上衣、褲子
  d += p.hairStyle === q.hairStyle ? 0 : 0.75;
  d += 0.35 * colorGap(p.hair, q.hair);
  d += (p.top ?? '') === (q.top ?? '') ? 0 : 0.35;
  d += 0.9 * colorGap(p.jacket ?? p.shirt, q.jacket ?? q.shirt);
  d += 0.45 * colorGap(p.pants, q.pants);
  d += (p.bottom ?? '') === (q.bottom ?? '') ? 0 : 0.3;
  d += p.woman === q.woman ? 0 : 0.35;
  d += 0.35 * colorGap(p.skin, q.skin);
  d += (p.beard ?? null) === (q.beard ?? null) ? 0 : 0.35;
  d += Boolean(p.glasses) === Boolean(q.glasses) ? 0 : 0.2;
  d += Boolean(p.cap) === Boolean(q.cap) ? 0 : 0.25;
  d += Math.min(0.4, Math.abs((p.height ?? 1) - (q.height ?? 1)) * 4);
  d += Math.min(0.3, Math.abs((p.width ?? 1) - (q.width ?? 1)) * 3);
  // 近看的臉
  if (p.face && q.face) {
    const { a, b, head } = p.face;
    const o = q.face;
    d += Math.min(0.7, Math.abs(a[0] - o.a[0]) * 1.6 + Math.abs(a[1] - o.a[1]) * 14 + Math.abs(a[2] - o.a[2]) * 0.5 + Math.abs(a[3] - o.a[3]) * 0.45 + Math.abs(b[0] - o.b[0]) * 0.8 + Math.abs(b[1] - o.b[1]) * 30 + Math.abs(b[3] - o.b[3]) * 0.4 + Math.abs(head[0] - o.head[0]) + Math.abs(head[1] - o.head[1]));
  }
  return d;
}

export const ENOUGH = 1.9; // 和附近最像的那個人至少要差這麼多

/** 抽一個和 others 都不像的人 */
export function distinct(make, others, tries = 14) {
  let best = null;
  let gap = -1;
  for (let i = 0; i < tries; i++) {
    const look = make();
    let nearest = Infinity;
    for (const other of others) if (other) nearest = Math.min(nearest, difference(look, other));
    if (nearest > gap) {
      gap = nearest;
      best = look;
    }
    if (nearest >= ENOUGH) break;
  }
  return best;
}

