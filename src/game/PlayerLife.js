import { doorRecord } from './farHomes.js';
import { clamp } from '../utils/math.js';

const MAX_HEALTH = 100;
const TOUGHNESS = 10; // 血量是原本的 10 倍：受傷只扣原本的十分之一（血條、吃東西回血照舊用 100 當滿）
const REGEN_DELAY = 8; // 多久沒受傷之後開始慢慢回血（秒）
const REGEN_RATE = 1.5; // 每秒回幾點
const REGEN_CAP = 60; // 自己慢慢回血最多回到這裡（要回滿得吃東西、看醫生、休息）
const WAKE_HEALTH = 30; // 昏倒途中關掉網頁（存檔的生命值是 0），下次打開時的生命值
export const FITNESS_MAX = 10; // 體能最高幾點（健身房練出來的）
const FITNESS_REGEN = 2; // 每 1 點體能，自己慢慢回血的上限多幾點（10 點 = 回到 80）

/**
 * 玩家的「生活」：現金、銀行存款、生命值、罰單、家、買的車與衣服。
 * 所有改變都會存檔，也會更新畫面右上角的錢與生命值。
 *
 * 花錢 pay()：先用現金，不夠的部分自動從銀行扣（刷卡）；兩邊加起來不夠就買不起。
 */
export class PlayerLife {
  constructor({ save, hud, onWasted = null }) {
    this.save = save;
    this.hud = hud;
    this.onWasted = onWasted; // 生命值歸零時呼叫（昏倒、送回家）
    this.wasted = false;
    this.sinceHurt = Infinity; // 距離上次受傷幾秒
    this._hurtCooldown = 0;
    if (!(this.data.health > 0)) this.data.health = WAKE_HEALTH;
    hud.setMoney(this.cash);
    hud.setHealth(this.health / MAX_HEALTH);
  }

  get data() {
    return this.save.data;
  }

  get cash() {
    return this.data.cash;
  }

  get bank() {
    return this.data.bank;
  }

  get health() {
    return this.data.health;
  }

  get fines() {
    return this.data.fines;
  }

  get home() {
    return this.data.home;
  }

  /** 體能 0～10（健身房） */
  get fitness() {
    return Math.min(FITNESS_MAX, Math.max(0, this.data.fitness ?? 0));
  }

  /** 自己慢慢回血最多回到哪裡：60，體能越好越高 */
  get regenCap() {
    return REGEN_CAP + this.fitness * FITNESS_REGEN;
  }

  /** 現金加銀行，總共能花多少 */
  get spendable() {
    return this.data.cash + this.data.bank;
  }

  /** 每格畫面呼叫（暫停時不呼叫）：受傷冷卻；很久沒受傷就慢慢回血 */
  update(dt) {
    this._hurtCooldown = Math.max(0, this._hurtCooldown - dt);
    this.sinceHurt += dt;
    const health = this.data.health;
    const cap = this.regenCap;
    if (this.wasted || health <= 0 || health >= cap || this.sinceHurt < REGEN_DELAY) return;
    this.data.health = Math.min(cap, health + REGEN_RATE * dt);
    this.hud.setHealth(this.data.health / MAX_HEALTH);
    this.save.markDirty();
  }

  /** 賺錢（打工、賣車…） */
  earn(amount, { quiet = false } = {}) {
    amount = Math.round(amount);
    if (amount <= 0) return;
    this.data.cash += amount;
    this.data.stats.earned += amount;
    this.hud.setMoney(this.data.cash, quiet ? 0 : amount);
    this.save.markDirty();
  }

  /** 付錢：先付現金，不夠再刷卡（扣銀行）；不夠就回傳 false、不扣錢 */
  pay(amount) {
    amount = Math.round(amount);
    if (amount <= 0) return true;
    if (this.spendable < amount) return false;
    const fromCash = Math.min(this.data.cash, amount);
    this.data.cash -= fromCash;
    this.data.bank -= amount - fromCash;
    this.data.stats.spent += amount;
    this.hud.setMoney(this.data.cash, -amount);
    this.save.markDirty();
    return true;
  }

  deposit(amount) {
    amount = Math.min(Math.round(amount), this.data.cash);
    if (amount <= 0) return 0;
    this.data.cash -= amount;
    this.data.bank += amount;
    this.hud.setMoney(this.data.cash, -amount);
    this.save.markDirty();
    return amount;
  }

  withdraw(amount) {
    amount = Math.min(Math.round(amount), this.data.bank);
    if (amount <= 0) return 0;
    this.data.bank -= amount;
    this.data.cash += amount;
    this.hud.setMoney(this.data.cash, amount);
    this.save.markDirty();
    return amount;
  }

  heal(amount) {
    const before = this.data.health;
    this.data.health = clamp(before + amount, 0, MAX_HEALTH);
    this.hud.setHealth(this.data.health / MAX_HEALTH);
    this.save.markDirty();
    return this.data.health - before;
  }

