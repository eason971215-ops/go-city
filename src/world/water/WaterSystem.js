import { DataTexture, HalfFloatType, LinearFilter, PerspectiveCamera, Plane, RGFormat, UnsignedByteType, Vector2, Vector3, Vector4, WebGLRenderTarget } from 'three';
import { damp } from '../../utils/math.js';
import { SEA_LEVEL } from '../region/regionHeights.js';
import { FLOW_SCALE } from './waterMap.js';
import { waterUniforms } from './waterMaterial.js';

const DEEP = 2.4; // 河、湖中間多深（公尺）
const SHORE = 3; // 看周圍幾公尺來決定離岸多近
const RING = Array.from({ length: 8 }, (_, k) => [Math.cos((k * Math.PI) / 4) * SHORE, Math.sin((k * Math.PI) / 4) * SHORE]);
const LOOK = [0, 5, 12, 25, 45, 80, 130]; // 往前看多遠找水面（倒影用）
const MIRROR_FAR = 900; // 倒影畫多遠
const MAX_ABOVE = 90; // 鏡頭比水面高這麼多：看不清楚倒影，不用畫
const CORE_FLOW = 96; // 信義區水流圖每邊幾格
const CORE_RIVER = 60000; // 這麼大（平方公尺）的水域才算是河

// 倒影裡看不到（貼在地上）或太小的東西：不畫，倒影才不會拖慢遊戲（不能藏燈光，會害材質重新編譯）
const FLAT = /^(Roads|Doors|DoorRig|Streets |Streetscape|RegionDoor|RegionSea|RegionTileSea|RegionRoads|RegionMarks|RegionDeckRoads|RegionDeckMarks|RegionRails|TerrainFlat|Airport|MetroEntrances|TrafficLights|Pedestrian_|StreetLightPools|HighwayLightPools|Rain|WaterRing|WaterDrops)/;
const SEE_THROUGH = new Set(['streetLight', 'tree', 'trafficLight', 'person']);

const _plane = new Plane();
const _normal = new Vector3(0, 1, 0);
const _point = new Vector3();
const _look = new Vector3();
const _target = new Vector3();
const _clip = new Vector4();
const _q = new Vector4();
const _size = new Vector2();

/**
 * [水面] 哪裡有水、水面多高、多深（游泳用），以及水面的波紋時間、倒影。
 * 海是真的有海底；河、湖在地圖資料裡只有範圍沒有深度，所以離岸越遠越深，最深 DEEP 公尺。
 */
export class WaterSystem {
  constructor(world) {
    this.world = world;
    this.uniforms = waterUniforms();
    this.pools = (world.waterAreas ?? []).map(makePool); // 信義區那張地圖的水池、基隆河
    this._addPaths();
    this.camera = new PerspectiveCamera();
    this.target = null;
    this._time = 0;
    this._scan = 0;
    this._level = null; // 倒影的水面高度（null：附近沒有水）
    this._amount = 0;
    this._skip = 0;
    this._warm = null; // 倒影用的著色器準備好了沒，見 _prepare
    this._found = { y: 0, depth: 0 };
    this._buildCoreFlow();
  }

  /** (x, z) 的水面 { y, depth }；不是水回傳 null（每次回傳同一個物件） */
  at(x, z) {
    const { world, _found: out } = this;
    const { region } = world;
    if (!region?.ready || region.inCore(x, z)) {
      const depth = this._poolDepth(x, z);
      if (depth <= 0) return null;
      out.y = world.terrain.sampleHeight(x, z) + 0.035;
      out.depth = depth;
      return out;
    }
    const ground = region.terrainAt(x, z);
    const sea = SEA_LEVEL - ground;
    out.y = Math.max(ground + 0.02, SEA_LEVEL);
    out.depth = Math.max(sea, 0);
    if (sea < DEEP && this._wet(x, z) > 0.5) {
      let sum = 0;
      for (const [dx, dz] of RING) sum += this._wet(x + dx, z + dz);
      out.depth = Math.max(out.depth, DEEP * Math.min(1, Math.max(0.05, (sum / 8 - 0.5) * 2)));
    }
    return out.depth > 0.02 ? out : null;
  }

