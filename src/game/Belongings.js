import { HeadphoneMusic } from '../audio/HeadphoneMusic.js';
import { findGear, findOutfit, ownedGear, ownedOutfits, FACE_SHAPES, SKIN_TONES, currentAppearance } from './Outfits.js';
import { DELIVERY_FOOD } from './Shops.js';

/**
 * [我的東西] 在店裡買的東西真的可以穿、可以用：走路時按 B、GO Phone 的「我的東西」、家裡的置物櫃都打得開。
 *
 * - wear 戴在身上（看得到，再選一次拿下來）：存檔的 worn 是名稱清單
 *   無線耳機會放音樂；智慧手錶在畫面上顯示時間、步數、心跳；雨傘撐著走
 * - use 拿出來用：過一點時間、補一點血；eat: true 用一次少一個
 * - decor 擺飾：買了就擺在家裡的架子上（InteriorLayouts 的 home 會畫出來）
 * 衣服和配件（鞋子、包包）也可以在這裡直接換，不用回家。
 */
const ITEMS = {
  // 3C
  無線耳機: { wear: 'headphones', color: '#2b2d33', on: '戴上耳機，音樂開始放了', off: '拿下耳機，音樂停了', about: '戴著就會放音樂' },
  智慧手錶: { wear: 'watch', color: '#22252b', on: '戴上智慧手錶：畫面左上角看得到時間、步數和心跳', off: '拿下智慧手錶', about: '顯示時間、步數、心跳' },
  行動電源: { use: '幫手機充飽電了', about: '幫 GO Phone 充電' },
  手機殼: { phoneCase: true, about: '換 GO Phone 的外殼顏色' },
  遊戲機: { use: '玩了一小時，破了一關', hours: 1, heal: 8, about: '玩 1 小時，心情變好' },
  平板電腦: { use: '看了一集影集', hours: 1, heal: 6, about: '看 1 小時影集' },
  // 書
  小說: { use: '看了幾章小說', hours: 1, heal: 6, about: '讀 1 小時' },
  漫畫: { use: '看完最新一集，笑出來', hours: 0.5, heal: 4, about: '讀半小時' },
  台北旅遊書: { guide: true, about: '翻到一個景點，幫你導航過去' },
  筆記本: { diary: true, about: '看看你的生活紀錄' },
  鋼筆: { diary: true, about: '寫下今天的日記' },
  // 生活用品
  雨傘: { wear: 'umbrella', color: '#24407a', on: '撐起雨傘', off: '收起雨傘', about: '走路時撐著' },
  毛巾: { use: '擦擦汗，舒服多了', heal: 3, rest: 1, about: '擦汗，每小時可以用一次' },
  保溫瓶: { use: '喝了幾口熱茶', heal: 5, rest: 1, about: '喝茶，每小時可以喝一次' },
  工具組: { fix: true, about: '把旁邊翻不出來、卡住的車移到路邊' },
  // 美妝保養（用完就沒了）
  防曬乳: { use: '擦好防曬了', heal: 3, eat: true, about: '用一次少一瓶' },
  乳液: { use: '皮膚變得水水的', heal: 3, eat: true, about: '用一次少一瓶' },
  '面膜（一盒）': { use: '敷了 20 分鐘面膜，好放鬆', hours: 0.33, heal: 8, eat: true, about: '用一次少一盒' },
  香水: { use: '噴一點香水，心情很好', heal: 2, rest: 4, about: '每 4 小時可以噴一次' },
  // 飾品
  銀項鍊: { wear: 'necklace', color: '#d5d9de', on: '戴上銀項鍊', off: '拿下銀項鍊', about: '戴在脖子上' },
  金戒指: { wear: 'ring', color: '#e0b040', on: '戴上金戒指', off: '拿下金戒指', about: '戴在右手' },
  鑽石耳環: { wear: 'earrings', color: '#eaf6ff', on: '戴上鑽石耳環', off: '拿下鑽石耳環', about: '戴在耳朵上' },
  機械錶: { wear: 'watch', color: '#c9a24a', on: '戴上機械錶', off: '拿下機械錶', about: '戴在左手' },
  // 玩具、紀念品
  拼圖: { use: '拼好了一個角落', hours: 1, heal: 6, about: '拼 1 小時' },
  積木: { use: '蓋了一棟小 101', hours: 1, heal: 6, about: '玩 1 小時' },
  '觀景台紀念 T 恤': { outfit: 'souvenir101', about: '穿上它' },
  小盆栽: { decor: 'plant' },
  絨毛玩偶: { decor: 'doll' },
  模型車: { decor: 'car' },
  '101 大樓模型': { decor: 'tower' },
  '101 明信片': { decor: 'card' },
  '101 鑰匙圈': { decor: 'keyring' },
  // [傳送陣] 兌換碼 TELEPORT
  傳送陣: { teleport: true, about: '不限次數：在地圖上點任何地方，馬上傳送過去' },
};

