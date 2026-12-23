import { Mesh, Quaternion, Vector3 } from 'three';
import { DoorRig, doorsOf } from './DoorRig.js';
import { seatEye, seatsFor } from './Seats.js';
import { PLAYER_RIDER } from './VehicleSystem.js';
import { randomLook } from '../pedestrians/PedestrianModel.js';
import { HEAD_SIZE, NECK, bake, part } from '../player/Anatomy.js';
import { AUTOPILOT_REST, DRAGGED, DRIVING, GRAB, HANDS_UP, PULL, PUSH, REACH, RIDING, SCARED_SEAT, SEATED, STAND, applyPose, mixPose, pose, stepIn, swingOver, walkPose } from '../player/Poses.js';
import { inUniform } from '../player/People.js';
import { createRandom } from '../utils/random.js';
import { clamp, dampAngle, lerp, wrapAngle } from '../utils/math.js';

/**
 * [上下車] 上車、下車、搶車、綁架的動作。
 *
 * - 上車：走到車門邊 → 打開車門 → 彎腰坐進去 → 關門；機車是戴上安全帽、跨上去
 * - 搶車：打開駕駛座的門，把原本的司機拉下來（跌在地上，爬起來跑走），再坐進去；機車的騎士被推下車
 * - 綁架：玩家下車、抓住路人、押到後座的門邊推進去，再回到駕駛座；人質坐在車上看得到
 * - 下車、放人：反過來
 *
 * 每一段動作是一個 generator（每格畫面跑到下一個 yield）。演司機和人質的是路上行人系統的人
 * （PedestrianSystem.borrow／takeOver／giveBack），所以從頭到尾是同一個人，跌倒後會自己爬起來跑走。
 * 動作進行中 game._busy 是 true（角色不能動、按鍵不觸發；再按一次 F 可以加快）。
 */

const WALK = 2.6; // 走到車門邊的速度（公尺／秒）
const HURRY = 4; // 搶車、綁架時
const DETACH_DISTANCE = 40; // 下車後離多遠，車子換回一般的（看不到車內的）版本
const HOSTAGE_ESCAPE = 60; // 玩家丟下車子離這麼遠，人質自己逃走
const GAP = 0.48; // 站在門邊時離車身多遠
const REAR_RIDER = pose({ hipL: 1.45, hipR: 1.45, kneeL: -1.38, kneeR: -1.38, armL: 0.38, armR: 0.38, outL: 0.12, outR: 0.12, elbowL: 0.85, elbowR: 0.85, y: 0.58, lean: 0.04 });
const HELMET_HANDS = pose({ armL: 2.5, armR: 2.5, outL: -0.15, outR: -0.15, elbowL: 1.0, elbowR: 1.0 });

const _v = new Vector3();
const _q = new Quaternion();
const _eye = [0, 0, 0];
const smooth = (t) => t * t * (3 - 2 * t);
const lerpYaw = (a, b, t) => a + wrapAngle(b - a) * t;

/** 演員：玩家（ped = null）或一位路人。位置是腳底的世界座標 */
class Actor {
  constructor(game, ped = null) {
    this.game = game;
    this.ped = ped;
    const p = ped ? ped.position : game.player.position;
    this.x = p.x;
    this.y = p.y;
    this.z = p.z;
    this.yaw = ped ? ped.yaw : game.character.root.rotation.y;
    this.quaternion = null; // 坐在車上時跟著車身傾斜
    this.pose = { ...STAND };
    this.phase = 0;
    this.seated = 0; // 0 站著～1 坐好（第一人稱鏡頭的高度用）
  }

  apply() {
    const { ped, game } = this;
    if (ped) {
      ped.position.x = this.x;
      ped.position.y = this.y;
      ped.position.z = this.z;
      ped.yaw = this.yaw;
      ped.act.pose = this.pose;
      ped.act.quaternion = this.quaternion;
      return;
    }
    const { character } = game;
    if (character._umbrella) character._umbrella.visible = false; // [我的東西] 上下車時收傘
    applyPose(game.boarding.playerRig, this.pose);
    character.root.position.set(this.x, this.y, this.z);
    if (this.quaternion) character.root.quaternion.copy(this.quaternion);
    else character.root.rotation.set(0, this.yaw, 0);
  }
}

export class Boarding {
  constructor(game) {
    this.game = game;
    this.rig = new DoorRig(game);
    this.rand = createRandom(5519);
    this.player = null; // 動作中的玩家（Actor）
    this.riders = []; // 坐在車上的人：{ actor, car, seat, side, pose, hostage }
    this._script = null;
    this._background = []; // 不擋玩家的動作（下車後車門自己關上）
    this._loose = new Set(); // 正在演、還沒坐好也還沒放走的路人
    this._holding = new Set(); // 這些車先停著等
    this._dt = 0;
    this._fast = 1;
    this._blend = null;
    const c = game.character;
    this.playerRig = {
      hips: [c.leftLeg.hip, c.rightLeg.hip],
      knees: [c.leftLeg.knee, c.rightLeg.knee],
      shoulders: [c.leftArm.shoulder, c.rightArm.shoulder],
      elbows: [c.leftArm.elbow, c.rightArm.elbow],
      body: c.body,
      torso: c.torso,
    };
    this.helmet = new Mesh(bake(part('helmet'), PLAYER_RIDER.helmet), c._material);
    this.helmet.castShadow = true;
    this.helmet.visible = false;
    this.helmet.scale.setScalar(HEAD_SIZE);
    this.helmet.position.set(...NECK).multiplyScalar(1 - HEAD_SIZE); // 和頭一樣以脖子為中心放大
    c.headInner.add(this.helmet);
    this._stowed = false;
    this._riding = null; // 正在騎的機車（主角自己演騎士）
    this.animated = false; // 最近一次上車有沒有演動作（P1 超跑用：車門要不要再開一次）
  }

