import { USES } from './Places.js';
import { createRandom } from '../utils/random.js';
import { GEAR, HAIR_COLORS, HAIR_STYLES, currentHair, findGear, findOutfit, outfitsForSale, ownedGear, ownedOutfits } from './Outfits.js';
import { CAR_MODELS, DEALER_TYPES, PAINTS, RESALE, SCOOTER_TYPES, SELL_RANGE, findPaint } from './Garage.js';
import { FITNESS_MAX } from './PlayerLife.js';
import { CAR_TYPES } from '../vehicles/carTypes.js';

/** $1,234 */
export const formatMoney = (amount) => `$${Math.round(amount).toLocaleString('en-US')}`;

/** 各種店賣的吃的喝的：price 價錢、heal 回復多少生命值（虛構的一般商品名稱，不用真實品牌） */
const FOOD = {
  convenience: [
    { label: '御飯糰', price: 35, heal: 8 },
    { label: '茶葉蛋（兩顆）', price: 20, heal: 7 },
    { label: '熱狗堡', price: 45, heal: 12 },
    { label: '關東煮', price: 60, heal: 15 },
    { label: '微波便當', price: 89, heal: 25 },
    { label: '運動飲料', price: 30, heal: 5 },
  ],
  supermarket: [
    { label: '熟食便當', price: 99, heal: 28 },
    { label: '吐司麵包', price: 45, heal: 12 },
    { label: '香蕉一串', price: 59, heal: 15 },
    { label: '鮮奶', price: 95, heal: 12 },
    { label: '礦泉水', price: 20, heal: 3 },
  ],
  restaurant: [
    { label: '牛肉麵', price: 120, heal: 45 },
    { label: '滷肉飯套餐', price: 120, heal: 32 },
    { label: '炒飯', price: 50, heal: 30 },
    { label: '鍋貼（十顆）', price: 70, heal: 26 },
    { label: '小籠包（一籠）', price: 200, heal: 40 },
    { label: '珍珠奶茶', price: 50, heal: 8 },
  ],
  cafe: [
    { label: '美式咖啡', price: 90, heal: 5 },
    { label: '拿鐵', price: 130, heal: 6 },
    { label: '起司蛋糕', price: 160, heal: 14 },
    { label: '火腿蛋三明治', price: 120, heal: 18 },
  ],
  bar: [
    { label: '生啤酒', price: 150, heal: 3 },
    { label: '調酒', price: 320, heal: 3 },
    { label: '炸物拼盤', price: 280, heal: 22 },
    { label: '汽水', price: 80, heal: 3 },
  ],
};

const MEDICINE = [
  { label: '止痛藥', price: 120, heal: 15 },
  { label: '綜合維他命', price: 350, heal: 30 },
  { label: '急救包', price: 600, heal: 50 },
];

const FORTUNES = [
  ['大吉', '諸事順利，今天很適合出門走走。'],
  ['中吉', '努力會有回報，記得按時吃飯。'],
  ['小吉', '小心駕駛，平安就是福。'],
  ['吉', '出門會遇到貴人，買東西可能很划算。'],
  ['末吉', '先苦後甘，慢慢來比較快。'],
  ['凶', '今天少開快車，多走路比較好。'],
];

const BANK_STEPS = [1000, 5000];
const ER_FEE_PER_HP = 15; // 醫院急診：每少 1 點生命值收多少錢
const ER_MIN_FEE = 200;
const CLINIC_FEE = 150; // 診所看診（健保部分負擔）
const CLINIC_HEAL = 40;
const TEMPLE_DONATION = 100;
const PRAY_HEAL = 15;
const SUBSIDY = 300; // 公家機關每天可以領一次的生活補助
const REST_PRICE = 1200;
const NIGHT_PRICE = 2800;
const TICKET_PRICE = 280; // 電影票
const MOVIE_HOURS = 2;
const MOVIE_HEAL = 10; // 看完電影心情好
const OFFICE_PAY = 500; // 辦公大樓的臨時工作（每天一次）
const OFFICE_HOURS = 2;
const FIRST_AID_HEAL = 25; // 消防隊的急救包紮（免費，每天一次）
const FRIDGE_HEAL = 30; // 家裡冰箱的飯菜（免費，每天一份）
const TV_HEAL = 8; // 在家看電視休息 1 小時
const NAP_HOURS = 2; // 在家小睡

/** 一般商店、專櫃賣的東西：買了放在家裡的置物櫃（虛構的一般商品名稱，沒有真實品牌） */
const GOODS = {
  books: [
    { label: '小說', price: 380, detail: '睡前看一點' },
    { label: '漫畫', price: 120, detail: '最新一集' },
    { label: '台北旅遊書', price: 420, detail: '介紹台北的景點和小吃' },
    { label: '筆記本', price: 60 },
    { label: '鋼筆', price: 680 },
  ],
  electronics: [
    { label: '無線耳機', price: 1290 },
    { label: '行動電源', price: 690 },
    { label: '手機殼', price: 390 },
    { label: '智慧手錶', price: 5990 },
    { label: '遊戲機', price: 9980 },
    { label: '平板電腦', price: 12900 },
  ],
  store: [
    { label: '雨傘', price: 199 },
    { label: '毛巾', price: 120 },
    { label: '保溫瓶', price: 450 },
    { label: '小盆栽', price: 350 },
    { label: '工具組', price: 880 },
  ],
  cosmetics: [
    { label: '防曬乳', price: 390 },
    { label: '乳液', price: 480 },
    { label: '面膜（一盒）', price: 320 },
    { label: '香水', price: 2200 },
  ],
  jewelry: [
    { label: '銀項鍊', price: 3800 },
    { label: '金戒指', price: 18000 },
    { label: '鑽石耳環', price: 42000 },
    { label: '機械錶', price: 68000 },
  ],
  toys: [
    { label: '拼圖', price: 450 },
    { label: '絨毛玩偶', price: 590 },
    { label: '積木', price: 990 },
    { label: '模型車', price: 1280 },
  ],
  souvenir: [
    { label: '101 明信片', price: 50 },
    { label: '101 鑰匙圈', price: 180 },
    { label: '觀景台紀念 T 恤', price: 690 },
    { label: '101 大樓模型', price: 980 },
  ],
};

/** [網購] 手機外送的吃的（各種店的菜單＋藥局；from：哪一種店） */
const FROM = { convenience: '便利商店', supermarket: '超市', restaurant: '餐廳', cafe: '咖啡店', bar: '酒吧' };
export const DELIVERY_FOOD = [
  ...Object.entries(FOOD).flatMap(([use, list]) => list.map((food) => ({ ...food, from: FROM[use] ?? '' }))),
  ...MEDICINE.map((food) => ({ ...food, from: '藥局' })),
];

/** [網購] 手機買得到的用品（一般商店、專櫃的東西，同名的只列一次） */
export const GOODS_LIST = Object.values(GOODS)
  .flat()
  .filter((goods, i, all) => all.findIndex((other) => other.label === goods.label) === i);

