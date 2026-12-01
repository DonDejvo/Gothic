// Map background: the terrain as a shaded relief image (light from the north-west, color by height).

/**
 * @param {Float32Array} heights  size * size samples, 1 m apart
 * @param {number} size
 * @returns {HTMLCanvasElement} (size - 1) / 2 + 1 pixels per side (one pixel per 2 m)
 */
export function makeShade(heights, size) {
  const step = 2;
  const n = (size - 1) / step + 1;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  const img = ctx.createImageData(n, n);

  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < heights.length; i += 7) {
    lo = Math.min(lo, heights[i]);
    hi = Math.max(hi, heights[i]);
  }
  const range = Math.max(1, hi - lo);
  const H = (x, z) => heights[Math.min(size - 1, Math.max(0, z)) * size + Math.min(size - 1, Math.max(0, x))];
  // direction toward the light: north-west (-x, -z) and up
  const L = [-0.5, 0.7, -0.5];
  const ll = Math.hypot(...L);

  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = i * step;
      const z = j * step;
      const dx = (H(x + step, z) - H(x - step, z)) / (2 * step);
      const dz = (H(x, z + step) - H(x, z - step)) / (2 * step);
      const nl = Math.hypot(dx, 1, dz);
      const lambert = Math.max(0, (-dx * L[0] + L[1] - dz * L[2]) / (nl * ll));
      const t = (H(x, z) - lo) / range;
      // low = green-brown, high = light grey
      const r = 70 + 120 * t;
      const g = 82 + 100 * t;
      const b = 50 + 120 * t;
      const s = 0.35 + 0.75 * lambert;
      const o = (j * n + i) * 4;
      img.data[o] = r * s;
      img.data[o + 1] = g * s;
      img.data[o + 2] = b * s;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}
