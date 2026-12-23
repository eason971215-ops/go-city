import { Color, Group, MeshStandardMaterial, ShapeUtils, Vector2 } from 'three';
import { GeometryBuilder } from '../../utils/GeometryBuilder.js';
import { staticMesh } from '../../utils/meshes.js';
import { createRandom } from '../../utils/random.js';
import { clamp } from '../../utils/math.js';
import { FACADE_LAYOUT } from '../textures.js';
import { ARCADE_DEPTH, ARCADE_HEIGHT, arcadeSpan } from './Streetscape.js';
import { RoofIndex, buildRoofData } from '../roofIndex.js'; // [屋頂] 屋頂可以站上去
import { BuildingDetails } from './BuildingDetails.js'; // [建築細節] 公寓外牆立體的鐵窗、陽台、冷氣

const REGION = 480; // 分區大小（公尺）
const WALL_THICKNESS = 0.6; // 碰撞用的牆厚
const SINK = 0.6; // 牆往地下多埋一點，斜坡上才不會露出縫

/** 外牆色調（乘上外牆貼圖）：台灣公寓常見的米白、淺灰、粉紅磚、淺褐、淡綠、淡藍 */
const TINTS = {
  apartment: ['#ffffff', '#f2efe8', '#e9e2d6', '#f3d9cf', '#e6d2bd', '#d8e0d2', '#d9e0e8', '#efe3c8', '#d8d4cf', '#e8c9bb'],
  office: ['#ffffff', '#efece4', '#e6e6e6', '#f1e2d0', '#d9dde2'],
  glass: ['#dceef8', '#d3ece8', '#e2e2e2', '#cfd8ef', '#e9e1d2'],
  brick: ['#ffffff', '#e3c7b8', '#f1dcc4', '#cfc0b6'],
};
const METALNESS = { apartment: 0, office: 0.08, glass: 0.55, brick: 0 };

function facadeStyle(b) {
  if (b.style === 'home') return b.h > 70 ? 'office' : 'apartment';
  if (b.style === 'office' || b.style === 'shop' || b.style === 'public') return b.h > 55 ? 'glass' : 'office';
  return 'brick';
}

/** OpenStreetMap 的 building:colour（例如 white、#d0c0b0）→ 顏色；看不懂就回傳 null */
function parseColour(text) {
  if (!text) return null;
  try {
    const c = new Color();
    c.setStyle(text.trim().toLowerCase(), 'srgb');
    // 太深的顏色乘上貼圖會變成一團黑，拉亮一點
    const hsl = {};
    c.getHSL(hsl);
    c.setHSL(hsl.h, hsl.s * 0.7, Math.max(hsl.l, 0.55));
    return c.toArray();
  } catch {
    return null;
  }
}

/**
 * 真實建築：OpenStreetMap 的建築外框往上拉到真實高度（有樓層數就用樓層數），
 * 外牆依用途選擇貼圖（公寓、辦公大樓、玻璃帷幕、磚牆），屋頂是平頂。
 * 每一面外牆登記成一個斜的碰撞方塊（人和車都撞得到），屋頂登記成可以站上去的地板。
 */
