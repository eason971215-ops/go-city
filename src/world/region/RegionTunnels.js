import { CanvasTexture, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, RepeatWrapping, SRGBColorSpace } from 'three';
import { geometryOf } from './regionGeometry.js';
import { FloorIndex, FLOOR_STRIDE, ROOF } from './tunnelShape.js';

/**
 * [北台灣隧道] 主執行緒的部分：隧道裡面的材質、玩家和車子在隧道裡站在哪個高度、附近的燈。
 * 形狀由背景執行緒（tunnelMesh.js）算好，跟著地圖的格子載入、拆掉。
 *
 * 高度的規則（heightAt 的 maxTop：人、車能踏上去的最高高度）：
 *   - 露天的引道：地面挖開了，一律是引道的路面
 *   - 有蓋子的隧道：人在隧道裡面（maxTop 在路面和天花板之間）才是隧道的路面，不然是上面的地面
 */
const EDGE = 15; // 隧道可能伸到隔壁那一格多遠（公尺）
const DAY_EXPOSURE = 0.6; // DayNight.js 中午的曝光

export class RegionTunnels {
  constructor(region) {
    this.region = region;
    this.tiles = new Map(); // 格子的 key → { index, lamps, t }
    // 隧道裡面一直是亮的（日光燈），不受太陽、天氣影響
    this.floorMaterial = new MeshBasicMaterial({ map: region.world.textures.asphalt, fog: false });
    this.shellMaterial = new MeshBasicMaterial({ map: shellTexture(region.world.anisotropy ?? 1), vertexColors: true, fog: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
    this.concreteMaterial = new MeshStandardMaterial({ map: concreteTexture(region.world.anisotropy ?? 1), vertexColors: true, roughness: 0.92 });
    // 白天、晚上的曝光不一樣：隧道裡面看起來要一樣亮
    this._expose = (renderer) => {
      const k = DAY_EXPOSURE / Math.max(0.1, renderer.toneMappingExposure);
      this.floorMaterial.color.setRGB(1.25 * k, 1.17 * k, 1.02 * k); // 燈光照亮的柏油路
      this.shellMaterial.color.setRGB(k, k, k);
    };
  }

  /** 一格載入了 */
  add(key, t, msg, group) {
    for (const [data, material, name, cast] of [[msg.tunnelFloor, this.floorMaterial, 'TunnelFloor', false], [msg.tunnelShell, this.shellMaterial, 'TunnelShell', true], [msg.tunnelConcrete, this.concreteMaterial, 'TunnelConcrete', true]]) {
      if (!data) continue;
      const mesh = new Mesh(geometryOf(data), material);
      mesh.name = name;
      mesh.castShadow = cast; // 太陽照不進來
      mesh.receiveShadow = material === this.concreteMaterial;
      if (material !== this.concreteMaterial) mesh.onBeforeRender = this._expose;
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    }
    if (!msg.floors.length) return;
    const { size } = this.region;
    const lamps = msg.tunnelLamps;
    for (let k = 0; k < lamps.length; k += 3) {
      lamps[k] += t.i * size;
      lamps[k + 2] += t.j * size;
    }
    this.tiles.set(key, { index: new FloorIndex(msg.floors, t.i * size, t.j * size), lamps, t, signs: this._signs(t, group) });
  }

  remove(key) {
    for (const { material, geometry } of this.tiles.get(key)?.signs ?? []) {
      geometry.dispose();
      material.map.dispose();
      material.dispose();
    }
    this.tiles.delete(key);
  }

  /** 洞口上面的名牌（manifest.json 的 tunnelNames：[x, z, 洞口上緣多高, 朝外的方向 x, z, 半寬, 名字]） */
  _signs(t, group) {
    const { size } = this.region;
    const list = [];
    for (const [x, z, top, dx, dz, half, name] of this.region.m.tunnelNames ?? []) {
      if (Math.floor(x / size) !== t.i || Math.floor(z / size) !== t.j) continue;
      const map = plateTexture(name, /地下道/.test(name));
      const height = Math.min(0.95, ((half * 2 - 0.4) * map.image.height) / map.image.width);
      const material = new MeshStandardMaterial({ map, roughness: 0.55, metalness: 0.1, emissive: '#ffffff', emissiveMap: map, emissiveIntensity: 0.12 });
      const mesh = new Mesh(new PlaneGeometry((height * map.image.width) / map.image.height, height), material);
      mesh.name = 'TunnelName';
      mesh.position.set(x - t.i * size + dx * 0.05, top + 0.63, z - t.j * size + dz * 0.05);
      mesh.rotation.y = Math.atan2(dx, dz);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      group.add(mesh);
      list.push(mesh);
    }
    return list;
  }

  /** 對 (x, z) 附近每一格的隧道呼叫 fn(rec) */
  _around(x, z, reach, fn) {
    const { size } = this.region;
    for (const rec of this.tiles.values()) {
      const x0 = rec.t.i * size;
      const z0 = rec.t.j * size;
      if (x > x0 - reach && x < x0 + size + reach && z > z0 - reach && z < z0 + size + reach) fn(rec);
    }
  }

  /** 這一點的「地面」：ground 是原本的地形 */
  heightAt(x, z, maxTop, ground) {
    if (!this.tiles.size) return ground;
    let open = -Infinity;
    let inside = -Infinity;
    let roof = -Infinity;
    this._around(x, z, EDGE, ({ index }) =>
      index.each(x, z, (h, clear) => {
        if (clear === 0) open = Math.max(open, h);
        else {
          const high = Math.abs(clear); // 負的：頂露在外面，地面也挖開了
          if (maxTop >= h - 0.5 && maxTop < h + high + 0.3 && (clear < 0 || maxTop < ground - 0.3)) inside = Math.max(inside, h);
          else if (clear < 0) roof = Math.max(roof, h + high + ROOF);
        }
      }),
    );
    if (inside > -Infinity) return inside;
    if (open > -Infinity) return open;
    return roof > -Infinity ? Math.min(ground, roof) : ground;
  }

  /** (x, z) 在露天的引道裡（地面挖開了：沒有人行道，也不能把人傳送到這裡） */
  openAt(x, z) {
    let open = false;
    if (this.tiles.size) this._around(x, z, EDGE, ({ index }) => index.each(x, z, (h, clear) => clear === 0 && (open = true)));
    return open;
  }

  /** (x, y, z) 在有蓋子的隧道裡面嗎：回傳路面高度，不在就是 null */
  tubeAt(x, y, z) {
    let floor = null;
    if (!this.tiles.size) return null;
    this._around(x, z, EDGE, ({ index }) =>
      index.each(x, z, (h, clear) => {
        if (clear !== 0 && y > h - 1 && y < h + Math.abs(clear) + 0.2) floor = h;
      }),
    );
    return floor;
  }

  /** (x, z) 附近的燈：visit(Float32Array [x, y, z, …]) */
  lampsNear(x, z, reach, visit) {
    this._around(x, z, reach, ({ lamps }) => lamps.length && visit(lamps));
  }

  /** 除錯、測試用：每一段 [x0, z0, x1, z1, 路面高度 ×2, 半寬, 裡面多高, …] */
  segments() {
    const out = [];
    for (const { index } of this.tiles.values()) for (let k = 0; k < index.segs.length; k += FLOOR_STRIDE) out.push(index.segs.subarray(k, k + FLOOR_STRIDE));
    return out;
  }
}

/**
 * 隧道裡面的圖：橫的 12 公尺一個循環；直的 0～0.5 是牆（底到頂）、0.5～0.94 是天花板（牆邊到正中間）、最上面全白（標線用）。
 * 牆的下半部是淺色的面板、上半部是水泥；天花板兩邊各一排燈。
 */
function shellTexture(anisotropy) {
  const W = 1024;
  const H = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const y = (v) => H - v * H; // v 往上，畫布往下
  const band = (v0, v1, style) => {
    ctx.fillStyle = style;
    ctx.fillRect(0, y(v1), W, y(v0) - y(v1));
  };
  const rand = random(97);
  // 牆
  band(0, 0.5, '#8b857a');
  const panel = ctx.createLinearGradient(0, y(0.07), 0, y(0.34));
  panel.addColorStop(0, '#a9a397');
  panel.addColorStop(1, '#d5cfc1');
  band(0.07, 0.34, panel);
  band(0, 0.07, '#4e4b46'); // 路緣、髒污
  band(0.34, 0.352, '#c98a2f'); // 一條橘色的線
  ctx.strokeStyle = 'rgba(60,56,48,0.35)'; // 面板的接縫
  ctx.lineWidth = 2;
  for (let k = 0; k <= 8; k++) {
    ctx.beginPath();
    ctx.moveTo((k / 8) * W, y(0.07));
    ctx.lineTo((k / 8) * W, y(0.34));
    ctx.stroke();
  }
  for (const v of [0.16, 0.25]) {
    ctx.beginPath();
    ctx.moveTo(0, y(v));
    ctx.lineTo(W, y(v));
    ctx.stroke();
  }
  // 天花板：水泥，越往中間越暗
  const lid = ctx.createLinearGradient(0, y(0.5), 0, y(0.94));
  lid.addColorStop(0, '#8d8778');
  lid.addColorStop(0.45, '#6f6a60');
  lid.addColorStop(1, '#59554d');
  band(0.5, 0.94, lid);
  // 每 12 公尺一道施工縫
  ctx.fillStyle = 'rgba(40,38,34,0.32)';
  ctx.fillRect(0, y(0.94), 3, y(0) - y(0.94));
  // 水痕、髒污（上下左右接得起來）
  for (let k = 0; k < 260; k++) {
    const px = rand() * W;
    const pv = 0.36 + rand() * 0.56;
    const w = 4 + rand() * 26;
    const h = 20 + rand() * 90;
    ctx.fillStyle = `rgba(${rand() < 0.5 ? '30,28,24' : '200,190,170'},${0.03 + rand() * 0.05})`;
    ctx.fillRect(px, y(pv), w, h);
    if (px + w > W) ctx.fillRect(px - W, y(pv), w, h);
  }
  // 燈：每 6 公尺一盞日光燈，燈的下面比較亮
  for (const cx of [0.25, 0.75]) {
    const glow = ctx.createRadialGradient(cx * W, y(0.6), 10, cx * W, y(0.6), 330);
    glow.addColorStop(0, 'rgba(255,238,200,0.62)');
    glow.addColorStop(0.35, 'rgba(255,232,190,0.26)');
    glow.addColorStop(1, 'rgba(255,230,190,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, y(0.94), W, y(0) - y(0.94));
    ctx.fillStyle = '#3f3c36';
    ctx.fillRect(cx * W - 122, y(0.628), 244, y(0.59) - y(0.628));
    ctx.fillStyle = '#fffaf0';
    ctx.fillRect(cx * W - 114, y(0.622), 228, y(0.596) - y(0.622));
  }
  band(0.95, 1, '#ffffff');
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.anisotropy = anisotropy;
  return texture;
}

/** 隧道名牌：山裡的隧道是深色石板配金字，車行地下道是綠底白字 */
function plateTexture(name, green) {
  const H = 128;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = '900 84px "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif';
  ctx.font = font;
  const gap = 12;
  const chars = [...name];
  const widths = chars.map((c) => ctx.measureText(c).width);
  canvas.width = Math.ceil(widths.reduce((a, b) => a + b, 0) + gap * (chars.length - 1) + 76);
  canvas.height = H;
  ctx.fillStyle = green ? '#0c5a43' : '#2b2e2d';
  ctx.fillRect(0, 0, canvas.width, H);
  ctx.strokeStyle = green ? '#e9efe9' : '#a98d4a';
  ctx.lineWidth = 5;
  ctx.strokeRect(8, 8, canvas.width - 16, H - 16);
  ctx.font = font;
  ctx.fillStyle = green ? '#f4f7f2' : '#e6c878';
  ctx.textBaseline = 'middle';
  let x = 38;
  chars.forEach((c, k) => {
    ctx.fillText(c, x, H / 2 + 5);
    x += widths[k] + gap;
  });
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** 洞口、擋土牆的水泥：一張 6×6 公尺，模板的接縫、拉桿的小洞、雨水流下來的痕跡（直的往上是牆頂） */
function concreteTexture(anisotropy) {
  const S = 512;
  const M = S / 6; // 一公尺幾個像素
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d');
  const rand = random(431);
  ctx.fillStyle = '#a39f96';
  ctx.fillRect(0, 0, S, S);
  /** 左右、上下都接得起來的長方形 */
  const rect = (x, y, w, h) => {
    for (const dx of [0, -S]) for (const dy of [0, -S]) ctx.fillRect(x + dx, y + dy, w, h);
  };
  // 每一塊模板深淺不太一樣（1.5 公尺寬、3 公尺高）
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 2; j++) {
      const v = rand();
      ctx.fillStyle = v < 0.5 ? `rgba(60,56,50,${0.04 + v * 0.16})` : `rgba(235,230,218,${(v - 0.5) * 0.2})`;
      ctx.fillRect(i * 1.5 * M, j * 3 * M, 1.5 * M, 3 * M);
    }
  }
  // 斑點
  for (let k = 0; k < 1500; k++) {
    ctx.fillStyle = rand() < 0.55 ? `rgba(70,66,60,${rand() * 0.12})` : `rgba(225,220,208,${rand() * 0.12})`;
    const r = 1 + rand() * 5;
    rect(rand() * S, rand() * S, r, r);
  }
  // 雨水的痕跡
  for (let k = 0; k < 46; k++) {
    const x = rand() * S;
    const y = rand() * S;
    const h = (0.8 + rand() * 3) * M;
    const w = 2 + rand() * 9;
    for (const dy of [0, -S]) {
      const fade = ctx.createLinearGradient(0, y + dy, 0, y + dy + h);
      const a = 0.05 + rand() * 0.13;
      fade.addColorStop(0, `rgba(52,50,45,${a})`);
      fade.addColorStop(1, 'rgba(52,50,45,0)');
      ctx.fillStyle = fade;
      ctx.fillRect(x, y + dy, w, h);
    }
  }
  // 模板的接縫、拉桿的洞
  ctx.fillStyle = 'rgba(48,45,40,0.42)';
  for (let i = 0; i < 4; i++) rect(i * 1.5 * M - 1, 0, 2, S);
  for (let j = 0; j < 2; j++) rect(0, j * 3 * M - 1, S, 2);
  ctx.fillStyle = 'rgba(40,38,34,0.5)';
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 4; j++) {
      ctx.beginPath();
      ctx.arc((i * 0.75 + 0.375) * M, (j * 1.5 + 0.75) * M, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.anisotropy = anisotropy;
  return texture;
}

function random(seed) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
