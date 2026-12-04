// Collisions with the Rapier physics library (@dimforge/rapier3d-compat, WASM): the static world (terrain,
// object colliders) as Rapier colliders, and the player as Rapier's kinematic character controller (walking on
// slopes, sliding along walls, stepping onto small ledges, sticking to the ground downhill: all done by Rapier).
//
// Terrain: 64 m chunks, each a Rapier heightfield with the full-detail terrain mesh's 2 m cells (TERRAIN_STEP: the
// collider is the drawn ground, not the finer 1 m heightmap). A chunk with part of a cave opening is a triangle mesh instead
// (Rapier heightfields can't have holes): the terrain's triangles cut along the opening's edge (the hole mask of
// world/caves.json), the cave mesh (a separate collider) continues from there. Objects: each placed object's collider shapes from
// models/models.json (capsules, convex hulls, triangle meshes), moved / turned / scaled into the world.

import RAPIER from '@dimforge/rapier3d-compat';
import { TERRAIN_STEP } from '../world/quadtree.js';

const CHUNK = 64;
const HOLE_TILE = 32;
// keep the terrain where the hole mask is above this (meters): a few cm into the opening, so no gap is left
// between the terrain's cut edge (straight across each 2 m cell) and the cave mesh (which reaches 60 cm out)
const HOLE_KEEP = -0.05;
const GRAVITY = 22;

/** Load the physics engine (WASM) once. */
export async function createPhysics() {
  await RAPIER.init();
  return new Physics();
}

export class Physics {
  constructor() {
    this.world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
    this.colliders = 0;
  }

  /**
   * @param {{ width: number, height: number, data: Float32Array }} heightmap  1 m samples, row by row (z)
   * @param {{ tiles: number[][], data: Uint8Array, samples: number } | null} [holes]  cave openings (world/caves.json)
   */
  addTerrain(heightmap, holes = null) {
    const W = heightmap.width;
    const at = (i, j) => heightmap.data[Math.min(heightmap.height - 1, j) * W + Math.min(W - 1, i)];
    const cells = W - 1;
    // samples per collider cell: the drawn mesh's 2 m cells (1 if the heightmap doesn't divide into them)
    const st = cells % TERRAIN_STEP === 0 && (heightmap.height - 1) % TERRAIN_STEP === 0 ? TERRAIN_STEP : 1;
    // hole mask at terrain vertex (i, j) in meters (> 0 = terrain); vertices fall exactly on mask samples
    const tiles = new Map((holes?.tiles ?? []).map(([i, j], k) => [`${i},${j}`, k]));
    const S = holes?.samples ?? 129;
    const per = (S - 1) / HOLE_TILE; // samples per meter
    const maskAt = (i, j) => {
      let best = Infinity;
      // a vertex on a tile border belongs to up to 4 tiles (the shared border samples are equal)
      for (const ti of [Math.floor(i / HOLE_TILE), Math.floor((i - 1) / HOLE_TILE)]) {
        for (const tj of [Math.floor(j / HOLE_TILE), Math.floor((j - 1) / HOLE_TILE)]) {
          const k = tiles.get(`${ti},${tj}`);
          if (k === undefined) continue;
          const a = (i - ti * HOLE_TILE) * per;
          const b = (j - tj * HOLE_TILE) * per;
          if (a < 0 || b < 0 || a >= S || b >= S) continue;
          best = Math.min(best, (holes.data[k * S * S + b * S + a] / 255) * 2 - 1);
        }
      }
      return best === Infinity ? 1 : best;
    };
    for (let cz = 0; cz < cells; cz += CHUNK) {
      for (let cx = 0; cx < cells; cx += CHUNK) {
        const nx = Math.min(CHUNK, cells - cx);
        const nz = Math.min(CHUNK, cells - cz);
        let holed = false;
        for (let tj = Math.floor(cz / HOLE_TILE); tj <= Math.floor((cz + nz) / HOLE_TILE) && !holed; tj++) {
          for (let ti = Math.floor(cx / HOLE_TILE); ti <= Math.floor((cx + nx) / HOLE_TILE); ti++) if (tiles.has(`${ti},${tj}`)) holed = true;
        }
        const mx = nx / st; // collider cells
        const mz = nz / st;
        if (!holed) {
          // heightfield: heights column by column (x step major, z step minor), centered on its translation
          const hf = new Float32Array((mx + 1) * (mz + 1));
          for (let i = 0; i <= mx; i++) for (let j = 0; j <= mz; j++) hf[i * (mz + 1) + j] = at(cx + i * st, cz + j * st);
          const desc = RAPIER.ColliderDesc.heightfield(mz, mx, hf, { x: nx, y: 1, z: nz }).setTranslation(cx + nx / 2, 0, cz + nz / 2);
          this.world.createCollider(desc);
        } else {
          const mesh = cutTerrain(cx, cz, mx, mz, at, maskAt, st);
          if (mesh.indices.length) this.world.createCollider(RAPIER.ColliderDesc.trimesh(mesh.vertices, mesh.indices));
        }
        this.colliders++;
      }
    }
  }

