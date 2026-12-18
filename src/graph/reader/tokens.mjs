// What the readers of every language share.
//
// A reader gets one file as text and reports its pieces and refs (the shapes are in
// at the end of this comment). This file gives a reader the
// tools for that, so that every language does the same thing the same way:
//
//   lineIndex(text)            lines, columns and BYTE offsets of a character position
//   tokenize(text, opts)       a tokenizer kit: words, numbers, strings, comments, punctuation
//   readQuoted(...)            the end of one string (for a `special` hook of a language)
//   matchBrackets(tokens)      gives every ( [ { its partner; reports what is not balanced
//   skipAngles(tokens, k)      the end of a <…> list (generics)
//   splitArgs(tokens, a, b)    the parts between commas of one bracket group
//   receiverOf(text, tokens, k)  what stands before ".name": "a.b" of a.b.name()
//   receiverStart(tokens, k)   the index of the token that receiver starts at
//   lastSegment(on)            "b" of "a.b"; null when the receiver is not a plain chain
//   normalBody, bodyHash       the normal form of a body and its hash (32 bytes)
//   normalSig                  the normal form of a signature
//   clip                       a text cut to a number of characters (200 for evidence)
//   sqlTables(text)            the table names in a text that is SQL (and nothing for prose)
//   httpName(method, url)      "GET /login": the one name of an HTTP channel point
//   collector(text, path)      gathers pieces, refs and problems and makes the reading
//   work(n)                    counts n steps of the reading against the bound on its work
//                              (see "the bound on the work of one reading" below): a reader
//                              calls it in every loop of its own that looks again at what an
//                              earlier turn of the loop looked at
//
// HOW A READER IS WRITTEN (src/graph/reader/<language>.mjs):
//
//   import { tokenize, matchBrackets, collector } from './tokens.mjs';
//   export const LANGUAGE = 'go';
//   export const EXTENSIONS = ['.go'];
//   export function read(text, { path }) {
//     const c = collector(text, path);
//     try {
//       const toks = tokenize(text, { lineComments: ['//'], blockComments: [['/*', '*/']], quotes: ['"', "'"], rawQuotes: ['`'] });
//       for (const p of matchBrackets(toks)) c.problem(p.pos, p.what);
//       … c.piece({ kind, name, parent, start, end, sig, exported }) … c.ref(kind, from, name, pos, { module, as, on }) …
//     } catch (err) {
//       c.problem(0, `the reader stopped: ${err && err.message}`);
//     }
//     return c.done();
//   }
//
// A reader never throws and never refuses a file: it reports a problem and keeps what it
// found. It invents nothing: a piece or a ref is reported only when the text holds it.
//
// POSITIONS. Tokens carry CHARACTER positions of the text (`pos`, `end`). The collector
// turns them into the byte offsets and lines of a piece. A reader never counts bytes itself.
//
// A TOKEN: { t, v, pos, end, nl }
//   t    'word' | 'num' | 'str' | 'punct' | 'regex' | 'comment' (comments only with keepComments)
//   v    the text of the token; for a string: what stands between the quotes, as written
//        (escapes are not resolved)
//   nl   true when a line break stands between the token before and this one (the first
//        token of the text has nl true)
//   q    for a string: its quote
//   mate after matchBrackets, on ( [ { ) ] }: the index of the partner. An opening bracket
//        that is never closed has mate = tokens.length; a closing bracket with no partner
//        has mate = -1.
//   A language may add fields in its `special` hook (JavaScript: `parts`, the tokens of each
//   ${…} of a template).
//
// THE SHAPES (fixed by the design; the two additions are marked):
//
//   piece = { kind, name, qual, parent, start, end, line, endLine, sig, body, exported }
//   ref   = { kind, from, name, module, line, text, as, on, re }
//
//   ADDED to a ref, because links cannot be resolved without them (all three may be null / false):
//     as   import: the local name when it differs from `name` ("b" of `import { a as b }`,
//          "X" of `import X from` with name "default", "ns" of `import * as ns` with name "*").
//          re-export: the name it is exported under.
//          route: the handler as written when the route names one (`app.get('/x', login)`).
//     on   call, ref, event, key, middleware: the receiver as written ("a.b" of a.b.c()), null
//          for a bare name, "?" when something stands before the dot that is not a plain chain.
//     re   true for a re-export (an `export { a }` that names another module): an import
//          that is handed on.
//
//   Rules every reader keeps:
//   - A `route` ref and a `table` ref stand in the piece that IS the route or the table:
//     their `from` is that piece (a piece of the kind `route` or `table`, or the function a
//     route decorator stands on). So a link can end at it.
//   - An import of a whole module has the name "*"; an import that names nothing has "".
//   - A call `a.b.c()` has the name "c" and on "a.b".
//   - The qual of a piece is parent + "." + name. A second piece with the same qual in one
//     file gets "#2", "#3" (overloads).
//   - The body of a piece is the hash of its own text from `start` to `end`, so the body of
//     a class covers its methods (a 4-byte edit in a method changes the method and its class).

