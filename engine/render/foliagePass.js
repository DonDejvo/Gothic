// Ground foliage (grass, ferns, flowers) in view, up to `radius` meters (150 by default, debug slider). Nothing is
// stored: every frame a compute pass (foliagePlace.wgsl) places the tufts in view from the splat map + each
// terrain texture's foliage rules (world/layers.json), and ONE drawIndirect draws them all (foliage.wgsl).
// Only the cells of the rectangle covering what the view can see within the radius get a thread (viewRect).
// Positions come from a hash of fixed world cells, so the same spot always gets the same tuft.

import { createShaderModule } from '../gpu/shaders.js';
import { DEPTH_FORMAT } from './terrainPass.js';

export const FOLIAGE_RADIUS = 150;
/** meters: everything is drawn up to here (foliagePlace.wgsl) */
const FULL_DENSITY = 15;
/** tufts per m² allowed at FULL_DENSITY meters; the budget falls with 1 / distance beyond (a meadow is thinned, a
 * sparse forest floor fits and stays complete far out) */
const BUDGET = 3;
const RULE_FLOATS = 8;
const CELL = 1; // meters (foliagePlace.wgsl: one thread per cell, up to 8 tufts each)
const MAX_TUFTS = 65536;
const RULES_PER_LAYER = 4;
const MAX_LAYERS = 32;
const MAX_SLOPE_DEG = 40;

