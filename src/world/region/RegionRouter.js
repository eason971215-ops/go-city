import { NAV_DRIVE } from './navFormat.js';

/**
 * [北台灣導航] 信義區外面（整個北台灣）的路線規劃：從任何地方到任何地方，包含高速公路、隧道、橋。
 * 路網檔 3 MB，要用到才下載（打開大地圖、人在信義區外面、或目的地在外面）；背景執行緒（navWorker.js）解開。
 *
 * 開車算的是「幾秒」（高速公路快、巷子慢），走路算的是「幾公尺」。方法是 A*：往目的地的方向先找。
 * 離起點、終點都很遠的地方只走大一點的路，跨縣市的路線也只要幾十毫秒。
 * route() 回傳 [[x, z, 這一段路的種類和旗標, 轉彎提示（只有要轉彎、靠邊的路口才有：{ arrow, say }）, 路段編號], …]。
 */
const SPEED = [25, 19, 14, 13, 12, 9, 7.5, 5, 4.5, 14, 13, 11.5, 11, 10]; // 每一種路（NAV_CLASSES 的順序）大概開多快（公尺/秒）
const TOP_SPEED = 25;
const CLASS = 15;
export const NAV_FLAG = { oneway: 16, bridge: 32, tunnel: 64, closed: 128 };
const NODE_COST = 1.6; // 每過一個路口多算幾秒（高速公路不用）
const UTURN_TIME = 25; // 一開始就要迴轉：多算幾秒
const BACK_TIME = 20; // 半路在路口迴轉
const AUTO_BACK_TIME = 120; // 自動駕駛：盡量不迴轉，繞一圈比較好開
const BACK_DOT = -0.74; // 轉超過 138 度就算（和 OsmRoadNetwork 的 UTURN 一樣）
const BACK_LOOK = 45; // 大路口中間的短路段一起看：先左轉、過 20 公尺再左轉，也是迴轉
const SIDE_TIME = 0.4; // 路離起點、終點每遠 1 公尺，多算幾秒
const SIDE_WALK = 3; // 走路：多算幾公尺
const SNAP_MAX = 14; // 自動駕駛：車道離路的中心最多多遠（公尺）
const SNAP_SLACK = 1.5; // 離最近的那條不比這個更遠，才算同一條路（公尺）
const START_SLACK = 40; // 起點附近幾公尺內的路都考慮（離最近的那條不比這個更遠）
const END_SLACK = 25;
const AVOID_TIME = 300; // 走不通的路多算幾秒
const OFF_ROAD = 8; // 從路邊走到路上的那一段：當成服務道路
const REACH = 2500; // 起點、終點離路最多多遠（公尺）
const FAR_TRIP = 7000; // 直線超過這麼遠：中間只走大一點的路
const NEAR_ENDS = 3000; // 離起點或終點這麼近以內，小巷子也可以走
const CLOSED_FACTOR = 4; // 一般車子不能開的路（社區裡面、私人的）
const CLOSED_COST = 30;
const WALL_COST = 900; // 有房子擋在路上：真的沒有別條路才走
const AUTO_COST = 900; // 自動駕駛：遊戲裡沒有 NPC 車道的路（沒有名字的服務道路…）
const TURN_LOOK = 15; // 判斷轉彎時，路口前後各看幾公尺
const TURN_ANGLE = (40 * Math.PI) / 180;
const UTURN_ANGLE = (150 * Math.PI) / 180;
const isLink = (c) => c >= 9; // 匝道
const isFast = (c) => c === 0 || c === 9; // 國道
const isSmall = (c) => c >= 6 && c <= 8; // 巷子、住宅區、停車場

export class RegionRouter {
  constructor(region) {
    this.region = region;
    this.net = null;
    this.failed = false;
    this._loading = null;
  }

  /** 這張地圖有導航的路網嗎 */
  get available() {
    return Boolean(this.region?.m?.nav) && !this.failed;
  }

  get ready() {
    return this.net !== null;
  }

