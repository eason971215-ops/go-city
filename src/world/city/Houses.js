import { Color, Group, MeshStandardMaterial } from 'three';
import { MeshData } from '../../utils/MeshData.js';
import { staticMesh } from '../../utils/meshes.js';

const FLOOR = 3; // 住宅每層樓高（公尺）
const LOTS = 4; // 每排幾戶
const OVERHANG = 0.4; // 屋簷伸出牆外多少
const GARAGE_WIDTH = 3.6;
const GARAGE_DEPTH = 6.2;
const GARAGE_HEIGHT = 2.8;
const CHUNK = 304; // 每 4×4 個街區合併成一組模型（看不到的那組整組略過不畫）

const WALLS = ['#e9dfc8', '#dfe5ea', '#f0e8d6', '#d9c6a8', '#cbd8c2', '#e8d3c9', '#f2efe6', '#c9d2dc', '#e4d7bb', '#c2cfda', '#ead9b0', '#d6dccb'];
const ROOFS = ['#4b4e54', '#5c4737', '#7b4838', '#3f4b58', '#66645e', '#6e3f33'];
const DOORS = ['#7a3b2e', '#2f4a62', '#3d5a3a', '#5a4632', '#8a7356', '#262a30'];
const rgb = (hex) => new Color(hex).toArray();
const TRIM = rgb('#f3f0e8');
const SOFFIT = rgb('#d8d3c8');
const GARAGE_DOOR = rgb('#e6e2d8');
const CHIMNEY = rgb('#8a5a48');
const HEDGE = rgb('#3e5a2c');
const PAVING = rgb('#b9b4aa');

/**
 * 規劃一個住宅街區（純資料）：南北兩排、每排 4 戶，北排面向北邊的馬路、南排面向南邊的馬路。
 * 每戶有前院、車道（有車庫的話）、後院；樹木直接加進 trees。
 * 回傳 { houses, driveways, hedges }，driveways 包含跨過人行道的部分（路燈、行道樹、路邊停車要避開）。
 */
export function planHouseBlock(block, settings, rand, trees) {
  const { sidewalkWidth, curbHeight } = settings;
  const inner = {
    minX: block.minX + sidewalkWidth,
    maxX: block.maxX - sidewalkWidth,
    minZ: block.minZ + sidewalkWidth,
    maxZ: block.maxZ - sidewalkWidth,
  };
  const lotWidth = (inner.maxX - inner.minX) / LOTS;
  const lotDepth = (inner.maxZ - inner.minZ) / 2;
  const houses = [];
  const driveways = [];
  const midZ = (inner.minZ + inner.maxZ) / 2;

  for (const facing of [-1, 1]) {
    for (let k = 0; k < LOTS; k++) {
      const lot = {
        minX: inner.minX + k * lotWidth,
        maxX: inner.minX + (k + 1) * lotWidth,
        minZ: facing < 0 ? inner.minZ : midZ,
        maxZ: facing < 0 ? midZ : inner.maxZ,
      };
      if (rand.chance(0.05)) {
        // 空地：幾棵樹
        for (let n = rand.int(1, 3); n > 0; n--) addTree(trees, rand, rand.range(lot.minX + 2, lot.maxX - 2), rand.range(lot.minZ + 3, lot.maxZ - 3), curbHeight);
        continue;
      }
      const house = planHouse(lot, facing, rand, curbHeight);
      houses.push(house);
      if (house.driveway) {
        const d = house.driveway;
        // 車道延伸穿過人行道到路邊
        driveways.push({
          minX: d.minX,
          maxX: d.maxX,
          minZ: facing < 0 ? block.minZ : d.minZ,
          maxZ: facing < 0 ? d.maxZ : block.maxZ,
          x: (d.minX + d.maxX) / 2,
          z: facing < 0 ? block.minZ : block.maxZ,
        });
      }
      planYardTrees(house, lot, facing, rand, trees, curbHeight, lotDepth);
    }
  }
  // 兩排房子後院之間的矮樹籬
  const hedges = [{ minX: inner.minX + 0.6, maxX: inner.maxX - 0.6, minZ: midZ - 0.35, maxZ: midZ + 0.35, y0: curbHeight, y1: curbHeight + 1.1 }];
  return { houses, driveways, hedges };
}

