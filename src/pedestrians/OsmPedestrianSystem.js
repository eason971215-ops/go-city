import { clamp, damp, dampAngle } from '../utils/math.js';
import { PedestrianSystem } from './PedestrianSystem.js';
import { OsmWalks } from './OsmWalks.js';

const SAMPLE = 5; // 沿著人行道每幾公尺放一個路線點
const MAX_ROUTE = 40; // 一次最多排幾個路線點（更長的人行道分段走）
const BAND_MIN = 0.3; // 走路時離路緣至少這麼遠
const BAND_EDGE = 0.3; // 離建築那一側至少這麼遠
const BAND_STEP = 0.04; // 走出範圍時，一格畫面最多拉回來多少公尺
const MIN_WALK_TIME = 6; // 綠燈至少還剩幾秒，才開始過馬路（和格子城市一樣）

export { OsmWalks };

/** 走在人行道的哪裡（離路緣幾公尺）：靠右走，右手邊是建築就走內側，是馬路就走外側 */
function insetOf(strip, dir, jitter) {
  const { width } = strip;
  if (strip.lane) return width - 0.45 + Math.min(0, jitter) * 0.3; // [北台灣] 沒有人行道的巷子：貼著路邊走
  const inner = strip.sign * dir > 0;
  if (strip.street) return clamp(width * (0.5 + (inner ? 1 : -1) * (0.08 + (jitter + 0.2) * 0.85)), 0.45, width - 0.45); // 徒步區：整條路都有人
  return clamp((inner ? width * 0.68 : width * 0.32) + jitter, 0.45, width - 0.45);
}

/**
 * 真實地圖的行人：沿著人行道散步、走到轉角決定轉彎或過斑馬線、等紅綠燈；
 * 閃車、被撞倒、爬起來、撐傘等等都和格子城市的行人一樣。
 */
export class OsmPedestrianSystem extends PedestrianSystem {
  constructor(options) {
    super(options);
    for (const ped of this.peds) {
      while (ped.route.length < MAX_ROUTE + 2) ped.route.push({ x: 0, z: 0 });
      ped.strip = null;
      ped.dir = 1;
      ped.corner = null;
      ped.came = null; // 從哪條人行道或斑馬線走到這個轉角的（不要馬上走回去）
      ped.more = false; // 人行道太長，這段路線走完還要繼續
      ped.crossTo = null;
      ped.crossForward = true;
      ped.crossShiftX = 0;
      ped.crossShiftZ = 0;
      ped.best = Infinity; // 離目前路線點最近到過多近（判斷是不是被擋住走不過去）
      ped.slow = 0;
    }
    this._proj = { s: 0, tx: 1, tz: 0, lateral: 0, inset: 0, distance: 0, strip: null };
    this._cand = { x: Infinity, z: Infinity, max: -1, version: -1, list: [], weights: null, total: 0 };
  }

  /** 走路；被車子或人擋住、一直走不到下一個點時，換一條路 */
  _stepWalk(ped, dt) {
    const wp = ped.wp;
    const target = ped.route[wp];
    const tx = target.x;
    const tz = target.z;
    super._stepWalk(ped, dt);
    if (ped.mode !== 'walk' || ped.wp !== wp || target.x !== tx || target.z !== tz) {
      ped.best = Infinity;
      ped.slow = 0;
      return;
    }
    const d = Math.hypot(tx - ped.position.x, tz - ped.position.z);
    if (d < ped.best - 0.3) {
      ped.best = d;
      ped.slow = 0;
    } else if ((ped.slow += dt) > 5) {
      ped.best = Infinity;
      ped.slow = 0;
      this._replan(ped);
    }
  }

