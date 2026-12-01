import { describe, expect, it } from 'vitest';
import { buildWater, riverFall, riverFoam, riverProfile, resample, RIVER_STEP, WATER_STRIDE } from '../gen/water/water.js';
import { parseMesh, encodeMesh } from '../engine/io/mesh.js';

const square = (x0, z0, s) => [[x0, z0], [x0 + s, z0], [x0 + s, z0 + s], [x0, z0 + s]];

describe('water', () => {
  it('river surface never rises along the flow and sits depth above a smooth bed', () => {
    const bed = [10, 10.5, 9, 9.2, 8, 8, 8, 8, 8, 8, 8];
    const s = riverProfile(bed, 1.5);
    for (let k = 1; k < s.length; k++) expect(s[k]).toBeLessThanOrEqual(s[k - 1]);
    expect(s[s.length - 1]).toBeCloseTo(9.5); // flat end: bed 8 + 1.5
  });

  it('river surface stays below the lower bank', () => {
    const s = riverProfile([10, 10, 10, 10, 10], 2, [13, 13, 10.8, 13, 13]);
    expect(Math.max(...s.slice(2))).toBeLessThanOrEqual(10.6 + 1e-9);
    expect(s[0]).toBeLessThanOrEqual(12);
  });

  it('fall only where the surface drops steeply; foam fades in above it and out below it', () => {
    const surface = [];
    for (let k = 0; k < 60; k++) surface.push(k < 20 ? 50 : 20); // a 30 m drop at sample 20
    const fall = riverFall(surface, RIVER_STEP);
    expect(fall[5]).toBe(0);
    expect(fall[35]).toBe(0);
    expect(Math.max(...fall.slice(17, 23))).toBe(1);
    const foam = riverFoam(fall, RIVER_STEP);
    expect(foam[5]).toBe(0); // far above
    expect(foam[55]).toBe(0); // far below (> 30 m)
    expect(foam[26]).toBeGreaterThan(0.3); // pool below the fall
    // no jumps: neighbouring samples differ by less than 0.5
    for (let k = 1; k < foam.length; k++) expect(Math.abs(foam[k] - foam[k - 1])).toBeLessThan(0.5);
  });

  it('river surface never dips below the bed at the brink of a fall', () => {
    const bed = [];
    for (let k = 0; k < 40; k++) bed.push(k < 20 ? 50 : 50 - (k - 19) * 10); // flat, then a cliff
    const s = riverProfile(bed, 2);
    for (let k = 0; k < bed.length; k++) expect(s[k]).toBeGreaterThanOrEqual(bed[k] + 0.5 - 1e-9);
  });

  it('resample keeps both ends', () => {
    const p = resample([[0, 0], [10, 0], [10, 7]], 2);
    expect(p[0]).toEqual([0, 0]);
    expect(p[p.length - 1]).toEqual([10, 7]);
  });

  it('lake keeps cells near the polygon where the ground is below the water, drops the rest', () => {
    // a bowl: ground 0 inside x,z in [100,200], 30 m outside
    const ground = (x, z) => (x >= 100 && x <= 200 && z >= 100 && z <= 200 ? 0 : 30);
    const world = { size: 2048, areas: [{ id: 'lake', polygon: square(100, 100, 100), heights: [[150, 150, 0]], edge: 10, water: { height: 5, waves: 0.2 } }], lines: [] };
    const { mesh, lakes } = buildWater(world, ground);
    expect(lakes).toBe(1);
    expect(mesh).not.toBeNull();
    const m = /** @type {any} */ (mesh);
    expect(m.vertexStride).toBe(WATER_STRIDE);
    // all at the water height, within polygon + edge/2 + margin + one cell
    expect(m.bounds[1]).toBe(5);
    expect(m.bounds[4]).toBe(5);
    expect(m.bounds[0]).toBeGreaterThanOrEqual(100 - 4 - 7 - 4);
    expect(m.bounds[3]).toBeLessThanOrEqual(200 + 4 + 7 + 4);
    // round trip through the file format
    const back = parseMesh(encodeMesh(m));
    expect(back.vertexCount).toBe(m.vertexCount);
    expect(back.indices.length).toBe(m.indices.length);
  });

  it('no water -> no mesh; river follows the line and marks its waterfall', () => {
    expect(buildWater({ areas: [], lines: [] }, () => 0).mesh).toBeNull();
    // ground drops 40 m at z = 100
    const ground = (x, z) => (z < 100 ? 60 : 20) + (Math.abs(x - 50) > 3 ? 3 : 0); // a 3 m deep bed
    const world = { areas: [], lines: [{ id: 'r', points: [[50, 0], [50, 200]], width: 6, edge: 2, flatten: 1, carve: 2, water: { depth: 1, speed: 2 } }] };
    const { mesh, rivers } = buildWater(world, ground);
    expect(rivers).toBe(1);
    const m = /** @type {any} */ (mesh);
    const f = new Float32Array(m.vertexData.buffer, m.vertexData.byteOffset, (m.vertexCount * WATER_STRIDE) / 4);
    const foamAt = (k) => m.vertexData[k * WATER_STRIDE + 24];
    let maxFoam = 0;
    let foamFar = 0;
    for (let k = 0; k < m.vertexCount; k++) {
      const z = f[(k * WATER_STRIDE) / 4 + 2];
      if (Math.abs(z - 100) < 6) maxFoam = Math.max(maxFoam, foamAt(k));
      if (Math.abs(z - 100) > 30) foamFar = Math.max(foamFar, foamAt(k));
      expect(m.vertexData[k * WATER_STRIDE + 26]).toBe(255); // river flag
    }
    expect(maxFoam).toBe(255);
    expect(foamFar).toBe(0);
    expect(m.bounds[4]).toBeCloseTo(61); // top: bed 60 + depth 1
    // triangles are drawn lowest first (higher water drawn over lower, e.g. the river above its waterfall)
    const triY = (t) => [0, 1, 2].reduce((sum, c) => sum + f[(m.indices[t * 3 + c] * WATER_STRIDE) / 4 + 1], 0);
    for (let t = 1; t < m.indices.length / 3; t++) expect(triY(t)).toBeGreaterThanOrEqual(triY(t - 1) - 1e-4);
    // the fall is narrowed to the gorge: no fall vertex inside the walls (ground above the water there)
    for (let k = 0; k < m.vertexCount; k++) {
      if (m.vertexData[k * WATER_STRIDE + 27] < 200) continue;
      const o = (k * WATER_STRIDE) / 4;
      expect(f[o + 1]).toBeGreaterThan(ground(f[o], f[o + 2]) - 0.01);
    }
  });
});

