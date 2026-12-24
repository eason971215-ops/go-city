import {
  BoxGeometry,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const UP = new Vector3(0, 1, 0);
const ONE = new Vector3(1, 1, 1);
const _position = new Vector3();
const _rotation = new Quaternion();
const _matrix = new Matrix4();

/** 立在人行道上的路燈：body 燈桿、head 燈頭（北台灣的街道 RegionStreets 也用） */
export function createLampGeometry() {
  const base = new CylinderGeometry(0.17, 0.2, 0.45, 8);
  base.translate(0, 0.225, 0);
  const pole = new CylinderGeometry(0.07, 0.11, 6.5, 8);
  pole.translate(0, 3.25, 0);
  const arm = new BoxGeometry(0.09, 0.09, 1.7);
  arm.translate(0, 6.45, 0.8); // 燈臂朝向 +Z（擺放時旋轉到朝向馬路）
  const head = new BoxGeometry(0.38, 0.14, 0.7);
  head.translate(0, 6.32, 1.5);
  return { body: mergeGeometries([base, pole, arm]), head };
}

/** [夜間道路] 巷子牆上的路燈：一小段往牆裡伸的燈架和燈頭（沒有燈桿） */
export function createWallLampGeometry() {
  const bracket = new BoxGeometry(0.07, 0.07, 1.1);
  bracket.translate(0, 4.32, 0.1);
  const head = new BoxGeometry(0.32, 0.12, 0.5);
  head.translate(0, 4.2, 0.7);
  return { body: bracket, head };
}

export function createLampMaterials() {
  return {
    bodyMaterial: new MeshStandardMaterial({ color: '#3a3f45', metalness: 0.6, roughness: 0.45 }),
    headMaterial: new MeshStandardMaterial({ color: '#d9d6cc', emissive: '#ffe2a8', emissiveIntensity: 0.25, roughness: 0.4 }),
  };
}

/**
 * 路燈：燈桿與燈頭各一個 InstancedMesh。
 * 燈頭帶有微弱自發光，之後加入夜晚時只要調高 emissiveIntensity。
 * light.wall：裝在巷子牆上的路燈（只有燈架和燈頭，不會擋路）
 */
export function buildStreetLights(lights, { collision }) {
  const group = new Group();
  group.name = 'StreetLights';
  if (lights.length === 0) return group;

  const { bodyMaterial, headMaterial } = createLampMaterials();
  group.userData.headMaterial = headMaterial; // 晚上燈頭會亮起來

  const poles = lights.filter((light) => !light.wall);
  const walls = lights.filter((light) => light.wall);
  const kinds = [
    { list: poles, geometry: createLampGeometry(), shadow: true },
    { list: walls, geometry: createWallLampGeometry(), shadow: false }, // 燈架很細，不畫影子（省效能）
  ];
  for (const { list, geometry, shadow } of kinds) {
    if (list.length === 0) continue;
    const bodies = new InstancedMesh(geometry.body, bodyMaterial, list.length);
    const heads = new InstancedMesh(geometry.head, headMaterial, list.length);
    list.forEach((light, i) => {
      _position.set(light.x, light.y, light.z);
      _rotation.setFromAxisAngle(UP, light.rotation);
      _matrix.compose(_position, _rotation, ONE);
      bodies.setMatrixAt(i, _matrix);
      heads.setMatrixAt(i, _matrix);
      light.parts = [[bodies, i], [heads, i]]; // [車流] 擋到車子的話要拿掉（removeProps.js）
      if (!light.wall) light.box = collision.addBox(light.x - 0.18, light.y, light.z - 0.18, light.x + 0.18, light.y + 6.5, light.z + 0.18, 'streetLight');
    });
    for (const mesh of [bodies, heads]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      group.add(mesh);
    }
  }
  return group;
}
