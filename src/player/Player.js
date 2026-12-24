import { Vector3 } from 'three';
import { clamp } from '../utils/math.js';

const PITCH_LIMIT = Math.PI / 2 - 0.02;

/**
 * 玩家：保存位置、速度、視角，並把「操作意圖」轉成移動。
 *
 * 玩家本身不知道相機的存在 —— 第一人稱、第三人稱、開車的鏡頭
 * 都放在 camera/ 資料夾，只讀取這裡的位置與視角。
 */
export class Player {
  constructor(config, motor) {
    this.config = config;
    this.motor = motor;

    this.position = new Vector3();
    this.velocity = new Vector3();
    this.yaw = 0; // 左右轉頭（弧度）
    this.pitch = 0; // 上下看（弧度）
    this.pitchMin = -PITCH_LIMIT; // 最多往下看
    this.pitchMax = PITCH_LIMIT; // 最多往上看
    this.radius = config.radius;
    this.height = config.height;
    this.onGround = false;
    this.isRunning = false;
    this.hasMoveInput = false; // 這一格有沒有按方向鍵
    this.moveDirection = { x: 0, z: 0 }; // 想要移動的方向（世界座標，第三人稱角色會轉向這裡）

    this.swimming = null; // [游泳] Swimming（Game 建立；室內是 null）
    this.swim = null; // [游泳] 在水裡時的狀態，見 Swimming.js

    this._coyoteTimer = 0;
    this._jumpBufferTimer = 0;
    this._spawn = null;
  }

  get horizontalSpeed() {
    return Math.hypot(this.velocity.x, this.velocity.z);
  }

  spawn({ x, y, z, yaw = 0 }) {
    this._spawn = { x, y, z, yaw };
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = 0;
    this.onGround = true;
  }

  respawn() {
    if (this._spawn) this.spawn(this._spawn);
  }

  /** 直接移到指定位置（例如下車），出生點不變 */
  teleport({ x, y, z, yaw = this.yaw, pitch = this.pitch }) {
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = clamp(pitch, this.pitchMin, this.pitchMax);
    this.onGround = true;
    this.swim = null; // [游泳]
    this.hasMoveInput = false;
  }

  /** 設定上下看的範圍（第三人稱鏡頭不能看太低或太高）；不傳值就恢復成第一人稱的範圍 */
  setPitchLimits(min = -PITCH_LIMIT, max = PITCH_LIMIT) {
    this.pitchMin = min;
    this.pitchMax = max;
    this.pitch = clamp(this.pitch, min, max);
  }

  /** 滑鼠移動 → 轉動視角 */
  look(deltaX, deltaY) {
    const sensitivity = this.config.mouseSensitivity;
    this.yaw -= deltaX * sensitivity;
    this.pitch = clamp(this.pitch - deltaY * sensitivity, this.pitchMin, this.pitchMax);
  }

  /**
   * @param {number} dt 經過時間（秒）
   * @param {{ forward: number, right: number, run: boolean, jump: boolean }} intent 操作意圖
   */
  update(dt, intent) {
    if (!(dt > 0)) return; // 沒有經過時間（或時間異常）就不移動
    const cfg = this.config;

    // 1) 依照面向，把「前後左右」換算成世界中的移動方向
    let inputX = intent.right;
    let inputZ = intent.forward;
    const inputLength = Math.hypot(inputX, inputZ);
    if (inputLength > 1) {
      inputX /= inputLength;
      inputZ /= inputLength;
    }
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    const wishX = -sin * inputZ + cos * inputX;
    const wishZ = -cos * inputZ - sin * inputX;
    const moving = inputLength > 0.01;
    this.hasMoveInput = moving;
    if (moving) {
      this.moveDirection.x = wishX;
      this.moveDirection.z = wishZ;
    }

    this.isRunning = intent.run && moving;
    const speed = this.isRunning ? cfg.runSpeed : cfg.walkSpeed;
    if (this.swimming?.step(this, dt, wishX, wishZ, moving, intent)) return; // [游泳] 在水裡：浮力、划水，不用走路的物理

    // 2) 速度逐漸趨近目標速度（有加速度，手感比較自然）
    let dvx = wishX * speed - this.velocity.x;
    let dvz = wishZ * speed - this.velocity.z;
    if (!this.onGround && !moving) {
      dvx = 0; // 在空中放開按鍵時保留慣性
      dvz = 0;
    }
    const maxChange = (this.onGround ? cfg.groundAcceleration : cfg.airAcceleration) * dt;
    const change = Math.hypot(dvx, dvz);
    if (change > maxChange) {
      dvx *= maxChange / change;
      dvz *= maxChange / change;
    }
    this.velocity.x += dvx;
    this.velocity.z += dvz;

    // 3) 跳躍（含「剛離地仍可跳」與「提早按也算」的寬限時間）
    this._coyoteTimer = this.onGround ? cfg.coyoteTime : this._coyoteTimer - dt;
    this._jumpBufferTimer = intent.jump ? cfg.jumpBufferTime : this._jumpBufferTimer - dt;
    if (this._jumpBufferTimer > 0 && this._coyoteTimer > 0) {
      this.velocity.y = cfg.jumpSpeed;
      this.onGround = false;
      this._coyoteTimer = 0;
      this._jumpBufferTimer = 0;
    }

    // 4) 交給物理系統處理重力與碰撞
    this.motor.move(this, dt);

    // 保險：萬一掉出世界或數值異常，就回到出生點
    if (this.position.y < -50 || !this._isFinite()) this.respawn();
  }

  _isFinite() {
    const { position: p, velocity: v } = this;
    return Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z + this.yaw + this.pitch);
  }

  /** 玩家狀態快照（之後存檔、多人連線同步可以直接使用） */
  getState() {
    const { position: p, velocity: v } = this;
    return { x: p.x, y: p.y, z: p.z, vx: v.x, vy: v.y, vz: v.z, yaw: this.yaw, pitch: this.pitch, onGround: this.onGround };
  }
}
