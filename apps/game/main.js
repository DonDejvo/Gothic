import { GpuUnsupportedError, initGpu } from '@engine/gpu/device.js';
import { loadGrid } from '@engine/io/grid.js';
import { parseMesh } from '@engine/io/mesh.js';
import { loadObjects } from '@engine/io/objects.js';
import { loadWater } from '@engine/io/water.js';
import { loadHorizon } from '@engine/io/horizon.js';
import { advanceHours, dayLight } from '@engine/world/dayCycle.js';
import { createPhysics } from '@engine/physics/physics.js';
import { EYE_HEIGHT, WalkController } from '@engine/camera/walkController.js';
import { base64ToBytes } from '@engine/io/base64.js';
import { Heightmap } from '@engine/world/heightmap.js';
import { TerrainQuadtree } from '@engine/world/quadtree.js';
import { Camera } from '@engine/camera/camera.js';
import { FlyController } from '@engine/camera/flyController.js';
import { Input } from '@engine/core/input.js';
import { startLoop } from '@engine/core/loop.js';
import { Torch } from '@engine/core/torch.js';
import { extractPlanes } from '@engine/math/frustum.js';
import { Renderer } from '@engine/render/renderer.js';
import { loadTerrainSurface } from '@engine/render/terrainSurface.js';
import { DebugOverlay } from '@engine/render/debug/overlay.js';
import { QuadtreeMap } from '@engine/render/debug/quadtreeMap.js';

const WORLD_SIZE = 2048;

const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('view'));
const message = /** @type {HTMLElement} */ (document.getElementById('message'));

main().catch((err) => {
  console.error(err);
  message.hidden = false;
  message.textContent =
    err instanceof GpuUnsupportedError
      ? `${err.message}\nUse Chrome on Android 12+, Safari on iOS 26+, or a current desktop browser.`
      : `Error: ${err.message}`;
});

