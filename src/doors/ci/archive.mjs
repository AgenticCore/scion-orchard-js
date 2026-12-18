// Archive writers for the CI door: tar (POSIX ustar with pax headers), gzip and zip.
// The same entries, in the same order, with the same time, always give the same bytes:
// no clock, no user or group names, no host data. The caller gives the order; nothing is sorted.
// Small readers (readTar, readZip) give the entries back, for tests and for checks.
//
// An entry is { path, mode: 'file' | 'exec', bytes } or { path, mode: 'link', target }.
// A path is text with "/" between its parts.

import zlib from 'node:zlib';
import { fail } from '../../base/errors.mjs';

const BLOCK = 512;
const ZEROS = Buffer.alloc(BLOCK * 2);
const MODE_BITS = { file: 0o644, exec: 0o755, link: 0o777 };
const OCTAL_SIZE_MAX = 8 ** 11 - 1;
const GZIP_PART = 1 << 20;

const crc32 = (bytes, prev = 0) => zlib.crc32(bytes, prev);

// ---------------------------------------------------------------- paths

function badPath(p) {
  if (typeof p !== 'string' || p === '') return 'an empty path';
  if (p.includes('\0')) return 'a path with a zero byte';
  if (p.startsWith('/') || p.startsWith('\\') || /^[A-Za-z]:/.test(p)) return 'an absolute path';
  const parts = p.split(/[/\\]/);
  if (parts.some((s) => s === '..')) return 'a path with a ".." part';
  if (parts.some((s, i) => s === '' && i !== parts.length - 1)) return 'a path with an empty part';
  return null;
}

// What keeps a path out of an archive, in words, or null when it can go in. (The CI door
// asks before it builds an archive: a path that the store may hold but an archive may not,
// such as "C:x" or "a\..\b", is left out and named, instead of breaking the whole export.)
export function archivePathProblem(p) {
  const why = badPath(p);
  if (why) return why;
  if (p.endsWith('/') || p.endsWith('\\')) return 'a path ending in "/"';
  // A backslash is a folder mark on Windows: ".orchard\export.json" would land on the manifest.
  if (p.includes('\\')) return 'a path with a backslash';
  return null;
}

function checkEntry(entry) {
  if (!entry || typeof entry !== 'object') fail('USAGE', 'An archive entry must be an object.');
  const why = archivePathProblem(entry.path);
  if (why) fail('USAGE', `An archive entry may not have ${why}: ${JSON.stringify(entry.path)}`);
  if (!(entry.mode in MODE_BITS)) fail('USAGE', `The mode of an archive entry must be "file", "exec" or "link", not ${JSON.stringify(entry.mode)}.`);
  if (entry.mode === 'link') {
    if (typeof entry.target !== 'string' || entry.target === '' || entry.target.includes('\0')) fail('USAGE', `The link ${entry.path} needs a target.`);
  } else if (!Buffer.isBuffer(entry.bytes) && !(entry.bytes instanceof Uint8Array)) {
    fail('USAGE', `The file ${entry.path} needs its bytes.`);
  }
}

// ---------------------------------------------------------------- tar

const isPlainAscii = (s) => /^[\x20-\x7e]*$/.test(s);
const asciiFallback = (s) => Buffer.from(s.replace(/[^\x20-\x7e]/g, '_'), 'latin1');

// Splits a plain ASCII path into the ustar prefix (155) and name (100) fields, or gives null.
function ustarSplit(p) {
  if (!isPlainAscii(p)) return null;
  if (p.length <= 100) return { prefix: '', name: p };
  for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) {
    if (i <= 155 && p.length - i - 1 <= 100 && p.length - i - 1 > 0) return { prefix: p.slice(0, i), name: p.slice(i + 1) };
  }
  return null;
}

function octal(b, at, width, value) {
  b.write(value.toString(8).padStart(width - 1, '0') + '\0', at, width, 'latin1');
}

