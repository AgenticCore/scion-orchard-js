// History: reading a project at any past point.
//
// Nothing here changes anything. A "point" is a change: named by its id, by a line (its
// newest change), by a named version, or by a line and a moment (the change the line
// pointed to then).

import { decode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idOf } from '../base/hash.mjs';
import { viewOf } from '../door/local-view.mjs';
import { show } from '../truth/gate.mjs';
import { grayOf } from '../truth/gray.mjs';
import { shownPersonOf } from '../truth/imports.mjs';
import { releaseOf } from '../truth/labels.mjs';
import { resolveAny } from '../truth/named.mjs';
import { movesOf } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';

// Every version a person names here (a line name, a named version or a change id) is looked
// up by the one lookup of the program (truth/named.mjs resolveAny), as "checkout --at" does.
const resolve = resolveAny;

// The change a line pointed to at a moment, or after a given number of its moves.
//   when: { time } (milliseconds) or { move } (the number of a move of this line, 1 = its first)
// Returns the change id, or null when the line did not exist (or was ended) then.
export function headAt(store, ref, when) {
  const moves = movesOf(store, ref);
  if (!moves.length) fail('UNKNOWN', `there is no line named "${ref}"`);
  let head = null;
  let n = 0;
  for (const m of moves) {
    n += 1;
    if (when.move !== undefined && n > when.move) break;
    if (when.time !== undefined && m.time !== null && m.time > when.time) break;
    head = m.to;
  }
  return head;
}

// The changes of a line, newest first.
//   at: a line name, a named version or a change id. opts.limit: how many (default 50).
//   opts.all: false (default): the main path only, from each change to the FIRST change it
//             was built on (Git's "--first-parent"). A merge is one change there; the
//             changes it brought in from the merged line are not listed.
//             true: every change of the line's history, also those that came in through
//             merged lines, in the order Git's "rev-list" gives them: newest first by the
//             time of the change (for a change from Git: its committer time), a change
//             never before one that is built on it when the times are in order, and for the
//             same time the one found first.
// Each: { change, parents, author, person, time, reason, files, kind, builtOn, approvals,
// label, imported, folder }. person: the person of the key that signed (for an imported
// change: the importer). imported: the old Git author and date as written, "imported, not
// proved" (gitAuthorOf), or null. folder: the short name of the working folder the change
// came from (its tag "folder:<name>"), or null.
const folderOf = (c) => {
  const t = (c.extra.t || []).find((x) => typeof x === 'string' && x.startsWith('folder:'));
  return t ? t.slice('folder:'.length) : null;
};

function labelView(store, register, c) {
  const [cls, sources] = c.extra.c;
  const r = c.extra.p ? releaseOf(store, c.extra.p) : null;
  return { cls, sources: [...sources], released: r ? { by: register.personOf(r.by), time: r.time, why: r.why } : null };
}

export function history(store, at, opts = {}) {
  const limit = opts.limit || 50;
  const register = registerOf(store);
  // Of the files of a change, only those the reader of this computer may read are counted
  // (door/local-view.mjs; the open view counts them all).
  const view = viewOf(store);
  const out = [];
  const walk = opts.all ? allChanges(store, resolve(store, at)) : firstParents(store, resolve(store, at));
  // (The limit is asked after each change, so that no change after the last one shown is read.)
  for (const c of out.length < limit ? walk : []) {
    const key = register.get(c.author);
    const reason = show(store, c.reason); // a reason is content: one that was hidden shows as the placeholder
    out.push({
      change: c.id,
      parents: c.parents,
      author: c.author,
      person: key ? key.person : null,
      name: key ? key.name : null,
      time: c.time,
      reason: reason.bytes ? reason.bytes.toString('utf8') : null,
      files: view.guarded ? view.keep(c.entries).length : c.entries.length,
      kind: c.extra.k || null,
      builtOn: c.extra.o || null,
      approvals: (c.extra.a || []).length,
      // What the change was made from, and who released it for this store.
      label: c.extra.c ? labelView(store, register, c) : null,
      imported: gitAuthorOf(store, c.id),
      folder: folderOf(c),
    });
    if (out.length >= limit) break;
  }
  return out;
}

