
// Impostor bake (model lab): draws one model into one view of the atlas (common/impostorViews.wgsl),
// with an orthographic camera that fits the model's bounding sphere. Two outputs:
//   color:  albedo (sRGB) with the ambient occlusion already multiplied in, alpha = coverage
//   normal: normal relative to the picture (x = right, y = up, z = toward the camera) * 0.5 + 0.5,
//           depth (0 = back of the sphere, 1 = front)
// No lighting here: the game lights the impostor with these normals, so it follows the time of day.

struct View {
  dir: vec4f,    // from the model toward the camera
  right: vec4f,
  up: vec4f,
  sphere: vec4f, // center xyz, radius
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var albedoTex: texture_2d_array<f32>;
@group(0) @binding(2) var normalTex: texture_2d_array<f32>;
@group(0) @binding(3) var texSampler: sampler;

struct VsIn {
  @location(0) position: vec3f,
  @location(1) normal: vec4f,
  @location(2) uv: vec2f,
  @location(3) extra: vec4<u32>,
}

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) local: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) @interpolate(flat) layer: u32,
  @location(4) ao: f32,
  @location(5) @interpolate(flat) flags: u32,
  @location(6) depth: f32,
}

@vertex
fn vs(input: VsIn) -> VsOut {
  let rel = input.position - view.sphere.xyz;
  let r = view.sphere.w;
  var o: VsOut;
  // orthographic: x/y along the picture's right/up, depth along the view direction (reversed: near = 1)
  o.depth = 0.5 + 0.5 * dot(rel, view.dir.xyz) / r;
  o.clip = vec4f(dot(rel, view.right.xyz) / r, dot(rel, view.up.xyz) / r, o.depth, 1.0);
  o.local = input.position;
  o.normal = input.normal.xyz;
  o.uv = input.uv;
  o.layer = input.extra.x;
  o.ao = f32(input.extra.z) / 255.0;
  o.flags = input.extra.w;
  return o;
}

struct FsOut {
  @location(0) color: vec4f,
  @location(1) normal: vec4f,
}

fn tilt(t: vec4f) -> vec2f {
  return t.rg * 2.0 - 1.0;
}

@fragment
fn fs(input: VsOut) -> FsOut {
  var n = normalize(input.normal);
  var albedo: vec3f;
  var ao = input.ao;
  if ((input.flags & 2u) != 0u) {
    // rocks: triplanar like object.wgsl (uv.x = texture repeats per meter)
    let p = input.local * input.uv.x;
    var w = pow(abs(n), vec3f(4.0));
    w /= w.x + w.y + w.z;
    let L = input.layer;
    albedo = textureSampleLevel(albedoTex, texSampler, p.zy, L, 2.0).rgb * w.x + textureSampleLevel(albedoTex, texSampler, p.xz, L, 2.0).rgb * w.y + textureSampleLevel(albedoTex, texSampler, p.xy, L, 2.0).rgb * w.z;
    let nX = textureSampleLevel(normalTex, texSampler, p.zy, L, 2.0);
    let nY = textureSampleLevel(normalTex, texSampler, p.xz, L, 2.0);
    let nZ = textureSampleLevel(normalTex, texSampler, p.xy, L, 2.0);
    let tX = tilt(nX);
    let tY = tilt(nY);
    let tZ = tilt(nZ);
    n = normalize(n + vec3f(0.0, tX.y, tX.x) * w.x + vec3f(tY.x, 0.0, tY.y) * w.y + vec3f(tZ.x, tZ.y, 0.0) * w.z);
    ao *= nX.a * w.x + nY.a * w.y + nZ.a * w.z;
  } else {
    // blurred mips: each view is only 64 px, full-detail texture would only add noise. Cards use an even
    // blurrier mip with their coverage pushed up, so thin needles still make a closed crown far away.
    let card = (input.flags & 1u) != 0u;
    let level = select(1.0, 3.0, card);
    let a = textureSampleLevel(albedoTex, texSampler, input.uv, input.layer, level);
    let nm = textureSampleLevel(normalTex, texSampler, input.uv, input.layer, level);
    if (card && a.a * 2.2 < 0.5) {
      discard;
    }
    albedo = a.rgb;
    ao *= nm.a;
  }
  var o: FsOut;
  o.color = vec4f(pow(pow(albedo, vec3f(2.2)) * ao, vec3f(1.0 / 2.2)), 1.0);
  let nv = vec3f(dot(n, view.right.xyz), dot(n, view.up.xyz), dot(n, view.dir.xyz));
  o.normal = vec4f(nv * 0.5 + 0.5, input.depth);
  return o;
}
