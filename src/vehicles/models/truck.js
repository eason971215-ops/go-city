import { buildShell, cabinInfo, carProfile, doorInfo, gaugeOnSightLine, pitchForGauge } from './car.js';
import { COLORS, headlight, newParts, plate, rectZ, rgb, taillight } from './common.js';
import { lerp } from '../../utils/math.js';

const BED = rgb('#5f5b53'); // 貨斗底板
const GATE = rgb('#b4bac0'); // 鋁製側板
const FRAME = rgb('#202124');

/**
 * 小貨車（車頭平的「發財車」）：前面是駕駛室，後面是有側板的貨斗。
 * 駕駛室用和小客車一樣的輪廓做法，只是幾乎沒有引擎蓋、擋風玻璃很直。
 */
export function buildTruck(spec) {
  const parts = newParts();
  const W2 = spec.width / 2;
  const zF = -spec.length / 2;
  const zCab = zF + spec.cabLength;
  const cabSpec = {
    ...spec,
    sill: 0.48,
    hoodFront: 1.12,
    belt: 1.2,
    beltRear: 1.22,
    deckY: 1.21,
    hood: 0.05,
    windshield: 0.26,
    roof: spec.cabLength - 0.05 - 0.26 - 0.08,
    rearGlass: 0.03,
    tumble: 0.07,
    shoulder: 0.03,
    bulge: 0.006,
    crown: 0.03,
    roofRadius: 0.12,
    bPillar: 0.5,
    doors: 2,
    rearDoorEnd: -0.2,
    quarterGlass: false,
  };
  const profile = carProfile(cabSpec, {
    zF,
    zR: zCab,
    axles: [-spec.wheelbase / 2],
    front: { cx: 0.06, cz: 0.22, top: 0.05, topZ: 0.06, bottom: 0 },
    rear: { cx: 0.03, cz: 0.08, top: 0, topZ: 0.05, bottom: 0 },
    rearGlassWindow: false,
  });
  buildShell(profile, parts);
  const { zWs, zRf, zRr } = profile;

  // ---- 駕駛室前面：水箱罩、頭燈、方向燈、保險桿、車牌 ----
  const wF = profile.halfW(zF);
  const z = zF - 0.003;
  rectZ(parts.trim, 0, 0.88, wF * 1.25, 0.24, z, -1, COLORS.grille);
  for (let k = 0; k < 4; k++) rectZ(parts.trim, 0, 0.79 + k * 0.06, wF * 1.2, 0.02, z - 0.003, -1, COLORS.slat);
  for (const side of [1, -1]) {
    headlight(parts, side * (wF - 0.2), 0.67, 0.3, 0.13, z - 0.001, -1);
    rectZ(parts.trim, side * (wF - 0.03), 0.67, 0.05, 0.12, z - 0.002, -1, COLORS.amber);
  }
  parts.trim.box(-W2 + 0.02, 0.36, zF - 0.07, W2 - 0.02, 0.56, zF + 0.12, COLORS.black);
  plate(parts, spec.plate, 0, 0.46, zF - 0.075, -1);
  // 上車用的踏板
  for (const side of [1, -1]) {
    const x0 = side * (W2 - 0.16);
    parts.trim.box(Math.min(x0, side * W2), 0.36, zWs + 0.25, Math.max(x0, side * W2), 0.42, zWs + 0.75, COLORS.black);
  }

  // ---- 外後照鏡（大的，裝在支架上）----
  const mirrors = [];
  const zm = zWs + 0.06;
  for (const side of [1, -1]) {
    const x = side * (W2 + 0.16);
    parts.trim.beam([side * (W2 - 0.02), 1.45, zm], [x, 1.5, zm - 0.02], 0.025, 0.025, COLORS.black);
    parts.trim.box(x - 0.07, 1.36, zm - 0.06, x + 0.07, 1.66, zm, COLORS.black);
    rectZ(parts.glass, x, 1.51, 0.12, 0.27, zm + 0.003, 1, COLORS.mirror);
    mirrors.push({ x, y: 1.51, z: zm + 0.006, w: 0.12, h: 0.27, side });
  }
  // 雨刷
  const at = (x, t) => {
    const zz = lerp(zWs, zRf, t);
    return [x, profile.surfaceY(x, zz) + 0.015, zz];
  };
  parts.trim.beam(at(-0.7, 0.12), at(0.0, 0.1), 0.024, 0.014, COLORS.wiper);
  parts.trim.beam(at(0.02, 0.12), at(0.72, 0.1), 0.024, 0.014, COLORS.wiper);
  // 駕駛室後面的小窗
  rectZ(parts.glass, 0, 1.62, 0.9, 0.28, zRr + 0.035, 1, COLORS.glass);

  // ---- 車架、貨斗、側板、車頭護架 ----
  const zBed0 = zCab + 0.08;
  const zBed1 = -zF - 0.02;
  for (const side of [1, -1]) parts.trim.box(side * 0.45 - 0.05, 0.5, zCab - 0.1, side * 0.45 + 0.05, 0.7, zBed1, FRAME);
  parts.trim.box(-W2 + 0.02, 0.84, zBed0, W2 - 0.02, 0.94, zBed1, BED);
  for (const side of [1, -1]) {
    const x1 = side * (W2 - 0.02);
    const x0 = side * (W2 - 0.06);
    parts.trim.box(Math.min(x0, x1), 0.94, zBed0, Math.max(x0, x1), 1.36, zBed1, GATE);
    for (let k = 0; k < 4; k++) {
      const zz = lerp(zBed0 + 0.05, zBed1 - 0.05, k / 3);
      parts.trim.box(Math.min(x1, x1 + side * 0.015), 0.94, zz - 0.03, Math.max(x1, x1 + side * 0.015), 1.37, zz + 0.03, COLORS.darkMetal);
    }
  }
  parts.trim.box(-W2 + 0.02, 0.94, zBed1 - 0.04, W2 - 0.02, 1.36, zBed1, GATE);
  parts.trim.box(-W2 + 0.04, 0.94, zBed0, W2 - 0.04, 1.9, zBed0 + 0.04, COLORS.darkMetal);
  for (let k = 0; k < 4; k++) parts.trim.box(-W2 + 0.04, 1.4 + k * 0.13, zBed0 - 0.01, W2 - 0.04, 1.43 + k * 0.13, zBed0 + 0.05, FRAME);
  // 油箱
  parts.trim.box(-W2 + 0.12, 0.5, -0.6, -0.5, 0.78, 0.2, COLORS.darkMetal);
  // 後輪擋泥板
  for (const side of [1, -1]) {
    const x0 = side * (spec.track / 2 - 0.16);
    const x1 = side * (spec.track / 2 + 0.16);
    parts.trim.box(Math.min(x0, x1), 0.2, spec.wheelbase / 2 + 0.45, Math.max(x0, x1), 0.64, spec.wheelbase / 2 + 0.47, COLORS.rubber);
  }

  // ---- 車尾：尾燈、車牌、保險桿 ----
  const zT = zBed1 + 0.004;
  parts.trim.box(-W2 + 0.1, 0.48, zBed1 - 0.06, W2 - 0.1, 0.6, zBed1 + 0.02, COLORS.black);
  for (const side of [1, -1]) {
    parts.trim.box(side * 0.78 - 0.17, 0.64, zBed1 - 0.08, side * 0.78 + 0.17, 0.8, zBed1, FRAME);
    taillight(parts, side * 0.78, 0.72, 0.3, 0.12, zT, -side, 1);
  }
  plate(parts, spec.plate, 0, 0.72, zT, 1);

  const wheels = [];
  for (const zw of [-spec.wheelbase / 2, spec.wheelbase / 2]) {
    for (const side of [1, -1]) {
      wheels.push({ x: (side * spec.track) / 2, y: spec.wheelRadius, z: zw, radius: spec.wheelRadius, width: spec.wheelWidth, steer: zw < 0, style: 'steel' });
    }
  }

  const eyeZ = zRf + 0.58;
  const eye = [-(profile.halfW(eyeZ) - cabSpec.tumble) * 0.5, spec.eyeHeight, eyeZ];
  const cabin = cabinInfo(profile, eye, mirrors, {
    kind: 'truck',
    wheelRadius: 0.21,
    wheelTilt: 0.78,
    wheelDistance: 0.44,
    wheelDrop: 0.36,
    dashDrop: 0.02,
    end: zCab - 0.05,
    pod: 0.24,
  });
  // 方向盤很平（跟水平約 33 度），儀表在方向盤上緣和中心之間看得到的地方
  cabin.steering = { center: [eye[0], eye[1] - 0.42, eye[2] - 0.41], radius: 0.21, tilt: 1.0, hands: [Math.PI * 0.86, Math.PI * 0.14] };
  cabin.gauge = gaugeOnSightLine(eye, 0.59, 33, 0.33, 0.11);
  cabin.dash.podTop = cabin.gauge.center[1] + 0.075;
  cabin.viewPitch = pitchForGauge(eye, cabin.gauge, 0.3); // 多往下看一點，看得到大方向盤
  cabin.rearCamera = [0, 2.05, zBed0 + 0.12];
  cabin.interior.rearBands = [[-9, 1.49], [1.76, 9]]; // 駕駛室後面的小窗
  return { parts, wheels, cabin, doors: doorInfo(profile), frontZ: zF, rearZ: -zF }; // [上下車] doors
}
