import { USES } from './Places.js';
import { createRandom } from '../utils/random.js';
import { findOutfit, ownedOutfits } from './Outfits.js';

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
    { label: '炒飯', price: 110, heal: 30 },
    { label: '鍋貼（十顆）', price: 90, heal: 26 },
    { label: '小籠包（一籠）', price: 250, heal: 40 },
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
  mall: '美食街',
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
 * 自己的家用：saveNow() 立刻存檔、clock() 現在幾點、news() 新聞、wear(id) 換衣服、summonCar() 把車叫到家門口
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
  }

  /** 這個地點有沒有可以用的服務（沒有的話按 E 只會顯示名稱和地址） */
  hasService(place) {
    return Boolean(VERBS[place.use]);
  }

  /** 這裡是不是玩家的家 */
  isHome(place) {
    return Boolean(place) && this.life.home != null && place.id === this.life.home;
  }

  /** 門口按 E 的提示文字（純文字，呼叫的人要自己處理 HTML 跳脫） */
  promptFor(place) {
    if (this.isHome(place)) return `回家（${place.address || '我的家'}）`;
    const verb = isChurch(place) ? '禱告' : VERBS[place.use];
    const name = place.use === 'home' && place.address ? place.address : place.name;
    return verb ? `進入 ${name}（${verb}）` : `進入 ${name}`;
  }

  /** 室內的站點（櫃台、提款機…）現在能不能用 */
  hasStation(station, door) {
    return Boolean(this._stationServices(station, door));
  }

  /** 在室內的站點按 E：打開對應的選單。回傳有沒有打開 */
  openStation(station, door) {
    const build = this._stationServices(station, door);
    if (!build) return false;
    let title = door.name;
    if (station.action === 'atm') title = '提款機';
    else if (door.use === 'mall') title = station.label; // 百貨公司裡的專櫃、美食街
    else if (this.isHome(door)) title = `我的家｜${station.label.replace(/（.*）$/, '')}`;
    this._openMenu(title, door, build);
    return true;
  }

  /** 顯示地點的名稱、種類和地址（走進建築時） */
  describe(place) {
    if (this.isHome(place)) this.hud.showToast(['我的家', place.address].filter(Boolean).join('｜'), 3200);
    else this._describe(place);
  }

  /** 打開這個地點的服務選單（建築進不去時在門口用）；沒有服務就顯示名稱與地址。回傳有沒有打開選單 */
  open(place) {
    const build = this._services(place);
    if (!build) {
      this._describe(place);
      return false;
    }
    this._openMenu(place.name, place, build);
    return true;
  }

  _openMenu(title, place, build) {
    this._place = place;
    this._build = build;
    this.menu.open({
      title,
      subtitle: this._subtitle(),
      items: this._items(),
      // 鎖定滑鼠時按 Esc 會連遊戲一起暫停，所以提示用 Q 離開
      footer: '↑↓ 選擇　Enter／E 確定　數字鍵直接選　Q 離開',
      onClose: () => {
        this._place = null;
        this._build = null;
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
      default:
        return null;
    }
  }

  /** 室內站點的服務（InteriorLayouts.js 的 action、data）；回傳 null 表示這個站點還沒有功能 */
  _stationServices(station, door) {
    const { action, data } = station;
    switch (action) {
      case 'shop':
        if (data === 'convenience' || data === 'supermarket') return () => this._shopItems(data, false);
        if (data === 'pharmacy') return () => MEDICINE.map((medicine) => this._foodItem(medicine, '吃了'));
        return null; // 其他商品（書、3C、服飾…）之後再做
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
        return this.hooks.summonCar ? () => [this._garageItem()] : null;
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
    ].join('｜');
  }

  /** 衣櫃：換上衣櫃裡的衣服（一開始就有幾套，之後服飾店買的也會放進來） */
  _wardrobeItems() {
    const current = findOutfit(this.life.data.outfit).id;
    return ownedOutfits(this.life.data.wardrobe).map((outfit) => ({
      label: outfit.name,
      detail: outfit.id === current ? '現在穿著這一套' : outfit.detail,
      disabled: outfit.id === current,
      action: () => {
        this.hooks.wear?.(outfit.id);
        this._done(`換上了${outfit.name}`);
        return 'keep';
      },
    }));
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
