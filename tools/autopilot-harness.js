/**
 * 開發用測試小工具（不會被打包進遊戲）：在測試分頁裡一格一格跑遊戲，測 [自動駕駛]（src/game/Autopilot.js）。
 * 分頁在背景時 requestAnimationFrame 不會跑，所以改成自己呼叫 game._frame()（用 svj-harness 的 step）。
 *
 * 用法（開發伺服器開著時，在測試分頁 `?save=memory` 的主控台）：
 *   const a = await import('/tools/autopilot-harness.js');
 *   await a.setup();                                   // 等載入、存檔改到記憶體、停掉自動迴圈、開始遊戲
 *   const car = await a.board('svj');                  // 坐進超跑（'svj'｜'p1'｜任何一台車）
 *   a.placeNear(car, -160, 162);                       // 把車放到這附近的車道上（車頭朝行車方向）
 *   a.go({ x: 120, z: 700, name: '吳興街' });          // 設導航目的地、開始自動駕駛
 *   a.run(60);                                         // 跑 60 秒，回傳每 10 秒的狀態、撞到幾次、出現過的提示
 *   a.trip({ x: 120, z: 700, name: '吳興街' }, 400);   // 一次跑到結束（到了、換回玩家開、或時間到）
 */
import * as svj from './svj-harness.js';

export const game = () => window.__GO_CITY__;
export const { step, tap, hold } = svj;

const toasts = [];
let simTime = 0;

/** 等載入、隔離存檔、停掉自動迴圈、開始遊戲；記下畫面上出現過的提示 */
export async function setup() {
  const g = await svj.setup();
  if (!g.hud.__autopilotToasts) {
    const show = g.hud.showToast.bind(g.hud);
    g.hud.showToast = (message, duration) => {
      toasts.push(`${simTime.toFixed(1)}s ${message}`);
      return show(message, duration);
    };
    g.hud.__autopilotToasts = true;
  }
  return g;
}

/** 坐進一台車：'svj'（V12 超跑）、'p1'（V8 油電超跑）或一台 Vehicle */
export async function board(which = 'svj', { hour = 12.5 } = {}) {
  const g = game();
  g.dayNight.setHour(hour);
  let car = which;
  if (which === 'svj') car = g.vehicles.cars.find((c) => c.custom && c !== g.p1Car?.car);
  else if (which === 'p1') car = g.p1Car.car;
  if (g.vehicle !== car) {
    if (g.vehicle) g._leaveVehicle();
    if (car.ai) g.traffic.release(car);
    g._enterVehicle(car);
  }
  step(30);
  return car;
}

/** 離 (x, z) 最近、NPC 會開的車道（中點最近） */
export function nearLane(x, z, { minLength = 40, core = true, heading = null } = {}) {
  const g = game();
  let best = null;
  let bestD = Infinity;
  for (const lane of g.roads.lanes) {
    if (!lane.ai || (core && !lane.core) || lane.length < minLength) continue;
    const m = lane.line.at(lane.length / 2);
    if (heading && m.tx * heading[0] + m.tz * heading[1] < 0.7) continue;
    const d = Math.hypot(m.x - x, m.z - z);
    if (d < bestD) {
      bestD = d;
      best = lane;
    }
  }
  return best;
}

/** 把車放到車道上距離 s 的地方，車頭朝行車方向 */
export function placeOn(car, lane, s = 8) {
  const g = game();
  const p = lane.line.at(s);
  car.place(p.x, 0, p.z, Math.atan2(-p.tx, -p.tz));
  car.followGround(g.vehicles.heightAt, 0, true);
  car.wake();
  step(2);
  return p;
}

export function placeNear(car, x, z, options) {
  const lane = nearLane(x, z, options);
  placeOn(car, lane, 8);
  return lane;
}

/** 設導航目的地、開始自動駕駛 */
export function go(target) {
  const g = game();
  const ok = g.navigation.setTarget(target);
  const started = ok && g.autopilot.start();
  return { ok, started, state: g.autopilot.state, route: g.autopilot.route?.length ?? 0, toasts: toasts.splice(0) };
}

