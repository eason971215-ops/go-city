import { Vector3 } from 'three';
import { clamp, damp, dampAngle, smoothstep, wrapAngle } from '../utils/math.js';
import { slopeDistance } from './slope.js';

const IGNORE_FOR_CAMERA = new Set(['streetLight', 'tree', 'trafficLight']);
const WALL_PADDING = 0.3;
const GROUND_PADDING = 0.35;
const RECENTER_DELAY = 1.2; // 放開滑鼠多久後，鏡頭自動轉回車後方（秒）
const SEDAN_HALF_LENGTH = 2.31; // 追車距離以一般轎車為準，大車拉遠、機車拉近
const _eye = new Vector3();

/**
 * 開車時的鏡頭，兩種模式（按 V 切換）：
 * - 'third'：追車視角，在車子後上方，轉彎時稍微落後，看得到車身側面
 * - 'first'：駕駛座視角，眼睛在駕駛座（台灣是左駕）上，看得到儀表板、方向盤和後照鏡
 *
 * 滑鼠可以暫時轉頭看四周，放開一下子後會自動轉回正前方。
 */
export class VehicleRig {
  constructor(camera, { collision, groundHeightAt, distance, height, pitch, speedPullback, speedFovBoost, fov, cockpitFov, cockpitPitch, mouseSensitivity, maxSpeed }) {
    this.camera = camera;
    this.camera.rotation.order = 'YXZ';
    this.collision = collision;
    this.groundHeightAt = groundHeightAt;
    this.distance = distance;
    this.height = height;
    this.basePitch = pitch;
    this.speedPullback = speedPullback;
    this.speedFovBoost = speedFovBoost;
    this.baseFov = fov;
    this.cockpitFov = cockpitFov ?? fov;
    this.cockpitPitch = cockpitPitch ?? -0.03;
    this.sensitivity = mouseSensitivity;
    this.maxSpeed = maxSpeed;
    this._time = 0;
    this.seatEye = null; // [座位] 坐副駕駛座、後座時眼睛的位置（車身座標）；null = 駕駛座（model.cabin.eye）
    this.reset(null);
  }

  /** 上車或切換視角時呼叫：鏡頭直接放到車子後方 */
  reset(vehicle) {
    this._yaw = vehicle ? vehicle.yaw : 0;
    this._orbitYaw = 0;
    this._orbitPitch = 0;
    this._idle = RECENTER_DELAY;
    this._distance = null;
    this._pivotY = null;
    this._fov = this.baseFov;
    this._shake = 0;
  }

  /** 滑鼠移動 → 轉頭看四周 */
  look(deltaX, deltaY) {
    if (deltaX === 0 && deltaY === 0) return;
    this._orbitYaw = wrapAngle(this._orbitYaw - deltaX * this.sensitivity);
    this._orbitPitch = clamp(this._orbitPitch - deltaY * this.sensitivity, -0.9, 0.55);
    this._idle = 0;
  }

  update(dt, vehicle, mode) {
    if (!this._isHealthy()) this.reset(vehicle);
    this._time += dt;
    const speed = vehicle.forwardSpeed;
    const absSpeed = Math.abs(speed);

    // 一段時間沒動滑鼠、車子在動 → 鏡頭慢慢轉回正前方
    this._idle += dt;
    if (this._idle > RECENTER_DELAY && absSpeed > 2) {
      this._orbitYaw = dampAngle(this._orbitYaw, 0, 2.5, dt);
      this._orbitPitch = damp(this._orbitPitch, 0, 2.5, dt);
    }

    // 撞擊時鏡頭震動
    this._shake = Math.max(damp(this._shake, 0, 5, dt), clamp(vehicle.impact / 12, 0, 1));
    const shakeX = Math.sin(this._time * 61) * 0.12 * this._shake;
    const shakeY = Math.sin(this._time * 47 + 1.3) * 0.1 * this._shake;

    if (mode === 'first') this._updateDriverView(vehicle, shakeX, shakeY);
    else this._updateChaseView(dt, vehicle, absSpeed, shakeX, shakeY);

    // 車速越快視野越寬，增加速度感（駕駛座視角變化小一點，儀表板才不會一直變形）
    const first = mode === 'first';
    const base = first ? vehicle.model.cabin.fov ?? this.cockpitFov : this.baseFov;
    const fovTarget = base + this.speedFovBoost * (first ? 0.3 : 1) * smoothstep(8, this.maxSpeed, absSpeed);
    this._fov = damp(this._fov, fovTarget, 3, dt);
    if (Math.abs(this.camera.fov - this._fov) > 0.01) {
      this.camera.fov = this._fov;
      this.camera.updateProjectionMatrix();
    }
  }

