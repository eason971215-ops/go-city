import { PerspectiveCamera, Scene, Timer, Vector3 } from 'three';
import { CONFIG } from '../config.js';
import { createRenderer } from './Renderer.js';
import { Input } from './Input.js';
import { QualityManager } from './QualityManager.js';
import { Environment } from '../world/Environment.js';
import { World } from '../world/World.js';
import { curbOffset, planDrivewayCars, planParkedCars } from '../world/city/Parking.js';
import { CharacterMotor } from '../physics/CharacterMotor.js';
import { Player } from '../player/Player.js';
import { Swimming } from '../player/Swimming.js'; // [游泳]
import { WaterSystem } from '../world/water/WaterSystem.js'; // [水面]
import { WaterEffects } from '../world/water/WaterEffects.js';
import { CharacterModel } from '../player/CharacterModel.js';
import { PLAYER_RIDER, VehicleSystem } from '../vehicles/VehicleSystem.js';
import { Cockpit } from '../vehicles/Cockpit.js';
import { PlayerCar } from '../vehicles/svj/PlayerCar.js'; // [V12 超跑] 玩家的超跑：引擎、儀表、車燈、引擎聲、重生
import { P1Car, P1_COLOR } from '../vehicles/p1/P1Car.js'; // [P1 超跑] 玩家的 V8 油電超跑：油電系統、主動尾翼、蝴蝶門、儀表、聲音
import { RoadNetwork } from '../traffic/RoadNetwork.js';
import { TrafficLights } from '../traffic/TrafficLights.js';
import { TrafficSystem, planTrafficCars } from '../traffic/TrafficSystem.js';
import { PedestrianSystem } from '../pedestrians/PedestrianSystem.js';
import { OsmPedestrianSystem, OsmWalks } from '../pedestrians/OsmPedestrianSystem.js';
import { RegionWalks } from '../pedestrians/RegionWalks.js';
import { OsmRoadNetwork } from '../traffic/OsmRoadNetwork.js';
import { keepOffPits } from '../traffic/pitLanes.js'; // [北台灣隧道]
import { clearTracks } from '../world/xinyi/clearTracks.js'; // [車流]
import { RegionLanes } from '../traffic/RegionLanes.js'; // [北台灣]
import { markLowLanes } from '../world/region/lowDecks.js'; // [北台灣]
import { RegionSignals } from '../traffic/RegionSignals.js'; // [北台灣]
import { DayNight } from '../world/DayNight.js';
import { NightLights } from '../world/NightLights.js';
import { Weather } from '../world/Weather.js';
import { Minimap } from '../ui/Minimap.js';
import { BigMap } from '../ui/BigMap.js'; // [地圖導航] 按 M 打開的全螢幕地圖
import { Navigation } from '../game/Navigation.js'; // [地圖導航] 沿著道路的導航（GPS）
import { Autopilot } from '../game/Autopilot.js'; // [自動駕駛] 地圖選好目的地後，車子照 NPC 的開法自己開過去
import { TouchControls, wantsTouch } from '../ui/TouchControls.js'; // [手機觸控] 手機、平板的搖桿與按鈕
import { RedeemPanel } from '../ui/RedeemPanel.js'; // [兌換碼] 開始／暫停畫面的「兌換碼」：輸入兌換碼領獎勵
import { AccountPanel } from '../ui/AccountPanel.js'; // [雲端帳號] 暫停畫面的「帳號」：用代碼登入，換裝置接著玩
import { KeyBindPanel } from '../ui/KeyBindPanel.js'; // [自定義按鍵] 暫停畫面的「自定義按鍵」
import { SettingsPanel } from '../ui/SettingsPanel.js'; // [設定] 開始／暫停畫面的「設定」：音量、畫質、FPS 上限、視野、靈敏度、兌換碼
import { Phone } from '../ui/Phone.js'; // [手機] GO Phone（K）：打工、短片、地圖、電話、兌換碼、設定
import { LiveWeather, WEATHER_CREDIT, taipeiNow } from '../world/LiveWeather.js'; // [即時天氣] 台北現在的時間和天氣
import { ParkedCars } from '../traffic/ParkedCars.js';
import { planOsmParking } from '../world/xinyi/OsmParking.js';
import { drawXinyiMinimap } from '../world/xinyi/OsmMinimap.js';
import { CURB, ROAD_SURFACE_Y } from '../world/xinyi/OsmRoads.js';
import { MissionSystem } from '../missions/MissionSystem.js';
import { TransitSystem } from '../transit/TransitSystem.js'; // [交通] 搭捷運：路上的出入口按 E 進站，選目的地坐車
import { JobSystem } from '../jobs/JobSystem.js'; // [打工] 信義區的打工（J）：計程車、外送、快遞、公車，和沿真實道路的送貨／競速任務
import { AudioSystem } from '../audio/AudioSystem.js';
import { FirstPersonRig } from '../camera/FirstPersonRig.js';
import { ThirdPersonRig } from '../camera/ThirdPersonRig.js';
import { VehicleRig } from '../camera/VehicleRig.js';
import { circleVsObb } from '../physics/obb.js';
import { SaveGame } from '../game/SaveGame.js';
import { PlayerLife } from '../game/PlayerLife.js';
import { Shops, formatMoney } from '../game/Shops.js';
import { Menu } from '../ui/Menu.js';
import { InteriorSystem } from '../interiors/InteriorSystem.js';
import { findHome, pickHome, isApartment, HOME_RULE } from '../game/Home.js';
import { findOutfit, lookColors } from '../game/Outfits.js';
import { Garage } from '../game/Garage.js'; // [消費] 車行、機車行買的車
import { Belongings } from '../game/Belongings.js'; // [我的東西]
import { missingHome, restoreHomes } from '../game/farHomes.js'; // [北台灣] 在信義區外面買的房子
import { farParking } from '../world/region/farCurb.js'; // [北台灣] 自己的車在信義區外面停哪裡
import { Teleporter } from '../game/Teleporter.js'; // [傳送陣] 兌換碼的傳送陣：在大地圖點哪裡就傳送到哪裡
import { OnlineShop } from '../game/OnlineShop.js'; // [網購]
import { Festivals } from '../game/Festivals.js'; // [節日活動] 跨年煙火
import { Multiplayer } from '../net/Multiplayer.js'; // [多人連線]
import { CameraMode, Flashlight } from '../ui/CameraApp.js'; // [相機] 手機拍照、錄影、手電筒
import { Boarding } from '../vehicles/Boarding.js'; // [上下車] 上車、下車、搶車、綁架的動作
import { PoliceSystem } from '../police/PoliceSystem.js'; // [警察] 通緝星等、罰單簡訊、警車追捕、搶劫、綁架
import { seatsFor, seatLabel, seatEye } from '../vehicles/Seats.js'; // [座位] 駕駛座、副駕駛座、後座
import { Skydive } from '../player/Skydive.js'; // [跳傘] 從飛機上跳下來、打開降落傘
import { WeaponSystem } from '../weapons/WeaponSystem.js'; // [武器] 刀、球棒、手槍、衝鋒槍；目擊者報警才通緝

const MAX_FRAME_TIME = 0.1; // 單格畫面最多模擬 0.1 秒，避免卡頓後角色瞬移
const PAUSED_FRAME_INTERVAL = 1 / 30; // 暫停時降低繪製頻率，節省電力
const STATS_INTERVAL = 0.25;
const STARTER_CAR_TYPE = 'svj'; // [V12 超跑] 出生點旁那台車：玩家的 V12 超跑（每次重生都會停在附近）
const STARTER_CAR_COLOR = '#7cc42a'; // 螳螂綠
const HIDE_CHARACTER_DISTANCE = 0.9; // 第三人稱鏡頭被牆擋到太近時，暫時隱藏角色

// 生命值與店家
const DOOR_REACH = 2.5; // 離店門口多近可以按 E
const CAR_HIT_SPEED = 2.5; // 車子以超過這個速度（公尺/秒）撞到走路的玩家才會受傷
const CAR_HIT_DAMAGE = 6; // 撞擊速度每多 1 公尺/秒扣幾點（約 36 km/h 撞到扣一半）
const FALL_SAFE_SPEED = 11; // 落地時往下的速度超過這個（大約從 3 公尺高摔下來）才會受傷
const FALL_DAMAGE = 7;
const CRASH_SAFE_IMPACT = 7; // 開車撞擊速度超過這個（約 25 km/h）才會受傷
const CRASH_DAMAGE = 2.5; // 騎機車沒有車殼保護，加倍
const KNOCKDOWN_FINE = 600; // 開車撞倒行人的罰單
const HOSPITAL_FEE = 1000; // 昏倒送醫的醫藥費（最多扣光身上的現金，存款不會被扣）
const WASTED_RESPAWN = 1.8; // 昏倒後畫面全暗時，把玩家送到醫院
const WASTED_END = 3.6; // 畫面亮回來
const FADE_OUT = 0.3; // 進出建築：畫面先變黑（秒）
const FADE_IN = 0.15; // 換好場景之後過多久可以再動
const OUTSIDE_WAIT = 20; // [北台灣] 走出建築：外面的地圖還沒載入時最多等幾秒（畫面先黑著）
const OUTSIDE_NOTE = 2; // 等這麼久就告訴玩家

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** 地圖資料裡的名稱放進 HTML 之前要先跳脫（資料來自網路，不能信任） */
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

/** 讓瀏覽器有機會把載入進度畫到螢幕上（分頁在背景時也不會卡住） */
function waitForPaint() {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    requestAnimationFrame(() => setTimeout(finish, 0));
    setTimeout(finish, 150);
  });
}

const WATER_MIRROR = [{ scale: 0.5, every: 2 }, { scale: 0.35, every: 3 }, { scale: 0 }, { scale: 0 }]; // [水面] 高、中畫質：水面倒映岸上的建築；低畫質只倒映天空

/**
 * 遊戲主體：建立場景、串接各個系統，並執行每一格畫面的更新。
 *
 * 兩種狀態：
 *   onFoot  走路（第一或第三人稱）
 *   driving 開車（追車或駕駛座視角）
 *
 * 每格畫面的順序：讀取輸入 → 紅綠燈與 AI 司機 → 更新玩家或車輛 → 行人 → 更新鏡頭與角色 → 更新環境 → 繪製
 */
const _seatVec = new Vector3(); // [座位]

export class Game {
  constructor({ container, hud, config = CONFIG, storage, account = null }) {
    this._storage = storage; // [雲端帳號] 存檔放在哪裡（main.js 先看過雲端）
    this.account = account; // [雲端帳號]
    this.container = container;
    this.hud = hud;
    // [手機觸控] 手機、平板：用搖桿和按鈕操作（開始畫面也換成觸控的玩法說明）
    this.touchMode = wantsTouch();
    if (this.touchMode) document.getElementById('app')?.classList.add('is-touch');
    this.config = config;
    this.playing = false;

    this.mode = 'onFoot'; // 'onFoot' 走路｜'driving' 開車
    this.view = config.camera.defaultView === 'first' ? 'first' : 'third'; // 按 V 切換
    this.vehicle = null; // 正在開的車
    this.clock = 0; // 遊戲時間（秒，暫停時不會走）：紅綠燈用

    this._intent = { forward: 0, right: 0, run: false, jump: false };
    this._trafficContext = { focus: null, playerCar: null, camera: null, pedestrians: [] };
    this._pedestrianContext = { focus: null, player: null, playerOnFoot: true, cars: null, camera: null };
    this._nearbyVehicle = null;
    this._exitPending = false;
    this.seat = 'driver'; // [座位] 'driver' 駕駛座、'front' 副駕駛座、'rear' 後座（坐公車也是 'rear'）
    this._seatEye = [0, 0, 0]; // [座位]
    this._prompt = null;
    this._shadowFocus = new Vector3();
    this._lightFocus = new Vector3();
    this._missionStatus = { x: 0, z: 0, driving: false, speed: 0 };
    this.audio = new AudioSystem(); // 玩家第一次點擊「開始」時才真的啟動（瀏覽器的規定）
    this._audioState = { playing: false, driving: false, speed: 0, throttle: 0, skid: 0, horn: false, rain: 0, wind: 0, night: 0, traffic: 0, pitch: 1 };
    this._cockpitInfo = { clock: '', weather: '', temperature: 27, night: 0 };
    this._crashTimes = new Map();
    this._lastStrikes = 0;
    this._lastKnockdowns = 0;
    this._lastSteps = 0;
    this._statsTimer = 0;
    this._pausedTimer = 0;
    this._lastUnlockTime = -Infinity;
    this._onResize = this._onResize.bind(this);

    this.day = 0; // 遊戲裡過了幾天（拜拜、領補助一天一次）
    // [即時天氣] 時間、天氣要不要跟著台北現在（一開始都要；按住 T 快轉、睡覺會關掉時間的，按 R 會關掉天氣的，按 Y 全部打開）
    this.sync = { time: true, weather: true };
    this._liveWeatherSeen = false;
    this._nearbyDoor = null; // 附近可以按 E 的店家門口
    this._wasted = null; // 昏倒送醫的過程：{ timer, respawned }
    this._nearCars = [];
    this._carHit = { nx: 0, nz: 0, depth: 0, px: 0, pz: 0 };
    this._transition = null; // 進出建築的淡出淡入：{ timer, action, done }
    this._outdoor = null; // 進門前的碰撞設定（出門時換回來）
    this._roomYaw = 0; // 室內的方向換算成外面世界的方向（小地圖用）
    this._doorPoint = { x: 0, y: 0, z: 0 };
    this._home = null; // 玩家的家（world.doors 裡的一個門；棋盤城市沒有）
    this._welcome = null; // 第一次按「開始」時顯示的提示（家在哪裡）
    this._carsDue = []; // [北台灣] 要停到家附近的車，等那裡的街道載入
  }

