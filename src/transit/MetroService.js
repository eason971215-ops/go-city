import { BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial } from 'three';
import { createRandom } from '../utils/random.js';
import { stationLines } from './MetroLines.js';
import { STATION, TRAIN, rider } from './MetroInteriors.js';
import { APPROACH, DWELL, LEAVE, RUN, departures, fareBetween, platformTrain, posOf, stopsOf, towards, trainState } from './MetroTimetable.js';
import { Crowd } from './Crowd.js';

/**
 * [捷運逼卡] 捷運站裡、車廂裡會動的東西和規則（TransitSystem 每格畫面呼叫 update）。
 *
 * 付錢（和台北捷運一樣）：
 * - 走過閘門進站：自動「逼」一聲，記下從哪一站進來，不扣錢（現金＋存款至少要有最低車資 $20 才能進）。
 * - 走過閘門出站：照進站、出站兩個站之間最少坐幾站（可以轉乘）扣錢；同一站進出扣最低車資。
 *
 * 列車（照 MetroTimetable 的時刻表，不是為你開的車）：
 * - 月台兩邊：右邊（+x）往 ends[1]、左邊（−x）往 ends[0]。列車滑進月台、停好、車門和月台門一起打開，停 DWELL 秒再開走。
 * - 車門開著的時候，在月台門前按 E 上車；車上每一站都開門，在右邊的車門按 E 下車（在哪一站下車都可以）。
 * - 月台上等車的人、下車走向閘門的人；車廂裡到站有人下車、有人上車找位子坐。
 * - 車上按 E（不在車門旁）：快轉到下一站（只有單人遊戲可以，之後多人連線要拿掉）。
 */

const GATE_FREEZE = 0.55; // 逼卡時停一下（秒）
const TAP_SHOW = 1.8; // 逼卡畫面留多久
const MIN_FARE = 20;
const GAPS = [-2.875, -1.425, 0.025, 1.475, 2.925]; // 閘門之間的通道
const TOP_SPEED = 22;
const LIGHT_GAP = 7;
const TRAIN_LEN = 23.7;
const STOP_C = -21.75; // 列車停好時的中心
const VIS = [-33.95, -9.95]; // 月台上看得到列車的範圍

const _box = new BoxGeometry(1, 1, 1);

export class MetroService {
  constructor(transit) {
    this.transit = transit;
    this.game = transit.game;
    this.clock = 0; // 大家共用的時間（之後多人連線換成伺服器的時間）
    this.card = null; // 逼卡進站：{ name（站名）, line }
    this.gate = null; // 正在逼卡：{ t, freeze }
    this.ride = null; // 在車上：{ line, dir, k, skew, door, station }
    this.rand = createRandom(77031);
    this._room = null;
    this._scene = null; // 這個房間的動態物件
    this._paid = false; // 現在在閘門裡面（付費區）
  }

  get tapping() {
    return Boolean(this.gate && this.gate.t < this.gate.freeze + 0.4);
  }

  /** 列車現在的時間（車上快轉會比大家的時間快一點） */
  trainTime() {
    return this.clock + (this.ride?.skew ?? 0);
  }

  // ---------- 每格畫面 ----------

  update(dt) {
    this.clock += dt;
    const game = this.game;
    const interiors = game.interiors;
    const door = interiors.active ? interiors.door : null;
    const room = door?.mrt ? interiors.room : null;
    if (room !== this._room) this._setup(room, door, interiors.variant);
    if (this.gate) this._updateGate(dt);
    if (!room) {
      if (this.ride && !interiors.active) this.ride = null;
      return null;
    }
    this._scene.crowd.update(dt);
    if (interiors.variant === 'train') return this._updateTrain(dt);
    return this._updateStation(dt, door);
  }

  _setup(room, door, variant) {
    this._teardown();
    this._room = room;
    if (!room) return;
    const scene = this.game.interiors.scene;
    const group = new Group();
    group.name = 'MetroDynamic';
    scene.add(group);
    this._scene = { group, crowd: new Crowd(this.rand), materials: [], parts: {} };
    if (variant === 'train') this._setupTrain(door);
    else this._setupStation(door, variant);
  }

  _teardown() {
    const s = this._scene;
    if (!s) return;
    s.crowd.clear();
    s.group.parent?.remove(s.group);
    for (const m of s.materials) m.dispose();
    this._scene = null;
  }

