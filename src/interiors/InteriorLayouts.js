import { decorFor } from '../game/Belongings.js'; // [我的東西]
import { RoomBuilder } from './InteriorKit.js';
import { createRandom } from '../utils/random.js';
import { clamp } from '../utils/math.js';
import { MOVIES, isChurch } from '../game/Shops.js';
import { PAINTS } from '../game/Garage.js';
import { metroStation, metroTrain } from '../transit/MetroInteriors.js'; // [交通] 捷運站、列車車廂
import { airportTerminal, airplaneCabin } from '../transit/AirportInteriors.js';

/**
 * 各種室內的擺設：依照建築的用途（銀行、超商、餐廳、警察局、百貨公司、車行、你的家…）
 * 擺出櫃台、貨架、桌椅、店員與互動點。互動點的 action 由商店系統（Shops.js）決定要開什麼選單。
 */

// 店員制服與客人的衣服
const UNIFORMS = {
  bank: { top: 'suit', jacket: '#1f2f4f', pants: '#1a1f2b', collar: '#ffffff', backpack: null },
  police: { top: 'shirt', jacket: '#7fa6d1', pants: '#1c2a44', collar: '#1c2a44', backpack: null, hair: '#141210' },
  convenience: { jacket: '#2e9d57', pants: '#2b2f36', collar: '#ffffff', backpack: null },
  chef: { top: 'shirt', jacket: '#f4f4f2', pants: '#2f2f2f', collar: '#f4f4f2', backpack: null },
  cafe: { jacket: '#6b4a33', pants: '#22262c', collar: '#f2e6d8', backpack: null },
  doctor: { top: 'suit', jacket: '#f4f6f8', pants: '#5a7fa8', collar: '#5a7fa8', backpack: null },
  suit: { top: 'suit', jacket: '#2b2b2e', pants: '#1f1f22', collar: '#ffffff', backpack: null },
  shop: { jacket: '#222428', pants: '#3a3f48', collar: '#d9d9d9', backpack: null },
  mechanic: { top: 'zip', jacket: '#2f5d8a', pants: '#2f5d8a', collar: '#f2b134', backpack: null },
  monk: { jacket: '#c98b2c', pants: '#c98b2c', collar: '#a86d1a', backpack: null, hair: '#2a2420' },
  fire: { top: 'zip', jacket: '#b8862b', pants: '#2b2b2b', collar: '#ffd34a', backpack: null },
  hotel: { top: 'suit', jacket: '#5a1f2a', pants: '#1f1f22', collar: '#ffffff', backpack: null },
  guard: { jacket: '#3b4a5a', pants: '#26303a', collar: '#c9d1d9', backpack: null },
};
const CASUAL = ['#e8613c', '#3c7de8', '#2f9e6a', '#f2c14e', '#ffffff', '#9c5cd4', '#ff8fb1', '#444a55', '#c94c4c', '#7a8b99'];
const PANTS = ['#2c3646', '#1f2328', '#4a5568', '#6b5b4b', '#2f4f6f', '#c2b280'];
const SKINS = ['#e2b48d', '#d9a27a', '#f0c8a4', '#c68e62', '#e8bf9a'];
const HAIRS = ['#2a201b', '#1a1410', '#4a3426', '#6b4a2f', '#8a8a8a', '#2b2b2b'];

/** [我的東西] 買的擺飾：擺在電視旁邊的展示架上（盆栽、玩偶、模型車、101 模型、明信片、鑰匙圈） */
function homeDecor(room, decor) {
  if (!Object.keys(decor).length) return;
  const x0 = -5.35;
  room.box(x0, 0, -6.35, x0 + 0.4, 0.95, -4.95, '#8a6a4a', { solid: true });
  const top = 0.95;
  const x = x0 + 0.2;
  if (decor.plant) {
    room.box(x - 0.07, top, -6.27, x + 0.07, top + 0.13, -6.13, '#c4703f');
    for (const [dx, h, dz] of [[-0.05, 0.16, 0], [0.05, 0.2, 0.03], [0, 0.24, -0.04]]) room.box(x + dx - 0.035, top + 0.13, -6.2 + dz - 0.035, x + dx + 0.035, top + 0.13 + h, -6.2 + dz + 0.035, '#3f8f4a');
  }
  if (decor.doll) {
    room.box(x - 0.09, top, -5.99, x + 0.09, top + 0.2, -5.83, '#c98f5a');
    room.box(x - 0.08, top + 0.2, -5.98, x + 0.08, top + 0.35, -5.84, '#d9a46c');
    for (const z of [-5.985, -5.875]) room.box(x - 0.025, top + 0.35, z, x + 0.025, top + 0.4, z + 0.04, '#c98f5a');
    for (const z of [-5.95, -5.89]) room.box(x + 0.08, top + 0.28, z, x + 0.088, top + 0.3, z + 0.02, '#1b1b1d');
  }
  if (decor.car) {
    room.box(x - 0.06, top + 0.02, -5.72, x + 0.06, top + 0.07, -5.46, '#c41e1e', { mat: 'gloss' });
    room.box(x - 0.05, top + 0.07, -5.65, x + 0.05, top + 0.11, -5.53, '#17181b', { mat: 'gloss' });
    for (const z of [-5.68, -5.53]) room.box(x - 0.065, top, z, x + 0.065, top + 0.04, z + 0.04, '#17181b');
  }
  if (decor.tower) {
    room.box(x - 0.06, top, -5.36, x + 0.06, top + 0.1, -5.24, '#4f8f8a', { mat: 'gloss' });
    for (let k = 0; k < 8; k++) room.box(x - 0.045, top + 0.1 + k * 0.05, -5.345, x + 0.045, top + 0.143 + k * 0.05, -5.255, k % 2 ? '#5fa39c' : '#6fb5ad', { mat: 'gloss' });
    room.box(x - 0.012, top + 0.5, -5.312, x + 0.012, top + 0.64, -5.288, '#c9d1d6', { mat: 'gloss' });
  }
  if (decor.card) room.box(x - 0.01, top, -5.17, x, top + 0.13, -4.99, '#7fb2dd');
  if (decor.keyring) {
    room.box(x + 0.08, top, -5.12, x + 0.13, top + 0.012, -5.05, '#d8b15a', { mat: 'gloss' });
    room.box(x + 0.09, top, -5.05, x + 0.12, top + 0.012, -4.98, '#3d7cc9');
  }
}

function customer(rand) {
  return { jacket: rand.pick(CASUAL), pants: rand.pick(PANTS), skin: rand.pick(SKINS), hair: rand.pick(HAIRS), collar: '#f2efe8', backpack: rand.chance(0.3) ? rand.pick(['#2e4b5a', '#5a2e2e', '#333333']) : null };
}

function staff(rand, uniform) {
  return { skin: rand.pick(SKINS), hair: rand.pick(HAIRS), ...uniform, uniform: true }; // [人物細緻] uniform：衣服照制服，臉和髮型每個人不一樣
}

/** 房間大小：依照建築占地面積，限制在合理範圍 */
function roomSize(door, minW, maxW, minD, maxD, rand) {
  const side = Math.sqrt(door?.area ?? 100);
  return {
    width: Math.round(clamp(side * 0.85, minW, maxW) + rand.range(-0.5, 0.5)),
    depth: Math.round(clamp(side * 0.75, minD, maxD) + rand.range(-0.5, 0.5)),
  };
}

// 餐廳的種類（菜單在 Shops.js）
export const CUISINES = ['牛肉麵', '小吃', '火鍋', '日式料理', '便當', '早餐店', '熱炒', '水餃館', '拉麵'];

export function cuisineFor(door) {
  const name = door?.name ?? '';
  for (const c of CUISINES) if (name.includes(c)) return c;
  if (name.includes('食堂') || name.includes('餐館')) return '小吃';
  return CUISINES[(door?.id ?? 0) % CUISINES.length];
}

