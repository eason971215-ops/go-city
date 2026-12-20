import workletUrl from './p1-worklet.js?url';

/**
 * V8 油電超跑的聲音（主執行緒這一側）。
 *
 * 聲音本身在 p1-worklet.js 即時合成（雙渦輪 V8 ＋ 電動馬達，依照公開的物理特性設計，不是錄音、也不是循環播放的音檔）。
 * 這裡負責：
 *   - 載入 AudioWorklet，接上濾波器、車內／車外的混音、環境殘響
 *   - 每格畫面把油電傳動系統（引擎轉速、油門、負載、渦輪、馬達轉速與出力）轉成聲音參數
 *   - 一次性的聲音：換檔、入檔、READY 提示音、模式切換、尾翼作動、車門（蝴蝶門的氣壓撐桿）、方向燈繼電器、熄火
 * 瀏覽器不支援 AudioWorklet 時，改用簡化版的振盪器聲音。
 *
 * 誠實說明：找不到可以合法使用的這款車真實錄音（需要付費授權或來源不明），所以這是合成音，不是原廠錄音。
 */
export class P1Engine {
  constructor(audio) {
    this.audio = audio;
    this.status = 'idle'; // idle 尚未載入｜loading｜worklet｜fallback 簡化版｜failed
    this.node = null;
    this.params = null;
    this.interior = 1;
    this.rpm = 0;
    this._buffers = null;
  }

