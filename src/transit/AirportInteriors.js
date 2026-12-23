import { BackSide, BoxGeometry, Mesh, MeshBasicMaterial, MeshStandardMaterial } from 'three';
import { RoomBuilder } from '../interiors/InteriorKit.js';

/**
 * [交通] 松山機場的航廈大廳、觀光飛行的客艙（InteriorLayouts.planInterior 用）。
 * 房間座標：x 左右、z 往裡面是負的，大門（出口）在 z = 0。
 * 航空公司都是虛構的（GO 航空、晴空航空…），不使用真實的航空公司名稱或標誌。
 */

const CASUAL = ['#e8613c', '#3c7de8', '#2f9e6a', '#f2c14e', '#ffffff', '#9c5cd4', '#ff8fb1', '#444a55', '#c94c4c', '#7a8b99'];
const PANTS = ['#2c3646', '#1f2328', '#4a5568', '#6b5b4b', '#2f4f6f', '#c2b280'];
const SKINS = ['#e2b48d', '#d9a27a', '#f0c8a4', '#c68e62', '#e8bf9a'];
const HAIRS = ['#2a201b', '#1a1410', '#4a3426', '#6b4a2f', '#8a8a8a', '#2b2b2b'];

function traveler(rand) {
  return {
    jacket: rand.pick(CASUAL),
    pants: rand.pick(PANTS),
    skin: rand.pick(SKINS),
    hair: rand.pick(HAIRS),
    collar: '#f2efe8',
    backpack: rand.chance(0.5) ? rand.pick(['#2e4b5a', '#5a2e2e', '#333333', '#7a5a2e']) : null,
  };
}

function crew(rand, color) {
  return { jacket: color, pants: '#1f2328', skin: rand.pick(SKINS), hair: rand.pick(HAIRS), collar: '#ffffff', backpack: null, uniform: true, top: 'suit' };
}

export const AIRLINES = [
  { name: 'GO 航空', color: '#1f6fd1' },
  { name: '晴空航空', color: '#d6283a' },
  { name: '綠島航空', color: '#2f9e6a' },
  { name: '金門快線', color: '#f2a93b' },
];

