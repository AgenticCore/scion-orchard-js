// Contents on top of a file store: one id per content, however large.
//
// A content below 4 MiB is one object (f_…). A larger one is cut into pieces (k_…) and a
// list of the pieces ("manifest", format 1) is stored under the same hash with the letter m_.
// Either way the id of a content is f_ + the hash of all its bytes, so the same bytes
// always have the same id, whatever way they were stored.
//
//   manifest = encode([1, size, [[32 hash bytes of the piece, length], …]])
//
// Memory use is bounded: a large file is read block by block and never held as a whole.

import fs from 'node:fs';
import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { hashBytes, hasher, idFromRaw, parseId } from '../base/hash.mjs';
import { Chunker, WHOLE_LIMIT } from './chunker.mjs';

export const MANIFEST_FORMAT = 1;
const BLOCK = 8 * 1024 * 1024;

export const manifestId = (contentId) => idFromRaw('manifest', parseId(contentId, 'content').raw);
export const chunkId = (raw) => idFromRaw('chunk', raw);

export function encodeManifest(size, pieces) {
  return encode([MANIFEST_FORMAT, size, pieces.map((p) => [p.raw, p.len])]);
}

export function decodeManifest(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 3) fail('DAMAGED', 'a list of pieces is not readable');
  if (v[0] > MANIFEST_FORMAT) fail('BAD_FORMAT', `a list of pieces has format ${v[0]}`);
  const pieces = v[2].map((p) => ({ raw: p[0], len: p[1] }));
  let sum = 0;
  for (const p of pieces) {
    if (!(p.raw instanceof Uint8Array) || p.raw.length !== 32 || !Number.isSafeInteger(p.len) || p.len <= 0) fail('DAMAGED', 'a list of pieces is not readable');
    sum += p.len;
  }
  if (sum !== v[1]) fail('DAMAGED', 'a list of pieces does not add up to its size');
  return { size: v[1], pieces };
}

export class ContentStore {
  constructor(files) {
    this.files = files;
  }

  // Stores bytes that are in memory. opt.base: the id of the content this one replaces (the version before).
  putBytes(bytes, opt = {}) {
    const id = idFromRaw('content', hashBytes('content', bytes));
    if (bytes.length < WHOLE_LIMIT) {
      this.files.put(id, bytes, opt.base ? { base: opt.base } : {});
      return id;
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const pieces = [];
      const chunker = new Chunker(bytes.length, (piece) => this.putPiece(piece, pieces));
      chunker.update(bytes);
      chunker.end();
      this.putManifest(id, bytes.length, pieces, opt.base);
      if (this.sealed(pieces)) return id;
    }
    fail('BUSY', 'pieces of this content were removed by another writer while it was stored; store it again');
  }

  // After the list of pieces is safely stored, every piece must still be there: another
  // writer may have removed a content that shared pieces with this one while the list was
  // not there yet to protect them. True when all is well.
  sealed(pieces) {
    this.files.flush();
    return this.files.missing(pieces.map((p) => chunkId(p.raw))).length === 0;
  }

  // Stores a file from disk without holding it in memory. Returns { id, size, changed }.
  // What is stored is exactly what was read, and its id is the hash of that. changed = true
  // says the file was written to while it was read (its size or time moved): the caller
  // decides whether to read it again; it is never hidden.
  putFile(file, opt = {}) {
    const fd = fs.openSync(file, 'r');
    let closed = false;
    try {
      const before = fs.fstatSync(fd);
      const moved = (got) => {
        const after = fs.fstatSync(fd);
        return after.size !== before.size || after.mtimeMs !== before.mtimeMs || got !== before.size;
      };
      const size = before.size;
      if (size < WHOLE_LIMIT) {
        const bytes = Buffer.allocUnsafe(size);
        let got = 0;
        while (got < size) {
          const n = fs.readSync(fd, bytes, got, size - got, got);
          if (n === 0) break;
          got += n;
        }
        return { id: this.putBytes(bytes.subarray(0, got), opt), size: got, changed: moved(got) };
      }
      const h = hasher('content');
      const pieces = [];
      const chunker = new Chunker(size, (piece) => this.putPiece(piece, pieces));
      const block = Buffer.allocUnsafe(BLOCK);
      let pos = 0;
      for (;;) {
        const n = fs.readSync(fd, block, 0, BLOCK, pos);
        if (n === 0) break;
        const part = block.subarray(0, n);
        h.update(part);
        chunker.update(part);
        pos += n;
      }
      chunker.end();
      const id = idFromRaw('content', h.digest());
      this.putManifest(id, pos, pieces, opt.base);
      if (!this.sealed(pieces)) {
        if ((opt.attempt || 0) >= 2) fail('BUSY', 'pieces of this content were removed by another writer while it was stored; store it again');
        fs.closeSync(fd);
        closed = true;
        return this.putFile(file, { ...opt, attempt: (opt.attempt || 0) + 1 });
      }
      return { id, size: pos, changed: moved(pos) };
    } finally {
      if (!closed) fs.closeSync(fd);
    }
  }

  putPiece(piece, pieces) {
    const raw = hashBytes('chunk', piece);
    this.files.put(chunkId(raw), piece);
    pieces.push({ raw, len: piece.length });
  }

