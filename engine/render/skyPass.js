import { createShaderModule } from '../gpu/shaders.js';
import { DEPTH_FORMAT } from './terrainPass.js';

/** Sky gradient + sun disc, drawn after the terrain only on pixels nothing else covered. */
export class SkyPass {
  /**
   * @param {GPUDevice} device
   * @param {GPUTextureFormat} colorFormat
   * @param {import('./frame.js').FrameUniforms} frame
   */
  constructor(device, colorFormat, frame) {
    const module = createShaderModule(device, 'sky.wgsl');
    this.pipeline = device.createRenderPipeline({
      label: 'sky',
      layout: device.createPipelineLayout({ bindGroupLayouts: [frame.layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: colorFormat }] },
      primitive: { topology: 'triangle-list' },
      // depth still 0 (the cleared value) = nothing was drawn there
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'equal' },
    });
  }

  /** @param {GPURenderPassEncoder} pass */
  draw(pass) {
    pass.setPipeline(this.pipeline);
    pass.draw(3);
  }
}
