import { describe, expect, it } from 'vitest';
import { PhysicsWorld } from '../engine/physics/world.js';
import { Character } from '../engine/physics/character.js';
import { closestSegmentTriangle } from '../engine/physics/geometry.js';

/** A heightmap from a function of the sample position. */
const heights = (n, f) => ({ width: n, height: n, at: (i, j) => f(Math.min(n - 1, Math.max(0, i)), Math.min(n - 1, Math.max(0, j))) });
const run = (c, seconds, wish = [0, 0], opts = {}) => {
  for (let t = 0; t < seconds; t += 1 / 60) c.update(1 / 60, wish, opts);
};

describe('physics', () => {
  it('segment-triangle closest points', () => {
    const tri = [[0, 0, 0], [10, 0, 0], [0, 0, 10]];
    const above = closestSegmentTriangle([1, 2, 1], [1, 5, 1], ...tri);
    expect(above.t).toEqual([1, 0, 1]);
    expect(above.s).toEqual([1, 2, 1]);
    const through = closestSegmentTriangle([1, -1, 1], [1, 1, 1], ...tri);
    expect(through.s[1]).toBeCloseTo(0);
  });

  it('falls onto flat ground and stands on it; jumps', () => {
    const world = new PhysicsWorld(heights(64, () => 10));
    const c = new Character(world);
    c.place([30, 15, 30]);
    run(c, 2);
    expect(c.grounded).toBe(true);
    expect(c.position[1]).toBeCloseTo(10, 1);
    c.update(1 / 60, [0, 0], { jump: true });
    run(c, 0.2);
    expect(c.position[1]).toBeGreaterThan(10.5);
    run(c, 2);
    expect(c.position[1]).toBeCloseTo(10, 1);
  });

  it('walks up a gentle slope, does not slide down it standing, is stopped by a steep one', () => {
    // 20° slope going up toward +x, then a 70° wall from x = 40
    const slope = Math.tan((20 * Math.PI) / 180);
    const world = new PhysicsWorld(heights(80, (i) => (i < 40 ? i * slope : 40 * slope + (i - 40) * Math.tan((70 * Math.PI) / 180))));
    const c = new Character(world);
    c.place([10, 10 * slope + 1, 30]);
    run(c, 1);
    const x0 = c.position[0];
    run(c, 2); // standing still
    expect(Math.abs(c.position[0] - x0)).toBeLessThan(0.05);
    run(c, 8, [1, 0]); // walk toward the wall
    expect(c.position[0]).toBeGreaterThan(36);
    expect(c.position[0]).toBeLessThan(41); // can't climb the 70° wall
  });

  it('collides with object capsules (trees) and hulls (rocks), walks through plants', () => {
    const world = new PhysicsWorld(heights(64, () => 0));
    const tree = { bounds: [-0.5, 0, -0.5, 0.5, 10, 0.5], collider: { shapes: [{ type: 'capsule', a: [0, 0, 0], b: [0, 8, 0], r: 0.4 }] } };
    const fern = { bounds: [-0.5, 0, -0.5, 0.5, 1, 0.5], collider: { shapes: [] } };
    const placed = new Float32Array([30, 0, 30, 0, 1, 0, 0, 0, 30, 0, 20, 0, 1, 1, 0, 0]);
    world.setObjects(placed, [tree, fern]);
    const c = new Character(world);
    c.place([25, 0, 30]);
    run(c, 3, [1, 0]); // walk into the tree along +x
    expect(c.position[0]).toBeLessThan(30 - 0.4 - 0.35 + 0.05);
    c.place([25, 0, 20]);
    run(c, 3, [1, 0]); // through the fern
    expect(c.position[0]).toBeGreaterThan(31);
  });

  it('cave entrance holes let you walk below the terrain', () => {
    const world = new PhysicsWorld(heights(64, () => 10));
    world.setHoles([{ x0: 20, z0: 20, w: 10, h: 10, data: new Uint8Array(100).fill(255) }]);
    const c = new Character(world);
    c.place([25, 10.5, 25]);
    run(c, 0.5);
    expect(c.position[1]).toBeLessThan(9); // falls through the hole (no cave mesh in this test)
  });
});

describe('physics: one-sided surfaces', () => {
  it('in a tunnel under the terrain, the terrain above does not push you down', () => {
    // terrain at 10 m with a hole at x 20..24; a flat tunnel floor (upward facing) at 5 m from x 20 to 60
    const world = new PhysicsWorld(heights(64, () => 10));
    world.setHoles([{ x0: 20, z0: 28, w: 4, h: 4, data: new Uint8Array(16).fill(255) }]);
    const floor = { vertexCount: 4, vertexStride: 12, vertexData: new Uint8Array(new Float32Array([20, 5, 26, 60, 5, 26, 60, 5, 34, 20, 5, 34]).buffer), indices: new Uint16Array([0, 3, 2, 0, 2, 1]) };
    world.addMesh(/** @type {any} */ (floor));
    const c = new Character(world);
    c.place([22, 6, 30]);
    run(c, 1); // falls through the hole onto the tunnel floor
    expect(c.position[1]).toBeCloseTo(5, 1);
    run(c, 3, [1, 0]); // walks along the tunnel, under the terrain
    expect(c.position[0]).toBeGreaterThan(30);
    expect(c.position[1]).toBeCloseTo(5, 1);
  });
});
