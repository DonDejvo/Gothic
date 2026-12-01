import { describe, expect, it } from 'vitest';
import { surfaceNets } from '../gen/caves/surfaceNets.js';

// a hollow sphere of radius R (air inside, rock outside), centred in a grid
function sphereField(n, voxel, R) {
  const c = ((n - 1) * voxel) / 2;
  const f = new Float32Array(n * n * n);
  for (let k = 0; k < n; k++)
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) f[i + n * (j + n * k)] = Math.hypot(i * voxel - c, j * voxel - c, k * voxel - c) - R;
  return { f, c };
}

describe('surface nets', () => {
  const n = 24;
  const voxel = 0.5;
  const R = 4;
  const { f, c } = sphereField(n, voxel, R);
  const mesh = surfaceNets(f, n, n, n, [0, 0, 0], voxel);
  const P = (i) => [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]];

  it('vertices lie on the sphere', () => {
    expect(mesh.positions.length / 3).toBeGreaterThan(500);
    for (let i = 0; i < mesh.positions.length / 3; i++) {
      const [x, y, z] = P(i);
      expect(Math.abs(Math.hypot(x - c, y - c, z - c) - R)).toBeLessThan(voxel * 0.5);
    }
  });

  it('normals point inward (into the air)', () => {
    for (let i = 0; i < mesh.positions.length / 3; i++) {
      const [x, y, z] = P(i);
      const out = [(x - c) / R, (y - c) / R, (z - c) / R];
      const d = out[0] * mesh.normals[i * 3] + out[1] * mesh.normals[i * 3 + 1] + out[2] * mesh.normals[i * 3 + 2];
      expect(d).toBeLessThan(-0.8);
    }
  });

  it('surface is closed: every edge is shared by exactly two triangles', () => {
    const count = new Map();
    const idx = mesh.indices;
    for (let t = 0; t < idx.length; t += 3) {
      for (const [a, b] of [[idx[t], idx[t + 1]], [idx[t + 1], idx[t + 2]], [idx[t + 2], idx[t]]]) {
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        count.set(key, (count.get(key) ?? 0) + 1);
      }
    }
    for (const v of count.values()) expect(v).toBe(2);
  });

  it('triangles face the air (wound counter-clockwise seen from the centre)', () => {
    const idx = mesh.indices;
    let wrong = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const [a, b, cc] = [P(idx[t]), P(idx[t + 1]), P(idx[t + 2])];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const w = [cc[0] - a[0], cc[1] - a[1], cc[2] - a[2]];
      const nrm = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const out = [a[0] - c, a[1] - c, a[2] - c];
      if (nrm[0] * out[0] + nrm[1] * out[1] + nrm[2] * out[2] > 0) wrong++;
    }
    expect(wrong).toBe(0);
  });
});
