// The one fixed way to turn a record into bytes ("encoding", format 1).
//
// The same value always gives the same bytes, on every machine, for ever.
// The decoder is strict: bytes that are not in the one canonical form are refused.
//
//   00            null
//   01 / 02       false / true
//   03 varint     whole number >= 0
//   04 varint     whole number < 0, stored as (-1 - n)
//   05 len bytes  bytes
//   06 len utf8   text (well-formed Unicode only)
//   07 n items    list
//   08 n pairs    map: key (len utf8) then value; keys sorted by their bytes, no key twice
//
// A varint is 7 bits per byte, low bits first, in its shortest form.
// There are no fractions: every number is a safe whole number.
//
// Every byte string decodes to at most one value, and that value encodes back to the same
// bytes. Two JavaScript oddities are folded on the way in, on purpose: "minus zero" is
// stored as zero, and a map key whose value is undefined is left out.

import { fail } from './errors.mjs';

export const ENCODING_FORMAT = 1;

const T_NULL = 0, T_FALSE = 1, T_TRUE = 2, T_UINT = 3, T_NINT = 4, T_BYTES = 5, T_TEXT = 6, T_LIST = 7, T_MAP = 8;
const MAX_DEPTH = 64;

class Writer {
  constructor() {
    this.buf = Buffer.allocUnsafe(256);
    this.len = 0;
  }
  need(n) {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const next = Buffer.allocUnsafe(size);
    this.buf.copy(next, 0, 0, this.len);
    this.buf = next;
  }
  byte(b) {
    this.need(1);
    this.buf[this.len++] = b;
  }
  varint(n) {
    this.need(8);
    // For values that fit in a 32-bit integer use fast bit operations; fall back
    // to floating-point division only for the range (2^31, 2^53] that JavaScript
    // safe integers occupy but that signed 32-bit arithmetic cannot represent.
    while (n >= 0x80) {
      this.buf[this.len++] = (n & 0x7f) | 0x80;
      n = n <= 0x7fffffff ? (n >>> 7) : Math.floor(n / 128);
    }
    this.buf[this.len++] = n;
  }
  bytes(b) {
    this.need(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
  }
  done() {
    return Buffer.from(this.buf.subarray(0, this.len));
  }
}

function writeValue(w, v, depth) {
  if (depth > MAX_DEPTH) fail('BAD_ENCODING', 'value is nested too deep to encode');
  if (v === null) return w.byte(T_NULL);
  if (v === false) return w.byte(T_FALSE);
  if (v === true) return w.byte(T_TRUE);
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) fail('BAD_ENCODING', `only safe whole numbers can be encoded, got ${v}`);
    if (v >= 0) {
      w.byte(T_UINT);
      w.varint(v);
    } else {
      w.byte(T_NINT);
      w.varint(-1 - v);
    }
    return;
  }
  if (typeof v === 'string') {
    if (!v.isWellFormed()) fail('BAD_ENCODING', 'text with a broken Unicode pair cannot be encoded');
    const b = Buffer.from(v, 'utf8');
    w.byte(T_TEXT);
    w.varint(b.length);
    w.bytes(b);
    return;
  }
  if (v instanceof Uint8Array) {
    w.byte(T_BYTES);
    w.varint(v.length);
    w.bytes(v);
    return;
  }
  if (Array.isArray(v)) {
    w.byte(T_LIST);
    w.varint(v.length);
    for (const item of v) writeValue(w, item, depth + 1);
    return;
  }
  if (typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)) {
    if (Object.getOwnPropertySymbols(v).length) fail('BAD_ENCODING', 'a map with a symbol key cannot be encoded');
    const keys = [];
    for (const k of Object.keys(v)) {
      if (v[k] === undefined) continue;
      if (!k.isWellFormed()) fail('BAD_ENCODING', 'a map key with a broken Unicode pair cannot be encoded');
      keys.push([Buffer.from(k, 'utf8'), k]);
    }
    keys.sort((a, b) => Buffer.compare(a[0], b[0]));
    w.byte(T_MAP);
    w.varint(keys.length);
    for (const [kb, k] of keys) {
      w.varint(kb.length);
      w.bytes(kb);
      writeValue(w, v[k], depth + 1);
    }
    return;
  }
  fail('BAD_ENCODING', `a value of type ${typeof v} cannot be encoded`);
}

export function encode(value) {
  const w = new Writer();
  writeValue(w, value, 0);
  return w.done();
}

