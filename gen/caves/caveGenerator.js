// Caves of world.json -> one mesh for all caves + the terrain's hole mask (world editor, Build Geometry).
//
// Per cave:
//   1. cave graph -> shapes: a sphere per chamber, a tube per tunnel piece (between bend points)          (CPU)
//   2. on a 3D grid around the cave (2 m), "rock" = below the ground AND outside the cave, with the edge
//      where the two meet rounded over FILLET meters (gen/caves/shaders/caveField.wgsl)                    (GPU)
//   3. surface nets -> triangles of the rock surface = terrain + fillet + cave walls                        (CPU)
//   4. keep only the part that is not plain terrain: where the cave is closer than FILLET + BAND           (CPU)
//      (the band = a 60 cm strip of plain terrain kept around the opening, 2 cm under the terrain, + a 0.6 m
//      skirt hanging down from its outer edge)
//   5. hole mask: the same test at the ground on a 0.25 m grid, in 32 m tiles (only tiles near an opening) (GPU)
//
// Why no gaps: the terrain drops its pixels where the mask says "cave" (mask < 0); the cave mesh reaches 60 cm
// further (mask < BAND) and its outer strip lies on the terrain. A mesh vertex is kept if EITHER the 3D cave distance or
// the terrain's own 2D hole mask says "opening", so the mesh is there wherever the terrain drops pixels. Both use the same field, so the mesh always
// covers the hole. Vertices near the opening carry a "rim weight": the game moves them onto the terrain as it is
// drawn at its current detail level (engine/shaders/cave.wgsl), so the edge also fits far-away coarse terrain.
//
// Triangles are tagged with their part (chamber or tunnel) and grouped into 64-triangle clusters per part
// (packCaves), which the game culls one by one.

import shader from './shaders/caveField.wgsl?raw';
import { surfaceNets } from './surfaceNets.js';
import { Semantic } from '../../engine/io/mesh.js';

export const CAVE_GENERATOR = 'cave@28'; // 28: 2 m voxels + 2 m terrain cells (mobile: 4x fewer triangles); 27: ceilings only inward, 60 cm strip 2 cm under the terrain + skirt; 26: wall + ceiling noise, all sizes by radius; 25: ceiling noise (3 sizes, upper half only); 24: 1 m voxels (4x fewer triangles); 23: ground points moved onto the terrain along their normal (no flipped triangles); 22: mesh kept where the cave distance OR the terrain's hole mask says opening; 21: 30 cm band, exact triangle facing; 20: new caves: rock field with a fillet at the ground, mesh cut by the field, hole mask tiles

export const VOXEL = 2; // meters between grid corners (= the full-detail terrain's 2 m cells; 1 m was 4x the triangles, too many for phones)
const MAX_CORNERS = 12_000_000; // ~150 MB of field data; above this the voxel size grows
const SMOOTH_JOIN = 1.5; // meters over which tunnels blend into chambers
export const FILLET = 2; // meters over which the ground bends into a cave opening
export const BAND = 0.6; // meters of plain terrain kept around an opening (under the terrain's hole edge)
export const SKIRT = 0.6; // meters the skirt hangs down from the mesh's outer edge (under the terrain)
const DIP = 0.02; // meters the kept terrain strip sits under the terrain (the terrain wins where both are drawn)
const RIM_FADE = 1.5; // meters (of cave distance) over which the rim weight fades from 1 to 0 inside the opening
export const HOLE_TILE = 32; // meters per hole mask tile (= the smallest terrain square)
export const HOLE_SAMPLES = 129; // samples per tile side (0.25 m apart, the outer ones shared with the neighbor)
const HOLE_KEEP = BAND + 0.5; // keep a tile if the mask somewhere in it is below this (meters): the whole strip is in kept tiles
/** Byte offset of the baked light (rgba8) in each 24-byte cave vertex. */
export const CAVE_BAKED_OFFSET = 20;
export const CLUSTER_TRIANGLES = 64;

