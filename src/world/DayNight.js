import {
  AdditiveBlending,
  BufferGeometry,
  CircleGeometry,
  Color,
  Float32BufferAttribute,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  Points,
  PointsMaterial,
  Vector3,
} from 'three';
import { clamp, lerp, smoothstep } from '../utils/math.js';
import { createRandom } from '../utils/random.js';
import { nightFill } from '../utils/nightFill.js';

const NIGHT_FILL = new Color(0.17, 0.18, 0.22); // 晚上人物補光的顏色（偏冷的月光色）

const SUNRISE = 6.0; // 日出時間
const SUNSET = 18.5; // 日落時間
const MAX_SUN_ELEVATION = 62; // 中午太陽最高的仰角（度）
const MOON_MIN_ELEVATION = 25; // 月光至少從這個仰角照下來（陰影才不會拉得太長）
const STAR_COUNT = 1400;
const SKY_RADIUS = 3200; // 星星和月亮畫在這個距離（比鏡頭最遠能看到的距離近）
const ENV_REFRESH_ANGLE = Math.cos(MathUtils.degToRad(3)); // 太陽移動超過 3 度才重做環境反射
const ENV_REFRESH_INTERVAL = 1.2; // 環境反射最快多久重做一次（秒）

/**
 * 一天中各個時間的光線（之間會平滑過渡）：
 * sun 主光源顏色與強度（晚上是月光）、sky/ground 環境光、fog 霧、exposure 曝光、env 環境反射、
 * lights 城市燈光（0 關～1 全開：窗戶、路燈、車燈）
 */
// [夜間道路] 晚上的環境光、曝光比以前高一點（路面和人行道的邊界看得出來，但還是晚上）
const NIGHT = { sun: '#a3b4ff', sunIntensity: 0.6, sky: '#4a5d8c', ground: '#2f2a24', hemi: 1.05, fog: '#111a2b', fogDensity: 0.0009, exposure: 0.8, env: 0.08, lights: 1 };
const KEYFRAMES = [
  { hour: 0, ...NIGHT },
  { hour: 4.9, ...NIGHT },
  { hour: 6.1, sun: '#ffb27a', sunIntensity: 1.8, sky: '#8fa3c9', ground: '#4b3e34', hemi: 0.38, fog: '#cf9f86', fogDensity: 0.0008, exposure: 0.66, env: 0.22, lights: 0.45 },
  { hour: 7.4, sun: '#ffe1bf', sunIntensity: 3.9, sky: '#c7daf4', ground: '#665848', hemi: 0.3, fog: '#c3cfdb', fogDensity: 0.0006, exposure: 0.6, env: 0.34, lights: 0 },
  { hour: 12, sun: '#fff3df', sunIntensity: 4.6, sky: '#d6e6ff', ground: '#6b5d4c', hemi: 0.3, fog: '#b4c8dc', fogDensity: 0.00055, exposure: 0.6, env: 0.38, lights: 0 },
  { hour: 16.6, sun: '#ffe7c6', sunIntensity: 4.2, sky: '#cfdcf3', ground: '#6a5a48', hemi: 0.3, fog: '#bac7d5', fogDensity: 0.00058, exposure: 0.6, env: 0.36, lights: 0 },
  { hour: 17.9, sun: '#ff9d5e', sunIntensity: 2.2, sky: '#9ba7c5', ground: '#5a4637', hemi: 0.33, fog: '#d59c7e', fogDensity: 0.0007, exposure: 0.64, env: 0.24, lights: 0.2 },
  { hour: 18.9, sun: '#a3b4ff', sunIntensity: 0.5, sky: '#4c5c86', ground: '#2d2822', hemi: 0.9, fog: '#28314a', fogDensity: 0.00085, exposure: 0.77, env: 0.09, lights: 0.92 }, // [夜間道路] 稍微亮一點
  { hour: 24, ...NIGHT },
].map((key) => ({ ...key, sun: new Color(key.sun), sky: new Color(key.sky), ground: new Color(key.ground), fog: new Color(key.fog) }));

const OVERCAST_FOG = new Color('#8f98a3'); // 陰天的霧是灰色
const OVERCAST_FOG_NIGHT = new Color('#1d222b');
const OVERCAST_SKY = new Color('#b3bac2'); // 陰天的環境光偏灰

/**
 * 日夜循環：遊戲時鐘、太陽和月亮的位置、天空與光線的顏色、星星，
 * 以及晚上城市的燈光（窗戶、路燈、車燈）亮多少。
 *
 * 天氣（Weather）會傳進 overcast（0 晴天～1 陰天），讓光線變暗、霧變濃、雲變多。
 */
