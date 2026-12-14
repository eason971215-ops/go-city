import { damp } from '../utils/math.js';

/**
 * 第一人稱鏡頭：把相機放在玩家眼睛的位置。
 *
 * 和 ThirdPersonRig 一樣提供 update(dt, player)，Game 依照目前的視角切換使用哪一個。
 */
export class FirstPersonRig {
  constructor(camera, { eyeHeight, stepHeight, fov, runFovBoost, headBob, walkSpeed }) {
    this.camera = camera;
    this.camera.rotation.order = 'YXZ'; // 先轉左右、再轉上下，避免視角歪斜
    this.eyeHeight = eyeHeight;
    this.stepHeight = stepHeight;
    this.baseFov = fov;
    this.runFovBoost = runFovBoost;
    this.headBob = headBob;
    this.walkSpeed = walkSpeed;

    this._eyeY = null;
    this._fov = fov;
    this._bobPhase = 0;
    this._bobAmount = 0;
  }

  /** 切換成這個鏡頭時呼叫，清掉上一次留下的平滑狀態 */
  reset() {
    this._reset();
  }

  update(dt, player) {
    const p = player.position;
    const speed = player.horizontalSpeed;
    if (!this._isHealthy()) this._reset(); // 任何數值異常都自動恢復，不會卡在黑畫面

    // 踏上人行道這類小台階時，讓鏡頭平滑上升，不會突然跳一下
    const targetEye = p.y + this.eyeHeight;
    if (this._eyeY === null || !player.onGround || Math.abs(targetEye - this._eyeY) > this.stepHeight + 0.2) {
      this._eyeY = targetEye;
    } else {
      this._eyeY = damp(this._eyeY, targetEye, 16, dt);
    }

    // 走路時鏡頭輕微上下左右晃動
    const bobTarget = this.headBob && player.onGround ? Math.min(speed / 9, 1) : 0;
    this._bobAmount = damp(this._bobAmount, bobTarget, 8, dt);
    this._bobPhase = (this._bobPhase + dt * (3 + speed * 0.7)) % (Math.PI * 2);
    const bobY = Math.sin(this._bobPhase * 2) * 0.04 * this._bobAmount;
    const bobSide = Math.sin(this._bobPhase) * 0.025 * this._bobAmount;
    const rightX = Math.cos(player.yaw);
    const rightZ = -Math.sin(player.yaw);

    this.camera.position.set(p.x + rightX * bobSide, this._eyeY + bobY, p.z + rightZ * bobSide);
    this.camera.rotation.set(player.pitch, player.yaw, 0);

    // 奔跑時視野稍微變寬
    const running = player.isRunning && speed > this.walkSpeed + 0.5;
    this._fov = damp(this._fov, this.baseFov + (running ? this.runFovBoost : 0), 6, dt);
    if (Math.abs(this.camera.fov - this._fov) > 0.01) {
      this.camera.fov = this._fov;
      this.camera.updateProjectionMatrix();
    }
  }

  _isHealthy() {
    return (this._eyeY === null || Number.isFinite(this._eyeY)) && Number.isFinite(this._bobPhase + this._bobAmount + this._fov);
  }

  _reset() {
    this._eyeY = null;
    this._bobPhase = 0;
    this._bobAmount = 0;
    this._fov = this.baseFov;
  }
}
