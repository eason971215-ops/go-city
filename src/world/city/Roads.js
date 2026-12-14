import { Color, Group, MeshStandardMaterial } from 'three';
import { GeometryBuilder } from '../../utils/GeometryBuilder.js';
import { staticMesh } from '../../utils/meshes.js';

const PAINT_WHITE = new Color('#ece9df').toArray();
const PAINT_YELLOW = new Color('#e6b43c').toArray();
const PAINT_Y = 0.01;

/**
 * 建造路面、人行道、公園草地與道路標線。
 * 人行道會登記到碰撞系統，角色可以踏上人行道邊緣。
 */
export function buildRoads(layout, { textures, collision }) {
  const { bounds, blocks, roadSegments, settings } = layout;
  const { curbHeight, sidewalkWidth } = settings;
  const group = new Group();
  group.name = 'Roads';

  // 1. 柏油路面（整座城市一整片，人行道蓋在上面）
  const asphalt = new GeometryBuilder();
  asphalt.addHorizontalRect(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ, 0, 8);
  const asphaltMaterial = new MeshStandardMaterial({
    map: textures.asphalt,
    roughness: 0.93,
    // 讓路面優先於底下同高度的地形顯示，避免閃爍
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  group.add(staticMesh(asphalt.build(), asphaltMaterial, { name: 'Asphalt' }));
  // 下雨時這些地面會變暗、變亮滑（反射天空）：wetRoughness 濕的粗糙度、wetShade 濕的時候顏色剩幾成
  const wetSurfaces = [{ material: asphaltMaterial, wetRoughness: 0.28, wetShade: 0.6 }];
  group.userData.wetSurfaces = wetSurfaces;

  // 2. 人行道（每個街區一塊略高於路面的平台）與公園草地
  const sidewalks = new GeometryBuilder();
  const lawns = new GeometryBuilder();
  for (const block of blocks) {
    sidewalks.addBox(block.minX, 0, block.minZ, block.maxX, curbHeight, block.maxZ, { topScale: 6, sideScaleU: 6, sideScaleV: 6 });
    collision.addBox(block.minX, -1, block.minZ, block.maxX, curbHeight, block.maxZ, 'sidewalk');
    if (block.type === 'park' || block.type === 'houses' || block.type === 'highway') {
      lawns.addHorizontalRect(
        block.minX + sidewalkWidth,
        block.minZ + sidewalkWidth,
        block.maxX - sidewalkWidth,
        block.maxZ - sidewalkWidth,
        curbHeight,
        5,
      );
    }
  }
  const sidewalkMaterial = new MeshStandardMaterial({ map: textures.sidewalk, roughness: 0.9 });
  wetSurfaces.push({ material: sidewalkMaterial, wetRoughness: 0.42, wetShade: 0.72 });
  group.add(staticMesh(sidewalks.build(), sidewalkMaterial, { name: 'Sidewalks' }));
  if (!lawns.isEmpty) {
    const lawnMaterial = new MeshStandardMaterial({
      map: textures.grass,
      roughness: 0.95,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    wetSurfaces.push({ material: lawnMaterial, wetRoughness: 0.75, wetShade: 0.82 });
    group.add(staticMesh(lawns.build(), lawnMaterial, { name: 'Lawns' }));
  }

  // 3. 道路標線：黃色中線、白色路邊線、斑馬線、停止線
  const paint = new GeometryBuilder({ colors: true });
  const rect = (axis, across0, across1, along0, along1, color) => {
    if (axis === 'z') paint.addHorizontalRect(across0, along0, across1, along1, PAINT_Y, 1, color);
    else paint.addHorizontalRect(along0, across0, along1, across1, PAINT_Y, 1, color);
  };
  // 轉角（只有兩條路交會）沒有紅綠燈，也就不畫停止線
  const { blocksX, blocksZ } = settings;
  const isCorner = (i, j) => (i === 0 || i === blocksX) && (j === 0 || j === blocksZ);
  for (const { axis, center, from, to, width, road, seg } of roadSegments) {
    const half = width / 2;
    for (let a = from + 6; a + 3 <= to - 6 + 0.001; a += 6) {
      rect(axis, center - 0.09, center + 0.09, a, a + 3, PAINT_YELLOW);
    }
    for (const side of [-1, 1]) {
      const c = center + side * (half - 0.5);
      rect(axis, c - 0.07, c + 0.07, from + 4.2, to - 4.2, PAINT_WHITE);
    }
    for (const [a0, a1] of [[from + 0.6, from + 3.6], [to - 3.6, to - 0.6]]) {
      for (let c = center - half + 0.9; c + 0.55 <= center + half - 0.9 + 0.001; c += 1.1) {
        rect(axis, c, c + 0.55, a0, a1, PAINT_WHITE);
      }
    }
    // 停止線：畫在駛入路口那一側的車道、斑馬線前面
    //   南北向道路：往北的車（東側）停在 from 端，往南的車（西側）停在 to 端
    //   東西向道路：往西的車（北側）停在 from 端，往東的車（南側）停在 to 端
    const fromSide = axis === 'z' ? 1 : -1;
    const across = (side) => (side > 0 ? [center + 0.15, center + half - 0.3] : [center - half + 0.3, center - 0.15]);
    const fromNode = axis === 'z' ? [road, seg] : [seg, road];
    const toNode = axis === 'z' ? [road, seg + 1] : [seg + 1, road];
    if (!isCorner(...fromNode)) {
      const [c0, c1] = across(fromSide);
      rect(axis, c0, c1, from + 4.0, from + 4.45, PAINT_WHITE);
    }
    if (!isCorner(...toNode)) {
      const [c0, c1] = across(-fromSide);
      rect(axis, c0, c1, to - 4.45, to - 4.0, PAINT_WHITE);
    }
  }
  const paintMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.75,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  wetSurfaces.push({ material: paintMaterial, wetRoughness: 0.32, wetShade: 0.8 });
  group.add(staticMesh(paint.build(), paintMaterial, { name: 'RoadMarkings' }));

  return group;
}
