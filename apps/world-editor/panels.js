// Left: the hierarchy (every object, children indented under their parent, foldable) + one "+ Add"
// menu + problems. Right: properties of the selection.

import { h } from '@ui/dom.js';
import { validateWorld } from '@gen/recipes/validate.js';
import { edit, find, listOf, select, selected, setTool, store, uniqueId } from './store.js';
import { deleteActive, selectWhole, sharpState, toggleSharp } from './map.js';
import { allObjects, modeSet, objectKey, withDescendants } from './geometry.js';
import { HAS_HEIGHT, anchorOf, currentOffset, followsParent, heightParent, offsetOf, terrainAt } from './parentHeight.js';
import { LAKE_DEFAULTS, RIVER_DEFAULTS } from '@gen/water/water.js';

/** Every object kind: name in the UI + what "+ Add" says about it. */
const KINDS = [
  { kind: 'area', title: 'Area', hint: 'terrain type + height points; later ones are drawn on top' },
  { kind: 'line', title: 'Path / river', hint: 'a line on the terrain' },
  { kind: 'cave', title: 'Cave', hint: 'click where the first chamber should be' },
  { kind: 'light', title: 'Light', hint: 'static, baked' },
  { kind: 'player', title: 'Player start', hint: 'where the game (and ▶ Play) starts; only one' },
  { kind: 'empty', title: 'Empty', hint: 'just a position: parent things to it to move them together' },
  { kind: 'model', title: 'Model', hint: 'a house, barn, mill, fence, prop... placed by hand' },
  { kind: 'collection', title: 'Collection', hint: 'a folder to group similar objects; no position' },
];
const TITLE = Object.fromEntries(KINDS.map((k) => [k.kind, k.title]));

/**
 * @param {HTMLElement} listEl
 * @param {HTMLElement} propsEl
 * @param {{ map: import('./map.js').MapView, onStatus: (s: string) => void }} ctx
 */
export function setupPanels(listEl, propsEl, ctx) {
  const render = (what) => {
    if (what === 'tool') return;
    renderList(listEl, ctx);
    renderProps(propsEl, ctx);
  };
  store.listeners.add(render);
  render('world');
}

// ---------------------------------------------------------------- hierarchy

let menuOpen = false;

function renderList(el, ctx) {
  const objects = allObjects();
  const ids = new Set(objects.map(({ o }) => o.id));
  /** @type {Map<string | null, { kind: string, o: any }[]>} children by parent id (null = top level) */
  const children = new Map();
  for (const entry of objects) {
    const p = entry.o.parent && ids.has(entry.o.parent) ? entry.o.parent : null;
    if (!children.has(p)) children.set(p, []);
    children.get(p).push(entry);
  }
  // collections first, then the rest in kind order (areas, lines, ...), each kind in file order
  const order = (list) => [...list].sort((a, b) => (a.kind === 'collection' ? 0 : 1) - (b.kind === 'collection' ? 0 : 1));

  const rows = [];
  const add = (entry, depth, seen) => {
    if (seen.has(entry.o.id)) return; // cycle guard
    seen.add(entry.o.id);
    const kids = children.get(entry.o.id) ?? [];
    rows.push(row(entry, depth, kids.length, ctx));
    if (kids.length && !store.collapsed.has(entry.o.id)) for (const k of order(kids)) add(k, depth + 1, seen);
  };
  const seen = new Set();
  for (const e of order(children.get(null) ?? [])) add(e, 0, seen);

  const parentNote = store.selection ? `new objects go under ${store.selection.id}` : 'nothing selected: new objects are top-level';
  const header = h(
    'div',
    { class: 'section-title' },
    h('span', null, `Objects ${objects.length}`),
    h(
      'span',
      { class: 'row-buttons tight' },
      h('button', { class: `small${menuOpen ? ' active' : ''}`, onclick: () => ((menuOpen = !menuOpen), renderList(el, ctx)) }, '+ Add'),
    ),
  );
  const menu = menuOpen
    ? h(
        'div',
        { class: 'add-menu' },
        h('div', { class: 'hint' }, parentNote),
        ...KINDS.map(({ kind, title, hint }) => {
          const disabled = kind === 'player' && listOf('player').length > 0;
          return h(
            'button',
            {
              class: 'add-item',
              disabled,
              title: disabled ? 'there is already a player start' : hint,
              onclick: () => {
                menuOpen = false;
                startAdd(kind, ctx);
              },
            },
            h('span', null, title),
            h('span', { class: 'dim' }, hint),
          );
        }),
      )
    : null;

  const v = validateWorld(store.world, store.types);
  const problems = h(
    'section',
    { class: 'problems' },
    h('div', { class: 'section-title' }, h('span', null, `Problems (${v.errors.length + v.warnings.length})`)),
    ...v.errors.map((m) => h('div', { class: 'problem error' }, m)),
    ...v.warnings.map((m) => h('div', { class: 'problem warning' }, m)),
  );
  el.replaceChildren(header, ...(menu ? [menu] : []), h('section', { class: 'tree' }, ...rows), problems);
}

