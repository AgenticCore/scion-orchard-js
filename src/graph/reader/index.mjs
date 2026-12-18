// The front of the reader: which reader reads a path, the one call that
// reads a file, and the stored form of a reading.
//
//   READERS                 the readers, one entry per language: { LANGUAGE, EXTENSIONS, read }
//   languageOf(path)        -> the language of a path ("python") or null when no reader takes it
//   readText(path, text)    -> { language, pieces, refs, keys, problems }   NEVER throws
//   READING_FORMAT          1
//   encodeReading(reading)  -> bytes (the fixed encoding of src/base/enc.mjs)
//   decodeReading(bytes)    -> the reading, or null when the bytes are not a reading of format 1
//
// A reader is a file of this folder: src/graph/reader/<language>.mjs with
//   export const LANGUAGE = 'python';
//   export const EXTENSIONS = ['.py'];          lower case, with the dot
//   export function read(text, { path }) -> { pieces, refs, keys, problems }
// written with the tools of ./tokens.mjs (read its header first: it holds the shapes of a
// piece and of a ref, and the rules every reader keeps).
//
// TO ADD A LANGUAGE: one import in the marked block and one entry in READERS. Nothing else
// in this file changes. Two readers may not take the same extension: the first in the
// list wins.
//
// What readText does around a reader:
// - A path no reader takes gives one piece of the kind `file` and no problem.
// - A reader that throws all the same (it must not) gives the piece of the kind `file` and
//   one problem. One bad file never stops a read.
// - A reading that takes more steps than a file of its size may take (the bound on the
//   work, reader/tokens.mjs) is given up: the piece of the kind `file` and one problem. One
//   file never stalls a read. The steps are counted, never timed.
// - What a reader hands back is checked field by field and made safe to encode: a piece or
//   a ref of an unknown kind or with a broken field is left out and named in a problem;
//   texts are cut (evidence at most 200 characters); there is exactly one `file` piece.
//
// A reading holds no source text: names, offsets, hashes, signatures and one line of
// evidence per ref. It is kept once per content (the map g.read of the derived store),
// whatever the path, so `language` is part of it and the path is not.
//
// The reader never asks whether a content is hidden, too large or not text: the build of
// the graph (src/graph/build.mjs) decides what is handed to it.

import { encode, decode } from '../../base/enc.mjs';
import { collector, clip, endWork, startWork, workOver, EVIDENCE_MAX, SIG_MAX, WORK_PER_CHAR } from './tokens.mjs';
import * as javascript from './javascript.mjs';
import * as python from './python.mjs';
// ── FURTHER READERS: add your import below this line ─────────────────────────
import * as go from './go.mjs';
import * as java from './java.mjs';
import * as csharp from './csharp.mjs';
import * as rust from './rust.mjs';
import * as ruby from './ruby.mjs';
import * as markdown from './markdown.mjs';
import * as yaml from './yaml.mjs';
import * as json from './json.mjs';
import * as html from './html.mjs';
import * as css from './css.mjs';
import * as officeText from './office-text.mjs';
import * as mediaText from './media-text.mjs';
// ── end of the imports of further readers ────────────────────────────────────

// 2 (2026-11-30): a JSON or YAML file gives the keys of its first level only. A graph that
// was built with format 1 is built again from the files, by itself, at the next build.
export const READING_FORMAT = 2;

export const READERS = [
  javascript,
  javascript.TYPESCRIPT,
  python,
  // ── FURTHER READERS: add your entry below this line (go, java, …) ──────────
  go,
  java,
  csharp,
  rust,
  ruby,
  markdown,
  yaml,
  json,
  html,
  css,
  officeText,
  mediaText,
  // ── end of the entries of further readers ──────────────────────────────────
];

