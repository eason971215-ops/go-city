import { TELEPORTER } from './Teleporter.js'; // [傳送陣]

/**
 * [兌換碼] 輸入兌換碼領獎勵（按 Esc 暫停，點「兌換碼」）。
 *
 * - 不分大小寫，空格、連字號（-）、底線（_）和全形字都可以：「go-city」「ＧＯＣＩＴＹ」都等於 GOCITY。
 * - 每個兌換碼都可以無限次使用（2026-12-21 使用者要求）。
 * - 現在用不到的獎勵會提示原因：例如生命值已經是滿的時候輸入 FULLHP。
 *
 * 想新增兌換碼：在下面的 CODES 照格式加一行。
 *   label：兌換成功時顯示的獎勵說明
 *   cash：給多少現金
 *   heal：true = 生命值補滿
 *   clearFines：true = 罰單全部免繳
 *   item：給一個永久的道具（放在「我的東西」），tip 是兌換後告訴玩家怎麼用
 *   （同一個兌換碼可以同時給好幾種獎勵）
 *
 * 注意：這是單機遊戲，沒有伺服器，兌換碼寫在網頁的程式裡。懂程式的人打開原始碼看得到，沒辦法真的保密。
 */
export const CODES = {
  GOCITY: { label: '新手禮包：現金 $5,000', cash: 5000 },
  TAIPEI101: { label: '現金 $10,100', cash: 10100 },
  RICH888: { label: '現金 $88,888', cash: 88888 },
  FULLHP: { label: '生命值補滿', heal: true },
  NOFINE: { label: '罰單全部免繳', clearFines: true },
  TELEPORT: { label: '傳送陣（永久、無限次使用）', item: TELEPORTER, tip: '打開地圖，點任何地方就有「傳送到這裡」' }, // [傳送陣]
};

const FULL_HEALTH = 100; // 和 PlayerLife.js 的 MAX_HEALTH 一樣

/** 把輸入的文字整理成兌換碼：全形變半形、轉大寫、去掉空格／-／_ */
export function normalizeCode(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s\-_]/g, '');
}

// 表格裡的兌換碼也整理一次（就算有人用小寫或加了 - 也找得到）
const TABLE = new Map(Object.entries(CODES).map(([code, reward]) => [normalizeCode(code), reward]));

export class RedeemCodes {
  /**
   * @param {{ life: import('./PlayerLife.js').PlayerLife, save: import('./SaveGame.js').SaveGame }} deps
   */
  constructor({ life, save }) {
    this.life = life;
    this.save = save;
  }

  /**
   * 兌換。回傳 { ok, message, kind }：
   * kind = 'success' 成功、'error' 打錯了、'keep' 現在用不到
   */
  redeem(text) {
    const code = normalizeCode(text);
    if (!code) return { ok: false, kind: 'error', message: '請先輸入兌換碼' };
    const reward = TABLE.get(code);
    if (!reward) return { ok: false, kind: 'error', message: '沒有這個兌換碼，請檢查有沒有打錯' };

    const { life } = this;
    const item = reward.item && !(life.data.items[reward.item] > 0) ? reward.item : null; // 永久的道具拿一個就好
    if (reward.item && !item) return { ok: false, kind: 'keep', message: `你已經有${reward.item}了，不限次數，直接用就好：${reward.tip}` };
    const wasted = life.wasted || life.health <= 0; // 昏倒中（正在送醫）
    const cash = Math.max(0, Math.round(reward.cash ?? 0));
    const heal = Boolean(reward.heal) && !wasted && life.health < FULL_HEALTH;
    const clearFines = Boolean(reward.clearFines) && life.fines > 0;
    if (!cash && !heal && !clearFines && !item) {
      // 什麼都給不了：告訴玩家原因
      let why = '現在用不到這個兌換碼';
      if (reward.heal && wasted) why = '昏倒的時候不能補血';
      else if (reward.heal && !reward.clearFines) why = '你的生命值已經是滿的';
      else if (reward.clearFines && !reward.heal) why = '你現在沒有罰單';
      return { ok: false, kind: 'keep', message: `${why}，需要的時候再輸入一次` };
    }

    if (item) life.addItem(item);
    if (cash) life.earn(cash);
    if (heal) life.heal(FULL_HEALTH);
    if (clearFines) life.reduceFines(life.fines);
    this.save.markDirty();
    this.save.flush(); // 馬上存檔（領到的錢不會因為關掉網頁不見）
    return { ok: true, kind: 'success', message: `兌換成功！獲得：${reward.label}${reward.tip ? `。${reward.tip}` : ''}` };
  }
}
