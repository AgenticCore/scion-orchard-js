// The reader of Python: .py
//
// Our own small reader: a tokenizer (strings with their prefixes, long strings, the {…}
// parts of f-strings, comments, brackets), the logical lines of the file (a bracket that
// is open, or a backslash at the end, joins lines), and their indentation. Indentation
// decides what stands in what: the block of a `def` or a `class` is every following line
// that is indented deeper than its first line.
//
// PIECES it finds
//   function   a `def` at the level of the module (also `async def`); its span starts at
//              its first decorator
//   class      a `class` at the level of the module, and a class inside a class
//   method     a `def` inside a class; a property setter is "User.set name", a deleter
//              "User.del name"
//   variable   every name bound at the level of the module (`X = …`, `x: int = …`,
//              `a, b = …`, `a = b = …`), the first time it is bound
//   table      a CREATE TABLE in a string; `__tablename__ = 'x'` and `db_table = 'x'` in a class
//   Exported: when the module has `__all__` with plain strings, exactly the names in it;
//   else every name that does not start with "_" (names like `__init__` count as reachable).
//   A method is exported when its class is and its own name is.
//
// REFS it finds
//   import     `import a.b` (name "*", as "a.b"), `import a.b as c` (name "*", as "c"),
//              `from a import b as c` (name "b", as "c"), `from a import *` (name "*", no as),
//              relative imports with their dots in `module` (".", "..pkg.mod"), also inside
//              a function
//   call       a called name: `a.b.c()` gives name "c", on "a.b"; a decorator with brackets
//   ref        a decorator without brackets (`@staticmethod`, `@login_required`)
//   extends    `class X(Base, mod.Other)`: one per base that is a name
//   route      `@app.route('/x', methods=['GET', 'POST'])` (one per method; GET when none is
//              written) and `@app.get('/x')`, `@router.post('/x')`…: the ref stands in the
//              decorated function, which is its handler
//   http-call  requests / httpx / session / client / http / api `.get('/x')`…,
//              `.request('POST', '/x')`, `urlopen('…')`
//   sql, table the tables of a string that is SQL (a docstring is never read as SQL)
//   event-emit / event-on   `.emit('name')`, `.publish('name')`; `.on('name')` (also as a
//              decorator), `.subscribe('name')`, `add_listener`, `add_event_listener`
//   key-read / key-write    get / exists / has and set / delete / setex / put on a receiver
//              named cache, redis, store, session, config, settings
//   middleware `app.add_middleware(X)`; `@app.before_request`, `@app.after_request`,
//              `@app.middleware('http')` (the name is the decorated function)
//
// WHAT IT DOES NOT FIND
//   - pieces inside a function (local functions and classes): what they call counts for
//     the function around them.
//   - attributes of a class or of `self` as pieces.
//   - a second statement after ";" on one line as a declaration (its calls are seen).
//   - a route table written as calls (Django `path('x/', view)`, `add_url_rule`).
//   - a path, an event name or a key that is not one plain string (an f-string with a
//     part is not plain). Environment variables are not read as keys.
//   - names that are only handed on without a call.

import { tokenize, matchBrackets, collector, readQuoted, splitArgs, receiverOf, lastSegment, httpName, clip, HTTP_METHODS, isWord as W, isPunct as P } from './tokens.mjs';

export const LANGUAGE = 'python';
export const EXTENSIONS = ['.py'];

export function read(text, options) {
  const source = typeof text === 'string' ? text : '';
  const path = options && typeof options.path === 'string' ? options.path : '';
  const c = collector(source, path);
  try {
    parse(source, c);
  } catch (err) {
    c.problem(0, `the reader stopped early: ${clip(String(err && err.message ? err.message : err), 120)}`);
  }
  return c.done();
}

// ── the tokenizer of Python ──────────────────────────────────────────────────

const PREFIX = /^(?:[rR][bBfF]?|[bBfF][rR]?|[uU])$/;
const isLetter = (ch) => (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122);

