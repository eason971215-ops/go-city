import { wrapAngle } from '../utils/math.js';

/**
 * 四個行駛方向。yaw 是車頭朝這個方向時的角度（和 Vehicle 的座標慣例一致）。
 * group：同一組（南北 ns／東西 ew）的車共用同一個紅綠燈。
 */
export const HEADINGS = {
  N: { dx: 0, dz: -1, yaw: 0, right: 'E', left: 'W', group: 'ns' },
  S: { dx: 0, dz: 1, yaw: Math.PI, right: 'W', left: 'E', group: 'ns' },
  E: { dx: 1, dz: 0, yaw: -Math.PI / 2, right: 'S', left: 'N', group: 'ew' },
  W: { dx: -1, dz: 0, yaw: Math.PI / 2, right: 'N', left: 'S', group: 'ew' },
};

const RIGHT_TURN_RADIUS = 6; // 右轉的轉彎半徑（公尺），從路口前一點點開始轉

/**
 * 道路網：把城市規劃資料（棋盤式道路）整理成車子能用的「車道」與「路口」。
 *
 * 台灣靠右行駛：每條路兩個方向各一條車道，車道中心離道路中線 laneOffset 公尺，
 * 路邊停車格在車道外側。
 *
 *   路口 node { index, i, j, x, z, exits, approaches, signalized }
 *     exits[方向]       從這個路口往那個方向出發的車道
 *     approaches[方向]  往那個方向行駛、開進這個路口的車道
 *     signalized        有沒有紅綠燈（三條路以上交會的路口才有）
 *   車道 lane { index, heading, x0, z0（起點）, x1, z1（終點）, length, from, to（起訖路口）}
 */
export class RoadNetwork {
  constructor(layout, { laneOffset }) {
    const { roadX, roadZ, settings } = layout;
    const half = settings.roadWidth / 2;
    const o = laneOffset;
    this.half = half;
    this.laneOffset = o;
    this.nodes = [];
    this.lanes = [];

    for (let j = 0; j < roadZ.length; j++) {
      for (let i = 0; i < roadX.length; i++) {
        this.nodes.push({
          index: this.nodes.length,
          i,
          j,
          x: roadX[i],
          z: roadZ[j],
          exits: { N: null, S: null, E: null, W: null },
          approaches: { N: null, S: null, E: null, W: null },
          signalized: false,
        });
      }
    }
    const node = (i, j) => this.nodes[j * roadX.length + i];

    // 南北向道路：往北的車道在東側，往南的在西側
    for (let i = 0; i < roadX.length; i++) {
      for (let l = 0; l < roadZ.length - 1; l++) {
        const north = roadZ[l] + half;
        const south = roadZ[l + 1] - half;
        this._addLane('N', roadX[i] + o, south, roadX[i] + o, north, node(i, l + 1), node(i, l));
        this._addLane('S', roadX[i] - o, north, roadX[i] - o, south, node(i, l), node(i, l + 1));
      }
    }
    // 東西向道路：往東的車道在南側，往西的在北側
    for (let j = 0; j < roadZ.length; j++) {
      for (let k = 0; k < roadX.length - 1; k++) {
        const west = roadX[k] + half;
        const east = roadX[k + 1] - half;
        this._addLane('E', west, roadZ[j] + o, east, roadZ[j] + o, node(k, j), node(k + 1, j));
        this._addLane('W', east, roadZ[j] - o, west, roadZ[j] - o, node(k + 1, j), node(k, j));
      }
    }

    for (const n of this.nodes) {
      n.signalized = Object.values(n.approaches).filter(Boolean).length >= 3;
    }
  }

  _addLane(heading, x0, z0, x1, z1, from, to) {
    const lane = { index: this.lanes.length, heading, x0, z0, x1, z1, length: Math.hypot(x1 - x0, z1 - z0), from, to };
    this.lanes.push(lane);
    from.exits[heading] = lane;
    to.approaches[heading] = lane;
    return lane;
  }

  /**
   * 開到路口時決定怎麼走。
   * 有路可以直走時只會直走或右轉（不左轉，就不會和對向直行的車搶道）；
   * 直走沒有路（T 字路口、轉角）時才左轉，這時候沒有對向來車。
   * avoidRight：公車車身太長，右轉會壓到人行道，能不右轉就不右轉。
   */
  chooseNext(lane, rand, avoidRight = false) {
    const node = lane.to;
    const h = HEADINGS[lane.heading];
    const straight = node.exits[lane.heading];
    const right = node.exits[h.right];
    const left = node.exits[h.left];
    if (straight) {
      if (right && !avoidRight && rand.next() < 0.3) return { turn: 'right', lane: right };
      return { turn: 'straight', lane: straight };
    }
    if (right && left) return avoidRight || rand.next() < 0.5 ? { turn: 'left', lane: left } : { turn: 'right', lane: right };
    if (right) return { turn: 'right', lane: right };
    if (left) return { turn: 'left', lane: left };
    // 棋盤式道路不會有死路；萬一真的遇到就迴轉
    const back = node.exits[HEADINGS[h.left].left];
    return { turn: 'left', lane: back ?? lane };
  }

  /**
   * 穿過路口的路徑：直走是一條直線；轉彎是一段和兩條車道都相切的四分之一圓。
   * 回傳離開原車道的點（exit）、進入新車道的點（entry），轉彎時還有圓心與角度。
   */
  connector(from, turn, to) {
    if (turn === 'straight' || from.heading === to.heading) {
      return { arc: false, exitX: from.x1, exitZ: from.z1, entryX: to.x0, entryZ: to.z0, radius: 0 };
    }
    const a = HEADINGS[from.heading];
    const b = HEADINGS[to.heading];
    // 兩條車道中心線的交點
    const cornerX = a.dx === 0 ? from.x1 : to.x0;
    const cornerZ = a.dx === 0 ? to.z0 : from.z1;
    // 左轉從路口邊緣開始轉（大圓）；右轉半徑比較小，在路口前一點點開始轉
    const radius = turn === 'right' ? RIGHT_TURN_RADIUS : this.half + this.laneOffset;
    const exitX = cornerX - a.dx * radius;
    const exitZ = cornerZ - a.dz * radius;
    const entryX = cornerX + b.dx * radius;
    const entryZ = cornerZ + b.dz * radius;
    const cx = exitX + b.dx * radius;
    const cz = exitZ + b.dz * radius;
    const startAngle = Math.atan2(exitZ - cz, exitX - cx);
    const sweep = wrapAngle(Math.atan2(entryZ - cz, entryX - cx) - startAngle);
    return { arc: true, exitX, exitZ, entryX, entryZ, cx, cz, radius, startAngle, sweep };
  }
}
