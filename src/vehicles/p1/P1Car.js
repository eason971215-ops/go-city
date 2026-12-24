import { P1_STORAGE_KEY } from '../../game/saveKeys.js';
import { Color } from 'three';
import { P1Engine } from '../../audio/P1Engine.js';
import { approach, clamp, damp } from '../../utils/math.js';
import { PlayerCar } from '../svj/PlayerCar.js';
import { DRIVE_MODES, MODE_ORDER } from './Drivetrain.js';
import { P1_CABIN_FILL } from './materials.js';

const STORAGE_KEY = P1_STORAGE_KEY; // 里程數（關掉網頁再打開還在）
// 車廂補光（見 materials.js 的 P1_CABIN_FILL）
const FILL_SUN = 2.4;
const FILL_SKY = 7;
const FILL_NIGHT = 1.2;
const NIGHT_FILL_COLOR = new Color(0.5, 0.56, 0.72);
const _fill = new Color();
const START_DELAY = 0.5; // 上車後幾秒自動按下啟動鈕（車門先關上）
const IGNITION_OFF_DELAY = 1.8; // 下車後，儀表再亮幾秒才關掉
const BLINK = 0.7; // 方向燈一閃一滅的週期（秒）
const CLUSTER_FPS = [30, 8]; // 儀表每秒重畫幾次：駕駛座視角、其他
const SCREEN_FPS = [15, 4]; // 中控螢幕
const HEARING = 95; // 離車子多遠就聽不到（公尺）
const DOOR_OPEN_TIME = 0.85; // 蝴蝶門打開要幾秒
const DOOR_CLOSE_TIME = 0.6;
const DOOR_HEARING = 30;
export const P1_COLOR = '#ff5a10';
const MARKER = { x: 0, z: 0, color: '#ff7a1a', label: 'V8', name: 'V8 油電超跑' };
// 排氣的響度（各駕駛模式；一般模式高轉速才變大聲）
const VALVE = { e: 0, normal: 0.3, sport: 0.7, track: 0.85, race: 1 };
// 主動尾翼：升起的高度（公尺）、角度（弧度，後緣往上）
const WING = { stow: [0, 0], road: [0.12, 0.1], track: [0.22, 0.2], race: [0.3, 0.29] };
const ROAD_WING_UP = 120 / 3.6; // 一般、運動模式超過這個速度尾翼升起
const ROAD_WING_DOWN = 95 / 3.6;
const AIRBRAKE_SPEED = 110 / 3.6; // 超過這個速度重踩煞車，尾翼立起來當空氣煞車
const HELP =
  'V8 油電超跑　I 油電系統開／關　W 油門　S 煞車／倒車　Q E 換檔撥片　G 自動／手動　1～5 駕駛模式（純電／一般／運動／賽道／競賽）　按住 Shift：IPAS 電力加速　B 尾翼 DRS　O 車門　Z X 方向燈　C 警示燈　L 遠光燈　V 駕駛座視角';
const MODE_NOTES = {
  e: '只用電動馬達、引擎熄火（超過 120 km/h 或電池快沒電會自動發動引擎；按 2～5 換回引擎）',
  normal: '換檔平順，高速時尾翼升起一點',
  sport: '換檔更快、馬達輔助更多，鬆油門有渦輪洩壓聲',
  track: '尾翼升起、換檔最快，引擎一邊幫電池充電',
  race: '車身降低 5 公分、尾翼升到最高、下壓力最大',
};

/**
 * 玩家的 V8 油電超跑：把車子（Vehicle）、模型（P1Model）、油電傳動（P1Drivetrain）、
 * 聲音（P1Engine）、儀表與中控螢幕（P1Displays）串在一起。
 *
 * - 上車：蝴蝶門打開 → 坐進去關門 → 自動按下啟動鈕（READY）→ 馬達帶動引擎發動（純電模式不發動）
 * - 下車：油電系統關閉、引擎熄火 → 蝴蝶門打開再關上 → 幾秒後儀表關掉
 * - 按鍵（只有開這台車時有效）：I 油電系統、Q／E 撥片、G 自動／手動、1～5 駕駛模式、按住 Shift＝IPAS、
 *   B 尾翼 DRS、O 車門（停車時）、Z／X 方向燈、C 警示燈、L 遠光燈
 * - 主動空力：尾翼依模式與車速升降、改變角度；DRS 放平減少風阻；高速重踩煞車時立起來當空氣煞車；
 *   車頭的襟翼跟著尾翼平衡；競賽模式車身降低。下壓力會真的增加輪胎抓地力，尾翼角度也會改變風阻。
 */
