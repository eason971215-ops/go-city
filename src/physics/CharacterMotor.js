import { clamp } from '../utils/math.js';
import { circleVsObb, distanceToObb } from './obb.js';

const MAX_SUBSTEP = 1 / 90; // 每次物理計算最多前進的時間，避免高速時穿牆
const _nearby = [];
const _movers = [];
const _hit = { nx: 0, nz: 0, depth: 0, px: 0, pz: 0 };

/**
 * 角色移動與碰撞（把角色當成直立的圓柱體）。
 *
 * - 水平方向：被建築、路燈、樹幹、車子擋住，並沿著牆面滑動
 * - 垂直方向：重力、落地、自動踏上低矮的台階（例如人行道邊緣）
 *
 * 不綁定玩家，之後的 NPC、行人也可以共用。
 *
 * body 需要有：position、velocity（Vector3）、radius、height、onGround
 *
 * obstacles（選用）：會移動的障礙物（車子），需要提供 query(minX, minZ, maxX, maxZ, out)，
 * 回傳的物件格式見 physics/obb.js，另外要有 height（高度）。
 */
export class CharacterMotor {
  constructor({ collision, groundHeightAt, gravity, stepHeight, bounds = null, obstacles = null }) {
    this.collision = collision;
    this.groundHeightAt = groundHeightAt;
    this.gravity = gravity;
    this.stepHeight = stepHeight;
    this.bounds = bounds;
    this.obstacles = obstacles;
  }

