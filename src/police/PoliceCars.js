import { BoxGeometry, CanvasTexture, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, Vector3 } from 'three';

/**
 * [警察] 警車：開場時從城市裡的路邊停車借幾台轎車，漆成白色、加上車頂警示燈和車身的「警察」字樣，
 * 平常停在原地；有人被通緝時，從玩家看不到的地方（後面、遠一點的路上）出動，沿著真實道路追過去。
 *
 * - 追的時候不照交通規則（警車鳴笛開道），沿著導航用的道路網找路，離玩家很近時直接朝玩家開過去包夾。
 * - 卡住（撞到牆、路樹）就倒車再試；一直卡住或被甩得太遠，而且玩家看不到，就換到玩家附近另一條路上再追。
 * - 開到玩家附近，警察會下車用跑的追（Officers.js；cop.officer 不是 null 時車子停著等他）。
 * - 通緝撤銷後警車關掉警示燈、停下來，等玩家看不到時再回到原本停的地方。
 * 車子的物理、碰撞都和一般車一樣（VehicleSystem），玩家也搶得走（偷警車是犯罪）。
 */

export const COP_COUNT = 4; // 最多幾台警車（5 星時全部出動）
const COLOR = '#f3f5f7';
const ROUTE_EVERY = 0.9; // 每隔幾秒重新找一次路（目標在移動）
const DIRECT = 34; // 離目標這麼近（公尺）就直接朝目標開，不沿著路
const STUCK_TIME = 1.4; // 想開卻開不動這麼久（秒）：倒車一下
const BACK_TIME = 1.2;
const RESPAWN_FAR = 330; // 離玩家這麼遠（公尺）就換到附近的路上（玩家看不到時）
const RESPAWN_STUCK = 4; // 連續倒車這麼多次還是卡住：換地方
const SPAWN_MIN = 95; // 出動的地點離玩家多遠（公尺）
const SPAWN_MAX = 210;
const SIREN_RANGE = 220; // 警笛聽得到的距離
const NO_PROGRESS = 14; // 這麼久（秒）都沒有更接近目標 15 公尺：換到附近另一條路上（玩家看不到時）
const STOP_GAP = 5.5; // 追上停著的玩家時，停在離玩家這麼遠的地方（公尺，車子中心到中心）

const _dir = new Vector3();