export class P1Car {
  constructor(game) {
    this.game = game;
    this.car = game.vehicles.cars.find((car) => car.spec.custom === 'p1') ?? null;
    this.model = this.car ? this.car.custom : null;
    this.engine = new P1Engine(game.audio);
    this.active = false;
    this.ignition = false; // 儀表、車燈有電
    this.boot = 0;
    this.offTimer = 0;
    this.startTimer = -1; // 上車後倒數，到 0 自動啟動
    this.signal = 0;
    this.hazard = false;
    this.highBeam = false;
    this.blink = 0;
    this.drs = false;
    this.airbrake = false;
    this.aero = { height: 0, angle: 0, flap: 0 };
    this.flame = 0;
    this.door = 0; // 0 關 → 1 全開
    this.doorOpen = false; // 按 O 打開
    this.doorHold = 0; // 上下車時車門開著的秒數
    this.odometer = loadOdometer(this._storage());
    this.trip = 0;
    this.gLat = 0;
    this.gLong = 0;
    this._roadWing = false;
    this._wingTarget = 0;
    this._wasAirbrake = false;
    this._fillView = 0;
    this._signalTurned = false;
    this._blinkOn = false;
    this._saveTimer = 0;
    this._clusterTimer = 0;
    this._screenTimer = 0;
    this._blanked = true;
    this._helpShown = false;
    this._manualHint = false;
    this._ipasHint = false;
    this._hintTimer = 0;
    this._toast = null;
    this._time = 0;
    // 給 PlayerCar 的找路邊停車位（_findCurb、_fits）用
    this._boxes = [];
    this._near = [];
    this._probe = { position: { x: 0, z: 0 }, fx: 0, fz: -1, rx: 1, rz: 0, halfLength: 0, halfWidth: 0 };
    this.lights = { drl: 0, low: 0, high: 0, tail: 0, brake: 0, reverse: 0, left: 0, right: 0 };
    this._sound = { audible: false, rpm: 0, throttle: 0, load: 0, cut: false, firing: 0, starter: 0, pops: 0, valve: 0, boost: 0, motorRpm: 0, motorLoad: 0, interior: false, volume: 1, reverb: 1 };
    this._cluster = {};
    this._screen = {};
    if (this.model) {
      this.model.setLights(this.lights);
      this.model.setCabinLights(0, null, 0, 0, 0);
      this.model.setDoors(0);
      this.model.setAero(0, 0, 0);
      this.model.setFlame(0);
    }
  }

  /** 每格畫面（在 V12 超跑之後、聲音更新之前） */
  update(dt) {
    const car = this.car;
    if (!car) return;
    const game = this.game;
    const dtr = car.drivetrain;
    const step = game.playing ? dt : 0; // 暫停時時間不走
    this._time += step;
    const active = game.mode === 'driving' && game.vehicle === car;
    if (active !== this.active) this._switch(active);
    const input = game.input;
    const controlling = active && game.playing && !game._busy && input;
    if (controlling) this._keys(input);
    // 上車後自動啟動油電系統
    if (this.startTimer >= 0) {
      this.startTimer -= step;
      if (this.startTimer < 0 && active && !dtr.ready) this._power(true);
    }
    // IPAS：按住 Shift
    const ipas = Boolean(controlling && dtr.ready && (input.isDown('ShiftLeft') || input.isDown('ShiftRight')));
    if (ipas && !dtr.ipas && !this._ipasHint) {
      this._ipasHint = true;
      game.hud.showToast('IPAS：電動馬達全力輸出（會用掉電池的電）', 2400);
    }
    dtr.ipas = ipas;
    dtr.update(step);
    this._events(active);

    // 下車後，儀表過幾秒關掉
    if (!active && this.ignition && !dtr.ready && dtr.state === 'off') {
      this.offTimer -= step;
      if (this.offTimer <= 0) this.ignition = false;
    }
    if (this.ignition) this.boot += step;
    this.flame = Math.max(0, this.flame - step * 9);
    this.model.setFlame(this.flame);

    this._updateDoors(step);
    this._updateAero(step, active);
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
    const { game } = this;
    this.active = active;
    const dtr = this.car.drivetrain;
    if (active) {
      if (!this.ignition) {
        this.ignition = true;
        this.boot = 0;
      }
      this.offTimer = 0;
      if (!game.boarding?.animated) this.doorHold = Math.max(this.doorHold, 0.9); // 車門打開、坐進去之後關上（[上下車] 演過上車動作的，車門已經開關過了）
      if (!dtr.ready) this.startTimer = START_DELAY;
      if (!this._helpShown) {
        this._helpShown = true;
        this._later(HELP, 0.6, 10000);
      }
    } else {
      this.signal = 0;
      this.startTimer = -1;
      this.drs = false;
      dtr.ipas = false;
      this.doorHold = game.boarding?.active ? 0.3 : 1.6; // [上下車] 動作中由 DoorRig 決定開多久；下車：車門打開，人走出來再關上
      if (dtr.ready) this._power(false);
      this.offTimer = IGNITION_OFF_DELAY;
      saveOdometer(this._storage(), this.odometer);
    }
  }

