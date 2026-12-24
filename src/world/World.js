import { Group } from 'three';
import { Terrain } from './Terrain.js';
import { createTextureSet } from './textures.js';
import { generateCityLayout } from './city/CityLayout.js';
import { buildRoads } from './city/Roads.js';
import { buildBuildings } from './city/Buildings.js';
import { buildHouses } from './city/Houses.js';
import { buildHighway } from './Highway.js';
import { buildTrees } from './props/Trees.js';
import { buildStreetLights } from './props/StreetLights.js';
import { CollisionWorld } from '../physics/CollisionWorld.js';
import { createRandom } from '../utils/random.js';
import { createNoise2D } from '../utils/noise.js';
import { buildXinyiWorld } from './xinyi/XinyiWorld.js';
import { RegionWorld, loadManifest } from './region/RegionWorld.js'; // [北台灣]
import { LowDecks } from './region/lowDecks.js';

/** [北台灣] 信義區外面接上整個北台灣（網址加 ?region=0 可以關掉，只玩信義區） */
function useRegion(config) {
  const asked = new URLSearchParams(window.location.search).get('region');
  if (asked === '0' || asked === 'off') return false;
  return config.world.region !== false;
}

/** 要用哪一張地圖：網址加上 ?map=grid 或 ?map=xinyi 可以臨時切換（方便比較） */
export function chooseMap(config) {
  const asked = new URLSearchParams(window.location.search).get('map');
  return asked === 'grid' || asked === 'xinyi' ? asked : config.world.map ?? 'grid';
}

/**
 * 遊戲世界：地形 + 城市 + 植物 + 路燈，以及它們的碰撞資料。
 */
export class World {
  constructor({ scene, config, anisotropy = 1 }) {
    this.config = config;
    this.anisotropy = anisotropy;
    this.collision = new CollisionWorld(16);
    this.root = new Group();
    this.root.name = 'World';
    scene.add(this.root);

    this.textures = null;
    this.terrain = null;
    this.layout = null;
    this.highway = null; // 環城高架快速道路（規劃資料，見 Highway.js）
    this.playBounds = null;
    this.windowMaterials = []; // 建築外牆（晚上窗戶會亮）
    this.lampMaterial = null; // 路燈燈頭
    this.wetSurfaces = []; // 下雨會變濕的地面
    this.mapName = chooseMap(config); // 'xinyi' 真實的台北信義區｜'grid' 棋盤式虛構城市
    this.map = null; // 真實地圖資料（xinyi）
    this.graph = null; // 真實道路網（xinyi）
    this.region = null; // [北台灣] 信義區外面的大地圖（RegionWorld）
    this.lowDecks = null; // [北台灣] 信義區裡面離地不高的橋面（匝道）
    this.tunnelCuts = null; // [北台灣隧道] 信義區裡面的隧道（北台灣的格子畫的）：地面要挖開的地方、要拿掉的路
    this.useRegion = this.mapName === 'xinyi' && useRegion(config);
    this.roamBounds = null; // [北台灣] 玩家可以走、開車的範圍（有北台灣地圖時比 playBounds 大很多）
  }

