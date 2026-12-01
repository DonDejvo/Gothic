import { createShaderModule } from './shaders.js';

/** Number of mip levels down to 1x1. */
export function mipCount(size) {
  return Math.floor(Math.log2(size)) + 1;
}

/** @type {WeakMap<GPUDevice, GPUComputePipeline>} */
const pipelines = new WeakMap();

/**
 * Fill mip levels 1..n of every layer of an rgba8unorm 2D (array) texture from level 0.
 * The texture needs TEXTURE_BINDING | STORAGE_BINDING usage.
 * @param {GPUDevice} device
 * @param {GPUTexture} texture
 */
export function generateMipmaps(device, texture) {
  let pipeline = pipelines.get(device);
  if (!pipeline) {
    pipeline = device.createComputePipeline({ label: 'mipmaps', layout: 'auto', compute: { module: createShaderModule(device, 'mipmap.wgsl'), entryPoint: 'main' } });
    pipelines.set(device, pipeline);
  }
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  for (let layer = 0; layer < texture.depthOrArrayLayers; layer++) {
    for (let level = 1; level < texture.mipLevelCount; level++) {
      const view = (mip) => texture.createView({ dimension: '2d', baseMipLevel: mip, mipLevelCount: 1, baseArrayLayer: layer, arrayLayerCount: 1 });
      pass.setBindGroup(
        0,
        device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: view(level - 1) },
            { binding: 1, resource: view(level) },
          ],
        }),
      );
      const w = Math.max(1, texture.width >> level);
      const h = Math.max(1, texture.height >> level);
      pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil(h / 8));
    }
  }
  pass.end();
  device.queue.submit([encoder.finish()]);
}
