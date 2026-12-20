import { formatDistance } from '../game/Navigation.js';
import { JOB_COLORS, Job, formatTime, money, placeLabel } from './Job.js';

/**
 * [打工] 計程車司機：開計程車在城市裡載客。
 *
 * 流程：fetch（沒在開計程車：車行派一台停到附近路邊，走過去上車）
 *   → cruise（等下一位乘客叫車）→ hail（開到路邊招手的乘客旁邊停下來）→ board（乘客走過來上車）
 *   → ride（照導航開到目的地，停在門口前面的路邊）→ 收錢，乘客下車走進去 → cruise …
 *
 * 車資：跳表，起跳 $150（含前 300 公尺），之後每 100 公尺 $25，照實際開的距離算
 *   （故意繞路最多只能收到照導航路線的 1.3 倍）。準時到（預計時間 = 路線長 ÷ 8 公尺／秒 + 20 秒）
 *   多給 20% 小費，越晚越少；撞車一次小費少 10%，撞三次乘客就不坐了（不付錢）。
 */

const FLAG_FARE = 150; // 起跳（含前 300 公尺）
const FLAG_DISTANCE = 300;
const FARE_STEP = 100; // 之後每 100 公尺跳一次
const FARE_PER_STEP = 25;
const FARE_CAP = 1.3; // 繞路最多只能收到照導航路線的幾倍
const STOP_SPEED = 1.5; // 算「停下來」的車速（公尺／秒）
const HAIL_MIN = 150; // 招手的乘客離玩家多遠
const HAIL_MAX = 450;
const HAIL_PATIENCE = 180; // 乘客最多等幾秒
const BOARD_TIME = 4; // 乘客走到車邊最多幾秒
const RIDE_MIN = 350; // 目的地離上車的地方多遠（直線）
const RIDE_MAX = 1400;
const RIDE_ROUTE_MAX = 2600; // 開車路線最長幾公尺
const RIDE_SPEED = 8; // 預計平均車速（公尺／秒，含紅綠燈）
const RIDE_EXTRA = 20; // 預計時間另外加幾秒
const TIP = 0.2; // 準時到的小費（車資的 20%）
const TIP_ZERO = 1.6; // 花了預計時間的幾倍就沒有小費
const LATE_LIMIT = 2.5; // 超過預計時間的幾倍乘客就在半路下車
const SCARE_IMPACT = 6; // 撞擊速度超過這個（公尺／秒）乘客會嚇到
const SCARE_TIP = 0.1; // 嚇到一次小費少多少
const SCARE_LIMIT = 3; // 嚇到幾次乘客就不坐了
const LEAVE_GRACE = 15; // 載著乘客下車，幾秒內要回到車上
const IDLE_LIMIT = 120; // 沒在開計程車超過幾秒就收班
const NEXT_DELAY = 4; // 放下乘客後，幾秒後有下一位乘客叫車

export class TaxiJob extends Job {
  constructor(jobs) {
    super(jobs, 'taxi', '計程車司機');
    this.state = 'fetch'; // fetch｜cruise｜hail｜board｜ride
    this.taxi = null; // 派來的（或玩家正在開的）計程車
    this.cab = null; // 乘客坐在哪一台車上
    this.timer = 0;
    this.pickup = null; // 乘客站的路邊（RoadSpots 的 spot）
    this.drop = null; // 目的地 { door, spot, length }
    this.rides = 0;
    this.idle = 0; // 沒在開計程車幾秒了
    this.away = 0; // 載著乘客卻不在車上幾秒了
    this.meter = 0; // 這趟開了幾公尺
    this.elapsed = 0;
    this.expected = 0;
    this.scares = 0;
    this._scareCool = 0;
    this._warned = false;
    this._last = { x: 0, z: 0 };
    this._boardAt = { x: 0, z: 0 };
  }

  start(p) {
    const jobs = this.jobs;
    if (p.type === 'taxi') {
      this.taxi = p.car;
      this._cruise(1);
      jobs.toast('開始載客！路邊招手的乘客會出現在黃色光柱', 3200);
      jobs.chime('start');
      return true;
    }
    const car = jobs.dispatch('taxi', p);
    if (!car) {
      jobs.toast('附近找不到可以停計程車的路邊，換個地方再試試', 3000);
      return false;
    }
    this.taxi = car;
    this.state = 'fetch';
    this._showTaxi();
    jobs.toast('車行派了一台計程車停在附近的路邊（黃色光柱），走過去按 F 上車', 3800);
    jobs.chime('start');
    return true;
  }

