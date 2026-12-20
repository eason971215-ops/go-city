/**
 * 玩家的 V8 油電超跑（原創車款，遊戲裡沒有任何真實廠牌的名稱、標誌或文字）：尺寸、重量與油電傳動系統。
 *
 * 數值參考 2013 年同級 V8 油電中置引擎超跑的公開資料（近似值），讓外型比例、加速、極速、引擎轉速都合理：
 *   車長 4,588 mm、車寬 1,946 mm（不含後照鏡）、車高 1,188 mm、軸距 2,670 mm、前輪距 1,658、後輪距 1,604
 *   3.8 公升 V8 雙渦輪增壓（平面曲軸）：737 匹馬力（542 kW）／ 7,500 rpm、720 Nm ／ 4,000～7,000 rpm
 *   電動馬達：179 匹馬力（132 kW）、260 Nm；合計 916 匹馬力（674 kW）、900 Nm
 *   7 速雙離合變速箱、後輪驅動、碳陶瓷煞車；前輪 245/35 R19、後輪 315/30 R20；電子限速 350 km/h
 *   主動空力：可以升降、改變角度的後尾翼（競賽模式升高 300 mm、車身降低 50 mm）、DRS、空氣煞車、前方的主動襟翼
 *
 * 外型、內裝都是用程式自己建模的致敬造型；車上的標誌、文字、車牌都是原創的。
 */

/** 齒比（近似值）：1～7 檔、倒檔、最終傳動比 */
const GEARS = [3.23, 2.19, 1.62, 1.3, 1.05, 0.85, 0.67];

/**
 * 引擎扭力曲線（渦輪全增壓）[轉速 rpm, 扭力 Nm]：4,000～7,000 rpm 都有 720 Nm 左右，7,500 rpm 時約 542 kW。
 * 沒有增壓（渦輪還沒轉起來）時只有 BASE_SHARE 的扭力 → 電動馬達補上這段落差（扭力填補）。
 */
const TORQUE = [
  [0, 170],
  [800, 230],
  [1000, 260],
  [1500, 340],
  [2000, 430],
  [2500, 530],
  [3000, 620],
  [3500, 690],
  [4000, 720],
  [5000, 722],
  [6000, 718],
  [7000, 705],
  [7500, 690],
  [8000, 650],
  [8500, 590],
  [9000, 420],
];

export const P1_DRIVETRAIN = {
  idle: 950, // 熱車怠速
  coldIdle: 1250, // 冷車剛發動時的怠速
  limiter: 8500, // 斷油轉速
  redline: 8250, // 轉速表紅區開始
  gears: GEARS,
  reverse: 2.9,
  final: 3.31,
  efficiency: 0.9, // 雙離合變速箱的傳動效率
  wheelRadius: 0.3485, // 後輪滾動半徑（315/30 R20）
  mass: 1570, // 含駕駛與油水的車重（公斤）
  engineInertia: 0.21, // V8 平面曲軸＋輕量飛輪：空檔催油時轉速爬得很快
  motorInertia: 0.06, // 純電行駛時（引擎不轉）輸入軸的轉動慣量
  grip: 1.12, // 後輪驅動的抓地係數（起步最大約 1.12 G）
  rolling: 0.15,
  torque: TORQUE,
  baseShare: 0.5, // 沒有增壓時的扭力比例
  boostFrom: 1400, // 渦輪開始有增壓的轉速
  boostFull: 3700, // 全增壓的轉速
  spoolUp: 0.55, // 渦輪轉起來的時間常數（秒）：渦輪遲滯
  spoolDown: 0.16,
  motor: { torque: 260, power: 132000, efficiency: 0.9, regenPower: 60000, maxRpm: 10500 },
  battery: { capacity: 7.2e6, charge: 16000 }, // 遊戲用的電池容量（焦耳）：全力放電約 1 分鐘；引擎充電功率（瓦）
};

export const P1_SPEC = {
  kind: 'car',
  custom: 'p1', // 這台車有自己的完整 3D 模型（不放進一般車輛的批次繪製）
  label: 'V8 油電超跑',
  length: 4.588,
  width: 1.946,
  height: 1.188,
  wheelbase: 2.67,
  track: 1.63,
  frontAxle: -1.294, // 前軸在車身中心前方 1.29 公尺（前懸 1.0、後懸 0.918）
  rearAxle: 1.376,
  trackFront: 1.658,
  trackRear: 1.604,
  wheelRadius: 0.338, // 物理用的平均值；前後輪各自的大小見下面
  wheelRadiusFront: 0.327,
  wheelRadiusRear: 0.3485,
  wheelWidth: 0.28,
  wheelWidthFront: 0.245,
  wheelWidthRear: 0.315,
  rimRadiusFront: 0.2413, // 19 吋
  rimRadiusRear: 0.254, // 20 吋
  eyeHeight: 0.97,
  headlightHeight: 0.6,
  mass: 1.05, // 和其他車相比的重量（撞擊用；一般轎車是 1）
  maxSteer: 0.58,
  steerFalloff: 26,
  grip: 10.8, // 輪胎側向抓地力（一般車是 9）
  maxLateralAccel: 19.2, // 過彎最大側向加速度；主動空力的下壓力會再加上去（Vehicle.aeroGrip）
  brakeDecel: 16.5, // 碳陶瓷煞車：約 1.7 G（高速時尾翼變成空氣煞車再多一點）
  airDrag: 0.00026, // 空氣阻力（尾翼收起時；DRS、尾翼角度會改變，見 Vehicle.aeroDrag）
  accel: 1,
  topSpeed: 1,
  speedoMax: 360,
  share: { parked: 0, traffic: 0 }, // 不會隨機出現在路邊或車流裡，只有玩家這一台
  color: '#ff5a0a', // 火山橘（金屬漆）
  plate: 4,
  drivetrain: P1_DRIVETRAIN,
};
