// Texture lab: edit the project's texture recipes (recipes/textures.json), preview them live, and
// export selected / stale ones as PNGs (assets/textures/) + manifest entries. Mounted by the engine shell.

import { emptyManifest, recipeHash } from '@engine/io/manifest.js';
import { TextureGenerator } from '@gen/materials/generators.js';
import { exportTexture, textureExportStatus } from '@gen/materials/export.js';
import { SCHEMAS, resolveParams } from '@gen/materials/schemas.js';
import { validateTextures } from '@gen/recipes/validate.js';
import { formatTexturesJson } from '@gen/recipes/format.js';
import { h } from '@ui/dom.js';
import { loadJson, loadJsonOr, saveFile } from '@ui/files.js';
import { MODES, Preview } from './preview.js';
import viewHtml from './view.html?raw';
import './style.css';
import { selectAllRow } from '@ui/selectAll.js';

/** @type {HTMLElement} */
let root;
/** @type {import('../engine/main.js').ToolContext} */
let ctx;
const $ = (id) => /** @type {HTMLElement} */ (root.querySelector(`#${id}`));

const state = {
  /** @type {ReturnType<typeof selectAllRow> | null} "Select all" row at the top of the list */
  selectAll: null,
  /** the recipe file being edited */
  lib: /** @type {any} */ (null),
  /** recipe hash of each entry as last saved, to show "unsaved" */
  saved: new Map(),
  savedSize: 0,
  manifest: emptyManifest(),
  /** @type {Map<string, import('@gen/materials/generators.js').GeneratedTexture>} */
  generated: new Map(),
  /** @type {Map<string, { row: HTMLElement, thumb: HTMLCanvasElement, badges: HTMLElement, check: HTMLInputElement }>} */
  rows: new Map(),
  selected: new Set(),
  current: '',
  busy: false,
  view: { mode: 0, tiling: 2, lightAngle: 0.8, lightHeight: (35 * Math.PI) / 180, spin: true },
};

