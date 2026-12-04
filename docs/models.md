# Nature models, foliage and object culling: plan

Decisions (user, 2026-12-01):
- **Grass / flowers / small stones**: a runtime field around the camera (~40-60 m). A compute pass places
  instanced tufts from the splat map + each terrain type's density, with fixed seeds (same result every
  time). Meshes and textures are generated ahead in the model lab; only the placement is at runtime.
  Not in the BVH.
- **Trees, rocks, logs, bushes**: scatter rules per terrain type (computed by the world editor's
  "Build Geometry", exported as a placement file) + single hand-placed objects in the world editor.
- **Tree style**: trunk and branch meshes + leaf/needle cards (alpha-tested quads). Keep card overdraw low.
- **Order**: 1. culling (BVH + Hi-Z + LOD + indirect draws) tested with placeholder models,
  2. the model lab with the real models, their LODs and impostors.

## Model list

| Group | Model | Variants | Textures (✓ exists, **new** = to generate) |
|---|---|---|---|
| Trees | Pine (tall, bare lower trunk) | 4 | bark_pine **new**, needles card **new** |
| | Spruce (dense cone) | 4 | bark_pine, needles card |
| | Broadleaf (beech/oak) | 3 | bark_broadleaf **new**, leaves card **new** |
| | Birch | 2 | bark_birch **new**, leaves card |
| | Dead tree (bare, grey) | 3 | bark_dead **new** |
| | Swamp tree (twisted, roots above ground) | 2 | bark_dead, forest_moss ✓ |
| Wood | Stump | 3 | bark_*, wood_cut **new** |
| | Fallen log | 3 | bark_*, wood_cut |
| | Root cluster | 2 | bark_pine |
| Stones | Boulder | 5 | rock_grey ✓, rock_mossy ✓ |
| | Rock slab / cliff chunk | 4 | rock_cliff ✓, rock_dark ✓ |
| | Small stones (scatter) | 4 | rock_grey ✓ |
| Plants | Bush | 3 | leaves card |
| | Fern | 2 | fern card **new** |
| | Reeds (swamp, river) | 2 | reed card **new** |
| | Mushrooms | 2 | mushroom **new** |
| Ground foliage (runtime field) | Grass tufts: meadow, dry, forest | 3 | grass blade cards **new** |
| | Flowers | 2 | flower card **new** |

New texture generators needed: **bark** (vertical fibers, cracks; per species) and **cards** (alpha
cut-outs: needle sprays, leaf clusters, fern fronds, reeds, grass blades, flowers). They go into the same
`textures.json`, so the texture lab and the model lab share one list and one set of generators.

Detail levels (user decision 2026-12-01, after trying a low-poly level): ONLY the full mesh and the impostor
(pre-rendered pictures from 8 x 8 directions over the upper hemisphere: albedo + normal + depth, lit at runtime).
The switch distance is `impostorFrom` per model (trees 120 m).

## Model lab decisions (user, 2026-12-01)
- Trees: parametric branching (species presets with exact numbers, seed per variant), live preview.
- Cards: 2D GPU texture generators (`card`), like the other textures.
- Impostors (user decision 2026-12-01, replacing side + top per group, which looked bad): every model VARIANT has
  its own, 8 side pictures (every 45°) + 1 from above, 64 px each (576 x 64 atlas, 4x fewer pixels per picture
  than before). Side: an upright quad facing the camera in xz (never tilts), cross-fading the 2 nearest side
  pictures. Top: a second, flat quad. Only ONE quad is drawn (user decision: a fade looked semi-transparent,
  both at once looked bad): side below 52.5° camera elevation, top from 52.5° on. 44 variants x color + normal with mips ~17 MB.
- ALL impostors are one draw call (user decision): the cull pass appends every far object to one shared list.
- Wind: per-vertex sway weight from the model lab, swayed in the vertex shader.