  /** 正在演上下車（角色不能動） */
  get active() {
    return this._script !== null;
  }

  // ---------- 開始一段動作 ----------

  /** 上車；done：坐好之後呼叫。沒有地方可以站（四周都擋住）就回傳 false，由 Game 直接上車 */
  board(car, seat, done) {
    if (this.active) return true;
    const door = this._doorFor(car, seat);
    if (!door) return false;
    this._start(this._board(car, seat, door, done));
    return true;
  }

  /** 下車到 spot；回傳 false 表示這個位置不在車門旁邊，由 Game 直接下車 */
  exit(car, seat, spot) {
    if (this.active) return true;
    const side = this._sideOf(car, spot);
    if (!side || (car.spec.kind === 'bus' && side < 0)) return false;
    this._start(this._exit(car, seat, side, spot));
    return true;
  }

  /** 綁架：玩家下車把 ped 押上車；grabbed：抓到人的那一刻呼叫 */
  kidnap(car, ped, grabbed) {
    if (this.active) return false;
    const { vehicles, motor, player } = this.game;
    const spot = vehicles.findExitSpot(car, motor, player.radius, player.height, 'driver');
    const side = spot && this._sideOf(car, spot);
    if (!side) return false;
    this._start(this._kidnap(car, ped, side, spot, grabbed));
    return true;
  }

  /** 放人：人質自己開門下車跑走。回傳 false 表示沒有人質坐在車上 */
  release(done) {
    const rider = this.riders.find((r) => r.hostage);
    if (!rider || this.active) return false;
    this._start(this._release(rider, done));
    return true;
  }

  /** 人質坐的那台車（沒有就是 null） */
  get hostageCar() {
    return this.riders.find((r) => r.hostage)?.car ?? null;
  }

  _start(script) {
    this._fast = 1;
    this._elapsed = 0;
    this._script = script;
    this._dt = 0;
    this._step();
  }

  _step() {
    if (this._script && this._script.next().done) {
      this._script = null;
      this._endPlayer();
    }
  }

  /** 中斷（昏倒、被逮捕、被搬到別的地方） */
  cancel() {
    this._script = null;
    this._background.length = 0;
    this._holding.clear();
    for (const actor of [...this._loose]) this._free(actor, actor.x, actor.z);
    for (const name of Object.keys(this.rig.open)) this.rig.setDoor(name, 0);
    this._endPlayer();
  }

  _endPlayer() {
    if (!this.player) return;
    this.player = null;
    this.helmet.visible = false;
    this._restCharacter();
  }

  /** 角色的關節還原（走路的動作只會寫一部分的角度） */
  _restCharacter() {
    const { character } = this.game;
    for (const hip of this.playerRig.hips) hip.rotation.set(0, 0, 0);
    character.root.rotation.set(0, character._facing, 0);
    character.setPose('stand');
  }

  // ---------- 每格畫面 ----------

  /** 車流的司機決定油門之後、車輛物理之前：正在上下車的車子停著等 */
  hold() {
    for (const car of this._holding) {
      Object.assign(car.controls, { throttle: 0, brake: 0, steer: 0, handbrake: true, autoBrake: true });
      if (car.speed < 1.2) {
        car.vx = 0;
        car.vz = 0;
        car.yawRate = 0;
      }
    }
  }

  /** 動作進行中：取代 Game 的走路／開車更新 */
  update(dt, mouse) {
    const { game } = this;
    const { input, player } = game;
    this._elapsed += dt;
    if (this._elapsed > 0.3 && input.wasPressed('KeyF')) this._fast = 2.2; // 開始的那一下 F 不算
    const driving = game.mode === 'driving';
    if (driving) game.vehicleRig.look(mouse.x, mouse.y);
    else player.look(mouse.x, mouse.y);
    game.vehicles.update(dt);
    if (driving) {
      player.position.copy(game.vehicle.position);
      player.velocity.set(0, 0, 0);
    }
    this._dt = dt * this._fast;
    this._step();
    const actor = this.player;
    if (actor && game.mode === 'onFoot') {
      // 鏡頭跟著玩家：站著時在腳的位置，坐進車裡時眼睛要剛好在座位的高度
      const seatY = actor.y + 1.255 - game.firstPersonRig.eyeHeight;
      player.position.set(actor.x, lerp(actor.y, seatY, actor.seated), actor.z);
      player.velocity.set(0, 0, 0);
      if (game.view === 'first') player.yaw = dampAngle(player.yaw, actor.yaw, 7, dt);
    }
  }