const LAYOUTS = {
  airport: airportTerminal, // [交通] 松山機場航廈
  convenience(door, rand) {
    const { width, depth } = roomSize(door, 9, 11, 10, 12, rand);
    const room = new RoomBuilder({ width, depth, height: 3.1, seed: door.id, floor: 'tile', wallColor: '#f7f7f5', lightColor: '#ffffff' });
    const W = width;
    const D = depth;
    room.fridge(-0.5, -D + 0.38, W - 2.6, '+z');
    room.backSign([door.name], { bg: '#0f8a4a', fg: '#ffffff' }, 2.7, Math.min(W - 3, 5));
    for (let k = 0; k < 3; k++) {
      const x = -W / 2 + 1.6 + k * 1.9;
      if (x > W / 2 - 3.6) break;
      room.shelf(x, -D / 2 - 0.9, D * 0.42, 0.55, 1.5, '+x', { double: true });
    }
    const cx = W / 2 - 1.2;
    const cz = -2.6;
    room.counter(cx, cz, 3.0, 0.7, '-x', { color: '#e9e9e6', top: '#2e9d57' });
    room.register(cx - 0.05, cz - 0.6, '-x');
    room.glowBox(cx - 0.25, 1.0, cz + 0.4, cx + 0.15, 1.25, cz + 0.95, '#ffcf7a'); // 關東煮、茶葉蛋
    room.box(cx + 0.1, 1.0, cz - 1.4, cx + 0.3, 1.5, cz - 1.1, '#3a3a3a', { mat: 'gloss' }); // 咖啡機
    room.person(cx + 0.75, cz, '-x', staff(rand, UNIFORMS.convenience));
    room.addStation({ x: cx - 1.0, z: cz, radius: 1.4, label: '結帳（吃的、喝的、繳罰單）', action: 'shop', data: 'convenience' });
    room.atm(-W / 2 + 0.45, -2.2, '+x');
    room.addStation({ x: -W / 2 + 1.3, z: -2.2, radius: 1.1, label: '提款機', action: 'atm' });
    room.box(-W / 2 + 0.05, 0.95, -4.2, -W / 2 + 0.5, 1.0, -3.0, '#d9d4ca'); // 靠窗的長桌
    room.window(-W / 2 + 0.02, 1.0, -3.6, 1.6, 1.6, '+x');
    room.stool(-W / 2 + 0.75, -3.3);
    room.stool(-W / 2 + 0.75, -3.9);
    if (rand.chance(0.7)) room.person(-W / 2 + 2.6, -D / 2 - 0.2, '-z', customer(rand));
    return room;
  },

  supermarket(door, rand) {
    const { width, depth } = roomSize(door, 16, 22, 16, 22, rand);
    const room = new RoomBuilder({ width, depth, height: 4, seed: door.id, floor: 'tile', wallColor: '#f2f5ef', lightColor: '#ffffff' });
    const W = width;
    const D = depth;
    room.fridge(0, -D + 0.38, W - 2, '+z');
    room.backSign([door.name, '生鮮・日用品'], { bg: '#2f7a1f' }, 3.2, 7);
    for (let x = -W / 2 + 2.2; x < W / 2 - 4.5; x += 2.3) room.shelf(x, -D / 2 - 1.6, D - 7.5, 0.6, 1.8, '+x', { double: true });
    // 蔬果區
    const produce = ['#e8453c', '#f2b134', '#4caf50', '#ff7f50', '#8bc34a', '#ffd700', '#6a1b9a'];
    for (let k = 0; k < 4; k++) {
      const x = W / 2 - 1.2;
      const z = -D + 2.5 + k * 1.6;
      room.box(x - 0.6, 0, z - 0.6, x + 0.6, 0.75, z + 0.6, '#8b6b4a', { solid: true });
      room.box(x - 0.55, 0.75, z - 0.55, x + 0.55, 0.9, z + 0.55, rand.pick(produce));
    }
    for (let k = 0; k < 3; k++) {
      const x = 1.2 + k * 2.2;
      if (x > W / 2 - 2) break;
      room.counter(x, -3.2, 0.6, 1.8, '+x', { color: '#d9d4ca', top: '#3b3b3d', height: 0.9 });
      room.register(x, -2.7, '-x');
      room.person(x + 0.6, -3.2, '-x', staff(rand, UNIFORMS.convenience));
    }
    room.addStation({ x: 2.2, z: -2.0, radius: 2.0, label: '結帳（食物、日用品）', action: 'shop', data: 'supermarket' });
    for (let k = 0; k < 2; k++) room.person(-W / 2 + 3.3 + k * 4.6, -D / 2 - rand.range(0, 3), '-z', customer(rand));
    return room;
  },

  restaurant(door, rand) {
    const { width, depth } = roomSize(door, 9, 13, 10, 14, rand);
    const cuisine = cuisineFor(door);
    const warm = cuisine === '火鍋' || cuisine === '熱炒' ? '#f1ddc6' : '#f3e9da';
    const room = new RoomBuilder({ width, depth, height: 3.2, seed: door.id, floor: 'wood', wallColor: warm, lights: 'spots', trimColor: '#5a3c24' });
    const W = width;
    const D = depth;
    room.counter(0, -D + 1.7, W - 2.5, 0.8, '+z', { color: '#8b5a3c', top: '#d9d4ca' });
    room.box(-W / 2 + 0.3, 0, -D, W / 2 - 0.3, 0.95, -D + 0.6, '#c0c4c8', { mat: 'gloss', solid: true }); // 廚房檯面
    room.box(-1.5, 2.2, -D, 1.5, 2.9, -D + 0.8, '#9aa0a6', { mat: 'gloss' }); // 抽油煙機
    for (let k = 0; k < 3; k++) room.box(-1.2 + k * 1.1, 0.95, -D + 0.15, -0.8 + k * 1.1, 1.15, -D + 0.45, '#2b2b2b', { mat: 'gloss' }); // 鍋子
    room.person(-1.2, -D + 1.0, '+z', staff(rand, UNIFORMS.chef));
    room.person(1.4, -D + 1.0, '+z', staff(rand, UNIFORMS.chef));
    room.sign([`${door.name}`, `招牌${cuisine}・歡迎光臨`], W / 2 - 0.03, 2.2, -D / 2, Math.min(D - 3, 4), 1.0, '-x', { bg: '#b5411c', fg: '#fff2d6' });
    room.addStation({ x: 0, z: -D + 2.6, radius: 1.6, label: `點餐（${cuisine}）`, action: 'food', data: 'restaurant' });
    if (cuisine === '火鍋' || cuisine === '小吃' || cuisine === '熱炒' || cuisine === '水餃館') {
      for (let x = -W / 2 + 1.5; x < W / 2 - 1; x += 2.4) room.glowBox(x - 0.18, 2.5, -D / 2 - 0.18, x + 0.18, 2.95, -D / 2 + 0.18, '#ff4a3a'); // 紅燈籠
    }
    for (let z = -2.8; z > -D + 3.6; z -= 2.3) {
      for (let x = -W / 2 + 1.6; x < W / 2 - 1.2; x += 2.6) {
        if (Math.abs(x) < 1.1 && z > -4) continue; // 門口走道
        room.dining(x, z, { color: '#a0724a', chairColor: '#5a3c24', width: 1.0, depth: 0.75 });
        if (rand.chance(0.35)) room.person(x, z - 0.72, '+z', customer(rand), 'sit');
      }
    }
    room.plant(-W / 2 + 0.5, -0.6, 0.9);
    return room;
  },

  cafe(door, rand) {
    const { width, depth } = roomSize(door, 8, 11, 8, 11, rand);
    const room = new RoomBuilder({ width, depth, height: 3.2, seed: door.id, floor: 'wood', wallColor: '#eee3d2', lights: 'spots', trimColor: '#4a2c1a', lightColor: '#ffd9a0' });
    const W = width;
    const D = depth;
    room.counter(W / 2 - 2.2, -D + 1.6, 3.4, 0.7, '+z', { color: '#4a2c1a', top: '#cfc6b8' });
    room.box(W / 2 - 3.4, 1.0, -D + 1.3, W / 2 - 2.9, 1.45, -D + 1.8, '#9aa0a6', { mat: 'gloss' }); // 咖啡機
    room.glowBox(W / 2 - 2.6, 1.0, -D + 1.3, W / 2 - 1.1, 1.35, -D + 1.9, '#ffe2b0'); // 蛋糕櫃
    room.person(W / 2 - 2.2, -D + 0.8, '+z', staff(rand, UNIFORMS.cafe));
    room.sign([door.name, 'COFFEE・TEA・CAKE'], W / 2 - 2.2, 2.4, -D + 0.03, 3.2, 0.9, '+z', { bg: '#3a2416', fg: '#f6e3c8' });
    room.addStation({ x: W / 2 - 2.2, z: -D + 2.5, radius: 1.5, label: '點飲料、甜點', action: 'food', data: 'cafe' });
    for (let z = -2.5; z > -D + 3.2; z -= 2.0) {
      for (let x = -W / 2 + 1.3; x < W / 2 - 3.4; x += 2.0) {
        if (Math.abs(x) < 1.2 && z > -4.6) continue; // 門口走道
        room.table(x, z, 0.7, 0.7, { color: '#c8a27a' });
        room.chair(x, z - 0.55, '+z', '#4a2c1a');
        room.chair(x, z + 0.55, '-z', '#4a2c1a');
        if (rand.chance(0.35)) room.person(x, z - 0.45, '+z', customer(rand), 'sit');
      }
    }
    room.plant(-W / 2 + 0.5, -D + 0.5, 1.1);
    room.window(-W / 2 + 0.02, 1.0, -D / 2, Math.min(D - 2, 3.5), 1.6, '+x', '#ffe9c4');
    return room;
  },

  bar(door, rand) {
    const { width, depth } = roomSize(door, 8, 12, 9, 12, rand);
    const room = new RoomBuilder({ width, depth, height: 3.3, seed: door.id, floor: 'wood', floorColor: '#6b5a4a', wallColor: '#3a2f45', ceilingColor: '#1c1624', lights: 'spots', lightColor: '#ff9df2', trimColor: '#1c1624' });
    room.lightLevel = 0.55;
    const W = width;
    const D = depth;
    room.counter(0, -D + 2.0, W - 3, 0.7, '+z', { color: '#2b1d14', top: '#c9a66b' });
    room.glowBox(-W / 2 + 1.2, 1.2, -D + 0.05, W / 2 - 1.2, 2.4, -D + 0.3, '#5a2a6a'); // 背光酒櫃
    const bottles = ['#ffcf4a', '#4affc3', '#ff6ad5', '#7ab8ff', '#ffffff'];
    for (let x = -W / 2 + 1.3; x < W / 2 - 1.3; x += 0.18) {
      for (const y of [1.25, 1.85]) room.glowBox(x, y, -D + 0.32, x + 0.09, y + 0.38, -D + 0.42, rand.pick(bottles));
    }
    for (let x = -W / 2 + 1.8; x < W / 2 - 1.5; x += 1.1) room.stool(x, -D + 2.75, '#7a2f5a');
    room.person(0.5, -D + 1.3, '+z', staff(rand, UNIFORMS.shop));
    room.sign([door.name], 0, 2.75, -D + 0.03, 3.2, 0.7, '+z', { bg: '#1c1030', fg: '#ff9df2' });
    room.addStation({ x: 0, z: -D + 3.1, radius: 1.6, label: '點飲料', action: 'food', data: 'bar' });
    for (let z = -2.3; z > -D + 4.5; z -= 2.4) {
      room.sofa(-W / 2 + 1.0, z, 1.8, '+x', '#5a1f3a');
      room.table(-W / 2 + 2.1, z, 0.8, 1.2, { color: '#2b1d14' });
      if (rand.chance(0.5)) room.person(-W / 2 + 1.0, z, '+x', customer(rand), 'sit');
    }
    return room;
  },

  bank(door, rand) {
    const { width, depth } = roomSize(door, 13, 18, 12, 15, rand);
    const room = new RoomBuilder({ width, depth, height: 4.2, seed: door.id, floor: 'marble', wallColor: '#efe9df', trimColor: '#6b4a2f' });
    const W = width;
    const D = depth;
    const cz = -D + 2.6;
    room.counter(0, cz, W - 3, 0.8, '+z', { color: '#6b4a2f', top: '#2b2b2b' });
    const tellers = Math.max(3, Math.min(5, Math.floor((W - 3) / 2.4)));
    for (let k = 0; k < tellers; k++) {
      const x = -((W - 3) / 2) + ((k + 0.5) * (W - 3)) / tellers;
      room.box(x + 1.0, 1.0, cz - 0.05, x + 1.05, 1.9, cz + 0.4, '#cfe3ee', { mat: 'gloss' }); // 玻璃隔板
      room.person(x, cz - 0.8, '+z', staff(rand, UNIFORMS.bank));
      room.panel(x, 2.2, cz + 0.42, 0.5, 0.22, '+z', '#ff3b30');
    }
    room.backSign([door.name, '存款・提款・外幣'], { bg: '#1d4fa8' }, 3.2, Math.min(W - 4, 7));
    room.sign(['請 108 號', '到 2 號櫃台'], -W / 2 + 0.03, 2.6, cz + 2.2, 1.8, 0.8, '+x', { bg: '#111111', fg: '#ff4a3a' });
    room.addStation({ x: 0, z: cz + 1.2, radius: 2.4, label: '櫃台（存款、提款、查餘額）', action: 'bank' });
    for (let k = 0; k < 3; k++) room.atm(-W / 2 + 0.45, -2.2 - k * 1.2, '+x');
    room.addStation({ x: -W / 2 + 1.3, z: -3.4, radius: 1.6, label: '提款機', action: 'atm' });
    for (const z of [-4.0, -5.6]) {
      if (z < cz + 1.6) break;
      room.bench(1.6, z, 3.2, '-z');
      if (rand.chance(0.5)) room.person(1.2, z + 0.05, '-z', customer(rand), 'sit');
    }
    room.plant(W / 2 - 0.6, -0.8, 1.3);
    room.plant(W / 2 - 0.6, cz + 0.9, 1.1);
    room.pillar(-W / 4, -D / 2 + 0.5, 0.7, '#ddd6c8');
    room.pillar(W / 4, -D / 2 + 0.5, 0.7, '#ddd6c8');
    return room;
  },

  post(door, rand) {
    const room = LAYOUTS.bank(door, rand);
    for (const mesh of room.objects) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    room.objects.length = 0; // 換掉銀行的招牌
    for (const t of room.textures) t.dispose();
    room.textures.length = 0;
    room.backSign([door.name, '郵務・儲匯'], { bg: '#1f7a3a' }, 3.2, Math.min(room.W - 4, 7));
    room.stations = room.stations.filter((s) => s.action !== 'bank');
    room.addStation({ x: 0, z: -room.D + 3.8, radius: 2.4, label: '櫃台（存款、提款）', action: 'bank' });
    for (let k = 0; k < 4; k++) room.box(room.W / 2 - 0.9, 0, -2 - k * 0.9, room.W / 2 - 0.1, 0.5 + (k % 2) * 0.3, -1.3 - k * 0.9, '#c49a6c'); // 包裹
    return room;
  },

  police(door, rand) {
    const { width, depth } = roomSize(door, 12, 15, 10, 13, rand);
    const room = new RoomBuilder({ width, depth, height: 3.4, seed: door.id, floor: 'tile', floorColor: '#d9dde2', wallColor: '#e6edf3' });
    const W = width;
    const D = depth;
    const cz = -D / 2 - 0.4;
    room.counter(0, cz, 5, 0.8, '+z', { color: '#2d4a7a', top: '#dddddd', front: '#3a5f9a' });
    room.person(-1.2, cz - 0.8, '+z', staff(rand, UNIFORMS.police));
    room.person(1.2, cz - 0.8, '+z', staff(rand, UNIFORMS.police));
    room.box(-1.6, 1.0, cz - 0.2, -1.1, 1.35, cz + 0.2, '#1b1d20'); // 電腦
    room.box(0.9, 1.0, cz - 0.2, 1.4, 1.35, cz + 0.2, '#1b1d20');
    room.backSign(['警察局', door.name], { bg: '#0d2f7a' }, 2.7, Math.min(W - 3, 6));
    room.sign(['反詐騙諮詢專線 165', '酒駕零容忍'], -W / 2 + 0.03, 1.7, -D / 2, 2.4, 0.9, '+x', { bg: '#ffffff', fg: '#0d2f7a' });
    room.addStation({ x: 0, z: cz + 1.2, radius: 1.8, label: '服務台（繳罰單）', action: 'police' });
    for (let k = 0; k < 2; k++) room.bench(-W / 2 + 0.6, -2.2 - k * 2.0, 1.8, '+x', '#3a4a5a');
    // 拘留室的鐵欄杆
    const x0 = W / 2 - 3.2;
    for (let x = x0; x < W / 2; x += 0.22) room.box(x, 0, -D + 2.6, x + 0.05, 2.6, -D + 2.65, '#5a6066', { mat: 'gloss' });
    room.block(x0, -D + 2.55, W / 2, -D + 2.7, 2.6);
    room.box(x0 - 0.05, 0, -D, x0, 2.6, -D + 2.65, '#c9d1d9', { solid: true });
    room.plant(W / 2 - 0.6, -0.8, 1.0);
    return room;
  },

  /** [監獄] 拘留室：前面是警察的走道，後面三間牢房，玩家關在中間那間（走不出去，沒有出口站點） */
  jail(door, rand) {
    const W = 10;
    const D = 9.6;
    const room = new RoomBuilder({ width: W, depth: D, height: 3.2, seed: door.id, floor: 'tile', floorColor: '#a9adaf', wallColor: '#c3c9c6', lightColor: '#f2f6ff' });
    room.stations = []; // 門在鐵欄杆外面，走不到
    const front = -4; // 鐵欄杆的位置
    const half = 2.2; // 中間牢房寬度的一半
    const steel = '#5a6066';
    for (let x = -W / 2 + 0.06; x < W / 2; x += 0.16) room.box(x, 0, front - 0.025, x + 0.045, 3.2, front + 0.025, steel, { mat: 'gloss' });
    for (const y of [0.05, 1.1, 2.15]) room.box(-W / 2, y, front - 0.04, W / 2, y + 0.07, front + 0.04, steel, { mat: 'gloss' });
    for (const x of [-0.55, 0.55]) room.box(x - 0.05, 0, front - 0.06, x + 0.05, 2.2, front + 0.06, '#3f454a', { mat: 'gloss' }); // 牢門的框
    room.box(0.32, 0.95, front - 0.09, 0.5, 1.25, front + 0.09, '#2b2f33', { mat: 'gloss' }); // 門鎖
    room.block(-W / 2, front - 0.08, W / 2, front + 0.08, 3.2);
    for (const x of [-half, half]) room.box(x - 0.08, 0, -D, x + 0.08, 3.2, front, '#b4bbb8', { solid: true });
    // 每間牢房：床、馬桶、洗手台、後牆的小窗
    for (const cx of [-3.6, 0, 3.6]) {
      const side = cx === 0 ? half : 1.3;
      const bx = cx + side - 0.55;
      room.box(bx - 0.42, 0, -D + 0.15, bx + 0.42, 0.42, -D + 2.15, '#7d858a', { solid: true });
      room.box(bx - 0.4, 0.42, -D + 0.17, bx + 0.4, 0.54, -D + 2.13, '#5f7488');
      room.box(bx - 0.3, 0.54, -D + 0.25, bx + 0.3, 0.63, -D + 0.6, '#e4e6e4');
      const tx = cx - side + 0.4;
      room.box(tx - 0.2, 0, -D + 0.05, tx + 0.2, 0.8, -D + 0.25, '#eef0ee');
      room.box(tx - 0.2, 0, -D + 0.25, tx + 0.2, 0.42, -D + 0.75, '#f7f8f6', { solid: true });
      room.box(tx - 0.24, 0.75, -D + 1.15, tx + 0.1, 0.88, -D + 1.6, '#eef0ee', { solid: true });
      room.window(cx, 2.4, -D + 0.03, 0.9, 0.5, '+z');
      for (let k = 0; k < 6; k++) room.box(cx - 0.42 + k * 0.16, 2.1, -D + 0.05, cx - 0.39 + k * 0.16, 2.7, -D + 0.09, steel, { mat: 'gloss' });
    }
    const inmate = { top: 'shirt', jacket: '#d9782d', pants: '#d9782d', collar: '#b8601f', backpack: null };
    room.person(-3.5, -6.2, '+z', staff(rand, inmate));
    room.person(4.15, -D + 1.5, '-x', staff(rand, inmate), 'sit');
    // 走道：值班警察和桌子
    room.counter(-3.2, -1.7, 2, 0.7, '-z', { color: '#2d4a7a', top: '#dddddd', front: '#3a5f9a' });
    room.person(-3.2, -0.9, '-z', staff(rand, UNIFORMS.police));
    room.person(1.7, -2.4, '-z', staff(rand, UNIFORMS.police));
    room.sign([door.name, '拘留室'], 3, 2.4, -0.1, 2.4, 0.8, '-z', { bg: '#0d2f7a' });
    room.addStation({ x: 0, z: -6.4, radius: 4, label: '付假釋金出獄', action: 'jail' }); // 牢房裡站哪裡都按得到
    room.startSpot = { x: 0, z: -6.4, yaw: Math.PI };
    return room;
  },

  hospital(door, rand, { small = false } = {}) {
    const { width, depth } = small ? roomSize(door, 9, 11, 9, 11, rand) : roomSize(door, 15, 18, 13, 15, rand);
    const room = new RoomBuilder({ width, depth, height: 3.5, seed: door.id, floor: 'tile', floorColor: '#e8f0ee', wallColor: '#eef6f3', lightColor: '#f4fbff' });
    const W = width;
    const D = depth;
    const cx = -W / 2 + 3;
    const cz = -D + 2.4;
    room.counter(cx, cz, 4, 0.8, '+z', { color: '#ffffff', top: '#5a9fd4', front: '#dfeef8' });
    room.person(cx - 0.8, cz - 0.8, '+z', staff(rand, UNIFORMS.doctor));
    if (!small) room.person(cx + 0.9, cz - 0.8, '+z', staff(rand, UNIFORMS.doctor));
    room.sign([small ? door.name : '掛號・批價', small ? '家庭醫學・門診' : door.name], cx, 2.5, -D + 0.03, 3.6, 0.9, '+z', { bg: '#ffffff', fg: '#d8202f' });
    room.addStation({ x: cx, z: cz + 1.3, radius: 1.8, label: small ? '掛號看病（恢復生命值）' : '掛號看病（生命值全滿）', action: 'heal', data: small ? 'clinic' : 'hospital' });
    for (let k = 0; k < (small ? 2 : 3); k++) room.bench(2.3, -2.8 - k * 1.7, 3, '-z', '#5a9fd4'); // 候診椅（門口走道留空）
    if (!small) {
      // 領藥處
      room.counter(W / 2 - 0.9, -D / 2, 3, 0.7, '-x', { color: '#ffffff', top: '#3ccf8e' });
      room.person(W / 2 - 0.3, -D / 2, '-x', staff(rand, UNIFORMS.doctor));
      room.sign(['領藥處'], W / 2 - 0.03, 2.3, -D / 2, 1.6, 0.5, '-x', { bg: '#1c8a57' });
      room.addStation({ x: W / 2 - 2.0, z: -D / 2, radius: 1.5, label: '領藥處（買藥）', action: 'shop', data: 'pharmacy' });
      // 病床與隔簾
      room.bed(-W / 2 + 1.2, -D + 6.5, '+x', '#cfe6f5');
      room.box(-W / 2 + 0.2, 0.1, -D + 5.2, -W / 2 + 2.4, 2.3, -D + 5.25, '#a7d7c5');
    }
    room.plant(W / 2 - 0.6, -0.8, 1.0);
    return room;
  },

  clinic(door, rand) {
    return LAYOUTS.hospital(door, rand, { small: true });
  },

  pharmacy(door, rand) {
    return LAYOUTS.store(door, rand, { kind: 'pharmacy', bg: '#1c8a57', label: '藥品・保健・美妝', items: ['#ffffff', '#3ccf8e', '#e8453c', '#5ad1ff', '#f2b134'] });
  },

  books(door, rand) {
    return LAYOUTS.store(door, rand, { kind: 'books', bg: '#3b2a14', label: '書籍・文具', items: ['#8b4513', '#2f4f6f', '#6b8e23', '#a0522d', '#4b0082', '#b22222', '#d2b48c'], floor: 'wood' });
  },

  electronics(door, rand) {
    const room = LAYOUTS.store(door, rand, { kind: 'electronics', bg: '#0a2a44', label: '手機・電腦・家電', items: ['#1b1d20', '#2f3a44', '#e9e9e6', '#7a8b99'] });
    for (let k = 0; k < 3; k++) room.tv(-room.W / 2 + 0.05, 1.4, -2.6 - k * 1.6, 1.3, '+x');
    return room;
  },

  /** [武器] 武器行：深色貨架（刀、球棒、護具）、玻璃櫃台、店員；櫃台買武器和子彈 */
  weapons(door, rand) {
    const room = LAYOUTS.store(door, rand, { kind: 'weapons', bg: '#151515', label: '刀具・球棒・槍械・子彈', items: ['#2b2f36', '#3a3f46', '#b8c2cc', '#ff8a2a', '#1d1f24', '#6b4a33'] });
    const station = room.stations?.find?.((s) => s.action === 'shop' && s.data === 'weapons');
    if (station) {
      station.action = 'weapons';
      station.label = '櫃台（買武器、子彈）';
    }
    return room;
  },

  /** 一般商店：貨架、櫃台、店員 */
  store(door, rand, { kind = 'store', bg = '#555555', label = '生活用品', items = null, floor = 'tile' } = {}) {
    const { width, depth } = roomSize(door, 8, 12, 9, 12, rand);
    const room = new RoomBuilder({ width, depth, height: 3.2, seed: door.id, floor, wallColor: '#f4f1ea' });
    const W = width;
    const D = depth;
    for (let x = -W / 2 + 1.5; x < W / 2 - 3; x += 2.0) room.shelf(x, -D / 2 - 1.2, D - 5, 0.5, 1.7, '+x', { double: true, items });
    room.shelf(0, -D + 0.35, W - 1.5, 0.5, 2.0, '+z', { items });
    const cx = W / 2 - 1.3;
    room.counter(cx, -2.6, 2.4, 0.7, '-x', { color: '#e6e1d6', top: '#3b3b3d' });
    room.register(cx - 0.05, -2.1, '-x');
    room.person(cx + 0.75, -2.6, '-x', staff(rand, UNIFORMS.shop));
    room.sign([door.name, label], W / 2 - 0.03, 2.35, -D / 2 - 1, Math.min(D - 4, 4), 0.9, '-x', { bg, fg: '#ffffff' });
    room.addStation({ x: cx - 1.0, z: -2.6, radius: 1.5, label: '結帳', action: 'shop', data: kind });
    return room;
  },

  clothes(door, rand) {
    const { width, depth } = roomSize(door, 10, 13, 10, 13, rand);
    const room = new RoomBuilder({ width, depth, height: 3.6, seed: door.id, floor: 'wood', floorColor: '#e8e0d6', wallColor: '#fafafa', lights: 'spots', lightColor: '#fff6e8' });
    const W = width;
    const D = depth;
    const colors = ['#e8613c', '#1f2f4f', '#ffffff', '#2b2b2e', '#c94c4c', '#f2c14e', '#7a8b99', '#9c5cd4', '#3c7de8', '#d2b48c'];
    for (let z = -2.8; z > -D + 3; z -= 2.0) {
      room.rack(-W / 4 - 0.5, z, 2.0, '+z', colors);
      room.rack(W / 4 - 0.5, z, 2.0, '+z', colors);
    }
    for (let k = 0; k < 2; k++) room.person(-W / 2 + 1.0, -2.5 - k * 2.2, '+x', { ...customer(rand), skin: '#e8e8e8', hair: '#e8e8e8', hairStyle: 'buzz', plain: true }); // 假人模特兒
    room.mirror(W / 2 - 0.02, 0.3, -D / 2, 1.0, 2.0, '-x');
    for (let k = 0; k < 2; k++) {
      const x = -W / 2 + 0.9 + k * 1.3;
      room.box(x - 0.6, 0, -D + 0.05, x + 0.6, 2.3, -D + 0.12, '#d8d4cc', { solid: true });
      room.box(x - 0.55, 0.1, -D + 1.25, x + 0.55, 2.2, -D + 1.3, '#8a2f3a');
    }
    room.counter(W / 2 - 2.0, -D + 1.6, 2.4, 0.7, '+z', { color: '#2b2b2e', top: '#d9d4ca' });
    room.register(W / 2 - 1.6, -D + 1.6, '+z');
    room.person(W / 2 - 2.0, -D + 0.9, '+z', staff(rand, UNIFORMS.shop));
    room.backSign([door.name, 'NEW COLLECTION'], { bg: '#ffffff', fg: '#222222' }, 2.8, Math.min(W - 4, 5));
    room.addStation({ x: W / 2 - 2.0, z: -D + 2.6, radius: 1.6, label: '買衣服、換造型', action: 'clothes' });
    return room;
  },

  salon(door, rand) {
    const { width, depth } = roomSize(door, 8, 10, 9, 11, rand);
    const room = new RoomBuilder({ width, depth, height: 3.2, seed: door.id, floor: 'tile', floorColor: '#f0e8ee', wallColor: '#fbf4f8', lightColor: '#ffffff' });
    const W = width;
    const D = depth;
    for (let k = 0; k < 3; k++) {
      const z = -2.4 - k * 1.8;
      room.mirror(-W / 2 + 0.02, 0.9, z, 0.9, 1.3, '+x');
      room.box(-W / 2 + 0.05, 0.8, z - 0.5, -W / 2 + 0.45, 0.85, z + 0.5, '#ffffff');
      room.chair(-W / 2 + 1.2, z, '-x', '#2b2b2e');
      if (k === 0) room.person(-W / 2 + 1.9, z, '-x', staff(rand, UNIFORMS.shop));
    }
    room.counter(W / 2 - 1.3, -2.4, 2, 0.7, '-x', { color: '#ffffff', top: '#d64a9a' });
    room.person(W / 2 - 0.6, -2.4, '-x', staff(rand, UNIFORMS.shop));
    room.backSign([door.name, '剪髮・染髮・造型'], { bg: '#ffffff', fg: '#d64a9a' }, 2.5, Math.min(W - 3, 4.5));
    room.addStation({ x: W / 2 - 2.4, z: -2.4, radius: 1.5, label: '剪頭髮、染頭髮', action: 'salon' });
    return room;
  },

  mall(door, rand) {
    const is101 = (door.name ?? '').includes('101');
    const W = is101 ? 40 : 34;
    const D = is101 ? 30 : 26;
    const room = new RoomBuilder({
      width: W,
      depth: D,
      height: 7.5,
      seed: door.id,
      floor: 'marble',
      floorColor: is101 ? '#e6e0d4' : '#ffffff',
      wallColor: is101 ? '#ddd5c4' : '#f2efe9',
      trimColor: is101 ? '#c9a64a' : '#8a8278',
      lights: 'spots',
      lightColor: '#fff4dc',
    });
    room.backSign([door.name], { bg: is101 ? '#1b1b1b' : '#2b1a3a', fg: is101 ? '#e8c66a' : '#ffd6f4' }, 6.2, 12);
    // 左右兩排專櫃
    const units = [
      { kind: 'clothes', title: '流行服飾', bg: '#ffffff', fg: '#222222', action: 'clothes' },
      { kind: 'cosmetics', title: '美妝保養', bg: '#f7d6e6', fg: '#7a1f4a', action: 'shop', data: 'cosmetics' },
      { kind: 'electronics', title: '3C 數位', bg: '#0a2a44', fg: '#7fe3ff', action: 'shop', data: 'electronics' },
      { kind: 'jewelry', title: '精品珠寶', bg: '#111111', fg: '#e8c66a', action: 'shop', data: 'jewelry' },
      { kind: 'shoes', title: '鞋子・包包', bg: '#6b4a33', fg: '#f6e3c8', action: 'clothes', data: 'shoes' },
      { kind: 'toys', title: '玩具・禮品', bg: '#ff8c3b', fg: '#ffffff', action: 'shop', data: 'toys' },
    ];
    units.forEach((unit, i) => {
      const left = i < 3;
      const k = i % 3;
      const z = -4.5 - k * 6.5;
      const wallX = left ? -W / 2 : W / 2;
      const facing = left ? '+x' : '-x';
      const s = left ? 1 : -1;
      room.counter(wallX + s * 3.2, z, 2.6, 0.7, facing, { color: '#f4f1ea', top: '#3b3b3d' });
      room.person(wallX + s * 3.9, z, facing, staff(rand, UNIFORMS.shop));
      room.sign([unit.title], wallX + s * 0.03, 3.6, z, 4.6, 1.0, facing, { bg: unit.bg, fg: unit.fg });
      if (unit.kind === 'clothes' || unit.kind === 'shoes') room.rack(wallX + s * 1.0, z - 1.6, 2.2, facing, ['#e8613c', '#1f2f4f', '#ffffff', '#2b2b2e', '#c94c4c', '#f2c14e']);
      else room.shelf(wallX + s * 0.4, z - 1.6, 2.4, 0.5, 1.9, facing);
      room.addStation({ x: wallX + s * 2.1, z, radius: 1.5, label: `${unit.title}專櫃`, action: unit.action, data: unit.data });
    });
    // 美食街
    const foods = [
      { title: '牛肉麵', data: 'restaurant' },
      { title: '咖啡・甜點', data: 'cafe' },
      { title: '便當・小吃', data: 'restaurant' },
    ];
    foods.forEach((food, i) => {
      const x = -8 + i * 8;
      room.counter(x, -D + 2.2, 4.5, 0.8, '+z', { color: '#8b5a3c', top: '#d9d4ca' });
      room.person(x, -D + 1.4, '+z', staff(rand, UNIFORMS.chef));
      room.sign([food.title], x, 3.4, -D + 0.04, 4, 1.0, '+z', { bg: '#b5411c', fg: '#fff2d6' });
      room.addStation({ x, z: -D + 3.2, radius: 1.6, label: `美食街：${food.title}`, action: 'food', data: food.data });
    });
    for (let x = -9; x <= 9; x += 3.6) room.dining(x, -D + 6.6, { color: '#d9d4ca', chairColor: '#3b3b3d', width: 1.0, depth: 0.8 });
    // 中庭：手扶梯、噴水池、植栽
    room.box(-1.4, 0, -12, 1.4, 0.4, -8, '#9aa0a6', { mat: 'gloss', solid: true });
    for (let k = 0; k < 8; k++) room.box(-1.3, 0.4 + k * 0.45, -12 - k * 0.5, 1.3, 0.85 + k * 0.45, -11.5 - k * 0.5, '#c0c4c8', { mat: 'gloss' });
    room.block(-1.4, -16.5, 1.4, -11.5, 4);
    room.box(-1.5, 0, -16.5, -1.35, 4.1, -8, '#cfe3ee', { mat: 'gloss' });
    room.box(1.35, 0, -16.5, 1.5, 4.1, -8, '#cfe3ee', { mat: 'gloss' });
    room.box(-4.2, 0, -7.2, -2.0, 0.55, -5.0, '#d8d4cc', { solid: true });
    room.glowBox(-4.0, 0.4, -7.0, -2.2, 0.56, -5.2, '#7fd3ff');
    room.plant(4, -6, 1.5);
    room.plant(-6.5, -14, 1.5);
    room.plant(6.5, -14, 1.5);
    // 服務台、提款機
    room.counter(5.5, -2.6, 2.6, 0.8, '+z', { color: '#ffffff', top: '#c9a64a' });
    room.person(5.5, -3.3, '+z', staff(rand, UNIFORMS.hotel));
    room.atm(-W / 2 + 0.45, -1.6, '+x');
    room.addStation({ x: -W / 2 + 1.3, z: -1.6, radius: 1.2, label: '提款機', action: 'atm' });
    if (is101) {
      room.sign(['觀景台售票處', '89F 觀景台・高速電梯'], 5.5, 3.2, -0.04, 5, 1.2, '-z', { bg: '#1b1b1b', fg: '#e8c66a' });
      room.addStation({ x: 5.5, z: -1.6, radius: 1.6, label: '觀景台售票處（搭電梯上 89 樓）', action: 'observatory' });
      room.elevator(9, -0.06, '-z');
    } else {
      room.addStation({ x: 5.5, z: -1.6, radius: 1.6, label: '服務台', action: 'info' });
    }
    for (let k = 0; k < 5; k++) room.person(rand.range(-8, 8), rand.range(-D + 9, -6), rand.range(0, Math.PI * 2), customer(rand));
    return room;
  },

  car_dealer(door, rand) {
    const W = 26;
    const D = 18;
    const room = new RoomBuilder({ width: W, depth: D, height: 6, seed: door.id, floor: 'marble', floorColor: '#f2f4f6', wallColor: '#f4f5f6', lights: 'spots', lightColor: '#ffffff' });
    room.backSign([door.name, '新車展示・中古車收購'], { bg: '#111111', fg: '#ff4040' }, 4.6, 10);
    const show = [
      { type: 'sports', x: -7, z: -6 },
      { type: 'suv', x: 0, z: -6.5 },
      { type: 'sedan', x: 7, z: -6 },
      { type: 'hatch', x: -4, z: -12.5 },
      { type: 'mpv', x: 4, z: -12.5 },
    ];
    const firstPaint = Math.floor(rand.range(0, PAINTS.length));
    for (const [index, car] of show.entries()) {
      const paint = PAINTS[(firstPaint + index * 3) % PAINTS.length]; // 展示車的顏色（每台都不一樣；看這台車時可以直接買這個顏色）
      room.box(car.x - 2.8, 0, car.z - 3.2, car.x + 2.8, 0.12, car.z + 3.2, '#dfe3e6', { mat: 'gloss' });
      room.cars.push({ type: car.type, color: paint.color, x: car.x, y: 0.12, z: car.z, yaw: rand.range(-0.6, 0.6) + Math.PI * 0.85 });
      room.addStation({ x: car.x, z: car.z + 3.6, radius: 1.6, label: '看這台車', action: 'car', data: { type: car.type, paint: paint.id } });
      room.block(car.x - 2.3, car.z - 2.6, car.x + 2.3, car.z + 2.6, 1.4);
    }
    for (let k = 0; k < 2; k++) {
      const z = -3 - k * 4;
      room.table(W / 2 - 2.2, z, 1.6, 0.9, { color: '#ffffff' });
      room.box(W / 2 - 2.5, 0.75, z - 0.2, W / 2 - 2.0, 1.05, z - 0.15, '#1b1d20');
      room.chair(W / 2 - 1.2, z, '-x', '#2b2b2e');
      room.chair(W / 2 - 3.2, z, '+x', '#2b2b2e');
      room.person(W / 2 - 1.2, z, '-x', staff(rand, UNIFORMS.suit), 'sit');
    }
    room.addStation({ x: W / 2 - 3.6, z: -3, radius: 1.6, label: '業務洽談（買車、賣車）', action: 'cars' });
    for (let k = 0; k < 4; k++) room.window(-W / 2 + 0.02, 1.0, -2.5 - k * 4, 3.2, 3.2, '+x', '#dff1ff');
    room.plant(W / 2 - 0.7, -D + 0.7, 1.4);
    return room;
  },

  scooter_dealer(door, rand) {
    const { width, depth } = roomSize(door, 9, 12, 10, 13, rand);
    const room = new RoomBuilder({ width, depth, height: 3.4, seed: door.id, floor: 'concrete', wallColor: '#ecebe6', lightColor: '#ffffff' });
    const W = width;
    const D = depth;
    for (let k = 0; k < 4; k++) {
      const z = -2.6 - k * 1.5;
      if (z < -D + 3) break;
      room.cars.push({ type: 'scooter', x: -W / 2 + 1.6, y: 0, z, yaw: -Math.PI / 2 + 0.25 });
      room.block(-W / 2 + 0.6, z - 0.45, -W / 2 + 2.6, z + 0.45, 1.2);
    }
    room.addStation({ x: -W / 2 + 3.2, z: -4, radius: 1.8, label: '看機車', action: 'scooters' });
    room.shelf(0, -D + 0.35, W - 2, 0.5, 2.0, '+z', { items: ['#1b1d20', '#3a3a3a', '#c0c4c8', '#e8453c', '#f2b134'] });
    room.table(W / 2 - 1.6, -D + 2.6, 2.2, 0.9, { color: '#6b6f74', height: 0.9 });
    room.person(W / 2 - 1.6, -D + 1.8, '+z', staff(rand, UNIFORMS.mechanic));
    room.counter(W / 2 - 1.2, -2.6, 2, 0.7, '-x', { color: '#3a3a3a', top: '#f2b134' });
    room.person(W / 2 - 0.5, -2.6, '-x', staff(rand, UNIFORMS.mechanic));
    room.backSign([door.name, '新車・維修・保養'], { bg: '#ffcc00', fg: '#111111' }, 2.6, Math.min(W - 3, 5));
    room.addStation({ x: W / 2 - 2.4, z: -2.6, radius: 1.5, label: '櫃台（買機車、賣車）', action: 'scooters' });
    return room;
  },

  hotel(door, rand) {
    const { width, depth } = roomSize(door, 15, 18, 13, 15, rand);
    const room = new RoomBuilder({ width, depth, height: 5.5, seed: door.id, floor: 'marble', floorColor: '#efe6d6', wallColor: '#efe2cc', lights: 'spots', lightColor: '#ffe2b0', trimColor: '#7a5a3a' });
    const W = width;
    const D = depth;
    room.counter(0, -D + 2.2, 6, 0.8, '+z', { color: '#5a3c24', top: '#e9dcc2' });
    room.person(-1.2, -D + 1.4, '+z', staff(rand, UNIFORMS.hotel));
    room.person(1.2, -D + 1.4, '+z', staff(rand, UNIFORMS.hotel));
    room.backSign([door.name, 'RECEPTION'], { bg: '#20184a', fg: '#e8e0ff' }, 3.6, 7);
    room.addStation({ x: 0, z: -D + 3.2, radius: 2.0, label: '櫃台（住宿休息）', action: 'hotel' });
    room.rug(-W / 4, -D / 2, 5, 4, '#7a2f3a');
    room.sofa(-W / 4, -D / 2 + 1.5, 2.4, '-z', '#c9b48a');
    room.sofa(-W / 4, -D / 2 - 1.5, 2.4, '+z', '#c9b48a');
    room.table(-W / 4, -D / 2, 1.4, 0.8, { color: '#5a3c24', height: 0.45 });
    room.glowBox(-0.8, 4.4, -D / 2 - 0.8, 0.8, 4.9, -D / 2 + 0.8, '#ffe2a0'); // 吊燈
    room.elevator(W / 2 - 0.05, -D / 2, '-x');
    room.elevator(W / 2 - 0.05, -D / 2 - 2.2, '-x');
    room.plant(-W / 2 + 0.7, -0.8, 1.6);
    room.plant(W / 2 - 0.7, -0.8, 1.6);
    return room;
  },

  government(door, rand) {
    const { width, depth } = roomSize(door, 13, 16, 11, 14, rand);
    const room = new RoomBuilder({ width, depth, height: 3.6, seed: door.id, floor: 'tile', floorColor: '#e3e6ea', wallColor: '#eef1f4' });
    const W = width;
    const D = depth;
    const cz = -D + 2.4;
    room.counter(0, cz, W - 3, 0.8, '+z', { color: '#8fa3bf', top: '#e8e8e8' });
    for (let k = 0; k < 3; k++) {
      const x = -W / 3 + k * (W / 3);
      room.person(x, cz - 0.8, '+z', staff(rand, UNIFORMS.guard));
      room.panel(x, 2.1, cz + 0.42, 0.5, 0.22, '+z', '#ff3b30');
    }
    room.backSign([door.name, '為民服務'], { bg: '#2b3a52' }, 2.8, Math.min(W - 4, 7));
    room.addStation({ x: 0, z: cz + 1.3, radius: 2.4, label: '服務櫃台（補助、繳罰單）', action: 'government' });
    for (let k = 0; k < 3; k++) {
      // 等候區的椅子分兩邊，中間是走道
      room.bench(-2.7, -3.0 - k * 1.6, 3.2, '-z', '#5a6b7c');
      room.bench(2.7, -3.0 - k * 1.6, 3.2, '-z', '#5a6b7c');
    }
    room.plant(W / 2 - 0.6, -0.8, 1.2);
    return room;
  },

  school(door, rand) {
    const room = new RoomBuilder({ width: 10, depth: 9, height: 3.3, seed: door.id, floor: 'wood', floorColor: '#e6d6bf', wallColor: '#f4f1e6' });
    room.sign(['交通安全教育', '紅燈停・綠燈行・禮讓行人'], 0, 1.9, -9 + 0.03, 4.4, 1.3, '+z', { bg: '#2f4f3a', fg: '#ffffff', border: false });
    room.table(0, -7.6, 1.8, 0.7, { color: '#8a6a4a' });
    room.person(-1.4, -7.8, '+z', staff(rand, UNIFORMS.suit));
    room.addStation({ x: 0, z: -6.6, radius: 1.6, label: '上交通安全課', action: 'school' });
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 4; c++) {
        const x = -3.3 + c * 2.2;
        const z = -5.6 + r * 1.5;
        room.table(x, z, 0.65, 0.45, { color: '#c8a27a' });
        room.chair(x, z + 0.45, '-z', '#5a6b7c');
        if (rand.chance(0.4)) room.person(x, z + 0.38, '-z', customer(rand), 'sit');
      }
    }
    for (let k = 0; k < 3; k++) room.window(-5 + 0.02, 1.1, -1.8 - k * 2.6, 1.8, 1.5, '+x');
    return room;
  },

  temple(door, rand) {
    const room = new RoomBuilder({ width: 12, depth: 14, height: 6, seed: door.id, floor: 'concrete', floorColor: '#c9a48a', wallColor: '#a8322a', ceilingColor: '#5a1a14', trimColor: '#e8c66a', lights: 'spots', lightColor: '#ffc56a' });
    room.lightLevel = 0.8;
    const D = 14;
    room.box(-3.5, 0, -D, 3.5, 1.2, -D + 2.2, '#8a1a10', { solid: true });
    room.box(-3.6, 1.2, -D, 3.6, 1.3, -D + 2.3, '#e8c66a', { mat: 'gloss' });
    for (const x of [-1.6, 0, 1.6]) {
      room.box(x - 0.45, 1.3, -D + 0.5, x + 0.45, 2.9, -D + 1.3, '#c9a64a', { mat: 'gloss' }); // 神像
      room.box(x - 0.3, 2.9, -D + 0.6, x + 0.3, 3.4, -D + 1.2, '#e8c66a', { mat: 'gloss' });
    }
    room.box(-0.6, 0, -D + 4.2, 0.6, 0.9, -D + 5.4, '#4a3b2f', { solid: true }); // 香爐
    room.glowBox(-0.5, 0.9, -D + 4.3, 0.5, 1.05, -D + 5.3, '#ff8a3a');
    room.table(0, -D + 3.0, 3.2, 0.9, { color: '#8a1a10', height: 0.9 });
    for (const x of [-4.5, 4.5]) {
      room.pillar(x, -D + 3, 0.6, '#b22222');
      room.pillar(x, -D + 8, 0.6, '#b22222');
    }
    for (let k = 0; k < 6; k++) room.glowBox(-4 + k * 1.6 - 0.2, 4.6, -D / 2 - 0.2, -4 + k * 1.6 + 0.2, 5.1, -D / 2 + 0.2, '#ff3a2a'); // 燈籠
    room.sign([door.name], 0, 4.6, -D + 0.03, 4.4, 1.0, '+z', { bg: '#1a1a1a', fg: '#e8c66a' });
    room.person(3.0, -D + 3.6, '-x', staff(rand, UNIFORMS.monk));
    room.addStation({ x: 0, z: -D + 6.2, radius: 2.0, label: '拜拜、求籤、捐香油錢', action: 'temple' });
    return room;
  },

  cinema(door, rand) {
    const { width, depth } = roomSize(door, 13, 16, 11, 13, rand);
    const room = new RoomBuilder({ width, depth, height: 4.5, seed: door.id, floor: 'carpet', floorColor: '#a33a4a', wallColor: '#2b2230', ceilingColor: '#1a141f', lights: 'spots', lightColor: '#ffd27a', trimColor: '#c9a64a' });
    room.lightLevel = 0.7;
    const W = width;
    const D = depth;
    room.counter(0, -D + 2.2, 6, 0.8, '+z', { color: '#1a141f', top: '#c9a64a' });
    room.glowBox(2.0, 1.0, -D + 1.9, 2.7, 1.8, -D + 2.5, '#ffe27a'); // 爆米花機
    room.person(-1.0, -D + 1.4, '+z', staff(rand, UNIFORMS.shop));
    room.backSign([door.name, '今日上映'], { bg: '#111111', fg: '#ffd700' }, 3.4, 7);
    MOVIES.forEach(({ title, genre }, k) => room.sign([title, genre], -W / 2 + 0.03, 2.0, -2.5 - k * 2.0, 1.2, 1.7, '+x', { bg: ['#3a1f5a', '#5a1f2a', '#1f3a5a', '#2a4a1f'][k], fg: '#ffffff' }));
    room.addStation({ x: 0, z: -D + 3.2, radius: 1.8, label: '買電影票', action: 'cinema' });
    room.box(W / 2 - 3, 0, -D + 0.02, W / 2 - 1, 2.6, -D + 0.06, '#0a0a0a'); // 影廳入口
    room.plant(W / 2 - 0.6, -0.8, 1.0);
    return room;
  },

  gym(door, rand) {
    const { width, depth } = roomSize(door, 12, 16, 12, 15, rand);
    const room = new RoomBuilder({ width, depth, height: 3.6, seed: door.id, floor: 'concrete', floorColor: '#5a5d62', wallColor: '#e9edf0', lightColor: '#ffffff' });
    const W = width;
    const D = depth;
    for (let k = 0; k < 4; k++) {
      const x = -W / 2 + 1.5 + k * 1.6;
      room.box(x - 0.4, 0, -D + 1.0, x + 0.4, 0.25, -D + 2.8, '#1b1d20', { solid: true }); // 跑步機
      room.box(x - 0.35, 0.25, -D + 1.0, x + 0.35, 1.3, -D + 1.15, '#2b2f36');
      room.glowBox(x - 0.18, 1.1, -D + 1.15, x + 0.18, 1.3, -D + 1.18, '#7fd3ff');
    }
    room.mirror(0, 0.3, -D + 0.02, W - 2, 2.4, '+z');
    for (let k = 0; k < 3; k++) {
      const z = -3 - k * 2.2;
      room.box(W / 2 - 1.4, 0, z - 0.8, W / 2 - 0.4, 1.5, z + 0.8, '#3a3f44', { solid: true }); // 啞鈴架
      for (let r = 0; r < 4; r++) room.box(W / 2 - 1.35, 0.3 + r * 0.3, z - 0.7, W / 2 - 0.45, 0.42 + r * 0.3, z + 0.7, '#1b1d20', { mat: 'gloss' });
    }
    room.counter(-W / 2 + 1.5, -2.4, 2.2, 0.7, '+x', { color: '#ff9147', top: '#2b2b2b' });
    room.person(-W / 2 + 0.8, -2.4, '+x', staff(rand, UNIFORMS.shop));
    room.sign([door.name], -W / 2 + 0.03, 2.6, -4.5, 3, 0.8, '+x', { bg: '#111111', fg: '#ff9147' });
    room.addStation({ x: -W / 2 + 2.6, z: -2.4, radius: 1.5, label: '櫃台（健身、買次數卡）', action: 'gym' });
    room.person(-W / 2 + 1.5, -D + 1.9, '-z', customer(rand));
    return room;
  },

  fire(door, rand) {
    const room = new RoomBuilder({ width: 14, depth: 16, height: 5.5, seed: door.id, floor: 'concrete', wallColor: '#ece9e4' });
    // 消防車（簡單的造型）
    const x = -2;
    room.box(x - 1.3, 0.5, -14.5, x + 1.3, 3.0, -6.5, '#c41e1e', { solid: true });
    room.box(x - 1.3, 0.5, -6.5, x + 1.3, 2.6, -4.5, '#c41e1e', { solid: true });
    room.box(x - 1.25, 1.7, -4.6, x + 1.25, 2.5, -4.48, '#2c3a44', { mat: 'gloss' });
    room.box(x - 1.32, 1.2, -14.4, x + 1.32, 1.4, -4.6, '#f2f2f2');
    for (const z of [-13, -11, -6]) for (const s of [-1, 1]) room.box(x + s * 1.3 - 0.15, 0, z - 0.5, x + s * 1.3 + 0.15, 1.0, z + 0.5, '#1b1d20');
    room.glowBox(x - 0.8, 2.6, -5.6, x + 0.8, 2.8, -5.2, '#ff2a2a');
    for (let k = 0; k < 5; k++) room.box(5.5, 0, -3 - k * 1.2, 6.8, 2.0, -2.2 - k * 1.2, '#d9b53a', { solid: true }); // 裝備櫃
    room.sign([door.name, '119 緊急救護'], 6.97, 2.8, -6, 3.6, 1.0, '-x', { bg: '#b31212' });
    room.person(4.5, -2.2, '-x', staff(rand, UNIFORMS.fire));
    room.addStation({ x: 3.5, z: -2.2, radius: 1.6, label: '值班台（急救包紮）', action: 'fire' });
    return room;
  },

  office(door, rand) {
    const { width, depth } = roomSize(door, 13, 18, 11, 14, rand);
    const room = new RoomBuilder({ width, depth, height: 5, seed: door.id, floor: 'marble', floorColor: '#e9e9e6', wallColor: '#e9e9e6', lightColor: '#ffffff' });
    const W = width;
    const D = depth;
    room.counter(-W / 4, -D / 2 + 1.5, 3.2, 0.8, '+z', { color: '#3b3b3d', top: '#e9e9e6' });
    room.person(-W / 4, -D / 2 + 0.7, '+z', staff(rand, UNIFORMS.guard));
    room.addStation({ x: -W / 4, z: -D / 2 + 2.6, radius: 1.6, label: '櫃台（臨時工作）', action: 'office' });
    for (let k = 0; k < 3; k++) room.elevator(-W / 2 + 3 + k * 2.4, -D + 0.05, '+z');
    for (let k = 0; k < 3; k++) room.box(W / 4 - 1.2 + k * 1.2, 0, -D / 2 - 0.3, W / 4 - 1.1 + k * 1.2, 1.0, -D / 2 + 0.3, '#9aa0a6', { mat: 'gloss', solid: true }); // 閘門
    room.sign([door.name, '樓層介紹'], W / 2 - 0.03, 2.4, -D / 2 - 1.5, 2.6, 1.4, '-x', { bg: '#2b2f36' });
    room.sofa(W / 2 - 1.0, -2.6, 2.2, '-x', '#3b4a5a');
    room.plant(-W / 2 + 0.7, -0.8, 1.5);
    room.plant(W / 2 - 0.7, -D + 0.7, 1.5);
    return room;
  },

  /** 教會：長椅、講台、十字架、彩色玻璃窗（地圖資料裡和廟一樣是「宗教場所」） */
  church(door, rand) {
    const W = 12;
    const D = 16;
    const room = new RoomBuilder({ width: W, depth: D, height: 6.5, seed: door.id, floor: 'wood', floorColor: '#d8c6a8', wallColor: '#f4efe6', ceilingColor: '#efe8dc', trimColor: '#6b4a2f', lights: 'spots', lightColor: '#fff2dc' });
    room.lightLevel = 0.9;
    // 講台、講桌、十字架
    room.box(-W / 2 + 0.3, 0, -D, W / 2 - 0.3, 0.45, -D + 3.2, '#8a6a4a', { solid: true });
    room.box(-0.45, 0.45, -D + 2.0, 0.45, 1.55, -D + 2.6, '#5a3c24', { solid: true });
    room.glowBox(-0.12, 2.2, -D + 0.02, 0.12, 4.6, -D + 0.1, '#ffe2a8');
    room.glowBox(-0.9, 3.6, -D + 0.02, 0.9, 3.84, -D + 0.1, '#ffe2a8');
    room.person(0, -D + 1.5, '+z', staff(rand, UNIFORMS.suit), 'stand', 0.45);
    // 鋼琴
    room.box(W / 2 - 2.6, 0.45, -D + 0.4, W / 2 - 0.8, 1.6, -D + 1.1, '#1b1d20', { mat: 'gloss' });
    // 兩邊牆上的彩色玻璃窗
    const glass = ['#7fb3ff', '#ffcf6a', '#ff8a7a', '#9be37f', '#c792ea'];
    for (let k = 0; k < 3; k++) {
      const z = -3.6 - k * 3.8;
      room.panel(-W / 2 + 0.02, 2.2, z, 1.1, 2.6, '+x', rand.pick(glass));
      room.panel(W / 2 - 0.02, 2.2, z, 1.1, 2.6, '-x', rand.pick(glass));
    }
    // 長椅：中間留走道，大家面向講台
    for (let r = 0; r < 5; r++) {
      const z = -3.4 - r * 1.6;
      for (const x of [-2.9, 2.9]) {
        room.bench(x, z, 3.8, '-z', '#7a5a3a');
        if (rand.chance(0.3)) room.person(x + rand.range(-1.2, 1.2), z + 0.02, '-z', customer(rand), 'sit');
      }
    }
    room.sign([door.name], -W / 2 + 0.03, 2.7, -1.8, 3.2, 0.7, '+x', { bg: '#f4efe6', fg: '#6b4a2f', border: false });
    room.addStation({ x: 0, z: -D + 4.6, radius: 2.0, label: '禱告、奉獻', action: 'church' });
    room.plant(W / 2 - 0.7, -0.8, 1.1);
    return room;
  },

  /**
   * 台北 101 的 89 樓觀景台（在購物中心的售票處買票搭電梯上來）：四面落地窗，
   * 窗外是從 382 公尺高看出去的真實城市（room.sky：InteriorSystem 在 101 頂端拍一張 360 度的畫面當背景）。
   * 有四個方向的望遠鏡（說明那個方向看得到什麼）、紀念品店、咖啡吧；從電梯（大門）離開回到 1 樓門口。
   */
  observatory(door, rand) {
    const W = 26;
    const D = 18;
    const H = 4.4;
    const wallColor = '#2b2d31';
    const room = new RoomBuilder({ width: W, depth: D, height: H, seed: door.id, floor: 'carpet', floorColor: '#4a4d55', wallColor, ceilingColor: '#1f2023', trimColor: '#9aa0a6', lights: 'spots', lightColor: '#fff2dc', open: ['back', 'front', 'left', 'right'] });
    room.lightLevel = 0.85;
    room.sky = true;
    const frame = '#17181b';
    const sill = 0.55;
    const head = H - 0.55;
    // 落地窗：窗台（有碰撞）、窗框、上方的橫樑；門那一面中間是電梯間的牆
    const pane = (x0, z0, x1, z1) => {
      const length = Math.hypot(x1 - x0, z1 - z0);
      const count = Math.max(1, Math.round(length / 2.2));
      room.box(x0, 0, z0, x1, sill, z1, frame, { solid: true });
      room.box(x0, head, z0, x1, H, z1, frame);
      for (let k = 0; k <= count; k++) {
        const x = x0 + ((x1 - x0) * k) / count;
        const z = z0 + ((z1 - z0) * k) / count;
        room.box(x - 0.07, sill, z - 0.07, x + 0.07, head, z + 0.07, frame);
      }
    };
    pane(-W / 2, -D, W / 2, -D + 0.3); // 後面
    pane(-W / 2, -D, -W / 2 + 0.3, 0); // 左邊
    pane(W / 2 - 0.3, -D, W / 2, 0); // 右邊
    pane(-W / 2, -0.3, -4.2, 0); // 門那一面：電梯間兩邊
    pane(4.2, -0.3, W / 2, 0);
    room.box(-4.2, 0, -0.25, 4.2, H, 0, wallColor, { solid: true }); // 電梯間的牆（大門在中間）
    room.box(-1.3, 0, -0.29, 1.3, 2.5, -0.25, '#3a3f44', { mat: 'gloss' });
    room.box(-1.2, 0, -0.31, 1.2, 2.4, -0.29, '#8e959c', { mat: 'gloss' });
    room.elevator(-2.9, -0.31, '-z');
    room.elevator(2.9, -0.31, '-z');
    room.sign(['89F 觀景台', '高速電梯（下樓）'], 0, 3.05, -0.33, 4.2, 0.9, '-z', { bg: '#1b1b1b', fg: '#e8c66a' });
    const exit = room.stations.find((station) => station.action === 'exit');
    if (exit) exit.label = '搭電梯下樓（回到 1 樓門口）';

    // 望遠鏡：四個方向（房間的方向換算成真實的東西南北）
    const n = Math.hypot(door.nx, door.nz) || 1;
    const sin = door.nx / n;
    const cos = door.nz / n;
    const compass = (rx, rz) => {
      const wx = rx * cos + rz * sin;
      const wz = -rx * sin + rz * cos;
      const deg = ((Math.atan2(wx, -wz) * 180) / Math.PI + 360) % 360;
      return ['north', 'east', 'south', 'west'][Math.round(deg / 90) % 4];
    };
    const names = { north: '北', east: '東', south: '南', west: '西' };
    const telescope = (x, z, facing, rx, rz) => {
      const f = room.frame(x, z, facing);
      room.lbox(f, -0.07, 0, -0.07, 0.07, 1.1, 0.07, '#c9a64a', { mat: 'gloss', solid: true });
      room.lbox(f, -0.15, 1.1, -0.18, 0.15, 1.32, 0.2, '#2b2d31', { mat: 'gloss' });
      room.lbox(f, -0.1, 1.15, 0.2, 0.1, 1.28, 0.26, '#111111');
      const dir = compass(rx, rz);
      room.addStation({ x: x - rx * 1.0, z: z - rz * 1.0, radius: 1.1, label: `望遠鏡（往${names[dir]}邊看）`, action: 'telescope', data: dir });
    };
    telescope(0, -D + 1.0, '-z', 0, -1);
    telescope(-W / 2 + 1.0, -D / 2, '-x', -1, 0);
    telescope(W / 2 - 1.0, -D / 2, '+x', 1, 0);
    telescope(-8, -1.0, '+z', 0, 1);

    // 中間的核心：說明看板
    room.pillar(0, -10, 2.4, wallColor);
    room.sign(['台北 101 觀景台', '89 樓・382 公尺'], 0, 2.3, -10 + 1.21, 2.2, 1.0, '+z', { bg: '#1b1b1b', fg: '#e8c66a' });
    // 紀念品店、咖啡吧
    room.counter(-6, -11.2, 3.2, 0.8, '+z', { color: '#2b2d31', top: '#c9a64a' });
    room.person(-6, -11.9, '+z', staff(rand, UNIFORMS.hotel));
    room.shelf(-6, -12.6, 3.2, 0.45, 1.8, '+z', { items: ['#e8c66a', '#c41e1e', '#2f7a1f', '#1d4fa8', '#ffffff'] });
    room.addStation({ x: -6, z: -10.1, radius: 1.4, label: '紀念品店', action: 'shop', data: 'souvenir' });
    room.counter(6, -11.2, 3.2, 0.8, '+z', { color: '#5a3c24', top: '#e9dcc2' });
    room.person(6, -11.9, '+z', staff(rand, UNIFORMS.cafe));
    room.addStation({ x: 6, z: -10.1, radius: 1.4, label: '觀景台咖啡（飲料、甜點）', action: 'food', data: 'cafe' });
    // 看風景的遊客（不擋到望遠鏡）
    const away = () => (rand.chance(0.5) ? rand.range(-15.5, -11.5) : rand.range(-6.5, -3.5));
    for (let k = 0; k < 6; k++) {
      const side = k % 3;
      if (side === 0) room.person((rand.chance(0.5) ? 1 : -1) * rand.range(2.5, 10), -D + 1.3, '-z', customer(rand));
      else if (side === 1) room.person(-W / 2 + 1.3, away(), '-x', customer(rand));
      else room.person(W / 2 - 1.3, away(), '+x', customer(rand));
    }
    return room;
  },

  /** 別人的公寓：大廳（信箱、電梯、管理員）；可以買下來當家 */
  lobby(door, rand) {
    const room = new RoomBuilder({ width: 7.5, depth: 8, height: 3.2, seed: door.id, floor: 'tile', floorColor: '#e8e4dc', wallColor: '#ece6da', lightColor: '#fff4e0' });
    for (let r = 0; r < 4; r++) for (let c = 0; c < 6; c++) room.box(-3.7, 0.9 + r * 0.32, -1.5 - c * 0.42, -3.45, 1.18 + r * 0.32, -1.14 - c * 0.42, '#b0a48f'); // 信箱
    room.block(-3.75, -4.1, -3.4, -1.0, 2.2);
    room.elevator(0.6, -7.95, '+z');
    for (let k = 0; k < 8; k++) room.box(2.3, 0, -7.9 + k * 0.32, 3.7, 0.18 * (8 - k), -7.58 + k * 0.32, '#cfc6b8'); // 樓梯
    room.block(2.3, -8, 3.75, -5.3, 2);
    if (door.levels >= 6) {
      room.counter(2.4, -2.8, 1.8, 0.6, '-x', { color: '#6b4a2f', top: '#d9d4ca' });
      room.person(3.1, -2.8, '-x', staff(rand, UNIFORMS.guard));
    }
    room.addStation({ x: 0.6, z: -6.6, radius: 1.5, label: '電梯（看房子）', action: 'realestate' });
    return room;
  },

  /** 你的家：客廳、臥室、廚房 */
  home(door, rand, { night = 0, decor = {} } = {}) {
    const room = new RoomBuilder({ width: 11, depth: 9, height: 3.0, seed: door.id, floor: 'wood', wallColor: '#f5f0e6', lights: 'panel', lightColor: '#fff2dc', doorColor: '#6b3a2a' });
    const sky = night > 0.5 ? '#1c2a4a' : '#cfe8ff';
    // 客廳
    room.rug(-2.2, -3.8, 3.2, 2.4, '#7a8b99');
    room.sofa(-2.2, -2.4, 2.4, '-z', '#5b6b7a');
    room.table(-2.2, -3.8, 1.2, 0.6, { color: '#8a6a4a', height: 0.42 });
    room.box(-3.8, 0, -6.4, -0.6, 0.5, -6.0, '#3b3b3d', { solid: true });
    room.tv(-2.2, 0.6, -6.25, 1.8, '+z');
    room.addStation({ x: -2.2, z: -3.0, radius: 1.3, label: '看電視', action: 'tv' });
    // 臥室
    room.bed(-4.4, -7.6, '+x', '#9bb8d3');
    room.addStation({ x: -2.9, z: -7.6, radius: 1.3, label: '睡覺（存檔、生命值全滿）', action: 'sleep' });
    room.wakeSpot = { x: -2.55, z: -7.35, yaw: -Math.PI / 2 }; // 昏倒送醫後在床邊醒來，面向廚房
    room.wardrobe(-1.2, -8.65, 1.8, '+z');
    room.addStation({ x: -1.2, z: -7.6, radius: 1.1, label: '衣櫃（換衣服）', action: 'wardrobe' });
    // 廚房、餐桌
    room.box(3.2, 0, -8.95, 5.45, 0.92, -8.35, '#d9d4ca', { solid: true });
    room.box(3.2, 0.92, -8.95, 5.45, 0.96, -8.3, '#3b3b3d', { mat: 'gloss' });
    room.box(4.85, 0, -8.95, 5.45, 1.9, -8.25, '#e8e8e8', { mat: 'gloss', solid: true }); // 冰箱
    room.addStation({ x: 4.6, z: -7.5, radius: 1.2, label: '冰箱（吃點東西）', action: 'fridge' });
    room.dining(3.4, -5.2, { color: '#c8a27a', chairColor: '#6d4c33', width: 1.2, depth: 0.8 });
    // 置物櫃：在書店、3C、生活用品店、百貨公司買的東西放在這裡
    room.shelf(5.25, -2.9, 1.6, 0.45, 1.8, '-x', { frame: '#c8b49a', items: ['#c94c4c', '#3c7de8', '#f2c14e', '#2f9e6a', '#9c5cd4', '#f4f4f2'] });
    room.addStation({ x: 4.3, z: -2.9, radius: 1.1, label: '置物櫃（我買的東西）', action: 'cabinet' });
    homeDecor(room, decor); // [我的東西] 買的擺飾
    // 窗戶、植物、鑰匙架（叫出自己的車）
    room.window(-5.48, 1.0, -4.0, 2.0, 1.5, '+x', sky);
    room.window(2.0, 1.0, -8.98, 1.6, 1.4, '+z', sky);
    room.plant(5.0, -1.0, 1.0);
    room.box(1.6, 1.3, -0.08, 2.2, 1.6, -0.04, '#6b4a2f');
    room.addStation({ x: 1.9, z: -0.9, radius: 1.0, label: '鑰匙架（叫出我的車）', action: 'garage' });
    room.sign(['我的家', door.address || ''], 0, 2.45, -8.98, 1.8, 0.45, '+z', { bg: '#f5f0e6', fg: '#6b4a2f', border: false });
    return room;
  },
};

