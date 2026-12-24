import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  LinearMipmapLinearFilter,
  Mesh,
  MeshStandardMaterial,
  NearestFilter,
  Plane,
  PlaneGeometry,
  RedFormat,
  SRGBColorSpace,
  Texture,
  UnsignedByteType,
  Vector3,
} from 'three';
import { FACADE_LAYOUT } from '../textures.js';
import { RoofIndex } from '../roofIndex.js';
import { RegionDoors } from './RegionDoors.js';
import { RegionMap } from './RegionMap.js';
import { RegionStreets } from './RegionStreets.js';
import { RegionTunnels } from './RegionTunnels.js';
import { RegionWoods } from './RegionWoods.js';
import { freeAfterUpload, geometryOf } from './regionGeometry.js';
import { SEA_LEVEL } from './regionHeights.js';
import { fetchBytes } from './tileFormat.js';
import { applyWater, waterTextures } from '../water/waterMaterial.js'; // [水面]

/**
 * [北台灣] 無縫的大地圖：信義區＋松山機場（core）照舊用原本做得很細的地圖，
 * 外面的台北、新北、基隆、桃園、新竹、宜蘭切成 1 公里一格，玩家附近的格子才載入（背景執行緒算頂點），走遠了拆掉。
 * 更遠的地方是整個北台灣的低解析度地形（每 300 公尺一點）和海面。
 * 資料：public/data/north（tools/north/ 產生）。地圖資料 © OpenStreetMap 貢獻者；OpenStreetMap 沒有的房子：3D-GloBFP（CC BY 4.0）。
 *
 * 接到遊戲的地方：
 * - world.terrain.sampleHeight：信義區外面改成這裡的高度（所有系統的「地面高度」都會用到）
 * - world.collision：玩家附近的建築外牆、橋的欄杆和橋墩（方塊）＋橋面（可以開上去的路面）＋屋頂（可以站上去）
 * - 隧道、地下道（RegionTunnels.js）：人、車在隧道裡面時，「地面高度」是隧道的路面
 * - 信義區的東西（地形、道路、樹…）只畫在信義區範圍裡面（clipping plane），外面交給這裡
 */
const BAND = 150; // 和 regionWorker.js 一樣：信義區外圍 150 公尺慢慢接到信義區的地形
const COLLIDE_NEAR = 700; // 離玩家這麼近的格子才放碰撞方塊
const COLLIDE_FAR = 1150;
const BOXES_PER_FRAME = 2500;
const DECK_CELL = 20;

const OV_COLORS = [
  new Color('#878e72'), // 0 平地
  new Color('#59685f'), // 1 海底
  new Color('#8d8a84'), // 2 都市
  new Color('#3b5a2c'), // 3 樹林
  new Color('#93a25a'), // 4 農田
  new Color('#3e6e8b'), // 5 水
  new Color('#7aa04f'), // 6 草地
];
const METALNESS = { apartment: 0, office: 0.08, glass: 0.55, brick: 0 };

const tileKey = (i, j) => (i + 500) * 1000 + (j + 500);

/** 讀 manifest.json */
export async function loadManifest(base) {
  return JSON.parse(new TextDecoder().decode(await fetchBytes(`${base}manifest.json`)));
}