/** 角度包在 -π～π */
function wrap(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function decalTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#163a8a';
  ctx.fillRect(0, 0, 512, 64);
  ctx.fillStyle = '#f2c230';
  ctx.fillRect(0, 50, 512, 8);
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 40px "Microsoft JhengHei", "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('警 察  POLICE  110', 256, 27);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

export class PoliceCars {
  constructor(game) {
    this.game = game;
    this.cops = [];
    this.group = new Group();
    this.group.name = 'PoliceCars';
    this._siren = null;
    this._blink = 0;
    this._near = [];
    const router = game.navigation?.router;
    this.router = router && game.world.graph ? router : null;
    this.edges = (game.world.graph?.edges ?? []).filter((e) => !e.internal && e.length > 25 && e.half >= 2.6 && !(e.road?.bridge || e.road?.layer > 0));
    this._take();
    game.scene.add(this.group);
  }

  get available() {
    return this.cops.length > 0 && this.router !== null && this.edges.length > 0;
  }

  /** 開場：借幾台路邊停的轎車當警車（離出生點遠的優先，玩家才不會看到車子變色） */
  _take() {
    const game = this.game;
    if (!game.world.graph) return;
    const p = game.player?.position ?? { x: 0, z: 0 };
    const b = game.world.playBounds;
    const inside = (car) => !b || (car.position.x > b.minX + 30 && car.position.x < b.maxX - 30 && car.position.z > b.minZ + 30 && car.position.z < b.maxZ - 30);
    const candidates = game.vehicles.cars.filter((car) => car.pool === 'parked' && !car.custom && inside(car) && (car.type === 'sedan' || car.type === 'hatch' || car.type === 'suv'));
    // 優先：警察局門口附近路邊停的車（警車停在警察局前面）；不夠的話用離玩家遠的車
    const stations = (game.world.doors ?? []).filter((door) => door.use === 'police');
    const pick = [];
    for (let round = 0; round < COP_COUNT && pick.length < COP_COUNT; round++) {
      for (const door of stations) {
        if (pick.length >= COP_COUNT) break;
        let best = null;
        let bestD = 160;
        for (const car of candidates) {
          if (pick.includes(car)) continue;
          const d = Math.hypot(car.position.x - door.ax, car.position.z - door.az) + (car.type === 'sedan' ? 0 : 40);
          if (d < bestD) {
            bestD = d;
            best = car;
          }
        }
        if (best) pick.push(best);
      }
    }
    const rest = candidates.filter((car) => !pick.includes(car)).sort((a, c) => Math.hypot(c.position.x - p.x, c.position.z - p.z) - Math.hypot(a.position.x - p.x, a.position.z - p.z));
    while (pick.length < COP_COUNT && rest.length) pick.push(rest.shift());
    const texture = pick.length ? decalTexture() : null;
    const decal = new MeshBasicMaterial({ map: texture, side: DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2 });
    const dark = new MeshBasicMaterial({ color: '#15171b' });
    for (const car of pick) {
      car.pool = 'police';
      game.vehicles.setColor(car, COLOR);
      // 警車比一般車快一點、重一點（撞得開路上的車）
      car.spec = { ...car.spec, topSpeed: (car.spec.topSpeed ?? 1) * 1.25, accel: (car.spec.accel ?? 1) * 1.35, mass: (car.spec.mass ?? 1) * 1.6 };
      car.mass = car.spec.mass;
      car.inertia = (car.mass * (car.spec.length ** 2 + car.spec.width ** 2)) / 12;
      const look = new Group();
      look.matrixAutoUpdate = false;
      const roof = car.spec.height;
      const bar = new Mesh(new BoxGeometry(1.15, 0.1, 0.26), dark);
      bar.position.set(0, roof + 0.05, 0.25);
      const red = new MeshBasicMaterial({ color: '#4a0a0a', toneMapped: false });
      const blue = new MeshBasicMaterial({ color: '#0a1a4a', toneMapped: false });
      const left = new Mesh(new BoxGeometry(0.5, 0.12, 0.22), red);
      left.position.set(-0.29, roof + 0.13, 0.25);
      const right = new Mesh(new BoxGeometry(0.5, 0.12, 0.22), blue);
      right.position.set(0.29, roof + 0.13, 0.25);
      const plate = new PlaneGeometry(Math.min(2.6, car.spec.length * 0.56), 0.3);
      const sideL = new Mesh(plate, decal);
      sideL.rotation.y = -Math.PI / 2;
      sideL.position.set(-(car.spec.width / 2 + 0.012), 0.72, 0.05);
      const sideR = new Mesh(plate, decal);
      sideR.rotation.y = Math.PI / 2;
      sideR.position.set(car.spec.width / 2 + 0.012, 0.72, 0.05);
      look.add(bar, left, right, sideL, sideR);
      this.group.add(look);
      // 停到警察局附近大馬路的路邊（寬的路才停，不擋車流）；找不到就停在原本的地方
      const door = stations[pick.indexOf(car) % Math.max(1, stations.length)];
      const curb = door ? this._curbNear(door, car) : null;
      if (curb) {
        car.place(curb.x, 0, curb.z, curb.yaw);
        car.followGround(game.vehicles.heightAt, 0, true);
        game.vehicles.refresh(car); // 停著（睡著）的車不會自己更新畫面上的位置
      }
      car.setHome();
      this.cops.push({
        car,
        look,
        red,
        blue,
        active: false, // 出動中
        home: { x: car.position.x, y: car.position.y, z: car.position.z, yaw: car.yaw },
        away: false, // 不在原本停的地方
        path: null,
        pathIndex: 0,
        routeTimer: 0,
        stuck: 0,
        back: 0,
        backs: 0,
        lastBack: 0,
      });
    }
  }

  /** 警察局門口附近、寬的路（單向兩線以上）的路邊：{ x, z, yaw }；找不到回傳 null */
  _curbNear(door, car) {
    const out = { x: 0, z: 0, tx: 1, tz: 0 };
    let best = null;
    for (const edge of this.edges) {
      if (edge.half < 5 || edge.length < 40) continue;
      for (let s = 15; s < edge.length - 15; s += 6) {
        edge.line.at(s, out);
        const d = Math.hypot(out.x - door.ax, out.z - door.az);
        if (d > 140 || (best && d >= best.d)) continue;
        // 路的右邊（單行道、雙向道都是靠右停）
        const side = edge.half - 1.15;
        const x = out.x - out.tz * side;
        const z = out.z + out.tx * side;
        if (this._blocked(x, z, car)) continue;
        best = { x, z, yaw: Math.atan2(-out.tx, -out.tz), d };
      }
    }
    return best;
  }

  /** 這台車是不是警車 */
  isCop(car) {
    return car?.pool === 'police';
  }

  /** 出動中的警車 */
  get active() {
    return this.cops.filter((cop) => cop.active);
  }

  /**
   * 每格畫面：want 台警車出動追 target（{ x, z } 玩家最後被看到的位置；null = 不追）；
   * seen：警察現在看得到玩家（直接衝過去）。stars 越多開越快
   */
  update(dt, { want, target, stars, playerPos, inside }) {
    const game = this.game;
    this._blink += dt;
    this.group.visible = !inside;
    let count = 0;
    for (const cop of this.cops) {
      const car = cop.car;
      if (car === game.vehicle) {
        // 被玩家搶走了：不再是出動中的警車
        cop.active = false;
        cop.away = true;
      } else if (cop.active && count < want) count++;
      else if (cop.active) this._dismiss(cop);
    }
    // 不夠就派新的
    for (const cop of this.cops) {
      if (count >= want || !target || !this.available) break;
      if (cop.active || cop.car === game.vehicle) continue;
      if (this._dispatch(cop, playerPos)) count++;
    }
    for (const cop of this.cops) {
      if (cop.car === game.vehicle) continue;
      if (cop.active && target && !inside) this._chase(cop, dt, target, stars, playerPos);
      else if (cop.active) this._holdStill(cop);
      else this._idle(cop, playerPos);
      this._updateLook(cop);
    }
    this._updateSiren(dt, playerPos, inside);
  }

  /** 全部收隊 */
  dismissAll() {
    for (const cop of this.cops) if (cop.active) this._dismiss(cop);
  }

  _dismiss(cop) {
    cop.active = false;
    cop.path = null;
    if (cop.car !== this.game.vehicle) this._holdStill(cop);
  }

  _holdStill(cop) {
    Object.assign(cop.car.controls, { throttle: 0, brake: 1, steer: 0, handbrake: false, autoBrake: true });
  }

  /** 沒出動：停著；離開原本的停車位、而且玩家看不到時，回到原本的地方 */
  _idle(cop, playerPos) {
    const car = cop.car;
    this._holdStill(cop);
    car.driven = false;
    if (!cop.away || cop.officer) return;
    const h = cop.home;
    if (this._visible(car.position.x, car.position.z, playerPos) || this._visible(h.x, h.z, playerPos)) return;
    if (this._blocked(h.x, h.z, car)) return;
    car.place(h.x, h.y, h.z, h.yaw);
    car.followGround(this.game.vehicles.heightAt, 0, true);
    this.game.vehicles.refresh(car);
    car.setHome();
    cop.away = false;
  }

  /** 從玩家看不到、離玩家 95～210 公尺的路上出動，車頭朝玩家 */
  _dispatch(cop, playerPos) {
    const spot = this._spawnSpot(playerPos, cop.car);
    if (!spot) return false;
    const car = cop.car;
    car.place(spot.x, 0, spot.z, spot.yaw);
    car.followGround(this.game.vehicles.heightAt, 0, true);
    car.wake();
    car.driven = true;
    cop.active = true;
    cop.away = true;
    cop.path = null;
    cop.routeTimer = 0;
    cop.stuck = 0;
    cop.back = 0;
    cop.backs = 0;
    cop.best = undefined;
    cop.progressTimer = 0;
    return true;
  }

  _spawnSpot(p, car) {
    const edges = this.edges;
    if (!edges.length) return null;
    const out = { x: 0, z: 0, tx: 1, tz: 0 };
    let best = null;
    for (let attempt = 0; attempt < 90; attempt++) {
      const edge = edges[Math.floor(Math.random() * edges.length)];
      const s = 6 + Math.random() * Math.max(0, edge.length - 12);
      edge.line.at(s, out);
      const d = Math.hypot(out.x - p.x, out.z - p.z);
      if (d < SPAWN_MIN || d > SPAWN_MAX) continue;
      // 車頭朝向玩家那一頭；靠右邊的車道
      const toward = (p.x - out.x) * out.tx + (p.z - out.z) * out.tz >= 0 ? 1 : -1;
      const tx = out.tx * toward;
      const tz = out.tz * toward;
      const side = edge.oneway ? 0 : Math.min(edge.half * 0.45, 2.2);
      const x = out.x - tz * side;
      const z = out.z + tx * side;
      if (this._visible(x, z, p)) continue;
      if (this._blocked(x, z, car)) continue;
      const score = Math.abs(d - 140);
      if (!best || score < best.score) best = { x, z, yaw: Math.atan2(-tx, -tz), score };
      if (score < 25) break;
    }
    return best;
  }

  /** 附近有別的車擋著 */
  _blocked(x, z, self) {
    for (const other of this.game.vehicles.query(x - 5, z - 5, x + 5, z + 5, this._near)) {
      if (other === self) continue;
      if (Math.hypot(other.position.x - x, other.position.z - z) < other.radius + self.radius * 0.8) return true;
    }
    return false;
  }

  /** 玩家（鏡頭）看不看得到這裡：夠近而且在鏡頭前面 */
  _visible(x, z, p) {
    const cam = this.game.camera;
    const dx = x - cam.position.x;
    const dz = z - cam.position.z;
    const d = Math.hypot(dx, dz);
    if (Math.hypot(x - p.x, z - p.z) < 40) return true;
    if (d > 260) return false;
    cam.getWorldDirection(_dir);
    return (dx * _dir.x + dz * _dir.z) / (d || 1) > 0.35;
  }

  _chase(cop, dt, target, stars, playerPos) {
    const car = cop.car;
    const c = car.controls;
    if (cop.officer) return this._holdStill(cop); // [警察追人] 警察下車追人了：車子停著等
    car.driven = true;
    const px = car.position.x;
    const pz = car.position.z;
    const toTarget = Math.hypot(target.x - px, target.z - pz);

    // 甩太遠或一直卡住：換到玩家附近另一條路上（玩家看不到的時候）
    const far = Math.hypot(playerPos.x - px, playerPos.z - pz) > RESPAWN_FAR;
    // 一直沒有更接近目標（例如卡在車陣裡）
    cop.progressTimer = (cop.progressTimer ?? 0) + dt;
    if (cop.best === undefined || toTarget < cop.best - 15) {
      cop.best = toTarget;
      cop.progressTimer = 0;
    }
    const jammed = cop.progressTimer > NO_PROGRESS && toTarget > DIRECT;
    if ((far || jammed || cop.backs >= RESPAWN_STUCK) && !this._visible(px, pz, playerPos)) {
      cop.best = undefined;
      cop.progressTimer = 0;
      if (this._dispatch(cop, playerPos)) return;
    }

    // 倒車中
    if (cop.back > 0) {
      cop.back -= dt;
      Object.assign(c, { throttle: 0, brake: 1, steer: -cop.backSteer, handbrake: false, autoBrake: false });
      return;
    }

    cop.routeTimer -= dt;
    if (toTarget > DIRECT && (cop.routeTimer <= 0 || !cop.path)) {
      cop.routeTimer = ROUTE_EVERY;
      cop.path = this.router.route(px, pz, target.x, target.z, false, { x: car.fx, z: car.fz });
      cop.pathIndex = 0;
    }

    // 要開往的點：近的時候直接衝向目標，遠的時候沿著路線往前看一段
    let aimX = target.x;
    let aimZ = target.z;
    const vf = car.forwardSpeed;
    if (toTarget > DIRECT && cop.path && cop.path.length > 1) {
      const path = cop.path;
      // 路線上離車子最近的點（只往前找）
      let bestI = cop.pathIndex;
      let bestD = Infinity;
      for (let i = cop.pathIndex; i < Math.min(path.length, cop.pathIndex + 12); i++) {
        const d = Math.hypot(path[i][0] - px, path[i][1] - pz);
        if (d < bestD) {
          bestD = d;
          bestI = i;
        }
      }
      cop.pathIndex = bestI;
      const look = 7 + Math.abs(vf) * 0.55;
      let i = bestI;
      while (i < path.length - 1 && Math.hypot(path[i][0] - px, path[i][1] - pz) < look) i++;
      aimX = path[i][0];
      aimZ = path[i][1];
    }

    const dx = aimX - px;
    const dz = aimZ - pz;
    const ahead = dx * car.fx + dz * car.fz;
    const right = dx * car.rx + dz * car.rz;
    const angle = Math.atan2(right, ahead);
    let steer = Math.max(-1, Math.min(1, -angle * 2.2));

    // 速度：直線開快，轉彎前減速；離目標很近時配合目標的速度（包夾、擋住）
    const base = 15 + stars * 2.6;
    let desired = base * Math.max(0.28, 1 - Math.abs(angle) / 1.3);
    if (toTarget < 20) {
      // 靠近時配合玩家的速度，停在玩家旁邊（車頭離玩家約 5 公尺），不要一直撞上去
      const targetSpeed = this.game.mode === 'driving' ? Math.abs(this.game.vehicle?.forwardSpeed ?? 0) : 0;
      desired = Math.min(desired, targetSpeed + Math.max(0, (toTarget - STOP_GAP) * 0.9));
    }
    // 目標在正後方：迴轉（大角度打滿方向盤、慢慢開）
    if (ahead < 0 && toTarget < 25) {
      steer = right > 0 ? -1 : 1;
      desired = Math.min(desired, 6);
    }

    let throttle = 0;
    let brake = 0;
    if (vf < desired - 0.5) throttle = Math.max(0.35, Math.min(1, (desired - vf) / 4));
    else if (vf > desired + 1.5) brake = Math.min(1, (vf - desired) / 5);
    Object.assign(c, { throttle, brake, steer, handbrake: false, autoBrake: false });

    // 卡住：想開卻開不動
    if (throttle > 0.3 && Math.abs(vf) < 1 && toTarget > 6) {
      cop.stuck += dt;
      if (cop.stuck > STUCK_TIME) {
        cop.stuck = 0;
        cop.back = BACK_TIME;
        cop.backSteer = steer || 1;
        cop.backs++;
        cop.lastBack = 0;
      }
    } else {
      cop.stuck = Math.max(0, cop.stuck - dt * 0.5);
      cop.lastBack += dt;
      if (cop.lastBack > 8) cop.backs = 0;
    }
  }

  /** 車頂警示燈：出動中紅藍交替閃；車身字樣貼著車子 */
  _updateLook(cop) {
    const car = cop.car;
    cop.look.matrix.copy(car.bodyMatrix);
    cop.look.matrixWorldNeedsUpdate = true;
    const on = cop.active;
    const phase = Math.floor(this._blink * 6) % 2 === 0;
    cop.red.color.set(on && phase ? '#ff2a2a' : '#4a0a0a');
    cop.blue.color.set(on && !phase ? '#2f6bff' : '#0a1a4a');
  }

  /** 警笛：最近的出動中警車越近越大聲，聲音高低來回變化 */
  _updateSiren(dt, p, inside) {
    const audio = this.game.audio;
    if (!audio?.ctx || !audio.master) return;
    let nearest = Infinity;
    if (!inside) for (const cop of this.cops) if (cop.active) nearest = Math.min(nearest, Math.hypot(cop.car.position.x - p.x, cop.car.position.z - p.z));
    const ctx = audio.ctx;
    if (!this._siren) {
      if (nearest === Infinity) return;
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      const gain = ctx.createGain();
      gain.gain.value = 0;
      osc.connect(gain).connect(audio.master);
      osc.start();
      this._siren = { osc, gain, t: 0 };
    }
    const s = this._siren;
    s.t += dt;
    const level = nearest === Infinity ? 0 : 0.11 * Math.max(0, 1 - nearest / SIREN_RANGE) ** 1.4;
    s.gain.gain.setTargetAtTime(level, ctx.currentTime, 0.15);
    // 台灣警車的「喔咿喔咿」：約每 0.9 秒高低一次
    const f = 720 + 380 * (0.5 + 0.5 * Math.sin(s.t * Math.PI * 2 * 1.1));
    s.osc.frequency.setTargetAtTime(f, ctx.currentTime, 0.03);
  }

  /** 小地圖的標記（出動中的警車：紅藍交替） */
  markers(out) {
    out.length = 0;
    const phase = Math.floor(this._blink * 3) % 2 === 0;
    for (const cop of this.cops) {
      if (!cop.active || cop.car === this.game.vehicle) continue;
      out.push({ x: cop.car.position.x, z: cop.car.position.z, color: phase ? '#ff4040' : '#3f7bff', label: '' });
    }
    return out;
  }
}

