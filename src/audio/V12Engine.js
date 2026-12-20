import workletUrl from './v12-worklet.js?url';

/**
 * 超跑的 V12 引擎聲（主執行緒這一側）。
 *
 * 聲音本身在 v12-worklet.js 即時合成（依照 V12 引擎的物理特性，不是錄音、也不是循環播放的音檔）。
 * 這裡負責：
 *   - 載入 AudioWorklet，接上濾波器、車內／車外的混音、環境殘響（城市街道的回音）
 *   - 每格畫面把傳動系統（轉速、油門、負載、斷火、檔位）轉成聲音參數
 *   - 一次性的聲音：換檔的爆裂聲、入檔的「喀」、啟動鈕、方向燈的繼電器聲、熄火
 * 瀏覽器不支援 AudioWorklet 時（例如用區網 IP 而不是 localhost 開遊戲），改用簡化版的振盪器引擎聲。
 *
 * 誠實說明：遊戲裡沒有任何真實超跑的授權錄音，這個聲音是參考 V12 引擎的公開資料設計的合成音。
 */
export class V12Engine {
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
    this._buffers = makeOneShots(ctx);
    this.shots = ctx.createGain();
    this.shots.gain.value = 1;
    this.shots.connect(this.audio.master);
    try {
      if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') throw new Error('這個瀏覽器（或不是 https / localhost）不支援 AudioWorklet');
      await ctx.audioWorklet.addModule(workletUrl);
      const node = new AudioWorkletNode(ctx, 'v12-engine', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      this.node = node;
      this.params = {};
      for (const name of ['rpm', 'throttle', 'load', 'cut', 'firing', 'starter', 'pops', 'valve']) this.params[name] = node.parameters.get(name);
      this._buildMix(ctx, node);
      this.status = 'worklet';
    } catch (error) {
      console.warn('V12 引擎聲：改用簡化版', error);
      try {
        this._buildFallback(ctx);
        this.status = 'fallback';
      } catch (error2) {
        console.warn('V12 引擎聲無法啟動', error2);
        this.status = 'failed';
      }
    }
  }

  get ready() {
    return this.status === 'worklet' || this.status === 'fallback';
  }

  /** 排氣、進氣兩路 → 車內／車外的比例 → 殘響 → 輸出 */
  _buildMix(ctx, node) {
    const split = ctx.createChannelSplitter(2);
    node.connect(split);
    // 排氣：車內聽起來比較悶（高頻被車身擋掉），車外比較亮
    this.exhaustLp = ctx.createBiquadFilter();
    this.exhaustLp.type = 'lowpass';
    this.exhaustLp.frequency.value = 3200;
    this.exhaustLp.Q.value = 0.6;
    this.exhaust = ctx.createGain();
    split.connect(this.exhaustLp, 0);
    this.exhaustLp.connect(this.exhaust);
    // 進氣與機械聲：引擎就在座椅後面，車內聽得很清楚；車廂共鳴讓低頻更厚
    this.cabinBoom = ctx.createBiquadFilter();
    this.cabinBoom.type = 'peaking';
    this.cabinBoom.frequency.value = 125;
    this.cabinBoom.Q.value = 1.1;
    this.cabinBoom.gain.value = 4;
    this.intake = ctx.createGain();
    split.connect(this.cabinBoom, 1);
    this.cabinBoom.connect(this.intake);
    const mix = ctx.createGain();
    this.exhaust.connect(mix);
    this.intake.connect(mix);
    mix.connect(this.out);
    // 環境殘響：街道、建築物的回音（排氣聲送比較多）
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = streetImpulse(ctx, 1.5);
    this.reverbSend = ctx.createGain();
    this.reverbSend.gain.value = 0.1;
    this.exhaust.connect(this.reverbSend);
    this.reverbSend.connect(this.reverb);
    this.reverb.connect(this.out);
  }

