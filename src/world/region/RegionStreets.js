import { Group, InstancedMesh, Matrix4, Mesh, Quaternion, Vector3 } from 'three';
import { createRoadMaterials } from '../xinyi/OsmRoads.js';
import { createLampGeometry, createLampMaterials, createWallLampGeometry } from '../props/StreetLights.js';
import { foliageColor, getShared } from '../props/Trees.js';
import { createRandom } from '../../utils/random.js';
import { geometryOf } from './regionGeometry.js';

/**
 * [北台灣街道] 玩家附近的格子換成和信義區一樣細緻的街道：路面、路口、人行道、斑馬線、停車格、路燈、行道樹。
 * 形狀由第二個背景執行緒（streetWorker.js）算好，這裡分好幾格畫面慢慢放進場景；放好之後才把原本簡單的路面藏起來。
 * 走遠了拆掉，換回簡單的路面。
 *
 * 其他系統（NPC 的車道、紅綠燈、行人、停車格、路燈的光）用 listen({ add(tile), remove(tile) }) 跟著載入、拆掉。
 * tile：{ i, j, ox, oz（格子左上角）, data（背景執行緒算好的陣列，座標都是相對於左上角） }
 */
const LOAD = { high: 520, low: 300 }; // 離鏡頭這麼近（公尺）的格子換成細緻的街道
const KEEP = 380; // 再遠這麼多才拆掉
const MAX_HEIGHT = 320; // 飛得比這個高就不用載入新的
const BUDGET = 3; // 每格畫面最多花幾毫秒組裝
const UPLOAD = 700000; // 每格畫面最多放多少資料（位元組）進場景（上傳到顯示卡會花時間）
const MAX_PENDING = 2;
const WALL_NEAR = 80; // 旁邊格子的牆看多遠（公尺）
const PROP_BLOCK = 500; // 路燈、樹幾公尺分一區（沒看到的區不畫）
const PROP_FAR = { trees: 750, lamps: 650 }; // 離鏡頭多遠就不畫
const LAYERS = ['asphalt', 'marks', 'walks', 'paths', 'lawns', 'paved', 'plain', 'waters'];

const UP = new Vector3(0, 1, 0);
const _position = new Vector3();
const _rotation = new Quaternion();
const _scale = new Vector3();
const _matrix = new Matrix4();

const tileKey = (i, j) => (i + 500) * 1000 + (j + 500);

