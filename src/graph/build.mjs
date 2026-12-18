// THE BUILD OF THE GRAPH. This file owns every write to the `g.*` maps of the
// derived store (graph/graph.mjs lists them and reads them).
//
//   GRAPH_LAYOUT                    the number of the layout of the g.* maps. A derived
//                                   store with another number has its g.* maps emptied.
//   bringUp(store, line, opts?)     brings the index of a line up to the head of the line.
//                                   -> { head, changes, files, linked, problems, rebuilt,
//                                        oldFormat }
//                                   opts.rebuild: empty the whole graph first. oldFormat:
//                                   the graph had been built by an older format of the
//                                   reader (or of the body or the matching of a piece), so
//                                   it was emptied and built again, as by opts.rebuild.
//   buildGraph(store, line, opts?)  bringUp, and the numbers of graphStatus with it
//   graphStatus(store, line)        where the index stands, why it is behind, and the size
//                                   of each part (the files; the graph); it changes nothing
//   dropHidden(store)               drops the readings of every hidden content, now
//   GONE_MAX, FRESH_MAX             the limits of one step (below)
//   addLinkSource(fn)               a further source of links out of a file, called like
//                                   resolveFile (the register in the graph)
//   MAX_FILE_BYTES_RULE, MAX_FILE_BYTES_DEFAULT   the setting `graph.max_file_bytes`
//
// THE LINKS are not worked out here. The build calls two functions and stores what they
// return (their contracts are in the headers of the two files):
//   resolveFile(view, path, reading)       graph/links.mjs     links out of one file
//   resolveChannels(view, changedPaths)    graph/channels.mjs  links across layers
// The build itself makes only the 'contains' links (a file contains its pieces, a class its
// methods).
//
// ── WHY A BUILD FROM NOTHING GIVES THE SAME GRAPH ────────────────────────────
//
// Every step is a pure function of the truth: no time, nothing random, no order of arrival.
//
//   The index of a line at a change = step(the index at its first parent, the change).
//
// A node's id is made of where it was BORN, so it depends on the history. That is why the
// build walks the first-parent chain of the line from its first change, change by change,
// and why "from nothing" does the same walk again. The step of one change (step()):
//   A. for every file the change touched: the old pieces that have no piece of their qual
//      in the new version are GONE;
//   B. the new pieces that have no node yet are FRESH; gone and fresh are matched
//      (graph/identity.mjs: a person's correction, the rename records, the same body, a
//      similar body);
//   C. a gone piece nothing matched dies: its links are removed with it;
//   D. every touched file is written: a piece with the same path and qual keeps its node, a
//      matched piece takes the node of the gone one (a move: no new version unless its body
//      changed), every other piece is born.
// Fixed limits keep the memory of one step bounded and are part of the function: at most
// GONE_MAX gone and FRESH_MAX fresh pieces of one change are matched (the first ones, in
// the order of the paths); the rest die and are born.
//
// The links are a function of the state at the head only, so they are worked out once per
// build, after the walk: for every file a change touched, and for every file that names
// something a change did something to (the map g.ref: who names what). A file that hands
// names on from other files (a re-export; g.ref lists them under "#reexport") passes that
// on to the files that import from it, along the whole chain (applyTriggers), and a file
// whose re-exports changed triggers its importers (writeFile). Then the links across
// layers, for the same files.
//
// What the index was built with stands beside it (the "stamp" in g.head): the layout, the
// formats of the reader and of the matching, the setting graph.max_file_bytes, the number
// of records of the log `nodes` (a person's corrections), the number of hidden contents,
// and the format of the links inside a language (graph/links.mjs: LINKS_FORMAT).
// When one of them is another, the index of the line is built again from nothing. So is it
// when the line was moved to a change that is not built on the change the index stands at
// (an undo). When a format of what all lines share is another (the reading, the body or
// the matching of a piece: behindWhy says 'format'), the whole graph is emptied first, as
// by `graph rebuild`: the readings, nodes and numbers of the old format would otherwise
// stay behind unused, and the graph would not be the one a rebuild gives.
//
// WHAT IS NOT READ. A content that is hidden (grayOf) is never handed to a reader, and the
// reading of a content that was hidden later is dropped. A file larger than
// graph.max_file_bytes, a file that is not text (a zero byte, or bytes that are not UTF-8),
// a symbolic link, a link to another repository and a content that is not on this machine
// are ONE node of the kind 'file'.
//
// THE LAYERING TEST NEEDS ONE NARROW RULE FOR THIS FILE: it imports
// src/truth/record-writer.mjs for derivedWriterOf, the handle that writes worked-out data.
// It takes nothing else from that module: no record of the truth is written here. (The
// rule of the layers: this file is the one of the graph that may do so.)

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { setGraphServer } from '../door/nodes.mjs';
import { grayOf, grayQueue } from '../truth/gray.mjs';
import { correctionIndex, correctionsSeq } from '../truth/nodes.mjs';
import { derivedWriterOf } from '../truth/record-writer.mjs';
import { checkRefName, resolve } from '../truth/refs.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { resolveChannels } from './channels.mjs';
import {
  GraphRows,
  WORDS_HEAD,
  WORDS_MAP,
  WORDS_MAX,
  contentKey,
  decodeAt,
  decodeIds,
  decodePaths,
  decodeVersions,
  decodeWat,
  encodeAt,
  encodeWat,
  longPathOf,
  encodeIds,
  encodeNode,
  encodePaths,
  encodeVersions,
  fileOnlyReading,
  graphOf,
  lineKey,
  mapsOf,
  nameKey,
  nodeKey,
  numKey,
  packLinks,
  pathKey,
  pointOf,
  unpackLinks,
  viewOf,
  wordKey,
  wordStateOf,
} from './graph.mjs';
import { WORDS_FORMAT, packNumbers, unpackNumbers, unpackWords } from './words.mjs';
import { MATCH_FORMAT, linesOf, matchMoved, nodeId } from './identity.mjs';
import { LINKS_FORMAT, resolveFile } from './links.mjs';
import { READING_FORMAT, bytesLimitOf, isWordLanguage, languageOf } from './reader/index.mjs';
import { BODY_FORMAT } from './reader/tokens.mjs';
import { buildBudget, cachedRows } from './row-cache.mjs';
import { AHEAD_BYTES, AHEAD_FILES, HELPER_MIN_FILES, ReadPool, helpersFor, packedReadingOf, packedWordsOf, textOf } from './read-pool.mjs';

// 2: a node has a number inside the derived store, and every row names a node by it; the
// words of a link (kind, how, score, rule) are kept once per line (graph.mjs says the rows).
export const GRAPH_LAYOUT = 2;

// The largest file that is handed to a reader. A setting of the rule book with a range
// (not yet in truth/rulebook.mjs); until it is there,
// the default holds.
export const MAX_FILE_BYTES_RULE = 'graph.max_file_bytes';
export const MAX_FILE_BYTES_DEFAULT = 2 * 1024 * 1024;

// The limits of one step (see the header). Fixed numbers: they are part of the function.
export const GONE_MAX = 5000;
export const FRESH_MAX = 20000;

const BATCH_CHANGES = 200; // changes of the walk in one write
const BATCH_ENTRIES = 2000; // or this many touched files
const LINK_BATCH = 200; // files whose links are worked out in one write
const CHANNEL_BATCH = 300; // files handed to resolveChannels at once
const LISTS_KEPT = 6000; // rows the build holds before it writes them
const TEXTS_KEPT = 8;

// THE INDEX OF WORDS (graph/words.mjs says what it holds). Like the links it is a
// function of the state at the head only, so it is brought up once per build, after the
// walk, for the files a change touched (the map g.wdirty) and for nothing else.
//   WHEN IT IS BUILT. By `graph build` (buildGraph), and whenever the index of a line is
//   built from nothing. Once a line has it, every bring-up keeps it up to date. A line whose
//   graph was built before there was an index of words is NOT given one by an ask: its
//   search says that there is none and names `graph build`.
//   THE BOUND OF ONE BUILD: at most WORDS_PASS_FILES files and WORDS_PASS_BYTES bytes of
//   text are brought up by one bring-up. Past that it stops and says so (words.stopped);
//   the files that wait stay in g.wdirty, the search says that the index is not complete,
//   and the next build goes on where this one stopped.
export const WORDS_PASS_FILES = 50000;
// The most packed words that helpers made may wait for the pass of the words in memory.
export const WORDS_PASS_BYTES = 512 * 1024 * 1024;
const WORDS_BATCH = 400; // files whose words are brought up in one write
// THE CHECKS OF THE LOGS, ONCE PER STEP OF FILES. Whether a content is hidden (gray.mjs
// grayOf) or signed as lost (repair.mjs lostContent) starts with the newest row of a log of
// the records. Asked for every file, that question was a third of the build of a large
// project. The build asks it once per STEADY_FILES files instead: each step of files runs
// in a steady stretch of the records (records-sqlite.mjs steady), where the newest row of a
// log is read once and kept. A hide written while the build runs is seen at the next step
// (and a reading of a content hidden later is dropped by the next build, sweepHidden).
const STEADY_FILES = 400;
function* steps(list) {
  for (let from = 0; from < list.length; from += STEADY_FILES) yield [from, list.slice(from, from + STEADY_FILES)];
}

// The parts in which a pass of the words from nothing writes the lists of the words.
const WORD_PARTS = 16;
// About what one word and one number of its list take in memory while the lists are gathered.
const POST_WORD_BYTES = 200;
const POST_NUMBER_BYTES = 24;
// The lists (of paths, of file numbers) a build from nothing hands to its helpers to pack:
// those this long or longer.
const PATHS_HELPED_FROM = 16;
const NUMBERS_HELPED_FROM = 48;
const partOf = (word) => {
  let h = 2166136261;
  for (let i = 0; i < word.length; i += 1) h = Math.imul(h ^ word.charCodeAt(i), 16777619);
  return (h >>> 0) % WORD_PARTS;
};

const CHANNEL_KINDS = ['http-call', 'route', 'sql', 'table', 'event-emit', 'event-on', 'key-read', 'key-write', 'middleware'];
const HOW = ['extracted', 'inferred'];
const WORD = /^[a-z][a-z0-9-]{0,39}$/;

