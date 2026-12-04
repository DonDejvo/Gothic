#include "common/frame.wgsl"
#include "common/objects.wgsl"

// One thread per candidate object (the CPU's BVH frustum walk picked the candidates).
// 1. Occlusion: the object's box (the same tight box the BVH uses: the model's box turned by any yaw,
//    scaled, placed) -> its rectangle on screen + its nearest depth. Not a box around the bounding sphere:
//    for a tall tree that reaches meters below the ground, into caves under it.
//    Pick the Hi-Z level where the rectangle covers at most 2 x 2 texels; if the object's nearest depth
//    is farther than the farthest depth stored there, something (terrain) is in front of all of it.
// 2. Visible: closer than the model's impostor distance -> its mesh: ALL its clusters go into the list of its
//    shading variant (3 lists = 3 draws for all models). One atomic add reserves room for all clusters at once,
//    then the thread writes (object << 12) | cluster for each. Farther -> the ONE impostor list (one entry per
//    object, one draw for all impostors). The atomic adds are the instance counts of the indirect draws.
//    The CPU never reads these counts (except the debug overlay, now and then).
// Objects farther than maxDistance (graphics setting) are dropped before the occlusion test.
//
// args: 5 u32 per draw: 0..2 = mesh draws (drawIndirect: vertex count 192, instance count = clusters, 0, 0),
//       3 = impostors (drawIndexedIndirect: 12 indices, instance count = objects, 0, 0, 0),
//       4 = statistics: objects drawn as meshes (not a draw).

struct CullParams {
  candidateCount: u32,
  mipCount: u32,
  occlusion: u32,     // 0 = skip the occlusion test (debug)
  lodScale: f32,      // multiplies the LOD distances (debug)
  screen: vec2f,      // render size in pixels
  impostorBase: u32,  // start of the one shared impostor list in `visible`
  impostorDraw: u32,  // its draw in `args` (3, after the 3 mesh draws)
  listBase: vec4<u32>, // start of each shading variant's cluster list in `visible`
  maxDistance: f32,   // graphics setting "object render distance": farther objects are not drawn
}

const STATS_SLOT = 4u;

@group(1) @binding(0) var<storage, read> instances: array<Instance>;
@group(1) @binding(1) var<storage, read> models: array<Model>;
@group(1) @binding(2) var<storage, read> candidates: array<u32>;
@group(1) @binding(3) var<storage, read_write> visible: array<u32>;
@group(1) @binding(4) var<storage, read_write> args: array<atomic<u32>>; // 5 u32 per draw, see above
@group(1) @binding(5) var hiz: texture_2d<f32>;
@group(1) @binding(6) var<uniform> prm: CullParams;
@group(1) @binding(7) var<storage, read_write> result: array<u32>; // per candidate: 1 mesh, 2 impostor, 3 hidden (debug boxes)

struct Box {
  lo: vec4f, // min xyz
  hi: vec4f, // max xyz
}
@group(1) @binding(8) var<storage, read> boxes: array<Box>; // per instance (BVH order), world space

fn occluded(b: Box) -> bool {
  var lo = vec2f(1e9);
  var hi = vec2f(-1e9);
  var nearest = 0.0; // reversed Z: bigger = nearer
  for (var k = 0u; k < 8u; k++) {
    let corner = select(b.lo.xyz, b.hi.xyz, vec3<bool>((k & 1u) != 0u, (k & 2u) != 0u, (k & 4u) != 0u));
    let clip = frame.viewProj * vec4f(corner, 1.0);
    if (clip.w < 0.05) {
      return false; // the box reaches behind the camera: keep it
    }
    let ndc = clip.xyz / clip.w;
    lo = min(lo, ndc.xy);
    hi = max(hi, ndc.xy);
    nearest = max(nearest, ndc.z);
  }
  // NDC (y up) -> texture coordinates (y down)
  let uv0 = clamp(vec2f(lo.x, -hi.y) * 0.5 + 0.5, vec2f(0.0), vec2f(1.0));
  let uv1 = clamp(vec2f(hi.x, -lo.y) * 0.5 + 0.5, vec2f(0.0), vec2f(1.0));
  let sizePx = (uv1 - uv0) * prm.screen;
  // level 0 texels are 2 px: level l texels are 2^(l+1) px
  var level = clamp(i32(ceil(log2(max(max(sizePx.x, sizePx.y), 1.0)))) - 1, 0, i32(prm.mipCount) - 1);
  var t0: vec2u;
  var t1: vec2u;
  for (var tries = 0; tries < 2; tries++) {
    // pixel -> texel: a level-l texel covers 2^(l+1) pixels (the last one also the leftover pixels: each level's
    // size is rounded down). (uv x the level's size undercounted at the far edge and missed the last texel.)
    let dims = vec2f(textureDimensions(hiz, level));
    let texelPx = f32(1u << u32(level + 1));
    t0 = vec2u(min(floor(uv0 * prm.screen / texelPx), dims - 1.0));
    t1 = vec2u(min(floor(uv1 * prm.screen / texelPx), dims - 1.0));
    if (all(t1 - t0 <= vec2u(1u)) || level == i32(prm.mipCount) - 1) {
      break;
    }
    level++;
  }
  var farthest = 1.0;
  for (var y = t0.y; y <= t1.y; y++) {
    for (var x = t0.x; x <= t1.x; x++) {
      farthest = min(farthest, textureLoad(hiz, vec2u(x, y), level).r);
    }
  }
  return nearest < farthest;
}

@compute @workgroup_size(64)
fn cull(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x + gid.y * 65535u * 64u;
  if (i >= prm.candidateCount) {
    return;
  }
  let index = candidates[i];
  let inst = instances[index];
  let m = models[inst.model];
  let c = inst.pos + rotateYaw(m.sphere.xyz * inst.scale, inst.yaw); // for the render / impostor distance
  let dist = distance(frame.camPos.xyz, c);
  if (dist > prm.maxDistance || (prm.occlusion != 0u && occluded(boxes[index]))) {
    result[i] = 3u;
    return;
  }
  let d = dist / prm.lodScale;
  if (d < m.lodDistances.x) {
    result[i] = 1u;
    let slot = atomicAdd(&args[m.shading * 5u + 1u], m.clusterCount);
    let start = prm.listBase[m.shading] + slot;
    for (var k = 0u; k < m.clusterCount; k++) {
      visible[start + k] = (index << CLUSTER_BITS) | k;
    }
    atomicAdd(&args[STATS_SLOT * 5u], 1u);
  } else {
    result[i] = 2u;
    let slot = atomicAdd(&args[prm.impostorDraw * 5u + 1u], 1u);
    visible[prm.impostorBase + slot] = index;
  }
}
