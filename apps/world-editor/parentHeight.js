// "Y follows parent": an object with a parent gets its height y from the parent, after every finished
// edit (not during a drag) and after the terrain is generated.
//
//   y = parent's height at the object's x, z  +  yOffset
//
// Parent's height at x, z:
//   - cave:                 height of the closest point of the cave graph (chamber centers, tunnels
//                           through their bend points, entrance tubes up to the ground), seen from above;
//   - light / player / empty: the parent's own y;
//   - collection:           skipped (no height): its own parent counts;
//   - area / line:          the terrain height there (these are flat 2D shapes lying on the ground).
// yOffset: stored per object; missing = 1.75 m for a light (0 in a cave: on the center line), 0 otherwise.
// On by default for objects with a parent (`yFromParent: false` = y set by hand). Without a parent
// there is nothing to follow and y is always set by hand.
// Objects with a height: lights and the player (their position p), caves (all chambers and bend points
// shift together; the first chamber is the one measured).

import { find, store } from './store.js';
import { allObjects } from './geometry.js';

export const LIGHT_GROUND_OFFSET = 1.75;

/** Kinds that have a height at all (areas and lines are 2D shapes on the ground). */
export const HAS_HEIGHT = new Set(['light', 'player', 'cave', 'empty']);

const kindOfId = () => new Map(allObjects().map(({ kind, o }) => [o.id, kind]));

/**
 * The parent whose height counts: collections have no height, so they are skipped (an object in a
 * collection follows the collection's own parent).
 * @returns {{ kind: string, o: any } | null}
 */
export function heightParent(o, kinds = kindOfId()) {
  const seen = new Set();
  for (let id = o.parent; id && !seen.has(id); ) {
    seen.add(id);
    const kind = kinds.get(id);
    const p = kind && find(kind, id);
    if (!p) return null;
    if (kind !== 'collection') return { kind, o: p };
    id = p.parent;
  }
  return null;
}

/** Does this object take its y from the parent right now? */
export const followsParent = (kind, o) => HAS_HEIGHT.has(kind) && o.yFromParent !== false && !!heightParent(o);

/** Height of the object and the x, z where it is measured. */
export function anchorOf(kind, o) {
  if (kind === 'cave') {
    const p = o.nodes[0]?.p;
    return p ? { x: p[0], y: p[1], z: p[2] } : null;
  }
  return { x: o.p[0], y: o.p[1], z: o.p[2] };
}

/** Moves the object up/down so its anchor height becomes y. */
function setHeight(kind, o, y) {
  const dy = y - anchorOf(kind, o).y;
  if (kind === 'cave') {
    for (const n of o.nodes) n.p = [n.p[0], round(n.p[1] + dy), n.p[2]];
    for (const t of o.tunnels ?? []) if (t.via) t.via = t.via.map((v) => [v[0], round(v[1] + dy), v[2]]);
  } else o.p = [o.p[0], round(y), o.p[2]];
}

const round = (v) => Math.round(v * 100) / 100;

/** Default offset when `yOffset` is missing. */
export function defaultOffset(kind, parentKind) {
  return kind === 'light' && parentKind !== 'cave' ? LIGHT_GROUND_OFFSET : 0;
}

export const offsetOf = (kind, o, parentKind) => o.yOffset ?? defaultOffset(kind, parentKind);

/**
 * Height of the cave graph point closest (top-down) to x, z.
 * @param {(x: number, z: number) => number} groundAt
 */
export function caveHeightAt(cave, x, z, groundAt) {
  /** @type {number[][][]} polylines in 3D */
  const lines = [];
  const node = new Map(cave.nodes.map((n) => [n.id, n]));
  for (const n of cave.nodes) lines.push([n.p]);
  for (const t of cave.tunnels ?? []) {
    const a = node.get(t.from);
    const b = node.get(t.to);
    if (a && b) lines.push([a.p, ...(t.via ?? []), b.p]);
  }
  for (const e of cave.entrances ?? []) {
    const a = node.get(e.node);
    const g = groundAt(e.at[0], e.at[1]);
    if (a && Number.isFinite(g)) lines.push([a.p, [e.at[0], g, e.at[1]]]);
  }
  let best = Infinity;
  let y = NaN;
  for (const pts of lines) {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[Math.min(i + 1, pts.length - 1)];
      const dx = b[0] - a[0];
      const dz = b[2] - a[2];
      const len2 = dx * dx + dz * dz;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / len2)) : 0;
      const d = (a[0] + dx * t - x) ** 2 + (a[2] + dz * t - z) ** 2;
      if (d < best) {
        best = d;
        y = a[1] + (b[1] - a[1]) * t;
      }
    }
  }
  return y;
}