  /** 簡化版：三個振盪器（點火頻率、兩倍、一半）＋濾波與失真 */
  _buildFallback(ctx) {
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * 2.2) / Math.tanh(2.2);
    }
    shaper.curve = curve;
    this.fallbackLp = ctx.createBiquadFilter();
    this.fallbackLp.type = 'lowpass';
    this.fallbackLp.Q.value = 1.4;
    shaper.connect(this.fallbackLp).connect(this.out);
    this.fallback = [
      { type: 'sawtooth', ratio: 1, gain: 0.32 },
      { type: 'sawtooth', ratio: 2, gain: 0.12 },
      { type: 'square', ratio: 0.5, gain: 0.08 },
    ].map(({ type, ratio, gain }) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = 100 * ratio;
      const g = ctx.createGain();
      g.gain.value = gain;
      osc.connect(g).connect(shaper);
      osc.start();
      return { osc, ratio };
    });
  }

  /**
   * 每格畫面。s：
   *   audible   要不要出聲（玩家在這台車上，或引擎還在熄火中）
   *   rpm, throttle, load, cut, firing（0 只轉不點火）, starter（啟動馬達）, pops, valve（排氣閥門）
   *   interior  是否在車內（第一人稱）；volume 整體音量（距離衰減）；reverb 環境回音的多寡
   */
  update(dt, s) {
    if (!this.ready) return;
    const ctx = this.audio.ctx;
    const t = ctx.currentTime;
    this.rpm = s.rpm;
    this.interior += ((s.interior ? 1 : 0) - this.interior) * Math.min(1, dt * 4);
    const inside = this.interior;
    const volume = s.audible ? (s.volume ?? 1) * (this.audio.engineVolume ?? 1) : 0; // [設定] 引擎聲音量
    this.out.gain.setTargetAtTime(volume * 0.95, t, s.audible ? 0.05 : 0.4);
    if (this.status === 'worklet') {
      const p = this.params;
      p.rpm.setTargetAtTime(Math.max(0, s.rpm), t, 0.01);
      p.throttle.setTargetAtTime(s.throttle, t, 0.025);
      p.load.setTargetAtTime(s.load, t, 0.03);
      p.cut.setValueAtTime(s.cut ? 1 : 0, t);
      p.firing.setTargetAtTime(s.firing, t, 0.015);
      p.starter.setTargetAtTime(s.starter, t, 0.04);
      p.pops.setValueAtTime(s.pops, t);
      p.valve.setTargetAtTime(s.valve, t, 0.25);
      this.exhaust.gain.setTargetAtTime(1.0 - 0.38 * inside, t, 0.05);
      this.exhaustLp.frequency.setTargetAtTime(12000 - 8600 * inside, t, 0.05);
      this.intake.gain.setTargetAtTime(0.38 + 0.7 * inside, t, 0.05);
      this.cabinBoom.gain.setTargetAtTime(4 * inside, t, 0.1);
      this.reverbSend.gain.setTargetAtTime((0.2 - 0.14 * inside) * (s.reverb ?? 1), t, 0.2);
    } else {
      const f = Math.max(1, s.rpm / 10) * (s.firing > 0.5 ? 1 : 0.5);
      for (const { osc, ratio } of this.fallback) osc.frequency.setTargetAtTime(f * ratio, t, 0.03);
      this.fallbackLp.frequency.setTargetAtTime(500 + s.rpm * 0.5 + s.throttle * 1500 - inside * 300, t, 0.05);
      const level = s.rpm < 50 ? 0 : (0.25 + 0.75 * s.throttle) * (s.cut ? 0.35 : 1) * (s.firing > 0.5 ? 1 : 0.4);
      this.out.gain.setTargetAtTime(volume * level * 0.5, t, 0.04);
    }
  }

  /** 傳動系統的事件 → 一次性的聲音 */
  event(e) {
    if (!this.ready) return;
    switch (e.type) {
      case 'shift':
        // 單離合器變速箱換檔斷油的那一下：排氣管「啪」一聲（運動、賽道模式比較大聲）
        if (e.crack > 0.05) this.pop(0.6 + e.crack * 1.4, true);
        this.play('clunk', 0.05 + (e.up ? 0.04 : 0.02));
        break;
      case 'catch':
        this.node?.port.postMessage({ type: 'catch' });
        break;
      case 'engage':
        this.play('clunk', 0.22);
        break;
      case 'select':
        this.play('click', 0.12);
        break;
      case 'stopped':
        this.play('thunk', 0.32);
        break;
      case 'denied':
        this.play('beep', 0.14);
        break;
      default:
        break;
    }
  }

  /** 排氣管放炮（strength 0～2，long：換檔時比較長的爆裂聲） */
  pop(strength, long = false) {
    if (this.status === 'worklet') this.node.port.postMessage({ type: 'pop', strength, long });
  }

  /** 一次性的小聲音：click 按鈕、tick/tock 方向燈繼電器、clunk 入檔、thunk 熄火、beep 提示 */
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
    } catch {
      // 已經斷開了
    }
    this.node = null;
    this.status = 'idle';
  }
}