export class RegionStreets {
  constructor(region, init, { file, quality }) {
    this.region = region;
    this.world = region.world;
    this.size = region.size;
    this.radius = LOAD[quality] ?? LOAD.high;
    this.tiles = new Map(); // key → { i, j, key, state, ox, oz, data, group, boxes, … }
    this.listeners = [];
    this.waiting = []; // 算好、等著組裝的格子
    this.job = null; // 正在組裝的格子
    this.pending = 0;
    this.stats = { ready: 0, failed: 0 };
    this._tick = 0;

    const world = this.world;
    // 自己的一份材質：信義區的材質有「只畫在信義區裡面」的裁切面，不能共用
    this.materials = createRoadMaterials(world.textures);
    const wet = { asphalt: [0.28, 0.6], walks: [0.42, 0.72], paths: [0.42, 0.72], paved: [0.3, 0.62], marks: [0.35, 0.8] };
    for (const [layer, [wetRoughness, wetShade]] of Object.entries(wet)) world.wetSurfaces.push({ material: this.materials[layer], wetRoughness, wetShade });
    world.windowMaterials.push(this.materials.marks); // 晚上標線有反光漆的感覺
    const lamps = createLampMaterials();
    this.lampBody = lamps.bodyMaterial;
    this.lampHead = lamps.headMaterial;
    this.poleModel = createLampGeometry();
    this.wallModel = createWallLampGeometry();
    const trees = getShared();
    this.trunkMaterial = trees.trunkMaterial.clone();
    this.trunkMaterial.clippingPlanes = null;
    this.leafMaterial = trees.foliageMaterial.clone();
    this.leafMaterial.clippingPlanes = null;

    this.worker = new Worker(new URL('./streetWorker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (event) => this._onMessage(event.data);
    this.worker.onerror = (event) => console.warn('[北台灣街道] 背景執行緒錯誤', event.message);
    const available = [];
    for (let k = 0; k < region.m.tiles.length; k += 2) available.push(`${region.m.tiles[k]},${region.m.tiles[k + 1]}`);
    this.worker.postMessage({ ...init, type: 'init', street: file, available, signals: world.config.traffic.signals });
    world.collision.addSurface((x, z, maxTop) => this.surfaceAt(x, z, maxTop));
  }

  /** 跟著街道載入、拆掉：add(tile) 可以是 generator（工作多的話分好幾次做），remove(tile) */
  listen(listener) {
    this.listeners.push(listener);
    for (const t of this.tiles.values()) {
      if (t.state !== 'ready') continue;
      const work = listener.add(t);
      if (work?.next) while (!work.next().done);
    }
  }

  // ---------------------------------------------------------------------------
  // 每一格畫面
  update(x, y, z) {
    const lamp = this.world.lampMaterial;
    if (lamp) this.lampHead.emissiveIntensity = lamp.emissiveIntensity;
    this._work();
    if (this._tick-- > 0) return;
    this._tick = 6;
    const size = this.size;
    const R = this.radius;
    const near = (i, j) => Math.hypot(Math.max(i * size - x, 0, x - (i + 1) * size), Math.max(j * size - z, 0, z - (j + 1) * size));
    for (const t of this.tiles.values()) {
      const d = near(t.i, t.j);
      if (d > R + KEEP) this._unload(t);
      else if (t.blocks) {
        for (const b of t.blocks) b.object.visible = Math.hypot(Math.max(b.x0 - x, 0, x - b.x1), Math.max(b.z0 - z, 0, z - b.z1)) < b.far;
      }
    }
    if (this.pending >= MAX_PENDING || this.waiting.length > 1 || y - this.region.heightAt(x, z) > MAX_HEIGHT) return;
    let best = null;
    let bestD = R;
    for (let i = Math.floor((x - R) / size); i <= Math.floor((x + R) / size); i++) {
      for (let j = Math.floor((z - R) / size); j <= Math.floor((z + R) / size); j++) {
        const key = tileKey(i, j);
        if (this.tiles.has(key) || this.region.tiles.get(key)?.state !== 'ready') continue; // 先有地形和建築
        const d = near(i, j);
        if (d < bestD || (d === bestD && !best)) {
          best = { i, j, key };
          bestD = d;
        }
      }
    }
    if (!best) return;
    this.tiles.set(best.key, { ...best, state: 'loading', ox: best.i * size, oz: best.j * size });
    this.pending++;
    const walls = this._walls(best.i, best.j);
    this.worker.postMessage({ type: 'load', i: best.i, j: best.j, walls }, [walls.buffer]);
  }

  /** 這一格和旁邊一點點的牆（房子、護欄、橋墩；每個方塊 7 個數字，格子座標）：NPC 的車道要避開 */
  _walls(i, j) {
    const { size } = this;
    const parts = [];
    let total = 0;
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        const t = this.region.tiles.get(tileKey(i + di, j + dj));
        if (t?.state !== 'ready') continue;
        const c = t.colliders;
        const near = [];
        for (let k = 0; k < c.length; k += 7) {
          if (c[k + 3] < 0) continue; // 隧道的天花板
          const x = c[k] + di * size;
          const z = c[k + 1] + dj * size;
          if (x > -WALL_NEAR && x < size + WALL_NEAR && z > -WALL_NEAR && z < size + WALL_NEAR) near.push(k);
        }
        parts.push({ c, near, x: di * size, z: dj * size });
        total += near.length;
      }
    }
    const out = new Float32Array(total * 7);
    let o = 0;
    for (const { c, near, x, z } of parts) {
      for (const k of near) {
        out[o++] = c[k] + x;
        out[o++] = c[k + 1] + z;
        for (let q = 2; q < 7; q++) out[o++] = c[k + q];
      }
    }
    return out;
  }

  _onMessage(msg) {
    this.pending--;
    const t = this.tiles.get(tileKey(msg.i, msg.j));
    if (!t || t.state !== 'loading') return; // 等的時候已經走遠了
    if (msg.type === 'error') {
      t.state = 'failed';
      this.stats.failed++;
      console.warn(`[北台灣街道] 第 ${msg.i},${msg.j} 格做不出來：`, msg.error);
      return;
    }
    t.state = 'waiting';
    t.data = msg;
    this.waiting.push(t);
  }

  /** 組裝：每格畫面只做一點點，不會卡住 */
  _work() {
    const until = performance.now() + BUDGET;
    while (performance.now() < until) {
      if (!this.job) {
        const t = this.waiting.shift();
        if (!t) return;
        if (t.state !== 'waiting') continue;
        t.state = 'building';
        this.job = { t, steps: this._assemble(t) };
      }
      const { value, done } = this.job.steps.next();
      if (done) this.job = null;
      else if (value === 'frame') return; // 這格畫面已經放了很多資料
    }
  }

