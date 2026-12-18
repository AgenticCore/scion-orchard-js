// The default records store: one SQLite file, using the SQLite that is built into Node.
// It keeps the records-store contract of contract.mjs.
//
// Rows of a log are never changed or removed: the database itself refuses UPDATE and DELETE on them.
//
// Format 1, the stored form of the key of a LOG row (column log_rows.key):
//   - a key whose text is an id, /^[a-z]_[0-9a-f]{64}$/ (for example "c_" + 64 hex digits), is
//     stored as 35 bytes: the letter, 0x5f ("_"), 0xff, then the 32 raw bytes of the hex digits;
//   - every other key is stored as its UTF-8 bytes.
//   A stored key of exactly 35 bytes whose third byte is 0xff is read back as the id text (the
//   letter, "_", lower-case hex); anything else is read as UTF-8. 0xff never occurs in well-formed
//   UTF-8 (and keys must be well-formed text), so the two forms can never be confused.
//   Callers never see the short form: same text keys in, same text keys out, same order. The
//   chain of a log is worked out over the TEXT key, so chains and ids do not depend on it.
// Keys of map rows (map_rows.key) are always stored as their UTF-8 bytes.

import fs from 'node:fs';
import path from 'node:path';
import { OrchardError, fail } from '../base/errors.mjs';
import { ZERO_CHAIN, chainNext } from '../base/hash.mjs';
import { checkName, keyBytes, prefixEnd } from './contract.mjs';
import { isBusy, openSqlite } from './sqlite-util.mjs';

export const RECORDS_SQLITE_FORMAT = 1;

const ID_KEY = /^[a-z]_[0-9a-f]{64}$/;
const SHORT_LEN = 35;
// A stored log key in the short form (SQL, on the column key).
const IS_SHORT = `(length(key) = ${SHORT_LEN} AND substr(key, 3, 1) = x'ff')`;

// The stored bytes of a log key (see the top of this file).
export function encodeLogKey(key) {
  const kb = keyBytes(key);
  if (!ID_KEY.test(key)) return kb;
  return Buffer.concat([Buffer.from([key.charCodeAt(0), 0x5f, 0xff]), Buffer.from(key.slice(2), 'hex')]);
}

// The text key of stored log key bytes.
export function decodeLogKey(stored) {
  const b = Buffer.from(stored);
  if (b.length === SHORT_LEN && b[2] === 0xff) return `${String.fromCharCode(b[0])}_${b.subarray(3).toString('hex')}`;
  return b.toString('utf8');
}

// The range [lo, hi) of stored short-form keys whose text form starts with keyPrefix, or null
// when no short-form key can start with it. hi null = no upper bound.
function shortRange(keyPrefix) {
  if (keyPrefix === '') return { lo: Buffer.alloc(0), hi: null };
  const letter = keyPrefix.charCodeAt(0);
  if (letter < 0x61 || letter > 0x7a) return null;
  if (keyPrefix.length === 1) {
    const lo = Buffer.from([letter, 0x5f, 0xff]);
    return { lo, hi: prefixEnd(lo) };
  }
  if (keyPrefix[1] !== '_') return null;
  const hex = keyPrefix.slice(2);
  if (hex.length > 64 || !/^[0-9a-f]*$/.test(hex)) return null;
  const head = Buffer.concat([Buffer.from([letter, 0x5f, 0xff]), Buffer.from(hex.slice(0, hex.length - (hex.length % 2)), 'hex')]);
  if (hex.length % 2 === 0) return { lo: head, hi: prefixEnd(head) };
  const nibble = parseInt(hex.at(-1), 16) << 4;
  return { lo: Buffer.concat([head, Buffer.from([nibble])]), hi: prefixEnd(Buffer.concat([head, Buffer.from([nibble | 0x0f])])) };
}

export const RECORDS_SCHEMA = [
  'CREATE TABLE meta (k TEXT PRIMARY KEY, v BLOB NOT NULL) WITHOUT ROWID',
  'CREATE TABLE log_rows (log TEXT NOT NULL, seq INTEGER NOT NULL, key BLOB NOT NULL, body BLOB NOT NULL, chain BLOB NOT NULL, PRIMARY KEY (log, seq)) WITHOUT ROWID',
  'CREATE INDEX log_rows_by_key ON log_rows (log, key, seq)',
  'CREATE TABLE map_rows (map TEXT NOT NULL, key BLOB NOT NULL, value BLOB NOT NULL, ver INTEGER NOT NULL, PRIMARY KEY (map, key)) WITHOUT ROWID',
  "CREATE TRIGGER log_rows_no_update BEFORE UPDATE ON log_rows BEGIN SELECT RAISE(ABORT, 'a log row is never changed'); END",
  "CREATE TRIGGER log_rows_no_delete BEFORE DELETE ON log_rows BEGIN SELECT RAISE(ABORT, 'a log row is never removed'); END",
];

