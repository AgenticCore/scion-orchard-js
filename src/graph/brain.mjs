// THE BRAIN OVER SEVERAL STORES.
//
// "The brain" here is THE MAIN KNOWLEDGE BASE over the stores of one company: a code store,
// a product store, a notes store per team, the design asset store. It is not the LLM (the
// LLM is a part Orchard connects to, server/model-link.mjs). One search, one explain,
// one context over the stores the asker may read, and the links between the stores.
//
// SEPARATE STORES, ONE BRAIN. Every store keeps its own graph in its own derived store.
// Nothing of one store is copied into another, and NOTHING HERE IS STORED: a link between
// two stores is worked out when it is asked for, from the names in each store's graph, and
// is written into neither store. Deleting the graphs and building them again gives the
// same answers.
//
// ── THE RULES OF EVERY ASK BELOW ─────────────────────────────────────────────
//
//   1. EVERY READ IS CHECKED AND LOGGED IN THE STORE THE THING IS IN. An ask is sent to the
//      home store. Every other store is read through its own read check, with the asker's
//      key as it is registered THERE (door/brain.mjs openStores), and the read is a row of
//      that store's access log. A store that does not know the asker's key is not among
//      the stores of the ask: nothing of it is found, counted, named or hinted at.
//   2. THE FILTER RUNS BEFORE THE RANKING, IN EVERY STORE. Whatever a graph hands out
//      passes the gate of its store before it is ranked, counted, walked on from or handed
//      back (the gate below: the one read check with a memory for the length of one ask).
//   3. A HIDDEN NOTE GIVES NO ANSWER, NO LINK AND NO COUNT. A file whose content is hidden
//      has no reading (graph/graph.mjs), so none of its words, names or links exist; the
//      one node that stands for it (kind 'file', state 'hidden') is dropped by the gate
//      before the read check is asked, so it is never found by its name either. A note the
//      asker may not read gets the same answer as a note that is not there.
//   4. AN ARCHIVED STORE IS SEARCHED ONLY WHEN IT IS ASKED FOR BY NAME (args.store).
//   5. EVERY ANSWER NAMES ITS STORE: each row carries `store` (the name on the list of
//      stores) and `storeKind`.
//
// ── HOW THE ANSWERS OF SEVERAL STORES ARE MERGED ─────────────────────────────
//
//   EACH STORE KEEPS ITS OWN RANKING. Inside one store a row is ranked by that store's own
//   graph: the search (graph/ask.mjs searchNodes, its three tiers: Tier 1 exact,
//   1000 and more; Tier 2 BM25F, at most 899; Tier 3 one link away, under every Tier 2
//   row) and, for notes and office files, the numbers of the notebook (Tier 1: 950 for the
//   whole name of a note, 920 for a #tag; Tier 2: 60 for a word inside an office file, 40
//   for a note that names the word as code, 8 for a note named by one word of several). A
//   row found both ways gets both. Tier 3 is worked out after the notebook, so its exact
//   rows count as found.
//   THE RANKS OF TWO STORES ARE NEVER COMPARED: a rank says how well a row fits inside its
//   own store, and a notes store and a code store count differently. The merged list goes
//   by COVERAGE-GATED RECIPROCAL RANK FUSION (CRRF) over THE POSITION a row has in its own
//   store: score = (0.3 + 0.7 x storeConf) / (20 + pos), plus 1 for a Tier 1 row. storeConf
//   (0 to 1) is worked out by each store behind its own read check: 1 when it holds an
//   exact row, else the share of the rare asked words its best row holds. So every exact
//   row stands above every other row, and among the rest A STORE THAT IS SURE OF ITS ANSWER
//   GOES FIRST: it can push the rows of a store that is not sure past the limit (at most
//   49 of its rows stand before the best row of a store with storeConf 0). Equal scores go
//   by position, then the home store first, then the other stores by name, so the order is
//   the same every time. `rank` and `pos` of a row are those of its own store.
//
// ── THE LINKS BETWEEN STORES ─────────────────────────────────────────────────
//
//   One kind in this stage: `names` (a note names a piece). A Markdown file of one store
//   writes a code name in backticks (`login`, `User.login`, `src/app/auth.js::login`,
//   `src/app/auth.js`) and a piece of ANOTHER store carries that name (graph/notes.mjs
//   noteTies and namingNotes say exactly which: a bare name is tied only when one piece of
//   the stores of the ask carries it, or when the note names the file of the piece).
//   how: 'inferred', rule "note-names".
//   A link is shown only when BOTH ends passed the read check of their own store; the note
//   is asked first, and for a note the asker may not read nothing more is looked at.
//
// ── THE ASKS ─────────────────────────────────────────────────────────────────
//
//   brain.search  { q?, tags?, under?, notUnder?, store?, line?, limit? }
//                 under, notUnder: a folder or a list of folders, in every store
//                 -> { q, line, stores: [{ store, storeKind, found }], rows, leftOut }
//   brain.explain { piece, store?, line? }
//                 -> what the piece is in its own store (graph.explain), its store, and the
//                    links `names` to and from the other stores
//   brain.context { pieces?: [piece], question?, store?, line?, budget?, forModel?, model? }
//                 -> one context over the stores that hold the asked pieces, inside ONE
//                    token budget, each part under the name of its store
//   brain.links   { store?: name | [one or two names], piece?, line?, limit? }
//                 -> the links between the stores (or of one piece)
//   brain.answer  { model, line?, sources: [{ store, id }] }
//                 -> the answer of a model returns through the access rules: every source
//                    is read again in its own store (the pair of brain.context forModel)
//
//   store: the name (or id) of one store of the company; for brain.links one or two.
//   piece: a node id (n_…), a place (PATH::NAME, or PATH for a file), the name of a note,
//   or a name that exactly one thing the asker may read carries, in all the stores of the ask.
//
// THE CONTEXT FOR THE LLM (the command `ask` with several stores open). brain.context with
// forModel picks the model FIRST (truth/models.mjs): with no model in the register it reads
// nothing, builds nothing and answers { model: null, why }. For an OUTSIDE model it reads
// nothing either and says so ({ outside: true }): an outside model gets files of a code
// store only, through the outbound check (server/model-link.mjs), never notes and never
// graph data, so the brain builds nothing for it. For an INSIDE model the context of every
// store is made by the one gate contextFor (graph/context.mjs).
//
// BOUNDED. A search starts at the index of names of each store. A context walks outward
// from the asked pieces. The links between two stores are looked for in at most NOTES_SCAN
// notes per store; the answer says when that limit was reached.

