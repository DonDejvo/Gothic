// Draws all selected quadtree squares with ONE instanced draw call (two when cave entrances are in view).
//
// Mesh: a single 33x33 vertex grid, created once (no skirts: cracks are closed in the shader). Each vertex only stores its
// grid coordinate; the vertex shader turns it into a world position using the square's corner and
// size (the instance data) and reads the height from the heightmap texture.
//
// Cave entrances: a hole mask texture (1 texel per meter, 255 = hole). Squares overlapping a hole
// patch are moved to the end of the instance list and drawn with a pipeline variant that discards
// masked pixels; everything else keeps the variant without discard (faster on GPUs that reject
// hidden pixels before shading).

import { createShaderModule } from '../gpu/shaders.js';
import { GRID_CELLS } from '../world/quadtree.js';

const MAX_SQUARES = 4096;
const DEPTH_FORMAT = 'depth32float';

/** @typedef {{ x0: number, z0: number, w: number, h: number, data: Uint8Array }} HolePatch */

export class TerrainPass {
  /**
   * @param {GPUDevice} device
   * @param {GPUTextureFormat} colorFormat
   * @param {import('./frame.js').FrameUniforms} frame
   * @param {import('../world/heightmap.js').Heightmap} heightmap
   * @param {import('./terrainSurface.js').TerrainSurface} surface  texture arrays
   * @param {{ size: number, spacing: number, data: Uint8Array } | null} splat  4 bytes per texel; null = layer 0 everywhere
   */
  constructor(device, colorFormat, frame, heightmap, surface, splat) {
    this.device = device;
    this.surface = surface;
    this.buildGrid();

    this.instanceBuffer = device.createBuffer({
      label: 'terrain squares',
      size: MAX_SQUARES * 16,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.instanceCount = 0;
    this.sorted = new Float32Array(MAX_SQUARES * 4);

    this.heightTexture = device.createTexture({
      label: 'heightmap',
      size: [heightmap.width, heightmap.height],
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.heightTexture },
      heightmap.data,
      { bytesPerRow: heightmap.width * 4 },
      [heightmap.width, heightmap.height],
    );

    const splatSize = splat?.size ?? 1;
    this.splatTexture = device.createTexture({
      label: 'splat',
      size: [splatSize, splatSize],
      format: 'rgba8uint', // integers: layer indices must never be filtered/blended
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this.splatTexture },
      splat?.data ?? new Uint8Array(4),
      { bytesPerRow: splatSize * 4 },
      [splatSize, splatSize],
    );

    // tile size, splat spacing, -, -, then one fallback color per layer (see Surface in terrain.wgsl)
    const surfaceData = new Float32Array(4 + surface.colors.length);
    surfaceData.set([surface.tileMeters, splat?.spacing ?? 2, 0, 0]);
    /** meters between splat texels (caves read the splat map too) */
    this.splatSpacing = splat?.spacing ?? 2;
    surfaceData.set(surface.colors, 4);
    this.surfaceUniforms = device.createBuffer({
      label: 'terrain surface',
      size: surfaceData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.surfaceUniforms, 0, surfaceData);

    const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    const F = GPUShaderStage.FRAGMENT;
    this.layout = device.createBindGroupLayout({
      label: 'terrain',
      entries: [
        // 32-bit float textures can't be filtered on many mobile GPUs; we only use textureLoad
        { binding: 0, visibility: VF, texture: { sampleType: 'unfilterable-float' } },
        { binding: 1, visibility: F, texture: { sampleType: 'uint' } },
        { binding: 2, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 3, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 4, visibility: F, sampler: { type: 'filtering' } },
        { binding: 5, visibility: F, buffer: { type: 'uniform' } },
        { binding: 6, visibility: VF, texture: { sampleType: 'float' } }, // hole mask (vertex: per-vertex hole flag)
        { binding: 7, visibility: F, texture: { sampleType: 'float' } }, // baked light
      ],
    });
    this.sampler = device.createSampler({
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: 8, // keeps the ground sharp when seen at a flat angle
    });
    this.heightmapSize = [heightmap.width, heightmap.height];
    /** @type {HolePatch[]} */
    this.holes = [];
    this.holeSquares = 0;
    this.setBakedLight([]);
    this.setHoles([]);

    const module = createShaderModule(device, 'terrain.wgsl');
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [frame.layout, this.layout] });
    const make = (holes) =>
      device.createRenderPipeline({
        label: holes ? 'terrain with holes' : 'terrain',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vs',
          buffers: [
            { arrayStride: 4, stepMode: 'vertex', attributes: [{ shaderLocation: 0, offset: 0, format: 'sint16x2' }] },
            { arrayStride: 16, stepMode: 'instance', attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x4' }] },
          ],
        },
        fragment: { module, entryPoint: 'fs', targets: [{ format: colorFormat }], constants: { HOLES: holes ? 1 : 0 } },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' }, // reversed Z
      });
    this.pipeline = make(false);
    this.holePipeline = make(true);
  }

  /**
   * Cave entrance holes, as mask patches (from caves.json). Replaces the previous holes.
   * @param {HolePatch[]} patches
   */
  setHoles(patches) {
    this.holes = patches;
    this.holeTexture?.destroy();
    this.holeTexture = this.patchTexture('cave holes', 'r8unorm', 1, patches.length ? this.heightmapSize : [1, 1], patches);
    this.rebuildBindGroup();
  }

  /**
   * Baked light of static lights (from world/lights.json): patches of RGBA texels, 2 m apart
   * (texel i at x = 2 i), sqrt-encoded. Replaces the previous light map.
   * @param {HolePatch[]} patches  data = w * h * 4 bytes
   */
  setBakedLight(patches) {
    this.bakedTexture?.destroy();
    const n = (this.heightmapSize[0] - 1) / 2 + 1;
    this.bakedTexture = this.patchTexture('baked light', 'rgba8unorm', 4, patches.length ? [n, n] : [1, 1], patches);
    this.rebuildBindGroup();
  }

  /** A zero-filled texture with the patches written into it (each clipped to the texture). */
  patchTexture(label, format, bytesPerTexel, [w, h], patches) {
    const texture = this.device.createTexture({ label, size: [w, h], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    if (!patches.length) this.device.queue.writeTexture({ texture }, new Uint8Array(4), { bytesPerRow: 4 }, [1, 1]);
    for (const p of patches) {
      const i0 = Math.max(0, -p.x0);
      const j0 = Math.max(0, -p.z0);
      const cw = Math.min(p.w, w - p.x0) - i0;
      const ch = Math.min(p.h, h - p.z0) - j0;
      if (cw <= 0 || ch <= 0) continue;
      this.device.queue.writeTexture(
        { texture, origin: [p.x0 + i0, p.z0 + j0] },
        p.data,
        { offset: (j0 * p.w + i0) * bytesPerTexel, bytesPerRow: p.w * bytesPerTexel },
        [cw, ch],
      );
    }
    return texture;
  }

  rebuildBindGroup() {
    if (!this.holeTexture || !this.bakedTexture) return; // both exist after the constructor
    this.bindGroup = this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: this.heightTexture.createView() },
        { binding: 1, resource: this.splatTexture.createView() },
        { binding: 2, resource: this.surface.albedo.createView({ dimension: '2d-array' }) },
        { binding: 3, resource: this.surface.normal.createView({ dimension: '2d-array' }) },
        { binding: 4, resource: this.sampler },
        { binding: 5, resource: { buffer: this.surfaceUniforms } },
        { binding: 6, resource: this.holeTexture.createView() },
        { binding: 7, resource: this.bakedTexture.createView() },
      ],
    });
  }

  /**
   * Grid coordinates 0..32 (33 x 33 vertices). Triangle winding is counter-clockwise seen from above.
   * Cracks between squares of different sizes are closed in the vertex shader (in-between edge vertices
   * snap onto a coarser neighbor's vertices), not hidden with skirts.
   */
  buildGrid() {
    const n = GRID_CELLS + 1;
    const verts = new Int16Array(n * n * 2);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        verts[(j * n + i) * 2] = i;
        verts[(j * n + i) * 2 + 1] = j;
      }
    }
    const quads = n - 1;
    const indices = new Uint16Array(quads * quads * 6);
    let k = 0;
    for (let j = 0; j < quads; j++) {
      for (let i = 0; i < quads; i++) {
        const a = j * n + i; // (i, j)
        const b = a + 1; //     (i+1, j)
        const c = a + n; //     (i, j+1)
        const d = c + 1; //     (i+1, j+1)
        indices.set([a, c, b, b, c, d], k);
        k += 6;
      }
    }
    this.indexCount = indices.length;
    this.vertexBuffer = this.device.createBuffer({
      label: 'terrain grid',
      size: verts.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(this.vertexBuffer, 0, verts);
    this.indexBuffer = this.device.createBuffer({
      label: 'terrain grid indices',
      size: indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(this.indexBuffer, 0, indices);
  }

  /** Free the per-terrain GPU resources (the texture arrays belong to the surface, not to us). */
  destroy() {
    this.heightTexture.destroy();
    this.splatTexture.destroy();
    this.holeTexture.destroy();
    this.bakedTexture.destroy();
    this.surfaceUniforms.destroy();
  }

  /** Room for this many squares in the instance buffer. */
  get maxSquares() {
    return MAX_SQUARES;
  }

  /**
   * @param {Float32Array} squares  4 floats per square
   * @param {number} count
   */
  setSquares(squares, count) {
    this.instanceCount = Math.min(count, MAX_SQUARES);
    // squares overlapping a hole patch go to the end of the list, drawn with the hole pipeline
    const out = this.sorted;
    let front = 0;
    let back = this.instanceCount;
    for (let s = 0; s < this.instanceCount; s++) {
      const x = squares[s * 4];
      const z = squares[s * 4 + 1];
      const size = squares[s * 4 + 2];
      const hasHole = this.holes.some((p) => x < p.x0 + p.w && x + size > p.x0 && z < p.z0 + p.h && z + size > p.z0);
      const o = hasHole ? --back : front++;
      out.set(squares.subarray(s * 4, s * 4 + 4), o * 4);
    }
    this.holeSquares = this.instanceCount - front;
    this.device.queue.writeBuffer(this.instanceBuffer, 0, out, 0, this.instanceCount * 4);
  }

  /** @param {GPURenderPassEncoder} pass */
  draw(pass) {
    if (this.instanceCount === 0) return;
    const normal = this.instanceCount - this.holeSquares;
    pass.setBindGroup(1, this.bindGroup);
    pass.setVertexBuffer(0, this.vertexBuffer);
    pass.setVertexBuffer(1, this.instanceBuffer);
    pass.setIndexBuffer(this.indexBuffer, 'uint16');
    if (normal > 0) {
      pass.setPipeline(this.pipeline);
      pass.drawIndexed(this.indexCount, normal);
    }
    if (this.holeSquares > 0) {
      pass.setPipeline(this.holePipeline);
      pass.drawIndexed(this.indexCount, this.holeSquares, 0, 0, normal); // last argument: first instance
    }
  }

  /** Draw calls the last draw() made. */
  get drawCalls() {
    return (this.instanceCount - this.holeSquares > 0 ? 1 : 0) + (this.holeSquares > 0 ? 1 : 0);
  }
}

export { DEPTH_FORMAT };