const extraSources = [];

// A further source of links out of a file: fn(view, path, reading) -> [link], with the
// contract of resolveFile (graph/links.mjs).
export function addLinkSource(fn) {
  if (typeof fn !== 'function') fail('FAULT', 'a source of links is a function');
  extraSources.push(fn);
}

function maxFileBytes(store) {
  const v = rulesOf(store)[MAX_FILE_BYTES_RULE];
  return Number.isSafeInteger(v) && v > 0 ? v : MAX_FILE_BYTES_DEFAULT;
}

// How many contents are hidden. Remembered per store while the log `gray` stands.
const hiddenSeen = new WeakMap();
function hiddenCount(store) {
  const seq = store.records.head('gray').seq;
  if (seq === 0) return 0;
  const seen = hiddenSeen.get(store);
  if (seen && seen.seq === seq) return seen.count;
  const count = grayQueue(store).length;
  hiddenSeen.set(store, { seq, count });
  return count;
}

// What an index is built with. Two indexes with the same stamp at the same change are equal.
function stampOf(store) {
  return encode([GRAPH_LAYOUT, READING_FORMAT, BODY_FORMAT, MATCH_FORMAT, maxFileBytes(store), correctionsSeq(store), hiddenCount(store), LINKS_FORMAT]);
}

// The places in the stamp of the formats of what every line shares: the reading of a
// content, the body of a piece and the matching that gives a piece its id.
const SHARED_FORMATS = [1, 2, 3];

// Why the index of a line, whose head row is `st`, is not what a build would give now:
//   null      it is (or there is no index at all)
//   'format'  it was built by an older program: the reading, the body or the matching of a
//             piece had another format. The readings, the nodes and the numbers that every
//             line shares were made in that format too, so the whole graph is emptied and
//             built again, exactly as `graph rebuild` does.
//   'stamp'   it was built with another setting, other corrections or other hidden content
//   'line'    the line has moved since
function behindWhy(st, stamp, head) {
  if (!st || !st.change) return null;
  if (!st.stamp.equals(stamp)) {
    let old = null;
    let now = null;
    try {
      old = decode(st.stamp);
      now = decode(stamp);
    } catch {
      return 'format';
    }
    if (!Array.isArray(old) || !Array.isArray(now)) return 'format';
    return SHARED_FORMATS.some((i) => old[i] !== now[i]) ? 'format' : 'stamp';
  }
  return st.change === head ? null : 'line';
}

// The rows and bytes of each map, as the head rows keep them: { <name>: [rows, bytes] },
// where <name> is the word after "g." ("at", "out", "read", …).
function perMapOf(m) {
  const out = {};
  if (m && typeof m === 'object' && !Array.isArray(m)) {
    for (const name of Object.keys(m)) {
      const v = m[name];
      if (Array.isArray(v) && v.length === 2 && Number.isSafeInteger(v[0]) && Number.isSafeInteger(v[1])) out[name] = [v[0], v[1]];
    }
  }
  return out;
}

const shortName = (map) => map.split('.')[1];

function decodeHead(row) {
  if (!row) return null;
  try {
    const v = decode(row.value);
    const n = Array.isArray(v.n) && v.n.length === 5 ? v.n : [0, 0, 0, 0, 0];
    return { change: v.c ? idFromBytes(v.c, 'change') : null, stamp: v.s instanceof Uint8Array ? Buffer.from(v.s) : Buffer.alloc(0), n: { files: n[0], nodes: n[1], links: n[2], rows: n[3], bytes: n[4] }, per: perMapOf(v.m) };
  } catch {
    return null;
  }
}

function decodeShared(row) {
  if (!row) return null;
  try {
    const v = decode(row.value);
    const n = Array.isArray(v.n) && v.n.length === 2 ? v.n : [0, 0];
    return { layout: v.layout, rows: n[0], bytes: n[1], per: perMapOf(v.m) };
  } catch {
    return null;
  }
}

const encodeShared = (shared, per) => encode({ layout: GRAPH_LAYOUT, n: [shared.rows, shared.bytes], m: per });

const byQualOf = (reading) => {
  const out = new Map();
  for (const p of reading.pieces) if (!out.has(p.qual)) out.set(p.qual, p);
  return out;
};

// The key of g.ref that lists the files with a re-export (`export { a } from './b.js'`).
const REEXPORT_KEY = '#reexport';
// The files an import is measured from, by language (the keys fileKeysOf gives them).
const ROOT_FILES = { go: ['go.mod'], rust: ['lib', 'main'] };

// What a file hands on from other files, as one text: its re-exports in the order written.
function handedOnOf(reading) {
  const out = [];
  for (const r of reading.refs) if (r.kind === 'import' && r.re) out.push(`${r.module}\n${r.name}\n${r.as || ''}`);
  return out.join('\n\n');
}

// The names a file is found by in g.ref: what its refs name.
function refKeysOf(reading) {
  const keys = new Set();
  const add = (text) => {
    const key = nameKey(text);
    if (key) keys.add(key);
  };
  for (const r of reading.refs) {
    if (r.name && r.name !== '*') add(r.name);
    if (r.kind === 'import' && typeof r.module === 'string') {
      for (const part of r.module.split(/[\\/.:]+/).filter(Boolean).slice(-12)) add(part);
      // The whole module text too: a C# namespace is a piece with the name "A.B".
      if (r.module) add(r.module);
      // A file that hands names on: who imports from it hangs on what it hands on.
      if (r.re) keys.add(REEXPORT_KEY);
      // What an import of these languages is measured from (graph/links.mjs): the go.mod
      // above a Go file, the lib.rs or main.rs at the root of a Rust crate.
      for (const name of ROOT_FILES[reading.language] || []) add(name);
    }
    if (r.kind === 'route' && r.as) {
      add(r.as);
      for (const part of r.as.split('.').filter(Boolean)) add(part);
    }
    if (CHANNEL_KINDS.includes(r.kind)) keys.add(`#${r.kind}`);
  }
  return keys;
}

// The names a file is looked for by, when another file imports it: its name, its name
// without the extension, and the name of its folder.
function fileKeysOf(path) {
  const parts = path.split('/');
  const base = parts[parts.length - 1];
  const keys = [nameKey(base)];
  const dot = base.lastIndexOf('.');
  if (dot > 0) keys.push(nameKey(base.slice(0, dot)));
  if (parts.length > 1) keys.push(nameKey(parts[parts.length - 2]));
  return keys.filter(Boolean);
}

// The stored form of each kind of list: [unpack(bytes, build), pack(list, build)].
const LIST_CODECS = {
  ids: [(bytes, b) => decodeIds(bytes, b.rows.idOf), (list, b) => encodeIds(list, b.rows.numOf)],
  paths: [decodePaths, encodePaths],
  links: [(bytes, b) => unpackLinks(bytes, b.rows.idOf, b.rows.wordAt), (list, b) => packLinks(list, b.rows.numOf, b.wordOf)],
  vers: [decodeVersions, encodeVersions],
};

// One build of one line. It is used for one call of bringUp and thrown away: after a
// refusal in the middle of a write nothing of what it remembers is believed.
class Build {
  constructor(store, line) {
    this.store = store;
    this.line = line;
    this.lk = lineKey(line);
    this.maps = mapsOf(this.lk);
    this.w = derivedWriterOf(store);
    this.rows = new GraphRows(this.w, this.lk, store.id);
    this.max = maxFileBytes(store);
    this.stamp = stampOf(store);
    this.fixes = null;
    this.lists = new Map(); // rows that are lists, held until flush: map + key -> { map, key, kind, value, dirty }
    this.texts = new Map(); // content id -> the bytes of its text, for the measure of likeness
    this.triggers = new Set();
    this.marked = new Set();
    this.n = { files: 0, nodes: 0, links: 0, rows: 0, bytes: 0 };
    this.shared = { rows: 0, bytes: 0 };
    this.per = {}; // the rows and bytes of each map of this line: { at: [rows, bytes], … }
    this.sharedPer = {}; // the same for the maps every line shares (read, node, id)
    this.done = { changes: 0, files: 0, linked: 0, problems: 0 };
    // The helpers that read files on the other cores (read-pool.mjs): started when a change
    // has enough files to read, closed when the changes are written.
    this.helpersAsked = undefined; // --helpers N, or undefined: worked out from the machine
    this.pool = null; // the helpers, once started; false: this build has none
    this.ahead = null; // the entries of the change being written: { entries, index, next }
    this.ready = new Map(); // contentKey -> the packed reading a helper made (null: not text)
    // contentKey(hash, null) -> { packed, size }: the words of a content a helper worked
    // out, for the pass of the words (wordsOfContent); kept up to buildBudget() bytes.
    this.readyWords = new Map();
    this.readyWordsBytes = 0;
    this.readyWordsMax = 0; // set by bringUp: buildBudget()
    // The lists of the words gathered by a pass of the words from nothing (coldWordPass):
    // about the bytes they take, and whether some were written already.
    this.postBytes = 0;
    this.postsWritten = false;
    this.wordOf = this.wordOf.bind(this);
    this.wordsOn = false; // this build keeps the index of words of the line
    this.posts = new Map(); // word -> { set: the numbers of the files that hold it, dirty }
  }

  get corrections() {
    if (!this.fixes) this.fixes = correctionIndex(this.store);
    return this.fixes;
  }

  // ── rows, with the count of what the graph holds ──────────────────────────

  isShared(map) {
    return map === 'g.read' || map === 'g.node' || map === 'g.id' || map === WORDS_MAP;
  }

  // Counts a row that comes (rows 1), goes (rows -1) or changes its size (rows 0).
  count(map, rows, bytes) {
    const shared = this.isShared(map);
    const b = shared ? this.shared : this.n;
    b.rows += rows;
    b.bytes += bytes;
    const per = shared ? this.sharedPer : this.per;
    const name = shortName(map);
    const have = per[name] || [0, 0];
    per[name] = [have[0] + rows, have[1] + bytes];
  }

  put(map, key, value) {
    const old = this.w.get(map, key);
    const size = Buffer.byteLength(key, 'utf8');
    this.count(map, old ? 0 : 1, value.length + size - (old ? old.value.length + size : 0));
    this.w.set(map, key, value);
  }