export const PIECE_KINDS = Object.freeze(['function', 'class', 'method', 'variable', 'type', 'key', 'heading', 'selector', 'element', 'route', 'table', 'file']);
export const REF_KINDS = Object.freeze(['import', 'call', 'ref', 'extends', 'http-call', 'route', 'sql', 'table', 'event-emit', 'event-on', 'key-read', 'key-write', 'middleware']);

const NAME_MAX = 200;
const QUAL_MAX = 400;
const KEYS_MAX = 500;

let byExtension = null;

function readerOf(path) {
  if (!byExtension) {
    byExtension = new Map();
    for (const reader of READERS) {
      for (const ext of reader.EXTENSIONS) if (!byExtension.has(ext)) byExtension.set(ext, reader);
    }
  }
  const base = String(path).split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  return byExtension.get(base.slice(dot).toLowerCase()) || null;
}

// A READER THAT GETS BYTES. A file that is not text (an office file: a zip
// container; a picture, film or sound file: graph/media.mjs) is handed to its reader as bytes when the reader exports
//   fromBytes(bytes, { path }) -> text      and      MAX_BYTES (the largest file it takes)
// The text it gives (for an office file: its words, already masked) is then read by
// readText like every other text, so the offsets of the pieces are offsets in THAT text.
// The build of the graph asks readsBytes(path) before it decides that a file is not text.
//   readsBytes(path)          -> true when the reader of this path takes bytes
//   bytesLimitOf(path)        -> the largest file such a reader takes, or 0
//   textOfBytes(path, bytes)  -> the text; '' when the reader broke (it must not). NEVER throws
export function readsBytes(path) {
  const reader = typeof path === 'string' ? readerOf(path) : null;
  return Boolean(reader && typeof reader.fromBytes === 'function');
}

export function bytesLimitOf(path) {
  const reader = typeof path === 'string' ? readerOf(path) : null;
  return reader && typeof reader.fromBytes === 'function' && Number.isSafeInteger(reader.MAX_BYTES) ? reader.MAX_BYTES : 0;
}

export function textOfBytes(path, bytes) {
  try {
    const reader = readerOf(path);
    const text = reader && typeof reader.fromBytes === 'function' ? reader.fromBytes(bytes, { path }) : '';
    return typeof text === 'string' ? text.toWellFormed() : '';
  } catch {
    return '';
  }
}

// THE READINGS OF WORDS: the languages whose reader gives the words of a file that is
// not text (an office file, a picture, film, sound or subtitle file) as refs, one per
// word. Search finds such a file by those refs; the plain index of words over the content
// leaves it out (its content is a container or a binary, not the words).
export const WORD_LANGUAGES = Object.freeze(['office', 'media']);
export const isWordLanguage = (language) => WORD_LANGUAGES.includes(language);

export function languageOf(path) {
  const reader = typeof path === 'string' ? readerOf(path) : null;
  return reader ? reader.LANGUAGE : null;
}

// ── making a reading safe ────────────────────────────────────────────────────

const str = (v, max) => (typeof v === 'string' ? clip(v.toWellFormed(), max) : null);
const whole = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

function tidyPiece(p) {
  if (!p || typeof p !== 'object' || !PIECE_KINDS.includes(p.kind)) return null;
  const name = str(p.name, NAME_MAX);
  const qual = str(p.qual, QUAL_MAX);
  const start = whole(p.start);
  const end = whole(p.end);
  const line = whole(p.line);
  const endLine = whole(p.endLine);
  if (name === null || qual === null || start === null || end === null || line === null || endLine === null) return null;
  if (end < start || line < 1 || endLine < line) return null;
  if (!(p.body instanceof Uint8Array) || p.body.length !== 32) return null;
  if (p.kind !== 'file' && qual === '') return null;
  return {
    kind: p.kind,
    name,
    qual,
    parent: typeof p.parent === 'string' && p.parent !== '' ? str(p.parent, QUAL_MAX) : null,
    start,
    end,
    line,
    endLine,
    sig: str(p.sig, SIG_MAX + 20) || '',
    body: Buffer.from(p.body),
    exported: p.exported === true,
  };
}

