// Cheap value noise for color variation (placeholder until real terrain textures exist).

fn hash2(p: vec2f) -> f32 {
  let q = vec2<u32>(vec2<i32>(floor(p)));
  var h = (q.x * 1597334677u) ^ (q.y * 3812015801u);
  h = h * 0x9E3779B1u;
  h = h ^ (h >> 16u);
  h = h * 0x85EBCA6Bu;
  h = h ^ (h >> 13u);
  return f32(h) / 4294967295.0;
}

// Random value at each integer grid point, smoothly blended in between. Result 0..1.
fn valueNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = p - i;
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash2(i);
  let b = hash2(i + vec2f(1.0, 0.0));
  let c = hash2(i + vec2f(0.0, 1.0));
  let d = hash2(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Several layers of noise, each twice as fine and half as strong. Result 0..1.
fn fbm(p: vec2f) -> f32 {
  var sum = 0.0;
  var amp = 0.5;
  var q = p;
  for (var i = 0; i < 4; i++) {
    sum += valueNoise(q) * amp;
    q = q * 2.03 + vec2f(17.0, 31.0);
    amp *= 0.5;
  }
  return sum / 0.9375;
}
