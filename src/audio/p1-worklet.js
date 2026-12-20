/**
 * V8 油電超跑的聲音即時合成（AudioWorklet，在音效執行緒裡每個取樣點計算）。
 *
 * 重要：這不是任何真車的錄音。遊戲裡沒有、也沒有使用任何真實超跑的授權錄音；
 * 這裡是依照「雙渦輪增壓、平面曲軸 V8 ＋ 電動馬達」公開的物理特性從零合成的聲音（和 V12 超跑的聲音是不同的程式）：
 *   - 四行程 V8：曲軸每轉 90° 點火一次，點火頻率 = 轉速 / 15（Hz）（怠速 950 rpm ≈ 63 Hz，紅線 8250 rpm ≈ 550 Hz）
 *   - 平面曲軸：左右兩排輪流點火，每一排的排氣像一具直列四缸（每 180° 一次）→ 聲音尖、硬，不是美式 V8 的「咕嚕咕嚕」
 *   - 渦輪增壓：排氣脈衝推動渦輪之後變得比較平順、比較悶（高頻被吃掉），多了氣流的「咻」聲；
 *     渦輪轉得越快，壓縮機葉片的哨音越高、越大聲；鬆油門時洩壓閥「噗嘶」、壓縮機喘振的「嘟嘟嘟」
 *   - 中央單一尾管：低頻比較厚
 *   - 電動馬達：轉子的電磁嗡鳴（跟著轉速升降的高音，幾個諧波）、逆變器的高頻電流聲；回充時音色比較細、比較高
 *     純電模式引擎沒轉，只聽得到馬達；發動引擎也是馬達帶動（很快、很順，沒有傳統起動馬達的「嘰嘰嘰」）
 *   - 斷油（鬆油門、轉速限制、換檔）：沒有燃燒，只剩泵氣的悶聲，偶爾排氣管放炮
 *
 * 輸出兩個聲道：0 排氣、1 進氣＋渦輪＋機械＋電動馬達（主執行緒再依車內／車外調整比例與殘響）。
 */

const TAU = Math.PI * 2;

function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** 二階濾波器（RBJ 公式） */
class Filter {
  constructor() {
    this.b0 = 1;
    this.b1 = 0;
    this.b2 = 0;
    this.a1 = 0;
    this.a2 = 0;
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }

  _set(b0, b1, b2, a0, a1, a2) {
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
    return this;
  }

  /** 帶通（中心頻率的增益 = 1） */
  bandpass(sr, f, q) {
    const w = (TAU * Math.min(f, sr * 0.45)) / sr;
    const a = Math.sin(w) / (2 * q);
    return this._set(a, 0, -a, 1 + a, -2 * Math.cos(w), 1 - a);
  }

