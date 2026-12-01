// models.json (recipe) <-> models/models.json (export index the game and the scatter read).

/**
 * Every model variant of the recipe: an entry with `variants: N` becomes ids `<id>_1` .. `<id>_N`,
 * variant k using seed + k - 1 (all other parameters shared). `group` = the entry id (what scatter rules name).
 * @param {{ models: any[] }} recipe
 * @returns {{ id: string, group: string, generator: string, params: any, impostorFrom: number }[]}
 */
export function expandModels(recipe) {
  const out = [];
  for (const m of recipe.models ?? []) {
    const n = Math.max(1, m.variants ?? 1);
    for (let k = 1; k <= n; k++) {
      out.push({
        id: n > 1 || m.variants ? `${m.id}_${k}` : m.id,
        group: m.id,
        generator: m.generator,
        params: { ...m.params, seed: (m.params?.seed ?? 1) + k - 1 },
        impostorFrom: m.impostorFrom ?? 120,
        ...(m.collider ? { collider: m.collider } : {}),
      });
    }
  }
  return out;
}

/**
 * One entry of models/models.json.
 * @param {{ id: string, group?: string, impostorFrom: number }} model  expanded recipe entry
 * @param {string} mesh  the .mesh file
 * @param {number[]} bounds  mesh box: min xyz, max xyz
 * @param {object} [extra]  shading, triangles, impostor files
 */
export function modelIndexEntry(model, mesh, bounds, extra = {}) {
  const c = [0, 1, 2].map((k) => (bounds[k] + bounds[k + 3]) / 2);
  const r = Math.hypot(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2]) / 2;
  const round = (v) => Math.round(v * 1000) / 1000;
  return {
    id: model.id,
    group: model.group ?? model.id,
    mesh,
    impostorFrom: model.impostorFrom,
    // bounding sphere at scale 1 (model space): center xyz + radius; used for culling
    sphere: [...c.map(round), round(r)],
    bounds: bounds.map(round),
    ...extra,
  };
}