  /** 按下啟動鈕：on 啟動油電系統（READY），否則關閉 */
  _power(on) {
    const dtr = this.car.drivetrain;
    this.engine.play('click', 0.2);
    if (on) {
      if (!this.ignition) {
        this.ignition = true;
        this.boot = 0;
      }
      dtr.powerOn();
    } else dtr.powerOff();
  }

  // ---------- 按鍵 ----------

  _keys(input) {
    const car = this.car;
    const dtr = car.drivetrain;
    const hud = this.game.hud;
    const pressed = (code) => input.wasPressed(code);
    if (pressed('KeyI')) {
      this.startTimer = -1;
      this._power(!dtr.ready);
    }
    for (const [code, dir] of [
      ['KeyE', 1],
      ['KeyQ', -1],
    ]) {
      if (!pressed(code)) continue;
      this.engine.play('click', 0.1); // 撥片的喀聲
      if (!dtr.ready) {
        hud.showToast('油電系統還沒啟動：按 I 啟動', 1800);
        continue;
      }
      const wasManual = dtr.manual;
      dtr.paddle(dir, car.forwardSpeed);
      if (dtr.manual && !wasManual && !this._manualHint) {
        this._manualHint = true;
        hud.showToast('手動換檔：E 升檔、Q 降檔（按 G 回到自動）', 2600);
      }
    }
    if (pressed('KeyG') && dtr.ready) {
      dtr.manual = !dtr.manual;
      this.engine.play('click', 0.12);
      hud.showToast(dtr.manual ? '手動換檔（Q／E 撥片）' : '自動換檔', 1600);
    }
    MODE_ORDER.forEach((id, k) => {
      if (!pressed(`Digit${k + 1}`) && !pressed(`Numpad${k + 1}`)) return;
      if (!dtr.ready) {
        this.engine.play('click', 0.14);
        hud.showToast('油電系統還沒啟動：按 I 啟動', 1800);
        return;
      }
      const error = dtr.setMode(id, car.forwardSpeed);
      if (error) {
        this.engine.play('beep', 0.14);
        hud.showToast(error, 2200);
        return;
      }
      this.engine.play('chime', 0.12);
      const mode = DRIVE_MODES[id];
      hud.showToast(`駕駛模式：${mode.label} ${mode.name}（${MODE_NOTES[id]}）`, 2600);
    });
    if (pressed('KeyB')) {
      this.engine.play('click', 0.12);
      if (!dtr.ready || dtr.mode.aero === 'stow') hud.showToast('純電模式（或系統關閉時）尾翼收著，不能用 DRS', 2000);
      else if (this.aero.height < 0.05 && !this.drs) hud.showToast('尾翼還沒升起來：時速 120 以上，或賽道、競賽模式才會升起', 2400);
      else {
        this.drs = !this.drs;
        hud.showToast(this.drs ? 'DRS 開：尾翼放平、減少風阻（踩煞車自動關閉）' : 'DRS 關', 2000);
      }
    }
    if (pressed('KeyO')) {
      if (Math.abs(car.forwardSpeed) > 1) hud.showToast('車子停下來才能開車門', 1600);
      else {
        this.doorOpen = !this.doorOpen;
        hud.showToast(this.doorOpen ? '蝴蝶門：打開（再按 O 關上）' : '蝴蝶門：關上', 1500);
      }
    }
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
    // 系統沒啟動卻一直踩油門：提示一下
    const gas = input.isDown('KeyW') || input.isDown('ArrowUp');
    if (gas && !dtr.ready && this.startTimer < 0 && this._hintTimer <= 0) {
      this._hintTimer = 4;
      hud.showToast('油電系統關閉中：按 I 啟動', 2000);
    }
  }

