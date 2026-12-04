import { afterEach, describe, expect, it } from 'vitest';
import { installPackFetch } from '../engine/io/pack.js';

describe('game.pack fetch', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('answers /assets/... from the pack, everything else from the network, and can be undone', async () => {
    globalThis.location = /** @type {any} */ (new URL('http://localhost:8080/index.html'));
    const net = [];
    globalThis.fetch = /** @type {any} */ (async (u) => (net.push(String(u)), new Response('net', { status: 404 })));
    // data: [16 bytes "head"] + file a (3 bytes, padded to 16) + file b
    const data = new Uint8Array(48);
    data.set([1, 2, 3], 16);
    data.set([9, 8, 7, 6], 32);
    const undo = installPackFetch({ data: data.buffer, start: 16, files: { 'assets/world/a.bin': [0, 3], 'assets/models/b.json': [16, 4] } });
    const a = await fetch('/assets/world/a.bin');
    expect([...new Uint8Array(await a.arrayBuffer())]).toEqual([1, 2, 3]);
    const b = await fetch('http://localhost:8080/assets/models/b.json');
    expect(b.headers.get('content-type')).toBe('application/json');
    expect((await b.arrayBuffer()).byteLength).toBe(4);
    expect((await fetch('/assets/missing.bin')).status).toBe(404);
    expect(net).toEqual(['/assets/missing.bin']);
    undo();
    expect((await fetch('/assets/world/a.bin')).status).toBe(404); // the network again
  });
});