function row({ kind, o }, depth, childCount, ctx) {
  const sel = store.selection;
  const active = (sel?.kind === kind && sel.id === o.id) || (store.selMode === 'object' && store.selObjects.has(objectKey(kind, o.id)));
  const folded = store.collapsed.has(o.id);
  const toggle = childCount
    ? h(
        'span',
        {
          class: 'fold',
          title: folded ? `show ${childCount} child object(s)` : 'hide the children',
          onclick: (e) => {
            e.stopPropagation();
            if (folded) store.collapsed.delete(o.id);
            else store.collapsed.add(o.id);
            renderList(/** @type {HTMLElement} */ (e.target.closest('.objects')), ctx);
          },
        },
        folded ? '▸' : '▾',
      )
    : h('span', { class: 'fold' });
  return h(
    'div',
    {
      class: `item${active ? ' active' : ''}`,
      style: `padding-left:${6 + depth * 14}px`,
      onclick: () => {
        // picking from the list is picking objects: switch to object mode first
        if (store.selMode !== 'object') ctx.map.setSelMode('object');
        selectWhole(kind, o.id);
      },
    },
    toggle,
    h('span', { class: 'item-name' }, o.id),
    h('span', { class: 'dim' }, kind === 'area' || kind === 'line' ? o.type : TITLE[kind].toLowerCase()),
    folded ? h('span', { class: 'dim' }, `+${childCount}`) : null,
  );
}

/** "+ Add": the selected object (if any) becomes the new object's parent. */
function startAdd(kind, ctx) {
  const parent = store.selection?.id;
  const under = parent ? ` (it will belong to ${parent})` : '';
  if (parent) store.collapsed.delete(parent); // show the new child
  if (kind === 'area' || kind === 'line') {
    ctx.map.startDraw(kind, parent);
    ctx.onStatus(`New ${TITLE[kind].toLowerCase()}${under}: click to place points. Enter or clicking the first point finishes. Esc cancels.`);
  } else if (kind === 'collection') {
    const id = uniqueId('collection');
    edit(() => listOf('collection').push({ id, ...(parent ? { parent } : {}) }));
    selectWhole('collection', id);
    ctx.onStatus(`Created ${id}${under}. Put objects in it with their "parent" field (Hierarchy).`);
  } else {
    const tool = { cave: 'placeCave', light: 'placeLight', player: 'placePlayer', empty: 'placeEmpty', model: 'placeModel' }[kind];
    setTool({ name: tool, parent });
    ctx.onStatus(`New ${TITLE[kind].toLowerCase()}${under}: click on the map where it should be.`);
  }
}

// ---------------------------------------------------------------- properties

