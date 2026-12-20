import { surface } from '../Vehicle.js';
import { approach, clamp, lerp } from '../../utils/math.js';

const RPM_PER_RAD = 60 / (2 * Math.PI); // 每秒弧度 → 每分鐘轉速
const GRAVITY = 9.81;
const SUB = 1 / 240; // 離合器分離時（停車怠速、熄火中）自己計算轉速的步長
const STOPPED = 0.6; // 車速低於這個值（公尺/秒）算是停住
const LIMIT_SPEED = 350 / 3.6; // 電子限速
const EV_MAX_SPEED = 120 / 3.6; // 純電模式超過這個速度會自動發動引擎

/**
 * 五種駕駛模式（按 1～5 切換）：
 *   up / down   自動升檔／降檔的轉速（油門 0 → 踩到底之間內插）；brakeDown 煞車時提早降檔；kick 踩到底時降檔的上限
 *   shift / cut 換檔總時間、其中斷油的時間（7 速雙離合，一般模式平順、賽道和競賽模式幾乎沒有中斷）
 *   launch      起步時離合器半接合的轉速（同時踩油門和煞車＝彈射起步，賽道、競賽模式才有）
 *   assist      電動馬達額外的輔助（除了補渦輪遲滯之外，再加上馬達最大扭力的幾成）
 *   regen       鬆油門時回充的強度；charge 引擎幫電池充電（賽道、競賽模式一直充）
 *   aero        主動空力的設定：stow 收起、road 道路、track 賽道、race 競賽（尾翼升到最高、車身降低）
 *   pops / flutter  鬆油門時排氣管放炮、渦輪洩壓閥「嘶嘶」聲的程度
 */
export const DRIVE_MODES = {
  e: { id: 'e', label: 'E-MODE', name: '純電', up: [1700, 4000], down: [800, 2000], brakeDown: 1400, kick: 4800, shift: 0.24, cut: 0.1, launch: 1500, assist: 0, regen: 1, charge: false, aero: 'stow', pops: 0, flutter: 0, response: 0.7, lower: 0 },
  normal: { id: 'normal', label: 'NORMAL', name: '一般', up: [2400, 7300], down: [1150, 3400], brakeDown: 2200, kick: 6300, shift: 0.15, cut: 0.075, launch: 2800, assist: 0.12, regen: 0.65, charge: false, aero: 'road', pops: 0.04, flutter: 0.55, response: 0.8, lower: 0 },
  sport: { id: 'sport', label: 'SPORT', name: '運動', up: [3400, 8000], down: [1800, 4500], brakeDown: 3400, kick: 7300, shift: 0.085, cut: 0.05, launch: 3600, assist: 0.4, regen: 0.5, charge: false, aero: 'road', pops: 0.22, flutter: 0.85, response: 1, lower: 0 },
  track: { id: 'track', label: 'TRACK', name: '賽道', up: [4300, 8250], down: [2500, 5200], brakeDown: 4200, kick: 7900, shift: 0.055, cut: 0.04, launch: 4000, assist: 0.65, regen: 0.4, charge: true, aero: 'track', pops: 0.32, flutter: 1, response: 1.15, lower: 0 },
  race: { id: 'race', label: 'RACE', name: '競賽', up: [4600, 8300], down: [2700, 5400], brakeDown: 4400, kick: 8000, shift: 0.04, cut: 0.032, launch: 4200, assist: 0.85, regen: 0.4, charge: true, aero: 'race', pops: 0.42, flutter: 1, response: 1.25, lower: 0.05 },
};
export const MODE_ORDER = ['e', 'normal', 'sport', 'track', 'race'];

/**
 * V8 雙渦輪引擎＋電動馬達＋ 7 速雙離合變速箱＋後輪驅動（玩家的油電超跑專用）。
 *
 * 和 V12 超跑一樣不是「油門 → 固定加速度」，而是：
 *   （引擎扭力 × 渦輪增壓 ＋ 電動馬達扭力）× 齒比 × 最終傳動比 × 傳動效率 ÷ 輪胎半徑 ＝ 推力，再受輪胎抓地力（含空力下壓力）限制。
 * 油電系統：
 *   - READY：按 I 啟動油電系統。純電模式（E-MODE）引擎不發動，只用馬達；其他模式引擎由馬達帶動發動（沒有傳統的起動馬達聲）。
 *   - 渦輪遲滯：增壓需要時間（spoolUp），這段時間的扭力落差由馬達補上（扭力填補），所以踩油門的反應很直接。
 *   - IPAS（按住 Shift）：馬達全力輸出（消耗電池）。
 *   - 回充：鬆油門、踩煞車時馬達變成發電機（扭力是負的）；賽道、競賽模式引擎也會幫電池充電。
 *   - 純電模式：電量不夠、油門踩到底、或速度超過 120 km/h 時自動發動引擎、換回一般模式。
 * 引擎狀態：off 熄火 → cranking 馬達帶著轉 → catching 點火 → running 運轉 → stopping 熄火中
 * 轉速：rpm 是引擎轉速（熄火時 0）；shaft 是變速箱輸入軸（＝電動馬達）的轉速，引擎運轉時兩個一樣。
 */
