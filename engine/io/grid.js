// Binary grids: JSON header + raw .bin. See docs/formats.md section 4.

/** @typedef {'u8' | 'u16' | 'i8' | 'f32'} GridType */

/**
 * @typedef {object} GridHeader
 * @property {'gothic-grid'} format
 * @property {number} version
 * @property {number} width
 * @property {number} height
 * @property {number} channels
 * @property {GridType} type
 * @property {number} spacing
 * @property {[number, number]} origin
 * @property {[number, number]} [range]
 */

const TYPES = {
  u8: { array: Uint8Array, max: 255 },
  u16: { array: Uint16Array, max: 65535 },
  i8: { array: Int8Array, max: 127 },
  f32: { array: Float32Array, max: 1 },
};

/**
 * Create a header with defaults filled in.
 * @param {Partial<GridHeader> & { width: number, height: number, type: GridType }} h
 * @returns {GridHeader}
 */
export function gridHeader(h) {
  return {
    format: 'gothic-grid',
    version: 1,
    channels: 1,
    spacing: 1,
    origin: [0, 0],
    ...h,
  };
}

/**
 * Wrap raw bytes in the typed array that matches the header.
 * @param {GridHeader} header
 * @param {ArrayBuffer} buffer
 */
export function parseGrid(header, buffer) {
  checkHeader(header);
  const t = TYPES[header.type];
  const count = header.width * header.height * header.channels;
  if (buffer.byteLength !== count * t.array.BYTES_PER_ELEMENT) {
    throw new Error(
      `grid size mismatch: header says ${count} values of ${header.type}, file has ${buffer.byteLength} bytes`,
    );
  }
  return { header, data: new t.array(buffer) };
}

/**
 * Convert one channel to real values (applies `range` for integer types).
 * @param {{ header: GridHeader, data: ArrayLike<number> }} grid
 * @param {number} [channel]
 * @returns {Float32Array}
 */
export function gridToFloat32(grid, channel = 0) {
  const { header, data } = grid;
  const n = header.width * header.height;
  const out = new Float32Array(n);
  const c = header.channels;
  if (header.range && header.type !== 'f32') {
    const [lo, hi] = header.range;
    const k = (hi - lo) / TYPES[header.type].max;
    for (let i = 0; i < n; i++) out[i] = lo + data[i * c + channel] * k;
  } else {
    for (let i = 0; i < n; i++) out[i] = data[i * c + channel];
  }
  return out;
}

/**
 * Quantize real values into the header's integer type (inverse of gridToFloat32, one channel).
 * @param {GridHeader} header  must have `range` for integer types
 * @param {ArrayLike<number>} values
 */
export function encodeGridFromFloat(header, values) {
  checkHeader(header);
  const t = TYPES[header.type];
  const n = header.width * header.height;
  if (values.length !== n || header.channels !== 1) throw new Error('encodeGridFromFloat: one channel, width*height values');
  const out = new t.array(n);
  if (header.type === 'f32') {
    out.set(values);
  } else {
    if (!header.range) throw new Error('integer grid needs `range`');
    const [lo, hi] = header.range;
    const k = t.max / (hi - lo);
    for (let i = 0; i < n; i++) {
      const v = Math.round((values[i] - lo) * k);
      out[i] = v < 0 ? 0 : v > t.max ? t.max : v;
    }
  }
  return out;
}

/**
 * Fetch `<base>.json` + `<base>.bin`.
 * @param {string} base  URL without extension, e.g. '/assets/world/heightmap'
 */
export async function loadGrid(base) {
  const [hRes, bRes] = await Promise.all([fetch(base + '.json'), fetch(base + '.bin')]);
  if (!hRes.ok || !bRes.ok) throw new Error(`cannot load grid ${base} (${hRes.status}/${bRes.status})`);
  const header = await hRes.json();
  return parseGrid(header, await bRes.arrayBuffer());
}

/** @param {GridHeader} h */
function checkHeader(h) {
  if (h.format !== 'gothic-grid') throw new Error(`not a grid header: ${h.format}`);
  if (h.version !== 1) throw new Error(`unsupported grid version ${h.version}`);
  if (!TYPES[h.type]) throw new Error(`unknown grid type ${h.type}`);
}
