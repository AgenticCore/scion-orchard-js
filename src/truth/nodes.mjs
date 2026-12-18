// A person's corrections of the graph: "these two pieces are the same one"
// and "these two are not". This file reads and judges; the door writes (door/nodes.mjs).
//
// The graph is worked-out data and is never a record. A correction is the one thing about
// identity that a person decided, so it IS a record: the act `node-match` in the log
// `nodes` of the ledger. The build of the graph takes the corrections in whenever it
// matches the pieces of a change (graph/identity.mjs), and a new correction makes the
// index of every line be built again from the truth (graph/build.mjs).
//
//   node-match { a, b, same, why }
//     a, b   a place each: [path, qual]. The path of a file and the qualified name of a
//            piece inside it ("User.login"; "" is the file itself).
//              a  where the piece was: the place its node was born at, or the place it
//                 stood at just before the change that moved or renamed it
//              b  where the piece stands after that change
//     same   true:  the piece at b is the node of a (it keeps a's id and its versions)
//            false: the piece at b is NOT the node of a (it is a node of its own)
//     why    the id of the content that holds the typed reason
//
// A place is text of the program (a path and a name out of the code), not typed prose. A
// later correction for the same pair of places takes the place of the earlier one, so a
// match that was wrong is taken back with `same: false` and nothing is erased.
//
//   corrections(store)       -> every correction in force, oldest first (copies)
//   correctionIndex(store)   -> { same(bKey) -> [a keys], not(aKey, bKey) -> true | false }
//   placeKey(path, qual)     -> the one text a place is compared by
//   placeProblem(value)      -> null, or why the value is not a place
//   correctionsSeq(store)    -> a number that changes whenever a correction is written

import { isPath } from '../base/paths.mjs';
import { ledgerMemory } from './ledger.mjs';

export const NODE_MATCH = 'node-match';
export const QUAL_MAX = 400; // the longest qualified name the reader hands out (graph/reader/index.mjs)

export const placeKey = (path, qual) => `${path}\0${qual}`;

// null when the value is a place, else what is wrong with it.
export function placeProblem(value) {
  if (!Array.isArray(value) || value.length !== 2) return 'a place is a path and a name: [path, qual]';
  const [path, qual] = value;
  if (typeof path !== 'string' || !isPath(path)) return 'the path of a place is the path of a file in the store';
  if (typeof qual !== 'string' || qual.length > QUAL_MAX || !qual.isWellFormed() || qual.includes('\0')) return `the name of a piece is text of at most ${QUAL_MAX} characters`;
  return null;
}

const stateOf = ledgerMemory(
  'nodes',
  () => ({ pairs: new Map() }),
  (state, entry) => {
    if (entry.kind !== NODE_MATCH) return;
    const p = entry.payload;
    // A record that does not have the shape is not applied. (The door refuses it; this is
    // for a log that was written by another version of the program.)
    if (placeProblem(p.a) || placeProblem(p.b) || typeof p.same !== 'boolean') return;
    const a = placeKey(p.a[0], p.a[1]);
    const b = placeKey(p.b[0], p.b[1]);
    if (a === b) return;
    const pair = `${a}\n${b}`;
    // The newest word about a pair is the one in force: it goes to the end of the list.
    state.pairs.delete(pair);
    state.pairs.set(pair, {
      id: entry.id,
      seq: entry.seq,
      a: { path: p.a[0], qual: p.a[1] },
      b: { path: p.b[0], qual: p.b[1] },
      same: p.same,
      why: p.why instanceof Uint8Array ? Buffer.from(p.why) : null,
      who: entry.who,
      at: entry.at,
    });
  },
);

const copy = (c) => ({ ...c, a: { ...c.a }, b: { ...c.b }, why: c.why ? Buffer.from(c.why) : null });

// All correction pairs in the store, oldest first. Returns [] when the log is empty.
function sortedPairs(store) {
  if (store.records.head('nodes').seq === 0) return [];
  return [...stateOf(store).pairs.values()].sort((x, y) => x.seq - y.seq);
}

// Every correction in force, oldest first.
export function corrections(store) {
  return sortedPairs(store).map(copy);
}

// What the matching of pieces asks (graph/identity.mjs):
//   same(bKey)        -> the keys of the places whose node the piece at b is (a list, mostly empty)
//   not(aKey, bKey)   -> true when a person said that the piece at b is not the node of a
// Keys are placeKey(path, qual).
export function correctionIndex(store) {
  const same = new Map();
  const not = new Set();
  for (const c of sortedPairs(store)) {
    const a = placeKey(c.a.path, c.a.qual);
    const b = placeKey(c.b.path, c.b.qual);
    if (c.same) {
      if (!same.has(b)) same.set(b, []);
      same.get(b).push(a);
    } else not.add(`${a}\n${b}`);
  }
  return Object.freeze({
    same: (bKey) => [...(same.get(bKey) || [])],
    not: (aKey, bKey) => not.has(`${aKey}\n${bKey}`),
    size: same.size + not.size,
  });
}

// A number that is another one after every record of the log `nodes`. The build of the
// graph keeps it beside the index of a line: an index that was built with other corrections
// is built again.
export function correctionsSeq(store) {
  return store.records.head('nodes').seq;
}