export class P1Drivetrain {
  constructor(spec) {
    this.spec = spec;
    this.ratios = spec.gears.map((gear) => gear * spec.final);
    this.reverseRatio = spec.reverse * spec.final;

    this.ready = false; // 油電系統（儀表顯示 READY）
    this.state = 'off'; // 引擎
    this.timer = 0;
    this.rpm = 0;
    this.shaft = 0;
    this.gear = 0; // -1 倒檔、0 空檔、1～7
    this.mode = DRIVE_MODES.normal;
    this.manual = false;
    this.pedal = 0;
    this.throttle = 0; // 給引擎的油門（含怠速控制、斷油）
    this.brake = 0;
    this.clutch = 'open'; // 'open'｜'slip'｜'locked'
    this.torque = 0; // 引擎淨扭力（Nm）
    this.motorTorque = 0; // 電動馬達扭力（Nm，負的＝回充）
    this.boost = 0; // 渦輪增壓 0～1
    this.load = 0;
    this.cut = false;
    this.overrun = false;
    this.liftTime = 99;
    this.shift = null;
    this.cooldown = 0;
    this.slipTimer = 0;
    this.launchHold = false;
    this.launchTimer = 0;
    this.launching = false;
    this.wheelSlip = 0;
    this.accel = 0;
    this.flare = 0;
    this.coolant = 30;
    this.oil = 28;
    this.fuel = 0.8; // 油量 0～1（64 公升）
    this.soc = 0.82; // 電池電量 0～1
    this.ipas = false; // 駕駛按著 IPAS
    this.ipasActive = false; // IPAS 真的在出力
    this.downforce = 0; // 主動空力設定：抓地係數 + downforce × v²
    this.motorPower = 0; // 馬達功率（kW，正的出力、負的回充），儀表用
    this.chargePower = 0; // 引擎充電功率（kW）
    this.evWanted = false; // 駕駛選了純電模式
    this.events = []; // crank、catch、shutdown、stopped、shift、engage、select、denied、lift、launch、flutter、evExit
    this._stepped = false;
    this._lastWant = 0;
    this._peak = 0;
    this._boostPeak = 0;
    this.offTime = 99;
  }

  /** 引擎有沒有在運轉（點火後就算） */
  get running() {
    return this.state === 'running' || this.state === 'catching';
  }

  /** 可以開了嗎（READY，而且引擎在轉或是純電行駛） */
  get drivable() {
    return this.ready;
  }

  /** 現在是純電行駛（引擎沒轉、用馬達；引擎發動中也是馬達在推） */
  get electric() {
    return this.ready && !this.running;
  }

  get gearLabel() {
    if (!this.ready) return 'P';
    const gear = this.shift ? this.shift.to : this.gear;
    return gear === -1 ? 'R' : gear === 0 ? 'N' : String(gear);
  }

  /** 換檔指示燈（0～1） */
  get shiftLight() {
    if (!this.running || this.gear < 1 || this.gear >= 7) return 0;
    return clamp((this.rpm - (this.mode.up[1] - 900)) / 1000, 0, 1);
  }

  // ---------- 發動、熄火、模式 ----------

  /** 按 I：啟動油電系統（純電模式不發動引擎）。回傳是否開始啟動 */
  powerOn() {
    if (this.ready) return false;
    this.ready = true;
    this.gear = 0;
    this.clutch = 'open';
    this.shift = null;
    this.manual = false;
    this.mode = DRIVE_MODES.normal; // 每次啟動都從一般模式開始
    this.evWanted = false;
    this.events.push({ type: 'ready' });
    this.startEngine();
    return true;
  }

