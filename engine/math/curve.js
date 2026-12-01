// Smooth outlines through control points: area polygons (closed) and lines (open: paths, rivers).
//
// The curve is a centripetal Catmull-Rom spline: it passes through every control point, and between two points
// it bends toward where the neighbours lead. "Centripetal" (alpha = 0.5) measures the parameter by the square
// root of the distance between points; unlike the plain version it never makes loops or sharp cusps when points
// are unevenly spaced.
//
// A point marked sharp (third value 1: [x, z, 1]) is a corner: the curve arrives at it and leaves it in straight
// lines toward its neighbours. Ends of open lines behave the same way.
//
// For the generators (terrain, scatter, water) and the editor, the curve is turned into a polyline adaptively:
// a piece is halved until the curve is within TOLERANCE meters of the straight chord, so straight stretches stay
// one segment and tight bends get many. Every tool uses these functions, so all of them see the same outline.

export const TOLERANCE = 0.5;
const MAX_DEPTH = 7; // at most 128 pieces between two control points

/** @param {number[]} p */
export const isSharp = (p) => p[2] === 1;

/**
 * Point on the centripetal Catmull-Rom piece between p1 and p2 (u = 0..1), Barry-Goldman form.
 */
function catmullRom(p0, p1, p2, p3, u) {
  const knot = (a, b) => Math.max(Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])), 1e-4);
  const t0 = 0;
  const t1 = t0 + knot(p0, p1);
  const t2 = t1 + knot(p1, p2);
  const t3 = t2 + knot(p2, p3);
  const t = t1 + (t2 - t1) * u;
  const lerp = (a, b, ta, tb) => {
    const w = (t - ta) / (tb - ta);
    return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
  };
  const a1 = lerp(p0, p1, t0, t1);
  const a2 = lerp(p1, p2, t1, t2);
  const a3 = lerp(p2, p3, t2, t3);
  const b1 = lerp(a1, a2, t0, t2);
  const b2 = lerp(a2, a3, t1, t3);
  return lerp(b1, b2, t1, t2);
}

const distToChord = (p, a, b) => {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / len2)) : 0;
  return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dz - p[1]);
};

/**
 * The curve as one polyline per control segment: piece k runs from point k to point k+1 (both included).
 * Closed: n pieces (the last one back to point 0); open: n - 1 pieces.
 * @param {number[][]} points  [x, z] or [x, z, 1] (sharp)
 * @param {boolean} closed
 * @param {number} [tolerance]  meters
 * @returns {number[][][]}
 */
export function curvePieces(points, closed, tolerance = TOLERANCE) {
  const n = points.length;
  const pieces = [];
  if (n < 2) return pieces;
  const at = (i) => points[closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i))];
  for (let k = 0; k < (closed ? n : n - 1); k++) {
    const p1 = at(k);
    const p2 = at(k + 1);
    // a sharp point (or the end of an open line) gets a mirrored helper point: the curve leaves it straight
    const mirror = (corner, other) => [2 * corner[0] - other[0], 2 * corner[1] - other[1]];
    const p0 = isSharp(p1) || (!closed && k === 0) ? mirror(p1, p2) : at(k - 1);
    const p3 = isSharp(p2) || (!closed && k + 1 === n - 1) ? mirror(p2, p1) : at(k + 2);
    const a = [p1[0], p1[1]];
    const b = [p2[0], p2[1]];
    const out = [a];
    const refine = (ua, pa, ub, pb, depth) => {
      const um = (ua + ub) / 2;
      const pm = catmullRom(p0, p1, p2, p3, um);
      const q1 = catmullRom(p0, p1, p2, p3, (ua + um) / 2);
      const q3 = catmullRom(p0, p1, p2, p3, (um + ub) / 2);
      const err = Math.max(distToChord(pm, pa, pb), distToChord(q1, pa, pb), distToChord(q3, pa, pb));
      if (depth >= MAX_DEPTH || err <= tolerance) {
        out.push(pb);
        return;
      }
      refine(ua, pa, um, pm, depth + 1);
      refine(um, pm, ub, pb, depth + 1);
    };
    refine(0, a, 1, b, 0);
    pieces.push(out);
  }
  return pieces;
}

/**
 * The whole curve as one polyline. Closed: the first point is not repeated at the end.
 * @param {number[][]} points
 * @param {boolean} closed
 * @param {number} [tolerance]
 * @returns {number[][]}
 */
export function curveOutline(points, closed, tolerance = TOLERANCE) {
  if (points.length < 2) return points.map((p) => [p[0], p[1]]);
  const out = [];
  for (const piece of curvePieces(points, closed, tolerance)) {
    for (let i = out.length ? 1 : 0; i < piece.length; i++) out.push(piece[i]);
  }
  if (closed) out.pop(); // last point = first point
  return out;
}
