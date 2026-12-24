import { CONFIG } from '../config.js';
import { Beacon } from '../missions/Beacon.js';
import { OsmMissions } from '../missions/OsmMissions.js';
import { formatDistance } from '../game/Navigation.js';
import { ViewCheck } from '../world/ViewCheck.js';
import { createRandom } from '../utils/random.js';
import { FOOD_USES, JOB_COLORS, PARCEL_USES, money } from './Job.js';
import { RoadSpots } from './RoadSpots.js';
import { Passenger } from './Passenger.js';
import { TaxiJob } from './TaxiJob.js';
import { DeliveryJob } from './DeliveryJob.js';
import { BusJob } from './BusJob.js';
import { findBusStops } from './BusStops.js';
import { BusCabin } from './BusCabin.js';

/**
 * [打工] 信義區的打工（按 J 打開打工選單）：
 * - 計程車司機（TaxiJob）：開計程車載路邊招手的乘客，照跳表收車資
 * - 外送員、快遞員（DeliveryJob）：到店家取貨，在時間內送到住家門口（走路、騎機車都可以）
 * - 公車司機（BusJob）：開公車跑「G1 市區循環」，每一站停下來讓乘客上下車
 * - 送貨、街頭競速任務（OsmMissions）：城市裡的光柱，走進或開進去就開始（和棋盤城市一樣）
 *
 * 一次只能做一份工作；做打工時任務的光柱先收起來。打工的目的地用 Navigation 導航（藍色路線、轉彎提示），
 * 標記放在小地圖的 minimap.jobs（全螢幕地圖也會畫），進行中的工作顯示在左上角（hud.setMission）。
 * 賺的錢用 PlayerLife.earn 存進存檔；統計 stats.jobs 和各種工作自己的次數（taxiRides、foodOrders、parcels、busRoutes）。
 *
 * Game.js 用法和 MissionSystem 一樣：populate(起點)、每格畫面 update(dt, { x, z, driving, speed }, running)；
 * 另外 J 鍵呼叫 openMenu()。
 */

const MENU_SPEED = 3; // 車速超過這個（公尺／秒）不能打開打工選單（開車不看手機）
const DISPATCH_MIN = 12; // 派車：停在離玩家多遠的路邊
const DISPATCH_MAX = 70;
const DISPATCH_FAR = 170; // 附近找不到地方停的時候，最遠停多遠

export class JobSystem {
  constructor(game, { missions = true } = {}) {
    this.game = game;
    this.world = game.world;
    this.scene = game.scene;
    this.hud = game.hud;
    this.minimap = game.minimap;
    this.rand = createRandom(CONFIG.seed + 1601);
    this.active = null; // 進行中的打工（TaxiJob、DeliveryJob、BusJob）
    this.shift = { earned: 0, jobs: 0 }; // 這次打開遊戲之後打工賺的錢、完成幾份
    this.useMissions = missions;
    this.missions = null; // OsmMissions（要等導航建好才能建立，見 _init）
    this.spots = null;
    this.router = null;
    this.passenger = new Passenger(game.scene); // 等車、上車的乘客
    this.walker = new Passenger(game.scene); // 下車走開的乘客（同時下一位乘客可能已經在招手）
    this._crowd = []; // 公車站等車、下車的人（crowd(n) 用到才建立）
    this._busCabin = null; // 公車司機開的公車：看得到車廂和乘客（BusCabin，用到才建立）
    this.status = { x: 0, y: 0, z: 0, driving: false, speed: 0, car: null, type: null, kind: null, onFoot: true, inside: false, door: null, impact: 0 };
    this._ready = false;
    this._start = null;
    this._beacons = [];
    this._markers = [];
    this._lastVehicle = null;
    this._hinted = new Set(); // 已經提示過「這是計程車！按 J…」的車種
    this._view = new ViewCheck(game.world.collision);
    this._near = [];
    this._curbs = new Map(); // 門 → 車子停在門口的路邊（算過就記起來）
    this._heightAt = (x, z) => this.spots.walkHeight(x, z);
    this._busStops = null;
    this.minimap.jobs = this._markers;
  }

