// Terrain textures for the game: every splat layer's albedo and normal image, loaded into two
// texture arrays (one layer per texture, same index as in the splat map), with mipmaps.
//
// A missing or broken image doesn't stop anything: that layer is filled with its fallback color
// (the color of the terrain type that uses it), so the region still shows in the right color.

import { generateMipmaps, mipCount } from '../gpu/mipmaps.js';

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
 * @property {GPUTexture} albedo   2D array, rgba8unorm, sRGB-encoded color + height in alpha
 * @property {GPUTexture} normal   2D array, rgba8unorm, normal xy + roughness + AO
 * @property {Float32Array} colors 4 floats per layer (sRGB 0..1), MAX_LAYERS entries
 * @property {number} tileMeters   one texture repeat covers this many meters
 * @property {string[]} missing    layer ids that fell back to their color
 */

/**
 * @param {GPUDevice} device
 * @param {{ layers: LayerInfo[], size: number, height?: number, tileMeters: number, maxLayers?: number }} info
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
  const size = info.size;
  const height = info.height ?? size;
  const make = (label) =>
    device.createTexture({
      label,
      size: [size, height, count],
      format: 'rgba8unorm',
      mipLevelCount: mipCount(Math.max(size, height)),
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
  const albedo = make('terrain albedo array');
  const normal = make('terrain normal array');

  const colors = new Float32Array(MAX_LAYERS * 4).fill(0.5);
  const missing = [];
  await Promise.all(
    layers.map(async (layer, i) => {
      const rgb = hexToRgb(layer.color);
      if (i < MAX_LAYERS) colors.set([...rgb, 1], i * 4);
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