export function buildOsmBuildings(map, { textures, heightAt, collision, seed, exclude = null, streetscape = null, footprints = null }) {
  const rand = createRandom(seed);
  const cells = textures.facades.apartment?.cells;
  const details = cells ? new BuildingDetails({ cells, footprints }) : null; // [建築細節]
  const regions = new Map();
  const region = (x, z) => {
    const key = `${Math.floor(x / REGION)},${Math.floor(z / REGION)}`;
    let r = regions.get(key);
    if (!r) {
      r = { walls: {}, roofs: new GeometryBuilder({ colors: true }) };
      regions.set(key, r);
    }
    return r;
  };
  const wallBuilder = (r, style) => (r.walls[style] ??= new GeometryBuilder({ colors: true }));
  const metersU = FACADE_LAYOUT.columns * FACADE_LAYOUT.bayWidth;
  let wallCount = 0;
  const roofList = []; // [屋頂] 每棟畫出來的建築：形狀、底部和屋頂的高度

  for (const b of map.buildings) {
    if (exclude?.has(b.id)) continue; // 改用特別做的模型（例如台北 101）
    const ring = b.ring;
    const n = ring.length / 2;
    if (n < 3) continue;
    let cx = 0;
    let cz = 0;
    let ground = 0;
    let lowest = Infinity;
    for (let i = 0; i < n; i++) {
      const h = heightAt(ring[i * 2], ring[i * 2 + 1]);
      cx += ring[i * 2] / n;
      cz += ring[i * 2 + 1] / n;
      ground += h / n;
      lowest = Math.min(lowest, h);
    }
    const y0 = b.minH > 0 ? ground + b.minH : lowest - SINK;
    const y1 = ground + b.h;
    if (y1 - y0 < 0.5) continue;

    // 面向人行道的牆：店面或騎樓（只有單純的建築，沒有分成部件的）
    const kinds = streetscape && !b.outline && !b.part ? streetscape.classify(b, ring) : null;
    // 記下來給大門用：地面高度、最低點、屋頂高度、哪幾面是店面或騎樓
    b._ground = ground;
    b._lowest = lowest;
    b._top = y1;
    b._kinds = kinds;
    // 碰撞：看得到的牆才擋人（一般建築、建築部件），離地不高的才需要。
    // 「外框」本身不畫，它常常比部件大（廣場、車道、架高的部件底下），以前用外框當碰撞會變成空氣牆，所以外框不加碰撞。
    if (!b.outline && b.minH < 3) {
      addWallColliders(collision, ring, lowest - SINK, y1, false, kinds);
      for (const hole of b.holes) addWallColliders(collision, hole, lowest - SINK, y1, true);
    }
    if (b.outline) continue; // 有「建築部件」的外框不畫（由部件畫出真正的造型）

    const style = facadeStyle(b);
    const tint = parseColour(b.color) ?? new Color(rand.pick(TINTS[style])).toArray();
    const k = rand.range(0.92, 1.03);
    const color = tint.map((c) => Math.min(1, c * k));
    const levels = Math.max(1, b.levels || Math.round((b.h - b.minH) / 3.2));
    const floor = clamp((b.h - b.minH) / levels, 2.6, 4.6);
    const metersV = floor * FACADE_LAYOUT.rows;
    const r = region(cx, cz);
    const walls = wallBuilder(r, style);
    // 每棟從貼圖不同的位置開始，避免看起來一模一樣
    const u = rand.int(0, FACADE_LAYOUT.columns - 1) / FACADE_LAYOUT.columns;
    const v0 = (y0 - ground) / metersV;
    const v1 = (y1 - ground) / metersV;
    wallCount += addWalls(walls, ring, y0, y1, u, v0, v1, metersU, color, false, kinds, ground, metersV);
    const signs = kinds ? streetscape.decorate(ring, kinds, ground, y1) : null;
    // [建築細節] 公寓：登記外牆（玩家走近時才做出立體的鐵窗、陽台、冷氣）
    if (details && style === 'apartment' && b.minH < 0.5) details.add(ring, { col0: Math.round(u * FACADE_LAYOUT.columns), floor, ground, top: y1, color, kinds, signs });
    if (streetscape && style === 'apartment' && !b.part && b.h >= 8 && b.h <= 45 && b.holes.length === 0) streetscape.roof(ring, y1);
    for (const hole of b.holes) wallCount += addWalls(walls, hole, y0, y1, u, v0, v1, metersU, color, true);

    // 平屋頂
    const shade = rand.range(0.62, 0.86);
    addRoof(r.roofs, ring, b.holes, y1, [shade, shade * 0.98, shade * 0.95]);
    roofList.push({ rings: [ring, ...b.holes], base: y0, top: y1 });
    if (b.minH > 2) addRoof(r.roofs, ring, b.holes, y0, [0.5, 0.5, 0.5], true); // 懸空部分的底面
  }

  // [屋頂] 從上面掉下來會站在屋頂上，不會穿過去掉進建築裡面
  const roofData = buildRoofData(roofList);
  if (roofData) {
    const roofs = new RoofIndex(roofData);
    const surface = (x, z, maxTop) => roofs.topAt(x, z, maxTop);
    surface.everywhere = true; // [北台灣] 壓到信義區邊界的建築整棟都算（不要在邊界切掉）
    collision.addSurface(surface);
    collision.addSolid((x, z, low, high) => roofs.solidAt(x, z, low, high));
  }

  const group = new Group();
  group.name = 'Buildings';
  group.userData.windowMaterials = [];
  const materials = {};
  const material = (style) => {
    if (materials[style]) return materials[style];
    const facade = textures.facades[style];
    const m = new MeshStandardMaterial({
      map: facade.map,
      roughnessMap: facade.roughnessMap,
      emissiveMap: facade.emissiveMap,
      emissive: '#ffffff',
      emissiveIntensity: 0,
      roughness: 1,
      metalness: METALNESS[style],
      vertexColors: true,
    });
    group.userData.windowMaterials.push(m);
    materials[style] = m;
    return m;
  };
  const roofMaterial = new MeshStandardMaterial({ map: textures.roof, roughness: 0.95, vertexColors: true });
  for (const [key, r] of regions) {
    for (const [style, builder] of Object.entries(r.walls)) {
      if (!builder.isEmpty) group.add(staticMesh(builder.build(), material(style), { cast: true, receive: true, name: `Walls-${style} ${key}` }));
    }
    if (!r.roofs.isEmpty) group.add(staticMesh(r.roofs.build(), roofMaterial, { cast: true, receive: true, name: `Roofs ${key}` }));
  }
  group.userData.wallCount = wallCount;
  if (details && details.stats.walls > 0) {
    details.material = material('apartment'); // 和公寓外牆同一個材質（晚上窗戶的燈一起亮）
    group.add(details.group);
    group.userData.details = details;
  }
  return group;
}

