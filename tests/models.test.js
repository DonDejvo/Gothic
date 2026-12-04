import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { expandModels } from '../gen/models/index.js';
import { buildModelMesh, MODEL_SCHEMAS, resolveModelParams } from '../gen/models/schemas.js';
import { objectTextureIds } from '../gen/models/export.js';

const recipe = JSON.parse(readFileSync(new URL('../templates/default/recipes/models.json', import.meta.url), 'utf8'));
const layers = objectTextureIds(recipe);
const layerOf = (id) => layers.indexOf(id);

describe('model generators', () => {
  const models = expandModels(recipe);

  it('expands variants with consecutive seeds', () => {
    const pines = models.filter((m) => m.group === 'pine');
    expect(pines.map((m) => m.id)).toEqual(['pine_1', 'pine_2', 'pine_3', 'pine_4']);
    expect(pines.map((m) => m.params.seed)).toEqual([11, 12, 13, 14]);
  });

  it('every model builds, same input = same bytes', () => {
    for (const m of models) {
      const a = buildModelMesh(m, layerOf);
      expect(a.indices.length, m.id).toBeGreaterThan(0);
      const again = buildModelMesh(m, layerOf);
      expect(Buffer.from(again.vertexData).equals(Buffer.from(a.vertexData)), m.id).toBe(true);
    }
  });

  it('closed shapes face outward (rock, trunk): triangle normals agree with vertex normals', () => {
    for (const m of models.filter((x) => x.generator === 'rock' || x.generator === 'wood' || x.id === 'dead_tree_1')) {
      const mesh = buildModelMesh(m, layerOf);
      const f = new Float32Array(mesh.vertexData.buffer);
      const s = new Int8Array(mesh.vertexData.buffer);
      const stride = mesh.vertexStride;
      let agree = 0;
      const tris = mesh.indices.length / 3;
      for (let t = 0; t < tris; t++) {
        const [i, j, k] = [mesh.indices[t * 3], mesh.indices[t * 3 + 1], mesh.indices[t * 3 + 2]];
        const P = (v) => [f[(v * stride) / 4], f[(v * stride) / 4 + 1], f[(v * stride) / 4 + 2]];
        const [a, b, c] = [P(i), P(j), P(k)];
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        const vn = [s[i * stride + 12], s[i * stride + 13], s[i * stride + 14]];
        if (n[0] * vn[0] + n[1] * vn[1] + n[2] * vn[2] > 0) agree++;
      }
      expect(agree / tris, m.id).toBeGreaterThan(0.95);
    }
  });

  it('recipe parameters are known and in range', () => {
    for (const m of recipe.models) {
      const schema = MODEL_SCHEMAS[m.generator];
      expect(schema, m.id).toBeTruthy();
      for (const [k, v] of Object.entries(m.params)) {
        const def = schema.params[k];
        expect(def, `${m.id}.${k}`).toBeTruthy();
        if (def.type === 'number') {
          expect(v, `${m.id}.${k}`).toBeGreaterThanOrEqual(def.min);
          expect(v, `${m.id}.${k}`).toBeLessThanOrEqual(def.max);
        }
      }
      expect(Object.keys(resolveModelParams(m.generator, m.params)).length).toBe(Object.keys(schema.params).length);
    }
  });
});

import { clusterOrder } from '../gen/models/clusters.js';

describe('cluster order', () => {
  const recipe2 = JSON.parse(readFileSync(new URL('../templates/default/recipes/models.json', import.meta.url), 'utf8'));
  const pine = expandModels(recipe2).find((m) => m.group === 'pine');

  it('keeps every triangle with its corner order, and makes clusters compact', () => {
    const mesh = buildModelMesh(/** @type {any} */ (pine), () => 0); // already ordered
    const tri = (idx, t) => `${idx[t * 3]},${idx[t * 3 + 1]},${idx[t * 3 + 2]}`;
    // shuffle the triangles, then order again: the same set of triangles comes back
    const n = mesh.indices.length / 3;
    const shuffled = new Uint32Array(mesh.indices.length);
    for (let t = 0; t < n; t++) {
      const s = (t * 7919) % n;
      shuffled.set(mesh.indices.subarray(s * 3, s * 3 + 3), t * 3);
    }
    const again = clusterOrder({ ...mesh, indices: shuffled });
    const set = (idx) => new Set(Array.from({ length: n }, (_, t) => tri(idx, t)));
    expect(set(again.indices)).toEqual(set(mesh.indices));
    // compact: the average cluster box is much smaller than the boxes of clusters taken from the shuffled order
    const f = new Float32Array(mesh.vertexData.buffer, mesh.vertexData.byteOffset, mesh.vertexCount * 7);
    const avgExtent = (idx) => {
      let sum = 0;
      let count = 0;
      for (let c = 0; c * 64 < n; c++) {
        let lo = [Infinity, Infinity, Infinity];
        let hi = [-Infinity, -Infinity, -Infinity];
        for (let i = c * 192; i < Math.min((c + 1) * 192, idx.length); i++) {
          for (let k = 0; k < 3; k++) {
            lo[k] = Math.min(lo[k], f[idx[i] * 7 + k]);
            hi[k] = Math.max(hi[k], f[idx[i] * 7 + k]);
          }
        }
        sum += Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
        count++;
      }
      return sum / count;
    };
    expect(avgExtent(again.indices)).toBeLessThan(avgExtent(shuffled) * 0.5);
  });
});

import { convexHull } from '../gen/models/hull.js';
import { buildModel } from '../gen/models/schemas.js';

describe('colliders', () => {
  it('convex hull: a cloud inside a cube gives the cube, every point inside, faces outward', () => {
    const pts = [];
    for (let i = 0; i < 400; i++) pts.push([Math.sin(i * 12.9) * 0.9, Math.sin(i * 78.2) * 0.9, Math.sin(i * 37.7) * 0.9]);
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) pts.push([x, y, z]);
    const h = convexHull(pts);
    expect(h.vertices.length).toBeLessThanOrEqual(32);
    expect(h.vertices.length).toBe(8); // only the cube's corners are extreme
    // every point is on the inner side of every face (or on it)
    for (const t of h.triangles) {
      const [a, b, c] = t.map((i) => h.vertices[i]);
      const n = [(b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])];
      for (const p of pts) expect(n[0] * (p[0] - a[0]) + n[1] * (p[1] - a[1]) + n[2] * (p[2] - a[2])).toBeLessThanOrEqual(1e-6);
    }
    expect(h.triangles.length).toBe(12);
  });

  it('auto colliders: trees = trunk capsules, rocks = hull, plants = none, override wins', () => {
    const all = expandModels(recipe);
    const pine = buildModel(/** @type {any} */ (all.find((m) => m.group === 'pine')), () => 0).collider;
    expect(pine.shapes.length).toBeGreaterThan(0);
    expect(pine.shapes.every((s) => s.type === 'capsule')).toBe(true);
    const rock = buildModel(/** @type {any} */ (all.find((m) => m.group === 'boulder')), () => 0).collider;
    expect(rock.shapes[0].type).toBe('hull');
    const fern = buildModel(/** @type {any} */ (all.find((m) => m.group === 'fern')), () => 0).collider;
    expect(fern.shapes.length).toBe(0);
    const forced = buildModel(/** @type {any} */ ({ ...all.find((m) => m.group === 'fern'), collider: { type: 'capsule', radius: 0.3, height: 1 } }), () => 0).collider;
    expect(forced.shapes[0]).toMatchObject({ type: 'capsule', r: 0.3 });
  });
});