  drop(map, key) {
    const old = this.w.get(map, key);
    if (!old) return;
    this.count(map, -1, -(old.value.length + Buffer.byteLength(key, 'utf8')));
    this.w.del(map, key);
  }

  // A row that is a list (the ids of a name, the paths of a ref name, the links of a node,
  // its versions). It is held and written at the next flush, so that the row of a name or
  // of a node that many files touch is written once per write and not once per file.
  list(map, key, kind) {
    const k = `${map}\n${key}`;
    let e = this.lists.get(k);
    if (!e) {
      const row = this.w.get(map, key);
      e = { map, key, kind, value: row ? LIST_CODECS[kind][0](row.value, this) : [], dirty: false };
      this.lists.set(k, e);
    }
    return e;
  }

  flush() {
    // In a build from nothing the lists of paths are packed by the helpers (the same
    // function, encodePaths, on the same list): only the long ones, the short ones are not
    // squeezed and cost less here than the trip.
    const packed = new Map();
    if (this.raw) {
      const long = [];
      for (const e of this.lists.values()) if (e.dirty && e.kind === 'paths' && e.value.length >= PATHS_HELPED_FROM) long.push(e);
      if (long.length && this.helping(long.length)) {
        const got = this.pool.run(long.map((e) => ({ kind: 'paths', list: e.value })));
        for (const [i, bytes] of got) packed.set(long[i], bytes);
      }
    }
    for (const e of this.lists.values()) {
      if (!e.dirty) continue;
      if (e.value.length) this.put(e.map, e.key, packed.get(e) || LIST_CODECS[e.kind][1](e.value, this));
      else this.drop(e.map, e.key);
      e.dirty = false;
    }
    if (this.lists.size > LISTS_KEPT) this.lists.clear();
  }

  writeHead(change) {
    const n = this.n;
    this.w.set('g.head', this.line, encode({ c: change ? idToBytes(change, 'change') : null, s: this.stamp, n: [n.files, n.nodes, n.links, n.rows, n.bytes], m: this.per }));
    this.w.set('g.head', '*', encodeShared(this.shared, this.sharedPer));
  }

  // ── the numbers of the nodes and the words of the links ───────────────────

  // The key of the rows of a node (its number), or null for an id that has no number.
  nk(id) {
    const num = this.rows.numOf(id);
    return num === null ? null : numKey(num);
  }

  // Gives a node its number. The next number is read from its row at this moment (inside
  // the write that is open), so two builds never give the same number.
  number(id) {
    const row = this.w.get('g.head', '#');
    const num = row ? decode(row.value) : 1;
    this.w.set('g.head', '#', encode(num + 1));
    this.put('g.id', nodeKey(id), encode(num));
    this.rows.remind(id, num);
    return num;
  }

  // Writes the row of a node. A node that has no number yet gets one.
  putNode(id, row) {
    let num = this.rows.numOf(id);
    if (num === null) num = this.number(id);
    this.put('g.node', numKey(num), encodeNode(row, id, this.store.id));
  }

  // The number of [kind, how, score, rule] in the words of this line; a new one gets the
  // next number. null when the line has WORDS_MAX words already: the link keeps its own.
  wordOf(kind, how, score, rule) {
    const key = wordKey(kind, how, score, rule);
    let dict = this.rows.words();
    let n = dict.index.get(key);
    if (n !== undefined) return n;
    // Another build may have written words since these were read: the next number is free
    // only when no row has it.
    if (this.w.get(this.maps.word, numKey(dict.list.length))) {
      this.rows.forgetWords();
      dict = this.rows.words();
      n = dict.index.get(key);
      if (n !== undefined) return n;
    }
    if (dict.list.length >= WORDS_MAX) return null;
    n = dict.list.length;
    const word = [kind, how, score, rule];
    this.put(this.maps.word, numKey(n), encode(word));
    dict.list[n] = word;
    dict.index.set(key, n);
    return n;
  }

  // Deletes every row of a map: in one statement when the database can, else a page at a
  // time.
  emptyMap(map) {
    if (typeof this.w.clearMap === 'function') {
      this.w.clearMap(map);
      return;
    }
    for (;;) {
      const rows = this.w.keys(map, '', 1000);
      if (!rows.length) return;
      this.w.transaction(() => {
        for (const row of rows) this.w.del(map, row.key);
      });
    }
  }

  // The lines that have a graph now (their head row names a change).
  builtLines() {
    const out = [];
    for (const row of this.w.keys('g.head', '')) {
      if (row.key === '*' || row.key === '#') continue;
      const h = decodeHead(row);
      if (h && h.change) out.push(row.key);
    }
    return out;
  }

  // The mark of the lines whose graph was emptied because the whole graph was built again
  // for another line (map g.gone: line -> { by: that line, why: 'format' | 'rebuild' }), so
  // that `graph status` of such a line says so. A line's mark goes when its graph is built.
  markEmptied(lines, by, why) {
    if (!lines.length) return;
    this.w.transaction(() => {
      for (const l of lines) this.w.set(GONE_MAP, l, encode({ by, why }));
    });
  }

  dropEmptiedMark() {
    if (this.w.get(GONE_MAP, this.line)) this.w.transaction(() => this.w.del(GONE_MAP, this.line));
  }

  // Another layout (or a rebuild that was asked for): every g.* map is emptied.
  emptyAll() {
    for (const map of this.w.maps()) if (map.startsWith('g.')) this.emptyMap(map);
    this.n = { files: 0, nodes: 0, links: 0, rows: 0, bytes: 0 };
    this.shared = { rows: 0, bytes: 0 };
    this.per = {};
    this.sharedPer = {};
    this.lists.clear();
    this.rows.reset();
    this.w.transaction(() => this.w.set('g.head', '*', encodeShared(this.shared, this.sharedPer)));
  }

  // Reads the layout and the counts. Returns the head row of this line, or null.
  open() {
    const shared = decodeShared(this.w.get('g.head', '*'));
    if (!shared || shared.layout !== GRAPH_LAYOUT) this.emptyAll();
    else {
      this.shared = { rows: shared.rows, bytes: shared.bytes };
      this.sharedPer = shared.per;
    }
    const head = decodeHead(this.w.get('g.head', this.line));
    if (head) {
      this.n = { ...head.n };
      this.per = head.per;
    }
    return head;
  }

  // Empties the index of this line. The nodes stay for the other lines they are on.
  clearLine() {
    // First the mark that the line stands at nothing: a build that is stopped here starts
    // here again.
    this.w.transaction(() => this.writeHead(null));
    for (;;) {
      const rows = this.w.keys(this.maps.at, '', 500);
      if (!rows.length) break;
      this.w.transaction(() => {
        for (const row of rows) {
          for (const [, id] of decodeAt(row.value, this.rows.idOf).nodes) this.leaveLine(id);
          this.w.del(this.maps.at, row.key);
        }
        this.writeHead(null);
      });
    }
    for (const map of [this.maps.out, this.maps.in, this.maps.name, this.maps.ref, this.maps.ver, this.maps.dirty, this.maps.chan, this.maps.word, this.maps.text, this.maps.wat, this.maps.wdirty]) this.emptyMap(map);
    this.n = { files: 0, nodes: 0, links: 0, rows: 0, bytes: 0 };
    this.per = {};
    this.lists.clear();
    this.posts.clear();
    this.rows.forgetWords();
    this.w.transaction(() => this.writeHead(null));
  }

  // A node is no longer on this line. Its row goes when it is on no line at all. (Its
  // number stays its own: the row of g.id is kept, and so are its versions.)
  leaveLine(id) {
    const row = this.rows.node(id);
    if (!row || row.at[this.lk] === undefined) return;
    delete row.at[this.lk];
    if (Object.keys(row.at).length) this.putNode(id, row);
    else this.drop('g.node', this.nk(id));
  }

  // ── readings ──────────────────────────────────────────────────────────────

  // The reading of one content at one path: { state, language, reading }. Read once per
  // content and language (g.read); hidden content is never read.
  readingOf(path, hash, mode) {
    const only = (state) => ({ state, language: null, reading: fileOnlyReading(path, state, hash) });
    if (mode === 'link' || mode === 'gitlink') return only('link');
    if (grayOf(this.store, hash)) return only('hidden');
    const language = languageOf(path);
    const at = { state: 'read', content: hash, language };
    if (this.rows.stored(hash, language)) return { state: 'read', language, reading: this.rows.readingAt(path, at) };
    const key = contentKey(hash, language);
    if (!this.ready.has(key)) this.readAhead(path);
    if (this.ready.has(key)) {
      // Read by a helper, with the same function on the same bytes (read-pool.mjs).
      const packed = this.ready.get(key);
      this.ready.delete(key);
      if (packed === null) return only('binary');
      return this.keepReading(path, at, hash, language, packed);
    }
    let size = null;
    let bytes = null;
    // A reader that takes bytes (an office file) names its own largest file.
    const max = Math.max(this.max, bytesLimitOf(path));
    try {
      size = this.store.content.sizeOf(hash);
    } catch {
      size = null;
    }
    if (size !== null && size > max) return only('large');
    try {
      bytes = this.store.content.get(hash);
    } catch {
      bytes = null;
    }
    if (!bytes) return only('missing');
    if (bytes.length > max) return only('large');
    // An office file is handed to its reader as bytes; what comes back is its words as text.
    const packed = packedReadingOf(path, bytes);
    if (packed === null) return only('binary');
    return this.keepReading(path, at, hash, language, packed);
  }

  keepReading(path, at, hash, language, packed) {
    this.put('g.read', contentKey(hash, language), packed);
    this.done.files += 1;
    // Read back from the row, so that the first use and every later one see the same thing.
    this.rows.forget(hash, language);
    return { state: 'read', language, reading: this.rows.readingAt(path, at) };
  }

