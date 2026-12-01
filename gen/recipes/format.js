// Writes recipe files in a stable, diff-friendly layout (one texture per line, groups separated
// by a blank line), so saving from a tool doesn't reformat the whole file.

/** JSON with spaces after ':' and ',' on one line. */
export function inline(value) {
  if (Array.isArray(value)) return '[' + value.map(inline).join(', ') + ']';
  if (value && typeof value === 'object') {
    return '{ ' + Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`).join(', ') + ' }';
  }
  return JSON.stringify(value);
}

/**
 * Indented JSON, but small things stay on one line: arrays of numbers ([x, z]), arrays of those
 * (polygons), and objects whose values are all simple (cave nodes, entrances).
 */
export function prettyJson(value, indent = '') {
  const simple = (v) => v === null || typeof v !== 'object';
  const numList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'number');
  const oneLine = (v) =>
    simple(v) ||
    numList(v) ||
    (Array.isArray(v) && v.every(numList)) ||
    (!Array.isArray(v) && Object.values(v).every((x) => simple(x) || numList(x)));
  if (oneLine(value)) return inline(value);
  const next = indent + '  ';
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    return '[\n' + value.map((v) => next + prettyJson(v, next)).join(',\n') + '\n' + indent + ']';
  }
  const entries = Object.entries(value);
  return '{\n' + entries.map(([k, v]) => `${next}${JSON.stringify(k)}: ${prettyJson(v, next)}`).join(',\n') + '\n' + indent + '}';
}

/** @param {{ format: string, version: number, size: number, textures: any[] }} lib */
export function formatTexturesJson(lib) {
  const n = lib.textures.length;
  const lines = lib.textures.map((t, i) => {
    const gap = i > 0 && t.group !== lib.textures[i - 1].group ? '\n' : '';
    return `${gap}    ${inline(t)}${i < n - 1 ? ',' : ''}`;
  });
  return (
    `{\n  "format": ${JSON.stringify(lib.format)},\n  "version": ${lib.version},\n  "size": ${lib.size},\n` +
    `  "textures": [\n${lines.join('\n')}\n  ]\n}\n`
  );
}