  _updateChaseView(dt, vehicle, absSpeed, shakeX, shakeY) {
    const p = vehicle.position;

    // 鏡頭跟著車頭方向轉，但稍微落後；甩尾時偏向實際滑行的方向，看得到車身側面
    let target = vehicle.yaw;
    if (vehicle.forwardSpeed > 5) {
      const travel = Math.atan2(-vehicle.vx, -vehicle.vz);
      target += wrapAngle(travel - vehicle.yaw) * 0.6 * smoothstep(5, 15, absSpeed);
    }
    this._yaw = dampAngle(this._yaw, target, 3.5, dt);
    const yaw = this._yaw + this._orbitYaw;
    const pitch = clamp(this.basePitch + this._orbitPitch, -1.1, 0.35);

    // 大車（公車、貨車）鏡頭拉遠拉高，機車拉近
    const spec = vehicle.spec;
    const scale = clamp(vehicle.halfLength / SEDAN_HALF_LENGTH, 0.75, 1.9);
    const targetPivot = p.y + this.height + Math.max(0, spec.height - 1.45) * 0.6;
    this._pivotY = this._pivotY === null || Math.abs(targetPivot - this._pivotY) > 3 ? targetPivot : damp(this._pivotY, targetPivot, 10, dt);
    const pivotY = this._pivotY;

    const wanted = this.distance * scale + Math.min(absSpeed * this.speedPullback, 2.5);
    const cosPitch = Math.cos(pitch);
    const backX = Math.sin(yaw) * cosPitch;
    const backY = -Math.sin(pitch);
    const backZ = Math.cos(yaw) * cosPitch;

    let allowed = this.collision.raycast(p.x, pivotY, p.z, backX, backY, backZ, wanted + WALL_PADDING, IGNORE_FOR_CAMERA) - WALL_PADDING;
    if (backY < -0.01) {
      const groundY = Math.min(p.y, this.groundHeightAt(p.x + backX * wanted, p.z + backZ * wanted, pivotY)) + GROUND_PADDING;
      allowed = Math.min(allowed, (pivotY - groundY) / -backY);
    }
    allowed = Math.min(allowed, slopeDistance(this.groundHeightAt, p.x, pivotY, p.z, backX, backY, backZ, wanted, GROUND_PADDING));
    allowed = clamp(allowed, 1.2, wanted);
    if (this._distance === null || allowed < this._distance) this._distance = allowed;
    else this._distance = damp(this._distance, allowed, 3, dt);

    const d = this._distance;
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);
    const low = this.groundHeightAt(p.x + backX * d, p.z + backZ * d, pivotY) + GROUND_PADDING; // 山坡：鏡頭抬到地面上
    this.camera.position.set(p.x + backX * d + rightX * shakeX, Math.max(pivotY + backY * d, low) + shakeY, p.z + backZ * d + rightZ * shakeX);
    this.camera.rotation.set(pitch, yaw, 0);
  }

  _updateDriverView(vehicle, shakeX, shakeY) {
    const cabin = vehicle.model.cabin;
    // 眼睛在駕駛座上：車身座標的位置 → 世界座標（跟著車身前後左右傾斜）
    _eye.fromArray(this.seatEye ?? cabin.eye).applyMatrix4(vehicle.bodyMatrix); // [座位] 乘客從自己的座位看出去
    this._orbitYaw = clamp(this._orbitYaw, -1.9, 1.9);
    this.camera.position.set(
      _eye.x + vehicle.rx * shakeX * 0.25,
      _eye.y + shakeY * 0.25,
      _eye.z + vehicle.rz * shakeX * 0.25,
    );
    const lean = cabin.kind === 'scooter' ? 0.45 : 0.5; // 騎機車壓車時頭會稍微擺正，只跟著斜一半左右
    const pitch = this.seatEye ? this.cockpitPitch : cabin.viewPitch ?? this.cockpitPitch; // [座位] 乘客不用低頭看儀表
    this.camera.rotation.set(
      clamp(vehicle.groundPitch + vehicle.bodyPitch + pitch + this._orbitPitch, -1.1, 0.55),
      vehicle.yaw + this._orbitYaw,
      vehicle.groundRoll + vehicle.bodyRoll * lean,
    );
  }

  _isHealthy() {
    const values = this._yaw + this._orbitYaw + this._orbitPitch + this._fov + this._shake;
    return Number.isFinite(values) && (this._distance === null || Number.isFinite(this._distance));
  }
}
