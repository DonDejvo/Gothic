// Shows a generated texture tiled (to check seams), lit by a light moving around it, or one of
// its channels on its own. We look straight down at the surface: screen right = +u, screen down = +v.

struct View {
  mode: u32,      // 0 lit, 1 albedo, 2 height, 3 normal, 4 roughness, 5 ambient occlusion
  tiling: f32,
  lightAngle: f32,
  lightHeight: f32, // light elevation above the surface, radians
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var texA: texture_2d<f32>;
@group(0) @binding(2) var texB: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) uv: vec2f,
}

@vertex
fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  var o: VsOut;
  o.clip = vec4f(p, 0.0, 1.0);
  o.uv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return o;
}

@fragment
fn fs(input: VsOut) -> @location(0) vec4f {
  let uv = input.uv * view.tiling;
  let a = textureSample(texA, samp, uv);
  let b = textureSample(texB, samp, uv);
  let nxy = b.rg * 2.0 - 1.0;
  let n = vec3f(nxy, sqrt(max(1.0 - dot(nxy, nxy), 0.0)));

  switch view.mode {
    case 1u: { return vec4f(a.rgb, 1.0); }
    case 2u: { return vec4f(vec3f(a.a), 1.0); }
    case 3u: { return vec4f(n * 0.5 + 0.5, 1.0); }
    case 4u: { return vec4f(vec3f(b.b), 1.0); }
    case 5u: { return vec4f(vec3f(b.a), 1.0); }
    default: {}
  }

  // albedo is stored gamma-encoded (sRGB): convert to linear for lighting, back at the end
  let albedo = pow(a.rgb, vec3f(2.2));
  let rough = b.b;
  let ao = b.a;
  let l = vec3f(cos(view.lightAngle) * cos(view.lightHeight), sin(view.lightAngle) * cos(view.lightHeight), sin(view.lightHeight));
  let hv = normalize(l + vec3f(0.0, 0.0, 1.0));
  let diffuse = max(dot(n, l), 0.0) * 2.2;
  let spec = pow(max(dot(n, hv), 0.0), mix(80.0, 4.0, rough)) * (1.0 - rough) * 0.6;
  let color = albedo * (diffuse + 0.3 * ao) + vec3f(spec);
  return vec4f(pow(color / (1.0 + color), vec3f(1.0 / 2.2)) * 1.25, 1.0);
}