  /** A static triangle mesh, world space. @param {import('../io/mesh.js').MeshData} mesh */
  addMesh(mesh) {
    const f = new Float32Array(mesh.vertexData.buffer, mesh.vertexData.byteOffset, (mesh.vertexCount * mesh.vertexStride) / 4);
    const fpv = mesh.vertexStride / 4;
    const verts = new Float32Array(mesh.vertexCount * 3);
    for (let v = 0; v < mesh.vertexCount; v++) verts.set([f[v * fpv], f[v * fpv + 1], f[v * fpv + 2]], v * 3);
    // without the empty triangles that fill up the caves' 64-triangle clusters
    const idx = [];
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const a = mesh.indices[t];
      const b = mesh.indices[t + 1];
      const c = mesh.indices[t + 2];
      if (a !== b && b !== c && a !== c) idx.push(a, b, c);
    }
    this.world.createCollider(RAPIER.ColliderDesc.trimesh(verts, Uint32Array.from(idx)));
    this.colliders++;
  }

  /**
   * Placed objects with their models' colliders.
   * @param {Float32Array} placed  8 floats per object: x, y, z, yaw, scale, model, ...
   * @param {{ collider?: { shapes: any[] } | null, mesh?: import('../io/mesh.js').MeshData }[]} models
   */
  addObjects(placed, models) {
    for (let i = 0; i < placed.length / 8; i++) {
      const m = models[placed[i * 8 + 5]];
      const shapes = m?.collider?.shapes ?? [];
      if (!shapes.length) continue;
      const [x, y, z, yaw, s] = placed.subarray(i * 8, i * 8 + 5);
      const c = Math.cos(yaw);
      const sn = Math.sin(yaw);
      // model space -> world, relative to the object's position (same turn as the renderer's rotateYaw)
      const local = (p) => [(c * p[0] - sn * p[2]) * s, p[1] * s, (sn * p[0] + c * p[2]) * s];
      for (const sh of shapes) {
        let desc = null;
        if (sh.type === 'capsule') {
          const a = local(sh.a);
          const b = local(sh.b);
          const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
          const len = Math.hypot(...d);
          if (len < 1e-4) desc = RAPIER.ColliderDesc.ball(sh.r * s).setTranslation(x + a[0], y + a[1], z + a[2]);
          else desc = RAPIER.ColliderDesc.capsule(len / 2, sh.r * s).setTranslation(x + (a[0] + b[0]) / 2, y + (a[1] + b[1]) / 2, z + (a[2] + b[2]) / 2).setRotation(fromUp(d.map((v) => v / len)));
        } else if (sh.type === 'hull') {
          const v = new Float32Array(sh.vertices.flatMap(local));
          desc = RAPIER.ColliderDesc.convexHull(v)?.setTranslation(x, y, z) ?? null;
        } else if (sh.type === 'mesh' && m.mesh) {
          const mesh = m.mesh;
          const f = new Float32Array(mesh.vertexData.buffer, mesh.vertexData.byteOffset, (mesh.vertexCount * mesh.vertexStride) / 4);
          const fpv = mesh.vertexStride / 4;
          const v = new Float32Array(mesh.vertexCount * 3);
          for (let k = 0; k < mesh.vertexCount; k++) v.set(local([f[k * fpv], f[k * fpv + 1], f[k * fpv + 2]]), k * 3);
          desc = RAPIER.ColliderDesc.trimesh(v, Uint32Array.from(mesh.indices)).setTranslation(x, y, z);
        }
        if (desc) {
          this.world.createCollider(desc);
          this.colliders++;
        }
      }
    }
  }

  /**
   * Height of the first surface below (x, fromY, z), or null (e.g. a hole with nothing under it).
   * Hits the static world only (the player's own body is skipped).
   */
  surfaceBelow(x, z, fromY = 1000) {
    const hit = this.world.castRay(new RAPIER.Ray({ x, y: fromY, z }, { x: 0, y: -1, z: 0 }), 5000, true, undefined, undefined, undefined, this.player?.body);
    return hit ? fromY - hit.timeOfImpact : null;
  }

  /** Call after adding everything: builds the lookup structures. */
  finish() {
    this.world.step();
  }

  /** Free the Rapier world (WASM memory). */
  destroy() {
    this.world.free();
  }

  /** @param {{ radius?: number, height?: number }} [size] */
  createCharacter(size) {
    return new Character(this, size);
  }
}

