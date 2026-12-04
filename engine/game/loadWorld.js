// Loads everything the game shows from the open project's exported assets (/assets/..., written by the tools'
// Build Geometry / Build Lighting / exports) into a renderer + physics world.

import { loadGrid } from '../io/grid.js';
import { loadObjects } from '../io/objects.js';
import { loadWater } from '../io/water.js';
import { loadHorizon } from '../io/horizon.js';
import { base64ToBytes } from '../io/base64.js';
import { createPhysics } from '../physics/physics.js';
import { parseMesh } from '../io/mesh.js';
import { Heightmap } from '../world/heightmap.js';
import { Renderer } from '../render/renderer.js';
import { loadTerrainSurface } from '../render/terrainSurface.js';
import { graphics } from './settings.js';

/**
 * @param {{ device: GPUDevice, context: GPUCanvasContext, format: GPUTextureFormat }} gpu
 * @param {(text: string) => void} progress
 */
export async function loadWorld(gpu, progress) {
  progress('Loading terrain…');
  const grid = await loadGrid('/assets/world/heightmap').catch(() => null);
  if (!grid) throw new Error('This project has no built world yet: open the World Editor and press Build Geometry.');
  const heightmap = Heightmap.fromGrid(grid);

  progress('Loading textures…');
  const splatGrid = await loadGrid('/assets/world/splat').catch(() => null);
  const splat = splatGrid ? { size: splatGrid.header.width, spacing: splatGrid.header.spacing, data: /** @type {Uint8Array} */ (splatGrid.data) } : null;
  const layers = await json('/assets/world/layers.json');
  if (!splat || !layers) console.warn('No splat map / layers.json: Build Geometry in the World Editor. Showing one plain color.');
  // graphics "texture quality": top mip levels left out (applies when the world loads)
  const skipMips = graphics.textureQuality;
  const surface = await loadTerrainSurface(gpu.device, { ...(layers ?? { layers: [], size: 4, tileMeters: 4 }), name: 'terrain', skipMips });
  const renderer = new Renderer(gpu, heightmap, surface, splat);
  // ground foliage: each terrain texture's rules + the card pictures (world/layers.json, from Build Geometry)
  if (layers?.foliageCards?.length) {
    const cards = await loadTerrainSurface(gpu.device, { layers: layers.foliageCards, size: layers.size, tileMeters: 1, maxLayers: 256, name: 'foliage cards', skipMips });
    renderer.foliage.setFoliage(layers, cards);
    const shore = await loadGrid('/assets/world/shore').catch(() => null); // where reeds etc. grow (near water)
    if (shore) renderer.foliage.setShore({ width: shore.header.width, height: shore.header.height, data: /** @type {Uint8Array} */ (shore.data) });
  }

  progress('Loading caves…');
  const caves = await loadCaves();
  renderer.setCaves(caves.data, caves.holes);
  // collisions (Rapier): terrain (with the cave openings), the cave mesh, placed objects' colliders
  const physics = await createPhysics();
  physics.addTerrain(heightmap, caves.holes);
  if (caves.data) physics.addMesh(caves.data.mesh);
  const lights = await json('/assets/world/lights.json'); // terrain light map of the static lights (Build Lighting)
  if (lights) renderer.setBakedLight(lights.patches.map((p) => ({ ...p, data: base64ToBytes(p.data) })));

  progress('Loading objects…');
  const objects = await loadObjects(gpu.device, { skipMips, impostorSkipMips: graphics.impostorQuality });
  if (objects) {
    renderer.objects.setTextures(objects.textures);
    if (objects.impostors) renderer.objects.setImpostors(objects.impostors);
    renderer.objects.setObjects(objects.placed, objects.models);
    physics.addObjects(objects.placed, objects.models);
  }
  physics.finish();
  renderer.frame.setHorizon(await loadHorizon()); // terrain shadows (Build Lighting)
  const water = await loadWater(gpu.device, undefined, skipMips);
  if (water) {
    renderer.water.setSurface(water.surface);
    renderer.water.setMesh(water.mesh);
  }
  const player = await json('/assets/world/player.json'); // the player start (world editor)

  return { heightmap, surface, renderer, physics, player };
}

/** A JSON file of the project, or null when missing. */
async function json(url) {
  const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
  if (!res?.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
  return res.json();
}

/**
 * world/caves.json (Build Geometry): one mesh for all caves + the terrain's hole mask tiles. Nothing when the file or
 * the mesh is missing (an older build: Build Geometry again).
 * @returns {Promise<{ data: { mesh: import('../io/mesh.js').MeshData, caves: { id: string, bounds: number[] }[], layers: any } | null, holes: { tiles: number[][], data: Uint8Array, samples: number } | null }>}
 */
async function loadCaves() {
  const info = await json('/assets/world/caves.json');
  if (!info || info.version !== 2 || !info.mesh) return { data: null, holes: null };
  const bytes = await fetchBytes(`/assets/${info.mesh}`);
  if (!bytes) return { data: null, holes: null };
  const mesh = parseMesh(bytes);
  let holes = null;
  if (info.holes?.tiles?.length) {
    const h = await fetchBytes(`/assets/${info.holes.file}`);
    if (h) holes = { tiles: info.holes.tiles, data: new Uint8Array(h), samples: info.holes.samples };
  }
  return { data: { mesh, caves: info.caves, layers: info.layers }, holes };
}

/** A binary file of the project, or null when missing. */
async function fetchBytes(url) {
  const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
  if (!res?.ok || (res.headers.get('content-type') ?? '').includes('html')) return null;
  return res.arrayBuffer();
}
