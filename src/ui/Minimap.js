import { damp } from '../utils/math.js';

const MAP_SCALE = 1.5; // 預先畫好的城市地圖：每公尺幾個像素
const MARGIN = 160; // 城市外圍也畫一點（公尺）
const UPDATE_INTERVAL = 1 / 30; // 小地圖每秒更新 30 次就夠了
const FOOT_RANGE = 70; // 走路時，小地圖半徑代表幾公尺
const DRIVE_RANGE = 120; // 開車時看比較遠（車速越快看越遠）
const MAX_RANGE = 200;

const COLORS = {
  outside: '#2f3a30',
  road: '#3a3f47',
  sidewalk: '#7d838b',
  block: '#626870',
  park: '#4c7a44',
  lawn: '#5a7a4e', // 住宅區的院子
  building: '#a7afba',
  buildingEdge: '#80878f',
  house: '#c9b8a0',
  houseEdge: '#8f8170',
  highway: '#6c7383',
  highwayEdge: '#2a2e36',
  highwayLine: 'rgba(255, 214, 102, 0.55)',
  laneLine: 'rgba(255, 205, 80, 0.35)',
  route: '#b56cff',
  nav: '#38b6ff', // [地圖導航] 導航路線（在全螢幕地圖選的目的地）
};

/**
 * 左下角的圓形小地圖（雷達）：
 * - 城市地圖預先畫好一次，之後每次只是旋轉、移動來顯示
 * - 鏡頭面對的方向永遠朝上；外圈有「N」標示北方
 * - 中間的箭頭是玩家；任務標記超出範圍時會貼在圓圈邊緣
 * - 有任務時畫出沿著道路的 GPS 路線（紫色）；在全螢幕地圖選了目的地時畫導航路線（藍色，Navigation.js）
 */
export class Minimap {
  /** cityMap（選用）：已經畫好的地圖 { image, scale, margin }（真實地圖用）；沒有就依照棋盤城市的規劃畫一張 */
  constructor({ canvas, layout, cityMap = null, region = null }) {
    this.region = region; // [北台灣] RegionMap：信義區外面（北台灣）的地圖
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.layout = layout;
    this.range = FOOT_RANGE;
    this.markers = []; // { x, z, color, label }
    this.homes = []; // [我的房子] 主要的家以外的房子
    this.home = null; // 玩家的家 { x, z, color, label }（和 markers 分開，任務和超跑換掉 markers 時家還在）
    this.p1 = null; // [P1 超跑] V8 油電超跑停在哪裡（P1Car.js；和 markers 分開）
    this.owned = []; // [消費] 買的車 { x, z, color, label }（Garage.js；和 markers 分開，理由同上）
    this.players = []; // [多人連線] 世界裡別的玩家 { x, z, color, label }
    this.jobs = []; // [打工] 打工、任務的標記 { x, z, color, label }（JobSystem.js；和 markers 分開，信義區的超跑每格畫面都會換掉 markers）
    this.route = null; // [[x, z], ...]
    this.navRoute = null; // [地圖導航] 導航路線 [[x, z], ...]（Navigation.js 設定）
    this.navTarget = null; // [地圖導航] 導航目的地 { x, z }
    this._timer = 0;
    this._map = cityMap ? cityMap.image : this._drawCityMap(layout);
    this._mapScale = cityMap ? cityMap.scale : MAP_SCALE;
    this._mapMargin = cityMap ? cityMap.margin : MARGIN;
    this._resize();
  }

  /** 每格畫面呼叫；heading 是鏡頭面對的方向（yaw），facing 是玩家（或車子）面對的方向 */
  update(dt, { x, z, heading, facing, speed, driving }) {
    const target = driving ? Math.min(MAX_RANGE, DRIVE_RANGE + Math.abs(speed) * 2.2) : FOOT_RANGE;
    this.range = damp(this.range, target, 2, dt);
    this._timer -= dt;
    if (this._timer > 0) return;
    this._timer = UPDATE_INTERVAL;
    this._resize();
    this._draw(x, z, heading, facing);
  }

  /** [地圖導航] 預先畫好的城市地圖（全螢幕地圖也用這張）：{ image, x, z, width, height }，位置與大小是世界座標（公尺） */
  mapImage() {
    const { bounds } = this.layout;
    const margin = this._mapMargin;
    return { image: this._map, x: bounds.minX - margin, z: bounds.minZ - margin, width: this._map.width / this._mapScale, height: this._map.height / this._mapScale };
  }