  /** 按 I：關掉油電系統（引擎熄火） */
  powerOff() {
    if (!this.ready) return false;
    this.ready = false;
    this.stopEngine();
    this.gear = 0;
    this.clutch = 'open';
    this.shift = null;
    this.launchHold = false;
    this.ipas = false;
    this.events.push({ type: 'off' });
    return true;
  }

  /** 發動引擎：電動馬達把引擎帶到 300 rpm 以上再點火（幾乎沒有起動馬達的聲音） */
  startEngine() {
    if (this.state !== 'off' && this.state !== 'stopping') return false;
    this.state = 'cranking';
    this.timer = 0;
    this.crankTime = 0.32 + Math.random() * 0.12;
    this.events.push({ type: 'crank' });
    return true;
  }

  stopEngine() {
    if (this.state === 'off' || this.state === 'stopping') return false;
    this.state = 'stopping';
    this.timer = 0;
    this.boost = 0;
    this.events.push({ type: 'shutdown', rpm: this.rpm });
    return true;
  }

  /** 換駕駛模式：回傳 null 成功，或不能換的原因 */
  setMode(id, speed = 0) {
    const mode = DRIVE_MODES[id];
    if (!mode) return '沒有這個模式';
    if (id === 'e') {
      if (this.soc < 0.12) return '電池電量不夠，不能用純電模式';
      if (Math.abs(speed) > EV_MAX_SPEED - 2) return '速度太快，不能切換成純電模式（要低於 120 km/h）';
      this.mode = mode;
      this.manual = false;
      this.evWanted = true;
      if (this.running) this.stopEngine(); // 引擎熄火，改用馬達
      return null;
    }
    this.mode = mode;
    this.manual = false;
    this.evWanted = false;
    if (this.ready && !this.running && this.state !== 'cranking') this.startEngine();
    return null;
  }

  /** 換檔撥片：dir +1 升檔、-1 降檔 */
  paddle(dir, speed) {
    if (!this.drivable || this.shift) return false;
    if (this.gear < 1) {
      if (dir > 0 && Math.abs(speed) < STOPPED) {
        this._engage(1);
        this.manual = true;
        return true;
      }
      return false;
    }
    const to = this.gear + dir;
    if (to < 1 || to > 7) return false;
    const rpm = this._rpmFor(to, Math.abs(speed));
    if (dir < 0 && rpm > this.spec.limiter - 250) {
      this.events.push({ type: 'denied' });
      return false;
    }
    this.manual = true;
    this._beginShift(to);
    return true;
  }

  // ---------- 每格畫面 ----------

  /** 每格畫面呼叫一次（不論有沒有人在開）：發動與熄火的過程、溫度、電池、停車時的怠速 */
  update(dt) {
    this.timer += dt;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.liftTime += dt;
    const spec = this.spec;
    if (this.state === 'cranking') {
      // 電動馬達帶著引擎轉：很快就到 300～400 rpm（行駛中則是直接帶到輸入軸的轉速）
      this.rpm = approach(this.rpm, Math.max(380, this.clutch === 'locked' ? this.shaft : 0), (this.shaft > 600 ? 9000 : 4200) * dt);
      this.throttle = 0;
      if (this.timer >= this.crankTime) {
        this.state = 'catching';
        this.timer = 0;
        this.flare = this.shaft > 900 ? 0.35 : 1;
        if (this.clutch !== 'locked') this.shaft = this.rpm;
        this.events.push({ type: 'catch' });
      }
    } else if (this.state === 'catching' && this.timer > 1.1) {
      this.state = 'running';
      this.timer = 0;
    } else if (this.state === 'stopping') {
      this.rpm = approach(this.rpm, 0, (this.rpm > 600 ? 2600 : 1400) * dt);
      if (this.rpm < 60) {
        this.state = 'off';
        this.rpm = 0;
        this.events.push({ type: 'stopped' });
      }
    } else if (this.state === 'off') this.rpm = 0;
    this.flare = Math.max(0, this.flare - dt * 0.9);

    // 溫度、油耗
    if (this.running) {
      const work = clamp(this.rpm / 8500, 0, 1) * (0.4 + 0.6 * this.throttle);
      this.coolant = approach(this.coolant, 86 + work * 8, dt * (0.25 + work * 0.6));
      this.oil = approach(this.oil, this.coolant - 2 + work * 20, dt * 0.2);
      const litres = 0.0005 + this.throttle * (this.rpm / 8500) * 0.045 * (0.6 + 0.4 * this.boost);
      this.fuel = Math.max(0.05, this.fuel - (litres * dt) / 64);
    } else {
      this.coolant = approach(this.coolant, 30, dt * 0.02);
      this.oil = approach(this.oil, 28, dt * 0.015);
    }

    // 停著沒人開（這一格沒有跑物理）：引擎自己怠速、渦輪洩壓、馬達停下
    if (!this._stepped) {
      this.pedal = approach(this.pedal, 0, 9 * dt);
      this.launchHold = false;
      this.motorTorque = 0;
      this.ipasActive = false;
      if (this.running) {
        this.clutch = 'open';
        for (let t = dt; t > 1e-6; t -= SUB) this._freeRev(Math.min(SUB, t), 0, spec.limiter);
        this.shaft = this.rpm;
      } else this.shaft = approach(this.shaft, 0, 3000 * dt);
      this._spool(dt);
      this.accel = 0;
      this._battery(dt, 0);
    }
    this._stepped = false;
  }

