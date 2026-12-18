// ASK: what the questions about the graph work out. Search, explain, trace,
// history, the feature view and the ranking of a context. The asks themselves (the signed
// request, the one read check, the access log) are in graph/knowledge.mjs; "what is
// affected" is in graph/alerts.mjs; the text of a context in graph/context.mjs.
//
//   findPiece(view, gate, text)               -> node      one piece, named by a person
//   settingsEnd(view, path, qual, gate)       -> { file, key } | null   where a name of a
//                                             key inside a settings file ends (below)
//   searchNodes(view, gate, opts)             -> { rows, leftOut, stopped }
//   explainNode(view, gate, node)             -> what a piece is and what it hangs on
//   traceFrom(view, gate, node, opts)         -> { nodes, steps, leftOut }
//   historyOf(store, view, node)              -> [{ change, version, time, person }]
//   featureOf(view, gate, node)               -> { layers, steps, leftOut }
//   rankAround(view, gate, nodes, opts?)      -> { ranked, leftOut }   for a context
//   shown(node), placeOf(node)                a node as plain data; "path::qual"
//
// THE FILTER RUNS BEFORE ANYTHING IS RANKED OR COUNTED. Every function here takes a GATE
// (graph/alerts.mjs: { nodes(list) -> the ones the asker may read, path(path) }) and passes
// every node through it the moment it is found, before it is ranked, counted, walked on
// from or handed back. A walk never goes THROUGH a node the asker may not read: what lies
// behind it is not reached that way, so nothing hints at it. Every "left out" number counts
// only what the asker may read. A link is shown only when both of its ends passed the gate.
//
// BOUNDED. Nothing here reads the whole graph: every walk starts at the nodes asked for,
// goes outward link by link, and stops at a depth and at a number of nodes; the answer says
// what was left out.
//
// HOW A CONTEXT IS RANKED (rankAround). The asked nodes have the rank 1000. A node that is
// reached over a link gets
//     rank = the rank of the node before  x  the weight of the kind of link (LINK_WEIGHT)
//            x  the score of the link  x  HOP (85%)  x  INWARD (60%) when the link was
//            walked against its direction (who uses the node, not what the node uses)
// and keeps the best rank of all the ways to it. The best node is taken next (so a node is
// ranked by its best way), until the rank falls under RANK_MIN or CONTEXT_NODES are ranked.
// So the order is by link kind, score and distance: a route two links away over a request
// (weight 100) stands before a helper two links away over imports (weight 50).

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { registerOf } from '../truth/registry.mjs';
import { nameWords } from './graph.mjs';
import { isWordLanguage, languageOf } from './reader/index.mjs';
import { SETTINGS_KEYS_MAX, LANGUAGE as JSON_LANGUAGE } from './reader/json.mjs';
import { LANGUAGE as YAML_LANGUAGE } from './reader/yaml.mjs';
import { LAYERS, hasTags, layerOf, tagsFor } from './tags.mjs';
import { TEXT_RANK, askedWords, bm25Idf, codeSubTokens, glimpseOf, looseTextSearch, placeOfHit, readWordSearch, textSearch } from './words.mjs';

export const SEARCH_LIMIT = 30;
export const TRACE_DEPTH = 4;
export const TRACE_NODES = 100;
export const FEATURE_DEPTH = 8;
export const FEATURE_NODES = 150;
export const CONTEXT_NODES = 200;
export const RANK_START = 1000;
export const RANK_MIN = 40;
export const HOP = 85;
export const INWARD = 60;
export const LINK_WEIGHT = Object.freeze({
  requests: 100,
  handles: 100,
  queries: 100,
  calls: 90,
  extends: 80,
  emits: 70,
  'writes-key': 70,
  refers: 60,
  imports: 50,
  contains: 50,
  'may-use': 50,
  bundles: 50,
  names: 40,
  'runs-before': 30,
});
const WEIGHT_OTHER = 40;
export const UNDER_SCAN = 5000; // files walked by a search that has no word, only a folder
const UNDER_BATCH = 50; // files that go through the read check together
const LINKS_SHOWN = 100;
const PROBLEMS_SHOWN = 20; // what the reader said about a file, in the answer of explain
// The links a feature runs along, from the screen to the table.
const FEATURE_KINDS = new Set(['calls', 'requests', 'handles', 'queries', 'emits', 'writes-key', 'refers', 'extends']);
const KIND_BONUS = Object.freeze({ function: 10, method: 10, class: 10, route: 10, table: 10, type: 6, variable: 6, element: 3, selector: 3, key: 3, heading: 3, file: 1 });

export const placeOf = (node) => (node.qual ? `${node.path}::${node.qual}` : node.path);

// A node as plain data (no bytes: the version is the start of its body hash, as text).
export function shown(node) {
  return {
    id: node.id,
    place: placeOf(node),
    kind: node.kind,
    name: node.name,
    qual: node.qual,
    path: node.path,
    line: node.line,
    endLine: node.endLine,
    sig: node.sig,
    exported: Boolean(node.exported),
    language: node.language || null,
    tags: [...node.tags],
    version: Buffer.from(node.body).toString('hex').slice(0, 16),
  };
}

const brief = (node) => ({ id: node.id, place: placeOf(node), kind: node.kind, name: node.name, line: node.line });

const whole = (value, fallback, max) => (Number.isSafeInteger(value) && value >= 1 ? Math.min(value, max) : fallback);

// The nodes of a list of ids that are there and pass the gate: Map id -> node.
function readable(view, gate, ids) {
  const nodes = [];
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const n = view.node(id);
    if (n) nodes.push(n);
  }
  return new Map(gate.nodes(nodes).map((n) => [n.id, n]));
}

// ── a key of a settings file that is no piece ───────────────────────────────
//
// A JSON or YAML file gives pieces only for the keys of its first level, and at most
// SETTINGS_KEYS_MAX of them (reader/json.mjs says why). A key deeper inside, or a key after
// the first SETTINGS_KEYS_MAX, is found by the search in the text, not by its place. So a
// name such as "config.json::server.port" stands for no piece; it ends at the nearest thing
// that is one: the longest start of the name that is a piece of the file ("server"), or
// the file itself.

const SETTINGS_LANGUAGES = new Set([JSON_LANGUAGE, YAML_LANGUAGE]);