  /** 公車站等車、下車的人：至少 n 位（Passenger），第一次用到才建立，之後重複使用 */
  crowd(n) {
    while (this._crowd.length < n) this._crowd.push(new Passenger(this.game.scene));
    return this._crowd;
  }

  /** 公車司機那台公車的車廂和乘客（BusCabin） */
  get busCabin() {
    if (!this._busCabin) this._busCabin = new BusCabin(this.game);
    return this._busCabin;
  }

  /** 公車站（公車司機的站牌）：第一次用到時才算（BusStops.js，和地圖上的站牌同一套規則） */
  get busStops() {
    if (!this._busStops) {
      const world = this.world;
      const terrain = world.terrain;
      this._busStops = terrain ? findBusStops(world.graph, world.map?.points?.busStops, (x, z) => terrain.sampleHeight(x, z), world.sidewalks) : [];
    }
    return this._busStops;
  }

  /** 遊戲開始時：任務光柱放在起點（家門口）附近 */
  populate(start) {
    this._start = { x: start.x, z: start.z };
  }

  /** 導航建好之後才能規劃路線：第一次更新時才建立 */
  _init() {
    const game = this.game;
    const navigation = game.navigation;
    if (!navigation) return false;
    this.router = navigation.router ?? navigation._router;
    this.spots = new RoadSpots({ world: this.world, router: this.router, vehicles: game.vehicles });
    void this.busStops; // 先把公車站算好（約 0.1 秒），不要等到打開選單才算
    if (this.useMissions) {
      this.missions = new OsmMissions({
        scene: this.scene,
        layout: this.world.layout,
        hud: this.hud,
        minimap: this.minimap,
        seed: CONFIG.seed + 1301,
        sound: (kind) => this.chime(kind),
        earn: (reward) => {
          this.pay(reward);
          this.completed('missions');
        },
        spots: this.spots,
        router: this.router,
      });
      const start = this._start ?? this.world.spawnPoint;
      this.missions.populate(start);
    }
    this._ready = true;
    return true;
  }

  // ---------- 每格畫面 ----------

  update(dt, base, running) {
    if (!this._ready && !this._init()) return;
    const p = this._readStatus(base);
    const game = this.game;
    if (!this.missions) Beacon.tick(dt);
    this.passenger.update(running ? dt : 0, this._heightAt);
    this.walker.update(running ? dt : 0, this._heightAt);
    for (const person of this._crowd) person.update(running ? dt : 0, this._heightAt);

    // 上了車：計程車、公車第一次坐上去時提示可以打工
    const vehicle = p.driving ? p.car : null;
    if (vehicle !== this._lastVehicle) {
      this._lastVehicle = vehicle;
      if (vehicle) this._onEnterVehicle(vehicle);
    }

    if (this.active) {
      if (p.wasted) this.end('昏倒了，這份工作沒有完成', 'fail');
      else if (running) this.active.update(dt, p);
      if (this.active) this.hud.setMission(this.active.panel(p));
    }
    if (this.missions) {
      this.missions.setBlocked(this.active !== null || Boolean(game.transit?.busRide?.riding)); // [交通] 坐公車經過任務光柱不算（[公車逼卡] 公車自己在跑、你沒在車上就不算）
      const auto = game.autopilot?.active ? game.autopilot.goal : null;
      this.missions.setPassive(this._isPassive(), auto); // [搭乘]
      this.missions.update(dt, base, running);
    }
    this._collectMarkers();
    if (game.minimap.jobs !== this._markers) game.minimap.jobs = this._markers;
  }

  /** [搭乘] 自動駕駛、坐公車、當乘客、開飛機，或在室內（捷運站、車廂、客機都算室內）：經過光柱不會參加任務 */
  _isPassive() {
    const game = this.game;
    return Boolean(
      game.autopilot?.active || game.transit?.busRide?.riding || game.passenger || game.mode === 'flying' || game.interiors?.active,
    );
  }