function renderProps(el, ctx) {
  const obj = selected();
  const sel = store.selection;
  const count = modeSet().size;
  const summary =
    count > 1
      ? h(
          'div',
          { class: 'multi' },
          `${count} ${{ object: 'objects', edge: 'edges', vertex: 'vertices' }[store.selMode]} selected. `,
          h('span', { class: 'dim' }, 'W / E / R: move, rotate, scale tool (Q back to select). The properties below are for the last one you clicked.'),
        )
      : null;
  if (!sel || !obj) {
    el.replaceChildren(...[summary, ...worldProps(ctx)].filter(Boolean));
    return;
  }
  const parts = [...{ area: areaProps, line: lineProps, cave: caveProps, light: lightProps, player: playerProps, empty: emptyProps, model: modelProps, collection: collectionProps }[sel.kind](obj, ctx), ...parentFields(obj, sel.kind, ctx)];
  el.replaceChildren(
    ...[summary, h('h2', null, `${sel.kind}: ${obj.id}`)].filter(Boolean),
    ...parts.filter(Boolean),
    h('div', { class: 'row-buttons' }, h('button', { class: 'danger', onclick: () => deleteActive(ctx.onStatus, { whole: true }) }, `Delete ${sel.kind}`)),
  );
}

/** A labeled control. */
function field(label, control, title) {
  return h('label', { class: 'field', title }, h('span', null, label), control);
}

function num(value, onChange, { step = 1, min, max } = {}) {
  return h('input', {
    type: 'number',
    step,
    min,
    max,
    value,
    onchange: (e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v)) onChange(v);
    },
  });
}

function text(value, onChange) {
  return h('input', { type: 'text', value, onchange: (e) => onChange(e.target.value.trim()) });
}

function typeSelect(value, onChange) {
  return h(
    'select',
    { onchange: (e) => onChange(e.target.value) },
    ...store.types.types.map((t) => h('option', { value: t.id, selected: t.id === value }, t.id)),
  );
}

function lightProps(l, ctx) {
  statusFn = ctx.onStatus;
  return [
    renameField(l, 'light'),
    field('color', h('input', { type: 'color', value: l.color, onchange: (e) => edit(() => (l.color = e.target.value)) })),
    field('intensity', num(l.intensity, (v) => edit(() => (l.intensity = Math.max(0, v))), { step: 0.1 })),
    field('range (m)', num(l.range, (v) => edit(() => (l.range = Math.max(0.5, v))), { step: 0.5 }), 'no light beyond this distance'),
    h('p', { class: 'dim' }, 'Static light: baked into the terrain light map and the cave meshes (no shadows yet). Build Lighting (top bar) to update the game.'),
  ];
}

function playerProps(pl, ctx) {
  statusFn = ctx.onStatus;
  return [
    renameField(pl, 'player'),
    field('facing yaw (°)', num(pl.yaw ?? 0, (v) => edit(() => (pl.yaw = ((Math.round(v) % 360) + 360) % 360))), '0 = north (up on the map), 90 = east; rotate (E) turns it too'),
    h('p', { class: 'dim' }, 'Where the player (camera) starts: y = the feet, the eyes are 1.7 m higher. Saved with the recipe; the game reads it from content/assets/world/player.json.'),
  ];
}

function modelProps(m, ctx) {
  statusFn = ctx.onStatus;
  // groups first (a variant picked per object), then single variants
  const groups = [...new Set(store.models.map((x) => x.group ?? x.id))];
  const ids = store.models.map((x) => x.id).filter((id) => !groups.includes(id));
  const options = [...groups, ...ids];
  if (!options.includes(m.model)) options.unshift(m.model);
  return [
    renameField(m, 'model'),
    field(
      'model',
      h('select', { onchange: (e) => edit(() => (m.model = store.lastModel = e.target.value)) }, ...options.map((id) => h('option', { value: id, selected: id === m.model }, id))),
      'a group (each placed object gets one of its variants) or one variant; Export in the model lab to see new ones here',
    ),
    field('facing yaw (°)', num(m.yaw ?? 0, (v) => edit(() => (m.yaw = ((Math.round(v) % 360) + 360) % 360))), 'where its front (doorway) faces: 0 = north (up on the map), 90 = east; rotate (E) turns it too'),
    field('scale', num(m.scale ?? 1, (v) => edit(() => (m.scale = Math.max(0.1, Math.round(v * 100) / 100))), { step: 0.05 })),
    h('p', { class: 'dim' }, 'Stands on the highest ground under it (Build Geometry). Buildings get furnished inside by the rules of their model (models.json "furnish"); trees and grass keep out of them.'),
  ];
}

