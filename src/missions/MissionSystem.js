import { createRandom } from '../utils/random.js';
import { planRoute, routeLength } from '../ui/Minimap.js';
import { Beacon } from './Beacon.js';

const JOBS = {
  delivery: { title: '送貨任務', color: '#ffc247', label: '$' },
  race: { title: '街頭競速', color: '#ff5d5d', label: '★' },
};
const TARGET_COLOR = '#4fb4ff';
const CHECKPOINT_COLOR = '#ff5d5d';
const JOB_LAYOUT = ['delivery', 'race', 'delivery', 'race', 'delivery'];
const JOB_RADIUS = 4.5; // 走進或開進這麼近就開始任務
const STOP_SPEED = 8; // 開車時要慢到這個速度以下（公尺／秒，約 29 km/h）才算停進標記
const CHECKPOINT_RADIUS = 10;
const PASSIVE_GRACE = 0.5; // [搭乘] 下車後這段時間（秒）碰到的光柱算是被載過來的
const RACE_CHECKPOINTS = 6;
const RACE_EXIT_GRACE = 5; // 競速中下車，幾秒內沒回到車上就失敗
const ROUTE_INTERVAL = 0.4; // GPS 路線多久重算一次

/**
 * 任務：城市裡散布著任務標記（小地圖上也看得到），走進去或開進去就開始。
 * - 送貨（$）：在時間內把包裹送到藍色標記；越早送到獎金越多
 * - 街頭競速（★，要開車）：在時間內依序開過 6 個紅色檢查點
 * 賺到的錢交給 earn(獎金)（PlayerLife 會存檔，下次打開遊戲還在）。
 *
 * [打工] 真實地圖（信義區）用的是子類別 OsmMissions：它換掉找地點（_spotNear、_spotAwayFrom、_deliveryTarget、
 * _raceCourse）、規劃路線（_plan）、放標記（_setMarkers）和算競速距離（_courseDistance）的方法。
 * 地點可以有高度 y、檢查點可以有自己的半徑 radius；setBlocked(true) 時收起光柱、不開始任務（做打工的時候）。
 */
export class MissionSystem {
  constructor({ scene, layout, hud, minimap, seed, sound = () => {}, earn = () => {} }) {
    this.scene = scene;
    this.layout = layout;
    this.hud = hud;
    this.minimap = minimap;
    this.sound = sound; // 提示音：start、checkpoint、success、fail
    this.earn = earn; // 完成任務領獎金
    this.rand = createRandom(seed);
    this.jobs = []; // { type, x, z, beacon }
    this.active = null; // 進行中的任務
    this.stats = { completed: 0, failed: 0 };
    this._routeTimer = 0;
    this._cooldown = 0;
    this._beacons = [];
    this.targetBeacon = new Beacon(scene, TARGET_COLOR);
    this.nextBeacon = new Beacon(scene, CHECKPOINT_COLOR);
    // [打工] 時間限制：送貨 = 路線長 ÷ deliverySpeed + deliveryExtra 秒；競速 = 路線長 ÷ raceSpeed + raceExtra 秒
    this.pace = { deliverySpeed: 9.5, deliveryExtra: 30, raceSpeed: 13, raceExtra: 15 };
    this.blocked = false; // [打工] 做打工的時候：光柱收起來、不會開始任務
    this.passive = false; // [搭乘] 自動駕駛、搭車、開飛機：光柱還在，但經過不會參加
    this._passiveGoal = null;
    this._passiveGrace = 0;
    this._carried = new Set(); // [搭乘] 被載到裡面的光柱：離開再進去才會開始
  }

  /** 遊戲開始時放好任務標記：第一個送貨任務就在出生點附近 */
  populate(spawn) {
    JOB_LAYOUT.forEach((type, index) => {
      const spot = index === 0 ? this._spotNear(spawn.x, spawn.z, 30, 90) : this._spotAwayFrom(spawn.x, spawn.z, 140);
      if (spot) this._addJob(type, spot);
    });
    this._refreshMarkers();
  }