  update(dt, p) {
    const inTaxi = p.driving && p.type === 'taxi';
    if (inTaxi && this.state !== 'board' && this.state !== 'ride') this.taxi = p.car;
    switch (this.state) {
      case 'fetch':
        if (inTaxi) {
          this.jobs.toast('上車了！開到附近繞繞，有人叫車會出現黃色光柱', 3000);
          this._cruise(2);
        }
        return;
      case 'cruise':
      case 'hail':
        if (!inTaxi) {
          this.idle += dt;
          if (this.idle > IDLE_LIMIT) {
            this.jobs.end(`離開計程車太久，先收班了（這班載了 ${this.rides} 趟、賺了 ${money(this.earned)}）`, 'toggle');
            return;
          }
        } else this.idle = 0;
        if (this.state === 'cruise') this._updateCruise(dt, p);
        else this._updateHail(dt, p, inTaxi);
        return;
      case 'board':
        this._updateBoard(dt, p, inTaxi);
        return;
      case 'ride':
        this._updateRide(dt, p, inTaxi);
        return;
    }
  }

  // ---------- 各個階段 ----------

  /** 派來的計程車：光柱和導航 */
  _showTaxi() {
    const car = this.taxi;
    const { x, y, z } = car.position;
    this.jobs.beacon(0).show(x, y, z, JOB_COLORS.taxi);
    this.markers = [{ x, z, color: JOB_COLORS.taxi, label: '車', name: '派來的計程車', key: 'job:taxi-car' }];
    this.setGoal({ x, z, name: '派來的計程車', key: 'job:taxi-car' });
  }

  _cruise(delay) {
    this.state = 'cruise';
    this.timer = delay;
    this.pickup = null;
    this.drop = null;
    this.cab = null;
    this.away = 0;
    this.jobs.hideBeacons();
    this.markers = [];
    this.setGoal(null);
  }

  _updateCruise(dt, p) {
    if (!(p.driving && p.type === 'taxi')) return; // 在計程車上才會有人叫車
    this.timer -= dt;
    if (this.timer > 0) return;
    if (!this._spawnPassenger(p)) this.timer = 3; // 附近找不到地方：等一下再試
  }

  /** 附近的路邊出現一位招手的乘客 */
  _spawnPassenger(p) {
    const jobs = this.jobs;
    const car = p.car;
    const forward = { x: car.fx, z: car.fz };
    let tested = 0;
    const spot = jobs.spots.sample(p.x, p.z, HAIL_MIN, HAIL_MAX, jobs.rand, {
      rank: 2,
      sidewalk: true,
      tries: 60,
      weight: (point) => point.edge.rank, // 大馬路上叫車的人多一點
      test: (s) => {
        if (++tested > 6) return true; // 試太多次就不挑了（規劃路線比較花時間）
        const straight = Math.hypot(s.x - p.x, s.z - p.z);
        return jobs.routeLength(p.x, p.z, s.x, s.z, true, forward) < straight * 2.5 + 200;
      },
    });
    if (!spot) return false;
    this.pickup = spot;
    this.state = 'hail';
    this.timer = HAIL_PATIENCE;
    const passenger = jobs.passenger;
    passenger.restyle(jobs.rand);
    passenger.wait(spot.wx, spot.wy, spot.wz, Math.atan2(spot.nx, spot.nz)); // 面向馬路
    jobs.beacon(0).show(spot.wx, spot.wy, spot.wz, JOB_COLORS.taxi);
    this.markers = [{ x: spot.wx, z: spot.wz, color: JOB_COLORS.taxi, label: '客', name: '招手的乘客', key: 'job:taxi-pickup' }];
    this.setGoal({ x: spot.x, z: spot.z, name: '招手的乘客', key: 'job:taxi-pickup' });
    jobs.toast(`有乘客在招手！在 ${formatDistance(Math.hypot(spot.x - p.x, spot.z - p.z))}外（黃色光柱）`, 2800);
    jobs.chime('checkpoint');
    return true;
  }

  _updateHail(dt, p, inTaxi) {
    const jobs = this.jobs;
    this.timer -= dt;
    if (this.timer <= 0) {
      jobs.passenger.hide();
      jobs.toast('乘客等太久，改搭別的車了', 2800);
      jobs.chime('fail');
      this._cruise(3);
      return;
    }
    if (!inTaxi) return;
    const spot = this.pickup;
    const car = p.car;
    const d = Math.hypot(car.position.x - spot.wx, car.position.z - spot.wz);
    if (d < reachOf(spot, 9) && p.speed < STOP_SPEED && Math.abs(car.position.y - spot.wy) < 3) this._board(car);
  }

