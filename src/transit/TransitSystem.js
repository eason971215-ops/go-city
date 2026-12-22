import { BoxGeometry, CanvasTexture, DoubleSide, Group, InstancedMesh, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, PlaneGeometry, SRGBColorSpace } from 'three';
import { findMetroStations, metroFare, METRO_LINES, stationLines } from './MetroLines.js';
import { BusRide } from './BusRide.js';
import { Airport } from './Airport.js';
import { PlanePilot } from './PlanePilot.js';
import './transit.css';

/**
 * [交通] 搭捷運（信義區）。
 *
 * - 路上的捷運出入口（地圖資料的真實位置）蓋了有屋頂的入口和站名牌；走過去按 E 進站。
 * - 站裡：GO 卡加值機（看票價）、閘門、月台、月台門後面停著列車；走到月台門前按 E 選要去哪一站，刷卡扣錢上車。
 * - 車廂裡可以走動；窗外的隧道燈一直往後跑，到每一站停一下（窗外變成月台），廣播「下一站」。
 *   按 E 可以快轉。到站後走出列車就在那一站的月台，從出口出站就回到那一站的出入口。
 * - 坐車的時候，小地圖上的位置會沿著路線移動。
 */

const ENTRANCE_REACH = 2.6; // 離出入口這麼近按 E 進站（公尺）
const HOP_TIME = 12; // 一站坐多久（秒）
const DWELL_TIME = 4; // 中間的站停多久（秒）
const ARRIVE_TIME = 2.2; // 到站廣播後多久下車（秒）
const SKIP_SPEED = 8; // 快轉的倍速
const TOP_SPEED = 22; // 列車最快（公尺/秒，窗外隧道燈跑的速度）
const LIGHT_GAP = 7; // 隧道燈的間隔（公尺）
const LIGHT_COUNT = 8;

export class TransitSystem {
  constructor(game) {
    this.game = game;
    const world = game.world;
    this.stations = findMetroStations(world.map?.points?.subway, world.graph, (x, z) => world.groundHeightAt(x, z));
    this.entrances = this.stations.flatMap((station) => station.entrances);
    for (const door of this.entrances) settle(door, world);
    this.ride = null;
    this.busRide = game.jobs ? new BusRide(game) : null; // 搭公車（站牌按 E）
    this.airport = game.world?.map?.aeroways ? new Airport(game) : null; // 松山機場（跑道、停機坪、飛機起降）
    this.pilot = this.airport?.available ? new PlanePilot(game, this.airport) : null; // [飛機] 停機坪上的飛機可以自己開
    this._stopDoors = null;
    this._offset = 0;
    this._speed = 0;
    if (this.entrances.length > 0) this._buildEntrances(game.scene);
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
    if (ride?.state === 'approach') return '公車快到了，在這裡等';
    return `搭公車（${ride.nameOf(door.busStop)}）`;
  }

  /** 站牌按 E */
  waitBus(door) {
    this.busRide?.open(door);
  }

  /** 走進站裡、上車、下車時的說明 */
  describe(door, variant) {
    const station = door.mrt;
    const line = station.line;
    if (variant === 'train') return `GO 捷運${line.name}｜往 ${this._towards(this.ride)}｜在車廂裡可以走動，按 E 快轉`;
    if (variant === 'arrive') return `${station.name}站到了｜出站請往後走（出口在閘門那邊）`;
    const names = stationLines(station).map((s) => s.line.name).join('、');
    return `捷運${station.name}站（GO 捷運${names}${stationLines(station).length > 1 ? '・轉乘站' : ''}）｜${door.address}｜走到月台門前按 E 搭車`;
  }