/** [網購] 外送送來的吃的：「外送・牛肉麵」，吃一份少一份 */
const DELIVERED = '外送・';
function itemDef(name) {
  if (ITEMS[name]) return ITEMS[name];
  if (!name.startsWith(DELIVERED)) return null;
  const food = DELIVERY_FOOD.find((f) => f.label === name.slice(DELIVERED.length));
  return food ? { use: `吃了${food.label}`, heal: food.heal, eat: true, meal: true, about: `生命值 +${food.heal}，吃一份少一份` } : null;
}

const CASES = ['#2a2c31', '#d7262b', '#2f6fd6', '#f2c14e', '#7fd1b9', '#f08bb4', '#ffffff'];

/** 可以擺在家裡的東西：{ 種類: 數量 }（InteriorLayouts 的 home 用） */
export function decorFor(items) {
  const out = {};
  for (const [name, count] of Object.entries(items ?? {})) if (count > 0 && ITEMS[name]?.decor) out[ITEMS[name].decor] = count;
  return out;
}

/** 戴在身上的東西：{ headphones: 顏色, watch: 顏色… }（CharacterModel 的 wear） */
export function wornLook(data) {
  const out = {};
  for (const name of data.worn ?? []) if (ITEMS[name]?.wear && (data.items?.[name] ?? 0) > 0) out[ITEMS[name].wear] = ITEMS[name].color;
  return out;
}

export class Belongings {
  constructor(game) {
    this.game = game;
    this.music = new HeadphoneMusic(game.audio);
    this._usedAt = {}; // 名稱 → 遊戲時間（小時），有間隔的東西用
    this._watchTimer = 0;
    this._steps = 0;
    this._lastSteps = 0;
    const el = document.createElement('div');
    el.className = 'smart-watch';
    el.hidden = true;
    (document.getElementById('hud') ?? document.body).appendChild(el);
    this.el = el;
    this.refresh();
  }

  get life() {
    return this.game.life;
  }

  isWearing(name) {
    return (this.life.data.worn ?? []).includes(name) && (this.life.data.items[name] ?? 0) > 0;
  }

  /** 身上的東西變了：換角色的樣子、音樂、手錶、手機殼 */
  refresh() {
    const { game } = this;
    this.music.setPlaying(this.isWearing('無線耳機'));
    this.el.hidden = !this.isWearing('智慧手錶');
    const color = this.life.data.phoneCase;
    if (game.phone?.device) game.phone.device.style.boxShadow = color ? `0 0 0 5px ${color}, 0 24px 60px rgba(0,0,0,.55)` : '';
  }

  /** 每格畫面 */
  update(dt) {
    const { game } = this;
    this.music.update(dt, game.playing);
    const { steps } = game.character;
    if (steps > this._lastSteps) this._steps += steps - this._lastSteps;
    this._lastSteps = steps;
    if (this.el.hidden) return;
    this._watchTimer -= dt;
    if (this._watchTimer > 0) return;
    this._watchTimer = 0.5;
    const speed = game.mode === 'onFoot' ? game.player.horizontalSpeed : 0;
    this._pulse = (this._pulse ?? 72) + ((speed > 5 ? 148 : speed > 1 ? 98 : 72) + (100 - game.life.health) * 0.2 - (this._pulse ?? 72)) * 0.12;
    this.el.innerHTML = `<b>${game.dayNight.label}</b><span>♥ ${Math.round(this._pulse)}</span><span>👣 ${this._steps.toLocaleString('en-US')}</span>`;
  }