export class DayNight {
  constructor({ scene, renderer, environment, windowMaterials, lampMaterial, config }) {
    this.scene = scene;
    this.renderer = renderer;
    this.environment = environment;
    this.windowMaterials = windowMaterials;
    this.lampMaterial = lampMaterial;
    this.config = config;
    this.hour = config.startHour;
    this.lights = 0; // 城市燈光 0～1
    this.overcast = 0; // 雲量 0～1（天氣系統傳進來）
    this.rain = 0; // 雨量 0～1

    this._current = { sun: new Color(), sky: new Color(), ground: new Color(), fog: new Color() };
    this._sunDir = new Vector3();
    this._moonDir = new Vector3();
    this._envDir = new Vector3(0, -1, 0);
    this._envLights = -1;
    this._envOvercast = -1;
    this._envTimer = 0;

    this._buildStars();
    this._buildMoon();
    this.update(0, { camera: null });
  }

  /** 現在幾點幾分（給畫面右上角顯示） */
  get label() {
    const minutes = Math.floor(this.hour * 60) % (24 * 60);
    const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
    const mm = String(minutes % 60).padStart(2, '0');
    return `${hh}:${mm}`;
  }

  setHour(hour) {
    this.hour = ((hour % 24) + 24) % 24;
  }

  /**
   * 每格畫面呼叫。options：camera 鏡頭（星星和月亮跟著鏡頭）、fast 是否快轉、
   * running 時間要不要走（暫停時不走）、overcast 陰天程度
   */
  update(dt, { camera, fast = false, running = true, overcast = this.overcast, rain = this.rain } = {}) {
    if (running) {
      const speed = (24 / this.config.dayLength) * (fast ? this.config.fastForward : 1);
      this.setHour(this.hour + dt * speed);
    }
    this.overcast = overcast;
    this.rain = rain;
    const key = this._sample(this.hour);
    const env = this.environment;

    // 太陽：日出在東邊（+X），中午在南邊（+Z），日落在西邊（-X）
    const sunElevation = this._sunElevation(this.hour);
    const sunAzimuth = this._sunAzimuth(this.hour);
    env.setSkySun(sunElevation, sunAzimuth);
    this._sunDir.copy(env.sunDirection);

    // 月亮在太陽的對面
    const moon = this._moonDir.copy(this._sunDir).negate();
    const minY = Math.sin(MathUtils.degToRad(MOON_MIN_ELEVATION));
    if (moon.y < minY) {
      const flat = Math.hypot(moon.x, moon.z) || 1;
      const scale = Math.sqrt(1 - minY * minY) / flat;
      moon.set(moon.x * scale, minY, moon.z * scale);
    }

    // 主光源：太陽在地平線上時用太陽，下山後換成月亮；換的那一刻光線剛好最暗，看不出跳動
    const useSun = sunElevation > 0;
    env.setLightDirection(useSun ? this._sunDir : moon);
    const horizonFade = smoothstep(0, 4, Math.abs(sunElevation));
    const clouds = (1 - this.overcast * 0.75) * (1 - this.rain * 0.3);
    env.sun.color.copy(key.sun);
    env.sun.intensity = key.sunIntensity * horizonFade * clouds;

    env.hemisphere.color.copy(key.sky).lerp(OVERCAST_SKY, this.overcast * 0.6 * (1 - key.lights));
    env.hemisphere.groundColor.copy(key.ground);
    env.hemisphere.intensity = key.hemi * (1 + this.overcast * 0.35);

    // 陰天時天空變暗變灰，下雨時更暗
    const skyUniforms = env.sky.material.uniforms;
    skyUniforms.skyDim.value = 1 - this.overcast * 0.45 - this.rain * 0.2;
    skyUniforms.skyGrey.value = this.overcast * 0.8;

    const fog = this.scene.fog;
    fog.color.copy(key.fog).lerp(this.lights > 0.5 ? OVERCAST_FOG_NIGHT : OVERCAST_FOG, this.overcast * 0.7);
    fog.density = key.fogDensity * (1 + this.overcast * 1.6 + this.rain * 2.2); // 下雨時遠方灰濛濛的
    this.renderer.toneMappingExposure = key.exposure * (1 - this.overcast * 0.1 - this.rain * 0.08);
    env.environmentIntensity = key.env * (1 - this.overcast * 0.45);
    this.scene.environmentIntensity = env.environmentIntensity;
    env.sky.material.uniforms.cloudCoverage.value = 0.35 + this.overcast * 0.6;

    // 城市燈光：天色暗了（或很陰的天）就亮起來
    this.lights = clamp(key.lights + this.overcast * 0.3 * (1 - key.lights), 0, 1);
    for (const material of this.windowMaterials) material.emissiveIntensity = this.lights * 1.4;
    nightFill.value.copy(NIGHT_FILL).multiplyScalar(this.lights);
    if (this.lampMaterial) this.lampMaterial.emissiveIntensity = 0.25 + this.lights * 3.2;

    this._updateSkyObjects(camera, moon);
    this._maybeRefreshEnvironment(dt);
  }