function tidyRef(r) {
  if (!r || typeof r !== 'object' || !REF_KINDS.includes(r.kind)) return null;
  const name = str(r.name, NAME_MAX);
  const line = whole(r.line);
  if (name === null || line === null || line < 1) return null;
  if (name === '' && r.kind !== 'import') return null;
  const opt = (v, max) => (typeof v === 'string' && v !== '' ? str(v, max) : null);
  return {
    kind: r.kind,
    from: str(r.from, QUAL_MAX) || '',
    name,
    module: typeof r.module === 'string' ? str(r.module, QUAL_MAX) : null,
    line,
    text: str(r.text, EVIDENCE_MAX) || '',
    as: opt(r.as, NAME_MAX),
    on: opt(r.on, NAME_MAX),
    re: r.re === true,
  };
}

// The keys at the top of a file (Markdown): texts, whole numbers, yes and no, lists and
// maps of them. Anything else becomes its text, so that the reading can always be encoded.
function tidyKeys(v, depth, count) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string') return clip(v.toWellFormed(), 2000);
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isSafeInteger(v) ? v : String(v);
  if (depth >= 8) return null;
  if (Array.isArray(v)) return v.slice(0, KEYS_MAX).map((item) => tidyKeys(item, depth + 1, count));
  if (typeof v === 'object' && !(v instanceof Uint8Array)) {
    const out = new Map();
    for (const k of Object.keys(v)) {
      if (count.n >= KEYS_MAX) break;
      count.n += 1;
      out.set(clip(k.toWellFormed(), NAME_MAX), tidyKeys(v[k], depth + 1, count));
    }
    return Object.fromEntries(out);
  }
  return clip(String(v), NAME_MAX);
}

const GIVEN_UP = `reading this file takes more work than a file of its size may take (${WORK_PER_CHAR} steps for each character); it is kept as one piece`;

function fileOnly(path, text, problem) {
  const c = collector(text, path);
  if (problem) c.problem(0, problem);
  return c.done();
}

function tidy(language, path, text, got) {
  const problems = [];
  const say = (line, what) => {
    if (problems.length < 60) problems.push({ line, what: clip(String(what).toWellFormed(), EVIDENCE_MAX) });
  };
  const pieces = [];
  let file = null;
  let bad = 0;
  for (const p of Array.isArray(got && got.pieces) ? got.pieces : []) {
    const piece = tidyPiece(p);
    if (!piece) bad += 1;
    else if (piece.kind === 'file') file = file || piece;
    else pieces.push(piece);
  }
  if (!file) file = tidyPiece(fileOnly(path, text, null).pieces[0]);
  file.qual = '';
  file.parent = null;
  const refs = [];
  for (const r of Array.isArray(got && got.refs) ? got.refs : []) {
    const ref = tidyRef(r);
    if (!ref) bad += 1;
    else refs.push(ref);
  }
  for (const p of Array.isArray(got && got.problems) ? got.problems : []) {
    if (p && typeof p === 'object' && typeof p.what === 'string') say(whole(p.line) || 1, p.what);
  }
  if (bad > 0) say(1, `the reader handed back ${bad} pieces or refs that do not have the fixed shape; they are left out`);
  const keys = got && got.keys && typeof got.keys === 'object' && !Array.isArray(got.keys) ? tidyKeys(got.keys, 0, { n: 0 }) : null;
  return { language, pieces: [file, ...pieces], refs, keys, problems };
}

