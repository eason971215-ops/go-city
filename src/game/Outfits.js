import { wornLook } from './Belongings.js'; // [我的東西]

/**
 * 衣服、配件、髮型（家裡的衣櫃、服飾店、百貨公司、美髮店）。
 *
 * - 衣服 OUTFITS：colors 會傳給 CharacterModel.setColors（沒寫到的部位用原本的顏色；null = 原本的衣服）。
 *   starter: true 的衣服一開始就在衣櫃裡；其他的要到店裡買（shop：'street' 服飾店、'mall' 百貨公司的流行服飾專櫃），
 *   買了用 PlayerLife.addClothes(id) 放進衣櫃。存檔的 outfit 欄位記的是 id。
 * - 配件 GEAR：鞋子＋包包（百貨公司的鞋子・包包專櫃），蓋在衣服上面；存檔的 gear 欄位記 id，買過的也放在 wardrobe。
 * - 髮型 HAIR_STYLES、髮色 HAIR_COLORS：美髮店；存檔的 hair 欄位是 { style, color }。
 * 名稱都是一般的服裝名稱，沒有真實品牌。
 */
export const OUTFITS = [
  { id: 'explorer', name: '橘色探險外套', detail: '原本的衣服：橘色外套、深藍褲子', colors: null, starter: true },
  {
    id: 'tee',
    name: '白 T 恤＋牛仔褲',
    detail: '輕鬆的週末穿搭',
    colors: { top: 'tee', sleeves: 'short', jacket: '#efefea', collar: '#efefea', pants: '#3e5c86', backpack: '#4a4d52' },
    starter: true,
  },
  {
    id: 'sport',
    name: '藍色運動服',
    detail: '運動外套、黑色運動褲、橘色球鞋',
    colors: { top: 'zip', jacket: '#2f6fd6', collar: '#ffffff', pants: '#1d1f24', shoes: '#ff7a45', backpack: '#1d1f24' },
    starter: true,
  },
  {
    id: 'hoodie',
    name: '黑色連帽外套',
    detail: '晚上逛夜市剛好',
    colors: { top: 'hoodie', jacket: '#26282d', collar: '#3a3d44', pants: '#454a52', backpack: '#b8322a' },
    starter: true,
  },
  // 服飾店
  { id: 'denim', shop: 'street', price: 1280, name: '牛仔外套', detail: '經典水洗牛仔、黑色窄管褲', colors: { top: 'zip', arms: '#46689a', jacket: '#46689a', collar: '#f2efe8', pants: '#2b2f36', shoes: '#f3f3f0', backpack: '#8a5a3c' } },
  { id: 'plaid', shop: 'street', price: 990, name: '紅格紋襯衫', detail: '格紋襯衫配牛仔褲、咖啡色靴子', colors: { top: 'plaid', jacket: '#b3332b', collar: '#1d1f24', pants: '#3e5c86', shoes: '#3b2b20', backpack: '#2b2b2e' } },
  { id: 'workwear', shop: 'street', price: 1580, name: '軍綠工作外套', detail: '耐穿的工作外套、卡其工作褲', colors: { top: 'zip', jacket: '#5b6b3a', collar: '#d9cfb4', pants: '#3b3426', shoes: '#6b4a2f', backpack: '#3a3f2a' } },
  { id: 'aloha', shop: 'street', price: 880, name: '夏日花襯衫', detail: '湖水綠襯衫、米色短褲，很有夏天的感覺', colors: { top: 'shirt', sleeves: 'short', bottom: 'shorts', jacket: '#2fb6a8', collar: '#ffd24a', pants: '#d9c7a3', shoes: '#ffffff', backpack: '#e8613c' } },
  { id: 'raincoat', shop: 'street', price: 690, name: '黃色雨衣', detail: '下雨天騎車、走路都不怕', colors: { top: 'hoodie', jacket: '#ffd21f', collar: '#ffd21f', pants: '#2c3646', shoes: '#1d1f24', backpack: '#2e4b5a' } },
  { id: 'varsity', shop: 'street', price: 1680, name: '棒球外套', detail: '深藍棒球外套、白色球鞋', colors: { top: 'zip', arms: '#f2efe8', jacket: '#1f3b73', collar: '#f2efe8', pants: '#1d1f24', shoes: '#f3f3f0', backpack: '#b8322a' } },
  // [我的東西] 101 觀景台的紀念品（買了才會出現在衣櫃，不在服飾店賣）
  { id: 'souvenir101', shop: 'souvenir', price: 690, name: '觀景台紀念 T 恤', detail: '胸前有圖案的紀念 T 恤', colors: { top: 'print', sleeves: 'short', jacket: '#1f5f6b', collar: '#7fe0d0', pants: '#3e5c86', backpack: '#2e4b5a' } },
  // 百貨公司「流行服飾」專櫃
  { id: 'suit', shop: 'mall', price: 6800, name: '深藍西裝', detail: '正式場合穿（不背背包）', colors: { top: 'suit', shoe: 'leather', jacket: '#1f2a44', collar: '#ffffff', pants: '#1f2a44', shoes: '#1b1b1d', soles: '#1b1b1d', backpack: null } },
  { id: 'whitesuit', shop: 'mall', price: 7800, name: '白色西裝', detail: '白西裝、咖啡色皮鞋（不背背包）', colors: { top: 'suit', shoe: 'leather', jacket: '#efeee8', collar: '#1b1b1d', pants: '#efeee8', shoes: '#8a5a3c', backpack: null } },
  { id: 'camel', shop: 'mall', price: 5200, name: '駝色大衣', detail: '秋冬的大衣、深色長褲', colors: { top: 'suit', shoe: 'leather', jacket: '#b08a5a', collar: '#f2efe8', pants: '#2b2b2e', shoes: '#3b2b20', backpack: '#5a3c24' } },
  { id: 'tracksuit', shop: 'mall', price: 2400, name: '粉紅運動套裝', detail: '上衣、褲子同色的運動套裝', colors: { top: 'zip', jacket: '#f08bb4', collar: '#ffffff', pants: '#f08bb4', shoes: '#ffffff', backpack: '#ffffff' } },
  { id: 'leather', shop: 'mall', price: 8800, name: '黑色皮衣', detail: '帥氣的騎士皮衣、黑色靴子', colors: { top: 'zip', shoe: 'boot', jacket: '#151618', collar: '#2b2b2e', pants: '#2c3646', shoes: '#151618', backpack: '#151618' } },
];