function translate(err) {
  if (err instanceof OrchardError) return err;
  if (isBusy(err)) return new OrchardError('BUSY', 'another writer holds the records store');
  if (err && /readonly|read-only/i.test(String(err.message))) return new OrchardError('READ_ONLY', 'the records store is open read-only');
  if (err && /malformed|not a database|corrupt/i.test(String(err.message))) return new OrchardError('DAMAGED', `the records store is damaged: ${err.message}`);
  return err;
}

export class SqliteRecords {
  // opts: { create, readOnly, immutable, sync: 'full' | 'normal', busyMs, faultHook }
  constructor(file, opts = {}) {
    this.file = file;
    this.readOnly = Boolean(opts.readOnly);
    this.inTx = false;
    this.calm = null; // the memory of a steady stretch (steady below), or null
    this.stmts = new Map();
    this.hook = opts.faultHook || (() => {});
    // ":memory:" gives a store that lives only as long as this handle (used for worked-out data
    // when a store is open read-only).
    const exists = file !== ':memory:' && fs.existsSync(file);
    if (file === ':memory:') opts = { ...opts, create: true };
    if (!exists && !opts.create) fail('NO_STORE', `there is no records store at ${file}`);
    if (exists && opts.create) fail('EXISTS', `a records store exists already at ${file}`);
    if (!exists && file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      this.db = openSqlite(file, { readOnly: this.readOnly, immutable: Boolean(opts.immutable) });
      this.db.exec(`PRAGMA busy_timeout = ${Number(opts.busyMs ?? 15000)}`);
      if (!this.readOnly) {
        this.db.exec('PRAGMA journal_mode = WAL');
        this.db.exec(`PRAGMA synchronous = ${opts.sync === 'normal' ? 'NORMAL' : 'FULL'}`);
        this.db.exec('PRAGMA secure_delete = ON');
      }
      if (!exists) {
        this.db.exec('BEGIN IMMEDIATE');
        for (const sql of RECORDS_SCHEMA) this.db.exec(sql);
        this.db.prepare('INSERT INTO meta (k, v) VALUES (?, ?)').run('format', Buffer.from(String(RECORDS_SQLITE_FORMAT)));
        this.db.exec('COMMIT');
      }
      const row = this.db.prepare('SELECT v FROM meta WHERE k = ?').get('format');
      this.format = row ? Number(Buffer.from(row.v).toString()) : NaN;
    } catch (err) {
      try {
        this.db?.close();
      } catch {
        // already closed
      }
      const known = translate(err);
      if (known instanceof OrchardError) throw known;
      fail('DAMAGED', `the records store at ${file} cannot be opened: ${err.message}`);
    }
    if (!Number.isInteger(this.format) || this.format < 1) {
      this.db.close();
      fail('DAMAGED', `the records store at ${file} has no format number`);
    }
    if (this.format > RECORDS_SQLITE_FORMAT) {
      this.db.close();
      fail('BAD_FORMAT', `the records store has format ${this.format}; this program reads up to ${RECORDS_SQLITE_FORMAT}`);
    }
  }

  info() {
    return { backend: 'sqlite', format: this.format, readOnly: this.readOnly };
  }

