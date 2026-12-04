// Tools: RGBA pixels -> .ktx2 file (Basis Universal UASTC, zstd-packed, all mipmaps), next to each exported PNG.
// The game turns it into the GPU's compressed format at load time (engine/gpu/ktx2.js). Encoder: the official
// Basis Universal encoder (WebAssembly, ~3 MB, Apache-2.0) from the `ktx2-encoder` package; tools only.
//
// UASTC (not ETC1S): high quality, transcodes to ASTC / BC7 / ETC2 well; good for normal maps and packed data.
// The pixels are taken as plain numbers (not sRGB): our shaders decode the color themselves, and the alpha /
// blue channels hold data (height, roughness, ambient occlusion), so mipmaps are plain averages, like before.

import { encodeToKTX2 } from 'ktx2-encoder';
import wasmUrl from '../node_modules/ktx2-encoder/dist/basis/basis_encoder.wasm?url';

/** Bump when the .ktx2 output changes (part of the texture / impostor generator tags: re-export). */
export const KTX2_VERSION = 'ktx2@1';

/**
 * @param {Uint8Array} rgba  width * height * 4 bytes, top row first
 * @param {number} width     multiple of 4
 * @param {number} height    multiple of 4
 * @returns {Promise<Uint8Array>} the .ktx2 file
 */
export async function encodeKtx2(rgba, width, height) {
  // The encoder prints a dozen progress lines per file. Its WebAssembly module takes its print function when it is
  // created (on the first call): give it a silent one then, every later file is silent too. Errors still show.
  const log = console.log;
  if (!encoderCreated) console.log = () => {};
  try {
    return await encode(rgba, width, height);
  } finally {
    console.log = log;
    encoderCreated = true;
  }
}

let encoderCreated = false;

function encode(rgba, width, height) {
  return encodeToKTX2(rgba, {
    wasmUrl,
    imageDecoder: async () => ({ width, height, data: rgba }),
    isUASTC: true,
    needSupercompression: true,
    generateMipmap: true,
    isPerceptual: false,
    isSetKTX2SRGBTransferFunc: false,
  });
}
