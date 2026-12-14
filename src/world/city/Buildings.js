import { Group, MeshStandardMaterial } from 'three';
import { GeometryBuilder } from '../../utils/GeometryBuilder.js';
import { staticMesh } from '../../utils/meshes.js';
import { FACADE_LAYOUT } from '../textures.js';

/** 每種建築風格可能出現的外牆色調（會乘上外牆貼圖） */
const TINTS = {
  glass: [[0.86, 0.95, 1.0], [0.8, 0.93, 0.92], [0.97, 0.9, 0.8], [0.78, 0.84, 0.97], [0.92, 0.92, 0.92]],
  office: [[1.0, 0.97, 0.9], [0.93, 0.93, 0.93], [1.0, 0.92, 0.84], [0.84, 0.86, 0.9], [0.97, 0.95, 0.99]],
  brick: [[1.0, 1.0, 1.0], [0.86, 0.76, 0.7], [1.0, 0.88, 0.74], [0.74, 0.7, 0.7], [0.95, 0.83, 0.72]],
};

const METALNESS = { glass: 0.55, office: 0.08, brick: 0 };
const CORNICE_OVERHANG = 0.25; // 屋頂邊緣突出
const CORNICE_HEIGHT = 0.6;

function pickTint(style, rand) {
  const base = rand.pick(TINTS[style]);
  const k = rand.range(0.9, 1.04);
  return base.map((c) => Math.min(1, c * k));
}

/**
 * 把建築資料變成 3D 模型。
 * 所有建築依風格合併成 3 個網格，加上 1 個屋頂網格，整座城市只要 4 次繪製呼叫。
 */
export function buildBuildings(buildings, { textures, collision, rand }) {
  const metersU = FACADE_LAYOUT.columns * FACADE_LAYOUT.bayWidth;
  const metersV = FACADE_LAYOUT.rows * FACADE_LAYOUT.floorHeight;
  const walls = {
    glass: new GeometryBuilder({ colors: true }),
    office: new GeometryBuilder({ colors: true }),
    brick: new GeometryBuilder({ colors: true }),
  };
  const roofs = new GeometryBuilder({ colors: true });

  for (const building of buildings) {
    const tint = pickTint(building.style, rand);
    // 每棟從貼圖不同位置開始，避免看起來一模一樣
    const uOffset = rand.int(0, FACADE_LAYOUT.columns - 1) / FACADE_LAYOUT.columns;
    const shade = rand.range(0.7, 0.95);
    const roofColor = [shade, shade * 0.98, shade * 0.95];

    for (const tier of building.tiers) {
      const x0 = building.x - tier.width / 2;
      const x1 = building.x + tier.width / 2;
      const z0 = building.z - tier.depth / 2;
      const z1 = building.z + tier.depth / 2;
      const y0 = building.baseY + tier.y0;
      const y1 = building.baseY + tier.y1;
      walls[building.style].addBox(x0, y0, z0, x1, y1, z1, {
        top: false,
        sideScaleU: metersU,
        sideScaleV: metersV,
        uOffset,
        vOffset: tier.y0 / metersV,
        color: tint,
      });
      roofs.addBox(
        x0 - CORNICE_OVERHANG, y1, z0 - CORNICE_OVERHANG,
        x1 + CORNICE_OVERHANG, y1 + CORNICE_HEIGHT, z1 + CORNICE_OVERHANG,
        { topScale: 8, sideScaleU: 8, sideScaleV: 8, color: roofColor },
      );
    }

    const top = building.tiers[building.tiers.length - 1];
    addRooftopDetails(roofs, building, top, building.baseY + top.y1 + CORNICE_HEIGHT, rand);

    // 碰撞體：用最底層的外框就夠了（玩家碰不到更高的樓層）
    const base = building.tiers[0];
    collision.addBox(
      building.x - base.width / 2, building.baseY, building.z - base.depth / 2,
      building.x + base.width / 2, building.baseY + base.y1, building.z + base.depth / 2,
      'building',
    );
  }

  const group = new Group();
  group.name = 'Buildings';
  group.userData.windowMaterials = []; // 晚上窗戶的燈光：日夜系統會調整 emissiveIntensity
  for (const [style, builder] of Object.entries(walls)) {
    if (builder.isEmpty) continue;
    const material = new MeshStandardMaterial({
      map: textures.facades[style].map,
      roughnessMap: textures.facades[style].roughnessMap,
      emissiveMap: textures.facades[style].emissiveMap,
      emissive: '#ffffff',
      emissiveIntensity: 0,
      roughness: 1,
      metalness: METALNESS[style],
      vertexColors: true,
    });
    group.userData.windowMaterials.push(material);
    group.add(staticMesh(builder.build(), material, { cast: true, receive: true, name: `Walls-${style}` }));
  }
  const roofMaterial = new MeshStandardMaterial({ map: textures.roof, roughness: 0.95, vertexColors: true });
  group.add(staticMesh(roofs.build(), roofMaterial, { cast: true, receive: true, name: 'Roofs' }));
  return group;
}

/** 屋頂上的空調機房、水塔間，以及超高大樓的天線 */
function addRooftopDetails(roofs, building, top, roofY, rand) {
  const count = rand.int(1, 3);
  for (let i = 0; i < count; i++) {
    const w = rand.range(2, Math.max(2.2, top.width * 0.35));
    const d = rand.range(2, Math.max(2.2, top.depth * 0.35));
    const h = rand.range(1.2, 3.2);
    const rangeX = Math.max(0, top.width / 2 - w / 2 - 1.2);
    const rangeZ = Math.max(0, top.depth / 2 - d / 2 - 1.2);
    const cx = building.x + rand.range(-rangeX, rangeX);
    const cz = building.z + rand.range(-rangeZ, rangeZ);
    const s = rand.range(0.62, 0.85);
    roofs.addBox(cx - w / 2, roofY, cz - d / 2, cx + w / 2, roofY + h, cz + d / 2, {
      topScale: 4,
      sideScaleU: 4,
      sideScaleV: 4,
      color: [s, s, s],
    });
  }
  if (building.landmark || (building.height > 100 && rand.chance(0.6))) {
    const h = building.landmark ? 30 : rand.range(10, 24);
    roofs.addBox(building.x - 0.3, roofY, building.z - 0.3, building.x + 0.3, roofY + h, building.z + 0.3, {
      color: [0.55, 0.55, 0.58],
    });
  }
}
