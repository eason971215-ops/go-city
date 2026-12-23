import { distanceToObb } from './obb.js';

const _rayBoxes = [];
const _range = { min: 0, max: 0 };

/** 射線在某一個軸上與方塊重疊的範圍；完全沒有重疊就回傳 false */
function clipAxis(origin, direction, min, max) {
  if (Math.abs(direction) < 1e-12) return origin >= min && origin <= max;
  let t1 = (min - origin) / direction;
  let t2 = (max - origin) / direction;
  if (t1 > t2) {
    const swap = t1;
    t1 = t2;
    t2 = swap;
  }
  if (t1 > _range.min) _range.min = t1;
  if (t2 < _range.max) _range.max = t2;
  return _range.min <= _range.max;
}

/** 射線與有旋轉角度的方塊：先把射線轉到方塊自己的座標，再用一樣的方法算 */
function rayObbDistance(ox, oy, oz, dx, dy, dz, box, maxDistance) {
  const o = box.obb;
  const rx = ox - o.position.x;
  const rz = oz - o.position.z;
  const lx = rx * o.fx + rz * o.fz;
  const lz = rx * o.rx + rz * o.rz;
  const ldx = dx * o.fx + dz * o.fz;
  const ldz = dx * o.rx + dz * o.rz;
  const hl = o.halfLength;
  const hw = o.halfWidth;
  if (lx > -hl && lx < hl && oy > box.minY && oy < box.maxY && lz > -hw && lz < hw) return Infinity;
  _range.min = 0;
  _range.max = maxDistance;
  if (!clipAxis(lx, ldx, -hl, hl)) return Infinity;
  if (!clipAxis(oy, dy, box.minY, box.maxY)) return Infinity;
  if (!clipAxis(lz, ldz, -hw, hw)) return Infinity;
  return _range.min;
}

function rayBoxDistance(ox, oy, oz, dx, dy, dz, box, maxDistance) {
  if (box.obb) return rayObbDistance(ox, oy, oz, dx, dy, dz, box, maxDistance);
  // 起點本來就在方塊裡面時忽略它，鏡頭才不會因此縮到角色身上
  if (ox > box.minX && ox < box.maxX && oy > box.minY && oy < box.maxY && oz > box.minZ && oz < box.maxZ) {
    return Infinity;
  }
  _range.min = 0;
  _range.max = maxDistance;
  if (!clipAxis(ox, dx, box.minX, box.maxX)) return Infinity;
  if (!clipAxis(oy, dy, box.minY, box.maxY)) return Infinity;
  if (!clipAxis(oz, dz, box.minZ, box.maxZ)) return Infinity;
  return _range.min;
}

/**
 * 碰撞世界：記錄所有「不能穿過」的方塊（建築、路燈、樹幹、人行道…）。
 *
 * 使用空間格網（spatial hash）：查詢時只檢查角色附近的格子，
 * 就算城市有上千個碰撞體，每格畫面也只需要檢查少數幾個。
 */
export class CollisionWorld {
  constructor(cellSize = 16) {
    this.cellSize = cellSize;
    this.cells = new Map();
    this.boxes = [];
    this.surfaces = []; // 可以站上去的曲面（例如高架道路、匝道、屋頂）
    this.solids = []; // 不是方塊的實心東西（建築裡面）：降落傘不能飛進去
    this._queryStamp = 0;
  }

  /**
   * 加入一個「可以站上去、但不是方塊」的路面（例如彎曲的高架橋、斜坡匝道）。
   * fn(x, z, maxTop) 要回傳該點不高於 maxTop 的最高路面高度；沒有就回傳 -Infinity。
   */
  addSurface(fn) {
    this.surfaces.push(fn);
  }

  /** [屋頂] 加入一種「不是方塊的實心東西」：fn(x, z, low, high) 回傳這一點、這個高度範圍是不是在裡面 */
  addSolid(fn) {
    this.solids.push(fn);
  }

  /** 這一點、高度 low～high 之間，是不是在牆或建築裡面 */
  solidAt(x, z, low, high) {
    for (const fn of this.solids) if (fn(x, z, low, high)) return true;
    this.query(x, z, x, z, _rayBoxes);
    for (const box of _rayBoxes) {
      if (box.maxY > low && box.minY < high && (!box.obb || distanceToObb(box.obb, x, z) <= 0)) return true;
    }
    return false;
  }

  /** 所有曲面在 (x, z) 不高於 maxTop 的最高路面；沒有就回傳 -Infinity */
  surfaceTop(x, z, maxTop) {
    let top = -Infinity;
    for (const fn of this.surfaces) {
      const h = fn(x, z, maxTop);
      if (h > top) top = h;
    }
    return top;
  }

  _key(ix, iz) {
    return (ix + 32768) * 65536 + (iz + 32768);
  }

  /** 加入一個與座標軸對齊的方塊（AABB） */
  addBox(minX, minY, minZ, maxX, maxY, maxZ, tag = 'solid') {
    return this._insert({ minX, minY, minZ, maxX, maxY, maxZ, tag, obb: null, _stamp: 0 });
  }

  /**
   * 加入一個有旋轉角度的方塊（從上往下看是斜的長方形，例如真實地圖上斜的建築外牆）。
   * (cx, cz) 中心、halfLength 沿著 angle 方向的半長、halfWidth 垂直方向的半寬。
   * minX…maxZ 是把它包起來的正方塊，用來快速篩選；真正的形狀在 obb（格式和車子一樣，見 obb.js）。
   */
  addOrientedBox(cx, cz, halfLength, halfWidth, angle, minY, maxY, tag = 'solid') {
    const fx = Math.cos(angle);
    const fz = Math.sin(angle);
    const ex = Math.abs(fx) * halfLength + Math.abs(fz) * halfWidth;
    const ez = Math.abs(fz) * halfLength + Math.abs(fx) * halfWidth;
    const obb = { position: { x: cx, z: cz }, halfLength, halfWidth, fx, fz, rx: -fz, rz: fx };
    return this._insert({ minX: cx - ex, minY, minZ: cz - ez, maxX: cx + ex, maxY, maxZ: cz + ez, tag, obb, _stamp: 0 });
  }

