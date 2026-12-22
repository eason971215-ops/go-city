import { AdditiveBlending, Color, DoubleSide, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial } from 'three';
import { CAR_TYPES } from './carTypes.js';
import { getDecalTexture } from './decals.js';
import { buildCar } from './models/car.js';
import { buildTruck } from './models/truck.js';
import { buildBus } from './models/bus.js';
import { buildScooter } from './models/scooter.js';
import { createWheel } from './models/wheels.js';

/**
 * 車輛外型：依照 carTypes.js 的規格，用程式「畫」出車身、玻璃、車燈與車輪。
 * 每款車只產生一次，所有同款的車共用（畫面上只是位置、顏色不同）。
 *
 * 一款車的模型：
 *   paint 烤漆（顏色每台不同）、trim 飾件（黑色塑膠、車燈外殼、車牌…）、glass 玻璃與鍍鉻、lights 會發光的燈
 *   steer 機車的龍頭（跟著轉向）、rider 機車騎士
 *   wheels 每個車輪的位置與大小、cabin 駕駛艙資訊
 */

const models = new Map();
const wheels = new Map();

const buildParts = (parts) => ({
  paint: parts.paint.build(),
  trim: parts.trim.build(),
  glass: parts.glass.build(),
  lights: parts.lights.build(),
});

export function getVehicleModel(type) {
  let model = models.get(type);
  if (model) return model;
  const spec = CAR_TYPES[type];
  const builders = { truck: buildTruck, bus: buildBus, scooter: buildScooter };
  const raw = (builders[spec.kind] ?? buildCar)(spec);
  model = {
    type,
    spec,
    ...buildParts(raw.parts),
    steer: raw.steer ? buildParts(raw.steer) : null,
    rider: raw.rider ? raw.rider.map((r) => ({ look: r.look, fixed: r.fixed.build(), shirt: r.shirt.build(), helmet: r.helmet.build() })) : null,
    steerPivot: raw.steerPivot ?? null,
    steerAxis: raw.steerAxis ?? null,
    wheels: raw.wheels,
    cabin: raw.cabin,
    doors: raw.doors ?? null, // [上下車] 車門的範圍
    frontZ: raw.frontZ,
    rearZ: raw.rearZ,
  };
  models.set(type, model);
  return model;
}

/** 車輪幾何體（款式：'alloy' 鋁圈、'steel' 鋼圈、'bus' 公車、'scooter' 機車） */
export function getWheelGeometry(style) {
  let geometry = wheels.get(style);
  if (!geometry) {
    geometry = createWheel(style).build();
    wheels.set(style, geometry);
  }
  return geometry;
}

export const LIGHT_COLORS = {
  tail: new Color('#ff2115'),
  head: new Color('#fff2da'),
  sign: new Color('#ffd98a'),
};

/** 共用材質 */
export function createVehicleMaterials() {
  const decals = getDecalTexture();
  const lights = new MeshBasicMaterial({
    vertexColors: true,
    map: decals,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
    fog: false,
  });
  // 燈光通道：頂點顏色的 r/g/b 分別代表尾燈、頭燈、招牌燈，每台車的顏色決定各自多亮
  lights.onBeforeCompile = (shader) => {
    shader.uniforms.tailColor = { value: LIGHT_COLORS.tail };
    shader.uniforms.headColor = { value: LIGHT_COLORS.head };
    shader.uniforms.signColor = { value: LIGHT_COLORS.sign };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 tailColor;\nuniform vec3 headColor;\nuniform vec3 signColor;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb *= tailColor * vColor.r + headColor * vColor.g + signColor * vColor.b;');
  };
  lights.customProgramCacheKey = () => 'vehicle-light-channels';
  return {
    // 車漆有一層亮光漆（clearcoat），會反射天空
    // 車身是一層殼：陰影要用兩面都畫，車頂才擋得住照進車廂的陽光（預設只畫背面，車內會被照亮）
    paint: new MeshPhysicalMaterial({ color: '#ffffff', metalness: 0.3, roughness: 0.36, clearcoat: 0.65, clearcoatRoughness: 0.1, shadowSide: DoubleSide }),
    trim: new MeshStandardMaterial({ vertexColors: true, map: decals, metalness: 0.12, roughness: 0.55, shadowSide: DoubleSide }),
    glass: new MeshStandardMaterial({ vertexColors: true, metalness: 0.4, roughness: 0.07 }),
    wheel: new MeshStandardMaterial({ vertexColors: true, metalness: 0.45, roughness: 0.42 }),
    lights,
  };
}