/** 片段著色器：某個範圍裡面不畫（遠景地形、海面不要蓋到已經載入的格子、信義區）；at：看哪個位置（裙邊看外面那一格） */
function addMask(material, uniforms, key, at = '(modelMatrix * vec4(transformed, 1.0)).xyz', head = '') {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = `varying vec3 vRegionPos;\n${head}${shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>\n  vRegionPos = ${at};`)}`;
    shader.fragmentShader = `uniform sampler2D regionMask;\nuniform vec4 maskRect;\nuniform vec4 coreRect;\nvarying vec3 vRegionPos;\n${shader.fragmentShader.replace(
      'void main() {',
      `void main() {
  if (vRegionPos.x > coreRect.x && vRegionPos.x < coreRect.z && vRegionPos.z > coreRect.y && vRegionPos.z < coreRect.w) discard;
  vec2 muv = (vRegionPos.xz - maskRect.xy) / maskRect.zw;
  if (muv.x > 0.0 && muv.y > 0.0 && muv.x < 1.0 && muv.y < 1.0 && texture2D(regionMask, muv).r > 0.5) discard;`,
    )}`;
  };
  material.customProgramCacheKey = () => key;
}

export class RegionWorld {
  constructor(world, { base, quality = 'high', manifest = null } = {}) {
    this.world = world;
    this.base = base;
    this.m = manifest; // World 已經先讀好的 manifest.json
    this.quality = quality;
    this.tunnels = null; // 隧道、地下道
    this.streets = null; // 玩家附近細緻的街道（車道、人行道、紅綠燈）
    this.woods = null; // 玩家附近的樹林
    this.doors = null; // 每棟房子的大門（走進建築）
    this.loadRadius = quality === 'low' ? 1500 : 2400;
    this.textureSize = quality === 'low' ? 256 : 512; // 地面的圖（每格 1 公里）
    this.unloadRadius = this.loadRadius + 900;
    this.maxPending = 3;
    this.tiles = new Map(); // key → { i, j, state, group, heights, boxes, … }
    this.arrived = [];
    this.pending = 0;
    this.boxQueue = [];
    this.ready = false;
    this.group = new Group();
    this.group.name = 'Region';
    this.roofTiles = new Map(); // [屋頂] 格子 → 蓋到這一格的屋頂資料
    this.stats = { loaded: 0, failed: 0, buildings: 0 };
    this.map = new RegionMap(this, fetchBytes); // 小地圖、全螢幕地圖上的北台灣
    this._lastUpdate = { x: Infinity, z: Infinity };
  }

  /** 讀 manifest、遠景地形，啟動背景執行緒，接到世界裡 */
  async init(report) {
    const world = this.world;
    await report?.(0.97, '讀取北台灣地圖（台北、新北、基隆、桃園、新竹、宜蘭）…');
    const m = this.m ?? (await loadManifest(this.base));
    this.m = m;
    this.size = m.tile;
    this.grid = m.grid;
    this.cell = m.tile / (m.grid - 1);
    this.core = m.core;
    this.bounds = m.bounds;
    this.available = new Set();
    for (let k = 0; k < m.tiles.length; k += 2) this.available.add(tileKey(m.tiles[k], m.tiles[k + 1]));
    this.I0 = Math.floor(m.bounds.minX / m.tile);
    this.J0 = Math.floor(m.bounds.minZ / m.tile);
    this.cols = Math.floor((m.bounds.maxX - 1) / m.tile) - this.I0 + 1;
    this.rows = Math.floor((m.bounds.maxZ - 1) / m.tile) - this.J0 + 1;

    // 信義區原本的地形高度（接縫用）；之後 sampleHeight 改成這裡的
    const terrain = world.terrain;
    this.xinyiHeight = terrain.sampleHeight.bind(terrain);

    // 已經載入的格子：遠景地形、海面不畫那裡
    this.maskData = new Uint8Array(this.cols * this.rows);
    this.mask = new DataTexture(this.maskData, this.cols, this.rows, RedFormat, UnsignedByteType);
    this.mask.magFilter = NearestFilter;
    this.mask.minFilter = NearestFilter;
    this.mask.needsUpdate = true;
    const c = this.core;
    this.maskUniforms = {
      regionMask: { value: this.mask },
      maskRect: { value: [this.I0 * m.tile, this.J0 * m.tile, this.cols * m.tile, this.rows * m.tile] },
      coreRect: { value: [c.minX, c.minZ, c.maxX, c.maxZ] },
    };

    await this._buildOverview(m);
    this._buildSea();
    this._makeMaterials();
    this.tunnels = new RegionTunnels(this);
    world.root.add(this.group);

    // 背景執行緒
    this.worker = new Worker(new URL('./regionWorker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (event) => this._onMessage(event.data);
    this.worker.onerror = (event) => console.warn('[北台灣] 背景執行緒錯誤', event.message);
    const { columns, rows, bayWidth } = this._facadeLayout();
    const init = {
      type: 'init',
      texture: this.textureSize,
      base: new URL(this.base, window.location.href).href,
      tile: m.tile,
      grid: m.grid,
      heightOffset: m.heightOffset,
      sea: m.sea,
      core: m.core,
      roadClasses: m.roadClasses,
      areaClasses: m.areaClasses,
      lineClasses: m.lineClasses,
      styles: m.styles,
      uses: m.uses, // 房子的種類（便利商店、住宅、學校…）
      facade: { columns, rows, bayWidth },
      xinyi: { heights: terrain.heights, segments: terrain.segments, half: terrain.half, cell: terrain.cellSize },
    };
    this.worker.postMessage(init);
    this._attach();
    if (m.street) {
      this.streets = new RegionStreets(this, init, { file: m.street.file, quality: this.quality });
      this.woods = new RegionWoods(this, this.streets, { quality: this.quality });
      if (world.doorIndex && m.uses) {
        this.doors = new RegionDoors(this, { uses: m.uses, quality: this.quality });
        this.streets.listen(this.doors);
      }
    }
    this.ready = true;
  }

  _facadeLayout() {
    return FACADE_LAYOUT;
  }

  /** 接到遊戲：地面高度、碰撞、信義區的東西只畫在信義區裡、可以走的範圍 */
  _attach() {
    const world = this.world;
    const c = this.core;
    world.terrain.sampleHeight = (x, z, maxTop) => this.heightAt(x, z, maxTop);
    const inCore = (x, z) => x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ;

    // 信義區的地圖資料有一些路、樹伸到範圍外（OpenStreetMap 整條路一起下載）：那些地方的高度是舊的，改由這裡負責
    const planes = [new Plane(new Vector3(1, 0, 0), -c.minX), new Plane(new Vector3(-1, 0, 0), c.maxX), new Plane(new Vector3(0, 0, 1), -c.minZ), new Plane(new Vector3(0, 0, -1), c.maxZ)];
    const skip = new Set();
    this.group.traverse((q) => skip.add(q)); // 北台灣自己的東西不剪
    world.root.traverse((o) => {
      if (o.name === 'Buildings') o.traverse((q) => skip.add(q)); // 建築整棟畫（壓到範圍邊界的那幾棟北台灣不畫）
    });
    let clipped = 0;
    world.root.traverse((o) => {
      if (skip.has(o) || !o.material) return;
      for (const material of Array.isArray(o.material) ? o.material : [o.material]) {
        if (material.clippingPlanes) continue;
        material.clippingPlanes = planes;
        material.clipShadows = true;
        clipped++;
      }
    });
    // 碰撞：範圍外的（建築以外）拿掉；信義區的路面（人行道）只在範圍裡有效
    const collision = world.collision;
    const outside = collision.boxes.filter((b) => b.tag !== 'building' && !inCore((b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2));
    collision.removeBoxes(outside);
    collision.surfaces = collision.surfaces.map((fn) => (fn.everywhere ? fn : (x, z, maxTop) => (inCore(x, z) && !this.tunnels.openAt(x, z) ? fn(x, z, maxTop) : -Infinity)));
    collision.addSurface((x, z, maxTop) => this.deckAt(x, z, maxTop));
    collision.addSurface((x, z, maxTop) => this.roofAt(x, z, maxTop));
    collision.addSolid((x, z, low, high) => this.solidAt(x, z, low, high));
    this.stats.clipped = clipped;
    this.stats.removedBoxes = outside.length;

    // 可以走、開車的範圍：整個北台灣
    const b = this.bounds;
    world.roamBounds = { minX: b.minX + 60, maxX: b.maxX - 60, minZ: b.minZ + 60, maxZ: b.maxZ - 60 };
  }

  _makeMaterials() {
    const world = this.world;
    const textures = world.textures;
    this.detail = textures.terrainDetail.clone();
    this.detail.needsUpdate = true;
    this.roadMaterial = new MeshStandardMaterial({ map: textures.asphalt, vertexColors: true, roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
    this.markMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
    this.bridgeMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 0.88 });
    this.railMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
    this.roofMaterial = new MeshStandardMaterial({ map: textures.roof, roughness: 0.95, vertexColors: true });
    this.wallMaterials = {};
    for (const style of ['apartment', 'office', 'glass', 'brick']) {
      const facade = textures.facades[style];
      if (!facade) continue;
      const material = new MeshStandardMaterial({
        map: facade.map,
        roughnessMap: facade.roughnessMap,
        emissiveMap: facade.emissiveMap,
        emissive: '#ffffff',
        emissiveIntensity: 0,
        roughness: 1,
        metalness: METALNESS[style],
        vertexColors: true,
      });
      this.wallMaterials[style] = material;
      world.windowMaterials.push(material); // 晚上窗戶的燈（日夜系統一起調）
    }
    world.wetSurfaces.push({ material: this.roadMaterial, wetRoughness: 0.28, wetShade: 0.6 }); // 下雨會濕
  }

  _terrainMaterial(texture) {
    // 不要 polygonOffset：斜斜看過去時會把地面往後推好幾公尺，被下面的海面蓋過去（基隆、淡水的平地變成一片海）
    const material = new MeshStandardMaterial({ map: texture, roughness: 0.95 });
    const detail = this.detail;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.detailMap = { value: detail };
      shader.vertexShader = `varying vec2 vDetailUv;\n${shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  vDetailUv = (modelMatrix * vec4(transformed, 1.0)).xz / 16.0;')}`;
      shader.fragmentShader = `uniform sampler2D detailMap;\nvarying vec2 vDetailUv;\n${shader.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n  diffuseColor.rgb *= texture2D(detailMap, vDetailUv).rgb * 1.08;')}`;
    };
    material.customProgramCacheKey = () => 'region-terrain';
    return material;
  }

  // ---------------------------------------------------------------------------
  // 遠景地形、海
  async _buildOverview(m) {
    const ov = m.overview;
    const bytes = await fetchBytes(`${this.base}${ov.file}`);
    const n = ov.cols * ov.rows;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const heights = new Float32Array(n);
    for (let k = 0; k < n; k++) heights[k] = dv.getUint16(k * 2, true) / 10 - m.heightOffset;
    const classes = bytes.subarray(n * 2, n * 3);
    // 靠近信義區：接到信義區的高度
    for (let gz = 0; gz < ov.rows; gz++) {
      for (let gx = 0; gx < ov.cols; gx++) {
        const x = ov.x0 + gx * ov.cell;
        const z = ov.z0 + gz * ov.cell;
        const d = this._coreDistance(x, z);
        if (d >= BAND) continue;
        const t = smooth(d / BAND);
        const k = gz * ov.cols + gx;
        const xh = this.xinyiHeight(x, z);
        heights[k] = xh + (heights[k] - xh) * t;
      }
    }
    this.ov = { ...ov, heights, classes };
    const position = new Float32Array(n * 3);
    const color = new Float32Array(n * 3);
    const col = new Color();
    for (let gz = 0; gz < ov.rows; gz++) {
      for (let gx = 0; gx < ov.cols; gx++) {
        const k = gz * ov.cols + gx;
        position[k * 3] = ov.x0 + gx * ov.cell;
        position[k * 3 + 1] = heights[k];
        position[k * 3 + 2] = ov.z0 + gz * ov.cell;
        let cls = classes[k];
        if (cls === 0 && heights[k] > 15) cls = 3;
        col.copy(OV_COLORS[cls] ?? OV_COLORS[0]);
        color[k * 3] = col.r;
        color[k * 3 + 1] = col.g;
        color[k * 3 + 2] = col.b;
      }
    }
    const index = new Uint32Array((ov.cols - 1) * (ov.rows - 1) * 6);
    let q = 0;
    for (let gz = 0; gz < ov.rows - 1; gz++) {
      for (let gx = 0; gx < ov.cols - 1; gx++) {
        const a = gz * ov.cols + gx;
        const b = a + ov.cols;
        index[q++] = a;
        index[q++] = b;
        index[q++] = a + 1;
        index[q++] = b;
        index[q++] = b + 1;
        index[q++] = a + 1;
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(position, 3));
    g.setAttribute('color', new BufferAttribute(color, 3));
    g.setIndex(new BufferAttribute(index, 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const material = new MeshStandardMaterial({ vertexColors: true, roughness: 1 });
    addMask(material, this.maskUniforms, 'region-overview');
    const mesh = new Mesh(g, material);
    mesh.name = 'RegionOverview';
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
  }

  _buildSea() {
    const g = new PlaneGeometry(60000, 60000, 1, 1);
    g.rotateX(-Math.PI / 2);
    const material = new MeshStandardMaterial({ color: '#2d5d78', roughness: 0.32, metalness: 0.15 });
    this.seaMaterial = applyWater(material.clone(), { color: '#123f52', swell: 1 }); // [水面]
    addMask(material, this.maskUniforms, 'region-sea'); // 已經載入的格子自己鋪海面（_addSea）
    applyWater(material, { color: '#123f52', swell: 1 }); // [水面]
    this.sea = new Mesh(g, material);
    this.sea.name = 'RegionSea';
    this.sea.position.y = SEA_LEVEL;
    this.group.add(this.sea);
  }

  /** 載入的格子：只在地形比海面低的地方鋪海面（地下道的路面也比海面低，但是地形沒有） */
  _addSea(group, rects) {
    if (!rects?.length) return;
    const n = rects.length / 4;
    const position = new Float32Array(n * 12);
    const normal = new Float32Array(n * 12);
    const index = [];
    for (let k = 0; k < n; k++) {
      const [x0, z0, x1, z1] = rects.subarray(k * 4, k * 4 + 4);
      position.set([x0, SEA_LEVEL, z0, x0, SEA_LEVEL, z1, x1, SEA_LEVEL, z1, x1, SEA_LEVEL, z0], k * 12);
      for (let q = 0; q < 4; q++) normal[k * 12 + q * 3 + 1] = 1;
      index.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4, k * 4 + 2, k * 4 + 3);
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(position, 3));
    g.setAttribute('normal', new BufferAttribute(normal, 3));
    g.setIndex(index);
    g.computeBoundingSphere();
    const mesh = new Mesh(g, this.seaMaterial);
    mesh.name = 'RegionTileSea';
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }

  // ---------------------------------------------------------------------------
  // 每一格畫面：載入近的、拆掉遠的
  update(x, z, y = 0) {
    if (!this.ready) return;
    this.streets?.update(x, y, z);
    this.woods?.update(x, y, z);
    this.doors?.update(x, z);
    this.sea.position.x = Math.round(x / 1000) * 1000;
    this.sea.position.z = Math.round(z / 1000) * 1000;
    // 背景執行緒做好的格子：每一格畫面放一格進場景（上傳到顯示卡分散開來）
    if (this.arrived.length) this._place(this.arrived.shift());
    this._addBoxes();
    // 玩家移動超過 50 公尺才重新檢查要哪些格子
    if (Math.hypot(x - this._lastUpdate.x, z - this._lastUpdate.z) < 50 && this.pending >= this.maxPending) return;
    this._lastUpdate = { x, z };
    const size = this.size;
    const R = this.loadRadius;
    const span = Math.ceil(R / size) + 1;
    const ti = Math.floor(x / size);
    const tj = Math.floor(z / size);
    const want = [];
    for (let dj = -span; dj <= span; dj++) {
      for (let di = -span; di <= span; di++) {
        const i = ti + di;
        const j = tj + dj;
        const key = tileKey(i, j);
        if (this.tiles.has(key) || !this.available.has(key)) continue;
        const d = Math.hypot((i + 0.5) * size - x, (j + 0.5) * size - z);
        if (d <= R) want.push({ i, j, key, d });
      }
    }
    want.sort((a, b) => a.d - b.d);
    for (const w of want) {
      if (this.pending >= this.maxPending) break;
      this.tiles.set(w.key, { i: w.i, j: w.j, state: 'loading' });
      this.pending++;
      this.worker.postMessage({ type: 'load', i: w.i, j: w.j });
    }
    for (const [key, t] of this.tiles) {
      const d = Math.hypot((t.i + 0.5) * size - x, (t.j + 0.5) * size - z);
      if (d > this.unloadRadius && t.state === 'ready') this._unload(key, t);
      else if (t.state === 'ready') {
        const near = rectDistance(t.i * size, t.j * size, size, x, z);
        if (near <= COLLIDE_NEAR && !t.boxes) this._queueBoxes(t);
        else if (near > COLLIDE_FAR && t.boxes) this._removeBoxes(t);
      }
    }
  }

  _onMessage(msg) {
    if (msg.type === 'error') {
      this.pending--;
      this.stats.failed++;
      console.warn(`[北台灣] 第 ${msg.i},${msg.j} 格讀不到：`, msg.error);
      const t = this.tiles.get(tileKey(msg.i, msg.j));
      if (t) t.state = 'failed';
      return;
    }
    if (msg.type === 'tile') {
      this.pending--;
      this.arrived.push(msg);
    }
  }

  _place(msg) {
    const key = tileKey(msg.i, msg.j);
    const t = this.tiles.get(key);
    if (!t || t.state !== 'loading') {
      msg.ground?.close?.();
      return; // 等的時候已經走遠了（或是同一格重複送來）
    }
    const size = this.size;
    const group = new Group();
    group.name = `Region ${msg.i},${msg.j}`;
    group.position.set(msg.i * size, 0, msg.j * size);
    group.updateMatrix();
    group.matrixAutoUpdate = false;
    const texture = msg.ground ? this._addGround(group, msg) : null; // 整格在信義區裡面的（只有高架道路）沒有地面
    const add = (data, material, name, cast = false) => {
      if (!data) return null;
      const mesh = new Mesh(geometryOf(data), material);
      mesh.name = name;
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
      return mesh;
    };
    // 地面的路：玩家附近會換成細緻的街道（RegionStreets），那時候這兩個先不畫
    const flat = [add(msg.roads, this.roadMaterial, 'RegionRoads'), add(msg.marks, this.markMaterial, 'RegionMarks')].filter(Boolean);
    add(msg.deckRoads, this.roadMaterial, 'RegionDeckRoads');
    add(msg.deckMarks, this.markMaterial, 'RegionDeckMarks');
    add(msg.bridges, this.bridgeMaterial, 'RegionBridges', true);
    add(msg.rails, this.railMaterial, 'RegionRails');
    for (const [style, data] of Object.entries(msg.walls)) add(data, this.wallMaterials[style] ?? this.wallMaterials.apartment, `RegionWalls-${style}`, true);
    add(msg.roofs, this.roofMaterial, 'RegionRoofs', true);
    this.tunnels.add(key, t, msg, group);
    if (msg.ground) this._addSea(group, msg.sea);
    group.traverse((o) => o.updateMatrix());
    this.group.add(group);

    Object.assign(t, {
      state: 'ready',
      group,
      flat,
      texture,
      heights: msg.heights,
      colliders: msg.colliders,
      boxes: null,
      lines: msg.lines,
      wet: msg.wet,
      water: msg.water, // [水面] 游泳用：{ size, mask }
      deckGrid: this._indexDecks(msg.decks, msg.i * size, msg.j * size),
      buildings: msg.stats.buildings,
    });
    this._addRoofs(t, msg.roofData);
    this.stats.loaded++;
    this.stats.buildings += msg.stats.buildings;
    this._setMask(t.i, t.j, 255);
    this.streets?.baseReady(t);
    this.world.onRegionTile?.(t); // 小地圖之類的可以聽
  }

  /** 地形的網格和地表的貼圖 */
  _addGround(group, msg) {
    const texture = new Texture(msg.ground);
    texture.flipY = false;
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = this.world.anisotropy ?? 1;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.needsUpdate = true;
    const terrainGeo = new BufferGeometry();
    const terrain = msg.terrain;
    terrainGeo.setAttribute('position', new BufferAttribute(terrain.position, 3));
    terrainGeo.setAttribute('normal', new BufferAttribute(terrain.normal, 3));
    terrainGeo.setAttribute('uv', new BufferAttribute(terrain.uv, 2));
    terrainGeo.setIndex(new BufferAttribute(terrain.index, 1));
    terrainGeo.computeBoundingSphere();
    for (const a of Object.values(terrainGeo.attributes)) a.onUpload(freeAfterUpload);
    terrainGeo.index.onUpload(freeAfterUpload);
    const material = this._terrainMaterial(texture);
    if (msg.water) {
      // [水面] 河、湖：地面的材質在有水的地方變成水
      const { mask, flow } = waterTextures(msg.water);
      applyWater(material, { mask, flow, flowRect: [msg.i * this.size, msg.j * this.size, this.size, this.size] });
      texture.addEventListener('dispose', () => {
        mask.dispose();
        flow.dispose();
      });
    }
    const ground = new Mesh(terrainGeo, material);
    ground.name = 'RegionGround';
    ground.receiveShadow = true;
    ground.matrixAutoUpdate = false;
    group.add(ground);
    // 邊緣的裙邊：和遠景地形接的地方不會看到縫
    group.add(this._skirt(terrain.position, msg.grid, msg.i * this.size, msg.j * this.size));
    return texture;
  }

  /**
   * 細的地形和遠景地形的高度不一樣：沿著這一格的邊立一片牆，從低的那一邊補到高的那一邊（顏色和遠景地形一樣）。
   * 隔壁那一格載入以後就不畫（著色器看外面那一格載入了沒）
   */
  _skirt(position, grid, ox, oz) {
    const DROP = 25;
    const last = grid - 1;
    const pos = [];
    const color = [];
    const outside = [];
    const index = [];
    const normal = [];
    const sides = [
      [(g) => g, 0, -1],
      [(g) => g * grid + last, 1, 0],
      [(g) => last * grid + g, 0, 1],
      [(g) => g * grid, -1, 0],
    ];
    const tint = new Color();
    for (const [at, dx, dz] of sides) {
      const base = pos.length / 3;
      for (let g = 0; g < grid; g++) {
        const k = at(g);
        const x = position[k * 3];
        const y = position[k * 3 + 1];
        const z = position[k * 3 + 2];
        const far = this._overviewSurface(ox + x, oz + z);
        pos.push(x, Math.max(y, far + 0.5), z, x, Math.min(y, far) - DROP, z);
        this._overviewColor(ox + x, oz + z, tint);
        for (let q = 0; q < 2; q++) {
          color.push(tint.r, tint.g, tint.b);
          normal.push(0, 1, 0); // 和地面一樣亮
          outside.push(ox + Math.min(this.size - 5, Math.max(5, x)) + dx * 20, oz + Math.min(this.size - 5, Math.max(5, z)) + dz * 20);
        }
        if (g === last) continue;
        const a = base + g * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new Float32BufferAttribute(normal, 3));
    g.setAttribute('color', new Float32BufferAttribute(color, 3));
    g.setAttribute('outside', new Float32BufferAttribute(outside, 2));
    g.setIndex(index);
    g.computeBoundingSphere();
    if (!this.skirtMaterial) {
      this.skirtMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 1, side: DoubleSide });
      addMask(this.skirtMaterial, this.maskUniforms, 'region-skirt', 'vec3(outside.x, 0.0, outside.y)', 'attribute vec2 outside;\n');
    }
    const mesh = new Mesh(g, this.skirtMaterial);
    mesh.name = 'RegionSkirt';
    mesh.matrixAutoUpdate = false;
    return mesh;
  }

  _unload(key, t) {
    this._removeBoxes(t);
    this._removeRoofs(t);
    this.tunnels.remove(key);
    this.group.remove(t.group);
    t.group.traverse((o) => {
      if (o.isMesh) {
        o.geometry.dispose();
        if (t.texture && o.material !== this.skirtMaterial && o.material.map === t.texture) o.material.dispose();
      }
    });
    t.texture?.image?.close?.();
    t.texture?.dispose();
    this.streets?.baseGone(t);
    this.tiles.delete(key);
    this._setMask(t.i, t.j, 0);
    this.stats.loaded--;
    this.stats.buildings -= t.buildings ?? 0;
  }

  _setMask(i, j, value) {
    const col = i - this.I0;
    const row = j - this.J0;
    if (col < 0 || row < 0 || col >= this.cols || row >= this.rows) return;
    this.maskData[row * this.cols + col] = value;
    this.mask.needsUpdate = true;
  }

  // ---------------------------------------------------------------------------
  // 碰撞：玩家附近的格子才放（分好幾格畫面慢慢加）
  _queueBoxes(t) {
    t.boxes = [];
    this.boxQueue.push({ t, k: 0 });
  }

  _addBoxes() {
    let budget = BOXES_PER_FRAME;
    const collision = this.world.collision;
    while (budget > 0 && this.boxQueue.length) {
      const job = this.boxQueue[0];
      const { t } = job;
      const c = t.colliders;
      if (!t.boxes) {
        this.boxQueue.shift();
        continue;
      }
      const ox = t.i * this.size;
      const oz = t.j * this.size;
      while (budget > 0 && job.k < c.length) {
        const k = job.k;
        const lid = c[k + 3] < 0; // 隧道的天花板（見 tunnelMesh.js 的 wallBox）
        t.boxes.push(collision.addOrientedBox(c[k] + ox, c[k + 1] + oz, c[k + 2], Math.abs(c[k + 3]), c[k + 4], c[k + 5], c[k + 6], lid ? 'ceiling' : 'building'));
        job.k += 7;
        budget--;
      }
      if (job.k >= c.length) this.boxQueue.shift();
    }
  }

  _removeBoxes(t) {
    if (!t.boxes) return;
    this.boxQueue = this.boxQueue.filter((job) => job.t !== t);
    this.world.collision.removeBoxes(t.boxes);
    t.boxes = null;
  }

  // ---------------------------------------------------------------------------
  // 橋面
  _indexDecks(decks, ox, oz) {
    if (!decks.length) return null;
    const grid = new Map();
    const segs = new Float32Array(decks.length);
    for (let k = 0; k < decks.length; k += 7) {
      segs[k] = decks[k] + ox;
      segs[k + 1] = decks[k + 1] + oz;
      segs[k + 2] = decks[k + 2] + ox;
      segs[k + 3] = decks[k + 3] + oz;
      segs[k + 4] = decks[k + 4];
      segs[k + 5] = decks[k + 5];
      segs[k + 6] = decks[k + 6];
      const half = segs[k + 6];
      const x0 = Math.floor((Math.min(segs[k], segs[k + 2]) - half) / DECK_CELL);
      const x1 = Math.floor((Math.max(segs[k], segs[k + 2]) + half) / DECK_CELL);
      const z0 = Math.floor((Math.min(segs[k + 1], segs[k + 3]) - half) / DECK_CELL);
      const z1 = Math.floor((Math.max(segs[k + 1], segs[k + 3]) + half) / DECK_CELL);
      for (let gx = x0; gx <= x1; gx++) {
        for (let gz = z0; gz <= z1; gz++) {
          const key = gx * 100000 + gz;
          let list = grid.get(key);
          if (!list) grid.set(key, (list = []));
          list.push(k);
        }
      }
    }
    return { grid, segs };
  }

  /** (x, z) 不高於 maxTop 的最高橋面；沒有就回傳 -Infinity */
  deckAt(x, z, maxTop) {
    // 這一格的橋面（信義區裡面也有：信義區的地圖沒有做高架快速道路，由這裡補上）；靠近格子邊的話也看隔壁那一格（橋可能跨過格子的邊）
    const size = this.size;
    const i0 = Math.floor((x - 15) / size);
    const i1 = Math.floor((x + 15) / size);
    const j0 = Math.floor((z - 15) / size);
    const j1 = Math.floor((z + 15) / size);
    let best = -Infinity;
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const h = this._deckIn(this.tiles.get(tileKey(i, j)), x, z, maxTop);
        if (h > best) best = h;
      }
    }
    return best;
  }

  _deckIn(t, x, z, maxTop) {
    const index = t?.deckGrid;
    if (!index) return -Infinity;
    const list = index.grid.get(Math.floor(x / DECK_CELL) * 100000 + Math.floor(z / DECK_CELL));
    if (!list) return -Infinity;
    const s = index.segs;
    let best = -Infinity;
    for (const k of list) {
      const ax = s[k];
      const az = s[k + 1];
      const dx = s[k + 2] - ax;
      const dz = s[k + 3] - az;
      const len2 = dx * dx + dz * dz;
      const u = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
      const ex = x - (ax + dx * u);
      const ez = z - (az + dz * u);
      const half = s[k + 6];
      if (ex * ex + ez * ez > half * half) continue;
      const h = s[k + 4] + (s[k + 5] - s[k + 4]) * u;
      if (h <= maxTop && h > best) best = h;
    }
    return best;
  }

  // ---------------------------------------------------------------------------
  // [屋頂] 建築的屋頂（可以站上去；從上面掉下來不會穿過去）
  /** 大的建築（工廠、航廈）會跨到隔壁好幾格：登記到它蓋到的每一格，查的時候只要看一格 */
  _addRoofs(t, data) {
    if (!data) return;
    const size = this.size;
    const ox = t.i * size;
    const oz = t.j * size;
    t.roofs = new RoofIndex(data, ox, oz);
    t.roofKeys = [];
    for (let i = Math.floor((ox + data.x0) / size); i <= Math.floor((ox + data.x1) / size); i++) {
      for (let j = Math.floor((oz + data.z0) / size); j <= Math.floor((oz + data.z1) / size); j++) {
        const key = tileKey(i, j);
        const list = this.roofTiles.get(key);
        if (list) list.push(t.roofs);
        else this.roofTiles.set(key, [t.roofs]);
        t.roofKeys.push(key);
      }
    }
  }

  _removeRoofs(t) {
    for (const key of t.roofKeys ?? []) {
      const list = this.roofTiles.get(key).filter((roofs) => roofs !== t.roofs);
      if (list.length) this.roofTiles.set(key, list);
      else this.roofTiles.delete(key);
    }
    t.roofs = null;
    t.roofKeys = null;
  }

  /** (x, z) 不高於 maxTop 的最高屋頂；沒有就回傳 -Infinity */
  roofAt(x, z, maxTop) {
    const list = this.roofTiles.get(tileKey(Math.floor(x / this.size), Math.floor(z / this.size)));
    let best = -Infinity;
    if (list) for (const roofs of list) best = Math.max(best, roofs.topAt(x, z, maxTop));
    return best;
  }

  /** 這一點、高度 low～high 之間，是不是在建築裡面 */
  solidAt(x, z, low, high) {
    const list = this.roofTiles.get(tileKey(Math.floor(x / this.size), Math.floor(z / this.size)));
    if (list) for (const roofs of list) if (roofs.solidAt(x, z, low, high)) return true;
    return false;
  }

  // ---------------------------------------------------------------------------
  // 地面高度
  /** 在信義區（＋松山機場）那張地圖裡面 */
  inCore(x, z) {
    const c = this.core;
    return x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ;
  }

  _coreDistance(x, z) {
    const c = this.core;
    return Math.hypot(Math.max(c.minX - x, 0, x - c.maxX), Math.max(c.minZ - z, 0, z - c.maxZ));
  }

  /** 「地面」的高度；maxTop：人、車能踏上去的最高高度（在隧道裡面時是隧道的路面，沒有給就是地面上） */
  heightAt(x, z, maxTop) {
    return this.tunnels.heightAt(x, z, maxTop, this.terrainAt(x, z));
  }

  /** 地形的高度（不管隧道） */
  terrainAt(x, z) {
    const c = this.core;
    if (x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ) return this.xinyiHeight(x, z);
    const size = this.size;
    const i = Math.floor(x / size);
    const j = Math.floor(z / size);
    const t = this.tiles.get(tileKey(i, j));
    if (t?.heights) {
      const grid = this.grid;
      const last = grid - 1;
      const gx = Math.min(last - 1e-6, Math.max(0, (x - i * size) / this.cell));
      const gz = Math.min(last - 1e-6, Math.max(0, (z - j * size) / this.cell));
      const ix = Math.floor(gx);
      const iz = Math.floor(gz);
      const fx = gx - ix;
      const fz = gz - iz;
      const h = t.heights;
      const a = h[iz * grid + ix];
      const b = h[(iz + 1) * grid + ix];
      const cc = h[(iz + 1) * grid + ix + 1];
      const d = h[iz * grid + ix + 1];
      if (fx + fz <= 1) return a + (d - a) * fx + (b - a) * fz;
      return cc + (b - cc) * (1 - fx) + (d - cc) * (1 - fz);
    }
    return this.overviewHeight(x, z);
  }

  /** 遠景地形畫出來的高度（和 _buildOverview 的三角形一樣） */
  _overviewSurface(x, z) {
    const { cols, rows, x0, z0, cell, heights: h } = this.ov;
    const fx = Math.min(cols - 1.001, Math.max(0, (x - x0) / cell));
    const fz = Math.min(rows - 1.001, Math.max(0, (z - z0) / cell));
    const k = Math.floor(fz) * cols + Math.floor(fx);
    const tx = fx % 1;
    const tz = fz % 1;
    if (tx + tz <= 1) return h[k] + (h[k + 1] - h[k]) * tx + (h[k + cols] - h[k]) * tz;
    const c = h[k + cols + 1];
    return c + (h[k + cols] - c) * (1 - tx) + (h[k + 1] - c) * (1 - tz);
  }

  _overviewColor(x, z, out) {
    const { cols, rows, x0, z0, cell, heights, classes } = this.ov;
    const gx = Math.min(cols - 1, Math.max(0, Math.round((x - x0) / cell)));
    const gz = Math.min(rows - 1, Math.max(0, Math.round((z - z0) / cell)));
    const k = gz * cols + gx;
    const cls = classes[k] === 0 && heights[k] > 15 ? 3 : classes[k];
    return out.copy(OV_COLORS[cls] ?? OV_COLORS[0]);
  }

  /** 遠景地形的高度（還沒載入的地方） */
  overviewHeight(x, z) {
    const ov = this.ov;
    if (!ov) return 0;
    const fx = Math.min(ov.cols - 1.001, Math.max(0, (x - ov.x0) / ov.cell));
    const fz = Math.min(ov.rows - 1.001, Math.max(0, (z - ov.z0) / ov.cell));
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const h = ov.heights;
    const k = iz * ov.cols + ix;
    return (h[k] * (1 - tx) + h[k + 1] * tx) * (1 - tz) + (h[k + ov.cols] * (1 - tx) + h[k + ov.cols + 1] * tx) * tz;
  }

  /** 在海上（遠景地形的分類；岸邊不一定準） */
  isSea(x, z) {
    const { cols, rows, x0, z0, cell, classes } = this.ov;
    const gx = Math.min(cols - 2, Math.max(0, Math.floor((x - x0) / cell)));
    const gz = Math.min(rows - 2, Math.max(0, Math.floor((z - z0) / cell)));
    const k = gz * cols + gx;
    return [k, k + 1, k + cols, k + cols + 1].every((q) => classes[q] === 1);
  }

  /** [水面] 這一點在哪一格（還沒載入回傳 null） */
  tileAt(x, z) {
    const t = this.tiles.get(tileKey(Math.floor(x / this.size), Math.floor(z / this.size)));
    return t?.heights ? t : null;
  }

  /** 信義區外面的這一點是水（海、河、湖）。還沒載入的格子不知道，回傳 false */
  wetAt(x, z) {
    if (this.inCore(x, z)) return false;
    const { size } = this;
    const i = Math.floor(x / size);
    const j = Math.floor(z / size);
    const t = this.tiles.get(tileKey(i, j));
    if (!t?.heights) return !this.available.has(tileKey(i, j)); // 沒有檔案的格子整格都是海
    if (this.terrainAt(x, z) < SEA_LEVEL + 0.6) return true;
    if (!t.wet) return false;
    const n = Math.round(Math.sqrt(t.wet.length));
    return t.wet[Math.floor(((z - j * size) / size) * n) * n + Math.floor(((x - i * size) / size) * n)] === 1;
  }

  /** [傳送陣] (x, z) 附近的地形、建築的牆、街道都放好了，可以找地方站了 */
  settledAt(x, z, margin = 90) {
    const { size, streets } = this;
    for (let i = Math.floor((x - margin) / size); i <= Math.floor((x + margin) / size); i++) {
      for (let j = Math.floor((z - margin) / size); j <= Math.floor((z + margin) / size); j++) {
        const key = tileKey(i, j);
        if (!this.available.has(key)) continue; // 海，或整格在信義區裡面
        const t = this.tiles.get(key);
        if (t?.state === 'failed') continue;
        if (t?.state !== 'ready' || !t.boxes || this.boxQueue.some((job) => job.t === t)) return false;
        const street = streets?.tiles.get(key)?.state;
        if (streets && street !== 'ready' && street !== 'failed') return false;
      }
    }
    return true;
  }

  /** 某一點有沒有載入細節（給除錯、測試用） */
  isLoadedAt(x, z) {
    return this.tiles.get(tileKey(Math.floor(x / this.size), Math.floor(z / this.size)))?.state === 'ready';
  }
}

function smooth(t) {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}

function rectDistance(x0, z0, size, x, z) {
  return Math.hypot(Math.max(x0 - x, 0, x - (x0 + size)), Math.max(z0 - z, 0, z - (z0 + size)));
}