  /** 每格畫面呼叫；player：{ x, z, driving, speed } */
  update(dt, player, running) {
    Beacon.tick(dt);
    if (!running) return;
    this._cooldown = Math.max(0, this._cooldown - dt);
    if (this.active) this._updateActive(dt, player);
    else {
      this._updateCarried(dt, player);
      if (this._cooldown <= 0 && !this.blocked) this._checkJobs(player);
    }
  }

  /**
   * [搭乘] 不是自己在走路、開車（自動駕駛、坐公車捷運、當乘客、開飛機）：經過光柱不會參加任務。
   * goal { x, z }：玩家特地選來當自動駕駛目的地的任務光柱，到了還是會開始
   */
  setPassive(value, goal = null) {
    if (this.passive && !value) this._passiveGrace = PASSIVE_GRACE;
    this.passive = value;
    if (value) this._passiveGoal = goal; // 結束以後先留著：到達的那一刻剛好換回自己開，也要能開始
  }

  _isPassiveGoal(job) {
    const goal = this._passiveGoal;
    return goal !== null && Math.hypot(goal.x - job.x, goal.z - job.z) < 1;
  }

  /** [搭乘] 下車、結束自動駕駛的地方剛好在光柱裡：先記下來，離開以後才能參加 */
  _updateCarried(dt, player) {
    if (this.passive) return;
    const arriving = this._passiveGrace > 0;
    this._passiveGrace -= dt;
    if (!arriving && this._carried.size === 0) return;
    for (const job of this.jobs) {
      const inside = Math.hypot(player.x - job.x, player.z - job.z) <= JOB_RADIUS;
      if (!inside) this._carried.delete(job);
      else if (arriving && !this._isPassiveGoal(job)) this._carried.add(job);
    }
  }

  // ---------- 開始任務 ----------

  _checkJobs(player) {
    for (const job of this.jobs) {
      if (Math.hypot(player.x - job.x, player.z - job.z) > JOB_RADIUS) continue;
      if (this.passive && !this._isPassiveGoal(job)) continue; // [搭乘]
      if (this._carried.has(job)) continue; // [搭乘]
      if (job.type === 'race' && !player.driving) {
        this._notice('街頭競速要開車才能參加：找一台車再開進紅色標記', 2600);
        this._cooldown = 3;
        return;
      }
      if (player.driving && Math.abs(player.speed) > STOP_SPEED * 1.5) return; // 開太快只是路過
      this._removeJob(job);
      this._showJobs(false); // 任務進行中先把其他任務標記藏起來
      const started = job.type === 'delivery' ? this._startDelivery(job, player) : this._startRace(job, player);
      if (started === false) {
        // [打工] 找不到目的地或路線（真實地圖偶爾會）：任務放回原處
        this._addJob(job.type, job);
        this._showJobs(true);
        this._refreshMarkers();
        this._notice('這個任務現在找不到路線，換一個試試', 2600);
        this._cooldown = 3;
      }
      return;
    }
  }

  _startDelivery(job, player) {
    const target = this._deliveryTarget(job.x, job.z);
    const path = target ? this._plan(job.x, job.z, target.x, target.z, player) : null; // [打工] _plan、找不到就不開始
    if (!path) return false;
    const distance = routeLength(path);
    const time = Math.round(distance / this.pace.deliverySpeed + this.pace.deliveryExtra);
    this.active = { type: 'delivery', target, time, total: time, distance, reward: 120 + Math.round(distance * 0.45) };
    this.targetBeacon.show(target.x, target.y ?? 0, target.z, TARGET_COLOR);
    this._notice(`送貨任務開始！把包裹在 ${formatTime(time)} 內送到藍色標記`, 3200);
    this.sound('start');
    this._refresh(player);
  }