/** 跑 sec 秒（每格 1/60 秒）；自動駕駛結束就停下來 */
export function run(sec, { every = 10, untilOff = true } = {}) {
  const g = game();
  const ap = g.autopilot;
  const car = ap.car ?? g.vehicle;
  const log = [];
  let hits = 0;
  let maxImpact = 0;
  let wasHit = false;
  const frames = Math.round(sec * 60);
  for (let i = 0; i < frames; i++) {
    step(1);
    simTime += 1 / 60;
    const hit = car.impact > 1;
    if (hit && !wasHit) hits++;
    wasHit = hit;
    if (hit) maxImpact = Math.max(maxImpact, car.impact);
    const done = untilOff && ap.state === 'off';
    if (i % Math.round(every * 60) === 0 || done) log.push(describe(car));
    if (done) break;
  }
  return { log, hits, maxImpact: Number(maxImpact.toFixed(1)), toasts: toasts.splice(0) };
}

/** 一次跑到結束：回傳花了幾秒、停在離目的地多遠、撞到幾次 */
export function trip(target, maxSec = 400, options = {}) {
  const g = game();
  const start = simTime;
  const begin = go(target);
  if (!begin.started) return { begin };
  const result = run(maxSec, { every: 20, ...options });
  const car = g.vehicle;
  return {
    begin,
    seconds: Number((simTime - start).toFixed(1)),
    state: g.autopilot.state,
    goalDistance: Number(Math.hypot(target.x - car.position.x, target.z - car.position.z).toFixed(1)),
    speed: Number(car.speed.toFixed(2)),
    navTarget: g.navigation.target?.name ?? null,
    ...result,
  };
}

/** 一行狀態：時間、自動駕駛狀態、速度、位置、離目的地多遠、路線走到第幾段、NPC 司機在哪條路 */
export function describe(car = game().vehicle) {
  const ap = game().autopilot;
  const goal = ap.goal;
  const ai = car.ai;
  const where = goal ? `${Math.hypot(goal.x - car.position.x, goal.z - car.position.z).toFixed(0)}m` : '-';
  const driver = ai ? ` ${ai.lane?.edge?.road?.name ?? '?'} s=${ai.s.toFixed(0)} ${ai.turn}${ai.stuck > 0.5 ? ` stuck=${ai.stuck.toFixed(1)}` : ''}` : '';
  return `${simTime.toFixed(1)}s ${ap.state} v=${car.forwardSpeed.toFixed(1)} (${car.position.x.toFixed(0)},${car.position.z.toFixed(0)}) 目的地 ${where} 路線 ${ap._step}/${ap.route?.length ?? '-'}${driver}`;
}

/**
 * 在車子前面 ahead 公尺、偏右 side 公尺的地方放一台不會動的車（模擬撞壞沒人開的 NPC 車），車頭轉 turn 弧度。
 * 不標成 lost：NPC 的程式不會把它接回車道開走，玩家附近也不會被移走。
 */
export function blockAhead(ahead = 25, side = 0, turn = 0, car = game().vehicle) {
  const g = game();
  const other = g.traffic.cars.find((c) => c !== car && c.spec.kind === 'car' && !c.custom && Math.hypot(c.position.x - car.position.x, c.position.z - car.position.z) > 120);
  if (other.ai) g.traffic.release(other);
  const x = car.position.x + car.fx * ahead + car.rx * side;
  const z = car.position.z + car.fz * ahead + car.rz * side;
  other.place(x, 0, z, car.yaw + turn);
  other.followGround(g.vehicles.heightAt, 0, true);
  other.wake();
  other.lost = false;
  return other;
}

/** 記下自動駕駛時這台車碰到什麼：'static'（路樹、燈桿、建築）或 'car'（別台車）；回傳記錄的陣列 */
export const contacts = [];
export function watchContacts() {
  const g = game();
  const vs = g.vehicles;
  if (vs.__contacts) return contacts;
  const resolveStatic = vs._resolveStatic.bind(vs);
  const resolvePair = vs._resolvePair.bind(vs);
  vs._resolveStatic = (car, hit) => {
    if (car === g.vehicle && g.autopilot.active) contacts.push({ t: 'static', x: +hit.px.toFixed(1), z: +hit.pz.toFixed(1), v: +car.speed.toFixed(1) });
    return resolveStatic(car, hit);
  };
  vs._resolvePair = (a, b, hit) => {
    if ((a === g.vehicle || b === g.vehicle) && g.autopilot.active) {
      const other = a === g.vehicle ? b : a;
      const me = g.vehicle;
      const along = (other.position.x - me.position.x) * me.fx + (other.position.z - me.position.z) * me.fz;
      contacts.push({ t: 'car', other: other.spec.kind, ai: !!other.ai, v: +me.speed.toFixed(1), ov: +other.speed.toFixed(1), x: Math.round(me.position.x), z: Math.round(me.position.z), from: along > 0 ? 'front' : 'behind', state: g.autopilot.state, turn: me.ai?.turn ?? '-', box: !!me.ai && me.ai.boxNode === me.ai.node });
    }
    return resolvePair(a, b, hit);
  };
  vs.__contacts = true;
  return contacts;
}