  /** 停在乘客旁邊：乘客走到車門邊上車 */
  _board(car) {
    const jobs = this.jobs;
    const spot = this.pickup;
    this.state = 'board';
    this.cab = car;
    this.timer = BOARD_TIME;
    this._boardAt.x = car.position.x;
    this._boardAt.z = car.position.z;
    // 走到靠乘客那一邊的後車門
    const side = (spot.wx - car.position.x) * car.rx + (spot.wz - car.position.z) * car.rz >= 0 ? 1 : -1;
    const tx = car.position.x + car.rx * side * (car.halfWidth + 0.3) - car.fx * 0.4;
    const tz = car.position.z + car.rz * side * (car.halfWidth + 0.3) - car.fz * 0.4;
    jobs.passenger.walkTo(tx, tz, BOARD_TIME, () => this._startRide());
    jobs.hideBeacons();
    this.markers = [];
  }

  _updateBoard(dt, p, inTaxi) {
    const car = this.cab;
    const moved = Math.hypot(car.position.x - this._boardAt.x, car.position.z - this._boardAt.z);
    if (inTaxi && p.car === car && moved < 2.5 && p.speed < 2.5) return;
    // 乘客還沒上車就開走（或下車）：乘客回到路邊繼續等
    const spot = this.pickup;
    const jobs = this.jobs;
    jobs.passenger.wait(spot.wx, spot.wy, spot.wz, Math.atan2(spot.nx, spot.nz));
    jobs.beacon(0).show(spot.wx, spot.wy, spot.wz, JOB_COLORS.taxi);
    this.markers = [{ x: spot.wx, z: spot.wz, color: JOB_COLORS.taxi, label: '客', name: '招手的乘客', key: 'job:taxi-pickup' }];
    this.state = 'hail';
    this.timer = Math.max(this.timer, 40);
    this.cab = null;
    jobs.toast('乘客還沒上車！停在乘客旁邊等一下', 2600);
  }

  /** 乘客上車了：說要去哪裡，開始跳表 */
  _startRide() {
    const jobs = this.jobs;
    const car = this.cab;
    const drop = this._pickDestination(car);
    if (!drop) {
      jobs.toast('乘客想去的地方太遠了，他下車改搭捷運', 2800);
      this._passengerExit(car, null);
      this._cruise(3);
      return;
    }
    this.state = 'ride';
    this.drop = drop;
    this.meter = 0;
    this.elapsed = 0;
    this.expected = drop.length / RIDE_SPEED + RIDE_EXTRA;
    this.planned = fareFor(drop.length);
    this.scares = 0;
    this._scareCool = 0;
    this.away = 0;
    this._warned = false;
    this._last.x = car.position.x;
    this._last.z = car.position.z;
    const { spot, door } = drop;
    const name = placeLabel(door);
    jobs.beacon(0).show(spot.x, spot.y, spot.z, JOB_COLORS.drop);
    this.markers = [{ x: spot.x, z: spot.z, color: JOB_COLORS.drop, label: '▼', name: `乘客的目的地：${name}`, key: 'job:taxi-drop' }];
    this.setGoal({ x: spot.x, z: spot.z, name, key: 'job:taxi-drop' });
    jobs.toast(`乘客上車了：「麻煩到${name}」（${formatDistance(drop.length)}，準時到有小費）`, 3600);
    jobs.chime('checkpoint');
  }

  /** 乘客要去哪裡：附近 350～1400 公尺的一棟建築（住家、店家、公司…），門口前面要有路可以停 */
  _pickDestination(car) {
    const jobs = this.jobs;
    const rand = jobs.rand;
    const x = car.position.x;
    const z = car.position.z;
    const list = jobs.doorsBetween(x, z, RIDE_MIN, RIDE_MAX);
    if (list.length === 0) return null;
    const homes = list.filter((door) => door.use === 'home');
    const others = list.filter((door) => door.use !== 'home');
    const forward = { x: car.fx, z: car.fz };
    for (let i = 0; i < 14; i++) {
      const pool = others.length > 0 && (homes.length === 0 || rand.chance(0.5)) ? others : homes;
      const door = pool[Math.floor(rand.next() * pool.length)];
      const spot = jobs.curbFor(door);
      if (!spot) continue;
      const length = jobs.routeLength(x, z, spot.x, spot.z, true, forward);
      if (!(length < RIDE_ROUTE_MAX)) continue;
      return { door, spot, length };
    }
    return null;
  }