/**
 * Shapes of a cave: chamber spheres and tube pieces. Tunnel radius runs from the `from` chamber's radius to the
 * `to` chamber's, by length along the bend points.
 * @param {{ nodes: { id: string, p: number[], r: number }[], tunnels?: { from: string, to: string, via?: number[][] }[] }} cave
 * @returns {{ kind: number, part: number, a: number[], ra: number, b: number[], rb: number }[]}
 */
export function caveShapes(cave) {
  const shapes = [];
  const nodes = new Map(cave.nodes.map((n) => [n.id, n]));
  cave.nodes.forEach((n, i) => shapes.push({ kind: 0, part: i, a: n.p, ra: n.r, b: n.p, rb: n.r }));
  (cave.tunnels ?? []).forEach((t, k) => {
    const a = nodes.get(t.from);
    const b = nodes.get(t.to);
    if (!a || !b) return;
    const pts = [a.p, ...(t.via ?? []), b.p];
    const lens = [0];
    for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]));
    const total = lens[lens.length - 1] || 1;
    const r = (i) => a.r + ((b.r - a.r) * lens[i]) / total;
    for (let i = 0; i + 1 < pts.length; i++) shapes.push({ kind: 1, part: cave.nodes.length + k, a: pts[i], ra: r(i), b: pts[i + 1], rb: r(i + 1) });
  });
  return shapes;
}

/**
 * Cut every triangle where a per-vertex value s crosses 0: keep the part with s <= 0. A triangle with one corner
 * kept becomes one smaller triangle, with two a quad (2 triangles). New vertices interpolate everything; the
 * winding stays, so the pieces keep facing the same way.
 * @param {{ positions: number[] | Float32Array, normals: number[] | Float32Array, indices: ArrayLike<number> }} mesh
 * @param {ArrayLike<number>} s  per vertex
 * @param {{ floats?: number[][], ints?: number[][] }} [extra]  more per-vertex values to carry (floats interpolated,
 *   ints copied from the kept corner); arrays are extended in place
 */
export function clipMesh(mesh, s, extra = {}) {
  const pos = Array.from(mesh.positions);
  const nrm = Array.from(mesh.normals);
  const vcount = pos.length / 3;
  const sv = Array.from(s);
  const floats = extra.floats ?? [];
  const ints = extra.ints ?? [];
  const cache = new Map();
  const cut = (a, b) => {
    const key = a < b ? a * 4194304 + b : b * 4194304 + a;
    let v = cache.get(key);
    if (v !== undefined) return v;
    const t = sv[a] / (sv[a] - sv[b]);
    v = pos.length / 3;
    for (let k = 0; k < 3; k++) {
      pos.push(pos[a * 3 + k] + (pos[b * 3 + k] - pos[a * 3 + k]) * t);
      nrm.push(nrm[a * 3 + k] + (nrm[b * 3 + k] - nrm[a * 3 + k]) * t);
    }
    sv.push(0);
    for (const f of floats) f.push(f[a] + (f[b] - f[a]) * t);
    const keep = sv[a] <= 0 ? a : b;
    for (const n of ints) n.push(n[keep]);
    cache.set(key, v);
    return v;
  };
  const out = [];
  const idx = mesh.indices;
  for (let t = 0; t < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]];
    const keep = tri.map((v) => sv[v] <= 0);
    const n = (keep[0] ? 1 : 0) + (keep[1] ? 1 : 0) + (keep[2] ? 1 : 0);
    if (n === 3) out.push(tri[0], tri[1], tri[2]);
    if (n === 0 || n === 3) continue;
    const poly = [];
    for (let i = 0; i < 3; i++) {
      const a = tri[i];
      const b = tri[(i + 1) % 3];
      if (keep[i]) poly.push(a);
      if (keep[i] !== keep[(i + 1) % 3]) poly.push(cut(a, b));
    }
    for (let i = 1; i + 1 < poly.length; i++) out.push(poly[0], poly[i], poly[i + 1]);
  }
  void vcount;
  return { positions: pos, normals: nrm, indices: out };
}

