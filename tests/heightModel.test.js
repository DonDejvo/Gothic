import { describe, expect, it } from 'vitest';
import { evalHeightModel, fitHeightModel } from '../gen/terrain/heightModel.js';

describe('area height model', () => {
  it('one point: flat everywhere', () => {
    const m = fitHeightModel([[100, 100, 42]]);
    expect(m.kind).toBe(0);
    expect(evalHeightModel(m, 0, 0)).toBe(42);
    expect(evalHeightModel(m, 2000, 900)).toBe(42);
  });

  it('two points: ramp along them, level across', () => {
    const m = fitHeightModel([
      [0, 0, 10],
      [100, 0, 30],
    ]);
    expect(m.kind).toBe(1);
    expect(evalHeightModel(m, 50, 0)).toBeCloseTo(20, 3);
    expect(evalHeightModel(m, 50, 80)).toBeCloseTo(20, 3); // across the line: same height
    expect(evalHeightModel(m, -500, 0)).toBe(10); // clamped to the points' range
  });

  it('three points on a line behave like two', () => {
    const m = fitHeightModel([
      [0, 0, 0],
      [50, 50, 5],
      [100, 100, 10],
    ]);
    expect(m.kind).toBe(1);
    expect(evalHeightModel(m, 75, 75)).toBeCloseTo(7.5, 3);
  });

  it('spline passes exactly through every point and stays in range', () => {
    const pts = [
      [1024, 1024, 40],
      [1500, 1024, 55],
      [1024, 600, 50],
      [600, 1024, 35],
      [1024, 1450, 25],
      [700, 700, 45],
      [1350, 1350, 38],
    ];
    const m = fitHeightModel(pts);
    expect(m.kind).toBe(2);
    for (const [x, z, h] of pts) expect(evalHeightModel(m, x, z)).toBeCloseTo(h, 4);
    for (let i = 0; i < 50; i++) {
      const h = evalHeightModel(m, 500 + i * 20, 400 + i * 22);
      expect(h).toBeGreaterThanOrEqual(25);
      expect(h).toBeLessThanOrEqual(55);
    }
  });

  it('duplicate points are reported', () => {
    expect(() =>
      fitHeightModel([
        [0, 0, 1],
        [0, 0, 2],
        [10, 30, 3],
      ]),
    ).toThrow(/duplicate/);
  });
});
