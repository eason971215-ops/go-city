import { Vector3 } from 'three';
import { distanceToObb, circleVsObb } from '../physics/obb.js';
import { randomLook } from '../pedestrians/PedestrianModel.js';
import { CharacterModel } from '../player/CharacterModel.js';
import { completeLook, inUniform } from '../player/People.js';
import { clamp, dampAngle } from '../utils/math.js';
import { createRandom } from '../utils/random.js';

/**
 * [警察追人] 用腳追的警察。
 *
 * - 外面：警車開到你附近、你走路或車子停下來，警察就下車跑過來抓你；你開車跑掉或跑太遠，他跑回車上繼續開車追。
 *   人是借行人系統的（PedestrianSystem.borrow），穿警察制服；被車撞到會跌倒，爬起來再追。
 * - 室內：你躲進建築，警察過幾秒會從門口衝進來，在房間裡繞過家具追你（找路用小格子）。
 *   沒有出口的地方（行駛中的捷運、飛機）進不來，等你出來。
 */
const SPEED = 7; // 跑多快（公尺/秒；玩家走路 4.5、奔跑 9.5）
const INDOOR_SPEED = 5.6;
const DEPLOY = 24; // 警車離你這麼近就下車追
const GIVE_UP = 55; // 走路的你離他這麼遠：回車上開車追
const GRAB = 1.7; // 抓得到你的距離
const DOOR_GRAB = 1.2; // 你坐在停著的車上：警察離車身這麼近
const HIT_SPEED = 2.6; // 被車撞到這麼快會跌倒
const CELL = 0.4; // 室內找路的格子（公尺）
const UNIFORM = { shirt: '#7fa6d1', pants: '#1c2a44', accent: '#1c2a44' };

function body(x, y, z) {
  return { position: new Vector3(x, y, z), velocity: new Vector3(), moveDirection: new Vector3(), hasMoveInput: true, onGround: true, radius: 0.28, height: 1.7 };
}

export class Officers {
  constructor(police) {
    this.police = police;
    this.game = police.game;
    this.list = []; // 外面的：{ cop, ped, look, body, mode, ... }
    this.raid = null; // 室內的：{ room, timer, men, grid }
    this.rand = createRandom(1101);
    this._hit = { nx: 0, nz: 0, depth: 0, px: 0, pz: 0 };
    this._cars = [];
  }

  /** 有沒有警察抓著你 */
  get grabbing() {
    const game = this.game;
    const p = game.player.position;
    if (game.interiors.active) return Boolean(this.raid?.men.some((m) => !m.down && Math.hypot(m.body.position.x - p.x, m.body.position.z - p.z) < GRAB)); // [武器] 被打倒的不算
    if (game.mode === 'driving') {
      const car = game.vehicle;
      return Math.abs(car.forwardSpeed) < 2.5 && this.list.some((o) => !o.down && distanceToObb(car, o.body.position.x, o.body.position.z) < DOOR_GRAB);
    }
    if (game.mode !== 'onFoot') return false;
    return this.list.some((o) => !o.down && Math.hypot(o.body.position.x - p.x, o.body.position.z - p.z) < GRAB && Math.abs(o.body.position.y - p.y) < 2);
  }

  /** 還要幾秒警察才衝進來；進來了是 0；進不來是 null */
  get raidIn() {
    if (!this.raid?.exit) return null;
    return Math.max(0, this.raid.timer);
  }

  update(dt, chasing) {
    const game = this.game;
    if (this.raid && this.raid.room !== game.interiors.room) this._endRaid();
    if (game.interiors.active) {
      if (chasing) this._updateRaid(dt);
      return; // 在室內時外面暫停
    }
    if (chasing) this._deploy();
    for (let i = this.list.length - 1; i >= 0; i--) {
      if (!this._step(this.list[i], dt, chasing)) this._remove(i);
    }
  }

  /** 馬上全部收走（玩家被帶走了） */
  clear() {
    while (this.list.length) this._remove(this.list.length - 1);
    this._endRaid();
  }

  // ---------- 外面 ----------