const HAIRCUT_PRICE = 350; // 剪髮（換髮型）
const DYE_PRICE = 1200; // 染髮
const SHAMPOO_PRICE = 250; // 洗頭＋頭皮按摩
const SHAMPOO_HEAL = 8;
const GYM_PRICE = 150; // 健身一次
const GYM_PASS_PRICE = 1200; // 健身房的十次卡
const GYM_PASS_COUNT = 10;
const GYM_HEAL = 20;
const GYM_HOURS = 1;
const OBSERVATORY_PRICE = 600; // 台北 101 觀景台門票

/** 101 觀景台的望遠鏡：那個方向看得到什麼（真實的地理位置） */
const VIEWS = {
  north: '往北看：台北市政府就在腳下，遠一點是松山機場的飛機起降，天氣好可以看到陽明山',
  east: '往東看：象山和四獸山就在眼前，傍晚很多人在山上的步道看 101',
  south: '往南看：信義區的住宅和學校，遠一點是一層層的山',
  west: '往西看：國父紀念館的屋頂，再過去是台北車站和淡水河',
};

/** 電影院今天上映的電影（虛構的片名；電影院牆上的海報也用這份） */
export const MOVIES = [
  { title: '城市追緝令', genre: '動作' },
  { title: '夜市戀愛事件', genre: '愛情' },
  { title: '象山的秘密', genre: '懸疑' },
  { title: '101 號任務', genre: '冒險' },
];

/** 每種地點按 E 之後做什麼（顯示在提示上） */
const VERBS = {
  convenience: '買東西',
  supermarket: '買東西',
  restaurant: '吃飯',
  cafe: '喝咖啡',
  bar: '喝一杯',
  bank: '存款／提款',
  post: '存款／提款',
  police: '繳罰單',
  government: '補助／繳罰單',
  school: '交通安全講習',
  hospital: '治療',
  clinic: '看診',
  pharmacy: '買藥',
  temple: '拜拜',
  hotel: '休息',
  cinema: '看電影',
  office: '臨時工作',
  fire: '急救包紮',
  mall: '逛街、美食街',
  clothes: '買衣服',
  salon: '剪頭髮',
  gym: '健身',
  car_dealer: '買車、賣車',
  scooter_dealer: '買機車',
  books: '買書',
  electronics: '買 3C',
  store: '買東西',
  station: '搭捷運', // [交通]
  airport: '觀光飛行、報到櫃台', // [交通]
  weapons: '買武器、子彈', // [武器]
};

/** 地圖資料裡「宗教場所」也包含教會：教會不拜拜、不求籤，改成禱告和奉獻 */
const CHURCH_NAME = /教會|浸信|衛理|召會|聚會所|耶穌|基督|天主|教堂|禮拜|長老|聖公|福音|神召|靈糧|雅各堂/;
export const isChurch = (place) =>
  place.use === 'temple' && (place.building?.kind === 'church' || CHURCH_NAME.test(`${place.name}${place.building?.poi ?? ''}`));

/**
 * 店家與公共設施的服務：吃東西補血、銀行存提款、繳罰單、看醫生、拜拜、住旅館…
 * 每個選項都真的會改變錢、生命值或時間（不是假按鈕）。
 * 走進建築之後，在櫃台、提款機旁邊按 E 使用（openStation）；建築進不去時才在門口直接打開（open）。
 *
 * hooks：day() 遊戲裡第幾天、advanceHours(h) 時間往前跳幾小時、sleepUntil(hour) 睡到幾點；
 * 自己的家用：saveNow() 立刻存檔、clock() 現在幾點、news() 新聞、wear(id) 換衣服、summonCar() 把車叫到家門口；
 * 消費用：restyle() 換了髮型或配件之後更新角色、garage() 買的車（Garage.js）、moveHome(door) 買了房子搬家、
 * enterRoom(door, variant) 走進同一棟建築的其他房間（101 觀景台）；[交通] transit() 捷運（TransitSystem）。沒有接上的 hook，對應的櫃台就不會出現。
 */
export class Shops {
  constructor({ life, menu, hud, audio = null, seed = 1, hooks = {} }) {
    this.life = life;
    this.menu = menu;
    this.hud = hud;
    this.audio = audio;
    this.hooks = hooks;
    this.rand = createRandom(seed);
    this._place = null; // 目前選單開著的地點
    this._build = null; // 重新產生選項（買了東西之後餘額會變）
    this._prayedDay = -1;
    this._subsidyDay = -1;
    this._classDay = -1;
    this._officeDay = -1;
    this._firstAidDay = -1;
    this._fridgeDay = -1;
    this._gymDay = -1;
    this._stack = []; // 子選單：上一層選單的 build（選車款 → 選顏色）
  }

  /** 這個地點有沒有可以用的服務（沒有的話按 E 只會顯示名稱和地址） */
  hasService(place) {
    return Boolean(VERBS[place.use]);
  }

  /** 這裡是不是玩家的家 */
  isHome(place) {
    return Boolean(place) && this.life.ownsHome(place.id); // [我的房子] 名下每一間都算
  }

  /** 門口按 E 的提示文字（純文字，呼叫的人要自己處理 HTML 跳脫） */
  promptFor(place) {
    if (place.busStop && this.hooks.transit) return this.hooks.transit().stopPrompt(place); // [交通] 公車站牌
    if (this.isHome(place)) return `回家（${place.address || '我的家'}）`;
    let verb = isChurch(place) ? '禱告' : VERBS[place.use];
    if (place.use === 'mall' && (place.name ?? '').includes('101')) verb = '逛街、89 樓觀景台';
    if (place.use === 'home' && place.price > 0 && this.hooks.moveHome) verb = '看房子';
    const name = place.use === 'home' && place.address ? place.address : place.name;
    return verb ? `進入 ${name}（${verb}）` : `進入 ${name}`;
  }

  /** 室內的站點（櫃台、提款機…）現在能不能用 */
  hasStation(station, door) {
    return Boolean(this._stationServices(station, door));
  }

  /** 在室內的站點按 E：打開對應的選單。回傳有沒有打開 */
  openStation(station, door) {
    if (station.action === 'mrt' && station.data && typeof station.data === 'object' && this.hooks.transit?.().useStation?.(station, door)) return true; // [捷運逼卡] 月台門上車、車門下車、轉乘、快轉
    const build = this._withCrime(this._stationServices(station, door), door, station); // [警察] 櫃台多一個「搶劫」
    if (!build) return false;
    if (station.action === 'telescope') {
      // 望遠鏡：直接說明那個方向看得到什麼（不用選單）
      this.hud.showToast(VIEWS[station.data] ?? '天氣很好，整個台北都看得到', 6000);
      this.audio?.chime('checkpoint');
      return true;
    }
    let title = door.name;
    if (station.action === 'atm') title = '提款機';
    else if (station.action === 'car') title = `${door.name}｜${CAR_MODELS[station.data?.type ?? station.data]?.name ?? '展示車'}`;
    else if (door.use === 'mall') title = station.label.replace(/（.*）$/, ''); // 百貨公司裡的專櫃、美食街、觀景台
    else if (this.isHome(door)) title = `我的家｜${station.label.replace(/（.*）$/, '')}`;
    else if (station.action === 'realestate') title = `看房子｜${door.address || door.name}`;
    this._openMenu(title, door, build);
    return true;
  }

