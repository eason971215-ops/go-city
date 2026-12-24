// [北台灣] 背景執行緒：下載、解開一格（1 公里）地圖，算好地形、道路、橋、建築的頂點和碰撞方塊，
// 畫好地表的貼圖（樹林、水、公園…）。主執行緒只要把結果放進場景，開車經過時不會卡。
// 資料格式見 tools/north/build-tiles.mjs。座標：格子左上角是 (0, 0)，x 往東、z 往南，公尺。
import { ShapeUtils, Vector2 } from 'three';
import { buildRoofData, roofBuffers } from '../roofIndex.js';
import { fetchBytes, parseTile } from './tileFormat.js';
import { blendToCore, makeSampler, realGround, SEA_LEVEL, settleDecks, smoothstep } from './regionHeights.js';
import { flareAt, roundBends } from './roadShape.js';
import { clearTileBuildings, laneLayout } from './streetWindow.js';
import { dashed, densify, frames, Geo, hex, NoGeo, strip } from './workerGeo.js';
import { CUT, cutMesh, cutPacked, isSunken, prepareTunnels, WALL_GAP } from './tunnelShape.js';
import { buildTunnels } from './tunnelMesh.js';
import { waterMap } from '../water/waterMap.js'; // [水面]
import { slab, THICK } from './lowDecks.js';

let TEX = 512; // 地表貼圖每格 512 × 512 像素（約 2 公尺一個像素；手機 256）
let cfg = null;

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    cfg = msg;
    TEX = msg.texture ?? TEX;
    return;
  }
  if (msg.type === 'load') {
    loadTile(msg.i, msg.j)
      .then(({ result, transfer }) => self.postMessage(result, transfer))
      .catch((error) => self.postMessage({ type: 'error', i: msg.i, j: msg.j, error: String(error?.stack ?? error) }));
  }
};

// ---------------------------------------------------------------------------
// 讀檔
async function loadTile(i, j) {
  return buildTile(parseTile(await fetchBytes(`${cfg.base}t/${i}_${j}.bin`), cfg.heightOffset));
}

// ---------------------------------------------------------------------------
// 地表顏色
const AREA_COLOR = {
  residential: '#8d8a84',
  commercial: '#928b85',
  industrial: '#8a8781',
  military: '#7f8572',
  airport: '#9a9c94',
  campus: '#8f8d83',
  cemetery: '#7f8f69',
  farm: '#93a25a',
  scrub: '#5b7040',
  forest: '#36552a',
  grass: '#7aa04f',
  park: '#699746',
  pitch: '#66a04a',
  parking: '#77767a',
  sand: '#d6c99b',
  rock: '#847b70',
  wetland: '#6b8a66',
  water: '#3e6e8b',
};
const AREA_ORDER = ['residential', 'commercial', 'industrial', 'military', 'airport', 'campus', 'cemetery', 'farm', 'scrub', 'forest', 'grass', 'park', 'pitch', 'parking', 'sand', 'rock', 'wetland', 'water'];
const BROOK = '#34493c';
const WET_CELLS = 100; // waterMask 每邊幾格
const LOWLAND = hex('#878e72');
const FOREST = hex('#3b5a2c');
const FOREST_LIGHT = hex('#4c6c35');
const ROCK = hex('#6f685e');
const SEABED = hex('#59685f');

function noise(x, z) {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/** 樹林從遠處看的樣子：一團一團深淺不同的樹冠（上下左右可以接起來重複） */
const CANOPY = 256;
let canopy = null;
function canopyPattern(ctx) {
  if (!canopy) {
    canopy = new OffscreenCanvas(CANOPY, CANOPY);
    const c = canopy.getContext('2d');
    let n = 0;
    const random = () => noise(++n * 0.731, n * 0.217);
    // [幾團, 半徑（像素）, 多明顯]：山坡的起伏、一叢一叢、一棵一棵
    for (const [count, r0, r1, alpha] of [[70, 12, 28, 0.09], [620, 3, 6.5, 0.13], [6500, 0.8, 1.7, 0.3]]) {
      for (let k = 0; k < count; k++) {
        const x = random() * CANOPY;
        const y = random() * CANOPY;
        const r = r0 + (r1 - r0) * random();
        c.fillStyle = random() < 0.56 ? `rgba(16,32,12,${alpha})` : `rgba(128,152,78,${alpha * 0.75})`;
        for (let dx = -CANOPY; dx <= CANOPY; dx += CANOPY) {
          for (let dy = -CANOPY; dy <= CANOPY; dy += CANOPY) {
            if (x + dx + r < 0 || y + dy + r < 0 || x + dx - r > CANOPY || y + dy - r > CANOPY) continue;
            c.beginPath();
            c.arc(x + dx, y + dy, r, 0, Math.PI * 2);
            c.fill();
          }
        }
      }
    }
  }
  return ctx.createPattern(canopy, 'repeat');
}

function paintGround(tile, heights, normals, ox, oz) {
  const { grid } = tile;
  const scale = TEX / cfg.tile;
  const canvas = new OffscreenCanvas(TEX, TEX);
  const ctx = canvas.getContext('2d');
  // 1) 底色：平地灰綠、山坡樹林、陡坡岩石（每個地形點一個顏色，放大時平滑內插）
  const small = new OffscreenCanvas(grid, grid);
  const sctx = small.getContext('2d');
  const img = sctx.createImageData(grid, grid);
  const wood = sctx.createImageData(grid, grid); // 哪裡是樹林（透明度）
  let wooded = false;
  for (let k = 0; k < grid * grid; k++) {
    const h = heights[k];
    const slope = 1 - normals[k * 3 + 1];
    const gx = k % grid;
    const gz = (k - gx) / grid;
    const v = noise(ox + gx * 25, oz + gz * 25);
    let r;
    let g;
    let b;
    if (h < cfg.sea + 1) [r, g, b] = SEABED;
    else {
      // 山坡（看坡度）是樹林；平的地方是平地的顏色，就算在高的台地上（桃園、林口）。很高的山頂也算樹林
      const f = Math.max(smoothstep(250, 450, h), smoothstep(0.06, 0.2, slope));
      wood.data[k * 4 + 3] = f * 255;
      wooded ||= f > 0.1;
      const fr = FOREST[0] + (FOREST_LIGHT[0] - FOREST[0]) * v;
      const fg = FOREST[1] + (FOREST_LIGHT[1] - FOREST[1]) * v;
      const fb = FOREST[2] + (FOREST_LIGHT[2] - FOREST[2]) * v;
      r = LOWLAND[0] + (fr - LOWLAND[0]) * f;
      g = LOWLAND[1] + (fg - LOWLAND[1]) * f;
      b = LOWLAND[2] + (fb - LOWLAND[2]) * f;
      const rock = smoothstep(0.45, 0.7, slope) * 0.7;
      r += (ROCK[0] - r) * rock;
      g += (ROCK[1] - g) * rock;
      b += (ROCK[2] - b) * rock;
    }
    img.data[k * 4] = r * 255;
    img.data[k * 4 + 1] = g * 255;
    img.data[k * 4 + 2] = b * 255;
    img.data[k * 4 + 3] = 255;
  }
  sctx.putImageData(img, 0, 0);
  const cellPx = (cfg.tile / (grid - 1)) * scale;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(small, -cellPx / 2, -cellPx / 2, grid * cellPx, grid * cellPx);
  const trees = canopyPattern(ctx);
  if (wooded) {
    const layer = new OffscreenCanvas(TEX, TEX);
    const lctx = layer.getContext('2d');
    sctx.putImageData(wood, 0, 0);
    lctx.drawImage(small, -cellPx / 2, -cellPx / 2, grid * cellPx, grid * cellPx);
    lctx.globalCompositeOperation = 'source-in';
    lctx.fillStyle = trees;
    lctx.fillRect(0, 0, TEX, TEX);
    ctx.drawImage(layer, 0, 0);
  }

  // 2) 地表：住宅區、農田、樹林、公園、水…（後面的蓋前面的）
  const byClass = new Map();
  for (const a of tile.areas) {
    const name = cfg.areaClasses[a.cls];
    if (!byClass.has(name)) byClass.set(name, []);
    byClass.get(name).push(a);
  }
  for (const name of AREA_ORDER) {
    const list = byClass.get(name);
    if (!list) continue;
    for (const a of list) {
      ctx.fillStyle = AREA_COLOR[name];
      const path = new Path2D();
      for (const ring of a.rings) {
        const p = ring.p;
        path.moveTo(p[0] * scale, p[1] * scale);
        for (let k = 2; k < p.length; k += 2) path.lineTo(p[k] * scale, p[k + 1] * scale);
        path.closePath();
      }
      ctx.fill(path, 'evenodd');
      if (name === 'forest') {
        ctx.fillStyle = trees;
        ctx.fill(path, 'evenodd');
      }
    }
  }
  // 3) 建築的地基（3D 裡被房子蓋住；地圖上看得到房子的形狀）
  ctx.fillStyle = '#9ea4ab';
  ctx.strokeStyle = '#7e848b';
  ctx.lineWidth = 0.8;
  for (const b of tile.buildings) {
    if (b.removed || b.mh > 3) continue; // 騎樓、天橋之類懸空的部分
    const p = b.p;
    ctx.beginPath();
    ctx.moveTo(p[0] * scale, p[1] * scale);
    for (let k = 2; k < p.length; k += 2) ctx.lineTo(p[k] * scale, p[k + 1] * scale);
    ctx.closePath();
    ctx.fill();
    if (scale >= 0.25) ctx.stroke();
  }
  // 4) 河道、水溝、跑道、鐵路
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const l of tile.lines) {
    const name = cfg.lineClasses[l.cls];
    if (name.startsWith('water:')) ctx.strokeStyle = l.width >= 5 ? AREA_COLOR.water : BROOK; // 小溪、水溝不是亮藍色的
    else if (name === 'aero:runway') ctx.strokeStyle = '#5c5e61';
    else if (name === 'aero:taxiway') ctx.strokeStyle = '#66686b';
    else if (!l.bridge) ctx.strokeStyle = '#6d665d';
    else continue;
    ctx.lineWidth = Math.max(1, (name.startsWith('rail:') ? 3.6 : l.width) * scale);
    ctx.beginPath();
    ctx.moveTo(l.p[0] * scale, l.p[1] * scale);
    for (let k = 2; k < l.p.length; k += 2) ctx.lineTo(l.p[k] * scale, l.p[k + 1] * scale);
    ctx.stroke();
  }
  return canvas.transferToImageBitmap();
}