  // ---------- 物理小步驟（有人開時） ----------

  longitudinal(car, vf, h) {
    this._stepped = true;
    const c = car.controls;
    const spec = this.spec;
    const mode = this.mode;
    const speed = Math.abs(vf);
    const stopped = speed < STOPPED;
    const drivable = this.drivable;
    const engineOn = this.running;

    // 1) 駕駛想做什麼（和 V12 超跑一樣：停住後按住 S 是倒車、W＋S 是彈射起步準備）
    let want = 0;
    let wantBrake = 0;
    let hold = false;
    if (c.autoBrake) wantBrake = 1;
    else if (c.throttle > 0 && c.brake > 0) {
      wantBrake = 1;
      if (stopped && drivable && engineOn && !this.shift && (mode.id === 'track' || mode.id === 'race' || mode.id === 'sport')) {
        if (this.gear !== 1) this._engage(1);
        hold = true;
        want = 1;
      }
    } else if (c.throttle > 0) {
      if (vf < -STOPPED) wantBrake = 1;
      else {
        if (stopped && this.gear !== 1 && drivable && !this.shift) this._engage(1);
        if (this.gear > 0 || (this.shift && this.shift.to > 0)) want = c.throttle;
      }
    } else if (c.brake > 0) {
      if (vf > STOPPED) wantBrake = c.brake;
      else {
        if (stopped && this.gear !== -1 && drivable && !this.shift) this._engage(-1);
        if (this.gear === -1) want = c.brake * 0.55;
      }
    }
    if (!drivable) want = 0;
    if (this.gear === -1 && speed > car.config.reverseSpeed) want = 0;

    // 彈射起步
    if (hold) this.launchTimer += h;
    else if (this.launchHold && want > 0.5 && this.launchTimer > 0.25) {
      this.launching = true;
      this.clutch = 'slip';
      this.slipTimer = 0;
      this.events.push({ type: 'launch', rpm: this.rpm });
    }
    if (!hold) this.launchTimer = 0;
    this.launchHold = hold;
    if (this.launching && (want < 0.5 || this.clutch === 'locked')) this.launching = false;

    // 2) 油門踏板
    this.pedal = approach(this.pedal, want, (want > this.pedal ? 5.5 * mode.response : 10) * h);
    this._peak = Math.max(this._peak, this.pedal);
    this._boostPeak = Math.max(this._boostPeak, this.boost);
    if (this.pedal <= 0.05) {
      if (this._peak > 0.35 && engineOn) {
        if (this.rpm > 3200) {
          this.liftTime = 0;
          this.events.push({ type: 'lift', rpm: this.rpm });
        }
        // 渦輪洩壓：增壓還很高時突然鬆油門 →「嘶～嘟嘟嘟」
        if (this._boostPeak > 0.45) this.events.push({ type: 'flutter', strength: this._boostPeak * mode.flutter });
      }
      this._peak = 0;
      this._boostPeak = 0;
    }
    if (want >= 1 && this._lastWant < 0.5 && drivable && !this.manual) this._kickdown(speed);
    if (want === 0 && this._lastWant > 0) this.offTime = 0;
    this.offTime += h;
    this._lastWant = want;
    this.brake = wantBrake;

    // 純電模式：油門踩到底一陣子、電量不夠、速度太快 → 自動發動引擎
    if (this.evWanted && this.ready) {
      // 鍵盤的油門只有「踩」或「不踩」，所以不因為油門踩到底就發動引擎（按 2～5 換模式才發動）
      const reason = this.soc < 0.04 ? '電池電量不夠' : speed > EV_MAX_SPEED ? '速度超過 120 km/h' : null;
      if (reason) {
        this.evWanted = false;
        this.mode = DRIVE_MODES.normal;
        this.startEngine();
        this.events.push({ type: 'evExit', reason });
      }
    }

    // 3) 引擎＋馬達與離合器 → 推力
    let force = 0;
    const ratio = this._ratio(this.gear);
    // 車子往檔位的反方向滑（例如還在往前滑就打到 R）：輪子是反轉的，離合器不能直接接上，
    // 當作輪子沒在轉（離合器半離合時推力一定朝檔位的方向，會先把車子停下來）
    const along = this.gear === -1 ? -vf : vf;
    const driveSpeed = along < -0.05 ? 0 : speed;
    const wheelRpm = (driveSpeed / spec.wheelRadius) * ratio * RPM_PER_RAD;
    const shift = this.shift;
    if (engineOn) {
      force = this._engineDrive(h, wheelRpm, ratio, driveSpeed, hold);
      this.shaft = this.rpm;
    } else {
      force = this._electricDrive(h, wheelRpm, ratio, driveSpeed);
      if (this.state !== 'cranking' && this.state !== 'stopping') this.rpm = 0;
    }
    if (this.gear === -1 && !shift) force = -force;
    if (speed > LIMIT_SPEED - 2 && force * vf > 0) force *= clamp((LIMIT_SPEED - speed) / 2, 0, 1); // 電子限速

    // 4) 輪胎抓地力：後輪驅動最多約 1.12 G，主動空力的下壓力讓高速時抓地力更大；濕的路面變差
    const traction = surface.traction;
    const grip = (spec.grip + (0.00003 + this.downforce) * speed * speed) * GRAVITY * traction;
    const accel = force / spec.mass;
    let applied = accel;
    if (Math.abs(accel) > grip && accel * vf >= 0) {
      applied = Math.sign(accel) * grip;
      this.wheelSlip = approach(this.wheelSlip, clamp((Math.abs(accel) / grip - 1) * 2 + 0.25, 0, 1), 6 * h);
    } else this.wheelSlip = approach(this.wheelSlip, 0, 4 * h);
    this.accel = applied;
    vf += applied * h;

    // 5) 煞車（碳陶瓷，ABS）、滾動阻力、停車時自動駐車
    if (wantBrake > 0) {
      const brakeDecel = (car.spec.brakeDecel ?? car.config.brakeDecel) * (0.5 + 0.5 * traction);
      vf = approach(vf, 0, brakeDecel * wantBrake * h);
    }
    vf = approach(vf, 0, spec.rolling * h);
    if (speed < 0.35 && want === 0 && !hold) vf = approach(vf, 0, 2.5 * h);

    // 6) 回充（煞車、鬆油門）與電池：滑行回充會讓車子多慢一點（煞車時本來就在減速，不另外加）
    const regenDecel = this._regen(speed, wantBrake);
    if (regenDecel > 0) vf = approach(vf, 0, regenDecel * h);
    this._battery(h, speed);
    this._spool(h);

    // 7) 給聲音用的狀態
    this.load = clamp(this.torque / 720, -1, 1);
    this.overrun = engineOn && this.pedal < 0.05 && this.rpm > 1500 && !this.shift;

    // 8) 自動換檔
    if (drivable && !this.shift && this.gear >= 1 && this.cooldown <= 0) this._autoShift(speed, wantBrake, want);
    return vf;
  }

