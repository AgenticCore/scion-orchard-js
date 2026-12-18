// THE VIEW OF THE GRAPH. Every file that reads the graph reads it through
// this file: the asks, the alerts, the links, the register in the
// graph, the brain. Only graph/build.mjs writes the graph.
//
// The graph is worked-out data. It lives in the derived store (the maps `g.*`, listed at
// the end of this comment), is never a record, never leaves the company, and can be deleted
// at any time: it is built again from the truth and gives the same ids and the same links.
//
// ── THE CONTRACT ─────────────────────────────────────────────────────────────
//
//   graphOf(store, line = 'main') -> view
//       The graph of one line. The index of the line is brought up to the head of the line
//       first (graph/build.mjs: only the files that changed are read), so a view never
//       shows an older state than the truth. Refuses with UNKNOWN for a line that is not
//       there. A view is a frozen object; it reads the maps lazily, row by row, and holds
//       only a small cache of the files it was asked about (never the whole graph).
//
//   view.head                -> the id of the change the view stands at
//   view.line                -> the name of the line
//
//   view.node(id)            -> node | null
//       node = {
//         id,        "n_…": worked out from where the node was born (graph/identity.mjs)
//         kind,      the kind of the piece as it is now: 'function' | 'class' | 'method' |
//                    'variable' | 'type' | 'key' | 'heading' | 'selector' | 'element' |
//                    'route' | 'table' | 'file'
//         name,      its own name ("login"); for a file: the last part of its path
//         qual,      its qualified name inside its file ("User.login"; '' for the file)
//         path,      the path of its file on this line, now
//         line, endLine,   1-based lines in that file
//         sig,       its contract in one normal form; two versions with the same sig have
//                    the same contract
//         body,      32 bytes: the version of the node. For a piece that other pieces stand
//                    in (a class, a file) it covers ITS OWN LINES ONLY (identity.mjs)
//         exported,  true when other files can reach it
//         tags,      [text], worked out (see setTagger)
//         -- further fields, beyond the design:
//         parent,    the qual of the piece it stands in, or null
//         start, end,      byte offsets in the file
//         language,  the language of its file ("python") or null
//         born,      { path, qual }: where the node was first seen (what its id is made of)
//         state,     'read', or for a file that was not read: 'hidden' | 'large' | 'binary' |
//                    'missing' | 'link' (such a file is ONE node of the kind 'file')
//         ref,       the name of the line of the view the node was read on (view.line)
//       }
//       null for an id that is no node of this line now (also for a node that was deleted).
//
//   view.byName(name)        -> [node]   every node with that name, letter case not counted
//   view.named(name)         -> [id]     the same as ids only (to count or to cut before
//                                        the nodes are read)
//   view.inFile(path)        -> [node]   the nodes of one file, the file itself first, then
//                                        in the order of the file; [] for a path that is not there
//   view.out(id), view.in(id) -> [link]
//       link = {
//         kind,      'imports' | 'calls' | 'refers' | 'extends' | 'contains' | 'requests' |
//                    'handles' | 'queries' | 'emits' | 'listens' | 'reads-key' | 'writes-key' |
//                    'runs-before' | … ('bundles', 'may-use', 'names' come later)
//         from, to,  node ids. Both are nodes of this line: a link never ends at a deleted node
//         how,       'extracted' (the code says so) | 'inferred' (matched by name)
//         score,     0 to 100
//         evidence,  [{ path, line, text }], at most 3; text is the line as written, at most
//                    200 characters ('' when the line holds no ref any more)
//         rule,      the name of the rule that made it ("contains", "js-import", …)
//       }
//       Sorted by kind, then by the other end, then by rule. [] for an id that is no node.
//   view.files(under = '')   -> [path]   the files of the line, sorted; with `under`, only
//                                        that folder (or that one file). Without `under`
//                                        this is as long as the project: ask for a folder.
//   -- further calls, beyond the design (the links and the alerts need them):
//   view.reading(path)       -> { language, pieces, refs, keys, problems, state } | null
//                               the reading of the file at that path (graph/reader/index.mjs),
//                               with the bodies of identity.mjs; null for no file
//   view.idAt(path, qual)    -> the id of the node at that place, or null
//   view.refPaths(name)      -> [path]   the files that hold a ref with that name (letter case
//                               not counted): a called name, an imported name, "GET /login",
//                               a table, an event, a key; for an import also every part of
//                               its module text ("auth" and "js" of "./auth.js"); for a route
//                               also its handler. "#<kind>" gives the files that hold a ref
//                               of a channel kind at all: "#route", "#http-call", "#sql",
//                               "#table", "#event-emit", "#event-on", "#key-read",
//                               "#key-write", "#middleware".
//   view.holding(words)      -> { found: Map word -> [id], stopped }   the nodes whose name
//                               may hold one of the words (at most 12 words, each of two
//                               letters or more, letter case not counted): the candidates
//                               of a search by the words of a name. Unfiltered, and not yet
//                               sure: the caller reads each node, looks at its name
//                               (nameWords) and passes it through the read check
//                               (graph/ask.mjs: nodesByWords). stopped: the line has more
//                               names than one ask looks through (NAMES_SCAN)
//   -- the index of words (graph/words.mjs says what it holds and how it is searched):
//   view.wordState()         -> 'ready' | 'partial' | 'none'   whether this line has an index
//                               of words ('none': built before there was one; say so, guess
//                               nothing)
//   view.textFiles(words, max) -> { ids, stopped }   the file nodes whose text may hold every
//                               word. Unfiltered candidates, like view.holding
//   view.textOf(path)        -> { words: Map word -> [line], more, cut } | null   the words of
//                               the file as it is now; null for a file that is not indexed
//                               or whose content is hidden NOW
//   view.textFull(path)      -> the text of the file as it is now, secrets masked (the same
//                               masking the index was built with); null for a file whose
//                               text may not be shown now (not read as text, or hidden NOW)
//   view.versions(id)        -> [{ change, body }]   the versions of a node on this line,
//                               oldest first: one entry for its birth and one for every
//                               change that gave it another body. Also for a node that was
//                               deleted since. (A move or a rename makes no entry.)
//
//   pointOf(node)            -> { kind: 'node', id, folder: node.path, line: the line of the view }
//       The point of a node for THE ONE READ CHECK (door/reading.mjs).
//   lineFor(may, line)       -> line      the line of an ask, judged; UNKNOWN for a line the
//                                         asker may not read, as for a line that is not there
//   graphFor(ctx, line)      -> view      lineFor(ctx.may, line), then graphOf(ctx.store, line)
//   lineReadable(may, line)  -> true / false   the judgment of lineFor alone
//
// EVERY READ OF A NODE GOES THROUGH THE ONE READ CHECK. This file checks nothing: it hands
// out everything of the line, for code that then filters. An ask never hands out a node it
// did not pass through ctx.filter / ctx.read, and it filters BEFORE it ranks or counts:
//
//   const found = view.byName(q);                                 // unfiltered: never shown, never counted
//   const mine = ctx.filter(found.map(pointOf));                  // the one read check, logged
//   const allowed = new Set(mine.map((p) => p.id));
//   const ranked = rank(found.filter((n) => allowed.has(n.id)));
//
// A link is shown only when both of its ends are readable to the asker.
//
// HIDDEN CONTENT is not in the graph: a file whose content is hidden is one node of the
// kind 'file' with the state 'hidden', and its reading is dropped.
//
//   setTagger(fn)            graph/tags.mjs hands in the function that works out the tags of a
//                            node: fn(node without tags) -> [text]. Until then a node has
//                            the tags "kind:<kind>", "language:<language>" and
//                            "folder:<its first folder>".
//
// ── WHERE THE GRAPH IS KEPT (written only by graph/build.mjs) ─────────────────
//
// <lk> is lineKey(line): 24 hex characters (a map name cannot hold a line name).
//
// Layout 2 (build.mjs: GRAPH_LAYOUT). A node has a NUMBER inside the derived store: a small
// whole number, given once when the node is first seen and never given to another node.
// Every row names a node by that number and not by its id of 32 bytes, and the rows of a
// node have the number as their key ("number key": the number in base 36). The number is
// never handed out: every function of this file takes and gives node ids.
//
//   g.read        content key + "." + language   the reading of that content, squeezed
//                                                (format 1 of reader/index.mjs). Once per
//                                                content and language, whatever its path
//   g.id          node key (the id, base64url)   the number of the node. A row stays when
//                                                the node is deleted (its versions are
//                                                still asked for by its id)
//   g.node        number key                     [kind when born (its place in PIECE_KINDS),
//                                                born path, born qual, [[line key, the path
//                                                it is at on that line, or null when that
//                                                is the born path], …], the count behind
//                                                its place (the id is worked out from these
//                                                four) or else the 32 bytes of the id]
//   g.at.<lk>     path                           [content id, state, [qual, …], [number, …],
//                                                the path when the key is a hash, language]
//   g.out.<lk>    number key                     its links out   (packLinks below)
//   g.in.<lk>     number key                     its links in
//   g.word.<lk>   number key                     one [kind, how, score, rule] of a link: a
//                                                link row names it by this number, so the
//                                                same words are not stored with every link
//   g.name.<lk>   lower-case name                the numbers of the nodes with that name
//   g.head        line name                      the change the index stands at, the layout,
//                                                what it was built with, and the rows and
//                                                bytes of each map; "*": the layout and the
//                                                shared maps; "#": the next node number
//   -- beyond the table of the design:
//   g.ref.<lk>    lower-case name                the paths whose reading holds a ref with it
//                                                (squeezed when the list is long)
//   g.ver.<lk>    number key                     the versions of the node: [[change, body], …]
//   g.dirty.<lk>  path                           files whose links are not worked out yet
//   g.chan.<lk>   path                           files whose links across layers are not yet
//   -- the index of words (its own format number, WORDS_FORMAT of graph/words.mjs):
//   g.wtext       content key                    the words of that content with their lines
//   g.text.<lk>   word                           the numbers of the file nodes that hold it
//   g.wat.<lk>    path                           the content indexed for the path, its number
//   g.wdirty.<lk> path                           files whose words are not brought up yet
//   g.whead       line name                      [WORDS_FORMAT]: the line has an index of words
//
// A link keeps no text: its evidence is a path and a line, and the text is read from the
// reading when the link is handed out. So the graph grows with what changed and stays
// small against the truth.