// ---------------------------------------------------------------------------
// 道路
const ROAD_RANK = { motorway: 10, trunk: 9, primary: 8, secondary: 7, tertiary: 6, motorway_link: 8, trunk_link: 7, primary_link: 7, secondary_link: 6, tertiary_link: 5, busway: 6, unclassified: 4, residential: 3, living_street: 2, service: 1, pedestrian: 1, track: 0 };
const ROAD_COLOR = {
  pedestrian: hex('#c9c0b3'),
  track: hex('#a38f72'),
  service: hex('#e2e2e2'),
  default: [1, 1, 1],
};
const WHITE = hex('#f2f2ee');
const YELLOW = hex('#f0c43a');
const CONCRETE = hex('#a7a39b');
const CONCRETE_DARK = hex('#8d8a84');
const GRAVEL = hex('#7b7369');
const STEEL = hex('#4a4744');
const MARK_LIFT = 0.018;

const rankOf = (r) => ROAD_RANK[cfg.roadClasses[r.cls]] ?? 2;
const newGeo = () => (cfg.only === 'walls' ? new NoGeo() : new Geo());

function buildRoads(tile, sample, out, tunnels, real) {
  const ground = { roads: newGeo(), marks: newGeo() }; // 地面的路（玩家附近換成細緻的街道，見 RegionStreets）
  const upper = { roads: newGeo(), marks: newGeo() }; // 橋面
  const bridges = newGeo();
  const decks = []; // 橋面：ax, az, bx, bz, ha, hb, half
  const colliders = []; // cx, cz, halfLength, halfWidth, angle, y0, y1
  const centerlines = []; // 給小地圖：[rank, x0, z0, x1, z1, …]
  const piers = []; // 橋墩先記下來，最後再看會不會擋到別的路
  const occupied = new SegmentGrid(20); // 地面的路、別的橋面：橋墩不能立在上面
  const bridgeJobs = []; // 橋的側面、欄杆、橋墩等全部的路都登記好再做（要知道旁邊有沒有接著別的橋面）
  const joints = new Map();
  const lines = []; // 標線：全部的橋面都登記好再畫（匝道的標線不畫到主線的車道上）
  let roadIndex = 0;
  for (const r of tile.roads) {
    roadIndex++;
    if (isSunken(r)) {
      // 隧道、引道另外畫（tunnelMesh.js）；露天的引道上面橋墩不能立
      if (r.layer === CUT) for (let k = 0; k + 3 < r.p.length; k += 2) occupied.add(r.p[k], r.p[k + 1], r.p[k + 2], r.p[k + 3], r.width / 2 + WALL_GAP + 0.6, -Infinity, roadIndex);
      if (!r.ghost) centerlines.push({ rank: rankOf(r), p: densify(r.p, 20).p });
      continue;
    }
    if (r.ghost) {
      // 只登記位置：隔壁格子伸過來的橋面（護欄要知道旁邊接著別的橋面）、信義區自己畫的地面道路（橋墩不要立在上面）
      const { p, extra } = r.flare ? densify(r.p, 6, r.deck) : { p: r.p, extra: r.deck };
      const wide = deckWidths(r, p);
      for (let k = 0; k + 3 < p.length; k += 2) {
        const ha = r.bridge ? extra[k / 2] : 0;
        const hb = r.bridge ? extra[k / 2 + 1] : 0;
        const wa = wide[k / 2];
        const wb = wide[k / 2 + 1];
        occupied.add(p[k], p[k + 1], p[k + 2], p[k + 3], Math.max(wa, wb) + 0.8, r.bridge ? Math.min(ha, hb) : -Infinity, roadIndex, ha, hb, wa, rankOf(r), heading(r), wb);
      }
      continue;
    }
    const name = cfg.roadClasses[r.cls];
    const rank = rankOf(r);
    const half = r.width / 2;
    const lift = 0.1 + rank * 0.012;
    const { roads, marks } = r.bridge ? upper : ground;
    const { p, extra: deck } = densify(r.p, r.bridge ? 6 : 7, r.deck);
    const f = frames(p);
    if (f.n < 2) continue;
    const color = ROAD_COLOR[name] ?? ROAD_COLOR.default;
    // 高度：橋面用算好的高度，地面的路貼著地形（左右兩邊各自取樣，斜坡上也貼地）。
    // 匝道和主線疊在一起的地方一樣高：小路低一點點，看到的是主線的路面
    const skin = 0.05 - (10 - rank) * 0.0025;
    const surface = (k, x, z) => (r.bridge ? deck[k] + skin : sample(x, z) + lift);
    const wide = deckWidths(r, p); // 每一點從中線到邊邊多寬（橋面在接頭會比較寬）
    strip(roads, p, f, 0, wide, surface, color);
    centerlines.push({ rank, p });
    for (let k = 0; k < f.n - 1; k++) {
      const top = r.bridge ? Math.min(deck[k], deck[k + 1]) : -Infinity;
      occupied.add(p[k * 2], p[k * 2 + 1], p[k * 2 + 2], p[k * 2 + 3], Math.max(wide[k], wide[k + 1]) + 0.8, top, roadIndex, r.bridge ? deck[k] : 0, r.bridge ? deck[k + 1] : 0, wide[k], rank, heading(r), wide[k + 1]);
    }

    // 標線：大馬路才畫
    if (rank >= 6 && r.width >= 6 && name !== 'busway') {
      const index = roadIndex;
      const deckAt = (q) => (Array.isArray(q) ? deck[q[0]] + (deck[Math.min(q[0] + 1, deck.length - 1)] - deck[q[0]]) * q[1] : deck[q]); // q 是 [段, 比例] 或點的編號
      const mh = (q, x, z) => {
        if (!r.bridge) return sample(x, z) + lift + MARK_LIFT;
        const h = deckAt(q);
        return occupied.beneath(x, z, h, index, rank) ? null : h + skin + MARK_LIFT;
      };
      const twoWay = r.oneway === 0;
      const lanes = laneLayout(name, r.width, !twoWay, r.lanes); // 每個方向幾線（和 NPC 開的車道一樣）
      lines.push(() => {
        if (twoWay) {
          const perSide = lanes;
          if (rank >= 7) {
            strip(marks, p, f, 0.11, 0.06, mh, YELLOW, 6);
            strip(marks, p, f, -0.11, 0.06, mh, YELLOW, 6);
          } else dashed(marks, p, f, 0, 0.07, mh, YELLOW, 4, 10);
          const laneW = half / perSide;
          for (let l = 1; l < perSide; l++) {
            dashed(marks, p, f, laneW * l, 0.07, mh, WHITE, 4, 10);
            dashed(marks, p, f, -laneW * l, 0.07, mh, WHITE, 4, 10);
          }
        } else {
          const laneW = r.width / lanes;
          for (let l = 1; l < lanes; l++) dashed(marks, p, f, half - laneW * l, 0.07, mh, WHITE, 4, 10);
        }
        if (rank >= 9 || (rank >= 7 && r.width >= 10)) {
          for (const side of [1, -1]) {
            // 路邊的白線：匝道分出去、併進來的地方是虛線
            const mouth = (q, x, z) => {
              if (!r.bridge) return false;
              const k = Array.isArray(q) ? q[0] : q;
              return occupied.deckCover(x + f.nx[k] * side, z + f.nz[k] * side, deckAt(q), index, rank);
            };
            strip(marks, p, f, wide.map((w) => side * (w - 0.35)), 0.08, (q, x, z) => (mouth(q, x, z) ? null : mh(q, x, z)), WHITE, 6);
            if (r.bridge) dashed(marks, p, f, side * (half - 0.35), 0.08, (q, x, z) => (mouth(q, x, z) ? mh(q, x, z) : null), WHITE, 2, 5);
          }
        }
      });
    }

    if (r.bridge) {
      bridgeJobs.push({ p, f, deck, half, wide, roadIndex, skin, one: heading(r) });
      // 橋的兩端（接到別的橋的地方）：記下來，等一下補接縫
      for (const e of [0, f.n - 1]) {
        const x = p[e * 2];
        const z = p[e * 2 + 1];
        if (deck[e] - sample(x, z) < 1) continue; // 降到地面的引道：不用補
        const key = Math.round(x * 5) * 1e6 + Math.round(z * 5);
        const j = joints.get(key);
        if (j) {
          j.half = Math.max(j.half, wide[e]);
          j.count++;
        } else joints.set(key, { x, z, h: deck[e], half: wide[e], color, count: 1 });
      }
    }
  }
  // 平面道路的路口裡面也不能立橋墩（轉彎的車會撞到）
  for (const { x, z, arms, half } of crossings(tile.roads).values()) if (arms >= 3) occupied.add(x, z, x, z, half + CROSSING, -Infinity, 0);
  // 橋和橋接起來的地方（匝道分出去、兩條高架併在一起）：兩條路的邊之間會有一塊三角形的缺口，補一塊圓的橋面
  for (const j of joints.values()) {
    const R = j.half + 0.4;
    decks.push(j.x, j.z, j.x, j.z, j.h + 0.05, j.h + 0.05, R);
    const N = 18;
    const c = upper.roads.vertex(j.x, j.h - 0.03, j.z, 0, 1, 0, 0, 0, j.color);
    const ring = [];
    for (let q = 0; q < N; q++) {
      const a = (q / N) * Math.PI * 2;
      const x = j.x + Math.cos(a) * R;
      const z = j.z + Math.sin(a) * R;
      const h = occupied.deckHeight(x, z, j.h) ?? j.h;
      ring.push(upper.roads.vertex(x, h - 0.03, z, 0, 1, 0, Math.cos(a) * 0.5, Math.sin(a) * 0.5, j.color));
    }
    for (let q = 0; q < N; q++) upper.roads.idx.push(c, ring[(q + 1) % N], ring[q]);
  }
  for (const draw of lines) draw();
  const wet = waterTest(tile);
  for (const { p, f, deck, half, wide, roadIndex, skin, one } of bridgeJobs) {
    // 橋：側面、底面、欄杆、橋墩；碰撞：欄杆（車子不會掉下去）、橋墩
    // 離地不高的引道：下面是實心的（擋土牆），底下有路、有水的地方才是空的
    const RAIL = 0.85;
    const bottom = (x, z, h) => h - slab(h - sample(x, z), THICK);
    let before = 0; // 前一段：0 貼地、1 實心、2 空的
    for (let k = 0; k < f.n - 1; k++) {
      const ax = p[k * 2];
      const az = p[k * 2 + 1];
      const bx = p[k * 2 + 2];
      const bz = p[k * 2 + 3];
      const ha = deck[k] + skin;
      const hb = deck[k + 1] + skin;
      decks.push(ax, az, bx, bz, ha, hb, Math.max(wide[k], wide[k + 1]) + 0.2);
      const wa = wide[k] * f.miter[k];
      const wb = wide[k + 1] * f.miter[k + 1];
      const la = [ax + f.nx[k] * wa, az + f.nz[k] * wa];
      const lb = [bx + f.nx[k + 1] * wb, bz + f.nz[k + 1] * wb];
      const ra = [ax - f.nx[k] * wa, az - f.nz[k] * wa];
      const rb = [bx - f.nx[k + 1] * wb, bz - f.nz[k + 1] * wb];
      const lift0 = ha - sample(ax, az);
      const lift1 = hb - sample(bx, bz);
      if (lift0 < 0.6 && lift1 < 0.6) {
        // 貼地的引道：沒有欄杆，只有矮矮的側面（不然從旁邊看路面是懸空的）
        before = 0;
        if (Math.max(lift0, lift1) < 0.1) continue;
        for (const [a, b, s] of [[la, lb, 1], [ra, rb, -1]]) {
          bridges.quad(a[0], Math.min(ha - 0.02, sample(a[0], a[1]) - 0.2), a[1], b[0], Math.min(hb - 0.02, sample(b[0], b[1]) - 0.2), b[1], b[0], hb - 0.01, b[1], a[0], ha - 0.01, a[1], 0, 0, 1, 1, CONCRETE, f.nx[k] * s, 0, f.nz[k] * s);
        }
        continue;
      }
      const solid = Math.max(lift0, lift1) < SOLID && solidUnder(occupied, wet, ax, az, bx, bz, ha, hb, roadIndex);
      // 實心和空的交界：橋台（一面牆，朝空的那一邊）；整條路的頭尾也做（接著的可能是空的，兩邊都實心就看不到）
      const abut = (l, r, x, z, h, q, s) => {
        const foot = sample(x, z) - 0.5;
        if (h - THICK < foot + 0.7) return;
        bridges.quad(l[0], foot, l[1], r[0], foot, r[1], r[0], bottom(r[0], r[1], h), r[1], l[0], bottom(l[0], l[1], h), l[1], 0, 0, 1, 1, CONCRETE, (bx - ax) * s, 0, (bz - az) * s);
        colliders.push(x, z, wide[q], 0.2, Math.atan2(f.nz[q], f.nx[q]), foot, bottom(x, z, h));
      };
      if (solid && before !== 1) abut(la, ra, ax, az, ha, k, -1);
      if (!solid && before === 1) abut(la, ra, ax, az, ha, k, 1);
      if (solid && k === f.n - 2) abut(lb, rb, bx, bz, hb, k + 1, 1);
      before = solid ? 1 : 2;
      // 底面（朝下）
      if (!solid) bridges.quad(la[0], bottom(la[0], la[1], ha), la[1], ra[0], bottom(ra[0], ra[1], ha), ra[1], rb[0], bottom(rb[0], rb[1], hb), rb[1], lb[0], bottom(lb[0], lb[1], hb), lb[1], 0, 0, 1, 1, CONCRETE_DARK, 0, -1, 0);
      const under = solid ? (x, z, h) => Math.min(h - 0.2, sample(x, z) - 0.4) : bottom;
      // 左右兩邊的側面＋欄杆：每 2 公尺看一次外面是不是接著別的橋面（匝道分出去、兩條高架併在一起），
      // 接著的地方不做欄杆（車子可以開過去），其他地方連成一段一段
      const length = Math.hypot(bx - ax, bz - az) || 1;
      const travel = one ? [((bx - ax) / length) * one, ((bz - az) / length) * one] : null;
      railSide(bridges, colliders, occupied, roadIndex, la, lb, ha, hb, f.nx[k], f.nz[k], f.nx[k + 1], f.nz[k + 1], under, RAIL, travel);
      railSide(bridges, colliders, occupied, roadIndex, rb, ra, hb, ha, -f.nx[k + 1], -f.nz[k + 1], -f.nx[k], -f.nz[k], under, RAIL, travel);
    }
    // 橋墩：每 36 公尺一根（橋面離地 3 公尺以上）
    for (let s = 18; s < f.s[f.n - 1]; s += 36) {
      let k = 0;
      while (k < f.n - 2 && f.s[k + 1] < s) k++;
      const t = f.s[k + 1] > f.s[k] ? (s - f.s[k]) / (f.s[k + 1] - f.s[k]) : 0;
      const x = p[k * 2] + (p[k * 2 + 2] - p[k * 2]) * t;
      const z = p[k * 2 + 1] + (p[k * 2 + 3] - p[k * 2 + 1]) * t;
      const h = deck[k] + (deck[k + 1] - deck[k]) * t;
      const g = sample(x, z);
      if (h - THICK - g < 2.2) continue;
      const top = bottom(x, z, h);
      const angle = Math.atan2(f.nx[k], -f.nz[k]);
      const hw = Math.min(1.1, half * 0.35);
      const hl = Math.min(half * 0.7, PIER);
      piers.push({ x, z, hw, hl, angle, g, top, road: roadIndex });
    }
  }
  // 橋墩不要立在別的路上（地面的路、比較低的橋面）：真實的橋墩在分隔島或路邊，地圖上沒有這麼細，擋路的就不放
  for (const q of piers) {
    if (occupied.blocks(q.x, q.z, Math.max(q.hw, q.hl), q.top - 0.5, q.road)) continue;
    bridges.box(q.x, q.z, q.hw, q.hl, q.angle, q.g - 1, q.top, CONCRETE_DARK);
    colliders.push(q.x, q.z, q.hw, q.hl, q.angle, q.g - 1, q.top);
  }
  // 隧道、地下道
  const tunnel = { floor: newGeo(), shell: newGeo(), concrete: newGeo(), floors: [], lamps: [] };
  if (tunnels.length) {
    buildTunnels(tunnels, {
      sample: real,
      rankOf,
      lanesOf: (r) => laneLayout(cfg.roadClasses[r.cls], r.width, r.oneway !== 0, r.lanes),
      skinOf: (r) => 0.05 - (10 - rankOf(r)) * 0.0025,
      open: upper,
      concrete: tunnel.concrete,
      floor: tunnel.floor,
      shell: tunnel.shell,
      colliders,
      decks,
      floors: tunnel.floors,
      lamps: tunnel.lamps,
    });
  }
  out.tunnel = tunnel;
  out.ground = ground;
  out.upper = upper;
  out.bridges = bridges;
  out.decks = decks;
  out.colliders.push(...colliders);
  out.occupied = occupied; // 高架鐵路的橋墩也要避開道路
  out.centerlines = centerlines;
}

