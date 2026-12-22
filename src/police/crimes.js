/**
 * [警察] 犯罪和通緝星等（評分標準）。stars：犯下這個罪會被通緝幾顆星；
 * jail：被逮捕後關幾秒；parole：假釋金（Jail.js 的 sentenceFor）。
 * 已經被通緝時再犯罪，星等 = max(現在的星等 + 1, 這個罪的星等)，最多 5 顆星。
 */
export const CRIMES = [
  { id: 'fine', stars: 1, jail: 20, parole: 500, name: '罰單逾期不繳', how: '撞車、撞到行人的罰單，3 分鐘內沒繳（手機「簡訊」、警察局、郵局、便利商店都能繳）' },
  { id: 'ramCop', stars: 1, jail: 30, parole: 1500, name: '撞警車', how: '開車撞到警車' },
  { id: 'hitCop', stars: 2, jail: 45, parole: 4000, name: '撞警察', how: '開車撞到下車追你的警察' },
  { id: 'robStore', stars: 2, jail: 60, parole: 3000, name: '搶商店', how: '在商店、餐廳的櫃台選「搶劫」' },
  { id: 'robBank', stars: 2, jail: 90, parole: 8000, name: '搶銀行', how: '在銀行、郵局的櫃台選「搶劫」（搶得比較多）' },
  { id: 'copCar', stars: 2, jail: 60, parole: 5000, name: '偷警車', how: '開走路邊或追你的警車' },
  { id: 'kidnap', stars: 3, jail: 150, parole: 15000, name: '綁架路人', how: '開車停在路人旁邊按 U，把人拉上車（再按 U 放人）' },
  { id: 'plane', stars: 3, jail: 180, parole: 20000, name: '偷開飛機', how: '坐進松山機場停機坪上的飛機（按 F）' },
  { id: 'hijack', stars: 4, jail: 240, parole: 30000, name: '劫機', how: '搭觀光飛行時走到客艙最前面按 E，闖進駕駛艙選「劫機」' }, // [劫機]
];

export const CRIME = Object.fromEntries(CRIMES.map((c) => [c.id, c]));
export const MAX_STARS = 5;
