import { BoxGeometry, BufferGeometry, CylinderGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, SphereGeometry } from 'three';
import { FACADE_LAYOUT } from '../textures.js';

const FLOOR = 4.325; // 每層樓高
const MODULE = FLOOR * 8; // 一節（8 層樓）
const BASE_TOP = 108; // 底座（1～26 樓）的高度
const NOTCH = 0.08; // 轉角「雙凹角」的深度（相對於半寬）
const SINK = 0.6; // 往地下埋一點
const BAY = FACADE_LAYOUT.bayWidth;
const METERS_U = FACADE_LAYOUT.columns * BAY;
const METERS_V = FLOOR * FACADE_LAYOUT.rows; // 一節剛好一張外牆貼圖高

/**
 * 塔身的每一段：高度 y0～y1，平面大小從 s0 變到 s1（1 = 塔底的大小）。
 * 底座往上收；8 節「斗」往上外擴（台北 101 最有名的造型）；頂部一層層縮小，最上面是尖塔。
 */
const SECTIONS = (() => {
  const list = [{ y0: 0, y1: BASE_TOP, s0: 1, s1: 0.87 }];
  for (let i = 0; i < 8; i++) {
    list.push({ y0: BASE_TOP + i * MODULE, y1: BASE_TOP + (i + 1) * MODULE, s0: 0.79, s1: 0.93, module: true });
  }
  const top = BASE_TOP + 8 * MODULE;
  list.push({ y0: top, y1: 390.6, s0: 0.8, s1: 0.8 });
  list.push({ y0: 390.6, y1: 424, s0: 0.42, s1: 0.4 });
  list.push({ y0: 424, y1: 439, s0: 0.33, s1: 0.31 });
  list.push({ y0: 439, y1: 448, s0: 0.21, s1: 0.19 });
  return list;
})();
const SPIRE_BASE = 448;
const SPIRE_TOP = 508;

/** 夜間燈光依星期換顏色（星期日～六：紫、紅、橙、黃、綠、藍、靛） */
const WEEKDAY_COLORS = ['#a347ff', '#ff3b3b', '#ff8a2a', '#ffd93a', '#36d96a', '#3a8bff', '#5a4dff'];

/**
 * 在地圖資料裡找出台北 101 的塔身（信義區唯一超過 380 公尺、從地面蓋起的建築部件），
 * 回傳塔身的中心、半寬、方向，以及要被自訂模型取代的部件（塔身、頂部、尖塔等）。
 */
export function findTaipei101(map) {
  const tower = map.buildings.find((b) => b.part && b.minH === 0 && b.h >= 380);
  if (!tower) return null;
  const ring = tower.ring;
  const n = ring.length / 2;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    cx += ring[i * 2] / n;
    cz += ring[i * 2 + 1] / n;
  }
  // 方向：每條邊的角度以 90° 為週期取平均（4θ 的技巧），長邊權重大
  let c4 = 0;
  let s4 = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = ring[j * 2] - ring[i * 2];
    const dz = ring[j * 2 + 1] - ring[i * 2 + 1];
    const length = Math.hypot(dx, dz);
    const angle = Math.atan2(dz, dx);
    c4 += Math.cos(angle * 4) * length;
    s4 += Math.sin(angle * 4) * length;
  }
  const angle = Math.atan2(s4, c4) / 4;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let half = 0;
  for (let i = 0; i < n; i++) {
    const dx = ring[i * 2] - cx;
    const dz = ring[i * 2 + 1] - cz;
    half = Math.max(half, Math.abs(dx * cos + dz * sin), Math.abs(-dx * sin + dz * cos));
  }
  const exclude = new Set();
  for (const b of map.buildings) {
    if (!b.part || b.h <= 70) continue;
    let bx = 0;
    let bz = 0;
    const m = b.ring.length / 2;
    for (let i = 0; i < m; i++) {
      bx += b.ring[i * 2] / m;
      bz += b.ring[i * 2 + 1] / m;
    }
    if (Math.hypot(bx - cx, bz - cz) < half + 4) exclude.add(b.id);
  }
  return { cx, cz, half, angle, exclude };
}

