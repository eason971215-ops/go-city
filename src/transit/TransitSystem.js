import { BoxGeometry, CanvasTexture, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace } from 'three';
import { findMetroStations, METRO_LINES, stationLines } from './MetroLines.js';
import { MetroService } from './MetroService.js'; // [捷運逼卡] 閘門逼卡、照時刻表跑的列車、乘客上下車
import { fareBetween } from './MetroTimetable.js';
import { BusRide } from './BusRide.js';
import { Airport } from './Airport.js';
import { PlanePilot } from './PlanePilot.js';
import { buildMetroEntrances } from './MetroEntrance.js'; // [捷運出入口] 重新設計的出入口（基座、玻璃罩、往下的樓梯和電扶梯）
import { BusTap } from './BusTap.js'; // [捷運刷卡] 和公車同一個手機感應畫面
import './transit.css';

/**
 * [交通] 搭捷運（信義區）。
 *
 * - 路上的捷運出入口（地圖資料的真實位置，MetroEntrance.js）；走過去按 E 進站。
 * - [捷運逼卡] 站裡、車上的規則和會動的東西在 MetroService.js：走過閘門逼卡進站（不扣錢）、出站逼卡照站數扣錢；
 *   列車照 MetroTimetable.js 的時刻表一直在跑，每站開門停一下、乘客上下車，在哪一站下車都可以。
 * - 坐車的時候，小地圖上的位置會沿著路線移動。
 */

const ENTRANCE_REACH = 2.6; // 離出入口這麼近按 E 進站（公尺）
const LIGHT_GAP = 7; // 隧道燈的間隔（公尺）
const LIGHT_COUNT = 8;

export class TransitSystem {
  constructor(game) {
    this.game = game;
    const world = game.world;
    this.stations = findMetroStations(world.map?.points?.subway, world.graph, (x, z) => world.groundHeightAt(x, z));
    this.entrances = this.stations.flatMap((station) => station.entrances);
    for (const door of this.entrances) settle(door, world);
    this.busRide = game.jobs ? new BusRide(game) : null; // 搭公車（站牌按 E）
    this.tap = this.busRide?.tap ?? new BusTap(); // [捷運刷卡] 手機感應畫面（和公車共用）
    this.metro = new MetroService(this); // [捷運逼卡]
    this.airport = game.world?.map?.aeroways ? new Airport(game) : null; // 松山機場（跑道、停機坪、飛機起降）
    this.pilot = this.airport?.available ? new PlanePilot(game, this.airport) : null; // [飛機] 停機坪上的飛機可以自己開
    this._stopDoors = null;
    this._offset = 0;
    if (this.entrances.length > 0) this.group = buildMetroEntrances(this.entrances, game.scene, world.collision); // [捷運出入口]
    this._tunnel = this._buildTunnel();
    this.board = document.createElement('div');
    this.board.className = 'transit-board';
    this.board.hidden = true;
    (document.getElementById('hud') ?? document.body).appendChild(this.board);
    this._boardText = '';
  }

  /** 走路時旁邊的捷運出入口、公車站牌（當作門，按 E 進站／搭公車） */
  nearestEntrance(x, z, y) {
    let best = null;
    let bestD = ENTRANCE_REACH;
    for (const list of [this.entrances, this.stopDoors]) {
      for (const door of list) {
        if (Math.abs(door.y - y) > 1.8) continue;
        const d = Math.hypot(door.ax - x, door.az - z);
        if (d < bestD) {
          bestD = d;
          best = door;
        }
      }
    }
    return best;
  }

  /** 公車站牌（站牌旁邊的人行道上一點，當作門） */
  get stopDoors() {
    if (this._stopDoors) return this._stopDoors;
    const stops = this.busRide ? this.game.jobs.busStops : [];
    if (!stops?.length) return [];
    this._stopDoors = stops.map((stop, i) => ({
      id: 960000 + i,
      ax: stop.x + stop.ox * 1.0,
      az: stop.z + stop.oz * 1.0,
      y: stop.y,
      nx: -stop.ox,
      nz: -stop.oz,
      name: '公車站',
      use: 'busstop',
      busStop: stop,
    }));
    return this._stopDoors;
  }

