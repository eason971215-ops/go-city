/**
 * [多人連線] 別人的車怎麼動才順：把收到的位置照「他送出的時間」排好，晚一點點（約 0.1 秒）播放，
 * 兩個位置中間用速度補成平滑的曲線。網路忽快忽慢時自動多等一下，暫時沒收到就照原本的速度往前滑一小段。
 *
 * 以前是每收到一次就往新位置靠過去，速度會一下快一下慢，坐在車上的人看起來車子一直抽搐。
 */
const MIN_DELAY = 70; // 最少晚幾毫秒播放
const MAX_DELAY = 400;
const COAST = 300; // 沒有新資料時最多往前滑多久（毫秒）
const JUMP = 30; // 兩次位置差這麼多公尺（而且不是開過去的）：直接跳過去
const KEEP = 40;

const turn = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

export class Track {
  constructor() {
    this.pose = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vz: 0, yawRate: 0, steer: 0 };
    this.reset();
  }

  reset() {
    this.list = [];
    this.offset = null; // 我的時間 - 他的時間（取最小的，等於延遲最短的那次）
    this.gap = 100; // 他平常隔多久傳一次
    this.late = 0; // 最近晚到最多多久
    this.delay = null;
    this._at = 0;
    this._raw = null;
    this._fix = { x: 0, z: 0, yaw: 0 }; // 斷了一下又恢復時，和正確位置的差距：慢慢補回來
  }

  /** ts：他送出的時間（毫秒）；now：我收到的時間 */
  push(s, now) {
    const t = Number.isFinite(s.ts) ? s.ts : now;
    const last = this.list.at(-1);
    if (last && t <= last.t) return;
    const p = { t, x: s.x, y: s.y, z: s.z, yaw: s.yaw, vx: s.vx ?? null, vz: s.vz ?? null, steer: s.sr ?? 0 };
    if (last) {
      const dt = (t - last.t) / 1000;
      const d = Math.hypot(p.x - last.x, p.z - last.z);
      if (d > JUMP && d > dt * 120) this.reset(); // 傳送、重生
      else if (dt < 1) this.gap += (dt * 1000 - this.gap) * 0.1;
    }
    const offset = now - t;
    if (this.offset === null || offset < this.offset) this.offset = offset;
    else this.offset += Math.min(0.5, offset - this.offset); // 兩邊的時鐘快慢不一樣：慢慢跟上
    this.late = Math.max(offset - this.offset, this.late * 0.985);
    this.list.push(p);
    if (this.list.length > KEEP) this.list.shift();
  }

  /** 現在該畫在哪裡；還沒收到過是 null。同一格呼叫幾次都一樣 */
  sample(now) {
    const dt = Math.min(0.1, Math.max(0, now - this._at) / 1000);
    const was = this._raw;
    const p = this._play(now);
    if (!p) return null;
    const raw = { x: p.x, z: p.z, yaw: p.yaw, vx: p.vx, vz: p.vz };
    const fix = this._fix;
    if (was && dt > 0) {
      const ex = was.x + was.vx * dt - raw.x;
      const ez = was.z + was.vz * dt - raw.z;
      const off = Math.hypot(ex, ez);
      if (off > 0.6 && off < JUMP) {
        fix.x += ex;
        fix.z += ez;
        fix.yaw += turn(raw.yaw, was.yaw);
      } else if (off >= JUMP) fix.x = fix.z = fix.yaw = 0;
      const keep = Math.exp(-4 * dt);
      fix.x *= keep;
      fix.z *= keep;
      fix.yaw *= keep;
    }
    if (dt > 0 || !was) this._raw = raw;
    p.x += fix.x;
    p.z += fix.z;
    p.yaw += fix.yaw;
    return p;
  }

  _play(now) {
    const { list, pose } = this;
    if (!list.length) return null;
    const want = Math.min(MAX_DELAY, Math.max(MIN_DELAY, this.gap * 1.3 + this.late));
    const step = Math.min(100, Math.max(0, now - this._at));
    this._at = now;
    // 延遲慢慢調整：車子只會快或慢一點點，看不出來
    if (this.delay === null) this.delay = want;
    else this.delay += Math.max(-step * 0.03, Math.min(step * 0.08, want - this.delay));
    this._offset = this._offset === undefined || Math.abs(this._offset - this.offset) > 250 ? this.offset : this._offset + Math.max(-step * 0.05, Math.min(step * 0.05, this.offset - this._offset));
    const t = now - this._offset - this.delay;

    let i = list.length - 1;
    while (i > 0 && list[i].t > t) i--;
    const a = list[i];
    const b = list[i + 1];
    if (!b || t <= a.t) {
      // 還沒有下一個位置：照原本的速度往前滑，越滑越慢
      const prev = list[i - 1];
      const ahead = Math.min(COAST, Math.max(0, t - a.t));
      const k = 1 - ahead / COAST;
      const s = (ahead - (ahead * ahead) / (2 * COAST)) / 1000;
      const [vx, vz] = velocity(a, prev, b);
      const rate = prev && a.t - prev.t < 1000 ? (turn(prev.yaw, a.yaw) / (a.t - prev.t)) * 1000 : 0;
      return Object.assign(pose, { x: a.x + vx * s, y: a.y, z: a.z + vz * s, yaw: a.yaw + rate * s, vx: vx * k, vz: vz * k, yawRate: rate * k, steer: a.steer });
    }
    const h = (b.t - a.t) / 1000;
    const u = (t - a.t) / 1000 / h;
    const [ax, az] = velocity(a, list[i - 1], b);
    const [bx, bz] = velocity(b, a, list[i + 2]);
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = (u3 - 2 * u2 + u) * h;
    const h01 = 3 * u2 - 2 * u3;
    const h11 = (u3 - u2) * h;
    const d00 = (6 * u2 - 6 * u) / h;
    const d10 = 3 * u2 - 4 * u + 1;
    const d11 = 3 * u2 - 2 * u;
    const dy = turn(a.yaw, b.yaw);
    pose.x = h00 * a.x + h10 * ax + h01 * b.x + h11 * bx;
    pose.z = h00 * a.z + h10 * az + h01 * b.z + h11 * bz;
    pose.vx = d00 * (a.x - b.x) + d10 * ax + d11 * bx;
    pose.vz = d00 * (a.z - b.z) + d10 * az + d11 * bz;
    pose.y = a.y + (b.y - a.y) * u;
    pose.yaw = a.yaw + dy * u;
    pose.yawRate = dy / h;
    pose.steer = a.steer + (b.steer - a.steer) * u;
    return pose;
  }
}

/** 他傳來的速度；舊版沒有傳就用前後兩個位置算 */
function velocity(p, before, after) {
  if (p.vx !== null && p.vz !== null) return [p.vx, p.vz];
  const from = before ?? p;
  const to = after ?? p;
  const dt = (to.t - from.t) / 1000;
  return dt > 0 && dt < 1 ? [(to.x - from.x) / dt, (to.z - from.z) / dt] : [0, 0];
}
