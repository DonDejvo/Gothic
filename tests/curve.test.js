import { describe, expect, it } from 'vitest';
import { curveOutline, curvePieces, TOLERANCE } from '../engine/math/curve.js';
import { distanceToSegment, findSelfIntersection } from '../engine/math/polygon.js';

const dist = (p, poly) => Math.min(...poly.map((q, i) => (i + 1 < poly.length ? distanceToSegment(p[0], p[1], q, poly[i + 1]) : Infinity)));

describe('curves through control points', () => {
  const square = [[0, 0], [100, 0], [100, 100], [0, 100]];

  it('passes through every control point', () => {
    const out = curveOutline(square, true);
    for (const p of square) expect(out.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-9)).toBe(true);
    expect(out.length).toBeGreaterThan(8); // curved: more than the 4 corners
    expect(findSelfIntersection(out)).toBeNull();
  });

  it('sharp points keep straight edges: an all-sharp square is the square', () => {
    const sharp = square.map(([x, z]) => [x, z, 1]);
    expect(curveOutline(sharp, true)).toEqual(square);
  });

  it('collinear points and the ends of a 2-point line stay straight (no extra points)', () => {
    expect(curveOutline([[0, 0], [50, 0]], false)).toEqual([[0, 0], [50, 0]]);
    const line = curveOutline([[0, 0], [50, 0], [100, 0]], false);
    for (const p of line) expect(p[1]).toBeCloseTo(0, 9);
  });

  it('the polyline stays within the tolerance of the true curve (checked against a much finer one)', () => {
    const pts = [[0, 0], [80, 30], [160, -20], [240, 40]];
    const coarse = curveOutline(pts, false);
    const fine = curveOutline(pts, false, 0.01);
    for (const p of fine) expect(dist(p, coarse)).toBeLessThanOrEqual(TOLERANCE + 0.05);
  });

  it('one piece per control segment, each from point k to k+1', () => {
    const pieces = curvePieces(square, true);
    expect(pieces.length).toBe(4);
    pieces.forEach((piece, k) => {
      expect(piece[0]).toEqual(square[k]);
      expect(piece[piece.length - 1]).toEqual(square[(k + 1) % 4]);
    });
  });
});