import { hashBytes } from '../../base/hash.mjs';

export const BODY_FORMAT = 1; // the normal form of a body and of a signature; another form is another number
export const EVIDENCE_MAX = 200;
export const SIG_MAX = 400;
export const HTTP_METHODS = Object.freeze(['get', 'post', 'put', 'delete', 'patch', 'head', 'options']);

// ── text helpers ─────────────────────────────────────────────────────────────

// At most `max` characters, never half of a character pair.
export function clip(value, max = EVIDENCE_MAX) {
  let s = typeof value === 'string' ? value : String(value);
  if (s.length <= max) return s;
  s = s.slice(0, max);
  const last = s.charCodeAt(s.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) s = s.slice(0, -1);
  return s;
}

// ── the bound on the work of one reading ─────────────────────────────────────
//
// Every reader runs in time that grows with the size of its file. So that a file no reader
// was written for can never stall the graph, the work of one reading is also COUNTED, in
// steps, and a reading that takes more than WORK_PER_CHAR steps for each character of its
// file (and WORK_BASE more, for a small file) is given up: readText (reader/index.mjs)
// reports one problem and the file is one node. No clock is in it: the same file is given
// up on every machine and in every build, so the graph stays a function of the truth.
//
//   startWork(chars)   a reading starts: the count is 0, the bound is set
//   work(n)            n steps were done; throws when the bound is passed, and from then on
//                      at every call (a reader that catches it and goes on meets it again)
//   workOver()         true when the bound of this reading was passed
//   workDone()         the steps counted so far
//   endWork()          the reading is over: no bound
//
// What counts as a step: a token the tokenizer makes, a look at a token (isWord, isPunct:
// every scan of every reader goes through them), a step of the helpers below, a character
// of a body that is hashed (a piece that stands in a piece is hashed with it: the depth
// counts), and what a reader counts itself in a loop of its own.
// The numbers. Measured on 1,119 files (this project's own source, documents and tests, the
// gold projects, the fixtures of all thirteen readers): a reading takes 6 to 8
// steps for a character, at most 21.2 (a JSON file of short keys, each a piece, that stand
// in each other), and a file under 5,000 characters at most 78,598 steps in all. The bound
// is nearly five times the most that was seen. With it a file is given up whose pieces
// stand some eighty deep over its whole length, and every file a reader would need the
// square of its size for. A file of 200,000 characters that is given up costs a few tenths
// of a second. The numbers are part of the function: changing them changes which files
// are read.
export const WORK_PER_CHAR = 100;
export const WORK_BASE = 100000;
// A piece and a ref cost far more than a look at a token (a piece is hashed, its signature
// is brought into its normal form, its lines are looked up; a ref takes its line as
// evidence). They count as that many steps, so that a reader which makes very many of them
// meets the bound as early as one that looks at very many tokens.
const PIECE_WORK = 256;
const REF_WORK = 64;

let spent = 0;
let bound = Infinity;
let over = false;

export function startWork(chars) {
  spent = 0;
  over = false;
  bound = WORK_BASE + WORK_PER_CHAR * (Number.isSafeInteger(chars) && chars > 0 ? chars : 0);
}

export function endWork() {
  spent = 0;
  bound = Infinity;
}

export const workOver = () => over;
// The steps counted since startWork (to measure a file against the bound).
export const workDone = () => spent;

function tooMuch() {
  over = true;
  return new Error('reading this file takes more work than a file of its size may take');
}

export function work(n = 1) {
  spent += n;
  if (spent > bound) throw tooMuch();
}

// A line without the spaces and tabs at its end. (A plain loop: the pattern /[ \t]+$/
// starts again at every space of a long run that does not reach the end of the line, and
// took time that grew with the square of the run.)
function withoutEndSpaces(line) {
  let end = line.length;
  while (end > 0) {
    const c = line.charCodeAt(end - 1);
    if (c !== 32 && c !== 9) break;
    end -= 1;
  }
  return end === line.length ? line : line.slice(0, end);
}

// What a text that is NOT yet in the normal form of a body holds: one of these, somewhere.
const NOT_NORMAL = /\r|[ \t]\n|^\n|[\n \t]$/;

