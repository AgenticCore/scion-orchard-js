// THE NOTEBOOK: notes as a linked notebook, tags on any file, and
// the search over notes and over the words inside office files.
//
// A note is a Markdown file of a store (a team's notes store, or any other store of the
// company). The Markdown reader (graph/reader/markdown.mjs) already gives what a
// note says: its links ([[note]], [[note|other name]], [text](path)), its tags (#tag), its
// keys at the top (aliases, tags, description) and the code names it writes in backticks.
// This file works out what those mean. NOTHING OF IT IS STORED: no link of the notebook is
// written into the graph or into a store. Every answer is worked out when it is asked, from
// the readings and the index of names the graph keeps (graph/graph.mjs), so deleting the
// graph and building it again changes no answer, and nothing of one store is ever copied
// into another.
//
// ── WHAT A REF OF A NOTE IS (formOf) ─────────────────────────────────────────
//
//   tag    "#brand"                       a tag of the note
//   web    "https://…", "mailto:…"        an address outside; never a note, never "missing"
//   wiki   [[note]], [[note#Heading]], [[note|other name]]
//   link   [text](path), [label]: path
//   code   `login`, `User.login`, `src/app/auth.js`, `src/app/auth.js::login`
//                                         a note that NAMES a piece of code
//   The reader keeps one line of evidence per ref (at most 200 characters); the form is read
//   from that line. On a line longer than that, a link whose brackets were cut off is taken
//   for a path when it looks like one and for a code name otherwise.
//
// ── HOW A LINK TO A NOTE IS RESOLVED (resolveNote) ───────────────────────────
//
//   1. as a path: beside the note that holds the link, then from the top of the store; as
//      written, then with ".md" and ".markdown";
//   2. by the NAME of a note (its file name without the ending), letter case not counted;
//      with folders in front ("guides/install") the path must end that way;
//   3. by one of its OTHER NAMES (the key `aliases` at the top of a note).
//   Where several notes fit, the one nearest to the linking note wins (the longest shared
//   start of the path, then the first path). "note#Heading" ends at that heading when the
//   note has it, else at the note.
//   A LINK THAT RESOLVES TO NOTHING IS KEPT AS "missing", never dropped. A link to a note
//   the asker may not read gets the same answer as a link to a note that does not exist.
//   Links between notes stay inside one store.
//
// ── A NOTE THAT NAMES A FUNCTION (the link `names`) ──────────────────────────
//
//   A code name in backticks names: `PATH::QUAL` that piece; `PATH` that file; `a.b` the
//   pieces whose qualified name is "a.b" (or ends in ".a.b"). A BARE NAME (`login`, `main`)
//   names a piece of code of that name (function, class, method, variable, type, route,
//   table) only when the tie is clear enough to be meant, the way the links between code
//   files never guess (graph/links.mjs: "exactly one such file has the name"):
//     - exactly one piece of that name is there, among the pieces the asker may read in the
//       stores the ask looks through (the note's own file not counted): it is tied;
//     - several are there and the note names the file of some of them elsewhere (`src/a.js`,
//       `src/a.js::other`, a link to the file): those are tied;
//     - several are there and nothing in the note picks one: it is tied to NONE of them. It
//       makes no link, no "what links here", no line in a context and no stale notice;
//       `note links` lists it once as a name that several pieces share, with their number.
//   So a note that writes a common word such as `main` or `work` in backticks is not tied
//   to every function of that name in the store. The same rule runs both ways: from the
//   note (notes.links, the links of the brain) and from the piece (namingNotes). A key inside
//   a settings file (`config.json::server.port`) is no piece: the link ends at the nearest
//   one, the first-level key that holds it or the file, and says so (endsAt, why). The piece is
//   looked for in the store of the note AND in every other store of the company that is
//   open (truth/company.mjs: companyOf), each read through the read check of the store the
//   piece is in. how: 'inferred', rule "note-names". Never stored in either store.
//
//   IN THE CONTEXT OF THE FUNCTION. graph/context.mjs offers a hook (setContextNotes): the notes that name an asked piece are added to its
//   context, inside a share of the budget, each with the line that names it. With the ctx
//   of the ask (graph.context hands it in) the notes of the other stores are read too.
//
//   FLAGGED WHEN THE CONTRACT CHANGES. The ask notes.stale lists the notes that name a
//   piece whose contract changed (or that was removed or renamed) in one of the last
//   NOTICE_CHANGES changes of the line `main` of a store of the company, and that were not
//   changed since (the alerts, graph/alerts.mjs changeEffects, say what a change
//   did). The notice source "notes-stale" gives the WRITER of such a note (who wrote one of
//   its last versions) one notice to know: what 'note-names-changed', name "<the note's
//   node id>@<the change id>". No path, no name, no content; none for a writer who may not
//   read the note or the changed piece.
//
// ── TAGS ON ANY FILE ─────────────────────────────────────────────────────────
//
//   The tags of a note: every #tag in its text and the key `tags` at the top. A COMPANION
//   NOTE (door/notebook.mjs: "deck.pptx.note.md" beside "deck.pptx") gives its tags and its
//   description to the file it stands beside: a search for a tag finds the deck.
//
// ── HOW A SEARCH FINDS THE WORDS INSIDE AN OFFICE FILE ───────────────────────
//
//   The reader of office files (graph/reader/office-text.mjs) makes one ref per word of
//   every masked line, with the line as evidence. The graph keeps for every name of a ref
//   the files that hold it (view.refPaths). notes.search asks that index for each word of
//   the question, opens the readings of those files, and hands back the slide (the piece
//   of the kind 'heading') with the masked line. A value the secret scanner masked was
//   never a word of a line, so it is in no index and no search finds it.
//   THE RUNNING TEXT OF A NOTE is found through the index of words
//   (graph/words.mjs): every asked word must stand in the note; the answer names the line,
//   a short piece of it (secrets masked) and the heading it stands under. It ranks under
//   every match by a name. A store whose graph was built before there was such an index
//   says so (index: 'none') and names `orchard graph build`.
//   A note and a heading are found by their whole name and by every word inside it: the
//   heading "6e. Payments are signed" for "payments" (graph/ask.mjs nodesByWords).
//
// ── THE ASKS (all through the filter pattern of the design) ──────────
//
//   notes.links     { note, store?, line?, under?, notUnder? }
//                                                     what a note links to and names
//   notes.backlinks { note, store?, line?, under?, notUnder? }
//                                                     "what links here": the notes that link
//                                                     to a note, or that name a piece
//   notes.tags      { tag? | file?, store?, line? }   the files of a tag; the tags of a
//                                                     file; or every tag with its count
//   notes.search    { q, tags?, store?, line?, limit?, under?, notUnder? }
//                                                     notes, tagged files and the words
//                                                     inside office files, in the order of
//                                                     orderOf below
//
//   under, notUnder: a folder or a list of folders (graph/ask.mjs foldersOf). They narrow
//   the gate of every store AFTER its read check: only what stands under one of `under`
//   and under none of `notUnder` is there for the ask. For notes.links they narrow the
//   names of code and the notes that link here; the note asked about is found as named.
//   notes.stale     { store?, line?, limit? }         notes that name a changed contract
//   notes.words     { file, store?, line? }           the words that were read out of an
//                                                     office file, as they are indexed
//
//   store: the name or the id of ONE store of the company (the list of the home store);
//   without it every store that is open and not archived is looked through. An ask is sent
//   to the home store; a thing of another store is read with the asker's key AS IT IS
//   REGISTERED THERE (a key that store does not know reads nothing of it and is told
//   nothing), through openReader of that store, so the read is a row of ITS access log.
//   Every node passes its store's read check BEFORE it is ranked, counted or handed back.
//
// BOUNDED. The names, other names and tags of the notes of a store are gathered once per
// head of a line (at most NOTES_SCAN_MAX notes; the answer says when there were more).
// "What links here" looks through those notes. Everything else starts at the index of names.

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { defineAsk } from '../door/asks.mjs';
import { companionOf, targetOf } from '../door/notebook.mjs';
import { couldRead, openReader } from '../door/reading.mjs';
import { memberById, memberByName, memberOf, searchable } from '../truth/company.mjs';
import { DAY_MS } from '../truth/ledger.mjs';
import { TO_KNOW_DAYS, registerNoticeSource } from '../truth/notices.mjs';
import { checkRefName, readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { NOTICE_CHANGES, NOTICE_LINE, changeEffects, openGate, seenItem, walkReadable } from './alerts.mjs';
import { PART_RANK_MAX, folderKeep, foldersOf, narrowed, nodesByWords, placeOf, settingsEnd } from './ask.mjs';
import { setContextNotes } from './context.mjs';
import { graphOf, lineFor, pointOf } from './graph.mjs';
import { isWordLanguage, languageOf } from './reader/index.mjs';
import { SETTINGS_KEYS_MAX } from './reader/json.mjs';
import './tags.mjs';
import { askedWords, placeOfHit, textSearch } from './words.mjs';

export const NOTES_FORMAT = 1;
export const NAMES_RULE = 'note-names';
export const NOTES_SCAN_MAX = 5000; // notes of one store whose names and tags are gathered
export const NAMING_FILES_MAX = 60; // notes looked at for one name of a piece
export const NAMES_MAX = 8; // pieces one bare code name stands for
export const LINKS_MAX = 300; // rows of one answer
export const SEARCH_LIMIT = 30;
export const SEARCH_FILES = 200; // files looked at for one word
export const STALE_MAX = 100;

const CODE_KINDS = new Set(['function', 'class', 'method', 'variable', 'type', 'route', 'table']);
const NOTE_ENDINGS = ['.md', '.markdown'];
const VERSIONS_LOOKED = 10;

// ── small helpers ────────────────────────────────────────────────────────────

const baseOf = (path) => path.slice(path.lastIndexOf('/') + 1);
const dirOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
const isNotePath = (path) => languageOf(path) === 'markdown';
const lineOf = (args) => checkRefName(args.line === undefined || args.line === null ? 'main' : args.line);
const whole = (value, fallback, max) => (Number.isSafeInteger(value) && value >= 1 ? Math.min(value, max) : fallback);

function withoutEnding(path) {
  const low = path.toLowerCase();
  for (const e of NOTE_ENDINGS) if (low.endsWith(e) && path.length > e.length) return path.slice(0, -e.length);
  return path;
}

// The name of a note: its file name without the ending.
export const stemOf = (path) => withoutEnding(baseOf(path));

// "a/b" + "../c/./d" -> "a/c/d"; null when the path leaves the store.
function joinPath(dir, rel) {
  const out = dir ? dir.split('/') : [];
  for (const part of rel.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}

function shared(a, b) {
  const x = a.split('/');
  const y = b.split('/');
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n += 1;
  return n;
}

// Of several paths, the one nearest to `from`; then the first path.
function nearest(paths, from) {
  let best = null;
  let bestScore = -1;
  for (const p of paths) {
    const score = shared(dirOf(from), p);
    if (score > bestScore || (score === bestScore && p < best)) {
      best = p;
      bestScore = score;
    }
  }
  return best;
}

const listOfWords = (value) => {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  return items.filter((v) => typeof v === 'string').map((v) => v.trim()).filter(Boolean);
};

// The other names of a note: the key `aliases` (or `alias`) at its top.
export function aliasesOf(keys) {
  if (!keys || typeof keys !== 'object') return [];
  return [...new Set([...listOfWords(keys.aliases), ...listOfWords(keys.alias)])].slice(0, 50);
}

const tagForm = (text) => text.trim().replace(/^#/, '').toLowerCase();

// The tags of a note: every #tag of its text and the key `tags` at its top, in one form
// (no "#", small letters).
export function tagsOf(reading) {
  const out = new Set();
  if (!reading) return [];
  for (const r of reading.refs || []) if (r.kind === 'ref' && r.name.startsWith('#') && r.name.length > 1) out.add(tagForm(r.name));
  const keys = reading.keys && typeof reading.keys === 'object' ? reading.keys : null;
  if (keys) {
    const given = Array.isArray(keys.tags) ? keys.tags : typeof keys.tags === 'string' ? keys.tags.split(/[,\s]+/) : [];
    for (const t of given) if (typeof t === 'string' && tagForm(t)) out.add(tagForm(t));
  }
  return [...out].sort();
}

const descriptionOf = (reading) => (reading && reading.keys && typeof reading.keys.description === 'string' ? reading.keys.description.slice(0, 500) : null);

// What a ref of a note is (see the header).
export function formOf(r) {
  const name = r.name;
  if (name.startsWith('#')) return 'tag';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(name) || /^(mailto|tel):/i.test(name)) return 'web';
  if (r.as) return 'wiki';
  const text = typeof r.text === 'string' ? r.text : '';
  if (text.replace(/\[\[\s+/g, '[[').includes(`[[${name}`)) return 'wiki';
  if (text.includes(`](${name}`) || text.includes(`](<${name}`) || text.includes(`<${name}>`) || /^\s{0,3}\[[^\]]+\]:/.test(text)) return 'link';
  if (text.includes('`')) return 'code';
  return name.includes('/') || /\.[A-Za-z0-9]{1,8}$/.test(name) ? 'link' : 'code';
}

// ── the notebook of one store: names, other names, tags ──────────────────────

const books = new WeakMap(); // store -> Map(line -> { head, book })

const push = (map, key, value) => {
  const have = map.get(key);
  if (!have) map.set(key, [value]);
  else if (!have.includes(value)) have.push(value);
};

// UNFILTERED: everything of the line. Whoever uses it passes every node through the read
// check of the store before it is shown or counted. A note whose content is hidden is not
// in it at all.
function bookOf(part) {
  const { store, view } = part;
  let byLine = books.get(store);
  if (!byLine) {
    byLine = new Map();
    books.set(store, byLine);
  }
  const have = byLine.get(view.line);
  if (have && have.head === view.head) return have.book;
  const book = { notes: [], stems: new Map(), aliases: new Map(), tags: new Map(), leftOut: 0 };
  for (const path of view.files()) {
    if (!isNotePath(path)) continue;
    if (book.notes.length >= NOTES_SCAN_MAX) {
      book.leftOut += 1;
      continue;
    }
    const reading = view.reading(path);
    if (!reading || reading.state !== 'read') continue;
    book.notes.push(path);
    push(book.stems, stemOf(path).toLowerCase(), path);
    for (const a of aliasesOf(reading.keys)) push(book.aliases, a.toLowerCase(), path);
    for (const t of tagsOf(reading)) push(book.tags, t, path);
  }
  if (byLine.size >= 8) byLine.clear();
  byLine.set(view.line, { head: view.head, book });
  return book;
}

// Where a link of a note ends: { path, qual, headingMissing } or null (see the header).
export function resolveNote(view, book, from, target) {
  let t = String(target).trim().replace(/\\/g, '/');
  let heading = '';
  const hash = t.indexOf('#');
  if (hash >= 0) {
    heading = t.slice(hash + 1).trim();
    t = t.slice(0, hash).trim();
  }
  if (t.includes('%')) {
    try {
      t = decodeURIComponent(t);
    } catch {
      // a "%" that is no escape: the text as written
    }
  }
  let path = null;
  if (t === '') path = from;
  else {
    const tries = [];
    for (const base of [joinPath(dirOf(from), t), joinPath('', t)]) {
      if (!base) continue;
      for (const ending of ['', ...NOTE_ENDINGS]) if (!tries.includes(base + ending)) tries.push(base + ending);
    }
    path = tries.find((p) => view.idAt(p, '')) || null;
    if (!path) {
      const want = withoutEnding(t).toLowerCase().replace(/^\/+/, '');
      const key = want.slice(want.lastIndexOf('/') + 1);
      let found = (book.stems.get(key) || []).filter((p) => !want.includes('/') || withoutEnding(p).toLowerCase() === want || withoutEnding(p).toLowerCase().endsWith(`/${want}`));
      if (!found.length && !t.includes('/')) found = book.aliases.get(t.toLowerCase()) || [];
      path = found.length ? nearest(found, from) : null;
    }
  }
  if (!path) return null;
  let qual = '';
  if (heading) {
    const reading = view.reading(path);
    const low = heading.toLowerCase();
    const piece = reading ? reading.pieces.find((p) => p.kind === 'heading' && p.name.toLowerCase() === low) : null;
    if (piece) qual = piece.qual;
  }
  return { path, qual, headingMissing: Boolean(heading) && qual === '' };
}

// The pieces of one store a code name of a note stands for. With the gate of the store the
// read check runs BEFORE the list is cut to NAMES_MAX (only readable pieces are handed
// back); without a gate the list is UNFILTERED.
export function codeTargets(view, name, gate = null) {
  const mine = (list) => (gate ? gate.nodes(list) : list);
  const cut = name.indexOf('::');
  if (cut > 0) {
    const id = view.idAt(name.slice(0, cut), name.slice(cut + 2));
    if (id) return mine([view.node(id)].filter(Boolean));
  }
  const fileId = view.idAt(name, '');
  if (fileId) return mine([view.node(fileId)].filter(Boolean));
  const last = name.split(/::|[.#]/).pop();
  if (!last) return [];
  const found = view.byName(last).filter((n) => CODE_KINDS.has(n.kind));
  if (last === name) return mine(found).slice(0, NAMES_MAX);
  const dotted = name.replace(/::|#/g, '.');
  return mine(found.filter((n) => n.qual === dotted || n.qual.endsWith(`.${dotted}`))).slice(0, NAMES_MAX);
}

// ── the rule for a bare name (see the header) ────────────────────────────────

// A bare name: no "::", no ".", no "#", and not the path of a file of the store.
export const isBareName = (view, name) => typeof name === 'string' && name !== '' && name.split(/::|[.#]/).pop() === name && !view.idAt(name, '');

// The files a note names anywhere in it: a path in backticks, the path before "::", the
// path of a link. As written from the top of the store, and as seen from the note's folder.
export function filesNamedBy(reading, notePath) {
  const out = new Set();
  for (const r of reading && Array.isArray(reading.refs) ? reading.refs : []) {
    if (r.kind !== 'ref' || typeof r.name !== 'string') continue;
    let p = r.name.trim().replace(/\\/g, '/');
    const cut = p.indexOf('::');
    if (cut > 0) p = p.slice(0, cut);
    if (!p.includes('/') && !/\.[A-Za-z0-9]{1,8}$/.test(p)) continue;
    p = p.replace(/^(\.\/)+/, '').replace(/^\/+/, '');
    out.add(p);
    const near = joinPath(dirOf(notePath), p);
    if (near) out.add(near);
  }
  return out;
}

// The pieces of code that carry a bare name, in every part (store) of the ask, each behind
// the gate of its part: [{ part, node }].
function bareCandidates(parts, name) {
  const out = [];
  for (const p of parts) {
    for (const n of p.gate.nodes(p.view.byName(name).filter((x) => CODE_KINDS.has(x.kind)))) out.push({ part: p, node: n });
  }
  return out;
}

// Which of the candidates a bare name of one note is tied to: { ties, shared }. cands: the
// pieces of the name without those of the note's own file. named: filesNamedBy the note.
export function bareTies(cands, named) {
  if (cands.length <= 1) return { ties: cands, shared: 0 };
  const picked = cands.filter((c) => named.has(c.node.path));
  return picked.length ? { ties: picked, shared: 0 } : { ties: [], shared: cands.length };
}

// What one code name of a note is tied to, by the rule of the header: { ties: [{ part,
// node }], shared } (shared: how many readable pieces share a bare name that ties to none).
// parts: the stores of the ask, each { view, gate }; home: the part of the note; notePath
// and reading: the note; named: filesNamedBy(reading, notePath), worked out once per note.
export function noteTies(parts, home, notePath, name, named) {
  const own = (p, n) => p.view === home.view && n.path === notePath;
  if (isBareName(home.view, name)) {
    const cands = bareCandidates(parts, name).filter((c) => !own(c.part, c.node));
    return bareTies(cands, named);
  }
  const ties = [];
  for (const p of parts) for (const n of p.gate.nodes(codeTargets(p.view, name, p.gate))) if (!own(p, n)) ties.push({ part: p, node: n });
  return { ties, shared: 0 };
}

// The notes of one store that name a piece. target: { name, qual, path, kind } (a node, or
// a piece that is gone). sameStore: the piece stands in this store (its own file is no
// note about it). [{ node, line, text, name }], in the order of the paths.
// gate: the gate of the store. With it the notes are walked behind the read check
// (walkReadable): at most NAMING_FILES_MAX READABLE notes per name, and only readable
// notes are handed back. Without it the list is UNFILTERED and the caller filters.
// tell: an object; tell.stopped is set to true when notes were left that were not looked at.
// scope: { parts, home }: the stores of the ask (each { view, gate }) and the part the piece
// stands in. A note that writes the bare name of the piece names it only by the rule of the
// header; the other pieces of that name are counted in these stores. Without a scope only
// this store is counted.
export function namingNotes(view, target, sameStore, gate = null, tell = null, scope = null) {
  const parts = scope && Array.isArray(scope.parts) && scope.parts.length ? scope.parts : [{ view, gate: gate || openGate }];
  const home = scope && scope.home ? scope.home : sameStore ? parts.find((p) => p.view === view) || null : null;
  // The pieces that carry the bare name of the target, the target among them (also when it
  // is gone: a removed piece still counts as one of its name).
  let bare = null;
  const isTarget = (c) => c.node.path === target.path && c.node.qual === target.qual && (!home || c.part.view === home.view);
  if (target.kind !== 'file' && isBareName(view, target.name)) {
    bare = bareCandidates(parts, target.name);
    if (!bare.some(isTarget)) bare.push({ part: home, node: { path: target.path, qual: target.qual }, gone: true });
  }
  const keys = [];
  if (target.kind === 'file') keys.push(target.path);
  else {
    keys.push(target.name);
    if (target.qual && target.qual !== target.name) keys.push(target.qual.replace(/#\d+$/, ''));
    keys.push(`${target.path}::${target.qual}`);
  }
  const out = [];
  const seen = new Set();
  for (const key of new Set(keys)) {
    if (!key) continue;
    // Only notes are candidates (a code file that holds the name takes no place of a note).
    const walk = walkReadable(view, gate, view.refPaths(key).filter((path) => isNotePath(path) && !(sameStore && path === target.path)), NAMING_FILES_MAX);
    if (walk.stopped && tell) tell.stopped = true;
    for (const path of walk.paths) {
      const reading = view.reading(path);
      if (!reading || reading.state !== 'read') continue;
      // The bare name: is this note's mention tied to the target, or shared by several?
      if (bare && key === target.name) {
        const cands = bare.filter((c) => !(c.part && c.part.view === view && c.node.path === path));
        if (!bareTies(cands, filesNamedBy(reading, path)).ties.some(isTarget)) continue;
      }
      for (const r of reading.refs) {
        if (r.kind !== 'ref' || r.name !== key || formOf(r) !== 'code') continue;
        const id = view.idAt(path, r.from) || view.idAt(path, '');
        const node = id ? view.node(id) : null;
        if (!node || seen.has(node.id)) continue;
        seen.add(node.id);
        out.push({ node, line: r.line, text: r.text, name: key });
      }
    }
  }
  return out.sort((a, b) => (a.node.path < b.node.path ? -1 : a.node.path > b.node.path ? 1 : 0) || a.line - b.line);
}

// ── the stores of the company, each behind its own read check ────────────────

// The one read check of one store as a gate (graph/alerts.mjs says what a gate is), with a
// memory for the length of one ask: a node is judged and logged once. A node that stands
// for a hidden content is dropped before the check is asked (as the gate of graph/brain.mjs
// does): a hidden note is not there for the notebook, so a link to it answers "missing".
function gateWith(filter) {
  const yes = new Set();
  const no = new Set();
  const paths = new Map();
  return Object.freeze({
    nodes(list) {
      const fresh = [];
      const asked = new Set();
      for (const n of list) {
        if (yes.has(n.id) || no.has(n.id) || asked.has(n.id)) continue;
        asked.add(n.id);
        if (n.state === 'hidden') no.add(n.id);
        else fresh.push(n);
      }
      if (fresh.length) {
        const ok = new Set(filter(fresh.map(pointOf)).map((p) => p.id));
        for (const n of fresh) (ok.has(n.id) ? yes : no).add(n.id);
      }
      const seen = new Set();
      return list.filter((n) => {
        if (!yes.has(n.id) || seen.has(n.id)) return false;
        seen.add(n.id);
        return true;
      });
    },
    path(path) {
      if (!paths.has(path)) paths.set(path, filter([{ kind: 'file', id: path, pathOnly: true }]).length > 0);
      return paths.get(path);
    },
  });
}

const nameOfStore = (store) => {
  const row = memberOf(store);
  return row ? row.name : 'this-store';
};

// The stores an ask reads: [{ store, name, kind, view, gate }] and close(). A store the
// asker's key is not registered in, and a store that has no such line, is not among them
// and nothing is said about it. opts.given: { store, view, gate } for the store of the ask
// when its view and gate are open already (the hook of the context).
function openParts(ctx, args, opts = {}) {
  const line = lineOf(args);
  let rows;
  if (args.store !== undefined && args.store !== null && args.store !== '') {
    if (typeof args.store !== 'string' || args.store.length > 200) fail('USAGE', 'a store is named by its name on the list of stores, or by its id');
    const row = isId(args.store, 'record') ? memberById(ctx.store, args.store) : memberByName(ctx.store, args.store);
    if (!row) fail('UNKNOWN', `no store "${args.store.slice(0, 60)}" of this company is open here. See the list (orchard store list) and give the folder of the store with --with FOLDER`);
    rows = [row];
  } else rows = searchable(ctx.store);
  // own: true (the graph tools of an AI actor, front/tools.mjs): only the store of the ask.
  if (args.own === true) rows = rows.filter((r) => r.store === ctx.store);
  const parts = [];
  const readers = [];
  for (const r of rows) {
    if (opts.given && r.store === opts.given.store) {
      parts.push({ store: r.store, name: r.name, kind: r.kind, view: opts.given.view, gate: opts.given.gate });
      continue;
    }
    let filter;
    let may;
    if (r.store === ctx.store) {
      filter = ctx.filter;
      may = ctx.may;
    } else {
      const key = registerOf(r.store).get(ctx.who.id);
      if (!key || key.revoked) continue;
      let reader;
      try {
        reader = openReader(r.store, key, ctx.now);
      } catch {
        continue;
      }
      readers.push(reader);
      filter = reader.filter;
      may = reader.may;
    }
    let view;
    try {
      // The line is judged before its graph is opened: a line the asker may not read is a
      // line this store does not have (graph/graph.mjs lineFor).
      view = graphOf(r.store, lineFor(may, line));
    } catch {
      continue;
    }
    parts.push({ store: r.store, name: r.name, kind: r.kind, view, gate: gateWith(filter) });
  }
  return {
    parts,
    // The rows of the access log of the other stores are written before the answer leaves.
    close() {
      let first = null;
      for (const reader of readers) {
        try {
          reader.close();
        } catch (err) {
          first = first || err;
        }
      }
      if (first) throw first;
    },
  };
}

// Runs one ask over the stores of the company and closes their readers, also after a refusal.
function across(ctx, args, run) {
  const co = openParts(ctx, args);
  let out;
  try {
    out = run(co.parts);
  } finally {
    co.close();
  }
  return out;
}

const rowOf = (part, node) => ({ store: part.name, id: node.id, place: placeOf(node), path: node.path, kind: node.kind, name: node.name, line: node.line });

// One note, file or piece, as a person names it: a node id, a place (PATH::NAME), a path,
// the name or another name of a note, or the name of a piece of code. Exactly one thing the
// asker may read must carry it; what the asker may not read is not there.
function findTarget(parts, text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 4096) fail('USAGE', 'name the note or the file: its path, its name, one of its other names, or the id of its node (n_…)');
  const t = text.trim().replace(/\\/g, '/');
  const found = [];
  for (const part of parts) {
    const nodes = [];
    if (isId(t, 'node')) nodes.push(part.view.node(t));
    else {
      const cut = t.indexOf('::');
      let id = null;
      if (cut > 0) id = part.view.idAt(t.slice(0, cut), t.slice(cut + 2));
      else id = part.view.idAt(t, '') || part.view.idAt(`${t}.md`, '');
      if (id) nodes.push(part.view.node(id));
      else if (cut < 0) {
        const book = bookOf(part);
        const key = t.toLowerCase();
        for (const path of [...(book.stems.get(key) || []), ...(book.aliases.get(key) || [])]) {
          const fileId = part.view.idAt(path, '');
          if (fileId) nodes.push(part.view.node(fileId));
        }
        for (const n of part.view.byName(t)) if (CODE_KINDS.has(n.kind)) nodes.push(n);
      }
    }
    for (const n of part.gate.nodes(nodes.filter(Boolean))) found.push({ part, node: n });
  }
  if (!found.length) fail('UNKNOWN', `there is no note, file or piece "${t.slice(0, 120)}" that you may read in the stores that are open here`);
  if (found.length > 1) fail('USAGE', `${found.length} things carry the name "${t.slice(0, 80)}"; name one by its path, and its store with --in: ${found.slice(0, 8).map((f) => `${f.part.name}: ${placeOf(f.node)}`).join(', ')}${found.length > 8 ? ', …' : ''}`);
  return found[0];
}

// The refs of a note that stand in a node: all of them for the file, those of the section
// for a heading.
function refsIn(reading, node) {
  if (node.kind === 'file') return reading.refs;
  return reading.refs.filter((r) => r.from === node.qual || r.from.startsWith(`${node.qual}/`));
}

// ── notes.links ──────────────────────────────────────────────────────────────

// The parts of an ask narrowed to the folders of args.under and args.notUnder (graph/ask.mjs
// folderKeep): the gate of each part is the read check first, then the folder. The note
// that is asked about is found with the parts as they are (it is named on purpose).
function narrowParts(parts, args) {
  const keep = folderKeep(foldersOf(args.under, 'under'), foldersOf(args.notUnder, 'not-under'));
  return keep ? parts.map((p) => ({ ...p, gate: narrowed(p.gate, keep), wide: p })) : parts;
}
const narrowOf = (narrow, part) => narrow.find((p) => p === part || p.wide === part) || part;

defineAsk('notes.links', {
  run(ctx, args) {
    return across(ctx, args, (wide) => {
      const found = findTarget(wide, args.note);
      const node = found.node;
      const parts = narrowParts(wide, args);
      const part = narrowOf(parts, found.part);
      const reading = part.view.reading(node.path);
      const isNote = Boolean(reading) && reading.state === 'read' && reading.language === 'markdown';
      const book = bookOf(part);
      const links = [];
      const unnamed = [];
      // Bare names that several pieces share and that nothing in the note picks: tied to
      // none of them (the rule of the header). [{ name, line, pieces }]
      const shared = [];
      const named = isNote ? filesNamedBy(reading, node.path) : new Set();
      let leftOut = 0;
      const add = (row) => {
        if (links.length >= LINKS_MAX) leftOut += 1;
        else links.push(row);
      };
      for (const r of isNote ? refsIn(reading, node) : []) {
        const form = formOf(r);
        if (form === 'tag') continue;
        const base = { target: r.name, as: r.as || null, line: r.line, text: r.text };
        if (form === 'web') {
          add({ kind: 'web', ...base, to: null });
          continue;
        }
        if (form === 'code') {
          let tied = 0;
          const got = noteTies(parts, part, node.path, r.name, named);
          for (const t of got.ties.slice(0, NAMES_MAX)) {
            tied += 1;
            add({ kind: 'names', ...base, to: rowOf(t.part, t.node), how: 'inferred', rule: NAMES_RULE });
          }
          if (got.shared) {
            if (shared.length < 50 && !shared.some((s) => s.name === r.name)) shared.push({ name: r.name, line: r.line, pieces: got.shared });
            continue;
          }
          // `config.json::server.port`: a key inside a settings file is no piece. The link
          // ends at the nearest piece (the first-level key that holds it, or the file), and
          // says so.
          const cut = r.name.indexOf('::');
          if (!tied && cut > 0) {
            for (const other of parts) {
              const end = settingsEnd(other.view, r.name.slice(0, cut), r.name.slice(cut + 2), other.gate);
              if (!end) continue;
              const to = end.key || end.file;
              if (other === part && to.path === node.path) continue;
              tied += 1;
              const endsAt = end.key ? 'key' : 'file';
              const why = end.key ? `ends at the key "${end.key.qual}" of ${end.file.path}; a key inside it is not a piece` : `ends at the file ${end.file.path}; the key is not a piece (a settings file gives only its first ${SETTINGS_KEYS_MAX} keys of the first level)`;
              add({ kind: 'names', ...base, to: rowOf(other, to), how: 'inferred', rule: NAMES_RULE, endsAt, why });
            }
          }
          if (!tied && unnamed.length < 50 && !unnamed.includes(r.name)) unnamed.push(r.name);
          continue;
        }
        const res = resolveNote(part.view, book, node.path, r.name);
        const id = res ? part.view.idAt(res.path, res.qual) : null;
        const to = id ? part.view.node(id) : null;
        // A note the asker may not read gets the answer of a note that is not there. A link
        // the note writes to another note ends where it ends: the folder options narrow the
        // names of code and the notes that link here, never turn a link into "missing".
        if (to && found.part.gate.nodes([to]).length) add({ kind: 'note', ...base, to: rowOf(part, to), headingMissing: res.headingMissing });
        else add({ kind: 'missing', ...base, to: null });
      }
      return {
        note: rowOf(part, node),
        isNote,
        tags: isNote ? tagsOf(reading) : [],
        otherNames: isNote ? aliasesOf(reading.keys) : [],
        links,
        // Bare code names that several pieces share; they are tied to none (see the header).
        shared,
        missing: links.filter((l) => l.kind === 'missing').length,
        // Code names of the note that stand for no piece the asker may read.
        unnamed,
        leftOut,
      };
    });
  },
});

// ── notes.backlinks ("what links here") ──────────────────────────────────────

defineAsk('notes.backlinks', {
  run(ctx, args) {
    return across(ctx, args, (wide) => {
      const found = findTarget(wide, args.note);
      const node = found.node;
      const parts = narrowParts(wide, args);
      const part = narrowOf(parts, found.part);
      const linkedBy = [];
      const namedBy = [];
      let leftOut = 0;
      const tell = { stopped: false };
      // Notes of the same store that link to it.
      const book = bookOf(part);
      const hits = [];
      for (const path of book.notes) {
        if (path === node.path && node.kind === 'file') continue;
        const reading = part.view.reading(path);
        if (!reading || reading.state !== 'read') continue;
        for (const r of reading.refs) {
          const form = formOf(r);
          if (form !== 'wiki' && form !== 'link') continue;
          const res = resolveNote(part.view, book, path, r.name);
          if (!res || res.path !== node.path) continue;
          if (node.kind !== 'file' && res.qual !== node.qual) continue;
          const id = part.view.idAt(path, r.from) || part.view.idAt(path, '');
          const from = id ? part.view.node(id) : null;
          if (from && from.id !== node.id) hits.push({ from, r });
        }
      }
      const mine = new Set(part.gate.nodes(hits.map((h) => h.from)).map((n) => n.id));
      for (const h of hits) {
        if (!mine.has(h.from.id)) continue;
        if (linkedBy.length >= LINKS_MAX) leftOut += 1;
        else linkedBy.push({ ...rowOf(part, h.from), at: h.r.line, text: h.r.text, as: h.r.as || null });
      }
      // Notes of every store that name it, when it is a piece of code or a file.
      if (CODE_KINDS.has(node.kind) || node.kind === 'file') {
        for (const other of parts) {
          const naming = namingNotes(other.view, node, other === part, other.gate, tell, { parts, home: part });
          const ok = new Set(other.gate.nodes(naming.map((f) => f.node)).map((n) => n.id));
          for (const f of naming) {
            if (!ok.has(f.node.id)) continue;
            if (namedBy.length >= LINKS_MAX) leftOut += 1;
            else namedBy.push({ ...rowOf(other, f.node), at: f.line, text: f.text, kind: 'names', how: 'inferred', rule: NAMES_RULE });
          }
        }
      }
      // stopped: more notes hold the name than one ask looks at; there may be more.
      return { note: rowOf(part, node), linkedBy, namedBy, leftOut, notScanned: book.leftOut, stopped: tell.stopped };
    });
  },
});

// ── notes.tags ───────────────────────────────────────────────────────────────

// The files of one store that carry a tag: [{ note, file | null }] as nodes, UNFILTERED.
// A companion note stands for the file beside it.
function taggedIn(part, tag) {
  const out = [];
  for (const path of bookOf(part).tags.get(tag) || []) {
    const id = part.view.idAt(path, '');
    const note = id ? part.view.node(id) : null;
    if (!note) continue;
    const beside = targetOf(path);
    const fileId = beside ? part.view.idAt(beside, '') : null;
    out.push({ note, file: fileId ? part.view.node(fileId) : null });
  }
  return out;
}

// The tags and the description of one file: its own (a note) and those of its companion
// note, when the asker may read it.
function tagsOfFile(part, path) {
  const tags = new Set();
  let description = null;
  let companion = null;
  const reading = part.view.reading(path);
  if (reading && reading.state === 'read' && reading.language === 'markdown') {
    for (const t of tagsOf(reading)) tags.add(t);
    description = descriptionOf(reading);
  }
  const id = part.view.idAt(companionOf(path), '');
  const node = id ? part.view.node(id) : null;
  if (node && part.gate.nodes([node]).length) {
    const beside = part.view.reading(node.path);
    if (beside && beside.state === 'read') {
      for (const t of tagsOf(beside)) tags.add(t);
      description = descriptionOf(beside) || description;
      companion = node;
    }
  }
  return { tags: [...tags].sort(), description, companion };
}

defineAsk('notes.tags', {
  run(ctx, args) {
    return across(ctx, args, (parts) => {
      if (args.file !== undefined && args.file !== null) {
        const { part, node } = findTarget(parts, args.file);
        const got = tagsOfFile(part, node.path);
        return { file: rowOf(part, node), tags: got.tags, description: got.description, companion: got.companion ? rowOf(part, got.companion) : null };
      }
      if (args.tag !== undefined && args.tag !== null) {
        if (typeof args.tag !== 'string' || !tagForm(args.tag) || args.tag.length > 100) fail('USAGE', 'a tag is a word, such as brand or area/launch');
        const tag = tagForm(args.tag);
        const rows = [];
        let leftOut = 0;
        for (const part of parts) {
          const found = taggedIn(part, tag);
          const ok = new Set(part.gate.nodes(found.flatMap((f) => (f.file ? [f.note, f.file] : [f.note]))).map((n) => n.id));
          for (const f of found) {
            // The tag is known through the note: a note the asker may not read says nothing.
            if (!ok.has(f.note.id)) continue;
            if (rows.length >= LINKS_MAX) {
              leftOut += 1;
              continue;
            }
            const file = f.file && ok.has(f.file.id) ? f.file : null;
            const shown = file || f.note;
            rows.push({ ...rowOf(part, shown), through: file ? f.note.path : null, description: descriptionOf(part.view.reading(f.note.path)) });
          }
        }
        return { tag, rows, leftOut };
      }
      // Every tag, with the number of notes the asker may read that carry it.
      const counts = new Map();
      let notScanned = 0;
      for (const part of parts) {
        const book = bookOf(part);
        notScanned += book.leftOut;
        const nodes = new Map();
        for (const paths of book.tags.values()) {
          for (const path of paths) {
            if (nodes.has(path)) continue;
            const id = part.view.idAt(path, '');
            const node = id ? part.view.node(id) : null;
            if (node) nodes.set(path, node);
          }
        }
        const ok = new Set(part.gate.nodes([...nodes.values()]).map((n) => n.path));
        for (const [tag, paths] of book.tags) {
          const n = paths.filter((p) => ok.has(p)).length;
          if (!n) continue;
          const have = counts.get(tag) || { tag, files: 0, stores: [] };
          have.files += n;
          have.stores.push(part.name);
          counts.set(tag, have);
        }
      }
      const tags = [...counts.values()].sort((a, b) => b.files - a.files || (a.tag < b.tag ? -1 : 1));
      return { tags: tags.slice(0, LINKS_MAX), leftOut: Math.max(0, tags.length - LINKS_MAX), notScanned };
    });
  },
});

// ── notes.search ─────────────────────────────────────────────────────────────

// What one store finds: { found: Map node id -> { node, rank, why, line, text, through },
// stopped: more files hold a word than one ask looks at }. The caller passes every node
// through the gate before it ranks; the long list of the files of a word is walked behind
// the gate here already.
// Every row also says HOW it was found, for the order of the answer (notes.search):
//   exact     its name, another name or a heading IS the asked words
//   all       its name or a heading holds every asked word
//   tag       it carries an asked tag
//   mentions  the asked words it holds as a code name or as a word of an office file
//   hit       its running text holds every asked word (graph/words.mjs)
function searchPart(part, words, tags, phrase) {
  const book = bookOf(part);
  const found = new Map();
  let stopped = false;
  const add = (node, rank, why, more = {}) => {
    if (!node) return;
    let have = found.get(node.id);
    if (!have) {
      have = { node, rank, why: [why], line: more.line || null, text: more.text || '', through: more.through || null, hit: more.hit || null, exact: false, all: false, tag: false, mentions: new Set() };
      found.set(node.id, have);
    } else {
      have.rank += rank;
      if (!have.hit && more.hit) have.hit = more.hit;
      if (!have.why.includes(why)) have.why.push(why);
      if (!have.text && more.text) {
        have.text = more.text;
        have.line = more.line || null;
      }
      if (!have.through && more.through) have.through = more.through;
    }
    if (more.how === 'exact') have.exact = true;
    else if (more.how === 'part' && why === 'name') have.named = true; // the note's own name is one asked word, whole
    else if (more.how === 'all') have.all = true;
    else if (more.how === 'tag') have.tag = true;
    else if (more.how === 'mention') have.mentions.add(more.word);
  };
  const fileNode = (path) => {
    const id = part.view.idAt(path, '');
    return id ? part.view.node(id) : null;
  };
  for (const tag of tags) {
    for (const f of taggedIn(part, tag)) {
      if (f.file) add(f.file, 100, `#${tag}`, { through: f.note.path, how: 'tag' });
      else add(f.note, 100, `#${tag}`, { how: 'tag' });
    }
  }
  // how: 'exact' for the whole question; a name that is only ONE of several asked words
  // carries some of them only (it stands with the names that hold some of the words).
  const named = (text, rank, how) => {
    const key = text.toLowerCase();
    for (const path of book.stems.get(key) || []) add(fileNode(path), rank, 'name', { how });
    for (const path of book.aliases.get(key) || []) add(fileNode(path), rank - 10, 'other name', { how });
    for (const n of part.view.byName(text)) if (n.kind === 'heading' && (n.language === 'markdown' || isWordLanguage(n.language))) add(n, rank - 20, 'heading', { how });
  };
  if (phrase) named(phrase, 100, 'exact');
  // A note's file name writes the blanks between its words as "-" or "_": the note
  // "release-notes.md" IS the words "release notes".
  if (phrase && /\s/.test(phrase)) for (const joint of ['-', '_']) named(phrase.trim().split(/\s+/).join(joint), 100, 'exact');
  for (const w of words) {
    if (w !== phrase.toLowerCase()) named(w, 60, words.length > 1 ? 'part' : 'exact');
    // The files that hold the word: walked behind the read check, never cut before it
    // (walkReadable): at most SEARCH_FILES readable notes and office files per word.
    const walk = walkReadable(part.view, part.gate, part.view.refPaths(w).filter((path) => isWordLanguage(languageOf(path)) || languageOf(path) === 'markdown'), SEARCH_FILES);
    if (walk.stopped) stopped = true;
    for (const path of walk.paths) {
      const language = languageOf(path);
      const reading = part.view.reading(path);
      if (!reading || reading.state !== 'read') continue;
      for (const r of reading.refs) {
        if (r.kind !== 'ref' || r.name.toLowerCase() !== w) continue;
        const id = part.view.idAt(path, r.from) || part.view.idAt(path, '');
        const node = id ? part.view.node(id) : null;
        if (isWordLanguage(language)) add(node, 60, 'word', { line: r.line, text: r.text, how: 'mention', word: w });
        else if (formOf(r) !== 'tag') add(node, 40, 'names', { line: r.line, text: r.text, how: 'mention', word: w });
      }
    }
  }
  // A note or a heading that carries an asked word INSIDE its name: the heading
  // "6e. Payments are signed" for "payments", the note "RELEASE-NOTES.md" for "notes".
  // Behind the read check (nodesByWords). What was found by its whole name above is not
  // counted a second time.
  const whole = new Set(['name', 'other name', 'heading']);
  const noteThing = (n) => (n.kind === 'heading' || n.kind === 'file') && (languageOf(n.path) === 'markdown' || isWordLanguage(languageOf(n.path)));
  const by = nodesByWords(part.view, part.gate, words, noteThing);
  if (by.stopped) stopped = true;
  for (const hit of by.hits.values()) {
    const have = found.get(hit.node.id);
    if (have && have.why.some((w) => whole.has(w))) continue;
    const why = hit.node.kind === 'file' ? 'word of the name' : 'word of the heading';
    // A name that carries only SOME of the words of a question of several words is a weak
    // match: at most PART_RANK_MAX, so that it stands under a note whose text holds
    // them all (10 to 25). Before it had 40 or 50 for each word, and a question of several
    // words was answered with every heading that shares one small word with it.
    if (hit.words.length < words.length) add(hit.node, 1 + Math.floor(((PART_RANK_MAX - 1) * hit.words.length) / words.length), why);
    else for (let i = 0; i < hit.words.length; i += 1) add(hit.node, hit.node.kind === 'file' ? 50 : 40, why, { how: 'all' });
  }
  // THE RUNNING TEXT OF A NOTE (graph/words.mjs): the notes whose text holds every
  // asked word, behind the read check, with the rank of the text (10 to 25: under every
  // match by a name, a heading or a tag). Where the words stand is worked out by the ask
  // for the rows it hands back.
  const asked = askedWords(phrase);
  const text = textSearch(part.view, part.gate, asked, (n) => isNotePath(n.path));
  if (text.stopped) stopped = true;
  for (const hit of text.hits) add(hit.node, hit.rank, 'text', { hit });
  return { found, stopped, asked, words: text.state };
}

// THE NOTES THAT LINK TO A NOTE, of one store: Map path of a note -> [paths of the other
// notes that link to it ([[note]] or [text](path), to the note or to a heading in it)].
// UNFILTERED: whoever counts them passes the linking notes through the gate first. Worked
// out once per head of the line, with the notebook.
function linkersOf(part) {
  const book = bookOf(part);
  if (book.linkers) return book.linkers;
  const linkers = new Map();
  for (const path of book.notes) {
    const reading = part.view.reading(path);
    if (!reading || reading.state !== 'read') continue;
    for (const r of reading.refs) {
      if (r.kind !== 'ref') continue;
      const form = formOf(r);
      if (form !== 'wiki' && form !== 'link') continue;
      const res = resolveNote(part.view, book, path, r.name);
      if (!res || res.path === path) continue;
      push(linkers, res.path, path);
    }
  }
  book.linkers = linkers;
  return linkers;
}

// THE ORDER OF THE ANSWER of notes.search, in this fixed order of weight:
//   1. a name, another name or a heading that IS the asked words
//   2. a name or a heading that holds every asked word (also a file found by a tag only)
//   3. a note whose own name is one of the asked words, whole (a note named "pelican" for
//      the question "pelican heron": in a notebook the name of a note is what it is about)
//   4. a match in the text of a note that other notes link to: more linking notes first
//   5. the other matches in the text: the closer together the asked words stand, the higher
//   6. a heading that holds only some of the words, a note that names only some of them
//   and then the store, the path and the line, so the same question on the same store gives
//   the same order every time. Only what the asker may read is counted as a linking note.
//   -> { tier (1 to 6), by (inside the tier: higher first), links }
function orderOf(f, words, part) {
  if (f.exact) return { tier: 1, by: f.rank, links: 0 };
  if (f.all || (f.tag && !words.length)) return { tier: 2, by: f.rank, links: 0 };
  if (f.named) return { tier: 3, by: f.rank, links: 0 };
  const inText = Boolean(f.hit) || (words.length > 0 && words.every((w) => f.mentions.has(w)));
  if (!inText) return { tier: 6, by: f.rank, links: 0 };
  const close = f.hit ? f.hit.rank : 0;
  const from = f.node.kind === 'file' && isNotePath(f.node.path) ? linkersOf(part).get(f.node.path) || [] : [];
  let links = 0;
  if (from.length) {
    const nodes = [];
    for (const p of from) {
      const id = part.view.idAt(p, '');
      const n = id ? part.view.node(id) : null;
      if (n) nodes.push(n);
    }
    links = part.gate.nodes(nodes).length;
  }
  return links ? { tier: 4, by: links * 1000 + close, links } : { tier: 5, by: close, links: 0 };
}

// The state of the index of words over several stores: the weakest one counts.
export function weakest(states) {
  return states.includes('none') ? 'none' : states.includes('partial') ? 'partial' : states.length ? 'ready' : null;
}

defineAsk('notes.search', {
  run(ctx, args) {
    const q = typeof args.q === 'string' ? args.q.trim().slice(0, 400) : '';
    const tokens = q.split(/\s+/).filter(Boolean).slice(0, 12);
    const tags = [...new Set([...tokens.filter((t) => t.startsWith('#') && t.length > 1), ...(Array.isArray(args.tags) ? args.tags.filter((t) => typeof t === 'string' && t.length <= 100) : [])].map(tagForm).filter(Boolean))].slice(0, 12);
    const plain = tokens.filter((t) => !t.startsWith('#'));
    const words = [...new Set(plain.map((t) => t.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter((t) => t.length >= 2))];
    if (!words.length && !tags.length) fail('USAGE', 'a search names what is looked for: words, or a tag (#brand)');
    const limit = whole(args.limit, SEARCH_LIMIT, 500);
    return across(ctx, args, (wide) => {
      // --under and --not-under: the gate of every store narrowed, after its read check.
      const parts = narrowParts(wide, args);
      const rows = [];
      const places = new Map(); // a row -> { part, hit, asked }: where its words stand, filled for the rows handed back
      const states = [];
      let stopped = false;
      for (const part of parts) {
        const got = searchPart(part, words, tags, plain.join(' '));
        const found = got.found;
        if (got.stopped) stopped = true;
        if (plain.length) states.push({ store: part.name, words: got.words });
        // The one read check of this store, before anything is ranked or counted. What is
        // known only through a companion note needs the note as well.
        const through = [];
        for (const f of found.values()) {
          if (!f.through) continue;
          const id = part.view.idAt(f.through, '');
          const n = id ? part.view.node(id) : null;
          if (n) through.push(n);
        }
        const ok = new Set(part.gate.nodes([...[...found.values()].map((f) => f.node), ...through]).map((n) => n.id));
        for (const f of found.values()) {
          if (!ok.has(f.node.id)) continue;
          if (f.through && !ok.has(part.view.idAt(f.through, ''))) continue;
          // With tags asked for, only what carries every one of them.
          if (tags.length) {
            const carried = tagsOfFile(part, f.node.path).tags;
            if (!tags.every((t) => carried.includes(t))) continue;
          }
          // tier and linkedBy: where the row stands in the order of the answer (orderOf), and
          // how many notes the asker may read link to it.
          const order = orderOf(f, words, part);
          const row = { ...rowOf(part, f.node), rank: f.rank, tier: order.tier, linkedBy: order.links, why: f.why, at: f.line, text: f.text, through: f.through, within: null };
          if (f.hit && !f.text) places.set(row, { part, hit: f.hit, asked: got.asked });
          rows.push({ row, by: order.by });
        }
      }
      rows.sort((a, b) => a.row.tier - b.row.tier || b.by - a.by || (a.row.store < b.row.store ? -1 : a.row.store > b.row.store ? 1 : 0) || (a.row.path < b.row.path ? -1 : a.row.path > b.row.path ? 1 : 0) || a.row.line - b.row.line);
      rows.splice(0, rows.length, ...rows.map((r) => r.row));
      const cut = rows.slice(0, limit);
      for (const row of cut) {
        const p = places.get(row);
        const place = p ? placeOfHit(p.part.view, p.part.gate, p.hit, p.asked) : null;
        if (place) Object.assign(row, place);
      }
      // index: the state of the index of words ('none': a store has none, so the text of its
      // notes was not searched; the answer says so and guesses nothing). noIndex: which stores.
      // leftOutText: how many of the rows the limit cut were found by their text.
      return { q, words, tags, rows: cut, leftOut: Math.max(0, rows.length - limit), leftOutText: rows.slice(limit).filter((r) => r.why.includes('text')).length, stopped, index: weakest(states.map((s) => s.words)), noIndex: states.filter((s) => s.words === 'none').map((s) => s.store) };
    });
  },
});

// ── notes.words (what was read out of an office file) ────────────────────────

defineAsk('notes.words', {
  run(ctx, args) {
    return across(ctx, args, (parts) => {
      const { part, node } = findTarget(parts, args.file);
      const reading = part.view.reading(node.path);
      if (!reading || !['office', 'media'].includes(languageOf(node.path))) fail('USAGE', `"${node.path.slice(0, 120)}" is not an office file (.pptx, .docx, .xlsx) or a picture, film, sound or subtitle file whose text is read (.png, .jpg, .mp4, .mp3, .wav, .flac, .ogg, .vtt, .srt, …); the words of a text file are the file itself`);
      const problems = reading.problems.map((p) => p.what);
      const refused = problems.find((p) => p.startsWith('refused: ')) || null;
      const maskedLine = problems.find((p) => p.startsWith('masked: ')) || null;
      const nodes = part.gate.nodes(part.view.inFile(node.path));
      const ok = new Set(nodes.map((n) => n.qual));
      const sections = [];
      for (const p of reading.pieces) {
        if (p.kind !== 'heading' || !ok.has(p.qual)) continue;
        const lines = new Map();
        for (const r of reading.refs) if (r.from === p.qual && !lines.has(r.line)) lines.set(r.line, r.text);
        sections.push({ title: p.name, line: p.line, lines: [...lines.entries()].sort((a, b) => a[0] - b[0]).map(([, text]) => text.trim()) });
      }
      return {
        file: rowOf(part, node),
        state: reading.state,
        refused: refused ? refused.slice('refused: '.length) : null,
        masked: maskedLine ? Number.parseInt(maskedLine.slice('masked: '.length), 10) || 0 : 0,
        sections,
        problems: problems.filter((p) => p !== refused && p !== maskedLine),
      };
    });
  },
});

// ── notes that name a changed contract ───────────────────────────────────────

const WHAT = { contract: 'changed', removed: 'removed', renamed: 'renamed' };

// The last changes of the line of one store that are young enough for a notice.
function recentChanges(store, view, now) {
  const out = [];
  let cur = view.head;
  for (let n = 0; cur && n < NOTICE_CHANGES; n += 1) {
    const c = store.change(cur);
    if (!c || now >= c.time + TO_KNOW_DAYS * DAY_MS) break;
    out.push(c);
    cur = c.parents[0] || null;
  }
  return out;
}

// When a note (a node of a notes part) was last given another body, or 0.
function lastChanged(part, node) {
  const versions = part.view.versions(node.id);
  const last = versions[versions.length - 1];
  const c = last ? part.store.change(last.change) : null;
  return c ? c.time : 0;
}

// Every note of `notes` (parts) that names a piece whose contract a recent change of one of
// `sources` (parts) touched, and that was not changed since. The gates of the parts decide
// what is seen: with the open gate everything (for the notices, which judge each builder
// afterwards). [{ source, notes, note, hit, item, change }]
function staleNotes(sources, notes, now) {
  const out = [];
  const seen = new Set();
  for (const source of sources) {
    for (const c of recentChanges(source.store, source.view, now)) {
      let effects;
      try {
        effects = changeEffects(source.store, source.view, c.id);
      } catch {
        continue;
      }
      for (const item of effects.touched) {
        if (item.what === 'internal' || !CODE_KINDS.has(item.kind)) continue;
        // Every place the item names is judged, also the path the piece stood at before
        // (graph/alerts.mjs seenItem).
        const seenAt = seenItem(source.view, source.gate, item);
        if (!seenAt) continue;
        const node = seenAt.node;
        for (const part of notes) {
          const found = namingNotes(part.view, { name: item.name, qual: item.qual, path: item.path, kind: item.kind }, part.store === source.store, part.gate, null, { parts: sources, home: source });
          const ok = new Set(part.gate.nodes(found.map((f) => f.node)).map((n) => n.id));
          for (const hit of found) {
            if (!ok.has(hit.node.id)) continue;
            // A note that was changed after the change is taken as brought up to date.
            if (lastChanged(part, hit.node) >= c.time) continue;
            const key = `${part.store.id}\n${hit.node.id}\n${c.id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ source, part, hit, item, node, change: c });
          }
        }
      }
    }
  }
  return out;
}

defineAsk('notes.stale', {
  run(ctx, args) {
    const limit = whole(args.limit, STALE_MAX, 500);
    return across(ctx, args, (parts) => {
      // The pieces of every store that is open; the notes of the store that was named, or
      // of all of them.
      const found = staleNotes(parts, parts, ctx.now);
      const rows = found.map((f) => ({
        ...rowOf(f.part, f.hit.node),
        at: f.hit.line,
        text: f.hit.text,
        names: f.hit.name,
        what: WHAT[f.item.what] || f.item.what,
        piece: { store: f.source.name, place: f.item.qual ? `${f.item.path}::${f.item.qual}` : f.item.path, kind: f.item.kind },
        before: f.item.before,
        after: f.item.after,
        change: f.change.id,
        when: f.change.time,
      }));
      rows.sort((a, b) => b.when - a.when || (a.store < b.store ? -1 : a.store > b.store ? 1 : 0) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) || a.at - b.at);
      return { rows: rows.slice(0, limit), leftOut: Math.max(0, rows.length - limit), changes: NOTICE_CHANGES, days: TO_KNOW_DAYS };
    });
  },
});

// ── the notice for the writer of a note ──────────────────────────────────────

const remembered = new WeakMap(); // the store of the notes -> { key, rows }

// The stale notes of the stores of one company that are open (the store whose board is
// read, and the stores beside it: a builder's board is read in the home store, and a team's
// notes stand in another store), set against the recent changes of every one of them.
// Unfiltered; worked out once per set of heads.
function staleOf(store, now) {
  const sources = [];
  const heads = [];
  for (const r of searchable(store)) {
    const ref = readRef(r.store, NOTICE_LINE);
    if (!ref || !ref.target) continue;
    heads.push(`${r.store.id}:${ref.target}`);
    sources.push(r);
  }
  const key = heads.join('\n');
  const memo = remembered.get(store);
  if (memo && memo.key === key) return memo.rows;
  const parts = [];
  for (const r of sources) {
    try {
      parts.push({ store: r.store, name: r.name, kind: r.kind, view: graphOf(r.store, NOTICE_LINE), gate: openGate });
    } catch {
      // a store whose graph cannot be read here gives no notice
    }
  }
  const rows = [];
  for (const f of staleNotes(parts, parts, now)) {
    // The writers of the note: who wrote one of its last versions, as the store of the
    // note knows them.
    const register = registerOf(f.part.store);
    const writers = new Set();
    for (const v of f.part.view.versions(f.hit.node.id).slice(-VERSIONS_LOOKED)) {
      const c = f.part.store.change(v.change);
      const person = c ? register.personOf(c.author) : null;
      if (person) writers.add(person);
    }
    rows.push({
      note: f.hit.node,
      notesIn: f.part.store,
      writers,
      from: f.source.store,
      point: f.node ? pointOf(f.node) : { kind: 'file', id: f.item.path, pathOnly: true },
      change: f.change.id,
      when: f.change.time,
      author: registerOf(f.source.store).personOf(f.change.author),
    });
  }
  remembered.set(store, { key, rows });
  return rows;
}

registerNoticeSource('notes-stale', (store, person, now) => {
  let rows;
  try {
    rows = staleOf(store, now);
  } catch {
    // No graph can be read here: no notice, and the board is shown without it.
    return [];
  }
  const out = [];
  for (const row of rows) {
    if (!row.writers.has(person)) continue;
    // The maker of the change knows already (when the note stands in the store of the change).
    if (row.from === row.notesIn && row.author === person) continue;
    if (!couldRead(row.notesIn, person, pointOf(row.note), now)) continue;
    // The changed piece, where it is: a writer who may not read it is told nothing.
    if (!couldRead(row.from, person, row.point, now)) continue;
    out.push({ kind: 'to-know', what: 'note-names-changed', name: `${row.note.id}@${row.change}`, date: row.when, ask: row.from === store && row.author ? [row.author] : [] });
  }
  return out;
});

// ── the notes in the context of a function (the hook of graph/context.mjs) ───

const HEAD = '== notes that name these pieces ==\n';

setContextNotes(({ store, view, gate, nodes, room, ask }) => {
  const asked = (Array.isArray(nodes) ? nodes : []).filter((n) => CODE_KINDS.has(n.kind) || n.kind === 'file');
  if (!asked.length || !Number.isSafeInteger(room) || room <= HEAD.length) return null;
  const own = { store, name: nameOfStore(store), kind: null, view, gate };
  // With the ctx of the ask: the other stores of the company, each behind its own check.
  const co = ask && ask.store === store ? openParts(ask, { line: view.line }, { given: own }) : null;
  const parts = co ? co.parts : [own];
  if (co && !parts.some((p) => p.store === store)) parts.unshift(own);
  try {
    const rows = [];
    const seen = new Set();
    for (const part of parts) {
      const found = [];
      for (const of of asked) for (const hit of namingNotes(part.view, of, part.store === store, part.gate, null, { parts, home: parts.find((p) => p.store === store) || own })) found.push({ of, hit });
      const ok = new Set(part.gate.nodes(found.map((f) => f.hit.node)).map((n) => n.id));
      for (const f of found) {
        const key = `${part.store.id}\n${f.hit.node.id}\n${f.of.id}`;
        if (!ok.has(f.hit.node.id) || seen.has(key)) continue;
        seen.add(key);
        rows.push({ part, ...f });
      }
    }
    if (!rows.length) return null;
    rows.sort((a, b) => (a.part.name < b.part.name ? -1 : a.part.name > b.part.name ? 1 : 0) || (a.hit.node.path < b.hit.node.path ? -1 : a.hit.node.path > b.hit.node.path ? 1 : 0) || a.hit.line - b.hit.line);
    const lines = [HEAD];
    let used = Buffer.byteLength(HEAD, 'utf8');
    const notes = [];
    let leftOut = 0;
    for (const r of rows) {
      const text = `${r.part.name}: ${placeOf(r.hit.node)}  [note, line ${r.hit.line}, names ${placeOf(r.of)}]\n    ${String(r.hit.text).trim()}\n`;
      const cost = Buffer.byteLength(text, 'utf8');
      if (used + cost > room) {
        leftOut += 1;
        continue;
      }
      lines.push(text);
      used += cost;
      notes.push({ store: r.part.name, id: r.hit.node.id, place: placeOf(r.hit.node), line: r.hit.line, names: r.of.id });
    }
    return notes.length ? { text: lines.join(''), notes, leftOut } : null;
  } finally {
    if (co) co.close();
  }
});