  /** 顯示地點的名稱、種類和地址（走進建築時） */
  describe(place, variant = null) {
    if (variant === 'jail') return; // [監獄] 被關進來：畫面上已經有刑期
    if (variant === 'flight') this.hud.showToast('GO 航空 觀光飛行｜從窗戶看出去：起飛、飛過台北 101、再降落｜按 E 可以快轉｜走到最前面的駕駛艙門按 E 可以劫機', 6000); // [交通] [劫機]
    else if (variant === 'observatory') this.hud.showToast('台北 101 觀景台（89 樓・382 公尺）｜走到窗邊看看台北，望遠鏡可以看四個方向', 5200);
    else if (this.isHome(place)) this.hud.showToast(['我的家', place.address].filter(Boolean).join('｜'), 3200);
    else if (place.mrt && this.hooks.transit) this.hud.showToast(this.hooks.transit().describe(place, variant), 4600); // [交通]
    else this._describe(place);
  }

  /** 打開這個地點的服務選單（建築進不去時在門口用）；沒有服務就顯示名稱與地址。回傳有沒有打開選單 */
  open(place) {
    const build = this._withCrime(this._services(place), place, null); // [警察]
    if (!build) {
      this._describe(place);
      return false;
    }
    this._openMenu(place.name, place, build);
    return true;
  }

  /** [警察] 銀行、商店的選單最後多一個「搶劫」（PoliceSystem.robItems；不能搶的地方不變） */
  _withCrime(build, place, station) {
    const police = this.hooks.police?.();
    if (!build || !police) return build;
    return () => [...build(), ...police.robItems(place, station)];
  }

  /** [我的東西] 不在店裡的選單（走路時按 B） */
  openCustom(title, build) {
    this._openMenu(title, { name: title, address: '' }, build);
  }

  _openMenu(title, place, build) {
    this._place = place;
    this._build = build;
    this._stack = [];
    this.menu.open({
      title,
      subtitle: this._subtitle(),
      items: this._items(),
      // 鎖定滑鼠時按 Esc 會連遊戲一起暫停，所以提示用 Q 離開
      footer: '↑↓ 選擇　Enter／E 確定　數字鍵直接選　Q 離開',
      onClose: () => {
        this._place = null;
        this._build = null;
        this._stack = [];
      },
    });
  }

  // ---------- 各種服務 ----------

  /** 門口的服務（建築進不去時用） */
  _services(place) {
    const use = place.use;
    if (FOOD[use]) return () => this._shopItems(use, true);
    switch (use) {
      case 'bank':
        return () => this._bankItems();
      case 'post':
        return () => [...this._bankItems(), this._finesItem()];
      case 'police':
        return () => [this._finesItem()];
      case 'government':
        return () => [this._subsidyItem(), this._finesItem()];
      case 'school':
        return () => [this._classItem()];
      case 'hospital':
        return () => [this._emergencyItem()];
      case 'clinic':
        return () => [this._clinicItem()];
      case 'pharmacy':
        return () => MEDICINE.map((medicine) => this._foodItem(medicine, '吃了'));
      case 'temple':
        return isChurch(place) ? () => this._churchItems() : () => this._templeItems();
      case 'hotel':
        return () => this._hotelItems();
      case 'weapons': // [武器] 進不去時在門口買
        return this.hooks.weapons ? () => this.hooks.weapons().shopItems(this) : null;
      default:
        return null;
    }
  }

  /** 室內站點的服務（InteriorLayouts.js 的 action、data）；回傳 null 表示這個站點還沒有功能 */
  _stationServices(station, door) {
    const { action, data } = station;
    switch (action) {
      case 'weapons': // [武器] 武器行的櫃台
        return this.hooks.weapons ? () => this.hooks.weapons().shopItems(this) : null;
      case 'jail': // [監獄] 牢房的鐵門：付假釋金
        return () => this.hooks.police?.()?.jail.items() ?? [];
      case 'shop':
        if (data === 'convenience' || data === 'supermarket') return () => this._shopItems(data, false);
        if (data === 'pharmacy') return () => MEDICINE.map((medicine) => this._foodItem(medicine, '吃了'));
        if (GOODS[data]) return () => GOODS[data].map((goods) => this._goodsItem(goods)); // 書、3C、生活用品、專櫃、紀念品
        return null;
      // 消費：服飾、美髮、健身、房子、車子、101 觀景台
      case 'clothes':
        return () => this._clothesItems(data === 'shoes' ? 'shoes' : door.use === 'mall' ? 'mall' : 'street');
      case 'salon':
        return this.hooks.restyle ? () => this._salonItems() : null;
      case 'gym':
        return () => this._gymItems();
      case 'realestate':
        return door.use === 'home' && door.price > 0 && this.hooks.moveHome ? () => this._houseItems(door) : null;
      case 'observatory':
        return this.hooks.enterRoom ? () => this._observatoryItems(door) : null;
      case 'telescope':
        return () => [];
      case 'info':
        return () => this._infoItems();
      case 'car':
        return this._garage() && CAR_MODELS[data?.type ?? data] ? () => this._showCarItems(data, door) : null;
      case 'cars':
        return this._garage() ? () => this._dealerItems(DEALER_TYPES, door) : null;
      case 'scooters':
        return this._garage() ? () => this._dealerItems(SCOOTER_TYPES, door) : null;
      case 'cabinet':
        return () => this._cabinetItems();
      case 'food':
        return FOOD[data] ? () => FOOD[data].map((food) => this._foodItem(food)) : null;
      case 'atm':
        return () => BANK_STEPS.map((amount) => this._withdrawItem(amount, '提款'));
      case 'bank':
        return door.use === 'post' ? () => [...this._bankItems(), this._finesItem()] : () => this._bankItems();
      case 'police':
        return () => [this._finesItem()];
      case 'government':
        return () => [this._subsidyItem(), this._finesItem()];
      case 'school':
        return () => [this._classItem()];
      case 'heal':
        return data === 'clinic' ? () => [this._clinicItem()] : () => [this._emergencyItem()];
      case 'temple':
        return isChurch(door) ? () => this._churchItems() : () => this._templeItems();
      case 'church':
        return () => this._churchItems();
      case 'hotel':
        return () => this._hotelItems();
      case 'cinema':
        return () => this._cinemaItems();
      case 'office':
        return () => [this._officeItem()];
      case 'fire':
        return () => [this._firstAidItem()];
      // 自己的家（InteriorLayouts 的 home）
      case 'sleep':
        return () => this._sleepItems();
      case 'fridge':
        return () => [this._fridgeItem()];
      case 'tv':
        return () => this._tvItems();
      case 'wardrobe':
        return this.hooks.wear ? () => this._wardrobeItems() : null;
      case 'garage':
        return this.hooks.summonCar ? () => this._garageItems() : null;
      // [交通] 捷運：加值機（票價）、月台（選目的地上車）、車廂（快轉）
      case 'mrt':
        return this.hooks.transit ? () => this.hooks.transit().items(door, data) : null;
      // [交通] 松山機場：報到櫃台、觀光飛行、飛行中快轉
      case 'flight':
        return this.hooks.transit?.()?.airport?.available ? () => this.hooks.transit().airport.items(door, data) : null;
      default:
        return null;
    }
  }

