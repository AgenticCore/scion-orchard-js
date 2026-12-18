// The default file store: a folder of pack files ("pack", format 1), with an index beside it.
// It keeps the file-store contract of contract.mjs.
//
// A pack file is append-only: the 5 bytes "ORPK" 01, then batches. A batch is what one flush
// wrote: records, then one seal.
//
//   record = flags, varint rawLen, varint payloadLen, [32 bytes], [33 bytes], payload
//     flags bits 0-1  kind: 0 whole content (f_), 1 piece (k_), 2 list of pieces (m_)
//           bits 2-3  codec of the payload (see codec.mjs)
//           bit 4     the payload is a small difference (delta.mjs) from another object;
//                     the 33-byte id of that object follows
//           bit 6     the payload was wiped; it is all zero bytes
//     [32 bytes]      only for kind 2: the hash of the content the list belongs to
//   seal   = 03, varint (bytes of the records of this batch), "SEAL"
//
// The id of an f_ or k_ object is not stored: it is the hash of its bytes, checked on every read.
//
// THE PACK FILES ARE THE TRUTH OF THIS STORE; THE INDEX ONLY FOLLOWS THEM.
//   - An object is stored when its batch, with its seal, is in a pack file. Bytes after the
//     last good seal are left-overs of a writer that died: they are cut off.
//   - The index (index.sqlite) says where each object is. Whenever a writer takes its turn,
//     the index first catches up with the pack files: sealed batches it does not know yet
//     are added, left-overs are cut. So the index never disagrees with the packs for long,
//     and building it again from nothing (rebuildIndex) gives the same answers.
//   - A base is always named by its id, never by a place in a file.
//   - No record with content is ever left behind. When an object is stored again, the place
//     of its old record goes on the "dead" list and the old record is zeroed.
//   - A pack that a clean-up has emptied is renamed to ".gone" before the index forgets it,
//     and deleted afterwards. Pack numbers are never used twice (packs/next remembers the
//     highest), so a handle that still has an old file open can never write into a new pack.
//   - Every change happens while this process holds the writers' turn (the index's own write
//     lock). Inside the turn a base is checked again before it is used.
// The list of removed ids (packs/removed.list) is the one thing that cannot be worked out
// from the packs, so it is kept as a small file.

import fs from 'node:fs';
import path from 'node:path';
import { OrchardError, fail } from '../base/errors.mjs';
import { readVarint, varintBytes } from '../base/enc.mjs';
import { hashBytes, idFromBytes, idFromRaw, idToBytes } from '../base/hash.mjs';
import { features } from './chunker.mjs';
import { squeeze, unsqueeze } from './codec.mjs';
import { checkObjectId } from './contract.mjs';
import { applyDelta, makeDelta } from './delta.mjs';
import { isBusy, openSqlite, syncDir } from './sqlite-util.mjs';

export const PACK_FORMAT = 1;

const MAGIC = Buffer.from([0x4f, 0x52, 0x50, 0x4b, PACK_FORMAT]); // "ORPK" + format
const SEAL_MARK = Buffer.from('SEAL', 'latin1');
const KIND_DOMAIN = ['content', 'chunk', 'manifest'];
const KIND_SEAL = 3;
const F_DELTA = 0x10;
const F_WIPED = 0x40;
const F_UNKNOWN = 0xa0;
const MAX_DEPTH = 32; // longest chain of differences
const PRESENT = 1;
const REMOVED = 2;
const LEAVING = 3; // being removed: no longer served, its bytes are on the dead list
const REMOVED_ENTRY = 43; // bytes of one entry of removed.list
const SIM_MIN = 128; // smaller contents are not worth a difference
const SIM_MAX = 4 * 1024 * 1024;
const CACHE_BYTES = 32 * 1024 * 1024;

const INDEX_SCHEMA = [
  'CREATE TABLE meta (k TEXT PRIMARY KEY, v BLOB NOT NULL) WITHOUT ROWID',
  // size: how far the index has followed this pack (the end of the last batch it knows)
  'CREATE TABLE packs (n INTEGER PRIMARY KEY, size INTEGER NOT NULL)',
  'CREATE TABLE obj (n INTEGER PRIMARY KEY, id BLOB NOT NULL UNIQUE, pack INTEGER NOT NULL, off INTEGER NOT NULL, len INTEGER NOT NULL, raw INTEGER NOT NULL, depth INTEGER NOT NULL, base INTEGER, state INTEGER NOT NULL, born INTEGER NOT NULL)',
  'CREATE INDEX obj_by_base ON obj (base) WHERE base IS NOT NULL',
  'CREATE INDEX obj_by_pack ON obj (pack, off)',
  // "sim" lets a new content find a similar stored one (see features() in chunker.mjs).
  'CREATE TABLE sim (feat INTEGER NOT NULL, obj INTEGER NOT NULL, PRIMARY KEY (feat, obj)) WITHOUT ROWID',
  // "dead" lists records that were replaced and still have to be zeroed.
  'CREATE TABLE dead (pack INTEGER NOT NULL, off INTEGER NOT NULL, len INTEGER NOT NULL, PRIMARY KEY (pack, off)) WITHOUT ROWID',
];

export const packName = (n) => `p${String(n).padStart(6, '0')}.pack`;
const goneName = (n) => `p${String(n).padStart(6, '0')}.gone`;
const PACK_RE = /^p(\d{6})\.pack$/;
const GONE_RE = /^p(\d{6})\.gone$/;

// Builds the bytes of one record.
export function encodeRecord({ kind, codec, rawLen, payload, manifestRaw, baseId }) {
  const flags = kind | (codec << 2) | (baseId ? F_DELTA : 0);
  const parts = [Buffer.from([flags]), varintBytes(rawLen), varintBytes(payload.length)];
  if (kind === 2) parts.push(manifestRaw);
  if (baseId) parts.push(idToBytes(baseId));
  parts.push(payload);
  return Buffer.concat(parts);
}

export function encodeSeal(batchLen) {
  return Buffer.concat([Buffer.from([KIND_SEAL]), varintBytes(batchLen), SEAL_MARK]);
}

