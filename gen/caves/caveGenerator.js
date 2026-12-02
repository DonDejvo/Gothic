// One cave of world.json -> .mesh data.
//
//   1. cave graph -> list of shapes (chamber spheres, tunnel / entrance capsules)      (CPU, tiny)
//   2. density field on a 3D grid around the cave                                       (GPU compute)
//   3. surface nets -> triangles; drop triangles above the terrain surface              (CPU)
//   4. hole mask: terrain points where the cave is open to the sky                      (CPU)
//
// Floors: tunnels / entrance tubes have a floor sloping evenly between the chamber floors at their ends (see
// caveShapes), so the floor runs smoothly through chambers and tunnels.
//
// An entrance tube runs from its chamber's floor up to the ground at the entrance point. It is the
// only shape allowed to break through the ground, wherever it meets the surface: a vertical shaft
// makes a round hole, a horizontal tunnel into a hillside an elongated mouth on the slope. The
// hole mask is read back from the field itself, so the terrain hole always matches the mouth.

import shader from './shaders/caveField.wgsl?raw';
import { surfaceNets } from './surfaceNets.js';
import { Semantic } from '../../engine/io/mesh.js';
import { bakeVertices } from '../lights/bake.js';

/** Byte offset of the baked light (rgba8) in each 24-byte cave vertex. */
export const CAVE_BAKED_OFFSET = 20;

export const CAVE_GENERATOR = 'cave@13'; // 13: capped 0.3 m below the ground outside entrance tubes (no ragged pieces at mouths); 12: tube floors slope from chamber floor to chamber floor, only the largest connected piece kept (no loose pieces at mouths); 11: entrance tube bottom meets the ground (no lip); 10: tunnels between flat-floored chambers run along the floors; 9: flat floors in tunnels / entrances between flat-floored chambers, hole mask over the whole height a terrain cell spans (steep faces); // 8: baked static lights per vertex; // 7: per-vertex region textures (underground types); // 4: only entrances break the ground, hole mask from the field; 5: exact cut at the ground; 6: caves.json layers = slope rule

export const VOXEL = 0.5; // meters between grid corners
const MAX_CORNERS = 12_000_000; // ~48 MB of floats; above this the voxel size grows
const SMOOTH_JOIN = 1.5; // meters over which tunnels blend into chambers

/**
 * The shapes the density field is made of.
 * @param {any} cave
 * @param {(x: number, z: number) => number} groundAt
 */
export function caveShapes(cave, groundAt) {
  const shapes = [];
  const nodes = new Map(cave.nodes.map((n) => [n.id, n]));
  // floor 0 = round bottom, 1 = cut flat at 40 % of the radius below the center
  const floorOf = (n) => n.p[1] - n.r * (1 - 0.6 * (n.floor ?? 0));
  for (const n of cave.nodes) shapes.push({ kind: 0, a: n.p, ra: n.r, b: n.p, rb: n.r, floorY: floorOf(n), floorB: 0 });
  // Tubes (tunnels, entrances): the floor slopes evenly from the floor at one end to the floor at the other (a
  // chamber's floor = its flat cut, or its lowest point; a via point = an axis point). The tube's axis runs
  // FLOOR_UP x radius above that floor and the floor cuts its round bottom flat (walkable width ~1.4 x radius), so
  // chambers and tunnels meet at the same floor height: no steps up into a tunnel, no trench below a chamber.
  const FLOOR_UP = 0.7;
  const tube = (kind, pts, floors, ra, rb) => {
    const last = pts.length - 1;
    for (let i = 0; i < last; i++) {
      const ta = ra + ((rb - ra) * i) / last;
      const tb = ra + ((rb - ra) * (i + 1)) / last;
      const axis = (p, f, r) => [p[0], f + FLOOR_UP * r, p[2]];
      shapes.push({ kind, a: axis(pts[i], floors[i], ta), ra: ta, b: axis(pts[i + 1], floors[i + 1], tb), rb: tb, floorY: floors[i], floorB: floors[i + 1] });
    }
  };
  for (const t of cave.tunnels ?? []) {
    const a = nodes.get(t.from);
    const b = nodes.get(t.to);
    if (!a || !b) continue;
    const via = t.via ?? [];
    tube(1, [a.p, ...via, b.p], [floorOf(a), ...via.map((v) => v[1] - FLOOR_UP * t.r), floorOf(b)], t.r, t.r);
  }
  for (const e of cave.entrances ?? []) {
    const n = nodes.get(e.node);
    if (!n) continue;
    // from the chamber's floor up to the ground at the entrance point: the floor meets the ground there, no lip
    // (a vertical shaft: the sloped floor stays below the tube, it is just a round shaft)
    const ground = groundAt(e.at[0], e.at[1]);
    tube(2, [n.p, [e.at[0], ground, e.at[1]]], [floorOf(n), ground], Math.min(e.r, n.r), e.r);
  }
  return shapes;
}

