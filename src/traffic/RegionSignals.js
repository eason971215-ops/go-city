import { syncGates } from './signalPlan.js';

/**
 * [北台灣] 信義區外面的紅綠燈：街道載入時立燈桿，走遠了拿掉（燈號的時間由位置決定，每個玩家看到的一樣）。
 * 要在 RegionLanes 之後加到 streets（路口先建好）。
 */
const BLOCK = 500; // 幾公尺分一區（沒看到的區不畫）
const FAR = 620; // 離鏡頭多遠就不畫燈桿

export class RegionSignals {
  constructor({ lights, lanes, streets, collision }) {
    this.lights = lights;
    this.lanes = lanes;
    this.collision = collision;
    this.banks = new Map(); // t.key → [bank, …]
    streets.listen(this);
  }

  *add(t) {
    this.synced = syncGates(this.lights, this.lanes.network); // 信義區邊界兩邊的路口一起變燈
    const { count, keys, num } = t.data.signals;
    const blocks = new Map();
    for (let n = 0; n < count; n++) {
      const node = this.lanes.nodes.get(keys[n]);
      if (!node?.signalized) continue;
      const bx = Math.floor(node.x / BLOCK); // 同一個路口的燈桿放在同一區
      const bz = Math.floor(node.z / BLOCK);
      const id = `${bx},${bz}`;
      if (!blocks.has(id)) blocks.set(id, { bx, bz, signals: [], nodes: new Set() });
      const block = blocks.get(id);
      const at = n * 5;
      const signal = { heading: null, group: num[at] ? 'ew' : 'ns', x: num[at + 1] + t.ox, y: num[at + 2], z: num[at + 3] + t.oz, yaw: num[at + 4], lens: block.signals.length * 3 };
      if (!block.nodes.has(node)) node.signals = [];
      block.nodes.add(node);
      node.signals.push(signal);
      block.signals.push(signal);
    }
    const list = [];
    this.banks.set(t.key, list);
    for (const { bx, bz, signals, nodes } of blocks.values()) {
      const bank = this.lights.addBank([...nodes], signals, t.boxes);
      list.push(bank);
      t.blocks.push({ object: bank.group, x0: bx * BLOCK, z0: bz * BLOCK, x1: (bx + 1) * BLOCK, z1: (bz + 1) * BLOCK, far: FAR });
      yield;
    }
  }

  remove(t) {
    for (const bank of this.banks.get(t.key) ?? []) this.lights.removeBank(bank);
    this.banks.delete(t.key);
  }
}
