// [北台灣] 信義區外面的房子也可以走進去：每一棟的大門開在哪裡由背景執行緒算好（doorBuild.js），
// 這裡做成和信義區一樣的「門」放進同一份索引（world.doorIndex）：走到門口按 E、買東西、買房子、搶劫…都是同一套程式。
// 門的模型只畫玩家附近的，一種模型一次畫完（InstancedMesh）。
import { Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4, MeshStandardMaterial, PlaneGeometry, Quaternion, Vector3 } from 'three';
import { homePrice, placeAddress, placeName } from '../../game/Places.js';
import { doorModel, LEAF_COLORS, signColor } from '../xinyi/Doors.js';
import { STEP_OUT } from '../xinyi/doorSpot.js';
import { DOOR_STRIDE } from './doorBuild.js';

const SHOW = { high: 230, low: 120 }; // 離鏡頭這麼近（公尺）的門才畫
const MOVE = 30; // 鏡頭動了這麼遠（公尺）才重新排一次
const MOST = 1400; // 每一種最多畫幾扇
const BATCH = 60; // 一次做幾扇門（分好幾格畫面做，不會卡）
const SAME = 3; // 買下來的房子：新版地圖的門離存檔裡的門這麼近（公尺）就是同一扇
const UP = new Vector3(0, 1, 0);
const _matrix = new Matrix4();
const _position = new Vector3();
const _rotation = new Quaternion();
const _scale = new Vector3();
const _color = new Color();

/** 信義區外面的一扇門：欄位和信義區的門（xinyi/Doors.js）一樣；路名要等導航的路網下載好才查得到，用到才查 */
export class RegionDoor {
  constructor(d, roadAt = null) {
    this.id = d.id;
    this.region = true;
    this.building = null;
    this.use = d.use;
    this.label = d.label ?? ''; // 地圖上的名字（醫院、學校、公家機關…）
    this.area = d.area;
    this.levels = d.levels;
    this.height = d.height;
    this.arcade = false;
    this.price = d.use === 'home' ? homePrice(d.area, d.levels) : 0;
    this.move(d);
    // 列印、存檔時不要帶到
    Object.defineProperties(this, { _roadAt: { value: roadAt, writable: true }, _road: { value: d.road ?? null, writable: true } });
  }

  /** 位置：x, y, z 門口（貼著牆）、nx, nz 朝外、ax, az 門外站的地方 */
  move({ x, y, z, nx, nz, width }) {
    Object.assign(this, { x, y, z, nx, nz, tx: nz, tz: -nx, ax: x + nx * STEP_OUT, az: z + nz * STEP_OUT, width });
  }

  get road() {
    if (this._road === null) {
      const found = this._roadAt?.(this.ax, this.az);
      if (found === undefined) return ''; // 路網還沒下載好
      this._road = found ?? '';
    }
    return this._road;
  }

  get name() {
    return placeName({ id: this.id, name: this.label, poi: this.label, h: this.height }, this.use, this.road);
  }

  get address() {
    return placeAddress({ id: this.id }, this.road);
  }
}

export class RegionDoors {
  /** uses：manifest 的 uses（種類的編號 → 名字） */
  constructor(region, { uses, quality }) {
    this.region = region;
    this.index = region.world.doorIndex;
    this.uses = uses;
    this.reach = SHOW[quality] ?? SHOW.high;
    this.count = 0;
    /** 查路名：(x, z) → 名字、null（沒有名字）、undefined（還不知道）。導航（Navigation.js）會設定 */
    this.roadAt = null;
    this._find = (x, z) => this.roadAt?.(x, z);
    this.kept = new Set(); // 玩家買下來的房子：走遠了也留著
    this._at = { x: Infinity, z: Infinity };
    this._dirty = false;
    this._build(region.world.doorSigns);
  }

  /** 買下來的房子：存檔裡的資料（farHomes.js）→ 門。那裡的地圖可能還沒載入 */
  restore(id, record) {
    const door = this.index.byId.get(id) ?? new RegionDoor({ id, ...record }, this._find);
    if (!this.index.byId.has(id)) this.index.add([door]);
    this.kept.add(door);
    return door;
  }

  /** 載入好的門（kind 有給：只要這一種） */
  *loaded(kind = null) {
    for (const t of this.region.streets?.tiles.values() ?? []) {
      for (const door of t.doors ?? []) if (!kind || door.use === kind) yield door;
    }
  }

  // ---------------------------------------------------------------------------
  // 跟著街道的格子載入、拆掉（RegionStreets.listen）
  *add(t) {
    const d = t.data.doors;
    t.doors = [];
    if (!d) return;
    const labels = new Map(d.names);
    let batch = [];
    for (let k = 0; k < d.count; k++) {
      const m = k * DOOR_STRIDE;
      const id = d.ids[k];
      const place = { x: d.num[m] + t.ox, y: d.num[m + 1], z: d.num[m + 2] + t.oz, nx: d.num[m + 3], nz: d.num[m + 4], width: d.num[m + 5] };
      const old = this.index.byId.get(id) ?? this._bought(place);
      if (old) {
        // 玩家買的房子：同一扇門，位置以現在的地圖為準
        this.index.remove([old]);
        old.move(place);
        this.index.add([old]);
        continue;
      }
      const door = new RegionDoor({ id, use: this.uses[d.use[k]], label: labels.get(k), area: d.num[m + 6], height: d.num[m + 7], levels: d.num[m + 8], ...place }, this._find);
      batch.push(door);
      if (batch.length < BATCH) continue;
      this._keep(t, batch);
      batch = [];
      yield;
    }
    this._keep(t, batch);
    t.data.doors = null;
  }

