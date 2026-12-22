import { RoomBuilder } from '../interiors/InteriorKit.js';
import { towards } from './MetroTimetable.js';

/**
 * [交通] 捷運站裡面和列車車廂（InteriorLayouts.planInterior 遇到捷運出入口的門時用這裡的版面）。
 * 房間座標：x 左右、z 往裡面是負的，大門（出口）在 z = 0。
 *
 * [捷運逼卡] 2026-12-22 改成真實的樣子：
 * - 大廳：加值機、詢問處、一排閘門（走過閘門就自動逼卡：進站不扣錢、出站照坐了幾站扣錢，TransitSystem 處理）。
 * - 島式月台：中間是月台，左右兩邊各一條軌道、各一排月台門。右邊（+x）往 line.ends[1]、左邊（−x）往 line.ends[0]。
 * - 列車、月台門的玻璃門、等車和下車的人都是動態的（TransitSystem 照時刻表擺），房間裡只有不會動的東西。
 * - 車廂：兩邊有真的車門開口；右邊（+x）的車門到站會打開，窗外是月台。
 */

export const STATION = {
  W: 20,
  D: 34,
  H: 4.6,
  PSD: 4, // 月台門在 x = ±4
  GATE_Z: -9.1, // 閘門那一排
  GATE_HALF: 4, // 閘門在 x −4～4
  PLATFORM_Z0: -9.9, // 月台從這裡往裡面
  BAYS: [-31.5, -27.5, -23.5, -19.5, -15.5, -11.5], // 每一扇月台門（車門）的中心
  TRAIN_X: 6.05, // 列車中心離月台中心多遠
};

export const TRAIN = {
  W: 3.0,
  D: 22,
  DOORS: [-4, -11, -18], // 車門中心（車廂座標）
  DOOR_HALF: 0.64,
};

const CASUAL = ['#e8613c', '#3c7de8', '#2f9e6a', '#f2c14e', '#ffffff', '#9c5cd4', '#ff8fb1', '#444a55', '#c94c4c', '#7a8b99'];
const PANTS = ['#2c3646', '#1f2328', '#4a5568', '#6b5b4b', '#2f4f6f', '#c2b280'];
const SKINS = ['#e2b48d', '#d9a27a', '#f0c8a4', '#c68e62', '#e8bf9a'];
const HAIRS = ['#2a201b', '#1a1410', '#4a3426', '#6b4a2f', '#8a8a8a', '#2b2b2b'];

/** 乘客的衣服（隨機） */
export function rider(rand) {
  return {
    jacket: rand.pick(CASUAL),
    pants: rand.pick(PANTS),
    skin: rand.pick(SKINS),
    hair: rand.pick(HAIRS),
    collar: '#f2efe8',
    backpack: rand.chance(0.35) ? rand.pick(['#2e4b5a', '#5a2e2e', '#333333']) : null,
  };
}

