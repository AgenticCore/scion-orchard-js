// Who may write into a store.
//
// What everybody gets from a store can read everything and can add file contents (a
// content is named by its hash, so adding one changes nothing that was there). It cannot
// write a record, cannot write worked-out data, and cannot remove a content:
//
//   store.records   reads only
//   store.derived   reads only
//   store.content   reads, and adding; no removing
//   store.files     the same
//
// The handles that can do the rest are kept here, where nothing reaches them by looking at
// the store. Only the door (src/door), the landing step and the files of the truth layer
// that keep hidden content may import this file (the door is their only caller); the
// layering test enforces it. So "every change to the truth goes through the door" holds
// for every record, not only for change records: a vote, a review, a key, a rule, a hide.
//
// (Without this, a row put straight into the log of proposals, or of
// reviews, would be believed at the moment it was used.)
//
// What this does not stop, said plainly: a program that opens the files of a store by
// itself, and code that is written on purpose to get around the rules of the program's own
// source. The first is found afterwards by verify; the second is what the layering test
// and the review of the source are for.

import { fail } from '../base/errors.mjs';

const hands = new WeakMap(); // store -> { records, derived, content }

// Called once by the store when it is opened. (A test calls it again to put a wrapper that
// fails on purpose around one of the handles.)
export function setWriters(store, parts) {
  hands.set(store, Object.freeze({ ...parts }));
}

function handOf(store, what) {
  const h = hands.get(store);
  if (!h || !h[what]) fail('READ_ONLY', 'this store is open for reading only');
  return h[what];
}

// The records: append, set, del, transaction. (The change records, the line moves and the
// lines are written, also through this, only while the landing step runs.)
export const writerOf = (store) => handOf(store, 'records');

// The worked-out data: folder listings, roots, the marks "scanned already".
export const derivedWriterOf = (store) => handOf(store, 'derived');

// The content store with its way to wipe a content: remove(id).
export const removerOf = (store) => handOf(store, 'content');
