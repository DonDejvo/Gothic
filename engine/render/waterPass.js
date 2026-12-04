// Draws all water (lakes + rivers, one mesh from world/water.mesh) with ONE draw call, blended over the
// finished opaque picture and the sky (engine/shaders/water.wgsl).
// Depth: tested AND written. Where two water surfaces overlap on screen (a river behind the top of its own
// waterfall, seen from in front of the fall), the nearer one must hide the farther one. No fixed triangle order
// can do that from every side; writing depth does: whichever is nearer wins, in any order. The triangles are
// still sorted lowest first (gen/water/water.js), so that from above, a river is blended over the fall below it
// (the fall, drawn first, is farther there and doesn't block it).

import { createShaderModule } from '../gpu/shaders.js';
import { OUTSIDE, testBox } from '../math/frustum.js';
import { DEPTH_FORMAT } from './terrainPass.js';
import { WaterSurface } from '../world/waterSurface.js';

export class WaterPass {
  /**
   * @param {GPUDevice} device
   * @param {GPUTextureFormat} colorFormat
   * @param {import('./frame.js').FrameUniforms} frame
   */
  constructor(device, colorFormat, frame) {
    this.device = device;
    const F = GPUShaderStage.FRAGMENT;
    this.layout = device.createBindGroupLayout({
      label: 'water',
      entries: [
        { binding: 0, visibility: F, texture: { sampleType: 'uint' } }, // heightmap (r16uint steps)
        { binding: 1, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 2, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 3, visibility: F, sampler: { type: 'filtering' } },
      ],
    });
    this.sampler = device.createSampler({
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: 4,
    });
    const module = createShaderModule(device, 'water.wgsl');
    this.pipeline = device.createRenderPipeline({
      label: 'water',
      layout: device.createPipelineLayout({ bindGroupLayouts: [frame.layout, this.layout] }),
      vertex: {
        module,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: 28,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x2' },
              { shaderLocation: 2, offset: 20, format: 'float32' },
              { shaderLocation: 3, offset: 24, format: 'unorm8x4' },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [
          {
            format: colorFormat,
            // premultiplied: result = water + picture * (1 - water alpha)
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' }, // seen from below too (diving camera)
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' },
    });
    /** @type {GPUTexture | null} */ this.heightTexture = null;
    /** @type {import('./terrainSurface.js').TerrainSurface | null} */ this.surface = null;
    this.bindGroup = null;
    this.mesh = null;
    this.drawn = 0;
    /** @type {WaterSurface | null} CPU copy of the surfaces, for "is the camera under water" */
    this.surfaceQuery = null;
    /** @type {((x: number, z: number) => number) | null} terrain height (a cave under a lake is not under water) */
    this.groundAt = null;
    this.frame = frame;
    frame.waterAbove = (p) => this.waterAbove(p);
  }

  /**
   * Height of the water surface above the camera, or null when the camera is not in water: there must be water
   * at (x, z), above the camera, and the camera must be above the ground (not in a cave under a lake).
   * @param {ArrayLike<number>} p
   */
  waterAbove(p) {
    if (!this.surfaceQuery) return null;
    const y = this.surfaceQuery.surfaceAt(p[0], p[2]);
    if (y === null || p[1] >= y) return null;
    if (this.groundAt && p[1] < this.groundAt(p[0], p[2]) - 0.5) return null;
    return y;
  }

  /** The terrain under the water (its depth = water height - ground). Call again when the terrain changes. */
  setTerrain(terrain) {
    this.heightTexture = terrain.heightTexture;
    this.rebind();
  }

  /** Ripple normals + foam (texture lab "water", loaded like terrain textures, 1 layer). */
  setSurface(surface) {
    this.surface = surface;
    this.rebind();
  }

  rebind() {
    this.bindGroup = null;
    if (!this.heightTexture || !this.surface) return;
    this.bindGroup = this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: this.heightTexture.createView() },
        { binding: 1, resource: this.surface.albedo.createView({ dimension: '2d-array' }) },
        { binding: 2, resource: this.surface.normal.createView({ dimension: '2d-array' }) },
        { binding: 3, resource: this.sampler },
      ],
    });
  }

  /** @param {import('../io/mesh.js').MeshData | null} mesh  null = no water */
  setMesh(mesh) {
    this.mesh?.vertex.destroy();
    this.mesh?.index.destroy();
    this.mesh = null;
    this.surfaceQuery = null;
    if (!mesh || !mesh.indices.length) return;
    this.surfaceQuery = new WaterSurface(mesh);
    const { device } = this;
    const vertex = device.createBuffer({ label: 'water', size: mesh.vertexData.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(vertex, 0, mesh.vertexData);
    const indexBytes = Math.ceil(mesh.indices.byteLength / 4) * 4; // writeBuffer sizes must be multiples of 4
    const index = device.createBuffer({ label: 'water indices', size: indexBytes, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    const padded = new Uint8Array(indexBytes);
    padded.set(new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength));
    device.queue.writeBuffer(index, 0, padded);
    this.mesh = { vertex, index, indexFormat: /** @type {GPUIndexFormat} */ (mesh.indices instanceof Uint16Array ? 'uint16' : 'uint32'), count: mesh.indices.length, vertices: mesh.vertexCount, bounds: mesh.bounds };
  }

  /**
   * @param {GPURenderPassEncoder} pass
   * @param {Float32Array} planes
   * @param {number} planeCount
   * @returns {number} draw calls
   */
  draw(pass, planes, planeCount) {
    this.drawn = 0;
    const m = this.mesh;
    if (!m || !this.bindGroup) return 0;
    const b = m.bounds;
    if (planeCount && testBox(planes, planeCount, (1 << planeCount) - 1, b[0], b[1], b[2], b[3], b[4], b[5]) === OUTSIDE) return 0;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(1, this.bindGroup);
    pass.setVertexBuffer(0, m.vertex);
    pass.setIndexBuffer(m.index, m.indexFormat);
    pass.drawIndexed(m.count);
    this.drawn = 1;
    return 1;
  }
}
