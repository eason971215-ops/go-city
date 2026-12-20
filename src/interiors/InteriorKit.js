import { CanvasTexture, Color, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, RepeatWrapping, SRGBColorSpace } from 'three';
import { GeometryBuilder } from '../utils/GeometryBuilder.js';
import { CollisionWorld } from '../physics/CollisionWorld.js';
import { createRandom } from '../utils/random.js';

/**
 * 室內的組件：房間（地板、牆、天花板、燈）與家具（櫃台、貨架、冰箱、桌椅、沙發、床…）。
 * 所有家具都是方塊，合併成幾個網格（同一種材質一次畫完），碰撞放進室內自己的碰撞世界。
 *
 * 房間座標：x 在 -W/2～W/2、z 在 -D～0；大門在 z = 0 那面牆的正中間，往 -Z 走進房間。
 * facing：家具正面朝向哪裡（'+z' 朝向大門、'-z'、'+x'、'-x'）。
 */

const _color = new Color();
const linear = (hex) => _color.set(hex).toArray();

// ---------- 貼圖（第一次用到才畫） ----------
const textureCache = new Map();

function canvasTexture(key, size, draw) {
  if (textureCache.has(key)) return textureCache.get(key);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  draw(ctx, size, createRandom(key.length * 977));
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.anisotropy = 4;
  textureCache.set(key, texture);
  return texture;
}

function noise(ctx, size, rand, amount, alpha) {
  for (let i = 0; i < amount; i++) {
    const v = Math.floor(rand.range(0, 255));
    ctx.fillStyle = `rgba(${v},${v},${v},${alpha})`;
    ctx.fillRect(rand.range(0, size), rand.range(0, size), rand.range(1, 3), rand.range(1, 3));
  }
}

const FLOORS = {
  // 磁磚：每張貼圖 2×2 片（地板 1 公尺貼一次 → 50 公分的磁磚）
  tile: (ctx, s, rand) => {
    ctx.fillStyle = '#f2f1ee';
    ctx.fillRect(0, 0, s, s);
    noise(ctx, s, rand, 900, 0.05);
    ctx.strokeStyle = 'rgba(90,90,90,0.35)';
    ctx.lineWidth = 3;
    for (let i = 0; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo((i * s) / 2, 0);
      ctx.lineTo((i * s) / 2, s);
      ctx.moveTo(0, (i * s) / 2);
      ctx.lineTo(s, (i * s) / 2);
      ctx.stroke();
    }
  },
  wood: (ctx, s, rand) => {
    const plank = s / 6;
    for (let i = 0; i < 6; i++) {
      const v = rand.range(0.85, 1.05);
      ctx.fillStyle = `rgb(${Math.round(196 * v)},${Math.round(150 * v)},${Math.round(104 * v)})`;
      ctx.fillRect(0, i * plank, s, plank);
      ctx.strokeStyle = 'rgba(80,50,20,0.25)';
      for (let k = 0; k < 6; k++) {
        ctx.beginPath();
        const y = i * plank + rand.range(4, plank - 4);
        ctx.moveTo(0, y);
        ctx.bezierCurveTo(s * 0.3, y + rand.range(-3, 3), s * 0.6, y + rand.range(-3, 3), s, y);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(60,35,15,0.5)';
      ctx.fillRect(0, i * plank, s, 2);
      ctx.fillRect(((i * 37) % 6) * (s / 6), i * plank, 2, plank);
    }
  },
  marble: (ctx, s, rand) => {
    ctx.fillStyle = '#ecebe7';
    ctx.fillRect(0, 0, s, s);
    ctx.strokeStyle = 'rgba(120,120,130,0.22)';
    for (let i = 0; i < 14; i++) {
      ctx.lineWidth = rand.range(0.6, 2.2);
      ctx.beginPath();
      let x = rand.range(0, s);
      let y = 0;
      ctx.moveTo(x, y);
      while (y < s) {
        x += rand.range(-18, 18);
        y += rand.range(10, 30);
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(80,80,80,0.25)';
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, s, s);
  },
  carpet: (ctx, s, rand) => {
    ctx.fillStyle = '#9a9a9a';
    ctx.fillRect(0, 0, s, s);
    noise(ctx, s, rand, 5000, 0.12);
  },
  concrete: (ctx, s, rand) => {
    ctx.fillStyle = '#b9b7b2';
    ctx.fillRect(0, 0, s, s);
    noise(ctx, s, rand, 3000, 0.08);
    ctx.strokeStyle = 'rgba(60,60,60,0.3)';
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, s, s);
  },
  plaster: (ctx, s, rand) => {
    ctx.fillStyle = '#f4f3f0';
    ctx.fillRect(0, 0, s, s);
    noise(ctx, s, rand, 1800, 0.035);
  },
};

// ---------- 材質（所有室內共用） ----------
let shared = null;

export function interiorMaterials() {
  if (shared) return shared;
  const floor = {};
  for (const key of ['tile', 'wood', 'marble', 'carpet', 'concrete']) {
    floor[key] = new MeshStandardMaterial({ map: canvasTexture(key, 256, FLOORS[key]), vertexColors: true, roughness: key === 'marble' ? 0.25 : key === 'tile' ? 0.45 : 0.85, metalness: 0 });
  }
  shared = {
    floor,
    wall: new MeshStandardMaterial({ map: canvasTexture('plaster', 128, FLOORS.plaster), vertexColors: true, roughness: 0.92 }),
    props: new MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.04 }),
    gloss: new MeshStandardMaterial({ vertexColors: true, roughness: 0.18, metalness: 0.45 }),
    glow: new MeshBasicMaterial({ vertexColors: true }),
  };
  return shared;
}

