// 3D fly-through of the current terrain, using the same renderer as the game.

import { Renderer } from '@engine/render/renderer.js';
import { TerrainQuadtree } from '@engine/world/quadtree.js';
import { Camera } from '@engine/camera/camera.js';
import { FlyController } from '@engine/camera/flyController.js';
import { Input } from '@engine/core/input.js';
import { extractPlanes } from '@engine/math/frustum.js';
import { Torch } from '@engine/core/torch.js';

export class View3D {
  /**
   * @param {GPUDevice} device
   * @param {HTMLCanvasElement} canvas
   * @param {import('@engine/render/terrainSurface.js').TerrainSurface} surface
   */
  constructor(device, canvas, surface) {
    this.surface = surface;
    this.canvas = canvas;
    const context = /** @type {GPUCanvasContext} */ (canvas.getContext('webgpu'));
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    this.gpu = { device, context, format };
    this.camera = new Camera();
    this.controller = new FlyController();
    this.controller.speed = 60;
    this.input = new Input(canvas);
    this.renderer = null;
    this.quadtree = null;
    this.heightmap = null;
    this.planes = new Float32Array(24);
    this.squares = new Float32Array(4096 * 4);
    this.running = false;
    /** @type {Map<string, import('@engine/io/mesh.js').MeshData>} */
    this.pendingCaves = new Map();
    this.holes = [];
    this.caveLayers = null;
    /** cave boxes: inside one the camera may go below the ground */
    this.caveBounds = new Map();
    this.baked = [];
    this.torch = new Torch();
    this.torch.enabled = false;
  }

  /** Terrain light map patches (world/lights.json). */
  setBakedLight(patches) {
    this.baked = patches;
    this.renderer?.setBakedLight(patches);
  }

  /** Placed objects ({ placed, models } from engine/io/objects.js, or null = none). */
  setObjects(objects) {
    this.objects = objects;
    if (!this.renderer) return;
    if (objects?.textures) this.renderer.objects.setTextures(objects.textures);
    if (objects?.impostors) this.renderer.objects.setImpostors(objects.impostors);
    this.renderer.objects.setObjects(objects?.placed ?? new Float32Array(0), objects?.models ?? []);
  }

  /** Horizon map (terrain shadows), or null = none yet. */
  setHorizon(map) {
    if (!map) return;
    this.horizon = map;
    this.renderer?.frame.setHorizon(map);
  }

  /** Shore map for foliage that grows only near water ({ width, height, data } bytes). */
  setShore(grid) {
    this.shore = grid;
    this.renderer?.foliage.setShore(grid);
  }

  /** Ground foliage: layers.json-style rules + the card texture array (engine/render/foliagePass.js). */
  setFoliage(layers, cards) {
    this.foliageInfo = { layers, cards };
    this.renderer?.foliage.setFoliage(layers, cards);
  }

  /** Water ({ mesh, surface } from engine/io/water.js, or null = none). */
  setWater(water) {
    this.water = water;
    if (!this.renderer) return;
    if (water) this.renderer.water.setSurface(water.surface);
    this.renderer.water.setMesh(water?.mesh ?? null);
  }

  /** Ids of the caves shown. */
  caveIds() {
    return [...this.pendingCaves.keys()];
  }

  /** Stop showing a cave (deleted from the map). */
  removeCave(id) {
    this.pendingCaves.delete(id);
    this.caveBounds.delete(id);
    this.holesByCave?.delete(id);
    this.holes = [...(this.holesByCave?.values() ?? [])].filter(Boolean);
    if (!this.renderer) return;
    this.renderer.caves.removeCave(id);
    this.renderer.setHoles(this.holes);
  }

  /** Show (or replace) one cave mesh and its entrance holes. */
  setCave(id, mesh, holes, layers) {
    this.pendingCaves.set(id, mesh);
    this.caveBounds.set(id, mesh.bounds);
    this.caveLayers = layers;
    this.holesByCave ??= new Map();
    this.holesByCave.set(id, holes);
    this.holes = [...this.holesByCave.values()].filter(Boolean);
    if (!this.renderer) return;
    this.renderer.caves.setLayers(layers);
    this.renderer.caves.setCave({ id, mesh });
    this.renderer.setHoles(this.holes);
  }

