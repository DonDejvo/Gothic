// What the character collides with (no rigid bodies: static world only, kinematic character on top of it):
//   terrain  - the heightmap as two triangles per 1 m cell, made on demand around the query; cells inside a cave
//              entrance hole are left out (you walk into the cave)
//   caves    - the cave meshes' triangles in a 4 m grid (built once)
//   objects  - each placed object's collider shapes (models.json `collider`: capsules, convex hulls, the mesh)
//              in an 8 m grid of the objects' boxes; shapes are moved / turned / scaled into the world on demand
// query(box) returns the triangles and capsules touching an axis-aligned box, in reusable arrays.

const TRI_CELL = 4;
const OBJ_CELL = 8;

export class PhysicsWorld {
  /**
   * @param {{ width: number, height: number, at: (i: number, j: number) => number }} heightmap  1 m samples
   */
  constructor(heightmap) {
    this.heightmap = heightmap;
    /** cave holes: [{ x0, z0, w, h, data }] (1 m texels, 255 = hole) */
    this.holes = [];
    /** static triangles (caves): 9 floats each */
    this.tris = [];
    /** @type {Map<number, number[]>} triangle grid */
    this.triGrid = new Map();
    /** @type {Map<number, number[]>} object grid */
    this.objGrid = new Map();
    this.objects = [];
    this.models = [];
    // query results (reused)
    this.outTris = [];
    this.outCaps = [];
    this.stamp = 0;
  }

  /** @param {{ x0: number, z0: number, w: number, h: number, data: Uint8Array }[]} holes */
  setHoles(holes) {
    this.holes = holes.filter(Boolean);
  }

  isHole(i, j) {
    for (const h of this.holes) {
      const x = i - h.x0;
      const z = j - h.z0;
      if (x >= 0 && z >= 0 && x < h.w && z < h.h && h.data[z * h.w + x] > 127) return true;
    }
    return false;
  }