/**
 * 外牆：外框（和中庭的洞）的點是「從上往下看、北方在上」的逆時針方向（x 往東、z 往南），
 * 外側法線 = (-dz, dx)。洞（中庭）的牆面朝向洞裡面。貼圖寬度取整數個開間，窗戶不會被切一半。
 */
function addWalls(builder, ring, y0, y1, u, v0, v1, metersU, color, hole, kinds = null, ground = 0, metersV = 1) {
  const n = ring.length / 2;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    let ax = ring[i * 2];
    let az = ring[i * 2 + 1];
    let bx = ring[j * 2];
    let bz = ring[j * 2 + 1];
    if (!hole) [ax, az, bx, bz] = [bx, bz, ax, az]; // 交換後 U = 原本的 b - a，法線朝外
    const length = Math.hypot(bx - ax, bz - az);
    if (length < 0.05) continue;
    const bays = Math.max(1, Math.round(length / FACADE_LAYOUT.bayWidth));
    const span = (bays * FACADE_LAYOUT.bayWidth) / metersU;
    // 騎樓：1 樓往內退，外牆從騎樓頂端開始
    const arcade = kinds?.[i] === 2 && y1 - (ground + ARCADE_HEIGHT) > 0.5;
    const ya = arcade ? ground + ARCADE_HEIGHT : y0;
    const va = arcade ? ARCADE_HEIGHT / metersV : v0;
    // 從 b 往 a 展開（U = a - b、V = 上）：法線 U × V 剛好朝外
    builder.addQuad(bx, ya, bz, ax - bx, 0, az - bz, 0, y1 - ya, 0, u, va, u + span, v1, color);
    u += span;
    count++;
  }
  return count;
}

