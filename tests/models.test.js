import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { expandModels } from '../gen/models/index.js';
import { buildModelMesh, MODEL_SCHEMAS, resolveModelParams } from '../gen/models/schemas.js';
import { objectTextureIds } from '../gen/models/export.js';

const recipe = JSON.parse(readFileSync(new URL('../content/recipes/models.json', import.meta.url), 'utf8'));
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
