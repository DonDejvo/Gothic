// Model export: one mesh + one impostor atlas pair per variant, the model index the game reads, and the object
// texture list (models/textures.json: which texture is which layer of the object texture arrays).

import { encodeMesh } from '../../engine/io/mesh.js';
import { isStale, recordAsset } from '../../engine/io/manifest.js';
import { buildModel, buildModelMesh, modelGeneratorTag, modelTextures } from './schemas.js';
import { COLLIDER_VERSION } from './collider.js';
import { expandModels, modelIndexEntry } from './index.js';
import { FLAG_CARD } from './meshBuilder.js';
import { IMPOSTOR_HEIGHT, IMPOSTOR_VIEWS, IMPOSTOR_WIDTH } from './impostor.js';
import { CLUSTER_ORDER_VERSION } from './clusters.js';

/**
 * Object textures in layer order: every texture any model uses, in order of first use in the recipe.
 * Deterministic from the recipe, so every model agrees on the layer numbers.
 */
export function objectTextureIds(recipe) {
  const ids = [];
  for (const m of recipe.models ?? []) for (const t of modelTextures(m)) if (!ids.includes(t)) ids.push(t);
  return ids;
}

/** models/textures.json (same shape as world/layers.json: the game loads both the same way). */
export function objectTexturesJson(recipe, lib) {
  const byId = new Map(lib.textures.map((t) => [t.id, t]));
  return {
    format: 'gothic-object-textures',
    version: 1,
    size: lib.size,
    tileMeters: 1,
    layers: objectTextureIds(recipe).map((id) => ({
      id,
      color: byId.get(id)?.params?.baseColor ?? '#808080',
      albedo: `textures/${id}.albedo.png`,
      normal: `textures/${id}.normal.png`,
    })),
  };
}

/** Everything one exported model depends on. */
export function modelRecipeInput(model, layerIds) {
  return { generator: model.generator, params: model.params, impostorFrom: model.impostorFrom, layers: layerIds, impostor: IMPOSTOR_VERSION, clusters: CLUSTER_ORDER_VERSION, collider: model.collider ?? null, colliderVersion: COLLIDER_VERSION };
}

/** Bump when the impostor bake changes: every model shows up as stale. */
export const IMPOSTOR_VERSION = 5; // 5: + compressed .ktx2 atlases; 4: per variant, 8 around + top at 64 px; 3: per group, side + top 128 px; 2: 8 around + top

/** 'ok' | 'stale' | 'missing' */
export function modelExportStatus(manifest, model, layerIds) {
  const key = `model:${model.id}`;
  if (!manifest.assets[key]) return 'missing';
  return isStale(manifest, key, modelRecipeInput(model, layerIds), modelGeneratorTag(model.generator)) ? 'stale' : 'ok';
}

/** How a model is shaded in the game (object.wgsl SHADING). */
export function shadingOf(model, mesh) {
  if (model.generator === 'rock') return 'triplanar';
  const d = mesh.vertexData;
  for (let v = 0; v < mesh.vertexCount; v++) if (d[v * mesh.vertexStride + 27] & FLAG_CARD) return 'cutout';
  return 'opaque';
}

/**
 * Build + write the meshes (and impostors) of some model variants and rewrite the index for the whole recipe.
 * @param {any} recipe  models.json
 * @param {string[]} ids  variant ids to (re)build
 * @param {any} manifest  updated in place
 * @param {any} oldIndex  current models/models.json (entries of variants not rebuilt are kept)
 * @param {(path: string, data: Uint8Array | string) => Promise<void>} save
 * @param {(mesh: any, sphere: number[]) => Promise<{ color: Uint8Array, normal: Uint8Array, colorKtx2: Uint8Array, normalKtx2: Uint8Array }>} bakeImpostor  PNGs + .ktx2 (GPU, see impostor.js)
 * @param {(text: string) => void} [progress]
 * @returns {Promise<any>} the new index
 */
export async function exportModels(recipe, lib, ids, manifest, oldIndex, save, bakeImpostor, progress = () => {}) {
  const layerIds = objectTextureIds(recipe);
  const layerOf = (id) => {
    const i = layerIds.indexOf(id);
    if (i < 0) throw new Error(`texture "${id}" is not in the object texture list`);
    return i;
  };
  const all = expandModels(recipe);
  const old = new Map((oldIndex?.models ?? []).map((e) => [e.id, e]));
  const entries = new Map();
  /** the impostor of one variant: its own 9 pictures (impostor.js) */
  const bakeOwn = async (model, mesh, sphere) => {
    progress(`Baking the impostor of ${model.id}…`);
    const atlas = await bakeImpostor(mesh, sphere);
    const files = { color: `models/${model.id}.impostor.color.png`, normal: `models/${model.id}.impostor.normal.png` };
    await save(`assets/${files.color}`, atlas.color);
    await save(`assets/${files.normal}`, atlas.normal);
    await save(`assets/${files.color.replace(/\.png$/, '.ktx2')}`, atlas.colorKtx2);
    await save(`assets/${files.normal.replace(/\.png$/, '.ktx2')}`, atlas.normalKtx2);
    return { ...files, views: IMPOSTOR_VIEWS, width: IMPOSTOR_WIDTH, height: IMPOSTOR_HEIGHT, sphere };
  };
  let k = 0;
  for (const model of all) {
    if (!ids.includes(model.id)) continue;
    progress(`Building ${model.id} (${++k}/${ids.length})…`);
    const { mesh, collider, interior, spin } = buildModel(model, layerOf);
    const file = `models/${model.id}.mesh`;
    await save(`assets/${file}`, new Uint8Array(encodeMesh(mesh)));
    const entry = modelIndexEntry(model, file, mesh.bounds, { shading: shadingOf(model, mesh), triangles: mesh.indices.length / 3, collider, ...(interior ? { interior } : {}), ...(spin ? { spin } : {}) });
    entry.impostor = await bakeOwn(model, mesh, entry.sphere);
    const files = [file, entry.impostor.color, entry.impostor.normal, ...[entry.impostor.color, entry.impostor.normal].map((f) => f.replace(/\.png$/, '.ktx2'))];
    entries.set(model.id, entry);
    recordAsset(manifest, `model:${model.id}`, { files, recipeInput: modelRecipeInput(model, layerIds), generator: modelGeneratorTag(model.generator) });
  }
  // index: every variant of the recipe that has an export (new or kept)
  const index = { format: 'gothic-model-index', version: 3, models: all.map((m) => entries.get(m.id) ?? old.get(m.id)).filter(Boolean) };
  await save('assets/models/models.json', JSON.stringify(index, null, 2) + '\n');
  await save('assets/models/textures.json', JSON.stringify(objectTexturesJson(recipe, lib), null, 2) + '\n');
  return index;
}
