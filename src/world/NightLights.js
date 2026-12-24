import {
  AdditiveBlending,
  BufferGeometry,
  CanvasTexture,
  Color,
  DynamicDrawUsage,
  Euler,
  Float32BufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  PointLight,
  Quaternion,
  SpotLight,
  Vector3,
} from 'three';
import { clamp, smoothstep } from '../utils/math.js';
import { RegionLamps } from './region/RegionLamps.js';

const UP = new Vector3(0, 1, 0);
const LAMP_LIGHTS = 6; // 玩家附近幾盞路燈有真的光源（會照亮人物、車子和牆）
const LAMP_INTENSITY = 60;
const LAMP_RANGE = 24;
const TUNNEL_LIGHTS = 0.8; // [北台灣隧道] 隧道裡的燈多亮（和晚上的路燈比）
const BRIGHT = new Color(1, 1, 1);
const DIM = new Color(0.16, 0.16, 0.16);
const LAMP_HEAD_Y = 6.1; // 燈泡離人行道的高度
const WALL_HEAD_Y = 4.2; // [夜間道路] 巷子牆上的路燈有多高
const ONE = new Vector3(1, 1, 1);
const ZERO = new Matrix4().makeScale(0, 0, 0);
const POOL_RADIUS = 9; // 路燈照亮的半徑 // [夜間道路] 7.5 → 9
const HEAD_OFFSET = 1.5; // 燈頭在燈桿前方多遠（往馬路那邊）
const BEAM_LENGTH = 16; // 車頭燈照在路上的長度
const BEAM_WIDTH = 6;
const BEAM_NEAR = 2.1; // 光的起點在車身中心前方多遠（以一般轎車為準）
const PLAYER_BEAM = 1.7; // [夜間道路] 玩家的車頭燈照在路上的光長幾倍（看得到更前面的路）
const HEADLIGHT_INTENSITY = 75; // [夜間道路] 玩家頭燈（真的聚光燈）亮度：40 → 75
const HEADLIGHT_RANGE = 95; // 照多遠：70 → 95

/** 白色中心、往外漸暗的圖（疊加混色時，黑色等於沒有光） */
function glowTexture(draw) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 128, 128);
  draw(ctx);
  return new CanvasTexture(canvas);
}

/**
 * 路燈照在地上的光：人行道上一塊、馬路上一塊（人行道比馬路高，分開才會貼著地面）。
 * 座標以燈桿底部為原點，+Z 是燈臂朝向馬路的方向，路緣在 z = 0.6。
 */
function createPoolGeometry(curbHeight) {
  const positions = [];
  const uvs = [];
  const indices = [];
  const quad = (x0, x1, z0, z1, y) => {
    const base = positions.length / 3;
    for (const [x, z] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]) {
      positions.push(x, y, z);
      uvs.push((x + POOL_RADIUS) / (2 * POOL_RADIUS), 1 - (z - HEAD_OFFSET + POOL_RADIUS) / (2 * POOL_RADIUS));
    }
    indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  };
  quad(-8, 8, -3.4, 0.6, 0.006); // 人行道 // [夜間道路] ±6.5 → ±8（光圈變大）
  quad(-POOL_RADIUS, POOL_RADIUS, 0.6, HEAD_OFFSET + POOL_RADIUS, -curbHeight + 0.016); // 馬路（比標線 0.01 高一點，標線也會被照亮）
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** 高架橋中央分隔島上的路燈：只照在同一高度的路面上（燈在 z = 0，往 +Z 照向車道） */
function createDeckPoolGeometry() {
  const geometry = new BufferGeometry();
  const x0 = -POOL_RADIUS;
  const x1 = POOL_RADIUS;
  const z0 = 0.3;
  const z1 = HEAD_OFFSET + POOL_RADIUS;
  const v = (z) => 1 - (z - HEAD_OFFSET + POOL_RADIUS) / (2 * POOL_RADIUS);
  geometry.setAttribute('position', new Float32BufferAttribute([x0, 0.016, z0, x1, 0.016, z0, x1, 0.016, z1, x0, 0.016, z1], 3));
  geometry.setAttribute('uv', new Float32BufferAttribute([0, v(z0), 1, v(z0), 1, v(z1), 0, v(z1)], 2));
  geometry.setIndex([0, 2, 1, 0, 3, 2]);
  geometry.computeVertexNormals();
  return geometry;
}

