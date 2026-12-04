// Terrain textures for the game: every splat layer's albedo and normal image, loaded into two
// texture arrays (one layer per texture, same index as in the splat map), with mipmaps.
//
// Compressed when possible: if every layer has its .ktx2 files (next to the PNGs, written by the tools), the
// arrays are made of those, in the compressed format the GPU reads (engine/gpu/ktx2.js: 1 byte per texel instead
// of 4, mipmaps from the file). Otherwise (older exports, a missing file) the PNGs, uncompressed.
//
// A missing or broken image doesn't stop anything: that layer is filled with its fallback color
// (the color of the terrain type that uses it), so the region still shows in the right color.

import { generateMipmaps, mipCount } from '../gpu/mipmaps.js';
import { fetchKtx2, transcodeKtx2 } from '../gpu/ktx2.js';

/** Terrain layers (the terrain shader's color table has this many entries). */
export const MAX_LAYERS = 32;

/**
 * @typedef {object} LayerInfo
 * @property {string} id
 * @property {string} color    "#rrggbb" fallback color
 * @property {string} albedo   path relative to /assets/
 * @property {string} normal
 */

/**
 * @typedef {object} TerrainSurface
 * @property {GPUTexture} albedo   2D array, rgba8unorm or compressed, sRGB-encoded color + height in alpha
 * @property {GPUTexture} normal   2D array, rgba8unorm or compressed, normal xy + roughness + AO
 * @property {Float32Array} colors 4 floats per layer (sRGB 0..1), MAX_LAYERS entries
 * @property {number} tileMeters   one texture repeat covers this many meters
 * @property {string[]} missing    layer ids that fell back to their color
 */

/**
 * @param {GPUDevice} device
 * @param {{ layers: LayerInfo[], size: number, height?: number, tileMeters: number, maxLayers?: number, name?: string, skipMips?: number }} info
 *   name: what the arrays are for, in their GPU labels (default 'terrain')
 *   skipMips: leave out this many top mip levels (graphics "texture quality": 1 = half width and height = 1/4 of
 *   the memory, 2 = 1/16); the pictures just come in smaller, shaders don't care
 *   size = width (and height, unless `height` is given)
 *   maxLayers: default 32 (terrain); object textures and impostor atlases pass more (WebGPU allows 256)
 * @param {string} [baseUrl]
 * @returns {Promise<TerrainSurface>}
 */