  _bought({ x, z }) {
    for (const door of this.kept) if (Math.hypot(door.x - x, door.z - z) < SAME) return door;
    return null;
  }

  _keep(t, batch) {
    this.index.add(batch);
    t.doors.push(...batch);
    this.count += batch.length;
    this._dirty = true;
  }

  remove(t) {
    if (!t.doors) return;
    this.index.remove(t.doors.filter((door) => !this.kept.has(door)));
    this.count -= t.doors.length;
    t.doors = null;
    this._dirty = true;
  }

  // ---------------------------------------------------------------------------
  // 畫出來
  _build(signs) {
    const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.2 });
    // 門板、招牌的盒子（模型上 uv.x = 1 的地方）才乘上每一扇自己的顏色；門框、玻璃、把手都一樣
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <color_vertex>',
        `vColor = vec4( 1.0 );
	vColor.rgb *= color;
	#ifdef USE_INSTANCING_COLOR
		vColor.rgb *= mix( vec3( 1.0 ), instanceColor.rgb, uv.x );
	#endif`,
      );
    };
    material.customProgramCacheKey = () => 'region-door';
    this.kinds = {};
    let slots = 0;
    for (const type of ['home', 'shop', 'big']) {
      const model = doorModel(type);
      const mesh = new InstancedMesh(model.geometry, material, MOST);
      mesh.setColorAt(0, _color.set('#ffffff'));
      mesh.instanceColor.setUsage(DynamicDrawUsage);
      this._setup(mesh, `RegionDoors-${type}`);
      this.kinds[type] = { mesh, model, n: 0 };
      if (model.sign) slots += MOST;
    }
    // 招牌：每一面貼圖上不同的一格
    this.cells = signs.cells;
    const face = new PlaneGeometry(1, 1);
    this.rects = new InstancedBufferAttribute(new Float32Array(slots * 4), 4).setUsage(DynamicDrawUsage);
    face.setAttribute('signRect', this.rects);
    const print = signs.material.clone();
    print.clippingPlanes = null; // 信義區的只畫在信義區裡面
    print.onBeforeCompile = (shader) => {
      shader.vertexShader = `attribute vec4 signRect;\n${shader.vertexShader}`.replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
	vMapUv = mix( signRect.xy, signRect.zw, uv );
	vEmissiveMapUv = vMapUv;`,
      );
    };
    print.customProgramCacheKey = () => 'region-sign';
    this.region.world.windowMaterials.push(print); // 晚上招牌會亮（日夜系統一起調）
    this.signs = new InstancedMesh(face, print, slots);
    this._setup(this.signs, 'RegionDoorSigns');
  }

  _setup(mesh, name) {
    mesh.name = name;
    mesh.count = 0;
    mesh.frustumCulled = false; // 門分布在玩家四周
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.region.group.add(mesh);
  }

  /** 每格畫面：鏡頭走遠了、有新的門，才重新排要畫哪些 */
  update(x, z) {
    if (!this._dirty && Math.hypot(x - this._at.x, z - this._at.z) < MOVE) return;
    this._dirty = false;
    this._at.x = x;
    this._at.z = z;
    const { index, kinds, reach } = this;
    for (const kind of Object.values(kinds)) kind.n = 0;
    let faces = 0;
    const size = index.cellSize;
    for (let ix = Math.floor((x - reach) / size); ix <= Math.floor((x + reach) / size); ix++) {
      for (let iz = Math.floor((z - reach) / size); iz <= Math.floor((z + reach) / size); iz++) {
        for (const door of index.cells.get(index._key(ix, iz)) ?? []) {
          if (!door.region || Math.hypot(door.x - x, door.z - z) > reach) continue;
          const home = door.use === 'home';
          const kind = kinds[home ? 'home' : door.width > 2.25 ? 'big' : 'shop'];
          if (kind.n >= MOST) continue;
          const stretch = door.width / kind.model.width;
          _rotation.setFromAxisAngle(UP, Math.atan2(door.nx, door.nz));
          kind.mesh.setMatrixAt(kind.n, _matrix.compose(_position.set(door.x, door.y, door.z), _rotation, _scale.set(stretch, 1, 1)));
          const [r, g, b] = home ? LEAF_COLORS[door.id % LEAF_COLORS.length] : signColor(door.use);
          kind.mesh.setColorAt(kind.n, _color.setRGB(r, g, b));
          kind.n++;
          const { sign } = kind.model;
          const cell = this.cells[door.use];
          if (!sign || !cell) continue;
          _position.set(door.x + door.nx * sign.offset, door.y + sign.y + sign.height / 2, door.z + door.nz * sign.offset);
          this.signs.setMatrixAt(faces, _matrix.compose(_position, _rotation, _scale.set(sign.width * stretch, sign.height, 1)));
          this.rects.setXYZW(faces, cell.u0, cell.v0, cell.u1, cell.v1);
          faces++;
        }
      }
    }
    for (const { mesh, n } of Object.values(kinds)) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor.needsUpdate = true;
    }
    this.signs.count = faces;
    this.signs.instanceMatrix.needsUpdate = true;
    this.rects.needsUpdate = true;
  }
}