  _readStatus(base) {
    const game = this.game;
    const p = this.status;
    p.x = base.x;
    p.z = base.z;
    p.y = game._worldPosition().y;
    p.driving = base.driving;
    const car = base.driving ? game.vehicle : null;
    p.car = car;
    p.type = car?.type ?? null;
    p.kind = car?.spec.kind ?? null;
    p.speed = car ? Math.abs(car.forwardSpeed) : game.player.horizontalSpeed;
    p.onFoot = !base.driving;
    p.inside = Boolean(game.interiors?.active);
    p.door = p.inside ? game.interiors.door : null;
    p.impact = car ? car.impact : 0;
    p.wasted = game._wasted != null;
    return p;
  }

  _collectMarkers() {
    const list = this._markers;
    list.length = 0;
    if (this.missions && !this.active) for (const m of this.missions.markerList) list.push(m);
    if (this.active) for (const m of this.active.markers) list.push(m);
  }

  /** 第一次坐上計程車、公車：告訴玩家可以按 J 打工 */
  _onEnterVehicle(car) {
    if (this.game.transit?.busRide?.riding) return; // [交通] 坐公車的乘客，不是要打工（[公車逼卡] riding = 你在車上）
    const job = this.active;
    job?.onEnterVehicle?.(car);
    if (job || this.missions?.active) return;
    const kind = car.type === 'taxi' ? 'taxi' : car.type === 'bus' ? 'bus' : null;
    if (!kind || this._hinted.has(kind)) return;
    this._hinted.add(kind);
    this.toast(kind === 'taxi' ? '這是計程車！按 J 打開打工選單，可以開始載客賺錢' : '這是公車！按 J 打開打工選單，可以當公車司機', 3600);
  }

  /** Game.js 的 F 鍵：從 NPC 司機手上接過計程車、公車時的提示（不是在打工就照原本的說法） */
  takeoverText(car) {
    const kind = this.active?.kind;
    if (car.type === 'taxi' && kind === 'taxi') return '和原本的司機換班了，這台計程車換你開';
    if (car.type === 'bus' && kind === 'bus') return '和原本的司機換班了，這台公車換你開';
    return null;
  }

  // ---------- 打工選單（J） ----------

  openMenu() {
    const game = this.game;
    if (!this._ready && !this._init()) return;
    if (game.mode === 'driving' && Math.abs(game.vehicle.forwardSpeed) > MENU_SPEED) {
      this.toast('開車時不能滑手機！先停下來再按 J', 2400);
      return;
    }
    const p = this._readStatus({ ...game._worldPosition(), driving: game.mode === 'driving' });
    let items;
    let subtitle;
    if (this.active) {
      items = this._activeItems(p);
      subtitle = `目前：${this.active.title}・${this.active.statusText(p)}`;
    } else if (this.missions?.active) {
      const mission = this.missions.active;
      const name = mission.type === 'race' ? '街頭競速' : '送貨任務';
      items = [
        { label: '放棄任務', detail: `目前的「${name}」不做了（不會拿到獎金）`, action: () => this.missions.abandon() },
      ];
      subtitle = `目前：${name}（做完或放棄之後才能接別的工作）`;
    } else {
      items = this._jobItems(p);
      subtitle = this.shift.jobs > 0 ? `這次打工賺了 ${money(this.shift.earned)}（完成 ${this.shift.jobs} 份）` : '選一份工作，做完就拿現金';
    }
    game.menu.open({ title: '打工', subtitle, items });
  }

