import {
  AdditiveBlending,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
  ShaderMaterial,
} from 'three';

const BEAM_HEIGHT = 46;
const beamGeometry = new CylinderGeometry(1.5, 1.5, BEAM_HEIGHT, 28, 1, true).translate(0, BEAM_HEIGHT / 2, 0);
const ringGeometry = new RingGeometry(1.25, 1.65, 40).rotateX(-Math.PI / 2);
const shared = { time: { value: 0 } };

/**
 * 任務標記：一道往上漸漸變淡的光柱（遠遠就看得到）加上地上的光圈。
 * 不受霧影響，在城市另一頭也看得到。
 */
export class Beacon {
  constructor(scene, color) {
    this.color = new Color(color);
    this.beamMaterial = new ShaderMaterial({
      uniforms: { color: { value: this.color }, opacity: { value: 0.55 }, time: shared.time },
      vertexShader: /* glsl */ `
        varying float vHeight;
        varying vec3 vNormal;
        varying vec3 vView;
        void main() {
          vHeight = uv.y;
          vec4 world = modelMatrix * vec4(position, 1.0);
          vNormal = normalize(mat3(modelMatrix) * normal);
          vView = normalize(cameraPosition - world.xyz);
          gl_Position = projectionMatrix * viewMatrix * world;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 color;
        uniform float opacity;
        uniform float time;
        varying float vHeight;
        varying vec3 vNormal;
        varying vec3 vView;
        void main() {
          float rim = 1.0 - abs(dot(normalize(vNormal), normalize(vView)));
          float fade = pow(1.0 - vHeight, 1.8);
          float pulse = 0.82 + 0.18 * sin(time * 3.0 - vHeight * 14.0);
          gl_FragColor = vec4(color, opacity * fade * (0.3 + 0.7 * rim) * pulse);
          #include <colorspace_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      blending: AdditiveBlending,
    });
    this.ringMaterial = new MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.85, depthWrite: false, fog: false });

    this.group = new Group();
    this.group.name = 'Beacon';
    const beam = new Mesh(beamGeometry, this.beamMaterial);
    beam.frustumCulled = false;
    const ring = new Mesh(ringGeometry, this.ringMaterial);
    ring.position.y = 0.04;
    ring.renderOrder = 1;
    this.group.add(beam, ring);
    this.group.visible = false;
    scene.add(this.group);
  }

  show(x, y, z, color) {
    if (color) {
      this.color.set(color);
      this.ringMaterial.color.set(color); // [打工] 地上的光圈也換顏色（材質建立時複製了一份顏色，不會跟著光柱變）
    }
    this.group.position.set(x, y, z);
    this.group.visible = true;
  }

  hide() {
    this.group.visible = false;
  }

  /** 所有標記共用的動畫時間 */
  static tick(dt) {
    shared.time.value += dt;
  }
}
