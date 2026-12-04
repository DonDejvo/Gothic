// Builds object meshes (trees, rocks, plants) in the object vertex layout (engine/render/objectPass.js):
//
//   offset  0  position  float32x3   model space, origin = bottom center, y up
//   offset 12  normal    snorm8x4
//   offset 16  uv        float32x2   texture coordinates (cards: v = 0 top of the image, 1 bottom)
//   offset 24  extra     uint8x4     x = texture layer (index into models/textures.json)
//                                    y = wind weight 0..255 (how far this vertex sways)
//                                    z = ambient occlusion 0..255 (255 = open sky)
//                                    w = flags: 1 = alpha-tested card, 2 = triplanar (rocks: uv unused),
//                                        4 = spins (windmill sails: around the model's spin axis)
//   = 28 bytes per vertex.

import { Semantic } from '../../engine/io/mesh.js';

export const OBJECT_STRIDE = 28;
export const FLAG_CARD = 1;
export const FLAG_TRIPLANAR = 2;
export const FLAG_SPIN = 4; // turns around the model's spin axis in the game (windmill sails, object.wgsl)

export class MeshBuilder {
  constructor() {
    /** @type {number[]} */ this.positions = [];
    /** @type {number[]} */ this.normals = [];
    /** @type {number[]} */ this.uvs = [];
    /** @type {number[]} */ this.extras = [];
    /** @type {number[]} */ this.indices = [];
  }

  get vertexCount() {
    return this.positions.length / 3;
  }

  get triangleCount() {
    return this.indices.length / 3;
  }

  /**
   * @param {number[]} p  position
   * @param {number[]} n  unit normal
   * @param {number[]} uv
   * @param {{ layer: number, wind?: number, ao?: number, flags?: number }} m  wind and ao in 0..1
   */
  vertex(p, n, uv, m) {
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    this.uvs.push(uv[0], uv[1]);
    this.extras.push(m.layer, Math.round(255 * clamp01(m.wind ?? 0)), Math.round(255 * clamp01(m.ao ?? 1)), m.flags ?? 0);
    return this.vertexCount - 1;
  }

  triangle(a, b, c) {
    this.indices.push(a, b, c);
  }

  /** Smooth normals from the triangles (for rocks: each vertex = average of its triangles). */
  recomputeNormals() {
    const n = new Float64Array(this.positions.length);
    const P = this.positions;
    for (let t = 0; t < this.indices.length; t += 3) {
      const [a, b, c] = [this.indices[t], this.indices[t + 1], this.indices[t + 2]];
      const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
      const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const v of [a, b, c]) {
        n[v * 3] += nx;
        n[v * 3 + 1] += ny;
        n[v * 3 + 2] += nz;
      }
    }
    for (let v = 0; v < this.vertexCount; v++) {
      const l = Math.hypot(n[v * 3], n[v * 3 + 1], n[v * 3 + 2]) || 1;
      for (let k = 0; k < 3; k++) this.normals[v * 3 + k] = n[v * 3 + k] / l;
    }
  }

  /** @returns {import('../../engine/io/mesh.js').MeshData} */
  build() {
    const count = this.vertexCount;
    const data = new ArrayBuffer(count * OBJECT_STRIDE);
    const f = new Float32Array(data);
    const s = new Int8Array(data);
    const u = new Uint8Array(data);
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < count; v++) {
      const o = v * OBJECT_STRIDE;
      for (let k = 0; k < 3; k++) {
        const p = this.positions[v * 3 + k];
        f[o / 4 + k] = p;
        lo[k] = Math.min(lo[k], p);
        hi[k] = Math.max(hi[k], p);
        s[o + 12 + k] = Math.round(Math.max(-1, Math.min(1, this.normals[v * 3 + k])) * 127);
      }
      f[o / 4 + 4] = this.uvs[v * 2];
      f[o / 4 + 5] = this.uvs[v * 2 + 1];
      for (let k = 0; k < 4; k++) u[o + 24 + k] = this.extras[v * 4 + k];
    }
    if (!count) lo.fill(0), hi.fill(0);
    const indices = count > 65535 ? Uint32Array.from(this.indices) : Uint16Array.from(this.indices);
    return {
      vertexCount: count,
      vertexStride: OBJECT_STRIDE,
      attributes: [
        { semantic: Semantic.position, format: 'float32x3', offset: 0 },
        { semantic: Semantic.normal, format: 'snorm8x4', offset: 12 },
        { semantic: Semantic.uv, format: 'float32x2', offset: 16 },
        { semantic: Semantic.objectExtra, format: 'uint8x4', offset: 24 },
      ],
      vertexData: new Uint8Array(data),
      indices,
      bounds: /** @type {[number, number, number, number, number, number]} */ ([...lo, ...hi]),
    };
  }
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

