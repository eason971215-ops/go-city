import { createRandom } from './random.js';

/**
 * 2D 平滑雜訊（value noise），用來產生自然起伏的地形與樹林分布。
 * 回傳值大約介於 -1 到 1。
 */
export function createNoise2D(seed) {
  const rand = createRandom(seed);
  const values = new Float32Array(256);
  const order = new Uint8Array(256);
  const perm = new Uint8Array(512);

  for (let i = 0; i < 256; i++) {
    order[i] = i;
    values[i] = rand.next() * 2 - 1;
  }
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand.next() * (i + 1));
    const temp = order[i];
    order[i] = order[j];
    order[j] = temp;
  }
  for (let i = 0; i < 512; i++) perm[i] = order[i & 255];

  const lattice = (ix, iz) => values[perm[(ix & 255) + perm[iz & 255]]];

  return function noise(x, z) {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fz = z - iz;
    const ux = fx * fx * (3 - 2 * fx);
    const uz = fz * fz * (3 - 2 * fz);
    const a = lattice(ix, iz);
    const b = lattice(ix + 1, iz);
    const c = lattice(ix, iz + 1);
    const d = lattice(ix + 1, iz + 1);
    return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
  };
}

/** 疊加多層雜訊（fractal Brownian motion），讓地形有大起伏也有小細節 */
export function fbm(noise, x, z, octaves = 4, lacunarity = 2, gain = 0.5) {
  let sum = 0;
  let amplitude = 1;
  let frequency = 1;
  let total = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amplitude * noise(x * frequency, z * frequency);
    total += amplitude;
    amplitude *= gain;
    frequency *= lacunarity;
  }
  return sum / total;
}
