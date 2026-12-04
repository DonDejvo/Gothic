// Surface nets: density grid -> triangle mesh of the surface where the density is 0.
//
// The grid stores one value per corner: negative = air, positive = rock.
// 1. Every cell (cube between 8 corners) whose corners have mixed signs gets ONE vertex, placed at
//    the average of the points where the value crosses 0 along the cell's 12 edges.
// 2. Every grid edge whose two corners have different signs is surrounded by 4 cells; their 4
//    vertices form one quad (2 triangles).
// Compared to marching cubes: no lookup tables, fewer and better-shaped triangles, smoother result.
//
// Normals come from the density gradient and point into the AIR (we look at cave walls from inside),
// and triangles are wound counter-clockwise as seen from the air side (decided per grid edge: which end is air).

/**
 * @param {Float32Array} field  nx * ny * nz values, x fastest, then y, then z
 * @param {number} nx
 * @param {number} ny
 * @param {number} nz
 * @param {number[]} origin  world position of corner (0, 0, 0)
 * @param {number} voxel     meters between corners
 */
export function surfaceNets(field, nx, ny, nz, origin, voxel) {
  const at = (i, j, k) => field[i + nx * (j + ny * k)];
  const cx = nx - 1;
  const cy = ny - 1;
  const cz = nz - 1;
  const cellVertex = new Int32Array(cx * cy * cz).fill(-1);
  const pos = [];
  const nrm = [];

  // the 12 edges of a cube as pairs of corner numbers (corner c = x bit 0, y bit 1, z bit 2)
  const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const v = new Float32Array(8);

  for (let k = 0; k < cz; k++) {
    for (let j = 0; j < cy; j++) {
      for (let i = 0; i < cx; i++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          v[c] = at(i + (c & 1), j + ((c >> 1) & 1), k + ((c >> 2) & 1));
          if (v[c] < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;

        // average of the zero crossings on the cell's edges (in cell-local 0..1 coordinates)
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let n = 0;
        for (const [a, b] of EDGES) {
          if ((v[a] < 0) === (v[b] < 0)) continue;
          const t = v[a] / (v[a] - v[b]);
          sx += (a & 1) + t * ((b & 1) - (a & 1));
          sy += ((a >> 1) & 1) + t * (((b >> 1) & 1) - ((a >> 1) & 1));
          sz += ((a >> 2) & 1) + t * (((b >> 2) & 1) - ((a >> 2) & 1));
          n++;
        }
        // gradient of the density inside the cell (rock minus air direction); normal = the opposite
        const gx = v[1] - v[0] + v[3] - v[2] + v[5] - v[4] + v[7] - v[6];
        const gy = v[2] - v[0] + v[3] - v[1] + v[6] - v[4] + v[7] - v[5];
        const gz = v[4] - v[0] + v[5] - v[1] + v[6] - v[2] + v[7] - v[3];
        const gl = Math.hypot(gx, gy, gz) || 1;

        cellVertex[i + cx * (j + cy * k)] = pos.length / 3;
        pos.push(origin[0] + (i + sx / n) * voxel, origin[1] + (j + sy / n) * voxel, origin[2] + (k + sz / n) * voxel);
        nrm.push(-gx / gl, -gy / gl, -gz / gl);
      }
    }
  }

  const indices = [];
  const cell = (i, j, k) => cellVertex[i + cx * (j + cy * k)];
  // The 4 cells around a sign-changing grid edge, listed so that their winding is counter-clockwise seen from the
  // edge's +axis end. The triangles must face the AIR: flipped when the air is at the -axis end. (Deciding this
  // from the edge's own signs is exact; guessing from vertex normals flipped single triangles in folded spots,
  // which back-face culling then dropped: pinholes.)
  // facing of triangle (a, b, c) along the axis direction: > 0 = it faces the right way
  const facing = (a, b, c, axis, sign) => {
    const u = [pos[b * 3] - pos[a * 3], pos[b * 3 + 1] - pos[a * 3 + 1], pos[b * 3 + 2] - pos[a * 3 + 2]];
    const w = [pos[c * 3] - pos[a * 3], pos[c * 3 + 1] - pos[a * 3 + 1], pos[c * 3 + 2] - pos[a * 3 + 2]];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    return (n[axis] * sign) / (Math.hypot(n[0], n[1], n[2]) || 1);
  };
  // Split the quad along the diagonal that keeps both triangles facing the right way: at sharp creases (a flat
  // floor meeting a round wall) the 4 points are not flat, and the wrong diagonal folds one triangle over
  // (facing backwards: culled = a pinhole).
  const quad = (a, b, c, d, axis, sign, flip) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (flip) {
      [b, d] = [d, b];
      sign = -sign;
    }
    const s1 = Math.min(facing(a, b, c, axis, sign), facing(a, c, d, axis, sign));
    const s2 = Math.min(facing(a, b, d, axis, sign), facing(b, c, d, axis, sign));
    if (s1 >= s2) indices.push(a, b, c, a, c, d);
    else indices.push(a, b, d, b, c, d);
  };

  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const here = at(i, j, k) < 0; // air at this corner
        // Edge from this corner along x: the 4 cells around it are (i, j-1..j, k-1..k), so they only
        // all exist away from the grid border (edges on the border are skipped: the field must be
        // rock there, so the surface never reaches it). Listed order faces +x.
        if (i < cx && j >= 1 && j < cy && k >= 1 && k < cz && here !== at(i + 1, j, k) < 0) {
          quad(cell(i, j - 1, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i, j - 1, k), 0, 1, here);
        }
        // edge along y: cells (i-1..i, j, k-1..k); listed order faces -y
        if (j < cy && i >= 1 && i < cx && k >= 1 && k < cz && here !== at(i, j + 1, k) < 0) {
          quad(cell(i - 1, j, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i - 1, j, k), 1, -1, !here);
        }
        // edge along z: cells (i-1..i, j-1..j, k); listed order faces +z
        if (k < cz && i >= 1 && i < cx && j >= 1 && j < cy && here !== at(i, j, k + 1) < 0) {
          quad(cell(i - 1, j - 1, k), cell(i, j - 1, k), cell(i, j, k), cell(i - 1, j, k), 2, 1, here);
        }
      }
    }
  }

  return { positions: Float32Array.from(pos), normals: Float32Array.from(nrm), indices: Uint32Array.from(indices) };
}