const SOLID = 3.4; // 引道離地不到這麼高：下面是實心的
const PIER = 3; // 橋墩從中心到最遠的邊邊

/** 這一格的 (x, z) 是不是水（小溪、河、池塘） */
function waterTest(tile) {
  const polys = [];
  for (const a of tile.areas) {
    if (cfg.areaClasses[a.cls] !== 'water') continue;
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (const { p } of a.rings) {
      for (let k = 0; k < p.length; k += 2) {
        x0 = Math.min(x0, p[k]);
        x1 = Math.max(x1, p[k]);
        z0 = Math.min(z0, p[k + 1]);
        z1 = Math.max(z1, p[k + 1]);
      }
    }
    polys.push({ rings: a.rings, x0, x1, z0, z1 });
  }
  const streams = tile.lines.filter((l) => cfg.lineClasses[l.cls].startsWith('water:'));
  return (x, z) => {
    for (const { p, width } of streams) {
      const r = Math.max(width / 2, 1) + 1.5;
      for (let k = 0; k + 3 < p.length; k += 2) {
        const dx = p[k + 2] - p[k];
        const dz = p[k + 3] - p[k + 1];
        const u = Math.min(1, Math.max(0, ((x - p[k]) * dx + (z - p[k + 1]) * dz) / (dx * dx + dz * dz || 1)));
        if (Math.hypot(x - p[k] - dx * u, z - p[k + 1] - dz * u) < r) return true;
      }
    }
    for (const a of polys) {
      if (x < a.x0 || x > a.x1 || z < a.z0 || z > a.z1) continue;
      let inside = false;
      for (const { p } of a.rings) {
        for (let k = 0, q = p.length - 2; k < p.length; q = k, k += 2) {
          if (p[k + 1] > z !== p[q + 1] > z && x < ((p[q] - p[k]) * (z - p[k + 1])) / (p[q + 1] - p[k + 1]) + p[k]) inside = !inside;
        }
      }
      if (inside) return true;
    }
    return false;
  };
}

