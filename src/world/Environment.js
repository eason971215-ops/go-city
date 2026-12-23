import { DirectionalLight, FogExp2, HemisphereLight, MathUtils, PMREMGenerator, Scene, Vector3 } from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

const WORLD_UP = new Vector3(0, 1, 0);

/**
 * 天空、太陽、環境光與霧。
 * 日夜系統（DayNight）每格畫面會設定太陽位置、主光源（白天是太陽、晚上是月亮）、顏色與霧。
 */
export class Environment {
  constructor({ scene, renderer, config, shadowDistance }) {
    this.scene = scene;
    this.renderer = renderer;
    this.config = config;
    this.shadowDistance = shadowDistance;

    this.sunDirection = new Vector3(0, 1, 0); // 真正的太陽方向（天空的顏色用）
    this.lightDirection = new Vector3(0, 1, 0); // 產生陰影的主光源方向
    this._lightRight = new Vector3(1, 0, 0);
    this._lightUp = new Vector3(0, 1, 0);
    this._shadowCenter = new Vector3();

    // 天空：物理大氣散射模型，含會飄動的雲
    this.sky = new Sky();
    this.sky.name = 'Sky';
    this.sky.scale.setScalar(10000);
    const uniforms = this.sky.material.uniforms;
    uniforms.turbidity.value = 2.2;
    uniforms.rayleigh.value = 1.1;
    uniforms.mieCoefficient.value = 0.004;
    uniforms.mieDirectionalG.value = 0.8;
    uniforms.cloudCoverage.value = 0.35;
    uniforms.cloudDensity.value = 0.45;
    uniforms.cloudElevation.value = 0.55;
    // 陰天和下雨時讓天空變暗、變灰（原本的天空模型沒有這個功能，所以在著色器最後加一步）
    uniforms.skyDim = { value: 1 };
    uniforms.skyGrey = { value: 0 };
    const material = this.sky.material;
    material.fragmentShader = material.fragmentShader
      .replace('uniform float cloudElevation;', 'uniform float cloudElevation;\n\t\tuniform float skyDim;\n\t\tuniform float skyGrey;')
      .replace(
        'gl_FragColor = vec4( texColor, 1.0 );',
        'texColor = mix( texColor, vec3( dot( texColor, vec3( 0.3, 0.59, 0.11 ) ) ), skyGrey ) * skyDim;\n\t\t\tgl_FragColor = vec4( texColor, 1.0 );',
      );
    scene.add(this.sky);

    // 環境光：天空的藍色與地面的反光
    this.hemisphere = new HemisphereLight('#d6e6ff', '#6b5d4c', 0.3);
    scene.add(this.hemisphere);

    // 主光源（唯一會產生陰影的光源）
    this.sun = new DirectionalLight('#fff3df', 4.6);
    this.sun.name = 'Sun';
    const shadow = this.sun.shadow;
    shadow.camera.left = -shadowDistance;
    shadow.camera.right = shadowDistance;
    shadow.camera.top = shadowDistance;
    shadow.camera.bottom = -shadowDistance;
    shadow.camera.near = 1;
    shadow.camera.far = 1400;
    shadow.bias = -0.0004;
    shadow.normalBias = 0.06;
    shadow.mapSize.set(2048, 2048);
    this.sun.castShadow = true;
    scene.add(this.sun, this.sun.target);

    // 遠方的空氣感（霧）
    scene.fog = new FogExp2(config.fogColor, config.fogDensity);

    this._pmrem = new PMREMGenerator(renderer);
    this._envScene = new Scene();
    this._envTarget = null;
    this.environmentIntensity = 0.38;

    this.setSun(config.sunElevation, config.sunAzimuth);
  }

  /** 設定太陽位置並讓太陽當主光源（仰角、方位角，單位：度） */
  setSun(elevationDeg, azimuthDeg) {
    this.setSkySun(elevationDeg, azimuthDeg);
    this.setLightDirection(this.sunDirection);
    this.refreshEnvironment();
  }

  /** 天空裡的太陽位置（太陽在地平線下時天空就會變暗） */
  setSkySun(elevationDeg, azimuthDeg) {
    const phi = MathUtils.degToRad(90 - elevationDeg);
    const theta = MathUtils.degToRad(azimuthDeg);
    this.sunDirection.setFromSphericalCoords(1, phi, theta);
    this.sky.material.uniforms.sunPosition.value.copy(this.sunDirection);
  }

  /** 主光源的方向（從地面指向光源） */
  setLightDirection(direction) {
    this.lightDirection.copy(direction).normalize();
    // 陰影相機的座標軸，用來把陰影對齊像素格、避免移動時閃爍
    this._lightRight.crossVectors(WORLD_UP, this.lightDirection);
    if (this._lightRight.lengthSq() < 1e-6) this._lightRight.set(1, 0, 0);
    this._lightRight.normalize();
    this._lightUp.crossVectors(this.lightDirection, this._lightRight).normalize();
  }

  /** 用天空產生環境反射貼圖，讓玻璃帷幕與金屬能反射天空（比較耗時，天空變化夠多時才重做） */
  refreshEnvironment() {
    const uniforms = this.sky.material.uniforms;
    uniforms.showSunDisc.value = 0;
    const at = this.sky.position.clone();
    this.sky.position.set(0, 0, 0); // 反射貼圖是從原點看出去的：天空的盒子要包住原點
    this._envScene.add(this.sky);
    const target = this._pmrem.fromScene(this._envScene);
    this.sky.position.copy(at);
    this.scene.add(this.sky);
    uniforms.showSunDisc.value = 1;

    if (this._envTarget) this._envTarget.dispose();
    this._envTarget = target;
    this.scene.environment = target.texture;
    this.scene.environmentIntensity = this.environmentIntensity;
  }

  setShadows(enabled, mapSize) {
    this.sun.castShadow = enabled;
    const shadow = this.sun.shadow;
    if (shadow.mapSize.x !== mapSize) {
      shadow.mapSize.set(mapSize, mapSize);
      if (shadow.map) {
        shadow.map.dispose();
        shadow.map = null;
      }
    }
  }

  /** 每格畫面更新：雲的飄動，以及讓陰影範圍跟著玩家移動 */
  update(dt, focus) {
    this.sky.material.uniforms.time.value += dt;
    // [北台灣] 天空的盒子（±5 公里）跟著玩家走：地圖變大以後，離原點很遠的地方才不會看到黑色的天空
    this.sky.position.set(focus.x, focus.y, focus.z);

    const direction = this.lightDirection;
    const texel = (this.shadowDistance * 2) / this.sun.shadow.mapSize.x;
    const right = Math.round(focus.dot(this._lightRight) / texel) * texel;
    const up = Math.round(focus.dot(this._lightUp) / texel) * texel;
    const forward = focus.dot(direction);

    this._shadowCenter
      .set(0, 0, 0)
      .addScaledVector(this._lightRight, right)
      .addScaledVector(this._lightUp, up)
      .addScaledVector(direction, forward);

    this.sun.target.position.copy(this._shadowCenter);
    this.sun.position.copy(this._shadowCenter).addScaledVector(direction, 600);
  }
}