/** @type {TextureGenerator} */
let generator;
/** @type {Preview} */
let preview;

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
    { id: 'list', title: 'Textures', el: $('list'), cell: 'left', visible: true },
    { id: 'preview', title: 'Preview', el: $('preview-window'), cell: 'main', visible: true },
    { id: 'params', title: 'Parameters', el: $('params'), cell: 'right', visible: true },
  ], [
    { id: 'c-left', size: 0.22, rows: [{ id: 'left', size: 1 }] },
    { id: 'c-main', size: 0.53, rows: [{ id: 'main', size: 1 }] },
    { id: 'c-right', size: 0.25, rows: [{ id: 'right', size: 1 }] },
  ]);
  const gpu = ctx.gpu;
  generator = new TextureGenerator(gpu.device);
  preview = new Preview(gpu.device, /** @type {HTMLCanvasElement} */ ($('preview')));

  state.lib = await loadJson('/recipes/textures.json');
  state.manifest = await loadJsonOr('/assets/manifest.json', emptyManifest());
  markAllSaved();

  /** @type {HTMLSelectElement} */ ($('size')).value = String(state.lib.size);
  buildList();
  buildToolbar();
  buildPreviewControls();

  // generate everything once so every thumbnail shows the current recipe
  for (const t of state.lib.textures) regenerate(t.id, true);
  const remembered = ctx.uiState.current;
  select(state.lib.textures.some((t) => t.id === remembered) ? remembered : (state.lib.textures[0]?.id ?? ''));
  setStatus(`${state.lib.textures.length} textures loaded.`);

  let last = performance.now();
  const frame = (now) => {
    const dt = (now - last) / 1000;
    last = now;
    if (ctx.isActive()) {
      if (state.view.spin) state.view.lightAngle += dt * 0.6;
      preview.render(state.view);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return {
    save: async () => {
      await saveRecipe();
      setStatus('Saved recipes/textures.json.');
    },
    isModified: () => state.lib.size !== state.savedSize || state.lib.textures.some((t) => state.saved.get(t.id) !== recipeHash(t)) || state.saved.size !== state.lib.textures.length,
    // another tool's tab: free the GPU textures (the thumbnails are plain canvases and stay); back: the shown one again
    hide: () => {
      thumbQueue.clear();
      for (const id of [...state.generated.keys()]) dropGenerated(id);
      preview.show(null);
    },
    show: () => {
      if (state.current && !state.generated.has(state.current)) regenerate(state.current, false);
    },
  };
}

/** Free one generated texture pair (GPU). */
function dropGenerated(id) {
  const tex = state.generated.get(id);
  if (!tex) return;
  tex.a.destroy();
  tex.b.destroy();
  state.generated.delete(id);
}

// ---------------------------------------------------------------- generation

const entryById = (id) => state.lib.textures.find((t) => t.id === id);

/** Generate on the GPU (fast). Thumbnails are read back asynchronously. */
function regenerate(id, withThumb) {
  const entry = entryById(id);
  const tex = generator.generate(entry, state.lib.size, state.generated.get(id));
  state.generated.set(id, tex);
  if (id === state.current) preview.show(tex);
  if (withThumb) scheduleThumb(id);
}

const thumbQueue = new Set();
let thumbRunning = false;
function scheduleThumb(id) {
  thumbQueue.add(id);
  if (thumbRunning) return;
  thumbRunning = true;
  (async () => {
    while (thumbQueue.size) {
      const next = /** @type {string} */ (thumbQueue.values().next().value);
      thumbQueue.delete(next);
      const tex = state.generated.get(next);
      const row = state.rows.get(next);
      if (!tex || !row) continue;
      const { a } = await generator.read(tex);
      drawThumb(row.thumb, a, tex.size);
      // keep only the shown texture on the GPU (48 textures at 512² were ~100 MB); others are made again when selected
      if (next !== state.current && !thumbQueue.has(next)) dropGenerated(next);
    }
    thumbRunning = false;
  })();
}

const scratch = document.createElement('canvas');
function drawThumb(canvas, rgba, size) {
  scratch.width = scratch.height = size;
  const img = new ImageData(size, size);
  img.data.set(rgba);
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255; // alpha holds height: show color only
  const ctx = /** @type {CanvasRenderingContext2D} */ (scratch.getContext('2d'));
  ctx.putImageData(img, 0, 0);
  const tctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  tctx.drawImage(scratch, 0, 0, canvas.width, canvas.height);
}

// Live editing: regenerate at most once per frame while a slider is being dragged.
let pendingEdit = '';
function edited(id) {
  pendingEdit = id;
  refreshBadges(id);
  requestAnimationFrame(() => {
    if (!pendingEdit) return;
    const target = pendingEdit;
    pendingEdit = '';
    regenerate(target, true);
  });
}

// ---------------------------------------------------------------- status

function markAllSaved() {
  state.saved = new Map(state.lib.textures.map((t) => [t.id, recipeHash(t)]));
  state.savedSize = state.lib.size;
  ctx.modifiedChanged();
}

function statusOf(entry) {
  // the same check the model lab uses (gen/materials/export.js: generator + .ktx2 version)
  const exported = textureExportStatus(state.manifest, entry, state.lib.size);
  return { exported, unsaved: recipeHash(entry) !== state.saved.get(entry.id) };
}

function refreshBadges(id) {
  const entry = entryById(id);
  const row = state.rows.get(id);
  if (!entry || !row) return;
  const s = statusOf(entry);
  const label = { ok: 'Up to date', stale: 'Outdated', missing: 'Not exported' }[s.exported];
  row.badges.replaceChildren(h('span', { class: `badge ${s.exported}` }, label));
  if (s.unsaved) row.badges.append(h('span', { class: 'badge modified' }, 'Modified'));
  ctx.modifiedChanged();
}

function refreshAllBadges() {
  for (const t of state.lib.textures) refreshBadges(t.id);
}

function setStatus(text, isError = false) {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

// ---------------------------------------------------------------- list

function buildList() {
  const list = $('list');
  state.selectAll = selectAllRow((all) => setSelection(all ? state.lib.textures.map((t) => t.id) : []));
  list.replaceChildren(state.selectAll.el);
  state.rows.clear();
  let group = '';
  for (const t of state.lib.textures) {
    if (t.group !== group) {
      group = t.group;
      list.append(h('div', { class: 'group-title' }, group));
    }
    const check = /** @type {HTMLInputElement} */ (
      h('input', {
        type: 'checkbox',
        checked: state.selected.has(t.id),
        onclick: (e) => e.stopPropagation(),
        onchange: () => {
          if (check.checked) state.selected.add(t.id);
          else state.selected.delete(t.id);
          updateExportButton();
        },
      })
    );
    const thumb = /** @type {HTMLCanvasElement} */ (h('canvas', { width: 80, height: 80 }));
    const badges = h('div', { class: 'badges' });
    const row = h('div', { class: 'row', onclick: () => select(t.id) }, check, thumb, h('div', null, h('div', { class: 'name' }, t.id), badges));
    list.append(row);
    state.rows.set(t.id, { row, thumb, badges, check });
    refreshBadges(t.id);
  }
  updateExportButton();
}

function select(id) {
  state.current = id;
  ctx.saveUiState({ current: id });
  for (const [rid, r] of state.rows) r.row.classList.toggle('current', rid === id);
  if (id && !state.generated.has(id) && entryById(id)) regenerate(id, false);
  preview.show(state.generated.get(id) ?? null);
  buildParams();
}

function setSelection(ids) {
  state.selected = new Set(ids);
  for (const [id, r] of state.rows) r.check.checked = state.selected.has(id);
  updateExportButton();
}

function updateExportButton() {
  const n = state.selected.size;
  const btn = /** @type {HTMLButtonElement} */ ($('export'));
  btn.textContent = `Export Selected (${n})`;
  state.selectAll?.update(n, state.lib.textures.length);
  btn.disabled = n === 0 || state.busy;
}

// ---------------------------------------------------------------- parameter panel

function buildParams() {
  const panel = $('params');
  const entry = entryById(state.current);
  if (!entry) {
    panel.replaceChildren();
    return;
  }
  const schema = SCHEMAS[entry.generator];
  const params = resolveParams(entry.generator, entry.params);

  const set = (key, value) => {
    entry.params = { ...entry.params, [key]: value };
    edited(entry.id);
  };

  const generatorSelect = h(
    'select',
    {
      onchange: (e) => {
        // switch generator: keep the seed and any parameter the new generator also has
        const next = e.target.value;
        const kept = { seed: entry.params.seed };
        for (const k of Object.keys(SCHEMAS[next].params)) if (k in entry.params) kept[k] = entry.params[k];
        entry.generator = next;
        entry.params = kept;
        edited(entry.id);
        buildParams();
      },
    },
    ...Object.keys(SCHEMAS).map((g) => h('option', { value: g, selected: g === entry.generator }, g)),
  );

  const fields = Object.entries(schema.params).map(([key, def]) => field(key, def, params[key], (v) => set(key, v)));

  panel.replaceChildren(
    h('h2', null, entry.id),
    h('p', { class: 'about' }, schema.about),
    h('div', { class: 'field' }, h('label', null, 'group'), h('div', { class: 'control' }, h('span', null, entry.group))),
    h('div', { class: 'field' }, h('label', null, 'generator'), h('div', { class: 'control' }, generatorSelect)),
    ...fields,
    (entry.use ?? 'terrain') === 'terrain' ? foliageSection(entry) : null,
    h('div', { class: 'messages', id: 'messages' }),
  );
}

/**
 * Ground foliage of a terrain texture: where this texture is on the ground, the game grows these tufts in view, up to
 * 150 m from the camera (engine/render/foliagePass.js). Only the recipe changes (no texture to regenerate);
 * the world editor's Build Geometry copies the rules into world/layers.json.
 */
function foliageSection(entry) {
  const cards = state.lib.textures.filter((t) => t.generator === 'card').map((t) => t.id);
  const rules = entry.foliage ?? [];
  const changed = () => {
    if (!entry.foliage?.length) delete entry.foliage;
    refreshBadges(entry.id);
    buildParams();
  };
  const num = (value, min, max, step, onChange) => {
    const box = /** @type {HTMLInputElement} */ (h('input', { type: 'number', min, max, step, value, class: 'small-number' }));
    box.addEventListener('change', () => onChange(Math.min(max, Math.max(min, Number(box.value) || min))));
    return box;
  };
  const row = (r, k) =>
    h(
      'div',
      { class: 'foliage-rule' },
      h('select', { onchange: (e) => ((r.card = e.target.value), changed()) }, ...cards.map((c) => h('option', { value: c, selected: c === r.card }, c))),
      h('label', { title: 'tufts per square meter' }, 'per m² ', num(r.density, 0.01, 8, 0.05, (v) => ((r.density = v), changed()))),
      h('label', { title: 'height range in meters' }, 'height ', num(r.height[0], 0.05, 3, 0.05, (v) => ((r.height[0] = v), (r.height[1] = Math.max(r.height[1], v)), changed())), ' – ', num(r.height[1], 0.05, 3, 0.05, (v) => ((r.height[1] = v), (r.height[0] = Math.min(r.height[0], v)), changed()))),
      h('select', { title: 'tuft: upright crossed cards (grass, reeds); rosette: fronds leaning out from the center (ferns)', onchange: (e) => (e.target.value === 'rosette' ? (r.shape = 'rosette') : delete r.shape, changed()) }, h('option', { value: 'tuft', selected: r.shape !== 'rosette' }, 'tuft'), h('option', { value: 'rosette', selected: r.shape === 'rosette' }, 'rosette')),
      h('label', { title: 'grows only at lakes and rivers (the shore map from Build Geometry): reeds, cattails' }, h('input', { type: 'checkbox', checked: !!r.shore, onchange: (e) => (e.target.checked ? (r.shore = true) : delete r.shore, changed()) }), ' only near water'),
      h('button', { class: 'small', title: 'Remove this foliage', onclick: () => (entry.foliage.splice(k, 1), changed()) }, '✕'),
    );
  return h(
    'div',
    { class: 'foliage' },
    h('h3', null, 'Ground foliage'),
    h('p', { class: 'dim' }, 'Grows where this texture is on the ground, in view up to 150 m from the camera (full density up to 15 m, thinner beyond). Run Build Geometry in the world editor to use changes in the game.'),
    ...rules.map(row),
    rules.length < 4
      ? h('button', { onclick: () => ((entry.foliage = [...rules, { card: cards[0], density: 1, height: [0.3, 0.6] }]), changed()) }, '+ Add Foliage')
      : null,
  );
}

/** One control for one parameter, built from its definition in schemas.js. */
function field(key, def, value, onChange) {
  let control;
  if (def.type === 'seed') {
    const input = /** @type {HTMLInputElement} */ (h('input', { type: 'number', min: 0, step: 1, value }));
    input.addEventListener('change', () => onChange(Math.max(0, Math.floor(Number(input.value) || 0))));
    const dice = h('button', {
      title: 'pick a new seed (it is stored in the recipe, so the result stays reproducible)',
      onclick: () => {
        const s = Math.floor(Math.random() * 1_000_000);
        input.value = String(s);
        onChange(s);
      },
    }, 'new');
    control = h('div', { class: 'control' }, input, dice);
  } else if (def.type === 'color') {
    control = h('div', { class: 'control' }, h('input', { type: 'color', value, oninput: (e) => onChange(e.target.value) }), h('span', { class: 'dim' }, value));
    control.querySelector('input')?.addEventListener('input', (e) => (control.lastChild.textContent = /** @type {HTMLInputElement} */ (e.target).value));
  } else if (def.type === 'choice') {
    control = h(
      'div',
      { class: 'control' },
      h('select', { onchange: (e) => onChange(e.target.value) }, ...def.options.map((o) => h('option', { value: o, selected: o === value }, o))),
    );
  } else {
    const range = /** @type {HTMLInputElement} */ (h('input', { type: 'range', min: def.min, max: def.max, step: def.step, value }));
    const box = /** @type {HTMLInputElement} */ (h('input', { type: 'number', min: def.min, max: def.max, step: def.step, value }));
    const round = (v) => Number(Number(v).toFixed(6)); // avoid 0.30000000000000004 in the recipe
    range.addEventListener('input', () => {
      box.value = range.value;
      onChange(round(range.value));
    });
    box.addEventListener('change', () => {
      const v = Math.min(def.max, Math.max(def.min, Number(box.value)));
      box.value = range.value = String(v);
      onChange(round(v));
    });
    control = h('div', { class: 'control' }, range, box);
  }
  return h('div', { class: 'field' }, h('label', { title: key }, key), control);
}

// ---------------------------------------------------------------- toolbar: select / save / export

function buildToolbar() {

  $('size').onchange = (e) => {
    state.lib.size = Number(/** @type {HTMLSelectElement} */ (e.target).value);
    for (const t of state.lib.textures) regenerate(t.id, true);
    refreshAllBadges();
    setStatus(`Size changed to ${state.lib.size}: every texture is now outdated until exported again.`);
  };

  $('export').onclick = () => run(() => exportTextures([...state.selected]));
}

/** Runs one long action at a time and shows errors in the status line. */
async function run(fn) {
  if (state.busy) return;
  state.busy = true;
  updateExportButton();
  try {
    await fn();
  } catch (err) {
    console.error(err);
    setStatus(String(err.message ?? err), true);
  } finally {
    state.busy = false;
    updateExportButton();
  }
}

async function saveRecipe() {
  const v = validateTextures(state.lib);
  const box = root.querySelector('#messages');
  if (box) box.textContent = [...v.errors, ...v.warnings.map((w) => `warning: ${w}`)].join('\n');
  if (v.errors.length) throw new Error(`Recipe has ${v.errors.length} error(s), not saved:\n${v.errors.join('\n')}`);
  await saveFile('recipes/textures.json', formatTexturesJson(state.lib));
  markAllSaved();
  refreshAllBadges();
}

/**
 * Export = save the recipe, then for each texture: generate, read back, write both PNGs, and
 * record it in the manifest (so it no longer shows as stale).
 */
async function exportTextures(ids) {
  await saveRecipe();
  // re-read the manifest right before writing it: other tools may have added entries meanwhile
  const manifest = await loadJsonOr('/assets/manifest.json', emptyManifest());
  const size = state.lib.size;
  let done = 0;
  for (const id of ids) {
    const entry = entryById(id);
    setStatus(`Exporting ${id} (${done + 1}/${ids.length})…`);
    state.generated.set(id, await exportTexture(generator, entry, size, manifest, saveFile, state.generated.get(id)));
    done++;
  }
  await saveFile('assets/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  state.manifest = manifest;
  refreshAllBadges();
  setStatus(`Exported ${done} texture(s) to assets/textures/.`);
}

// ---------------------------------------------------------------- preview controls

function buildPreviewControls() {
  const modes = $('modes');
  const buttons = MODES.map((m, i) =>
    h('button', {
      class: i === state.view.mode ? 'active' : '',
      onclick: () => {
        state.view.mode = i;
        buttons.forEach((b, j) => b.classList.toggle('active', j === i));
      },
    }, m),
  );
  modes.replaceChildren(...buttons);

  $('tiling').oninput = (e) => (state.view.tiling = Number(/** @type {HTMLInputElement} */ (e.target).value));
  $('light-height').oninput = (e) => (state.view.lightHeight = (Number(/** @type {HTMLInputElement} */ (e.target).value) * Math.PI) / 180);
  const spin = /** @type {HTMLInputElement} */ ($('light-spin'));
  spin.onchange = () => (state.view.spin = spin.checked);

  // drag on the preview: the light comes from the direction of the pointer, seen from the center
  const canvas = $('preview');
  let dragging = false;
  const aim = (e) => {
    const r = canvas.getBoundingClientRect();
    state.view.lightAngle = Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2));
  };
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    state.view.spin = spin.checked = false;
    canvas.setPointerCapture(e.pointerId);
    aim(e);
  });
  canvas.addEventListener('pointermove', (e) => dragging && aim(e));
  canvas.addEventListener('pointerup', () => (dragging = false));
}
