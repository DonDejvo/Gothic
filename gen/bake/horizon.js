// Horizon map: for every texel of a 2 m grid over the terrain and each of 8 directions (k * 45° from +x toward
// +z), the highest angle at which terrain is seen when looking that way. The game compares the sun's elevation
// with it (common/lighting.wgsl skyAt): sun above the horizon angle = lit, below = in the shadow of a mountain.
// Baked on the GPU in the world editor's Build Lighting (1025 x 1025 x 8 rays of ~60 steps: well under a second).
//
// Output: 2 RGBA8 planes (directions 0..3, 4..7), angle 0..90° -> 0..255 (below the horizon counts as 0).
// Rays start 0.5 m above the ground (so a smooth slope does not shadow itself) and take growing steps
// (2 m, then x1.1 each) out to 3 km.

const SHADER = /* wgsl */ `
struct Params {
  size: u32,       // output texels per side
  spacing: f32,    // meters per output texel
  heightSize: u32, // heightmap samples per side (1 m apart)
  pad: u32,
}
@group(0) @binding(0) var<storage, read> heights: array<f32>;
@group(0) @binding(1) var<storage, read_write> outA: array<u32>;
@group(0) @binding(2) var<storage, read_write> outB: array<u32>;
@group(0) @binding(3) var<uniform> prm: Params;

fn heightAt(p: vec2f) -> f32 {
  let n = f32(prm.heightSize - 1u);
  let q = clamp(p, vec2f(0.0), vec2f(n - 0.001));
  let i = vec2u(floor(q));
  let f = q - floor(q);
  let w = prm.heightSize;
  let a = heights[i.y * w + i.x];
  let b = heights[i.y * w + i.x + 1u];
  let c = heights[(i.y + 1u) * w + i.x];
  let d = heights[(i.y + 1u) * w + i.x + 1u];
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= prm.size || gid.y >= prm.size) {
    return;
  }
  let p = vec2f(gid.xy) * prm.spacing;
  let h0 = heightAt(p) + 0.5;
  let worldMax = f32(prm.heightSize - 1u);
  var bytes: array<u32, 8>;
  for (var k = 0u; k < 8u; k++) {
    let a = f32(k) * 0.7853982;
    let dir = vec2f(cos(a), sin(a));
    var best = 0.0; // tan of the highest angle
    var t = 2.0;
    loop {
      if (t > 3000.0) {
        break;
      }
      let q = p + dir * t;
      if (any(q < vec2f(0.0)) || any(q > vec2f(worldMax))) {
        break;
      }
      best = max(best, (heightAt(q) - h0) / t);
      t *= 1.1;
    }
    let angle = atan(best) / 1.5707963; // 0..1 = 0..90 degrees
    bytes[k] = u32(round(clamp(angle, 0.0, 1.0) * 255.0));
  }
  let i = gid.y * prm.size + gid.x;
  outA[i] = bytes[0] | (bytes[1] << 8u) | (bytes[2] << 16u) | (bytes[3] << 24u);
  outB[i] = bytes[4] | (bytes[5] << 8u) | (bytes[6] << 16u) | (bytes[7] << 24u);
}
`;

export const HORIZON_SPACING = 2;
export const HORIZON_GENERATOR = 'horizon@1';

/**
 * @param {GPUDevice} device
 * @param {Float32Array} heights  heightmap, size x size samples 1 m apart
 * @param {number} heightSize
 * @returns {Promise<{ width: number, height: number, spacing: number, a: Uint8Array, b: Uint8Array }>}
 */
export async function bakeHorizon(device, heights, heightSize) {
  const size = Math.floor((heightSize - 1) / HORIZON_SPACING) + 1;
  const module = device.createShaderModule({ label: 'horizon bake', code: SHADER });
  const pipeline = device.createComputePipeline({ label: 'horizon bake', layout: 'auto', compute: { module, entryPoint: 'main' } });
  const hBuf = device.createBuffer({ label: 'horizon bake heights', size: heights.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(hBuf, 0, heights);
  const bytes = size * size * 4;
  const outA = device.createBuffer({ label: 'horizon bake directions 0-3', size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const outB = device.createBuffer({ label: 'horizon bake directions 4-7', size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const prm = device.createBuffer({ label: 'horizon bake params', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const p = new ArrayBuffer(16);
  new Uint32Array(p, 0, 1)[0] = size;
  new Float32Array(p, 4, 1)[0] = HORIZON_SPACING;
  new Uint32Array(p, 8, 1)[0] = heightSize;
  device.queue.writeBuffer(prm, 0, p);
  const read = [outA, outB].map(() => device.createBuffer({ label: 'horizon bake readback', size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }));
  const enc = device.createCommandEncoder();
  const pass = enc.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [hBuf, outA, outB, prm].map((buffer, binding) => ({ binding, resource: { buffer } })),
  }));
  pass.dispatchWorkgroups(Math.ceil(size / 8), Math.ceil(size / 8));
  pass.end();
  enc.copyBufferToBuffer(outA, 0, read[0], 0, bytes);
  enc.copyBufferToBuffer(outB, 0, read[1], 0, bytes);
  device.queue.submit([enc.finish()]);
  const [a, b] = await Promise.all(
    read.map(async (r) => {
      await r.mapAsync(GPUMapMode.READ);
      const out = new Uint8Array(r.getMappedRange().slice(0));
      r.unmap();
      return out;
    }),
  );
  for (const x of [hBuf, outA, outB, prm, ...read]) x.destroy();
  return { width: size, height: size, spacing: HORIZON_SPACING, a, b };
}
