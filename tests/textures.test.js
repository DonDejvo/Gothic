import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { decodePng, encodePng } from '../engine/io/png.js';
import { SCHEMAS, checkParams, resolveParams, textureRecipeInput } from '../gen/materials/schemas.js';
import { formatTexturesJson } from '../gen/recipes/format.js';
import { recipeHash } from '../engine/io/manifest.js';
import { createRng } from '../engine/math/rng.js';

const lib = JSON.parse(readFileSync(new URL('../templates/default/recipes/textures.json', import.meta.url), 'utf8'));

describe('png', () => {
  it('round-trips exact RGBA bytes, including low alpha with bright color', async () => {
    const w = 37;
    const hgt = 11;
    const rng = createRng(5);
    const data = new Uint8Array(w * hgt * 4).map(() => Math.floor(rng() * 256));
    data.set([250, 240, 230, 1], 0); // nearly transparent but bright: a canvas would destroy this
    const png = await encodePng(w, hgt, data);
    const back = await decodePng(png);
    expect(back.width).toBe(w);
    expect(back.height).toBe(hgt);
    expect(back.data).toEqual(data);
  });
});

describe('texture schemas', () => {
  it('every texture in textures.json uses a known generator with valid params', () => {
    for (const t of lib.textures) {
      expect(SCHEMAS[t.generator], t.id).toBeDefined();
      expect(checkParams(t.generator, t.params, t.id).errors).toEqual([]);
    }
  });

  it('fills defaults, so a missing param and an explicit default hash the same', () => {
    const def = SCHEMAS.grass.params.dryness.default;
    const a = textureRecipeInput({ generator: 'grass', params: { seed: 1 } }, 512);
    const b = textureRecipeInput({ generator: 'grass', params: { seed: 1, dryness: def } }, 512);
    expect(recipeHash(a)).toBe(recipeHash(b));
    expect(resolveParams('grass', { seed: 3 }).seed).toBe(3);
  });

  it('rejects out-of-range numbers and unknown choices', () => {
    expect(checkParams('soil', { seed: 1, debris: 'lava' }, 'x').errors.length).toBe(1);
    expect(checkParams('rock', { seed: 1, crackDensity: 7 }, 'x').errors.length).toBe(1);
    expect(checkParams('rock', { crackDensity: 0.5 }, 'x').errors).toContain('x: params.seed is required');
  });
});

describe('recipe formatting', () => {
  it('formatTexturesJson produces the same data', () => {
    expect(JSON.parse(formatTexturesJson(lib))).toEqual(lib);
  });
});