/** 河、湖在哪裡的簡圖：每 10 公尺一格（主執行緒用：傳送時不要站到水裡）；這一格沒有水回傳 null */
function waterMask(tile) {
  const cell = cfg.tile / WET_CELLS;
  let mask = null;
  const set = (gx, gz) => {
    if (gx >= 0 && gz >= 0 && gx < WET_CELLS && gz < WET_CELLS) (mask ??= new Uint8Array(WET_CELLS * WET_CELLS))[gz * WET_CELLS + gx] = 1;
  };
  const cross = [];
  for (const a of tile.areas) {
    if (cfg.areaClasses[a.cls] !== 'water') continue;
    for (let gz = 0; gz < WET_CELLS; gz++) {
      const z = (gz + 0.5) * cell;
      cross.length = 0;
      for (const { p } of a.rings) {
        for (let k = 0, q = p.length - 2; k < p.length; q = k, k += 2) {
          if (p[k + 1] > z !== p[q + 1] > z) cross.push(((p[q] - p[k]) * (z - p[k + 1])) / (p[q + 1] - p[k + 1]) + p[k]);
        }
      }
      cross.sort((m, n) => m - n);
      for (let k = 0; k + 1 < cross.length; k += 2) {
        for (let gx = Math.max(0, Math.ceil(cross[k] / cell - 0.5)); gx < WET_CELLS && (gx + 0.5) * cell < cross[k + 1]; gx++) set(gx, gz);
      }
    }
  }
  for (const { cls, width, p } of tile.lines) {
    if (width < 5 || !cfg.lineClasses[cls].startsWith('water:')) continue;
    const reach = Math.ceil(width / 2 / cell);
    for (let k = 0; k + 3 < p.length; k += 2) {
      const n = Math.max(1, Math.ceil(Math.hypot(p[k + 2] - p[k], p[k + 3] - p[k + 1]) / (cell / 2)));
      for (let q = 0; q <= n; q++) {
        const x = p[k] + ((p[k + 2] - p[k]) * q) / n;
        const z = p[k + 1] + ((p[k + 3] - p[k + 1]) * q) / n;
        const cx = Math.floor(x / cell);
        const cz = Math.floor(z / cell);
        for (let gz = cz - reach; gz <= cz + reach; gz++) {
          for (let gx = cx - reach; gx <= cx + reach; gx++) {
            if (Math.hypot((gx + 0.5) * cell - x, (gz + 0.5) * cell - z) <= width / 2 + cell / 2) set(gx, gz);
          }
        }
      }
    }
  }
  return mask;
}

/** 橋面這一段底下沒有路、沒有水：可以做成實心的 */
function solidUnder(occupied, wet, ax, az, bx, bz, ha, hb, road) {
  for (const t of [0.1, 0.5, 0.9]) {
    const x = ax + (bx - ax) * t;
    const z = az + (bz - az) * t;
    if (occupied.passes(x, z, ha + (hb - ha) * t, road) || wet(x, z)) return false;
  }
  return true;
}

/**
 * 橋的一邊：從 a 走到 b，外側的法向量 (nax, naz) → (nbx, nbz)（朝外）；under(x, z, h)：側面的底在哪裡。
 * 每 2 公尺檢查外面是不是別條橋的橋面，連續沒接東西的部分做成側面＋欄杆＋碰撞。travel：單行道的方向（中間要有護欄）
 */
