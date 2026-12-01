#include "common/frame.wgsl"

// Distance fog that is thicker low down (valleys) and thinner up high (mountain tops).
//
// Fog density at height y: density * exp(-falloff * (y - baseHeight)).
// Along the line from the camera to the point, the average of that exponential has a closed form,
// so no ray marching is needed.
fn applyFog(color: vec3f, world: vec3f) -> vec3f {
  let toP = world - frame.camPos.xyz;
  let dist = length(toP);
  let falloff = frame.fog.y;

  var heightTerm = exp(-falloff * (frame.camPos.y - frame.fog.z));
  let k = falloff * toP.y;
  if (abs(k) > 1e-3) {
    heightTerm *= (1.0 - exp(-k)) / k;
  }
  let amount = clamp(1.0 - exp(-frame.fog.x * dist * heightTerm), 0.0, 1.0);

  // fog looking toward the sun is brighter and warmer
  let dir = toP / max(dist, 1e-4);
  let toSun = pow(max(dot(dir, frame.sunDir.xyz), 0.0), 8.0);
  let fogColor = mix(frame.skyHorizon.rgb, frame.sunColor.rgb * 0.4, toSun * 0.5);
  return mix(color, fogColor, amount);
}
