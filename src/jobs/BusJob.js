import { formatDistance } from '../game/Navigation.js';
import { JOB_COLORS, Job, formatTime, money } from './Job.js';

/**
 * [打工] 公車司機（簡單版）：開公車跑「G1 市區循環」，沿路 5 個真實的公車站（地圖資料裡的站牌）。
 *
 * - 沒在開公車：公車總站派一台公車停到附近的大馬路邊（JobSystem.dispatch），走過去上車
 * - 路線：從公車前面最近的站開始，每一站相隔 250～800 公尺、大致往前開，開車路線不超過 1.6 公里
 * - 到站：在站牌前面（藍色光柱）停下來，乘客上下車 4 秒（車子要停好）；站牌旁有乘客招手
 * - 每站 $40 + 每位上車的乘客 $15（大馬路的站人比較多）＋ 準時到站 $30；跑完 5 站再加 $200
 * - 離開公車超過 60 秒就收班
 */

const STOP_COUNT = 5;
const ROUTE_NAME = 'G1 市區循環';
const FIRST_MAX = 700; // 第一站離公車多遠
const LEG_MIN = 250; // 每一站之間（直線）
const LEG_MAX = 800;
const LEG_ROUTE_MAX = 1600; // 開車路線最長
const STOP_REACH = 12; // 停在站牌前面多近算到站
const STOP_SPEED = 1;
const BOARD_TIME = 4;
const LEG_SPEED = 7; // 準時：路線長 ÷ 7 公尺／秒 + 25 秒
const LEG_EXTRA = 25;
const AWAY_LIMIT = 60;
const CURB_GAP = 1.7; // 公車停在離路緣多遠（車道中間）