  /** 每格畫面都要（在行人更新之前）：背景動作、車上的人跟著車子、換車 */
  tick(dt) {
    const { game, rig } = this;
    if (this._background.length) {
      this._dt = dt;
      this._background = this._background.filter((script) => !script.next().done);
    }
    const car = game.mode === 'driving' ? game.vehicle : null;
    if (car && !this.active && car.spec.kind !== 'scooter' && !rig.ready(car)) this._attach(car);
    const p = game.player.position;
    if (rig.car && rig.car !== car && !this.active && this._background.length === 0) {
      if (Math.hypot(rig.car.position.x - p.x, rig.car.position.z - p.z) > DETACH_DISTANCE) this._attach(null);
    }
    rig.sync();
    for (const rider of [...this.riders]) {
      if (rider.hostage && !this.active) {
        const far = Math.hypot(rider.car.position.x - p.x, rider.car.position.z - p.z) > HOSTAGE_ESCAPE;
        if (far || !game.police?.hostage) {
          // 玩家昏倒、被逮捕，或把車子丟下走遠了：人質自己下車逃走
          this._dropRider(rider);
          if (far && game.police?.hostage) {
            game.police.hostage = null;
            game.hud.showToast('你走遠了，人質趁機逃走了', 2600);
          }
          continue;
        }
      }
      this._sit(rider.actor, rider.car, rider.seat, rider.side, rider.pose);
      rider.actor.apply();
    }
    for (const actor of this._loose) actor.apply();
  }

  /** 換一台車用「看得到車內」的版本；原本那台車上的司機收起來 */
  _attach(car) {
    if (this.rig.ready(car)) return;
    for (const rider of [...this.riders]) {
      if (rider.hostage || rider.car === car) continue;
      this.riders.splice(this.riders.indexOf(rider), 1);
      rider.actor.ped.act = null;
      rider.actor.ped.active = false;
    }
    if (car) this.rig.attach(car);
    else this.rig.detach();
  }

  /** 角色的畫面（Game._updateCharacter 之後）：動作中的玩家；第三人稱開車時看得到自己坐在車裡 */
  updateCharacter() {
    const { game } = this;
    const { character } = game;
    const third = game.view === 'third';
    if (this.player) {
      character.visible = third;
      this.player.apply();
      return;
    }
    const car = game.mode === 'driving' ? game.vehicle : null;
    // 自己騎機車、看得到自己的時候：批次裡的騎士換成真正的主角
    const riding = car && third && car.spec.kind === 'scooter' && game.seat === 'driver' ? car : null;
    if (riding !== this._riding) {
      if (this._riding) this._hideRider(this._riding, false);
      if (riding) this._hideRider(riding, true);
      this._riding = riding;
    }
    this.helmet.visible = car?.spec.kind === 'scooter';
    if (car && third && (riding || car.custom || (this.rig.car === car && this.rig.body))) {
      this._seat ??= new Actor(game);
      const driver = game.seat === 'driver';
      // [自動駕駛] 自動駕駛中（機車除外）：雙手離開方向盤放在腿上，慢慢移過去
      const off = driver && !riding ? (game.autopilot?.handsOff ?? 0) : 0;
      const drivePose = off > 0 ? mixPose(DRIVING, AUTOPILOT_REST, off, (this._restPose ??= pose())) : DRIVING;
      this._sit(this._seat, car, game.seat, driver ? -1 : 1, riding ? RIDING : driver ? drivePose : SEATED);
      this._seat.apply();
      character.visible = true;
      this._stowed = true;
    } else if (this._stowed) {
      this._stowed = false;
      this._restCharacter();
    }
  }

  // ---------- 鏡頭 ----------

  /** 接下來的鏡頭從現在的位置滑過去（走路 ↔ 開車的鏡頭不一樣） */
  blendCamera(seconds = 0.6) {
    const { camera } = this.game;
    this._blend = { t: 0, seconds, position: camera.position.clone(), quaternion: camera.quaternion.clone() };
  }

  updateCamera(dt) {
    const b = this._blend;
    if (!b) return;
    b.t += dt / b.seconds;
    if (b.t >= 1) {
      this._blend = null;
      return;
    }
    const { camera } = this.game;
    const k = smooth(b.t);
    camera.position.lerpVectors(b.position, camera.position, k);
    _q.copy(camera.quaternion);
    camera.quaternion.slerpQuaternions(b.quaternion, _q, k);
  }

  // ---------- 位置 ----------

  /** 車身座標（x 右、z 後）→ 世界座標，y 是地面 */
  _world(car, lx, lz) {
    const x = car.position.x + car.rx * lx - car.fx * lz;
    const z = car.position.z + car.rz * lx - car.fz * lz;
    return { x, y: this._ground(x, z, car.position.y), z };
  }

  _local(car, p) {
    const dx = p.x - car.position.x;
    const dz = p.z - car.position.z;
    return { x: dx * car.rx + dz * car.rz, z: -(dx * car.fx + dz * car.fz) };
  }

  _ground(x, z, y) {
    return this.game.motor.groundHeight(x, z, y + 0.6, 0.15);
  }