  // ---------- 引擎驅動（和 V12 超跑的離合器邏輯一樣，扭力多了渦輪和馬達） ----------

  _engineDrive(h, wheelRpm, ratio, speed, hold) {
    const spec = this.spec;
    const mode = this.mode;
    const idle = this._idleTarget();
    const shift = this.shift;
    let force = 0;
    this.motorTorque = 0;
    if (shift) {
      shift.timer += h;
      const target = Math.max(idle, this._rpmFor(shift.to, speed));
      if (shift.up) {
        const remaining = Math.max(0.02, shift.total - shift.timer);
        this.rpm = approach(this.rpm, target, Math.max(9000, Math.abs(this.rpm - target) / remaining) * h);
        this.throttle = 0;
        this.torque = -this._brakeTorque(this.rpm);
        // 換檔的瞬間（引擎斷油）由電動馬達補上扭力：油電超跑換檔幾乎沒有頓挫
        if (this.pedal > 0.3 && this.soc > 0.02) {
          this.motorTorque = this._motorMax(Math.max(this.rpm, target)) * this.pedal * 0.85; // 馬達最大功率以現在的轉速計算
          force = (this.motorTorque * this._ratio(shift.to) * spec.efficiency) / spec.wheelRadius;
        }
      } else {
        this.rpm = approach(this.rpm, target * 1.04, 32000 * h); // 降檔補油
        this.throttle = shift.timer < shift.cut ? 0.75 : this.pedal;
        this.torque = 120;
      }
      if (shift.timer >= shift.total) this._finishShift(speed, idle);
    } else if (this.gear === 0 || hold) {
      this.clutch = 'open';
      this._freeRev(h, this.pedal, hold ? mode.launch : spec.limiter);
    } else {
      const floor = idle + 120;
      if (this.clutch === 'locked' && wheelRpm < floor) this.clutch = this.pedal > 0.03 ? 'slip' : 'open';
      else if (this.clutch === 'open') {
        if (this.pedal > 0.03) {
          this.clutch = wheelRpm >= this.rpm - 40 ? 'locked' : 'slip';
          this.slipTimer = 0;
        } else if (wheelRpm > floor + 150) this.clutch = 'locked';
      }
      if (this.clutch === 'locked') {
        this.rpm = wheelRpm * (1 + this.wheelSlip * 0.08);
        let thr = Math.max(this.pedal, this._idleThrottle(idle));
        if (this.rpm >= spec.limiter) this.cut = true;
        else if (this.rpm < spec.limiter - 200) this.cut = false;
        if (this.cut) thr = 0;
        this.throttle = thr;
        this.torque = this._net(this.rpm, thr) - this._chargeLoad();
        this.motorTorque = this._motorAssist(this.rpm, this.cut ? 0 : this.pedal);
        force = ((this.torque + this.motorTorque) * ratio * spec.efficiency) / spec.wheelRadius;
      } else if (this.clutch === 'slip') {
        this.slipTimer += h;
        const base = this.launching ? mode.launch : lerp(1500, mode.launch, this.pedal);
        const pull = 0.55 * (1 - Math.exp(-this.slipTimer / 0.3));
        const target = Math.max(wheelRpm, base - (base - wheelRpm) * pull);
        this.rpm = approach(this.rpm, target, 14000 * h);
        this.cut = false;
        const thr = this.pedal;
        this.throttle = thr;
        this.torque = this._engineTorque(this.rpm) * thr * (this.launching ? 1.3 : 1.2);
        this.motorTorque = this._motorAssist(this.rpm, this.pedal);
        force = ((this.torque + this.motorTorque) * ratio * spec.efficiency) / spec.wheelRadius;
        if (wheelRpm >= this.rpm - 40) this.clutch = 'locked';
        else if (thr <= 0.03) this.clutch = 'open';
      } else this._freeRev(h, this.pedal, spec.limiter);
    }
    return force;
  }

