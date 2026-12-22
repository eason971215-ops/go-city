/**
 * GO CITY 遊戲設定
 *
 * 想調整手感、城市大小或畫質時，優先修改這個檔案，
 * 其他程式都會從這裡讀取數值。
 */
export const CONFIG = {
  /** 世界亂數種子：同一個種子永遠產生同一座城市（之後做多人連線時，大家看到的城市才會一致） */
  seed: 20261212,

  player: {
    radius: 0.35, // 角色碰撞半徑（公尺）
    height: 1.8, // 角色身高（公尺）
    eyeHeight: 1.65, // 眼睛高度（第一人稱相機位置）
    walkSpeed: 4.5, // 走路速度（公尺/秒）
    runSpeed: 9.5, // 奔跑速度（按住 Shift）
    groundAcceleration: 55, // 地面上的加速度，越大越靈敏
    airAcceleration: 10, // 空中的控制力
    jumpSpeed: 6.2, // 起跳速度
    gravity: 20, // 重力（比真實世界大一點，跳躍手感比較俐落）
    stepHeight: 0.45, // 可以直接走上去的高度（例如人行道邊緣）
    coyoteTime: 0.12, // 剛離開地面時仍可起跳的寬限時間（秒）
    jumpBufferTime: 0.14, // 落地前提早按跳躍的緩衝時間（秒）
    mouseSensitivity: 0.0022, // 滑鼠靈敏度
  },

  camera: {
    fov: 72, // 視野角度
    runFovBoost: 6, // 奔跑時視野稍微變寬，增加速度感
    near: 0.1,
    far: 4000,
    headBob: true, // 第一人稱走路時鏡頭輕微晃動
    defaultView: 'third', // 'third' 第三人稱｜'first' 第一人稱；遊戲中按 V 切換
    thirdPerson: {
      distance: 4.2, // 鏡頭與角色的距離（公尺）
      pivotHeight: 1.5, // 鏡頭繞著角色身上這個高度轉
      minDistance: 0.6, // 被牆擋住時，鏡頭最近可以拉到多近
      pitchMin: -1.15, // 最多往下看（弧度）
      pitchMax: 0.6, // 最多往上看（弧度）
    },
    vehicle: {
      distance: 6.2, // 開車時鏡頭在車後方多遠
      height: 1.45, // 鏡頭看向車子的高度
      pitch: -0.16, // 預設稍微往下看
      speedPullback: 0.05, // 車速越快鏡頭拉得越遠（每 1 m/s 多 5 公分）
      speedFovBoost: 12, // 接近極速時視野變寬幾度，增加速度感
      cockpitFov: 64, // 駕駛座視角的視野角度（比走路窄一點，儀表板和後照鏡才不會變形）
      cockpitPitch: -0.05, // 駕駛座視角稍微往下看，看得到儀表板
      mirrors: true, // 駕駛座視角的後照鏡有沒有畫面（畫質「低」以下會自動關掉）
    },
  },

  /** 開車手感（單位：公尺、秒）。數字改大改小試試看，存檔後畫面會自動重新整理 */
  vehicle: {
    maxSpeed: 44, // 極速（公尺/秒，44 ≈ 158 km/h；實際還會受空氣阻力影響）
    reverseSpeed: 9, // 倒車極速
    engineAccel: 10, // 起步加速度，越大起步越猛
    brakeDecel: 18, // 煞車減速度
    handbrakeDecel: 5, // 手煞車額外的減速
    coastDecel: 1.4, // 放開油門時慢慢減速（滾動阻力 + 引擎煞車）
    parkedBrake: 9, // 停在路邊的車被撞時，多快停下來
    airDrag: 0.0012, // 空氣阻力，速度越快阻力越大
    maxSteer: 0.62, // 低速時前輪最大轉角（弧度）
    steerSpeed: 3.2, // 方向盤轉動的快慢
    steerFalloff: 22, // 車速越快，前輪能轉的角度越小（高速比較穩）
    grip: 9, // 輪胎抓地力：越大過彎越穩
    handbrakeGrip: 1.3, // 拉手煞車時的抓地力：越小越容易甩尾
    parkedGrip: 14, // 停放的車被撞時，側向有多難推動
    maxLateralAccel: 18, // 過彎最大側向加速度，限制高速急轉
    restitution: 0.15, // 撞擊反彈程度（0 = 完全不反彈）
    friction: 0.35, // 擦撞牆面時的摩擦
    enterDistance: 1.4, // 離車身多近可以按 F 上車（公尺）
    exitSpeed: 2.5, // 車速低於這個值才下車；太快時會先自動煞車（公尺/秒）
  },

  traffic: {
    parkedCars: 110, // 路邊停放的車輛數量（另外出生點旁邊固定有一台）
    drivewayCars: 40, // 郊區住宅車道上停的車
    carCount: 56, // 路上行駛的汽車數量（只在玩家附近出現，離太遠的會被移到玩家附近）
    scooterCount: 30, // 路上行駛的機車數量（靠車道右側騎，不上高速公路）
    parkedScooterRows: 16, // 路邊有幾格是一整排停好的機車
    laneOffset: 2.1, // 車道中心離道路中線多遠（公尺）
    cruiseSpeed: 12, // 一般行駛速度（公尺/秒，12 ≈ 43 km/h；每台車會有一點差異）
    highwaySpeed: 26, // 高速公路上的行駛速度（26 ≈ 94 km/h；彎道會自動減速）
    rightTurnSpeed: 4.2, // 右轉時的速度（公尺/秒）
    leftTurnSpeed: 5, // 左轉時的速度（只在 T 字路口和轉角左轉）
    spawnMin: 70, // 新的車會出現在離玩家這個距離以外、玩家看不到的地方
    spawnMax: 170,
    despawnRadius: 210, // 超過這個距離、玩家又看不到的車，會被移到玩家附近
    despawnFar: 340, // 超過這個距離一律移走
    signals: {
      green: 14, // 綠燈秒數
      greenMain: 26, // 真實地圖：主要道路的綠燈秒數（交叉的小路用 green）
      yellow: 3, // 黃燈秒數
      allRed: 2, // 兩個方向都是紅燈的秒數（讓路口淨空）
    },
  },

  pedestrians: {
    count: 80, // 人行道上的行人數量（只在玩家附近出現，走遠的會換到玩家附近）
    walkSpeed: [1.1, 1.6], // 走路速度範圍（公尺/秒）
    runSpeed: [3.6, 4.6], // 被嚇到時逃跑的速度範圍
    spawnMin: 35, // 新的行人出現在離玩家這個距離以外、玩家看不到的地方
    spawnMax: 110,
    despawnRadius: 130, // 超過這個距離、玩家又看不到的行人，會換到玩家附近
    despawnFar: 190, // 超過這個距離一律換位置
  },

  city: {
    blocksX: 16, // 東西方向的街區數（整座城市，含郊區）
    blocksZ: 16, // 南北方向的街區數
    downtownBlocks: 10, // 中間 10 × 10 個街區是高樓林立的市中心；外面一圈是高速公路綠帶，再外面是郊區住宅
    blockSize: 64, // 每個街區的邊長（含人行道，公尺）
    roadWidth: 12, // 道路寬度（公尺）
    sidewalkWidth: 4, // 人行道寬度（公尺）
    curbHeight: 0.15, // 人行道高出路面的高度（公尺）
  },

  terrain: {
    size: 6000, // 地形總邊長（公尺）
    segments: 256, // 地形網格精細度
    flatMargin: 40, // 城市外圍保持平坦的寬度
  },

  world: {
    map: 'xinyi', // [預設地圖] 'xinyi' 真實的台北信義區（OpenStreetMap，2026-12-20 起是預設）｜'grid' 棋盤式虛構城市（網址加 ?map=grid）
    playableMargin: 350, // 玩家可以走出城市邊界多遠
    forestTreeCount: 2800, // 城市外圍樹林的樹木數量
    forestRange: 700, // 樹林從城市邊緣往外延伸的距離
  },

  time: {
    startHour: 15.5, // 遊戲開始時是幾點（15:30，玩幾分鐘就會看到夕陽和夜景）
    dayLength: 1200, // 遊戲裡的一天等於現實幾秒（1200 秒 = 20 分鐘，遊戲裡 1 小時 = 50 秒）
    fastForward: 60, // 按住 T 時時間加快幾倍
  },

  weather: {
    start: 'clear', // 一開始的天氣：clear 晴天、cloudy 陰天、rain 下雨、storm 暴風雨（之後會自動變化，按 R 可以切換）
  },

  environment: {
    sunElevation: 38, // 太陽仰角（度）
    sunAzimuth: 145, // 太陽方位角（度）
    fogColor: '#b4c8dc',
    fogDensity: 0.00055,
    exposure: 0.6, // 整體曝光
  },

  graphics: {
    maxPixelRatio: 1.5, // 高解析度螢幕最多使用的像素比例
    shadowDistance: 130, // 陰影覆蓋玩家周圍的範圍（公尺）
    adaptiveQuality: true, // 影格率太低時自動降低畫質
  },
};
