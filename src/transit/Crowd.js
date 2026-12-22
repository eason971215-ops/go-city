import { Vector3 } from 'three';
import { CharacterModel } from '../player/CharacterModel.js';
import { completeLook } from '../player/People.js';

/**
 * [人流] 會走動的路人（捷運月台、車廂、公車站）：上車的人走向車門、下車的人從車門走出來。
 *
 * 用 CharacterModel 的走路動畫：每個人有一個「假的玩家」（位置、速度、要走的方向），
 * 照著 path 一點一點走過去；走完叫 onDone（例如走進車門就消失）。
 * 沒有 path 的人站著（或坐著）呼吸。
 *
 * add(scene, x, y, z, yaw, colors, pose) → walker；walker.walk(points, { speed, onDone })；update(dt)；clear()。
 */

export class Crowd {
  constructor(rand) {
    this.rand = rand;
    this.list = [];
    this._looks = [];
  }

  add(parent, x, y, z, yaw, colors = {}, pose = 'stand') {
    const look = completeLook(colors, this.rand, this._looks.slice(-8));
    this._looks.push(look);
    const model = new CharacterModel({ colors: look });
    model.setPose(pose);
    model.root.position.set(x, y, z);
    model.setFacing(yaw);
    model.idle(this.rand.range(0, 4));
    parent.add(model.root);
    const walker = {
      model,
      parent,
      pose,
      path: null,
      speed: 1.3,
      onDone: null,
      wait: 0,
      data: null,
      body: { position: new Vector3(x, y, z), velocity: new Vector3(), moveDirection: new Vector3(), hasMoveInput: false, onGround: true },
      walk: (points, { speed = 1.3, onDone = null, delay = 0 } = {}) => {
        if (walker.pose !== 'stand') {
          walker.pose = 'stand';
          model.setPose('stand');
        }
        walker.path = points.map((p) => ({ x: p.x, z: p.z }));
        walker.speed = speed;
        walker.onDone = onDone;
        walker.wait = delay;
        walker.body.position.copy(model.root.position);
      },
    };
    this.list.push(walker);
    return walker;
  }

  remove(walker) {
    const i = this.list.indexOf(walker);
    if (i >= 0) this.list.splice(i, 1);
    walker.parent.remove(walker.model.root);
    walker.model.dispose();
  }

  clear() {
    for (const walker of [...this.list]) this.remove(walker);
    this._looks.length = 0;
  }

  update(dt) {
    for (const walker of [...this.list]) {
      const { model, body } = walker;
      if (walker.hideWhileWaiting) model.visible = Boolean(walker.path) && walker.wait <= 0;
      if (!walker.path || walker.wait > 0) {
        walker.wait -= dt;
        model.idle(dt);
        continue;
      }
      const target = walker.path[0];
      const dx = target.x - body.position.x;
      const dz = target.z - body.position.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.12) {
        walker.path.shift();
        if (walker.path.length === 0) {
          walker.path = null;
          body.velocity.set(0, 0, 0);
          body.hasMoveInput = false;
          model.update(dt, body);
          const done = walker.onDone;
          walker.onDone = null;
          if (done) done(walker);
        }
        continue;
      }
      const step = Math.min(d, walker.speed * dt);
      body.moveDirection.set(dx / d, 0, dz / d);
      body.velocity.set((dx / d) * walker.speed, 0, (dz / d) * walker.speed);
      body.hasMoveInput = true;
      body.position.x += (dx / d) * step;
      body.position.z += (dz / d) * step;
      model.update(dt, body);
    }
  }
}
