// The change record ("change", format 1). It is thin: it holds only what a person or a tool
// decided. Nothing that can be worked out from it (folder listings, functions, links found
// by a reader, indexes) is ever inside its hashed bytes.
//
//   [ 1,
//     parents,   list of change ids (33 bytes each): none = the first change, one = a normal
//                change, more = a merge. The files of a change are those of its first parent
//                with the entries below applied.
//     author,    the id of the registered key that made it (33 bytes)           who
//     time,      milliseconds since 1970, given by the author's machine         when
//     reason,    the id of the content that holds the reason text (33 bytes)    why
//     entries,   the changed files, sorted by path bytes, each path once:
//                  [path]            the file was deleted
//                  [path, hash]      a file with this content
//                  [path, hash, 1]   the same, marked executable
//                  [path, hash, 2]   a symbolic link; the content is where it points
//                  [path, hash, 3]   a link to a commit of another repository (a Git submodule)
//     extra ]    a map with only the keys that are needed (see EXTRA_KEYS)
//
// The id of a change is the hash of these bytes. The same record gives the same id on
// every machine, for ever.

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idOf, idToBytes } from '../base/hash.mjs';
import { byBytes, splitPath } from '../base/paths.mjs';

export const CHANGE_FORMAT = 1;

export const MODES = Object.freeze({ file: 0, exec: 1, link: 2, gitlink: 3 });
const MODE_NAMES = ['file', 'exec', 'link', 'gitlink'];

