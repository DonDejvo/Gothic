export class GpuUnsupportedError extends Error {}

/** Optional features we use when the device has them. */
const OPTIONAL_FEATURES = /** @type {GPUFeatureName[]} */ (['indirect-first-instance']);

/**
 * Get a WebGPU device and configure the canvas.
 * @param {HTMLCanvasElement} canvas
 */
export async function initGpu(canvas) {
  if (!navigator.gpu) throw new GpuUnsupportedError('This browser does not support WebGPU.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new GpuUnsupportedError('WebGPU is available but no GPU adapter was found.');

  const features = OPTIONAL_FEATURES.filter((f) => adapter.features.has(f));
  const device = await adapter.requestDevice({ requiredFeatures: features });

  device.lost.then((info) => console.error(`GPU device lost (${info.reason}): ${info.message}`));
  device.addEventListener('uncapturederror', (e) => console.error('WebGPU error:', /** @type {GPUUncapturedErrorEvent} */ (e).error.message));

  const context = canvas.getContext('webgpu');
  if (!context) throw new GpuUnsupportedError('Could not create a WebGPU canvas context.');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  return { adapter, device, context, format, features: new Set(features) };
}
