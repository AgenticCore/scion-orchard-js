// One store: one repository of one kind of truth, with its own records, files and rules.
//
// On disk a store is a folder:
//   store.json       which storage backends it uses, and its id (never changes)
//   records.sqlite   the truth records: change records, refs, moves, and later votes, keys, rules, logs
//   files/           the file contents
//   derived.sqlite   everything worked out from the truth (folder listings, indexes).
//                    It may be deleted at any time; it is built again from the truth.
//
// The first record of a store ("store", format 1) says what it is:
//   encode([1, name, class, owner public key, time, 16 random bytes])
// Its hash is the id of the store. It is written once and never changes. The random bytes
// make the id of every new store its own, even when two stores are made with the same name
// by the same owner in the same moment: a signature made for one store is then never good
// in another. (A copy of a store keeps its first record, and so its id.)

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idOf } from '../base/hash.mjs';
import { ContentStore } from '../storage/content.mjs';
import { DEFAULT_BACKENDS, openFiles, openRecords } from '../storage/open.mjs';
import { decodeChange } from './change.mjs';
import { finishGray } from './gray.mjs';
import { FILES_METHODS } from '../storage/contract.mjs';
import { LANDING_LOGS, LANDING_MAPS, landingRuns } from './landing-pass.mjs';
import { setWriters } from './record-writer.mjs';
import { lostContent, pendingHold, unexplained } from './repair.mjs';
import { readRoot, Trees, writeRoot } from './tree.mjs';
import { verifyStore } from './verify.mjs';

export const STORE_FORMAT = 1;
// The layout of derived.sqlite. It is not a stored format of the truth: when it changes, the
// derived store is simply emptied and built again. "2": folder listings as differences.
// "3": short keys for folder listings and roots. "4": shorter keys for folder listings.
const DERIVED_LAYOUT = '4';
export const CLASSES = Object.freeze(['code', 'internal', 'notes']);
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,99}$/;

export function encodeGenesis({ name, cls, owner, time, nonce }) {
  if (!(nonce instanceof Uint8Array) || nonce.length !== 16) fail('USAGE', 'the first record of a store needs 16 random bytes');
  if (typeof name !== 'string' || !NAME_RE.test(name)) fail('USAGE', 'a store name is 1 to 100 letters, digits, spaces, dots, dashes or underscores');
  if (!CLASSES.includes(cls)) fail('USAGE', `the class of a store is one of: ${CLASSES.join(', ')}`);
  if (!(owner instanceof Uint8Array) || owner.length !== 32) fail('USAGE', 'the owner of a store is a 32-byte public key');
  if (!Number.isSafeInteger(time) || time < 0) fail('USAGE', 'the time must be a whole number of milliseconds');
  const bytes = encode([STORE_FORMAT, name, cls, Buffer.from(owner), time, Buffer.from(nonce)]);
  return { id: idOf('record', bytes), bytes };
}

export function decodeGenesis(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 6) fail('DAMAGED', 'the first record of the store is not readable');
  if (v[0] > STORE_FORMAT) fail('BAD_FORMAT', `the store has format ${v[0]}; this program reads up to ${STORE_FORMAT}`);
  return { format: v[0], name: v[1], cls: v[2], owner: v[3], time: v[4], nonce: v[5] };
}

// What a store hands out is fixed when it is opened: nothing on it can be put in the place
// of something else afterwards (the object is frozen), what it remembers is private, and
// its parts are fronts that read. The handles that write are in record-writer.mjs.
// (What the store remembered — the rules in force, the register of keys, the owed reviews —
// would otherwise be plain properties that any code could set.)
const READS = ['info', 'snapshot', 'steady', 'head', 'at', 'find', 'last', 'range', 'prefix', 'logs', 'get', 'keys', 'maps', 'verifyLog', 'settle'];
const WRITES = ['transaction', 'append', 'set', 'del'];
// What the build of the knowledge graph also asks of the worked-out data, through the
// handle only the store itself holds (graph/build.mjs): a map emptied in one statement, the
// mark of another program's writes, and the settings of a large write from nothing.
const DERIVED_BUILD = ['clearMap', 'dataVersion', 'bulkWrite'];
const FILE_READS = FILES_METHODS.filter((m) => !['remove', 'removeAll', 'close'].includes(m));
// The methods of a class, without the class itself (which its prototype also names).
const methodsOf = (cls) => Object.getOwnPropertyNames(cls.prototype).filter((m) => cls.prototype[m] !== cls);