  *_assemble(t) {
    const { data } = t;
    const group = new Group();
    group.name = `Streets ${t.i},${t.j}`;
    group.position.set(t.ox, 0, t.oz);
    group.updateMatrix();
    group.matrixAutoUpdate = false;
    t.group = group;
    t.blocks = [];
    t.boxes = [];
    this.region.group.add(group);

    // 路面、標線、人行道…
    let bytes = 0;
    for (const layer of LAYERS) {
      for (const g of data.meshes[layer] ?? []) {
        bytes += g.position.byteLength + g.normal.byteLength + g.uv.byteLength + (g.color?.byteLength ?? 0) + g.index.byteLength;
        const mesh = new Mesh(geometryOf(g), this.materials[layer]);
        mesh.name = `Street-${layer}`;
        mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        group.add(mesh);
        if (bytes > UPLOAD) {
          bytes = 0;
          yield 'frame';
        } else yield;
      }
    }
    data.meshes = null;

    // 路燈、行道樹（一區一區）
    const rand = createRandom((((t.i * 7919) ^ (t.j * 104729)) >>> 0) + 77);
    for (const [block, list] of splitBlocks(data.trees, 5)) {
      this._addTrees(t, block, list, rand);
      yield;
    }
    for (const [block, list] of splitBlocks(data.lamps, 5)) {
      this._addLamps(t, block, list);
      yield;
    }

    // NPC 的車道、紅綠燈、行人、停車格…
    for (const listener of this.listeners) {
      const work = listener.add(t);
      if (work?.next) yield* work;
      yield;
    }
    t.state = 'ready';
    this.stats.ready++;
    this._showFlat(t, false);
  }

  _addTrees(t, block, list, rand) {
    const { trunk, foliage } = getShared();
    const n = list.length / 5;
    const trunks = new InstancedMesh(trunk, this.trunkMaterial, n);
    const crowns = new InstancedMesh(foliage.broadleaf, this.leafMaterial, n);
    for (let k = 0; k < n; k++) {
      const [x, y, z, rotation, scale] = list.slice(k * 5, k * 5 + 5);
      _matrix.compose(_position.set(x, y, z), _rotation.setFromAxisAngle(UP, rotation), _scale.setScalar(scale));
      trunks.setMatrixAt(k, _matrix);
      crowns.setMatrixAt(k, _matrix);
      crowns.setColorAt(k, foliageColor('broadleaf', rand));
      const r = 0.3 * scale;
      t.boxes.push(this.world.collision.addBox(t.ox + x - r, y, t.oz + z - r, t.ox + x + r, y + 2.6 * scale, t.oz + z + r, 'tree'));
    }
    this._addBlock(t, block, [trunks, crowns], 'StreetTrees', PROP_FAR.trees, true);
  }

  _addLamps(t, block, list) {
    for (const wall of [false, true]) {
      const rows = [];
      for (let k = 0; k < list.length; k += 5) if ((list[k + 4] === 2) === wall) rows.push(k);
      if (!rows.length) continue;
      const model = wall ? this.wallModel : this.poleModel;
      const bodies = new InstancedMesh(model.body, this.lampBody, rows.length);
      const heads = new InstancedMesh(model.head, this.lampHead, rows.length);
      rows.forEach((k, q) => {
        const x = list[k];
        const y = list[k + 1];
        const z = list[k + 2];
        _matrix.compose(_position.set(x, y, z), _rotation.setFromAxisAngle(UP, list[k + 3]), _scale.setScalar(1));
        bodies.setMatrixAt(q, _matrix);
        heads.setMatrixAt(q, _matrix);
        if (!wall) t.boxes.push(this.world.collision.addBox(t.ox + x - 0.18, y, t.oz + z - 0.18, t.ox + x + 0.18, y + 6.5, t.oz + z + 0.18, 'streetLight'));
      });
      this._addBlock(t, block, [bodies, heads], 'StreetLamps', PROP_FAR.lamps, !wall);
    }
  }

  _addBlock(t, [bx, bz], meshes, name, far, castShadow) {
    for (const mesh of meshes) {
      mesh.name = name;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.computeBoundingSphere();
      t.group.add(mesh);
      const x0 = t.ox + bx * PROP_BLOCK;
      const z0 = t.oz + bz * PROP_BLOCK;
      t.blocks.push({ object: mesh, x0, z0, x1: x0 + PROP_BLOCK, z1: z0 + PROP_BLOCK, far });
    }
  }

