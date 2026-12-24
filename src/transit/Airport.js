import { MIN_JUMP_HEIGHT } from '../player/Skydive.js'; // [跳傘]
import {
  BoxGeometry,
  BufferGeometry,
  CanvasTexture,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  ShapeUtils,
  SphereGeometry,
  SRGBColorSpace,
  Vector2,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CabinScene } from './HijackScene.js'; // [劫機] 空服員讓開、開駕駛艙門的劇情

/**
 * [交通] 松山機場的外觀（地圖資料 map.aeroways：跑道、滑行道、停機坪、空橋、停機位）＋飛機。
 *
 * - 跑道：深色柏油、白色中心虛線、兩邊的邊線、跑道頭的斑馬線和跑道號碼（10／28）。
 * - 滑行道：柏油＋黃色中心線；停機坪：水泥地；機場範圍裡鋪草地。
 * - 停機位上停著飛機（虛構的「GO 航空」塗裝），飛機有碰撞，走不過去。
 * - 每隔一段時間有一架飛機在跑道上起飛或降落。
 * - 航廈可以走進去（Places 的 'airport'）：觀光飛行櫃台買票，坐在客艙裡從窗戶看台北（起飛 → 飛過台北 101 → 降落）。
 * 飛機的模型都是程式畫的原創造型（不是哪一家真實的航空公司或機型）。
 */

const LIFT = { grass: 0.07, apron: 0.09, taxiway: 0.11, runway: 0.12, paint: 0.14 }; // 比地圖的草地（0.03）高一點，不會閃
const PARKED_FAR = 1200; // [機場效能] 停著的飛機離鏡頭超過幾公尺就不畫
const CYCLE = 70; // 每隔幾秒一架起飛或降落
const TOUR_FARE = 1200; // 觀光飛行的票價
const TOUR_SPEED = 95; // 空中的速度（公尺／秒，比真的快一點，免得飛太久）
export const LIVERIES = [
  { body: '#f4f6f8', stripe: '#1f6fd1', tail: '#1f6fd1' },
  { body: '#f4f6f8', stripe: '#d6283a', tail: '#d6283a' },
  { body: '#f4f6f8', stripe: '#2f9e6a', tail: '#2f9e6a' },
  { body: '#eef1f4', stripe: '#f2a93b', tail: '#30343a' },
];

export class Airport {
  constructor(game) {
    this.game = game;
    const map = game.world.map;
    this.data = map?.aeroways ?? null;
    this.group = new Group();
    this.group.name = 'Airport';
    this.parked = [];
    this.slots = []; // [飛機] 可以開的飛機 { object, boxes }（PlanePilot）
    this.runway = null;
    this.time = 0;
    this.flight = null;
    this.flights = 0;
    if (!this.data || this.data.lines.length === 0) return;
    this._build();
    game.scene.add(this.group);
  }

  get available() {
    return Boolean(this.runway);
  }

  _build() {
    const world = this.game.world;
    const h = (x, z) => world.groundHeightAt(x, z);
    const geo = { grass: new Builder(), apron: new Builder(), taxiway: new Builder(), runway: new Builder(), white: new Builder(), yellow: new Builder(), bridge: new Builder() };

    for (const ring of this.data.boundary) geo.grass.polygon(ring, h, LIFT.grass);
    for (const area of this.data.areas) geo.apron.polygon(area.ring, h, LIFT.apron);
    for (const line of this.data.lines) {
      const pts = toPoints(line.pts);
      if (line.kind === 'runway') {
        geo.runway.strip(pts, line.width, h, LIFT.runway);
        this._runwayMarks(pts, line, geo.white, h);
        if (!this.runway || length(pts) > length(this.runway.pts)) this.runway = { pts, width: line.width, ref: line.ref };
      } else if (line.kind === 'taxiway' || line.kind === 'stopway') {
        geo.taxiway.strip(pts, line.width, h, LIFT.taxiway);
        geo.yellow.strip(pts, 0.35, h, LIFT.paint);
      } else if (line.kind === 'jet_bridge') {
        geo.bridge.tube(pts, line.width, 3.0, h, 3.2);
      }
    }
    const mats = {
      grass: new MeshStandardMaterial({ color: '#5d7444', roughness: 1 }),
      apron: new MeshStandardMaterial({ color: '#6b6e71', roughness: 0.95 }),
      taxiway: new MeshStandardMaterial({ color: '#3d3f43', roughness: 0.9 }),
      runway: new MeshStandardMaterial({ color: '#2e3033', roughness: 0.92 }),
      white: new MeshStandardMaterial({ color: '#d8d8d4', roughness: 0.8 }),
      yellow: new MeshStandardMaterial({ color: '#f2c230', roughness: 0.8 }),
      bridge: new MeshStandardMaterial({ color: '#b9bec4', metalness: 0.3, roughness: 0.6 }),
    };
    for (const [kind, builder] of Object.entries(geo)) {
      const geometry = builder.geometry();
      if (!geometry) continue;
      const mesh = new Mesh(geometry, mats[kind]);
      mesh.receiveShadow = true;
      mesh.castShadow = kind === 'bridge';
      mesh.name = `Airport-${kind}`;
      this.group.add(mesh);
    }
    this._runwayNumbers(h);
    this._parkPlanes(h);
    this.baseSlots = this.slots.length; // [副駕駛] 一開始就停在停機坪的飛機：每個人的城市一樣（多人連線用編號找同一架）
    // 起降用的飛機
    this.mover = makeAirliner(LIVERIES[0]);
    this.mover.name = 'AirlinerFlying';
    this.mover.userData.lightsOn = true; // [飛機啟動] 起降中的飛機燈都開著
    this.mover.visible = false;
    this.group.add(this.mover);
  }

