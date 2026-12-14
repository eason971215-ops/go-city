import { clamp } from '../utils/math.js';

export const HUB_INSET = 2.1; // 轉角集合點：離兩邊路緣各 2.1 公尺（剛好對齊斑馬線中央）
export const CURB_LANE = 1.35; // 靠馬路的走道（在路燈和行道樹中間）
export const INNER_LANE = 3.0; // 靠建築的走道
export const WAIT_INSET = 0.6; // 等紅燈時站在離路緣多遠的地方

// 街區的四個轉角，從上往下看順時針：0 西北、1 東北、2 東南、3 西南（北方是 -Z）
const CORNER_SIGNS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
];
const cornerFromSigns = (sx, sz) => (sz < 0 ? (sx < 0 ? 0 : 1) : sx > 0 ? 2 : 3);

/**
 * 行人走的路：每個街區外圍一圈人行道，加上路口的斑馬線。
 *
 * 人行道的四邊：0 北、1 東、2 南、3 西。第 s 邊從轉角 s 走到轉角 s+1（順時針）。
 * 邊上的位置用 along（從這一邊的起點轉角量起）和 inset（離路緣多遠）表示。
 * 行人靠右走：順時針走時街區在右手邊，走內側；逆時針走時馬路在右手邊，走外側。
 */
export class SidewalkNetwork {
  constructor(layout, roads) {
    const { blocksX, blocksZ, blockSize, roadWidth, curbHeight } = layout.settings;
    this.blocksX = blocksX;
    this.blocksZ = blocksZ;
    this.size = blockSize;
    this.roadWidth = roadWidth;
    this.curbHeight = curbHeight;
    this.pitch = blockSize + roadWidth;
    this.originX = layout.bounds.minX + roadWidth; // 第 0 個街區的西邊
    this.originZ = layout.bounds.minZ + roadWidth;
    this.blocks = layout.blocks;

    // 每個轉角可以走的斑馬線：[過南北向馬路, 過東西向馬路]，對面沒有街區就是 null
    this.crossings = [];
    for (const block of this.blocks) {
      for (let corner = 0; corner < 4; corner++) {
        this.crossings.push([this._crossing(block, corner, true, roads), this._crossing(block, corner, false, roads)]);
      }
    }
  }

  block(i, j) {
    if (i < 0 || j < 0 || i >= this.blocksX || j >= this.blocksZ) return null;
    return this.blocks[j * this.blocksX + i];
  }

  /** 這個位置在哪個街區上（人行道或街區裡面）；在馬路上回傳 null */
  blockAt(x, z) {
    const block = this.block(Math.floor((x - this.originX) / this.pitch), Math.floor((z - this.originZ) / this.pitch));
    if (!block || x < block.minX || x > block.maxX || z < block.minZ || z > block.maxZ) return null;
    return block;
  }

  /** 離這個位置最近的街區 */
  nearestBlock(x, z) {
    const i = clamp(Math.round((x - this.originX - this.size / 2) / this.pitch), 0, this.blocksX - 1);
    const j = clamp(Math.round((z - this.originZ - this.size / 2) / this.pitch), 0, this.blocksZ - 1);
    return this.block(i, j);
  }

  /** 地面高度：人行道比馬路高一點 */
  groundAt(x, z) {
    return this.blockAt(x, z) ? this.curbHeight : 0;
  }

  /** 人行道上的一點 */
  point(block, side, along, inset, out) {
    switch (side) {
      case 0:
        out.x = block.minX + along;
        out.z = block.minZ + inset;
        break;
      case 1:
        out.x = block.maxX - inset;
        out.z = block.minZ + along;
        break;
      case 2:
        out.x = block.maxX - along;
        out.z = block.maxZ - inset;
        break;
      default:
        out.x = block.minX + inset;
        out.z = block.maxZ - along;
    }
    return out;
  }

  /** 反過來：某一點離哪一邊的路緣最近、along、inset */
  locate(block, x, z, out) {
    let side = 0;
    let inset = z - block.minZ;
    if (block.maxX - x < inset) (side = 1), (inset = block.maxX - x);
    if (block.maxZ - z < inset) (side = 2), (inset = block.maxZ - z);
    if (x - block.minX < inset) (side = 3), (inset = x - block.minX);
    out.side = side;
    out.inset = inset;
    out.along = side === 0 ? x - block.minX : side === 1 ? z - block.minZ : side === 2 ? block.maxX - x : block.maxZ - z;
    return out;
  }

  /** 轉角集合點 */
  hub(block, corner, out) {
    return this.point(block, corner, HUB_INSET, HUB_INSET, out);
  }

  crossingsAt(block, corner) {
    return this.crossings[(block.j * this.blocksX + block.i) * 4 + corner];
  }

  _crossing(block, corner, vertical, roads) {
    const [sx, sz] = CORNER_SIGNS[corner];
    const other = vertical ? this.block(block.i + sx, block.j) : this.block(block.i, block.j + sz);
    if (!other) return null;
    // 這條斑馬線屬於哪個路口：過南北向馬路時跟著東西向的綠燈走（和車流平行），反之亦然
    const ni = block.i + (sx > 0 ? 1 : 0);
    const nj = block.j + (sz > 0 ? 1 : 0);
    return {
      node: roads.nodes[nj * (this.blocksX + 1) + ni],
      group: vertical ? 'ew' : 'ns',
      vertical,
      sx,
      sz,
      block: other,
      corner: vertical ? cornerFromSigns(-sx, sz) : cornerFromSigns(sx, -sz),
    };
  }
}