/** 捷運站：大廳（加值機、閘門）＋島式月台（兩邊各一條軌道）。arrive：剛下車，站在月台上（door._arriveSide 是哪一邊） */
export function metroStation(door, rand, variant = null) {
  const station = door.mrt;
  const line = station.line;
  const { W, D, H, PSD } = STATION;
  const room = new RoomBuilder({ width: W, depth: D, height: H, seed: door.id, floor: 'tile', floorColor: '#dcd9d2', wallColor: '#eceae4', ceilingColor: '#c9ccd0', trimColor: '#7a7f86', lights: 'panel', lightColor: '#ffffff' });
  const exit = room.stations.find((s) => s.action === 'exit');
  if (exit) exit.label = `出站（${door.address}，回到地面）`;
  room.sign([`出口 ${door.exit}`, '往地面'], 0, 3.3, -0.04, 2.6, 0.6, '-z', { bg: '#f2c230', fg: '#1b1b1b' });

  // 大廳：GO 卡加值機（看票價）
  for (let k = 0; k < 3; k++) {
    const z = -2.4 - k * 1.2;
    room.box(-W / 2 + 0.05, 0, z - 0.45, -W / 2 + 0.75, 1.75, z + 0.45, '#2f3a48', { mat: 'gloss', solid: true });
    room.glowBox(-W / 2 + 0.75, 1.0, z - 0.3, -W / 2 + 0.78, 1.45, z + 0.3, '#7fd3ff');
  }
  room.sign(['GO 卡加值機', '票價表'], -W / 2 + 0.04, 2.2, -3.6, 2.4, 0.55, '+x', { bg: line.color, fg: '#ffffff' });
  room.addStation({ x: -W / 2 + 1.6, z: -3.6, radius: 1.6, label: 'GO 卡加值機（看票價）', action: 'mrt', data: 'fares' });

  // 詢問處（右邊）
  room.box(4.2, 0, -8.3, W / 2, 3.0, -0.4, '#c9ced4', { solid: true });
  room.box(4.15, 1.0, -7.0, 4.25, 1.1, -2.5, '#8a9096', { mat: 'gloss' });
  room.sign(['詢問處'], 4.12, 2.3, -5, 2.0, 0.5, '-x', { bg: '#3a4048', fg: '#ffffff' });
  room.person(5.0, -5, '-x', { jacket: '#2a4d7a', pants: '#1f2a3a', collar: '#ffffff', skin: rand.pick(SKINS), hair: rand.pick(HAIRS), backpack: null, uniform: true });

  // 閘門：x −4～4 一排；左右兩邊是牆（後面是軌道）
  for (let x = -3.6; x <= 3.7; x += 1.45) {
    room.box(x - 0.16, 0, -9.7, x + 0.16, 1.0, -8.5, '#c8ccd2', { mat: 'gloss', solid: true });
    room.glowBox(x - 0.1, 1.0, -9.0, x + 0.1, 1.03, -8.7, '#41d16b');
    room.glowBox(x - 0.12, 0.75, -8.49, x + 0.12, 0.9, -8.47, '#9fe3ff'); // 感應區
  }
  room.box(-W / 2, 0, -9.9, -PSD - 0.2, H, -8.3, '#d6d2c8', { solid: true });
  room.box(PSD + 0.2, 0, -9.9, W / 2, H, -8.3, '#d6d2c8', { solid: true });
  room.sign(['逼卡進站 ↓', '手機靠近感應區（出站時才扣錢）'], 0, 3.4, -8.25, 5.2, 0.7, '+z', { bg: '#1b1f24', fg: '#ffe9a8' });
  room.sign(['出站 ↑', '逼卡出站（照坐的站數扣錢）'], 0, 3.4, -9.95, 4.6, 0.7, '-z', { bg: '#1b1f24', fg: '#ffe9a8' });

  // 島式月台：兩邊的軌道、月台門的柱子和上面的橫樑（玻璃門是動態的）
  for (const s of [-1, 1]) {
    const x0 = s * PSD;
    room.box(s * (PSD + 0.4), -0.02, -D, s * (W / 2), 0.012, STATION.PLATFORM_Z0, '#2a2c2f'); // 軌道（暗）
    room.box(s * (W / 2 - 0.03), 0.6, -D, s * (W / 2), 3.2, STATION.PLATFORM_Z0, '#cfcac0'); // 軌道那邊的牆
    room.box(s * (W / 2 - 0.04), 2.5, -D, s * (W / 2 - 0.02), 2.75, STATION.PLATFORM_Z0, line.color); // 線色色帶
    for (const zc of STATION.BAYS) {
      for (const edge of [zc - 2, zc + 2]) room.box(x0 - 0.08, 0, edge - 0.09, x0 + 0.08, 2.25, edge + 0.09, '#7d858d', { mat: 'gloss' });
      room.glowBox(x0 - s * 0.1, 2.27, zc - 0.6, x0 - s * 0.06, 2.37, zc + 0.6, line.color);
    }
    room.box(x0 - 0.08, 2.25, -D, x0 + 0.08, 2.7, STATION.PLATFORM_Z0, '#3a4048');
    room.box(x0 - s * 0.05, 0, -D, x0 - s * 0.12, 0.02, STATION.PLATFORM_Z0, '#f2c230'); // 黃色警示線
    room.block(x0 - 0.06, -D, x0 + s * 0.4, STATION.PLATFORM_Z0, 3);
    // 隧道口（月台兩頭）
    room.box(s * (PSD + 0.4), 0, STATION.PLATFORM_Z0 - 0.02, s * (W / 2), H, STATION.PLATFORM_Z0 + 0.02, '#141618');
    room.box(s * (PSD + 0.4), 0, -D + 0.02, s * (W / 2), H, -D + 0.06, '#141618');
    // 往哪裡
    const dir = s;
    const terminal = dir > 0 ? station.index === line.list.length - 1 : station.index === 0;
    const text = terminal ? [`本站終點・不載客`, `往 ${towards(line, -dir)} 請到對面月台`] : [`往 ${towards(line, dir)}`, `GO 捷運${line.name}`];
    for (const z of [-15, -27]) room.sign(text, x0 - s * 0.13, 3.1, z, 4.2, 0.7, s > 0 ? '-x' : '+x', { bg: '#1b1f24', fg: '#ffffff' });
    // 軌道牆上的站名
    for (const z of [-17, -29]) room.sign([`${station.name}`, `GO 捷運${line.name}`], s * (W / 2 - 0.05), 1.9, z, 4.4, 1.0, s > 0 ? '-x' : '+x', { bg: '#ffffff', fg: '#1b1b1b' });
  }
  const route = line.list.map((s) => (s === station ? `【${s.name}】` : s.name)).join(' ─ ');
  room.sign([`${line.ends[0]} … ${route} … ${line.ends[1]}`, '路線圖（目前在【 】這一站）'], 0, 2.4, -D + 0.05, 8, 1.0, '+z', { bg: '#ffffff', fg: '#1b1b1b' });

  // 中間的柱子、椅子
  for (const z of [-14, -22, -30]) room.pillar(0, z, 0.8, '#d8d4cc');
  for (const z of [-18, -26]) {
    room.bench(-1.0, z, 2.4, '-x', '#8a9aa8');
    room.bench(1.0, z, 2.4, '+x', '#8a9aa8');
  }

  // 每一扇月台門前按 E 上車（TransitSystem 每格畫面改提示：還沒進站 / 上車往哪裡）
  for (const s of [-1, 1]) {
    for (const zc of STATION.BAYS) room.addStation({ x: s * (PSD - 0.9), z: zc, radius: 1.5, label: '月台門', action: 'mrt', data: { kind: 'board', side: s } });
  }
  // 轉乘站：月台後面的轉乘通道
  if (station.twins?.length || station.twin) {
    room.addStation({ x: 0, z: -D + 1.2, radius: 1.6, label: '轉乘通道', action: 'mrt', data: { kind: 'transfer' } });
    room.box(-1.6, 0, -D + 0.02, 1.6, 2.6, -D + 0.08, '#2b3036');
    room.sign(['轉乘通道', '換其他線'], 0, 2.95, -D + 0.1, 2.6, 0.5, '+z', { bg: '#3a4048', fg: '#ffffff' });
  }

  if (variant === 'arrive') {
    const s = door._arriveSide ?? 1;
    room.startSpot = { x: s * (PSD - 1.2), z: door._arriveZ ?? -21.5, yaw: Math.PI }; // 面向閘門（+z）
  } else if (variant === 'transfer') {
    room.startSpot = { x: 0, z: -D + 2.4, yaw: Math.PI };
  }
  return room;
}

