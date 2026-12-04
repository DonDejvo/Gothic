// Impostor baking (model lab): photograph a model from 9 directions (engine/shaders/common/impostorViews.wgsl):
// 8 from the side at eye height (every 45°) and 1 from straight above, 64 px each, in one row: a 576 x 64 atlas.
//   color atlas:  albedo (sRGB, AO multiplied in) + coverage; transparent = 0 everywhere
//   normal atlas: normal relative to the picture (right, up, toward the camera) * 0.5 + 0.5, depth
// Each view is an orthographic picture of the bounding sphere. The game shows the 2 nearest side pictures on an
// upright quad facing the camera, and the top picture on a flat quad when looking down (impostor.wgsl).
// Every model variant has its own impostor.

import { createShaderModule } from '../../engine/gpu/shaders.js';
import { encodePng } from '../../engine/io/png.js';
import { encodeKtx2 } from '../ktx2.js';

export const IMPOSTOR_VIEWS = 9;
export const IMPOSTOR_COLUMNS = 9;
export const IMPOSTOR_CELL = 64;
export const IMPOSTOR_WIDTH = IMPOSTOR_COLUMNS * IMPOSTOR_CELL;
export const IMPOSTOR_HEIGHT = IMPOSTOR_CELL;
const CELL = IMPOSTOR_CELL;
const SLOT = 256;

// same as impostorViewDir in impostorViews.wgsl
function viewDir(v) {
  if (v === 8) return [0, 1, 0];
  const a = (v * Math.PI) / 4;
  return [Math.cos(a), 0, Math.sin(a)];
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (a) => {
  const l = Math.hypot(...a);
  return a.map((c) => c / l);
};
function basis(d) {
  const f = d.map((c) => -c);
  const ref = Math.abs(d[1]) > 0.999 ? [0, 0, -1] : [0, 1, 0];
  const right = normalize(cross(f, ref));
  return { right, up: cross(right, f) };
}

export class ImpostorBaker {
  /** @param {GPUDevice} device */
  constructor(device) {
    this.device = device;
    const module = createShaderModule(device, 'impostorBake.wgsl');
    this.layout = device.createBindGroupLayout({
      label: 'impostor bake',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.pipeline = device.createRenderPipeline({
      label: 'impostor bake',
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      vertex: {
        module,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: 28,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'snorm8x4' },
              { shaderLocation: 2, offset: 16, format: 'float32x2' },
              { shaderLocation: 3, offset: 24, format: 'uint8x4' },
            ],
          },
        ],
      },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }, { format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    });
    this.sampler = device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
    this.views = device.createBuffer({ label: 'impostor bake views', size: IMPOSTOR_VIEWS * SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const make = (format, usage, label) => device.createTexture({ label, size: [IMPOSTOR_WIDTH, IMPOSTOR_HEIGHT], format, usage });
    this.color = make('rgba8unorm', GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC, 'impostor bake color');
    this.normal = make('rgba8unorm', GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC, 'impostor bake normal');
    this.depth = make('depth32float', GPUTextureUsage.RENDER_ATTACHMENT, 'impostor bake depth');
  }

  /**
   * @param {import('../../engine/io/mesh.js').MeshData} mesh  object mesh (model space)
   * @param {number[]} sphere  bounding sphere: center xyz, radius
   * @param {{ albedo: GPUTexture, normal: GPUTexture }} textures  the object texture arrays (layers as in the mesh)
   * @returns {Promise<{ color: Uint8Array, normal: Uint8Array, colorKtx2: Uint8Array, normalKtx2: Uint8Array }>}  PNG files +
   *   their compressed .ktx2 twins (what the game loads, gen/ktx2.js)
   */
  async bake(mesh, sphere, textures) {
    const raw = await this.bakeRaw(mesh, sphere, textures);
    return {
      color: await encodePng(IMPOSTOR_WIDTH, IMPOSTOR_HEIGHT, raw.color),
      normal: await encodePng(IMPOSTOR_WIDTH, IMPOSTOR_HEIGHT, raw.normal),
      colorKtx2: await encodeKtx2(raw.color, IMPOSTOR_WIDTH, IMPOSTOR_HEIGHT),
      normalKtx2: await encodeKtx2(raw.normal, IMPOSTOR_WIDTH, IMPOSTOR_HEIGHT),
    };
  }

  /** Like bake, but the raw RGBA bytes (IMPOSTOR_WIDTH x IMPOSTOR_HEIGHT x 4 each, rows top to bottom). */
  async bakeRaw(mesh, sphere, textures) {
    const { device } = this;
    // one uniform slot per view: direction, right, up, sphere
    const data = new Float32Array((IMPOSTOR_VIEWS * SLOT) / 4);
    for (let v = 0; v < IMPOSTOR_VIEWS; v++) {
      const d = viewDir(v);
      const b = basis(d);
      data.set([...d, 0, ...b.right, 0, ...b.up, 0, ...sphere], (v * SLOT) / 4);
    }
    device.queue.writeBuffer(this.views, 0, data);
    const vertex = device.createBuffer({ label: 'impostor bake mesh', size: mesh.vertexData.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vertex, 0, mesh.vertexData);
    const indexBytes = Math.ceil(mesh.indices.byteLength / 4) * 4;
    const index = device.createBuffer({ label: 'impostor bake indices', size: indexBytes, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    const padded = new Uint8Array(indexBytes);
    padded.set(new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength));
    device.queue.writeBuffer(index, 0, padded);
    const group = device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.views, size: 64 } },
        { binding: 1, resource: textures.albedo.createView({ dimension: '2d-array' }) },
        { binding: 2, resource: textures.normal.createView({ dimension: '2d-array' }) },
        { binding: 3, resource: this.sampler },
      ],
    });

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: this.color.createView(), loadOp: 'clear', clearValue: [0, 0, 0, 0], storeOp: 'store' },
        { view: this.normal.createView(), loadOp: 'clear', clearValue: [0.5, 0.5, 0.5, 0], storeOp: 'store' },
      ],
      depthStencilAttachment: { view: this.depth.createView(), depthLoadOp: 'clear', depthClearValue: 0, depthStoreOp: 'discard' },
    });
    pass.setPipeline(this.pipeline);
    pass.setVertexBuffer(0, vertex);
    pass.setIndexBuffer(index, mesh.indices instanceof Uint16Array ? 'uint16' : 'uint32');
    for (let v = 0; v < IMPOSTOR_VIEWS; v++) {
      // views don't overlap, so one depth buffer cleared once serves all of them
      const x = v * CELL;
      const y = 0;
      pass.setViewport(x, y, CELL, CELL, 0, 1);
      pass.setScissorRect(x, y, CELL, CELL);
      pass.setBindGroup(0, group, [v * SLOT]);
      pass.drawIndexed(mesh.indices.length);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    const [color, normal] = await Promise.all([this.read(this.color), this.read(this.normal)]);
    vertex.destroy();
    index.destroy();
    return { color, normal };
  }

  async read(texture) {
    const { device } = this;
    const row = IMPOSTOR_WIDTH * 4; // 2304 = 9 * 256: a multiple of 256, as copies need
    const buffer = device.createBuffer({ label: 'impostor bake readback', size: row * IMPOSTOR_HEIGHT, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: row }, [IMPOSTOR_WIDTH, IMPOSTOR_HEIGHT]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const out = new Uint8Array(buffer.getMappedRange().slice(0));
    buffer.unmap();
    buffer.destroy();
    return out;
  }
}