  _startRace(job, player) {
    const checkpoints = this._raceCourse(job.x, job.z);
    if (!checkpoints) return false; // [打工] 真實地圖找不到路線
    const distance = this._courseDistance(player, checkpoints);
    const time = Math.round(distance / this.pace.raceSpeed + this.pace.raceExtra);
    this.active = { type: 'race', checkpoints, index: 0, time, total: time, distance, offFoot: 0, reward: 250 + Math.round(distance * 0.3) };
    this._notice(`街頭競速開始！${formatTime(time)} 內依序開過 ${checkpoints.length} 個紅色檢查點`, 3200);
    this.sound('start');
    this._showCheckpoint();
    this._refresh(player);
  }

  // ---------- 進行中的任務 ----------

  _updateActive(dt, player) {
    const mission = this.active;
    mission.time -= dt;
    if (mission.time <= 0) {
      this._finish(false, mission.type === 'delivery' ? '時間到，送貨失敗了' : '時間到，競速失敗了');
      return;
    }

    if (mission.type === 'delivery') {
      const { target } = mission;
      const distance = Math.hypot(player.x - target.x, player.z - target.z);
      if (distance <= (target.radius ?? JOB_RADIUS)) {
        if (!player.driving || Math.abs(player.speed) <= STOP_SPEED) {
          const bonus = Math.round(mission.time * 3);
          this._finish(true, `送達！獲得 $${mission.reward}（提早 ${Math.floor(mission.time)} 秒，加 $${bonus}）`, mission.reward + bonus);
          return;
        }
        mission.hint = '減速停進藍色標記裡';
      } else mission.hint = null;
    } else {
      // 競速：下車太久就失敗
      mission.offFoot = player.driving ? 0 : mission.offFoot + dt;
      if (mission.offFoot > RACE_EXIT_GRACE) {
        this._finish(false, '離開車子太久，競速失敗了');
        return;
      }
      const checkpoint = mission.checkpoints[mission.index];
      if (Math.hypot(player.x - checkpoint.x, player.z - checkpoint.z) <= (checkpoint.radius ?? CHECKPOINT_RADIUS)) {
        mission.index++;
        if (mission.index >= mission.checkpoints.length) {
          const bonus = Math.round(mission.time * 8);
          this._finish(true, `抵達終點！獲得 $${mission.reward}（剩 ${Math.floor(mission.time)} 秒，加 $${bonus}）`, mission.reward + bonus);
          return;
        }
        this._showCheckpoint();
        this._routeTimer = 0;
        this.sound('checkpoint');
      }
    }

    this._routeTimer -= dt;
    if (this._routeTimer <= 0) {
      this._routeTimer = ROUTE_INTERVAL;
      this._refresh(player);
    } else this._updatePanel(player);
  }

  _finish(success, message, reward = 0) {
    const mission = this.active;
    this.active = null;
    this.targetBeacon.hide();
    this.nextBeacon.hide();
    this._showJobs(true);
    this.minimap.route = null;
    this.hud.setMission(null);
    if (success) {
      this.stats.completed++;
      this.earn(reward);
    } else this.stats.failed++;
    this.sound(success ? 'success' : 'fail');
    this._notice(message, 3600);
    this._cooldown = 4; // 結束後幾秒內不會馬上開始下一個任務
    // 補一個同類型的新任務，放在離這裡遠一點的地方
    const from = mission.type === 'delivery' ? mission.target : mission.checkpoints[mission.checkpoints.length - 1];
    const spot = this._spotAwayFrom(from.x, from.z, 150);
    if (spot) this._addJob(mission.type, spot);
    this._refreshMarkers();
  }

  _showCheckpoint() {
    const { checkpoints, index } = this.active;
    const current = checkpoints[index];
    this.nextBeacon.show(current.x, current.y ?? 0, current.z, CHECKPOINT_COLOR);
    const after = checkpoints[index + 1];
    if (after) this.targetBeacon.show(after.x, after.y ?? 0, after.z, '#7a2d2d');
    else this.targetBeacon.hide();
  }

