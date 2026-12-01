// Per-frame uniform buffer (bind group 0 for every pipeline). Layout = engine/shaders/common/frame.wgsl.

const FLOATS = 16 + 11 * 4; // one mat4 + eleven vec4

export class FrameUniforms {
  /** @param {GPUDevice} device */
  constructor(device) {
    this.device = device;
    this.data = new Float32Array(FLOATS);
    this.buffer = device.createBuffer({
      label: 'frame uniforms',
      size: FLOATS * 4,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    // dynamic lights (see Lights in engine/shaders/common/lighting.wgsl): count + 8 lights of 2 vec4
    this.lightData = new Float32Array(4 + MAX_LIGHTS * 8);
    this.lightBuffer = device.createBuffer({
      label: 'dynamic lights',
      size: this.lightData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.lightBuffer, 0, this.lightData);
    this.layout = device.createBindGroupLayout({
      label: 'frame',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.bindGroup = device.createBindGroup({
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.buffer } },
        { binding: 1, resource: { buffer: this.lightBuffer } },
      ],
    });

    // Fixed afternoon light until the day/night cycle exists. Linear color values.
    this.sunDir = normalize([-0.45, 0.55, -0.35]);
    this.sunColor = [2.6, 2.4, 2.1];
    this.skyZenith = [0.18, 0.32, 0.6];
    this.skyHorizon = [0.62, 0.68, 0.74];
    this.fog = [0.0009, 0.012, 20]; // density per meter, height falloff per meter, base height
    /** set by WaterPass: water surface height above the camera position, or null (not under water) */
    this.waterAbove = /** @type {((p: ArrayLike<number>) => number | null) | null} */ (null);
    /** this frame: surface height of the water the camera is in, or null */
    this.underwater = /** @type {number | null} */ (null);
  }

  /**
   * @param {import('../camera/camera.js').Camera} camera
   * @param {number} time
   * @param {{ showLevels: boolean, showGrid: boolean, flatColors?: boolean }} debug
   */
  update(camera, time, debug) {
    const d = this.data;
    d.set(camera.viewProj, 0);
    vec4(d, 16, camera.position, time);
    vec4(d, 20, camera.right, camera.tanHalfFovX);
    vec4(d, 24, camera.up, camera.tanHalfFovY);
    vec4(d, 28, camera.forward, 0);
    vec4(d, 32, this.sunDir, 0);
    vec4(d, 36, this.sunColor, 0);
    vec4(d, 40, this.skyZenith, 0);
    vec4(d, 44, this.skyHorizon, 0);
    vec4(d, 48, this.fog, 0);
    d[52] = debug.showLevels ? 1 : 0;
    d[53] = debug.showGrid ? 1 : 0;
    d[54] = debug.flatColors ? 1 : 0;
    this.underwater = this.waterAbove?.(camera.position) ?? null;
    d[56] = this.underwater !== null ? 1 : 0;
    d[57] = this.underwater ?? 0;
    this.device.queue.writeBuffer(this.buffer, 0, d);
  }

  /**
   * Dynamic lights for this frame (no shadows). Light 0 is the player's torch.
   * @param {{ pos: ArrayLike<number>, range: number, color: ArrayLike<number>, intensity: number }[]} list  color linear
   */
  setLights(list) {
    const d = this.lightData;
    const n = Math.min(list.length, MAX_LIGHTS);
    new Uint32Array(d.buffer, 0, 1)[0] = n;
    for (let i = 0; i < n; i++) {
      const l = list[i];
      d.set([l.pos[0], l.pos[1], l.pos[2], l.range, l.color[0], l.color[1], l.color[2], l.intensity], 4 + i * 8);
    }
    this.device.queue.writeBuffer(this.lightBuffer, 0, d);
  }
}

export const MAX_LIGHTS = 8;

function vec4(d, o, v, w) {
  d[o] = v[0];
  d[o + 1] = v[1];
  d[o + 2] = v[2];
  d[o + 3] = w;
}

function normalize(v) {
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
}
