import { describe, expect, it } from 'vitest';
import { SpatialGrid, segmentHitsRect } from '../engine/math/spatialGrid.js';
import { createRng } from '../engine/math/rng.js';

describe('spatial grid', () => {
  it('finds the same points as checking every point', () => {
    const rng = createRng(3);
    const pts = Array.from({ length: 5000 }, (_, i) => ({ i, x: rng() * 2048, z: rng() * 2048 }));
    const grid = new SpatialGrid(32);
    for (const p of pts) grid.insert(p, p.x, p.z, p.x, p.z);
    for (let k = 0; k < 20; k++) {
      const x0 = rng() * 1800;
      const z0 = rng() * 1800;
      const x1 = x0 + rng() * 300;
      const z1 = z0 + rng() * 300;
      const inside = (p) => p.x >= x0 && p.x <= x1 && p.z >= z0 && p.z <= z1;
      const found = [];
      grid.query(x0, z0, x1, z1, (p) => inside(p) && found.push(p.i));
      expect(found.sort((a, b) => a - b)).toEqual(pts.filter(inside).map((p) => p.i));
    }
  });

  it('reports an item spanning many cells only once', () => {
    const grid = new SpatialGrid(32);
    const long = { id: 'edge' };
    grid.insert(long, 0, 0, 2048, 10);
    let n = 0;
    grid.query(0, 0, 2048, 2048, () => n++);
    expect(n).toBe(1);
  });
});

describe('segmentHitsRect', () => {
  const R = [10, 10, 20, 20];
  it('one end inside', () => expect(segmentHitsRect(15, 15, 50, 50, ...R)).toBe(true));
  it('passes through, both ends outside', () => expect(segmentHitsRect(0, 15, 40, 15, ...R)).toBe(true));
  it('misses', () => expect(segmentHitsRect(0, 0, 40, 5, ...R)).toBe(false));
  it('diagonal miss near a corner', () => expect(segmentHitsRect(0, 25, 9, 40, ...R)).toBe(false));
  it('vertical through', () => expect(segmentHitsRect(12, -5, 12, 50, ...R)).toBe(true));
});
