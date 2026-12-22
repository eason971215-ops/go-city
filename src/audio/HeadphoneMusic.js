/**
 * [我的東西] 戴上無線耳機時放的音樂：程式即時做出來的慢節奏音樂（和弦、低音、鼓、隨機的旋律），
 * 不用音檔，也沒有用到任何現成的歌。
 */
const BPM = 78;
const BEAT = 60 / BPM;
const LOOK_AHEAD = 0.25; // 先排好幾秒內的音
// 和弦（MIDI 音高），四小節一輪；每隔幾輪換一組
const PROGRESSIONS = [
  [[57, 60, 64, 67], [53, 57, 60, 64], [48, 55, 60, 64], [55, 59, 62, 65]],
  [[50, 57, 60, 65], [55, 59, 62, 65], [48, 55, 59, 64], [57, 60, 64, 67]],
  [[52, 59, 62, 67], [57, 60, 64, 67], [50, 57, 60, 65], [55, 59, 62, 69]],
];
const SCALE = [72, 74, 76, 79, 81, 84]; // 旋律：五聲音階
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

export class HeadphoneMusic {
  constructor(audio) {
    this.audio = audio;
    this.playing = false;
    this.out = null;
    this._step = 0;
    this._next = 0;
    this._note = 2;
  }

  setPlaying(on) {
    this.playing = on;
  }

  _build() {
    const { ctx, master } = this.audio;
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    const warm = ctx.createBiquadFilter();
    warm.type = 'lowpass';
    warm.frequency.value = 3400;
    warm.connect(this.out);
    this.out.connect(master);
    this.bus = warm;
  }

  update(dt, active) {
    const { audio } = this;
    if (!audio?.ready || (!this.playing && !this.out)) return;
    if (!this.out) this._build();
    const { ctx } = audio;
    const on = this.playing && active;
    this.out.gain.setTargetAtTime(on ? 0.32 : 0, ctx.currentTime, 0.25);
    if (!on) {
      this._next = 0;
      return;
    }
    if (this._next < ctx.currentTime) this._next = ctx.currentTime + 0.05;
    while (this._next < ctx.currentTime + LOOK_AHEAD) {
      this._schedule(this._step, this._next);
      this._step++;
      this._next += BEAT / 2;
    }
  }

  /** 每半拍一步；一小節 8 步 */
  _schedule(step, t) {
    const bar = Math.floor(step / 8);
    const k = step % 8;
    const chord = PROGRESSIONS[Math.floor(bar / 8) % PROGRESSIONS.length][bar % 4];
    const swing = k % 2 ? BEAT * 0.06 : 0;
    if (k === 0) for (const note of chord) this._tone(hz(note), t, BEAT * 3.8, 0.055, 'triangle', 0.08);
    if (k === 0 || k === 5) this._tone(hz(chord[0] - 12), t, BEAT * 1.2, 0.17, 'sine', 0.02);
    if (k === 0 || k === 4 || (k === 7 && bar % 2)) this._kick(t);
    if (k === 2 || k === 6) this._noise(t, 0.14, 0.12, 1700);
    this._noise(t + swing, 0.035, k % 2 ? 0.028 : 0.045, 7500);
    if (Math.random() < (k % 2 ? 0.3 : 0.45)) {
      this._note = Math.max(0, Math.min(SCALE.length - 1, this._note + Math.round((Math.random() - 0.5) * 3)));
      this._tone(hz(SCALE[this._note]), t + swing, BEAT * 0.9, 0.05, 'sine', 0.01);
    }
  }

  _tone(frequency, t, length, volume, type, attack) {
    const { ctx } = this.audio;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.value = frequency;
    osc.detune.value = (Math.random() - 0.5) * 9;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(volume, t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + length);
    osc.connect(gain).connect(this.bus);
    osc.start(t);
    osc.stop(t + length + 0.05);
  }

  _kick(t) {
    const { ctx } = this.audio;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.setValueAtTime(115, t);
    osc.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    gain.gain.setValueAtTime(0.4, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    osc.connect(gain).connect(this.bus);
    osc.start(t);
    osc.stop(t + 0.26);
  }

  _noise(t, length, volume, frequency) {
    const { ctx, noise } = this.audio;
    if (!noise) return;
    const source = ctx.createBufferSource();
    source.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = frequency;
    filter.Q.value = 0.8;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + length);
    source.connect(filter).connect(gain).connect(this.bus);
    source.start(t, Math.random());
    source.stop(t + length + 0.02);
  }
}