  move(body, dt) {
    if (!(dt > 0)) return;
    const steps = Math.max(1, Math.ceil(dt / MAX_SUBSTEP));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) this._step(body, h);
  }

  /**
   * 某個位置能不能站一個角色（下車時用來找空位）。
   * 會檢查建築、路燈、樹幹、車子與世界邊界。
   */
  fits(x, y, z, radius, height) {
    const stepTop = y + this.stepHeight;
    const head = y + height;
    this.collision.query(x - radius, z - radius, x + radius, z + radius, _nearby);
    for (const box of _nearby) {
      if (box.maxY <= stepTop || box.minY >= head) continue;
      if (box.obb) {
        if (distanceToObb(box.obb, x, z) < radius) return false;
        continue;
      }
      const dx = x - clamp(x, box.minX, box.maxX);
      const dz = z - clamp(z, box.minZ, box.maxZ);
      if (dx * dx + dz * dz < radius * radius) return false;
    }
    if (this.obstacles) {
      this.obstacles.query(x - radius, z - radius, x + radius, z + radius, _movers);
      for (const mover of _movers) {
        if (mover.position.y + mover.height <= y || mover.position.y >= head) continue;
        if (circleVsObb(mover, x, z, radius, _hit)) return false;
      }
    }
    const b = this.bounds;
    return !b || (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ);
  }

  /** 腳下的地面高度：地形，或頂面不高於 maxTop 的方塊（例如人行道） */
  groundHeight(x, z, maxTop, probeRadius) {
    let ground = this.groundHeightAt(x, z, maxTop); // maxTop：[北台灣隧道] 人在隧道裡面
    const surface = this.collision.surfaceTop(x, z, maxTop); // 高架橋、匝道
    if (surface > ground) ground = surface;
    this.collision.query(x - probeRadius, z - probeRadius, x + probeRadius, z + probeRadius, _nearby);
    for (const box of _nearby) {
      if (box.maxY > maxTop || box.maxY <= ground) continue;
      if (box.obb) {
        if (distanceToObb(box.obb, x, z) <= probeRadius) ground = box.maxY;
        continue;
      }
      const dx = x - clamp(x, box.minX, box.maxX);
      const dz = z - clamp(z, box.minZ, box.maxZ);
      if (dx * dx + dz * dz <= probeRadius * probeRadius) ground = box.maxY;
    }
    return ground;
  }

  _step(body, dt) {
    const p = body.position;
    const v = body.velocity;
    const wasOnGround = body.onGround;

    // 1) 水平移動，再把角色推出障礙物
    p.x += v.x * dt;
    p.z += v.z * dt;
    this._resolveWalls(body);
    this._applyBounds(body);

    // 2) 垂直移動（重力）
    v.y -= this.gravity * dt;
    const previousY = p.y;
    p.y += v.y * dt;
    if (v.y > 0) this._bumpHead(body, previousY); // [北台灣隧道] 跳起來頂到天花板

    // 3) 找出腳下的地面：地形或可以站上去的方塊頂面
    const ground = this.groundHeight(p.x, p.z, Math.max(previousY, p.y) + this.stepHeight, body.radius * 0.5);
    if (p.y <= ground) {
      p.y = ground;
      if (v.y <= 0) {
        v.y = 0;
        body.onGround = true;
      } else {
        body.onGround = false;
      }
    } else if (wasOnGround && v.y <= 0 && p.y - ground <= this.stepHeight) {
      // 走下台階時貼著地面，不會短暫「飄起來」
      p.y = ground;
      v.y = 0;
      body.onGround = true;
    } else {
      body.onGround = false;
    }
  }

  _resolveWalls(body) {
    const p = body.position;
    const r = body.radius;
    const stepTop = p.y + this.stepHeight;
    const head = p.y + body.height;

    for (let iteration = 0; iteration < 3; iteration++) {
      let pushed = false;
      this.collision.query(p.x - r, p.z - r, p.x + r, p.z + r, _nearby);

      for (const box of _nearby) {
        if (box.maxY <= stepTop) continue; // 夠低，可以直接踏上去
        if (box.minY >= head || box.tag === 'ceiling') continue; // 在頭頂上方
        if (box.obb) {
          // 斜的牆：和撞到車子的算法一樣
          const hit = circleVsObb(box.obb, p.x, p.z, r, _hit);
          if (!hit) continue;
          this._push(body, hit.nx, hit.nz, hit.depth);
          pushed = true;
          continue;
        }

        const closestX = clamp(p.x, box.minX, box.maxX);
        const closestZ = clamp(p.z, box.minZ, box.maxZ);
        const dx = p.x - closestX;
        const dz = p.z - closestZ;
        const distanceSq = dx * dx + dz * dz;
        if (distanceSq >= r * r) continue;

        let nx;
        let nz;
        let push;
        if (distanceSq > 1e-10) {
          const distance = Math.sqrt(distanceSq);
          nx = dx / distance;
          nz = dz / distance;
          push = r - distance;
        } else {
          // 圓心已經在方塊內：從最近的一邊推出去
          const left = p.x - box.minX;
          const right = box.maxX - p.x;
          const back = p.z - box.minZ;
          const front = box.maxZ - p.z;
          const nearest = Math.min(left, right, back, front);
          if (nearest === left) [nx, nz, push] = [-1, 0, left + r];
          else if (nearest === right) [nx, nz, push] = [1, 0, right + r];
          else if (nearest === back) [nx, nz, push] = [0, -1, back + r];
          else [nx, nz, push] = [0, 1, front + r];
        }
        this._push(body, nx, nz, push);
        pushed = true;
      }

      // 車子這類會移動、而且有旋轉角度的障礙物（不能當台階踩上去，只有腳完全高過車頂才不會擋住）
      if (this.obstacles) {
        this.obstacles.query(p.x - r, p.z - r, p.x + r, p.z + r, _movers);
        for (const mover of _movers) {
          if (mover.position.y + mover.height <= p.y || mover.position.y >= head) continue;
          const hit = circleVsObb(mover, p.x, p.z, r, _hit);
          if (!hit) continue;
          this._push(body, hit.nx, hit.nz, hit.depth);
          pushed = true;
        }
      }
      if (!pushed) break;
    }
  }

  /** 往上跳時碰到天花板：停在天花板下面，開始往下掉 */
  _bumpHead(body, previousY) {
    const p = body.position;
    this.collision.query(p.x, p.z, p.x, p.z, _nearby);
    for (const box of _nearby) {
      if (box.tag !== 'ceiling' || box.minY < previousY + body.height - 0.3 || box.minY > p.y + body.height) continue;
      if (box.obb && distanceToObb(box.obb, p.x, p.z) > 0) continue;
      p.y = Math.max(previousY, box.minY - body.height);
      body.velocity.y = 0;
    }
  }

  /** 把角色往 (nx, nz) 推開，並移除「撞向牆面」的速度，剩下的部分讓角色沿牆滑動 */
  _push(body, nx, nz, distance) {
    const p = body.position;
    const v = body.velocity;
    p.x += nx * distance;
    p.z += nz * distance;
    const into = v.x * nx + v.z * nz;
    if (into < 0) {
      v.x -= into * nx;
      v.z -= into * nz;
    }
  }

  _applyBounds(body) {
    const b = this.bounds;
    if (!b) return;
    const p = body.position;
    const v = body.velocity;
    if (p.x < b.minX) {
      p.x = b.minX;
      v.x = Math.max(0, v.x);
    } else if (p.x > b.maxX) {
      p.x = b.maxX;
      v.x = Math.min(0, v.x);
    }
    if (p.z < b.minZ) {
      p.z = b.minZ;
      v.z = Math.max(0, v.z);
    } else if (p.z > b.maxZ) {
      p.z = b.maxZ;
      v.z = Math.min(0, v.z);
    }
  }
}