function rawHeader({ name, prefix = '', mode, size, type, linkname = '', time }) {
  const b = Buffer.alloc(BLOCK);
  const nameBytes = typeof name === 'string' ? Buffer.from(name, 'latin1') : name;
  nameBytes.copy(b, 0, Math.max(0, nameBytes.length - 100));
  octal(b, 100, 8, mode);
  octal(b, 108, 8, 0);
  octal(b, 116, 8, 0);
  octal(b, 124, 12, size);
  octal(b, 136, 12, time);
  b.fill(0x20, 148, 156);
  b.write(type, 156, 1, 'latin1');
  const linkBytes = typeof linkname === 'string' ? Buffer.from(linkname, 'latin1') : linkname;
  linkBytes.copy(b, 157, 0, Math.min(100, linkBytes.length));
  b.write('ustar\0', 257, 6, 'latin1');
  b.write('00', 263, 2, 'latin1');
  b.write(prefix, 345, 155, 'latin1');
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += b[i];
  b.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'latin1');
  return b;
}

function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  const bodyLen = Buffer.byteLength(body);
  let len = bodyLen + String(bodyLen).length;
  if (String(len).length + bodyLen !== len) len = bodyLen + String(len).length;
  return Buffer.from(`${len}${body}`, 'utf8');
}

const padTo = (n) => (BLOCK - (n % BLOCK)) % BLOCK;

// The header blocks of one entry: a pax extended header when a field does not fit, then the ustar header.
export function tarHeaders(header, size, time = 0) {
  const { path: p, mode } = header;
  checkEntry(mode === 'link' ? header : { ...header, bytes: Buffer.alloc(0) });
  if (!Number.isSafeInteger(size) || size < 0) fail('USAGE', `The size of ${p} must be a whole number of bytes.`);
  if (!Number.isSafeInteger(time) || time < 0 || time > OCTAL_SIZE_MAX) fail('USAGE', 'The archive time must be whole seconds from 1970 on.');
  const records = [];
  const split = ustarSplit(p);
  if (!split) records.push(paxRecord('path', p));
  const target = mode === 'link' ? header.target : '';
  const linkFits = isPlainAscii(target) && target.length <= 100;
  if (!linkFits) records.push(paxRecord('linkpath', target));
  if (size > OCTAL_SIZE_MAX) records.push(paxRecord('size', String(size)));
  const main = rawHeader({
    name: split ? split.name : asciiFallback(p),
    prefix: split ? split.prefix : '',
    mode: MODE_BITS[mode],
    size: size > OCTAL_SIZE_MAX ? 0 : size,
    type: mode === 'link' ? '2' : '0',
    linkname: linkFits ? target : asciiFallback(target),
    time,
  });
  if (!records.length) return main;
  const body = Buffer.concat(records);
  const pax = rawHeader({ name: 'PaxHeader', mode: 0o644, size: body.length, type: 'x', time });
  return Buffer.concat([pax, body, Buffer.alloc(padTo(body.length)), main]);
}

export class TarWriter {
  constructor(onBytes, { time = 0 } = {}) {
    if (typeof onBytes !== 'function') fail('USAGE', 'TarWriter needs a function that takes the bytes.');
    this.onBytes = onBytes;
    this.time = time;
    this.open = null;
    this.done = false;
  }

  #ready() {
    if (this.done) fail('USAGE', 'The tar archive is finished already.');
    if (this.open) fail('USAGE', 'The streamed file before this one is not ended yet.');
  }

  add(entry) {
    this.#ready();
    checkEntry(entry);
    const size = entry.mode === 'link' ? 0 : entry.bytes.length;
    this.onBytes(tarHeaders(entry, size, this.time));
    if (size) {
      this.onBytes(entry.bytes);
      const pad = padTo(size);
      if (pad) this.onBytes(ZEROS.subarray(0, pad));
    }
  }

  // A large file given in parts: header is { path, mode } ('file' or 'exec'), size is its exact length.
  addStream(header, size) {
    this.#ready();
    if (!header || header.mode === 'link') fail('USAGE', 'Only a file can be streamed into a tar archive.');
    this.onBytes(tarHeaders(header, size, this.time));
    let written = 0;
    const self = this;
    const stream = {
      write(chunk) {
        if (self.open !== stream) fail('USAGE', 'This streamed file is ended already.');
        if (written + chunk.length > size) fail('USAGE', `More bytes were written for ${header.path} than its size of ${size}.`);
        written += chunk.length;
        if (chunk.length) self.onBytes(chunk);
      },
      end() {
        if (self.open !== stream) fail('USAGE', 'This streamed file is ended already.');
        if (written !== size) fail('USAGE', `${written} bytes were written for ${header.path}, not its size of ${size}.`);
        const pad = padTo(size);
        if (pad) self.onBytes(ZEROS.subarray(0, pad));
        self.open = null;
      },
    };
    this.open = stream;
    return stream;
  }

  finish() {
    this.#ready();
    this.onBytes(ZEROS);
    this.done = true;
  }
}

