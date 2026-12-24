import { BufferAttribute, Color } from 'three';
import { DetailCuller } from '../DetailCuller.js'; // [大地圖]
import { Terrain } from '../Terrain.js';
import { loadMapData } from './MapData.js';
import { cutRoadsAtBounds } from './cutRoads.js'; // [北台灣]
import { RoadGraph } from './RoadGraph.js';
import { RoadArea } from './RoadWidening.js';
import { addCarDealers, addWeaponShops } from '../../game/Places.js'; // [武器] addWeaponShops
import { FootprintIndex } from './FootprintIndex.js';
import { buildOsmRoads } from './OsmRoads.js';
import { buildOsmBuildings } from './OsmBuildings.js';
import { clearBuildingsFromRoads } from './RoadClearance.js';
import { groundFloatingParts } from './FloatingParts.js'; // [建築] 只有二樓以上的大樓補到地面
import { buildTaipei101, findTaipei101 } from './Taipei101.js';
import { buildMemorialHall, findLandmark } from './Landmarks.js'; // [地標] 國父紀念館
import { buildDoors } from './Doors.js';
import { Streetscape } from './Streetscape.js';
import { createStreetTextures } from './StreetTextures.js';
import { ON_GROUND, WALK_CLEAR } from '../region/lowDecks.js';
import { cutMesh, Holes } from '../region/tunnelShape.js'; // [北台灣隧道]
import { buildTrees } from '../props/Trees.js';
import { buildStreetLights } from '../props/StreetLights.js';
import { createRandom } from '../../utils/random.js';
import { smoothstep } from '../../utils/math.js';

const TERRAIN_SEGMENTS = 480; // 6 公里見方切 480 格 = 每格 12.5 公尺
const URBAN = new Color('#8c8880');
const URBAN_LIGHT = new Color('#a29d93');
const FOREST = new Color('#36552a');
const FOREST_LIGHT = new Color('#4c6f35');
const ROCK = new Color('#6f685e');
const _c = new Color();

/** 地面顏色：平地是城市（水泥灰），山坡是樹林，陡的地方露出岩石 */
function groundColor(x, z, height, slope, variation, color) {
  _c.copy(URBAN).lerp(URBAN_LIGHT, variation);
  color.copy(FOREST).lerp(FOREST_LIGHT, variation * 0.8);
  color.lerp(ROCK, smoothstep(0.35, 0.6, slope) * 0.6);
  color.lerp(_c, 1 - smoothstep(1.5, 7, height));
  return true;
}

/**
 * 真實的台北信義區：讀取整理好的地圖檔，建造地形、道路、建築、行道樹與路燈。
 * 結果寫回 world（和棋盤城市用同樣的欄位，其他系統不用知道地圖是哪來的）。
 */
