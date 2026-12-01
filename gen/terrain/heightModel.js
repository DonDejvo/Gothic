// Height of one area from its height points.
//
// Goal: a smooth surface that passes exactly through every height point.
//   1 point                -> flat at that height
//   2 points (or a line)   -> a ramp along the points, level across them
//   3+ points (not a line) -> thin-plate spline: the surface a thin metal sheet takes when it is bent
//                             to touch every point (minimal bending). Smooth, no bumps at the points.
// The result is clamped to [lowest point, highest point], so an area never rises above its highest
// point or sinks below its lowest; this keeps far-away extrapolation tame (it matters for blending).
//
// Model kinds (also used by the GPU shader, see gen/terrain/shaders/terrain.wgsl):
//   0 constant: h = a0
//   1 affine:   h = a0 + ax * u + az * v                      (u, v = (x - cx) / scale, (z - cz) / scale)
//   2 spline:   affine + sum_k w_k * phi(|p - c_k| / scale),   phi(r) = r^2 * ln(r)

/** phi(r) = r^2 ln r: the thin-plate spline's basic "bend" shape around one point. */
export function phi(r) {
  return r > 1e-9 ? r * r * Math.log(r) : 0;
}

/**
 * @param {number[][]} points  [x, z, height]
 */
export function fitHeightModel(points) {
  const n = points.length;
  if (n === 0) throw new Error('area needs at least one height point');
  for (let i = 0; i < n; i++) {
    for (let k = i + 1; k < n; k++) {
      if (Math.hypot(points[i][0] - points[k][0], points[i][1] - points[k][1]) < 0.5) {
        throw new Error(`height points [${points[i]}] and [${points[k]}] are at the same place (duplicate points)`);
      }
    }
  }
  const hs = points.map((p) => p[2]);
  const hMin = Math.min(...hs);
  const hMax = Math.max(...hs);
  const cx = points.reduce((s, p) => s + p[0], 0) / n;
  const cz = points.reduce((s, p) => s + p[1], 0) / n;
  let extent = 0;
  for (const p of points) extent = Math.max(extent, Math.abs(p[0] - cx), Math.abs(p[1] - cz));
  const scale = Math.max(50, extent); // keeps numbers near 1 for a stable solve
  const base = { cx, cz, scale, hMin, hMax, a0: hs[0], ax: 0, az: 0, centers: [] };

  if (n === 1) return { kind: 0, ...base };

  const u = points.map((p) => (p[0] - cx) / scale);
  const v = points.map((p) => (p[1] - cz) / scale);

  // Are the points (nearly) on one line? Look at how spread out they are in their thinnest direction.
  let suu = 0;
  let svv = 0;
  let suv = 0;
  for (let i = 0; i < n; i++) {
    suu += u[i] * u[i];
    svv += v[i] * v[i];
    suv += u[i] * v[i];
  }
  const tr = suu + svv;
  const det = suu * svv - suv * suv;
  const minSpread = tr / 2 - Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const collinear = n < 3 || minSpread < 1e-4 * tr;

  if (collinear) {
    // Least-squares plane with a tiny penalty on slope: the slope across the line has nothing
    // pinning it down, the penalty makes it 0 (level across, ramp along).
    const lambda = 1e-6;
    const M = [
      [n, 0, 0],
      [0, suu + lambda, suv],
      [0, suv, svv + lambda],
    ];
    const rhs = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      rhs[0] += hs[i];
      rhs[1] += u[i] * hs[i];
      rhs[2] += v[i] * hs[i];
    }
    const [a0, ax, az] = solve(M, rhs);
    return { kind: 1, ...base, a0, ax, az };
  }

  // Thin-plate spline: unknowns w_0..w_{n-1}, a0, ax, az.
  //   for every point i:  sum_k w_k phi(|c_i - c_k|) + a0 + ax u_i + az v_i = h_i   (pass through the point)
  //   plus 3 side conditions: sum w = 0, sum w u = 0, sum w v = 0                     (no extra tilt from the bends)
  const m = n + 3;
  const A = Array.from({ length: m }, () => new Array(m).fill(0));
  const b = new Array(m).fill(0);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < n; k++) A[i][k] = phi(Math.hypot(u[i] - u[k], v[i] - v[k]));
    A[i][n] = A[n][i] = 1;
    A[i][n + 1] = A[n + 1][i] = u[i];
    A[i][n + 2] = A[n + 2][i] = v[i];
    b[i] = hs[i];
  }
  const x = solve(A, b);
  return {
    kind: 2,
    ...base,
    a0: x[n],
    ax: x[n + 1],
    az: x[n + 2],
    centers: points.map((p, i) => ({ x: p[0], z: p[1], w: x[i] })),
  };
}

/** Same formula as the shader; used by tests and by the editor (e.g. default height of a new point). */
export function evalHeightModel(m, x, z) {
  let h = m.a0;
  if (m.kind >= 1) h += m.ax * ((x - m.cx) / m.scale) + m.az * ((z - m.cz) / m.scale);
  if (m.kind === 2) for (const c of m.centers) h += c.w * phi(Math.hypot(x - c.x, z - c.z) / m.scale);
  return Math.min(m.hMax, Math.max(m.hMin, h));
}

/** Gaussian elimination with partial pivoting (small systems: one row per height point). */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let best = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[best][col])) best = r;
    [M[col], M[best]] = [M[best], M[col]];
    const p = M[col][col];
    if (Math.abs(p) < 1e-12) throw new Error('height points form an unsolvable system (duplicate points?)');
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / p;
      if (f !== 0) for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
    x[r] = s / M[r][r];
  }
  return x;
}
