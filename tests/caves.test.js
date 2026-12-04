import { describe, expect, it } from 'vitest';
import { surfaceNets } from '../gen/caves/surfaceNets.js';
import { clipMesh, packCaves, packHoles, caveShapes, addSkirt, SKIRT, CLUSTER_TRIANGLES, HOLE_SAMPLES } from '../gen/caves/caveGenerator.js';
import { cutTerrain } from '../engine/physics/physics.js';
import { scatterCaves } from '../gen/scatter/caveScatter.js';

/** A field on an n³ grid: air (negative) inside a sphere of radius r around the grid center. */
function sphereField(n, r) {
  const f = new Float32Array(n * n * n);
  const c = (n - 1) / 2;
  for (let k = 0; k < n; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) f[i + n * (j + n * k)] = Math.hypot(i - c, j - c, k - c) - r;
  return { f, c };
}

/** How many triangles use each undirected edge. */
function edgeUse(indices) {
  const use = new Map();
  for (let t = 0; t < indices.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = indices[t + e];
      const b = indices[t + ((e + 1) % 3)];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      use.set(key, (use.get(key) ?? 0) + 1);
    }
  }
  return use;
}

describe('surface nets', () => {
  const n = 16;
  const { f, c } = sphereField(n, 5.3);
  const net = surfaceNets(f, n, n, n, [0, 0, 0], 1);

  it('is closed: every edge belongs to exactly two triangles', () => {
    expect(net.indices.length).toBeGreaterThan(100);
    for (const count of edgeUse(net.indices).values()) expect(count).toBe(2);
  });

  it('faces the air: every triangle is counter-clockwise seen from inside the sphere', () => {
    const p = net.positions;
    for (let t = 0; t < net.indices.length; t += 3) {
      const [a, b, d] = [net.indices[t], net.indices[t + 1], net.indices[t + 2]];
      const u = [p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]];
      const v = [p[d * 3] - p[a * 3], p[d * 3 + 1] - p[a * 3 + 1], p[d * 3 + 2] - p[a * 3 + 2]];
      const nrm = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const toCenter = [c - p[a * 3], c - p[a * 3 + 1], c - p[a * 3 + 2]];
      expect(nrm[0] * toCenter[0] + nrm[1] * toCenter[1] + nrm[2] * toCenter[2]).toBeGreaterThan(0);
    }
  });
});

describe('clipMesh', () => {
  it('keeps the side with s <= 0, shares cut vertices, carries values', () => {
    // two triangles forming a square 0..2 in x/z; s = x - 1 cuts it in the middle
    const mesh = { positions: [0, 0, 0, 2, 0, 0, 0, 0, 2, 2, 0, 2], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], indices: [0, 2, 1, 1, 2, 3] };
    const s = [-1, 1, -1, 1];
    const value = [10, 20, 10, 20];
    const part = [7, 8, 7, 8];
    const out = clipMesh(mesh, s, { floats: [value], ints: [part] });
    for (let v = 0; v < out.positions.length / 3; v++) {
      if (!out.indices.includes(v)) continue;
      expect(out.positions[v * 3]).toBeLessThanOrEqual(1 + 1e-9);
    }
    // the cut vertices on the shared diagonal are used by both triangles' pieces: no crack
    const used = new Set(out.indices);
    const cutVerts = [...used].filter((v) => v >= 4);
    expect(cutVerts.length).toBe(3); // x = 1 on the bottom edge, the top edge and the diagonal (made once, shared: else 4)
    for (const v of cutVerts) {
      expect(value[v]).toBeCloseTo(15);
      expect(part[v]).toBe(7);
    }
  });
});

describe('caveShapes', () => {
  it('tunnel radius runs from chamber to chamber by length', () => {
    const shapes = caveShapes({
      nodes: [{ id: 'a', p: [0, 0, 0], r: 2 }, { id: 'b', p: [20, 0, 0], r: 6 }],
      tunnels: [{ from: 'a', to: 'b', via: [[10, 0, 0]] }],
    });
    const tubes = shapes.filter((s) => s.kind === 1);
    expect(tubes.length).toBe(2);
    expect(tubes[0].ra).toBe(2);
    expect(tubes[0].rb).toBeCloseTo(4);
    expect(tubes[1].rb).toBeCloseTo(6);
    expect(tubes[0].part).toBe(2); // parts: chambers 0, 1, then the tunnel
  });
});

describe('packCaves', () => {
  it('pads each part to whole 64-triangle clusters with empty triangles', () => {
    const tri = (o) => [o, o + 1, o + 2];
    const positions = [];
    const indices = [];
    const part = [];
    // part 0: 70 triangles, part 1: 5 triangles
    for (let t = 0; t < 75; t++) {
      positions.push(t, 0, 0, t + 1, 0, 0, t, 0, 1);
      indices.push(...tri(t * 3));
      part.push(t < 70 ? 0 : 1, t < 70 ? 0 : 1, t < 70 ? 0 : 1);
    }
    const n = positions.length / 3;
    const cave = { id: 'c', positions, normals: new Array(n * 3).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), rim: new Array(n).fill(0), part, indices, holeTiles: [], stats: { grid: '', voxel: 0.5, triangles: 75, ms: 0 } };
    const { mesh, caves } = packCaves([cave], new Uint32Array(n));
    const per = CLUSTER_TRIANGLES * 3;
    expect(mesh.indices.length % per).toBe(0);
    expect(caves[0].clusterCount).toBe(3); // 70 -> 2 clusters, 5 -> 1
    // cluster 2 = part 1 only: 5 real triangles, the rest empty
    let empty = 0;
    for (let t = 2 * per; t < 3 * per; t += 3) if (mesh.indices[t] === mesh.indices[t + 1] && mesh.indices[t + 1] === mesh.indices[t + 2]) empty++;
    expect(empty).toBe(CLUSTER_TRIANGLES - 5);
  });

  it('merges hole tiles of two caves by the lower value', () => {
    const per = HOLE_SAMPLES * HOLE_SAMPLES;
    const a = new Float32Array(per).fill(1);
    const b = new Float32Array(per).fill(1);
    a[0] = -0.5;
    b[1] = -1;
    const holes = packHoles([{ holeTiles: [{ i: 3, j: 4, data: a }] }, { holeTiles: [{ i: 3, j: 4, data: b }] }]);
    expect(holes.tiles).toEqual([[3, 4]]);
    expect(holes.data[0]).toBeLessThan(128);
    expect(holes.data[1]).toBe(0);
    expect(holes.data[2]).toBe(255);
  });
});