/** 航廈大廳：報到櫃台、航班看板、候機椅、咖啡、超商、觀光飛行的櫃台 */
export function airportTerminal(door, rand) {
  const W = 30;
  const D = 26;
  const H = 7;
  const room = new RoomBuilder({ width: W, depth: D, height: H, seed: door.id, floor: 'marble', floorColor: '#e6e2da', wallColor: '#f1f0ec', ceilingColor: '#dfe3e8', trimColor: '#8a9096', lights: 'panel', lightColor: '#ffffff' });
  const exit = room.stations.find((s) => s.action === 'exit');
  if (exit) exit.label = '走出航廈';
  room.backSign([door.name, '臺北松山機場'], { bg: '#0d3b66' }, 5.2, 12);

  // 報到櫃台（後牆前面一排）
  const cz = -D + 4.5;
  AIRLINES.forEach((airline, i) => {
    const x = -W / 2 + 4 + i * 5.6;
    room.counter(x, cz, 4.2, 0.8, '+z', { color: '#d9dde2', top: '#4a5058' });
    room.person(x - 1, cz - 0.8, '+z', crew(rand, airline.color));
    room.person(x + 1, cz - 0.8, '+z', crew(rand, airline.color));
    room.sign([airline.name, '報到櫃台'], x, 2.6, cz - 1.4, 3.6, 0.9, '+z', { bg: airline.color, fg: '#ffffff' });
    // 排隊的旅客和行李
    for (let k = 0; k < rand.int(1, 3); k++) {
      const z = cz + 1.6 + k * 1.0;
      room.person(x + rand.range(-0.6, 0.6), z, '-z', traveler(rand));
      room.box(x + 0.7, 0, z - 0.25, x + 1.1, 0.65, z + 0.2, rand.pick(['#2b2b2b', '#7a1f2b', '#1d4fa8', '#c0c4c8']), { mat: 'gloss' });
    }
  });
  room.addStation({ x: -W / 2 + 4 + 5.6, z: cz + 1.4, radius: 3.0, label: '報到櫃台（看今天的航班）', action: 'flight', data: 'board' });

  // 航班看板（左牆）
  const board = [
    '出發 DEPARTURES',
    'GO101 金門 09:10 準時',
    'SK208 澎湖 09:45 登機',
    'GI315 馬祖 10:20 準時',
    'KM502 台東 11:05 延誤',
    'GO880 花蓮 11:40 準時',
  ];
  room.sign(board, -W / 2 + 0.05, 3.6, -D / 2, 7, 3.2, '+x', { bg: '#111418', fg: '#ffd34a' });

  // 觀光飛行的櫃台（右邊）
  const fx = W / 2 - 3.2;
  const fz = -D / 2 - 1;
  room.counter(fx, fz, 3.6, 0.8, '-x', { color: '#0d3b66', top: '#e8c66a' });
  room.person(fx + 0.8, fz, '-x', crew(rand, '#0d3b66'));
  room.sign(['GO 航空 觀光飛行', '台北上空繞一圈'], W / 2 - 0.05, 3.0, fz, 4.4, 1.2, '-x', { bg: '#0d3b66', fg: '#e8c66a' });
  room.addStation({ x: fx - 1.3, z: fz, radius: 2.2, label: '觀光飛行（坐飛機看台北）', action: 'flight', data: 'tour' });

  // 咖啡、超商（門的兩邊）
  room.counter(-W / 2 + 3, -3.2, 3.2, 0.8, '+x', { color: '#5a3c24', top: '#e9dcc2' });
  room.person(-W / 2 + 2.2, -3.2, '+x', crew(rand, '#4a2c1a'));
  room.addStation({ x: -W / 2 + 4.3, z: -3.2, radius: 1.6, label: '航廈咖啡（飲料、甜點）', action: 'food', data: 'cafe' });
  room.shelf(W / 2 - 0.6, -2.6, 3.2, 0.45, 1.8, '-x', { items: ['#e8613c', '#3c7de8', '#2f9e6a', '#f2c14e', '#ffffff'] });
  room.addStation({ x: W / 2 - 1.8, z: -2.6, radius: 1.6, label: '航廈超商', action: 'shop', data: 'convenience' });

  // 候機椅（中間）
  for (let row = 0; row < 3; row++) {
    const z = -8.5 - row * 2.6;
    for (const x of [-6.5, 0, 6.5]) {
      room.bench(x, z, 4.4, '+z');
      if (rand.chance(0.6)) room.person(x + rand.range(-1.5, 1.5), z + 0.05, '+z', traveler(rand), 'sit');
    }
  }
  // 柱子、盆栽、走動的人
  for (const x of [-W / 4, W / 4]) room.pillar(x, -D / 2 + 3, 0.9, '#d9dde2');
  room.plant(-W / 2 + 0.8, -0.8, 1.4);
  room.plant(W / 2 - 0.8, -0.8, 1.4);
  for (let k = 0; k < 5; k++) room.person(rand.range(-W / 2 + 4, W / 2 - 4), rand.range(-6, -2), rand.pick(['+z', '-z', '+x', '-x']), traveler(rand));
  room.lightLevel = 1.1;
  return room;
}