  /** 站牌的 E 提示 */
  stopPrompt(door) {
    const ride = this.busRide;
    const stop = door.busStop;
    // [公車逼卡] 公車停在這一站：逼卡上車；開過來了：還要幾秒；沒有：等公車
    if (ride?.state === 'stop' && ride.currentStop === stop && !ride.onBoard) return `上車逼卡（GO 公車・一段票 $15，往「${ride.nameOf(ride.to)}」）`;
    const eta = ride?.etaTo(stop);
    if (eta != null && eta > 0) return `公車 ${Math.max(1, Math.round(eta))} 秒後進站（往「${ride.nameOf(ride.to)}」）`;
    return `等公車（${ride.nameOf(stop)}）`;
  }

  /** 站牌按 E */
  waitBus(door) {
    this.busRide?.open(door);
  }

  /** [捷運逼卡] 在車上的話：列車的資料（給 App） */
  get ride() {
    return this.metro.ride;
  }

  /** 走進站裡、上車、下車時的說明 */
  describe(door, variant) {
    const station = door.mrt;
    const line = station.line;
    if (variant === 'train') return `GO 捷運${line.name}｜每一站都會開門停 20 秒，要下車就走到右邊的車門按 E｜不在車門旁按 E 快轉`;
    if (variant === 'arrive') return `${station.name}站到了｜出站：走過閘門逼卡，照坐的站數扣錢`;
    if (variant === 'transfer') return `轉乘到 GO 捷運${line.name}月台（${station.name}站）｜不用再逼卡`;
    const names = stationLines(station).map((s) => s.line.name).join('、');
    return `捷運${station.name}站（GO 捷運${names}${stationLines(station).length > 1 ? '・轉乘站' : ''}）｜${door.address}｜走過閘門逼卡進站，到月台等車`;
  }

  /** 站裡、車上按 E 的選單（Shops 的 'mrt' 站點）：加值機的票價表 */
  items(door, kind) {
    const station = door.mrt;
    if (kind !== 'fares') return [];
    const names = [...new Set(METRO_LINES.flatMap((l) => (l.list ?? []).map((s) => s.name)))].filter((n) => n !== station.name);
    return names
      .map((name) => ({ name, fare: fareBetween(station.name, name) }))
      .sort((a, b) => a.fare - b.fare)
      .map(({ name, fare }) => ({ label: `到 ${name}站`, detail: '出站逼卡時扣（先扣現金，不夠扣存款）', price: fare, action: () => 'keep' }));
  }

  /** [捷運逼卡] 月台門、車門、轉乘通道按 E（Shops.openStation 先問這裡） */
  useStation(station, door) {
    return this.metro.use(station, door);
  }

  /** 拿著手機感應中（Phone.update 讓角色舉起手機） */
  get tapping() {
    return this.metro.tapping || Boolean(this.busRide?.tapping);
  }

  update(dt) {
    const game = this.game;
    const interiors = game.interiors;
    const inTrain = interiors.active && interiors.variant === 'train' && this.metro.ride;
    if (inTrain && !this._tunnel.parent) interiors.scene.add(this._tunnel);
    else if (!inTrain && this._tunnel.parent) this._tunnel.parent.remove(this._tunnel);
    const board = this.metro.update(dt); // [捷運逼卡]
    this.busRide?.update(dt);
    this.airport?.update(dt);
    this.pilot?.scan();
    this._setBoard(board?.text || this.airport?.boardText || '', board?.color);
  }

  _setBoard(text, color = '#1f6fd1') {
    if (text === this._boardText) return;
    this._boardText = text;
    this.board.hidden = !text;
    if (!text) return;
    const [head, body] = text.split('\n');
    this.board.innerHTML = '';
    const a = document.createElement('div');
    a.className = 'transit-board-head';
    a.textContent = head;
    a.style.background = color;
    const b = document.createElement('div');
    b.className = 'transit-board-body';
    b.textContent = body ?? '';
    this.board.append(a, b);
  }