/** 畫一張文字招牌的貼圖（每個室內自己的，離開時釋放） */
export function textTexture(lines, { bg = '#1d4fa8', fg = '#ffffff', width = 512, height = 128, font = 'Microsoft JhengHei', border = true } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);
  if (border) {
    ctx.strokeStyle = fg;
    ctx.globalAlpha = 0.45;
    ctx.lineWidth = Math.max(3, height * 0.04);
    ctx.strokeRect(height * 0.08, height * 0.08, width - height * 0.16, height - height * 0.16);
    ctx.globalAlpha = 1;
  }
  const list = Array.isArray(lines) ? lines : [lines];
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lineHeight = height / (list.length + 0.4);
  list.forEach((text, i) => {
    const size = Math.round(lineHeight * (i === 0 ? 0.62 : 0.48));
    ctx.font = `${i === 0 ? 800 : 600} ${size}px "${font}", "Noto Sans TC", sans-serif`;
    ctx.fillText(text, width / 2, lineHeight * (i + 0.7), width * 0.9);
  });
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

const FACING_YAW = { '+z': Math.PI, '-z': 0, '+x': -Math.PI / 2, '-x': Math.PI / 2 };

/** 角色面向 facing 時的 yaw（角色預設面向 -Z） */
export function yawFor(facing) {
  return FACING_YAW[facing];
}

/**
 * 一個房間：在建構時畫好地板、牆、天花板與燈，之後用各種方法擺家具。
 * build() 回傳要加進場景的網格；collision、stations、people… 給室內系統用。
 */
export class RoomBuilder {
  /** 外面的天色（0 白天～1 晚上）：窗戶晚上是深藍色；planInterior 建房間之前設定 */
  static night = 0;