// Reads one file. `text` is the file as text (UTF-8, already decoded). Never throws.
export function readText(path, text) {
  const p = typeof path === 'string' ? path : '';
  const t = typeof text === 'string' ? text : '';
  let reader = null;
  let givenUp = false;
  try {
    reader = readerOf(p);
    if (!reader) return tidy(null, p, t, fileOnly(p, t, null));
    // THE BOUND ON THE WORK (reader/tokens.mjs): the steps of this reading are counted, and
    // a reading that passes the bound for a file of this size is given up. Its file is one
    // node with one problem, whatever the reader had found until then. No clock is in it.
    let got = null;
    startWork(t.length);
    try {
      got = reader.read(t, { path: p });
    } finally {
      givenUp = workOver();
      endWork();
    }
    if (givenUp) return tidy(reader.LANGUAGE, p, t, fileOnly(p, t, GIVEN_UP));
    return tidy(reader.LANGUAGE, p, t, got);
  } catch (err) {
    const why = givenUp ? null : clip(String(err && err.message ? err.message : err), 120);
    try {
      return tidy(reader ? reader.LANGUAGE : null, p, t, fileOnly(p, t, givenUp ? GIVEN_UP : `the reader could not read this file: ${why}`));
    } catch {
      return { language: null, pieces: [], refs: [], keys: null, problems: [{ line: 1, what: 'the reader could not read this file' }] };
    }
  }
}

// ── the stored form of a reading (format 1) ──────────────────────────────────
//
// One value of the fixed encoding:
//   { v: 1, language, pieces: [row], refs: [row], keys, problems: [[line, what]] }
//   a piece row: [kind, name, qual, parent, start, end, line, endLine, sig, body, exported]
//   a ref row:   [kind, from, name, module, line, text, as, on, re]
// Rows are lists and not maps, so that a field name is not stored once per piece.

export function encodeReading(given) {
  const reading = given && typeof given === 'object' ? given : {};
  const r = tidy(typeof reading.language === 'string' ? reading.language : null, '', '', reading);
  const fileGiven = Array.isArray(reading.pieces) && reading.pieces.some((p) => p && p.kind === 'file');
  return encode({
    v: READING_FORMAT,
    language: r.language,
    pieces: r.pieces.filter((p) => p.kind !== 'file' || fileGiven).map((p) => [p.kind, p.name, p.qual, p.parent, p.start, p.end, p.line, p.endLine, p.sig, p.body, p.exported]),
    refs: r.refs.map((x) => [x.kind, x.from, x.name, x.module, x.line, x.text, x.as, x.on, x.re]),
    keys: r.keys,
    problems: r.problems.map((x) => [x.line, x.what]),
  });
}

// The reading of stored bytes, or null: bytes of another format, or bytes that are not a
// reading. (A reading is worked-out data: the caller reads the content again.)
export function decodeReading(bytes) {
  let value;
  try {
    value = decode(bytes);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || value.v !== READING_FORMAT) return null;
  if (!Array.isArray(value.pieces) || !Array.isArray(value.refs) || !Array.isArray(value.problems)) return null;
  const pieces = [];
  for (const row of value.pieces) {
    if (!Array.isArray(row) || row.length !== 11) return null;
    const [kind, name, qual, parent, start, end, line, endLine, sig, body, exported] = row;
    const piece = tidyPiece({ kind, name, qual, parent, start, end, line, endLine, sig, body, exported });
    if (!piece) return null;
    pieces.push(piece);
  }
  const refs = [];
  for (const row of value.refs) {
    if (!Array.isArray(row) || row.length !== 9) return null;
    const [kind, source, name, mod, line, text, alias, on, re] = row;
    const ref = tidyRef({ kind, from: source, name, module: mod, line, text, as: alias, on, re });
    if (!ref) return null;
    refs.push(ref);
  }
  const problems = [];
  for (const row of value.problems) {
    if (!Array.isArray(row) || row.length !== 2 || whole(row[0]) === null || typeof row[1] !== 'string') return null;
    problems.push({ line: row[0], what: row[1] });
  }
  return {
    language: typeof value.language === 'string' ? value.language : null,
    pieces,
    refs,
    keys: value.keys && typeof value.keys === 'object' ? value.keys : null,
    problems,
  };
}