/**
 * Move vertex v onto the full-detail terrain surface along its normal (bisection on the height above the terrain).
 * Along the normal, not straight down: on a cliff that is sideways, by centimeters; snapping straight down moved
 * points there by a meter and flipped small triangles over (back-face culling then dropped them: holes).
 * @param {number[]} pos
 * @param {number[]} nrm
 * @param {number} v
 * @param {import('../../engine/world/heightmap.js').Heightmap} heightmap
 */
export function projectOntoTerrain(pos, nrm, v, heightmap) {
  const x = pos[v * 3];
  const y = pos[v * 3 + 1];
  const z = pos[v * 3 + 2];
  const len = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1;
  const nx = nrm[v * 3] / len;
  const ny = nrm[v * 3 + 1] / len;
  const nz = nrm[v * 3 + 2] / len;
  const above = (t) => y + t * ny - heightmap.sampleTriangle(x + t * nx, z + t * nz);
  let a = -2;
  let b = 2;
  let fa = above(a);
  if (fa * above(b) > 0) return; // no crossing within 2 m: leave it
  for (let i = 0; i < 24; i++) {
    const m = (a + b) / 2;
    const fm = above(m);
    if (fm * fa > 0) (a = m), (fa = fm);
    else b = m;
  }
  const t = (a + b) / 2;
  pos[v * 3] = x + t * nx;
  pos[v * 3 + 2] = z + t * nz;
  pos[v * 3 + 1] = heightmap.sampleTriangle(pos[v * 3], pos[v * 3 + 2]);
}

/**
 * A skirt along the mesh's outer edge (its open edges = the rim of the kept terrain strip around each opening): a
 * band hanging SKIRT meters straight down, under the terrain, with triangles facing both ways. Where the terrain's
 * cut edge and the cave mesh don't meet exactly (steep ground, coarse terrain far away), a view ray slipping
 * between them hits the skirt instead of showing the sky. Skirt vertices have rim weight 1 (they follow the
 * terrain as drawn, like the strip).
 * @param {{ positions: number[], normals: number[], indices: number[] }} mesh  extended in place
 * @param {number[]} rim   per vertex, extended in place
 * @param {number[]} part  per vertex, extended in place
 */
export function addSkirt(mesh, rim, part) {
  const idx = mesh.indices;
  // directed edges: an edge whose reverse is missing is open (used by one triangle only)
  const key = (a, b) => a * 4194304 + b;
  const edges = new Set();
  for (let t = 0; t < idx.length; t += 3) {
    for (let k = 0; k < 3; k++) edges.add(key(idx[t + k], idx[t + ((k + 1) % 3)]));
  }
  const below = new Map(); // vertex -> its copy SKIRT lower
  const lower = (v) => {
    let w = below.get(v);
    if (w !== undefined) return w;
    w = mesh.positions.length / 3;
    mesh.positions.push(mesh.positions[v * 3], mesh.positions[v * 3 + 1] - SKIRT, mesh.positions[v * 3 + 2]);
    mesh.normals.push(mesh.normals[v * 3], mesh.normals[v * 3 + 1], mesh.normals[v * 3 + 2]);
    rim.push(1);
    part.push(part[v]);
    below.set(v, w);
    return w;
  };
  const n = idx.length;
  for (let t = 0; t < n; t += 3) {
    if (idx[t] === idx[t + 1] || idx[t + 1] === idx[t + 2]) continue;
    for (let k = 0; k < 3; k++) {
      const a = idx[t + k];
      const b = idx[t + ((k + 1) % 3)];
      if (edges.has(key(b, a))) continue; // shared with a neighbor: not the edge
      const a2 = lower(a);
      const b2 = lower(b);
      // both sides (the skirt is seen from inside the opening and from outside under the terrain's edge)
      idx.push(a, b2, b, a, a2, b2);
      idx.push(a, b, b2, a, b2, a2);
    }
  }
}

