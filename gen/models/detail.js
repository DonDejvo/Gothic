// How many triangles a model gets: one rule for every generator.
//
// "Tolerance" = how far (meters) the faceted mesh may stray from the ideal smooth shape. A round part (trunk,
// stem, mushroom cap) gets just enough sides, a path (branch, root) just enough points, to stay within it.
//   tolerance = 4% of the part's size, at most 3 cm, divided by the model's Detail (1 = normal, 2 = finer, 0.5 = coarser)
// Small things (a 16 cm mushroom cap) are seen from close up, so 4% of their size; big things (trunks) never get
// coarser than 3 cm. Example: trunk radius 0.35 m -> 8 sides, branch 0.1 m -> 5, twig 1.2 cm -> 3 (the minimum).
//

import { tube } from './meshBuilder.js';

const REL = 0.04;
const ABS = 0.03;

/**
 * @param {number} size    meters: the part's (or model's) size across
 * @param {number} detail  1 = normal
 */
export function tolerance(size, detail) {
  return Math.min(size * REL, ABS) / Math.max(detail, 1e-3);
}

/**
 * Sides of a ring of radius r so its flat edges stay within tol of the circle. The gap in the middle of an edge
 * is r (1 - cos(pi / sides)) ~= r pi^2 / (2 sides^2) -> sides = pi sqrt(r / (2 tol)).
 */
export function ringSides(r, tol, min = 3, max = 16) {
  return Math.max(min, Math.min(max, Math.ceil(Math.PI * Math.sqrt(r / (2 * tol)))));
}

/**
 * Drop path points that the straight line between their neighbours already passes within tol of (position AND
 * radius: a tube that narrows evenly needs no point in between). Douglas-Peucker: keep the farthest point, recurse.
 * The first and last points are always kept.
 * @param {number[][]} path
 * @param {number[]} radii
 * @param {number} tol
 * @returns {{ path: number[][], radii: number[] }}
 */
export function simplifyPath(path, radii, tol) {
  const n = path.length;
  if (n <= 2) return { path, radii };
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = /** @type {number[]} */ (stack.pop());
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const e = deviation(path, radii, a, b, i);
      if (e > worst) (worst = e), (at = i);
    }
    if (at >= 0 && worst > tol) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const out = { path: [], radii: [] };
  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    out.path.push(path[i]);
    out.radii.push(radii[i]);
  }
  return out;
}

/** distance of point i (with its radius) from the segment a-b (radius interpolated linearly) */
function deviation(path, radii, a, b, i) {
  const A = path[a];
  const B = path[b];
  const P = path[i];
  const d = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
  const len2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2] || 1e-12;
  const t = Math.max(0, Math.min(1, ((P[0] - A[0]) * d[0] + (P[1] - A[1]) * d[1] + (P[2] - A[2]) * d[2]) / len2));
  const off = Math.hypot(A[0] + d[0] * t - P[0], A[1] + d[1] * t - P[1], A[2] + d[2] * t - P[2]);
  const r = radii[a] + (radii[b] - radii[a]) * t;
  return off + Math.abs(r - radii[i]);
}

/** The "detail" parameter every generator has (gen/models/schemas.js). */
export const DETAIL_PARAM = { type: 'number', default: 1, min: 0.1, max: 4, step: 0.05, about: '1 = normal; lower = fewer triangles, higher = rounder (one rule for all models, gen/models/detail.js)' };

/**
 * A tube (meshBuilder.js tube) with its sides from its thickest radius and its path thinned to the tolerance.
 * @param {import('./meshBuilder.js').MeshBuilder} b
 * @param {number[][]} path
 * @param {number[]} radii
 * @param {number} tol
 * @param {any} m  tube options
 * @param {number} [minSides]
 */
export function detailTube(b, path, radii, tol, m, minSides = 3) {
  const s = simplifyPath(path, radii, tol);
  return tube(b, s.path, s.radii, ringSides(Math.max(...radii), tol, minSides), m);
}
