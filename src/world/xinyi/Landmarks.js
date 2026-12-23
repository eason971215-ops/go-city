import { BoxGeometry, BufferGeometry, CylinderGeometry, DoubleSide, Float32BufferAttribute, Group, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial } from 'three';

/**
 * [地標] 信義區的真實地標建築：取代地圖資料裡一般的方塊大樓，做成看得出來的樣子。
 * （台北 101 在 Taipei101.js。）造型是自己照公開照片的大致比例簡化做的，沒有用別人的模型。
 *
 * 目前有：國父紀念館（寬大的石台階、四周一圈灰色大柱子、金黃色琉璃瓦的大屋頂、屋簷四個角往上翹）。
 */

/** 在地圖資料裡找名字完全一樣的建築，算出它的方向和長寬（用來放自訂模型） */
export function findLandmark(map, name) {
  const b = map.buildings.find((x) => x.name === name && !x.part);
  if (!b) return null;
  const ring = b.ring;
  const n = ring.length / 2;
  // 方向：每條邊的角度以 90° 為週期取平均（4θ 的技巧），長邊權重大
  let c4 = 0;
  let s4 = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = ring[j * 2] - ring[i * 2];
    const dz = ring[j * 2 + 1] - ring[i * 2 + 1];
    const length = Math.hypot(dx, dz);
    const angle = Math.atan2(dz, dx);
    c4 += Math.cos(angle * 4) * length;
    s4 += Math.sin(angle * 4) * length;
  }
  const angle = Math.atan2(s4, c4) / 4;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = ring[i * 2];
    const z = ring[i * 2 + 1];
    const u = x * cos + z * sin;
    const v = -x * sin + z * cos;
    minU = Math.min(minU, u);
    maxU = Math.max(maxU, u);
    minV = Math.min(minV, v);
    maxV = Math.max(maxV, v);
  }
  const cu = (minU + maxU) / 2;
  const cv = (minV + maxV) / 2;
  // 範圍裡面的其他建築（地圖把同一棟分成好幾塊）也一起換掉
  const exclude = new Set([b.id]);
  const hu = (maxU - minU) / 2;
  const hv = (maxV - minV) / 2;
  for (const other of map.buildings) {
    if (other === b) continue;
    const r = other.ring;
    const m = r.length / 2;
    let ox = 0;
    let oz = 0;
    for (let i = 0; i < m; i++) {
      ox += r[i * 2] / m;
      oz += r[i * 2 + 1] / m;
    }
    const u = ox * cos + oz * sin - cu;
    const v = -ox * sin + oz * cos - cv;
    if (Math.abs(u) < hu - 1 && Math.abs(v) < hv - 1) exclude.add(other.id);
  }
  return {
    id: b.id,
    exclude,
    name,
    cx: cu * cos - cv * sin,
    cz: cu * sin + cv * cos,
    hx: (maxU - minU) / 2,
    hz: (maxV - minV) / 2,
    angle,
    height: b.h,
  };
}

/**
 * 國父紀念館。site = findLandmark 的結果；heightAt(x, z) 地面高度。
 * 回傳 { group, collision: [{ cx, cz, hx, hz, angle, y0, y1 }] }
 */
