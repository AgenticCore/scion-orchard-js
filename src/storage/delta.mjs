// A small difference between two byte strings ("delta", format 1).
//
// A delta turns a base into a target:
//   varint baseLen, varint targetLen, then steps until the target is complete:
//     00 varint len, len bytes     put these new bytes
//     01 varint offset varint len  copy len bytes from the base, starting at offset
//
// Our own code. The method: remember where every 16-byte block of the base starts,
// walk through the target, and wherever 16 bytes match a remembered block, grow the
// match as far as it goes in both directions.

import { fail } from '../base/errors.mjs';
import { readVarint, varintBytes } from '../base/enc.mjs';

export const DELTA_FORMAT = 1;

const BLOCK = 16;
const MAX_TARGET = 64 * 1024 * 1024; // objects stored as a difference are far smaller than this

function hashAt(b, i) {
  const w0 = b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);
  const w1 = b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24);
  const w2 = b[i + 8] | (b[i + 9] << 8) | (b[i + 10] << 16) | (b[i + 11] << 24);
  const w3 = b[i + 12] | (b[i + 13] << 8) | (b[i + 14] << 16) | (b[i + 15] << 24);
  let h = Math.imul(w0, 0x9e3779b1) ^ Math.imul(w1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35) ^ Math.imul(w2, 0x27d4eb2f) ^ Math.imul(w3, 0x165667b1);
  return (h ^ (h >>> 13)) >>> 0;
}

// Returns the delta bytes. The delta is always valid; it may be larger than the target
// when the two have little in common (the caller decides whether to use it).
export function makeDelta(base, target) {
  const parts = [varintBytes(base.length), varintBytes(target.length)];
  const literal = (from, to) => {
    if (to > from) parts.push(Buffer.from([0]), varintBytes(to - from), target.subarray(from, to));
  };
  if (base.length < BLOCK || target.length < BLOCK) {
    literal(0, target.length);
    return Buffer.concat(parts);
  }
  let bits = 8;
  while (1 << bits < (base.length / BLOCK) * 2 && bits < 24) bits += 1;
  const mask = (1 << bits) - 1;
  const table = new Int32Array(1 << bits);
  for (let i = base.length - BLOCK - ((base.length - BLOCK) % BLOCK); i >= 0; i -= BLOCK) table[hashAt(base, i) & mask] = i + 1;

  let pos = 0;
  let pending = 0;
  const lastStart = target.length - BLOCK;
  while (pos <= lastStart) {
    const cand = table[hashAt(target, pos) & mask] - 1;
    if (cand < 0) {
      pos += 1;
      continue;
    }
    let len = 0;
    const max = Math.min(base.length - cand, target.length - pos);
    while (len < max && base[cand + len] === target[pos + len]) len += 1;
    if (len < BLOCK) {
      pos += 1;
      continue;
    }
    let back = 0;
    while (back < cand && pos - back > pending && base[cand - back - 1] === target[pos - back - 1]) back += 1;
    literal(pending, pos - back);
    parts.push(Buffer.from([1]), varintBytes(cand - back), varintBytes(len + back));
    pos += len;
    pending = pos;
  }
  literal(pending, target.length);
  return Buffer.concat(parts);
}

// expectLen: the length the target must have (from the record that holds the delta). It is
// checked before any memory is taken, so a forged delta cannot ask for a huge buffer.
export function applyDelta(base, delta, expectLen) {
  if (!(base instanceof Uint8Array)) fail('DAMAGED', 'applyDelta: base must be a byte buffer');
  if (!(delta instanceof Uint8Array)) fail('DAMAGED', 'applyDelta: delta must be a byte buffer');
  // Buffer.prototype.copy is used below; coerce plain Uint8Array views with no extra copy.
  if (!Buffer.isBuffer(base)) base = Buffer.from(base.buffer, base.byteOffset, base.byteLength);
  if (!Buffer.isBuffer(delta)) delta = Buffer.from(delta.buffer, delta.byteOffset, delta.byteLength);
  let { value: baseLen, pos } = readVarint(delta, 0);
  if (baseLen !== base.length) fail('DAMAGED', 'a delta does not fit its base');
  let targetLen;
  ({ value: targetLen, pos } = readVarint(delta, pos));
  if (expectLen !== undefined && targetLen !== expectLen) fail('DAMAGED', 'a delta states another length than its record');
  if (targetLen > MAX_TARGET) fail('DAMAGED', 'a delta states a length that is too large');
  const out = Buffer.allocUnsafe(targetLen);
  let at = 0;
  while (pos < delta.length) {
    const op = delta[pos++];
    if (op === 0) {
      let len;
      ({ value: len, pos } = readVarint(delta, pos));
      if (pos + len > delta.length || at + len > targetLen) fail('DAMAGED', 'a delta runs past its end');
      delta.copy(out, at, pos, pos + len);
      pos += len;
      at += len;
    } else if (op === 1) {
      let off;
      let len;
      ({ value: off, pos } = readVarint(delta, pos));
      ({ value: len, pos } = readVarint(delta, pos));
      if (off + len > base.length || at + len > targetLen) fail('DAMAGED', 'a delta copies from outside its base');
      base.copy(out, at, off, off + len);
      at += len;
    } else {
      fail('DAMAGED', `unknown step ${op} in a delta`);
    }
  }
  if (at !== targetLen) fail('DAMAGED', 'a delta does not fill its target');
  return out;
}