  /** 站在 side 那一邊、面向車子的角度 */
  _facing(car, side) {
    return car.yaw + (side * Math.PI) / 2;
  }

  _sideOf(car, spot) {
    const l = this._local(car, spot);
    return Math.abs(l.x) > car.halfWidth + 0.1 && Math.abs(l.x) < car.halfWidth + 1 ? Math.sign(l.x) : 0;
  }

  /** 坐某個座位要從哪一扇門上車；都沒地方站回傳 null。onlySide：只看這一邊 */
  _doorFor(car, seat, onlySide = 0) {
    const { kind } = car.spec;
    const { motor, player } = this.game;
    let sides = seat === 'driver' ? [-1, 1] : [1, -1];
    if (kind === 'bus') sides = [1];
    else if (kind === 'scooter') sides = this._local(car, player.position).x > 0 ? [1, -1] : [-1, 1];
    if (onlySide) sides = [onlySide];
    for (const side of sides) {
      const door = this._door(car, seat, side);
      const p = this._world(car, side * (car.halfWidth + GAP), door.z);
      if (Math.abs(p.y - car.position.y) < 1 && motor.fits(p.x, p.y, p.z, player.radius * 0.8, player.height)) return door;
    }
    return null;
  }

  /** { side, name 車門名字、z 站在門邊的位置（車身座標） } */
  _door(car, seat, side) {
    const { kind } = car.spec;
    if (kind === 'scooter') return { side, name: null, z: 0.28 };
    const name = `${seat === 'rear' && kind !== 'bus' ? 'R' : 'F'}${side < 0 ? 'L' : 'R'}`;
    const frame = doorsOf(car).find((d) => d.name === name);
    if (kind === 'bus') return { side, name, z: (frame.z0 + frame.z1) / 2 };
    return { side, name, z: frame ? frame.z1 - 0.12 : car.model.cabin.eye[2] + 0.2 };
  }

  /** 這個座位上的人，腳底的位置（車身座標） */
  _seatRoot(car, seat, side) {
    const { cabin } = car.model;
    if (car.spec.kind === 'scooter') return seat === 'driver' ? [0, 0.47, 0.3] : [0, cabin.eye[1] - 1.18, cabin.eye[2] + 0.42];
    seatEye(car, seat, _eye);
    const x = seat === 'rear' && car.spec.kind !== 'bus' ? side * Math.abs(cabin.eye[0]) : _eye[0];
    return [x, _eye[1] - 1.255, _eye[2] - 0.02];
  }

  /** 坐好：跟著車身的位置和傾斜 */
  _sit(actor, car, seat, side, target) {
    _v.fromArray(this._seatRoot(car, seat, side)).applyMatrix4(car.bodyMatrix);
    actor.x = _v.x;
    actor.y = _v.y;
    actor.z = _v.z;
    actor.yaw = car.yaw;
    actor.quaternion ??= new Quaternion();
    actor.quaternion.setFromRotationMatrix(car.bodyMatrix);
    actor.seated = 1;
    Object.assign(actor.pose, { legL: 0, legR: 0 }, target);
  }

  /** 從 from 繞過車子走到 (gx, gz)（車身座標）要經過哪些點（世界座標） */
  _path(car, from, gx, gz) {
    const w = car.halfWidth;
    const h = car.halfLength;
    const nodes = [this._local(car, from), { x: gx, z: gz }];
    for (const a of [-1, 1]) for (const b of [-1, 1]) nodes.push({ x: a * (w + 0.5), z: b * (h + 0.5) });
    // 線段有沒有穿過車子（稍微放大的長方形）
    const crosses = (p, q) => {
      let t0 = 0;
      let t1 = 1;
      for (const [a, d, m] of [
        [p.x, q.x - p.x, w + 0.12],
        [p.z, q.z - p.z, h + 0.12],
      ]) {
        if (Math.abs(d) < 1e-6) {
          if (Math.abs(a) > m) return false;
          continue;
        }
        const u = (-m - a) / d;
        const v = (m - a) / d;
        t0 = Math.max(t0, Math.min(u, v));
        t1 = Math.min(t1, Math.max(u, v));
      }
      return t0 < t1;
    };
    const cost = nodes.map(() => Infinity);
    const prev = nodes.map(() => -1);
    const done = nodes.map(() => false);
    cost[0] = 0;
    for (;;) {
      let i = -1;
      for (let k = 0; k < nodes.length; k++) if (!done[k] && cost[k] < Infinity && (i < 0 || cost[k] < cost[i])) i = k;
      if (i < 0 || i === 1) break;
      done[i] = true;
      for (let k = 0; k < nodes.length; k++) {
        if (done[k] || crosses(nodes[i], nodes[k])) continue;
        const c = cost[i] + Math.hypot(nodes[i].x - nodes[k].x, nodes[i].z - nodes[k].z);
        if (c < cost[k]) {
          cost[k] = c;
          prev[k] = i;
        }
      }
    }
    const path = [];
    if (cost[1] < Infinity) for (let k = 1; k > 0; k = prev[k]) path.unshift(nodes[k]);
    else path.push(nodes[1]);
    return path.map((p) => this._world(car, p.x, p.z));
  }