async function main() {
  const gpu = await initGpu(canvas);

  message.textContent = 'Loading terrain…';
  let grid;
  try {
    grid = await loadGrid('/assets/world/heightmap');
  } catch {
    throw new Error('No terrain found in content/assets/world/.\nRun: npm run make:test-world');
  }
  const heightmap = Heightmap.fromGrid(grid);
  const quadtree = new TerrainQuadtree(heightmap, { rootSize: WORLD_SIZE, minSize: 32 });

  message.textContent = 'Loading textures…';
  const splatGrid = await loadGrid('/assets/world/splat').catch(() => null);
  const splat = splatGrid
    ? { size: splatGrid.header.width, spacing: splatGrid.header.spacing, data: /** @type {Uint8Array} */ (splatGrid.data) }
    : null;
  const layers = await fetch('/assets/world/layers.json')
    .then((r) => (r.ok && (r.headers.get('content-type') ?? '').includes('json') ? r.json() : null))
    .catch(() => null);
  if (!splat || !layers) console.warn('No splat map / layers.json: export the terrain from the world editor. Showing one plain color.');
  const surface = await loadTerrainSurface(gpu.device, layers ?? { layers: [], size: 4, tileMeters: 4 });
  const renderer = new Renderer(gpu, heightmap, surface, splat);
  // ground foliage: each terrain texture's rules + the card pictures (world/layers.json, from Build Geometry)
  if (layers?.foliageCards?.length) {
    const cards = await loadTerrainSurface(gpu.device, { layers: layers.foliageCards, size: layers.size, tileMeters: 1, maxLayers: 256 });
    renderer.foliage.setFoliage(layers, cards);
    const shore = await loadGrid('/assets/world/shore').catch(() => null); // where reeds etc. grow (near water)
    if (shore) renderer.foliage.setShore({ width: shore.header.width, height: shore.header.height, data: /** @type {Uint8Array} */ (shore.data) });
  }

  message.textContent = 'Loading caves…';
  // collisions (Rapier): terrain (with the cave entrance holes), cave meshes, placed objects' colliders
  const physics = await createPhysics();
  const { bounds: caves, holes, meshes: caveMeshes } = await loadCaves(renderer);
  physics.addTerrain(heightmap, holes);
  for (const m of caveMeshes) physics.addMesh(m);
  await loadBakedLights(renderer);
  message.textContent = 'Loading objects…';
  const objects = await loadObjects(gpu.device);
  if (objects) {
    renderer.objects.setTextures(objects.textures);
    if (objects.impostors) renderer.objects.setImpostors(objects.impostors);
    renderer.objects.setObjects(objects.placed, objects.models);
    physics.addObjects(objects.placed, objects.models);
  }
  physics.finish();
  renderer.frame.setHorizon(await loadHorizon()); // terrain shadows (Build Lighting)
  const water = await loadWater(gpu.device);
  if (water) {
    renderer.water.setSurface(water.surface);
    renderer.water.setMesh(water.mesh);
  }

  const camera = new Camera();
  const start = await loadPlayerStart();
  if (start) {
    // the player start from the world editor: eyes 1.7 m above the feet, yaw in degrees (0 = north)
    camera.position.set([start.p[0], start.p[1] + 1.7, start.p[2]]);
    camera.yaw = ((start.yaw ?? 0) * Math.PI) / 180;
    camera.pitch = 0;
  } else {
    camera.position[1] = heightmap.sample(camera.position[0], camera.position[2]) + 60;
    camera.pitch = -0.2;
  }
  const fly = new FlyController();
  const character = physics.createCharacter();
  character.place([camera.position[0], camera.position[1] - EYE_HEIGHT, camera.position[2]]);
  const walk = new WalkController(character);
  // Walk (default) or Fly: F, or the debug panel; on touch screens a Jump button
  const jumpButton = document.createElement('button');
  jumpButton.className = 'jump-button';
  jumpButton.textContent = 'Jump';
  jumpButton.addEventListener('touchstart', (e) => {
    e.stopPropagation();
    walk.jumpPressed = true;
  }, { passive: true });
  jumpButton.addEventListener('click', () => (walk.jumpPressed = true));
  document.body.append(jumpButton);
  const input = new Input(canvas);
  const overlay = new DebugOverlay();
  addEventListener('keydown', (e) => {
    if (e.code !== 'KeyF' || e.repeat || /** @type {HTMLElement} */ (e.target).closest?.('input, select, textarea')) return;
    overlay.setValue('cameraMode', overlay.settings.cameraMode === 1 ? 0 : 1);
  });
  const torch = new Torch({ withButton: true }); // L key or the on-screen button
  const map = new QuadtreeMap(WORLD_SIZE);
  // the debug camera stays above the ground, except inside a cave's box (so you can fly in)
  const inCave = (x, z) => caves.some((b) => x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5]);
  const world = { size: WORLD_SIZE, groundAt: (x, z) => (inCave(x, z) ? -Infinity : heightmap.sample(x, z)) };

  const planes = new Float32Array(24);
  let planeCount = 0;
  const squares = new Float32Array(renderer.terrain.maxSquares * 4);
  let squareCount = 0;

  message.hidden = true;
  Object.assign(globalThis, { game: { camera, renderer, heightmap } }); // for poking around in the browser console

  let mode = 0; // last frame's camera mode (0 walk, 1 fly)
  // time of day: runs on its own (24 real minutes per day); the debug slider jumps to a time
  let hours = overlay.settings.timeOfDay;
  let sliderHours = hours;
  let lastShown = 0;

  startLoop((dt, time) => {
    const t0 = performance.now();
    resizeCanvas();
    camera.aspect = canvas.width / canvas.height;

    input.poll();
    const walking = overlay.settings.cameraMode === 0;
    jumpButton.hidden = !walking || !('ontouchstart' in window);
    if (walking) {
      if (mode !== 0) character.place([camera.position[0], camera.position[1] - EYE_HEIGHT, camera.position[2]]); // land where the fly camera was
      walk.update(dt, input, camera);
    } else {
      fly.speed = overlay.settings.speed;
      fly.update(dt, input, camera, world);
    }
    mode = overlay.settings.cameraMode;
    camera.update();

    if (!overlay.settings.freezeCulling) {
      planeCount = extractPlanes(camera.viewProj, planes);
      squareCount = quadtree.select(camera.position, planes, planeCount, overlay.settings.lodFactor, squares);
      renderer.terrain.setSquares(squares, squareCount);
    }

    if (overlay.settings.timeOfDay !== sliderHours) hours = sliderHours = overlay.settings.timeOfDay; // moved by hand
    hours = advanceHours(hours, dt, overlay.settings.timeSpeed);
    if (time - lastShown > 0.5) {
      lastShown = time;
      overlay.setValue('timeOfDay', Math.round(hours * 4) / 4);
      sliderHours = overlay.settings.timeOfDay;
    }
    renderer.frame.setDayLight(dayLight(hours));
    renderer.frame.update(camera, time, overlay.settings);
    renderer.frame.setLights(torch.lights(camera.position));
    renderer.objects.settings.occlusion = overlay.settings.occlusion;
    renderer.objects.settings.showBvh = overlay.settings.showBvh;
    renderer.objects.settings.showObjectBoxes = overlay.settings.showObjectBoxes;
    renderer.showHizLevel = overlay.settings.showHiz ? overlay.settings.hizLevel : -1;
    renderer.near = camera.near;
    renderScale = overlay.settings.renderScale;
    renderer.foliage.radius = overlay.settings.foliageRadius;
    renderer.render(planes, planeCount, { cullObjects: !overlay.settings.freezeCulling });

    map.visible = overlay.settings.showMap;
    map.draw(squares, squareCount, camera);

    const p = camera.position;
    overlay.update(performance.now() - t0, {
      Mode: walking ? `Walk${character.grounded ? '' : ' (in the air)'} (F = fly)` : 'Fly (F = walk)',
      Time: `${String(Math.floor(hours)).padStart(2, '0')}:${String(Math.floor((hours % 1) * 60)).padStart(2, '0')}${overlay.settings.timeSpeed === 0 ? ' (paused)' : overlay.settings.timeSpeed > 1 ? ` (${overlay.settings.timeSpeed}x)` : ''}`,
      Resolution: `${canvas.width}×${canvas.height} (scale ${Math.min(devicePixelRatio, renderScale).toFixed(2)} of ${devicePixelRatio.toFixed(2)})`,
      'Draw calls': renderer.drawCalls,
      'Terrain tiles': `${squareCount} drawn (${renderer.terrain.holeSquares} with cave holes), ${quadtree.stats.culled} frustum culled`,
      'Terrain tris': `${((squareCount * renderer.terrain.indexCount) / 3 / 1000).toFixed(0)}k`,
      Caves: `${renderer.caves.drawn} / ${caves.length} drawn`,
      Foliage: renderer.foliage.ready ? `${renderer.foliage.count} tufts in view (${renderer.foliage.cells} cells checked, ${renderer.foliage.radius} m)` : 'none',
      Water: renderer.water.mesh ? `${renderer.water.mesh.count / 3} tris, ${renderer.water.drawn ? 'drawn' : 'frustum culled'}` : 'none',
      ...objectStats(renderer.objects),
      Textures: surface.missing.length ? `${surface.missing.length} missing (shown as flat color)` : 'all loaded',
      'Camera position': `${p[0].toFixed(0)}, ${p[1].toFixed(0)}, ${p[2].toFixed(0)}`,
      'Above ground': `${(p[1] - heightmap.sample(p[0], p[2])).toFixed(1)} m`,
    });
  });
}