  // Hands the files about to be written, from this one on, to the helpers, which read them
  // on the other cores; what they make waits in this.ready. Only files readingOf would read
  // itself are handed out (the same checks, in the same order); a file not handed out, or
  // not come back, is read by readingOf as before.
  readAhead(path) {
    const ahead = this.ahead;
    if (!ahead || this.pool === false) return;
    // What the helpers were given last time (the window after the one being written) is
    // taken now; then the window after this one is handed out, so that the helpers read it
    // while the main thread writes this one.
    const at = ahead.index.get(path);
    // A file of the window being written that the helpers were not given (too large, not
    // text, …): readingOf reads it itself, and the next window is not waited for.
    if (at === undefined || (ahead.pending && at < ahead.pending.from)) return;
    if (ahead.pending) this.takeWindow(ahead.pending);
    ahead.pending = null;
    if (at >= ahead.next) {
      const now = this.windowFrom(at);
      if (!now) return;
      if (!this.helping(now.jobs.length)) {
        if (this.pool === false || ahead.next >= ahead.entries.length) this.ahead = null;
        return;
      }
      this.takeWindow({ ...now, batch: this.pool.submit(now.jobs) });
    }
    if (this.pool && ahead.next < ahead.entries.length) {
      const next = this.windowFrom(ahead.next);
      if (next && next.jobs.length) ahead.pending = { ...next, batch: this.pool.submit(next.jobs) };
    }
  }

  // The files from entry `from` on that readingOf would read itself (the same checks, in the
  // same order), up to AHEAD_FILES files or AHEAD_BYTES bytes: { jobs, keys }. Moves
  // ahead.next past them.
  windowFrom(from) {
    const ahead = this.ahead;
    const jobs = [];
    const keys = [];
    const taken = new Set();
    let bytesOut = 0;
    let i = from;
    for (; i < ahead.entries.length && jobs.length < AHEAD_FILES && bytesOut < AHEAD_BYTES; i += 1) {
      const e = ahead.entries[i];
      if (!e.hash || e.mode === 'link' || e.mode === 'gitlink' || grayOf(this.store, e.hash)) continue;
      const language = languageOf(e.path);
      const key = contentKey(e.hash, language);
      if (taken.has(key) || this.ready.has(key) || this.rows.stored(e.hash, language)) continue;
      const max = Math.max(this.max, bytesLimitOf(e.path));
      let bytes = null;
      try {
        const size = this.store.content.sizeOf(e.hash);
        if (size !== null && size > max) continue;
        bytes = this.store.content.get(e.hash);
      } catch {
        bytes = null;
      }
      if (!bytes || bytes.length > max) continue;
      taken.add(key);
      // The words too, when this build keeps them and the pass of the words will ask for
      // this content (indexWords: no office or media file, and not larger than this.max).
      const wordsKey = contentKey(e.hash, null);
      const words = this.wordsOn && !isWordLanguage(language) && bytes.length <= this.max && !this.readyWords.has(wordsKey) && this.readyWordsBytes < this.readyWordsMax;
      jobs.push({ kind: 'read', path: e.path, bytes, words });
      keys.push({ key, wordsKey: words ? wordsKey : null, size: bytes.length });
      bytesOut += bytes.length;
    }
    ahead.next = i;
    return { jobs, keys, from };
  }

  // Waits for a window handed to the helpers and keeps what they made.
  takeWindow(w) {
    if (!w.batch) return;
    for (const [j, made] of this.pool.collect(w.batch)) {
      const k = w.keys[j];
      this.ready.set(k.key, made.reading);
      // (Two windows may hold the same content: its words are kept once.)
      if (k.wordsKey && made.words && !this.readyWords.has(k.wordsKey)) {
        this.readyWords.set(k.wordsKey, { packed: made.words, size: k.size });
        this.readyWordsBytes += made.words.length;
      }
    }
  }

  // A build from nothing keeps the rows of the graph it writes in memory, and reads them
  // back from there (row-cache.mjs); on: false gives the plain database handle back.
  keepRows(on) {
    if (on && !this.raw) {
      this.raw = this.w;
      this.w = cachedRows(this.raw, buildBudget());
      this.rows.db = this.w;
    } else if (!on && this.raw) {
      this.w = this.raw;
      this.rows.db = this.raw;
      this.raw = null;
    }
  }

  // Runs fn in a steady stretch of the records (see STEADY_FILES).
  steady(_, fn) {
    return typeof this.store.records.steady === 'function' ? this.store.records.steady(fn) : fn();
  }

  // The helpers, started for a job of `jobs` jobs when there are none yet: true when they
  // are there. Helpers only for a job with enough in it, and only on a machine that has
  // them (read-pool.mjs helpersFor); when it has none, this build asks no more.
  helping(jobs) {
    if (this.pool) return !this.pool.broken;
    if (this.pool === false || jobs < HELPER_MIN_FILES) return false;
    const n = helpersFor(this.helpersAsked);
    if (n < 1) {
      this.pool = false;
      return false;
    }
    this.pool = new ReadPool(n);
    return true;
  }

  closeHelpers() {
    if (this.pool) this.pool.close();
    this.pool = false;
    this.ahead = null;
    this.ready.clear();
  }

  // The helpers let go after the files are read (each held what it read), but not turned
  // off: the pass of the words starts fresh ones, small, for packing its lists.
  restHelpers() {
    if (this.pool) this.pool.close();
    if (this.pool !== false) this.pool = null;
    this.ahead = null;
    this.ready.clear();
  }

  // After the pass of the words: what a helper made and nobody asked for is let go.
  dropReadyWords() {
    this.readyWords.clear();
    this.readyWordsBytes = 0;
  }

  // The bytes of the text of a content, for the measure of likeness; null when it cannot
  // be read (hidden, too large, not text, not here).
  textBytes(hash) {
    if (this.texts.has(hash)) return this.texts.get(hash);
    let out = null;
    if (!grayOf(this.store, hash)) {
      try {
        const size = this.store.content.sizeOf(hash);
        const bytes = size !== null && size <= this.max ? this.store.content.get(hash) : null;
        const text = bytes ? textOf(bytes) : null;
        out = text === null ? null : Buffer.from(text, 'utf8');
      } catch {
        out = null;
      }
    }
    if (this.texts.size >= TEXTS_KEPT) this.texts.delete(this.texts.keys().next().value);
    this.texts.set(hash, out);
    return out;
  }

  // ── names, refs, dirty files ──────────────────────────────────────────────

  listAdd(map, key, kind, item) {
    if (!key) return;
    const e = this.list(map, key, kind);
    if (e.value.includes(item)) return;
    e.value.push(item);
    e.dirty = true;
  }

  listDel(map, key, kind, item) {
    if (!key) return;
    const e = this.list(map, key, kind);
    const k = e.value.indexOf(item);
    if (k < 0) return;
    e.value.splice(k, 1);
    e.dirty = true;
  }

  trigger(name) {
    const key = nameKey(name);
    if (key) this.triggers.add(key);
  }

  fileTriggers(path) {
    for (const key of fileKeysOf(path)) this.triggers.add(key);
  }

  markDirty(path) {
    if (this.marked.has(path)) return;
    if (this.marked.size > 50000) this.marked.clear();
    this.marked.add(path);
    const key = pathKey(path);
    if (!this.w.get(this.maps.dirty, key)) this.put(this.maps.dirty, key, Buffer.from(path, 'utf8'));
  }

  // Every file that names something a change did something to is resolved again.
  // A file that hands names on (a re-export) passes the trigger on: what it hands on may
  // be another piece now, so the files that import from it are resolved again too, and so
  // on along the chain. Every such file passes it on once, so the walk ends.
  applyTriggers() {
    let handing = null;
    const passed = new Set();
    let keys = this.triggers;
    while (keys.size) {
      const next = new Set();
      for (const key of keys) {
        for (const path of this.list(this.maps.ref, key, 'paths').value) {
          this.markDirty(path);
          if (passed.has(path)) continue;
          if (handing === null) handing = new Set(this.list(this.maps.ref, REEXPORT_KEY, 'paths').value);
          if (!handing.has(path)) continue;
          passed.add(path);
          for (const k of fileKeysOf(path)) next.add(k);
        }
      }
      keys = next;
    }
    this.triggers.clear();
  }

  // ── links ─────────────────────────────────────────────────────────────────

  // l: { kind, how, score, rule, own, ev }
  addLink(from, to, l) {
    const same = (x, other) => x.kind === l.kind && x.other === other && x.rule === l.rule && x.own === l.own;
    const fromKey = this.nk(from);
    const toKey = this.nk(to);
    if (fromKey === null || toKey === null) return;
    const out = this.list(this.maps.out, fromKey, 'links');
    const k = out.value.findIndex((x) => same(x, to));
    if (k >= 0) out.value[k] = { ...l, other: to };
    else {
      out.value.push({ ...l, other: to });
      this.n.links += 1;
    }
    out.dirty = true;
    const into = this.list(this.maps.in, toKey, 'links');
    const j = into.value.findIndex((x) => same(x, from));
    if (j >= 0) into.value[j] = { ...l, other: from };
    else into.value.push({ ...l, other: from });
    into.dirty = true;
  }

  // Removes the links of one side of a node that have this owner (null: every owner), and
  // their other halves. Returns the ids of the other ends.
  dropLinks(id, side, own) {
    const key = this.nk(id);
    if (key === null) return [];
    const mine = this.list(side === 'out' ? this.maps.out : this.maps.in, key, 'links');
    const gone = mine.value.filter((l) => own === null || l.own === own);
    if (!gone.length) return [];
    mine.value = mine.value.filter((l) => !(own === null || l.own === own));
    mine.dirty = true;
    for (const l of gone) {
      const otherKey = this.nk(l.other);
      if (otherKey === null) continue;
      const other = this.list(side === 'out' ? this.maps.in : this.maps.out, otherKey, 'links');
      const k = other.value.findIndex((x) => x.kind === l.kind && x.other === id && x.rule === l.rule && x.own === l.own);
      if (k >= 0) {
        other.value.splice(k, 1);
        other.dirty = true;
      }
    }
    this.n.links -= gone.length;
    return gone.map((l) => l.other);
  }

