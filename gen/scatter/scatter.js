// Scatter: places objects (trees, rocks, ...) from each terrain type's `scatter` rules.
// Runs in the world editor's "Build geometry" on the CPU; the result is exported as
// content/assets/world/objects.{json,bin} (see docs/formats.md).
//
// For every rule a jittered grid: cells of sqrt(1000 / density) meters, one candidate per cell at a
// random spot inside it (so objects are spread evenly, never in clumps or rows). A candidate is kept when
//  - the topmost area there has the rule's terrain type (later areas are drawn on top, like the terrain),
//  - it is not on a path / river (line width / 2 + 1 m), not under a lake's water, not in a cave mouth,
//  - the ground is not steeper than maxSlope.
// Every cell uses its own hash (cell x, cell z, seed), so the result doesn't depend on the order of
// anything and the same recipe always gives the same placement.

import { hash2 } from '../../engine/math/rng.js';
import { distanceToSegment, pointInPolygon } from '../../engine/math/polygon.js';
import { underLake } from '../water/water.js';
import { curvedWorld } from '../recipes/curved.js';

/** Floats per placed object: x, y, z, yaw (radians), scale, model index, 0, 0. */
export const OBJECT_FLOATS = 8;
export const SCATTER_GENERATOR = 'scatter@4'; // 2: nothing under lake water, 3: curved outlines, 4: cave mouths kept free

/**
 * @param {any} world        world.json
 * @param {any} terrainTypes terrain-types.json
 * @param {{ id: string, group?: string }[]} models  exported model variants; index = model index stored per
 *   object. A rule's `model` names a group (e.g. "pine" = pine_1..pine_4) or one variant; each placed object
 *   gets one of the group's variants, picked by the cell's hash.
 * @param {{ sample: (x: number, z: number) => number }} ground  heightmap
 * @returns {{ data: Float32Array, count: number, perModel: Record<string, number> }}
 */
export function scatterObjects(recipeWorld, terrainTypes, models, ground) {
  const world = curvedWorld(recipeWorld); // areas and lines as their smooth curves
  const size = world.size ?? 2048;
  /** group or id -> model indices */
  const variants = new Map();
  models.forEach((m, i) => {
    for (const key of new Set([m.group ?? m.id, m.id])) {
      if (!variants.has(key)) variants.set(key, []);
      variants.get(key).push(i);
    }
  });
  const areas = world.areas ?? [];
  const lines = (world.lines ?? []).map((l) => ({ ...l, box: boxOf(l.points, l.width / 2 + 1) }));
  const areaBoxes = areas.map((a) => boxOf(a.polygon, 0));
  const lakes = areas.filter((a) => a.water);
  // cave mouths stay free (no trunk or rock in the way in or out): entrance radius + 4 m
  const mouths = (world.caves ?? []).flatMap((c) => (c.entrances ?? []).map((e) => [e.at[0], e.at[1], (e.r ?? 3) + 4]));
  const atMouth = (x, z) => mouths.some(([mx, mz, r]) => Math.hypot(x - mx, z - mz) < r);

  /** terrain type of the topmost area containing (x, z), or null */
  const typeAt = (x, z) => {
    for (let i = areas.length - 1; i >= 0; i--) {
      const b = areaBoxes[i];
      if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) continue;
      if (pointInPolygon(x, z, areas[i].polygon)) return areas[i].type;
    }
    return null;
  };
  const onLine = (x, z) => {
    for (const l of lines) {
      const b = l.box;
      if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) continue;
      for (let k = 0; k + 1 < l.points.length; k++) if (distanceToSegment(x, z, l.points[k], l.points[k + 1]) < l.width / 2 + 1) return true;
    }
    return false;
  };
  const slopeDeg = (x, z) => {
    const gx = (ground.sample(x + 1, z) - ground.sample(x - 1, z)) / 2;
    const gz = (ground.sample(x, z + 1) - ground.sample(x, z - 1)) / 2;
    return (Math.atan(Math.hypot(gx, gz)) * 180) / Math.PI;
  };

  const out = [];
  const perModel = {};
  terrainTypes.types.forEach((type, ti) => {
    // only look where areas of this type are
    const boxes = areas.map((a, i) => (a.type === type.id ? areaBoxes[i] : null)).filter(Boolean);
    if (!boxes.length) return;
    (type.scatter ?? []).forEach((rule, ri) => {
      const choices = variants.get(rule.model);
      if (!choices || !(rule.density > 0)) return;
      const cell = Math.sqrt(1000 / rule.density);
      const seed = ((world.seed ?? 0) * 7919 + ti * 131 + ri * 17 + 1) | 0;
      const [smin, smax] = rule.scale ?? [1, 1];
      const done = new Set(); // overlapping area boxes must not visit a cell twice
      for (const b of boxes) {
        for (let cz = Math.floor(b[1] / cell); cz <= Math.floor(b[3] / cell); cz++) {
          for (let cx = Math.floor(b[0] / cell); cx <= Math.floor(b[2] / cell); cx++) {
            const key = cx * 100003 + cz;
            if (done.has(key)) continue;
            done.add(key);
            const x = (cx + hash2(cx, cz, seed)) * cell;
            const z = (cz + hash2(cx, cz, seed + 1)) * cell;
            if (x < 1 || z < 1 || x > size - 1 || z > size - 1) continue;
            if (typeAt(x, z) !== type.id || onLine(x, z)) continue;
            if (slopeDeg(x, z) > (rule.maxSlope ?? 90)) continue;
            const scale = smin + (smax - smin) * hash2(cx, cz, seed + 2);
            const yaw = hash2(cx, cz, seed + 3) * Math.PI * 2;
            const model = choices[Math.floor(hash2(cx, cz, seed + 4) * choices.length) % choices.length];
            const g = ground.sample(x, z);
            if (underLake(lakes, x, z, g) || atMouth(x, z)) continue;
            const y = g - 0.15 * scale; // sink a little so nothing floats on slopes
            out.push(round2(x), round2(y), round2(z), round3(yaw), round3(scale), model, 0, 0);
            perModel[rule.model] = (perModel[rule.model] ?? 0) + 1;
          }
        }
      }
    });
  });
  return { data: Float32Array.from(out), count: out.length / OBJECT_FLOATS, perModel };
}

const round2 = (v) => Math.round(v * 100) / 100;
const round3 = (v) => Math.round(v * 1000) / 1000;

function boxOf(points, pad) {
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const [x, z] of points) {
    x0 = Math.min(x0, x);
    z0 = Math.min(z0, z);
    x1 = Math.max(x1, x);
    z1 = Math.max(z1, z);
  }
  return [x0 - pad, z0 - pad, x1 + pad, z1 + pad];
}