function changeIn(store, id) {
  const c = store.change(id);
  if (!c) fail('DAMAGED', `the change ${id} is named by the history and is not in the store`);
  return c;
}

// The main path from a change: it, then the first change each was built on.
function* firstParents(store, head) {
  for (let cur = head; cur; ) {
    const c = changeIn(store, cur);
    yield c;
    cur = c.parents[0] || null;
  }
}

// The time a change is ordered by when the whole history is listed: for a change that came
// from a Git commit its committer time as written (so the order is Git's), else its own.
function orderTimeOf(store, c) {
  const text = gitHeadText(store, c);
  if (text !== null) {
    for (const line of text.split('\n')) {
      if (line === '') break;
      const m = /^committer .* (\d+) [+-]\d{4}$/.exec(line);
      if (m) return Number(m[1]) * 1000;
    }
  }
  return c.time;
}

// Max-heap ordered by time (newest first). Equal-time items come out in insertion order
// (FIFO) — the _seq tiebreaker replicates the behaviour of the original sorted-array queue.
class TimeHeap {
  constructor() {
    this._data = [];
    this._seq = 0;
  }
  get length() {
    return this._data.length;
  }
  push(item) {
    this._data.push({ item, t: item.t, _seq: this._seq++ });
    this._bubbleUp(this._data.length - 1);
  }
  shift() {
    const top = this._data[0].item;
    const last = this._data.pop();
    if (this._data.length > 0) {
      this._data[0] = last;
      this._sinkDown(0);
    }
    return top;
  }
  // Returns true when a should be above b in the heap (higher t, or same t and earlier seq).
  _above(a, b) {
    return a.t > b.t || (a.t === b.t && a._seq < b._seq);
  }
  _bubbleUp(i) {
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this._above(this._data[i], this._data[p])) break;
      [this._data[p], this._data[i]] = [this._data[i], this._data[p]];
      i = p;
    }
  }
  _sinkDown(i) {
    const n = this._data.length;
    for (;;) {
      let best = i;
      const l = 2 * i + 1;
      const r = 2 * i + 2;
      if (l < n && this._above(this._data[l], this._data[best])) best = l;
      if (r < n && this._above(this._data[r], this._data[best])) best = r;
      if (best === i) break;
      [this._data[best], this._data[i]] = [this._data[i], this._data[best]];
      i = best;
    }
  }
}

// Every change of the history of a change, as Git's "rev-list" walks it: a priority queue
// ordered by time, newest first (for the same time: first in, first out); the newest is
// taken, and the changes it was built on that were not seen yet go into the queue, in their
// order. Uses a max-heap for O(n log n) instead of the O(n²) sorted-array approach.
function* allChanges(store, head) {
  if (!head) return;
  const seen = new Set([head]);
  const first = changeIn(store, head);
  const queue = new TimeHeap();
  queue.push({ c: first, t: orderTimeOf(store, first) });
  while (queue.length) {
    const { c } = queue.shift();
    yield c;
    for (const p of c.parents) {
      if (seen.has(p)) continue;
      seen.add(p);
      const pc = changeIn(store, p);
      queue.push({ c: pc, t: orderTimeOf(store, pc) });
    }
  }
}

// How many changes the history of a line holds: { main: on the main path (what "history"
// shows by default), all: every change of its history, also what merged lines brought in }.
// all - main changes came in through merged lines. complete: false when a change of the
// history is not in this store (then the counts are of what is there, and nothing fails:
// the counts only add a line to a list).
export function historyCounts(store, at) {
  const head = resolve(store, at);
  let complete = true;
  const parentsOf = (id) => {
    const c = store.change(id);
    if (!c) complete = false;
    return c ? c.parents : [];
  };
  let main = 0;
  for (let cur = head; cur; cur = parentsOf(cur)[0] || null) main += 1;
  const seen = new Set();
  const todo = head ? [head] : [];
  while (todo.length) {
    const id = todo.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    todo.push(...parentsOf(id));
  }
  return { main, all: seen.size, complete };
}

