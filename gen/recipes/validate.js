// Checks recipe files against docs/formats.md. Returns readable messages instead of throwing,
// so editors can show all problems at once.
//
// errors   = the file can't be generated as-is
// warnings = probably a mistake, but generation still works

import { distanceToSegment, findSelfIntersection, pointInPolygon } from '../../engine/math/polygon.js';
import { checkParams } from '../materials/schemas.js';
import { curveOutline } from '../../engine/math/curve.js';
import { LIMITS, terrainTextureList } from '../terrain/prepare.js';

function insideOrOnEdge(x, z, poly) {
  if (pointInPolygon(x, z, poly)) return true;
  return poly.some((p, i) => distanceToSegment(x, z, p, poly[(i + 1) % poly.length]) < 0.01);
}

const ID = /^[a-z0-9_]+$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;

function report() {
  const errors = [];
  const warnings = [];
  return { errors, warnings, err: (m) => errors.push(m), warn: (m) => warnings.push(m) };
}

function checkHeader(r, file, format) {
  if (file?.format !== format) r.err(`format must be "${format}"`);
  if (file?.version !== 1) r.err(`version must be 1`);
}

function checkIds(r, list, where) {
  const seen = new Set();
  for (const item of list ?? []) {
    if (typeof item.id !== 'string' || !ID.test(item.id)) r.err(`${where}: bad id ${JSON.stringify(item.id)}`);
    else if (seen.has(item.id)) r.err(`${where}: duplicate id "${item.id}"`);
    seen.add(item.id);
  }
  return seen;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPoint = (p, n) => Array.isArray(p) && p.length === n && p.every(isNum);

/** Most foliage candidates per square meter (the game's grid: 8 per 1 m cell). */
export const MAX_FOLIAGE_DENSITY = 8;
/** Most foliage rules per terrain texture. */
export const MAX_FOLIAGE_RULES = 4;

/** Ground foliage rules of a terrain texture: [{ card, density (per m²), height: [min, max] (m) }] */
function checkFoliage(r, t, lib, at) {
  if (t.foliage === undefined) return;
  if ((t.use ?? 'terrain') !== 'terrain') return r.err(`${at}: only terrain textures can have foliage`);
  if (!Array.isArray(t.foliage)) return r.err(`${at}: foliage must be a list`);
  if (t.foliage.length > MAX_FOLIAGE_RULES) r.err(`${at}: at most ${MAX_FOLIAGE_RULES} foliage rules`);
  let total = 0;
  t.foliage.forEach((f, k) => {
    const fat = `${at} foliage ${k + 1}`;
    const card = (lib.textures ?? []).find((x) => x.id === f?.card);
    if (!card) r.err(`${fat}: unknown texture "${f?.card}"`);
    else if (card.generator !== 'card') r.err(`${fat}: "${f.card}" is not a card texture (generator "card")`);
    if (!(isNum(f?.density) && f.density > 0)) r.err(`${fat}: density must be > 0 (tufts per square meter)`);
    else total += f.density;
    if (f?.shore !== undefined && typeof f.shore !== 'boolean') r.err(`${fat}: shore must be true or false`);
    if (f?.shape !== undefined && !['tuft', 'rosette'].includes(f.shape)) r.err(`${fat}: shape must be "tuft" or "rosette"`);
    if (!(Array.isArray(f?.height) && f.height.length === 2 && f.height.every(isNum) && f.height[0] > 0 && f.height[1] >= f.height[0] && f.height[1] <= 3)) {
      r.err(`${fat}: height must be [min, max] meters, 0 < min <= max <= 3`);
    }
  });
  if (total > MAX_FOLIAGE_DENSITY) r.err(`${at}: foliage densities add up to ${total}, max ${MAX_FOLIAGE_DENSITY} per square meter`);
}

/** @param {any} lib  textures.json */
export function validateTextures(lib) {
  const r = report();
  checkHeader(r, lib, 'gothic-textures');
  if (!isNum(lib.size) || lib.size < 16 || (lib.size & (lib.size - 1)) !== 0) r.err('size must be a power of two >= 16');
  checkIds(r, lib.textures, 'textures');
  if (terrainTextureList({ textures: lib.textures ?? [] }).length > LIMITS.textures) r.err(`too many terrain textures (max ${LIMITS.textures}; object and water textures don't count)`);
  for (const t of lib.textures ?? []) {
    const at = `texture "${t.id}"`;
    if (typeof t.group !== 'string') r.err(`${at}: missing group`);
    if (t.use !== undefined && !['terrain', 'object', 'water'].includes(t.use)) r.err(`${at}: use must be "terrain", "object" or "water"`);
    checkFoliage(r, t, lib, at);
    const p = checkParams(t.generator, t.params, at);
    p.errors.forEach(r.err);
    p.warnings.forEach(r.warn);
  }
  return r;
}

/**
 * @param {any} tt   terrain-types.json
 * @param {any} lib  textures.json (for reference checks)
 */
export function validateTerrainTypes(tt, lib) {
  const r = report();
  checkHeader(r, tt, 'gothic-terrain-types');
  const textureIds = new Set(terrainTextureList({ textures: lib?.textures ?? [] }).map((t) => t.id));
  const texRef = (id, at) => {
    if (!textureIds.has(id)) r.err(`${at}: unknown terrain texture "${id}" (object/water textures can't be used on the terrain)`);
  };
  const typeIds = checkIds(r, tt.types, 'types');
  if ((tt.types ?? []).length > LIMITS.types) r.err(`too many terrain types (max ${LIMITS.types})`);
  for (const t of tt.types ?? []) {
    const at = `type "${t.id}"`;
    if (!COLOR.test(t.color ?? '')) r.err(`${at}: bad color`);
    if (!Array.isArray(t.textures) || t.textures.length === 0) r.err(`${at}: needs at least one texture`);
    for (const pair of t.textures ?? []) {
      if (!Array.isArray(pair) || pair.length !== 2 || !isNum(pair[1]) || pair[1] <= 0) {
        r.err(`${at}: textures entries must be [id, weight > 0]`);
        continue;
      }
      texRef(pair[0], at);
    }
    if (!isNum(t.variationScale) || t.variationScale <= 0) r.err(`${at}: variationScale must be > 0`);
    checkDetail(r, t.detail, at);
    if (t.underground !== undefined && !typeIds.has(t.underground)) r.err(`${at}: underground type "${t.underground}" does not exist`);
    if (t.fence !== undefined && typeof t.fence?.model !== 'string') r.err(`${at}: fence must be { "model": "<fence model id or group>" }`);
    if (t.single !== undefined && !(Array.isArray(t.single) && t.single.every((s) => typeof s?.model === 'string'))) r.err(`${at}: single must be [{ "model": "<model id or group>" }]`);
    for (const s of t.scatter ?? []) {
      if (typeof s.model !== 'string') r.err(`${at}: scatter rules need a model id`);
      if (!isNum(s.density) || s.density < 0) r.err(`${at}: scatter "${s.model}": density must be >= 0 (objects per 1000 m²)`);
      if (s.scale !== undefined && !(Array.isArray(s.scale) && s.scale.length === 2 && s.scale.every(isNum) && s.scale[0] > 0 && s.scale[0] <= s.scale[1])) r.err(`${at}: scatter "${s.model}": scale must be [min, max]`);
      if (s.maxSlope !== undefined && !isNum(s.maxSlope)) r.err(`${at}: scatter "${s.model}": maxSlope must be a number (degrees)`);
    }
  }
  // objects on the cave meshes (gen/scatter/caveScatter.js): mushrooms and stones on floors, roots on ceilings
  if (tt.caveScatter !== undefined && !Array.isArray(tt.caveScatter)) r.err('caveScatter must be a list');
  for (const s of tt.caveScatter ?? []) {
    const at = `caveScatter "${s.model}"`;
    if (typeof s.model !== 'string') r.err('caveScatter rules need a model id');
    if (!isNum(s.density) || s.density < 0) r.err(`${at}: density must be >= 0 (objects per 1000 m² of cave floor / ceiling)`);
    if (!['floor', 'ceiling'].includes(s.surface)) r.err(`${at}: surface must be "floor" or "ceiling"`);
    if (s.scale !== undefined && !(Array.isArray(s.scale) && s.scale.length === 2 && s.scale.every(isNum) && s.scale[0] > 0 && s.scale[0] <= s.scale[1])) r.err(`${at}: scale must be [min, max]`);
  }
  if (tt.slope) {
    texRef(tt.slope.texture, 'slope');
    if (!(tt.slope.fromDeg < tt.slope.toDeg)) r.err('slope: fromDeg must be < toDeg');
  } else r.err('missing slope');
  return r;
}

function checkDetail(r, detail, at) {
  if (detail === undefined) return;
  if (!isNum(detail.amplitude) || detail.amplitude < 0) r.err(`${at}: detail.amplitude must be >= 0`);
  if (!isNum(detail.scale) || detail.scale <= 0) r.err(`${at}: detail.scale must be > 0`);
}

/** [x, z], or [x, z, 1] = sharp corner (see engine/math/curve.js) */
const isControlPoint = (p) => isPoint(p, 2) || (Array.isArray(p) && p.length === 3 && isNum(p[0]) && isNum(p[1]) && p[2] === 1);

function checkPolygon(r, poly, size, at) {
  if (!Array.isArray(poly) || poly.length < 3 || !poly.every(isControlPoint)) {
    r.err(`${at}: polygon needs >= 3 points [x, z] (or [x, z, 1] for a sharp corner)`);
    return false;
  }
  for (const [x, z] of poly) if (x < 0 || z < 0 || x > size || z > size) r.err(`${at}: point [${x}, ${z}] outside the world`);
  const cross = findSelfIntersection(poly);
  if (cross) r.err(`${at}: polygon edges ${cross[0]} and ${cross[1]} cross`);
  else if (findSelfIntersection(curveOutline(poly, true))) r.err(`${at}: the curved outline crosses itself (points too close at a tight turn: move them apart or make one sharp)`);
  return true;
}

/**
 * @param {any} world  world.json
 * @param {any} tt     terrain-types.json (for reference checks)
 */
export function validateWorld(world, tt) {
  const r = report();
  checkHeader(r, world, 'gothic-world');
  const size = world.size;
  if (size !== 2048) r.err('size must be 2048');
  if (!isNum(world.seed)) r.err('seed must be a number');
  if ((world.areas ?? []).length > LIMITS.areas) r.err(`too many areas (max ${LIMITS.areas})`);
  const types = new Set((tt?.types ?? []).map((t) => t.id));

  // ids are shared across all objects so references are never ambiguous
  const all = [...(world.areas ?? []), ...(world.lines ?? []), ...(world.caves ?? []), ...(world.lights ?? []), ...(world.players ?? []), ...(world.empties ?? []), ...(world.models ?? []), ...(world.collections ?? [])];
  checkIds(r, all, 'world');

  for (const a of world.areas ?? []) {
    const at = `area "${a.id}"`;
    if (!types.has(a.type)) r.err(`${at}: unknown terrain type "${a.type}"`);
    const polyOk = checkPolygon(r, a.polygon, size, at);
    if (!Array.isArray(a.heights) || a.heights.length === 0) r.err(`${at}: needs at least one height point`);
    for (const h of a.heights ?? []) {
      if (!isPoint(h, 3)) {
        r.err(`${at}: height points must be [x, z, height]`);
        continue;
      }
      if (polyOk && !insideOrOnEdge(h[0], h[1], a.polygon)) r.warn(`${at}: height point [${h}] is outside the polygon`);
    }
    if (!isNum(a.edge) || a.edge < 0) r.err(`${at}: edge must be >= 0`);
    checkDetail(r, a.detail, at);
    if (a.water !== undefined) {
      const w = a.water;
      if (!isNum(w?.height)) r.err(`${at}: water.height must be a number`);
      if (w?.waves !== undefined && !(isNum(w.waves) && w.waves >= 0 && w.waves <= 1)) r.err(`${at}: water.waves must be 0..1`);
      if (isNum(w?.height) && (a.heights ?? []).every((p) => isPoint(p, 3) && p[2] >= w.height)) r.warn(`${at}: all height points are at or above the water height: the lake will only show where neighbours dip below it`);
    }
  }

  for (const l of world.lines ?? []) {
    const at = `line "${l.id}"`;
    if (!types.has(l.type)) r.err(`${at}: unknown terrain type "${l.type}"`);
    if (!Array.isArray(l.points) || l.points.length < 2 || !l.points.every(isControlPoint)) r.err(`${at}: needs >= 2 points [x, z] (or [x, z, 1] for a sharp corner)`);
    if (!isNum(l.width) || l.width <= 0) r.err(`${at}: width must be > 0`);
    if (!isNum(l.edge) || l.edge < 0) r.err(`${at}: edge must be >= 0`);
    if (!isNum(l.flatten) || l.flatten < 0 || l.flatten > 1) r.err(`${at}: flatten must be 0..1`);
    if (!isNum(l.carve)) r.err(`${at}: carve must be a number`);
    if (l.water !== undefined) {
      const w = l.water;
      if (!(isNum(w?.depth) && w.depth > 0)) r.err(`${at}: water.depth must be > 0`);
      if (!(isNum(w?.speed) && w.speed >= 0)) r.err(`${at}: water.speed must be >= 0`);
      if (w?.reverse !== undefined && typeof w.reverse !== 'boolean') r.err(`${at}: water.reverse must be true or false`);
      if (isNum(w?.depth) && isNum(l.carve) && w.depth > l.carve) r.warn(`${at}: water depth ${w.depth} m is more than carve ${l.carve} m: the river can spill over its banks`);
    }
  }

  for (const c of world.caves ?? []) {
    const at = `cave "${c.id}"`;
    if (!isNum(c.seed)) r.err(`${at}: seed must be a number`);
    const nodeIds = checkIds(r, c.nodes, `${at} nodes`);
    if (!c.nodes?.length) r.err(`${at}: needs at least one node`);
    for (const n of c.nodes ?? []) {
      if (!isPoint(n.p, 3)) r.err(`${at} node "${n.id}": p must be [x, y, z]`);
      if (!isNum(n.r) || n.r <= 0) r.err(`${at} node "${n.id}": r must be > 0`);
    }
    for (const t of c.tunnels ?? []) {
      if (!nodeIds.has(t.from) || !nodeIds.has(t.to)) r.err(`${at}: tunnel ${t.from} -> ${t.to} references a missing node`);
      if (t.from === t.to) r.err(`${at}: tunnel connects "${t.from}" to itself`);
      for (const p of t.via ?? []) if (!isPoint(p, 3)) r.err(`${at}: tunnel via points must be [x, y, z]`);
    }
    // every chamber connected to the others (entrances are found at build time: tunnels crossing the ground)
    const adj = new Map([...nodeIds].map((id) => [id, []]));
    for (const t of c.tunnels ?? []) {
      adj.get(t.from)?.push(t.to);
      adj.get(t.to)?.push(t.from);
    }
    const seen = new Set();
    const stack = c.nodes?.length ? [c.nodes[0].id] : [];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      stack.push(...(adj.get(id) ?? []));
    }
    for (const id of nodeIds) if (!seen.has(id)) r.warn(`${at}: chamber "${id}" is not connected to "${c.nodes[0].id}" by tunnels`);
    if (c.entrances !== undefined) r.warn(`${at}: "entrances" is no longer used (a tunnel crossing the ground is the entrance)`);
    checkDetail(r, c.roughness, `${at} roughness`);
  }

  for (const l of world.lights ?? []) {
    const at = `light "${l.id}"`;
    if (!isPoint(l.p, 3)) r.err(`${at}: p must be [x, y, z]`);
    if (!COLOR.test(l.color ?? '')) r.err(`${at}: color must be "#rrggbb"`);
    if (!isNum(l.intensity) || l.intensity < 0) r.err(`${at}: intensity must be >= 0`);
    if (!isNum(l.range) || l.range <= 0) r.err(`${at}: range must be > 0`);
  }
  if ((world.players ?? []).length > 1) r.err('only one player start allowed');
  for (const em of world.empties ?? []) if (!isPoint(em.p, 3)) r.err(`empty "${em.id}": p must be [x, y, z]`);
  // hand-placed models (houses, barns, mills, props): p = position (y is set from the ground by Build Geometry)
  for (const m of world.models ?? []) {
    const at = `model "${m.id}"`;
    if (!isPoint(m.p, 3)) r.err(`${at}: p must be [x, y, z]`);
    if (typeof m.model !== 'string' || !m.model) r.err(`${at}: model must name a model (an id or group of models.json)`);
    if (m.yaw !== undefined && !isNum(m.yaw)) r.err(`${at}: yaw must be a number (degrees)`);
    if (m.scale !== undefined && !(isNum(m.scale) && m.scale > 0)) r.err(`${at}: scale must be > 0`);
  }
  for (const pl of world.players ?? []) {
    const at = `player "${pl.id}"`;
    if (!isPoint(pl.p, 3)) r.err(`${at}: p must be [x, y, z]`);
    if (pl.yaw !== undefined && !isNum(pl.yaw)) r.err(`${at}: yaw must be a number (degrees)`);
  }
  for (const o of all) {
    if (o.yFromParent !== undefined && typeof o.yFromParent !== 'boolean') r.err(`"${o.id}": yFromParent must be true or false`);
    if (o.yOffset !== undefined && !isNum(o.yOffset)) r.err(`"${o.id}": yOffset must be a number`);
  }

  // parents: must exist, and following parents must never come back to the start (a cycle)
  const byId = new Map(all.map((o) => [o.id, o]));
  for (const o of all) {
    if (o.parent === undefined) continue;
    if (!byId.has(o.parent)) {
      r.err(`"${o.id}": parent "${o.parent}" does not exist`);
      continue;
    }
    const seen = new Set([o.id]);
    for (let p = byId.get(o.parent); p; p = p.parent ? byId.get(p.parent) : undefined) {
      if (seen.has(p.id)) {
        r.err(`"${o.id}": parent chain loops back to itself`);
        break;
      }
      seen.add(p.id);
    }
  }
  return r;
}
