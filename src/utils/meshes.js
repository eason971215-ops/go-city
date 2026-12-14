import { Mesh } from 'three';

/**
 * 建立「不會移動」的網格物件。
 * 關閉自動矩陣更新可以省下每一格畫面的計算。
 */
export function staticMesh(geometry, material, { cast = false, receive = true, name = '' } = {}) {
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}
