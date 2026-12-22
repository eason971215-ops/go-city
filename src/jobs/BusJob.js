import { completeLook } from '../player/People.js'; // [人物細緻]
import { formatDistance } from '../game/Navigation.js';
import { JOB_COLORS, Job, formatTime, money } from './Job.js';

/**
 * [打工] 公車司機：開公車跑「G1 市區循環」，沿路是地圖上真的公車站（BusStops.js）。
 *
 * - 沒在開公車：公車總站派一台公車停到附近的大馬路邊（JobSystem.dispatch），走過去上車
 * - 一班 6 站：從公車前面最近的站開始，每一站相隔 250～800 公尺、大致往前開；跑完休息幾秒自動發下一班，直到收班
 * - 車上看得到乘客（BusCabin：半透明車窗、車廂、坐在座位上的人）；最多 16 個座位
 * - 站牌有人等車（大馬路的站人比較多）；每位乘客上車時決定在哪一站下車，快到站時會按下車鈴
 * - 到站：在站牌前面（藍色光柱）停下來，先從後門下車、再從前門上車；上下車時開走，還沒上車的人回去等
 * - 收入：每位上車的乘客 $15（上車刷卡）＋ 每站 $40 ＋ 準時到站 $30；跑完一班再加 $200
 * - 沒人上下車的站可以直接開過去；有人等車或要下車卻過站不停：等車的人沒上到車、要下車的人多坐一站，不會拿到這站的錢
 * - 撞車會嚇到乘客：這站少收 $20
 * - 離開公車超過 60 秒就收班（車上的乘客都下車）
 */

const STOP_COUNT = 6;
const ROUTE_NAME = 'G1 市區循環';
const FIRST_MAX = 700; // 第一站離公車多遠
const LEG_MIN = 250; // 每一站之間（直線）
const LEG_MAX = 800;
const LEG_ROUTE_MAX = 1600; // 開車路線最長
const STOP_REACH = 12; // 停在站牌前面多近算到站
const STOP_SPEED = 1;
const MIN_STOP = 2.5; // 到站至少停幾秒
const ALIGHT_EVERY = 0.8; // 每幾秒下車一位
const BOARD_EVERY = 0.9; // 看不到的乘客（站牌最多畫 4 位）每幾秒上車一位
const WAIT_SHOW = 4; // 站牌旁最多畫幾位等車的人
const WALKERS = 3; // 下車走開的人最多同時畫幾位
const LEG_SPEED = 7; // 準時：路線長 ÷ 7 公尺／秒 + 25 秒
const LEG_EXTRA = 25;
const AWAY_LIMIT = 60;
const CURB_GAP = 1.7; // 公車停在離路緣多遠（車道中間）
const FARE = 15;
const STOP_PAY = 40;
const ON_TIME_PAY = 30;
const RUN_BONUS = 200;
const NEXT_RUN = 6; // 跑完一班，幾秒後發下一班
const SCARE_IMPACT = 6; // 撞得多大力會嚇到乘客
const SCARE_COST = 20;
const PASS_AHEAD = 14; // 開過站牌幾公尺算過站

export class BusJob extends Job {
  constructor(jobs) {
    super(jobs, 'bus', '公車司機');
    this.state = 'fetch'; // fetch｜drive｜stop｜layover（一班跑完，等下一班）
    this.bus = null;
    this.route = []; // [{ stop, leg, name, at, waiting: [colors]（等車的人，_aim 時決定） }]
    this.index = 0;
    this.runs = 0; // 跑完幾班
    this.riders = []; // 車上的乘客 [{ seat, colors, dest（在第幾站下車） }]
    this.carried = 0; // 這班載了幾位
    this.timer = 0; // 準時到站的倒數；layover 時是發車倒數
    this.away = 0;
    this.penalty = 0; // 這站撞車扣的錢
    this._scareCool = 0;
    this._at = { x: 0, z: 0 };
    this._before = false; // 公車已經開到這站前面（用來判斷過站不停）
    this._token = 0; // 上下車的回呼：站別不同時作廢
    this._stop = null; // 到站時：{ alight: [要下車的乘客], waiting, done（已上車的編號）, walking, extra, time, left, fares }
  }