  /** 站裡、車上按 E 的選單（Shops 的 'mrt' 站點） */
  items(door, kind) {
    const game = this.game;
    const station = door.mrt;
    const line = station.line;
    if (kind === 'skip') {
      const ride = this.ride;
      if (!ride) return [];
      return [
        {
          label: `快轉：直接坐到「${ride.to.name}」站`,
          detail: '不用等，馬上到站',
          action: () => {
            ride.skip = true;
            return undefined;
          },
        },
      ];
    }
    const here = stationLines(station); // 轉乘站：每條線各一個
    const multi = here.length > 1;
    if (kind === 'fares') {
      return here.flatMap((at) =>
        at.line.list.filter((s) => s !== at).map((s) => {
          const hops = Math.abs(s.index - at.index);
          return { label: `${multi ? `${at.line.name}・` : ''}到 ${s.name}站`, detail: `${hops} 站`, price: metroFare(hops), action: () => 'keep' };
        }),
      );
    }
    // 月台：選要去哪一站（轉乘站：每條線都列出來）
    const items = here.flatMap((at) =>
      at.line.list
        .filter((s) => s !== at)
        .sort((a, b) => Math.abs(a.index - at.index) - Math.abs(b.index - at.index))
        .map((s) => {
          const hops = Math.abs(s.index - at.index);
          const fare = metroFare(hops);
          return {
            label: `${multi ? `${at.line.name}・` : ''}到 ${s.name}站`,
            detail: `${hops} 站，坐車大約 ${Math.round(hops * (HOP_TIME + DWELL_TIME) - DWELL_TIME)} 秒（${at.line.name}往 ${at.line.ends[s.index > at.index ? 1 : 0]}）`,
            price: fare,
            action: () => {
              if (!game.life.pay(fare)) {
                game.hud.showToast(`GO 卡餘額不夠：要 $${fare}`, 2600);
                game.audio?.chime('fail');
                return 'keep';
              }
              this._start(at, s);
              return undefined;
            },
          };
        }),
    );
    const others = METRO_LINES.filter((l) => l.list?.length && !here.some((at) => at.line === l));
    for (const other of others) {
      const transfer = other.list.find((s) => METRO_LINES.some((l) => l !== other && here.some((at) => at.line === l) && l.list?.some((t) => t.name === s.name)));
      items.push({
        label: `要去${other.name}的站？`,
        detail: transfer
          ? `${other.name}（${other.list.map((s) => s.name).join('、')}）：先坐到「${transfer.name}」站換車`
          : `${other.name}（${other.list.map((s) => s.name).join('、')}）在${other.road}，要走過去搭`,
        action: () => 'keep',
      });
    }
    return items;
  }

  /** 刷卡上車：進到列車車廂 */
  _start(from, to) {
    const game = this.game;
    const line = from.line;
    const dir = Math.sign(to.index - from.index);
    const stops = [];
    for (let i = from.index + dir; dir > 0 ? i <= to.index : i >= to.index; i += dir) stops.push(line.list[i]);
    const door = {
      id: 959999,
      ax: from.x,
      az: from.z,
      y: from.entrances[0].y,
      nx: 0,
      nz: 1,
      name: `GO 捷運${line.name}`,
      address: '',
      use: 'station',
      area: 100,
      mrt: from,
      train: true,
    };
    this.ride = { line, from, to, dir, stops, hop: 0, at: from, phase: 'run', t: 0, skip: false, door, done: false };
    game.audio?.chime('start');
    game._enterRoom(door, 'train');
  }

  _towards(ride) {
    if (!ride) return '';
    return ride.line.ends[ride.dir > 0 ? 1 : 0];
  }

  update(dt) {
    const game = this.game;
    const interiors = game.interiors;
    const inTrain = interiors.active && interiors.variant === 'train';
    const ride = this.ride;
    if (ride && !inTrain && ride.entered) {
      // 下車了（或被打斷）：收起車廂的東西
      this.ride = null;
    }
    if (inTrain && ride) {
      ride.entered = true;
      if (!this._tunnel.parent) interiors.scene.add(this._tunnel);
      this._updateRide(dt, ride);
    } else if (this._tunnel.parent) {
      this._tunnel.parent.remove(this._tunnel);
    }
    this.busRide?.update(dt);
    this.airport?.update(dt);
    this.pilot?.scan();
    this._setBoard(inTrain && this.ride ? this._boardFor(this.ride) : this.airport?.boardText || '');
  }

  _updateRide(dt, ride) {
    const game = this.game;
    const speedUp = ride.skip ? SKIP_SPEED : 1;
    ride.t += dt * speedUp;
    const next = ride.stops[ride.hop];
    let speed = 0;
    if (ride.phase === 'run') {
      const k = Math.min(1, ride.t / HOP_TIME);
      // 開出去加速、快到站減速
      speed = TOP_SPEED * Math.min(1, k / 0.25, (1 - k) / 0.25);
      if (k > 0.55 && !ride.announced) {
        ride.announced = true;
        const last = next === ride.to;
        game.hud.showToast(last ? `下一站：${next.name}站（終點，請準備下車）` : `下一站：${next.name}站`, 2600);
      }
      // 小地圖：列車的位置沿著兩站之間移動
      ride.door.ax = ride.at.x + (next.x - ride.at.x) * k;
      ride.door.az = ride.at.z + (next.z - ride.at.z) * k;
      if (k >= 1) {
        ride.at = next;
        ride.t = 0;
        ride.announced = false;
        if (next === ride.to) {
          ride.phase = 'arrive';
          game.hud.showToast(`${next.name}站到了，請下車`, 2600);
          game.audio?.chime('checkpoint');
        } else {
          ride.phase = 'dwell';
          game.hud.showToast(`${next.name}站到了（還沒到，繼續坐）`, 2400);
        }
      }
    } else if (ride.phase === 'dwell') {
      if (ride.t >= DWELL_TIME) {
        ride.phase = 'run';
        ride.hop++;
        ride.t = 0;
      }
    } else if (ride.phase === 'arrive' && ride.t >= ARRIVE_TIME && !ride.done) {
      ride.done = true;
      game.life.addStat?.('metroRides');
      game._enterRoom(ride.to.entrances[0], 'arrive');
    }
    this._speed = speed * speedUp;
    this._offset = (this._offset + this._speed * dt) % LIGHT_GAP;
    for (const strip of this._tunnel.userData.lights) strip.position.z = strip.userData.z0 + this._offset;
    const stopped = ride.phase !== 'run';
    this._tunnel.userData.platform.visible = stopped;
    this._tunnel.userData.dark.visible = !stopped;
    if (stopped) this._tunnel.userData.setName(ride.at.name, ride.line.color);
  }

