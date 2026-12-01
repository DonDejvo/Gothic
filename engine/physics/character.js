// The player's body: a capsule (a vertical segment with a radius) moved through the static world
// (engine/physics/world.js) without a physics engine: "kinematic" = we decide the motion, collisions only stop it.
//
// Each frame:
//   1. velocity: walking toward the wished direction (fast on the ground, slowly in the air), gravity, jump
//   2. move in small steps (never more than half the radius at once, so nothing is tunneled through)
//   3. after each step push the capsule out of everything it overlaps (a few rounds): for each triangle / capsule
//      the closest point between it and the capsule's segment; closer than the radius = overlap, pushed out along
//      the line between the two points. Ground (a surface facing up, at most MAX_SLOPE steep) pushes straight up
//      instead, so standing on a slope doesn't slide; steeper surfaces are walls: gravity slides you down them.
//      Triangles block from their front side only (see resolve).
//      The velocity loses its part going into what was hit (you slide along walls instead of stopping dead).
//   4. walking downhill: if the feet were on the ground and are not anymore (and you didn't jump), the capsule is
//      pulled down up to SNAP meters to stay on the ground instead of flying off every little slope.

import { closestSegmentSegment, closestSegmentTriangle } from './geometry.js';

export const MAX_SLOPE = 50; // degrees: steeper is a wall
const GROUND_Y = Math.cos((MAX_SLOPE * Math.PI) / 180);
const GRAVITY = 22;
const SNAP = 0.45;
const ITERATIONS = 4;

export class Character {
  /**
   * @param {import('./world.js').PhysicsWorld} world
   * @param {{ radius?: number, height?: number }} [size]
   */
  constructor(world, { radius = 0.35, height = 1.8 } = {}) {
    this.world = world;
    this.radius = radius;
    this.height = height;
    this.position = [0, 0, 0]; // feet
    this.velocity = [0, 0, 0];
    this.grounded = false;
    this.walkSpeed = 4.5;
    this.runSpeed = 9;
    this.jumpSpeed = 6.5;
  }

  /** Put the feet at p (e.g. the player start), standing still. */
  place(p) {
    this.position = [p[0], p[1], p[2]];
    this.velocity = [0, 0, 0];
    this.resolve();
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
    const accel = this.grounded ? 40 : 6;
    for (const [k, w] of [[0, wish[0]], [2, wish[1]]]) {
      const target = w * speed;
      const d = target - v[k];
      v[k] += Math.sign(d) * Math.min(Math.abs(d), accel * dt);
    }
    const wasGrounded = this.grounded;
    if (jump && this.grounded) {
      v[1] = this.jumpSpeed;
      this.grounded = false;
    }
    v[1] -= GRAVITY * dt;
    // move in steps of at most half the radius
    const dist = Math.hypot(v[0], v[1], v[2]) * dt;
    const steps = Math.max(1, Math.ceil(dist / (this.radius * 0.5)));
    this.grounded = false;
    for (let s = 0; s < steps; s++) {
      for (let k = 0; k < 3; k++) this.position[k] += (v[k] * dt) / steps;
      this.resolve();
    }
    // stay on the ground when walking downhill
    if (wasGrounded && !this.grounded && v[1] <= 0 && !jump) {
      const before = [...this.position];
      this.position[1] -= SNAP;
      this.resolve();
      if (!this.grounded) this.position = before;
    }
    if (this.grounded && v[1] < 0) v[1] = 0;
    // safety: never below the terrain outside caves (e.g. after teleporting)
    const g = this.world.groundAt(this.position[0], this.position[2]);
    if (this.position[1] < g - 3 && !this.world.caveAround(this.position[0], this.position[2])) {
      this.position[1] = g;
      v[1] = 0;
    }
  }

  /** Push the capsule out of everything it overlaps. */
  resolve() {
    const r = this.radius;
    const p = this.position;
    for (let it = 0; it < ITERATIONS; it++) {
      const a = [p[0], p[1] + r, p[2]]; // bottom sphere center
      const b = [p[0], p[1] + this.height - r, p[2]]; // top sphere center
      const { tris, caps } = this.world.query(p[0] - r - 0.1, p[1] - 0.1, p[2] - r - 0.1, p[0] + r + 0.1, p[1] + this.height + 0.1, p[2] + r + 0.1);
      let moved = false;
      const push = (s, t, fallbackN) => {
        let n = [s[0] - t[0], s[1] - t[1], s[2] - t[2]];
        let d = Math.hypot(n[0], n[1], n[2]);
        if (d >= r) return;
        if (d < 1e-6) {
          n = fallbackN;
          d = 0;
        } else n = n.map((x) => x / d);
        const depth = r - d + 1e-4;
        if (n[1] > GROUND_Y) {
          // ground: straight up (no sliding down walkable slopes)
          p[1] += depth / n[1];
          this.grounded = true;
          if (this.velocity[1] < 0) this.velocity[1] = 0;
        } else {
          for (let k = 0; k < 3; k++) p[k] += n[k] * depth;
          const into = this.velocity[0] * n[0] + this.velocity[1] * n[1] + this.velocity[2] * n[2];
          if (into < 0) for (let k = 0; k < 3; k++) this.velocity[k] -= n[k] * into;
        }
        moved = true;
        // the segment moved: later contacts in this round use the new position
        a[0] = b[0] = p[0];
        a[2] = b[2] = p[2];
        a[1] = p[1] + r;
        b[1] = p[1] + this.height - r;
      };
      for (const t of tris) {
        // surfaces block from their FRONT side only: terrain faces up, cave walls face into the cave, rock hulls
        // face out. So under the terrain (in a cave tunnel) the terrain above does not push you down.
        const n = triNormal(t);
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
        const c = closestSegmentTriangle(a, b, t[0], t[1], t[2]);
        const side = (c.s[0] - c.t[0]) * n[0] + (c.s[1] - c.t[1]) * n[1] + (c.s[2] - c.t[2]) * n[2];
        const midSide = (mid[0] - t[0][0]) * n[0] + (mid[1] - t[0][1]) * n[1] + (mid[2] - t[0][2]) * n[2];
        if (side < -1e-6 || (side <= 1e-6 && midSide < 0)) continue; // behind it
        push(c.s, c.t, n);
      }
      for (const c of caps) {
        const q = closestSegmentSegment(a, b, c.a, c.b);
        const d = Math.hypot(q.s[0] - q.t[0], q.s[1] - q.t[1], q.s[2] - q.t[2]);
        if (d < r + c.r) {
          // treat as a contact with the capsule's surface point
          const n = d > 1e-6 ? [(q.s[0] - q.t[0]) / d, (q.s[1] - q.t[1]) / d, (q.s[2] - q.t[2]) / d] : [1, 0, 0];
          const surf = [q.t[0] + n[0] * c.r, q.t[1] + n[1] * c.r, q.t[2] + n[2] * c.r];
          push(q.s, surf, n);
        }
      }
      if (!moved) break;
    }
  }
}

function triNormal(t) {
  const u = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]];
  const v = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]];
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const l = Math.hypot(...n) || 1;
  return n.map((x) => x / l);
}
