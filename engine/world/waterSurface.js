// CPU lookup into the water mesh (world/water.mesh): the water surface height at (x, z), for "is the camera
// under water?". Triangles are binned into a grid of 16 m cells once; a query tests only its cell's triangles.
// Falls (steep sheets, params.w) are skipped: standing behind a waterfall is not being under water.

const CELL = 16;

export class WaterSurface {
  /** @param {import('../io/mesh.js').MeshData} mesh  world/water.mesh (28-byte water vertices) */
  constructor(mesh) {
    const stride = mesh.vertexStride;
    const f = new Float32Array(mesh.vertexData.buffer, mesh.vertexData.byteOffset, (mesh.vertexCount * stride) / 4);
    const fpv = stride / 4;
    const tris = [];
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const ids = [mesh.indices[i], mesh.indices[i + 1], mesh.indices[i + 2]];
      if (ids.some((k) => mesh.vertexData[k * stride + 27] > 128)) continue; // part of a fall
      tris.push(ids.map((k) => [f[k * fpv], f[k * fpv + 1], f[k * fpv + 2]]));
    }
    /** @type {Map<number, number[][][]>} */
    this.cells = new Map();
    for (const t of tris) {
      const xs = t.map((p) => p[0]);
      const zs = t.map((p) => p[2]);
      for (let cz = Math.floor(Math.min(...zs) / CELL); cz <= Math.floor(Math.max(...zs) / CELL); cz++) {
        for (let cx = Math.floor(Math.min(...xs) / CELL); cx <= Math.floor(Math.max(...xs) / CELL); cx++) {
          const key = cx * 65536 + cz;
          if (!this.cells.has(key)) this.cells.set(key, []);
          this.cells.get(key)?.push(t);
        }
      }
    }
  }

  /** Height of the water surface at (x, z), or null if there is no water there (highest one if several). */
  surfaceAt(x, z) {
    const list = this.cells.get(Math.floor(x / CELL) * 65536 + Math.floor(z / CELL));
    if (!list) return null;
    let best = null;
    for (const [a, b, c] of list) {
      // barycentric coordinates of (x, z) in the triangle seen from above
      const d = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
      if (Math.abs(d) < 1e-9) continue;
      const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / d;
      const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / d;
      const w = 1 - u - v;
      if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
      const y = u * a[1] + v * b[1] + w * c[1];
      if (best === null || y > best) best = y;
    }
    return best;
  }
}