  /** 下載路網（只會下載一次）；好了回傳 true */
  load() {
    if (this._loading) return this._loading;
    if (!this.available) return Promise.resolve(false);
    this._loading = new Promise((resolve) => {
      const worker = new Worker(new URL('./navWorker.js', import.meta.url), { type: 'module' });
      const done = (net) => {
        worker.terminate();
        if (net) {
          this.net = net;
          const n = net.nx.length;
          this._cost = new Float64Array(n);
          this._prev = new Int32Array(n);
          this._mark = new Int32Array(net.ea.length);
          this._stamp = 0;
          this._heap = new Heap();
        } else {
          this.failed = true;
          this._loading = null;
        }
        resolve(Boolean(net));
      };
      worker.onmessage = ({ data }) => {
        if (data.error) console.warn('[北台灣導航] 路網讀不到', data.error);
        done(data.net ?? null);
      };
      worker.onerror = (event) => {
        console.warn('[北台灣導航] 背景執行緒錯誤', event.message);
        done(null);
      };
      const base = new URL(this.region.base, document.baseURI).href;
      worker.postMessage({ url: `${base}${this.region.m.nav.file}` });
    });
    return this._loading;
  }

  /** 失敗過（網路斷線）：可以再試一次 */
  retry() {
    if (this.failed) {
      this.failed = false;
      this._loading = null;
    }
  }