import { fail } from '../base/errors.mjs';
import { decode, encode } from '../base/enc.mjs';
import { hashBytes, idFromBytes, idFromRaw, idToBytes, isId } from '../base/hash.mjs';
import { byBytes } from '../base/paths.mjs';
import { squeeze, unsqueeze } from '../storage/codec.mjs';
import { grayOf } from '../truth/gray.mjs';
import { checkRefName } from '../truth/refs.mjs';
import { bringUp } from './build.mjs';
import { WORDS_FORMAT, maskedText, unpackNumbers, unpackWords } from './words.mjs';
import { nodeId } from './identity.mjs';
import { PIECE_KINDS, decodeReading, encodeReading } from './reader/index.mjs';
import { bodyHash, clip } from './reader/tokens.mjs';

// ── keys and map names ───────────────────────────────────────────────────────

export function lineKey(line) {
  return hashBytes('node', 'line\0', Buffer.from(String(line), 'utf8')).subarray(0, 12).toString('hex');
}

export function mapsOf(lk) {
  return { at: `g.at.${lk}`, out: `g.out.${lk}`, in: `g.in.${lk}`, name: `g.name.${lk}`, ref: `g.ref.${lk}`, ver: `g.ver.${lk}`, dirty: `g.dirty.${lk}`, chan: `g.chan.${lk}`, word: `g.word.${lk}`, text: `g.text.${lk}`, wat: `g.wat.${lk}`, wdirty: `g.wdirty.${lk}` };
}

