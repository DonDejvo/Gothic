// Box-shaped parts for man-made models (buildings, furniture, fences): oriented boxes with flat faces, and walls
// with rectangular openings (doors, windows).
//
// Texture coordinates: each face is mapped flat, in meters / tileMeters, with u along the face's LONGER side
// (planks and grain then run along beams, boards and wall lengths) unless `uAlong` names an axis (0, 1, 2 = the box's
// own axes) that u should follow where possible.

import { vec } from './meshBuilder.js';

const { add, scale, cross, dot, norm } = vec;

/**
 * An oriented box: center c, half-size vectors ax (its own x), ay, az (any directions, square to each other).
 * @param {import('./meshBuilder.js').MeshBuilder} b
 * @param {number[]} c
 * @param {number[][]} axes  [ax, ay, az] half-size vectors
 * @param {{ layer: number, tileMeters: number, ao?: (p: number[]) => number, wind?: number, flags?: number, uAlong?: number, skip?: number[] }} m
 *   skip: faces left out (0 -x, 1 +x, 2 -y, 3 +y, 4 -z, 5 +z), e.g. a floor's underside nobody sees
 */
export function box(b, c, axes, m) {
  const len = axes.map((a) => Math.hypot(a[0], a[1], a[2]));
  for (let k = 0; k < 3; k++) {
    for (const s of [-1, 1]) {
      const face = k * 2 + (s > 0 ? 1 : 0);
      if (m.skip?.includes(face)) continue;
      const n = norm(scale(axes[k], s));
      const center = add(c, scale(axes[k], s));
      // the two in-plane axes; u along the longer one (or uAlong)
      let i = (k + 1) % 3;
      let j = (k + 2) % 3;
      const uFirst = m.uAlong !== undefined && m.uAlong !== k ? m.uAlong === i : len[i] >= len[j];
      if (!uFirst) [i, j] = [j, i];
      const U = axes[i];
      const V = axes[j];
      const corners = [
        add(add(center, scale(U, -1)), scale(V, -1)),
        add(add(center, scale(U, 1)), scale(V, -1)),
        add(add(center, scale(U, 1)), scale(V, 1)),
        add(add(center, scale(U, -1)), scale(V, 1)),
      ];
      const t = m.tileMeters;
      const uvs = [[0, 0], [2 * len[i] / t, 0], [2 * len[i] / t, 2 * len[j] / t], [0, 2 * len[j] / t]];
      const ids = corners.map((p, q) => b.vertex(p, n, uvs[q], { layer: m.layer, wind: m.wind ?? 0, ao: m.ao ? m.ao(p) : 1, flags: m.flags ?? 0 }));
      // counter-clockwise seen from outside (along n)
      const front = dot(cross(vec.sub(corners[1], corners[0]), vec.sub(corners[2], corners[0])), n) > 0;
      if (front) {
        b.triangle(ids[0], ids[1], ids[2]);
        b.triangle(ids[0], ids[2], ids[3]);
      } else {
        b.triangle(ids[0], ids[2], ids[1]);
        b.triangle(ids[0], ids[3], ids[2]);
      }
    }
  }
  return boxCorners(c, axes);
}

/** The 8 corners of an oriented box (for convex hull colliders). */
export function boxCorners(c, axes) {
  const out = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) out.push(add(add(add(c, scale(axes[0], sx)), scale(axes[1], sy)), scale(axes[2], sz)));
  return out;
}

/**
 * A flat triangle slab (gable ends): the triangle p0 p1 p2 with `thickness` along n (unit, pointing outward), both
 * faces textured in the plane (u along `uDir`, v up). The edges are not closed (they sit under the roof / on walls).
 */
export function triangleSlab(b, p, n, thickness, uDir, m) {
  for (const s of [1, -1]) {
    const off = scale(n, (s * thickness) / 2);
    const q = p.map((x) => add(x, off));
    const face = scale(n, s);
    const ids = q.map((x) => b.vertex(x, face, [dot(x, uDir) / m.tileMeters, x[1] / m.tileMeters], { layer: m.layer, wind: 0, ao: m.ao ? m.ao(x) : 1, flags: m.flags ?? 0 }));
    const front = dot(cross(vec.sub(q[1], q[0]), vec.sub(q[2], q[0])), face) > 0;
    if (front) b.triangle(ids[0], ids[1], ids[2]);
    else b.triangle(ids[0], ids[2], ids[1]);
  }
}

/** Axis-aligned box from min to max corner. */
export function aabox(b, lo, hi, m) {
  const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  return box(b, c, [[(hi[0] - lo[0]) / 2, 0, 0], [0, (hi[1] - lo[1]) / 2, 0], [0, 0, (hi[2] - lo[2]) / 2]], m);
}

/**
 * A straight wall from a to b (on the ground plane, x/z), `height` high, `thickness` thick, with rectangular openings
 * cut out: [{ from, to, bottom, top }] in meters along the wall / above its base. Made of boxes: full-height pieces
 * between openings, a piece below (windows) and above (lintel) each opening.
 * @returns {number[][][]}  the corners of every box (for convex hull colliders)
 */
export function wall(b, a, bEnd, y0, height, thickness, openings, m) {
  const hulls = [];
  const dx = bEnd[0] - a[0];
  const dz = bEnd[1] - a[1];
  const L = Math.hypot(dx, dz);
  const dir = [dx / L, 0, dz / L];
  const side = [-dir[2], 0, dir[0]];
  const piece = (u0, u1, v0, v1) => {
    if (u1 - u0 < 1e-3 || v1 - v0 < 1e-3) return;
    const c = [a[0] + dir[0] * (u0 + u1) / 2, y0 + (v0 + v1) / 2, a[1] + dir[2] * (u0 + u1) / 2];
    hulls.push(box(b, c, [scale(dir, (u1 - u0) / 2), [0, (v1 - v0) / 2, 0], scale(side, thickness / 2)], { ...m, uAlong: 0 }));
  };
  const ops = [...openings].sort((p, q) => p.from - q.from);
  let u = 0;
  for (const o of ops) {
    piece(u, o.from, 0, height);
    piece(o.from, o.to, 0, o.bottom);
    piece(o.from, o.to, o.top, height);
    u = o.to;
  }
  piece(u, L, 0, height);
  return hulls;
}
