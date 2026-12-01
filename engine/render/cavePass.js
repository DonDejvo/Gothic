// Draws the cave meshes: one draw call per cave, skipped when its box is outside the view.

import { createShaderModule } from '../gpu/shaders.js';
import { OUTSIDE, testBox } from '../math/frustum.js';
import { DEPTH_FORMAT } from './terrainPass.js';

/**
 * @typedef {object} CaveMesh
 * @property {string} id
 * @property {import('../io/mesh.js').MeshData} mesh
 */

export class CavePass {
  /**
   * @param {GPUDevice} device
   * @param {GPUTextureFormat} colorFormat
   * @param {import('./frame.js').FrameUniforms} frame
   * @param {import('./terrainSurface.js').TerrainSurface} surface
   */
  constructor(device, colorFormat, frame, surface) {
    this.device = device;
    this.surface = surface;
    /** @type {{ id: string, vertex: GPUBuffer, index: GPUBuffer, indexFormat: GPUIndexFormat, count: number, bounds: number[] }[]} */
    this.caves = [];
    this.drawn = 0;
    this.info = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.setLayers({ slope: 0, slopeFrom: 38, slopeTo: 50 });

    const F = GPUShaderStage.FRAGMENT;
    this.layout = device.createBindGroupLayout({
      label: 'cave',
      entries: [
        { binding: 0, visibility: F, texture: { sampleType: 'unfilterable-float' } },
        { binding: 1, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 2, visibility: F, sampler: { type: 'filtering' } },
        { binding: 3, visibility: F, buffer: { type: 'uniform' } },
        { binding: 4, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } }, // normal maps
      ],
    });
    this.sampler = device.createSampler({
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: 8,
    });
    const module = createShaderModule(device, 'cave.wgsl');
    this.pipeline = device.createRenderPipeline({
      label: 'cave',
      layout: device.createPipelineLayout({ bindGroupLayouts: [frame.layout, this.layout] }),
      vertex: {
        module,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: 24,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'snorm8x4' },
              { shaderLocation: 2, offset: 16, format: 'uint8x4' }, // terrain texture layers of the region above
              { shaderLocation: 3, offset: 20, format: 'unorm8x4' }, // baked light of static lights
            ],
          },
        ],
      },
      fragment: { module, entryPoint: 'fs', targets: [{ format: colorFormat }] },


      primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' }, // walls are seen from inside
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' },
    });
    this.bindGroup = null;
  }

  /**
   * The terrain's slope rule, which caves use for their walls (from caves.json).
   * @param {{ slope: number, slopeFrom: number, slopeTo: number }} layers  slope = texture layer
   */
  setLayers(layers) {
    this.layers = layers;
    const d = new ArrayBuffer(32);
    new Float32Array(d, 0, 4).set([this.surface.tileMeters, 0, layers.slopeFrom, layers.slopeTo]);
    new Uint32Array(d, 16, 1)[0] = layers.slope;
    this.device.queue.writeBuffer(this.info, 0, d);
  }

  /**
   * The terrain the caves sit in: heights ("how deep below the surface"). Call again when the
   * terrain changes.
   * @param {import('./terrainPass.js').TerrainPass} terrain
   */
  setTerrain(terrain) {
    this.bindGroup = this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: terrain.heightTexture.createView() },
        { binding: 1, resource: this.surface.albedo.createView({ dimension: '2d-array' }) },
        { binding: 2, resource: this.sampler },
        { binding: 3, resource: { buffer: this.info } },
        { binding: 4, resource: this.surface.normal.createView({ dimension: '2d-array' }) },
      ],
    });
  }

  /** Add or replace one cave mesh. @param {CaveMesh} cave */
  setCave(cave) {
    this.removeCave(cave.id);
    const { device } = this;
    const { mesh } = cave;
    const vertex = device.createBuffer({ label: `cave ${cave.id}`, size: mesh.vertexData.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vertex, 0, mesh.vertexData);
    // writeBuffer needs a size that is a multiple of 4: pad 16-bit indices if their count is odd
    const indexBytes = Math.ceil(mesh.indices.byteLength / 4) * 4;
    const index = device.createBuffer({ label: `cave ${cave.id} indices`, size: indexBytes, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    const padded = new Uint8Array(indexBytes);
    padded.set(new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength));
    device.queue.writeBuffer(index, 0, padded);
    this.caves.push({
      id: cave.id,
      vertex,
      index,
      indexFormat: mesh.indices instanceof Uint16Array ? 'uint16' : 'uint32',
      count: mesh.indices.length,
      bounds: mesh.bounds,
    });
  }

  removeCave(id) {
    const i = this.caves.findIndex((c) => c.id === id);
    if (i < 0) return;
    this.caves[i].vertex.destroy();
    this.caves[i].index.destroy();
    this.caves.splice(i, 1);
  }

  /**
   * @param {GPURenderPassEncoder} pass
   * @param {Float32Array} planes  view frustum planes (see engine/math/frustum.js)
   * @param {number} planeCount
   */
  draw(pass, planes, planeCount) {
    this.drawn = 0;
    if (!this.bindGroup || !this.caves.length) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(1, this.bindGroup);
    const all = (1 << planeCount) - 1;
    for (const c of this.caves) {
      const b = c.bounds;
      if (planeCount && testBox(planes, planeCount, all, b[0], b[1], b[2], b[3], b[4], b[5]) === OUTSIDE) continue;
      pass.setVertexBuffer(0, c.vertex);
      pass.setIndexBuffer(c.index, c.indexFormat);
      pass.drawIndexed(c.count);
      this.drawn++;
    }
  }
}
