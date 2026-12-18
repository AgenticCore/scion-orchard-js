// Refs: named pointers to the newest change of a line of work, and the log of their moves.
// This file only reads. A ref is moved by landing.mjs, which only the door may use.
//
//   ref value ("ref", format 1):   encode([target change id or null, number of moves so far])
//   move record ("move", format 1): encode([1, ref, to, kind, who or null, time or null])
//
// Every move of every ref is one row in the log "moves", in a hash chain. So the whole
// history of where each line pointed can be replayed and checked.

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';

export const REF_FORMAT = 1;
export const MOVE_FORMAT = 1;

// land: a new change landed.  forward: moved ahead to a change that exists already.
// undo / redo: one step back / forward again.  create, drop: a side line begins or ends.
export const MOVE_KINDS = Object.freeze(['land', 'forward', 'undo', 'redo', 'create', 'drop', 'import']);

const PART_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// A ref name: parts of letters, digits, dot, dash, underscore, joined by "/". For example
// "main", "side/ann/fix-login", "git/v1.2".
export function checkRefName(name) {
  if (typeof name !== 'string' || name.length === 0 || name.length > 200) fail('USAGE', 'a line name is 1 to 200 characters');
  for (const part of name.split('/')) {
    // A part ending in ".lock" collides with the lock files that Git-compatible backends
    // write beside a ref file while they update it, so it is refused here.
    if (!PART_RE.test(part) || part.includes('..') || part.endsWith('.') || part.endsWith('.lock')) fail('USAGE', `"${name}" is not a valid line name`);
  }
  return name;
}

const optId = (id, domain) => (id ? idToBytes(id, domain) : null);
const optFrom = (bytes, domain) => (bytes ? idFromBytes(bytes, domain) : null);

export function encodeRef(target, moves) {
  return encode([optId(target, 'change'), moves]);
}

export function decodeRef(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 2) fail('DAMAGED', 'a ref value is not readable');
  return { target: optFrom(v[0], 'change'), moves: v[1] };
}

// A move record is thin, like the change record: it holds only what cannot be worked out.
//   - Where the line came from is not stored: it is where the move before left it.
//   - For a landing (kind "land" or "import"), who and when are not stored either: they are
//     the author and the time of the change that landed.
const LANDINGS = ['land', 'import'];

export function encodeMove(m) {
  if (!MOVE_KINDS.includes(m.kind)) fail('FAULT', `unknown kind of ref move: ${m.kind}`);
  const landing = LANDINGS.includes(m.kind);
  return encode([MOVE_FORMAT, checkRefName(m.ref), optId(m.to, 'change'), m.kind, landing ? null : idToBytes(m.who, 'key'), landing ? null : m.time]);
}

// { ref, to, kind, who, time }; who and time are null for a landing (see movesOf).
export function decodeMove(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 6) fail('DAMAGED', 'a ref move is not readable');
  if (v[0] > MOVE_FORMAT) fail('BAD_FORMAT', `a ref move has format ${v[0]}`);
  return { ref: v[1], to: optFrom(v[2], 'change'), kind: v[3], who: v[4] ? idFromBytes(v[4], 'key') : null, time: v[5] };
}

// { name, target, moves, ver } or null. ver is what a compare-and-swap must name.
export function readRef(store, name) {
  checkRefName(name);
  const row = store.records.get('refs', name);
  if (!row) return null;
  return { name, ...decodeRef(row.value), ver: row.ver };
}

export function listRefs(store, prefix = '') {
  return store.records.keys('refs', prefix).map((row) => ({ name: row.key, ...decodeRef(row.value), ver: row.ver }));
}

// Every move of one line, oldest first: { seq, ref, from, to, who, time, kind }, with what a
// move record leaves out filled in.
export function movesOf(store, name) {
  checkRefName(name);
  let from = null;
  return store.records.find('moves', name).map((row) => {
    const m = decodeMove(row.body);
    const out = { seq: row.seq, ref: m.ref, from, to: m.to, who: m.who, time: m.time, kind: m.kind };
    if (LANDINGS.includes(m.kind) && m.to) {
      const c = store.change(m.to);
      if (c) {
        out.who = c.author;
        out.time = c.time;
      }
    }
    from = m.to;
    return out;
  });
}

// The id of the change a name stands for: a line name, or a change id itself.
export function resolve(store, nameOrId) {
  if (typeof nameOrId === 'string' && /^c_[0-9a-f]{64}$/.test(nameOrId)) {
    if (!store.change(nameOrId)) fail('UNKNOWN', `there is no change ${nameOrId}`);
    return nameOrId;
  }
  const ref = readRef(store, nameOrId);
  if (!ref || !ref.target) fail('UNKNOWN', `there is no line named "${nameOrId}"`);
  return ref.target;
}

// True when `ancestor` is `change` itself or is reached from it through first parents.
export function isOnLine(store, change, ancestor) {
  let cur = change;
  while (cur) {
    if (cur === ancestor) return true;
    const c = store.change(cur);
    if (!c) fail('UNKNOWN', `there is no change ${cur}`);
    cur = c.parents[0] || null;
  }
  return false;
}
