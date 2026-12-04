// Frame order:
//   foliage placement (compute) first, then
//   without objects and caves: terrain -> foliage -> sky -> water, one render pass;
//   with objects or caves: pass 1 the caves visible last frame + terrain (depth kept) -> Hi-Z pyramid -> cave cull +
//                    object cull (compute) -> pass 2 caves that came into view + objects + foliage + sky + water.
//   (Two-phase cave culling: the caves' own walls are in the Hi-Z pyramid, so inside a cave they hide the rest.)
// Water is blended over everything opaque and the sky, so it comes last (debug drawings after it).

import { FrameUniforms } from './frame.js';
import { DEPTH_FORMAT, TerrainPass } from './terrainPass.js';
import { SkyPass } from './skyPass.js';
import { ObjectPass } from './objectPass.js';
import { HiZ } from './hiz.js';
import { WaterPass } from './waterPass.js';
import { FoliagePass } from './foliagePass.js';
import { CavePass } from './cavePass.js';
import { GpuTimer } from '../gpu/timer.js';

export class Renderer {
  /**
   * @param {{ device: GPUDevice, context: GPUCanvasContext, format: GPUTextureFormat }} gpu
   * @param {import('../world/heightmap.js').Heightmap} heightmap
   * @param {import('./terrainSurface.js').TerrainSurface} surface
   * @param {{ size: number, spacing: number, data: Uint8Array } | null} splat
   */
  constructor(gpu, heightmap, surface, splat) {
    this.device = gpu.device;
    this.context = gpu.context;
    this.format = gpu.format;
    this.frame = new FrameUniforms(gpu.device);
    this.surface = surface;
    this.terrain = new TerrainPass(gpu.device, gpu.format, this.frame, heightmap, surface, splat);
    this.frame.heightLo = this.terrain.heightLo;
    this.frame.heightStep = this.terrain.heightStep;
    this.sky = new SkyPass(gpu.device, gpu.format, this.frame);
    this.objects = new ObjectPass(gpu.device, gpu.format, this.frame);
    this.hiz = new HiZ(gpu.device, gpu.format);
    this.water = new WaterPass(gpu.device, gpu.format, this.frame);
    this.water.setTerrain(this.terrain);
    this.water.groundAt = (x, z) => heightmap.sample(x, z);
    this.foliage = new FoliagePass(gpu.device, gpu.format, this.frame);
    this.foliage.setTerrain(this.terrain, heightmap);
    this.caves = new CavePass(gpu.device, gpu.format, this.frame, this.terrain.layout);
    /** cave openings in the terrain (world/caves.json holes): kept when the terrain is swapped */
    this.holes = null;
    /** GPU time per pass (profiler): enabled while recording */
    this.timer = new GpuTimer(gpu.device);
    this.hiz.timer = this.timer;
    this.objects.timer = this.timer;
    this.foliage.timer = this.timer;
    this.caves.timer = this.timer;
    /** profiling: every part of the frame in its own render pass, so each gets its own GPU time (engine/game/game.js) */
    this.splitPasses = false;
    /** debug: show this Hi-Z level full-screen (-1 = off) */
    this.showHizLevel = -1;
    this.near = 0.1;
    /** baked-light patches: kept when the terrain is swapped */
    this.baked = [];
    /** @type {GPUTexture | null} */
    this.depth = null;
    this.drawCalls = 0;
  }

  /** Swap in a new terrain (the world editor regenerates it). The baked light and the cave openings stay. */
  setHeightmap(heightmap, splat) {
    this.terrain.destroy();
    this.terrain = new TerrainPass(this.device, this.format, this.frame, heightmap, this.surface, splat);
    this.frame.heightLo = this.terrain.heightLo;
    this.frame.heightStep = this.terrain.heightStep;
    this.terrain.setBakedLight(this.baked);
    this.terrain.setHoles(this.holes);
    this.water.setTerrain(this.terrain);
    this.water.groundAt = (x, z) => heightmap.sample(x, z);
    this.foliage.setTerrain(this.terrain, heightmap);
  }