  /** 車子 side 那一邊往外的速度（跌倒的方向） */
  _outward(car, side, speed) {
    return { vx: car.rx * side * speed - car.fx * 0.6, vz: car.rz * side * speed - car.fz * 0.6 };
  }

  // ---------- 動作的零件（generator）----------

  *_tween(seconds, fn) {
    let t = 0;
    while (t < 1) {
      t = Math.min(1, t + this._dt / seconds);
      fn(t);
      yield;
    }
  }

  /** 同時進行好幾段，全部演完才往下 */
  *_all(...scripts) {
    let left = scripts;
    while (left.length) {
      left = left.filter((script) => !script.next().done);
      if (left.length) yield;
    }
  }

  *_walk(actor, points, speed, arms = null) {
    actor.quaternion = null;
    actor.seated = 0;
    const start = { ...actor.pose };
    let blend = 0;
    for (const p of points) {
      for (let guard = 0; guard < 400; guard++) {
        const dx = p.x - actor.x;
        const dz = p.z - actor.z;
        const d = Math.hypot(dx, dz);
        const step = speed * this._dt;
        if (d <= Math.max(step, 0.03)) break;
        actor.x += (dx / d) * step;
        actor.z += (dz / d) * step;
        actor.y += (this._ground(actor.x, actor.z, actor.y) - actor.y) * Math.min(1, this._dt * 14);
        actor.yaw = dampAngle(actor.yaw, Math.atan2(-dx, -dz), 12, this._dt);
        const before = actor.phase % Math.PI;
        actor.phase += this._dt * (0.9 + 0.11 * speed) * Math.PI * 2;
        if (!actor.ped && before < Math.PI / 2 && actor.phase % Math.PI >= Math.PI / 2) this.game.audio.footstep(speed > 3, this.game.weather?.rain ?? 0);
        blend = Math.min(1, blend + this._dt * 7);
        walkPose(actor.phase, clamp((speed - 2.8) / 3, 0, 1), actor.pose, arms);
        if (blend < 1) mixPose(start, { ...actor.pose }, blend, actor.pose);
        yield;
      }
    }
  }

  /** 換成另一個姿勢（可以同時轉身、走一小步到 at） */
  *_to(actor, target, seconds, { yaw = null, at = null } = {}) {
    const from = { ...actor.pose };
    const { yaw: yaw0, x, y, z } = actor;
    yield* this._tween(seconds, (t) => {
      const k = smooth(t);
      mixPose(from, target, k, actor.pose);
      if (yaw !== null) actor.yaw = lerpYaw(yaw0, yaw, k);
      if (!at) return;
      actor.x = lerp(x, at.x, k);
      actor.y = lerp(y, at.y, k);
      actor.z = lerp(z, at.z, k);
    });
  }

  *_swingDoor(name, open, seconds = 0.4) {
    if (!name) return;
    const { rig, game } = this;
    if (rig.car?.spec.custom === 'p1') seconds = open ? 0.8 : 0.5; // 蝴蝶門開得比較慢
    const from = rig.open[name] ?? 0;
    if (open) game.audio.door();
    yield* this._tween(seconds, (t) => rig.setDoor(name, lerp(from, open ? 1 : 0, smooth(t))));
    if (!open) game.audio.door();
  }

  /**
   * 站在門邊（stand）↔ 坐在座位上。out：下車（倒著演）；middle：中間的兩個姿勢；final：坐好的姿勢
   */
  *_through(actor, car, seat, side, stand, { out = false, seconds = 0.8, final = SEATED, middle = null } = {}) {
    if (car.spec.kind === 'bus') {
      yield* this._throughBus(actor, car, seat, stand, out, final);
      return;
    }
    const scooter = car.spec.kind === 'scooter';
    const inner = side < 0 ? 'R' : 'L'; // 靠車子那邊的腳
    const mid = middle ?? (scooter ? swingOver(inner) : stepIn(inner));
    const times = [0, 0.35, 0.72, 1];
    const across = scooter ? [0, 0.4, 0.85, 1] : [0, 0.2, 0.8, 1];
    const down = scooter ? [0, 0.1, 0.8, 1] : [0, 0.04, 0.6, 1];
    const poses = [out ? STAND : { ...actor.pose }, ...mid, final];
    const yaw0 = out ? car.yaw : actor.yaw;
    const start = out ? stand : { x: actor.x, y: actor.y, z: actor.z };
    const root = this._seatRoot(car, seat, side);
    actor.quaternion = null;
    yield* this._tween(seconds, (t) => {
      const u = out ? 1 - t : t;
      let k = 0;
      while (k < 2 && u > times[k + 1]) k++;
      const f = smooth(clamp((u - times[k]) / (times[k + 1] - times[k]), 0, 1));
      mixPose(poses[k], poses[k + 1], f, actor.pose);
      const a = lerp(across[k], across[k + 1], f);
      const b = lerp(down[k], down[k + 1], f);
      _v.fromArray(root).applyMatrix4(car.bodyMatrix);
      actor.x = lerp(start.x, _v.x, a);
      actor.y = lerp(start.y, _v.y, b);
      actor.z = lerp(start.z, _v.z, a);
      actor.yaw = lerpYaw(yaw0, car.yaw, Math.min(1, u / 0.3));
      actor.seated = scooter ? 0 : b;
    });
  }