  /** 超商、超市的商品；atm：在門口用時，超商的選單也放提款（室內有獨立的提款機） */
  _shopItems(use, atm) {
    const items = FOOD[use].map((food) => this._foodItem(food));
    if (use === 'convenience') {
      // 台灣的便利商店：有 ATM，也可以繳交通罰單
      if (atm) items.push(...BANK_STEPS.map((amount) => this._withdrawItem(amount, 'ATM 提款')));
      if (this.life.fines > 0) items.push(this._finesItem());
    }
    return items;
  }

  _cinemaItems() {
    return MOVIES.map(({ title, genre }) => ({
      label: `看《${title}》`,
      detail: `${genre}片，${MOVIE_HOURS} 小時；看完心情好，生命值 +${MOVIE_HEAL}`,
      price: TICKET_PRICE,
      action: () => {
        if (!this._pay(TICKET_PRICE, '電影票')) return 'keep';
        this.hooks.advanceHours?.(MOVIE_HOURS);
        this.life.heal(MOVIE_HEAL);
        this.life.addStat('movies');
        this._done(`看完《${title}》，過了 ${MOVIE_HOURS} 小時`);
        return undefined; // 看完電影：關閉選單
      },
    }));
  }

  _officeItem() {
    const today = this._day();
    const taken = this._officeDay === today;
    return {
      label: `臨時工作：整理文件（${OFFICE_HOURS} 小時）`,
      detail: taken ? '今天已經做過了，明天再來' : `時間過 ${OFFICE_HOURS} 小時，賺 ${formatMoney(OFFICE_PAY)}（每天一次）`,
      note: `+${formatMoney(OFFICE_PAY)}`,
      disabled: taken,
      action: () => {
        this._officeDay = today;
        this.hooks.advanceHours?.(OFFICE_HOURS);
        this.life.earn(OFFICE_PAY);
        this.life.addStat('jobs');
        this._done(`工作了 ${OFFICE_HOURS} 小時，賺到 ${formatMoney(OFFICE_PAY)}`);
        return 'keep';
      },
    };
  }

  _firstAidItem() {
    const today = this._day();
    const taken = this._firstAidDay === today;
    const hurt = this.life.health < 99.5;
    let detail = `生命值 +${FIRST_AID_HEAL}（每天一次）`;
    if (taken) detail = '今天已經包紮過了';
    else if (!hurt) detail = '你很健康，不用包紮';
    return {
      label: '急救包紮、量血壓',
      detail,
      note: '免費',
      disabled: taken || !hurt,
      action: () => {
        this._firstAidDay = today;
        const healed = this.life.heal(FIRST_AID_HEAL);
        this._done(`消防員幫你包紮好了，生命值 +${Math.round(healed)}`);
        return 'keep';
      },
    };
  }

  _foodItem(food, verb = '') {
    return {
      label: food.label,
      detail: `生命值 +${food.heal}`,
      price: food.price,
      action: () => {
        if (!this._pay(food.price, food.label)) return 'keep';
        const healed = this.life.heal(food.heal);
        this.life.addStat('meals');
        this._done(healed > 0 ? `${verb}${food.label}，生命值 +${Math.round(healed)}` : `${verb}${food.label}（生命值已經是滿的）`);
        return 'keep';
      },
    };
  }

  _bankItems() {
    const { life } = this;
    const items = [];
    for (const amount of BANK_STEPS) {
      items.push({
        label: `存入 ${formatMoney(amount)}`,
        note: '存款',
        disabled: life.cash < amount,
        action: () => this._deposit(amount),
      });
    }
    items.push({ label: '現金全部存入', note: formatMoney(life.cash), disabled: life.cash <= 0, action: () => this._deposit(life.cash) });
    for (const amount of BANK_STEPS) items.push(this._withdrawItem(amount, '提領'));
    items.push({ label: '存款全部領出', note: formatMoney(life.bank), disabled: life.bank <= 0, action: () => this._withdraw(life.bank) });
    return items;
  }

  _withdrawItem(amount, label) {
    return {
      label: `${label} ${formatMoney(amount)}`,
      note: '提款',
      disabled: this.life.bank < amount,
      action: () => this._withdraw(amount),
    };
  }

  _deposit(amount) {
    const done = this.life.deposit(amount);
    if (done > 0) this._done(`存入 ${formatMoney(done)}，存款 ${formatMoney(this.life.bank)}`);
    return 'keep';
  }

  _withdraw(amount) {
    const done = this.life.withdraw(amount);
    if (done > 0) this._done(`領出 ${formatMoney(done)}，存款還有 ${formatMoney(this.life.bank)}`);
    return 'keep';
  }

  _finesItem() {
    const due = this.life.fines;
    return {
      label: '繳交罰單',
      detail: due > 0 ? '撞到行人等違規的罰款' : '目前沒有要繳的罰單',
      note: due > 0 ? formatMoney(due) : '沒有罰單',
      disabled: due <= 0,
      action: () => {
        const paid = this.life.payFines();
        if (paid < 0) this._fail(`錢不夠，罰單一共 ${formatMoney(this.life.fines)}`);
        else if (paid > 0) this._done(`已繳清罰單 ${formatMoney(paid)}`);
        return 'keep';
      },
    };
  }

  _subsidyItem() {
    const today = this._day();
    const taken = this._subsidyDay === today;
    return {
      label: '領取生活補助',
      detail: taken ? '今天已經領過了，明天再來' : '每天可以領一次',
      note: formatMoney(SUBSIDY),
      disabled: taken,
      action: () => {
        this._subsidyDay = today;
        this.life.earn(SUBSIDY);
        this._done(`領到生活補助 ${formatMoney(SUBSIDY)}`);
        return 'keep';
      },
    };
  }

  _classItem() {
    const today = this._day();
    const fines = this.life.fines;
    const taken = this._classDay === today;
    return {
      label: '上交通安全講習（1 小時）',
      detail: taken ? '今天已經上過了' : fines > 0 ? '上完課罰單減半' : '目前沒有罰單，上課只是學知識',
      note: '免費',
      disabled: taken,
      action: () => {
        this._classDay = today;
        this.hooks.advanceHours?.(1);
        const cut = Math.floor(fines / 2);
        if (cut > 0) {
          this.life.reduceFines(cut);
          this._done(`上完交通安全講習，罰單減少 ${formatMoney(cut)}`);
        } else this._done('上完交通安全講習，開車更小心了');
        return 'keep';
      },
    };
  }

  _emergencyItem() {
    const missing = Math.max(0, 100 - this.life.health);
    const fee = Math.max(ER_MIN_FEE, Math.round(missing * ER_FEE_PER_HP));
    return {
      label: '急診治療',
      detail: missing >= 1 ? '生命值回滿' : '你很健康，不用治療',
      price: fee,
      disabled: missing < 1,
      action: () => {
        if (!this._pay(fee, '急診治療')) return 'keep';
        this.life.heal(100);
        this._done('治療完成，生命值回滿了');
        return 'keep';
      },
    };
  }