  /**
   * open：哪幾面牆不畫（整面落地窗，看得到 scene.background，例如 101 觀景台）：'back' 後牆、'front' 門那一面、'left'、'right'；
   * 碰撞照樣有，走不出去。
   */
  constructor({ width, depth, height = 3.4, seed = 1, floor = 'tile', floorColor = '#ffffff', wallColor = '#f1eee8', ceilingColor = '#f7f6f2', trimColor = '#8a8278', lights = 'panel', lightColor = '#fffaf0', doorColor = '#2c3a44', open = [] }) {
    this.W = width;
    this.D = depth;
    this.H = height;
    this.rand = createRandom(seed);
    this.floorKind = floor;
    this.geo = {
      floor: new GeometryBuilder({ colors: true }),
      wall: new GeometryBuilder({ colors: true }),
      props: new GeometryBuilder({ colors: true }),
      gloss: new GeometryBuilder({ colors: true }),
      glow: new GeometryBuilder({ colors: true }),
    };
    this.collision = new CollisionWorld(4);
    this.stations = []; // 互動點 { x, z, radius, label, action }
    this.people = []; // 店員、客人 { x, z, yaw, colors, pose }
    this.objects = []; // 其他 3D 物件（招牌、展示車…）
    this.textures = []; // 離開時要釋放的貼圖
    this.cars = []; // 展示用的車 { type, color, x, z, yaw }
    this.lightLevel = 1;

    const W = width;
    const D = depth;
    const H = height;
    const x0 = -W / 2;
    const x1 = W / 2;
    // 地板（貼圖每公尺重複一次）
    this.geo.floor.addHorizontalRect(x0, -D, x1, 0, 0, 1, linear(floorColor));
    // 四面牆（朝向房間裡面）
    const wall = linear(wallColor);
    const g = this.geo.wall;
    if (!open.includes('back')) g.addQuad(x0, 0, -D, W, 0, 0, 0, H, 0, 0, 0, W / 2, H / 2, wall); // 後牆，朝 +Z
    if (!open.includes('front')) g.addQuad(x1, 0, 0, -W, 0, 0, 0, H, 0, 0, 0, W / 2, H / 2, wall); // 前牆，朝 -Z
    if (!open.includes('left')) g.addQuad(x0, 0, 0, 0, 0, -D, 0, H, 0, 0, 0, D / 2, H / 2, wall); // 左牆，朝 +X
    if (!open.includes('right')) g.addQuad(x1, 0, -D, 0, 0, D, 0, H, 0, 0, 0, D / 2, H / 2, wall); // 右牆，朝 -X
    // 天花板（朝下）
    g.addQuad(x0, H, -D, W, 0, 0, 0, 0, D, 0, 0, W / 2, D / 2, linear(ceilingColor));
    // 踢腳板
    const trim = trimColor;
    this.box(x0, 0, -D, x1, 0.12, -D + 0.03, trim);
    this.box(x0, 0, -D, x0 + 0.03, 0.12, 0, trim);
    this.box(x1 - 0.03, 0, -D, x1, 0.12, 0, trim);
    // 碰撞：四面牆與天花板（牆外側加厚，鏡頭也不會穿出去）
    const c = this.collision;
    c.addBox(x0 - 0.6, -1, -D - 0.6, x0, H + 1, 0.6, 'building');
    c.addBox(x1, -1, -D - 0.6, x1 + 0.6, H + 1, 0.6, 'building');
    c.addBox(x0 - 0.6, -1, -D - 0.6, x1 + 0.6, H + 1, -D, 'building');
    c.addBox(x0 - 0.6, -1, 0, x1 + 0.6, H + 1, 0.6, 'building');
    c.addBox(x0, H, -D, x1, H + 1, 0, 'building');
    this.bounds = { minX: x0 + 0.3, maxX: x1 - 0.3, minZ: -D + 0.3, maxZ: -0.3 };

    // 大門（裡面那一面）與門口的地墊
    this.box(-1.25, 0, -0.05, 1.25, 2.45, -0.01, '#3a3f44', { mat: 'gloss' });
    this.box(-1.15, 0, -0.07, 1.15, 2.35, -0.05, doorColor, { mat: 'gloss' });
    this.box(-0.03, 0, -0.09, 0.03, 2.35, -0.07, '#9aa0a6', { mat: 'gloss' });
    this.box(-1.0, 0, -1.4, 1.0, 0.015, -0.2, '#3d3b38');
    this.glowBox(-1.3, 2.6, -0.06, 1.3, 2.75, -0.02, '#3cff7a'); // 出口燈
    this.addStation({ x: 0, z: -0.9, radius: 1.0, label: '離開', action: 'exit' });

    if (lights === 'panel') this.ceilingPanels(lightColor);
    else if (lights === 'spots') this.ceilingSpots(lightColor);
  }

  // ---------- 基本形狀 ----------