// The {…} parts of an f-string between a and b: their tokens (`parts`), and the text with
// each part replaced (`sqlText`), so that a filled-in part is never read as a table name.
function fparts(text, a, b, tok) {
  const ranges = [];
  let fixed = '';
  let last = a;
  let j = a;
  while (j < b) {
    if (text.charCodeAt(j) !== 123) {
      j += 1;
      continue;
    }
    if (text.charCodeAt(j + 1) === 123) {
      j += 2;
      continue;
    }
    let depth = 1;
    let e = j + 1;
    while (e < b && depth > 0) {
      const d = text.charCodeAt(e);
      if (d === 123) depth += 1;
      else if (d === 125) depth -= 1;
      e += 1;
    }
    ranges.push([j + 1, depth === 0 ? e - 1 : e]);
    fixed += `${text.slice(last, j)} "$" `;
    last = e;
    j = e;
  }
  fixed += text.slice(last, b);
  tok.sqlText = fixed;
  tok.parts = ranges.map(([s, e]) => {
    const inner = tokenize(text, PY_OPTS, s, e);
    matchBrackets(inner);
    return inner;
  });
}

// A string with a prefix: r"…", b'…', f"…", rb"""…""" and so on.
function special(text, i, to, out, push) {
  if (!isLetter(text.charCodeAt(i))) return -1;
  let j = i + 1;
  if (isLetter(text.charCodeAt(j))) j += 1;
  const q = text[j];
  if ((q !== '"' && q !== "'") || !PREFIX.test(text.slice(i, j))) return -1;
  const prefix = text.slice(i, j).toLowerCase();
  const quote = text.startsWith(q.repeat(3), j) ? q.repeat(3) : q;
  const end = readQuoted(text, j, to, quote, { multiline: quote.length === 3, escapes: true });
  const closed = end - quote.length >= j + quote.length && text.startsWith(quote, end - quote.length);
  const innerEnd = closed ? end - quote.length : end;
  const tok = push('str', text.slice(j + quote.length, innerEnd), i, end, { q: quote, prefix });
  if (prefix.includes('f')) fparts(text, j + quote.length, innerEnd, tok);
  return end;
}

const PY_OPTS = Object.freeze({
  lineComments: ['#'],
  quotes: ['"', "'"],
  tripleQuotes: ['"""', "'''"],
  puncts: ['->', ':=', '==', '!=', '<=', '>=', '**=', '//=', '+=', '-=', '*=', '/=', '%=', '|=', '&=', '^=', '...'],
  special,
});

// ── words and names the walk knows ───────────────────────────────────────────

const PY_KEYWORDS = new Set(['if', 'elif', 'else', 'for', 'while', 'try', 'except', 'finally', 'with', 'return', 'raise', 'pass', 'break', 'continue', 'lambda', 'assert', 'global', 'nonlocal', 'del', 'yield', 'import', 'from', 'as', 'in', 'is', 'not', 'and', 'or', 'def', 'class', 'async', 'await', 'None', 'True', 'False']);
const PY_CLIENTS = new Set(['requests', 'httpx', 'session', 'client', 'http', 'api']);
const PY_STORES = new Set(['cache', 'redis', 'store', 'session', 'config', 'settings']);
const KEY_READS = new Set(['get', 'exists', 'has']);
const KEY_WRITES = new Set(['set', 'delete', 'setex', 'put']);
const EVENT_EMIT = new Set(['emit', 'publish']);
const EVENT_ON = new Set(['on', 'subscribe', 'add_listener', 'add_event_listener']);
const MIDDLEWARE_MARKS = new Set(['before_request', 'after_request', 'before_app_request', 'teardown_request']);
const TABLE_NAMES = new Set(['__tablename__', 'db_table']);

const isPublic = (name) => !name.startsWith('_') || (name.length > 4 && name.startsWith('__') && name.endsWith('__'));

// ── the walk ─────────────────────────────────────────────────────────────────

