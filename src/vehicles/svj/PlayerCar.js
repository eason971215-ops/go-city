import { SVJ_STORAGE_KEY } from '../../game/saveKeys.js';
import { nearMine } from '../../traffic/ParkedCars.js';
import { V12Engine } from '../../audio/V12Engine.js';
import { obbVsAabb, obbVsObb } from '../../physics/obb.js';
import { approach, clamp, damp } from '../../utils/math.js';
import { Color } from 'three';
import { DRIVE_MODES, MODE_ORDER } from './Drivetrain.js';
import { CABIN_FILL } from './materials.js';

const STORAGE_KEY = SVJ_STORAGE_KEY; // 里程數（關掉網頁再打開還在）
// 車廂補光（見 materials.js 的 CABIN_FILL）：太陽、天空亮度乘上的倍數，晚上剩一點路燈的光
const FILL_SUN = 2.4;
const FILL_SKY = 7;
const FILL_NIGHT = 1.2;
const NIGHT_FILL_COLOR = new Color(0.5, 0.56, 0.72);
const _fill = new Color();
const START_DELAY = 0.35; // 上車後幾秒自動按下啟動鈕（先掀開翻蓋）
const PRESS_DELAY = 0.28; // 按 I 之後，掀開翻蓋到按下按鈕的時間
const IGNITION_OFF_DELAY = 1.8; // 下車熄火後，儀表再亮幾秒才關掉
const BLINK = 0.7; // 方向燈一閃一滅的週期（秒）
const CLUSTER_FPS = [30, 8]; // 儀表每秒重畫幾次：駕駛座視角、其他
const SCREEN_FPS = [12, 4]; // 中控螢幕
const HEARING = 95; // 離車子多遠就聽不到引擎聲（公尺）
const MARKER = { x: 0, z: 0, color: '#8fdc32', label: 'V12' };
const HELP =
  'V12 超跑　I 引擎發動／熄火　W 油門　S 煞車／倒車　Q E 換檔撥片　G 自動／手動　1 2 3 駕駛模式　Z X 方向燈　C 警示燈　L 遠光燈　V 駕駛座視角';

/**
 * 玩家專屬的 V12 超跑：把車子（Vehicle）、模型（SvjModel）、引擎與變速箱（SvjDrivetrain）、
 * 引擎聲（V12Engine）、儀表與中控螢幕（SvjDisplays）串在一起。
 *
 * - 上車：儀表開機動畫 → 掀開紅色翻蓋 → 自動按下啟動鈕 → 啟動馬達 → 點火、轉速衝高 → 冷車怠速
 * - 下車：熄火（引擎聲慢慢停下）→ 儀表顯示「引擎熄火」→ 幾秒後關掉
 * - 按鍵（只有開這台車時有效）：I 發動／熄火、Q／E 撥片、G 自動／手動、1／2／3 駕駛模式、
 *   Z／X 方向燈、C 警示燈、L 遠光燈
 * - 每次重生（昏倒送醫）時，車子會停到玩家附近的路邊
 */
