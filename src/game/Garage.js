import { obbVsAabb, obbVsObb } from '../physics/obb.js';
import { nearMine } from '../traffic/ParkedCars.js';
import { CAR_TYPES } from '../vehicles/carTypes.js';

/** 車行、機車行賣的車（虛構的車款名稱，不用真實品牌；price：新車價，照交接文件 9.5 定好的車價） */
export const CAR_MODELS = {
  hatch: { name: '蜂鳥', price: 12000, note: '小巧好停車' },
  sedan: { name: '晨星', price: 18000, note: '舒適的家用轎車' },
  mpv: { name: '家旅', price: 22000, note: '空間最大，全家出遊' },
  suv: { name: '山嵐', price: 26000, note: '底盤高、坐得高' },
  sports: { name: '疾風', price: 60000, note: '兩門跑車，加速最快' },
  scooter: { name: '輕風 125', price: 3000, note: '台灣街頭最方便的代步工具' },
};
export const DEALER_TYPES = ['hatch', 'sedan', 'mpv', 'suv', 'sports']; // 汽車展示中心
export const SCOOTER_TYPES = ['scooter']; // 機車行

/** 可以選的車漆顏色 */
export const PAINTS = [
  { id: 'white', name: '白色', color: '#f2f2ee' },
  { id: 'black', name: '黑色', color: '#17181b' },
  { id: 'silver', name: '銀色', color: '#a9b0b7' },
  { id: 'red', name: '紅色', color: '#c41e1e' },
  { id: 'blue', name: '藍色', color: '#1d4fa8' },
  { id: 'yellow', name: '黃色', color: '#f2b134' },
  { id: 'green', name: '綠色', color: '#2f7a1f' },
];

export const RESALE = 0.6; // 賣回車行：買價的六成
export const SELL_RANGE = 150; // 車子要停在車行門口多近才能賣（公尺）
const CURB_RANGE = 170; // 交車、叫車時，在多遠以內找路邊的停車位
const STOCK_HIDDEN = 150; // 拿來當新車的庫存車，要離玩家這麼遠（玩家看不到它被開走）
const MARKER_COLOR = '#4aa3ff';

/** 車款的資料（找不到回傳 null） */
export function carModel(type) {
  return CAR_MODELS[type] ?? null;
}

export function findPaint(id) {
  return PAINTS.find((paint) => paint.id === id) ?? PAINTS[0];
}

/**
 * 玩家買的車（車行、機車行）：交車、停到家附近、叫車、賣掉，以及小地圖上的藍色標記。
 *
 * 城市裡的車在開場時一次建好（VehicleSystem 的批次繪製不能再加車），所以：
 * - 開場：存檔裡買過的車放進 VehicleSystem.build 的清單（pool 'owned'），建好後停到家附近的路邊（plan → attach）。
 * - 遊戲中買車：把一台同款、離玩家很遠的路邊停車（沒有的話用路上車流的車）換成你的顏色，開到車行門口交車。
 * - 賣掉：車子留在車行門口，變回一般的路邊停車，存檔裡刪掉。
 * 只有信義區（有店家門口的地圖）有車行，棋盤城市不使用。
 *
 * game 需要：life、vehicles、world、roads、traffic、minimap、vehicle、player、_home、_doorSpot()。
 */
export class Garage {
  constructor(game) {
    this.game = game;
    this.cars = new Map(); // 存檔裡車子的 id → Vehicle
    this.markers = []; // 小地圖的標記 { x, z, color, label }
    this._timer = 0;
    this._boxes = [];
    this._near = [];
    this._probe = { position: { x: 0, z: 0 }, fx: 0, fz: -1, rx: 1, rz: 0, halfLength: 0, halfWidth: 0 };
    this._point = { x: 0, z: 0, tx: 1, tz: 0 };
    this._avoid = null;
  }

  /** 存檔裡買的車 { id, type, color, paint, name, price } */
  get entries() {
    return this.game.life.data.vehicles;
  }

  /** 開場：要加進 VehicleSystem.build 的車（先放在 (x, z)，例如地圖的角落；建好之後 attach 再停到路邊） */
  plan(x, z, yaw = 0) {
    return this._valid().map((entry) => ({ type: entry.type, color: entry.color, x, z, yaw, pool: 'owned' }));
  }

  /** 開場：車子建好之後，把買過的車對應到城市裡的車，停到 near 附近的路邊 */
  attach(near) {
    const owned = this.game.vehicles.cars.filter((car) => car.pool === 'owned');
    this._avoid = near; // 玩家等一下會站在這裡（還沒放好玩家）
    try {
      this._valid().forEach((entry, k) => {
        const car = owned[k];
        if (!car) return;
        this.cars.set(entry.id, car);
        const spot = this._findCurb(near.x, near.z, car);
        if (spot) this._park(car, spot); // 停不下的話留在原地（小地圖上還是看得到，也可以從家裡的鑰匙架叫過來）
      });
    } finally {
      this._avoid = null;
    }
    this.update(1);
  }

