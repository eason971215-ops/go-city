import { Color, Group, MeshStandardMaterial } from 'three';
import { DrapeBuilder } from './DrapeBuilder.js';
import { SurfaceGrid } from './SurfaceGrid.js';
import { CROSSWALK_WIDTH, Polyline, lanesPerDirection, travelSpan, BAY_LENGTH } from './RoadGraph.js';
import { PARK, RoadArea } from './RoadWidening.js';
import { staticMesh } from '../../utils/meshes.js';
import { createRandom } from '../../utils/random.js';
import { WALK_CLEAR } from '../region/lowDecks.js';
import { applyWater } from '../water/waterMaterial.js'; // [水面]

const REGION = 480; // 分區大小（公尺）：看不到的那一區整塊不畫
export const CURB = 0.15; // 人行道高出路面多少
const MEDIAN_CURB = 0.2; // 分隔島高出路面多少
// 各層離地多高（再加上 polygonOffset，遠處也不會互相閃爍）
const CORNER_RADIUS = 4; // [路面] 路口轉角圓弧路緣的半徑（公尺）：車子最小迴轉半徑 5.5 公尺，從外側車道右轉不會掃到
const CORNER_TANGENT_MAX = 6; // 圓弧最多讓人行道往後退幾公尺（很尖的路口不要退太多）
const Y = { paved: 0.02, lawn: 0.03, water: 0.035, road: 0.04, path: 0.036, mark: 0.055 };
/** 路面比地形高多少（晚上路燈的光圈要貼在路面上） */
export const ROAD_SURFACE_Y = Y.road;

const linear = (hex) => new Color(hex).toArray();
const WHITE = linear('#eceae3');
const YELLOW = linear('#e8b33a');
const RED = linear('#c8322a');
// 人行道地磚：灰色、紅磚色、米色（同一條路用同一種）
const SIDEWALK_TINTS = [[1, 1, 1], [1, 0.8, 0.72], [1, 0.95, 0.85], [0.92, 0.92, 0.95]];
const AREA_STYLE = {
  grass: { layer: 'lawn', color: [1, 1, 1], y: 0 },
  forest: { layer: 'lawn', color: [0.6, 0.72, 0.52], y: 0.002 },
  pitch: { layer: 'lawn', color: [0.86, 1.08, 0.8], y: 0.004 },
  parking: { layer: 'paved', color: [0.92, 0.92, 0.92], y: 0 },
  dirt: { layer: 'plain', color: linear('#8a6e52'), y: 0 },
  water: { layer: 'water', color: [1, 1, 1], y: 0 },
};

