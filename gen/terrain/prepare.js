// Turns world.json (+ terrain types + texture list) into one flat Float32Array ("scene") for the
// terrain shader. One buffer instead of ten, because a shader may only use 8 storage buffers.
// Integers (indices, counts) are stored as floats; exact up to 16 million, plenty here.
//
// Record layouts (offsets in floats) must match gen/terrain/shaders/terrain.wgsl.

import { fitHeightModel } from './heightModel.js';
import { curvedWorld } from '../recipes/curved.js';

export const AREA_STRIDE = 24;
export const LINE_STRIDE = 16;
export const TYPE_STRIDE = 8;
export const LIMITS = { areas: 128, types: 16, textures: 32 };

export const TERRAIN_GENERATOR = 'terrain@6'; // 2: writes world/layers.json, 3: softer texture hand-over, 4: no hole byte (holes come from caves.json), 5: layers.json lists terrain textures only, 6: curved area outlines and lines

/**
 * Textures the terrain uses (splat layers): every textures.json entry without a `use` (or "terrain").
 * Object textures (`use: "object"`) and water (`use: "water"`) are loaded by their own passes.
 * Splat layer index = index in THIS list.
 */
export function terrainTextureList(textures) {
  return textures.textures.filter((t) => (t.use ?? 'terrain') === 'terrain');
}

/** One texture repeat covers this many meters of terrain. */
export const TILE_METERS = 4;

/**
 * world/layers.json: what each splat layer index means, so the game needs no recipes.
 * Fallback color of a layer = color of the first terrain type that uses the texture
 * (else the texture's own base color), shown when the image is missing.
 */
export function terrainLayers(textures, terrainTypes) {
  const colorOf = new Map();
  for (const t of terrainTypes.types) for (const [id] of t.textures) if (!colorOf.has(id)) colorOf.set(id, t.color);
  // ground foliage (grass, ferns, flowers): the card textures used by any rule, in order of first use
  const cards = [];
  const cardIndex = (id) => (cards.includes(id) ? cards.indexOf(id) : cards.push(id) - 1);
  const list = terrainTextureList(textures);
  const layers = list.map((t) => ({
    id: t.id,
    color: colorOf.get(t.id) ?? t.params?.baseColor ?? '#808080',
    albedo: `textures/${t.id}.albedo.png`,
    normal: `textures/${t.id}.normal.png`,
    foliage: (t.foliage ?? []).map((r) => ({ card: cardIndex(r.card), density: r.density, height: r.height, ...(r.shore ? { shore: true } : {}), ...(r.shape === 'rosette' ? { shape: 'rosette' } : {}) })),
  }));
  const cardEntry = (id) => textures.textures.find((x) => x.id === id);
  return {
    format: 'gothic-terrain-layers',
    version: 1,
    size: textures.size,
    tileMeters: TILE_METERS,
    layers,
    foliageCards: cards.map((id) => ({ id, color: cardEntry(id)?.params?.baseColor ?? '#5a7a32', albedo: `textures/${id}.albedo.png`, normal: `textures/${id}.normal.png` })),
  };
}

/** Everything the exported terrain depends on (for the manifest's stale check). */
export function terrainRecipeInput(world, terrainTypes, textures) {
  return {
    seed: world.seed,
    size: world.size,
    areas: world.areas,
    lines: world.lines,
    types: terrainTypes,
    textureOrder: terrainTextureList(textures).map((t) => t.id), // splat stores indices into this list
    foliage: terrainTextureList(textures).map((t) => t.foliage ?? null), // copied into layers.json
  };
}

/**
 * @param {any} world
 * @param {any} terrainTypes
 * @param {any} textures
 */