function railSide(geo, colliders, occupied, road, a, b, ha, hb, nax, naz, nbx, nbz, under, RAIL, travel) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(1, Math.ceil(len / 2));
  const open = [];
  const back = []; // 和對向的橋面疊在一起：護欄往裡面退多少（站在疊到的那一條的正中間，兩邊讓一樣多）
  for (let q = 0; q < n; q++) {
    const t = (q + 0.5) / n;
    const nx = nax + (nbx - nax) * t;
    const nz = naz + (nbz - naz) * t;
    const x = a[0] + (b[0] - a[0]) * t;
    const z = a[1] + (b[1] - a[1]) * t;
    const h = ha + (hb - ha) * t;
    const over = travel ? occupied.facing(x, z, nx, nz, h, road, travel) : 0;
    // 護欄站在別條橋的橋面上（那條橋的邊邊自己有護欄），或外面 0.4 公尺以內就是別條橋的橋面：不做
    open.push(over > FACING || occupied.deckCover(x, z, h, road, Infinity, travel, 0.05) || occupied.deckCover(x + nx * 0.6, z + nz * 0.6, h, road, Infinity, travel));
    back.push(over / 2);
  }
  /** 第 q 個交界往裡面退多少 */
  const backAt = (q) => (q === 0 || open[q - 1] ? back[q] : q === n || open[q] ? back[q - 1] : (back[q - 1] + back[q]) / 2);
  const inset = 0.25;
  let q = 0;
  while (q < n) {
    if (open[q]) {
      q++;
      continue;
    }
    let e = q + 1;
    while (e < n && !open[e] && !back[e] && !back[e - 1]) e++;
    // 這一段：t0 → t1
    const lerp = (at) => {
      const u = at / n;
      const nx = nax + (nbx - nax) * u;
      const nz = naz + (nbz - naz) * u;
      const s = backAt(at);
      return [a[0] + (b[0] - a[0]) * u - nx * s, a[1] + (b[1] - a[1]) * u - nz * s, ha + (hb - ha) * u, nx, nz];
    };
    const [x0, z0, h0, nx0, nz0] = lerp(q);
    const [x1, z1, h1, nx1, nz1] = lerp(e);
    const ix0 = x0 - nx0 * inset;
    const iz0 = z0 - nz0 * inset;
    const ix1 = x1 - nx1 * inset;
    const iz1 = z1 - nz1 * inset;
    const ox = (nx0 + nx1) / 2;
    const oz = (nz0 + nz1) / 2;
    // 外側（朝外）、欄杆內側（朝內）、欄杆頂
    const y0 = under(x0, z0, h0);
    const y1 = under(x1, z1, h1);
    geo.quad(x0, y0, z0, x1, y1, z1, x1, h1 + RAIL, z1, x0, h0 + RAIL, z0, 0, 0, 1, 1, CONCRETE, ox, 0, oz);
    geo.quad(ix1, h1, iz1, ix0, h0, iz0, ix0, h0 + RAIL, iz0, ix1, h1 + RAIL, iz1, 0, 0, 1, 1, CONCRETE_DARK, -ox, 0, -oz);
    geo.quad(ix0, h0 + RAIL, iz0, ix1, h1 + RAIL, iz1, x1, h1 + RAIL, z1, x0, h0 + RAIL, z0, 0, 0, 1, 1, CONCRETE, 0, 1, 0);
    const segLen = Math.hypot(x1 - x0, z1 - z0);
    colliders.push((x0 + x1) / 2 - ox * 0.12, (z0 + z1) / 2 - oz * 0.12, segLen / 2 + 0.05, 0.14, Math.atan2(z1 - z0, x1 - x0), Math.min(y0, y1), Math.max(h0, h1) + RAIL + 0.1);
    q = e;
  }
}

const CROSSING = 5; // 路口：從路邊再往外這麼遠都不能立橋墩
const LANE_RANK = 2; // 巷弄以上的路才算路口（停車場的通道、步道不算）

/** 平面道路的路口：位置 → { x, z, arms 接幾條路, half 最寬的那條一半多寬 } */
function crossings(roads) {
  const at = new Map();
  for (const r of roads) {
    if (r.bridge || rankOf(r) < LANE_RANK) continue;
    const n = r.p.length / 2;
    for (let k = 0; k < n; k++) {
      const x = r.p[k * 2];
      const z = r.p[k * 2 + 1];
      const key = Math.round(x * 10) * 65536 + Math.round(z * 10);
      const arms = k === 0 || k === n - 1 ? 1 : 2;
      const c = at.get(key);
      if (c) {
        c.arms += arms;
        c.half = Math.max(c.half, r.width / 2);
      } else at.set(key, { x, z, arms, half: r.width / 2 });
    }
  }
  return at;
}

/** 每一點從中線到邊邊多寬：平常都一樣，橋面在接頭接著寬的路時比較寬（見 flareAt） */
function deckWidths(r, p) {
  const n = p.length / 2;
  const wide = new Array(n).fill(r.width / 2);
  if (!r.flare) return wide;
  const s = [0];
  for (let k = 1; k < n; k++) s.push(s[k - 1] + Math.hypot(p[k * 2] - p[k * 2 - 2], p[k * 2 + 1] - p[k * 2 - 1]));
  return s.map((v) => flareAt(r, v, s[n - 1]));
}

/** 單行道的方向：1 和畫的方向一樣、-1 相反、0 雙向 */
const heading = (r) => (r.oneway === 1 ? 1 : r.oneway === 2 ? -1 : 0);
const FACING = 1.5; // 對向的單行道疊到這麼多（公尺）才算接在一起，中間不做護欄

/** 線段的格子索引：某一點附近有沒有路（橋墩用） */
class SegmentGrid {
  constructor(cell) {
    this.cell = cell;
    this.map = new Map();
    this.segs = [];
  }

  /** half：橋墩要讓開多寬；deckHalf → deckHalfB：路面從中線到邊邊多寬（兩頭） */
  add(ax, az, bx, bz, half, top, road, ha = 0, hb = 0, deckHalf = half, rank = 0, one = 0, deckHalfB = deckHalf) {
    const k = this.segs.length;
    this.segs.push(ax, az, bx, bz, half, top, road, ha, hb, deckHalf, rank, one, deckHalfB);
    const c = this.cell;
    const r = half + PIER; // 站在旁邊那一小格的橋墩也要找得到這條路
    for (let gx = Math.floor((Math.min(ax, bx) - r) / c); gx <= Math.floor((Math.max(ax, bx) + r) / c); gx++) {
      for (let gz = Math.floor((Math.min(az, bz) - r) / c); gz <= Math.floor((Math.max(az, bz) + r) / c); gz++) {
        const key = gx * 100000 + gz;
        let list = this.map.get(key);
        if (!list) this.map.set(key, (list = []));
        list.push(k);
      }
    }
  }

  /** (x, z) 的橋面高度（離 h 最近、差 1.5 公尺以內的那一條），沒有就是 null */
  deckHeight(x, z, h) {
    const list = this.map.get(Math.floor(x / this.cell) * 100000 + Math.floor(z / this.cell));
    if (!list) return null;
    const s = this.segs;
    let best = null;
    for (const k of list) {
      if (s[k + 5] === -Infinity) continue;
      const ax = s[k];
      const az = s[k + 1];
      const dx = s[k + 2] - ax;
      const dz = s[k + 3] - az;
      const len2 = dx * dx + dz * dz;
      const u = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
      if (Math.hypot(x - (ax + dx * u), z - (az + dz * u)) > s[k + 9] + (s[k + 12] - s[k + 9]) * u) continue;
      const y = s[k + 7] + (s[k + 8] - s[k + 7]) * u;
      if (Math.abs(y - h) < 1.5 && (best === null || Math.abs(y - h) < Math.abs(best - h))) best = y;
    }
    return best;
  }

  /** 橋面上的 (x, z) 是不是和更大的路疊在一起（看到的是那條路的路面，這條的標線不用畫） */
  beneath(x, z, h, road, rank) {
    const s = this.segs;
    for (const k of this.map.get(Math.floor(x / this.cell) * 100000 + Math.floor(z / this.cell)) ?? []) {
      if (s[k + 6] === road || s[k + 5] === -Infinity || s[k + 10] < rank || (s[k + 10] === rank && s[k + 6] > road)) continue;
      const dx = s[k + 2] - s[k];
      const dz = s[k + 3] - s[k + 1];
      const len2 = dx * dx + dz * dz;
      if (!len2) continue;
      const u = ((x - s[k]) * dx + (z - s[k + 1]) * dz) / len2;
      if (u < 0 || u > 1 || Math.hypot(x - s[k] - dx * u, z - s[k + 1] - dz * u) > s[k + 9] + (s[k + 12] - s[k + 9]) * u - 0.1) continue;
      if (Math.abs(s[k + 7] + (s[k + 8] - s[k + 7]) * u - h) < 0.3) return true;
    }
    return false;
  }

  /**
   * 橋的邊上 (x, z)、朝外的方向 (nx, nz)：對向的單行道蓋過來多少公尺（沒有就是 0）。
   * 分岔的地方兩條從同一點出去，靠近分岔點的那一段會整條蓋住（量出來比那條路的一半還多）。travel：自己的方向
   */
  facing(x, z, nx, nz, h, road, travel) {
    const s = this.segs;
    let most = 0;
    for (const k of this.map.get(Math.floor(x / this.cell) * 100000 + Math.floor(z / this.cell)) ?? []) {
      if (s[k + 6] === road || s[k + 5] === -Infinity || s[k + 11] === 0) continue;
      const dx = s[k + 2] - s[k];
      const dz = s[k + 3] - s[k + 1];
      const len2 = dx * dx + dz * dz;
      if (!len2 || (dx * travel[0] + dz * travel[1]) * s[k + 11] >= -0.9 * Math.sqrt(len2)) continue;
      const u = Math.min(1, Math.max(0, ((x - s[k]) * dx + (z - s[k + 1]) * dz) / len2));
      const cx = s[k] + dx * u - x;
      const cz = s[k + 1] + dz * u - z;
      const half = s[k + 9] + (s[k + 12] - s[k + 9]) * u;
      if (cx * cx + cz * cz > half * half || Math.abs(s[k + 7] + (s[k + 8] - s[k + 7]) * u - h) > 1.2) continue;
      most = Math.max(most, half - (cx * nx + cz * nz));
    }
    return most;
  }