function emptyProps(em, ctx) {
  statusFn = ctx.onStatus;
  return [renameField(em, 'empty'), h('p', { class: 'dim' }, 'Only a position. Objects parented to it move / rotate / scale with it; the game ignores it.')];
}

function collectionProps(c, ctx) {
  statusFn = ctx.onStatus;
  const n = withDescendants(c.id).size - 1;
  return [
    renameField(c, 'collection'),
    h('p', { class: 'dim' }, `A folder for grouping (${n} object(s) inside). No shape or position: selecting it selects its contents for move / rotate / scale. On the map its members count as top-level objects. The game ignores it.`),
  ];
}

/** Height controls for objects with a height: "y follows parent" (+ offset) or y by hand. */
function heightFields(obj, kind) {
  if (!HAS_HEIGHT.has(kind)) {
    return [field('y follows parent', h('input', { type: 'checkbox', disabled: true }), kind === 'collection' ? 'a collection has no position, so no height' : 'this object is a flat 2D shape on the ground: it has no height of its own')];
  }
  const follows = followsParent(kind, obj);
  const hp = heightParent(obj);
  const parentKind = hp?.kind;
  const y = anchorOf(kind, obj)?.y;
  const yWhat = kind === 'cave' ? 'height y of the first chamber (the whole cave moves)' : 'height y';
  const box = field(
    'y follows parent',
    h('input', {
      type: 'checkbox',
      checked: follows,
      disabled: !hp,
      onchange: (e) =>
        edit(() => {
          if (e.target.checked) {
            delete obj.yFromParent;
            // keep the object where it is: its current height above the parent becomes the offset
            const off = currentOffset(kind, obj, terrainAt);
            if (Number.isFinite(off)) obj.yOffset = off;
          } else obj.yFromParent = false;
        }),
    }),
    hp
      ? 'on: y is set automatically from the parent after every move: parent height here + offset (cave parent: its closest tunnel/chamber point; area/line parent: the ground; light/player parent: its y)'
      : 'needs a parent with a height (choose one above; a collection alone has none)',
  );
  if (follows) {
    return [
      box,
      field('offset above parent (m)', num(offsetOf(kind, obj, parentKind), (v) => edit(() => (obj.yOffset = v)), { step: 0.25 }), 'negative = below (e.g. a cave under an area)'),
      field(yWhat, h('span', null, `${y} m`), 'set automatically (y follows parent)'),
    ];
  }
  if (kind === 'cave') return [box]; // chamber heights are edited per chamber
  const ground = Math.round(terrainAt(obj.p[0], obj.p[2]) * 10) / 10;
  return [
    box,
    field(yWhat + ' (m)', num(obj.p[1], (v) => edit(() => (obj.p = [obj.p[0], v, obj.p[2]])), { step: 0.5 }), 'absolute height in meters'),
    Number.isFinite(ground) ? h('span', { class: 'dim' }, `ground here: ${ground} m`) : null,
  ];
}

