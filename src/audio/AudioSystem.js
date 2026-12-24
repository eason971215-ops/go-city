import { clamp, lerp } from '../utils/math.js';
import { engineState } from '../vehicles/engine.js';

const MUTE_KEY = 'gocity.muted';
const NOTES = { C4: 261.6, Ds4: 311.1, G4: 392, C5: 523.3, E5: 659.3, G5: 784, A5: 880, C6: 1046.5, E6: 1318.5 };

/**
 * 遊戲音效：全部用瀏覽器的 Web Audio 即時合成（不需要下載任何音效檔）。
 * - 持續的聲音：引擎、輪胎打滑、雨聲、風聲、城市環境聲、附近車流
 * - 一次性的聲音：撞擊、雷聲、喇叭、上下車、任務提示音
 * 瀏覽器規定要等玩家點擊後才能發出聲音，所以在按下「開始」時才啟動。
 */
export class AudioSystem {
  constructor() {
    this.ctx = null;
    this.muted = loadMuted();
    this.ready = false;
    this._levels = {};
    this._engine = {};
    this.engineOverride = false; // 玩家開的車有自己的引擎聲（V12 超跑）時，這裡的一般引擎聲關掉
    // [設定] 設定選單調的音量（0～1）：總音量、引擎聲（V12、V8 油電超跑也會讀）、環境音
    this.masterVolume = 1;
    this.engineVolume = 1;
    this.ambientVolume = 1;
  }

  /** 在玩家點擊時呼叫（瀏覽器規定的「使用者手勢」），建立並啟動音效 */
  unlock() {
    try {
      if (!this.ctx) this._build();
      if (this.ctx.state === 'suspended') this.ctx.resume();
    } catch (error) {
      console.warn('無法啟動音效', error);
    }
  }

  toggleMute() {
    this.muted = !this.muted;
    saveMuted(this.muted);
    return this.muted;
  }

  /** 分頁切到背景時暫停聲音 */
  setSuspended(suspended) {
    if (!this.ctx) return;
    if (suspended) this.ctx.suspend();
    else this.ctx.resume();
  }

  // ---------- 建立聲音的線路 ----------

  _build() {
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.ratio.value = 4;
    this.master.connect(compressor).connect(ctx.destination);

    // 共用的白噪音（雨、風、輪胎、撞擊都從這裡做出來）
    const length = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;

    // 引擎：兩個鋸齒波 + 一個低音正弦波，經過柔和失真和低通濾波
    this.engine = this._gain(0);
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 600;
    this.engineFilter.Q.value = 2;
    const shaper = ctx.createWaveShaper();
    shaper.curve = softClip();
    shaper.connect(this.engineFilter).connect(this.engine);
    this.engineOscillators = [
      { type: 'sawtooth', ratio: 1, gain: 0.5 },
      { type: 'sawtooth', ratio: 2.006, gain: 0.22 },
      { type: 'sine', ratio: 0.5, gain: 0.8 },
    ].map(({ type, ratio, gain }) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = 40 * ratio;
      const g = ctx.createGain();
      g.gain.value = gain;
      osc.connect(g).connect(shaper);
      osc.start();
      return { osc, ratio };
    });

    // 持續的噪音聲：輪胎打滑、雨、風、城市環境、附近車流
    this.skid = this._noiseLayer('bandpass', 1300, 1.4);
    this.rain = this._noiseLayer('highpass', 500, 0.3, { lowpass: 7000 });
    this.wind = this._noiseLayer('lowpass', 380, 0.8);
    this.city = this._noiseLayer('lowpass', 420, 0.6);
    this.traffic = this._noiseLayer('lowpass', 180, 1.2);