  get cabin() {
    return this.jobs.busCabin;
  }

  start(p) {
    const jobs = this.jobs;
    if (!jobs.busStops.length) {
      jobs.toast('這張地圖沒有公車站', 2400);
      return false;
    }
    if (p.type === 'bus') {
      this.bus = p.car;
      return this._begin(p.car, true);
    }
    const bus = jobs.dispatch('bus', p);
    if (!bus) {
      jobs.toast('附近的大馬路找不到地方停公車，到大一點的路旁邊再試試', 3000);
      return false;
    }
    this.bus = bus;
    this.state = 'fetch';
    const { x, y, z } = bus.position;
    jobs.beacon(0).show(x, y, z, JOB_COLORS.bus);
    this.markers = [{ x, z, color: JOB_COLORS.bus, label: '車', name: '派來的公車', key: 'job:bus-car' }];
    this.setGoal({ x, z, name: '派來的公車', key: 'job:bus-car' });
    jobs.toast('公車總站派了一台公車停在附近的大馬路邊（綠色光柱），走過去按 F 上車', 3800);
    jobs.chime('start');
    return true;
  }

  /** 坐上公車了（或下一班）：排好站，開始跑 */
  _begin(bus, first) {
    const jobs = this.jobs;
    let route = this._planRoute(bus);
    if (route.length < 3) route = this._planRoute(bus, true); // 前面的站太少：哪個方向都可以（要迴轉）
    if (route.length < 3) {
      jobs.toast('附近的公車站太少，開到大馬路附近再試試', 3000);
      if (!first) jobs.end(this.runs > 0 ? `附近沒有下一班的路線，先收班了（這班賺了 ${money(this.earned)}）` : null, 'toggle');
      return false;
    }
    this.cabin.attach(bus);
    this.route = route;
    this.index = 0;
    this.carried = 0;
    this.state = 'drive';
    this._aim();
    const number = this.runs > 0 ? `第 ${this.runs + 1} 班` : '';
    jobs.toast(`「${ROUTE_NAME}」${number}發車！共 ${route.length} 站，第一站「${route[0].name}」（藍色光柱）`, 3600);
    jobs.chime('start');
    return true;
  }

  /** 從公車前面最近的站開始，一站一站往前排（relaxed：不管方向，站也可以離遠一點） */
  _planRoute(bus, relaxed = false) {
    const jobs = this.jobs;
    const stops = jobs.busStops;
    const route = [];
    let px = bus.position.x;
    let pz = bus.position.z;
    let fx = bus.fx;
    let fz = bus.fz;
    for (let n = 0; n < STOP_COUNT; n++) {
      const min = n === 0 ? 25 : LEG_MIN;
      const max = (n === 0 ? FIRST_MAX : LEG_MAX) * (relaxed ? 1.4 : 1);
      const candidates = [];
      for (const stop of stops) {
        if (route.some((r) => r.stop === stop || Math.hypot(r.stop.x - stop.x, r.stop.z - stop.z) < 150)) continue;
        const dx = stop.x - px;
        const dz = stop.z - pz;
        const d = Math.hypot(dx, dz);
        if (d < min || d > max) continue;
        if (!relaxed && (dx * fx + dz * fz) / d < (n === 0 ? 0.2 : -0.3)) continue; // 往前開
        candidates.push({ stop, d });
      }
      if (n === 0) candidates.sort((a, b) => a.d - b.d);
      else shuffle(candidates, jobs.rand);
      let picked = null;
      for (const { stop } of candidates.slice(0, 6)) {
        const at = stopPoint(jobs, stop);
        const leg = jobs.routeLength(px, pz, at.x, at.z, true, { x: fx, z: fz });
        if (leg <= LEG_ROUTE_MAX * (relaxed ? 1.5 : 1)) {
          picked = { stop, leg, name: uniqueName(stopName(jobs, stop), stop, route), at, waiting: null };
          break;
        }
      }
      if (!picked) break;
      route.push(picked);
      const d = Math.hypot(picked.at.x - px, picked.at.z - pz) || 1;
      fx = (picked.at.x - px) / d;
      fz = (picked.at.z - pz) / d;
      px = picked.at.x;
      pz = picked.at.z;
    }
    return route;
  }

