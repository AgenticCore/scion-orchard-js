// Cutting a large content into pieces ("chunker", format 1), and finding similar contents.
//
// The cut points depend only on the bytes near them (a rolling hash over the last 32 bytes).
// So when a few bytes of a large file change, only the pieces around the change are new;
// every other piece is the same as before and is stored once.
//
// The numbers below are frozen with the format: other numbers would cut other pieces.
//   a content below 4 MiB is stored whole
//   up to 256 MiB:  pieces of at least 16 KiB, about 80 KiB on average, at most 256 KiB
//   above 256 MiB:  pieces of at least 256 KiB, about 1.3 MiB on average, at most 4 MiB

import { createHash } from 'node:crypto';

export const CHUNKER_FORMAT = 1;
export const WHOLE_LIMIT = 4 * 1024 * 1024;
const WINDOW = 32;

// 256 fixed numbers, worked out from a fixed text so that they are the same everywhere.
export const GEAR = new Int32Array(256);
for (let i = 0; i < 256; i++) GEAR[i] = createHash('sha256').update(`orchard:gear:1:${i}`).digest().readInt32LE(0);

export function chunkParams(total) {
  if (total <= 256 * 1024 * 1024) return { min: 16 * 1024, bits: 16, max: 256 * 1024 };
  return { min: 256 * 1024, bits: 20, max: 4 * 1024 * 1024 };
}

// Feed it the bytes of one content in blocks of any size; it calls emit(piece) for every piece.
export class Chunker {
  constructor(total, emit) {
    const p = chunkParams(total);
    this.min = p.min;
    this.max = p.max;
    this.shift = 32 - p.bits;
    this.hashFrom = p.min - WINDOW;
    this.emit = emit;
    this.parts = [];
    this.len = 0;
    this.h = 0;
  }

  update(block) {
    const n = block.length;
    let start = 0;
    let i = 0;
    while (i < n) {
      const skip = this.hashFrom - this.len;
      if (skip > 0) {
        const step = Math.min(skip, n - i);
        i += step;
        this.len += step;
        continue;
      }
      let h = this.h;
      let len = this.len;
      const limit = Math.min(n, i + (this.max - len));
      const { min, shift } = this;
      let cut = -1;
      while (i < limit) {
        h = ((h << 1) + GEAR[block[i]]) | 0;
        i += 1;
        len += 1;
        if (len >= min && h >>> shift === 0) {
          cut = i;
          break;
        }
      }
      if (cut < 0 && len >= this.max) cut = i;
      this.h = h;
      this.len = len;
      if (cut >= 0) {
        this.parts.push(block.subarray(start, cut));
        this.emit(this.parts.length === 1 ? Buffer.from(this.parts[0]) : Buffer.concat(this.parts));
        this.parts = [];
        this.len = 0;
        this.h = 0;
        start = cut;
      }
    }
    if (start < n) this.parts.push(Buffer.from(block.subarray(start)));
  }

  end() {
    if (this.parts.length) this.emit(this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts));
    this.parts = [];
    this.len = 0;
    this.h = 0;
  }

  // Resets the chunker to its initial state so it can be reused for a new content
  // of the same total size (and therefore the same chunk parameters). The emit
  // callback is kept; call reset() before feeding the first byte of a new content.
  reset() {
    this.parts = [];
    this.len = 0;
    this.h = 0;
  }
}

export function chunksOf(bytes, total = bytes.length) {
  const out = [];
  const c = new Chunker(total, (piece) => out.push(piece));
  c.update(bytes);
  c.end();
  return out;
}

// Three numbers that describe a content. Two contents that share most of their bytes
// very likely share at least one of the numbers. Used to find something similar to
// store a new content as a small difference from. (Worked out; never truth.)
export function features(bytes) {
  const n = bytes.length;
  if (n < 64) return [];
  let h = 0;
  let m0 = -1;
  let m1 = -1;
  let m2 = -1;
  for (let i = 0; i < n; i++) {
    h = ((h << 1) + GEAR[bytes[i]]) | 0;
    if (i < WINDOW - 1) continue;
    const a = Math.imul(h, 0x9e3779b1) >>> 0;
    if (a > m0) m0 = a;
    const b = (Math.imul(h, 0x85ebca6b) + 0x27d4eb2f) >>> 0;
    if (b > m1) m1 = b;
    const c = (Math.imul(h ^ (h >>> 15), 0xc2b2ae35) + 0x165667b1) >>> 0;
    if (c > m2) m2 = c;
  }
  // The position of the number (0, 1, 2) is part of it, so the three never mix.
  return [m0, 4294967296 + m1, 8589934592 + m2];
}
