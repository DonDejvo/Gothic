#include "common/frame.wgsl"
#include "common/fog.wgsl"
#include "common/color.wgsl"
#include "common/lighting.wgsl"
#include "common/objects.wgsl"

// Placed objects, full mesh. ONE indirect draw per shading variant for ALL models: every instance of the draw is
// one CLUSTER (64 triangles = 192 vertices) of one object: entry visible[list.base + i] = (object << 12) | cluster
// (the cull pass filled the list). There is no vertex buffer: the vertex shader reads the vertex itself from the
// shared buffers of all models ("vertex pulling"):
//   object -> its model -> the cluster's triangles in the shared index buffer -> the vertex in the shared vertex buffer.
//
// Vertex layout (gen/models/meshBuilder.js, 28 bytes = 7 x u32): position 3 x f32, normal snorm8x4, uv 2 x f32,
// extra 4 bytes = (texture layer, wind 0..255, AO 0..255, flags). Three variants of this shader (SHADING, per model):
//   0 opaque:    uv-mapped (bark, cut wood), no transparency
//   1 cutout:    uv-mapped + alpha test (tree crowns, plants: card pixels with alpha < 0.5 are dropped)
//   2 triplanar: rocks (texture from three sides, normal-mapped like the cave walls; uv.x = repeats per meter)
// Opaque models are drawn first: the cutout test makes GPUs skip their early depth test.

override SHADING: u32 = 0u;

struct ListInfo {
  base: u32, // first slot of this draw's list in `visible`
}

@group(1) @binding(0) var<storage, read> instances: array<Instance>;
@group(1) @binding(1) var<storage, read> visible: array<u32>;
@group(1) @binding(2) var<uniform> list: ListInfo;
@group(1) @binding(3) var<storage, read> models: array<Model>;
@group(1) @binding(4) var<storage, read> vertices: array<u32>; // all models' vertices, 7 u32 each
@group(1) @binding(5) var<storage, read> indices: array<u32>;  // all models' triangles, as indices into `vertices`

@group(2) @binding(0) var albedoTex: texture_2d_array<f32>; // rgb = color (sRGB), a = height or (cards) coverage
@group(2) @binding(1) var normalTex: texture_2d_array<f32>; // normal x/y, roughness, AO
@group(2) @binding(2) var texSampler: sampler;

struct VsIn {
  position: vec3f,
  normal: vec4f,
  uv: vec2f,
  extra: vec4<u32>,
}

// one vertex from the shared buffer, unpacked the way the vertex-buffer formats used to do it
fn fetchVertex(v: u32) -> VsIn {
  let o = v * 7u;
  var r: VsIn;
  r.position = vec3f(bitcast<f32>(vertices[o]), bitcast<f32>(vertices[o + 1u]), bitcast<f32>(vertices[o + 2u]));
  r.normal = unpack4x8snorm(vertices[o + 3u]);
  r.uv = vec2f(bitcast<f32>(vertices[o + 4u]), bitcast<f32>(vertices[o + 5u]));
  let e = vertices[o + 6u];
  r.extra = vec4<u32>(e & 255u, (e >> 8u) & 255u, (e >> 16u) & 255u, e >> 24u);
  return r;
}

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) layer: u32,
  @location(4) ao: f32,
  @location(5) local: vec3f, // model-space position * scale (triplanar coordinates, turn with the object)
  @location(6) localNormal: vec3f,
  @location(7) @interpolate(flat) yaw: f32,
  @location(8) @interpolate(flat) flags: u32,
  @location(9) @interpolate(flat) daylight: f32, // 1 outside, toward 0 deep in a cave
  // debug grid (as cave.wgsl): (1,0,0), (0,1,0), (0,0,1) at the triangle's 3 corners; one component is 0 along each edge
  @location(10) bary: vec3f,
}

const SPIN_SPEED = 0.6; // windmill sails, radians per second (about 6 turns a minute)

