import { describe, expect, it } from 'vitest';
import { createRng } from '../engine/math/rng.js';
import { buildModel } from '../gen/models/schemas.js';
import { furnishRoom, placeFences, placeModels, placeSingles } from '../gen/scatter/placed.js';

const turn = (x, z, a) => [Math.cos(a) * x - Math.sin(a) * z, Math.sin(a) * x + Math.cos(a) * z];
const boundsOf = (generator, params) => buildModel({ id: 't', generator, params: { seed: 1, ...params } }, () => 0).mesh.bounds;

describe('placed models', () => {
  const house = buildModel({ id: 'house_1', generator: 'building', params: { seed: 1, kind: 'house' } }, () => 0);
  const models = [
    { id: 'house_1', group: 'house', bounds: house.mesh.bounds, interior: house.interior },
    { id: 'bed', bounds: boundsOf('furniture', { kind: 'bed' }) },
    { id: 'table', bounds: boundsOf('furniture', { kind: 'table' }) },
    { id: 'chair', bounds: boundsOf('furniture', { kind: 'chair' }) },
    { id: 'stove', bounds: boundsOf('furniture', { kind: 'stove' }) },
    { id: 'fence', bounds: boundsOf('fence', {}) },
  ];
  const rules = [
    { model: 'bed', place: 'corner', count: 2 },
    { model: 'stove', place: 'wall', count: 1 },
    { model: 'table', place: 'center', count: 1, chairs: { model: 'chair', count: 4 } },
  ];

  it('furniture stays inside the room, out of the doorway, without overlaps', () => {
    const room = house.interior;
    const byName = new Map(models.map((m) => [m.id, [m.bounds]]));
    for (let seed = 1; seed <= 20; seed++) {
      const out = furnishRoom(room, rules, (n) => byName.get(n) ?? null, createRng(seed));
      expect(out.some((f) => f.model === 'table')).toBe(true);
      const boxes = out.map((f) => {
        const b = byName.get(f.model)[0];
        const pts = [[b[0], b[2]], [b[3], b[2]], [b[3], b[5]], [b[0], b[5]]].map(([x, z]) => turn(x, z, f.yaw));
        const xs = pts.map((p) => p[0] + f.x);
        const zs = pts.map((p) => p[1] + f.z);
        return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
      });
      const [x0, z0, x1, z1] = room.floor;
      for (const r of boxes) {
        expect(r[0]).toBeGreaterThanOrEqual(x0 - 0.01);
        expect(r[1]).toBeGreaterThanOrEqual(z0 - 0.01);
        expect(r[2]).toBeLessThanOrEqual(x1 + 0.01);
        expect(r[3]).toBeLessThanOrEqual(z1 + 0.01);
        // never in the doorway's way in
        const inDoor = r[0] < room.door.to && r[2] > room.door.from && r[3] > z1 - 1.4;
        expect(inDoor).toBe(false);
      }
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          expect(a[0] >= b[2] - 0.01 || a[2] <= b[0] + 0.01 || a[1] >= b[3] - 0.01 || a[3] <= b[1] + 0.01).toBe(true);
        }
      }
    }
  });

  it('a placed house stands on the highest ground under it, faces its yaw, and is furnished', () => {
    const world = { models: [{ id: 'model_1', model: 'house', p: [100, 0, 100], yaw: 90 }] };
    const ground = (x) => x * 0.1; // rising toward +x
    const r = placeModels(world, models, { house: rules }, ground);
    expect(r.warnings).toEqual([]);
    expect(r.buildings.length).toBe(1);
    const xs = r.buildings[0].map((p) => p[0]);
    expect(r.data[1]).toBeCloseTo(Math.max(...xs) * 0.1, 1); // highest corner
    // yaw 90 = front (+z of the model) toward east (+x)
    const [fx, fz] = turn(0, 1, r.data[3]);
    expect(fx).toBeCloseTo(1, 2);
    expect(fz).toBeCloseTo(0, 2);
    expect(r.count).toBeGreaterThan(4); // house + bed(s) + stove + table + chairs
  });

  it('fences follow an area outline with a gap where a path crosses', () => {
    const square = [[0, 0], [40, 0], [40, 40], [0, 40]].map(([x, z]) => [x, z, 1]); // sharp corners
    const types = { types: [{ id: 'pasture', fence: { model: 'fence' } }] };
    const closed = placeFences({ areas: [{ id: 'a', type: 'pasture', polygon: square }] }, types, models, () => 0);
    expect(closed.count).toBeGreaterThan(55); // 160 m / 2.5 m = 64 sections
    expect(closed.count).toBeLessThanOrEqual(66);
    const path = { id: 'p', type: 'path', width: 4, points: [[20, -10], [20, 10]] };
    const open = placeFences({ areas: [{ id: 'a', type: 'pasture', polygon: square }], lines: [path] }, types, models, () => 0);
    expect(open.count).toBeLessThan(closed.count);
  });

  it('one scarecrow per field, inside it, away from the edge', () => {
    const sq = (x, z) => [[x, z, 1], [x + 60, z, 1], [x + 60, z + 40, 1], [x, z + 40, 1]];
    const types = { types: [{ id: 'field', single: [{ model: 'fence' }] }] };
    const world = { areas: [{ id: 'f1', type: 'field', polygon: sq(0, 0) }, { id: 'f2', type: 'field', polygon: sq(200, 0) }] };
    const r = placeSingles(world, types, models, () => 5);
    expect(r.count).toBe(2);
    const xs = [r.data[0], r.data[8]].sort((a, b) => a - b);
    expect(xs[0]).toBeGreaterThanOrEqual(5);
    expect(xs[0]).toBeLessThanOrEqual(55);
    expect(xs[1]).toBeGreaterThanOrEqual(205);
    expect(r.data[1]).toBe(5);
  });
});
