import { Matrix4, Vector3 } from 'three';
import { approach, clamp, damp, wrapAngle } from '../utils/math.js';

const GRAVITY = 9.81;
const TWO_PI = Math.PI * 2;

/** 路面狀況（所有車共用）：traction 1 是乾燥路面；下雨路濕時天氣系統會調低，車子比較容易打滑、煞車距離變長 */
export const surface = { traction: 1 };

/**
 * 一台車的狀態與「街機風格」駕駛物理（從正上方看的 2D 模擬，高度貼著地面）。
 *
 * 手感重點：
 * - 速度方向會「落後」車頭方向，輪胎抓地力決定側滑多快消失
 *   → 一般過彎很穩；拉手煞車時抓地力變很低，車尾甩出去就是甩尾
 * - 車速越快，方向盤能轉的角度越小，高速時才不會一碰就打滑
 * - 撞擊用真正的衝量計算：撞到牆會停下、斜斜撞到會被彈開並轉向
 *
 * 座標慣例：yaw = 0 時車頭朝 -Z（北方）；yaw 增加 = 往左轉。
 */
export class Vehicle {
  constructor({ id, type, spec, color, config }) {
    this.id = id;
    this.type = type;
    this.spec = spec;
    this.color = color;
    this.config = config;

    this.position = new Vector3();
    this.yaw = 0;
    this.vx = 0;
    this.vz = 0;
    this.yawRate = 0; // 每秒轉幾弧度（左轉為正）
    this.steer = 0; // 前輪角度（弧度，左轉為正）

    // 碰撞用的長方形
    this.halfLength = spec.length / 2;
    this.halfWidth = spec.width / 2;
    this.height = spec.height;
    this.radius = Math.hypot(this.halfLength, this.halfWidth);
    this.mass = spec.mass;
    this.inertia = (spec.mass * (spec.length ** 2 + spec.width ** 2)) / 12;

    /** 駕駛操作：throttle 油門、brake 煞車／倒車、steer 方向盤（左為正）、handbrake 手煞車、autoBrake 自動煞停 */
    this.controls = { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: false };
    this.driven = false; // 有沒有人在開（玩家或 AI 司機）
    this.pool = 'parked'; // 'parked' 路邊停車｜'traffic' 路上車流
    this.ai = null; // 路上車流的 AI 司機（由 TrafficSystem 管理）
    this.tailLight = 0; // 尾燈亮度（踩煞車時 1）
    this.headLight = 0; // 頭燈亮度（晚上才開）
    this.sleeping = false; // 靜止的車不做物理計算，節省效能
    this.impact = 0; // 這一格畫面最大的撞擊速度（公尺/秒），鏡頭震動用
    this.impactTimer = 0;
    this.slope = 0;

    // 外觀用的數值
    this.groundPitch = 0; // 地面坡度造成的前後傾斜
    this.groundRoll = 0; // 地面坡度造成的左右傾斜
    this.bodyPitch = 0; // 加速、煞車時車身前後點頭
    this.bodyRoll = 0; // 過彎時車身側傾
    this.wheelSpin = 0;
    this.longAccel = 0;
    this.restRoll = spec.kind === 'scooter' ? 0.1 : 0; // 停好的機車靠著側柱，往左斜一點
    this.bodyMatrix = new Matrix4(); // 車身在世界中的位置與方向（VehicleSystem 每格更新）
    this.aeroDrag = 1; // [P1 超跑] 主動尾翼：風阻的倍數（一般車 1）
    this.aeroGrip = 1; // [P1 超跑] 下壓力：側向抓地力的倍數（一般車 1）
    this.custom = null; // 有自己完整 3D 模型的車（玩家的超跑）：SvjModel
    this.drivetrain = null; // 有引擎與變速箱模擬的車（玩家的超跑）：開的時候取代下面的油門／煞車計算

    this._sleepTimer = 0;
    this._home = null;
    this.updateAxes();
  }

  /** 沿著車頭方向的速度（倒車為負） */
  get forwardSpeed() {
    return this.vx * this.fx + this.vz * this.fz;
  }

  /** 側滑速度（往右為正） */
  get sideSpeed() {
    return this.vx * this.rx + this.vz * this.rz;
  }

  get speed() {
    return Math.hypot(this.vx, this.vz);
  }

  /** 重新計算車頭（f）與右側（r）方向 */
  updateAxes() {
    const s = Math.sin(this.yaw);
    const c = Math.cos(this.yaw);
    this.fx = -s;
    this.fz = -c;
    this.rx = c;
    this.rz = -s;
  }

  place(x, y, z, yaw) {
    this.position.set(x, y, z);
    this.yaw = yaw;
    this.vx = 0;
    this.vz = 0;
    this.yawRate = 0;
    this.steer = 0;
    this.updateAxes();
  }

  /** 記住目前位置，萬一之後數值異常就回到這裡 */
  setHome() {
    this._home = { x: this.position.x, y: this.position.y, z: this.position.z, yaw: this.yaw };
  }