export class PlayerCar {
  constructor(game) {
    this.game = game;
    this.car = game.vehicles.cars.find((car) => car.spec.custom === 'svj') ?? null; // [P1 超跑] 只找 V12 超跑（V8 油電超跑由 P1Car 管）
    this.model = this.car ? this.car.custom : null;
    this.engine = new V12Engine(game.audio);
    this.active = false; // 玩家正在開這台車
    this.ignition = false; // 電門（儀表、車燈有電）
    this.boot = 0; // 儀表開機後經過的秒數
    this.offTimer = 0;
    this.pending = null; // 等翻蓋掀開後要做的事：{ type: 'start' | 'stop', timer }
    this.coverHold = 0; // 翻蓋還要掀著幾秒
    this.cover = 0;
    this.signal = 0; // 方向燈：-1 左、1 右、0 關
    this.hazard = false;
    this.highBeam = false;
    this.blink = 0;
    this.odometer = loadOdometer(this._storage());
    this._fillView = 0; // 1 = 坐在車裡（第一人稱）
    this.trip = 0;
    this.gLat = 0;
    this.gLong = 0;
    this._signalTurned = false;
    this._blinkOn = false;
    this._saveTimer = 0;
    this._clusterTimer = 0;
    this._screenTimer = 0;
    this._blanked = true;
    this._helpShown = false;
    this._manualHint = false;
    this._hintTimer = 0;
    this._toast = null;
    this._time = 0;
    this._markers = [MARKER];
    this._noMarkers = [];
    this._boxes = [];
    this._near = [];
    this._probe = { position: { x: 0, z: 0 }, fx: 0, fz: -1, rx: 1, rz: 0, halfLength: 0, halfWidth: 0 };
    this.lights = { drl: 0, low: 0, high: 0, tail: 0, brake: 0, reverse: 0, left: 0, right: 0 };
    this._sound = { audible: false, rpm: 0, throttle: 0, load: 0, cut: false, firing: 0, starter: 0, pops: 0, valve: 0, interior: false, volume: 1, reverb: 1 };
    this._cluster = {};
    this._screen = {};
    if (this.model) {
      this.model.setLights(this.lights);
      this.model.setCabinLights(0, 'strada', 0);
      this.model.setCover(0);
    }
  }

  /** 每格畫面（在駕駛艙更新之後、聲音更新之前） */
  update(dt) {
    const car = this.car;
    if (!car) return;
    const game = this.game;
    const dtr = car.drivetrain;
    const step = game.playing ? dt : 0; // 暫停時時間不走
    this._time += step;
    const active = game.mode === 'driving' && game.vehicle === car;
    if (active !== this.active) this._switch(active);
    if (active && game.playing && !game._busy && game.input) this._keys(game.input);

    // 掀開翻蓋後才按下按鈕
    if (this.pending) {
      this.pending.timer -= step;
      if (this.pending.timer <= 0) {
        const { type } = this.pending;
        this.pending = null;
        this.engine.play('click', 0.2);
        if (type === 'start') dtr.start();
        else dtr.stop();
      }
    }
    dtr.update(step);
    this._events();

    // 下車熄火後，儀表過幾秒關掉
    if (!active && this.ignition && dtr.state === 'off' && !this.pending) {
      this.offTimer -= step;
      if (this.offTimer <= 0) this.ignition = false;
    }
    if (this.ignition) this.boot += step;
    this.coverHold = Math.max(0, this.coverHold - step);
    this.cover = approach(this.cover, this.coverHold > 0 ? 1 : 0, step * 4.5);
    this.model.setCover(this.cover * this.cover * (3 - 2 * this.cover));

    this._updateSignals(step, active);
    this._updateLights(active);
    this._updateCabinFill(dt, active);
    this._updateDisplays(dt, step, active);
    this._updateSound(dt, active);
    this._updateMarker(active);

    // 里程數：每 15 秒存一次
    const km = (Math.abs(car.forwardSpeed) * step) / 1000;
    this.odometer += km;
    this.trip += km;
    this._saveTimer += step;
    if (this._saveTimer > 15 && km > 0) {
      this._saveTimer = 0;
      saveOdometer(this._storage(), this.odometer);
    }
    this._hintTimer = Math.max(0, this._hintTimer - step);
    if (this._toast) {
      this._toast.delay -= step;
      if (this._toast.delay <= 0) {
        game.hud.showToast(this._toast.text, this._toast.duration);
        this._toast = null;
      }
    }
  }

  /** 上車／下車 */
  _switch(active) {
    this.active = active;
    const dtr = this.car.drivetrain;
    if (active) {
      if (!this.ignition) {
        this.ignition = true;
        this.boot = 0;
      }
      this.offTimer = 0;
      if (dtr.state === 'off' || dtr.state === 'stopping') this._press('start', START_DELAY);
      if (!this._helpShown) {
        this._helpShown = true;
        this._later(HELP, 0.5, 9000);
      }
    } else {
      this.signal = 0;
      this.pending = null;
      if (dtr.state !== 'off') {
        this.coverHold = Math.max(this.coverHold, 1.2);
        dtr.stop();
      }
      this.offTimer = IGNITION_OFF_DELAY;
      this.game.audio.engineOverride = false;
      saveOdometer(this._storage(), this.odometer);
    }
  }

