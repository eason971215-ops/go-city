import { createRandom } from '../utils/random.js';

/**
 * 地點的種類：每棟建築依照真實的商家資料（OpenStreetMap）決定是銀行、超商、餐廳…，
 * 沒有資料的依照建築種類（公寓、辦公大樓、學校…）推測。
 *
 *   label   招牌與選單上的名稱
 *   icon    小地圖上的字
 *   color   小地圖圖示的顏色
 *   sign    門口招牌 [底色, 字色]（沒有寫就不掛招牌）
 *   real    公家機關與地標：顯示真實名稱；商家一律用虛構的名字
 */
export const USES = {
  bank: { label: '銀行', icon: '$', color: '#3f8cff', sign: ['#1d4fa8', '#ffffff'] },
  police: { label: '警察局', icon: '警', color: '#4f7dff', sign: ['#0d2f7a', '#ffffff'], real: true },
  hospital: { label: '醫院', icon: '+', color: '#ff4d5e', sign: ['#ffffff', '#d8202f'], real: true },
  clinic: { label: '診所', icon: '+', color: '#ff7a86', sign: ['#ffffff', '#d8202f'] },
  pharmacy: { label: '藥局', icon: '藥', color: '#3ccf8e', sign: ['#1c8a57', '#ffffff'] },
  mall: { label: '百貨公司', icon: '購', color: '#ff7ad9', sign: ['#2b1a3a', '#ffd6f4'] },
  convenience: { label: '便利商店', icon: '超', color: '#3ddc84', sign: ['#0f8a4a', '#ffffff'] },
  supermarket: { label: '超市', icon: '市', color: '#7ed957', sign: ['#2f7a1f', '#ffffff'] },
  restaurant: { label: '餐廳', icon: '食', color: '#ffa53a', sign: ['#b5411c', '#fff2d6'] },
  cafe: { label: '咖啡店', icon: '啡', color: '#c98a55', sign: ['#4a2c1a', '#f6e3c8'] },
  bar: { label: '酒吧', icon: '酒', color: '#b06cff', sign: ['#1c1030', '#ff9df2'] },
  clothes: { label: '服飾店', icon: '衣', color: '#ff6fa8', sign: ['#ffffff', '#222222'] },
  electronics: { label: '3C 賣場', icon: '電', color: '#5ad1ff', sign: ['#0a2a44', '#7fe3ff'] },
  books: { label: '書店', icon: '書', color: '#d9b36c', sign: ['#3b2a14', '#f3dfb0'] },
  store: { label: '商店', icon: '店', color: '#e6c74a', sign: ['#f4f1e8', '#333333'] },
  car_dealer: { label: '汽車展示中心', icon: '車', color: '#ff3b3b', sign: ['#111111', '#ff4040'] },
  scooter_dealer: { label: '機車行', icon: '機', color: '#ff8c3b', sign: ['#ffcc00', '#111111'] },
  hotel: { label: '旅館', icon: '宿', color: '#9a8cff', sign: ['#20184a', '#e8e0ff'] },
  post: { label: '郵局', icon: '郵', color: '#2fa84f', sign: ['#1f7a3a', '#ffffff'], real: true },
  fire: { label: '消防局', icon: '消', color: '#ff2a2a', sign: ['#b31212', '#ffffff'], real: true },
  government: { label: '公家機關', icon: '公', color: '#8fa3bf', sign: ['#2b3a52', '#ffffff'], real: true },
  school: { label: '學校', icon: '校', color: '#f2d24a', sign: ['#2b3a52', '#ffffff'], real: true },
  temple: { label: '廟宇', icon: '廟', color: '#ff5533', sign: ['#8a1a10', '#ffd34a'], real: true },
  cinema: { label: '電影院', icon: '影', color: '#ff4f9a', sign: ['#111111', '#ffd700'] },
  gym: { label: '健身房', icon: '健', color: '#ff9147', sign: ['#111111', '#ff9147'] },
  salon: { label: '美髮店', icon: '髮', color: '#ff9ad5', sign: ['#ffffff', '#d64a9a'] },
  office: { label: '辦公大樓', icon: '', color: '#9aa4b2' },
  home: { label: '住宅', icon: '', color: '#9aa4b2' },
  station: { label: '捷運站', icon: 'M', color: '#1e90ff', sign: ['#0b4f9c', '#ffffff'], real: true },
  airport: { label: '機場航廈', icon: '機', color: '#3aa0ff', sign: ['#0d3b66', '#ffffff'], real: true }, // [交通] 松山機場
  weapons: { label: '武器行', icon: '武', color: '#ff7a2a', sign: ['#151515', '#ff8a2a'] }, // [武器] 刀、球棒、槍、子彈（addWeaponShops 從一般商店挑幾間）
};

