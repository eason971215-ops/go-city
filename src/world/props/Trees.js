import {
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const UP = new Vector3(0, 1, 0);
const _position = new Vector3();
const _rotation = new Quaternion();
const _scale = new Vector3();
const _matrix = new Matrix4();
const _color = new Color();

let shared = null;

/** 所有樹共用的模型與材質（只建立一次；北台灣的街道 RegionStreets 也用同一個模型） */
export function getShared() {
  if (shared) return shared;

  const trunk = new CylinderGeometry(0.13, 0.2, 3.0, 6);
  trunk.translate(0, 1.0, 0); // 從地下 0.5 公尺開始，斜坡上也不會懸空

  const crownLow = new IcosahedronGeometry(1.7, 1);
  crownLow.scale(1, 1.1, 1);
  crownLow.translate(0, 3.6, 0);
  const crownHigh = new IcosahedronGeometry(1.15, 1);
  crownHigh.translate(0.55, 4.55, 0.25);

  const coneLow = new ConeGeometry(1.9, 3.0, 7);
  coneLow.translate(0, 3.0, 0);
  const coneMid = new ConeGeometry(1.45, 2.6, 7);
  coneMid.translate(0, 4.4, 0);
  const coneTop = new ConeGeometry(0.95, 2.0, 7);
  coneTop.translate(0, 5.7, 0);

  shared = {
    trunk,
    foliage: {
      broadleaf: mergeGeometries([crownLow, crownHigh]),
      conifer: mergeGeometries([coneLow, coneMid, coneTop]),
    },
    trunkMaterial: new MeshStandardMaterial({ color: '#5b4636', roughness: 1 }),
    foliageMaterial: new MeshStandardMaterial({ color: '#ffffff', roughness: 0.85, flatShading: true }),
  };
  return shared;
}

export function foliageColor(kind, rand) {
  if (kind === 'conifer') return _color.setHSL(rand.range(0.3, 0.38), rand.range(0.35, 0.5), rand.range(0.18, 0.26), SRGBColorSpace);
  return _color.setHSL(rand.range(0.22, 0.3), rand.range(0.45, 0.6), rand.range(0.26, 0.38), SRGBColorSpace);
}

/**
 * 用「實例化」（InstancedMesh）一次畫出大量的樹：
 * 一千棵樹也只需要少數幾次繪製呼叫。
 */
export function buildTrees(trees, { rand, collision = null, castShadow = true, name = 'Trees' }) {
  const { trunk, foliage, trunkMaterial, foliageMaterial } = getShared();
  const group = new Group();
  group.name = name;
  if (trees.length === 0) return group;

  const trunks = new InstancedMesh(trunk, trunkMaterial, trees.length);
  let trunkIndex = 0;

  for (const kind of ['broadleaf', 'conifer']) {
    const list = trees.filter((tree) => tree.kind === kind);
    if (list.length === 0) continue;
    const crowns = new InstancedMesh(foliage[kind], foliageMaterial, list.length);

    list.forEach((tree, i) => {
      _position.set(tree.x, tree.y, tree.z);
      _rotation.setFromAxisAngle(UP, tree.rotation);
      _scale.setScalar(tree.scale);
      _matrix.compose(_position, _rotation, _scale);
      crowns.setMatrixAt(i, _matrix);
      crowns.setColorAt(i, foliageColor(kind, rand));
      trunks.setMatrixAt(trunkIndex++, _matrix);

      if (collision) {
        const r = 0.3 * tree.scale;
        tree.box = collision.addBox(tree.x - r, tree.y, tree.z - r, tree.x + r, tree.y + 2.6 * tree.scale, tree.z + r, 'tree');
        tree.parts = [[crowns, i], [trunks, trunkIndex - 1]]; // [車流] 擋到車子的話要拿掉（removeProps.js）
      }
    });

    crowns.instanceMatrix.needsUpdate = true;
    crowns.instanceColor.needsUpdate = true;
    crowns.castShadow = castShadow;
    crowns.receiveShadow = true;
    crowns.computeBoundingSphere();
    group.add(crowns);
  }

  trunks.instanceMatrix.needsUpdate = true;
  trunks.castShadow = castShadow;
  trunks.receiveShadow = true;
  trunks.computeBoundingSphere();
  group.add(trunks);
  return group;
}