// THE INDEX OF WORDS of a line (graph/words.mjs says what it holds): the maps `text`, `wat`
// and `wdirty` above, the shared map WORDS_MAP (the words of one content) and one row of
// WORDS_HEAD per line that has such an index.
export const WORDS_MAP = 'g.wtext';
export const WORDS_HEAD = 'g.whead';

// Where the index of words of a line stands:
//   'none'     the line has none (its graph was built before there was one, or with another
//              format): the text of its files is not searched, and the answer says so
//   'partial'  it is there, and some files still wait to be brought up
//   'ready'    it is there and complete
export function wordStateOf(db, line, maps) {
  const row = db.get(WORDS_HEAD, line);
  let format = null;
  try {
    format = row ? decode(row.value)[0] : null;
  } catch {
    format = null;
  }
  if (format !== WORDS_FORMAT) return 'none';
  return db.keys(maps.wdirty, '', 1).length ? 'partial' : 'ready';
}

// A row of g.wat: the content whose words are indexed for a path, and the number of the
// file node they are indexed under.
export function encodeWat(content, num) {
  return encode([idToBytes(content, 'content'), num]);
}

export function decodeWat(bytes) {
  try {
    const v = decode(bytes);
    return { content: idFromBytes(v[0], 'content'), num: v[1] };
  } catch {
    return null;
  }
}

export function sharedMaps() {
  return { read: 'g.read', node: 'g.node', id: 'g.id', head: 'g.head' };
}

export function nodeKey(id) {
  return idToBytes(id, 'node').subarray(1).toString('base64url');
}

// The number of a node (or of a word of the links) as a key.
export function numKey(num) {
  return num.toString(36);
}

const numOfKey = (key) => {
  const n = /^[0-9a-z]{1,11}$/.test(key) ? parseInt(key, 36) : NaN;
  return Number.isSafeInteger(n) ? n : null;
};

export function nodeRaw(id) {
  return Buffer.from(idToBytes(id, 'node').subarray(1));
}

export function nodeOfRaw(raw) {
  return idFromRaw('node', raw);
}

export function contentKey(hash, language) {
  return `${idToBytes(hash, 'content').subarray(1).toString('base64url')}.${language || '-'}`;
}

// A path as a key. A key holds at most 512 bytes and a path up to 4096: a long path is
// kept under the hash of itself (behind a mark no short path starts with), and its row
// says the path.
export function longMark() {
  return '\u0001';
}

export function pathKey(path) {
  if (Buffer.byteLength(path, 'utf8') <= 400 && !path.startsWith('\u0001')) return path;
  return `\u0001${hashBytes('node', 'path\0', Buffer.from(path, 'utf8')).toString('hex')}`;
}

// A name as a key: lower case, at most 100 characters.
export function nameKey(name) {
  return clip(String(name).toLowerCase(), 100);
}

