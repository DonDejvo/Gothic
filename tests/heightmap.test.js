import { describe, expect, it } from 'vitest';
import { Heightmap } from '../engine/world/heightmap.js';

describe('heightmap', () => {
  // one cell with a twisted top: a = 0 (0,0), b = 10 (1,0), c = 20 (0,1), d = 0 (1,1)
  const hm = new Heightmap(2, 2, 1, new Float32Array([0, 10, 20, 0]));
  it('sampleTriangle follows the drawn triangles (a, c, b) and (b, c, d)', () => {
    expect(hm.sampleTriangle(0, 0)).toBe(0);
    expect(hm.sampleTriangle(1, 0)).toBe(10);
    expect(hm.sampleTriangle(0, 1)).toBe(20);
    expect(hm.sampleTriangle(0.25, 0.25)).toBeCloseTo(7.5); // first triangle: plane through a, b, c
    expect(hm.sampleTriangle(0.75, 0.75)).toBeCloseTo(7.5); // second: plane through b, c, d
    expect(hm.sampleTriangle(0.5, 0.5)).toBeCloseTo(15); // on the diagonal b-c: halfway between 10 and 20
    expect(hm.sample(0.5, 0.5)).toBeCloseTo(7.5); // bilinear is 7.5 m off there
  });
});