/** 非索引的三角形網格（每個面各自的法線，稜角分明） */
class Mesher {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.uvs = [];
  }

  /** up = true：強制正面朝上（水平面用） */
  tri(a, b, c, ta, tb, tc, up = false) {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    if (up && ny < 0) {
      [b, c] = [c, b];
      [tb, tc] = [tc, tb];
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const length = Math.hypot(nx, ny, nz) || 1;
    for (const [p, t] of [
      [a, ta],
      [b, tb],
      [c, tc],
    ]) {
      this.positions.push(p[0], p[1], p[2]);
      this.normals.push(nx / length, ny / length, nz / length);
      this.uvs.push(t[0], t[1]);
    }
  }

  quad(a, b, c, d, ta, tb, tc, td, up = false) {
    this.tri(a, b, c, ta, tb, tc, up);
    this.tri(a, c, d, ta, tc, td, up);
  }

  build() {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(this.uvs, 2));
    geometry.computeBoundingSphere();
    return geometry;
  }
}

/** 塔的平面（半寬 1）：正方形，四個角是兩階的凹角；點的順序和地圖資料一樣（從上往下看順時針） */
function planPoints() {
  const d = NOTCH;
  const corner = [
    [1 - 2 * d, -1],
    [1 - 2 * d, -1 + d],
    [1 - d, -1 + d],
    [1 - d, -1 + 2 * d],
    [1, -1 + 2 * d],
  ];
  const points = [];
  for (let k = 0; k < 4; k++) {
    for (let [x, z] of corner) {
      for (let r = 0; r < k; r++) [x, z] = [-z, x]; // 往順時針轉 90°
      points.push([x, z]);
    }
  }
  return points;
}

/**
 * 台北 101：底座、8 節斗狀塔身、頂部與尖塔；
 * 外牆是藍綠色玻璃帷幕，底座四面有古錢幣裝飾，每節頂端一圈燈帶（晚上依星期換顏色），尖塔頂端有紅色航空警示燈。
 */