import { OrchardError, fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { defineAsk } from '../door/asks.mjs';
import { openStores, storeNames } from '../door/brain.mjs';
import { openReader } from '../door/reading.mjs';
import { isLocalAddress, modelOf, pickModel } from '../truth/models.mjs';
import { checkRefName } from '../truth/refs.mjs';
import { PART_RANK_MAX, SPREAD_HITS, SPREAD_MAX, explainNode, folderKeep, foldersOf, narrowed, placeOf, searchNodes, spreadAround } from './ask.mjs';
import { BUDGET_DEFAULT, BUDGET_MAX, BUDGET_MIN, TOKEN_BYTES, contextFor } from './context.mjs';
import { graphOf, lineFor, pointOf } from './graph.mjs';
import { walkReadable } from './alerts.mjs';
import { NAMES_MAX, NAMES_RULE, codeTargets, filesNamedBy, formOf, namingNotes, noteTies, weakest } from './notes.mjs';
import { askedWords, codeSubTokens, placeOfHit } from './words.mjs';
import { isWordLanguage, languageOf } from './reader/index.mjs';
import { hasTags, tagsFor } from './tags.mjs';

export const BRAIN_FORMAT = 1;
export const SEARCH_LIMIT = 30;
export const SEARCH_PER_STORE = 500; // rows one store ranks for one search
export const SEARCH_FILES = 200; // notes and office files looked at for one word
export const LINKS_MAX = 300; // links of one answer
export const NOTES_SCAN = 2000; // notes of one store looked through for links between stores
export const SEEDS = 8; // the pieces a context is built around
export const SOURCES_MAX = 400;

const CODE_KINDS = new Set(['function', 'class', 'method', 'variable', 'type', 'route', 'table']);
const NOTE_ENDINGS = ['.md', '.markdown'];

const lineOf = (args) => checkRefName(args.line === undefined || args.line === null ? 'main' : args.line);
const whole = (value, fallback, max) => (Number.isSafeInteger(value) && value >= 1 ? Math.min(value, max) : fallback);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const size = (text) => Buffer.byteLength(text, 'utf8');

// ── the stores of one ask, each with its graph and its gate ──────────────────

// The one read check of one store as a gate (graph/alerts.mjs says what a gate is), with a
// memory for the length of one ask: a node is judged and logged once. A node that stands
// for a hidden content is dropped before the check is asked.
function gateOf(filter) {
  const yes = new Set();
  const no = new Set();
  const paths = new Map();
  const judge = (list) => {
    const fresh = [...new Set(list)].filter((path) => !paths.has(path));
    if (fresh.length) {
      const ok = new Set(filter(fresh.map((path) => ({ kind: 'file', id: path, pathOnly: true }))).map((p) => p.id));
      for (const path of fresh) paths.set(path, ok.has(path));
    }
  };
  return Object.freeze({
    nodes(list) {
      const fresh = [];
      const asked = new Set();
      for (const n of list) {
        if (!n || yes.has(n.id) || no.has(n.id) || asked.has(n.id)) continue;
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
        if (!n || !yes.has(n.id) || seen.has(n.id)) return false;
        seen.add(n.id);
        return true;
      });
    },
    path(path) {
      judge([path]);
      return paths.get(path);
    },
    paths(list) {
      judge(list);
      return list.filter((path) => paths.get(path));
    },
  });
}