  _toggleSignal(dir) {
    this.signal = this.signal === dir ? 0 : dir;
    this._signalTurned = false;
    this.blink = 0;
    this.engine.play('click', 0.1);
  }

  // ---------- 傳動系統的事件（聲音、車身晃動、排氣火焰） ----------

  _events(active) {
    const dtr = this.car.drivetrain;
    if (dtr.events.length === 0) return;
    const hud = this.game.hud;
    for (const e of dtr.events) {
      this.engine.event(e);
      switch (e.type) {
        case 'shift':
          this.model.kick(e.up ? -0.003 : -0.002); // 馬達補扭力，點頭比 V12 小
          if (e.crack > 0.05) this.flame = Math.max(this.flame, 0.7);
          break;
        case 'catch':
          this.model.kick(0.003);
          break;
        case 'stopped':
          this.model.kick(-0.0018);
          break;
        case 'lift':
          if (dtr.mode.pops > 0.3) {
            this.engine.pop(0.4 + dtr.mode.pops * 0.6);
            this.flame = 1;
          }
          break;
        case 'flutter':
          // 一般模式：洩壓閥「噗嘶」；運動以上：壓縮機喘振「嘟嘟嘟」
          if (dtr.mode.id === 'normal') this.engine.blowoff(0.45 + e.strength * 0.6);
          else this.engine.flutter(0.4 + e.strength * 0.7);
          break;
        case 'evExit':
          if (active) hud.showToast(`${e.reason}：自動發動引擎，換回一般模式`, 2600);
          break;
        case 'launch':
          if (active) hud.showToast('彈射起步！', 1200);
          break;
        default:
          break;
      }
    }
    dtr.events.length = 0;
  }

  // ---------- 車門、主動空力 ----------

  _updateDoors(step) {
    const car = this.car;
    if (Math.abs(car.forwardSpeed) > 2) {
      this.doorOpen = false; // 開動了：車門自動關上
      this.doorHold = 0;
    }
    this.doorHold = Math.max(0, this.doorHold - step);
    const target = this.doorOpen || this.doorHold > 0 ? 1 : 0;
    const before = this.door;
    this.door = approach(this.door, target, step / (target > this.door ? DOOR_OPEN_TIME : DOOR_CLOSE_TIME));
    if (before === 0 && this.door > 0) this._nearSound('doorOpen', 0.22, DOOR_HEARING);
    else if (before > 0 && this.door === 0) this._nearSound('doorClose', 0.3, DOOR_HEARING);
    if (before !== this.door) this.model.setDoors(this.door);
  }

