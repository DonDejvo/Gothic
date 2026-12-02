// Walking on foot: the camera at the eyes of the physics character (engine/physics/physics.js, Rapier).
// Desktop: WASD walk, Shift run, Space jump, mouse look. Touch: left stick walk, right half look, Jump button.

const MAX_PITCH = (89 * Math.PI) / 180;
export const EYE_HEIGHT = 1.75;

export class WalkController {
  /** @param {import('../physics/physics.js').Character} character */
  constructor(character) {
    this.character = character;
    this.jumpPressed = false; // set by the on-screen Jump button
  }

  /**
   * @param {number} dt
   * @param {import('../core/input.js').Input} input
   * @param {import('./camera.js').Camera} camera
   */
  update(dt, input, camera) {
    const look = input.consumeLook();
    camera.yaw += look.x;
    camera.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, camera.pitch - look.y));
    // walk direction in the ground plane from the view's yaw (forward = (sin yaw, -cos yaw))
    const m = input.move;
    const fx = Math.sin(camera.yaw);
    const fz = -Math.cos(camera.yaw);
    let wx = fx * m.z + Math.cos(camera.yaw) * m.x;
    let wz = fz * m.z + Math.sin(camera.yaw) * m.x;
    const len = Math.hypot(wx, wz);
    if (len > 1) {
      wx /= len;
      wz /= len;
    }
    const jump = input.wasPressed('Space') || this.jumpPressed;
    this.jumpPressed = false;
    this.character.update(dt, [wx, wz], { run: input.fast, jump });
    const p = this.character.position;
    camera.position[0] = p[0];
    camera.position[1] = p[1] + EYE_HEIGHT;
    camera.position[2] = p[2];
  }
}