export function prepareTerrain(recipeWorld, terrainTypes, textures) {
  const world = curvedWorld(recipeWorld); // areas and lines as their smooth curves
  const types = terrainTypes.types;
  if (world.areas.length > LIMITS.areas) throw new Error(`too many areas (max ${LIMITS.areas})`);
  if (types.length > LIMITS.types) throw new Error(`too many terrain types (max ${LIMITS.types})`);
  const terrainTextures = terrainTextureList(textures);
  if (terrainTextures.length > LIMITS.textures) throw new Error(`too many terrain textures (max ${LIMITS.textures})`);

  const typeIndex = new Map(types.map((t, i) => [t.id, i]));
  const texIndex = new Map(terrainTextures.map((t, i) => [t.id, i]));
  const typeOf = (id, at) => {
    const i = typeIndex.get(id);
    if (i === undefined) throw new Error(`${at}: unknown terrain type "${id}"`);
    return i;
  };

  const w = [];
  const reserve = (n) => {
    const at = w.length;
    for (let i = 0; i < n; i++) w.push(0);
    return at;
  };
  const set = (at, values) => values.forEach((v, i) => (w[at + i] = v));

  // terrain types: detail bumps + which textures they use on the surface and underground (caves:
  // the textures of the type named by `underground`, e.g. grass -> dirt)
  const typeOffset = reserve(types.length * TYPE_STRIDE);
  const pushTextures = (t) => {
    const total = t.textures.reduce((s, [, weight]) => s + weight, 0);
    const start = w.length;
    for (const [id, weight] of t.textures) {
      const ti = texIndex.get(id);
      if (ti === undefined) throw new Error(`type "${t.id}": unknown texture "${id}"`);
      w.push(ti, weight / total);
    }
    return start;
  };
  types.forEach((t, i) => {
    const texStart = pushTextures(t);
    const under = types[typeOf(t.underground ?? t.id, `type "${t.id}" underground`)];
    const caveTexStart = pushTextures(under);
    // prettier-ignore
    set(typeOffset + i * TYPE_STRIDE, [
      t.detail.amplitude, t.detail.scale, t.variationScale,
      texStart, t.textures.length, caveTexStart, under.textures.length,
    ]);
  });

  // areas
  const areaOffset = reserve(world.areas.length * AREA_STRIDE);
  world.areas.forEach((a, i) => {
    const type = types[typeOf(a.type, `area "${a.id}"`)];
    const polyStart = w.length;
    for (const [x, z] of a.polygon) w.push(x, z);
    let model;
    try {
      model = fitHeightModel(a.heights);
    } catch (err) {
      throw new Error(`area "${a.id}": ${err.message}`);
    }
    const tpsStart = w.length;
    for (const c of model.centers) w.push(c.x, c.z, c.w);
    const detail = a.detail ?? type.detail;
    const xs = a.polygon.map((p) => p[0]);
    const zs = a.polygon.map((p) => p[1]);
    // prettier-ignore
    set(areaOffset + i * AREA_STRIDE, [
      polyStart, a.polygon.length, tpsStart, model.centers.length,          // 0-3
      model.kind, typeIndex.get(a.type), a.edge, model.hMin, model.hMax,     // 4-8
      model.a0, model.ax, model.az, model.cx, model.cz, model.scale,        // 9-14
      detail.amplitude, detail.scale,                                       // 15-16
      Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs),   // 17-20 bounding box
    ]);
  });

  // lines
  const lines = world.lines ?? [];
  const lineOffset = reserve(lines.length * LINE_STRIDE);
  lines.forEach((l, i) => {
    const type = types[typeOf(l.type, `line "${l.id}"`)];
    const ptStart = w.length;
    for (const [x, z] of l.points) w.push(x, z);
    const xs = l.points.map((p) => p[0]);
    const zs = l.points.map((p) => p[1]);
    // prettier-ignore
    set(lineOffset + i * LINE_STRIDE, [
      ptStart, l.points.length, typeIndex.get(l.type), l.width, l.edge, l.flatten, l.carve,
      type.detail.amplitude, type.detail.scale,
      Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs),
    ]);
  });

  // Cave entrance holes are no longer part of the terrain: they come from each cave's hole mask
  // (world/caves.json), so the terrain doesn't depend on the caves. The splat's hole byte stays 0.
  const holes = [];
  const holeOffset = w.length;

  const slopeTexture = texIndex.get(terrainTypes.slope.texture);
  if (slopeTexture === undefined) throw new Error(`slope: unknown texture "${terrainTypes.slope.texture}"`);

  if (w.length === 0) w.push(0); // a GPU buffer can't be empty
  return {
    scene: Float32Array.from(w),
    areaOffset,
    areaCount: world.areas.length,
    lineOffset,
    lineCount: lines.length,
    typeOffset,
    typeCount: types.length,
    holeOffset,
    holeCount: holes.length,
    slopeTexture,
    slopeFrom: terrainTypes.slope.fromDeg,
    slopeTo: terrainTypes.slope.toDeg,
    textureCount: terrainTextures.length,
    seed: world.seed,
  };
}