export async function loadTerrainSurface(device, info, baseUrl = '/assets/') {
  const limit = info.maxLayers ?? MAX_LAYERS;
  if (info.layers.length > limit) console.warn(`only ${limit} texture layers fit, ${info.layers.length - limit} dropped`);
  const layers = info.layers.slice(0, limit);
  const count = Math.max(1, layers.length);
  // with skipped mips everything is that much smaller (never below 4 px: compressed blocks are 4 x 4)
  let skip = Math.max(0, Math.floor(info.skipMips ?? 0));
  while (skip > 0 && Math.min(info.size, info.height ?? info.size) >> skip < 4) skip--;
  const size = info.size >> skip;
  const height = (info.height ?? info.size) >> skip;
  const name = info.name ?? 'terrain';
  const colors = new Float32Array(MAX_LAYERS * 4).fill(0.5);
  layers.forEach((layer, i) => i < MAX_LAYERS && colors.set([...hexToRgb(layer.color), 1], i * 4));
  const compressed = layers.length ? await loadCompressed(device, layers, size, height, baseUrl, name, skip) : null;
  if (compressed) return { ...compressed, colors, tileMeters: info.tileMeters, missing: [] };

  const make = (label) =>
    device.createTexture({
      label,
      size: [size, height, count],
      format: 'rgba8unorm',
      mipLevelCount: mipCount(Math.max(size, height)),
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
  const albedo = make(`${name} albedo array`);
  const normal = make(`${name} normal array`);

  const missing = [];
  await Promise.all(
    layers.map(async (layer, i) => {
      const rgb = hexToRgb(layer.color);
      const [a, n] = await Promise.all([loadBitmap(baseUrl + layer.albedo, size, height), loadBitmap(baseUrl + layer.normal, size, height)]);
      if (a && n) {
        copyBitmap(device, a, albedo, i, size, height);
        copyBitmap(device, n, normal, i, size, height);
      } else {
        missing.push(layer.id);
        fillLayer(device, albedo, i, size, height, [...rgb.map((c) => Math.round(c * 255)), 128]); // color + medium height
        fillLayer(device, normal, i, size, height, [128, 128, 200, 255]); // flat normal, rough, no occlusion
      }
    }),
  );
  if (layers.length === 0) {
    fillLayer(device, albedo, 0, size, height, [128, 128, 128, 128]);
    fillLayer(device, normal, 0, size, height, [128, 128, 200, 255]);
  }
  generateMipmaps(device, albedo);
  generateMipmaps(device, normal);
  if (missing.length) console.warn(`terrain textures missing, showing their region color instead: ${missing.join(', ')}`);
  return { albedo, normal, colors, tileMeters: info.tileMeters, missing };
}

/**
 * Both arrays from the layers' .ktx2 files (the PNG path name with .ktx2), or null when any file is missing or
 * doesn't fit (other size): then the caller uses the PNGs.
 * @returns {Promise<{ albedo: GPUTexture, normal: GPUTexture } | null>}
 */
async function loadCompressed(device, layers, size, height, baseUrl, name, skip) {
  const ktx = (path) => baseUrl + path.replace(/\.png$/, '.ktx2');
  const files = await Promise.all(layers.flatMap((l) => [fetchKtx2(ktx(l.albedo)), fetchKtx2(ktx(l.normal))]));
  if (files.some((f) => !f)) return null;
  const images = [];
  for (const f of files) images.push(await transcodeKtx2(device, /** @type {ArrayBuffer} */ (f), skip));
  if (images.some((im) => !im || im.width !== size || im.height !== height)) {
    console.warn(`${name}: some .ktx2 files are missing or a different size, using the PNGs (export the textures again)`);
    return null;
  }
  const all = /** @type {import('../gpu/ktx2.js').Ktx2Image[]} */ (images);
  const levels = Math.min(...all.map((im) => im.levels.length));
  const make = (label) =>
    device.createTexture({
      label,
      size: [size, height, layers.length],
      format: all[0].format,
      mipLevelCount: levels,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
  const albedo = make(`${name} albedo array`);
  const normal = make(`${name} normal array`);
  all.forEach((im, k) => {
    const texture = k % 2 === 0 ? albedo : normal;
    const layer = k >> 1;
    for (let l = 0; l < levels; l++) {
      const lv = im.levels[l];
      device.queue.writeTexture({ texture, mipLevel: l, origin: [0, 0, layer] }, lv.data, { bytesPerRow: lv.bytesPerRow, rowsPerImage: lv.rows }, [lv.width, lv.height, 1]);
    }
  });
  return { albedo, normal };
}

/** Decode a PNG exactly (no alpha premultiplication: alpha holds data), scaled to size x size. */
async function loadBitmap(url, size, height = size) {
  try {
    const res = await fetch(url);
    if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return null;
    return await createImageBitmap(await res.blob(), {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
      resizeWidth: size,
      resizeHeight: height,
      resizeQuality: 'high',
    });
  } catch {
    return null;
  }
}

function copyBitmap(device, bitmap, texture, layer, size, height) {
  device.queue.copyExternalImageToTexture({ source: bitmap }, { texture, origin: [0, 0, layer], premultipliedAlpha: false }, [size, height]);
  bitmap.close();
}

function fillLayer(device, texture, layer, size, height, rgba) {
  const data = new Uint8Array(size * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(rgba, i);
  device.queue.writeTexture({ texture, origin: [0, 0, layer] }, data, { bytesPerRow: size * 4 }, [size, height]);
}

function hexToRgb(hex) {
  const v = parseInt(String(hex ?? '#808080').slice(1), 16);
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
}