// The normal form of a body: line ends are "\n", spaces and tabs at the end of a line are
// gone, empty lines at the start and at the end are gone. Nothing else is changed.
export function normalBody(text) {
  const s = String(text);
  // A text that is in the normal form already is handed back as it is, without being cut
  // into its lines: it holds no "\r", no space or tab before a line end or at its own end,
  // and no line break at its start or at its end.
  if (!NOT_NORMAL.test(s)) return s;
  const lines = s.split(/\r\n|\r|\n/).map(withoutEndSpaces);
  let a = 0;
  let b = lines.length;
  while (a < b && lines[a] === '') a += 1;
  while (b > a && lines[b - 1] === '') b -= 1;
  return lines.slice(a, b).join('\n');
}

// The hash of a body (32 bytes). The domain `node` is the graph's; the word "body" and the
// format number keep it apart from the hash of a node id.
export function bodyHash(text) {
  work(typeof text === 'string' ? text.length : 0);
  return hashBytes('node', `body:${BODY_FORMAT}\0`, Buffer.from(normalBody(text), 'utf8'));
}

// The normal form of a signature: one line, single spaces, no space inside brackets or
// before a comma, a colon or a semicolon. A signature longer than SIG_MAX is cut and gets
// the start of the hash of the whole, so that two long contracts never look the same.
export function normalSig(text) {
  let s = String(text).replace(/\s+/g, ' ').trim();
  s = s.replace(/([(\[{<]) /g, '$1').replace(/ ([)\]}>,;:])/g, '$1');
  if (s.length <= SIG_MAX) return s;
  const mark = hashBytes('node', `sig:${BODY_FORMAT}\0`, Buffer.from(s, 'utf8')).toString('hex').slice(0, 16);
  return `${clip(s, SIG_MAX - 20)} #${mark}`;
}

// Lines, columns and byte offsets of character positions. Lines are 1-based.
export function lineIndex(text) {
  const starts = [0];
  let ascii = true;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10) starts.push(i + 1);
    else if (c > 127) ascii = false;
  }
  let bytes = null; // the byte offset of the start of each line; made when first needed
  const clamp = (pos) => (pos < 0 ? 0 : pos > text.length ? text.length : pos);
  const lineOf = (at) => {
    const pos = clamp(at);
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const byteOf = (at) => {
    const pos = clamp(at);
    if (ascii) return pos;
    if (!bytes) {
      bytes = new Array(starts.length);
      let b = 0;
      for (let k = 0; k < starts.length; k++) {
        bytes[k] = b;
        b += Buffer.byteLength(text.slice(starts[k], k + 1 < starts.length ? starts[k + 1] : text.length), 'utf8');
      }
    }
    const k = lineOf(pos) - 1;
    // (The start of the line is measured again at every call: a step for each character.)
    work(pos - starts[k]);
    return bytes[k] + Buffer.byteLength(text.slice(starts[k], pos), 'utf8');
  };
  const lineText = (line) => {
    const k = Math.min(Math.max(line, 1), starts.length) - 1;
    const end = k + 1 < starts.length ? starts[k + 1] - 1 : text.length;
    const s = text.slice(starts[k], end);
    return s.endsWith('\r') ? s.slice(0, -1) : s;
  };
  // The column of a position, counted from 0, a tab going to the next multiple of 8.
  const columnOf = (at) => {
    const pos = clamp(at);
    let col = 0;
    work(pos - starts[lineOf(pos) - 1]);
    for (let i = starts[lineOf(pos) - 1]; i < pos; i++) col = text.charCodeAt(i) === 9 ? col + 8 - (col % 8) : col + 1;
    return col;
  };
  return {
    lines: starts.length,
    lineOf,
    byteOf,
    lineText,
    columnOf,
    lineStart: (line) => starts[Math.min(Math.max(line, 1), starts.length) - 1],
    evidence: (pos) => clip(lineText(lineOf(pos)).trim(), EVIDENCE_MAX),
  };
}

// ── the tokenizer kit ────────────────────────────────────────────────────────

// The end of one string that starts at text[i] with `quote` (one or more characters):
// the index just after the closing quote. A string that may not span lines ends at the
// end of its line when it is not closed; one that may ends at `to`.
export function readQuoted(text, i, to, quote, { multiline = false, escapes = true } = {}) {
  let j = i + quote.length;
  while (j < to) {
    const c = text.charCodeAt(j);
    if (escapes && c === 92) {
      j += 2;
      continue;
    }
    if (text.startsWith(quote, j)) return j + quote.length;
    if (!multiline && c === 10) return j;
    j += 1;
  }
  return to;
}