  /** 純電行駛：引擎不轉，馬達直接帶動變速箱（0 rpm 就有最大扭力，所以離合器直接接合） */
  _electricDrive(h, wheelRpm, ratio, speed) {
    const spec = this.spec;
    const shift = this.shift;
    this.throttle = 0;
    this.torque = 0;
    this.cut = false;
    let force = 0;
    this.motorTorque = 0;
    if (shift) {
      shift.timer += h;
      this.shaft = approach(this.shaft, this._rpmFor(shift.to, speed), 30000 * h);
      if (shift.timer >= shift.total) this._finishShift(speed, 0);
    } else if (this.gear === 0 || !this.ready) {
      this.clutch = 'open';
      this.shaft = approach(this.shaft, 0, 3000 * h);
    } else {
      this.clutch = this.pedal > 0.02 || wheelRpm > 30 ? 'locked' : 'open';
      if (this.clutch === 'locked') {
        this.shaft = wheelRpm * (1 + this.wheelSlip * 0.05);
        const available = this.soc > 0.015 ? this._motorMax(this.shaft) : 0;
        this.motorTorque = this.pedal * available * (this.ipas ? 1 : 0.92);
        this.ipasActive = this.ipas && this.pedal > 0.1 && available > 0;
        force = (this.motorTorque * ratio * spec.efficiency) / spec.wheelRadius;
      } else this.shaft = approach(this.shaft, 0, 3000 * h);
    }
    return force;
  }

  _finishShift(speed, idle) {
    this.gear = this.shift.to;
    this.shift = null;
    this.clutch = this._rpmFor(this.gear, speed) > idle + 120 || !this.running ? 'locked' : 'slip';
    this.slipTimer = 0;
    this.events.push({ type: 'engage', gear: this.gear });
  }

