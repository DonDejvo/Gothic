// Editor state shared by the map, the panels and the toolbar, plus undo/redo.
//
// Every change to world.json goes through edit(): it saves a snapshot first, so undo can restore it.
// Dragging calls beginDrag() once and then edit(..., { coalesce: true }) on every mouse move, so a
// whole drag is one undo step.

const MAX_UNDO = 200;

export const store = {
  /** content/recipes/world.json being edited */
  world: /** @type {any} */ (null),
  types: /** @type {any} */ (null),
  textures: /** @type {any} */ (null),
  /** exported model variants (assets/models/models.json): id, group, bounds (model space), interior (buildings) */
  models: /** @type {{ id: string, group?: string, bounds: number[], interior?: any }[]} */ ([]),
  /** furnishing rules per model group (recipes/models.json "furnish"), for placed buildings */
  furnish: /** @type {Record<string, any[]>} */ ({}),
  /** the model picked last for a placed model (the next one placed starts with it) */
  lastModel: '',

  /**
   * What is selected. part = a piece of the object (vertex, height point, cave node).
   * @type {null | { kind: 'area' | 'line' | 'cave' | 'light' | 'player' | 'empty' | 'model' | 'collection', id: string, part?: { type: 'vertex' | 'height' | 'node', index: number } }}
   */
  selection: null,

  /**
   * Current map tool.
   * @type {{ name: 'select' } | { name: 'draw', kind: 'area' | 'line', points: number[][] } | { name: 'addHeight' | 'addNode' | 'addEntrance' | 'connect' | 'placeCave' }}
   */
  tool: { name: 'select' },

  /** What the left mouse button does on the map: Q select, W move, E rotate, R scale. */
  xtool: /** @type {'select' | 'move' | 'rotate' | 'scale' | 'pivot'} */ ('select'),

  /** Multi-selection (see geometry.js for the key format). Each mode keeps its own set. */
  selMode: /** @type {'object' | 'edge' | 'vertex'} */ ('object'),
  selObjects: new Set(),
  selEdges: new Set(),
  selVertices: new Set(),
  /** custom pivot for rotate/scale; null = center of the selection */
  pivot: /** @type {null | number[]} */ (null),

  /** object ids whose children are folded away in the hierarchy list (editor-only, not saved) */
  collapsed: new Set(),


  /**
   * Current terrain shown in the editor: loaded from content/assets or just generated.
   * @type {null | { heights: Float32Array, splat: Uint32Array, size: number, splatSize: number, heightmap: import('@engine/world/heightmap.js').Heightmap }}
   */
  terrain: null,

  undo: /** @type {string[]} */ ([]),
  redo: /** @type {string[]} */ ([]),
  /** @type {Set<(what: 'world' | 'selection' | 'tool' | 'terrain') => void>} */
  listeners: new Set(),
};

export function emit(what) {
  for (const l of store.listeners) l(what);
}

/**
 * @param {(world: any) => void} fn
 * @param {{ coalesce?: boolean }} [options]
 */
export function edit(fn, { coalesce = false } = {}) {
  if (!coalesce) pushUndo();
  fn(store.world);
  if (!coalesce) {
    hooks.settle();
    hooks.prune();
  }
  emit('world');
}

export function beginDrag() {
  pushUndo();
}

function pushUndo() {
  store.undo.push(JSON.stringify(store.world));
  if (store.undo.length > MAX_UNDO) store.undo.shift();
  store.redo = [];
}

export function undo() {
  const prev = store.undo.pop();
  if (!prev) return;
  store.redo.push(JSON.stringify(store.world));
  store.world = JSON.parse(prev);
  fixSelection();
  emit('world');
}

export function redo() {
  const next = store.redo.pop();
  if (!next) return;
  store.undo.push(JSON.stringify(store.world));
  store.world = JSON.parse(next);
  fixSelection();
  emit('world');
}

/** @param {typeof store.selection} sel */
export function select(sel) {
  store.selection = sel;
  emit('selection');
}

/** @param {typeof store.tool} tool */
export function setTool(tool) {
  store.tool = tool;
  emit('tool');
}

const LISTS = { area: 'areas', line: 'lines', cave: 'caves', light: 'lights', player: 'players', empty: 'empties', model: 'models', collection: 'collections' };

/** The list an object kind lives in (world.areas, world.lines, ...). */
export function listOf(kind) {
  const key = LISTS[kind];
  store.world[key] ??= [];
  return store.world[key];
}

export function find(kind, id) {
  return listOf(kind).find((o) => o.id === id);
}

export function selected() {
  return store.selection ? find(store.selection.kind, store.selection.id) : undefined;
}

/** First free id like "area_3" (ids are unique across all objects). */
export function uniqueId(prefix) {
  const used = new Set(Object.values(LISTS).flatMap((k) => (store.world[k] ?? []).map((o) => o.id)));
  for (let i = 1; ; i++) if (!used.has(`${prefix}_${i}`)) return `${prefix}_${i}`;
}

/**
 * prune: after undo/redo and edits, lets geometry.js drop selected keys that no longer exist.
 * settle: after a finished edit (not during a drag), e.g. re-aligns light heights (map.js).
 */
export const hooks = { prune: () => {}, settle: () => {} };

/** After undo/redo the selected object or part may no longer exist. */
function fixSelection() {
  hooks.prune();
  const s = store.selection;
  if (!s) return;
  const obj = find(s.kind, s.id);
  if (!obj) store.selection = null;
  else if (s.part) {
    const arr = partArray(obj, s.part.type);
    if (!arr || s.part.index >= arr.length) store.selection = { kind: s.kind, id: s.id };
  }
}

export function partArray(obj, type) {
  return { vertex: obj.polygon ?? obj.points, height: obj.heights, node: obj.nodes }[type];
}
