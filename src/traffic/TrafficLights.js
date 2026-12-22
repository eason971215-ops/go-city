import {
  BoxGeometry,
  CircleGeometry,
  Color,
  CylinderGeometry,
  Group,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { HEADINGS } from './RoadNetwork.js';
import { createRandom } from '../utils/random.js';

const CORNER_INSET = 0.6; // 燈桿離兩邊路緣的距離
const POLE_HEIGHT = 5.6;
const ARM_Y = 5.4; // 橫桿高度
const HEAD_Y = 5.1; // 燈箱中心高度（掛在橫桿下方）
const LENS_SPACING = 0.42; // 三個燈之間的距離
const LENS_RADIUS = 0.15; // 燈面半徑（比真實的大一點，遠遠的也看得清楚）
const LENS_Z = 0.142; // 燈面在燈箱前方的位置
const SYNC_LINK = 30; // [車流] 兩個紅綠燈路口之間的車道比這個短（公尺）：同一條路一起變燈（見 _syncNearby）

// 燈號顏色：亮的時候顏色很飽和，暗的時候只剩一點點顏色
const LENS_ON = [new Color('#ff3a2e'), new Color('#ffb21c'), new Color('#1ff2a6')];
const LENS_OFF = [new Color('#3a100d'), new Color('#382a0c'), new Color('#0c3326')];
const RED = 0;
const YELLOW = 1;
const GREEN = 2;

const UP = new Vector3(0, 1, 0);
const ONE = new Vector3(1, 1, 1);
const _position = new Vector3();
const _rotation = new Quaternion();
const _matrix = new Matrix4();
const _offset = new Matrix4();
const _lens = new Matrix4();

/**
 * 號誌燈桿（標準方向：燈桿在原點、橫桿往 -X 伸出去、燈箱面向 +Z）。
 * 擺放時旋轉到「燈箱面向駛來的車」。
 */
function createSignalGeometry(armLength) {
  const parts = [];
  const add = (geometry, x, y, z) => {
    geometry.translate(x, y, z);
    parts.push(geometry);
  };
  add(new CylinderGeometry(0.17, 0.21, 0.4, 8), 0, 0.2, 0); // 底座
  add(new CylinderGeometry(0.09, 0.12, POLE_HEIGHT, 8), 0, POLE_HEIGHT / 2, 0); // 燈桿
  add(new CylinderGeometry(0.1, 0.1, 0.12, 8), 0, POLE_HEIGHT + 0.06, 0); // 桿頂蓋
  const armLengthTotal = armLength + 0.5;
  add(new BoxGeometry(armLengthTotal, 0.12, 0.12), -armLengthTotal / 2, ARM_Y, 0); // 橫桿
  add(new BoxGeometry(1.34, 0.46, 0.28), -armLength, HEAD_Y, 0); // 燈箱
  add(new BoxGeometry(1.52, 0.6, 0.02), -armLength, HEAD_Y, -0.15); // 背板
  for (let k = -1; k <= 1; k++) {
    add(new BoxGeometry(0.34, 0.025, 0.16), -armLength + k * LENS_SPACING, HEAD_Y + 0.18, 0.22); // 遮光罩
  }
  return mergeGeometries(parts);
}

/**
 * 紅綠燈：每個有號誌的路口，在每個方向「過了路口的右前方」立一支燈桿，
 * 橫桿伸到車道正上方，燈箱面向駛來的車（紅燈在左、綠燈在右）。
 *
 * 時相（每個路口有不同的起始時間，整座城市不會同時變燈）：
 *   南北綠 → 南北黃 → 全紅 → 東西綠 → 東西黃 → 全紅 → …
 */
export class TrafficLights {
  constructor({ scene, network, collision, heightAt, timing, seed }) {
    this.network = network;
    this.timing = timing;
    // 真實地圖：主要道路（'ns' 組）的綠燈比較久
    this.greenNs = network.signalPlacements ? (timing.greenMain ?? timing.green) : timing.green;
    this.greenEw = timing.green;
    this.cycle = this.greenNs + this.greenEw + 2 * (timing.yellow + timing.allRed);
    this.time = 0;
    this.nodes = network.nodes.filter((node) => node.signalized);

    const rand = createRandom(seed);
    const signals = [];
    let armLength;
    if (network.signalPlacements) {
      // 真實道路：每個路口、每個進入方向的燈桿位置由道路網決定
      for (const node of this.nodes) {
        node.signalOffset = rand.next() * this.cycle;
        node.phase = -1;
        node.signals = [];
      }
      // [車流] 離得很近的路口一起變燈、只通到下一個路口的小路跟著出口變燈（燈桿要照新的分組亮，所以在擺燈桿之前做）
      this._syncNearby(network);
      this._alignFeeders(network);
      const placements = network.signalPlacements(heightAt);
      armLength = placements.armLength;
      for (const p of placements.list) {
        const signal = { heading: null, group: p.group, x: p.x, y: p.y, z: p.z, yaw: p.yaw, lens: signals.length * 3 };
        p.node.signals.push(signal);
        signals.push(signal);
      }
    } else {
      const corner = network.half + CORNER_INSET;
      armLength = corner - network.laneOffset; // 燈箱剛好在車道正上方
      for (const node of this.nodes) {
        node.signalOffset = rand.next() * this.cycle;
        node.phase = -1;
        node.signals = [];
        for (const heading of Object.keys(node.approaches)) {
          if (!node.approaches[heading]) continue;
          // 標準方向的燈桿位置 (corner, -corner)，旋轉到這個方向
          const yaw = HEADINGS[heading].yaw;
          const c = Math.cos(yaw);
          const s = Math.sin(yaw);
          const x = node.x + corner * c - corner * s;
          const z = node.z - corner * s - corner * c;
          const y = heightAt(x, z, 1);
          const signal = { heading, group: HEADINGS[heading].group, x, y, z, yaw, lens: signals.length * 3 };
          node.signals.push(signal);
          signals.push(signal);
        }
      }
    }

    this.root = new Group();
    this.root.name = 'TrafficLights';
    scene.add(this.root);
    if (signals.length === 0) return;

    const bodyMaterial = new MeshStandardMaterial({ color: '#2f3439', metalness: 0.5, roughness: 0.5 });
    // 燈面不受光線影響，白天晚上都看得清楚
    const lensMaterial = new MeshBasicMaterial({ color: '#ffffff', toneMapped: false });
    this.bodies = new InstancedMesh(createSignalGeometry(armLength), bodyMaterial, signals.length);
    this.lenses = new InstancedMesh(new CircleGeometry(LENS_RADIUS, 14), lensMaterial, signals.length * 3);
    this.bodies.name = 'TrafficLightPoles';
    this.lenses.name = 'TrafficLightLenses';

    signals.forEach((signal, i) => {
      _position.set(signal.x, signal.y, signal.z);
      _rotation.setFromAxisAngle(UP, signal.yaw);
      _matrix.compose(_position, _rotation, ONE);
      this.bodies.setMatrixAt(i, _matrix);
      for (let k = 0; k < 3; k++) {
        _offset.makeTranslation(-armLength + (k - 1) * LENS_SPACING, HEAD_Y, LENS_Z);
        _lens.multiplyMatrices(_matrix, _offset);
        this.lenses.setMatrixAt(signal.lens + k, _lens);
        this.lenses.setColorAt(signal.lens + k, LENS_OFF[k]);
      }
      collision.addBox(signal.x - 0.16, signal.y, signal.z - 0.16, signal.x + 0.16, signal.y + POLE_HEIGHT, signal.z + 0.16, 'trafficLight');
    });

    this.bodies.castShadow = true;
    this.bodies.receiveShadow = true;
    for (const mesh of [this.bodies, this.lenses]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.root.add(mesh);
    }
  }

  /**
   * [車流] 離得很近的紅綠燈路口（中間那段車道不到 SYNC_LINK 公尺）：同一條路在兩個路口一起變綠燈。
   * 以前每個路口的週期隨便錯開：信義路四段 × 光復南路473巷11弄離信義路 × 基隆路只有 8 公尺，
   * 往東的綠燈兩個路口只重疊 4 秒，一個週期只開得過幾台車，後面的車排到小路口裡塞住
   */
  _syncNearby(network) {
    if (!network.lanes || !network.groupFor) return;
    const { yellow, allRed } = this.timing;
    const half = this.greenNs + yellow + allRed; // 一個週期裡 'ew' 綠燈比 'ns' 綠燈晚多久開始
    const links = new Map(); // 路口 → [{ node: 相連的路口, shift: 它的 signalOffset 要多加多少 }]
    const link = (a, b, shift) => {
      if (!links.has(a)) links.set(a, []);
      links.get(a).push({ node: b, shift });
    };
    // [車流] 這段短車道在 a 主要是哪一組燈的車開進來：直走開進來的那條路；沒有直走的，就是等級最高的那條路。
    // 照這段車道自己的方向算的話：基隆路一段往南在松壽路口只能轉進松壽路（轉彎），21 公尺的車道會被算成另一組，
    // 基隆路綠燈時 21 公尺外松壽路那邊永遠是紅燈，基隆路往南會排好幾百公尺
    const feederGroup = (a, lane) => {
      let best = null;
      let bestScore = -Infinity;
      for (const group of a.approachGroups ?? []) {
        const l = group[0];
        if (l.edge === lane.edge || !l.group) continue; // 迴轉
        const angle = Math.atan2(l.tx1 * lane.tz0 - l.tz1 * lane.tx0, l.tx1 * lane.tx0 + l.tz1 * lane.tz0);
        if (Math.abs(angle) > 2.4) continue; // 髮夾彎
        const score = (Math.abs(angle) < 0.42 ? 100 : 0) + l.rank;
        if (score > bestScore) {
          bestScore = score;
          best = l.group;
        }
      }
      return best ?? network.groupFor(a, lane.tx0, lane.tz0);
    };
    for (const lane of network.lanes) {
      const a = lane.from;
      const b = lane.to;
      if (a === b || !a.signalized || !b.signalized || lane.length > SYNC_LINK) continue;
      const ga = feederGroup(a, lane); // 這段車道在 a 跟著哪一組燈
      const gb = lane.group ?? network.groupFor(b, lane.tx1, lane.tz1); // 開到 b 時屬於哪一組燈
      const shift = ga === gb ? 0 : ga === 'ns' ? half : -half;
      link(a, b, shift);
      link(b, a, -shift);
    }
    const done = new Set();
    for (const start of this.nodes) {
      if (done.has(start) || !links.has(start)) continue;
      done.add(start);
      const queue = [start];
      while (queue.length > 0) {
        const a = queue.shift();
        for (const { node: b, shift } of links.get(a)) {
          if (done.has(b)) continue;
          done.add(b);
          b.signalOffset = (((a.signalOffset + shift) % this.cycle) + this.cycle) % this.cycle;
          queue.push(b);
        }
      }
    }
    this.synced = done.size; // 一起變燈的路口有幾個（測試用）
  }

  /**
   * [車流] 小路在大路口前面幾公尺接進單向的大路（光復南路473巷11弄接到信義路四段往東那一邊，
   * 左轉出來開 8 公尺就到信義路 × 基隆路的停止線）：小路改成和大路同一組燈，綠燈時找大路車流的空檔併進去。
   * 以前 11弄自己一組：它綠燈時，信義路 × 基隆路往東永遠是紅燈，8 公尺的出口只停得下一台車，
   * 一個週期只開得過一台，11弄的車等了 2 分多鐘。
   * 只改這種路口：大路只有一個方向開進來、小路只能開進大路直走過去的那條很短的出口（併進大路的車流，不會橫越），
   * 而且改了以後小路綠燈時，出口在下一個路口也比較常是綠燈。這種路口標上 node.feeder（_mustWait 用：轉彎讓直行、
   * 兩台都轉彎時先到先走）
   */
  _alignFeeders(network) {
    const { yellow, allRed } = this.timing;
    const cycle = this.cycle;
    const start = { ns: 0, ew: this.greenNs + yellow + allRed };
    const length = { ns: this.greenNs, ew: this.greenEw };
    // a 的 g 組綠燈和 b 的 gb 組綠燈重疊幾秒（換算到 a 的時間）
    const overlap = (a, g, b, gb) => {
      const s2 = (((start[gb] - (b.signalOffset - a.signalOffset)) % cycle) + cycle) % cycle;
      let total = 0;
      for (const k of [-cycle, 0, cycle]) {
        total += Math.max(0, Math.min(start[g] + length[g], s2 + k + length[gb]) - Math.max(start[g], s2 + k));
      }
      return total;
    };
    const straight = Math.cos(0.42); // 和 OsmRoadNetwork 的「直走」一樣
    let aligned = 0;
    for (const node of this.nodes) {
      const groups = node.approachGroups ?? [];
      if (groups.length < 2) continue;
      let top = 0;
      for (const group of groups) top = Math.max(top, group[0].rank);
      const mains = groups.filter((group) => group[0].rank === top);
      const main = mains[0][0];
      // 大路只有一個方向開進來（分隔島隔開的單向那一邊）
      if (!main.group || mains.some((group) => group[0].tx1 * main.tx1 + group[0].tz1 * main.tz1 < 0.9)) continue;
      for (const group of groups) {
        const lane = group[0];
        if (lane.rank >= top || !lane.group || lane.group === main.group) continue;
        if (lane.from.signalized && lane.length <= SYNC_LINK) continue; // 兩個紅綠燈中間的短車道（已經一起變燈）
        let exit = null;
        let count = 0;
        for (const exitGroup of node.exitGroups ?? []) {
          const e = exitGroup[0];
          if (e.edge === lane.edge || (lane.core && !e.core)) continue; // 迴轉、NPC 不會開去的路
          if (e.tx0 * lane.tx1 + e.tz0 * lane.tz1 < -0.7) continue; // 髮夾彎
          exit = e;
          count++;
        }
        if (count !== 1 || exit.length > SYNC_LINK || !exit.to.signalized || exit.to === node) continue;
        if (exit.tx0 * main.tx1 + exit.tz0 * main.tz1 < straight) continue; // 要是大路直走過去的出口
        const gb = exit.group ?? network.groupFor(exit.to, exit.tx1, exit.tz1);
        if (overlap(node, main.group, exit.to, gb) < overlap(node, lane.group, exit.to, gb) + 2) continue;
        for (const l of group) l.group = main.group;
        node.feeder = true;
        aligned++;
      }
    }
    this.aligned = aligned; // 改了幾個方向（測試用）
  }

  /** 路口目前的時相（0 南北綠、1 南北黃、2 全紅、3 東西綠、4 東西黃、5 全紅） */
  _phaseAt(node, time) {
    const { yellow, allRed } = this.timing;
    const firstHalf = this.greenNs + yellow + allRed;
    let t = (time + node.signalOffset) % this.cycle;
    if (t < 0) t += this.cycle;
    const base = t < firstHalf ? 0 : 3;
    const green = t < firstHalf ? this.greenNs : this.greenEw;
    if (t >= firstHalf) t -= firstHalf;
    return base + (t < green ? 0 : t < green + yellow ? 1 : 2);
  }

  /** 更新所有路口的燈號；只有變燈的路口才重新上色 */
  update(time) {
    this.time = time;
    if (!this.lenses) return;
    let changed = false;
    for (const node of this.nodes) {
      const phase = this._phaseAt(node, time);
      if (phase === node.phase) continue;
      node.phase = phase;
      changed = true;
      for (const signal of node.signals) {
        const lit = lampFor(phase, signal.group);
        for (let k = 0; k < 3; k++) this.lenses.setColorAt(signal.lens + k, k === lit ? LENS_ON[k] : LENS_OFF[k]);
      }
    }
    if (changed) this.lenses.instanceColor.needsUpdate = true;
  }

  /** 某個方向的綠燈還剩幾秒（不是綠燈時為 0）；行人用來決定要不要開始過馬路 */
  greenLeft(node, group) {
    if (!node.signalized) return Infinity;
    const { yellow, allRed } = this.timing;
    let t = (this.time + node.signalOffset) % this.cycle;
    if (t < 0) t += this.cycle;
    const local = t - (group === 'ns' ? 0 : this.greenNs + yellow + allRed);
    const green = group === 'ns' ? this.greenNs : this.greenEw;
    return local >= 0 && local < green ? green - local : 0;
  }

  /** [車流] 這個方向是黃燈，或黃燈之後的全紅（橫向還沒變綠燈）：在停止線等著左轉的車可以趁這時候轉過去 */
  clearing(node, group) {
    if (!node.signalized) return false;
    const phase = node.phase < 0 ? this._phaseAt(node, this.time) : node.phase;
    const own = group === 'ns' ? 0 : 3;
    return phase === own + 1 || phase === own + 2;
  }

  /** 某個路口、某個方向（'ns' 南北／'ew' 東西）現在的燈號：'green'｜'yellow'｜'red' */
  state(node, group) {
    if (!node.signalized) return 'green';
    const lit = lampFor(node.phase < 0 ? this._phaseAt(node, this.time) : node.phase, group);
    return lit === GREEN ? 'green' : lit === YELLOW ? 'yellow' : 'red';
  }
}

function lampFor(phase, group) {
  const own = group === 'ns' ? 0 : 3;
  if (phase === own) return GREEN;
  if (phase === own + 1) return YELLOW;
  return RED;
}