  _mat(color, extra = {}) {
    const m = new MeshStandardMaterial({ color, roughness: 0.6, ...extra });
    this._scene.materials.push(m);
    return m;
  }

  _mesh(material, parent) {
    const mesh = new Mesh(_box, material);
    (parent ?? this._scene.group).add(mesh);
    return mesh;
  }

  // ---------- 車站：閘門、月台上的列車、等車的人 ----------

  _setupStation(door, variant) {
    const station = door.mrt;
    const line = station.line;
    const s = this._scene;
    s.kind = 'station';
    s.station = station;
    s.trains = {};
    s.psd = {};
    s.waiting = { 1: [], [-1]: [] };
    s.spawn = 2;
    s.lastPhase = {};
    const glass = this._mat('#a7c0cc', { metalness: 0.3, roughness: 0.08, transparent: true, opacity: 0.42, depthWrite: false });
    for (const side of [1, -1]) {
      s.trains[side] = this._trainMesh(line.color, side);
      s.psd[side] = STATION.BAYS.map((zc) => {
        const a = this._mesh(glass);
        const b = this._mesh(glass);
        a.renderOrder = b.renderOrder = 2;
        a.scale.set(0.05, 2.15, 1.78);
        b.scale.set(0.05, 2.15, 1.78);
        a.position.set(side * STATION.PSD, 1.1, zc - 0.95);
        b.position.set(side * STATION.PSD, 1.1, zc + 0.95);
        return { a, b, zc };
      });
      // 一開始月台上就有幾個人在等車
      const pos = posOf(station, side);
      if (pos < line.list.length - 1) for (let i = this.rand.int(1, 3); i > 0; i--) this._addWaiting(side, true);
    }
    // 從哪裡來：從地面走進來的在大廳（付費區外面），下車、轉乘的已經在月台上
    this._paid = variant === 'arrive' || variant === 'transfer';
    if (this._paid && !this.card) this.card = { name: station.name, line }; // （照理不會發生：沒逼卡就在月台上）
  }

  /** 月台上的列車：車身、窗、車門（兩片會滑開）、門後面暗的車廂 */
  _trainMesh(color, side) {
    const parts = [];
    const add = (material, a, b, x0, x1, y0, y1) => {
      const mesh = this._mesh(material);
      parts.push({ mesh, a, b, x: side * (x0 + x1) / 2, w: Math.abs(x1 - x0), y: (y0 + y1) / 2, h: y1 - y0 });
      return parts[parts.length - 1];
    };
    const body = this._mat('#dfe3e7', { metalness: 0.4, roughness: 0.35 });
    const band = this._mat(color);
    const dark = this._mat('#1d2730', { roughness: 0.2 });
    const inner = this._mat('#3c444c');
    const doorMat = this._mat('#b9c0c6', { metalness: 0.4, roughness: 0.3 });
    const half = TRAIN_LEN / 2;
    add(body, -half, half, 4.5, 7.6, 0.15, 3.6);
    add(band, -half, half, 4.48, 4.5, 0.9, 1.1);
    add(dark, -half + 0.3, half - 0.3, 4.47, 4.49, 3.2, 3.35); // 車頂的線
    const doorZ = STATION.BAYS.map((z) => z - STOP_C);
    let from = -half + 0.5;
    for (const dz of doorZ) {
      for (let z = from; z < dz - 1.1; z += 1.9) add(dark, z, Math.min(z + 1.5, dz - 1.0), 4.46, 4.48, 1.35, 2.35);
      from = dz + 1.0;
    }
    for (let z = from; z < half - 0.6; z += 1.9) add(dark, z, Math.min(z + 1.5, half - 0.5), 4.46, 4.48, 1.35, 2.35);
    const doors = doorZ.map((dz) => ({
      dz,
      gap: add(inner, dz - 0.65, dz + 0.65, 4.46, 4.47, 0.2, 2.1),
      l: add(doorMat, dz - 0.66, dz, 4.44, 4.46, 0.2, 2.1),
      r: add(doorMat, dz, dz + 0.66, 4.44, 4.46, 0.2, 2.1),
    }));
    return { parts, doors, side };
  }

