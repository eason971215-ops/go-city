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

function createLampGeometry() {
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

/**
 * 路燈：燈桿與燈頭各一個 InstancedMesh。
 * 燈頭帶有微弱自發光，之後加入夜晚時只要調高 emissiveIntensity。
 */
export function buildStreetLights(lights, { collision }) {
  const group = new Group();
  group.name = 'StreetLights';
  if (lights.length === 0) return group;

  const geometry = createLampGeometry();
  const bodyMaterial = new MeshStandardMaterial({ color: '#3a3f45', metalness: 0.6, roughness: 0.45 });
  const headMaterial = new MeshStandardMaterial({
    color: '#d9d6cc',
    emissive: '#ffe2a8',
    emissiveIntensity: 0.25,
    roughness: 0.4,
  });

  const bodies = new InstancedMesh(geometry.body, bodyMaterial, lights.length);
  const heads = new InstancedMesh(geometry.head, headMaterial, lights.length);
  group.userData.headMaterial = headMaterial; // 晚上燈頭會亮起來

  lights.forEach((light, i) => {
    _position.set(light.x, light.y, light.z);
    _rotation.setFromAxisAngle(UP, light.rotation);
    _matrix.compose(_position, _rotation, ONE);
    bodies.setMatrixAt(i, _matrix);
    heads.setMatrixAt(i, _matrix);
    collision.addBox(light.x - 0.18, light.y, light.z - 0.18, light.x + 0.18, light.y + 6.5, light.z + 0.18, 'streetLight');
  });

  for (const mesh of [bodies, heads]) {
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  return group;
}