  /** 公車：從前門上去、走到座位（倒過來就是下車） */
  *_throughBus(actor, car, seat, stand, out, final) {
    const { floorY } = car.model.cabin.interior;
    const { z } = this._door(car, seat, 1);
    const root = this._seatRoot(car, seat, 1);
    const stops = [null, [0.75, floorY, z], [0.1, floorY, z], [seat === 'driver' ? root[0] + 0.35 : 0.1, floorY, root[2]], root];
    const at = (k) => (k === 0 ? new Vector3(stand.x, stand.y, stand.z) : new Vector3().fromArray(stops[k]).applyMatrix4(car.bodyMatrix));
    const order = out ? [4, 3, 2, 1, 0] : [0, 1, 2, 3, 4];
    actor.quaternion = null;
    for (let n = 1; n < order.length; n++) {
      const a = at(order[n - 1]);
      const b = at(order[n]);
      const sitting = order[n] === 4 || order[n - 1] === 4;
      const from = { ...actor.pose };
      const target = out ? STAND : final;
      const heading = sitting ? car.yaw : Math.atan2(-(b.x - a.x), -(b.z - a.z));
      const yaw0 = actor.yaw;
      yield* this._tween(sitting ? 0.45 : Math.max(0.25, Math.hypot(b.x - a.x, b.z - a.z) / 2.4), (t) => {
        actor.x = lerp(a.x, b.x, t);
        actor.y = lerp(a.y, b.y, Math.min(1, t * 1.6));
        actor.z = lerp(a.z, b.z, t);
        actor.yaw = lerpYaw(yaw0, heading, Math.min(1, t * 3));
        if (sitting) mixPose(from, target, smooth(t), actor.pose);
        else {
          actor.phase += this._dt * 7;
          walkPose(actor.phase, 0, actor.pose);
        }
        if (sitting) actor.seated = out ? 1 - t : t;
      });
    }
  }

  /** 被推倒：從 from 飛到 to */
  *_fling(actor, to, seconds, target, yaw) {
    const { x, y, z, yaw: yaw0 } = actor;
    actor.quaternion = null;
    const start = { ...actor.pose };
    yield* this._tween(seconds, (t) => {
      mixPose(start, target, smooth(Math.min(1, t * 1.6)), actor.pose);
      actor.x = lerp(x, to.x, t);
      actor.y = lerp(y, to.y, t * t);
      actor.z = lerp(z, to.z, t);
      actor.yaw = lerpYaw(yaw0, yaw, t);
    });
  }

  // ---------- 演員 ----------

  _beginPlayer() {
    const { game } = this;
    this.player = new Actor(game);
    game._nearbyVehicle = null;
    game._nearbyDoor = null;
    game.hud.setPrompt(null);
    game._prompt = null;
    return this.player;
  }

  /** 車上原本的司機：借一位路人坐在駕駛座（機車就換掉批次裡的騎士） */
  _driver(car) {
    const existing = this.riders.find((r) => r.car === car && r.seat === 'driver');
    if (existing) return existing;
    const { game } = this;
    const { pedestrians } = game;
    if (!pedestrians?.borrow) return null;
    let look = { ...randomLook(this.rand, pedestrians.temperature), phone: false, screen: null, shopping: null, umbrella: null, bag: null, backpack: null };
    const wear = (shirt, pants) => (look = inUniform(look, { shirt, pants })); // [人物細緻] 制服：臉和身材還是每個人不一樣
    const scooter = car.spec.kind === 'scooter';
    if (scooter) {
      // 就是剛剛在騎車的那個人
      const rider = car.model.rider?.[car.riderVariant ?? 0]?.look;
      if (rider) look = { ...rider, phone: false, screen: null, shopping: null, umbrella: null, bag: null };
      wear(car.riderColors?.shirt ?? '#2f3a4c', rider?.pants ?? '#2c3646');
      Object.assign(look, { helmet: car.riderColors?.helmet ?? '#f4f4f2', cap: null, top: 'zip', accent: '#e8e6e0', width: 1, height: 1 });
    } else if (game.police?.cars?.isCop?.(car)) {
      wear('#24427a', '#1b2433');
      Object.assign(look, { cap: '#1b2f5a', hairStyle: 'short', glasses: null });
    } else if (car.spec.kind === 'bus') wear('#dfe8ef', '#2b3340');
    const ped = pedestrians.borrow(car.position.x, car.position.z, look);
    if (!ped) return null;
    const rider = { actor: new Actor(game, ped), car, seat: 'driver', side: -1, pose: scooter ? RIDING : DRIVING, hostage: false };
    this.riders.push(rider);
    this._sit(rider.actor, car, 'driver', -1, rider.pose);
    rider.actor.apply();
    if (scooter) this._hideRider(car, true);
    return rider;
  }

  /** 批次裡的機車騎士先不要畫（換成我們控制的人） */
  _hideRider(car, hidden) {
    car.noRider = hidden;
    this.game.vehicles._updateRider(car);
  }

