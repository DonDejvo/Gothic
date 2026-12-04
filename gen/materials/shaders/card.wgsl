// Alpha "cards": textures with cut-out shapes, put on flat quads in tree crowns and plants.
// Does NOT tile. The attach point is at the bottom middle of the image (where the card meets its
// branch / the ground); the shapes grow upward (toward the top of the image).
// Output alpha = coverage (soft over one pixel), height = thickness (for the normal map).
//
// P[0] = color.rgb, colorVariation
// P[1] = count (0..1), size (element length, fraction of the card), spread (0..1 fan width), bend (0..1)
// P[2] = stemColor.rgb, dryness
// P[3] = accentColor.rgb (flowers, reed heads, wheat ears), shape (0 needles, 1 leaves, 2 fern, 3 reeds, 4 grass,
//        5 flowers, 6 wheat)

var<private> best: f32;
var<private> alpha: f32;
var<private> col: vec3f;
var<private> px: f32;

// Adds one element: coverage 0..1 at this pixel, its height and color. The highest element wins the color.
fn put(cover: f32, h: f32, c: vec3f) {
  if (cover <= 0.0) {
    return;
  }
  alpha = max(alpha, cover);
  if (h > best) {
    best = h;
    col = c;
  }
}

fn coverage(halfWidth: f32, d: f32) -> f32 {
  return clamp((halfWidth - d) / px + 0.5, 0.0, 1.0);
}

fn bez(a: vec2f, c: vec2f, b: vec2f, t: f32) -> vec2f {
  let u = 1.0 - t;
  return u * u * a + 2.0 * u * t * c + t * t * b;
}

// distance to a quadratic curve (6 straight pieces) and where along it (0..1)
fn curveDist(p: vec2f, a: vec2f, c: vec2f, b: vec2f) -> vec2f {
  var r = vec2f(1e9, 0.0);
  var prev = a;
  for (var i = 1; i <= 6; i++) {
    let q = bez(a, c, b, f32(i) / 6.0);
    let s = segment(p, prev, q);
    if (s.x < r.x) {
      r = vec2f(s.x, (f32(i - 1) + s.y) / 6.0);
    }
    prev = q;
  }
  return r;
}

fn rot(v: vec2f, a: f32) -> vec2f {
  return vec2f(v.x * cos(a) - v.y * sin(a), v.x * sin(a) + v.y * cos(a));
}

// a leaf from `base` along `dir` (unit): pointed at both ends, widest a bit below the middle
fn leaf(p: vec2f, base: vec2f, dir: vec2f, len: f32, width: f32, c: vec3f, lift: f32) {
  let q = p - base;
  let l = dot(q, dir);
  if (l < 0.0 || l > len) {
    return;
  }
  let a = abs(dot(q, vec2f(-dir.y, dir.x)));
  let t = l / len;
  let hw = width * 0.5 * pow(sin(3.14159265 * pow(t, 0.8)), 0.75);
  let cover = coverage(hw, a);
  let dome = sqrt(max(1.0 - (a * a) / max(hw * hw, 1e-8), 0.0));
  let vein = 1.0 - 0.25 * (1.0 - smoothstep(0.0, px * 1.5, a));
  put(cover, lift + 0.25 * dome, c * (0.8 + 0.25 * dome) * vein);
}

// a tapered blade along a curve from root a (width w0) to tip b (width 0)
fn blade(p: vec2f, a: vec2f, c: vec2f, b: vec2f, w0: f32, colr: vec3f, lift: f32) -> vec2f {
  let d = curveDist(p, a, c, b);
  let hw = w0 * 0.5 * (1.0 - d.y);
  let cover = coverage(hw, d.x);
  let across = d.x / max(hw, 1e-6);
  put(cover, lift + 0.3 * d.y + 0.15 * (1.0 - across * across), colr * (0.75 + 0.4 * d.y));
  return d;
}