/** Rotation (quaternion) that turns +y onto the unit vector d. */
function fromUp(d) {
  const w = 1 + d[1];
  if (w < 1e-6) return { x: 1, y: 0, z: 0, w: 0 }; // pointing straight down
  const q = { x: d[2], y: 0, z: -d[0], w }; // cross((0,1,0), d) = (d.z, 0, -d.x)
  const l = Math.hypot(q.x, q.z, q.w);
  return { x: q.x / l, y: 0, z: q.z / l, w: q.w / l };
}

/**
 * The player's body: a capsule moved by Rapier's kinematic character controller. We only decide the wished
 * motion (walking direction, gravity, jumping); Rapier moves it as far as the world allows: slides along walls,
 * climbs slopes up to MAX_SLOPE, steps onto ledges up to STEP high, stays on the ground when walking downhill.
 */
export class Character {
  /**
   * @param {Physics} physics
   * @param {{ radius?: number, height?: number }} [size]
   */
  constructor(physics, { radius = 0.45, height = 1.9 } = {}) {
    this.physics = physics;
    this.radius = radius;
    this.height = height;
    this.half = Math.max(0.05, height / 2 - radius); // half the straight part of the capsule
    const world = physics.world;
    this.body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 0, 0));
    this.collider = world.createCollider(RAPIER.ColliderDesc.capsule(this.half, radius), this.body);
    this.controller = world.createCharacterController(0.02); // keeps 2 cm off surfaces (stable contacts)
    this.controller.setUp({ x: 0, y: 1, z: 0 });
    this.controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    this.controller.setMinSlopeSlideAngle((55 * Math.PI) / 180);
    // steps up to 60 cm, needs
    // 20 cm of room on top
    this.controller.enableAutostep(0.6, 0.2, false);
    this.controller.enableSnapToGround(0.5);
    this.controller.setSlideEnabled(true);
    physics.player = this;
    this.position = [0, 0, 0]; // feet
    this.velocity = [0, 0, 0];
    this.grounded = false;
    this.walkSpeed = 4.5;
    this.runSpeed = 9;
    this.jumpSpeed = 6.5;
  }

  /** Put the feet at p (e.g. the player start). */
  place(p) {
    this.position = [p[0], p[1], p[2]];
    this.velocity = [0, 0, 0];
    this.body.setTranslation({ x: p[0], y: p[1] + this.height / 2, z: p[2] }, true);
    this.physics.world.step();
  }

  /**
   * @param {number} dt seconds
   * @param {number[]} wish  wished walking direction in the ground plane [x, z], length 0..1
   * @param {{ run?: boolean, jump?: boolean }} [opts]
   */
  update(dt, wish, { run = false, jump = false } = {}) {
    dt = Math.min(dt, 0.05);
    const v = this.velocity;
    const speed = run ? this.runSpeed : this.walkSpeed;
    v[0] = wish[0] * speed;
    v[2] = wish[1] * speed;
    if (jump && this.grounded) v[1] = this.jumpSpeed;
    v[1] -= GRAVITY * dt;
    this.controller.computeColliderMovement(this.collider, { x: v[0] * dt, y: v[1] * dt, z: v[2] * dt });
    const m = this.controller.computedMovement();
    this.grounded = this.controller.computedGrounded();
    if (this.grounded && v[1] < 0) v[1] = 0;
    // hit a ceiling while rising: stop rising
    if (v[1] > 0 && m.y < v[1] * dt * 0.5) v[1] = 0;
    const t = this.body.translation();
    const next = { x: t.x + m.x, y: t.y + m.y, z: t.z + m.z };
    this.body.setNextKinematicTranslation(next);
    this.physics.world.timestep = dt;
    this.physics.world.step();
    this.position = [next.x, next.y - this.height / 2, next.z];
  }
}

