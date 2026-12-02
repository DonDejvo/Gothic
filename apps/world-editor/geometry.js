// Uniform view of everything you can select and transform in world.json.
//
// A point = one editable 2D position, addressed by a key string:
//   "<kind>/<id>/<list>/<index>"   e.g. "area/valley_floor/polygon/3", "cave/cave_hill/nodes/0"
// lists: polygon (areas), points (lines), heights (areas), nodes + entrances (caves),
//        via.<t> (bend points of cave tunnel t), pos (lights, player, empties)
//
// Parenting: any object may have `parent` = id of another object (ids are unique across kinds).
// Positions stay in world coordinates; transforming an object in object mode also transforms all
// its descendants (children, their children, ...).
// An edge = two point keys (polygon side, line segment, cave tunnel).
// An object key = "<kind>/<id>".

import { listOf, store } from './store.js';
import { SpatialGrid, segmentHitsRect } from '@engine/math/spatialGrid.js';
import { distanceToSegment } from '@engine/math/polygon.js';
import { curveOutline, curvePieces } from '@engine/math/curve.js';

export const KINDS = ['area', 'line', 'cave', 'light', 'player', 'empty', 'collection'];

/** Collections only group objects: no shape, no position, never hit on the map. */
export const isCollection = (id) => allObjects().some(({ kind, o }) => kind === 'collection' && o.id === id);

export const objectKey = (kind, id) => `${kind}/${id}`;
export const pointKey = (kind, id, list, index) => `${kind}/${id}/${list}/${index}`;

export function parseKey(key) {
  const [kind, id, list, index] = key.split('/');
  return { kind, id, list, index: Number(index) };
}

/** All editable points of one object: [{ key, list, index, x, z }] */
export function pointsOf(kind, o) {
  const out = [];
  const add = (list, arr, get) => arr?.forEach((v, i) => {
    const [x, z] = get(v);
    out.push({ key: pointKey(kind, o.id, list, i), list, index: i, x, z });
  });
  if (kind === 'area') {
    add('polygon', o.polygon, (p) => p);
    add('heights', o.heights, (p) => p);
  } else if (kind === 'line') add('points', o.points, (p) => p);
  else if (kind === 'light' || kind === 'player' || kind === 'empty') add('pos', [o.p], (p) => [p[0], p[2]]);
  else if (kind === 'cave') {
    add('nodes', o.nodes, (n) => [n.p[0], n.p[2]]);
    o.nodes.forEach((n, i) => (out[i].r = n.r)); // chambers are circles: clicking anywhere on one counts
    add('entrances', o.entrances, (e) => e.at);
    (o.tunnels ?? []).forEach((t, ti) => add(`via.${ti}`, t.via, (v) => [v[0], v[2]]));
  }
  return out;
}

// Curved outlines (engine/math/curve.js), cached per point array: recomputed only when a point changed.
const outlineCache = new WeakMap();
const signature = (pts, closed) => `${closed}|${pts.map((p) => p.join(',')).join(';')}`;
function cached(pts, closed) {
  const sig = signature(pts, closed);
  let c = outlineCache.get(pts);
  if (!c || c.sig !== sig) {
    c = { sig, pieces: curvePieces(pts, closed), outline: curveOutline(pts, closed) };
    outlineCache.set(pts, c);
  }
  return c;
}

/** The smooth outline of an area polygon (closed) or a line (open), as drawn and as the generators see it. */
export function outlineOf(pts, closed) {
  return cached(pts, closed).outline;
}

/**
 * All edges of one object: [{ key, a, b, ax, az, bx, bz, path? }] (a, b = point keys).
 * Areas and lines: `path` = the curved piece between the two points (polyline): drawing, clicks and rectangle
 * selection use it, so an edge is picked where you see it.
 */