  /** 存檔裡的車（車款還存在的） */
  _valid() {
    return this.entries.filter((entry) => CAR_TYPES[entry.type] && !CAR_TYPES[entry.type].custom && CAR_MODELS[entry.type]);
  }

  /** 名下的車（遊戲裡找得到的） */
  list() {
    return this.entries.filter((entry) => this.cars.has(entry.id));
  }

  carFor(entry) {
    return this.cars.get(entry.id) ?? null;
  }

  /** 這台車是不是玩家買的 */
  owns(car) {
    for (const owned of this.cars.values()) if (owned === car) return true;
    return false;
  }

  /** 車子離 (x, z) 多遠（找不到車回傳 null） */
  distance(entry, x, z) {
    const car = this.carFor(entry);
    return car ? Math.hypot(car.position.x - x, car.position.z - z) : null;
  }

  /** 極速（km/h，大約） */
  topSpeed(type) {
    const spec = CAR_TYPES[type];
    const max = this.game.config?.vehicle?.maxSpeed ?? 44;
    return Math.round((max * (spec?.topSpeed ?? 1) * 3.6) / 5) * 5;
  }

  /**
   * 準備交車：找一台庫存車和門口附近的停車位（還不會動任何東西）。
   * 回傳 { type, car, spot }；缺貨或附近停不下回傳 null 和原因。
   */
  prepare(type, x, z) {
    const car = this._pickStock(type);
    if (!car) return { plan: null, reason: '這款車現在缺貨，過一陣子再來看看' };
    const spot = this._findCurb(x, z, car);
    if (!spot) return { plan: null, reason: '門口附近的路邊都停滿了，沒辦法交車' };
    return { plan: { type, car, spot }, reason: '' };
  }

