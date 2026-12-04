// Caves: one mesh for all caves (world/caves.mesh), drawn in clusters of 64 triangles with two-phase occlusion
// culling (engine/shaders/caveCull.wgsl):
//   1. drawPrev(): with the terrain, the clusters that were visible last frame (indirect draw, list from last frame)
//   2. the renderer builds the Hi-Z pyramid from that depth
//   3. cull(): every cluster against the view, the render distance and the Hi-Z pyramid -> next frame's list, and
//      the "late" list = visible now but not drawn in step 1
//   4. drawLate(): the late list
// So a cave's own walls hide everything behind them (other caves, objects outside) once you are inside it.
// No detail levels: caves are always the full mesh. Shader: engine/shaders/cave.wgsl (bind group 1 = the terrain's,
// so the cave rim can follow the terrain as drawn and look like it).

import { createShaderModule } from '../gpu/shaders.js';
import { DEPTH_FORMAT } from './terrainPass.js';

const CLUSTER_TRIANGLES = 64;
const HOLE_TILE = 32;
const LATE = 2; // list / args slot of the late list

export class CavePass {
  /**
   * @param {GPUDevice} device
   * @param {GPUTextureFormat} colorFormat
   * @param {import('./frame.js').FrameUniforms} frame
   * @param {GPUBindGroupLayout} terrainLayout  bind group 1 (the terrain's textures, heights, hole mask)
   */
  constructor(device, colorFormat, frame, terrainLayout) {
    this.device = device;
    this.clusterCount = 0;
    /** debug: clusters visible (last readback), of which drawn late */
    this.stats = { visible: 0, late: 0 };
    this.settings = { occlusion: true, maxDistance: 1e9 };
    /** cave boxes (min xyz, max xyz) */
    this.bounds = /** @type {number[][]} */ ([]);

    const cullModule = createShaderModule(device, 'caveCull.wgsl');
    this.cullPipeline = device.createComputePipeline({ label: 'cave cull', layout: 'auto', compute: { module: cullModule, entryPoint: 'cull' } });
    this.frameGroup = device.createBindGroup({ layout: this.cullPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: frame.buffer } }] });
    this.params = device.createBuffer({ label: 'cave cull params', size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    const V = GPUShaderStage.VERTEX;
    this.drawLayout = device.createBindGroupLayout({
      label: 'caves',
      entries: [
        { binding: 0, visibility: V, buffer: { type: 'read-only-storage' } }, // vertices
        { binding: 1, visibility: V, buffer: { type: 'read-only-storage' } }, // indices
        { binding: 2, visibility: V, buffer: { type: 'read-only-storage' } }, // visible cluster list
        { binding: 3, visibility: V, buffer: { type: 'read-only-storage' } }, // terrain square per hole tile
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }, // slope rule
      ],
    });
    const module = createShaderModule(device, 'cave.wgsl');
    this.pipeline = device.createRenderPipeline({
      label: 'caves',
      layout: device.createPipelineLayout({ bindGroupLayouts: [frame.layout, terrainLayout, this.drawLayout] }),
      vertex: { module, entryPoint: 'vs' }, // no vertex buffer: cave.wgsl reads the shared buffers
      fragment: { module, entryPoint: 'fs', targets: [{ format: colorFormat }] },
      // triangles face the air: from inside the cave and from outside through an opening you see their front
      primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'greater' },
    });
    this.readList = 0; // the list drawn in phase 1 this frame (written by last frame's cull)
    this.readbackBusy = false;
    this.lastStats = 0;
  }

  /**
   * @param {{ mesh: import('../io/mesh.js').MeshData, caves: { bounds: number[] }[], layers: { slope: number, slopeFrom: number, slopeTo: number } }} data
   * @param {number[][]} holeTiles  [i, j] per hole tile, in the terrain's atlas order
   */
  setCaves(data, holeTiles) {
    this.destroy();
    const { device } = this;
    const { mesh } = data;
    if (mesh.vertexStride !== 24) throw new Error(`cave meshes need 24-byte vertices, got ${mesh.vertexStride}`);
    const per = CLUSTER_TRIANGLES * 3;
    const n = Math.floor(mesh.indices.length / per);
    this.clusterCount = n;
    this.bounds = data.caves.map((c) => c.bounds);
    if (!n) return;
    const storage = (bytes, label, extra = 0) => device.createBuffer({ label, size: Math.max(16, bytes), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | extra });
    const upload = (arr, label) => {
      const b = storage(arr.byteLength, label, GPUBufferUsage.COPY_SRC); // (COPY_SRC: the Buffer Viewer can read it)
      device.queue.writeBuffer(b, 0, arr);
      return b;
    };
    // vertex data is 24-byte aligned: copy into a word-aligned buffer
    const words = new Uint32Array(mesh.vertexData.byteLength / 4);
    new Uint8Array(words.buffer).set(mesh.vertexData);
    this.vertices = upload(words, 'cave vertices');
    this.indices = upload(Uint32Array.from(mesh.indices), 'cave indices');

    // a box per cluster
    const f = new Float32Array(words.buffer);
    const boxes = new Float32Array(n * 8);
    for (let c = 0; c < n; c++) {
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (let k = 0; k < per; k++) {
        const v = mesh.indices[c * per + k] * 6;
        for (let a = 0; a < 3; a++) {
          lo[a] = Math.min(lo[a], f[v + a]);
          hi[a] = Math.max(hi[a], f[v + a]);
        }
      }
      // rim vertices move to the drawn terrain (up to a meter or so on coarse squares)
      boxes.set([lo[0], lo[1] - 1, lo[2], 0, hi[0], hi[1] + 1, hi[2], 0], c * 8);
    }
    this.boxes = upload(boxes, 'cave cluster boxes');
    this.flags = storage(n * 4, 'cave cluster visible last frame', GPUBufferUsage.COPY_SRC);
    this.capacity = Math.ceil(n / 64) * 64; // lists start at multiples of 256 bytes (storage binding offsets)
    this.lists = storage(this.capacity * 3 * 4, 'cave cluster lists (2 frames + late)', GPUBufferUsage.COPY_SRC);
    // 3 x drawIndirect (vertex count 192, instance count, first vertex, first instance)
    this.argsInit = new Uint32Array([per, 0, 0, 0, per, 0, 0, 0, per, 0, 0, 0]);
    this.args = storage(48, 'cave draw args', GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC);
    device.queue.writeBuffer(this.args, 0, this.argsInit);
    this.readback = device.createBuffer({ label: 'cave stats readback', size: 48, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });

    this.holeTiles = holeTiles;
    this.tileData = new Float32Array(Math.max(1, holeTiles.length) * 4);
    this.tileSquares = storage(this.tileData.byteLength, 'terrain square per cave hole tile');
    const info = new ArrayBuffer(16);
    new Float32Array(info, 0, 2).set([data.layers.slopeFrom, data.layers.slopeTo]);
    new Uint32Array(info, 8, 1)[0] = data.layers.slope;
    this.info = device.createBuffer({ label: 'cave info', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.info, 0, info);

    this.drawGroups = [0, 1, 2].map((k) =>
      device.createBindGroup({
        layout: this.drawLayout,
        entries: [
          { binding: 0, resource: { buffer: this.vertices } },
          { binding: 1, resource: { buffer: this.indices } },
          { binding: 2, resource: { buffer: this.lists, offset: k * this.capacity * 4, size: this.capacity * 4 } },
          { binding: 3, resource: { buffer: this.tileSquares } },
          { binding: 4, resource: { buffer: this.info } },
        ],
      }),
    );
    this.cullGroup = null; // needs the Hi-Z texture: made in cull()
    this.readList = 0;
  }

  /**
   * The terrain squares drawn this frame: for each hole tile, the square covering it (the cave rim follows it).
   * @param {Float32Array} squares  4 floats per square (corner x, z, size, packed info), as the terrain draws them
   * @param {number} count
   */
  setTerrainSquares(squares, count) {
    if (!this.clusterCount || !this.holeTiles?.length) return;
    const d = this.tileData;
    d.fill(0);
    this.holeTiles.forEach(([i, j], k) => {
      const x = i * HOLE_TILE + HOLE_TILE / 2;
      const z = j * HOLE_TILE + HOLE_TILE / 2;
      for (let s = 0; s < count; s++) {
        const o = s * 4;
        if (x >= squares[o] && z >= squares[o + 1] && x < squares[o] + squares[o + 2] && z < squares[o + 1] + squares[o + 2]) {
          d.set(squares.subarray(o, o + 4), k * 4);
          break;
        }
      }
    });
    this.device.queue.writeBuffer(this.tileSquares, 0, d);
  }

  /**
   * Phase 1: the clusters visible last frame.
   * @param {GPURenderPassEncoder} pass
   * @param {GPUBindGroup} terrainGroup
   */
  drawPrev(pass, terrainGroup) {
    return this.drawList(pass, terrainGroup, this.readList);
  }

  /**
   * Phase 2: the clusters that came into view this frame.
   * @param {GPURenderPassEncoder} pass
   * @param {GPUBindGroup} terrainGroup
   */
  drawLate(pass, terrainGroup) {
    if (this.frozen) return 0;
    return this.drawList(pass, terrainGroup, LATE);
  }

  drawList(pass, terrainGroup, k) {
    if (!this.clusterCount || !this.drawGroups) return 0;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(1, terrainGroup);
    pass.setBindGroup(2, this.drawGroups[k]);
    pass.drawIndirect(/** @type {GPUBuffer} */ (this.args), k * 16);
    return 1;
  }

  /**
   * Test every cluster; runs after the Hi-Z pyramid was built from phase 1's depth.
   * @param {GPUCommandEncoder} encoder
   * @param {import('./hiz.js').HiZ} hiz
   * @param {number} width
   * @param {number} height
   * @param {boolean} [frozen]  debug "freeze culling": keep drawing the lists as they are
   */
  cull(encoder, hiz, width, height, frozen = false) {
    this.frozen = frozen;
    if (!this.clusterCount || frozen) return;
    const { device } = this;
    const write = 1 - this.readList;
    // counts of the next frame's list and of the late list back to 0 (the list drawn in phase 1 stays)
    device.queue.writeBuffer(/** @type {GPUBuffer} */ (this.args), write * 16, this.argsInit, write * 4, 4);
    device.queue.writeBuffer(/** @type {GPUBuffer} */ (this.args), LATE * 16, this.argsInit, LATE * 4, 4);
    const p = new ArrayBuffer(32);
    new Uint32Array(p, 0, 4).set([this.clusterCount, hiz.mipCount, this.settings.occlusion ? 1 : 0, write]);
    new Float32Array(p, 16, 3).set([width, height, this.settings.maxDistance]);
    new Uint32Array(p, 28, 1)[0] = this.capacity;
    device.queue.writeBuffer(this.params, 0, p);
    if (!this.cullGroup || this.cullGroupHiz !== hiz.texture) {
      this.cullGroupHiz = hiz.texture;
      this.cullGroup = device.createBindGroup({
        layout: this.cullPipeline.getBindGroupLayout(1),
        entries: [
          { binding: 0, resource: { buffer: this.boxes } },
          { binding: 1, resource: { buffer: this.flags } },
          { binding: 2, resource: { buffer: this.lists } },
          { binding: 3, resource: { buffer: this.args } },
          { binding: 4, resource: hiz.view },
          { binding: 5, resource: { buffer: this.params } },
        ],
      });
    }
    const pass = encoder.beginComputePass({ label: 'cave cull', timestampWrites: this.timer?.writes('Cave culling') });
    pass.setPipeline(this.cullPipeline);
    pass.setBindGroup(0, this.frameGroup);
    pass.setBindGroup(1, this.cullGroup);
    const groups = Math.ceil(this.clusterCount / 64);
    pass.dispatchWorkgroups(Math.min(groups, 65535), Math.ceil(groups / 65535));
    pass.end();
    // next frame draws what was just found visible
    this.readList = write;
    // debug overlay: copy the counts back a few times per second
    const now = performance.now();
    if (!this.readbackBusy && now - this.lastStats > 300 && this.readback) {
      this.lastStats = now;
      this.readbackBusy = true;
      this.pendingReadback = write;
      encoder.copyBufferToBuffer(/** @type {GPUBuffer} */ (this.args), 0, this.readback, 0, 48);
    }
  }

  /** After the frame was submitted: read the counts copied in cull() (debug only, never waited on). */
  afterSubmit() {
    if (this.pendingReadback === undefined || this.pendingReadback === null || !this.readback) return;
    const k = this.pendingReadback;
    this.pendingReadback = null;
    const rb = this.readback;
    rb.mapAsync(GPUMapMode.READ).then(
      () => {
        const a = new Uint32Array(rb.getMappedRange().slice(0));
        rb.unmap();
        this.stats = { visible: a[k * 4 + 1], late: a[LATE * 4 + 1] };
        this.readbackBusy = false;
      },
      () => (this.readbackBusy = false), // buffer destroyed meanwhile
    );
  }

  destroy() {
    for (const b of [this.vertices, this.indices, this.boxes, this.flags, this.lists, this.args, this.readback, this.tileSquares, this.info]) b?.destroy();
    this.vertices = this.indices = this.boxes = this.flags = this.lists = this.args = this.readback = this.tileSquares = this.info = undefined;
    this.drawGroups = null;
    this.cullGroup = null;
    this.clusterCount = 0;
    this.readbackBusy = false;
  }
}