  /**
   * (x, z) 在不在別條橋的橋面上，而且高度差不多（h ± 1.2 公尺）；below：只看比這個等級小的路；
   * travel：自己是單行道時的方向，對向的那一條不算（見 facing；來回兩條中間要有護欄）；inside：要在裡面多深（公尺）
   */
  deckCover(x, z, h, road, below = Infinity, travel = null, inside = 0.2) {
    const list = this.map.get(Math.floor(x / this.cell) * 100000 + Math.floor(z / this.cell));
    if (!list) return false;
    const s = this.segs;
    for (const k of list) {
      if (s[k + 6] === road || s[k + 5] === -Infinity || s[k + 10] >= below) continue;
      const ax = s[k];
      const az = s[k + 1];
      const dx = s[k + 2] - ax;
      const dz = s[k + 3] - az;
      const len2 = dx * dx + dz * dz;
      const u = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
      if (travel !== null && s[k + 11] !== 0 && (dx * travel[0] + dz * travel[1]) * s[k + 11] < -0.9 * Math.sqrt(len2)) continue;
      if (Math.hypot(x - (ax + dx * u), z - (az + dz * u)) > s[k + 9] + (s[k + 12] - s[k + 9]) * u - inside) continue;
      if (Math.abs(s[k + 7] + (s[k + 8] - s[k + 7]) * u - h) < 1.2) return true;
    }
    return false;
  }

  /** 高度 h 的橋面底下，(x, z) 有沒有別的路經過（地面的路、低很多的橋面；接在頭尾的不算） */
  passes(x, z, h, road) {
    const list = this.map.get(Math.floor(x / this.cell) * 100000 + Math.floor(z / this.cell));
    if (!list) return false;
    const s = this.segs;
    for (const k of list) {
      if (s[k + 6] === road) continue;
      const ax = s[k];
      const az = s[k + 1];
      const dx = s[k + 2] - ax;
      const dz = s[k + 3] - az;
      const len2 = dx * dx + dz * dz;
      if (!len2) continue;
      const u = ((x - ax) * dx + (z - az) * dz) / len2;
      if (u < 0 || u > 1 || Math.hypot(x - (ax + dx * u), z - (az + dz * u)) > s[k + 4] - 0.4) continue;
      if (s[k + 5] === -Infinity || s[k + 7] + (s[k + 8] - s[k + 7]) * u < h - 1.5) return true;
    }
    return false;
  }

  /** (x, z) 半徑 radius 內有沒有別的路（地面的路，或是低於 below 的橋面） */
  blocks(x, z, radius, below, road) {
    const list = this.map.get(Math.floor(x / this.cell) * 100000 + Math.floor(z / this.cell));
    if (!list) return false;
    const s = this.segs;
    for (const k of list) {
      if (s[k + 6] === road) continue;
      const top = s[k + 5];
      if (top !== -Infinity && top >= below) continue; // 比這座橋還高的橋：不影響
      const ax = s[k];
      const az = s[k + 1];
      const dx = s[k + 2] - ax;
      const dz = s[k + 3] - az;
      const len2 = dx * dx + dz * dz;
      const u = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
      const d = Math.hypot(x - (ax + dx * u), z - (az + dz * u));
      if (d < s[k + 4] + radius) return true;
    }
    return false;
  }
}

function buildRails(tile, sample, out) {
  const rails = newGeo();
  const wet = waterTest(tile);
  for (const l of tile.lines) {
    const name = cfg.lineClasses[l.cls];
    if (!name.startsWith('rail:')) continue;
    if (l.bridge) {
      buildViaduct(rails, out.bridges, out.colliders, out.occupied, wet, l, name, sample);
      continue;
    }
    const { p } = densify(l.p, 7);
    const f = frames(p);
    if (f.n < 2) continue;
    strip(rails, p, f, 0, 1.7, (k, x, z) => sample(x, z) + 0.08, GRAVEL, 3);
    const gauge = name === 'rail:rail' || name === 'rail:subway' ? 0.72 : 0.54;
    strip(rails, p, f, gauge, 0.05, (k, x, z) => sample(x, z) + 0.2, STEEL, 3);
    strip(rails, p, f, -gauge, 0.05, (k, x, z) => sample(x, z) + 0.2, STEEL, 3);
  }
  out.rails = rails;
}

/**
 * 高架的鐵路、捷運、高鐵：箱型的橋面（兩邊矮牆）＋上面的軌道＋每 30 公尺一根橋墩（不立在路上）。
 * 碰撞只有橋墩（不能開上去；從旁邊撞會被橋墩擋住）
 */
function buildViaduct(rails, bridges, colliders, occupied, wet, l, name, sample) {
  const { p, extra: deck } = densify(l.p, 6, l.deck);
  const f = frames(p);
  if (f.n < 2) return;
  const half = name === 'rail:rail' ? 3.2 : 2.8; // 一條軌道的高架寬度（雙軌常常畫成兩條線，會併在一起）
  const THICK = 1.8;
  const WALL = 1.0;
  const top = (k) => deck[k];
  // 上面：道碴、兩條鋼軌
  strip(rails, p, f, 0, half, (k) => top(k) + 0.02, CONCRETE_DARK, 4);
  strip(rails, p, f, 0, 1.5, (k) => top(k) + 0.06, GRAVEL, 3);
  const gauge = name === 'rail:rail' || name === 'rail:subway' ? 0.72 : 0.54;
  strip(rails, p, f, gauge, 0.05, (k) => top(k) + 0.2, STEEL, 3);
  strip(rails, p, f, -gauge, 0.05, (k) => top(k) + 0.2, STEEL, 3);
  for (let k = 0; k < f.n - 1; k++) {
    const ha = deck[k];
    const hb = deck[k + 1];
    if (ha - sample(p[k * 2], p[k * 2 + 1]) < 1 && hb - sample(p[k * 2 + 2], p[k * 2 + 3]) < 1) continue; // 貼地的部分
    const nxa = f.nx[k] * half * f.miter[k];
    const nza = f.nz[k] * half * f.miter[k];
    const nxb = f.nx[k + 1] * half * f.miter[k + 1];
    const nzb = f.nz[k + 1] * half * f.miter[k + 1];
    const ax = p[k * 2];
    const az = p[k * 2 + 1];
    const bx = p[k * 2 + 2];
    const bz = p[k * 2 + 3];
    const lx = f.nx[k];
    const lz = f.nz[k];
    // 左右側面（含矮牆）、底面；剛離開地面、底下沒有路的一段是實心的路堤（車子不能穿過去）
    const solid = Math.max(ha - sample(ax, az), hb - sample(bx, bz)) < SOLID + 0.5 && solidUnder(occupied, wet, ax, az, bx, bz, ha, hb, -1);
    const foot = (x, z, h) => (solid ? Math.min(h - 0.2, sample(x, z) - 0.4) : h - slab(h - sample(x, z), THICK));
    bridges.quad(ax + nxa, foot(ax + nxa, az + nza, ha), az + nza, bx + nxb, foot(bx + nxb, bz + nzb, hb), bz + nzb, bx + nxb, hb + WALL, bz + nzb, ax + nxa, ha + WALL, az + nza, 0, 0, 1, 1, CONCRETE, lx, 0, lz);
    bridges.quad(bx - nxb, foot(bx - nxb, bz - nzb, hb), bz - nzb, ax - nxa, foot(ax - nxa, az - nza, ha), az - nza, ax - nxa, ha + WALL, az - nza, bx - nxb, hb + WALL, bz - nzb, 0, 0, 1, 1, CONCRETE, -lx, 0, -lz);
    if (solid) colliders.push((ax + bx) / 2, (az + bz) / 2, Math.hypot(bx - ax, bz - az) / 2 + 0.05, half, Math.atan2(bz - az, bx - ax), Math.min(sample(ax, az), sample(bx, bz)) - 0.5, Math.max(ha, hb) + WALL);
    else bridges.quad(ax + nxa, foot(ax + nxa, az + nza, ha), az + nza, ax - nxa, foot(ax - nxa, az - nza, ha), az - nza, bx - nxb, foot(bx - nxb, bz - nzb, hb), bz - nzb, bx + nxb, foot(bx + nxb, bz + nzb, hb), bz + nzb, 0, 0, 1, 1, CONCRETE_DARK, 0, -1, 0);
    // 矮牆內側、頂
    const ia = 0.25 / half;
    bridges.quad(bx + nxb * (1 - ia), hb, bz + nzb * (1 - ia), ax + nxa * (1 - ia), ha, az + nza * (1 - ia), ax + nxa * (1 - ia), ha + WALL, az + nza * (1 - ia), bx + nxb * (1 - ia), hb + WALL, bz + nzb * (1 - ia), 0, 0, 1, 1, CONCRETE_DARK, -lx, 0, -lz);
    bridges.quad(ax - nxa * (1 - ia), ha, az - nza * (1 - ia), bx - nxb * (1 - ia), hb, bz - nzb * (1 - ia), bx - nxb * (1 - ia), hb + WALL, bz - nzb * (1 - ia), ax - nxa * (1 - ia), ha + WALL, az - nza * (1 - ia), 0, 0, 1, 1, CONCRETE_DARK, lx, 0, lz);
    bridges.quad(ax + nxa * (1 - ia), ha + WALL, az + nza * (1 - ia), bx + nxb * (1 - ia), hb + WALL, bz + nzb * (1 - ia), bx + nxb, hb + WALL, bz + nzb, ax + nxa, ha + WALL, az + nza, 0, 0, 1, 1, CONCRETE, 0, 1, 0);
    bridges.quad(ax - nxa, ha + WALL, az - nza, bx - nxb, hb + WALL, bz - nzb, bx - nxb * (1 - ia), hb + WALL, bz - nzb * (1 - ia), ax - nxa * (1 - ia), ha + WALL, az - nza * (1 - ia), 0, 0, 1, 1, CONCRETE, 0, 1, 0);
  }
  // 橋墩：每 30 公尺一根，橋面離地 4 公尺以上、底下不是路
  for (let s = 15; s < f.s[f.n - 1]; s += 30) {
    let k = 0;
    while (k < f.n - 2 && f.s[k + 1] < s) k++;
    const t = f.s[k + 1] > f.s[k] ? (s - f.s[k]) / (f.s[k + 1] - f.s[k]) : 0;
    const x = p[k * 2] + (p[k * 2 + 2] - p[k * 2]) * t;
    const z = p[k * 2 + 1] + (p[k * 2 + 3] - p[k * 2 + 1]) * t;
    const h = deck[k] + (deck[k + 1] - deck[k]) * t - THICK;
    const g = sample(x, z);
    if (h - g < 4) continue;
    if (occupied?.blocks(x, z, 1.2, h - 0.5, -1)) continue;
    const angle = Math.atan2(f.nx[k], -f.nz[k]);
    bridges.box(x, z, 0.9, 1.2, angle, g - 1, h, CONCRETE_DARK);
    colliders.push(x, z, 0.9, 1.2, angle, g - 1, h);
  }
}