  /**
   * Add a static mesh (cave): positions from a .mesh (first 3 floats of each vertex).
   * @param {import('../io/mesh.js').MeshData} mesh
   */
  addMesh(mesh) {
    const f = new Float32Array(mesh.vertexData.buffer, mesh.vertexData.byteOffset, (mesh.vertexCount * mesh.vertexStride) / 4);
    const fpv = mesh.vertexStride / 4;
    const idx = mesh.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const k = this.tris.length;
      const pts = [idx[t], idx[t + 1], idx[t + 2]].map((v) => [f[v * fpv], f[v * fpv + 1], f[v * fpv + 2]]);
      this.tris.push(pts);
      const xs = pts.map((p) => p[0]);
      const zs = pts.map((p) => p[2]);
      for (let gz = Math.floor(Math.min(...zs) / TRI_CELL); gz <= Math.floor(Math.max(...zs) / TRI_CELL); gz++) {
        for (let gx = Math.floor(Math.min(...xs) / TRI_CELL); gx <= Math.floor(Math.max(...xs) / TRI_CELL); gx++) {
          const key = gx * 65536 + gz;
          let list = this.triGrid.get(key);
          if (!list) this.triGrid.set(key, (list = []));
          list.push(k);
        }
      }
    }
  }

  /**
   * Placed objects + their models' colliders.
   * @param {Float32Array} placed  8 floats per object: x, y, z, yaw, scale, model, ...
   * @param {{ collider?: { shapes: any[] }, mesh?: import('../io/mesh.js').MeshData, bounds: number[] }[]} models
   */
  setObjects(placed, models) {
    this.models = models.map((m) => ({ shapes: prepareShapes(m), bounds: m.bounds }));
    this.objects = [];
    this.objGrid.clear();
    for (let i = 0; i < placed.length / 8; i++) {
      const m = this.models[placed[i * 8 + 5]];
      if (!m?.shapes.length) continue;
      const [x, y, z, yaw, s] = placed.subarray(i * 8, i * 8 + 5);
      const b = m.bounds;
      const rxz = Math.hypot(Math.max(-b[0], b[3]), Math.max(-b[2], b[5])) * s;
      const k = this.objects.length;
      this.objects.push({ x, y, z, cos: Math.cos(yaw), sin: Math.sin(yaw), s, model: m, y0: y + b[1] * s, y1: y + b[4] * s, stamp: 0 });
      for (let gz = Math.floor((z - rxz) / OBJ_CELL); gz <= Math.floor((z + rxz) / OBJ_CELL); gz++) {
        for (let gx = Math.floor((x - rxz) / OBJ_CELL); gx <= Math.floor((x + rxz) / OBJ_CELL); gx++) {
          const key = gx * 65536 + gz;
          let list = this.objGrid.get(key);
          if (!list) this.objGrid.set(key, (list = []));
          list.push(k);
        }
      }
    }
  }

  /** Is there cave geometry at (x, z)? (being below the terrain there is fine: you are in the cave) */
  caveAround(x, z) {
    return (this.triGrid.get(Math.floor(x / TRI_CELL) * 65536 + Math.floor(z / TRI_CELL))?.length ?? 0) > 0;
  }

  /** Terrain height at (x, z) (bilinear), for a safety check. */
  groundAt(x, z) {
    const i = Math.floor(x);
    const j = Math.floor(z);
    const fx = x - i;
    const fz = z - j;
    const h = this.heightmap;
    const a = h.at(i, j) + (h.at(i + 1, j) - h.at(i, j)) * fx;
    const b = h.at(i, j + 1) + (h.at(i + 1, j + 1) - h.at(i, j + 1)) * fx;
    return a + (b - a) * fz;
  }

  /**
   * Everything touching the box: triangles (arrays of 3 points) and capsules ({ a, b, r }).
   * @returns {{ tris: number[][][], caps: { a: number[], b: number[], r: number }[] }}
   */
  query(x0, y0, z0, x1, y1, z1) {
    const tris = this.outTris;
    const caps = this.outCaps;
    tris.length = 0;
    caps.length = 0;
    const stamp = ++this.stamp;
    // terrain cells
    const h = this.heightmap;
    for (let j = Math.max(0, Math.floor(z0)); j <= Math.min(h.height - 2, Math.floor(z1)); j++) {
      for (let i = Math.max(0, Math.floor(x0)); i <= Math.min(h.width - 2, Math.floor(x1)); i++) {
        const a = h.at(i, j);
        const b = h.at(i + 1, j);
        const c = h.at(i + 1, j + 1);
        const d = h.at(i, j + 1);
        if (Math.max(a, b, c, d) < y0 || Math.min(a, b, c, d) > y1) continue;
        if (this.holes.length && this.isHole(i, j)) continue;
        tris.push([[i, a, j], [i, d, j + 1], [i + 1, c, j + 1]], [[i, a, j], [i + 1, c, j + 1], [i + 1, b, j]]);
      }
    }
    // cave triangles
    const seen = new Set();
    for (let gz = Math.floor(z0 / TRI_CELL); gz <= Math.floor(z1 / TRI_CELL); gz++) {
      for (let gx = Math.floor(x0 / TRI_CELL); gx <= Math.floor(x1 / TRI_CELL); gx++) {
        for (const k of this.triGrid.get(gx * 65536 + gz) ?? []) {
          if (seen.has(k)) continue;
          seen.add(k);
          const t = this.tris[k];
          if (Math.max(t[0][1], t[1][1], t[2][1]) < y0 || Math.min(t[0][1], t[1][1], t[2][1]) > y1) continue;
          tris.push(t);
        }
      }
    }
    // objects
    for (let gz = Math.floor(z0 / OBJ_CELL); gz <= Math.floor(z1 / OBJ_CELL); gz++) {
      for (let gx = Math.floor(x0 / OBJ_CELL); gx <= Math.floor(x1 / OBJ_CELL); gx++) {
        for (const k of this.objGrid.get(gx * 65536 + gz) ?? []) {
          const o = this.objects[k];
          if (o.stamp === stamp || o.y1 < y0 || o.y0 > y1) continue;
          o.stamp = stamp;
          const place = (p) => [o.x + (o.cos * p[0] - o.sin * p[2]) * o.s, o.y + p[1] * o.s, o.z + (o.sin * p[0] + o.cos * p[2]) * o.s];
          for (const sh of o.model.shapes) {
            if (sh.type === 'capsule') caps.push({ a: place(sh.a), b: place(sh.b), r: sh.r * o.s });
            else for (const t of sh.triangles) tris.push([place(t[0]), place(t[1]), place(t[2])]);
          }
        }
      }
    }
    return { tris, caps };
  }
}

/** Model shapes ready for queries: capsules as they are, hulls and meshes as lists of 3-point triangles. */
function prepareShapes(model) {
  const out = [];
  for (const s of model.collider?.shapes ?? []) {
    if (s.type === 'capsule') out.push(s);
    else if (s.type === 'hull') out.push({ type: 'tris', triangles: s.triangles.map((t) => t.map((i) => s.vertices[i])) });
    else if (s.type === 'mesh' && model.mesh) {
      const m = model.mesh;
      const f = new Float32Array(m.vertexData.buffer, m.vertexData.byteOffset, (m.vertexCount * m.vertexStride) / 4);
      const fpv = m.vertexStride / 4;
      const P = (v) => [f[v * fpv], f[v * fpv + 1], f[v * fpv + 2]];
      const triangles = [];
      for (let t = 0; t < m.indices.length; t += 3) triangles.push([P(m.indices[t]), P(m.indices[t + 1]), P(m.indices[t + 2])]);
      out.push({ type: 'tris', triangles });
    }
  }
  return out;
}