  /** 交車：把準備好的車換成玩家的顏色，停到門口附近的路邊，記進存檔。回傳存檔裡的那一筆 */
  deliver({ type, car, spot }, paint, price) {
    const traffic = this.game.traffic;
    if (car.pool === 'traffic') {
      // 路上車流的車：司機下車，車子不再由車流系統管理（不會被移走、也不會有 NPC 來開）
      traffic.release(car);
      const list = traffic.cars;
      const index = list.indexOf(car);
      if (index >= 0) list.splice(index, 1);
    }
    car.pool = 'owned';
    car.lost = false;
    this.game.vehicles.setColor(car, paint.color);
    this._park(car, spot);
    const model = CAR_MODELS[type];
    const entry = {
      id: `car-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
      type,
      color: paint.color,
      paint: paint.id,
      name: `${paint.name}${model.name}${/\d$/.test(model.name) ? ' ' : ''}${CAR_TYPES[type].label}`, // 白色晨星轎車、白色輕風 125 機車
      price,
    };
    this.game.life.addVehicle(entry);
    this.cars.set(entry.id, car);
    this.update(1);
    return entry;
  }

  /** 賣掉：存檔裡刪掉，車子留在原地變回一般的路邊停車 */
  sell(entry) {
    const car = this.carFor(entry);
    this.game.life.removeVehicle(entry.id);
    this.cars.delete(entry.id);
    if (car) car.pool = 'parked';
    this.update(1);
  }

  /** 把這台車叫到 (x, z) 附近的路邊；正在開這台車、或附近停不下回傳 false */
  summon(entry, x, z) {
    const car = this.carFor(entry);
    if (!car || car === this.game.vehicle) return false;
    const spot = this._findCurb(x, z, car);
    if (!spot) return false;
    this._park(car, spot);
    this.update(1);
    return true;
  }

  /** 把這台車叫到家門口附近 */
  summonHome(entry) {
    const home = this.game._home;
    if (!home) return false;
    const spot = this.game._doorSpot(home);
    return this.summon(entry, spot.x, spot.z);
  }

  /** 每格畫面：小地圖上的藍色標記（正在開的那台不畫） */
  update(dt) {
    this._timer += dt;
    if (this._timer < 0.25) return;
    this._timer = 0;
    const markers = this.markers;
    markers.length = 0;
    for (const entry of this.entries) {
      const car = this.cars.get(entry.id);
      if (!car || car === this.game.vehicle) continue;
      markers.push({ x: car.position.x, z: car.position.z, color: MARKER_COLOR, label: '車', entry, car });
    }
    const minimap = this.game.minimap;
    if (minimap && minimap.owned !== markers) minimap.owned = markers;
  }

  // ---------- 內部 ----------

  /** 庫存車：同款、沒人在開、離玩家最遠的路邊停車；沒有的話用路上車流的車 */
  _pickStock(type) {
    const { vehicles, vehicle } = this.game;
    const p = this._playerPoint() ?? { x: 0, z: 0 };
    let best = null;
    let bestScore = -Infinity;
    for (const car of vehicles.cars) {
      if (car.type !== type || car.custom || car === vehicle) continue; // 路上的車 driven 是 AI 司機在開，可以拿來用（交車時司機下車）
      if (car.pool !== 'parked' && car.pool !== 'traffic') continue;
      if (this.owns(car)) continue;
      const distance = Math.hypot(car.position.x - p.x, car.position.z - p.z);
      // 路邊停車優先；離玩家越遠越好（看不到它被開走）
      const score = (car.pool === 'parked' ? 10000 : 0) + (distance >= STOCK_HIDDEN ? 5000 : 0) + distance;
      if (score > bestScore) {
        bestScore = score;
        best = car;
      }
    }
    return best;
  }

  /** 停到路邊：放好位置、熄火、更新畫面；告訴 AI 司機這條車道被擋住了 */
  _park(car, spot) {
    const { world, vehicles, roads } = this.game;
    Object.assign(car.controls, { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: false });
    car.driven = false;
    car.place(spot.x, world.groundHeightAt(spot.x, spot.z), spot.z, spot.yaw);
    car.followGround(vehicles.heightAt, 0, true);
    car.setHome();
    car.longAccel = 0;
    car.bodyPitch = 0;
    car.bodyRoll = car.restRoll ?? 0;
    car.impact = 0;
    car.impactTimer = 0;
    car.wake();
    vehicles.refresh(car);
    roads?.markParked?.([{ type: car.type, x: spot.x, z: spot.z }]);
    this.game.parkedCars?.clearAhead(car); // [路寬]
  }

  /**
   * 離 (x, z) 最近、停得下這台車的路邊（順著車流方向、靠右）：
   * 不在斑馬線上、不壓到建築和其他車；小路優先（不擋大馬路）。找不到回傳 null。
   */
  _findCurb(x, z, car) {
    const graph = this.game.world.graph;
    if (!graph) return null;
    const p = this._point;
    for (const bay of graph.baysNear(x, z, CURB_RANGE).slice(0, 160)) if (!nearMine(this.game.vehicles, car, bay) && this._fits(bay, car)) return bay; // [路寬] 先找停車格
    const candidates = [];
    const offsetFromEdge = 0.3 + car.spec.width / 2;
    for (const e of graph.edges) {
      if (e.internal || e.length < 24 || e.half < 2.6) continue;
      const s0 = graph.trim(e, true, 'right') + 6;
      const s1 = e.length - graph.trim(e, false, 'right') - 6;
      for (let s = s0; s <= s1; s += 4) {
        e.line.at(s, p);
        if (Math.abs(p.x - x) > CURB_RANGE || Math.abs(p.z - z) > CURB_RANGE) continue;
        if (e.crosswalks.some((c) => Math.abs(c.s - s) < 7)) continue;
        const offset = e.half - offsetFromEdge;
        const cx = p.x - p.tz * offset;
        const cz = p.z + p.tx * offset;
        const d = Math.hypot(cx - x, cz - z) + (e.rank >= 3 ? 8 : 0);
        candidates.push({ d, x: cx, z: cz, yaw: Math.atan2(-p.tx, -p.tz) });
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    for (let k = 0; k < Math.min(160, candidates.length); k++) {
      if (this._fits(candidates[k], car)) return candidates[k];
    }
    return null;
  }

  /** 這個位置停得下這台車嗎：不壓到建築、路燈、樹，也不和其他車重疊 */
  _fits(spot, car) {
    const { world, vehicles } = this.game;
    if (world.footprints && world.footprints.blocked(spot.x, spot.z, car.halfWidth + 0.2)) return false;
    const o = this._probe;
    const s = Math.sin(spot.yaw);
    const c = Math.cos(spot.yaw);
    o.position.x = spot.x;
    o.position.z = spot.z;
    o.fx = -s;
    o.fz = -c;
    o.rx = c;
    o.rz = -s;
    o.halfLength = car.halfLength + 0.4;
    o.halfWidth = car.halfWidth + 0.15;
    const r = car.radius + 1;
    const y = world.groundHeightAt(spot.x, spot.z);
    world.collision.query(spot.x - r, spot.z - r, spot.x + r, spot.z + r, this._boxes);
    for (const box of this._boxes) {
      if (box.maxY <= y + 0.45 || box.minY >= y + car.height) continue;
      if (box.obb ? obbVsObb(o, box.obb) : obbVsAabb(o, box)) return false;
    }
    for (const other of vehicles.query(spot.x - r - 3, spot.z - r - 3, spot.x + r + 3, spot.z + r + 3, this._near)) {
      if (other === car) continue;
      if (obbVsObb(o, other)) return false;
    }
    // 玩家站的地方也不要停（在室內時是走進來的那個門口）
    const player = this._playerPoint();
    if (player && Math.hypot(player.x - spot.x, player.z - spot.z) < car.radius + 1.2) return false;
    return true;
  }

  /** 玩家在外面世界的位置（在室內時是走進來的那個門口）；開場還沒放好玩家時是 attach 給的位置 */
  _playerPoint() {
    if (this._avoid) return this._avoid;
    const game = this.game;
    if (!game.interiors || !game.player) return null;
    return game._worldPosition();
  }
}