function planHouse(lot, facing, rand, base) {
  const lotWidth = lot.maxX - lot.minX;
  const front = facing < 0 ? lot.minZ : lot.maxZ; // 地界靠馬路那一邊
  const garage = rand.chance(0.6);
  const width = garage ? rand.range(7.4, 8.8) : rand.range(8.5, Math.min(10.5, lotWidth - 2));
  const depth = rand.range(8, 10.5);
  const floors = rand.chance(0.45) ? 2 : 1;
  const setback = rand.range(6, 8);
  const total = width + (garage ? GARAGE_WIDTH : 0);
  const start = lot.minX + (lotWidth - total) * rand.range(0.3, 0.7);
  const garageWest = rand.chance(0.5);
  const x0 = garage && garageWest ? start + GARAGE_WIDTH : start;
  const x1 = x0 + width;
  const frontZ = front - facing * setback;
  const backZ = frontZ - facing * depth;
  const house = {
    x0,
    x1,
    z0: Math.min(frontZ, backZ),
    z1: Math.max(frontZ, backZ),
    x: (x0 + x1) / 2,
    z: (frontZ + backZ) / 2,
    base,
    height: floors * FLOOR,
    floors,
    facing,
    frontZ,
    ridge: rand.chance(0.7) ? 'x' : 'z',
    pitch: rand.range(0.42, 0.68),
    wall: rand.pick(WALLS),
    roof: rand.pick(ROOFS),
    door: rand.pick(DOORS),
    doorX: (x0 + x1) / 2 + (garage ? (garageWest ? 1 : -1) : rand.range(-1, 1)) * rand.range(0, width * 0.18),
    garage: null,
    driveway: null,
    chimney: rand.chance(0.35) ? { end: rand.chance(0.5) ? -1 : 1 } : null,
    seed: rand.next(),
  };
  if (garage) {
    const gx0 = garageWest ? x0 - GARAGE_WIDTH : x1;
    const gFront = frontZ + facing * rand.range(-1.5, 0.3); // 車庫比房子前緣稍微往後或往前一點
    const gBack = gFront - facing * GARAGE_DEPTH;
    house.garage = { x0: gx0, x1: gx0 + GARAGE_WIDTH, z0: Math.min(gFront, gBack), z1: Math.max(gFront, gBack), frontZ: gFront };
    house.driveway = { minX: gx0 + 0.3, maxX: gx0 + GARAGE_WIDTH - 0.3, minZ: Math.min(front, gFront), maxZ: Math.max(front, gFront) };
  }
  // 大門口到人行道的小走道
  house.walkway = { minX: house.doorX - 0.6, maxX: house.doorX + 0.6, minZ: Math.min(front, frontZ), maxZ: Math.max(front, frontZ) };
  return house;
}

function addTree(trees, rand, x, z, y) {
  trees.push({ x, y, z, kind: rand.chance(0.72) ? 'broadleaf' : 'conifer', scale: rand.range(0.8, 1.25), rotation: rand.range(0, Math.PI * 2) });
}

/** 前院一棵（不擋到車道和走道）、後院一兩棵 */
function planYardTrees(house, lot, facing, rand, trees, y, lotDepth) {
  const front = facing < 0 ? lot.minZ : lot.maxZ;
  const clear = (x) => {
    const paths = [house.walkway, house.driveway].filter(Boolean);
    return paths.every((p) => x < p.minX - 2.2 || x > p.maxX + 2.2);
  };
  if (rand.chance(0.55)) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const x = rand.range(lot.minX + 2, lot.maxX - 2);
      if (!clear(x)) continue;
      addTree(trees, rand, x, front - facing * rand.range(2.4, Math.max(2.6, Math.abs(house.frontZ - front) - 2.4)), y);
      break;
    }
  }
  const backStart = Math.abs(house.frontZ - front) + (house.z1 - house.z0) + 2.5; // 房子後面
  if (backStart < lotDepth - 2) {
    for (let n = rand.int(1, 2); n > 0; n--) {
      addTree(trees, rand, rand.range(lot.minX + 2, lot.maxX - 2), front - facing * rand.range(backStart, lotDepth - 2), y);
    }
  }
}