export async function buildXinyiWorld(world, report) {
  const { config } = world;
  const seed = config.seed;
  const rand = createRandom(seed + 101);

  await report(0.04, '讀取台北信義區地圖資料（OpenStreetMap）…');
  // [分區載入] 地圖切成核心資料＋1 公里一格的建築（tools/split-map.mjs），同時下載
  const map = await loadMapData(`${import.meta.env.BASE_URL}data/xinyi/`, {
    onProgress: (done, total) => report(0.04 + (0.08 * done) / total, `讀取台北信義區地圖資料（OpenStreetMap）… ${done}/${total} 塊`),
  });
  world.map = map;
  if (world.useRegion) cutRoadsAtBounds(map, world.tunnelCuts ?? {}); // [北台灣] 範圍外的路、隧道的引道由北台灣的格子畫

  await report(0.12, '建造真實地形（象山、四獸山）…');
  world.terrain = new Terrain({
    seed: seed + 7,
    size: config.terrain.size,
    segments: TERRAIN_SEGMENTS,
    flatHalfSize: 0,
    base: { heightAt: (x, z) => map.terrainHeight(x, z), outside: (x, z) => map.outsideTerrain(x, z), groundColor },
  });
  world.root.add(world.terrain.build(world.textures.terrainDetail, { chunks: 8 }));
  if (map.bounds.minZ < -world.terrain.half) world.root.add(world.terrain.buildFlat({ ...map.bounds, maxZ: -world.terrain.half })); // [北台灣] 松山機場那一帶在地形範圍外面
  const heightAt = (x, z) => world.terrain.sampleHeight(x, z);
  const dug = digHoles(world.tunnelCuts?.quads); // [北台灣隧道] 隧道的引道：地面挖開
  if (dug) world.root.traverse((o) => /^Terrain/.test(o.name) && dug.cut(o));

  world.waterAreas = map.areas.filter((a) => a.kind === 'water').map((a) => a.ring); // [水面] 游泳、倒影用

  await report(0.26, '整理道路網與路口…');
  const ramps = world.lowDecks; // [北台灣] 高架道路的匝道經過的地方：不畫停車格
  const taken = ramps && ((x, z) => ramps.covers(x, z, WALK_CLEAR, 1.2, ON_GROUND));
  const graph = new RoadGraph(map, { widen: true, taken }); // [路寬] 太窄的路依兩旁空間加寬
  world.graph = graph;
  world.waterPaths = map.walks.filter((w) => !(w.layer > 0) && !w.bridge); // [水面] 水池上的步道可以站
  const groundedParts = groundFloatingParts(map.buildings); // [建築] 先補到地面，下一步才會一起避開馬路
  // 建築不能蓋到馬路上：和車道重疊的牆往後推，被道路穿過的低矮建築拿掉
  const clearance = clearBuildingsFromRoads(map.buildings, graph);
  map.buildings = map.buildings.filter((b) => !b.removed);
  const downtown = findTaipei101(map);
  addCarDealers(map.buildings, downtown?.cx ?? 0, downtown?.cz ?? 0); // [車行] 市中心附近要有汽車展示中心
  addWeaponShops(map.buildings, downtown?.cx ?? 0, downtown?.cz ?? 0); // [武器] 幾間一般商店改成武器行
  const footprints = new FootprintIndex(map.buildings);
  world.footprints = footprints;
  markRoadsThroughBuildings(graph, footprints);
  const kilometers = graph.edges.reduce((sum, e) => sum + e.length, 0) / 1000;

  await report(0.32, `鋪設 ${kilometers.toFixed(0)} 公里道路、人行道、斑馬線…`);
  const roads = buildOsmRoads(graph, map, { textures: world.textures, heightAt, footprints, seed: seed + 11, low: world.lowDecks });
  if (dug) roads.group.traverse((o) => dug.cut(o));
  world.root.add(roads.group);
  world.wetSurfaces = roads.wetSurfaces;
  world.sidewalks = roads.surface;
  world.sidewalkRuns = roads.sidewalkRuns; // [路面] 行人路線用：人行道真的有做出來的幾段
  world.collision.addSurface((x, z, maxTop) => roads.surface.surfaceAt(x, z, maxTop));

  await report(0.5, `建造 ${map.buildings.length} 棟真實建築…`);
  const tower = findTaipei101(map);
  const memorial = findLandmark(map, '國父紀念館'); // [地標] 自訂模型取代地圖的方塊
  const exclude = new Set(tower?.exclude ?? []);
  for (const id of memorial?.exclude ?? []) exclude.add(id);
  world.textures.street = createStreetTextures(seed + 21, world.anisotropy);
  const streetscape = new Streetscape({ textures: world.textures, surface: roads.surface, collision: world.collision, seed: seed + 17 });
  const buildings = buildOsmBuildings(map, { textures: world.textures, heightAt, collision: world.collision, seed: seed + 13, exclude, streetscape, footprints });
  world.windowMaterials = buildings.userData.windowMaterials;
  world.windowMaterials.push(...roads.nightMaterials); // [夜間道路] 標線晚上有反光的感覺（跟窗戶一樣由日夜系統調亮）
  world.buildingDetails = buildings.userData.details ?? null; // [建築細節] 玩家附近的公寓：立體的鐵窗、陽台、冷氣
  world.root.add(buildings);
  streetscape.busStops(graph, map.points.busStops, heightAt);
  const street = streetscape.build();
  world.windowMaterials.push(...street.glowMaterials);
  world.root.add(street.group);
  if (tower) {
    const taipei101 = buildTaipei101(tower, { textures: world.textures, heightAt });
    world.windowMaterials.push(...taipei101.windowMaterials);
    world.root.add(taipei101.group);
    // 塔身的碰撞（自訂模型取代了地圖的部件，部件的碰撞也跟著拿掉，這裡補回塔身這一塊）
    const ground = heightAt(tower.cx, tower.cz);
    world.collision.addOrientedBox(tower.cx, tower.cz, tower.half * 0.98, tower.half * 0.98, tower.angle, ground - 1, ground + 508, 'building');
  }
  world.landmark = tower;
  if (memorial) {
    // [地標] 國父紀念館：石台階、柱廊、金黃色琉璃瓦屋頂
    const hall = buildMemorialHall(memorial, { heightAt });
    world.root.add(hall.group);
    world.collision.addSurface(hall.surface);
    for (const c of hall.collision) world.collision.addOrientedBox(c.cx, c.cz, c.hx, c.hz, c.angle, c.y0, c.y1, c.kind);
    world.landmarks = { memorial };
  }

  await report(0.7, '種植行道樹與象山的樹林…');
  const groundAt = (x, z) => heightAt(x, z) + Math.max(0, roads.surface.topOffset(x, z));
  const trees = [];
  const roadArea = new RoadArea(graph.edges); // [路寬]
  world.roadArea = roadArea; // [路面] 紅綠燈桿也用它確認不在車道上
  // [路寬] 路變寬以後，站在別條路上的路燈不要（裝在牆上的除外）
  roads.lamps = roads.lamps.filter((lamp) => lamp.wall || roadArea.depth(lamp.x, lamp.z).depth < -0.15);
  // [北台灣] 高架道路的匝道從這裡經過：路燈、樹不要從橋面穿出來
  const low = world.lowDecks;
  if (low) roads.lamps = roads.lamps.filter((lamp) => !low.covers(lamp.x, lamp.z, 6.9, 0.3, ON_GROUND));
  let treesMoved = 0;
  let treesDropped = 0;
  for (const t of roads.streetTrees) {
    if (t.mapped && footprints.blocked(t.x, t.z, 0.3)) continue;
    // [路寬] OpenStreetMap 標的樹有的剛好站在車道邊上（地圖的路寬和真實的不完全一樣）：
    // 推到路邊外 0.6 公尺，推不出去就不種，不然車子（尤其是比較寬的車）會一直擦到樹幹
    if (t.mapped) {
      const x = t.x;
      const z = t.z;
      if (!roadArea.pushOut(t, 0.6) || footprints.blocked(t.x, t.z, 0.3)) {
        treesDropped++;
        continue;
      }
      if (t.x !== x || t.z !== z) treesMoved++;
    } else if (roadArea.depth(t.x, t.z).depth > -0.6) {
      // [路寬] 自己種的樹（分隔島、人行道）也一樣：分隔島寬度沿路會變（例如信義路五段公車道旁、仁愛路四段分隔島裡的迴轉道），
      // 照一個固定寬度種下去的樹有的會落在車道上，這種就不種
      treesDropped++;
      continue;
    }
    if (low?.covers(t.x, t.z, 9, 0.6, ON_GROUND)) continue;
    trees.push({
      x: t.x,
      y: groundAt(t.x, t.z),
      z: t.z,
      kind: 'broadleaf',
      scale: t.onMedian ? rand.range(1.05, 1.45) : rand.range(0.82, 1.2),
      rotation: rand.range(0, Math.PI * 2),
    });
  }
  for (const [key, list] of world._splitByRegion(trees, 400)) {
    world.root.add(buildTrees(list, { rand, collision: world.collision, castShadow: true, name: `StreetTrees ${key}` }));
  }
  const forest = scatterHillForest(map, graph, footprints, heightAt, rand).filter((t) => !dug?.holes.has(t.x, t.z, 1.5)); // 隧道的引道裡不種樹
  for (const [key, list] of world._splitByRegion(forest, 600)) {
    world.root.add(buildTrees(list, { rand, collision: null, castShadow: false, name: `HillForest ${key}` }));
  }

  await report(0.86, `設置 ${roads.lamps.length} 盞路燈…`);
  // [大地圖] 路燈也分區（每區 600 公尺），遠的區不畫（DetailCuller）；燈頭共用同一個材質，晚上才會一起亮
  for (const [key, list] of world._splitByRegion(roads.lamps, 600)) {
    const streetLights = buildStreetLights(list, { collision: world.collision });
    streetLights.name = `StreetLights ${key}`;
    const head = streetLights.userData.headMaterial;
    if (!world.lampMaterial) world.lampMaterial = head;
    else if (head && head !== world.lampMaterial) {
      streetLights.traverse((o) => {
        if (o.material === head) o.material = world.lampMaterial;
      });
      head.dispose();
    }
    world.root.add(streetLights);
  }

  await report(0.92, '安排每棟建築的大門與招牌…');
  const doorSet = buildDoors(map, { heightAt, surface: roads.surface, collision: world.collision, footprints, graph, seed: seed + 23 });
  world.root.add(doorSet.group);
  world.windowMaterials.push(doorSet.signMaterial);
  world.doors = doorSet.doors;
  world.doorIndex = doorSet.index;
  world.doorSigns = { material: doorSet.signMaterial, cells: doorSet.signCells }; // [北台灣] 外面的店用同一張招牌貼圖

  const spawn = findSpawn(map, graph, footprints, tower);
  const { bounds } = map;
  world.layout = {
    bounds,
    spawn,
    streetLights: roads.lamps,
    trees,
    driveways: [],
    houses: [],
    highway: null,
  };
  world.highway = null;
  world.playBounds = { minX: bounds.minX + 8, maxX: bounds.maxX - 8, minZ: bounds.minZ + 8, maxZ: bounds.maxZ - 8 };
  world.stats = {
    groundedParts, // [建築] 補到地面的部件數
    roadTrim: roads.trimmed, // [路面] 壓到別條路而沒做的人行道、轉角
    roads: graph.edges.length,
    clearance,
    kilometers,
    buildings: map.buildings.length,
    walls: buildings.userData.wallCount,
    trees: trees.length,
    treesOffRoad: { moved: treesMoved, dropped: treesDropped }, // [路寬] 站在路面上的地圖行道樹：推到路邊外／拿掉
    widening: graph.widening, // [路寬]
    forest: forest.length,
    lamps: roads.lamps.length,
    doors: doorSet.stats.doors,
    doorsSkipped: doorSet.stats.skipped,
    ...streetscape.stats,
  };
  world.detailCuller = new DetailCuller(world.root); // [大地圖] 遠的地方不畫小東西
  await report(1, '信義區建造完成');
}

