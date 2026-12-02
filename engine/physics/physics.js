// Collisions with the Rapier physics library (@dimforge/rapier3d-compat, WASM): the static world (terrain, caves,
// object colliders) as Rapier colliders, and the player as Rapier's kinematic character controller (walking on
// slopes, sliding along walls, stepping onto small ledges, sticking to the ground downhill: all done by Rapier).
//
// Terrain: 64 m chunks. A chunk is a Rapier heightfield; a chunk that contains part of a cave entrance hole is a
// triangle mesh instead, with the hole's cells left out (Rapier heightfields can't have holes), so you can walk
// into the cave. Caves: their meshes as triangle meshes. Objects: each placed object's collider shapes from
// models/models.json (capsules, convex hulls, triangle meshes), moved / turned / scaled into the world.

import RAPIER from '@dimforge/rapier3d-compat';

const CHUNK = 64;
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
   * @param {{ x0: number, z0: number, w: number, h: number, data: Uint8Array }[]} holes  1 m texels, 255 = hole
   */
  addTerrain(heightmap, holes = []) {
    const W = heightmap.width;
    const at = (i, j) => heightmap.data[Math.min(heightmap.height - 1, j) * W + Math.min(W - 1, i)];
    const isHole = (i, j) => holes.some((h) => i >= h.x0 && j >= h.z0 && i < h.x0 + h.w && j < h.z0 + h.h && h.data[(j - h.z0) * h.w + (i - h.x0)] > 127);
    const cells = W - 1;
    for (let cz = 0; cz < cells; cz += CHUNK) {
      for (let cx = 0; cx < cells; cx += CHUNK) {
        const nx = Math.min(CHUNK, cells - cx);
        const nz = Math.min(CHUNK, cells - cz);
        const holed = holes.some((h) => h.x0 <= cx + nx && h.x0 + h.w > cx && h.z0 <= cz + nz && h.z0 + h.h > cz); // (<=: a hole point on the far edge opens the cells touching it)
        if (!holed) {
          // heightfield: heights column by column (x step major, z step minor), centered on its translation
          const hf = new Float32Array((nx + 1) * (nz + 1));
          for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) hf[i * (nz + 1) + j] = at(cx + i, cz + j);
          const desc = RAPIER.ColliderDesc.heightfield(nz, nx, hf, { x: nx, y: 1, z: nz }).setTranslation(cx + nx / 2, 0, cz + nz / 2);
          this.world.createCollider(desc);
        } else {
          // triangle mesh without the hole cells
          const verts = new Float32Array((nx + 1) * (nz + 1) * 3);
          for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) verts.set([cx + i, at(cx + i, cz + j), cz + j], (j * (nx + 1) + i) * 3);
          const idx = [];
          for (let j = 0; j < nz; j++) {
            for (let i = 0; i < nx; i++) {
              // like the renderer: a cell touching a hole point at any corner is open
              if (isHole(cx + i, cz + j) || isHole(cx + i + 1, cz + j) || isHole(cx + i, cz + j + 1) || isHole(cx + i + 1, cz + j + 1)) continue;
              const a = j * (nx + 1) + i;
              const b = a + 1;
              const c = a + nx + 1;
              const d = c + 1;
              idx.push(a, c, d, a, d, b);
            }
          }
          if (idx.length) this.world.createCollider(RAPIER.ColliderDesc.trimesh(verts, Uint32Array.from(idx)));
        }
        this.colliders++;
      }
    }
  }

  /** A static triangle mesh (cave), world space. @param {import('../io/mesh.js').MeshData} mesh */
  addMesh(mesh) {
    const f = new Float32Array(mesh.vertexData.buffer, mesh.vertexData.byteOffset, (mesh.vertexCount * mesh.vertexStride) / 4);
    const fpv = mesh.vertexStride / 4;
    const verts = new Float32Array(mesh.vertexCount * 3);
    for (let v = 0; v < mesh.vertexCount; v++) verts.set([f[v * fpv], f[v * fpv + 1], f[v * fpv + 2]], v * 3);
    this.world.createCollider(RAPIER.ColliderDesc.trimesh(verts, Uint32Array.from(mesh.indices)));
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
    // steps up to 60 cm (also the lip where a cave mouth meets the terrain: the terrain hole is cut in 1 m cells), needs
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
