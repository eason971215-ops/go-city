import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { CAR_MODELS, DEALER_TYPES, PAINTS, SCOOTER_TYPES } from './Garage.js';
import { CAR_TYPES } from '../vehicles/carTypes.js';
import { WEAPONS } from '../weapons/weaponDefs.js';
import { DELIVERY_FOOD, GOODS_LIST, formatMoney } from './Shops.js';
import { Passenger } from '../jobs/Passenger.js';
import { clamp } from '../utils/math.js';

/**
 * [網購] GO Phone 的「GO 購物」：在手機上買吃的、生活用品、武器、汽車、機車、房子。
 *
 * - 吃的、生活用品、武器、子彈：付錢後備貨 PREP_TIME 秒（這段時間再買的東西裝進同一個箱子），
 *   然後隨機一位外送員騎一台路邊的機車，沿著真的道路騎到「主要的家」門口附近的路邊，
 *   下車把紙箱拿到家門口放好，再騎車離開。玩家走到箱子旁邊（例如從家裡走出來）就會自動拆箱：
 *   吃的放進「我的東西」（外送・牛肉麵，吃一份少一份），用品放進「我的東西」，武器、子彈直接拿到。
 * - 汽車、機車：和車行一樣挑一台庫存車換成你選的顏色，由司機沿著道路開到家門口附近的路邊停好，司機下車走掉。
 * - 房子：直接過戶，地圖上多一個「家」（原本的家還是你的；要搬進去當主要的家，在「我的東西 → 我的房子」換）。
 *
 * 外送員、司機的車是「照著路線移動」的（沿路線的車道邊走、轉彎減速、前面有車或有人會停下來等），
 * 不是 NPC 交通 AI：不會停紅燈，也不會被撞歪；卡太久會直接穿過擋路的車（避免永遠送不到）。
 * 箱子沒拿之前關掉遊戲也沒關係：存檔記得（data.parcels），下次打開遊戲箱子還在門口。
 * 只有信義區（有道路網、門牌、車行的地圖）有。
 */

const PREP_TIME = 15; // 付錢後幾秒外送員出發（這段時間再下單裝同一箱）
const DELIVERY_FEE = 60; // 每一箱的運費
const CAR_FEE = 500; // 汽車、機車送到家的運費
const STOCK_MIN = 140; // 外送員的機車離玩家至少這麼遠（看不到它從哪裡被騎走）
const STOCK_MAX = 900; // 離家最多這麼遠（不然要送很久）
const RIDE_SPEED = 9; // 機車騎多快（公尺/秒）
const DRIVE_SPEED = 10; // 汽車開多快
const CORNER_SPEED = 3.2; // 急轉彎前減到多慢
const LOOK_AHEAD = 9; // 前面這麼近有車／有人就減速停下
const BLOCK_PATIENCE = 6; // 被擋住這麼久（秒）就直接穿過去
const BOX_PICKUP = 1.7; // 玩家走到箱子這麼近就拆箱
const WALK_TIME = 20; // 外送員走路最多幾秒（走不到就直接放下）
const HOUSE_LIST = 14; // 房子最多列幾間（離你近的優先）

/** 外送員的制服（原創配色，不是真實外送平台） */
const COURIER_LOOK = { jacket: '#2fb36b', pants: '#2b2f3a', collar: '#f2efe8', skin: '#e2b48d', hair: '#1a1410', backpack: '#2fb36b' };
const COURIER_HELMET = '#2fb36b';

