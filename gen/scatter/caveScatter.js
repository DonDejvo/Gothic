// Cave scatter: objects on the cave mesh (mushrooms and stones on floors, roots hanging from ceilings), from
// terrain-types.json `caveScatter` rules: [{ model, density (per 1000 m² of floor or ceiling), scale, surface }].
// Runs in Build Geometry right after the caves are built (gen/caves/caveGenerator.js); the objects go into
// world/objects.bin with the others.
//
// Every cave triangle that faces up (floor: normal.y > 0.7) or down (ceiling: normal.y < -0.7) gets
// area x density / 1000 objects on average: the whole part, and one more with a probability of the fraction left
// (a hash of the triangle, so the same cave always gets the same objects), at a hashed spot inside the triangle.
// Triangles at an opening (rim weight > 0: the strip of terrain and the bend into the cave) get nothing: that is
// ground the terrain's own scatter rules cover, and those vertices move with the terrain's detail level.
//
// Darkness: objects deep underground get no sun or sky light, like the cave walls (cave.wgsl): daylight =
// exp(-depth below the terrain surface / 3 m). Stored per object as darkness = 1 - daylight (objects.bin float 6).

import { hash2 } from '../../engine/math/rng.js';
import { OBJECT_FLOATS } from './scatter.js';

export const CAVE_SCATTER_GENERATOR = 'cave-scatter@3'; // 3: no ceiling objects under thin rock; 2: on the new cave mesh, nothing at openings

/** Ceiling objects (roots) need this much rock above them (m): their tops reach into the ceiling and would poke out of
 * the terrain where it is drawn coarser (far away: much coarser) than the heightmap. */
const CEILING_MIN_ROCK = 1.5;

/** Same falloff as engine/shaders/cave.wgsl: daylight at `depth` meters below the terrain surface. */
export const caveDaylight = (depth) => Math.exp(-Math.max(0, depth) / 3);

/**
 * @param {{ positions: ArrayLike<number>, indices: ArrayLike<number>, rim: ArrayLike<number> }[]} caves  cave meshes
 *   (gen/caves/caveGenerator.js CaveResult), world space, triangles facing the air
 * @param {any[]} rules  terrain-types.json caveScatter
 * @param {{ id: string, group?: string }[]} models  exported model variants (index = model index in objects.bin)
 * @param {(x: number, z: number) => number} groundAt  terrain height
 * @param {number} seed  world seed
 * @returns {{ data: number[], count: number, perModel: Record<string, number> }}
 */
export function scatterCaves(caves, rules, models, groundAt, seed) {
  /** group or id -> model indices */
  const variants = new Map();
  models.forEach((m, i) => {
    for (const key of new Set([m.group ?? m.id, m.id])) {
      if (!variants.has(key)) variants.set(key, []);
      variants.get(key).push(i);
    }
  });
  const out = [];
  const perModel = {};
  caves.forEach((cave, ci) => {
    const pos = cave.positions;
    const P = (v) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
    const idx = cave.indices;
    for (let t = 0; t < idx.length / 3; t++) {
      const [ia, ib, ic] = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
      if (cave.rim[ia] > 0 || cave.rim[ib] > 0 || cave.rim[ic] > 0) continue; // at an opening
      const a = P(ia);
      const b = P(ib);
      const c = P(ic);
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-9) continue;
      const area = len / 2;
      // cave triangles face into the air: +y = floor, -y = ceiling
      const up = ny / len;
      const surface = up > 0.7 ? 'floor' : up < -0.7 ? 'ceiling' : null;
      if (!surface) continue;
      rules.forEach((rule, ri) => {
        if (rule.surface !== surface) return;
        const choices = variants.get(rule.model);
        if (!choices || !(rule.density > 0)) return;
        const s0 = (seed * 7919 + ci * 104729 + ri * 31 + 5) | 0;
        const expected = (area * rule.density) / 1000;
        const n = Math.floor(expected) + (hash2(t, 0, s0) < expected % 1 ? 1 : 0);
        for (let k = 0; k < n; k++) {
          // a spot inside the triangle (barycentric, folded back when it falls outside)
          let r1 = hash2(t, k * 7 + 1, s0);
          let r2 = hash2(t, k * 7 + 2, s0);
          if (r1 + r2 > 1) {
            r1 = 1 - r1;
            r2 = 1 - r2;
          }
          const p = [a[0] + ux * r1 + vx * r2, a[1] + uy * r1 + vy * r2, a[2] + uz * r1 + vz * r2];
          const [smin, smax] = rule.scale ?? [1, 1];
          const scale = smin + (smax - smin) * hash2(t, k * 7 + 3, s0);
          const yaw = hash2(t, k * 7 + 4, s0) * Math.PI * 2;
          const model = choices[Math.floor(hash2(t, k * 7 + 5, s0) * choices.length) % choices.length];
          // floor objects sink in a little (no floating on bumps); ceiling objects hang from the point
          const y = surface === 'floor' ? p[1] - 0.05 * scale : p[1];
          if (surface === 'ceiling' && groundAt(p[0], p[2]) - y < CEILING_MIN_ROCK) continue;
          const darkness = 1 - caveDaylight(groundAt(p[0], p[2]) - y);
          out.push(round2(p[0]), round2(y), round2(p[2]), round3(yaw), round3(scale), model, round3(darkness), 0);
          perModel[rule.model] = (perModel[rule.model] ?? 0) + 1;
        }
      });
    }
  });
  return { data: out, count: out.length / OBJECT_FLOATS, perModel };
}

const round2 = (v) => Math.round(v * 100) / 100;
const round3 = (v) => Math.round(v * 1000) / 1000;