// ---------- 3D 模型 ----------

/**
 * 建造所有住宅：牆、斜屋頂（山牆）、窗戶（晚上部分亮燈）、大門、車庫、煙囪、車道、樹籬，以及碰撞方塊。
 */
export function buildHouses(houses, hedges, { collision, rand }) {
  const group = new Group();
  group.name = 'Houses';
  const chunks = new Map();
  const chunkAt = (x, z) => {
    const key = `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;
    let chunk = chunks.get(key);
    if (!chunk) {
      chunk = { body: new MeshData(), lit: new MeshData(), dark: new MeshData(), paving: new MeshData() };
      chunks.set(key, chunk);
    }
    return chunk;
  };

  for (const house of houses) {
    const chunk = chunkAt(house.x, house.z);
    addHouse(chunk, house, rand);
    const top = house.base + house.height + (house.ridge === 'x' ? (house.z1 - house.z0) / 2 : (house.x1 - house.x0) / 2) * house.pitch;
    collision.addBox(house.x0, -1, house.z0, house.x1, top, house.z1, 'building');
    const g = house.garage;
    if (g) collision.addBox(g.x0, -1, g.z0, g.x1, house.base + GARAGE_HEIGHT + 0.2, g.z1, 'building');
  }
  for (const hedge of hedges) {
    chunkAt((hedge.minX + hedge.maxX) / 2, hedge.minZ).body.box(hedge.minX, hedge.y0, hedge.minZ, hedge.maxX, hedge.y1, hedge.maxZ, HEDGE);
    collision.addBox(hedge.minX, -1, hedge.minZ, hedge.maxX, hedge.y1, hedge.maxZ, 'hedge');
  }

  const bodyMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 0.86 });
  const glass = { color: '#27303b', roughness: 0.22, metalness: 0.2 };
  const litMaterial = new MeshStandardMaterial({ ...glass, emissive: '#ffc986', emissiveIntensity: 0 });
  const darkMaterial = new MeshStandardMaterial(glass);
  const pavingMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -3,
  });
  for (const chunk of chunks.values()) {
    group.add(staticMesh(chunk.body.build(), bodyMaterial, { cast: true, receive: true, name: 'HouseBodies' }));
    if (!chunk.lit.isEmpty) group.add(staticMesh(chunk.lit.build(), litMaterial, { name: 'HouseWindowsLit' }));
    if (!chunk.dark.isEmpty) group.add(staticMesh(chunk.dark.build(), darkMaterial, { name: 'HouseWindows' }));
    if (!chunk.paving.isEmpty) group.add(staticMesh(chunk.paving.build(), pavingMaterial, { name: 'Driveways' }));
  }
  group.userData.windowMaterials = [litMaterial];
  group.userData.wetSurfaces = [{ material: pavingMaterial, wetRoughness: 0.4, wetShade: 0.72 }];
  return group;
}

/** 一戶房子的所有面 */
function addHouse(chunk, h, rand) {
  const { body } = chunk;
  const wall = rgb(h.wall);
  const roof = rgb(h.roof);
  const top = h.base + h.height;
  body.box(h.x0, h.base, h.z0, h.x1, top, h.z1, wall, { top: false });
  const ridgeTop = addGableRoof(body, h, top, roof, wall);

  // 窗戶：前面（大門兩側）、後面、兩側
  const f = h.facing;
  const backZ = h.frontZ - f * (h.z1 - h.z0);
  const width = h.x1 - h.x0;
  const depth = h.z1 - h.z0;
  const cx = (h.x0 + h.x1) / 2;
  const cz = (h.z0 + h.z1) / 2;
  for (let floor = 0; floor < h.floors; floor++) {
    const y = h.base + floor * FLOOR;
    const frontSlots = floor === 0 ? [h.x0 + width * 0.2, h.x1 - width * 0.2] : width > 9 ? [h.x0 + width * 0.2, cx, h.x1 - width * 0.2] : [h.x0 + width * 0.25, h.x1 - width * 0.25];
    for (const x of frontSlots) {
      if (floor === 0 && Math.abs(x - h.doorX) < 1.5) continue;
      addWindow(chunk, rand, 'z', x, h.frontZ, f, y);
    }
    for (const x of [h.x0 + width * 0.27, h.x1 - width * 0.27]) addWindow(chunk, rand, 'z', x, backZ, -f, y);
    if (depth >= 8.5) {
      if (!(h.garage && h.garage.x1 <= h.x0 + 0.01 && floor === 0)) addWindow(chunk, rand, 'x', cz, h.x0, -1, y);
      if (!(h.garage && h.garage.x0 >= h.x1 - 0.01 && floor === 0)) addWindow(chunk, rand, 'x', cz, h.x1, 1, y);
    }
  }

  // 大門
  const doorZ = h.frontZ + f * 0.03;
  body.face(
    [[h.doorX - 0.62, h.base, doorZ + f * 0.005], [h.doorX + 0.62, h.base, doorZ + f * 0.005], [h.doorX + 0.62, h.base + 2.32, doorZ + f * 0.005], [h.doorX - 0.62, h.base + 2.32, doorZ + f * 0.005]],
    [0, 0, f],
    null,
    TRIM,
  );
  body.face([[h.doorX - 0.5, h.base, doorZ + f * 0.01], [h.doorX + 0.5, h.base, doorZ + f * 0.01], [h.doorX + 0.5, h.base + 2.2, doorZ + f * 0.01], [h.doorX - 0.5, h.base + 2.2, doorZ + f * 0.01]], [0, 0, f], null, rgb(h.door));
  // 門口的台階
  body.box(h.doorX - 0.9, h.base, Math.min(h.frontZ, h.frontZ + f * 0.9), h.doorX + 0.9, h.base + 0.16, Math.max(h.frontZ, h.frontZ + f * 0.9), TRIM);

  // 煙囪
  if (h.chimney) {
    const alongX = h.ridge === 'x';
    const end = h.chimney.end;
    const a = alongX ? (end < 0 ? h.x0 + 1.3 : h.x1 - 1.3) : end < 0 ? h.z0 + 1.3 : h.z1 - 1.3;
    const b = alongX ? cz + 0.9 : cx + 0.9;
    const [x, z] = alongX ? [a, b] : [b, a];
    body.box(x - 0.4, top, z - 0.4, x + 0.4, ridgeTop + 0.9, z + 0.4, CHIMNEY);
  }

  // 車庫：平頂、白色捲門
  const g = h.garage;
  if (g) {
    const gTop = h.base + GARAGE_HEIGHT;
    body.box(g.x0, h.base, g.z0, g.x1, gTop, g.z1, wall, { top: false });
    body.box(g.x0 - 0.15, gTop, g.z0 - 0.15, g.x1 + 0.15, gTop + 0.22, g.z1 + 0.15, roof);
    const dz = g.frontZ + f * 0.03;
    const gx = (g.x0 + g.x1) / 2;
    body.face([[gx - 1.35, h.base, dz], [gx + 1.35, h.base, dz], [gx + 1.35, h.base + 2.2, dz], [gx - 1.35, h.base + 2.2, dz]], [0, 0, f], null, GARAGE_DOOR);
  }

  // 車道、走道（略高於草地）
  for (const p of [h.driveway, h.walkway]) {
    if (!p) continue;
    const y = h.base + 0.012;
    chunk.paving.face([[p.minX, y, p.minZ], [p.maxX, y, p.minZ], [p.maxX, y, p.maxZ], [p.minX, y, p.maxZ]], [0, 1, 0], null, PAVING);
  }
}

/**
 * 山牆式斜屋頂：屋脊沿著 ridge 軸，兩片斜面、屋簷下的底面、兩端的三角形山牆、屋簷的白色封簷板。
 * 回傳屋脊高度。
 */
function addGableRoof(mesh, h, top, roof, wall) {
  const alongX = h.ridge === 'x';
  const [a0, a1, b0, b1] = alongX ? [h.x0, h.x1, h.z0, h.z1] : [h.z0, h.z1, h.x0, h.x1];
  const P = alongX ? (a, y, b) => [a, y, b] : (a, y, b) => [b, y, a];
  const N = alongX ? (na, ny, nb) => [na, ny, nb] : (na, ny, nb) => [nb, ny, na];
  const o = OVERHANG;
  const pitch = h.pitch;
  const bc = (b0 + b1) / 2;
  const yRidge = top + (bc - b0) * pitch;
  const yEave = top - o * pitch;
  const len = Math.hypot(1, pitch);
  const fascia = 0.2;

  for (const side of [-1, 1]) {
    const bEdge = side < 0 ? b0 - o : b1 + o;
    const n = N(0, 1 / len, (side * pitch) / len);
    const slope = [P(a0 - o, yEave, bEdge), P(a1 + o, yEave, bEdge), P(a1 + o, yRidge, bc), P(a0 - o, yRidge, bc)];
    mesh.face(slope, n, null, roof);
    mesh.face(slope, [-n[0], -n[1], -n[2]], null, SOFFIT);
    mesh.face(
      [P(a0 - o, yEave - fascia, bEdge), P(a1 + o, yEave - fascia, bEdge), P(a1 + o, yEave, bEdge), P(a0 - o, yEave, bEdge)],
      N(0, 0, side),
      null,
      TRIM,
    );
  }
  for (const end of [-1, 1]) {
    const a = end < 0 ? a0 : a1;
    const aOut = end < 0 ? a0 - o : a1 + o;
    mesh.triangle([P(a, top, b0), P(a, top, b1), P(a, yRidge, bc)], N(end, 0, 0), null, wall);
    for (const side of [-1, 1]) {
      const bEdge = side < 0 ? b0 - o : b1 + o;
      mesh.face([P(aOut, yEave - fascia, bEdge), P(aOut, yRidge - fascia, bc), P(aOut, yRidge, bc), P(aOut, yEave, bEdge)], N(end, 0, 0), null, TRIM);
    }
  }
  return yRidge;
}

/**
 * 一扇窗：白色窗框 + 玻璃（約一半的窗戶晚上會亮燈）。
 * axis 'z'：窗戶在 z = at 的牆上，沿 x 置中於 c；axis 'x'：在 x = at 的牆上，沿 z 置中於 c。sign 是牆面朝外的方向。
 */
function addWindow(chunk, rand, axis, c, at, sign, floorY) {
  const y0 = floorY + 0.95;
  const y1 = y0 + 1.3;
  const rect = (half, lift, offset) => {
    const w = at + sign * offset;
    const lo = y0 - lift;
    const hi = y1 + lift;
    return axis === 'z'
      ? [[c - half, lo, w], [c + half, lo, w], [c + half, hi, w], [c - half, hi, w]]
      : [[w, lo, c - half], [w, lo, c + half], [w, hi, c + half], [w, hi, c - half]];
  };
  const normal = axis === 'z' ? [0, 0, sign] : [sign, 0, 0];
  chunk.body.face(rect(0.72, 0.12, 0.02), normal, null, TRIM);
  (rand.chance(0.5) ? chunk.lit : chunk.dark).face(rect(0.6, 0, 0.035), normal, null, null);
}