  /** 把列車擺到中心 c、車門開 open（0～1）；看不到的部分藏起來（月台兩頭是隧道） */
  _layoutTrain(train, c, open) {
    for (const door of train.doors) {
      door.l.a = door.dz - 0.66 - open * 0.62;
      door.l.b = door.dz - open * 0.62;
      door.r.a = door.dz + open * 0.62;
      door.r.b = door.dz + 0.66 + open * 0.62;
      door.gap.on = open > 0.02;
    }
    for (const p of train.parts) {
      if (c === null) {
        p.mesh.visible = false;
        continue;
      }
      const z0 = Math.max(VIS[0], c + p.a);
      const z1 = Math.min(VIS[1], c + p.b);
      const visible = z1 - z0 > 0.01 && p.on !== false;
      p.mesh.visible = visible;
      if (!visible) continue;
      p.mesh.position.set(p.x, p.y, (z0 + z1) / 2);
      p.mesh.scale.set(p.w, p.h, z1 - z0);
    }
  }

  _updateStation(dt, door) {
    const s = this._scene;
    const station = door.mrt;
    const line = station.line;
    const T = this.clock;
    const game = this.game;
    this._checkGates(game.player.position);
    // 兩邊的列車
    const status = {};
    for (const side of [1, -1]) {
      const dir = side;
      const pos = posOf(station, dir);
      const train = s.trains[side];
      const info = platformTrain(line, dir, pos, T);
      status[side] = info;
      const travel = side > 0 ? -1 : 1; // 右邊的車往 −z 開
      let c = null;
      let open = 0;
      if (info.phase === 'in') {
        const k = 1 - info.t / APPROACH;
        c = STOP_C - travel * 45 * k * k;
      } else if (info.phase === 'dwell') {
        c = STOP_C;
        open = Math.min(1, Math.max(0, (info.t - 1) / 1.5), Math.max(0, (info.left - 1.5) / 1.5));
      } else if (info.phase === 'out') {
        const k = info.t / LEAVE;
        c = STOP_C + travel * 45 * k * k;
      }
      this._layoutTrain(train, c, open);
      for (const bay of s.psd[side]) {
        bay.a.position.z = bay.zc - 0.95 - open * 0.85;
        bay.b.position.z = bay.zc + 0.95 + open * 0.85;
      }
      // 人：到站時先下後上
      const phaseKey = info.phase === 'dwell' ? `d${info.k}` : info.phase;
      if (phaseKey !== s.lastPhase[side]) {
        s.lastPhase[side] = phaseKey;
        if (info.phase === 'dwell') this._onDwell(side, pos === line.list.length - 1);
      }
      if (info.phase === 'dwell' && info.t > 4 && info.left > 3) this._boardWaiting(side);
    }
    // 慢慢有新的人走進來等車
    s.spawn -= dt;
    if (s.spawn <= 0) {
      s.spawn = this.rand.range(6, 13);
      const side = this.rand.chance(0.5) ? 1 : -1;
      if (posOf(station, side) < line.list.length - 1 && s.waiting[side].length < 5) this._addWaiting(side, false);
    }
    this._updateBoardLabels(status, station);
    return this._stationBoard(station);
  }

  /** 等車的人：站在車門旁邊（first：一開始就站好；不然從大廳走進來） */
  _addWaiting(side, first) {
    const s = this._scene;
    const zc = this.rand.pick(STATION.BAYS);
    const spot = { x: side * (STATION.PSD - this.rand.range(0.7, 1.4)), z: zc + this.rand.pick([-1, 1]) * this.rand.range(0.7, 1.3) };
    const yaw = side > 0 ? -Math.PI / 2 : Math.PI / 2; // 面向軌道
    if (first) {
      const w = s.crowd.add(s.group, spot.x, 0, spot.z, yaw, rider(this.rand));
      w.data = { zc };
      s.waiting[side].push(w);
      return;
    }
    const gx = this.rand.pick(GAPS);
    const w = s.crowd.add(s.group, gx + this.rand.range(-1, 1), 0, -2, Math.PI, rider(this.rand));
    w.data = { zc };
    w.walk([{ x: gx, z: -8.2 }, { x: gx, z: -10.2 }, { x: spot.x * 0.5, z: spot.z }, spot], {
      onDone: (walker) => walker.model.setFacing(yaw),
    });
    s.waiting[side].push(w);
  }