export function buildMemorialHall(site, { heightAt }) {
  const { cx, cz, angle } = site;
  const hx = site.hx;
  const hz = site.hz;
  const ground = heightAt(cx, cz);
  const group = new Group();
  group.name = 'MemorialHall';
  group.position.set(cx, ground, cz);
  group.rotation.y = -angle; // 本地座標：x 沿著建築的第一個方向

  const stone = new MeshStandardMaterial({ color: '#d9d4c8', roughness: 0.85 });
  const wall = new MeshStandardMaterial({ color: '#efe9dc', roughness: 0.8 });
  const glass = new MeshStandardMaterial({ color: '#2a3340', roughness: 0.25, metalness: 0.4, emissive: '#ffcc80', emissiveIntensity: 0.0 });
  const column = new MeshStandardMaterial({ color: '#8d8f93', roughness: 0.7 });
  const beam = new MeshStandardMaterial({ color: '#7a3424', roughness: 0.7 });
  const tile = new MeshStandardMaterial({ color: '#e3ac2c', roughness: 0.45, metalness: 0.15, side: DoubleSide });
  const ridge = new MeshStandardMaterial({ color: '#b9831a', roughness: 0.5, metalness: 0.15 });

  // 1. 石台：寬大的平台，四邊有台階
  const PLINTH = 2.6;
  const plinth = new Mesh(new BoxGeometry(hx * 2, PLINTH + 1, hz * 2), stone);
  plinth.position.y = PLINTH / 2 - 0.5;
  group.add(plinth);
  // 台階：每階 0.43 公尺高（走得上去）、1.1 公尺深，四面都有
  const STEPS = 6;
  const RISE = PLINTH / STEPS;
  const TREAD = 1.1;
  for (let k = 1; k < STEPS; k++) {
    const grow = (STEPS - k) * TREAD;
    const step = new Mesh(new BoxGeometry(hx * 2 + grow * 2, k * RISE + 1, hz * 2 + grow * 2), stone);
    step.position.y = (k * RISE) / 2 - 0.5;
    group.add(step);
  }

  // 2. 主體：比石台內縮，外面一圈柱廊
  const inset = Math.min(hx, hz) * 0.16;
  const bx = hx - inset;
  const bz = hz - inset;
  const COL_H = 17;
  const body = new Mesh(new BoxGeometry((bx - 3.5) * 2, COL_H, (bz - 3.5) * 2), wall);
  body.position.y = PLINTH + COL_H / 2;
  group.add(body);
  // 柱子之間的大玻璃門窗（四面）
  for (const [w, d, x, z, ry] of [
    [(bx - 3.5) * 2 * 0.7, 0.3, 0, bz - 3.5 + 0.05, 0],
    [(bx - 3.5) * 2 * 0.7, 0.3, 0, -(bz - 3.5) - 0.05, 0],
    [(bz - 3.5) * 2 * 0.7, 0.3, bx - 3.5 + 0.05, 0, Math.PI / 2],
    [(bz - 3.5) * 2 * 0.7, 0.3, -(bx - 3.5) - 0.05, 0, Math.PI / 2],
  ]) {
    const pane = new Mesh(new BoxGeometry(w, COL_H * 0.62, d), glass);
    pane.position.set(x, PLINTH + COL_H * 0.36, z);
    pane.rotation.y = ry;
    group.add(pane);
  }

  // 柱子：每一邊一排，大約 7 公尺一根（InstancedMesh：一次畫完）
  const spots = [];
  const along = (len, fixed, horizontal) => {
    const count = Math.max(4, Math.round((len * 2) / 7));
    for (let i = 0; i <= count; i++) {
      const t = -len + (i / count) * len * 2;
      spots.push(horizontal ? [t, fixed] : [fixed, t]);
    }
  };
  along(bx, bz, true);
  along(bx, -bz, true);
  along(bz, bx, false);
  along(bz, -bx, false);
  const columnGeometry = new CylinderGeometry(0.85, 0.95, COL_H, 12);
  const columns = new InstancedMesh(columnGeometry, column, spots.length);
  const m = new Matrix4();
  spots.forEach(([x, z], i) => {
    m.makeTranslation(x, PLINTH + COL_H / 2, z);
    columns.setMatrixAt(i, m);
  });
  group.add(columns);

  // 3. 屋簷下的紅色橫樑
  const BEAM_H = 2.4;
  const beamMesh = new Mesh(new BoxGeometry(bx * 2 + 2.4, BEAM_H, bz * 2 + 2.4), beam);
  beamMesh.position.y = PLINTH + COL_H + BEAM_H / 2;
  group.add(beamMesh);

  // 4. 大屋頂：從屋簷往上收到屋脊，四個角往上翹
  const eaveY = PLINTH + COL_H + BEAM_H;
  const totalH = Math.max(site.height ?? 30, 28);
  const roof = buildCurvedRoof({ ex: bx + 7, ez: bz + 7, rx: bx * 0.35, rz: bz * 0.35, y0: eaveY, y1: totalH, lift: 4.5 });
  const roofMesh = new Mesh(roof, tile);
  group.add(roofMesh);
  // 屋脊
  const ridgeMesh = new Mesh(new BoxGeometry(bx * 0.7 + 1, 1.6, bz * 0.7 + 1), ridge);
  ridgeMesh.position.y = totalH + 0.6;
  group.add(ridgeMesh);
  // 屋頂中間再高起一層（正面的大屋頂更有氣勢）
  const top = buildCurvedRoof({ ex: bx * 0.42, ez: bz * 0.42, rx: bx * 0.12, rz: bz * 0.12, y0: totalH + 1.2, y1: totalH + 6, lift: 1.6 });
  group.add(new Mesh(top, tile));

  for (const mesh of group.children) {
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  }
  group.updateMatrixWorld(true);

  return {
    group,
    glass, // 晚上亮燈（由 update 調整）
    // 台階和石台的「地面」：走上去的高度（給 collision.addSurface）
    surface: (x, z, maxTop) => {
      const dx = x - cx;
      const dz = z - cz;
      const u = dx * Math.cos(angle) + dz * Math.sin(angle);
      const v = -dx * Math.sin(angle) + dz * Math.cos(angle);
      const out = Math.max(Math.abs(u) - hx, Math.abs(v) - hz);
      const level = out <= 0 ? STEPS : STEPS - Math.ceil(out / TREAD);
      if (level <= 0) return -Infinity;
      const y = ground + level * RISE;
      return y <= maxTop ? y : -Infinity;
    },
    collision: [
      { cx, cz, hx: bx - 3.2, hz: bz - 3.2, angle, y0: ground - 1, y1: ground + totalH, kind: 'building' },
    ],
  };
}

