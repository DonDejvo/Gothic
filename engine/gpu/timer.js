// GPU time of each render / compute pass, with timestamp queries (device feature 'timestamp-query').
//
// Per frame: every pass asks `writes(name)` for its `timestampWrites` (the GPU writes a timestamp when the
// pass begins and one when it ends, into slots of a query set). Before the command buffer is finished,
// `resolve(encoder)` copies the timestamps into a buffer the CPU can read; after submit, `collect()` maps it
// and reports { name: milliseconds } (passes with the same name, e.g. the Hi-Z levels, are added up) and
// `total` = first pass begin -> last pass end. Results arrive one or more frames later; the CPU never waits.
// A few readback buffers rotate: when all are still in flight, that frame is simply not measured.
//
// Chrome rounds timestamps to 100 microseconds unless "WebGPU Developer Features" is enabled in chrome://flags.

const MAX_PASSES = 48; // (profiling: every part of the frame is its own pass, + one per Hi-Z level)
const READBACKS = 4;

export class GpuTimer {
  /** @param {GPUDevice} device */
  constructor(device) {
    this.device = device;
    this.supported = device.features.has('timestamp-query');
    /** true = measure (the profiler is recording) */
    this.enabled = false;
    /** @type {(sample: { passes: Record<string, number>, total: number }) => void} */
    this.onSample = () => {};
    if (!this.supported) return;
    this.querySet = device.createQuerySet({ type: 'timestamp', count: MAX_PASSES * 2 });
    this.resolveBuffer = device.createBuffer({ label: 'gpu timer resolve', size: MAX_PASSES * 2 * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    /** @type {GPUBuffer[]} free readback buffers */
    this.free = [];
    for (let i = 0; i < READBACKS; i++) {
      this.free.push(device.createBuffer({ label: 'gpu timer readback', size: MAX_PASSES * 2 * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }));
    }
    /** names of this frame's passes, in order */
    this.names = [];
    /** @type {{ buffer: GPUBuffer, names: string[], split: boolean } | null} */
    this.pending = null;
  }

  /**
   * Call at the start of a frame.
   * @param {boolean} [split]  this frame's parts are separate passes (profiling): passed on with its sample
   */
  begin(split = false) {
    this.split = split;
    this.names.length = 0;
    this.active = this.enabled && this.supported && this.free.length > 0;
  }

  /**
   * timestampWrites for the next pass (or undefined when not measuring this frame).
   * @param {string} name
   * @returns {GPURenderPassTimestampWrites | undefined}
   */
  writes(name) {
    if (!this.active || this.names.length >= MAX_PASSES) return undefined;
    const i = this.names.length;
    this.names.push(name);
    return { querySet: /** @type {GPUQuerySet} */ (this.querySet), beginningOfPassWriteIndex: i * 2, endOfPassWriteIndex: i * 2 + 1 };
  }

  /** Before encoder.finish(): copy this frame's timestamps toward the CPU. */
  resolve(encoder) {
    if (!this.active || !this.names.length) return;
    const buffer = /** @type {GPUBuffer} */ (this.free.pop());
    const count = this.names.length * 2;
    encoder.resolveQuerySet(/** @type {GPUQuerySet} */ (this.querySet), 0, count, /** @type {GPUBuffer} */ (this.resolveBuffer), 0);
    encoder.copyBufferToBuffer(/** @type {GPUBuffer} */ (this.resolveBuffer), 0, buffer, 0, count * 8);
    this.pending = { buffer, names: [...this.names], split: this.split };
  }

  /** After submit: read the timestamps when the GPU is done (never waited on). */
  collect() {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    p.buffer.mapAsync(GPUMapMode.READ).then(
      () => {
        const t = new BigInt64Array(p.buffer.getMappedRange().slice(0, p.names.length * 16));
        p.buffer.unmap();
        this.free.push(p.buffer);
        /** @type {Record<string, number>} */
        const passes = {};
        let first = t[0];
        let last = t[1];
        let valid = true;
        p.names.forEach((name, i) => {
          const a = t[i * 2];
          const b = t[i * 2 + 1];
          if (b < a || a === 0n) valid = false; // some drivers report garbage now and then
          if (a < first) first = a;
          if (b > last) last = b;
          passes[name] = (passes[name] ?? 0) + Number(b - a) / 1e6;
        });
        if (valid) this.onSample({ passes, total: Number(last - first) / 1e6, split: p.split });
      },
      () => {}, // device lost / destroyed meanwhile
    );
  }

  destroy() {
    this.querySet?.destroy();
    this.resolveBuffer?.destroy();
    for (const b of this.free ?? []) b.destroy();
  }
}
