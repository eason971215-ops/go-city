import { RoomBuilder } from '../interiors/InteriorKit.js';

/**
 * [交通] 捷運站裡面和列車車廂（InteriorLayouts.planInterior 遇到捷運出入口的門時用這裡的版面）。
 * 房間座標：x 左右、z 往裡面是負的，大門（出口）在 z = 0。
 */

const CASUAL = ['#e8613c', '#3c7de8', '#2f9e6a', '#f2c14e', '#ffffff', '#9c5cd4', '#ff8fb1', '#444a55', '#c94c4c', '#7a8b99'];
const PANTS = ['#2c3646', '#1f2328', '#4a5568', '#6b5b4b', '#2f4f6f', '#c2b280'];
const SKINS = ['#e2b48d', '#d9a27a', '#f0c8a4', '#c68e62', '#e8bf9a'];
const HAIRS = ['#2a201b', '#1a1410', '#4a3426', '#6b4a2f', '#8a8a8a', '#2b2b2b'];

function rider(rand) {
  return {
    jacket: rand.pick(CASUAL),
    pants: rand.pick(PANTS),
    skin: rand.pick(SKINS),
    hair: rand.pick(HAIRS),
    collar: '#f2efe8',
    backpack: rand.chance(0.35) ? rand.pick(['#2e4b5a', '#5a2e2e', '#333333']) : null,
  };
}