  /** 跑道標線：中心虛線、邊線、跑道頭斑馬線 */
  _runwayMarks(pts, line, white, h) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    const total = Math.hypot(b.x - a.x, b.z - a.z);
    const tx = (b.x - a.x) / total;
    const tz = (b.z - a.z) / total;
    const nx = -tz;
    const nz = tx;
    const half = line.width / 2;
    const seg = (s0, s1, off, w) => {
      const p = { x: a.x + tx * s0 + nx * off, z: a.z + tz * s0 + nz * off };
      const q = { x: a.x + tx * s1 + nx * off, z: a.z + tz * s1 + nz * off };
      white.strip([p, q], w, h, LIFT.paint);
    };
    for (let s = 120; s < total - 140; s += 50) seg(s, s + 30, 0, 0.9); // 中心虛線
    seg(6, total - 6, half - 1.5, 0.9); // 邊線
    seg(6, total - 6, -half + 1.5, 0.9);
    for (const end of [0, 1]) {
      // 斑馬線（piano keys）
      for (let k = 0; k < 6; k++) {
        const off = 3 + k * 4.2;
        for (const side of [-1, 1]) {
          const s0 = end ? total - 46 : 6;
          seg(s0, s0 + 40, side * off, 1.8);
        }
      }
      // 著陸區的粗條
      const s0 = end ? total - 400 : 340;
      for (const side of [-1, 1]) seg(s0, s0 + 60, side * 10, 4);
    }
  }

  /** 跑道兩頭的號碼：方位角 ÷ 10 */
  _runwayNumbers(h) {
    const pts = this.runway.pts;
    const a = pts[0];
    const b = pts[pts.length - 1];
    const heading = (Math.atan2(b.x - a.x, -(b.z - a.z)) * 180) / Math.PI; // 從北順時針
    const num = (deg) => String(Math.round((((deg % 360) + 360) % 360) / 10) || 36).padStart(2, '0');
    const total = Math.hypot(b.x - a.x, b.z - a.z);
    const tx = (b.x - a.x) / total;
    const tz = (b.z - a.z) / total;
    const place = (text, s, dirX, dirZ) => {
      const mat = new MeshBasicMaterial({ map: numberTexture(text), transparent: true, depthWrite: false });
      const mesh = new Mesh(new PlaneGeometry(18, 30), mat);
      const x = a.x + tx * s;
      const z = a.z + tz * s;
      mesh.position.set(x, h(x, z) + LIFT.paint + 0.01, z);
      mesh.rotation.x = -Math.PI / 2;
      mesh.rotation.z = Math.atan2(-dirX, -dirZ) + Math.PI; // 從進場方向看是正的
      mesh.renderOrder = 1;
      this.group.add(mesh);
    };
    place(num(heading), 80, tx, tz); // 從 a 頭起飛／降落：方向 a→b
    place(num(heading + 180), total - 80, -tx, -tz);
  }

  /** 停機位上停飛機 */
  _parkPlanes(h) {
    const world = this.game.world;
    const gates = this.data.gates;
    const used = [];
    let k = 0;
    for (let i = 0; i + 3 < gates.length; i += 4) {
      const x = gates[i];
      const z = gates[i + 1];
      let dx = gates[i + 2];
      let dz = gates[i + 3];
      if (used.some((p) => Math.hypot(p.x - x, p.z - z) < 30)) continue; // 太擠的停機位跳過
      if (dx === 0 && dz === 0) continue;
      if ((k++ % 3) === 2) continue; // 不是每個停機位都有飛機
      used.push({ x, z });
      const plane = makeAirliner(LIVERIES[k % LIVERIES.length]);
      // 機頭朝向航廈（停機位的線是從滑行道畫到停機點：反方向）
      const yaw = Math.atan2(dx, dz);
      plane.position.set(x, h(x, z), z);
      plane.rotation.y = yaw;
      this.group.add(plane);
      this.parked.push(plane);
      const slot = { object: plane, boxes: [], homePos: plane.position.clone(), homeYaw: plane.rotation.y };
      this.slots.push(slot);
      this.parkSlot(slot);
    }
  }

  // ---------- [飛機] 可以開的飛機：停好（加碰撞）、開走（拿掉碰撞）、墜毀 ----------

  /** 照飛機現在的位置和方向加上碰撞（機身、機翼） */
  parkSlot(slot) {
    const world = this.game.world;
    this.takeSlot(slot);
    const o = slot.object;
    const yaw = o.rotation.y;
    o.rotation.set(0, yaw, 0);
    const dx = -Math.sin(yaw); // 機頭方向（模型的機頭朝 −Z）
    const dz = -Math.cos(yaw);
    const x = o.position.x;
    const z = o.position.z;
    const y = world.groundHeightAt(x, z);
    o.position.y = y;
    const angle = Math.atan2(dz, dx); // addOrientedBox 的角度：沿著 +x 轉（機身方向）
    o.userData.parked = true; // [機場效能] 停著：離得遠可以不畫
    slot.boxes.push(world.collision.addOrientedBox(x + dx * 2, z + dz * 2, 19, 2.2, angle, y, y + 6, 'building'));
    slot.boxes.push(world.collision.addOrientedBox(x - dx * 1, z - dz * 1, 2.5, 15, angle, y + 1.6, y + 3.2, 'building'));
  }

  /** 開走：碰撞拿掉（CollisionWorld 沒有刪除，把方塊壓到地底下就不會撞到） */
  takeSlot(slot) {
    for (const box of slot.boxes) {
      box.minY = -10000;
      box.maxY = -9999;
    }
    slot.boxes.length = 0;
    slot.object.userData.parked = false; // [機場效能] 開走了：多遠都要看得到
  }

  /** 墜毀：飛機不見（過一陣子停機位會補一架新的回來） */
  wreckSlot(slot) {
    this.takeSlot(slot);
    slot.object.visible = false;
    setTimeout(() => {
      if (!slot.homePos) return;
      slot.object.position.copy(slot.homePos);
      slot.object.rotation.set(0, slot.homeYaw, 0);
      slot.object.visible = true;
      for (const m of slot.object.userData.gear ?? []) m.visible = true; // [飛機] 新的一架：起落架放下來
      this.parkSlot(slot);
    }, 120000);
  }

  /** [飛機破圖] 離鏡頭 450 公尺以上的飛機：窗戶、線條不畫（太遠了會和機身搶著畫，變成破碎的虛線） */
  _lod() {
    const { interiors, camera } = this.game;
    const cam = (interiors?.active && interiors.room?.sky && interiors.skyView) || camera.position; // 觀景台、觀光飛行：窗外視角的位置
    const time = performance.now() / 1000;
    for (const plane of this.group.children) {
      updatePlaneLamps(plane, time); // [飛機啟動] 外部燈光
      const decals = plane.userData.decals;
      if (!decals || !plane.visible) continue;
      const d2 = plane.position.distanceToSquared(cam);
      // [機場效能] 停著的飛機太遠就不畫。只藏 shell，不動 plane.visible（那個代表「被開走了／墜毀了」）
      const { shell } = plane.userData;
      const show = !plane.userData.parked || d2 < (shell.visible ? PARKED_FAR + 60 : PARKED_FAR) ** 2;
      if (shell.visible !== show) shell.visible = show;
      if (!show) continue;
      const near = d2 < 450 * 450;
      if (decals[0].visible !== near) for (const m of decals) m.visible = near;
    }
  }

  // ---------- 起飛、降落 ----------

  update(dt) {
    this._lod(); // [飛機破圖]
    if (!this.runway) return;
    if (this.tour) {
      this._updateTour(dt);
      if (this.hijackScene && this.game.playing) this.hijackScene.update(dt); // [劫機] 客艙裡的劇情
      return;
    }
    this.time += dt;
    const f = this.flight;
    if (!f) {
      if (this.time >= CYCLE) {
        this.time = 0;
        this._startFlight(this.flights++ % 2 === 0 ? 'land' : 'takeoff');
      }
      return;
    }
    f.t += dt;
    const pose = f.pose(f.t);
    if (!pose) {
      this.mover.visible = false;
      this.flight = null;
      return;
    }
    this.mover.position.set(pose.x, pose.y, pose.z);
    this.mover.rotation.set(pose.pitch, pose.yaw, 0, 'YXZ');
    this.mover.visible = true;
  }

  /** 起飛或降落（沿著跑道方向 a→b） */
  _startFlight(kind) {
    const world = this.game.world;
    const pts = this.runway.pts;
    const a = pts[0];
    const b = pts[pts.length - 1];
    const total = Math.hypot(b.x - a.x, b.z - a.z);
    const tx = (b.x - a.x) / total;
    const tz = (b.z - a.z) / total;
    const ground = (s) => world.groundHeightAt(a.x + tx * s, a.z + tz * s);
    const yaw = Math.atan2(-tx, -tz);
    const at = (s, y, pitch) => ({ x: a.x + tx * s, z: a.z + tz * s, y, yaw, pitch });
    this.mover.userData.setLivery?.(LIVERIES[(this.flights + 1) % LIVERIES.length]);
    if (kind === 'takeoff') {
      // 跑道頭起步：加速 2.6 m/s²，到 70 m/s 抬頭，用 8 度爬升
      const A = 2.6;
      const VR = 70;
      const tRoll = VR / A;
      const sRoll = 0.5 * A * tRoll * tRoll;
      this.flight = {
        t: 0,
        pose: (t) => {
          if (t < tRoll) return at(80 + 0.5 * A * t * t, ground(80) + 0.1, 0);
          const climb = t - tRoll;
          const s = 80 + sRoll + VR * climb;
          if (s > total + 4500) return null;
          return at(s, ground(80) + 0.1 + Math.sin(0.14) * VR * climb, Math.min(0.14, climb * 0.12));
        },
      };
    } else {
      // 從 a 那頭外面 5 公里、3 度下滑道進場，接地後減速，到跑道另一頭前消失（滑進滑行道）
      const touch = 320;
      const V = 68;
      const glide = Math.tan((3 * Math.PI) / 180);
      const tApproach = 5000 / V;
      const D = 2.2;
      this.flight = {
        t: 0,
        pose: (t) => {
          if (t < tApproach) {
            const s = touch - 5000 + V * t;
            return at(s, ground(touch) + (touch - s) * glide + 0.1, -0.05);
          }
          const r = t - tApproach;
          const v = Math.max(12, V - D * r);
          const s = touch + V * r - 0.5 * D * r * r;
          if (v <= 12.5 || s > total - 250) return null;
          return at(s, ground(touch) + 0.1, 0);
        },
      };
    }
  }
}