/**
 * Objects, step by step (numbers from the GPU arrive a few times per second):
 *   world -> frustum culled (CPU, BVH) -> occluded (GPU, Hi-Z) -> drawn as mesh / impostor
 */
function objectStats(objects) {
  if (!objects.count) return { Objects: 'none' };
  const s = objects.stats;
  const drawn = s.perLevel[0] + s.perLevel[1];
  return {
    Objects: `${objects.count} total`,
    '  Frustum culled': `${objects.count - s.candidates} (BVH, ${objects.bvh?.stats.visited ?? 0} nodes tested)`,
    '  Occluded': `${s.candidates - drawn} (Hi-Z)`,
    '  Visible': `${drawn} = ${s.perLevel[0]} meshes (${s.clusters} clusters of 64 triangles) + ${s.perLevel[1]} impostors`,
  };
}

/**
 * world/caves.json + every cave's .mesh. A cave whose mesh is missing is skipped, and so is its
 * entrance hole (no hole into nothing).
 * @returns {Promise<{ bounds: number[][], holes: any[], meshes: import('@engine/io/mesh.js').MeshData[] }>}
 *   the loaded caves' boxes, entrance holes and meshes (for the collisions)
 */
async function loadCaves(renderer) {
  const res = await fetch('/assets/world/caves.json').catch(() => null);
  if (!res?.ok || !(res.headers.get('content-type') ?? '').includes('json')) return { bounds: [], holes: [], meshes: [] };
  const info = await res.json();
  renderer.caves.setLayers(info.layers);
  const holes = [];
  const bounds = [];
  const meshes = [];
  for (const c of info.caves) {
    const r = await fetch(`/assets/${c.mesh}`).catch(() => null);
    if (!r?.ok) {
      console.warn(`cave mesh missing: ${c.mesh}`);
      continue;
    }
    const mesh = parseMesh(await r.arrayBuffer());
    renderer.caves.setCave({ id: c.id, mesh });
    meshes.push(mesh);
    if (c.hole) holes.push({ ...c.hole, data: base64ToBytes(c.hole.data) });
    bounds.push(c.bounds);
  }
  renderer.setHoles(holes);
  return { bounds, holes, meshes };
}

/** world/player.json: where the player starts (saved by the world editor), or null. */
async function loadPlayerStart() {
  const res = await fetch('/assets/world/player.json').catch(() => null);
  if (!res?.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
  return res.json();
}

/** world/lights.json: the terrain light map of the static lights (baked in the world editor). */
async function loadBakedLights(renderer) {
  const res = await fetch('/assets/world/lights.json').catch(() => null);
  if (!res?.ok || !(res.headers.get('content-type') ?? '').includes('json')) return;
  const info = await res.json();
  renderer.setBakedLight(info.patches.map((p) => ({ ...p, data: base64ToBytes(p.data) })));
}

/** pixels rendered per CSS pixel: the debug panel's Render scale, never more than the screen has */
let renderScale = 2;

function resizeCanvas() {
  const ratio = Math.min(devicePixelRatio, renderScale);
  const w = Math.max(1, Math.round(canvas.clientWidth * ratio));
  const h = Math.max(1, Math.round(canvas.clientHeight * ratio));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
}
