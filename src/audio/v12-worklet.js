/**
 * V12 引擎聲的即時合成（AudioWorklet，在音效執行緒裡每個取樣點計算）。
 *
 * 重要：這不是任何真車的錄音。遊戲裡沒有、也沒有使用任何真實超跑的授權錄音；
 * 這裡是依照 60° V12 自然進氣引擎公開的物理特性「從零合成」的聲音：
 *   - 四行程 V12：曲軸每轉 720° 每缸點火一次 → 每 60° 有一次點火，點火頻率 = 轉速 / 10（Hz）
 *     （怠速 1000 rpm ≈ 100 Hz，紅線 8500 rpm ≈ 850 Hz）
 *   - 左右兩排汽缸輪流點火（常見的 V12 點火順序 1-7-4-10-2-8-6-12-3-9-5-11），兩排各自的排氣管長度不同
 *   - 每一缸的爆發力道、時間有一點點差異（真的引擎也是），所以聲音有「顆粒感」，不是單調的嗡嗡聲
 *   - 排氣：每次點火是一個壓力脈衝，經過排氣管的共振（梳狀濾波）與消音器的共鳴（帶通濾波）
 *   - 進氣：被點火節奏調變的氣流噪音；機械聲：高轉速時的金屬細響
 *   - 斷油（鬆油門滑行、轉速限制、換檔）：沒有燃燒，只剩泵氣的悶聲，偶爾排氣管放炮
 *   - 啟動馬達：發動時的馬達聲與壓縮的「咚咚」聲
 *
 * 輸出兩個聲道：0 排氣、1 進氣＋機械（主執行緒再依車內／車外調整比例與殘響）。
 */

const TAU = Math.PI * 2;

function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