// Wind: the whole object leans with slow gusts, the tips flutter faster. weight 0 = never moves.
fn windOffset(world: vec3f, weight: f32, scale: f32) -> vec3f {
  let t = frame.camPos.w;
  let phase = dot(world.xz, vec2f(0.05, 0.07));
  let gust = sin(t * 0.9 + phase) * 0.6 + sin(t * 2.1 + phase * 1.7) * 0.25 + 0.5;
  let flutter = sin(t * 7.0 + dot(world, vec3f(1.3, 1.7, 1.1))) * 0.25;
  let dir = vec3f(0.8, 0.0, 0.6);
  return (dir * gust + vec3f(0.0, flutter, flutter)) * weight * weight * 0.35 * scale;
}

@vertex
fn vs(@builtin(vertex_index) corner: u32, @builtin(instance_index) instance: u32) -> VsOut {
  var o: VsOut;
  let entry = visible[list.base + instance];
  let inst = instances[entry >> CLUSTER_BITS];
  let m = models[inst.model];
  let triangle = (entry & ((1u << CLUSTER_BITS) - 1u)) * CLUSTER_TRIANGLES + corner / 3u;
  if (triangle >= m.triangleCount) {
    o.clip = vec4f(0.0, 0.0, 0.0, 1.0); // padding after the model's last triangle: zero-size, nothing drawn
    return o;
  }
  let input = fetchVertex(indices[m.firstIndex + triangle * 3u + corner % 3u]);
  var mpos = input.position;
  var mnrm = input.normal.xyz;
  if ((input.extra.w & 4u) != 0u) {
    // windmill sails: turn around the model's axis along x through (spinY, spinZ); each mill at its own phase
    let a = frame.camPos.w * SPIN_SPEED + dot(inst.pos.xz, vec2f(0.37, 0.71));
    let c = cos(a);
    let s = sin(a);
    let q = mpos.yz - vec2f(m.spinY, m.spinZ);
    mpos = vec3f(mpos.x, vec2f(c * q.x - s * q.y, s * q.x + c * q.y) + vec2f(m.spinY, m.spinZ));
    mnrm = vec3f(mnrm.x, c * mnrm.y - s * mnrm.z, s * mnrm.y + c * mnrm.z);
  }
  let local = mpos * inst.scale;
  var world = inst.pos + rotateYaw(local, inst.yaw);
  world += windOffset(world, f32(input.extra.y) / 255.0, inst.scale);
  o.world = world;
  o.local = local;
  o.normal = rotateYaw(mnrm, inst.yaw);
  o.localNormal = mnrm;
  o.yaw = inst.yaw;
  o.daylight = 1.0 - inst.dark;
  o.flags = input.extra.w;
  o.uv = input.uv;
  o.layer = input.extra.x;
  o.ao = f32(input.extra.z) / 255.0;
  // each triangle = 3 consecutive vertex runs (no index reuse): corner % 3 is its corner
  let k = corner % 3u;
  o.bary = vec3f(f32(k == 0u), f32(k == 1u), f32(k == 2u));
  o.clip = frame.viewProj * vec4f(world, 1.0);
  return o;
}

// normal map texel -> its x/y tilt (z is implied)
fn tilt(t: vec4f) -> vec2f {
  return t.rg * 2.0 - 1.0;
}

// Normal mapping for uv-mapped surfaces (bark, cut wood, leaf cards) without tangents in the mesh: the directions
// in which u and v grow on the surface are worked out per pixel from how the world position and the uv change
// between neighbouring pixels (dpdx / dpdy). t = the normal map's tilt along +u, +v.
fn bumpUv(n: vec3f, world: vec3f, uv: vec2f, t: vec2f, dp1: vec3f, dp2: vec3f, duv1: vec2f, duv2: vec2f) -> vec3f {
  let dp2perp = cross(dp2, n);
  let dp1perp = cross(n, dp1);
  let tu = dp2perp * duv1.x + dp1perp * duv2.x; // direction of growing u
  let tv = dp2perp * duv1.y + dp1perp * duv2.y; // direction of growing v
  let scale = inverseSqrt(max(max(dot(tu, tu), dot(tv, tv)), 1e-20));
  return normalize(n + (tu * t.x + tv * t.y) * scale * BUMP_UV);
}

