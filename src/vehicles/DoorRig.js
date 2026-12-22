import { BufferAttribute, BufferGeometry, DoubleSide, Group, Mesh, MeshStandardMaterial } from 'three';

/**
 * [上下車] 看得到車裡面、車門會打開的車。
 *
 * 一般的車為了省效能，全部的車共用幾個批次（VehicleSystem）、車窗是不透明的，也沒有分開的車門。
 * 玩家正在用的那一台換成這裡的版本：
 * - 從原本的車身幾何體沿著車門縫「切」出車門，繞著鉸鏈打開；車內那一層（門板）跟著車門一起動
 * - 車窗換成半透明的玻璃，裡面是駕駛艙視角用的車廂（座椅、儀表板、方向盤）
 * 一次只有一台。第一人稱坐在車上時 Cockpit 已經畫了車廂，就換回原本的批次。
 *
 * 車門的名字：'FL' 左前（駕駛座）、'FR' 右前、'RL' 左後、'RR' 右後；公車只有 'FR'（前門，往外推開再往後滑）。
 */

const OPEN_ANGLE = 1.12; // 車門打開的角度（弧度）
const cache = new Map(); // 車款 → 切好的幾何體

/** 半空間：n·p >= d 的那一邊是車門 */
const plane = (x, y, z, d) => [x, y, z, d];

/** 這台車有哪些車門：每一扇的範圍（幾個平面圍起來的凸形）、鉸鏈、站在門邊的 z */
export function doorsOf(car) {
  const model = car.model;
  if (car.spec.kind === 'scooter') return [];
  if (model._doorFrames) return model._doorFrames;
  const out = [];
  const f = car.custom ? null : model.doors; // 超跑自己的 model.doors 是別的東西
  if (car.spec.kind === 'bus') {
    const z0 = model.frontZ + 0.2;
    const z1 = model.frontZ + 1.22;
    out.push({ name: 'FR', side: 1, z0, z1, slide: true, hinge: [car.halfWidth, 0, z0], planes: [plane(1, 0, 0, 1.0), plane(0, 0, 1, z0), plane(0, 0, -1, -z1), plane(0, 1, 0, 0.42), plane(0, -1, 0, -2.6)] });
  } else if (f) {
    const add = (name, side, z0, z1, front) => {
      const lean = (f.xLow - f.xTop) / (f.y1 - f.y0); // 車窗往內收：分界面跟著斜
      const planes = [
        plane(side, lean, 0, f.xLow + lean * f.y0),
        plane(-side, 0, 0, -(f.halfW + 0.04)), // 外後照鏡留在車身上
        plane(0, 0, 1, z0),
        plane(0, 0, -1, -z1),
        plane(0, 1, 0, f.y0),
        plane(0, -1, 0, -f.y1),
      ];
      if (front) {
        const k = (f.y1 - f.belt) / (f.zRf - f.zWs); // A 柱：車門上緣跟著擋風玻璃斜下來
        planes.push(plane(0, -1, k, k * f.zRf - f.y1));
      }
      out.push({ name, side, z0, z1, hinge: [side * (f.halfW - 0.03), 0, z0], planes });
    };
    for (const side of [-1, 1]) {
      const s = side < 0 ? 'L' : 'R';
      add(`F${s}`, side, f.zWs + 0.08, f.zB ?? f.zEnd, true);
      if (f.zB !== null) add(`R${s}`, side, f.zB, f.zEnd, false);
    }
  } else {
    // 玩家的超跑：P1 本來就有自己的蝴蝶門；V12 超跑的剪刀門從車身切出來
    const eye = model.cabin.eye;
    for (const side of [-1, 1]) out.push({ name: side < 0 ? 'FL' : 'FR', side, z0: eye[2] - 0.85, z1: eye[2] + 0.2, custom: true });
  }
  model._doorFrames = out;
  return out;
}

const ATTRS = ['position', 'normal', 'uv', 'color'];

/**
 * 把幾何體沿著每扇門的範圍切開：回傳 { rest, doors: [...] }（沒有切到的門是 null）。
 * 三角形跨過門縫時照平面切成兩半，法線、貼圖座標、顏色照比例內插
 */
