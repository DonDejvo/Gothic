// Model lab: edit the project's model recipes (recipes/models.json), preview them live in 3D with the
// game's shader, generate the textures they need, export meshes for the game. Mounted by the engine shell.

import { emptyManifest, recipeHash } from '@engine/io/manifest.js';
import { loadTerrainSurface } from '@engine/render/terrainSurface.js';
import { TextureGenerator } from '@gen/materials/generators.js';
import { exportTexture, textureExportStatus } from '@gen/materials/export.js';
import { MODEL_SCHEMAS, buildModel, triangleBudget, buildModelMesh, checkCollider, checkModelParams, modelTextures, resolveModelParams } from '@gen/models/schemas.js';
import { COLLIDER_TYPES, colliderLines } from '@gen/models/collider.js';
import { ImpostorBaker } from '@gen/models/impostor.js';
import { modelIndexEntry } from '@gen/models/index.js';
import { expandModels } from '@gen/models/index.js';
import { exportModels, modelExportStatus, objectTextureIds, objectTexturesJson, shadingOf } from '@gen/models/export.js';
import { inline } from '@gen/recipes/format.js';
import { h } from '@ui/dom.js';
import { loadJson, loadJsonOr, saveFile } from '@ui/files.js';
import { ModelPreview } from './preview.js';
import viewHtml from './view.html?raw';
import '../texture-lab/style.css';
import './style.css';
import { selectAllRow } from '@ui/selectAll.js';

/** @type {HTMLElement} */
let root;
/** @type {import('../engine/main.js').ToolContext} */
let ctx;
const $ = (id) => /** @type {HTMLElement} */ (root.querySelector(`#${id}`));

const state = {
  recipe: /** @type {any} */ (null),
  lib: /** @type {any} */ (null),
  manifest: emptyManifest(),
  index: /** @type {any} */ (null),
  current: '',
  variant: 0, // -1 = all side by side
  impostor: false, // preview: show the baked impostors instead of the meshes
  surface: /** @type {any} */ (null),
  selected: new Set(),
  savedHash: '',
  busy: false,
  layerKey: '',
};
/** @type {ModelPreview} */ let preview;
/** @type {TextureGenerator} */ let texGen;
/** @type {ImpostorBaker} */ let baker;

/**
 * @param {HTMLElement} el
 * @param {import('../engine/main.js').ToolContext} context
 */
export async function mount(el, context) {
  root = el;
  ctx = context;
  root.classList.add('lab');
  root.innerHTML = viewHtml;
  // windows in a dock layout (the engine remembers it; engine windows open below the main window)
  ctx.createDock($('dock'), [
    { id: 'list', title: 'Models', el: $('list'), cell: 'left', visible: true },
    { id: 'preview', title: 'Preview', el: $('preview-window'), cell: 'main', visible: true },
    { id: 'params', title: 'Parameters', el: $('params'), cell: 'right', visible: true },
  ], [
    { id: 'c-left', size: 0.22, rows: [{ id: 'left', size: 1 }] },
    { id: 'c-main', size: 0.53, rows: [{ id: 'main', size: 1 }] },
    { id: 'c-right', size: 0.25, rows: [{ id: 'right', size: 1 }] },
  ]);
  const gpu = ctx.gpu;
  [state.recipe, state.lib, state.manifest, state.index] = await Promise.all([
    loadJson('/recipes/models.json'),
    loadJson('/recipes/textures.json'),
    loadJsonOr('/assets/manifest.json', emptyManifest()),
    loadJsonOr('/assets/models/models.json', { models: [] }),
  ]);
  state.savedHash = recipeHash(state.recipe);
  const remembered = ctx.uiState.current;
  state.current = state.recipe.models.some((m) => m.id === remembered) ? remembered : (state.recipe.models[0]?.id ?? '');
  texGen = new TextureGenerator(gpu.device);
  baker = new ImpostorBaker(gpu.device);
  preview = new ModelPreview(gpu.device, /** @type {HTMLCanvasElement} */ ($('preview')));
  Object.assign(globalThis, { lab: { state, preview } });
  $('grid').addEventListener('click', (e) => {
    preview.showGrid = !preview.showGrid;
    /** @type {HTMLElement} */ (e.currentTarget).classList.toggle('active', preview.showGrid);
  });
  $('collider').classList.toggle('active', preview.showCollider);
  $('collider').addEventListener('click', (e) => {
    preview.showCollider = !preview.showCollider;
    /** @type {HTMLElement} */ (e.currentTarget).classList.toggle('active', preview.showCollider);
  });
  setupBar();
  preview.isActive = ctx.isActive;
  await refreshTextures();
  renderAll(true);
  return {
    save: saveRecipe,
    isModified: () => recipeHash(state.recipe) !== state.savedHash,
    // another tool's tab: free the texture arrays and the preview's meshes / impostors (GPU); back: load them again
    hide: () => {
      preview.release();
      state.surface?.albedo.destroy();
      state.surface?.normal.destroy();
      state.surface = null;
      state.layerKey = '';
    },
    show: async () => {
      await refreshTextures(true);
      rebuildPreview();
    },
  };
}

