// Loads .wgsl files from engine/shaders and expands `#include "path.wgsl"` lines.
// Each file is included at most once per shader, so shared snippets can include each other safely.

const sources = import.meta.glob('../shaders/**/*.wgsl', { query: '?raw', import: 'default', eager: true });

/**
 * @param {string} name  path relative to engine/shaders, e.g. 'terrain.wgsl'
 * @param {Set<string>} [seen]
 * @returns {string}
 */
export function shaderSource(name, seen = new Set()) {
  const src = /** @type {string | undefined} */ (sources[`../shaders/${name}`]);
  if (src === undefined) throw new Error(`shader not found: ${name}`);
  seen.add(name);
  return src.replace(/^#include\s+"([^"]+)"\s*$/gm, (_, inc) => (seen.has(inc) ? '' : shaderSource(inc, seen)));
}

/**
 * @param {GPUDevice} device
 * @param {string} name
 */
export function createShaderModule(device, name) {
  const module = device.createShaderModule({ label: name, code: shaderSource(name) });
  module.getCompilationInfo().then((info) => {
    for (const m of info.messages) {
      const log = m.type === 'error' ? console.error : console.warn;
      log(`${name} (after #include expansion) line ${m.lineNum}:${m.linePos}: ${m.message}`);
    }
  });
  return module;
}