export function splitGeometry(geometry, frames) {
  const attrs = ATTRS.filter((name) => geometry.attributes[name]).map((name) => ({ name, attr: geometry.attributes[name], size: geometry.attributes[name].itemSize }));
  const stride = attrs.reduce((n, a) => n + a.size, 0);
  const index = geometry.index;
  const count = index ? index.count : geometry.attributes.position.count;
  const bins = Array.from({ length: frames.length + 1 }, () => []);
  const read = (i) => {
    const v = new Array(stride);
    let k = 0;
    for (const { attr, size } of attrs) for (let c = 0; c < size; c++) v[k++] = attr.getComponent(i, c);
    return v;
  };
  const dist = (v, p) => v[0] * p[0] + v[1] * p[1] + v[2] * p[2] - p[3];
  const cut = (poly, p) => {
    const inside = [];
    const outside = [];
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k];
      const b = poly[(k + 1) % poly.length];
      const da = dist(a, p);
      const db = dist(b, p);
      (da >= 0 ? inside : outside).push(a);
      if (da >= 0 !== db >= 0) {
        const t = da / (da - db);
        const m = a.map((x, n) => x + (b[n] - x) * t);
        inside.push(m);
        outside.push(m);
      }
    }
    return [inside, outside];
  };
  const emit = (bin, poly) => {
    for (let k = 1; k < poly.length - 1; k++) bin.push(poly[0], poly[k], poly[k + 1]);
  };
  for (let t = 0; t < count; t += 3) {
    let pieces = [[0, 1, 2].map((k) => read(index ? index.getX(t + k) : t + k))];
    frames.forEach((frame, n) => {
      const next = [];
      for (const poly of pieces) {
        if (frame.planes.some((p) => poly.every((v) => dist(v, p) <= 1e-6))) {
          next.push(poly); // 整片在門外
          continue;
        }
        let inside = poly;
        for (const p of frame.planes) {
          const [a, b] = cut(inside, p);
          if (b.length >= 3) next.push(b);
          inside = a;
          if (inside.length < 3) break;
        }
        if (inside.length >= 3) emit(bins[n + 1], inside);
      }
      pieces = next;
    });
    for (const poly of pieces) emit(bins[0], poly);
  }
  const build = (vertices) => {
    if (vertices.length === 0) return null;
    const g = new BufferGeometry();
    let offset = 0;
    for (const { name, size } of attrs) {
      const data = new Float32Array(vertices.length * size);
      for (let i = 0; i < vertices.length; i++) for (let c = 0; c < size; c++) data[i * size + c] = vertices[i][offset + c];
      g.setAttribute(name, new BufferAttribute(data, size));
      offset += size;
    }
    g.computeBoundingSphere();
    return g;
  };
  const [rest, ...doors] = bins.map(build);
  return { rest, doors };
}

export class DoorRig {
  constructor(game) {
    this.game = game;
    this.car = null;
    this.root = new Group();
    this.root.name = 'DoorRig';
    this.root.matrixAutoUpdate = false;
    this.root.visible = false;
    game.scene.add(this.root);
    this.glass = new MeshStandardMaterial({ vertexColors: true, metalness: 0.2, roughness: 0.05, transparent: true, opacity: 0.3, depthWrite: false, side: DoubleSide });
    this.paint = null; // 車漆（顏色跟著這台車）
    this.open = {}; // 車門名字 → 0 關～1 全開
    this._shown = false;
    this._svj = null;
  }

  /** 這台車可不可以換（機車沒有車廂；打工、搭公車的那台公車由 BusCabin 處理；超跑本來就看得到車內） */
  _usable(car) {
    return Boolean(car?.inst) && car.spec.kind !== 'scooter' && this.game.jobs?.busCabin?.bus !== car;
  }

  /** 已經是這台車了（搭公車時 BusCabin 用過的公車，還回來之後要重新換） */
  ready(car) {
    return this.car === car && (!car || Boolean(this.body) || !this._usable(car));
  }

  attach(car) {
    if (this.ready(car)) return;
    this.detach();
    this.car = car;
    this.open = {};
    if (!this._usable(car)) return;
    const { kit, body } = this._parts(car);
    this.kit = kit;
    this.body = body;
    this.root.add(body.group);
    this._show(true);
    this.sync();
  }

  detach() {
    const car = this.car;
    if (!car) return;
    for (const name of Object.keys(this.open)) this.setDoor(name, 0);
    if (this.body) {
      this._show(false);
      this.root.remove(this.body.group);
    }
    this.body = null;
    this.kit = null;
    this.car = null;
  }

  /** 這款車切好的零件（第一次用才做，之後同款車共用） */
  _parts(car) {
    let parts = cache.get(car.type);
    if (parts) return parts;
    const game = this.game;
    const { materials } = game.vehicles;
    const frames = doorsOf(car);
    if (!this.paint) this.paint = materials.paint.clone();
    const group = new Group();
    const pivots = {};
    const inner = frames.map((frame) => {
      const pivot = new Group();
      pivot.position.fromArray(frame.hinge);
      const inside = new Group();
      inside.position.fromArray(frame.hinge).negate();
      pivot.add(inside);
      group.add(pivot);
      pivots[frame.name] = { pivot, frame };
      return inside;
    });
    const add = (geometry, material, { glass = false, cast = true } = {}) => {
      const { rest, doors } = splitGeometry(geometry, frames);
      [rest, ...doors].forEach((g, k) => {
        if (!g) return;
        const mesh = new Mesh(g, material);
        mesh.castShadow = cast && !glass;
        mesh.receiveShadow = !glass;
        if (glass) mesh.renderOrder = 2; // 透明的玻璃在車廂和人之後畫
        (k === 0 ? group : inner[k - 1]).add(mesh);
      });
    };
    add(car.model.paint, this.paint);
    add(car.model.trim, materials.trim);
    add(car.model.glass, this.glass, { glass: true });
    // 車廂：借駕駛座視角的零件（手臂、手、鏡面不要）；車內那一層要跟著車門一起切
    const cockpit = game.cockpit;
    const kit = cockpit._buildCabinKit(car);
    const hidden = new Set([cockpit.materials.skin, cockpit.materials.sleeve, cockpit.materials.mirror]);
    let lining = null;
    kit.group.traverse((obj) => {
      if (!obj.isMesh) return;
      if (hidden.has(obj.material) || kit.mirrors.includes(obj)) obj.visible = false;
      else if (obj.material === cockpit.materials.lining) lining = obj;
    });
    if (lining) {
      kit.group.remove(lining);
      add(lining.geometry, lining.material, { cast: false });
    }
    group.add(kit.group);
    parts = { kit, body: { group, pivots } };
    cache.set(car.type, parts);
    return parts;
  }