export function buildTaipei101(tower, { textures, heightAt, date = new Date() }) {
  const { cx, cz, half, angle } = tower;
  const ground = heightAt(cx, cz);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const plan = planPoints();
  const n = plan.length;
  const at = (i, scale, y) => {
    const [x, z] = plan[i % n];
    const k = half * scale;
    return [cx + (x * cos - z * sin) * k, y, cz + (x * sin + z * cos) * k];
  };
  const flatUv = (p) => [p[0] / 6, -p[2] / 6];

  const walls = new Mesher();
  const trim = new Mesher();
  const bands = new Mesher();
  SECTIONS.forEach((section, index) => {
    const y0 = ground + section.y0 - (section.y0 === 0 ? SINK : 0);
    const y1 = ground + section.y1;
    const v0 = (y0 - ground) / METERS_V;
    const v1 = (y1 - ground) / METERS_V;
    const mid = (section.s0 + section.s1) / 2;
    let u = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const length = Math.hypot(plan[j][0] - plan[i][0], plan[j][1] - plan[i][1]) * half * mid;
      const du = (Math.max(1, Math.round(length / BAY)) * BAY) / METERS_U;
      // 從 j 往 i 展開，法線朝外
      walls.quad(at(j, section.s0, y0), at(i, section.s0, y0), at(i, section.s1, y1), at(j, section.s1, y1), [u, v0], [u + du, v0], [u + du, v1], [u, v1]);
      u += du;
      // 每一節頂端的燈帶（稍微凸出牆面）
      if (section.module) {
        const s = section.s1 + 0.006;
        const yb = y1 - 1.3;
        const sb = section.s0 + (section.s1 - section.s0) * ((yb - y0) / (y1 - y0)) + 0.006;
        bands.quad(at(j, sb, yb), at(i, sb, yb), at(i, s, y1 - 0.2), at(j, s, y1 - 0.2), [0, 0], [1, 0], [1, 1], [0, 1]);
      }
    }
    // 這一段頂端露出來的平台（和上一段之間的環狀屋頂）
    const next = SECTIONS[index + 1];
    const inner = next ? next.s0 : 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const oi = at(i, section.s1, y1);
      const oj = at(j, section.s1, y1);
      if (inner > 0) {
        const ii = at(i, inner, y1);
        const ij = at(j, inner, y1);
        trim.quad(oi, oj, ij, ii, flatUv(oi), flatUv(oj), flatUv(ij), flatUv(ii), true);
      } else {
        const center = [cx, y1, cz];
        trim.tri(center, oi, oj, flatUv(center), flatUv(oi), flatUv(oj), true);
      }
    }
  });

  const facade = textures.facades.glass;
  const glass = new MeshStandardMaterial({
    map: facade.map,
    roughnessMap: facade.roughnessMap,
    emissiveMap: facade.emissiveMap,
    emissive: '#ffffff',
    emissiveIntensity: 0,
    color: '#8ccfbe',
    roughness: 1,
    metalness: 0.55,
  });
  const metal = new MeshStandardMaterial({ color: '#9fb2a8', roughness: 0.55, metalness: 0.35 });
  const glow = new MeshStandardMaterial({ color: '#c3d2ca', roughness: 0.5, metalness: 0.2, emissive: WEEKDAY_COLORS[date.getDay()], emissiveIntensity: 0 });
  const gold = new MeshStandardMaterial({ color: '#c9b36a', roughness: 0.4, metalness: 0.65 });
  const beacon = new MeshStandardMaterial({ color: '#5a1010', emissive: '#ff2020', emissiveIntensity: 0 });

  const group = new Group();
  group.name = 'Taipei101';
  const add = (geometry, material, name, cast = true) => {
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
    return mesh;
  };
  add(walls.build(), glass, 'Taipei101-Walls');
  add(trim.build(), metal, 'Taipei101-Terraces');
  add(bands.build(), glow, 'Taipei101-LightBands', false);

  // 底座四面的古錢幣（圓形、中間方孔）
  const coinY = ground + BASE_TOP - 16;
  const coinScale = 1 - (1 - SECTIONS[0].s1) * ((BASE_TOP - 16) / BASE_TOP);
  const coinDisc = new CylinderGeometry(4.6, 4.6, 0.7, 32);
  coinDisc.rotateX(Math.PI / 2);
  const coinHole = new BoxGeometry(2.3, 2.3, 0.9);
  for (let k = 0; k < 4; k++) {
    const faceAngle = angle + (k * Math.PI) / 2; // 東、南、西、北四面
    const nx = Math.cos(faceAngle);
    const nz = Math.sin(faceAngle);
    const distance = half * coinScale + 0.3;
    const disc = add(coinDisc, gold, 'Taipei101-Coin');
    const hole = add(coinHole, metal, 'Taipei101-CoinHole', false);
    for (const mesh of [disc, hole]) {
      mesh.position.set(cx + nx * distance, coinY, cz + nz * distance);
      mesh.rotation.y = Math.atan2(nx, nz);
      mesh.updateMatrix();
    }
    hole.position.set(cx + nx * (distance + 0.15), coinY, cz + nz * (distance + 0.15));
    hole.updateMatrix();
  }

  // 尖塔：一根往上變細的柱子加幾圈環
  const spireHeight = SPIRE_TOP - SPIRE_BASE;
  const spire = add(new CylinderGeometry(0.45, 1.7, spireHeight, 12), metal, 'Taipei101-Spire', false);
  spire.position.set(cx, ground + SPIRE_BASE + spireHeight / 2, cz);
  spire.updateMatrix();
  [6, 16, 26, 36].forEach((h, i) => {
    const ring = add(new CylinderGeometry(2.4 - i * 0.35, 2.4 - i * 0.35, 0.7, 12), metal, 'Taipei101-SpireRing', false);
    ring.position.set(cx, ground + SPIRE_BASE + h, cz);
    ring.updateMatrix();
  });
  const light = add(new SphereGeometry(0.7, 10, 8), beacon, 'Taipei101-Beacon', false);
  light.position.set(cx, ground + SPIRE_TOP + 0.4, cz);
  light.updateMatrix();

  return { group, windowMaterials: [glass, glow, beacon] };
}
