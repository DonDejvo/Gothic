// Statistics of measured times. Medians and quartiles instead of averages: one long frame (a hitch, a
// garbage collection) pulls an average up, but barely moves the median.
//
// Quartiles split the sorted samples into four equal parts: Q1 = 25% of the frames were faster than this,
// median = 50%, Q3 = 75%. The box of a box plot spans Q1..Q3 (the "typical" frames); P95 / P99 show the
// slow frames you feel as stutter.

/**
 * Value below which a fraction q (0..1) of the sorted samples lie. Between two samples it interpolates
 * linearly (the usual definition, e.g. a spreadsheet's PERCENTILE): [10, 20, 30, 40], q = 0.5 -> 25.
 * @param {ArrayLike<number>} sorted  ascending
 * @param {number} q
 */
export function quantile(sorted, q) {
  const n = sorted.length;
  if (n === 0) return NaN;
  const pos = (n - 1) * Math.min(1, Math.max(0, q));
  const i = Math.floor(pos);
  const f = pos - i;
  return i + 1 < n ? sorted[i] + (sorted[i + 1] - sorted[i]) * f : sorted[i];
}

/**
 * @typedef {{ count: number, min: number, q1: number, median: number, q3: number, p95: number, p99: number, max: number }} Summary
 */

/**
 * @param {ArrayLike<number>} samples  any order
 * @returns {Summary}
 */
export function summarize(samples) {
  const s = Float64Array.from(samples).sort();
  return {
    count: s.length,
    min: s.length ? s[0] : NaN,
    q1: quantile(s, 0.25),
    median: quantile(s, 0.5),
    q3: quantile(s, 0.75),
    p95: quantile(s, 0.95),
    p99: quantile(s, 0.99),
    max: s.length ? s[s.length - 1] : NaN,
  };
}
