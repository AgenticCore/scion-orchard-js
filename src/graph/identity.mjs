// The identity of a piece: the id of a node, what a version of a node is,
// and how the pieces of a new version of a file are matched to the nodes of the old one.
//
// Everything here is a pure function of what it is handed. No time, no order of arrival,
// nothing random: the same change gives the same ids on every machine and in every build.
//
// THE ID OF A NODE
//   nodeId(storeId, kind, path, qual)  ->  "n_" + hash (domain `node`) of the fixed encoding of
//   [store id, kind, the path of its file when it was first seen, its qual then].
//   It is tied to where the node was BORN, never to a position in the file and never to where
//   it is now: a rename or a move keeps the id. (When that born place is taken by a living
//   node that was renamed away and a new piece appears there, the new node gets the same four
//   values with a count behind them: nodeId(…, 2). The build of the graph decides that.)
//
// A VERSION OF A NODE is its body hash. A node has a new version exactly when its body changed.
//
// WHAT THE BODY HASH OF A CLASS COVERS: ITS OWN LINES ONLY (ownBodies).
//   The reader hashes the whole text of a piece, so the body of a class would cover its
//   methods and the body of the file would cover everything: a 4-byte edit in one method
//   would then make three new versions (the method, its class, the file). The graph keeps
//   another body for every piece that other pieces stand in: the hash of its text WITHOUT the
//   text of the pieces that stand in it, and without empty lines. So
//     - a 4-byte edit makes exactly one new version: of the innermost piece it is in;
//     - a method that moves inside its class, or a function that moves inside its file,
//       changes no body at all;
//     - a new function between two others gives a new node and leaves the file's body alone.
//   A piece with nothing standing in it keeps the reader's body hash.
//   Two cases where the reader names no holder, and the rule "exactly one" still holds:
//     - AN ELEMENT OF A PAGE (<div id="page">) is the holder of the pieces of an inline
//       script that stands inside it (they name no parent: a function of a script is a piece
//       of the page). Its own body leaves their text out, as a class leaves out its methods.
//     - THE SELECTORS OF ONE CSS RULE ("html, body { … }") are one piece each, so that each
//       name is found by a search and by the links, and each spans the whole rule. The body
//       of the rule is counted once: the FIRST selector of the rule carries it (it is also
//       the holder of what is nested in the rule); every further selector of the same rule
//       has the body of its own selector text. An edit inside the block gives one new
//       version, of the first selector.
//
// MATCHING (matchMoved), for the pieces of ONE change, in this order. A step never takes a
// piece an earlier step matched.
//   0. the same path and the same qual: the same node. (The build does this file by file
//      before it calls matchMoved; what is handed in here is only what is left over: `gone`,
//      old pieces with no piece of their qual in the new version of their file, and `fresh`,
//      new pieces with no node yet.)
//   1. a person's correction (truth/nodes.mjs): "the piece at b is the node of a" matches
//      them; "is not" forbids the pair in every later step.
//   2. the rename records of the change ([from path, to path]): a gone piece of `from` and a
//      fresh piece of `to` with the same qual.
//   3. the same body and the same kind: when exactly one gone and one fresh piece have that
//      body; with more of them, the pairs that also have the same name, when that name is
//      there once on each side. (Two empty functions are not told apart by their body.)
//   4. a similar body and the same kind (never files): the measure is
//          shared lines / all lines            of the normal form of both texts
//      where a line is trimmed, empty lines are left out, "shared" counts a line as often as
//      it is in both texts and "all" is the lines of both texts with the shared ones counted
//      once (lines of a + lines of b - shared). Pairs at or above SIMILAR_MIN are taken best
//      first. Texts with fewer than SIMILAR_MIN_LINES lines are never matched by likeness.
//
// A moved or renamed piece keeps its id and, when its body is the same, makes no new version.
//
//   MATCH_FORMAT        the number of these rules; the index of a line that was built with
//                       another number is built again
//   SIMILAR_MIN         the threshold of step 4, in percent. IT MAY ONLY BE RAISED.
//   SIMILAR_MIN_LINES   the fewest lines a text needs for step 4
//   nodeId(storeId, kind, path, qual, n = 1) -> id
//   isNodeId(text)      -> true / false
//   ownBodies(reading, bytes) -> the reading with the bodies described above
//   linesOf(text)       -> the lines the measure counts
//   similarity(a, b)    -> 0 to 100 (whole number, rounded down) for two lists of lines
//   matchMoved({ gone, fresh, renames, corrections, lines }) -> Map(index in fresh -> index in gone)