// The words of a name, in small letters: "findUserById" -> find, user, by, id;
// "6e. Payments are signed" -> 6e, payments, are, signed;
// "TEST-NOTES.md" -> test, notes, md. A part between two signs counts as a word too
// ("finduserbyid"), so a name written in one piece is found as it is typed.
export function nameWords(name) {
  const text = String(name);
  const out = new Set();
  for (const part of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (part) out.add(part);
  const split = text.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2');
  for (const part of split.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (part) out.add(part);
  return [...out];
}

// The names of one line that one search by words looks through (the keys of g.name).
export const NAMES_SCAN = 200000;

// ── rows ─────────────────────────────────────────────────────────────────────

export function fileStates() {
  return ['read', 'hidden', 'large', 'binary', 'missing', 'link'];
}

// THE STORED FORM OF THE ROWS. A row names a node by its number, so the functions that
// pack and unpack a row are handed the two ways across: numOf(id) -> number | null and
// idOf(number) -> id | null (GraphRows below has both, with a small memory).

// at: { content (id or null), state (word), nodes: [[qual, id]], language }
export function encodeAt(path, at, numOf) {
  const key = pathKey(path);
  const nums = at.nodes.map(([, id]) => {
    const num = numOf(id);
    if (num === null) fail('FAULT', 'a file of the graph names a node that has no number');
    return num;
  });
  return encode([at.content ? idToBytes(at.content, 'content') : null, fileStates().indexOf(at.state), at.nodes.map(([qual]) => qual), nums, key === path ? null : path, at.language || null]);
}

export function decodeAt(bytes, idOf) {
  const v = decode(bytes);
  const nodes = [];
  for (let i = 0; i < v[2].length; i += 1) {
    const id = idOf(v[3][i]);
    if (id) nodes.push([v[2][i], id]);
  }
  return { content: v[0] ? idFromBytes(v[0], 'content') : null, state: fileStates()[v[1]] || 'missing', nodes, path: v[4], language: v[5] };
}

// The path a row of g.at says, when its key is the hash of a long path; else null.
export function longPathOf(bytes) {
  const path = decode(bytes)[4];
  return typeof path === 'string' ? path : null;
}

// node row: { kind, path, qual (where it was born), at: { <lk>: path }, n? }
//   n   the count behind the place the node was born at (identity.mjs: nodeId). When the
//       id is nodeId(store, kind, path, qual, n), the row keeps n and the id is worked out
//       from the row; when it is not (or n is not known), the row keeps the 32 bytes.
//   A path of `at` that is the born path is kept as null: most nodes never move.
export function encodeNode(row, id, storeId) {
  const kind = PIECE_KINDS.indexOf(row.kind);
  const at = Object.keys(row.at).sort().map((lk) => [Buffer.from(lk, 'hex'), row.at[lk] === row.path ? null : row.at[lk]]);
  const worked = Number.isSafeInteger(row.n) && row.n >= 1 && nodeId(storeId, row.kind, row.path, row.qual, row.n) === id;
  return encode([kind >= 0 ? kind : row.kind, row.path, row.qual, at, worked ? row.n : nodeRaw(id)]);
}

// id: the id when the caller knows it (then nothing is worked out), else null.
export function decodeNode(bytes, id, storeId) {
  const v = decode(bytes);
  const kind = typeof v[0] === 'number' ? PIECE_KINDS[v[0]] : v[0];
  const at = {};
  for (const [lk, path] of v[3]) at[Buffer.from(lk).toString('hex')] = path === null ? v[1] : path;
  const row = { kind, path: v[1], qual: v[2], at };
  if (typeof v[4] === 'number') row.n = v[4];
  row.id = id || (typeof v[4] === 'number' ? nodeId(storeId, kind, v[1], v[2], v[4]) : nodeOfRaw(v[4]));
  return row;
}

// A link, as seen from the node whose row it is in:
//   { kind, other (the id of the other end), how (0 extracted, 1 inferred), score, rule,
//     own (0: made for the file of its `from`; 1: made by the links across layers),
//     ev: [[path or '' (the file of its `from`), line], …] }
//
// The stored form of the links of one node (packLinks): a list of groups
//   [word, own, [number of the other end, evidence, number, evidence, …]]
//   word       the number of [kind, how, score, rule] in g.word of the line, or the four
//              themselves when the line has more than WORDS_MAX of them
//   evidence   a line number, when the link has one piece of evidence and it stands in the
//              file of its `from`; else a list of line numbers and of [path, line]
// So a link costs a few bytes on each side. The order of the stored form says nothing:
// unpackLinks sorts by linkOrder, which is the order the view hands links out in.
export const WORDS_MAX = 4000;

export const wordKey = (kind, how, score, rule) => `${kind}\n${how}\n${score}\n${rule}`;

const packEvidence = (ev) => (ev.length === 1 && ev[0][0] === '' ? ev[0][1] : ev.map(([path, line]) => (path === '' ? line : [path, line])));
const unpackEvidence = (v) => (typeof v === 'number' ? [['', v]] : v.map((e) => (typeof e === 'number' ? ['', e] : [e[0], e[1]])));

// wordOf(kind, how, score, rule) -> the number of these four, or null (then they are kept
// in the row itself).
export function packLinks(list, numOf, wordOf) {
  const groups = new Map();
  for (const l of [...list].sort(linkOrder)) {
    const num = numOf(l.other);
    if (num === null) continue;
    const word = wordOf(l.kind, l.how, l.score, l.rule);
    const key = `${word === null ? `-${wordKey(l.kind, l.how, l.score, l.rule)}` : word}\n${l.own}`;
    let group = groups.get(key);
    if (!group) {
      group = [word === null ? [l.kind, l.how, l.score, l.rule] : word, l.own, []];
      groups.set(key, group);
    }
    group[2].push(num, packEvidence(l.ev));
  }
  return encode([...groups.values()]);
}

// wordAt(number) -> [kind, how, score, rule] | null.
export function unpackLinks(bytes, idOf, wordAt) {
  const out = [];
  for (const [word, own, items] of decode(bytes)) {
    const w = typeof word === 'number' ? wordAt(word) : word;
    if (!w) continue;
    for (let i = 0; i + 1 < items.length; i += 2) {
      const other = idOf(items[i]);
      if (other) out.push({ kind: w[0], other, how: w[1], score: w[2], rule: w[3], own, ev: unpackEvidence(items[i + 1]) });
    }
  }
  return out.sort(linkOrder);
}

export function linkOrder(a, b) {
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  if (a.other !== b.other) return a.other < b.other ? -1 : 1;
  if (a.rule !== b.rule) return a.rule < b.rule ? -1 : 1;
  return a.own - b.own;
}

// The nodes of a name: their numbers. Handed out as ids, sorted.
export function encodeIds(ids, numOf) {
  return encode(ids.map(numOf).filter((num) => num !== null).sort((a, b) => a - b));
}

export function decodeIds(bytes, idOf) {
  return decode(bytes).map(idOf).filter(Boolean).sort();
}

// A list of paths. A long list is squeezed (the paths of one folder say the same words).
const PATHS_SQUEEZED_FROM = 200;

export function encodePaths(paths) {
  const raw = encode([...paths].sort(byBytes));
  const sq = raw.length >= PATHS_SQUEEZED_FROM ? squeeze(raw, 'quick') : { codec: 0, data: raw };
  return Buffer.concat([Buffer.from([sq.codec]), sq.data]);
}

export function decodePaths(bytes) {
  return decode(unsqueeze(bytes[0], bytes.subarray(1), null));
}

// versions: [{ change, body }]
export function encodeVersions(list) {
  return encode(list.map((v) => [idToBytes(v.change, 'change'), Buffer.from(v.body)]));
}

export function decodeVersions(bytes) {
  return decode(bytes).map((v) => ({ change: idFromBytes(v[0], 'change'), body: Buffer.from(v[1]) }));
}

export function packReading(reading) {
  const sq = squeeze(encodeReading(reading), 'quick');
  return Buffer.concat([Buffer.from([sq.codec]), sq.data]);
}

export function unpackReading(bytes) {
  try {
    return decodeReading(unsqueeze(bytes[0], bytes.subarray(1), null));
  } catch {
    return null;
  }
}

const baseName = (path) => path.slice(path.lastIndexOf('/') + 1);

// The reading of a file that was not read: one piece, the file itself. Its body is the
// content it has (so another content is another version), or a fixed one for a content
// that is hidden or not here (nothing of a hidden content is kept).
export function fileOnlyReading(path, state, content) {
  const body = content && (state === 'large' || state === 'binary' || state === 'link') ? Buffer.from(idToBytes(content, 'content').subarray(1)) : bodyHash('');
  return {
    language: null,
    pieces: [{ kind: 'file', name: baseName(path), qual: '', parent: null, start: 0, end: 0, line: 1, endLine: 1, sig: '', body, exported: true }],
    refs: [],
    keys: null,
    problems: [],
  };
}

// ── reading the rows of one line ─────────────────────────────────────────────
//
// db: something with get(map, key) and keys(map, prefix, limit): store.derived, or the
// writer of the build (which then reads what it wrote in its open step).

const READINGS_KEPT = 48;
const NUMBERS_KEPT = 100000;

// storeId: the id of the store (the id of a node is worked out with it). It may be left
// out by a caller that reads only readings (stored).
export class GraphRows {
  constructor(db, lk, storeId = null) {
    this.db = db;
    this.lk = lk;
    this.storeId = storeId;
    this.maps = mapsOf(lk);
    this.readings = new Map();
    // A number is given to one id for ever, so what is remembered here is never wrong.
    this.nums = new Map(); // id -> number
    this.ids = new Map(); // number -> id
    this.dict = null; // the words of the links of this line: { list, index }
    this.numOf = this.numOf.bind(this);
    this.idOf = this.idOf.bind(this);
    this.wordAt = this.wordAt.bind(this);
  }

  // Forgets everything it remembers (the build calls it when it empties the graph).
  reset() {
    this.readings.clear();
    this.nums.clear();
    this.ids.clear();
    this.dict = null;
  }

  remind(id, num) {
    if (this.nums.size >= NUMBERS_KEPT) {
      this.nums.clear();
      this.ids.clear();
    }
    this.nums.set(id, num);
    this.ids.set(num, id);
  }

  // The number of a node, or null for an id that never was a node here.
  numOf(id) {
    const known = this.nums.get(id);
    if (known !== undefined) return known;
    if (!isId(id, 'node')) return null;
    const row = this.db.get('g.id', nodeKey(id));
    if (!row) return null;
    const num = decode(row.value);
    this.remind(id, num);
    return num;
  }

  // The id of the node with a number, or null when no node has it (any more).
  idOf(num) {
    const known = this.ids.get(num);
    if (known !== undefined) return known;
    if (!Number.isSafeInteger(num) || num < 0) return null;
    const row = this.db.get('g.node', numKey(num));
    if (!row) return null;
    if (!this.storeId) fail('FAULT', 'the rows of the graph were opened without the id of the store');
    const { id } = decodeNode(row.value, null, this.storeId);
    this.remind(id, num);
    return id;
  }

  // The words of the links of this line: every [kind, how, score, rule] that has a number.
  words() {
    if (!this.dict) {
      const list = [];
      const index = new Map();
      for (const row of this.db.keys(this.maps.word, '')) {
        const n = numOfKey(row.key);
        if (n === null) continue;
        const word = decode(row.value);
        list[n] = word;
        index.set(wordKey(word[0], word[1], word[2], word[3]), n);
      }
      this.dict = { list, index };
    }
    return this.dict;
  }

  forgetWords() {
    this.dict = null;
  }

  // A word that was written after the words were read (by the build this view belongs
  // to) is read again.
  wordAt(n) {
    let word = this.words().list[n];
    if (!word) {
      this.dict = null;
      word = this.words().list[n];
    }
    return word || null;
  }

  at(path) {
    const row = this.db.get(this.maps.at, pathKey(path));
    return row ? decodeAt(row.value, this.idOf) : null;
  }

  node(id) {
    const num = this.numOf(id);
    if (num === null) return null;
    const row = this.db.get('g.node', numKey(num));
    return row ? decodeNode(row.value, id, this.storeId) : null;
  }

  // The id of the node of `qual` in the file at `path`, from the row of the file alone:
  // what decodeAt(...).nodes.find(([q]) => q === qual) gives, without working out the ids of
  // the other nodes of the file. null when there is no such row or node.
  idAt(path, qual) {
    const row = this.db.get(this.maps.at, pathKey(path));
    if (!row) return null;
    const v = decode(row.value);
    for (let i = 0; i < v[2].length; i += 1) {
      if (v[2][i] !== qual) continue;
      const id = this.idOf(v[3][i]);
      if (id) return id;
    }
    return null;
  }

  // What the row of a file says of one node in it, without the reading of the file and
  // without working out the ids of its other nodes: { state, qual }, or null when the node
  // is not in that file (exactly when decodeAt would leave it out of at.nodes).
  glance(path, id) {
    const row = this.db.get(this.maps.at, pathKey(path));
    if (!row) return null;
    const num = this.numOf(id);
    if (num === null) return null;
    const v = decode(row.value);
    const i = v[3].indexOf(num);
    return i < 0 ? null : { state: fileStates()[v[1]] || 'missing', qual: v[2][i] };
  }

  // The path a node is at on this line, or null.
  pathOf(id) {
    const row = this.node(id);
    const path = row ? row.at[this.lk] : undefined;
    return typeof path === 'string' ? path : null;
  }

  // The links of one side of a node, in the order of linkOrder.
  links(side, id) {
    const num = this.numOf(id);
    if (num === null) return [];
    const row = this.db.get(side === 'out' ? this.maps.out : this.maps.in, numKey(num));
    return row ? unpackLinks(row.value, this.idOf, this.wordAt) : [];
  }

  named(name) {
    const key = nameKey(name);
    if (!key) return [];
    const row = this.db.get(this.maps.name, key);
    return row ? decodeIds(row.value, this.idOf) : [];
  }

  // The nodes whose name holds one of the words (small letters). The keys of g.name are
  // looked through, at most NAMES_SCAN of them: nothing new is stored for it. For every
  // word: the ids of the names that hold it as a part between two signs first (sure), then
  // the ids of the names that hold its letters anywhere (the caller looks at the name of the
  // node: "user" stands in "findUserById", and not in "abuser").
  //   -> { found: Map word -> [id], stopped: true when names were left that were not looked at }
  holding(words) {
    const sure = new Map(words.map((w) => [w, []]));
    const maybe = new Map(words.map((w) => [w, []]));
    const rows = words.length ? this.db.keys(this.maps.name, '', NAMES_SCAN + 1) : [];
    const stopped = rows.length > NAMES_SCAN;
    for (const row of stopped ? rows.slice(0, NAMES_SCAN) : rows) {
      let parts = null;
      for (const w of words) {
        if (!row.key.includes(w)) continue;
        if (!parts) parts = new Set(row.key.split(/[^\p{L}\p{N}]+/u));
        const list = parts.has(w) ? sure.get(w) : maybe.get(w);
        for (const id of decodeIds(row.value, this.idOf)) list.push(id);
      }
    }
    const found = new Map();
    for (const w of words) found.set(w, [...sure.get(w), ...maybe.get(w)]);
    return { found, stopped };
  }

  refPaths(name) {
    const key = nameKey(name);
    if (!key) return [];
    const row = this.db.get(this.maps.ref, key);
    return row ? decodePaths(row.value) : [];
  }

  // THE INDEX OF WORDS. The file nodes whose text may hold every one of the words: the
  // numbers of g.text of each word, cut down to those every word has, the first `max` of
  // them as ids. Unfiltered and not yet sure: the caller passes each file through the read
  // check and then looks at its words (wordsAt).
  //   -> { ids, stopped: true when more than `max` files may hold the words }
  textFiles(words, max) {
    let both = null;
    const lists = [];
    for (const word of words) {
      const row = this.db.get(this.maps.text, word);
      const list = row ? unpackNumbers(row.value) : [];
      if (!list.length) return { ids: [], stopped: false };
      lists.push(list);
    }
    lists.sort((a, b) => a.length - b.length);
    for (const list of lists) {
      if (both === null) both = list;
      else {
        const have = new Set(list);
        both = both.filter((n) => have.has(n));
      }
      if (!both.length) break;
    }
    const ids = [];
    for (const num of (both || []).slice(0, max)) {
      const id = this.idOf(num);
      if (id) ids.push(id);
    }
    return { ids, stopped: (both || []).length > max };
  }

  // The words that are indexed for the file at a path: { words: Map word -> [line], more,
  // cut }, or null when the words of the content the file has NOW are not indexed.
  wordsAt(path, content) {
    const row = this.db.get(this.maps.wat, pathKey(path));
    const wat = row ? decodeWat(row.value) : null;
    if (!wat || wat.content !== content) return null;
    const kept = this.db.get(WORDS_MAP, contentKey(content, null));
    return kept ? unpackWords(kept.value) : null;
  }

  versions(id) {
    const num = this.numOf(id);
    if (num === null) return [];
    const row = this.db.get(this.maps.ver, numKey(num));
    return row ? decodeVersions(row.value) : [];
  }

  // The stored reading of a content, or null when none is kept.
  stored(content, language) {
    const key = contentKey(content, language);
    let reading = this.readings.get(key);
    if (reading === undefined) {
      const row = this.db.get('g.read', key);
      reading = row ? unpackReading(row.value) : null;
      if (this.readings.size >= READINGS_KEPT) this.readings.delete(this.readings.keys().next().value);
      this.readings.set(key, reading);
    }
    return reading;
  }

  forget(content, language) {
    this.readings.delete(contentKey(content, language));
  }

  remember(content, language, reading) {
    if (this.readings.size >= READINGS_KEPT) this.readings.delete(this.readings.keys().next().value);
    this.readings.set(contentKey(content, language), reading);
  }

  // The reading of the file a row of g.at stands for. Never null: a file that was not
  // read, or whose reading is gone, is its one piece of the kind 'file'.
  readingAt(path, at) {
    const kept = at.state === 'read' && at.content ? this.stored(at.content, at.language) : null;
    if (!kept) return fileOnlyReading(path, at.state === 'read' ? 'missing' : at.state, at.content);
    const name = baseName(path);
    // The reading is kept once per content, so the name of its file piece is the name of
    // the path it was first read at. Here it gets the name of this path.
    return { ...kept, pieces: kept.pieces.map((p) => (p.kind === 'file' && p.name !== name ? { ...p, name } : p)) };
  }
}

// ── the view ─────────────────────────────────────────────────────────────────

let tagger = null;

// graph/tags.mjs hands in the function that works out the tags of a node.
export function setTagger(fn) {
  if (typeof fn !== 'function') fail('FAULT', 'the tagger of the graph is a function');
  tagger = fn;
}

function basicTags(node) {
  const tags = [`kind:${node.kind}`];
  if (node.language) tags.push(`language:${node.language}`);
  const slash = node.path.indexOf('/');
  if (slash > 0) tags.push(`folder:${node.path.slice(0, slash)}`);
  return tags;
}

function tagsOf(node) {
  if (!tagger) return basicTags(node);
  const tags = tagger(node);
  return Array.isArray(tags) ? tags.filter((t) => typeof t === 'string') : [];
}

const FILES_KEPT = 32;
const HOW = ['extracted', 'inferred'];

// The view of a line as its index stands, WITHOUT bringing it up to the head. For the build
// (which hands it to the functions that resolve links) and for graphOf.
export function viewOf(store, line, head, db = store.derived) {
  const lk = lineKey(line);
  const rows = new GraphRows(db, lk, store.id);
  const files = new Map(); // path -> { at, reading, byQual, qualOf, text } of the files asked about

  const fileOf = (path) => {
    if (typeof path !== 'string' || !path) return null;
    let f = files.get(path);
    if (f !== undefined) return f;
    const at = rows.at(path);
    if (!at) f = null;
    else {
      const reading = rows.readingAt(path, at);
      const byQual = new Map();
      for (const p of reading.pieces) if (!byQual.has(p.qual)) byQual.set(p.qual, p);
      f = { at, reading, byQual, qualOf: new Map(at.nodes.map(([qual, id]) => [id, qual])), text: null };
    }
    if (files.size >= FILES_KEPT) files.delete(files.keys().next().value);
    files.set(path, f);
    return f;
  };

  const make = (id, path, f, piece, born) => {
    const node = {
      id,
      kind: piece.kind,
      name: piece.name,
      qual: piece.qual,
      path,
      line: piece.line,
      endLine: piece.endLine,
      sig: piece.sig,
      body: Buffer.from(piece.body),
      exported: piece.exported,
      parent: piece.parent,
      start: piece.start,
      end: piece.end,
      language: f.reading.language,
      born,
      state: f.at.state,
      ref: line,
    };
    node.tags = Object.freeze(tagsOf(node));
    return Object.freeze(node);
  };

  const nodeOf = (id) => {
    if (!isId(id, 'node')) return null;
    const row = rows.node(id);
    const path = row ? row.at[lk] : undefined;
    if (typeof path !== 'string') return null;
    const f = fileOf(path);
    if (!f) return null;
    const qual = f.qualOf.get(id);
    const piece = qual === undefined ? null : f.byQual.get(qual);
    if (!piece) return null;
    return make(id, path, f, piece, Object.freeze({ path: row.path, qual: row.qual }));
  };

  // A NODE AT A GLANCE, for the read check: id, path, ref (the line), state and qual are
  // there at once, from the rows of the node and its file; every other field (name, kind,
  // tags, body, …) works out the whole node the first time it is asked, and is then the
  // value view.node(id) gives. So the read check (graph/graph.mjs pointOf: id, path, ref)
  // and a gate that looks at the state judge a node exactly as they judge the whole node,
  // and a node that is turned away is never decoded. null where view.node(id) is null
  // because the node is not in its file.
  const LAZY = ['kind', 'name', 'line', 'endLine', 'sig', 'body', 'exported', 'parent', 'start', 'end', 'language', 'born', 'tags'];
  const glimpse = (id) => {
    if (!isId(id, 'node')) return null;
    const row = rows.node(id);
    const path = row ? row.at[lk] : undefined;
    if (typeof path !== 'string') return null;
    const seen = rows.glance(path, id);
    if (!seen) return null;
    let whole;
    const full = () => {
      if (whole === undefined) whole = nodeOf(id);
      return whole;
    };
    const out = { id, path, ref: line, state: seen.state, qual: seen.qual };
    for (const field of LAZY) Object.defineProperty(out, field, { enumerable: true, get: () => (full() ? full()[field] : undefined) });
    return Object.freeze(out);
  };

  // The content of a file whose text may be shown NOW: the file was read as text, and its
  // content is not hidden at this moment (judged here, whatever the index says: a content
  // that was hidden after the index was built gives no word and no line). Else null.
  const shownContent = (path) => {
    const f = fileOf(path);
    if (!f || f.at.state !== 'read' || !f.at.content) return null;
    return grayOf(store, f.at.content) ? null : f.at.content;
  };

  // The line as written at a line of a file: the text of a ref that stands there.
  const textAt = (path, lineNo) => {
    const f = fileOf(path);
    if (!f) return '';
    if (!f.text) {
      f.text = new Map();
      for (const r of f.reading.refs) if (!f.text.has(r.line)) f.text.set(r.line, r.text);
    }
    return f.text.get(lineNo) || '';
  };

  const linksOf = (side, id) => {
    if (!isId(id, 'node') || rows.pathOf(id) === null) return [];
    const where = new Map(); // node id -> its path now
    const pathOf = (nodeId) => {
      if (!where.has(nodeId)) where.set(nodeId, rows.pathOf(nodeId));
      return where.get(nodeId);
    };
    const out = [];
    for (const l of rows.links(side, id)) {
      const from = side === 'out' ? id : l.other;
      const to = side === 'out' ? l.other : id;
      const home = pathOf(from);
      if (home === null || pathOf(to) === null) continue;
      const evidence = l.ev.map(([p, lineNo]) => {
        const path = p || home;
        return Object.freeze({ path, line: lineNo, text: textAt(path, lineNo) });
      });
      out.push(Object.freeze({ kind: l.kind, from, to, how: HOW[l.how] || 'inferred', score: l.score, evidence: Object.freeze(evidence), rule: l.rule }));
    }
    return out;
  };

  return Object.freeze({
    head,
    line,
    node: nodeOf,
    glimpse,
    named: (name) => (typeof name === 'string' ? rows.named(name) : []),
    byName(name) {
      if (typeof name !== 'string' || !name) return [];
      const want = name.toLowerCase();
      const out = [];
      for (const id of rows.named(name)) {
        const n = nodeOf(id);
        if (n && n.name.toLowerCase() === want) out.push(n);
      }
      return out;
    },
    inFile(path) {
      const f = fileOf(path);
      if (!f) return [];
      const out = [];
      for (const [qual, id] of f.at.nodes) {
        const piece = f.byQual.get(qual);
        if (!piece) continue;
        const row = rows.node(id);
        out.push(make(id, path, f, piece, Object.freeze(row ? { path: row.path, qual: row.qual } : { path, qual })));
      }
      return out;
    },
    out: (id) => linksOf('out', id),
    in: (id) => linksOf('in', id),
    files(under = '') {
      const maps = mapsOf(lk);
      const inside = (path) => !under || path === under || path.startsWith(`${under}/`);
      const out = [];
      for (const row of db.keys(maps.at, under || '')) if (!row.key.startsWith(longMark()) && inside(row.key)) out.push(row.key);
      let long = false;
      for (const row of db.keys(maps.at, longMark())) {
        const path = longPathOf(row.value);
        if (path !== null && inside(path)) {
          out.push(path);
          long = true;
        }
      }
      return long ? out.sort(byBytes) : out;
    },
    reading(path) {
      const f = fileOf(path);
      return f ? { ...f.reading, state: f.at.state } : null;
    },
    idAt(path, qual) {
      // From the row of the file alone, without its reading: the same id that
      // fileOf(path).at.nodes gives (the first node of that qual that has an id).
      const f = typeof path === 'string' && path ? files.get(path) : null;
      if (f !== undefined && f !== null) {
        const hit = f.at.nodes.find(([q]) => q === qual);
        return hit ? hit[1] : null;
      }
      return typeof path === 'string' && path ? rows.idAt(path, qual) : null;
    },
    refPaths: (name) => (typeof name === 'string' ? rows.refPaths(name) : []),
    holding: (words) => rows.holding([...new Set((Array.isArray(words) ? words : []).filter((w) => typeof w === 'string' && w.length >= 2).map((w) => w.toLowerCase()))].slice(0, 12)),
    versions: (id) => (isId(id, 'node') ? rows.versions(id) : []),
    // ── the index of words (graph/words.mjs) ──
    wordState: () => wordStateOf(db, line, mapsOf(lk)),
    textFiles: (words, max) => rows.textFiles(Array.isArray(words) ? words.filter((w) => typeof w === 'string' && w) : [], Number.isSafeInteger(max) && max > 0 ? max : 1),
    textOf(path) {
      const content = shownContent(path);
      return content ? rows.wordsAt(path, content) : null;
    },
    textFull(path) {
      const content = shownContent(path);
      if (!content) return null;
      let bytes = null;
      try {
        bytes = store.content.get(content);
      } catch {
        bytes = null;
      }
      return bytes ? maskedText(bytes) : null;
    },
  });
}

// The graph of a line, brought up to its head first.
export function graphOf(store, line = 'main') {
  const { head } = bringUp(store, line);
  return viewOf(store, line, head);
}

// The point of a node for the one read check. It names the line the node was read on, so
// that the rules of the private lines (door/lines.mjs) see it: a node on the shelf of
// another builder is not read, whatever its path. (One argument only: the callers hand
// this function to map.)
export function pointOf(node) {
  return { kind: 'node', id: node.id, folder: node.path, line: node.ref };
}

// THE LINE OF AN ASK, judged before its graph is opened. Every ask of the graph layer that
// takes a line from the asker gets its view through lineFor or graphFor, so the judgment
// stands in one place. `may` is the read check of the store the line is in, asked without
// a read (ctx.may; for another store of the company: the `may` of the reader of that
// store). A line the asker may not read (a shelf, an automatic save or the line of an AI
// actor of another person: door/lines.mjs) gets exactly the answer of a line that is not
// there, in the words of truth/refs.mjs resolve. A change id is no line: by its id the
// change on a private line would be read past the name of the line.
export function lineFor(may, line) {
  checkRefName(line);
  if (!lineReadable(may, line)) fail('UNKNOWN', `there is no line named "${line}"`);
  return line;
}

// The judgment of lineFor alone, for an ask that answers over several stores and leaves
// out a store that has no such line (the notes, the brain, the Files space).
export function lineReadable(may, line) {
  return typeof line === 'string' && !isId(line, 'change') && may({ kind: 'line', id: line }) === true;
}

// The graph of a line for the asker of ctx: lineFor, then graphOf.
export function graphFor(ctx, line = 'main') {
  return graphOf(ctx.store, lineFor(ctx.may, line));
}