  /** 這一站有幾位要下車 */
  _alighting(index = this.index) {
    return this.riders.filter((r) => r.dest === index);
  }

  /** 下一站：光柱、標記、導航、站牌旁等車的人、下車鈴 */
  _aim() {
    const jobs = this.jobs;
    const next = this.route[this.index];
    const last = this.index === this.route.length - 1;
    this.timer = next.leg / LEG_SPEED + LEG_EXTRA;
    this.penalty = 0;
    this._before = false;
    jobs.hideBeacons();
    jobs.beacon(0).show(next.at.x, next.at.y, next.at.z, JOB_COLORS.drop);
    this.markers = this.route.slice(this.index).map((r, k) => ({
      x: r.at.x,
      z: r.at.z,
      color: k === 0 ? JOB_COLORS.drop : JOB_COLORS.bus,
      label: String(this.index + k + 1),
      name: `${ROUTE_NAME} 第 ${this.index + k + 1} 站：${r.name}`,
      key: `job:bus-stop:${this.index + k}`,
    }));
    this.setGoal({ x: next.at.x, z: next.at.z, name: next.name, key: `job:bus-stop:${this.index}` });
    // 等車的人（終點站沒有人上車；車上坐不下的就不等這班）
    if (!next.waiting) {
      const rank = next.stop.rank ?? 3;
      const rand = jobs.rand;
      let count = last ? 0 : rank >= 5 ? rand.int(2, 5) : rank >= 4 ? rand.int(1, 4) : rand.int(0, 3);
      const free = this.cabin.capacity - this.riders.length + this._alighting().length;
      count = Math.max(0, Math.min(count, free));
      next.waiting = [];
      for (let i = 0; i < count; i++) next.waiting.push(randomLook(rand));
    }
    this._showWaiting(next.waiting);
    // 下車鈴：_next 把它接在上一站的訊息後面
    const off = this._alighting().length;
    this._bell = off > 0 ? `叮咚！下一站有 ${off} 位要下車` : '';
  }

  /** 站牌旁邊等車的人（最多畫 4 位，第一位招手） */
  _showWaiting(list) {
    const jobs = this.jobs;
    const crowd = jobs.crowd(WAIT_SHOW + WALKERS);
    const stop = this.route[this.index]?.stop;
    for (let i = 0; i < WAIT_SHOW; i++) {
      const person = crowd[i];
      if (i >= list.length || !stop) {
        if (person.state === 'wait') person.hide();
        continue;
      }
      person.colors = list[i];
      person.model.setColors(list[i]);
      const along = 0.6 + i * 0.9;
      const out = 0.8 + (i % 2) * 0.6;
      const x = stop.x + stop.ox * out + stop.tx * along;
      const z = stop.z + stop.oz * out + stop.tz * along;
      person.wait(x, jobs.spots.walkHeight(x, z), z, Math.atan2(stop.ox, stop.oz), i === 0);
    }
  }