/**
 * [車行] 真實地圖上的汽車行都離市中心很遠：在 (x, z) 附近挑兩間夠大的一般商店改成汽車展示中心（每次都一樣）
 */
export function addCarDealers(buildings, x, z) {
  const center = (b) => {
    let cx = 0;
    let cz = 0;
    for (let i = 0; i < b.ring.length; i += 2) {
      cx += b.ring[i];
      cz += b.ring[i + 1];
    }
    const n = b.ring.length / 2;
    return { x: cx / n, z: cz / n };
  };
  const size = (b) => {
    let area = 0;
    const { ring } = b;
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) area += ring[j] * ring[i + 1] - ring[i] * ring[j + 1];
    return Math.abs(area) / 2;
  };
  const list = [];
  for (const b of buildings) {
    if (b.part || b.minH >= 3 || b.landmark) continue;
    const use = buildingUse(b);
    if (use !== 'store' && use !== 'clothes' && use !== 'electronics') continue;
    const c = center(b);
    const d = Math.hypot(c.x - x, c.z - z);
    if (d < 1100 && size(b) > 110) list.push({ b, d, ...c });
  }
  list.sort((p, q) => p.d - q.d);
  const picked = [];
  for (const item of list) {
    if (picked.length >= 3) break;
    if (picked.some((other) => Math.hypot(other.x - item.x, other.z - item.z) < 180)) continue;
    item.b.use = 'car_dealer';
    picked.push(item);
  }
  return picked.length;
}

/**
 * [武器] 在 (x, z) 附近挑幾間一般商店改成「武器行」（賣刀、球棒、槍、子彈；每次都一樣）。
 * 只改遊戲執行時的用途，不改地圖資料檔。回傳挑了幾間
 */
export function addWeaponShops(buildings, x, z, count = 4) {
  const list = [];
  for (const b of buildings) {
    if (b.part || b.minH >= 3 || b.landmark || b.name) continue;
    if (buildingUse(b) !== 'store') continue;
    let cx = 0;
    let cz = 0;
    const n = b.ring.length / 2;
    for (let i = 0; i < b.ring.length; i += 2) {
      cx += b.ring[i];
      cz += b.ring[i + 1];
    }
    cx /= n;
    cz /= n;
    const d = Math.hypot(cx - x, cz - z);
    if (d < 1600) list.push({ b, d, x: cx, z: cz });
  }
  list.sort((p, q) => p.d - q.d);
  const picked = [];
  for (const item of list) {
    if (picked.length >= count) break;
    if (picked.some((other) => Math.hypot(other.x - item.x, other.z - item.z) < 350)) continue;
    item.b.use = 'weapons';
    picked.push(item);
  }
  return picked.length;
}

/** 門口有招牌的種類（招牌貼圖上每一格的順序） */
export const SIGN_USES = Object.keys(USES).filter((use) => USES[use].sign);

/** 不能進去的建築（車庫、棚子、廁所、工地…） */
const NOT_ENTERABLE = new Set(['garage', 'garages', 'shed', 'roof', 'carport', 'hut', 'kiosk', 'toilets', 'construction', 'ruins', 'greenhouse', 'outbuilding', 'parking', 'grandstand', 'shelter', 'service', 'stadium']);

/** 這棟建築的用途：有商家資料就用，沒有就依建築種類推測；不能進去回傳 null */
export function buildingUse(b) {
  // 運動中心、體育館是健身房（地圖資料裡信義運動中心因為裡面有超商被標成超商，體育館沒有標用途）
  if (/運動中心$|^體育館$/.test(b.name ?? '')) return 'gym';
  if (b.aero === 'terminal' && !/觀景台/.test(b.name ?? '')) return 'airport'; // [交通] 航廈（裡面的商家不算）
  if (b.use) return b.use;
  const kind = b.kind;
  if (NOT_ENTERABLE.has(kind)) return null;
  switch (kind) {
    case 'apartments':
    case 'residential':
    case 'house':
    case 'detached':
    case 'terrace':
    case 'dormitory':
      return 'home';
    case 'hospital':
      return 'hospital';
    case 'school':
    case 'university':
    case 'kindergarten':
    case 'college':
      return 'school';
    case 'temple':
    case 'church':
    case 'shrine':
      return 'temple';
    case 'hotel':
      return 'hotel';
    case 'government':
    case 'public':
    case 'civic':
    case 'civil':
      return 'government';
    case 'fire_station':
      return 'fire';
    case 'retail':
      return 'store';
    case 'commercial':
    case 'office':
    case 'industrial':
    case 'warehouse':
    case 'transportation':
    case 'train_station':
      return 'office';
    default:
      return b.h < 25 ? 'home' : 'office';
  }
}

