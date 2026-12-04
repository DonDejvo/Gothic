import { describe, expect, it } from 'vitest';
import { quantile, summarize } from '../engine/debug/stats.js';

describe('profiler statistics', () => {
  it('interpolates quantiles between samples', () => {
    const s = [10, 20, 30, 40];
    expect(quantile(s, 0)).toBe(10);
    expect(quantile(s, 0.5)).toBe(25);
    expect(quantile(s, 0.25)).toBe(17.5);
    expect(quantile(s, 1)).toBe(40);
    expect(quantile([7], 0.75)).toBe(7);
    expect(quantile([], 0.5)).toBeNaN();
  });

  it('summarizes unsorted samples; one spike barely moves the median', () => {
    const frames = [16, 17, 16, 18, 16, 17, 16, 200];
    const r = summarize(frames);
    expect(r.count).toBe(8);
    expect(r.min).toBe(16);
    expect(r.max).toBe(200);
    expect(r.median).toBe(16.5);
    expect(r.q1).toBe(16);
    expect(r.q3).toBeCloseTo(17.25);
  });
});