export function edgesOf(kind, o) {
  const out = [];
  const chain = (list, pts, closed) => {
    const n = pts.length;
    const pieces = cached(pts, closed).pieces;
    for (let i = 0; i < (closed ? n : n - 1); i++) {
      const j = (i + 1) % n;
      out.push({
        key: `${kind}/${o.id}/${list}/${i}-${j}`,
        a: pointKey(kind, o.id, list, i),
        b: pointKey(kind, o.id, list, j),
        ax: pts[i][0], az: pts[i][1], bx: pts[j][0], bz: pts[j][1],
        path: pieces[i],
      });
    }
  };
  if (kind === 'area') chain('polygon', o.polygon, true);
  else if (kind === 'line') chain('points', o.points, false);
  else if (kind === 'cave') {
    const idx = new Map(o.nodes.map((n, i) => [n.id, i]));
    (o.tunnels ?? []).forEach((t, ti) => {
      const i = idx.get(t.from);
      const j = idx.get(t.to);
      if (i === undefined || j === undefined) return;
      const a = o.nodes[i].p;
      const b = o.nodes[j].p;
      out.push({ key: `cave/${o.id}/tunnel/${ti}`, a: pointKey('cave', o.id, 'nodes', i), b: pointKey('cave', o.id, 'nodes', j), ax: a[0], az: a[2], bx: b[0], bz: b[2] });
    });
  }
  return out;
}

/** Every object in draw order: [{ kind, o }] */
export function allObjects() {
  return KINDS.flatMap((kind) => listOf(kind).map((o) => ({ kind, o })));
}

function objectOf(kind, id) {
  return listOf(kind).find((o) => o.id === id);
}

/** Current [x, z] of a point, or null if it no longer exists. */
export function getPoint(key) {
  const { kind, id, list, index } = parseKey(key);
  const o = objectOf(kind, id);
  if (!o) return null;
  if (list === 'polygon') return o.polygon?.[index] ? [o.polygon[index][0], o.polygon[index][1]] : null;
  if (list === 'points') return o.points?.[index] ? [o.points[index][0], o.points[index][1]] : null;
  if (list === 'heights') return o.heights?.[index] ? [o.heights[index][0], o.heights[index][1]] : null;
  if (list === 'pos') return o.p ? [o.p[0], o.p[2]] : null;
  if (list === 'nodes') return o.nodes?.[index] ? [o.nodes[index].p[0], o.nodes[index].p[2]] : null;
  if (list === 'entrances') return o.entrances?.[index] ? [...o.entrances[index].at] : null;
  if (list.startsWith('via.')) {
    const v = o.tunnels?.[Number(list.slice(4))]?.via?.[index];
    return v ? [v[0], v[2]] : null;
  }
  return null;
}

/** Move a point to (x, z), keeping everything else about it (height of a height point, y of a chamber). */
export function setPoint(key, x, z) {
  const { kind, id, list, index } = parseKey(key);
  const o = objectOf(kind, id);
  if (!o) return;
  // [x, z] or [x, z, 1] (sharp corner): the flag stays
  if (list === 'polygon') o.polygon[index] = [x, z, ...o.polygon[index].slice(2)];
  else if (list === 'points') o.points[index] = [x, z, ...o.points[index].slice(2)];
  else if (list === 'heights') o.heights[index] = [x, z, o.heights[index][2]];
  else if (list === 'pos') o.p = [x, o.p[1], z];
  else if (list === 'nodes') o.nodes[index].p = [x, o.nodes[index].p[1], z];
  else if (list === 'entrances') o.entrances[index].at = [x, z];
  else if (list.startsWith('via.')) {
    const v = o.tunnels[Number(list.slice(4))].via[index];
    o.tunnels[Number(list.slice(4))].via[index] = [x, v[1], z];
  }
}

/**
 * Lists whose points are child OBJECTS, not vertices: height points belong to their area, a light is
 * its own object. They are selected in object mode (after their parent), never in vertex mode.
 */
export const CHILD_LISTS = new Set(['heights', 'pos']);

/** Is this key a child point object ("area/x/heights/2") rather than a whole object ("area/x")? */
export const isChildPointKey = (key) => key.split('/').length === 4;

/** The part type the properties panel uses for a point list. */
export function partTypeOf(list) {
  return { polygon: 'vertex', points: 'vertex', heights: 'height', nodes: 'node', entrances: 'entrance' }[list] ?? null;
}

// ---------------------------------------------------------------- spatial index

// All points and edges in two grids of 32 m cells, rebuilt lazily after the world changes.
// Edges also include each cave entrance's link to its chamber (objectOnly: they make a cave
// clickable / rectangle-selectable in object mode, but are not edges you can select).
const CELL = 32;
let index = null;
store.listeners.add((what) => {
  if (what === 'world') index = null;
});