  putManifest(id, size, pieces, base) {
    const mid = manifestId(id);
    const bytes = encodeManifest(size, pieces);
    // A list of pieces is not named by its own hash, so one that is there already is compared
    // with the right one. A wrong list (damaged, or planted) is wiped and replaced.
    const have = this.files.get(mid);
    if (have) {
      if (have.equals(bytes)) return;
      this.files.remove(mid);
    }
    const baseMid = base ? manifestId(base) : null;
    this.files.put(mid, bytes, baseMid && this.files.has(baseMid) ? { base: baseMid } : {});
  }

  manifestOf(id) {
    const bytes = this.files.get(manifestId(id));
    return bytes ? decodeManifest(bytes) : null;
  }

  // 'present' | 'removed' | 'absent'. A cut content is present when its list of pieces is.
  state(id) {
    parseId(id, 'content');
    const whole = this.files.state(id);
    if (whole === 'present') return 'present';
    const list = this.files.state(manifestId(id));
    if (list === 'present') return 'present';
    return whole === 'removed' || list === 'removed' ? 'removed' : 'absent';
  }

  has(id) {
    return this.state(id) === 'present';
  }

  sizeOf(id) {
    const n = this.files.sizeOf(id);
    if (n !== null) return n;
    const m = this.manifestOf(id);
    return m ? m.size : null;
  }

  // The file-store objects a content is made of that are not here: "what am I missing".
  missingParts(id) {
    if (this.files.has(id)) return [];
    const m = this.manifestOf(id);
    if (!m) return [id];
    return this.files.missing(m.pieces.map((p) => chunkId(p.raw)));
  }

  // Calls onPart(bytes) for each part in order, and checks the hash of the whole.
  // Returns the size, or null when the content is not here. Throws DAMAGED when the bytes are wrong.
  //
  // For a content in pieces the hash of the whole is known only after the last piece. A caller
  // that passes the parts on to someone else (an outside door) gives { checkFirst: true }:
  // then the whole is read and checked once before the first part is handed out.
  read(id, onPart, { checkFirst = false } = {}) {
    const whole = this.files.get(id);
    if (whole) {
      onPart(whole);
      return whole.length;
    }
    const m = this.manifestOf(id);
    if (!m) return null;
    if (checkFirst) this.read(id, () => {});
    const h = hasher('content');
    for (const p of m.pieces) {
      const piece = this.files.get(chunkId(p.raw));
      if (!piece) fail('DAMAGED', `a piece of ${id} is missing`);
      if (piece.length !== p.len) fail('DAMAGED', `a piece of ${id} has the wrong length`);
      h.update(piece);
      onPart(piece);
    }
    if (!h.digest().equals(parseId(id).raw)) fail('DAMAGED', `the pieces of ${id} do not hash to its id`);
    return m.size;
  }

  // The bytes of a content, in memory. For contents that are known to be small enough.
  get(id) {
    const parts = [];
    const size = this.read(id, (b) => parts.push(b));
    if (size === null) return null;
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }

  // Writes a content into a file. The file is complete or (on DAMAGED) removed again.
  // Uses a closed flag (the same pattern as putFile) so the fd is closed exactly once
  // even when closeSync itself throws, and the original error is never swallowed.
  writeFile(id, dest) {
    const fd = fs.openSync(dest, 'w');
    let closed = false;
    let size;
    try {
      size = this.read(id, (b) => {
        let off = 0;
        while (off < b.length) off += fs.writeSync(fd, b, off, b.length - off);
      });
      fs.closeSync(fd);
      closed = true;
    } catch (err) {
      if (!closed) try { fs.closeSync(fd); } catch {}
      fs.rmSync(dest, { force: true });
      throw err;
    }
    if (size === null) fs.rmSync(dest, { force: true });
    return size;
  }

  // Wipes a content for good. Pieces that another content still uses are kept: every other
  // list of pieces in the store is read to find them. A caller that already knows which
  // pieces are in use elsewhere may pass usedElsewhere(pieceId) to save that work.
  //
  // The choice of what to wipe and the wiping are one step of the file store (removeAll):
  // no other writer can store a list of pieces in between. A writer that was storing a
  // large content sharing pieces with this one, and whose list was not there yet, finds its
  // pieces gone when it checks (see sealed) and stores them again.
  remove(id, usedElsewhere = null) {
    const mid = manifestId(id);
    const gone = this.files.removeAll(() => {
      const ids = [];
      if (this.files.has(id)) ids.push(id);
      const m = this.manifestOf(id);
      if (!m) return ids;
      let inUse = usedElsewhere;
      if (!inUse) {
        const used = new Set();
        for (const o of this.files.list()) {
          if (!o.id.startsWith('m_') || o.id === mid) continue;
          try {
            for (const p of decodeManifest(this.files.get(o.id)).pieces) used.add(chunkId(p.raw));
          } catch {
            // an unreadable list protects nothing; verify reports it
          }
        }
        inUse = (piece) => used.has(piece);
      }
      ids.push(mid);
      for (const p of m.pieces) if (!inUse(chunkId(p.raw))) ids.push(chunkId(p.raw));
      return ids;
    });
    return gone.includes(id) || gone.includes(mid);
  }

  // Every file-store object a content is made of (for clean-up: these are "live").
  partsOf(id) {
    if (this.files.has(id)) return [id];
    const m = this.manifestOf(id);
    if (!m) return [];
    return [manifestId(id), ...m.pieces.map((p) => chunkId(p.raw))];
  }

  flush() {
    this.files.flush();
  }
}