  /** 掀開翻蓋，等一下再按啟動鈕（發動或熄火） */
  _press(type, delay = PRESS_DELAY) {
    if (type === 'start' && !this.ignition) {
      this.ignition = true;
      this.boot = 0;
    }
    this.pending = { type, timer: delay };
    this.coverHold = type === 'start' ? 2.6 : 1.3;
  }

  // ---------- 按鍵 ----------

  _keys(input) {
    const dtr = this.car.drivetrain;
    const hud = this.game.hud;
    const pressed = (code) => input.wasPressed(code);
    if (pressed('KeyI') && !this.pending) {
      if (dtr.state === 'off' || dtr.state === 'stopping') this._press('start');
      else this._press('stop');
    }
    for (const [code, dir] of [
      ['KeyE', 1],
      ['KeyQ', -1],
    ]) {
      if (!pressed(code)) continue;
      this.engine.play('click', 0.1); // 撥片的喀聲
      if (!dtr.running) {
        hud.showToast('引擎還沒發動：按 I 發動', 1800);
        continue;
      }
      const wasManual = dtr.manual;
      dtr.paddle(dir, this.car.forwardSpeed);
      if (dtr.manual && !wasManual && !this._manualHint) {
        this._manualHint = true;
        hud.showToast('手動換檔：E 升檔、Q 降檔（按 G 回到自動）', 2600);
      }
    }
    if (pressed('KeyG') && dtr.running) {
      dtr.manual = !dtr.manual;
      this.engine.play('click', 0.12);
      hud.showToast(dtr.manual ? '手動換檔（Q／E 撥片）' : '自動換檔', 1600);
    }
    MODE_ORDER.forEach((id, k) => {
      if (!pressed(`Digit${k + 1}`) && !pressed(`Numpad${k + 1}`)) return;
      this.engine.play('click', 0.14);
      if (!dtr.running) {
        hud.showToast('引擎還沒發動：按 I 發動', 1800);
        return;
      }
      dtr.setMode(id);
      const mode = DRIVE_MODES[id];
      const notes = { strada: '換檔平順、排氣閥門關小', sport: '換檔快、排氣閥門打開、鬆油門會放炮', corsa: '最快的換檔、最高的換檔轉速' };
      hud.showToast(`駕駛模式：${mode.label} ${mode.name}（${notes[id]}）`, 2400);
    });
    if (pressed('KeyZ')) this._toggleSignal(-1);
    if (pressed('KeyX')) this._toggleSignal(1);
    if (pressed('KeyC')) {
      this.hazard = !this.hazard;
      this.engine.play('click', 0.14);
      hud.showToast(this.hazard ? '警示燈：開' : '警示燈：關', 1300);
    }
    if (pressed('KeyL')) {
      this.highBeam = !this.highBeam;
      this.engine.play('click', 0.12);
      hud.showToast(this.highBeam ? '遠光燈：開' : '遠光燈：關', 1300);
    }
    // 引擎沒發動卻一直踩油門：提示一下
    const gas = input.isDown('KeyW') || input.isDown('ArrowUp');
    if (gas && dtr.state === 'off' && !this.pending && this._hintTimer <= 0) {
      this._hintTimer = 4;
      hud.showToast('引擎熄火中：按 I 發動', 2000);
    }
  }

  _toggleSignal(dir) {
    this.signal = this.signal === dir ? 0 : dir;
    this._signalTurned = false;
    this.blink = 0;
    this.engine.play('click', 0.1);
  }

  // ---------- 引擎事件（聲音、車身晃動） ----------

