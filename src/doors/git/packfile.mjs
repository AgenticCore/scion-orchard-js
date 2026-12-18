// Git's pack files and pack indexes: reading a version 2 pack (with its deltas, also a
// thin pack whose delta bases are outside it), applying Git's delta format, writing a
// version 2 pack, and looking up offsets in a version 2 pack index.
//
// Written from the public description of Git's pack format. No recursion: a delta chain of
// any length, and a pack of hundreds of thousands of objects, is read with loops.

import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { fail } from '../../base/errors.mjs';
import { gitId, idLength } from './objects.mjs';

// Object type numbers in a pack.
export const PACK_TYPES = Object.freeze({ commit: 1, tree: 2, blob: 3, tag: 4, 'ofs-delta': 6, 'ref-delta': 7 });
const TYPE_NAMES = ['', 'commit', 'tree', 'blob', 'tag', '', 'ofs-delta', 'ref-delta'];
const OFS = 6;
const REF = 7;

// ---------- Git's delta format ----------

function readVarint(b, pos, what) {
  let n = 0;
  let mul = 1;
  for (;;) {
    if (pos >= b.length) fail('DAMAGED', `Git delta cut off in its ${what}`);
    const c = b[pos++];
    n += (c & 0x7f) * mul;
    mul *= 128;
    if (!(c & 0x80)) return { n, pos };
    if (mul > 2 ** 56) fail('DAMAGED', `Git delta has a ${what} that is too long`);
  }
}

// Applies a Git delta to its base: the delta starts with the size of the base and the size of
// the result, then copy commands (from the base) and insert commands (new bytes).
// A delta that reads outside its base, or that does not fill its result exactly, is refused.
export function gitDeltaApply(base, delta) {
  const d = Buffer.isBuffer(delta) ? delta : Buffer.from(delta);
  const src = readVarint(d, 0, 'base size');
  if (src.n !== base.length) fail('DAMAGED', `Git delta is for a base of ${src.n} bytes, not ${base.length}`);
  const tgt = readVarint(d, src.pos, 'result size');
  if (tgt.n > 2 ** 32 * 4) fail('DAMAGED', 'Git delta result is too large');
  const out = Buffer.allocUnsafe(tgt.n);
  let pos = tgt.pos;
  let at = 0;
  while (pos < d.length) {
    const cmd = d[pos++];
    if (cmd & 0x80) {
      let off = 0;
      let size = 0;
      for (let i = 0; i < 4; i++) {
        if (cmd & (1 << i)) {
          if (pos >= d.length) fail('DAMAGED', 'Git delta copy command cut off');
          off += d[pos++] * 2 ** (8 * i);
        }
      }
      for (let i = 0; i < 3; i++) {
        if (cmd & (0x10 << i)) {
          if (pos >= d.length) fail('DAMAGED', 'Git delta copy command cut off');
          size += d[pos++] << (8 * i);
        }
      }
      if (size === 0) size = 0x10000;
      if (off + size > base.length) fail('DAMAGED', `Git delta copies bytes ${off} to ${off + size} from a base of ${base.length} bytes`);
      if (at + size > out.length) fail('DAMAGED', 'Git delta writes past the size of its result');
      base.copy(out, at, off, off + size);
      at += size;
    } else if (cmd !== 0) {
      if (pos + cmd > d.length) fail('DAMAGED', 'Git delta insert command cut off');
      if (at + cmd > out.length) fail('DAMAGED', 'Git delta writes past the size of its result');
      d.copy(out, at, pos, pos + cmd);
      pos += cmd;
      at += cmd;
    } else {
      fail('DAMAGED', 'Git delta holds the reserved command 0');
    }
  }
  if (at !== out.length) fail('DAMAGED', `Git delta fills ${at} of the ${out.length} bytes of its result`);
  return out;
}

// ---------- one entry of a pack ----------