  /** 音效啟動（玩家點過畫面）之後呼叫一次 */
  async init() {
    if (this.status !== 'idle') return;
    const ctx = this.audio.ctx;
    if (!ctx) return;
    this.status = 'loading';
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(this.audio.master);
    this._buffers = makeSounds(ctx);
    this.shots = ctx.createGain();
    this.shots.gain.value = 1;
    this.shots.connect(this.audio.master);
    try {
      if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') throw new Error('這個瀏覽器（或不是 https / localhost）不支援 AudioWorklet');
      await ctx.audioWorklet.addModule(workletUrl);
      const node = new AudioWorkletNode(ctx, 'p1-engine', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      this.node = node;
      this.params = {};
      for (const name of ['rpm', 'throttle', 'load', 'cut', 'firing', 'starter', 'pops', 'valve', 'boost', 'motorRpm', 'motorLoad']) this.params[name] = node.parameters.get(name);
      this._buildMix(ctx, node);
      this.status = 'worklet';
    } catch (error) {
      console.warn('油電超跑聲音：改用簡化版', error);
      try {
        this._buildFallback(ctx);
        this.status = 'fallback';
      } catch (error2) {
        console.warn('油電超跑聲音無法啟動', error2);
        this.status = 'failed';
      }
    }
  }

  get ready() {
    return this.status === 'worklet' || this.status === 'fallback';
  }

  /** 排氣、進氣（含渦輪和馬達）兩路 → 車內／車外的比例 → 殘響 → 輸出 */
  _buildMix(ctx, node) {
    const split = ctx.createChannelSplitter(2);
    node.connect(split);
    this.exhaustLp = ctx.createBiquadFilter();
    this.exhaustLp.type = 'lowpass';
    this.exhaustLp.frequency.value = 3000;
    this.exhaustLp.Q.value = 0.55;
    this.exhaust = ctx.createGain();
    split.connect(this.exhaustLp, 0);
    this.exhaustLp.connect(this.exhaust);
    // 引擎就在碳纖維座艙後面：車內的低頻共鳴比較強
    this.cabinBoom = ctx.createBiquadFilter();
    this.cabinBoom.type = 'peaking';
    this.cabinBoom.frequency.value = 108;
    this.cabinBoom.Q.value = 1.2;
    this.cabinBoom.gain.value = 4;
    this.intake = ctx.createGain();
    split.connect(this.cabinBoom, 1);
    this.cabinBoom.connect(this.intake);
    const mix = ctx.createGain();
    this.exhaust.connect(mix);
    this.intake.connect(mix);
    mix.connect(this.out);
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = cityImpulse(ctx, 1.3);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.1;
    this.exhaust.connect(this.reverbSend);
    this.reverbSend.connect(this.reverb);
    this.reverb.connect(this.out);
  }

  /** 簡化版：引擎兩個振盪器（點火頻率、兩倍）＋馬達一個高音 */
  _buildFallback(ctx) {
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * 2) / Math.tanh(2);
    }
    shaper.curve = curve;
    this.fallbackLp = ctx.createBiquadFilter();
    this.fallbackLp.type = 'lowpass';
    this.fallbackLp.Q.value = 1.2;
    this.fallbackEngine = ctx.createGain();
    shaper.connect(this.fallbackLp).connect(this.fallbackEngine).connect(this.out);
    this.fallback = [
      { type: 'sawtooth', ratio: 1, gain: 0.3 },
      { type: 'square', ratio: 2, gain: 0.08 },
    ].map(({ type, ratio, gain }) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = 60 * ratio;
      const g = ctx.createGain();
      g.gain.value = gain;
      osc.connect(g).connect(shaper);
      osc.start();
      return { osc, ratio };
    });
    this.fallbackMotor = ctx.createOscillator();
    this.fallbackMotor.type = 'sine';
    this.fallbackMotorGain = ctx.createGain();
    this.fallbackMotorGain.gain.value = 0;
    this.fallbackMotor.connect(this.fallbackMotorGain).connect(this.out);
    this.fallbackMotor.start();
  }

  /**
   * 每格畫面。s：
   *   audible、volume（距離衰減）、interior（在車內）、reverb
   *   rpm, throttle, load, cut, firing, starter（馬達帶著引擎轉）, pops, valve（排氣響度）, boost（渦輪）
   *   motorRpm（馬達轉速）, motorLoad（馬達：正的出力、負的回充，相對於最大扭力）
   */
  update(dt, s) {
    if (!this.ready) return;
    const ctx = this.audio.ctx;
    const t = ctx.currentTime;
    this.rpm = s.rpm;
    this.interior += ((s.interior ? 1 : 0) - this.interior) * Math.min(1, dt * 4);
    const inside = this.interior;
    const volume = s.audible ? (s.volume ?? 1) * (this.audio.engineVolume ?? 1) : 0; // [設定] 引擎音量
    this.out.gain.setTargetAtTime(volume * 0.95, t, s.audible ? 0.05 : 0.4);
    if (this.status === 'worklet') {
      const p = this.params;
      p.rpm.setTargetAtTime(Math.max(0, s.rpm), t, 0.01);
      p.throttle.setTargetAtTime(s.throttle, t, 0.025);
      p.load.setTargetAtTime(s.load, t, 0.03);
      p.cut.setValueAtTime(s.cut ? 1 : 0, t);
      p.firing.setTargetAtTime(s.firing, t, 0.015);
      p.starter.setTargetAtTime(s.starter, t, 0.03);
      p.pops.setValueAtTime(s.pops, t);
      p.valve.setTargetAtTime(s.valve, t, 0.25);
      p.boost.setTargetAtTime(s.boost, t, 0.03);
      p.motorRpm.setTargetAtTime(Math.max(0, s.motorRpm), t, 0.02);
      p.motorLoad.setTargetAtTime(s.motorLoad, t, 0.04);
      this.exhaust.gain.setTargetAtTime(1.0 - 0.42 * inside, t, 0.05);
      this.exhaustLp.frequency.setTargetAtTime(11000 - 8200 * inside, t, 0.05);
      this.intake.gain.setTargetAtTime(0.45 + 0.75 * inside, t, 0.05);
      this.cabinBoom.gain.setTargetAtTime(4.5 * inside, t, 0.1);
      this.reverbSend.gain.setTargetAtTime((0.2 - 0.14 * inside) * (s.reverb ?? 1), t, 0.2);
    } else {
      const f = Math.max(1, s.rpm / 15) * (s.firing > 0.5 ? 1 : 0.5);
      for (const { osc, ratio } of this.fallback) osc.frequency.setTargetAtTime(f * ratio, t, 0.03);
      this.fallbackLp.frequency.setTargetAtTime(420 + s.rpm * 0.45 + s.throttle * 1400 - inside * 260, t, 0.05);
      const level = s.rpm < 50 ? 0 : (0.25 + 0.75 * s.throttle) * (s.cut ? 0.35 : 1) * (s.firing > 0.5 ? 1 : 0.4);
      this.fallbackEngine.gain.setTargetAtTime(level * 0.5, t, 0.04);
      this.fallbackMotor.frequency.setTargetAtTime(Math.max(20, (s.motorRpm / 60) * 32), t, 0.03);
      const motor = s.motorRpm > 20 ? 0.02 + 0.05 * Math.abs(s.motorLoad) : 0;
      this.fallbackMotorGain.gain.setTargetAtTime(motor, t, 0.05);
    }
  }

  /** 傳動系統的事件 → 一次性的聲音 */
  event(e) {
    if (!this.ready) return;
    switch (e.type) {
      case 'shift':
        // 雙離合換檔：馬達補扭力，所以很順；賽道、競賽模式全油門升檔有一下「啪」
        if (e.crack > 0.05) this.pop(0.5 + e.crack * 1.3, true);
        if (!e.electric) this.play('clunk', 0.035 + (e.up ? 0.025 : 0.015));
        break;
      case 'catch':
        this.node?.port.postMessage({ type: 'catch' });
        break;
      case 'engage':
        this.play('clunk', 0.18);
        break;
      case 'select':
        this.play('click', 0.12);
        break;
      case 'ready':
        this.play('ready', 0.22);
        break;
      case 'off':
        this.play('powerdown', 0.2);
        break;
      case 'stopped':
        this.play('thunk', 0.26);
        break;
      case 'denied':
        this.play('beep', 0.14);
        break;
      case 'evExit':
        this.play('chime', 0.16);
        break;
      default:
        break;
    }
  }

  /** 排氣管放炮（strength 0～2，long：換檔時比較長的爆裂聲） */
  pop(strength, long = false) {
    if (this.status === 'worklet') this.node.port.postMessage({ type: 'pop', strength, long });
  }

  /** 鬆油門：增壓高時壓縮機喘振「嘟嘟嘟」，增壓低時洩壓閥「噗嘶」 */
  flutter(strength) {
    if (this.status === 'worklet') this.node.port.postMessage({ type: 'flutter', strength });
  }

  blowoff(strength) {
    if (this.status === 'worklet') this.node.port.postMessage({ type: 'blowoff', strength });
  }

  /**
   * 一次性的小聲音：click 按鈕、tick/tock 方向燈、clunk 入檔、thunk 熄火、beep 提示、ready 油電系統啟動、
   * powerdown 關閉、chime 模式切換、wing 尾翼作動、doorOpen／doorClose 蝴蝶門
   */
  play(name, volume = 0.2) {
    if (!this._buffers || this.audio.muted) return;
    const ctx = this.audio.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this._buffers[name];
    const g = ctx.createGain();
    g.gain.value = volume;
    source.connect(g).connect(this.shots);
    source.start();
  }

  dispose() {
    try {
      this.node?.disconnect();
      this.node?.port.close();
      this.out?.disconnect();
      this.shots?.disconnect();
      for (const { osc } of this.fallback ?? []) osc.stop();
      this.fallbackMotor?.stop();
    } catch {
      // 已經斷開了
    }
    this.node = null;
    this.status = 'idle';
  }
}

