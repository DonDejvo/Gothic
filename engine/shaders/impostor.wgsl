#include "common/frame.wgsl"
#include "common/fog.wgsl"
#include "common/color.wgsl"
#include "common/lighting.wgsl"
#include "common/objects.wgsl"
#include "common/impostorViews.wgsl"

// Far objects: each model's 9 baked pictures (impostorBake.wgsl) on two quads per object:
//  - SIDE quad: upright, turned around the vertical axis to face the camera (it never tilts). It shows the
//    2 side pictures nearest to the camera's direction (of 8, every 45°), cross-faded by the angle between them,
//    so walking around a tree turns it smoothly.
//  - TOP quad: flat, at the height of the sphere center, showing the picture from straight above.
// Exactly ONE of the two quads is drawn, by how steeply the camera looks down at the object (user decision: a fade
// looked semi-transparent, both at once looked bad): below 52.5° the side quad, from 52.5° on the top quad.
// Lit with the baked normals (stored relative to each picture, turned back into the world here).
// ALL impostors of all models are one drawIndexedIndirect: 12 indices per object (vertices 0..3 = side quad,
// 4..7 = top quad), no vertex buffer; the model (and so the picture layer) comes from each instance.

struct ListInfo {
  base: u32,
}

@group(1) @binding(0) var<storage, read> instances: array<Instance>;
@group(1) @binding(1) var<storage, read> visible: array<u32>;
@group(1) @binding(2) var<uniform> list: ListInfo;
@group(1) @binding(3) var<storage, read> models: array<Model>;

@group(2) @binding(0) var colorTex: texture_2d_array<f32>;  // per model: 9 pictures, albedo + coverage
@group(2) @binding(1) var normalTex: texture_2d_array<f32>; // picture-relative normal + depth
@group(2) @binding(2) var texSampler: sampler;

const TOP_FROM = 0.9163; // 52.5°: side quad below this angle, top quad from it on

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) corner: vec2f,                    // -1..1 across the quad = across the picture
  @location(2) @interpolate(flat) views: vec2<u32>, // side quad: the 2 nearest side pictures; top quad: both = top
  @location(3) @interpolate(flat) mixB: f32,    // weight of views.y
  @location(5) @interpolate(flat) layer: u32,
  @location(6) @interpolate(flat) yaw: f32,
  @location(7) @interpolate(flat) daylight: f32, // 1 outside, toward 0 deep in a cave
}

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) instance: u32) -> VsOut {
  let inst = instances[visible[list.base + instance]];
  let m = models[inst.model];
  let center = inst.pos + rotateYaw(m.impostorSphere.xyz * inst.scale, inst.yaw);
  let radius = m.impostorSphere.w * inst.scale;

  let d = rotateYaw(normalize(frame.camPos.xyz - center), -inst.yaw); // toward the camera, model space
  let isTop = vi >= 4u;
  let elevation = asin(clamp(d.y, -1.0, 1.0));
  let topShown = (elevation >= TOP_FROM);
  let drawn = (topShown == isTop);

  var corners = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let c = corners[vi & 3u];

  var o: VsOut;
  var offset: vec3f;
  if (isTop) {
    let b = viewBasis(vec3f(0.0, 1.0, 0.0));
    offset = b.right * c.x + b.up * c.y;
    o.views = vec2<u32>(IMPOSTOR_TOP, IMPOSTOR_TOP);
    o.mixB = 0.0;
  } else {
    // upright, facing the camera in the ground plane
    let level = normalize(vec3f(d.x, 0.0, d.z) + vec3f(1e-5, 0.0, 0.0));
    let b = viewBasis(level);
    offset = b.right * c.x + vec3f(0.0, c.y, 0.0);
    // nearest 2 of the 8 side pictures, by the camera's direction around the model
    let f = (atan2(level.z, level.x) / IMPOSTOR_STEP + 8.0) % 8.0;
    let v0 = u32(floor(f)) % IMPOSTOR_SIDES;
    o.views = vec2<u32>(v0, (v0 + 1u) % IMPOSTOR_SIDES);
    o.mixB = fract(f);
  }
  o.world = center + rotateYaw(offset * radius, inst.yaw);
  o.corner = c;
  o.layer = u32(m.lodDistances.y);
  o.yaw = inst.yaw;
  o.daylight = 1.0 - inst.dark;
  o.clip = frame.viewProj * vec4f(o.world, 1.0);
  if (!drawn) {
    o.clip = vec4f(0.0, 0.0, 0.0, 1.0); // this quad is not shown at this angle: collapse it, nothing to draw
  }
  return o;
}

fn cellUv(v: u32, p: vec2f) -> vec2f {
  // p = -1..1 in the picture (y up) -> atlas coordinates (y down)
  return vec2f((f32(v) + (p.x + 1.0) * 0.5) / IMPOSTOR_COLUMNS, (1.0 - p.y) * 0.5);
}

// one picture: premultiplied color + coverage, and its normal turned into model space
struct Sample {
  color: vec4f,
  normal: vec3f,
}

fn picture(v: u32, p: vec2f, layer: u32, lod: f32) -> Sample {
  let uv = cellUv(v, p);
  let d = impostorViewDir(v);
  let b = viewBasis(d);
  let n = textureSampleLevel(normalTex, texSampler, uv, layer, lod).rgb * 2.0 - 1.0;
  var s: Sample;
  s.color = textureSampleLevel(colorTex, texSampler, uv, layer, lod);
  s.normal = b.right * n.x + b.up * n.y + d * n.z;
  return s;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
  let cellPx = f32(textureDimensions(colorTex).y);
  // detail level: the quad spans one picture (cellPx); at most 3 levels down (8 px), further the neighbouring
  // pictures in the atlas would bleed into each other
  let lod = clamp(log2(max(max(length(dpdx(input.corner)), length(dpdy(input.corner))) * cellPx * 0.5, 1e-6)), 0.0, 3.0);

  let a = picture(input.views.x, input.corner, input.layer, lod);
  let b = picture(input.views.y, input.corner, input.layer, lod);
  let color = mix(a.color, b.color, input.mixB);
  let normal = mix(a.normal, b.normal, input.mixB);

  // like the cards: coverage thins out in smaller mips, push it back up
  if (color.a * (1.0 + 0.35 * lod) < 0.5) {
    discard;
  }
  let albedo = pow(color.rgb / max(color.a, 1e-3), vec3f(2.2)); // the atlas is premultiplied (transparent = 0)
  let n = rotateYaw(normalize(normal + vec3f(0.0, 1e-4, 0.0)), input.yaw);
  var c = shade(albedo, n, 1.0, input.world, input.daylight, vec3f(0.0));
  c = mix(c, applyFog(c, input.world), caveFogWeight(input.daylight, input.world));
  return vec4f(toDisplay(c), 1.0);
}