export class CaveGenerator {
  /** @param {GPUDevice} device */
  constructor(device) {
    this.device = device;
    const module = device.createShaderModule({ label: 'cave field', code: shader });
    module.getCompilationInfo().then((info) => {
      for (const m of info.messages) console[m.type === 'error' ? 'error' : 'warn'](`caveField.wgsl ${m.lineNum}:${m.linePos} ${m.message}`);
    });
    this.pipeline = device.createComputePipeline({ label: 'cave field', layout: 'auto', compute: { module, entryPoint: 'main' } });
  }

  /**
   * @param {any} cave  one entry of world.caves
   * @param {(x: number, z: number) => number} groundAt  terrain height (for the entrance and the clipping)
   * @param {(xz: Float32Array) => Promise<Uint32Array>} regionsAt  terrain textures at points (TerrainGenerator.regionsAt)
   * @param {import('../lights/bake.js').StaticLight[]} [lights]  static lights to bake into the vertices
   */
  async generate(cave, groundAt, regionsAt, lights = []) {
    const t0 = performance.now();
    const shapes = caveShapes(cave, groundAt);
    if (!shapes.length) throw new Error(`cave "${cave.id}" has no chambers`);
    const rough = cave.roughness ?? { amplitude: 0.8, scale: 3 };

    // grid bounds: every shape's box, plus room for the roughness and a margin of rock
    const margin = rough.amplitude + SMOOTH_JOIN + 2;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const s of shapes) {
      for (const [p, r] of [[s.a, s.ra], [s.b, s.rb]]) {
        for (let k = 0; k < 3; k++) {
          lo[k] = Math.min(lo[k], p[k] - r - margin);
          hi[k] = Math.max(hi[k], p[k] + r + margin);
        }
      }
    }
    let voxel = VOXEL;
    let dims;
    for (;;) {
      dims = lo.map((l, k) => Math.ceil((hi[k] - l) / voxel) + 1);
      if (dims[0] * dims[1] * dims[2] <= MAX_CORNERS) break;
      voxel *= 1.25;
    }
    const count = dims[0] * dims[1] * dims[2];