  /** 列車到站：下車的人從車門走出來、走向閘門 */
  _onDwell(side, terminal) {
    const s = this._scene;
    const n = terminal ? this.rand.int(3, 6) : this.rand.int(1, 4);
    for (let i = 0; i < n; i++) {
      const zc = this.rand.pick(STATION.BAYS);
      const gx = this.rand.pick(GAPS);
      const w = s.crowd.add(s.group, side * (STATION.PSD + 1.1), 0, zc + this.rand.range(-0.3, 0.3), side > 0 ? Math.PI / 2 : -Math.PI / 2, rider(this.rand));
      w.walk([{ x: side * (STATION.PSD - 1.3), z: zc }, { x: gx, z: -10.3 }, { x: gx, z: -8.0 }, { x: this.rand.range(-1, 1), z: -1.2 }], {
        delay: 1.6 + i * 0.5 + this.rand.range(0, 0.6),
        speed: this.rand.range(1.2, 1.6),
        onDone: (walker) => s.crowd.remove(walker),
      });
    }
  }

  /** 車門開著：等車的人走進車廂 */
  _boardWaiting(side) {
    const s = this._scene;
    const list = s.waiting[side];
    if (!list.length) return;
    for (const w of list.splice(0)) {
      if (w.path) continue;
      const zc = w.data?.zc ?? STATION.BAYS[2];
      w.walk([{ x: side * (STATION.PSD - 0.4), z: zc }, { x: side * (STATION.PSD + 1.2), z: zc }], {
        delay: this.rand.range(0, 1.5),
        onDone: (walker) => s.crowd.remove(walker),
      });
    }
  }

  /** 月台門前的提示：還沒進站 / 上車往哪裡 */
  _updateBoardLabels(status, station) {
    const game = this.game;
    const line = station.line;
    for (const st of game.interiors.stations) {
      if (st.action !== 'mrt' || typeof st.data !== 'object') continue;
      let label = st.label;
      if (st.data.kind === 'board') {
        const side = st.data.side;
        const info = status[side];
        const terminal = posOf(station, side) >= line.list.length - 1;
        if (terminal) label = `本站終點（往 ${towards(line, -side)} 請到對面月台）`;
        else if (info.phase === 'dwell' && info.left > 1.2) label = `上車（GO 捷運${line.name}・往 ${towards(line, side)}，${Math.ceil(info.left)} 秒後關門）`;
        else label = `往 ${towards(line, side)} 的列車 ${Math.max(1, Math.ceil(info.eta))} 秒後進站`;
      } else if (st.data.kind === 'transfer') {
        const others = stationLines(station).filter((s) => s !== station);
        label = `轉乘通道（換${others.map((s) => s.line.name).join('、')}）`;
      }
      if (label !== st.label) {
        st.label = label;
        if (game.interiors.nearest === st) game._prompt = null; // 讓提示重畫
      }
    }
  }

  _stationBoard(station) {
    const T = this.clock;
    const list = departures(station, T).filter((d) => d.here === station);
    const head = `GO 捷運${station.line.name}・${station.name}站`;
    const body = list.map((d) => (d.dwell ? `往 ${d.towards}：列車在站（${Math.ceil(d.left)} 秒後開）` : `往 ${d.towards}：${Math.ceil(d.eta)} 秒後進站`)).join('｜');
    const card = this.card ? `｜已逼卡（${this.card.name}站進站）` : '';
    return { text: `${head}\n${body || '本站終點'}${card}`, color: station.line.color };
  }

  // ---------- 閘門 ----------

