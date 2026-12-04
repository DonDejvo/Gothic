// Records per-frame times while the game keeps running: CPU (measured with performance.now() around parts of
// the frame code) and GPU (timestamp queries per pass, engine/gpu/timer.js). Start -> play normally -> Stop
// -> summaries (engine/debug/stats.js) + the raw series for the charts.

import { summarize } from './stats.js';

/** CPU parts, in the order the charts show them */
export const CPU_PARTS = ['Frame interval', 'Frame (CPU total)', 'Physics + camera', 'Terrain LOD', 'Render (CPU)'];

export class Profiler {
  /** @param {import('../gpu/timer.js').GpuTimer} timer */
  constructor(timer) {
    this.timer = timer;
    this.recording = false;
    this.reset();
  }

  reset() {
    /** @type {Record<string, number[]>} ms per frame */
    this.cpu = Object.fromEntries(CPU_PARTS.map((k) => [k, []]));
    /** @type {Record<string, number[]>} ms per frame, by pass name; 'GPU total' = first pass begin -> last pass end */
    this.gpu = {};
    this.startedAt = 0;
    this.seconds = 0;
  }

  start() {
    this.reset();
    this.recording = true;
    this.startedAt = performance.now();
  }

  /** One frame's GPU times (from the GpuTimer, which the game keeps on while recording). */
  addGpu({ passes, total, split }) {
    // only frames drawn with every part in its own pass (the first frames after Start arrive late, still merged)
    if (!this.recording || !split) return;
    for (const [name, ms] of Object.entries(passes)) (this.gpu[name] ??= []).push(ms);
    (this.gpu['GPU total'] ??= []).push(total);
  }

  /** @returns {ProfileResult} */
  stop() {
    this.recording = false;
    this.seconds = (performance.now() - this.startedAt) / 1000;
    const summaries = (series) => Object.fromEntries(Object.entries(series).filter(([, v]) => v.length).map(([k, v]) => [k, summarize(v)]));
    // GPU total first, then the passes in the order they run
    const gpu = this.gpu['GPU total'] ? { 'GPU total': this.gpu['GPU total'], ...this.gpu } : this.gpu;
    return {
      seconds: this.seconds,
      frames: this.cpu['Frame (CPU total)'].length,
      cpu: { series: this.cpu, summary: summaries(this.cpu) },
      gpu: { series: gpu, summary: summaries(gpu) },
      gpuSupported: this.timer.supported,
    };
  }

  /**
   * One frame's CPU times (ms).
   * @param {Record<string, number>} times  keys from CPU_PARTS
   */
  record(times) {
    if (!this.recording) return;
    for (const k of CPU_PARTS) if (times[k] !== undefined) this.cpu[k].push(times[k]);
  }
}

/**
 * @typedef {object} ProfileResult
 * @property {number} seconds
 * @property {number} frames
 * @property {{ series: Record<string, number[]>, summary: Record<string, import('./stats.js').Summary> }} cpu
 * @property {{ series: Record<string, number[]>, summary: Record<string, import('./stats.js').Summary> }} gpu
 * @property {boolean} gpuSupported
 */