/** 路燈光圈：每盞路燈一個，位置固定 */
function buildPools(geometry, material, lights, name) {
  const pools = new InstancedMesh(geometry, material, Math.max(1, lights.length));
  pools.name = name;
  pools.count = lights.length;
  const matrix = new Matrix4();
  const position = new Vector3();
  const rotation = new Quaternion();
  lights.forEach((light, i) => {
    rotation.setFromAxisAngle(UP, light.rotation);
    matrix.compose(position.set(light.x, light.y, light.z), rotation, ONE);
    pools.setMatrixAt(i, matrix);
  });
  pools.computeBoundingSphere();
  pools.visible = false;
  return pools;
}

/** 車頭燈照在路上的光：車頭前方一片扇形（車子面向 -Z） */
function createBeamGeometry() {
  const near = -BEAM_NEAR;
  const far = near - BEAM_LENGTH;
  const w = BEAM_WIDTH / 2;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-w, 0.02, near, w, 0.02, near, w, 0.02, far, -w, 0.02, far], 3));
  geometry.setAttribute('uv', new Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.computeVertexNormals();
  return geometry;
}

const additive = (map, color) =>
  new MeshBasicMaterial({
    map,
    color,
    transparent: true,
    opacity: 0,
    blending: AdditiveBlending,
    depthWrite: false,
    // 要比路面（-4）、人行道（-5）、標線（-6）更前面，不然從遠一點的地方看，光會被路面蓋住
    polygonOffset: true,
    polygonOffsetFactor: -7,
    polygonOffsetUnits: -14,
  });

/**
 * 晚上的燈光效果（很省效能的做法：不是真的光源，而是疊加在地面上的光暈）：
 * 路燈下的光圈、車頭燈照在路上的光，以及玩家車子一盞真的頭燈（會照亮前面的建築和車）。
 */
export class NightLights {
  /** streets（選用）：[北台灣] 信義區外面的街道（RegionStreets） */
  constructor({ scene, streetLights, vehicles, curbHeight, streets = null }) {
    this.vehicles = vehicles;

    // 1. 路燈的光圈（位置固定，建一次就好）
    const poolTexture = glowTexture((ctx) => {
      const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.4, 'rgba(175,175,175,1)'); // [夜間道路] 光圈中間亮的範圍大一點
      g.addColorStop(0.78, 'rgba(55,55,55,1)');
      g.addColorStop(1, 'rgba(0,0,0,1)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 128, 128);
    });
    this.poolMaterial = additive(poolTexture, '#ffc77d');
    // 人行道上的路燈（光圈分人行道、馬路兩塊）；高架橋上的路燈（光圈只有路面一塊）
    const sidewalkLights = streetLights.filter((light) => !light.deck);
    const deckLights = streetLights.filter((light) => light.deck);
    this.pools = buildPools(createPoolGeometry(curbHeight), this.poolMaterial, sidewalkLights, 'StreetLightPools');
    this.deckPools = buildPools(createDeckPoolGeometry(), this.poolMaterial, deckLights, 'HighwayLightPools');
    scene.add(this.pools, this.deckPools);
    this.region = streets ? new RegionLamps(streets, this.poolMaterial) : null;

    // 2. 車頭燈照在路上的光（每台車一片，跟著車子移動）：往前越來越寬的扇形，邊緣柔和
    const beamTexture = glowTexture((ctx) => {
      const image = ctx.createImageData(128, 128);
      for (let y = 0; y < 128; y++) {
        const v = 1 - (y + 0.5) / 128; // 圖的最上面是最遠的地方
        const halfWidth = 0.16 + 0.32 * v;
        const along = smoothstep(0, 0.1, v) * (1 - smoothstep(0.3, 1, v));
        for (let x = 0; x < 128; x++) {
          const across = Math.abs((x + 0.5) / 128 - 0.5) / halfWidth;
          const value = Math.round(255 * along * (1 - smoothstep(0.45, 1, across)));
          const p = (y * 128 + x) * 4;
          image.data[p] = image.data[p + 1] = image.data[p + 2] = value;
          image.data[p + 3] = 255;
        }
      }
      ctx.putImageData(image, 0, 0);
    });
    this.beamMaterial = additive(beamTexture, '#fff0d2');
    this.beams = new InstancedMesh(createBeamGeometry(), this.beamMaterial, vehicles.cars.length);
    this.beams.name = 'HeadlightBeams';
    this.beams.instanceMatrix.setUsage(DynamicDrawUsage);
    this.beams.frustumCulled = false;
    this.beams.visible = false;
    // [北台灣隧道] 每台車的光可以不一樣亮：隧道裡本來就很亮，車頭燈照在路上只看得到一點點
    for (let i = 0; i < vehicles.cars.length; i++) this.beams.setColorAt(i, BRIGHT);
    this.beams.instanceColor.setUsage(DynamicDrawUsage);
    this._beamDim = new Uint8Array(vehicles.cars.length);
    this._beamTurn = 0;
    scene.add(this.beams);

    // 3. 玩家車子的頭燈：一盞真的聚光燈（白天亮度為 0，數量不變才不用重新編譯著色器）
    this.headlight = new SpotLight('#fff1d6', 0, HEADLIGHT_RANGE, 0.6, 0.55, 1);
    this.headlight.name = 'PlayerHeadlight';
    this.headlight.castShadow = false;
    scene.add(this.headlight, this.headlight.target);

    // 4. 離玩家最近的幾盞路燈：真的點光源（數量固定，白天亮度為 0）
    this._lampHeads = new Float32Array(streetLights.length * 3);
    streetLights.forEach((light, i) => {
      this._lampHeads[i * 3] = light.x + Math.sin(light.rotation) * HEAD_OFFSET;
      this._lampHeads[i * 3 + 1] = light.y + (light.wall ? WALL_HEAD_Y : LAMP_HEAD_Y);
      this._lampHeads[i * 3 + 2] = light.z + Math.cos(light.rotation) * HEAD_OFFSET;
    });
    this._inTunnel = false; // [北台灣隧道] 玩家在隧道裡面
    this._lampFade = 1;
    this.lampLights = [];
    for (let i = 0; i < LAMP_LIGHTS; i++) {
      const light = new PointLight('#ffcf94', 0, LAMP_RANGE, 2);
      light.name = 'StreetLamp';
      light.castShadow = false;
      scene.add(light);
      this.lampLights.push(light);
    }
    this._nearHead = new Float32Array((LAMP_LIGHTS + 1) * 3); // 最近的幾盞：燈頭的位置
    this._nearDist = new Float32Array(LAMP_LIGHTS + 1);

    this._matrix = new Matrix4();
    this._position = new Vector3();
    this._rotation = new Quaternion();
    this._scale = new Vector3();
    this._tilt = new Euler();
  }