    // GPU: density field
    const { device } = this;
    const shapeData = new Float32Array(shapes.length * 12);
    shapes.forEach((s, i) => shapeData.set([...s.a, s.ra, ...s.b, s.rb, s.kind, s.floorY, s.floorB, 0], i * 12));
    // terrain heights under the grid, 1 m apart (the shader interpolates between them)
    const gx0 = Math.floor(lo[0]) - 1;
    const gz0 = Math.floor(lo[2]) - 1;
    const gw = Math.ceil(hi[0]) + 2 - gx0;
    const gh = Math.ceil(hi[2]) + 2 - gz0;
    const groundData = new Float32Array(gw * gh);
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) groundData[j * gw + i] = groundAt(gx0 + i, gz0 + j);
    const params = new ArrayBuffer(96);
    new Float32Array(params, 0, 4).set([...lo, voxel]);
    new Uint32Array(params, 16, 4).set([...dims, shapes.length]);
    new Float32Array(params, 32, 4).set([rough.amplitude, rough.scale, SMOOTH_JOIN, 0]);
    new Uint32Array(params, 48, 4).set([cave.seed >>> 0, 0, 0, 0]);
    new Float32Array(params, 64, 4).set([gx0, gz0, 0, 0]);
    new Uint32Array(params, 80, 4).set([gw, gh, 0, 0]);

    const storage = (data) => {
      const b = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(b, 0, data);
      return b;
    };
    const paramBuf = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(paramBuf, 0, params);
    const shapeBuf = storage(shapeData);
    const groundBuf = storage(groundData);
    const fieldBuf = device.createBuffer({ size: count * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readBuf = device.createBuffer({ size: count * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(
      0,
      device.createBindGroup({
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: paramBuf } },
          { binding: 1, resource: { buffer: shapeBuf } },
          { binding: 2, resource: { buffer: fieldBuf } },
          { binding: 3, resource: { buffer: groundBuf } },
        ],
      }),
    );
    pass.dispatchWorkgroups(Math.ceil(dims[0] / 4), Math.ceil(dims[1] / 4), Math.ceil(dims[2] / 4));
    pass.end();
    encoder.copyBufferToBuffer(fieldBuf, 0, readBuf, 0, count * 4);
    device.queue.submit([encoder.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const field = new Float32Array(readBuf.getMappedRange().slice(0));
    readBuf.unmap();
    for (const b of [paramBuf, shapeBuf, groundBuf, fieldBuf, readBuf]) b.destroy();
    const tField = performance.now();

    // CPU: surface nets, then drop the part of the entrance tubes above the ground (they may break
    // through the surface, so their walls would stick up out of the hole)
    const net = surfaceNets(field, dims[0], dims[1], dims[2], lo, voxel);
    const clipped = largestPiece(clipAtGround(net, groundAt));
    const mesh = packMesh(clipped.positions, clipped.normals, clipped.indices);
    await addRegionLayers(mesh, regionsAt);
    bakeVertices(mesh, lights, CAVE_BAKED_OFFSET);
    const holes = holeMask(field, dims, lo, voxel, groundAt);
    return {
      mesh,
      holes,
      stats: {
        grid: dims.join('×'),
        voxel,
        vertices: mesh.vertexCount,
        triangles: mesh.indices.length / 3,
        fieldMs: Math.round(tField - t0),
        meshMs: Math.round(performance.now() - tField),
      },
    };
  }
}

/**
 * Keep only the largest connected piece of the mesh (triangles sharing vertices). Cutting at the ground leaves small
 * loose pieces near a mouth (bits of ceiling under a bump of the ground): from outside the terrain hides them, from
 * inside the cave they hang in the air.
 */
function largestPiece(m) {
  const vcount = m.positions.length / 3;
  const parent = Int32Array.from({ length: vcount }, (_, i) => i);
  const root = (v) => {
    while (parent[v] !== v) v = parent[v] = parent[parent[v]];
    return v;
  };
  const idx = m.indices;
  for (let t = 0; t < idx.length; t += 3) {
    const a = root(idx[t]);
    parent[root(idx[t + 1])] = a;
    parent[root(idx[t + 2])] = root(a);
  }
  const count = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    const r = root(idx[t]);
    count.set(r, (count.get(r) ?? 0) + 1);
  }
  let best = -1;
  let bestN = 0;
  for (const [r, n] of count) if (n > bestN) [best, bestN] = [r, n];
  // only the kept triangles and their vertices
  const remap = new Int32Array(vcount).fill(-1);
  const pos = [];
  const nrm = [];
  const out = [];
  for (let t = 0; t < idx.length; t += 3) {
    if (root(idx[t]) !== best) continue;
    for (let k = 0; k < 3; k++) {
      const v = idx[t + k];
      if (remap[v] < 0) {
        remap[v] = pos.length / 3;
        pos.push(m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]);
        nrm.push(m.normals[v * 3], m.normals[v * 3 + 1], m.normals[v * 3 + 2]);
      }
      out.push(remap[v]);
    }
  }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nrm), indices: out };
}

/**
 * Cut every triangle at the ground: keep the part below the surface, drop the part above.
 * s = height above the ground at each vertex; where s changes sign along an edge, a new vertex is
 * put at the crossing (linear interpolation, s = 0). A triangle with one vertex below becomes one
 * smaller triangle, with two below a quad = 2 triangles. Over one small triangle the ground is
 * nearly flat, so the cut lies on the terrain surface (which covers it, outside the hole).
 */