// Reads the header of the pack entry at pos: { code, type, size, dataPos, baseOffset, baseId }.
// baseOffset (absolute) is set for an OFS delta, baseId (hex) for a REF delta. When b is a
// window of a pack file, opts.origin is the pack offset of b[0].
// Returns null when { more: true } and the bytes end inside the header.
export function parseEntryHeader(b, pos, hashLen = 20, opts = {}) {
  const start = pos;
  const short = () => (opts.more ? null : fail('DAMAGED', `Git pack cut off in the entry at ${start}`));
  if (pos >= b.length) return short();
  let c = b[pos++];
  const code = (c >> 4) & 7;
  let size = c & 15;
  let mul = 16;
  while (c & 0x80) {
    if (pos >= b.length) return short();
    c = b[pos++];
    size += (c & 0x7f) * mul;
    mul *= 128;
    if (mul > 2 ** 60) fail('DAMAGED', `Git pack entry at ${start} has a size that is too long`);
  }
  if (!TYPE_NAMES[code]) fail('DAMAGED', `Git pack entry at ${start} has the unknown type ${code}`);
  const out = { code, type: TYPE_NAMES[code], size, dataPos: pos, baseOffset: null, baseId: null };
  if (code === OFS) {
    if (pos >= b.length) return short();
    c = b[pos++];
    let back = c & 0x7f;
    while (c & 0x80) {
      if (pos >= b.length) return short();
      c = b[pos++];
      back = (back + 1) * 128 + (c & 0x7f);
      if (back > 2 ** 53) fail('DAMAGED', `Git pack entry at ${start} has a base offset that is too long`);
    }
    const abs = (opts.origin || 0) + start;
    if (back === 0 || back > abs - 12) fail('DAMAGED', `Git pack entry at ${abs} names a base outside the pack`);
    out.baseOffset = abs - back;
  } else if (code === REF) {
    if (pos + hashLen > b.length) return short();
    out.baseId = b.toString('hex', pos, pos + hashLen);
    pos += hashLen;
  }
  out.dataPos = pos;
  return out;
}

// Inflates the zlib stream at pos, which must give exactly size bytes: { data, end }.
// Returns null when { more: true } and the bytes end inside the stream.
export function inflateExact(b, pos, size, opts = {}) {
  let r;
  try {
    r = zlib.inflateSync(b.subarray(pos), { info: true, maxOutputLength: Math.max(size, 1) });
  } catch (err) {
    if (opts.more && err && err.code === 'Z_BUF_ERROR') return null;
    fail('DAMAGED', `Git pack data at ${pos} does not inflate: ${err && err.message}`);
  }
  if (r.buffer.length !== size) fail('DAMAGED', `Git pack data at ${pos} gives ${r.buffer.length} bytes, not ${size}`);
  return { data: r.buffer, end: pos + r.engine.bytesWritten };
}

function checkHeader(b, hashLen) {
  if (b.length < 12 + hashLen) fail('DAMAGED', `Git pack too short: ${b.length} bytes`);
  if (b.toString('latin1', 0, 4) !== 'PACK') fail('DAMAGED', 'not a Git pack: it does not start with PACK');
  const version = b.readUInt32BE(4);
  if (version !== 2 && version !== 3) fail('BAD_FORMAT', `Git pack version ${version} is not known`);
  return b.readUInt32BE(8);
}

// ---------- reading a whole pack ----------

