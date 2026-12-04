// Compressed textures: .ktx2 files (Basis Universal "UASTC", written by the tools) turned at load time into the
// compressed GPU format this device reads (the GPU keeps them compressed in memory and decodes 4x4 blocks
// while sampling: 1 byte per texel instead of 4).
//
//   ASTC 4x4  phones (iPhone, most Android)          feature 'texture-compression-astc'
//   BC7       desktop GPUs                           feature 'texture-compression-bc'
//   ETC2 RGBA older Android                          feature 'texture-compression-etc2'
//   none of them: plain RGBA (4 bytes per texel, like a PNG)
//
// The conversion ("transcoding") is done by the official Basis Universal transcoder (WebAssembly, ~0.5 MB,
// engine/vendor/basis/, Apache-2.0), loaded the first time a .ktx2 file is used.

import transcoderSource from '../vendor/basis/basis_transcoder.js?raw';
import transcoderWasmUrl from '../vendor/basis/basis_transcoder.wasm?url';

/** GPU format (and Basis target number, transcoder_texture_format) per device feature, best first. */
const TARGETS = [
  { feature: 'texture-compression-astc', format: 'astc-4x4-unorm', basis: 10, blockBytes: 16 },
  { feature: 'texture-compression-bc', format: 'bc7-rgba-unorm', basis: 6, blockBytes: 16 },
  { feature: 'texture-compression-etc2', format: 'etc2-rgba8unorm', basis: 1, blockBytes: 16 },
];
const RGBA32 = { feature: '', format: 'rgba8unorm', basis: 13, blockBytes: 0 };

/** The device features to request (device.js asks for the ones the adapter has). */
export const COMPRESSION_FEATURES = TARGETS.map((t) => t.feature);

/** @type {Promise<any> | null} */
let basisPromise = null;

/** The transcoder module (loaded once). */
function basis() {
  basisPromise ??= (async () => {
    // an Emscripten script that defines `var BASIS = ...`: run it and take that factory
    const factory = new Function(`${transcoderSource}\nreturn BASIS;`)();
    const wasmBinary = await (await fetch(transcoderWasmUrl)).arrayBuffer();
    const module = await factory({ wasmBinary });
    module.initializeBasis();
    return module;
  })();
  return basisPromise;
}

/**
 * The compressed format this device reads (the first of ASTC, BC7, ETC2 it has), or plain RGBA.
 * @param {GPUDevice} device
 */
export function pickTarget(device) {
  return TARGETS.find((t) => device.features.has(t.feature)) ?? RGBA32;
}

/**
 * @typedef {object} Ktx2Image
 * @property {number} width
 * @property {number} height
 * @property {GPUTextureFormat} format
 * @property {{ width: number, height: number, data: Uint8Array, bytesPerRow: number, rows: number }[]} levels  mip 0 first
 */

/**
 * Transcode one .ktx2 file (2D, one layer) for the device. null if the file is not a valid KTX2.
 * @param {GPUDevice} device
 * @param {ArrayBuffer} bytes
 * @param {number} [firstLevel]  skip this many top mip levels (texture quality setting): width / height are then the
 *   size of that level, `levels` start there
 * @returns {Promise<Ktx2Image | null>}
 */
export async function transcodeKtx2(device, bytes, firstLevel = 0) {
  const module = await basis();
  const target = pickTarget(device);
  const file = new module.KTX2File(new Uint8Array(bytes));
  try {
    if (!file.isValid() || !file.startTranscoding()) return null;
    const first = Math.min(firstLevel, file.getLevels() - 1);
    const width = Math.max(1, file.getWidth() >> first);
    const height = Math.max(1, file.getHeight() >> first);
    const levels = [];
    for (let l = first; l < file.getLevels(); l++) {
      const w = Math.max(1, width >> (l - first));
      const h = Math.max(1, height >> (l - first));
      const size = file.getImageTranscodedSizeInBytes(l, 0, 0, target.basis);
      const data = new Uint8Array(size);
      if (!file.transcodeImage(data, l, 0, 0, target.basis, 0, -1, -1)) return null;
      const blocksX = Math.ceil(w / 4);
      const blocksY = Math.ceil(h / 4);
      levels.push(
        target.blockBytes
          ? { width: blocksX * 4, height: blocksY * 4, data, bytesPerRow: blocksX * target.blockBytes, rows: blocksY }
          : { width: w, height: h, data, bytesPerRow: w * 4, rows: h },
      );
    }
    return { width, height, format: /** @type {GPUTextureFormat} */ (target.format), levels };
  } finally {
    file.close();
    file.delete();
  }
}

/** A .ktx2 file of the project, or null when missing. */
export async function fetchKtx2(url) {
  const res = await fetch(url).catch(() => null);
  if (!res?.ok || (res.headers.get('content-type') ?? '').includes('html')) return null;
  return res.arrayBuffer();
}
