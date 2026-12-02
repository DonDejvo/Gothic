import { describe, expect, it } from 'vitest';
import { advanceHours, dayLight, sunDirection } from '../engine/world/dayCycle.js';

describe('day cycle', () => {
  it('sun rises east at 4:00, highest south at noon, sets west at 20:00, below at midnight', () => {
    const rise = sunDirection(4);
    const noon = sunDirection(12);
    const set = sunDirection(20);
    expect(rise[0]).toBeCloseTo(1);
    expect(rise[1]).toBeCloseTo(0);
    expect(noon[1]).toBeCloseTo(Math.sin((60 * Math.PI) / 180));
    expect(noon[2]).toBeGreaterThan(0); // +z = south
    expect(set[0]).toBeCloseTo(-1);
    expect(sunDirection(0)[1]).toBeLessThan(0);
    // night starts late: still daylight at 19:00, no stars before 21:00, full night at midnight
    expect(dayLight(19).sunElevation).toBeGreaterThan(5);
    expect(dayLight(21).stars).toBeLessThan(0.2);
    expect(dayLight(22.5).stars).toBe(1);
    expect(dayLight(0).stars).toBe(1);
  });

  it('day is bright, night is moonlit with stars, colors change smoothly', () => {
    const noon = dayLight(12);
    const night = dayLight(0);
    expect(noon.lightColor[0]).toBeGreaterThan(2);
    expect(noon.stars).toBe(0);
    expect(night.lightDir[1]).toBeGreaterThan(0.5); // the moon, high up
    expect(night.lightColor[2]).toBeLessThan(0.5);
    expect(night.stars).toBe(1);
    // no jumps from one minute to the next
    for (let m = 0; m < 24 * 60; m++) {
      const a = dayLight(m / 60);
      const b = dayLight((m + 1) / 60);
      for (let i = 0; i < 3; i++) expect(Math.abs(a.horizon[i] - b.horizon[i])).toBeLessThan(0.05);
    }
  });

  it('24 real minutes per day, wraps around', () => {
    expect(advanceHours(12, 60)).toBeCloseTo(13); // one real minute = one game hour
    expect(advanceHours(23.5, 60)).toBeCloseTo(0.5);
    expect(advanceHours(10, 1, 60)).toBeCloseTo(11); // 60x: one game hour per second
  });
});
