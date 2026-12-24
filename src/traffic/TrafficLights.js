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
import { ON_GROUND } from '../world/region/lowDecks.js';
import { alignFeeders, syncNearby } from './signalPlan.js';

const CORNER_INSET = 0.6; // 燈桿離兩邊路緣的距離
const POLE_HEIGHT = 5.6;
const ARM_Y = 5.4; // 橫桿高度
const HEAD_Y = 5.1; // 燈箱中心高度（掛在橫桿下方）
const LENS_SPACING = 0.42; // 三個燈之間的距離
const LENS_RADIUS = 0.15; // 燈面半徑（比真實的大一點，遠遠的也看得清楚）
const LENS_Z = 0.142; // 燈面在燈箱前方的位置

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
  /** low：[北台灣] 離地不高的橋面（LowDecks），燈桿不能從橋面穿出來 */
  constructor({ scene, network, collision, heightAt, timing, seed, low = null }) {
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
      syncNearby(this, network);
      alignFeeders(this, network);
      const placements = network.signalPlacements(heightAt);
      armLength = placements.armLength;
      for (const p of placements.list) {
        if (low?.covers(p.x, p.z, POLE_HEIGHT + 0.4, 0.3, ON_GROUND)) continue;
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
    this.collision = collision;
    this.armLength = armLength;
    this.bodyMaterial = new MeshStandardMaterial({ color: '#2f3439', metalness: 0.5, roughness: 0.5 });
    // 燈面不受光線影響，白天晚上都看得清楚
    this.lensMaterial = new MeshBasicMaterial({ color: '#ffffff', toneMapped: false });
    this.bodyModel = createSignalGeometry(armLength);
    this.lensModel = new CircleGeometry(LENS_RADIUS, 14);
    this.banks = []; // 一批一批的燈桿：信義區一批；[北台灣] 每一格街道幾批（addBank、removeBank）
    if (signals.length === 0) return;
    const bank = this.addBank(this.nodes, signals);
    this.bodies = bank.bodies;
    this.lenses = bank.lenses;
  }

  /**
   * 立一批燈桿：nodes 有紅綠燈的路口（node.signals 已經放好）、signals [{ group, x, y, z, yaw, lens }]。
   * boxes：碰撞方塊也記到這個陣列（街道拆掉時一起拿掉）
   */
  addBank(nodes, signals, boxes = null) {
    const { armLength, collision } = this;
    const group = new Group();
    const bodies = new InstancedMesh(this.bodyModel, this.bodyMaterial, signals.length);
    const lenses = new InstancedMesh(this.lensModel, this.lensMaterial, signals.length * 3);
    bodies.name = 'TrafficLightPoles';
    lenses.name = 'TrafficLightLenses';

    signals.forEach((signal, i) => {
      _position.set(signal.x, signal.y, signal.z);
      _rotation.setFromAxisAngle(UP, signal.yaw);
      _matrix.compose(_position, _rotation, ONE);
      bodies.setMatrixAt(i, _matrix);
      for (let k = 0; k < 3; k++) {
        _offset.makeTranslation(-armLength + (k - 1) * LENS_SPACING, HEAD_Y, LENS_Z);
        _lens.multiplyMatrices(_matrix, _offset);
        lenses.setMatrixAt(signal.lens + k, _lens);
        lenses.setColorAt(signal.lens + k, LENS_OFF[k]);
      }
      const box = collision.addBox(signal.x - 0.16, signal.y, signal.z - 0.16, signal.x + 0.16, signal.y + POLE_HEIGHT, signal.z + 0.16, 'trafficLight');
      boxes?.push(box);
    });

    bodies.castShadow = true;
    bodies.receiveShadow = true;
    for (const mesh of [bodies, lenses]) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      group.add(mesh);
    }
    this.root.add(group);
    for (const node of nodes) node.phase = -1; // 下一次 update 上色
    const bank = { nodes, bodies, lenses, group };
    this.banks.push(bank);
    return bank;
  }

  /** 拆掉一批燈桿（碰撞方塊由給 boxes 的人拿掉） */
  removeBank(bank) {
    const i = this.banks.indexOf(bank);
    if (i < 0) return;
    this.banks.splice(i, 1);
    this.root.remove(bank.group);
    bank.bodies.dispose(); // 模型、材質是共用的
    bank.lenses.dispose();
    for (const node of bank.nodes) {
      node.signals = [];
      node.phase = -1; // 沒有燈桿的路口：要用的時候再算
    }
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
    for (const { nodes, lenses } of this.banks) {
      let changed = false;
      for (const node of nodes) {
        const phase = this._phaseAt(node, time);
        if (phase === node.phase) continue;
        node.phase = phase;
        changed = true;
        for (const signal of node.signals) {
          const lit = lampFor(phase, signal.group);
          for (let k = 0; k < 3; k++) lenses.setColorAt(signal.lens + k, k === lit ? LENS_ON[k] : LENS_OFF[k]);
        }
      }
      if (changed) lenses.instanceColor.needsUpdate = true;
    }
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
