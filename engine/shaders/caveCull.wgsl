#include "common/frame.wgsl"

// Cave culling, one thread per cluster (64 triangles) of all caves (engine/render/cavePass.js). Two phases:
//   before this pass: the clusters visible LAST frame were drawn (with the terrain), and the Hi-Z pyramid was built
//   from that depth. So the cave's own walls hide what is behind them: from inside a cave, other caves, the far
//   parts of this cave and objects outside are hidden.
//   this pass: test every cluster (view frustum, render distance, Hi-Z). Visible -> the list for the NEXT frame's
//   first phase; visible but not drawn this frame yet (not visible last frame) -> the "late" list, drawn right
//   after this pass. So nothing pops in late: a cluster that comes into view is drawn the same frame.
// Each list's count is the instance count of its indirect draw (args: 4 u32 per list, drawIndirect).

struct Params {
  clusterCount: u32,
  mipCount: u32,
  occlusion: u32,     // 0 = skip the Hi-Z test (debug)
  writeList: u32,     // 0 or 1: the list for the next frame (the other one was drawn this frame)
  screen: vec2f,      // render size in pixels
  maxDistance: f32,   // meters
  capacity: u32,      // room per list (lists[k * capacity ..])
}

struct Box {
  lo: vec4f,
  hi: vec4f,
}

const LATE = 2u;

@group(1) @binding(0) var<storage, read> boxes: array<Box>;
@group(1) @binding(1) var<storage, read_write> flags: array<u32>; // 1 = visible last frame
@group(1) @binding(2) var<storage, read_write> lists: array<u32>;
@group(1) @binding(3) var<storage, read_write> args: array<atomic<u32>>;
@group(1) @binding(4) var hiz: texture_2d<f32>;
@group(1) @binding(5) var<uniform> prm: Params;

// 0 = visible, 1 = outside the view, 2 = hidden behind something (Hi-Z)
fn test(b: Box) -> u32 {
  var lo = vec2f(1e9);
  var hi = vec2f(-1e9);
  var nearest = 0.0; // reversed Z: bigger = nearer
  var outside = vec4<u32>(0u); // corners left / right / below / above the view
  var behind = 0u;
  for (var k = 0u; k < 8u; k++) {
    let corner = select(b.lo.xyz, b.hi.xyz, vec3<bool>((k & 1u) != 0u, (k & 2u) != 0u, (k & 4u) != 0u));
    let clip = frame.viewProj * vec4f(corner, 1.0);
    if (clip.w < 0.05) {
      behind++;
      continue;
    }
    outside += select(vec4<u32>(0u), vec4<u32>(1u), vec4<bool>((clip.x < -clip.w), (clip.x > clip.w), (clip.y < -clip.w), (clip.y > clip.w)));
    let ndc = clip.xyz / clip.w;
    lo = min(lo, ndc.xy);
    hi = max(hi, ndc.xy);
    nearest = max(nearest, ndc.z);
  }
  if (behind == 8u) {
    return 1u; // all of it behind the camera
  }
  if (behind > 0u) {
    return 0u; // reaches behind the camera (you are next to / inside it): keep it
  }
  if (any(outside == vec4<u32>(8u))) {
    return 1u; // all corners beyond one side of the view
  }
  if (prm.occlusion == 0u) {
    return 0u;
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
  return select(0u, 2u, nearest < farthest);
}

@compute @workgroup_size(64)
fn cull(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x + gid.y * 65535u * 64u;
  if (i >= prm.clusterCount) {
    return;
  }
  let b = boxes[i];
  // distance from the camera to the closest point of the box
  let cam = frame.camPos.xyz;
  let d = distance(clamp(cam, b.lo.xyz, b.hi.xyz), cam);
  let visible = d <= prm.maxDistance && test(b) == 0u;
  let was = flags[i] != 0u;
  flags[i] = select(0u, 1u, visible);
  if (!visible) {
    return;
  }
  let slot = atomicAdd(&args[prm.writeList * 4u + 1u], 1u);
  lists[prm.writeList * prm.capacity + slot] = i;
  if (!was) {
    let late = atomicAdd(&args[LATE * 4u + 1u], 1u);
    lists[LATE * prm.capacity + late] = i;
  }
}