// --- 虛構的商家名稱（不使用真實品牌） ---------------------------------------
const NAMES = {
  bank: [['福星', '金橋', '綠洲', '東城', '晨光', '藍海', '永福', '和平', '城心'], ['銀行']],
  clinic: [['康寧', '安心', '仁心', '晨曦', '家安', '好日子'], ['診所', '家庭醫學科', '牙醫診所', '耳鼻喉科']],
  pharmacy: [['大樹下', '健康', '安康', '平安', '好藥師'], ['藥局', '藥妝']],
  mall: [['城市', '星光', '晴空', '流行', '綠洲', '雲端'], ['百貨', '購物中心', '廣場']],
  convenience: [['街角', '好鄰居', '轉角', '快樂', '晨光', '日日'], ['超商', '便利店', '商店']],
  supermarket: [['鮮選', '每日', '家家', '綠野', '好食'], ['超市', '生鮮超市']],
  restaurant: [['阿福', '老街', '巷口', '好味', '家常', '金湯', '小林', '大稻', '阿嬤'], ['牛肉麵', '小吃', '餐館', '食堂', '火鍋', '便當', '拉麵', '早餐店', '熱炒', '水餃館', '滷肉飯']],
  cafe: [['午後', '轉角', '豆子', '雲朵', '慢活', '貓頭鷹', '晨光'], ['咖啡', '咖啡館', '茶飲', '烘焙坊']],
  bar: [['月光', '夜貓', '霓虹', '藍調', '午夜'], ['酒吧', '小酒館', '餐酒館']],
  clothes: [['街頭', '日常', '風格', '城市', '白日', '格子'], ['服飾', '衣著', '鞋舖', '精品']],
  electronics: [['光速', '數位', '未來', '電子', '藍芽'], ['3C', '通訊', '電腦']],
  books: [['書蟲', '紙本', '小島', '燈塔'], ['書店', '文具']],
  store: [['好物', '生活', '小日子', '巷仔內', '雜貨'], ['商店', '生活館', '雜貨店', '五金行']],
  car_dealer: [['GO', '飛馳', '極速', '城市', '星辰'], ['汽車', '汽車展示中心']],
  scooter_dealer: [['風火輪', '小綿羊', '城市', '阿明', '順風'], ['機車行', '機車專賣店']],
  weapons: [['鐵衛', '黑岩', '獵鷹', '北辰', '鋼盾'], ['武器行', '防身用品社', '射擊用品店']], // [武器]
  hotel: [['晨曦', '星光', '城市', '雲頂', '旅人'], ['旅館', '飯店', '商旅']],
  cinema: [['星光', '銀河', '城市'], ['影城', '電影院']],
  gym: [['活力', '鋼鐵', '城市', '跑跑'], ['健身房', '運動中心']],
  salon: [['剪剪', '髮廊', '時尚', '小剪'], ['美髮', '髮藝', '沙龍']],
  office: [['信義', '世紀', '環球', '寶石', '城市', '雲端', '新紀元'], ['商業大樓', '金融大樓', '企業總部', '辦公大樓']],
};

/** 台北 101 等真實地標 */
const LANDMARKS = [['台北101', '台北101購物中心'], ['信義運動中心', '信義運動中心']]; // 地標、公共設施用真實名稱

function pick(rand, list) {
  return list[Math.floor(rand() * list.length)];
}

/**
 * 地點顯示的名稱：公家機關、學校、廟宇與地標用真實名稱；
 * 商家用虛構名稱（同一棟每次都一樣），後面加上路名當分店名。
 */
export function placeName(b, use, roadName = '') {
  for (const [key, name] of LANDMARKS) if ((b.poi ?? '').startsWith(key) || (b.name ?? '').startsWith(key)) return name;
  const info = USES[use];
  if (info?.real) return b.name || b.poi || `${roadName}${info.label}`;
  const parts = NAMES[use];
  if (!parts) return info?.label ?? '建築';
  const random = createRandom(b.id * 7 + 13).next;
  const name = pick(random, parts[0]) + pick(random, parts[1]);
  const branch = roadName ? roadName.replace(/[一二三四五六七八九十]段$/, '') : '';
  if (use === 'office') return name;
  return branch && use !== 'restaurant' && use !== 'bar' ? `${name} ${branch}店` : name;
}

/** 假的門牌號碼：路名 + 號（同一棟每次都一樣） */
export function placeAddress(b, roadName) {
  if (!roadName) return '';
  const random = createRandom(b.id * 31 + 5).next;
  const number = 1 + Math.floor(random() * 240);
  const lane = random() < 0.35 && !/巷|弄/.test(roadName) ? `${10 + Math.floor(random() * 50) * 2}巷` : '';
  return `${roadName}${lane}${number}號`;
}

/** 房子的價格：依照占地面積與樓層數（玩家可以買下來當新家） */
export function homePrice(area, levels) {
  const size = Math.min(area, 600) * Math.min(Math.max(levels, 1), 20);
  return Math.round((30000 + size * 18) / 1000) * 1000;
}
