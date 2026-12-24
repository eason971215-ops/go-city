import { BufferGeometry, Color, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, PlaneGeometry } from 'three';
import { createNoise2D, fbm } from '../utils/noise.js';
import { clamp, smoothstep } from '../utils/math.js';

const COLORS = {
  grass: new Color('#5f8f3e'),
  meadow: new Color('#86a052'),
  forest: new Color('#3f6b2e'),
  rock: new Color('#7a7166'),
  snow: new Color('#eef2f6'),
};

/**
 * 城市外圍的地形：城市區域完全平坦，往外逐漸變成丘陵，遠方是高山。
 * base（選用）：真實地圖的地形 { heightAt(x, z), outside(x, z), groundColor? }——
 *   有資料的範圍用真實高度，範圍外慢慢接到隨機產生的丘陵和山脈；
 *   groundColor(x, z, height, slope, variation, color) 可以自己決定地面顏色（回傳 true 表示已經上色）。
 */
export class Terrain {
  constructor({ seed, size, segments, flatHalfSize, base = null }) {
    this.size = size;
    this.segments = segments;
    this.flatHalfSize = flatHalfSize;
    this.base = base;
    this.half = size / 2;
    this.cellSize = size / segments;
    this.hillNoise = createNoise2D(seed);
    this.ridgeNoise = createNoise2D(seed + 1);
    this.detailNoise = createNoise2D(seed + 2);
    this.heights = new Float32Array((segments + 1) * (segments + 1));
    this.mesh = null;
  }

  /** 地形高度公式（只在產生網格時使用） */
  computeHeight(x, z) {
    if (this.base) {
      const h = this.base.heightAt(x, z);
      const outside = this.base.outside(x, z);
      if (outside <= 0) return h;
      // 資料範圍外：邊緣的真實高度，慢慢加上隨機的丘陵
      return h + this.proceduralHeight(x, z, outside);
    }
    return this.proceduralHeight(x, z, Math.max(Math.abs(x), Math.abs(z)) - this.flatHalfSize);
  }

  /** 隨機產生的丘陵與山脈：distance 是離平地邊緣多遠 */
  proceduralHeight(x, z, distance) {
    if (distance <= 0) return 0;
    const rise = smoothstep(0, 900, distance);
    const hills = fbm(this.hillNoise, x * 0.0022, z * 0.0022, 4) * 0.5 + 0.5;
    const ridge = 1 - Math.abs(fbm(this.ridgeNoise, x * 0.0011, z * 0.0011, 3));
    const mountains = Math.pow(ridge, 2.2) * 330 * smoothstep(250, 1600, distance);
    const bumps = fbm(this.detailNoise, x * 0.01, z * 0.01, 2) * 4 * smoothstep(0, 120, distance);
    return rise * (12 + hills * 70) + mountains + bumps;
  }

  /** chunks > 1：切成 chunks × chunks 塊（看不到的那幾塊不畫，網格很細的時候很重要） */
  build(detailTexture, { chunks = 1 } = {}) {
    const geometry = new PlaneGeometry(this.size, this.size, this.segments, this.segments);
    geometry.rotateX(-Math.PI / 2);

    const position = geometry.attributes.position;
    for (let i = 0; i < position.count; i++) {
      const height = this.computeHeight(position.getX(i), position.getZ(i));
      position.setY(i, height);
      this.heights[i] = height;
    }
    geometry.computeVertexNormals();

    // 依照高度與坡度上色：草地 → 樹林 → 岩石 → 山頂積雪
    const normal = geometry.attributes.normal;
    const colors = new Float32Array(position.count * 3);
    const color = new Color();
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i);
      const z = position.getZ(i);
      const height = this.heights[i];
      const slope = 1 - normal.getY(i);
      const variation = this.detailNoise(x * 0.02, z * 0.02) * 0.5 + 0.5;

