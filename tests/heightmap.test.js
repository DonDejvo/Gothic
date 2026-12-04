import { describe, expect, it } from 'vitest';
import { Heightmap } from '../engine/world/heightmap.js';

describe('heightmap', () => {
  // one cell with a twisted top: a = 0 (0,0), b = 10 (1,0), c = 20 (0,1), d = 0 (1,1)
  const hm = new Heightmap(2, 2, 1, new Float32Array([0, 10, 20, 0]));
  it('sampleTriangle follows the drawn triangles (a, c, b) and (b, c, d)', () => {
    expect(hm.sampleTriangle(0, 0, 1)).toBe(0);
    expect(hm.sampleTriangle(1, 0, 1)).toBe(10);
    expect(hm.sampleTriangle(0, 1, 1)).toBe(20);
    expect(hm.sampleTriangle(0.25, 0.25, 1)).toBeCloseTo(7.5); // first triangle: plane through a, b, c
    expect(hm.sampleTriangle(0.75, 0.75, 1)).toBeCloseTo(7.5); // second: plane through b, c, d
    expect(hm.sampleTriangle(0.5, 0.5, 1)).toBeCloseTo(15); // on the diagonal b-c: halfway between 10 and 20
    expect(hm.sample(0.5, 0.5)).toBeCloseTo(7.5); // bilinear is 7.5 m off there
  });
  it('sampleTriangle defaults to the full-detail mesh cells (2 m: every other sample)', () => {
    // 3 x 3 samples; the 2 m cell only uses the corners, the middle row / column is skipped
    const big = new Heightmap(3, 3, 1, new Float32Array([0, 99, 10, 99, 99, 99, 20, 99, 0]));
    expect(big.sampleTriangle(2, 0)).toBe(10);
    expect(big.sampleTriangle(1, 1)).toBeCloseTo(15); // on the diagonal: halfway between 10 and 20
    expect(big.sampleTriangle(0.5, 0.5)).toBeCloseTo(7.5);
  });
});