/** 觀光飛行的客艙：兩排座位、窗戶看出去是真的台北（InteriorSystem 的 sky 視角跟著飛機走） */
export function airplaneCabin(door, rand) {
  const W = 3.6;
  const D = 24;
  const H = 2.3;
  const room = new RoomBuilder({ width: W, depth: D, height: H, seed: door.id + rand.int(0, 999), floor: 'carpet', floorColor: '#3a4558', wallColor: '#eef0f2', ceilingColor: '#f6f7f8', trimColor: '#9aa1a8', lights: 'panel', open: ['left', 'right', 'back'] });
  room.sky = true;
  room.stations.length = 0; // 飛行中沒有出口：降落以後自動回到航廈
  const wall = '#eef0f2';
  // 前後的牆（機頭是 −Z，機尾是門那一頭）
  room.box(-W / 2, 0, -0.14, W / 2, H, 0, '#d6d9dd', { solid: true });
  // [劫機] 前牆中間留駕駛艙門的洞（門是會開的物件；門關著時有看不到的牆擋著）
  room.box(-W / 2, 0, -D, -0.5, H, -D + 0.14, '#d6d9dd', { solid: true });
  room.box(0.5, 0, -D, W / 2, H, -D + 0.14, '#d6d9dd', { solid: true });
  room.box(-0.5, 2.0, -D, 0.5, H, -D + 0.14, '#d6d9dd', { solid: true });
  room.block(-0.5, -D, 0.5, -D + 0.14, 2.0);
  const cockpitDoor = new Mesh(new BoxGeometry(1.0, 2.0, 0.04).translate(0.5, 1.0, 0), new MeshStandardMaterial({ color: '#9aa1a8', metalness: 0.4, roughness: 0.35 }));
  cockpitDoor.name = 'CockpitDoor'; // 鉸鏈在左邊（HijackScene 的 CabinScene 轉 rotation.y 把門打開）
  cockpitDoor.position.set(-0.5, 0, -D + 0.16);
  room.objects.push(cockpitDoor);
  const lock = new Mesh(new BoxGeometry(0.12, 0.2, 0.03).translate(0.86, 1.05, 0.03), new MeshBasicMaterial({ color: '#c8242a' }));
  cockpitDoor.add(lock); // 門鎖（刷卡的地方）
  // 門後面的小走道（暗暗的，遠處有駕駛艙的光）
  room.objects.push(new Mesh(new BoxGeometry(1.1, 2.1, 1.4).translate(0, 1.05, -D - 0.7), new MeshBasicMaterial({ color: '#20252d', side: BackSide })));
  room.objects.push(new Mesh(new BoxGeometry(0.9, 0.5, 0.02).translate(0, 1.55, -D - 1.38), new MeshBasicMaterial({ color: '#9fc2e6' })));
  room.sign(['GO 航空 觀光飛行', '請繫好安全帶'], 0, 2.05, -D + 0.18, 1.6, 0.3, '+z', { bg: '#0d3b66', fg: '#e8c66a' });
  // 兩邊的機身：窗戶（小小的、一格一格）
  for (const side of [-1, 1]) {
    const x0 = side < 0 ? -W / 2 : W / 2 - 0.08;
    const x1 = x0 + 0.08;
    room.box(x0, 0, -D, x1, 0.95, 0, wall, { solid: true });
    room.box(x0, 1.55, -D, x1, H, 0, wall);
    for (let z = -0.15; z > -D; z -= 1.0) room.box(x0, 0.95, z - 0.36, x1, 1.55, z, wall); // 窗戶之間（窗戶 0.64 公尺寬）
    room.box(x0 - side * 0.01, 0.2, -D, x1 - side * 0.01, 0.3, 0, '#1f6fd1'); // 線條
    // 置物櫃
    const inner = side * (W / 2 - 0.55);
    room.box(Math.min(inner, side * W / 2), 1.85, -D + 0.2, Math.max(inner, side * W / 2), H - 0.02, -0.2, '#e2e5e8');
  }
  // 座位：每排兩邊各兩個
  const seats = [];
  for (let z = -2.0; z > -D + 1.5; z -= 1.0) {
    for (const x of [-1.35, -0.85, 0.85, 1.35]) {
      room.box(x - 0.23, 0, z - 0.22, x + 0.23, 0.45, z + 0.22, '#2c3e66', { solid: true });
      room.box(x - 0.23, 0.45, z + 0.12, x + 0.23, 1.15, z + 0.24, '#2c3e66');
      room.box(x - 0.2, 1.0, z + 0.14, x + 0.2, 1.12, z + 0.25, '#e9ecef');
      seats.push({ x, z });
    }
  }
  // 乘客（看窗外的人坐靠窗）
  for (const seat of seats) if (rand.chance(0.45)) room.person(seat.x, seat.z - 0.05, '-z', traveler(rand), 'sit');
  room.person(-1.15, -D + 0.75, '+x', crew(rand, '#0d3b66')); // [劫機] 空服員站到旁邊，駕駛艙門前的走道空出來
  room.people[room.people.length - 1].tag = 'attendant'; // [劫機] HijackScene 找得到她
  room.addStation({ x: 0, z: -D + 0.9, radius: 1.4, label: '駕駛艙（可以劫機）', action: 'flight', data: 'cockpit' }); // [劫機]
  room.addStation({ x: 0, z: -D / 2, radius: 40, label: '快轉（直接到降落前）', action: 'flight', data: 'skip' });
  // [跳傘] 客艙最後面左邊的艙門（紅色把手）
  room.box(-W / 2 + 0.02, 0.1, -1.45, -W / 2 + 0.06, 1.95, -0.35, '#c9ced4');
  room.box(-W / 2 + 0.06, 0.95, -0.6, -W / 2 + 0.12, 1.05, -0.45, '#d33a2c');
  room.addStation({ x: -1.2, z: -0.9, radius: 1.1, label: '艙門（可以跳傘）', action: 'flight', data: 'jump' });
  room.startSpot = { x: 0, z: -3, yaw: 0 };
  room.lightLevel = 0.95;
  return room;
}
