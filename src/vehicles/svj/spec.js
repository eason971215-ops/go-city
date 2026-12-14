/**
 * 玩家的 V12 超跑（原創車款，沒有任何真實廠牌的名稱或標誌）：尺寸、重量與傳動系統。
 *
 * 數值參考同級 V12 中置引擎超跑的公開資料（近似值），讓外型比例、加速、極速和引擎轉速都合理：
 *   車長 4,943 mm、車寬 2,098 mm（不含後照鏡）、車高 1,136 mm、軸距 2,700 mm
 *   6.5 公升自然進氣 60 度 V12：770 匹馬力（566 kW）／ 8,500 rpm、720 Nm ／ 6,750 rpm、8,700 rpm 斷油
 *   7 速單離合器自手排、四輪驅動、碳陶瓷煞車；前輪 255/30 ZR20、後輪 355/25 ZR21
 *
 * 外型是用程式自己建模的致敬造型。車上的標誌、文字、車牌都是原創的，沒有使用原廠的商標。
 */

/** 齒比（近似值）：1～7 檔、倒檔、最終傳動比 */
const GEARS = [3.909, 2.438, 1.81, 1.458, 1.185, 0.967, 0.844];

/** 扭力曲線 [轉速 rpm, 扭力 Nm]：6,750 rpm 最大 720 Nm，8,500 rpm 時約 566 kW */
const TORQUE = [
  [0, 220],
  [800, 300],
  [1000, 330],
  [2000, 450],
  [3000, 530],
  [4000, 600],
  [5000, 660],
  [6000, 700],
  [6750, 720],
  [7500, 690],
  [8000, 665],
  [8500, 636],
  [8700, 610],
  [9200, 480],
];

export const SVJ_DRIVETRAIN = {
  idle: 1000, // 熱車怠速
  coldIdle: 1300, // 冷車剛發動時的怠速
  limiter: 8700, // 斷油轉速
  redline: 8500, // 轉速表紅區開始
  gears: GEARS,
  reverse: 2.929,
  final: 2.867,
  efficiency: 0.88, // 傳動效率
  wheelRadius: 0.355, // 後輪滾動半徑（公尺）
  mass: 1700, // 含駕駛與油水的車重（公斤）
  engineInertia: 0.35, // 引擎轉動慣量（kg·m²）：越小空檔催油時轉速爬得越快
  grip: 1.15, // 四輪驅動的抓地係數（起步最大約 1.15 G）
  rolling: 0.15, // 滾動阻力（m/s²）
  torque: TORQUE,
};

export const SVJ_SPEC = {
  kind: 'car',
  custom: 'svj', // 這台車有自己的完整 3D 模型（不放進一般車輛的批次繪製）
  label: 'V12 超跑',
  length: 4.943,
  width: 2.098,
  height: 1.136,
  wheelbase: 2.7,
  track: 1.7,
  frontAxle: -1.3865, // 前軸在車身中心前方 1.39 公尺（前懸 1.085、後懸 1.158）
  rearAxle: 1.3135,
  trackFront: 1.72,
  trackRear: 1.68,
  wheelRadius: 0.345, // 物理用的平均值；前後輪各自的大小見下面
  wheelRadiusFront: 0.33,
  wheelRadiusRear: 0.355,
  wheelWidth: 0.3,
  wheelWidthFront: 0.255,
  wheelWidthRear: 0.355,
  rimRadiusFront: 0.254, // 20 吋
  rimRadiusRear: 0.267, // 21 吋
  eyeHeight: 0.95,
  headlightHeight: 0.62, // 頭燈離地高度（晚上那盞真的聚光燈用）
  mass: 1.15, // 和其他車相比的重量（撞擊用；一般轎車是 1）
  maxSteer: 0.58,
  steerFalloff: 26,
  grip: 10.5, // 輪胎側向抓地力（一般車是 9）
  maxLateralAccel: 19, // 過彎最大側向加速度（一般車 18；遊戲手感比真車再穩一點）
  brakeDecel: 17.5, // 碳陶瓷煞車＋下壓力：約 1.8 G
  airDrag: 0.00028, // 空氣阻力（極速約 350 km/h）
  accel: 1,
  topSpeed: 1,
  speedoMax: 360,
  share: { parked: 0, traffic: 0 }, // 不會隨機出現在路邊或車流裡，只有玩家這一台
  color: '#7cc42a', // 螳螂綠（亮黃綠色珍珠烤漆）
  plate: 4,
  drivetrain: SVJ_DRIVETRAIN,
};