/** 捷運站：大廳（加值機、閘門）＋月台（月台門後面停著列車）。arrive：剛下車，站在月台上 */
export function metroStation(door, rand, arrive = false) {
  const station = door.mrt;
  const line = station.line;
  const W = 20;
  const D = 34;
  const H = 4.6;
  const room = new RoomBuilder({ width: W, depth: D, height: H, seed: door.id, floor: 'tile', floorColor: '#dcd9d2', wallColor: '#eceae4', ceilingColor: '#c9ccd0', trimColor: '#7a7f86', lights: 'panel', lightColor: '#ffffff' });
  const exit = room.stations.find((s) => s.action === 'exit');
  if (exit) exit.label = `出站（${door.address}，回到地面）`;
  room.sign([`出口 ${door.exit}`, '往地面'], 0, 3.3, -0.04, 2.6, 0.6, '-z', { bg: '#f2c230', fg: '#1b1b1b' });

  // 牆上的線色色帶
  room.box(-W / 2, 2.5, -D, -W / 2 + 0.03, 2.75, 0, line.color);
  room.box(-W / 2, 2.5, -D, W / 2, 2.75, -D + 0.03, line.color);

  // 大廳：GO 卡加值機（看票價）
  for (let k = 0; k < 3; k++) {
    const z = -2.4 - k * 1.2;
    room.box(-W / 2 + 0.05, 0, z - 0.45, -W / 2 + 0.75, 1.75, z + 0.45, '#2f3a48', { mat: 'gloss', solid: true });
    room.glowBox(-W / 2 + 0.75, 1.0, z - 0.3, -W / 2 + 0.78, 1.45, z + 0.3, '#7fd3ff');
  }
  room.sign(['GO 卡加值機', '票價表'], -W / 2 + 0.04, 2.2, -3.6, 2.4, 0.55, '+x', { bg: line.color, fg: '#ffffff' });
  room.addStation({ x: -W / 2 + 1.6, z: -3.6, radius: 1.6, label: 'GO 卡加值機（看票價）', action: 'mrt', data: 'fares' });

  // 詢問處（右邊，擋住軌道那一側的大廳）
  room.box(4.2, 0, -9.4, W / 2, 3.0, -0.4, '#c9ced4', { solid: true });
  room.box(4.15, 1.0, -7.5, 4.25, 1.1, -2.5, '#8a9096', { mat: 'gloss' });
  room.sign(['詢問處'], 4.12, 2.3, -5, 2.0, 0.5, '-x', { bg: '#3a4048', fg: '#ffffff' });
  room.person(5.0, -5, '-x', { jacket: '#2a4d7a', pants: '#1f2a3a', collar: '#ffffff', skin: rand.pick(SKINS), hair: rand.pick(HAIRS), backpack: null, uniform: true });

  // 閘門
  for (let x = -W / 2 + 0.6; x <= 3.9; x += 1.45) {
    room.box(x - 0.16, 0, -9.7, x + 0.16, 1.0, -8.5, '#c8ccd2', { mat: 'gloss', solid: true });
    room.glowBox(x - 0.1, 1.0, -9.0, x + 0.1, 1.03, -8.7, '#41d16b');
  }
  room.sign(['刷卡進站 →', '月台'], -3, 3.4, -9.1, 3.2, 0.6, '+z', { bg: '#1b1f24', fg: '#ffe9a8' });

  // 月台：x 4 以右是軌道（月台門擋住）
  const psd = 4;
  room.box(psd, 0, -D, W / 2, 0.012, -9.7, '#2a2c2f');
  for (let z = -D + 0.5; z < -10; z += 4) {
    // 月台門：玻璃門、門框、上面的指示燈
    room.box(psd - 0.08, 0, z, psd + 0.04, 2.25, z + 0.18, '#7d858d', { mat: 'gloss', solid: true });
    room.box(psd - 0.03, 0.05, z + 0.18, psd + 0.03, 2.2, z + 3.82, '#a7c0cc', { mat: 'gloss' });
    room.glowBox(psd - 0.1, 2.27, z + 1.4, psd - 0.06, 2.37, z + 2.6, line.color);
  }
  room.block(psd - 0.05, -D, psd + 0.4, -9.7, 3);
  room.box(psd - 0.08, 2.25, -D, psd + 0.04, 2.7, -9.7, '#3a4048');
  room.box(psd - 0.12, 0, -D, psd - 0.05, 0.02, -9.7, '#f2c230'); // 黃色警示線
  // 月台門後面的列車
  room.box(psd + 0.5, 0.15, -D + 0.6, psd + 3.6, 3.6, -10.5, '#dfe3e7', { mat: 'gloss' });
  room.box(psd + 0.48, 0.9, -D + 0.6, psd + 0.5, 1.1, -10.5, line.color);
  for (let z = -D + 1.4; z < -11.5; z += 2.6) room.box(psd + 0.46, 1.35, z, psd + 0.48, 2.35, z + 1.8, '#1d2730', { mat: 'gloss' });

  // 往哪裡、路線圖
  const towards = `往 ${line.ends[0]} ／ ${line.ends[1]}`;
  room.sign([towards, `GO 捷運${line.name}`], psd - 0.13, 3.1, -16, 5, 0.7, '-x', { bg: '#1b1f24', fg: '#ffffff' });
  room.sign([towards, `GO 捷運${line.name}`], psd - 0.13, 3.1, -28, 5, 0.7, '-x', { bg: '#1b1f24', fg: '#ffffff' });
  const route = line.list.map((s) => (s === station ? `【${s.name}】` : s.name)).join(' ─ ');
  room.sign([`${line.ends[0]} … ${route} … ${line.ends[1]}`, '路線圖（目前在【 】這一站）'], -W / 2 + 0.04, 1.9, -22, 9, 1.1, '+x', { bg: '#ffffff', fg: '#1b1b1b' });
  room.backSign([`${station.name}`, `GO 捷運${line.name}`], { bg: line.color, fg: '#ffffff' }, 3.3, 7);

  // 柱子、椅子、等車的人
  for (const z of [-14, -22, -30]) room.pillar(-1.5, z, 0.8, '#d8d4cc');
  for (const z of [-17.5, -25.5]) room.bench(-6.5, z, 2.6, '+x', '#8a9aa8');
  const waiting = rand.int(3, 6);
  for (let i = 0; i < waiting; i++) room.person(rand.range(2.2, 3.3), rand.chance(0.5) ? rand.range(-33, -24.5) : rand.range(-17.5, -11), '+x', rider(rand)); // 中間（下車的位置）空著
  if (rand.chance(0.6)) room.person(-6.4, -17.5, '+x', rider(rand), 'sit');

  // 月台門前按 E 上車
  for (const z of [-14, -21, -28]) room.addStation({ x: psd - 1.0, z, radius: 2.2, label: '搭車（選擇要去哪一站）', action: 'mrt', data: 'board' });

  if (arrive) room.startSpot = { x: psd - 1.2, z: -21, yaw: Math.PI / 2 };
  return room;
}

