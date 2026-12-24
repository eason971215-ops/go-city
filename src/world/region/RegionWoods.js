import { BufferAttribute, Color, CylinderGeometry, IcosahedronGeometry, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, SRGBColorSpace, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { WOOD_CHUNK } from './woods.js';

/**
 * [北台灣] 山坡、公園的樹（位置在背景執行緒算好，見 woods.js）：玩家附近一區一區（125 公尺）種出來，走遠了拿掉。
 * 近的一區用比較細的模型（有樹幹、會有影子、撞得到），遠的只有樹冠；最外圈慢慢長高，不會突然冒出來。
 */
const REACH = { high: 460, low: 240 }; // 種到多遠
const FADE = 0.72; // 從這個比例的距離開始慢慢變矮
const DETAIL = 105; // 這麼近用細的模型
const SHADOW = 70; // 這麼近才有影子
const SOLID = 60; // 這麼近才撞得到
const MAX_HEIGHT = 420; // 飛得比這個高就不用種
const PER_FRAME = 2; // 每格畫面最多種幾區

const UP = new Vector3(0, 1, 0);
const _position = new Vector3();
const _rotation = new Quaternion();
const _scale = new Vector3();
const _matrix = new Matrix4();
const _color = new Color();

/** 整個幾何上一種顏色；下面暗、上面亮 */
function tint(geometry, [r, g, b], low = 1, high = 1) {
  const p = geometry.getAttribute('position');
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  const color = new Float32Array(p.count * 3);
  for (let k = 0; k < p.count; k++) {
    const f = low + ((high - low) * (p.getY(k) - min.y)) / (max.y - min.y || 1);
    color.set([r * f, g * f, b * f], k * 3);
  }
  geometry.setAttribute('color', new BufferAttribute(color, 3));
  geometry.deleteAttribute('uv');
  return geometry.index ? geometry.toNonIndexed() : geometry;
}

function createModels() {
  const trunk = new CylinderGeometry(0.13, 0.2, 3, 5, 1, true);
  trunk.translate(0, 1, 0); // 從地下 0.5 公尺開始，斜坡上也不會懸空
  const low = new IcosahedronGeometry(1.75, 1);
  low.scale(1, 1.1, 1);
  low.translate(0, 3.5, 0);
  const top = new IcosahedronGeometry(1.2, 0);
  top.translate(0.5, 4.7, 0.25);
  const far = new IcosahedronGeometry(1.95, 0);
  far.scale(1, 1.3, 1);
  far.translate(0.1, 3.4, 0.05);
  return {
    near: mergeGeometries([tint(trunk, [1.7, 0.75, 2]), tint(low, [1, 1, 1], 0.62, 1.05), tint(top, [1, 1, 1], 0.9, 1.15)]),
    far: tint(far, [1, 1, 1], 0.6, 1.1),
  };
}

export class RegionWoods {
  constructor(region, streets, { quality }) {
    this.region = region;
    this.reach = REACH[quality] ?? REACH.high;
    this.shadows = quality !== 'low';
    this.thin = quality === 'low' ? 2 : 1; // 低畫質：兩棵種一棵
    this.tiles = new Map(); // t.key → { t, chunks }
    this.models = createModels();
    this.material = this._material();
    this.count = 0; // 現在種了幾棵
    this._tick = 0;
    streets.listen(this);
  }

  _material() {
    const material = new MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true });
    const reach = this.reach.toFixed(1);
    const fade = (this.reach * FADE).toFixed(1);
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 woodAt = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
          transformed *= 1.0 - smoothstep(${fade}, ${reach}, distance(cameraPosition.xz, woodAt.xz));
        #endif`,
      );
    };
    material.customProgramCacheKey = () => `region-woods-${reach}`;
    return material;
  }

  // 跟著街道載入、拆掉
  add(t) {
    const { woods } = t.data;
    if (!woods?.position.length) return;
    const side = Math.round(Math.sqrt(woods.start.length - 1));
    const chunks = [];
    for (let k = 0; k < side * side; k++) {
      const from = woods.start[k];
      const to = woods.start[k + 1];
      if (to === from) continue;
      chunks.push({ x0: (k % side) * WOOD_CHUNK, z0: Math.floor(k / side) * WOOD_CHUNK, from, to, mesh: null, detail: false, boxes: null });
    }
    this.tiles.set(t.key, { t, woods, chunks });
  }

  remove(t) {
    const rec = this.tiles.get(t.key);
    if (!rec) return;
    this.tiles.delete(t.key);
    for (const c of rec.chunks) this._drop(rec, c);
  }

  /** (x, y, z)：玩家（鏡頭）的位置 */
  update(x, y, z) {
    if (this._tick-- > 0) return;
    this._tick = 5;
    const high = y - this.region.heightAt(x, z) > MAX_HEIGHT;
    let budget = PER_FRAME;
    const wait = [];
    for (const rec of this.tiles.values()) {
      const lx = x - rec.t.ox;
      const lz = z - rec.t.oz;
      for (const c of rec.chunks) {
        const d = Math.hypot(Math.max(c.x0 - lx, 0, lx - c.x0 - WOOD_CHUNK), Math.max(c.z0 - lz, 0, lz - c.z0 - WOOD_CHUNK));
        if (!c.mesh) {
          if (d < this.reach && !high) wait.push([d, rec, c]);
          continue;
        }
        if (d > this.reach + 60) {
          this._drop(rec, c);
          continue;
        }
        const detail = d < DETAIL + (c.detail ? 25 : 0);
        if (detail !== c.detail) {
          c.detail = detail;
          c.mesh.geometry = detail ? this.models.near : this.models.far;
        }
        c.mesh.castShadow = this.shadows && d < SHADOW;
        if (d < SOLID && !c.boxes) this._solid(rec, c);
        else if (d > SOLID + 60 && c.boxes) this._soft(c);
      }
    }
    wait.sort((a, b) => a[0] - b[0]);
    for (const [, rec, c] of wait) {
      if (budget-- <= 0) break;
      this._plant(rec, c);
      this._tick = 0; // 還有就下一格畫面繼續種
    }
  }

  _plant(rec, c) {
    const { position, shape } = rec.woods;
    const n = Math.ceil((c.to - c.from) / this.thin);
    const mesh = new InstancedMesh(this.models.far, this.material, n);
    for (let q = 0; q < n; q++) {
      const k = c.from + q * this.thin;
      this._place(position, shape, k);
      mesh.setMatrixAt(q, _matrix);
      const tone = shape[k * 4 + 3] / 255;
      mesh.setColorAt(q, _color.setHSL(0.235 + tone * 0.075, 0.36 + ((tone * 7) % 1) * 0.14, 0.2 + ((tone * 13) % 1) * 0.1, SRGBColorSpace));
    }
    mesh.name = 'Woods';
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.computeBoundingSphere();
    rec.t.group.add(mesh); // 街道拆掉時一起清掉
    c.mesh = mesh;
    c.detail = false;
    this.count += n;
  }

  /** 第 k 棵樹的位置、大小 → _matrix */
  _place(position, shape, k) {
    const wide = 1.15 + (shape[k * 4 + 1] / 255) * 0.75;
    const tall = 1.05 + (shape[k * 4 + 2] / 255) * 0.85;
    _matrix.compose(
      _position.set(position[k * 3], position[k * 3 + 1], position[k * 3 + 2]),
      _rotation.setFromAxisAngle(UP, (shape[k * 4] / 256) * Math.PI * 2),
      _scale.set(wide, tall, wide),
    );
  }

  _solid(rec, c) {
    const { position } = rec.woods;
    const { collision } = this.region.world;
    c.boxes = [];
    for (let k = c.from; k < c.to; k += this.thin) {
      const x = rec.t.ox + position[k * 3];
      const y = position[k * 3 + 1];
      const z = rec.t.oz + position[k * 3 + 2];
      c.boxes.push(collision.addBox(x - 0.3, y, z - 0.3, x + 0.3, y + 3.4, z + 0.3, 'tree'));
    }
  }

  _soft(c) {
    this.region.world.collision.removeBoxes(c.boxes);
    c.boxes = null;
  }

  _drop(rec, c) {
    if (c.boxes) this._soft(c);
    if (!c.mesh) return;
    this.count -= c.mesh.count;
    rec.t.group?.remove(c.mesh);
    c.mesh.dispose();
    c.mesh = null;
  }
}