  // ---------- 路上的出入口 ----------

  // ---------- 車廂外面的隧道（坐車時加到室內場景） ----------

  _buildTunnel() {
    const group = new Group();
    group.name = 'MetroTunnel';
    const dark = new Group();
    const rightDark = new Group(); // [捷運逼卡] 右邊（車門那邊）：開車時是隧道，停站時換成月台
    const wallMat = new MeshStandardMaterial({ color: '#2b2d30', roughness: 0.95 });
    const lightMat = new MeshBasicMaterial({ color: '#fff4d6' });
    const cableMat = new MeshStandardMaterial({ color: '#555a60' });
    const lights = [];
    for (const side of [-1, 1]) {
      const parent = side > 0 ? rightDark : dark;
      const wall = new Mesh(new BoxGeometry(0.2, 4.5, 40), wallMat);
      wall.position.set(side * 3.4, 1.2, -11);
      parent.add(wall);
      const cable = new Mesh(new BoxGeometry(0.08, 0.08, 40), cableMat);
      cable.position.set(side * 3.25, 1.6, -11);
      parent.add(cable);
      for (let i = 0; i < LIGHT_COUNT; i++) {
        const strip = new Mesh(new BoxGeometry(0.06, 0.12, 1.4), lightMat);
        strip.userData.z0 = 6 - i * LIGHT_GAP;
        strip.position.set(side * 3.25, 2.1, strip.userData.z0);
        lights.push(strip);
        parent.add(strip);
      }
    }
    group.add(dark, rightDark);
    // 停靠時右邊窗外的月台：地板、打開的月台門、牆上的站名
    const platform = new Group();
    const floorMat = new MeshStandardMaterial({ color: '#cfccc5', roughness: 0.8 });
    const wallLight = new MeshStandardMaterial({ color: '#eceae4', roughness: 0.7 });
    const stripe = new MeshStandardMaterial({ color: '#1f6fd1', roughness: 0.6 });
    const frameMat = new MeshStandardMaterial({ color: '#7d858d', metalness: 0.4, roughness: 0.4 });
    const nameMat = new MeshBasicMaterial({ side: DoubleSide });
    const floor = new Mesh(new BoxGeometry(8, 0.1, 40), floorMat);
    floor.position.set(5.6, -0.05, -11);
    const wall = new Mesh(new BoxGeometry(0.2, 4.5, 40), wallLight);
    wall.position.set(9.6, 1.2, -11);
    const band = new Mesh(new BoxGeometry(0.22, 0.3, 40), stripe);
    band.position.set(9.48, 2.4, -11);
    const header = new Mesh(new BoxGeometry(0.16, 0.45, 40), frameMat);
    header.position.set(1.95, 2.48, -11);
    platform.add(floor, wall, band, header);
    for (let z = 8; z > -30; z -= 3.5) {
      const post = new Mesh(new BoxGeometry(0.16, 2.25, 0.18), frameMat);
      post.position.set(1.95, 1.12, z);
      platform.add(post);
    }
    for (const z of [-4, -15]) {
      const name = new Mesh(new PlaneGeometry(3.2, 0.8), nameMat);
      name.position.set(9.48, 1.5, z);
      name.rotation.y = -Math.PI / 2;
      platform.add(name);
    }
    platform.visible = false;
    group.add(platform);
    let current = '';
    const setName = (name, color) => {
      if (name === current) return;
      current = name;
      nameMat.map?.dispose();
      nameMat.map = textTexture([`${name}`, 'GO 捷運'], color);
      nameMat.needsUpdate = true;
      stripe.color.set(color);
    };
    group.userData = { lights, platform, dark, rightDark, setName };
    return group;
  }
}

/**
 * 地圖資料的出入口點有些在建築的範圍裡（例如百貨公司地下樓的出口），有些旁邊就是牆：
 * 先移到建築外面，再選一個前面（人走進來的那邊）和後面（往下的樓梯）都空著的方向，盡量朝向馬路。
 */