// ---------------------------------------------------------------------------

/** 街道的殘響：前面幾個建築物的反射，後面是逐漸變暗的尾音（立體聲） */
function streetImpulse(ctx, seconds) {
  const sr = ctx.sampleRate;
  const length = Math.floor(sr * seconds);
  const buffer = ctx.createBuffer(2, length, sr);
  let seed = 1234567;
  const rand = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 4294967296;
  };
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / sr;
      // 越後面的回音高頻越少（空氣吸收、建築物表面）
      const cutoff = 0.5 * Math.exp(-t * 2.2) + 0.04;
      lp += ((rand() * 2 - 1) - lp) * cutoff;
      data[i] = lp * Math.exp(-t * 4.6) * (t < 0.008 ? t / 0.008 : 1) * 0.5;
    }
    // 早期反射：左右兩邊的建築物、地面
    const taps = ch === 0 ? [[0.011, 0.55], [0.023, 0.35], [0.037, 0.3], [0.061, 0.2]] : [[0.014, 0.5], [0.019, 0.38], [0.043, 0.28], [0.071, 0.18]];
    for (const [time, gain] of taps) {
      const i = Math.floor(time * sr);
      for (let k = 0; k < 24; k++) data[i + k] += gain * Math.exp(-k / 6) * (k % 2 ? -0.6 : 1);
    }
  }
  return buffer;
}

/** 一次性的小聲音（全部用程式產生） */
function makeOneShots(ctx) {
  const sr = ctx.sampleRate;
  const make = (seconds, fn) => {
    const buffer = ctx.createBuffer(1, Math.floor(sr * seconds), sr);
    const data = buffer.getChannelData(0);
    let seed = 99;
    const rand = () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 4294967296;
    };
    let state = 0;
    for (let i = 0; i < data.length; i++) {
      const t = i / sr;
      const out = fn(t, rand() * 2 - 1, state);
      state = out[1];
      data[i] = out[0];
    }
    return buffer;
  };
  return {
    // 按鈕：很短的高頻喀
    click: make(0.02, (t, n, prev) => {
      const v = n * Math.exp(-t / 0.0009);
      return [v - prev * 0.7, v];
    }),
    // 方向燈繼電器：喀、噠（兩種音色）
    tick: make(0.03, (t, n) => [(Math.sin(t * 2 * Math.PI * 3100) * 0.7 + n * 0.5) * Math.exp(-t / 0.0028), 0]),
    tock: make(0.03, (t, n) => [(Math.sin(t * 2 * Math.PI * 1900) * 0.7 + n * 0.4) * Math.exp(-t / 0.0032), 0]),
    // 入檔：低沉的「喀咚」
    clunk: make(0.16, (t, n, lp) => {
      const low = lp + (n - lp) * 0.04;
      return [Math.sin(t * 2 * Math.PI * 62) * Math.exp(-t / 0.035) * 0.8 + low * Math.exp(-t / 0.018) * 2.2, low];
    }),
    // 熄火：引擎停下來時車身晃一下
    thunk: make(0.3, (t, n, lp) => {
      const low = lp + (n - lp) * 0.02;
      return [Math.sin(t * 2 * Math.PI * 41) * Math.exp(-t / 0.07) * 0.9 + low * Math.exp(-t / 0.05) * 2, low];
    }),
    // 提示音（不能換檔時）
    beep: make(0.12, (t) => [Math.sin(t * 2 * Math.PI * 880) * Math.min(1, t / 0.004) * Math.exp(-t / 0.05) * 0.6, 0]),
  };
}