  // ---------------------------------------------------------------------------
  /** 原本簡單的路面：細緻的街道放好了就藏起來 */
  _showFlat(t, on) {
    for (const mesh of this.region.tiles.get(t.key)?.flat ?? []) mesh.visible = on;
  }

  /** RegionWorld：這一格的地形、建築載入好了 */
  baseReady(base) {
    const t = this.tiles.get(tileKey(base.i, base.j));
    if (t?.state === 'ready') this._showFlat(t, false);
  }

  /** RegionWorld：這一格拆掉了 */
  baseGone(base) {
    const t = this.tiles.get(tileKey(base.i, base.j));
    if (t) this._unload(t);
  }

  _unload(t) {
    this.tiles.delete(t.key);
    if (this.job?.t === t) this.job = null;
    const added = t.state === 'ready' || t.state === 'building';
    if (t.state === 'ready') this.stats.ready--;
    t.state = 'gone';
    if (!added) return;
    for (const listener of this.listeners) listener.remove(t); // 只組裝到一半的也會叫到：沒加過的自己跳過
    this.world.collision.removeBoxes(t.boxes);
    this.region.group.remove(t.group);
    for (const o of t.group.children) {
      if (o.isInstancedMesh) o.dispose(); // 模型是共用的
      else o.geometry.dispose();
    }
    this._showFlat(t, true);
    t.data = null;
  }

  // ---------------------------------------------------------------------------
  // 人行道、分隔島（可以站上去的平台）
  /** (x, z) 這一點的人行道比地面高多少；不在人行道上回傳 -1 */
  topOffset(x, z) {
    if (this.region.tunnels.openAt(x, z)) return -1; // 隧道的引道：地面挖開了
    const size = this.size;
    const pad = 80; // 一條路歸「中點所在的那一格」，會伸到隔壁一點點
    let best = -1;
    for (let i = Math.floor((x - pad) / size); i <= Math.floor((x + pad) / size); i++) {
      for (let j = Math.floor((z - pad) / size); j <= Math.floor((z + pad) / size); j++) {
        const t = this.tiles.get(tileKey(i, j));
        if (!t?.data || t.state === 'waiting') continue;
        const top = lookup(t.data.surface, x - t.ox, z - t.oz);
        if (top > best) best = top;
      }
    }
    return best;
  }

  /** 給碰撞系統用：不高於 maxTop 的人行道頂面高度；沒有就回傳 -Infinity */
  surfaceAt(x, z, maxTop) {
    if (!this.tiles.size) return -Infinity;
    const offset = this.topOffset(x, z);
    if (offset < 0) return -Infinity;
    const y = this.region.heightAt(x, z) + offset;
    return y <= maxTop ? y : -Infinity;
  }
}

/** 一串 [x, y, z, …]（每筆 stride 個數字）依照位置分區：[[區, 陣列], …] */
function splitBlocks(array, stride) {
  const blocks = new Map();
  for (let k = 0; k < array.length; k += stride) {
    const bx = Math.floor(array[k] / PROP_BLOCK);
    const bz = Math.floor(array[k + 2] / PROP_BLOCK);
    const key = `${bx},${bz}`;
    let block = blocks.get(key);
    if (!block) blocks.set(key, (block = [[bx, bz], []]));
    for (let q = 0; q < stride; q++) block[1].push(array[k + q]);
  }
  return blocks.values();
}

/** 背景執行緒打包的平台（streetBuild.js 的 packSurface）：這一點最高的平台，沒有回傳 -1 */
function lookup(surface, x, z) {
  const { cell, pad, side, cellStart, items, start, points, tops } = surface;
  const gx = Math.floor((x + pad) / cell);
  const gz = Math.floor((z + pad) / cell);
  if (gx < 0 || gz < 0 || gx >= side || gz >= side) return -1;
  const c = gz * side + gx;
  let best = -1;
  for (let k = cellStart[c]; k < cellStart[c + 1]; k++) {
    const q = items[k];
    if (tops[q] > best && inside(points, start[q], start[q + 1], x, z)) best = tops[q];
  }
  return best;
}

/** 點在凸多邊形裡面：每一邊的外積同號（和 SurfaceGrid 一樣） */
function inside(p, from, to, x, z) {
  let sign = 0;
  for (let i = from; i < to; i++) {
    const j = i + 1 < to ? i + 1 : from;
    const ax = p[i * 2];
    const az = p[i * 2 + 1];
    const ex = p[j * 2] - ax;
    const ez = p[j * 2 + 1] - az;
    if (ex === 0 && ez === 0) continue;
    const c = ex * (z - az) - ez * (x - ax);
    if (c === 0) continue;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}