  _jobItems(p) {
    if (this.spots && !this.spots.inside(p.x, p.z)) {
      return [{ label: '這附近沒有工作', detail: '計程車、外送、快遞、公車和任務都在信義區：打開地圖（M）導航回信義區就能接工作', disabled: true }];
    }
    const items = [];
    const near = (type) => this._nearestVehicle(type, p);
    // 計程車
    if (p.type === 'taxi') {
      items.push({ label: '計程車司機：開始載客', detail: '開到路邊招手的乘客（黃色光柱）旁邊停下來，載到目的地，照跳表收車資', note: '起跳 $150', action: () => this.start('taxi') });
    } else {
      const taxi = near('taxi');
      items.push({
        label: '計程車司機',
        detail: taxi ? '車行會派一台計程車停到你附近的路邊，上車就開始載客' : '現在城市裡沒有可以派的計程車',
        note: '起跳 $150',
        disabled: !taxi,
        action: () => this.start('taxi'),
      });
    }
    // 外送、快遞
    const restaurant = this._nearestDoor(p.x, p.z, FOOD_USES);
    items.push({
      label: '外送員',
      detail: restaurant ? `到餐廳取餐，在時間內送到住家門口（走路、騎機車都可以）；最近的餐廳在 ${formatDistance(restaurant.d)}外` : '附近沒有餐廳',
      note: '每單 $200～$600',
      disabled: !restaurant,
      action: () => this.start('food'),
    });
    const store = this._nearestDoor(p.x, p.z, PARCEL_USES);
    items.push({
      label: '快遞員',
      detail: store ? `到便利商店或郵局拿 3 個包裹，一家一家送到住戶門口；最近的在 ${formatDistance(store.d)}外` : '附近沒有便利商店或郵局',
      note: '3 件約 $600',
      disabled: !store,
      action: () => this.start('parcel'),
    });
    // 公車
    if (p.type === 'bus') {
      items.push({ label: '公車司機：開始跑 G1 市區循環', detail: '一班 6 站，每一站靠邊停下來讓乘客上下車（車上看得到乘客），跑完自動發下一班', note: '每位乘客 $15', action: () => this.start('bus') });
    } else {
      const bus = near('bus');
      items.push({
        label: '公車司機',
        detail: bus ? '公車總站會派一台公車停到你附近的大馬路邊，上車就開始跑 G1 市區循環' : '現在城市裡沒有可以派的公車',
        note: '每位乘客 $15',
        disabled: !bus || !this.busStops.length,
        action: () => this.start('bus'),
      });
    }
    // 任務光柱
    const mission = this.missions?.nearestJob(p.x, p.z);
    if (mission) {
      const name = mission.job.type === 'race' ? '★ 街頭競速' : '$ 送貨任務';
      items.push({
        label: '送貨／街頭競速任務',
        detail: `城市裡的光柱，走進或開進去就開始；最近的是「${name}」，在 ${formatDistance(mission.d)}外：導航過去`,
        note: '導航',
        action: () => {
          this.navigate({ x: mission.job.x, z: mission.job.z, name: name.slice(2), key: 'job:mission' });
          this.toast(`導航到最近的${name.slice(2)}（${name[0]} 光柱）`, 2600);
        },
      });
    }
    return items;
  }

  _activeItems(p) {
    const job = this.active;
    const items = [];
    const goal = job.goalName(p);
    if (goal) items.push({ label: '重新導航', detail: `藍色路線帶你去：${goal}`, action: () => job.renavigate(p) });
    items.push({ label: job.quitLabel(p), detail: job.quitDetail(p), action: () => this.quit() });
    return items;
  }

  /** 開始一份工作：'taxi'｜'food'｜'parcel'｜'bus' */
  start(kind) {
    if (this.active || this.missions?.active) return false;
    const p = this._readStatus({ ...this.game._worldPosition(), driving: this.game.mode === 'driving' });
    const job = kind === 'taxi' ? new TaxiJob(this) : kind === 'bus' ? new BusJob(this) : new DeliveryJob(this, kind);
    this.active = job;
    this.missions?.setBlocked(true);
    if (!job.start(p)) {
      this.active = null;
      job.cleanup();
      this.hideBeacons();
      this.missions?.setBlocked(false);
      return false;
    }
    return true;
  }

  /** 不做了（選單的「放棄」「收班」） */
  quit() {
    const job = this.active;
    if (!job) return;
    this.end(job.quitMessage(this.status), 'toggle');
  }

  /** 結束目前的工作：收起光柱、標記、導航、左上角的說明 */
  end(message = null, chime = null) {
    const job = this.active;
    if (!job) return;
    this.active = null;
    job.cleanup();
    this.hideBeacons();
    this.clearNav();
    this.hud.setMission(null);
    this.missions?.setBlocked(false);
    if (message) this.toast(message, 4000);
    if (chime) this.chime(chime);
  }

