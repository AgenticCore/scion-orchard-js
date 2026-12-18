// The two storage contracts. The truth core talks to storage only through these.
// A backend that keeps these contracts is correct by definition.
//
// ── RECORDS STORE ────────────────────────────────────────────────────────────
// Holds named append-only LOGS and named small MAPS.
//
//   info()                         -> { backend, format, readOnly }
//   transaction(fn)                -> what fn returned. All writes inside happen completely or not at all.
//                                     fn throwing = nothing happened. No transaction inside a transaction.
//   snapshot(fn)                   -> what fn returned. Every read inside sees the same moment, whatever
//                                     other writers commit meanwhile. Writers are not kept out.
//   append(log, key, body)         -> { seq, chain }   seq counts 1, 2, 3… per log; a row is never changed or removed.
//   head(log)                      -> { seq, chain }   { 0, 32 zero bytes } for an empty log
//   at(log, seq)                   -> row | null       row = { seq, key, body, chain }
//   find(log, key)                 -> rows with exactly this key, oldest first
//   last(log, key)                 -> the newest row with this key | null
//   range(log, afterSeq, limit)    -> rows after afterSeq, oldest first
//   prefix(log, keyPrefix, limit)  -> rows whose key starts with keyPrefix, sorted by key bytes, then seq
//   logs()                         -> names of the logs that hold rows
//   get(map, key)                  -> { value, ver } | null
//   set(map, key, value, expect)   -> the new version. expect undefined: write anyway. expect 0: only if absent.
//                                     expect n: only if the version is n. Otherwise it throws CAS (compare-and-swap).
//   del(map, key, expect)          -> true if a row was removed; expect works as in set
//   keys(map, prefix, limit)       -> [{ key, value, ver }] sorted by key bytes
//   maps()                         -> names of the maps that hold rows
//   verifyLog(log)                 -> { ok, count, badSeq? }   recomputes the hash chain of the log
//   close()
//
// The chain of a log is fixed in src/base/hash.mjs (chainNext): every backend gives the same value.
// Names of logs and maps: a lowercase letter, then up to 40 of a-z 0-9 _ . -
// A key is text of at most 512 bytes (UTF-8). Bodies and values are bytes.
//
// ── FILE STORE ───────────────────────────────────────────────────────────────
// Holds objects by id. Three kinds of id are accepted:
//   f_…  a whole content: the id is the hash of the bytes (domain "content")
//   k_…  one piece of a large content: the id is the hash of the bytes (domain "chunk")
//   m_…  the list of pieces of a large content: stored under the hash of that content
//
//   info()               -> { backend, format, readOnly }
//   put(id, bytes, opt)  -> true if newly stored, false if it was there. Bytes that do not hash to an f_ or k_ id
//                           are refused with BAD_ID. opt.base may name an object the new one resembles.
//   get(id)              -> the bytes | null. The hash is checked on every read (DAMAGED when it fails).
//   has(id)              -> true / false
//   state(id)            -> 'present' | 'removed' | 'absent'
//   sizeOf(id)           -> length of the bytes | null
//   missing(ids)         -> those of ids that are not present ("what am I missing", in one batch)
//   remove(id)           -> true if bytes were wiped. The bytes are gone for good; the state becomes 'removed'.
//   removeAll(choose)    -> the ids that were wiped. choose() names the ids to remove; it is called while no
//                           other writer can store or remove anything, and its choice takes effect in the same
//                           step. (So "remove these pieces unless another list of pieces uses them" is safe.)
//   list()               -> [{ id, size }] of every present object, sorted by id
//   stats()              -> { objects, rawBytes, storedBytes }
//   flush()              -> after it returns, everything put so far survives a crash.
//                           If it throws, what was put since the last good flush is not stored.
//   close()
//
// Removed means wiped: after remove(id) the bytes of that object are nowhere in the store,
// not as a whole, not as a difference kept for another object, not in a left-over.
// A backend may also offer (the default one does):
//   verify()             -> { ok, objects, bad }   reads and checks every object
//   sweep(isLive, opt)   -> clean-up of objects nothing refers to
//   crash()              -> for tests only: drop every handle as a kill would

import { fail } from '../base/errors.mjs';
import { hashBytes, parseId } from '../base/hash.mjs';

export const RECORDS_METHODS = Object.freeze(['info', 'transaction', 'snapshot', 'append', 'head', 'at', 'find', 'last', 'range', 'prefix', 'logs', 'get', 'set', 'del', 'keys', 'maps', 'verifyLog', 'close']);
export const FILES_METHODS = Object.freeze(['info', 'put', 'get', 'has', 'state', 'sizeOf', 'missing', 'remove', 'removeAll', 'list', 'stats', 'flush', 'close']);

const NAME_RE = /^[a-z][a-z0-9_.-]{0,40}$/;
export const MAX_KEY_BYTES = 512;

export function checkName(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) fail('FAULT', `bad log or map name: ${String(name).slice(0, 60)}`);
  return name;
}

export function keyBytes(key) {
  if (typeof key !== 'string' || !key.isWellFormed()) fail('FAULT', 'a key must be well-formed text');
  const b = Buffer.from(key, 'utf8');
  if (b.length > MAX_KEY_BYTES) fail('FAULT', `a key must be at most ${MAX_KEY_BYTES} bytes`);
  return b;
}

// The smallest byte string that is larger than every string starting with prefix; null = no upper bound.
export function prefixEnd(prefix) {
  const b = Buffer.from(prefix);
  for (let i = b.length - 1; i >= 0; i--) {
    if (b[i] !== 0xff) {
      b[i] += 1;
      return b.subarray(0, i + 1);
    }
  }
  return null;
}

const OBJECT_DOMAINS = { content: 0, chunk: 1, manifest: 2 };

// Checks that id may live in a file store, and (for f_ and k_) that the bytes hash to it.
export function checkObjectId(id, bytes) {
  const { domain, raw } = parseId(id);
  if (!(domain in OBJECT_DOMAINS)) fail('BAD_ID', `the file store holds no ${domain}`);
  if (bytes && domain !== 'manifest' && !hashBytes(domain, bytes).equals(raw)) fail('BAD_ID', 'the bytes do not hash to their id');
  return { domain, raw, kind: OBJECT_DOMAINS[domain] };
}

export function assertBackend(store, methods, what) {
  for (const m of methods) if (typeof store[m] !== 'function') fail('FAULT', `${what} backend lacks ${m}()`);
  return store;
}
