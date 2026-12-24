import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Quaternion,
  RingGeometry,
  ShaderMaterial,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { applyPose, pose } from '../player/Poses.js';
import { clamp, smoothstep } from '../utils/math.js';
import '../ui/teleport.css';

/**
 * [傳送陣] 兌換碼 TELEPORT 的獎勵：無限次使用的傳送陣，在全螢幕地圖（M）點任何地方 →「傳送到這裡」。
 *
 * 動畫分三段（遊戲暫停時動畫也停住）：
 *   cast   腳下展開發光的陣法、光柱升起、光點往上繞，角色浮起來旋轉，最後拉長變成一道光
 *   warp   整個畫面變成往前飛的星光隧道；畫面全部蓋住的時候才搬移玩家
 *   arrive 目的地的陣法亮起來，角色從光柱裡慢慢出現，光圈往外擴散
 * [北台灣] 目的地還沒載入（信義區外面很遠的地方）：先搬過去，星光隧道多飛一下，等那裡的地形、建築、街道都放好了才找空地站。
 * 開車、坐車時：陣法畫在車子下面，人傳走，車子留在原地。
 * 被通緝、坐牢時也可以用：陣法還在展開（cast）時被警察抓到就失敗；從牢房傳走算逃獄（Jail.escape）。
 * 動畫中 Game._busy = true：角色不能動、按鍵不觸發、不會被車撞。
 */

export const TELEPORTER = '傳送陣'; // 存檔 items 裡的名稱

const CAST = 1.7;
const WARP = 1.0;
const SWAP = 0.4; // warp 開始後幾秒搬移玩家（畫面這時候全部蓋住了）
const ARRIVE = 1.5;
const RADIUS = 2.1; // 走路時陣法的半徑（公尺）
const PARTICLES = 170;
const SEARCH = 90; // 點在建築裡面時，往外找多遠的空地
const ROAD_SEARCH = 14; // 這麼近有路外的空地就不站在車道上
const WIDE_SEARCH = 900; // [北台灣] 點在河、湖、很大的廠房裡面：往外找多遠
const LOAD_WAIT = 25; // [北台灣] 目的地最多等幾秒載入
const LOAD_NOTE = 4; // 等這麼久就告訴玩家還在載入

const FLOAT_POSE = pose({ hipL: 0.12, hipR: -0.05, kneeL: -0.3, kneeR: -0.15, armL: 0.1, armR: 0.1, outL: 0.75, outR: 0.75, elbowL: 0.25, elbowR: 0.25, y: 0.92 });

const _up = new Vector3(0, 1, 0);
const _normal = new Vector3();
const _edge = new Vector3();
const _tilt = new Quaternion();

export class Teleporter {
  constructor(game) {
    this.game = game;
    this.phase = null; // null｜'cast'｜'warp'｜'arrive'
    this.timer = 0;
    this._fx = null; // 第一次傳送才建立
  }

  get active() {
    return this.phase !== null;
  }

  get owned() {
    return (this.game.life.data.items[TELEPORTER] ?? 0) > 0;
  }

  /** 現在能不能傳送：可以回傳 null，不行回傳原因 */
  blocked() {
    const { game } = this;
    if (!this.owned) return '你還沒有傳送陣';
    if (this.active || game._transition || game._wasted !== null) return '現在不能傳送';
    if (game.skydive?.active) return '跳傘中不能傳送';
    const jobs = game.jobs ?? null;
    if (jobs?.missions?.active || game.missions?.active) return '任務或打工中不能傳送，先完成或放棄';
    return game._teleportBlocked('傳送', { outlaw: true });
  }