  /** 地面高度 h 如果是海底，回傳海面的高度（鏡頭、降落傘不要跑到海面下） */
  above(x, z, h) {
    const { region } = this.world;
    if (h >= SEA_LEVEL || !region?.ready || region.inCore(x, z)) return h;
    return region.terrainAt(x, z) < SEA_LEVEL ? SEA_LEVEL : h; // 地下道的路面也比海面低，但是地形沒有
  }

  /** 河、湖的圖在這一點有多白（0～1） */
  _wet(x, z) {
    const { region } = this.world;
    if (region.inCore(x, z)) return this._poolDepth(x, z) > 0 ? 1 : 0;
    const t = region.tileAt(x, z);
    const water = t?.water;
    if (!water) return t || region.terrainAt(x, z) >= SEA_LEVEL ? 0 : 1;
    const n = water.size;
    const u = ((x - t.i * region.size) / region.size) * n - 0.5;
    const v = ((z - t.j * region.size) / region.size) * n - 0.5;
    const x0 = Math.min(n - 1, Math.max(0, Math.floor(u)));
    const y0 = Math.min(n - 1, Math.max(0, Math.floor(v)));
    const x1 = Math.min(n - 1, x0 + 1);
    const y1 = Math.min(n - 1, y0 + 1);
    const fx = Math.min(1, Math.max(0, u - x0));
    const fy = Math.min(1, Math.max(0, v - y0));
    const m = water.mask;
    return ((m[y0 * n + x0] * (1 - fx) + m[y0 * n + x1] * fx) * (1 - fy) + (m[y1 * n + x0] * (1 - fx) + m[y1 * n + x1] * fx) * fy) / 255;
  }

  /** 水面上的步道、馬路：那裡是地面，兩旁的水越靠近越淺（可以爬上去） */
  _addPaths() {
    const add = (ax, az, bx, bz, half) => {
      for (const p of this.pools) {
        if (Math.max(ax, bx) + half < p.minX || Math.min(ax, bx) - half > p.maxX || Math.max(az, bz) + half < p.minZ || Math.min(az, bz) - half > p.maxZ) continue;
        p.paths.push([ax, az, bx, bz, half]);
      }
    };
    for (const { pts, width, area } of this.world.waterPaths ?? []) {
      if (!area) for (let k = 0; k + 3 < pts.length; k += 2) add(pts[k], pts[k + 1], pts[k + 2], pts[k + 3], width / 2);
    }
    for (const e of this.world.graph?.edges ?? []) {
      if (e.raised) continue;
      const steps = Math.max(1, Math.ceil(e.length / 12));
      let a = { ...e.line.at(0) };
      for (let k = 1; k <= steps; k++) {
        const b = { ...e.line.at((e.length * k) / steps) };
        add(a.x, a.z, b.x, b.z, e.half);
        a = b;
      }
    }
  }

  _poolDepth(x, z) {
    let depth = 0;
    for (const pool of this.pools) {
      if (x < pool.minX || x > pool.maxX || z < pool.minZ || z > pool.maxZ) continue;
      let d = shoreDistance(pool.ring, x, z);
      if (d <= 0) continue;
      for (const [ax, az, bx, bz, half] of pool.paths) d = Math.min(d, segmentDistance(x, z, ax, az, bx, bz) - half);
      if (d > 0) depth = Math.max(depth, Math.min(DEEP, d * 0.7));
    }
    return depth;
  }

