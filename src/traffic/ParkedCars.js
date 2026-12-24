import { ViewCheck } from '../world/ViewCheck.js';
import { createRandom } from '../utils/random.js';

/**
 * [路寬] 路邊停車格裡停的車。
 * 整座城市有幾萬格，車子只有幾十台：跟路人一樣，玩家走遠、又看不到的車，搬到玩家附近的停車格。
 * 哪些格子有車是固定的（bayTaken），走回來時同一格還是有車。被開走、被撞離格子的車就不管了。
 */
const INTERVAL = 0.4; // 幾秒整理一次
const PER_TURN = 3; // 一次最多搬幾台
const NEAR = 45; // 比這個近的格子不會憑空出現車子
const RADIUS = 210; // 玩家附近多遠的格子要有車
const FAR = 270; // 車子離玩家這麼遠就可以搬走
const TAKEN = 0.62; // 有車的格子的比例
const CELL = 60;

/** 這一格固定有沒有停車 */
export function bayTaken(bay) {
  const h = Math.abs(Math.sin(bay.x * 12.9898 + bay.z * 78.233) * 43758.5453);
  return h - Math.floor(h) < TAKEN;
}

/** 玩家的車之間隔一格（不要互相擋住）：這一格附近有沒有玩家別的車 */
export function nearMine(vehicles, car, bay) {
  return vehicles.cars.some((other) => other !== car && (other.custom || other.pool === 'owned') && Math.hypot(other.position.x - bay.x, other.position.z - bay.z) < 14);
}

export class ParkedCars {
  /** bayOf：車子 → 停在哪一格（開始遊戲時已經停好的） */
  constructor({ graph, vehicles, footprints, collision, seed }) {
    this.vehicles = vehicles;
    this.footprints = footprints;
    this.view = new ViewCheck(collision);
    this.rand = createRandom(seed);
    this.cells = new Map();
    this.cars = []; // { car, bay }
    this._timer = 0;
    this.tiles = new Map(); // [北台灣] 街道的格子 → 那一格的停車格
    for (const bay of graph.bays) this._addBay(bay);
  }

  _addBay(bay) {
    bay.car ??= null;
    if (!bayTaken(bay)) return false;
    const key = `${Math.floor(bay.x / CELL)},${Math.floor(bay.z / CELL)}`;
    if (!this.cells.has(key)) this.cells.set(key, []);
    this.cells.get(key).push(bay);
    return true;
  }

  /** [北台灣] 信義區外面的停車格：跟著附近的街道載入、拆掉（被房子佔到的背景執行緒已經挑掉了） */
  addTile(t) {
    const { bays } = t.data;
    const list = [];
    for (let k = 0; k < bays.length; k += 3) {
      const bay = { x: bays[k] + t.ox, z: bays[k + 1] + t.oz, yaw: bays[k + 2], car: null };
      if (!this._addBay(bay)) continue;
      list.push(bay);
      // 上次來的時候停在這裡、還沒搬走的車
      const item = this.cars.find((q) => q.bay.gone && Math.abs(q.bay.x - bay.x) < 0.1 && Math.abs(q.bay.z - bay.z) < 0.1);
      if (item) {
        item.bay = bay;
        bay.car = item.car;
      }
    }
    this.tiles.set(t.key, list);
  }

  removeTile(t) {
    for (const bay of this.tiles.get(t.key) ?? []) {
      bay.gone = true;
      const key = `${Math.floor(bay.x / CELL)},${Math.floor(bay.z / CELL)}`;
      const cell = this.cells.get(key)?.filter((q) => q !== bay);
      if (cell?.length) this.cells.set(key, cell);
      else this.cells.delete(key);
    }
    this.tiles.delete(t.key);
  }

  /** 這台車現在停在這一格，由這裡管理 */
  add(car, bay) {
    bay.car = car;
    this.cars.push({ car, bay });
  }

  /**
   * 玩家的車停好了：前面一格的車移走，才開得出來（移到別的空格；一格都沒有就停到地圖角落等下次用）
   */
  clearAhead(mine) {
    for (const item of this.cars) {
      const { car } = item;
      if (car === mine || !this._ahead(mine, car.position)) continue;
      const spot = [...this.cells.values()].flat().find((bay) => !bay.car && !bay.bad && Math.hypot(bay.x - mine.position.x, bay.z - mine.position.z) > 60 && this._fits(bay, car));
      if (!spot) continue;
      item.bay.car = null;
      item.bay = spot;
      spot.car = car;
      parkIn(this.vehicles, car, spot, this.rand);
    }
  }

