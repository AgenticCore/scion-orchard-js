// Putting a change onto a line that has moved on.
//
// A change names the change it was built on. When the line holds newer work by the time the
// change arrives, nothing of that newer work is overwritten: the door puts the two together,
// file by file, against the change both were built on.
//
//   - A file only one side touched is taken from that side.
//   - A file both sides changed in the same way is taken once.
//   - A text file both sides changed in different places is merged by lines (merge3.mjs).
//   - Everything else is a conflict. A conflict is data: which file, which kind, and the
//     three contents (the common base, the line's, the change's) by their ids. It is never
//     resolved by the machine and never written as markers into a file. Both sides are kept.
//
// The kinds of conflict are a closed list:
//   lines          both sides changed the same lines of a text
//   add-add        both sides added a file at the same path, with different bytes
//   delete-modify  one side deleted the file, the other changed it
//   binary         both sides changed a file that is not text
//   too-large      both sides changed a text that is too large to merge by lines
//   structural     the merged files cannot stand together (a file where a folder is now;
//                  a ".json" file that no longer reads as JSON after a clean line merge;
//                  a secret-looking value that only the merged text holds)
//   no-merge       there is nothing to merge against (the change was built on a change that
//                  is not in the history of the line), or the two sides differ in the kind
//                  of the file (a link, the executable mark)
//   busy           other writers kept landing while this change was put onto the line

import { isCode } from '../base/errors.mjs';
import { idFromBytes } from '../base/hash.mjs';
import { byBytes } from '../base/paths.mjs';
import { logMemory } from '../truth/log-cache.mjs';
import { holdsHiddenText } from '../truth/marks.mjs';
import { MERGE_LIMITS, merge3 } from '../truth/merge3.mjs';
import { decodeEvent } from '../truth/proposals.mjs';
import { isOnLine } from '../truth/refs.mjs';
import { inspectSecrets } from '../truth/secrets.mjs';
import { markScanned } from './intake.mjs';

export const CONFLICT_KINDS = Object.freeze(['lines', 'add-add', 'delete-modify', 'binary', 'too-large', 'structural', 'no-merge', 'busy']);

// WHAT WAS PUT TOGETHER BEFORE. When a conflict was solved on the line and then closed, the
// closing names the line, the head of the line then, and for each solved file the version
// the proposal brought (door.mjs, solvedOnLine). Read here from the log of the proposals:
// line -> [{ head, files: Map(path -> { hash, mode } | null for a deleted file) }].
const solvedMemory = logMemory(
  'proposals',
  () => new Map(),
  (state, row) => {
    let ev;
    try {
      ev = decodeEvent(row.body);
    } catch {
      return; // a row that cannot be read is said by the check of the store, not here
    }
    const t = ev.kind === 'withdraw' && ev.data ? ev.data.together : null;
    if (!t || typeof t.ref !== 'string' || !t.head || !Array.isArray(t.files)) return;
    try {
      const files = new Map(t.files.map(([p, hash, mode]) => [p, hash ? { hash: idFromBytes(hash, 'content'), mode: mode || 'file' } : null]));
      if (!state.has(t.ref)) state.set(t.ref, []);
      state.get(t.ref).push({ head: idFromBytes(t.head, 'change'), files });
    } catch {
      // a record that does not read is passed over: the change is then put together as before
    }
  },
);

// The versions of files that were put together with the line of `head` after the change the
// packet was built on: path -> [versions]. Counted only when the line still holds the head
// of that closing (it was not moved back past it), and the packet was built on a change
// before it (a packet built on the line after the solution has the solution in its base).
function putTogether(store, packet, head) {
  const out = new Map();
  if (!packet.base) return out;
  for (const r of solvedMemory(store).get(packet.ref) || []) {
    if (r.head === packet.base) continue;
    let counts = false;
    try {
      counts = isOnLine(store, head, r.head) && isOnLine(store, r.head, packet.base);
    } catch {
      counts = false;
    }
    if (!counts) continue;
    for (const [p, v] of r.files) {
      if (!out.has(p)) out.set(p, []);
      out.get(p).push(v);
    }
  }
  return out;
}

const same = (x, y) => (!x && !y) || Boolean(x && y && x.mode === y.mode && x.hash === y.hash);
const parses = (bytes) => {
  try {
    JSON.parse(bytes.toString('utf8'));
    return true;
  } catch {
    return false;
  }
};