  q(sql) {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  run(fn) {
    try {
      return fn();
    } catch (err) {
      throw translate(err);
    }
  }

  write(fn) {
    if (this.readOnly) fail('READ_ONLY', 'the records store is open read-only');
    this.unsettle();
    try {
      if (this.inTx) return this.run(fn);
      return this.transaction(fn);
    } finally {
      this.unsettle();
    }
  }

  // A STEADY STRETCH: steady(fn) runs fn, and while it runs, head(log) and get(map, key) give
  // the answer they gave the first time in the stretch, without asking the database again.
  // For many decisions in a row that read the same few rows and write nothing (the one read
  // check deciding a list: door/reading.mjs filter). Every write of this handle forgets what
  // was kept, before and after it, so a stretch never answers with what this handle itself
  // changed. A write of ANOTHER program during the stretch is seen after the stretch: the
  // decisions of one stretch all stand on one moment of the store, as if they were made at
  // once. A stretch inside a stretch is the same stretch.
  steady(fn) {
    if (this.calm) return fn();
    this.calm = { heads: new Map(), gets: new Map() };
    try {
      return fn();
    } finally {
      this.calm = null;
    }
  }

  unsettle() {
    if (!this.calm) return;
    this.calm.heads.clear();
    this.calm.gets.clear();
  }

  transaction(fn) {
    try {
      return this.#transaction(fn);
    } finally {
      // What a steady stretch kept may be old now (steady above).
      this.unsettle();
    }
  }

  #transaction(fn) {
    if (this.readOnly) fail('READ_ONLY', 'the records store is open read-only');
    if (this.inTx) fail('FAULT', 'a transaction is already open');
    if (this.inSnapshot) fail('FAULT', 'a transaction cannot begin inside a snapshot');
    this.unsettle();
    this.run(() => this.db.exec('BEGIN IMMEDIATE'));
    this.inTx = true;
    let out;
    try {
      out = fn();
      // The work of a transaction must be finished when fn returns. A function that hands back
      // a promise would go on writing after the commit, so it is refused and undone.
      if (out && typeof out.then === 'function') {
        Promise.resolve(out).catch(() => {});
        fail('FAULT', 'a transaction cannot wait for a promise; do the work without await');
      }
    } catch (err) {
      this.inTx = false;
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // the database rolled back by itself
      }
      throw translate(err);
    }
    this.inTx = false;
    try {
      this.hook('before-commit');
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // nothing to roll back
      }
      throw translate(err);
    }
    return out;
  }

  // Runs fn with one unchanging view of the store: every read inside sees the same moment,
  // whatever other writers commit meanwhile. It does not keep writers out.
  snapshot(fn) {
    if (this.inTx || this.inSnapshot) return fn();
    this.run(() => this.db.exec('BEGIN'));
    this.inSnapshot = true;
    let out;
    try {
      out = fn();
      // The same guard as transaction(): if fn hands back a promise its work runs after the
      // COMMIT below, outside the snapshot window. Refuse it early so the caller hears a
      // clear error rather than silently reading stale or mixed data.
      if (out && typeof out.then === 'function') {
        Promise.resolve(out).catch(() => {});
        fail('FAULT', 'a snapshot cannot wait for a promise; do the work without await');
      }
    } finally {
      this.inSnapshot = false;
      try {
        this.db.exec('COMMIT');
      } catch {
        // the handle was closed meanwhile
      }
    }
    return out;
  }

  static row(r) {
    return { seq: r.seq, key: decodeLogKey(r.key), body: Buffer.from(r.body), chain: Buffer.from(r.chain) };
  }

  append(log, key, body) {
    checkName(log);
    const kb = encodeLogKey(key);
    if (!(body instanceof Uint8Array)) fail('FAULT', 'a log body must be bytes');
    return this.write(() => {
      const head = this.head(log);
      const seq = head.seq + 1;
      const chain = chainNext(head.chain, log, seq, key, body);
      this.q('INSERT INTO log_rows (log, seq, key, body, chain) VALUES (?, ?, ?, ?, ?)').run(log, seq, kb, body, chain);
      return { seq, chain };
    });
  }

  head(log) {
    checkName(log);
    const kept = this.calm ? this.calm.heads.get(log) : undefined;
    if (kept) return { seq: kept.seq, chain: Buffer.from(kept.chain) };
    const r = this.run(() => this.q('SELECT seq, chain FROM log_rows WHERE log = ? ORDER BY seq DESC LIMIT 1').get(log));
    const out = r ? { seq: r.seq, chain: Buffer.from(r.chain) } : { seq: 0, chain: ZERO_CHAIN };
    if (this.calm) this.calm.heads.set(log, { seq: out.seq, chain: Buffer.from(out.chain) });
    return out;
  }

  at(log, seq) {
    checkName(log);
    const r = this.run(() => this.q('SELECT seq, key, body, chain FROM log_rows WHERE log = ? AND seq = ?').get(log, seq));
    return r ? SqliteRecords.row(r) : null;
  }

  find(log, key) {
    checkName(log);
    const kb = encodeLogKey(key);
    return this.run(() => this.q('SELECT seq, key, body, chain FROM log_rows WHERE log = ? AND key = ? ORDER BY seq').all(log, kb)).map(SqliteRecords.row);
  }

  last(log, key) {
    checkName(log);
    const kb = encodeLogKey(key);
    const r = this.run(() => this.q('SELECT seq, key, body, chain FROM log_rows WHERE log = ? AND key = ? ORDER BY seq DESC LIMIT 1').get(log, kb));
    return r ? SqliteRecords.row(r) : null;
  }

  range(log, afterSeq, limit) {
    checkName(log);
    return this.run(() => this.q('SELECT seq, key, body, chain FROM log_rows WHERE log = ? AND seq > ? ORDER BY seq LIMIT ?').all(log, afterSeq, limit)).map(SqliteRecords.row);
  }

  // Rows whose text key starts with keyPrefix, sorted by the bytes of the text key, then seq.
  // Plain keys and short-form keys sort apart on disk, so both ranges are read (each cut to the
  // limit, which is enough for the merged first rows), merged in text order, then cut again.
  prefix(log, keyPrefix, limit = Infinity) {
    checkName(log);
    const lim = Number.isFinite(limit) ? limit : -1;
    const pick = (lo, hi, form) => (hi
      ? this.run(() => this.q(`SELECT seq, key, body, chain FROM log_rows WHERE log = ? AND key >= ? AND key < ? AND ${form} ORDER BY key, seq LIMIT ?`).all(log, lo, hi, lim))
      : this.run(() => this.q(`SELECT seq, key, body, chain FROM log_rows WHERE log = ? AND key >= ? AND ${form} ORDER BY key, seq LIMIT ?`).all(log, lo, lim)));
    const lo = Buffer.from(keyPrefix, 'utf8');
    const rows = pick(lo, prefixEnd(lo), `NOT ${IS_SHORT}`).map(SqliteRecords.row);
    const short = shortRange(keyPrefix);
    if (!short) return rows;
    const ids = pick(short.lo, short.hi, IS_SHORT).map(SqliteRecords.row);
    if (ids.length === 0) return rows;
    const all = rows.concat(ids).map((r) => ({ r, kb: Buffer.from(r.key, 'utf8') }));
    all.sort((a, b) => Buffer.compare(a.kb, b.kb) || a.r.seq - b.r.seq);
    const out = all.map((x) => x.r);
    return lim < 0 ? out : out.slice(0, lim);
  }

  logs() {
    return this.run(() => this.q('SELECT DISTINCT log FROM log_rows ORDER BY log').all()).map((r) => r.log);
  }

  get(map, key) {
    checkName(map);
    const at = this.calm ? `${map}\u0000${key}` : null;
    if (at !== null && this.calm.gets.has(at)) {
      const kept = this.calm.gets.get(at);
      return kept ? { value: Buffer.from(kept.value), ver: kept.ver } : null;
    }
    const r = this.run(() => this.q('SELECT value, ver FROM map_rows WHERE map = ? AND key = ?').get(map, Buffer.from(String(key), 'utf8')));
    const out = r ? { value: Buffer.from(r.value), ver: r.ver } : null;
    if (at !== null) this.calm.gets.set(at, out ? { value: Buffer.from(out.value), ver: out.ver } : null);
    return out;
  }

  set(map, key, value, expect) {
    checkName(map);
    const kb = keyBytes(key);
    if (!(value instanceof Uint8Array)) fail('FAULT', 'a map value must be bytes');
    return this.write(() => {
      const row = this.q('SELECT ver FROM map_rows WHERE map = ? AND key = ?').get(map, kb);
      const have = row ? row.ver : 0;
      if (expect !== undefined && expect !== have) fail('CAS', `${map}/${key} is at version ${have}, not ${expect}`);
      const ver = have + 1;
      this.q('INSERT INTO map_rows (map, key, value, ver) VALUES (?, ?, ?, ?) ON CONFLICT (map, key) DO UPDATE SET value = excluded.value, ver = excluded.ver').run(map, kb, value, ver);
      return ver;
    });
  }

  del(map, key, expect) {
    checkName(map);
    const kb = Buffer.from(String(key), 'utf8');
    return this.write(() => {
      const row = this.q('SELECT ver FROM map_rows WHERE map = ? AND key = ?').get(map, kb);
      const have = row ? row.ver : 0;
      if (expect !== undefined && expect !== have) fail('CAS', `${map}/${key} is at version ${have}, not ${expect}`);
      if (!row) return false;
      this.q('DELETE FROM map_rows WHERE map = ? AND key = ?').run(map, kb);
      return true;
    });
  }

  keys(map, prefix = '', limit = Infinity) {
    checkName(map);
    const lo = Buffer.from(prefix, 'utf8');
    const hi = prefixEnd(lo);
    const lim = Number.isFinite(limit) ? limit : -1;
    const rows = hi
      ? this.run(() => this.q('SELECT key, value, ver FROM map_rows WHERE map = ? AND key >= ? AND key < ? ORDER BY key LIMIT ?').all(map, lo, hi, lim))
      : this.run(() => this.q('SELECT key, value, ver FROM map_rows WHERE map = ? AND key >= ? ORDER BY key LIMIT ?').all(map, lo, lim));
    return rows.map((r) => ({ key: Buffer.from(r.key).toString('utf8'), value: Buffer.from(r.value), ver: r.ver }));
  }

  // Deletes every row of one map in one statement (the build of the graph empties its maps
  // so). The same as deleting the rows one by one, without reading them first.
  clearMap(map) {
    checkName(map);
    return this.write(() => this.q('DELETE FROM map_rows WHERE map = ?').run(map).changes);
  }

  // THE SETTINGS OF A LARGE WRITE FROM NOTHING (the knowledge graph built again, in
  // derived.sqlite only). On: the write-ahead log is not copied into the file every few MiB
  // (wal_autocheckpoint 0), and rows deleted meanwhile are not overwritten with zeros
  // (secure_delete off: what is deleted then is what the same build wrote a moment before).
  // Off: the usual settings come back and the whole log is copied in at once. Never inside a
  // transaction; the records of the truth never use it.
  bulkWrite(on) {
    if (this.readOnly) fail('READ_ONLY', 'the records store is open read-only');
    if (this.inTx) fail('FAULT', 'the settings of a large write change outside a transaction only');
    this.run(() => {
      if (on) {
        this.db.exec('PRAGMA wal_autocheckpoint = 0');
        this.db.exec('PRAGMA secure_delete = OFF');
      } else {
        this.db.exec('PRAGMA secure_delete = ON');
        this.db.exec('PRAGMA wal_autocheckpoint = 1000');
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      }
    });
  }

  // A number that changes when ANOTHER connection changed the database since this one last
  // looked (SQLite's data_version); this connection's own writes leave it as it is.
  dataVersion() {
    return this.run(() => this.q('PRAGMA data_version').get().data_version);
  }

  maps() {
    return this.run(() => this.q('SELECT DISTINCT map FROM map_rows ORDER BY map').all()).map((r) => r.map);
  }

  verifyLog(log) {
    checkName(log);
    let prev = ZERO_CHAIN;
    let count = 0;
    let want = 1;
    for (const r of this.run(() => this.q('SELECT seq, key, body, chain FROM log_rows WHERE log = ? ORDER BY seq').iterate(log))) {
      count += 1;
      const key = decodeLogKey(r.key);
      const chain = chainNext(prev, log, r.seq, key, Buffer.from(r.body));
      if (r.seq !== want || !chain.equals(Buffer.from(r.chain))) {
        const total = this.q('SELECT COUNT(*) AS n FROM log_rows WHERE log = ?').get(log).n;
        return { ok: false, count: total, badSeq: r.seq };
      }
      prev = chain;
      want += 1;
    }
    return { ok: true, count };
  }

  // Moves everything from the write-ahead file into the main file. Used before a backup and after a hide.
  settle() {
    if (!this.readOnly && !this.inTx) this.run(() => this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'));
  }

  // For tests: what a kill does. The handle is dropped at once; no rollback or commit is sent by us.
  crash() {
    this.stmts.clear();
    this.inTx = false;
    try {
      this.db?.close();
    } catch {
      // already closed
    }
    this.db = null;
  }

  close() {
    if (!this.db) return;
    this.stmts.clear();
    try {
      if (this.inTx) this.db.exec('ROLLBACK');
    } catch {
      // nothing to roll back
    }
    this.db.close();
    this.db = null;
  }
}
