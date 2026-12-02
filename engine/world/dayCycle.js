// Time of day -> the light of the world: where the sun (or at night the moon) is, its color, the sky colors
// (which are also the fog color), how much the stars show. Pure math, no GPU (tested in tests/dayCycle.test.js).
//
// Time in hours, 0..24 (12 = noon). One game day = 24 real minutes by default (1 game hour per real minute).
// Sun path (a long summer day, user decision: night starts late): rises in the east (+x) at SUNRISE (4:00), highest in
// the south (+z) at 12:00 (SUN_PEAK above the horizon), sets in the west (-x) at SUNSET (20:00); twilight until ~21:30, dark from ~22:00.
// The 16 hours of day and 8 hours of night each run through half a circle; below the horizon the motion is eased
// (slow right after sunset and before sunrise). The moon is opposite the sun: highest at midnight.
// At night the "sun" light of the shaders is the moon (dim, blue): one light, everything else stays the same.

export const DAY_MINUTES = 24; // real minutes per game day
export const SUN_PEAK = (60 * Math.PI) / 180;
export const SUNRISE = 4;
export const SUNSET = 20;

/** Light keys by sun elevation (degrees): [elevation, sun color, sky zenith, sky horizon]. Linear colors. */
const KEYS = [
  [-18, [0, 0, 0], [0.006, 0.009, 0.025], [0.02, 0.026, 0.05]], // deep night
  [-8, [0, 0, 0], [0.02, 0.03, 0.075], [0.06, 0.06, 0.1]], // late twilight
  [-2, [0.25, 0.08, 0.04], [0.06, 0.08, 0.2], [0.32, 0.2, 0.22]], // dusk / dawn
  [5, [1.9, 0.9, 0.4], [0.14, 0.22, 0.45], [0.78, 0.52, 0.36]], // golden hour
  [18, [2.5, 2.1, 1.6], [0.17, 0.3, 0.58], [0.64, 0.66, 0.7]],
  [40, [2.6, 2.4, 2.1], [0.18, 0.32, 0.6], [0.62, 0.68, 0.74]], // day
];
const MOON_COLOR = [0.16, 0.2, 0.32];

const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const smooth = (t) => t * t * (3 - 2 * t);

/** Direction toward the sun at `hours` (unit vector). */
export function sunDirection(hours) {
  const t = (((hours - SUNRISE) % 24) + 24) % 24; // hours since sunrise
  const day = SUNSET - SUNRISE;
  // night: eased (slow near sunset and sunrise), so the sun stays just below the horizon for a long twilight and
  // real darkness comes late (~22:00)
  const u = (t - day) / (24 - day);
  const h = t < day ? (t / day) * Math.PI : Math.PI + ((1 - Math.cos(u * Math.PI)) / 2) * Math.PI; // 0 at sunrise, PI at sunset
  return [Math.cos(h), Math.sin(h) * Math.sin(SUN_PEAK), Math.sin(h) * Math.cos(SUN_PEAK)];
}

/**
 * @param {number} hours  0..24
 * @returns {{ lightDir: number[], lightColor: number[], zenith: number[], horizon: number[], stars: number, sunElevation: number }}
 *   lightDir/lightColor = the sun by day, the moon by night; stars 0..1; sunElevation in degrees
 */
export function dayLight(hours) {
  const sun = sunDirection(hours);
  const elev = (Math.asin(sun[1]) * 180) / Math.PI;
  let k = 0;
  while (k < KEYS.length - 2 && elev > KEYS[k + 1][0]) k++;
  const a = KEYS[k];
  const b = KEYS[k + 1];
  const t = smooth(Math.min(1, Math.max(0, (elev - a[0]) / (b[0] - a[0]))));
  const sunColor = mix(a[1], b[1], t);
  const zenith = mix(a[2], b[2], t);
  const horizon = mix(a[3], b[3], t);
  // night: the moon takes over the light as the sun's light fades out
  const moonUp = Math.min(1, Math.max(0, (-elev - 2) / 8));
  const useMoon = elev < -3;
  const moon = sun.map((v) => -v);
  return {
    lightDir: useMoon ? moon : sun,
    lightColor: useMoon ? MOON_COLOR.map((v) => v * moonUp) : sunColor,
    zenith,
    horizon,
    stars: Math.min(1, Math.max(0, (-elev - 4) / 10)),
    sunElevation: elev,
  };
}

/** Advance the clock: real seconds -> game hours, wrapped to 0..24. */
export function advanceHours(hours, seconds, speed = 1) {
  const h = hours + (seconds * speed * 24) / (DAY_MINUTES * 60);
  return ((h % 24) + 24) % 24;
}