  /** 警車到了、玩家跑不快：警察從駕駛座下車 */
  _deploy() {
    const game = this.game;
    if (game.mode !== 'onFoot' && game.mode !== 'driving') return;
    if (game.mode === 'driving' && Math.abs(game.vehicle.forwardSpeed) > 3) return;
    const p = game._worldPosition();
    for (const cop of this.police.cars?.active ?? []) {
      const { car } = cop;
      if (cop.officer || car === game.vehicle || Math.abs(car.forwardSpeed) > 4) continue;
      const d = Math.hypot(car.position.x - p.x, car.position.z - p.z);
      if (d > (cop.backs >= 2 ? DEPLOY * 1.8 : DEPLOY)) continue; // 卡住了就遠一點也下車
      for (const side of [-1, 1]) {
        const off = car.halfWidth + 0.45;
        const x = car.position.x + car.rx * off * side + car.fx * 0.3;
        const z = car.position.z + car.rz * off * side + car.fz * 0.3;
        if (!game.motor.fits(x, car.position.y, z, 0.28, 1.7)) continue;
        const look = inUniform(randomLook(this.rand, 26), UNIFORM);
        const ped = game.pedestrians?.borrow(x, z, look);
        if (!ped) return;
        const officer = { cop, ped, look, body: body(x, car.position.y, z), mode: 'chase', best: Infinity, stall: 0, path: null, pathTime: 0, time: 0, down: false };
        ped.yaw = car.yaw;
        cop.officer = officer;
        this.list.push(officer);
        game.audio?.door?.();
        break;
      }
    }
  }

