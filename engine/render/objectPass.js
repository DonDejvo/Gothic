// Placed objects (trees, rocks, ...): CPU frustum culling with a BVH, GPU occlusion culling with the
// Hi-Z pyramid + detail level (objectCull.wgsl), then 4 indirect draws for EVERYTHING, however many models:
// one per mesh shading variant + one for all impostors.
// See docs/models.md for the whole frame.
//
// Two detail levels per model:
//   0 = the full mesh (object.wgsl, three variants: opaque, cutout = alpha-tested cards, triplanar = rocks)
//   1 = the impostor beyond `impostorFrom` meters (impostor.wgsl: 2 quads with baked views)
// Draw order: opaque, cutout, triplanar, impostors (the ones with discard after the ones without).
//
// All meshes live in ONE shared vertex buffer + ONE shared index buffer (buildMeshPool). Meshes are drawn in
// clusters of 64 triangles: each instance of a mesh draw is one cluster of one object, 192 vertices, read by
// the vertex shader itself. So a pine (72 clusters) and a stone (5) share a draw when they share a shader.
//
// Object vertex layout (gen/models/meshBuilder.js): position float32x3, normal snorm8x4, uv float32x2,
// extra uint8x4 (texture layer, wind, AO, flags) = 28 bytes = 7 u32.

import { createShaderModule } from '../gpu/shaders.js';
import { Bvh } from '../world/bvh.js';
import { DEPTH_FORMAT } from './terrainPass.js';

const MAX_DEBUG_NODES = 16384;
export const CLUSTER_TRIANGLES = 64; // objects.wgsl
const CLUSTER_BITS = 12; // list entry = (instance << 12) | cluster
export const MODEL_FLOATS = 16; // objects.wgsl Model, 64 bytes
const STATS_DRAW = 4; // args slot with the statistics (objects drawn as meshes)

/**
 * All meshes in one vertex buffer + one index buffer (storage buffers, read by object.wgsl).
 * Indices are 32-bit and already point into the shared vertex buffer.
 * @param {GPUDevice} device
 * @param {import('../io/mesh.js').MeshData[]} meshes  object meshes (28-byte vertices)
 * @returns {{ vertices: GPUBuffer, indices: GPUBuffer, ranges: { firstIndex: number, triangleCount: number, clusterCount: number }[] }}
 */