  // ---------- 太陽的軌跡 ----------

  _sunElevation(hour) {
    if (hour >= SUNRISE && hour <= SUNSET) {
      return MAX_SUN_ELEVATION * Math.sin((Math.PI * (hour - SUNRISE)) / (SUNSET - SUNRISE));
    }
    const nightLength = 24 - (SUNSET - SUNRISE);
    const t = (hour - SUNSET + 24) % 24;
    return -40 * Math.sin((Math.PI * t) / nightLength);
  }

  _sunAzimuth(hour) {
    if (hour >= SUNRISE && hour <= SUNSET) return 90 - (180 * (hour - SUNRISE)) / (SUNSET - SUNRISE);
    const nightLength = 24 - (SUNSET - SUNRISE);
    const t = (hour - SUNSET + 24) % 24;
    return -90 - (180 * t) / nightLength;
  }

  /** 取得某個時間的光線設定（前後兩個關鍵時間之間平滑過渡） */
  _sample(hour) {
    let i = 0;
    while (i < KEYFRAMES.length - 2 && KEYFRAMES[i + 1].hour <= hour) i++;
    const a = KEYFRAMES[i];
    const b = KEYFRAMES[i + 1];
    const t = smoothstep(0, 1, (hour - a.hour) / (b.hour - a.hour));
    const out = this._current;
    out.sun.lerpColors(a.sun, b.sun, t);
    out.sky.lerpColors(a.sky, b.sky, t);
    out.ground.lerpColors(a.ground, b.ground, t);
    out.fog.lerpColors(a.fog, b.fog, t);
    for (const name of ['sunIntensity', 'hemi', 'fogDensity', 'exposure', 'env', 'lights']) out[name] = lerp(a[name], b[name], t);
    return out;
  }

  // ---------- 星星與月亮 ----------

  _buildStars() {
    const rand = createRandom(20261212);
    const positions = [];
    const colors = [];
    for (let i = 0; i < STAR_COUNT; i++) {
      const y = rand.range(0.02, 1); // 只畫在地平線以上
      const angle = rand.range(0, Math.PI * 2);
      const r = Math.sqrt(1 - y * y);
      positions.push(Math.cos(angle) * r * SKY_RADIUS, y * SKY_RADIUS, Math.sin(angle) * r * SKY_RADIUS);
      const brightness = rand.chance(0.08) ? 1 : rand.range(0.35, 0.8);
      const warm = rand.range(-0.08, 0.08);
      colors.push(brightness * (1 + warm), brightness, brightness * (1 - warm));
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
    this.starMaterial = new PointsMaterial({
      size: 1.8,
      sizeAttenuation: false,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
      blending: AdditiveBlending,
    });
    this.stars = new Points(geometry, this.starMaterial);
    this.stars.name = 'Stars';
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -1;
    this.scene.add(this.stars);
  }

  _buildMoon() {
    this.moonMaterial = new MeshBasicMaterial({ color: '#f3f0e2', transparent: true, opacity: 0, depthWrite: false, fog: false });
    this.moon = new Mesh(new CircleGeometry(60, 32), this.moonMaterial);
    this.moon.name = 'Moon';
    this.moon.frustumCulled = false;
    this.scene.add(this.moon);
  }

  _updateSkyObjects(camera, moonDirection) {
    const dark = smoothstep(0.35, 0.95, this.lights) * (1 - this.overcast);
    this.starMaterial.opacity = dark;
    this.stars.visible = dark > 0.01;
    const moonVisible = smoothstep(0.2, 0.8, this.lights) * (1 - this.overcast * 0.9);
    this.moonMaterial.opacity = moonVisible;
    this.moon.visible = moonVisible > 0.01;
    if (!camera) return;
    this.stars.position.copy(camera.position);
    this.moon.position.copy(camera.position).addScaledVector(moonDirection, SKY_RADIUS * 0.95);
    this.moon.lookAt(camera.position);
  }

  /** 天空變化夠多時，重新產生環境反射（比較耗時，所以有限制頻率） */
  _maybeRefreshEnvironment(dt) {
    this._envTimer -= dt;
    if (this._envTimer > 0) return;
    const moved = this._sunDir.dot(this._envDir) < ENV_REFRESH_ANGLE;
    const changed = Math.abs(this.lights - this._envLights) > 0.15 || Math.abs(this.overcast - this._envOvercast) > 0.15;
    if (!moved && !changed) return;
    this._envDir.copy(this._sunDir);
    this._envLights = this.lights;
    this._envOvercast = this.overcast;
    this._envTimer = ENV_REFRESH_INTERVAL;
    this.environment.refreshEnvironment();
  }
}
