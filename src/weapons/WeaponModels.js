import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial } from 'three';

/**
 * [武器] 武器的 3D 模型（原創造型）。每把都做在「槍的座標」：握把在原點、槍管朝 -Z、握把往 -Y。
 * 拿在手上時外面再包一層轉到手臂的方向（WeaponSystem 處理）。
 */
const mats = {};
function mat(key, color, metal = 0.5, rough = 0.45) {
  return (mats[key] ??= new MeshStandardMaterial({ color, metalness: metal, roughness: rough }));
}

function box(group, w, h, d, x, y, z, m) {
  const mesh = new Mesh(new BoxGeometry(w, h, d), m);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  group.add(mesh);
  return mesh;
}

function cyl(group, r, len, x, y, z, m, axis = 'z') {
  const mesh = new Mesh(new CylinderGeometry(r, r, len, 10), m);
  if (axis === 'z') mesh.rotation.x = Math.PI / 2;
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  group.add(mesh);
  return mesh;
}

function bat() {
  const g = new Group();
  const alu = mat('alu', '#b8c2cc', 0.85, 0.3);
  const grip = mat('grip', '#1d1f24', 0.1, 0.8);
  cyl(g, 0.016, 0.22, 0, 0, -0.02, grip);
  const shaft = new Mesh(new CylinderGeometry(0.034, 0.018, 0.56, 12), alu);
  shaft.rotation.x = -Math.PI / 2;
  shaft.position.z = -0.4;
  shaft.castShadow = true;
  g.add(shaft);
  cyl(g, 0.035, 0.02, 0, 0, -0.69, alu);
  box(g, 0.004, 0.012, 0.18, 0.033, 0, -0.42, mat('batStripe', '#e0532f', 0.2, 0.5));
  return g;
}

function knife() {
  const g = new Group();
  const handle = mat('knifeHandle', '#2b2f36', 0.2, 0.6);
  const steel = mat('steel', '#d7dde3', 0.95, 0.18);
  box(g, 0.024, 0.03, 0.11, 0, 0, 0.0, handle);
  box(g, 0.03, 0.036, 0.012, 0, 0, -0.06, mat('guard', '#55606b', 0.8, 0.3));
  const blade = box(g, 0.004, 0.026, 0.13, 0, 0.003, -0.13, steel);
  blade.scale.y = 1;
  box(g, 0.004, 0.012, 0.03, 0, 0.012, -0.205, steel); // 刀尖
  box(g, 0.026, 0.006, 0.03, 0, 0.018, 0.02, mat('knifeAccent', '#ff8a2a', 0.3, 0.5));
  return g;
}

function pistol() {
  const g = new Group();
  const body = mat('gunBody', '#22252a', 0.6, 0.35);
  const slide = mat('gunSlide', '#3a3f46', 0.8, 0.28);
  box(g, 0.03, 0.11, 0.045, 0, -0.045, 0.01, body); // 握把
  g.children.at(-1).rotation.x = -0.25;
  box(g, 0.034, 0.035, 0.19, 0, 0.03, -0.06, slide); // 滑套
  box(g, 0.03, 0.022, 0.13, 0, 0.004, -0.04, body);
  cyl(g, 0.008, 0.02, 0, 0.032, -0.16, mat('muzzle', '#0c0d0f', 0.5, 0.5));
  box(g, 0.006, 0.01, 0.01, 0, 0.052, -0.14, slide); // 準星
  box(g, 0.02, 0.008, 0.04, 0, -0.015, -0.01, body); // 扳機護弓
  box(g, 0.036, 0.004, 0.05, 0, 0.049, 0.0, mat('gunAccent', '#ff8a2a', 0.3, 0.5)); // 原創的橘色線條
  return g;
}

function smg() {
  const g = new Group();
  const body = mat('gunBody', '#22252a', 0.6, 0.35);
  const dark = mat('smgDark', '#15171a', 0.4, 0.6);
  box(g, 0.03, 0.1, 0.04, 0, -0.045, 0.02, body); // 握把
  g.children.at(-1).rotation.x = -0.2;
  box(g, 0.042, 0.06, 0.3, 0, 0.03, -0.08, body); // 機匣
  box(g, 0.026, 0.13, 0.035, 0, -0.06, -0.1, dark); // 彈匣
  cyl(g, 0.011, 0.12, 0, 0.035, -0.28, dark); // 槍管
  box(g, 0.03, 0.03, 0.18, 0, 0.02, 0.15, dark); // 槍托
  box(g, 0.016, 0.018, 0.06, 0, 0.07, -0.05, dark); // 瞄具
  box(g, 0.044, 0.006, 0.12, 0, 0.061, -0.12, mat('gunAccent', '#ff8a2a', 0.3, 0.5));
  return g;
}

const MAKERS = { bat, knife, pistol, smg };

/** 一把武器的模型（槍的座標） */
export function makeWeaponModel(id) {
  const g = MAKERS[id]?.() ?? new Group();
  g.name = `Weapon_${id}`;
  return g;
}

/** 槍口在槍的座標裡的位置（開槍的火光、子彈軌跡從這裡出去） */
export const MUZZLE = { pistol: [0, 0.032, -0.18], smg: [0, 0.035, -0.35] };