// The files of the project at a point: [{ path, mode, hash }], sorted by path.
// under: only this folder (or this one file).
export function filesAt(store, at, under = '') {
  return viewOf(store).keep([...store.trees.list(store.rootOf(resolve(store, at)), under)]);
}

// One file at a point: { mode, hash, state, bytes }, or null when it was not there.
// state: 'ok', or 'hidden' / 'purged' (bytes is then the placeholder), or 'missing'.
export function fileAt(store, at, path) {
  // Judged before anything about the file is said, also that it is not there.
  viewOf(store).file(path);
  const e = store.trees.get(store.rootOf(resolve(store, at)), path);
  if (!e || e.mode === 'dir') return null;
  const shown = show(store, e.hash);
  return { mode: e.mode, hash: e.hash, state: shown.state, bytes: shown.bytes };
}

// The colours of a line, as a view (nothing of it is stored): every file the line knows.
//   yellow  a live file
//   red     a deleted file: kept, with who deleted it, when and why
//   gray    a file whose content was hidden or purged (live or deleted): never shown
// (Green, an older version of a file, is in versionsOf. Blue, a part inside a file, comes
// with the graph.)
// Returns [{ path, colour, change, person, time, why }], sorted by path. For a red file,
// change, person, time and why are those of the change that deleted it.
export function colours(store, at) {
  const register = registerOf(store);
  const head = resolve(store, at);
  const out = new Map();
  const info = (c) => {
    const key = register.get(c.author);
    const reason = show(store, c.reason);
    return { change: c.id, person: key ? key.person : null, time: c.time, why: reason.bytes ? reason.bytes.toString('utf8') : null };
  };
  for (let cur = head; cur; ) {
    const c = store.change(cur);
    for (const e of c.entries) {
      const have = out.get(e.path);
      if (!have) out.set(e.path, { path: e.path, colour: e.hash ? (grayOf(store, e.hash) ? 'gray' : 'yellow') : 'red', ...info(c), last: e.hash || null });
      else if (have.colour === 'red' && !have.last && e.hash) {
        // The last version the deleted file had: when that was hidden, the file is gray.
        have.last = e.hash;
        if (grayOf(store, e.hash)) have.colour = 'gray';
      }
    }
    cur = c.parents[0] || null;
  }
  return viewOf(store).keep([...out.values()].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0)).map(({ last, ...rest }) => rest));
}

// Every version one file had on a line, newest first:
// [{ change, colour, hash, person, time, why }] with colour yellow (the live version),
// green (an older version), red (the point where it was deleted), gray (a hidden version).
export function versionsOf(store, at, path) {
  viewOf(store).file(path);
  const register = registerOf(store);
  const out = [];
  for (let cur = resolve(store, at); cur; ) {
    const c = store.change(cur);
    const e = c.entries.find((x) => x.path === path);
    if (e) {
      const key = register.get(c.author);
      const reason = show(store, c.reason);
      const colour = !e.hash ? 'red' : grayOf(store, e.hash) ? 'gray' : out.length === 0 ? 'yellow' : 'green';
      out.push({ change: c.id, colour, hash: e.hash || null, person: key ? key.person : null, time: c.time, why: reason.bytes ? reason.bytes.toString('utf8') : null });
    }
    cur = c.parents[0] || null;
  }
  return out;
}

// What changed between two points: [{ path, before, after }] (each { mode, hash } or null), sorted by path.
export function changedBetween(store, from, to) {
  const a = from ? store.rootOf(resolve(store, from)) : null;
  const b = to ? store.rootOf(resolve(store, to)) : null;
  return viewOf(store).keep([...store.trees.diff(a, b)].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0)));
}