const parcelId = () => `box-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;

export class OnlineShop {
  constructor(game) {
    this.game = game;
    this.couriers = []; // 正在路上的外送員、司機
    this.boxes = new Map(); // 箱子 id → Mesh
    this._near = [];
    this._loaded = false;
  }

  /** 有沒有網購（信義區、有家） */
  get available() {
    const g = this.game;
    return Boolean(g.garage && g.world?.doors && g.navigation?._router?.route);
  }

  get parcels() {
    const data = this.game.life.data;
    if (!Array.isArray(data.parcels)) data.parcels = [];
    return data.parcels;
  }

  // ---------- 選單 ----------

  open() {
    const g = this.game;
    if (!this.available) {
      g.hud.showToast('網購只有在信義區可以用', 2200);
      return false;
    }
    if (g._busy || g.mode === 'flying') return false;
    g.shops.openCustom('GO 購物（送到家）', () => this._top());
    return true;
  }

  _top() {
    const shops = this.game.shops;
    const sub = (build) => () => shops._sub(build);
    const orders = this.parcels.length + this.couriers.filter((c) => c.kind === 'car').length;
    return [
      { label: '外送美食', detail: `便當、牛肉麵、咖啡…送到家門口（每箱運費 ${formatMoney(DELIVERY_FEE)}）`, note: '', action: sub(() => this._foodItems()) },
      { label: '生活用品、3C、飾品', detail: '用品、耳機、手錶、玩具…裝箱送到家門口', note: '', action: sub(() => this._goodsItems()) },
      { label: '武器、子彈', detail: '刀、球棒、手槍、衝鋒槍、子彈，裝箱送到家門口', note: '', action: sub(() => this._weaponItems()) },
      { label: '汽車', detail: `選車款和顏色，司機開到家門口（運費 ${formatMoney(CAR_FEE)}）`, note: '', action: sub(() => this._carItems(DEALER_TYPES)) },
      { label: '機車', detail: `外送員騎到家門口（運費 ${formatMoney(CAR_FEE)}）`, note: '', action: sub(() => this._carItems(SCOOTER_TYPES)) },
      { label: '房子', detail: '直接過戶，地圖上多一個「家」', note: '', action: sub(() => this._houseItems()) },
      { label: '我的訂單', detail: orders ? '外送員在哪裡、箱子到了沒' : '目前沒有訂單', note: orders ? `${orders} 筆` : '', action: sub(() => this._orderItems()) },
    ];
  }

  /** 付錢、裝箱：還在備貨的箱子就裝進去，不然開一個新箱子 */
  _order(item, price, label) {
    const g = this.game;
    const shops = g.shops;
    const home = g._home;
    if (!home) {
      shops._fail('你還沒有家，不能送貨');
      return 'keep';
    }
    let box = this.parcels.find((p) => p.state === 'prep' && p.home === home.id);
    const fee = box ? 0 : DELIVERY_FEE;
    if (!shops._pay(price + fee, label)) return 'keep';
    if (!box) {
      box = { id: parcelId(), home: home.id, state: 'prep', wait: PREP_TIME, items: [] };
      this.parcels.push(box);
    }
    const same = box.items.find((it) => it.kind === item.kind && it.name === item.name && it.id === item.id);
    if (same) same.count = (same.count ?? 1) + (item.count ?? 1);
    else box.items.push({ count: 1, ...item });
    g.life.save.markDirty();
    shops._done(`下單了：${label}${fee ? `（運費 ${formatMoney(fee)}）` : '（和剛剛的一起裝箱）'}。${Math.ceil(box.wait)} 秒後外送員出發`);
    return 'keep';
  }

  _foodItems() {
    return DELIVERY_FOOD.map((food) => ({
      label: food.label,
      detail: `${food.from}・生命值 +${food.heal}`,
      price: food.price,
      action: () => this._order({ kind: 'food', name: food.label }, food.price, food.label),
    }));
  }

  _goodsItems() {
    return GOODS_LIST.map((goods) => ({
      label: goods.label,
      detail: goods.detail ?? '',
      price: goods.price,
      action: () => this._order({ kind: 'goods', name: goods.label }, goods.price, goods.label),
    }));
  }

  /** 已經買了、或已經在箱子裡的武器 */
  _hasWeapon(id) {
    if (this.game.weapons?.owns(id)) return true;
    return this.parcels.some((p) => p.items.some((it) => it.kind === 'weapon' && it.id === id));
  }

  _weaponItems() {
    const items = [];
    for (const def of WEAPONS) {
      if (!this._hasWeapon(def.id)) {
        items.push({
          label: def.name,
          detail: `${def.detail}${def.kind === 'gun' ? `（附 ${def.start} 發子彈）` : ''}`,
          price: def.price,
          action: () => this._order({ kind: 'weapon', id: def.id, name: def.name }, def.price, def.name),
        });
      } else if (def.kind === 'gun') {
        items.push({
          label: `${def.short}子彈 ${def.ammo.count} 發`,
          detail: this.game.weapons?.owns(def.id) ? '' : `${def.name}已經在箱子裡了`,
          price: def.ammo.price,
          action: () => this._order({ kind: 'ammo', id: def.id, name: `${def.short}子彈 ${def.ammo.count} 發`, rounds: def.ammo.count }, def.ammo.price, `${def.short}子彈`),
        });
      } else {
        items.push({ label: def.name, detail: this.game.weapons?.owns(def.id) ? '你已經有了' : '已經在箱子裡了', note: '', disabled: true });
      }
    }
    return items;
  }

  _carItems(types) {
    const shops = this.game.shops;
    const garage = this.game.garage;
    return types.map((type) => {
      const model = CAR_MODELS[type];
      return {
        label: `${model.name}（${CAR_TYPES[type].label}）`,
        detail: `${model.note}，極速約 ${garage.topSpeed(type)} km/h`,
        price: model.price + CAR_FEE,
        action: () =>
          shops._sub(() =>
            PAINTS.map((paint) => ({
              label: `${paint.name}${model.name}`,
              detail: '送到家門口附近的路邊',
              price: model.price + CAR_FEE,
              action: () => this._buyCar(type, paint),
            })),
          ),
      };
    });
  }

  _buyCar(type, paint) {
    const g = this.game;
    const { shops, garage } = g;
    const home = g._home;
    const model = CAR_MODELS[type];
    if (!home) {
      shops._fail('你還沒有家，不能送車');
      return 'keep';
    }
    const total = model.price + CAR_FEE;
    if (g.life.spendable < total) {
      shops._pay(total, model.name); // 顯示「錢不夠」
      return 'keep';
    }
    if (!g._readyAt(home)) {
      shops._fail('你家在信義區外面，那裡的地圖還沒載入，靠近家的時候再買'); // [北台灣]
      return 'keep';
    }
    const spot = g._doorSpot(home);
    const { plan, reason } = garage.prepare(type, spot.x, spot.z);
    if (!plan) {
      shops._fail(reason.replace('門口附近', '你家附近'));
      return 'keep';
    }
    if (!shops._pay(total, model.name)) return 'keep';
    const car = plan.car;
    const from = { x: car.position.x, z: car.position.z, yaw: car.yaw };
    const entry = garage.deliver(plan, paint, model.price); // 記進存檔（就算等一下關掉遊戲，車子也是你的）
    g.life.addStat('cars');
    const courier = this._startCourier({ kind: 'car', car, from, to: plan.spot, entry, speed: CAR_TYPES[type].kind === 'scooter' ? RIDE_SPEED : DRIVE_SPEED });
    g.audio?.chime('success');
    if (courier) shops._done(`買了${entry.name}！${CAR_TYPES[type].kind === 'scooter' ? '外送員' : '司機'}正在${CAR_TYPES[type].kind === 'scooter' ? '騎' : '開'}到你家（${Math.round(courier.length)} 公尺，按「我的訂單」看進度）`);
    else shops._done(`買了${entry.name}，已經停在你家門口附近的路邊（小地圖上的藍色「車」）`);
    return 'keep';
  }

  _houseItems() {
    const g = this.game;
    const p = g._worldPosition();
    const near = [...(g.world.doors ?? []), ...(g.world.region?.doors?.loaded('home') ?? [])]; // [北台灣] 加上玩家附近、信義區外面的房子
    const doors = [...new Set(near)].filter((d) => d.use === 'home' && d.price > 0 && !g.life.ownsHome(d.id));
    doors.sort((a, b) => Math.hypot(a.ax - p.x, a.az - p.z) - Math.hypot(b.ax - p.x, b.az - p.z));
    const list = doors.slice(0, HOUSE_LIST);
    if (!list.length) return [{ label: '附近沒有房子在賣', detail: '', note: '', disabled: true }];
    return list.map((door) => ({
      label: door.address || '公寓',
      detail: `${door.levels ?? 1} 層樓・離你 ${Math.round(Math.hypot(door.ax - p.x, door.az - p.z))} 公尺`,
      price: door.price,
      action: () =>
        g.shops._sub(() => [
          {
            label: `確定買下 ${door.address || '這間房子'}`,
            detail: '地圖上會多一個「家」；原本的家還是你的，主要的家不會換',
            price: door.price,
            action: () => this._buyHouse(door),
          },
          {
            label: '先導航過去看看',
            detail: '',
            note: '',
            action: () => {
              g.navigation?.setTarget({ x: door.ax, z: door.az, name: door.address || '房子' });
              g.shops._done('開始導航（小地圖上的路線）');
              return 'keep';
            },
          },
        ]),
    }));
  }

  _buyHouse(door) {
    const g = this.game;
    if (!g.shops._pay(door.price, '買房子')) return 'keep';
    g.life.addHome(door.id, door.price, door);
    g.life.addStat('homes');
    g._refreshHomeMarkers();
    g.save.flush();
    g.shops._top();
    g.shops._done(`買下了 ${door.address || '房子'}！地圖上多了一個「家」（要搬進去：我的東西 → 我的房子）`);
    return 'keep';
  }

  _orderItems() {
    const g = this.game;
    const items = [];
    for (const c of this.couriers) {
      if (c.kind !== 'car') continue;
      const left = Math.max(0, Math.round(c.length - c.s));
      items.push({ label: c.entry.name, detail: c.phase === 'drive' ? `正在送過來，還有 ${left} 公尺` : '快到了', note: '配送中', action: () => this._watch(c) });
    }
    for (const box of this.parcels) {
      const names = box.items.map((it) => `${it.name}${it.count > 1 ? ` ×${it.count}` : ''}`).join('、');
      const courier = this.couriers.find((c) => c.box === box);
      let status = '';
      if (box.state === 'prep') status = `備貨中，${Math.ceil(box.wait)} 秒後出發`;
      else if (box.state === 'shipping') status = courier && courier.phase === 'drive' ? `外送員騎車中，還有 ${Math.max(0, Math.round(courier.length - courier.s))} 公尺` : '外送員快到了';
      else status = '放在家門口了，走過去就會拆箱';
      items.push({
        label: names || '箱子',
        detail: status,
        note: box.state === 'arrived' ? '已送達' : '配送中',
        action: () => {
          const door = (g.world.doors ?? []).find((d) => d.id === box.home);
          if (door) {
            g.navigation?.setTarget({ x: door.ax, z: door.az, name: '包裹（家門口）' });
            g.shops._done('開始導航回家拿包裹');
          }
          return 'keep';
        },
      });
    }
    if (!items.length) items.push({ label: '目前沒有訂單', detail: '', note: '', disabled: true });
    return items;
  }

  /** 我的訂單：點車子＝導航到車子現在的位置 */
  _watch(courier) {
    const car = courier.car;
    this.game.navigation?.setTarget({ x: car.position.x, z: car.position.z, name: courier.entry.name });
    this.game.shops._done('導航到車子現在的位置');
    return 'keep';
  }

  // ---------- 外送員 ----------

  /** 照路線開到 to：回傳外送員；找不到路回傳 null（呼叫的人直接處理） */
  _startCourier({ kind, car, from, to, entry = null, box = null, speed }) {
    const g = this.game;
    const { region } = g.world;
    if (region?.ready && !(region.inCore(from.x, from.z) && region.inCore(to.x, to.z))) return null; // [北台灣] 外送員的路線只有信義區：外面的家直接送到
    const route = g.navigation._router.route(from.x, from.z, to.x, to.z, true, { x: -Math.sin(from.yaw), z: -Math.cos(from.yaw) });
    if (!route || route.length < 2) return null;
    const path = this._offsetPath(route, CAR_TYPES[car.type]?.kind === 'scooter' ? 1.3 : 1.9);
    path.push([to.x, to.z]);
    const courier = { kind, car, entry, box, to, from, speed, v: 0, s: 0, blocked: 0, phase: 'drive', yaw: from.yaw, ...this._measure(path) };
    if (courier.length < 12) return null;
    car.driven = true;
    car.noRider = false;
    car.lost = false;
    if (car.inst?.rider) g.vehicles.setRiderColors(car, COURIER_LOOK.jacket, COURIER_HELMET);
    this.couriers.push(courier);
    return courier;
  }

  /** 路線（道路中心線）往右偏一點：靠右騎、開（窄巷不偏） */
  _offsetPath(route, wish) {
    const router = this.game.navigation._router;
    const out = [];
    for (let i = 0; i < route.length; i++) {
      const [x, z] = route[i];
      const a = route[Math.max(0, i - 1)];
      const b = route[Math.min(route.length - 1, i + 1)];
      let tx = b[0] - a[0];
      let tz = b[1] - a[1];
      const len = Math.hypot(tx, tz) || 1;
      tx /= len;
      tz /= len;
      let off = 0;
      if (i > 0 && i < route.length - 1) {
        const hit = router.nearest(x, z, 15);
        const half = hit?.edge?.half ?? 3;
        off = clamp(Math.min(wish, half - 1.1), 0, wish);
      }
      // 右邊：(-tz, tx)（和 Garage._findCurb 一樣）
      out.push([x - tz * off, z + tx * off]);
    }
    return out;
  }

  _measure(path) {
    const cum = [0];
    for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
    return { path, cum, length: cum[cum.length - 1] };
  }

  /** 路線上第 s 公尺的位置和方向 */
  _at(c, s) {
    const { path, cum } = c;
    let i = c._seg ?? 0;
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    while (i > 0 && cum[i] > s) i--;
    c._seg = i;
    const seg = cum[i + 1] - cum[i] || 1;
    const t = clamp((s - cum[i]) / seg, 0, 1);
    const [ax, az] = path[i];
    const [bx, bz] = path[i + 1];
    return { x: ax + (bx - ax) * t, z: az + (bz - az) * t, dx: (bx - ax) / seg, dz: (bz - az) / seg };
  }

  /** 前面 distance 公尺內最急的轉彎（弧度） */
  _turnAhead(c, distance) {
    const { path, cum } = c;
    let i = c._seg ?? 0;
    let worst = 0;
    for (let k = i + 1; k < path.length - 1 && cum[k] < c.s + distance; k++) {
      const ax = path[k][0] - path[k - 1][0];
      const az = path[k][1] - path[k - 1][1];
      const bx = path[k + 1][0] - path[k][0];
      const bz = path[k + 1][1] - path[k][1];
      const la = Math.hypot(ax, az);
      const lb = Math.hypot(bx, bz);
      if (la < 0.3 || lb < 0.3) continue;
      const angle = Math.acos(clamp((ax * bx + az * bz) / (la * lb), -1, 1));
      if (angle > worst) worst = angle;
    }
    return worst;
  }

  /** 前面有車或有人擋路 */
  _blockedAhead(c, x, z, fx, fz) {
    const g = this.game;
    const reach = LOOK_AHEAD + c.v * 0.6;
    const half = c.car.halfLength;
    for (const other of g.vehicles.query(x - reach - 3, z - reach - 3, x + reach + 3, z + reach + 3, this._near)) {
      if (other === c.car) continue;
      const dx = other.position.x - x;
      const dz = other.position.z - z;
      const ahead = dx * fx + dz * fz;
      const side = Math.abs(dx * -fz + dz * fx);
      if (ahead > half && ahead < reach + half && side < c.car.halfWidth + other.halfWidth + 0.3) return true;
    }
    if (!g.interiors?.active && g.mode === 'onFoot') {
      const p = g.player.position;
      const dx = p.x - x;
      const dz = p.z - z;
      const ahead = dx * fx + dz * fz;
      if (ahead > 0 && ahead < reach && Math.abs(dx * -fz + dz * fx) < c.car.halfWidth + 0.8) return true;
    }
    return false;
  }

  _drive(c, dt) {
    const g = this.game;
    const car = c.car;
    if (g.vehicle === car) {
      // 玩家把車搶走了：外送員下車
      this._finishDrive(c, true);
      return;
    }
    const here = this._at(c, c.s);
    const fx = here.dx;
    const fz = here.dz;
    const turn = this._turnAhead(c, Math.max(6, c.v * 2));
    let target = c.speed * (1 - clamp(turn / 1.6, 0, 1)) + CORNER_SPEED * clamp(turn / 1.6, 0, 1);
    const left = c.length - c.s;
    target = Math.min(target, Math.max(1.2, Math.sqrt(2 * 2.2 * left)));
    if (this._blockedAhead(c, here.x, here.z, fx, fz)) {
      c.blocked += dt;
      if (c.blocked < BLOCK_PATIENCE) target = 0;
    } else c.blocked = Math.max(0, c.blocked - dt * 2);
    const accel = target > c.v ? 3 : 6;
    c.v += clamp(target - c.v, -accel * dt, accel * dt);
    c.s = Math.min(c.length, c.s + c.v * dt);
    const p = this._at(c, c.s);
    const wantYaw = Math.atan2(-p.dx, -p.dz);
    let d = wantYaw - c.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    c.yaw += d * clamp(dt * 8, 0, 1);
    const y = g.world.groundHeightAt(p.x, p.z);
    car.place(p.x, y, p.z, c.yaw);
    car.vx = car.fx * c.v;
    car.vz = car.fz * c.v;
    car.steer = clamp(d * 2, -0.5, 0.5);
    car.driven = true;
    Object.assign(car.controls, { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: c.v < 0.5 });
    car.followGround(g.vehicles.heightAt, 0, true);
    car.wake();
    g.vehicles.refresh(car);
    if (c.s >= c.length - 0.05) this._finishDrive(c, false);
  }

  /** 開到了（或被玩家搶走） */
  _finishDrive(c, taken) {
    const g = this.game;
    const car = c.car;
    c.phase = 'done';
    if (taken) {
      g.hud.showToast(c.kind === 'car' ? '你直接把車開走了' : '外送員的機車被你騎走了…箱子先放在你家門口', 3200);
      if (c.box) this._arrive(c.box);
      if (c.kind !== 'car') car.pool = 'parked';
      this._drop(c);
      return;
    }
    if (c.kind === 'car') {
      // 停好、熄火；司機下車走掉
      const spot = g.garage._fits(c.to, car) ? c.to : g.garage._findCurb(c.to.x, c.to.z, car) ?? c.to;
      g.garage._park(car, spot);
      this._walkAway(c, spot);
      g.hud.showToast(`你的${c.entry.name}送到了，停在家門口附近的路邊（藍色「車」）`, 4200);
      g.audio?.chime('checkpoint');
      this._drop(c);
      return;
    }
    if (c.kind === 'parcel') {
      // 機車停在路邊，外送員下車拿箱子走到門口
      g.garage._park(car, { x: car.position.x, z: car.position.z, yaw: car.yaw });
      car.driven = false;
      g.vehicles.refresh(car);
      c.phase = 'walk';
      this._walkBox(c);
      return;
    }
    if (c.kind === 'return') {
      // 外送員騎回去了：機車停回原本的地方，變回一般的路邊停車
      g.garage._park(car, { x: c.to.x, z: c.to.z, yaw: c.to.yaw });
      car.pool = 'parked';
      this._drop(c);
    }
  }

  _drop(c) {
    const i = this.couriers.indexOf(c);
    if (i >= 0) this.couriers.splice(i, 1);
  }

  _walker() {
    if (!this._person) {
      this._person = new Passenger(this.game.scene);
      this._person.model.setColors(COURIER_LOOK);
      this._person.colors = COURIER_LOOK;
      const box = this._boxMesh();
      box.position.set(0, 1.0, -0.35);
      box.scale.setScalar(0.85);
      this._person.model.root.add(box);
      this._carried = box;
    }
    return this._person;
  }

  /** 司機下車走掉（走 8 公尺就消失） */
  _walkAway(c, spot) {
    const person = this._walker();
    if (person.visible) return; // 另一位外送員正在走：這位就不畫了
    this._carried.visible = false;
    const g = this.game;
    const s = Math.sin(spot.yaw);
    const k = Math.cos(spot.yaw);
    const x = spot.x + k * 1.6;
    const z = spot.z - s * 1.6;
    person.walkTo(x - s * 8, z - k * 8, 8, null, { x, y: g.world.groundHeightAt(x, z), z });
  }

  /** 外送員拿著箱子走到門口，放下，走回機車騎走 */
  _walkBox(c) {
    const g = this.game;
    const door = (g.world.doors ?? []).find((d) => d.id === c.box.home);
    const car = c.car;
    const person = this._walker();
    const finish = () => {
      this._arrive(c.box);
      this._rideBack(c);
    };
    if (!door || person.visible) {
      finish();
      return;
    }
    const spot = this._boxSpot(door);
    const startX = car.position.x + car.rx * 0.9;
    const startZ = car.position.z + car.rz * 0.9;
    this._carried.visible = true;
    c.walking = true;
    person.walkTo(spot.x + door.nx * 0.6, spot.z + door.nz * 0.6, WALK_TIME, () => {
      this._carried.visible = false;
      this._arrive(c.box);
      // 走回機車
      person.walkTo(startX, startZ, WALK_TIME, () => {
        c.walking = false;
        this._rideBack(c);
      });
    }, { x: startX, y: g.world.groundHeightAt(startX, startZ), z: startZ });
  }

  /** 騎回原本拿機車的地方 */
  _rideBack(c) {
    c.car.pool = 'courier';
    const back = this._startCourier({ kind: 'return', car: c.car, from: { x: c.car.position.x, z: c.car.position.z, yaw: c.car.yaw }, to: c.from, speed: RIDE_SPEED });
    if (!back) {
      this.game.garage._park(c.car, { x: c.from.x, z: c.from.z, yaw: c.from.yaw });
      c.car.pool = 'parked';
    }
    this._drop(c);
  }

  /** 備貨好了：找一台路邊的機車，外送員騎過去 */
  _dispatch(box) {
    const g = this.game;
    const door = (g.world.doors ?? []).find((d) => d.id === box.home);
    box.state = 'shipping';
    g.life.save.markDirty();
    if (!door) {
      this._arrive(box);
      return;
    }
    const target = g._doorSpot(door);
    const scooter = this._pickScooter(target);
    const spot = scooter && g.garage._findCurb(target.x, target.z, scooter);
    const courier = spot && this._startCourier({ kind: 'parcel', car: scooter, from: { x: scooter.position.x, z: scooter.position.z, yaw: scooter.yaw }, to: spot, box, speed: RIDE_SPEED });
    if (!courier) {
      // 附近沒有機車可以騎、或找不到路：直接送到
      this._arrive(box);
      return;
    }
    scooter.pool = 'courier';
    g.hud.showToast(`外送員出發了，騎機車送到你家（約 ${Math.round(courier.length)} 公尺）`, 3200);
  }

  /** 路邊停的機車：離家不太遠、離玩家夠遠（看不到被騎走） */
  _pickScooter(target) {
    const g = this.game;
    const p = g._worldPosition();
    let best = null;
    let bestScore = Infinity;
    for (const car of g.vehicles.cars) {
      if (car.type !== 'scooter' || car.custom || car.pool !== 'parked' || car === g.vehicle || car.driven) continue;
      if (g.garage.owns(car)) continue;
      const fromPlayer = Math.hypot(car.position.x - p.x, car.position.z - p.z);
      const fromHome = Math.hypot(car.position.x - target.x, car.position.z - target.z);
      if (fromHome > STOCK_MAX) continue;
      const score = Math.abs(fromHome - 350) + (fromPlayer < STOCK_MIN ? 5000 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = car;
      }
    }
    return best;
  }

  // ---------- 箱子 ----------

  _boxMesh() {
    if (!this._boxParts) {
      this._boxParts = {
        body: new BoxGeometry(0.55, 0.4, 0.45),
        tape: new BoxGeometry(0.1, 0.405, 0.455),
        cardboard: new MeshStandardMaterial({ color: '#b8875a', roughness: 0.9 }),
        tapeMat: new MeshStandardMaterial({ color: '#2fb36b', roughness: 0.6 }),
      };
    }
    const { body, tape, cardboard, tapeMat } = this._boxParts;
    const group = new Group();
    const m = new Mesh(body, cardboard);
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
    group.add(new Mesh(tape, tapeMat));
    return group;
  }

  /** 箱子放在門口旁邊一點（不擋門） */
  _boxSpot(door) {
    const g = this.game;
    const x = door.ax + door.nx * 1.0 + (door.tx ?? 0) * 0.9;
    const z = door.az + door.nz * 1.0 + (door.tz ?? 0) * 0.9;
    const y = g._readyAt(door) ? g.world.collision.topAt(x, z, door.y + 0.6, g.world.groundHeightAt(x, z)) : door.y; // [北台灣] 那裡的地圖還沒載入：用門口的高度
    return { x, y, z };
  }

  /** 箱子送到門口 */
  _arrive(box) {
    if (box.state === 'arrived' && this.boxes.has(box.id)) return;
    const g = this.game;
    box.state = 'arrived';
    g.life.save.markDirty();
    this._placeBox(box);
    if (this._loaded) {
      g.hud.showToast('包裹送到你家門口了！走到箱子旁邊就會拆箱', 4200);
      g.audio?.chime('checkpoint');
    }
  }

  _placeBox(box) {
    if (this.boxes.has(box.id)) return;
    const g = this.game;
    const door = (g.world.doors ?? []).find((d) => d.id === box.home);
    if (!door) return;
    const spot = this._boxSpot(door);
    // 同一個門口有好幾箱：疊起來
    const stack = [...this.boxes.values()].filter((m) => m.userData.home === box.home).length;
    const mesh = this._boxMesh();
    mesh.position.set(spot.x, spot.y + 0.2 + stack * 0.4, spot.z);
    mesh.rotation.y = Math.atan2(door.nx, door.nz) + stack * 0.3;
    mesh.userData.home = box.home;
    mesh.userData.x = spot.x;
    mesh.userData.z = spot.z;
    g.scene.add(mesh);
    this.boxes.set(box.id, mesh);
  }

  /** 拆箱：東西給玩家 */
  _open(box) {
    const g = this.game;
    const got = [];
    for (const it of box.items) {
      const count = it.count ?? 1;
      if (it.kind === 'food') g.life.addItem(`外送・${it.name}`, count);
      else if (it.kind === 'goods') {
        g.life.addItem(it.name, count);
        g.belongings?.bought(it.name);
      } else if (it.kind === 'weapon') g.weapons?.grant(it.id);
      else if (it.kind === 'ammo') g.weapons?.addAmmo(it.id, (it.rounds ?? 0) * count);
      got.push(`${it.name}${count > 1 ? ` ×${count}` : ''}`);
    }
    const mesh = this.boxes.get(box.id);
    if (mesh) g.scene.remove(mesh);
    this.boxes.delete(box.id);
    const list = this.parcels;
    list.splice(list.indexOf(box), 1);
    g.life.save.markDirty();
    const weapon = box.items.some((it) => it.kind === 'weapon');
    g.hud.showToast(`拆開包裹：${got.join('、')}。${weapon ? '武器按 Q 拿出來；' : ''}吃的、用品在「我的東西」（B）`, 5200);
    g.audio?.chime('success');
  }

  // ---------- 每格畫面 ----------

  update(dt) {
    if (!this.available) return;
    const g = this.game;
    if (!this._loaded) {
      // 上次關遊戲時還在路上的箱子：直接當作送到了
      for (const box of this.parcels) {
        if (box.state !== 'prep') this._arrive(box);
      }
      this._loaded = true;
    }
    for (const box of this.parcels) {
      if (box.state !== 'prep') continue;
      box.wait -= dt;
      if (box.wait <= 0) this._dispatch(box);
    }
    for (const c of [...this.couriers]) if (c.phase === 'drive') this._drive(c, dt);
    if (this._person?.visible) this._person.update(dt, (x, z) => g.world.groundHeightAt(x, z));
    // 走到箱子旁邊：拆箱
    if (this.boxes.size && !g.interiors?.active && g.mode === 'onFoot') {
      const p = g.player.position;
      for (const box of [...this.parcels]) {
        const mesh = this.boxes.get(box.id);
        if (!mesh || box.state !== 'arrived') continue;
        if (Math.hypot(mesh.userData.x - p.x, mesh.userData.z - p.z) < BOX_PICKUP && Math.abs(mesh.position.y - p.y) < 2.5) this._open(box);
      }
    }
  }
}