  /** 這個人不坐車了：開始演別的動作 */
  _unseat(rider) {
    this.riders.splice(this.riders.indexOf(rider), 1);
    this._loose.add(rider.actor);
    return rider.actor;
  }

  /** 還給城市 */
  _free(actor, awayX, awayZ, options) {
    this._loose.delete(actor);
    this.game.pedestrians.giveBack(actor.ped, awayX, awayZ, options);
  }

  /** 不演動作，直接讓車上的人出現在車子旁邊 */
  _dropRider(rider) {
    const { car } = rider;
    const actor = this._unseat(rider);
    const p = this._world(car, (rider.side || 1) * (car.halfWidth + GAP), 0.4);
    Object.assign(actor, { x: p.x, y: p.y, z: p.z, quaternion: null });
    actor.apply();
    this._free(actor, car.position.x, car.position.z);
  }

  // ---------- 一段一段的戲 ----------

  *_board(car, seat, door, done) {
    const { game } = this;
    const { kind } = car.spec;
    const scooter = kind === 'scooter';
    const occupied = Boolean(car.ai) || car.driven;
    const hijack = seat === 'driver' && occupied;
    const swap = hijack && Boolean(game.jobs?.active); // [打工] 和司機換班，不是搶車
    const me = this._beginPlayer();
    if (!scooter) this._attach(car);
    this._holding.add(car);
    const driver = occupied && (hijack || !scooter) ? this._driver(car) : null;
    if (hijack) {
      if (car.ai) game.traffic.release(car);
      car.driven = false;
    }
    const { side } = door;
    const w = car.halfWidth + GAP;
    const stand = this._world(car, side * w, door.z);
    const faceCar = this._facing(car, side);
    // 拉人的時候站在車門後面一點，讓出位置
    const waitBehind = driver && hijack && !scooter;
    yield* this._walk(me, this._path(car, me, side * (waitBehind ? w + 0.12 : w), door.z + (waitBehind ? 0.55 : 0)), hijack && !swap ? HURRY : WALK);

    if (scooter) {
      if (driver && hijack) {
        // 騎士被推下車，跌到另一邊
        yield* this._to(me, GRAB, 0.22, { yaw: faceCar });
        const rider = this._unseat(driver);
        game.audio.thud();
        yield* this._all(this._to(me, PUSH, 0.3), this._fling(rider, this._world(car, -side * (car.halfWidth + 0.75), 0.45), 0.45, DRAGGED, this._facing(car, -side)));
        this._free(rider, car.position.x, car.position.z, { knock: this._outward(car, -side, 1.8) });
      }
      yield* this._to(me, HELMET_HANDS, 0.25, { yaw: car.yaw }); // 戴上安全帽
      this.helmet.visible = true;
      yield* this._to(me, STAND, 0.18);
      yield* this._through(me, car, seat, side, stand, { final: seat === 'driver' ? RIDING : REAR_RIDER, seconds: 0.75 });
    } else {
      yield* this._all(this._to(me, REACH, 0.3, { yaw: faceCar }), this._swingDoor(door.name, true));
      if (driver && hijack) {
        const rider = this._unseat(driver);
        if (!swap && kind !== 'bus') {
          yield* this._to(me, GRAB, 0.2, { yaw: faceCar + side * 0.35 });
          game.audio.thud();
          yield* this._all(
            this._to(me, PULL, 0.55, { at: this._world(car, side * (w + 0.25), door.z + 0.8) }),
            this._through(rider, car, 'driver', side, this._world(car, side * (w + 0.35), door.z - 0.05), { out: true, seconds: 0.62, final: DRIVING, middle: [DRAGGED, pose({ ...DRAGGED, hipL: 1.3, hipR: 1.2, y: 0.6 })] }),
          );
          rider.yaw = faceCar;
          rider.apply();
          this._free(rider, car.position.x, car.position.z, { knock: this._outward(car, side, 2.2) });
          yield* this._to(me, STAND, 0.22);
        } else {
          // 公車司機自己跑下車；打工換班的司機慢慢走開
          yield* this._through(rider, car, 'driver', side, stand, { out: true, seconds: 0.8, final: DRIVING });
          rider.apply();
          this._free(rider, car.position.x, car.position.z, { flee: swap ? 0 : 6 });
        }
      }
      yield* this._through(me, car, seat, side, stand, { final: seat === 'driver' ? DRIVING : SEATED });
      yield* this._swingDoor(door.name, false, 0.3);
    }
    this._holding.delete(car);
    car.noRider = false;
    this.blendCamera(0.6);
    game._enterVehicle(car, seat, true);
    done?.();
  }

