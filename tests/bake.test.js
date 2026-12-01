import { describe, expect, it } from 'vitest';
import { bakeTerrain, decodeBaked, encodeBaked, lightAt, lightFalloff } from '../gen/lights/bake.js';

const flat = { sample: () => 10 };
const lamp = (x, z, range = 10) => ({ id: 'l', p: [x, 12, z], color: '#ffffff', intensity: 2, range });

describe('baked lights', () => {
  it('falloff: 1 at the light, 0 at and beyond the range', () => {
    expect(lightFalloff(0, 10)).toBe(1);
    expect(lightFalloff(10, 10)).toBe(0);
    expect(lightFalloff(15, 10)).toBe(0);
    expect(lightFalloff(5, 10)).toBeGreaterThan(lightFalloff(6, 10));
  });

  it('encoding keeps small values reasonably precise', () => {
    for (const v of [0, 0.01, 0.1, 0.5, 1, 2, 4]) expect(Math.abs(decodeBaked(encodeBaked(v)) - v)).toBeLessThan(0.03 + v * 0.02);
    expect(decodeBaked(encodeBaked(100))).toBe(4); // clamped
  });

  it('a light only lights surfaces facing it', () => {
    const up = lightAt([lamp(0, 0)], 0, 10, 0, 0, 1, 0)[0];
    const down = lightAt([lamp(0, 0)], 0, 10, 0, 0, -1, 0)[0];
    expect(up).toBeGreaterThan(0);
    expect(down).toBe(0);
  });

  it('terrain patches: one per light, merged where they overlap, lit under the light', () => {
    const two = bakeTerrain([lamp(100, 100), lamp(400, 400)], flat, 1025);
    expect(two.length).toBe(2);
    const merged = bakeTerrain([lamp(100, 100), lamp(110, 100)], flat, 1025);
    expect(merged.length).toBe(1);
    const p = two[0];
    const at = (x, z) => p.data[((z / 2 - p.z0) * p.w + (x / 2 - p.x0)) * 4];
    expect(at(100, 100)).toBeGreaterThan(at(106, 100));
    expect(at(100, 100)).toBeGreaterThan(0);
  });
});
