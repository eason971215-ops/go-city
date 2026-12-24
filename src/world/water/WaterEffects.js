import { BufferAttribute, BufferGeometry, CanvasTexture, DoubleSide, Mesh, MeshBasicMaterial, PlaneGeometry, Points, PointsMaterial } from 'three';

const RINGS = 26;
const DROPS = 120;

/** [水面] 游泳的漣漪、划水的白沫、跳進水裡濺起來的水花（物件先做好重複用） */
export class WaterEffects {
  constructor(scene) {
    this.scene = scene;
    const geometry = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const map = ringTexture();
    this.rings = Array.from({ length: RINGS }, () => {
      const mesh = new Mesh(geometry, new MeshBasicMaterial({ map, color: '#dfeeee', transparent: true, depthWrite: false, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -16 }));
      mesh.visible = false;
      mesh.name = 'WaterRing';
      scene.add(mesh);
      return { mesh, age: 0, life: 0, size: 1, alpha: 0 };
    });
    this._ring = 0;
    this._pos = new Float32Array(DROPS * 3).fill(-9999);
    this._vel = new Float32Array(DROPS * 3);
    this._floor = new Float32Array(DROPS);
    this._drop = 0;
    this._live = 0;
    const drops = new BufferGeometry();
    drops.setAttribute('position', new BufferAttribute(this._pos, 3));
    this.drops = new Points(drops, new PointsMaterial({ color: '#e4f1f3', size: 0.075, transparent: true, opacity: 0.85, depthWrite: false, map: dotTexture() }));
    this.drops.frustumCulled = false;
    this.drops.visible = false;
    this.drops.name = 'WaterDrops';
    scene.add(this.drops);
    this._timer = 0;
  }

  ring(x, y, z, size = 2, alpha = 0.5, life = 1.6) {
    const r = this.rings[this._ring];
    this._ring = (this._ring + 1) % RINGS;
    Object.assign(r, { age: 0, life, size, alpha });
    r.mesh.position.set(x, y + 0.03, z);
    r.mesh.rotation.y = Math.random() * Math.PI * 2;
    r.mesh.visible = true;
  }

  spray(x, y, z, count, power) {
    for (let k = 0; k < count; k++) {
      const q = this._drop * 3;
      const angle = Math.random() * Math.PI * 2;
      const out = (0.4 + Math.random()) * power;
      this._pos.set([x + Math.cos(angle) * 0.25, y + 0.05, z + Math.sin(angle) * 0.25], q);
      this._vel.set([Math.cos(angle) * out, (1 + Math.random() * 1.6) * power, Math.sin(angle) * out], q);
      this._floor[this._drop] = y;
      this._drop = (this._drop + 1) % DROPS;
    }
    this._live = 2.5;
  }

  /** 跳進、掉進水裡 */
  splash(x, y, z, strength) {
    this.spray(x, y, z, Math.round(25 + strength * 50), 1.2 + strength * 1.9);
    for (let k = 0; k < 3; k++) this.ring(x, y, z, 2.5 + strength * 2 + k * 1.3, 0.75 - k * 0.15, 1.3 + k * 0.5);
  }

  /** 有人在水裡動：每隔一下子留一圈漣漪。who 需要有 position、velocity、swim */
  trail(dt, who, facing = 0) {
    const s = who.swim;
    if (!s) return;
    const speed = Math.hypot(who.velocity.x, who.velocity.z);
    who._ripple = (who._ripple ?? 0) - dt * (0.7 + speed * 0.75);
    if (who._ripple > 0) return;
    who._ripple = 1;
    const p = who.position;
    const moving = speed > 0.5;
    this.ring(p.x, s.surface, p.z, moving ? 2.2 : 1.7, moving ? 0.42 : 0.24, moving ? 1.7 : 2.2);
    if (moving && s.active) {
      const back = 0.95; // 腳在後面打水
      const x = p.x + Math.sin(facing) * back;
      const z = p.z + Math.cos(facing) * back;
      this.spray(x, s.surface, z, speed > 3.2 ? 9 : 4, 0.75 + speed * 0.12);
      this.ring(x, s.surface, z, 1.1, 0.55, 0.8);
    }
  }

  update(dt) {
    for (const r of this.rings) {
      if (!r.mesh.visible) continue;
      r.age += dt;
      const t = r.age / r.life;
      if (t >= 1) {
        r.mesh.visible = false;
        continue;
      }
      const size = r.size * (0.2 + 0.8 * Math.sqrt(t));
      r.mesh.scale.set(size, 1, size);
      r.mesh.material.opacity = r.alpha * (1 - t) ** 1.5;
    }
    this._live -= dt;
    this.drops.visible = this._live > 0;
    if (!this.drops.visible) return;
    for (let k = 0; k < DROPS; k++) {
      const q = k * 3;
      if (this._pos[q + 1] < -9000) continue;
      this._vel[q + 1] -= 9.8 * dt;
      for (let a = 0; a < 3; a++) this._pos[q + a] += this._vel[q + a] * dt;
      if (this._pos[q + 1] < this._floor[k]) this._pos[q + 1] = -9999;
    }
    this.drops.geometry.attributes.position.needsUpdate = true;
  }
}

function canvasTexture(size, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d'), size);
  return new CanvasTexture(canvas);
}

function ringTexture() {
  return canvasTexture(128, (ctx, n) => {
    const g = ctx.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
    for (const [at, a] of [[0, 0], [0.5, 0], [0.6, 0.3], [0.66, 0.05], [0.8, 0.1], [0.89, 1], [0.96, 0.15], [1, 0]]) g.addColorStop(at, `rgba(255,255,255,${a})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, n, n);
  });
}

function dotTexture() {
  return canvasTexture(16, (ctx, n) => {
    const g = ctx.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, n, n);
  });
}