export function tarOf(entries, opts = {}) {
  const parts = [];
  const w = new TarWriter((b) => parts.push(Buffer.from(b)), opts);
  for (const e of entries) w.add(e);
  w.finish();
  return Buffer.concat(parts);
}

function readOctal(b, at, width, what) {
  const s = b.toString('latin1', at, at + width).replace(/[\0 ]+$/, '').replace(/^ +/, '');
  if (s === '') return 0;
  if (!/^[0-7]+$/.test(s)) fail('DAMAGED', `The tar archive has a broken ${what} field.`);
  return parseInt(s, 8);
}

const cString = (b, at, width, enc = 'utf8') => {
  const end = b.indexOf(0, at);
  return b.toString(enc, at, end < 0 || end > at + width ? at + width : end);
};

function parsePax(body) {
  const out = {};
  let at = 0;
  while (at < body.length) {
    const sp = body.indexOf(0x20, at);
    if (sp < 0) fail('DAMAGED', 'The tar archive has a broken pax header.');
    const len = Number(body.toString('latin1', at, sp));
    if (!Number.isSafeInteger(len) || len <= sp - at || at + len > body.length || body[at + len - 1] !== 0x0a) fail('DAMAGED', 'The tar archive has a broken pax record.');
    const rec = body.toString('utf8', sp + 1, at + len - 1);
    const eq = rec.indexOf('=');
    if (eq < 0) fail('DAMAGED', 'The tar archive has a pax record without "=".');
    out[rec.slice(0, eq)] = rec.slice(eq + 1);
    at += len;
  }
  return out;
}

function checkedPath(p, kind) {
  const why = badPath(p);
  if (why) fail('DAMAGED', `The ${kind} archive holds ${why}: ${JSON.stringify(p)}`);
  return p;
}

// The entries of a tar archive, in their order. Directories are left out.
export function readTar(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  if (b.length % BLOCK !== 0) fail('DAMAGED', 'The tar archive is cut off: its length is not a whole number of blocks.');
  const out = [];
  let at = 0;
  let pax = {};
  for (;;) {
    if (at + BLOCK > b.length) fail('DAMAGED', 'The tar archive is cut off: its end blocks are missing.');
    const h = b.subarray(at, at + BLOCK);
    if (h.every((x) => x === 0)) {
      if (at + 2 * BLOCK > b.length || !b.subarray(at + BLOCK, at + 2 * BLOCK).every((x) => x === 0)) fail('DAMAGED', 'The tar archive is cut off: its end blocks are missing.');
      if (!b.subarray(at + 2 * BLOCK).every((x) => x === 0)) fail('DAMAGED', 'The tar archive has data after its end.');
      return out;
    }
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    if (readOctal(h, 148, 8, 'checksum') !== sum) fail('DAMAGED', 'A tar header has a wrong checksum.');
    const type = String.fromCharCode(h[156] || 0x30);
    let size = readOctal(h, 124, 12, 'size');
    if (pax.size !== undefined) size = Number(pax.size);
    if (type === 'x' || type === 'g') size = readOctal(h, 124, 12, 'size');
    if (!Number.isSafeInteger(size) || size < 0) fail('DAMAGED', 'A tar header has a broken size.');
    const dataAt = at + BLOCK;
    if (dataAt + size > b.length) fail('DAMAGED', 'The tar archive is cut off inside a file.');
    const data = b.subarray(dataAt, dataAt + size);
    at = dataAt + size + padTo(size);
    if (type === 'x') {
      pax = { ...pax, ...parsePax(data) };
      continue;
    }
    if (type === 'g') continue;
    const magic = h.toString('latin1', 257, 262);
    const prefix = magic === 'ustar' ? cString(h, 345, 155) : '';
    const name = pax.path ?? (prefix ? `${prefix}/${cString(h, 0, 100)}` : cString(h, 0, 100));
    const linkname = pax.linkpath ?? cString(h, 157, 100);
    pax = {};
    if (type === '5') {
      checkedPath(name.replace(/\/+$/, ''), 'tar');
      continue;
    }
    checkedPath(name, 'tar');
    const modeBits = readOctal(h, 100, 8, 'mode');
    if (type === '2') {
      out.push({ path: name, mode: 'link', target: linkname });
    } else if (type === '0' || type === '7') {
      out.push({ path: name, mode: modeBits & 0o111 ? 'exec' : 'file', bytes: Buffer.from(data) });
    } else {
      fail('DAMAGED', `The tar archive holds an entry of a kind this reader does not take (type ${JSON.stringify(type)}).`);
    }
  }
}

