// Closest-point queries for the character capsule (a segment with a radius). All points are [x, y, z] arrays;
// results are written into `out` objects to avoid allocations in the per-frame loop.
// Methods follow C. Ericson, "Real-Time Collision Detection" (5.1.5 point-triangle, 5.1.9 segment-segment).

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const madd = (a, d, t) => [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
const clamp01 = (t) => (t < 0 ? 0 : t > 1 ? 1 : t);

/** Closest point of triangle abc to point p. */
export function closestPointTriangle(p, a, b, c) {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return madd(a, ab, d1 / (d1 - d3));
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return madd(a, ac, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return madd(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)));
  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return [a[0] + ab[0] * v + ac[0] * w, a[1] + ab[1] * v + ac[1] * w, a[2] + ab[2] * v + ac[2] * w];
}

/** Closest points between segments p1-q1 and p2-q2: { s: point on the first, t: point on the second }. */
export function closestSegmentSegment(p1, q1, p2, q2) {
  const d1 = sub(q1, p1);
  const d2 = sub(q2, p2);
  const r = sub(p1, p2);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s;
  let t;
  if (a <= 1e-12 && e <= 1e-12) return { s: p1, t: p2 };
  if (a <= 1e-12) {
    s = 0;
    t = clamp01(f / e);
  } else {
    const c = dot(d1, r);
    if (e <= 1e-12) {
      t = 0;
      s = clamp01(-c / a);
    } else {
      const b = dot(d1, d2);
      const denom = a * e - b * b;
      s = denom > 1e-12 ? clamp01((b * f - c * e) / denom) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = clamp01(-c / a);
      } else if (t > 1) {
        t = 1;
        s = clamp01((b - c) / a);
      }
    }
  }
  return { s: madd(p1, d1, s), t: madd(p2, d2, t) };
}

/**
 * Closest points between segment p-q and triangle abc: { s: on the segment, t: on the triangle }.
 * If the segment passes through the triangle, both are the crossing point.
 */
export function closestSegmentTriangle(p, q, a, b, c) {
  // crossing?
  const n = cross(sub(b, a), sub(c, a));
  const dp = dot(n, sub(p, a));
  const dq = dot(n, sub(q, a));
  if ((dp > 0) !== (dq > 0) && Math.abs(dp - dq) > 1e-12) {
    const x = madd(p, sub(q, p), dp / (dp - dq));
    const inside = dot(cross(sub(b, a), sub(x, a)), n) >= 0 && dot(cross(sub(c, b), sub(x, b)), n) >= 0 && dot(cross(sub(a, c), sub(x, c)), n) >= 0;
    if (inside) return { s: x, t: x };
  }
  let best = null;
  let bestD = Infinity;
  const consider = (s, t) => {
    const d = dot(sub(s, t), sub(s, t));
    if (d < bestD) {
      bestD = d;
      best = { s, t };
    }
  };
  consider(p, closestPointTriangle(p, a, b, c));
  consider(q, closestPointTriangle(q, a, b, c));
  for (const [e0, e1] of [[a, b], [b, c], [c, a]]) {
    const r = closestSegmentSegment(p, q, e0, e1);
    consider(r.s, r.t);
  }
  return /** @type {{ s: number[], t: number[] }} */ (best);
}

export const vec = { sub, dot, cross, madd };
