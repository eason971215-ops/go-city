import { routeLength } from '../ui/Minimap.js';
import { MissionSystem } from './MissionSystem.js';

/**
 * [打工] 真實地圖（信義區）的送貨（$）、街頭競速（★）任務：玩法和棋盤城市的 MissionSystem 一樣，
 * 只是地點都在真的道路旁邊、路線沿著真的道路（Navigation 的 GraphRouter）。
 *
 * - 任務光柱放在路邊（RoadSpots），離玩家 200～650 公尺；玩家走遠了（超過 900 公尺），光柱會搬到玩家附近
 * - 送貨：目的地是 280～650 公尺外的路邊（照走路路線算），時間 = 路線長 ÷ 8.5 + 40 秒
 * - 競速：6 個檢查點放在道路中間，每個相隔 140～300 公尺、大致往前（不會叫你迴轉），
 *   盡量選大馬路；時間 = 開車路線長 ÷ 12 + 20 秒
 * - 標記不放 minimap.markers（信義區的超跑標記每格畫面都會蓋掉它），改放 markerList，由 JobSystem 交給 minimap.jobs
 * - setBlocked(true)：做打工的時候收起光柱、不會開始任務
 *
 * options 除了 MissionSystem 的那些，還要：spots（RoadSpots）、router（GraphRouter）、
 *   forward()（開車時的車頭方向 { x, z }，規劃路線時優先往前開）
 */

const RACE_CHECKPOINTS = 6;
const SPREAD_MIN = 200; // 任務光柱離玩家多遠
const SPREAD_MAX = 650;
const RELOCATE_DISTANCE = 900; // 光柱離玩家超過這麼遠就搬過來
const RELOCATE_INTERVAL = 5;

export class OsmMissions extends MissionSystem {
  constructor(options) {
    super(options);
    this.spots = options.spots;
    this.router = options.router;
    this.forward = options.forward ?? (() => null);
    this.markerList = [];
    this.pace = { deliverySpeed: 8.5, deliveryExtra: 40, raceSpeed: 12, raceExtra: 20 };
    this._player = { x: 0, z: 0 };
    this._relocateTimer = RELOCATE_INTERVAL;
  }

  populate(spawn) {
    this._player.x = spawn.x;
    this._player.z = spawn.z;
    super.populate(spawn);
  }

  update(dt, player, running) {
    this._player.x = player.x;
    this._player.z = player.z;
    super.update(dt, player, running);
    if (!running || this.active) return;
    this._relocateTimer -= dt;
    if (this._relocateTimer > 0) return;
    this._relocateTimer = RELOCATE_INTERVAL;
    let moved = false;
    for (const job of this.jobs) {
      if (Math.hypot(job.x - player.x, job.z - player.z) < RELOCATE_DISTANCE) continue;
      const spot = this._spotAwayFrom(player.x, player.z, SPREAD_MIN);
      if (!spot) continue;
      job.x = spot.x;
      job.y = spot.y;
      job.z = spot.z;
      moved = true;
    }
    if (moved) {
      this._showJobs(!this.blocked);
      this._refreshMarkers();
    }
  }

  /** 最近的任務光柱 → { job, d }（打工選單的「導航過去」） */
  nearestJob(x, z) {
    if (this.active || this.blocked) return null;
    let best = null;
    for (const job of this.jobs) {
      const d = Math.hypot(job.x - x, job.z - z);
      if (!best || d < best.d) best = { job, d };
    }
    return best;
  }

  // ---------- 給 MissionSystem 用的 ----------

  _plan(fx, fz, tx, tz, player = null) {
    const driving = player ? player.driving : true;
    return this.router.route(fx, fz, tx, tz, driving, driving ? this.forward() : null);
  }

  _setMarkers(list) {
    this.markerList = list;
  }

  _courseDistance(player, checkpoints) {
    let total = 0;
    for (const c of checkpoints) total += c.leg;
    return total;
  }

