import { BufferGeometry, Color, Float32BufferAttribute, LineSegments, ShaderMaterial, Vector2, Vector3 } from 'three';
import { createRandom } from '../utils/random.js';

const DROPS = 16000; // 雨絲數量（大雨時全部出現，小雨只出現一部分）
const BOX = new Vector3(44, 22, 44); // 鏡頭周圍下雨的範圍（公尺）
const FALL_SPEED = 13; // 雨滴落下的速度（公尺／秒）
const STREAK = 1.1; // 每條雨絲的長度（公尺）

/**
 * 雨絲：每條雨絲是一條短線，位置在顯示卡上計算（每格畫面只更新幾個數字，非常省效能）。
 * 雨滴固定在世界座標裡落下，開車穿過雨中時雨絲會往後掠過；
 * 範圍跟著鏡頭走，超出範圍的雨滴會從另一邊繞回來。
 */
export class Rain {
  constructor(scene) {
    const rand = createRandom(4242);
    const seeds = new Float32Array(DROPS * 2 * 4);
    const positions = new Float32Array(DROPS * 2 * 3);
    for (let i = 0; i < DROPS; i++) {
      const x = rand.next();
      const y = rand.next();
      const z = rand.next();
      for (let end = 0; end < 2; end++) {
        const v = i * 2 + end;
        seeds.set([x, y, z, end], v * 4); // end：0 雨絲上端、1 下端
        positions.set([x, y, z], v * 3);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('seed', new Float32BufferAttribute(seeds, 4));

    this.uniforms = {
      center: { value: new Vector3() },
      box: { value: BOX.clone() },
      fall: { value: 0 },
      drift: { value: new Vector2() },
      streak: { value: new Vector3(0, -STREAK, 0) },
      amount: { value: 0 },
      color: { value: new Color('#c8d2de') },
      opacity: { value: 0.32 },
    };
    this.material = new ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute vec4 seed;
        uniform vec3 center;
        uniform vec3 box;
        uniform float fall;
        uniform vec2 drift;
        uniform vec3 streak;
        uniform float amount;
        varying float vAlpha;
        void main() {
          float jitter = 0.85 + 0.3 * fract(seed.x * 91.7 + seed.y * 13.3); // 每滴雨速度稍微不同
          vec3 p = seed.xyz * box;
          p.y -= fall * jitter;
          p.xz += drift * jitter;
          vec3 origin = center - box * 0.5;
          p = origin + mod(p - origin, box); // 超出範圍就從另一邊繞回來
          p += streak * jitter * seed.w;
          float show = step(fract(seed.z * 57.3 + seed.x * 23.9), amount);
          vec3 toCamera = p - cameraPosition;
          float nearFade = smoothstep(0.8, 3.0, length(toCamera)); // 貼在鏡頭前的雨絲淡掉
          float edgeFade = 1.0 - smoothstep(0.7, 1.0, length(toCamera.xz) / (box.x * 0.5));
          vAlpha = show * nearFade * edgeFade * mix(1.0, 0.25, seed.w);
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 color;
        uniform float opacity;
        varying float vAlpha;
        void main() {
          gl_FragColor = vec4(color, opacity * vAlpha);
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
    });

    this.mesh = new LineSegments(geometry, this.material);
    this.mesh.name = 'Rain';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);

    this._wind = new Vector2();
  }

  /** amount：雨量 0～1；wind：風（x, z 方向，公尺／秒）；brightness：亮度（晚上雨絲比較暗） */
  update(dt, { camera, amount, wind, brightness }) {
    const u = this.uniforms;
    this.mesh.visible = amount > 0.01;
    if (!this.mesh.visible) {
      u.fall.value = 0; // 雨停了就歸零，數字才不會越來越大
      u.drift.value.set(0, 0);
      return;
    }
    u.amount.value = amount;
    u.fall.value += FALL_SPEED * dt;
    u.drift.value.addScaledVector(wind, dt);
    u.streak.value.set(wind.x, -FALL_SPEED, wind.y).normalize().multiplyScalar(STREAK);
    u.center.value.copy(camera.position);
    u.color.value.setRGB(0.8, 0.84, 0.9).multiplyScalar(brightness);
    u.opacity.value = 0.3 + amount * 0.22;
  }
}