  _events() {
    const dtr = this.car.drivetrain;
    if (dtr.events.length === 0) return;
    for (const e of dtr.events) {
      this.engine.event(e);
      if (e.type === 'shift') this.model.kick(e.up ? -0.0045 : -0.0025); // 升檔斷油：車頭往前點一下
      else if (e.type === 'catch') {
        this.model.kick(0.0035); // 點火的瞬間引擎扭一下
        this.coverHold = Math.max(this.coverHold, 1);
      } else if (e.type === 'stopped') this.model.kick(-0.002);
      else if (e.type === 'lift' && dtr.mode.pops > 0.3) this.engine.pop(0.45 + dtr.mode.pops * 0.6);
    }
    dtr.events.length = 0;
  }

  // ---------- 方向燈、車燈 ----------

  _updateSignals(step, active) {
    const car = this.car;
    // 方向燈打了之後，方向盤轉過去再回正就自動取消（和真車一樣）
    if (this.signal !== 0) {
      const toward = -car.steer * this.signal; // 方向盤左轉時 steer 是正的
      if (toward > 0.12) this._signalTurned = true;
      else if (this._signalTurned && Math.abs(car.steer) < 0.03) this.signal = 0;
    }
    const blinking = this.hazard || (this.signal !== 0 && this.ignition);
    if (!blinking) {
      this.blink = 0;
      this._blinkOn = false;
      return;
    }
    this.blink = (this.blink + step) % BLINK;
    const on = this.blink < BLINK * 0.5;
    if (on !== this._blinkOn) {
      this._blinkOn = on;
      if (active) this.engine.play(on ? 'tick' : 'tock', 0.07); // 繼電器「滴、答」
    }
  }