  /** 路邊的位置 → 任務地點 { x, y, z } */
  _toSpot(spot) {
    return { x: spot.x, y: spot.y, z: spot.z };
  }

  _spotNear(x, z, min, max) {
    const spot = this.spots.sample(x, z, min, max, this.rand, { rank: 2 });
    return spot ? this._toSpot(spot) : this._spotAwayFrom(x, z, 0);
  }

  /** 離 (x, z) 至少 minimum 公尺、離玩家 200～650 公尺、和其他任務光柱至少隔 110 公尺 */
  _spotAwayFrom(x, z, minimum) {
    const anchor = this._player;
    for (const far of [110, 60]) {
      const spot = this.spots.sample(anchor.x, anchor.z, SPREAD_MIN, SPREAD_MAX, this.rand, {
        rank: 2,
        test: (s) => Math.hypot(s.x - x, s.z - z) >= minimum && this._farFromJobs(s, far),
      });
      if (spot) return this._toSpot(spot);
    }
    return null;
  }

  /** 送貨的目的地：照走路路線 280～650 公尺外的路邊 */
  _deliveryTarget(x, z) {
    let best = null;
    for (let i = 0; i < 8; i++) {
      const spot = this.spots.sample(x, z, 200, 520, this.rand, { rank: 2 });
      if (!spot) continue;
      const path = this.router.route(x, z, spot.x, spot.z, false);
      if (!path) continue;
      const length = routeLength(path);
      if (length >= 280 && length <= 650) return this._toSpot(spot);
      if (!best || Math.abs(length - 450) < Math.abs(best.length - 450)) best = { ...this._toSpot(spot), length };
    }
    return best;
  }

  /**
   * 競速路線：6 個檢查點（道路中間），每個相隔 140～300 公尺、不往回開；盡量選大馬路。
   * 每個檢查點記下從上一個點開過去的路線長（leg），算時間用。找不到 3 個以上回傳 null。
   */
  _raceCourse(x, z) {
    const course = [];
    let px = x;
    let pz = z;
    let dirX = 0;
    let dirZ = 0;
    const forward = this.forward();
    if (forward) {
      dirX = forward.x;
      dirZ = forward.z;
    }
    for (let n = 0; n < RACE_CHECKPOINTS; n++) {
      let found = null;
      let tests = 0;
      for (const rank of [3, 3, 2]) {
        found = this.spots.sample(px, pz, 140, 300, this.rand, {
          rank,
          tries: 40,
          test: (s) => {
            const dx = s.cx - px;
            const dz = s.cz - pz;
            const d = Math.hypot(dx, dz);
            if ((dirX !== 0 || dirZ !== 0) && (dx * dirX + dz * dirZ) / d < -0.1) return false; // 不要往回開
            if (course.some((c) => Math.hypot(c.x - s.cx, c.z - s.cz) < 90)) return false;
            if (Math.hypot(s.cx - x, s.cz - z) < 60 && n > 0) return false;
            const path = this.router.route(px, pz, s.cx, s.cz, true, n === 0 ? forward : { x: dirX, z: dirZ });
            if (!path) return false;
            const length = routeLength(path);
            tests++;
            if (length > d * (tests > 6 ? 3.2 : 2.2)) return false; // 繞太遠的不要（試太多次就放寬）
            s.leg = length;
            return true;
          },
        });
        if (found) break;
      }
      if (!found) break;
      const c = { x: found.cx, z: found.cz, y: this.spots.groundAt(found.cx, found.cz), radius: Math.max(10, found.half + 2), leg: found.leg };
      const d = Math.hypot(c.x - px, c.z - pz) || 1;
      dirX = (c.x - px) / d;
      dirZ = (c.z - pz) / d;
      course.push(c);
      px = c.x;
      pz = c.z;
    }
    return course.length >= 3 ? course : null;
  }
}