  // ---------- 給各種工作用的工具 ----------

  beacon(index) {
    while (this._beacons.length <= index) this._beacons.push(new Beacon(this.scene, JOB_COLORS.drop));
    return this._beacons[index];
  }

  hideBeacons() {
    for (const beacon of this._beacons) beacon.hide();
  }

  toast(message, duration = 2800) {
    this.hud.showToast(message, duration);
  }

  chime(kind) {
    this.game.audio?.chime(kind);
  }

  /** 付錢（現金）：回傳實際付了多少 */
  pay(amount) {
    amount = Math.round(amount);
    if (!(amount > 0)) return 0;
    this.game.life.earn(amount);
    this.shift.earned += amount;
    return amount;
  }

  /** 完成一份工作：存檔的統計（stats.jobs 和這種工作自己的次數） */
  completed(stat) {
    const life = this.game.life;
    life.addStat('jobs');
    if (stat) life.addStat(stat);
    this.shift.jobs++;
  }

  /** 只記這種工作自己的次數（例如快遞送到一件；整趟做完才算一份工作） */
  countStat(stat) {
    this.game.life.addStat(stat);
  }

  /** 用 Navigation 帶路（藍色路線、轉彎提示；到了也不會自己結束，由工作決定） */
  navigate({ x, z, name, key, follow = null }) {
    const navigation = this.game.navigation;
    if (!navigation) return false;
    return navigation.setTarget({ x, z, name, key, follow, job: true, quiet: true });
  }

  /** 收起打工設定的導航（玩家自己選的目的地不動） */
  clearNav() {
    const navigation = this.game.navigation;
    if (navigation?.target?.job) navigation.clear();
  }

  /** 從 (fx, fz) 到 (tx, tz) 的路線長度（公尺）；找不到路回傳 Infinity */
  routeLength(fx, fz, tx, tz, driving, forward = null) {
    const path = this.router.route(fx, fz, tx, tz, driving, forward);
    if (!path) return Infinity;
    let total = 0;
    for (let i = 1; i < path.length; i++) total += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    return total;
  }

  /** 門口前面的路邊（車子停哪裡）；附近沒有路回傳 null */
  curbFor(door) {
    if (this._curbs.has(door)) return this._curbs.get(door);
    const spot = this.spots.curbNear(door.ax, door.az, 45);
    const result = spot && spot.distance <= 32 ? spot : null;
    this._curbs.set(door, result);
    return result;
  }

  /** 離 (x, z) min～max 公尺、符合 filter 的門（隨機抽一個） */
  randomDoor(x, z, min, max, filter) {
    const list = this.doorsBetween(x, z, min, max, filter);
    return list.length ? list[Math.floor(this.rand.next() * list.length)] : null;
  }

  doorsBetween(x, z, min, max, filter) {
    const out = [];
    const spots = this.spots;
    for (const door of this.world.doors ?? []) {
      if (!door.use) continue;
      const d = Math.hypot(door.ax - x, door.az - z);
      if (d < min || d > max) continue;
      if (!spots.inside(door.ax, door.az, 20)) continue;
      if (filter && !filter(door)) continue;
      out.push(door);
    }
    return out;
  }

  /** 最近的某種店（uses：用途清單） → { door, d } */
  _nearestDoor(x, z, uses, max = 900) {
    let best = null;
    for (const door of this.world.doors ?? []) {
      if (!uses.includes(door.use)) continue;
      if (!this.spots?.inside(door.ax, door.az, 20)) continue;
      const d = Math.hypot(door.ax - x, door.az - z);
      if (d <= max && (!best || d < best.d)) best = { door, d };
    }
    return best;
  }

  /** 附近的幾家某種店，隨機挑一家（不一定是最近的那家，比較有變化） */
  pickShop(x, z, uses, { max = 700, among = 4 } = {}) {
    const list = [];
    for (const door of this.world.doors ?? []) {
      if (!uses.includes(door.use)) continue;
      if (!this.spots.inside(door.ax, door.az, 20)) continue;
      const d = Math.hypot(door.ax - x, door.az - z);
      if (d <= max) list.push({ door, d });
    }
    list.sort((a, b) => a.d - b.d);
    const pool = list.slice(0, among);
    return pool.length ? pool[Math.floor(this.rand.next() * pool.length)] : null;
  }