/** 列車車廂：兩邊的長椅、扶手、車門；窗外的隧道由 TransitSystem 加 */
export function metroTrain(door, rand) {
  const line = door.mrt.line;
  const W = 3.0;
  const D = 22;
  const H = 2.5;
  const room = new RoomBuilder({ width: W, depth: D, height: H, seed: door.id + rand.int(0, 999), floor: 'tile', floorColor: '#9ea4aa', wallColor: '#e9ecef', ceilingColor: '#f4f6f8', trimColor: '#6b7280', lights: 'panel', open: ['left', 'right'] });
  room.stations.length = 0; // 車上沒有出口：到站時自動下車
  // 前後的車廂連結處（蓋住房間原本的大門）
  room.box(-W / 2, 0, -0.14, W / 2, H, 0, '#d0d4d8', { solid: true });
  room.box(-0.45, 0, -0.16, 0.45, 2.0, -0.14, '#8a9096', { mat: 'gloss' });
  room.box(-0.45, 0, -D + 0.01, 0.45, 2.0, -D + 0.03, '#8a9096', { mat: 'gloss' });
  room.block(-W / 2, -1.0, W / 2, 0, 3);

  const doors = [-4, -11, -18];
  const wall = '#e9ecef';
  for (const side of [-1, 1]) {
    const x0 = side < 0 ? -W / 2 : W / 2 - 0.06;
    const x1 = x0 + 0.06;
    room.box(x0, 0, -D, x1, 0.95, 0, wall);
    room.box(x0, 1.85, -D, x1, H, 0, wall);
    room.box(x0, 0.6, -D, x1, 0.68, 0, line.color); // 線色色帶
    // 窗框（車窗之間的柱子）
    for (let z = -0.2; z > -D; z -= 1.6) room.box(x0, 0.95, z - 0.22, x1, 1.85, z, wall);
    for (const dz of doors) {
      room.box(x0 - side * 0.01, 0, dz - 0.7, x1 - side * 0.01, 2.0, dz - 0.64, '#7d858d', { mat: 'gloss' });
      room.box(x0 - side * 0.01, 0, dz + 0.64, x1 - side * 0.01, 2.0, dz + 0.7, '#7d858d', { mat: 'gloss' });
      room.box(x0 - side * 0.01, 1.9, dz - 0.7, x1 - side * 0.01, 2.05, dz + 0.7, '#7d858d', { mat: 'gloss' });
      room.glowBox(x0 - side * 0.02, 2.08, dz - 0.25, x1 - side * 0.02, 2.16, dz + 0.25, '#ff5a4a');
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
  for (const dz of doors) {
    for (const z of [dz - 0.95, dz + 0.95]) room.box(-0.03, 0, z - 0.03, 0.03, H, z + 0.03, '#c9ced4', { mat: 'gloss' });
    room.sign([`${line.ends[0]} … ${route} … ${line.ends[1]}`], -W / 2 + 0.07, 2.24, dz, 1.3, 0.2, '+x', { bg: '#ffffff', fg: '#1b1b1b' });
    room.sign([`${line.ends[0]} … ${route} … ${line.ends[1]}`], W / 2 - 0.07, 2.24, dz, 1.3, 0.2, '-x', { bg: '#ffffff', fg: '#1b1b1b' });
  }
  // 乘客：坐著滑手機、站著抓扶手
  const seated = rand.int(4, 9);
  for (let i = 0; i < seated; i++) {
    const side = rand.chance(0.5) ? -1 : 1;
    const seg = rand.pick([[-0.9, -2.8], [-5.2, -9.8], [-12.2, -16.8], [-19.2, -21.2]]);
    room.person(side * (W / 2 - 0.35), rand.range(seg[1], seg[0]), side < 0 ? '+x' : '-x', rider(rand), 'sit');
  }
  const standing = rand.int(1, 4);
  for (let i = 0; i < standing; i++) {
    const dz = rand.pick(doors);
    room.person(rand.pick([-0.45, 0.45]), dz + rand.range(-0.5, 0.5), rand.pick(['+x', '-x', '-z']), rider(rand));
  }
  room.addStation({ x: 0, z: -11, radius: 30, label: '快轉（直接坐到下車的站）', action: 'mrt', data: 'skip' });
  room.startSpot = { x: 0, z: -7.5, yaw: 0 };
  room.lightLevel = 1.05;
  return room;
}

