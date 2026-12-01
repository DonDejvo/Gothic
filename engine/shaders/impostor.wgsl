#include "common/frame.wgsl"
#include "common/fog.wgsl"
#include "common/color.wgsl"
#include "common/lighting.wgsl"
#include "common/objects.wgsl"
#include "common/impostorViews.wgsl"

// Far objects: a quad that always faces the camera, showing the model group's 2 baked pictures
// (impostorBake.wgsl):
//  - the side picture, mapped straight onto the quad: it turns smoothly with the camera;
//  - the top picture, faded in when looking down steeply. It is fixed to the model, so each quad pixel is
//    looked up where it lands in the top picture's plane (re-projection).
// Lit with the baked normals (stored relative to each picture, turned back into the world here).
// ALL impostors of all models are one drawIndexedIndirect: 6 indices per object, no vertex buffer;
// the model (and so the picture layer) comes from each instance.

struct ListInfo {
  base: u32,
}

@group(1) @binding(0) var<storage, read> instances: array<Instance>;
@group(1) @binding(1) var<storage, read> visible: array<u32>;
@group(1) @binding(2) var<uniform> list: ListInfo;
@group(1) @binding(3) var<storage, read> models: array<Model>;

@group(2) @binding(0) var colorTex: texture_2d_array<f32>;  // per model group: side | top, albedo + coverage
@group(2) @binding(1) var normalTex: texture_2d_array<f32>; // picture-relative normal + depth
@group(2) @binding(2) var texSampler: sampler;

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) corner: vec2f,                   // -1..1 across the quad (the side picture)
  @location(2) offset: vec3f,                   // quad point - center, model space, in units of the radius
  @location(3) @interpolate(flat) right: vec3f, // the quad's frame in model space (to turn the side normals back)
  @location(4) @interpolate(flat) up: vec3f,
  @location(5) @interpolate(flat) toCam: vec3f,
  @location(6) @interpolate(flat) top: f32,     // weight of the top picture
  @location(7) @interpolate(flat) layer: u32,
  @location(8) @interpolate(flat) yaw: f32,
}

@vertex
fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) instance: u32) -> VsOut {
  let inst = instances[visible[list.base + instance]];
  let m = models[inst.model];
  let center = inst.pos + rotateYaw(m.impostorSphere.xyz * inst.scale, inst.yaw);
  let radius = m.impostorSphere.w * inst.scale;

  let d = rotateYaw(normalize(frame.camPos.xyz - center), -inst.yaw); // toward the camera, model space
  let basis = viewBasis(d);
  var corners = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let c = corners[vi];
  let offset = basis.right * c.x + basis.up * c.y;

  var o: VsOut;
  o.world = center + rotateYaw(offset * radius, inst.yaw);
  o.corner = c;
  o.offset = offset;
  o.right = basis.right;
  o.up = basis.up;
  o.toCam = d;
  o.top = smoothstep(radians(35.0), radians(80.0), asin(clamp(d.y, 0.0, 1.0)));
  o.layer = u32(m.lodDistances.y);
  o.yaw = inst.yaw;
  o.clip = frame.viewProj * vec4f(o.world, 1.0);
  return o;
}

fn cellUv(v: u32, p: vec2f) -> vec2f {
  // p = -1..1 in the picture (y up) -> atlas coordinates (y down)
  return vec2f((f32(v) + (p.x + 1.0) * 0.5) / IMPOSTOR_COLUMNS, (1.0 - p.y) * 0.5);
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
  let cellPx = f32(textureDimensions(colorTex).y);
  // detail level: the quad spans one picture (cellPx); at most 4 levels down (8 px), further the two
  // pictures would bleed into each other
  let lod = clamp(log2(max(max(length(dpdx(input.corner)), length(dpdy(input.corner))) * cellPx * 0.5, 1e-6)), 0.0, 4.0);

  // side picture: straight onto the quad; its normals are relative to the quad
  let side = 1.0 - input.top;
  let uvS = cellUv(IMPOSTOR_SIDE, input.corner);
  var color = textureSampleLevel(colorTex, texSampler, uvS, input.layer, lod) * side;
  let nS = textureSampleLevel(normalTex, texSampler, uvS, input.layer, lod).rgb * 2.0 - 1.0;
  var normal = (input.right * nS.x + input.up * nS.y + input.toCam * nS.z) * side;

  // top picture: re-projected (it is fixed to the model)
  if (input.top > 0.0) {
    let b = viewBasis(impostorViewDir(IMPOSTOR_TOP));
    let p = vec2f(dot(input.offset, b.right), dot(input.offset, b.up));
    if (all(abs(p) <= vec2f(1.0))) {
      let uvT = cellUv(IMPOSTOR_TOP, p);
      color += textureSampleLevel(colorTex, texSampler, uvT, input.layer, lod) * input.top;
      let nT = textureSampleLevel(normalTex, texSampler, uvT, input.layer, lod).rgb * 2.0 - 1.0;
      normal += (b.right * nT.x + b.up * nT.y + vec3f(0.0, 1.0, 0.0) * nT.z) * input.top;
    }
  }
  // like the cards: coverage thins out in smaller mips, push it back up
  if (color.a * (1.0 + 0.35 * lod) < 0.5) {
    discard;
  }
  let albedo = pow(color.rgb / max(color.a, 1e-3), vec3f(2.2)); // the atlas is premultiplied (transparent = 0)
  let n = rotateYaw(normalize(normal + vec3f(0.0, 1e-4, 0.0)), input.yaw);
  var c = shade(albedo, n, 1.0, input.world, 1.0, vec3f(0.0));
  c = applyFog(c, input.world);
  return vec4f(toDisplay(c), 1.0);
}