const BUMP_UV = 1.6; // how strongly the bark / wood normal maps tilt the surface

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
  var n = normalize(input.normal);
  // screen-space changes (needed by bumpUv; taken here, before any branch or discard)
  let dp1 = dpdx(input.world);
  let dp2 = dpdy(input.world);
  let duv1 = dpdx(input.uv);
  let duv2 = dpdy(input.uv);
  // debug grid: triangle edges ~1 pixel wide (fwidth = how much bary changes per pixel)
  let be = input.bary / max(fwidth(input.bary), vec3f(1e-4));
  let edgeLine = 1.0 - clamp(min(be.x, min(be.y, be.z)), 0.0, 1.0);
  var albedo: vec3f;
  var ao = input.ao;
  if (SHADING == 2u) {
    // triplanar, in model space (turns with the rock); uv.x = texture repeats per meter
    let p = input.local * input.uv.x;
    let nl = normalize(input.localNormal);
    var w = pow(abs(nl), vec3f(4.0));
    w /= w.x + w.y + w.z;
    let L = input.layer;
    let c = textureSample(albedoTex, texSampler, p.zy, L).rgb * w.x + textureSample(albedoTex, texSampler, p.xz, L).rgb * w.y + textureSample(albedoTex, texSampler, p.xy, L).rgb * w.z;
    let nX = textureSample(normalTex, texSampler, p.zy, L);
    let nY = textureSample(normalTex, texSampler, p.xz, L);
    let nZ = textureSample(normalTex, texSampler, p.xy, L);
    let tX = tilt(nX);
    let tY = tilt(nY);
    let tZ = tilt(nZ);
    let detail = vec3f(0.0, tX.y, tX.x) * w.x + vec3f(tY.x, 0.0, tY.y) * w.y + vec3f(tZ.x, tZ.y, 0.0) * w.z;
    n = rotateYaw(normalize(nl + detail * BUMP_UV), input.yaw); // same strength as bark: rough rock
    ao *= nX.a * w.x + nY.a * w.y + nZ.a * w.z;
    albedo = c;
  } else {
    let a = textureSample(albedoTex, texSampler, input.uv, input.layer);
    let nm = textureSample(normalTex, texSampler, input.uv, input.layer);
    if (SHADING == 1u) {
      // Coverage gets averaged away in the small mip levels, which would make far crowns thin out:
      // push it up the further down the mip chain we are.
      let size = vec2f(textureDimensions(albedoTex));
      let d = max(length(dpdx(input.uv * size)), length(dpdy(input.uv * size)));
      let mip = max(log2(max(d, 1e-6)), 0.0);
      // only card pixels are cut out: in bark and other textures alpha is height, not coverage
      if ((input.flags & 1u) != 0u && a.a * (1.0 + 0.35 * mip) < 0.5) {
        discard;
      }
    }
    albedo = a.rgb;
    ao *= nm.a;
    n = bumpUv(n, input.world, input.uv, tilt(nm), dp1, dp2, duv1, duv2);
  }
  albedo = pow(albedo, vec3f(2.2)); // sRGB -> linear
  // in caves like the cave walls (cave.wgsl): less sun / sky light the deeper, and the outdoor fog fades out
  var color = shade(albedo, n, ao, input.world, input.daylight, vec3f(0.0));
  color = mix(color, applyFog(color, input.world), caveFogWeight(input.daylight, input.world));
  if (frame.debug.y > 0.5) {
    color = withGrid(color, edgeLine);
  }
  return vec4f(toDisplay(color), 1.0);
}
