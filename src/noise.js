// Two small textures, baked once at load, that everything else reads.
//
// The shaders used to build their noise out of sin() hashes, several octaves at
// a time, per pixel. A fetch from a tiling, mip-mapped texture is cheaper than
// one of those octaves, and unlike them it fades out properly with distance
// instead of shimmering.

import * as THREE from 'three';
import { toHalf } from './half.js';

const SIZE = 512;

// A private generator, so baking does not disturb anybody else's Math.random.
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Tiling value noise, summed over octaves and stretched to fill 0..1.
function fbm(size, freq, octaves, gain, rnd) {
  const out = new Float32Array(size * size);
  let amp = 1;
  for (let o = 0; o < octaves; o++, freq *= 2, amp *= gain) {
    const lattice = new Float32Array(freq * freq);
    for (let i = 0; i < lattice.length; i++) lattice[i] = rnd();
    // one row of weights serves every line, because the lattice divides the tile
    const i0 = new Int32Array(size), i1 = new Int32Array(size), w = new Float32Array(size);
    for (let x = 0; x < size; x++) {
      const u = x / size * freq, i = Math.floor(u), f = u - i;
      i0[x] = i % freq; i1[x] = (i + 1) % freq;
      w[x] = f * f * f * (f * (f * 6 - 15) + 10);
    }
    for (let y = 0; y < size; y++) {
      const a = i0[y] * freq, b = i1[y] * freq, v = w[y];
      for (let x = 0; x < size; x++) {
        const top = lattice[a + i0[x]] + (lattice[a + i1[x]] - lattice[a + i0[x]]) * w[x];
        const bot = lattice[b + i0[x]] + (lattice[b + i1[x]] - lattice[b + i0[x]]) * w[x];
        out[y * size + x] += (top + (bot - top) * v) * amp;
      }
    }
  }
  let lo = Infinity, hi = -Infinity;
  for (const v of out) { if (v < lo) lo = v; if (v > hi) hi = v; }
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) / (hi - lo);
  return out;
}

let noise = null;

// r = broad billows, g = fine detail, b = smooth swells, a = one value a texel
export function noiseTexture() {
  if (noise) return noise;
  const rnd = random(1742);
  const layers = [fbm(SIZE, 4, 6, 0.52, rnd), fbm(SIZE, 16, 5, 0.55, rnd), fbm(SIZE, 6, 2, 0.35, rnd)];
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(layers[c][i] * 255);
    data[i * 4 + 3] = Math.floor(rnd() * 256);
  }
  noise = new THREE.DataTexture(data, SIZE, SIZE, THREE.RGBAFormat);
  noise.wrapS = noise.wrapT = THREE.RepeatWrapping;
  noise.magFilter = THREE.LinearFilter;
  noise.minFilter = THREE.LinearMipmapLinearFilter;
  noise.generateMipmaps = true;
  noise.anisotropy = 4;
  noise.needsUpdate = true;
  return noise;
}

/* ------------------------------ the ranges ------------------------------- */

const AROUND = 2048;

// Ridged noise around a circle, so the skyline closes behind you with no seam.
function ridge(freqs, rough, rnd) {
  const out = new Float32Array(AROUND);
  let carry = null, amp = 1, total = 0;
  for (const freq of freqs) {
    const lattice = Array.from({ length: freq }, () => rnd());
    const next = new Float32Array(AROUND);
    for (let x = 0; x < AROUND; x++) {
      const u = x / AROUND * freq, i = Math.floor(u), f = u - i, s = f * f * (3 - 2 * f);
      const n = lattice[i % freq] + (lattice[(i + 1) % freq] - lattice[i % freq]) * s;
      const r = 1 - Math.abs(n * 2 - 1);
      // small crags gather on the high ground and leave the valleys smooth
      next[x] = r * (carry ? 0.25 + carry[x] * 0.95 : 1);
      out[x] += next[x] * amp;
    }
    carry = next; total += amp; amp *= rough;
  }
  for (let x = 0; x < AROUND; x++) out[x] /= total;
  return out;
}

let ranges = null;

// The height of three mountain ranges, as the sine of their elevation, for
// every bearing. One fetch replaces nine evaluations of a trig ridge.
export function rangeTexture() {
  if (ranges) return ranges;
  const rnd = random(90210);
  const far = ridge([5, 11, 23, 47, 97, 211, 431], 0.52, rnd);
  const mid = ridge([7, 15, 33, 71, 149, 307], 0.48, rnd);
  const near = ridge([9, 21, 45, 101, 223, 509], 0.40, rnd);
  const half = new Uint16Array(AROUND * 4);
  for (let x = 0; x < AROUND; x++) {
    half[x * 4] = toHalf(0.045 + Math.pow(far[x], 1.35) * 0.40);
    half[x * 4 + 1] = toHalf(0.025 + Math.pow(mid[x], 1.2) * 0.215);
    half[x * 4 + 2] = toHalf(0.008 + near[x] * 0.085);
    half[x * 4 + 3] = toHalf(1);
  }
  ranges = new THREE.DataTexture(half, AROUND, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  ranges.wrapS = THREE.RepeatWrapping;
  ranges.magFilter = ranges.minFilter = THREE.LinearFilter;
  ranges.generateMipmaps = false;
  ranges.needsUpdate = true;
  return ranges;
}