  /** 開始傳送到 (x, z) 附近可以站的地方。gap：至少離多遠（傳到別的玩家旁邊時，不要疊在對方身上）。回傳有沒有開始 */
  start({ x, z, name = '', gap = 0 }) {
    const { game } = this;
    const no = (text) => {
      game.hud.showToast(text, 2600);
      return false;
    };
    const why = this.blocked();
    if (why) return no(why);
    if (game._busy) return false;
    const { region } = game.world;
    const far = Boolean(region?.ready) && !region.settledAt(x, z);
    if (far && region.isSea(x, z)) return no('那裡是海，換個位置試試');
    const spot = far ? { x, y: game.world.groundHeightAt(x, z), z } : this.findSpot(x, z, { gap });
    if (!spot) return no('那附近沒有可以站的地方，換個位置試試');

    this.target = { ...spot, name, far, gap };
    this.phase = 'cast';
    this.timer = 0;
    this._view = null;
    this._swapped = false;
    this._landed = false;
    this._wait = 0;
    this._escaped = false;
    this._scale = game.character.root.scale.clone();
    this._yaw = game.player.yaw;
    if (game.mode !== 'driving') {
      game.player.velocity.set(0, 0, 0);
      this._thirdPerson();
    }
    this._fx ??= createEffects();
    this._screen ??= createScreen();
    this._place();
    game.audio?.teleport?.('cast');
    return true;
  }

  /** 送醫、被逮捕這類事情打斷時：全部收起來 */
  cancel() {
    if (!this.active) return;
    this.phase = null;
    this._fx?.group.removeFromParent();
    if (this._screen) this._screen.canvas.hidden = true;
    const { game } = this;
    const { root } = game.character;
    root.scale.copy(this._scale);
    root.rotation.set(0, root.rotation.y, 0);
    if (this._view) {
      game.view = this._view;
      this._view = null;
      game._applyView();
    }
  }

  /** 每格畫面（遊戲進行中才會呼叫） */
  update(dt) {
    if (!this.active) return;
    const { game } = this;
    if (game._wasted !== null) return this.cancel();
    this.timer += dt;
    if (this.phase === 'cast') {
      if (game.mode === 'driving') this._place(); // 車子還在滑行：陣法跟著車子
      else game.player.yaw = this._yaw + 0.55 * smoothstep(0, CAST, this.timer);
      if (this.timer >= CAST) {
        this.phase = 'warp';
        this.timer -= CAST;
        game.audio?.teleport?.('warp');
      }
    }
    if (this.phase === 'warp') {
      if (!this._swapped && this.timer >= SWAP) this._swap();
      else if (this._swapped && !this._landed) this._hold(dt);
      if (this.timer >= WARP && this._landed) {
        this.phase = 'arrive';
        this.timer = 0;
        game.audio?.teleport?.('arrive');
        const { name } = this.target;
        if (this._escaped) game.hud.showToast('你逃獄了！警察正在追捕你，被抓回去要關更久', 4600); // [逃獄]
        else game.hud.showToast(name ? `傳送到了：${name}` : '傳送成功', 2600);
      }
    }
    if (this.phase === 'arrive') {
      game.player.yaw = this._yaw + 0.4 * (1 - smoothstep(0, ARRIVE, this.timer));
      if (this.timer >= ARRIVE) return this.cancel();
    }
    this._animate(dt);
    this._screen.draw(this._screenAmount(), dt);
  }

  /** 角色浮起來、旋轉、變成光（在 CharacterModel.update 之後呼叫） */
  poseCharacter() {
    const { game, timer: t } = this;
    if (!this.active || game.mode !== 'onFoot') return;
    const { root } = game.character;
    let lift = 0;
    let spin = 0;
    let melt = 0; // 0 正常～1 變成一道光
    if (this.phase === 'cast') {
      lift = 0.75 * smoothstep(0.35, CAST, t);
      spin = 7 * smoothstep(0.5, CAST, t) ** 2;
      melt = smoothstep(CAST - 0.32, CAST - 0.02, t);
    } else if (this.phase === 'warp') {
      melt = 1;
    } else {
      lift = 0.75 * (1 - smoothstep(0.35, 1.1, t));
      spin = -5 * (1 - smoothstep(0, 0.9, t)) ** 2;
      melt = 1 - smoothstep(0.05, 0.4, t);
    }
    root.position.y += lift;
    root.rotation.y += spin;
    const thin = Math.max(0.001, 1 - melt);
    root.scale.set(this._scale.x * thin, this._scale.y * (1 + melt * 1.6), this._scale.z * thin);
    if (melt >= 0.99) game.character.visible = false;
    const rig = game.boarding?.playerRig;
    if (rig && lift > 0.06) applyPose(rig, FLOAT_POSE);
  }