/** 配件（鞋子＋包包）：穿在任何衣服上面 */
export const GEAR = [
  { id: 'gear-red', price: 1880, name: '紅色球鞋＋黑色背包', detail: '最百搭的組合', colors: { shoes: '#d7262b', soles: '#f3f3f0', backpack: '#1b1b1d' } },
  { id: 'gear-brief', price: 4600, name: '皮鞋＋公事包', detail: '上班族的標準配備', colors: { shoes: '#3b2318', soles: '#1b1b1d', backpack: '#5a3c24' } },
  { id: 'gear-gold', price: 3200, name: '金色球鞋＋白色背包', detail: '走在路上很顯眼', colors: { shoes: '#d8b15a', soles: '#ffffff', backpack: '#f4f4f2' } },
  { id: 'gear-hike', price: 2600, name: '登山鞋＋登山背包', detail: '去爬象山剛好', colors: { shoes: '#6b4a2f', soles: '#2b2b2b', backpack: '#2f7a3f' } },
  { id: 'gear-neon', price: 2200, name: '螢光球鞋＋橘色背包', detail: '晚上走路也看得到你', colors: { shoes: '#b6f23a', soles: '#1b1d20', backpack: '#ff7a1a' } },
];

/** 髮型（CharacterModel 的 hairStyle；樣子在 player/Anatomy.js） */
export const HAIR_STYLES = [
  { id: 'short', name: '短髮', detail: '清爽的短髮（原本的髮型）' },
  { id: 'buzz', name: '平頭', detail: '剪得很短，夏天很涼快' },
  { id: 'long', name: '長髮', detail: '留到肩膀的長髮' },
  { id: 'bun', name: '丸子頭', detail: '頭髮綁成一個丸子' },
  // [人物細緻]
  { id: 'part', name: '旁分', detail: '往旁邊梳的上班族髮型' },
  { id: 'fringe', name: '瀏海', detail: '蓋住額頭的瀏海' },
  { id: 'undercut', name: '兩側剃短', detail: '兩邊剃短、上面留長' },
  { id: 'slick', name: '油頭', detail: '往後梳的油頭' },
  { id: 'spiky', name: '刺蝟頭', detail: '抓得一根一根的' },
  { id: 'curly', name: '捲髮', detail: '一球一球的捲髮' },
  { id: 'puff', name: '爆炸頭', detail: '又圓又蓬的大捲髮' },
  { id: 'bob', name: '鮑伯頭', detail: '到下巴的短髮' },
  { id: 'wavy', name: '長捲髮', detail: '波浪長捲髮' },
  { id: 'pony', name: '馬尾', detail: '綁高高的馬尾' },
  { id: 'braids', name: '雙辮子', detail: '兩條辮子垂在胸前' },
];

/** 髮色 */
export const HAIR_COLORS = [
  { id: 'black', name: '自然黑', color: '#2a201b' },
  { id: 'brown', name: '栗棕色', color: '#5e361c' },
  { id: 'blonde', name: '亞麻金', color: '#cfa75a' },
  { id: 'red', name: '酒紅色', color: '#8a2430' },
  { id: 'gray', name: '奶奶灰', color: '#b8b6b0' },
  { id: 'blue', name: '霧藍色', color: '#3d5f8f' },
  { id: 'pink', name: '粉紅色', color: '#e07aa6' },
];

