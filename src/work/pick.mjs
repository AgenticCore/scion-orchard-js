// One change taken onto another line ("pick").
//
// The difference that one change made (against its first parent) is applied on the head of
// another line, and offered there through the one door (propose, door/via.mjs). It is the
// same three-way merge as the door's own (door/rebase.mjs, truth/merge3.mjs): the parent of
// the chosen change is the common base, the line's head is "ours", the chosen change is
// "theirs". A file that only the chosen change touched is taken as it made it; a text both
// changed is merged by lines when the changes lie apart; everything else is a conflict.
// With a conflict nothing is offered: the answer names each file and the three versions,
// and the person makes the change on that line by hand.
//
// On a guarded line the change waits for its approval like any other: the door decides,
// nothing here goes around it.

import { fail } from '../base/errors.mjs';
import { stageBytes, stageReason, vouch } from '../door/intake.mjs';
import { makeRequest } from '../door/request.mjs';
import { propose } from '../door/via.mjs';
import { grayOf } from '../truth/gray.mjs';
import { MERGE_LIMITS, merge3 } from '../truth/merge3.mjs';
import { encodePacket } from '../truth/proposals.mjs';
import { isOnLine, readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { fileIn } from './diff.mjs';

const same = (x, y) => (!x && !y) || Boolean(x && y && x.mode === y.mode && x.hash === y.hash);
const plain = (x) => x.mode === 'file' || x.mode === 'exec';
const parses = (bytes) => {
  try {
    JSON.parse(bytes.toString('utf8'));
    return true;
  } catch {
    return false;
  }
};

// The entries of `changes` (built on baseRoot) put onto headRoot.
// Returns { entries, merged, conflicts: [{ path, kind, base, ours, theirs, lines?, why? }] }.
export function applyOnto(store, changes, baseRoot, headRoot, { now, who }) {
  const entries = [];
  const merged = [];
  const conflicts = [];
  const conflict = (path, kind, b, o, t, more = {}) => conflicts.push({ path, kind, base: b ? b.hash : null, ours: o ? o.hash : null, theirs: t ? t.hash : null, ...more });
  for (const e of changes) {
    const b = fileIn(store, baseRoot, e.path);
    const o = fileIn(store, headRoot, e.path);
    const t = e.hash ? { mode: e.mode || 'file', hash: e.hash } : null;
    if (same(t, o)) continue;
    if (same(o, b)) {
      entries.push(t ? { path: e.path, mode: t.mode, hash: t.hash } : { path: e.path });
      continue;
    }
    if (same(t, b)) continue;
    if (!t || !o) {
      conflict(e.path, 'delete-modify', b, o, t);
      continue;
    }
    if (!plain(t) || !plain(o) || (b && !plain(b))) {
      conflict(e.path, 'no-merge', b, o, t, { why: 'a link is changed on both sides' });
      continue;
    }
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
    if ([b, o, t].some((x) => x && grayOf(store, x.hash))) {
      conflict(e.path, 'no-merge', b, o, t, { why: 'a version of it was hidden in this store' });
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
    if (!ob || !tb || (b && !bb)) {
      conflict(e.path, 'no-merge', b, o, t, { why: 'a version of it is not in this store' });
      continue;
    }
    const m = merge3(bb, ob, tb);
    if (!m.clean) {
      conflict(e.path, m.kind, b, o, t, m.conflicts.length ? { lines: m.conflicts } : {});
      continue;
    }
    if (/\.json$/i.test(e.path) && (!bb || parses(bb)) && parses(ob) && parses(tb) && !parses(m.bytes)) {
      conflict(e.path, 'structural', b, o, t, { why: 'the merged text no longer reads as JSON' });
      continue;
    }
    if (m.bytes.equals(ob)) {
      if (mode !== o.mode) entries.push({ path: e.path, mode, hash: o.hash });
      continue;
    }
    // The merged text goes through the intake like any content: scanned for secrets and for
    // hidden text. A text that may not be stored as it is, is a conflict.
    const staged = stageBytes(store, m.bytes, { path: e.path, base: o.hash, now, who });
    if (staged.held) {
      conflict(e.path, 'structural', b, o, t, { why: `the merged text was not taken (${staged.held})` });
      continue;
    }
    if (staged.masked && staged.masked.length) {
      conflict(e.path, 'structural', b, o, t, { why: 'the merged text holds a secret-looking value' });
      continue;
    }
    entries.push({ path: e.path, mode, hash: staged.id });
    merged.push(e.path);
  }
  return { entries, merged, conflicts };
}

// Pre-flight check: returns an object describing whether a pick is possible,
// without attempting to stage or propose anything.
//   { ok: true }  — the change exists, is not already on `line`, and has entries
//   { ok: false, why: string }  — explains why the pick cannot proceed
// Call this before pickChange() when you want to show the user a friendly
// message rather than let pickChange() throw.
export function canPick(store, changeId, line) {
  if (typeof changeId !== 'string' || !changeId) return { ok: false, why: 'no change id given' };
  if (typeof line !== 'string' || !line) return { ok: false, why: 'no line name given' };
  const c = store.change(changeId);
  if (!c) return { ok: false, why: `there is no change ${changeId}` };
  if (c.parents.length > 1) return { ok: false, why: `the change ${changeId} is a merge; take the changes it brought in one by one` };
  if (!c.entries.length) return { ok: false, why: `the change ${changeId} touches no file` };
  const ref = readRef(store, line);
  if (!ref || !ref.target) return { ok: false, why: `there is no line named "${line}"` };
  if (isOnLine(store, ref.target, changeId)) return { ok: false, why: `the change ${changeId} is in the history of "${line}" already` };
  return { ok: true };
}

// opts: { signer, line (the line it is taken onto), reason (text), now }
// Returns { change, line, head, state: 'offered' | 'conflict', entries, merged, conflicts, answer? }.
export function pickChange(store, changeId, opts) {
  const { signer, line, now } = opts;
  if (!signer || typeof line !== 'string' || !Number.isSafeInteger(now)) fail('USAGE', 'a pick needs the key that signs, the line it goes to and the time');
  const c = store.change(changeId);
  if (!c) fail('UNKNOWN', `there is no change ${changeId}`);
  if (c.parents.length > 1) fail('USAGE', `the change ${changeId} is a merge; take the changes it brought in one by one`);
  if (!c.entries.length) fail('NO_CHANGE', `the change ${changeId} touches no file`);
  const ref = readRef(store, line);
  if (!ref || !ref.target) fail('UNKNOWN', `there is no line named "${line}"`);
  const head = ref.target;
  if (isOnLine(store, head, changeId)) fail('NO_CHANGE', `the change ${changeId} is in the history of "${line}" already`);
  const who = registerOf(store).live(signer.keyId);
  const parent = c.parents[0] || null;
  const baseRoot = parent ? store.rootOf(parent) : null;
  const headRoot = store.rootOf(head);
  // A clone fetches the three versions of what may need merging, in one batch.
  const want = [];
  for (const e of c.entries) {
    for (const x of [fileIn(store, baseRoot, e.path), fileIn(store, headRoot, e.path)]) if (x) want.push(x.hash);
    if (e.hash) want.push(e.hash);
  }
  if (want.length && typeof store.fill === 'function') store.fill(want);
  const done = applyOnto(store, c.entries, baseRoot, headRoot, { now, who: who.id });
  const out = { change: changeId, line, head, state: 'conflict', entries: done.entries.length, merged: done.merged, conflicts: done.conflicts };
  if (done.conflicts.length) return out;
  if (!done.entries.length) fail('NO_CHANGE', `everything the change ${changeId} did is on "${line}" already`);
  // Proof of possession (door/intake.mjs): a version taken as the chosen change made it is
  // in the store already, and this key did not send it. It vouches for each: it stands at
  // that path in the chosen change, and the key may read that path. (A merged text was
  // staged by this key above; a version of the line itself stands in what the change is
  // built on.)
  vouch(store, who, done.entries.filter((e) => e.hash).map((e) => [e.hash, changeId, e.path]), now);
  const words = typeof opts.reason === 'string' && opts.reason.trim() ? opts.reason : `Take the change ${changeId} onto ${line}`;
  const reason = stageReason(store, words, { now, who: who.id });
  if (reason.held) fail('NO_REASON', `the reason was not taken (${reason.held}); give another reason`);
  store.flush();
  const packet = encodePacket({ storeId: store.id, ref: line, base: head, author: who.id, reason: reason.id, entries: done.entries, extra: {}, flags: {} });
  out.answer = propose(store, makeRequest(signer, 'propose', store.id, { packet: packet.bytes }), now);
  out.state = 'offered';
  return out;
}