/** [北台灣隧道] quads：引道經過的地面（一塊一塊四邊形）。回傳 { holes, cut(mesh) }：把那裡的網格挖掉（形狀由北台灣的格子畫） */
function digHoles(quads) {
  if (!quads?.length) return null;
  const holes = new Holes();
  for (const q of quads) holes.addQuad(q);
  return {
    holes,
    cut(mesh) {
      if (!mesh.isMesh) return;
      const g = mesh.geometry;
      const attributes = Object.fromEntries(Object.entries(g.attributes).map(([name, a]) => [name, { array: a.array, size: a.itemSize }]));
      const result = cutMesh(attributes, g.index.array, holes);
      if (!result) return;
      for (const [name, a] of Object.entries(result.attributes)) g.setAttribute(name, new BufferAttribute(a.array, a.size));
      g.setIndex(new BufferAttribute(result.index, 1));
    },
  };
}

/** 山坡上的樹林：每 15 公尺左右一棵，避開道路、建築與步道 */
/**
 * 道路中心線穿過建築（地面那層）超過 3 公尺的路段：標記 e.throughBuilding，NPC 車不會開進去。
 * 多半是很窄的巷子（OSM 的路比實際寬，或巷子從建築底下穿過），車子開進去會撞到牆。
 */
function markRoadsThroughBuildings(graph, footprints) {
  const STEP = 1.5;
  const p = { x: 0, z: 0, tx: 1, tz: 0 };
  let count = 0;
  for (const e of graph.edges) {
    let inside = 0;
    for (let s = 0; s <= e.length; s += STEP) {
      e.line.at(s, p);
      const b = footprints.buildingAt(p.x, p.z);
      if (b && !(b.minH > 3)) inside += STEP;
    }
    if (inside >= 3) {
      e.throughBuilding = true;
      count++;
    }
  }
  return count;
}