// Reads the head of the record (or the seal) that starts at pos. Throws DAMAGED when it does not fit in buf.
export function parseRecord(buf, pos) {
  try {
    const start = pos;
    if (pos >= buf.length) fail('DAMAGED', 'a pack record starts past the end');
    const flags = buf[pos++];
    if (flags === KIND_SEAL) {
      let batchLen;
      ({ value: batchLen, pos } = readVarint(buf, pos));
      if (pos + 4 > buf.length || !buf.subarray(pos, pos + 4).equals(SEAL_MARK)) fail('DAMAGED', 'a seal is cut off or not a seal');
      return { start, seal: true, batchLen, end: pos + 4 };
    }
    if (flags & F_UNKNOWN) fail('DAMAGED', 'a pack record has an unknown flag');
    const kind = flags & 3;
    if (kind > 2) fail('DAMAGED', 'a pack record has an unknown kind');
    const codec = (flags >> 2) & 3;
    let rawLen;
    let payloadLen;
    ({ value: rawLen, pos } = readVarint(buf, pos));
    ({ value: payloadLen, pos } = readVarint(buf, pos));
    let manifestRaw = null;
    if (kind === 2) {
      if (pos + 32 > buf.length) fail('DAMAGED', 'a pack record is cut off');
      manifestRaw = Buffer.from(buf.subarray(pos, pos + 32));
      pos += 32;
    }
    let baseId = null;
    if (flags & F_DELTA) {
      if (pos + 33 > buf.length) fail('DAMAGED', 'a pack record is cut off');
      baseId = idFromBytes(buf.subarray(pos, pos + 33));
      pos += 33;
    }
    if (pos + payloadLen > buf.length) fail('DAMAGED', 'a pack record is cut off');
    return { start, flags, kind, codec, rawLen, payloadLen, manifestRaw, baseId, payloadPos: pos, end: pos + payloadLen, wiped: Boolean(flags & F_WIPED) };
  } catch (err) {
    if (err instanceof OrchardError && err.code !== 'DAMAGED') fail('DAMAGED', `a pack record cannot be read: ${err.message}`);
    throw err;
  }
}

// Reads the sealed batches of a pack from `from` on. Returns { records, end }: the records of
// every whole, sealed batch, and where the last good seal ends. What comes after is a left-over.
export function sealedRecords(buf, from) {
  const records = [];
  let end = from;
  let pos = from;
  let batchStart = from;
  let batch = [];
  while (pos < buf.length) {
    let rec;
    try {
      rec = parseRecord(buf, pos);
    } catch {
      break;
    }
    if (rec.seal) {
      if (rec.batchLen !== rec.start - batchStart) break; // not the seal of this batch
      records.push(...batch);
      batch = [];
      end = rec.end;
      batchStart = rec.end;
    } else batch.push(rec);
    pos = rec.end;
  }
  return { records, end };
}

