// World editor: edit the project's recipes/world.json (areas, height points, paths, caves, lights, ...),
// build the geometry (terrain, caves, objects, water) and bake the lights on the GPU, ▶ Play the built world (the game,
// engine/game/game.js). Mounted by the engine shell (apps/engine/main.js).

import { Game } from '@engine/game/game.js';
import { graphics } from '@engine/game/settings.js';
import { emptyManifest, isStale, recipeHash, recordAsset } from '@engine/io/manifest.js';
import { encodeGridFromFloat, gridHeader, gridToFloat32, loadGrid } from '@engine/io/grid.js';
import { Heightmap } from '@engine/world/heightmap.js';
import { TerrainGenerator } from '@gen/terrain/generator.js';
import { TERRAIN_GENERATOR, prepareTerrain, terrainLayers, terrainRecipeInput, terrainTextureList } from '@gen/terrain/prepare.js';
import { CaveGenerator, CAVE_GENERATOR, CAVE_BAKED_OFFSET, CLUSTER_TRIANGLES, HOLE_SAMPLES, HOLE_TILE, packCaves, packHoles } from '@gen/caves/caveGenerator.js';
import { validateWorld } from '@gen/recipes/validate.js';
import { prettyJson } from '@gen/recipes/format.js';
import { loadBytes, loadJson, loadJsonOr, saveFile } from '@ui/files.js';
import { bytesToBase64 } from '@engine/io/base64.js';
import { encodeMesh, parseMesh } from '@engine/io/mesh.js';
import { bakeTerrain, bakeVertices, LIGHTMAP_SPACING } from '@gen/lights/bake.js';
import { scatterObjects, SCATTER_GENERATOR } from '@gen/scatter/scatter.js';
import { scatterCaves, CAVE_SCATTER_GENERATOR } from '@gen/scatter/caveScatter.js';
import { placeFences, placeModels, placeSingles, PLACED_GENERATOR } from '@gen/scatter/placed.js';
import { pointInPolygon, distanceToSegment } from '@engine/math/polygon.js';
import { bakeHorizon, HORIZON_GENERATOR } from '@gen/bake/horizon.js';
import { buildWater, WATER_GENERATOR } from '@gen/water/water.js';
import { buildShoreMap, SHORE_SPACING } from '@gen/water/shore.js';
import { edit, emit, store } from './store.js';
import { alignToParents, terrainAt } from './parentHeight.js';
import { MapView } from './map.js';
import { setupPanels } from './panels.js';
import { makeShade } from './shade.js';
import * as geometry from './geometry.js';
import viewHtml from './view.html?raw';
import './style.css';

const SIZE = 2049;
/** @type {HTMLElement} */
let root;
/** @type {import('../engine/main.js').ToolContext} */
let ctx;
const $ = (id) => /** @type {HTMLElement} */ (root.querySelector(`#${id}`));

const app = {
  /** @type {TerrainGenerator} */ generator: /** @type {any} */ (null),
  /** @type {CaveGenerator} */ caveGen: /** @type {any} */ (null),
  /** @type {MapView} */ map: /** @type {any} */ (null),
  /** @type {Game | null} the ▶ Play game, kept between plays while the exported files stay the same */ game: null,
  /** manifest text the game was loaded with */ gameKey: '',
  playing: false,
  manifest: emptyManifest(),
  savedHash: '',
  busy: false,
  /** exported model variants (assets/models/models.json): what scatter rules can place (by group or id) */
  models: /** @type {{ id: string, group?: string }[]} */ ([]),
};

/**
 * @param {HTMLElement} el
 * @param {import('../engine/main.js').ToolContext} context
 */
