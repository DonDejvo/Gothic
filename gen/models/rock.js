// Rocks: a subdivided icosahedron, squashed, displaced by layered 3D noise, with a flattened bottom
// (so it sits on the ground) and optional sharp facets. Textured triplanar in the shader (no uvs).

import { createRng } from '../../engine/math/rng.js';
import { FLAG_TRIPLANAR, MeshBuilder } from './meshBuilder.js';
import { tolerance } from './detail.js';

/** Smooth 3D value noise, -1..1, from a seeded lattice. */
function makeNoise(seed) {
  const rng = createRng(seed);
  const perm = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  const vals = Array.from({ length: 256 }, () => rng() * 2 - 1);
  const h = (x, y, z) => vals[perm[(perm[(perm[x & 255] + y) & 255] + z) & 255]];
  const s = (t) => t * t * (3 - 2 * t);
  return (x, y, z) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const u = s(x - xi), v = s(y - yi), w = s(z - zi);
    const l = (a, b, t) => a + (b - a) * t;
    return l(
      l(l(h(xi, yi, zi), h(xi + 1, yi, zi), u), l(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), u), v),
      l(l(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), u), l(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), u), v),
      w,
    );
  };
}

function icosphere(subdiv) {
  const t = (1 + Math.sqrt(5)) / 2;
  let verts = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map((v) => {
    const l = Math.hypot(...v);
    return v.map((c) => c / l);
  });
  let faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < subdiv; s++) {
    const mid = new Map();
    const midpoint = (a, c) => {
      const key = a < c ? `${a},${c}` : `${c},${a}`;
      if (!mid.has(key)) {
        const m = verts[a].map((x, k) => x + verts[c][k]);
        const l = Math.hypot(...m);
        verts.push(m.map((x) => x / l));
        mid.set(key, verts.length - 1);
      }
      return mid.get(key);
    };
    faces = faces.flatMap(([a, c, d]) => {
      const ab = midpoint(a, c), bc = midpoint(c, d), ca = midpoint(d, a);
      return [[a, ab, ca], [c, bc, ab], [d, ca, bc], [ab, bc, ca]];
    });
  }
  return { verts, faces };
}

/**
 * @param {any} p  resolved rock parameters
 * @param {(id: string) => number} layerOf
 */
export function buildRock(p, layerOf) {
  const noise = makeNoise(p.seed);
  // small stones need far fewer triangles than boulders
  // subdivisions from the tolerance (detail.js): an edge e on a sphere of radius r bulges e^2 / (8 r) away from it;
  // the icosahedron's edges are ~1.1 r and halve with every subdivision (80, 320, 1280 triangles)
  const rr = (p.size / 2) * Math.max(1, p.stretch);
  const edge = Math.sqrt(8 * rr * tolerance(p.size, p.detail));
  const { verts, faces } = icosphere(Math.max(0, Math.min(4, Math.ceil(Math.log2((1.1 * rr) / edge)))));
  const b = new MeshBuilder();
  const layer = layerOf(p.texture);
  const r = p.size / 2;
  const fbm = (x, y, z) => {
    let s = 0, a = 1, f = 1, norm = 0;
    for (let o = 0; o < 4; o++) {
      s += a * noise(x * f, y * f, z * f);
      norm += a;
      a *= 0.5;
      f *= 2.1;
    }
    return s / norm;
  };
  const pts = verts.map(([x, y, z]) => {
    const q = 1.7 / p.bumpScale;
    let d = 1 + p.roughness * fbm(x * q + 10, y * q + 20, z * q + 30);
    // facets: snap the radius toward a few levels -> flat-ish faces and edges
    if (p.facets > 0) {
      const levels = 6;
      const snapped = Math.round(d * levels) / levels;
      d += (snapped - d) * p.facets;
    }
    const px = x * d * r * p.stretch;
    let py = y * d * r * p.squash;
    const pz = z * d * r;
    // flat bottom: everything below -flatBottom * height is pressed up to that plane
    const floor = -p.flatBottom * r * p.squash;
    if (py < floor) py = floor + (py - floor) * 0.15;
    return [px, py, pz];
  });
  // sit on the ground, slightly sunk
  const minY = Math.min(...pts.map((q) => q[1]));
  const sink = p.sink * r * p.squash;
  for (const q of pts) q[1] -= minY + sink;
  // triplanar: uv is unused, so uv.x carries the texture scale (repeats per meter)
  for (const q of pts) b.vertex(q, [0, 1, 0], [1 / p.tileMeters, 0], { layer, wind: 0, ao: 1, flags: FLAG_TRIPLANAR });
  for (const [a, c, d] of faces) b.triangle(a, c, d);
  b.recomputeNormals();
  // AO: lower parts and concave spots darker (cheap: by height and by how far the point is pushed in)
  for (let v = 0; v < b.vertexCount; v++) {
    const y = b.positions[v * 3 + 1];
    const ao = Math.min(1, 0.55 + 0.45 * Math.max(0, (y + sink) / (r * p.squash * 1.2)));
    b.extras[v * 4 + 2] = Math.round(255 * ao);
  }
  return b;
}