// ---------- 觀光飛行（玩家坐在客艙裡） ----------

Airport.prototype.items = function items(door, kind) {
  const game = this.game;
  if (kind === 'skip') {
    const tour = this.tour;
    if (!tour || tour.s >= tour.approach) return [];
    return [{ label: '快轉：直接到降落前', detail: '跳過空中這一段', action: () => ((tour.s = tour.approach), undefined) }];
  }
  // [跳傘] 客艙後面的艙門：空中才能跳
  if (kind === 'jump') {
    const tour = this.tour;
    if (!tour || tour.done) return [];
    const plan = tour.plan;
    const p = sampleAt(plan.samples, tour.s);
    const high = tour.s > plan.liftoff && tour.s < plan.approach && p.y - this.game.world.groundHeightAt(p.x, p.z) >= MIN_JUMP_HEIGHT;
    if (!high) return [{ label: '現在不能跳', detail: '飛到空中、離地夠高才能打開艙門', action: () => 'keep' }];
    return [
      { label: '打開艙門跳傘', detail: `從 ${Math.round(p.y - plan.g)} 公尺高跳下去（背著降落傘，記得按空白鍵開傘）`, action: () => (this.jump(), undefined) },
      { label: '算了（回座位）', detail: '空服員：「請不要碰艙門喔」', action: () => undefined },
    ];
  }
  // [劫機] 客艙最前面的駕駛艙門
  if (kind === 'cockpit') {
    const tour = this.tour;
    if (!tour || tour.done) return [];
    const armed = Boolean(this.game.weapons?.hasGun); // [武器] 身上有槍：機組員馬上投降，過一陣子才通報塔台
    return [
      {
        label: armed ? '持槍劫機：亮出槍闖進駕駛艙，自己開這架飛機' : '劫機：闖進駕駛艙，自己開這架飛機',
        detail: armed
          ? '機組員被槍指著馬上投降，30 秒後才有辦法通報塔台（之後通緝 ★★★★）'
          : '機長被你請出去，飛機從現在的位置交給你開（會被警察通緝 ★★★★；身上有槍的話機組員會嚇得沒辦法馬上通報）',
        action: () => {
          this.hijack();
          return undefined;
        },
      },
      { label: '敲敲門就好（回座位）', detail: '空服員：「先生／小姐，駕駛艙不能進去喔」', action: () => undefined },
    ];
  }
  if (kind === 'board') {
    return [
      { label: '今天的航班', detail: '往金門、澎湖、馬祖、台東、花蓮（觀光飛行在右邊的 GO 航空櫃台）', action: () => 'keep' },
    ];
  }
  if (!this.runway) return [{ label: '今天沒有飛', detail: '跑道資料沒有載入', action: () => 'keep' }];
  return [
    {
      label: '觀光飛行：台北上空繞一圈',
      detail: `從松山機場起飛，飛過台北 101，再降落回來（大約 ${Math.round(this._tourPlan().total / TOUR_SPEED / 60 + 1)} 分鐘，可以快轉）`,
      price: TOUR_FARE,
      action: () => {
        if (!game.life.pay(TOUR_FARE)) {
          game.hud.showToast(`錢不夠：要 $${TOUR_FARE}`, 2600);
          game.audio?.chime('fail');
          return 'keep';
        }
        this._startTour(door);
        return undefined;
      },
    },
  ];
};