// ---------------------------------------------------------------------------

/** 城市街道的殘響（立體聲）：幾個建築物的早期反射，後面是變暗的尾音 */
function cityImpulse(ctx, seconds) {
  const sr = ctx.sampleRate;
  const length = Math.floor(sr * seconds);
  const buffer = ctx.createBuffer(2, length, sr);
  let seed = 7654321;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / sr;
      const cutoff = 0.45 * Math.exp(-t * 2.6) + 0.035;
      lp += ((rand() * 2 - 1) - lp) * cutoff;
      data[i] = lp * Math.exp(-t * 5) * (t < 0.01 ? t / 0.01 : 1) * 0.5;
    }
    const taps = ch === 0 ? [[0.009, 0.5], [0.021, 0.36], [0.033, 0.26], [0.058, 0.18]] : [[0.012, 0.48], [0.026, 0.34], [0.047, 0.24], [0.066, 0.16]];
    for (const [time, gain] of taps) {
      const i = Math.floor(time * sr);
      for (let k = 0; k < 20; k++) data[i + k] += gain * Math.exp(-k / 5) * (k % 2 ? -0.55 : 1);
    }
  }
  return buffer;
}

/** 一次性的小聲音（全部用程式產生，沒有音檔） */
function makeSounds(ctx) {
  const sr = ctx.sampleRate;
  const make = (seconds, fn) => {
    const buffer = ctx.createBuffer(1, Math.floor(sr * seconds), sr);
    const data = buffer.getChannelData(0);
    let seed = 4242;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const state = { a: 0, b: 0, phase: 0 };
    for (let i = 0; i < data.length; i++) data[i] = fn(i / sr, rand() * 2 - 1, state);
    return buffer;
  };
  const tone = (f, t, start, length) => (t < start || t > start + length ? 0 : Math.sin((t - start) * 2 * Math.PI * f) * Math.min(1, (t - start) / 0.006) * Math.exp(-(t - start) / (length * 0.45)));
  return {
    // 按鈕：短短的「喀」
    click: make(0.025, (t, n, s) => {
      const v = n * Math.exp(-t / 0.0011);
      const out = v - s.a * 0.6;
      s.a = v;
      return out;
    }),
    // 方向燈：電子式的「滴、答」（比較柔）
    tick: make(0.035, (t, n) => (Math.sin(t * 2 * Math.PI * 2400) * 0.6 + n * 0.25) * Math.exp(-t / 0.004)),
    tock: make(0.035, (t, n) => (Math.sin(t * 2 * Math.PI * 1650) * 0.6 + n * 0.22) * Math.exp(-t / 0.0045)),
    // 入檔：雙離合的「喀咚」
    clunk: make(0.14, (t, n, s) => {
      s.a += (n - s.a) * 0.05;
      return Math.sin(t * 2 * Math.PI * 70) * Math.exp(-t / 0.03) * 0.75 + s.a * Math.exp(-t / 0.015) * 2;
    }),
    // 熄火：引擎停下來時車身晃一下
    thunk: make(0.28, (t, n, s) => {
      s.a += (n - s.a) * 0.02;
      return Math.sin(t * 2 * Math.PI * 46) * Math.exp(-t / 0.06) * 0.85 + s.a * Math.exp(-t / 0.045) * 1.8;
    }),
    beep: make(0.12, (t) => Math.sin(t * 2 * Math.PI * 760) * Math.min(1, t / 0.004) * Math.exp(-t / 0.05) * 0.6),
    // READY：往上的兩個音（油電系統啟動）
    ready: make(0.6, (t) => (tone(880, t, 0, 0.3) * 0.5 + tone(1318.5, t, 0.14, 0.42) * 0.55) * 0.9),
    // 關閉：往下的兩個音
    powerdown: make(0.5, (t) => (tone(1046.5, t, 0, 0.25) * 0.45 + tone(698.5, t, 0.12, 0.34) * 0.5) * 0.9),
    // 模式切換、純電自動切回一般模式的提示
    chime: make(0.3, (t) => tone(1174.7, t, 0, 0.28) * 0.6),
    // 尾翼作動：油壓泵浦的「嗡～」（升起來）
    wing: make(0.7, (t, n, s) => {
      const env = Math.min(1, t / 0.05) * Math.min(1, (0.7 - t) / 0.12);
      const f = 210 + 90 * Math.min(1, t / 0.4);
      s.phase += f / sr;
      s.a += (n - s.a) * 0.18;
      return (Math.sin(s.phase * 2 * Math.PI) * 0.35 + Math.sin(s.phase * 4 * Math.PI) * 0.12 + s.a * 0.25) * env * 0.8;
    }),
    // 蝴蝶門打開：門鎖「喀」＋氣壓撐桿「嘶～」
    doorOpen: make(0.9, (t, n, s) => {
      const latch = n * Math.exp(-t / 0.002) * 0.8;
      s.a += (n - s.a) * 0.35;
      s.b += (s.a - s.b) * 0.3;
      const hiss = (s.a - s.b) * Math.min(1, Math.max(0, (t - 0.04) / 0.08)) * Math.exp(-Math.max(0, t - 0.1) / 0.35) * 1.1;
      return latch + hiss;
    }),
    // 蝴蝶門關上：「碰」＋門鎖「喀」
    doorClose: make(0.4, (t, n, s) => {
      s.a += (n - s.a) * 0.03;
      const thud = Math.sin(t * 2 * Math.PI * 58) * Math.exp(-t / 0.05) * 0.9 + s.a * Math.exp(-t / 0.04) * 2;
      const latch = t > 0.06 ? n * Math.exp(-(t - 0.06) / 0.0025) * 0.5 : 0;
      return thud + latch;
    }),
  };
}