/** Trilinear sample of a grid (x fastest) at grid coordinates (gx, gy, gz). */
function trilinear(grid, dims, gx, gy, gz) {
  const [nx, ny, nz] = dims;
  const i = Math.min(nx - 2, Math.max(0, Math.floor(gx)));
  const j = Math.min(ny - 2, Math.max(0, Math.floor(gy)));
  const k = Math.min(nz - 2, Math.max(0, Math.floor(gz)));
  const fx = gx - i;
  const fy = gy - j;
  const fz = gz - k;
  const at = (a, b, c) => grid[a + nx * (b + ny * c)];
  const x00 = at(i, j, k) + (at(i + 1, j, k) - at(i, j, k)) * fx;
  const x10 = at(i, j + 1, k) + (at(i + 1, j + 1, k) - at(i, j + 1, k)) * fx;
  const x01 = at(i, j, k + 1) + (at(i + 1, j, k + 1) - at(i, j, k + 1)) * fx;
  const x11 = at(i, j + 1, k + 1) + (at(i + 1, j + 1, k + 1) - at(i, j + 1, k + 1)) * fx;
  const y0 = x00 + (x10 - x00) * fy;
  const y1 = x01 + (x11 - x01) * fy;
  return y0 + (y1 - y0) * fz;
}

/**
 * @typedef {object} CaveResult
 * @property {string} id
 * @property {number[]} positions
 * @property {number[]} normals
 * @property {number[]} rim     per vertex 0..1: how much the vertex follows the drawn terrain
 * @property {number[]} part    per vertex: chamber / tunnel number
 * @property {number[]} indices
 * @property {{ i: number, j: number, data: Float32Array }[]} holeTiles  mask values (meters, < 0 = hole)
 * @property {{ grid: string, voxel: number, triangles: number, ms: number }} stats
 */

export class CaveGenerator {
  /** @param {GPUDevice} device */
  constructor(device) {
    this.device = device;
    const module = device.createShaderModule({ label: 'cave field', code: shader });
    module.getCompilationInfo().then((info) => {
      for (const m of info.messages) console[m.type === 'error' ? 'error' : 'warn'](`caveField.wgsl ${m.lineNum}:${m.linePos} ${m.message}`);
    });
    this.fieldPipeline = device.createComputePipeline({ label: 'cave field', layout: 'auto', compute: { module, entryPoint: 'field' } });
    this.maskPipeline = device.createComputePipeline({ label: 'cave hole mask', layout: 'auto', compute: { module, entryPoint: 'mask' } });
  }

  /**
   * @param {any} cave  one entry of world.caves
   * @param {import('../../engine/world/heightmap.js').Heightmap} heightmap
   * @returns {Promise<CaveResult>}
   */
  async generate(cave, heightmap) {
    const t0 = performance.now();
    const shapes = caveShapes(cave);
    if (!shapes.length) throw new Error(`cave "${cave.id}" has no chambers`);
    const rough = cave.roughness ?? { amplitude: 0.8, scale: 3 };

    // grid bounds: every shape's box, plus room for the roughness, the fillet and some rock
    const margin = rough.amplitude + SMOOTH_JOIN + FILLET + BAND + 2;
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

    // hole mask tiles over the cave's x/z box; the ground patch covers them too
    const ti0 = Math.max(0, Math.floor(lo[0] / HOLE_TILE));
    const tj0 = Math.max(0, Math.floor(lo[2] / HOLE_TILE));
    const tiles = (heightmap.width - 1) / HOLE_TILE;
    const ti1 = Math.min(tiles - 1, Math.floor(hi[0] / HOLE_TILE));
    const tj1 = Math.min(tiles - 1, Math.floor(hi[2] / HOLE_TILE));
    const gx0 = ti0 * HOLE_TILE;
    const gz0 = tj0 * HOLE_TILE;
    // (from the first tile's corner to past both the last tile and the grid box)
    // (+ 3: the 2 m terrain cell around the last point must be inside)
    const gw = Math.max((ti1 + 1) * HOLE_TILE, Math.ceil(hi[0])) - gx0 + 3;
    const gh = Math.max((tj1 + 1) * HOLE_TILE, Math.ceil(hi[2])) - gz0 + 3;
    const groundData = new Float32Array(gw * gh);
    for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) groundData[j * gw + i] = heightmap.at(gx0 + i, gz0 + j);

