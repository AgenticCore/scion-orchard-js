// THE READABLE VIEW OF A STORE ON THIS COMPUTER.
//
// A command that reads files, names of files or changed lines of a line straight from the
// store folder of this computer (file show, file list, history, blame, checkout, …) gets
// what it may hand out through this one place. Nothing else decides a read on this computer.
//
// The rule:
//   1. While the store has NO right and NO restricted mark (none was ever set), the view is
//      open: every path passes, no key is needed, nothing is written. A store of one person,
//      and every store before its first right, works as plainly as before.
//   2. From the first right or restricted mark on, the view is made with the key of the
//      person who runs the command, and EVERY path goes through the one read check
//      (door/reading.mjs), as the point { kind: 'file', id: the path }: the same rules that
//      the server asks for a clone. A path the key may not read is not shown, not listed,
//      not counted and not searched; its lines are in no diff and no blame.
//   3. Each path that is judged is one row of the access log of the store: a read, or a
//      refusal (also when the path was only cut out of a list). A path is judged once for
//      each command, however often the command meets it.
//
//   guardedStore(store)                 -> true once a right or a restricted mark was set
//   openLocalView(store, keyId, now)    -> the view of this key (the open view while the
//                                          store is not guarded); it is remembered for the
//                                          store until it is closed
//   viewOf(store)                       -> the view that was opened for this store, or the
//                                          open view (the server, a command that writes:
//                                          they are checked by the door and by the asks)
//
// A view:
//   guarded        false for the open view
//   sees(path)     true / false: may this path be shown? (a row of the log, once)
//   file(path)     the path, or a refusal with NOT_ALLOWED (the refusal is written down
//                  before it is told)
//   keep(list, pathOf)   the entries of a list whose path may be shown (pathOf: how an
//                  entry names its path; default: its field "path"). An entry with no path
//                  stays.
//   close()        writes the rows of this command into the access log. A command hands out
//                  its answer only after close() came back.

import { registerOf } from '../truth/registry.mjs';
import { marksOf } from '../truth/restricted.mjs';
import { rightsSet } from '../truth/rights.mjs';
import { openReader } from './reading.mjs';

const views = new WeakMap(); // store -> the view opened for the command that runs now

export function guardedStore(store) {
  return rightsSet(store) || marksOf(store, { all: true }).length > 0;
}

const OPEN = Object.freeze({
  guarded: false,
  sees: () => true,
  file: (path) => path,
  keep: (list) => list,
  close() {},
});

export function viewOf(store) {
  return views.get(store) || OPEN;
}

export function openLocalView(store, keyId, now) {
  if (!guardedStore(store)) return OPEN;
  // A key this store does not know, or a revoked one, reads nothing.
  const who = registerOf(store).live(keyId);
  const reader = openReader(store, who, now);
  const judged = new Map(); // path -> true / false
  const pointOf = (path) => ({ kind: 'file', id: path });
  const sees = (path) => {
    if (typeof path !== 'string' || !path) return true;
    let ok = judged.get(path);
    if (ok === undefined) {
      ok = reader.filter([pointOf(path)], { noteCut: true }).length === 1;
      judged.set(path, ok);
    }
    return ok;
  };
  const view = Object.freeze({
    guarded: true,
    sees,
    file(path) {
      if (judged.get(path) !== true) {
        reader.read(pointOf(String(path)));
        judged.set(path, true);
      }
      return path;
    },
    keep: (list, pathOf = (entry) => entry.path) => list.filter((entry) => sees(pathOf(entry))),
    close() {
      views.delete(store);
      reader.close();
    },
  });
  views.set(store, view);
  return view;
}
