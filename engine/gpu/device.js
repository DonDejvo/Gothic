import { trackResources } from './tracker.js';
import { COMPRESSION_FEATURES } from './ktx2.js';

export class GpuUnsupportedError extends Error {}

/**
 * Optional features we use when the device has them (timestamp-query: GPU pass times in the profiler;
 * texture-compression-*: the compressed texture formats .ktx2 files are turned into, engine/gpu/ktx2.js).
 */
const OPTIONAL_FEATURES = /** @type {GPUFeatureName[]} */ (['indirect-first-instance', 'timestamp-query', ...COMPRESSION_FEATURES]);

/**
 * Get a WebGPU device (one per page: the engine's tools and the game share it). Every texture and buffer
 * it creates is listed by engine/gpu/tracker.js (debug tool).
 * @returns {Promise<{ adapter: GPUAdapter, device: GPUDevice, format: GPUTextureFormat, features: Set<string> }>}
 */
export async function createDevice() {
  if (!navigator.gpu) throw new GpuUnsupportedError('This browser does not support WebGPU.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new GpuUnsupportedError('WebGPU is available but no GPU adapter was found.');

  const features = OPTIONAL_FEATURES.filter((f) => adapter.features.has(f));
  const device = await adapter.requestDevice({ requiredFeatures: features });
  trackResources(device);

  device.lost.then((info) => console.error(`GPU device lost (${info.reason}): ${info.message}`));
  device.addEventListener('uncapturederror', (e) => console.error('WebGPU error:', /** @type {GPUUncapturedErrorEvent} */ (e).error.message));

  return { adapter, device, format: navigator.gpu.getPreferredCanvasFormat(), features: new Set(features) };
}

/**
 * Draw into this canvas with the device.
 * @param {GPUDevice} device
 * @param {HTMLCanvasElement} canvas
 */
export function configureCanvas(device, canvas) {
  const context = canvas.getContext('webgpu');
  if (!context) throw new GpuUnsupportedError('Could not create a WebGPU canvas context.');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });
  return context;
}

/**
 * Device + a configured canvas (pages with one canvas, like the standalone game).
 * @param {HTMLCanvasElement} canvas
 */
export async function initGpu(canvas) {
  const gpu = await createDevice();
  return { ...gpu, context: configureCanvas(gpu.device, canvas) };
}