// tokenize(text, opts, from, to) -> [token]
//
// opts (all optional):
//   lineComments     ['//', '#']         a comment to the end of the line
//   blockComments    [['/*', '*/']]      a comment between two marks
//   nestedComments   true: a block comment may hold another (Rust)
//   quotes           ['"', "'"]          strings with backslash escapes, on one line
//   multilineQuotes  ['`']               strings with backslash escapes, over lines
//   rawQuotes        ['`']               strings with no escapes, over lines (Go)
//   tripleQuotes     ['"""', "'''"]      long strings with backslash escapes, over lines
//   puncts           ['=>', '?.']        punctuation of more than one character. Do not
//                                        join ">>" when you use skipAngles
//   wordChars        '$'                 characters of a word besides letters, digits, "_"
//                                        and everything above ASCII
//   keepComments     true: a comment comes as a token of the type 'comment'
//   special          (text, i, to, out, push) => the index after what it read, or -1.
//                    Asked first at every token start. It reads what only its language has
//                    (a template, a regular expression, a string prefix, a raw string, a
//                    heredoc) and adds tokens with push(t, v, pos, end, moreFields).
//                    `out` is the list of tokens so far (to look back).
//
// It never throws and always ends: every step moves forward.
export function tokenize(text, opts = {}, from = 0, to = text.length) {
  const lineC = opts.lineComments || [];
  const blockC = opts.blockComments || [];
  const nested = opts.nestedComments === true;
  const triples = opts.tripleQuotes || [];
  const quotes = opts.quotes || [];
  const longQuotes = opts.multilineQuotes || [];
  const rawQuotes = opts.rawQuotes || [];
  const puncts = opts.puncts || [];
  const extra = opts.wordChars || '';
  const special = opts.special || null;
  const keep = opts.keepComments === true;
  const out = [];
  let nl = true;
  const push = (t, v, pos, end, more) => {
    work(1);
    const tok = { t, v, pos, end, nl };
    if (more) Object.assign(tok, more);
    out.push(tok);
    nl = false;
    return tok;
  };
  const isLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c > 127 || (extra !== '' && extra.includes(String.fromCharCode(c)));
  const isDigit = (c) => c >= 48 && c <= 57;
  const str = (i, quote, how) => {
    const end = readQuoted(text, i, to, quote, how);
    const closed = end - quote.length >= i + quote.length && text.startsWith(quote, end - quote.length);
    push('str', text.slice(i + quote.length, closed ? end - quote.length : end), i, end, { q: quote });
    return end;
  };
  let i = from;
  while (i < to) {
    const c = text.charCodeAt(i);
    if (c === 10) {
      nl = true;
      i += 1;
      continue;
    }
    if (c === 32 || c === 9 || c === 13 || c === 11 || c === 12 || c === 0xa0 || c === 0xfeff) {
      i += 1;
      continue;
    }
    if (special) {
      const j = special(text, i, to, out, push);
      if (j > i) {
        i = j;
        continue;
      }
    }
    let done = false;
    for (const mark of lineC) {
      if (!text.startsWith(mark, i)) continue;
      let j = text.indexOf('\n', i);
      if (j < 0 || j > to) j = to;
      if (keep) push('comment', text.slice(i, j), i, j);
      i = j;
      done = true;
      break;
    }
    if (done) continue;
    for (const [open, close] of blockC) {
      if (!text.startsWith(open, i)) continue;
      let j = i + open.length;
      let depth = 1;
      while (j < to && depth > 0) {
        if (text.startsWith(close, j)) {
          depth -= 1;
          j += close.length;
        } else if (nested && text.startsWith(open, j)) {
          depth += 1;
          j += open.length;
        } else j += 1;
      }
      if (j > to) j = to;
      const body = text.slice(i, j);
      if (keep) push('comment', body, i, j);
      if (body.includes('\n')) nl = true;
      i = j;
      done = true;
      break;
    }
    if (done) continue;
    for (const q of triples) {
      if (!text.startsWith(q, i)) continue;
      i = str(i, q, { multiline: true, escapes: true });
      done = true;
      break;
    }
    if (done) continue;
    const ch = text[i];
    if (quotes.includes(ch)) {
      i = str(i, ch, { multiline: false, escapes: true });
      continue;
    }
    if (longQuotes.includes(ch)) {
      i = str(i, ch, { multiline: true, escapes: true });
      continue;
    }
    if (rawQuotes.includes(ch)) {
      i = str(i, ch, { multiline: true, escapes: false });
      continue;
    }
    if (isDigit(c)) {
      let j = i + 1;
      while (j < to) {
        const d = text.charCodeAt(j);
        if (isDigit(d) || (d >= 65 && d <= 90) || (d >= 97 && d <= 122) || d === 95) j += 1;
        else if (d === 46 && isDigit(text.charCodeAt(j + 1))) j += 1;
        else break;
      }
      push('num', text.slice(i, j), i, j);
      i = j;
      continue;
    }
    if (isLetter(c)) {
      let j = i + 1;
      while (j < to && (isLetter(text.charCodeAt(j)) || isDigit(text.charCodeAt(j)))) j += 1;
      push('word', text.slice(i, j), i, j);
      i = j;
      continue;
    }
    for (const p of puncts) {
      if (!text.startsWith(p, i)) continue;
      push('punct', p, i, i + p.length);
      i += p.length;
      done = true;
      break;
    }
    if (done) continue;
    push('punct', ch, i, i + 1);
    i += 1;
  }
  return out;
}