function scatterHillForest(map, graph, footprints, heightAt, rand) {
  // 道路格子：快速判斷某一點離道路多遠
  const CELL = 20;
  const grid = new Map();
  for (const e of graph.edges) {
    const { x, z, count } = e.line;
    for (let i = 0; i < count - 1; i++) {
      const length = Math.hypot(x[i + 1] - x[i], z[i + 1] - z[i]);
      const steps = Math.max(1, Math.ceil(length / 8));
      for (let k = 0; k <= steps; k++) {
        const px = x[i] + ((x[i + 1] - x[i]) * k) / steps;
        const pz = z[i] + ((z[i + 1] - z[i]) * k) / steps;
        const key = Math.floor(px / CELL) * 100000 + Math.floor(pz / CELL);
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(px, pz, e.half);
      }
    }
  }
  const nearRoad = (px, pz, margin) => {
    for (let ix = Math.floor((px - 24) / CELL); ix <= Math.floor((px + 24) / CELL); ix++) {
      for (let iz = Math.floor((pz - 24) / CELL); iz <= Math.floor((pz + 24) / CELL); iz++) {
        const list = grid.get(ix * 100000 + iz);
        if (!list) continue;
        for (let k = 0; k < list.length; k += 3) {
          if (Math.hypot(list[k] - px, list[k + 1] - pz) < list[k + 2] + margin) return true;
        }
      }
    }
    return false;
  };
  const { x0, z0, cell, cols, rows } = map.heightGrid;
  const trees = [];
  const step = 15;
  for (let z = z0 + step / 2; z < z0 + (rows - 1) * cell; z += step) {
    for (let x = x0 + step / 2; x < x0 + (cols - 1) * cell; x += step) {
      const px = x + rand.range(-6, 6);
      const pz = z + rand.range(-6, 6);
      const h = heightAt(px, pz);
      if (h < 6) continue;
      if (rand.chance(0.12)) continue; // 林間空地
      if (footprints.blocked(px, pz, 3) || nearRoad(px, pz, 3)) continue;
      trees.push({ x: px, y: h, z: pz, kind: rand.chance(0.18) ? 'conifer' : 'broadleaf', scale: rand.range(1.3, 2.2), rotation: rand.range(0, Math.PI * 2) });
    }
  }
  return trees;
}