/** 飛行路線：跑道起飛 → 爬升 → 繞到台北 101 上空 → 對準跑道 → 降落 → 減速 */
Airport.prototype._tourPlan = function _tourPlan() {
  if (this._plan) return this._plan;
  const world = this.game.world;
  const pts = this.runway.pts;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const t = { x: (b.x - a.x) / len, z: (b.z - a.z) / len };
  const g = world.groundHeightAt((a.x + b.x) / 2, (a.z + b.z) / 2);
  const P = (s, alt) => ({ x: a.x + t.x * s, z: a.z + t.z * s, y: g + alt });
  const view = this.game.interiors?.skyView;
  const tower = view ? { x: view.x, z: view.z } : { x: 0, z: 0 };
  // 台北 101 在跑道的哪一邊
  const side = Math.sign(-t.z * (tower.x - a.x) + t.x * (tower.z - a.z)) || 1;
  const n = { x: -t.z * side, z: t.x * side };
  const along = (tower.x - a.x) * t.x + (tower.z - a.z) * t.z;
  const across = (tower.x - a.x) * n.x + (tower.z - a.z) * n.z; // 101 離跑道多遠（往 101 那邊是正的）
  // R(s, d, 高度)：沿跑道 s 公尺、往 101 那邊 d 公尺（都在地圖範圍附近，窗外才看得到城市）
  const R = (sAlong, d, alt) => ({ x: a.x + t.x * sAlong + n.x * d, z: a.z + t.z * sAlong + n.z * d, y: g + alt });
  const points = [
    P(80, 0),
    P(1300, 0),
    R(len + 150, 250, 200),
    R(len - 300, 1300, 360),
    R(len * 0.55, across * 0.7, 520),
    R(along + 700, across - 500, 620),
    R(along, across, 650), // 101 上空（101 有 508 公尺高）
    R(along - 1100, across - 400, 560),
    R(-700, across * 0.55, 420),
    R(-1700, 900, 260),
    R(-2400, 0, 140), // 對準跑道（3 度下滑）
    R(-1100, 0, 75),
    P(320, 0), // 接地
    P(Math.min(len - 300, 1900), 0),
  ];
  // Catmull-Rom 平滑，算出一路的長度表
  const samples = [];
  let total = 0;
  let prev = null;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const flat = i <= 0 || i >= points.length - 3; // 跑道上：直線
    for (let k = 0; k < 40; k++) {
      const u = k / 40;
      const q = flat ? lerp3(p1, p2, u) : catmull(p0, p1, p2, p3, u);
      if (prev) total += Math.hypot(q.x - prev.x, q.y - prev.y, q.z - prev.z);
      samples.push({ ...q, s: total });
      prev = q;
    }
  }
  const last = points[points.length - 1];
  total += Math.hypot(last.x - prev.x, last.z - prev.z);
  samples.push({ ...last, s: total });
  const lengthTo = (index) => samples[index * 40]?.s ?? total;
  this._plan = { samples, total, liftoff: lengthTo(1), approach: lengthTo(points.length - 4), touch: lengthTo(points.length - 2), g };
  return this._plan;
};

