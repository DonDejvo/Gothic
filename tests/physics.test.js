import { beforeAll, describe, expect, it } from 'vitest';
import { createPhysics } from '../engine/physics/physics.js';

/** A heightmap { width, height, data } from a function of the sample position (1 m apart). */
const heightmap = (n, f) => {
  const data = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) data[j * n + i] = f(i, j);
  return { width: n, height: n, data };
};
const run = (c, seconds, wish = [0, 0], opts = {}, fps = 30) => {
  const out = [];
  for (let t = 0; t < seconds; t += 1 / fps) {
    c.update(1 / fps, wish, opts);
    out.push([...c.position]);
  }
  return out;
};
let make;
beforeAll(async () => {
  make = async (hm, holes) => {
    const p = await createPhysics();
    p.addTerrain(hm, holes);
    return p;
  };
});

describe('physics (Rapier)', () => {
  it('the terrain collider matches the heightmap (heightfield layout and placement)', async () => {
    const hm = heightmap(150, (i, j) => i * 0.3 + j * 0.1 + Math.sin(i * 0.2) * 2);
    const p = await make(hm);
    p.finish();
    for (const [i, j] of [[3, 5], [70, 20], [100, 130], [64, 64], [140, 10]]) {
      // 1 cm off the grid point (a ray exactly through a heightfield vertex can slip between its triangles)
      expect(Math.abs(p.surfaceBelow(i + 0.01, j + 0.01) - hm.data[j * 150 + i])).toBeLessThan(0.03);
    }
  });

  it('walking straight on flat ground goes straight: no sideways push', async () => {
    const p = await make(heightmap(200, () => 10));
    p.finish();
    const c = p.createCharacter();
    c.place([40, 10.2, 100]);
    run(c, 1);
    expect(c.grounded).toBe(true);
    const path = run(c, 4, [1, 0]);
    const drift = Math.max(...path.map((q) => Math.abs(q[2] - 100)));
    expect(drift).toBeLessThan(0.01);
    expect(path.at(-1)[0] - 40).toBeGreaterThan(17); // 4.5 m/s x 4 s
    const heights = path.map((q) => q[1]);
    expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(0.05);
  });

  it('walks up a 20° slope, a 70° slope stops it, jumping works', async () => {
    const s20 = Math.tan((20 * Math.PI) / 180);
    const p = await make(heightmap(150, (i) => (i < 80 ? i * s20 : 80 * s20 + (i - 80) * Math.tan((70 * Math.PI) / 180))));
    p.finish();
    const c = p.createCharacter();
    c.place([30, 30 * s20 + 0.5, 70]);
    run(c, 1);
    run(c, 12, [1, 0]);
    expect(c.position[0]).toBeGreaterThan(74);
    expect(c.position[0]).toBeLessThan(82);
    const y0 = c.position[1];
    c.update(1 / 30, [0, 0], { jump: true });
    run(c, 0.25);
    expect(c.position[1]).toBeGreaterThan(y0 + 0.5);
  });

  it('trees (capsule colliders) block, plants (no collider) do not; cave entrance holes are open', async () => {
    const p = await make(heightmap(100, () => 0), [{ x0: 60, z0: 60, w: 6, h: 6, data: new Uint8Array(36).fill(255) }]);
    const tree = { collider: { shapes: [{ type: 'capsule', a: [0, 0, 0], b: [0, 8, 0], r: 0.4 }] } };
    const fern = { collider: { shapes: [] } };
    p.addObjects(new Float32Array([30, 0, 30, 0, 1, 0, 0, 0, 30, 0, 20, 0, 1, 1, 0, 0]), [tree, fern]);
    p.finish();
    const c = p.createCharacter();
    c.place([25, 0.1, 30]);
    run(c, 1.5, [1, 0]); // straight into the trunk (pushing on, the body slides around it: that's fine)
    expect(c.position[0]).toBeLessThan(30 - 0.4 - 0.45 + 0.05);
    c.place([25, 0.1, 20]);
    run(c, 3, [1, 0]);
    expect(c.position[0]).toBeGreaterThan(36);
    c.place([63, 0.5, 63]); // over the hole
    run(c, 1);
    expect(c.position[1]).toBeLessThan(-2);
  });
});