/** 固定亂數種子：每次測試挑到一樣的地點 */
let seed = 11;
export function reseed(value = 11) {
  seed = value;
}
const random = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};

/** 隨機挑一個全螢幕地圖上的地點（離車子直線 min～max 公尺） */
export function randomPlace(min = 400, max = 900) {
  const g = game();
  const p = g.vehicle.position;
  const places = g.bigMap._places;
  for (let i = 0; i < 1000; i++) {
    const place = places[Math.floor(random() * places.length)];
    const x = place.tx ?? place.x;
    const z = place.tz ?? place.z;
    const d = Math.hypot(x - p.x, z - p.z);
    if (d > min && d < max) return { x, z, name: place.name };
  }
  return null;
}

/**
 * 分段跑一趟（主控台一次跑太久會逾時）：tripBegin() 開始，之後一直呼叫 tripMore(秒) 直到 state 是 'off'。
 * 回傳的物件會一直更新：花了幾秒、離目的地多遠、撞到幾次、碰到什麼、出現過的自動駕駛提示。
 */
let current = null;
export function tripBegin(target = randomPlace()) {
  const g = game();
  if (g.autopilot.active) g.autopilot.stop();
  g.navigation.clear?.();
  watchContacts().length = 0;
  const p = g.vehicle.position;
  const begin = go(target);
  current = {
    dest: target.name,
    straight: Math.round(Math.hypot(target.x - p.x, target.z - p.z)),
    started: begin.started,
    route: begin.route,
    time: 0,
    hits: 0,
    maxImpact: 0,
    toasts: begin.toasts.filter((t) => t.includes('自動駕駛') && !t.includes('前往')),
    target,
  };
  return current;
}

export function tripMore(sec = 120) {
  const g = game();
  const trip = current;
  const car = g.vehicle;
  const start = simTime;
  const r = run(sec, { every: 1000 });
  trip.time = Math.round(trip.time + simTime - start);
  trip.hits += r.hits;
  trip.maxImpact = Math.max(trip.maxImpact, r.maxImpact);
  trip.toasts.push(...r.toasts.filter((t) => t.includes('自動駕駛')));
  trip.state = g.autopilot.state;
  trip.goalDistance = Number(Math.hypot(trip.target.x - car.position.x, trip.target.z - car.position.z).toFixed(1));
  trip.last = describe(car);
  trip.staticContacts = contacts.filter((c) => c.t === 'static').length;
  trip.carContacts = [...new Set(contacts.filter((c) => c.t === 'car').map((c) => `${c.other}${c.ai ? '(NPC)' : ''} ${c.v}/${c.ov} ${c.from} (${c.x},${c.z}) ${c.state} ${c.turn}${c.box ? ' box' : ''}`))].slice(0, 6);
  return trip;
}

/**
 * 跑很多趟隨機路線，統計自動駕駛為什麼結束（到達、換回玩家開的原因、逾時）。
 * 不會卡住主控台：在分頁裡分段跑（MessageChannel 讓出時間，背景分頁也不會被節流），結果放在 window.__apBatch。
 *   a.batch({ trips: 30, seed: 5, car: 'svj' });      // 開始（馬上回傳）
 *   a.batchReport();                                    // 看進度和統計
 */