// -> null when PATH is not a settings file the asker may read, else
//    { file: node, key: node of the first-level key that holds the name, or null }
// Call it only when PATH::QUAL itself is no piece.
export function settingsEnd(view, path, qual, gate) {
  if (typeof path !== 'string' || typeof qual !== 'string' || qual === '') return null;
  const fileId = view.idAt(path, '');
  const file = fileId ? view.node(fileId) : null;
  if (!file || !gate.nodes([file]).length) return null;
  if (!SETTINGS_LANGUAGES.has(file.language || languageOf(path))) return null;
  for (let at = qual.length - 1; at > 0; at--) {
    if (qual[at] !== '.' && qual[at] !== '[') continue;
    const id = view.idAt(path, qual.slice(0, at));
    const key = id ? view.node(id) : null;
    if (key && gate.nodes([key]).length) return { file, key };
  }
  return { file, key: null };
}

// The word to search for: the last part of the name of the key ("port" of "server.port").
export function settingsWord(qual) {
  const parts = String(qual).split(/[.[\]"]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : String(qual);
}

// What the reader said about the keys it left out of a settings file, or null.
function keysLeftOut(view, path) {
  const reading = view.reading(path);
  const p = reading && Array.isArray(reading.problems) ? reading.problems.find((x) => /more keys? of the first level/.test(x.what)) : null;
  return p ? p.what : null;
}

// The refusal for PATH::QUAL that names no piece of a settings file (end: settingsEnd).
export function settingsMissText(view, end, text) {
  const asked = text.slice(0, 120);
  const path = end.file.path;
  const qual = text.slice(text.indexOf('::') + 2);
  const search = `To find the key itself, search its words in the text (orchard search ${settingsWord(qual).slice(0, 60)} --line ${view.line})`;
  if (end.key) {
    return `"${asked}" is not a piece: in a settings file (JSON or YAML) only the keys of the first level are pieces, and a key inside one of them is not. It stands in the key "${end.key.qual}" of ${path} (the piece ${placeOf(end.key)}). ${search}`;
  }
  const said = keysLeftOut(view, path);
  if (said) return `"${asked}" is not a piece of ${path}: a settings file (JSON or YAML) gives only its first ${SETTINGS_KEYS_MAX} keys of the first level as pieces; a key after them, or a key inside another key, is not a piece. The reader says of this file: ${said}. ${search}`;
  return `"${asked}" is not a piece of ${path}: the file has no key of the first level of that name, and in a settings file (JSON or YAML) a key inside another key is not a piece. ${search}`;
}

// ── only under a folder, or not under it ─────────────────────────────────────
//
// The options --under FOLDER and --not-under FOLDER of the searches, of `note links` and of
// `affected` (each may be given more than once). They only NARROW what the read check let
// through: a folder option is applied to what passed the read check, so it can never show
// more. A folder is a path of the store, written with "/" or "\", with or without a "/" at
// the end; it holds itself and everything below it.

export const FOLDERS_MAX = 20;

// The folders of one option as the store writes paths: [] when none was given.
export function foldersOf(value, what = 'under') {
  const list = Array.isArray(value) ? value : typeof value === 'string' && value !== '' ? [value] : [];
  if (list.length > FOLDERS_MAX) fail('USAGE', `give --${what} at most ${FOLDERS_MAX} times`);
  const out = [];
  for (const raw of list) {
    if (typeof raw !== 'string' || raw.length > 1000) fail('USAGE', `--${what} takes a folder of the store, such as src or docs/guides`);
    const folder = raw.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');
    if (folder === '' || folder === '.') continue;
    if (!out.includes(folder)) out.push(folder);
  }
  return out;
}

// -> (path) => true when the path stands under one of `under` (or no `under` was given) and
// under none of `notUnder`; null when neither was given (everything is kept).
export function folderKeep(under, notUnder) {
  if (!under.length && !notUnder.length) return null;
  const inside = (path, folder) => path === folder || path.startsWith(`${folder}/`);
  return (path) => (!under.length || under.some((f) => inside(path, f))) && !notUnder.some((f) => inside(path, f));
}

// A gate narrowed to the folders: the read check first, then the folder. A node or a path
// outside the folders is not there for this ask, exactly like a thing the lens does not show.
export function narrowed(gate, keep) {
  if (!keep) return gate;
  const out = {
    nodes: (list) => gate.nodes(list).filter((n) => keep(n.path)),
    path: (path) => gate.path(path) && keep(path),
  };
  if (typeof gate.paths === 'function') out.paths = (list) => gate.paths(list).filter((path) => keep(path));
  return Object.freeze(out);
}

// ── one piece, as a person names it ──────────────────────────────────────────

// text: a node id (n_…), a place (PATH::NAME, or PATH for the file), or a bare name that
// exactly one readable piece carries. A piece that is not there and a piece the asker may
// not read get the same answer.
export function findPiece(view, gate, text) {
  if (typeof text !== 'string' || !text || text.length > 4096) fail('USAGE', 'name the piece: its id (n_…), its place (PATH::NAME, or PATH for a file), or its name');
  const none = () => fail('UNKNOWN', `there is no piece "${text.slice(0, 120)}" on the line "${view.line}" that you may read`);
  const one = (node) => (node && gate.nodes([node]).length ? node : none());
  if (isId(text, 'node')) return one(view.node(text));
  const cut = text.indexOf('::');
  if (cut >= 0) {
    const path = text.slice(0, cut);
    const qual = text.slice(cut + 2);
    const id = view.idAt(path, qual) || view.idAt(path, `#${qual}`);
    if (id) return one(view.node(id));
    const end = settingsEnd(view, path, qual, gate);
    if (end) fail('UNKNOWN', settingsMissText(view, end, text));
    return none();
  }
  const fileId = view.idAt(text, '');
  if (fileId) return one(view.node(fileId));
  const mine = gate.nodes(view.byName(text));
  if (mine.length === 1) return mine[0];
  if (!mine.length) return none();
  return fail('USAGE', `${mine.length} pieces are named "${text.slice(0, 80)}"; name one by its place: ${mine.slice(0, 8).map(placeOf).join(', ')}${mine.length > 8 ? ', …' : ''}`);
}

// ── search ───────────────────────────────────────────────────────────────────

// The words of a question as a search by words takes them: small letters, without the
// signs around them, two letters or more, at most 12, no tag (#brand).
export function questionWords(q) {
  const tokens = String(q || '').split(/\s+/).filter((t) => t && !t.startsWith('#'));
  return [...new Set(tokens.map((t) => t.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter((t) => t.length >= 2))].slice(0, 12);
}

// THE NODES THAT CARRY A WORD IN THEIR OWN NAME: the heading "6e. Payments are
// signed" for "6e" and for "payments", the function findUserById for "user", the
// file RELEASE-NOTES.md for "notes". Only the name of a node is looked at (for a file: the last
// part of its path), never its text and never the folders of its path.
//   -> { hits: Map node id -> { node, words: [the words it carries] }, stopped }
// The candidates of a word (view.holding) are never cut before the read check: they are
// read in batches, each batch goes through the gate, and the walk goes on until WORD_NODES
// readable nodes carry the word or the candidates end. The work stays bounded: at most
// WORD_SCAN candidates of one word are looked at. stopped: candidates were left that were
// not looked at (there may be more: the answer says so).
export const WORD_NODES = 300;
export const WORD_SCAN = 2000;
const WORD_BATCH = 50;
export function nodesByWords(view, gate, words, keep = () => true) {
  const hits = new Map();
  const got = view.holding(words);
  let stopped = got.stopped === true;
  for (const [word, ids] of got.found) {
    let kept = 0;
    let at = 0;
    while (at < ids.length && kept < WORD_NODES && at < WORD_SCAN) {
      const batch = [];
      for (const id of ids.slice(at, Math.min(at + WORD_BATCH, WORD_SCAN))) {
        // At a glance: a node the asker may not read is never decoded. Its name is looked
        // at after the read check (the index also names nodes that only hold the letters of
        // the word: "user" in "abuser"), so a readable node of such a name is judged, and
        // logged as read, without being shown.
        const n = glimpseOf(view, id);
        if (n && keep(n)) batch.push(n);
      }
      at += WORD_BATCH;
      for (const glanced of gate.nodes(batch)) {
        const n = view.node(glanced.id);
        if (!n || !nameWords(n.name).includes(word)) continue;
        kept += 1;
        const have = hits.get(n.id);
        if (have) have.words.push(word);
        else hits.set(n.id, { node: n, words: [word] });
      }
    }
    if (at < ids.length) stopped = true;
  }
  return { hits, stopped };
}

// The first rank of a node that was found by the words of its name only. A name that
// carries EVERY asked word: 70, behind every node whose whole name was asked for (100).
// These first ranks are what a row is ranked by when no row has a BM25F score (the tiers
// of searchNodes below); with scores they only say which rows are candidates.
//
// A name that
// carries only some of the words of a question of several words is a weak match: it gets
// PART_RANK_MAX (8) at most and no bonus, and searchNodes keeps it UNDER every file whose
// text holds all the words. Before, such a name had 33 to 66, and a question of several
// words was answered with hundreds of headings that share one small word with it, in
// front of the one file whose text holds the whole question.
export const PART_RANK_MAX = 8;
const wordRank = (carried, asked) => (carried >= asked ? 70 : 1 + Math.floor(((PART_RANK_MAX - 1) * carried) / asked));

// With byText a file is also found by the words of its running text: every asked
// word must stand in it. Such a row carries at (the line), text (a short piece of the line,
// secrets masked), within (the heading or function the line belongs to) and byText (true:
// found by its text only). The answer carries words: 'ready' | 'partial' | 'none', the
// state of the index of words of the line (null when the text was not asked).
// With loose any of the words may match; looseSearch below says how it ranks.
// opts: { q (text), tags ([tag]), under (a folder), limit, byWords, byText, loose }. A node is found by
// its name (the whole text, or one of its words), by its place or by its id; with byWords
// also by a word that stands inside its name (nodesByWords); with no text, the
// nodes of the files under a folder are looked through. rows: [{ node, rank, tags, byWord
// (true: found only by a word inside its name), byLink (true: Tier 3), tier, coverage }],
// the best first.
//
// THE THREE TIERS. Every rank is worked out over the rows that passed the gate only.
//   Tier 1  exact: the id, the place PATH::NAME, the path of a file, the whole name.
//           rank 900 + its first rank + the bonus of its kind: 1000 and more.
//   Tier 2  BM25F over the fields name, tags and text (1.0: path, signature,
//           the words its text holds), with the rarity of a word (IDF) counted over these
//           rows only; scaled to 0..450, plus the bonus of its kind; at most 899. In a
//           search a name that holds EVERY asked word stands above every row found by its
//           text only, and a row that holds only SOME of the words stands under every
//           file whose text holds them all.
//   Tier 3  one link away (spreadAround), only in a search (byWords), only when fewer than
//           SPREAD_HITS rows were found in Tiers 1 and 2; under every row of Tier 2.
// storeConf: 1 when the best row is exact, else the share of the rare words its best row
// holds (brain.search weighs the stores by it). direct: the rows of Tiers 1 and 2.
// leftOut: the readable rows the limit cut. stopped: true when the walk over
// the files of the folder ended at its bound (UNDER_SCAN) before the folder did (there may
// be more, so name a smaller folder), or when a word had more candidates than one ask
// looks at.
export function searchNodes(view, givenGate, opts = {}) {
  const q = typeof opts.q === 'string' ? opts.q.trim() : '';
  const tags = Array.isArray(opts.tags) ? opts.tags.filter((t) => typeof t === 'string' && t) : [];
  // under: one folder or several (only what stands under one of them); notUnder: folders
  // that are left out. Both narrow the gate, after the read check.
  const unders = foldersOf(opts.under, 'under');
  const keep = folderKeep(unders, foldersOf(opts.notUnder, 'not-under'));
  const gate = narrowed(givenGate, keep);
  const under = unders.length ? unders[0] : '';
  const limit = whole(opts.limit, SEARCH_LIMIT, 500);
  const inside = (node) => !keep || keep(node.path);
  // search --loose: any of the words may match (looseSearch below). Without it, nothing of
  // what follows changes.
  if (opts.loose === true) {
    if (!q) fail('USAGE', 'a loose search needs words to look for; to list a folder by tags, search without --loose');
    return looseSearch(view, gate, q, tags, limit, inside, opts);
  }
  const found = new Map(); // id -> { node, rank }
  const exactIds = new Set(); // Tier 1: exact ID / PATH::NAME / file path / exact symbol
  const add = (node, rank, exact = false) => {
    if (!node || !inside(node)) return;
    if (exact) exactIds.add(node.id);
    const have = found.get(node.id);
    if (have) have.rank += Math.floor(rank / 3);
    else found.set(node.id, { node, rank });
  };
  let leftOut = 0;
  let stopped = false;
  let wordState = null; // the state of the index of words, when the text was asked (byText)
  let textAsked = [];
  if (q) {
    if (isId(q, 'node')) add(view.node(q), 100, true);
    const cut = q.indexOf('::');
    if (cut >= 0) {
      const id = view.idAt(q.slice(0, cut), q.slice(cut + 2)) || view.idAt(q.slice(0, cut), `#${q.slice(cut + 2)}`);
      if (id) add(view.node(id), 100, true);
    } else {
      const fileId = view.idAt(q, '');
      if (fileId) add(view.node(fileId), 100, true);
    }
    for (const n of view.byName(q)) add(n, 100, true);
    const words = q.split(/\s+/).filter(Boolean);
    // A piece whose whole name is ONE of several asked words ("write" for "conflict write").
    // In a search (byWords) it carries only some of the words, so it is a weak match like a
    // name that holds only some of them, and it stands under a file whose text holds them
    // all. Before, it had 60 and pushed the file with the whole question out of the answer.
    // Without byWords (the pieces a context starts at) every name counts as before.
    if (words.length > 1 && opts.byWords === true) {
      const asked = questionWords(q);
      const carried = new Map();
      for (const w of words.slice(0, 12)) {
        for (const n of view.byName(w)) {
          if (found.has(n.id) && !carried.has(n.id)) continue;
          carried.set(n.id, { node: n, count: (carried.has(n.id) ? carried.get(n.id).count : 0) + 1 });
        }
      }
      for (const c of carried.values()) {
        if (!inside(c.node)) continue;
        if (c.count >= asked.length) add(c.node, 60);
        else found.set(c.node.id, { node: c.node, rank: wordRank(c.count, asked.length), byWord: true, part: true });
      }
    } else if (words.length > 1) for (const w of words.slice(0, 12)) for (const n of view.byName(w)) add(n, 60);
    if (opts.byWords === true) {
      // A node that was not found by its whole name: by the words inside its name. What
      // was found above keeps its rank.
      const asked = questionWords(q);
      const got = nodesByWords(view, gate, asked, inside);
      if (got.stopped) stopped = true;
      for (const hit of got.hits.values()) if (!found.has(hit.node.id)) found.set(hit.node.id, { node: hit.node, rank: wordRank(hit.words.length, asked.length), byWord: true, part: hit.words.length < asked.length });
    }
    if (opts.byText === true) {
      // The files whose running text holds every asked word (graph/words.mjs: behind the
      // gate, ranked under every match by name). A file that was found by its name too
      // keeps that rank, gets a third of this one, and says where the words stand.
      textAsked = askedWords(q);
      const got = textSearch(view, gate, textAsked, inside);
      wordState = got.state;
      if (got.stopped) stopped = true;
      for (const hit of got.hits) {
        const have = found.get(hit.node.id);
        if (have) {
          // (A file whose name carries only some of the words and whose text holds them
          // all: the rank of its text, and what its name adds.)
          have.rank = have.part ? hit.rank + have.rank : have.rank + Math.floor(hit.rank / 3);
          have.part = false;
          have.hit = hit;
        } else found.set(hit.node.id, { node: hit.node, rank: hit.rank, hit, byText: true });
      }
      // readWords (the command "search"): the office and media files whose words, as their
      // reader gave them, hold every asked word (graph/words.mjs, readWordSearch; behind the
      // gate). brain.search finds them through the notebook instead, so it leaves this out.
      if (opts.readWords === true) {
        const read = readWordSearch(view, gate, textAsked, inside, (path) => isWordLanguage(languageOf(path)));
        if (read.stopped) stopped = true;
        for (const hit of read.hits) {
          const have = found.get(hit.node.id);
          if (have) {
            have.rank = have.part ? hit.rank + have.rank : have.rank + Math.floor(hit.rank / 3);
            have.part = false;
            have.hit = hit;
          } else found.set(hit.node.id, { node: hit.node, rank: hit.rank, hit, byText: true });
        }
      }
      // Sparse fallback: when fewer than SPREAD_HITS of the rows found so far may be read,
      // a question of several words also takes the files whose text holds SOME of its
      // words (behind the gate, ranked under BM25F below). Counted AFTER the read check: a
      // node the asker may not read never decides whether the fallback runs.
      if (textAsked.length > 1 && got.state !== 'none' && gate.nodes([...found.values()].map((f) => f.node)).length < SPREAD_HITS) {
        const loose = looseTextSearch(view, gate, textAsked, inside);
        if (loose.stopped) stopped = true;
        for (const hit of loose.hits) {
          if (!found.has(hit.node.id)) {
            found.set(hit.node.id, { node: hit.node, rank: TEXT_RANK, hit, byText: true, holds: hit.holds });
          }
        }
      }
    }
  } else if (under || tags.length) {
    // No word: the pieces of a folder, cut by the tags.
    if (!under) fail('USAGE', 'a search with tags only also names a folder to look in (under)');
    // The list of the files is never cut before the read check: the files are walked in
    // batches, each batch goes through the gate, and only what the asker may read (and
    // what carries the asked tags) is kept. The work of one ask stays bounded: after
    // UNDER_SCAN files the walk stops and the answer says so (stopped), never "nothing".
    const files = unders.length > 1 ? [...new Set(unders.flatMap((u) => view.files(u)))].sort() : view.files(under);
    for (let i = 0; i < files.length; i += UNDER_BATCH) {
      if (i >= UNDER_SCAN) {
        stopped = true;
        break;
      }
      const batch = [];
      for (const path of files.slice(i, i + UNDER_BATCH)) for (const n of view.inFile(path)) if (inside(n)) batch.push(n);
      for (const n of gate.nodes(batch)) if (!tags.length || hasTags(tagsFor(view, n), tags)) add(n, 50);
    }
  } else fail('USAGE', 'a search names what is looked for: a name, a place, or a folder with tags');
  // The one read check, before anything is ranked or counted.
  const gatedNodes = gate.nodes([...found.values()].map((f) => f.node));
  const mine = new Set(gatedNodes.map((n) => n.id));
  const qTokens = q ? codeSubTokens(q.replace(/#/g, ' ')) : [];

  // Pre-tokenize gated candidates for BM25F field weighting & local IDF (only over gated nodes).
  const candidateRows = [];
  const docTokens = new Map(); // id -> { nameSet, tagSet, textSet }
  const localDf = new Map();
  for (const f of found.values()) {
    if (!mine.has(f.node.id)) continue;
    const all = tagsFor(view, f.node);
    if (tags.length && !hasTags(all, tags)) continue;
    candidateRows.push({ f, all });
    if (qTokens.length) {
      const nameSet = new Set(codeSubTokens(`${f.node.name || ''} ${f.node.qual || ''}`));
      const tagSet = new Set(all.flatMap((t) => codeSubTokens(t.replace(/^#/, ''))));
      const textSet = new Set([
        ...codeSubTokens(f.node.path),
        ...codeSubTokens(f.node.sig || ''),
        ...(Array.isArray(f.holds) ? f.holds.flatMap((h) => codeSubTokens(h)) : []),
        ...(f.hit && !f.holds ? textAsked.flatMap((w) => codeSubTokens(w)) : []),
      ]);
      docTokens.set(f.node.id, { nameSet, tagSet, textSet });
      const uniq = new Set([...nameSet, ...tagSet, ...textSet]);
      for (const t of qTokens) if (uniq.has(t)) localDf.set(t, (localDf.get(t) || 0) + 1);
    }
  }

  // Local IDF & rare terms over the gated candidate pool.
  const N = Math.max(1, candidateRows.length);
  const idfs = new Map();
  let maxIdf = 0;
  for (const t of qTokens) {
    const idf = bm25Idf(N, localDf.get(t) || 0);
    idfs.set(t, idf);
    if (idf > maxIdf) maxIdf = idf;
  }
  const rareTerms = qTokens.filter((t) => (idfs.get(t) || 0) >= maxIdf * 0.45);

  const rows = [];
  let tier1Count = 0;
  let tier2Count = 0;
  let maxBm25 = 0;
  const rawBm25 = new Map();
  const covById = new Map();

  for (const { f, all } of candidateRows) {
    const isExact = exactIds.has(f.node.id);
    if (isExact) {
      tier1Count += 1;
      const baseRank = 900 + f.rank + (KIND_BONUS[f.node.kind] || 0) + (f.node.exported ? 3 : 0);
      rows.push({ node: f.node, rank: baseRank, tier: 1, coverage: 1, tags: all, byWord: f.byWord === true, byText: f.byText === true, inText: Boolean(f.hit), hit: f.hit || null, at: null, text: '', within: null });
      continue;
    }

    let bm25 = 0;
    let rareMatched = 0;
    if (qTokens.length) {
      const dt = docTokens.get(f.node.id);
      for (const t of qTokens) {
        const idf = idfs.get(t) || 0;
        const tf = (dt.nameSet.has(t) ? 4.0 : 0) + (dt.tagSet.has(t) ? 2.5 : 0) + (dt.textSet.has(t) ? 1.0 : 0);
        if (tf > 0) {
          bm25 += idf * ((tf * 2.2) / (tf + 1.2));
          if (rareTerms.includes(t)) rareMatched += 1;
        }
      }
      if (f.hit && !f.holds) bm25 += 0.5; // all-word text hit bonus
    }
    const cov = rareTerms.length ? rareMatched / rareTerms.length : (qTokens.length ? 0 : 1);
    covById.set(f.node.id, cov);
    rawBm25.set(f.node.id, bm25);
    if (bm25 > maxBm25) maxBm25 = bm25;
    if (bm25 > 0 || !qTokens.length) tier2Count += 1;
  }

  // A row that holds only SOME of the asked words (a name that carries some of them, a file
  // of the loose fallback whose text holds some of them) stands under every file whose
  // text holds them ALL: its rank is cut to one under the lowest of those.
  // And the other way (the help of `search`): in a search, a name that holds EVERY asked
  // word stands above every row found by its text only: its rank is lifted to one above
  // the highest of those.
  const partial = new Set();
  const wholeName = new Set();
  let fullMin = Infinity;
  let textMax = -Infinity;
  for (const { f, all } of candidateRows) {
    if (exactIds.has(f.node.id)) continue;
    const raw = rawBm25.get(f.node.id) || 0;
    const norm = maxBm25 > 0 ? Math.round((raw / maxBm25) * 450) : f.rank;
    const bonus = f.byText || f.part ? 0 : (KIND_BONUS[f.node.kind] || 0) + (f.node.exported ? 3 : 0);
    const rank = Math.min(899, norm + bonus);
    if (f.part === true || (Array.isArray(f.holds) && f.holds.length < textAsked.length)) partial.add(f.node.id);
    else if (f.byText !== true && q && opts.byWords === true) wholeName.add(f.node.id);
    if (f.byText === true) textMax = Math.max(textMax, rank);
    if (f.hit && !f.holds && !partial.has(f.node.id)) fullMin = Math.min(fullMin, rank);
    rows.push({
      node: f.node,
      rank,
      tier: 2,
      coverage: covById.get(f.node.id) || 0,
      tags: all,
      byWord: f.byWord === true,
      byText: f.byText === true,
      inText: Boolean(f.hit),
      hit: f.hit || null,
      at: null,
      text: '',
      within: null,
    });
  }
  if (fullMin !== Infinity) for (const r of rows) if (partial.has(r.node.id)) r.rank = Math.min(r.rank, Math.max(0, fullMin - 1));
  if (textMax !== -Infinity) for (const r of rows) if (wholeName.has(r.node.id)) r.rank = Math.min(899, Math.max(r.rank, textMax + 1));

  // Tier 3 (spreadAround below): only for a search (byWords), never for the pieces a
  // context starts at, and only when fewer than SPREAD_HITS rows were found directly.
  // Every neighbour stands under every direct row (Tier 1 and Tier 2).
  if (q && opts.byWords === true && opts.spread !== false && rows.length > 0 && tier1Count + tier2Count < SPREAD_HITS) {
    const direct = rows.filter((r) => r.tier === 2);
    const below = direct.length ? Math.min(...direct.map((r) => r.rank)) : SPREAD_MAX + 1;
    for (const s of spreadAround(view, gate, rows, { inside, tags, below })) {
      rows.push({ node: s.node, rank: s.rank, tier: 3, coverage: 0, tags: s.tags, byWord: false, byText: false, byLink: true, inText: false, hit: null, at: null, text: '', within: null });
    }
  }

  // Equal ranks: the lower tier first, then a row that holds every word, then by place.
  rows.sort((a, b) => b.rank - a.rank || a.tier - b.tier || partial.has(a.node.id) - partial.has(b.node.id) || byPlace(a, b));
  const topRow = rows[0];
  const storeConf = !topRow ? 0 : topRow.tier === 1 ? 1 : Math.min(1, Math.max(0, topRow.coverage || 0));
  // What was left out: only what the asker may read and the limit cut.
  if (rows.length > limit) leftOut = rows.length - limit;
  const cut = rows.slice(0, limit);
  // Where the words stand, for the rows that are handed back: the line (masked, judged
  // now) and the heading or function it belongs to.
  // (lazyPlaces: the caller cuts the list again and works the places out itself, for the
  // rows it hands back: placeOfHit of graph/words.mjs with row.hit.)
  if (opts.lazyPlaces !== true) {
    for (const r of cut) {
      const place = r.hit ? placeOfHit(view, gate, r.hit, textAsked) : null;
      if (place) Object.assign(r, place);
      delete r.hit;
    }
  }
  // leftOutText: how many of the rows the limit cut are places in the text (a match by name
  // stands above every one of them, so a question of many words can push them out).
  // direct: the rows found directly (Tier 1 and Tier 2 with a score), for a caller that
  // spreads itself (brain.search, spread: false).
  return { rows: cut, leftOut, leftOutText: rows.slice(limit).filter((r) => r.byText).length, stopped, words: wordState, storeConf, direct: tier1Count + tier2Count };
}

// ── Tier 3: one step along the links, when a search found little ────────────
//
// The neighbours of the best direct rows (at most SPREAD_SEEDS), over every kind of link
// but 'contains'. BOUNDED: at most SPREAD_LINKS links of one seed are looked at (the
// heaviest kinds first, LINK_WEIGHT) and at most SPREAD_NODES neighbours go to the read
// check, in one batch. A neighbour the asker may not read is not there: it gives no row,
// and it changes no rank (a seed's share is split over the neighbours that PASSED the gate
// only). rank = the sum over the seeds that reach it of
//     0.5 x min(450, rank of the seed) / sqrt(readable neighbours of that seed)
// cut to SPREAD_MAX and to one under `below` (the lowest direct row), so it never stands
// above a row that was found directly.
//   rows  the direct rows ({ node, rank }), already behind the gate
//   opts  { inside (node -> bool), tags ([tag]), below (rank) }
//   -> [{ node, rank, tags }]
export const SPREAD_HITS = 3;
export const SPREAD_SEEDS = 3;
export const SPREAD_LINKS = 50;
export const SPREAD_NODES = 100;
export const SPREAD_MAX = 400;

const byPlace = (a, b) => (a.node.path < b.node.path ? -1 : a.node.path > b.node.path ? 1 : 0) || a.node.line - b.node.line || (a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0);
const weightOf = (l) => LINK_WEIGHT[l.kind] || WEIGHT_OTHER;

export function spreadAround(view, gate, rows, opts = {}) {
  const inside = typeof opts.inside === 'function' ? opts.inside : () => true;
  const tags = Array.isArray(opts.tags) ? opts.tags : [];
  const below = Number.isFinite(opts.below) ? opts.below : SPREAD_MAX + 1;
  const cap = Math.max(0, Math.min(SPREAD_MAX, below - 1));
  const seeds = [...rows].sort((a, b) => b.rank - a.rank || byPlace(a, b)).slice(0, SPREAD_SEEDS);
  const known = new Set(rows.map((r) => r.node.id));
  const wanted = new Map(); // id -> node: candidates, unfiltered until the gate below
  const reach = seeds.map(() => new Set()); // per seed: the candidate ids it reaches
  seeds.forEach((seed, s) => {
    const id = seed.node.id;
    const links = [...view.out(id), ...view.in(id)].filter((l) => l.kind !== 'contains');
    links.sort((a, b) => weightOf(b) - weightOf(a));
    for (const l of links.slice(0, SPREAD_LINKS)) {
      const other = l.from === id ? l.to : l.from;
      if (known.has(other)) continue;
      if (!wanted.has(other)) {
        if (wanted.size >= SPREAD_NODES) continue;
        const n = view.node(other);
        if (!n || !inside(n)) continue;
        wanted.set(other, n);
      }
      reach[s].add(other);
    }
  });
  if (!wanted.size) return [];
  // The one read check, before anything is ranked or counted.
  const ok = new Set(gate.nodes([...wanted.values()]).map((n) => n.id));
  const ranks = new Map();
  seeds.forEach((seed, s) => {
    const mine = [...reach[s]].filter((id) => ok.has(id));
    if (!mine.length) return;
    const delta = Math.round((0.5 * Math.min(450, seed.rank)) / Math.sqrt(mine.length));
    for (const id of mine) ranks.set(id, (ranks.get(id) || 0) + delta);
  });
  const out = [];
  for (const [id, rank] of ranks) {
    const node = wanted.get(id);
    const all = tagsFor(view, node);
    if (tags.length && !hasTags(all, tags)) continue;
    out.push({ node, rank: Math.min(cap, rank), tags: all });
  }
  return out;
}

// ── search --loose ────────────────────────────────────────────
//
// ANY asked word may match: in the name of a piece (a word inside its name, or its whole
// name) or in the running text of a file (graph/words.mjs looseTextSearch). Every row says
// which of the asked words it holds (holds, in the order asked).
//
// HOW RARE A WORD IS. Worked out ONLY over the rows of this answer, after THE ONE READ CHECK
// and after the folders and the tags have narrowed them: N is the number of those rows, and
// a word that n of them hold weighs ln(1 + N / n). A word that none of them holds weighs
// nothing and is left out of the sum. Nothing the asker may not read is ever counted: every
// candidate went through the gate before its words were looked at, and the counts are made
// from what passed. So a file the asker may not read changes no weight, no rank and no
// number of the answer.
//
// THE RANK. share = the weights of the words a row holds / the weights of all the words
// some row holds (0 to 1). rank = round(1000 x share) x 20, plus the nearness of the words
// in the text (0 to 15, as in the strict search) and 4 when its name holds one of them.
// So a row that holds more of the words, or rarer ones, always stands higher (the smallest
// weight of a word is more than a step of the share); nearness and the name only order rows
// of the same share. A piece named exactly by the question (its id, its place, its whole
// name) stands above every one of them: LOOSE_EXACT plus the bonus of its kind. Equal ranks
// are ordered by path, line and id, so the same question gives the same order.
//
// THE BOUNDS are those of the strict search: the candidates of each word in the names
// (WORD_SCAN, WORD_NODES) and in the text (TEXT_SCAN, TEXT_FILES), the limit of rows; the
// answer says stopped, leftOut, leftOutText and the state of the index of words.
export const LOOSE_EXACT = 30000;
export const LOOSE_POINTS = 1000;
const LOOSE_STEP = 20;
const LOOSE_NAME = 4;

function looseSearch(view, gate, q, tags, limit, inside, opts) {
  const asked = askedWords(q);
  // Candidates, unfiltered: nothing of them is used before the read check below.
  const exact = new Map();
  const putExact = (node) => {
    if (node && inside(node)) exact.set(node.id, node);
  };
  if (isId(q, 'node')) putExact(view.node(q));
  const cut = q.indexOf('::');
  if (cut >= 0) {
    const id = view.idAt(q.slice(0, cut), q.slice(cut + 2)) || view.idAt(q.slice(0, cut), `#${q.slice(cut + 2)}`);
    if (id) putExact(view.node(id));
  } else {
    const fileId = view.idAt(q, '');
    if (fileId) putExact(view.node(fileId));
  }
  for (const n of view.byName(q)) putExact(n);
  const all = new Map(exact);
  for (const w of asked) for (const n of view.byName(w)) if (inside(n)) all.set(n.id, n);
  const named = nodesByWords(view, gate, asked, inside);
  let stopped = named.stopped === true;
  for (const hit of named.hits.values()) all.set(hit.node.id, hit.node);
  const text = looseTextSearch(view, gate, asked, inside);
  if (text.stopped) stopped = true;
  const hits = new Map(text.hits.map((h) => [h.node.id, h]));
  for (const h of text.hits) all.set(h.node.id, h.node);

  // The one read check, before anything is weighed, ranked or counted.
  const rows = [];
  for (const node of gate.nodes([...all.values()])) {
    const tagList = tagsFor(view, node);
    if (tags.length && !hasTags(tagList, tags)) continue;
    const inName = new Set([...nameWords(node.name), String(node.name).toLowerCase()]);
    const hit = hits.get(node.id) || null;
    const holds = asked.filter((w) => inName.has(w) || (hit !== null && hit.holds.includes(w)));
    const isExact = exact.has(node.id);
    if (!isExact && !holds.length) continue;
    rows.push({ node, tags: tagList, holds, hit, exact: isExact, byName: holds.some((w) => inName.has(w)) });
  }

  // The weights, over these rows only.
  const holders = new Map(asked.map((w) => [w, 0]));
  for (const r of rows) for (const w of r.holds) holders.set(w, holders.get(w) + 1);
  const weight = new Map();
  let total = 0;
  for (const w of asked) {
    const n = holders.get(w);
    const value = n ? Math.log(1 + rows.length / n) : 0;
    weight.set(w, value);
    total += value;
  }
  for (const r of rows) {
    if (r.exact) {
      r.rank = LOOSE_EXACT + (KIND_BONUS[r.node.kind] || 0) + (r.node.exported ? 3 : 0);
      continue;
    }
    let have = 0;
    for (const w of r.holds) have += weight.get(w);
    const points = total > 0 ? Math.round((LOOSE_POINTS * have) / total) : 0;
    r.rank = points * LOOSE_STEP + (r.hit ? r.hit.near : 0) + (r.byName ? LOOSE_NAME : 0);
  }
  rows.sort((a, b) => b.rank - a.rank || (a.node.path < b.node.path ? -1 : a.node.path > b.node.path ? 1 : 0) || a.node.line - b.node.line || (a.node.id < b.node.id ? -1 : 1));
  const shownRows = rows.slice(0, limit).map((r) => ({
    node: r.node,
    rank: r.rank,
    tags: r.tags,
    holds: r.holds,
    byWord: !r.exact && r.byName,
    byText: !r.exact && !r.byName && r.hit !== null,
    inText: r.hit !== null,
    hit: r.hit ? { ...r.hit, words: r.hit.holds } : null,
    at: null,
    text: '',
    within: null,
  }));
  if (opts.lazyPlaces !== true) {
    for (const r of shownRows) {
      const place = r.hit ? placeOfHit(view, gate, r.hit, r.hit.holds) : null;
      if (place) Object.assign(r, place);
      delete r.hit;
    }
  }
  const leftRows = rows.slice(limit);
  return {
    rows: shownRows,
    leftOut: leftRows.length,
    leftOutText: leftRows.filter((r) => !r.exact && !r.byName && r.hit !== null).length,
    stopped,
    words: text.state,
    loose: true,
    asked: asked.map((w) => ({ word: w, rows: holders.get(w) })),
  };
}

// ── explain ──────────────────────────────────────────────────────────────────

const linkRow = (l, other) => ({ kind: l.kind, how: l.how, score: l.score, rule: l.rule, other: brief(other), line: l.evidence.length ? l.evidence[0].line : null, text: l.evidence.length ? l.evidence[0].text : '' });

// What a piece is and how it hangs together with the rest: the piece it stands in, the
// pieces in it, what it uses (links out) and what uses it (links in).
export function explainNode(view, gate, node) {
  const out = view.out(node.id);
  const into = view.in(node.id);
  const near = readable(view, gate, [...out.map((l) => l.to), ...into.map((l) => l.from)]);
  const holds = [];
  const uses = [];
  const usedBy = [];
  let standsIn = null;
  let leftOut = 0;
  for (const l of out) {
    const other = near.get(l.to);
    if (!other) continue;
    if (l.kind === 'contains') holds.push(brief(other));
    else if (uses.length < LINKS_SHOWN) uses.push(linkRow(l, other));
    else leftOut += 1;
  }
  for (const l of into) {
    const other = near.get(l.from);
    if (!other) continue;
    if (l.kind === 'contains') standsIn = brief(other);
    else if (usedBy.length < LINKS_SHOWN) usedBy.push(linkRow(l, other));
    else leftOut += 1;
  }
  // For a file: what the reader said about it (a place it could not read, the keys of a
  // settings file it left out), so that a piece that is missing has a reason in sight.
  const reading = node.kind === 'file' ? view.reading(node.path) : null;
  const problems = reading && Array.isArray(reading.problems) ? reading.problems.slice(0, PROBLEMS_SHOWN).map((p) => ({ line: p.line, what: p.what })) : [];
  return { node: shown(node), tags: tagsFor(view, node), layer: layerOf(node), standsIn, holds: holds.slice(0, LINKS_SHOWN), uses, usedBy, versions: view.versions(node.id).length, leftOut: leftOut + Math.max(0, holds.length - LINKS_SHOWN), problems };
}

// ── trace ────────────────────────────────────────────────────────────────────

// From a node outward (what it uses) or inward (what uses it), over kinds of link, with a
// depth limit. opts: { direction: 'out' | 'in', kinds: [kind] (default: every kind but
// 'contains'), depth, limit }. steps: [{ hops, from, to, kind, how, score, rule }] in the
// order they were walked; nodes: every node on the way, the start first.
export function traceFrom(view, gate, node, opts = {}) {
  const inward = opts.direction === 'in';
  const kinds = Array.isArray(opts.kinds) && opts.kinds.length ? new Set(opts.kinds.filter((k) => typeof k === 'string')) : null;
  const depth = whole(opts.depth, TRACE_DEPTH, 12);
  const limit = whole(opts.limit, TRACE_NODES, 1000);
  const wanted = (l) => (kinds ? kinds.has(l.kind) : l.kind !== 'contains');
  const nodes = new Map([[node.id, { ...brief(node), hops: 0 }]]);
  const steps = [];
  let level = [node.id];
  let leftOut = 0;
  for (let hops = 1; hops <= depth && level.length; hops += 1) {
    const next = [];
    for (const id of level) {
      const links = (inward ? view.in(id) : view.out(id)).filter(wanted);
      const near = readable(view, gate, links.map((l) => (inward ? l.from : l.to)));
      for (const l of links) {
        const other = near.get(inward ? l.from : l.to);
        if (!other) continue;
        if (!nodes.has(other.id)) {
          if (nodes.size >= limit) {
            leftOut += 1;
            continue;
          }
          nodes.set(other.id, { ...brief(other), hops });
          next.push(other.id);
        }
        steps.push({ hops, from: l.from, to: l.to, kind: l.kind, how: l.how, score: l.score, rule: l.rule });
      }
    }
    level = next;
  }
  // deeper: the walk stopped at the depth while there was more to walk from.
  return { direction: inward ? 'in' : 'out', depth, nodes: [...nodes.values()], steps, leftOut, deeper: level.length > 0 };
}

// ── history ──────────────────────────────────────────────────────────────────

// The versions of a node, oldest first: the change that gave it each body, when, and the
// person word of who made that change.
export function historyOf(store, view, node) {
  const register = registerOf(store);
  return view.versions(node.id).map((v) => {
    const c = store.change(v.change);
    return { change: v.change, version: Buffer.from(v.body).toString('hex').slice(0, 16), time: c ? c.time : null, person: c ? register.personOf(c.author) : null };
  });
}

// ── the feature view ─────────────────────────────────────────────────────────

// The chain across layers from one node: the screen, the call, the route, the handler,
// the table. Forward from the node (and from the pieces it holds) along the links a
// feature runs along; and backward from the node itself, to what leads to it (the screen
// of a handler). What is found backward is not walked forward again: that would be the
// features beside this one.
//   layers: [{ layer, nodes: [{ …brief, hops, side: 'start' | 'forward' | 'backward' }] }]
//   steps:  the links between those nodes
export function featureOf(view, gate, node) {
  const nodes = new Map([[node.id, { node, hops: 0, side: 'start' }]]);
  const steps = [];
  const stepKeys = new Set();
  let leftOut = 0;
  const note = (l) => {
    const key = `${l.from}\n${l.kind}\n${l.to}`;
    if (stepKeys.has(key)) return;
    stepKeys.add(key);
    steps.push({ from: l.from, to: l.to, kind: l.kind, how: l.how, score: l.score, rule: l.rule });
  };
  // The pieces the node holds are part of the start (a file, a class).
  let start = [node.id];
  for (let round = 0; round < 3; round += 1) {
    const inner = [];
    for (const id of start) {
      const links = view.out(id).filter((l) => l.kind === 'contains');
      const near = readable(view, gate, links.map((l) => l.to));
      for (const other of near.values()) {
        if (nodes.has(other.id) || nodes.size >= FEATURE_NODES) continue;
        nodes.set(other.id, { node: other, hops: 0, side: 'start' });
        inner.push(other.id);
      }
    }
    if (!inner.length) break;
    start = inner;
  }
  const walk = (from, inward, depth, side) => {
    let level = from;
    for (let hops = 1; hops <= depth && level.length; hops += 1) {
      const next = [];
      for (const id of level) {
        const links = (inward ? view.in(id) : view.out(id)).filter((l) => FEATURE_KINDS.has(l.kind));
        const near = readable(view, gate, links.map((l) => (inward ? l.from : l.to)));
        for (const l of links) {
          const other = near.get(inward ? l.from : l.to);
          if (!other) continue;
          if (!nodes.has(other.id)) {
            if (nodes.size >= FEATURE_NODES) {
              leftOut += 1;
              continue;
            }
            nodes.set(other.id, { node: other, hops, side });
            next.push(other.id);
          }
          note(l);
        }
      }
      level = next;
    }
  };
  const starts = [...nodes.keys()];
  walk(starts, false, FEATURE_DEPTH, 'forward');
  walk(starts, true, FEATURE_DEPTH, 'backward');
  const layers = [];
  for (const layer of LAYERS) {
    const inLayer = [...nodes.values()].filter((e) => layerOf(e.node) === layer);
    if (!inLayer.length) continue;
    inLayer.sort((a, b) => a.hops - b.hops || (a.node.path < b.node.path ? -1 : a.node.path > b.node.path ? 1 : 0) || a.node.line - b.node.line);
    layers.push({ layer, nodes: inLayer.map((e) => ({ ...brief(e.node), hops: e.hops, side: e.side })) });
  }
  return { node: brief(node), layers, steps, leftOut };
}

// ── the ranking of a context ─────────────────────────────────────────────────

// ranked: [{ node, rank, hops, via: null | { kind, of (the id of the node it was reached
// from), inward } }], the best first; the asked nodes come first with the rank RANK_START.
// leftOut: the readable nodes that were reached and not ranked because CONTEXT_NODES was
// reached.
export function rankAround(view, gate, asked, opts = {}) {
  const limit = whole(opts.limit, CONTEXT_NODES, 1000);
  const done = new Map(); // id -> entry
  const open = new Map(); // id -> entry (reached, not yet taken)
  for (const node of gate.nodes(asked)) if (!open.has(node.id)) open.set(node.id, { node, rank: RANK_START, hops: 0, via: null });
  const offer = (from, other, l, inward) => {
    if (done.has(other.id)) return;
    const weight = LINK_WEIGHT[l.kind] || WEIGHT_OTHER;
    let rank = Math.floor((from.rank * weight * l.score * HOP) / 1000000);
    if (inward) rank = Math.floor((rank * INWARD) / 100);
    if (rank < RANK_MIN) return;
    const have = open.get(other.id);
    if (!have || have.rank < rank) open.set(other.id, { node: other, rank, hops: from.hops + 1, via: { kind: l.kind, of: from.node.id, inward } });
  };
  while (open.size && done.size < limit) {
    let best = null;
    for (const e of open.values()) {
      if (!best || e.rank > best.rank || (e.rank === best.rank && e.node.id < best.node.id)) best = e;
    }
    open.delete(best.node.id);
    done.set(best.node.id, best);
    const out = view.out(best.node.id);
    // The file a piece stands in says little about the piece: it is not walked to.
    const into = view.in(best.node.id).filter((l) => l.kind !== 'contains' || (view.node(l.from) || { kind: 'file' }).kind !== 'file');
    const near = readable(view, gate, [...out.map((l) => l.to), ...into.map((l) => l.from)]);
    for (const l of out) {
      const other = near.get(l.to);
      if (other) offer(best, other, l, false);
    }
    for (const l of into) {
      const other = near.get(l.from);
      if (other) offer(best, other, l, true);
    }
  }
  const ranked = [...done.values()].sort((a, b) => b.rank - a.rank || a.hops - b.hops || (a.node.id < b.node.id ? -1 : 1));
  return { ranked, leftOut: open.size };
}