export function buildMeshPool(device, meshes) {
  let vertexBytes = 0;
  let indexCount = 0;
  for (const m of meshes) {
    if (m.vertexStride !== 28) throw new Error(`object meshes need 28-byte vertices, got ${m.vertexStride}`);
    vertexBytes += m.vertexData.byteLength;
    indexCount += m.indices.length;
  }
  const vdata = new Uint8Array(Math.max(16, vertexBytes));
  const idata = new Uint32Array(Math.max(4, indexCount));
  const ranges = [];
  let vOff = 0;
  let iOff = 0;
  for (const m of meshes) {
    vdata.set(m.vertexData, vOff);
    const base = vOff / 28;
    for (let i = 0; i < m.indices.length; i++) idata[iOff + i] = m.indices[i] + base;
    const triangleCount = m.indices.length / 3;
    const clusterCount = Math.ceil(triangleCount / CLUSTER_TRIANGLES);
    if (clusterCount >= 1 << CLUSTER_BITS) throw new Error(`a mesh with ${triangleCount} triangles has too many clusters (max ${(1 << CLUSTER_BITS) - 1})`);
    ranges.push({ firstIndex: iOff, triangleCount, clusterCount });
    vOff += m.vertexData.byteLength;
    iOff += m.indices.length;
  }
  const make = (data, label) => {
    const b = device.createBuffer({ label, size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };
  return { vertices: make(vdata, 'object vertices (all models)'), indices: make(idata, 'object indices (all models)'), ranges };
}

/**
 * One model's 64-byte record (objects.wgsl Model) into `f` / `u` (views of the same buffer) at model index i.
 * @param {Float32Array} f
 * @param {Uint32Array} u
 */
export function writeModel(f, u, i, { sphere, impostorSphere, impostorFrom, impostorLayer, range, shading, spin }) {
  const o = i * MODEL_FLOATS;
  f.set(sphere, o);
  f.set(impostorSphere ?? sphere, o + 4);
  f[o + 8] = Number.isFinite(impostorFrom) ? impostorFrom : 1e9;
  f[o + 9] = impostorLayer ?? 0;
  u[o + 10] = range.firstIndex;
  u[o + 11] = range.triangleCount;
  u[o + 12] = range.clusterCount;
  u[o + 13] = Math.max(0, SHADINGS.indexOf(shading ?? 'opaque'));
  f[o + 14] = spin?.y ?? 0; // windmill sails' axis (objects.wgsl spinY / spinZ)
  f[o + 15] = spin?.z ?? 0;
}

export const SHADINGS = ['opaque', 'cutout', 'triplanar'];
const IMPOSTOR = SHADINGS.length; // pipeline index of the impostors
const LIST_SLOT = 256; // dynamic uniform offsets must be multiples of 256

/**
 * @typedef {object} ObjectModel
 * @property {string} id
 * @property {number[]} sphere  center xyz + radius at scale 1
 * @property {number[]} bounds  min xyz, max xyz at scale 1
 * @property {import('../io/mesh.js').MeshData} mesh
 * @property {'opaque' | 'cutout' | 'triplanar'} [shading]
 * @property {number} impostorFrom  meters; Infinity = never (no impostor)
 * @property {number} [impostorLayer]  layer in the impostor texture arrays (one per model variant)
 * @property {number[]} [impostorSphere]  sphere the impostor pictures were taken of
 * @property {{ y: number, z: number } | null} [spin]  windmill: the sails' axis (along x through y, z)
 */

export class ObjectPass {
  /**
   * @param {GPUDevice} device
   * @param {GPUTextureFormat} colorFormat
   * @param {import('./frame.js').FrameUniforms} frame
   */
  constructor(device, colorFormat, frame) {
    this.device = device;
    this.frame = frame;
    this.count = 0;
    this.candidateCount = 0;
    /** debug numbers, refreshed a few times per second */
    this.stats = { candidates: 0, visible: 0, perLevel: [0, 0], clusters: 0, drawn: 0 };
    /** lodScale multiplies every model's impostor distance; maxDistance = objects farther away are not drawn */
    this.settings = { occlusion: true, lodScale: 1, maxDistance: 1e9, showBvh: false, showObjectBoxes: false };
    this.bvhDebug = { boxes: new Float32Array(MAX_DEBUG_NODES * 8), count: 0 };

    const cullModule = createShaderModule(device, 'objectCull.wgsl');
    this.cullPipeline = device.createComputePipeline({ label: 'object cull', layout: 'auto', compute: { module: cullModule, entryPoint: 'cull' } });
    this.cullParams = device.createBuffer({ label: 'cull params', size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.frameGroup = device.createBindGroup({
      layout: this.cullPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: frame.buffer } }],
    });

    const V = GPUShaderStage.VERTEX;
    this.drawLayout = device.createBindGroupLayout({
      label: 'objects',
      entries: [
        { binding: 0, visibility: V, buffer: { type: 'read-only-storage' } }, // instances
        { binding: 1, visibility: V, buffer: { type: 'read-only-storage' } }, // visible lists
        { binding: 2, visibility: V, buffer: { type: 'uniform', hasDynamicOffset: true } }, // list start
        { binding: 3, visibility: V, buffer: { type: 'read-only-storage' } }, // models
        { binding: 4, visibility: V, buffer: { type: 'read-only-storage' } }, // all models' vertices
        { binding: 5, visibility: V, buffer: { type: 'read-only-storage' } }, // all models' indices
      ],
    });
    const F = GPUShaderStage.FRAGMENT;
    this.textureLayout = device.createBindGroupLayout({
      label: 'object textures',
      entries: [
        { binding: 0, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 1, visibility: F, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 2, visibility: F, sampler: { type: 'filtering' } },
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
    this.clampSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
    this.textureGroup = null;
    this.impostorGroup = null;

    const layout = device.createPipelineLayout({ bindGroupLayouts: [frame.layout, this.drawLayout, this.textureLayout] });
    const depthStencil = { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: /** @type {GPUCompareFunction} */ ('greater') };
    const module = createShaderModule(device, 'object.wgsl');
    this.pipelines = SHADINGS.map((name, i) =>
      device.createRenderPipeline({
        label: `objects ${name}`,
        layout,
        vertex: { module, entryPoint: 'vs', constants: { SHADING: i } }, // no vertex buffer: object.wgsl reads the shared buffers
        fragment: { module, entryPoint: 'fs', constants: { SHADING: i }, targets: [{ format: colorFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
        depthStencil,
      }),
    );
    const impostorModule = createShaderModule(device, 'impostor.wgsl');
    this.pipelines.push(
      device.createRenderPipeline({
        label: 'objects impostor',
        layout,
        vertex: { module: impostorModule, entryPoint: 'vs' },
        fragment: { module: impostorModule, entryPoint: 'fs', targets: [{ format: colorFormat }] },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil,
      }),
    );
    // debug boxes (line lists, 24 vertices = 12 edges per box, drawn without depth test)
    const boxModule = createShaderModule(device, 'debugBoxes.wgsl');
    const S = GPUShaderStage.VERTEX;
    this.boxLayout = device.createBindGroupLayout({
      label: 'debug boxes',
      entries: [0, 1, 2, 3].map((binding) => ({ binding, visibility: S, buffer: { type: 'read-only-storage' } })),
    });
    const boxPipeline = (entryPoint) =>
      device.createRenderPipeline({
        label: `debug ${entryPoint}`,
        layout: device.createPipelineLayout({ bindGroupLayouts: [frame.layout, this.boxLayout] }),
        vertex: { module: boxModule, entryPoint },
        fragment: { module: boxModule, entryPoint: 'fs', targets: [{ format: colorFormat }] },
        primitive: { topology: 'line-list' },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: false, depthCompare: 'always' },
      });
    this.nodeBoxPipeline = boxPipeline('vsNodes');
    this.objectBoxPipeline = boxPipeline('vsObjects');
    this.nodeBoxBuffer = device.createBuffer({ label: 'bvh debug boxes', size: MAX_DEBUG_NODES * 32, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });

    // the impostor quads: side quad from vertex_index 0..3, top quad from 4..7 (no vertex buffer, impostor.wgsl)
    this.quadIndex = device.createBuffer({ label: 'impostor quads', size: 24, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.quadIndex, 0, new Uint16Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]));
    this.readback = null;
    this.readbackBusy = false;
    this.lastStats = 0;
  }

  /** Bind group of a texture pair (albedo + normal arrays). */
  textureBindGroup(surface, sampler) {
    return this.device.createBindGroup({
      layout: this.textureLayout,
      entries: [
        { binding: 0, resource: surface.albedo.createView({ dimension: '2d-array' }) },
        { binding: 1, resource: surface.normal.createView({ dimension: '2d-array' }) },
        { binding: 2, resource: sampler },
      ],
    });
  }

  /**
   * The object textures (models/textures.json loaded like the terrain's: albedo + normal arrays).
   * @param {{ albedo: GPUTexture, normal: GPUTexture }} surface
   */
  setTextures(surface) {
    this.textureGroup = this.textureBindGroup(surface, this.sampler);
  }

  /** The impostor atlases, one layer per model (color + coverage, normal + depth). */
  setImpostors(surface) {
    this.impostorGroup = this.textureBindGroup(surface, this.clampSampler);
  }

  /**
   * Replace all objects.
   * @param {Float32Array} placed  8 floats per object: x, y, z, yaw, scale, model index, darkness (caves), 0
   * @param {ObjectModel[]} models
   */
  setObjects(placed, models) {
    this.destroy();
    const { device } = this;
    const n = placed.length / 8;
    this.count = n;
    this.models = models;
    if (!n || !models.length) return;

    // boxes for the BVH: the model box turned by any yaw fits in a circle of its largest xz extent
    const boxes = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) {
      const [x, y, z, , s, m] = placed.subarray(i * 8, i * 8 + 6);
      const b = models[m].bounds;
      const rxz = Math.hypot(Math.max(-b[0], b[3]), Math.max(-b[2], b[5])) * s;
      boxes.set([x - rxz, y + b[1] * s, z - rxz, x + rxz, y + b[4] * s, z + rxz], i * 6);
    }
    this.bvh = new Bvh(boxes);
    this.candidates = new Uint32Array(n);
    // the same boxes in BVH order (= instance order): the occlusion test and the debug view use them; min xyz, 0, max xyz, 0
    const slotBoxes = new Float32Array(n * 8);
    for (let k = 0; k < n; k++) {
      const b = this.bvh.order[k] * 6;
      slotBoxes.set([boxes[b], boxes[b + 1], boxes[b + 2], 0, boxes[b + 3], boxes[b + 4], boxes[b + 5], 0], k * 8);
    }

    // instances in BVH order (so a BVH slot = the instance index on the GPU)
    const data = new ArrayBuffer(n * 32);
    const f = new Float32Array(data);
    const u = new Uint32Array(data);
    const perModel = new Array(models.length).fill(0); // objects per model
    for (let k = 0; k < n; k++) {
      const src = this.bvh.order[k] * 8;
      f.set(placed.subarray(src, src + 5), k * 8);
      u[k * 8 + 5] = placed[src + 5];
      f[k * 8 + 6] = placed[src + 6]; // darkness (objects in caves)
      perModel[placed[src + 5]]++;
    }
    const storage = (bytes, label) => device.createBuffer({ label, size: Math.max(16, bytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.instances = storage(data.byteLength, 'object instances');
    device.queue.writeBuffer(this.instances, 0, data);

    // all meshes in one shared vertex + index buffer
    this.pool = buildMeshPool(device, models.map((m) => m.mesh));

    // models (64 bytes, objects.wgsl Model)
    const mdata = new ArrayBuffer(models.length * MODEL_FLOATS * 4);
    const mf = new Float32Array(mdata);
    const mu = new Uint32Array(mdata);
    // room in each shading variant's cluster list: every object of that variant with all its clusters
    const capacity = [0, 0, 0];
    models.forEach((m, i) => {
      const range = this.pool.ranges[i];
      writeModel(mf, mu, i, { ...m, range });
      capacity[Math.max(0, SHADINGS.indexOf(m.shading ?? 'opaque'))] += perModel[i] * range.clusterCount;
    });
    // lists in `visible`: 3 cluster lists (opaque, cutout, triplanar), then the impostor list (one per object)
    this.lists = [];
    let base = 0;
    for (const c of capacity) {
      this.lists.push(base);
      base += c;
    }
    this.impostorBase = base;
    this.impostorDraw = SHADINGS.length;
    this.lists.push(base);
    base += n;
    this.modelBuffer = storage(mdata.byteLength, 'object models');
    device.queue.writeBuffer(this.modelBuffer, 0, mdata);
    this.visible = storage(base * 4, 'visible clusters + impostors');
    this.candidateBuffer = storage(n * 4, 'object candidates');
    this.resultBuffer = storage(n * 4, 'object cull results');
    this.objectBoxBuffer = storage(slotBoxes.byteLength, 'object debug boxes');
    device.queue.writeBuffer(this.objectBoxBuffer, 0, slotBoxes);
    this.boxGroup = device.createBindGroup({
      layout: this.boxLayout,
      entries: [this.nodeBoxBuffer, this.objectBoxBuffer, this.candidateBuffer, this.resultBuffer].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });

    // indirect draw arguments, 5 u32 each (objectCull.wgsl): 3 mesh draws (192 vertices per cluster, cluster
    // count filled by the cull pass), the impostor draw (12 indices per object), then a statistics slot
    this.argsTemplate = new Uint32Array((SHADINGS.length + 2) * 5);
    this.draws = [];
    SHADINGS.forEach((_, s) => {
      this.argsTemplate[s * 5] = CLUSTER_TRIANGLES * 3;
      if (capacity[s]) this.draws.push({ k: s, pipeline: s });
    });
    if (models.some((m) => Number.isFinite(m.impostorFrom))) {
      this.draws.push({ k: this.impostorDraw, pipeline: IMPOSTOR });
      this.argsTemplate[this.impostorDraw * 5] = 12; // indices per object: 2 quads
    }
    this.args = device.createBuffer({
      label: 'object draw args',
      size: this.argsTemplate.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });

    // one 256-byte slot per list: its start in `visible` (picked with a dynamic offset per draw)
    const slots = new Uint32Array((this.lists.length * LIST_SLOT) / 4);
    this.lists.forEach((start, k) => (slots[(k * LIST_SLOT) / 4] = start));
    this.listInfo = device.createBuffer({ label: 'object lists', size: slots.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.listInfo, 0, slots);
    this.drawGroup = device.createBindGroup({
      layout: this.drawLayout,
      entries: [
        { binding: 0, resource: { buffer: this.instances } },
        { binding: 1, resource: { buffer: this.visible } },
        { binding: 2, resource: { buffer: this.listInfo, size: 16 } },
        { binding: 3, resource: { buffer: this.modelBuffer } },
        { binding: 4, resource: { buffer: this.pool.vertices } },
        { binding: 5, resource: { buffer: this.pool.indices } },
      ],
    });
    this.cullGroup = null; // needs the Hi-Z texture: made in cull()
    this.readback = device.createBuffer({ label: 'object stats readback', size: this.argsTemplate.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  }

  /**
   * CPU: BVH walk against the view frustum -> candidates for the GPU.
   * @param {Float32Array} planes
   * @param {number} planeCount
   */
  selectCandidates(planes, planeCount) {
    if (!this.bvh) return;
    const debug = this.settings.showBvh ? this.bvhDebug : null;
    this.candidateCount = this.bvh.queryFrustum(planes, planeCount, this.candidates, debug);
    this.device.queue.writeBuffer(this.candidateBuffer, 0, this.candidates, 0, this.candidateCount);
    if (debug) this.device.queue.writeBuffer(this.nodeBoxBuffer, 0, debug.boxes, 0, debug.count * 8);
  }

  /**
   * GPU: occlusion + detail level -> draw lists. Runs after the Hi-Z pyramid was built.
   * @param {GPUCommandEncoder} encoder
   * @param {import('./hiz.js').HiZ} hiz
   * @param {number} width
   * @param {number} height
   */
  cull(encoder, hiz, width, height) {
    if (!this.count || !this.bvh) return;
    const { device } = this;
    device.queue.writeBuffer(this.args, 0, this.argsTemplate); // instance counts back to 0
    const p = new ArrayBuffer(64);
    new Float32Array(p, 48, 1)[0] = this.settings.maxDistance;
    new Uint32Array(p, 0, 3).set([this.candidateCount, hiz.mipCount, this.settings.occlusion ? 1 : 0]);
    new Float32Array(p, 12, 3).set([this.settings.lodScale, width, height]);
    new Uint32Array(p, 24, 2).set([this.impostorBase, this.impostorDraw]);
    new Uint32Array(p, 32, 3).set(this.lists.slice(0, 3)); // where each shading variant's cluster list starts
    device.queue.writeBuffer(this.cullParams, 0, p);
    if (!this.cullGroup || this.cullGroupHiz !== hiz.texture) {
      this.cullGroupHiz = hiz.texture;
      this.cullGroup = device.createBindGroup({
        layout: this.cullPipeline.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: { buffer: this.instances } },
          { binding: 1, resource: { buffer: this.modelBuffer } },
          { binding: 2, resource: { buffer: this.candidateBuffer } },
          { binding: 3, resource: { buffer: this.visible } },
          { binding: 4, resource: { buffer: this.args } },
          { binding: 5, resource: hiz.view },
          { binding: 6, resource: { buffer: this.cullParams } },
          { binding: 7, resource: { buffer: this.resultBuffer } },
          { binding: 8, resource: { buffer: this.objectBoxBuffer } }, // the BVH's per-object boxes, for the occlusion test
        ],
      });
    }
    if (this.candidateCount) {
      const pass = encoder.beginComputePass({ label: 'object cull', timestampWrites: this.timer?.writes('Object culling') });
      pass.setPipeline(this.cullPipeline);
      pass.setBindGroup(0, this.frameGroup);
      pass.setBindGroup(1, this.cullGroup);
      const groups = Math.ceil(this.candidateCount / 64);
      pass.dispatchWorkgroups(Math.min(groups, 65535), Math.ceil(groups / 65535));
      pass.end();
    }
    // debug overlay: copy the counts back a few times per second
    const now = performance.now();
    if (!this.readbackBusy && now - this.lastStats > 300) {
      this.lastStats = now;
      this.readbackBusy = true;
      this.pendingReadback = true;
      encoder.copyBufferToBuffer(this.args, 0, /** @type {GPUBuffer} */ (this.readback), 0, this.argsTemplate.byteLength);
    }
  }

  /** After the frame was submitted: read the counts copied in cull() (debug only, never waited on). */
  afterSubmit() {
    if (!this.pendingReadback || !this.readback) return;
    this.pendingReadback = false;
    const rb = this.readback;
    const candidates = this.candidateCount;
    rb.mapAsync(GPUMapMode.READ).then(
      () => {
        const a = new Uint32Array(rb.getMappedRange().slice(0));
        rb.unmap();
        const meshes = a[STATS_DRAW * 5];
        const impostors = a[IMPOSTOR * 5 + 1];
        const clusters = a[1] + a[6] + a[11];
        const perLevel = [meshes, impostors]; // objects drawn as meshes, as impostors
        this.stats = { candidates, visible: meshes + impostors, perLevel, clusters, drawn: 0 };
        this.readbackBusy = false;
      },
      () => (this.readbackBusy = false), // buffer destroyed meanwhile
    );
  }

  /** @param {GPURenderPassEncoder} pass */
  draw(pass) {
    if (!this.count || !this.draws || !this.textureGroup) return 0;
    let calls = 0;
    for (let s = 0; s <= IMPOSTOR; s++) {
      if (s === IMPOSTOR && !this.impostorGroup) break;
      let set = false;
      for (const d of this.draws) {
        if (d.pipeline !== s) continue;
        if (!set) {
          pass.setPipeline(this.pipelines[s]);
          pass.setBindGroup(2, s === IMPOSTOR ? this.impostorGroup : this.textureGroup);
          set = true;
        }
        pass.setBindGroup(1, this.drawGroup, [d.k * LIST_SLOT]);
        if (s === IMPOSTOR) {
          pass.setIndexBuffer(this.quadIndex, 'uint16');
          pass.drawIndexedIndirect(this.args, d.k * 20);
        } else pass.drawIndirect(this.args, d.k * 20); // 192 vertices x clusters, no vertex or index buffer
        calls++;
      }
    }
    return calls;
  }

  /**
   * Debug: BVH node boxes (green = fully inside the view, yellow = leaf on the view's edge, red = rejected)
   * and the boxes of this frame's candidates (white = full mesh, blue = impostor, red = hidden by Hi-Z).
   * @param {GPURenderPassEncoder} pass
   */
  drawDebug(pass) {
    if (!this.count || !this.boxGroup) return 0;
    let calls = 0;
    pass.setBindGroup(1, this.boxGroup);
    if (this.settings.showBvh && this.bvhDebug.count) {
      pass.setPipeline(this.nodeBoxPipeline);
      pass.draw(24, this.bvhDebug.count);
      calls++;
    }
    if (this.settings.showObjectBoxes && this.candidateCount) {
      pass.setPipeline(this.objectBoxPipeline);
      pass.draw(24, this.candidateCount);
      calls++;
    }
    return calls;
  }

  destroy() {
    for (const b of [this.instances, this.modelBuffer, this.visible, this.candidateBuffer, this.args, this.listInfo, this.readback, this.resultBuffer, this.objectBoxBuffer, this.pool?.vertices, this.pool?.indices]) b?.destroy();
    this.boxGroup = null;
    this.pool = null;
    this.draws = null;
    this.bvh = null;
    this.count = 0;
    this.candidateCount = 0;
    this.readback = null;
    this.readbackBusy = false;
  }
}