// The stores an ask reads: [{ …the part of door/brain.mjs, view, gate, order }]. A store
// that has no such line is not among them.
function openParts(ctx, args, names, opts) {
  const line = lineOf(args);
  const co = openStores(ctx, names, opts);
  const parts = [];
  try {
    for (const p of co.parts) {
      let view;
      try {
        // The line is judged before its graph is opened, by the read check of the store it
        // is in: a line the asker may not read is a line that store does not have
        // (graph/graph.mjs lineFor). Asked without a read: nothing is logged, so the
        // reader that is opened for the question holds no row and needs no close.
        const may = p.own ? ctx.may : openReader(p.store, p.who, ctx.now).may;
        view = graphOf(p.store, lineFor(may, line));
      } catch (err) {
        if (err instanceof OrchardError && err.code === 'UNKNOWN') continue;
        throw err;
      }
      parts.push({ ...p, view, gate: gateOf(p.filter), order: parts.length });
    }
  } catch (err) {
    co.close();
    throw err;
  }
  return { line, parts, close: co.close };
}

// Runs one ask over the stores and closes their readers, also after a refusal: the rows of
// the access logs of the other stores are written before the answer leaves.
function across(ctx, args, names, opts, run) {
  const co = openParts(ctx, args, names, opts);
  let out;
  try {
    out = run(co.parts, co.line);
  } finally {
    co.close();
  }
  return out;
}

const rowOf = (part, node) => ({ store: part.name, storeKind: part.kind, id: node.id, place: placeOf(node), path: node.path, kind: node.kind, name: node.name, line: node.line });

// ── search ───────────────────────────────────────────────────────────────────