function getIndex() {
  if (index) return index;
  const points = new SpatialGrid(CELL);
  const edges = new SpatialGrid(CELL);
  for (const { kind, o } of allObjects()) {
    for (const p of pointsOf(kind, o)) {
      const r = p.r ?? 0;
      points.insert({ ...p, kind, id: o.id, r }, p.x - r, p.z - r, p.x + r, p.z + r);
    }
    const addEdge = (e) => {
      const pts = e.path ?? [[e.ax, e.az], [e.bx, e.bz]];
      const xs = pts.map((p) => p[0]);
      const zs = pts.map((p) => p[1]);
      edges.insert({ ...e, kind, id: o.id }, Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs));
    };
    for (const e of edgesOf(kind, o)) addEdge(e);
    if (kind === 'cave') {
      const nodes = new Map(o.nodes.map((n) => [n.id, n]));
      (o.entrances ?? []).forEach((en, i) => {
        const n = nodes.get(en.node);
        if (n) addEdge({ key: `cave/${o.id}/link/${i}`, objectOnly: true, ax: en.at[0], az: en.at[1], bx: n.p[0], bz: n.p[2] });
      });
    }
  }
  index = { points, edges };
  return index;
}

/** Points inside the rectangle. */
export function pointsInRect(x0, z0, x1, z1) {
  const out = [];
  getIndex().points.query(x0, z0, x1, z1, (p) => {
    if (p.x >= x0 && p.x <= x1 && p.z >= z0 && p.z <= z1) out.push(p);
  });
  return out;
}

/** Edges touching the rectangle anywhere (an end inside, or just passing through). */
export function edgesInRect(x0, z0, x1, z1, { objectOnly = false } = {}) {
  const out = [];
  getIndex().edges.query(x0, z0, x1, z1, (e) => {
    if (e.objectOnly && !objectOnly) return;
    const pts = e.path ?? [[e.ax, e.az], [e.bx, e.bz]];
    for (let k = 0; k + 1 < pts.length; k++) {
      if (segmentHitsRect(pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1], x0, z0, x1, z1)) {
        out.push(e);
        return;
      }
    }
  });
  return out;
}

/**
 * Closest point within `r` meters, or null. withRadius: measure to a chamber's circle, not its center.
 * @param {(p: any) => boolean} [filter]
 */
export function nearestPoint(x, z, r, { withRadius = false, filter = (_p) => true } = {}) {
  let best = null;
  let bestD = r;
  getIndex().points.query(x - r, z - r, x + r, z + r, (p) => {
    if (!filter(p)) return;
    const d = Math.max(0, Math.hypot(p.x - x, p.z - z) - (withRadius ? p.r : 0));
    if (d <= bestD) {
      bestD = d;
      best = { ...p, d };
    }
  });
  return best;
}

/**
 * Every point within `r` meters (closest first), each with its distance d.
 * @param {(p: any) => boolean} [filter]
 */
export function pointsNear(x, z, r, { withRadius = false, filter = (_p) => true } = {}) {
  const out = [];
  getIndex().points.query(x - r, z - r, x + r, z + r, (p) => {
    if (!filter(p)) return;
    const d = Math.max(0, Math.hypot(p.x - x, p.z - z) - (withRadius ? p.r : 0));
    if (d <= r) out.push({ ...p, d });
  });
  return out.sort((a, b) => a.d - b.d);
}

/** Distance from (x, z) to an edge (its curved path, if it has one). */
function edgeDistance(x, z, e) {
  const pts = e.path ?? [[e.ax, e.az], [e.bx, e.bz]];
  let d = Infinity;
  for (let k = 0; k + 1 < pts.length; k++) d = Math.min(d, distanceToSegment(x, z, pts[k], pts[k + 1]));
  return d;
}

/** Every edge within `r` meters (closest first), each with its distance d. */
export function edgesNear(x, z, r, { objectOnly = false, filter = (_e) => true } = {}) {
  const out = [];
  getIndex().edges.query(x - r, z - r, x + r, z + r, (e) => {
    if ((e.objectOnly && !objectOnly) || !filter(e)) return;
    const d = edgeDistance(x, z, e);
    if (d <= r) out.push({ ...e, d });
  });
  return out.sort((a, b) => a.d - b.d);
}