  _updateAero(step, active) {
    const car = this.car;
    const dtr = car.drivetrain;
    const model = this.model;
    const speed = Math.abs(car.forwardSpeed);
    const setting = dtr.ready ? dtr.mode.aero : 'stow';
    // 空氣煞車：高速重踩煞車
    const braking = active && dtr.brake > 0.5 && car.forwardSpeed > 0;
    if (braking && speed > AIRBRAKE_SPEED && setting !== 'stow') this.airbrake = true;
    else if (!braking || speed < 60 / 3.6) this.airbrake = false;
    if (this.drs && (braking || setting === 'stow')) this.drs = false;
    // 一般、運動模式：高速時才升起（有一點遲滯，不會一直升升降降）
    if (speed > ROAD_WING_UP) this._roadWing = true;
    else if (speed < ROAD_WING_DOWN) this._roadWing = false;
    let [height, angle] = WING[setting] ?? WING.stow;
    if (setting === 'road' && !this._roadWing) {
      height = 0;
      angle = 0;
    }
    if (this.drs && height > 0) angle = 0.015;
    if (this.airbrake) {
      height = Math.max(height, 0.22);
      angle = 0.95;
    }
    if (Math.abs(height - this._wingTarget) > 0.05 || (this.airbrake && !this._wasAirbrake)) this._nearSound('wing', 0.12, 40);
    this._wingTarget = height;
    this._wasAirbrake = this.airbrake;
    const a = this.aero;
    a.height = approach(a.height, height, step * 0.32);
    a.angle = approach(a.angle, angle, step * (this.airbrake ? 3.4 : 1.1));
    a.flap = approach(a.flap, this.drs ? 0 : Math.min(0.45, a.angle * 0.8 + (setting === 'race' ? 0.08 : 0)), step * 1.4);
    model.setAero(a.height, a.angle, a.flap);
    model.lower = approach(model.lower, dtr.ready ? dtr.mode.lower : 0, step * 0.04);
    // 物理：下壓力讓輪胎抓得更牢（前後、側向），尾翼角度與高度增加風阻
    const downforce = (a.height * 0.00016 + a.angle * 0.00006 + model.lower * 0.0004) * (this.drs ? 0.55 : 1);
    dtr.downforce = downforce;
    car.aeroGrip = 1 + (downforce * speed * speed) / dtr.spec.grip;
    car.aeroDrag = 1 + a.height * 0.6 + a.angle * 0.55;
  }

  /** 儀表、螢幕上的主動空力狀態 */
  _aeroLabel() {
    if (this.airbrake) return 'AIRBRAKE';
    if (this.drs) return 'DRS';
    const dtr = this.car.drivetrain;
    if (!dtr.ready || dtr.mode.aero === 'stow') return 'STOWED';
    if (dtr.mode.aero === 'road') return this.aero.height > 0.02 ? 'WING UP' : 'ROAD';
    return dtr.mode.aero === 'race' ? 'RACE' : 'TRACK';
  }

  // ---------- 方向燈、車燈 ----------

  _updateSignals(step, active) {
    const car = this.car;
    // 方向燈打了之後，方向盤轉過去再回正就自動取消
    if (this.signal !== 0) {
      const toward = -car.steer * this.signal;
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
      if (active) this.engine.play(on ? 'tick' : 'tock', 0.07);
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
    L.brake = ign && active && (dtr.brake > 0 || dtr.launchHold || this.airbrake || (car.controls.autoBrake && car.speed > 0.3)) ? 1 : 0;
    L.reverse = ign && dtr.gear === -1 ? 1 : 0;
    const blink = this._blinkOn ? 1 : 0;
    L.left = blink && (this.hazard || this.signal < 0) ? 1 : 0;
    L.right = blink && (this.hazard || this.signal > 0) ? 1 : 0;
    this.model.setLights(L);
    car.headLight = L.high ? 1.6 : L.low ? 1 : 0;
    car.tailLight = Math.max(L.tail * 0.6, L.brake);
    // 駕駛艙的按鍵燈：啟動鈕（關閉時一閃一閃提示可以按）、駕駛模式、方向盤上的 IPAS 與 DRS
    let start = 0;
    if (ign) {
      if (dtr.state === 'cranking' || this.startTimer >= 0) start = 1;
      else if (dtr.ready) start = 0.6;
      else start = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(this._time * 5));
    }
    const ipas = dtr.ipasActive ? 1 : dtr.ready && dtr.soc > 0.05 ? 0.25 : 0;
    const drs = this.drs ? 1 : dtr.ready && this.aero.height > 0.05 ? 0.25 : 0;
    this.model.setCabinLights(start, dtr.ready ? dtr.mode.id : null, ipas, drs, ign ? 1 : 0);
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
      displays.drawScreen(this._screenState(), step > 0 ? 1 / SCREEN_FPS[first] : 0);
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
    s.soc = dtr.soc;
    s.motorKw = dtr.motorPower;
    s.ipas = dtr.ipas;
    s.ipasActive = dtr.ipasActive;
    s.ready = dtr.ready;
    s.electric = dtr.electric;
    s.cranking = dtr.state === 'cranking' || this.startTimer >= 0;
    s.drs = this.drs;
    s.airbrake = this.airbrake;
    s.aeroLabel = this._aeroLabel();
    s.wingHeight = this.aero.height;
    s.wingAngle = this.aero.angle;
    s.fuel = dtr.fuel;
    s.coolant = dtr.coolant;
    s.odometer = this.odometer;
    s.trip = this.trip;
    s.clock = game.dayNight ? game.dayNight.label : '';
    s.temperature = this._temperature();
    s.left = L.left > 0;
    s.right = L.right > 0;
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
    s.manual = dtr.manual;
    s.clock = game.dayNight ? game.dayNight.label : '';
    s.weather = game.weather ? game.weather.label : '';
    s.temperature = this._temperature();
    s.running = dtr.running;
    s.ready = dtr.ready;
    s.electric = dtr.electric;
    s.ipasActive = dtr.ipasActive;
    s.soc = dtr.soc;
    s.kmh = Math.abs(car.forwardSpeed) * 3.6;
    s.engineKw = dtr.running ? (Math.max(0, dtr.torque) * dtr.rpm * 2 * Math.PI) / 60 / 1000 : 0;
    s.motorKw = dtr.motorPower;
    s.chargeKw = dtr.chargePower;
    s.drs = this.drs;
    s.airbrake = this.airbrake;
    s.aeroLabel = this._aeroLabel();
    s.wingHeight = this.aero.height;
    s.wingAngle = this.aero.angle;
    s.lower = this.model.lower;
    s.heading = ((((-car.yaw * 180) / Math.PI) % 360) + 360) % 360; // 0 北、90 東
    s.gLat = this.gLat;
    s.gLong = this.gLong;
    return s;
  }

