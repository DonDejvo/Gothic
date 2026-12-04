// Shows one mip level / array layer of any GPU texture on a canvas: the texel values mapped from
// [min, max] to black..white, all channels or one. Reads texels exactly (textureLoad, no filtering).
// Needs the texture to have TEXTURE_BINDING usage; 3D and multisampled textures are not shown.
//
// measure(): the smallest and largest value of each channel (compute pass), for the automatic range. Needed for
// data textures: reversed-Z depth and the Hi-Z pyramid hold values like 0.0001..0.01 (far = 0), which look black
// on a 0..1 scale; a heightmap holds 0..300.

const SHADER = /* wgsl */ `
struct Params { lo: f32, hi: f32, channel: u32, logScale: u32 }
@group(0) @binding(1) var<uniform> prm: Params;

struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> Out {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  var o: Out;
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}

fn show(v: vec4f) -> vec4f {
  // log scale (depth): equal steps per doubling of the value; 0 (reversed-Z sky / far) stays black
  var x = v;
  var lo = prm.lo;
  var hi = prm.hi;
  if (prm.logScale != 0u) {
    x = log2(max(v, vec4f(1e-30)));
    lo = log2(max(lo, 1e-30));
    hi = log2(max(hi, 1e-30));
  }
  let n = clamp((x - vec4f(lo)) / max(hi - lo, 1e-20), vec4f(0.0), vec4f(1.0));
  switch prm.channel {
    case 1u: { return vec4f(n.rrr, 1.0); }
    case 2u: { return vec4f(n.ggg, 1.0); }
    case 3u: { return vec4f(n.bbb, 1.0); }
    case 4u: { return vec4f(n.aaa, 1.0); }
    default: { return vec4f(n.rgb, 1.0); }
  }
}
`;

const VARIANTS = {
  float: { decl: 'texture_2d<f32>', load: 'textureLoad(tex, t, 0)', layout: { sampleType: 'unfilterable-float' } },
  uint: { decl: 'texture_2d<u32>', load: 'vec4f(textureLoad(tex, t, 0))', layout: { sampleType: 'uint' } },
  sint: { decl: 'texture_2d<i32>', load: 'vec4f(textureLoad(tex, t, 0))', layout: { sampleType: 'sint' } },
  depth: { decl: 'texture_depth_2d', load: 'vec4f(textureLoad(tex, t, 0))', layout: { sampleType: 'depth' } },
};

// Min / max per channel. Floats are turned into u32 keys that sort like the floats (flip all bits of negative
// numbers, only the sign bit of positive ones), so atomicMin / atomicMax on u32 work. Each workgroup first
// reduces its 64 texels in workgroup memory, then does one atomic per channel on the result buffer.
const MEASURE = /* wgsl */ `
@group(0) @binding(1) var<storage, read_write> result: array<atomic<u32>, 12>; // 4 min, 4 max, 4 smallest > 0 keys
var<workgroup> local: array<atomic<u32>, 12>;

fn key(f: f32) -> u32 {
  let b = bitcast<u32>(f);
  return select(b ^ 0x80000000u, ~b, (b & 0x80000000u) != 0u);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) g: vec3u, @builtin(local_invocation_index) li: u32) {
  if (li < 4u) {
    atomicStore(&local[li], 0xffffffffu);
    atomicStore(&local[li + 4u], 0u);
    atomicStore(&local[li + 8u], 0xffffffffu);
  }
  workgroupBarrier();
  let dims = textureDimensions(tex);
  if (g.x < dims.x && g.y < dims.y) {
    let v = LOAD;
    for (var c = 0u; c < 4u; c++) {
      let f = v[c];
      if (abs(f) < 3.0e38) { // skip infinities and NaN (NaN fails every comparison)
        atomicMin(&local[c], key(f));
        atomicMax(&local[c + 4u], key(f));
        if (f > 0.0) {
          atomicMin(&local[c + 8u], key(f));
        }
      }
    }
  }
  workgroupBarrier();
  if (li < 4u) {
    atomicMin(&result[li], atomicLoad(&local[li]));
    atomicMax(&result[li + 4u], atomicLoad(&local[li + 4u]));
    atomicMin(&result[li + 8u], atomicLoad(&local[li + 8u]));
  }
}
`;