import { encode } from '../base/enc.mjs';
import { idOf, idToBytes, isId } from '../base/hash.mjs';
import { placeKey } from '../truth/nodes.mjs';
import { bodyHash, normalBody } from './reader/tokens.mjs';

// 2: the body of an element leaves out the pieces of an inline script inside it, and the
// body of a CSS rule with several selectors is counted once (ownBodies).
export const MATCH_FORMAT = 2;

// The threshold of a match by likeness, in percent of shared lines over all lines.
// 60 is the careful start: of ten lines, two may change (8 shared of 12 = 66), three may
// not (7 of 13 = 53). It was NOT yet measured on the gold projects (graph/measure.mjs).
// It may only be raised: lowering it would join nodes that
// earlier builds kept apart.
export const SIMILAR_MIN = 60;
export const SIMILAR_MIN_LINES = 3;

// How many left-over pieces of one side step 4 looks at (the first ones, in the order they
// were handed in): every pair of them is compared, so the work is bounded by this number
// squared. A fixed number, so the result stays a function of the change alone.
export const SIMILAR_MAX_PIECES = 200;

export function nodeId(storeId, kind, path, qual, n = 1) {
  const parts = [idToBytes(storeId, 'record'), kind, path, qual];
  if (n > 1) parts.push(n);
  return idOf('node', encode(parts));
}

export const isNodeId = (text) => isId(text, 'node');

// ── the body of a piece that other pieces stand in ───────────────────────────

const noEmptyLines = (text) => normalBody(text).split('\n').filter((l) => l.trim() !== '').join('\n');

// reading: what readText gave for a file. bytes: the UTF-8 bytes of the text that was read
// (the offsets of a piece are byte offsets into them). Returns a reading with the same
// pieces, where the body of every piece that holds other pieces is the hash of its own
// lines only. The reading that was handed in is not changed.
export function ownBodies(reading, bytes) {
  const pieces = reading.pieces;
  const byQual = new Map();
  for (const p of pieces) if (!byQual.has(p.qual)) byQual.set(p.qual, p);
  const inside = new Map(); // a piece -> the pieces that stand directly in it
  const file = pieces.find((p) => p.kind === 'file') || null;
  const around = elementAround(pieces);
  for (const p of pieces) {
    if (p.kind === 'file') continue;
    const holder = p.parent !== null && byQual.has(p.parent) && byQual.get(p.parent) !== p ? byQual.get(p.parent) : around.get(p) || file;
    if (!holder) continue;
    if (!inside.has(holder)) inside.set(holder, []);
    inside.get(holder).push(p);
  }
  const out = pieces.map((p) => {
    const held = inside.get(p);
    if (!held) return p;
    const from = Math.min(p.start, bytes.length);
    const to = Math.min(p.end, bytes.length);
    const cuts = held
      .map((c) => [Math.max(from, Math.min(c.start, to)), Math.max(from, Math.min(c.end, to))])
      .filter(([a, b]) => b > a)
      .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const kept = [];
    let at = from;
    for (const [a, b] of cuts) {
      if (a > at) kept.push(bytes.subarray(at, a));
      if (b > at) at = b;
    }
    if (to > at) kept.push(bytes.subarray(at, to));
    // A line break stands where a piece was cut out, so that the text before it and the
    // text after it never run into one line.
    const own = kept.map((part) => part.toString('utf8')).join('\n');
    return { ...p, body: bodyHash(noEmptyLines(own)) };
  });
  // The selectors of one rule ("html, body { … }"): the body of the rule is counted once.
  const rules = new Map(); // "start end" -> how many selectors of that rule were seen
  for (let k = 0; k < out.length; k += 1) {
    const p = out[k];
    if (p.kind !== 'selector') continue;
    const span = `${p.start} ${p.end}`;
    const seen = rules.get(span) || 0;
    rules.set(span, seen + 1);
    if (seen > 0) out[k] = { ...p, body: bodyHash(`selector ${p.sig}`) };
  }
  return { ...reading, pieces: out };
}