  async start() {
    const { hud, config } = this;
    const step = async (progress, text) => {
      hud.setLoading(progress, text);
      await waitForPaint();
    };

    // 存檔、錢與生命值、店家選單（關掉網頁再打開，錢和生命值都還在）
    this.save = new SaveGame(this._storage);
    if (this.account) this.save.onFlush = (text) => this.account.noteSaved(text); // [雲端帳號]
    this.life = new PlayerLife({ save: this.save, hud, onWasted: () => this._onWasted() });
    this.menu = new Menu(document.getElementById('menu'));
    this.shops = new Shops({
      life: this.life,
      menu: this.menu,
      hud,
      audio: this.audio,
      seed: config.seed + 1501,
      hooks: {
        day: () => this.day,
        advanceHours: (hours) => this._advanceHours(hours),
        sleepUntil: (hour) => this._sleepUntil(hour),
        // 自己的家：睡覺存檔、看新聞、換衣服、叫車
        saveNow: () => this.save.flush(),
        clock: () => this.dayNight.label,
        news: () => this._newsText(),
        wear: (id) => this._wear(id),
        summonCar: () => this._summonCar(),
        summonP1: () => this._summonP1(), // [P1 超跑] 鑰匙架：叫 V8 油電超跑
        // [消費] 美髮、配件換造型；車行買的車；買房子搬家；101 觀景台
        restyle: () => this._applyLook(),
        garage: () => this.garage,
        moveHome: (door) => this._moveHome(door),
        belongings: () => this.belongings, // [我的東西]
        enterRoom: (door, variant) => this._enterRoom(door, variant),
        transit: () => this.transit, // [交通] 捷運站裡的加值機、月台、車廂
        police: () => this.police, // [警察] 銀行、商店的櫃台可以「搶劫」
        weapons: () => this.weapons, // [武器] 武器行的櫃台
      },
    });

    await step(0.02, '啟動 3D 繪圖引擎…');
    this.renderer = createRenderer(this.container, config.environment);
    this.renderer.domElement.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      this.renderer.setAnimationLoop(null);
      hud.showError('顯示卡資源被系統中斷了，請重新整理頁面（F5）。');
    });
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(config.camera.fov, 1, config.camera.near, config.camera.far);
    this.quality = new QualityManager({
      maxPixelRatio: config.graphics.maxPixelRatio,
      adaptive: config.graphics.adaptiveQuality,
      onChange: () => this._applyQuality(),
    });
    if (this.touchMode) this.quality.index = TouchControls.QUALITY; // [手機觸控] 手機、平板從「低」畫質開始（很順的話會自動調高）

    await step(0.08, '建立天空、太陽與環境光…');
    this.environment = new Environment({
      scene: this.scene,
      renderer: this.renderer,
      config: config.environment,
      shadowDistance: config.graphics.shadowDistance,
    });
    this._applyQuality();
    window.addEventListener('resize', this._onResize);
    // [手機觸控] 轉螢幕、從別的 App 切回來：有些手機的瀏覽器過一下子才給正確的畫面大小，晚一點再量一次
    const resizeLater = () => [150, 500].forEach((ms) => setTimeout(this._onResize, ms));
    window.addEventListener('orientationchange', resizeLater);
    document.addEventListener('visibilitychange', () => !document.hidden && resizeLater());
    document.addEventListener('fullscreenchange', resizeLater);

    this.world = new World({
      scene: this.scene,
      config,
      anisotropy: Math.min(8, this.renderer.capabilities.getMaxAnisotropy()),
    });
    await this.world.build((progress, text) => step(0.12 + progress * 0.74, text));
    if (this.world.region) this.renderer.localClippingEnabled = true; // [北台灣] 信義區的東西只畫在信義區範圍裡（外面是北台灣的格子）
    if (this.world.map) {
      const houses = this.world.region ? ' · 部分房子：3D-GloBFP（Che et al. 2024，CC BY 4.0）' : ''; // [北台灣] OpenStreetMap 沒有的房子（授權規定要標示）
      hud.setMap(`${this.world.map.name}（真實街道與地形）`, `${this.world.map.attribution}${houses} · 地形：AWS Terrain Tiles`);
    }
    hud.setDoorsAvailable(Boolean(this.world.doorIndex)); // 有店家門口的地圖才顯示 E 鍵說明

    await step(0.87, '停放路邊車輛、安排車流、紅綠燈與行人…');
    const { world } = this;
    const collision = world.collision;
    const groundHeightAt = (x, z, maxTop) => world.groundHeightAt(x, z, maxTop); // maxTop：[北台灣隧道]
    const spawn = world.spawnPoint;
    // 玩家的家：每次打開遊戲都從家門口出發（第一次玩時在出生點附近隨機給一間住宅）
    this._home = world.doorIndex ? this._setupHome(spawn) : null;
    if (this._home?.region) await this._loadAround(this._home, () => step(0.87, '讀取你家附近的地圖…')); // [北台灣] 家在信義區外面
    const start = this._home
      ? this._doorSpot(this._home)
      : { x: spawn.x, y: collision.topAt(spawn.x, spawn.z, 1, groundHeightAt(spawn.x, spawn.z)), z: spawn.z, yaw: spawn.yaw };
    const traffic = config.traffic;
    this.vehicles = new VehicleSystem({
      scene: this.scene,
      collision,
      groundHeightAt,
      bounds: world.roamBounds ?? world.playBounds, // [北台灣] 可以開出信義區
      config: config.vehicle,
    });
    const { highway } = world;
    const xinyi = world.mapName === 'xinyi';
    // [P1 超跑] 方格地圖：V8 油電超跑停在 V12 超跑前面（路邊停車要讓開這個位置）；真實地圖等一下停到附近的路邊
    const p1Spot = xinyi ? null : { x: spawn.roadX + curbOffset(config.city.roadWidth, 'p1'), z: spawn.z - 13.6, radius: 7 };
    let parked;
    if (xinyi) {
      // 真實地圖：巷子兩旁停汽車、大馬路人行道停一排排機車；出生點旁邊固定停一台車
      parked = planOsmParking(world.graph, world.footprints, {
        count: traffic.parkedCars,
        seed: config.seed + 303,
        starter: spawn.starter ? { type: STARTER_CAR_TYPE, color: STARTER_CAR_COLOR, ...spawn.starter } : null,
        keepClear: this._home ? [spawn, start] : [spawn], // 出生點、家門口不停車
        scooterRows: traffic.parkedScooterRows ?? 0,
        center: start, // [路寬] 先停滿玩家附近的停車格
      });
    } else {
      parked = planParkedCars(world.layout, {
        count: traffic.parkedCars,
        seed: config.seed + 303,
        // 出生點左前方路邊固定停一台車，一開始就能上車
        starter: { type: STARTER_CAR_TYPE, color: STARTER_CAR_COLOR, x: spawn.roadX + curbOffset(config.city.roadWidth, STARTER_CAR_TYPE), z: spawn.z - 7, yaw: 0 },
        // 不要擋到：玩家出生點、高架匝道的出入口、住宅車道
        keepClear: [spawn, p1Spot, ...(highway ? highway.rampFeet() : []), ...world.layout.driveways.map((d) => ({ x: d.x, z: d.z, radius: 3.6 }))], // [P1 超跑] 加上 p1Spot
        scooterRows: traffic.parkedScooterRows ?? 0,
      });
    }
    const driveway = xinyi ? [] : planDrivewayCars(world.layout, { count: traffic.drivewayCars ?? 0, seed: config.seed + 313 });
    const moving = planTrafficCars(traffic.carCount, config.seed + 505, traffic.scooterCount ?? 0);
    // [消費] 存檔裡買過的車：先一起建在地圖的角落，等一下停到家門口附近的路邊（Garage.js）
    this.garage = xinyi ? new Garage(this) : null;
    const corner = world.playBounds ?? spawn;
    const owned = this.garage ? this.garage.plan((corner.minX ?? corner.x) + 4, (corner.minZ ?? corner.z) + 4) : [];
    // [P1 超跑] V8 油電超跑：真實地圖先建在角落（等一下停到附近的路邊）
    const p1 = p1Spot ?? { x: (corner.minX ?? corner.x) + 12, z: (corner.minZ ?? corner.z) + 4 };
    this.vehicles.build([...parked, ...driveway, ...moving, ...owned, { type: 'p1', color: P1_COLOR, x: p1.x, z: p1.z, yaw: 0, pool: 'parked' }]);
    // 駕駛座視角的駕駛艙（儀表板、方向盤、後照鏡）
    this.cockpit = new Cockpit({ scene: this.scene, minimap: hud.el.minimap });
    this.playerCar = new PlayerCar(this); // [V12 超跑]
    this.p1Car = new P1Car(this); // [P1 超跑]

    if (xinyi) {
      // 真實地圖：依照真實道路的車道、路口與人行道跑車流、紅綠燈和行人
      // 燈桿四周 0.4 公尺都要是人行道（不會立在路緣上、更不會在車道上）
      const inCore = (x, z) => !world.region || (x > world.region.core.minX && x < world.region.core.maxX && z > world.region.core.minZ && z < world.region.core.maxZ);
      const onWalk = (x, z) => (inCore(x, z) ? world.sidewalks.topOffset(x, z) : world.region.streets?.topOffset(x, z) ?? -1) >= 0; // [北台灣] 外面的人行道
      const offRoad = (x, z) => !(world.roadArea?.depthFlat(x, z).depth > -0.4); // [路面] 也不能伸進任何一條路的車道
      const onSidewalk = (x, z) => offRoad(x, z) && onWalk(x, z) && onWalk(x + 0.4, z) && onWalk(x - 0.4, z) && onWalk(x, z + 0.4) && onWalk(x, z - 0.4);
      // [北台灣] 信義區邊界的切口、高架道路的匝道：接到外面的路
      const gate = (j) => world.map.edgeNodes.has(j.node) || world.map.rampNodes.has(j.node);
      this.roads = new OsmRoadNetwork(world.graph, { onSidewalk, isWalk: onWalk, gates: world.region ? gate : null });
      if (world.region) keepOffPits(this.roads, world.tunnelCuts?.quads); // [北台灣隧道] 地下道旁邊的車道讓開擋土牆
      this.roads.markParked(parked); // 被路邊停車擋住的車道，AI 不開進去
      world.stats.tracks = clearTracks(world, this.roads); // [車流] 站在車子穿過路口的路線上的路燈、樹拿掉
      if (world.lowDecks && markLowLanes(this.roads.lanes, world.lowDecks)) this.roads.refreshCore(); // [北台灣] 上面的匝道太低
      if (world.region) world.graph.elsewhere = farParking(world.region, this.roads); // [北台灣]
      this.parkedCars = new ParkedCars({ graph: world.graph, vehicles: this.vehicles, footprints: world.footprints, collision, seed: config.seed + 311 }); // [路寬] 路邊停車格
      parked.forEach((entry, k) => entry.bay && this.parkedCars.add(this.vehicles.cars[k], entry.bay));
      world.region?.streets?.listen({ add: (t) => this.parkedCars.addTile(t), remove: (t) => this.parkedCars.removeTile(t) }); // [北台灣] 信義區外面的停車格
      const lanes = world.region?.streets ? new RegionLanes({ network: this.roads, streets: world.region.streets, core: world.region.core }) : null; // [北台灣] 信義區外面的車道
      this._clearParking = () => this.vehicles.cars.forEach((car) => (car.custom || car.pool === 'owned') && this.parkedCars.clearAhead(car));
      if (this._home) this.playerCar.respawnNear(start.x, start.z); // 超跑停到家門口附近的路邊（用 [V12 超跑] 的重生方法）
      this.p1Car.respawnNear(start.x, start.z, false); // [P1 超跑] 油電超跑也停到附近的路邊（V12 超跑先停）
      this.garage.attach(start); // [消費] 買過的車也停到家門口附近（超跑先停）
      this._clearParking(); // [路寬] 自己的車前面一格空著，才開得出來
      this.trafficLights = new TrafficLights({
        scene: this.scene,
        network: this.roads,
        collision,
        heightAt: (x, z) => this.vehicles.heightAt(x, z, groundHeightAt(x, z) + 0.5), // 站在人行道上
        timing: traffic.signals,
        seed: config.seed + 404,
        low: world.lowDecks,
      });
      let walks = new OsmWalks(world.graph, this.roads, { surface: world.sidewalks, heightAt: groundHeightAt, runs: world.sidewalkRuns });
      if (world.region?.streets) {
        // [北台灣] 信義區外面的紅綠燈、行人的路線（跟著附近的街道載入、拆掉）
        const { streets, core } = world.region;
        new RegionSignals({ lights: this.trafficLights, lanes, streets, collision });
        walks = new RegionWalks({ core: walks, lanes, streets, bounds: core });
      }
      this.trafficLights.update(this.clock);
      this.traffic = new TrafficSystem({
        vehicles: this.vehicles,
        network: this.roads,
        lights: this.trafficLights,
        collision,
        highway: null,
        config: traffic,
        vehicleConfig: config.vehicle,
        seed: config.seed + 606,
      });
      this.traffic.populate(start);
      this.pedestrians = new OsmPedestrianSystem({
        scene: this.scene,
        lights: this.trafficLights,
        collision,
        config: config.pedestrians,
        seed: config.seed + 707,
        walks,
      });
      this.pedestrians.populate(start);
    } else {
      this.roads = new RoadNetwork(world.layout, { laneOffset: traffic.laneOffset });
      this.trafficLights = new TrafficLights({
        scene: this.scene,
        network: this.roads,
        collision,
        heightAt: this.vehicles.heightAt,
        timing: traffic.signals,
        seed: config.seed + 404,
      });
      this.trafficLights.update(this.clock);
      this.traffic = new TrafficSystem({
        vehicles: this.vehicles,
        network: this.roads,
        lights: this.trafficLights,
        collision,
        highway,
        config: traffic,
        vehicleConfig: config.vehicle,
        seed: config.seed + 606,
      });
      this.traffic.populate(spawn);
      this.pedestrians = new PedestrianSystem({
        scene: this.scene,
        layout: world.layout,
        roads: this.roads,
        lights: this.trafficLights,
        collision,
        config: config.pedestrians,
        seed: config.seed + 707,
      });
      this.pedestrians.populate(spawn);
    }
    this.pedestrians.onKnockDown = (ped, car) => this._onKnockDown(car);
    // 走進建築：室內場景（櫃台、提款機能做什麼由 Shops 決定）
    // [消費] 台北 101 觀景台：窗外是從 382 公尺高看出去的這座城市（world.landmark：101 的位置）
    const tower = world.landmark;
    this.interiors = new InteriorSystem({
      renderer: this.renderer,
      vehicles: this.vehicles,
      canUse: (station, door) => this.shops.hasStation(station, door),
      outdoor: this.scene,
      skyView: tower ? { x: tower.cx, y: world.groundHeightAt(tower.cx, tower.cz) + 382, z: tower.cz, hide: ['Taipei101'] } : null,
    });

    this.dayNight = new DayNight({
      scene: this.scene,
      renderer: this.renderer,
      environment: this.environment,
      windowMaterials: world.windowMaterials,
      lampMaterial: world.lampMaterial,
      config: config.time,
    });
    // [即時天氣] 存檔記得玩家用 Y 選的（預設跟著台北現在）；從台北現在的時間開始
    const liveSettings = this.save.data.settings ?? {};
    this.sync.time = liveSettings.realTime !== false;
    this.sync.weather = liveSettings.realWeather !== false;
    if (this.sync.time) this.dayNight.setHour(taipeiNow().hour);
    this.nightLights = new NightLights({
      scene: this.scene,
      streetLights: world.layout.streetLights,
      vehicles: this.vehicles,
      curbHeight: xinyi ? CURB - ROAD_SURFACE_Y : config.city.curbHeight, // 人行道比路面高多少
      streets: world.region?.streets ?? null, // [北台灣] 信義區外面的路燈
    });
    this.weather = new Weather({
      scene: this.scene,
      container: this.container,
      wetSurfaces: world.wetSurfaces,
      traffic: this.traffic,
      config: config.weather,
      seed: config.seed + 909,
    });
    // [即時天氣] 台北現在的天氣（Open-Meteo）：抓到就套用；抓不到（沒有網路）照舊用遊戲自己的天氣，之後會再試
    this.liveWeather = new LiveWeather({ onData: (data) => this._onLiveWeather(data) });
    if (this.sync.weather) this.liveWeather.refresh(); // 玩家關掉同步（Y）時不抓

    await step(0.86, '畫小地圖、安排任務…');
    this.minimap = new Minimap({ canvas: hud.el.minimap, layout: world.layout, cityMap: xinyi ? drawXinyiMinimap(world.map, world.graph) : null, region: world.region?.map ?? null }); // [北台灣] region：信義區外面的地圖
    this._refreshHomeMarkers(); // [我的房子]
    this.jobs = xinyi ? new JobSystem(this) : null; // [打工] 信義區：打工（J）＋沿真實道路的送貨、街頭競速任務
    hud.setJobsAvailable(Boolean(this.jobs)); // [打工] 有打工的地圖才顯示 J 鍵說明
    this.transit = xinyi ? new TransitSystem(this) : null; // [交通] 信義區：捷運出入口、站、列車
    this.missions = this.jobs ?? new MissionSystem({ // [打工] 信義區的任務由 JobSystem 管
      scene: this.scene,
      layout: world.layout,
      hud,
      minimap: this.minimap,
      seed: config.seed + 1301,
      sound: (kind) => this.audio.chime(kind),
      earn: (reward) => {
        this.life.earn(reward);
        this.life.addStat('jobs');
      },
    });
    this.missions.populate(this.jobs ? start : spawn); // [打工] 信義區：任務光柱放在家門口附近
    // [地圖導航] 全螢幕地圖（M）與導航；地圖關掉後繼續遊戲
    this.navigation = new Navigation(this);
    this.bigMap = new BigMap(this);
    this.autopilot = new Autopilot(this); // [自動駕駛] 地圖上按「自動駕駛到這裡」或導航中按 P
    this.bigMap.onClose = () => this._closeMap();

    await step(0.9, '放置玩家…');
    this.motor = new CharacterMotor({
      collision,
      groundHeightAt,
      gravity: config.player.gravity,
      stepHeight: config.player.stepHeight,
      bounds: world.roamBounds ?? world.playBounds, // [北台灣] 可以走出信義區
      obstacles: this.vehicles,
    });
    this.player = new Player(config.player, this.motor);
    this.water = new WaterSystem(world); // [水面] 哪裡有水、波紋、倒影
    this.waterEffects = new WaterEffects(this.scene); // [水面] 漣漪、水花
    this.swimming = new Swimming(this.water, this.motor); // [游泳]
    this.player.spawn(start); // 從家門口出發（棋盤城市：地圖的出生點）
    if (this.view === 'third') this.player.pitch = -0.2; // 第三人稱一開始稍微往下看，看得到角色和前方的車
    this.character = new CharacterModel();
    this._applyLook(); // 上次在衣櫃換的衣服（[消費] 加上配件和髮型）
    this.character.setFacing(start.yaw);
    this.scene.add(this.character.root);

    const cam = config.camera;
    // 鏡頭不能鑽到地面以下：地形，或鏡頭下方的高架橋面
    const cameraGround = (x, z, below = Infinity) => Math.max(this.water.above(x, z, groundHeightAt(x, z, below)), collision.surfaceTop(x, z, below)); // [水面] 也不能鑽到海面下
    this.firstPersonRig = new FirstPersonRig(this.camera, {
      eyeHeight: config.player.eyeHeight,
      stepHeight: config.player.stepHeight,
      walkSpeed: config.player.walkSpeed,
      fov: cam.fov,
      runFovBoost: cam.runFovBoost,
      headBob: cam.headBob,
    });
    this.thirdPersonRig = new ThirdPersonRig(this.camera, {
      ...cam.thirdPerson,
      collision,
      groundHeightAt: cameraGround,
      fov: cam.fov,
      runFovBoost: cam.runFovBoost,
      walkSpeed: config.player.walkSpeed,
    });
    this.vehicleRig = new VehicleRig(this.camera, {
      ...cam.vehicle,
      collision,
      groundHeightAt: cameraGround,
      fov: cam.fov,
      mouseSensitivity: config.player.mouseSensitivity,
      maxSpeed: config.vehicle.maxSpeed,
    });
    this._applyView();
    this._updateCamera(0);
    this.character.update(0, this.player);
    this._updateShadowFocus();
    this.environment.update(0, this._shadowFocus);

    await step(0.93, '編譯著色器（第一次會比較久）…');
    this.character.visible = true; // 隱藏的物件不會被預先編譯，先暫時顯示
    this.cockpit.prewarm(this.vehicles.cars[0]); // 駕駛艙也先顯示一次（第一次上車才不會卡一下）
    await this.renderer.compileAsync(this.scene, this.camera);
    this._updateCockpit(0);
    this._updateCharacter(0);

    this.input = new Input(this.renderer.domElement);
    this.input.onLockChange = (locked) => {
      if (!locked && this.bigMap.isOpen) return; // [地圖導航] 打開地圖時放開滑鼠：遊戲已經暫停了，不要顯示暫停畫面
      if (!locked && this.phone?.isOpen) return; // [手機] 拿出手機時放開滑鼠：世界照樣在跑，不要顯示暫停畫面
      this._setPlaying(locked);
    };
    this.input.onLockError = () => this._handleLockError();
    this.input.onEscape = () => {
      if (this.playing && this.input.dragLook) this._setPlaying(false);
    };
    hud.onStart(() => this._requestPlay());
    // [手機觸控] 搖桿與按鈕（手機、平板一開始就用；觸控筆電手指一碰螢幕就換成觸控）
    this.touch = new TouchControls(this);
    if (this.touchMode) this.touch.enable();
    this.redeem = new RedeemPanel(this); // [兌換碼] 暫停畫面多一個「兌換碼」按鈕（兌換碼寫在 src/game/RedeemCodes.js）
    this.settings = new SettingsPanel(this); // [設定] 暫停畫面的「設定」按鈕（要在鏡頭、畫質、聲音、兌換碼都建好之後）
    this.keyBinds = new KeyBindPanel(this); // [自定義按鍵] 暫停畫面的「自定義按鍵」按鈕（要在設定之後）
    this.accountPanel = new AccountPanel(this); // [雲端帳號] 暫停畫面的「帳號」按鈕
    this.boarding = new Boarding(this); // [上下車]
    this.skydive = new Skydive(this); // [跳傘]
    this.teleporter = new Teleporter(this); // [傳送陣]
    this.belongings = new Belongings(this); // [我的東西] 穿戴、使用買的東西
    this.police = new PoliceSystem(this); // [警察] 要在手機之前（手機的「簡訊」App 用 police.messages）
    this.messages = this.police.messages; // [警察] 手機簡訊
    this.weapons = new WeaponSystem(this); // [武器] 要在警察之後
    this.onlineShop = new OnlineShop(this); // [網購] GO Phone 的「GO 購物」
    this.festivals = new Festivals(this); // [節日活動] 跨年 101 煙火（要在手機之前：手機的「活動」App）
    this.cameraMode = new CameraMode(this); // [相機] 手機的「相機」App（拍照、錄影）
    this.flashlight = new Flashlight(this); // [相機] 手機的「手電筒」App、走路時按 L
    this.multiplayer = new Multiplayer(this); // [多人連線] 建立世界、輸入世界代碼加入（要在手機之前：手機的「多人連線」App）
    this.phone = new Phone(this); // [手機] GO Phone（要在兌換碼、設定之後）
    this.police.jail.resume(); // [監獄] 上次還沒關完：回到牢房

    this.timer = new Timer();
    this.timer.connect(document); // 切換分頁回來時不會累積一大段時間
    hud.setLoading(1, '載入完成');
    hud.showReady();
    this.renderer.setAnimationLoop((now) => {
      if (this.settings.skipFrame(now)) return; // [設定] FPS 上限：太早的畫面先跳過
      this._frame();
    });
    // 分頁切到背景時暫停聲音（畫面停了，引擎聲不要一直響），也順便存檔
    document.addEventListener('visibilitychange', () => {
      this.audio.setSuspended(document.hidden);
      if (document.hidden) this.save.flush();
    });
    // 關掉或重新整理網頁前把還沒寫入的進度存起來
    window.addEventListener('pagehide', () => this.save.flush());
    window.addEventListener('beforeunload', () => this.save.flush());
  }

  /** 開始／繼續遊戲：優先鎖定滑鼠；備用模式下直接開始 */
  _requestPlay() {
    this.audio.unlock();
    this.touch?.enterFullscreen(); // [手機觸控] 手機第一次開始時切換成全螢幕（只試一次）
    if (this.input.dragLook) this._setPlaying(true);
    else this.input.requestLock();
  }

  _handleLockError() {
    // 剛按 Esc 離開時，瀏覽器會要求等一下才能再次鎖定
    if (performance.now() - this._lastUnlockTime < 1500) {
      this.hud.showToast('請等一秒後再點一次畫面');
      return;
    }
    // 這個瀏覽器不支援鎖定滑鼠：改用「按住左鍵拖曳」轉動視角
    this.input.dragLook = true;
    this.hud.setLookMode('drag');
    this.hud.showToast('這個瀏覽器無法鎖定滑鼠，已改用「按住滑鼠左鍵拖曳」轉動視角', 5000);
    this._setPlaying(true);
  }

  _frame() {
    // 不傳入 rAF 的時間戳：Timer 內部統一用 performance.now()，經過時間永遠不會是負數
    this.timer.update();
    const rawDt = Math.max(0, this.timer.getDelta());
    const dt = Math.min(rawDt, MAX_FRAME_TIME);
    const { input } = this;

    const mouse = input.consumeMouseDelta();
    if (this.playing) {
      if (this._busy) {
        // 選單開著或昏倒中：滑鼠不轉視角、按鍵不觸發（選單自己會處理上下選擇與確定）
        if (!this.boarding.active) { // [上下車] 上下車的動作中還是可以轉鏡頭
          mouse.x = 0;
          mouse.y = 0;
        }
      } else {
        if (input.wasPressed('KeyV')) this._toggleView();
        if (input.wasPressed('KeyF')) this._onUseKey();
        if (input.wasPressed('KeyE')) this._onInteractKey();
        if (input.wasPressed('KeyR')) {
          // [即時天氣] 自己換天氣：不再跟著台北的天氣（按 Y 換回來）
          const wasLive = this.weather.isLive;
          this.sync.weather = false;
          const label = this.weather.next();
          this.hud.showToast(wasLive ? `天氣：${label}（按 Y 換回台北現在的天氣）` : `天氣：${label}`, wasLive ? 2400 : 1600);
        }
        if (input.wasPressed('KeyY')) this._toggleLiveSync(); // [即時天氣] Y：時間和天氣跟著台北現在（開／關）
        const jailed = this.police.jail.active; // [監獄] 東西被警察保管：不能用手機、地圖、打工、換衣服
        if (jailed && input.wasPressed('KeyM') && this.teleporter.owned) this._openMap(); // [逃獄] 有傳送陣：打開地圖選要逃去哪裡
        else if (jailed && ['KeyM', 'KeyP', 'KeyB', 'KeyJ', 'KeyK'].some((code) => input.wasPressed(code))) this.hud.showToast('你的東西被警察保管，出獄後才能用', 2000);
        else {
        if (input.wasPressed('KeyM')) this._openMap(); // [地圖導航] M：全螢幕地圖
        if (input.wasPressed('KeyP')) this.autopilot?.toggle(); // [自動駕駛] P：自動駕駛開／關（要先在地圖選好目的地）
        if (input.wasPressed('KeyB') && this.mode === 'onFoot') this.belongings?.open(); // [我的東西] B：穿戴、使用買的東西
        if (input.wasPressed('KeyJ')) this._onJobKey(); // [打工] J：打工選單
        if (input.wasPressed('KeyK') && !this.cameraMode?.active) this.phone.open(); // [手機] K：拿出手機
        if (input.wasPressed('Digit0') || input.wasPressed('Numpad0') || input.wasPressed('Home')) this.goHome(); // [回家] 0：一鍵傳送回家
        }
        if (input.wasPressed('KeyN')) {
          // [地圖導航] 聲音開關改用 N（M 給地圖用）
          const muted = this.audio.toggleMute();
          this.hud.showToast(muted ? '聲音：關閉（再按 N 打開）' : '聲音：開啟', 1600);
          this.audio.chime('toggle');
        }
      }
      const inside = this.interiors.active; // 在室內時，外面的車流、行人、紅綠燈先暫停
      if (!inside) {
        this.clock += dt;
        this.trafficLights.update(this.clock);
        if (!this.multiplayer?.shared?.following) this.parkedCars?.update(dt, this._worldPosition(), this.camera, this.multiplayer?.shared?.extraFocus((this._parkExtra ??= [])) ?? []); // [路寬] 路邊停車格的車跟著玩家（[多人連線] 跟著別人時照他那邊擺）
        // [多人連線] 跟著別的玩家時：路上的車擺到他傳來的位置（不跑自己的 AI）
        if (!this.multiplayer?.shared?.driveCars(dt)) this.traffic.update(dt, this._getTrafficContext()); // AI 司機先決定油門方向盤，再一起跑車輛物理
      }
      if (!inside) this.boarding.hold(); // [上下車] 正在上下車的車子停著等
      if (this.boarding.active) this.boarding.update(dt, mouse); // [上下車] 動作中：代替走路／開車
      else if (this.mode === 'flying') this.transit.pilot.update(dt, mouse); // [飛機] 自己開飛機
      else if (this.mode === 'copilot') this.multiplayer.planes.updateCopilot(dt, mouse); // [副駕駛] 坐別人的飛機
      else if (this.skydive.active) this.skydive.update(dt, mouse); // [跳傘] 自由落體、降落傘（代替走路）
      else if (this.mode === 'driving') this._updateDriving(dt, mouse);
      else this._updateOnFoot(dt, mouse);
      if (!inside) this.transit?.pilot?.updateDrone(dt); // [跳傘] 沒人開的飛機往下栽
      if (!inside) this.boarding.tick(dt); // [上下車] 車上的人跟著車子（要在行人更新之前）
      if (!inside && !this.multiplayer?.shared?.movePeople(dt, this.camera)) this.pedestrians.update(dt, this._getPedestrianContext()); // 車子動完之後，行人才知道有沒有被撞到
      this.police.update(dt); // [警察] 通緝、罰單期限、警車追捕（車子動完之後才知道有沒有撞車）
      this.onlineShop?.update(dt); // [網購] 外送員騎車、箱子送到門口、走過去拆箱（車子動完之後）
      this.cameraMode?.update(dt); // [相機] 左鍵拍照（要在武器之前：拿著槍拍照不會開槍）
      this.weapons.update(dt); // [武器] 攻擊、目擊者報警、警察還擊（要在警察之後：小地圖標記加在警察的後面）
      this.life.update(dt); // 很久沒受傷會慢慢回血
      if (this._wasted) this._updateWasted(dt);
      if (this._transition) this._updateTransition(dt);
      this.teleporter.update(dt); // [傳送陣] 傳送動畫（要在走路／開車、昏倒之後，鏡頭之前）
    }
    this.save.update(dt); // 有變動時幾秒內自動存檔

    this._updateCamera(dt);
    this._updateDetailCulling(); // [大地圖] 遠的地方不畫小東西（行道樹、路燈、水塔…）
    this._updateRegion(); // [北台灣] 載入附近的地圖格子、拆掉遠的
    if (!this.interiors.active) this.world.buildingDetails?.update(this.camera, this.quality.level); // [建築細節] 玩家附近的公寓：立體的鐵窗、陽台、冷氣（走遠了拆掉）
    this._updateCockpit(dt);
    this.playerCar.update(dt); // [V12 超跑] 發動／熄火、儀表、車燈、引擎聲（要在 _updateAudio 之前）
    this.p1Car.update(dt); // [P1 超跑] 油電系統、主動尾翼、車門、儀表、聲音（要在 V12 超跑之後、_updateAudio 之前）
    this.garage?.update(dt); // [消費] 小地圖上買的車
    this._updateCharacter(this.playing ? dt : 0);
    this._updateTimeOfDay(dt);
    this.festivals?.update(dt); // [節日活動] 倒數、煙火
    this._updateWater(dt); // [水面]
    this.multiplayer?.update(dt); // [多人連線] 別的玩家的位置、送出自己的位置
    this.flashlight?.update(); // [相機] 手電筒跟著鏡頭
    this.navigation.update(dt); // [地圖導航] 剪掉走過的路線、偏離時重新規劃、抵達提示（要在小地圖更新之前）
    this._updateMissions(dt);
    this.transit?.update(dt); // [交通] 坐捷運：列車開動、到站、窗外的隧道
    this._updateAudio(dt);
    this._updateShadowFocus();
    this.environment.update(dt, this._shadowFocus);
    this.quality.update(rawDt, this.playing);
    this._updateHud(dt);
    this.belongings?.update(dt); // [我的東西] 耳機的音樂、手錶
    this.phone?.update(dt); // [手機] 狀態列、短片、地圖；觸控的「手機」按鈕再按一次收起來（要在 input.endFrame 之前）
    this.touch?.update(); // [手機觸控] 走路／開車換一組按鈕，依照畫面下方的提示顯示「上車」「互動」
    input.endFrame();

    if (!this.playing) {
      this._pausedTimer += rawDt;
      if (this._pausedTimer < PAUSED_FRAME_INTERVAL) return;
      this._pausedTimer = 0;
    }
    this.phone?.renderFeed(this.renderer, this.scene, this.camera); // [手機] 短片的即時鏡頭（借畫面一角先畫，主畫面再整個蓋掉）
    if (this.interiors.active) {
      this.interiors.render(this.camera); // 在室內：只畫房間
      this.cameraMode?.afterRender(); // [相機] 在室內也能拍照
      return;
    }
    // 後照鏡的畫面要在主畫面之前畫好
    this.cockpit.renderMirrors(this.renderer, this.scene, this.playing ? dt : 1);
    this.water.renderReflection(this.renderer, this.scene, this.camera, dt, WATER_MIRROR[this.quality.index]); // [水面] 倒影
    this.renderer.render(this.scene, this.camera);
    this.cameraMode?.afterRender(); // [相機] 剛畫完：拍照（畫面還沒被清掉）
  }

  // ---------- 走路 ----------

  /** [水面] 波紋流動；玩家在水裡時的漣漪、水花 */
  _updateWater(dt) {
    this.water.update(dt, { windSpeed: this.weather.windSpeed, rain: this.weather.rain });
    const { player, swimming } = this;
    if (this.mode === 'onFoot' && !this.interiors.active && player.swim) {
      if (swimming.splash > 0) {
        this.waterEffects.splash(player.position.x, player.swim.surface, player.position.z, swimming.splash);
        this.audio.splash(swimming.splash);
      }
      this.waterEffects.trail(dt, player, this.character.root.rotation.y);
      if (player.swim.active && !this._swimHint) {
        this._swimHint = true;
        this.hud.showToast(this.touchMode ? '游泳中：推搖桿往前游，游到岸邊就會自己站起來' : '游泳中：W 往前游、按住 Shift 游快一點，游到岸邊就會自己站起來', 3600);
      }
    }
    swimming.splash = 0;
    this.waterEffects.update(dt);
  }

  /** [大地圖] 遠的地方不畫小東西：用鏡頭的位置；在觀景台、觀光飛行裡用窗外視角的位置 */
  _updateDetailCulling() {
    const culler = this.world.detailCuller;
    if (!culler) return;
    const view = this.interiors.active && this.interiors.room?.sky ? this.interiors.skyView : null;
    if (view) culler.update(view.x, view.z);
    else if (!this.interiors.active) culler.update(this.camera.position.x, this.camera.position.z);
  }

  _updateOnFoot(dt, mouse) {
    const { player } = this;
    player.look(mouse.x, mouse.y);
    const inside = this.interiors.active;
    if (!inside) {
      this.vehicles.update(dt); // 被撞開的車會繼續滑動一下
      this._checkCarHits(); // 被車撞到：扣血、被撞飛
    }

    // 從高處摔下來：落地那一瞬間往下的速度太快就受傷
    const fallSpeed = player.velocity.y;
    const airborne = !player.onGround;
    const startY = player.position.y;
    player.swimming = inside ? null : this.swimming; // [游泳]
    if (inside) player.swim = null;
    player.update(dt, this._readWalkIntent());
    const landed = airborne && player.onGround && !player.swim && // [游泳] 掉進水裡不會摔傷
      Math.abs(player.position.y - startY) < 3; // 掉出世界被送回出生點的不算
    if (landed && fallSpeed < -FALL_SAFE_SPEED) this.life.hurt((-fallSpeed - FALL_SAFE_SPEED) * FALL_DAMAGE);

    const p = player.position;
    if (inside) {
      // 室內：找旁邊的櫃台、提款機；走到門口再往外走就出去
      this.interiors.update(dt, player);
      this._nearbyVehicle = null;
      this._nearbyDoor = null;
      if (!this._busy && this.interiors.isWalkingOut(player)) this._leaveRoom();
      return;
    }
    this._nearbyVehicle = this.vehicles.findEnterable(p.x, p.z, this.config.vehicle.enterDistance, p.y);
    this._nearbyDoor = this.world.doorIndex ? this.world.doorIndex.nearest(p.x, p.z, DOOR_REACH, p.y) : null;
    const metro = this.transit?.nearestEntrance(p.x, p.z, p.y); // [交通] 捷運出入口也是一扇門（按 E 進站）
    if (metro) this._nearbyDoor = metro; // [交通]
  }

  /** 走路時被開過來的車撞到：撞擊速度越快扣越多血，人會被撞飛一小段 */
  _checkCarHits() {
    if (this.teleporter?.active) return; // [傳送陣] 傳送動畫中不會被撞
    const { player } = this;
    const p = player.position;
    const v = player.velocity;
    const reach = player.radius + 0.25;
    for (const car of this.vehicles.query(p.x - 6, p.z - 6, p.x + 6, p.z + 6, this._nearCars)) {
      if (car.sleeping || car.speed < CAR_HIT_SPEED) continue;
      if (car.position.y + car.height < p.y || car.position.y > p.y + player.height) continue;
      const hit = circleVsObb(car, p.x, p.z, reach, this._carHit);
      if (!hit) continue;
      const closing = (car.vx - v.x) * hit.nx + (car.vz - v.z) * hit.nz; // 車子朝人衝過來的速度
      if (closing < CAR_HIT_SPEED) continue;
      if (!this.life.hurt((closing - 2) * CAR_HIT_DAMAGE)) continue; // 剛被撞過（冷卻中）就不重複計算
      v.x += car.vx * 0.6 + hit.nx * 1.5;
      v.z += car.vz * 0.6 + hit.nz * 1.5;
      v.y = Math.max(v.y, 2 + closing * 0.12);
      player.onGround = false;
      this.audio.thud();
      return;
    }
  }

  /** 選單開著、昏倒送醫中、正在進出建築：角色不能動 */
  get _busy() {
    if (this.phone?.isOpen) return true; // [手機] 拿著手機：角色不動、按鍵不觸發
    if (this.police?.busy) return true; // [警察] 被逮捕的畫面中
    if (this.boarding?.active) return true; // [上下車]
    if (this.teleporter?.active) return true; // [傳送陣] 傳送動畫中
    if (this.transit?.airport?.hijackScene) return true; // [劫機] 客艙裡空服員讓開、開門的劇情
    return this.menu.isOpen || this._wasted !== null || this._transition !== null;
  }

  _readWalkIntent() {
    const { input } = this;
    const down = (code) => input.isDown(code);
    const intent = this._intent;
    if (this._busy) {
      intent.forward = 0;
      intent.right = 0;
      intent.run = false;
      intent.jump = false;
      return intent;
    }
    intent.forward = (down('KeyW') || down('ArrowUp') ? 1 : 0) - (down('KeyS') || down('ArrowDown') ? 1 : 0);
    intent.right = (down('KeyD') || down('ArrowRight') ? 1 : 0) - (down('KeyA') || down('ArrowLeft') ? 1 : 0);
    intent.run = down('ShiftLeft') || down('ShiftRight');
    intent.jump = input.wasPressed('Space');
    return intent;
  }

  /** 給 AI 司機的資訊：玩家在哪、開哪台車、鏡頭朝哪裡、路上有沒有行人 */
  _getTrafficContext() {
    const ctx = this._trafficContext;
    ctx.focus = this.player.position;
    ctx.playerCar = this.passenger && this.vehicle?.ai ? null : this.vehicle; // [座位] 坐 NPC 的車：NPC 司機照常開
    ctx.camera = this.camera;
    const people = ctx.pedestrians;
    people.length = 0;
    if (this.mode === 'onFoot') people.push(this.player);
    for (const ped of this.pedestrians.onRoad) people.push(ped); // 正在過馬路、或跌在馬路上的行人
    this.multiplayer?.shared?.obstacles(people); // [多人連線] 別的玩家也要讓
    ctx.extra = this.multiplayer?.shared?.extraFocus((ctx.extra ??= [])) ?? []; // [多人連線] 跟著我的玩家附近也要有車
    return ctx;
  }

  /** 給行人的資訊：玩家在哪、是不是用走的、所有車輛、鏡頭 */
  _getPedestrianContext() {
    const ctx = this._pedestrianContext;
    ctx.focus = this.player.position;
    ctx.player = this.player;
    ctx.playerOnFoot = this.mode === 'onFoot';
    ctx.cars = this.vehicles.cars;
    ctx.camera = this.camera;
    ctx.extra = this.multiplayer?.shared?.extraFocus((ctx.extra ??= [])) ?? []; // [多人連線]
    ctx.rain = this.weather ? this.weather.rain : 0;
    ctx.temperature = this.weather ? this._temperature() : undefined; // [人物細節] 冷的時候路人多穿外套
    return ctx;
  }

  // ---------- 開車 ----------

  _updateDriving(dt, mouse) {
    const car = this.vehicle;
    const { input, player } = this;
    const down = (code) => input.isDown(code);
    this.vehicleRig.look(mouse.x, mouse.y);

    const controls = car.controls;
    if (this.passenger) {
      this._updatePassenger(car, controls); // [座位] 乘客：NPC 司機開、自動駕駛開，或是停著
    } else if (this._wasted || this.menu.isOpen || this.phone?.isOpen) { // [手機] 拿著手機也自動煞停
      // 昏倒了（[打工] 或開著選單，例如 J 打工選單）：放開油門、車子自己煞停
      Object.assign(controls, { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: true });
    } else {
      controls.throttle = down('KeyW') || down('ArrowUp') ? 1 : 0;
      controls.brake = down('KeyS') || down('ArrowDown') ? 1 : 0;
      controls.steer = (down('KeyA') || down('ArrowLeft') ? 1 : 0) - (down('KeyD') || down('ArrowRight') ? 1 : 0);
      controls.handbrake = down('Space');
      controls.autoBrake = this._exitPending;
    }
    this.autopilot?.update(dt); // [自動駕駛] 自動駕駛中：NPC 司機的程式接手油門、煞車、方向盤（玩家自己操作就換回來）
    this.vehicles.update(dt);
    this.multiplayer?.driveRide(); // [多人連線] 坐朋友的車：車子擺到他那台的位置（要在鏡頭之前，不然車子會一直抖）
    // 開車撞得太用力會受傷（騎機車更危險）
    if (car.impact > CRASH_SAFE_IMPACT) {
      const scooter = car.spec.kind === 'scooter';
      this.life.hurt((car.impact - CRASH_SAFE_IMPACT) * CRASH_DAMAGE * (scooter ? 2 : 1), 0.8);
    }

    // 玩家跟著車子移動（之後的小地圖、存檔、多人連線都會用到玩家位置）
    player.position.copy(car.position);
    player.velocity.set(car.vx, 0, car.vz);

    if (this._exitPending && Math.abs(car.forwardSpeed) < this.config.vehicle.exitSpeed) this._exitVehicle();
  }

  /** F 鍵：走路時上車（路上停著的車也搶得到）；開車時下車（車速太快會先自動煞車，再按一次 F 取消） */
  _onUseKey() {
    if (this.skydive?.active) return void this.skydive.pull(); // [跳傘] F：打開降落傘
    if (this.mode === 'copilot') return void this.multiplayer.planes.onUse(); // [副駕駛] 下飛機／跳傘
    if (this.interiors.active) return; // 室內沒有車
    if (this.mode === 'onFoot' && this.multiplayer?.planes?.tryBoard()) return; // [副駕駛] 別的玩家的飛機旁邊：坐副駕駛
    if (this.transit?.pilot?.onUse()) return; // [飛機] 停機坪上的飛機：上飛機／停好後下飛機
    if (this.mode === 'onFoot') {
      const p = this.player.position;
      const car = this.vehicles.findEnterable(p.x, p.z, this.config.vehicle.enterDistance, p.y);
      if (!car) {
        this.multiplayer?.tryRide(); // [多人連線] 旁邊有別的玩家在開車：坐上他的車
        return;
      }
      if (this._chooseSeat(car)) return; // [座位] 先選座位（選單選好再上車）
      this._boardSeat(car, 'driver'); // [上下車]
      return;
    }
    if (this._exitPending) {
      this._exitPending = false;
      return;
    }
    if (this.transit?.busRide?.requestStop()) return; // [交通] 坐公車時按 F：按下車鈴，下一站下車
    if (this.multiplayer?.riding || Math.abs(this.vehicle.forwardSpeed) < this.config.vehicle.exitSpeed) this._exitVehicle(); // [多人連線] 坐朋友的車：隨時可以下車
    else {
      this._exitPending = true;
      if (this.passenger && this.vehicle.ai) this.hud.showToast('請司機靠邊停車…（停好就下車，再按一次 F 取消）', 2400); // [座位]
    }
  }

  /** animated：已經演過上車的動作（開關門的聲音也有了） */
  _enterVehicle(car, seat = 'driver', animated = false) {
    this.vehicle = car;
    this.seat = seat; // [座位]
    this._npcDriven = Boolean(car.ai); // [座位] 上車時是不是 NPC 在開（NPC 不開了要提醒）
    car.driven = true;
    car.wake();
    if (car.spec.kind === 'scooter' && seat === 'driver') this.vehicles.setRiderColors(car, lookColors(this.life.data)?.jacket ?? PLAYER_RIDER.shirt, PLAYER_RIDER.helmet); // 騎士換成玩家（[消費] 穿現在的衣服）
    this.mode = 'driving';
    this._exitPending = false;
    this._nearbyVehicle = null;
    this._nearbyDoor = null;
    this.player.velocity.set(0, 0, 0);
    this._applyView();
    this.boarding.animated = animated; // [上下車]
    if (!animated) this.audio.door();
  }

  _exitVehicle() {
    const car = this.vehicle;
    const { player } = this;
    this._exitPending = false;
    const spot = this.vehicles.findExitSpot(car, this.motor, player.radius, player.height, this.seat); // [座位] 乘客從右邊下車
    if (!spot) {
      this.hud.showToast('這裡沒有空間下車，換個地方再試試');
      return;
    }
    if (this.boarding.exit(car, this.seat, spot)) return; // [上下車] 開門、下車的動作
    this._leaveVehicle();
    this.audio.door();
    player.teleport({ x: spot.x, y: spot.y, z: spot.z, yaw: car.yaw, pitch: this.view === 'third' ? -0.25 : 0 });
    this.character.setFacing(car.yaw);
    this._applyView();
  }

  /** 離開車子（玩家要站到哪裡由呼叫的人決定） */
  _leaveVehicle() {
    this.autopilot?.stop(); // [自動駕駛] 下車就結束自動駕駛（不然 NPC 司機會把車開走）
    const car = this.vehicle;
    // [座位] 坐 NPC 開的車：NPC 司機留在車上繼續開走
    if (!(this.passenger && car.ai)) {
      car.driven = false;
      Object.assign(car.controls, { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: false });
    }
    this.vehicle = null;
    this.mode = 'onFoot';
    this._exitPending = false;
    this._leaveSeat(); // [座位]
  }

  // ---------- [座位] 駕駛座、副駕駛座、後座 ----------

  /** 是不是坐在乘客的位子（副駕駛座、後座） */
  get passenger() {
    return this.mode === 'driving' && this.seat !== 'driver';
  }

  /** F 上車：有兩個以上座位就打開「選座位」選單（回傳 true = 選單開了，選好再上車） */
  _chooseSeat(car) {
    if (this.jobs?.active) return false; // 打工要自己開車
    const seats = seatsFor(car);
    if (seats.length < 2) return false;
    const npc = Boolean(car.ai);
    const v = this.player.velocity;
    v.x = 0;
    v.z = 0;
    const items = seats.map((seat) => ({
      label: seatLabel(car, seat),
      detail:
        seat === 'driver'
          ? npc
            ? car.spec.kind === 'scooter'
              ? '自己騎（把原本的騎士推下車）'
              : '自己開（把原本的司機拉下車）'
            : '自己開車'
          : npc
            ? car.spec.kind === 'scooter'
              ? '騎士照常騎，你坐後面'
              : '司機照常開，你當乘客'
            : '車上沒有司機：車子停著（導航中可以按 P 自動駕駛）',
      action: () => {
        if (this.mode !== 'onFoot' || this.interiors.active) return undefined;
        const p = this.player.position;
        // 選單開著的時候車子可能開走了
        if (Math.hypot(car.position.x - p.x, car.position.z - p.z) > car.radius + this.config.vehicle.enterDistance + 2) {
          this.hud.showToast('車子已經開走了', 1800);
          return undefined;
        }
        this._boardSeat(car, seat);
        return undefined;
      },
    }));
    const name = car.spec.kind === 'scooter' ? '機車' : car.spec.kind === 'bus' ? '公車' : '車子';
    this.menu.open({
      title: `上${name}：選座位`,
      subtitle: npc ? (car.spec.kind === 'scooter' ? '這台機車有人在騎' : '這台車有 NPC 司機') : '這台車沒有人',
      items,
      footer: '數字鍵直接選　再按 F 或 Enter：選目前這一項　Esc 取消',
      confirmKey: 'KeyF',
    });
    return true;
  }

  /** 坐上選好的座位 */
  _boardSeat(car, seat) {
    // [上下車] 走到車門邊、開門、坐進去；車上有司機就把他拉下來
    const occupied = Boolean(car.ai) || car.driven;
    const { kind } = car.spec;
    const takeover = car.ai ? (this.jobs?.takeoverText(car) ?? null) : null; // [打工] 打工時是和司機換班
    const said = takeover ?? (kind === 'scooter' ? '你把騎士推下車，騎走了機車' : kind === 'bus' ? '公車司機嚇得下車跑走了' : '你把司機拉下車，把車開走了');
    const done = () => {
      if (seat !== 'driver') this._seatToast(car, seat);
      else if (occupied) this.hud.showToast(said, 2200);
    };
    if (this.boarding.board(car, seat, done)) return;
    // 車子四周都沒有地方站：直接上車
    if (seat === 'driver' && car.ai) this.traffic.release(car);
    this._enterVehicle(car, seat);
    done();
  }

  /** 坐上乘客座位的說明 */
  _seatToast(car, seat) {
    const where = seatLabel(car, seat).replace(/（.*）/, '');
    if (car.ai) this.hud.showToast(`你坐上${where}，${car.spec.kind === 'scooter' ? '騎士' : '司機'}照常開（按 F 下車，滑鼠看風景，V 換視角）`, 3200);
    else this.hud.showToast(`你坐上${where}。車上沒有司機，車子停著（導航中按 P 可以自動駕駛；F 下車）`, 3600);
  }

  /** 乘客：不讀鍵盤。NPC 在開就讓 NPC 開；沒有人開就停著（自動駕駛等一下會接手） */
  _updatePassenger(car, controls) {
    if (this.multiplayer?.riding?.car === car) {
      // [多人連線] 坐別的玩家的車：車子的位置跟著他（Multiplayer 每格擺）
      Object.assign(controls, { throttle: 0, brake: 0, steer: 0, handbrake: false, autoBrake: false });
      return;
    }
    if (car.ai) {
      if (this._exitPending) Object.assign(controls, { throttle: 0, brake: 1, steer: controls.steer * 0.5, handbrake: false, autoBrake: true }); // 請司機停車
      return;
    }
    if (this._npcDriven) {
      this._npcDriven = false;
      if (!this.autopilot?.active && !this.transit?.busRide?.riding) this.hud.showToast('司機把車停下來不開了（按 F 下車）', 2400);
    }
    if (this.transit?.busRide?.riding) return; // [交通] 坐公車：公車的位置由 BusRide 擺
    Object.assign(controls, { throttle: 0, brake: 1, steer: 0, handbrake: true, autoBrake: true });
  }

  /** 每格畫面：乘客的眼睛、機車後座的自己、隱藏誰的騎士 */
  _updateSeat() {
    const car = this.mode === 'driving' ? this.vehicle : null;
    const passenger = Boolean(car) && this.seat !== 'driver';
    const first = this.view === 'first';
    if (passenger) {
      const ride = this.transit?.busRide;
      const own = ride?.riding && ride.bus === car ? ride.seat : null; // [交通] 公車上自己的位子
      if (own) {
        this._seatEye[0] = own.x;
        this._seatEye[1] = own.y + 1.22;
        this._seatEye[2] = own.z - 0.05;
        if (own.model) own.model.visible = !first; // 第一人稱時鏡頭就在自己的頭裡面
      } else seatEye(car, this.seat, this._seatEye);
    }
    this.vehicleRig.seatEye = passenger ? this._seatEye : null;
    // 機車：自己騎、第一人稱時不畫自己的騎士；坐後座而且沒有人騎（自己的車停著）也不畫騎士
    const scooter = car?.spec.kind === 'scooter';
    const nobody = passenger && !car.ai && !this.autopilot?.active;
    this.vehicles.setHiddenRider(car && ((first && !passenger) || (scooter && nobody)) ? car : null);
    // 機車後座：第三人稱看得到自己坐在騎士後面
    const sitting = passenger && scooter && !first;
    if (sitting) {
      if (!this._seatPose) {
        this._seatPose = true;
        this.character.setPose('sit');
      }
      _seatVec.set(0, (car.model.cabin.eye[1] ?? 1.2) - 1.18, (car.model.cabin.eye[2] ?? 0) + 0.42).applyMatrix4(car.bodyMatrix);
      this.character.root.position.copy(_seatVec);
      this.character.root.rotation.set(0, car.yaw, 0);
      this.character.idle(0.016);
      this.character.visible = true;
    } else if (this._seatPose) {
      this._seatPose = false;
      this.character.setPose('stand');
      this.character.setFacing(car?.yaw ?? this.player.yaw ?? 0);
    }
  }

  /** 下車：座位換回駕駛座 */
  _leaveSeat() {
    this.seat = 'driver';
    this._npcDriven = false;
    this.vehicleRig.seatEye = null;
    if (this._seatPose) {
      this._seatPose = false;
      this.character.setPose('stand');
    }
  }

  // ---------- 店家、生命值、罰單 ----------

  /** E 鍵：在門口走進建築；在室內的櫃台、提款機旁邊使用服務（買東西、銀行、醫院…），在門口離開 */
  _onInteractKey() {
    if (this.mode !== 'onFoot' || this.skydive?.active) return; // [跳傘] 空中沒有東西可以按
    const v = this.player.velocity;
    if (this.interiors.active) {
      const station = this.interiors.nearest;
      if (!station) return;
      v.x = 0;
      v.z = 0;
      if (station.action === 'exit') this._leaveRoom();
      else this.shops.openStation(station, this.interiors.door);
      return;
    }
    const door = this._nearbyDoor;
    if (!door) return;
    if (door.busStop) return this.transit.waitBus(door); // [交通] 公車站牌：選目的地、等公車
    v.x = 0;
    v.z = 0;
    this._startTransition(() => this._enterInterior(door));
  }

  // ---------- 進出建築 ----------

  /** 進出建築：畫面先變黑，換好場景再亮回來。[北台灣] ready：回傳 false 時畫面先黑著等 */
  _startTransition(action, ready = null) {
    if (this._transition) return;
    this._transition = { timer: 0, action, ready, done: false, told: false };
    this.hud.setFade(true);
  }

  _updateTransition(dt) {
    const t = this._transition;
    t.timer += dt;
    if (!t.done && t.timer >= FADE_OUT) {
      if (t.ready && t.timer < OUTSIDE_WAIT && !t.ready()) {
        if (!t.told && t.timer > OUTSIDE_NOTE) {
          t.told = true;
          this.hud.showToast('外面的地圖還在載入，再等一下…', 3000);
        }
        return;
      }
      t.done = true;
      t.timer = FADE_OUT;
      t.action();
      this.hud.setFade(false);
    }
    if (t.timer >= FADE_OUT + FADE_IN) this._transition = null;
  }

  /**
   * 走進建築：建好房間，把玩家、碰撞和鏡頭換到室內。回傳有沒有進去。
   * 自己的家用 home 版面；wake：昏倒送醫後在家裡的床邊醒來（不播開門聲、不顯示名稱）。
   * [消費] variant：同一棟建築裡的其他房間（'observatory' 台北 101 的 89 樓觀景台）。
   */
  _enterInterior(door, { wake = false, variant = null } = {}) {
    const isHome = !variant && this.life.ownsHome(door.id); // [我的房子] 名下每一間都進得去
    let spot;
    try {
      spot = this.interiors.enter(door, { night: this.dayNight.lights, isHome, wake, variant, items: this.life.data.items }); // items：家裡的擺飾
    } catch (error) {
      console.error('室內建立失敗', error);
      this.interiors.leave();
      if (!wake) {
        this.hud.showToast('這棟建築現在進不去');
        this.shops.open(door); // 至少還能在門口使用服務
      }
      return false;
    }
    const { motor, thirdPersonRig: rig } = this;
    this._outdoor = {
      collision: motor.collision,
      groundHeightAt: motor.groundHeightAt,
      bounds: motor.bounds,
      obstacles: motor.obstacles,
      cameraCollision: rig.collision,
      cameraGround: rig.groundHeightAt,
    };
    motor.collision = this.interiors.collision;
    motor.groundHeightAt = () => 0;
    motor.bounds = this.interiors.bounds;
    motor.obstacles = null;
    // 進門的位置被家具擋住的話，往門口挪一點
    const { player } = this;
    while (spot.z < -0.7 && !motor.fits(spot.x, 0, spot.z, player.radius, player.height)) spot.z += 0.1;
    rig.collision = this.interiors.collision;
    rig.groundHeightAt = () => 0;
    this.interiors.scene.add(this.character.root);
    this._roomYaw = Math.atan2(door.nx, door.nz); // 房間的 −Z（往裡面走）＝外面世界往建築裡面的方向
    this._placePlayer(spot);
    if (!wake) {
      this.audio.door();
      this.shops.describe(door, variant);
    }
    return true;
  }

  /** [消費] 走進同一棟建築的其他房間（台北 101 購物中心買票 → 89 樓觀景台）；從那裡的大門出去回到這棟建築的門口 */
  _enterRoom(door, variant) {
    this._startTransition(() => {
      this._leaveInterior();
      if (!this._enterInterior(door, { variant })) this._placePlayer(this._doorSpot(door));
    });
  }

  /** [北台灣] 走出去：外面的地圖還沒載入（剛傳送回外縣市的家）就等一下 */
  _leaveRoom() {
    const { door } = this.interiors;
    this._startTransition(() => this._exitInterior(), () => !door || this._readyAt(door));
  }

  /** [北台灣] 這扇門外面的地圖載入好了沒（信義區裡面一直都是好的） */
  _readyAt(door) {
    const { region } = this.world;
    return !door.region || !region?.ready || region.settledAt(door.ax, door.az);
  }

  /** [北台灣] 遊戲開始前：先把這扇門附近的地圖載入好（最多等 25 秒） */
  async _loadAround(door, paint) {
    const until = performance.now() + 25000;
    while (!this._readyAt(door) && performance.now() < until) {
      for (let k = 0; k < 8; k++) this.world.region.update(door.ax, door.az, door.y);
      await paint();
    }
  }

  /** [北台灣] 每格畫面：載入鏡頭附近的地圖；在室內時載入門口附近的（走出去就看得到） */
  _updateRegion() {
    const { region } = this.world;
    if (!region) return;
    const p = this.interiors.active ? this._worldPosition() : this.camera.position;
    region.update(p.x, p.z, p.y);
    if (!this._carsDue.length) return;
    this._carsDue = this._carsDue.filter(({ door, park }) => {
      if (!this._readyAt(door)) return true;
      park();
      return false;
    });
  }

  /** 自己的車停到這扇門附近的路邊；[北台灣] 那裡的地圖還沒載入就等載入好再停 */
  _parkAt(door, { svj = true, p1 = true, announce = true } = {}) {
    const park = () => {
      const spot = this._doorSpot(door);
      if (svj) this.playerCar.respawnNear(spot.x, spot.z); // [V12 超跑]
      if (p1) this.p1Car.respawnNear(spot.x, spot.z, announce); // [P1 超跑]
    };
    if (this._readyAt(door)) park();
    else this._carsDue.push({ door, park });
  }

  /** 走出建築：回到門外，面向外面 */
  _exitInterior() {
    const door = this.interiors.door;
    this._leaveInterior();
    if (door) this._placePlayer(this._doorSpot(door));
    this.audio.door();
  }

  /** 把碰撞、鏡頭和角色換回外面的世界（玩家要站到哪裡由呼叫的人決定） */
  _leaveInterior() {
    if (!this.interiors.active) return;
    this.interiors.leave();
    const o = this._outdoor;
    if (o) {
      const { motor, thirdPersonRig: rig } = this;
      motor.collision = o.collision;
      motor.groundHeightAt = o.groundHeightAt;
      motor.bounds = o.bounds;
      motor.obstacles = o.obstacles;
      rig.collision = o.cameraCollision;
      rig.groundHeightAt = o.cameraGround;
      this._outdoor = null;
    }
    this.scene.add(this.character.root);
  }

  /** 門外的位置：站在門口再往外一點，面向外面 */
  _doorSpot(door) {
    const { world } = this;
    const x = door.ax + door.nx * 0.6;
    const z = door.az + door.nz * 0.6;
    const y = world.collision.topAt(x, z, door.y + 0.6, world.groundHeightAt(x, z));
    return { x, y, z, yaw: Math.atan2(-door.nx, -door.nz) };
  }

  /** 把玩家放到某個位置（進出建築、送醫） */
  _placePlayer(spot) {
    this.boarding?.cancel(); // [上下車] 送醫、被逮捕：動作中斷
    this.skydive?.cancel(); // [跳傘] 送醫、傳送回家：降落傘收起來
    this.player.teleport({ ...spot, pitch: this.view === 'third' ? -0.2 : 0 });
    this.character.setFacing(spot.yaw);
    this._nearbyVehicle = null;
    this._nearbyDoor = null;
    this._applyView();
  }

  /** 玩家在外面世界的位置（在室內時是走進來的那個門口） */
  _worldPosition() {
    if (this.interiors.active) {
      const door = this.interiors.door;
      const w = this._doorPoint;
      w.x = door.ax;
      w.y = door.y;
      w.z = door.az;
      return w;
    }
    return this.mode === 'driving' ? this.vehicle.position : this.player.position;
  }

  /** 室內的方向換算成外面世界的方向 */
  _worldYaw(yaw) {
    return this.interiors.active ? yaw + this._roomYaw : yaw;
  }

  /** 行人被撞倒：是玩家開的車就開罰單（有店家可以繳罰單的地圖才開） */
  _onKnockDown(car) {
    if (!car || car !== this.vehicle || !this.world.doorIndex) return;
    this.life.addFine(KNOCKDOWN_FINE);
    this.hud.showToast(`撞到行人了！罰單 ${formatMoney(KNOCKDOWN_FINE)}（可以到警察局、郵局或便利商店繳）`, 3400);
  }

  /** 生命值歸零：畫面慢慢變暗 → 送到最近的醫院 → 付醫藥費、生命值回滿 */
  _onWasted() {
    if (this._transition) {
      this._transition = null; // 正在進出建築：取消
      this.hud.setFade(false);
    }
    this._wasted = { timer: 0, respawned: false };
    this.police?.onWasted(); // [警察] 昏倒送醫：撤銷通緝
    this.menu.close();
    this._exitPending = false;
    this.hud.setWasted(true, '');
    this.audio.chime('fail');
  }

  _updateWasted(dt) {
    const state = this._wasted;
    state.timer += dt;
    if (!state.respawned && state.timer >= WASTED_RESPAWN) {
      state.respawned = true;
      const where = this._sendToHospital();
      const fee = Math.min(this.life.cash, HOSPITAL_FEE);
      if (fee > 0) this.life.pay(fee);
      this.life.revive();
      this.hud.setWasted(true, fee > 0 ? `在${where}醒來，付了醫藥費 ${formatMoney(fee)}` : `在${where}醒來`);
    }
    if (state.timer >= WASTED_END) {
      this._wasted = null;
      this.hud.setWasted(false);
    }
  }

  /**
   * 昏倒：送醫治療之後回家，在家裡的床邊醒來；沒有家的地圖（棋盤城市）在最近的醫院門口醒來
   * （地圖上沒有醫院就回出生點）。回傳醒來的地點
   */
  _sendToHospital() {
    if (this.mode === 'driving') this._leaveVehicle();
    const p = this._worldPosition();
    this._leaveInterior(); // 在室內昏倒：先回到外面
    const { world } = this;
    const home = this._home;
    let hospital = null;
    let best = Infinity;
    for (const door of home ? [] : (world.doors ?? [])) {
      if (door.use !== 'hospital') continue;
      const d = Math.hypot(door.ax - p.x, door.az - p.z);
      if (d < best) {
        best = d;
        hospital = door;
      }
    }
    let spot;
    if (home) {
      spot = this._doorSpot(home); // 先到家門口（超跑停在這附近），再進到家裡
    } else if (hospital) {
      spot = this._doorSpot(hospital); // 站在醫院門口再往外一點，面向外面
    } else {
      const s = world.spawnPoint;
      spot = { x: s.x, y: world.collision.topAt(s.x, s.z, 1, world.groundHeightAt(s.x, s.z)), z: s.z, yaw: s.yaw };
    }
    this._placePlayer(spot);
    // 每次重生，兩台超跑都停在附近的路邊
    if (home) this._parkAt(home);
    else {
      this.playerCar.respawnNear(spot.x, spot.z); // [V12 超跑]
      this.p1Car.respawnNear(spot.x, spot.z); // [P1 超跑]
    }
    if (home) return this._enterInterior(home, { wake: true }) ? '家裡' : '家門口';
    return hospital ? hospital.name : '出生點附近';
  }

  /** 時間往前跳（旅館休息、上課） */
  _advanceHours(hours) {
    this.sync.time = false; // [即時天氣] 睡覺、休息跳過時間：改成遊戲時間（按 Y 回到台北現在的時間）
    const total = this.dayNight.hour + hours;
    this.day += Math.floor(total / 24);
    this.dayNight.setHour(total);
  }

  /** 睡到明天（或今天）的某個時間 */
  _sleepUntil(hour) {
    let wait = (hour - this.dayNight.hour + 24) % 24;
    if (wait < 0.25) wait += 24;
    this._advanceHours(wait);
  }

  // ---------- 自己的家 ----------

  /**
   * 玩家的家（只有信義區）。存檔記住門的 id，和用第幾版規則分配的（homeRule）：
   * - 存檔裡的家還在就用它。舊規則分到的平房（2026-12-14 開發中的版本），附近有公寓時搬到公寓，只搬一次。
   * - 同時開著好幾個分頁時，用別的分頁剛用新規則分到的家，大家才會是同一間。
   * - 第一次玩：在 near 附近隨機挑一間門口站得下人的公寓（優先挑面向馬路的，見 Home.js）。
   * 以後做買房子時直接 life.setHome(door.id) 就好，homeRule 不用動，買的房子不會被換掉。
   */
  _setupHome(near) {
    const { world, config } = this;
    const data = this.life.data;
    const welcomeBack = (door) => `你在家門口：${door.address || '我的家'}（小地圖上的「家」）`;
    const settle = (door) => {
      if (data.homeRule !== HOME_RULE) {
        data.homeRule = HOME_RULE;
        this.save.markDirty();
      }
      return door;
    };
    restoreHomes(world, data.homes); // [北台灣] 在信義區外面買的房子
    const saved = findHome(world, this.life.home);
    const lost = saved ? null : missingHome(this.life);
    if (lost) {
      // [北台灣] 家在信義區外面，可是這次北台灣的地圖讀不到：先從信義區的房子出發，存檔不動（下次還是原本的家）
      const other = (data.homes ?? []).map((item) => findHome(world, item.id)).find(Boolean) ?? pickHome(world, near, { apartmentsOnly: true });
      this._welcome = `你的家（${lost.door.road || '信義區外面'}）附近的地圖這次讀不到，先從信義區出發；重新整理網頁再試一次`;
      return other;
    }
    this._sortHomes(saved, near);
    if (saved && (data.homeRule === HOME_RULE || isApartment(saved))) {
      this._welcome = this._homeReturned ?? welcomeBack(saved);
      return settle(saved);
    }
    const stored = this.save.stored();
    const shared = stored?.homeRule === HOME_RULE ? findHome(world, stored.home) : null;
    if (shared) {
      this.life.setHome(shared.id);
      this._welcome = welcomeBack(shared);
      return settle(shared);
    }
    const probe = new CharacterMotor({
      collision: world.collision,
      groundHeightAt: (x, z) => world.groundHeightAt(x, z),
      gravity: config.player.gravity,
      stepHeight: config.player.stepHeight,
      bounds: world.playBounds,
    });
    const fits = (door) => {
      const s = this._doorSpot(door);
      return probe.fits(s.x, s.y, s.z, config.player.radius, config.player.height);
    };
    const home = pickHome(world, near, { fits, apartmentsOnly: Boolean(saved) });
    if (!home) {
      if (!saved) return null;
      this._welcome = welcomeBack(saved); // 附近沒有公寓：留在原本的家
      return settle(saved);
    }
    this.life.setHome(home.id);
    settle(home);
    this.save.flush(); // 馬上寫入：同時開著的其他分頁也會用這一間
    const where = `${home.address || '住宅'}（小地圖上的「家」），回家可以睡覺存檔、換衣服、叫車`;
    this._welcome = saved ? `搬到新家了：${where}` : `歡迎來到信義區！這是你的家：${where}`;
    return home;
  }

  /**
   * [我的房子] 舊存檔：以前買新房子時，原本的房子會被拿走。名下只剩一間、而且是用買的，
   * 就補一間出生點附近的公寓還給玩家（只做一次；不一定是原本那一間）
   */
  _sortHomes(saved, near) {
    const { data } = this.life;
    if (data.homes || !saved) return;
    data.homes = [];
    this.life.addHome(saved.id, data.homePaid ?? 0);
    if (!(data.homePaid > 0)) return;
    const starter = pickHome(this.world, near, { fits: () => true, apartmentsOnly: true });
    if (!starter || starter.id === saved.id) return;
    this.life.addHome(starter.id, 0);
    this._homeReturned = `還給你一間原本的房子：${starter.address || '出生點附近的公寓'}（按 B → 我的房子）`;
  }

  /** [我的房子] 換主要的家：打開遊戲、昏倒醒來、叫車都在這裡 */
  _setMainHome(door) {
    this._home = door;
    this.life.data.home = door.id;
    this._refreshHomeMarkers();
    this.save.flush();
  }

  /** [我的房子] 小地圖、大地圖上的家 */
  _refreshHomeMarkers() {
    restoreHomes(this.world, this.life.data.homes); // [北台灣] 剛在信義區外面買的房子：走遠了也要留著
    if (!this.minimap) return;
    const home = this._home;
    this.minimap.home = home ? { x: home.ax, z: home.az, color: '#ffb02e', label: '家' } : null;
    const doors = this.world.doors ?? [];
    this.minimap.homes = (this.life.data.homes ?? [])
      .filter((item) => item.id !== home?.id)
      .map((item) => doors.find((door) => door.id === item.id))
      .filter(Boolean)
      .map((door) => ({ id: door.id, x: door.ax, z: door.az, color: '#ffb02e', label: '家', address: door.address })); // [網購] 名下每一間都是「家」
  }

  /** 家裡的衣櫃：換衣服（記在存檔裡，下次打開遊戲還是穿這套） */
  _wear(id) {
    const outfit = findOutfit(id);
    this.life.setOutfit(outfit.id);
    this._applyLook();
  }

  /** [消費] 角色的樣子：衣服＋配件（鞋子、包包）＋髮型（Outfits.js 的 lookColors；都是預設值時用原本的樣子） */
  _applyLook() {
    this.character.setColors(this.police?.jail.look ?? lookColors(this.life.data)); // [監獄] 服刑中穿囚服
    this.multiplayer?.lookChanged(); // [多人連線] 別人也看到新衣服
  }

  /** [消費] 買了房子：新家變成小地圖上的「家」、昏倒醒來和下次打開遊戲的地方，然後直接走進新家 */
  _moveHome(door) {
    this._setMainHome(door);
    this._startTransition(() => {
      this._leaveInterior();
      if (!this._enterInterior(door)) this._placePlayer(this._doorSpot(door));
      this.hud.showToast(`搬進新家了！${door.address || ''}。原本的房子還是你的（按 B → 我的房子）`, 4800);
    });
  }

  /**
   * [回家] 一鍵傳送回家（0 鍵、手機上的「回家」按鈕）：淡出淡入，直接走進家裡。
   * 被通緝、坐牢、打工、開飛機、坐公車、在捷運站裡時不能傳送（不然可以用來逃跑、逃票）。回傳 true = 開始傳送
   */
  goHome() {
    const home = this._home;
    const no = (text) => {
      this.hud.showToast(text, 2400);
      return false;
    };
    if (this._transition || this._busy) return false;
    if (!home) return no('你還沒有家（打開手機 → GO 購物可以買房子）');
    const why = this._teleportBlocked('傳送回家');
    if (why) return no(why);
    if (this.interiors.active && !this.interiors.variant && this.interiors.door?.id === home.id) return no('你已經在家裡了');
    this._startTransition(() => {
      if (this.mode === 'driving') {
        if (this.multiplayer?.riding) this.multiplayer._stopRide(); // [多人連線] 坐朋友的車：先下車
        this._leaveVehicle(); // 車子留在原地（回家後可以用鑰匙架把超跑叫過來）
      }
      this._leaveInterior();
      if (!this._enterInterior(home)) this._placePlayer(this._doorSpot(home));
      this.hud.showToast(`回到家了：${home.address || '我的家'}`, 2400);
    });
    return true;
  }

  /**
   * [回家]［傳送陣］現在不能傳送的原因（可以傳送就回傳 null）。what：'傳送回家'／'傳送'
   * outlaw：被通緝、坐牢時也可以（傳送陣；從牢房傳走算逃獄）
   */
  _teleportBlocked(what, { outlaw = false } = {}) {
    if (!outlaw && this.police?.jail?.active) return `你在坐牢，不能${what}`;
    if (!outlaw && (this.police?.stars ?? 0) > 0) return `被通緝時不能${what}，先甩掉警察`;
    if (this.jobs?.active) return `打工中不能${what}（按 J 可以結束打工）`;
    if (this.transit?.pilot?.active) return `開飛機時不能${what}，先降落下飛機`;
    if (this.mode === 'copilot') return `坐在飛機上不能${what}，先下飛機`; // [副駕駛]
    if (this.transit?.busRide?.riding) return `坐公車時不能${what}，先下車`;
    if (!this.interiors.active) return null;
    const { variant } = this.interiors;
    if (variant === 'flight') return `飛行中不能${what}`;
    if (variant === 'train' || variant === 'arrive' || variant === 'transfer' || this.interiors.door?.mrt) return `在捷運站裡不能${what}，先出站`;
    return null;
  }

  /** [P1 超跑] 家裡的鑰匙架：把 V8 油電超跑叫到家門口附近的路邊 */
  _summonP1() {
    if (!this._home || !this.p1Car?.car) return false;
    this._parkAt(this._home, { svj: false, announce: false });
    return true;
  }

  /** 家裡的鑰匙架：把超跑叫到家門口附近的路邊 */
  _summonCar() {
    if (!this._home || !this.playerCar.car) return false;
    this._parkAt(this._home, { p1: false }); // 用 [V12 超跑] 的重生方法：停到附近的路邊、熄火、加滿油
    return true;
  }

  /** 家裡電視的新聞：時間、天氣、氣溫 */
  _newsText() {
    return `新聞快報：現在 ${this.dayNight.label}，信義區${this.weather.label}，氣溫 ${Math.round(this._temperature())}°C`;
  }

  /** 氣溫：[即時天氣] 跟著台北天氣時是真的氣溫；不然看季節和時間估計（下午最熱、半夜最涼，下雨涼一點） */
  _temperature() {
    return this.weather.temperature(this.dayNight.hour);
  }

  // ---------- [即時天氣] 台北現在的時間和天氣 ----------

  /** 抓到台北現在的天氣（每 10 分鐘一次） */
  _onLiveWeather(data) {
    this.hud.setWeatherCredit(WEATHER_CREDIT); // CC BY 4.0：畫面上要標示資料來源
    if (!this.sync.weather) return;
    this.weather.setLive(data, { instant: !this._liveWeatherSeen && !this.playing }); // 還沒開始玩時直接變過去，玩的時候慢慢變
    this._liveWeatherSeen = true;
  }

  /** Y：時間和天氣跟著台北現在；都已經跟著時再按一次，改回遊戲自己的時間和天氣 */
  _toggleLiveSync() {
    const on = !(this.sync.time && this.sync.weather);
    this.sync.time = on;
    this.sync.weather = on;
    const settings = this.save.data.settings;
    if (settings) {
      settings.realTime = on; // 存起來：下次打開遊戲也一樣（按 T、R、睡覺只是暫時的）
      settings.realWeather = on;
      this.save.markDirty();
    }
    if (!on) {
      this.weather.clearLive();
      this.hud.showToast('即時同步：關閉（時間照遊戲的速度走、天氣自己變化；再按 Y 打開）', 2600);
      return;
    }
    this.dayNight.setHour(taipeiNow().hour);
    const live = this.liveWeather;
    if (live.usable) {
      this.weather.setLive(live.data);
      this._liveWeatherSeen = true;
      this.hud.showToast(`即時同步：台北現在 ${this.dayNight.label}　${live.data.label} ${Math.round(live.data.temperature)}°C`, 2600);
    } else {
      const why = live.status === 'offline' ? '抓不到天氣（可能沒有網路），' : '天氣讀取中，'; // 先看上次的結果，再重新抓
      live.refresh();
      this.hud.showToast(`即時同步：台北現在 ${this.dayNight.label}（${why}先用遊戲裡的天氣）`, 2800);
    }
  }

  /** 畫面右上角顯示的同步狀態 */
  _syncMark() {
    const liveWeather = this.weather.isLive;
    if (this.sync.time && liveWeather) return '台北即時';
    if (this.sync.time) return '台北時間';
    return liveWeather ? '天氣即時' : '遊戲時間';
  }

  // ---------- 視角與鏡頭 ----------

  _toggleView() {
    this.view = this.view === 'third' ? 'first' : 'third';
    this._applyView();
    const scooter = this.mode === 'driving' && this.vehicle.spec.kind === 'scooter';
    const names =
      this.mode === 'driving' ? { third: '追車視角', first: scooter ? '騎士視角' : '駕駛座視角' } : { third: '第三人稱視角', first: '第一人稱視角' };
    this.hud.showToast(names[this.view], 1400);
  }

  /** 依照目前的狀態（走路／開車、第一／第三人稱）調整鏡頭、角色與畫面提示 */
  _applyView() {
    const driving = this.mode === 'driving';
    const first = this.view === 'first';
    const tp = this.config.camera.thirdPerson;
    if (first) this.player.setPitchLimits();
    else this.player.setPitchLimits(tp.pitchMin, tp.pitchMax);
    this.firstPersonRig.reset();
    this.thirdPersonRig.reset();
    if (driving) this.vehicleRig.reset(this.vehicle);
    // 駕駛座視角看儀表板就好，畫面上的時速表收起來；第一人稱騎機車時不畫自己的騎士
    this.hud.setMode({ driving, crosshair: !driving && first, speed: driving && !first });
    if (this.mode === 'copilot') this.multiplayer?.planes?.applyHud(); // [副駕駛] 走路的按鍵說明收起來
    this.vehicles.setHiddenRider(driving && first && this.seat === 'driver' ? this.vehicle : null); // [座位] 乘客由 _updateSeat 決定
    this._prompt = null;
    this.hud.setPrompt(null);
  }

  _updateCamera(dt) {
    // [飛機破圖] 開飛機看機外（鏡頭離飛機 50 公尺）：鏡頭的最近距離拉到 1 公尺，遠處的深度精準很多，飛機、城市不會閃爍破圖
    const near = (this.mode === 'flying' || this.mode === 'copilot') && this.view !== 'first' ? 1 : this.config.camera.near;
    if (this.camera.near !== near) {
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }
    if (this.mode === 'flying') return this.transit.pilot.updateCamera(dt); // [飛機]
    if (this.mode === 'copilot') return this.multiplayer.planes.updateCamera(dt); // [副駕駛]
    if (this.mode === 'driving') this.vehicleRig.update(dt, this.vehicle, this.view);
    else if (this.view === 'first') this.firstPersonRig.update(dt, this.player);
    else this.thirdPersonRig.update(dt, this.player);
    this.boarding?.updateCamera(dt); // [上下車] 走路 ↔ 開車的鏡頭滑過去
  }

  /** 駕駛座視角：駕駛艙跟著車子，更新方向盤、指針、儀表數字 */
  _updateCockpit(dt) {
    const active = this.mode === 'driving' && this.view === 'first';
    const info = this._cockpitInfo;
    if (active) {
      info.clock = this.dayNight.label;
      info.weather = this.weather.label;
      info.night = this.dayNight.lights;
      info.temperature = this._temperature();
      this.cockpit.mirrorsOn = this.config.camera.vehicle.mirrors !== false && this.quality.level.shadows;
    }
    info.passenger = this.passenger; // [座位] 乘客：方向盤上沒有玩家的手
    info.handsOff = this.autopilot?.tickHands?.(dt) ?? 0; // [自動駕駛] 自動駕駛中：手離開方向盤（第三人稱的姿勢也用這個）
    this.cockpit.update(dt, this.vehicle, active, info);
  }

  _updateCharacter(dt) {
    const onFoot = this.mode === 'onFoot';
    this.character.visible = onFoot && this.view === 'third' && this.thirdPersonRig.currentDistance > HIDE_CHARACTER_DISTANCE;
    if (this.skydive?.active) this.skydive.updateCharacter(dt); // [跳傘] 趴著往下掉、吊在降落傘下面
    else if (onFoot && !this.boarding?.active) this.character.update(dt, this.player);
    this.weapons?.poseCharacter(dt); // [武器] 舉槍、揮刀；第一人稱手上的武器
    this.teleporter?.poseCharacter(); // [傳送陣] 浮起來、旋轉、變成光
    this._updateSeat(); // [座位] 乘客的眼睛、機車後座的自己
    this.boarding?.updateCharacter(); // [上下車] 動作中的玩家、坐在車裡的自己
  }

  /** [地圖導航] M：打開全螢幕地圖。遊戲暫停（不顯示暫停畫面），放開滑鼠讓你點地圖 */
  _openMap() {
    this.bigMap.open();
    this._setPlaying(false, false);
    this.input.releaseLock();
  }

  /** [地圖導航] 地圖關掉了：繼續遊戲（重新鎖定滑鼠） */
  _closeMap() {
    // 按 Esc 不算「使用者操作」，瀏覽器不讓程式鎖定滑鼠：改成顯示暫停畫面，點一下就繼續
    if (this.input.dragLook || navigator.userActivation?.isActive !== false) this._requestPlay();
    else this.hud.showPaused();
    // 鎖定滑鼠沒成功（例如瀏覽器要求等一下）：也顯示暫停畫面
    clearTimeout(this._mapResumeTimer);
    this._mapResumeTimer = setTimeout(() => {
      if (!this.playing && !this.bigMap.isOpen) this.hud.showPaused();
    }, 800);
  }

  _setPlaying(playing, overlay = true) {
    if (this.playing && !playing) this._lastUnlockTime = performance.now();
    this.playing = playing;
    this._pausedTimer = 0;
    if (!playing) this.menu.close(); // 暫停時把店家選單關掉（繼續之後再按 E 打開）
    if (!playing) this.touch?.releaseAll(); // [手機觸控] 暫停時放開搖桿和按鈕
    if (!playing) for (const car of this.vehicles.cars) car.impact = 0; // 暫停時鏡頭不要一直震動
    if (playing) this.hud.showPlaying();
    else if (overlay) this.hud.showPaused(); // [地圖導航] 打開地圖時不顯示暫停畫面
    if (playing && this._welcome) {
      this.hud.showToast(this._welcome, 4200); // 告訴玩家家在哪裡（只在第一次按「開始」時）
      this._welcome = null;
    }
  }

  /** 陰影範圍放在鏡頭前方一點，眼前看到的地方才有陰影 */
  _updateShadowFocus() {
    const { position, rotation } = this.camera;
    const ahead = this.config.graphics.shadowDistance * 0.4;
    this._shadowFocus.set(
      position.x - Math.sin(rotation.y) * ahead,
      this.player.position.y,
      position.z - Math.cos(rotation.y) * ahead,
    );
  }

  // ---------- 時間與天氣 ----------

  /** 日夜與天氣：時間往前走（按住 T 快轉），城市的燈光跟著天色亮起來；雲、雨、閃電 */
  _updateTimeOfDay(dt) {
    const { dayNight, weather } = this;
    if (this.sync.weather) this.liveWeather.update(); // [即時天氣] 時間到了（每 10 分鐘）才會真的去抓；關掉同步時不抓
    const eye = this.camera.position;
    const covered = (this.world.region?.tunnels?.tubeAt(eye.x, eye.y, eye.z) ?? null) !== null; // [北台灣隧道] 隧道裡面不會下雨
    weather.update(dt, { camera: this.camera, lights: dayNight.lights, running: this.playing, covered });
    const hourBefore = dayNight.hour;
    const fast = this.playing && !this._busy && this.input.isDown('KeyT');
    if (fast && this.sync.time) {
      // [即時天氣] 按住 T 快轉：改成遊戲時間（按 Y 回到台北現在的時間）
      this.sync.time = false;
      this.hud.showToast('快轉時間：改成遊戲時間（按 Y 回到台北現在的時間）', 2600);
    }
    if (this.sync.time) dayNight.setHour(taipeiNow().hour); // [即時天氣] 跟著台北現在的時間
    dayNight.update(dt, {
      camera: this.camera,
      fast,
      running: this.playing && !this.sync.time,
      overcast: weather.overcast,
      rain: weather.rain,
    });
    if (dayNight.hour < hourBefore - 12) this.day++; // 過了半夜十二點
    weather.applyFlash(this.environment, this.renderer);
    this.vehicles.setNight(Math.round(dayNight.lights * 10) / 10);
    // 路燈的真光源以玩家前方一點點為中心（鏡頭看得到的地方優先）
    const driving = this.mode === 'driving';
    const target = this._worldPosition();
    const ahead = driving ? 10 : 5;
    const yaw = this._worldYaw(this.camera.rotation.y);
    this._lightFocus.set(target.x - Math.sin(yaw) * ahead, target.y, target.z - Math.cos(yaw) * ahead);
    this.nightLights.update(dayNight.lights, driving ? this.vehicle : null, this._lightFocus, weather.wetness, target);
  }

  // ---------- 任務與小地圖 ----------

  /** [打工] J：打工選單（信義區）；棋盤城市沒有打工，只有任務光柱 */
  _onJobKey() {
    if (this.jobs) this.jobs.openMenu();
    else this.hud.showToast('打工只有信義區（真實地圖）才有；這裡可以走進 $、★ 光柱接任務', 2800);
  }

  _updateMissions(dt) {
    const driving = this.mode === 'driving';
    const position = this._worldPosition();
    const speed = driving ? this.vehicle.forwardSpeed : 0;
    const status = this._missionStatus;
    const flying = this.mode === 'flying' || this.mode === 'copilot'; // [飛機] 開飛機時不會碰到任務光柱
    status.x = flying ? 1e7 : position.x;
    status.z = flying ? 1e7 : position.z;
    status.driving = driving;
    status.speed = speed;
    this.missions.update(dt, status, this.playing);

    let facing = this.player.yaw;
    if (driving) facing = this.vehicle.yaw;
    else if (this.mode === 'flying') facing = this.transit.pilot.yaw; // [飛機]
    else if (this.view === 'third') facing = this.character.root.rotation.y;
    this.minimap.update(dt, { x: position.x, z: position.z, heading: this._worldYaw(this.camera.rotation.y), facing: this._worldYaw(facing), speed, driving });
  }

  // ---------- 聲音 ----------

  _updateAudio(dt) {
    const { audio } = this;
    if (!audio.ready) return;
    const driving = this.mode === 'driving';
    const car = driving ? this.vehicle : null;
    const focus = this._worldPosition();
    const inside = this.interiors.active; // 室內聽到的外面聲音比較小、比較悶

    // 附近有幾台正在開的車（越近算越多）
    let traffic = 0;
    for (const other of this.traffic.cars) {
      if (!other.ai || other === car) continue;
      const d = Math.hypot(other.position.x - focus.x, other.position.z - focus.z);
      if (d < 45 && Math.abs(other.forwardSpeed) > 2) traffic += 1 - d / 45;
    }

    if (this.playing) {
      // 撞擊聲：玩家附近 70 公尺內的車撞到東西
      for (const other of this.vehicles.cars) {
        if (inside || other.impact < 1.8) continue;
        const d = Math.hypot(other.position.x - focus.x, other.position.z - focus.z);
        if (d > 70) continue;
        const last = this._crashTimes.get(other) ?? -Infinity;
        if (this.clock - last < 0.3) continue;
        this._crashTimes.set(other, this.clock);
        audio.crash(other.impact, other === car ? 0 : d);
      }
      if (this.weather.strikes !== this._lastStrikes) {
        this._lastStrikes = this.weather.strikes;
        audio.thunder();
      }
      const knockdowns = this.pedestrians.stats.knockdowns;
      if (knockdowns !== this._lastKnockdowns) {
        this._lastKnockdowns = knockdowns;
        audio.thud();
      }
      // 腳步聲
      const steps = this.character.steps;
      if (steps !== this._lastSteps) {
        this._lastSteps = steps;
        if (!driving) {
          const v = this.player.velocity;
          if (this.player.swim) audio.paddle(this.player.swim.active && this.player.isRunning ? 1 : 0.3); // [游泳]
          else audio.footstep(Math.min(1, Math.max(0, (Math.hypot(v.x, v.z) - 3) / 3)), inside ? 0 : this.weather.wetness);
        }
      }
    }

    const s = this._audioState;
    s.playing = this.playing;
    s.driving = driving;
    s.speed = car ? car.forwardSpeed : 0;
    s.throttle = car ? car.controls.throttle : 0;
    s.pitch = car ? car.spec.enginePitch ?? 1 : 1; // 機車的引擎聲比較尖、公車比較低沉
    s.skid = car ? car.sideSpeed : 0;
    s.horn = driving && this.playing && this.input.isDown('KeyH');
    s.rain = this.weather.rain * (inside ? 0.25 : 1);
    s.wind = inside ? 0 : this.weather.windSpeed;
    s.night = this.dayNight.lights;
    s.traffic = inside ? traffic * 0.3 : traffic;
    audio.update(dt, s);
  }

  // ---------- 畫面資訊 ----------

  _updateHud(dt) {
    let prompt = null;
    const door = this._nearbyDoor;
    if (this.playing && !this._busy) {
      if (this.mode === 'driving') prompt = this._exitPending ? 'exiting' : null;
      else if (this.interiors.active) {
        const station = this.interiors.nearest; // 室內的櫃台、提款機、出口
        prompt = station ? `station:${this.interiors.door.id}:${this.interiors.stations.indexOf(station)}` : null;
      } else if (door) prompt = `door:${door.id}:${this._nearbyVehicle ? 1 : 0}`; // 店家門口（旁邊剛好有車時兩個提示一起顯示）
      else if (this._nearbyVehicle) prompt = 'enter';
      else if (this.mode === 'onFoot' && this.multiplayer?.rideNear) prompt = `ride:${this.multiplayer.rideNear.name}`; // [多人連線]
      else if (this.mode === 'onFoot' && this.multiplayer?.planes?.near) prompt = `copilot:${this.multiplayer.planes.near.name}`; // [副駕駛]
      else if (this.mode === 'onFoot' && this.transit?.pilot?.nearby) prompt = 'plane'; // [飛機]
    }
    if (prompt !== this._prompt) {
      this._prompt = prompt;
      if (prompt?.startsWith('door:')) {
        const parts = [`<kbd>E</kbd> ${escapeHtml(this.shops.promptFor(door))}`];
        if (this._nearbyVehicle) parts.unshift('<kbd>F</kbd> 上車');
        this.hud.setPrompt('door', parts.join('　'));
      } else if (prompt?.startsWith('station:')) {
        this.hud.setPrompt('door', `<kbd>E</kbd> ${escapeHtml(this.interiors.nearest.label)}`);
      } else if (prompt?.startsWith('ride:')) {
        this.hud.setPrompt('door', `<kbd>F</kbd> 坐 ${escapeHtml(prompt.slice(5))} 的車`); // [多人連線]
      } else if (prompt?.startsWith('copilot:')) {
        this.hud.setPrompt('door', `<kbd>F</kbd> 坐 ${escapeHtml(prompt.slice(8))} 的飛機（副駕駛）`); // [副駕駛]
      } else if (prompt === 'plane') {
        this.hud.setPrompt('door', '<kbd>F</kbd> 開飛機'); // [飛機]
      } else this.hud.setPrompt(prompt);
    }
    if (this.mode === 'driving') this.hud.setSpeed(this.vehicle.forwardSpeed * 3.6);
    this._updateStats(dt);
  }

  _updateStats(dt) {
    this._statsTimer += dt;
    if (this._statsTimer < STATS_INTERVAL) return;
    this._statsTimer = 0;
    const { player } = this;
    const where = this._worldPosition();
    let speed;
    let state;
    if (this.mode === 'driving') {
      const car = this.vehicle;
      const forward = car.forwardSpeed;
      speed = car.speed;
      if (Math.abs(forward) < 0.5) state = '停車';
      else if (forward < 0) state = '倒車';
      else if (car.controls.handbrake && Math.abs(car.sideSpeed) > 2.5) state = '甩尾';
      else state = '駕駛';
    } else {
      speed = player.horizontalSpeed;
      state = '站立';
      if (!player.onGround) state = '空中';
      else if (player.swim) state = player.swim.active ? '游泳' : '涉水'; // [游泳]
      else if (player.isRunning && speed > 0.5) state = '奔跑';
      else if (speed > 0.3) state = '行走';
      if (this.interiors.active) state = `室內・${state}`;
    }
    this.hud.setStats({
      time: `${this.dayNight.label} ${this.weather.label} ${Math.round(this._temperature())}°C · ${this._syncMark()}`, // [即時天氣]
      fps: this.quality.fps,
      quality: this.quality.level.name,
      x: where.x,
      z: where.z,
      speedKmh: speed * 3.6,
      state,
    });
  }

  _applyQuality() {
    const level = this.quality.level;
    this.environment?.setShadows(level.shadows, level.shadowMapSize);
    this.interiors?.setShadows(level.shadows);
    this._onResize();
  }

  _onResize() {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    if (width === 0 || height === 0) return; // 視窗被縮到看不見時先不處理
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.quality.pixelRatio);
    this.renderer.setSize(width, height);
  }
}