  _clinicItem() {
    const missing = 100 - this.life.health;
    return {
      label: '看診（健保）',
      detail: missing >= 1 ? `生命值 +${CLINIC_HEAL}` : '你很健康，不用看醫生',
      price: CLINIC_FEE,
      disabled: missing < 1,
      action: () => {
        if (!this._pay(CLINIC_FEE, '看診')) return 'keep';
        const healed = this.life.heal(CLINIC_HEAL);
        this._done(`看完醫生，生命值 +${Math.round(healed)}`);
        return 'keep';
      },
    };
  }

  /** 拜拜（廟）或禱告（教會）：免費、每天一次，心情平靜下來回一點血 */
  _prayItem(label, done) {
    const today = this._day();
    const prayed = this._prayedDay === today;
    return {
      label,
      detail: prayed ? '今天已經拜拜或禱告過了，明天再來' : `心情平靜下來，生命值 +${PRAY_HEAL}（每天一次）`,
      note: '免費',
      disabled: prayed,
      action: () => {
        this._prayedDay = today;
        const healed = this.life.heal(PRAY_HEAL);
        this._done(healed > 0 ? `${done}，心情平靜下來，生命值 +${Math.round(healed)}` : `${done}，心情平靜下來`);
        return 'keep';
      },
    };
  }

  _churchItems() {
    return [
      this._prayItem('安靜禱告', '禱告完'),
      {
        label: '奉獻',
        detail: '自由奉獻',
        price: TEMPLE_DONATION,
        action: () => {
          if (this._pay(TEMPLE_DONATION, '奉獻')) this._done(`奉獻了 ${formatMoney(TEMPLE_DONATION)}，願你平安`);
          return 'keep';
        },
      },
    ];
  }

  _templeItems() {
    return [
      this._prayItem('拜拜', '拜完拜'),
      {
        label: '求籤',
        detail: '看看今天的運勢',
        note: '免費',
        action: () => {
          const [luck, text] = FORTUNES[Math.floor(this.rand.next() * FORTUNES.length)];
          this.hud.showToast(`抽到「${luck}」：${text}`, 5000);
          this.audio?.chime('checkpoint');
          return 'keep';
        },
      },
      {
        label: '捐香油錢',
        detail: '隨喜功德',
        price: TEMPLE_DONATION,
        action: () => {
          if (this._pay(TEMPLE_DONATION, '香油錢')) this._done(`捐了香油錢 ${formatMoney(TEMPLE_DONATION)}，功德無量`);
          return 'keep';
        },
      },
    ];
  }

  _hotelItems() {
    return [
      {
        label: '休息 3 小時',
        detail: '生命值回滿，時間過 3 小時',
        price: REST_PRICE,
        action: () => {
          if (!this._pay(REST_PRICE, '休息')) return 'keep';
          this.life.heal(100);
          this.hooks.advanceHours?.(3);
          this._done('休息好了，精神飽滿（過了 3 小時）');
          return undefined; // 休息完走出旅館：關閉選單
        },
      },
      {
        label: '住一晚',
        detail: '生命值回滿，睡到早上 8 點',
        price: NIGHT_PRICE,
        action: () => {
          if (!this._pay(NIGHT_PRICE, '住宿')) return 'keep';
          this.life.heal(100);
          this.hooks.sleepUntil?.(8);
          this._done('睡了一個好覺，現在是早上 8 點');
          return undefined;
        },
      },
    ];
  }

  // ---------- 消費：商店、服飾、美髮、健身、房子、車子、觀景台 ----------

  /** 一般商品（書、3C、生活用品、專櫃、紀念品）：買了放在家裡的置物櫃 */
  _goodsItem(goods) {
    const owned = this.life.data.items[goods.label] ?? 0;
    return {
      label: goods.label,
      detail: [goods.detail, owned > 0 ? `你已經有 ${owned} 個` : ''].filter(Boolean).join('；'),
      price: goods.price,
      action: () => {
        if (!this._pay(goods.price, goods.label)) return 'keep';
        this.life.addItem(goods.label);
        const auto = this.hooks.belongings?.()?.bought(goods.label); // [我的東西] 可以戴的直接戴上
        this._done(auto ?? `買了${goods.label}（按 B 或手機的「我的東西」拿出來用）`);
        return 'keep';
      },
    };
  }

  /** 服飾店、百貨公司：衣服（'street' 服飾店、'mall' 流行服飾專櫃）或配件（'shoes' 鞋子・包包專櫃） */
  _clothesItems(shop) {
    if (shop === 'shoes') {
      const items = GEAR.map((gear) => this._gearItem(gear));
      if (findGear(this.life.data.gear)) items.push(this._gearOffItem());
      return items;
    }
    return outfitsForSale(shop).map((outfit) => this._outfitItem(outfit));
  }

  /** 一套衣服：買了直接穿上，也放進家裡的衣櫃；買過的可以直接換上 */
  _outfitItem(outfit) {
    const owned = this.life.ownsClothes(outfit.id);
    const wearing = findOutfit(this.life.data.outfit).id === outfit.id;
    let detail = outfit.detail;
    if (wearing) detail = '現在穿著這一套';
    else if (owned) detail = `已經買過了，按這裡換上（${outfit.detail}）`;
    return {
      label: outfit.name,
      detail,
      price: owned ? undefined : outfit.price,
      note: owned ? (wearing ? '穿著' : '換上') : undefined,
      disabled: wearing,
      action: () => {
        if (!owned) {
          if (!this._pay(outfit.price, outfit.name)) return 'keep';
          this.life.addClothes(outfit.id);
        }
        this.hooks.wear?.(outfit.id);
        this._done(owned ? `換上了${outfit.name}` : `買了${outfit.name}，已經穿上了（按 B 隨時可以換）`);
        return 'keep';
      },
    };
  }

  /** 配件（鞋子＋包包）：穿在任何衣服上面 */
  _gearItem(gear) {
    const owned = this.life.ownsClothes(gear.id);
    const wearing = this.life.data.gear === gear.id;
    let detail = `${gear.detail}（配任何衣服都可以）`;
    if (wearing) detail = '現在穿戴著';
    else if (owned) detail = `已經買過了，按這裡換上（${gear.detail}）`;
    return {
      label: gear.name,
      detail,
      price: owned ? undefined : gear.price,
      note: owned ? (wearing ? '穿戴著' : '換上') : undefined,
      disabled: wearing,
      action: () => {
        if (!owned) {
          if (!this._pay(gear.price, gear.name)) return 'keep';
          this.life.addClothes(gear.id);
        }
        this.life.setGear(gear.id);
        this.hooks.restyle?.();
        this._done(owned ? `換上了${gear.name}` : `買了${gear.name}，已經換上了`);
        return 'keep';
      },
    };
  }

  _gearOffItem() {
    return {
      label: '拿下配件',
      detail: '換回衣服原本的鞋子和背包',
      note: '免費',
      action: () => {
        this.life.setGear(null);
        this.hooks.restyle?.();
        this._done('拿下配件了');
        return 'keep';
      },
    };
  }