  _updateRide(dt, p, inTaxi) {
    const jobs = this.jobs;
    const car = this.cab;
    // 計程表：照實際開的距離（被瞬間移動的不算）
    const step = Math.hypot(car.position.x - this._last.x, car.position.z - this._last.z);
    this._last.x = car.position.x;
    this._last.z = car.position.z;
    if (step < 30) this.meter += step;
    this.elapsed += dt;

    if (!inTaxi || p.car !== car) {
      this.away += dt;
      if (!this._warned) {
        this._warned = true;
        jobs.toast(`乘客還在車上！${LEAVE_GRACE} 秒內回到計程車上`, 3000);
      }
      if (this.away > LEAVE_GRACE) {
        jobs.toast('司機不見了，乘客自己下車走了（這趟沒收到錢）', 3200);
        jobs.chime('fail');
        this._passengerExit(car, null);
        this._cruise(NEXT_DELAY);
      }
      return;
    }
    this.away = 0;
    this._warned = false;

    // 撞車：乘客嚇一跳
    this._scareCool -= dt;
    if (p.impact > SCARE_IMPACT && this._scareCool <= 0) {
      this.scares++;
      this._scareCool = 2;
      if (this.scares >= SCARE_LIMIT) {
        jobs.toast('乘客受不了你的開車技術，下車走了（這趟沒收到錢）', 3400);
        jobs.chime('fail');
        this._passengerExit(car, null);
        this._cruise(NEXT_DELAY + 4);
        return;
      }
      jobs.toast('乘客嚇了一跳：「開慢一點啦！」（小費變少了）', 2600);
    }

    // 太慢了：乘客在半路下車，照跳表付錢、沒有小費
    if (this.elapsed > this.expected * LATE_LIMIT) {
      const paid = this.pay(this._fare());
      jobs.toast(`乘客嫌太慢，在這裡下車了：收到跳表的 ${money(paid)}（沒有小費）`, 3600);
      jobs.chime('fail');
      this._passengerExit(car, null);
      this._cruise(NEXT_DELAY);
      return;
    }

    // 到了：停在門口前面的路邊
    const spot = this.drop.spot;
    const d = Math.hypot(car.position.x - spot.x, car.position.z - spot.z);
    if (d < reachOf(spot, 10) && p.speed < STOP_SPEED && Math.abs(car.position.y - spot.y) < 3) this._arrive(car);
  }

  _arrive(car) {
    const jobs = this.jobs;
    const fare = this._fare();
    const tip = Math.round((fare * this._tipRate()) / 10) * 10;
    this.pay(fare + tip);
    this.rides++;
    jobs.completed('taxiRides');
    jobs.toast(tip > 0 ? `到了！收到車資 ${money(fare)} ＋ 小費 ${money(tip)}` : `到了！收到車資 ${money(fare)}`, 3400);
    jobs.chime('success');
    this._passengerExit(car, this.drop.door);
    this._cruise(NEXT_DELAY);
  }

  /** 跳表的車資（照實際開的距離，最多照導航路線的 1.3 倍） */
  _fare() {
    return Math.min(fareFor(this.meter), Math.round((this.planned * FARE_CAP) / 5) * 5);
  }

  /** 小費比例：準時 20%，越晚越少；嚇到乘客一次少 10% */
  _tipRate() {
    const t = this.elapsed / this.expected;
    const rate = t <= 1 ? TIP : t >= TIP_ZERO ? 0 : (TIP * (TIP_ZERO - t)) / (TIP_ZERO - 1);
    return Math.max(0, rate - this.scares * SCARE_TIP);
  }

