// World editor: edit content/recipes/world.json (areas, height points, paths, caves, lights, ...),
// build the geometry (terrain + caves) and bake the lights on the GPU, look at it (map + ▶ play).

import { initGpu, GpuUnsupportedError } from '@engine/gpu/device.js';
import { emptyManifest, isStale, recipeHash, recordAsset } from '@engine/io/manifest.js';
import { encodeGridFromFloat, gridHeader, gridToFloat32, loadGrid } from '@engine/io/grid.js';
import { Heightmap } from '@engine/world/heightmap.js';
import { TerrainGenerator } from '@gen/terrain/generator.js';
import { TERRAIN_GENERATOR, prepareTerrain, terrainLayers, terrainRecipeInput, terrainTextureList } from '@gen/terrain/prepare.js';
import { loadTerrainSurface } from '@engine/render/terrainSurface.js';
import { validateWorld } from '@gen/recipes/validate.js';
import { prettyJson } from '@gen/recipes/format.js';
import { loadBytes, loadJson, loadJsonOr, saveFile } from '@ui/files.js';
import { CaveGenerator, CAVE_GENERATOR, CAVE_BAKED_OFFSET } from '@gen/caves/caveGenerator.js';
import { base64ToBytes, bytesToBase64 } from '@engine/io/base64.js';
import { encodeMesh, parseMesh } from '@engine/io/mesh.js';
import { bakeTerrain, bakeVertices, LIGHTMAP_SPACING } from '@gen/lights/bake.js';
import { scatterObjects, SCATTER_GENERATOR } from '@gen/scatter/scatter.js';
import { scatterCaves, CAVE_SCATTER_GENERATOR } from '@gen/scatter/caveScatter.js';
import { loadObjects } from '@engine/io/objects.js';
import { loadWater } from '@engine/io/water.js';
import { loadHorizon } from '@engine/io/horizon.js';
import { bakeHorizon, HORIZON_GENERATOR } from '@gen/bake/horizon.js';
import { buildWater, WATER_GENERATOR } from '@gen/water/water.js';
import { buildShoreMap, SHORE_SPACING } from '@gen/water/shore.js';
import { edit, emit, store } from './store.js';
import { alignToParents, terrainAt } from './parentHeight.js';
import { MapView } from './map.js';
import { setupPanels } from './panels.js';
import { View3D } from './view3d.js';
import { makeShade } from './shade.js';
import * as geometry from './geometry.js';
import { bindSaveShortcut } from '@ui/shortcuts.js';

const SIZE = 2049;
const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

const app = {
  /** @type {TerrainGenerator} */ generator: /** @type {any} */ (null),
  /** @type {MapView} */ map: /** @type {any} */ (null),
  /** @type {View3D} */ view3d: /** @type {any} */ (null),
  /** @type {import('@engine/render/terrainSurface.js').TerrainSurface} */ surface: /** @type {any} */ (null),
  /** @type {CaveGenerator} */ caveGen: /** @type {any} */ (null),
  manifest: emptyManifest(),
  savedHash: '',
  busy: false,
  /** exported model variants (assets/models/models.json): what scatter rules can place (by group or id) */
  models: /** @type {{ id: string, group?: string }[]} */ ([]),
};

main().catch((err) => {
  console.error(err);
  $('fatal').hidden = false;
  $('fatal').textContent = err instanceof GpuUnsupportedError ? err.message : `Error: ${err.message}\n\nThe tools need the dev server: npm run dev`;
});

async function main() {
  const gpu = await initGpu(document.createElement('canvas'));
  app.generator = new TerrainGenerator(gpu.device);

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
  const layers = terrainLayers(store.textures, store.types);
  app.surface = await loadTerrainSurface(gpu.device, layers);
  app.view3d = new View3D(gpu.device, /** @type {HTMLCanvasElement} */ ($('view3d')), app.surface);
  app.caveGen = new CaveGenerator(gpu.device);
  if (layers.foliageCards.length) {
    app.view3d.setFoliage(layers, await loadTerrainSurface(gpu.device, { layers: layers.foliageCards, size: layers.size, tileMeters: 1, maxLayers: 256 }));
  }
  setupPanels($('objects'), $('props'), {
    map: app.map,
    onStatus: setHint,
  });
  setupToolbar();
  store.listeners.add((what) => {
    if (what === 'world' || what === 'terrain') updateStatus();
  });

  app.models = (await loadJsonOr('/assets/models/models.json', { models: [] })).models.map((m) => ({ id: m.id, group: m.group }));
  await loadExistingTerrain();
  await loadExistingCaves();
  await showObjects();
  await showWater();
  await loadExistingLights();
  updateStatus();
  emit('world');
}