  _checkGates(p) {
    const game = this.game;
    if (game.mode !== 'onFoot' || Math.abs(p.x) > STATION.GATE_HALF) {
      if (Math.abs(p.x) > STATION.GATE_HALF) this._paid = p.z < STATION.GATE_Z && this._paid;
      return;
    }
    const inside = p.z < STATION.GATE_Z;
    if (inside === this._paid) return;
    const station = this._scene.station;
    const life = game.life;
    const tap = this.transit.tap;
    if (inside) {
      // 進站：逼一聲，記下從哪一站進來
      if (life.spendable < MIN_FARE) {
        game.player.teleport({ x: p.x, y: p.y, z: STATION.GATE_Z + 0.9, yaw: game.player.yaw ?? 0, pitch: game.player.pitch ?? 0 });
        game.player.velocity.set(0, 0, 0);
        tap.show(MIN_FARE, 'GO 捷運');
        tap.fail(MIN_FARE, life);
        tap.title.textContent = '嗶嗶！餘額不足，不能進站';
        game.audio?.chime('fail');
        game.hud.showToast(`進站要有最低車資 $${MIN_FARE}：你的現金＋存款只有 $${life.spendable}`, 3200);
        this.gate = { t: 0, freeze: 0 };
        return;
      }
      this._paid = true;
      this.card = { name: station.name, line: station.line };
      tap.show(0, 'GO 捷運');
      tap.root.classList.remove('is-reading');
      tap.root.classList.add('is-ok');
      tap.title.textContent = `嗶！${station.name}站 進站`;
      tap.detail.textContent = '出站時才照坐的站數扣錢（先扣現金，不夠扣存款）';
      game.audio?.chime('success');
      this.gate = { t: 0, freeze: GATE_FREEZE };
      return;
    }
    // 出站：照坐了幾站扣錢
    this._paid = false;
    const from = this.card?.name ?? station.name;
    const fare = fareBetween(from, station.name);
    const cash = life.cash;
    tap.show(fare, 'GO 捷運');
    if (life.pay(fare)) {
      tap.success(fare, Math.min(cash, fare), life);
      tap.title.textContent = `嗶！出站 扣 $${fare}`;
      tap.detail.textContent = `${from === station.name ? '同一站進出' : `${from} → ${station.name}`}｜${tap.detail.textContent}`;
      game.audio?.chime('success');
      game.life.addStat?.('metroRides');
    } else {
      tap.fail(fare, life);
      tap.title.textContent = '餘額不足：站務員讓你先出站';
      game.audio?.chime('fail');
      game.hud.showToast(`車資 $${fare}，你的錢不夠，這次沒有扣錢`, 3000);
    }
    this.card = null;
    this.gate = { t: 0, freeze: GATE_FREEZE };
  }

  _updateGate(dt) {
    const gate = this.gate;
    gate.t += dt;
    if (gate.t < gate.freeze) {
      const v = this.game.player.velocity;
      v.x = 0;
      v.z = 0;
    }
    if (gate.t >= TAP_SHOW) {
      this.gate = null;
      if (!this.transit.busRide?.tapping) this.transit.tap.hide();
    }
  }

  // ---------- 月台門、車門按 E ----------

  /** 室內站點按 E（station.data 是物件的：上車、下車、轉乘、快轉）。回傳有沒有處理 */
  use(station, door) {
    const data = station.data;
    if (!data || typeof data !== 'object') return false;
    const game = this.game;
    if (data.kind === 'board') return this._board(door.mrt, data.side, station.z), true;
    if (data.kind === 'alight') return this._alight(), true;
    if (data.kind === 'skip') return this._skip(), true;
    if (data.kind === 'transfer') {
      const here = door.mrt;
      const others = stationLines(here).filter((s) => s !== here);
      game.menu.open({
        title: `轉乘通道｜${here.name}站`,
        subtitle: '走轉乘通道到其他線的月台（不用出站，不用再逼卡）',
        items: others.map((s) => ({
          label: `往 GO 捷運${s.line.name}月台`,
          detail: `${s.line.name}：${s.line.list.map((x) => x.name).join('、')}`,
          action: () => {
            game._enterRoom(this.lineDoor(s), 'transfer');
            return undefined;
          },
        })),
      });
      return true;
    }
    return false;
  }

  /** 這個站（某一條線）當作門：主要的站就是出入口本身，轉乘站其他線用一份複製的門 */
  lineDoor(station) {
    const entrance = station.entrances[0];
    if (entrance.mrt === station) return entrance;
    station._door ??= { ...entrance, id: entrance.id + 4000 + station.line.list.length * 13 + station.index, mrt: station };
    return station._door;
  }