  update(dt, p) {
    const jobs = this.jobs;
    const inBus = p.driving && p.type === 'bus';
    if (this.state !== 'fetch') this.cabin.update(dt);
    if (this.state === 'fetch') {
      if (inBus) {
        this.bus = p.car;
        this._begin(p.car, false);
      }
      return;
    }
    if (!inBus) {
      this.away += dt;
      if (this.away > AWAY_LIMIT) jobs.end(`離開公車太久，先收班了（跑完 ${this.runs} 班、賺了 ${money(this.earned)}）`, 'toggle');
      if (this.state === 'stop') this._cancelStop(false);
      return;
    }
    this.away = 0;
    this.bus = p.car;
    if (p.car !== this.cabin.bus) this.cabin.attach(p.car);
    const bus = p.car;

    if (this.state === 'layover') {
      this.timer -= dt;
      if (this.timer <= 0) this._begin(bus, false);
      return;
    }

    // 撞車：乘客嚇一跳
    this._scareCool -= dt;
    if (p.impact > SCARE_IMPACT && this._scareCool <= 0 && this.riders.length > 0) {
      this._scareCool = 2;
      this.penalty += SCARE_COST;
      jobs.toast(`車上的乘客嚇了一跳！這站少收 ${money(SCARE_COST)}`, 2200);
      jobs.chime('fail');
    }

    const next = this.route[this.index];
    if (this.state === 'drive') {
      this.timer -= dt;
      const d = Math.hypot(bus.position.x - next.at.x, bus.position.z - next.at.z);
      if (d < STOP_REACH && p.speed < STOP_SPEED) {
        this._arrive(bus);
        return;
      }
      // 過站：順著站牌的方向開到站牌前面，再開過去
      const stop = next.stop;
      const dx = bus.position.x - next.at.x;
      const dz = bus.position.z - next.at.z;
      const ahead = dx * stop.tx + dz * stop.tz;
      const side = Math.abs(dx * stop.tz - dz * stop.tx);
      const aligned = bus.fx * stop.tx + bus.fz * stop.tz > 0.5;
      if (aligned && side < 25 && ahead > -60 && ahead < 0) this._before = true;
      if (this._before && ahead > PASS_AHEAD) this._passed();
      return;
    }
    this._updateStop(dt, p, bus);
  }

  /** 到站：先下車、再上車 */
  _arrive(bus) {
    const jobs = this.jobs;
    const next = this.route[this.index];
    this.state = 'stop';
    this.onTime = this.timer >= 0;
    this._at.x = bus.position.x;
    this._at.z = bus.position.z;
    const token = ++this._token;
    const stop = next.stop;
    // 公車的門在右邊；停在對面就走到靠站牌那一邊
    const side = (stop.x - bus.position.x) * bus.rx + (stop.z - bus.position.z) * bus.rz >= 0 ? 1 : -1;
    const door = (along) => ({
      x: bus.position.x + bus.rx * side * (bus.halfWidth + 0.35) + bus.fx * along,
      z: bus.position.z + bus.rz * side * (bus.halfWidth + 0.35) + bus.fz * along,
    });
    const front = door(bus.halfLength - 1.6);
    this._door = { front, rear: door(-0.5) };
    const waiting = next.waiting ?? [];
    const visible = Math.min(waiting.length, WAIT_SHOW);
    this._stop = {
      alight: this._alighting(),
      alightTimer: 0.4,
      waiting: waiting.slice(),
      done: new Set(), // 已經上車的（waiting 的編號）
      walking: visible, // 還在走向前門的人
      extra: visible, // 下一位看不到的乘客（waiting 的編號）
      extraTimer: 1.2,
      time: 0,
      left: 0,
      fares: 0,
    };
    // 看得到的人走到前門上車
    const crowd = jobs.crowd(WAIT_SHOW + WALKERS);
    for (let i = 0; i < visible; i++) {
      crowd[i].walkTo(front.x, front.z, 6 + i, () => {
        if (token !== this._token) return;
        this._stop.walking--;
        this._board(i);
      });
    }
    jobs.hideBeacons();
    jobs.chime('checkpoint');
  }

  _updateStop(dt, p, bus) {
    const jobs = this.jobs;
    const s = this._stop;
    const moved = Math.hypot(bus.position.x - this._at.x, bus.position.z - this._at.z);
    if (moved > 2 || p.speed > 1.5) {
      this._cancelStop(true);
      return;
    }
    s.time += dt;
    // 下車：一位一位從後門下車，走上人行道
    s.alightTimer -= dt;
    if (s.alight.length > 0 && s.alightTimer <= 0) {
      s.alightTimer = ALIGHT_EVERY;
      const rider = s.alight.shift();
      this.riders.splice(this.riders.indexOf(rider), 1);
      this.cabin.leave(rider.seat);
      s.left++;
      const crowd = jobs.crowd(WAIT_SHOW + WALKERS);
      const walker = crowd[WAIT_SHOW + (s.left % WALKERS)];
      walker.colors = rider.colors;
      walker.model.setColors(rider.colors);
      const stop = this.route[this.index].stop;
      const rear = this._door.rear;
      const away = s.left % 2 ? -1 : 1;
      walker.walkTo(stop.x + stop.ox * 2 + stop.tx * 8 * away, stop.z + stop.oz * 2 + stop.tz * 8 * away, 10, null, {
        x: rear.x,
        y: jobs.spots.walkHeight(rear.x, rear.z),
        z: rear.z,
      });
    }
    // 看不到的乘客（第 5 位以後）跟在後面一位一位上車
    if (s.extra < s.waiting.length && s.walking === 0) {
      s.extraTimer -= dt;
      if (s.extraTimer <= 0) {
        s.extraTimer = BOARD_EVERY;
        this._board(s.extra++);
      }
    }
    const allBoarded = s.done.size >= s.waiting.length;
    if (allBoarded && s.alight.length === 0 && s.time >= MIN_STOP) this._depart();
  }