// (Each look at a token is a step of the work of the reading: see "the bound on the work".)
export function isWord(tok, v) {
  spent += 1;
  if (spent > bound) throw tooMuch();
  return Boolean(tok) && tok.t === 'word' && (v === undefined || tok.v === v);
}
export function isPunct(tok, v) {
  spent += 1;
  if (spent > bound) throw tooMuch();
  return Boolean(tok) && tok.t === 'punct' && (v === undefined || tok.v === v);
}

const OPENERS = '([{';
const CLOSERS = ')]}';

// Gives every bracket its partner (the field `mate`, see the header) and returns what is
// not balanced: [{ pos, what }]. It never throws; the tokens of a broken file stay usable.
export function matchBrackets(tokens) {
  const problems = [];
  const stack = [];
  // How many brackets of each kind are open. A closing bracket with no open partner is
  // known at once; without the count the whole stack was looked through for each of them
  // (a long run of "(" and then of "]" took time that grew with the square of the run).
  const open = [0, 0, 0];
  work(tokens.length);
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.t !== 'punct' || t.v.length !== 1) continue;
    const opens = OPENERS.indexOf(t.v);
    if (opens >= 0) {
      stack.push(k);
      open[opens] += 1;
      continue;
    }
    const kind = CLOSERS.indexOf(t.v);
    if (kind < 0) continue;
    // (Every bracket the walk passes is taken off the stack right after it.)
    let s = open[kind] > 0 ? stack.length - 1 : -1;
    while (s >= 0 && tokens[stack[s]].v !== OPENERS[kind]) s -= 1;
    if (s < 0) {
      t.mate = -1;
      problems.push({ pos: t.pos, what: `a closing ${t.v} has no opening bracket` });
      continue;
    }
    while (stack.length - 1 > s) {
      const u = stack.pop();
      open[OPENERS.indexOf(tokens[u].v)] -= 1;
      tokens[u].mate = k;
      problems.push({ pos: tokens[u].pos, what: `an opening ${tokens[u].v} is not closed` });
    }
    const partner = stack.pop();
    open[kind] -= 1;
    tokens[partner].mate = k;
    t.mate = partner;
  }
  while (stack.length) {
    const u = stack.pop();
    tokens[u].mate = tokens.length;
    problems.push({ pos: tokens[u].pos, what: `an opening ${tokens[u].v} is not closed` });
  }
  return problems;
}

// tokens[k] is "<": the index just after the ">" that closes it, or -1 when this is not
// a list in angle brackets (a ";" or a closing bracket comes first, or it is too long).
// Call it after matchBrackets.
export function skipAngles(tokens, k, limit = 200) {
  if (!isPunct(tokens[k], '<')) return -1;
  let depth = 0;
  for (let j = k; j < tokens.length && j < k + limit; j++) {
    work(1);
    const t = tokens[j];
    if (t.t !== 'punct') continue;
    if (t.v === '<') depth += 1;
    else if (t.v === '>') {
      depth -= 1;
      if (depth === 0) return j + 1;
    } else if (t.v === ';') return -1;
    else if (t.v.length === 1 && OPENERS.includes(t.v)) {
      if (!(t.mate > j) || t.mate >= tokens.length) return -1;
      j = t.mate;
    } else if (t.v.length === 1 && CLOSERS.includes(t.v)) return -1;
  }
  return -1;
}

// The parts between the commas of tokens[a .. b) (the inside of one bracket group), each
// as [start, end). Brackets inside are stepped over. Call it after matchBrackets.
export function splitArgs(tokens, a, b) {
  const parts = [];
  let start = a;
  let k = a;
  while (k < b) {
    work(1);
    const t = tokens[k];
    if (t.t === 'punct' && t.v.length === 1 && OPENERS.includes(t.v) && t.mate > k) {
      k = t.mate + 1;
      continue;
    }
    if (t.t === 'punct' && t.v === ',') {
      if (k > start) parts.push([start, k]);
      start = k + 1;
    }
    k += 1;
  }
  if (start < b) parts.push([start, Math.min(b, tokens.length)]);
  return parts;
}