  /** 更新小地圖的路線、標記和畫面上的任務說明 */
  _refresh(player) {
    const mission = this.active;
    if (!mission) return;
    const goal = mission.type === 'delivery' ? mission.target : mission.checkpoints[mission.index];
    this.minimap.route = this._plan(player.x, player.z, goal.x, goal.z, player);
    mission.remaining = this.minimap.route ? routeLength(this.minimap.route) : Math.hypot(goal.x - player.x, goal.z - player.z);
    if (mission.type === 'delivery') {
      this._setMarkers([{ x: goal.x, z: goal.z, color: TARGET_COLOR, label: '▼' }]);
    } else {
      this._setMarkers(
        mission.checkpoints
          .slice(mission.index, mission.index + 2)
          .map((c, k) => ({ x: c.x, z: c.z, color: k === 0 ? CHECKPOINT_COLOR : '#8a3a3a', label: String(mission.index + k + 1) })),
      );
    }
    this._updatePanel(player);
  }

  _updatePanel() {
    const mission = this.active;
    const meters = Math.round(mission.remaining ?? 0);
    let text;
    if (mission.type === 'delivery') {
      text = mission.hint ?? `把包裹送到藍色標記（還有 ${meters} 公尺）`;
    } else {
      text = `檢查點 ${mission.index + 1} / ${mission.checkpoints.length}（還有 ${meters} 公尺）`;
      if (mission.offFoot > 0) text = `快回到車上！${Math.ceil(RACE_EXIT_GRACE - mission.offFoot)} 秒後失敗`;
    }
    this.hud.setMission({
      title: JOBS[mission.type].title,
      text,
      time: formatTime(mission.time),
      warn: mission.time < 10,
    });
  }

  _refreshMarkers() {
    if (this.active) return;
    this._setMarkers(this.blocked ? [] : this.jobs.map((job) => ({ x: job.x, z: job.z, color: JOBS[job.type].color, label: JOBS[job.type].label })));
  }

  // ---------- [打工] 子類別（OsmMissions）會換掉的方法 ----------

  /** 從 (fx, fz) 到 (tx, tz) 的路線 [[x, z], ...]；找不到回傳 null */
  _plan(fx, fz, tx, tz) {
    return planRoute(this.layout, fx, fz, tx, tz);
  }

  /** 小地圖上的任務標記 */
  _setMarkers(list) {
    this.minimap.markers = list;
  }

  /** 競速路線的長度（棋盤城市：一段一段直走） */
  _courseDistance(player, checkpoints) {
    let distance = 0;
    let lastX = player.x;
    let lastZ = player.z;
    for (const c of checkpoints) {
      distance += Math.abs(c.x - lastX) + Math.abs(c.z - lastZ);
      lastX = c.x;
      lastZ = c.z;
    }
    return distance;
  }

  /** [打工] 做打工的時候（JobSystem）：收起光柱和標記、不會開始任務 */
  setBlocked(value) {
    if (value === this.blocked) return;
    this.blocked = value;
    if (this.active) return;
    this._showJobs(!value);
    this._refreshMarkers();
  }

  /** [打工] 放棄進行中的任務（打工選單） */
  abandon() {
    if (this.active) this._finish(false, '放棄任務了');
  }

  _notice(message, duration) {
    this.hud.showToast(message, duration);
  }

  // ---------- 任務地點 ----------

  _addJob(type, spot) {
    // 重複使用沒在用的標記（不用每次都新建）
    const beacon = this._beacons.find((b) => !this.jobs.some((j) => j.beacon === b)) ?? new Beacon(this.scene, JOBS[type].color);
    if (!this._beacons.includes(beacon)) this._beacons.push(beacon);
    beacon.show(spot.x, spot.y ?? 0, spot.z, JOBS[type].color);
    if (this.blocked) beacon.hide(); // [打工]
    this.jobs.push({ type, x: spot.x, z: spot.z, y: spot.y ?? 0, beacon });
  }

