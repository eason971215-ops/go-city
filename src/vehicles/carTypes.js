/**
 * 車款規格（單位：公尺）。外型、物理、停車與車流規劃共用同一份資料。
 *
 * 共通欄位：
 *   kind                 外型種類：'car' 小客車｜'truck' 小貨車｜'bus' 公車｜'scooter' 機車
 *   length/width/height  車長、車寬、車高（碰撞也用這個大小）
 *   wheelbase/track      前後輪軸距、左右輪距（車輪在車身正中間前後對稱）
 *   wheelRadius/Width    車輪半徑、寬度
 *   mass                 相對重量（撞擊時誰推得動誰）
 *   accel/topSpeed       加速與極速倍率；maxSteer：前輪最大轉角（沒寫就用 config 的值）
 *   eyeHeight            駕駛的眼睛高度
 *   share                出現比例：parked 路邊停車、traffic 路上車流
 *   colors / color       車漆顏色（加權清單）或固定顏色
 *   plate                車牌：0～5 自用車牌、'taxi' 計程車、'bus' 公車、'scooter' 機車
 *   enginePitch          引擎聲音高低（機車高、公車低）；speedoMax 儀表板速度表的最大刻度
 *   signDay              車頂燈、路線看板白天的亮度（晚上是 1；沒有招牌的車不用寫）
 *
 * 小客車外型（kind 'car'）的輪廓：
 *   sill                 車身底部離地高度
 *   hoodFront            引擎蓋前緣高度；belt 車窗下緣（腰線）高度，beltRear 腰線在車尾的高度
 *   deckY                後車廂蓋（或尾門下半部）最後端的高度
 *   hood                 車頭到前擋風玻璃底部的長度
 *   windshield/rearGlass 前、後擋風玻璃的水平長度（越長越斜）；roof 車頂平的那一段長度
 *   tumble               車窗往內收的量（從車身側面到車頂邊緣）；shoulder 車窗底部離車身側面多遠
 *   bulge                車身側面中段往外鼓的量；crown 車頂、引擎蓋中間拱起的高度
 *   bPillar              B 柱在車頂長度的哪個位置（0～1）；doors 車門數（2 門沒有 B 柱）
 *   rearDoorEnd          後車門車窗結束的位置（相對於車頂後緣，公尺）
 *   quarterGlass         後車門後面有沒有三角窗（掀背、休旅、廂型車）
 */

import { pickWeighted } from '../utils/random.js';
import { SVJ_SPEC } from './svj/spec.js';
import { P1_SPEC } from './p1/spec.js'; // [P1 超跑]

const BASE_CAR = {
  kind: 'car',
  sill: 0.2,
  tumble: 0.2,
  shoulder: 0.06,
  bulge: 0.012,
  crown: 0.035,
  roofRadius: 0.1,
  bPillar: 0.42,
  doors: 4,
  rearDoorEnd: 0.05,
  quarterGlass: false,
  cladding: false,
  roofRails: false,
  spoiler: false,
  exhaust: 1,
  mass: 1,
  accel: 1,
  topSpeed: 1,
};

/** 一般車漆顏色與出現機率（台灣街上最多白、銀、黑、灰） */
export const PAINT_COLORS = [
  ['#eef0f2', 6],
  ['#bfc5cc', 5],
  ['#1d1f23', 4],
  ['#5b616b', 3],
  ['#8e1c1c', 1.4],
  ['#c8322b', 1.4],
  ['#1f4f8f', 1.5],
  ['#2b3a55', 1],
  ['#2f5d4e', 0.8],
  ['#cbbb9c', 1],
  ['#6e4a2f', 0.5],
  ['#d9772f', 0.4],
];

const SPORTS_COLORS = [
  ['#c8202a', 3],
  ['#f2c014', 1.4],
  ['#1d4fb8', 2],
  ['#111214', 2],
  ['#f2f2f2', 1.5],
  ['#e8701e', 1],
  ['#2e8b57', 0.5],
];

const TRUCK_COLORS = [
  ['#f1f2f3', 6],
  ['#2a4f9e', 2],
  ['#bfc5cc', 2],
  ['#3f7d45', 0.6],
];

/** 機車的顏色：白、黑、灰最多，也有紅、藍、淺藍、奶茶色、粉紅 */
const SCOOTER_COLORS = [
  ['#f0f1f2', 4],
  ['#1b1c1f', 4],
  ['#9aa3ad', 3],
  ['#b5222a', 2],
  ['#2b5fa8', 2],
  ['#8fb9d6', 1.5],
  ['#5a6b4d', 1],
  ['#e9d8b4', 1.2],
  ['#e86f9b', 0.6],
];