  update(dt, { windSpeed = 2, rain = 0 } = {}) {
    const u = this.uniforms;
    this._time = (this._time + dt) % 36000;
    u.waterTime.value = this._time;
    u.waterWind.value.x = 0.13 + Math.min(0.14, windSpeed * 0.012) + rain * 0.03;
    u.waterWind.value.y = Math.min(1, rain);
  }

  /** 鏡頭看得到的、最近的水面有多高 */
  _findLevel(camera) {
    camera.getWorldDirection(_look);
    const flat = Math.hypot(_look.x, _look.z) || 1;
    const fx = _look.x / flat;
    const fz = _look.z / flat;
    const { x, y, z } = camera.position;
    for (const d of LOOK) {
      for (const side of d ? [0, -0.45, 0.45] : [0]) {
        const water = this.at(x + (fx - fz * side) * d, z + (fz + fx * side) * d);
        if (!water || y < water.y + 0.05 || y > water.y + MAX_ABOVE) continue;
        const level = water.y;
        // 被房子擋住的水不算
        const dx = (fx - fz * side) * d;
        const dz = (fz + fx * side) * d;
        const dy = level - y;
        const far = Math.hypot(dx, dy, dz) || 1;
        if (this.world.collision.raycast(x, y, z, dx / far, dy / far, dz / far, far, SEE_THROUGH) >= far - 0.6) return level;
      }
    }
    return null;
  }

  /**
   * 在主畫面之前呼叫：把鏡頭翻到水面下面畫一張小圖，就是岸上建築的倒影。
   * scale：這張圖是畫面的幾倍大（0：不畫，只反射天空）；every：幾格畫面畫一次
   */
  renderReflection(renderer, scene, camera, dt, { scale = 0.5, every = 1 } = {}) {
    const { uniforms: u } = this;
    const info = u.waterMirrorInfo.value;
    this._scan -= dt;
    if (this._scan <= 0) {
      this._scan = 0.2;
      const level = scale > 0 ? this._findLevel(camera) : null;
      if (level !== null && this._level !== null && Math.abs(level - this._level) > 1) this._amount = 0; // 換成別的水面：重新淡入
      this._next = level;
      if (level !== null) this._level = level;
    }
    this._amount = damp(this._amount, this._next == null ? 0 : 1, 5, dt);
    if (this._level === null || this._amount < 0.01 || camera.position.y < this._level + 0.02) {
      info.y = 0;
      return;
    }
    if (!this._prepare(renderer, scene, camera)) {
      this._amount = 0.01; // 還在準備：先只反射天空，好了再淡入
      info.y = 0;
      return;
    }
    info.x = this._level;
    info.y = this._amount;
    if (++this._skip < every && this.target) return;
    this._skip = 0;

    renderer.getDrawingBufferSize(_size);
    const w = Math.max(64, Math.round(_size.x * scale));
    const h = Math.max(64, Math.round(_size.y * scale));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);