  _boardFor(ride) {
    const next = ride.stops[ride.hop];
    const left = ride.stops.length - ride.hop;
    const head = `GO 捷運${ride.line.name}・往 ${this._towards(ride)}`;
    if (ride.phase === 'arrive') return `${head}\n${ride.to.name}站到了，請下車`;
    if (ride.phase === 'dwell') return `${head}\n停靠：${ride.at.name}站｜下車站：${ride.to.name}（還有 ${left - 1} 站）`;
    return `${head}\n下一站：${next.name}｜下車站：${ride.to.name}（還有 ${left} 站）`;
  }

  _setBoard(text) {
    if (text === this._boardText) return;
    this._boardText = text;
    this.board.hidden = !text;
    if (!text) return;
    const [head, body] = text.split('\n');
    this.board.innerHTML = '';
    const a = document.createElement('div');
    a.className = 'transit-board-head';
    a.textContent = head;
    a.style.background = this.ride?.line.color ?? '#1f6fd1';
    const b = document.createElement('div');
    b.className = 'transit-board-body';
    b.textContent = body ?? '';
    this.board.append(a, b);
  }

  // ---------- 路上的出入口 ----------

  _buildEntrances(scene) {
    const list = this.entrances;
    const box = new BoxGeometry(1, 1, 1);
    const parts = {
      metal: new InstancedMesh(box, new MeshStandardMaterial({ color: '#3a4048', metalness: 0.5, roughness: 0.45 }), list.length * 6),
      glass: new InstancedMesh(box, new MeshStandardMaterial({ color: '#a9c6d6', metalness: 0.2, roughness: 0.1, transparent: true, opacity: 0.35, depthWrite: false }), list.length * 3),
      pit: new InstancedMesh(box, new MeshStandardMaterial({ color: '#202326', roughness: 0.9 }), list.length * 7),
      edge: new InstancedMesh(box, new MeshStandardMaterial({ color: '#f2c230', roughness: 0.6 }), list.length * 2),
    };
    const count = { metal: 0, glass: 0, pit: 0, edge: 0 };
    const o = new Object3D();
    const signs = new Map();
    const group = new Group();
    group.name = 'MetroEntrances';
    for (const door of list) {
      const { ax: x, az: z, y, nx, nz } = door;
      const tx = -nz;
      const tz = nx;
      const yaw = Math.atan2(nx, nz);
      // 局部座標 (u 沿著入口寬度, v 往馬路為正) 的方塊
      const put = (kind, u, v, y0, w, h, d) => {
        o.position.set(x + tx * u + nx * v, y + y0 + h / 2, z + tz * u + nz * v);
        o.rotation.set(0, yaw, 0);
        o.scale.set(w, h, d);
        o.updateMatrix();
        parts[kind].setMatrixAt(count[kind]++, o.matrix);
      };
      // 往下的樓梯（一階一階變暗）、兩邊的黃色警示邊
      for (let k = 0; k < 7; k++) put('pit', 0, -0.2 - k * 0.45, 0.005 - k * 0.002, 1.9, 0.03, 0.45);
      put('edge', -1.0, -1.7, 0, 0.12, 0.05, 3.4);
      put('edge', 1.0, -1.7, 0, 0.12, 0.05, 3.4);
      // 柱子、屋頂
      put('metal', -1.25, 0.25, 0, 0.1, 2.7, 0.1);
      put('metal', 1.25, 0.25, 0, 0.1, 2.7, 0.1);
      put('metal', -1.25, -3.5, 0, 0.1, 2.7, 0.1);
      put('metal', 1.25, -3.5, 0, 0.1, 2.7, 0.1);
      put('metal', 0, -1.6, 2.7, 2.8, 0.14, 4.3);
      put('metal', 0, 0.4, 2.55, 2.8, 0.45, 0.12); // 招牌的底板
      // 兩邊、後面的玻璃
      put('glass', -1.25, -1.6, 0, 0.05, 1.1, 3.7);
      put('glass', 1.25, -1.6, 0, 0.05, 1.1, 3.7);
      put('glass', 0, -3.5, 0, 2.5, 2.6, 0.05);
      // 站名牌（兩面）
      const station = door.mrt;
      if (!signs.has(station)) signs.set(station, entranceSign(station, door.exit));
      const sign = new Mesh(new PlaneGeometry(2.6, 0.4), signs.get(station));
      sign.position.set(x + nx * 0.47, y + 2.775, z + nz * 0.47);
      sign.rotation.y = yaw;
      group.add(sign);
    }
    for (const [kind, mesh] of Object.entries(parts)) {
      mesh.count = count[kind];
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = kind === 'metal';
      mesh.receiveShadow = kind !== 'glass';
      mesh.frustumCulled = false;
      mesh.renderOrder = kind === 'glass' ? 2 : 0;
      group.add(mesh);
    }
    scene.add(group);
    this.group = group;
  }

