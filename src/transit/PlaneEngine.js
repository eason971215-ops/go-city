/**
 * [飛機] 自己開飛機時的噴射引擎聲（用 Web Audio 即時合成，不用音檔）。
 *
 * 四層聲音：
 * - 低頻轟隆聲（雜訊 → 低通）
 * - 噴射氣流的呼嘯（雜訊 → 帶通，轉速越高頻率越高）
 * - 渦輪的尖銳嗡嗡聲（兩個鋸齒波 → 帶通，跟著轉速升高）
 * - 風切聲（速度越快越大）
 * 引擎轉速（spool）不會馬上跟上油門：噴射引擎要幾秒才轉得起來。
 * 駕駛艙視角聲音比較悶（低通），機外視角比較亮。
 */
const IDLE = 0.18; // 怠速的轉速（0～1）
const SPOOL_UP = 0.55; // 轉速追上油門的快慢（每秒）
const SPOOL_DOWN = 0.35; // 油門收掉後轉速掉下來的快慢

export class PlaneEngine {
  constructor(audio) {
    this.audio = audio;
    this.nodes = null;
    this.spool = 0; // 現在的轉速（0 = 熄火）
    this.running = false;
  }

  /** 上飛機：引擎從熄火慢慢轉到怠速 */
  start() {
    this.running = true;
    this.spool = 0;
  }

  /** 下飛機、墜毀：聲音關掉 */
  stop() {
    this.running = false;
    if (!this.nodes) return;
    const t = this.audio.ctx.currentTime;
    this.nodes.out.gain.setTargetAtTime(0, t, 0.25);
  }

  _build() {
    const audio = this.audio;
    const ctx = audio.ctx;
    const out = ctx.createGain();
    out.gain.value = 0;
    const tone = ctx.createBiquadFilter(); // 駕駛艙裡聽起來比較悶
    tone.type = 'lowpass';
    tone.frequency.value = 6000;
    tone.connect(out);
    out.connect(audio.master);

    const noise = (type, frequency, q) => {
      const source = ctx.createBufferSource();
      source.buffer = audio.noise;
      source.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = frequency;
      filter.Q.value = q;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      source.connect(filter).connect(gain).connect(tone);
      source.start(0, Math.random() * 1.5);
      return { filter, gain };
    };
    const rumble = noise('lowpass', 160, 0.7);
    const roar = noise('bandpass', 600, 0.7);
    const wind = noise('highpass', 1400, 0.5);

    // 渦輪的嗡嗡聲：兩個頻率差一點點的鋸齒波（聽起來會有一點拍頻，比較像真的）
    const whineFilter = ctx.createBiquadFilter();
    whineFilter.type = 'bandpass';
    whineFilter.Q.value = 3;
    const whineGain = ctx.createGain();
    whineGain.gain.value = 0;
    whineFilter.connect(whineGain).connect(tone);
    const oscillators = [1, 1.013].map((ratio) => {
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 900 * ratio;
      osc.connect(whineFilter);
      osc.start();
      return { osc, ratio };
    });

    this.nodes = { out, tone, rumble, roar, wind, whineFilter, whineGain, oscillators };
  }

  /** 每格畫面：throttle 油門 0～1、speed 速度（m/s）、cockpit 是不是駕駛艙視角 */
  update(dt, { throttle, speed, cockpit, power = 1 }) {
    const audio = this.audio;
    if (!audio?.ready || !audio.noise) return;
    if (!this.nodes) this._build();
    if (!this.running) return;

    const target = (IDLE + (1 - IDLE) * throttle) * power; // [飛機啟動] power：引擎轉起來了多少（0 = 熄火，只剩風聲）
    const rate = target > this.spool ? SPOOL_UP : SPOOL_DOWN;
    this.spool += (target - this.spool) * Math.min(1, dt * rate * (this.spool < IDLE ? 2.5 : 1));
    const s = this.spool;
    const air = Math.min(1, speed / 110);

    const n = this.nodes;
    const t = audio.ctx.currentTime;
    const set = (param, value, time = 0.08) => param.setTargetAtTime(value, t, time);
    set(n.out.gain, 0.6 * (audio.engineVolume ?? 1), 0.2); // [設定] 引擎聲音量
    set(n.tone.frequency, cockpit ? 1800 : 9000, 0.15);
    set(n.rumble.gain.gain, 0.35 * s + 0.1 * air);
    set(n.rumble.filter.frequency, 110 + 120 * s);
    set(n.roar.gain.gain, 0.04 + 0.5 * s * s);
    set(n.roar.filter.frequency, 420 + 1100 * s);
    set(n.whineGain.gain, (0.012 + 0.05 * s) * (s > 0.02 ? 1 : 0));
    const whine = 700 + 2900 * s;
    set(n.whineFilter.frequency, whine);
    for (const { osc, ratio } of n.oscillators) set(osc.frequency, whine * ratio);
    set(n.wind.gain.gain, 0.22 * air * air);
  }
}