// What a question holds: its words (small letters, without the signs around them) and its
// tags (#brand).
function wordsOf(q) {
  const tokens = q.split(/\s+/).filter(Boolean).slice(0, 12);
  const marks = [...new Set(tokens.filter((t) => t.startsWith('#') && t.length > 1).map((t) => t.toLowerCase()))];
  const plain = tokens.filter((t) => !t.startsWith('#'));
  const words = [...new Set(plain.map((t) => t.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter((t) => t.length >= 2))];
  return { phrase: plain.join(' '), words, marks };
}

// The search of ONE store, with that store's own ranking: [{ node, rank, why, at, text,
// tags }], the best first, and the number of readable rows that were left out.
function searchStore(part, find) {
  const { view } = part;
  const under = find.under;
  // --under and --not-under narrow the gate of the store, after its read check.
  const keep = folderKeep(foldersOf(under, 'under'), foldersOf(find.notUnder, 'not-under'));
  const gate = narrowed(part.gate, keep);
  const inside = (node) => !keep || keep(node.path);
  const rows = new Map();
  // 1. The pieces of the graph, by name, place, id, folder and tags. searchNodes passes
  //    everything through the gate before it ranks or counts.
  //    A search (find.byWords) also finds a piece by a word inside its name; the pieces a
  //    context starts at are found by whole names only.
  //    A search (find.byText) also finds a file by the words of its running text
  //    (graph/words.mjs), ranked under every match by name; where the words stand is
  //    worked out by the ask for the rows it hands back (lazyPlaces).
  //    Spreading along the links (Tier 3) is done below, after the notebook: its exact note
  //    names and #tags count as direct rows too (spread: false here).
  const got = searchNodes(view, gate, { q: find.q, tags: find.tags, under, notUnder: find.notUnder, limit: SEARCH_PER_STORE, byWords: find.byWords === true, byText: find.byText === true, lazyPlaces: true, spread: false });
  for (const r of got.rows) rows.set(r.node.id, { node: r.node, rank: r.rank, tier: r.tier || 2, coverage: r.coverage || 0, why: r.byText ? ['text'] : [r.byWord ? 'word of the name' : 'name', ...(r.inText ? ['text'] : [])], at: null, text: '', tags: r.tags, hit: r.hit || null, within: null });
  // 2. The notebook: a note by its name, a tag, a note that names the word as code, a word
  //    inside an office file. UNFILTERED until the gate below.
  const cands = new Map();
  const add = (node, rank, why, r, exact = false) => {
    if (!node || !inside(node)) return;
    const have = cands.get(node.id);
    if (!have) cands.set(node.id, { node, rank, exact, why: [why], at: r ? r.line : null, text: r ? r.text : '' });
    else {
      have.rank += rank;
      if (exact) have.exact = true;
      if (!have.why.includes(why)) have.why.push(why);
      if (!have.text && r) {
        have.text = r.text;
        have.at = r.line;
      }
    }
  };
  const named = (text, rank, exact = false) => {
    for (const ending of NOTE_ENDINGS) for (const n of view.byName(`${text}${ending}`)) if (n.kind === 'file') add(n, rank, 'note name', null, exact);
  };
  if (find.phrase) named(find.phrase, 950, true);
  // A note whose name is only ONE of several asked words carries only some of them: a weak
  // match that stands under a file whose text holds them all, as the help says.
  for (const w of find.words) if (w !== find.phrase.toLowerCase()) named(w, PART_RANK_MAX);
  let stopped = got.stopped === true;
  for (const key of [...find.words, ...find.marks]) {
    // The notes, office and media files that hold the word: walked behind the read check, never
    // cut before it (graph/alerts.mjs walkReadable): at most SEARCH_FILES readable ones.
    const walk = walkReadable(view, gate, view.refPaths(key).filter((path) => languageOf(path) === 'markdown' || isWordLanguage(languageOf(path))), SEARCH_FILES);
    if (walk.stopped) stopped = true;
    for (const path of walk.paths) {
      const language = languageOf(path);
      const reading = view.reading(path);
      if (!reading || reading.state !== 'read') continue;
      for (const r of reading.refs) {
        if (r.kind !== 'ref' || r.name.toLowerCase() !== key) continue;
        const id = view.idAt(path, r.from) || view.idAt(path, '');
        const node = id ? view.node(id) : null;
        const form = formOf(r);
        if (form === 'tag') add(node, 920, key, r, true);
        else if (isWordLanguage(language)) add(node, 60, 'word', r);
        else if (form === 'code') add(node, 40, 'names', r);
      }
    }
  }
  // The one read check of this store, before anything of the notebook is ranked or counted.
  const qTokens = codeSubTokens(find.q.replace(/#/g, ' '));
  const ok = new Set(gate.nodes([...cands.values()].map((c) => c.node)).map((n) => n.id));
  let direct = got.direct || 0; // rows found directly: those of the graph, and each new row of the notebook
  for (const c of cands.values()) {
    if (!ok.has(c.node.id)) continue;
    const have = rows.get(c.node.id);
    if (have) {
      have.rank += c.rank;
      if (c.exact) {
        have.tier = 1;
        have.coverage = 1;
      }
      for (const w of c.why) if (!have.why.includes(w)) have.why.push(w);
      have.at = c.at;
      have.text = c.text;
      continue;
    }
    const tags = tagsFor(view, c.node);
    if (find.tags.length && !hasTags(tags, find.tags)) continue;
    const docSet = new Set([...codeSubTokens(`${c.node.name || ''} ${c.node.path} ${c.text || ''}`), ...tags.flatMap((t) => codeSubTokens(t.replace(/^#/, '')))]);
    const cov = c.exact ? 1 : (qTokens.length ? qTokens.filter((t) => docSet.has(t)).length / qTokens.length : 0);
    rows.set(c.node.id, { ...c, tags, tier: c.exact ? 1 : 2, coverage: cov });
    direct += 1;
  }
  // 3. Tier 3 (graph/ask.mjs spreadAround): only for a search, and only when fewer than
  //    SPREAD_HITS rows of this store were found directly, the notebook's included. Every
  //    neighbour stands under every direct row of this store.
  if (find.byWords === true && find.q && rows.size && direct < SPREAD_HITS) {
    const lower = [...rows.values()].filter((r) => r.tier !== 1);
    const below = lower.length ? Math.min(...lower.map((r) => r.rank)) : SPREAD_MAX + 1;
    for (const s of spreadAround(view, gate, [...rows.values()], { inside, tags: find.tags, below })) {
      rows.set(s.node.id, { node: s.node, rank: s.rank, tier: 3, coverage: 0, why: ['link'], at: null, text: '', tags: s.tags, hit: null, within: null });
    }
  }
  const ranked = [...rows.values()].sort((a, b) => b.rank - a.rank || a.tier - b.tier || byText(a.node.path, b.node.path) || a.node.line - b.node.line || byText(a.node.id, b.node.id));
  // How sure this store is of its answer (0 to 1): 1 when it holds an exact (Tier 1) row,
  // else how many of the rare asked words its best row holds.
  const top = ranked[0];
  const storeConf = !top ? 0 : ranked.some((r) => r.tier === 1) ? 1 : Math.min(1, Math.max(got.storeConf || 0, top.coverage || 0));
  return { rows: ranked, storeConf, leftOut: got.leftOut, leftOutText: got.leftOutText || 0, stopped, words: got.words };
}

// The merged list: coverage-gated Reciprocal Rank Fusion (CRRF) across stores.
// Each store computes its scalar storeConf in [0, 1] behind its own read gate; The Brain
// merges by (0.3 + 0.7 * storeConf) / (20 + localRank) with Tier 1 exact hits pinned first.
function searchAll(parts, find) {
  const all = [];
  const stores = [];
  let leftOut = 0;
  let leftOutText = 0;
  let stopped = false;
  for (const part of parts) {
    const got = searchStore(part, find);
    leftOut += got.leftOut;
    leftOutText += got.leftOutText;
    if (got.stopped) stopped = true;
    // words: the state of the index of words of this store ('none': its text was not
    // searched; null: the text was not asked).
    stores.push({ store: part.name, storeKind: part.kind, found: got.rows.length + got.leftOut, words: got.words || null });
    const weight = 0.3 + 0.7 * (got.storeConf || 0);
    got.rows.forEach((r, i) => {
      const pos = i + 1;
      const rrfScore = weight / (20 + pos) + (r.tier === 1 ? 1.0 : 0);
      all.push({ part, pos, rrfScore, ...r });
    });
  }
  all.sort((a, b) => b.rrfScore - a.rrfScore || a.pos - b.pos || a.part.order - b.part.order);
  // stopped: a store held more candidates than one ask looks at; there may be more.
  return { all, stores, leftOut, leftOutText, stopped };
}

function findOf(args) {
  const q = typeof args.q === 'string' ? args.q.trim().slice(0, 400) : '';
  const tags = Array.isArray(args.tags) ? args.tags.filter((t) => typeof t === 'string' && t && t.length <= 200).slice(0, 12) : [];
  const under = foldersOf(args.under, 'under');
  const notUnder = foldersOf(args.notUnder, 'not-under');
  if (!q && !under.length) fail('USAGE', 'a search names what is looked for: words, a name, a place, a tag written #tag, or a folder with tags');
  return { q, tags, under, notUnder, byWords: true, byText: true, ...wordsOf(q) };
}

defineAsk('brain.search', {
  run(ctx, args) {
    const find = findOf(args);
    const limit = whole(args.limit, SEARCH_LIMIT, 500);
    return across(ctx, args, storeNames(args.store), {}, (parts, line) => {
      const got = searchAll(parts, find);
      const asked = askedWords(find.q);
      const rows = got.all.slice(0, limit).map((r) => {
        // Where the asked words stand in the text: the line (masked, judged now) and the
        // heading or function it belongs to. A line the notebook found is kept.
        const place = r.hit && !r.text ? placeOfHit(r.part.view, r.part.gate, r.hit, asked) : null;
        return { ...rowOf(r.part, r.node), sig: r.node.sig || '', tags: r.tags, rank: r.rank, pos: r.pos, why: r.why, at: place ? place.at : r.at, text: place ? place.text : r.text, within: place ? place.within : null };
      });
      // index: 'none' when a store that was looked through has no index of words (noIndex
      // names them): its text was not searched, and nothing is guessed.
      const states = got.stores.filter((s) => s.words);
      return { format: BRAIN_FORMAT, q: find.q, line, stores: got.stores, rows, leftOut: got.leftOut + Math.max(0, got.all.length - limit), leftOutText: got.leftOutText + got.all.slice(limit).filter((r) => r.why.includes('text')).length, stopped: got.stopped, index: weakest(states.map((s) => s.words)), noIndex: states.filter((s) => s.words === 'none').map((s) => s.store) };
    });
  },
});

// ── one thing, as a person names it, in all the stores of the ask ────────────

// text: a node id, a place (PATH::NAME), a path, the name of a note, or a name. Exactly one
// thing the asker may read must carry it; what the asker may not read is not there.
function findOne(parts, text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 4096) fail('USAGE', 'name the piece: its id (n_…), its place (PATH::NAME, or PATH for a file), the name of a note, or its name');
  const t = text.trim().replace(/\\/g, '/');
  const found = [];
  for (const part of parts) {
    const { view } = part;
    const nodes = [];
    if (isId(t, 'node')) nodes.push(view.node(t));
    else {
      const cut = t.indexOf('::');
      let id = null;
      if (cut > 0) id = view.idAt(t.slice(0, cut), t.slice(cut + 2)) || view.idAt(t.slice(0, cut), `#${t.slice(cut + 2)}`);
      else id = view.idAt(t, '') || view.idAt(`${t}.md`, '');
      if (id) nodes.push(view.node(id));
      else if (cut < 0) {
        for (const n of view.byName(t)) nodes.push(n);
        for (const ending of NOTE_ENDINGS) for (const n of view.byName(`${t}${ending}`)) if (n.kind === 'file') nodes.push(n);
      }
    }
    for (const n of part.gate.nodes(nodes.filter(Boolean))) found.push({ part, node: n });
  }
  if (!found.length) fail('UNKNOWN', `there is no piece, file or note "${t.slice(0, 120)}" that you may read in the stores that are open here`);
  if (found.length > 1) fail('USAGE', `${found.length} things carry the name "${t.slice(0, 80)}"; name one by its place, and its store with --in: ${found.slice(0, 8).map((f) => `${f.part.name}: ${placeOf(f.node)}`).join(', ')}${found.length > 8 ? ', …' : ''}`);
  return found[0];
}

// ── the links between stores ─────────────────────────────────────────────────

const linkOf = (fromPart, from, toPart, to, r, as) => ({ kind: 'names', how: 'inferred', rule: NAMES_RULE, from: rowOf(fromPart, from), to: rowOf(toPart, to), as, at: r.line, text: r.text });

// The links `names` of one thing: the notes that name it, and, when it is a note or a
// section of one, the pieces it names. others: only links that cross to another store.
// Both ends pass the gate of their own store before a link is made or counted.
function linksOfOne(parts, part, node, others) {
  const links = [];
  const seen = new Set();
  const push = (link) => {
    const key = `${link.from.id}\n${link.to.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push(link);
  };
  if (CODE_KINDS.has(node.kind) || node.kind === 'file') {
    for (const other of parts) {
      if (others && other === part) continue;
      const found = namingNotes(other.view, node, other === part, other.gate, null, { parts, home: part });
      const ok = new Set(other.gate.nodes(found.map((f) => f.node)).map((n) => n.id));
      for (const f of found) if (ok.has(f.node.id)) push(linkOf(other, f.node, part, node, f, f.name));
    }
  }
  const reading = part.view.reading(node.path);
  if (reading && reading.state === 'read' && reading.language === 'markdown') {
    const refs = node.kind === 'file' ? reading.refs : reading.refs.filter((r) => r.from === node.qual || r.from.startsWith(`${node.qual}/`));
    // A bare name is tied by the rule of graph/notes.mjs (noteTies): to the one piece of
    // that name in the stores of the ask, or to the one whose file the note names.
    const named = filesNamedBy(reading, node.path);
    for (const r of refs) {
      if (r.kind !== 'ref' || formOf(r) !== 'code') continue;
      for (const t of noteTies(parts, part, node.path, r.name, named).ties) {
        if (others && t.part === part) continue;
        push(linkOf(part, node, t.part, t.node, r, r.name));
      }
    }
  }
  return links;
}

// Every link between the stores of the ask: the notes of each store against the names of
// the other stores. more: the limit of notes looked through was reached in a store.
function linksBetween(parts, pairOnly) {
  const links = [];
  const seen = new Set();
  let more = false;
  for (const part of parts) {
    let scanned = 0;
    for (const path of part.view.files()) {
      if (languageOf(path) !== 'markdown') continue;
      if (scanned >= NOTES_SCAN) {
        more = true;
        break;
      }
      scanned += 1;
      const reading = part.view.reading(path);
      if (!reading || reading.state !== 'read') continue;
      // UNFILTERED: what the names of this note could stand for in the other stores.
      const cands = [];
      for (const r of reading.refs) {
        if (r.kind !== 'ref' || formOf(r) !== 'code') continue;
        for (const other of parts) {
          if (other === part || (pairOnly && !pairOnly(part, other))) continue;
          // Only whether the name stands for anything there: which pieces is asked below,
          // behind the gate of that store.
          if (codeTargets(other.view, r.name).length) cands.push({ r, other });
        }
      }
      if (!cands.length) continue;
      // The note first. A note the asker may not read gives no link and no count, and
      // nothing of the other store is asked for it.
      const froms = new Map();
      for (const c of cands) {
        const id = part.view.idAt(path, c.r.from) || part.view.idAt(path, '');
        c.from = id ? part.view.node(id) : null;
        if (c.from) froms.set(c.from.id, c.from);
      }
      const fromOk = new Set(part.gate.nodes([...froms.values()]).map((n) => n.id));
      const open = cands.filter((c) => c.from && fromOk.has(c.from.id));
      if (!open.length) continue;
      // The pieces the names stand for, each behind the gate of its own store, by the rule
      // of graph/notes.mjs (noteTies): a bare name that several pieces share and that the
      // note does not pick one of is tied to none.
      const named = filesNamedBy(reading, path);
      const tiesOf = new Map();
      for (const c of open) {
        if (!tiesOf.has(c.r.name)) tiesOf.set(c.r.name, noteTies(parts, part, path, c.r.name, named).ties);
        for (const to of tiesOf.get(c.r.name).filter((t) => t.part === c.other).map((t) => t.node).slice(0, NAMES_MAX)) {
          const key = `${c.from.id}\n${to.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          links.push(linkOf(part, c.from, c.other, to, c.r, c.r.name));
        }
      }
    }
  }
  links.sort((a, b) => byText(a.from.store, b.from.store) || byText(a.from.path, b.from.path) || a.at - b.at || byText(a.to.store, b.to.store) || byText(a.to.place, b.to.place));
  return { links, more };
}

defineAsk('brain.links', {
  run(ctx, args) {
    const names = storeNames(args.store);
    if (names.length > 2) fail('USAGE', 'the links between stores are asked for all stores, for one store, or between two');
    const limit = whole(args.limit, LINKS_MAX, LINKS_MAX);
    // One store named: its links with every other store of a normal search. Two: theirs.
    return across(ctx, args, names, { only: names.length === 2 }, (parts, line) => {
      const stores = parts.map((p) => ({ store: p.name, storeKind: p.kind }));
      const one = names.length === 1 ? parts.find((p) => p.name === names[0] || p.id === names[0]) || null : null;
      if (names.length === 1 && !one) return { format: BRAIN_FORMAT, line, stores: [], piece: null, links: [], leftOut: 0, more: false };
      if (args.piece !== undefined && args.piece !== null && args.piece !== '') {
        const { part, node } = findOne(one ? [one] : parts, args.piece);
        const links = linksOfOne(parts, part, node, true);
        return { format: BRAIN_FORMAT, line, stores, piece: rowOf(part, node), links: links.slice(0, limit), leftOut: Math.max(0, links.length - limit), more: false };
      }
      const got = linksBetween(parts, one ? (a, b) => a === one || b === one : null);
      return { format: BRAIN_FORMAT, line, stores, piece: null, links: got.links.slice(0, limit), leftOut: Math.max(0, got.links.length - limit), more: got.more };
    });
  },
});

// ── explain ──────────────────────────────────────────────────────────────────

defineAsk('brain.explain', {
  run(ctx, args) {
    const names = storeNames(args.store);
    if (names.length > 1) fail('USAGE', 'a piece is in one store: name one store');
    // The piece is looked for in the named store; its links are looked for in every store
    // of a normal search (and in the named one, also when it is archived).
    return across(ctx, args, names, { only: false }, (parts, line) => {
      const pool = names.length ? parts.filter((p) => p.name === names[0] || p.id === names[0]) : parts;
      const { part, node } = findOne(pool, args.piece);
      const links = linksOfOne(parts, part, node, false);
      const namedBy = links.filter((l) => l.to.id === node.id);
      const namesOut = links.filter((l) => l.from.id === node.id && l.to.id !== node.id);
      return {
        format: BRAIN_FORMAT,
        line,
        store: part.name,
        storeKind: part.kind,
        ...explainNode(part.view, part.gate, node),
        namedBy: namedBy.slice(0, LINKS_MAX),
        names: namesOut.slice(0, LINKS_MAX),
        linksLeftOut: Math.max(0, namedBy.length - LINKS_MAX) + Math.max(0, namesOut.length - LINKS_MAX),
      };
    });
  },
});

// ── context ──────────────────────────────────────────────────────────────────

// The names in a question that could be names of pieces: words of code, the longer first.
function namesIn(question) {
  const found = question.match(/[A-Za-z_$][A-Za-z0-9_$]{2,}/g) || [];
  return [...new Set(found)].sort((a, b) => b.length - a.length).slice(0, 12);
}

const modelEntry = (m) => ({ name: m.name, kind: m.kind, address: m.address });

// The pieces a context is built around: the named ones, else the best rows of a search for
// the names in the question, over all the stores of the ask. Everything behind the gates.
function seedsOf(parts, args) {
  const named = Array.isArray(args.pieces) ? args.pieces.filter((p) => typeof p === 'string' && p && p.length <= 4096).slice(0, SEEDS) : [];
  if (named.length) return named.map((name) => findOne(parts, name));
  const question = typeof args.question === 'string' ? args.question : '';
  const names = namesIn(question);
  if (!names.length) return [];
  const q = names.join(' ');
  return searchAll(parts, { q, tags: [], under: [], notUnder: [], ...wordsOf(q) }).all.slice(0, SEEDS).map((r) => ({ part: r.part, node: r.node }));
}

defineAsk('brain.context', {
  run(ctx, args) {
    const forModel = args.forModel === true;
    let model = null;
    if (forModel) {
      // The register first: with no model nothing is read and nothing is built.
      const pick = pickModel(ctx.store, typeof args.model === 'string' ? args.model : undefined);
      if (!pick.model) return { format: BRAIN_FORMAT, model: null, why: pick.why, names: pick.why === 'none' ? [] : pick.names };
      model = pick.model;
      if (!isLocalAddress(model.address)) fail('NOT_ALLOWED', `the model "${model.name}" is registered at an address that is not 127.0.0.1 or localhost: use over a real network is not part of this stage; calling a real model needs the owner's yes. Nothing was read for it and nothing was sent.`);
      // An outside model gets no notes and no graph data: the brain builds nothing for it.
      if (model.kind !== 'inside') return { format: BRAIN_FORMAT, model: modelEntry(model), outside: true };
    } else if (args.model !== undefined && args.model !== null) fail('USAGE', 'a model is named only by the command that hands the context to it (orchard ask)');
    if (!forModel && !(Array.isArray(args.pieces) && args.pieces.length)) fail('USAGE', 'a context is asked for one to eight pieces');
    const budget = Number.isSafeInteger(args.budget) ? Math.max(BUDGET_MIN, Math.min(args.budget, BUDGET_MAX)) : BUDGET_DEFAULT;
    return across(ctx, args, storeNames(args.store), {}, (parts, line) => {
      const seeds = seedsOf(parts, args);
      if (!seeds.length) return { format: BRAIN_FORMAT, model: model ? modelEntry(model) : null, outside: false, line, empty: true };
      // The asked pieces, store by store, in the order of the stores.
      const groups = [];
      for (const part of parts) {
        const nodes = [];
        for (const s of seeds) if (s.part === part && !nodes.includes(s.node)) nodes.push(s.node);
        if (nodes.length) groups.push({ part, nodes, head: `=== store ${part.name} (${part.kind}) ===\n` });
      }
      // ONE budget for all: the lines that name the stores are taken off first, the rest is
      // shared evenly between the stores that hold an asked piece.
      const room = budget * TOKEN_BYTES - groups.reduce((sum, g) => sum + size(g.head), 0);
      const share = Math.max(BUDGET_MIN, Math.floor(room / TOKEN_BYTES / groups.length));
      const texts = [];
      const stores = [];
      const pieces = [];
      const notes = [];
      const leftOut = { signatures: 0, bodies: 0, unranked: 0, notes: 0 };
      let files = 0;
      let rawBytes = 0;
      for (const g of groups) {
        const { part } = g;
        // The ask as this store sees it: its own key row and its own read check. With it the
        // notes of the other stores that name these pieces come into the context, each
        // through the read check of its own store (the hook of graph/notes.mjs).
        const ask = part.own ? ctx : { store: part.store, who: part.who, now: ctx.now, filter: part.filter };
        const made = contextFor(model, { store: part.store, view: part.view, gate: part.gate, nodes: g.nodes, budget: share, ask });
        texts.push(g.head, made.text.endsWith('\n') ? made.text : `${made.text}\n`);
        for (const p of made.pieces) pieces.push({ store: part.name, id: p.id, place: p.place, rank: p.rank, body: p.body });
        for (const n of made.notes || []) notes.push({ store: n.store, id: n.id, place: n.place, line: n.line, names: n.names });
        for (const key of Object.keys(leftOut)) leftOut[key] += Number.isSafeInteger(made.leftOut[key]) ? made.leftOut[key] : 0;
        files += made.files;
        rawBytes += made.rawBytes;
        stores.push({ store: part.name, storeKind: part.kind, asked: g.nodes.map((n) => rowOf(part, n)), pieces: made.pieces.length, notes: (made.notes || []).length, bytes: made.bytes });
      }
      const text = texts.join('');
      const bytes = size(text);
      return { format: BRAIN_FORMAT, model: model ? modelEntry(model) : null, outside: false, line, empty: false, stores, text, bytes, tokens: Math.ceil(bytes / TOKEN_BYTES), budget, pieces, notes, files, rawBytes, leftOut };
    });
  },
});

// ── the answer of a model, back through the access rules ─────────────────────

defineAsk('brain.answer', {
  run(ctx, args) {
    // A model that was taken out meanwhile: its answer is not taken.
    if (typeof args.model !== 'string' || !modelOf(ctx.store, args.model)) return { ok: false, why: 'model', sources: [] };
    const list = Array.isArray(args.sources) ? args.sources : [];
    if (!list.length || list.length > SOURCES_MAX) fail('USAGE', `an answer names its sources: one to ${SOURCES_MAX}`);
    if (!list.every((s) => s && typeof s === 'object' && typeof s.store === 'string' && s.store && s.store.length <= 200 && typeof s.id === 'string' && isId(s.id, 'node'))) fail('USAGE', 'a source is the id of a piece (n_…) and the name of its store');
    const names = [...new Set(list.map((s) => s.store))];
    return across(ctx, args, storeNames(names), { only: true }, (parts) => {
      const sources = [];
      let ok = true;
      for (const name of names) {
        const part = parts.find((p) => p.name === name);
        const ids = [...new Set(list.filter((s) => s.store === name).map((s) => s.id))];
        if (!part) {
          ok = false;
          continue;
        }
        const nodes = [];
        for (const id of ids) {
          const n = part.view.node(id);
          if (n) nodes.push(n);
          else ok = false;
        }
        const mine = part.gate.nodes(nodes);
        if (mine.length !== nodes.length) ok = false;
        for (const n of mine) sources.push({ store: part.name, id: n.id, place: placeOf(n) });
      }
      return { ok, why: ok ? null : 'sources', sources };
    });
  },
});