/** 平面多邊形（屋頂或懸空部分的底面），正面朝上（down = true 時朝下） */
function addRoof(builder, ring, holes, y, color, down = false) {
  const contour = [];
  for (let i = 0; i < ring.length; i += 2) contour.push(new Vector2(ring[i], ring[i + 1]));
  const holePoints = holes.map((hole) => {
    const list = [];
    for (let i = 0; i < hole.length; i += 2) list.push(new Vector2(hole[i], hole[i + 1]));
    return list;
  });
  let faces;
  try {
    faces = ShapeUtils.triangulateShape(contour, holePoints);
  } catch {
    return;
  }
  const all = contour.concat(...holePoints);
  for (const [a, b, c] of faces) {
    const pa = all[a];
    let pb = all[b];
    let pc = all[c];
    // 朝上：從上面看要逆時針（在 x 東、z 南的座標裡，外積的 y 分量 > 0）
    const up = (pb.y - pa.y) * (pc.x - pa.x) - (pb.x - pa.x) * (pc.y - pa.y) > 0;
    if (up === down) [pb, pc] = [pc, pb];
    builder.addTriangle(pa.x, y, pa.y, pb.x, y, pb.y, pc.x, y, pc.y, 8, color);
  }
}

/** 每一面外牆一個斜的碰撞方塊（往建築內側加厚） */
function addWallColliders(collision, ring, y0, y1, hole = false, kinds = null) {
  const n = ring.length / 2;
  for (let i = 0; i < n; i++) {
    if (kinds?.[i] === 2) {
      addArcadeCollider(collision, ring, kinds, i, y0, y1);
      continue;
    }
    const j = (i + 1) % n;
    const ax = ring[i * 2];
    const az = ring[i * 2 + 1];
    const bx = ring[j * 2];
    const bz = ring[j * 2 + 1];
    const dx = bx - ax;
    const dz = bz - az;
    const length = Math.hypot(dx, dz);
    if (length < 0.2) continue;
    // (dz, -dx) 是內側；方塊中心往建築裡面移半個牆厚（中庭的牆：建築在洞的外面）
    const side = hole ? 1 : -1;
    const ox = ((dz / length) * WALL_THICKNESS * side) / 2;
    const oz = ((-dx / length) * WALL_THICKNESS * side) / 2;
    collision.addOrientedBox((ax + bx) / 2 - ox, (az + bz) / 2 - oz, length / 2 + 0.05, WALL_THICKNESS / 2, Math.atan2(dz, dx), y0, y1, 'building');
  }
}

/** 騎樓那一面：牆往內退到店面的位置（兩端接著別的騎樓時讓出轉角，可以走過去；尖的轉角縮短，不會凸到人行道上） */
function addArcadeCollider(collision, ring, kinds, i, y0, y1) {
  const n = ring.length / 2;
  const j = (i + 1) % n;
  const ax = ring[i * 2];
  const az = ring[i * 2 + 1];
  const dx = ring[j * 2] - ax;
  const dz = ring[j * 2 + 1] - az;
  const length = Math.hypot(dx, dz);
  const tx = dx / length;
  const tz = dz / length;
  // 牆有厚度：正面和背面都不能超出外框
  const front = arcadeSpan(ring, kinds, i, ARCADE_DEPTH);
  const back = arcadeSpan(ring, kinds, i, ARCADE_DEPTH + WALL_THICKNESS);
  const s0 = Math.max(front.s0, back.s0);
  const s1 = Math.min(front.s1, back.s1);
  if (s1 - s0 < 0.2) return;
  const s = (s0 + s1) / 2;
  const inset = ARCADE_DEPTH + WALL_THICKNESS / 2;
  // 內側方向 (tz, -tx)，往內退 inset
  const cx = ax + tx * s + tz * inset;
  const cz = az + tz * s - tx * inset;
  collision.addOrientedBox(cx, cz, (s1 - s0) / 2 + 0.05, WALL_THICKNESS / 2, Math.atan2(dz, dx), y0, y1, 'building');
}
