#include "common/frame.wgsl"

// Distance fog that is thicker low down (valleys) and thinner up high (mountain tops).
//
// Fog density at height y: density * exp(-falloff * (y - baseHeight)).
// Along the line from the camera to the point, the average of that exponential has a closed form,
// so no ray marching is needed.
// Under water (camera below a lake / river surface, frame.water.x = 1): instead of the air fog, a thick murky
// green: red light is absorbed first (things turn green-blue right away), and after ~15 m everything is the
// water's own color. Darker the deeper the camera is (less light reaches down).
const UNDERWATER_DENSITY = 0.14;

fn underwaterColor() -> vec3f {
  let light = frame.sunColor.rgb * max(frame.sunDir.y, 0.0) * 0.35 + mix(frame.skyHorizon.rgb, frame.skyZenith.rgb, 0.5) * 0.5;
  let deep = exp(-max(frame.water.y - frame.camPos.y, 0.0) * 0.08);
  return vec3f(0.05, 0.11, 0.08) * light * (0.35 + 0.65 * deep);
}

fn underwaterFog(color: vec3f, dist: f32) -> vec3f {
  let amount = 1.0 - exp(-dist * UNDERWATER_DENSITY);
  return mix(color * vec3f(0.45, 0.75, 0.7), underwaterColor(), amount);
}

// 0 -> 1 over the last 30% of the render distance (graphics setting, frame.debug.w): things fade fully into the
// fog before they stop being drawn.
fn renderEdge(dist: f32) -> f32 {
  let d = max(frame.debug.w, 1.0);
  return smoothstep(0.7 * d, d, dist);
}

fn applyFog(color: vec3f, world: vec3f) -> vec3f {
  if (frame.water.x > 0.5) {
    return underwaterFog(color, length(world - frame.camPos.xyz));
  }
  let toP = world - frame.camPos.xyz;
  let dist = length(toP);
  let falloff = frame.fog.y;

  var heightTerm = exp(-falloff * (frame.camPos.y - frame.fog.z));
  let k = falloff * toP.y;
  if (abs(k) > 1e-3) {
    heightTerm *= (1.0 - exp(-k)) / k;
  }
  var amount = clamp(1.0 - exp(-frame.fog.x * dist * heightTerm), 0.0, 1.0);
  // render distance (graphics setting): fade fully into the fog over its last 30%, so the end of the
  // drawn terrain is never a hard edge
  amount = max(amount, renderEdge(dist));

  // fog looking toward the sun is brighter and warmer
  let dir = toP / max(dist, 1e-4);
  let toSun = pow(max(dot(dir, frame.sunDir.xyz), 0.0), 8.0);
  let fogColor = mix(frame.skyHorizon.rgb, frame.sunColor.rgb * 0.4, toSun * 0.5);
  return mix(color, fogColor, amount);
}