fn tint(base: vec3f, k: u32, salt: u32) -> vec3f {
  let variation = P[0].w;
  let dryness = P[2].w;
  var c = base * (1.0 + variation * (rnd(k, salt, 50u) * 2.0 - 1.0));
  let dry = step(1.0 - dryness, rnd(k, salt, 51u));
  return mix(c, vec3f(0.55, 0.42, 0.22), dry * 0.75);
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let p = uvOf(gid);
  px = 1.0 / f32(cfg.size);
  best = 0.0;
  alpha = 0.0;
  col = P[0].rgb;
  let count = P[1].x;
  let size = P[1].y;
  let spread = P[1].z;
  let bend = P[1].w;
  let stem = P[2].rgb;
  let accent = P[3].rgb;
  let shape = u32(P[3].w);
  let root = vec2f(0.5, 0.97);

  if (shape == 0u || shape == 1u) {
    // needles / leaves: several twigs fanning out from the attach point
    let twigs = select(2 + i32(count * 4.0), 3 + i32(count * 6.0), shape == 0u);
    for (var k = 0; k < twigs; k++) {
      let ku = u32(k);
      let f = select(0.5, f32(k) / f32(twigs - 1), twigs > 1);
      let ang = (f - 0.5) * spread * 2.4 + (rnd(ku, 1u, 1u) - 0.5) * 0.3;
      let len = 0.55 + 0.35 * rnd(ku, 1u, 2u);
      let dir = vec2f(sin(ang), -cos(ang));
      var tip = root + dir * len;
      tip.y += bend * 0.3 * len * abs(dir.x); // side twigs sag
      let ctrl = root + dir * len * 0.55;
      let reach = select(size * 0.55, size, shape == 0u) + 0.02;
      let d = curveDist(p, root, ctrl, tip);
      if (d.x > reach) {
        continue;
      }
      put(coverage(0.006 * (1.0 - 0.6 * d.y), d.x), 0.35, stem); // the twig itself
      if (shape == 0u) {
        // needles in pairs along the twig, shorter toward the tip
        for (var j = 0; j < 40; j++) {
          let ju = u32(j);
          let t = 0.04 + 0.95 * (f32(j) + 0.5) / 40.0;
          let at = bez(root, ctrl, tip, t);
          let tangent = normalize(bez(root, ctrl, tip, min(t + 0.02, 1.0)) - at + vec2f(0.0, -1e-4));
          let side = select(-1.0, 1.0, (j & 1) == 0);
          let ndir = rot(tangent, side * (0.55 + 0.35 * rnd(ku, ju, 3u)));
          let nlen = size * (0.7 + 0.3 * rnd(ku, ju, 4u)) * (1.0 - 0.45 * t * t);
          _ = blade(p, at, at + ndir * nlen * 0.5, at + ndir * nlen, 0.011, tint(P[0].rgb, ku * 64u + ju, 5u), 0.45 + 0.1 * rnd(ku, ju, 6u));
        }
      } else {
        // leaves alternating along the twig, one at the tip
        for (var j = 0; j < 7; j++) {
          let ju = u32(j);
          let t = select(0.25 + 0.65 * f32(j) / 6.0, 1.0, j == 6);
          let at = bez(root, ctrl, tip, min(t, 0.999));
          let tangent = normalize(bez(root, ctrl, tip, min(t + 0.02, 1.0)) - bez(root, ctrl, tip, max(t - 0.02, 0.0)) + vec2f(0.0, -1e-4));
          let side = select(-1.0, 1.0, (j & 1) == 0);
          let ldir = select(rot(tangent, side * (0.7 + 0.5 * rnd(ku, ju, 7u))), tangent, j == 6);
          let llen = size * 0.5 * (0.8 + 0.4 * rnd(ku, ju, 8u));
          leaf(p, at, ldir, llen, llen * 0.5, tint(P[0].rgb, ku * 64u + ju, 9u), 0.5 + 0.1 * rnd(ku, ju, 10u));
        }
      }
    }
  } else if (shape == 2u) {
    // fern frond: a curved stem with leaflets on both sides, shrinking toward the tip
    let tip = vec2f(0.5 + bend * 0.3, 0.04 + bend * 0.15);
    let ctrl = vec2f(0.5, 0.35);
    let d = curveDist(p, root, ctrl, tip);
    put(coverage(0.008 * (1.0 - 0.7 * d.y), d.x), 0.4, stem);
    let pairs = 10 + i32(count * 14.0);
    for (var j = 0; j < pairs; j++) {
      let ju = u32(j);
      let t = 0.12 + 0.86 * f32(j) / f32(pairs);
      let at = bez(root, ctrl, tip, t);
      let tangent = normalize(bez(root, ctrl, tip, min(t + 0.02, 1.0)) - at);
      let llen = size * 0.55 * pow(1.0 - t, 0.6) * (0.9 + 0.2 * rnd(ju, 0u, 11u)) * (0.5 + spread);
      for (var s = 0; s < 2; s++) {
        let side = select(-1.0, 1.0, s == 0);
        let ldir = rot(tangent, side * 1.15);
        leaf(p, at, ldir, llen, llen * 0.32, tint(P[0].rgb, ju * 2u + u32(s), 12u), 0.5);
      }
    }
  } else if (shape == 6u) {
    // wheat: thin upright stalks, each with an ear at the top: kernels in two rows + awns (bristles) above it
    let stalks = 8 + i32(count * 18.0);
    for (var k = 0; k < stalks; k++) {
      let ku = u32(k);
      let x0 = 0.5 + (rnd(ku, 4u, 30u) - 0.5) * spread * 0.8;
      let height = 0.55 + 0.35 * rnd(ku, 4u, 31u);
      let lean = (rnd(ku, 4u, 32u) - 0.5) * bend * 0.4;
      let a = vec2f(x0, 0.99);
      let b = vec2f(x0 + lean, 0.99 - height);
      let c = vec2f(x0 + lean * 0.15, 0.99 - height * 0.5);
      let stalkColor = tint(P[0].rgb, ku, 33u);
      // the stalk: thin, nearly constant width
      let d = curveDist(p, a, c, b);
      put(coverage(0.0045 * (1.0 - 0.3 * d.y), d.x), 0.35 + 0.2 * d.y, stalkColor * (0.8 + 0.3 * d.y));
      // the ear: around the stalk's tip, kernels alternating left / right
      let earLen = size * 0.3 * (0.8 + 0.4 * rnd(ku, 4u, 34u));
      let dir = normalize(b - c);
      let side = vec2f(-dir.y, dir.x);
      let start = b - dir * earLen * 0.6;
      for (var j = 0; j < 9; j++) {
        let ju = u32(j);
        let t = f32(j) / 8.0;
        let at = start + dir * earLen * t;
        let s = select(-1.0, 1.0, (j & 1) == 0);
        let kd = side * s * earLen * 0.07 * (1.0 - 0.5 * t);
        let q = p - (at + kd);
        let e = length(vec2f(dot(q, dir) / (earLen * 0.09), dot(q, side) / (earLen * 0.05)));
        put(clamp((1.0 - e) * earLen * 0.05 / px + 0.5, 0.0, 1.0), 0.6 + 0.1 * t, accent * (0.8 + 0.25 * rnd(ku, ju, 35u)) * (0.85 + 0.15 * (1.0 - min(e, 1.0))));
      }
      // awns: a few long thin bristles from the ear's top
      for (var j = 0; j < 4; j++) {
        let ju = u32(j);
        let ap = start + dir * earLen * (0.5 + 0.12 * f32(j));
        let adir = rot(dir, (rnd(ku, ju, 36u) - 0.5) * 0.5);
        put(coverage(0.0015, segment(p, ap, ap + adir * earLen * 0.9).x), 0.5, accent * 1.1);
      }
    }
  } else {
    // reeds / grass / flowers: blades from the bottom
    let reeds = shape == 3u;
    var blades = select(10 + i32(count * 40.0), 6 + i32(count * 14.0), reeds);
    if (shape == 5u) {
      blades = 8 + i32(count * 16.0);
    }
    for (var k = 0; k < blades; k++) {
      let ku = u32(k);
      let x0 = 0.5 + (rnd(ku, 2u, 13u) - 0.5) * spread * select(0.8, 0.5, reeds);
      let height = select(0.3 + 0.65 * rnd(ku, 2u, 14u), 0.6 + 0.35 * rnd(ku, 2u, 14u), reeds);
      let lean = (rnd(ku, 2u, 15u) - 0.5) * bend * 0.6;
      let a = vec2f(x0, 0.99);
      let b = vec2f(x0 + lean, 0.99 - height);
      let c = vec2f(x0 + lean * 0.2, 0.99 - height * 0.5);
      let w = size * select(0.05, 0.09, reeds) * (0.7 + 0.6 * rnd(ku, 2u, 16u));
      _ = blade(p, a, c, b, w, tint(P[0].rgb, ku, 17u), 0.4 + 0.2 * rnd(ku, 2u, 18u));
      if (reeds && rnd(ku, 2u, 19u) < 0.3) {
        // cattail head on the upper part: a slim rounded spindle (width follows an ellipse along the head, so
        // both ends are round, not a flat-ended block), slightly mottled
        let d = curveDist(p, a, c, b);
        let t = (d.y - 0.75) / 0.12; // -1..1 along the head
        let r = w * 0.22 * sqrt(max(1.0 - t * t, 0.0));
        let mottle = 0.85 + 0.3 * n01(fbm(p * 3.0, 24, 2, 21u));
        put(coverage(r, d.x), 0.9, accent * (0.8 + 0.25 * rnd(ku, 2u, 20u)) * mottle);
      }
    }
    if (shape == 5u) {
      // flower heads: 5 petals around a yellow center
      let heads = 2 + i32(count * 5.0);
      for (var k = 0; k < heads; k++) {
        let ku = u32(k);
        let c = vec2f(0.2 + 0.6 * rnd(ku, 3u, 21u), 0.15 + 0.45 * rnd(ku, 3u, 22u));
        put(coverage(0.006, segment(p, vec2f(c.x, 0.99), c).x), 0.3, stem); // stalk
        let r = size * 0.09 * (0.8 + 0.4 * rnd(ku, 3u, 23u));
        for (var s = 0; s < 5; s++) {
          let a = f32(s) * 1.2566 + rnd(ku, 3u, 24u) * 6.28;
          leaf(p, c, vec2f(cos(a), sin(a)), r * 1.6, r * 0.9, accent * (0.85 + 0.3 * rnd(ku, u32(s), 25u)), 0.7);
        }
        put(coverage(r * 0.35, length(p - c)), 0.95, vec3f(0.85, 0.7, 0.2));
      }
    }
  }
  writeCard(gid, col, best, 0.7, alpha);
}