  // A link as a rule handed it back, checked; null when it does not have the shape or an
  // end is no node of the line.
  cleanLink(l) {
    if (!l || typeof l !== 'object') return null;
    if (typeof l.kind !== 'string' || !WORD.test(l.kind)) return null;
    if (typeof l.rule !== 'string' || !l.rule || l.rule.length > 80 || !l.rule.isWellFormed()) return null;
    const how = HOW.indexOf(l.how);
    if (how < 0 || !Number.isSafeInteger(l.score) || l.score < 0 || l.score > 100) return null;
    if (typeof l.from !== 'string' || typeof l.to !== 'string' || l.from === l.to) return null;
    let home;
    try {
      home = this.rows.pathOf(l.from);
      if (home === null || this.rows.pathOf(l.to) === null) return null;
    } catch {
      return null;
    }
    const ev = [];
    for (const e of Array.isArray(l.evidence) ? l.evidence.slice(0, 3) : []) {
      if (!e || typeof e.path !== 'string' || !Number.isSafeInteger(e.line) || e.line < 1) continue;
      ev.push([e.path === home ? '' : e.path, e.line]);
    }
    return { from: l.from, to: l.to, kind: l.kind, how, score: l.score, rule: l.rule, ev };
  }

  // ── the step of one change ────────────────────────────────────────────────

  step(c) {
    const entries = c.entries;
    // A window handed out for the change before is waited for and let go.
    if (this.ahead && this.ahead.pending && this.pool) this.pool.collect(this.ahead.pending.batch);
    this.ready.clear();
    this.ahead = this.pool === false ? null : { entries, index: new Map(entries.map((e, i) => [e.path, i])), next: 0 };
    const skip = new Set(); // entries that change nothing the index knows
    const gone = [];

    // A. The old pieces that have no piece of their qual in the new version of their file.
    for (const [from, part] of steps(entries)) {
      this.steady(from, () => {
        for (const e of part) {
          const old = this.rows.at(e.path);
          if (!old) continue;
          const isLink = e.mode === 'link' || e.mode === 'gitlink';
          if (e.hash && old.content === e.hash && (old.state === 'link') === isLink) {
            skip.add(e.path);
            continue;
          }
          const next = e.hash ? this.readingOf(e.path, e.hash, e.mode) : null;
          const stays = new Set(next ? next.reading.pieces.map((p) => p.qual) : []);
          const before = byQualOf(this.rows.readingAt(e.path, old));
          for (const [qual, id] of old.nodes) {
            if (stays.has(qual)) continue;
            const p = before.get(qual) || null;
            const row = this.rows.node(id);
            const item = {
              path: e.path,
              qual,
              id,
              kind: p ? p.kind : row ? row.kind : 'file',
              name: p ? p.name : '',
              body: p ? p.body : null,
              exported: p ? p.exported : false,
              start: p ? p.start : 0,
              end: p ? p.end : 0,
              content: old.state === 'read' ? old.content : null,
              born: row ? { path: row.path, qual: row.qual } : { path: e.path, qual },
              taken: false,
            };
            // Past the limit a gone piece is not matched: it dies now.
            if (gone.length < GONE_MAX) gone.push(item);
            else this.die(item);
          }
        }
      });
    }

    // B. The new pieces that have no node yet, matched with the gone ones.
    const movedTo = new Map(); // path -> Map(qual -> the gone piece whose node it takes)
    if (gone.length) {
      const fresh = [];
      for (const e of entries) {
        if (!e.hash || skip.has(e.path) || fresh.length >= FRESH_MAX) continue;
        const old = this.rows.at(e.path);
        const have = new Set(old ? old.nodes.map(([qual]) => qual) : []);
        const next = this.readingOf(e.path, e.hash, e.mode);
        for (const p of next.reading.pieces) {
          if (have.has(p.qual) || fresh.length >= FRESH_MAX) continue;
          fresh.push({ path: e.path, qual: p.qual, kind: p.kind, name: p.name, body: p.body, start: p.start, end: p.end, content: next.state === 'read' ? e.hash : null });
        }
      }
      if (fresh.length) {
        const lines = (side, index) => {
          const p = side === 'gone' ? gone[index] : fresh[index];
          const bytes = p.content ? this.textBytes(p.content) : null;
          return bytes ? linesOf(bytes.subarray(Math.min(p.start, bytes.length), Math.min(p.end, bytes.length)).toString('utf8')) : null;
        };
        const pairs = matchMoved({ gone, fresh, renames: c.extra.r || [], corrections: this.corrections, lines });
        for (const [f, g] of pairs) {
          gone[g].taken = true;
          if (!movedTo.has(fresh[f].path)) movedTo.set(fresh[f].path, new Map());
          movedTo.get(fresh[f].path).set(fresh[f].qual, gone[g]);
        }
      }
    }

    // C. What nothing matched dies, before anything is born.
    for (const g of gone) if (!g.taken) this.die(g);

    // D. Every touched file is written.
    for (const [from, part] of steps(entries)) {
      this.steady(from, () => {
        for (const e of part) {
          if (skip.has(e.path)) continue;
          const old = this.rows.at(e.path);
          if (e.hash) this.writeFile(c, e, old, movedTo.get(e.path) || null);
          else if (old) this.removeFile(e.path, old);
          if (this.lists.size > LISTS_KEPT) this.flush();
        }
      });
    }
    this.done.changes += 1;
  }

  // A node that is on this line no more: its links go with it, and whoever pointed at it
  // is resolved again.
  die(g) {
    for (const other of this.dropLinks(g.id, 'in', null)) {
      const path = this.rows.pathOf(other);
      if (path !== null) this.markDirty(path);
    }
    this.dropLinks(g.id, 'out', null);
    this.listDel(this.maps.name, nameKey(g.name), 'ids', g.id);
    this.trigger(g.name);
    this.fileTriggers(g.path);
    const row = this.rows.node(g.id);
    if (row && row.at[this.lk] !== undefined) {
      this.leaveLine(g.id);
      this.n.nodes -= 1;
    }
  }

  // A new node: its id is made of where it is born. When a living node of this line has
  // that id already (it was born here and renamed away), the count behind the place goes up.
  bear(piece, path) {
    for (let n = 1; ; n += 1) {
      const id = nodeId(this.store.id, piece.kind, path, piece.qual, n);
      const row = this.rows.node(id);
      if (row && row.at[this.lk] !== undefined) continue;
      const next = row || { kind: piece.kind, path, qual: piece.qual, at: {}, n };
      next.at[this.lk] = path;
      this.putNode(id, next);
      this.n.nodes += 1;
      return id;
    }
  }

  writeFile(c, e, old, moved) {
    const path = e.path;
    const next = this.readingOf(path, e.hash, e.mode);
    const had = new Map(old ? old.nodes : []);
    const oldReading = old ? this.rows.readingAt(path, old) : null;
    const before = oldReading ? byQualOf(oldReading) : new Map();
    const nodes = [];
    const seen = new Set();
    let setChanged = !old;
    for (const p of next.reading.pieces) {
      if (seen.has(p.qual)) continue;
      seen.add(p.qual);
      let id = had.get(p.qual);
      let was = null; // { name, kind, exported, moved } of the node before this change
      if (id) {
        const op = before.get(p.qual);
        was = op ? { name: op.name, kind: op.kind, exported: op.exported, moved: false } : { name: p.name, kind: p.kind, exported: p.exported, moved: false };
      } else if (moved && moved.has(p.qual)) {
        const g = moved.get(p.qual);
        id = g.id;
        was = { name: g.name, kind: g.kind, exported: g.exported, moved: true };
        const row = this.rows.node(id) || { kind: g.kind, path: g.born.path, qual: g.born.qual, at: {} };
        if (row.at[this.lk] === undefined) this.n.nodes += 1;
        row.at[this.lk] = path;
        this.putNode(id, row);
        this.fileTriggers(g.path);
        setChanged = true;
      } else {
        id = this.bear(p, path);
        setChanged = true;
      }
      if (!was) {
        this.listAdd(this.maps.name, nameKey(p.name), 'ids', id);
        this.trigger(p.name);
      } else if (was.moved || was.name !== p.name) {
        if (nameKey(was.name) !== nameKey(p.name)) {
          this.listDel(this.maps.name, nameKey(was.name), 'ids', id);
          this.listAdd(this.maps.name, nameKey(p.name), 'ids', id);
        }
        this.trigger(was.name);
        this.trigger(p.name);
        setChanged = true;
      } else if (was.kind !== p.kind || was.exported !== p.exported) this.trigger(p.name);
      // A version: only when the body is another one. A move or a rename alone makes none.
      const vers = this.list(this.maps.ver, this.nk(id), 'vers');
      const last = vers.value[vers.value.length - 1];
      if (!last || !Buffer.from(last.body).equals(Buffer.from(p.body))) {
        vers.value.push({ change: c.id, body: Buffer.from(p.body) });
        vers.dirty = true;
      }
      nodes.push([p.qual, id]);
    }
    this.put(this.maps.at, pathKey(path), encodeAt(path, { content: e.hash, state: next.state, nodes, language: next.language }, this.rows.numOf));
    if (!old) this.n.files += 1;
    const oldKeys = oldReading ? refKeysOf(oldReading) : new Set();
    const newKeys = refKeysOf(next.reading);
    for (const key of oldKeys) if (!newKeys.has(key)) this.listDel(this.maps.ref, key, 'paths', path);
    for (const key of newKeys) if (!oldKeys.has(key)) this.listAdd(this.maps.ref, key, 'paths', path);
    this.markDirty(path);
    this.markWords(path);
    // A file that hands on other names than before: who imports from it is resolved again
    // (graph/links.mjs follows a re-export to the file that defines the name).
    if (setChanged || (oldReading && handedOnOf(oldReading) !== handedOnOf(next.reading))) this.fileTriggers(path);
  }

  removeFile(path, old) {
    for (const key of refKeysOf(this.rows.readingAt(path, old))) this.listDel(this.maps.ref, key, 'paths', path);
    this.drop(this.maps.at, pathKey(path));
    this.drop(this.maps.dirty, pathKey(path));
    this.drop(this.maps.chan, pathKey(path));
    this.marked.delete(path);
    this.n.files -= 1;
    this.fileTriggers(path);
    if (this.wordsOn) {
      this.dropWords(path);
      this.drop(this.maps.wdirty, pathKey(path));
    }
  }

  // ── the index of words (graph/words.mjs) ──────────────────────────────────

  // True when this line has an index of words of the format this program writes.
  wordsReady() {
    return wordStateOf(this.w, this.line, this.maps) !== 'none';
  }

  wordsPending() {
    return this.w.keys(this.maps.wdirty, '', 1).length > 0;
  }