/** The parent's height at x, z (NaN if unknown, e.g. no terrain yet). */
export function parentHeightAt(parentKind, parent, x, z, groundAt) {
  if (parentKind === 'cave') return caveHeightAt(parent, x, z, groundAt);
  if (parentKind === 'light' || parentKind === 'player' || parentKind === 'empty') return parent.p[1];
  return groundAt(x, z);
}

/** Where y should be (NaN if it can't be computed). */
export function targetHeight(kind, o, groundAt, kinds = kindOfId()) {
  const hp = heightParent(o, kinds);
  const a = anchorOf(kind, o);
  if (!hp || !a) return NaN;
  return round(parentHeightAt(hp.kind, hp.o, a.x, a.z, groundAt) + offsetOf(kind, o, hp.kind));
}

/** Current offset of the object above its parent (used when the checkbox is turned on: nothing jumps). */
export function currentOffset(kind, o, groundAt) {
  const hp = heightParent(o);
  const a = anchorOf(kind, o);
  if (!hp || !a) return NaN;
  return round(a.y - parentHeightAt(hp.kind, hp.o, a.x, a.z, groundAt));
}

/** Chambers and bend points relative to the first chamber: changes when the cave itself is edited,
 * not when the whole cave is moved (or follows its parent). */
function caveShape(cave) {
  const a = cave.nodes[0]?.p ?? [0, 0, 0];
  const rel = (p) => `${round(p[0] - a[0])},${round(p[1] - a[1])},${round(p[2] - a[2])}`;
  return [cave.nodes.map((n) => n.id + ':' + rel(n.p)).join(' '), ...(cave.tunnels ?? []).map((t) => (t.via ?? []).map(rel).join(' '))].join('|');
}

/**
 * Puts every following object at its target height, parents before children (a light under a cave
 * under an area: the cave moves first). Changes the world in place, no undo step of its own (call it
 * inside / right after the edit that moved things). Returns how many objects changed
 * (dryRun: only counts them).
 * keepEdits (after a user edit): a following cave whose own chambers changed in this edit keeps them
 * (its offset is updated) instead of being moved back; compared with the undo snapshot taken before the edit.
 * @param {(x: number, z: number) => number} groundAt
 */
export function alignToParents(groundAt, { dryRun = false, keepEdits = false } = {}) {
  const objects = allObjects();
  const kinds = new Map(objects.map(({ kind, o }) => [o.id, kind]));
  const byId = new Map(objects.map(({ o }) => [o.id, o]));
  const depth = (o) => {
    let d = 0;
    for (let p = o.parent, seen = new Set(); p && !seen.has(p) && d < 64; p = byId.get(p)?.parent) seen.add(p), d++;
    return d;
  };
  const todo = objects.filter(({ kind, o }) => followsParent(kind, o)).sort((a, b) => depth(a.o) - depth(b.o));
  let changed = 0;
  let prev; // the world before this edit (undo snapshot), parsed only if a following cave needs it
  for (const { kind, o } of todo) {
    if (kind === 'cave' && keepEdits) {
      // The cave's own chambers were edited (height, position, deleted chamber 0, ...): keep the edit and take the
      // new offset. Moving the whole cave to the target would shift ALL chambers by the edited chamber's change.
      prev ??= JSON.parse(store.undo.at(-1) ?? '{}');
      const old = (prev.caves ?? []).find((c) => c.id === o.id);
      if (old && caveShape(old) !== caveShape(o)) {
        const off = currentOffset(kind, o, groundAt);
        if (!dryRun && Number.isFinite(off)) o.yOffset = off;
        continue;
      }
    }
    const y = targetHeight(kind, o, groundAt, kinds);
    if (!Number.isFinite(y)) continue; // e.g. on the ground before any terrain exists
    if (Math.abs(y - anchorOf(kind, o).y) > 1e-6) {
      if (!dryRun) setHeight(kind, o, y);
      changed++;
    }
  }
  return changed;
}

/** Exact terrain height (NaN without a terrain). */
export const terrainAt = (x, z) => (store.terrain ? store.terrain.heightmap.sample(x, z) : NaN);
