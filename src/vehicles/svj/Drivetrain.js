import { surface } from '../Vehicle.js';
import { approach, clamp, lerp } from '../../utils/math.js';

const RPM_PER_RAD = 60 / (2 * Math.PI); // 每秒弧度 → 每分鐘轉速
const GRAVITY = 9.81;
const SUB = 1 / 240; // 引擎沒有接上車輪時（停車怠速、熄火中）自己計算轉速的步長
const STOPPED = 0.6; // 車速低於這個值（公尺/秒）算是停住

/**
 * 三種駕駛模式（按 G 切換）：換檔轉速、換檔時間、起步轉速、排氣閥門與放炮的程度都不一樣。
 *   up / down   自動升檔／降檔的轉速（油門 0 → 油門踩到底之間內插）
 *   brakeDown   踩煞車時提早降檔（補油降檔）的轉速
 *   kick        油門突然踩到底時，降一檔後轉速不超過這個值就降檔（kickdown）
 *   shift / cut 換檔總時間、其中斷油的時間（單離合器自手排變速箱，STRADA 慢、CORSA 很快）
 *   launch      起步時離合器半接合的引擎轉速（同時踩油門和煞車是彈射起步）
 *   valve       排氣閥門開度（聲音大小與明亮度）；pops 鬆油門時排氣管放炮的程度
 */
export const DRIVE_MODES = {
  strada: { id: 'strada', label: 'STRADA', name: '街道', up: [2600, 7300], down: [1250, 3300], brakeDown: 2200, kick: 6400, shift: 0.2, cut: 0.11, launch: 3000, valve: 0.3, pops: 0.15, response: 0.75 },
  sport: { id: 'sport', label: 'SPORT', name: '運動', up: [3600, 8250], down: [1900, 4600], brakeDown: 3600, kick: 7600, shift: 0.11, cut: 0.065, launch: 3800, valve: 0.85, pops: 0.8, response: 1 },
  corsa: { id: 'corsa', label: 'CORSA', name: '賽道', up: [4600, 8500], down: [2600, 5300], brakeDown: 4300, kick: 8000, shift: 0.07, cut: 0.045, launch: 4200, valve: 1, pops: 0.45, response: 1.2 },
};
export const MODE_ORDER = ['strada', 'sport', 'corsa'];

/**
 * V12 引擎＋ 7 速單離合器變速箱＋四輪驅動的模擬（玩家的超跑專用）。
 *
 * 車子的前進速度不再用「油門 → 固定加速度」，而是：
 *   引擎扭力曲線 × 油門 × 齒比 × 最終傳動比 × 傳動效率 ÷ 輪胎半徑 ＝ 推力，再受輪胎抓地力限制。
 * 引擎轉速由車速和檔位決定（離合器接合時），空檔或換檔時引擎自己依扭力與轉動慣量升降轉速。
 * 聲音、儀表板、車身點頭都讀這裡的數值，所以聲音、轉速表和車子的動作永遠一致。
 *
 * 操作沿用原本的按鍵：W 油門；S 煞車（停住後再按住是倒車）；W＋S 停車時是彈射起步準備。
 * 引擎狀態：off 熄火 → cranking 啟動馬達轉動 → catching 點火、轉速衝高 → running 運轉 → stopping 熄火中
 */
export class SvjDrivetrain {
  constructor(spec) {
    this.spec = spec;
    this.ratios = spec.gears.map((gear) => gear * spec.final); // 各檔的總減速比
    this.reverseRatio = spec.reverse * spec.final;

    this.state = 'off';
    this.timer = 0; // 目前狀態經過的時間
    this.rpm = 0;
    this.gear = 0; // -1 倒檔、0 空檔、1～7
    this.mode = DRIVE_MODES.strada;
    this.manual = false; // 用撥片換過檔就變成手動（按 G 回到自動）
    this.pedal = 0; // 油門踏板位置 0～1（鍵盤是開或關，這裡模擬腳踩下去需要一點時間）
    this.throttle = 0; // 實際給引擎的油門（含怠速控制、斷油）
    this.brake = 0;
    this.clutch = 'open'; // 'open' 分離｜'slip' 半接合（起步）｜'locked' 接合
    this.torque = 0; // 引擎淨扭力（Nm，負的是引擎煞車）
    this.load = 0; // -1～1：正的是出力，負的是鬆油門時引擎被車輪帶著轉
    this.cut = false; // 轉速到頂，斷油
    this.overrun = false; // 鬆油門滑行中（斷油，排氣管可能放炮）
    this.liftTime = 99; // 從高轉速鬆開油門到現在幾秒
    this.shift = null; // 換檔中：{ from, to, up, timer, total, cut }
    this.cooldown = 0;
    this.slipTimer = 0;
    this.launchHold = false; // 停車時同時踩油門和煞車：彈射起步準備中
    this.launchTimer = 0;
    this.launching = false;
    this.wheelSlip = 0; // 0～1：輪胎空轉的程度（聲音、儀表的循跡控制燈）
    this.accel = 0; // 引擎推力造成的加速度（公尺/秒²）
    this.flare = 0; // 剛發動時轉速衝高
    this.coolant = 30; // 水溫（°C）
    this.oil = 28; // 油溫
    this.fuel = 0.82; // 油量 0～1（85 公升）
    this.events = []; // 給聲音和畫面的事件：crank、catch、shutdown、stopped、shift、lift、launch
    this._stepped = false;
    this._lastWant = 0;
  }

