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
- Impostors (final user decision 2026-12-01, after trying 8 x 8 views and then 8 around + top): only 2 pictures,
  side + top, 128 px each (256 x 128 atlas), ONE per model group (variants share it). The quad always faces the
  camera and the side picture is mapped straight onto it, so it turns smoothly (the 8-around version jumped
  between views). ~5 MB for 15 groups. Color in one texture, normal + depth in a second.
- ALL impostors are one draw call (user decision): the cull pass appends every far object to one shared list.
- Wind: per-vertex sway weight from the model lab, swayed in the vertex shader.

## Progress
- DONE milestone 1: culling (below).
- DONE phase 1: texture generators `bark`, `card`, `rings`; object textures (`use: "object"`) kept out of the terrain arrays.
- DONE phase 2: model lab (`apps/model-lab/`) + generators `gen/models/` (tree, rock, wood, plant), recipe with
  Gothic-style presets (`content/recipes/models.json`), export of LOD 0/1 + index + object texture list,
  "Generate textures" (same code as the texture lab: `gen/materials/export.js`). Tests: `tests/models.test.js`.
- DONE phase 3: game draws textured objects (object.wgsl: opaque / cutout / triplanar, wind, normal-mapped rocks).
- DONE: low-poly level removed (only full mesh + impostor); trunk holes fixed (the cutout shader cut every
  pixel with alpha < 0.5, but bark alpha = height: now only card pixels are tested; tube ends closed to a point).
- DONE phase 4: impostors. Bake: `gen/models/impostor.js` + `engine/shaders/impostorBake.wgsl` (model lab export,
  and live in the preview: "impostor" button). Game: `engine/shaders/impostor.wgsl`, a quad of the group's sphere
  always facing the camera: side picture straight on it (normals turned with the quad), top picture faded in when
  looking down steeply (re-projected, as it is fixed to the model); lit with the baked normals; atlases in two
  texture arrays (one layer per group). One drawIndexedIndirect for all impostors.
  Bug fixed: texture arrays were capped at 32 layers (terrain limit) -> far stones showed bush pictures.
- OPEN (explained to the user, not decided): mesh draws are still one per model variant (~45 per frame); does not
  scale to thousands of model types. Options: draws only for types in view (CPU knows them from the BVH walk);
  64-triangle clusters in one buffer, one draw per shader variant (vertex pulling). No multi-draw-indirect in WebGPU.
- Later: runtime grass field, hand-placed objects in the world editor, mushrooms.

## Milestone 1: culling with placeholder models (placeholders since replaced by the model lab)

Placeholder models (`gen/models/placeholder.js`, temporary): simple meshes with vertex colors, 3 LODs each
(LOD 2 = crossed quads standing in for the impostor): `pine`, `broadleaf`, `boulder`.
Listed in `content/recipes/models.json`; `npm run make:placeholder-models` writes `assets/models/`.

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
