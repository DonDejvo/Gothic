import { vec3 } from 'gl-matrix';

const MAX_PITCH = (89 * Math.PI) / 180;

/** Free-fly debug camera: moves along the view direction, can't go below the ground. */
export class FlyController {
  constructor() {
    this.speed = 30; // m/s
    this.fastMultiplier = 5;
    this.minHeightAboveGround = 1.7;
  }

  /**
   * @param {number} dt seconds
   * @param {import('../core/input.js').Input} input
   * @param {import('./camera.js').Camera} camera
   * @param {{ size: number, groundAt: (x: number, z: number) => number }} world
   */
  update(dt, input, camera, world) {
    const look = input.consumeLook();
    camera.yaw += look.x;
    camera.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, camera.pitch - look.y));
    camera.update(); // refresh forward/right for this frame's movement

    const m = input.move;
    const speed = this.speed * (input.fast ? this.fastMultiplier : 1) * dt;
    const p = camera.position;
    vec3.scaleAndAdd(p, p, camera.forward, m.z * speed);
    vec3.scaleAndAdd(p, p, camera.right, m.x * speed);
    p[1] += m.y * speed;

    p[0] = Math.max(0, Math.min(world.size, p[0]));
    p[2] = Math.max(0, Math.min(world.size, p[2]));
    p[1] = Math.max(p[1], world.groundAt(p[0], p[2]) + this.minHeightAboveGround);
  }
}