  /** 與座標軸對齊的方塊；solid：加入碰撞 */
  box(x0, y0, z0, x1, y1, z1, color, { mat = 'props', solid = false, top = true, bottom = false } = {}) {
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minZ = Math.min(z0, z1);
    const maxZ = Math.max(z0, z1);
    this.geo[mat].addBox(minX, Math.min(y0, y1), minZ, maxX, Math.max(y0, y1), maxZ, { color: Array.isArray(color) ? color : linear(color), top, bottom, sideScaleU: 2, sideScaleV: 2, topScale: 2 });
    if (solid) this.collision.addBox(minX, Math.min(y0, y1), minZ, maxX, Math.max(y0, y1), maxZ, 'furniture');
  }

  glowBox(x0, y0, z0, x1, y1, z1, color) {
    this.box(x0, y0, z0, x1, y1, z1, color, { mat: 'glow', bottom: true });
  }

  /** 只加碰撞（看不到的牆） */
  block(x0, z0, x1, z1, height = 1.2) {
    this.collision.addBox(Math.min(x0, x1), 0, Math.min(z0, z1), Math.max(x0, x1), height, Math.max(z0, z1), 'furniture');
  }

  /** 家具的局部座標 → 房間座標：lx 沿著寬度、lz 往正面（facing 的方向）為正 */
  frame(cx, cz, facing) {
    switch (facing) {
      case '-z':
        return (lx, lz) => [cx - lx, cz - lz];
      case '+x':
        return (lx, lz) => [cx + lz, cz - lx];
      case '-x':
        return (lx, lz) => [cx - lz, cz + lx];
      default:
        return (lx, lz) => [cx + lx, cz + lz];
    }
  }

  /** 用局部座標畫方塊 */
  lbox(f, lx0, y0, lz0, lx1, y1, lz1, color, options) {
    const [ax, az] = f(lx0, lz0);
    const [bx, bz] = f(lx1, lz1);
    this.box(ax, y0, az, bx, y1, bz, color, options);
  }

  addStation(station) {
    this.stations.push({ radius: 1.4, ...station });
  }

  /** 店員或客人（CharacterModel）；pose：'stand' 站著、'sit' 坐著 */
  person(x, z, facing, colors = {}, pose = 'stand', y = 0) {
    this.people.push({ x, y, z, yaw: typeof facing === 'number' ? facing : yawFor(facing), colors, pose });
  }

  /** 貼在牆上的文字招牌（自己發光） */
  sign(lines, x, y, z, width, height, facing, style = {}) {
    const texture = textTexture(lines, { width: Math.round(256 * Math.max(1, width / height)), height: 256, ...style });
    this.textures.push(texture);
    const mesh = new Mesh(new PlaneGeometry(width, height), new MeshBasicMaterial({ map: texture, toneMapped: true }));
    mesh.position.set(x, y, z);
    mesh.rotation.y = { '+z': 0, '-z': Math.PI, '+x': Math.PI / 2, '-x': -Math.PI / 2 }[facing] ?? 0;
    this.objects.push(mesh);
    return mesh;
  }

  /** 後牆上的大招牌（店名） */
  backSign(lines, style = {}, y = Math.min(this.H - 0.7, 2.6), width = Math.min(this.W * 0.6, 7)) {
    return this.sign(lines, 0, y, -this.D + 0.03, width, width / 4.5, '+z', style);
  }

  // ---------- 燈 ----------

  ceilingPanels(color = '#fffaf0') {
    const { W, D, H } = this;
    const nx = Math.max(1, Math.round(W / 3.2));
    const nz = Math.max(1, Math.round(D / 3.2));
    for (let i = 0; i < nx; i++) {
      for (let k = 0; k < nz; k++) {
        const x = -W / 2 + ((i + 0.5) * W) / nx;
        const z = -D + ((k + 0.5) * D) / nz;
        this.glowBox(x - 0.55, H - 0.04, z - 0.55, x + 0.55, H - 0.01, z + 0.55, color);
      }
    }
  }

  ceilingSpots(color = '#ffe7c4') {
    const { W, D, H } = this;
    const nx = Math.max(1, Math.round(W / 2.4));
    const nz = Math.max(1, Math.round(D / 2.4));
    for (let i = 0; i < nx; i++) {
      for (let k = 0; k < nz; k++) {
        const x = -W / 2 + ((i + 0.5) * W) / nx;
        const z = -D + ((k + 0.5) * D) / nz;
        this.glowBox(x - 0.12, H - 0.03, z - 0.12, x + 0.12, H - 0.005, z + 0.12, color);
      }
    }
  }