// tokens[k] is a name. When a dot stands before it: the receiver as written, without
// spaces ("a.b" of a.b.name, "this" of this.name, "x().y" of x().y.name), at most 80
// characters; "?" when nothing readable stands before the dot. null when no dot stands
// before the name. `dots` are the member marks of the language.
export function receiverOf(text, tokens, k, dots = ['.']) {
  const s = receiverStart(tokens, k, dots);
  if (s < 0) return null;
  if (s === k - 1) return '?';
  const on = text.slice(tokens[s].pos, tokens[k - 1].pos).replace(/\s+/g, '');
  return on === '' ? '?' : clip(on, 80);
}

// The index of the token the receiver of tokens[k] starts at: k - 1 (the dot itself) when
// nothing readable stands before the dot, -1 when no dot stands before the name.
export function receiverStart(tokens, k, dots = ['.']) {
  const isDot = (t) => Boolean(t) && t.t === 'punct' && dots.includes(t.v);
  if (!isDot(tokens[k - 1])) return -1;
  let s = k - 1;
  for (let guard = 0; guard < 200; guard++) {
    work(4);
    const p = tokens[s - 1];
    if (!p) break;
    if (p.t === 'word') s -= 1;
    else if (p.t === 'punct' && (p.v === ')' || p.v === ']') && p.mate >= 0 && p.mate < s) {
      s = p.mate;
      if (tokens[s - 1] && tokens[s - 1].t === 'word') s -= 1;
      else break;
    } else if (p.t === 'str' || p.t === 'num') {
      s -= 1;
      break;
    } else break;
    if (!isDot(tokens[s - 1])) break;
    s -= 1;
  }
  return s;
}