  /** (px, pz) 投影到路段 e 上：{ edge, s 離 a 那頭多遠, x, z, distance, tx, tz, k 第幾小段 } */
  _project(e, px, pz) {
    const { start, px: X, pz: Z } = this.net;
    let best = Infinity;
    const out = { edge: e, s: 0, x: 0, z: 0, distance: Infinity, tx: 1, tz: 0, k: 0 };
    let s = 0;
    for (let k = start[e]; k + 1 < start[e + 1]; k++) {
      const dx = X[k + 1] - X[k];
      const dz = Z[k + 1] - Z[k];
      const l2 = dx * dx + dz * dz;
      const l = Math.sqrt(l2);
      const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((px - X[k]) * dx + (pz - Z[k]) * dz) / l2)) : 0;
      const x = X[k] + dx * t;
      const z = Z[k] + dz * t;
      const d = (px - x) * (px - x) + (pz - z) * (pz - z);
      if (d < best && l > 0) {
        best = d;
        out.s = s + l * t;
        out.x = x;
        out.z = z;
        out.tx = dx / l;
        out.tz = dz / l;
        out.k = k;
      }
      s += l;
    }
    out.distance = Math.sqrt(best);
    return out;
  }

  /** 離 (px, pz) 不比最近的路遠 slack 公尺以上的所有路段，近的在前；filter(info, 編號) 只要符合的 */
  nearestAll(px, pz, slack, { max = REACH, filter = null, limit = 10 } = {}) {
    const { cells, items, grid, info } = this.net;
    const { cell, cols, rows } = grid;
    const ci = Math.floor((px - grid.x0) / cell);
    const cj = Math.floor((pz - grid.z0) / cell);
    const mark = this._mark;
    const stamp = ++this._stamp;
    const hits = [];
    let nearest = Infinity;
    for (let r = 0; r <= Math.ceil(max / cell) + 1; r++) {
      if ((r - 1) * cell > Math.min(max, nearest + slack)) break; // 外面一圈至少這麼遠
      for (let j = cj - r; j <= cj + r; j++) {
        if (j < 0 || j >= rows) continue;
        const edge = j === cj - r || j === cj + r;
        for (let i = ci - r; i <= ci + r; i += edge ? 1 : Math.max(1, r * 2)) {
          if (i < 0 || i >= cols) continue;
          const c = j * cols + i;
          for (let q = cells[c]; q < cells[c + 1]; q++) {
            const e = items[q];
            if (mark[e] === stamp) continue;
            mark[e] = stamp;
            if (filter && !filter(info[e], e)) continue;
            const hit = this._project(e, px, pz);
            if (hit.distance > max) continue;
            hits.push(hit);
            if (hit.distance < nearest) nearest = hit.distance;
          }
        }
      }
    }
    return hits
      .filter((h) => h.distance <= nearest + slack)
      .sort((a, b) => a.distance - b.distance)
      .slice(0, limit);
  }

  /** (x, z) 旁邊的路名；沒有就是 null */
  roadName(x, z) {
    if (!this.net) return null;
    for (const hit of this.nearestAll(x, z, 60, { max: 120, limit: 20 })) {
      const id = this.net.name[hit.edge];
      if (id) return this._names()[id];
    }
    return null;
  }

  _names() {
    this.names ??= JSON.parse(new TextDecoder().decode(this.net.names));
    return this.names;
  }

  /**
   * 從 (fx, fz) 到 (tx, tz)。driving 開車（照單行道）；forward 車頭方向；level：1 在高架上、-1 在隧道裡、0 地面；
   * scooter：機車（不走國道）；uturn：一開始就要迴轉多算幾秒；avoid：先不要走的路段（Set，路段編號）；
   * auto：自動駕駛（只走遊戲裡有 NPC 車道的路，停也停在那種路旁邊）。找不到回傳 null
   */
  route(fx, fz, tx, tz, { driving = true, forward = null, level = 0, scooter = false, uturn = UTURN_TIME, avoid = null, auto = false, snap = false } = {}) {
    if (!this.net) return null;
    let starts = this.nearestAll(fx, fz, START_SLACK);
    if (!starts.length) return null;
    if (snap && forward) starts = this._onRoad(starts, forward, level);
    // 目的地：不停在國道、隧道、高架橋上（附近只有這種路的話就算了）
    const calm = (i) => !isFast(i & CLASS) && !(i & NAV_FLAG.tunnel) && !(i & NAV_FLAG.bridge && ((i & CLASS) <= 1 || (i & CLASS) >= 9));
    const { drive } = this.net;
    const none = NAV_DRIVE.noForward | NAV_DRIVE.noBack;
    let ends = auto ? this.nearestAll(tx, tz, END_SLACK, { filter: (i, e) => calm(i) && (drive[e] & none) !== none }) : [];
    if (!ends.length) ends = this.nearestAll(tx, tz, END_SLACK, { filter: calm });
    if (!ends.length) ends = this.nearestAll(tx, tz, END_SLACK);
    if (!ends.length) return null;
    const far = driving && Math.hypot(tx - fx, tz - fz) > FAR_TRIP;
    const options = { fx, fz, tx, tz, starts, ends, driving, forward, level, scooter, uturn, avoid, auto };
    return (far && this._search({ ...options, prune: true })) || this._search({ ...options, prune: false });
  }

  /** 自動駕駛：車子就在這條路上，旁邊平行的路（高架引道旁邊的平面道路）不算；方向要對，先看同一層的 */
  _onRoad(starts, forward, level) {
    const { info } = this.net;
    const fit = starts.filter((h) => {
      const dot = forward.x * h.tx + forward.z * h.tz;
      return h.distance < SNAP_MAX && (info[h.edge] & NAV_FLAG.oneway ? dot : Math.abs(dot)) > 0.7;
    });
    const same = fit.filter((h) => (info[h.edge] & NAV_FLAG.tunnel ? -1 : info[h.edge] & NAV_FLAG.bridge ? 1 : 0) === level);
    const list = same.length && same[0].distance < fit[0].distance + 4 ? same : fit; // 由近到遠排好的
    return list.length ? list.filter((h) => h.distance < list[0].distance + SNAP_SLACK) : starts;
  }

  _search({ fx, fz, tx, tz, starts, ends, driving, forward, level, scooter, uturn, avoid, auto, prune }) {
    const { nx, nz, ea, eb, len, info, drive, dir, first, link } = this.net;
    const cost = this._cost.fill(Infinity);
    const prev = this._prev.fill(-1);
    const heap = this._heap;
    heap.clear();
    const slack = ends.reduce((m, h) => Math.max(m, h.distance), 0);
    const pace = driving ? 1 / TOP_SPEED : 1;
    const rest = (j) => Math.max(0, Math.hypot(nx[j] - tx, nz[j] - tz) - slack) * pace;
    const side = driving ? SIDE_TIME : SIDE_WALK;
    /** 每公尺多少（倍率）；過不去是 Infinity */
    const rate = (e) => {
      const i = info[e];
      const c = i & CLASS;
      if (!driving) return isFast(c) ? 6 : c === 1 && i & NAV_FLAG.bridge ? 3 : 1;
      let r = 1 / SPEED[c];
      if (scooter && isFast(c)) r *= 12;
      if (i & NAV_FLAG.closed) r *= CLOSED_FACTOR;
      return r;
    };
    /** 這一段（back：倒著走）開不過去：多算幾秒 */
    const blocked = (e, back) => {
      if (!driving) return 0;
      if (auto && drive[e] & (back ? NAV_DRIVE.noBack : NAV_DRIVE.noForward)) return AUTO_COST;
      return drive[e] & NAV_DRIVE.wall ? WALL_COST : 0;
    };
    const enter = (e, back) => {
      if (!driving) return 0;
      const i = info[e];
      return (isFast(i & CLASS) ? 0.2 : NODE_COST) + (i & NAV_FLAG.closed ? CLOSED_COST : 0) + (avoid?.has(e) ? AVOID_TIME : 0) + blocked(e, back);
    };
    const canBack = (e) => !driving || !(info[e] & NAV_FLAG.oneway);

    const relax = (j, d, l) => {
      if (d >= cost[j]) return;
      cost[j] = d;
      prev[j] = l;
      heap.push(d + rest(j), j);
    };
    // 起點：附近的幾條路，往兩頭走。prev 記 -2 - k（第 k 個起點，往 a 走的 × 2 + 1）
    const origins = starts.map((h) => {
      const i = info[h.edge];
      let base = h.distance * side;
      if (driving) {
        const lev = i & NAV_FLAG.tunnel ? -1 : i & NAV_FLAG.bridge ? 1 : 0;
        if (lev !== level) base += level === 0 ? 10 : 45; // 高架橋和底下的路疊在一起：選車子在的那一層
        if (avoid?.has(h.edge)) base += AVOID_TIME; // 從岔路口出發：剛剛走不通的那一條也不要從它開始
      }
      let ahead = base;
      let back = base;
      if (forward && driving) {
        const dot = forward.x * h.tx + forward.z * h.tz;
        if (dot < -0.35) ahead += uturn;
        else if (dot > 0.35) back += uturn;
      }
      return { h, ahead, back };
    });
    origins.forEach(({ h, ahead, back }, k) => {
      const r = Math.min(rate(h.edge), 0.6);
      relax(eb[h.edge], (len[h.edge] - h.s) * r + ahead, -2 - k * 2);
      if (canBack(h.edge)) relax(ea[h.edge], h.s * r + back, -2 - k * 2 - 1);
    });
    /** 從路口 j 開進路段 e（back：倒著走），是不是等於迴轉：回傳多算幾秒 */
    const turnBack = (j, e, back) => {
      const dx = back ? -dir[e * 4 + 2] : dir[e * 4];
      const dz = back ? -dir[e * 4 + 3] : dir[e * 4 + 1];
      let p = prev[j];
      let reach = 0;
      while (p !== -1) {
        const start = p <= -2; // 走回起點那一段了
        const q = start ? origins[(-2 - p) >> 1].h.edge : p >> 1;
        const rev = (start ? -2 - p : p) & 1;
        const ix = rev ? -dir[q * 4] : dir[q * 4 + 2];
        const iz = rev ? -dir[q * 4 + 1] : dir[q * 4 + 3];
        if (ix * dx + iz * dz < BACK_DOT) return start ? uturn : auto ? AUTO_BACK_TIME : BACK_TIME;
        reach += len[q];
        if (start || reach > BACK_LOOK) return 0;
        p = prev[rev ? eb[q] : ea[q]];
      }
      return 0;
    };
    // 終點：從哪一頭進去
    const goals = new Map(); // 路口 → [{ h, forward }]
    const addGoal = (j, g) => (goals.has(j) ? goals.get(j).push(g) : goals.set(j, [g]));
    let best = null;
    for (const h of ends) {
      addGoal(ea[h.edge], { h, forward: true });
      if (canBack(h.edge)) addGoal(eb[h.edge], { h, forward: false });
      // 起點和終點在同一段路上：直接沿著走
      for (const { h: from, ahead, back } of origins) {
        if (from.edge !== h.edge) continue;
        const onward = h.s >= from.s;
        if (!onward && !canBack(h.edge)) continue;
        const total = Math.abs(h.s - from.s) * Math.min(rate(h.edge), 0.6) + (onward ? ahead : back) + h.distance * side + blocked(h.edge, !onward);
        if (!best || total < best.total) best = { total, h, direct: from };
      }
    }
    const nearEnds = NEAR_ENDS * NEAR_ENDS;
    while (heap.size > 0) {
      const j = heap.pop();
      if (best && heap.key >= best.total) break;
      const d = cost[j];
      if (heap.key > d + rest(j) + 1e-6) continue; // 舊的
      const here = goals.get(j);
      if (here) {
        for (const g of here) {
          const { h } = g;
          const total = d + (g.forward ? h.s : len[h.edge] - h.s) * Math.min(rate(h.edge), 0.6) + h.distance * side + blocked(h.edge, !g.forward);
          if (!best || total < best.total) best = { total, h, node: j, forward: g.forward };
        }
      }
      const small = !prune || (nx[j] - fx) ** 2 + (nz[j] - fz) ** 2 < nearEnds || (nx[j] - tx) ** 2 + (nz[j] - tz) ** 2 < nearEnds;
      for (let q = first[j]; q < first[j + 1]; q++) {
        const l = link[q];
        const e = l >> 1;
        const back = l & 1;
        if (back && !canBack(e)) continue;
        if (!small && isSmall(info[e] & CLASS)) continue;
        const next = back ? ea[e] : eb[e];
        const total = d + len[e] * rate(e) + enter(e, back);
        if (total < cost[next]) relax(next, driving ? total + turnBack(j, e, back) : total, l);
      }
    }
    if (!best) return null;

    // 走回頭把路線排出來
    const points = [[fx, fz, OFF_ROAD]];
    if (best.direct) this._append(points, best.h.edge, best.direct.s, best.h.s);
    else {
      const links = [];
      let j = best.node;
      let l = prev[j];
      while (l >= 0) {
        links.push(l);
        j = l & 1 ? eb[l >> 1] : ea[l >> 1];
        l = prev[j];
      }
      const k = -2 - l;
      const from = origins[k >> 1].h;
      this._append(points, from.edge, from.s, k & 1 ? 0 : len[from.edge]);
      let last = from.edge * 2 + (k & 1);
      const turn = (l) => {
        const mark = this._turn(last, l, driving);
        if (mark) points[points.length - 1][3] = mark;
        last = l;
      };
      for (let q = links.length - 1; q >= 0; q--) {
        const e = links[q] >> 1;
        turn(links[q]);
        if (links[q] & 1) this._append(points, e, len[e], 0);
        else this._append(points, e, 0, len[e]);
      }
      turn(best.h.edge * 2 + (best.forward ? 0 : 1));
      this._append(points, best.h.edge, best.forward ? 0 : len[best.h.edge], best.h.s);
    }
    points.push([tx, tz, OFF_ROAD]);
    const clean = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const last = clean[clean.length - 1];
      if (Math.abs(points[i][0] - last[0]) + Math.abs(points[i][1] - last[1]) > 0.3) clean.push(points[i]);
      else if (points[i][3]) last[3] ??= points[i][3];
    }
    clean.seconds = best.total;
    clean.region = true;
    return clean.length >= 2 ? clean : null;
  }

  /** 路段 e 上，離 (x, z) far 公尺以內的地方是不是都符合 test(x, z)（每 60 公尺看一次） */
  every(e, x, z, far, test) {
    const { start, px, pz } = this.net;
    for (let k = start[e]; k + 1 < start[e + 1]; k++) {
      const dx = px[k + 1] - px[k];
      const dz = pz[k + 1] - pz[k];
      const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 60));
      for (let q = 0; q <= n; q++) {
        const ax = px[k] + (dx * q) / n;
        const az = pz[k] + (dz * q) / n;
        if (Math.hypot(ax - x, az - z) <= far && !test(ax, az)) return false;
      }
    }
    return true;
  }

  /** 路段 l 的方向（單位向量的角度，0 是北、往東轉是正的）：atEnd 走到底的那一頭，不然是剛開始的那一頭 */
  _heading(l, atEnd) {
    const { start, px, pz } = this.net;
    const e = l >> 1;
    // 從路口那一頭往路段裡面走 TURN_LOOK 公尺
    const fromA = Boolean(l & 1) === atEnd;
    let k = fromA ? start[e] : start[e + 1] - 1;
    const step = fromA ? 1 : -1;
    const x = px[k];
    const z = pz[k];
    let left = TURN_LOOK;
    let ex = x;
    let ez = z;
    for (let n = start[e + 1] - start[e] - 1; n > 0 && left > 0; n--, k += step) {
      const dx = px[k + step] - px[k];
      const dz = pz[k + step] - pz[k];
      const d = Math.hypot(dx, dz);
      const t = Math.min(1, left / (d || 1));
      ex = px[k] + dx * t;
      ez = pz[k] + dz * t;
      left -= d;
    }
    return atEnd ? Math.atan2(x - ex, -(z - ez)) : Math.atan2(ex - x, -(ez - z));
  }

  /** 從路段 l1 接到 l2 的路口要不要提示：{ arrow, say }，不用就是 null */
  _turn(l1, l2, driving) {
    const { ea, eb, info, first, link } = this.net;
    const node = l1 & 1 ? ea[l1 >> 1] : eb[l1 >> 1];
    const into = this._heading(l1, true);
    const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    const angle = wrap(this._heading(l2, false) - into);
    if (l2 === (l1 ^ 1) || Math.abs(angle) > UTURN_ANGLE) return { arrow: '↶', say: '迴轉' };
    const c1 = info[l1 >> 1] & CLASS;
    const c2 = info[l2 >> 1] & CLASS;
    const ramp = c2 === 9 || c2 === 10; // 國道、快速道路的匝道
    let other = null; // 別條差不多直走的路，最直的那一條
    let choices = 0;
    for (let q = first[node]; q < first[node + 1]; q++) {
      const l = link[q];
      if (l === l2 || l === (l1 ^ 1)) continue;
      if (driving && l & 1 && info[l >> 1] & NAV_FLAG.oneway) continue;
      choices++;
      const a = wrap(this._heading(l, false) - into);
      if (Math.abs(a) < TURN_ANGLE * 1.2 && (!other || Math.abs(a) < Math.abs(other.angle))) other = { angle: a, cls: info[l >> 1] & CLASS };
    }
    if (!choices) return null; // 只有一條路
    if (Math.abs(angle) >= TURN_ANGLE) {
      const right = angle > 0;
      return { arrow: right ? '↱' : '↰', say: `${right ? '右轉' : '左轉'}${ramp && !isLink(c1) ? '上匝道' : ''}` };
    }
    if (!other) return null;
    const leave = isLink(c2) && !isLink(c1);
    const split = isLink(c1) && isLink(c2) && isLink(other.cls);
    if (!leave && !split && !(Math.abs(angle) > Math.abs(other.angle) + 0.14 && c2 >= other.cls)) return null;
    const right = angle > other.angle;
    const what = !leave ? '' : c1 <= 1 ? '下匝道' : ramp ? '上匝道' : '';
    return { arrow: right ? '↗' : '↖', say: `靠${right ? '右' : '左'}${what}` };
  }

  /** 路段 e 從 s0 到 s1（可以倒著）的點接到 points 後面 */
  _append(points, e, s0, s1) {
    const { start, px, pz, info } = this.net;
    const i = info[e];
    const a = start[e];
    const b = start[e + 1];
    const n = b - a;
    const s = new Float64Array(n);
    for (let k = 1; k < n; k++) s[k] = s[k - 1] + Math.hypot(px[a + k] - px[a + k - 1], pz[a + k] - pz[a + k - 1]);
    const at = (v) => {
      let k = 1;
      while (k < n - 1 && s[k] < v) k++;
      const t = Math.max(0, Math.min(1, (v - s[k - 1]) / (s[k] - s[k - 1] || 1)));
      return [px[a + k - 1] + (px[a + k] - px[a + k - 1]) * t, pz[a + k - 1] + (pz[a + k] - pz[a + k - 1]) * t, i, undefined, e];
    };
    points.push(at(s0));
    if (s1 >= s0) {
      for (let k = 0; k < n; k++) if (s[k] > s0 + 0.01 && s[k] < s1 - 0.01) points.push([px[a + k], pz[a + k], i, undefined, e]);
    } else for (let k = n - 1; k >= 0; k--) if (s[k] < s0 - 0.01 && s[k] > s1 + 0.01) points.push([px[a + k], pz[a + k], i, undefined, e]);
    points.push(at(s1));
  }
}

/** 最小堆積：push(key, value)、pop() 回傳值，key 是它的鍵 */
class Heap {
  constructor() {
    this.keys = new Float64Array(4096);
    this.values = new Int32Array(4096);
    this.size = 0;
    this.key = 0;
  }

  clear() {
    this.size = 0;
  }

  push(key, value) {
    if (this.size === this.keys.length) {
      const keys = new Float64Array(this.size * 2);
      keys.set(this.keys);
      this.keys = keys;
      const values = new Int32Array(this.size * 2);
      values.set(this.values);
      this.values = values;
    }
    const { keys, values } = this;
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= key) break;
      keys[i] = keys[parent];
      values[i] = values[parent];
      i = parent;
    }
    keys[i] = key;
    values[i] = value;
  }

  pop() {
    const { keys, values } = this;
    const top = values[0];
    this.key = keys[0];
    const n = --this.size;
    if (n > 0) {
      const key = keys[n];
      const value = values[n];
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= n) break;
        if (child + 1 < n && keys[child + 1] < keys[child]) child++;
        if (keys[child] >= key) break;
        keys[i] = keys[child];
        values[i] = values[child];
        i = child;
      }
      keys[i] = key;
      values[i] = value;
    }
    return top;
  }
}
