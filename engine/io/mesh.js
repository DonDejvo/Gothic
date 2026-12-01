// .mesh binary format. See docs/formats.md section 5.

const MAGIC = 0x48534d47; // bytes 'G','M','S','H' read as little-endian u32
const HEADER_SIZE = 64;
const ATTRIBUTE_SIZE = 8;

export const Semantic = Object.freeze({
  position: 0,
  normal: 1,
  uv: 2,
  color: 3,
  skyVisibility: 4,
  localLight: 5,
  tangent: 6,
  /** texture layer A, texture layer B, weight of B (0..255), 0 */
  layers: 7,
  /** objects: texture layer, wind weight, ambient occlusion, flags (see gen/models/meshBuilder.js) */
  objectExtra: 8,
  /** water: flow speed in m/s along +v (float32) */
  waterSpeed: 9,
  /** water: foam, waves, 1 = river, 0 (unorm8x4) */
  waterParams: 10,
});

/** Index = format code in the file; value = WebGPU vertex format name. */
export const FORMATS = /** @type {const} */ ([
  'float32x3',
  'float32x2',
  'float32',
  'unorm8x4',
  'snorm8x4',
  'float32x4',
  'float16x2',
  'float16x4',
  'uint8x4', // 8: small integers, e.g. texture layer indices
]);

/**
 * @typedef {object} MeshAttribute
 * @property {number} semantic  one of Semantic
 * @property {typeof FORMATS[number]} format
 * @property {number} offset  byte offset inside one vertex
 */

/**
 * @typedef {object} MeshData
 * @property {number} vertexCount
 * @property {number} vertexStride
 * @property {MeshAttribute[]} attributes
 * @property {Uint8Array} vertexData  interleaved, vertexCount * vertexStride bytes
 * @property {Uint16Array | Uint32Array} indices
 * @property {[number, number, number, number, number, number]} bounds  min xyz, max xyz
 */

const align = (n, a) => Math.ceil(n / a) * a;

/**
 * @param {MeshData} mesh
 * @returns {ArrayBuffer}
 */
export function encodeMesh(mesh) {
  const indexFormat = mesh.indices instanceof Uint16Array ? 16 : 32;
  const vertexBytes = mesh.vertexCount * mesh.vertexStride;
  if (mesh.vertexData.byteLength !== vertexBytes) throw new Error('vertexData size != vertexCount * vertexStride');

  const vertexDataOffset = align(HEADER_SIZE + mesh.attributes.length * ATTRIBUTE_SIZE, 16);
  const indexDataOffset = align(vertexDataOffset + vertexBytes, 4);
  const total = indexDataOffset + mesh.indices.byteLength;

  const buf = new ArrayBuffer(align(total, 4));
  const v = new DataView(buf);
  v.setUint32(0, MAGIC, true);
  v.setUint32(4, 1, true);
  v.setUint32(8, mesh.vertexCount, true);
  v.setUint32(12, mesh.indices.length, true);
  v.setUint32(16, mesh.vertexStride, true);
  v.setUint32(20, indexFormat, true);
  v.setUint32(24, mesh.attributes.length, true);
  v.setUint32(28, vertexDataOffset, true);
  v.setUint32(32, indexDataOffset, true);
  v.setUint32(36, 0, true);
  for (let i = 0; i < 6; i++) v.setFloat32(40 + i * 4, mesh.bounds[i], true);

  mesh.attributes.forEach((a, i) => {
    const code = FORMATS.indexOf(a.format);
    if (code < 0) throw new Error(`unknown vertex format ${a.format}`);
    const o = HEADER_SIZE + i * ATTRIBUTE_SIZE;
    v.setUint8(o, a.semantic);
    v.setUint8(o + 1, code);
    v.setUint16(o + 2, a.offset, true);
  });

  const bytes = new Uint8Array(buf);
  bytes.set(mesh.vertexData, vertexDataOffset);
  bytes.set(new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength), indexDataOffset);
  return buf;
}

/**
 * Views into the buffer (no copies), ready for device.queue.writeBuffer.
 * @param {ArrayBuffer} buf
 * @returns {MeshData}
 */
export function parseMesh(buf) {
  const v = new DataView(buf);
  if (v.getUint32(0, true) !== MAGIC) throw new Error('not a .mesh file');
  const version = v.getUint32(4, true);
  if (version !== 1) throw new Error(`unsupported mesh version ${version}`);

  const vertexCount = v.getUint32(8, true);
  const indexCount = v.getUint32(12, true);
  const vertexStride = v.getUint32(16, true);
  const indexFormat = v.getUint32(20, true);
  const attributeCount = v.getUint32(24, true);
  const vertexDataOffset = v.getUint32(28, true);
  const indexDataOffset = v.getUint32(32, true);
  const bounds = /** @type {MeshData['bounds']} */ (
    Array.from({ length: 6 }, (_, i) => v.getFloat32(40 + i * 4, true))
  );

  const attributes = [];
  for (let i = 0; i < attributeCount; i++) {
    const o = HEADER_SIZE + i * ATTRIBUTE_SIZE;
    attributes.push({
      semantic: v.getUint8(o),
      format: FORMATS[v.getUint8(o + 1)],
      offset: v.getUint16(o + 2, true),
    });
  }

  return {
    vertexCount,
    vertexStride,
    attributes,
    vertexData: new Uint8Array(buf, vertexDataOffset, vertexCount * vertexStride),
    indices:
      indexFormat === 16
        ? new Uint16Array(buf, indexDataOffset, indexCount)
        : new Uint32Array(buf, indexDataOffset, indexCount),
    bounds,
  };
}
