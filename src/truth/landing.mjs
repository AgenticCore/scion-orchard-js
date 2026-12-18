// Landing: the one place where the truth changes. ONLY THE DOOR MAY IMPORT THIS FILE
// (the layering test enforces it). Nothing here checks who may do what: the door has done
// that before it calls. What this file guarantees is the mechanics:
//
//   - A landing is one step. The change record, the move of the line, the log of that move
//     and whatever the door adds are written in one transaction: all of it, or none.
//   - A line moves by compare-and-swap: only if it still points where the caller saw it.
//     So two writers never lose each other's work; the one that comes second is told (CAS).
//   - The same proposal landed twice lands once: the second call answers with the first result.
//   - File contents are safely on disk before the record that names them is written.

import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { contentsOf, encodeChange } from './change.mjs';
import { MOVE_KINDS, checkRefName, encodeMove, encodeRef, isOnLine, readRef } from './refs.mjs';
import { withLandingPass } from './landing-pass.mjs';
import { namedOf } from './named.mjs';
import { derivedWriterOf, writerOf } from './record-writer.mjs';
import { writeRoot } from './tree.mjs';

function writeMove(store, ref, current, to, who, time, kind) {
  // A NEW line never takes the name of a named version, so that "--at NAME" means one thing
  // (the other way round, a named version never takes the name of a line: door/named.mjs).
  // Asked here, where every line begins: a line made by hand, a read or a proposal onto a
  // new line, a shelf, an import, a push.
  if (!current && namedOf(store, ref)) fail('EXISTS', `there is a named version "${ref}"; a line takes another name, so that "${ref}" means one thing`);
  const moves = current ? current.moves + 1 : 1;
  writerOf(store).set('refs', ref, encodeRef(to, moves), current ? current.ver : 0);
  writerOf(store).append('moves', ref, encodeMove({ ref, to, who, time, kind }));
}

// Lands one change on a line.
//   change    { parents, author, time, reason, entries, extra }
//   ref       the name of the line
//   expect    the change the line must point to right now (null: the line must not exist yet)
//   who       the id of the key that acts; time: milliseconds
//   kind      'land' (default) or 'import'
//   proposal  the id of the proposal, when there is one (makes the landing repeat-safe)
//   also      a function called inside the same transaction, for the door's own records
// Returns { changeId, replay }. replay = true: this proposal had landed before; nothing was written.
export function landChange(store, { change, ref, expect = null, who, time, kind = 'land', proposal = null, also = null }) {
  checkRefName(ref);
  if (store.damaged) fail('DAMAGED', `the store did not verify after a writer died, so it is read-only: ${store.damaged[0]}`);
  if (store.readOnly) fail('READ_ONLY', 'the store is open read-only');
  if (kind !== 'land' && kind !== 'import') fail('FAULT', `a landing is of kind "land" or "import", not "${kind}"`);
  // The move record of a landing does not repeat who and when: they are the change's own.
  if (who !== change.author || time !== change.time) fail('FAULT', 'a landing is logged under the author and the time of its change');
  const { id, bytes } = encodeChange(change);
  if (expect !== null && change.parents[0] !== expect) fail('FAULT', 'a change must be built on the change its line points to');
  for (const parent of change.parents) if (!store.change(parent)) fail('UNKNOWN', `the change is built on ${parent}, which is not in this store`);
  const needContents = () => {
    for (const content of contentsOf(change)) {
      if (!store.content.has(content)) fail('NOT_LOCAL', `the content ${content} named by the change is not in this store`);
    }
  };
  needContents();
  // Working out the new folder listing also proves that the entries can be applied at all.
  const root = store.trees.apply(store.rootOf(change.parents[0] || null), change.entries);
  // Contents first: after this line they survive a crash.
  store.files.flush();
  const outcome = withPass(store, () => writerOf(store).transaction(() => {
    if (proposal) {
      const done = store.records.get('landed', proposal);
      if (done) return { changeId: idFromBytes(done.value, 'change'), replay: true };
    }
    const current = readRef(store, ref);
    if ((current ? current.target : null) !== expect) fail('CAS', `the line "${ref}" moved since it was read`);
    // Once more, inside the one step that writes: a clean-up removes
    // contents that nothing uses, and must not take one away between the look above and
    // this landing. (Asked for by the builder of the clean-up.)
    needContents();
    if (!store.records.last('changes', id)) writerOf(store).append('changes', id, bytes);
    writeMove(store, ref, current, id, who, time, kind);
    if (proposal) writerOf(store).set('landed', proposal, idToBytes(id, 'change'), 0);
    if (also) also(id);
    return { changeId: id, replay: false };
  }));
  // The landing is done. Remembering the worked-out folder listing is a convenience: if it
  // fails, the listing is simply worked out again when it is asked for. It must never turn
  // a landing that happened into an error.
  if (!outcome.replay) {
    try {
      writeRoot(derivedWriterOf(store), id, root);
    } catch {
      // worked out again on demand
    }
  }
  return outcome;
}

// What each kind of plain move must look like. (expect = where the line is, to = where it goes)
function checkMove(store, kind, expect, to) {
  const ok =
    (kind === 'create' && expect === null && to !== null) ||
    (kind === 'drop' && expect !== null && to === null) ||
    (kind === 'forward' && expect !== null && to !== null && to !== expect && isOnLine(store, to, expect)) ||
    (kind === 'redo' && expect !== null && to !== null && to !== expect && isOnLine(store, to, expect)) ||
    (kind === 'undo' && expect !== null && to !== null && to !== expect && isOnLine(store, expect, to));
  if (!ok) fail('FAULT', `a "${kind}" move cannot go from ${expect} to ${to}`);
}

// Moves a line to a change that is in the store already (forward, undo, redo, create),
// or ends a side line (drop: to = null). Compare-and-swap as above.
export function moveRef(store, { ref, expect = null, to, who, time, kind, also = null }) {
  checkRefName(ref);
  if (store.damaged) fail('DAMAGED', `the store did not verify after a writer died, so it is read-only: ${store.damaged[0]}`);
  if (store.readOnly) fail('READ_ONLY', 'the store is open read-only');
  if (to !== null && !store.change(to)) fail('UNKNOWN', `there is no change ${to}`);
  if (kind === 'land' || kind === 'import') fail('FAULT', 'a landing is not a plain move');
  if (!MOVE_KINDS.includes(kind)) fail('FAULT', `unknown kind of ref move: ${kind}`);
  // forward and redo: the old head stays in the history of the new one. undo: the new head
  // is in the history of the old one. A line never jumps to an unrelated change.
  checkMove(store, kind, expect, to);
  return withPass(store, () => writerOf(store).transaction(() => {
    const current = readRef(store, ref);
    if ((current ? current.target : null) !== expect) fail('CAS', `the line "${ref}" moved since it was read`);
    writeMove(store, ref, current, to, who, time, kind);
    if (also) also();
    return { ref, from: expect, to };
  }));
}

// While fn runs, the store lets the change records, the line moves and the lines be written
// (see landing-pass.mjs). At every other moment it refuses.
const withPass = withLandingPass;
