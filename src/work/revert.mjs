// One chosen change undone by a new change ("revert").
//
// Nothing is erased: a new change takes away what the chosen change did, and it passes the
// one door like every change (propose, through door/via.mjs, so it works on a clone too).
//
// How: the new change is offered as built ON the chosen change, and it holds, for every file
// the chosen change touched, that file as the chosen change's parent had it. The door puts it
// onto the line as the line is now with its own three-way merge (door/rebase.mjs), with the
// chosen change as the common base, the line's head as "ours" and the parent's version as
// "theirs" (truth/merge3.mjs by lines, for a text both sides changed). So:
//   - a file that nobody touched after the chosen change goes back to its version before;
//   - a file that was changed again later is merged by lines when the changes lie apart;
//   - anything else is a conflict, which the door stores with both sides (the answer has
//     state "conflict"; "orchard conflict show" shows it). Nothing lands then.
// On a guarded line the change waits for its approval like any other (the door decides).
// The chosen change must be in the history of the line (its first parents).

import { fail } from '../base/errors.mjs';
import { stageReason, vouch } from '../door/intake.mjs';
import { makeRequest } from '../door/request.mjs';
import { propose } from '../door/via.mjs';
import { encodePacket } from '../truth/proposals.mjs';
import { isOnLine, readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { fileIn } from './diff.mjs';

// opts: { signer, line, reason (text), now }
// Returns { change, line, head, entries, answer } (answer: what propose answered).
export function revertChange(store, changeId, opts) {
  const { signer, line, now } = opts;
  if (!signer || typeof line !== 'string' || !Number.isSafeInteger(now)) fail('USAGE', 'a revert needs the key that signs, the line and the time');
  const c = store.change(changeId);
  if (!c) fail('UNKNOWN', `there is no change ${changeId}`);
  const ref = readRef(store, line);
  if (!ref || !ref.target) fail('UNKNOWN', `there is no line named "${line}"`);
  if (!isOnLine(store, ref.target, changeId)) fail('USAGE', `the change ${changeId} is not in the history of "${line}" (its first parents); a revert undoes a change of the line it lands on`);
  if (c.parents.length > 1) fail('USAGE', `the change ${changeId} is a merge; undoing a merge is not offered (undo the changes it brought in one by one)`);
  if (!c.entries.length) fail('NO_CHANGE', `the change ${changeId} touches no file; there is nothing to undo`);
  const who = registerOf(store).live(signer.keyId);
  const parent = c.parents[0] || null;
  const proot = parent ? store.rootOf(parent) : null;
  const entries = c.entries.map((e) => {
    const was = fileIn(store, proot, e.path);
    return was ? { path: e.path, mode: was.mode, hash: was.hash } : { path: e.path };
  });
  // A clone fetches what the change needs before it is offered.
  const want = entries.filter((e) => e.hash).map((e) => e.hash);
  if (want.length && typeof store.fill === 'function') store.fill(want);
  // Proof of possession (door/intake.mjs): the versions that come back are in the store
  // already, and this key did not send them. It vouches for each: it stands at that path in
  // the parent of the chosen change, and the key may read that path.
  if (parent) vouch(store, who, entries.filter((e) => e.hash).map((e) => [e.hash, parent, e.path]), now);
  const words = typeof opts.reason === 'string' && opts.reason.trim() ? opts.reason : `Undo the change ${changeId}`;
  const reason = stageReason(store, words, { now, who: who.id });
  if (reason.held) fail('NO_REASON', `the reason was not taken (${reason.held}); give another reason`);
  store.flush();
  const packet = encodePacket({ storeId: store.id, ref: line, base: changeId, author: who.id, reason: reason.id, entries, extra: {}, flags: {} });
  const answer = propose(store, makeRequest(signer, 'propose', store.id, { packet: packet.bytes }), now);
  return { change: changeId, line, head: ref.target, entries: entries.length, answer };
}