  /**
   * The caves (world/caves.json + its mesh) and their openings in the terrain.
   * @param {{ mesh: import('../io/mesh.js').MeshData, caves: { bounds: number[] }[], layers: any } | null} caves
   * @param {{ tiles: number[][], data: Uint8Array, samples: number } | null} holes
   */
  setCaves(caves, holes) {
    this.holes = holes;
    this.terrain.setHoles(holes);
    this.foliage.setTerrain(this.terrain); // (the hole textures were replaced)
    if (caves) this.caves.setCaves(caves, holes?.tiles ?? []);
    else this.caves.destroy();
  }

  /**
   * The terrain squares chosen this frame (quadtree): drawn by the terrain, followed by the cave rims.
   * @param {Float32Array} squares
   * @param {number} count
   */
  setTerrainSquares(squares, count) {
    this.terrain.setSquares(squares, count);
    this.caves.setTerrainSquares(squares, count);
  }

  /** Baked light of static lights on the terrain (patches from world/lights.json). */
  setBakedLight(patches) {
    this.baked = patches;
    this.terrain.setBakedLight(patches);
  }

  /** Recreate the depth buffer when the canvas size changes. */
  ensureDepth(width, height) {
    if (this.depth && this.depth.width === width && this.depth.height === height) return;
    this.depth?.destroy();
    this.depth = this.device.createTexture({
      label: 'depth',
      size: [width, height],
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING, // read by the Hi-Z pass
    });
  }

  /**
   * What the last frame drew and computed (debug stats). Exact from the draw / dispatch sizes, except objects and
   * foliage, whose counts come from the GPU a few times per second. Vertices = vertex shader runs (indexed meshes
   * count each vertex once, as with a perfect vertex cache). Fragment invocations: WebGPU has no way to
   * count them (no pipeline statistics queries).
   */
  counts() {
    let vertices = 0;
    let triangles = 0;
    const add = (v, t) => {
      vertices += v;
      triangles += t;
    };
    const t = this.terrain;
    add(t.instanceCount * (t.cells + 1) ** 2, (t.instanceCount * t.indexCount) / 3);
    const w = this.water.mesh;
    if (w && this.water.drawn) add(w.vertices, w.count / 3);
    let compute = this.foliage.ready ? this.foliage.threads : 0;
    if (this.caves.clusterCount) {
      const c = this.caves.stats;
      add(c.visible * 192, c.visible * 64); // 64-triangle clusters, not indexed
      compute += Math.ceil(this.caves.clusterCount / 64) * 64;
    }
    if (this.objects.count) {
      const s = this.objects.stats;
      add(s.clusters * 192, s.clusters * 64); // 64-triangle clusters, not indexed
      add(s.perLevel[1] * 8, s.perLevel[1] * 4); // impostors: 2 quads (12 indices, 8 vertices)
      compute += Math.ceil(this.objects.candidateCount / 64) * 64;
    }
    if (this.objects.count || this.caves.clusterCount) for (const l of this.hiz.levels) compute += Math.ceil(l.w / 8) * Math.ceil(l.h / 8) * 64;
    if (this.foliage.ready) add(this.foliage.count * 30, this.foliage.count * 10); // 5 quads per tuft
    add(3, 1); // sky: one full-screen triangle
    return { vertices, triangles, computeInvocations: compute };
  }

