import { Color, Float32BufferAttribute } from 'three';

const _color = new Color();

/** 幫幾何體塗上單一顏色（頂點色）並移動到指定位置；用來把小零件合併成一個模型 */
export function paintedPart(geometry, color, x = 0, y = 0, z = 0) {
  geometry.translate(x, y, z);
  _color.set(color);
  const count = geometry.attributes.position.count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = _color.r;
    colors[i * 3 + 1] = _color.g;
    colors[i * 3 + 2] = _color.b;
  }
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3));
  return geometry;
}