/** Closest edge within `r` meters, or null. */
export function nearestEdge(x, z, r, { objectOnly = false, filter = (_e) => true } = {}) {
  let best = null;
  let bestD = r;
  getIndex().edges.query(x - r, z - r, x + r, z + r, (e) => {
    if ((e.objectOnly && !objectOnly) || !filter(e)) return;
    const d = edgeDistance(x, z, e);
    if (d <= bestD) {
      bestD = d;
      best = { ...e, d };
    }
  });
  return best;
}

// ---------------------------------------------------------------- the selection

/** Point keys a transform would move, for the current mode's selection (no duplicates). */
export function transformKeys() {
  const keys = new Set();
  if (store.selMode === 'vertex') for (const k of store.selVertices) keys.add(k);
  else if (store.selMode === 'edge') {
    for (const { kind, o } of allObjects()) for (const e of edgesOf(kind, o)) if (store.selEdges.has(e.key)) keys.add(e.a).add(e.b);
  } else {
    // selected objects and everything parented under them; selected height points on their own
    const ids = new Set();
    for (const k of store.selObjects) if (isChildPointKey(k)) keys.add(k);
    for (const { kind, o } of allObjects()) if (store.selObjects.has(objectKey(kind, o.id))) for (const id of withDescendants(o.id)) ids.add(id);
    for (const { kind, o } of allObjects()) if (ids.has(o.id)) for (const p of pointsOf(kind, o)) keys.add(p.key);
  }
  return [...keys].filter((k) => getPoint(k));
}

/** The object with this id and all objects parented under it, at any depth. */
export function withDescendants(id) {
  const out = new Set([id]);
  const objects = allObjects();
  for (let grew = true; grew; ) {
    grew = false;
    for (const { o } of objects) {
      if (o.parent && out.has(o.parent) && !out.has(o.id)) {
        out.add(o.id);
        grew = true;
      }
    }
  }
  return out;
}

/** Average position of the selected points (the default pivot), or null when nothing is selected. */
export function selectionCenter() {
  const keys = transformKeys();
  if (!keys.length) return null;
  let x = 0;
  let z = 0;
  for (const k of keys) {
    const [px, pz] = /** @type {number[]} */ (getPoint(k));
    x += px;
    z += pz;
  }
  return [x / keys.length, z / keys.length];
}

/** Pivot for rotate/scale: the one you placed, else the center of the selection. */
export function pivot() {
  return store.pivot ?? selectionCenter();
}

/** The set the current mode selects into. */
export function modeSet() {
  return store.selMode === 'vertex' ? store.selVertices : store.selMode === 'edge' ? store.selEdges : store.selObjects;
}

/**
 * Objects whose vertices / edges can be edited in vertex and edge mode: only the objects selected in object
 * mode (a selected collection = its members). Nothing selected = nothing editable in those modes.
 * (Selected height points are objects of their own, they don't make their area editable.)
 */
export function editableIds() {
  const ids = new Set();
  for (const k of store.selObjects) {
    if (isChildPointKey(k)) continue;
    const { id } = parseKey(k);
    if (!isCollection(id)) ids.add(id);
    else for (const d of withDescendants(id)) if (!isCollection(d)) ids.add(d);
  }
  return ids;
}

/** Drop selected keys whose object/point no longer exists (after undo, delete, rename) or is not editable. */
export function pruneSelection() {
  const objects = new Set(allObjects().map(({ kind, o }) => objectKey(kind, o.id)));
  for (const k of [...store.selObjects]) if (isChildPointKey(k) ? !getPoint(k) : !objects.has(k)) store.selObjects.delete(k);
  const ids = editableIds();
  for (const k of [...store.selVertices]) if (!getPoint(k) || !ids.has(parseKey(k).id)) store.selVertices.delete(k);
  const edges = new Set(allObjects().flatMap(({ kind, o }) => (ids.has(o.id) ? edgesOf(kind, o).map((e) => e.key) : [])));
  for (const k of [...store.selEdges]) if (!edges.has(k)) store.selEdges.delete(k);
}
