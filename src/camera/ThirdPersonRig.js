import { clamp, damp } from '../utils/math.js';
import { slopeDistance } from './slope.js';

/** 細細的路燈桿、樹幹（還有室內的店員、客人）擋到鏡頭時不要把鏡頭拉近，否則經過時畫面會一直跳 */
const IGNORE_FOR_CAMERA = new Set(['streetLight', 'tree', 'trafficLight', 'person']);
const WALL_PADDING = 0.25; // 鏡頭和牆面保持的距離
const GROUND_PADDING = 0.3; // 鏡頭最低離地多高

/**
 * 第三人稱鏡頭：在角色身後、稍高的位置，繞著角色轉動。
 *
 * - 滑鼠左右／上下：繞著角色轉（角色本身會轉向移動的方向）
 * - 被建築擋住時鏡頭立刻拉近，離開後再慢慢退回原本距離
 */
export class ThirdPersonRig {
  constructor(camera, { collision, groundHeightAt, distance, pivotHeight, minDistance, fov, runFovBoost, walkSpeed }) {
    this.camera = camera;
    this.camera.rotation.order = 'YXZ';
    this.collision = collision;
    this.groundHeightAt = groundHeightAt;
    this.distance = distance;
    this.pivotHeight = pivotHeight;
    this.minDistance = minDistance;
    this.baseFov = fov;
    this.runFovBoost = runFovBoost;
    this.walkSpeed = walkSpeed;
    this.shoulder = 0; // [武器] 拿槍時往右肩移（0～1）
    this.reset();
  }

  /** 目前鏡頭和角色的實際距離（太近時 Game 會暫時隱藏角色，避免鏡頭卡在角色身體裡） */
  get currentDistance() {
    return this._distance;
  }

  reset() {
    this._pivotY = null;
    this._distance = this.distance;
    this._fov = this.baseFov;
  }

  update(dt, player) {
    if (!this._isHealthy()) this.reset();
    const p = player.position;

    // 鏡頭繞著角色胸口的高度轉；踏上人行道時平滑上升
    const targetY = p.y + this.pivotHeight + (player.swim?.active ? 0.55 : 0); // [游泳] 水面上看得到人
    if (this._pivotY === null || Math.abs(targetY - this._pivotY) > 2) this._pivotY = targetY;
    else this._pivotY = damp(this._pivotY, targetY, player.onGround ? 14 : 22, dt);
    const pivotY = this._pivotY;

    // 鏡頭放在「視線方向的反方向」
    const cosPitch = Math.cos(player.pitch);
    const backX = Math.sin(player.yaw) * cosPitch;
    const backY = -Math.sin(player.pitch);
    const backZ = Math.cos(player.yaw) * cosPitch;

    let allowed = this.collision.raycast(p.x, pivotY, p.z, backX, backY, backZ, this.distance + WALL_PADDING, IGNORE_FOR_CAMERA) - WALL_PADDING;
    if (backY < -0.01) {
      // 往上看時鏡頭會往下移，不能鑽到地面以下
      const groundY = Math.min(p.y, this.groundHeightAt(p.x + backX * this.distance, p.z + backZ * this.distance, pivotY)) + GROUND_PADDING;
      allowed = Math.min(allowed, (pivotY - groundY) / -backY);
    }
    allowed = Math.min(allowed, slopeDistance(this.groundHeightAt, p.x, pivotY, p.z, backX, backY, backZ, this.distance, GROUND_PADDING));
    allowed = clamp(allowed, this.minDistance, this.distance);
    // 被擋住時立刻拉近；沒擋住時慢慢退回去
    this._distance = allowed < this._distance ? allowed : damp(this._distance, allowed, 4, dt);

    const d = this._distance;
    const low = this.groundHeightAt(p.x + backX * d, p.z + backZ * d, pivotY) + GROUND_PADDING; // 山坡：鏡頭抬到地面上
    this.camera.position.set(p.x + backX * d, Math.max(pivotY + backY * d, low), p.z + backZ * d);
    // [武器] 拿槍時鏡頭移到右肩後面（shoulder 0～1，WeaponSystem 設定），角色才不會擋住準心
    if (this.shoulder > 0.001) {
      const rx = Math.cos(player.yaw);
      const rz = -Math.sin(player.yaw);
      const c = this.camera.position;
      const side = Math.max(0, this.collision.raycast(c.x, c.y, c.z, rx, 0, rz, 0.75, IGNORE_FOR_CAMERA) - WALL_PADDING);
      const off = Math.min(0.55 * this.shoulder, side);
      c.x += rx * off;
      c.z += rz * off;
      c.y += 0.12 * this.shoulder;
    }
    this.camera.rotation.set(player.pitch, player.yaw, 0);

    // 奔跑時視野稍微變寬
    const running = player.isRunning && player.horizontalSpeed > this.walkSpeed + 0.5;
    this._fov = damp(this._fov, this.baseFov + (running ? this.runFovBoost : 0), 6, dt);
    if (Math.abs(this.camera.fov - this._fov) > 0.01) {
      this.camera.fov = this._fov;
      this.camera.updateProjectionMatrix();
    }
  }

  _isHealthy() {
    return (this._pivotY === null || Number.isFinite(this._pivotY)) && Number.isFinite(this._distance + this._fov);
  }
}