function clipAtGround(net, groundAt) {
  const pos = Array.from(net.positions);
  const nrm = Array.from(net.normals);
  const vcount = pos.length / 3;
  const s = new Float32Array(vcount);
  for (let v = 0; v < vcount; v++) s[v] = pos[v * 3 + 1] - groundAt(pos[v * 3], pos[v * 3 + 2]);
  const sOf = (v) => (v < vcount ? s[v] : 0);
  const cache = new Map(); // edge -> new vertex, so neighbouring triangles share it
  const cut = (a, b) => {
    const key = a < b ? a * 4194304 + b : b * 4194304 + a;
    let v = cache.get(key);
    if (v !== undefined) return v;
    const t = sOf(a) / (sOf(a) - sOf(b));
    v = pos.length / 3;
    for (let k = 0; k < 3; k++) {
      pos.push(pos[a * 3 + k] + (pos[b * 3 + k] - pos[a * 3 + k]) * t);
      nrm.push(nrm[a * 3 + k] + (nrm[b * 3 + k] - nrm[a * 3 + k]) * t);
    }
    cache.set(key, v);
    return v;
  };
  const out = [];
  const idx = net.indices;
  for (let t = 0; t < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]];
    const below = tri.map((v) => s[v] <= 0);
    const n = below.filter(Boolean).length;
    if (n === 3) out.push(...tri);
    if (n === 0 || n === 3) continue;
    // walk the triangle's corners in order, keeping the corners below and adding edge crossings
    // (keeps the winding, so the pieces still face the air)
    const poly = [];
    for (let i = 0; i < 3; i++) {
      const a = tri[i];
      const b = tri[(i + 1) % 3];
      if (below[i]) poly.push(a);
      if (below[i] !== below[(i + 1) % 3]) poly.push(cut(a, b));
    }
    for (let i = 1; i + 1 < poly.length; i++) out.push(poly[0], poly[i], poly[i + 1]);
  }
  return { positions: Float32Array.from(pos), normals: Float32Array.from(nrm), indices: out };
}

/**
 * Terrain points (1 m grid) where the cave is open to the sky: the field is air just below the
 * surface. Shrunk by one point on every side, so the terrain overlaps the cut rim of the walls.
 * @returns {{ x0: number, z0: number, w: number, h: number, data: Uint8Array } | null}  255 = hole
 */
function holeMask(field, dims, lo, voxel, groundAt) {
  const [nx, ny, nz] = dims;
  const sample = (x, y, z) => {
    // trilinear interpolation of the density grid at a world position (outside the grid = rock)
    const fx = (x - lo[0]) / voxel;
    const fy = (y - lo[1]) / voxel;
    const fz = (z - lo[2]) / voxel;
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const k = Math.floor(fz);
    if (i < 0 || j < 0 || k < 0 || i >= nx - 1 || j >= ny - 1 || k >= nz - 1) return 1;
    const tx = fx - i;
    const ty = fy - j;
    const tz = fz - k;
    const at = (a, b, c) => field[a + nx * (b + ny * c)];
    const lerp = (a, b, t) => a + (b - a) * t;
    const x00 = lerp(at(i, j, k), at(i + 1, j, k), tx);
    const x10 = lerp(at(i, j + 1, k), at(i + 1, j + 1, k), tx);
    const x01 = lerp(at(i, j, k + 1), at(i + 1, j, k + 1), tx);
    const x11 = lerp(at(i, j + 1, k + 1), at(i + 1, j + 1, k + 1), tx);
    return lerp(lerp(x00, x10, ty), lerp(x01, x11, ty), tz);
  };
  const x0 = Math.floor(lo[0]);
  const z0 = Math.floor(lo[2]);
  const w = Math.ceil(lo[0] + (nx - 1) * voxel) - x0 + 1;
  const h = Math.ceil(lo[2] + (nz - 1) * voxel) - z0 + 1;
  const open = new Uint8Array(w * h);
  let any = false;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = x0 + i;
      const z = z0 + j;
      // The terrain triangles around this point span the heights between it and its neighbours (on a steep face
      // several meters): open if the cave reaches the surface anywhere in that range (half way to each
      // neighbour), not only at the point itself. Otherwise a mouth in a steep face stays covered except for
      // a thin strip, and single points left standing inside a mouth become floating terrain pieces.
      const g = groundAt(x, z);
      let lo = g;
      let hi = g;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const gn = groundAt(x + dx, z + dz);
        lo = Math.min(lo, (g + gn) / 2);
        hi = Math.max(hi, (g + gn) / 2);
      }
      for (let y = lo - 0.25; y <= hi - 0.25 + 1e-3; y += 0.5) {
        if (sample(x, y, z) < 0) {
          open[j * w + i] = 1;
          any = true;
          break;
        }
      }
    }
  }
  if (!any) return null;
  const data = new Uint8Array(w * h);
  for (let j = 1; j < h - 1; j++) {
    for (let i = 1; i < w - 1; i++) {
      const o = j * w + i;
      if (open[o] && open[o - 1] && open[o + 1] && open[o - w] && open[o + w]) data[o] = 255;
    }
  }
  return { x0, z0, w, h, data };
}