  /** 乘客從車上下來（靠人行道那一邊），走到 door 的門口（沒有 door 就往人行道走開） */
  _passengerExit(car, door) {
    const jobs = this.jobs;
    const passenger = jobs.passenger;
    const walker = jobs.walker;
    passenger.hide();
    // 哪一邊是人行道：門的方向，沒有門就用上車那邊、最後才用右邊
    const target = door ? { x: door.ax, z: door.az } : this.pickup ? { x: this.pickup.wx, z: this.pickup.wz } : null;
    let side = 1;
    if (target) side = (target.x - car.position.x) * car.rx + (target.z - car.position.z) * car.rz >= 0 ? 1 : -1;
    const x = car.position.x + car.rx * side * (car.halfWidth + 0.45) - car.fx * 0.4;
    const z = car.position.z + car.rz * side * (car.halfWidth + 0.45) - car.fz * 0.4;
    const y = jobs.spots.walkHeight(x, z);
    walker.copyLook(passenger);
    let tx = x + car.rx * side * 3 + car.fx * 4;
    let tz = z + car.rz * side * 3 + car.fz * 4;
    if (door) {
      tx = door.ax;
      tz = door.az;
    }
    walker.walkTo(tx, tz, 14, null, { x, y, z });
  }

  // ---------- 畫面上的說明 ----------

  panel(p) {
    const inTaxi = p.driving && p.type === 'taxi';
    const title = `計程車司機・已賺 ${money(this.earned)}`;
    switch (this.state) {
      case 'fetch': {
        const d = Math.hypot(this.taxi.position.x - p.x, this.taxi.position.z - p.z);
        return { title, text: `走到派來的計程車（黃色光柱，${formatDistance(d)}），按 F 上車`, time: '', warn: false };
      }
      case 'cruise':
        if (!inTaxi) return this._idlePanel(title);
        return { title, text: '開著計程車在附近繞繞，等乘客叫車…', time: '', warn: false };
      case 'hail': {
        if (!inTaxi) return this._idlePanel(title);
        const spot = this.pickup;
        const d = Math.hypot(spot.wx - p.x, spot.wz - p.z);
        const text = d < 40 ? '在招手的乘客旁邊停下來，讓乘客上車' : `去載路邊招手的乘客（黃色光柱，${formatDistance(d)}）`;
        return { title, text, time: formatTime(this.timer), warn: this.timer < 30 };
      }
      case 'board':
        return { title, text: '乘客上車中…先不要開走', time: '', warn: false };
      case 'ride': {
        const fare = money(this._fare());
        if (!(inTaxi && p.car === this.cab)) {
          return { title, text: `乘客還在車上！快回到計程車上・跳表 ${fare}`, time: formatTime(LEAVE_GRACE - this.away), warn: true };
        }
        const spot = this.drop.spot;
        const d = Math.hypot(spot.x - p.x, spot.z - p.z);
        const left = this.expected - this.elapsed;
        const name = placeLabel(this.drop.door);
        const text = `載乘客到「${name}」（藍色光柱，${formatDistance(d)}）・跳表 ${fare}`;
        if (left >= 0) return { title, text: `${text}・準時有小費`, time: formatTime(left), warn: left < 20 };
        return { title, text: `${text}・遲到了，小費變少`, time: '遲到', warn: true };
      }
    }
    return { title, text: '', time: '', warn: false };
  }

  _idlePanel(title) {
    return { title, text: '回到計程車上繼續載客（太久沒回來就收班）', time: formatTime(IDLE_LIMIT - this.idle), warn: true };
  }

  statusText() {
    const state = {
      fetch: '去開派來的計程車',
      cruise: '等乘客叫車',
      hail: '去載招手的乘客',
      board: '乘客上車中',
      ride: `載客中（跳表 ${money(this.state === 'ride' ? this._fare() : 0)}）`,
    }[this.state];
    return `${state}・這班載了 ${this.rides} 趟、賺了 ${money(this.earned)}`;
  }

  quitLabel() {
    return '收班（不開計程車了）';
  }

  quitDetail() {
    if (this.state === 'ride' || this.state === 'board') return '車上的乘客會在這裡下車，這趟不收錢';
    return `這班載了 ${this.rides} 趟、賺了 ${money(this.earned)}`;
  }

  quitMessage() {
    return `計程車司機收班了：這班載了 ${this.rides} 趟、賺了 ${money(this.earned)}`;
  }

  cleanup() {
    const jobs = this.jobs;
    if ((this.state === 'ride' || this.state === 'board') && this.cab) this._passengerExit(this.cab, null);
    jobs.passenger.hide();
  }
}

/** 跳表：開了 distance 公尺要多少錢 */
function fareFor(distance) {
  return FLAG_FARE + Math.max(0, Math.ceil((distance - FLAG_DISTANCE) / FARE_STEP)) * FARE_PER_STEP;
}

/** 停在路邊的 spot 附近多遠算「到了」：路越寬越寬鬆（停在對面車道也算） */
function reachOf(spot, min) {
  return Math.max(min, spot.half * 2 + 2);
}