  lowpass(sr, f, q = 0.7071) {
    const w = (TAU * Math.min(f, sr * 0.45)) / sr;
    const c = Math.cos(w);
    const a = Math.sin(w) / (2 * q);
    return this._set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + a, -2 * c, 1 - a);
  }

  highpass(sr, f, q = 0.7071) {
    const w = (TAU * f) / sr;
    const c = Math.cos(w);
    const a = Math.sin(w) / (2 * q);
    return this._set((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + a, -2 * c, 1 - a);
  }

  run(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** 排氣歧管的共振：回授式梳狀濾波（回授路徑有低通，高頻衰減得比較快） */
class Resonator {
  constructor(length, feedback, damping) {
    this.buffer = new Float32Array(Math.max(2, length));
    this.index = 0;
    this.feedback = feedback;
    this.damping = damping;
    this.lp = 0;
  }

  run(x) {
    const delayed = this.buffer[this.index];
    this.lp += (delayed - this.lp) * (1 - this.damping);
    const y = x + this.feedback * this.lp;
    this.buffer[this.index] = y;
    this.index = this.index + 1 === this.buffer.length ? 0 : this.index + 1;
    return y;
  }
}

// 電動馬達的嗡鳴：轉子每轉一圈的幾個諧波（極數、槽數造成的）
const MOTOR_ORDERS = [16, 32, 48];

class P1Processor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 0, minValue: 0, maxValue: 12000, automationRate: 'k-rate' }, // 引擎轉速
      { name: 'throttle', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 給引擎的油門
      { name: 'load', defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'k-rate' }, // 負的：滑行斷油
      { name: 'cut', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 1：斷火（轉速限制、換檔）
      { name: 'firing', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 0：只轉不點火（發動中、熄火中）
      { name: 'starter', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 馬達帶著引擎轉（發動）
      { name: 'pops', defaultValue: 0.2, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 滑行時排氣管放炮的機率
      { name: 'valve', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 排氣的響度（駕駛模式）
      { name: 'boost', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 渦輪增壓（渦輪轉速）
      { name: 'motorRpm', defaultValue: 0, minValue: 0, maxValue: 14000, automationRate: 'k-rate' }, // 電動馬達轉速
      { name: 'motorLoad', defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'k-rate' }, // 馬達：正的出力、負的回充
    ];
  }

  constructor() {
    super();
    const sr = sampleRate;
    this.sr = sr;
    this.rand = random(0x9e3779b1);
    const r = random(0x0b5e8a17);
    // 8 缸各自的小差異：力道、脈衝寬度、點火時間（度）
    this.cyl = [];
    for (let k = 0; k < 8; k++) this.cyl.push({ amp: 1 + (r() - 0.5) * 0.2, width: 1 + (r() - 0.5) * 0.26, timing: (r() - 0.5) * 3 });
    this.angle = 0;
    this.base = 0;
    this.next = 0; // 下一次點火的序號（0～7，每 90 度一次）
    this.rpm = 0;
    this.motorRpm = 0;
    // 兩排汽缸：等長排氣歧管各自接到一顆渦輪
    this.bank = [
      { a: 0, b: 0, noise: 0, res: new Resonator(Math.round(0.00262 * sr), 0.36, 0.38), res2: new Resonator(Math.round(0.0094 * sr), 0.2, 0.55) },
      { a: 0, b: 0, noise: 0, res: new Resonator(Math.round(0.00281 * sr), 0.36, 0.38), res2: new Resonator(Math.round(0.0101 * sr), 0.2, 0.55) },
    ];
    this.turbine = 0; // 渦輪把排氣脈衝抹平（一階低通）
    // 中央尾管、消音器的共鳴
    this.muffler = [
      { f: new Filter().bandpass(sr, 78, 1.0), g: 1.2 },
      { f: new Filter().bandpass(sr, 236, 1.5), g: 0.85 },
      { f: new Filter().bandpass(sr, 860, 1.4), g: 0.5 },
      { f: new Filter().bandpass(sr, 2100, 2.0), g: 0.3 },
    ];
    this.tone = new Filter().lowpass(sr, 4000, 0.8);
    this.dc = [new Filter().highpass(sr, 22), new Filter().highpass(sr, 28)];
    this.flow = new Filter().bandpass(sr, 1500, 0.6); // 渦輪的氣流聲
    this._lastTone = 0;
    // 進氣、機械聲
    this.intakeEnv = 0;
    this.intakeFilter = new Filter().bandpass(sr, 700, 1.1);
    this.induction = new Filter().lowpass(sr, 220);
    this.mech = new Filter().bandpass(sr, 5200, 3);
    this.mechEnv = 0;
    // 渦輪哨音
    this.whistlePhase = 0;
    this.whistleAmp = 0;
    this.whistleNoise = new Filter().bandpass(sr, 4000, 16);
    this.intakeRush = new Filter().bandpass(sr, 2500, 0.7);
    this._lastWhistle = 0;
    // 洩壓閥「噗嘶」、壓縮機喘振「嘟嘟嘟」
    this.bov = 0;
    this.bovEnv = 0;
    this.bovDecay = 0.9999;
    this.bovBand = new Filter().bandpass(sr, 2600, 0.7);
    this.bovHigh = new Filter().highpass(sr, 900);
    this.flutter = 0;
    this.flutterPhase = 0;
    this.flutterRate = 22;
    this.flutterBand = new Filter().bandpass(sr, 1100, 1.2);
    // 放炮
    this.pop = 0;
    this.popDecay = 0.99;
    this.thump = 0;
    this.thumpLp = 0;
    this.popBand = new Filter().bandpass(sr, 1150, 0.9);
    this.overrunTime = 0;
    this.catchBoost = 0; // 剛點火成功的那幾下特別大聲
    // 電動馬達
    this.motorPhase = [0, 0, 0];
    this.motorAmp = 0;
    this.pwmPhase = 0;
    this.pwmWobble = 0;
    this.crankPhase = 0;
    this.compression = 0;
    this.port.onmessage = (event) => {
      const msg = event.data;
      if (msg.type === 'pop') this._pop(msg.strength ?? 1, msg.long ?? false);
      else if (msg.type === 'catch') this.catchBoost = 1;
      else if (msg.type === 'blowoff') this._blowoff(msg.strength ?? 1);
      else if (msg.type === 'flutter') this._flutter(msg.strength ?? 1);
    };
  }

  _pop(strength, long = false) {
    this.pop = Math.max(this.pop, strength * (0.7 + this.rand() * 0.6));
    const tau = (long ? 0.014 : 0.004 + this.rand() * 0.005) * this.sr;
    this.popDecay = Math.exp(-1 / tau);
    this.thump = Math.max(this.thump, strength * (long ? 1.3 : 0.5));
  }

  _blowoff(strength) {
    this.bov = Math.max(this.bov, Math.min(1.4, strength));
    this.bovDecay = Math.exp(-1 / ((0.16 + 0.08 * this.rand()) * this.sr));
  }

  _flutter(strength) {
    this.flutter = Math.max(this.flutter, Math.min(1.4, strength));
    this.flutterRate = 23 + this.rand() * 5;
    this.flutterPhase = 0;
  }

  process(inputs, outputs, parameters) {
    const out = outputs[0];
    const exhaustOut = out[0];
    const intakeOut = out[1] ?? out[0];
    const n = exhaustOut.length;
    const sr = this.sr;
    const target = parameters.rpm[0];
    const throttle = parameters.throttle[0];
    const load = parameters.load[0];
    const cut = parameters.cut[0] > 0.5;
    const firing = parameters.firing[0];
    const starter = parameters.starter[0];
    const pops = parameters.pops[0];
    const valve = parameters.valve[0];
    const boost = parameters.boost[0];
    const motorTarget = parameters.motorRpm[0];
    const motorLoad = parameters.motorLoad[0];
    const rpm0 = this.rpm;
    const rpm1 = target;
    this.rpm = target;
    const m0 = this.motorRpm;
    const m1 = motorTarget;
    this.motorRpm = motorTarget;
    const silent =
      rpm0 < 1 && rpm1 < 1 && m0 < 1 && m1 < 1 && starter < 0.001 &&
      this.pop < 1e-4 && this.thump < 1e-4 && this.bov < 1e-4 && this.flutter < 1e-4 &&
      this.whistleAmp < 1e-4 && this.motorAmp < 1e-4 && Math.abs(this.bank[0].a) < 1e-5 && Math.abs(this.bank[1].a) < 1e-5;
    if (silent) {
      exhaustOut.fill(0);
      if (intakeOut !== exhaustOut) intakeOut.fill(0);
      return true;
    }
    const overrun = load < -0.05 && throttle < 0.08;
    this.overrunTime = overrun ? this.overrunTime + n / sr : 0;
    const rpmMid = Math.max(300, (rpm0 + rpm1) / 2);
    // 脈衝寬度：轉速越高越短（聲音越亮）；渦輪增壓把脈衝拉寬一點（比較圓）
    const tau1 = Math.min(0.0028, Math.max(0.00036, 0.0021 * Math.pow(1500 / rpmMid, 0.6))) * (overrun || cut ? 1.45 : 1) * (1 + boost * 0.25);
    const tau2 = tau1 * 0.24;
    const d1 = Math.exp(-1 / (tau1 * sr));
    const d2 = Math.exp(-1 / (tau2 * sr));
    const dNoise = Math.exp(-1 / (0.0008 * sr));
    const dIntake = Math.exp(-1 / (0.003 * sr));
    const dMech = Math.exp(-1 / (0.0012 * sr));
    // 音色：負載、轉速、排氣響度越大越亮；渦輪吃掉一部分高頻
    const bright = 2200 + rpmMid * 0.5 + Math.max(0, load) * 1800 + valve * 1400 - boost * 700;
    if (Math.abs(bright - this._lastTone) > 60) {
      this.tone.lowpass(sr, bright, 0.8);
      this.intakeFilter.bandpass(sr, 320 + rpmMid * 0.12, 1.2);
      this._lastTone = bright;
    }
    // 渦輪哨音：渦輪轉越快頻率越高
    const whistleF = 2600 + 6200 * boost + rpmMid * 0.08;
    if (Math.abs(whistleF - this._lastWhistle) > 40) {
      this.whistleNoise.bandpass(sr, whistleF * 1.003, 16);
      this._lastWhistle = whistleF;
    }
    const whistleTarget = Math.pow(boost, 1.7) * (0.3 + 0.7 * throttle) * firing;
    const whistleK = 1 - Math.exp(-1 / (0.04 * sr));
    const turbineK = 1 - Math.exp((-TAU * (9000 - 5600 * boost)) / sr);
    const smear = 0.65 * boost;
    // 燃燒的力道
    const rpmGain = Math.pow(rpmMid / 1000, 0.3);
    const combustion = firing * (cut || overrun ? 0 : 0.14 + 0.86 * Math.pow(throttle, 0.8)) * rpmGain * (1 + boost * 0.35);
    const pumping = 0.14 + (1 - firing) * 0.12;
    const noiseAmt = 0.16 + 0.3 * throttle + rpmMid / 32000;
    const exhaustGain = 0.5 + valve * 0.5;
    const flowAmt = boost * (0.15 + 0.85 * throttle) * firing * Math.min(1, rpmMid / 5000);
    // 電動馬達
    const presence = smoothstep(20, 600, (m0 + m1) / 2);
    const loadAbs = Math.min(1, Math.abs(motorLoad));
    const regen = motorLoad < -0.02;
    const motorLevel = presence * (0.16 + 0.84 * loadAbs) + starter * 0.7;
    const motorK = 1 - Math.exp(-1 / (0.03 * sr));
    const w0 = regen ? 0.22 : 0.55;
    const w2 = regen ? 0.95 : 0.4;
    const pwmLevel = loadAbs * presence * 0.22 + starter * 0.15;
    const dBov = this.bovDecay;
    const dFlutter = Math.exp(-1 / (0.32 * sr));
    const flutterSlow = Math.exp(-1 / (0.9 * sr));

    for (let i = 0; i < n; i++) {
      const f = i / n;
      const rpm = rpm0 + (rpm1 - rpm0) * f;
      // ---- 曲軸、點火 ----
      if (rpm > 0.5) {
        const wobble = firing < 0.5 && rpm < 900 ? 1 - 0.25 * this.compression : 1;
        this.angle += ((rpm / 60) * 360 * wobble) / sr;
        this.compression *= 0.9993;
        const fireAt = this.base + this.next * 90 + this.cyl[this.next].timing;
        if (this.angle >= fireAt) {
          const c = this.cyl[this.next];
          const bank = this.bank[this.next & 1];
          const jitter = 1 + (this.rand() - 0.5) * 0.1;
          const burn = combustion * c.amp * jitter * (1 + this.catchBoost * 1.8);
          const amp = burn + pumping * (0.7 + this.rand() * 0.3);
          bank.a += amp * c.width;
          bank.b += amp * c.width;
          bank.noise += noiseAmt * (burn + 0.15);
          this.intakeEnv += 0.35 + throttle * 0.65;
          this.mechEnv += 0.5 + this.rand() * 0.5;
          if (firing < 0.5) this.compression = 1;
          this.catchBoost *= 0.8;
          if (overrun && rpm > 2600 && firing > 0.5) {
            const fresh = Math.exp(-this.overrunTime * 1.6);
            const chance = pops * (0.01 + 0.06 * fresh) * Math.min(1, (rpm - 2600) / 3000);
            if (this.rand() < chance) this._pop(0.3 + pops * 0.8 * this.rand());
          }
          this.next += 1;
          if (this.next === 8) {
            this.next = 0;
            this.base += 720;
          }
          if (this.base >= 720 && this.angle >= 720) {
            this.angle -= 720;
            this.base -= 720;
          }
        }
      }
      // ---- 排氣：兩排 → 歧管共振 → 渦輪抹平 ----
      let ex = 0;
      for (let b = 0; b < 2; b++) {
        const bank = this.bank[b];
        bank.a *= d1;
        bank.b *= d2;
        const pulse = bank.a - bank.b;
        const noise = (this.rand() * 2 - 1) * bank.noise;
        bank.noise *= dNoise;
        ex += bank.res2.run(bank.res.run(pulse + noise * 0.5));
      }
      this.turbine += (ex - this.turbine) * turbineK;
      ex += (this.turbine - ex) * smear;
      if (flowAmt > 0.001) ex += this.flow.run(this.rand() * 2 - 1) * flowAmt * 0.35;
      // 放炮
      if (this.pop > 1e-4 || this.thump > 1e-4) {
        const crack = this.popBand.run((this.rand() * 2 - 1) * this.pop) * 3;
        this.pop *= this.popDecay;
        this.thumpLp += (this.thump - this.thumpLp) * 0.02;
        this.thump *= 0.9985;
        ex += crack + this.thumpLp * 0.8;
      }
      let body = ex * 0.45;
      for (const m of this.muffler) body += m.f.run(ex) * m.g;
      let y = this.tone.run(body) * exhaustGain;
      y = Math.tanh(y * 1.3) / 1.3;
      exhaustOut[i] = this.dc[0].run(y) * 0.44;

      // ---- 進氣、渦輪、機械聲 ----
      this.intakeEnv *= dIntake;
      this.mechEnv *= dMech;
      const white = this.rand() * 2 - 1;
      let side = this.intakeFilter.run(white) * this.intakeEnv * (0.1 + 0.9 * throttle) * firing * (1 - 0.45 * boost) * 0.8;
      side += this.induction.run(this.bank[0].a - this.bank[0].b + this.bank[1].a - this.bank[1].b) * 0.45;
      side += this.mech.run(this.rand() * 2 - 1) * this.mechEnv * Math.min(1, (rpm / 8500) ** 2) * 0.3;
      // 渦輪哨音（正弦＋窄頻噪音）與進氣的「咻」
      this.whistleAmp += (whistleTarget - this.whistleAmp) * whistleK;
      if (this.whistleAmp > 1e-4) {
        this.whistlePhase += whistleF / sr;
        if (this.whistlePhase >= 1) this.whistlePhase -= 1;
        side += (Math.sin(TAU * this.whistlePhase) * 0.04 + this.whistleNoise.run(this.rand() * 2 - 1) * 0.55) * this.whistleAmp;
        side += this.intakeRush.run(this.rand() * 2 - 1) * this.whistleAmp * throttle * 0.12;
      }
      // 洩壓閥
      if (this.bov > 1e-4) {
        this.bovEnv += (this.bov - this.bovEnv) * 0.012;
        side += this.bovHigh.run(this.bovBand.run(this.rand() * 2 - 1)) * this.bovEnv * 0.42;
        this.bov *= dBov;
        if (this.bov < 1e-4) this.bovEnv = 0;
      }
      // 喘振：一陣一陣的「嘟嘟嘟」（越來越慢）
      if (this.flutter > 1e-4) {
        this.flutterPhase += this.flutterRate / sr;
        if (this.flutterPhase >= 1) this.flutterPhase -= 1;
        const gate = this.flutterPhase < 0.32 ? Math.sin((this.flutterPhase / 0.32) * Math.PI) : 0;
        side += this.flutterBand.run(this.rand() * 2 - 1) * gate * this.flutter * 0.9;
        this.flutter *= dFlutter;
        this.flutterRate = 11 + (this.flutterRate - 11) * flutterSlow;
      }
      // ---- 電動馬達 ----
      const mr = m0 + (m1 - m0) * f;
      this.motorAmp += (motorLevel - this.motorAmp) * motorK;
      if (this.motorAmp > 1e-4) {
        const rev = Math.max(mr, starter > 0.001 ? Math.max(rpm, 240) : 0) / 60;
        let whine = 0;
        for (let k = 0; k < 3; k++) {
          let p = this.motorPhase[k] + (rev * MOTOR_ORDERS[k]) / sr;
          if (p >= 1) p -= Math.floor(p);
          this.motorPhase[k] = p;
        }
        whine += Math.sin(TAU * this.motorPhase[0]) * w0;
        whine += Math.sin(TAU * this.motorPhase[1]);
        whine += Math.sin(TAU * this.motorPhase[2]) * w2;
        // 逆變器的高頻電流聲（開關頻率附近，會稍微飄）
        this.pwmWobble += 0.6 / sr;
        if (this.pwmWobble >= 1) this.pwmWobble -= 1;
        this.pwmPhase += (6200 + 180 * Math.sin(TAU * this.pwmWobble)) / sr;
        if (this.pwmPhase >= 1) this.pwmPhase -= 1;
        side += (whine * 0.08 + Math.sin(TAU * this.pwmPhase) * pwmLevel * 0.045) * this.motorAmp;
      }
      // 發動：馬達帶著引擎轉（很快、很順），壓縮行程讓聲音一頓一頓
      if (starter > 0.001) {
        this.crankPhase += (Math.max(rpm, 120) / 60) * 2 / sr;
        if (this.crankPhase >= 1) this.crankPhase -= 1;
        side += Math.sin(TAU * this.crankPhase) * starter * 0.05 * (1 - 0.5 * this.compression);
      }
      intakeOut[i] = this.dc[1].run(side) * 0.34;
    }
    return true;
  }
}

registerProcessor('p1-engine', P1Processor);
