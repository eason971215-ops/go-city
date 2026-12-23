import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, PointLight, Points, ShaderMaterial } from 'three';

/**
 * [節日活動] 煙火：台北 101 跨年煙火（也可以在手機「活動」App 預覽）。
 *
 * 所有火花放在同一個 Points 裡（一次畫完）；每顆火花在 CPU 上算速度、重力、空氣阻力、淡出。
 * 煙火的種類、顏色、節奏都是自己設計的：從塔身四面往外噴、塔頂往上打、最後一分鐘全部一起放。
 */

const MAX = 14000; // 最多同時幾顆火花
const GRAVITY = 9.8;
const SOUND_SPEED = 343;

const PALETTES = [
  ['#ffd36a', '#fff3c4'], // 金
  ['#ff4d6d', '#ffc2cf'], // 紅
  ['#5ad1ff', '#d8f6ff'], // 藍
  ['#7dff8a', '#e3ffe6'], // 綠
  ['#c77dff', '#f0dcff'], // 紫
  ['#ffffff', '#fff8e0'], // 白
  ['#ff9a3c', '#ffe1bf'], // 橘
];

const VERTEX = /* glsl */ `
  attribute vec3 color;
  attribute float alpha;
  attribute float size;
  varying vec3 vColor;
  varying float vAlpha;
  uniform float uScale;
  void main() {
    vColor = color;
    vAlpha = alpha;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(size * uScale / -mv.z, 1.5, 64.0);
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAGMENT = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    float d = dot(p, p) * 4.0;
    if (d > 1.0) discard;
    float glow = exp(-d * 3.5);
    gl_FragColor = vec4(vColor * (0.6 + glow), vAlpha * glow);
  }
`;