  /** 氣溫：和一般車的儀表一樣（[即時天氣] 跟著台北天氣時是真的氣溫） */
  _temperature() {
    const { dayNight, weather } = this.game;
    if (!dayNight || !weather) return 20;
    return weather.temperature(dayNight.hour);
  }

  // ---------- 聲音 ----------

  _updateSound(dt, active) {
    const game = this.game;
    const audio = game.audio;
    const engine = this.engine;
    if (audio.ready && engine.status === 'idle') engine.init(); // 玩家第一次點畫面後才能載入
    if (active) audio.engineOverride = true; // 開這台車時，一般車的引擎聲關掉（V12 超跑那邊每格會先設回 false）
    if (!engine.ready) return;
    const car = this.car;
    const dtr = car.drivetrain;
    const s = this._sound;
    const fade = clamp(1 - this._cameraDistance() / HEARING, 0, 1);
    s.audible = (dtr.ready || dtr.state !== 'off') && (active || fade > 0);
    s.volume = active ? 1 : fade * fade;
    s.rpm = dtr.rpm;
    s.throttle = dtr.throttle;
    s.load = dtr.load;
    const shift = dtr.shift;
    s.cut = dtr.cut || Boolean(shift && shift.up && shift.timer < shift.cut);
    s.firing = dtr.running ? 1 : 0;
    s.starter = dtr.state === 'cranking' ? 1 : 0;
    s.pops = dtr.mode.pops;
    s.valve = clamp(Math.max(VALVE[dtr.mode.id] ?? 0.4, (dtr.rpm - 4500) / 2500), 0, 1);
    s.boost = dtr.boost;
    s.motorRpm = dtr.ready ? dtr.shaft : 0;
    s.motorLoad = clamp(dtr.motorTorque / dtr.spec.motor.torque, -1, 1);
    s.interior = active && game.view === 'first';
    s.reverb = 1;
    engine.update(dt, s);
  }

  _cameraDistance() {
    const camera = this.game.camera;
    const p = this.car.position;
    return camera ? Math.hypot(camera.position.x - p.x, camera.position.y - p.y, camera.position.z - p.z) : 0;
  }

  /** 車子附近才聽得到的一次性聲音（車門、尾翼） */
  _nearSound(name, volume, hearing) {
    const fade = clamp(1 - this._cameraDistance() / hearing, 0, 1);
    if (fade > 0.02) this.engine.play(name, volume * fade);
  }

  // ---------- 小地圖標記、重生 ----------

  /** 真實地圖：沒在開這台車時，小地圖上標出它停在哪裡（橘色） */
  _updateMarker(active) {
    const game = this.game;
    const minimap = game.minimap;
    if (!minimap || game.world.mapName !== 'xinyi') return;
    if (active) {
      if (minimap.p1) minimap.p1 = null;
      return;
    }
    MARKER.x = this.car.position.x;
    MARKER.z = this.car.position.z;
    if (minimap.p1 !== MARKER) minimap.p1 = MARKER;
  }

