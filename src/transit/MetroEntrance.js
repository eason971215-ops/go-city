import { BoxGeometry, CanvasTexture, DoubleSide, Group, InstancedMesh, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, PlaneGeometry, SRGBColorSpace } from 'three';
import { stationLines } from './MetroLines.js';

/**
 * [捷運出入口] 路上的捷運出入口（2026-12-22 重新設計，參考台北捷運常見的地面出入口，名稱、標誌都是 GO CITY 原創的）。
 *
 * 外觀：
 * - 墊高的石材基座，前面三階台階（台北的捷運出入口都會墊高，防止下大雨時淹進車站）。
 * - 兩邊、後面是石材矮牆，上面是深灰色鋼骨框的玻璃罩，平的屋頂往前伸出一點遮雨，屋頂下有燈。
 * - 入口上方是白色燈箱招牌：線的顏色、GO 捷運的標誌、站名、幾號出口（晚上會亮）。
 * - 裡面真的往地下走：左邊是樓梯（每一階有黃色止滑條），右邊是往下的電扶梯（兩邊有扶手），
 *   樓梯走到底是亮著燈的地下通道。
 *
 * 怎麼做出「地上的洞」：地面（地形、人行道）沒有挖洞，所以先畫地下的樓梯井（renderOrder -10），
 * 再在洞口畫一片「只寫深度、不畫顏色」的蓋子（renderOrder -9）；之後才畫的地面在洞口會被蓋子擋掉，
 * 所以從上面看得到往下的樓梯。
 *
 * 局部座標：u 沿著入口的寬度、v 往前（往馬路，人從這邊走進來）為正、y 從出入口的地面算起。
 */

const P = 0.45; // 基座（平台）高度：三階台階
const HOLE_U = 1.5; // 洞口半寬
const HOLE_FRONT = -0.75; // 洞口前緣（平台後面）
const HOLE_BACK = -5.0; // 洞口後緣（再往後是蓋起來的部分）
const BACK = -7.2; // 出入口最後面
const WALL_U = 1.8; // 矮牆中心
const WALL_W = 0.6; // 矮牆厚度
const PARAPET = 1.4; // 矮牆頂（從地面算）
const ROOF = 3.35; // 屋頂底
const RUN = 0.3; // 樓梯一階的深度
const RISE = 0.18; // 一階的高度
const STEPS = 23;
const PIT_BOTTOM = P - RISE * STEPS; // 樓梯底
const PIT_END = -9.4; // 地下通道最後面