  // ---------- 家具 ----------

  /** 櫃台：正面朝 facing（客人那一側），檯面有一點外伸 */
  counter(cx, cz, width, depth, facing, { color = '#d9d4ca', top = '#3b3b3d', height = 1.0, front = null } = {}) {
    const f = this.frame(cx, cz, facing);
    const hw = width / 2;
    const hd = depth / 2;
    this.lbox(f, -hw, 0, -hd, hw, height - 0.05, hd, color, { solid: true });
    this.lbox(f, -hw - 0.04, height - 0.05, -hd - 0.02, hw + 0.04, height, hd + 0.08, top, { mat: 'gloss' });
    if (front) this.lbox(f, -hw + 0.1, 0.25, hd, hw - 0.1, height - 0.2, hd + 0.01, front);
    this.lbox(f, -hw, 0, hd - 0.02, hw, 0.08, hd + 0.01, '#2a2a2a');
  }

  /** 收銀機 */
  register(cx, cz, facing) {
    const f = this.frame(cx, cz, facing);
    this.lbox(f, -0.2, 1.0, -0.15, 0.2, 1.12, 0.15, '#2d2f33');
    this.lbox(f, -0.16, 1.12, -0.1, 0.16, 1.36, -0.06, '#1b1d20');
    const [sx, sz] = f(0, -0.055);
    this.glowBox(sx - 0.13, 1.15, sz - 0.008, sx + 0.13, 1.33, sz + 0.008, '#7fd2ff');
  }

  /** 貨架：四層，擺滿彩色的商品 */
  shelf(cx, cz, width, depth, height, facing, { frame = '#e9e9e6', items = null, double = false } = {}) {
    const f = this.frame(cx, cz, facing);
    const hw = width / 2;
    const hd = depth / 2;
    const rand = this.rand;
    this.lbox(f, -hw, 0, -hd, hw, height, -hd + 0.04, frame, { solid: true });
    this.lbox(f, -hw, 0, -hd, -hw + 0.04, height, hd, frame);
    this.lbox(f, hw - 0.04, 0, -hd, hw, height, hd, frame);
    this.block(...f(-hw, -hd), ...f(hw, hd), height);
    const levels = 4;
    const palette = items ?? ['#e8453c', '#f2b134', '#3c9ee8', '#4caf50', '#f5f5f5', '#9c5cd4', '#ff7f50', '#2f6db3', '#ffd700', '#8bc34a'];
    const sides = double ? [1, -1] : [1];
    for (let l = 0; l < levels; l++) {
      const y = 0.12 + (l * (height - 0.2)) / levels;
      this.lbox(f, -hw, y - 0.03, -hd, hw, y, hd, frame);
      for (const side of sides) {
        let x = -hw + 0.06;
        while (x < hw - 0.12) {
          const w = rand.range(0.08, 0.22);
          const h = rand.range(0.12, Math.min(0.34, (height - 0.2) / levels - 0.06));
          const dz = side > 0 ? [hd * 0.05, hd - 0.03] : [-hd + 0.05, -hd * 0.05];
          if (rand.chance(0.9)) this.lbox(f, x, y, dz[0], Math.min(x + w, hw - 0.06), y + h, dz[1], rand.pick(palette));
          x += w + rand.range(0.01, 0.04);
        }
      }
    }
  }

