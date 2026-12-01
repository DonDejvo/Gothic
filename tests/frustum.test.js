import { describe, expect, it } from 'vitest';
import { mat4 } from 'gl-matrix';
import { extractPlanes, testBox, OUTSIDE } from '../engine/math/frustum.js';
import { reversedInfinitePerspective } from '../engine/camera/camera.js';

describe('frustum (reversed-Z, infinite far plane)', () => {
  // camera at origin looking down -z, 90 degree vertical field of view
  const proj = reversedInfinitePerspective(mat4.create(), Math.PI / 2, 1, 0.1);
  const planes = new Float32Array(24);
  const count = extractPlanes(proj, planes);
  const all = (1 << count) - 1;
  const box = (x, y, z, s) => testBox(planes, count, all, x - s, y - s, z - s, x + s, y + s, z + s);

  it('drops the degenerate far plane', () => expect(count).toBe(5));
  it('box in front is fully inside', () => expect(box(0, 0, -10, 1)).toBe(0));
  it('box very far in front is inside (no far plane)', () => expect(box(0, 0, -100000, 1)).toBe(0));
  it('box behind is outside', () => expect(box(0, 0, 10, 1)).toBe(OUTSIDE));
  it('box far to the side is outside', () => expect(box(50, 0, -10, 1)).toBe(OUTSIDE));
  it('box on the edge straddles a plane', () => expect(box(10, 0, -10, 1)).toBeGreaterThan(0));
});