  /** 離 (x, z) 最近、站得下人的地方：先找不在車道上的，附近都是馬路才站在路上。search：往外找多遠、gap：至少離多遠（公尺） */
  findSpot(x, z, { search = SEARCH, gap = 0 } = {}) {
    const { motor, player, world } = this.game;
    const motorBounds = this.game._outdoor?.bounds ?? motor.bounds;
    const b = motorBounds ?? world.layout.bounds;
    x = clamp(x, b.minX + 2, b.maxX - 2);
    z = clamp(z, b.minZ + 2, b.maxZ - 2);
    // 在室內時 motor 用的是房間的碰撞：先借外面的來找，找完換回去
    const keep = { collision: motor.collision, bounds: motor.bounds, obstacles: motor.obstacles };
    const o = this.game._outdoor;
    const { region } = world;
    const onLane = region && !region.inCore(x, z) ? laneTest(this.game.roads, x, z) : null; // [北台灣] 信義區外面的馬路
    if (o) Object.assign(motor, { collision: o.collision, bounds: o.bounds, obstacles: o.obstacles });
    try {
      let onRoad = null;
      let tight = null; // 站得下，但是旁邊有柱子、牆
      for (let r = gap; r <= search; r += r < 20 ? 1 : r < SEARCH ? 2 : 10) {
        if ((onRoad || tight) && r > ROAD_SEARCH) break;
        const n = r === 0 ? 1 : Math.max(8, Math.ceil((r * Math.PI * 2) / (r <= SEARCH ? 2.2 : 10)));
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          const px = x + Math.cos(a) * r;
          const pz = z + Math.sin(a) * r;
          if (region?.wetAt(px, pz)) continue; // [北台灣] 海、河、湖
          const ground = world.groundHeightAt(px, pz);
          const y = world.collision.topAt(px, pz, ground + 0.6, ground);
          if (world.collision.solidAt(px, pz, y + 0.65, y + 1.5)) continue; // 在建築裡面：四面都是牆，傳進去就出不來
          if (world.region?.tunnels?.openAt(px, pz)) continue; // [北台灣隧道] 地下道的引道（車道）
          if (!motor.fits(px, y, pz, player.radius + 0.15, player.height)) continue;
          const spot = { x: px, y, z: pz };
          if (onLane ? onLane(px, pz) : world.roadArea && world.roadArea.depth(px, pz).depth > -0.4) {
            onRoad ??= spot;
            continue;
          }
          if (!motor.fits(px, y, pz, 1.3, player.height)) {
            tight ??= spot;
            continue;
          }
          return spot;
        }
      }
      return tight ?? onRoad;
    } finally {
      Object.assign(motor, keep);
    }
  }

  // ---------- 內部 ----------

  /** 動畫要看得到角色：第一人稱先換成第三人稱，結束後換回來 */
  _thirdPerson() {
    const { game } = this;
    if (game.view === 'third') return;
    this._view = game.view;
    game.view = 'third';
    game._applyView();
    game.player.pitch = -0.2;
  }

  /** 畫面全部蓋住了：真的搬過去 */
  _swap() {
    const { game, target } = this;
    this._swapped = true;
    this._fx.group.removeFromParent(); // 離開室內時房間會拆掉，先拿出來
    if (game.mode === 'driving') {
      this._yaw = game.vehicle.yaw;
      if (game.multiplayer?.riding) game.multiplayer._stopRide(); // [多人連線] 坐朋友的車：先下車
      game._leaveVehicle(); // 車子留在原地
    } else {
      this._yaw = game._worldYaw(this._yaw);
    }
    game._leaveInterior();
    this._thirdPerson();
    if (target.far) this._hold(0);
    else this._land();
    this._escaped = game.police?.jail.escape() ?? false; // [逃獄]
    game.save.markDirty();
  }

  /** [北台灣] 目的地還在載入：玩家先停在那裡的地面上（畫面全部蓋住了），放好了再找站的地方 */
  _hold(dt) {
    const { game, target } = this;
    const { region } = game.world;
    const before = this._wait;
    this._wait += dt;
    if (dt > 0 && (region.settledAt(target.x, target.z) || this._wait > LOAD_WAIT)) {
      const { gap } = target;
      const spot = this.findSpot(target.x, target.z, { gap }) ?? this.findSpot(target.x, target.z, { gap, search: WIDE_SEARCH });
      Object.assign(target, spot ?? { y: game.world.groundHeightAt(target.x, target.z) });
      return this._land();
    }
    if (before < LOAD_NOTE && this._wait >= LOAD_NOTE) game.hud.showToast('那裡的地圖還在載入，再等一下…', 4000);
    game._placePlayer({ x: target.x, y: game.world.groundHeightAt(target.x, target.z), z: target.z, yaw: this._yaw });
  }

  /** 在目的地站好 */
  _land() {
    const { game, target } = this;
    this._landed = true;
    this._yaw = this._clearYaw(target, this._yaw);
    game._placePlayer({ x: target.x, y: target.y, z: target.z, yaw: this._yaw });
    this._place();
  }

  /** 抵達時鏡頭要看得到角色：從原本的方向開始，找背後沒有牆、柱子擋住的方向 */
  _clearYaw(p, yaw) {
    const { collision } = this.game.world;
    const { distance, pivotHeight } = this.game.thirdPersonRig;
    let best = yaw;
    let bestFree = -1;
    for (let i = 0; i < 16; i++) {
      const turn = yaw + Math.ceil(i / 2) * (i % 2 ? 1 : -1) * (Math.PI / 8);
      let free = Infinity;
      // 抵達時鏡頭會慢慢轉 0.4 弧度：轉過的範圍都要看得到
      for (let d = -0.12; d <= 0.53; d += 0.065) {
        free = Math.min(free, collision.raycast(p.x, p.y + pivotHeight, p.z, Math.sin(turn + d), 0.2, Math.cos(turn + d), distance + 0.6));
      }
      if (free > bestFree + 0.05) {
        best = turn;
        bestFree = free;
      }
      if (free >= distance + 0.5) break;
    }
    return best;
  }

  /** 陣法放在玩家（或車子）腳下，斜坡上跟著地面傾斜 */
  _place() {
    const { game } = this;
    const { group, floor } = this._fx;
    const driving = game.mode === 'driving';
    const p = driving ? game.vehicle.position : game.player.position;
    const parent = game.interiors.active ? game.interiors.scene : game.scene;
    if (group.parent !== parent) parent.add(group);
    this._size = driving ? Math.max(1.6, (game.vehicle.spec.length ?? 4.5) * 0.36) : 1;
    group.position.set(p.x, p.y, p.z);
    _tilt.identity();
    let lift = game.interiors.active ? 0.05 : 0.13; // 柏油路面、標線比計算用的地面高一點
    if (!game.interiors.active) {
      const h = game.world.groundHeightAt;
      const at = (x, z) => h.call(game.world, x, z);
      const d = RADIUS * 0.8 * this._size;
      _normal.set(at(p.x - d, p.z) - at(p.x + d, p.z), d * 2, at(p.x, p.z - d) - at(p.x, p.z + d)).normalize();
      _tilt.setFromUnitVectors(_up, _normal);
      // 地面凹凸不平：抬高到整個陣法都露出來（最多 0.5 公尺，不然會像飄在空中）
      let bump = 0;
      for (let i = 0; i < 16; i++) {
        const r = RADIUS * this._size * (i % 2 ? 1 : 0.6);
        _edge.set(Math.cos((i / 16) * Math.PI * 2) * r, 0, Math.sin((i / 16) * Math.PI * 2) * r).applyQuaternion(_tilt);
        bump = Math.max(bump, at(p.x + _edge.x, p.z + _edge.z) - p.y - _edge.y);
      }
      const steep = Math.sqrt(1 - _normal.y ** 2) / _normal.y; // 陡坡畫出來的草地比計算用的高
      lift += Math.min(0.5, bump) + clamp(steep - 0.3, 0, 0.6);
    }
    floor.position.y = lift;
    floor.quaternion.copy(_tilt);
  }

  /** 陣法、光柱、光點、光圈 */
  _animate(dt) {
    const fx = this._fx;
    const t = this.timer;
    let open; // 陣法展開
    let glow; // 亮度
    let beam; // 光柱
    let speed;
    if (this.phase === 'cast') {
      open = smoothstep(0, 0.55, t);
      glow = smoothstep(0, 0.4, t);
      beam = smoothstep(0.4, CAST, t);
      speed = 0.6 + 5 * smoothstep(0.3, CAST, t) ** 2;
    } else if (this.phase === 'warp') {
      open = 1;
      glow = 1;
      beam = 1;
      speed = 5;
    } else {
      const out = 1 - smoothstep(0.55, ARRIVE, t);
      open = 1 + 0.12 * (1 - out);
      glow = out;
      beam = 1 - smoothstep(0.1, 0.95, t);
      speed = 0.6 + 4 * out;
    }
    const size = this._size;
    fx.outer.scale.setScalar(Math.max(0.001, open * size));
    fx.inner.scale.setScalar(Math.max(0.001, smoothstep(0.25, 1, open) * size));
    fx.outer.rotation.y += dt * speed * 0.7;
    fx.inner.rotation.y -= dt * speed;
    fx.outer.material.opacity = glow * 0.95;
    fx.inner.material.opacity = glow;
    fx.beam.scale.set(size * (0.55 + 0.45 * beam), 0.2 + 0.8 * beam, size * (0.55 + 0.45 * beam));
    fx.beam.material.uniforms.opacity.value = beam * (this.game.interiors.active ? 0.45 : 1); // 室內很亮，光柱淡一點才看得到角色
    fx.beam.material.uniforms.time.value += dt;

    // 光圈：開始時一圈往內收，抵達時兩圈往外擴散
    fx.waves.forEach((wave, i) => {
      const k = this.phase === 'arrive' ? clamp((t - i * 0.18) / 0.85, 0, 1) : this.phase === 'cast' ? 1 - clamp((t - i * 0.35) / 0.8, 0, 1) : 0;
      wave.visible = k > 0 && k < 1;
      wave.scale.setScalar((0.4 + k * (this.phase === 'arrive' ? 3 : 1.5)) * size);
      wave.material.opacity = (1 - k) * 0.8;
    });

    // 光點：一邊繞圈一邊往上
    const { points, seeds } = fx;
    const position = points.geometry.attributes.position;
    fx.time += dt * (0.5 + speed * 0.35);
    for (let i = 0; i < PARTICLES; i++) {
      const s = i * 3;
      const life = (fx.time * (0.25 + seeds[s] * 0.3) + seeds[s + 1]) % 1;
      const angle = seeds[s + 2] * Math.PI * 2 + fx.time * (1.2 + seeds[s]);
      const radius = RADIUS * size * (0.95 - 0.6 * life * beam) * (0.5 + seeds[s + 1] * 0.5);
      position.setXYZ(i, Math.cos(angle) * radius, life * 4.2, Math.sin(angle) * radius);
    }
    position.needsUpdate = true;
    points.material.opacity = glow;
  }

  /** 星光隧道蓋住畫面的程度 0～1 */
  _screenAmount() {
    const t = this.timer;
    if (this.phase === 'cast') return 0.35 * smoothstep(CAST - 0.35, CAST, t);
    if (this.phase === 'warp') return 0.35 + 0.65 * smoothstep(0, SWAP - 0.08, t);
    return 1 - smoothstep(0, 0.45, t);
  }
}