/**
 * One terrain chunk as triangles (the renderer's: cell (i, j) = (i,j)(i,j+1)(i+1,j) and (i+1,j)(i,j+1)(i+1,j+1)),
 * each cut where the hole mask crosses HOLE_KEEP: the part on the terrain side is kept (the mask is interpolated
 * linearly along the triangle's edges).
 * @param {number} cx  first vertex x
 * @param {number} cz
 * @param {number} nx  cells
 * @param {number} nz
 * @param {(i: number, j: number) => number} at      height at heightmap sample (i, j)
 * @param {(i: number, j: number) => number} maskAt  hole mask at heightmap sample (i, j) (meters, < 0 = opening)
 * @param {number} [step]  samples (= meters) per cell side
 */
export function cutTerrain(cx, cz, nx, nz, at, maskAt, step = 1) {
  const verts = [];
  const sv = [];
  const grid = new Int32Array((nx + 1) * (nz + 1));
  for (let j = 0; j <= nz; j++) {
    for (let i = 0; i <= nx; i++) {
      grid[j * (nx + 1) + i] = verts.length / 3;
      const x = cx + i * step;
      const z = cz + j * step;
      verts.push(x, at(x, z), z);
      sv.push(HOLE_KEEP - maskAt(x, z)); // <= 0 = keep
    }
  }
  const cache = new Map();
  const cut = (a, b) => {
    const key = a < b ? a * 4194304 + b : b * 4194304 + a;
    let v = cache.get(key);
    if (v !== undefined) return v;
    const t = sv[a] / (sv[a] - sv[b]);
    v = verts.length / 3;
    for (let k = 0; k < 3; k++) verts.push(verts[a * 3 + k] + (verts[b * 3 + k] - verts[a * 3 + k]) * t);
    sv.push(0);
    cache.set(key, v);
    return v;
  };
  const out = [];
  const tri = (a, b, c) => {
    const t = [a, b, c];
    const keep = t.map((v) => sv[v] <= 0);
    const n = keep.filter(Boolean).length;
    if (n === 3) out.push(a, b, c);
    if (n === 0 || n === 3) return;
    const poly = [];
    for (let i = 0; i < 3; i++) {
      if (keep[i]) poly.push(t[i]);
      if (keep[i] !== keep[(i + 1) % 3]) poly.push(cut(t[i], t[(i + 1) % 3]));
    }
    for (let i = 1; i + 1 < poly.length; i++) out.push(poly[0], poly[i], poly[i + 1]);
  };
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const a = grid[j * (nx + 1) + i];
      const b = grid[j * (nx + 1) + i + 1];
      const c = grid[(j + 1) * (nx + 1) + i];
      const d = grid[(j + 1) * (nx + 1) + i + 1];
      tri(a, c, b);
      tri(b, c, d);
    }
  }
  return { vertices: Float32Array.from(verts), indices: Uint32Array.from(out) };
}