export class Fireworks {
  /**
   * @param {object} scene three.js 場景
   * @param {object} options { audio：game.audio（爆炸聲）, listener()：回傳聽的人的位置 {x,y,z} }
   */
  constructor(scene, { audio = null, listener = null } = {}) {
    this.scene = scene;
    this.audio = audio;
    this.listener = listener;
    this.pos = new Float32Array(MAX * 3);
    this.col = new Float32Array(MAX * 3);
    this.alpha = new Float32Array(MAX);
    this.size = new Float32Array(MAX);
    this.vel = new Float32Array(MAX * 3);
    this.life = new Float32Array(MAX); // 剩下幾秒（<= 0 是空的）
    this.maxLife = new Float32Array(MAX);
    this.drag = new Float32Array(MAX);
    this.grav = new Float32Array(MAX);
    this.base = new Float32Array(MAX * 3); // 原本的顏色（淡出時從這裡算）
    this.flags = new Uint8Array(MAX); // 1 閃爍、2 拖尾（一路掉小火花）、4 火箭（時間到爆開）
    this.burst = new Array(MAX); // 火箭爆開的樣子
    this._free = 0; // 從這裡開始找空位
    this.active = 0;

    const geometry = new BufferGeometry();
    this._attr = {
      position: new BufferAttribute(this.pos, 3),
      color: new BufferAttribute(this.col, 3),
      alpha: new BufferAttribute(this.alpha, 1),
      size: new BufferAttribute(this.size, 1),
    };
    for (const [name, attr] of Object.entries(this._attr)) {
      attr.setUsage?.(35048); // DynamicDrawUsage
      geometry.setAttribute(name, attr);
    }
    geometry.setDrawRange(0, 0);
    this.material = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { uScale: { value: 600 } },
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      fog: false,
    });
    this.points = new Points(geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    this.points.visible = false;
    scene.add(this.points);

    this.light = null; // 爆開的閃光（表演中才加進場景）
    this._flash = 0;
    this._flashColor = new Color();
    this._tmp = new Color();
    this._used = 0; // 目前用到第幾顆（畫的範圍）
  }

  /** 畫面高度改變時呼叫：火花大小跟著畫面比例 */
  setViewportHeight(height, fov = 60) {
    this.material.uniforms.uScale.value = height / (2 * Math.tan((fov * Math.PI) / 360));
  }

  /** 表演開始：加入閃光燈（要用到的時候才加，平常不影響效能） */
  begin() {
    if (!this.light) {
      this.light = new PointLight('#ffffff', 0, 2600, 0);
      this.scene.add(this.light);
    }
    this.points.visible = true;
  }

  /** 表演結束：等火花都掉完再把燈拿掉 */
  end() {
    this._ending = true;
  }

  // ---------- 發射 ----------

  _spawn() {
    for (let k = 0; k < MAX; k++) {
      const i = (this._free + k) % MAX;
      if (this.life[i] <= 0) {
        this._free = (i + 1) % MAX;
        if (i >= this._used) this._used = i + 1;
        this.active++;
        return i;
      }
    }
    return -1;
  }

  _set(i, x, y, z, vx, vy, vz, color, life, { size = 6, drag = 0.9, grav = 1, flags = 0 } = {}) {
    const p = i * 3;
    this.pos[p] = x;
    this.pos[p + 1] = y;
    this.pos[p + 2] = z;
    this.vel[p] = vx;
    this.vel[p + 1] = vy;
    this.vel[p + 2] = vz;
    this.base[p] = color.r;
    this.base[p + 1] = color.g;
    this.base[p + 2] = color.b;
    this.col[p] = color.r;
    this.col[p + 1] = color.g;
    this.col[p + 2] = color.b;
    this.alpha[i] = 1;
    this.size[i] = size;
    this.life[i] = life;
    this.maxLife[i] = life;
    this.drag[i] = drag;
    this.grav[i] = grav;
    this.flags[i] = flags;
  }

  /**
   * 發射一顆會飛上去再爆開的火箭。
   * from {x,y,z} 發射點，to {x,y,z} 爆開的位置，shape：爆開的樣子（見 _explode）
   */
  launch(from, to, shape) {
    const i = this._spawn();
    if (i < 0) return;
    const time = shape.rise ?? 1.6;
    const vx = (to.x - from.x) / time;
    const vz = (to.z - from.z) / time;
    const vy = (to.y - from.y) / time + 0.5 * GRAVITY * 0.35 * time;
    this._set(i, from.x, from.y, from.z, vx, vy, vz, this._tmp.set('#ffe2a8'), time, { size: 16, drag: 1, grav: 0.35, flags: 4 | 2 });
    this.burst[i] = shape;
  }

  /** 直接在某個位置爆開（塔身旁邊的「瀑布」、「噴泉」不用火箭） */
  explode(at, shape) {
    this._explode(at.x, at.y, at.z, shape);
  }

  /**
   * 爆開：shape = { type, colors:[主色,亮色], count, speed, life, dir? }
   * type：peony 圓球、chrys 菊花（拖尾）、willow 柳（金色垂下）、ring 圓環、strobe 閃爍、palm 棕櫚、fan 扇形（往 dir 方向噴）
   */
  _explode(x, y, z, shape) {
    const type = shape.type ?? 'peony';
    const [main, bright] = (shape.colors ?? PALETTES[0]).map((c) => new Color(c));
    const count = shape.count ?? 160;
    const speed = (shape.speed ?? 38) * 2; // 公尺／秒：101 有 508 公尺高，煙火要夠大
    const life = shape.life ?? 2.4;
    const ringAxis = shape.axis ?? randomUnit();
    for (let k = 0; k < count; k++) {
      const i = this._spawn();
      if (i < 0) break;
      let dx;
      let dy;
      let dz;
      let s = speed * (0.85 + Math.random() * 0.3);
      if (type === 'ring') {
        // 在和 ringAxis 垂直的平面上排成一圈
        const a = (k / count) * Math.PI * 2;
        const [ux, uy, uz, vx, vy, vz] = basis(ringAxis);
        dx = Math.cos(a) * ux + Math.sin(a) * vx;
        dy = Math.cos(a) * uy + Math.sin(a) * vy;
        dz = Math.cos(a) * uz + Math.sin(a) * vz;
      } else if (type === 'fan') {
        // 往 dir 方向的扇形（從塔身往外噴）
        const d = shape.dir;
        const spread = 0.55;
        dx = d.x + (Math.random() - 0.5) * spread;
        dy = d.y + (Math.random() - 0.3) * spread;
        dz = d.z + (Math.random() - 0.5) * spread;
        const l = Math.hypot(dx, dy, dz);
        dx /= l;
        dy /= l;
        dz /= l;
        s *= 0.6 + Math.random() * 0.6;
      } else if (type === 'palm') {
        // 幾條粗的枝往外垂
        const arms = 9;
        const a = (Math.floor(k / (count / arms)) / arms) * Math.PI * 2;
        const up = 0.35 + Math.random() * 0.25;
        dx = Math.cos(a) * (1 - up);
        dy = up;
        dz = Math.sin(a) * (1 - up);
        s *= 0.8 + (k % 7) * 0.04;
      } else {
        [dx, dy, dz] = randomUnit();
      }
      const color = Math.random() < 0.25 ? bright : main;
      const options = { size: 15, drag: 0.92, grav: 1, flags: 0 };
      let l = life * (0.8 + Math.random() * 0.4);
      if (type === 'chrys' || type === 'palm') options.flags = 2;
      if (type === 'willow') {
        options.drag = 0.6;
        options.grav = 0.5;
        options.flags = 2;
        options.size = 12;
        l = life * 1.8;
      }
      if (type === 'strobe') options.flags = 1;
      if (type === 'fan') {
        options.drag = 0.8;
        options.size = 12;
        l = life * 0.7;
      }
      this._set(i, x, y, z, dx * s, dy * s, dz * s, color, l, options);
    }
    // 閃光、聲音
    this._flash = Math.min(3, this._flash + count / 120);
    this._flashColor.copy(main);
    if (this.light) this.light.position.set(x, y, z);
    this._boom(x, y, z, count);
  }

  _boom(x, y, z, count) {
    const audio = this.audio;
    const ear = this.listener?.();
    if (!audio?.firework || !ear) return;
    const distance = Math.hypot(x - ear.x, y - ear.y, z - ear.z);
    audio.firework(distance, Math.min(1, count / 220), distance / SOUND_SPEED);
  }

  // ---------- 每格 ----------

  update(dt) {
    if (!this.points.visible) return;
    dt = Math.min(dt, 0.05);
    const { pos, vel, life, maxLife, drag, grav, flags, alpha, col, base } = this;
    let used = 0;
    const toExplode = [];
    const trails = [];
    for (let i = 0; i < this._used; i++) {
      if (life[i] <= 0) continue;
      life[i] -= dt;
      const p = i * 3;
      if (life[i] <= 0) {
        alpha[i] = 0;
        this.active--;
        if (flags[i] & 4) toExplode.push([pos[p], pos[p + 1], pos[p + 2], this.burst[i]]);
        continue;
      }
      used = i + 1;
      const k = Math.pow(drag[i], dt * 6);
      vel[p] *= k;
      vel[p + 1] = vel[p + 1] * k - GRAVITY * grav[i] * dt;
      vel[p + 2] *= k;
      pos[p] += vel[p] * dt;
      pos[p + 1] += vel[p + 1] * dt;
      pos[p + 2] += vel[p + 2] * dt;
      const t = life[i] / maxLife[i]; // 1 → 0
      let a = flags[i] & 4 ? 1 : Math.min(1, t * 1.6);
      if (flags[i] & 1) a *= Math.random() < 0.45 ? 1 : 0.08; // 閃爍
      alpha[i] = a;
      // 越接近熄滅越偏紅、偏暗
      const warm = 1 - t;
      col[p] = base[p];
      col[p + 1] = base[p + 1] * (1 - warm * 0.45);
      col[p + 2] = base[p + 2] * (1 - warm * 0.7);
      if (flags[i] & 2 && Math.random() < dt * 22) trails.push(p, t);
    }
    this._used = used; // 新的火花（拖尾、爆開）在 _spawn 裡會把範圍撐大
    // 拖尾：在火花後面留一顆很快熄滅的小火花
    for (let n = 0; n < trails.length; n += 2) {
      const p = trails[n];
      const j = this._spawn();
      if (j < 0) break;
      this._tmp.setRGB(base[p] * 0.9, base[p + 1] * 0.7, base[p + 2] * 0.5);
      this._set(j, pos[p], pos[p + 1], pos[p + 2], vel[p] * 0.1, vel[p + 1] * 0.1, vel[p + 2] * 0.1, this._tmp, 0.5 + trails[n + 1] * 0.5, { size: 9, drag: 0.8, grav: 0.3 });
    }
    for (const [x, y, z, shape] of toExplode) this._explode(x, y, z, shape);
    if (this.active <= 0) {
      this.active = 0;
      this._used = 0;
    }
    const geometry = this.points.geometry;
    geometry.setDrawRange(0, this._used);
    for (const attr of Object.values(this._attr)) {
      attr.needsUpdate = true;
      attr.clearUpdateRanges?.();
      attr.addUpdateRange?.(0, this._used * attr.itemSize);
    }
    // 閃光慢慢暗下來
    this._flash = Math.max(0, this._flash - dt * 4);
    if (this.light) {
      this.light.color.copy(this._flashColor);
      this.light.intensity = this._flash * 3.5; // 照亮城市一點點，不要整片變色
    }
    if (this._ending && this.active === 0) {
      this._ending = false;
      this.points.visible = false;
      if (this.light) {
        this.scene.remove(this.light);
        this.light.dispose?.();
        this.light = null;
      }
    }
  }
}