    const tileList = [];
    for (let j = tj0; j <= tj1; j++) for (let i = ti0; i <= ti1; i++) tileList.push([i, j]);
    const per = HOLE_SAMPLES * HOLE_SAMPLES;
    const points = new Float32Array(tileList.length * per * 2);
    const step = HOLE_TILE / (HOLE_SAMPLES - 1);
    tileList.forEach(([ti, tj], t) => {
      for (let b = 0; b < HOLE_SAMPLES; b++) {
        for (let a = 0; a < HOLE_SAMPLES; a++) {
          const o = (t * per + b * HOLE_SAMPLES + a) * 2;
          points[o] = ti * HOLE_TILE + a * step;
          points[o + 1] = tj * HOLE_TILE + b * step;
        }
      }
    });
    const pointCount = points.length / 2;

    // GPU: field + mask
    const { device } = this;
    const shapeData = new Float32Array(shapes.length * 12);
    shapes.forEach((s, i) => shapeData.set([...s.a, s.ra, ...s.b, s.rb, s.kind, s.part, 0, 0], i * 12));
    const params = new ArrayBuffer(96);
    new Float32Array(params, 0, 4).set([...lo, voxel]);
    new Uint32Array(params, 16, 4).set([...dims, shapes.length]);
    new Float32Array(params, 32, 4).set([rough.amplitude, rough.scale, SMOOTH_JOIN, FILLET]);
    new Uint32Array(params, 48, 4).set([cave.seed >>> 0, pointCount, 0, 0]);
    new Float32Array(params, 64, 4).set([gx0, gz0, 0, 0]);
    new Uint32Array(params, 80, 4).set([gw, gh, 0, 0]);