/** [北台灣] 信義區外面：回傳「(px, pz) 在不在車道上」（街道載入以後才有車道） */
function laneTest(roads, x, z, reach = SEARCH + 10) {
  const segs = [];
  for (const lane of roads?.lanesNear?.(x, z, reach) ?? []) {
    if (lane.ys || x < lane.minX - reach || x > lane.maxX + reach || z < lane.minZ - reach || z > lane.maxZ + reach) continue; // ys：高架的，不是地面的路
    const { x: X, z: Z, count } = lane.line;
    const half = lane.width / 2 + 0.4;
    for (let k = 0; k + 1 < count; k++) segs.push(X[k], Z[k], X[k + 1] - X[k], Z[k + 1] - Z[k], half);
  }
  return (px, pz) => {
    for (let k = 0; k < segs.length; k += 5) {
      const dx = segs[k + 2];
      const dz = segs[k + 3];
      const t = clamp(((px - segs[k]) * dx + (pz - segs[k + 1]) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      if (Math.hypot(px - segs[k] - dx * t, pz - segs[k + 1] - dz * t) < segs[k + 4]) return true;
    }
    return false;
  };
}

// ---------- 3D 特效 ----------

const ON_GROUND = { polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -60 }; // 貼著地面也不會被草地、路面蓋掉

function createEffects() {
  const group = new Group();
  group.name = 'Teleporter';
  const floor = new Group();
  group.add(floor);

  const plane = new PlaneGeometry(RADIUS * 2, RADIUS * 2).rotateX(-Math.PI / 2);
  const ringMesh = (texture, y) => {
    const material = new MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, fog: false, toneMapped: false, side: DoubleSide, ...ON_GROUND });
    const mesh = new Mesh(plane, material);
    mesh.position.y = y;
    mesh.renderOrder = 2;
    floor.add(mesh);
    return mesh;
  };
  const outer = ringMesh(drawOuter(), 0);
  const inner = ringMesh(drawInner(), 0.03);

  const waveGeometry = new RingGeometry(RADIUS * 0.94, RADIUS, 72).rotateX(-Math.PI / 2);
  const waves = [0, 1].map(() => {
    const mesh = new Mesh(waveGeometry, new MeshBasicMaterial({ color: '#8ff4ff', transparent: true, depthWrite: false, fog: false, toneMapped: false, side: DoubleSide, ...ON_GROUND }));
    mesh.position.y = 0.05;
    mesh.renderOrder = 2;
    floor.add(mesh);
    return mesh;
  });

  const beam = new Mesh(
    new CylinderGeometry(RADIUS * 0.8, RADIUS * 0.8, 14, 48, 1, true).translate(0, 7, 0),
    new ShaderMaterial({
      uniforms: { opacity: { value: 0 }, time: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float opacity;
        uniform float time;
        varying vec2 vUv;
        float line(float n, float speed, float seed) {
          float a = vUv.x * n;
          float id = floor(a);
          float r = fract(sin(id * 91.7 + seed) * 4375.5);
          float across = 1.0 - abs(fract(a) - 0.5) * 2.0;
          float along = fract(vUv.y * 1.6 - time * speed * (0.6 + r) + r);
          return across * across * pow(along, 5.0);
        }
        void main() {
          float fade = pow(1.0 - vUv.y, 1.7);
          float streaks = line(38.0, 1.1, 1.0) + line(23.0, 0.7, 5.0);
          vec3 color = mix(vec3(0.16, 0.75, 1.0), vec3(0.62, 0.38, 1.0), vUv.y * 1.6);
          gl_FragColor = vec4(color + streaks * 0.5, opacity * fade * (0.2 + streaks));
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      blending: AdditiveBlending,
    }),
  );
  beam.renderOrder = 3;
  group.add(beam);

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(PARTICLES * 3), 3));
  const points = new Points(
    geometry,
    new PointsMaterial({ map: drawSpark(), color: '#b8f6ff', size: 0.17, transparent: true, depthWrite: false, fog: false, toneMapped: false, blending: AdditiveBlending }),
  );
  points.renderOrder = 4;
  group.add(points);
  group.traverse((object) => (object.frustumCulled = false));
  const seeds = Float32Array.from({ length: PARTICLES * 3 }, () => Math.random());
  return { group, floor, outer, inner, waves, beam, points, seeds, time: 0 };
}

