/**
 * 衣服（家裡的衣櫃）：colors 會傳給 CharacterModel.setColors（沒寫到的部位用原本的顏色；null = 原本的衣服）。
 * starter: true 的衣服一開始就在衣櫃裡；之後服飾店賣的衣服用 PlayerLife.addClothes(id) 放進衣櫃。
 * 存檔的 outfit 欄位記的是 id。
 */
export const OUTFITS = [
  { id: 'explorer', name: '橘色探險外套', detail: '原本的衣服：橘色外套、深藍褲子', colors: null, starter: true },
  {
    id: 'tee',
    name: '白 T 恤＋牛仔褲',
    detail: '輕鬆的週末穿搭',
    colors: { jacket: '#efefea', collar: '#efefea', pants: '#3e5c86', backpack: '#4a4d52' },
    starter: true,
  },
  {
    id: 'sport',
    name: '藍色運動服',
    detail: '運動外套、黑色運動褲、橘色球鞋',
    colors: { jacket: '#2f6fd6', collar: '#ffffff', pants: '#1d1f24', shoes: '#ff7a45', backpack: '#1d1f24' },
    starter: true,
  },
  {
    id: 'hoodie',
    name: '黑色連帽外套',
    detail: '晚上逛夜市剛好',
    colors: { jacket: '#26282d', collar: '#3a3d44', pants: '#454a52', backpack: '#b8322a' },
    starter: true,
  },
];

/** 用 id 找衣服；找不到（或 null）就是原本的衣服 */
export function findOutfit(id) {
  return OUTFITS.find((outfit) => outfit.id === id) ?? OUTFITS[0];
}

/** 衣櫃裡有的衣服：一開始就有的，加上買過的（wardrobe 是存檔裡買過的衣服 id） */
export function ownedOutfits(wardrobe = []) {
  return OUTFITS.filter((outfit) => outfit.starter || wardrobe.includes(outfit.id));
}
