import { BufferGeometry, Float32BufferAttribute } from 'three';

const WHITE = [1, 1, 1];

/**
 * 把大量方塊與平面「合併」成同一個幾何體。
 *
 * 如果每棟建築都是獨立物件，城市會有上千次繪製呼叫（draw call）而變得很卡；
 * 合併之後，同一種材質的所有建築只需要畫一次，效能好很多。
 */
export class GeometryBuilder {
  constructor({ colors = false } = {}) {
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.colors = colors ? [] : null;
    this.indices = [];
    this.vertexCount = 0;
  }

  get isEmpty() {
    return this.vertexCount === 0;
  }

  /**
   * 加入一個四邊形：從原點 o 開始，沿 U 與 V 兩個方向展開。
   * 法線方向 = U × V，只有朝向觀看者的那一面會被畫出來。
   */
  addQuad(ox, oy, oz, ux, uy, uz, vx, vy, vz, u0 = 0, v0 = 0, u1 = 1, v1 = 1, color = null) {
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;

    const i = this.vertexCount;
    this.positions.push(
      ox, oy, oz,
      ox + ux, oy + uy, oz + uz,
      ox + ux + vx, oy + uy + vy, oz + uz + vz,
      ox + vx, oy + vy, oz + vz,
    );
    this.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz);
    this.uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);
    if (this.colors) {
      const [r, g, b] = color ?? WHITE;
      this.colors.push(r, g, b, r, g, b, r, g, b, r, g, b);
    }
    this.indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
    this.vertexCount += 4;
  }

  /**
   * 一個三角形（頂點順序決定正面：從正面看是逆時針）；
   * 貼圖座標用世界座標的 x、-z（適合屋頂這類水平面），uvScale 是每幾公尺重複一次。
   */
  addTriangle(ax, ay, az, bx, by, bz, cx, cy, cz, uvScale = 1, color = null) {
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz) || 1;
    nx /= length;
    ny /= length;
    nz /= length;
    const i = this.vertexCount;
    this.positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    this.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    this.uvs.push(ax / uvScale, -az / uvScale, bx / uvScale, -bz / uvScale, cx / uvScale, -cz / uvScale);
    if (this.colors) {
      const [r, g, b] = color ?? WHITE;
      this.colors.push(r, g, b, r, g, b, r, g, b);
    }
    this.indices.push(i, i + 1, i + 2);
    this.vertexCount += 3;
  }

  /** 朝上的水平矩形；貼圖座標依照世界座標計算，相鄰的面會無縫接合 */
  addHorizontalRect(minX, minZ, maxX, maxZ, y, uvScale = 1, color = null) {
    this.addQuad(
      minX, y, maxZ,
      maxX - minX, 0, 0,
      0, 0, -(maxZ - minZ),
      minX / uvScale, -maxZ / uvScale, maxX / uvScale, -minZ / uvScale,
      color,
    );
  }

  /** 與座標軸對齊的方塊（預設不畫底面，因為貼在地上看不到） */
  addBox(minX, minY, minZ, maxX, maxY, maxZ, options = {}) {
    const {
      top = true,
      bottom = false,
      sides = true,
      sideScaleU = 1,
      sideScaleV = 1,
      topScale = 1,
      uOffset = 0,
      vOffset = 0,
      color = null,
    } = options;
    const w = maxX - minX;
    const h = maxY - minY;
    const d = maxZ - minZ;

    if (sides) {
      const v0 = vOffset;
      const v1 = vOffset + h / sideScaleV;
      let u = uOffset;
      // 沿著外圍繞一圈，讓窗戶貼圖在轉角處連續
      this.addQuad(minX, minY, maxZ, w, 0, 0, 0, h, 0, u, v0, u + w / sideScaleU, v1, color); // +Z 面
      u += w / sideScaleU;
      this.addQuad(maxX, minY, maxZ, 0, 0, -d, 0, h, 0, u, v0, u + d / sideScaleU, v1, color); // +X 面
      u += d / sideScaleU;
      this.addQuad(maxX, minY, minZ, -w, 0, 0, 0, h, 0, u, v0, u + w / sideScaleU, v1, color); // -Z 面
      u += w / sideScaleU;
      this.addQuad(minX, minY, minZ, 0, 0, d, 0, h, 0, u, v0, u + d / sideScaleU, v1, color); // -X 面
    }
    if (top) this.addHorizontalRect(minX, minZ, maxX, maxZ, maxY, topScale, color);
    if (bottom) {
      this.addQuad(minX, minY, minZ, w, 0, 0, 0, 0, d, minX / topScale, minZ / topScale, maxX / topScale, maxZ / topScale, color);
    }
  }

  build() {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(this.uvs, 2));
    if (this.colors) geometry.setAttribute('color', new Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }
}