  /** 受傷（被車撞、摔下來、撞車）；cooldown 秒內不重複扣血 */
  hurt(amount, cooldown = 0.6) {
    if (this.wasted || amount <= 0 || this._hurtCooldown > 0) return false;
    this._hurtCooldown = cooldown;
    this.sinceHurt = 0;
    this.data.health = clamp(this.data.health - amount / TOUGHNESS, 0, MAX_HEALTH);
    this.hud.setHealth(this.data.health / MAX_HEALTH, true);
    this.save.markDirty();
    if (this.data.health <= 0) {
      this.wasted = true;
      this.onWasted?.();
    }
    return true;
  }

  /** 從昏倒中醒來：生命值回滿 */
  revive() {
    this.wasted = false;
    this.data.health = MAX_HEALTH;
    this.hud.setHealth(1);
    this.save.markDirty();
  }

  /** 開罰單（闖紅燈、撞到人…） */
  addFine(amount) {
    this.data.fines += Math.round(amount);
    this.save.markDirty();
  }

  /** 罰單減免（例如上完交通安全講習） */
  reduceFines(amount) {
    this.data.fines = Math.max(0, this.data.fines - Math.round(amount));
    this.save.markDirty();
  }

  payFines() {
    const due = this.data.fines;
    if (due <= 0) return 0;
    if (!this.pay(due)) return -1;
    this.data.fines = 0;
    this.save.markDirty();
    return due;
  }

  /** 統計數字加一（吃了幾餐、做了幾個工作…） */
  addStat(name, count = 1) {
    this.data.stats[name] = (this.data.stats[name] ?? 0) + count;
    this.save.markDirty();
  }

  setHome(id) {
    this.data.home = id;
    this.addHome(id, 0);
    this.save.markDirty();
  }

  /** [我的房子] 這間是不是玩家的 */
  ownsHome(id) {
    return id != null && (id === this.data.home || (this.data.homes ?? []).some((home) => home.id === id));
  }

  /** door：信義區外面的房子要把門的資料一起記下來（那裡的地圖走近才會載入，見 farHomes.js） */
  addHome(id, paid, door = null) {
    this.data.homes ??= [];
    if (!this.data.homes.some((home) => home.id === id)) {
      this.data.homes.push({ id, paid: Math.max(0, Math.round(paid)), ...(door?.region ? { door: doorRecord(door) } : null) });
    }
    this.save.markDirty();
  }

  removeHome(id) {
    this.data.homes = (this.data.homes ?? []).filter((home) => home.id !== id);
    this.save.markDirty();
  }

  /** 買房子：原本的房子還是你的；記住花了多少錢（之後可以賣掉） */
  buyHome(id, price, door = null) {
    this.addHome(id, price, door);
    this.data.home = id;
    this.data.homePaid = Math.max(0, Math.round(price));
    this.save.markDirty();
  }

  /** 健身：體能 +1（最多 10）；回傳有沒有變好 */
  train() {
    if (this.fitness >= FITNESS_MAX) return false;
    this.data.fitness = this.fitness + 1;
    this.save.markDirty();
    return true;
  }

  /** 健身房的次數卡：買了加次數，用一次減一次 */
  get gymPasses() {
    return Math.max(0, this.data.gymPasses ?? 0);
  }

  addGymPasses(count) {
    this.data.gymPasses = this.gymPasses + count;
    this.save.markDirty();
  }

  useGymPass() {
    if (this.gymPasses <= 0) return false;
    this.data.gymPasses = this.gymPasses - 1;
    this.save.markDirty();
    return true;
  }

  /** 髮型與髮色 { style, color }（Outfits.js） */
  setHair(hair) {
    this.data.hair = hair;
    this.save.markDirty();
  }

  /** [外型] 膚色、臉型 { skin, face }（Outfits.js 的 SKIN_TONES、FACE_SHAPES id） */
  setAppearance(appearance) {
    this.data.appearance = appearance;
    this.save.markDirty();
  }

  /** 配件（鞋子＋包包，Outfits.js 的 GEAR id；null = 拿下來） */
  setGear(id) {
    this.data.gear = id;
    this.save.markDirty();
  }

  addItem(name, count = 1) {
    this.data.items[name] = (this.data.items[name] ?? 0) + count;
    this.save.markDirty();
  }

  /** 買車：記在名下（車子停在哪由車輛系統決定） */
  addVehicle(entry) {
    this.data.vehicles.push(entry);
    this.save.markDirty();
  }

  removeVehicle(id) {
    const list = this.data.vehicles;
    const index = list.findIndex((v) => v.id === id);
    if (index >= 0) list.splice(index, 1);
    this.save.markDirty();
  }

  setOutfit(outfit) {
    this.data.outfit = outfit;
    this.save.markDirty();
  }

  ownsClothes(id) {
    return this.data.wardrobe.includes(id);
  }

  addClothes(id) {
    if (!this.data.wardrobe.includes(id)) this.data.wardrobe.push(id);
    this.save.markDirty();
  }
}
