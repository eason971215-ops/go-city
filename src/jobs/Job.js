/**
 * [打工] 每一種打工（計程車、外送、快遞、公車）共用的部分和小工具。
 *
 * 一份工作（Job）由 JobSystem 建立、每格畫面呼叫 update(dt, p)，p 是玩家現在的狀態：
 *   x、z、driving、car（正在開的車）、type（車種：taxi、bus、scooter…）、kind（car｜scooter）、
 *   speed（公尺／秒）、onFoot、inside（在室內）、door（從哪個門走進室內的）、impact（這格畫面撞擊的速度）
 * markers：小地圖、全螢幕地圖上的標記 [{ x, z, color, label, name, key }]
 */

export const JOB_COLORS = {
  taxi: '#ffd23f', // 乘客、計程車
  drop: '#4fb4ff', // 目的地
  food: '#ff8a3d', // 外送
  parcel: '#3ddc84', // 快遞
  bus: '#2fd0a0', // 公車站
};

export const FOOD_USES = ['restaurant', 'cafe'];
export const PARCEL_USES = ['convenience', 'post'];

export function money(amount) {
  return `$${Math.round(amount).toLocaleString('en-US')}`;
}

/** 秒數 → 「02:35」 */
export function formatTime(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** 門的名字：住家用地址，店家用店名 */
export function placeLabel(door) {
  if (!door) return '';
  if (door.use === 'home') return door.address || door.name || '住家';
  return door.name || door.address || '那裡';
}

export class Job {
  constructor(jobs, kind, title) {
    this.jobs = jobs;
    this.kind = kind;
    this.title = title;
    this.markers = [];
    this.earned = 0; // 這份工作（這一班）賺了多少
    this._goal = null; // 現在要去的地方 { x, z, name, key }
  }

  /** 開始；做不了（附近沒有店、派不到車…）回傳 false，並自己用 toast 說明原因 */
  start() {
    return true;
  }

  update() {}

  /** 左上角的工作說明：{ title, text, time, warn } */
  panel() {
    return { title: this.title, text: '', time: '', warn: false };
  }

  /** 打工選單上「目前在做什麼」 */
  statusText() {
    return '';
  }

  goalName() {
    return this._goal?.name ?? null;
  }

  /** 設定要去的地方：用導航帶路（null：收起導航） */
  setGoal(goal) {
    this._goal = goal;
    if (goal) this.jobs.navigate(goal);
    else this.jobs.clearNav();
  }

  /** 打工選單的「重新導航」 */
  renavigate() {
    const goal = this._goal;
    if (!goal) {
      this.jobs.toast('現在沒有要去的地方', 2000);
      return;
    }
    if (this.jobs.navigate(goal)) this.jobs.toast(`導航：${goal.name}`, 2000);
  }

  /** 付錢給玩家（回傳實際付的金額） */
  pay(amount) {
    const paid = this.jobs.pay(amount);
    this.earned += paid;
    return paid;
  }

  quitLabel() {
    return '放棄這份工作';
  }

  quitDetail() {
    return '';
  }

  quitMessage() {
    return `${this.title}：不做了`;
  }

  /** 結束時收拾（光柱、乘客、導航由 JobSystem 收） */
  cleanup() {}
}