// "b" of "a.b", "a" of "a"; null when the receiver is not a plain chain of names.
export function lastSegment(on) {
  // (A receiver written with "::" counts too: a::b in Rust, Net::HTTP in Ruby.)
  if (typeof on !== 'string' || !/^[A-Za-z0-9_$@#.:]+$/.test(on)) return null;
  const parts = on.split(/\.|::/);
  return parts[parts.length - 1] || null;
}

// ── channel points every language shares ─────────────────────────────────────

// The one name of an HTTP channel point: "GET /login". The scheme and the host of a full
// address and what follows "?" or "#" are left out; a "/" at the end is left out. null
// when the text is not a path that starts at the root (then nothing is reported: a path
// that is put together from parts is not guessed).
export function httpName(method, url) {
  let p = String(url).trim();
  const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(p);
  if (origin) p = p.slice(origin[0].length) || '/';
  const cut = p.search(/[?#]/);
  if (cut >= 0) p = p.slice(0, cut);
  if (!p.startsWith('/') || /\s/.test(p)) return null;
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  return `${String(method).toUpperCase()} ${p}`;
}

// A text counts as SQL only when it starts with a statement word AND has the shape of that
// statement. (Docstrings and prose must not be read as SQL.)
const SQL_SHAPES = new Map([
  ['select', /^\s*\(?\s*select\b[\s\S]*\bfrom\b/i],
  ['insert', /^\s*insert\s+(?:or\s+\w+\s+|ignore\s+)?into\s/i],
  ['replace', /^\s*replace\s+into\s/i],
  ['update', /^\s*update\s+[^\s]+\s+set\s/i],
  ['delete', /^\s*delete\s+from\s/i],
  ['with', /^\s*with\s+(?:recursive\s+)?[\w$]+\s+as\s*\([\s\S]*\bselect\b/i],
  ['create', /^\s*create\s+(?:temp\s+|temporary\s+|unlogged\s+)?table\s/i],
  ['alter', /^\s*alter\s+table\s/i],
  ['drop', /^\s*drop\s+table\s/i],
  ['truncate', /^\s*truncate\s+(?:table\s+)?[\w$]/i],
]);
const SQL_TOKEN = /[A-Za-z_][A-Za-z0-9_$]*(?:\.[A-Za-z_][A-Za-z0-9_$]*)*|"[^"\n]*"|`[^`\n]*`|\[[^\]\n]*\]|[(),;]/g;
const SQL_WORDS = new Set(['select', 'from', 'where', 'set', 'values', 'on', 'join', 'inner', 'left', 'right', 'outer', 'full', 'cross', 'natural', 'group', 'order', 'by', 'having', 'limit', 'offset', 'union', 'as', 'into', 'update', 'delete', 'insert', 'table', 'if', 'not', 'exists', 'only', 'lateral', 'unnest', 'using', 'returning', 'and', 'or', 'null', 'default', 'with', 'recursive', 'distinct', 'all', 'case', 'when', 'then', 'else', 'end', 'in', 'is', 'like', 'between', 'dual']);
const SQL_FROM_IS_NOT_A_TABLE = new Set(['year', 'month', 'day', 'hour', 'minute', 'second', 'epoch', 'dow', 'doy', 'week', 'quarter', 'both', 'leading', 'trailing', 'distinct']);

// The table names a text of SQL names: [{ name, kind }], kind 'table' for the table a
// CREATE TABLE defines, 'sql' for a table that is read or written (after FROM, JOIN, INTO,
// UPDATE, and after ALTER / DROP / TRUNCATE TABLE). A name is given as written, without
// its quotes. A name of a WITH part, a sub-select, a function call and a filled-in hole
// are not tables. Each name once per text and kind. Prose gives an empty list.
export function sqlTables(value) {
  const s = typeof value === 'string' ? value : '';
  if (s.length < 12 || s.length > 100000) return [];
  work(s.length);
  const head = /^\s*\(?\s*([A-Za-z]+)/.exec(s);
  if (!head) return [];
  const shape = SQL_SHAPES.get(head[1].toLowerCase());
  if (!shape || !shape.test(s)) return [];
  const toks = s.match(SQL_TOKEN) || [];
  const low = toks.map((t) => t.toLowerCase());
  const bare = (t) => t.replace(/["`\[\]]/g, '');
  // (After INTO a "(" follows the table: the list of its columns. After FROM and JOIN a
  // name with a "(" is a function call.)
  const isName = (k, columnsMayFollow = false) => {
    if (k >= toks.length) return false;
    const name = bare(toks[k]);
    return /^[A-Za-z_][A-Za-z0-9_$.]*$/.test(name) && !SQL_WORDS.has(name.toLowerCase()) && (columnsMayFollow || low[k + 1] !== '(');
  };
  const withNames = new Set();
  for (let k = 0; k + 2 < toks.length; k++) {
    if (low[k + 1] === 'as' && low[k + 2] === '(' && k > 0 && (low[k - 1] === 'with' || low[k - 1] === 'recursive' || low[k - 1] === ',')) withNames.add(low[k]);
  }
  const found = [];
  const seen = new Set();
  const add = (k, kind) => {
    const name = bare(toks[k]);
    if (withNames.has(name.toLowerCase())) return;
    if (seen.has(`${kind} ${name}`)) return;
    seen.add(`${kind} ${name}`);
    found.push({ name, kind });
  };
  for (let k = 0; k < toks.length; k++) {
    const w = low[k];
    if (w === 'from' || w === 'join' || w === 'into') {
      if (w === 'from' && k > 0 && SQL_FROM_IS_NOT_A_TABLE.has(low[k - 1])) continue;
      let j = k + 1;
      if (low[j] === 'only') j += 1;
      while (isName(j, w === 'into')) {
        add(j, 'sql');
        j += 1;
        if (w !== 'from') break;
        if (low[j] === 'as') j += 2;
        else if (j < toks.length && /^[A-Za-z_]\w*$/.test(toks[j]) && !SQL_WORDS.has(low[j])) j += 1;
        if (low[j] !== ',') break;
        j += 1;
      }
    } else if (w === 'update' && (k === 0 || low[k - 1] === ';' || low[k - 1] === '(')) {
      let j = k + 1;
      if (low[j] === 'only') j += 1;
      if (isName(j)) add(j, 'sql');
    } else if (w === 'table' && k > 0) {
      let j = k + 1;
      while (low[j] === 'if' || low[j] === 'not' || low[j] === 'exists') j += 1;
      if (j >= toks.length) continue;
      const name = bare(toks[j]);
      if (!/^[A-Za-z_][A-Za-z0-9_$.]*$/.test(name) || SQL_WORDS.has(name.toLowerCase())) continue;
      const before = low.slice(Math.max(0, k - 3), k);
      if (before.includes('create')) add(j, 'table');
      else if (before.includes('alter') || before.includes('drop') || before.includes('truncate')) add(j, 'sql');
    } else if (w === 'truncate' && low[k + 1] !== 'table' && isName(k + 1)) add(k + 1, 'sql');
  }
  return found;
}

// ── the collector ────────────────────────────────────────────────────────────

const PROBLEMS_MAX = 50;

// Gathers what a reader finds in one file and makes the reading. Positions handed in are
// CHARACTER positions of the text.
//
//   c.idx                          the lineIndex of the text
//   c.piece({ kind, name, parent, start, end, sig, exported, qual })  -> the piece (it may
//        still be changed: `exported`, `sig`). `qual` is worked out when it is not given.
//   c.ref(kind, from, name, pos, { module, as, on, re })              -> the ref
//   c.sql(value, pos, end, from)   the refs (and `table` pieces) of one string that is SQL
//   c.problem(pos, what)           at most 50 are kept; the rest is counted
//   c.drop(piece)                  takes a piece out again; what stood in it goes to its parent
//   c.done(keys)                   -> { pieces, refs, keys, problems } with the piece of the
//                                  kind `file` first, the pieces in the order of the file
export function collector(text, path) {
  const source = typeof text === 'string' ? text : '';
  const idx = lineIndex(source);
  let pieces = [];
  const refs = [];
  const problems = [];
  let moreProblems = 0;
  const taken = new Map();
  const at = (pos) => (Number.isSafeInteger(pos) ? Math.min(Math.max(pos, 0), source.length) : 0);
  const api = {
    idx,
    piece({ kind, name, parent = null, start, end, sig = '', exported = false, qual }) {
      work(PIECE_WORK);
      const s = at(start);
      const e = Math.max(s, at(end));
      const own = String(name);
      const base = typeof qual === 'string' ? qual : parent ? `${parent}.${own}` : own;
      const n = (taken.get(base) || 0) + 1;
      taken.set(base, n);
      const piece = {
        kind,
        name: own,
        qual: n > 1 ? `${base}#${n}` : base,
        parent: parent || null,
        start: idx.byteOf(s),
        end: idx.byteOf(e),
        line: idx.lineOf(s),
        endLine: idx.lineOf(e > s ? e - 1 : s),
        sig: normalSig(sig),
        body: bodyHash(source.slice(s, e)),
        exported: exported === true,
      };
      pieces.push(piece);
      return piece;
    },
    ref(kind, from, name, pos, more = {}) {
      work(REF_WORK);
      const ref = {
        kind,
        from: from || '',
        name: String(name),
        module: typeof more.module === 'string' ? more.module : null,
        line: idx.lineOf(at(pos)),
        text: idx.evidence(at(pos)),
        as: typeof more.as === 'string' && more.as !== '' ? more.as : null,
        on: typeof more.on === 'string' && more.on !== '' ? more.on : null,
        re: more.re === true,
      };
      refs.push(ref);
      return ref;
    },
    sql(value, pos, end, from) {
      for (const hit of sqlTables(value)) {
        if (hit.kind === 'table') {
          const piece = api.piece({ kind: 'table', name: hit.name, qual: `table ${hit.name}`, parent: from || null, start: pos, end, sig: `table ${hit.name}` });
          api.ref('table', piece.qual, hit.name, pos);
        } else api.ref('sql', from, hit.name, pos);
      }
    },
    problem(pos, what) {
      if (problems.length >= PROBLEMS_MAX) {
        moreProblems += 1;
        return;
      }
      problems.push({ line: idx.lineOf(at(pos)), what: clip(String(what), EVIDENCE_MAX) });
    },
    drop(piece) {
      work(pieces.length + refs.length);
      if (!pieces.includes(piece)) return;
      pieces = pieces.filter((p) => p !== piece);
      const to = piece.parent || '';
      for (const r of refs) if (r.from === piece.qual) r.from = to;
      for (const p of pieces) if (p.parent === piece.qual) p.parent = piece.parent;
    },
    done(keys = null) {
      const base = String(path || '').split(/[\\/]/).pop() || '';
      const file = {
        kind: 'file',
        name: base,
        qual: '',
        parent: null,
        start: 0,
        end: idx.byteOf(source.length),
        line: 1,
        endLine: idx.lineOf(source.length),
        sig: '',
        body: bodyHash(source),
        exported: true,
      };
      const order = new Map(pieces.map((p, k) => [p, k]));
      const sorted = pieces.slice().sort((a, b) => a.start - b.start || b.end - a.end || order.get(a) - order.get(b));
      const refOrder = new Map(refs.map((r, k) => [r, k]));
      const sortedRefs = refs.slice().sort((a, b) => a.line - b.line || refOrder.get(a) - refOrder.get(b));
      const all = problems.slice();
      if (moreProblems > 0) all.push({ line: 1, what: `${moreProblems} more problems in this file are not listed` });
      return { pieces: [file, ...sorted], refs: sortedRefs, keys: keys || null, problems: all };
    },
  };
  return api;
}
