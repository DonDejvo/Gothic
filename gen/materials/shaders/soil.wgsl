// P[0] = baseColor.rgb, colorVariation
// P[1] = debrisAmount, moss, wetness, debris type (index into DEBRIS in schemas.js)
// P[2] = mossColor.rgb

const NEEDLES = 1;
const LEAVES = 2;
const PEBBLES = 3;
const CRACKS = 4;
const RUTS = 5;
const PUDDLES = 6;
const FURROWS = 7;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= cfg.size || gid.y >= cfg.size) {
    return;
  }
  let uv = uvOf(gid);
  let base = P[0].rgb;
  let variation = P[0].w;
  let amount = P[1].x;
  let moss = P[1].y;
  let wet = P[1].z;
  let debris = i32(P[1].w + 0.5);

  let grain = n01(fbm(uv, 64, 2, 4u));
  var h = 0.45 + 0.2 * fbm(uv, 4, 4, 1u) + 0.08 * fbm(uv, 32, 2, 2u);
  var col = base * (1.0 + variation * fbm(uv, 6, 4, 3u)) * (0.85 + 0.3 * grain);
  var rough = 0.9;

  if (debris == NEEDLES) {
    // patches of near-black humus between the needles
    let humus = smoothstep(0.1, 0.45, fbm(uv, 5, 4, 30u));
    col *= 1.0 - 0.55 * humus;
    h -= 0.05 * humus;
    // thin short lines lying flat, in random directions
    for (var layer = 0; layer < 3; layer++) {
      let cells = 18 + layer * 10;
      let p = uv * f32(cells);
      let ic = vec2<i32>(floor(p));
      let salt = 200u + u32(layer) * 16u;
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          let c = ic + vec2<i32>(dx, dy);
          let w = wrapCell(c, cells);
          if (rnd(w.x, w.y, salt) > amount) {
            continue;
          }
          let root = vec2f(c) + vec2f(rnd(w.x, w.y, salt + 1u), rnd(w.x, w.y, salt + 2u));
          let ang = rnd(w.x, w.y, salt + 3u) * 6.2831853;
          let tip = root + vec2f(cos(ang), sin(ang)) * 0.03 * f32(cells);
          let s = segment(p, root, tip);
          if (s.x < 0.0025 * f32(cells)) {
            let nh = h + 0.05 + 0.02 * f32(layer);
            if (nh > h) {
              h = nh;
              // needles: the ground's own color, a bit lighter and warmer (old ones darker), never bright orange
              col = base * vec3f(1.25, 1.1, 0.9) * mix(1.5, 0.9, rnd(w.x, w.y, salt + 4u));
              rough = 0.8;
            }
          }
        }
      }
    }
  } else if (debris == LEAVES) {
    // ellipses with a random rotation, one per Worley cell
    let w = worley(uv, 14, 0.9, 20u);
    if (rnd(w.id.x, w.id.y, 21u) < amount) {
      let ang = rnd(w.id.x, w.id.y, 22u) * 6.2831853;
      let rel = uv * 14.0 - w.center;
      let q = vec2f(cos(ang) * rel.x + sin(ang) * rel.y, -sin(ang) * rel.x + cos(ang) * rel.y);
      let size = 0.35 + 0.2 * rnd(w.id.x, w.id.y, 23u);
      let e = (q.x * q.x) / (size * size) + (q.y * q.y) / (size * size * 0.25);
      if (e < 1.0) {
        let pick = rnd(w.id.x, w.id.y, 24u);
        var leaf = vec3f(0.45, 0.28, 0.12);
        if (pick > 0.66) {
          leaf = vec3f(0.6, 0.36, 0.12);
        } else if (pick > 0.33) {
          leaf = vec3f(0.4, 0.38, 0.16);
        }
        let vein = 1.0 - 0.25 * (1.0 - smoothstep(0.0, 0.02, abs(q.y)));
        h = max(h, 0.6 + 0.15 * (1.0 - e));
        col = leaf * (0.85 + 0.3 * grain) * vein;
        rough = 0.7;
      }
    }
  } else if (debris == PEBBLES) {
    let w = worley(uv, 28, 0.8, 30u);
    let rad = 0.25 + 0.2 * rnd(w.id.x, w.id.y, 31u);
    if (rnd(w.id.x, w.id.y, 32u) < amount && w.f1 < rad) {
      let t = w.f1 / rad;
      let dome = sqrt(1.0 - t * t);
      h = max(h, 0.55 + 0.3 * dome);
      col = mix(base, vec3f(0.52, 0.5, 0.47), 0.6) * (0.8 + 0.4 * rnd(w.id.x, w.id.y, 33u)) * (0.85 + 0.15 * dome);
      rough = 0.65;
    }
  } else if (debris == CRACKS) {
    let w = worley(uv, 9, 0.9, 40u);
    let crack = 1.0 - smoothstep(0.0, 0.02 + 0.08 * amount, w.f2 - w.f1);
    h -= crack * 0.3;
    col *= 1.0 - crack * 0.5;
  } else if (debris == RUTS) {
    // two wheel tracks running along v (they tile along v; across u they sit at 0.3 and 0.7)
    let x = uv.x + fbm(uv, 2, 3, 50u) * 0.03;
    let a = (x - 0.3) / 0.05;
    let b = (x - 0.7) / 0.05;
    let rut = exp(-a * a) + exp(-b * b);
    h -= rut * 0.25 * amount;
    col *= 1.0 - rut * 0.25 * amount;
  } else if (debris == FURROWS) {
    // plowed field: ridges along v (8 per texture: they tile), clods on the ridges, straw stubble in the furrows
    let x = uv.x * 8.0 + fbm(uv, 3, 3, 80u) * 0.15;
    let ridge = 0.5 + 0.5 * cos(x * 6.2831853); // 1 on top of a ridge, 0 in a furrow
    h += (ridge - 0.5) * 0.4 * amount;
    col *= 1.0 - (1.0 - ridge) * 0.3 * amount;
    let clod = worley(uv, 48, 0.9, 81u);
    let lump = (1.0 - smoothstep(0.15, 0.45, clod.f1)) * ridge;
    h += lump * 0.06;
    col *= 1.0 + lump * 0.1;
    // stubble: short pale stalk stumps in the furrows
    let s = worley(uv, 64, 0.7, 82u);
    if (rnd(s.id.x, s.id.y, 83u) < amount * (1.0 - ridge) && s.f1 < 0.12) {
      col = vec3f(0.62, 0.52, 0.3) * (0.8 + 0.3 * rnd(s.id.x, s.id.y, 84u));
      h += 0.12;
      rough = 0.8;
    }
  } else if (debris == PUDDLES) {
    // amount 0.5 -> roughly a fifth of the area is water
    let m = smoothstep(0.66 - amount * 0.16, 0.69 - amount * 0.16, n01(fbm(uv, 4, 5, 60u)));
    h = mix(h, 0.35, m);
    col = mix(col, col * 0.4, m);
    rough = mix(rough, 0.08, m);
  }

  if (moss > 0.0) {
    let m = smoothstep(0.5, 0.65, n01(fbm(uv, 5, 4, 70u)) + (moss - 0.5) * 0.6);
    col = mix(col, P[2].rgb * (0.75 + 0.5 * grain), m);
    h += m * 0.04 * grain;
    rough = mix(rough, 0.95, m);
  }
  col *= 1.0 - wet * 0.35;
  rough *= 1.0 - wet * 0.6;
  writeOut(gid, col, h, rough);
}