  _insert(box) {
    const { minX, minZ, maxX, maxZ } = box;
    this.boxes.push(box);
    const size = this.cellSize;
    for (let ix = Math.floor(minX / size); ix <= Math.floor(maxX / size); ix++) {
      for (let iz = Math.floor(minZ / size); iz <= Math.floor(maxZ / size); iz++) {
        const key = this._key(ix, iz);
        let cell = this.cells.get(key);
        if (!cell) {
          cell = [];
          this.cells.set(key, cell);
        }
        cell.push(box);
      }
    }
    return box;
  }

  /** [北台灣] 拿掉一批方塊（地圖格子走遠了卸載時） */
  removeBoxes(list) {
    if (!list || list.length === 0) return;
    const gone = new Set(list);
    const size = this.cellSize;
    for (const box of list) {
      for (let ix = Math.floor(box.minX / size); ix <= Math.floor(box.maxX / size); ix++) {
        for (let iz = Math.floor(box.minZ / size); iz <= Math.floor(box.maxZ / size); iz++) {
          const key = this._key(ix, iz);
          const cell = this.cells.get(key);
          if (!cell) continue;
          let w = 0;
          for (let r = 0; r < cell.length; r++) if (!gone.has(cell[r])) cell[w++] = cell[r];
          cell.length = w;
          if (w === 0) this.cells.delete(key);
        }
      }
    }
    let w = 0;
    for (let r = 0; r < this.boxes.length; r++) if (!gone.has(this.boxes[r])) this.boxes[w++] = this.boxes[r];
    this.boxes.length = w;
  }

  /** 找出與指定水平範圍重疊的所有方塊（結果放進 out 陣列，避免每格畫面產生垃圾） */
  query(minX, minZ, maxX, maxZ, out = []) {
    out.length = 0;
    const stamp = ++this._queryStamp;
    const size = this.cellSize;
    for (let ix = Math.floor(minX / size); ix <= Math.floor(maxX / size); ix++) {
      for (let iz = Math.floor(minZ / size); iz <= Math.floor(maxZ / size); iz++) {
        const cell = this.cells.get(this._key(ix, iz));
        if (!cell) continue;
        for (const box of cell) {
          if (box._stamp === stamp) continue; // 同一個方塊可能橫跨好幾格，只算一次
          box._stamp = stamp;
          if (box.maxX < minX || box.minX > maxX || box.maxZ < minZ || box.minZ > maxZ) continue;
          out.push(box);
        }
      }
    }
    return out;
  }

  /**
   * 射線檢測：從起點沿著方向（需為單位向量）最遠 maxDistance 公尺，
   * 回傳最先碰到方塊的距離；什麼都沒碰到就回傳 maxDistance。
   * 鏡頭用它來避免穿進建築物。ignoreTags 可以略過某些種類（例如細細的路燈桿）。
   */
  raycast(ox, oy, oz, dx, dy, dz, maxDistance, ignoreTags = null) {
    // [北台灣] 沿著射線一格一格走（2D DDA），只檢查射線經過的格子；最近的命中點比下一格還近就停。
    // 結果和以前「把整個範圍的方塊都找出來」一樣，但很長的射線（例如從新北看回信義區）快很多
    const size = this.cellSize;
    const stamp = ++this._queryStamp;
    let nearest = maxDistance;
    let ix = Math.floor(ox / size);
    let iz = Math.floor(oz / size);
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    let tMaxX = stepX > 0 ? ((ix + 1) * size - ox) / dx : stepX < 0 ? (ix * size - ox) / dx : Infinity;
    let tMaxZ = stepZ > 0 ? ((iz + 1) * size - oz) / dz : stepZ < 0 ? (iz * size - oz) / dz : Infinity;
    const tDeltaX = stepX !== 0 ? size / Math.abs(dx) : Infinity;
    const tDeltaZ = stepZ !== 0 ? size / Math.abs(dz) : Infinity;
    for (;;) {
      const cell = this.cells.get(this._key(ix, iz));
      if (cell) {
        for (const box of cell) {
          if (box._stamp === stamp) continue;
          box._stamp = stamp;
          if (ignoreTags && ignoreTags.has(box.tag)) continue;
          const distance = rayBoxDistance(ox, oy, oz, dx, dy, dz, box, nearest);
          if (distance < nearest) nearest = distance;
        }
      }
      const next = Math.min(tMaxX, tMaxZ);
      if (next >= nearest) break;
      if (tMaxX < tMaxZ) {
        ix += stepX;
        tMaxX += tDeltaX;
      } else {
        iz += stepZ;
        tMaxZ += tDeltaZ;
      }
    }
    return nearest;
  }

  /**
   * 某一點「可以站上去的最高表面」：例如人行道頂面。
   * 只考慮頂面不高於 maxTop 的方塊（太高的是牆，不是地板）；都沒有就回傳 base（地形高度）。
   */
  topAt(x, z, maxTop, base) {
    this.query(x, z, x, z, _rayBoxes);
    let top = base;
    if (this.surfaces.length > 0) {
      const surface = this.surfaceTop(x, z, maxTop);
      if (surface > top) top = surface;
    }
    for (const box of _rayBoxes) {
      if (box.maxY > top && box.maxY <= maxTop && (!box.obb || distanceToObb(box.obb, x, z) <= 0)) top = box.maxY;
    }
    return top;
  }
}