  /** 美髮店：剪髮（換髮型）、染髮（換髮色）、洗頭 */
  _salonItems() {
    const { style, color } = currentHair(this.life.data.hair);
    return [
      {
        label: '剪頭髮（換髮型）',
        detail: `現在是${style.name}；可以選 ${HAIR_STYLES.length} 種髮型`,
        price: HAIRCUT_PRICE,
        action: () => this._sub(() => this._hairStyleItems()),
      },
      {
        label: '染頭髮（換髮色）',
        detail: `現在是${color.name}；可以選 ${HAIR_COLORS.length} 種顏色`,
        price: DYE_PRICE,
        action: () => this._sub(() => this._hairColorItems()),
      },
      {
        label: '洗頭＋頭皮按摩',
        detail: `放鬆 30 分鐘，生命值 +${SHAMPOO_HEAL}`,
        price: SHAMPOO_PRICE,
        action: () => {
          if (!this._pay(SHAMPOO_PRICE, '洗頭')) return 'keep';
          this.hooks.advanceHours?.(0.5);
          const healed = this.life.heal(SHAMPOO_HEAL);
          this._done(healed > 0 ? `洗完頭好舒服，生命值 +${Math.round(healed)}` : '洗完頭好舒服');
          return 'keep';
        },
      },
    ];
  }

  _hairStyleItems() {
    const hair = currentHair(this.life.data.hair);
    return HAIR_STYLES.map((style) => ({
      label: style.name,
      detail: style.id === hair.style.id ? '現在就是這個髮型' : `${style.detail}（剪 30 分鐘）`,
      price: HAIRCUT_PRICE,
      disabled: style.id === hair.style.id,
      action: () => {
        if (!this._pay(HAIRCUT_PRICE, '剪髮')) return 'keep';
        this.life.setHair({ style: style.id, color: hair.color.id });
        this.hooks.restyle?.();
        this.hooks.advanceHours?.(0.5);
        this._done(`剪好了：${style.name}`);
        return 'keep';
      },
    }));
  }

  _hairColorItems() {
    const hair = currentHair(this.life.data.hair);
    return HAIR_COLORS.map((color) => ({
      label: color.name,
      detail: color.id === hair.color.id ? '現在就是這個顏色' : '染 1 小時',
      price: DYE_PRICE,
      disabled: color.id === hair.color.id,
      action: () => {
        if (!this._pay(DYE_PRICE, '染髮')) return 'keep';
        this.life.setHair({ style: hair.style.id, color: color.id });
        this.hooks.restyle?.();
        this.hooks.advanceHours?.(1);
        this._done(`染好了：${color.name}`);
        return 'keep';
      },
    }));
  }

  /** 健身房：運動一小時（補血、每天第一次體能 +1，體能越好自己回血的上限越高）、十次卡 */
  _gymItems() {
    const today = this._day();
    const passes = this.life.gymPasses;
    const fitness = this.life.fitness;
    const trained = this._gymDay === today;
    let gain = `體能 +1（現在 ${fitness}/${FITNESS_MAX}）`;
    if (fitness >= FITNESS_MAX) gain = '體能已經是滿分了';
    else if (trained) gain = '今天的體能已經練過了，明天再來';
    return [
      {
        label: `健身 ${GYM_HOURS} 小時`,
        detail: `生命值 +${GYM_HEAL}；${gain}`,
        price: passes > 0 ? undefined : GYM_PRICE,
        note: passes > 0 ? `用次數卡（剩 ${passes} 次）` : undefined,
        action: () => {
          if (passes > 0) this.life.useGymPass();
          else if (!this._pay(GYM_PRICE, '健身')) return 'keep';
          this.hooks.advanceHours?.(GYM_HOURS);
          const healed = this.life.heal(GYM_HEAL);
          this.life.addStat('workouts');
          let message = healed > 0 ? `運動完流了一身汗，生命值 +${Math.round(healed)}` : '運動完流了一身汗';
          if (!trained && this.life.train()) {
            this._gymDay = today;
            message += `；體能 ${this.life.fitness}/${FITNESS_MAX}（受傷後自己回血最多回到 ${this.life.regenCap}）`;
          }
          this._done(message);
          return 'keep';
        },
      },
      {
        label: `買 ${GYM_PASS_COUNT} 次卡`,
        detail: `一次只要 ${formatMoney(GYM_PASS_PRICE / GYM_PASS_COUNT)}${passes > 0 ? `；現在還剩 ${passes} 次` : ''}`,
        price: GYM_PASS_PRICE,
        action: () => {
          if (!this._pay(GYM_PASS_PRICE, `${GYM_PASS_COUNT} 次卡`)) return 'keep';
          this.life.addGymPasses(GYM_PASS_COUNT);
          this._done(`買了 ${GYM_PASS_COUNT} 次卡，現在有 ${this.life.gymPasses} 次`);
          return 'keep';
        },
      },
    ];
  }

  /** 別人的公寓（大廳的電梯）：看房子、買下來搬進來住 */
  _houseItems(door) {
    const price = door.price;
    const about = `${door.levels} 層樓的公寓，房價 ${formatMoney(price)}`;
    return [
      {
        label: '買下這裡，搬進來住',
        detail: `${about}；原本的房子還是你的`,
        price,
        action: () => this._sub(() => this._confirmHouse(door, price)),
      },
    ];
  }

  _confirmHouse(door, price) {
    return [
      {
        label: `確定買下 ${door.address || '這間房子'}`,
        detail: '這裡會變成主要的家（打開遊戲、昏倒醒來的地方）；原本的房子還在，在「我的東西 → 我的房子」可以換回去',
        price,
        action: () => {
          if (!this._pay(price, '買房子')) return 'keep';
          this.life.buyHome(door.id, price, door);
          this.life.addStat('homes');
          this.audio?.chime('success');
          this.hooks.moveHome?.(door);
          return undefined; // 關閉選單：搬進新家
        },
      },
    ];
  }

  /** 台北 101 購物中心的觀景台售票處 */
  _observatoryItems(door) {
    return [
      {
        label: '買門票，搭電梯上 89 樓觀景台',
        detail: '高速電梯幾十秒就到 89 樓（382 公尺），360 度看整個台北',
        price: OBSERVATORY_PRICE,
        action: () => {
          if (!this._pay(OBSERVATORY_PRICE, '觀景台門票')) return 'keep';
          this.life.addStat('observatory');
          this.hooks.enterRoom?.(door, 'observatory');
          return undefined;
        },
      },
    ];
  }

  /** 百貨公司的服務台 */
  _infoItems() {
    return [
      {
        label: '樓層介紹',
        detail: '這家百貨公司有哪些專櫃',
        action: () => {
          this.hud.showToast('專櫃：流行服飾、美妝保養、3C 數位、精品珠寶、鞋子・包包、玩具・禮品｜最裡面是美食街｜門口旁邊有提款機', 6000);
          return 'keep';
        },
      },
    ];
  }

  _garage() {
    return this.hooks.garage?.() ?? null;
  }