/**
 * 依照門（建築）的用途做出室內；night：外面的天色（0 白天～1 晚上），窗戶的顏色用；
 * variant：同一棟建築裡的其他房間（'observatory' 台北 101 的 89 樓觀景台）。
 */
export function planInterior(door, { isHome = false, night = 0, variant = null, items = null } = {}) {
  const rand = createRandom(door.id * 13 + 7);
  RoomBuilder.night = night;
  if (variant === 'jail') return LAYOUTS.jail(door, rand); // [監獄] 警察局的拘留室
  if (variant === 'observatory') return LAYOUTS.observatory(door, rand);
  if (door.flight) return airplaneCabin(door, rand); // [交通] 觀光飛行
  if (door.mrt) return variant === 'train' ? metroTrain(door, rand) : metroStation(door, rand, variant); // [交通] 捷運（[捷運逼卡] variant：'arrive' 下車、'transfer' 轉乘）
  if (isHome) return LAYOUTS.home(door, rand, { night, decor: decorFor(items) });
  const use = door.use;
  if (use === 'home') return LAYOUTS.lobby(door, rand);
  if (use === 'temple' && isChurch(door)) return LAYOUTS.church(door, rand);
  const layout = LAYOUTS[use] ?? LAYOUTS.store;
  return layout(door, rand);
}