// ---------------------------------------------------------------------------
// 建築（和信義區 OsmBuildings.js 一樣的外牆貼圖做法）
const TINTS = {
  apartment: ['#ffffff', '#f2efe8', '#e9e2d6', '#f3d9cf', '#e6d2bd', '#d8e0d2', '#d9e0e8', '#efe3c8', '#d8d4cf', '#e8c9bb'],
  office: ['#ffffff', '#efece4', '#e6e6e6', '#f1e2d0', '#d9dde2'],
  glass: ['#dceef8', '#d3ece8', '#e2e2e2', '#cfd8ef', '#e9e1d2'],
  brick: ['#ffffff', '#e3c7b8', '#f1dcc4', '#cfc0b6'],
};
const TINT_RGB = Object.fromEntries(Object.entries(TINTS).map(([k, list]) => [k, list.map(hex)]));
const SINK = 0.6;
const WALL = 0.6;

function rand01(a, b) {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function buildBuildings(tile, sample, ox, oz, out) {
  const { columns, rows, bayWidth } = cfg.facade;
  const metersU = columns * bayWidth;
  const walls = {};
  const roofs = newGeo();
  const colliders = out.colliders;
  const roofList = []; // [屋頂] 可以站上去的屋頂
  const bare = cfg.only === 'walls'; // 只要碰撞
  let count = 0;
  for (const b of tile.buildings) {
    const style = cfg.styles[b.style];
    const ring = b.p;
    const n = ring.length / 2;
    if (n < 3 || b.removed || (bare && (b.mh >= 3 || style === 'roof'))) continue;
    let ground = 0;
    let lowest = Infinity;
    for (let k = 0; k < n; k++) {
      const h = sample(ring[k * 2], ring[k * 2 + 1]);
      ground += h / n;
      lowest = Math.min(lowest, h);
    }
    const r = rand01(ox + ring[0], oz + ring[1]);
    const y1 = ground + b.h;
    if (style === 'roof') {
      // 雨遮、車棚：只有屋頂
      addRoof(roofs, ring, y1, [0.62, 0.62, 0.6]);
      addRoof(roofs, ring, y1 - 0.25, [0.5, 0.5, 0.5], true);
      roofList.push({ rings: [ring], base: y1 - 0.25, top: y1 });
      continue;
    }
    const y0 = b.mh > 0 ? ground + b.mh : lowest - SINK;
    if (y1 - y0 < 0.5) continue;
    const tints = TINT_RGB[style] ?? TINT_RGB.apartment;
    const tint = tints[Math.floor(r * tints.length) % tints.length];
    const shade = 0.92 + rand01(r, 3) * 0.11;
    const color = [Math.min(1, tint[0] * shade), Math.min(1, tint[1] * shade), Math.min(1, tint[2] * shade)];
    const levels = Math.max(1, b.levels || Math.round((b.h - b.mh) / 3.2));
    const floor = Math.min(4.6, Math.max(2.6, (b.h - b.mh) / levels));
    const metersV = floor * rows;
    const geo = (walls[style] ??= newGeo());
    let u = Math.floor(rand01(r, 7) * columns) / columns;
    const v0 = (y0 - ground) / metersV;
    const v1 = (y1 - ground) / metersV;
    for (let k = 0; k < n; k++) {
      const q = (k + 1) % n;
      // 和 OsmBuildings.addWalls 一樣：交換後從 b 往 a 展開，法線朝外
      const bx = ring[k * 2];
      const bz = ring[k * 2 + 1];
      const ax = ring[q * 2];
      const az = ring[q * 2 + 1];
      const length = Math.hypot(bx - ax, bz - az);
      if (length < 0.05) continue;
      const bays = Math.max(1, Math.round(length / bayWidth));
      const span = (bays * bayWidth) / metersU;
      geo.quadUV(bx, y0, bz, ax - bx, 0, az - bz, 0, y1 - y0, 0, u, v0, u + span, v1, color);
      u += span;
      // 碰撞：每一面牆一個斜的方塊（往建築內側加厚）
      if (b.mh < 3 && length >= 0.2) {
        const dx = ax - bx;
        const dz = az - bz;
        // 原本的方向是 b → a（ring 的 k → q）：內側 = (dz, -dx)（對 k → q 而言）
        const ex = ring[q * 2] - ring[k * 2];
        const ez = ring[q * 2 + 1] - ring[k * 2 + 1];
        const ix = ((ez / length) * WALL) / 2;
        const iz = ((-ex / length) * WALL) / 2;
        colliders.push((ax + bx) / 2 + ix, (az + bz) / 2 + iz, length / 2 + 0.05, WALL / 2, Math.atan2(dz, dx), lowest - SINK, y1);
      }
    }
    if (bare) continue;
    const roofShade = 0.62 + rand01(r, 11) * 0.24;
    addRoof(roofs, ring, y1, [roofShade, roofShade * 0.98, roofShade * 0.95]);
    roofList.push({ rings: [ring], base: y0, top: y1 });
    if (b.mh > 2) addRoof(roofs, ring, y0, [0.5, 0.5, 0.5], true);
    count++;
  }
  out.walls = walls;
  out.roofs = roofs;
  out.roofData = buildRoofData(roofList);
  out.buildingCount = count;
}

function addRoof(geo, ring, y, color, down = false) {
  const contour = [];
  for (let k = 0; k < ring.length; k += 2) contour.push(new Vector2(ring[k], ring[k + 1]));
  let faces;
  try {
    faces = ShapeUtils.triangulateShape(contour, []);
  } catch {
    return;
  }
  for (const [a, b, c] of faces) {
    const pa = contour[a];
    let pb = contour[b];
    let pc = contour[c];
    const up = (pb.y - pa.y) * (pc.x - pa.x) - (pb.x - pa.x) * (pc.y - pa.y) > 0;
    if (up === down) [pb, pc] = [pc, pb];
    const ny = down ? -1 : 1;
    const i = geo.vertex(pa.x, y, pa.y, 0, ny, 0, pa.x / 8, -pa.y / 8, color);
    geo.vertex(pb.x, y, pb.y, 0, ny, 0, pb.x / 8, -pb.y / 8, color);
    geo.vertex(pc.x, y, pc.y, 0, ny, 0, pc.x / 8, -pc.y / 8, color);
    geo.idx.push(i, i + 1, i + 2);
  }
}

// ---------------------------------------------------------------------------
// 一整格
function buildTile(tile) {
  const { i, j, grid } = tile;
  const size = cfg.tile;
  const cell = size / (grid - 1);
  const ox = i * size;
  const oz = j * size;
  const heights = tile.heights;
  // 靠近信義區：慢慢接到信義區原本的地形
  roundBends(tile);
  blendToCore(heights, grid, i, j, cfg);
  const c = cfg.core;
  const sample = makeSampler(heights, grid, cell);
  settleDecks(tile, sample);
  clearTileBuildings(tile, cfg.roadClasses, sample); // 房子讓開馬路（街道的背景執行緒也做一樣的事）
  const real = realGround(sample, i, j, cfg);
  const { list: tunnels, holes } = prepareTunnels(tile.roads, real); // 隧道的引道：地面要挖開

  if (cfg.only === 'walls') {
    // 檢查車道的工具（tools/north/headless.mjs）只要碰撞的方塊
    const out = { colliders: [] };
    buildRoads(tile, sample, out, tunnels, real);
    buildRails(tile, sample, out);
    buildBuildings(tile, sample, ox, oz, out);
    return { result: { type: 'walls', i, j, colliders: new Float32Array(out.colliders) }, transfer: [] };
  }

  // 地形網格（整格都在信義區裡面的小格不畫）
  const count = grid * grid;
  const position = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  for (let gz = 0; gz < grid; gz++) {
    for (let gx = 0; gx < grid; gx++) {
      const k = gz * grid + gx;
      position[k * 3] = gx * cell;
      position[k * 3 + 1] = heights[k];
      position[k * 3 + 2] = gz * cell;
      const hl = heights[gz * grid + Math.max(0, gx - 1)];
      const hr = heights[gz * grid + Math.min(grid - 1, gx + 1)];
      const hu = heights[Math.max(0, gz - 1) * grid + gx];
      const hd = heights[Math.min(grid - 1, gz + 1) * grid + gx];
      const sx = (hr - hl) / ((Math.min(grid - 1, gx + 1) - Math.max(0, gx - 1)) * cell);
      const sz = (hd - hu) / ((Math.min(grid - 1, gz + 1) - Math.max(0, gz - 1)) * cell);
      const len = Math.hypot(sx, 1, sz);
      normal[k * 3] = -sx / len;
      normal[k * 3 + 1] = 1 / len;
      normal[k * 3 + 2] = -sz / len;
      uv[k * 2] = gx / (grid - 1);
      uv[k * 2 + 1] = gz / (grid - 1);
    }
  }
  const index = [];
  const inside = (x, z) => x >= c.minX && x <= c.maxX && z >= c.minZ && z <= c.maxZ;
  for (let gz = 0; gz < grid - 1; gz++) {
    for (let gx = 0; gx < grid - 1; gx++) {
      const x0 = ox + gx * cell;
      const z0 = oz + gz * cell;
      if (inside(x0, z0) && inside(x0 + cell, z0 + cell)) continue;
      const a = gz * grid + gx;
      const b = (gz + 1) * grid + gx;
      const cc = (gz + 1) * grid + gx + 1;
      const d = gz * grid + gx + 1;
      index.push(a, b, d, b, cc, d);
    }
  }
  // 每一步花多久（除錯用，跟著結果傳回去）
  const ms = {};
  let t = performance.now();
  const lap = (name) => {
    const now = performance.now();
    ms[name] = Math.round(now - t);
    t = now;
  };
  const ground = index.length ? paintGround(tile, heights, normal, ox, oz) : null; // 整格在信義區裡面（只有高架道路）：不用畫地面
  lap('ground');
  const out = { colliders: [] };
  buildRoads(tile, sample, out, tunnels, real);
  lap('roads');
  buildRails(tile, sample, out);
  buildBuildings(tile, sample, ox, oz, out);
  lap('buildings');
  out.ms = ms;

  const transfer = ground ? [ground] : [];
  const terrain = { position, normal, uv, index: new Uint16Array(index) };
  const dug = cutMesh({ position: { array: position, size: 3 }, normal: { array: normal, size: 3 }, uv: { array: uv, size: 2 } }, terrain.index, holes);
  if (dug) {
    for (const name of ['position', 'normal', 'uv']) terrain[name] = dug.attributes[name].array;
    terrain.index = dug.index;
  }
  transfer.push(terrain.position.buffer, terrain.normal.buffer, terrain.uv.buffer, terrain.index.buffer);
  const sea = seaCells(heights, grid, cell);
  const floors = new Float32Array(out.tunnel.floors);
  const lamps = new Float32Array(out.tunnel.lamps);
  transfer.push(sea.buffer, floors.buffer, lamps.buffer);
  const walls = {};
  for (const [style, geo] of Object.entries(out.walls)) walls[style] = geo.pack(transfer);
  const heightsOut = new Float32Array(heights);
  transfer.push(heightsOut.buffer);
  const colliders = new Float32Array(out.colliders);
  const decks = new Float32Array(out.decks);
  transfer.push(colliders.buffer, decks.buffer, ...roofBuffers(out.roofData));
  // 小地圖用的道路中心線（每 20 公尺一點就夠）
  const lineData = [];
  for (const { rank, p } of out.centerlines) {
    lineData.push(rank, p.length / 2, ...p);
  }
  const lines = new Float32Array(lineData);
  transfer.push(lines.buffer);
  const wet = waterMask(tile);
  if (wet) transfer.push(wet.buffer);
  const water = ground ? waterMap(tile, cfg, TEX) : null; // [水面]
  if (water) transfer.push(water.mask.buffer, water.flow.buffer);
  return {
    result: {
      type: 'tile',
      i,
      j,
      grid,
      heights: heightsOut,
      terrain,
      ground,
      roads: packCut(out.ground.roads, holes, transfer),
      marks: packCut(out.ground.marks, holes, transfer),
      deckRoads: out.upper.roads.pack(transfer),
      deckMarks: out.upper.marks.pack(transfer),
      bridges: out.bridges.pack(transfer),
      tunnelFloor: out.tunnel.floor.pack(transfer),
      tunnelShell: out.tunnel.shell.pack(transfer),
      tunnelConcrete: out.tunnel.concrete.pack(transfer),
      floors,
      tunnelLamps: lamps,
      sea,
      rails: out.rails.pack(transfer),
      walls,
      roofs: out.roofs.pack(transfer),
      colliders,
      roofData: out.roofData,
      decks,
      lines,
      wet,
      water,
      stats: { buildings: out.buildingCount, roads: tile.roads.length, ms: out.ms },
    },
    transfer,
  };
}

/** 地面的路：落在引道上的部分挖掉再打包 */
function packCut(geo, holes, transfer) {
  const data = geo.pack([]);
  if (!data) return null;
  const cut = cutPacked(data, holes);
  for (const a of [cut.position, cut.normal, cut.uv, cut.color, cut.index]) if (a) transfer.push(a.buffer);
  return cut;
}

/** 這一格哪裡要畫海面：地形比海面低的小格，同一排連在一起的併成一塊 [x0, z0, x1, z1, …]（地下道比海面低，不能整格都鋪） */
function seaCells(heights, grid, cell) {
  const out = [];
  const low = SEA_LEVEL + 0.05;
  for (let gz = 0; gz < grid - 1; gz++) {
    let start = -1;
    for (let gx = 0; gx < grid; gx++) {
      const k = gz * grid + gx;
      const wet = gx < grid - 1 && Math.min(heights[k], heights[k + 1], heights[k + grid], heights[k + grid + 1]) < low;
      if (wet && start < 0) start = gx;
      if (!wet && start >= 0) {
        out.push(start * cell, gz * cell, gx * cell, (gz + 1) * cell);
        start = -1;
      }
    }
  }
  return new Float32Array(out);
}