export function buildMetroEntrances(list, scene, collision) {
  const box = new BoxGeometry(1, 1, 1);
  const mat = (color, extra = {}) => new MeshStandardMaterial({ color, roughness: 0.75, ...extra });
  const n = list.length;
  const specs = {
    // 地面上
    stone: [mat('#8e9094', { roughness: 0.85 }), 14],
    stoneTop: [mat('#a7a9ac', { roughness: 0.8 }), 6],
    steel: [mat('#3b4149', { metalness: 0.55, roughness: 0.4 }), 16],
    roof: [mat('#d5d9de', { metalness: 0.2, roughness: 0.5 }), 2],
    lamp: [new MeshBasicMaterial({ color: '#fff3d6', toneMapped: false }), 2],
    glass: [new MeshStandardMaterial({ color: '#b5cfdc', metalness: 0.25, roughness: 0.08, transparent: true, opacity: 0.32, depthWrite: false }), 4],
    // 地下（先畫）
    pitWall: [mat('#d9d4c6', { roughness: 0.6 }), 7],
    stair: [mat('#9b9a94', { roughness: 0.85 }), STEPS + 3],
    nosing: [mat('#e9b931', { roughness: 0.6 }), STEPS],
    escalator: [mat('#535961', { metalness: 0.5, roughness: 0.45 }), 4 + 26],
    rail: [mat('#16181b', { roughness: 0.4 }), 2],
    pitLamp: [new MeshBasicMaterial({ color: '#fff6e2', toneMapped: false }), 4],
    // 洞口的蓋子：只寫深度
    cover: [new MeshBasicMaterial({ colorWrite: false }), 1],
  };
  const pitKinds = new Set(['pitWall', 'stair', 'nosing', 'escalator', 'rail', 'pitLamp']);
  const meshes = {};
  const count = {};
  for (const [kind, [material, per]] of Object.entries(specs)) {
    const mesh = new InstancedMesh(box, material, n * per);
    mesh.frustumCulled = false;
    mesh.renderOrder = kind === 'cover' ? -9 : pitKinds.has(kind) ? -10 : kind === 'glass' ? 2 : 0;
    mesh.castShadow = kind === 'stone' || kind === 'steel' || kind === 'roof';
    mesh.receiveShadow = !pitKinds.has(kind) && kind !== 'glass' && kind !== 'cover' && kind !== 'lamp';
    meshes[kind] = mesh;
    count[kind] = 0;
  }
  const o = new Object3D();
  o.rotation.order = 'YXZ';
  const group = new Group();
  group.name = 'MetroEntrances';
  const signs = new Map();

  for (const door of list) {
    const { ax: x, az: z, y: y0, nx, nz } = door;
    const tx = -nz;
    const tz = nx;
    const yaw = Math.atan2(nx, nz);
    /** 方塊：u0..u1、v0..v1、y0..y1（局部座標）；pitch 是往下斜的角度（電扶梯） */
    const put = (kind, u0, u1, v0, v1, b, t, pitch = 0) => {
      const u = (u0 + u1) / 2;
      const v = (v0 + v1) / 2;
      o.position.set(x + tx * u + nx * v, y0 + (b + t) / 2, z + tz * u + nz * v);
      o.rotation.set(pitch, yaw, 0);
      o.scale.set(Math.abs(u1 - u0), Math.abs(t - b), Math.abs(v1 - v0));
      o.updateMatrix();
      meshes[kind].setMatrixAt(count[kind]++, o.matrix);
    };
    const solid = (u0, u1, v0, v1, b, t) => {
      // 碰撞：沿著 v 方向的斜方塊
      const u = (u0 + u1) / 2;
      const v = (v0 + v1) / 2;
      collision?.addOrientedBox(x + tx * u + nx * v, z + tz * u + nz * v, Math.abs(v1 - v0) / 2, Math.abs(u1 - u0) / 2, Math.atan2(nz, nx), y0 + b, y0 + t);
    };

    // ---- 基座、台階 ----
    const outer = WALL_U + WALL_W / 2;
    put('stone', -outer, outer, 1.1, 1.4, -0.8, 0.15);
    put('stone', -outer, outer, 0.8, 1.1, -0.8, 0.3);
    put('stone', -outer, outer, HOLE_FRONT, 0.8, -0.8, P);
    put('stoneTop', -outer, outer, 1.1, 1.4, 0.15, 0.17);
    put('stoneTop', -outer, outer, 0.8, 1.1, 0.3, 0.32);
    put('stoneTop', -outer, outer, HOLE_FRONT, 0.8, P, P + 0.02);
    solid(-outer, outer, 1.1, 1.4, -0.8, 0.15);
    solid(-outer, outer, 0.8, 1.1, -0.8, 0.3);
    solid(-outer, outer, HOLE_FRONT, 0.8, -0.8, P);
    // 兩邊、後面的矮牆（石材），後面蓋起來的地方
    for (const s of [-1, 1]) {
      put('stone', s * (WALL_U - WALL_W / 2), s * outer, BACK, HOLE_FRONT, -0.8, PARAPET);
      put('stoneTop', s * (WALL_U - WALL_W / 2 - 0.03), s * (outer + 0.03), BACK - 0.03, HOLE_FRONT, PARAPET, PARAPET + 0.05);
      solid(s * (WALL_U - WALL_W / 2), s * outer, BACK, HOLE_FRONT, -0.8, PARAPET);
    }
    put('stone', -outer, outer, BACK, BACK + 0.3, -0.8, PARAPET);
    put('stone', -HOLE_U, HOLE_U, BACK + 0.3, HOLE_BACK, P - 0.3, P);
    solid(-outer, outer, BACK, BACK + 0.3, -0.8, PARAPET);
    // 洞口的護欄（看不到，擋住不讓人走進洞裡；按 E 就進站）
    solid(-HOLE_U, HOLE_U, BACK + 0.3, HOLE_FRONT - 0.05, -0.8, P + 1.2);

    // ---- 鋼骨玻璃罩、屋頂 ----
    for (const s of [-1, 1]) {
      for (const v of [0.6, (BACK + 0.6) / 2, BACK + 0.15]) put('steel', s * WALL_U - 0.06, s * WALL_U + 0.06, v - 0.06, v + 0.06, PARAPET, ROOF);
      put('steel', s * WALL_U - 0.05, s * WALL_U + 0.05, BACK + 0.15, 0.66, PARAPET + 0.02, PARAPET + 0.1); // 玻璃下緣的框
      put('glass', s * WALL_U - 0.02, s * WALL_U + 0.02, BACK + 0.15, 0.6, PARAPET + 0.1, ROOF);
      put('steel', s * outer - 0.06, s * outer + 0.06, BACK - 0.2, 1.0, ROOF - 0.02, ROOF + 0.22); // 屋頂兩側的邊樑
    }
    put('glass', -WALL_U, WALL_U, BACK + 0.13, BACK + 0.17, PARAPET + 0.05, ROOF);
    put('steel', -WALL_U, WALL_U, BACK + 0.1, BACK + 0.2, PARAPET + 0.02, PARAPET + 0.1);
    put('steel', -outer - 0.25, outer + 0.25, BACK - 0.2, 1.0, ROOF + 0.12, ROOF + 0.28); // 屋頂上面
    put('roof', -outer - 0.2, outer + 0.2, BACK - 0.15, 0.95, ROOF, ROOF + 0.12); // 屋頂底（淺色）
    put('roof', -outer, outer, 0.95, 1.05, ROOF - 0.62, ROOF + 0.28); // 招牌後面的板子
    for (const v of [-1.2, -4.4]) put('lamp', -0.9, 0.9, v - 0.08, v + 0.08, ROOF - 0.03, ROOF); // 屋頂下的燈
    put('steel', -outer, outer, 0.5, 0.66, ROOF - 0.25, ROOF); // 入口上方的橫樑

    // ---- 招牌（白色燈箱，兩面：前面給路上的人看、裡面也看得到） ----
    const station = door.mrt;
    const key = `${station.name}:${door.exit}`;
    if (!signs.has(key)) signs.set(key, signMaterial(station, door.exit));
    const sign = new Mesh(new PlaneGeometry(outer * 2 - 0.1, 0.58), signs.get(key));
    sign.position.set(x + nx * 1.06, y0 + ROOF - 0.31, z + nz * 1.06);
    sign.rotation.y = yaw;
    group.add(sign);

    // ---- 地下：樓梯井 ----
    const W = HOLE_U + 0.05;
    for (const s of [-1, 1]) put('pitWall', s * W - 0.05 * s, s * W + 0.1 * s, PIT_END, HOLE_FRONT + 0.05, PIT_BOTTOM - 0.6, P);
    put('pitWall', -W, W, HOLE_FRONT, HOLE_FRONT + 0.1, PIT_BOTTOM - 0.6, P); // 前面（平台下面）
    put('pitWall', -W, W, PIT_END - 0.1, PIT_END, PIT_BOTTOM - 0.6, P); // 通道最後面
    put('pitWall', -W, W, PIT_END, HOLE_BACK, P - 0.32, P - 0.3); // 蓋起來那段的天花板
    put('pitWall', -W, W, PIT_END, HOLE_FRONT, PIT_BOTTOM - 0.62, PIT_BOTTOM - 0.6); // 地板
    put('pitWall', -0.12, 0.12, PIT_END, HOLE_FRONT, PIT_BOTTOM - 0.6, P - 0.32); // 樓梯和電扶梯中間的隔牆
    // 天花板的燈、通道盡頭的亮光
    put('pitLamp', -1.1, 1.1, HOLE_BACK - 1.6, HOLE_BACK - 1.45, P - 0.34, P - 0.32);
    put('pitLamp', -1.1, 1.1, HOLE_BACK - 3.4, HOLE_BACK - 3.25, P - 0.34, P - 0.32);
    put('pitLamp', -W + 0.1, W - 0.1, PIT_END + 0.01, PIT_END + 0.03, PIT_BOTTOM + 0.3, PIT_BOTTOM + 2.0);
    // 左邊：樓梯（往後一階一階往下）
    for (let k = 0; k < STEPS; k++) {
      const front = HOLE_FRONT - k * RUN;
      const top = P - RISE * (k + 1);
      put('stair', -W + 0.1, -0.12, front - RUN, front, top - 0.5, top);
      put('nosing', -W + 0.1, -0.12, front - 0.06, front, top, top + 0.012);
    }
    put('stair', -W + 0.1, -0.12, PIT_END, HOLE_FRONT - STEPS * RUN, PIT_BOTTOM - 0.6, PIT_BOTTOM);
    put('stair', -W + 0.1, -0.12, HOLE_FRONT - 0.02, HOLE_FRONT + 0.1, P - 0.4, P); // 樓梯頂
    put('stair', 0.12, W - 0.1, PIT_END, HOLE_FRONT - STEPS * RUN, PIT_BOTTOM - 0.6, PIT_BOTTOM);
    // 右邊：往下的電扶梯（斜的）、兩邊的扶手
    const len = STEPS * RUN;
    const drop = STEPS * RISE;
    const slope = Math.hypot(len, drop);
    const pitch = Math.atan2(drop, len); // 前面（洞口）高、後面低
    const midV = HOLE_FRONT - len / 2;
    const midY = P - drop / 2;
    putSloped(put, 'escalator', 0.12, W - 0.1, midV, midY - 0.25, slope + 0.4, 0.5, pitch);
    for (let k = 0; k < 26; k++) {
      // 電扶梯的階梯紋路
      const t = (k + 0.5) / 26 - 0.5;
      putSloped(put, 'escalator', 0.2, W - 0.18, midV - t * len, midY + t * drop + 0.005, 0.06, 0.03, pitch);
    }
    for (const s of [0.2, W - 0.12]) {
      putSloped(put, 'escalator', s - 0.04, s + 0.04, midV, midY + 0.45, slope, 0.9, pitch); // 扶手下面的板子
      putSloped(put, 'rail', s - 0.06, s + 0.06, midV, midY + 0.95, slope + 0.3, 0.08, pitch); // 黑色扶手
    }
    // 洞口的蓋子（只寫深度）
    put('cover', -HOLE_U - 0.02, HOLE_U + 0.02, HOLE_BACK, HOLE_FRONT, P + 0.005, P + 0.01);
  }
  for (const [kind, mesh] of Object.entries(meshes)) {
    mesh.count = count[kind];
    mesh.instanceMatrix.needsUpdate = true;
    group.add(mesh);
  }
  scene.add(group);
  return group;
}