// ── The old Git author of an imported change ──
//
// A change that came from a Git commit keeps the commit's own words as its Git head (a
// content, extra "g"; the format is in doors/git/origin.mjs: encode([1, format, rest,
// modes]), rest = the bytes of the commit after its tree and parent lines). Its author line
// is what the old Git history says: shown "as written, imported, not proved". It gives no
// right and no vote, and it is never a person word of this store (the importer's key signed
// the change; that is the signer).
// (This file reads the Git head itself, because the working folder may not import the Git
// door. The Git door completes the import record and the matches of old Git authors to
// builders; it can take this function over or put its own in its place.)
// Returns { author: 'Name <mail>' as written, time (ms), zone ('+0200'), note, matched } or
// null when the change carries no Git head, or its head is hidden or not readable.
// matched: the person word that confirmed this old name as theirs (truth/imports.mjs, package
// 2.2e), or null. It changes only the name shown (the note says it): no right, no vote.
export const IMPORTED_NOTE = 'as written, imported, not proved';

// The words of the Git commit a change came from, after its tree and parent lines (its
// author, committer and message), or null when the change has no readable Git head.
function gitHeadText(store, c) {
  if (!c.extra.g) return null;
  const s = show(store, c.extra.g);
  if (s.state !== 'ok') return null;
  let v;
  try {
    v = decode(s.bytes);
  } catch {
    return null;
  }
  if (!Array.isArray(v) || !(v[2] instanceof Uint8Array)) return null;
  return Buffer.from(v[2]).toString('utf8');
}
export function gitAuthorOf(store, changeId) {
  const c = store.change(changeId);
  const text = c ? gitHeadText(store, c) : null;
  if (text === null) return null;
  for (const line of text.split('\n')) {
    if (line === '') break;
    const m = /^author (.*) (\d+) ([+-]\d{4})$/.exec(line);
    if (m) {
      const matched = shownPersonOf(store, idOf('content', Buffer.from(m[1].trim(), 'utf8')));
      return { author: m[1], time: Number(m[2]) * 1000, zone: m[3], note: matched ? `${IMPORTED_NOTE}; confirmed by ${matched} as their own name` : IMPORTED_NOTE, matched };
    }
  }
  return null;
}

// A summary of the changes per person: on a line, or between two versions.
//   at    a change id, a line name or a named version: the newest change counted
//   opts.from  a change id: counting stops there (that change itself is not counted); it
//              must be in the first-parent history of "at"
// Walks first parents, as the history does. A change imported from Git is counted under its
// old Git author as written (marked "imported"); a key that is not in the register is shown
// by its key id, "name removed".
// Returns { at, from, changes, rows: [{ who, kind: 'person' | 'imported' | 'unknown', changes,
//           first, last, note? }] } sorted by the number of changes, most first.
export function historySummary(store, at, opts = {}) {
  const register = registerOf(store);
  const head = resolve(store, at);
  const stop = opts.from ? resolve(store, opts.from) : null;
  const rows = new Map();
  let total = 0;
  let reached = stop === null;
  for (let cur = head; cur; ) {
    if (cur === stop) {
      reached = true;
      break;
    }
    const c = store.change(cur);
    if (!c) fail('DAMAGED', `the change ${cur} is named by the history and is not in the store`);
    const imported = gitAuthorOf(store, c.id);
    const key = register.get(c.author);
    const who = imported ? imported.author : key ? key.person : c.author;
    const kind = imported ? 'imported' : key ? 'person' : 'unknown';
    const id = `${kind}:${who}`;
    const time = imported ? imported.time : c.time;
    let row = rows.get(id);
    if (!row) {
      row = { who, kind, changes: 0, first: time, last: time };
      if (kind === 'imported') row.note = IMPORTED_NOTE;
      if (kind === 'unknown') row.note = 'name removed';
      rows.set(id, row);
    }
    row.changes += 1;
    if (time < row.first) row.first = time;
    if (time > row.last) row.last = time;
    total += 1;
    cur = c.parents[0] || null;
  }
  if (!reached) fail('USAGE', `${opts.from} is not in the history of ${at} (its first parents); give a change of that history`);
  const list = [...rows.values()].sort((x, y) => y.changes - x.changes || (x.who < y.who ? -1 : x.who > y.who ? 1 : 0));
  return { at, from: opts.from || null, changes: total, rows: list };
}
