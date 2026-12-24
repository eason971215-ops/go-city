// [車流] 紅綠燈的時間安排：離得很近的路口一起變燈、只通到下一個路口的小路跟著出口變燈。
// 信義區（TrafficLights）和北台灣的街道（背景執行緒 streetBuild.js）都用這裡的規則。
// plan：{ nodes 有紅綠燈的路口, timing, greenNs, greenEw, cycle }；結果寫在 node.signalOffset、lane.group、node.feeder

const SYNC_LINK = 30; // [車流] 兩個紅綠燈路口之間的車道比這個短（公尺）：同一條路一起變燈
const GATE_LINK = 45; // [北台灣] 信義區邊界兩邊的路口（中間隔著一座高架橋）：這麼近就一起變燈

/**
 * [車流] 離得很近的紅綠燈路口（中間那段車道不到 SYNC_LINK 公尺）：同一條路在兩個路口一起變綠燈。
 * 以前每個路口的週期隨便錯開：信義路四段 × 光復南路473巷11弄離信義路 × 基隆路只有 8 公尺，
 * 往東的綠燈兩個路口只重疊 4 秒，一個週期只開得過幾台車，後面的車排到小路口裡塞住
 */
export function syncNearby(plan, network) {
  if (!network.lanes || !network.groupFor) return;
  const { yellow, allRed } = plan.timing;
  const half = plan.greenNs + yellow + allRed; // 一個週期裡 'ew' 綠燈比 'ns' 綠燈晚多久開始
  const links = new Map(); // 路口 → [{ node: 相連的路口, shift: 它的 signalOffset 要多加多少 }]
  const link = (a, b, shift) => {
    if (!links.has(a)) links.set(a, []);
    links.get(a).push({ node: b, shift });
  };
  for (const lane of network.lanes) {
    const a = lane.from;
    const b = lane.to;
    if (a === b || !a.signalized || !b.signalized || lane.length > SYNC_LINK) continue;
    const ga = feederGroup(network, a, lane); // 這段車道在 a 跟著哪一組燈
    const gb = lane.group ?? network.groupFor(b, lane.tx1, lane.tz1); // 開到 b 時屬於哪一組燈
    const shift = ga === gb ? 0 : ga === 'ns' ? half : -half;
    link(a, b, shift);
    link(b, a, -shift);
  }
  const done = new Set();
  for (const start of plan.nodes) {
    if (done.has(start) || !links.has(start)) continue;
    done.add(start);
    const queue = [start];
    while (queue.length > 0) {
      const a = queue.shift();
      for (const { node: b, shift } of links.get(a)) {
        if (done.has(b)) continue;
        done.add(b);
        b.signalOffset = (((a.signalOffset + shift) % plan.cycle) + plan.cycle) % plan.cycle;
        queue.push(b);
      }
    }
  }
  plan.synced = done.size; // 一起變燈的路口有幾個（測試用）
}

// [車流] 這段短車道在 a 主要是哪一組燈的車開進來：直走開進來的那條路；沒有直走的，就是等級最高的那條路。
// 照這段車道自己的方向算的話：基隆路一段往南在松壽路口只能轉進松壽路（轉彎），21 公尺的車道會被算成另一組，
// 基隆路綠燈時 21 公尺外松壽路那邊永遠是紅燈，基隆路往南會排好幾百公尺
function feederGroup(network, a, lane) {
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
}

/**
 * [北台灣] 信義區邊界兩邊離得很近的紅綠燈路口（建國高架橋下，忠孝東路、仁愛路、信義路…：信義區這邊和外面那邊各有一個路口）：
 * 外面的跟著信義區的一起變燈，連著它的路口也一起移。以前兩邊各變各的，綠燈開過第一個路口就停在橋下，把第一個路口塞住。
 * 外面的燈號時間由位置決定（node.ownOffset），每載入一格都重新對一次，結果每個玩家都一樣。回傳對了幾個路口
 */
export function syncGates(plan, network) {
  const { yellow, allRed } = plan.timing;
  const half = plan.greenNs + yellow + allRed;
  const wrap = (t) => ((t % plan.cycle) + plan.cycle) % plan.cycle;
  const done = new Set();
  const follow = (node, offset) => {
    if (done.has(node)) return;
    done.add(node);
    const delta = offset - node.ownOffset;
    for (const queue = [node]; queue.length; ) {
      const a = queue.pop();
      a.signalOffset = wrap(a.ownOffset + delta);
      for (const lane of [...a.exits, ...a.approaches]) {
        const b = lane.from === a ? lane.to : lane.from;
        if (!lane.tile || lane.length > SYNC_LINK || !b.signalized || b.ownOffset === undefined || done.has(b)) continue;
        done.add(b);
        queue.push(b);
      }
    }
  };
  const near = (a, b) => a.length + b.length < GATE_LINK && a.tx1 * b.tx0 + a.tz1 * b.tz0 > 0.8;
  for (const { node: gate } of network.gates) {
    if (gate.signalized) continue;
    for (const inn of gate.approaches) {
      for (const out of gate.exits) {
        if (!inn.tile === !out.tile || !inn.from.signalized || !out.to.signalized || !near(inn, out)) continue;
        // 開出去、開進來：車子先經過 inn.from，再到 out.to；兩邊都算出外面那個路口要多加多少
        const shift = (ga, gb) => (ga === gb ? 0 : ga === 'ns' ? half : -half);
        const s = shift(feederGroup(network, inn.from, inn), out.group);
        if (out.tile) follow(out.to, inn.from.signalOffset + s);
        else follow(inn.from, out.to.signalOffset - s);
      }
    }
  }
  return done.size;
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
export function alignFeeders(plan, network) {
  const { yellow, allRed } = plan.timing;
  const cycle = plan.cycle;
  const start = { ns: 0, ew: plan.greenNs + yellow + allRed };
  const length = { ns: plan.greenNs, ew: plan.greenEw };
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
  for (const node of plan.nodes) {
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
  plan.aligned = aligned; // 改了幾個方向（測試用）
}
