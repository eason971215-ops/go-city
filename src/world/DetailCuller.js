import { Box3 } from 'three';

/**
 * [大地圖] 遠的地方不畫小東西（行道樹、山上的樹、屋頂水塔、招牌、路燈…）。
 *
 * 地圖擴大到松山機場以後，東西多了快 3 倍；這些小東西本來就分成一區一區（每區 400～600 公尺），
 * 離鏡頭超過一段距離的區整區不畫。遠的地方本來就有霧，又很小，看起來幾乎一樣，但每一幀要畫的三角形少很多。
 * 建築、道路、地形不受影響（遠的天際線還在）。
 *
 * update(x, z) 用鏡頭的位置（觀景台、觀光飛行時用窗外的視角位置）。
 */
const RULES = [
  { test: /^StreetTrees /, far: 1300 },
  { test: /^HillForest /, far: 2400 },
  { test: /^StreetLights( |$)/, far: 1200 },
  { test: /^RoofTanks /, far: 900 },
  { test: /^RoofShacks /, far: 900 },
  { test: /^Doors /, far: 1000 },
  { test: /^Signs /, far: 1000 },
  { test: /^Arcades /, far: 1000 },
  { test: /^Lawns /, far: 1600 },
  { test: /^Markings /, far: 1000 },
];

export class DetailCuller {
  constructor(root) {
    this.items = [];
    this._box = new Box3();
    const visit = (object) => {
      const rule = RULES.find((r) => r.test.test(object.name));
      if (rule) {
        this._box.setFromObject(object);
        if (this._box.isEmpty()) return;
        const { min, max } = this._box;
        this.items.push({ object, far: rule.far, minX: min.x, maxX: max.x, minZ: min.z, maxZ: max.z, hidden: false });
        return;
      }
      for (const child of object.children) visit(child);
    };
    visit(root);
    this._tick = 0;
    this.hiddenCount = 0;
  }

  /** 每幾幀檢查一次就好（區很大，走一下不會差多少） */
  update(x, z, force = false) {
    if (!force && this._tick++ % 8 !== 0) return;
    let hidden = 0;
    for (const item of this.items) {
      const dx = Math.max(item.minX - x, 0, x - item.maxX);
      const dz = Math.max(item.minZ - z, 0, z - item.maxZ);
      const far = Math.hypot(dx, dz) > item.far;
      if (far !== item.hidden) {
        item.hidden = far;
        item.object.visible = !far;
      }
      if (far) hidden++;
    }
    this.hiddenCount = hidden;
  }
}