    // 鏡頭對水面上下顛倒（和 three.js 的 Reflector 同一個方法）
    camera.updateMatrixWorld();
    const level = this._level;
    const eye = this.camera;
    camera.getWorldPosition(_point);
    camera.getWorldDirection(_look);
    _target.copy(_point).add(_look);
    eye.position.set(_point.x, 2 * level - _point.y, _point.z);
    eye.up.set(0, 1, 0).applyQuaternion(camera.quaternion).reflect(_normal);
    eye.lookAt(_target.x, 2 * level - _target.y, _target.z);
    eye.near = camera.near;
    eye.far = MIRROR_FAR;
    eye.fov = camera.fov;
    eye.aspect = camera.aspect;
    eye.updateProjectionMatrix();
    eye.updateMatrixWorld();
    const projection = eye.projectionMatrix;
    u.waterMirrorMatrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(projection).multiply(eye.matrixWorldInverse);
    // 水面以下的東西不畫：近的裁切面換成水面
    _point.set(0, level + 0.06, 0);
    _plane.setFromNormalAndCoplanarPoint(_normal, _point).applyMatrix4(eye.matrixWorldInverse);
    _clip.set(_plane.normal.x, _plane.normal.y, _plane.normal.z, _plane.constant);
    const e = projection.elements;
    _q.set((Math.sign(_clip.x) + e[8]) / e[0], (Math.sign(_clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    _clip.multiplyScalar(2 / _clip.dot(_q));
    e[2] = _clip.x;
    e[6] = _clip.y;
    e[10] = _clip.z + 1;
    e[14] = _clip.w;

    u.waterMirror.value = u.black; // 倒影裡面的水不能再讀倒影（WebGL 不允許）
    info.y = 0;
    const hidden = this._hideFlat(scene);
    const autoUpdate = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false; // 陰影沿用主畫面的，不重算
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.render(scene, eye);
    renderer.setRenderTarget(previous);
    renderer.shadowMap.autoUpdate = autoUpdate;
    for (const o of hidden) o.visible = true;
    hidden.length = 0;
    u.waterMirror.value = this.target.texture;
    info.y = this._amount;
  }

  /**
   * 畫到倒影圖要用另一套著色器，第一次靠近水時才全部編譯會卡好幾秒：先交給顯示卡在背景編譯，全部好了才開始畫。
   * 開關陰影（換畫質）以後著色器不一樣，要重新準備。
   */
  _prepare(renderer, scene, camera) {
    const key = `${renderer.shadowMap.enabled}/${scene.getObjectByName('Sun')?.castShadow}`;
    if (this._warm?.key !== key) {
      this.target ??= new WebGLRenderTarget(64, 64, { type: HalfFloatType });
      const queue = [];
      const seen = new Set();
      // 同一種材質、同一種畫法只要準備一次
      const add = (o) => {
        if (!o.material) return;
        for (const m of [o.material].flat()) {
          const kind = `${m.uuid}/${o.isInstancedMesh ? 1 : 0}${o.instanceColor ? 1 : 0}${o.isSkinnedMesh ? 1 : 0}${o.receiveShadow ? 1 : 0}`;
          if (seen.has(kind)) continue;
          seen.add(kind);
          queue.push(o);
        }
      };
      const region = this.world.region?.group;
      const visit = (parent) => {
        for (const o of [...parent.children]) {
          if (!o.visible || o.isLight || FLAT.test(o.name)) continue;
          if (o.name === 'World' || o === this.world.root || o === region) visit(o);
          else o.traverse(add);
        }
      };
      visit(scene);
      this._warm = { key, queue, programs: [] };
    }
    const { queue, programs } = this._warm;
    if (queue.length) {
      // 顯示卡同時最多準備 3 個、每一格最多花約 4 毫秒，才不會頓一下
      this._warm.programs = programs.filter((p) => !p.isReady());
      if (this._warm.programs.length >= 3) return false;
      const before = new Set(renderer.info.programs);
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(this.target);
      const start = performance.now();
      const count = before.size + 3;
      while (queue.length && performance.now() - start < 4 && renderer.info.programs.length < count) {
        renderer.compile(queue.pop(), camera, scene);
      }
      renderer.setRenderTarget(previous);
      for (const p of renderer.info.programs) if (!before.has(p)) this._warm.programs.push(p);
      return false;
    }
    while (programs.length && programs.at(-1).isReady()) programs.pop();
    return programs.length === 0;
  }

  /** 先藏起來倒影不需要的東西，回傳藏了哪些 */
  _hideFlat(scene) {
    const list = (this._hidden ??= []);
    const region = this.world.region?.group;
    const hide = (parent) => {
      for (const o of parent.children) {
        if (o.visible && FLAT.test(o.name)) {
          o.visible = false;
          list.push(o);
        } else if (o.visible && parent === region && o.isGroup) hide(o); // 北台灣的一格
      }
    };
    hide(scene);
    hide(this.world.root);
    if (region) hide(region);
    return list;
  }

  /** 信義區地圖裡的基隆河沒有河道中線：水流沿著最近的河岸，往下游（西邊）流 */
  _buildCoreFlow() {
    const rivers = this.pools.filter((p) => p.area > CORE_RIVER);
    const core = this.world.region?.core;
    if (!rivers.length || !core) return;
    const n = CORE_FLOW;
    const w = core.maxX - core.minX;
    const d = core.maxZ - core.minZ;
    const raw = new Float32Array(n * n * 2);
    const edgeOf = (x, z) => Math.min(x - core.minX, core.maxX - x, z - core.minZ, core.maxZ - z) < 4;
    for (let gz = 0; gz < n; gz++) {
      for (let gx = 0; gx < n; gx++) {
        const x = core.minX + ((gx + 0.5) / n) * w;
        const z = core.minZ + ((gz + 0.5) / n) * d;
        const river = rivers.find((r) => shoreDistance(r.ring, x, z) > 0);
        if (!river) continue;
        const p = river.ring;
        let sx = 0;
        let sz = 0;
        for (let k = 0, q = p.length - 2; k < p.length; q = k, k += 2) {
          let dx = p[k] - p[q];
          let dz = p[k + 1] - p[q + 1];
          const len = Math.hypot(dx, dz);
          const mx = (p[k] + p[q]) / 2;
          const mz = (p[k + 1] + p[q + 1]) / 2;
          if (len < 0.1 || edgeOf(mx, mz)) continue; // 地圖邊界那一段不是河岸
          if (dx > 0) [dx, dz] = [-dx, -dz];
          const weight = 1 / (Math.hypot(mx - x, mz - z) + 15) ** 3;
          sx += dx * weight;
          sz += dz * weight;
        }
        const len = Math.hypot(sx, sz) || 1;
        raw[(gz * n + gx) * 2] = (sx / len) * 0.8;
        raw[(gz * n + gx) * 2 + 1] = (sz / len) * 0.8;
      }
    }
    const data = new Uint8Array(n * n * 2);
    for (let k = 0; k < data.length; k++) data[k] = Math.round(128 + (raw[k] / FLOW_SCALE) * 127);
    const texture = new DataTexture(data, n, n, RGFormat, UnsignedByteType);
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearFilter;
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;
    this.uniforms.coreFlow.value = texture;
    this.uniforms.coreFlowRect.value.set(core.minX, core.minZ, w, d);
  }
}

function makePool(ring) {
  const pool = { ring, paths: [], area: 0, minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (let k = 0, q = ring.length - 2; k < ring.length; q = k, k += 2) {
    pool.minX = Math.min(pool.minX, ring[k]);
    pool.maxX = Math.max(pool.maxX, ring[k]);
    pool.minZ = Math.min(pool.minZ, ring[k + 1]);
    pool.maxZ = Math.max(pool.maxZ, ring[k + 1]);
    pool.area += (ring[q] * ring[k + 1] - ring[k] * ring[q + 1]) / 2;
  }
  pool.area = Math.abs(pool.area);
  return pool;
}

function segmentDistance(x, z, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
}

/** 在多邊形裡面：離岸邊多遠；在外面：0 */
function shoreDistance(p, x, z) {
  let inside = false;
  let best = Infinity;
  for (let k = 0, q = p.length - 2; k < p.length; q = k, k += 2) {
    if (p[k + 1] > z !== p[q + 1] > z && x < ((p[q] - p[k]) * (z - p[k + 1])) / (p[q + 1] - p[k + 1]) + p[k]) inside = !inside;
    const dx = p[q] - p[k];
    const dz = p[q + 1] - p[k + 1];
    const t = Math.min(1, Math.max(0, ((x - p[k]) * dx + (z - p[k + 1]) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, (x - p[k] - dx * t) ** 2 + (z - p[k + 1] - dz * t) ** 2);
  }
  return inside ? Math.sqrt(best) : 0;
}