// Reads every object of a version 2 pack: [{ type, body, id, offset, delta, base }] in pack order.
// delta is null, 'ofs' or 'ref'; base is the id of the delta base (or null).
// A REF delta base that is not in the pack is asked from resolve(id) -> { type, body } or null
// (that is how a thin pack is read); those bases are not in the list.
// opts.algo: 'sha1' (default) or 'sha256'.
export function readPack(bytes, opts = {}) {
  const algo = opts.algo || 'sha1';
  const hashLen = idLength(algo);
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const count = checkHeader(b, hashLen);
  const end = b.length - hashLen;
  const sum = createHash(algo).update(b.subarray(0, end)).digest();
  if (!sum.equals(b.subarray(end))) fail('DAMAGED', 'Git pack trailer checksum does not match');
  if (count > end - 12) fail('DAMAGED', `Git pack says ${count} objects, more than its bytes can hold`);

  const offsets = new Array(count);
  const codes = new Uint8Array(count);
  const datas = new Array(count);
  const baseOff = new Array(count);
  const baseIds = new Array(count);
  const byOffset = new Map();
  let pos = 12;
  for (let i = 0; i < count; i++) {
    if (pos >= end) fail('DAMAGED', `Git pack ends after ${i} of its ${count} objects`);
    const h = parseEntryHeader(b.subarray(0, end), pos, hashLen);
    const { data, end: next } = inflateExact(b.subarray(0, end), h.dataPos, h.size);
    offsets[i] = pos;
    codes[i] = h.code;
    datas[i] = data;
    baseOff[i] = h.baseOffset;
    baseIds[i] = h.baseId;
    byOffset.set(pos, i);
    pos = next;
  }
  if (pos !== end) fail('DAMAGED', `Git pack has ${end - pos} bytes after its last object`);

  const done = new Array(count).fill(null);
  const byId = new Map();
  const external = new Map();
  const finish = (i, type, body, base) => {
    const id = gitId(type, body, algo);
    done[i] = { type, body, id, offset: offsets[i], delta: codes[i] === OFS ? 'ofs' : codes[i] === REF ? 'ref' : null, base: base ? base.id : null };
    datas[i] = null;
    if (!byId.has(id)) byId.set(id, i);
  };
  let pending = [];
  for (let i = 0; i < count; i++) {
    if (codes[i] < 5) finish(i, TYPE_NAMES[codes[i]], datas[i], null);
    else pending.push(i);
  }
  while (pending.length) {
    const next = [];
    let progress = false;
    for (const i of pending) {
      if (done[i]) continue;
      const chain = [];
      let cur = i;
      let base = null;
      for (;;) {
        if (done[cur]) {
          base = done[cur];
          break;
        }
        chain.push(cur);
        if (chain.length > count) fail('DAMAGED', 'Git pack has a delta chain that loops');
        if (codes[cur] === OFS) {
          const j = byOffset.get(baseOff[cur]);
          if (j === undefined) fail('DAMAGED', `Git pack delta at ${offsets[cur]} names a base at ${baseOff[cur]}, where no object starts`);
          cur = j;
        } else {
          const id = baseIds[cur];
          const j = byId.get(id);
          if (j !== undefined) cur = j;
          else {
            base = external.get(id) || null;
            break;
          }
        }
      }
      if (!base) {
        next.push(i);
        continue;
      }
      for (let k = chain.length - 1; k >= 0; k--) {
        const idx = chain[k];
        finish(idx, base.type, gitDeltaApply(base.body, datas[idx]), base);
        base = done[idx];
      }
      progress = true;
    }
    pending = next;
    if (pending.length && !progress) {
      const missing = new Set();
      for (let i = 0; i < count; i++) if (!done[i] && codes[i] === REF && !byId.has(baseIds[i]) && !external.has(baseIds[i])) missing.add(baseIds[i]);
      let found = 0;
      for (const id of missing) {
        const got = opts.resolve ? opts.resolve(id) : null;
        if (!got) continue;
        const body = Buffer.isBuffer(got.body) ? got.body : Buffer.from(got.body);
        if (gitId(got.type, body, algo) !== id) fail('DAMAGED', `the base given for ${id} has another id`);
        external.set(id, { type: got.type, body, id });
        found += 1;
      }
      if (!found) fail('DAMAGED', `Git pack has deltas on bases that are neither in the pack nor given: ${[...missing].slice(0, 3).join(', ')}`);
    }
  }
  return done;
}

// ---------- writing a pack ----------

function entryHeader(code, size) {
  const out = [];
  let s = size;
  let c = (code << 4) | (s % 16);
  s = Math.floor(s / 16);
  while (s > 0) {
    out.push(c | 0x80);
    c = s % 128;
    s = Math.floor(s / 128);
  }
  out.push(c);
  return Buffer.from(out);
}

function packHeader(count) {
  const h = Buffer.alloc(12);
  h.write('PACK', 0, 'latin1');
  h.writeUInt32BE(2, 4);
  h.writeUInt32BE(count, 8);
  return h;
}

// Writes a version 2 pack, each object deflated whole (no deltas).
//   new PackWriter({ algo })                       finish() -> the pack bytes; parts() -> the same as a list of buffers
//   new PackWriter({ algo, count, onBytes })       the bytes go to onBytes(buffer) as they are made;
//                                                  finish() checks the count and returns the trailer checksum (hex)
// add({ type, body }) -> the Git id of the object.
export class PackWriter {
  constructor(opts = {}) {
    this.algo = opts.algo || 'sha1';
    idLength(this.algo);
    this.level = opts.level ?? zlib.constants.Z_DEFAULT_COMPRESSION;
    this.onBytes = opts.onBytes || null;
    this.count = opts.count ?? null;
    if (this.onBytes && this.count === null) fail('USAGE', 'PackWriter: give count when the bytes are sent with onBytes');
    this.n = 0;
    this.entries = [];
    this.hash = null;
    this.closed = false;
    this.result = null;
  }

