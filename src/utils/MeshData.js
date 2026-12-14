import { BufferGeometry, Float32BufferAttribute } from 'three';

const WHITE = [1, 1, 1];

/**
 * 可以加入「任意形狀」四邊形與三角形的網格資料（GeometryBuilder 只能做平行四邊形）。
 * 斜屋頂、山牆、彎曲的高架橋都用它組合；每個面自動決定正反面（朝 normal 那一面看得到）。
 */
export class MeshData {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.colors = [];
    this.indices = [];
    this.count = 0;
  }

  get isEmpty() {
    return this.count === 0;
  }

  /**
   * 四邊形：points 是 4 個 [x, y, z]（依序繞一圈）；
   * normal 是一個 [x, y, z]，或 4 個（每個頂點一個，彎曲的面用）；uvs 是 4 個 [u, v] 或 null。
   */
  face(points, normal, uvs = null, color = null) {
    const normals = Array.isArray(normal[0]) ? normal : [normal, normal, normal, normal];
    this._polygon(points, normals, uvs, color);
  }

  /** 三角形（例如屋頂兩端的山牆） */
  triangle(points, normal, uvs = null, color = null) {
    this._polygon(points, [normal, normal, normal], uvs, color);
  }

  _polygon(points, normals, uvs, color) {
    const [p0, p1, p2] = points;
    const ax = p1[0] - p0[0];
    const ay = p1[1] - p0[1];
    const az = p1[2] - p0[2];
    const bx = p2[0] - p0[0];
    const by = p2[1] - p0[1];
    const bz = p2[2] - p0[2];
    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (const n of normals) {
      nx += n[0];
      ny += n[1];
      nz += n[2];
    }
    const base = this.count;
    const c = color ?? WHITE;
    for (let k = 0; k < points.length; k++) {
      this.positions.push(points[k][0], points[k][1], points[k][2]);
      this.normals.push(normals[k][0], normals[k][1], normals[k][2]);
      this.uvs.push(uvs ? uvs[k][0] : 0, uvs ? uvs[k][1] : 0);
      this.colors.push(c[0], c[1], c[2]);
    }
    const forward = cx * nx + cy * ny + cz * nz >= 0;
    if (points.length === 3) {
      if (forward) this.indices.push(base, base + 1, base + 2);
      else this.indices.push(base, base + 2, base + 1);
    } else if (forward) this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else this.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    this.count += points.length;
  }

  /** 與座標軸對齊的方塊（不畫底面） */
  box(minX, minY, minZ, maxX, maxY, maxZ, color, { top = true } = {}) {
    this.face([[minX, minY, maxZ], [maxX, minY, maxZ], [maxX, maxY, maxZ], [minX, maxY, maxZ]], [0, 0, 1], null, color);
    this.face([[maxX, minY, minZ], [minX, minY, minZ], [minX, maxY, minZ], [maxX, maxY, minZ]], [0, 0, -1], null, color);
    this.face([[maxX, minY, maxZ], [maxX, minY, minZ], [maxX, maxY, minZ], [maxX, maxY, maxZ]], [1, 0, 0], null, color);
    this.face([[minX, minY, minZ], [minX, minY, maxZ], [minX, maxY, maxZ], [minX, maxY, minZ]], [-1, 0, 0], null, color);
    if (top) this.face([[minX, maxY, minZ], [maxX, maxY, minZ], [maxX, maxY, maxZ], [minX, maxY, maxZ]], [0, 1, 0], null, color);
  }

  build() {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute('color', new Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return geometry;
  }
}