export class PackFiles {
  // opts: { create, readOnly, immutable, packLimit, flushAt, sync: 'full' | 'normal', busyMs, effort, similar, faultHook }
  constructor(dir, opts = {}) {
    this.dir = dir;
    this.packDir = path.join(dir, 'packs');
    this.removedFile = path.join(this.packDir, 'removed.list');
    this.nextFile = path.join(this.packDir, 'next');
    this.readOnly = Boolean(opts.readOnly);
    this.packLimit = opts.packLimit || 64 * 1024 * 1024;
    this.flushAt = opts.flushAt || 8 * 1024 * 1024;
    this.syncFull = opts.sync !== 'normal';
    this.effort = opts.effort || 'normal';
    this.hook = opts.faultHook || (() => {});
    this.similar = opts.similar !== false; // look for similar stored contents when no base is named
    this.pending = new Map();
    this.pendingSim = new Map();
    this.pendingBytes = 0;
    this.afterTurn = []; // files to delete once the turn that forgot them is committed
    this.inTurn = false;
    this.retire = null;
    this.cache = new Map(); // recently read or written contents, already checked; bounded
    this.cacheBytes = 0;
    this.fds = new Map();
    this.stmts = new Map();
    const indexFile = path.join(dir, 'index.sqlite');
    const exists = fs.existsSync(this.packDir);
    if (!exists && !opts.create) fail('NO_STORE', `there is no file store at ${dir}`);
    if (exists && opts.create) fail('EXISTS', `a file store exists already at ${dir}`);
    if (!exists) fs.mkdirSync(this.packDir, { recursive: true });
    const hadIndex = fs.existsSync(indexFile);
    if (!hadIndex && this.readOnly) fail('DAMAGED', `the file store at ${dir} has no index; open it for writing once to build it again`);
    this.db = openSqlite(indexFile, { readOnly: this.readOnly, immutable: Boolean(opts.immutable) });
    this.db.exec(`PRAGMA busy_timeout = ${Number(opts.busyMs ?? 15000)}`);
    if (!this.readOnly) {
      this.db.exec('PRAGMA journal_mode = WAL');
      this.db.exec(`PRAGMA synchronous = ${this.syncFull ? 'FULL' : 'NORMAL'}`);
      this.db.exec('PRAGMA secure_delete = ON');
    }
    if (!hadIndex) {
      this.db.exec('BEGIN IMMEDIATE');
      for (const sql of INDEX_SCHEMA) this.db.exec(sql);
      this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?)').run('format', Buffer.from(String(PACK_FORMAT)));
      this.db.exec('COMMIT');
    }
    const row = this.db.prepare('SELECT v FROM meta WHERE k = ?').get('format');
    this.format = row ? Number(Buffer.from(row.v).toString()) : NaN;
    if (this.format > PACK_FORMAT) {
      this.db.close();
      fail('BAD_FORMAT', `the file store has format ${this.format}; this program reads up to ${PACK_FORMAT}`);
    }
    if (!this.readOnly) {
      if (!hadIndex && exists) this.rebuildIndex();
      else if (this.behind() || fs.existsSync(this.removedFile)) this.turn(() => {}); // also follows the list of removed objects
      this.finishRemovals();
    }
  }

  info() {
    return { backend: 'packs', format: this.format, readOnly: this.readOnly };
  }

  q(sql) {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  fd(n) {
    let fd = this.fds.get(n);
    if (fd === undefined) {
      const file = path.join(this.packDir, packName(n));
      if (!fs.existsSync(file)) fail('DAMAGED', `pack file ${packName(n)} is missing`);
      fd = fs.openSync(file, this.readOnly ? 'r' : 'r+');
      this.fds.set(n, fd);
    }
    return fd;
  }

  closeFd(n) {
    const fd = this.fds.get(n);
    if (fd !== undefined) {
      fs.closeSync(fd);
      this.fds.delete(n);
    }
  }

  row(id) {
    return this.q('SELECT n, pack, off, len, raw, depth, base, state, born FROM obj WHERE id = ?').get(idToBytes(id));
  }

  idOfN(n) {
    const r = this.q('SELECT id FROM obj WHERE n = ?').get(n);
    return r ? idFromBytes(Buffer.from(r.id)) : null;
  }

  writable() {
    if (this.readOnly) fail('READ_ONLY', 'the file store is open read-only');
  }

  // Runs fn while this process holds the writers' turn. First the index catches up with the
  // pack files. All index changes inside are one step.
  turn(fn, { catchUp = true } = {}) {
    if (this.inTurn) return fn();
    try {
      this.db.exec('BEGIN IMMEDIATE');
    } catch (err) {
      if (isBusy(err)) fail('BUSY', 'another writer holds the file store');
      throw err;
    }
    this.inTurn = true;
    this.afterTurn = [];
    let out;
    let finish = false;
    try {
      if (catchUp) {
        this.catchUp();
        finish = this.followRemoved();
      }
      out = fn();
      this.inTurn = false;
      this.db.exec('COMMIT');
    } catch (err) {
      this.inTurn = false;
      this.afterTurn = [];
      // What this turn wrote to the list of removed objects may not have reached the index:
      // the next turn reads the list again from its start.
      this.removedSeen = 0;
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // nothing to roll back
      }
      throw err;
    }
    // Only now, with the index safely saying so, do the files go that it has forgotten.
    // A kill before this line leaves them as they were, and the next turn does it again.
    for (const file of this.afterTurn.splice(0)) fs.rmSync(file, { force: true });
    if (finish) this.finishRemovals();
    return out;
  }

  // The list of removed objects is written before the index says so (see removeAll). When a
  // removal was cut short after its entry was written (a kill, or an error that rolled the
  // turn back), the index still shows the object as present. There must be one answer to
  // "is it stored", and the list is the one that survives an index rebuild: so the removal
  // is finished here, by the next writer. Returns true when something was marked as leaving.
  followRemoved() {
    let size = 0;
    try {
      size = fs.statSync(this.removedFile).size;
    } catch {
      return false; // no list yet
    }
    const from = this.removedSeen || 0;
    if (size - (size % REMOVED_ENTRY) <= from) return false;
    let marked = false;
    for (const e of this.removedEntries(from)) {
      const r = this.row(e.id);
      if (r && r.state === PRESENT && r.pack === e.pack && r.off === e.off) {
        this.markDead({ n: r.pack, off: r.off, len: r.len });
        this.q('UPDATE obj SET state = ?, base = NULL WHERE n = ?').run(LEAVING, r.n);
        this.q('DELETE FROM sim WHERE obj = ?').run(r.n);
        this.cacheDrop(e.id);
        marked = true;
      }
    }
    this.removedSeen = size - (size % REMOVED_ENTRY);
    return marked;
  }

  // ── Following the pack files ────────────────────────────────────────────────

  packFilesOnDisk() {
    const packs = [];
    const gone = [];
    for (const f of fs.readdirSync(this.packDir)) {
      let m = PACK_RE.exec(f);
      if (m) packs.push(Number(m[1]));
      else if ((m = GONE_RE.exec(f))) gone.push(Number(m[1]));
    }
    return { packs: packs.sort((a, b) => a - b), gone };
  }

  // What the index has not followed yet: [{ n, from }] and the emptied packs still on disk.
  // A writer only ever adds to the newest pack or starts a new one, so only those are looked at.
  lag() {
    const disk = this.packFilesOnDisk();
    const known = new Map(this.q('SELECT n, size FROM packs').all().map((r) => [r.n, r.size]));
    // Avoid spreading a potentially large Map into Math.max (call-stack limit ~65K args).
    let tail = 0;
    for (const k of known.keys()) if (k > tail) tail = k;
    const scan = [];
    for (const n of disk.packs) {
      if (!known.has(n)) scan.push({ n, from: 0 });
      else if (n === tail && fs.statSync(path.join(this.packDir, packName(n))).size > known.get(n)) scan.push({ n, from: known.get(n) });
    }
    return { scan, gone: disk.gone };
  }

  behind() {
    const lag = this.lag();
    return lag.scan.length > 0 || lag.gone.length > 0;
  }

  // Must run inside turn(). Adds sealed batches the index does not know, cuts left-overs,
  // and finishes the removal of packs that a clean-up had emptied.
  catchUp(all = false) {
    const lag = all ? { scan: this.packFilesOnDisk().packs.map((n) => ({ n, from: 0 })), gone: this.packFilesOnDisk().gone } : this.lag();
    if (!lag.scan.length && !lag.gone.length) return;
    let waiting = [];
    for (const { n, from } of lag.scan) {
      const file = path.join(this.packDir, packName(n));
      const size = fs.statSync(file).size;
      const start = from || MAGIC.length;
      let head = MAGIC;
      if (!from) {
        head = Buffer.alloc(Math.min(MAGIC.length, size));
        fs.readSync(this.fd(n), head, 0, head.length, 0);
      }
      const startsRight = head.length === MAGIC.length && head.subarray(0, 4).equals(MAGIC.subarray(0, 4));
      if (startsRight && head[4] > PACK_FORMAT) fail('BAD_FORMAT', `${packName(n)} has pack format ${head[4]}`);
      let end = start;
      if (startsRight && size > start) {
        const buf = Buffer.allocUnsafe(size - start);
        fs.readSync(this.fd(n), buf, 0, buf.length, start);
        const sealed = sealedRecords(buf, 0);
        end = start + sealed.end;
        for (const rec of sealed.records) {
          if (rec.wiped) continue;
          const place = { n, off: start + rec.start, len: rec.end - rec.start };
          if (rec.baseId) waiting.push(place);
          else {
            try {
              this.indexRecord(place, rec, unsqueeze(rec.codec, buf.subarray(rec.payloadPos, rec.end), rec.rawLen), 0);
            } catch {
              this.markDead(place); // unreadable: it is zeroed
            }
          }
        }
      }
      if (!startsRight) {
        // Not even a whole pack head: a writer died while it made this file.
        this.closeFd(n);
        fs.rmSync(file, { force: true });
        continue;
      }
      if (size > end) {
        fs.ftruncateSync(this.fd(n), end);
        fs.fsyncSync(this.fd(n));
      }
      this.q('INSERT INTO packs (n, size) VALUES (?, ?) ON CONFLICT (n) DO UPDATE SET size = excluded.size').run(n, end);
    }
    // Differences are added once their base is known, round after round.
    let progress = true;
    while (progress && waiting.length) {
      progress = false;
      const next = [];
      for (const place of waiting) {
        const buf = this.readRecord(place.n, place.off, place.len);
        const rec = parseRecord(buf, 0);
        const base = this.row(rec.baseId);
        if (!base || base.state !== PRESENT) {
          next.push(place);
          continue;
        }
        try {
          this.indexRecord(place, rec, applyDelta(this.get(rec.baseId), unsqueeze(rec.codec, buf.subarray(rec.payloadPos, rec.end), null), rec.rawLen), base.depth + 1);
        } catch {
          this.markDead(place);
        }
        progress = true;
      }
      waiting = next;
    }
    // What is left depends on something that is gone: it can never be read, so it is zeroed.
    for (const place of waiting) this.markDead(place);
    // Packs that a clean-up had emptied: forget what still points into them, delete the files.
    for (const n of lag.gone) {
      this.q('DELETE FROM sim WHERE obj IN (SELECT n FROM obj WHERE pack = ?)').run(n);
      this.q('DELETE FROM obj WHERE pack = ?').run(n);
      this.q('DELETE FROM packs WHERE n = ?').run(n);
      this.q('DELETE FROM dead WHERE pack = ?').run(n);
      this.closeFd(n);
      this.afterTurn.push(path.join(this.packDir, goneName(n)));
    }
    this.hook('caught-up');
  }

  markDead(place) {
    this.q('INSERT OR IGNORE INTO dead (pack, off, len) VALUES (?, ?, ?)').run(place.n, place.off, place.len);
  }

  // Adds one record that is in a pack to the index. bytes: the object's own bytes.
  indexRecord(place, rec, bytes, depth) {
    const domain = KIND_DOMAIN[rec.kind];
    const id = idFromRaw(domain, rec.kind === 2 ? rec.manifestRaw : hashBytes(domain, bytes));
    const old = this.row(id);
    if (old && old.state === PRESENT && old.pack === place.n && old.off === place.off) return;
    // Two records of one object: the later one is kept, the earlier one is zeroed.
    if (old && old.state === PRESENT && old.len > 0) this.markDead({ n: old.pack, off: old.off, len: old.len });
    const base = rec.baseId ? this.row(rec.baseId).n : null;
    const idb = idToBytes(id);
    this.q('INSERT INTO obj (id, pack, off, len, raw, depth, base, state, born) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT (id) DO UPDATE SET pack = excluded.pack, off = excluded.off, len = excluded.len, raw = excluded.raw, depth = excluded.depth, base = excluded.base, state = 1').run(idb, place.n, place.off, place.len, bytes.length, depth, base, this.epoch());
    this.cacheDrop(id);
    // Whole contents and the pieces of big files look for a similar one (a manifest does not):
    // a small edit inside a piece then costs a difference, not a whole new piece.
    if (rec.kind !== 2 && bytes.length >= SIM_MIN && bytes.length <= SIM_MAX) {
      const n = this.row(id).n;
      for (const f of features(bytes)) this.q('INSERT OR IGNORE INTO sim (feat, obj) VALUES (?, ?)').run(f, n);
    }
  }

  // Builds the index again from the pack files and the list of removed ids alone.
  rebuildIndex() {
    this.writable();
    this.cache.clear();
    this.cacheBytes = 0;
    this.turn(
      () => {
        for (const table of ['sim', 'dead', 'obj', 'packs']) this.db.exec(`DELETE FROM ${table}`);
        this.catchUp(true);
        for (const e of this.removedEntries()) {
          const r = this.row(e.id);
          if (!r) this.q('INSERT INTO obj (id, pack, off, len, raw, depth, base, state, born) VALUES (?, 0, 0, 0, 0, 0, NULL, 2, 0)').run(idToBytes(e.id));
          else if (r.state === PRESENT && r.pack === e.pack && r.off === e.off) {
            // The very record that was removed is still readable: its removal was killed
            // before the bytes were zeroed. It is finished now.
            this.markDead({ n: r.pack, off: r.off, len: r.len });
            this.q('UPDATE obj SET state = 3, base = NULL WHERE n = ?').run(r.n);
            this.q('DELETE FROM sim WHERE obj = ?').run(r.n);
          }
        }
      },
      { catchUp: false },
    );
    this.finishRemovals();
  }

  // ── Storing ─────────────────────────────────────────────────────────────────

  put(id, bytes, opt = {}) {
    this.writable();
    const { kind, raw } = checkObjectId(id, bytes);
    if (this.pending.has(id)) return false;
    const have = this.row(id);
    if (have && have.state === PRESENT) {
      // Stored again by a writer that needs it: its grace against the clean-up starts anew,
      // at once and on disk. If a clean-up in another process dropped the object in this
      // very moment, the update finds no row, and the object is stored again below.
      if (have.born >= this.epoch()) return false;
      // The round number is read inside the very statement that writes it: a clean-up that
      // ends in another process between a read and a write cannot make the grace one round short.
      const done = this.q("UPDATE obj SET born = COALESCE((SELECT CAST(v AS INTEGER) FROM meta WHERE k = 'epoch'), 0) WHERE id = ? AND state = 1").run(idToBytes(id));
      if (Number(done.changes) > 0) return false;
    }
    this.queue(id, kind, raw, bytes, opt.base, false);
    return true;
  }


  // Chooses how to store the bytes (whole, or as a small difference from a base) and
  // puts the object in the waiting list.
  queue(id, kind, raw, given, base, replace) {
    // The store keeps its own copy: the caller may use its buffer again after put, and what
    // waits for the flush (and the cache) must not change with it.
    const bytes = Buffer.from(given);
    const feats = kind !== 2 && bytes.length >= SIM_MIN && bytes.length <= SIM_MAX ? features(bytes) : [];
    // What to compare with: the base the caller named (the version before), or else stored
    // contents that look similar. An object that is stored again (replace) never looks for
    // a similar one: something that depends on it could be picked, and the two would then
    // depend on each other.
    let candidates = [];
    if (base && base !== id) candidates = [base];
    else if (!base && !replace && feats.length && this.similar) candidates = this.similarTo(id, feats);
    let best = null;
    if (bytes.length >= 32) {
      for (let cand of candidates) {
        let depth = this.depthOf(cand);
        // A chain of differences has a longest length. At the end of a chain the new object
        // is compared with a link half way up the chain, and not stored whole.
        if (depth !== null && depth >= MAX_DEPTH) {
          while (cand && depth !== null && depth > MAX_DEPTH / 2) {
            cand = this.baseOf(cand);
            depth = cand ? this.depthOf(cand) : null;
          }
        }
        if (!cand || depth === null || depth >= MAX_DEPTH) continue;
        const baseBytes = this.get(cand);
        if (!baseBytes) continue;
        const delta = makeDelta(baseBytes, bytes);
        if (delta.length < bytes.length && (!best || delta.length < best.delta.length)) best = { delta, baseId: cand, depth: depth + 1 };
      }
    }
    let chosen = null;
    if (best) {
      const asDelta = { ...squeeze(best.delta, this.effort), baseId: best.baseId, depth: best.depth };
      if (best.delta.length * 2 < bytes.length) chosen = asDelta;
      else {
        const whole = squeeze(bytes, this.effort);
        chosen = asDelta.data.length + 40 < whole.data.length ? asDelta : { ...whole, baseId: null, depth: 0 };
      }
    }
    if (!chosen) chosen = { ...squeeze(bytes, this.effort), baseId: null, depth: 0 };
    // The bytes themselves are kept with a difference: should its base be removed by another
    // writer before the flush, the object is stored whole instead.
    this.pending.set(id, { id, kind, raw, rawLen: bytes.length, codec: chosen.codec, payload: chosen.data, baseId: chosen.baseId, depth: chosen.depth, replace, feats, bytes: chosen.baseId ? bytes : null });
    for (const f of feats) {
      const list = this.pendingSim.get(f);
      if (list) list.push(id);
      else this.pendingSim.set(f, [id]);
    }
    this.cachePut(id, bytes);
    this.pendingBytes += chosen.data.length + 48 + (chosen.baseId ? bytes.length : 0);
    if (this.pendingBytes >= this.flushAt && !this.inTurn) this.flush();
  }

  // Up to three stored contents that share the most of the three numbers with the new one.
  similarTo(id, feats) {
    const votes = new Map();
    for (const f of feats) {
      for (const other of this.pendingSim.get(f) || []) if (other !== id) votes.set(other, (votes.get(other) || 0) + 1);
      for (const row of this.q('SELECT o.id AS id FROM sim s JOIN obj o ON o.n = s.obj WHERE s.feat = ? AND o.state = 1 LIMIT 6').all(f)) {
        const other = idFromBytes(Buffer.from(row.id));
        if (other !== id) votes.set(other, (votes.get(other) || 0) + 1);
      }
    }
    return [...votes].sort((a, b) => b[1] - a[1]).slice(0, 3).map((v) => v[0]);
  }

  cachePut(id, bytes) {
    if (bytes.length > SIM_MAX) return;
    // Move an already-cached item to the end of the Map (most-recently-used position)
    // so the eviction loop removes the least-recently-used entry, not the oldest-inserted.
    if (this.cache.has(id)) {
      this.cache.delete(id);
      this.cacheBytes -= bytes.length; // subtract old size (same bytes, but correct accounting)
    }
    this.cache.set(id, bytes);
    this.cacheBytes += bytes.length;
    while (this.cacheBytes > CACHE_BYTES) {
      const [oldId, old] = this.cache.entries().next().value;
      this.cache.delete(oldId);
      this.cacheBytes -= old.length;
    }
  }

  cacheDrop(id) {
    const had = this.cache.get(id);
    if (had) {
      this.cache.delete(id);
      this.cacheBytes -= had.length;
    }
  }

  depthOf(id) {
    const p = this.pending.get(id);
    if (p) return p.depth;
    const r = this.row(id);
    return r && r.state === PRESENT ? r.depth : null;
  }

  // The object this one is stored as a difference from, or null.
  baseOf(id) {
    const p = this.pending.get(id);
    if (p) return p.baseId;
    const r = this.row(id);
    return r && r.state === PRESENT && r.base ? this.idOfN(r.base) : null;
  }

  // Turns stored payload bytes back into the object's own bytes, and checks the hash.
  open(id, kind, rawWant, codec, payload, baseId, rawLen) {
    let bytes;
    if (baseId) {
      const base = this.get(baseId);
      if (!base) fail('DAMAGED', `the base of ${id} is gone`);
      bytes = applyDelta(base, unsqueeze(codec, payload, null), rawLen);
    } else {
      bytes = unsqueeze(codec, payload, rawLen);
    }
    if (kind !== 2 && !hashBytes(KIND_DOMAIN[kind], bytes).equals(rawWant)) fail('DAMAGED', `the stored bytes of ${id} do not hash to their id`);
    return bytes;
  }

  readRecord(pack, off, len) {
    const buf = Buffer.allocUnsafe(len);
    const got = fs.readSync(this.fd(pack), buf, 0, len, off);
    if (got !== len) fail('DAMAGED', `pack file ${packName(pack)} is shorter than its index says`);
    return buf;
  }

  get(id) {
    const { kind, raw } = checkObjectId(id);
    const p = this.pending.get(id);
    let bytes;
    if (p) {
      const hit = this.cache.get(id);
      if (hit) return Buffer.from(hit);
      bytes = p.bytes || this.open(id, kind, raw, p.codec, p.payload, p.baseId, p.rawLen);
    } else {
      // The index is asked first, every time: bytes that another process wiped are never
      // served from this process's memory.
      let r = this.row(id);
      if (!r || r.state !== PRESENT) {
        this.cacheDrop(id);
        return null;
      }
      const hit = this.cache.get(id);
      if (hit) return Buffer.from(hit);
      let rec;
      let buf;
      try {
        buf = this.readRecord(r.pack, r.off, r.len);
        rec = parseRecord(buf, 0);
      } catch (err) {
        rec = { wiped: true, why: err };
      }
      if (rec.wiped) {
        // Another writer may have stored the object again elsewhere meanwhile (a clean-up
        // moves objects; a replaced record is zeroed). The index is asked once more.
        const again = this.row(id);
        if (!again || again.state !== PRESENT) return null;
        if (again.pack === r.pack && again.off === r.off) {
          if (rec.why) throw rec.why;
          fail('DAMAGED', `${id} is marked present but its bytes were wiped`);
        }
        this.closeFd(r.pack);
        r = again;
        buf = this.readRecord(r.pack, r.off, r.len);
        rec = parseRecord(buf, 0);
        if (rec.wiped) fail('DAMAGED', `${id} is marked present but its bytes were wiped`);
      }
      bytes = this.open(id, kind, raw, rec.codec, buf.subarray(rec.payloadPos, rec.end), rec.baseId, rec.rawLen);
    }
    this.cachePut(id, bytes);
    return Buffer.from(bytes);
  }

  has(id) {
    checkObjectId(id);
    if (this.pending.has(id)) return true;
    const r = this.row(id);
    return Boolean(r && r.state === PRESENT);
  }

  state(id) {
    checkObjectId(id);
    if (this.pending.has(id)) return 'present';
    const r = this.row(id);
    if (!r) return 'absent';
    return r.state === PRESENT ? 'present' : 'removed';
  }

  sizeOf(id) {
    checkObjectId(id);
    const p = this.pending.get(id);
    if (p) return p.rawLen;
    const r = this.row(id);
    return r && r.state === PRESENT ? r.raw : null;
  }

  missing(ids) {
    return ids.filter((id) => !this.has(id));
  }

  // Appends the waiting objects to the newest pack, as one sealed batch, and records them in
  // the index. If it throws, the objects put since the last good flush may not be stored.
  flush() {
    if (!this.pending.size) return;
    this.writable();
    const replaced = this.turn(() => this.flushInTurn());
    if (replaced && !this.inTurn) this.zeroDead();
  }

  nextPackNumber() {
    let highest = 0;
    try {
      highest = Number(fs.readFileSync(this.nextFile, 'utf8')) || 0;
    } catch {
      // no pack was ever made
    }
    const disk = this.packFilesOnDisk();
    const known = this.q('SELECT MAX(n) AS n FROM packs').get().n || 0;
    // Avoid spreading large arrays into Math.max (call-stack limit ~65K args).
    let n = Math.max(highest, known);
    for (const p of disk.packs) if (p > n) n = p;
    for (const g of disk.gone) if (g > n) n = g;
    n += 1;
    // The number is written down before the pack is made, so it is never given out twice.
    const fd = fs.openSync(this.nextFile, 'w');
    try {
      fs.writeSync(fd, String(n));
      if (this.syncFull) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return n;
  }

  // Must run inside turn(). Returns true when a record was replaced (there is something to zero).
  flushInTurn() {
    const epoch = this.epoch();
    if (!this.pending.size) return false;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    this.pendingSim.clear();
    this.pendingBytes = 0;
    const tail = this.q('SELECT n, size FROM packs ORDER BY n DESC LIMIT 1').get();
    let n = tail ? tail.n : 0;
    let size = tail ? tail.size : 0;
    let buffers = [];
    let batchLen = 0;
    let startSize = size;
    let fresh = false;
    const placed = new Set(); // ids written by this flush
    const rows = [];
    const dead = [];
    const writeOut = () => {
      if (!batchLen) return;
      const file = path.join(this.packDir, packName(n));
      if (fresh) {
        fs.writeFileSync(file, '', { flag: 'wx' });
        if (this.syncFull) syncDir(this.packDir);
      }
      const seal = encodeSeal(batchLen);
      const all = Buffer.concat([...buffers, seal]);
      size += seal.length;
      const fd = this.fd(n);
      fs.writeSync(fd, all, 0, all.length, startSize);
      this.hook('pack-bytes-written');
      if (this.syncFull) fs.fsyncSync(fd);
      this.q('INSERT INTO packs (n, size) VALUES (?, ?) ON CONFLICT (n) DO UPDATE SET size = excluded.size').run(n, size);
      buffers = [];
      batchLen = 0;
      startSize = size;
      fresh = false;
    };
    const newPack = () => {
      writeOut();
      n = this.nextPackNumber();
      size = MAGIC.length;
      startSize = 0;
      buffers = [MAGIC];
      fresh = true;
    };
    // A pack that is being cleaned up gets no new bytes: they go to a new pack.
    if (!tail || tail.n === this.retire) newPack();
    for (const p of waiting) {
      const have = this.row(p.id);
      if (have && have.state === PRESENT && !p.replace) continue; // another writer stored it meanwhile
      let { codec, payload, baseId, depth } = p;
      if (baseId) {
        // Checked now, inside the turn: the base must still be there.
        const b = placed.has(baseId) ? { state: PRESENT } : this.row(baseId);
        if (!b || b.state !== PRESENT) {
          const whole = squeeze(p.bytes, this.effort);
          codec = whole.codec;
          payload = whole.data;
          baseId = null;
          depth = 0;
        }
      }
      const record = encodeRecord({ kind: p.kind, codec, rawLen: p.rawLen, payload, manifestRaw: p.raw, baseId });
      if (batchLen > 0 && size + record.length > this.packLimit) newPack();
      else if (!batchLen && !fresh && size > MAGIC.length && size + record.length > this.packLimit) newPack();
      buffers.push(record);
      batchLen += record.length;
      placed.add(p.id);
      if (have && have.state === PRESENT && have.len > 0) dead.push([have.pack, have.off, have.len]);
      rows.push({ id: p.id, pack: n, off: size, len: record.length, raw: p.rawLen, depth, baseId, feats: p.feats || [] });
      size += record.length;
    }
    writeOut();
    const insert = this.q('INSERT INTO obj (id, pack, off, len, raw, depth, base, state, born) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT (id) DO UPDATE SET pack = excluded.pack, off = excluded.off, len = excluded.len, raw = excluded.raw, depth = excluded.depth, base = excluded.base, state = 1');
    const insertSim = this.q('INSERT OR IGNORE INTO sim (feat, obj) VALUES (?, ?)');
    for (const r of rows) {
      const base = r.baseId ? this.row(r.baseId).n : null;
      insert.run(idToBytes(r.id), r.pack, r.off, r.len, r.raw, r.depth, base, epoch);
      if (r.feats.length) {
        const objN = this.row(r.id).n;
        for (const f of r.feats) insertSim.run(f, objN);
      }
    }
    const insertDead = this.q('INSERT OR IGNORE INTO dead (pack, off, len) VALUES (?, ?, ?)');
    for (const d of dead) insertDead.run(...d);
    this.hook('index-rows-written');
    return dead.length > 0;
  }

  // Zeroes every record on the dead list. Safe to run twice, and by two processes at once.
  zeroDead() {
    const rows = this.q('SELECT pack, off, len FROM dead ORDER BY pack, off').all();
    if (!rows.length) return 0;
    const touched = new Set();
    for (const r of rows) {
      if (!fs.existsSync(path.join(this.packDir, packName(r.pack)))) continue; // its pack is gone altogether
      const buf = this.readRecord(r.pack, r.off, r.len);
      const rec = parseRecord(buf, 0);
      if (!rec.wiped || buf.subarray(rec.payloadPos, rec.end).some((b) => b !== 0)) {
        // The head of the record is kept as it is, so the records after it stay readable.
        const zeroed = Buffer.alloc(r.len);
        buf.copy(zeroed, 0, 0, rec.payloadPos);
        zeroed[0] = rec.flags | F_WIPED;
        fs.writeSync(this.fd(r.pack), zeroed, 0, zeroed.length, r.off);
        touched.add(r.pack);
      }
    }
    for (const n of touched) fs.fsyncSync(this.fd(n));
    this.hook('dead-records-zeroed');
    const del = this.q('DELETE FROM dead WHERE pack = ? AND off = ?');
    for (const r of rows) del.run(r.pack, r.off);
    return rows.length;
  }

  // Finishes what a killed writer left half done: zero the dead list, mark the leaving as removed.
  finishRemovals() {
    const waiting = this.q('SELECT (SELECT COUNT(*) FROM dead) AS dead, (SELECT COUNT(*) FROM obj WHERE state = 3) AS leaving').get();
    if (!waiting.dead && !waiting.leaving) return;
    // What is stored as a difference from a leaving object must be whole before its bytes go.
    this.turn(() => {
      for (const row of this.q('SELECT d.id AS id FROM obj d JOIN obj b ON b.n = d.base WHERE b.state = 3 AND d.state = 1').all()) {
        const dep = idFromBytes(Buffer.from(row.id));
        const info = checkObjectId(dep);
        const bytes = this.getThroughLeaving(dep);
        if (bytes) this.queue(dep, info.kind, info.raw, bytes, null, true);
      }
      this.flushInTurn();
    });
    this.zeroDead();
    this.q('UPDATE obj SET state = 2, pack = 0, off = 0, len = 0 WHERE state = 3').run();
  }

  // Reads an object whose base may be "leaving" (not served any more, bytes still there).
  // Only used to save what depends on a half-removed object.
  getThroughLeaving(id) {
    const { kind, raw } = checkObjectId(id);
    const r = this.row(id);
    if (!r || (r.state !== PRESENT && r.state !== LEAVING) || r.len === 0) return null;
    try {
      const buf = this.readRecord(r.pack, r.off, r.len);
      const rec = parseRecord(buf, 0);
      if (rec.wiped) return null;
      let bytes;
      if (rec.baseId) {
        const base = this.getThroughLeaving(rec.baseId);
        if (!base) return null;
        bytes = applyDelta(base, unsqueeze(rec.codec, buf.subarray(rec.payloadPos, rec.end), null), rec.rawLen);
      } else bytes = unsqueeze(rec.codec, buf.subarray(rec.payloadPos, rec.end), rec.rawLen);
      if (kind !== 2 && !hashBytes(KIND_DOMAIN[kind], bytes).equals(raw)) return null;
      return bytes;
    } catch {
      return null;
    }
  }

  // The count of clean-up rounds so far. An object remembers the round it was stored in.
  epoch() {
    const row = this.q('SELECT v FROM meta WHERE k = ?').get('epoch');
    return row ? Number(Buffer.from(row.v).toString()) : 0;
  }

  // One entry of removed.list: the id (33 bytes), and where its record was (pack as 4 bytes,
  // place in the pack as 6 bytes). The place tells a rebuild which record was removed, so a
  // record of the same object that was stored again later, elsewhere, is not taken for it.
  // Called only inside the writers' turn, so no two writers add to the list at once.
  rememberRemoved(id, pack, off) {
    const entry = Buffer.alloc(REMOVED_ENTRY);
    idToBytes(id).copy(entry, 0);
    entry.writeUInt32BE(pack, 33);
    entry.writeUIntBE(off, 37, 6);
    const fd = fs.openSync(this.removedFile, fs.existsSync(this.removedFile) ? 'r+' : 'w+');
    try {
      // A writer that was killed in the middle of an entry left a part of one at the end.
      // The new entry is written over it, so that every entry starts at a whole multiple of
      // the entry size. (A part of an entry is shorter than an entry: nothing of it is left.)
      const size = fs.fstatSync(fd).size;
      fs.writeSync(fd, entry, 0, entry.length, size - (size % REMOVED_ENTRY));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  }

  // The entries of the list, from byte `from` on (a whole multiple of the entry size).
  removedEntries(from = 0) {
    if (!fs.existsSync(this.removedFile)) return [];
    const buf = fs.readFileSync(this.removedFile);
    const out = [];
    for (let at = from; at + REMOVED_ENTRY <= buf.length; at += REMOVED_ENTRY) {
      try {
        out.push({ id: idFromBytes(buf.subarray(at, at + 33)), pack: buf.readUInt32BE(at + 33), off: buf.readUIntBE(at + 37, 6) });
      } catch {
        // a damaged entry is skipped; the hidden list of the records store is the truth
      }
    }
    return out;
  }

  // Wipes the bytes of one object for good. See removeAll.
  remove(id) {
    checkObjectId(id);
    return this.removeAll(() => [id]).length > 0;
  }

  // Wipes the bytes of several objects for good, as one step.
  //   1. In one turn (after the index has caught up with the packs, so no copy is unknown):
  //      choose() is asked which objects go. It runs inside the turn: no other writer can
  //      store or remove anything between the choice and its effect. Everything stored as a
  //      difference from a chosen object is stored again whole, and the chosen objects are
  //      marked as leaving (never served again, never used as a base again).
  //   2. Their records and the replaced records are zeroed.
  //   3. They are marked as removed.
  // A kill after step 1 is finished on the next open. Returns the ids that were removed.
  removeAll(choose) {
    this.writable();
    try {
      return this.removeAllOnce(choose);
    } catch (err) {
      // The list of removed objects may name objects already while the index does not say
      // so (the step was cut short). The removal is finished at once when that is possible;
      // otherwise the next writer finishes it. The caller still gets the error.
      try {
        if (!this.inTurn) this.turn(() => {});
      } catch {
        // the next writer finishes it
      }
      throw err;
    }
  }

  removeAllOnce(choose) {
    const done = this.turn(() => {
      this.flushInTurn();
      const marked = [];
      for (const id of choose()) {
        checkObjectId(id);
        const r = this.row(id);
        if (r && r.state === PRESENT && !marked.some((m) => m.id === id)) marked.push({ id, r });
      }
      const leaving = new Set(marked.map((m) => m.id));
      for (const { r } of marked) {
        for (const d of this.q('SELECT id FROM obj WHERE base = ? AND state = 1').all(r.n)) {
          const dep = idFromBytes(Buffer.from(d.id));
          if (leaving.has(dep) || this.pending.has(dep)) continue;
          const info = checkObjectId(dep);
          this.queue(dep, info.kind, info.raw, this.get(dep), null, true);
        }
      }
      this.flushInTurn();
      this.hook('dependents-stored-whole');
      for (const { id, r } of marked) {
        this.rememberRemoved(id, r.pack, r.off);
        this.markDead({ n: r.pack, off: r.off, len: r.len });
        this.q('UPDATE obj SET state = ?, base = NULL WHERE n = ?').run(LEAVING, r.n);
        this.q('DELETE FROM sim WHERE obj = ?').run(r.n);
      }
      this.hook('removal-listed');
      return marked.map((m) => m.id);
    });
    for (const id of done) this.cacheDrop(id);
    this.zeroDead();
    if (!done.length) return done;
    this.hook('marked-leaving');
    const settle = this.q('UPDATE obj SET state = 2, pack = 0, off = 0, len = 0 WHERE id = ? AND state = 3');
    for (const id of done) settle.run(idToBytes(id));
    return done;
  }

  list() {
    this.flush();
    return this.q('SELECT id, raw FROM obj WHERE state = 1 ORDER BY id').all().map((r) => ({ id: idFromBytes(Buffer.from(r.id)), size: r.raw }));
  }

  stats() {
    this.flush();
    const o = this.q('SELECT COUNT(*) AS n, COALESCE(SUM(raw), 0) AS raw FROM obj WHERE state = 1').get();
    const p = this.q('SELECT COALESCE(SUM(size), 0) AS size, COUNT(*) AS n FROM packs').get();
    return { objects: o.n, rawBytes: o.raw, storedBytes: p.size, packs: p.n };
  }

  // Reads every object and checks it. Returns { ok, objects, bad: [{ id, why }] }.
  verify() {
    this.flush();
    const bad = [];
    let objects = 0;
    for (const row of this.q('SELECT id FROM obj WHERE state = 1 ORDER BY pack, off').all()) {
      const id = idFromBytes(Buffer.from(row.id));
      objects += 1;
      this.cacheDrop(id);
      try {
        if (!this.get(id)) bad.push({ id, why: 'missing' });
      } catch (err) {
        bad.push({ id, why: err.message });
      }
    }
    return { ok: bad.length === 0, objects, bad };
  }

  // Clean-up of unreferenced bytes. isLive(id) says whether something still refers to the object.
  // An object is removed only when it is not live AND was stored (or stored again) at least
  // minAge clean-up rounds ago, so bytes that a writer has stored but not yet referred to are
  // never taken away under it. A pack file that holds removable bytes is written again
  // without them: the kept objects move to a new pack, the old pack is renamed ".gone",
  // the index forgets it, and the file is deleted.
  // Returns { removed, keptYoung, packsRewritten, bytesBefore, bytesAfter }.
  sweep(isLive, { minAge = 1 } = {}) {
    this.writable();
    this.flush();
    this.turn(() => {});
    this.zeroDead();
    const epoch = this.epoch();
    const bytesBefore = this.stats().storedBytes;
    let removed = 0;
    let keptYoung = 0;
    let packsRewritten = 0;
    for (const pack of this.q('SELECT n, size FROM packs ORDER BY n').all()) {
      const outcome = this.turn(() => {
        const still = this.q('SELECT size FROM packs WHERE n = ?').get(pack.n);
        if (!still) return { dropped: 0, young: 0, rewritten: 0 };
        const tail = this.q('SELECT n FROM packs ORDER BY n DESC LIMIT 1').get();
        // A pack with an object that another writer is just removing is left for the next round.
        if (this.q('SELECT COUNT(*) AS n FROM obj WHERE pack = ? AND state = 3').get(pack.n).n) return { dropped: 0, young: 0, rewritten: 0 };
        const rows = this.q('SELECT id, len, born FROM obj WHERE pack = ? AND state = 1 ORDER BY off').all(pack.n);
        const keep = [];
        const drop = [];
        let young = 0;
        let liveBytes = MAGIC.length;
        for (const r of rows) {
          const id = idFromBytes(Buffer.from(r.id));
          const live = isLive(id);
          if (!live && r.born <= epoch - minAge) {
            drop.push(id);
            continue;
          }
          if (!live) young += 1;
          keep.push(id);
          liveBytes += r.len;
        }
        // Rewrite when something can be dropped, or when a quarter of an older pack is dead space.
        const worth = drop.length > 0 || (pack.n !== tail.n && still.size - liveBytes > still.size / 4);
        if (!worth) return { dropped: 0, young, rewritten: 0 };
        const dropSet = new Set(drop);
        this.retire = pack.n;
        try {
          // Whatever is stored elsewhere as a difference from a dropped object becomes whole.
          for (const id of drop) {
            const r = this.row(id);
            for (const d of this.q('SELECT id FROM obj WHERE base = ? AND state = 1 AND pack != ?').all(r.n, pack.n)) {
              const dep = idFromBytes(Buffer.from(d.id));
              const info = checkObjectId(dep);
              this.queue(dep, info.kind, info.raw, this.get(dep), null, true);
            }
          }
          // The kept objects move to a newer pack.
          for (const id of keep) {
            const base = this.baseOf(id);
            const info = checkObjectId(id);
            this.queue(id, info.kind, info.raw, this.get(id), base && !dropSet.has(base) ? base : null, true);
          }
          this.flushInTurn();
        } finally {
          this.retire = null;
        }
        // From here on the old pack is not a pack any more. A kill after the rename is
        // finished by the next writer (catchUp).
        this.closeFd(pack.n);
        fs.renameSync(path.join(this.packDir, packName(pack.n)), path.join(this.packDir, goneName(pack.n)));
        this.hook('pack-renamed-gone');
        for (const id of drop) this.cacheDrop(id);
        this.q('DELETE FROM sim WHERE obj IN (SELECT n FROM obj WHERE pack = ?)').run(pack.n);
        this.q('DELETE FROM obj WHERE pack = ?').run(pack.n);
        this.q('DELETE FROM packs WHERE n = ?').run(pack.n);
        this.q('DELETE FROM dead WHERE pack = ?').run(pack.n);
        return { dropped: drop.length, young, rewritten: 1 };
      });
      keptYoung += outcome.young;
      if (!outcome.rewritten) continue;
      this.hook('pack-forgotten');
      fs.rmSync(path.join(this.packDir, goneName(pack.n)), { force: true });
      removed += outcome.dropped;
      packsRewritten += 1;
    }
    this.zeroDead();
    this.q('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run('epoch', Buffer.from(String(epoch + 1)));
    return { removed, keptYoung, packsRewritten, bytesBefore, bytesAfter: this.stats().storedBytes };
  }

  // For tests: what a kill does. Every handle is dropped at once; nothing is flushed or rolled back by us.
  crash() {
    for (const fd of this.fds.values()) {
      try {
        fs.closeSync(fd);
      } catch {
        // already closed
      }
    }
    this.fds.clear();
    this.stmts.clear();
    this.pending.clear();
    this.pendingSim.clear();
    this.afterTurn = [];
    this.cache.clear();
    this.cacheBytes = 0;
    this.pendingBytes = 0;
    this.inTurn = false;
    try {
      this.db?.close();
    } catch {
      // already closed
    }
    this.db = null;
  }

  close() {
    if (!this.db) return;
    try {
      if (!this.readOnly) this.flush();
    } finally {
      for (const fd of this.fds.values()) fs.closeSync(fd);
      this.fds.clear();
      this.stmts.clear();
      this.db.close();
      this.db = null;
    }
  }
}
