// The reader for YAML. Built on ./tokens.mjs and the key list of ./json.mjs.
//
// It is our own small reader of the YAML that configuration files are written in, not a
// full YAML: maps and lists by indentation, `- key: value`, maps and lists in brackets
// ({a: 1, b: [1, 2]}), plain texts, texts in quotes, long texts after "|" and ">",
// comments, several documents in one file ("---"), anchors, aliases and tags (stepped
// over: an alias is not followed).
//
// WHAT IT FINDS
//   pieces  every key of the FIRST level -> 'key', as the JSON reader (and for its reason:
//           see SETTINGS_DEPTH_MAX in ./json.mjs): qual "server", "jobs"; the span runs
//           from the key to the end of its value; the sig is the qual; exported. A key that
//           stands inside another key is found by the search in the text, not a piece.
//           The keys of a second document of the file start with "[1]", of a third with
//           "[2]" (the first document has no mark, so that adding a document changes no
//           key of the first).
//   refs    none. A value that looks like a path, a route or an event is NOT guessed
//           into a ref.
//
// A file that cannot be read gives the keys up to the fault and ONE problem. A key whose
// value was not finished ends at the fault.
//
// WHAT IT DOES NOT FIND
//   - a key written with "? " (a key that is itself a map or a list): a fault;
//   - what an alias (*name) or a merge key (<<) brings in: the alias is kept as its text;
//   - a tab used for indentation: a fault, as in YAML;
//   - more than SETTINGS_KEYS_MAX keys of the first level (see ./json.mjs).
//
// parseYaml(text, from, to, keys) reads the characters from `from` to `to` and is also
// used by the Markdown reader for the keys at the top of a note. It never throws:
//   -> { value, problem: { pos, what } | null, stop }
//   value  what the FIRST document holds: texts, whole numbers, true and false, null,
//          lists, and maps (objects with no prototype).

import { collector, clip, work } from './tokens.mjs';
import { keyList, faultAt, SETTINGS_DEPTH_MAX, SETTINGS_KEYS_MAX } from './json.mjs';

export const LANGUAGE = 'yaml';
export const EXTENSIONS = ['.yaml', '.yml'];