/** 斜的方塊：中心 (u, v, y)、沿著斜面的長度 length、厚度 thick */
function putSloped(put, kind, u0, u1, v, y, length, thick, pitch) {
  // put 用的是「上下左右前後的範圍」，斜的時候用中心和大小換算（旋轉在 put 裡面做）
  put(kind, u0, u1, v - length / 2, v + length / 2, y - thick / 2, y + thick / 2, pitch);
}

/** 白色燈箱招牌：左邊線的顏色和 GO 捷運的標誌，中間站名，右邊幾號出口 */
function signMaterial(station, exit) {
  const lines = stationLines(station).map((s) => s.line);
  const width = 1024;
  const height = 160;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const font = '"Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
  ctx.fillStyle = '#f7f8f9';
  ctx.fillRect(0, 0, width, height);
  // 下緣：每條線一段顏色
  const band = width / lines.length;
  lines.forEach((line, i) => {
    ctx.fillStyle = line.color;
    ctx.fillRect(i * band, height - 16, band, 16);
  });
  // 標誌：圓角方塊裡的「GO」
  const logo = 104;
  const lx = 26;
  const ly = (height - 16 - logo) / 2;
  ctx.fillStyle = lines[0]?.color ?? '#1f6fd1';
  roundRect(ctx, lx, ly, logo, logo, 22);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `900 50px ${font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('GO', lx + logo / 2, ly + logo / 2 - 6);
  ctx.font = `bold 20px ${font}`;
  ctx.fillText('METRO', lx + logo / 2, ly + logo - 18);
  // 站名
  ctx.textAlign = 'left';
  ctx.fillStyle = '#1d2228';
  ctx.font = `bold 64px ${font}`;
  ctx.fillText(`${station.name}站`, lx + logo + 28, 58, width - 420);
  ctx.fillStyle = '#5b6470';
  ctx.font = `28px ${font}`;
  ctx.fillText(`GO 捷運 ${lines.map((l) => l.name).join('・')}`, lx + logo + 30, 112, width - 420);
  // 出口編號
  const bx = width - 210;
  ctx.fillStyle = '#1d2228';
  roundRect(ctx, bx, 22, 180, height - 60, 16);
  ctx.fill();
  ctx.fillStyle = '#ffd64a';
  ctx.textAlign = 'center';
  ctx.font = `bold 30px ${font}`;
  ctx.fillText('出口', bx + 52, height / 2 - 8);
  ctx.font = `900 72px ${font}`;
  ctx.fillText(String(exit ?? 1), bx + 128, height / 2 - 6);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return new MeshBasicMaterial({ map: texture, side: DoubleSide, toneMapped: false });
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