// ---------------------------------------------------------------- build geometry / bake lights
//
// Two steps, each over the whole world:
//   Build geometry: terrain (heightmap + splat), every cave mesh, scattered objects, water -> content/assets
//                   (no light in the caves yet)
//   Bake lights:    every static light into the terrain light map and into every cave mesh
// Badges in the top bar say which one is out of date.

const GEOMETRY_GENERATOR = `${TERRAIN_GENERATOR}+${CAVE_GENERATOR}+${SCATTER_GENERATOR}+${WATER_GENERATOR}+shore@1+${CAVE_SCATTER_GENERATOR}`;
const LIGHTS_GENERATOR = `lights@2+${HORIZON_GENERATOR}`;

/** Everything the geometry depends on. */
const geometryRecipeInput = () => ({
  terrain: terrainRecipeInput(store.world, store.types, store.textures), // includes the terrain types' scatter rules
  caves: store.world.caves ?? [],
  models: app.models,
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

/** Caves are textured like the terrain above them; they also need the terrain's slope rule for walls. */
function caveLayers() {
  const slope = store.types.slope;
  return { slope: Math.max(0, terrainTextureList(store.textures).findIndex((t) => t.id === slope.texture)), slopeFrom: slope.fromDeg, slopeTo: slope.toDeg };
}

/** caves.json stores a hole mask patch as base64 text */
const holeToJson = (h) => (h ? { x0: h.x0, z0: h.z0, w: h.w, h: h.h, data: bytesToBase64(h.data) } : null);
const holeFromJson = (h) => (h ? { ...h, data: base64ToBytes(h.data) } : null);

/** Build geometry: generate the terrain and all cave meshes and write them to content/assets. */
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
  const files = ['world/layers.json', 'world/heightmap.json', 'world/heightmap.bin', 'world/splat.json', 'world/splat.bin', 'world/caves.json'];

  // caves (textures from the areas above; light comes from Bake lights)
  const info = { format: 'gothic-caves', version: 1, layers: caveLayers(), caves: [] };
  const regionsAt = (xz) => app.generator.regionsAt(prep, xz);
  const groundAt = (x, z) => store.terrain.heightmap.sample(x, z);
  let triangles = 0;
  const caveMeshes = []; // for the cave scatter (mushrooms, stones, roots)
  for (const cave of store.world.caves ?? []) {
    setInfo(`Building cave ${cave.id}…`);
    const { mesh, holes, stats } = await app.caveGen.generate(cave, groundAt, regionsAt, []);
    caveMeshes.push({ id: cave.id, mesh });
    const file = `caves/${cave.id}.mesh`;
    await saveFile(`assets/${file}`, new Uint8Array(encodeMesh(mesh)));
    info.caves.push({ id: cave.id, mesh: file, bounds: mesh.bounds.map((b) => Math.round(b * 100) / 100), hole: holeToJson(holes) });
    files.push(file);
    triangles += stats.triangles;
  }
  await saveFile('assets/world/caves.json', JSON.stringify(info, null, 2) + '\n');
  await showCaves(info, new Map());

  // objects scattered by the terrain types' rules (trees, rocks, ...)
  setInfo('Scattering objects…');
  const surface = scatterObjects(store.world, store.types, app.models, store.terrain.heightmap);
  // + objects on the cave floors and ceilings (terrain-types.json caveScatter)
  const inCaves = scatterCaves(caveMeshes, store.types.caveScatter ?? [], app.models, groundAt, store.world.seed ?? 0);
  const scattered = {
    data: Float32Array.from([...surface.data, ...inCaves.data]),
    count: surface.count + inCaves.count,
    perModel: { ...surface.perModel },
  };
  for (const [id, n] of Object.entries(inCaves.perModel)) scattered.perModel[`${id} (caves)`] = n;
  await saveFile('assets/world/objects.bin', new Uint8Array(scattered.data.buffer));
  await saveFile('assets/world/objects.json', JSON.stringify({ format: 'gothic-objects', version: 1, count: scattered.count, floatsPerObject: 8, models: app.models.map((m) => m.id) }, null, 2) + '\n');
  files.push('world/objects.json', 'world/objects.bin');
  await showObjects();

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
  await showWater();

  // shore map: where foliage rules marked "only near water" grow (reeds, cattails); on the splat map's grid
  setInfo('Building the shore map…');
  const shore = buildShoreMap(water.mesh, groundAt, splatSize);
  const shoreHeader = gridHeader({ width: splatSize, height: splatSize, type: 'u8', spacing: SHORE_SPACING });
  await saveFile('assets/world/shore.json', JSON.stringify(shoreHeader, null, 2) + '\n');
  await saveFile('assets/world/shore.bin', shore);
  files.push('world/shore.json', 'world/shore.bin');
  app.view3d.setShore({ width: splatSize, height: splatSize, data: shore });

  const manifest = await loadJsonOr('/assets/manifest.json', emptyManifest());
  for (const key of Object.keys(manifest.assets)) if (key === 'world:terrain' || key === 'world:heightmap' || key.startsWith('cave:')) delete manifest.assets[key]; // older per-step entries
  recordAsset(manifest, 'world:geometry', { files, recipeInput: geometryRecipeInput(), generator: GEOMETRY_GENERATOR });
  await saveFile('assets/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  app.manifest = manifest;
  emit('terrain');
  const caves = info.caves.length;
  const objectText = Object.entries(scattered.perModel).map(([id, n]) => `${n} ${id}`).join(', ') || 'none';
  setInfo(`Built the terrain (heights ${lo.toFixed(1)}..${hi.toFixed(1)} m), ${caves} cave(s) (${triangles} triangles), ${scattered.count} objects (${objectText}) and water (${water.lakes} lake(s), ${water.rivers} river(s), ${water.triangles} triangles) in ${((performance.now() - t0) / 1000).toFixed(1)} s.${caves || (store.world.lights ?? []).length ? ' Now Build Lighting.' : ''}`);
}

/** Bake lights: every static light into the terrain light map and into every cave mesh. */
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
  app.view3d.setBakedLight(patches);
  const files = ['world/lights.json'];

  // horizon map: terrain shadows of the sun / moon at every time of day, and how open the sky is
  setInfo('Baking the horizon map (terrain shadows)…');
  const { heights, size } = store.terrain;
  const horizon = await bakeHorizon(app.view3d.gpu.device, heights, size);
  const both = new Uint8Array(horizon.a.length * 2);
  both.set(horizon.a, 0);
  both.set(horizon.b, horizon.a.length);
  await saveFile('assets/world/horizon.json', JSON.stringify({ format: 'gothic-horizon', version: 1, width: horizon.width, height: horizon.height, spacing: horizon.spacing, directions: 8 }, null, 2) + '\n');
  await saveFile('assets/world/horizon.bin', both);
  app.view3d.setHorizon(horizon);
  files.push('world/horizon.json', 'world/horizon.bin');

  // cave meshes: rewrite the baked-light bytes of every vertex, the geometry stays as built
  const info = await loadJsonOr('/assets/world/caves.json', null);
  const meshes = new Map();
  for (const c of info?.caves ?? []) {
    setInfo(`Baking lights into cave ${c.id}…`);
    const bytes = await loadBytes(`/assets/${c.mesh}`);
    if (!bytes) throw new Error(`${c.mesh} is missing: Build Geometry again.`);
    const mesh = parseMesh(bytes.buffer.slice(0));
    bakeVertices(mesh, lights, CAVE_BAKED_OFFSET);
    await saveFile(`assets/${c.mesh}`, new Uint8Array(encodeMesh(mesh)));
    meshes.set(c.id, mesh);
    files.push(c.mesh);
  }
  if (info) await showCaves(info, meshes);

  const manifest = await loadJsonOr('/assets/manifest.json', emptyManifest());
  recordAsset(manifest, 'world:lights', { files, recipeInput: lightsRecipeInput(), generator: LIGHTS_GENERATOR });
  await saveFile('assets/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  app.manifest = manifest;
  emit('terrain');
  setInfo(`Baked ${lights.length} light(s) into the terrain and ${meshes.size} cave(s), and the terrain shadows (horizon map), in ${((performance.now() - t0) / 1000).toFixed(1)} s.`);
}

/**
 * Show the caves of a caves.json in the 3D view (meshes given, or loaded from content/assets) and drop
 * caves that are gone.
 */
async function showCaves(info, meshes) {
  const ids = new Set(info.caves.map((c) => c.id));
  for (const id of app.view3d.caveIds()) if (!ids.has(id)) app.view3d.removeCave(id);
  for (const c of info.caves) {
    let mesh = meshes.get(c.id);
    if (!mesh) {
      const bytes = await loadBytes(`/assets/${c.mesh}`);
      if (!bytes) continue;
      mesh = parseMesh(bytes.buffer);
    }
    app.view3d.setCave(c.id, mesh, holeFromJson(c.hole), info.layers);
  }
}

/** Placed objects in the 3D view (what Build geometry exported). */
async function showObjects() {
  try {
    app.view3d.setObjects(await loadObjects(app.view3d.gpu.device));
  } catch (err) {
    console.warn('objects not shown:', err);
  }
}

async function showWater() {
  try {
    app.view3d.setWater(await loadWater(app.view3d.gpu.device));
  } catch (err) {
    console.warn('water not shown:', err);
  }
}

async function loadExistingLights() {
  const info = await loadJsonOr('/assets/world/lights.json', null);
  if (info) app.view3d.setBakedLight(info.patches.map((p) => ({ ...p, data: base64ToBytes(p.data) })));
  app.view3d.setHorizon(await loadHorizon());
}

async function loadExistingCaves() {
  const info = await loadJsonOr('/assets/world/caves.json', null);
  if (info) await showCaves(info, new Map());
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
    const shore = await loadGrid('/assets/world/shore').catch(() => null); // reeds etc. grow near water
    if (shore) app.view3d.setShore({ width: shore.header.width, height: shore.header.height, data: /** @type {Uint8Array} */ (shore.data) });
    setInfo('Showing the built terrain.');
  } catch {
    setInfo('Nothing built yet: press Build Geometry.');
  }
}

function setTerrain(heights, splat) {
  store.terrain = { heights, splat, size: SIZE, splatSize: (SIZE - 1) / 2 + 1, heightmap: new Heightmap(SIZE, SIZE, 1, heights) };
  app.map.setShade(makeShade(heights, SIZE));
  app.view3d.setHeightmap(store.terrain.heightmap, { size: store.terrain.splatSize, spacing: 2, data: new Uint8Array(splat.buffer) });
  emit('terrain');
}

// ---------------------------------------------------------------- toolbar

function setupToolbar() {
  bindSaveShortcut($('save'));
  $('save').onclick = () => run(saveRecipe);
  $('build').onclick = () => run(buildGeometry);
  $('bake').onclick = () => run(bakeLights);

  // ▶ play: the 3D view from the player start (or the map center without one); ■ stops back to the map
  const play = $('play');
  let playing = false;
  const stop = () => {
    playing = false;
    $('map').hidden = false;
    $('view3d').hidden = true;
    play.textContent = '▶ Play';
    play.classList.remove('stop');
    app.view3d.hide();
    app.map.resize();
    setHint('');
  };
  play.onclick = () => {
    if (playing) return stop();
    if (!store.terrain) return setHint('Build Geometry first.');
    playing = true;
    $('map').hidden = true;
    $('view3d').hidden = false;
    play.textContent = '■ Stop';
    play.classList.add('stop');
    const start = store.world.players?.[0];
    if (start) app.view3d.play(start.p, start.yaw ?? 0);
    else app.view3d.show(app.map.view.cx, app.map.view.cz);
    setHint(`${start ? 'Playing from the player start.' : 'No Player Start: add one (+ Add > Player start). Flying from the map center.'} Click to capture the mouse, WASD to fly, Shift = fast, Esc releases the mouse, ■ Stop returns to the map.`);
  };

  const modeButtons = [...document.querySelectorAll('#sel-modes button')];
  for (const b of modeButtons) b.addEventListener('click', () => app.map.setSelMode(/** @type {HTMLElement} */ (b).dataset.mode));
  const toolButtons = [...document.querySelectorAll('#xtools [data-xtool]')];
  for (const b of toolButtons) b.addEventListener('click', () => app.map.setTool(/** @type {any} */ (/** @type {HTMLElement} */ (b).dataset.xtool)));
  const showMode = () => {
    modeButtons.forEach((b) => b.classList.toggle('active', /** @type {HTMLElement} */ (b).dataset.mode === store.selMode));
    toolButtons.forEach((b) => b.classList.toggle('active', /** @type {HTMLElement} */ (b).dataset.xtool === store.xtool));
  };
  store.listeners.add(showMode);
  showMode();
  $('pivot-reset').onclick = () => app.map.resetPivot();

  const terrainBox = /** @type {HTMLInputElement} */ ($('show-terrain'));
  const areasBox = /** @type {HTMLInputElement} */ ($('show-areas'));
  terrainBox.onchange = () => {
    app.map.showTerrain = terrainBox.checked;
    app.map.requestDraw();
  };
  areasBox.onchange = () => {
    app.map.showAreas = areasBox.checked;
    app.map.requestDraw();
  };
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
  setInfo(v.errors.length ? `Saved, but with ${v.errors.length} problem(s): see the list on the left.` : 'Saved content/recipes/world.json.');
}

/** The game's start position: content/assets/world/player.json (tiny, written with every save). */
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
  const unsaved = recipeHash(store.world) !== app.savedHash;
  const geo = geometryStatus();
  const lit = lightsStatus();
  const cls = (st) => (st === 'built' || st === 'baked' ? 'ok' : st === 'stale' ? 'stale' : 'missing');
  const text = (st) => ({ built: 'Up to date', baked: 'Up to date', stale: 'Needs rebuild' })[st] ?? 'Not built';
  $('save').textContent = unsaved ? 'Save*' : 'Save';
  $('save').classList.toggle('primary', unsaved);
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