/**
 * 出生點：台北 101 附近、主要道路的人行道上，面向道路前方；
 * 旁邊路邊停一台車（starter），一開始就能上車。
 */
function findSpawn(map, graph, footprints, tower) {
  const tx = tower ? tower.cx : 0;
  const tz = tower ? tower.cz : 0;
  const p = { x: 0, z: 0, tx: 1, tz: 0 };
  let best = null;
  for (const e of graph.edges) {
    if (e.internal || e.rank < 3 || e.right?.kind !== 'sidewalk' || e.length < 60) continue;
    const s0 = graph.trim(e, true, 'right') + 14;
    const s1 = e.length - graph.trim(e, false, 'right') - 24;
    for (let s = s0; s < s1; s += 4) {
      e.line.at(s, p);
      const off = e.half + e.right.width / 2;
      const x = p.x - p.tz * off;
      const z = p.z + p.tx * off;
      const d = Math.hypot(x - tx, z - tz);
      if (d < 80) continue; // 不要貼在大樓牆邊，站遠一點才看得到整棟
      if (best && d >= best.d) continue;
      if (footprints.blocked(x, z, 1.5)) continue;
      const crossing = e.crosswalks.some((c) => Math.abs(c.s - s) < 12);
      if (crossing) continue;
      best = { d, e, s, x, z, tx: p.tx, tz: p.tz };
    }
  }
  if (!best) return { x: 0, z: 0, yaw: 0, starter: null };
  const { e, s } = best;
  e.line.at(s + 9, p);
  const carOffset = e.half - 1.2;
  return {
    x: best.x,
    z: best.z,
    yaw: Math.atan2(-(tx - best.x), -(tz - best.z)), // 面向台北 101
    starter: { x: p.x - p.tz * carOffset, z: p.z + p.tx * carOffset, yaw: Math.atan2(-p.tx, -p.tz) },
  };
}