  _board(station, side, z) {
    const game = this.game;
    const line = station.line;
    const pos = posOf(station, side);
    if (pos >= line.list.length - 1) {
      game.hud.showToast(`這邊是終點站的月台，往 ${towards(line, -side)} 請到對面`, 2600);
      return;
    }
    const info = platformTrain(line, side, pos, this.clock);
    if (info.phase !== 'dwell' || info.left < 1.2) {
      game.hud.showToast(`往 ${towards(line, side)} 的列車還有 ${Math.max(1, Math.ceil(info.eta))} 秒進站，在月台門前等`, 2400);
      return;
    }
    if (!this.card) {
      game.hud.showToast('要先在閘門逼卡進站', 2400);
      return;
    }
    const bay = STATION.BAYS.reduce((best, b) => (Math.abs(b - z) < Math.abs(best - z) ? b : best), STATION.BAYS[0]);
    const trainDoor = TRAIN.DOORS[Math.min(2, Math.floor(STATION.BAYS.indexOf(bay) / 2))];
    const door = {
      id: 959999,
      ax: station.x,
      az: station.z,
      y: station.entrances[0].y,
      nx: 0,
      nz: 1,
      name: `GO 捷運${line.name}`,
      address: '',
      use: 'station',
      area: 100,
      mrt: station,
      train: true,
      _boardZ: trainDoor,
    };
    this.ride = { line, dir: side, k: info.k, skew: 0, door, station, told: null };
    game.audio?.door?.();
    game._enterRoom(door, 'train');
  }

  _alight() {
    const game = this.game;
    const ride = this.ride;
    if (!ride) return;
    const st = trainState(ride.line, ride.dir, ride.k, this.trainTime());
    if (st.phase !== 'dwell' || DWELL - st.t < 1) {
      game.hud.showToast(st.phase === 'run' ? `車門關著，下一站：${stopsOf(ride.line, ride.dir)[st.pos].name}` : '車門快關了，下一站再下車', 2000);
      return;
    }
    this._leaveTrain(stopsOf(ride.line, ride.dir)[st.pos]);
  }

  _leaveTrain(station) {
    const game = this.game;
    const ride = this.ride;
    const door = this.lineDoor(station);
    door._arriveSide = ride.dir;
    door._arriveZ = STATION.BAYS[2 + this.rand.int(-1, 1)];
    this.ride = null;
    game.hud.showToast(`${station.name}站到了｜出站請走過閘門逼卡`, 2600);
    game._enterRoom(door, 'arrive');
  }

  _skip() {
    const ride = this.ride;
    if (!ride) return;
    const st = trainState(ride.line, ride.dir, ride.k, this.trainTime());
    if (st.phase === 'run') ride.skew += RUN - st.t - 0.05;
    else if (st.phase === 'dwell') ride.skew += DWELL - st.t + RUN - 0.05;
    this.game.hud.showToast('快轉到下一站', 1200);
  }

  // ---------- 車廂 ----------

  _setupTrain(door) {
    const s = this._scene;
    const ride = this.ride;
    s.kind = 'train';
    s.seats = [];
    const W = TRAIN.W;
    for (const side of [-1, 1]) {
      for (const [za, zb] of [[-0.9, -2.8], [-5.2, -9.8], [-12.2, -16.8], [-19.2, -21.2]]) {
        for (let z = za - 0.3; z > zb; z -= 0.62) s.seats.push({ x: side * (W / 2 - 0.35), z, side, who: null });
      }
    }
    // 車門（兩片，右邊的會打開）
    const doorMat = this._mat('#b9c0c6', { metalness: 0.4, roughness: 0.3 });
    const glass = this._mat('#2a343c', { roughness: 0.1 });
    s.doors = [];
    for (const side of [-1, 1]) {
      for (const dz of TRAIN.DOORS) {
        const leaf = (sign) => {
          const g = new Group();
          const panel = this._mesh(doorMat, g);
          panel.scale.set(0.04, 1.98, TRAIN.DOOR_HALF);
          panel.position.set(0, 0.99, 0);
          const win = this._mesh(glass, g);
          win.scale.set(0.05, 0.8, TRAIN.DOOR_HALF - 0.16);
          win.position.set(0, 1.45, 0);
          s.group.add(g);
          g.position.set(side * (W / 2 - 0.03), 0, dz + (sign * TRAIN.DOOR_HALF) / 2);
          return { g, sign, z0: dz + (sign * TRAIN.DOOR_HALF) / 2 };
        };
        s.doors.push({ side, dz, l: leaf(-1), r: leaf(1) });
      }
    }
    // 車上的乘客：坐著的、站在車門旁的
    for (const seat of s.seats) if (this.rand.chance(0.32)) this._sitRider(seat, null);
    s.standing = [];
    for (let i = this.rand.int(1, 4); i > 0; i--) {
      const dz = this.rand.pick(TRAIN.DOORS);
      const w = s.crowd.add(s.group, this.rand.pick([-0.45, 0.45]), 0, dz + this.rand.range(-0.6, 0.6), this.rand.pick([Math.PI / 2, -Math.PI / 2, 0]), rider(this.rand));
      s.standing.push(w);
    }
    s.lastPhase = null;
    if (ride) ride.door = door;
  }

