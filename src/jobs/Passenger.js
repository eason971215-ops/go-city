import { CharacterModel } from '../player/CharacterModel.js';
import { completeLook } from '../player/People.js'; // [人物細緻]

/**
 * [打工] 路邊招手的乘客（計程車）：用玩家角色的模型（CharacterModel）換一套隨機的衣服。
 *
 * - wait(x, y, z, yaw)：站在人行道上、面向馬路，舉起右手招車
 * - walkTo(x, z, maxTime, done)：走過去（上車、下車後走回家），走到了或時間到就消失，再呼叫 done
 * - hide()：直接消失
 * - copyLook(other)：換成和另一位一樣的衣服（同一個人從車上下來）
 * 每格畫面呼叫 update(dt, heightAt)。
 */

const JACKETS = ['#3a6ea5', '#b23a3a', '#2f2f35', '#e0d8c8', '#5f7f3a', '#d9822b', '#7a4f9a', '#8a8f98', '#e6b422', '#2d8a8a'];
const PANTS = ['#2b2f3a', '#3b4a6b', '#1d1f24', '#6b5a45', '#4a4e57', '#c9c2b0'];
const SKINS = ['#e2b48d', '#d9a27a', '#f0c8a4', '#c68e62', '#e8bf9a'];
const HAIRS = ['#1a1410', '#2b1d14', '#3b2a1e', '#6b4a2e', '#9a9a9a', '#151515'];
const BAGS = ['#2e4b5a', '#5a2e2e', '#333333', '#7a6248'];
const WALK_SPEED = 1.5;

export class Passenger {
  constructor(scene) {
    this.model = new CharacterModel({ colors: { backpack: null } });
    this.model.visible = false;
    scene.add(this.model.root);
    this.colors = null; // 現在的衣服顏色（restyle 抽的）
    this.state = 'hidden'; // hidden｜wait（招手）｜walk
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this._time = 0;
    this._walk = null; // { x, z, timer, done }
    // 給 CharacterModel.update 用的「玩家」（只有走路動畫要用到的欄位）
    this._body = {
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      moveDirection: { x: 0, y: 0, z: 0 },
      hasMoveInput: true,
      onGround: true,
    };
  }

  get visible() {
    return this.state !== 'hidden';
  }

  /** 換一個人（隨機的衣服、髮色、有沒有背包） */
  restyle(rand) {
    const last = this.colors;
    this.colors = completeLook({
      jacket: rand.pick(JACKETS),
      pants: rand.pick(PANTS),
      skin: rand.pick(SKINS),
      hair: rand.pick(HAIRS),
      collar: rand.chance(0.5) ? '#f2efe8' : rand.pick(JACKETS),
      backpack: rand.chance(0.35) ? rand.pick(BAGS) : null,
    }, rand, last ? [last] : []); // [人物細緻] 和上一位不要太像
    this.model.setColors(this.colors);
  }

  /** 換成和 other 一樣的衣服 */
  copyLook(other) {
    if (!other.colors || other.colors === this.colors) return;
    this.colors = other.colors;
    this.model.setColors(this.colors);
  }

  /** 站在 (x, y, z)、面向 yaw，舉手招車（wave = false：只是站著等） */
  wait(x, y, z, yaw, wave = true) {
    this.state = 'wait';
    this.wave = wave;
    this._walk = null;
    this.x = x;
    this.y = y;
    this.z = z;
    this.model.root.position.set(x, y, z);
    this.model.setFacing(yaw);
    this.model.setPose('stand');
    this.model.visible = true;
  }

  /** 從 (x, z) 出現（下車），或從現在的位置走到 (tx, tz)；走到了或過了 maxTime 秒就消失，然後呼叫 done */
  walkTo(tx, tz, maxTime, done = null, from = null) {
    if (from) {
      this.x = from.x;
      this.y = from.y;
      this.z = from.z;
    }
    this.state = 'walk';
    this._walk = { x: tx, z: tz, timer: maxTime, done };
    this.model.setPose('stand');
    this.model.visible = true;
  }

  hide() {
    this.state = 'hidden';
    this._walk = null;
    this.model.visible = false;
  }

  /** heightAt(x, z)：腳下的高度（人行道上比路面高） */
  update(dt, heightAt) {
    if (this.state === 'hidden') return;
    this._time += dt;
    const model = this.model;
    if (this.state === 'wait') {
      model.idle(dt);
      if (!this.wave) return;
      // 舉起右手往外伸、手掌左右揮（叫計程車）
      const wave = Math.sin(this._time * 7);
      model.rightArm.shoulder.rotation.set(-0.35, 0, 2.35 + 0.22 * wave);
      model.rightArm.elbow.rotation.x = 0.55 + 0.25 * Math.sin(this._time * 7 + 1.2);
      return;
    }
    const walk = this._walk;
    walk.timer -= dt;
    const dx = walk.x - this.x;
    const dz = walk.z - this.z;
    const distance = Math.hypot(dx, dz);
    const body = this._body;
    if (distance < 0.35 || walk.timer <= 0) {
      const done = walk.done;
      this.hide();
      done?.();
      return;
    }
    const step = Math.min(distance, WALK_SPEED * dt);
    this.x += (dx / distance) * step;
    this.z += (dz / distance) * step;
    const ground = heightAt(this.x, this.z);
    // 走上人行道時不要一下子跳上去
    this.y += (ground - this.y) * Math.min(1, dt * 12);
    body.position.x = this.x;
    body.position.y = this.y;
    body.position.z = this.z;
    body.velocity.x = (dx / distance) * WALK_SPEED;
    body.velocity.z = (dz / distance) * WALK_SPEED;
    body.moveDirection.x = dx / distance;
    body.moveDirection.z = dz / distance;
    model.update(dt, body);
  }

  dispose() {
    this.model.root.removeFromParent();
    this.model.dispose();
  }
}
