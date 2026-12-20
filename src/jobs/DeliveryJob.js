import { formatDistance } from '../game/Navigation.js';
import { FOOD_USES, JOB_COLORS, Job, PARCEL_USES, formatTime, money, placeLabel } from './Job.js';

/**
 * [打工] 外送員（food）、快遞員（parcel）：到店家取貨，在時間內送到住家門口。走路、騎機車、開車都可以，
 * 但東西要交到門口：開汽車要下車走過去（機車停在門口旁邊就可以交）。
 *
 * 外送：附近的餐廳、咖啡店取餐 → 送到 250～900 公尺外的一戶住家。時間 = 走路路線長 ÷ 6 + 45 秒。
 *   錢 = $120 + 路線每公尺 $0.3 ＋ 小費（每提早 1 秒 $2，最多 $120）；騎車撞到東西餐點會灑出來（每次少 20%）；
 *   時間到客人就取消訂單（沒有錢）。
 * 快遞：附近的便利商店、郵局拿 3 個包裹 → 3 戶住家（順序隨你）。時間 = 全部路線長 ÷ 5.5 + 每件 30 秒。
 *   每送到一件 $90 + 那一段路每公尺 $0.25；全部送完再加 $150 ＋ 每剩 1 秒 $1。時間到，沒送的包裹退回（送到的錢照拿）。
 */

const PICKUP_FOOT = 3.2; // 走路：離店門口多近算到了
const PICKUP_RIDE = 7; // 騎車、開車：離店門口多近（還要停下來）
const DROP_FOOT = 3;
const DROP_SCOOTER = 6; // 機車停在門口旁邊就可以交貨
const STOP_SPEED = 1.5;
const SPILL_IMPACT = 7; // 撞擊速度超過這個，餐點會灑出來
const FOOD = {
  title: '外送員',
  uses: FOOD_USES,
  color: JOB_COLORS.food,
  min: 250, // 客人離餐廳多遠（直線）
  max: 900,
  speed: 6, // 時間 = 走路路線長 ÷ speed + extra
  extra: 45,
};
const PARCEL = {
  title: '快遞員',
  uses: PARCEL_USES,
  color: JOB_COLORS.parcel,
  count: 3,
  min: 150, // 每一戶離上一個地方多遠
  max: 550,
  speed: 5.5,
  extra: 30, // 每一件
};

export class DeliveryJob extends Job {
  constructor(jobs, kind) {
    const def = kind === 'food' ? FOOD : PARCEL;
    super(jobs, kind, def.title);
    this.def = def;
    this.state = 'pickup'; // pickup｜deliver
    this.shop = null; // 取貨的店（門）
    this.stops = []; // 要送的住家 [{ door, leg（從上一個地方走過去的路線長）, done }]
    this.time = 0;
    this.total = 0;
    this.spills = 0;
    this.delivered = 0;
    this._spillCool = 0;
    this._hint = null;
  }

  start(p) {
    const jobs = this.jobs;
    const def = this.def;
    const pick = jobs.pickShop(p.x, p.z, def.uses, { max: 700, among: 4 });
    if (!pick) {
      jobs.toast(this.kind === 'food' ? '附近沒有餐廳可以接單' : '附近沒有便利商店或郵局', 2800);
      return false;
    }
    this.shop = pick.door;
    const name = placeLabel(this.shop);
    this._showShop();
    this.setGoal({ x: this.shop.ax, z: this.shop.az, name, key: 'job:shop' });
    jobs.toast(
      this.kind === 'food'
        ? `接到外送單！先到「${name}」取餐（${formatDistance(pick.d)}，橘色光柱）`
        : `接到快遞！先到「${name}」拿 3 個包裹（${formatDistance(pick.d)}，綠色光柱）`,
      3600,
    );
    jobs.chime('start');
    return true;
  }

  _showShop() {
    const shop = this.shop;
    this.jobs.beacon(0).show(shop.ax, shop.y, shop.az, this.def.color);
    this.markers = [{ x: shop.ax, z: shop.az, color: this.def.color, label: '取', name: `取貨：${placeLabel(shop)}`, key: 'job:shop' }];
  }

