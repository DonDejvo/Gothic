import { describe, expect, it } from 'vitest';
import { meanValueCoordinates } from '../engine/math/polygon.js';

const mix = (w, poly) => [w.reduce((s, v, i) => s + v * poly[i][0], 0), w.reduce((s, v, i) => s + v * poly[i][1], 0)];

describe('mean value coordinates', () => {
  const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const lShape = [[0, 0], [20, 0], [20, 8], [8, 8], [8, 20], [0, 20]]; // not convex

  it('reproduce the point and sum to 1 (inside, outside, convex or not)', () => {
    for (const [poly, pts] of [[square, [[3, 4], [9.9, 0.1], [5, 5], [15, 3]]], [lShape, [[4, 4], [15, 4], [4, 15], [12, 12]]]]) {
      for (const [x, z] of pts) {
        const w = meanValueCoordinates(x, z, poly);
        expect(w.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 9);
        const [mx, mz] = mix(w, poly);
        expect(mx).toBeCloseTo(x, 6);
        expect(mz).toBeCloseTo(z, 6);
      }
    }
  });

  it('points on a corner or an edge', () => {
    expect(meanValueCoordinates(10, 0, square)).toEqual([0, 1, 0, 0]);
    const w = meanValueCoordinates(5, 0, square);
    expect(w[0]).toBeCloseTo(0.5);
    expect(w[1]).toBeCloseTo(0.5);
  });

  it('moving the polygon moves the point with it; moving one corner moves nearby points most', () => {
    const w = meanValueCoordinates(3, 4, square);
    const moved = square.map(([x, z]) => [x + 7, z - 2]);
    const [x, z] = mix(w, moved);
    expect(x).toBeCloseTo(10);
    expect(z).toBeCloseTo(2);
    const oneCorner = square.map((p, i) => (i === 2 ? [14, 14] : p));
    const near = mix(meanValueCoordinates(8, 8, square), oneCorner);
    const far = mix(meanValueCoordinates(2, 2, square), oneCorner);
    expect(Math.hypot(near[0] - 8, near[1] - 8)).toBeGreaterThan(Math.hypot(far[0] - 2, far[1] - 2) * 3);
  });
});
