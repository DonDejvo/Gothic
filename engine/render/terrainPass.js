// Draws all selected quadtree squares with ONE instanced draw call (two while a cave opening is in view).
//
// Mesh: a single 33x33 vertex grid, created once (no skirts: cracks are closed in the shader). Each vertex only stores its
// grid coordinate; the vertex shader turns it into a world position using the square's corner and
// size (the instance data) and reads the height from the heightmap texture.
//
// Cave openings (world/caves.json holes, setHoles): a mask in 32 m tiles (0.25 m detail). Squares overlapping a
// tile with an opening are moved to the end of the instance list and drawn with a pipeline variant that discards
// the pixels inside the opening; everything else keeps the variant without discard (faster on GPUs that reject
// hidden pixels before shading). The mask is looked up per pixel, so the edge is the same at every detail level.

import { createShaderModule } from '../gpu/shaders.js';
import { GRID_CELLS } from '../world/quadtree.js';

const MAX_SQUARES = 4096;
const HOLE_TILE = 32; // meters per hole mask tile (common/terrainGround.wgsl)
const DEPTH_FORMAT = 'depth32float';

/** @typedef {{ x0: number, z0: number, w: number, h: number, data: Uint8Array }} Patch */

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
    /** grid cells per square side */
    this.cells = GRID_CELLS;
    this.buildGrid();

    this.instanceBuffer = device.createBuffer({
      label: 'terrain squares',
      size: MAX_SQUARES * 16,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.instanceCount = 0;
    this.holeSquares = 0;
    this.sorted = new Float32Array(MAX_SQUARES * 4);

    // Heights as 16-bit steps above the lowest height (half of 32-bit floats; shaders: heightValue() in
    // common/frame.wgsl). The exported heightmap is stored exactly like that (u16 + range), so with its range the
    // steps are the file's own values and the GPU heights match the CPU copy. Without one (the editor's freshly
    // generated terrain): the data's own range, steps of (max - min) / 65535 (~5 mm for 300 m).
    let [lo, hi] = heightmap.range ?? [Infinity, -Infinity];
    if (!heightmap.range) for (const h of heightmap.data) (lo = Math.min(lo, h)), (hi = Math.max(hi, h));
    /** meters = heightLo + value * heightStep */
    this.heightLo = lo;
    this.heightStep = Math.max(hi - lo, 1e-6) / 65535;
    const steps = new Uint16Array(heightmap.data.length);
    for (let i = 0; i < steps.length; i++) steps[i] = Math.max(0, Math.min(65535, Math.round((heightmap.data[i] - lo) / this.heightStep)));
    this.heightTexture = device.createTexture({
      label: 'heightmap',
      size: [heightmap.width, heightmap.height],
      format: 'r16uint',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture({ texture: this.heightTexture }, steps, { bytesPerRow: heightmap.width * 2 }, [heightmap.width, heightmap.height]);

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
        { binding: 0, visibility: VF, texture: { sampleType: 'uint' } }, // heightmap, r16uint (vertex: also the cave rim)
        { binding: 1, visibility: F, texture: { sampleType: 'uint' } },
        { binding: 2, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 3, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 4, visibility: F, sampler: { type: 'filtering' } },
        { binding: 5, visibility: F, buffer: { type: 'uniform' } },
        { binding: 6, visibility: VF, texture: { sampleType: 'uint' } }, // hole pages (one texel per 32 m tile)
        { binding: 7, visibility: F, texture: { sampleType: 'float' } }, // baked light
        { binding: 8, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } }, // hole mask tiles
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
    this.holeList = [];
    this.setHoles(null);
    this.setBakedLight([]);

    this.colorFormat = colorFormat;
    this.frameLayout = frame.layout;
    this.makePipelines();
  }

  makePipelines() {
    const { device, colorFormat } = this;
    const module = (this.module ??= createShaderModule(device, 'terrain.wgsl'));
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.frameLayout, this.layout] });
    const make = (holes) => device.createRenderPipeline({
        label: holes ? 'terrain with cave openings' : 'terrain',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vs',
          constants: { CELLS: this.cells },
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
   * Cave openings: the mask tiles of world/caves.json (null = none).
   * @param {{ tiles: number[][], data: Uint8Array, samples: number } | null} holes  data = samples² bytes per tile
   */
  setHoles(holes) {
    this.holePages?.destroy();
    this.holeAtlas?.destroy();
    const { device } = this;
    const n = (this.heightmapSize[0] - 1) / HOLE_TILE;
    const pages = new Uint32Array(n * n);
    /** per 32 m tile: 1 = has an opening (CPU copy, to pick the squares that need the discard pipeline) */
    this.holeTiles = new Uint8Array(n * n);
    this.holeTileCount = n;
    const tiles = holes?.tiles ?? [];
    tiles.forEach(([i, j], k) => {
      pages[j * n + i] = k + 1;
      this.holeTiles[j * n + i] = 1;
    });
    /** the tiles in atlas order: [i, j] */
    this.holeList = tiles;
    this.holePages = device.createTexture({ label: 'cave hole pages', size: [n, n], format: 'r32uint', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    device.queue.writeTexture({ texture: this.holePages }, pages, { bytesPerRow: n * 4 }, [n, n]);
    const S = holes?.samples ?? 1;
    const layers = Math.max(1, tiles.length);
    this.holeAtlas = device.createTexture({ label: 'cave hole mask tiles', size: [S, S, layers], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    if (holes && tiles.length) device.queue.writeTexture({ texture: this.holeAtlas }, holes.data, { bytesPerRow: S, rowsPerImage: S }, [S, S, tiles.length]);
    else device.queue.writeTexture({ texture: this.holeAtlas }, new Uint8Array([255]), { bytesPerRow: 1 }, [1, 1, 1]);
    this.rebuildBindGroup();
  }

  /**
   * Baked light of static lights (from world/lights.json): patches of RGBA texels, 2 m apart
   * (texel i at x = 2 i), sqrt-encoded. Replaces the previous light map.
   * @param {Patch[]} patches  data = w * h * 4 bytes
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
    if (!this.bakedTexture || !this.holeAtlas || !this.holePages) return; // all exist after the constructor
    this.bindGroup = this.device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: this.heightTexture.createView() },
        { binding: 1, resource: this.splatTexture.createView() },
        { binding: 2, resource: this.surface.albedo.createView({ dimension: '2d-array' }) },
        { binding: 3, resource: this.surface.normal.createView({ dimension: '2d-array' }) },
        { binding: 4, resource: this.sampler },
        { binding: 5, resource: { buffer: this.surfaceUniforms } },
        { binding: 6, resource: this.holePages.createView() },
        { binding: 7, resource: this.bakedTexture.createView() },
        { binding: 8, resource: this.holeAtlas.createView({ dimension: '2d-array' }) },
      ],
    });
  }

  /**
   * Grid coordinates 0..cells ((cells + 1)² vertices, 33 x 33 at full detail). Triangle winding is counter-clockwise seen from above.
   * Cracks between squares of different sizes are closed in the vertex shader (in-between edge vertices
   * snap onto a coarser neighbor's vertices), not hidden with skirts.
   */
  buildGrid() {
    const n = this.cells + 1;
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
    this.bakedTexture.destroy();
    this.holePages.destroy();
    this.holeAtlas.destroy();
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
    if (!this.holeList.length) {
      this.holeSquares = 0;
      this.device.queue.writeBuffer(this.instanceBuffer, 0, squares, 0, this.instanceCount * 4);
      return;
    }
    // squares over a tile with an opening go to the end (drawn with the discard pipeline)
    const n = this.holeTileCount;
    let front = 0;
    let back = this.instanceCount;
    for (let s = 0; s < this.instanceCount; s++) {
      const i0 = squares[s * 4] / HOLE_TILE;
      const j0 = squares[s * 4 + 1] / HOLE_TILE;
      const m = squares[s * 4 + 2] / HOLE_TILE;
      let holed = false;
      for (let j = j0; j < j0 + m && !holed; j++) {
        for (let i = i0; i < i0 + m; i++) {
          if (this.holeTiles[j * n + i]) {
            holed = true;
            break;
          }
        }
      }
      const o = holed ? --back : front++;
      for (let k = 0; k < 4; k++) this.sorted[o * 4 + k] = squares[s * 4 + k];
    }
    this.holeSquares = this.instanceCount - front;
    this.device.queue.writeBuffer(this.instanceBuffer, 0, this.sorted, 0, this.instanceCount * 4);
  }

  /** @param {GPURenderPassEncoder} pass */
  draw(pass) {
    if (this.instanceCount === 0) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(1, this.bindGroup);
    pass.setVertexBuffer(0, this.vertexBuffer);
    pass.setVertexBuffer(1, this.instanceBuffer);
    pass.setIndexBuffer(this.indexBuffer, 'uint16');
    const plain = this.instanceCount - this.holeSquares;
    if (plain > 0) pass.drawIndexed(this.indexCount, plain);
    if (this.holeSquares > 0) {
      pass.setPipeline(this.holePipeline);
      pass.drawIndexed(this.indexCount, this.holeSquares, 0, 0, plain);
    }
  }

  /** Draw calls the last draw() made. */
  get drawCalls() {
    return (this.instanceCount - this.holeSquares > 0 ? 1 : 0) + (this.holeSquares > 0 ? 1 : 0);
  }
}

export { DEPTH_FORMAT };