export async function mount(el, context) {
  root = el;
  ctx = context;
  root.innerHTML = viewHtml;
  // windows in a dock layout (the engine remembers it; engine windows open below the main window)
  ctx.createDock($('dock'), [
    { id: 'hierarchy', title: 'Hierarchy', el: $('objects'), cell: 'left', visible: true },
    { id: 'viewport', title: 'Viewport', el: $('viewport'), cell: 'main', visible: true },
    { id: 'details', title: 'Details', el: $('props'), cell: 'right', visible: true },
  ], [
    { id: 'c-left', size: 0.18, rows: [{ id: 'left', size: 1 }] },
    { id: 'c-main', size: 0.57, rows: [{ id: 'main', size: 1 }] },
    { id: 'c-right', size: 0.25, rows: [{ id: 'right', size: 1 }] },
  ]);
  const gpu = ctx.gpu;
  app.generator = new TerrainGenerator(gpu.device);
  app.caveGen = new CaveGenerator(gpu.device);

  [store.world, store.types, store.textures, app.manifest] = await Promise.all([
    loadJson('/recipes/world.json'),
    loadJson('/recipes/terrain-types.json'),
    loadJson('/recipes/textures.json'),
    loadJsonOr('/assets/manifest.json', emptyManifest()),
  ]);
  delete store.world.masks; // masks (partial regeneration) were removed
  app.savedHash = recipeHash(store.world);
  Object.assign(globalThis, { editor: { store, app, geometry } }); // for poking around in the browser console

  app.map = new MapView(/** @type {HTMLCanvasElement} */ ($('map')), { onStatus: setHint });
  restoreUiState();
  setupPanels($('objects'), $('props'), {
    map: app.map,
    onStatus: setHint,
  });
  setupToolbar();
  store.listeners.add((what) => {
    if (what === 'world' || what === 'terrain') updateStatus();
  });

  app.models = (await loadJsonOr('/assets/models/models.json', { models: [] })).models.map((m) => ({ id: m.id, group: m.group, bounds: m.bounds, ...(m.interior ? { interior: m.interior } : {}) }));
  store.models = app.models;
  const modelRecipe = await loadJsonOr('/recipes/models.json', { models: [] });
  store.furnish = Object.fromEntries(modelRecipe.models.filter((m) => m.furnish).map((m) => [m.id, m.furnish]));
  await loadExistingTerrain();
  if (migrateCaves(store.world)) setInfo('Caves converted to the new format (entrances = tunnels crossing the ground): check them and Save.');
  updateStatus();
  emit('world');
  return {
    save: saveRecipe,
    isModified: () => recipeHash(store.world) !== app.savedHash,
    show: () => app.map.resize(),
    hide: () => app.playing && stopPlaying(),
  };
}

/**
 * Older caves: `entrances` (chamber + point on the ground + radius) become an outside chamber above that point and a
 * tunnel to it (a tunnel crossing the ground is the entrance now); tunnel radius and chamber floor are gone (the
 * radius runs between the chambers'). Returns true if anything changed.
 */
function migrateCaves(world) {
  let changed = false;
  const ground = (x, z) => (store.terrain ? store.terrain.heightmap.sample(x, z) : NaN);
  for (const c of world.caves ?? []) {
    for (const n of c.nodes ?? []) if ('floor' in n) (delete n.floor, (changed = true));
    for (const t of c.tunnels ?? []) if ('r' in t) (delete t.r, (changed = true));
    if (!c.entrances) continue;
    const ids = new Set(c.nodes.map((n) => n.id));
    let k = 1;
    for (const e of c.entrances) {
      const from = c.nodes.find((n) => n.id === e.node);
      if (!from) continue;
      while (ids.has(`out${k}`)) k++;
      const id = `out${k}`;
      ids.add(id);
      const g = ground(e.at[0], e.at[1]);
      // above the ground by more than its radius, so the tunnel surely crosses it
      const y = Number.isFinite(g) ? Math.round(g + e.r + 4) : from.p[1] + 40;
      c.nodes.push({ id, p: [e.at[0], y, e.at[1]], r: e.r });
      c.tunnels ??= [];
      c.tunnels.push({ from: from.id, to: id });
    }
    delete c.entrances;
    changed = true;
  }
  return changed;
}

/** Map view, select mode and tool: remembered by the engine between sessions. */
function restoreUiState() {
  const s = ctx.uiState;
  if (s.view && [s.view.cx, s.view.cz, s.view.scale].every(Number.isFinite)) {
    Object.assign(app.map.view, s.view);
    app.map.fitted = true;
  }
  if (s.selMode) app.map.setSelMode(s.selMode);
  if (s.xtool) app.map.setTool(s.xtool);
  const draw = app.map.draw.bind(app.map);
  let last = '';
  app.map.draw = () => {
    draw();
    const state = { view: { ...app.map.view }, selMode: store.selMode, xtool: store.xtool };
    const text = JSON.stringify(state);
    if (text !== last) {
      last = text;
      ctx.saveUiState(state);
    }
  };
}