const entryById = (id) => state.recipe.models.find((m) => m.id === id);

// ---------------------------------------------------------------- textures

/** Every texture the models use; reloaded when that list changes or textures were generated. */
async function refreshTextures(force = false) {
  const ids = objectTextureIds(state.recipe);
  const key = ids.join(',');
  if (!force && key === state.layerKey) return;
  state.layerKey = key;
  const info = objectTexturesJson(state.recipe, state.lib);
  if (!info.layers.length) return; // no models yet
  const surface = await loadTerrainSurface(preview.device, { ...info, maxLayers: 256, name: 'model lab textures' });
  const old = state.surface;
  state.surface = surface; // layers = the same numbers as in the meshes
  preview.setTextures(surface);
  // the previous arrays are no longer bound anywhere (a reload made new ones): free them
  old?.albedo.destroy();
  old?.normal.destroy();
}

function textureStatus(id) {
  const entry = state.lib.textures.find((t) => t.id === id);
  if (!entry) return 'unknown';
  return textureExportStatus(state.manifest, entry, state.lib.size);
}

function texturesToGenerate() {
  return objectTextureIds(state.recipe).filter((id) => ['missing', 'stale'].includes(textureStatus(id)));
}

async function generateTextures() {
  const ids = texturesToGenerate();
  if (!ids.length) return setStatus('All textures the models use are up to date.');
  const manifest = await loadJsonOr('/assets/manifest.json', emptyManifest());
  for (const [i, id] of ids.entries()) {
    setStatus(`Generating texture ${id} (${i + 1}/${ids.length})…`);
    await exportTexture(texGen, state.lib.textures.find((t) => t.id === id), state.lib.size, manifest, saveFile);
  }
  await saveFile('assets/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  state.manifest = manifest;
  await refreshTextures(true);
  renderAll();
  setStatus(`Generated ${ids.length} texture(s).`);
}

// ---------------------------------------------------------------- list

function variantsOf(entry) {
  return expandModels({ models: [entry] });
}

function entryStatus(entry) {
  const layers = objectTextureIds(state.recipe);
  const s = variantsOf(entry).map((v) => modelExportStatus(state.manifest, v, layers));
  return s.every((x) => x === 'ok') ? 'ok' : s.some((x) => x === 'ok' || x === 'stale') ? 'stale' : 'missing';
}

function renderList() {
  const list = $('list');
  const total = state.recipe.models.length;
  const all = selectAllRow((on) => ((state.selected = new Set(on ? state.recipe.models.map((m) => m.id) : [])), renderList()));
  const sync = () => {
    all.update(state.selected.size, total);
    const btn = /** @type {HTMLButtonElement} */ ($('export'));
    btn.textContent = `Export Selected (${state.selected.size})`;
    btn.disabled = state.selected.size === 0;
  };
  sync();
  const rows = [all.el];
  let group = '';
  for (const entry of state.recipe.models) {
    if (entry.generator !== group) {
      group = entry.generator;
      rows.push(h('div', { class: 'group-title' }, { tree: 'Trees', rock: 'Rocks', wood: 'Dead wood', plant: 'Plants', mushroom: 'Mushrooms', roots: 'Cave roots' }[group] ?? group));
    }
    const st = entryStatus(entry);
    const box = h('input', {
      type: 'checkbox',
      checked: state.selected.has(entry.id),
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => {
        if (e.target.checked) state.selected.add(entry.id);
        else state.selected.delete(entry.id);
        sync();
      },
    });
    const missingTex = modelTextures(entry).filter((t) => textureStatus(t) !== 'ok');
    rows.push(
      h(
        'div',
        { class: `row model${entry.id === state.current ? ' current' : ''}`, onclick: () => select(entry.id) },
        box,
        h('div', null, h('div', { class: 'name' }, `${entry.id} ×${entry.variants ?? 1}`), missingTex.length ? h('div', { class: 'dim' }, `needs ${missingTex.join(', ')}`) : null),
        h('span', { class: `badge ${st === 'ok' ? 'ok' : st === 'stale' ? 'stale' : 'missing'}` }, { ok: 'Up to date', stale: 'Outdated', missing: 'Not exported' }[st]),
      ),
    );
  }
  list.replaceChildren(...rows);
  const n = texturesToGenerate().length;
  $('textures').textContent = n ? `Export Missing Textures (${n})` : 'Export Missing Textures';
  /** @type {HTMLButtonElement} */ ($('textures')).disabled = n === 0;
  $('textures').title = n ? 'Export the textures these models use that are missing or outdated (same generators as the texture lab)' : 'All textures these models use are exported and up to date';
  $('textures').classList.toggle('primary', n > 0);
}

function select(id) {
  state.current = id;
  ctx.saveUiState({ current: id });
  state.variant = 0;
  renderAll(true);
}

// ---------------------------------------------------------------- preview

let previewToken = 0;
async function rebuildPreview(reframe = false) {
  const token = ++previewToken;
  const entry = entryById(state.current);
  if (!entry) return;
  const layers = objectTextureIds(state.recipe);
  const layerOf = (t) => Math.max(0, layers.indexOf(t));
  const variants = variantsOf(entry);
  const shown = state.variant < 0 ? variants : [variants[Math.min(state.variant, variants.length - 1)]];
  // the full mesh (exactly what Export writes); every variant has its own impostor (like the export)
  const built = shown.map((v) => {
    const { mesh, collider, spin } = buildModel(v, layerOf);
    const sphere = modelIndexEntry(v, '', mesh.bounds).sphere;
    return { mesh, collider, shading: shadingOf(v, mesh), sphere, impostorSphere: sphere, spin };
  });
  const b = built[0].mesh.bounds;
  const spacing = Math.max(b[3] - b[0], b[5] - b[2]) * 1.15;
  preview.setModels(built, spacing);
  preview.setColliders(built.map((it) => colliderLines(it.collider)), spacing);
  if (reframe) preview.frame_(b, built.length, spacing);
  // viewport statistics (like Blender's overlay): the shown level of the first shown variant
  const m = built[0].mesh;
  const tris = m.indices.length / 3;
  const budget = triangleBudget(shown[0]);
  const over = tris > budget;
  const num = (n) => n.toLocaleString('en-US');
  const row = (label, value, attrs = {}) => [h('span', null, label), h('span', attrs, value)];
  $('stats').replaceChildren(
    ...row('Vertices', num(m.vertexCount)),
    ...row('Triangles', num(tris), over ? { class: 'over-budget', title: `Over the budget of ${num(budget)} for this model's type and size` } : {}),
    ...row('Height', `${(b[4] - b[1]).toFixed(1)} m`),
  );
  if (state.impostor && state.surface) {
    const atlases = [];
    for (const it of built) atlases.push(await baker.bakeRaw(it.mesh, it.sphere, state.surface));
    if (token === previewToken) preview.setImpostors(atlases);
  }

  const vbar = $('variants');
  const n = variants.length;
  vbar.replaceChildren(
    ...variants.map((v, i) => h('button', { class: state.variant === i ? 'active' : '', title: v.id, onclick: () => ((state.variant = i), rebuildPreview(true), renderAll()) }, String(i + 1))),
    n > 1 ? h('button', { class: state.variant < 0 ? 'active' : '', onclick: () => ((state.variant = -1), rebuildPreview(true), renderAll()) }, 'All') : null,
  );
  $('view-mode').replaceChildren(
    ...[false, true].map((imp) =>
      h('button', { class: state.impostor === imp ? 'active' : '', title: imp ? 'Bake the impostors now and show them like the game does far away' : 'The full mesh (what Export writes)', onclick: () => ((state.impostor = imp), rebuildPreview(), renderAll()) }, imp ? 'Impostor' : 'Mesh'),
    ),
  );

}

// ---------------------------------------------------------------- parameters

function renderParams() {
  const entry = entryById(state.current);
  const el = $('params');
  if (!entry) return el.replaceChildren();
  const schema = MODEL_SCHEMAS[entry.generator];
  const p = resolveModelParams(entry.generator, entry.params);
  const set = (key, value) => {
    entry.params[key] = value;
    changed();
  };
  const fields = Object.entries(schema.params).map(([key, def]) => paramField(key, def, p[key], (v) => set(key, v)));
  const layers = new Set(state.lib.textures.map((t) => t.id));
  const { errors, warnings } = checkModelParams(entry.generator, entry.params, entry.id, layers);
  errors.push(...checkCollider(entry.collider, entry.id));
  el.replaceChildren(
    h('h2', null, entry.id),
    h('p', { class: 'about' }, schema.about),
    field('variants', numberControl({ min: 1, max: 8, step: 1 }, entry.variants ?? 1, (v) => ((entry.variants = Math.round(v)), changed())), 'each variant uses seed + 1'),
    field('impostor from (m)', numberControl({ min: 10, max: 1000, step: 5 }, entry.impostorFrom ?? 120, (v) => ((entry.impostorFrom = v), changed())), 'closer: the full mesh; farther: the baked impostor'),
    ...fields,
    colliderSection(entry),
    h('ul', { class: 'tex-list' }, ...modelTextures(entry).map((t) => h('li', null, h('span', null, t), h('span', { class: `badge ${textureStatus(t) === 'ok' ? 'ok' : textureStatus(t) === 'stale' ? 'stale' : 'missing'}` }, { ok: 'Up to date', stale: 'Outdated', missing: 'Not exported' }[textureStatus(t)] ?? textureStatus(t))))),
    errors.length || warnings.length ? h('div', { class: 'messages' }, [...errors, ...warnings].join('\n')) : null,
  );
}

/**
 * Collider of the model (what the player bumps into in the game, engine/physics): Auto = made by the generator
 * (trunks, logs, big mushrooms: capsules; rocks: convex hull; plants: none), or set by hand.
 */
function colliderSection(entry) {
  const c = entry.collider ?? { type: 'auto' };
  const set = (next) => {
    if (next.type === 'auto') delete entry.collider;
    else entry.collider = next;
    changed();
  };
  const about = {
    auto: 'made by the generator: trunks / logs / big mushroom stems = capsules, rocks = convex hull, plants = none',
    none: 'nothing: the player walks through it',
    capsule: 'one upright capsule at the origin (radius, height)',
    box: 'a box: the model bounds x fit',
    hull: 'convex hull of the whole model (max 32 corners)',
    mesh: 'the model\'s own triangles: exact, but slower to collide with',
  };
  return h(
    'div',
    { class: 'collider' },
    h('h3', null, 'Collider'),
    field(
      'type',
      h('select', { onchange: (e) => (set({ type: e.target.value }), renderParams()) }, ...COLLIDER_TYPES.map((t) => h('option', { value: t, selected: t === c.type }, t))),
      about[c.type],
    ),
    c.type === 'capsule' ? field('radius (m)', numberControl({ min: 0.02, max: 5, step: 0.01 }, c.radius ?? 0.3, (v) => set({ ...c, radius: v }))) : null,
    c.type === 'capsule' ? field('height (m)', numberControl({ min: 0.1, max: 40, step: 0.05 }, c.height ?? 2, (v) => set({ ...c, height: v }))) : null,
    c.type === 'box' ? field('fit', numberControl({ min: 0.1, max: 1.5, step: 0.05 }, c.fit ?? 0.9, (v) => set({ ...c, fit: v })), 'box = model bounds x this') : null,
  );
}

function field(label, control, title) {
  return h('div', { class: 'field', title }, h('label', null, label), control);
}

function numberControl(def, value, onChange) {
  const round = (v) => Math.round(Number(v) / def.step) * def.step;
  const range = /** @type {HTMLInputElement} */ (h('input', { type: 'range', min: def.min, max: def.max, step: def.step, value }));
  const box = /** @type {HTMLInputElement} */ (h('input', { type: 'number', min: def.min, max: def.max, step: def.step, value }));
  range.addEventListener('input', () => {
    box.value = range.value;
    onChange(round(range.value));
  });
  box.addEventListener('change', () => {
    const v = Math.min(def.max, Math.max(def.min, round(box.value)));
    box.value = range.value = String(v);
    onChange(v);
  });
  return h('div', { class: 'control' }, range, box);
}

function paramField(key, def, value, onChange) {
  let control;
  if (def.type === 'number') control = numberControl(def, value, onChange);
  else if (def.type === 'seed') control = h('div', { class: 'control' }, h('input', { type: 'number', min: 0, step: 1, value, onchange: (e) => onChange(Math.max(0, Math.round(Number(e.target.value)))) }));
  else if (def.type === 'choice') control = h('select', { onchange: (e) => onChange(e.target.value) }, ...def.options.map((o) => h('option', { value: o, selected: o === value }, o)));
  else {
    // texture: any texture of the library (cards and bark first), or none
    const opts = [...state.lib.textures].sort((a, b) => (a.use === 'object' ? 0 : 1) - (b.use === 'object' ? 0 : 1));
    control = h('select', { onchange: (e) => onChange(e.target.value) }, h('option', { value: '', selected: !value }, '(none)'), ...opts.map((t) => h('option', { value: t.id, selected: t.id === value }, t.id)));
  }
  return field(key, control, def.about);
}

let rebuildTimer = 0;
function changed() {
  clearTimeout(rebuildTimer);
  rebuildTimer = window.setTimeout(async () => {
    await refreshTextures();
    rebuildPreview();
    renderList();
    updateSaved();
  }, 60);
}

// ---------------------------------------------------------------- bar

function setupBar() {
  $('textures').onclick = () => run(generateTextures);
  $('export').onclick = () => run(exportSelected);
}

async function run(fn) {
  if (state.busy) return;
  state.busy = true;
  document.body.classList.add('busy');
  try {
    await fn();
  } catch (err) {
    console.error(err);
    setStatus(String(err.message ?? err), true);
  } finally {
    state.busy = false;
    document.body.classList.remove('busy');
  }
}

/** One model per line, like textures.json (diff-friendly). */
function formatModelsJson(recipe) {
  const lines = recipe.models.map((m) => '    ' + inline(m));
  return `{\n  "format": "gothic-models",\n  "version": ${recipe.version ?? 2},\n  "models": [\n${lines.join(',\n')}\n  ]\n}\n`;
}

async function saveRecipe() {
  await saveFile('recipes/models.json', formatModelsJson(state.recipe));
  state.savedHash = recipeHash(state.recipe);
  updateSaved();
  setStatus('Saved recipes/models.json.');
}

async function exportSelected() {
  const entries = state.recipe.models.filter((m) => state.selected.has(m.id));
  if (!entries.length) return setStatus('Select models to export first (checkboxes, or Select all).');
  const missing = [...new Set(entries.flatMap((e) => modelTextures(e)))].filter((t) => textureStatus(t) !== 'ok');
  if (missing.length) setStatus(`Note: textures ${missing.join(', ')} are not generated yet (the game shows their color). Use "Export Missing Textures".`);
  await saveRecipe();
  const manifest = await loadJsonOr('/assets/manifest.json', emptyManifest());
  const ids = entries.flatMap((e) => variantsOf(e).map((v) => v.id));
  const bake = (mesh, sphere) => baker.bake(mesh, sphere, state.surface);
  state.index = await exportModels(state.recipe, state.lib, ids, manifest, state.index, saveFile, bake, setStatus);
  await saveFile('assets/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  state.manifest = manifest;
  renderAll();
  setStatus(`Exported ${ids.length} model variant(s) to assets/models/. Run Build Geometry in the world editor to place them.`);
}

// ---------------------------------------------------------------- status

function renderAll(reframe = false) {
  renderList();
  renderParams();
  void rebuildPreview(reframe);
  updateSaved();
}

function updateSaved() {
  ctx.modifiedChanged();
}

function setStatus(text, error = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', error);
}