/** 機車騎士的衣服與安全帽顏色 */
export const RIDER_SHIRTS = [
  ['#2f3a4c', 3],
  ['#f2f2ee', 2],
  ['#7d8a96', 2],
  ['#c23b32', 1],
  ['#2f6c4f', 1],
  ['#d9a23a', 1],
  ['#4a72b5', 1.4],
  ['#151618', 2],
];
export const RIDER_HELMETS = [
  ['#f4f4f2', 3],
  ['#141518', 3],
  ['#c7262e', 1],
  ['#3a6fb8', 1],
  ['#9da5ad', 1.4],
  ['#f0c419', 0.6],
];

export const CAR_TYPES = {
  sedan: {
    ...BASE_CAR,
    label: '轎車',
    sunroof: true, // [汽車細節] 車頂有天窗
    length: 4.62,
    width: 1.8,
    height: 1.45,
    wheelbase: 2.72,
    track: 1.56,
    wheelRadius: 0.32,
    wheelWidth: 0.22,
    hoodFront: 0.72,
    belt: 0.93,
    beltRear: 1.0,
    deckY: 0.98,
    hood: 1.08,
    windshield: 0.78,
    roof: 1.18,
    rearGlass: 0.6,
    eyeHeight: 1.16,
    share: { parked: 0.34, traffic: 0.28 },
    colors: PAINT_COLORS,
    plate: 0,
  },
  hatch: {
    ...BASE_CAR,
    label: '掀背車',
    length: 4.02,
    width: 1.74,
    height: 1.5,
    wheelbase: 2.5,
    track: 1.5,
    wheelRadius: 0.3,
    wheelWidth: 0.2,
    hoodFront: 0.7,
    belt: 0.93,
    beltRear: 1.03,
    deckY: 0.98,
    hood: 0.86,
    windshield: 0.8,
    roof: 1.62,
    rearGlass: 0.44,
    tumble: 0.18,
    bPillar: 0.4,
    rearDoorEnd: -0.32,
    quarterGlass: true,
    spoiler: true,
    eyeHeight: 1.2,
    mass: 0.85,
    accel: 0.95,
    topSpeed: 0.9,
    share: { parked: 0.2, traffic: 0.16 },
    colors: PAINT_COLORS,
    plate: 1,
  },
  suv: {
    ...BASE_CAR,
    label: '休旅車',
    sunroof: true, // [汽車細節] 車頂有天窗
    length: 4.65,
    width: 1.88,
    height: 1.7,
    wheelbase: 2.75,
    track: 1.62,
    wheelRadius: 0.36,
    wheelWidth: 0.24,
    sill: 0.3,
    hoodFront: 0.92,
    belt: 1.08,
    beltRear: 1.16,
    deckY: 1.1,
    hood: 1.06,
    windshield: 0.74,
    roof: 2.2,
    rearGlass: 0.34,
    tumble: 0.15,
    bPillar: 0.36,
    rearDoorEnd: -0.62,
    quarterGlass: true,
    cladding: true,
    roofRails: true,
    eyeHeight: 1.42,
    mass: 1.35,
    accel: 0.88,
    topSpeed: 0.92,
    share: { parked: 0.2, traffic: 0.18 },
    colors: PAINT_COLORS,
    plate: 2,
  },
  mpv: {
    ...BASE_CAR,
    label: '廂型車',
    length: 4.8,
    width: 1.85,
    height: 1.84,
    wheelbase: 2.95,
    track: 1.6,
    wheelRadius: 0.33,
    wheelWidth: 0.22,
    sill: 0.22,
    hoodFront: 0.86,
    belt: 1.02,
    beltRear: 1.08,
    deckY: 1.05,
    hood: 0.62,
    windshield: 1.02,
    roof: 2.84,
    rearGlass: 0.22,
    tumble: 0.1,
    bPillar: 0.18,
    rearDoorEnd: -0.9,
    quarterGlass: true,
    roofRadius: 0.12,
    eyeHeight: 1.45,
    mass: 1.3,
    accel: 0.82,
    topSpeed: 0.86,
    share: { parked: 0.09, traffic: 0.08 },
    colors: PAINT_COLORS,
    plate: 3,
  },
  taxi: {
    ...BASE_CAR,
    label: '計程車',
    length: 4.62,
    width: 1.8,
    height: 1.45,
    wheelbase: 2.72,
    track: 1.56,
    wheelRadius: 0.32,
    wheelWidth: 0.22,
    hoodFront: 0.72,
    belt: 0.93,
    beltRear: 1.0,
    deckY: 0.98,
    hood: 1.08,
    windshield: 0.78,
    roof: 1.18,
    rearGlass: 0.6,
    eyeHeight: 1.16,
    taxiSign: true,
    signDay: 0.12,
    share: { parked: 0.05, traffic: 0.14 },
    color: '#f2c014',
    plate: 'taxi',
  },
  sports: {
    ...BASE_CAR,
    label: '跑車',
    length: 4.5,
    width: 1.9,
    height: 1.22,
    wheelbase: 2.6,
    track: 1.62,
    wheelRadius: 0.34,
    wheelWidth: 0.27,
    sill: 0.14,
    hoodFront: 0.6,
    belt: 0.82,
    beltRear: 0.9,
    deckY: 0.86,
    hood: 1.32,
    windshield: 0.86,
    roof: 0.66,
    rearGlass: 0.95,
    tumble: 0.3,
    shoulder: 0.09,
    bulge: 0.02,
    doors: 2,
    rearDoorEnd: 0.18,
    spoiler: true,
    exhaust: 2,
    eyeHeight: 1.0,
    mass: 0.95,
    accel: 1.35,
    topSpeed: 1.15,
    enginePitch: 1.12,
    speedoMax: 260,
    share: { parked: 0.03, traffic: 0.04 },
    colors: SPORTS_COLORS,
    plate: 4,
  },
  truck: {
    kind: 'truck',
    label: '小貨車',
    length: 5.2,
    width: 1.88,
    height: 2.12,
    wheelbase: 2.9,
    track: 1.56,
    wheelRadius: 0.36,
    wheelWidth: 0.22,
    cabLength: 1.7,
    eyeHeight: 1.8,
    mass: 2,
    accel: 0.62,
    topSpeed: 0.72,
    enginePitch: 0.8,
    speedoMax: 160,
    share: { parked: 0.06, traffic: 0.06 },
    colors: TRUCK_COLORS,
    plate: 5,
  },
  bus: {
    kind: 'bus',
    label: '公車',
    length: 11,
    width: 2.5,
    height: 3.25,
    wheelbase: 5.9,
    track: 2.05,
    wheelRadius: 0.5,
    wheelWidth: 0.3,
    eyeHeight: 1.9,
    maxSteer: 0.8,
    mass: 6,
    accel: 0.45,
    topSpeed: 0.62,
    enginePitch: 0.62,
    speedoMax: 120,
    signDay: 0.6,
    share: { parked: 0, traffic: 0.04 },
    color: '#f4f5f2',
    plate: 'bus',
  },
  scooter: {
    kind: 'scooter',
    label: '機車',
    length: 1.85,
    width: 0.72,
    height: 1.18,
    wheelbase: 1.3,
    track: 0.12,
    wheelRadius: 0.25,
    wheelWidth: 0.11,
    eyeHeight: 1.5,
    maxSteer: 0.7,
    mass: 0.16,
    accel: 0.8,
    topSpeed: 0.6,
    enginePitch: 1.9,
    speedoMax: 120,
    share: { parked: 0, traffic: 0 },
    colors: SCOOTER_COLORS,
    plate: 'scooter',
  },
  // 玩家的 V12 超跑（出生點旁、每次重生都在附近）：有自己完整的模型與引擎模擬，規格見 svj/spec.js
  svj: SVJ_SPEC,
  // [P1 超跑] 玩家的 V8 油電超跑（雙渦輪 V8 ＋ 電動馬達、主動尾翼、蝴蝶門）：規格見 p1/spec.js
  p1: P1_SPEC,
};

/** 某一款車的車漆顏色（固定顏色的車，例如計程車、公車，永遠是同一個顏色） */
export function pickPaint(rand, type) {
  const spec = CAR_TYPES[type];
  return spec.color ?? pickWeighted(rand, spec.colors ?? PAINT_COLORS);
}

/** 依照出現比例列出車款：[[車款, 權重], ...]（pool：'parked' 或 'traffic'） */
export function typeWeights(pool) {
  return Object.entries(CAR_TYPES)
    .map(([name, spec]) => [name, spec.share[pool] ?? 0])
    .filter(([, weight]) => weight > 0);
}