function parse(text, c) {
  const toks = tokenize(text, PY_OPTS);
  for (const p of matchBrackets(toks)) c.problem(p.pos, p.what);
  const n = toks.length;

  // The logical lines: { a, b, indent }, the tokens toks[a .. b).
  const lines = [];
  for (let k = 0; k < n; ) {
    let j = k;
    while (j < n) {
      const t = toks[j];
      if (j > k && t.nl && !P(toks[j - 1], '\\')) break;
      if (t.t === 'punct' && (t.v === '(' || t.v === '[' || t.v === '{') && t.mate < n) j = t.mate + 1;
      else j += 1;
    }
    lines.push({ a: k, b: j, indent: c.idx.columnOf(toks[k].pos) });
    k = j;
  }

  const top = new Map(); // a name at the level of the module -> its piece
  const members = new Map(); // the piece of a class -> the pieces that stand in it
  let all = null; // the names of __all__, when the module has one

  const plainStr = (tk, arg) => {
    if (!arg || arg[1] - arg[0] !== 1) return null;
    const t = tk[arg[0]];
    if (t.t !== 'str' || (t.parts && t.parts.length) || (t.prefix && t.prefix.includes('b'))) return null;
    return t.v;
  };

  // A chain of names that starts at s: the index just after it (s when there is none).
  const chainEnd = (tk, s, limit) => {
    let e = s;
    while (e < limit && tk[e].t === 'word') {
      e += 1;
      if (e + 1 < limit && P(tk[e], '.') && tk[e + 1].t === 'word') e += 1;
      else break;
    }
    return e;
  };
  const chainText = (tk, s, e) => text.slice(tk[s].pos, tk[e - 1].end).replace(/\s+/g, '');

  // ── refs ───────────────────────────────────────────────────────────────────

  // A channel point at the call tk[k]. Returns true when the call was one.
  function channelPoint(tk, k, name, on, open, from) {
    const close = Math.min(tk[open].mate, tk.length);
    const args = splitArgs(tk, open + 1, close);
    const s0 = plainStr(tk, args[0]);
    const seg = lastSegment(on);
    const pos = tk[k].pos;
    if (seg && PY_CLIENTS.has(seg) && s0 !== null) {
      let hit = null;
      if (HTTP_METHODS.includes(name)) hit = httpName(name, s0);
      else if (name === 'request' && /^[A-Za-z]+$/.test(s0)) {
        const s1 = plainStr(tk, args[1]);
        hit = s1 !== null ? httpName(s0, s1) : null;
      }
      if (hit) {
        c.ref('http-call', from, hit, pos, { on });
        return true;
      }
    }
    if (name === 'urlopen' && s0 !== null) {
      const hit = httpName('GET', s0);
      if (hit) {
        c.ref('http-call', from, hit, pos, { on });
        return true;
      }
    }
    if (s0 !== null && s0 !== '') {
      if (seg && PY_STORES.has(seg) && (KEY_READS.has(name) || KEY_WRITES.has(name))) {
        c.ref(KEY_READS.has(name) ? 'key-read' : 'key-write', from, s0, pos, { on });
        return true;
      }
      if (on !== null && EVENT_EMIT.has(name)) {
        c.ref('event-emit', from, s0, pos, { on });
        return true;
      }
      if (on !== null && EVENT_ON.has(name)) {
        c.ref('event-on', from, s0, pos, { on });
        return true;
      }
    }
    if (name === 'add_middleware' && on !== null && args[0]) {
      const e = chainEnd(tk, args[0][0], args[0][1]);
      if (e > args[0][0]) {
        c.ref('middleware', from, chainText(tk, args[0][0], e), pos, { on });
        return true;
      }
    }
    return false;
  }

  // The refs of tk[a .. b), all standing in the piece `from`.
  function scanRange(tk, a, b, from) {
    for (let k = a; k < b && k < tk.length; k++) {
      const t = tk[k];
      if (t.t === 'str') {
        if (!(t.prefix && t.prefix.includes('b'))) c.sql(typeof t.sqlText === 'string' ? t.sqlText : t.v, t.pos, t.end, from);
        if (t.parts) for (const part of t.parts) scanRange(part, 0, part.length, from);
        continue;
      }
      if (t.t !== 'word' || !P(tk[k + 1], '(')) continue;
      const before = tk[k - 1];
      if (!P(before, '.') && PY_KEYWORDS.has(t.v)) continue;
      if (W(before, 'def') || W(before, 'class')) continue;
      const on = receiverOf(text, tk, k);
      if (channelPoint(tk, k, t.v, on, k + 1, from)) continue;
      c.ref('call', from, t.v, t.pos, { on });
    }
  }

  // One line that is no declaration. A line that is only a string is a docstring (or a
  // note): it is not read.
  function scanLine(ln, from) {
    if (ln.b - ln.a === 1 && toks[ln.a].t === 'str') return;
    scanRange(toks, ln.a, ln.b, from);
  }

  // The methods a route decorator names: ['GET'] when none is written, [] when they
  // cannot be read.
  function methodsOf(args) {
    for (const [s, e] of args) {
      if (!W(toks[s], 'methods') || !P(toks[s + 1], '=')) continue;
      const out = [];
      for (let j = s + 2; j < e; j++) {
        const t = toks[j];
        if (t.t === 'str' && /^[A-Za-z]+$/.test(t.v)) out.push(t.v.toUpperCase());
        else if (t.t === 'word') return [];
      }
      return out;
    }
    return ['GET'];
  }

  // One decorator line of the piece `from` (the function or the class it stands on).
  function decoratorRefs(ln, from, decorated) {
    const pos = toks[ln.a].pos;
    const s = ln.a + 1;
    const e = chainEnd(toks, s, ln.b);
    if (e === s) {
      scanRange(toks, s, ln.b, from);
      return;
    }
    const name = toks[e - 1].v;
    const on = e - s > 1 ? chainText(toks, s, e - 2) : null;
    const open = P(toks[e], '(') && e < ln.b ? e : -1;
    let handled = false;
    if (open >= 0 && on !== null) {
      const args = splitArgs(toks, open + 1, Math.min(toks[open].mate, ln.b));
      const s0 = plainStr(toks, args[0]);
      if (s0 !== null && (name === 'route' || HTTP_METHODS.includes(name))) {
        const methods = name === 'route' ? methodsOf(args) : [name];
        for (const m of methods) {
          const hit = httpName(m, s0);
          if (!hit) continue;
          c.ref('route', from, hit, pos, { on });
          handled = true;
        }
      } else if (s0 !== null && s0 !== '' && name === 'on') {
        c.ref('event-on', from, s0, pos, { on });
        handled = true;
      } else if (name === 'middleware') {
        c.ref('middleware', from, decorated, pos, { on });
        handled = true;
      }
    } else if (open < 0 && on !== null && MIDDLEWARE_MARKS.has(name)) {
      c.ref('middleware', from, decorated, pos, { on });
      handled = true;
    }
    if (!handled && open < 0) c.ref('ref', from, name, pos, { on });
    scanRange(toks, handled && open >= 0 ? open + 1 : s, ln.b, from);
  }

  function importLine(ln, from) {
    const pos = toks[ln.a].pos;
    let j = ln.a;
    const dotted = () => {
      let s = '';
      while (j < ln.b && toks[j].t === 'word' && toks[j].v !== 'import') {
        s += toks[j].v;
        j += 1;
        if (j + 1 < ln.b && P(toks[j], '.') && toks[j + 1].t === 'word') {
          s += '.';
          j += 1;
        } else break;
      }
      return s;
    };
    if (W(toks[j], 'import')) {
      j += 1;
      while (j < ln.b) {
        const mod = dotted();
        if (mod === '') break;
        let other = null;
        if (W(toks[j], 'as') && j + 1 < ln.b && toks[j + 1].t === 'word') {
          other = toks[j + 1].v;
          j += 2;
        }
        c.ref('import', from, '*', pos, { module: mod, as: other || mod });
        if (!P(toks[j], ',') || j >= ln.b) break;
        j += 1;
      }
      return;
    }
    j += 1;
    let dots = '';
    while (j < ln.b && toks[j].t === 'punct' && (toks[j].v === '.' || toks[j].v === '...')) {
      dots += toks[j].v;
      j += 1;
    }
    const mod = dots + dotted();
    if (mod === '' || !W(toks[j], 'import') || j >= ln.b) {
      c.problem(pos, 'an import line could not be read');
      return;
    }
    j += 1;
    if (P(toks[j], '*')) {
      c.ref('import', from, '*', pos, { module: mod });
      return;
    }
    let a = j;
    let b = ln.b;
    if (P(toks[j], '(')) {
      a = j + 1;
      b = Math.min(toks[j].mate, ln.b);
    }
    for (const [s, e] of splitArgs(toks, a, b)) {
      if (toks[s].t !== 'word') continue;
      const other = W(toks[s + 1], 'as') && s + 2 < e ? toks[s + 2].v : null;
      c.ref('import', from, toks[s].v, pos, { module: mod, as: other });
    }
  }

  // ── declarations ───────────────────────────────────────────────────────────

  // The first line after the block of line L (a block: the lines indented deeper).
  function blockEnd(L, lb) {
    let M = L + 1;
    while (M < lb && lines[M].indent > lines[L].indent) M += 1;
    return M;
  }

  // The ":" that ends the head of a `def` or a `class`, looked for from j; -1 when none.
  function colonOf(from, b) {
    let j = from;
    while (j < b) {
      const t = toks[j];
      if (P(t, ':')) return j;
      if (t.t === 'punct' && (t.v === '(' || t.v === '[' || t.v === '{') && t.mate > j) j = t.mate + 1;
      else j += 1;
    }
    return -1;
  }

  // The names a line binds at the level of the module or of a class.
  function assignment(ln, scope) {
    const a = ln.a;
    const t0 = toks[a];
    if (t0.t !== 'word' || PY_KEYWORDS.has(t0.v) || ln.b - a < 2) return;
    const pos = t0.pos;
    const end = toks[ln.b - 1].end;
    if (t0.v === '__all__' && scope.kind === 'module' && (P(toks[a + 1], '=') || P(toks[a + 1], '+='))) {
      if (!all) all = new Set();
      for (let j = a + 2; j < ln.b; j++) if (toks[j].t === 'str') all.add(toks[j].v);
    }
    let targets = [];
    let sigTail = '';
    if (P(toks[a + 1], ':')) {
      let eq = a + 2;
      while (eq < ln.b && !P(toks[eq], '=')) eq = toks[eq].t === 'punct' && (toks[eq].v === '(' || toks[eq].v === '[' || toks[eq].v === '{') && toks[eq].mate > eq ? toks[eq].mate + 1 : eq + 1;
      targets = [t0.v];
      sigTail = text.slice(toks[a + 1].pos, eq < ln.b ? toks[eq].pos : end);
    } else {
      let pending = [];
      let j = a;
      while (j + 1 < ln.b && toks[j].t === 'word' && !PY_KEYWORDS.has(toks[j].v)) {
        const nx = toks[j + 1];
        if (P(nx, ',')) pending.push(toks[j].v);
        else if (P(nx, '=')) {
          targets.push(...pending, toks[j].v);
          pending = [];
        } else break;
        j += 2;
      }
    }
    if (!targets.length) return;
    if (scope.kind === 'module') {
      for (const name of targets) {
        if (top.has(name)) continue;
        top.set(name, c.piece({ kind: 'variable', name, start: pos, end, sig: targets.length === 1 ? `${name}${sigTail}` : name, exported: isPublic(name) }));
      }
      return;
    }
    const v = toks[a + 2];
    if (scope.kind === 'class' && targets.length === 1 && TABLE_NAMES.has(targets[0]) && ln.b === a + 3 && v.t === 'str' && !(v.parts && v.parts.length) && /^[A-Za-z_][\w$.]*$/.test(v.v)) {
      const piece = c.piece({ kind: 'table', name: v.v, qual: `table ${v.v}`, parent: scope.qual, start: pos, end, sig: `table ${v.v}` });
      c.ref('table', piece.qual, v.v, pos);
    }
  }

  // `def name(…):` at toks[k] on line L. Returns the last line it took, or -1.
  function defLine(L, lb, k, decos, scope) {
    const ln = lines[L];
    const nameTok = toks[k + 1];
    const open = k + 2;
    if (!nameTok || nameTok.t !== 'word' || open >= ln.b || !P(toks[open], '(') || toks[open].mate >= ln.b) return -1;
    const name = nameTok.v;
    const colon = colonOf(toks[open].mate + 1, ln.b);
    const M = blockEnd(L, lb);
    const first = toks[decos.length ? lines[decos[0]].a : ln.a];
    const last = toks[lines[M - 1].b - 1];
    const headEnd = colon >= 0 ? toks[colon].pos : toks[ln.b - 1].end;
    let qual = scope.qual;
    if (scope.kind !== 'function') {
      const marks = [];
      let special2 = null;
      for (const d of decos) {
        const s = lines[d].a + 1;
        const e = chainEnd(toks, s, lines[d].b);
        if (e === s || P(toks[e], '(')) continue;
        const mark = chainText(toks, s, e);
        if (mark === 'staticmethod' || mark === 'classmethod' || mark === 'property') marks.push(mark);
        else if (mark.endsWith('.setter')) special2 = 'set';
        else if (mark.endsWith('.deleter')) special2 = 'del';
      }
      const inClass = scope.kind === 'class';
      const piece = c.piece({
        kind: inClass ? 'method' : 'function',
        name,
        parent: inClass ? scope.qual : null,
        qual: inClass && special2 ? `${scope.qual}.${special2} ${name}` : undefined,
        start: first.pos,
        end: last.end,
        sig: `${marks.map((m) => `@${m} `).join('')}${special2 ? `@${special2} ` : ''}${text.slice(toks[ln.a].pos, headEnd)}`,
        exported: isPublic(name),
      });
      qual = piece.qual;
      if (inClass) scope.list.push(piece);
      else if (!top.has(name)) top.set(name, piece);
    }
    for (const d of decos) decoratorRefs(lines[d], qual, name);
    scanRange(toks, open, colon >= 0 ? colon : ln.b, qual);
    if (colon >= 0 && colon + 1 < ln.b) scanRange(toks, colon + 1, ln.b, qual);
    walk(L + 1, M, { qual, kind: 'function', list: null });
    return M - 1;
  }

  // `class Name(Base):` at toks[k] on line L. Returns the last line it took, or -1.
  function classLine(L, lb, k, decos, scope) {
    const ln = lines[L];
    const nameTok = toks[k + 1];
    if (!nameTok || nameTok.t !== 'word' || k + 2 > ln.b) return -1;
    const name = nameTok.v;
    let j = k + 2;
    let bases = [];
    if (j < ln.b && P(toks[j], '(') && toks[j].mate < ln.b) {
      bases = splitArgs(toks, j + 1, toks[j].mate);
      j = toks[j].mate + 1;
    }
    const colon = colonOf(j, ln.b);
    const M = blockEnd(L, lb);
    const first = toks[decos.length ? lines[decos[0]].a : ln.a];
    const last = toks[lines[M - 1].b - 1];
    const headEnd = colon >= 0 ? toks[colon].pos : toks[ln.b - 1].end;
    if (scope.kind === 'function') {
      for (const d of decos) decoratorRefs(lines[d], scope.qual, name);
      scanRange(toks, k + 2, ln.b, scope.qual);
      walk(L + 1, M, { qual: scope.qual, kind: 'function', list: null });
      return M - 1;
    }
    const inClass = scope.kind === 'class';
    const piece = c.piece({ kind: 'class', name, parent: inClass ? scope.qual : null, start: first.pos, end: last.end, sig: text.slice(toks[k].pos, headEnd), exported: isPublic(name) });
    const list = [];
    members.set(piece, list);
    if (inClass) scope.list.push(piece);
    else if (!top.has(name)) top.set(name, piece);
    for (const [s, e] of bases) {
      if (e - s >= 2 && P(toks[s + 1], '=')) continue;
      const ce = chainEnd(toks, s, e);
      if (ce === s || P(toks[ce], '(')) continue;
      c.ref('extends', piece.qual, toks[ce - 1].v, toks[s].pos, { on: ce - s > 1 ? chainText(toks, s, ce - 2) : null });
    }
    for (const d of decos) decoratorRefs(lines[d], piece.qual, name);
    scanRange(toks, k + 2, colon >= 0 ? colon : ln.b, piece.qual);
    if (colon >= 0 && colon + 1 < ln.b) scanRange(toks, colon + 1, ln.b, piece.qual);
    walk(L + 1, M, { qual: piece.qual, kind: 'class', list });
    return M - 1;
  }

  // The lines la .. lb of one scope: { qual, kind: 'module' | 'class' | 'function', list }.
  function walk(la, lb, scope) {
    let decos = [];
    for (let L = la; L < lb; L++) {
      const ln = lines[L];
      if (P(toks[ln.a], '@')) {
        decos.push(L);
        continue;
      }
      let k = ln.a;
      if (W(toks[k], 'async') && W(toks[k + 1], 'def') && k + 1 < ln.b) k += 1;
      let took = -1;
      if (W(toks[k], 'def')) took = defLine(L, lb, k, decos, scope);
      else if (W(toks[k], 'class') && k === ln.a) took = classLine(L, lb, k, decos, scope);
      if (took >= L) {
        decos = [];
        L = took;
        continue;
      }
      for (const d of decos) scanRange(toks, lines[d].a + 1, lines[d].b, scope.qual);
      decos = [];
      if (W(toks[ln.a], 'import') || W(toks[ln.a], 'from')) {
        importLine(ln, scope.qual);
        continue;
      }
      if (scope.kind !== 'function') assignment(ln, scope);
      scanLine(ln, scope.qual);
    }
    for (const d of decos) scanRange(toks, lines[d].a + 1, lines[d].b, scope.qual);
  }

  walk(0, lines.length, { qual: '', kind: 'module', list: null });

  if (all) for (const [name, piece] of top) piece.exported = all.has(name);
  for (const [cls, list] of members) for (const p of list) p.exported = cls.exported && isPublic(p.name);
}