    // 喇叭：兩個方波（和弦）
    this.horn = this._gain(0);
    const hornFilter = ctx.createBiquadFilter();
    hornFilter.type = 'lowpass';
    hornFilter.frequency.value = 2200;
    hornFilter.connect(this.horn);
    for (const frequency of [415, 523]) {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.value = frequency;
      osc.connect(hornFilter);
      osc.start();
    }
    this.ready = true;
  }

  _gain(value) {
    const g = this.ctx.createGain();
    g.gain.value = value;
    g.connect(this.master);
    return g;
  }

  _noiseLayer(type, frequency, q, { lowpass } = {}) {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    source.loopStart = Math.random();
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const gain = this._gain(0);
    let node = source.connect(filter);
    if (lowpass) {
      const second = ctx.createBiquadFilter();
      second.type = 'lowpass';
      second.frequency.value = lowpass;
      node = node.connect(second);
    }
    node.connect(gain);
    source.start(0, Math.random() * 1.5);
    return { gain, filter };
  }

  /** 平滑地調整音量（避免喀喀聲） */
  _set(param, value, time = 0.08) {
    param.setTargetAtTime(value, this.ctx.currentTime, time);
  }

  // ---------- 每格畫面更新 ----------

  /**
   * state：playing 遊戲進行中、driving 開車中、speed 車速（公尺／秒）、throttle 油門 0～1、
   * skid 側滑速度、horn 按喇叭、rain 雨量、wind 風速、night 晚上程度、traffic 附近行駛中的車數
   */
  update(dt, state) {
    if (!this.ready) return;
    const t = this.ctx.currentTime;
    this._set(this.master.gain, this.muted ? 0 : (state.playing ? 0.9 : 0.3) * this.masterVolume, 0.15); // [設定] 總音量

    // 引擎轉速：依車速判斷在第幾檔，同一檔裡速度越快轉速越高（和儀表板的轉速表用同一個算法）
    const speed = Math.abs(state.speed);
    const rpm = engineState(state.speed, state.throttle, state.driving, this._engine).load;
    const frequency = (32 + rpm * 150) * (state.pitch ?? 1);
    for (const { osc, ratio } of this.engineOscillators) osc.frequency.setTargetAtTime(frequency * ratio, t, 0.05);
    this._set(this.engineFilter.frequency, 300 + rpm * 1400 + state.throttle * 900, 0.08);
    const generic = state.driving && !this.engineOverride;
    this._set(this.engine.gain, generic ? (0.07 + state.throttle * 0.1 + rpm * 0.05) * this.engineVolume : 0, generic ? 0.1 : 0.3); // [設定] 引擎聲音量

    const skid = state.driving && speed > 3 ? clamp((Math.abs(state.skid) - 2.2) / 5, 0, 1) : 0;
    this._set(this.skid.gain.gain, skid * 0.32, 0.05);
    this._set(this.horn.gain, state.driving && state.horn ? 0.12 : 0, 0.02);

    const ambient = this.ambientVolume; // [設定] 環境音音量（雨、風、城市、車流）
    this._set(this.rain.gain.gain, state.rain * 0.38 * ambient, 0.4);
    const wind = clamp(state.wind / 7, 0, 1) * 0.16 + (state.driving ? clamp(speed / 45, 0, 1) * 0.12 : 0);
    this._set(this.wind.gain.gain, wind * ambient, 0.3);
    this._set(this.wind.filter.frequency, 250 + wind * 900, 0.3);
    this._set(this.city.gain.gain, lerp(0.13, 0.06, state.night) * ambient, 0.5);
    this._set(this.traffic.gain.gain, clamp(state.traffic / 6, 0, 1) * 0.12 * ambient, 0.4);
  }

  // ---------- 一次性的聲音 ----------

  /** 撞擊：strength 是撞擊速度（公尺／秒），distance 是離玩家多遠 */
  crash(strength, distance = 0) {
    if (!this.ready || this.muted) return;
    const volume = clamp(strength / 12, 0.1, 1) * clamp(1 - distance / 70, 0, 1);
    if (volume < 0.03) return;
    const t = this.ctx.currentTime;
    this._noiseBurst({ time: t, duration: 0.35, volume: volume * 0.9, type: 'lowpass', frequency: 900 + strength * 80 });
    this._tone({ time: t, frequency: 70, endFrequency: 38, duration: 0.25, volume: volume * 0.8, type: 'sine' });
    if (strength > 9) {
      // 撞很大力時有玻璃碎掉的聲音
      for (let i = 0; i < 5; i++) {
        this._tone({ time: t + 0.03 + Math.random() * 0.15, frequency: 2800 + Math.random() * 3000, duration: 0.12, volume: volume * 0.12, type: 'triangle' });
      }
    }
  }

  /** 雷聲：閃電之後過一下才聽到（越遠越慢、越悶） */
  thunder() {
    if (!this.ready || this.muted) return;
    const distance = Math.random();
    const t = this.ctx.currentTime + 0.3 + distance * 2.2;
    if (distance < 0.35) this._noiseBurst({ time: t, duration: 0.5, volume: 0.5, type: 'highpass', frequency: 1200 }); // 近的雷有「啪」的聲音
    this._noiseBurst({ time: t, duration: 4.5, volume: 1 - distance * 0.5, type: 'lowpass', frequency: 260 - distance * 140, attack: 0.08 + distance * 0.4, endFrequency: 70 });
  }

  /**
   * [節日活動] 煙火爆炸聲：distance 公尺（越遠越小聲、越悶），size 0～1（大顆的比較響），delay 秒（聲音比光慢）
   */
  firework(distance, size = 0.6, delay = 0) {
    if (!this.ready || this.muted) return;
    const near = clamp(1 - distance / 2500, 0, 1);
    const volume = (0.12 + near * 0.6) * (0.5 + size * 0.5);
    const t = this.ctx.currentTime + Math.min(delay, 8);
    this._noiseBurst({ time: t, duration: 1.4 + (1 - near) * 1.2, volume, type: 'lowpass', frequency: 300 + near * 900, endFrequency: 60, attack: 0.004 + (1 - near) * 0.05 });
    this._tone({ time: t, frequency: 80, endFrequency: 35, duration: 0.5, volume: volume * 0.7, type: 'sine' });
    if (size > 0.5 && Math.random() < 0.5) {
      // 劈哩啪啦的碎響
      for (let i = 0; i < 8; i++) this._noiseBurst({ time: t + 0.4 + Math.random() * 1.2, duration: 0.05, volume: volume * 0.25, type: 'highpass', frequency: 2500 });
    }
  }

  /** 撞到行人的悶聲 */
  thud(distance = 0) {
    if (!this.ready || this.muted) return;
    const volume = clamp(1 - distance / 40, 0, 1) * 0.6;
    if (volume < 0.03) return;
    const t = this.ctx.currentTime;
    this._tone({ time: t, frequency: 110, endFrequency: 55, duration: 0.18, volume, type: 'sine' });
    this._noiseBurst({ time: t, duration: 0.12, volume: volume * 0.5, type: 'lowpass', frequency: 600 });
  }

  /** 腳步聲：run 0～1（跑步比較大聲），wet 地面濕的程度（會有水聲） */
  footstep(run, wet) {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    const volume = 0.1 + run * 0.12;
    this._noiseBurst({ time: t, duration: 0.07, volume, type: 'bandpass', frequency: 380 + Math.random() * 260 });
    if (wet > 0.2) this._noiseBurst({ time: t + 0.01, duration: 0.09, volume: volume * wet * 0.7, type: 'highpass', frequency: 2500 });
  }

  /** [游泳] 掉進水裡的水花聲（strength 0～1.5） */
  splash(strength = 1) {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    const volume = 0.14 + strength * 0.22;
    this._noiseBurst({ time: t, duration: 0.5 + strength * 0.4, volume, type: 'bandpass', frequency: 1500, endFrequency: 420, attack: 0.015 });
    this._noiseBurst({ time: t + 0.06, duration: 0.7 + strength * 0.4, volume: volume * 0.45, type: 'highpass', frequency: 3200, attack: 0.08 });
    this._tone({ time: t, frequency: 150, endFrequency: 55, duration: 0.25, volume: volume * 0.8, type: 'sine' });
  }

  /** [游泳] 划水、涉水的聲音 */
  paddle(strong = 0) {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    const f = 650 + Math.random() * 350;
    this._noiseBurst({ time: t, duration: 0.38, volume: 0.07 + strong * 0.06, type: 'bandpass', frequency: f, endFrequency: f * 0.5, attack: 0.09 });
  }

  /** 上下車的關門聲 */
  door() {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    this._tone({ time: t, frequency: 90, endFrequency: 60, duration: 0.12, volume: 0.45, type: 'sine' });
    this._noiseBurst({ time: t, duration: 0.08, volume: 0.25, type: 'bandpass', frequency: 700 });
  }

  /** 任務提示音：start 開始、checkpoint 檢查點、success 成功、fail 失敗 */
  chime(kind) {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    const play = (notes, step, type = 'triangle', volume = 0.22, duration = 0.28) =>
      notes.forEach((note, i) => this._tone({ time: t + i * step, frequency: NOTES[note], duration, volume, type }));
    if (kind === 'start') play(['E5', 'A5'], 0.12);
    else if (kind === 'checkpoint') play(['A5', 'E6'], 0.06, 'sine', 0.25, 0.22);
    else if (kind === 'success') play(['C5', 'E5', 'G5', 'C6'], 0.1, 'triangle', 0.24, 0.4);
    else if (kind === 'fail') play(['G4', 'Ds4', 'C4'], 0.18, 'square', 0.07, 0.35);
    else if (kind === 'toggle') play(['G5'], 0, 'sine', 0.15, 0.12);
  }

  /** [傳送陣] 傳送的聲音：cast 越來越高的共鳴、warp 呼嘯而過、arrive 清脆的和弦 */
  teleport(stage) {
    if (!this.ready || this.muted) return;
    const t = this.ctx.currentTime;
    if (stage === 'cast') {
      this._tone({ time: t, frequency: 110, endFrequency: 660, duration: 1.7, volume: 0.16, type: 'sine' });
      this._tone({ time: t, frequency: 165, endFrequency: 990, duration: 1.7, volume: 0.08, type: 'triangle' });
      for (let i = 0; i < 8; i++) this._tone({ time: t + 0.15 + i * 0.18, frequency: 660 * 2 ** ((i * 2) / 12), duration: 0.3, volume: 0.07, type: 'sine' });
    } else if (stage === 'warp') {
      this._noiseBurst({ time: t, duration: 1.1, volume: 0.32, type: 'bandpass', frequency: 300, endFrequency: 3200, attack: 0.25 });
      this._tone({ time: t, frequency: 900, endFrequency: 120, duration: 0.9, volume: 0.13, type: 'sine' });
    } else if (stage === 'arrive') {
      this._tone({ time: t, frequency: 130, endFrequency: 55, duration: 0.5, volume: 0.28, type: 'sine' });
      [523, 784, 1047, 1568].forEach((frequency, i) => this._tone({ time: t + i * 0.07, frequency, duration: 0.9, volume: 0.12, type: 'sine' }));
    }
  }

  _tone({ time, frequency, endFrequency, duration, volume, type }) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, time);
    if (endFrequency) osc.frequency.exponentialRampToValueAtTime(endFrequency, time + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(volume, time + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);
    osc.connect(gain).connect(this.master);
    osc.start(time);
    osc.stop(time + duration + 0.05);
  }

  _noiseBurst({ time, duration, volume, type, frequency, endFrequency, attack = 0.005 }) {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(frequency, time);
    if (endFrequency) filter.frequency.exponentialRampToValueAtTime(endFrequency, time + duration);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(Math.max(volume, 0.0002), time + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);
    source.connect(filter).connect(gain).connect(this.master);
    source.start(time, Math.random() * 1.5);
    source.stop(time + duration + 0.05);
  }
}

/** 柔和的失真曲線：讓引擎聲比較有顆粒感 */
function softClip() {
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * 2.2);
  }
  return curve;
}

function loadMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

function saveMuted(muted) {
  try {
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    // 不能儲存就算了
  }
}
