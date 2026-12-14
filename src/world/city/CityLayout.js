import { createRandom } from '../../utils/random.js';
import { smoothstep } from '../../utils/math.js';
import { Highway } from '../Highway.js';
import { planHouseBlock } from './Houses.js';

const FLOOR_HEIGHT = 3.5; // 每層樓高（公尺），和外牆貼圖一致
const BAY_WIDTH = 3; // 每個開間寬度（公尺），和外牆貼圖一致
const MIN_LOT = 14; // 建築基地最小邊長
const MAX_LOT = 32; // 建築基地最大邊長
const LAMP_SPACING = 24;
const SUBURB_LAMP_SPACING = 32; // 住宅區的路燈比較疏

/**
 * 產生城市「規劃資料」（純資料，不含任何 3D 物件）。
 *
 * 這是程序產生的棋盤式城市。之後要接真實地理資料（例如 OpenStreetMap）時，
 * 只要寫一個輸出相同資料格式的新產生器，後面的建造程式都不用改。
 *
 * 輸出格式：
 *   bounds        城市範圍
 *   roadX/roadZ   南北向／東西向道路的中線座標
 *   roadSegments  路段 { axis, center, from, to, width, road, seg }
 *   blocks        街區 { i, j, ring, minX, maxX, minZ, maxZ, type: 'buildings' | 'park' | 'landmark' | 'highway' | 'houses' }
 *                 （依照 j * blocksX + i 排列）
 *   buildings     建築 { x, z, baseY, floors, height, style, tiers: [{ width, depth, y0, y1 }] }
 *   houses        郊區住宅（見 Houses.js）
 *   driveways     住宅車道（含跨過人行道的部分）
 *   hedges        住宅後院的樹籬
 *   highway       環城高架快速道路（Highway，沒有就是 null）
 *   trees         樹木 { x, y, z, kind, scale, rotation }
 *   streetLights  路燈 { x, y, z, rotation, deck（高架橋上的路燈）}
 *   spawn         玩家出生點 { x, z, yaw, roadX（旁邊那條路的中線）}
 *
 * 城市由內而外：市中心（downtownBlocks × downtownBlocks 個街區的高樓區）→
 * 一圈高速公路綠帶 → 外圍的郊區住宅。
 */