function settle(door, world) {
  const ground = (x, z) => world.groundHeightAt(x, z);
  const footprints = world.footprints;
  const blocked = (x, z) => Boolean(footprints?.blocked(x, z, 0.4));
  const free = (x, z, dx, dz, max) => {
    let d = 0;
    while (d < max && !blocked(x + dx * (d + 0.5), z + dz * (d + 0.5))) d += 0.5;
    return d;
  };
  // 在建築裡：往四周找最近的空地
  if (blocked(door.ax, door.az)) {
    let found = null;
    for (let r = 1; r <= 20 && !found; r += 1) {
      for (let k = 0; k < 16 && !found; k++) {
        const a = (k / 16) * Math.PI * 2;
        const x = door.ax + Math.cos(a) * r;
        const z = door.az + Math.sin(a) * r;
        if (!blocked(x, z)) found = { x: x + Math.cos(a) * 1.2, z: z + Math.sin(a) * 1.2 };
      }
    }
    if (found) {
      door.ax = found.x;
      door.az = found.z;
    }
  }
  let best = null;
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const score = Math.min(free(door.ax, door.az, dx, dz, 6), 6) + 2 * Math.min(free(door.ax, door.az, -dx, -dz, 8), 8) * 0.5 /* [捷運出入口] 後面要放 7 公尺長的樓梯 */ + 1.5 * (dx * door.nx + dz * door.nz);
    if (!best || score > best.score) best = { score, dx, dz };
  }
  door.nx = best.dx;
  door.nz = best.dz;
  keepOffRoad(door, world, blocked);
  door.y = ground(door.ax, door.az);
}

/**
 * 出入口整個（前面的台階到後面的樓梯）都不能壓到車道和建築：
 * 道路加寬之後，有些原本在路邊的出入口會跑到馬路中間。壓到的話，往附近找一個放得下的地方（面向馬路）。
 */
function keepOffRoad(door, world, blocked) {
  const road = (x, z) => world.roadArea?.depthFlat(x, z).depth > -0.4;
  const fits = (x, z, nx, nz) => {
    for (let v = 1.8; v >= -7.6; v -= 0.6) {
      for (const u of [-2.3, -1.15, 0, 1.15, 2.3]) {
        const px = x + nx * v - nz * u;
        const pz = z + nz * v + nx * u;
        if (road(px, pz) || blocked(px, pz)) return false;
      }
    }
    return true;
  };
  if (!world.roadArea || fits(door.ax, door.az, door.nx, door.nz)) return;
  let best = null;
  for (let r = 0; r <= 40 && !best; r += 1) {
    const ring = r === 0 ? 1 : Math.max(8, Math.round(r * 2));
    for (let k = 0; k < ring; k++) {
      const a = (k / ring) * Math.PI * 2;
      const x = door.ax + Math.cos(a) * r;
      const z = door.az + Math.sin(a) * r;
      for (let j = 0; j < 16; j++) {
        const b = (j / 16) * Math.PI * 2;
        const nx = Math.cos(b);
        const nz = Math.sin(b);
        if (!fits(x, z, nx, nz)) continue;
        // 面向馬路：前面幾公尺就是車道比較好（像真的出入口一樣開在人行道上，朝著路）
        let toward = 0;
        for (let d = 3; d <= 9; d += 2) if (road(x + nx * d, z + nz * d)) toward = Math.max(toward, 10 - d);
        const score = toward + 0.5 * (nx * door.nx + nz * door.nz);
        if (!best || score > best.score) best = { x, z, nx, nz, score };
      }
    }
  }
  if (!best) return;
  door.ax = best.x;
  door.az = best.z;
  door.nx = best.nx;
  door.nz = best.nz;
}

function textTexture([title, sub], color, width = 512, height = 128) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.font = `bold ${Math.round(height * 0.42)}px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif`;
  ctx.fillText(title, height * 0.18, height * 0.38, width - height * 0.3);
  ctx.font = `${Math.round(height * 0.22)}px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif`;
  ctx.fillText(sub, height * 0.2, height * 0.8, width - height * 0.3);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