/** 列車車廂：兩邊的長椅、扶手、真的車門開口；窗外的隧道、車門（動態）、乘客（動態）由 TransitSystem 加 */
export function metroTrain(door, rand) {
  const line = door.mrt.line;
  const { W, D, DOORS, DOOR_HALF } = TRAIN;
  const H = 2.5;
  const room = new RoomBuilder({ width: W, depth: D, height: H, seed: door.id + rand.int(0, 999), floor: 'tile', floorColor: '#9ea4aa', wallColor: '#e9ecef', ceilingColor: '#f4f6f8', trimColor: '#6b7280', lights: 'panel', open: ['left', 'right'] });
  room.stations.length = 0; // 車上沒有大門：到站時從車門下車
  // 前後的車廂連結處（蓋住房間原本的大門）
  room.box(-W / 2, 0, -0.14, W / 2, H, 0, '#d0d4d8', { solid: true });
  room.box(-0.45, 0, -0.16, 0.45, 2.0, -0.14, '#8a9096', { mat: 'gloss' });
  room.box(-0.45, 0, -D + 0.01, 0.45, 2.0, -D + 0.03, '#8a9096', { mat: 'gloss' });
  room.block(-W / 2, -1.0, W / 2, 0, 3);

  const wall = '#e9ecef';
  // 牆分段：車門的地方是開口
  const spans = [];
  let from = -D;
  for (const dz of [...DOORS].sort((a, b) => a - b)) {
    spans.push([from, dz - DOOR_HALF - 0.06]);
    from = dz + DOOR_HALF + 0.06;
  }
  spans.push([from, 0]);
  for (const side of [-1, 1]) {
    const x0 = side < 0 ? -W / 2 : W / 2 - 0.06;
    const x1 = x0 + 0.06;
    for (const [za, zb] of spans) {
      room.box(x0, 0, za, x1, 0.95, zb, wall);
      room.box(x0, 0.6, za, x1, 0.68, zb, line.color); // 線色色帶（貼在下半部外面那一層）
    }
    room.box(x0, 1.85, -D, x1, H, 0, wall);
    room.block(x0, -D, x1, 0, 3); // 車門關著、開著都不能直接走出去（按 E 下車）
    // 窗框（車窗之間的柱子）
    for (let z = -0.2; z > -D; z -= 1.6) {
      if (DOORS.some((dz) => Math.abs(z - 0.11 - dz) < DOOR_HALF + 0.2)) continue;
      room.box(x0, 0.95, z - 0.22, x1, 1.85, z, wall);
    }
    for (const dz of DOORS) {
      room.box(x0 - side * 0.01, 0, dz - DOOR_HALF - 0.06, x1 - side * 0.01, 2.0, dz - DOOR_HALF, '#7d858d', { mat: 'gloss' });
      room.box(x0 - side * 0.01, 0, dz + DOOR_HALF, x1 - side * 0.01, 2.0, dz + DOOR_HALF + 0.06, '#7d858d', { mat: 'gloss' });
      room.box(x0 - side * 0.01, 1.9, dz - DOOR_HALF - 0.06, x1 - side * 0.01, 2.05, dz + DOOR_HALF + 0.06, '#7d858d', { mat: 'gloss' });
      room.box(x0 - side * 0.01, -0.01, dz - DOOR_HALF, x1 - side * 0.01, 0.01, dz + DOOR_HALF, '#f2c230'); // 門口的黃線
    }
    // 長椅（車門之間）
    const segments = [[-0.4, -3.2], [-4.8, -10.2], [-11.8, -17.2], [-18.8, -21.6]];
    const inner = side * (W / 2 - 0.5);
    const outer = side * (W / 2 - 0.06);
    for (const [za, zb] of segments) {
      room.box(inner, 0, za, outer, 0.42, zb, '#5e666e', { solid: true });
      room.box(inner, 0.42, za, outer, 0.48, zb, '#8aa1b8');
      room.box(outer - side * 0.08, 0.48, za, outer, 0.95, zb, '#8aa1b8');
    }
    // 扶手、拉環
    room.box(side * 0.85 - 0.02, 1.95, -D + 0.3, side * 0.85 + 0.02, 1.99, -0.3, '#c9ced4', { mat: 'gloss' });
    for (let z = -1; z > -D + 0.5; z -= 0.9) room.box(side * 0.85 - 0.04, 1.72, z - 0.04, side * 0.85 + 0.04, 1.95, z + 0.04, '#e9e9e9');
  }
  // 車門旁的直立扶桿、門上的路線圖
  const route = line.list.map((s) => s.name).join(' ─ ');
  for (const dz of DOORS) {
    for (const z of [dz - 0.95, dz + 0.95]) room.box(-0.03, 0, z - 0.03, 0.03, H, z + 0.03, '#c9ced4', { mat: 'gloss' });
    room.sign([`${line.ends[0]} … ${route} … ${line.ends[1]}`], -W / 2 + 0.07, 2.24, dz, 1.3, 0.2, '+x', { bg: '#ffffff', fg: '#1b1b1b' });
    room.sign([`${line.ends[0]} … ${route} … ${line.ends[1]}`], W / 2 - 0.07, 2.24, dz, 1.3, 0.2, '-x', { bg: '#ffffff', fg: '#1b1b1b' });
    // 右邊車門前按 E 下車（TransitSystem 改提示）
    room.addStation({ x: W / 2 - 0.55, z: dz, radius: 1.1, label: '車門', action: 'mrt', data: { kind: 'alight' } });
  }
  room.addStation({ x: 0, z: -11, radius: 30, label: '快轉到下一站', action: 'mrt', data: 'skip' });
  room.startSpot = { x: W / 2 - 0.7, z: door._boardZ ?? -11, yaw: Math.PI / 2 };
  room.lightLevel = 1.05;
  return room;
}