  /** 引擎有沒有在運轉（點火後就算） */
  get running() {
    return this.state === 'running' || this.state === 'catching';
  }

  /** 儀表板顯示的檔位 */
  get gearLabel() {
    if (!this.running) return 'N';
    const gear = this.shift ? this.shift.to : this.gear;
    return gear === -1 ? 'R' : gear === 0 ? 'N' : String(gear);
  }

  /** 換檔指示：轉速接近換檔點時亮起（0～1） */
  get shiftLight() {
    if (!this.running || this.gear < 1 || this.gear >= 7) return 0;
    return clamp((this.rpm - 7300) / 1100, 0, 1);
  }

  // ---------- 發動、熄火、模式 ----------

  /** 發動引擎（按 I 或上車時）：回傳是否開始發動 */
  start() {
    if (this.state !== 'off' && this.state !== 'stopping') return false;
    this.state = 'cranking';
    this.timer = 0;
    this.crankTime = 0.7 + Math.random() * 0.25;
    this.gear = 0;
    this.clutch = 'open';
    this.shift = null;
    this.manual = false;
    this.mode = DRIVE_MODES.strada; // 真車每次發動都從 STRADA 模式開始
    this.events.push({ type: 'crank' });
    return true;
  }

  /** 熄火 */
  stop() {
    if (this.state === 'off' || this.state === 'stopping') return false;
    this.state = 'stopping';
    this.timer = 0;
    this.gear = 0;
    this.clutch = 'open';
    this.shift = null;
    this.launchHold = false;
    this.events.push({ type: 'shutdown', rpm: this.rpm });
    return true;
  }

  /** 換駕駛模式，同時回到自動換檔 */
  setMode(id) {
    this.mode = DRIVE_MODES[id] ?? DRIVE_MODES.strada;
    this.manual = false;
  }