/** [外型] 膚色（我的東西 → 外型，免費換） */
export const SKIN_TONES = [
  { id: 'fair', name: '白皙', color: '#f3d0b0' },
  { id: 'light', name: '偏白', color: '#ebc29e' },
  { id: 'medium', name: '自然', color: '#e2b48d' },
  { id: 'tan', name: '小麥色', color: '#cf9a70' },
  { id: 'brown', name: '健康黝黑', color: '#a8714b' },
  { id: 'deep', name: '深色', color: '#6f4630' },
];

/** [外型] 臉型（給 Anatomy 的 morphFace：a 下巴寬、下巴長、鼻子寬、鼻子高；b 眼睛大小、眼距、眉毛高低、嘴巴寬；head 頭的寬、高、深） */
export const FACE_SHAPES = [
  { id: 'default', name: '原本的臉', detail: '一開始的樣子', face: { a: [0.02, 0.001, 0, 0.02], b: [0.04, 0, 0, 0.04], head: [1, 1, 1] } },
  { id: 'round', name: '圓臉', detail: '臉圓圓的、眼睛大', face: { a: [0.14, -0.006, 0.12, -0.1], b: [0.2, 0.002, 0.002, 0.05], head: [1.07, 0.96, 1.02] } },
  { id: 'oval', name: '瓜子臉', detail: '下巴尖、臉比較窄', face: { a: [-0.16, 0.008, -0.15, 0.15], b: [0.12, -0.002, 0.004, -0.1], head: [0.94, 1.04, 0.98] } },
  { id: 'square', name: '方臉', detail: '下巴寬、輪廓明顯', face: { a: [0.22, 0.004, 0.15, 0.2], b: [-0.08, 0.002, -0.005, 0.2], head: [1.05, 1, 1.02] } },
  { id: 'long', name: '長臉', detail: '臉比較長、鼻子挺', face: { a: [-0.06, 0.014, -0.05, 0.35], b: [-0.04, -0.003, 0.006, -0.05], head: [0.96, 1.08, 1] } },
  { id: 'soft', name: '柔和', detail: '五官小小的、很溫和', face: { a: [-0.05, -0.004, -0.25, -0.3], b: [0.1, 0.004, 0.003, -0.25], head: [1, 0.98, 1] } },
];

/** [外型] 現在的膚色和臉型 */
export function currentAppearance(appearance) {
  return {
    skin: SKIN_TONES.find((s) => s.id === appearance?.skin) ?? SKIN_TONES[2],
    face: FACE_SHAPES.find((f) => f.id === appearance?.face) ?? FACE_SHAPES[0],
  };
}

/** 用 id 找衣服；找不到（或 null）就是原本的衣服 */
export function findOutfit(id) {
  return OUTFITS.find((outfit) => outfit.id === id) ?? OUTFITS[0];
}

/** 用 id 找配件；找不到（或 null）回傳 null */
export function findGear(id) {
  return GEAR.find((gear) => gear.id === id) ?? null;
}

/** 現在的髮型和髮色（存檔沒有寫就是黑色短髮） */
export function currentHair(hair) {
  const style = HAIR_STYLES.find((s) => s.id === hair?.style) ?? HAIR_STYLES[0];
  const color = HAIR_COLORS.find((c) => c.id === hair?.color) ?? HAIR_COLORS[0];
  return { style, color };
}

/** 衣櫃裡有的衣服：一開始就有的，加上買過的（wardrobe 是存檔裡買過的衣服 id） */
export function ownedOutfits(wardrobe = []) {
  return OUTFITS.filter((outfit) => outfit.starter || wardrobe.includes(outfit.id));
}

/** 衣櫃裡有的配件（買過的） */
export function ownedGear(wardrobe = []) {
  return GEAR.filter((gear) => wardrobe.includes(gear.id));
}

/** 某家店賣的衣服：'street' 服飾店、'mall' 百貨公司 */
export function outfitsForSale(shop) {
  return OUTFITS.filter((outfit) => !outfit.starter && outfit.shop === shop);
}

/**
 * 角色現在的樣子（給 CharacterModel.setColors）：衣服 → 配件蓋在上面 → 髮型髮色。
 * data：存檔（outfit、gear、hair）。全部都是原本的樣子時回傳 null。
 */
export function lookColors(data) {
  const outfit = findOutfit(data.outfit);
  const gear = findGear(data.gear);
  const colors = { ...(outfit.colors ?? {}) };
  if (gear) Object.assign(colors, gear.colors);
  if (data.hair) {
    const { style, color } = currentHair(data.hair);
    colors.hair = color.color;
    colors.hairStyle = style.id;
  }
  if (data.appearance) {
    // [外型] 膚色、臉型
    const { skin, face } = currentAppearance(data.appearance);
    colors.skin = skin.color;
    colors.face = face.face;
  }
  const wear = wornLook(data); // [我的東西] 耳機、手錶、飾品、雨傘
  if (Object.keys(wear).length > 0) colors.wear = wear;
  return Object.keys(colors).length > 0 ? colors : null;
}
