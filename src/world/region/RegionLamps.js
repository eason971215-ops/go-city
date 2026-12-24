import { BufferAttribute, BufferGeometry, Mesh } from 'three';
import { freeAfterUpload } from './regionGeometry.js';

/**
 * [北台灣] 信義區外面的路燈在晚上的光：照在地上的光圈（形狀跟著地形的高低，背景執行緒算好的，見 lampPools.js），
 * 還有燈頭的位置（離玩家最近的幾盞會放真的光源，見 NightLights）。跟著附近的街道載入、拆掉。
 */
const HEAD_OFFSET = 1.5; // 燈頭在燈桿前方多遠（和 NightLights 一樣）
const LAMP_HEAD_Y = 6.1;
const WALL_HEAD_Y = 4.2;
const BEAM_AT = [5, 10, 17]; // 車頭燈的光：看前方這幾個距離的地有多高（公尺）
const BEAM_TURN = 6; // 每台車隔幾格畫面看一次

export class RegionLamps {
  constructor(streets, material) {
    this.material = material; // 和信義區的光圈共用（亮度一起變）
    this.tiles = new Map(); // t.key → { mesh, heads, t }
    this.on = false;
    this.frame = 0;
    this.region = streets.region;
    this.size = streets.size;
    this.beams = new WeakMap(); // 車子 → 車頭燈的光要斜多少
    streets.listen(this);
  }

  add(t) {
    const { pools, lamps } = t.data;
    if (!lamps.length) return;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(pools.position, 3));
    geometry.setAttribute('uv', new BufferAttribute(pools.uv, 2, true));
    geometry.setIndex(new BufferAttribute(pools.index, 1));
    geometry.computeBoundingSphere();
    for (const a of [...Object.values(geometry.attributes), geometry.index]) a.onUpload(freeAfterUpload);
    const mesh = new Mesh(geometry, this.material);
    mesh.name = 'StreetLightPools';
    mesh.matrixAutoUpdate = false;
    mesh.visible = this.on;
    t.group.add(mesh); // 拆掉街道時一起清掉
    const heads = new Float32Array((lamps.length / 5) * 3);
    for (let k = 0; k < lamps.length / 5; k++) {
      const rotation = lamps[k * 5 + 3];
      heads[k * 3] = t.ox + lamps[k * 5] + Math.sin(rotation) * HEAD_OFFSET;
      heads[k * 3 + 1] = lamps[k * 5 + 1] + (lamps[k * 5 + 4] === 2 ? WALL_HEAD_Y : LAMP_HEAD_Y);
      heads[k * 3 + 2] = t.oz + lamps[k * 5 + 2] + Math.cos(rotation) * HEAD_OFFSET;
    }
    this.tiles.set(t.key, { mesh, heads, t });
  }

  remove(t) {
    this.tiles.delete(t.key);
  }

  /** 天黑、天亮 */
  show(on) {
    if (on === this.on) return;
    this.on = on;
    for (const { mesh } of this.tiles.values()) mesh.visible = on;
  }

  /**
   * 車頭燈照在路上的光要往上（正）還是往下斜多少：前面的路會彎上去、彎下去，
   * 照著車子自己的坡度會埋進路面，所以看前方幾個點，取不會埋進去的角度。信義區裡面、高架橋上照車子自己的坡度
   */
  beamPitch(car, index, stretch = 1) {
    const p = car.position;
    const { region } = this;
    if (region.inCore(p.x, p.z) || Math.abs(p.y - region.terrainAt(p.x, p.z)) > 1.5) return car.groundPitch; // 橋上、隧道裡
    let beam = this.beams.get(car);
    if (!beam) this.beams.set(car, (beam = { pitch: car.groundPitch, target: car.groundPitch, x: p.x, z: p.z }));
    if ((index + this.frame) % BEAM_TURN === 0 || Math.abs(p.x - beam.x) + Math.abs(p.z - beam.z) > 8) {
      let slope = -Infinity;
      for (const at of BEAM_AT) {
        const d = at * stretch;
        slope = Math.max(slope, (region.heightAt(p.x + car.fx * d, p.z + car.fz * d) + 0.04 - p.y) / d);
      }
      beam.target = Math.atan(Math.min(0.4, Math.max(-0.4, slope)));
      if (Math.abs(p.x - beam.x) + Math.abs(p.z - beam.z) > 8) beam.pitch = beam.target; // 剛搬過來的車
      beam.x = p.x;
      beam.z = p.z;
    }
    beam.pitch += (beam.target - beam.pitch) * 0.2;
    return beam.pitch;
  }

  /** (x, z) 附近那幾格的燈頭位置：visit(heads) */
  near(x, z, reach, visit) {
    for (const { heads, t } of this.tiles.values()) {
      if (x < t.ox - reach || z < t.oz - reach || x > t.ox + this.size + reach || z > t.oz + this.size + reach) continue;
      visit(heads);
    }
  }
}