export class BusJob extends Job {
  constructor(jobs) {
    super(jobs, 'bus', '公車司機');
    this.state = 'fetch'; // fetch｜drive｜stop
    this.bus = null;
    this.route = []; // [{ stop, leg, name }]
    this.index = 0;
    this.timer = 0; // 準時到站的倒數；到站後是上下車的倒數
    this.away = 0;
    this._at = { x: 0, z: 0 };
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

  /** 坐上公車了：排好 5 個站，開始跑 */
  _begin(bus, first) {
    const jobs = this.jobs;
    const route = this._planRoute(bus);
    if (route.length < 3) {
      jobs.toast('附近的公車站太少，開到大馬路附近再試試', 3000);
      if (!first) jobs.end(null);
      return false;
    }
    this.route = route;
    this.index = 0;
    this.state = 'drive';
    this._aim();
    jobs.toast(`開始跑「${ROUTE_NAME}」！共 ${route.length} 站，第一站「${route[0].name}」（藍色光柱）`, 3600);
    jobs.chime('start');
    return true;
  }

  /** 從公車前面最近的站開始，一站一站往前排 */
  _planRoute(bus) {
    const jobs = this.jobs;
    const stops = jobs.busStops;
    const route = [];
    let px = bus.position.x;
    let pz = bus.position.z;
    let fx = bus.fx;
    let fz = bus.fz;
    for (let n = 0; n < STOP_COUNT; n++) {
      const min = n === 0 ? 25 : LEG_MIN;
      const max = n === 0 ? FIRST_MAX : LEG_MAX;
      const candidates = [];
      for (const stop of stops) {
        if (route.some((r) => r.stop === stop || Math.hypot(r.stop.x - stop.x, r.stop.z - stop.z) < 150)) continue;
        const dx = stop.x - px;
        const dz = stop.z - pz;
        const d = Math.hypot(dx, dz);
        if (d < min || d > max) continue;
        if ((dx * fx + dz * fz) / d < (n === 0 ? 0.2 : -0.3)) continue; // 往前開
        candidates.push({ stop, d });
      }
      if (n === 0) candidates.sort((a, b) => a.d - b.d);
      else shuffle(candidates, jobs.rand);
      let picked = null;
      for (const { stop } of candidates.slice(0, 6)) {
        const at = stopPoint(jobs, stop);
        const leg = jobs.routeLength(px, pz, at.x, at.z, true, { x: fx, z: fz });
        if (leg <= LEG_ROUTE_MAX) {
          picked = { stop, leg, name: uniqueName(stopName(jobs, stop), stop, route), at };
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

  /** 下一站：光柱、標記、導航、站牌旁招手的乘客 */
  _aim() {
    const jobs = this.jobs;
    const next = this.route[this.index];
    const { at, stop } = next;
    this.timer = next.leg / LEG_SPEED + LEG_EXTRA;
    jobs.hideBeacons();
    jobs.beacon(0).show(at.x, at.y, at.z, JOB_COLORS.drop);
    this.markers = this.route.slice(this.index).map((r, k) => ({
      x: r.at.x,
      z: r.at.z,
      color: k === 0 ? JOB_COLORS.drop : JOB_COLORS.bus,
      label: String(this.index + k + 1),
      name: `${ROUTE_NAME} 第 ${this.index + k + 1} 站：${r.name}`,
      key: `job:bus-stop:${this.index + k}`,
    }));
    this.setGoal({ x: at.x, z: at.z, name: next.name, key: `job:bus-stop:${this.index}` });
    // 站牌旁邊等車的乘客（面向馬路招手）
    const passenger = jobs.passenger;
    passenger.restyle(jobs.rand);
    const wx = stop.x + stop.ox * 0.8 + stop.tx * 0.6;
    const wz = stop.z + stop.oz * 0.8 + stop.tz * 0.6;
    passenger.wait(wx, jobs.spots.walkHeight(wx, wz), wz, Math.atan2(stop.ox, stop.oz));
  }

  update(dt, p) {
    const jobs = this.jobs;
    const inBus = p.driving && p.type === 'bus';
    if (this.state === 'fetch') {
      if (inBus) {
        this.bus = p.car;
        this._begin(p.car, false);
      }
      return;
    }
    if (!inBus) {
      this.away += dt;
      if (this.away > AWAY_LIMIT) jobs.end(`離開公車太久，先收班了（這班賺了 ${money(this.earned)}）`, 'toggle');
      if (this.state === 'stop') this._cancelStop();
      return;
    }
    this.away = 0;
    this.bus = p.car;
    const bus = p.car;
    const next = this.route[this.index];
    if (this.state === 'drive') {
      this.timer -= dt;
      const d = Math.hypot(bus.position.x - next.at.x, bus.position.z - next.at.z);
      if (d < STOP_REACH && p.speed < STOP_SPEED) this._arrive(bus);
      return;
    }
    // 到站：乘客上下車中，車子要停好
    const moved = Math.hypot(bus.position.x - this._at.x, bus.position.z - this._at.z);
    if (moved > 2 || p.speed > 1.5) {
      this._cancelStop();
      jobs.toast('還有乘客沒上車！停好再開', 2400);
      return;
    }
    this.timer -= dt;
    if (this.timer <= 0) this._depart();
  }

  _arrive(bus) {
    const jobs = this.jobs;
    const next = this.route[this.index];
    this.state = 'stop';
    this.onTime = this.timer >= 0;
    this.timer = BOARD_TIME;
    this._at.x = bus.position.x;
    this._at.z = bus.position.z;
    const stop = next.stop;
    // 乘客走到前門上車（公車的門在右邊；停在對面就走到靠站牌那一邊）
    const side = (stop.x - bus.position.x) * bus.rx + (stop.z - bus.position.z) * bus.rz >= 0 ? 1 : -1;
    const door = (along) => ({
      x: bus.position.x + bus.rx * side * (bus.halfWidth + 0.35) + bus.fx * along,
      z: bus.position.z + bus.rz * side * (bus.halfWidth + 0.35) + bus.fz * along,
    });
    const front = door(bus.halfLength - 1.6);
    jobs.passenger.walkTo(front.x, front.z, BOARD_TIME);
    // 一位乘客從後門下車，走上人行道
    const rear = door(-1.2);
    const walker = jobs.walker;
    walker.restyle(jobs.rand);
    walker.walkTo(stop.x + stop.ox * 1.5 - stop.tx * 6, stop.z + stop.oz * 1.5 - stop.tz * 6, 10, null, {
      x: rear.x,
      y: jobs.spots.walkHeight(rear.x, rear.z),
      z: rear.z,
    });
    jobs.hideBeacons();
    jobs.chime('checkpoint');
  }

  /** 上下車中就開走：乘客回到站牌旁邊等 */
  _cancelStop() {
    if (this.state !== 'stop') return;
    this.state = 'drive';
    this.timer = this.onTime ? 8 : -1; // 本來準時的，再停一次還算準時
    const next = this.route[this.index];
    this.jobs.beacon(0).show(next.at.x, next.at.y, next.at.z, JOB_COLORS.drop);
    const stop = next.stop;
    const wx = stop.x + stop.ox * 0.8 + stop.tx * 0.6;
    const wz = stop.z + stop.oz * 0.8 + stop.tz * 0.6;
    this.jobs.passenger.wait(wx, this.jobs.spots.walkHeight(wx, wz), wz, Math.atan2(stop.ox, stop.oz));
  }

  /** 乘客上完車：收錢，開往下一站 */
  _depart() {
    const jobs = this.jobs;
    const next = this.route[this.index];
    const rank = next.stop.rank ?? 3;
    const riders = rank >= 5 ? jobs.rand.int(3, 6) : rank >= 4 ? jobs.rand.int(2, 5) : jobs.rand.int(1, 4);
    const bonus = this.onTime ? 30 : 0;
    const paid = this.pay(40 + riders * 15 + bonus);
    jobs.passenger.hide();
    this.index++;
    const number = this.index;
    if (this.index >= this.route.length) {
      const extra = this.pay(200);
      jobs.completed('busRoutes');
      jobs.end(`「${ROUTE_NAME}」跑完了！最後一站上車 ${riders} 人（${money(paid)}），跑完獎金 ${money(extra)}，這班共 ${money(this.earned)}`, 'success');
      return;
    }
    jobs.toast(`第 ${number} 站「${next.name}」：上車 ${riders} 人，收到 ${money(paid)}${bonus ? '（準時 +$30）' : ''}`, 3000);
    this.state = 'drive';
    this._aim();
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
    const next = this.route[this.index];
    if (this.state === 'stop') return { title, text: `「${next.name}」到了，乘客上下車中…先不要開走`, time: formatTime(this.timer), warn: false };
    const d = Math.hypot(next.at.x - p.x, next.at.z - p.z);
    const text = `下一站：「${next.name}」（${ROUTE_NAME} 第 ${this.index + 1}/${this.route.length} 站，${formatDistance(d)}）`;
    if (d < 40) return { title, text: `${text}・在藍色光柱停下來`, time: this.timer >= 0 ? formatTime(this.timer) : '慢了', warn: this.timer < 0 };
    if (this.timer >= 0) return { title, text: `${text}・準時到站加 $30`, time: formatTime(this.timer), warn: this.timer < 15 };
    return { title, text, time: '慢了', warn: true };
  }

  statusText() {
    if (this.state === 'fetch') return '去開派來的公車';
    return `${ROUTE_NAME}：第 ${Math.min(this.index + 1, this.route.length)}/${this.route.length} 站・賺了 ${money(this.earned)}`;
  }

  quitLabel() {
    return '收班（不開公車了）';
  }

  quitDetail() {
    return `這班賺了 ${money(this.earned)}；沒跑完拿不到跑完獎金`;
  }

  quitMessage() {
    return `公車司機收班了：這班賺了 ${money(this.earned)}`;
  }

  cleanup() {
    this.jobs.passenger.hide();
  }
}

/** 公車停在站牌前面的哪裡：路緣往馬路 1.7 公尺（車道中間） */
function stopPoint(jobs, stop) {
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
function stopName(jobs, stop) {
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
        if (name && name !== edge.name && !end.edge.road?.noCars) return name;
      }
    }
  }
  return null;
}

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