// ---------------------------------------------------------------- build geometry / bake lights
//
// Two steps, each over the whole world:
//   Build geometry: terrain (heightmap + splat), caves (one mesh + the terrain's hole mask), scattered objects,
//                   water -> the project's assets/
//   Bake lights:    every static light into the terrain light map + the cave vertices, + the horizon map
// Badges in the top bar say which one is out of date.

const GEOMETRY_GENERATOR = `${TERRAIN_GENERATOR}+${SCATTER_GENERATOR}+${WATER_GENERATOR}+shore@2+${CAVE_GENERATOR}+${CAVE_SCATTER_GENERATOR}+${PLACED_GENERATOR}`;
/** the ground texture painted under placed buildings (no grass grows through their floors) */
const BUILDING_GROUND = 'path_dirt';
const LIGHTS_GENERATOR = `lights@2+${HORIZON_GENERATOR}`;

/** Everything the geometry depends on. */
const geometryRecipeInput = () => ({
  terrain: terrainRecipeInput(store.world, store.types, store.textures), // includes the terrain types' scatter rules
  models: app.models,
  // hand-placed models and how buildings are furnished
  placed: (store.world.models ?? []).map(({ id, model, p, yaw, scale }) => ({ id, model, x: p[0], z: p[2], yaw, scale })),
  furnish: store.furnish,
  // the cave shapes (not editor-only fields such as the parent)
  caves: (store.world.caves ?? []).map(({ id, seed, nodes, tunnels, roughness }) => ({ id, seed, nodes, tunnels, roughness })),
});
/** Everything the baked light depends on: the lights and the geometry they shine on. */
const lightsRecipeInput = () => ({ lights: store.world.lights ?? [], geometry: app.manifest.assets['world:geometry']?.recipeHash ?? null });

/** 'built' | 'stale' | 'not built' */
function geometryStatus() {
  if (!app.manifest.assets['world:geometry']) return 'not built';
  return isStale(app.manifest, 'world:geometry', geometryRecipeInput(), GEOMETRY_GENERATOR) ? 'stale' : 'built';
}

/** 'baked' | 'stale' | 'not baked' */
function lightsStatus() {
  if (!app.manifest.assets['world:lights']) return 'not baked';
  return isStale(app.manifest, 'world:lights', lightsRecipeInput(), LIGHTS_GENERATOR) ? 'stale' : 'baked';
}

