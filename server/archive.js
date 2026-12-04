// Just enough zip / tar for packaging the desktop apps (server/buildApps.js), with Node's zlib only:
//   readZip      the entries of a zip file in memory (no zip64: Electron's zips are far below 4 GB)
//   unzipTo      unpack a zip into a folder (Windows app: no symbolic links in it)
//   writeZip     a zip from entries copied raw from another zip (renamed; compressed bytes, Unix modes and symbolic
//                links kept as they are) + new files (deflated): the macOS app
//   writeTarGz   a .tar.gz (ustar) with Unix modes and symbolic links: the Linux app
// The Unix mode of a zip entry is the top 16 bits of its "external attributes" (zips made on Unix).

import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createGzip, crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

/**
 * @typedef {object} ZipEntry
 * @property {string} name
 * @property {number} method      0 stored, 8 deflate
 * @property {number} crc
 * @property {number} size        uncompressed
 * @property {Buffer} raw         the compressed bytes
 * @property {number} madeBy      "version made by" (high byte 3 = Unix: the attributes hold a Unix mode)
 * @property {number} attr        external attributes
 * @property {number} time
 * @property {number} date
 */

/** @returns {Promise<ZipEntry[]>} */
export async function readZip(file) {
  const b = await readFile(file);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (b.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(`${file}: not a zip file`);
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new Error(`${file}: zip64 is not supported`);
  const out = [];
  for (let k = 0; k < count; k++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error(`${file}: broken central directory`);
    const nameLen = b.readUInt16LE(p + 28);
    const extraLen = b.readUInt16LE(p + 30);
    const commentLen = b.readUInt16LE(p + 32);
    const local = b.readUInt32LE(p + 42);
    const compSize = b.readUInt32LE(p + 20);
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    out.push({
      name: b.toString('utf8', p + 46, p + 46 + nameLen),
      method: b.readUInt16LE(p + 10),
      time: b.readUInt16LE(p + 12),
      date: b.readUInt16LE(p + 14),
      crc: b.readUInt32LE(p + 16),
      size: b.readUInt32LE(p + 24),
      raw: b.subarray(start, start + compSize),
      madeBy: b.readUInt16LE(p + 4),
      attr: b.readUInt32LE(p + 38),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** The uncompressed bytes of an entry. */
export function entryData(e) {
  if (e.method === 0) return e.raw;
  if (e.method === 8) return inflateRawSync(e.raw);
  throw new Error(`${e.name}: compression method ${e.method} is not supported`);
}

/** Unix mode of an entry (0 if the zip was not made on Unix). */
export const entryMode = (e) => ((e.madeBy >> 8) === 3 ? e.attr >>> 16 : 0);

/** Unpack every entry into dir. */
export async function unzipTo(entries, dir) {
  for (const e of entries) {
    const target = join(dir, e.name);
    if (e.name.endsWith('/')) {
      await mkdir(target, { recursive: true });
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, entryData(e));
  }
}

/** A new zip entry from bytes (deflated, Unix mode). */
export function newEntry(name, data, mode = 0o100644) {
  const now = new Date();
  return {
    name,
    method: 8,
    crc: crc32(data) >>> 0,
    size: data.length,
    raw: deflateRawSync(data),
    madeBy: (3 << 8) | 20,
    attr: (mode << 16) >>> 0,
    time: (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1),
    date: ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate(),
  };
}

/** A new zip entry stored without compression (big files read straight out of the archive, e.g. an APK's game.pack). */
export function storedEntry(name, data, mode = 0o100644) {
  return { ...newEntry(name, Buffer.alloc(0), mode), method: 0, crc: crc32(data) >>> 0, size: data.length, raw: data };
}

/** Write a zip (entries as they are: raw compressed bytes). */
export async function writeZip(file, entries) {
  await mkdir(dirname(file), { recursive: true });
  const ws = createWriteStream(file);
  let failed = null;
  ws.on('error', (err) => (failed = err));
  const write = (buf) => {
    if (failed) throw failed;
    return ws.write(buf) ? Promise.resolve() : new Promise((res) => ws.once('drain', res));
  };
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x0800, 6); // UTF-8 names; sizes are in this header (no data descriptor)
    h.writeUInt16LE(e.method, 8);
    h.writeUInt16LE(e.time, 10);
    h.writeUInt16LE(e.date, 12);
    h.writeUInt32LE(e.crc, 14);
    h.writeUInt32LE(e.raw.length, 18);
    h.writeUInt32LE(e.size, 22);
    h.writeUInt16LE(name.length, 26);
    h.writeUInt16LE(0, 28);
    await write(h);
    await write(name);
    await write(e.raw);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(e.madeBy, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(e.method, 10);
    c.writeUInt16LE(e.time, 12);
    c.writeUInt16LE(e.date, 14);
    c.writeUInt32LE(e.crc, 16);
    c.writeUInt32LE(e.raw.length, 20);
    c.writeUInt32LE(e.size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(e.attr, 38);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + e.raw.length;
    if (offset > 0xffffffff) throw new Error('zip too big (no zip64)');
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  await write(cd);
  await write(end);
  await new Promise((res, rej) => ws.end((err) => (err ? rej(err) : res(undefined))));
}

/**
 * Write a .tar.gz.
 * @param {string} file
 * @param {{ name: string, mode: number, data?: Buffer, link?: string }[]} items  mode = Unix mode with the file type
 *   bits (0o100000 file, 0o040000 folder, 0o120000 symbolic link to `link`)
 */
export async function writeTarGz(file, items) {
  await mkdir(dirname(file), { recursive: true });
  const gz = createGzip();
  const ws = createWriteStream(file);
  gz.pipe(ws);
  const write = (buf) => new Promise((res) => (gz.write(buf) ? res(undefined) : gz.once('drain', res)));
  const mtime = Math.floor(Date.now() / 1000);
  for (const it of items) {
    const type = it.mode & 0o170000;
    const isDir = type === 0o040000;
    const isLink = type === 0o120000;
    const data = isDir || isLink ? Buffer.alloc(0) : (it.data ?? Buffer.alloc(0));
    const h = Buffer.alloc(512);
    let name = isDir && !it.name.endsWith('/') ? it.name + '/' : it.name;
    let prefix = '';
    if (Buffer.byteLength(name) > 100) {
      // ustar: split at a / into prefix (155) + name (100)
      let i = name.indexOf('/');
      while (i >= 0 && Buffer.byteLength(name.slice(i + 1)) > 100) i = name.indexOf('/', i + 1);
      if (i < 0 || Buffer.byteLength(name.slice(0, i)) > 155) throw new Error(`path too long for tar: ${name}`);
      prefix = name.slice(0, i);
      name = name.slice(i + 1);
    }
    h.write(name, 0, 100, 'utf8');
    h.write(octal(it.mode & 0o7777, 7), 100);
    h.write(octal(0, 7), 108);
    h.write(octal(0, 7), 116);
    h.write(octal(data.length, 11), 124);
    h.write(octal(mtime, 11), 136);
    h.write('        ', 148);
    h.write(isDir ? '5' : isLink ? '2' : '0', 156);
    if (isLink) h.write(it.link ?? '', 157, 100, 'utf8');
    h.write('ustar\0', 257, 'latin1');
    h.write('00', 263, 'latin1');
    h.write(prefix, 345, 155, 'utf8');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += h[i];
    h.write(octal(sum, 6) + '\0 ', 148, 'latin1');
    await write(h);
    if (data.length) {
      await write(data);
      const pad = (512 - (data.length % 512)) % 512;
      if (pad) await write(Buffer.alloc(pad));
    }
  }
  await write(Buffer.alloc(1024));
  await new Promise((res, rej) => {
    ws.once('finish', res);
    ws.once('error', rej);
    gz.end();
  });
}

const octal = (v, width) => v.toString(8).padStart(width, '0');
