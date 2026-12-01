// Builds the Hi-Z pyramid (engine/shaders/hiz.wgsl) from the depth buffer: one compute dispatch per level.

import { createShaderModule } from '../gpu/shaders.js';

export class HiZ {
  /** @param {GPUDevice} device */
  constructor(device) {
    this.device = device;
    const module = createShaderModule(device, 'hiz.wgsl');
    this.fromDepth = device.createComputePipeline({ label: 'hiz from depth', layout: 'auto', compute: { module, entryPoint: 'fromDepth' } });
    this.reduce = device.createComputePipeline({ label: 'hiz reduce', layout: 'auto', compute: { module, entryPoint: 'reduce' } });
    /** @type {GPUTexture | null} */
    this.texture = null;
    /** @type {GPUTexture | null} */
    this.depth = null;
    this.levels = [];
    this.mipCount = 0;
  }

  /** (Re)create the pyramid for this depth texture (when the screen size changed). */
  ensure(depth) {
    if (this.depth === depth) return;
    this.depth = depth;
    this.texture?.destroy();
    const w = Math.max(1, depth.width >> 1);
    const h = Math.max(1, depth.height >> 1);
    this.mipCount = Math.floor(Math.log2(Math.max(w, h))) + 1;
    this.texture = this.device.createTexture({
      label: 'hi-z',
      size: [w, h],
      format: 'r32float',
      mipLevelCount: this.mipCount,
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.view = this.texture.createView(); // all levels, for the cull pass
    this.levels = [];
    for (let l = 0; l < this.mipCount; l++) {
      const dst = this.texture.createView({ baseMipLevel: l, mipLevelCount: 1 });
      const pipeline = l === 0 ? this.fromDepth : this.reduce;
      const src = l === 0 ? depth.createView() : this.texture.createView({ baseMipLevel: l - 1, mipLevelCount: 1 });
      const bindGroup = this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: l === 0 ? 0 : 1, resource: src },
          { binding: 2, resource: dst },
        ],
      });
      this.levels.push({ pipeline, bindGroup, w: Math.max(1, w >> l), h: Math.max(1, h >> l) });
    }
  }

  /** @param {GPUCommandEncoder} encoder */
  build(encoder) {
    for (const level of this.levels) {
      const pass = encoder.beginComputePass({ label: 'hi-z' });
      pass.setPipeline(level.pipeline);
      pass.setBindGroup(0, level.bindGroup);
      pass.dispatchWorkgroups(Math.ceil(level.w / 8), Math.ceil(level.h / 8));
      pass.end();
    }
  }
}