  /** 等車的第 i 位刷卡上車，坐到空位上，決定在哪一站下車 */
  _board(i) {
    const jobs = this.jobs;
    const s = this._stop;
    if (!s || s.done.has(i)) return;
    s.done.add(i);
    const colors = s.waiting[i];
    const seat = this.cabin.board(colors, jobs.rand);
    if (!seat) return; // 坐滿了（不會發生：等車的人數已經扣掉沒有座位的）
    const last = this.route.length - 1;
    const dest = Math.min(last, this.index + 1 + Math.floor(jobs.rand.next() * (last - this.index)));
    this.riders.push({ seat, colors, dest });
    this.carried++;
    s.fares += this.pay(FARE);
  }

  /**
   * 上下車中開走：還沒上車的人回站牌等（已經上車、下車的照算）。
   * shout：在車上開走（提醒）；false：司機下車了
   */
  _cancelStop(shout) {
    if (this.state !== 'stop') return;
    const jobs = this.jobs;
    const s = this._stop;
    const next = this.route[this.index];
    this._token++;
    this.state = 'drive';
    this.timer = this.onTime ? 8 : -1; // 本來準時的，再停一次還算準時
    next.waiting = s.waiting.filter((_, i) => !s.done.has(i));
    this._stop = null;
    jobs.beacon(0).show(next.at.x, next.at.y, next.at.z, JOB_COLORS.drop);
    this._showWaiting(next.waiting);
    this._before = false;
    if (shout) {
      const still = next.waiting.length + this._alighting().length;
      jobs.toast(still > 0 ? `還有 ${still} 位乘客沒上下車！停好再開` : '還沒關門！停好再開', 2400);
    }
  }

  /** 上下車完了：收這站的錢，開往下一站 */
  _depart() {
    const jobs = this.jobs;
    const next = this.route[this.index];
    const s = this._stop;
    this._stop = null;
    this._token++;
    const bonus = this.onTime ? ON_TIME_PAY : 0;
    const base = Math.max(0, STOP_PAY + bonus - this.penalty);
    const paid = this.pay(base);
    const summary = `下車 ${s.left} 人、上車 ${s.done.size} 人，收到 ${money(paid + s.fares)}${bonus ? '（準時 +$30）' : ''}`;
    this._next(`第 ${this.index + 1} 站「${next.name}」：${summary}`);
  }

  /** 開過站牌沒停 */
  _passed() {
    const jobs = this.jobs;
    const next = this.route[this.index];
    const waiting = next.waiting?.length ?? 0;
    const off = this._alighting();
    this._showWaiting([]);
    if (waiting === 0 && off.length === 0) {
      this._next(`「${next.name}」沒有人上下車，直接過站`, true);
      return;
    }
    // 要下車的人多坐一站（終點站就只好在下一班的第一站前……直接在這裡讓他們下車）
    const last = this.index === this.route.length - 1;
    for (const rider of off) {
      if (last) {
        this.cabin.leave(rider.seat);
        this.riders.splice(this.riders.indexOf(rider), 1);
      } else rider.dest = this.index + 1;
    }
    jobs.chime('fail');
    const parts = [];
    if (waiting > 0) parts.push(`${waiting} 位等車的人沒上到車`);
    if (off.length > 0) parts.push(last ? `${off.length} 位乘客在終點站沒下到車，很生氣` : `${off.length} 位乘客沒下到車，要多坐一站`);
    this._next(`過站不停！${parts.join('、')}（這站沒有收入）`, true);
  }