  /** 某一種車（taxi、bus）離玩家最近的一台 → { car, d }（不算玩家正在開的、玩家買的車） */
  _nearestVehicle(type, p) {
    let best = null;
    for (const car of this.game.vehicles.cars) {
      if (car.type !== type || car === this.game.vehicle || car.pool === 'owned') continue;
      const d = Math.hypot(car.position.x - p.x, car.position.z - p.z);
      if (!best || d < best.d) best = { car, d };
    }
    return best;
  }

  /**
   * 派車（計程車行、公車總站）：從城市裡找一台這種車（優先找玩家看不到的），停到玩家附近的路邊。
   * 車子不再由車流管理（不會被 NPC 開走、也不會被移走），玩家上車就可以開。回傳那台車；派不了回傳 null。
   */
  dispatch(type, p) {
    const game = this.game;
    const { vehicles, traffic, world } = game;
    const bus = type === 'bus';
    const candidates = vehicles.cars.filter((car) => car.type === type && car !== game.vehicle && car.pool !== 'owned');
    if (candidates.length === 0) return null;
    const view = this._view;
    view.read(game.camera);
    // 玩家看不到、離得遠的優先（車子「被開走」時不會在眼前消失）
    candidates.sort((a, b) => score(b) - score(a));
    function score(car) {
      const d = Math.hypot(car.position.x - p.x, car.position.z - p.z);
      const seen = d < 150 && view.visible(car.position.x, car.position.y + 1, car.position.z);
      return (seen ? 0 : 1000) + Math.min(d, 900) + (car.ai ? 0 : 200);
    }
    const car = candidates[0];
    const halfLength = car.halfLength;
    const clearance = halfLength + 2.5;
    const test = (s) => {
      if (s.s - halfLength < 8 || s.s + halfLength > s.edge.length - 8) return false;
      for (const other of vehicles.query(s.x - clearance, s.z - clearance, s.x + clearance, s.z + clearance, this._near)) {
        if (other === car) continue;
        if (Math.hypot(other.position.x - s.x, other.position.z - s.z) < clearance + other.halfLength * 0.5) return false;
      }
      const pp = game.player.position;
      return Math.hypot(pp.x - s.x, pp.z - s.z) > halfLength + 2; // 不要停在玩家身上
    };
    // 先找近的路邊，找不到再找遠一點的（公車要停大馬路，附近不一定有）
    let spot = null;
    for (const [min, max] of [[DISPATCH_MIN, DISPATCH_MAX], [DISPATCH_MAX, DISPATCH_FAR]]) {
      spot = this.spots.sample(p.x, p.z, min, max, this.rand, { rank: bus ? 3 : 2, tries: 120, test });
      if (spot) break;
    }
    if (!spot) return null;
    if (car.pool === 'traffic') {
      // 路上車流的車：司機下車，車子不再由車流系統管理
      traffic.release(car);
      const index = traffic.cars.indexOf(car);
      if (index >= 0) traffic.cars.splice(index, 1);
      car.pool = 'parked';
    }
    car.lost = false;
    // 靠路緣停：車身外側離路緣 0.35 公尺
    const offset = Math.max(0.3, spot.half - (car.halfWidth + 0.35));
    const x = spot.cx + spot.nx * offset;
    const z = spot.cz + spot.nz * offset;
    Object.assign(car.controls, { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: false });
    car.driven = false;
    car.place(x, world.groundHeightAt(x, z), z, spot.yaw);
    car.followGround(vehicles.heightAt, 0, true);
    car.setHome();
    car.longAccel = 0;
    car.bodyPitch = 0;
    car.bodyRoll = car.restRoll ?? 0;
    car.impact = 0;
    car.impactTimer = 0;
    car.wake();
    vehicles.refresh?.(car);
    return car;
  }
}
