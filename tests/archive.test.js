import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { entryData, entryMode, newEntry, readZip, writeTarGz, writeZip } from '../server/archive.js';

describe('archives for the desktop apps', () => {
  it('zip: entries written and read back, renamed raw copies keep data and Unix mode (links too)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zip-'));
    const a = newEntry('A.app/Contents/run', Buffer.from('#!/bin/sh\necho hi\n'), 0o100755);
    const link = newEntry('A.app/Contents/Current', Buffer.from('Versions/A'), 0o120755);
    const big = newEntry('A.app/data.bin', Buffer.alloc(100000, 7));
    await writeZip(join(dir, 'one.zip'), [a, link, big]);
    const first = await readZip(join(dir, 'one.zip'));
    expect(first.map((e) => e.name)).toEqual(['A.app/Contents/run', 'A.app/Contents/Current', 'A.app/data.bin']);
    // copy raw under a new name (as the macOS app is made)
    await writeZip(join(dir, 'two.zip'), first.map((e) => ({ ...e, name: e.name.replace('A.app', 'Game.app') })));
    const second = await readZip(join(dir, 'two.zip'));
    expect(second[0].name).toBe('Game.app/Contents/run');
    expect(entryData(second[0]).toString()).toBe('#!/bin/sh\necho hi\n');
    expect(entryMode(second[0])).toBe(0o100755);
    expect(entryMode(second[1]) & 0o170000).toBe(0o120000);
    expect(entryData(second[2]).equals(Buffer.alloc(100000, 7))).toBe(true);
  });

  it('tar.gz: ustar headers with mode, type, link, long paths split into prefix + name', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tar-'));
    const long = `game/${'deep/'.repeat(25)}file.txt`; // > 100 bytes
    await writeTarGz(join(dir, 't.tar.gz'), [
      { name: 'game/game', mode: 0o100755, data: Buffer.from('ELF') },
      { name: 'game/lib', mode: 0o040755 },
      { name: 'game/libx.so', mode: 0o120777, link: 'lib/libx.so.1' },
      { name: long, mode: 0o100644, data: Buffer.from('x') },
    ]);
    const t = gunzipSync(await readFile(join(dir, 't.tar.gz')));
    const field = (o, a, n) => t.toString('utf8', o + a, o + a + n).replace(/\0.*$/s, '');
    const headers = [];
    for (let o = 0; o + 512 <= t.length && t[o] !== 0; ) {
      const size = parseInt(field(o, 124, 12), 8);
      headers.push({ name: (field(o, 345, 155) ? field(o, 345, 155) + '/' : '') + field(o, 0, 100), mode: parseInt(field(o, 100, 8), 8), type: field(o, 156, 1), link: field(o, 157, 100) });
      // checksum: sum of the header bytes with the checksum field as spaces
      const h = Buffer.from(t.subarray(o, o + 512));
      h.write('        ', 148);
      expect(parseInt(field(o, 148, 8), 8)).toBe(h.reduce((s, b) => s + b, 0));
      o += 512 + Math.ceil(size / 512) * 512;
    }
    expect(headers).toEqual([
      { name: 'game/game', mode: 0o755, type: '0', link: '' },
      { name: 'game/lib/', mode: 0o755, type: '5', link: '' },
      { name: 'game/libx.so', mode: 0o777, type: '2', link: 'lib/libx.so.1' },
      { name: long, mode: 0o644, type: '0', link: '' },
    ]);
  });
});