Airport.prototype._startTour = function _startTour(door) {
  const game = this.game;
  const plan = this._tourPlan();
  this.flight = null;
  this.mover.visible = false;
  this.tour = { door, s: 0, v: 0, plan, approach: plan.approach, entered: false, done: false, i: 0 };
  this._savedView = game.interiors.skyView;
  game.audio?.chime('start');
  game._enterRoom({ ...door, id: 958000, flight: true, name: 'GO 航空 觀光飛行' }, 'flight');
};

Airport.prototype._updateTour = function _updateTour(dt) {
  const game = this.game;
  const tour = this.tour;
  const interiors = game.interiors;
  const inside = interiors.active && interiors.variant === 'flight';
  this.boardText = '';
  if (!inside) {
    if (tour.entered) this._endTour(); // 被打斷（或已經下飛機）
    return;
  }
  tour.entered = true;
  const plan = tour.plan;
  // 速度：跑道上加速 → 空中等速 → 接地後減速
  if (tour.s < plan.liftoff) tour.v = Math.min(75, tour.v + 3 * dt);
  else if (tour.s < plan.touch) tour.v += (TOUR_SPEED * (tour.s > plan.approach ? 0.75 : 1) - tour.v) * Math.min(1, dt * 0.4);
  else tour.v = Math.max(8, tour.v - 4.5 * dt);
  tour.s += tour.v * dt;
  if (tour.s >= plan.total || (tour.s > plan.touch && tour.v <= 8.5)) {
    if (!tour.done) {
      tour.done = true;
      game.hud.showToast('降落了，謝謝搭乘 GO 航空！', 3200);
      game.audio?.chime('success');
      game._enterRoom(tour.door, null);
    }
    return;
  }
  const p = sampleAt(plan.samples, tour.s);
  const view = (this._tourView ??= { x: 0, y: 0, z: 0, hide: ['AirlinerFlying'] });
  view.x = p.x;
  view.y = p.y + 3.2;
  view.z = p.z;
  interiors.setSkyView?.(view, Math.atan2(-p.tx, -p.tz));
  const phase = tour.s < plan.liftoff ? '起飛滑行中' : tour.s < plan.approach ? `高度 ${Math.round(p.y - plan.g)} 公尺` : tour.s < plan.touch ? '準備降落' : '降落滑行中';
  this.boardText = `GO 航空 觀光飛行｜${phase}｜時速 ${Math.round(tour.v * 3.6)} 公里`;
};

/**
 * [劫機] 從客艙闖進駕駛艙：在飛機現在的位置放一架真的飛機（GO 航空的塗裝），結束觀光飛行，
 * 畫面淡出淡入後回到外面的世界，由 PlanePilot.takeOver 接手開；通報警察「劫機」。
 */
Airport.prototype.hijack = function hijack() {
  const game = this.game;
  const tour = this.tour;
  const pilot = game.transit?.pilot;
  if (!tour || tour.done || this.hijackScene || !pilot || pilot.active || game._transition) return false;
  const plan = tour.plan;
  // 先演客艙這一段（空服員讓開、開門），演完再淡出到駕駛艙；飛機用演完那一刻的位置（觀光飛行一直在飛）
  this.hijackScene = new CabinScene(game, () => {
    this.hijackScene = null;
    if (this.tour !== tour) return; // 演到一半觀光飛行結束了
    const p = sampleAt(plan.samples, tour.s);
    const q = sampleAt(plan.samples, Math.min(plan.total, tour.s + 40));
    const airborne = tour.s > plan.liftoff && tour.s < plan.touch && p.y - game.world.groundHeightAt(p.x, p.z) > 1;
    const run = Math.hypot(q.x - p.x, q.z - p.z);
    const pitch = airborne && run > 1 ? Math.max(-0.3, Math.min(0.3, Math.atan2(q.y - p.y, run))) : 0;
    const yaw = Math.atan2(-p.tx, -p.tz);
    const speed = tour.v;
    tour.done = true;
    game._startTransition(() => {
      const plane = makeAirliner(LIVERIES[0]);
      plane.name = 'AirlinerHijacked';
      plane.position.set(p.x, airborne ? p.y : game.world.groundHeightAt(p.x, p.z), p.z);
      plane.rotation.set(0, yaw, 0);
      this.group.add(plane);
      const slot = { object: plane, boxes: [], homePos: null, homeYaw: yaw, hijacked: true };
      this.slots.push(slot); // 降落停好以後，這架也可以再開
      this._endTour();
      game._leaveInterior();
      pilot.takeOver(slot, { speed, pitch, airborne });
      // [武器] 持槍劫機：機組員被槍指著，30 秒後才通報塔台（警察那時才通緝）
      if (game.weapons?.hasGun) game.weapons.delayReport('hijack', 30, '松山機場上空', '機組員通報塔台了：你因為「劫機」被通緝！');
      else game.police?.report('hijack', { where: '松山機場上空' });
    });
  });
  return true;
};