  /**
   * @param {Float32Array} planes  view frustum planes (for culling objects and water)
   * @param {number} planeCount
   * @param {{ cullObjects?: boolean }} [options]  cullObjects false = keep last frame's culling results (debug freeze)
   */
  render(planes, planeCount, { cullObjects = true } = {}) {
    const colorTexture = this.context.getCurrentTexture();
    this.ensureDepth(colorTexture.width, colorTexture.height);
    const depth = /** @type {GPUTexture} */ (this.depth);
    const withObjects = this.objects.count > 0;
    const withCaves = this.caves.clusterCount > 0;
    const withCull = withObjects || withCaves; // needs the Hi-Z pyramid between two render passes
    if (withObjects && cullObjects) this.objects.selectCandidates(planes, planeCount);

    const encoder = this.device.createCommandEncoder();
    const timer = this.timer;
    timer.begin(this.splitPasses);
    this.foliage.place(encoder); // grass etc. for this frame's view (compute, before the render passes)
    const color = colorTexture.createView();
    const depthView = depth.createView();

    // The draws, in order, each named for the profiler. Normally a phase is ONE render pass (few passes = cheap on
    // phone GPUs). While profiling (splitPasses) every part gets its own pass: the GPU can only time whole passes,
    // so that is the only way to see each part's time (a little slower than normal play: more passes).
    const split = this.splitPasses;
    /**
     * @param {[string, (pass: GPURenderPassEncoder) => number][]} steps  name + draw (returns its draw calls)
     * @param {string} name  the pass's name when not split
     * @param {boolean} first  clears color + depth
     * @param {boolean} keepDepth  the depth is read afterwards (Hi-Z)
     */
    const phase = (steps, name, first, keepDepth) => {
      let calls = 0;
      let pass = /** @type {GPURenderPassEncoder | null} */ (null);
      let clear = first;
      const open = (label) => {
        pass = encoder.beginRenderPass({
          // every pixel is overwritten by terrain, objects or sky; clearing is cheap on tile GPUs
          colorAttachments: [{ view: color, loadOp: clear ? 'clear' : 'load', clearValue: [0, 0, 0, 1], storeOp: 'store' }],
          // reversed Z: 0 = infinitely far
          depthStencilAttachment: { view: depthView, depthLoadOp: clear ? 'clear' : 'load', depthClearValue: 0, depthStoreOp: split || keepDepth ? 'store' : 'discard' },
          timestampWrites: timer.writes(label),
        });
        pass.setBindGroup(0, this.frame.bindGroup);
        clear = false;
      };
      if (!split) open(name);
      for (const [label, draw] of steps) {
        if (split) open(label);
        calls += draw(/** @type {GPURenderPassEncoder} */ (pass));
        if (split) /** @type {GPURenderPassEncoder} */ (pass).end();
      }
      if (!split) /** @type {GPURenderPassEncoder} */ (pass).end();
      return calls;
    };
    const tg = this.terrain.bindGroup;
    const terrain = (pass) => (this.terrain.draw(pass), this.terrain.drawCalls);
    const late = [
      ['Foliage', (pass) => this.foliage.draw(pass)],
      ['Sky', (pass) => (this.sky.draw(pass), 1)],
      ['Water', (pass) => this.water.draw(pass, planes, planeCount)],
    ];
    /** @type {[string, (pass: GPURenderPassEncoder) => number][]} */
    const first = [];
    // caves first: from inside a cave its walls hide most of the terrain, which then skips its pixel work
    if (withCaves) first.push(['Caves', (pass) => this.caves.drawPrev(pass, tg)]);
    first.push(['Terrain', terrain]);
    if (!withCull) {
      this.drawCalls = phase([...first, ...late], 'Scene (one pass)', true, false);
    } else {
      let calls = phase(first, 'Terrain + caves', true, true);
      this.hiz.ensure(depth);
      this.hiz.build(encoder);
      this.caves.cull(encoder, this.hiz, colorTexture.width, colorTexture.height, !cullObjects);
      // frozen (debug): keep last frame's draw lists too, so what is drawn is exactly the frozen result
      if (cullObjects) this.objects.cull(encoder, this.hiz, colorTexture.width, colorTexture.height);
      /** @type {[string, (pass: GPURenderPassEncoder) => number][]} */
      const second = [];
      // the cave pieces that came into view this frame (phase 2 of the cave culling): timed as "Caves" too
      if (withCaves) second.push(['Caves', (pass) => this.caves.drawLate(pass, tg)]);
      if (withObjects) second.push(['Objects', (pass) => this.objects.draw(pass)]);
      second.push(...late);
      const debug = (pass) => this.objects.drawDebug(pass) + (this.showHizLevel >= 0 ? this.hiz.drawDebug(pass, this.showHizLevel, this.near) : 0);
      if (withObjects && (this.objects.settings.showBvh || this.objects.settings.showObjectBoxes || this.showHizLevel >= 0)) second.push(['Debug drawing', debug]);
      calls += phase(second, 'Objects, foliage, sky + water', false, false);
      this.drawCalls = calls;
    }
    timer.resolve(encoder);
    this.device.queue.submit([encoder.finish()]);
    timer.collect();
    if (withObjects) this.objects.afterSubmit();
    this.caves.afterSubmit();
    this.foliage.afterSubmit();
  }
}