  _resize() {
    const size = this.canvas.clientWidth || 176;
    const pixels = Math.round(size * Math.min(window.devicePixelRatio || 1, 2));
    if (this.canvas.width !== pixels) {
      this.canvas.width = pixels;
      this.canvas.height = pixels;
    }
  }

  _draw(px, pz, heading, facing) {
    const { ctx, canvas } = this;
    const size = canvas.width;
    const radius = size / 2;
    const scale = radius / this.range; // 每公尺幾個像素（小地圖上）

    ctx.save();
    ctx.clearRect(0, 0, size, size);
    ctx.beginPath();
    ctx.arc(radius, radius, radius, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = COLORS.outside;
    ctx.fillRect(0, 0, size, size);

    // 地圖：以玩家為中心，依鏡頭方向旋轉（面對的方向朝上）
    ctx.translate(radius, radius);
    ctx.rotate(heading);
    ctx.scale(scale, scale);
    ctx.translate(-px, -pz);
    const { bounds } = this.layout;
    ctx.imageSmoothingEnabled = true;
    const margin = this._mapMargin;
    ctx.drawImage(this._map, bounds.minX - margin, bounds.minZ - margin, this._map.width / this._mapScale, this._map.height / this._mapScale);
    // [北台灣] 信義區外面：北台灣的地面和道路（會旋轉，範圍取對角線）
    if (this.region) {
      const reach = this.range * 1.45;
      this.region.draw(ctx, { minX: px - reach, minZ: pz - reach, maxX: px + reach, maxZ: pz + reach }, scale);
    }

    // GPS 路線
    if (this.route && this.route.length > 1) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(20, 10, 30, 0.55)';
      ctx.lineWidth = 9 / scale;
      this._path(this.route);
      ctx.stroke();
      ctx.strokeStyle = COLORS.route;
      ctx.lineWidth = 5 / scale;
      this._path(this.route);
      ctx.stroke();
    }
    // [地圖導航] 導航路線（藍色）
    if (this.navRoute && this.navRoute.length > 1) {
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(4, 18, 32, 0.6)';
      ctx.lineWidth = 9 / scale;
      this._path(this.navRoute);
      ctx.stroke();
      ctx.strokeStyle = COLORS.nav;
      ctx.lineWidth = 5 / scale;
      this._path(this.navRoute);
      ctx.stroke();
    }
    ctx.restore();

    // 標記：家、任務、超跑（圖示永遠正立；超出範圍就貼在圓圈邊緣）
    const cos = Math.cos(heading);
    const sin = Math.sin(heading);
    const edge = radius - 11 * (size / 176);
    const place = (marker) => {
      const dx = marker.x - px;
      const dz = marker.z - pz;
      let sx = (dx * cos - dz * sin) * scale;
      let sy = (dx * sin + dz * cos) * scale;
      const distance = Math.hypot(sx, sy);
      const outside = distance > edge;
      if (outside) {
        sx *= edge / distance;
        sy *= edge / distance;
      }
      this._marker(radius + sx, radius + sy, marker, outside, size / 176);
    };
    for (const other of this.homes) place(other); // [我的房子] 其他的房子
    if (this.home) place(this.home);
    for (const marker of this.owned) place(marker); // [消費] 買的車
    if (this.p1) place(this.p1); // [P1 超跑]
    for (const marker of this.markers) place(marker);
    for (const marker of this.players) place(marker); // [多人連線] 別的玩家（粉紅色，名字的第一個字）
    for (const marker of this.police ?? []) place(marker); // [警察] 出動中的警車（紅藍交替）
    // [地圖導航] 導航目的地：藍色圓點、白框（超出範圍就貼在圓圈邊緣）
    if (this.navTarget) {
      const dx = this.navTarget.x - px;
      const dz = this.navTarget.z - pz;
      let sx = (dx * cos - dz * sin) * scale;
      let sy = (dx * sin + dz * cos) * scale;
      const distance = Math.hypot(sx, sy);
      if (distance > edge) {
        sx *= edge / distance;
        sy *= edge / distance;
      }
      const k = size / 176;
      ctx.beginPath();
      ctx.arc(radius + sx, radius + sy, 7 * k, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.nav;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.5 * k;
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(radius + sx, radius + sy, 2.4 * k, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }
    for (const marker of this.jobs) place(marker); // [打工] 畫在導航目的地上面（打工的目的地常常就是導航目的地）

    // 玩家箭頭（指向玩家實際面對的方向）
    ctx.save();
    ctx.translate(radius, radius);
    ctx.rotate(heading - facing);
    const u = size / 176;
    ctx.beginPath();
    ctx.moveTo(0, -9 * u);
    ctx.lineTo(7 * u, 8 * u);
    ctx.lineTo(0, 4 * u);
    ctx.lineTo(-7 * u, 8 * u);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.lineWidth = 2 * u;
    ctx.stroke();
    ctx.fill();
    ctx.restore();

    // 北方標示：N 在圓圈邊緣，跟著地圖旋轉
    const nx = radius + Math.sin(heading) * (radius - 12 * u);
    const ny = radius - Math.cos(heading) * (radius - 12 * u);
    ctx.beginPath();
    ctx.arc(nx, ny, 8 * u, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(10, 16, 28, 0.85)';
    ctx.fill();
    ctx.fillStyle = '#ffc247';
    ctx.font = `700 ${10 * u}px "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', nx, ny + 0.5 * u);
  }

  _path(points) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i][0], points[i][1]);
  }

  _marker(x, y, marker, outside, u) {
    const { ctx } = this;
    const r = (outside ? 6 : 8) * u;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = marker.color;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
    ctx.lineWidth = 2 * u;
    ctx.fill();
    ctx.stroke();
    if (!outside && marker.label) {
      ctx.fillStyle = '#10151f';
      ctx.font = `800 ${10 * u}px "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(marker.label, x, y + 0.5 * u);
    }
  }

  /** 預先畫好整座城市的俯視圖（路、人行道、建築、公園） */
  _drawCityMap(layout) {
    const { bounds, blocks, buildings, roadSegments } = layout;
    const width = Math.ceil((bounds.maxX - bounds.minX + MARGIN * 2) * MAP_SCALE);
    const height = Math.ceil((bounds.maxZ - bounds.minZ + MARGIN * 2) * MAP_SCALE);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.scale(MAP_SCALE, MAP_SCALE);
    ctx.translate(MARGIN - bounds.minX, MARGIN - bounds.minZ);

    ctx.fillStyle = COLORS.outside;
    ctx.fillRect(bounds.minX - MARGIN, bounds.minZ - MARGIN, width / MAP_SCALE, height / MAP_SCALE);
    ctx.fillStyle = COLORS.road;
    ctx.fillRect(bounds.minX, bounds.minZ, bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);

    // 道路中線（淡淡的黃色）
    ctx.strokeStyle = COLORS.laneLine;
    ctx.lineWidth = 0.6;
    for (const s of roadSegments) {
      ctx.beginPath();
      if (s.axis === 'z') {
        ctx.moveTo(s.center, s.from);
        ctx.lineTo(s.center, s.to);
      } else {
        ctx.moveTo(s.from, s.center);
        ctx.lineTo(s.to, s.center);
      }
      ctx.stroke();
    }

    const walk = layout.settings.sidewalkWidth;
    const fill = { park: COLORS.park, highway: COLORS.park, houses: COLORS.lawn };
    for (const b of blocks) {
      ctx.fillStyle = COLORS.sidewalk;
      ctx.fillRect(b.minX, b.minZ, b.maxX - b.minX, b.maxZ - b.minZ);
      ctx.fillStyle = fill[b.type] ?? COLORS.block;
      ctx.fillRect(b.minX + walk, b.minZ + walk, b.maxX - b.minX - walk * 2, b.maxZ - b.minZ - walk * 2);
    }

    // 郊區住宅（房子＋車庫）
    ctx.lineWidth = 0.6;
    for (const house of layout.houses ?? []) {
      ctx.fillStyle = COLORS.house;
      ctx.strokeStyle = COLORS.houseEdge;
      for (const r of house.garage ? [house, house.garage] : [house]) {
        ctx.fillRect(r.x0, r.z0, r.x1 - r.x0, r.z1 - r.z0);
        ctx.strokeRect(r.x0, r.z0, r.x1 - r.x0, r.z1 - r.z0);
      }
    }

    ctx.lineWidth = 0.8;
    for (const building of buildings) {
      const base = building.tiers && building.tiers[0];
      if (!base) continue;
      const x = building.x - base.width / 2;
      const z = building.z - base.depth / 2;
      ctx.fillStyle = COLORS.building;
      ctx.fillRect(x, z, base.width, base.depth);
      ctx.strokeStyle = COLORS.buildingEdge;
      ctx.strokeRect(x, z, base.width, base.depth);
    }

    if (layout.highway) this._drawHighway(ctx, layout.highway);
    return canvas;
  }

  /** 高架快速道路：畫在最上面（它跨過底下的路），匝道一起畫 */
  _drawHighway(ctx, hw) {
    const loop = hw.framesBetween(0, hw.length, 12, 2);
    const ramps = hw.ramps.map((ramp) => [
      hw._rampPoint(ramp, 10, 9),
      hw._rampPoint(ramp, 10, 17.35),
      hw._rampPoint(ramp, 91, 17.35),
      hw._rampPoint(ramp, 111, 9),
    ]);
    const trace = () => {
      ctx.beginPath();
      loop.forEach((f, i) => (i === 0 ? ctx.moveTo(f.x, f.z) : ctx.lineTo(f.x, f.z)));
      ctx.closePath();
    };
    ctx.lineJoin = 'round';
    // 外框（深色）→ 路面 → 中線
    ctx.strokeStyle = COLORS.highwayEdge;
    ctx.fillStyle = COLORS.highwayEdge;
    ctx.lineWidth = hw.halfWidth * 2 + 3;
    trace();
    ctx.stroke();
    for (const quad of ramps) {
      ctx.beginPath();
      quad.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.z) : ctx.lineTo(p.x, p.z)));
      ctx.closePath();
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    ctx.fillStyle = COLORS.highway;
    for (const quad of ramps) {
      ctx.beginPath();
      quad.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.z) : ctx.lineTo(p.x, p.z)));
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = COLORS.highway;
    ctx.lineWidth = hw.halfWidth * 2;
    trace();
    ctx.stroke();
    ctx.strokeStyle = COLORS.highwayLine;
    ctx.lineWidth = 0.8;
    trace();
    ctx.stroke();
  }
}

