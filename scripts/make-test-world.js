// TEMPORARY: writes a noise heightmap so the renderer has something to show before the world
// generator (world editor) exists. Output uses the real format: content/assets/world/heightmap.{json,bin}.
//
//   npm run make:test-world [-- seed]

import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodeGridFromFloat, gridHeader } from '../engine/io/grid.js';
import { emptyManifest, recordAsset } from '../engine/io/manifest.js';
import { hash2 } from '../engine/math/rng.js';

const SEED = Number(process.argv[2] ?? 1);
const N = 2049;
const RANGE = /** @type {[number, number]} */ ([0, 300]);

const smooth = (t) => t * t * (3 - 2 * t);
const smoothstep = (a, b, x) => smooth(Math.max(0, Math.min(1, (x - a) / (b - a))));

function valueNoise(x, z, seed) {
  const i = Math.floor(x);
  const j = Math.floor(z);
  const u = smooth(x - i);
  const v = smooth(z - j);
  const a = hash2(i, j, seed);
  const b = hash2(i + 1, j, seed);
  const c = hash2(i, j + 1, seed);
  const d = hash2(i + 1, j + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x, z, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise(x, z, seed + o * 101) * amp;
    norm += amp;
    x *= 2.03;
    z *= 2.03;
    amp *= 0.5;
  }
  return sum / norm;
}

// sharp crests: 1 - |2n - 1| turns the smooth noise into ridges
function ridged(x, z, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    const n = 1 - Math.abs(2 * valueNoise(x, z, seed + o * 131) - 1);
    sum += n * n * amp;
    norm += amp;
    x *= 2.1;
    z *= 2.1;
    amp *= 0.5;
  }
  return sum / norm;
}

// A valley ringed by mountains: low rolling ground in the middle, ridged peaks toward the edges.
function height(x, z) {
  const dx = x / 2048 - 0.5;
  const dz = z / 2048 - 0.5;
  const warp = (fbm(x / 400, z / 400, 3, SEED + 7) - 0.5) * 0.25;
  const d = Math.hypot(dx, dz) * 2 + warp; // 0 center, 1 edge middle
  const rim = smoothstep(0.55, 0.92, d);

  const valley = 30 + 35 * fbm(x / 350, z / 350, 4, SEED);
  const mountains = 140 + 150 * ridged(x / 260, z / 260, 5, SEED + 3);
  const detail = (fbm(x / 22, z / 22, 2, SEED + 11) - 0.5) * 3;
  return valley + (mountains - valley) * rim + detail;
}

const t0 = performance.now();
const heights = new Float32Array(N * N);
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) heights[j * N + i] = height(i, j);

const header = gridHeader({ width: N, height: N, type: 'u16', spacing: 1, range: RANGE });
const raw = encodeGridFromFloat(header, heights);

const root = fileURLToPath(new URL('../content/', import.meta.url));
mkdirSync(root + 'assets/world', { recursive: true });
writeFileSync(root + 'assets/world/heightmap.json', JSON.stringify(header, null, 2) + '\n');
writeFileSync(root + 'assets/world/heightmap.bin', raw);

const manifestPath = root + 'assets/manifest.json';
const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : emptyManifest();
recordAsset(manifest, 'world:heightmap', {
  files: ['world/heightmap.json', 'world/heightmap.bin'],
  recipeInput: { testWorld: true, seed: SEED },
  generator: 'test-world@1',
});
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

console.log(`test heightmap ${N}x${N} written in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