  /** 走到路線的終點：決定下一步 */
  _arrive(ped) {
    if (ped.plan === 'side') {
      if (ped.more && ped.strip) {
        const pr = this.walks.project(ped.strip, ped.position.x, ped.position.z, this._proj);
        this._walkStrip(ped, ped.strip, ped.dir, pr.s);
      } else this._chooseAtCorner(ped);
    } else if (ped.plan === 'curb') {
      ped.mode = 'wait';
      ped.timer = -1;
    } else if (ped.plan === 'cross') {
      ped.came = ped.crossing;
      ped.corner = ped.crossTo;
      ped.crossing = null;
      this.stats.crossings++;
      this._chooseAtCorner(ped);
    } else this._replan(ped);
  }

  /** 在轉角：沿著另一條人行道走、或過斑馬線（不會馬上走回頭） */
  _chooseAtCorner(ped) {
    const corner = ped.corner;
    if (!corner) {
      this._replan(ped);
      return;
    }
    const options = this._options;
    options.length = 0;
    if (corner.A && corner.A !== ped.came) options.push(corner.A, 1);
    if (corner.B && corner.B !== ped.came) options.push(corner.B, 1);
    if (corner.links) for (const strip of corner.links) if (strip !== ped.came) options.push(strip, 1); // [北台灣] 行人徒步區的下一段
    if (ped.flee <= 0) for (const crossing of corner.crossings) if (crossing !== ped.came) options.push(crossing, 0.8);
    if (options.length === 0) {
      // [北台灣] 徒步區走到底：旁邊有人行道就走過去
      const next = corner.links && this.walks.leave(corner);
      if (next) {
        this._walkOnto(ped, next.strip, next.s, 0.6);
        return;
      }
      // 死路：往回走
      const back = ped.came ?? corner.A ?? corner.B;
      options.push(back, 1);
    }
    let total = 0;
    for (let k = 1; k < options.length; k += 2) total += options[k];
    let roll = this.rand.next() * total;
    let choice = options[0];
    for (let k = 0; k < options.length; k += 2) {
      roll -= options[k + 1];
      if (roll <= 0) {
        choice = options[k];
        break;
      }
    }
    if (choice.corners && choice.points) this._startCrossing(ped, choice);
    else {
      const atStart = choice.corners[0] === corner;
      this._walkStrip(ped, choice, atStart ? 1 : -1, atStart ? choice.s0 : choice.s1);
    }
  }

  /** 沿著人行道走到下一個轉角（靠右走：右手邊是建築就走內側，是馬路就走外側） */
  _walkStrip(ped, strip, dir, fromS) {
    const w = this.walks;
    const inset = insetOf(strip, dir, ped.laneJitter);
    const endS = dir > 0 ? strip.s1 : strip.s0;
    const remaining = Math.max(0, (endS - fromS) * dir);
    const count = Math.min(MAX_ROUTE, Math.ceil(remaining / SAMPLE));
    let n = 0;
    for (let i = 1; i <= count; i++) w.point(strip, fromS + dir * Math.min(remaining, i * SAMPLE), inset, ped.route[n++]);
    ped.more = count * SAMPLE < remaining - 0.01;
    if (!ped.more) {
      const corner = strip.corners[dir > 0 ? 1 : 0];
      ped.corner = corner;
      if (corner) {
        const hub = ped.route[n++];
        hub.x = corner.x;
        hub.z = corner.z;
      } else if (n === 0) w.point(strip, endS, inset, ped.route[n++]);
    }
    ped.strip = strip;
    ped.dir = dir;
    ped.came = strip;
    ped.routeLength = n;
    ped.wp = 0;
    ped.plan = 'side';
    ped.mode = 'walk';
    ped.crossing = null;
  }