  _updateLights(active) {
    const game = this.game;
    const car = this.car;
    const dtr = car.drivetrain;
    const L = this.lights;
    const ign = this.ignition;
    const night = game.dayNight ? game.dayNight.lights : 0;
    const rain = game.weather ? game.weather.rain : 0;
    const low = ign && (night > 0.04 || rain > 0.35);
    L.drl = ign ? 1 : 0;
    L.low = low ? 1 : 0;
    L.high = ign && this.highBeam ? 1 : 0;
    L.tail = low ? 1 : 0;
    L.brake = ign && active && (dtr.brake > 0 || dtr.launchHold || (car.controls.autoBrake && car.speed > 0.3)) ? 1 : 0;
    L.reverse = ign && dtr.gear === -1 ? 1 : 0;
    const blink = this._blinkOn ? 1 : 0;
    L.left = blink && (this.hazard || this.signal < 0) ? 1 : 0;
    L.right = blink && (this.hazard || this.signal > 0) ? 1 : 0;
    this.model.setLights(L);
    // 給晚上的燈光效果：頭燈照在路上的光、玩家車頭那盞真的聚光燈（遠光燈更亮更遠）
    car.headLight = L.high ? 1.6 : L.low ? 1 : 0;
    car.tailLight = Math.max(L.tail * 0.6, L.brake);

    // 駕駛艙裡的按鈕燈：啟動鈕（熄火時一閃一閃提示可以按）、駕駛模式
    let start = 0;
    if (ign) {
      if (dtr.state === 'cranking' || this.pending) start = 1;
      else if (dtr.running) start = 0.55;
      else start = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(this._time * 5));
    }
    this.model.setCabinLights(start, dtr.mode.id, ign ? 1 : 0);
  }

  // ---------- 儀表與中控螢幕 ----------

  _updateDisplays(dt, step, active) {
    const displays = this.model.displays;
    if (!this.ignition) {
      if (!this._blanked) {
        displays.blank();
        this._blanked = true;
      }
      return;
    }
    this._blanked = false;
    const car = this.car;
    // G 值（儀表上的球：加速往下、煞車往上、左轉往右，和身體感覺到的方向一樣）
    if (step > 0) {
      this.gLong = damp(this.gLong, -car.longAccel / 9.81, 8, step);
      this.gLat = damp(this.gLat, (car.forwardSpeed * car.yawRate) / 9.81, 8, step);
    }
    const first = active && this.game.view === 'first' ? 0 : 1;
    this._clusterTimer -= dt;
    this._screenTimer -= dt;
    if (this._clusterTimer <= 0) {
      this._clusterTimer = 1 / CLUSTER_FPS[first];
      displays.drawCluster(this._clusterState());
    }
    if (this._screenTimer <= 0) {
      this._screenTimer = 1 / SCREEN_FPS[first];
      displays.drawScreen(this._screenState());
    }
  }

  _clusterState() {
    const car = this.car;
    const dtr = car.drivetrain;
    const game = this.game;
    const L = this.lights;
    const s = this._cluster;
    s.boot = this.boot;
    s.rpm = dtr.rpm;
    s.gear = dtr.gearLabel;
    s.kmh = Math.abs(car.forwardSpeed) * 3.6;
    s.mode = dtr.mode.id;
    s.manual = dtr.manual;
    s.shiftLight = dtr.shiftLight;
    s.coolant = dtr.coolant;
    s.oil = dtr.oil;
    s.fuel = dtr.fuel;
    s.odometer = this.odometer;
    s.trip = this.trip;
    s.clock = game.dayNight ? game.dayNight.label : '';
    s.temperature = this._temperature();
    s.running = dtr.running;
    s.cranking = dtr.state === 'cranking' || Boolean(this.pending && this.pending.type === 'start');
    s.left = L.left > 0;
    s.right = L.right > 0;
    s.low = L.low > 0;
    s.high = L.high > 0;
    s.tc = dtr.wheelSlip > 0.25;
    s.launch = dtr.launchHold || dtr.launching;
    s.brake = car.controls.handbrake && this.active;
    return s;
  }

  _screenState() {
    const car = this.car;
    const dtr = car.drivetrain;
    const game = this.game;
    const s = this._screen;
    s.boot = this.boot;
    s.mode = dtr.mode.id;
    s.clock = game.dayNight ? game.dayNight.label : '';
    s.weather = game.weather ? game.weather.label : '';
    s.temperature = this._temperature();
    s.running = dtr.running;
    s.rpm = dtr.rpm;
    s.coolant = dtr.coolant;
    s.oil = dtr.oil;
    s.heading = ((((-car.yaw * 180) / Math.PI) % 360) + 360) % 360; // 0 北、90 東
    s.gLat = this.gLat;
    s.gLong = this.gLong;
    const torque = dtr.running ? Math.max(0, dtr.torque) : 0;
    s.torque = torque;
    s.power = (torque * dtr.rpm * 2 * Math.PI) / 60 / 1000;
    return s;
  }

  /** 氣溫：和一般車的儀表一樣（[即時天氣] 跟著台北天氣時是真的氣溫，不然看季節和時間估計） */
  _temperature() {
    const { dayNight, weather } = this.game;
    if (!dayNight || !weather) return 20;
    return weather.temperature(dayNight.hour);
  }

  // ---------- 引擎聲 ----------

  _updateSound(dt, active) {
    const game = this.game;
    const audio = game.audio;
    const engine = this.engine;
    if (audio.ready && engine.status === 'idle') engine.init(); // 玩家第一次點畫面後才能載入
    audio.engineOverride = active; // 開這台車時，一般車的引擎聲關掉
    if (!engine.ready) return;
    const car = this.car;
    const dtr = car.drivetrain;
    const s = this._sound;
    const camera = game.camera;
    const distance = camera ? Math.hypot(camera.position.x - car.position.x, camera.position.y - car.position.y, camera.position.z - car.position.z) : 0;
    const fade = clamp(1 - distance / HEARING, 0, 1);
    s.audible = dtr.state !== 'off' && (active || fade > 0);
    s.volume = active ? 1 : fade * fade;
    s.rpm = dtr.rpm;
    s.throttle = dtr.throttle;
    s.load = dtr.load;
    const shift = dtr.shift;
    s.cut = dtr.cut || Boolean(shift && shift.up && shift.timer < shift.cut);
    s.firing = dtr.running ? 1 : 0;
    s.starter = dtr.state === 'cranking' ? 1 : 0;
    s.pops = dtr.mode.pops;
    // 排氣閥門：街道模式只在高轉速打開；運動、賽道模式一直開著
    s.valve = clamp(Math.max(dtr.mode.valve, (dtr.rpm - 4300) / 2200), 0, 1);
    s.interior = active && game.view === 'first';
    s.reverb = 1;
    engine.update(dt, s);
  }

  // ---------- 小地圖標記、重生 ----------

  /** 真實地圖（沒有任務標記）：走路時小地圖上標出超跑停在哪裡 */
  _updateMarker(active) {
    const game = this.game;
    if (!game.minimap || game.world.mapName !== 'xinyi') return;
    const car = this.car;
    if (active) {
      if (game.minimap.markers !== this._noMarkers) game.minimap.markers = this._noMarkers;
      return;
    }
    MARKER.x = car.position.x;
    MARKER.z = car.position.z;
    if (game.minimap.markers !== this._markers) game.minimap.markers = this._markers;
  }

  /**
   * 重生（昏倒送醫、回到出生點）時：把超跑停到 (x, z) 附近的路邊，引擎熄火、燈號歸零。
   * 真實地圖從道路資料找最近、沒有被其他車或建築擋住的路邊；方格地圖停回出生點旁邊。
   */
  respawnNear(x, z) {
    const car = this.car;
    const game = this.game;
    if (!car || game.vehicle === car) return;
    const spot = this._findCurb(x, z) ?? car._home;
    if (!spot) return;
    const dtr = car.drivetrain;
    Object.assign(dtr, { state: 'off', rpm: 0, gear: 0, shift: null, clutch: 'open', pedal: 0, throttle: 0, cut: false, launchHold: false, launching: false, wheelSlip: 0 });
    dtr.events.length = 0;
    dtr.fuel = Math.max(dtr.fuel, 0.82); // 順便加滿油
    this.pending = null;
    this.ignition = false;
    this.signal = 0;
    this.hazard = false;
    this.coverHold = 0;
    this.cover = 0;
    car.place(spot.x, game.world.groundHeightAt(spot.x, spot.z), spot.z, spot.yaw);
    car.followGround(game.vehicles.heightAt, 0, true);
    car.setHome();
    car.longAccel = 0;
    car.bodyPitch = 0;
    car.bodyRoll = 0;
    car.impact = 0;
    car.impactTimer = 0;
    car.wake();
    Object.assign(this.model, { pitch: 0, pitchVel: 0, roll: 0, rollVel: 0, nod: 0 });
    game.vehicles.refresh(car);
    if (spot !== car._home) game.roads?.markParked?.([{ type: 'svj', x: spot.x, z: spot.z }]); // AI 司機不會開進這個車道撞上去
    game.parkedCars?.clearAhead(car); // [路寬] 前面一格空著，才開得出來
    this._later(game.world.mapName === 'xinyi' ? '你的 V12 超跑停在附近的路邊（小地圖上的綠色標記）' : '你的 V12 超跑停在出生點旁邊', 2.4, 3600);
  }

  _findCurb(x, z) {
    const { world } = this.game;
    const graph = world.graph;
    if (!graph) return null;
    const spec = this.car.spec;
    const p = { x: 0, z: 0, tx: 1, tz: 0 };
    for (const bay of graph.baysNear(x, z, 45)) if (!nearMine(this.game.vehicles, this.car, bay) && this._fits(bay)) return bay; // [路寬] 先找停車格
    const candidates = [];
    const offsetFromEdge = 0.3 + spec.width / 2;
    for (const e of graph.edges) {
      if (e.internal || e.length < 24 || e.half < 2.6) continue;
      const s0 = graph.trim(e, true, 'right') + 10;
      const s1 = e.length - graph.trim(e, false, 'right') - 10;
      for (let s = s0; s <= s1; s += 4) {
        e.line.at(s, p);
        if (Math.abs(p.x - x) > 170 || Math.abs(p.z - z) > 170) continue;
        if (e.crosswalks.some((c) => Math.abs(c.s - s) < 7)) continue;
        const offset = e.half - offsetFromEdge; // 靠右側路邊，順著車流方向
        const cx = p.x - p.tz * offset;
        const cz = p.z + p.tx * offset;
        const d = Math.hypot(cx - x, cz - z) + (e.rank >= 3 ? 8 : 0); // 小一點的路優先（不擋大馬路的車流）
        candidates.push({ d, x: cx, z: cz, yaw: Math.atan2(-p.tx, -p.tz) });
      }
    }
    candidates.sort((a, b) => a.d - b.d);
    for (let k = 0; k < Math.min(120, candidates.length); k++) {
      if (this._fits(candidates[k])) return candidates[k];
    }
    return null;
  }

  /** 這個位置停得下嗎：不壓到建築、路燈、樹，也不和其他車重疊 */
  _fits(spot) {
    const { world, vehicles } = this.game;
    const car = this.car;
    if (world.footprints && world.footprints.blocked(spot.x, spot.z, car.halfWidth + 0.2)) return false;
    const o = this._probe;
    const s = Math.sin(spot.yaw);
    const c = Math.cos(spot.yaw);
    o.position.x = spot.x;
    o.position.z = spot.z;
    o.fx = -s;
    o.fz = -c;
    o.rx = c;
    o.rz = -s;
    o.halfLength = car.halfLength + 0.4;
    o.halfWidth = car.halfWidth + 0.15;
    const r = car.radius + 1;
    const y = world.groundHeightAt(spot.x, spot.z);
    world.collision.query(spot.x - r, spot.z - r, spot.x + r, spot.z + r, this._boxes);
    for (const box of this._boxes) {
      if (box.maxY <= y + 0.45 || box.minY >= y + car.height) continue;
      if (box.obb ? obbVsObb(o, box.obb) : obbVsAabb(o, box)) return false;
    }
    for (const other of vehicles.query(spot.x - r - 3, spot.z - r - 3, spot.x + r + 3, spot.z + r + 3, this._near)) {
      if (other === car) continue;
      if (obbVsObb(o, other)) return false;
    }
    return true;
  }

  _later(text, delay, duration) {
    this._toast = { text, delay, duration };
  }

  /** 和遊戲存檔用同一個儲存空間（不能存檔時是記憶體） */
  _storage() {
    return this.game.save?.storage ?? globalThis.localStorage;
  }

  /**
   * 車廂補光：白天依太陽、天空的亮度，晚上剩一點路燈的光。
   * 坐在車裡（第一人稱）時全開（像眼睛適應了車內的亮度），在車外看時打 3 折，免得車窗裡看起來像在發光。
   */
  _updateCabinFill(dt, active) {
    const env = this.game.environment;
    if (!env?.sun || !env.hemisphere) return;
    this._fillView = damp(this._fillView, active && this.game.view === 'first' ? 1 : 0, 5, dt);
    const k = 0.3 + 0.7 * this._fillView;
    const lights = this.game.dayNight?.lights ?? 0;
    CABIN_FILL.value
      .copy(env.sun.color)
      .multiplyScalar(env.sun.intensity * FILL_SUN * k)
      .add(_fill.copy(env.hemisphere.color).multiplyScalar(env.hemisphere.intensity * FILL_SKY * k))
      .add(_fill.copy(NIGHT_FILL_COLOR).multiplyScalar(lights * FILL_NIGHT));
  }

  dispose() {
    saveOdometer(this._storage(), this.odometer);
    this.engine.dispose();
  }
}

function loadOdometer(storage) {
  try {
    const saved = JSON.parse(storage.getItem(STORAGE_KEY) ?? 'null');
    if (saved && Number.isFinite(saved.odometer) && saved.odometer >= 0) return saved.odometer;
  } catch {
    // 讀不到就用新車的里程
  }
  return 3180;
}

function saveOdometer(storage, odometer) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ odometer: Math.round(odometer * 10) / 10 }));
  } catch {
    // 不能儲存就算了
  }
}
