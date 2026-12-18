// THE INDEX OF WORDS: the words of the running text of the files of a
// line, so that a search finds a file by what stands inside it, and says where.
//
// It is worked-out data like the rest of the graph: only graph/build.mjs writes it (through
// the door's derived writer), everything else reads it through the view of graph/graph.mjs,
// and deleting it and building it again gives the same answers. It never leaves the company.
//
// ── WHAT IS KEPT (format WORDS_FORMAT) ───────────────────────────────────────
//
//   g.wtext        content key              THE WORDS OF ONE CONTENT, once per content,
//                                           whatever its path and its line: every word with
//                                           the lines it stands on (packWords below)
//   g.text.<lk>    word                     the files of the line that hold the word: the
//                                           numbers of their file nodes, sorted
//   g.wat.<lk>     path                     [the content whose words are in g.text for this
//                                           path, the number of its file node]
//   g.wdirty.<lk>  path                     files whose words are not brought up yet
//   g.whead        line name                [WORDS_FORMAT]: this line has an index of words
//
//   The heading or the function a line belongs to is not kept a second time: the reading of
//   the file (g.read) has every piece with its first and last line, and the answer names the
//   innermost piece the line stands in.
//
// ── WHAT IS INDEXED ──────────────────────────────────────────────────────────
//
//   Every file of the line that the graph read as text (its state is 'read'): notes,
//   Markdown, code, plain text, whatever its ending. NOT: a hidden content (never read), a
//   file larger than graph.max_file_bytes, a binary file, a link (each of them is one node
//   that is found by its name only), and an office file (its words are in its reading
//   already, as before).
//   A WORD: a run of letters and digits of any script, in small letters, WORD_MIN to
//   WORD_MAX characters. A name written in one piece is also split where its case changes:
//   "findUserById" gives finduserbyid, find, user, by, id. Whole words only: no word stems.
//   A SECRET: the text is scanned again with the secret scanner of the store
//   (truth/secrets.mjs) before a word is taken, and every value it finds is replaced by the
//   mask. So a value is never a word of the index and never part of a line that is shown;
//   the mask itself is.
//   LIMITS, on purpose: of a line only its first LINE_SCAN characters are looked at (a
//   minified file is one long line); a file gives at most FILE_WORDS different words (the
//   first ones; the row says `more`); for one word of one file the first WORD_LINES lines
//   are kept (the RANK of "how near together" is worked out from those; the LINE an answer
//   shows is worked out from the text itself and is exact). A word past WORD_MAX characters
//   (a hash, a blob of base64) is no word.
//
// ── THE SEARCH (textSearch) ──────────────────────────────────────────────────
//
//   Every asked word must stand in the same file. The files that may hold them all come
//   from g.text (candidates, unfiltered, never shown and never counted); they are walked in
//   batches, each batch passes the gate (THE ONE READ CHECK, logged) and only then the words
//   of a file are opened and looked at. A content that is hidden NOW gives nothing, whatever
//   the index says (the view judges it at the moment of the answer). The walk ends at
//   TEXT_FILES readable files or TEXT_SCAN candidates and says `stopped` then.
//   THE RANK of a place in the text, as found here, is TEXT_RANK (10) plus up to 15 for how
//   near together the asked words stand (the same line 15, within 2 lines 10, within 10
//   lines 6, within 50 lines 3). The rank a search hands back is worked out again by
//   graph/ask.mjs searchNodes (BM25F over the rows that passed the gate); this one is used
//   there only when no row has a score. What stays true there: an exact name stands above
//   every place in the text, and a name that carries only SOME of the words of a question
//   of several words stands under a file whose text holds them ALL. The order of equal
//   ranks is by path, so the same question gives the same order.
//
//   THE LOOSE SEARCH (looseTextSearch, search --loose): ANY asked word may stand in the file.
//   The candidates of each word are walked on their own, behind the same gate and with the
//   same bounds for each word; a hit says which of the asked words its text holds. How rare
//   a word is, and so the rank, is worked out by graph/ask.mjs over the hits only.