  /** 走到斑馬線的路邊等紅綠燈 */
  _startCrossing(ped, crossing) {
    const forward = crossing.corners[0] === ped.corner;
    const pts = crossing.points;
    const first = forward ? pts[0] : pts[pts.length - 1];
    const second = forward ? pts[1] : pts[pts.length - 2];
    const dx = second[0] - first[0];
    const dz = second[1] - first[1];
    const length = Math.hypot(dx, dz) || 1;
    const ux = dx / length;
    const uz = dz / length;
    const along = this.rand.range(-0.8, 0.8); // 不要每個人都站在同一個點
    const back = this.rand.range(0, 0.35);
    ped.crossShiftX = -uz * along;
    ped.crossShiftZ = ux * along;
    const wait = ped.route[0];
    wait.x = first[0] + ped.crossShiftX - ux * back;
    wait.z = first[1] + ped.crossShiftZ - uz * back;
    ped.faceYaw = Math.atan2(-ux, -uz);
    ped.crossing = crossing;
    ped.crossForward = forward;
    ped.crossTo = forward ? crossing.corners[1] : crossing.corners[0];
    ped.came = crossing;
    ped.routeLength = 1;
    ped.wp = 0;
    ped.plan = 'curb';
    ped.mode = 'walk';
  }

  _stepWait(ped, dt) {
    const pos = ped.position;
    ped.vx = damp(ped.vx, ped.sepX * 0.6, 6, dt);
    ped.vz = damp(ped.vz, ped.sepZ * 0.6, 6, dt);
    // [車流] 等紅綠燈的人被旁邊的人擠開時，不要被擠下人行道：站到車道上的人，轉彎的車會一直停下來等他，
    // 整個路口跟著塞住（莊敬路 × 吳興街99巷 一台機車因此等了兩分多鐘）
    const walks = this.walks;
    const nx = pos.x + ped.vx * dt;
    const nz = pos.z + ped.vz * dt;
    if (walks.blockAt(nx, nz) || !walks.blockAt(pos.x, pos.z)) {
      pos.x = nx;
      pos.z = nz;
    } else {
      ped.vx = 0;
      ped.vz = 0;
    }
    if (ped.plan === 'curb' && !walks.blockAt(pos.x, pos.z)) {
      // 已經站到馬路上了：走回路邊等的地方
      const home = ped.route[0];
      const dx = home.x - pos.x;
      const dz = home.z - pos.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.05) {
        const step = Math.min(d, ped.walkSpeed * dt);
        pos.x += (dx / d) * step;
        pos.z += (dz / d) * step;
      }
    }
    ped.yaw = dampAngle(ped.yaw, ped.faceYaw, 5, dt);
    const crossing = ped.crossing;
    if (!crossing) {
      this._replan(ped);
      return;
    }
    // 綠燈亮了（而且剩下的時間夠走完）才過馬路；每個人反應快慢不同
    const left = this.lights.greenLeft(crossing.node, crossing.group);
    if (ped.timer < 0) {
      if (left >= MIN_WALK_TIME) ped.timer = this.rand.range(0.15, 1.1);
    } else if (left <= 2) ped.timer = -1;
    else {
      ped.timer -= dt;
      if (ped.timer <= 0) {
        // 踏出去之前先看一下：有車子正在轉彎開過來就再等等
        const fx = -Math.sin(ped.faceYaw);
        const fz = -Math.cos(ped.faceYaw);
        if (this._carComing(pos.x + fx * 3.5, pos.z + fz * 3.5, 2.2, pos.y) || this._carWaiting(crossing)) {
          ped.timer = 0.4;
          return;
        }
        const pts = crossing.points;
        let n = 0;
        for (let i = 1; i < pts.length; i++) {
          const q = pts[ped.crossForward ? i : pts.length - 1 - i];
          const r = ped.route[n++];
          r.x = q[0] + ped.crossShiftX;
          r.z = q[1] + ped.crossShiftZ;
        }
        const to = ped.crossTo;
        const hub = ped.route[n++];
        hub.x = to.x;
        hub.z = to.z;
        ped.routeLength = n;
        ped.wp = 0;
        ped.plan = 'cross';
        ped.mode = 'walk';
      }
    }
  }

  /** 斑馬線旁有車子為了讓行人已經等很久了：先讓車子過 */
  _carWaiting(crossing) {
    const pts = crossing.points;
    for (const car of this._cars) {
      const ai = car.ai;
      if (!ai || ai.blocked < 3) continue;
      const x = car.position.x;
      const z = car.position.z;
      for (let i = 0; i < pts.length - 1; i++) {
        const ax = pts[i][0];
        const az = pts[i][1];
        const dx = pts[i + 1][0] - ax;
        const dz = pts[i + 1][1] - az;
        const l2 = dx * dx + dz * dz || 1;
        const t = clamp(((x - ax) * dx + (z - az) * dz) / l2, 0, 1);
        if (Math.hypot(ax + dx * t - x, az + dz * t - z) < 9) return true;
      }
    }
    return false;
  }

  /** 從現在的位置重新找路：不在人行道上就先走回人行道；有危險時往遠離危險的方向走 */
  _replan(ped, awayX = NaN, awayZ = NaN) {
    const pos = ped.position;
    const near = this.walks.nearest(pos.x, pos.z, this._proj);
    const strip = near.strip;
    if (!strip) {
      ped.active = false; // 附近沒有人行道（不應該發生）：之後會被換到玩家附近
      return;
    }
    const s = near.s;
    if (near.inset < -0.6 || near.inset > strip.width + 0.6 || near.distance - Math.abs(near.lateral) > 1) {
      // 先走回人行道
      this._walkOnto(ped, strip, s, near.inset);
      return;
    }
    let dir = this.rand.chance(0.5) ? 1 : -1;
    if (Number.isFinite(awayX)) dir = near.tx * (pos.x - awayX) + near.tz * (pos.z - awayZ) > 0 ? 1 : -1;
    this._walkStrip(ped, strip, dir, s);
  }

  /** 走到人行道上的那一點，再決定往哪邊走 */
  _walkOnto(ped, strip, s, inset) {
    this.walks.point(strip, s, clamp(inset, 0.6, strip.width - 0.5), ped.route[0]);
    ped.strip = strip;
    ped.routeLength = 1;
    ped.wp = 0;
    ped.plan = 'return';
    ped.mode = 'walk';
    ped.crossing = null;
  }

  /** 人行道的範圍：不會走進建築，平常也不會踩下馬路 */
  _keepOnSidewalk(ped) {
    const strip = ped.strip;
    if (!strip || ped.plan === 'cross' || ped.plan === 'curb' || ped.plan === 'return') return;
    const pos = ped.position;
    const pr = this.walks.project(strip, pos.x, pos.z, this._proj);
    if (pr.s <= strip.s0 + 0.5 || pr.s >= strip.s1 - 0.5) return; // 轉角附近不限制
    if (pr.inset < -0.2 && ped.mode !== 'walk') return; // 閃車閃到馬路上了
    const lo = ped.mode === 'walk' ? BAND_MIN : 0;
    const hi = strip.width - BAND_EDGE;
    if (pr.inset >= lo && pr.inset <= hi) return;
    const p = this.walks.point(strip, pr.s, clamp(pr.inset, lo, hi), this._point);
    // 差得多的時候（剛從轉角斜著走過來）慢慢靠過去，不要一下子跳過去
    const dx = p.x - pos.x;
    const dz = p.z - pos.z;
    const k = Math.min(1, BAND_STEP / (Math.hypot(dx, dz) || 1));
    pos.x += dx * k;
    pos.z += dz * k;
  }

  /** 要閃人時往哪邊比較有空間：+1 右邊、-1 左邊（不要往建築或馬路那邊擠） */
  _freeSide(ped, dirX, dirZ) {
    const strip = ped.strip;
    if (!strip) return 1;
    const pr = this.walks.project(strip, ped.position.x, ped.position.z, this._proj);
    const inX = -pr.tz * strip.sign;
    const inZ = pr.tx * strip.sign;
    const rightIsInward = -dirZ * inX + dirX * inZ > 0;
    const goInward = strip.width - BAND_EDGE - pr.inset > pr.inset - BAND_MIN;
    return goInward === rightIsInward ? 1 : -1;
  }

  /** 玩家附近的人行道（玩家移動不到 10 公尺時沿用上次的結果） */
  _candidates(focus, maxDistance) {
    const cache = this._cand;
    const { walks } = this;
    const version = walks.version ?? 0; // [北台灣] 街道載入、拆掉
    if (cache.max === maxDistance && cache.version === version && Math.hypot(focus.x - cache.x, focus.z - cache.z) < 10) return cache.list;
    const list = walks.stripsNear(focus.x, focus.z, maxDistance, []).filter((strip) => strip.s1 - strip.s0 >= 4);
    Object.assign(cache, { x: focus.x, z: focus.z, max: maxDistance, version, list, weights: null, total: 0 });
    // [北台灣] 信義區外面：巷子裡人少、大馬路和老街人多，照著站得下幾個人來挑
    if (walks.capacity && !walks.inCore(focus.x, focus.z)) {
      cache.weights = list.map((strip) => (cache.total += walks.capacity(strip, focus.x, focus.z, maxDistance)));
    }
    return list;
  }

  /** [北台灣] 玩家附近最多幾個行人：信義區裡面不限制，外面看附近有多少人行道、巷子 */
  _room(focus) {
    this._candidates(focus, this.config.spawnMax);
    return this._cand.weights ? Math.round(this._cand.total) : this.peds.length;
  }

  _pick(list) {
    const { weights, total } = this._cand;
    if (!weights) return list[Math.floor(this.rand.next() * list.length)];
    const roll = this.rand.next() * total;
    let lo = 0;
    let hi = weights.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (weights[mid] > roll) hi = mid;
      else lo = mid + 1;
    }
    return list[lo];
  }

  _spawn(ped, focus, minDistance, maxDistance, hidden) {
    const list = this._candidates(focus, Math.min(maxDistance, 420));
    if (list.length === 0) return false;
    const w = this.walks;
    for (let attempt = 0; attempt < 30; attempt++) {
      const strip = this._pick(list);
      if (!this._cand.weights && !this.rand.chance(clamp((strip.s1 - strip.s0) / 50, 0.15, 1))) continue; // 長的人行道人比較多
      const s = this.rand.range(strip.s0 + 1.5, strip.s1 - 1.5);
      const dir = this.rand.chance(0.5) ? 1 : -1;
      const jitter = this.rand.range(-0.2, 0.2);
      const p = w.point(strip, s, insetOf(strip, dir, jitter), this._point);
      const distance = Math.hypot(p.x - focus.x, p.z - focus.z);
      if (distance < minDistance || distance > maxDistance) continue;
      if (this._crowded(ped, p.x, p.z)) continue;
      if (hidden && this.view.visible(p.x, w.groundAt(p.x, p.z) + 1.2, p.z)) continue;
      this._place(ped, strip, dir, s, jitter, p.x, p.z);
      return true;
    }
    return false;
  }

  _place(ped, strip, dir, s, laneJitter, x, z) {
    const cfg = this.config;
    const rand = this.rand;
    ped.active = true;
    ped.position.x = x;
    ped.position.y = this.walks.groundAt(x, z);
    ped.position.z = z;
    ped.vx = 0;
    ped.vz = 0;
    ped.vy = 0;
    ped.flee = 0;
    ped.fall = 0;
    ped.timer = 0;
    ped.stuck = 0;
    ped.mode = 'walk';
    ped.laneJitter = laneJitter;
    ped.look = this._newLook(ped);
    ped.walkSpeed = rand.range(cfg.walkSpeed[0], cfg.walkSpeed[1]) * (ped.look.phone ? 0.85 : 1);
    ped.runSpeed = rand.range(cfg.runSpeed[0], cfg.runSpeed[1]);
    ped.alert = rand.range(0.7, 1.4);
    ped.phase = rand.range(0, Math.PI * 2);
    ped.breath = rand.range(0, Math.PI * 2);
    ped.move = 0;
    ped.run = 0;
    ped.umbrella = ped.look.umbrella && this.rain > 0.1 ? 1 : 0;
    this.crowd.setLook(ped.index, ped.look);
    this._walkStrip(ped, strip, dir, s);
    const next = ped.route[0];
    ped.yaw = Math.atan2(-(next.x - x), -(next.z - z));
  }
}
