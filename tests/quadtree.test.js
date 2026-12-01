import { describe, expect, it } from 'vitest';
import { mat4 } from 'gl-matrix';
import { Heightmap } from '../engine/world/heightmap.js';
import { TerrainQuadtree, unpackSquareInfo } from '../engine/world/quadtree.js';
import { extractPlanes } from '../engine/math/frustum.js';
import { reversedInfinitePerspective } from '../engine/camera/camera.js';

// small world for speed: 256 m, squares from 256 m down to 32 m (4 levels)
const SIZE = 256;
function makeHeightmap(fn) {
  const w = SIZE + 1;
  const data = new Float32Array(w * w);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) data[j * w + i] = fn(i, j);
  return new Heightmap(w, w, 1, data);
}

const area = (out, n) => {
  let a = 0;
  for (let s = 0; s < n; s++) a += out[s * 4 + 2] ** 2;
  return a;
};

describe('terrain quadtree', () => {
  it('min/max pyramid matches the heights', () => {
    const qt = new TerrainQuadtree(makeHeightmap((i, j) => i + j), { rootSize: SIZE, minSize: 32 });
    expect(qt.levelCount).toBe(4);
    expect(qt.minY[0][0]).toBe(0);
    expect(qt.maxY[0][0]).toBe(512);
    // leaf (1, 0) covers x 32..64, z 0..32
    expect(qt.minY[3][1]).toBe(32);
    expect(qt.maxY[3][1]).toBe(96);
  });

  it('without culling the squares cover the whole world exactly once', () => {
    const qt = new TerrainQuadtree(makeHeightmap(() => 0), { rootSize: SIZE, minSize: 32 });
    const out = new Float32Array(4 * 1024);
    const n = qt.select([10, 5, 10], new Float32Array(24), 0, 1.5, out);
    expect(area(out, n)).toBe(SIZE * SIZE);
    // squares near the camera are the smallest
    const nearest = Array.from({ length: n }, (_, s) => out.subarray(s * 4, s * 4 + 4)).find(
      (q) => q[0] <= 10 && 10 < q[0] + q[2] && q[1] <= 10 && 10 < q[1] + q[2],
    );
    expect(nearest?.[2]).toBe(32);
  });

  it('frustum culling drops squares behind the camera', () => {
    const qt = new TerrainQuadtree(makeHeightmap(() => 0), { rootSize: SIZE, minSize: 32 });
    // camera at the south edge looking north (-z): everything is in front
    const view = mat4.lookAt(mat4.create(), [128, 20, 250], [128, 20, 0], [0, 1, 0]);
    const proj = reversedInfinitePerspective(mat4.create(), Math.PI / 3, 1, 0.1);
    const planes = new Float32Array(24);
    const count = extractPlanes(mat4.multiply(mat4.create(), proj, view), planes);
    const out = new Float32Array(4 * 1024);
    const all = qt.select([128, 20, 250], planes, count, 1.5, out);
    expect(qt.stats.culled).toBeGreaterThan(0);
    expect(area(out, all)).toBeLessThan(SIZE * SIZE);
  });
  it('records, per side, how many levels coarser the neighbor is (for closing cracks)', () => {
    const big = 2048;
    const w = big + 1;
    const hm = new Heightmap(w, w, 1, new Float32Array(w * w));
    const qt = new TerrainQuadtree(hm, { rootSize: big, minSize: 32 });
    const out = new Float32Array(4096 * 4);
    const n = qt.select([100, 5, 1900], new Float32Array(24), 0, 1.5, out); // no culling: every square drawn
    const squares = Array.from({ length: n }, (_, s) => ({ x: out[s * 4], z: out[s * 4 + 1], size: out[s * 4 + 2], ...unpackSquareInfo(out[s * 4 + 3]) }));
    const at = (x, z) => squares.find((q) => x >= q.x && x < q.x + q.size && z >= q.z && z < q.z + q.size);
    let coarserSides = 0;
    for (const q of squares) {
      // a point just outside each side: west, east, north, south
      const probes = [[q.x - 1, q.z + 1], [q.x + q.size + 1, q.z + 1], [q.x + 1, q.z - 1], [q.x + 1, q.z + q.size + 1]];
      probes.forEach(([x, z], k) => {
        const nb = at(x, z);
        const want = nb ? Math.max(0, q.level - nb.level) : 0;
        expect(q.edges[k]).toBe(want);
        if (want) coarserSides++;
      });
    }
    expect(coarserSides).toBeGreaterThan(10);
    expect(Math.max(...squares.flatMap((q) => q.edges))).toBe(1); // neighbors differ by at most one level
  });
});