/** 畫一張正方形的發光圖案（中心是原點，半徑 1 = 圖的邊緣） */
function glowTexture(size, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.translate(size / 2, size / 2);
  ctx.scale(size / 2, size / 2);
  ctx.lineJoin = 'round';
  draw(ctx);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** 每條線畫兩次：寬的當光暈、細的當亮線 */
function stroke(ctx, path, width, color = '#2fc8ff', core = '#e6fdff') {
  ctx.beginPath();
  path();
  ctx.globalAlpha = 0.4;
  ctx.strokeStyle = color;
  ctx.lineWidth = width * 3.4;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = core;
  ctx.lineWidth = width;
  ctx.stroke();
}

/** 外圈：兩個圓、刻度、繞一圈的文字 */
function drawOuter() {
  return glowTexture(1024, (ctx) => {
    const fill = ctx.createRadialGradient(0, 0, 0.2, 0, 0, 0.96);
    fill.addColorStop(0, 'rgba(40, 150, 255, 0.05)');
    fill.addColorStop(0.75, 'rgba(60, 130, 255, 0.22)');
    fill.addColorStop(1, 'rgba(130, 80, 255, 0.3)');
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(0, 0, 0.95, 0, Math.PI * 2);
    ctx.fill();
    stroke(ctx, () => ctx.arc(0, 0, 0.95, 0, Math.PI * 2), 0.014);
    stroke(ctx, () => ctx.arc(0, 0, 0.75, 0, Math.PI * 2), 0.009);
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const r = i % 6 === 0 ? 0.88 : 0.915;
      stroke(ctx, () => {
        ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        ctx.lineTo(Math.cos(a) * 0.94, Math.sin(a) * 0.94);
      }, 0.005);
    }
    const text = [...'信義・台北・GO CITY・傳送・'.repeat(2)];
    ctx.font = '700 0.1px "Microsoft JhengHei", "PingFang TC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    text.forEach((char, i) => {
      ctx.save();
      ctx.rotate((i / text.length) * Math.PI * 2);
      ctx.translate(0, -0.815);
      // 字太小有些瀏覽器會畫不出來：放大座標再畫
      ctx.scale(0.001, 0.001);
      ctx.font = '700 92px "Microsoft JhengHei", "PingFang TC", sans-serif';
      ctx.fillStyle = '#d9fbff';
      ctx.fillText(char, 0, 0);
      ctx.restore();
    });
  });
}