  /** 車行、機車行的業務：買車（選車款 → 選顏色 → 交車）、賣車 */
  _dealerItems(types, door) {
    const garage = this._garage();
    const items = types.map((type) => {
      const model = CAR_MODELS[type];
      return {
        label: `${model.name}（${CAR_TYPES[type].label}）`,
        detail: `${model.note}，極速約 ${garage.topSpeed(type)} km/h；${PAINTS.length} 種顏色`,
        price: model.price,
        action: () => this._sub(() => this._paintItems(type, door)),
      };
    });
    // 賣車：車行收汽車、機車行收機車
    const scooters = types.every((type) => CAR_TYPES[type]?.kind === 'scooter');
    const what = scooters ? '機車' : '車';
    const mine = garage.list().filter((entry) => types.includes(entry.type));
    items.push({
      label: `賣掉我的${what}`,
      detail: mine.length > 0 ? `用買價的六成收購；${what}要停在店門口 ${SELL_RANGE} 公尺內` : `你還沒有在這裡買過${what}${scooters ? '' : '（V12 超跑不賣）'}`,
      note: `${mine.length} 台`,
      disabled: mine.length === 0,
      action: () => this._sub(() => this._sellItems(door, types)),
    });
    return items;
  }

  _paintItems(type, door) {
    const model = CAR_MODELS[type];
    return PAINTS.map((paint) => ({
      label: `${paint.name}${model.name}`,
      detail: '',
      price: model.price,
      action: () => this._buyCar(type, paint, door),
    }));
  }

  /** 看展示車：直接買這個顏色，或選別的顏色 */
  _showCarItems(data, door) {
    const type = data?.type ?? data;
    const model = CAR_MODELS[type];
    const paint = findPaint(data?.paint);
    return [
      {
        label: `買這台：${paint.name}${model.name}`,
        detail: `${CAR_TYPES[type].label}・${model.note}・極速約 ${this._garage().topSpeed(type)} km/h`,
        price: model.price,
        action: () => this._buyCar(type, paint, door),
      },
      {
        label: '選別的顏色',
        detail: `${PAINTS.length} 種顏色`,
        note: '',
        action: () => this._sub(() => this._paintItems(type, door)),
      },
    ];
  }

  /** 買車：先確定有車、門口停得下，再付錢交車 */
  _buyCar(type, paint, door) {
    const garage = this._garage();
    const model = CAR_MODELS[type];
    if (!garage || !model) return 'keep';
    if (this.life.spendable < model.price) {
      this._pay(model.price, model.name); // 顯示「錢不夠」
      return 'keep';
    }
    const { plan, reason } = garage.prepare(type, door.ax, door.az);
    if (!plan) {
      this._fail(reason);
      return 'keep';
    }
    if (!this._pay(model.price, model.name)) return 'keep';
    const entry = garage.deliver(plan, paint, model.price);
    this.life.addStat('cars');
    this.hud.showToast(`交車了！你的${entry.name}停在店門口附近的路邊（小地圖上的藍色「車」）`, 5200);
    this.audio?.chime('success');
    return undefined; // 關閉選單：出去開新車
  }

  /** 賣車：車子要開到店門口附近 */
  _sellItems(door, types) {
    const garage = this._garage();
    return garage.list().filter((entry) => types.includes(entry.type)).map((entry) => {
      const distance = garage.distance(entry, door.ax, door.az);
      const near = distance !== null && distance <= SELL_RANGE;
      const amount = Math.round(entry.price * RESALE);
      return {
        label: `賣掉${entry.name}`,
        detail: near ? `停在 ${Math.round(distance)} 公尺外` : `停在 ${Math.round(distance ?? 0)} 公尺外，要先開到店門口`,
        note: `+${formatMoney(amount)}`,
        disabled: !near,
        action: () =>
          this._sub(() => [
            {
              label: `確定賣掉${entry.name}`,
              detail: '賣掉之後就不是你的車了',
              note: `+${formatMoney(amount)}`,
              action: () => {
                garage.sell(entry);
                this.life.earn(amount);
                this.life.addStat('carsSold');
                this._top();
                this._done(`賣掉了${entry.name}，拿到 ${formatMoney(amount)}`);
                return 'keep';
              },
            },
          ]),
      };
    });
  }

  /** 家裡的置物櫃：在店裡買的東西 */
  _cabinetItems() {
    const owned = Object.entries(this.life.data.items).filter(([, count]) => count > 0);
    if (owned.length === 0) {
      return [{ label: '置物櫃是空的', detail: '在書店、3C、生活用品店、百貨公司、101 觀景台買的東西會放在這裡', note: '', disabled: true }];
    }
    const belongings = this.hooks.belongings?.();
    if (belongings) return belongings.menuItems(); // [我的東西] 拿出來用、戴上
    return owned.map(([name, count]) => ({
      label: name,
      detail: `家裡有 ${count} 個`,
      note: `×${count}`,
      action: () => {
        this.hud.showToast(`置物櫃裡有 ${count} 個${name}`, 2200);
        return 'keep';
      },
    }));
  }

  // ---------- 子選單 ----------

  /** 換到子選單（例如選車款 → 選顏色）；子選單最後多一個「返回」 */
  _sub(build) {
    this._stack.push(this._build);
    this._build = build;
    this.menu.setItems(this._items(), 0);
    return 'keep';
  }

  /** 回到上一層 */
  _back() {
    if (this._stack.length === 0) return;
    this._build = this._stack.pop();
    this.menu.setItems(this._items(), 0);
  }

  /** 回到最上層 */
  _top() {
    if (this._stack.length === 0) return;
    this._build = this._stack[0];
    this._stack.length = 0;
    this.menu.setItems(this._items(), 0);
  }

  // ---------- 自己的家 ----------

  /** 床：睡覺（免費），生命值回滿、立刻存檔 */
  _sleepItems() {
    const sleep = (label, detail, pass, message) => ({
      label,
      detail,
      note: '免費',
      action: () => {
        this.life.heal(100);
        pass();
        this.life.addStat('sleeps');
        this.hooks.saveNow?.();
        this._done(`${message()}，生命值全滿，進度已存檔`);
        return undefined; // 睡醒了：關閉選單
      },
    });
    const awake = () => {
      const clock = this.hooks.clock?.();
      return clock ? `睡醒了，現在 ${clock}` : '睡醒了';
    };
    return [
      sleep(`小睡 ${NAP_HOURS} 小時`, `時間過 ${NAP_HOURS} 小時，生命值回滿，順便存檔`, () => this.hooks.advanceHours?.(NAP_HOURS), awake),
      sleep('睡到早上 8 點', '生命值回滿，順便存檔', () => this.hooks.sleepUntil?.(8), () => '早安！睡了一個好覺'),
      sleep('睡到晚上 7 點', '醒來天剛黑，可以出門看夜景', () => this.hooks.sleepUntil?.(19), () => '醒來天黑了，城市的燈都亮了'),
    ];
  }

  /** 冰箱：每天一份免費的飯菜 */
  _fridgeItem() {
    const today = this._day();
    const eaten = this._fridgeDay === today;
    return {
      label: '吃冰箱裡的飯菜',
      detail: eaten ? '今天的份已經吃完了，明天冰箱會再補滿' : `生命值 +${FRIDGE_HEAL}（每天一份）`,
      note: '免費',
      disabled: eaten,
      action: () => {
        this._fridgeDay = today;
        const healed = this.life.heal(FRIDGE_HEAL);
        this.life.addStat('meals');
        this._done(healed > 0 ? `吃了家裡的飯菜，生命值 +${Math.round(healed)}` : '吃了家裡的飯菜（生命值已經是滿的）');
        return 'keep';
      },
    };
  }