// What may stand in "extra". Each is something a person or tool decided.
//   p  the proposal this change landed from (id)
//   a  the approvals that let it land: list of vote ids
//   s  signatures on the final version: list of [key id, signature bytes]
//   t  tags: list of short texts
//   r  rename records: list of [from path, to path]
//   l  hand-made links: list of [from path, relation, to path]
//   c  the label: [class, list of source texts]
//   g  the head of the Git commit this change was imported from (content id)
//   o  the change this one was built on, when it landed on top of a newer one (change id)
//   k  the kind of landing, when it was not a plain one (short text)
//
// Every key has one strict form. A list is never empty (the key is left out instead) and
// never holds the same item twice, so one meaning has one byte string. Nothing but the
// forms below can be stored: no free map, no nested data.
const idField = (domain) => ({ enc: (v) => idToBytes(v, domain), dec: (v) => idFromBytes(v, domain) });
const text = (max) => (v) => typeof v === 'string' && v.length > 0 && v.length <= max;
const same = { enc: (v) => v, dec: (v) => v };
// A list that is not empty, whose items pass `item`, and that holds no item twice.
const listOf = (item) => (v) => Array.isArray(v) && v.length > 0 && v.every(item) && new Set(v.map((x) => JSON.stringify(x))).size === v.length;
const pair = (n, item) => (p) => Array.isArray(p) && p.length === n && p.every(item);
const isSig = (p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && p[1] instanceof Uint8Array && p[1].length === 64;
const EXTRA_KEYS = {
  p: idField('proposal'),
  a: { enc: (v) => v.map((id) => idToBytes(id, 'record')), dec: (v) => v.map((b) => idFromBytes(b, 'record')), ok: listOf((x) => typeof x === 'string') },
  s: { enc: (v) => v.map(([key, sig]) => [idToBytes(key, 'key'), Buffer.from(sig)]), dec: (v) => v.map((p) => [idFromBytes(p[0], 'key'), p[1]]), ok: (v) => Array.isArray(v) && v.length > 0 && v.every(isSig) && new Set(v.map((p) => p[0])).size === v.length },
  t: { ...same, ok: listOf(text(200)) },
  r: { ...same, ok: listOf(pair(2, text(4096))) },
  l: { ...same, ok: listOf(pair(3, text(4096))) },
  c: { ...same, ok: (v) => Array.isArray(v) && v.length === 2 && text(20)(v[0]) && Array.isArray(v[1]) && v[1].every(text(400)) && new Set(v[1]).size === v[1].length },
  g: idField('content'),
  o: idField('change'),
  k: { ...same, ok: text(40) },
};

function bad(why) {
  fail('BAD_ENCODING', `not a valid change record: ${why}`);
}

// change: { parents, author, time, reason, entries: [{ path, mode?, hash? }], extra? }
// An entry without hash is a delete. mode is 'file' (default), 'exec', 'link' or 'gitlink'.
export function encodeChange(change) {
  if (!change.author) bad('author is required');
  if (!change.reason) bad('reason is required');
  if (!Array.isArray(change.entries)) bad('entries must be a list');
  const entries = [...change.entries].sort((a, b) => byBytes(a.path, b.path));
  const rows = [];
  let last = null;
  for (const e of entries) {
    splitPath(e.path);
    if (e.path === last) fail('BAD_PATH', `the path "${e.path}" is in the change twice`);
    last = e.path;
    if (!e.hash) {
      if (e.mode && e.mode !== 'file') bad(`the delete of "${e.path}" names a mode; a delete has none`);
      rows.push([e.path]);
    } else {
      const mode = MODES[e.mode || 'file'];
      if (mode === undefined) bad(`unknown mode ${e.mode}`);
      rows.push(mode ? [e.path, idToBytes(e.hash, 'content'), mode] : [e.path, idToBytes(e.hash, 'content')]);
    }
  }
  if (!Number.isSafeInteger(change.time) || change.time < 0) bad('the time must be a whole number of milliseconds');
  if (!Array.isArray(change.parents) || new Set(change.parents).size !== change.parents.length) bad('the parents must be a list with no change named twice');
  const extra = {};
  for (const [k, v] of Object.entries(change.extra || {})) {
    if (v === undefined) continue;
    const spec = EXTRA_KEYS[k];
    if (!spec) bad(`unknown extra key ${k}`);
    if (spec.ok && !spec.ok(v)) bad(`extra key ${k} has a wrong value`);
    try {
      extra[k] = spec.enc(v);
    } catch (err) {
      bad(`extra key ${k} has a wrong value: ${err.message}`);
    }
  }
  const bytes = encode([CHANGE_FORMAT, change.parents.map((p) => idToBytes(p, 'change')), idToBytes(change.author, 'key'), change.time, idToBytes(change.reason, 'content'), rows, extra]);
  return { id: idOf('change', bytes), bytes };
}

export function decodeChange(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 7) bad('it must be a list of seven parts');
  const [format, parents, author, time, reason, rows, extraRaw] = v;
  if (format !== CHANGE_FORMAT) {
    if (Number.isInteger(format) && format > CHANGE_FORMAT) fail('BAD_FORMAT', `a change record has format ${format}; this program reads up to ${CHANGE_FORMAT}`);
    bad('unknown format');
  }
  if (!Array.isArray(parents) || !Array.isArray(rows) || !Number.isSafeInteger(time) || time < 0) bad('wrong part types');
  if (extraRaw === null || typeof extraRaw !== 'object' || Array.isArray(extraRaw) || extraRaw instanceof Uint8Array) bad('extra must be a map');
  const entries = [];
  let last = null;
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 1 || row.length > 3) bad('a file entry has the wrong shape');
    const path = row[0];
    try {
      splitPath(path);
    } catch (err) {
      bad(err.message);
    }
    if (last !== null && byBytes(last, path) >= 0) bad('file entries are not sorted, or a path is there twice');
    last = path;
    if (row.length === 1) entries.push({ path });
    else {
      const mode = row.length === 3 ? row[2] : 0;
      if (row.length === 3 && (!Number.isInteger(mode) || mode < 1 || mode > 3)) bad('a file entry has an unknown mode');
      entries.push({ path, mode: MODE_NAMES[mode], hash: idFromBytes(row[1], 'content') });
    }
  }
  const extra = {};
  for (const [k, raw] of Object.entries(extraRaw)) {
    const spec = EXTRA_KEYS[k];
    if (!spec) bad(`unknown extra key ${k}`);
    let value;
    try {
      value = spec.dec(raw);
    } catch {
      bad(`extra key ${k} has a wrong value`);
    }
    if (spec.ok && !spec.ok(value)) bad(`extra key ${k} has a wrong value`);
    extra[k] = value;
  }
  const parentIds = parents.map((p) => idFromBytes(p, 'change'));
  if (new Set(parentIds).size !== parentIds.length) bad('a parent is named twice');
  const change = {
    id: idOf('change', bytes),
    parents: parentIds,
    author: idFromBytes(author, 'key'),
    time,
    reason: idFromBytes(reason, 'content'),
    entries,
    extra,
  };
  // The last word: what was read, written again, must give exactly the bytes that were read.
  // So no byte string with anything extra in it (a third item in a pair, a map where a list
  // belongs) can ever stand for a change, and one change has one byte string.
  let again;
  try {
    again = encodeChange(change).bytes;
  } catch (err) {
    bad(err.message);
  }
  if (!again.equals(bytes)) bad('it is not in its one strict form');
  return change;
}

// Every content id a change refers to (the reason, the files, a Git head).
export function contentsOf(change) {
  const out = [change.reason];
  for (const e of change.entries) if (e.hash) out.push(e.hash);
  if (change.extra.g) out.push(change.extra.g);
  return out;
}