  /** p 是不是在這台車的正前方一格 */
  _ahead(mine, p) {
    const dx = p.x - mine.position.x;
    const dz = p.z - mine.position.z;
    const along = dx * mine.fx + dz * mine.fz;
    return along > 1 && along < 12 && Math.abs(dx * mine.rx + dz * mine.rz) < 2.2;
  }

  /** extra：[多人連線] 跟著我的玩家，他們附近的停車格也要有車 */
  update(dt, focus, camera, extra = []) {
    this._timer -= dt;
    if (this._timer > 0) return;
    this._timer = INTERVAL;
    // 被開走、撞離格子、改當警車的車：不再管
    this.cars = this.cars.filter((item) => {
      const { car, bay } = item;
      if (car.pool === 'parked' && !car.driven && !car.ai && Math.hypot(car.position.x - bay.x, car.position.z - bay.z) < 1.6) return true;
      bay.car = null;
      return false;
    });
    this.view.read(camera);
    const free = this.cars.filter(({ car }) => {
      const { x, z, y } = car.position;
      return Math.hypot(x - focus.x, z - focus.z) > FAR && extra.every((f) => Math.hypot(x - f.x, z - f.z) > FAR) && !this.view.visible(x, y + 1, z);
    });
    if (free.length === 0) return;
    const bays = [];
    const seen = new Set();
    const n = Math.ceil(RADIUS / CELL);
    for (const f of [focus, ...extra]) {
      const ix = Math.floor(f.x / CELL);
      const iz = Math.floor(f.z / CELL);
      for (let i = ix - n; i <= ix + n; i++) {
        for (let k = iz - n; k <= iz + n; k++) {
          for (const bay of this.cells.get(`${i},${k}`) ?? []) {
            if (bay.car || bay.bad || seen.has(bay)) continue;
            const d = Math.min(...[focus, ...extra].map((q) => Math.hypot(bay.x - q.x, bay.z - q.z)));
            if (d >= NEAR && d <= RADIUS) {
              seen.add(bay);
              bays.push({ bay, d });
            }
          }
        }
      }
    }
    bays.sort((a, b) => a.d - b.d); // 先補近的
    let moved = 0;
    for (const { bay } of bays) {
      if (moved >= PER_TURN || free.length === 0) return;
      const item = free[free.length - 1];
      if (!this._fits(bay, item.car)) continue;
      if (this.view.visible(bay.x, this.vehicles.heightAt(bay.x, bay.z, 1e4) + 1, bay.z)) continue;
      free.pop();
      item.bay.car = null;
      item.bay = bay;
      bay.car = item.car;
      parkIn(this.vehicles, item.car, bay, this.rand);
      moved++;
    }
  }

  _fits(bay, car) {
    if (this.footprints?.blocked(bay.x, bay.z, car.halfWidth + 0.05)) {
      bay.bad = true; // 這一格被房子佔到
      return false;
    }
    for (const other of this.vehicles.cars) {
      if ((other.custom || other.pool === 'owned') && other !== car && this._ahead(other, bay)) return false; // 玩家的車前面要空著
      if (other !== car && Math.abs(other.position.x - bay.x) < 7 && Math.abs(other.position.z - bay.z) < 7 && Math.hypot(other.position.x - bay.x, other.position.z - bay.z) < car.halfLength + Math.min(other.halfLength, 2.4) + 0.2) return false;
    }
    return true;
  }
}

/** 把車子停進這一格（換一種車漆，看起來像另一台車） */
function parkIn(vehicles, car, bay, rand) {
  if (car.type !== 'taxi') vehicles.randomizeLook(car, rand);
  car.place(bay.x, vehicles.startHeight(bay.x, bay.z), bay.z, bay.yaw + rand.range(-0.02, 0.02));
  car.followGround(vehicles.heightAt, 0, true);
  car.setHome();
  car.driven = false;
  car.sleeping = true;
  Object.assign(car.controls, { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: false });
  vehicles.refresh(car);
}