import { decode, encode } from '../base/enc.mjs';
import { squeeze, unsqueeze } from '../storage/codec.mjs';
import { MASK, scanSecrets } from '../truth/secrets.mjs';

export const WORDS_FORMAT = 1;
export const WORD_MIN = 2;
export const WORD_MAX = 40;
export const LINE_SCAN = 2000; // characters of one line that are looked at
export const FILE_WORDS = 20000; // different words kept of one file
export const WORD_LINES = 32; // lines kept for one word of one file
export const ASKED_MAX = 12; // words of one question
export const TEXT_FILES = 300; // readable files one search keeps
export const TEXT_SCAN = 5000; // candidate files one search looks at
export const TEXT_RANK = 10;
export const NEAR_MAX = 15;
export const SNIPPET_MAX = 160;
const TEXT_BATCH = 50;

// ── the text of a content, with every secret masked ──────────────────────────

// The text of the bytes of a text file with every value the secret scanner finds replaced
// by the mask. A value that runs over several lines keeps its line ends, so that every line
// of the masked text has the number it has in the file.
export function maskedText(bytes) {
  let findings = [];
  try {
    findings = scanSecrets(bytes, { force: true });
  } catch {
    // A text the scanner cannot read is not indexed and not shown at all.
    return '';
  }
  if (!findings.length) return bytes.toString('utf8');
  const parts = [];
  let at = 0;
  for (const f of findings) {
    let ends = 0;
    for (let i = f.start; i < f.end; i += 1) if (bytes[i] === 10) ends += 1;
    parts.push(bytes.subarray(at, f.start), Buffer.from(MASK + '\n'.repeat(ends), 'latin1'));
    at = f.end;
  }
  parts.push(bytes.subarray(at));
  return Buffer.concat(parts).toString('utf8');
}

// ── words ────────────────────────────────────────────────────────────────────

const RUN = /[\p{L}\p{N}]+/gu;
const CASE_CHANGE = /[\p{Ll}\p{N}]\p{Lu}|\p{Lu}\p{Lu}\p{Ll}/u;

// The words of a piece of text (one line, or a question), each once, in the order found.
export function wordsOfLine(line) {
  const out = new Set();
  const add = (word) => {
    if (word.length >= WORD_MIN && word.length <= WORD_MAX) out.add(word);
  };
  for (const m of String(line).matchAll(RUN)) {
    const run = m[0];
    if (run.length > WORD_MAX * 4) continue;
    add(run.toLowerCase());
    if (CASE_CHANGE.test(run)) {
      const split = run.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2');
      for (const part of split.split(' ')) add(part.toLowerCase());
    }
  }
  return [...out];
}

// The words a question asks the text for: those of its plain tokens (no #tag), at most
// ASKED_MAX.
export function askedWords(q) {
  const plain = String(q || '').split(/\s+/).filter((t) => t && !t.startsWith('#')).join(' ');
  return wordsOfLine(plain).slice(0, ASKED_MAX);
}

