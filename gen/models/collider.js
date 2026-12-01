// Model colliders (for engine/physics): made with the mesh in the model lab, exported in models/models.json.
// Shapes in model space at scale 1 (the game moves / turns / scales them with each placed object):
//   { type: 'capsule', a: [x,y,z], b: [x,y,z], r }       a segment with a radius (trunks, logs, stems)
//   { type: 'hull', vertices: [[x,y,z],...], triangles: [[i,j,k],...] }   convex (rocks, mushroom caps, boxes)
//   { type: 'mesh' }                                       the model's own triangles (exact, more expensive)
//
// Recipe `collider` (model lab, per model): { type: 'auto' (default) | 'none' | 'capsule' | 'box' | 'hull' | 'mesh',
//   radius, height (capsule: upright at the origin), fit (box: the mesh bounds x fit) }.
// Auto: the generator's hint (tree trunk, stump, log, big mushroom: gen/models/*.js colliderHint), rocks = hull of
// the mesh, everything else (plants, small mushrooms, roots, grass) = none: the player walks through it.

import { convexHull } from './hull.js';

export const COLLIDER_TYPES = ['auto', 'none', 'capsule', 'box', 'hull', 'mesh'];
export const COLLIDER_VERSION = 1;

const r3 = (v) => Math.round(v * 1000) / 1000;
const roundShape = (s) => {
  if (s.type === 'capsule') return { type: 'capsule', a: s.a.map(r3), b: s.b.map(r3), r: r3(s.r) };
  if (s.type === 'hull') return { type: 'hull', vertices: s.vertices.map((p) => p.map(r3)), triangles: s.triangles };
  return s;
};

/**
 * The collider as line segments (model space) for a wireframe: [x0, y0, z0, x1, y1, z1, ...].
 * Capsules: 3 rings + 4 lines along the sides; hulls: their edges.
 * @param {{ shapes: any[] }} collider
 */
export function colliderLines(collider) {
  const out = [];
  const line = (a, b) => out.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  for (const s of collider.shapes) {
    if (s.type === 'capsule') {
      const ax = [s.b[0] - s.a[0], s.b[1] - s.a[1], s.b[2] - s.a[2]];
      const len = Math.hypot(...ax) || 1;
      const d = ax.map((v) => v / len);
      const ref = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      let u = [d[1] * ref[2] - d[2] * ref[1], d[2] * ref[0] - d[0] * ref[2], d[0] * ref[1] - d[1] * ref[0]];
      const ul = Math.hypot(...u);
      u = u.map((v) => v / ul);
      const w = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
      const ring = (c, r) => {
        for (let k = 0; k < 16; k++) {
          const p = (a) => [0, 1, 2].map((i) => c[i] + (u[i] * Math.cos(a) + w[i] * Math.sin(a)) * r);
          line(p((k / 16) * Math.PI * 2), p(((k + 1) / 16) * Math.PI * 2));
        }
      };
      const mid = [0, 1, 2].map((i) => (s.a[i] + s.b[i]) / 2);
      ring(s.a, s.r);
      ring(s.b, s.r);
      ring(mid, s.r);
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2;
        const off = [0, 1, 2].map((i) => (u[i] * Math.cos(a) + w[i] * Math.sin(a)) * s.r);
        line([0, 1, 2].map((i) => s.a[i] + off[i]), [0, 1, 2].map((i) => s.b[i] + off[i]));
      }
      // the round ends: a cap point below a and above b
      line(s.a, [0, 1, 2].map((i) => s.a[i] - d[i] * s.r));
      line(s.b, [0, 1, 2].map((i) => s.b[i] + d[i] * s.r));
    } else if (s.type === 'hull') {
      const seen = new Set();
      for (const t of s.triangles) {
        for (let e = 0; e < 3; e++) {
          const i = t[e];
          const j = t[(e + 1) % 3];
          const key = i < j ? i * 4096 + j : j * 4096 + i;
          if (seen.has(key)) continue;
          seen.add(key);
          line(s.vertices[i], s.vertices[j]);
        }
      }
    }
  }
  return out;
}

/** Hull shape from points (empty when the points are flat). */
function hullShape(points) {
  const h = convexHull(points);
  return h.triangles.length ? { type: 'hull', vertices: h.vertices, triangles: h.triangles } : null;
}

/** Points of a built mesh (positions, 28-byte object vertices). */
function meshPoints(mesh) {
  const f = new Float32Array(mesh.vertexData.buffer, mesh.vertexData.byteOffset, (mesh.vertexCount * mesh.vertexStride) / 4);
  const fpv = mesh.vertexStride / 4;
  const out = [];
  for (let v = 0; v < mesh.vertexCount; v++) out.push([f[v * fpv], f[v * fpv + 1], f[v * fpv + 2]]);
  return out;
}

/**
 * @param {any} entry  models.json entry (variant)
 * @param {{ colliderHint?: any[] }} builder  the generator's builder (its hint)
 * @param {import('../../engine/io/mesh.js').MeshData} mesh
 * @returns {{ shapes: any[] }}
 */
export function buildCollider(entry, builder, mesh) {
  const c = entry.collider ?? { type: 'auto' };
  const [x0, y0, z0, x1, y1, z1] = mesh.bounds;
  let shapes = [];
  switch (c.type ?? 'auto') {
    case 'none':
      break;
    case 'capsule': {
      const r = c.radius ?? Math.max(0.05, Math.min(x1 - x0, z1 - z0) * 0.4);
      const h = Math.max(c.height ?? y1, 2 * r);
      shapes = [{ type: 'capsule', a: [0, r, 0], b: [0, h - r, 0], r }];
      break;
    }
    case 'box': {
      const f = c.fit ?? 0.9;
      const cx = (x0 + x1) / 2;
      const cz = (z0 + z1) / 2;
      const hx = ((x1 - x0) / 2) * f;
      const hz = ((z1 - z0) / 2) * f;
      const top = y0 + (y1 - y0) * f;
      const pts = [];
      for (const x of [cx - hx, cx + hx]) for (const y of [y0, top]) for (const z of [cz - hz, cz + hz]) pts.push([x, y, z]);
      shapes = [hullShape(pts)].filter(Boolean);
      break;
    }
    case 'hull':
      shapes = [hullShape(meshPoints(mesh))].filter(Boolean);
      break;
    case 'mesh':
      shapes = [{ type: 'mesh' }];
      break;
    default: // auto
      if (entry.generator === 'rock') shapes = [hullShape(meshPoints(mesh))].filter(Boolean);
      else shapes = (builder.colliderHint ?? []).map((s) => (s.type === 'hullOf' ? hullShape(s.points) : s)).filter(Boolean);
  }
  return { shapes: shapes.map(roundShape) };
}