      if (this.base?.groundColor && this.base.groundColor(x, z, height, slope, variation, color)) {
        color.toArray(colors, i * 3);
        continue;
      }
      color.copy(COLORS.grass).lerp(COLORS.meadow, variation * 0.6);
      color.lerp(COLORS.forest, smoothstep(20, 90, height) * 0.7);
      color.lerp(COLORS.rock, clamp(smoothstep(0.18, 0.4, slope) + smoothstep(140, 220, height), 0, 1));
      color.lerp(COLORS.snow, smoothstep(250, 300, height) * (1 - smoothstep(0.35, 0.6, slope)));
      color.toArray(colors, i * 3);
    }
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));

    const detail = detailTexture.clone();
    detail.repeat.set(this.size / 16, this.size / 16);

    const material = new MeshStandardMaterial({ vertexColors: true, map: detail, roughness: 0.95 });
    if (chunks > 1) {
      this.mesh = this._split(geometry, material, chunks);
      geometry.dispose();
      return this.mesh;
    }
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = 'Terrain';
    this.mesh.receiveShadow = true;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.updateMatrix();
    return this.mesh;
  }

  /**
   * [北台灣] 地形範圍（±half）外面、地圖還有東西的地方（松山機場、內湖）：補一片平的地面。
   * 那裡的 sampleHeight 一直是 0，只是以前沒有畫，草地和建築中間看得到天空的白色。rect：{ minX, maxX, minZ, maxZ }
   */
  buildFlat(rect, cell = 25) {
    const cols = Math.ceil((rect.maxX - rect.minX) / cell);
    const rows = Math.ceil((rect.maxZ - rect.minZ) / cell);
    const pos = [];
    const col = [];
    const uv = [];
    const index = [];
    const color = new Color();
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= cols; i++) {
        const x = Math.min(rect.maxX, rect.minX + i * cell);
        const z = Math.min(rect.maxZ, rect.minZ + j * cell);
        pos.push(x, 0, z);
        uv.push((x + this.half) / this.size, 1 - (z + this.half) / this.size); // 紋理和旁邊的地形接起來
        const variation = this.detailNoise(x * 0.02, z * 0.02) * 0.5 + 0.5;
        if (!this.base?.groundColor?.(x, z, 0, 0, variation, color)) color.copy(COLORS.grass);
        col.push(color.r, color.g, color.b);
        if (i === cols || j === rows) continue;
        const a = j * (cols + 1) + i;
        const b = a + cols + 1;
        index.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(pos, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(new Float32Array(pos.length).map((_, k) => (k % 3 === 1 ? 1 : 0)), 3));
    geometry.setAttribute('color', new Float32BufferAttribute(col, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    geometry.setIndex(index);
    // 往後推一點點：從飛機上看，才不會和貼著地面的草地、跑道互相閃爍
    const material = (this.mesh.isGroup ? this.mesh.children[0].material : this.mesh.material).clone();
    Object.assign(material, { polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: 8 });
    const mesh = new Mesh(geometry, material);
    mesh.name = 'TerrainFlat';
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  /** 把整片地形切成好幾塊（頂點、法線、顏色直接從整片複製，接縫處完全一致） */
  _split(geometry, material, chunks) {
    const group = new Group();
    group.name = 'Terrain';
    const seg = this.segments;
    const row = seg + 1;
    const per = Math.ceil(seg / chunks);
    const src = geometry.attributes;
    for (let cz = 0; cz < chunks; cz++) {
      for (let cx = 0; cx < chunks; cx++) {
        const i0 = cx * per;
        const i1 = Math.min(seg, (cx + 1) * per);
        const j0 = cz * per;
        const j1 = Math.min(seg, (cz + 1) * per);
        if (i0 >= i1 || j0 >= j1) continue;
        const w = i1 - i0 + 1;
        const h = j1 - j0 + 1;
        const pos = new Float32Array(w * h * 3);
        const nor = new Float32Array(w * h * 3);
        const col = new Float32Array(w * h * 3);
        const uv = new Float32Array(w * h * 2);
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            const from = j * row + i;
            const to = (j - j0) * w + (i - i0);
            for (let k = 0; k < 3; k++) {
              pos[to * 3 + k] = src.position.array[from * 3 + k];
              nor[to * 3 + k] = src.normal.array[from * 3 + k];
              col[to * 3 + k] = src.color.array[from * 3 + k];
            }
            uv[to * 2] = src.uv.array[from * 2];
            uv[to * 2 + 1] = src.uv.array[from * 2 + 1];
          }
        }
        const index = [];
        for (let j = 0; j < h - 1; j++) {
          for (let i = 0; i < w - 1; i++) {
            const a = j * w + i;
            const b = (j + 1) * w + i;
            const c = (j + 1) * w + i + 1;
            const d = j * w + i + 1;
            index.push(a, b, d, b, c, d); // 和 PlaneGeometry 一樣的切法（sampleHeight 依賴這個）
          }
        }
        const part = new BufferGeometry();
        part.setAttribute('position', new Float32BufferAttribute(pos, 3));
        part.setAttribute('normal', new Float32BufferAttribute(nor, 3));
        part.setAttribute('color', new Float32BufferAttribute(col, 3));
        part.setAttribute('uv', new Float32BufferAttribute(uv, 2));
        part.setIndex(index);
        part.computeBoundingBox();
        part.computeBoundingSphere();
        const mesh = new Mesh(part, material);
        mesh.name = `Terrain ${cx},${cz}`;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        mesh.updateMatrix();
        group.add(mesh);
      }
    }
    return group;
  }

  /**
   * 取得任一點的地面高度。
   * 直接用網格三角形內插，保證角色腳底和看到的地面完全貼合。
   */
  sampleHeight(x, z) {
    const segments = this.segments;
    const gx = (x + this.half) / this.cellSize;
    const gz = (z + this.half) / this.cellSize;
    if (gx < 0 || gz < 0 || gx >= segments || gz >= segments) return 0;

    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const row = segments + 1;
    const h = this.heights;
    const a = h[iz * row + ix]; // (ix,   iz)
    const b = h[(iz + 1) * row + ix]; // (ix,   iz+1)
    const c = h[(iz + 1) * row + ix + 1]; // (ix+1, iz+1)
    const d = h[iz * row + ix + 1]; // (ix+1, iz)

    // PlaneGeometry 每格切成 (a,b,d) 與 (b,c,d) 兩個三角形
    if (fx + fz <= 1) return a + (d - a) * fx + (b - a) * fz;
    return c + (b - c) * (1 - fx) + (d - c) * (1 - fz);
  }
}