  /**
   * 分步驟建造世界；每一步之間讓瀏覽器有機會更新載入畫面。
   * @param {(progress: number, text: string) => Promise<void>} report
   */
  async build(report) {
    const { config } = this;
    const seed = config.seed;
    const rand = createRandom(seed + 101);

    await report(0, '繪製建築外牆與路面材質…');
    this.textures = createTextureSet(seed, this.anisotropy);
    if (this.mapName === 'xinyi') {
      const regionBase = `${import.meta.env.BASE_URL}data/north/`;
      const manifest = this.useRegion ? await loadManifest(regionBase).catch(() => null) : null;
      if (manifest?.lowDecks?.length) this.lowDecks = new LowDecks(manifest.lowDecks); // [北台灣] 匝道經過的地方不放路燈、樹、人行道
      if (manifest?.coreCuts) this.tunnelCuts = { quads: manifest.coreCuts, takes: manifest.coreTakes, ramps: manifest.coreRamps };
      await buildXinyiWorld(this, report);
      if (this.useRegion) {
        // [北台灣] 信義區外面：台北、新北、基隆、桃園、新竹、宜蘭（邊走邊載入）
        try {
          const coarse = window.matchMedia?.('(pointer: coarse)')?.matches;
          this.region = new RegionWorld(this, { base: regionBase, quality: coarse ? 'low' : 'high', manifest });
          await this.region.init(report);
        } catch (error) {
          console.warn('[北台灣] 地圖讀不到，只用信義區：', error);
          this.region = null;
        }
      }
      return;
    }

    await report(0.12, '規劃城市街道…');
    this.layout = generateCityLayout(config.city, seed);
    const { bounds } = this.layout;

    await report(0.2, '產生遠方丘陵與山脈…');
    this.terrain = new Terrain({
      seed: seed + 7,
      size: config.terrain.size,
      segments: config.terrain.segments,
      flatHalfSize: Math.max(bounds.maxX, bounds.maxZ) + config.terrain.flatMargin,
    });
    this.root.add(this.terrain.build(this.textures.terrainDetail));

    await report(0.35, '鋪設道路、人行道與斑馬線…');
    const roads = buildRoads(this.layout, { textures: this.textures, collision: this.collision });
    this.wetSurfaces = roads.userData.wetSurfaces;
    this.root.add(roads);

    await report(0.5, `建造 ${this.layout.buildings.length} 棟建築…`);
    const buildings = buildBuildings(this.layout.buildings, { textures: this.textures, collision: this.collision, rand });
    this.windowMaterials = buildings.userData.windowMaterials;
    this.root.add(buildings);

    const { houses, hedges } = this.layout;
    if (houses.length > 0) {
      await report(0.6, `蓋郊區 ${houses.length} 戶住宅…`);
      const suburb = buildHouses(houses, hedges, { collision: this.collision, rand: createRandom(seed + 141) });
      this.windowMaterials = [...this.windowMaterials, ...suburb.userData.windowMaterials];
      this.wetSurfaces = [...this.wetSurfaces, ...suburb.userData.wetSurfaces];
      this.root.add(suburb);
    }

    this.highway = this.layout.highway;
    if (this.highway) {
      await report(0.66, '架設環城高架快速道路與交流道…');
      const hw = this.highway;
      const highway = buildHighway(hw, { textures: this.textures, collision: this.collision });
      this.wetSurfaces = [...this.wetSurfaces, ...highway.userData.wetSurfaces];
      this.root.add(highway);
      // 橋面和匝道是可以開上去、走上去的路面
      this.collision.addSurface((x, z, maxTop) => hw.surfaceAt(x, z, maxTop));
    }

    const margin = config.world.playableMargin;
    this.playBounds = {
      minX: bounds.minX - margin,
      maxX: bounds.maxX + margin,
      minZ: bounds.minZ - margin,
      maxZ: bounds.maxZ + margin,
    };

    await report(0.72, '種植行道樹、公園與城外樹林…');
    // 城市的樹分區建造：看不到的那一區整區略過不畫（城市變大以後很重要）
    for (const [key, trees] of this._splitByRegion(this.layout.trees, 400)) {
      this.root.add(buildTrees(trees, { rand, collision: this.collision, castShadow: true, name: `CityTrees ${key}` }));
    }
    const forest = this._scatterForest(rand);
    // 城外樹林離玩家較遠，不產生陰影以節省效能
    this.root.add(buildTrees(forest, { rand, collision: this.collision, castShadow: false, name: 'ForestTrees' }));

    await report(0.88, `設置 ${this.layout.streetLights.length} 盞路燈…`);
    const streetLights = buildStreetLights(this.layout.streetLights, { collision: this.collision });
    this.lampMaterial = streetLights.userData.headMaterial;
    this.root.add(streetLights);

    await report(1, '城市建造完成');
  }

  /** 角色腳下的地形高度；maxTop：能踏上去的最高高度（[北台灣隧道] 人、車在隧道裡面時才知道要站在隧道的路面上，見 RegionTunnels） */
  groundHeightAt(x, z, maxTop) {
    return this.terrain.sampleHeight(x, z, maxTop);
  }

  get spawnPoint() {
    return this.layout.spawn;
  }

  /** 依位置把物件分到 size × size 公尺的區塊（保持原本順序） */
  _splitByRegion(items, size) {
    const regions = new Map();
    for (const item of items) {
      const key = `${Math.floor(item.x / size)},${Math.floor(item.z / size)}`;
      if (!regions.has(key)) regions.set(key, []);
      regions.get(key).push(item);
    }
    return regions;
  }

  /** 在城市外圍撒下一片片樹林 */
  _scatterForest(rand) {
    const { forestTreeCount, forestRange } = this.config.world;
    const { bounds } = this.layout;
    const edge = Math.max(bounds.maxX, bounds.maxZ) + 30;
    const range = edge + forestRange;
    const grove = createNoise2D(this.config.seed + 99);
    const trees = [];

    for (let attempt = 0; trees.length < forestTreeCount && attempt < forestTreeCount * 40; attempt++) {
      const x = rand.range(-range, range);
      const z = rand.range(-range, range);
      if (Math.max(Math.abs(x), Math.abs(z)) < edge) continue;
      if (grove(x * 0.006, z * 0.006) < -0.1) continue; // 讓樹林成片分布，中間有空地
      const y = this.terrain.sampleHeight(x, z);
      if (y > 160) continue; // 高山上不長樹
      trees.push({
        x,
        y,
        z,
        kind: rand.chance(0.7) ? 'conifer' : 'broadleaf',
        scale: rand.range(0.9, 1.7),
        rotation: rand.range(0, Math.PI * 2),
      });
    }
    return trees;
  }
}