  /**
   * lights：城市燈光 0～1；playerCar：玩家正在開的車（沒有就是 null）；
   * focus：玩家附近要照亮的中心點（x, z）；wetness：路面濕的程度（濕的路面反光比較強）；player：玩家的位置
   */
  update(lights, playerCar, focus, wetness = 0, player = focus) {
    const on = lights > 0.02;
    this.pools.visible = on;
    this.deckPools.visible = on && this.deckPools.count > 0;
    this.region?.show(on);
    if (on && this.region) this.region.frame++;
    this.beams.visible = on;
    this.poolMaterial.opacity = lights * (0.72 + wetness * 0.3); // [夜間道路] 0.55 → 0.72
    this.beamMaterial.opacity = lights * (0.75 + wetness * 0.3); // [夜間道路] 0.6 → 0.75
    // [北台灣隧道] 在隧道裡：真的光源換成隧道的燈（白天也亮）。進出洞口時先暗下來、換好再亮起來
    const tunnels = this.region?.region.tunnels;
    const inside = Boolean(tunnels) && tunnels.tubeAt(player.x, player.y + 0.3, player.z) !== null;
    if (inside !== this._inTunnel) {
      this._lampFade = Math.max(0, this._lampFade - 0.15);
      if (this._lampFade === 0) this._inTunnel = inside;
    } else this._lampFade = Math.min(1, this._lampFade + 0.1);
    this._updateLampLights((this._inTunnel ? TUNNEL_LIGHTS : on ? lights : 0) * this._lampFade, focus, this._inTunnel ? tunnels : null);

    if (on) {
      const { cars } = this.vehicles;
      this._beamTurn = (this._beamTurn + 1) % 8; // [北台灣隧道] 每台車每 8 格畫面看一次是不是在隧道裡
      for (let i = 0; i < cars.length; i++) {
        const car = cars[i];
        if (car.headLight > 0) {
          if (tunnels && i % 8 === this._beamTurn) {
            const dim = tunnels.tubeAt(car.position.x, car.position.y + 0.3, car.position.z) !== null ? 1 : 0;
            if (dim !== this._beamDim[i]) {
              this._beamDim[i] = dim;
              this.beams.setColorAt(i, dim ? DIM : BRIGHT);
              this.beams.instanceColor.needsUpdate = true;
            }
          }
          // 光從車頭前緣開始：機車的光比較窄、比較短，公車的比較寬
          const kind = car.spec.kind;
          const mine = car === playerCar; // [夜間道路] 玩家的車：光照得比較遠
          const sx = kind === 'scooter' ? 0.5 : kind === 'bus' ? 1.2 : mine ? 1.15 : 1;
          const sz = (kind === 'scooter' ? 0.7 : 1) * (mine ? PLAYER_BEAM : 1);
          const ahead = car.halfLength - 0.2 - BEAM_NEAR * sz;
          // [北台灣] 山坡上：光跟著車子的坡度斜，再抬高一點點（坡度會變，才不會埋進路面）
          const pitch = this.region?.beamPitch(car, i, sz) ?? car.groundPitch;
          const tilted = Math.abs(pitch) + Math.abs(car.groundRoll) > 0.004;
          if (tilted) this._rotation.setFromEuler(this._tilt.set(pitch, car.yaw, car.groundRoll, 'YXZ'));
          else this._rotation.setFromAxisAngle(UP, car.yaw);
          const lift = tilted ? Math.tan(pitch) * ahead + 0.05 : 0;
          this._position.set(car.position.x + car.fx * ahead, car.position.y + lift, car.position.z + car.fz * ahead);
          this._matrix.compose(this._position, this._rotation, this._scale.set(sx, 1, sz));
          this.beams.setMatrixAt(i, this._matrix);
        } else this.beams.setMatrixAt(i, ZERO);
      }
      this.beams.instanceMatrix.needsUpdate = true;
    }

    const spot = this.headlight;
    if (on && playerCar && playerCar.headLight > 0) {
      const p = playerCar.position;
      // headLight 大於 1 是遠光燈（玩家的超跑）：更亮、照得更遠
      const boost = Math.max(1, playerCar.headLight);
      spot.intensity = lights * HEADLIGHT_INTENSITY * boost;
      spot.distance = HEADLIGHT_RANGE * boost;
      const front = playerCar.halfLength - 0.25;
      const slope = Math.tan(clamp(playerCar.groundPitch, -0.6, 0.6)); // [北台灣] 上坡、下坡
      spot.position.set(p.x + playerCar.fx * front, p.y + slope * front + (playerCar.spec.kind === 'scooter' ? 1 : 0.8), p.z + playerCar.fz * front);
      spot.target.position.set(p.x + playerCar.fx * 30 * boost, p.y + slope * 30 * boost - 1.2, p.z + playerCar.fz * 30 * boost);
    } else spot.intensity = 0;
  }