export class FoliagePass {
  /**
   * @param {GPUDevice} device
   * @param {GPUTextureFormat} colorFormat
   * @param {import('./frame.js').FrameUniforms} frame
   */
  constructor(device, colorFormat, frame) {
    this.device = device;
    this.frame = frame;
    this.enabled = true;
    this.radius = FOLIAGE_RADIUS;
    this.count = 0; // tufts drawn (debug, read back now and then)
    this.cells = 0; // world cells of the last placement (debug)
    this.threads = 0; // compute invocations of the last placement (debug)

    const place = createShaderModule(device, 'foliagePlace.wgsl');
    this.placePipeline = device.createComputePipeline({ label: 'foliage place', layout: 'auto', compute: { module: place, entryPoint: 'place' } });
    this.frameGroup = device.createBindGroup({
      layout: this.placePipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: frame.buffer } }],
    });
    this.tufts = device.createBuffer({ label: 'foliage tufts', size: MAX_TUFTS * 32, usage: GPUBufferUsage.STORAGE });
    this.args = device.createBuffer({ label: 'foliage draw args', size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    this.params = device.createBuffer({ label: 'foliage params', size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.rules = device.createBuffer({ label: 'foliage rules', size: MAX_LAYERS * RULES_PER_LAYER * RULE_FLOATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    // shore map (world/shore.bin): until one is set, a 1 x 1 "no water anywhere"
    this.shoreTexture = device.createTexture({ label: 'shore map', size: [1, 1], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.readback = device.createBuffer({ label: 'foliage count readback', size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    this.readbackBusy = false;
    this.lastStats = 0;

    const module = createShaderModule(device, 'foliage.wgsl');
    this.tuftLayout = device.createBindGroupLayout({
      label: 'foliage tufts',
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }],
    });
    this.cardLayout = device.createBindGroupLayout({
      label: 'foliage cards',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    this.pipeline = device.createRenderPipeline({
      label: 'foliage',
      layout: device.createPipelineLayout({ bindGroupLayouts: [frame.layout, this.tuftLayout, this.cardLayout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: colorFormat }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' }, // cards are seen from both sides
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' },
    });
    this.tuftGroup = device.createBindGroup({ layout: this.tuftLayout, entries: [{ binding: 0, resource: { buffer: this.tufts } }] });
    this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 4 });
    this.cardGroup = null;
    this.placeGroup = null;
    this.terrain = null;
    this.hasRules = false;
    this.maxGround = Infinity; // highest terrain point (setTerrain)
  }

  /**
   * The terrain the foliage grows on (heightmap + splat map). Call again when it changes.
   * @param {import('./terrainPass.js').TerrainPass} terrain
   * @param {{ data: Float32Array }} [heightmap]  CPU copy: its highest point limits how far the field reaches from above
   */
  setTerrain(terrain, heightmap) {
    this.terrain = terrain;
    if (heightmap) {
      let hi = -Infinity;
      for (const h of heightmap.data) hi = Math.max(hi, h);
      this.maxGround = hi;
    }
    this.placeGroup = this.device.createBindGroup({
      layout: this.placePipeline.getBindGroupLayout(1),
      entries: [
        { binding: 0, resource: terrain.heightTexture.createView() },
        { binding: 1, resource: terrain.splatTexture.createView() },
        { binding: 2, resource: { buffer: this.rules } },
        { binding: 3, resource: { buffer: this.tufts } },
        { binding: 4, resource: { buffer: this.args } },
        { binding: 5, resource: { buffer: this.params } },
        { binding: 6, resource: this.shoreTexture.createView() },
        // cave openings: nothing grows inside them (the terrain is cut away there)
        { binding: 7, resource: terrain.holePages.createView() },
        { binding: 8, resource: terrain.holeAtlas.createView({ dimension: '2d-array' }) },
      ],
    });
  }

  /**
   * Where water is near (world/shore.bin, made by Build Geometry): 1 byte per splat texel, 255 = at the water's edge.
   * Rules with `shore` grow only there (reeds, cattails).
   * @param {{ width: number, height: number, data: Uint8Array } | null} grid
   */
  setShore(grid) {
    if (!grid) return;
    this.shoreTexture.destroy();
    this.shoreTexture = this.device.createTexture({ label: 'shore map', size: [grid.width, grid.height], format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
    this.device.queue.writeTexture({ texture: this.shoreTexture }, grid.data, { bytesPerRow: grid.width }, [grid.width, grid.height]);
    if (this.terrain) this.setTerrain(this.terrain);
  }

  /**
   * The foliage rules of each terrain texture + the card pictures.
   * @param {{ layers: { foliage?: { card: number, density: number, height: number[] }[] }[] }} layers  world/layers.json
   * @param {{ albedo: GPUTexture }} cards  the card textures (layers.foliageCards), loaded as a texture array
   */
  setFoliage(layers, cards) {
    const data = new Float32Array(MAX_LAYERS * RULES_PER_LAYER * RULE_FLOATS);
    let any = false;
    layers.layers.slice(0, MAX_LAYERS).forEach((layer, i) => {
      (layer.foliage ?? []).slice(0, RULES_PER_LAYER).forEach((r, k) => {
        data.set([r.card, r.density, r.height[0], r.height[1], r.shore ? 1 : 0, r.shape === 'rosette' ? 1 : 0], (i * RULES_PER_LAYER + k) * RULE_FLOATS);
        any = true;
      });
    });
    this.device.queue.writeBuffer(this.rules, 0, data);
    this.hasRules = any;
    this.cardGroup = this.device.createBindGroup({
      layout: this.cardLayout,
      entries: [
        { binding: 0, resource: cards.albedo.createView({ dimension: '2d-array' }) },
        { binding: 1, resource: this.sampler },
      ],
    });
  }

  get ready() {
    return this.enabled && this.hasRules && !!this.placeGroup && !!this.cardGroup;
  }

  /**
   * Compute: place this frame's tufts. Call after the frame uniforms were updated, before the render passes.
   * @param {GPUCommandEncoder} encoder
   */
  place(encoder) {
    if (!this.ready || !this.terrain) return;
    const { device } = this;
    const [x0, z0, x1, z1] = this.viewRect();
    const gx = x1 - x0;
    const gz = z1 - z0;
    this.cells = gx * gz;
    this.threads = Math.ceil(gx / 8) * Math.ceil(gz / 8) * 64; // debug stats: compute invocations
    device.queue.writeBuffer(this.args, 0, new Uint32Array([30, 0, 0, 0])); // 30 vertices = 5 quads per tuft, count from 0
    if (!this.cells) {
      this.count = 0;
      return; // too high above the ground: nothing within the radius
    }
    const p = new ArrayBuffer(48);
    new Float32Array(p, 0, 2).set([this.radius, this.terrain.splatSpacing]);
    new Uint32Array(p, 8, 2).set([MAX_TUFTS, 1234]);
    new Int32Array(p, 16, 2).set([x0, z0]);
    new Uint32Array(p, 24, 2).set([gx, gz]);
    new Float32Array(p, 32, 3).set([Math.cos((MAX_SLOPE_DEG * Math.PI) / 180), FULL_DENSITY, BUDGET]);
    device.queue.writeBuffer(this.params, 0, p);
    const pass = encoder.beginComputePass({ label: 'foliage place', timestampWrites: this.timer?.writes('Foliage placement') });
    pass.setPipeline(this.placePipeline);
    pass.setBindGroup(0, this.frameGroup);
    pass.setBindGroup(1, this.placeGroup);
    pass.dispatchWorkgroups(Math.ceil(gx / 8), Math.ceil(gz / 8));
    pass.end();
    // debug overlay: how many tufts, a few times per second
    const now = performance.now();
    if (!this.readbackBusy && now - this.lastStats > 300) {
      this.lastStats = now;
      this.readbackBusy = true;
      this.pendingReadback = true;
      encoder.copyBufferToBuffer(this.args, 0, this.readback, 0, 16);
    }
  }

  /**
   * World cells [x0, z0, x1, z1) of the rectangle covering what the view can see within the radius: the camera
   * plus where 9 rays (the 4 corners, 4 edge middles and the center of the view) reach the radius, in the ground
   * plane, + a margin of 2 cells; never more than the square around the whole circle.
   */
  viewRect() {
    const d = this.frame.data; // frame.wgsl: camPos 16, camRight 20 (+ tan x), camUp 24 (+ tan y), camForward 28
    const cam = [d[16], d[17], d[18]];
    // the radius is a 3D distance: above the highest ground, it reaches less far sideways (none at all when
    // flying higher than the radius above it)
    const above = cam[1] - this.maxGround;
    const R = above > 0 ? Math.sqrt(Math.max(0, this.radius * this.radius - above * above)) : this.radius;
    if (R <= 0) return [0, 0, 0, 0];
    let x0 = cam[0];
    let x1 = cam[0];
    let z0 = cam[2];
    let z1 = cam[2];
    for (const sx of [-1, 0, 1]) {
      for (const sy of [-1, 0, 1]) {
        const dir = [0, 1, 2].map((k) => d[28 + k] + sx * d[23] * d[20 + k] + sy * d[27] * d[24 + k]);
        const len = Math.hypot(...dir);
        // where the ray is R meters away (seen from above, the part of the circle it sweeps toward)
        const ex = cam[0] + (dir[0] / len) * R;
        const ez = cam[2] + (dir[2] / len) * R;
        x0 = Math.min(x0, ex);
        x1 = Math.max(x1, ex);
        z0 = Math.min(z0, ez);
        z1 = Math.max(z1, ez);
      }
    }
    // the arc between two rays bulges out a bit past the line between their ends: margin (a quarter of the radius)
    const m = R * 0.25 + 2;
    x0 = Math.max(x0 - m, cam[0] - R);
    x1 = Math.min(x1 + m, cam[0] + R);
    z0 = Math.max(z0 - m, cam[2] - R);
    z1 = Math.min(z1 + m, cam[2] + R);
    return [Math.floor(x0 / CELL), Math.floor(z0 / CELL), Math.ceil(x1 / CELL), Math.ceil(z1 / CELL)];
  }

  /** After submit: read the count copied in place() (debug only, never waited on). */
  afterSubmit() {
    if (!this.pendingReadback) return;
    this.pendingReadback = false;
    this.readback.mapAsync(GPUMapMode.READ).then(
      () => {
        this.count = new Uint32Array(this.readback.getMappedRange().slice(0))[1];
        this.readback.unmap();
        this.readbackBusy = false;
      },
      () => (this.readbackBusy = false),
    );
  }

  /**
   * @param {GPURenderPassEncoder} pass
   * @returns {number} draw calls
   */
  draw(pass) {
    if (!this.ready || this.radius <= 0) return 0; // foliage distance 0 = none
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(1, this.tuftGroup);
    pass.setBindGroup(2, /** @type {GPUBindGroup} */ (this.cardGroup));
    pass.drawIndirect(this.args, 0);
    return 1;
  }
}
