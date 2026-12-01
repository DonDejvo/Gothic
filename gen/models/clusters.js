// Triangle order for clusters: the game draws meshes in clusters of 64 consecutive triangles
// (engine/shaders/common/objects.wgsl), so neighbouring triangles should be neighbours in the index list.
// Then each cluster is a compact patch of the model, which per-cluster culling can test (later: a cluster
// outside the view or facing away is skipped).
//
// Order: sort the triangles along a Z-order curve ("Morton code") of their centers: interleave the bits of the
// quantized x, y, z, so points that are close in space get close numbers. Cheap (one sort) and coherent enough.
// Only the ORDER of the triangles changes; every triangle and its corner order (= its facing) stay the same.

export const CLUSTER_ORDER_VERSION = 1;

/** Spread the lower 10 bits of v so there are two zero bits between them (for 3D interleaving). */
function spread(v) {
  v &= 1023;
  v = (v | (v << 16)) & 0x030000ff;
  v = (v | (v << 8)) & 0x0300f00f;
  v = (v | (v << 4)) & 0x030c30c3;
  v = (v | (v << 2)) & 0x09249249;
  return v;
}

/**
 * @param {import('../../engine/io/mesh.js').MeshData} mesh  28-byte object vertices (position = first 3 floats)
 * @returns {import('../../engine/io/mesh.js').MeshData}  same mesh, triangles reordered
 */
export function clusterOrder(mesh) {
  const idx = mesh.indices;
  const n = idx.length / 3;
  if (n <= 64) return mesh;
  const f = new Float32Array(mesh.vertexData.buffer, mesh.vertexData.byteOffset, (mesh.vertexCount * mesh.vertexStride) / 4);
  const fpv = mesh.vertexStride / 4;
  const [x0, y0, z0, x1, y1, z1] = mesh.bounds;
  const sx = 1023 / Math.max(x1 - x0, 1e-6);
  const sy = 1023 / Math.max(y1 - y0, 1e-6);
  const sz = 1023 / Math.max(z1 - z0, 1e-6);
  const keys = new Array(n);
  for (let t = 0; t < n; t++) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let c = 0; c < 3; c++) {
      const v = idx[t * 3 + c] * fpv;
      cx += f[v];
      cy += f[v + 1];
      cz += f[v + 2];
    }
    const qx = Math.round((cx / 3 - x0) * sx);
    const qy = Math.round((cy / 3 - y0) * sy);
    const qz = Math.round((cz / 3 - z0) * sz);
    keys[t] = { t, k: ((spread(qx) | (spread(qy) << 1) | (spread(qz) << 2)) >>> 0) };
  }
  keys.sort((a, b) => a.k - b.k || a.t - b.t);
  const out = new (idx.constructor)(idx.length);
  keys.forEach(({ t }, i) => {
    out[i * 3] = idx[t * 3];
    out[i * 3 + 1] = idx[t * 3 + 1];
    out[i * 3 + 2] = idx[t * 3 + 2];
  });
  return { ...mesh, indices: out };
}
