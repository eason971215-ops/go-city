import { Matrix4 } from 'three';

const GONE = new Matrix4().makeScale(0, 0, 0);

/**
 * 已經用實例化（InstancedMesh）畫好的樹、路燈，不要的拿掉：縮到看不見，碰撞也拿掉。
 * item.parts：[[InstancedMesh, 第幾個], …]；item.box：碰撞方塊（buildTrees、buildStreetLights 會記下來）
 */
export function removeProps(items, collision) {
  for (const { parts } of items) {
    for (const [mesh, k] of parts) {
      mesh.setMatrixAt(k, GONE);
      mesh.instanceMatrix.needsUpdate = true;
    }
  }
  collision.removeBoxes(items.map((item) => item.box));
}