function hashString(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 依位置把幾何分到不同區塊（每區一個網格，看不到的區塊整塊略過） */
class Regions {
  constructor(factory, size = REGION) {
    this.factory = factory;
    this.size = size;
    this.map = new Map();
  }

  at(x, z) {
    const key = `${Math.floor(x / this.size)},${Math.floor(z / this.size)}`;
    let builder = this.map.get(key);
    if (!builder) {
      builder = this.factory();
      this.map.set(key, builder);
    }
    return builder;
  }

  addTo(group, material, name, options = {}) {
    for (const [key, builder] of this.map) {
      if (builder.isEmpty) continue;
      group.add(staticMesh(builder.build(), material, { name: `${name} ${key}`, ...options }));
    }
  }
}

function layerMaterial(layer, params) {
  return new MeshStandardMaterial({ ...params, polygonOffset: true, polygonOffsetFactor: -layer, polygonOffsetUnits: -layer * 2 });
}

/** 兩條直線的交點：p + d·a = q + e·b；平行時回傳 null */
function intersect(px, pz, dx, dz, qx, qz, ex, ez) {
  const det = dx * -ez - dz * -ex;
  if (Math.abs(det) < 1e-6) return null;
  const rx = qx - px;
  const rz = qz - pz;
  const a = (rx * -ez - rz * -ex) / det;
  return [px + dx * a, pz + dz * a, a];
}

/** 凸包（Andrew 單調鏈） */
function convexHull(points) {
  const pts = points.slice().sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** 只保留橫向位置 b 在 [min, max] 之間的部分（多邊形頂點是 [沿路方向 a, 橫向 b]） */
function clipLateral(poly, min, max) {
  const clip = (input, keep, edgeB) => {
    const out = [];
    for (let i = 0; i < input.length; i++) {
      const p = input[i];
      const q = input[(i + 1) % input.length];
      const pin = keep(p[1]);
      const qin = keep(q[1]);
      if (pin) out.push(p);
      if (pin !== qin) {
        const t = (edgeB - p[1]) / (q[1] - p[1]);
        out.push([p[0] + (q[0] - p[0]) * t, edgeB]);
      }
    }
    return out;
  };
  let result = clip(poly, (b) => b >= min, min);
  if (result.length >= 3) result = clip(result, (b) => b <= max, max);
  return result;
}

/** 從 [from, to] 中扣掉幾段 */
function subtractIntervals(from, to, gaps) {
  let pieces = [[from, to]];
  for (const [g0, g1] of gaps) {
    const next = [];
    for (const [a, b] of pieces) {
      if (g1 <= a || g0 >= b) next.push([a, b]);
      else {
        if (g0 > a) next.push([a, g0]);
        if (g1 < b) next.push([g1, b]);
      }
    }
    pieces = next;
  }
  return pieces.filter(([a, b]) => b - a > 0.5);
}

/**
 * 真實道路的 3D 模型：柏油路面、路口、人行道與路緣、分隔島、標線（雙黃線、車道線、紅線、停止線）、
 * 斑馬線（路口用「枕木紋」，路段中間用「斑馬紋」）、步道、公園草地、停車場、水池。
 * 人行道和分隔島會登記成可以站上去的平台。
 *
 * 回傳：group（3D 物件）、surface（人行道平台）、lamps（路燈位置）、streetTrees（行道樹位置）、wetSurfaces
 */
export function buildOsmRoads(graph, map, { textures, heightAt, footprints, seed, low = null }) {
  const group = new Group();
  group.name = 'Roads';
  const { builders, surface, lamps, streetTrees, trimmed, sidewalkRuns } = layoutOsmRoads(graph, map, { heightAt, footprints, seed, low });
  const material = createRoadMaterials(textures);
  for (const [layer, name] of ROAD_LAYERS) builders[layer].addTo(group, material[layer], name);
  // 下雨時這些地面會變暗、變亮滑（反射天空）
  const wetSurfaces = [
    { material: material.asphalt, wetRoughness: 0.28, wetShade: 0.6 },
    { material: material.walks, wetRoughness: 0.42, wetShade: 0.72 },
    { material: material.paths, wetRoughness: 0.42, wetShade: 0.72 },
    { material: material.paved, wetRoughness: 0.3, wetShade: 0.62 },
    { material: material.marks, wetRoughness: 0.35, wetShade: 0.8 },
  ];
  return { group, surface, lamps, streetTrees, wetSurfaces, nightMaterials: [material.marks], trimmed, sidewalkRuns };
}

/** 每一層的名字（畫的順序） */
const ROAD_LAYERS = [['asphalt', 'Asphalt'], ['marks', 'Markings'], ['walks', 'Sidewalks'], ['paths', 'Paths'], ['lawns', 'Lawns'], ['paved', 'Parking'], ['plain', 'Dirt'], ['waters', 'Water']];

/** 路面、標線、人行道…的材質（信義區和北台灣的街道共用同一種） */
export function createRoadMaterials(textures) {
  const marks = layerMaterial(6, { color: '#ffffff', roughness: 0.75, vertexColors: true, emissive: '#404040', emissiveIntensity: 0 });
  // [夜間道路] 晚上標線有反光漆的感覺（日夜系統調 emissiveIntensity）：自發光乘上標線本身的顏色，白線白、黃線黃、紅線紅
  marks.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n\ttotalEmissiveRadiance *= vColor.rgb;');
  };
  return {
    asphalt: layerMaterial(4, { map: textures.asphalt, roughness: 0.93 }),
    marks,
    walks: layerMaterial(5, { map: textures.sidewalk, roughness: 0.88, vertexColors: true }),
    paths: layerMaterial(3, { map: textures.sidewalk, roughness: 0.88, vertexColors: true }),
    lawns: layerMaterial(2, { map: textures.grass, roughness: 0.95, vertexColors: true }),
    paved: layerMaterial(1, { map: textures.asphalt, roughness: 0.9, vertexColors: true }),
    plain: layerMaterial(1, { map: textures.terrainDetail, roughness: 0.95, vertexColors: true }),
    waters: applyWater(layerMaterial(3, { color: '#3e6f7e', roughness: 0.06 })), // [水面]
  };
}

/**
 * 算出道路、人行道、標線…的形狀（只有幾何，沒有材質和場景物件，背景執行緒也能用）。
 * [北台灣街道] 一次算一格（1 公里）時：
 *   own.edge(e)、own.junction(j)：這一段路、這個路口歸不歸這一格（不歸這一格的只登記人行道平台，給車道和行人路線判斷用）
 *   own.bare(x, z)：這裡只畫路面，不鋪人行道、分隔島（北台灣的匝道伸進信義區的部分，兩旁是信義區自己的路）
 *   low：離地不高的橋面（LowDecks），人行道不鋪進去；
 *   regionSize：幾何多大分一區；uvWalk：人行道貼圖幾公尺重複一次；createBuilder：換成別種 DrapeBuilder
 */
export function layoutOsmRoads(graph, map, { heightAt, footprints, seed, own = null, low = null, regionSize = REGION, uvWalk = 6, createBuilder = (options) => new DrapeBuilder(heightAt, options) }) {
  const rand = createRandom(seed);
  const regions = (options) => new Regions(() => createBuilder(options), regionSize);
  const asphalt = regions({ uvScale: 8 });
  const marks = regions({ uvScale: 4, colors: true });
  const walks = regions({ uvScale: uvWalk, colors: true });
  const paths = regions({ uvScale: uvWalk, colors: true }); // [路寬] 步道：比馬路低一點，跨過馬路的地方被路面蓋住
  const lawns = regions({ uvScale: 5, colors: true });
  const paved = regions({ uvScale: 8, colors: true });
  const plain = regions({ uvScale: uvWalk, colors: true });
  const waters = regions({ uvScale: 12 });
  const layers = { lawn: lawns, paved, plain, water: waters };
  const surface = new SurfaceGrid(heightAt);
  const ownEdge = own ? own.edge : () => true;
  const ownJunction = own ? own.junction : () => true;
  const ownQuads = own ? [] : null; // [北台灣街道] 這一格自己的人行道平台 { points, top }
  const spare = own ? regions({ dry: true }) : null; // 不歸這一格的：只登記平台，不做幾何
  const roadArea = new RoadArea(own ? graph.edges.filter((e) => !e.raised) : graph.edges); // [路面] 查一個點有沒有在某條路的車道上
  const trimmed = { corners: 0, cornersKept: 0, meters: 0, at: [] }; // [路面] 因為壓到別條路而沒做的轉角、人行道長度
  const sidewalkRuns = new Map(); // [路面] 每條路每一側真的做出來的人行道段 [[s0, s1], …]（key：edge.id * 2 + 右側 1）
  const lamps = [];
  const streetTrees = [];
  const p = { x: 0, z: 0, tx: 1, tz: 0 };

  // 1) 公園、草地、停車場、水池（最底層）
  for (const area of map.areas) {
    const style = AREA_STYLE[area.kind];
    if (!style) continue;
    const { ring } = area;
    layers[style.layer].at(ring[0], ring[1]).polygon(ring, [], (style.layer === 'lawn' ? Y.lawn : style.layer === 'water' ? Y.water : Y.paved) + style.y, style.color);
  }

  // 2) 柏油路面：每一段路一條帶子；路口用凸包鋪滿（重疊的地方花紋完全對齊，看不出來）
  for (const e of graph.edges) {
    if (e.raised || !ownEdge(e)) continue;
    const mid = e.line.at(e.length / 2, p);
    asphalt.at(mid.x, mid.z).ribbon(e.line, -e.half, e.half, Y.road);
  }
  for (const cluster of graph.clusters) {
    if (own && (!ownJunction(cluster.lead) || cluster.junctions.some((j) => j.raised))) continue;
    const points = [];
    let maxHalf = 0;
    for (const j of cluster.junctions) for (const end of j.ends) maxHalf = Math.max(maxHalf, end.half);
    for (const j of cluster.junctions) {
      points.push([j.x, j.z]);
      for (const end of j.ends) {
        if (end.edge.internal) continue;
        const e = end.edge;
        const d = Math.min(end.clear, maxHalf * 2.2 + 2, e.length);
        e.line.at(end.atStart ? d : e.length - d, p);
        points.push([p.x - p.tz * e.half, p.z + p.tx * e.half], [p.x + p.tz * e.half, p.z - p.tx * e.half]);
      }
    }
    const hull = convexHull(points);
    if (hull.length >= 3) asphalt.at(cluster.x, cluster.z).convexFan(hull, Y.road);
  }

  // [路面] 路口轉角做成圓弧路緣（以前是尖角：車子最小迴轉半徑 5.5 公尺，從外側車道右轉一定會掃到尖角，
  // 常常要開上人行道）。兩條路的人行道都往後退 T 公尺，中間補一塊外緣是圓弧的轉角。
  const corners = []; // { j, e, poly, outerSide, arc, O }
  const cornerTrim = new Map(); // `${edge.id}:${頭 0／尾 1}:${side}` → 多退幾公尺
  const trimKey = (edge, atStart, side) => `${edge.id}:${atStart ? 0 : 1}:${side}`;
  for (const j of graph.junctions) {
    if (j.degree < 3) continue;
    const n = j.ends.length;
    for (let k = 0; k < n; k++) {
      const e = j.ends[k];
      const r = j.ends[(k + 1) % n];
      const eSide = e.atStart ? 'right' : 'left'; // e 從路口看出去的右手邊
      const rSide = r.atStart ? 'left' : 'right'; // r 從路口看出去的左手邊
      const ei = e.edge[eSide];
      const ri = r.edge[rSide];
      const theta = e.thetaRight;
      if (theta < Math.PI * 0.3 || theta > Math.PI * 0.85) continue;
      const tanHalf = Math.tan(theta / 2);
      const T = Math.min(CORNER_TANGENT_MAX, CORNER_RADIUS / tanHalf);
      if (ei?.kind !== 'sidewalk' || ri?.kind !== 'sidewalk') {
        // 只有一邊有人行道（窄巷口）：沒有轉角可以補，那條人行道在轉角這頭往後退，車子轉彎才不會掃到尖角
        for (const [end, side, info] of [[e, eSide, ei], [r, rSide, ri]]) {
          if (info?.kind !== 'sidewalk') continue;
          const key = trimKey(end.edge, end.atStart, side);
          cornerTrim.set(key, Math.max(cornerTrim.get(key) ?? 0, T));
        }
        continue;
      }
      const shape = cornerShape(j, e, r, ei, ri, T, T * tanHalf);
      if (cornerOnRoad(shape.poly)) {
        trimmed.corners++;
        if (trimmed.at.length < 300) trimmed.at.push([j.x, j.z]);
        continue; // [路面] 這塊轉角會蓋到車道上（例如中間還夾著匝道、對向車道）：不補，人行道也不退
      }
      corners.push({ j, e, ...shape });
      for (const [end, side] of [[e, eSide], [r, rSide]]) {
        const key = trimKey(end.edge, end.atStart, side);
        cornerTrim.set(key, Math.max(cornerTrim.get(key) ?? 0, T));
      }
    }
  }

  // 3) 人行道、分隔島（高出路面，可以站上去）
  const sink = (top, mine) => (quad) => {
    surface.add(quad, top);
    if (mine) ownQuads?.push({ points: quad, top });
  };
  for (const e of graph.edges) {
    if (e.raised) continue;
    const mine = ownEdge(e);
    if (!mine && !own.near(e)) continue;
    const tint = SIDEWALK_TINTS[hashString(e.name || `#${e.id}`) % SIDEWALK_TINTS.length];
    for (const side of ['left', 'right']) {
      const info = e[side];
      if (!info) continue;
      const s0 = graph.trim(e, true, side) + (cornerTrim.get(trimKey(e, true, side)) ?? 0);
      const s1 = e.length - graph.trim(e, false, side) - (cornerTrim.get(trimKey(e, false, side)) ?? 0);
      if (s1 - s0 < 1.5) continue;
      const sign = side === 'right' ? 1 : -1;
      const inner = e.half * sign;
      const outer = (e.half + info.width) * sign;
      // [路面] 人行道／分隔島蓋到別條路的車道上的那一段不做（路加寬之後，旁邊或對向的路會壓到這裡，
      // 以前會變成車道中間突然冒出路緣和草地），只做沒有壓到的幾段
      const runs = clearRuns(e, sign, info.width, s0, s1);
      if (info.kind === 'sidewalk') sidewalkRuns.set(e.id * 2 + (side === 'right' ? 1 : 0), runs); // [路面] 行人路線也照這些段走
      for (const [r0, r1] of runs) {
        const line = e.line.slice(r0, r1);
        line.at(line.length / 2, p);
        if (info.kind === 'sidewalk') {
          if (!mine) {
            spare.at(p.x, p.z).ribbon(line, inner, outer, CURB, tint, sink(CURB, false));
            continue;
          }
          const b = walks.at(p.x, p.z);
          b.ribbon(line, inner, outer, CURB, tint, sink(CURB, true));
          b.curb(line, inner, -0.05, CURB, -sign, tint);
          b.curb(line, outer, -0.05, CURB, sign, tint);
          endCap(b, line, 0, inner, outer, CURB, -1, tint);
          endCap(b, line, line.length, inner, outer, CURB, 1, tint);
          placeAlongSidewalk(e, side, line, r0, info.width);
        } else {
          const grassy = e.median >= 2.6;
          if (!mine) {
            spare.at(p.x, p.z).ribbon(line, inner, outer, MEDIAN_CURB, tint, sink(MEDIAN_CURB, false));
            continue;
          }
          (grassy ? lawns : walks).at(p.x, p.z).ribbon(line, inner, outer, MEDIAN_CURB, grassy ? [0.9, 0.95, 0.85] : [0.85, 0.85, 0.85], sink(MEDIAN_CURB, true));
          const b = walks.at(p.x, p.z);
          b.curb(line, inner, -0.05, MEDIAN_CURB, -sign, [0.9, 0.88, 0.8]);
          endCap(b, line, 0, inner, outer, MEDIAN_CURB, -1, [0.9, 0.88, 0.8]);
          endCap(b, line, line.length, inner, outer, MEDIAN_CURB, 1, [0.9, 0.88, 0.8]);
          if (e.median >= 3 && pickOneSide(e)) {
            // 分隔島上的樹（只從其中一側種，才不會種兩次）
            for (let s = 6 + rand.range(0, 4); s < line.length - 6; s += rand.range(10, 13)) {
              line.at(s, p);
              const off = -(e.half + e.median / 2); // 分隔島中線（在左手邊）
              streetTrees.push({ x: p.x - p.tz * off, z: p.z + p.tx * off, onMedian: true });
            }
          }
        }
      }
    }
  }

  /**
   * 路段 e 某一側（sign）寬 width 的人行道／分隔島，在 s0～s1 之間沒有壓到別條路車道的幾段 [[r0, r1], …]。
   * 每 0.5 公尺看帶子的內側、中間、外側三個點，有一點伸進別條路的車道超過 0.15 公尺就算壓到。
   */
  function clearRuns(e, sign, width, s0, s1) {
    const STEP = 0.5;
    const runs = [];
    let start = null;
    let last = s0;
    for (let s = s0; s <= s1 + 1e-6; s += STEP) {
      const at = Math.min(s, s1);
      e.line.at(at, p);
      let blocked = false;
      for (const f of [0.1, 0.5, 0.9]) {
        const off = (e.half + width * f) * sign;
        const hit = roadArea.depthFlat(p.x - p.tz * off, p.z + p.tx * off);
        if ((hit.depth > 0.15 && hit.e !== e) || low?.covers(p.x - p.tz * off, p.z + p.tx * off, WALK_CLEAR) || own?.bare(p.x - p.tz * off, p.z + p.tx * off)) {
          blocked = true;
          break;
        }
      }
      if (blocked) trimmed.meters += STEP;
      if (!blocked && start === null) start = at;
      if (blocked && start !== null) {
        if (last - start >= 1.5) runs.push([start, last]);
        start = null;
      }
      last = at;
    }
    if (start !== null && s1 - start >= 1.5) runs.push([start, s1]);
    return runs;
  }

  /** [路面] 轉角那塊人行道有沒有伸進任何一條路的車道（看中心，以及中心往每個角走 80% 的地方） */
  function cornerOnRoad(poly) {
    let cx = 0;
    let cz = 0;
    for (const [x, z] of poly) {
      cx += x / poly.length;
      cz += z / poly.length;
    }
    if (roadArea.depthFlat(cx, cz).depth > 0.15 || low?.covers(cx, cz, WALK_CLEAR) || own?.bare(cx, cz)) return true;
    return poly.some(([x, z]) => roadArea.depthFlat(cx + (x - cx) * 0.8, cz + (z - cz) * 0.8).depth > 0.15);
  }

  /** [路面] 轉角那塊的形狀：外側沿著兩條人行道的外緣，靠馬路那邊是半徑 rc 的圓弧（兩條路緣各退 T 公尺） */
  function cornerShape(j, e, r, ei, ri, T, rc) {
    const dex = Math.cos(e.angle);
    const dez = Math.sin(e.angle);
    const drx = Math.cos(r.angle);
    const drz = Math.sin(r.angle);
    const he = e.half;
    const hr = r.half;
    const te = e.clearRight;
    const tr = r.clearLeft;
    // 兩條路緣的交點（以前的尖角）、圓弧在兩條路緣上的起訖點、兩條人行道外緣退後之後的端點
    const C = [j.x + dex * te - dez * he, j.z + dez * te + dex * he];
    const Te = [C[0] + dex * T, C[1] + dez * T];
    const Tr = [C[0] + drx * T, C[1] + drz * T];
    const Pe = [j.x + dex * (te + T) - dez * (he + ei.width), j.z + dez * (te + T) + dex * (he + ei.width)];
    const Pr = [j.x + drx * (tr + T) + drz * (hr + ri.width), j.z + drz * (tr + T) - drx * (hr + ri.width)];
    const hit = intersect(Pe[0], Pe[1], dex, dez, Pr[0], Pr[1], drx, drz);
    const limit = 3 * Math.max(ei.width, ri.width) + 2 + T;
    // 圓弧：圓心在兩條路緣夾角的分角線上（往人行道那邊），從 Tr 繞回 Te
    let bx = dex + drx;
    let bz = dez + drz;
    const bl = Math.hypot(bx, bz) || 1;
    bx /= bl;
    bz /= bl;
    const sinHalf = Math.sin(e.thetaRight / 2) || 1;
    const O = [C[0] + bx * (rc / sinHalf), C[1] + bz * (rc / sinHalf)];
    const a0 = Math.atan2(Tr[1] - O[1], Tr[0] - O[0]);
    let a1 = Math.atan2(Te[1] - O[1], Te[0] - O[0]);
    while (a1 - a0 > Math.PI) a1 -= Math.PI * 2;
    while (a1 - a0 < -Math.PI) a1 += Math.PI * 2;
    const steps = Math.max(2, Math.ceil(Math.abs(a1 - a0) / 0.2));
    const arc = [];
    for (let i = 0; i <= steps; i++) {
      const ang = a0 + ((a1 - a0) * i) / steps;
      arc.push([O[0] + Math.cos(ang) * rc, O[1] + Math.sin(ang) * rc]);
    }
    const outerSide = hit && Math.abs(hit[2]) < limit ? [Pe, [hit[0], hit[1]], Pr] : [Pe, Pr];
    const poly = [...outerSide, ...arc]; // Pe → (外角) → Pr → 圓弧（Tr … Te）
    return { poly, outerSide, arc, O };
  }

  // 路口轉角：兩條路的人行道之間補一塊（靠馬路那邊是圓弧路緣）
  for (const { j, e, poly, outerSide, arc, O } of corners) {
    trimmed.cornersKept++;
    if (!ownJunction(j)) {
      surface.add(poly, CURB);
      continue;
    }
    const tint = SIDEWALK_TINTS[hashString(e.edge.name || `#${e.edge.id}`) % SIDEWALK_TINTS.length];
    const b = walks.at(j.x, j.z);
    b.convexFan(poly, CURB, tint);
    surface.add(poly, CURB);
    ownQuads?.push({ points: poly, top: CURB });
    // 外側的邊：朝外（離開路口）的牆面
    for (let i = 0; i < outerSide.length - 1; i++) {
      const a = outerSide[i];
      const c = outerSide[i + 1];
      let nx = -(c[1] - a[1]);
      let nz = c[0] - a[0];
      const length = Math.hypot(nx, nz) || 1;
      nx /= length;
      nz /= length;
      if (nx * ((a[0] + c[0]) / 2 - j.x) + nz * ((a[1] + c[1]) / 2 - j.z) < 0) {
        nx = -nx;
        nz = -nz;
      }
      b.wall(a[0], a[1], c[0], c[1], -0.05, CURB, nx, nz, tint);
    }
    // 圓弧路緣：朝馬路的牆面（法線從圓心往外）
    for (let i = 0; i < arc.length - 1; i++) {
      const a = arc[i];
      const c = arc[i + 1];
      const mx = (a[0] + c[0]) / 2 - O[0];
      const mz = (a[1] + c[1]) / 2 - O[1];
      const ml = Math.hypot(mx, mz) || 1;
      b.wall(a[0], a[1], c[0], c[1], -0.05, CURB, mx / ml, mz / ml, tint);
    }
  }

  // 4) 標線、斑馬線、停止線
  for (const e of graph.edges) {
    if (e.internal || e.raised || !ownEdge(e)) continue;
    const mid = e.line.at(e.length / 2, p);
    const b = marks.at(mid.x, mid.z);
    drawLaneMarkings(b, e, own ? clearLine : null);
    for (const crossing of e.crosswalks) drawCrosswalk(b, e, crossing);
    for (const stop of e.stopLines) {
      const line = e.line.slice(stop.s - 0.22, stop.s + 0.22);
      if (line.length > 0.2) b.ribbon(line, stop.from + (stop.from < 0 ? 0.25 : 0), stop.to - (stop.to > 0 ? 0.25 : 0), Y.mark, WHITE);
    }
  }

  // 5) 步道、樓梯、行人徒步區（天橋、地下道先不做）
  for (const walk of map.walks) {
    if (walk.layer > 0 || walk.bridge) continue;
    const pts = walk.pts;
    const color = walk.kind === 'path' || walk.kind === 'track' ? [0.78, 0.66, 0.52] : walk.kind === 'steps' ? [0.82, 0.82, 0.8] : [0.96, 0.94, 0.9];
    const b = paths.at(pts[0], pts[1]);
    if (walk.area) {
      b.polygon(pts, [], Y.path, color);
      continue;
    }
    const xs = [];
    const zs = [];
    for (let i = 0; i < pts.length; i += 2) {
      xs.push(pts[i]);
      zs.push(pts[i + 1]);
    }
    if (xs.length < 2) continue;
    b.ribbon(new Polyline(xs, zs), -walk.width / 2, walk.width / 2, Y.path, color);
  }

  // 沒有人行道的巷子：路燈裝在一側路邊
  // [夜間道路] 以前只有大條巷子有路燈，晚上小巷子一片黑；現在有名字的小巷子、單行道也裝，間隔密一點，
  // 路邊緊貼著牆就裝在牆上（只有燈頭）
  for (const e of graph.edges) {
    if (e.internal || e.left || e.right || e.length < 16 || e.half < 1.75 || e.raised || !ownEdge(e)) continue;
    if (e.rank < 2 && !(e.rank === 1 && e.name)) continue;
    const rural = e.road.town === false; // [北台灣街道] 鄉下、山上：大一點的路才有路燈，隔得比較遠
    if (rural && e.rank < 3) continue;
    const s0 = graph.trim(e, true, 'right') + 5;
    const s1 = e.length - graph.trim(e, false, 'right') - 5;
    const spacing = rural ? 75 : e.rank >= 3 ? 38 : 30;
    for (let s = s0 + rand.range(0, 10); s < s1; s += spacing) {
      if (!addLamp(e, s, e.half + 0.35, true) && !addLamp(e, s, -(e.half + 0.35), true)) addLamp(e, s, e.half + 0.05, true, true);
    }
  }

  // OpenStreetMap 標記的樹
  const trees = map.points.trees;
  for (let i = 0; i < trees.length; i += 2) streetTrees.push({ x: trees[i], z: trees[i + 1], mapped: true });

  return { builders: { asphalt, marks, walks, paths, lawns, paved, plain, waters }, surface, ownQuads, lamps, streetTrees, trimmed, sidewalkRuns, roadArea };

  // ---------- 小工具（用到外層的變數） ----------

  /** [北台灣街道] 離中線 offset 的邊線、紅線畫到別條路的車道上的那幾段不畫（公車專用道和大馬路疊在一起時） */
  function clearLine(e, offset, pieces) {
    const out = [];
    for (const [a, c] of pieces) {
      let start = null;
      for (let s = a; ; s += 1) {
        const at = Math.min(s, c);
        e.line.at(at, p);
        const hit = roadArea.depthFlat(p.x - p.tz * offset, p.z + p.tx * offset);
        const covered = hit.depth > 0.35 && hit.e !== e;
        if (!covered && start === null) start = at;
        if ((covered || at >= c) && start !== null) {
          if (at - start > 1) out.push([start, at]);
          start = null;
        }
        if (at >= c) break;
      }
    }
    return out;
  }

  /** 人行道上的路燈與行道樹 */
  function placeAlongSidewalk(e, side, line, s0, width) {
    const sign = side === 'right' ? 1 : -1;
    const avoid = e.crosswalks.map((c) => c.s - s0).concat(e.stopLines.map((st) => st.s - s0));
    const clear = (s, gap) => avoid.every((a) => Math.abs(a - s) > gap);
    const lampSpots = [];
    if (e.rank >= 3) {
      for (let s = 4 + ((e.id * 7) % 20); s < line.length - 3; s += 32) {
        if (!clear(s, 3)) continue;
        if (addLamp({ line, half: e.half }, s, (e.half + 0.6) * sign)) lampSpots.push(s);
      }
    }
    if (width < 3) return;
    for (let s = 3 + rand.range(0, 5); s < line.length - 3; s += rand.range(8, 10.5)) {
      if (!clear(s, 4) || lampSpots.some((l) => Math.abs(l - s) < 3)) continue;
      line.at(s, p);
      const off = (e.half + 1.2) * sign;
      const x = p.x - p.tz * off;
      const z = p.z + p.tx * off;
      if (footprints.blocked(x, z, 1.4)) continue;
      streetTrees.push({ x, z, onSidewalk: true });
    }
  }

  /** 在路段 e 的 s 處、離中線 offset（往右為正）放一盞路燈，燈臂朝向道路 */
  /** roadside：沒有人行道，燈桿直接立在路邊（光圈只照路面那一側）；wall：裝在路邊的牆上（沒有燈桿） */
  function addLamp(e, s, offset, roadside = false, wall = false) {
    e.line.at(s, p);
    const x = p.x - p.tz * offset;
    const z = p.z + p.tx * offset;
    if (!wall && footprints.blocked(x, z, 0.4)) return false;
    // 燈臂朝向道路中線：(sin r, cos r) = 往中線的方向
    const toX = p.tz * Math.sign(offset);
    const toZ = -p.tx * Math.sign(offset);
    const top = surface.topOffset(x, z);
    const rotation = Math.atan2(toX, toZ);
    if (wall) lamps.push({ x, y: heightAt(x, z) + Y.road, z, rotation, deck: true, wall: true }); // [夜間道路]
    else if (roadside) lamps.push({ x, y: heightAt(x, z) + Y.road, z, rotation, deck: true });
    else lamps.push({ x, y: heightAt(x, z) + Math.max(0, top), z, rotation });
    return true;
  }
}

/** 兩條分隔道路只從其中一側種分隔島的樹：選往東（或正南北時往南）的那一側 */
function pickOneSide(e) {
  const { x, z, count } = e.line;
  const dx = x[count - 1] - x[0];
  const dz = z[count - 1] - z[0];
  return Math.abs(dx) > Math.abs(dz) * 0.2 ? dx > 0 : dz > 0;
}

/** 人行道（或分隔島）的端面：在 s 處橫跨 inner～outer，朝 dir（-1 往起點、+1 往終點） */
function endCap(builder, line, s, inner, outer, top, dir, color) {
  const p = line.at(s);
  const ax = p.x - p.tz * inner;
  const az = p.z + p.tx * inner;
  const bx = p.x - p.tz * outer;
  const bz = p.z + p.tx * outer;
  builder.wall(ax, az, bx, bz, -0.05, top, p.tx * dir, p.tz * dir, color);
}

/** 一段路的標線：中線（雙黃線／黃虛線）、車道線（白虛線）、路面邊線、紅線 */
function drawLaneMarkings(b, e, clip = null) {
  const gaps = e.crosswalks.filter((c) => c.mid).map((c) => [c.s - CROSSWALK_WIDTH / 2 - 1.2, c.s + CROSSWALK_WIDTH / 2 + 1.2]);
  const pieces = subtractIntervals(e.markFrom, e.markTo, gaps);
  if (pieces.length === 0) return;
  const h = e.half;
  const span = travelSpan(e); // [路寬] 扣掉停車格，車子開的範圍
  const { mid } = span;
  const solid = (o0, o1, color, where = pieces) => {
    for (const [a, c] of where) b.ribbon(e.line.slice(a, c), o0, o1, Y.mark, color);
  };
  const dashed = (o0, o1, color, dash = 4, gap = 6) => {
    for (const [a, c] of pieces) {
      for (let s = a + 1; s < c - 0.5; s += dash + gap) {
        const line = e.line.slice(s, Math.min(s + dash, c));
        if (line.length > 0.4) b.ribbon(line, o0, o1, Y.mark, color);
      }
    }
  };
  if (!e.oneway) {
    if (e.rank >= 3 || e.lanes >= 4) {
      solid(mid - 0.21, mid - 0.09, YELLOW); // 雙黃線（分向限制線）
      solid(mid + 0.09, mid + 0.21, YELLOW);
    } else if (e.half >= 2.8) {
      dashed(mid - 0.06, mid + 0.06, YELLOW); // 黃虛線（行車分向線）
    }
    const perSide = lanesPerDirection(e);
    for (let k = 1; k < perSide; k++) {
      const o = ((span.max - mid) * k) / perSide;
      dashed(mid + o - 0.06, mid + o + 0.06, WHITE);
      dashed(mid - o - 0.06, mid - o + 0.06, WHITE);
    }
  } else {
    const count = lanesPerDirection(e);
    for (let k = 1; k < count; k++) {
      const o = span.min + ((span.max - span.min) * k) / count;
      dashed(o - 0.06, o + 0.06, WHITE);
    }
  }
  if ((e.rank >= 2 || (e.rank === 1 && e.name)) && e.half >= 2.8) {
    // [夜間道路] 有名字的小巷子也畫（晚上看得出路的邊界）
    // 路面邊線；有停車格的那一邊畫在停車格外面
    if (!e.parkRight) solid(h - 0.5, h - 0.38, WHITE, clip ? clip(e, h - 0.44, pieces) : pieces);
    if (!e.parkLeft) solid(-h + 0.38, -h + 0.5, WHITE, clip ? clip(e, -h + 0.44, pieces) : pieces);
  }
  // [路寬] 路邊停車格：每一格自己畫成直的長方形（靠車道的長線＋前後的短線），不跟著路彎
  for (const run of e.bayRuns ?? []) {
    const depth = PARK - 0.1;
    run.bays.forEach((bay, k) => {
      const quad = (a0, a1, l0, l1) => b.convexFan([[a0, l0], [a1, l0], [a1, l1], [a0, l1]].map(([along, l]) => [bay.x + bay.tx * along - bay.tz * l, bay.z + bay.tz * along + bay.tx * l]), Y.mark, WHITE);
      const half = BAY_LENGTH / 2;
      const inner = -run.sign * (PARK / 2);
      const outer = inner + run.sign * depth;
      const [l0, l1] = inner < outer ? [inner, outer] : [outer, inner];
      quad(-half - 0.06, half + 0.06, inner - 0.06, inner + 0.06);
      quad(-half - 0.06, -half + 0.06, l0, l1);
      if (k === run.count - 1) quad(half - 0.06, half + 0.06, l0, l1);
    });
  }
  // 路緣塗紅線（禁止臨時停車）：主要道路，還有停車格旁邊不能停的地方（路口、斑馬線、公車站）
  for (const side of ['right', 'left']) {
    const park = side === 'right' ? e.parkRight : e.parkLeft;
    if (!park && !(e.rank >= 3 && e[side]?.kind === 'sidewalk')) continue;
    let where = pieces;
    for (const run of e.bayRuns ?? []) if (run.side === side) where = where.flatMap(([a, c]) => subtractIntervals(a, c, [[run.from - 0.3, run.to + 0.3]]));
    if (clip) where = clip(e, (h - 0.1) * (side === 'right' ? 1 : -1), where);
    if (side === 'right') solid(h - 0.16, h - 0.04, RED, where);
    else solid(-h + 0.04, -h + 0.16, RED, where);
  }
}

/**
 * 行人穿越道：
 *   路口：「枕木紋」——一條條和車道平行的白色粗線
 *   路段中間（沒有紅綠燈）：「斑馬紋」——白色外框加斜線
 */
function drawCrosswalk(b, e, crossing) {
  const p = e.line.at(crossing.s);
  const half = CROSSWALK_WIDTH / 2;
  const lateral = e.half - 0.35;
  const toWorld = (a, l) => [p.x + p.tx * a - p.tz * l, p.z + p.tz * a + p.tx * l];
  const quad = (a0, a1, l0, l1) => b.convexFan([toWorld(a0, l0), toWorld(a1, l0), toWorld(a1, l1), toWorld(a0, l1)], Y.mark, WHITE);
  if (!crossing.mid) {
    for (let l = -lateral; l + 0.45 <= lateral; l += 0.95) quad(-half, half, l, l + 0.45);
    return;
  }
  // 外框
  quad(-half, -half + 0.2, -lateral, lateral);
  quad(half - 0.2, half, -lateral, lateral);
  quad(-half, half, -lateral, -lateral + 0.2);
  quad(-half, half, lateral - 0.2, lateral);
  // 斜線（45 度），超出外框的部分切掉
  const inner = lateral - 0.2;
  const along = half - 0.2;
  for (let l = -inner - along * 2; l < inner; l += 1.1) {
    const shape = clipLateral([[-along, l], [-along, l + 0.55], [along, l + 0.55 + along * 2], [along, l + along * 2]], -inner, inner);
    if (shape.length >= 3) b.convexFan(shape.map(([a, lat]) => toWorld(a, lat)), Y.mark, WHITE);
  }
}
