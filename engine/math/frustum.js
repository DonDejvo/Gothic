// View frustum planes from a view-projection matrix, and box tests.
//
// A plane is (a, b, c, d): a point p is on the inside when a*p.x + b*p.y + c*p.z + d >= 0.
// For WebGPU (clip depth 0..1) a point is visible when
//   -w <= x <= w,  -w <= y <= w,  0 <= z <= w
// and each of those 6 inequalities, written with the matrix rows, is one plane.
// This works for normal and reversed depth. With an infinite far plane one of the depth
// planes degenerates to (0, 0, 0, d) and is dropped.

/** testBox result for a box completely outside. Any other result is a bit mask (0 = fully inside). */
export const OUTSIDE = -1;

/**
 * @param {ArrayLike<number>} m  column-major 4x4 (gl-matrix)
 * @param {Float32Array} out     room for 6 planes (24 floats)
 * @returns {number} number of planes written (5 or 6)
 */
export function extractPlanes(m, out) {
  // row r of the matrix = (m[r], m[4 + r], m[8 + r], m[12 + r])
  const row = (r) => [m[r], m[4 + r], m[8 + r], m[12 + r]];
  const r0 = row(0);
  const r1 = row(1);
  const r2 = row(2);
  const r3 = row(3);
  const candidates = [
    add(r3, r0), // left    x >= -w
    sub(r3, r0), // right   x <=  w
    add(r3, r1), // bottom  y >= -w
    sub(r3, r1), // top     y <=  w
    r2, //          z >= 0
    sub(r3, r2), // z <= w
  ];
  let count = 0;
  for (const p of candidates) {
    const len = Math.hypot(p[0], p[1], p[2]);
    if (len < 1e-9) continue; // degenerate (infinite far plane)
    out[count * 4 + 0] = p[0] / len;
    out[count * 4 + 1] = p[1] / len;
    out[count * 4 + 2] = p[2] / len;
    out[count * 4 + 3] = p[3] / len;
    count++;
  }
  return count;
}

/**
 * Box against planes, using the "furthest corner along the normal" trick:
 * for each plane only the box corner that is furthest in the plane's direction (p-vertex)
 * and the one that is least far (n-vertex) matter.
 * - p-vertex behind the plane -> the whole box is behind it -> OUTSIDE.
 * - n-vertex in front of every plane -> the whole box is inside -> INSIDE.
 *
 * The mask lets a child skip planes its parent was already fully inside of.
 *
 * @param {Float32Array} planes
 * @param {number} count
 * @param {number} mask  bit i set = plane i still needs testing
 * @returns {number} OUTSIDE (-1), or the mask of planes the box still straddles (0 = fully inside)
 */
export function testBox(planes, count, mask, minX, minY, minZ, maxX, maxY, maxZ) {
  let straddle = 0;
  for (let i = 0; i < count; i++) {
    if (!(mask & (1 << i))) continue;
    const a = planes[i * 4];
    const b = planes[i * 4 + 1];
    const c = planes[i * 4 + 2];
    const d = planes[i * 4 + 3];
    const px = a >= 0 ? maxX : minX;
    const py = b >= 0 ? maxY : minY;
    const pz = c >= 0 ? maxZ : minZ;
    if (a * px + b * py + c * pz + d < 0) return OUTSIDE;
    const nx = a >= 0 ? minX : maxX;
    const ny = b >= 0 ? minY : maxY;
    const nz = c >= 0 ? minZ : maxZ;
    if (a * nx + b * ny + c * nz + d < 0) straddle |= 1 << i;
  }
  return straddle;
}

const add = (p, q) => [p[0] + q[0], p[1] + q[1], p[2] + q[2], p[3] + q[3]];
const sub = (p, q) => [p[0] - q[0], p[1] - q[1], p[2] - q[2], p[3] - q[3]];