  update(dt, p) {
    if (this.state === 'pickup') {
      if (this._reached(p, this.shop, PICKUP_FOOT, PICKUP_RIDE, true)) this._pickUp(p);
      return;
    }
    this.time -= dt;
    // 騎車撞到東西：餐點灑出來（快遞的包裹不怕撞）
    this._spillCool -= dt;
    if (this.kind === 'food' && p.impact > SPILL_IMPACT && this._spillCool <= 0 && this.spills < 3) {
      this.spills++;
      this._spillCool = 2;
      this.jobs.toast('餐點灑出來了！（這單少 20%）', 2400);
    }
    this._hint = null;
    for (const stop of this.stops) {
      if (stop.done) continue;
      if (this._reached(p, stop.door, DROP_FOOT, DROP_SCOOTER, false)) {
        this._deliver(stop, p);
        if (!this.jobs.active) return; // 最後一件送完，工作結束
        continue;
      }
      if (p.kind === 'car' && Math.hypot(stop.door.ax - p.x, stop.door.az - p.z) < 30) this._hint = '下車，把東西拿到門口（藍色光柱）';
    }
    if (this.time <= 0) this._timeUp();
  }

  /**
   * 到了 door 的門口沒有：走路 foot 公尺內；騎機車（或 allowCar 時開汽車）ride 公尺內而且停下來；
   * 開汽車也可以停在門口前面的路邊（取貨時）；人在那棟建築裡面也算。
   */
  _reached(p, door, foot, ride, allowCar) {
    if (p.inside) return p.door === door || (p.door && p.door.building === door.building);
    const d = Math.hypot(door.ax - p.x, door.az - p.z);
    if (Math.abs(p.y - door.y) > 3) return false;
    if (p.onFoot) return d <= foot;
    if (p.speed > STOP_SPEED) return false;
    if (p.kind === 'scooter' || allowCar) {
      if (d <= ride) return true;
      if (!allowCar) return false;
      const curb = this.jobs.curbFor(door);
      return Boolean(curb) && Math.hypot(curb.x - p.x, curb.z - p.z) <= Math.max(8, curb.half * 2 + 2) && curb.distance <= 20;
    }
    return false;
  }

  /** 拿到東西了：決定要送去哪裡、開始計時 */
  _pickUp(p) {
    const jobs = this.jobs;
    const stops = this._planStops();
    if (stops.length === 0) {
      jobs.end('這附近找不到要送的住戶，這單取消了', 'fail');
      return;
    }
    this.stops = stops;
    this.state = 'deliver';
    const def = this.def;
    const walk = stops.reduce((sum, stop) => sum + stop.leg, 0);
    this.total = Math.round(this.kind === 'food' ? walk / def.speed + def.extra : walk / def.speed + def.extra * stops.length);
    this.time = this.total;
    this._showStops();
    this._aim(p);
    if (this.kind === 'food') {
      jobs.toast(`取到餐點了！${formatTime(this.time)} 內送到「${placeLabel(stops[0].door)}」（藍色光柱）`, 3400);
    } else {
      jobs.toast(`拿到 ${stops.length} 個包裹了！${formatTime(this.time)} 內送到 ${stops.length} 戶（順序隨你，藍色光柱）`, 3600);
    }
    jobs.chime('checkpoint');
  }

  /** 要送的住家：外送 1 戶、快遞 3 戶（不送到自己家、每戶之間隔開一點、走得到） */
  _planStops() {
    const jobs = this.jobs;
    const def = this.def;
    const count = def.count ?? 1;
    const home = jobs.game._home;
    const stops = [];
    let from = this.shop;
    for (let n = 0; n < count; n++) {
      let stop = null;
      for (let i = 0; i < 10 && !stop; i++) {
        const door = jobs.randomDoor(from.ax, from.az, def.min, def.max, (d) => {
          if (d.use !== 'home' || d.building === home?.building || d.building === this.shop.building) return false;
          return stops.every((s) => Math.hypot(s.door.ax - d.ax, s.door.az - d.az) > 60);
        });
        if (!door) break;
        const leg = jobs.routeLength(from.ax, from.az, door.ax, door.az, false);
        if (leg < def.max * 1.8) stop = { door, leg, done: false };
      }
      if (!stop) break;
      stops.push(stop);
      from = stop.door;
    }
    return stops;
  }

  _showStops() {
    const jobs = this.jobs;
    jobs.hideBeacons();
    const markers = [];
    this.stops.forEach((stop, index) => {
      if (stop.done) return;
      const door = stop.door;
      jobs.beacon(index).show(door.ax, door.y, door.az, JOB_COLORS.drop);
      const label = this.stops.length > 1 ? String(index + 1) : '送';
      markers.push({ x: door.ax, z: door.az, color: JOB_COLORS.drop, label, name: `送到：${placeLabel(door)}`, key: `job:stop:${index}` });
    });
    this.markers = markers;
  }

  /** 導航到最近的、還沒送的那一戶 */
  _aim(p) {
    let best = null;
    for (const stop of this.stops) {
      if (stop.done) continue;
      const d = Math.hypot(stop.door.ax - p.x, stop.door.az - p.z);
      if (!best || d < best.d) best = { stop, d };
    }
    if (!best) return;
    const door = best.stop.door;
    this.setGoal({ x: door.ax, z: door.az, name: placeLabel(door), key: `job:stop:${this.stops.indexOf(best.stop)}` });
  }