/** Build geometry: generate the terrain and the caves, scatter the objects, build the water, and write them to the project's assets/. */
async function buildGeometry() {
  const v = validateWorld(store.world, store.types);
  if (v.errors.length) throw new Error(`Fix the ${v.errors.length} problem(s) listed on the left first.`);
  const t0 = performance.now();

  // terrain
  setInfo('Building the terrain…');
  const prep = prepareTerrain(store.world, store.types, store.textures);
  const result = await app.generator.generate(prep, { size: SIZE });
  setTerrain(result.heights, result.splat);
  // objects whose y follows a parent on the ground follow the new ground (one undo step, only if something moves)
  if (alignToParents(terrainAt, { dryRun: true })) edit(() => alignToParents(terrainAt));
  await saveRecipe();

  const { heights, splat, size, splatSize } = store.terrain;
  // hand-placed models (+ furniture inside buildings) and fences: on the new ground; their footprints get a ground
  // texture without grass (painted into the splat map before it is saved) and keep scattered trees out
  const ground0 = (x, z) => store.terrain.heightmap.sample(x, z);
  const placed = placeModels(store.world, app.models, store.furnish, ground0);
  const fences = placeFences(store.world, store.types, app.models, ground0);
  const singles = placeSingles(store.world, store.types, app.models, ground0); // e.g. one scarecrow per field
  fences.data.push(...singles.data);
  fences.count += singles.count;
  fences.warnings.push(...singles.warnings);
  paintFootprints(splat, splatSize, placed.buildings, terrainTextureList(store.textures).findIndex((t) => t.id === BUILDING_GROUND));
  let lo = Infinity;
  let hi = -Infinity;
  for (const h of heights) {
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  const hHeader = gridHeader({ width: size, height: size, type: 'u16', spacing: 1, range: [Math.floor(lo) - 1, Math.ceil(hi) + 1] });
  const sHeader = gridHeader({ width: splatSize, height: splatSize, type: 'u8', channels: 4, spacing: 2 });
  await saveFile('assets/world/layers.json', JSON.stringify(terrainLayers(store.textures, store.types), null, 2) + '\n');
  await saveFile('assets/world/heightmap.json', JSON.stringify(hHeader, null, 2) + '\n');
  await saveFile('assets/world/heightmap.bin', new Uint8Array(encodeGridFromFloat(hHeader, heights).buffer));
  await saveFile('assets/world/splat.json', JSON.stringify(sHeader, null, 2) + '\n');
  await saveFile('assets/world/splat.bin', new Uint8Array(splat.buffer)); // u32 little-endian = bytes A, B, weight, hole
  const files = ['world/layers.json', 'world/heightmap.json', 'world/heightmap.bin', 'world/splat.json', 'world/splat.bin'];

  const groundAt = (x, z) => store.terrain.heightmap.sample(x, z);

  // caves: one mesh for all of them + the terrain's hole mask (textures from the areas above; light: Build Lighting)
  const caveResults = [];
  for (const cave of store.world.caves ?? []) {
    setInfo(`Building cave ${cave.id}…`);
    caveResults.push(await app.caveGen.generate(cave, store.terrain.heightmap));
  }
  const caveInfo = { format: 'gothic-caves', version: 2, mesh: null, layers: caveLayers(), clusterTriangles: CLUSTER_TRIANGLES, caves: [], holes: null };
  let caveTriangles = 0;
  if (caveResults.length) {
    let n = 0;
    for (const c of caveResults) n += c.positions.length / 3;
    const xz = new Float32Array(n * 2);
    let k = 0;
    for (const c of caveResults) for (let v = 0; v < c.positions.length; v += 3) (xz[k++] = c.positions[v]), (xz[k++] = c.positions[v + 2]);
    const regions = await app.generator.regionsAt(prep, xz);
    const packed = packCaves(caveResults, regions);
    const holes = packHoles(caveResults);
    await saveFile('assets/world/caves.mesh', new Uint8Array(encodeMesh(packed.mesh)));
    await saveFile('assets/world/caveHoles.bin', holes.data);
    files.push('world/caves.mesh', 'world/caveHoles.bin');
    Object.assign(caveInfo, { mesh: 'world/caves.mesh', caves: packed.caves, holes: { file: 'world/caveHoles.bin', tileSize: HOLE_TILE, samples: HOLE_SAMPLES, tiles: holes.tiles } });
    for (const c of caveResults) caveTriangles += c.stats.triangles;
  }
  await saveFile('assets/world/caves.json', JSON.stringify(caveInfo) + '\n');
  files.push('world/caves.json');

  // objects scattered by the terrain types' rules (trees, rocks, ...)
  setInfo('Scattering objects…');
  const surface = withoutFootprints(withoutOpenings(scatterObjects(store.world, store.types, app.models, store.terrain.heightmap), caveResults), placed.buildings);
  // + objects on the cave floors and ceilings (terrain-types.json caveScatter: mushrooms, stones, roots)
  const inCaves = scatterCaves(caveResults, store.types.caveScatter ?? [], app.models, groundAt, store.world.seed ?? 0);
  const data = new Float32Array(surface.data.length + inCaves.data.length + placed.data.length + fences.data.length);
  data.set(surface.data);
  data.set(inCaves.data, surface.data.length);
  data.set(placed.data, surface.data.length + inCaves.data.length);
  data.set(fences.data, surface.data.length + inCaves.data.length + placed.data.length);
  const scattered = { data, count: surface.count + inCaves.count + placed.count + fences.count, perModel: { ...surface.perModel } };
  for (const [id, n] of Object.entries(inCaves.perModel)) scattered.perModel[`${id} (caves)`] = n;
  for (const [id, n] of Object.entries(placed.perModel)) scattered.perModel[`${id} (placed)`] = n;
  if (fences.count) scattered.perModel['fence sections + one-per-area'] = fences.count;
  for (const w of [...placed.warnings, ...fences.warnings]) console.warn(w);
  await saveFile('assets/world/objects.bin', new Uint8Array(scattered.data.buffer));
  await saveFile('assets/world/objects.json', JSON.stringify({ format: 'gothic-objects', version: 1, count: scattered.count, floatsPerObject: 8, models: app.models.map((m) => m.id) }, null, 2) + '\n');
  files.push('world/objects.json', 'world/objects.bin');

  // water: lakes (areas) + rivers (lines) -> one mesh, on the final ground
  setInfo('Building water…');
  const water = buildWater(store.world, groundAt);
  if (water.mesh) {
    await saveFile('assets/world/water.mesh', new Uint8Array(encodeMesh(water.mesh)));
    files.push('world/water.mesh');
  }
  const waterInfo = { format: 'gothic-water', version: 1, mesh: water.mesh ? 'world/water.mesh' : null, texture: 'water', textureSize: store.textures.size, lakes: water.lakes, rivers: water.rivers, triangles: water.triangles };
  await saveFile('assets/world/water.json', JSON.stringify(waterInfo, null, 2) + '\n');
  files.push('world/water.json');

  // shore map: where foliage rules marked "only near water" grow (reeds, cattails); on the splat map's grid
  setInfo('Building the shore map…');
  const shore = buildShoreMap(water.mesh, groundAt, splatSize);
  const shoreHeader = gridHeader({ width: splatSize, height: splatSize, type: 'u8', spacing: SHORE_SPACING });
  await saveFile('assets/world/shore.json', JSON.stringify(shoreHeader, null, 2) + '\n');
  await saveFile('assets/world/shore.bin', shore);
  files.push('world/shore.json', 'world/shore.bin');

  const manifest = await loadJsonOr('/assets/manifest.json', emptyManifest());
  for (const key of Object.keys(manifest.assets)) if (key === 'world:terrain' || key === 'world:heightmap' || key.startsWith('cave:')) delete manifest.assets[key]; // older per-step entries
  recordAsset(manifest, 'world:geometry', { files, recipeInput: geometryRecipeInput(), generator: GEOMETRY_GENERATOR });
  await saveFile('assets/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  app.manifest = manifest;
  emit('terrain');
  const objectText = Object.entries(scattered.perModel).map(([id, n]) => `${n} ${id}`).join(', ') || 'none';
  setInfo(`Built the terrain (heights ${lo.toFixed(1)}..${hi.toFixed(1)} m), ${caveResults.length} cave(s) (${caveTriangles} triangles), ${scattered.count} objects (${objectText}) and water (${water.lakes} lake(s), ${water.rivers} river(s), ${water.triangles} triangles) in ${((performance.now() - t0) / 1000).toFixed(1)} s.${caveResults.length || (store.world.lights ?? []).length ? ' Now Build Lighting.' : ''}`);
}

/**
 * Scattered objects without the ones standing in (or within 1 m of) a cave opening: the terrain is cut away there.
 * @param {{ data: Float32Array, count: number, perModel: Record<string, number> }} scattered  8 floats per object
 * @param {import('@gen/caves/caveGenerator.js').CaveResult[]} caves
 */
/**
 * Splat texels under placed buildings (+ 0.8 m around them): one ground texture without foliage, so no grass grows
 * through the floors. u32 per texel = bytes layer A, layer B, weight of B, hole.
 */
function paintFootprints(splat, splatSize, buildings, layer) {
  if (layer < 0 || !buildings.length) return;
  const spacing = 2; // meters per splat texel (world/splat.json)
  for (const poly of buildings) {
    const xs = poly.map((p) => p[0]);
    const zs = poly.map((p) => p[1]);
    const i0 = Math.max(0, Math.floor((Math.min(...xs) - 1) / spacing));
    const i1 = Math.min(splatSize - 1, Math.ceil((Math.max(...xs) + 1) / spacing));
    const j0 = Math.max(0, Math.floor((Math.min(...zs) - 1) / spacing));
    const j1 = Math.min(splatSize - 1, Math.ceil((Math.max(...zs) + 1) / spacing));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const x = i * spacing;
        const z = j * spacing;
        const near = pointInPolygon(x, z, poly) || poly.some((p, k) => distanceToSegment(x, z, p, poly[(k + 1) % poly.length]) < 0.8);
        if (!near) continue;
        const k = j * splatSize + i;
        splat[k] = (layer | (layer << 8)) | (splat[k] & 0xff000000); // keep the hole byte
      }
    }
  }
}