  /** 換檔撥片：dir +1 升檔、-1 降檔（之後變成手動換檔） */
  paddle(dir, speed) {
    if (!this.running || this.shift) return false;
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

  /** 每格畫面呼叫一次（不論有沒有人在開）：發動與熄火的過程、水溫、油量、停車時的怠速 */
  update(dt) {
    this.timer += dt;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.liftTime += dt;
    if (this.state === 'cranking') {
      // 啟動馬達帶著引擎轉（約 250 rpm，壓縮行程讓轉速一頓一頓的）
      this.rpm = approach(this.rpm, 250, 1200 * dt);
      this.throttle = 0;
      if (this.timer >= this.crankTime) {
        this.state = 'catching';
        this.timer = 0;
        this.flare = 1;
        this.events.push({ type: 'catch' });
      }
    } else if (this.state === 'catching' && this.timer > 1.4) {
      this.state = 'running';
      this.timer = 0;
    } else if (this.state === 'stopping' && this.rpm < 70) {
      this.state = 'off';
      this.rpm = 0;
      this.events.push({ type: 'stopped' });
    }
    this.flare = Math.max(0, this.flare - dt * 0.85);

    // 水溫、油溫：發動後幾分鐘內慢慢升到 90°C；高轉速時油溫比較高
    if (this.running) {
      const work = clamp(this.rpm / 8700, 0, 1) * (0.4 + 0.6 * this.throttle);
      this.coolant = approach(this.coolant, 88 + work * 6, dt * (0.25 + work * 0.6));
      this.oil = approach(this.oil, this.coolant - 2 + work * 18, dt * 0.2);
      // 油耗：怠速約每小時 2 公升，全油門高轉速約每秒 0.05 公升（油箱 85 公升）
      const litres = 0.0006 + this.throttle * (this.rpm / 8700) * 0.05;
      this.fuel = Math.max(0.05, this.fuel - (litres * dt) / 85);
    } else {
      this.coolant = approach(this.coolant, 30, dt * 0.02);
      this.oil = approach(this.oil, 28, dt * 0.015);
    }

    // 這一格車子沒有跑物理（沒人開、停著）：引擎自己怠速或慢慢停下來
    if (!this._stepped && this.state !== 'off' && this.state !== 'cranking') {
      this.pedal = approach(this.pedal, 0, 9 * dt);
      this.clutch = 'open';
      this.launchHold = false;
      for (let t = dt; t > 1e-6; t -= SUB) this._freeRev(Math.min(SUB, t), 0, this.spec.limiter);
    }
    if (!this._stepped) this.accel = 0;
    this._stepped = false;
  }

  // ---------- 物理小步驟（有人開時，取代原本的油門／煞車計算） ----------

  /** 依照油門、煞車、檔位算出新的前進速度 vf（公尺/秒，倒車為負） */
  longitudinal(car, vf, h) {
    this._stepped = true;
    const c = car.controls;
    const spec = this.spec;
    const mode = this.mode;
    const speed = Math.abs(vf);
    const stopped = speed < STOPPED;
    const running = this.running;

    // 1) 駕駛想做什麼
    let want = 0;
    let wantBrake = 0;
    let hold = false;
    if (c.autoBrake) {
      wantBrake = 1;
    } else if (c.throttle > 0 && c.brake > 0) {
      wantBrake = 1;
      if (stopped && running && !this.shift) {
        if (this.gear !== 1) this._engage(1);
        hold = true; // 彈射起步準備：引擎轉速拉到起步轉速，車子被煞車抓住
        want = 1;
      }
    } else if (c.throttle > 0) {
      if (vf < -STOPPED) wantBrake = 1; // 倒車中踩油門：先煞停
      else {
        if (stopped && this.gear !== 1 && running && !this.shift) this._engage(1); // 停住時直接回到 1 檔
        if (this.gear > 0 || (this.shift && this.shift.to > 0)) want = c.throttle;
      }
    } else if (c.brake > 0) {
      if (vf > STOPPED) wantBrake = c.brake;
      else {
        if (stopped && this.gear !== -1 && running && !this.shift) this._engage(-1);
        if (this.gear === -1) want = c.brake * 0.55; // 倒車：油門只開一半左右
      }
    }
    if (!running) want = 0;
    if (this.gear === -1 && speed > car.config.reverseSpeed) want = 0; // 倒車限速

    // 彈射起步：放開煞車的瞬間開始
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

    // 2) 油門踏板（踩下去約 0.2 秒到底，放開更快）
    this.pedal = approach(this.pedal, want, (want > this.pedal ? 5.5 * mode.response : 10) * h);
    this._peak = Math.max(this._peak ?? 0, this.pedal);
    if (this.pedal <= 0.05) {
      if (this._peak > 0.35 && this.rpm > 3200) {
        this.liftTime = 0; // 高轉速突然鬆油門：排氣管會連續放炮一陣子
        this.events.push({ type: 'lift', rpm: this.rpm });
      }
      this._peak = 0;
    }
    if (want >= 1 && this._lastWant < 0.5 && running && !this.manual) this._kickdown(speed);
    if (want === 0 && this._lastWant > 0) this.offTime = 0;
    this.offTime = (this.offTime ?? 99) + h;
    this._lastWant = want;
    this.brake = wantBrake;

    // 3) 引擎與離合器 → 推力
    let force = 0;
    const ratio = this._ratio(this.gear);
    const wheelRpm = (speed / spec.wheelRadius) * ratio * RPM_PER_RAD;
    const idle = this._idleTarget();
    const shift = this.shift;
    if (shift) {
      // 換檔：離合器分離、斷油（升檔）或補油（降檔），引擎轉速對到新檔位的轉速
      shift.timer += h;
      const target = Math.max(idle, this._rpmFor(shift.to, speed));
      if (shift.up) {
        const remaining = Math.max(0.02, shift.total - shift.timer);
        this.rpm = approach(this.rpm, target, Math.max(9000, Math.abs(this.rpm - target) / remaining) * h);
        this.throttle = 0;
        this.torque = -this._brakeTorque(this.rpm);
      } else {
        this.rpm = approach(this.rpm, target * 1.04, 32000 * h); // 降檔補油：轉速衝上去對齊
        this.throttle = shift.timer < shift.cut ? 0.75 : this.pedal;
        this.torque = 120;
      }
      if (shift.timer >= shift.total) {
        this.gear = shift.to;
        this.shift = null;
        this.clutch = this._rpmFor(this.gear, speed) > idle + 120 ? 'locked' : 'slip';
        this.slipTimer = 0;
        this.events.push({ type: 'engage', gear: this.gear });
      }
    } else if (!running || this.gear === 0 || hold) {
      this.clutch = 'open';
      // 啟動馬達帶著轉的時候，轉速由 update() 控制（約 250 rpm）
      if (this.state !== 'cranking') this._freeRev(h, this.pedal, hold ? mode.launch : spec.limiter);
    } else {
      const floor = idle + 120;
      if (this.clutch === 'locked' && wheelRpm < floor) this.clutch = this.pedal > 0.03 ? 'slip' : 'open';
      else if (this.clutch === 'open') {
        if (this.pedal > 0.03) {
          this.clutch = wheelRpm >= this.rpm - 40 ? 'locked' : 'slip';
          this.slipTimer = 0;
        } else if (wheelRpm > floor + 150) this.clutch = 'locked'; // 滑行中：接上離合器，有引擎煞車
      }

      if (this.clutch === 'locked') {
        // 離合器接合：引擎轉速＝車輪轉速 × 齒比（輪胎空轉時稍微高一點）
        this.rpm = wheelRpm * (1 + this.wheelSlip * 0.08);
        let thr = Math.max(this.pedal, this._idleThrottle(idle));
        if (this.rpm >= spec.limiter) this.cut = true;
        else if (this.rpm < spec.limiter - 200) this.cut = false;
        if (this.cut) thr = 0;
        this.throttle = thr;
        this.torque = this._net(this.rpm, thr);
        force = (this.torque * ratio * spec.efficiency) / spec.wheelRadius;
      } else if (this.clutch === 'slip') {
        // 起步：離合器半接合，引擎維持在起步轉速附近，扭力傳到車輪
        this.slipTimer += h;
        const base = this.launching ? mode.launch : lerp(1600, mode.launch, this.pedal);
        const pull = 0.55 * (1 - Math.exp(-this.slipTimer / 0.3));
        const target = Math.max(wheelRpm, base - (base - wheelRpm) * pull);
        this.rpm = approach(this.rpm, target, 14000 * h);
        this.cut = false;
        const thr = this.pedal;
        this.throttle = thr;
        // 半離合時引擎的轉動慣量也一起推車子，起步時傳到車輪的扭力比穩定時大一點
        this.torque = this._torque(this.rpm) * thr * (this.launching ? 1.3 : 1.2);
        force = (this.torque * ratio * spec.efficiency) / spec.wheelRadius;
        if (wheelRpm >= this.rpm - 40) this.clutch = 'locked';
        else if (thr <= 0.03) this.clutch = 'open';
      } else {
        this._freeRev(h, this.pedal, spec.limiter);
      }
    }
    if (this.gear === -1 && !shift) force = -force;

    // 4) 輪胎抓地力：四輪驅動最多約 1.15 G（速度越快下壓力越大），濕的路面抓地力變差
    const traction = surface.traction;
    const grip = (spec.grip + 0.00005 * speed * speed) * GRAVITY * traction;
    const accel = force / spec.mass;
    let applied = accel;
    if (Math.abs(accel) > grip && accel * vf >= 0) {
      applied = Math.sign(accel) * grip;
      this.wheelSlip = approach(this.wheelSlip, clamp((Math.abs(accel) / grip - 1) * 2 + 0.25, 0, 1), 6 * h);
    } else this.wheelSlip = approach(this.wheelSlip, 0, 4 * h);
    this.accel = applied;
    vf += applied * h;

    // 5) 煞車（碳陶瓷，ABS 不會鎖死）、滾動阻力、停車時自動駐車
    if (wantBrake > 0) {
      const brakeDecel = (car.spec.brakeDecel ?? car.config.brakeDecel) * (0.5 + 0.5 * traction);
      vf = approach(vf, 0, brakeDecel * wantBrake * h);
    }
    vf = approach(vf, 0, spec.rolling * h);
    if (speed < 0.35 && want === 0 && !hold) vf = approach(vf, 0, 2.5 * h);

    // 6) 給聲音用的狀態
    this.load = clamp(this.torque / 720, -1, 1);
    this.overrun = running && this.pedal < 0.05 && this.rpm > 1500 && !this.shift;

    // 7) 自動換檔
    if (running && !this.shift && this.gear >= 1 && this.cooldown <= 0) this._autoShift(speed, wantBrake, want);
    return vf;
  }

  // ---------- 內部 ----------

  _ratio(gear) {
    return gear === -1 ? this.reverseRatio : gear > 0 ? this.ratios[gear - 1] : 0;
  }

  /** 某一檔在這個車速下的引擎轉速 */
  _rpmFor(gear, speed) {
    return (speed / this.spec.wheelRadius) * this._ratio(gear) * RPM_PER_RAD;
  }

  _idleTarget() {
    const warm = clamp((this.coolant - 30) / 50, 0, 1);
    const idle = lerp(this.spec.coldIdle, this.spec.idle, warm);
    return idle + this.flare * this.flare * 1700; // 剛發動時轉速衝到 2,900 左右再落下來
  }

  /** 怠速控制：轉速低於怠速目標時自動補一點油；剛點火的一瞬間油門開大，轉速衝高 */
  _idleThrottle(idle) {
    if (!this.running) return 0;
    if (this.state === 'catching' && this.timer < 0.34) return 0.9;
    return clamp(0.19 + (idle - this.rpm) * 0.0011, 0, 0.75);
  }

  /** 扭力曲線（Nm，油門全開） */
  _torque(rpm) {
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

  /** 油門全關時的引擎煞車扭力（內部摩擦＋抽氣損失，Nm） */
  _brakeTorque(rpm) {
    return 30 + 0.046 * rpm;
  }

  /** 引擎淨扭力：油門全開＝扭力曲線（曲軸淨輸出），全關＝引擎煞車，中間依油門內插 */
  _net(rpm, throttle) {
    return throttle * this._torque(rpm) - (1 - throttle) * this._brakeTorque(rpm);
  }

  /** 離合器分離時：引擎依扭力與轉動慣量自己升降轉速（含怠速控制與斷油） */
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

  /** 停車時直接排進 1 檔或倒檔（不用經過換檔動作） */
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
    // 升檔時斷油的那一下，排氣管會「啪」一聲（SPORT、CORSA 比較明顯）
    this.events.push({ type: 'shift', from, to, up, rpm: this.rpm, crack: up && this.pedal > 0.6 ? mode.pops : 0 });
  }

  _autoShift(speed, braking, want) {
    const mode = this.mode;
    const gear = this.gear;
    if (this.manual) {
      // 手動模式：轉速太低才自動降檔（避免引擎拖不動）
      if (gear > 1 && this.rpm < 1150) this._beginShift(gear - 1);
      return;
    }
    if (this.clutch !== 'locked') {
      // 慢慢停下來時（離合器已分離）：變速箱先選好適合的低檔，停住時就是 1 檔
      if (gear > 1 && speed < 25) {
        let best = 1;
        for (let g = 2; g <= 7; g++) if (this._rpmFor(g, speed) >= 1900) best = g;
        if (best < gear) this._engage(best);
      }
      return;
    }
    const pedal = clamp(this.pedal * 1.15, 0, 1);
    const upAt = lerp(mode.up[0], mode.up[1], pedal);
    // 鬆油門滑行時不升檔（保留排氣回火的聲音）；只有街道模式滑行一陣子後才升檔省油
    const cruising = want > 0.05 || (mode.id === 'strada' && this.offTime > 2.5 && this.rpm > mode.up[0] + 900);
    if (gear < 7 && cruising && this.rpm > upAt && this._rpmFor(gear + 1, speed) > this._idleTarget() + 300) {
      this._beginShift(gear + 1);
      return;
    }
    if (gear > 1) {
      const downAt = braking > 0 ? mode.brakeDown : lerp(mode.down[0], mode.down[1], this.pedal);
      const lower = this._rpmFor(gear - 1, speed);
      if (this.rpm < downAt && lower < mode.up[1] - 500) this._beginShift(gear - 1);
    }
  }

  /** 油門突然踩到底：降一或兩檔（轉速不超過 kick） */
  _kickdown(speed) {
    if (this.shift || this.gear <= 1 || this.cooldown > 0) return;
    let to = this.gear;
    for (let k = this.gear - 1; k >= Math.max(1, this.gear - 2); k--) {
      if (this._rpmFor(k, speed) < this.mode.kick) to = k;
      else break;
    }
    if (to < this.gear) {
      this._beginShift(to);
      if (this.shift) this.shift.to = to;
    }
  }
}
