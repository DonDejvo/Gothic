// Convex hull of a point cloud, simplified for collision: first the points are reduced to the most extreme ones
// in 32 directions spread over a sphere (the point furthest along each direction), then the hull of those is
// built incrementally: start with a tetrahedron, add one point at a time, remove the faces that point can "see"
// and close the hole with new faces to it. Result: at most 32 corners, ~60 triangles: cheap to collide with.

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 32 directions spread evenly over the sphere (golden spiral). */
function directions(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const r = Math.sqrt(1 - y * y);
    const a = i * Math.PI * (3 - Math.sqrt(5));
    out.push([Math.cos(a) * r, y, Math.sin(a) * r]);
  }
  return out;
}

/**
 * @param {number[][]} points
 * @param {number} [maxPoints]
 * @returns {{ vertices: number[][], triangles: number[][] }}  triangles wind counter-clockwise seen from outside
 */
export function convexHull(points, maxPoints = 32) {
  // the extreme points (no duplicates)
  const chosen = new Set();
  for (const d of directions(maxPoints)) {
    let best = 0;
    for (let i = 1; i < points.length; i++) if (dot(points[i], d) > dot(points[best], d)) best = i;
    chosen.add(best);
  }
  const P = [...chosen].map((i) => points[i]);
  if (P.length < 4) return { vertices: P, triangles: [] };
  // starting tetrahedron: two far apart points, the point furthest from their line, the furthest from that plane
  let i0 = 0;
  let i1 = 0;
  for (let i = 1; i < P.length; i++) if (P[i][0] < P[i0][0]) i0 = i;
  for (let i = 0; i < P.length; i++) if (dot(sub(P[i], P[i0]), sub(P[i], P[i0])) > dot(sub(P[i1], P[i0]), sub(P[i1], P[i0]))) i1 = i;
  let i2 = -1;
  let best = -1;
  for (let i = 0; i < P.length; i++) {
    const c = cross(sub(P[i1], P[i0]), sub(P[i], P[i0]));
    if (dot(c, c) > best) {
      best = dot(c, c);
      i2 = i;
    }
  }
  const n0 = cross(sub(P[i1], P[i0]), sub(P[i2], P[i0]));
  let i3 = -1;
  best = -1;
  for (let i = 0; i < P.length; i++) {
    const d = Math.abs(dot(n0, sub(P[i], P[i0])));
    if (d > best) {
      best = d;
      i3 = i;
    }
  }
  if (best < 1e-9) return { vertices: P, triangles: [] }; // flat: no volume
  const eps = 1e-7 * Math.max(1, Math.sqrt(dot(n0, n0)));
  /** faces: [a, b, c] with outward normal */
  let faces = [];
  const addFace = (a, b, c, inside) => {
    const n = cross(sub(P[b], P[a]), sub(P[c], P[a]));
    faces.push(dot(n, sub(P[inside], P[a])) > 0 ? [a, c, b] : [a, b, c]);
  };
  addFace(i0, i1, i2, i3);
  addFace(i0, i1, i3, i2);
  addFace(i0, i2, i3, i1);
  addFace(i1, i2, i3, i0);
  const centroid = [0, 1, 2].map((k) => (P[i0][k] + P[i1][k] + P[i2][k] + P[i3][k]) / 4);
  const sees = (f, p) => dot(cross(sub(P[f[1]], P[f[0]]), sub(P[f[2]], P[f[0]])), sub(p, P[f[0]])) > eps;
  for (let i = 0; i < P.length; i++) {
    if (i === i0 || i === i1 || i === i2 || i === i3) continue;
    const visible = faces.filter((f) => sees(f, P[i]));
    if (!visible.length) continue; // inside
    // horizon: edges of visible faces that are not shared with another visible face
    const count = new Map();
    for (const f of visible) for (let e = 0; e < 3; e++) {
      const a = f[e];
      const b = f[(e + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      count.set(key, (count.get(key) ?? 0) + 1);
    }
    const horizon = [];
    for (const f of visible) for (let e = 0; e < 3; e++) {
      const a = f[e];
      const b = f[(e + 1) % 3];
      if (count.get(a < b ? `${a},${b}` : `${b},${a}`) === 1) horizon.push([a, b]);
    }
    faces = faces.filter((f) => !visible.includes(f));
    for (const [a, b] of horizon) {
      // keep the winding of the removed face: (a, b) was counter-clockwise from outside -> new face a, b, i
      const n = cross(sub(P[b], P[a]), sub(P[i], P[a]));
      faces.push(dot(n, sub(P[a], centroid)) >= 0 ? [a, b, i] : [a, i, b]);
    }
  }
  // keep only the corners that are used
  const used = [...new Set(faces.flat())];
  const remap = new Map(used.map((v, k) => [v, k]));
  return { vertices: used.map((v) => P[v]), triangles: faces.map((f) => f.map((v) => /** @type {number} */ (remap.get(v)))) };
}