/** Parent picker (any object can belong to another one) + the list of children. */
function parentFields(obj, kind, ctx) {
  const excluded = withDescendants(obj.id); // no cycles: not itself, not one of its own children
  const options = allObjects().filter(({ o }) => !excluded.has(o.id));
  const children = allObjects().filter(({ o }) => o.parent === obj.id);
  return [
    h('h3', null, 'Hierarchy'),
    field(
      'parent',
      h(
        'select',
        {
          onchange: (e) =>
            edit(() => {
              if (e.target.value) obj.parent = e.target.value;
              else delete obj.parent;
              delete obj.yOffset;
              // new parent: a light takes the default offset (1.75 m, in a cave 0 = the center
              // line); anything else stays where it is (its current height above the new parent)
              if (obj.parent && kind !== 'light' && HAS_HEIGHT.has(kind)) {
                const off = currentOffset(kind, obj, terrainAt);
                if (Number.isFinite(off)) obj.yOffset = off;
              }
            }),
        },
        h('option', { value: '', selected: !obj.parent }, '(none)'),
        ...options.map(({ kind: k, o }) => h('option', { value: o.id, selected: obj.parent === o.id }, `${o.id} (${k})`)),
      ),
      'moving / rotating / scaling the parent in object mode moves this object too',
    ),
    ...heightFields(obj, kind),
    children.length
      ? h('div', { class: 'row-buttons' }, h('span', { class: 'dim' }, 'children:'), ...children.map(({ kind: k, o }) => h('button', { class: 'small', onclick: () => selectWhole(k, o.id) }, o.id)))
      : null,
  ].filter(Boolean);
}

/** Rename an object; ids must stay unique across all objects. */
function renameField(obj, kind) {
  return field(
    'id',
    text(obj.id, (v) => {
      if (!/^[a-z0-9_]+$/.test(v)) return alertStatus('ids: lowercase letters, digits and _ only');
      if (KINDS.some((k) => find(k.kind, v))) return alertStatus(`"${v}" is already used`);
      const old = obj.id;
      edit(() => {
        for (const { o } of allObjects()) if (o.parent === obj.id) o.parent = v;
        obj.id = v;
      });
      if (store.collapsed.delete(old)) store.collapsed.add(v);
      selectWhole(kind, v);
    }),
  );
}

let statusFn = (s) => console.warn(s);
function alertStatus(msg) {
  statusFn(msg);
}

function worldProps(ctx) {
  statusFn = ctx.onStatus;
  return [
    h('h2', null, 'World'),
    field('seed', num(store.world.seed, (v) => edit((w) => (w.seed = Math.floor(v)))), 'changes all detail noise'),
    h(
      'div',
      { class: 'help' },
      h('p', null, 'The left mouse button does what the active tool does. The right mouse button always pans, the wheel zooms.'),
      h(
        'ul',
        null,
        h('li', null, 'Tools: Q select, W move, E rotate, R scale, D pivot (the left mouse does what the tool does)'),
        h('li', null, 'Cave chamber selected: T extrudes a new chamber + tunnel from it (follows the mouse, click places it, Esc cancels)'),
        h('li', null, 'What gets selected: 1 objects, 2 edges, 3 vertices'),
        h('li', null, 'Select: click, or drag a rectangle. Shift adds, Ctrl removes. Objects are picked by their closest edge'),
        h('li', null, 'Move / rotate / scale: drag anywhere. X / Z lock an axis, Ctrl snaps, Esc cancels'),
        h('li', null, 'The ring with a cross is the pivot for rotate / scale: D (pivot tool) places it, C puts it back in the center'),
        h('li', null, 'A: select all, Alt+A or Esc: select none'),
        h('li', null, 'T (edge mode, an edge selected): insert a point on it, moving with the mouse; click / Enter keeps it, Esc cancels. Delete: remove the selection'),
        h('li', null, 'Area outlines and paths are smooth curves through their points. V (vertex mode): selected points become sharp corners, or smooth again'),
        h('li', null, 'Ctrl+Z / Ctrl+Y: undo / redo'),
      ),
    ),
  ];
}