  _deliver(stop, p) {
    const jobs = this.jobs;
    stop.done = true;
    this.delivered++;
    if (this.kind === 'food') {
      const base = 120 + stop.leg * 0.3;
      const tip = Math.min(120, Math.max(0, this.time) * 2);
      const rate = Math.max(0.4, 1 - this.spills * 0.2);
      const paid = this.pay(Math.round(((base + tip) * rate) / 5) * 5);
      jobs.completed('foodOrders');
      const note = this.spills > 0 ? '（餐點灑出來，少了一些）' : tip > 0 ? `（含小費 ${money(Math.round(tip * rate))}）` : '';
      jobs.end(`送達！收到 ${money(paid)}${note}`, 'success');
      return;
    }
    const paid = this.pay(Math.round((90 + stop.leg * 0.25) / 5) * 5);
    jobs.countStat('parcels');
    const left = this.stops.filter((s) => !s.done).length;
    if (left === 0) {
      const bonus = this.pay(150 + Math.max(0, this.time));
      jobs.completed(null); // 整趟送完才算完成一份工作
      jobs.end(`包裹全部送完了！這件 ${money(paid)}，全部送完獎金 ${money(bonus)}（這趟共 ${money(this.earned)}）`, 'success');
      return;
    }
    jobs.toast(`包裹送到了！收到 ${money(paid)}（還有 ${left} 件）`, 2800);
    jobs.chime('checkpoint');
    this._showStops();
    this._aim(p);
  }

  _timeUp() {
    if (this.kind === 'food') {
      this.jobs.end('時間到，客人取消訂單了（這單沒有錢）', 'fail');
      return;
    }
    const left = this.stops.filter((s) => !s.done).length;
    if (this.delivered > 0) this.jobs.completed(null); // 有送到幾件也算做了一份工作
    this.jobs.end(`時間到，${left} 件包裹退回店裡（送到的 ${this.delivered} 件共 ${money(this.earned)}）`, 'fail');
  }

  // ---------- 畫面上的說明 ----------

  panel(p) {
    const name = placeLabel(this.shop);
    if (this.state === 'pickup') {
      const d = Math.hypot(this.shop.ax - p.x, this.shop.az - p.z);
      const color = this.kind === 'food' ? '橘色' : '綠色';
      const text = this.kind === 'food' ? `到「${name}」取餐（${color}光柱，${formatDistance(d)}）` : `到「${name}」拿包裹（${color}光柱，${formatDistance(d)}）`;
      return { title: this.title, text, time: '', warn: false };
    }
    const left = this.stops.filter((s) => !s.done);
    const next = this._goal ? this.stops[Number(this._goal.key.split(':')[2])] : left[0];
    const target = next && !next.done ? next : left[0];
    if (!target) return { title: this.title, text: '', time: formatTime(this.time), warn: false };
    const d = Math.hypot(target.door.ax - p.x, target.door.az - p.z);
    let text;
    if (this._hint) text = this._hint;
    else if (this.kind === 'food') text = `把餐點送到「${placeLabel(target.door)}」（藍色光柱，${formatDistance(d)}）`;
    else text = `包裹還有 ${left.length} 件：最近的「${placeLabel(target.door)}」（${formatDistance(d)}）`;
    const title = this.kind === 'food' ? '外送員' : `快遞員・已賺 ${money(this.earned)}`;
    return { title, text, time: formatTime(this.time), warn: this.time < 20 };
  }

  statusText() {
    if (this.state === 'pickup') return `去「${placeLabel(this.shop)}」${this.kind === 'food' ? '取餐' : '拿包裹'}`;
    if (this.kind === 'food') return `送餐中（剩 ${formatTime(this.time)}）`;
    return `送包裹中：還有 ${this.stops.filter((s) => !s.done).length} 件（剩 ${formatTime(this.time)}）`;
  }

  quitLabel() {
    return this.kind === 'food' ? '取消這單（不送了）' : '不送了（包裹退回）';
  }

  quitDetail() {
    if (this.kind === 'food') return '取消之後這單沒有錢';
    return this.delivered > 0 ? `已經送到的 ${this.delivered} 件，錢照拿（${money(this.earned)}）` : '還沒送到的包裹沒有錢';
  }

  quitMessage() {
    if (this.kind === 'food') return '外送：這單取消了';
    return `快遞：剩下的包裹退回了（這趟賺了 ${money(this.earned)}）`;
  }
}