// The element of a page that stands around a piece which names no piece it stands in: the
// pieces of an inline script (a function written inside <div id="page">). Map piece ->
// the innermost piece of the kind 'element' whose span holds the whole piece. Elements
// name the element around them themselves (their parent), and no other language has
// elements, so this changes nothing outside a page. One sweep over both lists, sorted by
// where they start: the work grows with the number of pieces, not with its square.
function elementAround(pieces) {
  const out = new Map();
  const elements = pieces.filter((p) => p.kind === 'element' && p.end > p.start).sort((a, b) => a.start - b.start || b.end - a.end);
  if (!elements.length) return out;
  const rest = pieces.filter((p) => p.kind !== 'element' && p.kind !== 'file' && p.parent === null).sort((a, b) => a.start - b.start);
  const open = []; // the elements that hold the place the sweep stands at, the outermost first
  let next = 0;
  for (const p of rest) {
    while (next < elements.length && elements[next].start <= p.start) {
      const e = elements[next];
      while (open.length && open[open.length - 1].end <= e.start) open.pop();
      open.push(e);
      next += 1;
    }
    while (open.length && open[open.length - 1].end <= p.start) open.pop();
    for (let k = open.length - 1; k >= 0; k -= 1) {
      if (p.end <= open[k].end) {
        out.set(p, open[k]);
        break;
      }
    }
  }
  return out;
}

// ── the measure ──────────────────────────────────────────────────────────────

// The lines of a text that the measure counts: the normal form, each line trimmed, no
// empty line. (Trimmed, so that a function that moves into a class and is indented one step
// more is still the same lines.)
export function linesOf(text) {
  return normalBody(String(text)).split('\n').map((l) => l.trim()).filter((l) => l !== '');
}

// Shared lines over all lines, in percent, rounded down. Two empty lists give 0.
export function similarity(a, b) {
  if (!a.length || !b.length) return 0;
  const count = new Map();
  for (const line of a) count.set(line, (count.get(line) || 0) + 1);
  let shared = 0;
  for (const line of b) {
    const left = count.get(line) || 0;
    if (left > 0) {
      shared += 1;
      count.set(line, left - 1);
    }
  }
  const all = a.length + b.length - shared;
  return Math.floor((shared * 100) / all);
}

