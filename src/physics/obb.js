import { clamp } from '../utils/math.js';

/**
 * 「有旋轉的長方形」碰撞工具（OBB：Oriented Bounding Box），從正上方看的 2D 計算。
 *
 * 車子就是用這種長方形表示。物件需要有：
 *   position（x、z）、halfLength（半長）、halfWidth（半寬）、
 *   fx、fz（車頭方向的單位向量）、rx、rz（右側方向的單位向量）
 *
 * 碰撞結果 hit：nx、nz 推開方向（單位向量）、depth 重疊深度、px、pz 接觸點
 */

const _cornersA = new Float64Array(8);
const _cornersB = new Float64Array(8);
const _sharedHit = { nx: 0, nz: 0, depth: 0, px: 0, pz: 0 };

function obbCorners(o, out) {
  const x = o.position.x;
  const z = o.position.z;
  const fx = o.fx * o.halfLength;
  const fz = o.fz * o.halfLength;
  const rx = o.rx * o.halfWidth;
  const rz = o.rz * o.halfWidth;
  out[0] = x + fx + rx;
  out[1] = z + fz + rz;
  out[2] = x + fx - rx;
  out[3] = z + fz - rz;
  out[4] = x - fx - rx;
  out[5] = z - fz - rz;
  out[6] = x - fx + rx;
  out[7] = z - fz + rz;
}

function boxCorners(box, out) {
  out[0] = box.minX;
  out[1] = box.minZ;
  out[2] = box.maxX;
  out[3] = box.minZ;
  out[4] = box.maxX;
  out[5] = box.maxZ;
  out[6] = box.minX;
  out[7] = box.maxZ;
}

/**
 * 接觸點：在 (nx, nz) 方向上最突出的角。
 * 好幾個角一樣突出時（兩個面平行貼在一起）取它們的中點，撞擊時車子才不會莫名其妙打轉。
 */
function supportPoint(corners, nx, nz, hit) {
  let best = -Infinity;
  for (let i = 0; i < 8; i += 2) best = Math.max(best, corners[i] * nx + corners[i + 1] * nz);
  let sx = 0;
  let sz = 0;
  let count = 0;
  for (let i = 0; i < 8; i += 2) {
    if (corners[i] * nx + corners[i + 1] * nz >= best - 0.03) {
      sx += corners[i];
      sz += corners[i + 1];
      count++;
    }
  }
  hit.px = sx / count;
  hit.pz = sz / count;
}

/** 車子（OBB）與方塊（AABB）的碰撞；沒撞到回傳 null，推開方向從方塊指向車子 */
export function obbVsAabb(o, box, hit = _sharedHit) {
  const ex = (box.maxX - box.minX) * 0.5;
  const ez = (box.maxZ - box.minZ) * 0.5;
  const dx = o.position.x - (box.minX + box.maxX) * 0.5;
  const dz = o.position.z - (box.minZ + box.maxZ) * 0.5;
  const { halfLength: hl, halfWidth: hw, fx, fz, rx, rz } = o;

  // 分離軸定理：四個方向上的投影只要有一個沒重疊，就代表沒有碰撞
  const overlapX = hl * Math.abs(fx) + hw * Math.abs(rx) + ex - Math.abs(dx);
  if (overlapX <= 0) return null;
  const overlapZ = hl * Math.abs(fz) + hw * Math.abs(rz) + ez - Math.abs(dz);
  if (overlapZ <= 0) return null;
  const distF = dx * fx + dz * fz;
  const overlapF = hl + ex * Math.abs(fx) + ez * Math.abs(fz) - Math.abs(distF);
  if (overlapF <= 0) return null;
  const distR = dx * rx + dz * rz;
  const overlapR = hw + ex * Math.abs(rx) + ez * Math.abs(rz) - Math.abs(distR);
  if (overlapR <= 0) return null;

  // 從重疊最少的方向推開
  let depth = overlapX;
  let nx = dx >= 0 ? 1 : -1;
  let nz = 0;
  let boxFace = true;
  if (overlapZ < depth) {
    depth = overlapZ;
    nx = 0;
    nz = dz >= 0 ? 1 : -1;
  }
  if (overlapF < depth) {
    const sign = distF >= 0 ? 1 : -1;
    depth = overlapF;
    nx = fx * sign;
    nz = fz * sign;
    boxFace = false;
  }
  if (overlapR < depth) {
    const sign = distR >= 0 ? 1 : -1;
    depth = overlapR;
    nx = rx * sign;
    nz = rz * sign;
    boxFace = false;
  }

  hit.nx = nx;
  hit.nz = nz;
  hit.depth = depth;
  if (boxFace) {
    // 車子的角撞進方塊的面
    obbCorners(o, _cornersA);
    supportPoint(_cornersA, -nx, -nz, hit);
  } else {
    // 方塊的角撞進車子的面
    boxCorners(box, _cornersB);
    supportPoint(_cornersB, nx, nz, hit);
  }
  return hit;
}