export function generateCityLayout(settings, seed) {
  const rand = createRandom(seed);
  const outerRand = createRandom(seed + 7331); // 市中心以外用另一組亂數，市中心才會和以前一模一樣
  const { blocksX, blocksZ, blockSize, roadWidth, sidewalkWidth, curbHeight } = settings;
  const downtownBlocks = settings.downtownBlocks ?? Math.min(blocksX, blocksZ);
  const coreRing = Math.max(0, Math.floor((Math.min(blocksX, blocksZ) - downtownBlocks) / 2));
  const highwayRing = coreRing - 1; // 市中心外面那一圈街區蓋高架道路（-1 表示沒有）
  const pitch = blockSize + roadWidth;
  const sizeX = blocksX * pitch + roadWidth;
  const sizeZ = blocksZ * pitch + roadWidth;
  const bounds = { minX: -sizeX / 2, maxX: sizeX / 2, minZ: -sizeZ / 2, maxZ: sizeZ / 2 };

  const roadX = Array.from({ length: blocksX + 1 }, (_, k) => bounds.minX + roadWidth / 2 + k * pitch);
  const roadZ = Array.from({ length: blocksZ + 1 }, (_, k) => bounds.minZ + roadWidth / 2 + k * pitch);

  const layout = {
    settings,
    bounds,
    roadX,
    roadZ,
    roadSegments: [],
    blocks: new Array(blocksX * blocksZ),
    buildings: [],
    houses: [],
    driveways: [],
    hedges: [],
    highway: null,
    trees: [],
    streetLights: [],
    spawn: null,
  };

  // ---- 道路：兩個路口之間為一個路段（road 是第幾條路、seg 是這條路的第幾段）----
  roadX.forEach((x, road) => {
    for (let seg = 0; seg < blocksZ; seg++) {
      layout.roadSegments.push({ axis: 'z', center: x, from: roadZ[seg] + roadWidth / 2, to: roadZ[seg + 1] - roadWidth / 2, width: roadWidth, road, seg });
    }
  });
  roadZ.forEach((z, road) => {
    for (let seg = 0; seg < blocksX; seg++) {
      layout.roadSegments.push({ axis: 'x', center: z, from: roadX[seg] + roadWidth / 2, to: roadX[seg + 1] - roadWidth / 2, width: roadWidth, road, seg });
    }
  });

  // ---- 街區：出生點前方固定放一座地標大樓與一座公園 ----
  const midX = Math.floor(blocksX / 2);
  const midZ = Math.floor(blocksZ / 2);
  const special = new Map([
    [`${midX - 1},${midZ - 1}`, 'landmark'],
    [`${midX},${midZ - 1}`, 'park'],
  ]);

  // 第幾圈街區（最外圈是 0）
  const ringOf = (i, j) => Math.min(i, j, blocksX - 1 - i, blocksZ - 1 - j);
  const makeBlock = (i, j) => {
    const minX = bounds.minX + roadWidth + i * pitch;
    const minZ = bounds.minZ + roadWidth + j * pitch;
    return { i, j, ring: ringOf(i, j), minX, maxX: minX + blockSize, minZ, maxZ: minZ + blockSize, type: 'buildings' };
  };
  const innerOf = (block) => ({
    minX: block.minX + sidewalkWidth,
    maxX: block.maxX - sidewalkWidth,
    minZ: block.minZ + sidewalkWidth,
    maxZ: block.maxZ - sidewalkWidth,
  });

  // 1) 市中心（和第 6 階段以前的城市完全相同：同樣的順序、同一組亂數）
  for (let j = 0; j < blocksZ; j++) {
    for (let i = 0; i < blocksX; i++) {
      if (ringOf(i, j) < coreRing) continue;
      const block = makeBlock(i, j);
      const distance = Math.hypot((block.minX + block.maxX) / 2, (block.minZ + block.maxZ) / 2);
      block.type = special.get(`${i},${j}`) ?? (distance > 160 && rand.chance(0.08) ? 'park' : 'buildings');
      layout.blocks[j * blocksX + i] = block;

      addStreetFurniture(layout, block, rand, LAMP_SPACING, block.type === 'park' ? 0.4 : 0.8);
      const inner = innerOf(block);
      if (block.type === 'park') addParkTrees(layout, inner, rand);
      else if (block.type === 'landmark') addLandmark(layout, inner, rand);
      else {
        const lots = [];
        subdivide(inner, rand, 0, lots);
        for (const lot of lots) {
          if (rand.chance(0.05)) addPocketPark(layout, lot, rand);
          else addBuilding(layout, lot, rand);
        }
      }
    }
  }

  // 2) 市中心外圍：一圈高速公路綠帶，再往外是郊區住宅
  if (highwayRing >= 0) layout.highway = new Highway(layout, highwayRing);
  const drivewaysByBlock = new Map();
  for (let j = 0; j < blocksZ; j++) {
    for (let i = 0; i < blocksX; i++) {
      const ring = ringOf(i, j);
      if (ring >= coreRing) continue;
      const block = makeBlock(i, j);
      block.type = ring === highwayRing ? 'highway' : outerRand.chance(0.07) ? 'park' : 'houses';
      layout.blocks[j * blocksX + i] = block;
      const inner = innerOf(block);
      if (block.type === 'houses') {
        const plan = planHouseBlock(block, settings, outerRand, layout.trees);
        layout.houses.push(...plan.houses);
        layout.driveways.push(...plan.driveways);
        layout.hedges.push(...plan.hedges);
        drivewaysByBlock.set(j * blocksX + i, plan.driveways);
        addStreetFurniture(layout, block, outerRand, SUBURB_LAMP_SPACING, 0.9);
      } else if (block.type === 'park') {
        addStreetFurniture(layout, block, outerRand, SUBURB_LAMP_SPACING, 0.5);
        addParkTrees(layout, inner, outerRand);
      } else {
        addStreetFurniture(layout, block, outerRand, LAMP_SPACING, 0.7);
        addParkTrees(layout, inner, outerRand, 16); // 高速公路兩旁的綠帶（橋底下的之後會拿掉）
      }
    }
  }

  // 3) 高架橋底下、住宅車道前面不放路燈和樹；高架橋中央分隔島上加路燈
  const highway = layout.highway;
  const originX = bounds.minX + roadWidth;
  const originZ = bounds.minZ + roadWidth;
  const onDriveway = (x, z, margin) => {
    const i = Math.floor((x - originX) / pitch);
    const j = Math.floor((z - originZ) / pitch);
    const list = i >= 0 && j >= 0 && i < blocksX && j < blocksZ ? drivewaysByBlock.get(j * blocksX + i) : null;
    return !!list && list.some((d) => x > d.minX - margin && x < d.maxX + margin && z > d.minZ - margin && z < d.maxZ + margin);
  };
  layout.streetLights = layout.streetLights.filter((l) => !(highway && highway.covers(l.x, l.z, 1.5)) && !onDriveway(l.x, l.z, 0.8));
  layout.trees = layout.trees.filter((t) => !(highway && highway.covers(t.x, t.z, 4)) && !onDriveway(t.x, t.z, 1.2));
  if (highway) layout.streetLights.push(...highway.lampSpots());

  // 出生點：市中心路口南側、大道東邊的人行道上，面向北方（-Z）；左前方路邊停著一台車
  layout.spawn = { x: roadX[midX] + roadWidth / 2 + 1.6, z: roadZ[midZ] + roadWidth / 2 + 14, yaw: 0, roadX: roadX[midX] };
  return layout;

  // ---------- 以下為內部小工具 ----------

  /** 人行道上的路燈與行道樹：spacing 路燈間距，行道樹種在兩盞路燈中間 */
  function addStreetFurniture(target, block, random, spacing, treeChance) {
    const edges = [
      { axis: 'x', fixed: block.minZ, inward: 1, rotation: Math.PI }, // 北側，燈臂朝 -Z
      { axis: 'x', fixed: block.maxZ, inward: -1, rotation: 0 }, // 南側，燈臂朝 +Z
      { axis: 'z', fixed: block.minX, inward: 1, rotation: -Math.PI / 2 }, // 西側，燈臂朝 -X
      { axis: 'z', fixed: block.maxX, inward: -1, rotation: Math.PI / 2 }, // 東側，燈臂朝 +X
    ];
    const count = Math.floor((blockSize - 16) / spacing) + 1;
    const first = (blockSize - spacing * (count - 1)) / 2;
    for (const edge of edges) {
      const start = edge.axis === 'x' ? block.minX : block.minZ;
      const place = (along, inset) => {
        const across = edge.fixed + edge.inward * inset;
        return edge.axis === 'x' ? { x: along, z: across } : { x: across, z: along };
      };
      for (let n = 0; n < count; n++) {
        const p = place(start + first + n * spacing, 0.6);
        target.streetLights.push({ x: p.x, y: curbHeight, z: p.z, rotation: edge.rotation });
      }
      for (let n = 0; n < count - 1; n++) {
        if (!random.chance(treeChance)) continue;
        const p = place(start + first + (n + 0.5) * spacing + random.range(-1, 1), 2.1);
        target.trees.push({ x: p.x, y: curbHeight, z: p.z, kind: 'broadleaf', scale: random.range(0.75, 1.05), rotation: random.range(0, Math.PI * 2) });
      }
    }
  }

  function addParkTrees(target, area, random, maxTrees = 28) {
    const margin = 2.5;
    const placed = [];
    for (let attempt = 0; attempt < 500 && placed.length < maxTrees; attempt++) {
      const x = random.range(area.minX + margin, area.maxX - margin);
      const z = random.range(area.minZ + margin, area.maxZ - margin);
      if (placed.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < 30)) continue;
      placed.push({ x, z });
      target.trees.push({
        x,
        y: curbHeight,
        z,
        kind: random.chance(0.3) ? 'conifer' : 'broadleaf',
        scale: random.range(0.85, 1.35),
        rotation: random.range(0, Math.PI * 2),
      });
    }
  }

  function addPocketPark(target, lot, random) {
    const count = random.int(1, 3);
    for (let n = 0; n < count; n++) {
      target.trees.push({
        x: random.range(lot.minX + 3, lot.maxX - 3),
        y: curbHeight,
        z: random.range(lot.minZ + 3, lot.maxZ - 3),
        kind: 'broadleaf',
        scale: random.range(0.8, 1.1),
        rotation: random.range(0, Math.PI * 2),
      });
    }
  }

  function addLandmark(target, area, random) {
    const cx = (area.minX + area.maxX) / 2;
    const cz = (area.minZ + area.maxZ) / 2;
    const floors = 52;
    target.buildings.push({
      x: cx,
      z: cz,
      baseY: curbHeight,
      floors,
      height: floors * FLOOR_HEIGHT,
      style: 'glass',
      landmark: true,
      tiers: [
        { width: 30, depth: 30, y0: 0, y1: 18 * FLOOR_HEIGHT },
        { width: 24, depth: 24, y0: 18 * FLOOR_HEIGHT, y1: 38 * FLOOR_HEIGHT },
        { width: 18, depth: 18, y0: 38 * FLOOR_HEIGHT, y1: floors * FLOOR_HEIGHT },
      ],
    });
    // 地標大樓前的廣場樹
    const ring = (area.maxX - area.minX) / 2 - 6;
    for (let k = -2; k <= 2; k++) {
      for (const [dx, dz] of [[k * 7, -ring], [k * 7, ring], [-ring, k * 7], [ring, k * 7]]) {
        target.trees.push({ x: cx + dx, y: curbHeight, z: cz + dz, kind: 'broadleaf', scale: random.range(0.8, 1.0), rotation: random.range(0, Math.PI * 2) });
      }
    }
  }

  function addBuilding(target, lot, random) {
    const lotW = lot.maxX - lot.minX;
    const lotD = lot.maxZ - lot.minZ;
    // 寬度取 3 公尺的倍數，窗戶才會剛好排滿整面牆
    const width = Math.max(6, Math.floor((lotW - 2) / BAY_WIDTH) * BAY_WIDTH);
    const depth = Math.max(6, Math.floor((lotD - 2) / BAY_WIDTH) * BAY_WIDTH);
    const x = (lot.minX + lot.maxX) / 2;
    const z = (lot.minZ + lot.maxZ) / 2;

    // 越接近市中心，建築越高
    const downtown = 1 - smoothstep(60, 330, Math.hypot(x, z));
    let floors = random.int(2, 6) + Math.round(downtown * (random.range(3, 10) + Math.pow(random.next(), 2.2) * 30));
    if (downtown < 0.2 && random.chance(0.06)) floors += random.int(3, 8);
    const minSide = Math.min(width, depth);
    if (minSide < 12) floors = Math.min(floors, 14);
    else if (minSide < 18) floors = Math.min(floors, 26);

    let style;
    if (floors >= 14) style = random.chance(0.7) ? 'glass' : 'office';
    else if (floors >= 6) style = random.pick(['glass', 'office', 'office', 'brick']);
    else style = random.chance(0.65) ? 'brick' : 'office';

    // 高樓有機會往上退縮（像真實摩天大樓的階梯造型）
    const tiers = [];
    let w = width;
    let d = depth;
    let y0 = 0;
    if (floors >= 16 && minSide >= 18 && random.chance(0.55)) {
      const baseFloors = Math.max(4, Math.round(floors * random.range(0.3, 0.55)));
      tiers.push({ width: w, depth: d, y0: 0, y1: baseFloors * FLOOR_HEIGHT });
      w -= 6;
      d -= 6;
      y0 = baseFloors * FLOOR_HEIGHT;
      if (floors >= 30 && Math.min(w, d) >= 18 && random.chance(0.5)) {
        const midFloors = Math.round(baseFloors + (floors - baseFloors) * random.range(0.45, 0.7));
        tiers.push({ width: w, depth: d, y0, y1: midFloors * FLOOR_HEIGHT });
        w -= 6;
        d -= 6;
        y0 = midFloors * FLOOR_HEIGHT;
      }
    }
    tiers.push({ width: w, depth: d, y0, y1: floors * FLOOR_HEIGHT });

    target.buildings.push({ x, z, baseY: curbHeight, floors, height: floors * FLOOR_HEIGHT, style, tiers });
  }
}