  /**
   * 重生（昏倒送醫、回家、從鑰匙架叫車）時：把車停到 (x, z) 附近的路邊，系統關閉、燈號歸零。
   * 找停車位的方法和 V12 超跑一樣（PlayerCar 的 _findCurb、_fits）。
   */
  respawnNear(x, z, announce = true) {
    const car = this.car;
    const game = this.game;
    if (!car || game.vehicle === car) return;
    const spot = this._findCurb(x, z) ?? car._home;
    if (!spot) return;
    const dtr = car.drivetrain;
    Object.assign(dtr, {
      ready: false,
      state: 'off',
      rpm: 0,
      shaft: 0,
      gear: 0,
      shift: null,
      clutch: 'open',
      pedal: 0,
      throttle: 0,
      cut: false,
      launchHold: false,
      launching: false,
      wheelSlip: 0,
      boost: 0,
      motorTorque: 0,
      motorPower: 0,
      ipas: false,
      ipasActive: false,
    });
    dtr.events.length = 0;
    dtr.fuel = Math.max(dtr.fuel, 0.82); // 順便加滿油、充電
    dtr.soc = Math.max(dtr.soc, 0.7);
    this.startTimer = -1;
    this.ignition = false;
    this.signal = 0;
    this.hazard = false;
    this.drs = false;
    this.airbrake = false;
    this.door = 0;
    this.doorOpen = false;
    this.doorHold = 0;
    this.model.setDoors(0);
    Object.assign(this.aero, { height: 0, angle: 0, flap: 0 });
    this.model.setAero(0, 0, 0);
    this.model.lower = 0;
    car.place(spot.x, game.world.groundHeightAt(spot.x, spot.z), spot.z, spot.yaw);
    car.followGround(game.vehicles.heightAt, 0, true);
    car.setHome();
    car.longAccel = 0;
    car.bodyPitch = 0;
    car.bodyRoll = 0;
    car.impact = 0;
    car.impactTimer = 0;
    car.aeroGrip = 1;
    car.aeroDrag = 1;
    car.wake();
    Object.assign(this.model, { pitch: 0, pitchVel: 0, roll: 0, rollVel: 0, nod: 0 });
    game.vehicles.refresh(car);
    if (spot !== car._home) game.roads?.markParked?.([{ type: 'p1', x: spot.x, z: spot.z }]); // AI 司機不會開進這個車道撞上去
    game.parkedCars?.clearAhead(car); // [路寬] 前面一格空著，才開得出來
    // V12 超跑的提示先出現，這個晚一點
    if (announce) this._later(game.world.mapName === 'xinyi' ? '你的 V8 油電超跑也停在附近（小地圖上的橘色標記）' : '你的 V8 油電超跑停在出生點附近', 6.4, 3600);
  }

  /** 找路邊停車位、檢查停不停得下：和 V12 超跑用同一套方法（PlayerCar.js） */
  _findCurb(x, z) {
    return PlayerCar.prototype._findCurb.call(this, x, z);
  }

  _fits(spot) {
    return PlayerCar.prototype._fits.call(this, spot);
  }

  _later(text, delay, duration) {
    this._toast = { text, delay, duration };
  }

  /** 和遊戲存檔用同一個儲存空間（不能存檔時是記憶體） */
  _storage() {
    return this.game.save?.storage ?? globalThis.localStorage;
  }

  /** 車廂補光：白天依太陽、天空的亮度，晚上剩一點路燈的光；在車外看時打 3 折 */
  _updateCabinFill(dt, active) {
    const env = this.game.environment;
    if (!env?.sun || !env.hemisphere) return;
    this._fillView = damp(this._fillView, active && this.game.view === 'first' ? 1 : 0, 5, dt);
    const k = 0.3 + 0.7 * this._fillView;
    const lights = this.game.dayNight?.lights ?? 0;
    P1_CABIN_FILL.value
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
  return 1460;
}

function saveOdometer(storage, odometer) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ odometer: Math.round(odometer * 10) / 10 }));
  } catch {
    // 不能儲存就算了
  }
}
