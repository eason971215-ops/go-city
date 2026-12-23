import { BoxGeometry, CanvasTexture, DoubleSide, Group, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three';

/**
 * [警察] 警車的外觀（加在一般轎車上面）：車頂紅藍警示燈、車身兩側的「警察」字樣。
 * 自己這邊的警車（PoliceCars）、多人連線時別的玩家那邊的警車（RemotePolice、RemoteCars）都用這個。
 */
const RED = ['#4a0a0a', '#ff2a2a']; // [沒亮, 亮]
const BLUE = ['#0a1a4a', '#2f6bff'];

let shared = null; // 所有警車共用的形狀和材質（第一次用到才建立）
const plates = new Map(); // 字樣的寬度 → PlaneGeometry

function decalTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#163a8a';
  ctx.fillRect(0, 0, 512, 64);
  ctx.fillStyle = '#f2c230';
  ctx.fillRect(0, 50, 512, 8);
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 40px "Microsoft JhengHei", "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('警 察  POLICE  110', 256, 27);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

function plateGeometry(width) {
  const key = width.toFixed(2);
  if (!plates.has(key)) plates.set(key, new PlaneGeometry(width, 0.3));
  return plates.get(key);
}

/** spec：車款的尺寸（length、width、height）。原點在車子中心的地面，車頭朝 -Z（和車子模型一樣） */
export function buildCopLook(spec) {
  shared ??= {
    decal: new MeshBasicMaterial({ map: decalTexture(), side: DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2 }),
    dark: new MeshBasicMaterial({ color: '#15171b' }),
    bar: new BoxGeometry(1.15, 0.1, 0.26),
    lamp: new BoxGeometry(0.5, 0.12, 0.22),
  };
  const group = new Group();
  group.name = 'CopLook';
  const roof = spec.height ?? 1.5;
  const red = new MeshBasicMaterial({ color: RED[0], toneMapped: false });
  const blue = new MeshBasicMaterial({ color: BLUE[0], toneMapped: false });
  const bar = new Mesh(shared.bar, shared.dark);
  bar.position.set(0, roof + 0.05, 0.25);
  const left = new Mesh(shared.lamp, red);
  left.position.set(-0.29, roof + 0.13, 0.25);
  const right = new Mesh(shared.lamp, blue);
  right.position.set(0.29, roof + 0.13, 0.25);
  group.add(bar, left, right);
  const plate = plateGeometry(Math.min(2.6, spec.length * 0.56));
  for (const side of [-1, 1]) {
    const mesh = new Mesh(plate, shared.decal);
    mesh.rotation.y = (side * Math.PI) / 2;
    mesh.position.set(side * (spec.width / 2 + 0.012), 0.72, 0.05);
    group.add(mesh);
  }
  return {
    group,
    /** 警示燈：on = 出動中，phase = 現在輪到紅燈還是藍燈 */
    flash(on, phase) {
      red.color.set(RED[on && phase ? 1 : 0]);
      blue.color.set(BLUE[on && !phase ? 1 : 0]);
    },
    dispose() {
      red.dispose();
      blue.dispose();
    },
  };
}