// ---------------------------------------------------------------- shared shapes

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const vec = { sub, add, scale, dot, cross, norm };

/**
 * A tube along a path (trunk, branch, root, log): rings of `sides` vertices, radius per point.
 * Frames are carried along the path (parallel transport) so the tube doesn't twist.
 * uv: u around (0..aroundRepeat), v = distance along / tileMeters (+ v0).
 * @param {MeshBuilder} b
 * @param {number[][]} path  points
 * @param {number[]} radii   radius per point
 * @param {number} sides
 * @param {{ layer: number, tileMeters: number, aroundRepeat: number, wind: (t: number) => number, ao: (p: number[]) => number, v0?: number, capEnd?: boolean }} m
 */
export function tube(b, path, radii, sides, m) {
  const n = path.length;
  const tangents = path.map((p, i) => norm(sub(path[Math.min(i + 1, n - 1)], path[Math.max(i - 1, 0)])));
  // first frame: any vector not parallel to the tangent
  let ref = Math.abs(tangents[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let normal = norm(cross(cross(tangents[0], ref), tangents[0]));
  const start = b.vertexCount;
  let v = m.v0 ?? 0;
  let total = 0;
  for (let i = 1; i < n; i++) total += Math.hypot(...sub(path[i], path[i - 1]));
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      v += Math.hypot(...sub(path[i], path[i - 1])) / m.tileMeters;
      // transport the frame: remove the part of the old normal along the new tangent
      normal = norm(sub(normal, scale(tangents[i], dot(normal, tangents[i]))));
    }
    const binormal = cross(tangents[i], normal);
    const t = n > 1 ? i / (n - 1) : 0;
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      const dir = add(scale(normal, Math.cos(a)), scale(binormal, Math.sin(a)));
      const p = add(path[i], scale(dir, radii[i]));
      b.vertex(p, dir, [(k / sides) * m.aroundRepeat, v], { layer: m.layer, wind: m.wind(t), ao: m.ao(p) });
    }
  }
  for (let i = 0; i + 1 < n; i++) {
    for (let k = 0; k < sides; k++) {
      const a0 = start + i * (sides + 1) + k;
      const b0 = a0 + sides + 1;
      // counter-clockwise seen from outside
      b.triangle(a0, a0 + 1, b0);
      b.triangle(b0, a0 + 1, b0 + 1);
    }
  }
  return { length: total, endV: v };
}

/**
 * A double-sided rectangular card: bottom middle at `base`, extending `size` along `up`, facing `facing`.
 * Both sides get the same (bent) normal from `normalFor`, so the crown is lit like one soft volume.
 * @param {MeshBuilder} b
 */
export function card(b, base, up, facing, width, height, m) {
  const side = norm(cross(up, facing));
  const hw = width / 2;
  const corners = [
    add(base, scale(side, -hw)),
    add(base, scale(side, hw)),
    add(add(base, scale(side, hw)), scale(up, height)),
    add(add(base, scale(side, -hw)), scale(up, height)),
  ];
  const uvs = [[0, 1], [1, 1], [1, 0], [0, 0]];
  for (const flip of [false, true]) {
    const ids = corners.map((p, i) =>
      b.vertex(p, m.normalFor(p, flip ? scale(facing, -1) : facing), uvs[i], { layer: m.layer, wind: m.wind(p, i >= 2), ao: m.ao(p), flags: FLAG_CARD }),
    );
    // front: counter-clockwise seen from `facing`
    const f = dot(cross(sub(corners[1], corners[0]), sub(corners[2], corners[0])), facing) > 0;
    if (f !== flip) {
      b.triangle(ids[0], ids[1], ids[2]);
      b.triangle(ids[0], ids[2], ids[3]);
    } else {
      b.triangle(ids[0], ids[2], ids[1]);
      b.triangle(ids[0], ids[3], ids[2]);
    }
  }
}
