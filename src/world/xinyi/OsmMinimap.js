const COLORS = {
  outside: '#2f3a30',
  ground: '#5c626a',
  hill: 'rgba(70, 118, 62, 0.85)',
  park: '#4c7a44',
  water: '#3f6f8f',
  parking: '#555b63',
  sidewalk: '#7d838b',
  road: '#3a3f47',
  major: '#40454e',
  centerLine: 'rgba(255, 205, 80, 0.45)',
  building: '#a7afba',
  buildingEdge: '#80878f',
  tall: '#c3cad4',
};

/**
 * 小地圖用的信義區俯視圖（遊戲開始時畫一次）：山坡、公園、水池、道路、建築。
 * 回傳 { image, scale, margin }：每公尺 scale 個像素，地圖範圍外留 margin 公尺。
 */
export function drawXinyiMinimap(map, graph, { scale = 1, margin = 160 } = {}) {
  const { bounds } = map;
  const width = Math.ceil((bounds.maxX - bounds.minX + margin * 2) * scale);
  const height = Math.ceil((bounds.maxZ - bounds.minZ + margin * 2) * scale);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.translate(margin - bounds.minX, margin - bounds.minZ);

  ctx.fillStyle = COLORS.outside;
  ctx.fillRect(bounds.minX - margin, bounds.minZ - margin, width / scale, height / scale);
  ctx.fillStyle = COLORS.ground;
  ctx.fillRect(bounds.minX, bounds.minZ, bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ);

  // 山坡（象山、四獸山）
  const step = 10;
  ctx.fillStyle = COLORS.hill;
  for (let z = bounds.minZ; z < bounds.maxZ; z += step) {
    for (let x = bounds.minX; x < bounds.maxX; x += step) {
      if (map.terrainHeight(x + step / 2, z + step / 2) > 5) ctx.fillRect(x, z, step + 0.5, step + 0.5);
    }
  }

  const fillRing = (ring) => {
    ctx.beginPath();
    for (let i = 0; i < ring.length; i += 2) {
      if (i === 0) ctx.moveTo(ring[i], ring[i + 1]);
      else ctx.lineTo(ring[i], ring[i + 1]);
    }
    ctx.closePath();
  };
  for (const area of map.areas) {
    const color = area.kind === 'water' ? COLORS.water : area.kind === 'parking' ? COLORS.parking : area.kind === 'dirt' || area.kind === 'campus' ? null : COLORS.park;
    if (!color) continue;
    ctx.fillStyle = color;
    fillRing(area.ring);
    ctx.fill();
  }

  // [交通] 機場：草地、停機坪、滑行道、跑道（地圖資料有 aeroways 才畫）
  const aero = map.aeroways;
  if (aero) {
    ctx.fillStyle = '#b7c99a';
    for (const ring of aero.boundary) {
      fillRing(ring);
      ctx.fill();
    }
    ctx.fillStyle = '#c9cacb';
    for (const area of aero.areas) {
      fillRing(area.ring);
      ctx.fill();
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    for (const kind of ['taxiway', 'stopway', 'runway']) {
      ctx.strokeStyle = kind === 'runway' ? '#55585c' : '#8a8c90';
      for (const line of aero.lines) {
        if (line.kind !== kind) continue;
        ctx.lineWidth = line.width;
        ctx.beginPath();
        for (let i = 0; i < line.pts.length; i += 2) {
          if (i === 0) ctx.moveTo(line.pts[i], line.pts[i + 1]);
          else ctx.lineTo(line.pts[i], line.pts[i + 1]);
        }
        ctx.stroke();
      }
    }
  }

  // 道路：先畫人行道（比較寬），再畫路面，最後畫主要道路的中線
  const trace = (e) => {
    const { x, z, count } = e.line;
    ctx.beginPath();
    ctx.moveTo(x[0], z[0]);
    for (let i = 1; i < count; i++) ctx.lineTo(x[i], z[i]);
  };
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const e of graph.edges) {
    const walk = Math.max(e.left?.kind === 'sidewalk' ? e.left.width : 0, e.right?.kind === 'sidewalk' ? e.right.width : 0);
    if (walk <= 0) continue;
    ctx.strokeStyle = COLORS.sidewalk;
    ctx.lineWidth = (e.half + walk) * 2;
    trace(e);
    ctx.stroke();
  }
  for (const e of graph.edges) {
    ctx.strokeStyle = e.rank >= 4 ? COLORS.major : COLORS.road;
    ctx.lineWidth = Math.max(3, e.half * 2);
    trace(e);
    ctx.stroke();
  }
  ctx.strokeStyle = COLORS.centerLine;
  ctx.lineWidth = 0.8;
  for (const e of graph.edges) {
    if (e.rank < 3 || e.oneway || e.internal) continue;
    trace(e);
    ctx.stroke();
  }

  // 建築
  ctx.lineWidth = 0.6;
  for (const b of map.buildings) {
    if (b.part === 1 || b.minH > 3) continue;
    fillRing(b.ring);
    ctx.fillStyle = b.h > 60 ? COLORS.tall : COLORS.building;
    ctx.fill();
    ctx.strokeStyle = COLORS.buildingEdge;
    ctx.stroke();
  }
  return { image: canvas, scale, margin };
}