/** 內圈：兩個交錯的方形、四個方向的箭頭、中間的定位標誌 */
function drawInner() {
  return glowTexture(512, (ctx) => {
    const violet = '#9a62ff';
    for (const turn of [0, Math.PI / 4]) {
      stroke(ctx, () => {
        for (let i = 0; i <= 4; i++) {
          const a = turn + (i / 4) * Math.PI * 2;
          ctx.lineTo(Math.cos(a) * 0.72, Math.sin(a) * 0.72);
        }
      }, 0.013, violet, '#f1e6ff');
    }
    stroke(ctx, () => ctx.arc(0, 0, 0.42, 0, Math.PI * 2), 0.012);
    for (let i = 0; i < 4; i++) {
      ctx.save();
      ctx.rotate((i / 4) * Math.PI * 2);
      ctx.fillStyle = '#c9f7ff';
      ctx.beginPath();
      ctx.moveTo(0, -0.62);
      ctx.lineTo(0.07, -0.47);
      ctx.lineTo(-0.07, -0.47);
      ctx.fill();
      ctx.restore();
    }
    stroke(ctx, () => {
      ctx.moveTo(0, 0.26);
      ctx.bezierCurveTo(-0.3, -0.06, -0.16, -0.27, 0, -0.27);
      ctx.bezierCurveTo(0.16, -0.27, 0.3, -0.06, 0, 0.26);
    }, 0.016);
    stroke(ctx, () => ctx.arc(0, -0.08, 0.065, 0, Math.PI * 2), 0.014);
  });
}

