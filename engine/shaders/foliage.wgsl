#include "common/frame.wgsl"
#include "common/fog.wgsl"
#include "common/color.wgsl"
#include "common/lighting.wgsl"

// Ground foliage tufts (placed this frame by foliagePlace.wgsl). ONE drawIndirect for all of them: 30 vertices
// (5 quads) per tuft, showing the card picture (texture lab "card": attach point bottom middle), cut out with an
// alpha test like the tree cards. Two shapes (per foliage rule):
//   tuft:    3 upright quads crossed at 60° (grass, reeds); quads 4 and 5 are collapsed (nothing drawn)
//   rosette: 5 fronds around the center, 72° apart, each leaning outward ~55° from upright (ferns): a fern frond
//            picture standing upright looks like a little conifer
// Lit with a mostly-up normal (a tuft is a bundle of thin blades, not 3 flat walls: lighting the cards by their
// own facing would make the sides that face away from the sun black), darker at the base, swaying at the top.

struct Tuft {
  posYaw: vec4f,
  sizeCard: vec4f, // height, card layer, brightness, 0
}

@group(1) @binding(0) var<storage, read> tufts: array<Tuft>;

@group(2) @binding(0) var cardTex: texture_2d_array<f32>; // rgb = color (sRGB), a = coverage
@group(2) @binding(1) var cardSampler: sampler;

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) uv: vec2f,
  @location(2) @interpolate(flat) card: u32,
  @location(3) @interpolate(flat) brightness: f32,
  @location(4) up: f32, // 0 at the ground, 1 at the top
}

@vertex
fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> VsOut {
  let t = tufts[i];
  let height = t.sizeCard.x;
  // corner of one quad: 2 triangles = (0,0) (1,0) (1,1) / (0,0) (1,1) (0,1), as (across, up)
  var corners = array<vec2f, 6>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0), vec2f(0.0, 0.0), vec2f(1.0, 1.0), vec2f(0.0, 1.0));
  let c = corners[v % 6u];
  let quad = v / 6u;
  let rosette = t.sizeCard.w > 0.5;
  var o: VsOut;
  if (!rosette && quad >= 3u) {
    o.clip = vec4f(0.0, 0.0, 0.0, 1.0); // a tuft has only 3 quads
    return o;
  }
  let angle = t.posYaw.w + f32(quad) * select(1.0471976, 1.2566371, rosette); // 60° (tuft) or 72° (rosette) apart
  let across = vec3f(cos(angle), 0.0, sin(angle));
  // up along the card: straight up (tuft), or leaning out away from the center (rosette frond)
  let outward = vec3f(-across.z, 0.0, across.x);
  let lean = select(0.0, 0.96, rosette); // ~55° from upright
  let along = normalize(vec3f(0.0, cos(lean), 0.0) + outward * sin(lean));
  let width = height * select(1.0, 0.55, rosette); // fronds are narrow pictures
  var world = t.posYaw.xyz + across * (c.x - 0.5) * width + along * c.y * height;
  // wind: the top sways, the base stays
  let time = frame.camPos.w;
  let phase = dot(t.posYaw.xz, vec2f(0.21, 0.17));
  let sway = (sin(time * 1.7 + phase) * 0.6 + sin(time * 3.1 + phase * 1.9) * 0.3) * c.y * c.y * height * 0.18;
  world += vec3f(0.8, 0.0, 0.6) * sway;

  o.world = world;
  o.clip = frame.viewProj * vec4f(world, 1.0);
  o.uv = vec2f(c.x, 1.0 - c.y);
  o.card = u32(t.sizeCard.y);
  o.brightness = t.sizeCard.z;
  o.up = c.y;
  return o;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4f {
  let a = textureSample(cardTex, cardSampler, in.uv, in.card);
  // coverage gets averaged away in small mip levels: push it up further down the mip chain (like object.wgsl)
  let size = vec2f(textureDimensions(cardTex));
  let d = max(length(dpdx(in.uv * size)), length(dpdy(in.uv * size)));
  let mip = max(log2(max(d, 1e-6)), 0.0);
  if (a.a * (1.0 + 0.35 * mip) < 0.5) {
    discard;
  }
  let albedo = pow(a.rgb, vec3f(2.2)) * in.brightness;
  let ao = mix(0.45, 0.95, in.up); // blades shade each other toward the base
  var color = shade(albedo, vec3f(0.0, 1.0, 0.0), ao, in.world, 1.0, vec3f(0.0));
  color = applyFog(color, in.world);
  return vec4f(toDisplay(color), 1.0);
}