  /** 剛買的東西：可以戴、可以穿的直接用上；回傳要顯示的文字（其他東西回傳 null） */
  bought(name) {
    const def = ITEMS[name];
    if (def?.outfit) {
      this.life.addClothes(def.outfit);
      this.game._wear(def.outfit);
      return `買了${name}，已經穿上了（按 B 隨時可以換）`;
    }
    if (!def?.wear || def.wear === 'umbrella') return null;
    if (!this.isWearing(name)) this.toggle(name);
    return `買了${name}。${def.on}（按 B 可以拿下來）`;
  }

  // ---------- 選單 ----------

  /** 打開「我的東西」；不能開的時候回傳 false */
  open() {
    const { game } = this;
    if (game._busy || game.mode === 'flying') return false;
    game.shops.openCustom('我的東西', () => this.menuItems());
    return true;
  }

  menuItems() {
    const { shops } = this.game;
    const { data } = this.life;
    const owned = Object.entries(data.items).filter(([, count]) => count > 0);
    const homes = data.homes ?? [];
    const items = [
      { label: '衣服和配件', detail: `現在穿：${findOutfit(data.outfit).name}`, note: `${ownedOutfits(data.wardrobe).length + ownedGear(data.wardrobe).length} 件`, action: () => shops._sub(() => this._clothes()) },
      { label: '外型：膚色和臉型', detail: (({ skin, face }) => `現在：${skin.name}、${face.name}（免費換）`)(currentAppearance(data.appearance)), note: '', action: () => shops._sub(() => this._appearance()) },
    ];
    if (homes.length) items.push({ label: '我的房子', detail: '導航回家、換主要的家、賣房子', note: `${homes.length} 間`, action: () => shops._sub(() => this._homes()) });
    for (const [name, count] of owned) items.push(this.item(name, count));
    if (!owned.length) items.push({ label: '還沒有買東西', detail: '書店、3C、生活用品店、百貨公司買的東西會出現在這裡', note: '', disabled: true });
    return items;
  }

  /** 一樣東西在選單上的一行 */
  item(name, count) {
    const def = itemDef(name) ?? {};
    const { shops } = this.game;
    const row = { label: name, detail: def.about ?? '', note: `×${count}` };
    if (def.wear) {
      const on = this.isWearing(name);
      row.note = on ? '拿下來' : '戴上';
      if (def.wear === 'umbrella') row.note = on ? '收起來' : '撐起來';
      if (on) row.detail = `${def.about}（使用中）`;
      row.action = () => {
        this.toggle(name);
        shops._done(this.isWearing(name) ? def.on : def.off);
        return 'keep';
      };
      return row;
    }
    if (def.decor) {
      row.detail = '擺在家裡的架子上';
      row.action = () => {
        shops._done(`${name}擺在家裡的架子上，回家看得到`);
        return 'keep';
      };
      return row;
    }
    if (def.outfit) {
      const wearing = this.life.data.outfit === def.outfit;
      row.detail = wearing ? '現在穿著' : def.about;
      row.note = wearing ? '穿著' : '穿上';
      row.disabled = wearing;
      row.action = () => {
        this.life.addClothes(def.outfit);
        this.game._wear(def.outfit);
        shops._done(`穿上了${name}`);
        return 'keep';
      };
      return row;
    }
    if (def.teleport) {
      row.note = '打開地圖';
      row.action = () => {
        setTimeout(() => this.game._openMap(), 0); // 等這個選單先關好
      };
      return row;
    }
    row.note = def.eat ? `用（剩 ${count}）` : '使用';
    if (def.rest) {
      const wait = this._wait(name, def.rest);
      if (wait > 0) Object.assign(row, { detail: `再過 ${Math.ceil(wait * 60)} 分鐘（遊戲時間）可以再用`, disabled: true });
    }
    row.action = () => this._use(name, def);
    return row;
  }