/** u32 key back to the float */
function unkey(k) {
  const b = k & 0x80000000 ? (k ^ 0x80000000) >>> 0 : ~k >>> 0;
  return new Float32Array(new Uint32Array([b]).buffer)[0];
}

/** Number of channels a format has (r = 1, rg = 2, depth = 1, else 4). */
export function channelCount(format) {
  if (format.startsWith('depth') || format === 'stencil8' || /^r(8|16|32)/.test(format)) return 1;
  if (/^rg(8|16|32)/.test(format)) return 2;
  return 4;
}

/** Normalized formats (unorm, snorm, sRGB colors) are shown 0..1; everything else gets the measured range. */
export const isNormalized = (format) => /norm|srgb|^bgra8|^rgb10a2|^rg11b10/.test(format);

/**
 * What a texture holds, from its format and label, and how to show it:
 *   depth      depth buffer / Hi-Z pyramid (reversed Z: far = 0): log scale, range measured
 *   color      normalized formats (albedo, normal maps, impostor atlases): 0..1 as is
 *   data       other float / integer textures (heights, splat, masks): range measured, linear
 * Single-channel textures are shown as gray (the R channel), not red.
 * @param {{ format?: string, label?: string }} t
 */
export function detectView(t) {
  const format = t.format ?? '';
  const label = (t.label ?? '').toLowerCase();
  const kind = format.startsWith('depth') || /hi-?z|depth/.test(label) ? 'depth' : isNormalized(format) ? 'color' : 'data';
  const channel = channelCount(format) === 1 ? 1 : 0;
  return { kind, channel, logScale: kind === 'depth', measure: kind !== 'color' };
}

/** How a format is read in a shader. */
export function sampleKind(format) {
  if (format.startsWith('depth') || format === 'stencil8') return 'depth';
  if (format.endsWith('uint')) return 'uint';
  if (format.endsWith('sint')) return 'sint';
  return 'float';
}