  /** 冰箱（玻璃門裡面亮著燈，擺著飲料） */
  fridge(cx, cz, width, facing, { height = 2.1 } = {}) {
    const f = this.frame(cx, cz, facing);
    const hw = width / 2;
    this.lbox(f, -hw, 0, -0.35, hw, height, 0.3, '#dfe3e6', { solid: true });
    const [ax, az] = f(-hw + 0.06, 0.31);
    const [bx, bz] = f(hw - 0.06, 0.33);
    this.glowBox(ax, 0.25, az, bx, height - 0.12, bz, '#eaf6ff');
    const rand = this.rand;
    const drinks = ['#e8453c', '#2f6db3', '#f2b134', '#4caf50', '#ffffff', '#ff7f50', '#8b4513'];
    for (let l = 0; l < 5; l++) {
      const y = 0.32 + l * ((height - 0.5) / 5);
      for (let x = -hw + 0.1; x < hw - 0.12; x += 0.11) this.lbox(f, x, y, 0.33, x + 0.07, y + 0.24, 0.35, rand.pick(drinks));
    }
    for (let k = 1; k < Math.round(width / 0.9); k++) {
      const x = -hw + (k * width) / Math.round(width / 0.9);
      this.lbox(f, x - 0.02, 0.2, 0.33, x + 0.02, height - 0.1, 0.36, '#9aa0a6', { mat: 'gloss' });
    }
  }