  _showJobs(visible) {
    for (const job of this.jobs) {
      if (visible && !this.blocked) job.beacon.show(job.x, job.y ?? 0, job.z, JOBS[job.type].color);
      else job.beacon.hide();
    }
  }

  _removeJob(job) {
    job.beacon.hide();
    this._carried.delete(job); // [搭乘]
    this.jobs.splice(this.jobs.indexOf(job), 1);
    this._setMarkers([]);
  }

  /** 路邊的一個點（在馬路上、靠近路緣，車子和行人都到得了） */
  _roadside(block, side, along) {
    const offset = 1.3;
    switch (side) {
      case 0:
        return { x: block.minX + along, z: block.minZ - offset };
      case 1:
        return { x: block.maxX + offset, z: block.minZ + along };
      case 2:
        return { x: block.minX + along, z: block.maxZ + offset };
      default:
        return { x: block.minX - offset, z: block.minZ + along };
    }
  }

  _randomSpot() {
    const { highway } = this.layout;
    let spot = null;
    for (let i = 0; i < 20; i++) {
      const block = this.rand.pick(this.layout.blocks);
      const size = block.maxX - block.minX;
      spot = this._roadside(block, this.rand.int(0, 3), this.rand.range(12, size - 12));
      // 不放在高架橋正下方：光柱會穿過橋面，在橋上開過去也會誤觸
      if (!highway || !highway.covers(spot.x, spot.z, 4)) return spot;
    }
    return spot;
  }

  _farFromJobs(spot, minimum) {
    return this.jobs.every((job) => Math.hypot(job.x - spot.x, job.z - spot.z) >= minimum);
  }

  _spotNear(x, z, min, max) {
    for (let i = 0; i < 400; i++) {
      const spot = this._randomSpot();
      const d = Math.hypot(spot.x - x, spot.z - z);
      if (d >= min && d <= max) return spot;
    }
    return this._randomSpot();
  }

  _spotAwayFrom(x, z, minimum) {
    for (let i = 0; i < 200; i++) {
      const spot = this._randomSpot();
      if (Math.hypot(spot.x - x, spot.z - z) >= minimum && this._farFromJobs(spot, 110)) return spot;
    }
    return this._randomSpot();
  }

  _deliveryTarget(x, z) {
    let best = null;
    for (let i = 0; i < 60; i++) {
      const spot = this._randomSpot();
      const length = routeLength(planRoute(this.layout, x, z, spot.x, spot.z));
      if (length >= 280 && length <= 650) return spot;
      if (!best || Math.abs(length - 450) < Math.abs(best.length - 450)) best = { ...spot, length };
    }
    return best;
  }

  /** 競速路線：從最近的路口出發，每次往前、左或右開 1～2 個街區（不迴轉） */
  _raceCourse(x, z) {
    const { roadX, roadZ } = this.layout;
    const nearest = (list, value) => list.reduce((best, v, k) => (Math.abs(v - value) < Math.abs(list[best] - value) ? k : best), 0);
    let i = nearest(roadX, x);
    let j = nearest(roadZ, z);
    let last = null;
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const course = [];
    for (let n = 0; n < RACE_CHECKPOINTS; n++) {
      const options = directions.filter(([di, dj]) => {
        if (last && di === -last[0] && dj === -last[1]) return false;
        return i + di >= 0 && i + di < roadX.length && j + dj >= 0 && j + dj < roadZ.length;
      });
      const [di, dj] = this.rand.pick(options);
      let steps = this.rand.int(1, 2);
      while (steps > 1 && !(i + di * steps >= 0 && i + di * steps < roadX.length && j + dj * steps >= 0 && j + dj * steps < roadZ.length)) steps--;
      i += di * steps;
      j += dj * steps;
      last = [di, dj];
      course.push({ x: roadX[i], z: roadZ[j] });
    }
    return course;
  }
}

function formatTime(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