  /**
   * @param {import('@engine/world/heightmap.js').Heightmap} heightmap
   * @param {{ size: number, spacing: number, data: Uint8Array }} splat
   */
  setHeightmap(heightmap, splat) {
    this.heightmap = heightmap;
    if (!this.renderer) {
      this.renderer = new Renderer(this.gpu, heightmap, this.surface, splat);
      // caves that arrived before the first terrain
      if (this.caveLayers) this.renderer.caves.setLayers(this.caveLayers);
      for (const [id, mesh] of this.pendingCaves) this.renderer.caves.setCave({ id, mesh });
      this.renderer.setHoles(this.holes);
      this.renderer.setBakedLight(this.baked);
      if (this.objects) this.setObjects(this.objects);
      if (this.water) this.setWater(this.water);
      if (this.foliageInfo) this.renderer.foliage.setFoliage(this.foliageInfo.layers, this.foliageInfo.cards);
      if (this.shore) this.renderer.foliage.setShore(this.shore);
      if (this.horizon) this.renderer.frame.setHorizon(this.horizon);
    } else this.renderer.setHeightmap(heightmap, splat);
    this.quadtree = new TerrainQuadtree(heightmap, { rootSize: 2048, minSize: 32 });
  }

  /** Start flying at map position (x, z), looking north. */
  show(x, z) {
    if (!this.heightmap) return;
    this.camera.position[0] = x;
    this.camera.position[2] = z + 150;
    this.camera.position[1] = this.heightmap.sample(x, z + 150) + 80;
    this.camera.yaw = 0;
    this.camera.pitch = -0.35;
    this.controller.speed = 60;
    this.torch.enabled = true;
    if (this.running) return;
    this.running = true;
    let last = performance.now();
    const frame = (now) => {
      if (!this.running) return;
      this.frame(Math.min((now - last) / 1000, 0.1), now / 1000);
      last = now;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  /**
   * Start at the player start: eyes 1.7 m above p (the feet), looking along yaw (degrees, 0 = north).
   * @param {number[]} p
   * @param {number} yawDeg
   */
  play(p, yawDeg) {
    this.show(p[0], p[2]);
    this.camera.position[0] = p[0];
    this.camera.position[1] = p[1] + 1.7;
    this.camera.position[2] = p[2];
    this.camera.yaw = (yawDeg * Math.PI) / 180;
    this.camera.pitch = 0;
    this.controller.speed = 8;
  }

  hide() {
    this.running = false;
    this.torch.enabled = false;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  frame(dt, time) {
    if (!this.renderer || !this.quadtree || !this.heightmap) return;
    const c = this.canvas;
    const w = Math.max(1, Math.round(c.clientWidth * devicePixelRatio));
    const hgt = Math.max(1, Math.round(c.clientHeight * devicePixelRatio));
    if (c.width !== w || c.height !== hgt) {
      c.width = w;
      c.height = hgt;
    }
    const hm = this.heightmap;
    this.camera.aspect = w / hgt;
    this.input.poll();
    const inCave = (x, z) => [...this.caveBounds.values()].some((b) => x >= b[0] && x <= b[3] && z >= b[2] && z <= b[5]);
    this.controller.update(dt, this.input, this.camera, { size: 2048, groundAt: (x, z) => (inCave(x, z) ? -Infinity : hm.sample(x, z)) });
    this.camera.update();
    const n = extractPlanes(this.camera.viewProj, this.planes);
    const count = this.quadtree.select(this.camera.position, this.planes, n, 1.5, this.squares);
    this.renderer.terrain.setSquares(this.squares, count);
    this.renderer.frame.update(this.camera, time, { showLevels: false, showGrid: false });
    this.renderer.frame.setLights(this.torch.lights(this.camera.position));
    this.renderer.render(this.planes, n);
  }
}