// ── matching the left-over pieces of one change ──────────────────────────────
//
//   gone    [{ path, qual, kind, name, body, born: { path, qual } }]   old pieces with no
//           piece of their qual in the new version of their file (path and qual: where the
//           piece stood before the change; born: where its node was born)
//   fresh   [{ path, qual, kind, name, body }]                         new pieces with no node
//   renames [[from path, to path]]         the rename records of the change
//   corrections   correctionIndex(store) of truth/nodes.mjs, or null
//   lines(side, index) -> [line] | null    the lines of a piece's text ('gone' or 'fresh');
//           null when the text cannot be read (hidden, not on this machine). Asked only in
//           step 4 and only for pieces that are still open.
// Returns Map(index in fresh -> index in gone). Both lists are taken in the order they are
// handed in; the caller hands them in sorted by path, then by their order in the file.
export function matchMoved({ gone, fresh, renames = [], corrections = null, lines = null }) {
  const pairs = new Map(); // fresh index -> gone index
  const taken = new Set(); // gone indexes that are matched
  const take = (f, g) => {
    pairs.set(f, g);
    taken.add(g);
  };
  const keyNow = (p) => placeKey(p.path, p.qual);
  const forbidden = (g, f) => {
    if (!corrections) return false;
    const b = keyNow(fresh[f]);
    return corrections.not(keyNow(gone[g]), b) || corrections.not(placeKey(gone[g].born.path, gone[g].born.qual), b);
  };

  // 1. a person's correction
  if (corrections && corrections.size > 0) {
    for (let f = 0; f < fresh.length; f++) {
      const wanted = corrections.same(keyNow(fresh[f]));
      if (!wanted.length) continue;
      for (let g = 0; g < gone.length; g++) {
        if (taken.has(g)) continue;
        if (wanted.includes(keyNow(gone[g])) || wanted.includes(placeKey(gone[g].born.path, gone[g].born.qual))) {
          take(f, g);
          break;
        }
      }
    }
  }

  // 2. the rename records of the change
  if (renames.length) {
    const goneAt = new Map();
    for (let g = 0; g < gone.length; g++) if (!taken.has(g) && !goneAt.has(keyNow(gone[g]))) goneAt.set(keyNow(gone[g]), g);
    const target = new Map(); // to path -> from paths
    for (const pair of renames) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      if (!target.has(pair[1])) target.set(pair[1], []);
      target.get(pair[1]).push(pair[0]);
    }
    for (let f = 0; f < fresh.length; f++) {
      if (pairs.has(f)) continue;
      for (const source of target.get(fresh[f].path) || []) {
        const g = goneAt.get(placeKey(source, fresh[f].qual));
        if (g === undefined || taken.has(g) || forbidden(g, f)) continue;
        take(f, g);
        break;
      }
    }
  }

  // 3. the same body and the same kind
  {
    const groups = new Map(); // kind + body -> { gone: [g], fresh: [f] }
    const groupOf = (p) => {
      const key = `${p.kind}\0${Buffer.from(p.body).toString('hex')}`;
      if (!groups.has(key)) groups.set(key, { gone: [], fresh: [] });
      return groups.get(key);
    };
    for (let g = 0; g < gone.length; g++) if (!taken.has(g) && gone[g].body) groupOf(gone[g]).gone.push(g);
    for (let f = 0; f < fresh.length; f++) if (!pairs.has(f) && fresh[f].body) groupOf(fresh[f]).fresh.push(f);
    for (const group of groups.values()) {
      if (!group.gone.length || !group.fresh.length) continue;
      if (group.gone.length === 1 && group.fresh.length === 1) {
        if (!forbidden(group.gone[0], group.fresh[0])) take(group.fresh[0], group.gone[0]);
        continue;
      }
      const names = new Map(); // name -> { gone: [g], fresh: [f] }
      const nameOf = (name) => {
        if (!names.has(name)) names.set(name, { gone: [], fresh: [] });
        return names.get(name);
      };
      for (const g of group.gone) nameOf(gone[g].name).gone.push(g);
      for (const f of group.fresh) nameOf(fresh[f].name).fresh.push(f);
      for (const n of names.values()) {
        if (n.gone.length === 1 && n.fresh.length === 1 && !forbidden(n.gone[0], n.fresh[0])) take(n.fresh[0], n.gone[0]);
      }
    }
  }

  // 4. a similar body and the same kind
  if (typeof lines === 'function') {
    const openGone = [];
    for (let g = 0; g < gone.length && openGone.length < SIMILAR_MAX_PIECES; g++) if (!taken.has(g) && gone[g].kind !== 'file') openGone.push(g);
    const openFresh = [];
    for (let f = 0; f < fresh.length && openFresh.length < SIMILAR_MAX_PIECES; f++) if (!pairs.has(f) && fresh[f].kind !== 'file') openFresh.push(f);
    if (openGone.length && openFresh.length) {
      const text = new Map();
      const linesFor = (side, index) => {
        const key = `${side}${index}`;
        if (!text.has(key)) {
          const got = lines(side, index);
          text.set(key, Array.isArray(got) && got.length >= SIMILAR_MIN_LINES ? got : null);
        }
        return text.get(key);
      };
      const scored = [];
      for (const g of openGone) {
        for (const f of openFresh) {
          if (gone[g].kind !== fresh[f].kind || forbidden(g, f)) continue;
          const a = linesFor('gone', g);
          if (!a) break;
          const b = linesFor('fresh', f);
          if (!b) continue;
          const score = similarity(a, b);
          if (score >= SIMILAR_MIN) scored.push([score, g, f]);
        }
      }
      // Best first; with the same score the earlier piece, so the result has one order.
      scored.sort((x, y) => y[0] - x[0] || x[1] - y[1] || x[2] - y[2]);
      for (const [, g, f] of scored) {
        if (taken.has(g) || pairs.has(f)) continue;
        take(f, g);
      }
    }
  }

  return pairs;
}