/** Scattered objects (trees, rocks) out of placed buildings (+ 1.5 m around them). */
function withoutFootprints(scattered, buildings) {
  if (!buildings.length) return scattered;
  const keep = [];
  const perModel = {};
  for (let o = 0; o < scattered.count; o++) {
    const x = scattered.data[o * 8];
    const z = scattered.data[o * 8 + 2];
    if (buildings.some((poly) => pointInPolygon(x, z, poly) || poly.some((p, k) => distanceToSegment(x, z, p, poly[(k + 1) % poly.length]) < 1.5))) continue;
    keep.push(o);
    const m = app.models[scattered.data[o * 8 + 5]];
    const id = m?.group ?? m?.id ?? '?';
    perModel[id] = (perModel[id] ?? 0) + 1;
  }
  const data = new Float32Array(keep.length * 8);
  keep.forEach((o, i) => data.set(scattered.data.subarray(o * 8, o * 8 + 8), i * 8));
  return { data, count: keep.length, perModel };
}

function withoutOpenings(scattered, caves) {
  const tiles = new Map();
  for (const c of caves) for (const t of c.holeTiles) tiles.set(`${t.i},${t.j}`, [...(tiles.get(`${t.i},${t.j}`) ?? []), t.data]);
  if (!tiles.size) return scattered;
  const step = HOLE_TILE / (HOLE_SAMPLES - 1);
  const maskAt = (x, z) => {
    const i = Math.floor(x / HOLE_TILE);
    const j = Math.floor(z / HOLE_TILE);
    const list = tiles.get(`${i},${j}`);
    if (!list) return Infinity;
    const a = Math.round((x - i * HOLE_TILE) / step);
    const b = Math.round((z - j * HOLE_TILE) / step);
    return Math.min(...list.map((d) => d[b * HOLE_SAMPLES + a]));
  };
  const keep = [];
  const perModel = {};
  for (let o = 0; o < scattered.count; o++) {
    const x = scattered.data[o * 8];
    const z = scattered.data[o * 8 + 2];
    if (maskAt(x, z) < 1) continue;
    keep.push(o);
    const m = app.models[scattered.data[o * 8 + 5]];
    const id = m?.group ?? m?.id ?? '?';
    perModel[id] = (perModel[id] ?? 0) + 1;
  }
  const data = new Float32Array(keep.length * 8);
  keep.forEach((o, k) => data.set(scattered.data.subarray(o * 8, o * 8 + 8), k * 8));
  return { data, count: keep.length, perModel };
}