  /** 戴上／拿下。同一個位置只能戴一樣（兩支手錶會換掉） */
  toggle(name) {
    const { data } = this.life;
    const worn = data.worn ?? [];
    const slot = ITEMS[name].wear;
    data.worn = worn.includes(name) ? worn.filter((n) => n !== name) : [...worn.filter((n) => ITEMS[n]?.wear !== slot), name];
    this.life.save.markDirty();
    this.game._applyLook();
    this.refresh();
  }

  _now() {
    return this.game.day * 24 + this.game.dayNight.hour;
  }

  _wait(name, hours) {
    const used = this._usedAt[name];
    return used === undefined ? 0 : Math.max(0, used + hours - this._now());
  }

  _use(name, def) {
    const { game, life } = this;
    const { shops } = game;
    if (def.phoneCase) {
      const next = CASES[(CASES.indexOf(life.data.phoneCase ?? CASES[0]) + 1) % CASES.length];
      life.data.phoneCase = next;
      life.save.markDirty();
      this.refresh();
      shops._done('換了一個手機殼顏色（拿出手機看看，再選一次換下一色）');
      return 'keep';
    }
    if (def.diary) {
      const { stats } = life.data;
      game.hud.showToast(`第 ${game.day + 1} 天：賺了 $${Math.round(stats.earned).toLocaleString('en-US')}，花了 $${Math.round(stats.spent).toLocaleString('en-US')}，走了 ${this._steps.toLocaleString('en-US')} 步，打工 ${stats.jobs ?? 0} 次，吃了 ${stats.meals ?? 0} 餐`, 7000);
      return 'keep';
    }
    if (def.guide) return this._guide();
    if (def.fix) return this._fix();
    if (def.eat) life.addItem(name, -1);
    if (def.meal) life.addStat('meals'); // [網購] 外送的餐
    if (def.rest) this._usedAt[name] = this._now();
    if (def.hours) shops.hooks.advanceHours?.(def.hours);
    const healed = def.heal ? life.heal(def.heal) : 0;
    shops._done(`${def.use}${healed > 0.5 ? `，生命值 +${Math.round(healed)}` : ''}`);
    return 'keep';
  }

  /** 旅遊書：隨機挑一個景點導航過去 */
  _guide() {
    const { game } = this;
    const p = game._worldPosition();
    const spots = (game.world.doors ?? []).filter((d) => (d.use === 'temple' || d.use === 'mall' || d.use === 'cinema' || d.use === 'airport') && d.name && Math.hypot(d.ax - p.x, d.az - p.z) > 150);
    const spot = spots[Math.floor(Math.random() * spots.length)];
    if (!spot || !game.navigation?.setTarget({ x: spot.ax, z: spot.az, name: spot.name, key: `guide:${spot.id}` })) {
      game.shops._fail('翻了半天，沒有找到想去的地方');
      return 'keep';
    }
    game.shops._done(`旅遊書介紹：${spot.name}，已經幫你導航了`);
    return undefined;
  }

  /** 工具組：把 8 公尺內、沒有人開的車移到最近的停車格 */
  _fix() {
    const { game } = this;
    const { player, vehicles, garage } = game;
    let car = null;
    let best = 8;
    if (!game.interiors.active) {
      for (const other of vehicles.cars) {
        const d = Math.hypot(other.position.x - player.position.x, other.position.z - player.position.z);
        if (d < best && !other.ai && !other.driven && other.spec.kind !== 'bus') {
          best = d;
          car = other;
        }
      }
    }
    const spot = car && garage?._findCurb(player.position.x, player.position.z, car);
    if (!spot) {
      game.shops._fail(car ? '附近沒有地方可以停' : '旁邊沒有可以修的車（走到車子旁邊再用）');
      return 'keep';
    }
    garage._park(car, spot);
    game.shops._done('修好了！車子移到附近的路邊');
    return undefined;
  }

  // ---------- 衣服 ----------

