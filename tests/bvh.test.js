import { describe, expect, it } from 'vitest';
import { mat4 } from 'gl-matrix';
import { Bvh } from '../engine/world/bvh.js';
import { extractPlanes, testBox, OUTSIDE } from '../engine/math/frustum.js';
import { reversedInfinitePerspective } from '../engine/camera/camera.js';
import { createRng } from '../engine/math/rng.js';

function randomBoxes(n, seed) {
  const rng = createRng(seed);
  const boxes = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) {
    const x = rng() * 2048, y = rng() * 100, z = rng() * 2048, s = 0.5 + rng() * 5;
    boxes.set([x - s, y, z - s, x + s, y + s * 3, z + s], i * 6);
  }
  return boxes;
}

describe('BVH', () => {
  const boxes = randomBoxes(5000, 7);
  const bvh = new Bvh(boxes);

  it('every object appears exactly once in the order', () => {
    const seen = new Set(bvh.order);
    expect(seen.size).toBe(5000);
  });

  it('every node box contains the boxes of its range, children split the range', () => {
    for (let i = 0; i < bvh.nodeCount; i++) {
      const o = i * 8;
      const first = bvh.words[o + 3];
      const count = bvh.words[o + 7];
      for (let k = first; k < first + count; k++) {
        const b = bvh.order[k] * 6;
        for (let a = 0; a < 3; a++) {
          expect(boxes[b + a]).toBeGreaterThanOrEqual(bvh.nodes[o + a]);
          expect(boxes[b + 3 + a]).toBeLessThanOrEqual(bvh.nodes[o + 4 + a]);
        }
      }
      if (bvh.right[i]) {
        const l = (i + 1) * 8;
        const r = bvh.right[i] * 8;
        expect(bvh.words[l + 3]).toBe(first);
        expect(bvh.words[l + 7] + bvh.words[r + 7]).toBe(count);
        expect(bvh.words[r + 3]).toBe(first + bvh.words[l + 7]);
      } else expect(count).toBeLessThanOrEqual(4);
    }
  });

  it('frustum query returns exactly the boxes a brute-force test keeps', () => {
    const proj = reversedInfinitePerspective(mat4.create(), Math.PI / 3, 16 / 9, 0.1);
    const view = mat4.lookAt(mat4.create(), [1024, 60, 1500], [900, 40, 1000], [0, 1, 0]);
    const vp = mat4.multiply(mat4.create(), proj, view);
    const planes = new Float32Array(24);
    const count = extractPlanes(vp, planes);
    const out = new Uint32Array(5000);
    const n = bvh.queryFrustum(planes, count, out);
    const got = new Set(Array.from(out.subarray(0, n), (k) => bvh.order[k]));
    const all = (1 << count) - 1;
    const want = new Set();
    for (let i = 0; i < 5000; i++) {
      const b = i * 6;
      if (testBox(planes, count, all, boxes[b], boxes[b + 1], boxes[b + 2], boxes[b + 3], boxes[b + 4], boxes[b + 5]) !== OUTSIDE) want.add(i);
    }
    expect(n).toBe(got.size); // no duplicates
    expect([...got].sort()).toEqual([...want].sort());
    expect(want.size).toBeGreaterThan(50);
    expect(bvh.stats.visited).toBeLessThan(bvh.nodeCount);
  });

  it('handles 0 and 1 objects', () => {
    expect(new Bvh(new Float32Array(0)).queryFrustum(new Float32Array(24), 0, new Uint32Array(1))).toBe(0);
    const one = new Bvh(new Float32Array([0, 0, 0, 1, 1, 1]));
    expect(one.queryFrustum(new Float32Array(24), 0, new Uint32Array(1))).toBe(1);
  });
});