    const S = GPUBufferUsage.STORAGE;
    const buffers = [];
    const make = (size, usage, data) => {
      const b = device.createBuffer({ label: 'cave generator', size: Math.max(16, size), usage });
      if (data) device.queue.writeBuffer(b, 0, data);
      buffers.push(b);
      return b;
    };
    const paramBuf = make(96, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, params);
    const shapeBuf = make(shapeData.byteLength, S | GPUBufferUsage.COPY_DST, shapeData);
    const groundBuf = make(groundData.byteLength, S | GPUBufferUsage.COPY_DST, groundData);
    const fieldBuf = make(count * 8, S | GPUBufferUsage.COPY_SRC);
    const partBuf = make(count * 4, S | GPUBufferUsage.COPY_SRC);
    const pointBuf = make(points.byteLength, S | GPUBufferUsage.COPY_DST, points);
    const maskBuf = make(pointCount * 4, S | GPUBufferUsage.COPY_SRC);
    const readField = make(count * 8, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    const readPart = make(count * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    const readMask = make(pointCount * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);

    const group = (pipeline, entries) =>
      device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: entries.map(([binding, buffer]) => ({ binding, resource: { buffer } })) });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.fieldPipeline);
    pass.setBindGroup(0, group(this.fieldPipeline, [[0, paramBuf], [1, shapeBuf], [2, groundBuf], [3, fieldBuf], [4, partBuf]]));
    pass.dispatchWorkgroups(Math.ceil(dims[0] / 4), Math.ceil(dims[1] / 4), Math.ceil(dims[2] / 4));
    pass.setPipeline(this.maskPipeline);
    pass.setBindGroup(0, group(this.maskPipeline, [[0, paramBuf], [1, shapeBuf], [2, groundBuf], [5, pointBuf], [6, maskBuf]]));
    const groups = Math.ceil(pointCount / 64);
    pass.dispatchWorkgroups(Math.min(groups, 65535), Math.ceil(groups / 65535));
    pass.end();
    encoder.copyBufferToBuffer(fieldBuf, 0, readField, 0, count * 8);
    encoder.copyBufferToBuffer(partBuf, 0, readPart, 0, count * 4);
    encoder.copyBufferToBuffer(maskBuf, 0, readMask, 0, pointCount * 4);
    device.queue.submit([encoder.finish()]);
    const read = async (b) => {
      await b.mapAsync(GPUMapMode.READ);
      const out = b.getMappedRange().slice(0);
      b.unmap();
      return out;
    };
    const both = new Float32Array(await read(readField));
    const parts = new Uint32Array(await read(readPart));
    const mask = new Float32Array(await read(readMask));
    for (const b of buffers) b.destroy();

    // CPU: surface of the rock
    const rock = new Float32Array(count);
    const caveD = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      rock[i] = both[i * 2];
      caveD[i] = both[i * 2 + 1];
    }
    const net = surfaceNets(rock, dims[0], dims[1], dims[2], lo, voxel);
    const vcount = net.positions.length / 3;
    // per vertex: c = cave distance - FILLET (< 0: the ground is bent / opened here), part = nearest corner's part
    const c = new Array(vcount);
    const part = new Array(vcount);
    for (let v = 0; v < vcount; v++) {
      const gx = (net.positions[v * 3] - lo[0]) / voxel;
      const gy = (net.positions[v * 3 + 1] - lo[1]) / voxel;
      const gz = (net.positions[v * 3 + 2] - lo[2]) / voxel;
      c[v] = trilinear(caveD, dims, gx, gy, gz) - FILLET;
      const i = Math.min(dims[0] - 1, Math.round(gx));
      const j = Math.min(dims[1] - 1, Math.round(gy));
      const k = Math.min(dims[2] - 1, Math.round(gz));
      part[v] = parts[i + dims[0] * (j + dims[1] * k)];
    }
    // the hole mask as the terrain sees it (bilinear between the 0.25 m samples), at any x, z
    const tileIndex = new Map(tileList.map(([i, j], t) => [`${i},${j}`, t]));
    const maskAt = (x, z) => {
      const ti = Math.floor(x / HOLE_TILE);
      const tj = Math.floor(z / HOLE_TILE);
      const t = tileIndex.get(`${ti},${tj}`);
      if (t === undefined) return Infinity;
      const lx = ((x - ti * HOLE_TILE) / HOLE_TILE) * (HOLE_SAMPLES - 1);
      const lz = ((z - tj * HOLE_TILE) / HOLE_TILE) * (HOLE_SAMPLES - 1);
      const a = Math.min(HOLE_SAMPLES - 2, Math.floor(lx));
      const b = Math.min(HOLE_SAMPLES - 2, Math.floor(lz));
      const fx = lx - a;
      const fz = lz - b;
      const o = t * per + b * HOLE_SAMPLES + a;
      const m0 = mask[o] + (mask[o + 1] - mask[o]) * fx;
      const m1 = mask[o + HOLE_SAMPLES] + (mask[o + HOLE_SAMPLES + 1] - mask[o + HOLE_SAMPLES]) * fx;
      return m0 + (m1 - m0) * fz;
    };
    // Keep the cave walls, the fillet and the band; drop the plain terrain. A vertex is kept when EITHER the cave
    // distance at the vertex OR the terrain's hole mask at its x, z says "opening (+ band)": the two can disagree a
    // little, and on steep ground a few cm in x, z are a big step in height. With both, the mesh is always there
    // where the terrain drops its pixels.
    const m2 = [];
    for (let v = 0; v < vcount; v++) m2.push(maskAt(net.positions[v * 3], net.positions[v * 3 + 2]));
    const s = c.map((x, v) => Math.min(x, m2[v]) - BAND);
    const cut = clipMesh(net, s, { floats: [c], ints: [part] });
    // the ground part (cave distance >= FILLET: plain terrain) lies exactly on the terrain (the full-detail mesh), and
    // follows the terrain as drawn (rim weight 1); inside the opening the rim weight fades out
    const rim = [];
    for (let v = 0; v < cut.positions.length / 3; v++) {
      if (c[v] >= 0) {
        projectOntoTerrain(cut.positions, cut.normals, v, heightmap);
        cut.positions[v * 3 + 1] -= DIP;
      }
      rim.push(c[v] >= 0 ? 1 : Math.max(0, 1 + c[v] / RIM_FADE));
    }
    addSkirt(cut, rim, part);

    // hole mask tiles that have (or nearly have) an opening
    const holeTiles = [];
    tileList.forEach(([i, j], t) => {
      const data = mask.slice(t * per, (t + 1) * per);
      let min = Infinity;
      for (const m of data) min = Math.min(min, m);
      if (min < HOLE_KEEP) holeTiles.push({ i, j, data });
    });

    return {
      id: cave.id,
      positions: cut.positions,
      normals: cut.normals,
      rim,
      part,
      indices: cut.indices,
      holeTiles,
      stats: { grid: dims.join('×'), voxel, triangles: cut.indices.length / 3, ms: Math.round(performance.now() - t0) },
    };
  }
}