/** Caves are textured like the terrain above them; they also need the terrain's slope rule for walls. */
function caveLayers() {
  const slope = store.types.slope;
  return { slope: Math.max(0, terrainTextureList(store.textures).findIndex((t) => t.id === slope.texture)), slopeFrom: slope.fromDeg, slopeTo: slope.toDeg };
}

/** Bake lights: every static light into the terrain light map, and the terrain shadows. */
async function bakeLights() {
  if (!app.manifest.assets['world:geometry'] || !store.terrain) throw new Error('Build Geometry first.');
  if (geometryStatus() === 'stale') throw new Error('The geometry is out of date (the map changed): Build Geometry first, then Build Lighting.');
  await saveRecipe();
  const t0 = performance.now();
  const lights = store.world.lights ?? [];

  setInfo('Baking the terrain light map…');
  const patches = bakeTerrain(lights, store.terrain.heightmap, store.terrain.splatSize);
  const lightFile = {
    format: 'gothic-lights',
    version: 1,
    spacing: LIGHTMAP_SPACING,
    patches: patches.map((p) => ({ x0: p.x0, z0: p.z0, w: p.w, h: p.h, data: bytesToBase64(p.data) })),
  };
  await saveFile('assets/world/lights.json', JSON.stringify(lightFile) + '\n');
  const files = ['world/lights.json'];

  // horizon map: terrain shadows of the sun / moon at every time of day, and how open the sky is
  setInfo('Baking the horizon map (terrain shadows)…');
  const { heights, size } = store.terrain;
  const horizon = await bakeHorizon(ctx.gpu.device, heights, size);
  const both = new Uint8Array(horizon.a.length * 2);
  both.set(horizon.a, 0);
  both.set(horizon.b, horizon.a.length);
  await saveFile('assets/world/horizon.json', JSON.stringify({ format: 'gothic-horizon', version: 1, width: horizon.width, height: horizon.height, spacing: horizon.spacing, directions: 8 }, null, 2) + '\n');
  await saveFile('assets/world/horizon.bin', both);
  files.push('world/horizon.json', 'world/horizon.bin');

  // caves: rewrite the baked-light bytes of every vertex, the geometry stays as built
  const caveInfo = await loadJsonOr('/assets/world/caves.json', null);
  if (caveInfo?.mesh) {
    setInfo('Baking lights into the caves…');
    const bytes = await loadBytes(`/assets/${caveInfo.mesh}`);
    if (!bytes) throw new Error(`${caveInfo.mesh} is missing: Build Geometry again.`);
    const mesh = parseMesh(bytes.buffer.slice(0));
    bakeVertices(mesh, lights, CAVE_BAKED_OFFSET);
    await saveFile(`assets/${caveInfo.mesh}`, new Uint8Array(encodeMesh(mesh)));
    files.push(caveInfo.mesh);
  }

  const manifest = await loadJsonOr('/assets/manifest.json', emptyManifest());
  recordAsset(manifest, 'world:lights', { files, recipeInput: lightsRecipeInput(), generator: LIGHTS_GENERATOR });
  await saveFile('assets/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  app.manifest = manifest;
  emit('terrain');
  setInfo(`Baked ${lights.length} light(s) into the terrain${caveInfo?.mesh ? ' and the caves' : ''}, and the terrain shadows (horizon map), in ${((performance.now() - t0) / 1000).toFixed(1)} s.`);
}

/** Show the terrain that is already built (if any). */
async function loadExistingTerrain() {
  try {
    const hGrid = await loadGrid('/assets/world/heightmap');
    let splat = new Uint32Array(((SIZE - 1) / 2 + 1) ** 2);
    try {
      const sGrid = await loadGrid('/assets/world/splat');
      splat = new Uint32Array(sGrid.data.buffer.slice(0));
    } catch {
      /* no splat yet */
    }
    setTerrain(gridToFloat32(hGrid), splat);
    setInfo('Showing the built terrain.');
  } catch {
    setInfo('Nothing built yet: press Build Geometry.');
  }
}

function setTerrain(heights, splat) {
  store.terrain = { heights, splat, size: SIZE, splatSize: (SIZE - 1) / 2 + 1, heightmap: new Heightmap(SIZE, SIZE, 1, heights) };
  app.map.setShade(makeShade(heights, SIZE));
  emit('terrain');
}

// ---------------------------------------------------------------- toolbar

function setupToolbar() {
  $('build').onclick = () => run(buildGeometry);
  $('bake').onclick = () => run(bakeLights);
  $('play').onclick = () => (app.playing ? stopPlaying() : run(play));

  const modeButtons = [...root.querySelectorAll('#sel-modes button')];
  for (const b of modeButtons) b.addEventListener('click', () => app.map.setSelMode(/** @type {HTMLElement} */ (b).dataset.mode));
  const toolButtons = [...root.querySelectorAll('#xtools [data-xtool]')];
  for (const b of toolButtons) b.addEventListener('click', () => app.map.setTool(/** @type {any} */ (/** @type {HTMLElement} */ (b).dataset.xtool)));
  const showMode = () => {
    modeButtons.forEach((b) => b.classList.toggle('active', /** @type {HTMLElement} */ (b).dataset.mode === store.selMode));
    toolButtons.forEach((b) => b.classList.toggle('active', /** @type {HTMLElement} */ (b).dataset.xtool === store.xtool));
  };
  store.listeners.add(showMode);
  showMode();
  $('pivot-reset').onclick = () => app.map.resetPivot();
}

// ---------------------------------------------------------------- ▶ play

/**
 * ▶ Play: the game on the exported world (what Build Geometry / Build Lighting / the labs wrote), from the
 * Player Start (or above the map center). The loaded game is kept while the exported files stay the same
 * (same manifest), so the next ▶ starts at once.
 */
async function play() {
  if (!app.manifest.assets['world:geometry']) throw new Error('Build Geometry first.');
  // (+ the graphics settings applied while loading: texture / impostor quality)
  const manifestText = JSON.stringify(await loadJsonOr('/assets/manifest.json', emptyManifest())) + `|${graphics.textureQuality}|${graphics.impostorQuality}`;
  if (!app.game || app.gameKey !== manifestText) {
    app.game?.destroy();
    app.game = null;
    app.game = await Game.load(ctx.gpu, $('game-stage'), { onProgress: setHint });
    app.gameKey = manifestText;
  }
  app.playing = true;
  $('map').hidden = true;
  $('view-toolbar').hidden = true; // editing tools: not while playing
  $('game-stage').hidden = false;
  const button = $('play');
  button.textContent = '■ Stop';
  button.classList.add('stop');
  const start = store.world.players?.[0];
  const cx = app.map.view.cx;
  const cz = app.map.view.cz;
  app.game.start(start ? { p: start.p, yaw: start.yaw ?? 0 } : { p: [cx, (store.terrain?.heightmap.sample(cx, cz) ?? 0) + 60, cz], yaw: 0 });
  setHint(`${start ? 'Playing from the Player Start.' : 'No Player Start: add one (+ Add > Player start). Starting above the map center.'} Click to capture the mouse, WASD, F = walk / fly, F2 = game settings, F3 = debug, Esc releases the mouse, ■ Stop returns to the map.`);
}

function stopPlaying() {
  app.playing = false;
  app.game?.stop();
  $('map').hidden = false;
  $('view-toolbar').hidden = false;
  $('game-stage').hidden = true;
  const button = $('play');
  button.textContent = '▶ Play';
  button.classList.remove('stop');
  app.map.resize();
  setHint('');
}

async function run(fn) {
  if (app.busy) return;
  app.busy = true;
  document.body.classList.add('busy');
  try {
    await fn();
  } catch (err) {
    console.error(err);
    setInfo(String(err.message ?? err), true);
  } finally {
    app.busy = false;
    document.body.classList.remove('busy');
    updateStatus();
  }
}

async function saveRecipe() {
  const v = validateWorld(store.world, store.types);
  await saveFile('recipes/world.json', prettyJson(store.world) + '\n');
  await exportPlayerStart();
  app.savedHash = recipeHash(store.world);
  setInfo(v.errors.length ? `Saved, but with ${v.errors.length} problem(s): see the list on the left.` : 'Saved recipes/world.json.');
}

/** The game's start position: assets/world/player.json (tiny, written with every save). */
async function exportPlayerStart() {
  const pl = store.world.players?.[0];
  if (!pl) return;
  const file = { format: 'gothic-player-start', version: 1, p: pl.p, yaw: pl.yaw ?? 0 };
  await saveFile('assets/world/player.json', JSON.stringify(file) + '\n');
  const manifest = await loadJsonOr('/assets/manifest.json', emptyManifest());
  recordAsset(manifest, 'world:player', { files: ['world/player.json'], recipeInput: { player: pl }, generator: 'player@1' });
  await saveFile('assets/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  app.manifest = manifest;
}

// ---------------------------------------------------------------- status

function updateStatus() {
    const geo = geometryStatus();
  const lit = lightsStatus();
  const cls = (st) => (st === 'built' || st === 'baked' ? 'ok' : st === 'stale' ? 'stale' : 'missing');
  const text = (st) => ({ built: 'Up to date', baked: 'Up to date', stale: 'Needs rebuild' })[st] ?? 'Not built';
  ctx.modifiedChanged();
  $('badges').replaceChildren(badge(`Geometry: ${text(geo)}`, cls(geo)), badge(`Lighting: ${text(lit)}`, cls(lit)));
  /** @type {HTMLButtonElement} */ ($('build')).classList.toggle('primary', geo !== 'built');
  /** @type {HTMLButtonElement} */ ($('bake')).classList.toggle('primary', geo === 'built' && lit !== 'baked');
}

function badge(text, cls) {
  const s = document.createElement('span');
  s.className = `badge ${cls}`;
  s.textContent = text;
  return s;
}

function setInfo(text, isError = false) {
  const el = $('info');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function setHint(text) {
  $('hint').textContent = text;
}