// ---------------------------------------------------------------- gzip

// gzip around a stream: no file name, time 0, OS byte 0xff ("unknown"), so the bytes never
// depend on the clock or the machine. The input is cut into fixed parts of 1 MiB, each deflated
// on its own and flushed, so the output does not depend on how the caller cut the input.
// (The deflate bytes are those of the zlib inside this Node version, with fixed options.)
export function gzipWrap(onBytes) {
  if (typeof onBytes !== 'function') fail('USAGE', 'gzipWrap needs a function that takes the bytes.');
  const options = { level: 9, memLevel: 8, windowBits: 15, strategy: zlib.constants.Z_DEFAULT_STRATEGY };
  const part = Buffer.alloc(GZIP_PART);
  let fill = 0;
  let crc = 0;
  let total = 0;
  let ended = false;
  onBytes(Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0, 0, 0, 0, 0x00, 0xff]));
  const flushPart = () => {
    onBytes(zlib.deflateRawSync(part.subarray(0, fill), { ...options, finishFlush: zlib.constants.Z_SYNC_FLUSH }));
    fill = 0;
  };
  return {
    write(chunk) {
      if (ended) fail('USAGE', 'This gzip stream is ended already.');
      crc = crc32(chunk, crc);
      total += chunk.length;
      let at = 0;
      while (at < chunk.length) {
        const n = Math.min(GZIP_PART - fill, chunk.length - at);
        part.set(chunk.subarray(at, at + n), fill);
        fill += n;
        at += n;
        if (fill === GZIP_PART) flushPart();
      }
    },
    end() {
      if (ended) fail('USAGE', 'This gzip stream is ended already.');
      ended = true;
      onBytes(zlib.deflateRawSync(part.subarray(0, fill), options));
      const tail = Buffer.alloc(8);
      tail.writeUInt32LE(crc >>> 0, 0);
      tail.writeUInt32LE(total % 2 ** 32, 4);
      onBytes(tail);
    },
  };
}

// ---------------------------------------------------------------- zip

const U32 = 0xffffffff;
const UNIX_MODE = { file: 0o100644, exec: 0o100755, link: 0o120777 };

function dosTime(time) {
  if (time === undefined) return { date: (1 << 5) | 1, clock: 0 };
  if (!Number.isFinite(time)) fail('USAGE', 'The archive time must be seconds from 1970.');
  const d = new Date(Math.floor(time) * 1000);
  let year = d.getUTCFullYear();
  if (year < 1980) return { date: (1 << 5) | 1, clock: 0 };
  if (year > 2107) return { date: (127 << 9) | (12 << 5) | 31, clock: (23 << 11) | (59 << 5) | 29 };
  year -= 1980;
  return {
    date: (year << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
    clock: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
  };
}

const u64 = (n) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};