  /** 數值異常時回到最初停放的位置 */
  resetToHome() {
    const home = this._home;
    if (home) this.place(home.x, home.y, home.z, home.yaw);
    this.bodyPitch = 0;
    this.bodyRoll = this.restRoll;
  }

  wake() {
    this.sleeping = false;
    this._sleepTimer = 0;
  }

  isFiniteState() {
    const p = this.position;
    return Number.isFinite(p.x + p.y + p.z + this.vx + this.vz + this.yaw + this.yawRate + this.steer);
  }

  /** 物理小步驟：依照操作更新速度、方向與位置 */
  integrate(h) {
    const cfg = this.config;
    const spec = this.spec;
    const c = this.controls;
    const driven = this.driven;
    const handbrake = driven && c.handbrake;
    const traction = surface.traction;
    const brakeDecel = (spec.brakeDecel ?? cfg.brakeDecel) * (0.5 + 0.5 * traction);

    let vf = this.forwardSpeed;
    let vr = this.sideSpeed;
    const vfBefore = vf;

    // ---- 方向盤：速度越快，能轉的角度越小 ----
    const steerLimit = (spec.maxSteer ?? cfg.maxSteer) / (1 + Math.abs(vf) / (spec.steerFalloff ?? cfg.steerFalloff));
    const steerInput = driven ? clamp(c.steer, -1, 1) : 0;
    this.steer = approach(this.steer, steerInput * steerLimit, cfg.steerSpeed * h);

    // ---- 前後方向：油門、煞車、倒車、滑行 ----
    if (driven && this.drivetrain) {
      vf = this.drivetrain.longitudinal(this, vf, h); // 超跑：引擎扭力 × 檔位 → 推力（受輪胎抓地力限制）
    } else if (!driven) {
      vf = approach(vf, 0, cfg.parkedBrake * h); // 停放的車拉著手煞車
    } else if (c.autoBrake) {
      vf = approach(vf, 0, brakeDecel * h);
    } else if (c.throttle > 0 && c.brake > 0) {
      vf = approach(vf, 0, brakeDecel * h);
    } else if (c.throttle > 0) {
      if (vf < -0.5) {
        vf = approach(vf, 0, brakeDecel * h); // 正在倒車時踩油門：先煞停
      } else {
        const topSpeed = cfg.maxSpeed * spec.topSpeed;
        vf += cfg.engineAccel * spec.accel * c.throttle * Math.pow(clamp(1 - vf / topSpeed, 0, 1), 0.6) * h;
      }
    } else if (c.brake > 0) {
      if (vf > 0.5) vf = approach(vf, 0, brakeDecel * c.brake * h);
      else vf -= cfg.engineAccel * 0.55 * c.brake * clamp(1 + vf / cfg.reverseSpeed, 0, 1) * h; // 停下後繼續按就倒車
    } else {
      vf = approach(vf, 0, cfg.coastDecel * h);
    }
    if (handbrake) vf = approach(vf, 0, cfg.handbrakeDecel * h);
    vf -= (spec.airDrag ?? cfg.airDrag) * this.aeroDrag * vf * Math.abs(vf) * h; // [P1 超跑] × aeroDrag
    if (driven) vf -= GRAVITY * this.slope * h; // 上坡變慢、下坡變快

    // ---- 側向：輪胎抓地力讓側滑速度消失；一部分轉回前進方向，過彎才不會掉太多速度 ----
    const grip = !driven ? cfg.parkedGrip : (handbrake ? cfg.handbrakeGrip : (spec.grip ?? cfg.grip)) * traction;
    const vrAfter = vr * Math.exp(-grip * h);
    if (Math.abs(vf) > 2) {
      const alignment = (vf * vf) / (vf * vf + vr * vr); // 車子幾乎橫著滑的時候不轉換
      const keep = (handbrake ? 0.55 : 0.9) * alignment;
      vf = Math.sign(vf) * Math.sqrt(vf * vf + keep * (vr * vr - vrAfter * vrAfter));
    }
    vr = vrAfter;
    this.longAccel = damp(this.longAccel, (vf - vfBefore) / h, 8, h);

    this.vx = vf * this.fx + vr * this.rx;
    this.vz = vf * this.fz + vr * this.rz;

    // ---- 轉向：前輪角度決定轉彎速度，再受最大側向加速度限制 ----
    let targetRate = (vf * Math.tan(this.steer)) / spec.wheelbase;
    const lateralLimit = (((spec.maxLateralAccel ?? cfg.maxLateralAccel) * traction * this.aeroGrip) / Math.max(Math.abs(vf), 1)) * (handbrake ? 1.6 : 1); // [P1 超跑] × aeroGrip
    targetRate = clamp(targetRate, -lateralLimit, lateralLimit);
    if (handbrake && Math.abs(vf) > 4) targetRate *= 1.4; // 手煞車讓車尾甩出去
    const response = this.impactTimer > 0 ? 2.5 : handbrake ? 5 : 10;
    this.yawRate = damp(this.yawRate, targetRate, response, h);
    this.yaw = wrapAngle(this.yaw + this.yawRate * h);
    this.updateAxes();

    this.position.x += this.vx * h;
    this.position.z += this.vz * h;
    this.impactTimer = Math.max(0, this.impactTimer - h);
  }