## Progress
- DONE milestone 1: culling (below).
- DONE phase 1: texture generators `bark`, `card`, `rings`; object textures (`use: "object"`) kept out of the terrain arrays.
- DONE phase 2: model lab (`apps/model-lab/`) + generators `gen/models/` (tree, rock, wood, plant), recipe with
  Gothic-style presets (the project's `recipes/models.json`), export of LOD 0/1 + index + object texture list,
  "Generate textures" (same code as the texture lab: `gen/materials/export.js`). Tests: `tests/models.test.js`.
- DONE phase 3: game draws textured objects (object.wgsl: opaque / cutout / triplanar, wind, normal-mapped rocks).
- DONE: low-poly level removed (only full mesh + impostor); trunk holes fixed (the cutout shader cut every
  pixel with alpha < 0.5, but bark alpha = height: now only card pixels are tested; tube ends closed to a point).
- DONE phase 4: impostors. Bake: `gen/models/impostor.js` + `engine/shaders/impostorBake.wgsl` (model lab export,
  and live in the preview: "Impostor" button, one per shown variant). Game: `engine/shaders/impostor.wgsl`, 2 quads
  per object (12 indices, vertices 0..3 side, 4..7 top): upright side quad with the 2 nearest of 8 side pictures,
  flat top quad, one of the two by elevation (52.5°); lit with the baked normals; atlases in two texture arrays (one layer
  per variant). One drawIndexedIndirect for all impostors.
  Bug fixed: texture arrays were capped at 32 layers (terrain limit) -> far stones showed bush pictures.
- DONE (user decision): all meshes in ONE shared vertex buffer + ONE shared index buffer, drawn in clusters of
  64 triangles: the cull pass appends every visible mesh object's clusters ((object << 12) | cluster, one atomic
  add per object) to its shading variant's list; one `drawIndirect` per variant (192 vertices per instance), the
  vertex shader fetches index + vertex itself (object.wgsl `fetchVertex`). 3 mesh draws + 1 impostor draw for any
  number of model types. Model lab: triangles sorted along a Z-order curve so each 64-triangle run is a compact
  patch (`gen/models/clusters.js`, ready for per-cluster culling later).
- DONE: runtime ground foliage (grass, ferns, flowers), see CLAUDE.md status 10 and `engine/render/foliagePass.js`.
- DONE (user decision 2026-12-04, models were too heavy for phones): one triangle rule for every generator,
  `gen/models/detail.js`. Tolerance = 4% of the part's size, at most 3 cm, / the model's `detail` parameter (every
  generator has it, default 1); tube sides from the radius, path points thinned to the tolerance (Douglas-Peucker),
  rock subdivisions from the same rule, mushroom cap points / rings from its radius; trees leave out twigs thinner
  than 0.4 x tolerance; below detail 1 fewer, bigger cards. Tree `sides` parameter removed. Before -> after (LOD 0):
  pine 4612 -> 2542, spruce 5424 -> 2636, birch 3008 -> 1668, boulder 1280 -> 320, small mushrooms 1520 -> 470,
  roots 1136 -> 246. Budget per type and size (`triangleBudget` in schemas.js; trees 150 / m height, max 2500):
  the model lab shows the count red above it. Model lab preview: Mesh / Impostor, Grid (triangle edges), Collider
  (orange wireframe), no ground, viewport statistics (vertices, triangles, height). No LODs (user decision
  2026-12-04: regenerated LODs changed the shape, edge-collapse LODs were unusable; both removed): one full-detail
  mesh per model + its impostor.
- Later: hand-placed objects in the world editor, mushrooms.

## Milestone 1: culling with placeholder models (placeholders since replaced by the model lab)

Placeholder models (`gen/models/placeholder.js`, temporary): simple meshes with vertex colors, 3 LODs each
(LOD 2 = crossed quads standing in for the impostor): `pine`, `broadleaf`, `boulder`.
Listed in the project's `recipes/models.json`; `npm run make:placeholder-models` writes `assets/models/`.

Per frame:
1. CPU: BVH walk with the frustum -> candidate list (BVH-ordered objects, so a node fully inside the
   frustum is one contiguous index range) -> written to the GPU.
2. GPU: terrain + caves (render pass 1; depth kept).
3. GPU compute: Hi-Z pyramid from that depth (each level keeps the farthest depth of 2 x 2 texels).
4. GPU compute: one thread per candidate: its box (the same tight box the BVH uses, NOT a box around the
   bounding sphere: that one reaches meters below the ground, into caves) -> screen rectangle -> pyramid level where it
   covers about 2 x 2 texels -> occluded if its nearest depth is farther than the farthest depth there.
   Visible: LOD by distance, atomically append to that (model, LOD) list + bump the indirect draw's
   instance count.
5. GPU: objects (one `drawIndexedIndirect` per model and LOD) + sky (render pass 2).