  // Starts the index of words of this line from nothing: its maps are emptied, and (unless
  // the whole line is walked again anyway) every file of the line is marked as waiting.
  // The row that says "this line has an index" is written last: a build that is stopped
  // before that leaves a line without one, and the next `graph build` starts here again.
  startWords(walkedAgain, change) {
    if (this.w.get(WORDS_HEAD, this.line)) this.w.transaction(() => this.w.del(WORDS_HEAD, this.line));
    for (const map of [this.maps.text, this.maps.wat, this.maps.wdirty]) {
      this.emptyMap(map);
      const have = this.per[shortName(map)];
      if (have) {
        this.n.rows -= have[0];
        this.n.bytes -= have[1];
        delete this.per[shortName(map)];
      }
    }
    this.posts.clear();
    this.wordsOn = true;
    // The lists of the words start empty: the pass of the words may gather them whole and
    // write each once (coldWordPass).
    this.coldWords = true;
    const waiting = walkedAgain ? [] : this.w.keys(this.maps.at, '');
    for (let i = 0; i < waiting.length || i === 0; i += 2000) {
      this.w.transaction(() => {
        for (const row of waiting.slice(i, i + 2000)) {
          const path = row.key.startsWith('\u0001') ? longPathOf(row.value) : row.key;
          if (typeof path === 'string') this.put(this.maps.wdirty, row.key, Buffer.from(path, 'utf8'));
        }
        if (i + 2000 >= waiting.length) this.w.set(WORDS_HEAD, this.line, encode([WORDS_FORMAT]));
        this.writeHead(change);
      });
    }
  }

  // A file whose words are to be brought up (it was written by a change).
  markWords(path) {
    if (!this.wordsOn) return;
    const key = pathKey(path);
    if (!this.w.get(this.maps.wdirty, key)) this.put(this.maps.wdirty, key, Buffer.from(path, 'utf8'));
  }

  // The files of one word, held until flushPosts.
  post(word) {
    let e = this.posts.get(word);
    if (!e) {
      // In a pass of the words from nothing, the lists started empty: until some are
      // written (writeColdPosts) there is no row to read.
      const row = this.coldWords && !this.postsWritten ? null : this.w.get(this.maps.text, word);
      e = { set: new Set(row ? unpackNumbers(row.value) : []), dirty: false };
      this.posts.set(word, e);
      if (this.coldWords) this.postBytes += POST_WORD_BYTES + word.length * 2 + e.set.size * POST_NUMBER_BYTES;
    }
    return e;
  }

  flushPosts() {
    for (const [word, e] of this.posts) {
      if (!e.dirty) continue;
      if (e.set.size) this.put(this.maps.text, word, packNumbers([...e.set].sort((a, b) => a - b)));
      else this.drop(this.maps.text, word);
      e.dirty = false;
    }
    // Nothing is remembered past a write: the next write reads the rows as they are then.
    this.posts.clear();
  }

  // THE WORDS WORKED OUT BY THE HELPERS DURING THE PASS OF THE WORDS. The words of a
  // content not worked out ahead (readAhead keeps at most readyWordsMax of them) would be
  // worked out on the main thread, one file after the other. Instead, the contents of the
  // next WORDS_BATCH files that wait are handed to the helpers (the same function,
  // packedWordsOf) while the main thread indexes the files before them.
  //   wordsAhead(rows) -> { keys, batch } | null : hands out the words of these files
  //   nextWords(rows, ahead) -> the next one: hands out the files after `rows`, then takes
  //   in what `ahead` asked for (readyWords), so that wordsOfContent finds it.
  wordsAhead(rows) {
    if (!rows.length || !this.helping(rows.length)) return null;
    const jobs = [];
    const keys = [];
    const asked = new Set();
    for (const row of rows) {
      const at = this.rows.at(row.value.toString('utf8'));
      if (!at || at.state !== 'read' || !at.content || isWordLanguage(at.language)) continue;
      const key = contentKey(at.content, null);
      if (asked.has(key) || this.readyWords.has(key) || this.w.get(WORDS_MAP, key)) continue;
      // What is hidden is not read for the index (indexWords): it is not handed out either.
      if (grayOf(this.store, at.content)) continue;
      let bytes = null;
      try {
        bytes = this.store.content.get(at.content);
      } catch {
        bytes = null;
      }
      if (!bytes || bytes.length > this.max) continue;
      asked.add(key);
      jobs.push({ kind: 'words', bytes });
      keys.push({ key, size: bytes.length });
    }
    if (!jobs.length) return null;
    return { keys, batch: this.pool.submit(jobs) };
  }

  nextWords(rows, ahead) {
    const next = this.wordsAhead(this.w.keys(this.maps.wdirty, '', rows.length + WORDS_BATCH).slice(rows.length));
    if (ahead && this.pool) {
      for (const [i, packed] of this.pool.collect(ahead.batch)) {
        const k = ahead.keys[i];
        if (this.readyWords.has(k.key)) continue;
        this.readyWords.set(k.key, { packed, size: k.size });
        this.readyWordsBytes += packed ? packed.length : 0;
      }
    }
    return next;
  }

  // The words of a content, as kept (read and kept now when they are not): the list of
  // the words, or null for a content that is not indexed. tell.bytes counts what was read.
  wordsOfContent(hash, tell) {
    const key = contentKey(hash, null);
    const row = this.w.get(WORDS_MAP, key);
    const kept = row ? unpackWords(row.value) : null;
    if (kept) return [...kept.words.keys()];
    // Worked out by a helper from the same bytes, with the same function (read-pool.mjs).
    const made = this.readyWords.get(key);
    let packed = null;
    let size = 0;
    if (made) {
      this.readyWords.delete(key);
      this.readyWordsBytes -= made.packed ? made.packed.length : 0;
      packed = made.packed;
      size = made.size;
    } else {
      let bytes = null;
      try {
        bytes = this.store.content.get(hash);
      } catch {
        bytes = null;
      }
      if (!bytes || bytes.length > this.max) return null;
      packed = packedWordsOf(bytes);
      size = bytes.length;
    }
    if (packed === null) return null;
    if (tell) tell.bytes += size;
    this.put(WORDS_MAP, key, packed);
    return [...unpackWords(packed).words.keys()];
  }

  // Takes the words of the file at a path out of the index (the file is gone, or it has
  // another content now).
  dropWords(path) {
    const key = pathKey(path);
    const row = this.w.get(this.maps.wat, key);
    if (!row) return;
    const wat = decodeWat(row.value);
    const kept = wat ? this.w.get(WORDS_MAP, contentKey(wat.content, null)) : null;
    const words = kept ? unpackWords(kept.value) : null;
    // (When the words of the old content are kept no more, its file lists keep a number
    // too many until the line is built again. The search looks at the words of the content
    // a file has now before it answers, so such a number never gives a hit.)
    for (const word of words ? words.words.keys() : []) {
      const e = this.post(word);
      if (e.set.delete(wat.num)) e.dirty = true;
    }
    this.drop(this.maps.wat, key);
  }

  // Brings the words of the file at a path up to the content it has now. WHAT IS INDEXED:
  // a file the graph read as text (state 'read') that is no office or media file (their
  // words are refs of their reading) and whose content is not hidden. Everything else has
  // no words here.
  indexWords(path, tell) {
    const at = this.rows.at(path);
    const now = at && at.state === 'read' && at.content && !isWordLanguage(at.language) && !grayOf(this.store, at.content) ? at.content : null;
    const fileId = at ? (at.nodes.find(([qual]) => qual === '') || [])[1] : null;
    const num = fileId ? this.rows.numOf(fileId) : null;
    const row = this.w.get(this.maps.wat, pathKey(path));
    const was = row ? decodeWat(row.value) : null;
    if (was && now && was.content === now && was.num === num) return;
    if (row) this.dropWords(path);
    if (!now || num === null) return;
    const words = this.wordsOfContent(now, tell);
    if (!words) return;
    for (const word of words) {
      const e = this.post(word);
      if (!e.set.has(num)) {
        e.set.add(num);
        e.dirty = true;
        if (this.coldWords) this.postBytes += POST_NUMBER_BYTES;
      }
    }
    this.put(this.maps.wat, pathKey(path), encodeWat(now, num));
  }

  // Brings up the words of the files that wait, inside the bound of one build.
  //   -> { files, bytes, stopped: files were left that wait }
  wordPass(head, bound) {
    if (this.coldWords) return this.coldWordPass(head, bound);
    const tell = { files: 0, bytes: 0 };
    let ahead = this.wordsAhead(this.w.keys(this.maps.wdirty, '', WORDS_BATCH));
    for (;;) {
      const rows = this.w.keys(this.maps.wdirty, '', WORDS_BATCH);
      if (!rows.length) return { ...tell, stopped: false };
      if (tell.files >= bound.files || tell.bytes >= bound.bytes) return { ...tell, stopped: true };
      ahead = this.nextWords(rows, ahead);
      this.w.transaction(() => {
        this.steady(0, () => {
          for (const row of rows) {
            if (tell.files >= bound.files || tell.bytes >= bound.bytes) break;
            this.indexWords(row.value.toString('utf8'), tell);
            this.drop(this.maps.wdirty, row.key);
            tell.files += 1;
          }
        });
        this.flushPosts();
        this.writeHead(head);
      });
    }
  }

  // The pass of the words when the lists of the words started empty in this build (the
  // graph or its words are built from nothing). The same files in the same order as
  // wordPass, and the same rows in the end; but the list of the files of each word is
  // gathered in memory and written when the lists gathered take more than buildBudget()
  // (and at the end), where wordPass writes it again after every WORDS_BATCH files. A list
  // written before is read back and added to, so each list ends as the same sorted list of
  // numbers. All of it is one write: stopped halfway, nothing of it stays, and the next build
  // does the pass again.
  coldWordPass(head, bound) {
    const tell = { files: 0, bytes: 0 };
    const budget = buildBudget();
    let stopped = false;
    this.postBytes = 0;
    this.postsWritten = false;
    this.w.transaction(() => {
      let ahead = this.wordsAhead(this.w.keys(this.maps.wdirty, '', WORDS_BATCH));
      for (;;) {
        const rows = this.w.keys(this.maps.wdirty, '', WORDS_BATCH);
        if (!rows.length) break;
        if (tell.files >= bound.files || tell.bytes >= bound.bytes) {
          stopped = true;
          break;
        }
        ahead = this.nextWords(rows, ahead);
        this.steady(0, () => {
          for (const row of rows) {
            if (tell.files >= bound.files || tell.bytes >= bound.bytes) break;
            this.indexWords(row.value.toString('utf8'), tell);
            this.drop(this.maps.wdirty, row.key);
            tell.files += 1;
          }
        });
        if (this.postBytes > budget) this.writeColdPosts();
      }
      this.writeColdPosts();
      this.writeHead(head);
    });
    this.coldWords = false;
    return { ...tell, stopped };
  }