class Biquad {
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
    const w = (TAU * f) / sr;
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

/** 排氣管的共振：回授式梳狀濾波（回授路徑加一點低通，高頻衰減得比較快，聽起來像金屬管而不是彈簧） */
class Comb {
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

class V12Processor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 0, minValue: 0, maxValue: 12000, automationRate: 'k-rate' },
      { name: 'throttle', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 給引擎的油門（燃燒的多寡）
      { name: 'load', defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'k-rate' }, // 負的：滑行斷油
      { name: 'cut', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 1：斷火（轉速限制、換檔）
      { name: 'firing', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 0：只轉不點火（發動中、熄火中）
      { name: 'starter', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 啟動馬達
      { name: 'pops', defaultValue: 0.3, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 滑行時排氣管放炮的機率（駕駛模式）
      { name: 'valve', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' }, // 排氣閥門開度（越開越響、越亮）
    ];
  }

  constructor() {
    super();
    const sr = sampleRate;
    this.sr = sr;
    this.rand = random(0x5eed12);
    const r = random(0xa11e12);
    // 12 缸各自的小差異：力道、脈衝寬度、點火時間（度）
    this.cyl = [];
    for (let k = 0; k < 12; k++) {
      this.cyl.push({ amp: 1 + (r() - 0.5) * 0.22, width: 1 + (r() - 0.5) * 0.3, timing: (r() - 0.5) * 2.6 });
    }
    this.angle = 0; // 曲軸角度（度，每轉完 720 度扣回來）
    this.base = 0; // 這一個工作循環開始的角度
    this.next = 0; // 下一次點火的序號（0～11，每 60 度一次）
    this.rpm = 0;
    // 兩排汽缸的排氣脈衝（雙指數：上升、衰減）
    this.bank = [
      { a: 0, b: 0, noise: 0, comb: new Comb(Math.round(0.00197 * sr), 0.4, 0.32), comb2: new Comb(Math.round(0.0071 * sr), 0.22, 0.5) },
      { a: 0, b: 0, noise: 0, comb: new Comb(Math.round(0.00229 * sr), 0.4, 0.32), comb2: new Comb(Math.round(0.0083 * sr), 0.22, 0.5) },
    ];
    // 消音器、尾管的共鳴
    this.body = [
      { f: new Biquad().bandpass(sr, 92, 1.1), g: 1.15 },
      { f: new Biquad().bandpass(sr, 310, 1.7), g: 0.85 },
      { f: new Biquad().bandpass(sr, 1180, 1.5), g: 0.55 },
      { f: new Biquad().bandpass(sr, 2750, 2.2), g: 0.42 },
    ];
    this.tone = new Biquad().lowpass(sr, 5000);
    this.dc = [new Biquad().highpass(sr, 24), new Biquad().highpass(sr, 30)];
    // 進氣與機械聲
    this.intakeEnv = 0;
    this.intakeFilter = new Biquad().bandpass(sr, 900, 1.2);
    this.induction = new Biquad().lowpass(sr, 260);
    this.mech = new Biquad().bandpass(sr, 4800, 3);
    this.mechEnv = 0;
    // 放炮：噪音爆發＋低頻的「碰」
    this.pop = 0;
    this.popDecay = 0.99;
    this.thump = 0;
    this.thumpLp = 0;
    this.popFilter = new Biquad().bandpass(sr, 1400, 0.9);
    this.overrunTime = 0; // 鬆油門多久了（剛鬆開時最容易放炮）
    this.catchBoost = 0; // 剛點火成功的那幾下特別大聲
    // 啟動馬達
    this.starterPhase = 0;
    this.starterFilter = new Biquad().lowpass(sr, 1900, 0.9);
    this.compression = 0; // 發動時壓縮行程讓轉速忽快忽慢
    this._lastTone = 0;
    this.port.onmessage = (event) => {
      const msg = event.data;
      if (msg.type === 'pop') this._pop(msg.strength ?? 1, msg.long ?? false);
      else if (msg.type === 'catch') this.catchBoost = 1;
    };
  }

  _pop(strength, long = false) {
    this.pop = Math.max(this.pop, strength * (0.7 + this.rand() * 0.6));
    const tau = (long ? 0.016 : 0.004 + this.rand() * 0.006) * this.sr;
    this.popDecay = Math.exp(-1 / tau);
    this.thump = Math.max(this.thump, strength * (long ? 1.6 : 0.6));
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
    const rpm0 = this.rpm;
    const rpm1 = target;
    this.rpm = target;
    if (rpm0 < 1 && rpm1 < 1 && this.pop < 1e-4 && Math.abs(this.bank[0].a) < 1e-5) {
      exhaustOut.fill(0);
      if (intakeOut !== exhaustOut) intakeOut.fill(0);
      return true;
    }
    const overrun = load < -0.05 && throttle < 0.08;
    this.overrunTime = overrun ? this.overrunTime + n / sr : 0;
    // 脈衝寬度：轉速越高越短（排氣門打開的曲軸角度差不多，時間就變短），聲音越亮
    const rpmMid = Math.max(300, (rpm0 + rpm1) / 2);
    const tau1 = Math.min(0.0024, Math.max(0.00032, 0.0018 * Math.pow(1500 / rpmMid, 0.62))) * (overrun || cut ? 1.5 : 1);
    const tau2 = tau1 * 0.21;
    const d1 = Math.exp(-1 / (tau1 * sr));
    const d2 = Math.exp(-1 / (tau2 * sr));
    const dNoise = Math.exp(-1 / (0.0007 * sr));
    const dIntake = Math.exp(-1 / (0.0026 * sr));
    const dMech = Math.exp(-1 / (0.0011 * sr));
    // 音色：負載越大、轉速越高、排氣閥門越開，高頻越多
    const bright = 2600 + rpmMid * 0.55 + Math.max(0, load) * 2200 + valve * 1500;
    if (Math.abs(bright - this._lastTone) > 60) {
      this.tone.lowpass(sr, bright, 0.8);
      this.intakeFilter.bandpass(sr, 380 + rpmMid * 0.16, 1.3);
      this._lastTone = bright;
    }
    // 燃燒的力道：斷火、滑行斷油時沒有燃燒
    // 轉速越高，每次爆發的壓力越大（進氣量多）；怠速時很輕柔
    const rpmGain = Math.pow(rpmMid / 1000, 0.32);
    const combustion = firing * (cut || overrun ? 0 : 0.12 + 0.88 * Math.pow(throttle, 0.85)) * rpmGain;
    const pumping = 0.13 + (1 - firing) * 0.12; // 沒有燃燒時，汽缸推出去的空氣也有一點聲音
    const noiseAmt = 0.18 + 0.32 * throttle + rpmMid / 30000;
    const exhaustGain = 0.55 + valve * 0.45;

    for (let i = 0; i < n; i++) {
      const rpm = rpm0 + ((rpm1 - rpm0) * i) / n;
      // 發動時（啟動馬達帶著轉）壓縮行程會讓曲軸忽快忽慢
      const crankWobble = firing < 0.5 && rpm < 600 ? 1 - 0.35 * this.compression : 1;
      this.angle += ((rpm / 60) * 360 * crankWobble) / sr;
      this.compression *= 0.9992;
      // ---- 點火事件 ----
      const fireAt = this.base + this.next * 60 + this.cyl[this.next].timing;
      if (this.angle >= fireAt) {
        const c = this.cyl[this.next];
        const bank = this.bank[this.next & 1];
        const jitter = 1 + (this.rand() - 0.5) * 0.1;
        const burn = combustion * c.amp * jitter * (1 + this.catchBoost * 1.6);
        const amp = burn + pumping * (0.7 + this.rand() * 0.3);
        bank.a += amp * c.width;
        bank.b += amp * c.width;
        bank.noise += noiseAmt * (burn + 0.15);
        this.intakeEnv += 0.35 + throttle * 0.65;
        this.mechEnv += 0.5 + this.rand() * 0.5;
        if (firing < 0.5) this.compression = 1;
        this.catchBoost *= 0.82;
        // 滑行斷油：未燃燒的油氣在排氣管裡點燃 → 放炮（剛鬆油門的一兩秒最多）
        if (overrun && rpm > 2300 && firing > 0.5) {
          const fresh = Math.exp(-this.overrunTime * 1.4);
          const chance = pops * (0.012 + 0.07 * fresh) * Math.min(1, (rpm - 2300) / 3000);
          if (this.rand() < chance) this._pop(0.35 + pops * 0.9 * this.rand());
        }
        this.next += 1;
        if (this.next === 12) {
          this.next = 0;
          this.base += 720;
        }
        if (this.base >= 720 && this.angle >= 720) {
          this.angle -= 720;
          this.base -= 720;
        }
      }
      // ---- 排氣 ----
      let ex = 0;
      for (let b = 0; b < 2; b++) {
        const bank = this.bank[b];
        bank.a *= d1;
        bank.b *= d2;
        const pulse = bank.a - bank.b;
        const noise = (this.rand() * 2 - 1) * bank.noise;
        bank.noise *= dNoise;
        ex += bank.comb2.run(bank.comb.run(pulse + noise * 0.55));
      }
      // 放炮
      if (this.pop > 1e-4 || this.thump > 1e-4) {
        const crack = this.popFilter.run((this.rand() * 2 - 1) * this.pop) * 3.2;
        this.pop *= this.popDecay;
        this.thumpLp += (this.thump - this.thumpLp) * 0.02;
        this.thump *= 0.9985;
        ex += crack + this.thumpLp * 0.9;
      }
      let body = ex * 0.5;
      for (const r of this.body) body += r.f.run(ex) * r.g;
      let y = this.tone.run(body) * exhaustGain;
      y = Math.tanh(y * 1.25) / 1.25;
      exhaustOut[i] = this.dc[0].run(y) * 0.42;

      // ---- 進氣、機械聲、啟動馬達 ----
      this.intakeEnv *= dIntake;
      this.mechEnv *= dMech;
      const white = this.rand() * 2 - 1;
      let intake = this.intakeFilter.run(white) * this.intakeEnv * (0.12 + 0.88 * throttle) * firing * 0.9;
      intake += this.induction.run(this.bank[0].a - this.bank[0].b + this.bank[1].a - this.bank[1].b) * 0.55;
      intake += this.mech.run(this.rand() * 2 - 1) * this.mechEnv * Math.min(1, (rpm / 9000) ** 2) * 0.35;
      if (starter > 0.001) {
        const fs = (Math.max(rpm, 120) / 60) * 13 * 17;
        this.starterPhase = (this.starterPhase + fs / sr) % 1;
        const saw = this.starterPhase * 2 - 1;
        intake += this.starterFilter.run(saw) * starter * 0.16 * (1 - 0.3 * this.compression);
      }
      intakeOut[i] = this.dc[1].run(intake) * 0.32;
    }
    return true;
  }
}

registerProcessor('v12-engine', V12Processor);