  add({ type, body }) {
    if (this.closed) fail('USAGE', 'PackWriter: add after finish');
    const code = PACK_TYPES[type];
    if (!code || code > 4) fail('USAGE', `PackWriter: not a Git object type: ${type}`);
    const b = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const entry = Buffer.concat([entryHeader(code, b.length), zlib.deflateSync(b, { level: this.level })]);
    this.n += 1;
    if (this.onBytes) {
      if (this.n > this.count) fail('USAGE', `PackWriter: more objects than the count of ${this.count}`);
      if (!this.hash) this.emit(packHeader(this.count));
      this.emit(entry);
    } else this.entries.push(entry);
    return gitId(type, b, this.algo);
  }

  emit(buf) {
    if (!this.hash) this.hash = createHash(this.algo);
    this.hash.update(buf);
    this.onBytes(buf);
  }

  // The pack as a list of buffers: header, one per object, trailer. (Not with onBytes.)
  parts() {
    if (this.onBytes) fail('USAGE', 'PackWriter: parts() is for a writer without onBytes');
    if (!this.result) {
      this.closed = true;
      const head = packHeader(this.n);
      const h = createHash(this.algo).update(head);
      for (const e of this.entries) h.update(e);
      this.result = [head, ...this.entries, h.digest()];
      this.entries = [];
    }
    return this.result;
  }

  finish() {
    if (!this.onBytes) return Buffer.concat(this.parts());
    if (this.closed) fail('USAGE', 'PackWriter: finish twice');
    this.closed = true;
    if (this.n !== this.count) fail('USAGE', `PackWriter: ${this.n} objects added, but the count is ${this.count}`);
    if (!this.hash) this.emit(packHeader(this.count));
    const sum = this.hash.digest();
    this.onBytes(sum);
    return sum.toString('hex');
  }
}

// ---------- pack index version 2 ----------

// Reads a version 2 pack index: { count, packChecksum, find(idHex) -> offset or null,
// idAt(i), offsetAt(i), ids() }. A version 1 index is refused as BAD_FORMAT.
export function readIdx(bytes, opts = {}) {
  const algo = opts.algo || 'sha1';
  const hashLen = idLength(algo);
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (b.length < 8 || b.readUInt32BE(0) !== 0xff744f63) fail('BAD_FORMAT', 'Git pack index version 1 (or not a pack index) is not known');
  const version = b.readUInt32BE(4);
  if (version !== 2) fail('BAD_FORMAT', `Git pack index version ${version} is not known`);
  if (b.length < 8 + 1024 + 2 * hashLen) fail('DAMAGED', 'Git pack index too short');
  const sum = createHash(algo).update(b.subarray(0, b.length - hashLen)).digest();
  if (!sum.equals(b.subarray(b.length - hashLen))) fail('DAMAGED', 'Git pack index checksum does not match');
  const fan = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    fan[i] = b.readUInt32BE(8 + i * 4);
    if (i && fan[i] < fan[i - 1]) fail('DAMAGED', 'Git pack index fan-out table goes down');
  }
  const count = fan[255];
  const idsAt = 8 + 1024;
  const crcAt = idsAt + count * hashLen;
  const offAt = crcAt + count * 4;
  const largeAt = offAt + count * 4;
  if (largeAt + 2 * hashLen > b.length) fail('DAMAGED', 'Git pack index too short for its count');
  const largeCount = (b.length - 2 * hashLen - largeAt) / 8;
  if (!Number.isInteger(largeCount)) fail('DAMAGED', 'Git pack index has a bad length');
  const offsetAt = (i) => {
    const v = b.readUInt32BE(offAt + i * 4);
    if (!(v & 0x80000000)) return v;
    const k = v & 0x7fffffff;
    if (k >= largeCount) fail('DAMAGED', 'Git pack index names a 64-bit offset that is not there');
    return Number(b.readBigUInt64BE(largeAt + k * 8));
  };
  const idAt = (i) => b.toString('hex', idsAt + i * hashLen, idsAt + (i + 1) * hashLen);
  const find = (idHex) => {
    if (typeof idHex !== 'string' || idHex.length !== hashLen * 2) return null;
    const want = Buffer.from(idHex, 'hex');
    if (want.length !== hashLen) return null;
    let lo = want[0] ? fan[want[0] - 1] : 0;
    let hi = fan[want[0]];
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const c = Buffer.compare(b.subarray(idsAt + mid * hashLen, idsAt + (mid + 1) * hashLen), want);
      if (c === 0) return offsetAt(mid);
      if (c < 0) lo = mid + 1;
      else hi = mid;
    }
    return null;
  };
  function* ids() {
    for (let i = 0; i < count; i++) yield idAt(i);
  }
  return { count, packChecksum: b.toString('hex', b.length - 2 * hashLen, b.length - hashLen), find, idAt, offsetAt, ids };
}