/**
 * 煙火表演的節目單：從台北 101 放。tower = { cx, cz, half, angle, ground }。
 * duration 秒數；finale 最後幾秒全部一起放。回傳 [{ at, fire(fireworks) }]，照時間排好。
 */
export function buildShow(tower, { duration = 300, finale = 45, seed = 2027 } = {}) {
  const random = mulberry(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const { cx, cz, half, angle } = tower;
  const ground = tower.ground ?? 0;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // 塔身四個面的外側方向
  const faces = [0, 1, 2, 3].map((k) => {
    const a = (k * Math.PI) / 2;
    const fx = Math.cos(a);
    const fz = Math.sin(a);
    return { x: fx * cos - fz * sin, z: fx * sin + fz * cos };
  });
  const events = [];
  const add = (at, fire) => events.push({ at, fire });
  const top = { x: cx, y: ground + 450, z: cz };

  let t = 2;
  while (t < duration) {
    const left = duration - t;
    const inFinale = left < finale;
    const progress = t / duration;
    // 節奏：開場慢、中段穩定、最後一分鐘很密
    const gap = inFinale ? 0.12 + random() * 0.18 : 0.45 + random() * (1.1 - progress * 0.6);
    const kind = random();
    const colors = pick(PALETTES);
    if (kind < 0.45) {
      // 塔身往外噴：同一個高度四面一起
      const floorY = ground + 60 + Math.floor(random() * 8) * 42;
      const scale = 0.6 + (floorY - ground) / 500;
      const shape = { type: 'fan', colors, count: inFinale ? 70 : 50, speed: 30, life: 2 };
      for (const f of faces) {
        add(t, (fw) => fw.explode({ x: cx + f.x * half * scale, y: floorY, z: cz + f.z * half * scale }, { ...shape, dir: { x: f.x, y: 0.15, z: f.z } }));
      }
    } else {
      // 從塔身打上去，在塔的旁邊、上面爆開
      const type = pick(['peony', 'chrys', 'willow', 'ring', 'strobe', 'palm', 'peony', 'chrys']);
      const f = pick(faces);
      const from = { x: cx + f.x * half * 0.9, y: ground + 120 + random() * 200, z: cz + f.z * half * 0.9 };
      const out = 60 + random() * 140;
      const to = { x: from.x + f.x * out + (random() - 0.5) * 60, y: ground + 260 + random() * 300, z: from.z + f.z * out + (random() - 0.5) * 60 };
      const big = type === 'willow' || type === 'palm' ? 1.2 : 1;
      add(t, (fw) => fw.launch(from, to, { type, colors, count: Math.round((140 + random() * 120) * big), speed: 34 + random() * 18, life: 2.2 + random() * 0.8, rise: 1.4 + random() * 0.6 }));
    }
    // 塔頂的尖塔：偶爾往上打一顆大的
    if (random() < (inFinale ? 0.35 : 0.12)) {
      const type = pick(['peony', 'chrys', 'ring']);
      add(t + 0.05, (fw) => fw.launch(top, { x: top.x + (random() - 0.5) * 80, y: top.y + 120 + random() * 120, z: top.z + (random() - 0.5) * 80 }, { type, colors: pick(PALETTES), count: 260, speed: 52, life: 2.8, rise: 1.8 }));
    }
    t += gap;
  }
  // 最後一下：金色的大柳
  add(duration, (fw) => {
    for (let k = 0; k < 6; k++) {
      fw.launch(top, { x: top.x + (k - 2.5) * 50, y: top.y + 160, z: top.z + (k % 2) * 40 - 20 }, { type: 'willow', colors: PALETTES[0], count: 300, speed: 46, life: 3.2, rise: 2 });
    }
  });
  events.sort((a, b) => a.at - b.at);
  return events;
}

function randomUnit() {
  const u = Math.random() * 2 - 1;
  const a = Math.random() * Math.PI * 2;
  const r = Math.sqrt(1 - u * u);
  return [r * Math.cos(a), u, r * Math.sin(a)];
}

/** 和 n 垂直的兩個方向 */
function basis([nx, ny, nz]) {
  const ax = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  let ux = ny * ax[2] - nz * ax[1];
  let uy = nz * ax[0] - nx * ax[2];
  let uz = nx * ax[1] - ny * ax[0];
  const l = Math.hypot(ux, uy, uz);
  ux /= l;
  uy /= l;
  uz /= l;
  return [ux, uy, uz, ny * uz - nz * uy, nz * ux - nx * uz, nx * uy - ny * ux];
}

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
