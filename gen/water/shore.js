// Shore map: where water is near, for foliage that only grows at the water's edge (reeds, cattails).
// Made by Build Geometry after the water (world/shore.json + .bin): 1 byte per texel on the splat map's grid
// (2 m): 255 = IN water (no foliage at all there, also not in shallow rivers), 0..254 on land = how close the
// water's edge is (254 = right at it, 0 = away from water).
//
//   on land:   254 next to the water, fading to 0 at REACH meters away, and only if the ground is at most
//              BANK meters above that water's surface (not on top of a cliff above a river)
// Distance to the water: two passes over the grid ("chamfer distance transform": each texel takes the smallest
// of its already-visited neighbours' distance + the step to them), carrying the nearest water's surface height.

import { WaterSurface } from '../../engine/world/waterSurface.js';

export const SHORE_SPACING = 2;
/** shore map value of a texel under water */
export const IN_WATER = 255;
export const REACH = 10;
export const BANK = 6;

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * @param {import('../../engine/io/mesh.js').MeshData | null} waterMesh  world/water.mesh (buildWater)
 * @param {(x: number, z: number) => number} groundAt
 * @param {number} size  texels per side (the splat map's, 1025 for a 2048 m world)
 * @returns {Uint8Array}  size * size bytes, row by row (z), like the splat map
 */
export function buildShoreMap(waterMesh, groundAt, size) {
  const out = new Uint8Array(size * size);
  if (!waterMesh) return out;
  const surface = new WaterSurface(waterMesh);
  const dist = new Float32Array(size * size).fill(Infinity);
  const level = new Float32Array(size * size); // surface height of the nearest water
  const ground = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      const x = i * SHORE_SPACING;
      const z = j * SHORE_SPACING;
      ground[k] = groundAt(x, z);
      const y = surface.surfaceAt(x, z);
      if (y !== null && ground[k] < y) {
        dist[k] = 0;
        level[k] = y;
        out[k] = IN_WATER;
      }
    }
  }
  // distance transform: forward pass (from the top left), then backward pass (from the bottom right)
  const S = SHORE_SPACING;
  const D = S * Math.SQRT2;
  const relax = (k, n, step) => {
    if (dist[n] + step < dist[k]) {
      dist[k] = dist[n] + step;
      level[k] = level[n];
    }
  };
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      if (i > 0) relax(k, k - 1, S);
      if (j > 0) {
        relax(k, k - size, S);
        if (i > 0) relax(k, k - size - 1, D);
        if (i < size - 1) relax(k, k - size + 1, D);
      }
    }
  }
  for (let j = size - 1; j >= 0; j--) {
    for (let i = size - 1; i >= 0; i--) {
      const k = j * size + i;
      if (i < size - 1) relax(k, k + 1, S);
      if (j < size - 1) {
        relax(k, k + size, S);
        if (i < size - 1) relax(k, k + size + 1, D);
        if (i > 0) relax(k, k + size - 1, D);
      }
    }
  }
  for (let k = 0; k < size * size; k++) {
    if (dist[k] === 0 || !Number.isFinite(dist[k])) continue;
    if (ground[k] - level[k] > BANK) continue;
    out[k] = Math.round(254 * (1 - smoothstep(S, REACH, dist[k])));
  }
  return out;
}
