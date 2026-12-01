// 2D polygon helpers. Points are [x, z] arrays.

/**
 * Even-odd rule: cast a ray toward +x and count edge crossings.
 * @param {number} x
 * @param {number} z
 * @param {number[][]} poly
 */
export function pointInPolygon(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** Signed area. The sign tells the winding direction of the points; the absolute value is the area. */
export function polygonArea(poly) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return a / 2;
}

/** True if segments p1-p2 and p3-p4 cross (touching at shared endpoints does not count). */
export function segmentsCross(p1, p2, p3, p4) {
  const d = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Returns [i, j] edge indices of the first pair of crossing edges, or null. */
export function findSelfIntersection(poly) {
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // neighbours via wrap-around
      if (segmentsCross(poly[i], poly[(i + 1) % n], poly[j], poly[(j + 1) % n])) return [i, j];
    }
  }
  return null;
}

/** Distance from point to segment a-b. */
export function distanceToSegment(x, z, a, b) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const len2 = dx * dx + dz * dz;
  let t = len2 > 0 ? ((x - a[0]) * dx + (z - a[1]) * dz) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const px = a[0] + t * dx - x;
  const pz = a[1] + t * dz - z;
  return Math.sqrt(px * px + pz * pz);
}

/**
 * Mean value coordinates of point (x, z) in a polygon: one weight per corner, summing to 1, such that
 * sum(w_i * corner_i) = the point. Moving the corners and mixing them with the SAME weights moves the point along
 * smoothly: a point near a moved corner follows it closely, a point far away hardly moves. Works for any simple
 * polygon (convex or not), inside or outside (Floater 2003, Hormann & Floater 2006).
 *   w_i = (tan(a_(i-1) / 2) + tan(a_i / 2)) / r_i,  then divided by their sum
 *   r_i = distance from the point to corner i, a_i = signed angle at the point between corners i and i+1.
 * @param {number[][]} poly
 * @returns {number[]}
 */
export function meanValueCoordinates(x, z, poly) {
  const n = poly.length;
  const sx = [];
  const sz = [];
  const r = [];
  for (let i = 0; i < n; i++) {
    sx.push(poly[i][0] - x);
    sz.push(poly[i][1] - z);
    r.push(Math.hypot(sx[i], sz[i]));
    if (r[i] < 1e-9) return poly.map((_, k) => (k === i ? 1 : 0)); // on a corner
  }
  const tanHalf = new Array(n);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const cross = sx[i] * sz[j] - sz[i] * sx[j]; // 2 * signed triangle area
    const dot = sx[i] * sx[j] + sz[i] * sz[j];
    if (Math.abs(cross) < 1e-9 * r[i] * r[j]) {
      if (dot < 0) {
        // on the edge i-j: plain linear mix of its two corners
        const w = poly.map(() => 0);
        w[i] = r[j] / (r[i] + r[j]);
        w[j] = r[i] / (r[i] + r[j]);
        return w;
      }
      tanHalf[i] = 0; // in line with the edge, outside it: angle 0
    } else tanHalf[i] = (r[i] * r[j] - dot) / cross;
  }
  const w = new Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    w[i] = (tanHalf[(i + n - 1) % n] + tanHalf[i]) / r[i];
    sum += w[i];
  }
  return w.map((v) => v / sum);
}