const DEPTH_MAX = 200; // how deep a value may stand in others (the JSON reader has the same number)
const BLANK = /^[ \t]*(?:#.*)?$/;
const MARKER = /^(?:---|\.\.\.)(?:[ \t]|$)/;
const NOT_A_KEY_START = '[]{},#&*!|>%@`';

const isGap = (ch) => ch === undefined || ch === ' ' || ch === '\t';

function unquote(inner, quote) {
  if (quote === "'") return inner.replace(/''/g, "'");
  return inner.replace(/\\(.)/g, (whole, ch) => (ch === 'n' ? '\n' : ch === 't' ? '\t' : ch));
}

// A text in quotes that runs over lines: every line break, with the spaces and tabs before
// it and after it, is one space. (Line by line: the pattern /[ \t]*\r?\n[ \t]*/g starts
// again at every space of a long run that no line break follows, and took time that grew
// with the square of the run.)
const isBlankChar = (ch) => ch === ' ' || ch === '\t';
function foldLines(inner) {
  if (!inner.includes('\n')) return inner;
  const parts = inner.split(/\r?\n/);
  const last = parts.length - 1;
  return parts
    .map((part, k) => {
      let a = 0;
      let b = part.length;
      if (k > 0) while (a < b && isBlankChar(part[a])) a += 1;
      if (k < last) while (b > a && isBlankChar(part[b - 1])) b -= 1;
      return part.slice(a, b);
    })
    .join(' ');
}

// The value of a plain text: null, true, false, a whole number, or the text itself.
function typed(s) {
  if (s === '' || s === '~' || s === 'null' || s === 'Null' || s === 'NULL') return null;
  if (s === 'true' || s === 'True' || s === 'TRUE') return true;
  if (s === 'false' || s === 'False' || s === 'FALSE') return false;
  if (/^[-+]?(?:0|[1-9]\d{0,14})$/.test(s)) return Number(s);
  return s;
}

// A plain text ends where a comment starts (a "#" after a space).
function stripComment(s) {
  const at = s.search(/(?:^|[ \t])#/);
  return (at < 0 ? s : s.slice(0, at)).trimEnd();
}

// A key at raw[col]: { name, after } (`after` is the index behind its colon), or null.
function keyAt(raw, col) {
  const ch = raw[col];
  if (ch === undefined) return null;
  if (ch === '"' || ch === "'") {
    let j = col + 1;
    while (j < raw.length) {
      if (ch === '"' && raw[j] === '\\') {
        j += 2;
        continue;
      }
      if (raw[j] === ch) {
        if (ch === "'" && raw[j + 1] === "'") {
          j += 2;
          continue;
        }
        break;
      }
      j += 1;
    }
    if (j >= raw.length) return null;
    let e = j + 1;
    while (raw[e] === ' ' || raw[e] === '\t') e += 1;
    if (raw[e] !== ':' || !isGap(raw[e + 1])) return null;
    return { name: unquote(raw.slice(col + 1, j), ch), after: e + 1 };
  }
  if (NOT_A_KEY_START.includes(ch)) return null;
  for (let j = col; j < raw.length; j++) {
    const c = raw[j];
    if (c === ':' && isGap(raw[j + 1])) {
      const name = raw.slice(col, j).trimEnd();
      return name === '' ? null : { name, after: j + 1 };
    }
    if (c === '#' && j > col && (raw[j - 1] === ' ' || raw[j - 1] === '\t')) return null;
  }
  return null;
}

export function parseYaml(text, from, to, keys) {
  const source = typeof text === 'string' ? text : '';
  const limit = Math.min(Math.max(to, 0), source.length);
  let first = Math.min(Math.max(from, 0), limit);
  if (first === 0 && source.charCodeAt(0) === 0xfeff) first = 1;

  const lines = [];
  for (let p = first; ; ) {
    let e = source.indexOf('\n', p);
    if (e < 0 || e >= limit) e = limit;
    let raw = source.slice(p, e);
    if (raw.endsWith('\r')) raw = raw.slice(0, -1);
    lines.push({ start: p, raw });
    if (e >= limit) break;
    p = e + 1;
  }

  let ln = 0;
  let col = 0;
  let lastEnd = first; // behind the last character that was read as content
  let value = null;

  const pos = () => (ln < lines.length ? lines[ln].start + col : limit);
  const rawNow = () => (ln < lines.length ? lines[ln].raw : '');
  const indentAt = (k) => {
    const raw = lines[k].raw;
    let j = 0;
    while (raw[j] === ' ') j += 1;
    if (raw[j] === '\t' && !BLANK.test(raw)) throw faultAt(lines[k].start + j, 'a tab is used for indentation');
    return j;
  };
  const nextLine = () => {
    ln += 1;
    col = ln < lines.length ? indentAt(ln) : 0;
  };
  // Steps over empty lines and comments. True when content stands at (ln, col).
  const settle = () => {
    while (ln < lines.length) {
      if (!BLANK.test(lines[ln].raw.slice(col))) return true;
      nextLine();
    }
    return false;
  };
  const skipSpaces = () => {
    const raw = rawNow();
    while (raw[col] === ' ' || raw[col] === '\t') col += 1;
  };
  const restIsBlank = () => BLANK.test(rawNow().slice(col));
  const isMarker = () => col === 0 && MARKER.test(rawNow());
  const isDash = () => {
    const raw = rawNow();
    return raw[col] === '-' && isGap(raw[col + 1]);
  };
  // Anchors (&name) and tags (!name) before a value.
  const skipProps = () => {
    const raw = rawNow();
    while ((raw[col] === '&' || raw[col] === '!') && col < raw.length) {
      while (col < raw.length && raw[col] !== ' ' && raw[col] !== '\t') col += 1;
      while (raw[col] === ' ' || raw[col] === '\t') col += 1;
    }
  };
  // Moves (ln, col) to a character position of the text.
  const seek = (at) => {
    while (ln + 1 < lines.length && lines[ln + 1].start <= at) ln += 1;
    col = at - lines[ln].start;
    lastEnd = at;
  };

  // A text in quotes at `at`: { value, end }. It may run over lines.
  const quotedAt = (at) => {
    const q = source[at];
    let j = at + 1;
    for (;;) {
      if (j >= limit) throw faultAt(at, 'a text in quotes is not closed');
      const ch = source[j];
      if (q === '"' && ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === q) {
        if (q === "'" && source[j + 1] === "'") {
          j += 2;
          continue;
        }
        break;
      }
      j += 1;
    }
    return { value: unquote(foldLines(source.slice(at + 1, j)), q), end: j + 1 };
  };

  // ── maps and lists in brackets ──
  let p = 0;
  const flowWs = () => {
    while (p < limit) {
      const ch = source[p];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') p += 1;
      else if (ch === '#' && (p === first || /\s/.test(source[p - 1]))) {
        while (p < limit && source[p] !== '\n') p += 1;
      } else break;
    }
  };
  const flowScalar = (asKey) => {
    const start = p;
    const ch = source[p];
    if (ch === '"' || ch === "'") {
      const got = quotedAt(p);
      p = got.end;
      return got.value;
    }
    while (p < limit) {
      const c = source[p];
      if (c === ',' || c === ']' || c === '}') break;
      if (c === '[' || c === '{') break;
      if (c === ':') {
        const after = source[p + 1];
        if (p + 1 >= limit || after === ' ' || after === '\t' || after === '\n' || after === '\r' || after === ',' || after === ']' || after === '}') break;
      }
      if (c === '#' && p > start && /\s/.test(source[p - 1])) break;
      p += 1;
    }
    if (p === start) throw faultAt(start, 'a value is expected here');
    const s = source.slice(start, p).replace(/\s+/g, ' ').trim();
    return asKey ? s : typed(s);
  };
  // HOW DEEP A VALUE MAY STAND IN OTHERS (as in the JSON reader). A value in a value is a
  // call in a call: without a limit a line of 100,000 "[" or "- " ran until the program's
  // own stack was full, which is another depth on another machine. A file that is nested
  // deeper is not YAML this reader knows: the keys up to that place are kept.
  let depth = 0;
  const goDeeper = (at) => {
    work(1);
    depth += 1;
    if (depth > DEPTH_MAX) throw faultAt(at, `the file is nested deeper than ${DEPTH_MAX} levels`);
  };

  let flowValue = null;
  const flowValueAt = (ctx) => {
    flowWs();
    if (p >= limit) throw faultAt(limit, 'a list or a map in brackets is not closed');
    const open = p;
    const ch = source[p];
    if (ch === '[') {
      p += 1;
      const list = [];
      for (let index = 0; ; index++) {
        flowWs();
        if (p >= limit) throw faultAt(open, 'a list in brackets is not closed');
        if (source[p] === ']') {
          p += 1;
          break;
        }
        const itemCtx = { rec: ctx.rec, pending: `${ctx.pending}[${index}]` };
        const item = flowValue(itemCtx);
        flowWs();
        if (source[p] === ':') {
          p += 1;
          flowWs();
          if (source[p] !== ',' && source[p] !== ']') flowValue(itemCtx);
          flowWs();
        }
        list.push(item);
        if (source[p] === ',') {
          p += 1;
          continue;
        }
        if (source[p] === ']') {
          p += 1;
          break;
        }
        throw faultAt(Math.min(p, limit), 'a comma or a closing ] is expected here');
      }
      return list;
    }
    if (ch === '{') {
      p += 1;
      const out = Object.create(null);
      for (;;) {
        flowWs();
        if (p >= limit) throw faultAt(open, 'a map in brackets is not closed');
        if (source[p] === '}') {
          p += 1;
          break;
        }
        const start = p;
        const name = String(flowScalar(true));
        let end = p;
        const rec = keys.add(name, ctx.rec, ctx.pending, start);
        flowWs();
        let v = null;
        if (source[p] === ':') {
          p += 1;
          end = p;
          flowWs();
          if (p < limit && source[p] !== ',' && source[p] !== '}') {
            v = flowValue(rec ? { rec, pending: '' } : ctx);
            end = p;
          }
        }
        if (rec) rec.end = end;
        out[name] = v;
        flowWs();
        if (source[p] === ',') {
          p += 1;
          continue;
        }
        if (source[p] === '}') {
          p += 1;
          break;
        }
        throw faultAt(Math.min(p, limit), 'a comma or a closing } is expected here');
      }
      return out;
    }
    return flowScalar(false);
  };
  flowValue = (ctx) => {
    goDeeper(Math.min(p, limit));
    const v = flowValueAt(ctx);
    depth -= 1;
    return v;
  };

  // What follows a value that ended in the middle of a line: only spaces or a comment.
  const endOfValue = (at) => {
    seek(at);
    if (!restIsBlank()) throw faultAt(pos(), 'text stands after the end of a value');
  };

  // ── values by indentation ──

  // A long text after "|" or ">": every line that stands deeper than `parentIndent`.
  const blockScalar = (parentIndent) => {
    const folded = rawNow()[col] === '>';
    lastEnd = lines[ln].start + lines[ln].raw.length;
    ln += 1;
    const got = [];
    let least = -1;
    while (ln < lines.length) {
      const raw = lines[ln].raw;
      if (raw.trim() === '') {
        got.push('');
        ln += 1;
        continue;
      }
      let ind = 0;
      while (raw[ind] === ' ') ind += 1;
      if (ind <= parentIndent || (ind === 0 && MARKER.test(raw))) break;
      if (least < 0 || ind < least) least = ind;
      got.push(raw);
      lastEnd = lines[ln].start + raw.length;
      ln += 1;
    }
    col = ln < lines.length ? indentAt(ln) : 0;
    const body = got.map((l) => l.slice(Math.max(least, 0))).join('\n').trimEnd();
    return folded ? body.replace(/([^\n])\n(?!\n)/g, '$1 ') : body;
  };

  // A plain text; it goes on over the lines that stand deeper than `parentIndent`.
  const plain = (parentIndent) => {
    const parts = [];
    for (;;) {
      const piece = stripComment(lines[ln].raw.slice(col));
      parts.push(piece.trim());
      lastEnd = lines[ln].start + col + piece.length;
      nextLine();
      if (!settle() || isMarker() || col <= parentIndent) break;
      if (isDash() || keyAt(rawNow(), col)) break;
    }
    return typed(parts.join(' ').trim());
  };

  // A value that starts in the middle of a line, behind "key: " or "- ".
  const inline = (parentIndent, ctx) => {
    const ch = rawNow()[col];
    if (ch === '|' || ch === '>') return blockScalar(parentIndent);
    if (ch === '[' || ch === '{') {
      p = pos();
      const v = flowValue(ctx);
      endOfValue(p);
      return v;
    }
    if (ch === '"' || ch === "'") {
      const got = quotedAt(pos());
      endOfValue(got.end);
      return got.value;
    }
    return plain(parentIndent);
  };

  let seq = null;
  let map = null;

  // The value at (ln, col), which stands on content.
  const nodeAt = (parentIndent, ctx) => {
    skipProps();
    if (restIsBlank()) {
      nextLine();
      return block(parentIndent, ctx, false);
    }
    const raw = rawNow();
    if (isDash()) return seq(col, ctx);
    if (raw[col] === '?' && isGap(raw[col + 1])) throw faultAt(pos(), 'a key written with "?" is not read');
    if (keyAt(raw, col)) return map(col, ctx);
    return inline(parentIndent, ctx);
  };
  const node = (parentIndent, ctx) => {
    goDeeper(pos());
    const v = nodeAt(parentIndent, ctx);
    depth -= 1;
    return v;
  };

  // The value on the lines below, when it stands deeper than `parentIndent` (a list as
  // the value of a key may stand as deep as its key).
  function block(parentIndent, ctx, listAtParent) {
    if (!settle() || isMarker()) return null;
    if (col < parentIndent) return null;
    if (col === parentIndent && !(listAtParent && isDash())) return null;
    return node(parentIndent, ctx);
  }

  seq = (indent, ctx) => {
    const list = [];
    let index = 0;
    while (settle() && !isMarker() && col === indent && isDash()) {
      const itemCtx = { rec: ctx.rec, pending: `${ctx.pending}[${index}]` };
      lastEnd = pos() + 1;
      col += 1;
      skipSpaces();
      if (restIsBlank()) {
        nextLine();
        list.push(block(indent, itemCtx, false));
      } else list.push(node(indent, itemCtx));
      index += 1;
    }
    if (settle() && !isMarker() && col > indent) throw faultAt(pos(), 'the indentation of this line fits nothing above it');
    return list;
  };

  map = (indent, ctx) => {
    const out = Object.create(null);
    while (settle() && !isMarker() && col === indent) {
      const k = keyAt(rawNow(), col);
      if (!k) throw faultAt(pos(), 'a key and a colon are expected here');
      const rec = keys.add(k.name, ctx.rec, ctx.pending, pos());
      const inner = rec ? { rec, pending: '' } : ctx;
      col = k.after;
      lastEnd = pos();
      skipSpaces();
      skipProps();
      let v;
      if (restIsBlank()) {
        nextLine();
        v = block(indent, inner, true);
      } else v = inline(indent, inner);
      if (rec) rec.end = lastEnd;
      out[k.name] = v;
    }
    if (settle() && !isMarker() && col > indent) throw faultAt(pos(), 'the indentation of this line fits nothing above it');
    return out;
  };

  let problem = null;
  try {
    col = lines.length > 0 ? indentAt(0) : 0;
    let doc = 0;
    let filled = false;
    while (settle()) {
      if (isMarker()) {
        if (filled) {
          doc += 1;
          filled = false;
        }
        nextLine();
        continue;
      }
      if (filled) throw faultAt(pos(), 'this line does not belong to what stands above it');
      const v = block(-1, { rec: null, pending: doc > 0 ? `[${doc}]` : '' }, false);
      if (doc === 0) value = v;
      filled = true;
    }
  } catch (err) {
    if (err && err.fault === true) problem = { pos: err.pos, what: `this is not YAML the reader knows: ${err.what}` };
    else problem = { pos: lastEnd, what: `the reader stopped: ${clip(String(err && err.message ? err.message : err), 120)}` };
  }
  return { value, problem, stop: problem ? Math.max(problem.pos, lastEnd) : limit };
}

export function read(text, { path } = {}) {
  const source = typeof text === 'string' ? text : '';
  const c = collector(source, path);
  try {
    const keys = keyList({ depthMax: SETTINGS_DEPTH_MAX, max: SETTINGS_KEYS_MAX });
    const got = parseYaml(source, 0, source.length, keys);
    if (got.problem) c.problem(got.problem.pos, got.problem.what);
    keys.emit(c, got.stop, Boolean(got.problem));
  } catch (err) {
    c.problem(0, `the reader stopped: ${clip(String(err && err.message ? err.message : err), 120)}`);
  }
  return c.done();
}