  /**
   * 把真的光源放到離玩家最近的路燈上。
   * 第 7 近那盞的距離當作「淡出距離」：光源換到別盞路燈的那一刻亮度剛好是 0，看不出跳動。
   */
  _updateLampLights(lights, focus, tunnels = null) {
    const { lampLights } = this;
    if (lights <= 0 || !focus) {
      for (const light of lampLights) light.intensity = 0;
      return;
    }
    const near = this._nearHead;
    const dist = this._nearDist;
    const keep = LAMP_LIGHTS + 1;
    dist.fill(Infinity);
    const visit = (heads) => {
      for (let i = 0, n = heads.length; i < n; i += 3) {
        const dx = heads[i] - focus.x;
        const dz = heads[i + 2] - focus.z;
        const d = dx * dx + dz * dz;
        if (d >= dist[keep - 1]) continue;
        let k = keep - 1;
        while (k > 0 && dist[k - 1] > d) {
          dist[k] = dist[k - 1];
          near.copyWithin(k * 3, k * 3 - 3, k * 3);
          k--;
        }
        dist[k] = d;
        near[k * 3] = heads[i];
        near[k * 3 + 1] = heads[i + 1];
        near[k * 3 + 2] = heads[i + 2];
      }
    };
    if (tunnels) tunnels.lampsNear(focus.x, focus.z, 60, visit);
    else {
      visit(this._lampHeads);
      this.region?.near(focus.x, focus.z, 120, visit);
    }
    const fadeEnd = Math.sqrt(dist[keep - 1]);
    for (let k = 0; k < LAMP_LIGHTS; k++) {
      const light = lampLights[k];
      if (dist[k] === Infinity) {
        light.intensity = 0;
        continue;
      }
      light.position.set(near[k * 3], near[k * 3 + 1], near[k * 3 + 2]);
      const fade = fadeEnd === Infinity ? 1 : 1 - smoothstep(fadeEnd * 0.6, fadeEnd, Math.sqrt(dist[k]));
      light.intensity = lights * LAMP_INTENSITY * fade;
    }
  }
}