  /** 電視：看新聞（時間、天氣）、休息、看自己的生活紀錄 */
  _tvItems() {
    return [
      {
        label: '看新聞',
        detail: '現在的時間、天氣和氣溫',
        action: () => {
          this.hud.showToast(this.hooks.news?.() ?? '新聞：今天沒有特別的事', 5200);
          this.audio?.chime('success');
          return 'keep';
        },
      },
      {
        label: '看電視休息 1 小時',
        detail: `時間過 1 小時，生命值 +${TV_HEAL}`,
        note: '免費',
        action: () => {
          this.hooks.advanceHours?.(1);
          const healed = this.life.heal(TV_HEAL);
          this._done(healed > 0 ? `看了 1 小時的電視，生命值 +${Math.round(healed)}` : '看了 1 小時的電視');
          return 'keep';
        },
      },
      {
        label: '看我的生活紀錄',
        detail: '賺了多少、花了多少、吃了幾餐…',
        action: () => {
          this.hud.showToast(this._recordText(), 6500);
          return 'keep';
        },
      },
    ];
  }

  _recordText() {
    const s = this.life.data.stats;
    return [
      `賺了 ${formatMoney(s.earned ?? 0)}`,
      `花了 ${formatMoney(s.spent ?? 0)}`,
      `吃了 ${s.meals ?? 0} 餐`,
      `工作 ${s.jobs ?? 0} 次`,
      `看了 ${s.movies ?? 0} 部電影`,
      `在家睡了 ${s.sleeps ?? 0} 次`,
      `健身 ${s.workouts ?? 0} 次（體能 ${this.life.fitness}/${FITNESS_MAX}）`,
      `買了 ${s.cars ?? 0} 台車`,
    ].join('｜');
  }

  /** 衣櫃：換上衣櫃裡的衣服（一開始就有幾套，之後服飾店買的也會放進來） */
  _wardrobeItems() {
    const current = findOutfit(this.life.data.outfit).id;
    const items = ownedOutfits(this.life.data.wardrobe).map((outfit) => ({
      label: outfit.name,
      detail: outfit.id === current ? '現在穿著這一套' : outfit.detail,
      disabled: outfit.id === current,
      action: () => {
        this.hooks.wear?.(outfit.id);
        this._done(`換上了${outfit.name}`);
        return 'keep';
      },
    }));
    // 配件（百貨公司買的鞋子＋包包）
    const gear = findGear(this.life.data.gear);
    if (this.hooks.restyle) {
      for (const item of ownedGear(this.life.data.wardrobe)) {
        items.push({
          label: `配件：${item.name}`,
          detail: item.id === gear?.id ? '現在穿戴著' : item.detail,
          disabled: item.id === gear?.id,
          action: () => {
            this.life.setGear(item.id);
            this.hooks.restyle();
            this._done(`換上了${item.name}`);
            return 'keep';
          },
        });
      }
      if (gear) items.push(this._gearOffItem());
    }
    return items;
  }

  /** 鑰匙架：超跑和買的車，選一台叫到家門口附近的路邊 */
  _garageItems() {
    const items = [this._garageItem(), ...(this.hooks.summonP1 ? [this._p1GarageItem()] : [])]; // [P1 超跑]
    const garage = this._garage();
    for (const entry of garage?.list() ?? []) {
      items.push({
        label: `把${entry.name}開到家門口`,
        detail: '停到家附近的路邊（小地圖上的藍色「車」）',
        note: '免費',
        action: () => {
          if (!garage.summonHome(entry)) {
            this._fail('現在沒辦法把這台車開過來');
            return 'keep';
          }
          this._done(`${entry.name}已經停到家門口附近的路邊了`);
          return undefined;
        },
      });
    }
    return items;
  }

  /** 鑰匙架：把超跑叫到家門口附近的路邊 */
  _garageItem() {
    return {
      label: '把 V12 超跑開到家門口',
      detail: '停到家附近的路邊（小地圖上的綠色標記），順便加滿油',
      note: '免費',
      action: () => {
        if (!this.hooks.summonCar?.()) {
          this._fail('現在沒辦法把車開過來');
          return 'keep';
        }
        this._done('超跑已經停到家門口附近的路邊了');
        return undefined;
      },
    };
  }

  /** [P1 超跑] 鑰匙架：把 V8 油電超跑叫到家門口附近的路邊 */
  _p1GarageItem() {
    return {
      label: '把 V8 油電超跑開到家門口',
      detail: '停到家附近的路邊（小地圖上的橘色標記），順便加滿油、充電',
      note: '免費',
      action: () => {
        if (!this.hooks.summonP1?.()) {
          this._fail('現在沒辦法把車開過來');
          return 'keep';
        }
        this._done('V8 油電超跑已經停到家門口附近的路邊了');
        return undefined;
      },
    };
  }

  // ---------- 共用 ----------

  /** 沒有服務的地點：顯示名稱、種類和地址 */
  _describe(place) {
    const kind = USES[place.use]?.label ?? '建築';
    const lines = [place.name];
    if (kind !== place.name && !place.name.includes(kind)) lines.push(kind);
    if (place.address) lines.push(place.address);
    if (place.use === 'home' && place.price > 0) lines.push(`房價約 ${formatMoney(place.price)}`);
    this.hud.showToast(lines.join('｜'), 4200);
  }

  _items() {
    const items = this._build ? this._build() : [];
    if (this._stack.length > 0) {
      items.push({
        label: '返回',
        detail: '',
        action: () => {
          this._back();
          return 'keep';
        },
      });
    }
    items.push({ label: '離開', detail: '', action: () => undefined });
    return items;
  }

  _subtitle() {
    const { life } = this;
    const place = this._place;
    const parts = [];
    if (place?.address) parts.push(place.address);
    parts.push(`現金 ${formatMoney(life.cash)}`, `存款 ${formatMoney(life.bank)}`, `生命 ${Math.round(life.health)}`);
    if (life.fines > 0) parts.push(`罰單 ${formatMoney(life.fines)}`);
    return parts.join('　');
  }

  /** 買了東西：選單上的餘額、生命值、可以按的選項都要更新 */
  _refresh() {
    if (!this.menu.isOpen || !this._build) return;
    this.menu.setSubtitle(this._subtitle());
    this.menu.setItems(this._items());
  }

  _pay(price, what) {
    if (this.life.pay(price)) return true;
    this._fail(`錢不夠：${what} 要 ${formatMoney(price)}，你只有 ${formatMoney(this.life.spendable)}`);
    return false;
  }

  _done(message) {
    this.hud.showToast(message, 2600);
    this.audio?.chime('success');
    this._refresh();
  }

  _fail(message) {
    this.hud.showToast(message, 2600);
    this.audio?.chime('fail');
    this._refresh();
  }

  _day() {
    return this.hooks.day?.() ?? 0;
  }
}
