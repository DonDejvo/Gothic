/**
 * Calls `frame(dt, time)` every display refresh. dt is capped so a background tab or a breakpoint
 * doesn't make the camera jump across the world.
 * @param {(dt: number, time: number) => void} frame
 */
export function startLoop(frame) {
  let last = performance.now();
  const tick = (now) => {
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    frame(dt, now / 1000);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