  /** 玩家從座位下車，站到門邊（機車站到 spot） */
  *_leave(car, seat, side, spot) {
    const { game } = this;
    const scooter = car.spec.kind === 'scooter';
    if (!scooter) this._attach(car);
    this._holding.add(car);
    this.blendCamera(0.6);
    game._leaveVehicle();
    const me = this._beginPlayer();
    const door = this._door(car, seat, side);
    const final = scooter ? (seat === 'driver' ? RIDING : REAR_RIDER) : seat === 'driver' ? DRIVING : SEATED;
    this._sit(me, car, seat, side, final);
    game.player.teleport({ x: me.x, y: me.y, z: me.z, yaw: car.yaw, pitch: game.view === 'third' ? -0.25 : 0 });
    game._applyView();
    this.helmet.visible = scooter;
    if (door.name) yield* this._swingDoor(door.name, true, 0.35);
    const stand = scooter ? spot : this._world(car, side * (car.halfWidth + GAP), door.z);
    yield* this._through(me, car, seat, side, stand, { out: true, seconds: scooter ? 0.6 : 0.7, final });
    if (scooter) {
      yield* this._to(me, HELMET_HANDS, 0.18);
      this.helmet.visible = false;
      yield* this._to(me, STAND, 0.15);
    }
    return door;
  }

  *_exit(car, seat, side, spot) {
    const { game } = this;
    const door = yield* this._leave(car, seat, side, spot);
    const me = this.player;
    this._background.push(this._closeBehind(car, door.name));
    const { player } = game;
    player.teleport({ x: me.x, y: this._ground(me.x, me.z, me.y), z: me.z, yaw: player.yaw, pitch: player.pitch });
    game.character.setFacing(me.yaw);
  }

  *_closeBehind(car, name) {
    if (name) yield* this._swingDoor(name, false, 0.4);
    this._holding.delete(car);
  }

  *_kidnap(car, ped, side, spot, grabbed) {
    const { game } = this;
    // 路人嚇到：舉手站著
    game.pedestrians.takeOver(ped, { ...ped.look, phone: false, screen: null, shopping: null });
    const victim = new Actor(game, ped);
    this._loose.add(victim);
    this._background.push(this._to(victim, HANDS_UP, 0.35, { yaw: Math.atan2(-(car.position.x - victim.x), -(car.position.z - victim.z)) }));

    yield* this._leave(car, 'driver', side, spot); // 車門開著不關，等一下馬上回來
    const me = this.player;
    // 走到路人旁邊抓住
    const seat = seatsFor(car).includes('rear') ? 'rear' : 'front';
    const near = this._local(car, victim);
    const out = near.x < 0 ? -1 : 1;
    const want = seat === 'front' ? 1 : out; // 兩門車：副駕駛座在右邊
    const door = this._doorFor(car, seat, want) ?? (seat === 'rear' ? this._doorFor(car, seat, -want) : null) ?? this._door(car, seat, want);
    const roomy = Math.abs(near.x) > car.halfWidth + 1.4;
    yield* this._walk(me, this._path(car, me, near.x - (roomy ? out * 0.62 : 0), near.z + (roomy ? 0 : 0.7)), HURRY);
    yield* this._to(me, GRAB, 0.25, { yaw: Math.atan2(-(victim.x - me.x), -(victim.z - me.z)) });
    game.audio.thud();
    grabbed();
    // 押到車門邊：路人走前面、玩家在後面推
    const w = car.halfWidth + GAP;
    const stand = this._world(car, door.side * w, door.z);
    yield* this._all(
      this._walk(victim, this._path(car, victim, door.side * w, door.z), 1.9, HANDS_UP),
      this._walk(me, this._path(car, me, door.side * (w + 0.3), door.z + 0.75), 1.9, GRAB),
    );
    const faceCar = this._facing(car, door.side);
    yield* this._all(this._to(me, REACH, 0.3, { yaw: faceCar - door.side * 0.4 }), this._swingDoor(door.name, true));
    yield* this._all(this._to(me, PUSH, 0.35), this._through(victim, car, seat, door.side, stand, { final: SCARED_SEAT, seconds: 0.8 }));
    this._loose.delete(victim);
    this.riders.push({ actor: victim, car, seat, side: door.side, pose: SCARED_SEAT, hostage: true });
    yield* this._all(this._to(me, REACH, 0.25), this._swingDoor(door.name, false, 0.3));
    // 回到駕駛座
    const mine = this._door(car, 'driver', side);
    yield* this._walk(me, this._path(car, me, side * w, mine.z), HURRY);
    yield* this._through(me, car, 'driver', side, null, { final: DRIVING, seconds: 0.7 });
    yield* this._swingDoor(mine.name, false, 0.25);
    this._holding.delete(car);
    this.blendCamera(0.6);
    game._enterVehicle(car, 'driver', true);
    game.hud.showToast('路人被押上車了！警察正在追你（停車按 U 放人）', 3200);
  }

  *_release(rider, done) {
    const { car, seat } = rider;
    const door = this._doorFor(car, seat, rider.side) ?? this._door(car, seat, rider.side);
    this._holding.add(car);
    if (!this.rig.car) this._attach(car);
    const own = this.rig.car === car;
    if (own) yield* this._swingDoor(door.name, true, 0.35);
    const actor = this._unseat(rider);
    const stand = this._world(car, door.side * (car.halfWidth + GAP), door.z);
    yield* this._through(actor, car, seat, door.side, stand, { out: true, seconds: 0.65, final: SCARED_SEAT });
    actor.apply();
    this._free(actor, car.position.x, car.position.z);
    this._background.push(this._closeBehind(car, own ? door.name : null));
    done?.();
  }
}