// Puts the entries of `packet` (built on packet.base) onto `head`.
// scan: what the secret scanner needs to know about the store (intake.scanOptions).
// Returns { clean: true, entries, merged: [paths merged by lines] }
//      or { clean: false, conflicts: [{ path, kind, base, ours, theirs, lines? }] }
//         (base, ours, theirs: content ids or null; lines: where the texts collide).
export function rebase(store, packet, head, scan) {
  const conflicts = [];
  const conflict = (path, kind, b, o, t, more = {}) => conflicts.push({ path, kind, base: b ? b.hash : null, ours: o ? o.hash : null, theirs: t ? t.hash : null, ...more });
  let onLine = packet.base === null;
  if (!onLine) {
    try {
      onLine = isOnLine(store, head, packet.base);
    } catch {
      onLine = false;
    }
  }
  if (!onLine) {
    conflict('', 'no-merge', null, null, null, { why: 'the change was built on a change that is not in the history of the line (the line was moved back, or the change belongs to another line)' });
    return { clean: false, conflicts };
  }
  const baseRoot = packet.base ? store.rootOf(packet.base) : null;
  const headRoot = store.rootOf(head);
  const together = putTogether(store, packet, head);
  const file = (root, path) => {
    const e = store.trees.get(root, path);
    return e && e.mode !== 'dir' ? e : null;
  };
  const entries = [];
  const merged = [];
  for (const e of packet.entries) {
    const b = file(baseRoot, e.path);
    const o = file(headRoot, e.path);
    const t = e.hash ? { mode: e.mode || 'file', hash: e.hash } : null;
    if (same(t, o)) continue; // both sides did the same
    // This very version of the file was put together with the line before (a conflict that
    // was solved there and closed): the line's version is the solution, and stays.
    if ((together.get(e.path) || []).some((v) => same(t, v))) continue;
    if (same(o, b)) {
      entries.push(e); // only this change touched it
      continue;
    }
    if (same(t, b)) continue; // only the line touched it (the entry changes nothing)
    // Both sides changed it, differently.
    if (!t || !o) {
      conflict(e.path, 'delete-modify', b, o, t);
      continue;
    }
    const plain = (x) => x.mode === 'file' || x.mode === 'exec';
    if (!plain(t) || !plain(o) || (b && !plain(b))) {
      conflict(e.path, 'no-merge', b, o, t, { why: 'a link is changed on both sides' });
      continue;
    }
    // The executable mark: taken from the side that changed it.
    let mode = t.mode;
    if (b && t.mode === b.mode) mode = o.mode;
    else if (b && o.mode !== b.mode && o.mode !== t.mode) {
      conflict(e.path, 'no-merge', b, o, t, { why: 'the executable mark is changed on both sides' });
      continue;
    }
    if (t.hash === o.hash) {
      if (mode !== o.mode) entries.push({ path: e.path, mode, hash: o.hash });
      continue;
    }
    const sizes = [b, o, t].filter(Boolean).map((x) => store.content.sizeOf(x.hash));
    if (sizes.some((n) => n === null || n > MERGE_LIMITS.maxBytes)) {
      conflict(e.path, sizes.some((n) => n === null) ? 'no-merge' : 'too-large', b, o, t);
      continue;
    }
    const bb = b ? store.content.get(b.hash) : null;
    const ob = store.content.get(o.hash);
    const tb = store.content.get(t.hash);
    const m = merge3(bb, ob, tb);
    if (!m.clean) {
      conflict(e.path, m.kind, b, o, t, m.conflicts.length ? { lines: m.conflicts } : {});
      continue;
    }
    // A file that read as JSON on every side and does not after the merge: the lines went
    // together, the meaning did not.
    if (/\.json$/i.test(e.path) && (!bb || parses(bb)) && parses(ob) && parses(tb) && !parses(m.bytes)) {
      conflict(e.path, 'structural', b, o, t, { why: 'the merged text no longer reads as JSON' });
      continue;
    }
    // Two clean texts can make a secret-looking value together. Such a text is not stored.
    if (inspectSecrets(m.bytes, scan).findings.length) {
      conflict(e.path, 'structural', b, o, t, { why: 'the merged text holds a secret-looking value' });
      continue;
    }
    // Two texts that each hold too little of a hidden text to be known can hold enough of
    // it together. Such a text is not stored. (Fixed: the
    // merged text was stored without this look, and hidden text came back.)
    if (holdsHiddenText(store, m.bytes, e.path)) {
      conflict(e.path, 'structural', b, o, t, { why: 'the merged text holds text that was hidden in this store' });
      continue;
    }
    if (m.bytes.equals(ob)) {
      // Everything this side changes is in the line's text already.
      if (mode !== o.mode) entries.push({ path: e.path, mode, hash: o.hash });
      continue;
    }
    const id = store.content.putBytes(m.bytes, { base: o.hash });
    markScanned(store, id, m.bytes.length);
    entries.push({ path: e.path, mode, hash: id });
    merged.push(e.path);
  }
  if (conflicts.length) return { clean: false, conflicts: conflicts.sort((x, y) => byBytes(x.path, y.path)) };
  // Do the files stand together? (A file below what is a file on the line now, and the like.)
  try {
    store.trees.apply(headRoot, entries);
  } catch (err) {
    if (!isCode(err, 'BAD_PATH')) throw err;
    return { clean: false, conflicts: [{ path: '', kind: 'structural', base: null, ours: null, theirs: null, why: err.message }] };
  }
  return { clean: true, entries, merged };
}