  // Writes the lists gathered by coldWordPass and lets them go, in WORD_PARTS parts by the
  // word, so that the memory they take falls while they are written. The long lists of a
  // part are packed by the helpers (packNumbers, the same function) while the part before
  // it is written: part p + 1 is handed out before part p is.
  writeColdPosts() {
    if (!this.posts.size) return;
    const parts = Array.from({ length: WORD_PARTS }, () => []);
    for (const word of this.posts.keys()) parts[partOf(word)].push(word);
    const handOut = (part) => {
      const long = part.filter((word) => this.posts.get(word).dirty && this.posts.get(word).set.size >= NUMBERS_HELPED_FROM);
      if (!long.length || !this.helping(long.length)) return { long: [], batch: null };
      return { long, batch: this.pool.submit(long.map((word) => ({ kind: 'numbers', list: [...this.posts.get(word).set].sort((a, b) => a - b) }))) };
    };
    let out = handOut(parts[0]);
    for (let p = 0; p < parts.length; p += 1) {
      const now = out;
      out = p + 1 < parts.length ? handOut(parts[p + 1]) : null;
      const packed = new Map();
      if (now.batch) for (const [i, bytes] of this.pool.collect(now.batch)) packed.set(now.long[i], bytes);
      for (const word of parts[p]) {
        const e = this.posts.get(word);
        if (e.dirty && e.set.size) this.put(this.maps.text, word, packed.get(word) || packNumbers([...e.set].sort((a, b) => a - b)));
        else if (e.dirty) this.drop(this.maps.text, word);
        this.posts.delete(word);
      }
    }
    this.postBytes = 0;
    this.postsWritten = true;
  }

  // ── the links of one file ─────────────────────────────────────────────────

  resolvePath(view, path) {
    const at = this.rows.at(path);
    if (!at) return;
    const reading = this.rows.readingAt(path, at);
    const idOf = new Map(at.nodes);
    const mine = new Set(idOf.values());
    for (const id of mine) this.dropLinks(id, 'out', 0);
    const fileId = idOf.get('');
    const made = [];
    for (const p of reading.pieces) {
      if (p.kind === 'file') continue;
      const to = idOf.get(p.qual);
      const from = p.parent !== null && p.parent !== p.qual && idOf.has(p.parent) ? idOf.get(p.parent) : fileId;
      if (from && to) made.push({ kind: 'contains', from, to, how: 'extracted', score: 100, evidence: [], rule: 'contains' });
    }
    const given = { ...reading, state: at.state };
    for (const source of [resolveFile, ...extraSources]) {
      try {
        const got = source(view, path, given);
        if (Array.isArray(got)) for (const l of got) made.push(l);
      } catch {
        // One file whose links cannot be worked out never stops the build.
        this.done.problems += 1;
      }
    }
    for (const l of made) {
      const clean = this.cleanLink(l);
      if (!clean || !mine.has(clean.from)) {
        this.done.problems += 1;
        continue;
      }
      this.addLink(clean.from, clean.to, { kind: clean.kind, how: clean.how, score: clean.score, rule: clean.rule, own: 0, ev: clean.ev });
    }
    this.done.linked += 1;
  }

  linkPass(view, head) {
    view = listedOnce(view);
    for (;;) {
      const rows = this.w.keys(this.maps.dirty, '', LINK_BATCH);
      if (!rows.length) return;
      this.w.transaction(() => {
        for (const row of rows) {
          this.resolvePath(view, row.value.toString('utf8'));
          this.drop(this.maps.dirty, row.key);
          this.put(this.maps.chan, row.key, row.value);
        }
        this.flush();
        this.writeHead(head);
      });
    }
  }

  channelPass(view, head) {
    for (;;) {
      const rows = this.w.keys(this.maps.chan, '', CHANNEL_BATCH);
      if (!rows.length) return;
      this.w.transaction(() => {
        const paths = [];
        const inside = new Set();
        for (const row of rows) {
          const path = row.value.toString('utf8');
          const at = this.rows.at(path);
          if (!at) continue;
          paths.push(path);
          for (const [, id] of at.nodes) {
            inside.add(id);
            this.dropLinks(id, 'out', 1);
            this.dropLinks(id, 'in', 1);
          }
        }
        // Written before the call: resolveChannels sees every link inside a language.
        this.flush();
        let got = [];
        if (paths.length) {
          try {
            const out = resolveChannels(view, paths);
            if (Array.isArray(out)) got = out;
          } catch {
            this.done.problems += 1;
          }
        }
        for (const l of got) {
          const clean = this.cleanLink(l);
          if (!clean || (!inside.has(clean.from) && !inside.has(clean.to))) {
            this.done.problems += 1;
            continue;
          }
          this.addLink(clean.from, clean.to, { kind: clean.kind, how: clean.how, score: clean.score, rule: clean.rule, own: 1, ev: clean.ev });
        }
        for (const row of rows) this.drop(this.maps.chan, row.key);
        this.flush();
        this.writeHead(head);
      });
    }
  }

  pending() {
    return this.w.keys(this.maps.dirty, '', 1).length > 0 || this.w.keys(this.maps.chan, '', 1).length > 0;
  }

  // Drops the readings of every hidden content.
  sweepHidden() {
    const hidden = grayQueue(this.store);
    if (!hidden.length) return 0;
    let n = 0;
    this.w.transaction(() => {
      for (const g of hidden) {
        let prefix;
        try {
          prefix = `${idToBytes(g.content, 'content').subarray(1).toString('base64url')}.`;
        } catch {
          continue;
        }
        for (const row of this.w.keys('g.read', prefix)) {
          this.drop('g.read', row.key);
          n += 1;
        }
        // Its words go with it: nothing of a hidden content stays in the index of words.
        for (const row of this.w.keys(WORDS_MAP, prefix)) {
          this.drop(WORDS_MAP, row.key);
          n += 1;
        }
      }
      this.w.set('g.head', '*', encodeShared(this.shared, this.sharedPer));
    });
    return n;
  }
}

// The changes from `stop` (not itself) up to `head`, oldest first, along first parents.
// stop null: from the first change. Returns null when `stop` is not on that chain.
// The view of a link pass, whose list of the files of a folder is asked of the store once.
// The link pass changes links only, never which files the line holds, so one listing of a
// folder serves every file in it. Before, each file listed its own folder again (and every
// file below it): on a project of thousands of files in one folder tree that was more than
// half of the whole build. The answers are the same lists, in the same order.
function listedOnce(view) {
  const listed = new Map(); // under -> the frozen list of the files under it
  return Object.freeze({
    ...view,
    files(under = '') {
      let got = listed.get(under);
      if (!got) {
        got = Object.freeze(view.files(under));
        listed.set(under, got);
      }
      return got;
    },
  });
}

function chainOf(store, head, stop) {
  const out = [];
  for (let cur = head; cur; ) {
    if (cur === stop) return out.reverse();
    const c = store.change(cur);
    if (!c) fail('DAMAGED', `the change ${cur} is named by the history and is not in the store`);
    out.push(cur);
    cur = c.parents[0] || null;
  }
  return stop === null ? out.reverse() : null;
}

// The lines whose graph was emptied when the whole graph was built again for one line (see
// markEmptied): one row per such line. (A map of its own beside those graph/graph.mjs lists;
// it is emptied with every g.* map.)
const GONE_MAP = 'g.gone';

// WHAT A QUESTION DID TO THE GRAPH THAT ITS ASKER SHOULD HEAR OF. A question (explain,
// search, …) brings the graph of its line up first; when that graph had been built with an
// older format of the reader, the whole graph is built again, which takes a while and
// empties the graph of every other line. The asker is told in one line beside the answer
// (front/commands/graph.mjs noticeLines; the command line prints it on standard error, so
// an answer in JSON stays clean). `graph build` and `graph rebuild` say it in their own
// answer instead (opts.quiet). [{ line, why: 'format', ms, emptied: [other lines] }]
const notices = [];
export function takeGraphNotices() {
  return notices.splice(0);
}