/** 兩台車（OBB 對 OBB）的碰撞；推開方向從 b 指向 a */
export function obbVsObb(a, b, hit = _sharedHit) {
  const dx = a.position.x - b.position.x;
  const dz = a.position.z - b.position.z;
  let depth = Infinity;
  let nx = 0;
  let nz = 0;
  let faceOfB = false;

  // 四個檢查方向：a 的車頭、a 的側面、b 的車頭、b 的側面
  for (let i = 0; i < 4; i++) {
    const ax = i === 0 ? a.fx : i === 1 ? a.rx : i === 2 ? b.fx : b.rx;
    const az = i === 0 ? a.fz : i === 1 ? a.rz : i === 2 ? b.fz : b.rz;
    const ownedByB = i >= 2;
    const radiusA = a.halfLength * Math.abs(a.fx * ax + a.fz * az) + a.halfWidth * Math.abs(a.rx * ax + a.rz * az);
    const radiusB = b.halfLength * Math.abs(b.fx * ax + b.fz * az) + b.halfWidth * Math.abs(b.rx * ax + b.rz * az);
    const distance = dx * ax + dz * az;
    const overlap = radiusA + radiusB - Math.abs(distance);
    if (overlap <= 0) return null;
    if (overlap < depth) {
      const sign = distance >= 0 ? 1 : -1;
      depth = overlap;
      nx = ax * sign;
      nz = az * sign;
      faceOfB = ownedByB;
    }
  }

  hit.nx = nx;
  hit.nz = nz;
  hit.depth = depth;
  if (faceOfB) {
    obbCorners(a, _cornersA);
    supportPoint(_cornersA, -nx, -nz, hit);
  } else {
    obbCorners(b, _cornersB);
    supportPoint(_cornersB, nx, nz, hit);
  }
  return hit;
}

/** 圓形（角色）與 OBB 的碰撞；推開方向從車子指向圓心 */
export function circleVsObb(o, x, z, radius, hit = _sharedHit) {
  const dx = x - o.position.x;
  const dz = z - o.position.z;
  const along = dx * o.fx + dz * o.fz;
  const side = dx * o.rx + dz * o.rz;
  const offAlong = along - clamp(along, -o.halfLength, o.halfLength);
  const offSide = side - clamp(side, -o.halfWidth, o.halfWidth);
  const distanceSq = offAlong * offAlong + offSide * offSide;
  if (distanceSq >= radius * radius) return null;

  let nAlong;
  let nSide;
  if (distanceSq > 1e-10) {
    const distance = Math.sqrt(distanceSq);
    nAlong = offAlong / distance;
    nSide = offSide / distance;
    hit.depth = radius - distance;
  } else {
    // 圓心在車子裡面：從最近的一面推出去
    const toEnd = o.halfLength - Math.abs(along);
    const toSide = o.halfWidth - Math.abs(side);
    if (toEnd < toSide) {
      nAlong = along >= 0 ? 1 : -1;
      nSide = 0;
      hit.depth = toEnd + radius;
    } else {
      nAlong = 0;
      nSide = side >= 0 ? 1 : -1;
      hit.depth = toSide + radius;
    }
  }
  hit.nx = nAlong * o.fx + nSide * o.rx;
  hit.nz = nAlong * o.fz + nSide * o.rz;
  hit.px = x - hit.nx * radius;
  hit.pz = z - hit.nz * radius;
  return hit;
}

/** 一個點到 OBB 邊緣的距離（點在裡面時為 0） */
export function distanceToObb(o, x, z) {
  const dx = x - o.position.x;
  const dz = z - o.position.z;
  const along = dx * o.fx + dz * o.fz;
  const side = dx * o.rx + dz * o.rz;
  return Math.hypot(along - clamp(along, -o.halfLength, o.halfLength), side - clamp(side, -o.halfWidth, o.halfWidth));
}
