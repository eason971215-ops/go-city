import { Vector2 } from 'three';
import { approach, damp, lerp, smoothstep } from '../utils/math.js';
import { createRandom, pickWeighted } from '../utils/random.js';
import { surface } from '../vehicles/Vehicle.js';
import { Rain } from './Rain.js';
import { estimateTemperature, taipeiNow } from './LiveWeather.js'; // [即時天氣]

/**
 * 天氣種類：overcast 雲量（0 晴朗～1 整片烏雲）、rain 雨量、wind 風速（公尺／秒）、
 * duration 持續多久（現實秒數）、next 之後可能變成什麼（權重）
 */
const STATES = {
  clear: { label: '晴天', overcast: 0, rain: 0, wind: 1, duration: [300, 540], next: [['cloudy', 1]] },
  cloudy: { label: '陰天', overcast: 0.85, rain: 0, wind: 2, duration: [150, 300], next: [['rain', 0.55], ['clear', 0.45]] },
  rain: { label: '下雨', overcast: 1, rain: 0.55, wind: 2.5, duration: [150, 300], next: [['cloudy', 0.7], ['storm', 0.3]] },
  storm: { label: '暴風雨', overcast: 1, rain: 1, wind: 6, duration: [90, 180], next: [['rain', 1]] },
};
const ORDER = ['clear', 'cloudy', 'rain', 'storm']; // 按 R 切換的順序

const OVERCAST_RATE = 1 / 30; // 雲慢慢變多或散去（每秒變化量）
const RAIN_RATE = 1 / 20;
const QUICK = 8; // 玩家按 R 切換時，變化快幾倍
const WET_RATE = 1 / 15; // 下雨後地面多快變濕
const DRY_RATE = 1 / 90; // 雨停後地面多快變乾

/**
 * 天氣：晴天 → 陰天 → 下雨 → 暴風雨，會隨時間自動變化（也可以按 R 切換）。
 * - 雲多了天色變暗、霧變濃（由日夜系統計算）
 * - 下雨：雨絲、路面變濕（變暗、會反光）、車子比較會打滑、AI 司機開慢一點
 * - 暴風雨：雨更大、風更強，還會打雷閃電
 */
export class Weather {
  constructor({ scene, container, wetSurfaces, traffic, config, seed }) {
    this.rand = createRandom(seed);
    this.traffic = traffic;
    this.state = STATES[config.start] ? config.start : 'clear';
    this.timer = this.rand.range(...STATES[this.state].duration);
    this.overcast = STATES[this.state].overcast;
    this.rain = STATES[this.state].rain;
    this.wetness = this.rain > 0 ? 1 : 0;
    this.windSpeed = STATES[this.state].wind;
    this.flash = 0; // 閃電亮度 0～1
    this.strikes = 0;
    this._quick = false;
    this._windAngle = this.rand.range(0, Math.PI * 2);
    this._wind = new Vector2();
    this._strikeTime = Infinity;
    this._nextStrike = this.rand.range(4, 10);
    this._appliedWetness = -1;
    this._live = null; // [即時天氣] 跟著台北現在的天氣時，這是目標（雲量、雨量、風、說明、氣溫）

    this.surfaces = wetSurfaces.map((s) => ({
      ...s,
      dryRoughness: s.material.roughness,
      dryColor: s.material.color.clone(),
    }));
    this.rainView = new Rain(scene);

    // 閃電：整個畫面閃一下白光
    this.flashElement = document.createElement('div');
    this.flashElement.className = 'lightning-flash';
    container.appendChild(this.flashElement);
  }

  get label() {
    return this._live ? this._live.label : STATES[this.state].label;
  }

  /** [即時天氣] 現在是不是跟著台北現在的天氣 */
  get isLive() {
    return this._live !== null;
  }

  /**
   * [即時天氣] 跟著台北現在的天氣（LiveWeather 的資料）：不再自己隨機變化。
   * instant：一開始就直接變成那樣（開始遊戲時），不然雲和雨慢慢變過去。
   */
  setLive(data, { instant = false } = {}) {
    this._live = { label: data.label, overcast: data.overcast, rain: data.rain, wind: data.wind, thunder: data.thunder, temperature: data.temperature };
    this.state = data.state;
    this._quick = !instant;
    if (instant) {
      this.overcast = data.overcast;
      this.rain = data.rain * smoothstep(0.6, 0.95, data.overcast);
      this.wetness = this.rain > 0.05 ? 1 : 0;
      this.windSpeed = data.wind;
    }
  }

  /** [即時天氣] 不再跟著台北的天氣：從現在的天氣開始照遊戲自己的方式變化 */
  clearLive() {
    if (!this._live) return;
    this._live = null;
    this.timer = this.rand.range(...STATES[this.state].duration);
  }

