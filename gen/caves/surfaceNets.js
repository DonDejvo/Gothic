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
// and triangles are wound counter-clockwise as seen from the air side.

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
  const quad = (a, b, c, d) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    tri(a, b, c);
    tri(a, c, d);
  };
  // keep the triangle facing the air: flip it if its geometric normal disagrees with the vertex normals
  const tri = (a, b, c) => {
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az;
    const wx = pos[c * 3] - ax, wy = pos[c * 3 + 1] - ay, wz = pos[c * 3 + 2] - az;
    const fx = uy * wz - uz * wy;
    const fy = uz * wx - ux * wz;
    const fz = ux * wy - uy * wx;
    const mx = nrm[a * 3] + nrm[b * 3] + nrm[c * 3];
    const my = nrm[a * 3 + 1] + nrm[b * 3 + 1] + nrm[c * 3 + 1];
    const mz = nrm[a * 3 + 2] + nrm[b * 3 + 2] + nrm[c * 3 + 2];
    if (fx * mx + fy * my + fz * mz >= 0) indices.push(a, b, c);
    else indices.push(a, c, b);
  };

  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const here = at(i, j, k) < 0;
        // Edge from this corner along x: the 4 cells around it are (i, j-1..j, k-1..k), so they only
        // all exist away from the grid border (edges on the border are skipped: the field must be
        // rock there, so the surface never reaches it).
        if (i < cx && j >= 1 && j < cy && k >= 1 && k < cz && here !== at(i + 1, j, k) < 0) {
          quad(cell(i, j - 1, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i, j - 1, k));
        }
        // edge along y: cells (i-1..i, j, k-1..k)
        if (j < cy && i >= 1 && i < cx && k >= 1 && k < cz && here !== at(i, j + 1, k) < 0) {
          quad(cell(i - 1, j, k - 1), cell(i, j, k - 1), cell(i, j, k), cell(i - 1, j, k));
        }
        // edge along z: cells (i-1..i, j-1..j, k)
        if (k < cz && i >= 1 && i < cx && j >= 1 && j < cy && here !== at(i, j, k + 1) < 0) {
          quad(cell(i - 1, j - 1, k), cell(i, j - 1, k), cell(i, j, k), cell(i - 1, j, k));
        }
      }
    }
  }

  return { positions: Float32Array.from(pos), normals: Float32Array.from(nrm), indices: Uint32Array.from(indices) };
}