/** Spread the lower 10 bits of v so there are two zero bits between them (3D Morton code). */
function spread(v) {
  v &= 1023;
  v = (v | (v << 16)) & 0x030000ff;
  v = (v | (v << 8)) & 0x0300f00f;
  v = (v | (v << 4)) & 0x030c30c3;
  v = (v | (v << 2)) & 0x09249249;
  return v;
}

/**
 * All caves -> one mesh in 64-triangle clusters. Per cave and part (chamber / tunnel) the triangles are sorted
 * along a Z-order curve, so each cluster is a compact patch; a part's last cluster is filled up with empty
 * (zero-size) triangles, so no cluster mixes two parts.
 *
 * Vertex (24 bytes): position float32x3, normal snorm8x4, layers uint8x4 (texture A, texture B, weight of B,
 * rim weight 0..255), baked light unorm8x4 (Build Lighting).
 * @param {CaveResult[]} caves
 * @param {Uint32Array} regions  per vertex of all caves in order: texture A, B, weight (gen/terrain regionsAt)
 * @returns {{ mesh: import('../../engine/io/mesh.js').MeshData, caves: { id: string, firstCluster: number, clusterCount: number, bounds: number[] }[] }}
 */
export function packCaves(caves, regions) {
  let vertexCount = 0;
  for (const c of caves) vertexCount += c.positions.length / 3;
  const stride = 24;
  const data = new ArrayBuffer(vertexCount * stride);
  const f = new Float32Array(data);
  const b = new Int8Array(data);
  const u8 = new Uint8Array(data);
  const words = new Uint32Array(data);
  const indices = [];
  const info = [];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  let base = 0;
  for (const cave of caves) {
    const n = cave.positions.length / 3;
    const clo = [Infinity, Infinity, Infinity];
    const chi = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < n; v++) {
      const o = base + v;
      for (let k = 0; k < 3; k++) {
        const p = cave.positions[v * 3 + k];
        f[o * 6 + k] = p;
        clo[k] = Math.min(clo[k], p);
        chi[k] = Math.max(chi[k], p);
      }
      const nx = cave.normals[v * 3];
      const ny = cave.normals[v * 3 + 1];
      const nz = cave.normals[v * 3 + 2];
      const len = Math.hypot(nx, ny, nz) || 1;
      b[o * stride + 12] = Math.round((nx / len) * 127);
      b[o * stride + 13] = Math.round((ny / len) * 127);
      b[o * stride + 14] = Math.round((nz / len) * 127);
      words[o * 6 + 4] = regions[o] & 0xffffff;
      u8[o * stride + 19] = Math.round(cave.rim[v] * 255);
      u8[o * stride + 23] = 255; // baked light: none until Build Lighting
    }
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], clo[k]);
      hi[k] = Math.max(hi[k], chi[k]);
    }
    // triangles by part, each part in Z order
    const byPart = new Map();
    const idx = cave.indices;
    const sx = 1023 / Math.max(chi[0] - clo[0], 1e-6);
    const sy = 1023 / Math.max(chi[1] - clo[1], 1e-6);
    const sz = 1023 / Math.max(chi[2] - clo[2], 1e-6);
    for (let t = 0; t < idx.length; t += 3) {
      const p = cave.part[idx[t]];
      let list = byPart.get(p);
      if (!list) byPart.set(p, (list = []));
      let cx = 0;
      let cy = 0;
      let cz = 0;
      for (let k = 0; k < 3; k++) {
        cx += cave.positions[idx[t + k] * 3];
        cy += cave.positions[idx[t + k] * 3 + 1];
        cz += cave.positions[idx[t + k] * 3 + 2];
      }
      const key = (spread(Math.round((cx / 3 - clo[0]) * sx)) | (spread(Math.round((cy / 3 - clo[1]) * sy)) << 1) | (spread(Math.round((cz / 3 - clo[2]) * sz)) << 2)) >>> 0;
      list.push({ t, key });
    }
    const firstCluster = indices.length / (CLUSTER_TRIANGLES * 3);
    for (const p of [...byPart.keys()].sort((x, y) => x - y)) {
      const list = byPart.get(p).sort((x, y) => x.key - y.key || x.t - y.t);
      for (const { t } of list) indices.push(base + idx[t], base + idx[t + 1], base + idx[t + 2]);
      const pad = (CLUSTER_TRIANGLES - (list.length % CLUSTER_TRIANGLES)) % CLUSTER_TRIANGLES;
      const v = base + idx[list[list.length - 1].t];
      for (let k = 0; k < pad; k++) indices.push(v, v, v); // empty triangles: nothing is drawn
    }
    const clusterCount = indices.length / (CLUSTER_TRIANGLES * 3) - firstCluster;
    info.push({ id: cave.id, firstCluster, clusterCount, bounds: [...clo, ...chi].map((x) => Math.round(x * 100) / 100) });
    base += n;
  }
  return {
    mesh: {
      vertexCount,
      vertexStride: stride,
      attributes: [
        { semantic: Semantic.position, format: /** @type {const} */ ('float32x3'), offset: 0 },
        { semantic: Semantic.normal, format: /** @type {const} */ ('snorm8x4'), offset: 12 },
        { semantic: Semantic.layers, format: /** @type {const} */ ('uint8x4'), offset: 16 },
        { semantic: Semantic.localLight, format: /** @type {const} */ ('unorm8x4'), offset: 20 },
      ],
      vertexData: new Uint8Array(data),
      indices: Uint32Array.from(indices),
      bounds: /** @type {[number, number, number, number, number, number]} */ ([...lo, ...hi]),
    },
    caves: info,
  };
}

/**
 * The hole tiles of all caves merged (a tile two caves share keeps the lower value) and encoded as bytes:
 * value = round(clamp(mask, -1, 1) * 127.5 + 127.5), so < 127.5 = hole.
 * @param {CaveResult[]} caves
 * @returns {{ tiles: number[][], data: Uint8Array }}
 */
export function packHoles(caves) {
  const merged = new Map();
  for (const c of caves) {
    for (const t of c.holeTiles) {
      const key = `${t.i},${t.j}`;
      const have = merged.get(key);
      if (!have) merged.set(key, { i: t.i, j: t.j, data: t.data.slice() });
      else for (let k = 0; k < t.data.length; k++) have.data[k] = Math.min(have.data[k], t.data[k]);
    }
  }
  const list = [...merged.values()].sort((a, b) => a.j - b.j || a.i - b.i);
  const per = HOLE_SAMPLES * HOLE_SAMPLES;
  const data = new Uint8Array(list.length * per);
  list.forEach((t, n) => {
    for (let k = 0; k < per; k++) data[n * per + k] = Math.round(Math.min(1, Math.max(-1, t.data[k])) * 127.5 + 127.5);
  });
  return { tiles: list.map((t) => [t.i, t.j]), data };
}
