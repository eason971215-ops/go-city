import { Color, DataTexture, LinearFilter, LinearMipmapLinearFilter, Matrix4, RGBAFormat, RGFormat, RedFormat, RepeatWrapping, UnsignedByteType, Vector4 } from 'three';
import { FLOW_CELLS, FLOW_SCALE } from './waterMap.js';

/**
 * [水面] 海、河、湖、水池共用的水：會動的波紋、順著河道流動、倒映天空和岸上的建築、太陽的反光。
 * 直接加在 MeshStandardMaterial 上（陰影、霧、日夜的光都照舊），所以地面的材質也能只在「有水的地方」變成水。
 * 每一格畫面要變的數值都在 waterUniforms，由 WaterSystem 更新。
 */
let shared = null;

function tinyTexture(bytes, format) {
  const texture = new DataTexture(new Uint8Array(bytes), 1, 1, format, UnsignedByteType);
  texture.needsUpdate = true;
  return texture;
}

export function waterUniforms() {
  if (shared) return shared;
  const still = tinyTexture([128, 128], RGFormat);
  const black = tinyTexture([0, 0, 0, 255], RGBAFormat);
  shared = {
    waterTime: { value: 0 },
    waterNormals: { value: rippleTexture() },
    waterMirror: { value: black }, // 岸上景物的倒影
    waterMirrorMatrix: { value: new Matrix4() },
    waterMirrorInfo: { value: new Vector4(0, 0, 0, 0) }, // 倒影的水面高度、有多明顯
    waterWind: { value: new Vector4(1, 0, 0, 0) }, // x：波紋多高、y：雨
    coreFlow: { value: still }, // 信義區那張地圖的水流
    coreFlowRect: { value: new Vector4(0, 0, 1, 1) },
    still,
    black,
  };
  return shared;
}

/** 波紋的坡度（上下左右可以接起來重複）：很多道方向不同的正弦波加起來 */
function rippleTexture() {
  const n = 256;
  const waves = [];
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 44; k++) {
    const angle = random() * Math.PI * 2;
    const f = 2 + random() ** 1.6 * 24;
    const fx = Math.round(Math.cos(angle) * f);
    const fy = Math.round(Math.sin(angle) * f);
    if (fx || fy) waves.push([fx, fy, random() * Math.PI * 2, 1 / Math.hypot(fx, fy) ** 0.45]);
  }
  const slope = new Float32Array(n * n * 2);
  let square = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let sx = 0;
      let sy = 0;
      for (const [fx, fy, phase, size] of waves) {
        const c = Math.cos(((fx * x + fy * y) / n) * Math.PI * 2 + phase) * size;
        const f = Math.hypot(fx, fy);
        sx += (c * fx) / f;
        sy += (c * fy) / f;
      }
      const k = (y * n + x) * 2;
      slope[k] = sx;
      slope[k + 1] = sy;
      square += sx * sx + sy * sy;
    }
  }
  const scale = 0.4 / Math.sqrt(square / (n * n * 2));
  const data = new Uint8Array(n * n * 4);
  for (let k = 0; k < n * n; k++) {
    for (let q = 0; q < 2; q++) data[k * 4 + q] = Math.min(255, Math.max(0, Math.round(127.5 + slope[k * 2 + q] * scale * 127.5)));
    data[k * 4 + 3] = 255;
  }
  const texture = new DataTexture(data, n, n, RGBAFormat, UnsignedByteType);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** 背景執行緒算好的 waterMap → 貼圖 */
export function waterTextures({ size, mask, flow }) {
  const make = (data, n, format) => {
    const texture = new DataTexture(data, n, n, format, UnsignedByteType);
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearFilter;
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;
    return texture;
  };
  return { mask: make(mask, size, RedFormat), flow: make(flow, FLOW_CELLS, RGFormat) };
}

const HEAD = /* glsl */ `
uniform float waterTime;
uniform float waterSwell;
uniform vec3 waterColor;
uniform vec4 waterWind;
uniform vec4 waterMirrorInfo;
uniform mat4 waterMirrorMatrix;
uniform sampler2D waterMirror;
uniform sampler2D waterNormals;
uniform sampler2D waterFlow;
uniform vec4 waterFlowRect;
#ifdef WATER_MASK
uniform sampler2D waterMask;
#endif
varying vec3 vWaterPos;

vec2 waterWave(vec2 uv) { return texture2D(waterNormals, uv).xy * 2.0 - 1.0; }

// 水面的坡度：順著水流移動的波紋（兩份輪流淡入淡出，才不會越拉越歪）＋風吹的小波
vec2 waterSlope(vec2 p, vec2 flow) {
  float cycle = waterTime / 5.0;
  float a = fract(cycle);
  float b = fract(cycle + 0.5);
  vec2 s = mix(waterWave((p - flow * 5.0 * a) / 5.0), waterWave((p - flow * 5.0 * b) / 5.0 + 0.37), abs(1.0 - 2.0 * a)) * 1.2;
  s += waterWave(p / 17.0 + waterTime * vec2(0.019, 0.012)) * 0.9;
  s += waterWave(p.yx / 2.3 + waterTime * vec2(-0.06, 0.07)) * 0.55;
  s += waterWave(p / 71.0 + waterTime * vec2(-0.008, 0.011)) * waterSwell;
  s += waterWave(p / 0.9 + floor(waterTime * 12.0) * vec2(0.37, 0.61)) * waterWind.y * 0.9;
  return s * waterWind.x;
}
`;

