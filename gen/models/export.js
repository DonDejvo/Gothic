// Model export: one mesh + one impostor atlas pair per variant, the model index the game reads, and the object
// texture list (models/textures.json: which texture is which layer of the object texture arrays).

import { encodeMesh } from '../../engine/io/mesh.js';
import { isStale, recordAsset } from '../../engine/io/manifest.js';
import { buildModelMesh, modelGeneratorTag, modelTextures } from './schemas.js';
import { expandModels, modelIndexEntry } from './index.js';
import { FLAG_CARD } from './meshBuilder.js';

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
  return { generator: model.generator, params: model.params, impostorFrom: model.impostorFrom, layers: layerIds, impostor: IMPOSTOR_VERSION };
}

/** Bump when the impostor bake changes: every model shows up as stale. */
export const IMPOSTOR_VERSION = 3; // 3: side + top, picture-relative normals; 2: 8 around + top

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
 * @param {(mesh: any, sphere: number[]) => Promise<{ color: Uint8Array, normal: Uint8Array }>} bakeImpostor  PNGs (GPU, see impostor.js)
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
  /** group -> { files, sphere } of its impostor, baked from the group's first variant */
  const impostors = new Map();
  const groupImpostor = async (group) => {
    if (impostors.has(group)) return impostors.get(group);
    const first = all.find((m) => m.group === group);
    const mesh = buildModelMesh(first, layerOf);
    const sphere = modelIndexEntry(first, '', mesh.bounds).sphere;
    progress(`Baking the impostor of ${group}…`);
    const atlas = await bakeImpostor(mesh, sphere);
    const files = { color: `models/${group}.impostor.color.png`, normal: `models/${group}.impostor.normal.png` };
    await save(`assets/${files.color}`, atlas.color);
    await save(`assets/${files.normal}`, atlas.normal);
    const info = { ...files, views: 2, width: 256, height: 128, sphere };
    impostors.set(group, info);
    return info;
  };
  let k = 0;
  for (const model of all) {
    if (!ids.includes(model.id)) continue;
    progress(`Building ${model.id} (${++k}/${ids.length})…`);
    const mesh = buildModelMesh(model, layerOf);
    const file = `models/${model.id}.mesh`;
    await save(`assets/${file}`, new Uint8Array(encodeMesh(mesh)));
    const entry = modelIndexEntry(model, file, mesh.bounds, { shading: shadingOf(model, mesh), triangles: mesh.indices.length / 3 });
    entry.impostor = await groupImpostor(model.group);
    const files = [file, entry.impostor.color, entry.impostor.normal];
    entries.set(model.id, entry);
    recordAsset(manifest, `model:${model.id}`, { files, recipeInput: modelRecipeInput(model, layerIds), generator: modelGeneratorTag(model.generator) });
  }
  // index: every variant of the recipe that has an export (new or kept)
  const index = { format: 'gothic-model-index', version: 3, models: all.map((m) => entries.get(m.id) ?? old.get(m.id)).filter(Boolean) };
  await save('assets/models/models.json', JSON.stringify(index, null, 2) + '\n');
  await save('assets/models/textures.json', JSON.stringify(objectTexturesJson(recipe, lib), null, 2) + '\n');
  return index;
}