  /** 下一站；最後一站之後：一班跑完 */
  _next(message, quiet = false) {
    const jobs = this.jobs;
    this.index++;
    if (this.index >= this.route.length) {
      // 終點站：還在車上的人都下車
      for (const rider of this.riders) this.cabin.leave(rider.seat);
      this.riders = [];
      this.runs++;
      const extra = this.pay(RUN_BONUS);
      jobs.completed('busRoutes');
      jobs.toast(`${message}。「${ROUTE_NAME}」跑完一班！載了 ${this.carried} 位乘客，跑完獎金 ${money(extra)}；${NEXT_RUN} 秒後發下一班（按 J 可以收班）`, 4200);
      jobs.chime('success');
      jobs.hideBeacons();
      this._showWaiting([]);
      this.markers = [];
      this.setGoal(null);
      this.state = 'layover';
      this.timer = NEXT_RUN;
      return;
    }
    this.state = 'drive';
    this._aim();
    jobs.toast(this._bell ? `${message}。${this._bell}` : message, 3400);
    if (!quiet) jobs.chime('success');
  }

  // ---------- 畫面上的說明 ----------

  panel(p) {
    const title = `公車司機・已賺 ${money(this.earned)}`;
    if (this.state === 'fetch') {
      const d = Math.hypot(this.bus.position.x - p.x, this.bus.position.z - p.z);
      return { title, text: `走到派來的公車（綠色光柱，${formatDistance(d)}），按 F 上車`, time: '', warn: false };
    }
    if (!(p.driving && p.type === 'bus')) {
      return { title, text: '回到公車上繼續開（太久沒回來就收班）', time: formatTime(AWAY_LIMIT - this.away), warn: true };
    }
    const load = `車上 ${this.riders.length}/${this.cabin.capacity} 人`;
    if (this.state === 'layover') return { title, text: `跑完 ${this.runs} 班・下一班 ${Math.ceil(this.timer)} 秒後發車`, time: '', warn: false };
    const next = this.route[this.index];
    if (this.state === 'stop') {
      const s = this._stop;
      const left = s.alight.length + (s.waiting.length - s.done.size);
      return { title, text: `「${next.name}」到了，乘客上下車中（還有 ${left} 位）…先不要開走・${load}`, time: '', warn: false };
    }
    const d = Math.hypot(next.at.x - p.x, next.at.z - p.z);
    const off = this._alighting().length;
    const waiting = next.waiting?.length ?? 0;
    const who = off + waiting === 0 ? '沒人上下車，可以直接開過去' : `${off} 人下車、${waiting} 人等車`;
    const text = `下一站：「${next.name}」（第 ${this.index + 1}/${this.route.length} 站，${formatDistance(d)}）・${who}・${load}`;
    if (d < 40) return { title, text: `${text}・在藍色光柱停下來`, time: this.timer >= 0 ? formatTime(this.timer) : '慢了', warn: this.timer < 0 };
    if (this.timer >= 0) return { title, text: `${text}・準時到站加 $30`, time: formatTime(this.timer), warn: this.timer < 15 };
    return { title, text, time: '慢了', warn: true };
  }

  statusText() {
    if (this.state === 'fetch') return '去開派來的公車';
    if (this.state === 'layover') return `${ROUTE_NAME}：跑完 ${this.runs} 班・賺了 ${money(this.earned)}`;
    return `${ROUTE_NAME}：第 ${Math.min(this.index + 1, this.route.length)}/${this.route.length} 站・車上 ${this.riders.length} 人・賺了 ${money(this.earned)}`;
  }

  quitLabel() {
    return '收班（不開公車了）';
  }

  quitDetail() {
    return `跑完 ${this.runs} 班、賺了 ${money(this.earned)}${this.riders.length ? `；車上的 ${this.riders.length} 位乘客會在這裡下車` : ''}`;
  }

  quitMessage() {
    return `公車司機收班了：跑完 ${this.runs} 班、賺了 ${money(this.earned)}`;
  }

  cleanup() {
    const jobs = this.jobs;
    this._token++;
    this.riders = [];
    jobs.busCabin.detach();
    for (const person of jobs.crowd(0)) if (person.state === 'wait') person.hide();
    jobs.passenger.hide();
  }
}