function areaProps(a, ctx) {
  statusFn = ctx.onStatus;
  const list = listOf('area');
  const i = list.indexOf(a);
  const move = (d) =>
    edit(() => {
      list.splice(i, 1);
      list.splice(i + d, 0, a);
    });
  const sel = store.selection;
  const activeH = sel?.part?.type === 'height' && sel.id === a.id ? sel.part.index : -1;
  const hp = a.heights[activeH];
  const setH = (c, v) => edit(() => (a.heights[activeH] = a.heights[activeH].map((x, j) => (j === c ? v : x))));
  return [
    // the clicked height point first (a big area can have hundreds of them in the table below)
    hp
      ? h(
          'div',
          { class: 'selected-point' },
          h('h3', null, `Height point ${activeH + 1} of ${a.heights.length}`),
          field('height (m)', num(hp[2], (v) => setH(2, v), { step: 0.5 }), 'absolute height of the ground here'),
          field('x', num(hp[0], (v) => setH(0, v))),
          field('z', num(hp[1], (v) => setH(1, v))),
        )
      : null,
    renameField(a, 'area'),
    field('terrain type', typeSelect(a.type, (v) => edit(() => (a.type = v)))),
    field('edge (m)', num(a.edge, (v) => edit(() => (a.edge = Math.max(0, v)))), 'width of the blend with neighbouring areas: small = cliff, large = gentle slope'),
    h(
      'div',
      { class: 'row-buttons' },
      h('span', { class: 'dim' }, `draw order ${i + 1}/${list.length}`),
      h('button', { class: 'small', disabled: i === 0, onclick: () => move(-1), title: 'draw earlier (below others)' }, '▲'),
      h('button', { class: 'small', disabled: i === list.length - 1, onclick: () => move(1), title: 'draw later (on top)' }, '▼'),
    ),
    sharpField('area', a),
    detailFields(a),
    waterFields(a, 'area'),
    h('h3', null, 'Height points'),
    h(
      'table',
      { class: 'grid' },
      h('tr', null, h('th', null, 'x'), h('th', null, 'z'), h('th', null, 'height'), h('th', null, '')),
      ...a.heights.map((p, k) =>
        h(
          'tr',
          { class: k === activeH ? 'active' : '', onclick: (e) => !e.target.closest('input, select, button') && select({ kind: 'area', id: a.id, part: { type: 'height', index: k } }) },
          ...[0, 1, 2].map((c) => h('td', null, num(p[c], (v) => edit(() => (a.heights[k] = a.heights[k].map((x, j) => (j === c ? v : x)))), { step: c === 2 ? 0.5 : 1 }))),
          h('td', null, h('button', { class: 'small', disabled: a.heights.length <= 1, onclick: () => edit(() => a.heights.splice(k, 1)) }, '✕')),
        ),
      ),
    ),
    h(
      'div',
      { class: 'row-buttons' },
      h('button', {
        onclick: () => {
          setTool({ name: 'addHeight' });
          ctx.onStatus('Click inside the area to add height points (height taken from the current ground). Esc to stop.');
        },
      }, '+ height point (click on map)'),
    ),
  ];
}

function detailFields(o) {
  const own = !!o.detail;
  const type = store.types.types.find((t) => t.id === o.type);
  const d = o.detail ?? type?.detail ?? { amplitude: 0, scale: 10 };
  return h(
    'div',
    { class: 'sub' },
    field(
      'own detail bumps',
      h('input', {
        type: 'checkbox',
        checked: own,
        onchange: (e) => edit(() => (e.target.checked ? (o.detail = { ...d }) : delete o.detail)),
      }),
      'off = use the terrain type\'s detail',
    ),
    own ? field('amplitude (m)', num(d.amplitude, (v) => edit(() => (o.detail.amplitude = Math.max(0, v))), { step: 0.1 })) : null,
    own ? field('scale (m)', num(d.scale, (v) => edit(() => (o.detail.scale = Math.max(0.5, v))))) : null,
  );
}

/**
 * Water on an area (lake: flat surface at a height) or a line (river: follows the bed, flows).
 * Built with everything else by Build geometry (gen/water/water.js).
 */
