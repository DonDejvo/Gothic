import { mat4, vec3 } from 'gl-matrix';

const WORLD_UP = vec3.fromValues(0, 1, 0);

/**
 * Perspective projection with reversed depth and no far plane.
 *
 * Depth written = near / distance: 1.0 at the near plane, falling toward 0 far away.
 * Why: float depth has most precision near 0, and distant geometry ends up there, so
 * a 2 km view has no z-fighting even with near = 0.1 m. No far plane = nothing gets clipped.
 *
 * @param {mat4} out
 * @param {number} fovY    vertical field of view, radians
 * @param {number} aspect  width / height
 * @param {number} near
 */
export function reversedInfinitePerspective(out, fovY, aspect, near) {
  const f = 1 / Math.tan(fovY / 2);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[11] = -1; // clip w = -z (distance in front of the camera)
  out[14] = near; // clip z = near  -> depth = near / distance
  return out;
}

export class Camera {
  constructor() {
    this.position = vec3.fromValues(1024, 120, 1024);
    /** Rotation around the up axis. 0 = looking north (-z), +90 degrees = east (+x). */
    this.yaw = 0;
    /** Up/down angle. 0 = horizontal, positive = looking up. */
    this.pitch = 0;
    this.fovY = (60 * Math.PI) / 180;
    this.aspect = 1;
    this.near = 0.1;

    this.forward = vec3.create();
    this.right = vec3.create();
    this.up = vec3.create();
    this.view = mat4.create();
    this.proj = mat4.create();
    this.viewProj = mat4.create();
    this._target = vec3.create();
  }

  update() {
    const cp = Math.cos(this.pitch);
    vec3.set(this.forward, Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
    vec3.set(this.right, Math.cos(this.yaw), 0, Math.sin(this.yaw));
    vec3.cross(this.up, this.right, this.forward);

    vec3.add(this._target, this.position, this.forward);
    mat4.lookAt(this.view, this.position, this._target, WORLD_UP);
    reversedInfinitePerspective(this.proj, this.fovY, this.aspect, this.near);
    mat4.multiply(this.viewProj, this.proj, this.view);
  }

  /** tan of half the horizontal / vertical field of view (used to build view rays). */
  get tanHalfFovY() {
    return Math.tan(this.fovY / 2);
  }
  get tanHalfFovX() {
    return Math.tan(this.fovY / 2) * this.aspect;
  }
}