  // ---------- 馬達、電池、渦輪 ----------

  /** 馬達最大扭力：低轉速 260 Nm，高轉速受功率限制（132 kW） */
  _motorMax(rpm) {
    const m = this.spec.motor;
    if (rpm >= m.maxRpm) return 0;
    const w = Math.max(1, rpm / RPM_PER_RAD);
    return Math.min(m.torque, m.power / w);
  }

  /** 引擎運轉時馬達的輔助扭力：補渦輪遲滯的落差＋模式的輔助；IPAS 全力 */
  _motorAssist(rpm, thr) {
    this.ipasActive = false;
    if (this.soc <= 0.015 || thr <= 0.02 || this.cut) return 0;
    const max = this._motorMax(rpm);
    if (this.ipas) {
      this.ipasActive = true;
      return max;
    }
    const full = this._fullTorque(rpm) * thr;
    const fill = Math.max(0, full - this._engineTorque(rpm) * thr);
    return clamp(fill + this.mode.assist * max * thr, 0, max);
  }

  /** 回充：鬆油門滑行時（依模式）、踩煞車時（最多 60 kW）。回傳滑行回充造成的減速度（公尺/秒²） */
  _regen(speed, wantBrake) {
    if (!this.ready || speed < 2.5 || this.soc >= 0.995 || this.gear < 1 || this.shift) return 0;
    if (this.pedal > 0.05 || this.motorTorque > 0) return 0;
    const w = Math.max(1, this.shaft / RPM_PER_RAD);
    const maxRegen = Math.min(this.spec.motor.torque, this.spec.motor.regenPower / w);
    const amount = wantBrake > 0 ? 0.5 + 0.5 * wantBrake : this.mode.regen * 0.35;
    this.motorTorque = -maxRegen * amount;
    if (wantBrake > 0 || this.clutch !== 'locked') return 0;
    return (maxRegen * amount * this._ratio(this.gear) * this.spec.efficiency) / this.spec.wheelRadius / this.spec.mass;
  }

  /** 電池：馬達出力放電、回充充電；賽道與競賽模式（或電量很低時）引擎幫電池充電 */
  _battery(h, speed) {
    const spec = this.spec;
    const w = Math.max(0, this.shaft / RPM_PER_RAD);
    const eff = spec.motor.efficiency;
    const power = this.motorTorque * w; // 瓦
    let delta = power > 0 ? -power / eff : -power * eff;
    this.chargePower = 0;
    if (this.running && this.ready && this.soc < 0.98 && (this.mode.charge || this.soc < 0.3)) {
      const charge = spec.battery.charge * (this.soc < 0.3 ? 1.4 : 1);
      delta += charge;
      this.chargePower = charge / 1000;
    }
    this.soc = clamp(this.soc + (delta * h) / spec.battery.capacity, 0, 1);
    this.motorPower = power / 1000;
  }

  /** 引擎幫電池充電時多出來的負載（Nm） */
  _chargeLoad() {
    if (!(this.mode.charge || this.soc < 0.3) || this.soc >= 0.98) return 0;
    return Math.min(40, this.spec.battery.charge / Math.max(80, this.rpm / RPM_PER_RAD));
  }

  /** 渦輪增壓：油門開、轉速夠高時慢慢建立（渦輪遲滯），鬆油門很快洩掉 */
  _spool(h) {
    const spec = this.spec;
    const on = this.running && !this.cut && !(this.shift && this.shift.up);
    const flow = clamp((this.rpm - spec.boostFrom) / (spec.boostFull - spec.boostFrom), 0, 1);
    const target = on ? clamp(this.throttle * 1.05, 0, 1) * flow : 0;
    const tau = target > this.boost ? spec.spoolUp * (1.4 - 0.6 * flow) : spec.spoolDown;
    this.boost += (target - this.boost) * (1 - Math.exp(-h / tau));
  }

  // ---------- 引擎 ----------

  _ratio(gear) {
    return gear === -1 ? this.reverseRatio : gear > 0 ? this.ratios[gear - 1] : 0;
  }

  _rpmFor(gear, speed) {
    return (speed / this.spec.wheelRadius) * this._ratio(gear) * RPM_PER_RAD;
  }

  _idleTarget() {
    const warm = clamp((this.coolant - 30) / 50, 0, 1);
    const idle = lerp(this.spec.coldIdle, this.spec.idle, warm);
    return idle + this.flare * this.flare * 1500;
  }