/**
 * GPS：沿著棋盤式道路，從玩家到目標畫一條最多轉兩次彎的路線。
 * 玩家在南北向的路上就先沿著這條路走，在東西向的路上就先往東西走。
 */
export function planRoute(layout, fromX, fromZ, toX, toZ) {
  const { roadX, roadZ } = layout;
  const nearest = (list, value) => list.reduce((best, v, i) => (Math.abs(v - value) < Math.abs(list[best] - value) ? i : best), 0);
  const ni = nearest(roadX, fromX);
  const nj = nearest(roadZ, fromZ);
  const ti = nearest(roadX, toX);
  const tj = nearest(roadZ, toZ);
  const onNorthSouth = Math.abs(fromX - roadX[ni]) <= Math.abs(fromZ - roadZ[nj]);
  const targetNorthSouth = Math.abs(toX - roadX[ti]) <= Math.abs(toZ - roadZ[tj]);
  // 要換到另一條平行的路時，從哪一條橫向的路切過去最近（不繞過頭）
  const cross = (list, a, b) =>
    list.reduce((best, v, k) => {
      const cost = Math.abs(a - v) + Math.abs(v - b);
      const bestCost = Math.abs(a - list[best]) + Math.abs(list[best] - b);
      return cost < bestCost - 0.01 || (Math.abs(cost - bestCost) <= 0.01 && Math.abs(v - b) < Math.abs(list[best] - b)) ? k : best;
    }, 0);

  const points = [[fromX, fromZ]];
  points.push(onNorthSouth ? [roadX[ni], fromZ] : [fromX, roadZ[nj]]);
  if (targetNorthSouth) {
    // 目標在南北向的路 ti 旁邊
    if (onNorthSouth && ni !== ti) {
      const k = cross(roadZ, fromZ, toZ);
      points.push([roadX[ni], roadZ[k]], [roadX[ti], roadZ[k]]);
    } else if (!onNorthSouth) {
      points.push([roadX[ti], roadZ[nj]]);
    }
    points.push([roadX[ti], toZ]);
  } else {
    // 目標在東西向的路 tj 旁邊
    if (onNorthSouth) {
      points.push([roadX[ni], roadZ[tj]]);
    } else if (nj !== tj) {
      const k = cross(roadX, fromX, toX);
      points.push([roadX[k], roadZ[nj]], [roadX[k], roadZ[tj]]);
    }
    points.push([toX, roadZ[tj]]);
  }
  points.push([toX, toZ]);

  // 去掉重複的點和走回頭的點
  const clean = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const [x, z] = points[i];
    const [lx, lz] = clean[clean.length - 1];
    if (Math.abs(x - lx) + Math.abs(z - lz) > 0.5) clean.push(points[i]);
  }
  return clean;
}

/** 路線總長（公尺） */
export function routeLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  return total;
}