// Code-aware sub-token splitter for BM25F scoring: splits PATH::NAME, paths,
// snake_case, kebab-case, and camelCase/PascalCase into deduplicated lowercase tokens.
export function codeSubTokens(text) {
  if (!text) return [];
  const out = new Set();
  const add = (w) => {
    if (w.length >= WORD_MIN && w.length <= WORD_MAX) out.add(w);
  };
  const rawParts = String(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  for (const raw of rawParts) {
    if (raw.length > WORD_MAX * 4) continue;
    add(raw.toLowerCase());
    if (CASE_CHANGE.test(raw)) {
      const split = raw.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2');
      for (const part of split.split(' ')) add(part.toLowerCase());
    }
  }
  return [...out];
}

// Local BM25 IDF over a store's gated document count N and document frequency df.
export function bm25Idf(N, df) {
  const n = Math.max(1, N);
  return Math.log(1 + (n - df + 0.5) / (df + 0.5));
}

// The words of a whole text: { words: Map word -> [line, …] (ascending, at most WORD_LINES),
// more: words were left out (FILE_WORDS), cut: the lines that were longer than LINE_SCAN }.
export function wordsOfText(text) {
  const words = new Map();
  let more = false;
  let cut = 0;
  let lineNo = 0;
  const source = String(text);
  for (let p = 0; p <= source.length; ) {
    let e = source.indexOf('\n', p);
    if (e < 0) e = source.length;
    lineNo += 1;
    if (e - p > LINE_SCAN) cut += 1;
    if (e > p) {
      for (const word of wordsOfLine(source.slice(p, Math.min(e, p + LINE_SCAN)))) {
        let lines = words.get(word);
        if (!lines) {
          if (words.size >= FILE_WORDS) {
            more = true;
            continue;
          }
          lines = [];
          words.set(word, lines);
        }
        if (lines.length < WORD_LINES) lines.push(lineNo);
      }
    }
    p = e + 1;
  }
  return { words, more, cut };
}

// The words of the bytes of a text file, masked first.
export function wordsOfBytes(bytes) {
  return wordsOfText(maskedText(bytes));
}

// ── the stored form of the words of one content ──────────────────────────────
//
// One value of the fixed encoding, squeezed, behind one byte that says how:
//   [WORDS_FORMAT, more (0 | 1), cut, [word, …] (sorted), [n, first line, step, step, …, n, …]]
// The lines of a word are kept as its first line and the steps to the next ones.

export function packWords(got) {
  const names = [...got.words.keys()].sort();
  const lines = [];
  for (const word of names) {
    const list = got.words.get(word);
    lines.push(list.length);
    let last = 0;
    for (const n of list) {
      lines.push(n - last);
      last = n;
    }
  }
  const sq = squeeze(encode([WORDS_FORMAT, got.more ? 1 : 0, got.cut || 0, names, lines]), 'quick');
  return Buffer.concat([Buffer.from([sq.codec]), sq.data]);
}

// -> { words: Map word -> [line], more, cut }, or null for bytes of another format.
export function unpackWords(bytes) {
  try {
    const v = decode(unsqueeze(bytes[0], bytes.subarray(1), null));
    if (!Array.isArray(v) || v[0] !== WORDS_FORMAT || !Array.isArray(v[3]) || !Array.isArray(v[4])) return null;
    const words = new Map();
    let at = 0;
    for (const word of v[3]) {
      const n = v[4][at];
      at += 1;
      const list = [];
      let last = 0;
      for (let i = 0; i < n; i += 1) {
        last += v[4][at + i];
        list.push(last);
      }
      at += n;
      words.set(word, list);
    }
    return { words, more: v[1] === 1, cut: v[2] };
  } catch {
    return null;
  }
}

// The file numbers of one word (g.text): sorted whole numbers, kept as the first one and
// the steps to the next ones; a long list is squeezed.
export function packNumbers(numbers) {
  const steps = [];
  let last = 0;
  for (const n of numbers) {
    steps.push(n - last);
    last = n;
  }
  const raw = encode(steps);
  const sq = raw.length >= 200 ? squeeze(raw, 'quick') : { codec: 0, data: raw };
  return Buffer.concat([Buffer.from([sq.codec]), sq.data]);
}

export function unpackNumbers(bytes) {
  try {
    const out = [];
    let last = 0;
    for (const step of decode(unsqueeze(bytes[0], bytes.subarray(1), null))) {
      last += step;
      out.push(last);
    }
    return out;
  } catch {
    return [];
  }
}

// ── the search ───────────────────────────────────────────────────────────────

// The smallest stretch of lines that holds every word: { line (where it starts), span (how
// many lines lie between its first and its last word) }. lists: one list of lines per word.
export function nearest(lists) {
  if (lists.length === 1) return { line: lists[0][0], span: 0 };
  const all = [];
  lists.forEach((list, w) => {
    for (const line of list) all.push([line, w]);
  });
  all.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const have = new Array(lists.length).fill(0);
  let missing = lists.length;
  let best = null;
  let lo = 0;
  for (let hi = 0; hi < all.length; hi += 1) {
    if (have[all[hi][1]] === 0) missing -= 1;
    have[all[hi][1]] += 1;
    while (missing === 0) {
      const span = all[hi][0] - all[lo][0];
      if (!best || span < best.span) best = { line: all[lo][0], span };
      have[all[lo][1]] -= 1;
      if (have[all[lo][1]] === 0) missing += 1;
      lo += 1;
    }
  }
  return best;
}

export const nearBonus = (span) => (span === 0 ? NEAR_MAX : span <= 2 ? 10 : span <= 10 ? 6 : span <= 50 ? 3 : 0);

// A node AT A GLANCE for the read check (graph/graph.mjs glimpse): what the read check
// looks at is there, the rest is decoded only when it is asked for, so a node the asker may
// not read costs no decoding. A view without glimpse (a view made by hand) gives the node.
export function glimpseOf(view, id) {
  return typeof view.glimpse === 'function' ? view.glimpse(id) : view.node(id);
}

// THE FILES WHOSE TEXT HOLDS EVERY ASKED WORD.
//   view   the view of a line (graph/graph.mjs)
//   gate   the one read check of the ask
//   words  askedWords(q)
//   keep   a further cut by the node of the file (a folder, only notes), before the gate
// -> { state: 'ready' | 'partial' | 'none' (view.wordState()),
//      hits: [{ node (the file), line, span, rank, lines: [the lines of the first word] }],
//      stopped }
// state 'none': this line has no index of words; nothing was looked at and nothing is
// guessed. Every hit passed the gate before its words were opened.
// ── the words read out of an office or media file ────────────────────────────
//
// An office file, a picture, a film, a sound or a subtitle file has no running text in the
// index of words above (its content is a container or a binary). Its reader gives its
// words as refs, one per word (graph/reader/office-text.mjs), and the graph keeps, for
// every word, the files that hold it (view.refPaths). readWordSearch finds the files whose
// reading holds EVERY asked word, behind the same read check as textSearch (a glance
// first: a file the asker may not read is never decoded, never counted): at most
// READ_WORD_FILES files, ranked like a text hit (TEXT_RANK). isWordPath(path) says whether
// a path is such a file (graph/reader/index.mjs: isWordLanguage of its language).
//   -> { hits: [{ node (the file), line, span, rank, ref: { from, text } }], stopped }
export const READ_WORD_FILES = 200;
const READ_WORD_BATCH = 50;
export function readWordSearch(view, gate, words, keep = () => true, isWordPath = () => false) {
  if (!words.length || typeof view.refPaths !== 'function') return { hits: [], stopped: false };
  let paths = null;
  for (const w of words) {
    const these = new Set(view.refPaths(w).filter(isWordPath));
    paths = paths === null ? these : new Set([...paths].filter((p) => these.has(p)));
    if (!paths.size) return { hits: [], stopped: false };
  }
  const list = [...paths].sort();
  const hits = [];
  let at = 0;
  while (at < list.length && hits.length < READ_WORD_FILES) {
    const batch = [];
    for (const path of list.slice(at, at + READ_WORD_BATCH)) {
      const id = view.idAt(path, '');
      const n = id ? glimpseOf(view, id) : null;
      if (n && keep(n)) batch.push(n);
    }
    at += READ_WORD_BATCH;
    for (const glanced of gate.nodes(batch)) {
      if (hits.length >= READ_WORD_FILES) break;
      const node = view.node(glanced.id);
      const reading = node ? view.reading(node.path) : null;
      if (!reading || (reading.state && reading.state !== 'read')) continue;
      const ref = reading.refs.find((r) => r.kind === 'ref' && r.name.toLowerCase() === words[0]);
      if (ref) hits.push({ node, line: ref.line, span: 0, rank: TEXT_RANK, ref: { from: ref.from, text: ref.text } });
    }
  }
  return { hits, stopped: at < list.length };
}

export function textSearch(view, gate, words, keep = () => true) {
  const state = view.wordState();
  if (state === 'none' || !words.length) return { state, hits: [], stopped: false };
  const got = view.textFiles(words, TEXT_SCAN);
  let stopped = got.stopped === true;
  const hits = [];
  let at = 0;
  while (at < got.ids.length && hits.length < TEXT_FILES) {
    const batch = [];
    for (const id of got.ids.slice(at, at + TEXT_BATCH)) {
      // At a glance (graph/graph.mjs glimpse): a file the asker may not read is never decoded.
      const n = glimpseOf(view, id);
      if (n && keep(n)) batch.push(n);
    }
    at += TEXT_BATCH;
    for (const glanced of gate.nodes(batch)) {
      const node = view.node(glanced.id);
      // The index of words names file nodes only (graph/graph.mjs textFiles).
      if (!node || node.kind !== 'file') continue;
      if (hits.length >= TEXT_FILES) {
        stopped = true;
        break;
      }
      // Judged now: a content that was hidden since the index was built gives nothing.
      const kept = view.textOf(node.path);
      if (!kept) continue;
      const lists = words.map((w) => kept.words.get(w));
      if (lists.some((list) => !list || !list.length)) continue;
      const best = nearest(lists);
      hits.push({ node, line: best.line, span: best.span, rank: TEXT_RANK + nearBonus(best.span), lines: lists[0].slice(0, 5) });
    }
  }
  if (at < got.ids.length) stopped = true;
  return { state, hits, stopped };
}

// THE FILES WHOSE TEXT HOLDS ANY OF THE ASKED WORDS (search --loose).
//   the same arguments as textSearch
// -> { state, hits: [{ node (the file), holds: [the asked words its text holds, in the
//      order asked], line, span, near (nearBonus of the span of those words), lines }],
//      stopped }
// The candidates of EACH word (g.text) are walked on their own, with the bounds of the strict
// search for each word: at most TEXT_SCAN candidates looked at, at most TEXT_FILES readable
// files kept. Each batch passes the gate (THE ONE READ CHECK) before the words of a file are
// opened; a content hidden NOW gives nothing. So every hit, and every word a hit is said to
// hold, comes from a file the asker may read; nothing of another file is kept or counted.
// stopped: a word had more candidates, or more readable files, than one search looks at.
export function looseTextSearch(view, gate, words, keep = () => true) {
  const state = view.wordState();
  if (state === 'none' || !words.length) return { state, hits: [], stopped: false };
  let stopped = false;
  const seen = new Map(); // id -> hit | null (null: read, holds nothing now)
  const judged = new Set(); // ids that went through the gate (or were left out by keep)
  for (const word of words) {
    const got = view.textFiles([word], TEXT_SCAN);
    if (got.stopped) stopped = true;
    let kept = 0;
    let at = 0;
    while (at < got.ids.length && kept < TEXT_FILES) {
      const batch = [];
      for (const id of got.ids.slice(at, at + TEXT_BATCH)) {
        if (seen.has(id)) {
          if (seen.get(id) && seen.get(id).holds.includes(word)) kept += 1;
          continue;
        }
        if (judged.has(id)) continue;
        judged.add(id);
        const n = glimpseOf(view, id);
        if (n && keep(n)) batch.push(n);
      }
      at += TEXT_BATCH;
      for (const glanced of gate.nodes(batch)) {
        const node = view.node(glanced.id);
        if (!node || node.kind !== 'file') continue;
        // Judged now: a content that was hidden since the index was built gives nothing.
        const text = view.textOf(node.path);
        const lists = [];
        const holds = [];
        if (text) {
          for (const w of words) {
            const list = text.words.get(w);
            if (list && list.length) {
              holds.push(w);
              lists.push(list);
            }
          }
        }
        if (!holds.length) {
          seen.set(node.id, null);
          continue;
        }
        const best = nearest(lists);
        seen.set(node.id, { node, holds, line: best.line, span: best.span, near: nearBonus(best.span), lines: lists[0].slice(0, 5) });
        if (holds.includes(word)) kept += 1;
      }
    }
    if (at < got.ids.length) stopped = true;
  }
  return { state, hits: [...seen.values()].filter(Boolean), stopped };
}

// A short piece of a line around the first asked word that stands in it.
export function snippetOf(text, words) {
  const line = String(text).replace(/\s+/g, ' ').trim();
  if (line.length <= SNIPPET_MAX) return line;
  const low = line.toLowerCase();
  let first = -1;
  for (const w of words) {
    const k = low.indexOf(w);
    if (k >= 0 && (first < 0 || k < first)) first = k;
  }
  const from = Math.max(0, Math.min(first < 0 ? 0 : first - 50, line.length - SNIPPET_MAX));
  return `${from > 0 ? '…' : ''}${line.slice(from, from + SNIPPET_MAX)}${from + SNIPPET_MAX < line.length ? '…' : ''}`;
}

// What an answer says about one hit: the line as written (masked, cut short) and the piece
// the line stands in (the heading of a note, the function of a code file), when the asker
// may read it. null when the content cannot be shown now (it was hidden meanwhile).
//   -> { at, text, within: { id, place, kind, name, line } | null }
// The index keeps only the first WORD_LINES lines of a word, so the place is worked out
// again here from the text itself (masked, read now): the first stretch of lines in which
// the asked words stand nearest together. So the line that is shown is exact, also for a
// word that stands on hundreds of lines.
export function placeOfHit(view, gate, hit, words) {
  // A hit among the words read out of an office or media file (readWordSearch): its line
  // and its masked text are those of the ref; its content is not text to look into.
  if (hit.ref) {
    let within = null;
    const id = hit.ref.from ? view.idAt(hit.node.path, hit.ref.from) : null;
    const node = id ? view.node(id) : null;
    if (node && gate.nodes([node]).length) within = { id: node.id, place: `${node.path}::${node.qual}`, kind: node.kind, name: node.name, line: node.line };
    return { at: hit.line, text: snippetOf(hit.ref.text, words), within };
  }
  const path = hit.node.path;
  const text = view.textFull(path);
  if (text === null) return null;
  const all = text.split('\n');
  const lists = words.map(() => []);
  // The first line where the asked words stand next to each other in the order they were
  // asked ("conflict write" in `name: 'conflict write'`): it is shown before another line
  // that only holds them all.
  const phrase = words.length > 1 ? ` ${words.join(' ')} ` : null;
  let phraseAt = 0;
  for (let i = 0; i < all.length; i += 1) {
    const part = all[i].length > LINE_SCAN ? all[i].slice(0, LINE_SCAN) : all[i];
    const low = part.toLowerCase();
    if (!words.some((w) => low.includes(w))) continue;
    const have = new Set(wordsOfLine(part));
    words.forEach((w, k) => {
      if (have.has(w)) lists[k].push(i + 1);
    });
    if (phrase && !phraseAt && ` ${low.replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(phrase)) phraseAt = i + 1;
  }
  const at = phraseAt || (lists.length && lists.every((list) => list.length) ? nearest(lists).line : hit.line);
  const lines = new Map([[at, (all[at - 1] || '').slice(0, LINE_SCAN).replace(/\r$/, '')]]);
  hit = { ...hit, line: at };
  let within = null;
  const reading = view.reading(path);
  let best = null;
  for (const p of reading ? reading.pieces : []) {
    if (p.kind === 'file' || p.line > hit.line || p.endLine < hit.line) continue;
    if (!best || p.line > best.line || (p.line === best.line && p.endLine < best.endLine)) best = p;
  }
  if (best) {
    const id = view.idAt(path, best.qual);
    const node = id ? view.node(id) : null;
    if (node && gate.nodes([node]).length) within = { id: node.id, place: `${node.path}::${node.qual}`, kind: node.kind, name: node.name, line: node.line };
  }
  return { at: hit.line, text: snippetOf(lines.get(hit.line) || '', words), within };
}

// What a person is told when the limit cut places in the text (they stand under every
// match by name, so a question of many words can push them out of the answer).
export const LEFT_TEXT = (n) => `${n} of what was left out ${n === 1 ? 'is a place' : 'are places'} in the text of a file (a name that matches stands above them). Raise --limit to see them, or ask with fewer words.`;

// What a person is told when a line has no index of words, or not all of it.
export const NO_WORDS = 'This store has no index of words for this line yet, so the text inside the files was not searched (only names). Build it once: orchard graph build';
export const PART_WORDS = 'The index of words of this line is not complete yet: some files wait. There may be more in the text. Run: orchard graph build';