  _idleThrottle(idle) {
    if (!this.running) return 0;
    if (this.state === 'catching' && this.timer < 0.3) return 0.85;
    return clamp(0.17 + (idle - this.rpm) * 0.0011, 0, 0.75);
  }

  /** 全增壓的扭力曲線 */
  _fullTorque(rpm) {
    const table = this.spec.torque;
    if (rpm <= table[0][0]) return table[0][1];
    for (let k = 1; k < table.length; k++) {
      const [r1, t1] = table[k];
      if (rpm <= r1) {
        const [r0, t0] = table[k - 1];
        return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
      }
    }
    return table[table.length - 1][1];
  }

  /** 現在的增壓下，油門全開的引擎扭力 */
  _engineTorque(rpm) {
    const full = this._fullTorque(rpm);
    const share = this.spec.baseShare;
    return full * (share + (1 - share) * this.boost);
  }

  _brakeTorque(rpm) {
    return 26 + 0.04 * rpm;
  }

  _net(rpm, throttle) {
    return throttle * this._engineTorque(rpm) - (1 - throttle) * this._brakeTorque(rpm);
  }

  _freeRev(h, pedal, limit) {
    const running = this.running;
    let thr = running ? Math.max(pedal, this._idleThrottle(this._idleTarget())) : 0;
    if (this.rpm >= limit) this.cut = true;
    else if (this.rpm < limit - 220) this.cut = false;
    if (this.cut) thr = 0;
    this.throttle = thr;
    const torque = running ? this._net(this.rpm, thr) : -this._brakeTorque(this.rpm) - 30;
    this.torque = torque;
    this.rpm = Math.max(0, this.rpm + (torque / this.spec.engineInertia) * RPM_PER_RAD * h);
    this.load = clamp(torque / 720, -1, 1);
    this.overrun = running && pedal < 0.05 && this.rpm > 1800;
  }

  _engage(gear) {
    if (this.gear === gear) return;
    this.gear = gear;
    this.clutch = 'open';
    this.shift = null;
    this.cooldown = 0.3;
    this.events.push({ type: 'select', gear });
  }

  _beginShift(to) {
    const from = this.gear;
    const up = to > from;
    const mode = this.mode;
    this.shift = { from, to, up, timer: 0, total: mode.shift * (up ? 1 : 0.85), cut: mode.cut };
    this.cooldown = mode.shift + (up ? 0.3 : 0.25);
    this.clutch = 'open';
    this.events.push({ type: 'shift', from, to, up, rpm: this.rpm, crack: up && this.pedal > 0.6 && this.running ? mode.pops : 0, electric: !this.running });
  }

  _autoShift(speed, braking, want) {
    const mode = this.mode;
    const gear = this.gear;
    const rpm = this.running ? this.rpm : this.shaft;
    const idle = this.running ? this._idleTarget() : 400;
    if (this.manual) {
      if (gear > 1 && rpm < (this.running ? 1150 : 500)) this._beginShift(gear - 1);
      return;
    }
    if (this.clutch !== 'locked') {
      if (gear > 1 && speed < 25) {
        let best = 1;
        for (let g = 2; g <= 7; g++) if (this._rpmFor(g, speed) >= (this.running ? 1900 : 1200)) best = g;
        if (best < gear) this._engage(best);
      }
      return;
    }
    const pedal = clamp(this.pedal * 1.15, 0, 1);
    const upAt = lerp(mode.up[0], mode.up[1], pedal);
    const cruising = want > 0.05 || ((mode.id === 'normal' || mode.id === 'e') && this.offTime > 2.5 && rpm > mode.up[0] + 900);
    if (gear < 7 && cruising && rpm > upAt && this._rpmFor(gear + 1, speed) > idle + 300) {
      this._beginShift(gear + 1);
      return;
    }
    if (gear > 1) {
      const downAt = braking > 0 ? mode.brakeDown : lerp(mode.down[0], mode.down[1], this.pedal);
      const lower = this._rpmFor(gear - 1, speed);
      if (rpm < downAt && lower < mode.up[1] - 500) this._beginShift(gear - 1);
    }
  }

  _kickdown(speed) {
    if (this.shift || this.gear <= 1 || this.cooldown > 0) return;
    let to = this.gear;
    for (let k = this.gear - 1; k >= Math.max(1, this.gear - 2); k--) {
      if (this._rpmFor(k, speed) < this.mode.kick) to = k;
      else break;
    }
    if (to < this.gear) this._beginShift(to);
  }
}
