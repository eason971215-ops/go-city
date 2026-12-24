import { BufferAttribute, BufferGeometry } from 'three';

/** 上傳到顯示卡以後，記憶體裡的那一份就不要了（北台灣的格子很多，省下幾十 MB） */
export function freeAfterUpload() {
  this.array = null;
}

/** 背景執行緒算好的頂點 → 幾何 */
export function geometryOf(data) {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(data.position, 3));
  g.setAttribute('normal', new BufferAttribute(data.normal, 3));
  g.setAttribute('uv', new BufferAttribute(data.uv, 2));
  if (data.color) g.setAttribute('color', new BufferAttribute(data.color, 3));
  g.setIndex(new BufferAttribute(data.index, 1));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  for (const a of Object.values(g.attributes)) a.onUpload(freeAfterUpload);
  g.index.onUpload(freeAfterUpload);
  return g;
}
