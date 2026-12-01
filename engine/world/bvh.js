// Bounding volume hierarchy over static objects (boxes), for frustum culling on the CPU.
//
// Layout (flat, depth-first): node i = 8 floats in `nodes`:
//   [minX, minY, minZ, first, maxX, maxY, maxZ, count]   (first / count stored as u32 bits)
// first..first+count = the node's objects in BVH order: every node, inner or leaf, covers ONE
// contiguous range, because objects are reordered into leaf order (`order[k]` = original index of the
// k-th object). So a node fully inside the frustum is accepted as one range, without visiting children.
// Left child = i + 1; right child index in `right[i]` (0 = leaf).
// Build: median split along the longest axis of the node box, leaves hold <= 4 objects.

import { OUTSIDE, testBox } from '../math/frustum.js';

const LEAF_SIZE = 4;

export class Bvh {
  /**
   * @param {Float32Array} boxes  6 floats per object: min xyz, max xyz
   */
  constructor(boxes) {
    const n = boxes.length / 6;
    this.count = n;
    /** original object index of each BVH slot */
    this.order = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.order[i] = i;
    const maxNodes = Math.max(1, 2 * Math.ceil(n / LEAF_SIZE) * 2);
    const nodes = new Float32Array(maxNodes * 8);
    const words = new Uint32Array(nodes.buffer);
    const right = new Uint32Array(maxNodes);
    const centers = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) centers[i * 3 + k] = (boxes[i * 6 + k] + boxes[i * 6 + 3 + k]) / 2;
    let used = 0;

    const order = this.order;
    const build = (start, end) => {
      const node = used++;
      const o = node * 8;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let k = start; k < end; k++) {
        const b = order[k] * 6;
        x0 = Math.min(x0, boxes[b]);
        y0 = Math.min(y0, boxes[b + 1]);
        z0 = Math.min(z0, boxes[b + 2]);
        x1 = Math.max(x1, boxes[b + 3]);
        y1 = Math.max(y1, boxes[b + 4]);
        z1 = Math.max(z1, boxes[b + 5]);
      }
      nodes.set([x0, y0, z0, 0, x1, y1, z1, 0], o);
      words[o + 3] = start;
      words[o + 7] = end - start;
      if (end - start <= LEAF_SIZE) return node;
      // split at the median along the longest axis
      const ext = [x1 - x0, y1 - y0, z1 - z0];
      const axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
      const slice = Array.from(order.subarray(start, end)).sort((a, b) => centers[a * 3 + axis] - centers[b * 3 + axis]);
      order.set(slice, start);
      const mid = (start + end) >> 1;
      build(start, mid); // left child = node + 1
      right[node] = build(mid, end);
      return node;
    };
    if (n) build(0, n);
    this.nodeCount = used;
    this.nodes = nodes.subarray(0, used * 8);
    this.words = words.subarray(0, used * 8);
    this.right = right.subarray(0, used);
    this.boxes = boxes;
    this.stack = new Uint32Array(64 * 2);
    this.stats = { visited: 0 };
  }

  /**
   * Objects whose box may be inside the frustum, as BVH slots (use `order` for the original index).
   * Leaves straddling a frustum plane test their objects one by one.
   * @param {Float32Array} planes  from extractPlanes
   * @param {number} planeCount
   * @param {Uint32Array} out
   * @param {{ boxes: Float32Array, count: number } | null} [debug]  if given: every node where the walk
   *   decided something, 8 floats each: min xyz, result, max xyz, 0. Result: 0 = fully inside (whole range
   *   accepted), 1 = leaf on the edge of the view (objects tested one by one), 2 = outside (rejected).
   * @returns {number} how many slots were written
   */
  queryFrustum(planes, planeCount, out, debug = null) {
    let n = 0;
    this.stats.visited = 0;
    if (!this.count) return 0;
    const { nodes, words, right, boxes, order, stack } = this;
    if (debug) debug.count = 0;
    const record = (o, result) => {
      if (!debug || (debug.count + 1) * 8 > debug.boxes.length) return;
      debug.boxes.set([nodes[o], nodes[o + 1], nodes[o + 2], result, nodes[o + 4], nodes[o + 5], nodes[o + 6], 0], debug.count * 8);
      debug.count++;
    };
    let sp = 0;
    stack[sp++] = 0;
    stack[sp++] = (1 << planeCount) - 1; // planes still to test
    while (sp) {
      const mask0 = stack[--sp];
      const node = stack[--sp];
      this.stats.visited++;
      const o = node * 8;
      const mask = mask0 === 0 ? 0 : testBox(planes, planeCount, mask0, nodes[o], nodes[o + 1], nodes[o + 2], nodes[o + 4], nodes[o + 5], nodes[o + 6]);
      if (mask === OUTSIDE) {
        record(o, 2);
        continue;
      }
      const first = words[o + 3];
      const count = words[o + 7];
      if (mask === 0) {
        record(o, 0);
        for (let k = 0; k < count; k++) out[n++] = first + k; // fully inside: the whole range
        continue;
      }
      if (right[node] === 0) {
        record(o, 1);
        for (let k = first; k < first + count; k++) {
          const b = order[k] * 6;
          if (testBox(planes, planeCount, mask, boxes[b], boxes[b + 1], boxes[b + 2], boxes[b + 3], boxes[b + 4], boxes[b + 5]) !== OUTSIDE) out[n++] = k;
        }
        continue;
      }
      stack[sp++] = right[node];
      stack[sp++] = mask;
      stack[sp++] = node + 1;
      stack[sp++] = mask;
    }
    return n;
  }
}