/**
 * 中式屋頂：下緣是屋簷（ex × ez 的長方形，高度 y0），往上收到屋脊（rx × rz，高度 y1）。
 * 每條屋簷中間低、兩端（四個角）往上翹 lift 公尺；屋面中間微微往下凹，看起來比較柔。
 */
function buildCurvedRoof({ ex, ez, rx, rz, y0, y1, lift }) {
  const SEG = 16; // 每條屋簷切幾段
  const ROWS = 6; // 從屋簷到屋脊切幾層
  const positions = [];
  const corner = (t) => Math.pow(Math.abs(t * 2 - 1), 3) * lift; // t 0～1：兩端翹起
  // 四個面：每個面從屋簷的一條邊收到屋脊的對應邊
  const faces = [
    [[-ex, ez], [ex, ez], [-rx, rz], [rx, rz]],
    [[ex, ez], [ex, -ez], [rx, rz], [rx, -rz]],
    [[ex, -ez], [-ex, -ez], [rx, -rz], [-rx, -rz]],
    [[-ex, -ez], [-ex, ez], [-rx, -rz], [-rx, rz]],
  ];
  for (const [a, b, c, d] of faces) {
    const point = (t, s) => {
      // s 0（屋簷）→ 1（屋脊）
      const lx = a[0] + (b[0] - a[0]) * t;
      const lz = a[1] + (b[1] - a[1]) * t;
      const ux = c[0] + (d[0] - c[0]) * t;
      const uz = c[1] + (d[1] - c[1]) * t;
      const x = lx + (ux - lx) * s;
      const z = lz + (uz - lz) * s;
      const sag = Math.sin(s * Math.PI) * -1.2; // 屋面微微往下凹
      const y = y0 + (y1 - y0) * Math.pow(s, 0.85) + corner(t) * (1 - s) + sag;
      return [x, y, z];
    };
    for (let i = 0; i < SEG; i++) {
      for (let r = 0; r < ROWS; r++) {
        const t0 = i / SEG;
        const t1 = (i + 1) / SEG;
        const s0 = r / ROWS;
        const s1 = (r + 1) / ROWS;
        const p00 = point(t0, s0);
        const p10 = point(t1, s0);
        const p01 = point(t0, s1);
        const p11 = point(t1, s1);
        positions.push(...p00, ...p11, ...p10, ...p00, ...p01, ...p11);
      }
    }
  }
  // 屋簷下面的底板（從下面看不會是空的）
  const underside = [
    [-ex, ez], [ex, ez], [ex, -ez], [-ex, -ez],
  ].map(([x, z]) => [x, y0 + 0.05, z]);
  positions.push(...underside[0], ...underside[2], ...underside[1], ...underside[0], ...underside[3], ...underside[2]);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return geometry;
}