/** 隨機的一位乘客（臉、髮型、衣服都不一樣，見 player/People.js） */
const recent = []; // 最近抽過的人（新的不要跟他們太像）
export function randomLook(rand) {
  const look = completeLook({
    jacket: rand.pick(JACKETS),
    pants: rand.pick(PANTS),
    skin: rand.pick(SKINS),
    hair: rand.pick(HAIRS),
    collar: rand.chance(0.5) ? '#f2efe8' : rand.pick(JACKETS),
    backpack: rand.chance(0.3) ? rand.pick(BAGS) : null,
  }, rand, recent);
  recent.push(look);
  if (recent.length > 24) recent.shift();
  return look;
}

const JACKETS = ['#3a6ea5', '#b23a3a', '#2f2f35', '#e0d8c8', '#5f7f3a', '#d9822b', '#7a4f9a', '#8a8f98', '#e6b422', '#2d8a8a', '#c94f7c', '#ffffff'];
const PANTS = ['#2b2f3a', '#3b4a6b', '#1d1f24', '#6b5a45', '#4a4e57', '#c9c2b0'];
const SKINS = ['#e2b48d', '#d9a27a', '#f0c8a4', '#c68e62', '#e8bf9a'];
const HAIRS = ['#1a1410', '#2b1d14', '#3b2a1e', '#6b4a2e', '#9a9a9a', '#151515'];
const BAGS = ['#2e4b5a', '#5a2e2e', '#333333', '#7a6248'];

/** 公車停在站牌前面的哪裡：路緣往馬路 1.7 公尺（車道中間） */
export function stopPoint(jobs, stop) {
  const x = stop.x - stop.ox * CURB_GAP;
  const z = stop.z - stop.oz * CURB_GAP;
  return { x, z, y: jobs.spots.groundAt(x, z) };
}

/** 可以拿來當站名的地標（學校、醫院、機關、百貨、車站…；一般商店不用） */
const LANDMARKS = new Set(['school', 'hospital', 'police', 'fire', 'government', 'station', 'hotel', 'mall', 'cinema', 'temple', 'post']);

/**
 * 站名（像台北的公車站）：旁邊 45 公尺內有地標就叫「地標站」（例如某某國小站）；
 * 不然用最近的路口叫「某某路口」；都沒有才用「路名站」。
 */
export function stopName(jobs, stop) {
  let best = null;
  for (const door of jobs.world.doors ?? []) {
    if (!LANDMARKS.has(door.use) || !door.name) continue;
    const d = Math.hypot(door.ax - stop.x, door.az - stop.z);
    if (d < 45 && (!best || d < best.d)) best = { door, d };
  }
  if (best) return `${best.door.name.split(' ')[0]}站`;
  const cross = crossStreet(stop);
  if (cross) return `${cross}口`;
  return `${stop.road || '路邊'}站`;
}

/** 站牌所在的路段，比較近的那一頭（找不到再看另一頭）路口的另一條路名 */
function crossStreet(stop) {
  const edge = stop.edge;
  if (!edge) return null;
  const near = stop.s < edge.length / 2 ? [edge.a, edge.b] : [edge.b, edge.a];
  for (const junction of near) {
    const members = junction.cluster?.junctions ?? [junction];
    for (const j of members) {
      for (const end of j.ends) {
        const name = end.edge.name;
        if (name && name !== edge.name && !end.edge.road?.noCars && !NOT_STREET.test(name)) return name;
      }
    }
  }
  return null;
}

/** 不適合當站名的路（停車場的通道、匝道） */
const NOT_STREET = /停車場|聯絡道|匝道|出口|入口|車道/;

/** 同一條路線上不要有兩個一樣的站名 */
function uniqueName(name, stop, route) {
  if (!route.some((r) => r.name === name)) return name;
  const withRoad = stop.road ? `${name}（${stop.road}）` : name;
  if (!route.some((r) => r.name === withRoad)) return withRoad;
  return `${name}（${route.length + 1}）`;
}

function shuffle(list, rand) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rand.next() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}