export function batch({ skip = 0, trips = 20, seed: s = 5, car = 'svj', min = 350, max = 1100, maxSec = 420, chunk = 600 } = {}) {
  const g = game();
  const ap = g.autopilot;
  reseed(s);
  const state = { done: 0, trips, results: [], reasons: {}, running: true, started: Date.now(), current: null };
  window.__apBatch = state;
  if (!ap.__stopSpy) {
    const stop = ap.stop.bind(ap);
    ap.stop = (message = null, options) => {
      if (ap.state !== 'off') ap.__lastStop = message ?? '(無訊息)';
      return stop(message, options);
    };
    ap.__stopSpy = true;
  }
  const channel = new MessageChannel();
  const yieldNow = () => new Promise((resolve) => {
    channel.port1.onmessage = () => resolve();
    channel.port2.postMessage(0);
  });
  const places = g.bigMap._places;
  const fresh = () => {
    // 每趟開始前：照亂數種子挑一個起點，車子放到那附近的大路上（修改前後每一趟的起點、終點都一樣）
    const v = g.vehicle;
    const place = places[Math.floor(random() * places.length)];
    const lane = nearLane(place.tx ?? place.x, place.tz ?? place.z, { minLength: 60 });
    if (lane) placeOn(v, lane, Math.min(20, lane.length / 3));
    v.vx = 0; v.vz = 0;
    v.yawRate = 0;
    // 罰單（被 NPC 撞到也會開）測試時不會去繳：先幫忙繳掉，不然逾期會被通緝、抓去關
    if (g.life) {
      g.life.money = Math.max(g.life.money ?? 0, 20000);
      if (g.life.fines > 0) g.life.payFines?.();
    }
  };
  (async () => {
    if (!g.vehicle) await board(car);
    for (let t = 0; t < skip; t++) {
      fresh(); // 跳過前面幾趟（亂數照樣用掉，後面的起點、終點才一樣）
      randomPlace(min, max);
    }
    for (let t = skip; t < trips && state.running; t++) {
      fresh();
      step(30);
      const target = randomPlace(min, max);
      if (!target) break;
      ap.__lastStop = null;
      const trip = tripBegin(target);
      const rec = { i: t, dest: target.name, straight: trip.straight, started: trip.started, reason: null, time: 0, goal: null, hits: 0, crashes: 0 };
      state.current = rec;
      if (!trip.started) {
        rec.reason = `沒開始：${trip.toasts.join('|') || g.autopilot.__lastStop || '?'}`;
      } else {
        let sim = 0;
        let wasHit = false;
        let nextLog = 0;
        rec.trace = [];
        while (ap.state !== 'off' && sim < maxSec) {
          for (let i = 0; i < chunk && ap.state !== 'off'; i++) {
            step(1);
            simTime += 1 / 60;
            sim += 1 / 60;
            const hit = g.vehicle.impact > 1;
            if (hit && !wasHit) rec.hits++;
            wasHit = hit;
          }
          if (g.life?.fines > 0) g.life.payFines?.(); // 開到一半被撞、收到罰單：也馬上繳掉
          if (sim >= nextLog && ap.state !== 'off') {
            nextLog += 30;
            rec.trace.push(`${describe(g.vehicle)} ${ap._note && ap._clock < ap._noteUntil ? ap._note : ''}`);
          }
          await yieldNow();
        }
        rec.time = Math.round(sim);
        rec.stats = ap.stats ? JSON.stringify(ap.stats) : '';
        const p = g.vehicle.position;
        rec.goal = Math.round(Math.hypot(target.x - p.x, target.z - p.z));
        if (ap.state !== 'off') {
          rec.reason = '逾時（還在開）';
          rec.where = describe(g.vehicle);
          ap.stop();
        } else rec.reason = ap.__lastStop ?? '(無訊息)';
        if (!/已抵達/.test(rec.reason)) rec.where ??= `(${Math.round(p.x)},${Math.round(p.z)})`;
      }
      const key = /已抵達/.test(rec.reason) ? '到達' : rec.reason.replace(/^自動駕駛：/, '').replace(/已抵達.*$/, '');
      state.reasons[key] = (state.reasons[key] ?? 0) + 1;
      state.results.push(rec);
      state.done++;
      await yieldNow();
    }
    state.running = false;
    state.current = null;
  })().catch((e) => {
    state.error = String(e?.stack ?? e);
    state.running = false;
  });
  return 'started';
}

export function batchReport({ all = false } = {}) {
  const s = window.__apBatch;
  if (!s) return null;
  const fails = s.results.filter((r) => !/已抵達/.test(r.reason));
  return {
    done: `${s.done}/${s.trips}`,
    running: s.running,
    minutes: ((Date.now() - s.started) / 60000).toFixed(1),
    reasons: s.reasons,
    hits: s.results.reduce((n, r) => n + r.hits, 0),
    fails: (all ? s.results : fails).map((r) => `#${r.i} ${r.dest} ${r.straight}m ${r.time}s 剩${r.goal}m 撞${r.hits} ${r.reason} ${r.where ?? ''} ${all ? r.stats ?? '' : ''}`),
    current: s.current && `${s.current.dest} ${describe(game().vehicle)}`,
    error: s.error,
  };
}