/** [跳傘] 觀光飛行中從艙門跳出去：結束觀光飛行、回到外面的世界，從飛機現在的位置往下掉 */
Airport.prototype.jump = function jump() {
  const game = this.game;
  const tour = this.tour;
  if (!tour || tour.done || this.hijackScene || game._transition || !game.skydive) return false;
  tour.done = true;
  game._startTransition(() => {
    if (this.tour !== tour) return;
    const plan = tour.plan;
    const p = sampleAt(plan.samples, tour.s);
    const v = tour.v * 0.35;
    this._endTour();
    game._leaveInterior();
    game.skydive.start({ x: p.x - p.tz * 5, y: p.y - 3, z: p.z + p.tx * 5, yaw: Math.atan2(-p.tx, -p.tz), vx: p.tx * v, vz: p.tz * v });
  });
  return true;
};

Airport.prototype._endTour = function _endTour() {
  const interiors = this.game.interiors;
  if (this._savedView !== undefined) interiors.setSkyView?.(this._savedView, null);
  this._savedView = undefined;
  this.tour = null;
  this.hijackScene = null; // [劫機]
  this.boardText = '';
  this.time = 0;
};

function lerp3(a, b, u) {
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u };
}

function catmull(p0, p1, p2, p3, u) {
  const c = (a, b, c2, d) => 0.5 * (2 * b + (-a + c2) * u + (2 * a - 5 * b + 4 * c2 - d) * u * u + (-a + 3 * b - 3 * c2 + d) * u * u * u);
  return { x: c(p0.x, p1.x, p2.x, p3.x), y: Math.max(Math.min(p1.y, p2.y), c(p0.y, p1.y, p2.y, p3.y)), z: c(p0.z, p1.z, p2.z, p3.z) };
}

function sampleAt(samples, s) {
  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].s <= s) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const u = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u, tx: (b.x - a.x) / l, tz: (b.z - a.z) / l };
}

// ---------- 幾何體 ----------

class Builder {
  constructor() {
    this.pos = [];
  }

  tri(a, b, c) {
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  }

  /** 有寬度的線（平鋪在地上） */
  strip(pts, width, h, lift) {
    const half = width / 2;
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i];
      const q = pts[i + 1];
      const l = Math.hypot(q.x - p.x, q.z - p.z) || 1;
      const nx = (-(q.z - p.z) / l) * half;
      const nz = ((q.x - p.x) / l) * half;
      const v = (x, z) => ({ x, y: h(x, z) + lift, z });
      const a = v(p.x + nx, p.z + nz);
      const b = v(p.x - nx, p.z - nz);
      const c = v(q.x - nx, q.z - nz);
      const d = v(q.x + nx, q.z + nz);
      this.tri(a, c, b); // 面朝上
      this.tri(a, d, c);
      // 接頭補一塊圓（轉彎處不會有缺口）
      if (i > 0) {
        for (let k = 0; k < 8; k++) {
          const a0 = (k / 8) * Math.PI * 2;
          const a1 = ((k + 1) / 8) * Math.PI * 2;
          this.tri(v(p.x, p.z), v(p.x + Math.cos(a1) * half, p.z + Math.sin(a1) * half), v(p.x + Math.cos(a0) * half, p.z + Math.sin(a0) * half));
        }
      }
    }
  }

  /** 平的多邊形 */
  polygon(ring, h, lift) {
    const contour = [];
    for (let i = 0; i < ring.length; i += 2) contour.push(new Vector2(ring[i], ring[i + 1]));
    if (contour.length < 3) return;
    const faces = ShapeUtils.triangulateShape(contour, []);
    const v = (p) => ({ x: p.x, y: h(p.x, p.y) + lift, z: p.y });
    const clockwise = ShapeUtils.isClockWise(contour);
    for (const [i, j, k] of faces) {
      if (clockwise) this.tri(v(contour[i]), v(contour[k]), v(contour[j])); // 面朝上
      else this.tri(v(contour[i]), v(contour[j]), v(contour[k]));
    }
  }

  /** 空橋：架高的方管 */
  tube(pts, width, height, h, base) {
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i];
      const q = pts[i + 1];
      const l = Math.hypot(q.x - p.x, q.z - p.z) || 1;
      const nx = (-(q.z - p.z) / l) * (width / 2);
      const nz = ((q.x - p.x) / l) * (width / 2);
      const y0 = h(p.x, p.z) + base;
      const y1 = y0 + height;
      const corner = (pt, sx, y) => ({ x: pt.x + nx * sx, y, z: pt.z + nz * sx });
      const quad = (a, b, c, d) => {
        this.tri(a, b, c);
        this.tri(a, c, d);
        this.tri(a, c, b);
        this.tri(a, d, c);
      };
      quad(corner(p, 1, y0), corner(q, 1, y0), corner(q, 1, y1), corner(p, 1, y1));
      quad(corner(p, -1, y0), corner(q, -1, y0), corner(q, -1, y1), corner(p, -1, y1));
      quad(corner(p, -1, y1), corner(q, -1, y1), corner(q, 1, y1), corner(p, 1, y1));
      quad(corner(p, -1, y0), corner(q, -1, y0), corner(q, 1, y0), corner(p, 1, y0));
    }
  }

  geometry() {
    if (this.pos.length === 0) return null;
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3));
    g.computeVertexNormals();
    return g;
  }
}