/**
 * 讓材質變成水。
 * mask：只有這張圖是白色的地方才是水（地面的材質用，uv 和地面的貼圖一樣）；沒有就整片都是水
 * flow、flowRect：水流圖和它蓋住的範圍（x0, z0, 寬, 深）；swell：大浪（海 1、湖 0）
 */
export function applyWater(material, { color = '#1b4a4c', mask = null, flow = null, flowRect = null, swell = 0, key = '' } = {}) {
  const u = waterUniforms();
  const before = material.onBeforeCompile;
  const baseKey = material.customProgramCacheKey?.() ?? '';
  const own = {
    waterColor: { value: new Color(color) },
    waterSwell: { value: swell },
    waterFlow: flow ? { value: flow } : u.coreFlow,
    waterFlowRect: flowRect ? { value: new Vector4(...flowRect) } : u.coreFlowRect,
  };
  if (mask) own.waterMask = { value: mask };
  material.onBeforeCompile = (shader, renderer) => {
    before?.call(material, shader, renderer);
    const { waterTime, waterNormals, waterMirror, waterMirrorMatrix, waterMirrorInfo, waterWind } = u;
    Object.assign(shader.uniforms, { waterTime, waterNormals, waterMirror, waterMirrorMatrix, waterMirrorInfo, waterWind }, own);
    shader.vertexShader = `varying vec3 vWaterPos;\n${shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n  vWaterPos = (modelMatrix * vec4(transformed, 1.0)).xyz;')}`;
    shader.fragmentShader = `${mask ? '#define WATER_MASK\n' : ''}${HEAD}${shader.fragmentShader
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `#include <roughnessmap_fragment>
  float waterWet = 1.0;
  float waterFoam = 0.0;
  vec3 waterUp = vec3(0.0, 1.0, 0.0);
#ifdef WATER_MASK
  float waterEdge = texture2D(waterMask, vMapUv).r;
  waterWet = smoothstep(0.38, 0.62, waterEdge);
#endif
  if (waterWet > 0.004) {
    vec2 waterFlowAt = (texture2D(waterFlow, clamp((vWaterPos.xz - waterFlowRect.xy) / waterFlowRect.zw, 0.0, 1.0)).rg * 255.0 - 128.0) / 127.0 * ${FLOW_SCALE.toFixed(1)};
    vec2 waterTilt = waterSlope(vWaterPos.xz, waterFlowAt);
    waterUp = normalize(vec3(-waterTilt.x, 1.0, -waterTilt.y));
#ifdef WATER_MASK
    waterFoam = (1.0 - smoothstep(0.6, 0.92, waterEdge)) * smoothstep(0.0, 0.09, waterTilt.x + waterTilt.y) * 0.3;
#endif
    diffuseColor.rgb = mix(diffuseColor.rgb, mix(waterColor, vec3(0.62, 0.68, 0.68), waterFoam), waterWet);
    roughnessFactor = mix(roughnessFactor, 0.16, waterWet);
  }`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
  if (waterWet > 0.004) normal = normalize(mix(normal, normalize((viewMatrix * vec4(waterUp, 0.0)).xyz), waterWet));`,
      )
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#include <lights_fragment_end>
  if (waterWet > 0.004) {
    // 倒影：越斜著看越像鏡子（往下看到的是水的顏色）
    vec3 waterEye = cameraPosition - vWaterPos;
    float waterFar = length(waterEye);
    waterEye /= waterFar;
    float waterFresnel = 0.02 + 0.98 * pow(1.0 - clamp(dot(waterUp, waterEye), 0.0, 1.0), 5.0);
    vec3 waterRay = reflect(-waterEye, waterUp);
    waterRay.y = abs(waterRay.y) + 0.03;
    vec3 waterSeen = vec3(0.0);
#ifdef ENVMAP_TYPE_PMREM
    waterSeen = textureLod(envMap, envMapRotation * normalize(waterRay), roughnessToMip(0.12)).rgb * mix(0.7, 1.0, smoothstep(0.0, 0.35, waterRay.y)); // 沒有倒影圖時，靠近地平線的地方本來會映出對岸，暗一點
#endif
    float waterReal = waterMirrorInfo.y * (1.0 - smoothstep(0.4, 2.0, abs(vWaterPos.y - waterMirrorInfo.x)));
    if (waterReal > 0.004) {
      vec4 waterAt = waterMirrorMatrix * vec4(vWaterPos, 1.0);
      vec2 waterUv = waterAt.xy / waterAt.w + waterUp.xz * (0.05 + 0.9 / max(waterFar, 2.0));
      waterSeen = mix(waterSeen, min(texture2D(waterMirror, clamp(waterUv, 0.002, 0.998)).rgb, vec3(3.0)), waterReal);
    }
    reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, waterSeen * waterFresnel, waterWet);
    float waterThrough = 1.0 - waterFresnel * waterWet;
    reflectedLight.directDiffuse *= waterThrough;
    reflectedLight.indirectDiffuse *= waterThrough;
  }`,
      )}`;
  };
  material.customProgramCacheKey = () => `${baseKey}|water${mask ? '-mask' : ''}${key}`;
  return material;
}