  /** [即時天氣] 氣溫（°C）：跟著台北天氣時是真的氣溫，不然看季節和時間估計 */
  temperature(hour) {
    if (this._live) return this._live.temperature;
    return estimateTemperature(hour, taipeiNow().month, this.rain);
  }

  /** 按 R：換成下一種天氣，而且變化得比較快 */
  next() {
    this._live = null; // [即時天氣] 自己換天氣就不再跟著台北的天氣
    const i = ORDER.indexOf(this.state);
    this._enter(ORDER[(i + 1) % ORDER.length], true);
    return this.label;
  }

  set(state, quick = true) {
    if (STATES[state]) this._enter(state, quick);
  }

  _enter(state, quick) {
    this.state = state;
    this.timer = this.rand.range(...STATES[state].duration);
    this._quick = quick;
    if (state === 'storm') this._nextStrike = this.rand.range(2, 6);
  }

  /** running：遊戲進行中（暫停時天氣不會改變，但雨還是會下） */
  update(dt, { camera, lights, running, covered = false }) {
    const target = this._live ?? STATES[this.state]; // [即時天氣] 跟著台北天氣時不會自己變
    if (running && !this._live) {
      this.timer -= dt;
      if (this.timer <= 0) this._enter(pickWeighted(this.rand, target.next), false);
    }

    // 雲和雨慢慢變化；要等雲夠厚了才開始下雨
    const speed = this._quick ? QUICK : 1;
    this.overcast = approach(this.overcast, target.overcast, OVERCAST_RATE * speed * dt);
    const rainTarget = target.rain * smoothstep(0.6, 0.95, this.overcast);
    this.rain = approach(this.rain, rainTarget, RAIN_RATE * speed * dt);
    if (this._quick && this.overcast === target.overcast && this.rain === rainTarget) this._quick = false;

    const wetTarget = this.rain > 0.05 ? 1 : 0;
    const wetRate = wetTarget > this.wetness ? WET_RATE : DRY_RATE;
    this.wetness = approach(this.wetness, wetTarget, wetRate * (this._quick ? 4 : 1) * dt);

    this.windSpeed = damp(this.windSpeed, target.wind, 0.5, dt);
    this._windAngle += dt * 0.02;
    this._wind.set(Math.cos(this._windAngle), Math.sin(this._windAngle)).multiplyScalar(this.windSpeed);

    this._updateLightning(dt, running);
    this._applyWetness();

    this.rainView.update(dt, {
      camera,
      amount: covered ? 0 : this.rain, // [北台灣隧道] 鏡頭在隧道裡面
      wind: this._wind,
      brightness: lerp(1, 0.4, lights) + this.flash * 0.8,
    });
  }

  /** 閃電照亮城市：日夜系統算好光線之後再呼叫，把閃電的亮度加上去 */
  applyFlash(environment, renderer) {
    if (this.flash <= 0.001) return;
    environment.hemisphere.intensity += this.flash * 2.6;
    renderer.toneMappingExposure += this.flash * 0.25;
  }

  _updateLightning(dt, running) {
    const thunder = this._live ? this._live.thunder : true; // [即時天氣] 真的天氣只有雷雨才打雷（大雨不一定）
    if (running && thunder && this.rain > 0.75) {
      this._nextStrike -= dt;
      if (this._nextStrike <= 0) {
        this._strikeTime = 0;
        this._nextStrike = this.rand.range(5, 16);
        this.strikes++;
      }
    }
    // 閃兩下：第一下最亮，0.2 秒後再閃一下比較暗的
    const t = (this._strikeTime += dt);
    const first = Math.exp(-t * 14);
    const second = t > 0.2 ? 0.6 * Math.exp(-(t - 0.2) * 10) : 0;
    this.flash = Number.isFinite(t) ? Math.max(first, second) : 0;
    if (this.flash < 0.002) this.flash = 0;
    this.flashElement.style.opacity = (this.flash * 0.35).toFixed(3);
  }

  /** 濕的路面：變暗、變得比較光滑（會反射天空）；車子抓地力變差，AI 司機開慢一點 */
  _applyWetness() {
    const w = this.wetness;
    if (Math.abs(w - this._appliedWetness) < 0.002) return;
    this._appliedWetness = w;
    for (const s of this.surfaces) {
      s.material.roughness = lerp(s.dryRoughness, s.wetRoughness, w);
      s.material.color.copy(s.dryColor).multiplyScalar(lerp(1, s.wetShade, w));
    }
    surface.traction = 1 - 0.25 * w;
    if (this.traffic) this.traffic.speedFactor = 1 - 0.15 * w;
  }
}