function toPoints(flat) {
  const pts = [];
  for (let i = 0; i + 1 < flat.length; i += 2) pts.push({ x: flat[i], z: flat[i + 1] });
  return pts;
}

function length(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
  return total;
}

function numberTexture(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 214;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f2f2ee';
  ctx.font = 'bold 150px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.save();
  ctx.scale(1, 1.6);
  ctx.fillText(text, 64, 214 / 3.2);
  ctx.restore();
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

// ---------- 飛機（原創的雙發噴射客機造型，機頭朝 −Z） ----------

const PLANE_Y = 3.4; // 機身中心離地

/** [機場效能] 把幾個零件合成一個形狀（飛機沒有貼圖，不需要 uv） */
function mergeParts(parts) {
  return mergeGeometries(parts.map(([source, x, y, z, flip]) => {
    const g = source.index ? source.toNonIndexed() : source.clone();
    g.deleteAttribute('uv');
    if (flip) {
      g.scale(-1, 1, 1);
      // 左右翻面以後三角形的正反面會顛倒：每個三角形交換兩個點
      for (const a of Object.values(g.attributes)) {
        for (let i = 0; i < a.count; i += 3) {
          for (let k = 0; k < 3; k++) {
            const t = a.array[(i + 1) * 3 + k];
            a.array[(i + 1) * 3 + k] = a.array[(i + 2) * 3 + k];
            a.array[(i + 2) * 3 + k] = t;
          }
        }
      }
    }
    return g.translate(x, y, z);
  }));
}

const shared = {};
function sharedGeometry() {
  if (shared.body) return shared;
  // [飛機破圖] 機身兩頭封起來、機頭機尾和機身一樣粗（以前機尾壓扁了，從後面、下面看得到機身裡面的破洞）
  shared.body = new CylinderGeometry(2.0, 2.0, 30, 24, 1, false).rotateX(Math.PI / 2);
  shared.nose = new SphereGeometry(2.0, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(-Math.PI / 2).scale(1, 1, 2.2);
  shared.tail = new ConeGeometry(2.0, 8, 24, 1, false).rotateX(Math.PI / 2);
  // 機尾往上翹：底部（接機身那一圈）不動，越往尾巴越往上
  {
    const pos = shared.tail.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setY(i, pos.getY(i) + ((pos.getZ(i) + 4) / 8) * 1.1);
    shared.tail.computeVertexNormals();
  }
  shared.wing = wingGeometry(17, 5.5, 1.6, 0.35);
  shared.stab = wingGeometry(6.5, 3.2, 1.2, 0.18);
  shared.fin = finGeometry();
  shared.engine = new CylinderGeometry(1.05, 0.9, 4.2, 14).rotateX(Math.PI / 2);
  shared.windows = new BoxGeometry(0.06, 0.4, 22);
  shared.stripe = new BoxGeometry(0.05, 0.35, 28);
  shared.gear = new CylinderGeometry(0.55, 0.55, 0.5, 10).rotateZ(Math.PI / 2);
  shared.strut = new BoxGeometry(0.2, 1.6, 0.2);
  // [機場效能] 同一種材質的零件合成一個，一架飛機從 20 幾次畫圖指令變成 8 次。每一項：[形狀, x, y, z, 左右翻面]
  const Y = PLANE_Y;
  const wheels = [[0, -12], [2.4, 2], [-2.4, 2]];
  shared.hull = mergeParts([[shared.body, 0, Y, 0], [shared.nose, 0, Y, -15], [shared.tail, 0, Y, 19]]);
  shared.wings = mergeParts([
    [shared.wing, 1.4, Y - 1.2, 1], [shared.wing, -1.4, Y - 1.2, 1, true],
    [shared.stab, 0.5, Y + 0.8, 19.5], [shared.stab, -0.5, Y + 0.8, 19.5, true],
    [shared.engine, 6.2, Y - 2.2, -1.5], [shared.engine, -6.2, Y - 2.2, -1.5],
  ]);
  // 窗戶、線條離機身表面 4 公分（以前 1 公分，遠一點就閃爍、斷斷續續）；遠的時候不畫（Airport._lod）
  shared.windowRows = mergeParts([[shared.windows, 2.04, Y + 0.6, -1], [shared.windows, -2.04, Y + 0.6, -1]]);
  shared.stripes = mergeParts([[shared.stripe, 2.04, Y - 0.2, 0], [shared.stripe, -2.04, Y - 0.2, 0]]);
  shared.struts = mergeParts(wheels.map(([x, z]) => [shared.strut, x, 1.0, z]));
  shared.wheels = mergeParts(wheels.map(([x, z]) => [shared.gear, x, 0.4, z]));
  shared.glass = new BoxGeometry(2.2, 0.5, 0.06);
  return shared;
}

let _lampGeometry = null;
function lampGeometry() {
  _lampGeometry ??= new SphereGeometry(0.2, 10, 8);
  return _lampGeometry;
}

/** [飛機啟動] 外部燈光閃爍：航行燈一直亮、防撞燈每秒閃一下、閃光燈每 1.2 秒閃兩下 */
export function updatePlaneLamps(plane, time) {
  const lamps = plane.userData.lamps;
  if (!lamps) return;
  const on = Boolean(plane.userData.lightsOn) && plane.visible;
  const beacon = on && time % 1 < 0.14;
  const t = time % 1.2;
  const strobe = on && (t < 0.05 || (t > 0.12 && t < 0.17));
  for (const m of lamps.nav) m.visible = on;
  for (const m of lamps.beacon) m.visible = beacon;
  for (const m of lamps.strobe) m.visible = strobe;
}

/** 後掠的機翼（從機身往右伸 span 公尺；左邊用 scale.x = −1） */
function wingGeometry(span, root, tip, thick) {
  const sweep = span * 0.45;
  const p = [
    [0, 0, -root / 2],
    [span, 0, -root / 2 + sweep],
    [span, 0, -root / 2 + sweep + tip],
    [0, 0, root / 2],
  ];
  const pos = [];
  const quad = (a, b, c, d) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  const up = p.map(([x, y, z]) => [x, y + thick / 2, z]);
  const down = p.map(([x, y, z]) => [x, y - thick / 2, z]);
  quad(up[0], up[3], up[2], up[1]);
  quad(down[0], down[1], down[2], down[3]);
  quad(up[0], up[1], down[1], down[0]);
  quad(up[1], up[2], down[2], down[1]);
  quad(up[2], up[3], down[3], down[2]);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

function finGeometry() {
  const pos = [];
  const t = 0.2;
  const p = [
    [0, 0, 3.5],
    [0, 7.5, 7.5],
    [0, 7.5, 9.5],
    [0, 0, 9.5],
  ];
  const l = p.map(([x, y, z]) => [x - t, y, z]);
  const r = p.map(([x, y, z]) => [x + t, y, z]);
  const quad = (a, b, c, d) => pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  quad(r[0], r[1], r[2], r[3]);
  quad(l[0], l[3], l[2], l[1]);
  quad(l[0], l[1], r[1], r[0]);
  quad(l[1], l[2], r[2], r[1]);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

export function makeAirliner(livery) {
  const g = sharedGeometry();
  const body = new MeshStandardMaterial({ color: livery.body, metalness: 0.25, roughness: 0.45 });
  // [飛機破圖] 貼在機身上的線條、窗戶：往鏡頭拉近一點畫，不會和機身搶（遠看變成一段一段的虛線）
  const decal = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };
  const stripe = new MeshStandardMaterial({ color: livery.stripe, roughness: 0.5, ...decal });
  const windowMat = new MeshStandardMaterial({ color: '#1d242c', roughness: 0.3, metalness: 0.4, ...decal });
  const tail = new MeshStandardMaterial({ color: livery.tail, roughness: 0.5, side: DoubleSide });
  const dark = new MeshStandardMaterial({ color: '#1d242c', roughness: 0.3, metalness: 0.4 });
  const grey = new MeshStandardMaterial({ color: '#9aa1a8', metalness: 0.5, roughness: 0.4, side: DoubleSide });
  const plane = new Group();
  plane.name = 'Airliner';
  // [機場效能] 看得到的東西都放在 shell 裡：停著又離很遠時整個不畫
  const shell = new Group();
  plane.add(shell);
  plane.userData.shell = shell;
  const add = (geometry, material, x = 0, y = 0, z = 0) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    shell.add(mesh);
    return mesh;
  };
  const Y = PLANE_Y;
  add(g.hull, body);
  const decals = [add(g.windowRows, windowMat), add(g.stripes, stripe)];
  for (const m of decals) m.castShadow = false;
  plane.userData.decals = decals;
  const glass = add(g.glass, dark, 0, Y + 0.9, -17.3); // 駕駛艙窗
  glass.rotation.x = -0.5;
  glass.name = 'CockpitGlass'; // [駕駛艙] 坐在駕駛艙裡面時藏起來（不然會從裡面擋住擋風玻璃）
  add(g.wings, grey);
  add(g.fin, tail, 0, Y + 1.2, 11.2);
  plane.userData.gear = [add(g.struts, grey), add(g.wheels, dark)]; // [飛機] 起落架：飛高了收起來
  // [飛機啟動] 外部燈光：防撞燈（機身上下、紅色閃）、航行燈（左翼尖紅、右翼尖綠）、閃光燈（翼尖、機尾白色閃）
  const lamp = (color, x, y, z, r = 0.22) => {
    const mesh = new Mesh(lampGeometry(), new MeshBasicMaterial({ color, toneMapped: false }));
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(r / 0.2);
    mesh.visible = false;
    shell.add(mesh);
    return mesh;
  };
  plane.userData.lamps = {
    beacon: [lamp('#ff2a1a', 0, Y + 2.05, 2), lamp('#ff2a1a', 0, Y - 2.05, 2)],
    nav: [lamp('#ff2a1a', -18.35, Y - 1.2, 6.4), lamp('#2aff6a', 18.35, Y - 1.2, 6.4)],
    strobe: [lamp('#ffffff', -18.35, Y - 1.2, 7.4, 0.26), lamp('#ffffff', 18.35, Y - 1.2, 7.4, 0.26), lamp('#ffffff', 0, Y + 1.15, 22.8, 0.26)],
  };
  plane.userData.lightsOn = false;
  plane.userData.liveryIndex = Math.max(0, LIVERIES.indexOf(livery)); // [副駕駛] 別人那邊用同一個塗裝
  plane.userData.setLivery = (l) => {
    stripe.color.set(l.stripe);
    tail.color.set(l.tail);
    plane.userData.liveryIndex = Math.max(0, LIVERIES.indexOf(l));
  };
  return plane;
}