export class TexturePreview {
  /**
   * @param {GPUDevice} device
   * @param {HTMLCanvasElement} canvas
   * @param {number} [maxSize]  largest CSS width / height of the picture
   */
  constructor(device, canvas, maxSize = 360) {
    this.device = device;
    this.maxSize = maxSize;
    this.canvas = canvas;
    this.context = /** @type {GPUCanvasContext} */ (canvas.getContext('webgpu'));
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context.configure({ device, format: this.format, alphaMode: 'opaque' });
    this.params = device.createBuffer({ label: 'texture preview params', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    /** @type {Record<string, { pipeline: GPURenderPipeline, layout: GPUBindGroupLayout }>} */
    this.pipelines = {};
    /** @type {Record<string, GPUComputePipeline>} */
    this.measurePipelines = {};
    this.measureBuffer = device.createBuffer({ label: 'texture preview min/max', size: 48, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    this.measureRead = device.createBuffer({ label: 'texture preview min/max readback', size: 48, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    this.measuring = false;
  }

  /**
   * Smallest and largest value of each channel of one mip level / layer (null: can't be read, or busy).
   * @param {GPUTexture} texture
   * @param {number} mip
   * @param {number} layer
   * @returns {Promise<{ min: number[], max: number[], minPositive: number[], channels: number } | null>}
   */
  async measure(texture, mip, layer) {
    if (this.measuring || !(texture.usage & GPUTextureUsage.TEXTURE_BINDING) || texture.dimension !== '2d' || texture.sampleCount > 1) return null;
    this.measuring = true;
    try {
      const kind = sampleKind(texture.format);
      const v = VARIANTS[kind];
      this.measurePipelines[kind] ??= this.device.createComputePipeline({
        layout: 'auto',
        compute: {
          module: this.device.createShaderModule({ label: `texture min/max ${kind}`, code: `@group(0) @binding(0) var tex: ${v.decl};
${MEASURE.replace('LOAD', v.load.replace('t, 0', 'g.xy, 0'))}` }),
          entryPoint: 'main',
        },
      });
      const pipeline = this.measurePipelines[kind];
      const view = texture.createView({ dimension: '2d', baseMipLevel: mip, mipLevelCount: 1, baseArrayLayer: layer, arrayLayerCount: 1, aspect: kind === 'depth' ? 'depth-only' : 'all' });
      const group = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: view }, { binding: 1, resource: { buffer: this.measureBuffer } }] });
      this.device.queue.writeBuffer(this.measureBuffer, 0, new Uint32Array([~0, ~0, ~0, ~0, 0, 0, 0, 0, ~0, ~0, ~0, ~0]));
      const encoder = this.device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(Math.max(1, texture.width >> mip) / 8), Math.ceil(Math.max(1, texture.height >> mip) / 8));
      pass.end();
      encoder.copyBufferToBuffer(this.measureBuffer, 0, this.measureRead, 0, 48);
      this.device.queue.submit([encoder.finish()]);
      await this.measureRead.mapAsync(GPUMapMode.READ);
      const k = new Uint32Array(this.measureRead.getMappedRange().slice(0));
      this.measureRead.unmap();
      const channels = channelCount(texture.format);
      const positive = [...k.slice(8, 12)].map((x) => (x === 0xffffffff ? NaN : unkey(x)));
      return { min: [...k.slice(0, 4)].map(unkey), max: [...k.slice(4, 8)].map(unkey), minPositive: positive, channels };
    } catch {
      return null;
    } finally {
      this.measuring = false;
    }
  }

  pipeline(kind) {
    if (this.pipelines[kind]) return this.pipelines[kind];
    const v = VARIANTS[kind];
    const code = `${SHADER}
@group(0) @binding(0) var tex: ${v.decl};
@fragment fn fs(in: Out) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let t = vec2u(min(in.uv * dims, dims - 1.0));
  return show(${v.load});
}`;
    const module = this.device.createShaderModule({ label: `texture preview ${kind}`, code });
    const layout = this.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: /** @type {GPUTextureBindingLayout} */ (v.layout) },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const pipeline = this.device.createRenderPipeline({
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: this.format }] },
    });
    return (this.pipelines[kind] = { pipeline, layout });
  }

  /**
   * @param {GPUTexture} texture
   * @param {{ mip: number, layer: number, lo: number, hi: number, channel: number, logScale: boolean }} view
   *   channel 0 = rgb, 1..4 = r, g, b, a
   * @returns {string} empty, or why it can't be shown
   */
  show(texture, { mip, layer, lo, hi, channel, logScale }) {
    if (!(texture.usage & GPUTextureUsage.TEXTURE_BINDING)) return 'No preview: the texture has no TEXTURE_BINDING usage.';
    if (texture.dimension !== '2d' || texture.sampleCount > 1) return 'No preview for 3D / multisampled textures.';
    const kind = sampleKind(texture.format);
    const { pipeline, layout } = this.pipeline(kind);
    const w = Math.max(1, texture.width >> mip);
    const h = Math.max(1, texture.height >> mip);
    // fit the canvas to the texture's shape (at most maxSize CSS px wide / high)
    const scale = Math.min(this.maxSize / w, this.maxSize / h);
    this.canvas.style.width = `${Math.max(1, Math.round(w * scale))}px`;
    this.canvas.style.height = `${Math.max(1, Math.round(h * scale))}px`;
    this.canvas.width = Math.max(1, Math.round(w * scale * devicePixelRatio));
    this.canvas.height = Math.max(1, Math.round(h * scale * devicePixelRatio));
    const p = new ArrayBuffer(16);
    new Float32Array(p, 0, 2).set([lo, hi]);
    new Uint32Array(p, 8, 2).set([channel, logScale ? 1 : 0]);
    this.device.queue.writeBuffer(this.params, 0, p);
    const view = texture.createView({
      dimension: '2d',
      baseMipLevel: mip,
      mipLevelCount: 1,
      baseArrayLayer: layer,
      arrayLayerCount: 1,
      aspect: kind === 'depth' ? 'depth-only' : 'all',
    });
    const group = this.device.createBindGroup({ layout, entries: [{ binding: 0, resource: view }, { binding: 1, resource: { buffer: this.params } }] });
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' }] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    return '';
  }

  destroy() {
    this.params.destroy();
    this.measureBuffer.destroy();
    this.measureRead.destroy();
  }
}