  _sitRider(seat, walker) {
    const s = this._scene;
    const yaw = seat.side < 0 ? -Math.PI / 2 : Math.PI / 2; // 面向走道
    if (walker) s.crowd.remove(walker);
    const w = s.crowd.add(s.group, seat.x, 0, seat.z, yaw, rider(this.rand), 'sit');
    seat.who = w;
    w.data = { seat };
  }

  _updateTrain(dt) {
    const ride = this.ride;
    const s = this._scene;
    const game = this.game;
    const transit = this.transit;
    if (!ride) return null;
    const T = this.trainTime();
    const st = trainState(ride.line, ride.dir, ride.k, T);
    const stops = stopsOf(ride.line, ride.dir);
    const last = stops.length - 1;
    // 車門
    let open = 0;
    if (st.phase === 'dwell') open = Math.min(1, Math.max(0, (st.t - 1) / 1.5), Math.max(0, (DWELL - st.t - 1.5) / 1.5));
    for (const d of s.doors) {
      const o = d.side > 0 ? open : 0;
      d.l.g.position.z = d.l.z0 - o * 0.62;
      d.r.g.position.z = d.r.z0 + o * 0.62;
    }
    // 窗外：隧道燈往後跑；停站時右邊是月台
    let speed = 0;
    if (st.phase === 'run') speed = TOP_SPEED * Math.min(1, st.t / 4, (RUN - st.t) / 4);
    const tunnel = transit._tunnel.userData;
    transit._offset = (transit._offset + speed * dt) % LIGHT_GAP;
    for (const strip of tunnel.lights) strip.position.z = strip.userData.z0 + transit._offset;
    const stopped = st.phase === 'dwell';
    tunnel.platform.visible = stopped;
    tunnel.rightDark.visible = !stopped;
    const here = stops[Math.min(st.pos, last)];
    if (stopped) tunnel.setName(here.name, ride.line.color);
    // 小地圖上的位置
    const prev = stops[Math.max(0, st.pos - 1)];
    const k = st.phase === 'run' ? Math.min(1, st.t / RUN) : 1;
    ride.door.ax = prev.x + (here.x - prev.x) * k;
    ride.door.az = prev.z + (here.z - prev.z) * k;
    // 廣播、乘客上下車
    const key = `${st.phase}:${st.pos}`;
    if (key !== s.lastPhase) {
      s.lastPhase = key;
      if (st.phase === 'dwell') {
        const end = st.pos >= last;
        game.hud.showToast(end ? `${here.name}站到了，本列車終點站，請全部下車` : `${here.name}站到了｜要在這站下車：走到右邊車門按 E（${DWELL} 秒後關門）`, 3200);
        game.audio?.chime('checkpoint');
        this._trainAlighting(end);
      } else if (st.phase === 'run') {
        ride.told = null;
      }
    }
    if (st.phase === 'run' && st.t > RUN * 0.45 && ride.told !== st.pos) {
      ride.told = st.pos;
      game.hud.showToast(st.pos >= last ? `下一站：${here.name}站（終點站）` : `下一站：${here.name}站`, 2400);
    }
    if (st.phase === 'dwell' && st.t > 4 && st.t < DWELL - 4 && !s.boarded) {
      s.boarded = true;
      if (st.pos < last) this._trainBoarding();
    }
    if (st.phase !== 'dwell') s.boarded = false;
    // 終點站：時間到了還在車上，自動下車
    if (st.phase === 'done' || (st.pos >= last && st.phase === 'dwell' && st.t > DWELL - 1.2)) {
      if (!ride.leaving) {
        ride.leaving = true;
        this._leaveTrain(stops[last]);
      }
    }
    this._updateTrainLabels(st, here, open);
    return this._trainBoard(st, stops);
  }

