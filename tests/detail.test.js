import { describe, expect, it } from 'vitest';
import { ringSides, simplifyPath, tolerance } from '../gen/models/detail.js';

describe('model detail rule', () => {
  it('tolerance: 4% of the size, at most 3 cm, divided by detail', () => {
    expect(tolerance(0.5, 1)).toBeCloseTo(0.02);
    expect(tolerance(20, 1)).toBeCloseTo(0.03);
    expect(tolerance(20, 0.5)).toBeCloseTo(0.06);
  });

  it('ring sides grow with the radius, at least 3', () => {
    expect(ringSides(0.35, 0.03)).toBe(8); // trunk
    expect(ringSides(0.012, 0.03)).toBe(3); // twig
    expect(ringSides(10, 0.001, 3, 16)).toBe(16); // capped
  });

  it('simplifyPath keeps the ends, drops points on a straight evenly narrowing tube, keeps a real bend', () => {
    const straight = simplifyPath([[0, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0]], [0.4, 0.3, 0.2, 0.1], 0.01);
    expect(straight.path).toEqual([[0, 0, 0], [0, 3, 0]]);
    expect(straight.radii).toEqual([0.4, 0.1]);
    const bent = simplifyPath([[0, 0, 0], [0.5, 1, 0], [0, 2, 0]], [0.1, 0.1, 0.1], 0.01);
    expect(bent.path.length).toBe(3);
  });
});
