import { clamp } from '../utils/math.js';

const FLOAT = 1.38; // 游泳時腳底在水面下多深（頭和肩膀在水面上）
const SWIM_DEPTH = 1.25; // 水比這個深就踩不到底，開始游泳
const STAND_DEPTH = 1.05; // 游回比這個淺的地方就站起來走
const SWIM_SPEED = 2.4; // 公尺/秒
const SPRINT_SPEED = 4.4; // 按住 Shift
const ACCELERATION = 7; // 水裡加速、停下來都比較慢

/**
 * [游泳] 玩家在水裡的移動：淺的地方涉水走，踩不到底就浮起來游，靠岸越來越淺，自己走上岸。
 * Player.update 每一格先問 step()：回傳 true 代表這一格在水裡，已經移動好了。
 *
 * player.swim：{ active 正在游泳, depth 水多深, surface 水面高度, moving 有沒有往前游 }；不在水裡是 null。
 */
export class Swimming {
  constructor(water, motor) {
    this.water = water;
    this.motor = motor;
    this.splash = 0; // 剛掉進水裡：撞擊的力道（水花、聲音用，讀完歸零）
    this._state = { active: false, depth: 0, surface: 0, moving: false };
    this._time = 0;
  }

  /** 腳在這裡是不是泡在水裡（橋上、碼頭上不算） */
  _inWater(player, dt = 0) {
    const p = player.position;
    const water = this.water.at(p.x, p.z);
    // 往下掉時提早一格接住：不然會先踩到「河面的地形」，變成摔在地上
    if (!water || p.y + Math.min(0, player.velocity.y) * dt * 1.5 > water.y + 0.03) return null;
    if (!player.swim) {
      // 站在比水面高的東西上（橋面、碼頭）
      const deck = this.motor.collision.surfaceTop(p.x, p.z, p.y + this.motor.stepHeight);
      if (deck > water.y + 0.05 || water.y - p.y > water.depth + 3) return null; // 或是在河底下的隧道裡
    }
    return water;
  }

  step(player, dt, wishX, wishZ, moving, intent) {
    let water = this._inWater(player, dt);
    if (!water) {
      if (player.swim) player.position.y = Math.max(player.position.y, this.motor.groundHeightAt(player.position.x, player.position.z)); // 上岸
      player.swim = null;
      return false;
    }
    const p = player.position;
    const v = player.velocity;
    const state = this._state;
    if (!player.swim) {
      state.active = false;
      if (v.y < -2.5) this.splash = clamp(-v.y / 12, 0.25, 1.5);
      v.y = Math.max(v.y, -7);
      player.swim = state;
    }
    this._time += dt;
    const { depth } = water;
    state.active = state.active ? depth > STAND_DEPTH : depth > SWIM_DEPTH;
    state.depth = depth;
    state.moving = moving;

    // 水平：水越深走得越慢；游泳有自己的速度
    const cfg = player.config;
    const slow = 1 - 0.55 * clamp(depth / SWIM_DEPTH, 0, 1);
    const speed = state.active ? (player.isRunning ? SPRINT_SPEED : SWIM_SPEED) : (player.isRunning ? cfg.runSpeed : cfg.walkSpeed) * slow;
    let dx = wishX * speed - v.x;
    let dz = wishZ * speed - v.z;
    const change = Math.hypot(dx, dz);
    const most = (state.active ? ACCELERATION : 22) * dt;
    if (change > most) {
      dx *= most / change;
      dz *= most / change;
    }
    v.x += dx;
    v.z += dz;
    if (intent.jump && !state.active && depth < 0.7) {
      v.y = cfg.jumpSpeed * 0.8; // 淺水的地方還跳得起來
      p.y = water.y + 0.04;
      player.onGround = false;
      player.swim = null;
      return false;
    }
    const steps = Math.max(1, Math.ceil(dt * 90));
    for (let k = 0; k < steps; k++) {
      p.x += (v.x * dt) / steps;
      p.z += (v.z * dt) / steps;
      this.motor._resolveWalls(player);
      this.motor._applyBounds(player);
    }

    // 垂直：浮力把人推到水面（像彈簧，跳進去會先沉一下再浮上來），隨著波浪輕輕起伏
    water = this.water.at(p.x, p.z);
    if (water) {
      const sink = state.active ? FLOAT - Math.sin(this._time * 1.9) * 0.035 : Math.min(water.depth, FLOAT);
      const target = water.y - sink;
      if (state.active) {
        v.y += ((target - p.y) * 22 - v.y * 6.5) * dt;
        p.y = Math.max(p.y + v.y * dt, water.y - Math.max(water.depth, FLOAT + 0.1));
      } else {
        const next = p.y + clamp(target - p.y, -5 * dt, 5 * dt); // 踩著水底走
        v.y = 0;
        p.y = next;
      }
      p.y = Math.min(p.y, water.y);
      state.surface = water.y;
      state.depth = water.depth;
    }
    player.onGround = true;
    return true;
  }
}

/** 別的玩家（多人連線）：用位置看他是不是在游泳 */
export function swimStateAt(water, position, moving) {
  const found = water?.at(position.x, position.z);
  if (!found || position.y > found.y - 0.9 || position.y < found.y - 3) return null;
  return { active: true, depth: found.depth, surface: found.y, moving };
}