function waterFields(o, kind) {
  const on = !!o.water;
  const w = o.water;
  const lake = kind === 'area';
  const set = (k, v) => edit(() => (o.water[k] = v));
  const defaults = () =>
    lake
      ? { ...LAKE_DEFAULTS, height: Math.round(Math.max(...o.heights.map((p) => p[2])) + 1) } // just above the highest height point
      : { ...RIVER_DEFAULTS };
  return h(
    'div',
    { class: 'sub' },
    field(
      lake ? 'water (lake)' : 'water (river)',
      h('input', { type: 'checkbox', checked: on, onchange: (e) => edit(() => (e.target.checked ? (o.water = defaults()) : delete o.water)) }),
      lake
        ? 'a flat water surface over the area; it reaches a bit past the border, the ground hides the rest (= the shore)'
        : 'water along the line, following its bed downhill; steep drops become waterfalls',
    ),
    on && lake ? field('water height (m)', num(w.height, (v) => set('height', v), { step: 0.1 }), 'absolute height of the surface; the ground under it should be lower') : null,
    on && lake ? field('waves 0..1', num(w.waves, (v) => set('waves', Math.min(1, Math.max(0, v))), { step: 0.05 }), '0 = calm mirror, 1 = windy (only the lighting moves, the surface stays flat)') : null,
    on && !lake ? field('depth (m)', num(w.depth, (v) => set('depth', Math.max(0.1, v)), { step: 0.1 }), 'water surface above the river bed (keep it below carve, so the banks hold it)') : null,
    on && !lake ? field('speed (m/s)', num(w.speed, (v) => set('speed', Math.max(0, v)), { step: 0.1 }), 'how fast the surface flows; faster = rougher') : null,
    on && !lake
      ? field(
          'flow direction',
          h(
            'select',
            { onchange: (e) => set('reverse', e.target.value === 'reverse') },
            h('option', { value: 'forward', selected: !w.reverse }, 'first point → last'),
            h('option', { value: 'reverse', selected: !!w.reverse }, 'last point → first'),
          ),
          'arrows on the map show it',
        )
      : null,
  );
}

/** "Sharp corner" for the selected points of this area / line (vertex mode); nothing when none are selected. */
function sharpField(kind, o) {
  const prefix = `${kind}/${o.id}/`;
  if (![...store.selVertices].some((k) => k.startsWith(prefix))) return null;
  const st = sharpState();
  const box = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', checked: st.all, onchange: (e) => toggleSharp(e.target.checked) }));
  box.indeterminate = st.some && !st.all;
  return field(`sharp corner (V)`, box, `${st.count} selected point(s): on = a corner, the outline arrives and leaves straight; off = smooth curve through the point`);
}

function lineProps(l, ctx) {
  statusFn = ctx.onStatus;
  return [
    renameField(l, 'line'),
    field('terrain type', typeSelect(l.type, (v) => edit(() => (l.type = v)))),
    field('width (m)', num(l.width, (v) => edit(() => (l.width = Math.max(0.5, v))), { step: 0.5 })),
    field('edge (m)', num(l.edge, (v) => edit(() => (l.edge = Math.max(0, v))), { step: 0.5 }), 'blend width on each side'),
    field('flatten 0..1', num(l.flatten, (v) => edit(() => (l.flatten = Math.min(1, Math.max(0, v)))), { step: 0.1 }), '1 = level across, like a road'),
    field('carve (m)', num(l.carve, (v) => edit(() => (l.carve = v)), { step: 0.1 }), 'how deep the line is sunk into the ground'),
    waterFields(l, 'line'),
    sharpField('line', l),
    h('p', { class: 'dim' }, `${l.points.length} points. Edge mode (2), select a segment, T adds a point on it.`),
  ];
}