/** 把街區內部切成數塊建築基地 */
function subdivide(rect, rand, depth, out) {
  const w = rect.maxX - rect.minX;
  const d = rect.maxZ - rect.minZ;
  const canSplitX = w >= MIN_LOT * 2;
  const canSplitZ = d >= MIN_LOT * 2;
  const wantSplit = w > MAX_LOT || d > MAX_LOT || (depth < 3 && rand.chance(0.35));
  if (!wantSplit || (!canSplitX && !canSplitZ)) {
    out.push(rect);
    return;
  }
  const splitX = canSplitX && (!canSplitZ || w > d || (w === d && rand.chance(0.5)));
  if (splitX) {
    const cut = Math.round(Math.min(rect.maxX - MIN_LOT, Math.max(rect.minX + MIN_LOT, rect.minX + w * rand.range(0.38, 0.62))));
    subdivide({ ...rect, maxX: cut }, rand, depth + 1, out);
    subdivide({ ...rect, minX: cut }, rand, depth + 1, out);
  } else {
    const cut = Math.round(Math.min(rect.maxZ - MIN_LOT, Math.max(rect.minZ + MIN_LOT, rect.minZ + d * rand.range(0.38, 0.62))));
    subdivide({ ...rect, maxZ: cut }, rand, depth + 1, out);
    subdivide({ ...rect, minZ: cut }, rand, depth + 1, out);
  }
}
