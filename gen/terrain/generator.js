// Runs gen/terrain/shaders/terrain.wgsl and reads the result back.

import shader from './shaders/terrain.wgsl?raw';

const ROWS_PER_BAND = 256; // a single long GPU job can be killed by the OS (Windows: ~2 s), so split it

/** Buffers for bindings 0, 1, 2, 3, 5, 7, 8 (see terrain.wgsl; 4 and 6 were the old mask inputs). */
const BINDING_SLOTS = [0, 1, 2, 3, 5, 7, 8];
const bindings = (buffers) => buffers.map((b, i) => ({ binding: BINDING_SLOTS[i], resource: { buffer: b } }));

export class TerrainGenerator {
  /** @param {GPUDevice} device */
  constructor(device) {
    this.device = device;
    const module = device.createShaderModule({ label: 'terrain generator', code: shader });
    module.getCompilationInfo().then((info) => {
      for (const m of info.messages) console[m.type === 'error' ? 'error' : 'warn'](`terrain.wgsl ${m.lineNum}:${m.linePos} ${m.message}`);
    });
    const storage = (type) => ({ visibility: GPUShaderStage.COMPUTE, buffer: { type } });
    // one explicit layout shared by all three passes (each pass uses only some of the bindings)
    this.layout = device.createBindGroupLayout({
      label: 'terrain generator',
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, ...storage('read-only-storage') },
        { binding: 2, ...storage('storage') },
        { binding: 3, ...storage('storage') },
        { binding: 5, ...storage('storage') },
        { binding: 7, ...storage('read-only-storage') },
        { binding: 8, ...storage('storage') },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.layout] });
    const make = (entryPoint) => device.createComputePipeline({ label: entryPoint, layout: pipelineLayout, compute: { module, entryPoint } });
    this.basePipeline = make('basePass');
    this.finalPipeline = make('finalPass');
    this.splatPipeline = make('splatPass');
    this.regionPipeline = make('regionPass');
  }

  /** The 80-byte Params uniform (see terrain.wgsl). */
  paramData(prep, { size = 2049, rowOffset = 0, pointCount = 0 } = {}) {
    const d = new ArrayBuffer(80);
    const u = new Uint32Array(d);
    const f = new Float32Array(d);
    u.set([
      size, (size - 1) / 2 + 1, prep.seed >>> 0, 0,
      prep.areaOffset, prep.areaCount, prep.lineOffset, prep.lineCount,
      prep.typeOffset, prep.typeCount, 0, 0,
      prep.holeOffset, prep.holeCount, prep.slopeTexture, prep.textureCount,
    ]);
    f[16] = prep.slopeFrom;
    f[17] = prep.slopeTo;
    u[18] = rowOffset;
    u[19] = pointCount;
    return d;
  }

  /**
   * Terrain textures for cave vertices: what the AREAS are at each (x, z), with every terrain type's
   * `underground` textures, lines ignored. See regionPass in terrain.wgsl.
   * @param {ReturnType<typeof import('./prepare.js').prepareTerrain>} prep
   * @param {Float32Array} xz  2 floats per point
   * @returns {Promise<Uint32Array>} per point: bytes texture A, texture B, weight of B (0..255), 0
   */
  async regionsAt(prep, xz) {
    const { device } = this;
    const count = xz.length / 2;
    if (!count) return new Uint32Array(0);
    const S = GPUBufferUsage.STORAGE;
    const buf = (bytes, usage) => device.createBuffer({ label: 'terrain generator', size: Math.max(16, bytes), usage });
    const params = buf(80, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    device.queue.writeBuffer(params, 0, this.paramData(prep, { pointCount: count }));
    const scene = buf(prep.scene.byteLength, S | GPUBufferUsage.COPY_DST);
    device.queue.writeBuffer(scene, 0, prep.scene);
    const points = buf(xz.byteLength, S | GPUBufferUsage.COPY_DST);
    device.queue.writeBuffer(points, 0, xz);
    const out = buf(count * 4, S | GPUBufferUsage.COPY_SRC);
    const dummies = [S, S, S].map((u) => buf(16, u));
    const [base, heights, splat] = dummies;
    const bindGroup = device.createBindGroup({
      layout: this.layout,
      entries: bindings([params, scene, base, heights, splat, points, out]),
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(this.regionPipeline);
    pass.setBindGroup(0, bindGroup);
    const groups = Math.ceil(count / 64);
    // at most 65535 workgroups per dimension: spill into y for huge point lists
    pass.dispatchWorkgroups(Math.min(groups, 65535), Math.ceil(groups / 65535));
    pass.end();
    device.queue.submit([encoder.finish()]);
    const result = new Uint32Array(await this.readBuffer(out, count * 4));
    for (const b of [params, scene, points, out, ...dummies]) b.destroy();
    return result;
  }

  /**
   * @param {ReturnType<typeof import('./prepare.js').prepareTerrain>} prep
   * @param {{ size?: number }} [options]
   * @returns {Promise<{ heights: Float32Array, splat: Uint32Array, size: number, splatSize: number, ms: number }>}
   */
  async generate(prep, { size = 2049 } = {}) {
    const t0 = performance.now();
    const { device } = this;
    const splatSize = (size - 1) / 2 + 1;

    const S = GPUBufferUsage.STORAGE;
    const buf = (size, usage, label) => device.createBuffer({ label, size: Math.max(16, size), usage });
    const scene = buf(prep.scene.byteLength, S | GPUBufferUsage.COPY_DST, 'scene');
    device.queue.writeBuffer(scene, 0, prep.scene);
    const base = buf(size * size * 16, S, 'base');
    const heights = buf(size * size * 4, S | GPUBufferUsage.COPY_SRC, 'heights');
    const splat = buf(splatSize * splatSize * 4, S | GPUBufferUsage.COPY_SRC, 'splat');
    const params = buf(80, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'params');

    const points = buf(16, S); // only used by regionPass
    const regions = buf(16, S);
    const bindGroup = device.createBindGroup({
      layout: this.layout,
      entries: bindings([params, scene, base, heights, splat, points, regions]),
    });

    const writeParams = (rowOffset) => device.queue.writeBuffer(params, 0, this.paramData(prep, { size, rowOffset }));

    // Each band: new params (row offset), then one dispatch, submitted on its own.
    // The queue runs everything in order, so each pass sees the previous pass's complete output.
    const runPass = async (pipeline, n) => {
      for (let row = 0; row < n; row += ROWS_PER_BAND) {
        writeParams(row);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(Math.ceil(n / 8), Math.ceil(Math.min(ROWS_PER_BAND, n - row) / 8));
        pass.end();
        device.queue.submit([encoder.finish()]);
        await device.queue.onSubmittedWorkDone(); // one band at a time keeps each GPU job short
      }
    };
    await runPass(this.basePipeline, size);
    await runPass(this.finalPipeline, size);
    await runPass(this.splatPipeline, splatSize);

    const [h, s] = await Promise.all([this.readBuffer(heights, size * size * 4), this.readBuffer(splat, splatSize * splatSize * 4)]);
    for (const b of [scene, base, heights, splat, params, points, regions]) b.destroy();
    return { heights: new Float32Array(h), splat: new Uint32Array(s), size, splatSize, ms: performance.now() - t0 };
  }

  async readBuffer(src, bytes) {
    const dst = this.device.createBuffer({ label: 'terrain generator readback', size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(src, 0, dst, 0, bytes);
    this.device.queue.submit([encoder.finish()]);
    await dst.mapAsync(GPUMapMode.READ);
    const copy = dst.getMappedRange().slice(0);
    dst.unmap();
    dst.destroy();
    return copy;
  }
}