describe('physics terrain cut at a cave opening', () => {
  it('drops the terrain inside the opening and cuts the triangles along its edge', () => {
    // flat 8 x 8 m chunk; opening = circle of radius 2.5 around (4, 4)
    const at = () => 10;
    const maskAt = (i, j) => Math.hypot(i - 4, j - 4) - 2.5;
    const { vertices, indices } = cutTerrain(0, 0, 8, 8, at, maskAt);
    let area = 0;
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
      const ux = vertices[b * 3] - vertices[a * 3];
      const uz = vertices[b * 3 + 2] - vertices[a * 3 + 2];
      const vx = vertices[c * 3] - vertices[a * 3];
      const vz = vertices[c * 3 + 2] - vertices[a * 3 + 2];
      area += Math.abs(ux * vz - uz * vx) / 2;
      // no kept triangle center inside the opening (beyond the few cm kept on purpose)
      const cx = (vertices[a * 3] + vertices[b * 3] + vertices[c * 3]) / 3;
      const cz = (vertices[a * 3 + 2] + vertices[b * 3 + 2] + vertices[c * 3 + 2]) / 3;
      expect(Math.hypot(cx - 4, cz - 4)).toBeGreaterThan(2.3);
    }
    // 64 m² minus the circle (19.6 m²), give or take the straight cuts across the 1 m cells
    expect(area).toBeGreaterThan(64 - 19.6 - 1.5);
    expect(area).toBeLessThan(64 - 19.6 + 1.5);
  });
});

describe('cave scatter', () => {
  // a 20 x 20 m floor (two triangles facing up) and the same as a ceiling (facing down), 10 m below the ground
  const quad = (y, up) => ({
    positions: [0, y, 0, 20, y, 0, 0, y, 20, 20, y, 20],
    indices: up ? [0, 2, 1, 1, 2, 3] : [0, 1, 2, 1, 3, 2],
    rim: [0, 0, 0, 0],
  });
  const models = [{ id: 'mush_1', group: 'mush' }, { id: 'root_1', group: 'root' }];
  const rules = [{ model: 'mush', density: 50, scale: [1, 1], surface: 'floor' }, { model: 'root', density: 50, scale: [1, 1], surface: 'ceiling' }];

  it('puts floor rules on floors, ceiling rules on ceilings, about area x density / 1000 each, dark underground', () => {
    const r = scatterCaves([quad(0, true), quad(5, false)], rules, models, () => 10, 1);
    expect(r.perModel.mush).toBeGreaterThan(10); // 400 m² x 50 / 1000 = 20 expected
    expect(r.perModel.mush).toBeLessThan(30);
    expect(r.perModel.root).toBeGreaterThan(10);
    for (let o = 0; o < r.count; o++) {
      const isRoot = r.data[o * 8 + 5] === 1;
      expect(r.data[o * 8 + 1]).toBeCloseTo(isRoot ? 5 : 0, 0);
      expect(r.data[o * 8 + 6]).toBeGreaterThan(0.8); // 5-10 m under the ground: hardly any daylight
    }
  });

  it('places nothing at an opening (rim weight > 0) and is the same every time', () => {
    const open = { ...quad(0, true), rim: [0, 1, 0, 0] }; // vertex 1 is in both triangles
    expect(scatterCaves([open], rules, models, () => 10, 1).count).toBe(0);
    const a = scatterCaves([quad(0, true)], rules, models, () => 10, 3);
    const b = scatterCaves([quad(0, true)], rules, models, () => 10, 3);
    expect(a.data).toEqual(b.data);
  });
});

describe('addSkirt', () => {
  it('hangs a two-sided band down from every open edge, and none from shared edges', () => {
    // a square (2 triangles): 4 open edges, 1 shared diagonal
    const mesh = { positions: [0, 5, 0, 1, 5, 0, 0, 5, 1, 1, 5, 1], normals: [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], indices: [0, 2, 1, 1, 2, 3] };
    const rim = [1, 1, 1, 1];
    const part = [3, 3, 3, 3];
    addSkirt(mesh, rim, part);
    expect(mesh.positions.length / 3).toBe(8); // each corner once more, lower
    expect(mesh.indices.length / 3).toBe(2 + 4 * 4); // 4 open edges x 2 triangles x 2 sides
    for (let v = 4; v < 8; v++) {
      expect(mesh.positions[v * 3 + 1]).toBeCloseTo(5 - SKIRT);
      expect(rim[v]).toBe(1);
      expect(part[v]).toBe(3);
    }
  });
});