  table(cx, cz, width, depth, { color = '#8a6a4a', height = 0.75, legs = '#3a3a3a' } = {}) {
    const hw = width / 2;
    const hd = depth / 2;
    this.box(cx - hw, height - 0.04, cz - hd, cx + hw, height, cz + hd, color, { solid: false });
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const x = cx + sx * (hw - 0.06);
      const z = cz + sz * (hd - 0.06);
      this.box(x - 0.03, 0, z - 0.03, x + 0.03, height - 0.04, z + 0.03, legs);
    }
    this.block(cx - hw, cz - hd, cx + hw, cz + hd, height);
  }

  chair(cx, cz, facing, color = '#6d4c33') {
    const f = this.frame(cx, cz, facing);
    this.lbox(f, -0.21, 0.42, -0.2, 0.21, 0.47, 0.2, color);
    this.lbox(f, -0.21, 0.47, -0.22, 0.21, 0.92, -0.18, color);
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) this.lbox(f, sx * 0.18 - 0.02, 0, sz * 0.17 - 0.02, sx * 0.18 + 0.02, 0.42, sz * 0.17 + 0.02, '#333333');
  }

  stool(cx, cz, color = '#b22222') {
    this.box(cx - 0.18, 0.7, cz - 0.18, cx + 0.18, 0.76, cz + 0.18, color);
    this.box(cx - 0.03, 0, cz - 0.03, cx + 0.03, 0.7, cz + 0.03, '#9aa0a6', { mat: 'gloss' });
    this.box(cx - 0.2, 0, cz - 0.2, cx + 0.2, 0.03, cz + 0.2, '#555555');
  }

  /** 桌子加四張椅子 */
  dining(cx, cz, { color = '#8a6a4a', chairColor = '#6d4c33', width = 1.1, depth = 0.8 } = {}) {
    this.table(cx, cz, width, depth, { color });
    this.chair(cx, cz - depth / 2 - 0.35, '+z', chairColor);
    this.chair(cx, cz + depth / 2 + 0.35, '-z', chairColor);
    if (width > 1) {
      this.chair(cx - width / 2 - 0.35, cz, '+x', chairColor);
      this.chair(cx + width / 2 + 0.35, cz, '-x', chairColor);
    }
  }

  sofa(cx, cz, width, facing, color = '#5b6b7a') {
    const f = this.frame(cx, cz, facing);
    const hw = width / 2;
    this.lbox(f, -hw, 0, -0.45, hw, 0.45, 0.45, color, { solid: true });
    this.lbox(f, -hw, 0.45, -0.45, hw, 0.9, -0.22, color);
    this.lbox(f, -hw, 0.45, -0.45, -hw + 0.18, 0.65, 0.45, color);
    this.lbox(f, hw - 0.18, 0.45, -0.45, hw, 0.65, 0.45, color);
    const cushion = linear(color).map((c) => Math.min(1, c * 1.25));
    this.lbox(f, -hw + 0.2, 0.45, -0.2, hw - 0.2, 0.55, 0.42, cushion);
  }

  bench(cx, cz, width, facing, color = '#4a5b6c') {
    const f = this.frame(cx, cz, facing);
    const hw = width / 2;
    this.lbox(f, -hw, 0.42, -0.22, hw, 0.48, 0.22, color, { solid: true });
    this.lbox(f, -hw, 0.48, -0.24, hw, 0.85, -0.2, color);
    for (const s of [-1, 1]) this.lbox(f, s * (hw - 0.1) - 0.03, 0, -0.2, s * (hw - 0.1) + 0.03, 0.42, 0.2, '#555555', { mat: 'gloss' });
  }

  bed(cx, cz, facing, color = '#d9e2ec') {
    const f = this.frame(cx, cz, facing);
    // 床頭在 -lz，腳在 +lz（朝向 facing）
    this.lbox(f, -0.8, 0, -1.05, 0.8, 0.42, 1.0, '#6b4a2f', { solid: true });
    this.lbox(f, -0.78, 0.42, -1.0, 0.78, 0.6, 0.98, '#f5f5f2');
    this.lbox(f, -0.8, 0.6, -0.2, 0.8, 0.66, 1.0, color);
    this.lbox(f, -0.6, 0.6, -0.95, -0.08, 0.74, -0.6, '#ffffff');
    this.lbox(f, 0.08, 0.6, -0.95, 0.6, 0.74, -0.6, '#ffffff');
    this.lbox(f, -0.85, 0, -1.12, 0.85, 1.1, -1.04, '#5a3c24');
  }

  wardrobe(cx, cz, width, facing, color = '#c8b49a') {
    const f = this.frame(cx, cz, facing);
    const hw = width / 2;
    this.lbox(f, -hw, 0, -0.3, hw, 2.1, 0.3, color, { solid: true });
    this.lbox(f, -0.02, 0.1, 0.3, 0.02, 2.0, 0.31, '#7a6a55');
    for (const s of [-1, 1]) this.lbox(f, s * 0.08 - 0.015, 0.95, 0.3, s * 0.08 + 0.015, 1.25, 0.34, '#d8d8d8', { mat: 'gloss' });
  }

  tv(cx, y, cz, width, facing) {
    const f = this.frame(cx, cz, facing);
    const hw = width / 2;
    const h = width * 0.56;
    this.lbox(f, -hw, y, -0.05, hw, y + h, 0.02, '#111111', { mat: 'gloss' });
    const [ax, az] = f(-hw + 0.04, 0.025);
    const [bx, bz] = f(hw - 0.04, 0.03);
    this.glowBox(ax, y + 0.04, az, bx, y + h - 0.04, bz, this.rand.pick(['#4aa3ff', '#7bd389', '#ffb347', '#c792ea']));
  }

  plant(cx, cz, size = 1) {
    const s = size;
    this.box(cx - 0.22 * s, 0, cz - 0.22 * s, cx + 0.22 * s, 0.45 * s, cz + 0.22 * s, '#c9a27a', { solid: true });
    const greens = ['#3f7d3a', '#4c9a43', '#2f6b2e', '#5aa84d'];
    for (let k = 0; k < 5; k++) {
      const r = (0.32 - k * 0.04) * s;
      const y = (0.45 + k * 0.28) * s;
      const ox = this.rand.range(-0.06, 0.06) * s;
      const oz = this.rand.range(-0.06, 0.06) * s;
      this.box(cx + ox - r, y, cz + oz - r, cx + ox + r, y + 0.32 * s, cz + oz + r, this.rand.pick(greens));
    }
  }

  rug(cx, cz, width, depth, color) {
    this.box(cx - width / 2, 0, cz - depth / 2, cx + width / 2, 0.012, cz + depth / 2, color);
  }

  pillar(cx, cz, size, color = '#d8d4cc') {
    this.box(cx - size / 2, 0, cz - size / 2, cx + size / 2, this.H, cz + size / 2, color, { solid: true });
  }

  /** 提款機 */
  atm(cx, cz, facing) {
    const f = this.frame(cx, cz, facing);
    this.lbox(f, -0.38, 0, -0.35, 0.38, 1.75, 0.3, '#3a4a5c', { solid: true });
    this.lbox(f, -0.4, 1.75, -0.37, 0.4, 2.0, 0.32, '#1d4fa8');
    const [ax, az] = f(-0.24, 0.3);
    const [bx, bz] = f(0.24, 0.32);
    this.glowBox(ax, 1.15, az, bx, 1.5, bz, '#8fd3ff');
    this.lbox(f, -0.25, 0.95, 0.3, 0.25, 1.05, 0.42, '#20262e');
  }

  /** 電梯門（金屬雙門與按鈕） */
  elevator(cx, cz, facing) {
    const f = this.frame(cx, cz, facing);
    this.lbox(f, -0.75, 0, -0.1, 0.75, 2.4, 0.02, '#8e959c', { mat: 'gloss' });
    this.lbox(f, -0.02, 0, 0.02, 0.02, 2.3, 0.04, '#5a6066');
    this.lbox(f, -0.85, 2.4, -0.1, 0.85, 2.55, 0.04, '#5a6066');
    const [ax, az] = f(0.95, 0.02);
    this.glowBox(ax - 0.05, 1.1, az - 0.01, ax + 0.05, 1.3, az + 0.03, '#ffd27a');
  }

  /** 衣架（掛滿彩色的衣服） */
  rack(cx, cz, width, facing, colors) {
    const f = this.frame(cx, cz, facing);
    const hw = width / 2;
    for (const s of [-1, 1]) this.lbox(f, s * hw - 0.02, 0, -0.02, s * hw + 0.02, 1.6, 0.02, '#b0b5ba', { mat: 'gloss' });
    this.lbox(f, -hw, 1.55, -0.02, hw, 1.59, 0.02, '#b0b5ba', { mat: 'gloss' });
    for (let x = -hw + 0.08; x < hw - 0.05; x += 0.13) {
      const c = this.rand.pick(colors);
      this.lbox(f, x, 0.75, -0.22, x + 0.05, 1.52, 0.22, c);
    }
    this.block(...f(-hw, -0.25), ...f(hw, 0.25), 1.6);
  }

  /** 牆上的鏡子 */
  mirror(cx, y, cz, width, height, facing) {
    const f = this.frame(cx, cz, facing);
    this.lbox(f, -width / 2 - 0.04, y - 0.04, -0.03, width / 2 + 0.04, y + height + 0.04, 0, '#6b5b4b');
    this.lbox(f, -width / 2, y, 0, width / 2, y + height, 0.01, '#cfe3ee', { mat: 'gloss' });
  }

  /** 窗戶（亮的玻璃，當作外面的天光；晚上是深藍色的夜空） */
  window(cx, y, cz, width, height, facing, color = '#cfe8ff') {
    if (RoomBuilder.night > 0.5) color = '#1c2a4a';
    const f = this.frame(cx, cz, facing);
    this.lbox(f, -width / 2 - 0.06, y - 0.06, -0.02, width / 2 + 0.06, y + height + 0.06, 0.03, '#e8e8e8');
    const [ax, az] = f(-width / 2, 0.031);
    const [bx, bz] = f(width / 2, 0.035);
    this.glowBox(ax, y, az, bx, y + height, bz, color);
    this.lbox(f, -0.025, y, 0.035, 0.025, y + height, 0.05, '#e8e8e8');
  }

  /** 號碼燈、電子看板之類的發光面板 */
  panel(cx, y, cz, width, height, facing, color) {
    const f = this.frame(cx, cz, facing);
    this.lbox(f, -width / 2 - 0.05, y - 0.05, -0.04, width / 2 + 0.05, y + height + 0.05, 0, '#1a1c20');
    const [ax, az] = f(-width / 2, 0.0);
    const [bx, bz] = f(width / 2, 0.01);
    this.glowBox(ax, y, az, bx, y + height, bz, color);
  }

  /** 把這個房間做成網格；回傳 { meshes } */
  build() {
    const mats = interiorMaterials();
    const meshes = [];
    const add = (builder, material, name) => {
      if (builder.isEmpty) return;
      const mesh = new Mesh(builder.build(), material);
      mesh.name = name;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      meshes.push(mesh);
    };
    add(this.geo.floor, mats.floor[this.floorKind] ?? mats.floor.tile, 'InteriorFloor');
    add(this.geo.wall, mats.wall, 'InteriorWalls');
    add(this.geo.props, mats.props, 'InteriorProps');
    add(this.geo.gloss, mats.gloss, 'InteriorGloss');
    add(this.geo.glow, mats.glow, 'InteriorGlow');
    return meshes;
  }
}
