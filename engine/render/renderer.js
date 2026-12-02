// Frame order:
//   foliage placement (compute) first, then
//   without objects: terrain -> caves -> foliage -> sky -> water, one render pass;
//   with objects:    pass 1 terrain + caves (depth kept) -> Hi-Z pyramid + object cull (compute)
//                    -> pass 2 objects + foliage + sky + water.
// Water is blended over everything opaque and the sky, so it comes last (debug drawings after it).

import { FrameUniforms } from './frame.js';
import { DEPTH_FORMAT, TerrainPass } from './terrainPass.js';
import { CavePass } from './cavePass.js';
import { SkyPass } from './skyPass.js';
import { ObjectPass } from './objectPass.js';
import { HiZ } from './hiz.js';
import { WaterPass } from './waterPass.js';
import { FoliagePass } from './foliagePass.js';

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
    this.caves = new CavePass(gpu.device, gpu.format, this.frame, surface);
    this.caves.setTerrain(this.terrain);
    this.sky = new SkyPass(gpu.device, gpu.format, this.frame);
    this.objects = new ObjectPass(gpu.device, gpu.format, this.frame);
    this.hiz = new HiZ(gpu.device, gpu.format);
    this.water = new WaterPass(gpu.device, gpu.format, this.frame);
    this.water.setTerrain(this.terrain);
    this.water.groundAt = (x, z) => heightmap.sample(x, z);
    this.foliage = new FoliagePass(gpu.device, gpu.format, this.frame);
    this.foliage.setTerrain(this.terrain, heightmap);
    /** debug: show this Hi-Z level full-screen (-1 = off) */
    this.showHizLevel = -1;
    this.near = 0.1;
    /** cave hole patches and baked-light patches: kept when the terrain is swapped */
    this.holes = [];
    this.baked = [];
    /** @type {GPUTexture | null} */
    this.depth = null;
    this.drawCalls = 0;
  }

  /** Swap in a new terrain (the world editor regenerates it). Caves and holes stay. */
  setHeightmap(heightmap, splat) {
    this.terrain.destroy();
    this.terrain = new TerrainPass(this.device, this.format, this.frame, heightmap, this.surface, splat);
    this.terrain.setHoles(this.holes);
    this.terrain.setBakedLight(this.baked);
    this.caves.setTerrain(this.terrain);
    this.water.setTerrain(this.terrain);
    this.water.groundAt = (x, z) => heightmap.sample(x, z);
    this.foliage.setTerrain(this.terrain, heightmap);
  }

  /** Cave entrances to cut out of the terrain. */
  setHoles(holes) {
    this.holes = holes;
    this.terrain.setHoles(holes);
    this.foliage.setTerrain(this.terrain); // the hole mask texture was replaced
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
   * @param {Float32Array} planes  view frustum planes (for culling caves and objects)
   * @param {number} planeCount
   * @param {{ cullObjects?: boolean }} [options]  cullObjects false = keep last frame's candidates (debug freeze)
   */
  render(planes, planeCount, { cullObjects = true } = {}) {
    const colorTexture = this.context.getCurrentTexture();
    this.ensureDepth(colorTexture.width, colorTexture.height);
    const depth = /** @type {GPUTexture} */ (this.depth);
    const withObjects = this.objects.count > 0;
    if (withObjects && cullObjects) this.objects.selectCandidates(planes, planeCount);

    const encoder = this.device.createCommandEncoder();
    this.foliage.place(encoder); // grass etc. for this frame's view (compute, before the render passes)
    const color = colorTexture.createView();
    const depthView = depth.createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: color,
          loadOp: 'clear', // every pixel is overwritten by terrain, caves, objects or sky; clearing is cheap on tile GPUs
          clearValue: [0, 0, 0, 1],
          storeOp: 'store',
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthLoadOp: 'clear',
        depthClearValue: 0, // reversed Z: 0 = infinitely far
        depthStoreOp: withObjects ? 'store' : 'discard', // the Hi-Z pass reads it
      },
    });
    pass.setBindGroup(0, this.frame.bindGroup);
    this.terrain.draw(pass);
    this.caves.draw(pass, planes, planeCount);
    let objectCalls = 0;
    let waterCalls = 0;
    let foliageCalls = 0;
    if (!withObjects) {
      foliageCalls = this.foliage.draw(pass);
      this.sky.draw(pass);
      waterCalls = this.water.draw(pass, planes, planeCount);
      pass.end();
    } else {
      pass.end();
      this.hiz.ensure(depth);
      this.hiz.build(encoder);
      // frozen (debug): keep last frame's draw lists too, so what is drawn is exactly the frozen result
      if (cullObjects) this.objects.cull(encoder, this.hiz, colorTexture.width, colorTexture.height);
      const pass2 = encoder.beginRenderPass({
        colorAttachments: [{ view: color, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: { view: depthView, depthLoadOp: 'load', depthStoreOp: 'discard' },
      });
      pass2.setBindGroup(0, this.frame.bindGroup);
      objectCalls = this.objects.draw(pass2);
      foliageCalls = this.foliage.draw(pass2);
      this.sky.draw(pass2);
      waterCalls = this.water.draw(pass2, planes, planeCount);
      objectCalls += this.objects.drawDebug(pass2);
      if (this.showHizLevel >= 0) objectCalls += this.hiz.drawDebug(pass2, this.showHizLevel, this.near);
      pass2.end();
    }
    this.device.queue.submit([encoder.finish()]);
    if (withObjects) this.objects.afterSubmit();
    this.foliage.afterSubmit();
    this.drawCalls = this.terrain.drawCalls + this.caves.drawn + objectCalls + foliageCalls + waterCalls + 1;
  }
}
