/**
 * [武器] 武器的資料（名稱、外觀都是原創的，沒有真實的品牌或型號）。
 *
 *   kind     melee 近戰｜gun 槍
 *   damage   打中一次扣多少生命（路人、警察都是 100）；打到頭 ×HEADSHOT
 *   range    近戰：揮得到多遠（公尺）；槍：子彈飛多遠
 *   rate     兩次攻擊至少隔幾秒
 *   mag      彈匣裝幾發；reload 換彈匣幾秒；auto 按住連發
 *   spread   子彈散開的角度（弧度；跑步時加倍）
 *   ammo     一盒子彈：{ count 發數, price 價錢 }
 *   loud     槍聲傳多遠（公尺）：這個範圍內的人都會嚇到逃跑；看得到你的人才算目擊者
 */
export const HEADSHOT = 2.6;

export const WEAPONS = [
  {
    id: 'bat',
    name: '鋁製球棒',
    short: '球棒',
    kind: 'melee',
    price: 900,
    damage: 34,
    range: 2.1,
    rate: 0.75,
    loud: 14,
    detail: '近戰，揮一下 34 傷害，會把人打倒',
  },
  {
    id: 'knife',
    name: '「刃狐」折疊刀',
    short: '刀',
    kind: 'melee',
    price: 1800,
    damage: 55,
    range: 1.8,
    rate: 0.5,
    loud: 10,
    detail: '近戰，刺一下 55 傷害，比較安靜',
  },
  {
    id: 'pistol',
    name: '「黑隼」手槍',
    short: '手槍',
    kind: 'gun',
    price: 12000,
    damage: 34,
    range: 90,
    rate: 0.26,
    mag: 12,
    reload: 1.3,
    spread: 0.012,
    ammo: { count: 24, price: 400 },
    start: 36,
    loud: 70,
    detail: '一個彈匣 12 發，每發 34 傷害（打頭更痛）',
  },
  {
    id: 'smg',
    name: '「旋風」衝鋒槍',
    short: '衝鋒槍',
    kind: 'gun',
    price: 38000,
    damage: 21,
    range: 70,
    rate: 0.085,
    mag: 30,
    reload: 1.9,
    auto: true,
    spread: 0.03,
    ammo: { count: 60, price: 900 },
    start: 90,
    loud: 90,
    detail: '按住連發，一個彈匣 30 發，每發 21 傷害',
  },
];

export const WEAPON = Object.fromEntries(WEAPONS.map((w) => [w.id, w]));