  /** 到站：一些人起來走到右邊車門下車 */
  _trainAlighting(all) {
    const s = this._scene;
    const W = TRAIN.W;
    const leave = (w, z) => {
      const dz = TRAIN.DOORS.reduce((b, d) => (Math.abs(d - z) < Math.abs(b - z) ? d : b), TRAIN.DOORS[0]);
      w.walk([{ x: 0, z: dz + this.rand.range(-0.3, 0.3) }, { x: W / 2 - 0.3, z: dz }, { x: W / 2 + 1.4, z: dz }], {
        delay: 1.8 + this.rand.range(0, 2),
        speed: this.rand.range(1.2, 1.5),
        onDone: (walker) => s.crowd.remove(walker),
      });
    };
    for (const seat of s.seats) {
      if (!seat.who || !(all || this.rand.chance(0.3))) continue;
      const w = seat.who;
      seat.who = null;
      leave(w, seat.z);
    }
    for (const w of [...s.standing]) {
      if (!(all || this.rand.chance(0.4))) continue;
      s.standing.splice(s.standing.indexOf(w), 1);
      leave(w, w.model.root.position.z);
    }
  }

  /** 開門後幾秒：月台上的人上車，找空位坐下（沒有空位就站在車門旁） */
  _trainBoarding() {
    const s = this._scene;
    const W = TRAIN.W;
    const n = this.rand.int(0, 4);
    for (let i = 0; i < n; i++) {
      const dz = this.rand.pick(TRAIN.DOORS);
      const w = s.crowd.add(s.group, W / 2 + 1.3, 0, dz, Math.PI / 2, rider(this.rand));
      const free = s.seats.filter((seat) => !seat.who && Math.abs(seat.z - dz) < 5);
      const seat = free.length && this.rand.chance(0.75) ? this.rand.pick(free) : null;
      if (seat) {
        seat.who = w; // 先佔位子
        w.walk([{ x: W / 2 - 0.4, z: dz }, { x: seat.side * 0.3, z: seat.z }, { x: seat.side * (W / 2 - 0.75), z: seat.z }], {
          delay: i * 0.7,
          onDone: (walker) => this._sitRider(seat, walker),
        });
      } else {
        const spot = { x: this.rand.pick([-0.45, 0.45]), z: dz + this.rand.range(-0.7, 0.7) };
        w.walk([{ x: W / 2 - 0.4, z: dz }, spot], { delay: i * 0.7, onDone: (walker) => walker.model.setFacing(Math.PI / 2) });
        s.standing.push(w);
      }
    }
  }

  _updateTrainLabels(st, here, open) {
    const game = this.game;
    for (const station of game.interiors.stations) {
      if (station.action !== 'mrt' || typeof station.data !== 'object') continue;
      let label = station.label;
      if (station.data.kind === 'alight') label = st.phase === 'dwell' && open > 0.5 ? `下車（${here.name}站）` : `車門關著（下一站：${here.name}）`;
      else if (station.data.kind === 'skip') label = st.phase === 'dwell' ? `快轉：關門開往下一站` : `快轉：直接到 ${here.name}站`;
      if (label !== station.label) {
        station.label = label;
        if (game.interiors.nearest === station) game._prompt = null;
      }
    }
  }

  _trainBoard(st, stops) {
    const ride = this.ride;
    const here = stops[Math.min(st.pos, stops.length - 1)];
    const head = `GO 捷運${ride.line.name}・往 ${towards(ride.line, ride.dir)}`;
    const end = st.pos >= stops.length - 1 ? '（終點站）' : '';
    if (st.phase === 'dwell') return { text: `${head}\n${here.name}站${end}｜車門開著，${Math.max(0, Math.ceil(DWELL - st.t))} 秒後關門｜右邊車門按 E 下車`, color: ride.line.color };
    return { text: `${head}\n下一站：${here.name}${end}｜按 E 快轉`, color: ride.line.color };
  }

  // ---------- 給 App 用 ----------

  /** 在車上的話：{ line, dir, nextName, stopsTo(name) → 還有幾站（null：這班不會到） } */
  rideInfo() {
    const ride = this.ride;
    if (!ride || !this.game.interiors.active || this.game.interiors.variant !== 'train') return null;
    const st = trainState(ride.line, ride.dir, ride.k, this.trainTime());
    const stops = stopsOf(ride.line, ride.dir);
    const next = stops[Math.min(st.pos, stops.length - 1)];
    return {
      line: ride.line,
      dir: ride.dir,
      nextName: next.name,
      dwell: st.phase === 'dwell',
      stopsTo: (name) => {
        const i = stops.findIndex((s) => s.name === name);
        if (i < 0 || i < st.pos) return null;
        return i - st.pos + (st.phase === 'dwell' ? 0 : 1);
      },
    };
  }
}