export class Store {
  #changes = new Map();
  #marker = null;
  #backends;
  #derived;
  #genesis;
  #content;

  // backends: { records, derived, files } as the storage layer opened them.
  // watch: for tests (see openStore, hooks.calls).
  constructor(dir, { id, genesis, readOnly, damaged, backends, watch = null, replica = false }) {
    this.dir = dir;
    this.id = id;
    // True for a clone: a copy of a server's store (initReplica).
    this.replica = Boolean(replica);
    this.readOnly = readOnly;
    this.damaged = damaged ? Object.freeze([...damaged]) : null;
    this.#genesis = genesis;
    this.#backends = backends;
    const front = (part, backend, methods, more) => frontOf(backend, methods, more, watch && ((method, when, args) => watch(part, method, when, args)));
    this.#derived = front('derived', backends.derived, [...READS, ...WRITES, ...DERIVED_BUILD]);
    const content = new ContentStore(front('files', backends.files, FILES_METHODS.filter((m) => m !== 'close')));
    const no = (why) => Object.fromEntries(WRITES.map((m) => [m, () => fail('FAULT', why)]));
    this.records = front('records', backends.records, READS, no('the records of a store are written only through the door'));
    this.derived = front('derived', backends.derived, READS, no('the worked-out data of a store is written only by the store itself'));
    this.files = front('files', backends.files, [...FILE_READS, 'verify']);
    // A clone fills on demand: a content that is asked for and is not here is
    // fetched from the server first, by the fetcher the command line set (setFetcher).
    // "Is it here" (has, state, missingParts) stays an answer about this machine.
    const filled = (name) => (id, ...rest) => {
      // A content signed as lost that is not here is refused with
      // DAMAGED, every time: the hole is never covered over. (Its bytes, when they are here
      // and damaged, are refused by their hash anyway.)
      if (lostContent(this, id) && content.missingParts(id).length) fail('DAMAGED', `the content ${id} was signed as lost: no proven copy of it exists`);
      this.fill([id]);
      return content[name](id, ...rest);
    };
    this.#content = content;
    this.content = front('content', content, methodsOf(ContentStore).filter((m) => m !== 'remove'), { get: filled('get'), read: filled('read'), writeFile: filled('writeFile') });
    this.trees = frontOf(new Trees(this.#derived), methodsOf(Trees));
    const writer = () => front('records', backends.records, [...READS, 'transaction'], guards(backends.records, this));
    setWriters(this, readOnly ? { derived: this.#derived } : { records: writer(), derived: this.#derived, content: front('content', content, methodsOf(ContentStore)) });
    Object.freeze(this);
  }

  // What the first record of the store says. (A fresh copy each time: nothing the caller
  // does to it changes what the store knows.)
  get genesis() {
    const g = this.#genesis;
    return Object.freeze({ ...g, owner: Buffer.from(g.owner), nonce: Buffer.from(g.nonce) });
  }

  // The decoded change record with this id, or null.
  change(id) {
    let c = this.#changes.get(id);
    if (c) return c;
    const row = this.records.last('changes', id);
    if (!row) return null;
    c = decodeChange(row.body);
    if (c.id !== id) fail('DAMAGED', `change ${id} does not hash to its id`);
    // It is remembered and handed to every asker: nobody may change what the next one gets.
    // All the way down: a list inside a list as well (the pairs of a rename, the sources of a label).
    const freeze = (part) => {
      if (!part || typeof part !== 'object' || part instanceof Uint8Array || Object.isFrozen(part)) return;
      for (const inner of Object.values(part)) freeze(inner);
      Object.freeze(part);
    };
    freeze(c);
    // Evict the oldest entry when the cache is full (LRU-like: Map preserves insertion order).
    // Clearing the whole cache at once creates a "cache storm" of 2000 misses; evicting one at
    // a time keeps the hit rate stable.
    if (this.#changes.size >= 2000) this.#changes.delete(this.#changes.keys().next().value);
    this.#changes.set(id, c);
    return c;
  }

  // The root folder listing of the project as it is at a change (null = no files).
  // Worked out from the change records and remembered in the derived store.
  rootOf(changeId) {
    if (!changeId) return null;
    const todo = [];
    let cur = changeId;
    let root = null;
    while (cur) {
      const known = readRoot(this.#derived, cur);
      if (known !== undefined) {
        root = known;
        break;
      }
      const c = this.change(cur);
      if (!c) fail('UNKNOWN', `there is no change ${cur}`);
      todo.push(c);
      cur = c.parents[0] || null;
    }
    while (todo.length) {
      // Many steps at once are one write to the derived store.
      const batch = todo.splice(-Math.min(todo.length, 200)).reverse();
      const work = () => {
        for (const c of batch) {
          root = this.trees.apply(root, c.entries);
          writeRoot(this.#derived, c.id, root);
        }
      };
      this.#derived.transaction(work);
    }
    return root;
  }

  flush() {
    this.files.flush();
  }

  // Brings the contents with these ids onto this machine, in ONE batched request, when the
  // store is a clone and they are not here yet. Returns how many were asked for. On a store
  // that is no clone (or with no fetcher set) it does nothing: what is not here is not here.
  // where (optional): Map content id -> { change, path }, the place the caller found the
  // content at. It is handed to the fetcher as it is, so that the server can judge the
  // content at that path (a restricted folder that is read through a share is found only
  // by its path).
  fill(ids, where) {
    const fetch = fetchers.get(this);
    if (!fetch) return 0;
    const lack = [];
    const seen = new Set();
    for (const id of ids) {
      if (!id || seen.has(id)) continue;
      seen.add(id);
      if (this.#content.missingParts(id).length) lack.push(id);
    }
    if (lack.length) fetch(lack, where instanceof Map ? where : null);
    return lack.length;
  }

  // Leaves the mark that a writer has this store open (see below).
  leaveMarker() {
    if (this.readOnly || this.#marker) return;
    const folder = path.join(this.dir, 'open');
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `${process.pid}-${randomBytes(6).toString('hex')}`);
    fs.writeFileSync(file, '');
    liveMarkers.add(file);
    this.#marker = file;
  }

  close() {
    if (this.#marker) {
      fs.rmSync(this.#marker, { force: true });
      liveMarkers.delete(this.#marker);
      this.#marker = null;
    }
    const b = this.#backends;
    for (const part of [b.files, b.records, b.derived]) {
      try {
        part.close();
      } catch {
        // one part failing to close must not keep the others open
      }
    }
  }

  // For tests: what a kill does to every handle of the store. The "open" mark stays behind,
  // as it does when a real process dies.
  crash() {
    if (this.#marker) liveMarkers.delete(this.#marker);
    this.#marker = null;
    const b = this.#backends;
    for (const part of [b.files, b.records, b.derived]) part.crash?.();
  }
}

// ── The "open" mark ─────────────────────────────────────────────────────────
// A writer leaves a small file in <store>/open while it has the store open and removes it
// when it closes. A mark whose writer is gone means a writer died. The next writer then
// verifies the records before it does anything else. If they do not verify, the store opens
// read-only and says so (store.damaged): damage is found and contained, never built upon.

const liveMarkers = new Set(); // marks of handles that are open in this process

// The fetcher of a clone: fetch(ids) brings contents from the server into this store, or
// throws. It is set by the command line when it opens a clone (the truth layer knows no
// network). Kept here, not on the store, so that no other code can put another in its place
// by looking at the store.
const fetchers = new WeakMap();
export function setFetcher(store, fn) {
  if (typeof fn === 'function') fetchers.set(store, fn);
  else fetchers.delete(store);
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function staleMarkers(dir) {
  const folder = path.join(dir, 'open');
  if (!fs.existsSync(folder)) return [];
  const stale = [];
  for (const name of fs.readdirSync(folder)) {
    const file = path.join(folder, name);
    if (liveMarkers.has(file)) continue;
    const pid = Number(name.split('-')[0]);
    if (pid === process.pid || !processIsAlive(pid)) stale.push(file);
  }
  return stale;
}

function readStoreFile(dir) {
  const file = path.join(dir, 'store.json');
  if (!fs.existsSync(file)) fail('NO_STORE', `there is no store in ${dir}`);
  let info;
  try {
    info = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    fail('DAMAGED', `${file} is not readable`);
  }
  if (!Number.isInteger(info.format) || info.format < 1) fail('DAMAGED', `${file} has no format number`);
  if (info.format > STORE_FORMAT) fail('BAD_FORMAT', `the store has format ${info.format}; this program reads up to ${STORE_FORMAT}`);
  return info;
}

// Makes a new, empty store. The folder must not hold one already.
//   opts: { name, cls, owner (32-byte public key), time, sync, backends }
export function initStore(dir, opts) {
  if (fs.existsSync(path.join(dir, 'store.json'))) fail('EXISTS', `a store exists already in ${dir}`);
  const genesis = encodeGenesis({ ...opts, nonce: opts.nonce || randomBytes(16) });
  const backends = { ...DEFAULT_BACKENDS, ...(opts.backends || {}) };
  fs.mkdirSync(dir, { recursive: true });
  const records = openRecords(backends.records, dir, 'records', { create: true, sync: opts.sync });
  const files = openFiles(backends.files, dir, { create: true, sync: opts.sync });
  records.append('genesis', genesis.id, genesis.bytes);
  records.close();
  files.close();
  // store.json is written last: a folder without it is not a store yet.
  fs.writeFileSync(path.join(dir, 'store.json'), `${JSON.stringify({ format: STORE_FORMAT, id: genesis.id, records: backends.records, files: backends.files }, null, 2)}\n`);
  return openStore(dir, { sync: opts.sync });
}

// Makes the folder of a copy of a server's store (a clone): the same first
// record, so the same id, and nothing else yet. The records are brought in afterwards, row
// by row, by truth/replica.mjs. The folder must not hold a store already.
//   opts: { id, genesis: the bytes of the first record as the server sent them, sync, backends }
export function initReplica(dir, opts) {
  if (fs.existsSync(path.join(dir, 'store.json'))) fail('EXISTS', `a store exists already in ${dir}`);
  if (!(opts.genesis instanceof Uint8Array) || idOf('record', opts.genesis) !== opts.id) fail('DAMAGED', 'the first record the server sent does not hash to the id of the store');
  decodeGenesis(opts.genesis);
  const backends = { ...DEFAULT_BACKENDS, ...(opts.backends || {}) };
  fs.mkdirSync(dir, { recursive: true });
  const records = openRecords(backends.records, dir, 'records', { create: true, sync: opts.sync });
  const files = openFiles(backends.files, dir, { create: true, sync: opts.sync });
  records.append('genesis', opts.id, Buffer.from(opts.genesis));
  records.close();
  files.close();
  fs.writeFileSync(path.join(dir, 'store.json'), `${JSON.stringify({ format: STORE_FORMAT, id: opts.id, records: backends.records, files: backends.files, replica: true }, null, 2)}\n`);
  return openStore(dir, { sync: opts.sync });
}

// Opens a store. opts: { readOnly, immutable, sync, hooks: { records, files, calls }, repairing }
//   repairing  open for writing although a repair holds the store read-only
//   hooks      for tests that kill the writer at a chosen step or make one call fail:
//              records and files are told the inner steps of the two backends;
//              calls(part, method, when, args) is told every call through the store
//              (part: 'records' | 'derived' | 'files' | 'content'; when: 'before' | 'after').
//   readOnly   the handle changes nothing; it sees what writers commit meanwhile.
//   immutable  with readOnly, for a store nobody can be writing to (a backup): nothing at
//              all is written into the folder. Never beside a live writer.
// A store whose records do not verify after a writer died comes back read-only, with the
// problems in store.damaged.
export function openStore(dir, opts = {}) {
  const info = readStoreFile(dir);
  const readOnly = Boolean(opts.readOnly);
  const immutable = readOnly && Boolean(opts.immutable);
  const hooks = opts.hooks || {};
  // A hook is told the name of a step and nothing else. It is never called as a method of
  // a backend. (A hook written as a plain function would otherwise be handed the backend
  // itself as "this", and with it the database.)
  const detached = (fn) => (typeof fn === 'function' ? (where) => void fn(String(where)) : undefined);
  const calls = hooks.calls;
  // It is shown copies of what a call was given, never the things themselves. (Otherwise
  // the hook would get the real list and the real bytes, and could put other bytes in the
  // place of a record while it was being written.)
  const shown = (v, depth = 0) => {
    if (v instanceof Uint8Array) return Buffer.from(v);
    if (typeof v === 'function') return '(a function)';
    if (!v || typeof v !== 'object' || depth > 4) return v && typeof v === 'object' ? '(more)' : v;
    if (Array.isArray(v)) return v.map((x) => shown(x, depth + 1));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shown(x, depth + 1)]));
  };
  const watchCalls = typeof calls === 'function' ? (part, method, when, args) => void calls(String(part), String(method), String(when), shown(args)) : null;
  const records = openRecords(info.records, dir, 'records', { readOnly, immutable, sync: opts.sync, faultHook: detached(hooks.records) });
  let files;
  let derived;
  try {
    files = openFiles(info.files, dir, { readOnly, immutable, sync: opts.sync, faultHook: detached(hooks.files) });
    const row = records.at('genesis', 1);
    if (!row || row.key !== info.id || idOf('record', row.body) !== info.id) fail('DAMAGED', 'the first record of the store does not match store.json');
    decodeGenesis(row.body);
    const derivedFile = path.join(dir, 'derived.sqlite');
    if (readOnly) {
      // A read-only open writes nothing: worked-out data is kept in memory when it is not on disk.
      derived = fs.existsSync(derivedFile) ? openRecords(info.records, dir, 'derived', { readOnly: true, immutable }) : openRecords(info.records, dir, ':memory:', {});
      if (derived.info().readOnly) derived = layered(derived, openRecords(info.records, dir, ':memory:', {}));
    } else {
      derived = openRecords(info.records, dir, 'derived', { create: !fs.existsSync(derivedFile), sync: 'normal' });
      // The derived store has a private layout. One written by another layout is emptied:
      // everything in it is worked out again from the truth when it is asked for.
      const layout = derived.get('meta', 'layout');
      if (!layout || layout.value.toString() !== DERIVED_LAYOUT) {
        derived.transaction(() => {
          for (const map of derived.maps()) for (const row of derived.keys(map)) derived.del(map, row.key);
          derived.set('meta', 'layout', Buffer.from(DERIVED_LAYOUT));
        });
      }
    }
  } catch (err) {
    records.close();
    files?.close();
    derived?.close();
    throw err;
  }
  // What a store hands out is never a backend itself, only the methods of its contract.
  // (Otherwise, through store.derived and store.files the open database handles could
  // still be reached, and with them every record of the store.)
  const store = new Store(dir, {
    id: info.id,
    genesis: decodeGenesis(records.at('genesis', 1).body),
    backends: { records, derived, files },
    readOnly,
    damaged: opts.damaged || null,
    watch: watchCalls,
    replica: Boolean(info.replica),
  });
  if (readOnly) return store;
  // A hide or a purge that a killed writer left half done is finished first: the plain bytes
  // of hidden content leave the file store before anything else is done with it.
  finishGray(store);
  const stale = staleMarkers(dir);
  if (stale.length) {
    // A writer died. Look before going on. (A clone holds only the contents it fetched, so
    // the check of a whole store does not fit it; each of its rows was checked against the
    // server's chain when it came in, and what is missing is fetched again.)
    const v = info.replica ? { ok: true } : verifyStore(store);
    // (A problem that a part signed as lost explains does not hold the store;
    // verify still reports it every time, upkeep/verify.mjs.)
    const left = v.ok ? [] : unexplained(store, v.problems);
    if (left.length) {
      store.close();
      return openStore(dir, { ...opts, readOnly: true, damaged: left });
    }
    for (const file of stale) fs.rmSync(file, { force: true });
  }
  // A part damaged with no proven copy, or a repair that was cut off, keeps the store
  // read-only for everything but the repair (see
  // truth/repair.mjs). opts.repairing: the open of "orchard repair" and "orchard repair lost".
  const held = opts.repairing ? [] : pendingHold(store);
  if (held.length) {
    store.close();
    return openStore(dir, { ...opts, readOnly: true, damaged: held });
  }
  store.leaveMarker();
  return store;
}

// Only the named methods of a backend, bound to it. Whatever else the backend has for its
// own use (its database handle, a way to run a statement, its class) stays inside the
// storage layer. The front is frozen: no method of it can be put in the place of another.
// more: methods the front has on top (or in the place) of those of the backend.
// watch(method, when, args): for tests; told before every call ('before') and after it
// came back ('after'). It never gets the backend, only word of the call.
function frontOf(backend, methods, more = {}, watch = null) {
  const out = Object.create(null);
  for (const name of methods) if (typeof backend[name] === 'function') out[name] = backend[name].bind(backend);
  Object.assign(out, more);
  if (watch) {
    for (const [name, fn] of Object.entries(out)) {
      out[name] = (...args) => {
        watch(name, 'before', args);
        const result = fn(...args);
        watch(name, 'after', args);
        return result;
      };
    }
  }
  return Object.freeze(out);
}

// The ways to write of the records as the door gets them: everything, except that the
// change records, the line moves and the lines can be written only while the landing step
// runs (see landing-pass.mjs). Nothing lands another way.
function guards(records, store) {
  const need = (names, name, what) => {
    if (names.includes(name) && !landingRuns(store)) fail('FAULT', `the ${what} "${name}" is written only by the landing step, which only the door may call`);
  };
  return {
    append: (...args) => {
      need(LANDING_LOGS, args[0], 'log');
      return records.append(...args);
    },
    set: (...args) => {
      need(LANDING_MAPS, args[0], 'map');
      return records.set(...args);
    },
    del: (...args) => {
      need(LANDING_MAPS, args[0], 'map');
      return records.del(...args);
    },
  };
}

// A derived store that reads from a read-only one and keeps new worked-out data in memory.
function layered(disk, memory) {
  return {
    info: () => ({ ...disk.info(), layered: true }),
    get: (map, key) => memory.get(map, key) || disk.get(map, key),
    set: (map, key, value) => memory.set(map, key, value),
    del: (map, key) => memory.del(map, key),
    // Merge both layers so callers see keys that were written only to memory (derived/cached
    // data). Memory wins on key collision. Result is sorted by key (UTF-8 byte order).
    keys: (map, prefix, limit) => {
      const diskKeys = disk.keys(map, prefix, limit);
      const memKeys = memory.keys(map, prefix, limit);
      if (memKeys.length === 0) return diskKeys;
      const merged = new Map();
      for (const r of diskKeys) merged.set(r.key, r);
      for (const r of memKeys) merged.set(r.key, r);
      const out = [...merged.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      return limit !== undefined && Number.isFinite(Number(limit)) ? out.slice(0, Number(limit)) : out;
    },
    transaction: (fn) => memory.transaction(fn),
    snapshot: (fn) => fn(),
    close: () => {
      disk.close();
      memory.close();
    },
  };
}