// Brings the index of a line up to the head of the line. The work grows with what
// changed since the index was last brought up, not with the size of the project.
//   opts.quiet: the caller says itself that the graph was built again (no notice)
export function bringUp(store, line, opts = {}) {
  checkRefName(line);
  const head = resolve(store, line);
  const started = process.hrtime.bigint();
  const b = new Build(store, line);
  let st = b.open();
  // An index of an older format: the whole graph is emptied first, as `graph rebuild`
  // does, so that no reading, node or number of the old format stays behind unused.
  const oldFormat = !opts.rebuild && behindWhy(st, b.stamp, head) === 'format';
  let emptied = [];
  if (opts.rebuild || oldFormat) {
    // The graphs of the other lines go with it: each is built again at its next question
    // or `graph build`, and until then `graph status` of that line says why it is empty.
    emptied = b.builtLines().filter((l) => l !== line);
    b.emptyAll();
    b.markEmptied(emptied, line, oldFormat ? 'format' : 'rebuild');
    st = null;
  }
  let rebuilt = false;
  let todo = null;
  // The index of words: kept up when the line has one; made when it is asked for
  // (opts.words: `graph build`) or when the line is built from nothing.
  const hasWords = b.wordsReady();
  const noWords = { state: hasWords ? 'ready' : 'none', files: 0, bytes: 0, stopped: false };
  if (st && st.change && st.stamp.equals(b.stamp)) {
    if (st.change === head) {
      if (!b.pending() && !(hasWords ? b.wordsPending() : opts.words === true)) return { head, changes: 0, files: 0, linked: 0, problems: 0, rebuilt: false, oldFormat: false, words: noWords };
      todo = [];
    } else todo = chainOf(store, head, st.change);
  }
  if (todo === null) {
    // No index, an index built with something else (a correction, a hidden content, a
    // setting, another format), or a line that was moved back: from nothing.
    b.sweepHidden();
    if (st) b.clearLine();
    todo = chainOf(store, head, null);
    rebuilt = true;
  }
  if (rebuilt || (!hasWords && opts.words === true)) b.startWords(rebuilt, rebuilt ? null : st.change);
  else b.wordsOn = hasWords;
  b.helpersAsked = opts.helpers;
  b.readyWordsMax = buildBudget();
  // A build from nothing (after the old rows, which may hold what was hidden since, were
  // deleted with the usual settings): the settings of a large write, until it is done.
  const bulk = rebuilt && typeof b.w.bulkWrite === 'function';
  if (bulk) b.w.bulkWrite(true);
  if (rebuilt) b.keepRows(true);
  let words = noWords;
  try {
    for (let i = 0; i < todo.length; ) {
      b.w.transaction(() => {
        let entries = 0;
        let count = 0;
        let last = null;
        while (i < todo.length && count < BATCH_CHANGES && entries < BATCH_ENTRIES) {
          const c = store.change(todo[i]);
          if (!c) fail('DAMAGED', `the change ${todo[i]} is named by the history and is not in the store`);
          b.step(c);
          entries += c.entries.length;
          count += 1;
          last = c.id;
          i += 1;
        }
        b.applyTriggers();
        b.flush();
        b.flushPosts();
        b.writeHead(last);
      });
    }
    b.restHelpers();
    const view = viewOf(store, line, head, b.w);
    b.linkPass(view, head);
    b.channelPass(view, head);
    // The rows kept in memory are let go before the words: the two never fill it together.
    b.keepRows(false);
    if (b.wordsOn) {
      const whole = (v, max) => (Number.isSafeInteger(v) && v >= 1 ? Math.min(v, max) : max);
      const did = b.wordPass(head, { files: whole(opts.wordFiles, WORDS_PASS_FILES), bytes: whole(opts.wordBytes, WORDS_PASS_BYTES) });
      b.dropReadyWords();
      words = { state: did.stopped ? 'partial' : 'ready', files: did.files, bytes: did.bytes, stopped: did.stopped };
    }
  } finally {
    b.closeHelpers();
    b.keepRows(false);
    if (bulk) b.w.bulkWrite(false);
  }
  b.dropEmptiedMark();
  if (oldFormat && !opts.quiet) notices.push({ line, why: 'format', ms: Number(process.hrtime.bigint() - started) / 1e6, emptied });
  return { head, changes: b.done.changes, files: b.done.files, linked: b.done.linked, problems: b.done.problems, rebuilt, oldFormat, emptied, words };
}

// Where the index of a line stands and how big the graph is. Changes nothing.
//   { line, head, at, upToDate, behind, emptied, layout, files, nodes, links, rows, bytes,
//     sharedRows, sharedBytes, truthFiles, truthBytes, percent, partOne, partTwo, maps }
//   behind             why the index is not up to date (null when it is, or when there is
//                      none): 'line' (the line moved on), 'format' (built by an older
//                      format of the reader; the next question or build empties the graph
//                      and builds it again), 'stamp' (other settings, corrections or hidden
//                      content), 'pending' (files wait for their links or words). Each is
//                      brought up by the next question about the line, or `graph build`.
//   emptied            when the line has no graph because the whole graph was built again
//                      for another line: { by: that line, why: 'format' | 'rebuild' }; else null
//   rows, bytes        the rows of this line's maps and their size
//   sharedRows/Bytes   the readings and the nodes, which every line shares
//   partOne            { files, bytes }: Part 1, the files of the line at its head
//   partTwo            { bytes }: Part 2, the graph and the index of words of this line
//                      (bytes + sharedBytes). The two parts are shown apart: they are
//                      different things, and one is not a measure of the other.
//   truthFiles, truthBytes, percent   kept for the scripts that read them: the numbers of
//                      Part 1, and Part 2 against Part 1 in percent (no text shows it)
//   maps               where the bytes are: [{ map ("g.out"), shared, rows, bytes, share
//                      (of Part 2, in percent, one place after the point), percent (the
//                      same against Part 1, kept for scripts) }], the largest first.
//                      The numbers are kept by the build as it writes: nothing is counted
//                      here. A row is counted as its key and its value.
export function graphStatus(store, line) {
  checkRefName(line);
  const head = resolve(store, line);
  const lk = lineKey(line);
  const maps = mapsOf(lk);
  const d = store.derived;
  const shared = decodeShared(d.get('g.head', '*'));
  const st = shared && shared.layout === GRAPH_LAYOUT ? decodeHead(d.get('g.head', line)) : null;
  const pending = d.keys(maps.dirty, '', 1).length > 0 || d.keys(maps.chan, '', 1).length > 0;
  const upToDate = Boolean(st && st.change === head && st.stamp.equals(stampOf(store)) && !pending);
  const behind = upToDate || !st || !st.change ? null : behindWhy(st, stampOf(store), head) || 'pending';
  // A line with no graph whose graph was emptied when the whole graph was built again for
  // another line: { by: that line, why: 'format' | 'rebuild' }, else null.
  let emptied = null;
  if (!st || !st.change) {
    try {
      const row = d.get(GONE_MAP, line);
      const v = row ? decode(row.value) : null;
      emptied = v && typeof v.by === 'string' && (v.why === 'format' || v.why === 'rebuild') ? { by: v.by, why: v.why } : null;
    } catch {
      emptied = null;
    }
  }
  let truthFiles = 0;
  let truthBytes = 0;
  for (const f of store.trees.list(store.rootOf(head))) {
    truthFiles += 1;
    try {
      truthBytes += store.content.sizeOf(f.hash) || 0;
    } catch {
      // a content that is hidden or not here counts as nothing
    }
  }
  const n = st ? st.n : { files: 0, nodes: 0, links: 0, rows: 0, bytes: 0 };
  const sharedRows = shared && shared.layout === GRAPH_LAYOUT ? shared.rows : 0;
  const sharedBytes = shared && shared.layout === GRAPH_LAYOUT ? shared.bytes : 0;
  const partTwoBytes = n.bytes + sharedBytes;
  // Where the bytes are: one entry per map that holds a row, the largest first.
  const perMap = [];
  const listMaps = (per, isShared) => {
    for (const name of Object.keys(per)) {
      const [rows, bytes] = per[name];
      if (rows > 0) perMap.push({ map: `g.${name}`, shared: isShared, rows, bytes, percent: truthBytes > 0 ? Math.floor((bytes * 1000) / truthBytes) / 10 : 0, share: partTwoBytes > 0 ? Math.floor((bytes * 1000) / partTwoBytes) / 10 : 0 });
    }
  };
  if (st) listMaps(st.per, false);
  if (shared && shared.layout === GRAPH_LAYOUT) listMaps(shared.per, true);
  perMap.sort((a, b) => b.bytes - a.bytes || (a.map < b.map ? -1 : 1));
  return {
    line,
    head,
    at: st ? st.change : null,
    upToDate,
    behind,
    emptied,
    layout: GRAPH_LAYOUT,
    files: n.files,
    nodes: n.nodes,
    links: n.links,
    rows: n.rows,
    bytes: n.bytes,
    sharedRows,
    sharedBytes,
    truthFiles,
    truthBytes,
    percent: truthBytes > 0 ? Math.floor(((n.bytes + sharedBytes) * 100) / truthBytes) : 0,
    // The two parts, each on its own and never set against each other: Part 1 is the files
    // of the line at its head as they are; Part 2 is the graph and the index of words of
    // this line on this computer (the rows of this line and the rows all lines share).
    partOne: { files: truthFiles, bytes: truthBytes },
    partTwo: { bytes: partTwoBytes },
    maps: perMap,
    // The index of words: whether the line has one ('ready' | 'partial' | 'none'), its
    // format, the files whose words are in it, and its size (the file lists of the words
    // and the rows per path of this line; the words of the contents, which all lines share).
    words: (() => {
      const of = (per, name) => (per && per[name] ? per[name] : [0, 0]);
      const lineBytes = st ? of(st.per, 'text')[1] + of(st.per, 'wat')[1] : 0;
      return {
        state: shared && shared.layout === GRAPH_LAYOUT ? wordStateOf(d, line, maps) : 'none',
        format: WORDS_FORMAT,
        files: st ? of(st.per, 'wat')[0] : 0,
        words: st ? of(st.per, 'text')[0] : 0,
        bytes: lineBytes,
        sharedBytes: shared && shared.layout === GRAPH_LAYOUT ? of(shared.per, 'wtext')[1] : 0,
      };
    })(),
  };
}

// Brings a line up (or builds the whole graph again) and says what was done. This is
// `graph build`: it also gives the line its index of words when it has none, and brings
// it up. opts.wordFiles, opts.wordBytes: a smaller bound for the words of this one build.
//   words: { …the words of graphStatus, indexed (files brought up now), stopped (the bound
//            of one build was reached: files wait, run the build again) }
export function buildGraph(store, line, opts = {}) {
  const did = bringUp(store, line, { rebuild: opts.rebuild === true, words: true, wordFiles: opts.wordFiles, wordBytes: opts.wordBytes, helpers: opts.helpers, quiet: true });
  const status = graphStatus(store, line);
  return { ...status, changes: did.changes, read: did.files, linked: did.linked, problems: did.problems, rebuilt: did.rebuilt, oldFormat: did.oldFormat, emptiedLines: did.emptied || [], words:{ ...status.words, indexed: did.words.files, stopped: did.words.stopped } };
}

// Drops the readings of every hidden content now. (The build does it by itself the next
// time a line is brought up after a hide; a caller that hides content can do it at once.)
export function dropHidden(store) {
  const b = new Build(store, 'main');
  b.open();
  return b.sweepHidden();
}

// The door reads the graph through this (door/nodes.mjs: the layer `graph` stands above
// the door, so the door cannot import it).
setGraphServer({ graphOf, pointOf, buildGraph, graphStatus, dropHidden });
