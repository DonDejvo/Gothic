import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { encodeGridFromFloat, gridHeader, gridToFloat32, parseGrid } from '../engine/io/grid.js';
import { encodeMesh, parseMesh, Semantic } from '../engine/io/mesh.js';
import { emptyManifest, isStale, recipeHash, recordAsset } from '../engine/io/manifest.js';
import { validateTerrainTypes, validateTextures, validateWorld } from '../gen/recipes/validate.js';

const readJson = (p) => JSON.parse(readFileSync(new URL(`../templates/default/recipes/${p}`, import.meta.url), 'utf8'));

describe('grid', () => {
  it('round-trips heights through u16 with a range', () => {
    const header = gridHeader({ width: 3, height: 2, type: 'u16', range: [0, 300] });
    const heights = [0, 150, 300, 12.5, 99.9, 250];
    const raw = encodeGridFromFloat(header, heights);
    const back = gridToFloat32(parseGrid(header, raw.buffer));
    heights.forEach((h, i) => expect(back[i]).toBeCloseTo(h, 2)); // within ~5 mm
  });

  it('rejects a file whose size does not match the header', () => {
    const header = gridHeader({ width: 4, height: 4, type: 'u16' });
    expect(() => parseGrid(header, new ArrayBuffer(10))).toThrow(/size mismatch/);
  });
});

describe('mesh', () => {
  it('round-trips vertices, indices, attributes and bounds', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const mesh = {
      vertexCount: 3,
      vertexStride: 12,
      attributes: [{ semantic: Semantic.position, format: /** @type {const} */ ('float32x3'), offset: 0 }],
      vertexData: new Uint8Array(positions.buffer),
      indices: new Uint16Array([0, 1, 2]),
      bounds: /** @type {[number, number, number, number, number, number]} */ ([0, 0, 0, 1, 1, 0]),
    };
    const back = parseMesh(encodeMesh(mesh));
    expect(back.vertexCount).toBe(3);
    expect(back.attributes).toEqual(mesh.attributes);
    expect(Array.from(back.indices)).toEqual([0, 1, 2]);
    expect(back.indices).toBeInstanceOf(Uint16Array);
    expect(Array.from(new Float32Array(back.vertexData.slice().buffer))).toEqual(Array.from(positions));
    expect(back.bounds).toEqual(mesh.bounds);
  });
});

describe('manifest', () => {
  it('hash ignores key order', () => {
    expect(recipeHash({ a: 1, b: [1, 2] })).toBe(recipeHash({ b: [1, 2], a: 1 }));
    expect(recipeHash({ a: 1 })).not.toBe(recipeHash({ a: 2 }));
  });

  it('detects stale assets', () => {
    const m = emptyManifest();
    const recipe = { seed: 1, color: '#000000' };
    expect(isStale(m, 'texture:x', recipe, 'grass@1')).toBe(true);
    recordAsset(m, 'texture:x', { files: ['x.png'], recipeInput: recipe, generator: 'grass@1' });
    expect(isStale(m, 'texture:x', recipe, 'grass@1')).toBe(false);
    expect(isStale(m, 'texture:x', { ...recipe, seed: 2 }, 'grass@1')).toBe(true);
    expect(isStale(m, 'texture:x', recipe, 'grass@2')).toBe(true);
  });
});

describe('recipes of the new-project template', () => {
  const lib = readJson('textures.json');
  const tt = readJson('terrain-types.json');
  const world = readJson('world.json');

  it('textures.json is valid', () => expect(validateTextures(lib).errors).toEqual([]));
  it('terrain-types.json is valid', () => expect(validateTerrainTypes(tt, lib).errors).toEqual([]));
  it('world.json is valid', () => {
    const r = validateWorld(world, tt);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  it('catches broken references and crossing polygons', () => {
    const bad = structuredClone(world);
    const area = (id) => ({ id, type: 'grass', edge: 10, polygon: [[100, 100], [300, 100], [300, 300], [100, 300]], heights: [[200, 200, 50]] });
    bad.areas.push({ ...area('a1'), type: 'lava' });
    bad.areas.push({ ...area('a2'), polygon: [[0, 0], [100, 100], [100, 0], [0, 100]] }); // bow tie
    bad.caves.push({ id: 'c1', seed: 1, nodes: [{ id: 'hall', p: [500, 40, 500], r: 6 }], tunnels: [{ from: 'hall', to: 'nowhere' }] });
    const r = validateWorld(bad, tt);
    expect(r.errors.some((e) => e.includes('unknown terrain type "lava"'))).toBe(true);
    expect(r.errors.some((e) => e.includes('cross'))).toBe(true);
    expect(r.errors.some((e) => e.includes('missing node'))).toBe(true);
  });
});