class Reader {
  constructor(buf) {
    this.buf = buf;
    this.pos = 0;
  }
  byte() {
    if (this.pos >= this.buf.length) fail('BAD_ENCODING', 'the bytes end too early');
    return this.buf[this.pos++];
  }
  varint() {
    let n = 0;
    let scale = 1;
    for (let i = 0; i < 8; i++) {
      const b = this.byte();
      n += (b & 0x7f) * scale;
      if (b < 0x80) {
        if (i > 0 && b === 0) fail('BAD_ENCODING', 'a number is not in its shortest form');
        if (!Number.isSafeInteger(n)) fail('BAD_ENCODING', 'a number is too large');
        return n;
      }
      scale *= 0x80;
    }
    fail('BAD_ENCODING', 'a number is too long');
  }
  take(n) {
    if (this.pos + n > this.buf.length) fail('BAD_ENCODING', 'the bytes end too early');
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
}

const strictText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function readText(r) {
  const raw = r.take(r.varint());
  try {
    return strictText.decode(raw);
  } catch {
    fail('BAD_ENCODING', 'text is not valid UTF-8');
  }
}

function readValue(r, depth) {
  if (depth > MAX_DEPTH) fail('BAD_ENCODING', 'the bytes are nested too deep');
  const t = r.byte();
  switch (t) {
    case T_NULL: return null;
    case T_FALSE: return false;
    case T_TRUE: return true;
    case T_UINT: return r.varint();
    case T_NINT: {
      const n = -1 - r.varint();
      if (!Number.isSafeInteger(n)) fail('BAD_ENCODING', 'a number is too large');
      return n;
    }
    case T_BYTES: return Buffer.from(r.take(r.varint()));
    case T_TEXT: return readText(r);
    case T_LIST: {
      const n = r.varint();
      const out = [];
      for (let i = 0; i < n; i++) out.push(readValue(r, depth + 1));
      return out;
    }
    case T_MAP: {
      const n = r.varint();
      const out = {};
      let last = null;
      for (let i = 0; i < n; i++) {
        const kb = r.take(r.varint());
        if (last && Buffer.compare(last, kb) >= 0) fail('BAD_ENCODING', 'map keys are not sorted or a key is there twice');
        last = kb;
        let k;
        try {
          k = strictText.decode(kb);
        } catch {
          fail('BAD_ENCODING', 'a map key is not valid UTF-8');
        }
        Object.defineProperty(out, k, { value: readValue(r, depth + 1), enumerable: true, writable: true, configurable: true });
      }
      return out;
    }
    default:
      fail('BAD_ENCODING', `unknown type byte ${t}`);
  }
}

export function decode(bytes) {
  const r = new Reader(bytes);
  const v = readValue(r, 0);
  if (r.pos !== bytes.length) fail('BAD_ENCODING', 'there are extra bytes after the value');
  return v;
}

// Plain varints, used by the pack format as well.
export function varintBytes(n) {
  const w = new Writer();
  w.varint(n);
  return w.done();
}

export function readVarint(buf, pos) {
  const r = new Reader(buf);
  r.pos = pos;
  const value = r.varint();
  return { value, pos: r.pos };
}

// Encodes a single text string directly (shorthand for encode(text)).
// Throws BAD_ENCODING when the string is not well-formed Unicode.
export function encodeText(text) {
  return encode(text);
}

// Encodes a single Uint8Array / Buffer directly (shorthand for encode(bytes)).
export function encodeBytes(bytes) {
  return encode(bytes);
}

// Like encode(), but returns null instead of throwing when the value cannot be
// encoded. Useful when the caller wants to skip unrepresentable values rather
// than crash.
export function safeEncode(value) {
  try {
    return encode(value);
  } catch {
    return null;
  }
}

// Like decode(), but returns null instead of throwing when the bytes are not
// valid. Useful for untrusted input where the caller wants to branch rather
// than catch.
export function safeDecode(bytes) {
  try {
    return decode(bytes);
  } catch {
    return null;
  }
}

// Returns the number of bytes encode(value) would produce, without allocating
// the full output buffer. Throws the same errors as encode() on unencodable input.
// Useful for budget checks and size-capped serialisation paths.
function varintLen(n) {
  let size = 1;
  // Mirror the same fast/slow split as Writer.varint: use bit ops up to 2^31.
  while (n >= 0x80) {
    n = n <= 0x7fffffff ? (n >>> 7) : Math.floor(n / 128);
    size++;
  }
  return size;
}

function sizeOf(v, depth) {
  if (depth > MAX_DEPTH) fail('BAD_ENCODING', 'value is nested too deep to encode');
  if (v === null || v === false || v === true) return 1;
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) fail('BAD_ENCODING', `only safe whole numbers can be encoded, got ${v}`);
    return 1 + varintLen(v >= 0 ? v : -1 - v);
  }
  if (typeof v === 'string') {
    if (!v.isWellFormed()) fail('BAD_ENCODING', 'text with a broken Unicode pair cannot be encoded');
    const byteLen = Buffer.byteLength(v, 'utf8');
    return 1 + varintLen(byteLen) + byteLen;
  }
  if (v instanceof Uint8Array) {
    return 1 + varintLen(v.length) + v.length;
  }
  if (Array.isArray(v)) {
    let total = 1 + varintLen(v.length);
    for (const item of v) total += sizeOf(item, depth + 1);
    return total;
  }
  if (typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)) {
    if (Object.getOwnPropertySymbols(v).length) fail('BAD_ENCODING', 'a map with a symbol key cannot be encoded');
    let count = 0;
    let total = 1; // type byte
    for (const k of Object.keys(v)) {
      if (v[k] === undefined) continue;
      if (!k.isWellFormed()) fail('BAD_ENCODING', 'a map key with a broken Unicode pair cannot be encoded');
      const kBytes = Buffer.byteLength(k, 'utf8');
      total += varintLen(kBytes) + kBytes + sizeOf(v[k], depth + 1);
      count++;
    }
    total += varintLen(count);
    return total;
  }
  fail('BAD_ENCODING', `a value of type ${typeof v} cannot be encoded`);
}

export function encodedSize(value) {
  return sizeOf(value, 0);
}