  /** 一位警察的一格；回傳 false = 回到車上了（移走） */
  _step(o, dt, chasing) {
    const game = this.game;
    const { ped, body: b } = o;
    const pos = b.position;
    if (ped.look !== o.look) return false; // 被行人系統拿去用了
    if (o.down) {
      // 被車撞倒：跌倒、爬起來由行人系統演，站好再接著追
      if (ped.mode === 'down' || ped.mode === 'getup') return true;
      game.pedestrians.takeOver(ped, o.look);
      pos.set(ped.position.x, ped.position.y, ped.position.z);
      b.velocity.set(0, 0, 0);
      o.down = false;
    }
    if (this._hitByCar(o)) return true;

    const target = game._worldPosition();
    const driving = game.mode === 'driving';
    const toPlayer = Math.hypot(target.x - pos.x, target.z - pos.z);
    const car = o.cop.car;
    const toCar = Math.hypot(car.position.x - pos.x, car.position.z - pos.z);
    const fast = driving && Math.abs(game.vehicle.forwardSpeed) > 5 && toPlayer > 10;
    if (o.mode === 'chase' && (!chasing || fast || game.mode === 'flying' || toPlayer > GIVE_UP)) {
      o.mode = 'return';
      o.time = 0;
      o.path = null;
      o.best = Infinity;
    } else if (o.mode === 'return' && chasing && !fast && toPlayer < DEPLOY && game.mode !== 'flying') {
      o.mode = 'chase';
      o.best = Infinity;
    }
    o.time += dt;

    const back = o.mode === 'return';
    if (back && (toCar < car.halfWidth + 1.3 || car === game.vehicle || o.time > 9)) return false;
    const goal = back ? car.position : target;
    const distance = back ? toCar : toPlayer;
    // 直直跑過去；一直沒有更近（隔著房子）就沿著路繞
    if (distance < o.best - 1) {
      o.best = distance;
      o.stall = 0;
    } else o.stall += dt;
    if (o.path && (o.pathTime -= dt) <= 0) {
      o.path = null;
      o.best = distance;
      o.stall = 0;
    }
    if (!o.path && o.stall > 1.3 && distance > 4) {
      o.path = this.police.cars.router?.route(pos.x, pos.z, goal.x, goal.z, false) ?? null;
      o.step = 0;
      o.pathTime = 7;
      o.stall = 0;
    }
    let gx = goal.x;
    let gz = goal.z;
    if (o.path?.length) {
      while (o.step < o.path.length - 1 && Math.hypot(o.path[o.step][0] - pos.x, o.path[o.step][1] - pos.z) < 2.5) o.step++;
      [gx, gz] = o.path[o.step];
      if (o.step >= o.path.length - 1) o.path = null;
    }
    const stop = back ? 0 : driving ? 0 : 1;
    this._run(b, gx, gz, distance > stop ? SPEED + this.police.stars * 0.2 : 0, dt);
    for (const other of this.list) {
      // 警察之間不要疊在一起
      if (other === o) continue;
      const dx = pos.x - other.body.position.x;
      const dz = pos.z - other.body.position.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.01 && d < 0.8) {
        b.velocity.x += (dx / d) * 2;
        b.velocity.z += (dz / d) * 2;
      }
    }
    game.motor.move(b, dt);
    ped.position.x = pos.x;
    ped.position.y = pos.y;
    ped.position.z = pos.z;
    ped.vx = b.velocity.x;
    ped.vz = b.velocity.z;
    game.pedestrians._animate(ped, dt);
    if (!back && distance < 2.5) ped.yaw = dampAngle(ped.yaw, Math.atan2(pos.x - target.x, pos.z - target.z), 14, dt);
    return true;
  }

  _run(b, x, z, speed, dt) {
    const dx = x - b.position.x;
    const dz = z - b.position.z;
    const d = Math.hypot(dx, dz) || 1;
    const k = 1 - Math.exp(-9 * dt);
    b.moveDirection.set(dx / d, 0, dz / d);
    b.hasMoveInput = speed > 0;
    b.velocity.x += ((dx / d) * speed - b.velocity.x) * k;
    b.velocity.z += ((dz / d) * speed - b.velocity.z) * k;
  }

  /** 玩家開車撞到警察：跌倒，而且是犯罪 */
  _hitByCar(o) {
    const game = this.game;
    const car = game.mode === 'driving' ? game.vehicle : null;
    if (!car || car.speed < HIT_SPEED || Math.abs(car.position.y - o.body.position.y) > 2) return false;
    const p = o.body.position;
    const hit = circleVsObb(car, p.x, p.z, 0.45, this._hit);
    if (!hit) return false;
    const closing = car.vx * hit.nx + car.vz * hit.nz;
    if (closing < HIT_SPEED) return false;
    o.ped.act = null;
    game.pedestrians._knockDown(o.ped, car, hit, closing);
    o.down = true;
    if (!(game.passenger && car.ai)) this.police.report('hitCop');
    return true;
  }

  _remove(i) {
    const [o] = this.list.splice(i, 1);
    if (o.cop.officer === o) o.cop.officer = null;
    if (o.ped.look !== o.look) return;
    o.ped.act = null;
    o.ped.mode = 'walk';
    o.ped.active = false; // 行人系統會把他換成別的路人，放到別的地方
  }

  // ---------- 室內 ----------

  _updateRaid(dt) {
    const game = this.game;
    const { interiors } = game;
    if (!this.raid) {
      const exit = interiors.variant === 'jail' || interiors.variant === 'train' || interiors.door.flight ? null : (interiors.stations.find((s) => s.action === 'exit') ?? null);
      // 警察離門口越近，越快衝進來
      const p = game._worldPosition();
      let near = 200;
      for (const cop of this.police.cars?.active ?? []) near = Math.min(near, Math.hypot(cop.car.position.x - p.x, cop.car.position.z - p.z));
      for (const o of this.list) near = Math.min(near, Math.hypot(o.body.position.x - p.x, o.body.position.z - p.z));
      this.raid = { room: interiors.room, exit, timer: clamp(near / 7, 5, 25), men: [], grid: null };
    }
    const raid = this.raid;
    if (!raid.exit) return;
    if (raid.timer > 0) {
      raid.timer -= dt;
      if (raid.timer > 0) return;
      this._burstIn(raid);
    }
    const target = game.player.position;
    for (const man of raid.men) {
      if (man.down) continue; // [武器] 被打倒了（WeaponSystem 控制倒下、爬起來）
      man.think -= dt;
      if (man.think <= 0) {
        man.think = 0.1;
        man.next = this._indoorStep(raid.grid, man.body.position, target);
      }
      const p = man.body.position;
      const d = Math.hypot(target.x - p.x, target.z - p.z);
      const to = d < 1.5 || !man.next ? target : man.next;
      this._run(man.body, to.x, to.z, d > 0.9 ? INDOOR_SPEED : 0, dt);
      game.motor.move(man.body, dt);
      man.model.update(dt, man.body);
      if (d < 1.5) man.model.root.rotation.y = Math.atan2(p.x - target.x, p.z - target.z);
    }
  }

  /** 從門口衝進來（三星以上來兩個人） */
  _burstIn(raid) {
    const game = this.game;
    raid.grid = this._indoorGrid(game.interiors.bounds);
    const looks = [];
    const n = this.police.stars >= 3 ? 2 : 1;
    for (let i = 0; i < n; i++) {
      const colors = completeLook({ uniform: true, top: 'shirt', jacket: UNIFORM.shirt, pants: UNIFORM.pants, collar: UNIFORM.accent, backpack: null }, this.rand, looks);
      looks.push(colors);
      const model = new CharacterModel({ colors });
      const b = body(raid.exit.x + (i ? 0.7 : 0), game.player.position.y, raid.exit.z);
      model.root.position.copy(b.position);
      game.interiors.scene.add(model.root);
      raid.men.push({ model, body: b, think: 0, next: null });
    }
    game.audio?.door?.();
    game.hud.showToast('警察衝進來抓你了！', 2600);
  }

  /** 房間切成小格子，記下哪些格子站得下人 */
  _indoorGrid(bounds) {
    const { motor } = this.game;
    const y = this.game.player.position.y;
    const w = Math.floor((bounds.maxX - bounds.minX) / CELL) + 1;
    const h = Math.floor((bounds.maxZ - bounds.minZ) / CELL) + 1;
    const free = new Uint8Array(w * h);
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) free[j * w + i] = motor.fits(bounds.minX + i * CELL, y, bounds.minZ + j * CELL, 0.28, 1.7) ? 1 : 0;
    return { x: bounds.minX, z: bounds.minZ, w, h, free, dist: new Int32Array(w * h), queue: new Int32Array(w * h) };
  }

  _cell(grid, p) {
    // 站的那一格剛好貼著家具：用旁邊最近的空格
    const ci = Math.round((p.x - grid.x) / CELL);
    const cj = Math.round((p.z - grid.z) / CELL);
    for (let r = 0; r < 4; r++) {
      for (let j = cj - r; j <= cj + r; j++) {
        for (let i = ci - r; i <= ci + r; i++) {
          if (i >= 0 && j >= 0 && i < grid.w && j < grid.h && grid.free[j * grid.w + i]) return j * grid.w + i;
        }
      }
    }
    return -1;
  }

  /** 從玩家往外一圈一圈算距離，回傳警察接下來要走到的點（往前 3 格） */
  _indoorStep(grid, from, to) {
    const start = this._cell(grid, to);
    let at = this._cell(grid, from);
    if (start < 0 || at < 0) return null;
    const { w, h, free, dist, queue } = grid;
    dist.fill(-1);
    dist[start] = 0;
    queue[0] = start;
    let tail = 1;
    for (let head = 0; head < tail && dist[at] < 0; head++) {
      const c = queue[head];
      const i = c % w;
      for (const n of [i > 0 ? c - 1 : -1, i < w - 1 ? c + 1 : -1, c - w, c + w]) {
        if (n < 0 || n >= w * h || !free[n] || dist[n] >= 0) continue;
        dist[n] = dist[c] + 1;
        queue[tail++] = n;
      }
    }
    if (dist[at] < 0) return null;
    for (let k = 0; k < 3 && dist[at] > 0; k++) {
      const i = at % w;
      for (const n of [i > 0 ? at - 1 : -1, i < w - 1 ? at + 1 : -1, at - w, at + w]) {
        if (n >= 0 && n < w * h && dist[n] === dist[at] - 1) {
          at = n;
          break;
        }
      }
    }
    return { x: grid.x + (at % w) * CELL, z: grid.z + Math.floor(at / w) * CELL };
  }

  _endRaid() {
    if (!this.raid) return;
    for (const man of this.raid.men) {
      man.model.root.removeFromParent();
      man.model.dispose();
    }
    this.raid = null;
  }

  /** 小地圖的標記 */
  markers(out) {
    for (const o of this.list) out.push({ x: o.body.position.x, z: o.body.position.z, color: '#7fb0ff', label: '' });
    return out;
  }
}