import { WaterSurface } from '../engine/world/waterSurface.js';

describe('water surface lookup', () => {
  it('finds the lake height inside the lake, nothing outside, and skips falls', () => {
    const square = [[100, 100], [200, 100], [200, 200], [100, 200]];
    const bowl = (x, z) => (x >= 100 && x <= 200 && z >= 100 && z <= 200 ? 0 : 30);
    const lake = buildWater({ size: 2048, areas: [{ id: 'l', polygon: square, heights: [[150, 150, 0]], edge: 0, water: { height: 5 } }], lines: [] }, bowl);
    const q = new WaterSurface(/** @type {any} */ (lake.mesh));
    expect(q.surfaceAt(150, 150)).toBeCloseTo(5);
    expect(q.surfaceAt(500, 500)).toBeNull();
    // a river over a 40 m cliff: water above and below, nothing on the fall itself
    const cliff = (x, z) => (z < 100 ? 60 : 20) + (Math.abs(x - 50) > 3 ? 3 : 0);
    const river = buildWater({ areas: [], lines: [{ id: 'r', points: [[50, 0], [50, 200]], width: 6, edge: 2, flatten: 1, carve: 2, water: { depth: 1, speed: 2 } }] }, cliff);
    const r = new WaterSurface(/** @type {any} */ (river.mesh));
    expect(r.surfaceAt(50, 40)).toBeGreaterThan(60);
    expect(r.surfaceAt(50, 160)).toBeLessThan(23);
    expect(r.surfaceAt(50, 100)).toBeNull();
  });
});

import { buildShoreMap } from '../gen/water/shore.js';

describe('shore map', () => {
  it('255 in shallow water and next to it, fading away, 0 on high banks and far away', () => {
    // lake water at 5 m over a bowl: ground 4.8 inside x,z 100..200 (shallow), rising to 30 m outside;
    // a gentle beach on the west side (ground 6 m from x 80 to 100)
    const ground = (x, z) => (x >= 100 && x <= 200 && z >= 100 && z <= 200 ? 4.8 : x >= 80 && x < 100 && z >= 100 && z <= 200 ? 6 : 30);
    const world = { size: 2048, areas: [{ id: 'l', polygon: [[100, 100, 1], [200, 100, 1], [200, 200, 1], [100, 200, 1]], heights: [[150, 150, 0]], edge: 0, water: { height: 5 } }], lines: [] };
    const { mesh } = buildWater(world, ground);
    const size = 128; // 2 m texels: covers 0..254 m
    const shore = buildShoreMap(mesh, ground, size);
    const at = (x, z) => shore[Math.round(z / 2) * size + Math.round(x / 2)];
    expect(at(150, 150)).toBe(255); // shallow water
    expect(at(96, 150)).toBeGreaterThan(200); // beach right next to the water
    expect(at(84, 150)).toBeLessThan(at(96, 150)); // fading away from it
    expect(at(150, 96)).toBe(0); // 25 m high bank above the water: no reeds up there
    expect(at(20, 20)).toBe(0); // far away
  });
});