function caveProps(c, ctx) {
  statusFn = ctx.onStatus;
  const sel = store.selection;
  const activeNode = sel?.part?.type === 'node' ? sel.part.index : -1;
  const nodeIds = c.nodes.map((n) => n.id);
  const nodeSelect = (value, onChange) =>
    h('select', { onchange: (e) => onChange(e.target.value) }, ...nodeIds.map((id) => h('option', { value: id, selected: id === value }, id)));
  const needNode = (fn, msg) => () => {
    if (activeNode < 0) return ctx.onStatus('Select a chamber first (click it on the map or in the table).');
    setTool({ name: fn });
    ctx.onStatus(msg);
  };
  const renameNode = (n, v) => {
    if (!/^[a-z0-9_]+$/.test(v) || nodeIds.includes(v)) return ctx.onStatus('chamber ids: unique, lowercase letters, digits and _');
    edit(() => {
      for (const t of c.tunnels ?? []) {
        if (t.from === n.id) t.from = v;
        if (t.to === n.id) t.to = v;
      }
      n.id = v;
    });
  };

  return [
    renameField(c, 'cave'),
    field('seed', num(c.seed, (v) => edit(() => (c.seed = Math.floor(v))))),
    field('wall roughness (m)', num(c.roughness?.amplitude ?? 0.8, (v) => edit(() => (c.roughness = { ...(c.roughness ?? { scale: 3 }), amplitude: Math.max(0, v) })), { step: 0.1 })),
    field('roughness size (m)', num(c.roughness?.scale ?? 3, (v) => edit(() => (c.roughness = { ...(c.roughness ?? { amplitude: 0.8 }), scale: Math.max(0.5, v) })), { step: 0.5 })),

    h('h3', null, 'Chambers'),
    h(
      'table',
      { class: 'grid' },
      h('tr', null, ...['id', 'x', 'y (height)', 'z', 'radius', ''].map((t) => h('th', null, t))),
      ...c.nodes.map((n, k) =>
        h(
          'tr',
          { class: k === activeNode ? 'active' : '', onclick: (e) => !e.target.closest('input, select, button') && select({ kind: 'cave', id: c.id, part: { type: 'node', index: k } }) },
          h('td', null, text(n.id, (v) => renameNode(n, v))),
          ...[0, 1, 2].map((j) => h('td', null, num(n.p[j], (v) => edit(() => (n.p = n.p.map((x, q) => (q === j ? v : x)))), { step: j === 1 ? 0.5 : 1 }))),
          h('td', null, num(n.r, (v) => edit(() => (n.r = Math.max(0.5, v))), { step: 0.5 })),
          h('td', null, h('button', { class: 'small', disabled: c.nodes.length <= 1, onclick: (e) => { e.stopPropagation(); select({ kind: 'cave', id: c.id, part: { type: 'node', index: k } }); deleteActive(ctx.onStatus); } }, '✕')),
        ),
      ),
    ),
    h(
      'div',
      { class: 'row-buttons' },
      h('button', { onclick: needNode('connect', 'Click another chamber to connect it to the selected one with a tunnel.') }, 'connect…'),
    ),
    h('p', { class: 'dim' }, 'New chamber: vertex mode (3), select a chamber, T: it follows the mouse with a tunnel, click / Enter adds it. Or edge mode (2), select a tunnel, T: a chamber on the tunnel. Esc cancels.'),

    h('h3', null, 'Tunnels'),
    h(
      'table',
      { class: 'grid' },
      h('tr', null, ...['from', 'to', 'bends', ''].map((t) => h('th', null, t))),
      ...(c.tunnels ?? []).map((t, k) =>
        h(
          'tr',
          null,
          h('td', null, nodeSelect(t.from, (v) => edit(() => (t.from = v)))),
          h('td', null, nodeSelect(t.to, (v) => edit(() => (t.to = v)))),
          h('td', { class: 'dim' }, String(t.via?.length ?? 0)),
          h('td', null, h('button', { class: 'small', onclick: () => edit(() => c.tunnels.splice(k, 1)) }, '✕')),
        ),
      ),
    ),

    h('p', { class: 'dim' }, 'Chamber height (y) is absolute, in meters. A tunnel\'s radius runs from one chamber\'s to the other\'s. A tunnel that crosses the ground is an entrance: the cave is built from the chamber below the ground up to where the tunnel meets the ground (chambers above the ground are not built). Build Geometry (top bar) makes the mesh; ▶ Play to walk in.'),
  ];
}
