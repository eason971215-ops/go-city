import { Vector3 } from 'three';

const IGNORE = new Set(['streetLight', 'tree', 'trafficLight']); // 細細的東西擋不住視線
const FAR = 1500;

/**
 * 判斷玩家「看不看得到」某個位置：在鏡頭前方的範圍內，而且沒有被建築擋住。
 * 車流和行人都只在玩家看不到的地方出現或消失，才不會憑空冒出來。
 */
export class ViewCheck {
  constructor(collision, { halfAngle = 75, near = 30 } = {}) {
    this.collision = collision;
    this.cos = Math.cos((halfAngle * Math.PI) / 180);
    this.near = near; // 這個距離以內一律當作看得到
    this.position = new Vector3();
    this.direction = new Vector3(0, 0, -1);
  }

  /** 每次檢查前先讀一次鏡頭位置與方向 */
  read(camera) {
    this.position.copy(camera.position);
    camera.getWorldDirection(this.direction);
    this.direction.y = 0;
    if (this.direction.lengthSq() < 1e-6) this.direction.set(0, 0, -1);
    this.direction.normalize();
  }

  visible(x, y, z) {
    const cam = this.position;
    const dx = x - cam.x;
    const dy = y - cam.y;
    const dz = z - cam.z;
    const flat = Math.hypot(dx, dz);
    if (flat < this.near) return true;
    if (flat > FAR) return false; // [北台灣] 太遠了（霧裡只剩幾個像素）：當作看不到，也不用做很長的射線
    if ((dx * this.direction.x + dz * this.direction.z) / flat < this.cos) return false;
    const distance = Math.hypot(flat, dy);
    const hit = this.collision.raycast(cam.x, cam.y, cam.z, dx / distance, dy / distance, dz / distance, distance, IGNORE);
    return hit >= distance - 4;
  }
}
