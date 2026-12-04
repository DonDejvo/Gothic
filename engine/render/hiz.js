// Builds the Hi-Z pyramid (engine/shaders/hiz.wgsl) from the depth buffer: one compute dispatch per level.

import { createShaderModule } from '../gpu/shaders.js';
import { DEPTH_FORMAT } from './terrainPass.js';

export class HiZ {
  /**
   * @param {GPUDevice} device
   * @param {GPUTextureFormat} [colorFormat]  for the debug view (showing one level full-screen)
   */
  constructor(device, colorFormat) {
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
    if (colorFormat) {
      const dbg = createShaderModule(device, 'hizDebug.wgsl');
      this.debugPipeline = device.createRenderPipeline({
        label: 'hi-z debug view',
        layout: 'auto',
        vertex: { module: dbg, entryPoint: 'vs' },
        fragment: { module: dbg, entryPoint: 'fs', targets: [{ format: colorFormat }] },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always' },
      });
      this.debugParams = device.createBuffer({ label: 'hi-z debug params', size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    }
  }

  /**
   * Debug: draw one pyramid level as a small picture in the bottom-left corner (engine/shaders/hizDebug.wgsl).
   * @param {GPURenderPassEncoder} pass
   * @param {number} level  clamped to the existing levels
   * @param {number} near   camera near plane (depth = near / distance)
   */
  drawDebug(pass, level, near) {
    if (!this.debugPipeline || !this.texture) return 0;
    const l = Math.max(0, Math.min(this.mipCount - 1, Math.round(level)));
    // 30% of the screen width, same proportions as the screen, a small margin from the corner
    const W = this.depth.width;
    const H = this.depth.height;
    const w = Math.round(W * 0.3);
    const h = Math.round((w * H) / W);
    const m = Math.round(W * 0.01);
    const rect = [m, H - h - m, w, h];
    const p = new ArrayBuffer(32);
    new Uint32Array(p, 0, 1)[0] = l;
    new Float32Array(p, 4, 1)[0] = near;
    new Float32Array(p, 16, 4).set(rect);
    this.device.queue.writeBuffer(this.debugParams, 0, p);
    if (this.debugGroupFor !== this.texture) {
      this.debugGroupFor = this.texture;
      this.debugGroup = this.device.createBindGroup({
        layout: this.debugPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.view },
          { binding: 1, resource: { buffer: this.debugParams } },
        ],
      });
    }
    pass.setPipeline(this.debugPipeline);
    pass.setBindGroup(0, this.debugGroup);
    pass.setViewport(rect[0], rect[1], rect[2], rect[3], 0, 1);
    pass.setScissorRect(rect[0], rect[1], rect[2], rect[3]);
    pass.draw(3);
    // back to the whole screen for anything drawn after this
    pass.setViewport(0, 0, W, H, 0, 1);
    pass.setScissorRect(0, 0, W, H);
    return 1;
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
      const pass = encoder.beginComputePass({ label: 'hi-z', timestampWrites: this.timer?.writes('Hi-Z pyramid') });
      pass.setPipeline(level.pipeline);
      pass.setBindGroup(0, level.bindGroup);
      pass.dispatchWorkgroups(Math.ceil(level.w / 8), Math.ceil(level.h / 8));
      pass.end();
    }
  }
}
