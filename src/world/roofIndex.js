/**
 * [屋頂] 建築的屋頂地板：碰撞世界裡的建築只有「外牆」（一面牆一個方塊），屋頂中間是空的，
 * 從上面掉下來（跳傘、從更高的屋頂跳下來）會穿過屋頂掉進建築裡面。
 * 這裡用真正的屋頂形狀（多邊形，中庭的洞還是洞）回答：
 * - topAt：這一點不高於 maxTop 的最高屋頂（可以站上去）
 * - solidAt：這一點、這個高度範圍是不是在建築裡面（降落傘不能從側面飛進去）
 *
 * 資料全部放在 TypedArray 裡：北台灣的格子由背景執行緒（regionWorker.js）先算好，直接傳過來用。
 */
const CELL = 24; // 索引的格子大小（公尺）

/** roofs：[{ rings: [外框, 洞…]（[x, z, x, z, …]）, base 底部高度, top 屋頂高度 }] → 可以傳給 RoofIndex 的資料；沒有建築就回傳 null */
export function buildRoofData(roofs) {
  const list = roofs.filter((r) => r.rings[0]?.length >= 6);
  const count = list.length;
  if (!count) return null;
  const box = new Float32Array(count * 4);
  const base = new Float32Array(count);
  const top = new Float32Array(count);
  const roofStart = new Uint32Array(count + 1); // 每個屋頂用到哪幾圈
  const ringStart = [0]; // 每一圈從第幾個點開始
  const points = [];
  let x0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let z1 = -Infinity;
  for (let k = 0; k < count; k++) {
    const r = list[k];
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (const ring of r.rings) {
      for (let i = 0; i < ring.length; i += 2) {
        points.push(ring[i], ring[i + 1]);
        minX = Math.min(minX, ring[i]);
        maxX = Math.max(maxX, ring[i]);
        minZ = Math.min(minZ, ring[i + 1]);
        maxZ = Math.max(maxZ, ring[i + 1]);
      }
      ringStart.push(points.length / 2);
    }
    roofStart[k + 1] = ringStart.length - 1;
    box.set([minX, minZ, maxX, maxZ], k * 4);
    base[k] = r.base;
    top[k] = r.top;
    x0 = Math.min(x0, minX);
    z0 = Math.min(z0, minZ);
    x1 = Math.max(x1, maxX);
    z1 = Math.max(z1, maxZ);
  }
  const cols = Math.floor((x1 - x0) / CELL) + 1;
  const rows = Math.floor((z1 - z0) / CELL) + 1;
  const cells = Array.from({ length: cols * rows }, () => null);
  let total = 0;
  for (let k = 0; k < count; k++) {
    const cx1 = Math.floor((box[k * 4 + 2] - x0) / CELL);
    const cz1 = Math.floor((box[k * 4 + 3] - z0) / CELL);
    for (let cz = Math.floor((box[k * 4 + 1] - z0) / CELL); cz <= cz1; cz++) {
      for (let cx = Math.floor((box[k * 4] - x0) / CELL); cx <= cx1; cx++) {
        (cells[cz * cols + cx] ??= []).push(k);
        total++;
      }
    }
  }
  const cellStart = new Uint32Array(cols * rows + 1);
  const cellRoofs = new Uint32Array(total);
  let n = 0;
  for (let c = 0; c < cells.length; c++) {
    if (cells[c]) for (const k of cells[c]) cellRoofs[n++] = k;
    cellStart[c + 1] = n;
  }
  return { x0, z0, x1, z1, cols, rows, box, base, top, roofStart, ringStart: new Uint32Array(ringStart), points: new Float32Array(points), cellStart, cellRoofs };
}

/** 傳給主執行緒時要一起轉移的記憶體 */
export function roofBuffers(data) {
  return data ? Object.values(data).filter((v) => ArrayBuffer.isView(v)).map((v) => v.buffer) : [];
}

export class RoofIndex {
  /** (ox, oz)：資料的原點在世界的哪裡（北台灣的格子用格子自己的座標） */
  constructor(data, ox = 0, oz = 0) {
    this.d = data;
    this.ox = ox;
    this.oz = oz;
  }

  /** 這一點不高於 maxTop 的最高屋頂；沒有就回傳 -Infinity */
  topAt(x, z, maxTop) {
    const d = this.d;
    x -= this.ox;
    z -= this.oz;
    if (!(x >= d.x0 && x <= d.x1 && z >= d.z0 && z <= d.z1)) return -Infinity;
    const c = Math.floor((z - d.z0) / CELL) * d.cols + Math.floor((x - d.x0) / CELL);
    let best = -Infinity;
    for (let i = d.cellStart[c]; i < d.cellStart[c + 1]; i++) {
      const k = d.cellRoofs[i];
      // 先比高度：在地面上走路、開車時，屋頂都太高，不用算形狀（很快）
      if (d.top[k] > maxTop || d.top[k] <= best) continue;
      if (this._inside(k, x, z)) best = d.top[k];
    }
    return best;
  }

  /** 這一點、高度 low～high 之間，是不是在某棟建築裡面 */
  solidAt(x, z, low, high) {
    const d = this.d;
    x -= this.ox;
    z -= this.oz;
    if (!(x >= d.x0 && x <= d.x1 && z >= d.z0 && z <= d.z1)) return false;
    const c = Math.floor((z - d.z0) / CELL) * d.cols + Math.floor((x - d.x0) / CELL);
    for (let i = d.cellStart[c]; i < d.cellStart[c + 1]; i++) {
      const k = d.cellRoofs[i];
      if (d.top[k] > low && d.base[k] < high && this._inside(k, x, z)) return true;
    }
    return false;
  }

  /** 在第 k 個屋頂的形狀裡面（所有圈一起算奇偶，中庭的洞自然就是外面） */
  _inside(k, x, z) {
    const d = this.d;
    const b = k * 4;
    if (x < d.box[b] || z < d.box[b + 1] || x > d.box[b + 2] || z > d.box[b + 3]) return false;
    const p = d.points;
    let inside = false;
    for (let r = d.roofStart[k]; r < d.roofStart[k + 1]; r++) {
      const start = d.ringStart[r];
      const end = d.ringStart[r + 1];
      for (let i = start, j = end - 1; i < end; j = i++) {
        const az = p[i * 2 + 1];
        const bz = p[j * 2 + 1];
        if (az > z !== bz > z && x < ((p[j * 2] - p[i * 2]) * (z - az)) / (bz - az) + p[i * 2]) inside = !inside;
      }
    }
    return inside;
  }
}