/**
 * Per vertex: which terrain textures the cave uses there (the region above it, from the terrain
 * generator: areas only, `underground` textures, e.g. grass -> dirt). Written into the layers
 * attribute (bytes 16..19 of each vertex).
 * @param {import('../../engine/io/mesh.js').MeshData} mesh
 * @param {(xz: Float32Array) => Promise<Uint32Array>} regionsAt
 */
async function addRegionLayers(mesh, regionsAt) {
  const n = mesh.vertexCount;
  const f = new Float32Array(mesh.vertexData.buffer, mesh.vertexData.byteOffset, n * 6);
  const xz = new Float32Array(n * 2);
  for (let v = 0; v < n; v++) {
    xz[v * 2] = f[v * 6];
    xz[v * 2 + 1] = f[v * 6 + 2];
  }
  const regions = await regionsAt(xz);
  const words = new Uint32Array(mesh.vertexData.buffer, mesh.vertexData.byteOffset, n * 6);
  for (let v = 0; v < n; v++) words[v * 6 + 4] = regions[v]; // little-endian: bytes A, B, weight, 0
}

/**
 * Keep only used vertices; interleave position (3 floats) + normal (4 signed bytes) + texture layers
 * (4 bytes, see addRegionLayers) + baked light (4 bytes, see bakeVertices) = 24 bytes per vertex.
 * @returns {import('../../engine/io/mesh.js').MeshData}
 */
function packMesh(positions, normals, indices) {
  const remap = new Int32Array(positions.length / 3).fill(-1);
  let n = 0;
  for (const v of indices) if (remap[v] < 0) remap[v] = n++;
  const stride = 24;
  const data = new ArrayBuffer(n * stride);
  const f = new Float32Array(data);
  const b = new Int8Array(data);
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < remap.length; v++) {
    const o = remap[v];
    if (o < 0) continue;
    for (let k = 0; k < 3; k++) {
      const p = positions[v * 3 + k];
      f[o * 6 + k] = p;
      lo[k] = Math.min(lo[k], p);
      hi[k] = Math.max(hi[k], p);
      b[o * stride + 12 + k] = Math.round(normals[v * 3 + k] * 127);
    }
  }
  const out = n > 65535 ? new Uint32Array(indices.length) : new Uint16Array(indices.length);
  indices.forEach((v, i) => (out[i] = remap[v]));
  return {
    vertexCount: n,
    vertexStride: stride,
    attributes: [
      { semantic: Semantic.position, format: /** @type {const} */ ('float32x3'), offset: 0 },
      { semantic: Semantic.normal, format: /** @type {const} */ ('snorm8x4'), offset: 12 },
      { semantic: Semantic.layers, format: /** @type {const} */ ('uint8x4'), offset: 16 }, // filled by addRegionLayers
      { semantic: Semantic.localLight, format: /** @type {const} */ ('unorm8x4'), offset: 20 }, // filled by bakeVertices
    ],
    vertexData: new Uint8Array(data),
    indices: out,
    bounds: /** @type {[number, number, number, number, number, number]} */ ([...lo, ...hi]),
  };
}