  _clothes() {
    const { game, life } = this;
    const { data } = life;
    const { shops } = game;
    const outfit = findOutfit(data.outfit).id;
    const items = ownedOutfits(data.wardrobe).map((o) => ({
      label: o.name,
      detail: o.id === outfit ? '現在穿著這一套' : o.detail,
      note: o.id === outfit ? '穿著' : '穿上',
      disabled: o.id === outfit,
      action: () => {
        game._wear(o.id);
        shops._done(`換上了${o.name}`);
        return 'keep';
      },
    }));
    const gear = findGear(data.gear);
    for (const g of ownedGear(data.wardrobe)) {
      const on = g.id === gear?.id;
      items.push({
        label: `配件：${g.name}`,
        detail: on ? '現在穿戴著，再選一次拿下來' : g.detail,
        note: on ? '拿下來' : '換上',
        action: () => {
          life.setGear(on ? null : g.id);
          game._applyLook();
          shops._done(on ? '換回衣服原本的鞋子和包包' : `換上了${g.name}`);
          return 'keep';
        },
      });
    }
    return items;
  }

  /** [外型] 換膚色、臉型（免費，馬上換） */
  _appearance() {
    const { game, life } = this;
    const { shops } = game;
    const now = currentAppearance(life.data.appearance);
    const set = (change, message) => {
      life.setAppearance({ skin: now.skin.id, face: now.face.id, ...change });
      game._applyLook();
      shops._done(message);
      return 'keep';
    };
    const items = SKIN_TONES.map((skin) => ({
      label: `膚色：${skin.name}`,
      detail: skin.id === now.skin.id ? '現在的膚色' : '換成這個膚色',
      note: skin.id === now.skin.id ? '使用中' : '換上',
      disabled: skin.id === now.skin.id,
      action: () => set({ skin: skin.id }, `膚色換成${skin.name}`),
    }));
    for (const face of FACE_SHAPES) {
      items.push({
        label: `臉型：${face.name}`,
        detail: face.id === now.face.id ? '現在的臉型' : face.detail,
        note: face.id === now.face.id ? '使用中' : '換上',
        disabled: face.id === now.face.id,
        action: () => set({ face: face.id }, `臉型換成${face.name}`),
      });
    }
    return items;
  }

  // ---------- 房子 ----------

  _homes() {
    const { game, life } = this;
    const { shops, world } = game;
    return (life.data.homes ?? []).map((home) => {
      const door = world.doors.find((d) => d.id === home.id);
      const main = home.id === life.home;
      const where = door?.address || '我的房子';
      return {
        label: where,
        detail: main ? '主要的家：打開遊戲、昏倒醒來都在這裡' : home.paid > 0 ? `你買的（$${home.paid.toLocaleString('en-US')}）` : '一開始住的地方',
        note: main ? '主要的家' : '',
        disabled: !door,
        action: () => shops._sub(() => this._home(home, door, where)),
      };
    });
  }

  _home(home, door, where) {
    const { game, life } = this;
    const { shops } = game;
    const main = home.id === life.home;
    const items = [
      {
        label: '導航過去',
        detail: where,
        action: () => {
          if (!game.navigation?.setTarget({ x: door.ax, z: door.az, name: where, key: `home:${home.id}` })) return 'keep';
          return undefined;
        },
      },
      {
        label: '設成主要的家',
        detail: main ? '現在就是' : '打開遊戲、昏倒醒來會在這裡，叫車也會停到這裡',
        disabled: main,
        action: () => {
          game._setMainHome(door);
          shops._top();
          shops._done(`${where}現在是主要的家`);
          return 'keep';
        },
      },
    ];
    if (home.paid > 0) {
      const amount = Math.round(home.paid * 0.8);
      const inside = game.interiors.active && game.interiors.door?.id === home.id;
      items.push({
        label: '賣掉這間房子',
        detail: main ? '主要的家不能賣，先把別間設成主要的家' : inside ? '你在屋子裡，先出門再賣' : '用買價的八成賣掉',
        note: `+$${amount.toLocaleString('en-US')}`,
        disabled: main || inside,
        action: () =>
          shops._sub(() => [
            {
              label: `確定賣掉${where}`,
              detail: '賣掉之後就不是你的了',
              note: `+$${amount.toLocaleString('en-US')}`,
              action: () => {
                life.removeHome(home.id);
                life.earn(amount);
                game._refreshHomeMarkers();
                shops._top();
                shops._done(`賣掉了${where}，拿到 $${amount.toLocaleString('en-US')}`);
                return 'keep';
              },
            },
          ]),
      });
    }
    return items;
  }
}