  /** true：畫這裡的版本；false：換回批次裡原本的車 */
  _show(on) {
    if (this._shown === on) return;
    this._shown = on;
    this.root.visible = on;
    const { batches } = this.game.vehicles;
    const { inst } = this.car;
    for (const key of ['paint', 'trim', 'glass']) batches[key].mesh.setVisibleAt(inst[key], !on);
  }

  /** 打開車門（0 關～1 全開） */
  setDoor(name, value) {
    const car = this.car;
    if (!car) return;
    this.open[name] = value;
    if (car.custom) {
      this._customDoor(car, name, value);
      return;
    }
    const door = this.body?.pivots[name];
    if (!door) return;
    const { pivot, frame } = door;
    if (frame.slide) {
      // 公車的門：先往外推，再往後滑
      const out = Math.min(1, value * 3) * 0.09;
      pivot.position.set(frame.hinge[0] + out, 0, frame.hinge[2] + Math.max(0, value - 0.15) * 1.15);
    } else pivot.rotation.y = frame.side * OPEN_ANGLE * value;
  }

  _customDoor(car, name, value) {
    if (car.spec.custom === 'p1') return; // P1Car 自己會開關蝴蝶門（看 sync 設定的 doorHold）
    if (!this._svj) this._svj = this._cutSvj(car);
    const door = this._svj[name];
    if (door) door.pivot.rotation.x = -0.98 * value * value * (3 - 2 * value); // 剪刀門：繞著前面的鉸鏈往上掀
  }

  /** V12 超跑：第一次開門時從車身切出兩扇剪刀門 */
  _cutSvj(car) {
    const { body } = car.model;
    const box = (side) => ({
      planes: [plane(side, 0.32, 0, 0.8), plane(-side, 0, 0, -1.03), plane(0, 0, 1, -0.8), plane(0, 0, -1, -0.32), plane(0, 1, 0, 0.24), plane(0, -1, 0, -1.02), plane(0, -1, 0.62, -0.98)],
    });
    const frames = [box(-1), box(1)];
    const doors = {};
    const inner = [-1, 1].map((side) => {
      const pivot = new Group();
      pivot.position.set(side * 0.9, 0.45, -0.8);
      const inside = new Group();
      inside.position.set(-side * 0.9, -0.45, 0.8);
      pivot.add(inside);
      body.add(pivot);
      doors[side < 0 ? 'FL' : 'FR'] = { pivot };
      return inside;
    });
    const done = new Map();
    for (const mesh of body.children.slice()) {
      if (!mesh.isMesh || mesh.position.lengthSq() > 1e-9) continue; // 儀表、螢幕不切
      let split = done.get(mesh.geometry);
      if (!split) {
        split = splitGeometry(mesh.geometry, frames);
        done.set(mesh.geometry, split);
      }
      split.doors.forEach((geometry, k) => {
        if (!geometry) return;
        const part = new Mesh(geometry, mesh.material);
        part.castShadow = mesh.castShadow;
        part.receiveShadow = mesh.receiveShadow;
        part.renderOrder = mesh.renderOrder;
        inner[k].add(part);
      });
      if (split.doors.some(Boolean)) {
        if (split.rest) mesh.geometry = split.rest;
        else mesh.visible = false;
      }
    }
    return doors;
  }

  /** 每格畫面：跟著車子；第一人稱坐在這台車上時 Cockpit 畫車廂 */
  sync() {
    const car = this.car;
    if (car?.spec.custom === 'p1' && Object.values(this.open).some((v) => v > 0.02)) {
      const { p1Car } = this.game;
      if (p1Car) p1Car.doorHold = Math.max(p1Car.doorHold, 0.12);
    }
    if (!this.body) return;
    const game = this.game;
    if (!this._usable(car)) {
      this.detach(); // 公車被打工拿去用了
      return;
    }
    this._show(!(game.cockpit.root.visible && game.cockpit.car === car && game.mode === 'driving' && game.view === 'first'));
    this.root.matrix.copy(car.bodyMatrix);
    this.root.matrixWorldNeedsUpdate = true;
    this.paint.color.set(car.color);
    const wheel = this.kit.wheel;
    if (wheel) {
      wheel.spin.rotation.z = (car.steer / (car.spec.maxSteer ?? 0.62)) * wheel.turns;
      wheel.spin.updateMatrix();
    }
  }
}