function drawSpark() {
  return glowTexture(64, (ctx) => {
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.3, 'rgba(170, 240, 255, 0.8)');
    g.addColorStop(1, 'rgba(80, 180, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(-1, -1, 2, 2);
  });
}

// ---------- 星光隧道（蓋住整個畫面的 2D 畫布） ----------

function createScreen() {
  const canvas = document.createElement('canvas');
  canvas.className = 'teleport-screen';
  canvas.hidden = true;
  canvas.setAttribute('aria-hidden', 'true');
  (document.getElementById('app') ?? document.body).appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; // 系統設定成減少動畫：只淡出淡入
  const stars = Array.from({ length: 230 }, () => ({ a: Math.random() * Math.PI * 2, d: Math.random(), hue: 188 + Math.random() * 85, w: 0.6 + Math.random() * 1.8 }));
  let time = 0;

  function draw(amount, dt) {
    canvas.hidden = amount <= 0.001;
    if (canvas.hidden) return;
    const w = Math.max(1, Math.round(window.innerWidth / 1.5)); // 不用全解析度，比較省
    const h = Math.max(1, Math.round(window.innerHeight / 1.5));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    time += dt;
    const cx = w / 2;
    const cy = h / 2;
    const far = Math.hypot(cx, cy);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);
    const back = ctx.createRadialGradient(cx, cy, 0, cx, cy, far);
    back.addColorStop(0, '#dffbff');
    back.addColorStop(0.1, '#58c8ff');
    back.addColorStop(0.38, '#2a3fb8');
    back.addColorStop(1, '#0b0726');
    ctx.globalAlpha = amount;
    ctx.fillStyle = back;
    ctx.fillRect(0, 0, w, h);
    if (calm) return;
    ctx.globalCompositeOperation = 'lighter';
    // 一圈一圈往外飛的光環
    for (let i = 0; i < 5; i++) {
      const k = (time * 0.9 + i / 5) % 1;
      ctx.globalAlpha = amount * 0.3 * Math.sin(k * Math.PI);
      ctx.strokeStyle = '#8f8bff';
      ctx.lineWidth = 2 + k * k * 26;
      ctx.beginPath();
      ctx.arc(cx, cy, k * k * far, 0, Math.PI * 2);
      ctx.stroke();
    }
    // 從中間往外飛的光線，越外面越長
    ctx.lineCap = 'round';
    for (const s of stars) {
      s.d += dt * (0.35 + s.d * 1.9);
      if (s.d > 1.15) {
        s.d = 0.02 + Math.random() * 0.08;
        s.a = Math.random() * Math.PI * 2;
      }
      const angle = s.a + time * 0.35;
      const from = s.d * s.d * far;
      const to = from + 5 + s.d * s.d * far * 0.32;
      ctx.globalAlpha = amount * Math.min(1, s.d * 2.2);
      ctx.strokeStyle = `hsl(${s.hue} 100% 80%)`;
      ctx.lineWidth = s.w * (0.5 + s.d * 1.6);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * from, cy + Math.sin(angle) * from);
      ctx.lineTo(cx + Math.cos(angle) * to, cy + Math.sin(angle) * to);
      ctx.stroke();
    }
  }
  return { canvas, draw };
}