export class ZipWriter {
  constructor(onBytes, { time } = {}) {
    if (typeof onBytes !== 'function') fail('USAGE', 'ZipWriter needs a function that takes the bytes.');
    this.onBytes = onBytes;
    this.stamp = dosTime(time);
    this.offset = 0;
    this.central = [];
    this.count = 0;
    this.done = false;
  }

  #emit(b) {
    this.onBytes(b);
    this.offset += b.length;
  }

  add(entry) {
    if (this.done) fail('USAGE', 'The zip archive is finished already.');
    checkEntry(entry);
    const name = Buffer.from(entry.path, 'utf8');
    const data = entry.mode === 'link' ? Buffer.from(entry.target, 'utf8') : Buffer.from(entry.bytes.buffer, entry.bytes.byteOffset, entry.bytes.length);
    const crc = crc32(data) >>> 0;
    let method = 0;
    let stored = data;
    if (entry.mode !== 'link' && data.length > 0) {
      const packed = zlib.deflateRawSync(data, { level: 9, memLevel: 8, windowBits: 15 });
      if (packed.length < data.length) {
        method = 8;
        stored = packed;
      }
    }
    const offset = this.offset;
    const big = data.length >= U32 || stored.length >= U32;
    const needed = big || offset >= U32 ? 45 : 20;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(needed, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(this.stamp.clock, 10);
    local.writeUInt16LE(this.stamp.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(big ? U32 : stored.length, 18);
    local.writeUInt32LE(big ? U32 : data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const localExtra = big ? Buffer.concat([Buffer.from([1, 0, 16, 0]), u64(data.length), u64(stored.length)]) : Buffer.alloc(0);
    local.writeUInt16LE(localExtra.length, 28);
    this.#emit(local);
    this.#emit(name);
    if (localExtra.length) this.#emit(localExtra);
    if (stored.length) this.#emit(stored);

    const fields = [];
    if (data.length >= U32) fields.push(u64(data.length));
    if (stored.length >= U32) fields.push(u64(stored.length));
    if (offset >= U32) fields.push(u64(offset));
    const body = Buffer.concat(fields);
    const extra = fields.length ? Buffer.concat([Buffer.from([1, 0, body.length, 0]), body]) : Buffer.alloc(0);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE((3 << 8) | 45, 4);
    c.writeUInt16LE(needed, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt16LE(this.stamp.clock, 12);
    c.writeUInt16LE(this.stamp.date, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(stored.length >= U32 ? U32 : stored.length, 20);
    c.writeUInt32LE(data.length >= U32 ? U32 : data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt16LE(extra.length, 30);
    c.writeUInt32LE(((UNIX_MODE[entry.mode] << 16) >>> 0), 38);
    c.writeUInt32LE(offset >= U32 ? U32 : offset, 42);
    this.central.push(c, name);
    if (extra.length) this.central.push(extra);
    this.count += 1;
  }

  finish() {
    if (this.done) fail('USAGE', 'The zip archive is finished already.');
    this.done = true;
    const cdStart = this.offset;
    for (const part of this.central) this.#emit(part);
    this.central = [];
    const cdSize = this.offset - cdStart;
    const zip64 = this.count >= 0xffff || cdSize >= U32 || cdStart >= U32;
    if (zip64) {
      const recordAt = this.offset;
      const r = Buffer.alloc(56);
      r.writeUInt32LE(0x06064b50, 0);
      r.writeBigUInt64LE(44n, 4);
      r.writeUInt16LE((3 << 8) | 45, 12);
      r.writeUInt16LE(45, 14);
      r.writeBigUInt64LE(BigInt(this.count), 24);
      r.writeBigUInt64LE(BigInt(this.count), 32);
      r.writeBigUInt64LE(BigInt(cdSize), 40);
      r.writeBigUInt64LE(BigInt(cdStart), 48);
      this.#emit(r);
      const loc = Buffer.alloc(20);
      loc.writeUInt32LE(0x07064b50, 0);
      loc.writeBigUInt64LE(BigInt(recordAt), 8);
      loc.writeUInt32LE(1, 16);
      this.#emit(loc);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(zip64 ? 0xffff : this.count, 8);
    end.writeUInt16LE(zip64 ? 0xffff : this.count, 10);
    end.writeUInt32LE(zip64 ? U32 : cdSize, 12);
    end.writeUInt32LE(zip64 ? U32 : cdStart, 16);
    this.#emit(end);
  }
}

export function zipOf(entries, opts = {}) {
  const parts = [];
  const w = new ZipWriter((b) => parts.push(Buffer.from(b)), opts);
  for (const e of entries) w.add(e);
  w.finish();
  return Buffer.concat(parts);
}

// ---------------------------------------------------------------- one archive, as parts

export const ARCHIVE_FORMATS = Object.freeze(['tar', 'tar.gz', 'zip']);

// The bytes of one archive as a list of parts (the CI door hands the list to the outbound
// check as one response; nothing is joined that does not need to be).
//   format: 'tar', 'tar.gz' or 'zip'; time: whole seconds from 1970 (the same for every entry)
export function archiveParts(format, entries, { time = 0 } = {}) {
  if (!ARCHIVE_FORMATS.includes(format)) fail('USAGE', `The archive format must be one of ${ARCHIVE_FORMATS.join(', ')}, not ${JSON.stringify(String(format).slice(0, 20))}.`);
  const parts = [];
  if (format === 'zip') {
    const w = new ZipWriter((b) => parts.push(b), { time });
    for (const e of entries) w.add(e);
    w.finish();
    return parts;
  }
  // The padding and the end blocks of a tar are cut from one shared buffer of zeros: they
  // are copied, so that whoever gets the parts cannot change the zeros of the next archive.
  const gz = format === 'tar.gz' ? gzipWrap((b) => parts.push(b)) : null;
  const w = new TarWriter(gz ? (b) => gz.write(b) : (b) => parts.push(b.buffer === ZEROS.buffer ? Buffer.from(b) : b), { time });
  for (const e of entries) w.add(e);
  w.finish();
  if (gz) gz.end();
  return parts;
}

function need(b, at, n) {
  if (at < 0 || at + n > b.length) fail('DAMAGED', 'The zip archive is cut off.');
}

function zip64Field(extra, wants) {
  let at = 0;
  while (at + 4 <= extra.length) {
    const id = extra.readUInt16LE(at);
    const len = extra.readUInt16LE(at + 2);
    if (at + 4 + len > extra.length) fail('DAMAGED', 'The zip archive has a broken extra field.');
    if (id === 1) {
      const out = [];
      let p = at + 4;
      for (let i = 0; i < wants; i++) {
        if (p + 8 > at + 4 + len) fail('DAMAGED', 'The zip archive has a short zip64 field.');
        out.push(Number(extra.readBigUInt64LE(p)));
        p += 8;
      }
      return out;
    }
    at += 4 + len;
  }
  if (wants) fail('DAMAGED', 'The zip archive is missing a zip64 field.');
  return [];
}

// The entries of a zip archive, in the order of its central directory. Directories are left out.
export function readZip(bytes) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  let endAt = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) {
    if (b.readUInt32LE(i) === 0x06054b50 && i + 22 + b.readUInt16LE(i + 20) === b.length) {
      endAt = i;
      break;
    }
  }
  if (endAt < 0) fail('DAMAGED', 'The zip archive has no end record: it is cut off or not a zip.');
  let count = b.readUInt16LE(endAt + 10);
  let cdSize = b.readUInt32LE(endAt + 12);
  let cdStart = b.readUInt32LE(endAt + 16);
  if (count === 0xffff || cdSize === U32 || cdStart === U32) {
    need(b, endAt - 20, 20);
    if (b.readUInt32LE(endAt - 20) !== 0x07064b50) fail('DAMAGED', 'The zip archive is missing its zip64 locator.');
    const recordAt = Number(b.readBigUInt64LE(endAt - 12));
    need(b, recordAt, 56);
    if (b.readUInt32LE(recordAt) !== 0x06064b50) fail('DAMAGED', 'The zip archive has a broken zip64 end record.');
    count = Number(b.readBigUInt64LE(recordAt + 32));
    cdSize = Number(b.readBigUInt64LE(recordAt + 40));
    cdStart = Number(b.readBigUInt64LE(recordAt + 48));
  }
  need(b, cdStart, cdSize);
  const out = [];
  let at = cdStart;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let n = 0; n < count; n++) {
    need(b, at, 46);
    if (b.readUInt32LE(at) !== 0x02014b50) fail('DAMAGED', 'The zip archive has a broken central directory.');
    const madeBy = b.readUInt16LE(at + 4) >> 8;
    const flags = b.readUInt16LE(at + 8);
    const method = b.readUInt16LE(at + 10);
    const crc = b.readUInt32LE(at + 16);
    let csize = b.readUInt32LE(at + 20);
    let usize = b.readUInt32LE(at + 24);
    const nameLen = b.readUInt16LE(at + 28);
    const extraLen = b.readUInt16LE(at + 30);
    const commentLen = b.readUInt16LE(at + 32);
    const attr = b.readUInt32LE(at + 38);
    let offset = b.readUInt32LE(at + 42);
    need(b, at + 46, nameLen + extraLen + commentLen);
    const nameBytes = b.subarray(at + 46, at + 46 + nameLen);
    const extra = b.subarray(at + 46 + nameLen, at + 46 + nameLen + extraLen);
    at += 46 + nameLen + extraLen + commentLen;
    const wants = [usize === U32, csize === U32, offset === U32];
    const big = zip64Field(extra, wants.filter(Boolean).length);
    if (wants[0]) usize = big.shift();
    if (wants[1]) csize = big.shift();
    if (wants[2]) offset = big.shift();
    if (flags & 1) fail('DAMAGED', 'The zip archive holds an encrypted entry, which this reader does not take.');
    let name;
    try {
      name = decoder.decode(nameBytes);
    } catch {
      fail('DAMAGED', 'The zip archive holds a name that is not UTF-8.');
    }
    need(b, offset, 30);
    if (b.readUInt32LE(offset) !== 0x04034b50) fail('DAMAGED', 'The zip archive has a broken local header.');
    const lNameLen = b.readUInt16LE(offset + 26);
    const lExtraLen = b.readUInt16LE(offset + 28);
    need(b, offset + 30, lNameLen + lExtraLen);
    if (!b.subarray(offset + 30, offset + 30 + lNameLen).equals(nameBytes)) fail('DAMAGED', 'The zip archive has a local name that differs from its central name.');
    const dataAt = offset + 30 + lNameLen + lExtraLen;
    need(b, dataAt, csize);
    const raw = b.subarray(dataAt, dataAt + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) {
      try {
        data = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, usize) });
      } catch {
        fail('DAMAGED', `The zip entry ${JSON.stringify(name)} does not inflate.`);
      }
    } else fail('DAMAGED', `The zip entry ${JSON.stringify(name)} uses compression method ${method}, which this reader does not take.`);
    if (data.length !== usize) fail('DAMAGED', `The zip entry ${JSON.stringify(name)} has a wrong size.`);
    if ((crc32(data) >>> 0) !== crc) fail('DAMAGED', `The zip entry ${JSON.stringify(name)} has a wrong CRC.`);
    if (name.endsWith('/')) {
      checkedPath(name.slice(0, -1), 'zip');
      continue;
    }
    checkedPath(name, 'zip');
    const unix = madeBy === 3 ? attr >>> 16 : 0;
    if ((unix & 0o170000) === 0o120000) out.push({ path: name, mode: 'link', target: data.toString('utf8') });
    else out.push({ path: name, mode: unix & 0o111 ? 'exec' : 'file', bytes: Buffer.from(data) });
  }
  if (at !== cdStart + cdSize) fail('DAMAGED', 'The zip central directory does not have the size its end record states.');
  return out;
}
