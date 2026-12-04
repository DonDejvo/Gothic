import shader from './preview.wgsl?raw';

export const MODES = ['Lit', 'Albedo', 'Height', 'Normal', 'Roughness', 'AO'];

/** Draws one generated texture into the preview canvas. */
export class Preview {
  /**
   * @param {GPUDevice} device
   * @param {HTMLCanvasElement} canvas
   */
  constructor(device, canvas) {
    this.device = device;
    this.canvas = canvas;
    this.context = /** @type {GPUCanvasContext} */ (canvas.getContext('webgpu'));
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format: this.format, alphaMode: 'opaque' });

    const module = device.createShaderModule({ label: 'preview', code: shader });
    this.pipeline = device.createRenderPipeline({
      label: 'texture preview',
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: this.format }] },
    });
    this.uniforms = device.createBuffer({ label: 'texture lab preview params', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.sampler = device.createSampler({ addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear' });
    this.bindGroup = null;
    this.bound = null;
  }

  /** @param {import('@gen/materials/generators.js').GeneratedTexture | null} tex */
  show(tex) {
    if (!tex) {
      this.bindGroup = null;
      return;
    }
    if (this.bound?.a === tex.a && this.bound?.b === tex.b) return;
    this.bound = tex;
    this.bindGroup = this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniforms } },
        { binding: 1, resource: tex.a.createView() },
        { binding: 2, resource: tex.b.createView() },
        { binding: 3, resource: this.sampler },
      ],
    });
  }

  /** @param {{ mode: number, tiling: number, lightAngle: number, lightHeight: number }} view */
  render(view) {
    // largest square that fits the stage
    const stage = /** @type {HTMLElement} */ (this.canvas.parentElement);
    const css = Math.max(1, Math.floor(Math.min(stage.clientWidth, stage.clientHeight)));
    const px = Math.round(css * devicePixelRatio);
    if (this.canvas.width !== px) {
      this.canvas.width = this.canvas.height = px;
      this.canvas.style.width = this.canvas.style.height = `${css}px`;
    }
    const data = new ArrayBuffer(16);
    new Uint32Array(data, 0, 1)[0] = view.mode;
    new Float32Array(data, 4, 3).set([view.tiling, view.lightAngle, view.lightHeight]);
    this.device.queue.writeBuffer(this.uniforms, 0, data);

    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', clearValue: [0.08, 0.07, 0.06, 1], storeOp: 'store' }],
    });
    if (this.bindGroup) {
      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, this.bindGroup);
      pass.draw(3);
    }
    pass.end();
    this.device.queue.submit([encoder.finish()]);
  }
}
