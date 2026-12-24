/**
 * 開發用測試小工具（不會被打包進遊戲）：檢查信義區的路和外面的北台灣有沒有接好。
 * 改過 cutRoads.js、streetWindow.js、RegionLanes.js，或重新產生 public/data/north 之後跑一次。
 *
 * 用法（開發伺服器開著時，在測試分頁 `?save=memory` 的主控台）：
 *   const b = await import('/tools/north/border-harness.js');
 *   b.scan();      // 把整個信義區走一遍，約 2 分鐘
 *   b.report();    // 看結果：沒接 = 外面沒有路接上來；到底 = 大馬路到這裡沒有路；進不來 = 大馬路從這裡憑空開始；停住 = NPC 車會開過來停在這裡
 */
const STEP = 700; // 每隔幾公尺站一次（街道細節載入到 520 公尺）
const NEAR = 480;
const TURN_BACK = -0.737; // 比這個還往回轉的不算下一段路（和 OsmRoadNetwork 的迴轉一樣）
const MAIN = 3; // 只看 tertiary 以上的路

const game = () => window.__GO_CITY__;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const found = { done: 0, all: 0, nodes: new Set(), gates: new Set(), bad: new Map() };

/** 跑 n 格，不畫 */
function run(n) {
  const g = game();
  const draw = g.renderer.render;
  g.renderer.render = () => {};
  try {
    for (let i = 0; i < n; i++) g._frame();
  } finally {
    g.renderer.render = draw;
  }
}

/** 站到 (x, z)，等那附近的格子、街道都載入好 */
async function stand(x, z) {
  const g = game();
  const { streets } = g.world.region;
  g._placePlayer({ x, y: g.world.groundHeightAt(x, z), z, yaw: 0 });
  for (let i = 0; i < 900; i++) {
    run(1);
    await sleep(12);
    const loading = [...g.world.region.tiles.values()].some((t) => t.state === 'loading') || [...streets.tiles.values()].some((t) => t.state !== 'ready' && t.state !== 'failed');
    if (!loading && !streets.job && i > 40) return;
  }
}

const place = (n) => `${Math.round(n.x)},${Math.round(n.z)}`;
const follows = (a, b) => a.edge !== b.edge && a.tx1 * b.tx0 + a.tz1 * b.tz0 > TURN_BACK;
const counts = (lane) => lane.ai && !lane.k && !lane.shut && lane.rank >= MAIN;

function look(x, z) {
  const g = game();
  const c = g.world.region.core;
  const nodes = new Set([...g.roads.region.nodes.values(), ...g.traffic.network.gates.map((q) => q.node)]);
  for (const n of nodes) {
    const far = Math.hypot(n.x - x, n.z - z);
    if (far > NEAR || n.x < c.minX - 120 || n.x > c.maxX + 120 || n.z < c.minZ - 120 || n.z > c.maxZ + 120) continue;
    if (n.gate) {
      if (![...n.exits, ...n.approaches].some((lane) => lane.tile)) {
        if (far < 300) found.bad.set(`沒接 ${place(n)}`, `${n.approaches.length} 進 ${n.exits.length} 出`);
        continue;
      }
      found.bad.delete(`沒接 ${place(n)}`);
      found.gates.add(place(n));
    } else if (n.exits.length < n.total) continue; // 隔壁的格子還沒載入
    found.nodes.add(place(n));
    const where = `${place(n)}${n.raised ? '（高架）' : ''}`;
    const name = (lane) => `${lane.edge.name || lane.edge.kind || ''} 長 ${Math.round(lane.length)}`;
    for (const lane of n.approaches) if (counts(lane) && (lane.tile || lane.core) && !n.exits.some((e) => e.ai && follows(lane, e))) found.bad.set(`到底 ${where}`, name(lane));
    for (const lane of n.approaches) if (lane.ai && lane.core && !n.exits.some((e) => e.ai && e.core && follows(lane, e))) found.bad.set(`停住 ${where}`, name(lane));
    for (const lane of n.exits) if (counts(lane) && !n.approaches.some((e) => e.ai && follows(e, lane))) found.bad.set(`進不來 ${where}`, name(lane));
  }
}

export async function scan() {
  const c = game().world.region.core;
  const spots = [];
  for (let x = c.minX; x < c.maxX + STEP; x += STEP) for (let z = c.minZ; z < c.maxZ + STEP; z += STEP) spots.push([Math.min(x, c.maxX), Math.min(z, c.maxZ)]);
  found.done = 0;
  found.all = spots.length;
  for (const set of [found.nodes, found.gates, found.bad]) set.clear();
  for (const [x, z] of spots) {
    await stand(x, z);
    look(x, z);
    found.done++;
  }
  return report();
}

export const report = () => ({ 跑了: `${found.done}/${found.all}`, 路口: found.nodes.size, 接點: `${found.gates.size}/${game().traffic.network.gates.length}`, 有問題: [...found.bad] });