  /**
   * 讓車子貼著地面：取四個車輪位置的地面高度，算出車身高度與前後左右的傾斜。
   * heightAt(x, z, maxTop) 回傳該點可以開上去的地面高度（地形或人行道）。
   */
  followGround(heightAt, h, snap = false) {
    const { wheelbase, track } = this.spec;
    const fx = this.fx * wheelbase * 0.5;
    const fz = this.fz * wheelbase * 0.5;
    const rx = this.rx * track * 0.5;
    const rz = this.rz * track * 0.5;
    const x = this.position.x;
    const z = this.position.z;
    const maxTop = this.position.y + 0.55; // 低於這個高度的台階（例如人行道）可以直接開上去
    const frontLeft = heightAt(x + fx - rx, z + fz - rz, maxTop);
    const frontRight = heightAt(x + fx + rx, z + fz + rz, maxTop);
    const rearLeft = heightAt(x - fx - rx, z - fz - rz, maxTop);
    const rearRight = heightAt(x - fx + rx, z - fz + rz, maxTop);

    const targetY = (frontLeft + frontRight + rearLeft + rearRight) / 4;
    const targetPitch = Math.atan2(frontLeft + frontRight - rearLeft - rearRight, wheelbase * 2);
    const targetRoll = Math.atan2(frontRight + rearRight - frontLeft - rearLeft, track * 2);
    if (!snap && targetY < this.position.y - 0.8) {
      // [北台灣] 底下懸空（開出橋面、從高的地方開下去）：照重力往下掉，不是瞬間貼到地面
      this.fallSpeed = (this.fallSpeed ?? 0) + 9.8 * h;
      this.position.y = Math.max(targetY, this.position.y - this.fallSpeed * h);
      this.groundPitch = damp(this.groundPitch, targetPitch, 4, h);
      this.groundRoll = damp(this.groundRoll, targetRoll, 4, h);
    } else if (snap || Math.abs(targetY - this.position.y) > 2) {
      this.fallSpeed = 0;
      this.position.y = targetY;
      this.groundPitch = targetPitch;
      this.groundRoll = targetRoll;
    } else {
      this.fallSpeed = 0;
      this.position.y = damp(this.position.y, targetY, 16, h);
      this.groundPitch = damp(this.groundPitch, targetPitch, 16, h);
      this.groundRoll = damp(this.groundRoll, targetRoll, 16, h);
    }
    this.slope = Math.sin(this.groundPitch);
  }

  /**
   * 每格畫面更新外觀：車身點頭、側傾、車輪轉動。
   * 汽車過彎時車身往外側傾；機車則是往彎道內側壓車（角度由向心加速度決定），停好時靠在側柱上
   */
  updateVisuals(dt) {
    if (this.custom) {
      this.custom.updateVisuals(this, dt); // 超跑：彈簧＋阻尼的懸吊、前後輪各自的轉速
      return;
    }
    const vf = this.forwardSpeed;
    const lateralAccel = vf * this.yawRate; // 往左轉時為正
    const kind = this.spec.kind;
    if (kind === 'scooter') {
      const lean = this.driven ? Math.atan(lateralAccel / GRAVITY) : this.restRoll;
      this.bodyRoll = damp(this.bodyRoll, clamp(lean, -0.55, 0.55), 5, dt); // 機車最多壓到約 31 度
      this.bodyPitch = damp(this.bodyPitch, clamp(this.longAccel * 0.002, -0.03, 0.02), 7, dt);
    } else {
      const soft = kind === 'bus' ? 1.5 : kind === 'truck' ? 1.25 : 1; // 公車、貨車的懸吊比較軟
      this.bodyPitch = damp(this.bodyPitch, clamp(this.longAccel * 0.0035 * soft, -0.05, 0.035), 7, dt);
      this.bodyRoll = damp(this.bodyRoll, clamp(-lateralAccel * 0.0032 * soft, -0.07, 0.07), 6, dt);
    }
    this.wheelSpin = (this.wheelSpin - (vf * dt) / this.spec.wheelRadius) % TWO_PI;
  }

  /** 檢查能不能進入休眠（沒人開、停穩了） */
  updateSleep(dt) {
    const settled =
      !this.driven &&
      this.impactTimer <= 0 &&
      this.speed < 0.05 &&
      Math.abs(this.yawRate) < 0.03 &&
      Math.abs(this.bodyPitch) < 0.002 &&
      Math.abs(this.bodyRoll - this.restRoll) < 0.002;
    this._sleepTimer = settled ? this._sleepTimer + dt : 0;
    if (this._sleepTimer > 0.6) {
      this.sleeping = true;
      this.vx = 0;
      this.vz = 0;
      this.yawRate = 0;
    }
  }
}