  // ---------- 車廂外面的隧道（坐車時加到室內場景） ----------

  _buildTunnel() {
    const group = new Group();
    group.name = 'MetroTunnel';
    const dark = new Group();
    const wallMat = new MeshStandardMaterial({ color: '#2b2d30', roughness: 0.95 });
    const lightMat = new MeshBasicMaterial({ color: '#fff4d6' });
    const lights = [];
    for (const side of [-1, 1]) {
      const wall = new Mesh(new BoxGeometry(0.2, 4.5, 40), wallMat);
      wall.position.set(side * 3.4, 1.2, -11);
      dark.add(wall);
      const cable = new Mesh(new BoxGeometry(0.08, 0.08, 40), new MeshStandardMaterial({ color: '#555a60' }));
      cable.position.set(side * 3.25, 1.6, -11);
      dark.add(cable);
      for (let i = 0; i < LIGHT_COUNT; i++) {
        const strip = new Mesh(new BoxGeometry(0.06, 0.12, 1.4), lightMat);
        strip.userData.z0 = 6 - i * LIGHT_GAP;
        strip.position.set(side * 3.25, 2.1, strip.userData.z0);
        lights.push(strip);
        dark.add(strip);
      }
    }
    group.add(dark);
    // 停靠時窗外的月台：月台門、牆上的站名
    const platform = new Group();
    const floorMat = new MeshStandardMaterial({ color: '#cfccc5', roughness: 0.8 });
    const wallLight = new MeshStandardMaterial({ color: '#eceae4', roughness: 0.7 });
    const stripe = new MeshStandardMaterial({ color: '#1f6fd1', roughness: 0.6 });
    const nameMat = new MeshBasicMaterial({ side: DoubleSide });
    for (const side of [-1, 1]) {
      const floor = new Mesh(new BoxGeometry(3, 0.1, 40), floorMat);
      floor.position.set(side * 3.2, -0.05, -11);
      const wall = new Mesh(new BoxGeometry(0.2, 4.5, 40), wallLight);
      wall.position.set(side * 4.8, 1.2, -11);
      const band = new Mesh(new BoxGeometry(0.22, 0.3, 40), stripe);
      band.position.set(side * 4.78, 2.4, -11);
      platform.add(floor, wall, band);
      for (const z of [-4, -15]) {
        const name = new Mesh(new PlaneGeometry(3.2, 0.8), nameMat);
        name.position.set(side * 4.68, 1.5, z);
        name.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
        platform.add(name);
      }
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
    group.userData = { lights, platform, dark, setName };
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
    const score = Math.min(free(door.ax, door.az, dx, dz, 6), 6) + 2 * Math.min(free(door.ax, door.az, -dx, -dz, 4), 4) + 1.5 * (dx * door.nx + dz * door.nz);
    if (!best || score > best.score) best = { score, dx, dz };
  }
  door.nx = best.dx;
  door.nz = best.dz;
  door.y = ground(door.ax, door.az);
}

/** 出入口上面的站名牌：線的顏色 + 站名 + 幾號出口 */
function entranceSign(station, exit) {
  return new MeshBasicMaterial({ map: textTexture([`Ⓜ 捷運${station.name}站`, `GO 捷運${station.line.name}`], station.line.color, 640, 100), side: DoubleSide, toneMapped: false });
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
