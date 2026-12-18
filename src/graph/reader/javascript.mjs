// The reader of JavaScript and TypeScript: .js .mjs .cjs .jsx and
// .ts .tsx .mts .cts. One file for both: TypeScript is read by the same walk with the
// type forms switched on (the entry TYPESCRIPT at the end of the exports).
//
// It is our own small reader, not a full grammar: a tokenizer (strings, templates with
// their ${…} parts, regular expressions, comments, brackets) and a walk over the
// statements at the top of the file and the members of its classes.
//
// PIECES it finds
//   function   a function declaration; an arrow function or a function expression bound to
//              a name at the top of the file (`const f = () => …`); `exports.f = function…`;
//              a function in the object of `module.exports = { … }`; `export default` of one
//   class      a class declaration, a class bound to a name
//   method     the methods of a class, its getters and setters (qual "User.get name",
//              "User.set name"), fields that hold a function (`save = async () => …`)
//   variable   an EXPORTED constant or variable at the top of the file (one that is not
//              exported is not a piece; what it calls counts for the file)
//   type       TypeScript: `type`, `interface`, `enum` (their signature ends in the start of
//              their body hash: for a type the body is the contract)
//   route      a route definition `app.get('/path', handler)`: the piece spans the call, so
//              what an inline handler does stands in the route
//   table      a CREATE TABLE in a string
//   Exported: `export`, `export default`, `export { a }`, `module.exports`, `exports.x`.
//   A method is exported when its class is and it is not private (#name, private, protected).
//
// REFS it finds
//   import     `import`, `require('x')`, `import('x')` with a plain string, each with the
//              names taken (see `as` in tokens.mjs); re-exports (`re: true`)
//   call       a called name: `a.b.c()` gives name "c", on "a.b"
//   ref        `new X`, a component in JSX (`<Button />`)
//   extends    `class A extends B`, `implements` and `interface A extends B` of TypeScript
//   http-call  fetch('/path', { method }), axios.get('/x') and the like, axios({ url, method })
//   route      app.get('/path', h), router.post(…): receivers named app, router, server,
//              routes, and every name the file itself binds to express(), express.Router(),
//              Router(), fastify(), new Hono() / Koa() / Router()
//   sql, table the tables of a string that is SQL
//   event-emit / event-on   emit('name'), on('name'), once, addListener, addEventListener,
//              new CustomEvent('name')
//   key-read / key-write    localStorage / sessionStorage getItem, setItem, removeItem;
//              get / has / set / delete on a receiver named store, storage, cache, cookies,
//              session, config, settings
//   middleware app.use(x), one ref per argument, in the order written
//
// WHAT IT DOES NOT FIND (said plainly, so nobody relies on it)
//   - pieces inside a function (local functions and classes): what they call counts for
//     the piece around them. Declarations inside a block at the top (if, try) are not pieces.
//   - a name that is only handed on without a call (`map(helper)`) is no ref.
//   - a path, an event name or a key that is not one plain string. One exception: a
//     template whose ${…} parts each stand for a whole part of a path
//     (`/api/users/${id}` gives "/api/users/{id}").
//   - the method of a fetch whose options are not written as an object right there.
//   - TypeScript namespaces, overload lines without a body, decorators as refs.
//   - JSX text is not read in a mode of its own: an apostrophe in the text of an element
//     can hide the rest of that line.
//   - no types are followed: which class a receiver is, is left to the links (graph/links.mjs).

import { tokenize, matchBrackets, collector, readQuoted, skipAngles, splitArgs, receiverOf, receiverStart, lastSegment, httpName, clip, isWord as W, isPunct as P } from './tokens.mjs';

export const LANGUAGE = 'javascript';
export const EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx'];

export function read(text, options) {
  return readSource(text, options, false);
}

export const TYPESCRIPT = Object.freeze({
  LANGUAGE: 'typescript',
  EXTENSIONS: Object.freeze(['.ts', '.tsx', '.mts', '.cts']),
  read: (text, options) => readSource(text, options, true),
});

function readSource(text, options, ts) {
  const source = typeof text === 'string' ? text : '';
  const path = options && typeof options.path === 'string' ? options.path : '';
  const c = collector(source, path);
  try {
    parse(source, path, ts, c);
  } catch (err) {
    c.problem(0, `the reader stopped early: ${clip(String(err && err.message ? err.message : err), 120)}`);
  }
  return c.done();
}

// ── the tokenizer of JavaScript ──────────────────────────────────────────────

const REGEX_AFTER = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await', 'instanceof']);

function regexMayStart(out) {
  const p = out[out.length - 1];
  if (!p) return true;
  if (p.t === 'word') return REGEX_AFTER.has(p.v);
  if (p.t !== 'punct') return false;
  return p.v !== ')' && p.v !== ']' && p.v !== '}' && p.v !== '<';
}

// text[j] is just after "${": the index of the "}" that closes it (or `to`).
function holeEnd(text, from, to) {
  let depth = 1;
  let j = from;
  while (j < to) {
    const ch = text.charCodeAt(j);
    if (ch === 123) depth += 1;
    else if (ch === 125) {
      depth -= 1;
      if (depth === 0) return j;
    } else if (ch === 34 || ch === 39) {
      j = readQuoted(text, j, to, text[j]);
      continue;
    } else if (ch === 96) {
      j = templateEnd(text, j, to);
      continue;
    }
    j += 1;
  }
  return to;
}

// text[i] is a backtick: the index just after the backtick that closes the template.
function templateEnd(text, i, to) {
  let j = i + 1;
  while (j < to) {
    const ch = text.charCodeAt(j);
    if (ch === 92) j += 2;
    else if (ch === 96) return j + 1;
    else if (ch === 36 && text.charCodeAt(j + 1) === 123) j = Math.min(holeEnd(text, j + 2, to) + 1, to);
    else j += 1;
  }
  return to;
}

// A template: one token of the type 'str' whose v is the fixed text with "${}" where a
// part stood; `holes` are the texts of the parts and `parts` their tokens (so a call
// inside ${…} is seen).
function template(text, i, to, push) {
  let j = i + 1;
  let fixed = '';
  const ranges = [];
  while (j < to) {
    const ch = text.charCodeAt(j);
    if (ch === 92) {
      fixed += text.slice(j, j + 2);
      j += 2;
    } else if (ch === 96) {
      j += 1;
      break;
    } else if (ch === 36 && text.charCodeAt(j + 1) === 123) {
      const e = holeEnd(text, j + 2, to);
      ranges.push([j + 2, e]);
      fixed += '${}';
      j = Math.min(e + 1, to);
    } else {
      fixed += text[j];
      j += 1;
    }
  }
  const end = Math.min(j, to);
  const tok = push('str', fixed, i, end, { q: '`' });
  tok.holes = ranges.map(([a, b]) => text.slice(a, b).trim());
  tok.parts = ranges.map(([a, b]) => {
    const inner = tokenize(text, JS_OPTS, a, b);
    matchBrackets(inner);
    return inner;
  });
  return end;
}

function special(text, i, to, out, push) {
  const ch = text.charCodeAt(i);
  if (ch === 96) return template(text, i, to, push);
  if (ch === 47) {
    const next = text.charCodeAt(i + 1);
    if (next === 47 || next === 42 || !regexMayStart(out)) return -1;
    let j = i + 1;
    let inClass = false;
    while (j < to) {
      const e = text.charCodeAt(j);
      if (e === 10) return -1;
      if (e === 92) {
        j += 2;
        continue;
      }
      if (e === 91) inClass = true;
      else if (e === 93) inClass = false;
      else if (e === 47 && !inClass) break;
      j += 1;
    }
    if (j >= to) return -1;
    j += 1;
    while (j < to && text.charCodeAt(j) >= 97 && text.charCodeAt(j) <= 122) j += 1;
    push('regex', '', i, j);
    return j;
  }
  if (ch === 35 && i === 0 && text.charCodeAt(1) === 33) {
    const e = text.indexOf('\n');
    return e < 0 || e > to ? to : e;
  }
  return -1;
}

const JS_OPTS = Object.freeze({
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  quotes: ['"', "'"],
  puncts: ['=>', '?.', '...'],
  wordChars: '$',
  special,
});

// ── words and names the walk knows ───────────────────────────────────────────

const DOTS = ['.', '?.'];
const isDot = (t) => Boolean(t) && t.t === 'punct' && (t.v === '.' || t.v === '?.');
const isOpen = (t) => Boolean(t) && t.t === 'punct' && (t.v === '(' || t.v === '[' || t.v === '{');
const isClose = (t) => Boolean(t) && t.t === 'punct' && (t.v === ')' || t.v === ']' || t.v === '}');

const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'function', 'await', 'super', 'do', 'else', 'in', 'of', 'void', 'delete', 'throw', 'yield', 'case', 'with', 'instanceof', 'class', 'new', 'import', 'export', 'default', 'const', 'let', 'var', 'try', 'finally', 'break', 'continue']);
const NOT_AN_END = new Set(['return', 'typeof', 'new', 'in', 'of', 'instanceof', 'await', 'yield', 'void', 'delete', 'extends', 'as', 'else', 'case', 'throw', 'satisfies', 'is', 'keyof', 'readonly', 'infer', 'implements']);
const NOT_A_START = new Set(['in', 'of', 'instanceof', 'as', 'satisfies', 'extends', 'is', 'implements']);
const MEMBER_MODS = new Set(['static', 'async', 'get', 'set', 'public', 'private', 'protected', 'readonly', 'abstract', 'override', 'declare', 'accessor']);
const MOD_STOP = new Set(['(', '=', ';', ':', '?', '!', '<', '}', ',']);
const TYPE_BEFORE = new Set([':', '|', '&', '<', ',', '=>', '(']);
const TYPE_WORD_BEFORE = new Set(['is', 'extends', 'keyof', 'typeof', 'infer', 'readonly', 'asserts']);
const GENERIC_NOT = new Set(['+', '-', '*', '/', '!', '=', '?', '%', '^', '~']);
const JSX_BEFORE = new Set(['(', ',', '=', '?', ':', '{', '}', '>', '[', '&', '|', '=>', ';']);

const METHOD_NAMES = new Set(['get', 'post', 'put', 'delete', 'patch', 'head', 'options', 'del', 'all']);
const SERVER_NAMES = ['app', 'router', 'server', 'routes'];
const SERVER_MAKERS = new Set(['express', 'fastify', 'Router']);
const SERVER_CLASSES = new Set(['Hono', 'Koa', 'Router', 'KoaRouter', 'Elysia']);
const CLIENT_NAMES = ['axios', 'http', 'https', 'api', 'client', 'apiClient', 'httpClient', 'request', 'superagent', 'got', 'ky', '$http', '$'];
const BARE_CLIENTS = new Set(['axios', 'ky', 'got', 'request', 'superagent']);
const FETCH_ON = new Set(['window', 'self', 'globalThis']);
const WEB_STORES = new Set(['localStorage', 'sessionStorage']);
const STORE_NAMES = new Set(['store', 'storage', 'cache', 'cookies', 'Cookies', 'session', 'config', 'settings']);
const KEY_READS = new Set(['get', 'has']);
const KEY_WRITES = new Set(['set', 'delete', 'remove', 'put']);
const EVENT_ON = new Set(['on', 'once', 'addListener', 'addEventListener', 'prependListener']);

// Does a line break between `prev` and `next` end the statement? (No ";" was written.)
function lineEndsStatement(prev, next) {
  if (!next.nl) return false;
  const ended = prev.t === 'str' || prev.t === 'num' || prev.t === 'regex' || (prev.t === 'word' && !NOT_AN_END.has(prev.v)) || isClose(prev);
  if (!ended) return false;
  if (next.t === 'word') return !NOT_A_START.has(next.v);
  if (next.t === 'num') return true;
  if (next.t === 'str') return next.q !== '`';
  return next.t === 'punct' && (next.v === '@' || next.v === '#');
}

// The index where the statement or the expression that starts at k ends (not included):
// at a ";", at a closing bracket of the group around it, at a "," when commaStops, or at
// a line break that ends it.
function stmtEnd(toks, k, b, commaStops) {
  let j = k;
  while (j < b) {
    const t = toks[j];
    if (j > k && lineEndsStatement(toks[j - 1], t)) return j;
    if (t.t === 'punct') {
      if (t.v === ';') return j;
      if (commaStops && t.v === ',') return j;
      if (isClose(t)) return j;
      if (isOpen(t)) {
        j = t.mate + 1;
        continue;
      }
    }
    j += 1;
  }
  return Math.min(j, b);
}

// ── the walk ─────────────────────────────────────────────────────────────────

function parse(text, path, ts, c) {
  const toks = tokenize(text, JS_OPTS);
  for (const p of matchBrackets(toks)) c.problem(p.pos, p.what);
  const n = toks.length;
  const jsx = !/\.(ts|mts|cts)$/i.test(path);
  const servers = new Set(SERVER_NAMES);
  const clients = new Set(CLIENT_NAMES);
  const top = new Map(); // a name at the top of the file -> its piece
  const members = new Map(); // the piece of a class -> [{ piece, hidden }]
  const variables = []; // the variable pieces: taken out at the end when not exported
  const exportedNames = new Set(); // names exported after they were declared

  const endOf = (k) => (k <= 0 ? 0 : k > n ? text.length : toks[k - 1].end);
  const register = (name, piece) => {
    if (!top.has(name)) top.set(name, piece);
  };

  // The names a file binds to a server or to a client of its own.
  for (let k = 0; k + 3 < n; k++) {
    if (toks[k].t !== 'word' || !P(toks[k + 1], '=')) continue;
    const a = toks[k + 2];
    const b = toks[k + 3];
    const d = toks[k + 4];
    if (!a || a.t !== 'word') continue;
    if (SERVER_MAKERS.has(a.v) && P(b, '(')) servers.add(toks[k].v);
    else if (a.v === 'express' && P(b, '.') && W(d, 'Router')) servers.add(toks[k].v);
    else if (a.v === 'new' && b.t === 'word' && SERVER_CLASSES.has(b.v)) servers.add(toks[k].v);
    else if (a.v === 'axios' && P(b, '.') && W(d, 'create')) clients.add(toks[k].v);
  }

  // ── refs ───────────────────────────────────────────────────────────────────

  // The names a pattern binds: [{ key, local }] of `{ a, b: c, ...d }` or `[a, b]`.
  function patternNames(tk, open, out = [], depth = 0) {
    if (depth > 8) return out;
    const object = tk[open].v === '{';
    for (const [s, e] of splitArgs(tk, open + 1, Math.min(tk[open].mate, tk.length))) {
      let j = s;
      if (P(tk[j], '...')) j += 1;
      let key = null;
      if (object && j + 1 < e && P(tk[j + 1], ':')) {
        key = tk[j].v;
        j += 2;
      }
      const t = tk[j];
      if (!t || j >= e) continue;
      if (t.t === 'word') out.push({ key: key || t.v, local: t.v });
      else if (P(t, '{') || P(t, '[')) patternNames(tk, j, out, depth + 1);
    }
    return out;
  }

  // The names an import through a call is bound to: tk[k] is the called word.
  function boundNames(tk, k, close) {
    let s = k - 1;
    if (W(tk[s], 'await')) s -= 1;
    if (!P(tk[s], '=')) return [{ name: '*', as: null, re: false }];
    const target = tk[s - 1];
    if (W(target, 'exports') && P(tk[s - 2], '.') && W(tk[s - 3], 'module')) return [{ name: '*', as: null, re: true }];
    if (target && target.t === 'word') {
      const prop = P(tk[close + 1], '.') && tk[close + 2] && tk[close + 2].t === 'word' && !P(tk[close + 3], '(') ? tk[close + 2].v : null;
      return [{ name: prop || '*', as: target.v, re: false }];
    }
    if (P(target, '}') && target.mate >= 0) {
      const out = patternNames(tk, target.mate).map((p) => ({ name: p.key, as: p.local === p.key ? null : p.local, re: false }));
      if (out.length) return out;
    }
    return [{ name: '*', as: null, re: false }];
  }

  // An import written as a call with one plain string. Returns true when it was one.
  function importCall(tk, k, open, close, from) {
    const args = splitArgs(tk, open + 1, Math.min(close, tk.length));
    if (args.length !== 1 || args[0][1] - args[0][0] !== 1) return false;
    const s = tk[args[0][0]];
    if (s.t !== 'str' || (s.parts && s.parts.length)) return false;
    for (const b of boundNames(tk, k, close)) c.ref('import', from, b.name, tk[k].pos, { module: s.v, as: b.as, re: b.re });
    return true;
  }

  // The path a string token names; null when it is put together in a way that would
  // have to be guessed.
  function pathOf(s) {
    if (!s.parts || !s.parts.length) return s.v;
    const segs = s.v.split('${}');
    let out = segs[0];
    if (!(out.startsWith('/') || /^https?:\/\//i.test(out))) return null;
    for (let h = 0; h < s.holes.length; h++) {
      const next = segs[h + 1] || '';
      if (out.includes('?')) {
        out += `x${next}`;
        continue;
      }
      const whole = out.endsWith('/') && (next === '' || next[0] === '/' || next[0] === '?' || next[0] === '#');
      if (!whole) return null;
      const hole = s.holes[h];
      const name = /^[A-Za-z_$][\w$.]*$/.test(hole) ? hole.split('.').pop() : 'x';
      out += `{${name}}${next}`;
    }
    return out;
  }

  // The plain string a key of an object written right there holds: undefined when the key
  // is not there, null when its value is not one plain string.
  function objectText(tk, arg, keys) {
    const first = tk[arg[0]];
    if (!P(first, '{') || first.mate !== arg[1] - 1) return undefined;
    for (const [s, e] of splitArgs(tk, arg[0] + 1, first.mate)) {
      const key = tk[s];
      if (!key || !(key.t === 'word' || key.t === 'str') || !keys.includes(key.v) || !P(tk[s + 1], ':')) continue;
      const v = tk[s + 2];
      if (e - s === 3 && v.t === 'str') return v;
      return null;
    }
    return undefined;
  }

  // The method of a request from its options: "GET" when no options are written, null
  // when it cannot be read.
  function methodIn(tk, arg, keys) {
    if (!arg) return 'GET';
    const v = objectText(tk, arg, keys);
    if (v === undefined) return P(tk[arg[0]], '{') && tk[arg[0]].mate === arg[1] - 1 ? 'GET' : null;
    if (v === null || (v.parts && v.parts.length) || !/^[A-Za-z]+$/.test(v.v)) return null;
    return v.v.toUpperCase();
  }

  // A channel point at the call tk[k]: -1 when the call is none; else the index the scan
  // goes on from (the refs are made).
  function channelPoint(tk, k, name, on, open, close, from) {
    const last = Math.min(close, tk.length);
    const args = splitArgs(tk, open + 1, last);
    const one = (arg) => (arg && arg[1] - arg[0] === 1 ? tk[arg[0]] : null);
    const first = one(args[0]);
    const str0 = first && first.t === 'str' ? first : null;
    const plain0 = str0 && !(str0.parts && str0.parts.length) ? str0.v : null;
    const seg = lastSegment(on);
    const pos = tk[k].pos;

    if (name === 'fetch' && (on === null || FETCH_ON.has(on))) {
      const path = str0 ? pathOf(str0) : null;
      const method = methodIn(tk, args[1], ['method']);
      const hit = path !== null && method !== null ? httpName(method, path) : null;
      if (!hit) return -1;
      c.ref('http-call', from, hit, pos, { on });
      return k;
    }

    if (seg && METHOD_NAMES.has(name)) {
      const method = name === 'del' ? 'DELETE' : name.toUpperCase();
      if (servers.has(seg) && plain0 !== null && plain0.startsWith('/') && args.length >= 2) {
        const hit = httpName(method, plain0);
        if (hit) {
          const h = args[args.length - 1];
          let handler = null;
          let chain = true;
          for (let j = h[0]; j < h[1]; j++) if (!(tk[j].t === 'word' || isDot(tk[j]))) chain = false;
          if (chain && !KEYWORDS.has(tk[h[0]].v)) handler = text.slice(tk[h[0]].pos, tk[h[1] - 1].end).replace(/\s+/g, '');
          const s = receiverStart(tk, k, DOTS);
          const piece = c.piece({ kind: 'route', name: hit, qual: hit, parent: from || null, start: tk[s < 0 ? k : s].pos, end: close < tk.length ? tk[close].end : text.length, sig: hit, exported: false });
          c.ref('route', piece.qual, hit, pos, { as: handler, on });
          scanRefs(tk, open + 1, last, piece.qual);
          return Math.max(k, last);
        }
      }
      if (clients.has(seg) && str0 && name !== 'all') {
        const path = pathOf(str0);
        const hit = path !== null ? httpName(method, path) : null;
        if (hit) {
          c.ref('http-call', from, hit, pos, { on });
          return k;
        }
      }
    }

    if ((on === null && BARE_CLIENTS.has(name)) || (name === 'ajax' && seg === '$')) {
      let path = null;
      let method = null;
      if (str0) {
        path = pathOf(str0);
        method = methodIn(tk, args[1], ['method', 'type']);
      } else if (args[0]) {
        const url = objectText(tk, args[0], ['url']);
        path = url ? pathOf(url) : null;
        method = methodIn(tk, args[0], ['method', 'type']);
      }
      const hit = path !== null && method !== null ? httpName(method, path) : null;
      if (hit) {
        c.ref('http-call', from, hit, pos, { on });
        return k;
      }
    }

    if (plain0 !== null && plain0 !== '') {
      if (seg && WEB_STORES.has(seg) && (name === 'getItem' || name === 'setItem' || name === 'removeItem')) {
        c.ref(name === 'getItem' ? 'key-read' : 'key-write', from, plain0, pos, { on });
        return k;
      }
      if (seg && STORE_NAMES.has(seg) && (KEY_READS.has(name) || KEY_WRITES.has(name))) {
        c.ref(KEY_READS.has(name) ? 'key-read' : 'key-write', from, plain0, pos, { on });
        return k;
      }
      if (name === 'emit') {
        c.ref('event-emit', from, plain0, pos, { on });
        return k;
      }
      if (EVENT_ON.has(name)) {
        c.ref('event-on', from, plain0, pos, { on });
        return k;
      }
    }

    if (name === 'use' && seg && servers.has(seg) && args.length) {
      args.forEach((arg, index) => {
        const t = tk[arg[0]];
        if (index === 0 && arg[1] - arg[0] === 1 && t.t === 'str') return;
        let e = arg[0];
        while (e < arg[1] && (tk[e].t === 'word' || isDot(tk[e]))) e += 1;
        const named = e > arg[0] && !KEYWORDS.has(t.v) && t.v !== 'async' && (e === arg[1] || P(tk[e], '('));
        const what = named ? text.slice(t.pos, tk[e - 1].end).replace(/\s+/g, '') : '(inline)';
        c.ref('middleware', from, what, t.pos, { on });
      });
      return k;
    }
    return -1;
  }

  // `new X(…)`: a ref to X. Returns the index of the name, so that it is not a call too.
  function newRef(tk, k, from) {
    let j = k + 1;
    if (!tk[j] || tk[j].t !== 'word') return -1;
    while (isDot(tk[j + 1]) && tk[j + 2] && tk[j + 2].t === 'word') j += 2;
    const name = tk[j].v;
    c.ref('ref', from, name, tk[k].pos, { on: j > k + 1 ? text.slice(tk[k + 1].pos, tk[j - 1].pos).replace(/\s+/g, '') : null });
    const s = tk[j + 2];
    if ((name === 'CustomEvent' || name === 'Event') && P(tk[j + 1], '(') && s && s.t === 'str' && !(s.parts && s.parts.length) && s.v !== '') c.ref('event-emit', from, s.v, tk[k].pos);
    return j;
  }

  // A component in JSX: tk[k] is "<" and a name with a capital letter follows.
  function jsxRef(tk, k, from) {
    const nameTok = tk[k + 1];
    if (!nameTok || nameTok.t !== 'word' || nameTok.pos !== tk[k].end) return;
    const first = nameTok.v.charCodeAt(0);
    if (first < 65 || first > 90) return;
    const prev = tk[k - 1];
    const starts = !prev || (prev.t === 'punct' && JSX_BEFORE.has(prev.v)) || (prev.t === 'word' && (prev.v === 'return' || prev.v === 'default' || prev.v === 'yield'));
    if (!starts) return;
    let j = k + 1;
    while (P(tk[j + 1], '.') && tk[j + 2] && tk[j + 2].t === 'word') j += 2;
    const after = tk[j + 1];
    if (!after || W(after, 'extends')) return;
    if (!(after.t === 'word' || P(after, '>') || P(after, '/') || P(after, '{'))) return;
    c.ref('ref', from, tk[j].v, tk[k].pos, { on: j > k + 1 ? text.slice(tk[k + 1].pos, tk[j - 1].pos) : null });
  }

  // TypeScript: tk[k] is the "<" after a name. The index of the "(" when this is a call
  // with types (`create<State>(…)`), else -1.
  function genericCall(tk, k) {
    const e = skipAngles(tk, k, 60);
    if (e < 0 || !P(tk[e], '(')) return -1;
    for (let j = k + 1; j < e - 1; j++) {
      const t = tk[j];
      if (t.t === 'num' || t.t === 'regex') return -1;
      if (t.t !== 'punct') continue;
      if (GENERIC_NOT.has(t.v)) return -1;
      if ((t.v === '&' || t.v === '|') && P(tk[j + 1], t.v) && tk[j + 1].pos === t.end) return -1;
    }
    return e;
  }

  function strRefs(t, from) {
    const holes = t.parts && t.parts.length;
    c.sql(holes ? t.v.split('${}').join(' "$" ') : t.v, t.pos, t.end, from);
    if (holes) for (const part of t.parts) scanRefs(part, 0, part.length, from);
  }

  // The refs of tk[a .. b), all standing in the piece `from`. Returns the index it
  // stopped at (it may be past b when a call was read to its end).
  function scanRefs(tk, a, b, from) {
    let k = a;
    let notACall = -1;
    for (; k < b && k < tk.length; k++) {
      const t = tk[k];
      if (t.t === 'str') {
        strRefs(t, from);
        continue;
      }
      if (t.t === 'punct') {
        if (jsx && t.v === '<') jsxRef(tk, k, from);
        continue;
      }
      if (t.t !== 'word') continue;
      const prev = tk[k - 1];
      const next = tk[k + 1];
      const member = isDot(prev);
      if (!member && t.v === 'new') {
        notACall = newRef(tk, k, from);
        continue;
      }
      if (!next || next.t !== 'punct' || k === notACall) continue;
      let open = -1;
      if (next.v === '(') open = k + 1;
      else if (ts && next.v === '<') open = genericCall(tk, k + 1);
      if (open < 0) continue;
      const close = tk[open].mate;
      if (!member && t.v === 'import') {
        importCall(tk, k, open, close, from);
        continue;
      }
      if (!member && KEYWORDS.has(t.v)) continue;
      if (W(prev, 'function') || (P(prev, '*') && W(tk[k - 2], 'function'))) continue;
      if (P(tk[close + 1], '{') || (!member && t.v === 'async')) continue;
      if (!member && t.v === 'require' && importCall(tk, k, open, close, from)) continue;
      const on = receiverOf(text, tk, k, DOTS);
      const jump = channelPoint(tk, k, t.v, on, open, close, from);
      if (jump >= 0) {
        k = jump;
        continue;
      }
      c.ref('call', from, t.v, t.pos, { on });
    }
    return k;
  }

  // ── functions and values ───────────────────────────────────────────────────

  // j is just after the ")" of the parameters: the index of the "{" of the body, or -1
  // when there is none (a declaration without a body).
  function bodyAfter(j, limit) {
    for (let guard = 0; guard < 400 && j < limit; guard++) {
      const t = toks[j];
      if (t.t === 'punct') {
        if (t.v === ';' || t.v === '=' || isClose(t)) return -1;
        if (t.v === '{') {
          const p = toks[j - 1];
          const typeLiteral = ts && ((p.t === 'punct' && TYPE_BEFORE.has(p.v)) || (p.t === 'word' && TYPE_WORD_BEFORE.has(p.v)));
          if (!typeLiteral) return j;
          j = t.mate + 1;
          continue;
        }
        if (t.v === '(' || t.v === '[') {
          j = t.mate + 1;
          continue;
        }
      }
      if (!ts) return -1;
      j += 1;
    }
    return -1;
  }

  // An arrow function that starts at j: { from, arrow, isAsync, single } or null.
  function arrowAt(start) {
    let j = start;
    let isAsync = false;
    const second = toks[j + 1];
    if (W(toks[j], 'async') && second && !second.nl && (P(second, '(') || P(second, '<') || (second.t === 'word' && second.v !== 'function'))) {
      isAsync = true;
      j += 1;
    }
    if (ts && P(toks[j], '<')) {
      const e = skipAngles(toks, j);
      if (e < 0) return null;
      j = e;
    }
    const t = toks[j];
    if (!t) return null;
    if (t.t === 'word' && P(toks[j + 1], '=>')) return { from: j, arrow: j + 1, isAsync, single: true };
    if (!P(t, '(') || t.mate >= n) return null;
    let m = t.mate + 1;
    if (P(toks[m], '=>')) return { from: j, arrow: m, isAsync, single: false };
    if (!ts || !P(toks[m], ':')) return null;
    for (let guard = 0; guard < 80 && m < n; guard++) {
      const u = toks[m];
      if (u.t === 'punct') {
        if (u.v === '=>') return { from: j, arrow: m, isAsync, single: false };
        if (u.v === ';' || u.v === '=' || isClose(u)) return null;
        if (isOpen(u)) {
          m = u.mate + 1;
          continue;
        }
      }
      m += 1;
    }
    return null;
  }

  // What stands at v is a function or a class: makes its piece under `name`.
  // -> { piece, end } or null. o: { parent, kind, exported, prefix, classOk, qual }
  function valuePiece(name, startTok, v, o) {
    const t = toks[v];
    if (!t) return null;
    if (W(t, 'function') || (W(t, 'async') && W(toks[v + 1], 'function'))) {
      let j = v;
      let isAsync = false;
      if (W(toks[j], 'async')) {
        isAsync = true;
        j += 1;
      }
      j += 1;
      let star = '';
      if (P(toks[j], '*')) {
        star = '*';
        j += 1;
      }
      if (toks[j] && toks[j].t === 'word') j += 1;
      if (ts && P(toks[j], '<')) {
        const e = skipAngles(toks, j);
        if (e < 0) return null;
        j = e;
      }
      if (!P(toks[j], '(') || toks[j].mate >= n) return null;
      const open = j;
      const body = bodyAfter(toks[j].mate + 1, n);
      if (body < 0) return null;
      const bodyClose = toks[body].mate;
      const sig = `${o.prefix}${isAsync ? 'async ' : ''}${name}${star}${text.slice(toks[open].pos, toks[body].pos)}`;
      const piece = c.piece({ kind: o.kind, name, parent: o.parent, qual: o.qual, start: toks[startTok].pos, end: endOf(bodyClose + 1), sig, exported: o.exported });
      scanRefs(toks, open + 1, Math.min(bodyClose, n), piece.qual);
      return { piece, end: Math.min(bodyClose + 1, n) };
    }
    if (o.classOk && W(t, 'class')) return classDecl(v, { start: startTok, exported: o.exported, isDefault: false }, name);
    const a = arrowAt(v);
    if (!a) return null;
    const bodyTok = toks[a.arrow + 1];
    const e = P(bodyTok, '{') ? bodyTok.mate + 1 : stmtEnd(toks, a.arrow + 1, n, true);
    const params = text.slice(toks[a.from].pos, toks[a.arrow].pos).trim();
    const sig = `${o.prefix}${a.isAsync ? 'async ' : ''}${name}${a.single ? `(${params})` : params}`;
    const piece = c.piece({ kind: o.kind, name, parent: o.parent, qual: o.qual, start: toks[startTok].pos, end: endOf(e), sig, exported: o.exported });
    scanRefs(toks, a.from, Math.min(e, n), piece.qual);
    return { piece, end: Math.min(e, n) };
  }

  // `function name(…) { … }` at k. Returns the index after it, or -1.
  function functionDecl(k, mods) {
    let j = k + 1;
    let star = '';
    if (P(toks[j], '*')) {
      star = '*';
      j += 1;
    }
    let name = null;
    if (toks[j] && toks[j].t === 'word') {
      name = toks[j].v;
      j += 1;
    } else if (mods.isDefault) name = 'default';
    if (name === null) return -1;
    if (ts && P(toks[j], '<')) {
      const e = skipAngles(toks, j);
      if (e < 0) return -1;
      j = e;
    }
    if (!P(toks[j], '(') || toks[j].mate >= n) return -1;
    const open = j;
    const close = toks[j].mate;
    const head = `${mods.isAsync ? 'async ' : ''}function${star} ${name}`;
    const body = bodyAfter(close + 1, n);
    if (body < 0) {
      if (!mods.declared) return -1;
      const e = stmtEnd(toks, close + 1, n, false);
      const piece = c.piece({ kind: 'function', name, start: toks[mods.start].pos, end: endOf(e), sig: head + text.slice(toks[open].pos, endOf(e)), exported: mods.exported });
      register(name, piece);
      return P(toks[e], ';') ? e + 1 : Math.max(e, close + 1);
    }
    const bodyClose = toks[body].mate;
    const piece = c.piece({ kind: 'function', name, start: toks[mods.start].pos, end: endOf(bodyClose + 1), sig: head + text.slice(toks[open].pos, toks[body].pos), exported: mods.exported });
    register(name, piece);
    scanRefs(toks, open + 1, close, piece.qual);
    scanRefs(toks, body + 1, Math.min(bodyClose, n), piece.qual);
    return bodyClose + 1;
  }

  // ── classes ────────────────────────────────────────────────────────────────

  // `class Name extends Base { … }` at k. -> { piece, end } or null.
  function classDecl(k, mods, given) {
    let j = k + 1;
    let name = given || null;
    let ownName = false;
    if (toks[j] && toks[j].t === 'word' && toks[j].v !== 'extends' && toks[j].v !== 'implements') {
      if (!name) name = toks[j].v;
      ownName = true;
      j += 1;
    }
    if (!name && mods.isDefault) name = 'default';
    if (!name) return null;
    if (ts && P(toks[j], '<')) {
      const e = skipAngles(toks, j);
      if (e > 0) j = e;
    }
    const bases = [];
    for (let guard = 0; guard < 200 && j < n && !P(toks[j], '{'); guard++) {
      const t = toks[j];
      if (t.t === 'punct' && (t.v === ';' || isClose(t))) return null;
      if (t.t === 'punct' && (t.v === '(' || t.v === '[')) {
        j = t.mate + 1;
        continue;
      }
      if (t.t === 'word' && t.v !== 'extends' && t.v !== 'implements') {
        let e = j;
        while (isDot(toks[e + 1]) && toks[e + 2] && toks[e + 2].t === 'word') e += 2;
        if (!P(toks[e + 1], '(')) bases.push({ name: toks[e].v, on: e > j ? text.slice(toks[j].pos, toks[e - 1].pos).replace(/\s+/g, '') : null, pos: toks[j].pos });
        j = e + 1;
        if (ts && P(toks[j], '<')) {
          const a = skipAngles(toks, j);
          if (a > 0) j = a;
        }
        continue;
      }
      j += 1;
    }
    if (!P(toks[j], '{')) return null;
    const open = j;
    const close = toks[open].mate;
    const head = text.slice(toks[k].end, toks[open].pos);
    const piece = c.piece({ kind: 'class', name, start: toks[mods.start].pos, end: endOf(close + 1), sig: ownName && !given ? `class${head}` : `class ${name} ${ownName ? head.replace(/^\s*[\w$]+/, '') : head}`, exported: mods.exported });
    register(name, piece);
    members.set(piece, []);
    for (const b of bases) c.ref('extends', piece.qual, b.name, b.pos, { on: b.on });
    scanRefs(toks, k + 1, open, piece.qual);
    classBody(open + 1, Math.min(close, n), piece);
    return { piece, end: Math.min(close + 1, n) };
  }

  // tk[i] is "@": a decorator. What it calls stands in `from`. Returns the index after it.
  function decorator(i, from) {
    let j = i + 1;
    while (toks[j] && toks[j].t === 'word') {
      j += 1;
      if (!isDot(toks[j])) break;
      j += 1;
    }
    if (P(toks[j], '(')) j = toks[j].mate + 1;
    scanRefs(toks, i + 1, Math.min(j, n), from);
    return Math.max(Math.min(j, n), i + 1);
  }

  function classBody(a, b, cls) {
    const cq = cls.qual;
    const list = members.get(cls);
    let i = a;
    while (i < b) {
      const startI = i;
      if (P(toks[i], ';')) {
        i += 1;
        continue;
      }
      const first = i;
      while (i < b && P(toks[i], '@')) i = decorator(i, cq);
      const mem = { static: false, async: false, get: false, set: false, hidden: false, abstract: false, star: false };
      while (i < b) {
        const w = toks[i];
        const nx = toks[i + 1];
        if (P(w, '*')) {
          mem.star = true;
          i += 1;
          continue;
        }
        if (w.t !== 'word' || !MEMBER_MODS.has(w.v) || !nx || i + 1 >= b) break;
        if (nx.t === 'punct' && MOD_STOP.has(nx.v)) break;
        if (w.v === 'static') mem.static = true;
        else if (w.v === 'async') mem.async = true;
        else if (w.v === 'get') mem.get = true;
        else if (w.v === 'set') mem.set = true;
        else if (w.v === 'abstract') mem.abstract = true;
        else if (w.v === 'private' || w.v === 'protected') mem.hidden = true;
        i += 1;
      }
      if (i >= b) break;
      const nt = toks[i];
      let name = null;
      if (P(nt, '{')) {
        scanRefs(toks, i + 1, Math.min(nt.mate, b), cq);
        i = nt.mate + 1;
        continue;
      }
      if (P(nt, '#') && toks[i + 1] && toks[i + 1].t === 'word') {
        name = `#${toks[i + 1].v}`;
        mem.hidden = true;
        i += 2;
      } else if (nt.t === 'word' || nt.t === 'str' || nt.t === 'num') {
        name = nt.v;
        i += 1;
      } else if (P(nt, '[')) {
        scanRefs(toks, i + 1, Math.min(nt.mate, b), cq);
        i = nt.mate + 1;
      } else {
        i = Math.max(i + 1, scanRefs(toks, i, i + 1, cq));
        continue;
      }
      if (P(toks[i], '?') || P(toks[i], '!')) i += 1;
      if (ts && P(toks[i], '<')) {
        const e = skipAngles(toks, i);
        if (e > 0) i = e;
      }
      if (i < b && P(toks[i], '(')) {
        const open = i;
        const close = toks[i].mate;
        const body = close < b ? bodyAfter(close + 1, b) : -1;
        const prefix = `${mem.static ? 'static ' : ''}${mem.abstract ? 'abstract ' : ''}${mem.async ? 'async ' : ''}${mem.get ? 'get ' : ''}${mem.set ? 'set ' : ''}${mem.star ? '*' : ''}`;
        const qual = mem.get ? `${cq}.get ${name}` : mem.set ? `${cq}.set ${name}` : undefined;
        if (body < 0) {
          const e = stmtEnd(toks, Math.min(close + 1, b), b, false);
          if (mem.abstract && name !== null) {
            const piece = c.piece({ kind: 'method', name, parent: cq, qual, start: toks[first].pos, end: endOf(e), sig: prefix + name + text.slice(toks[open].pos, endOf(e)), exported: false });
            list.push({ piece, hidden: mem.hidden });
          }
          i = P(toks[e], ';') ? e + 1 : Math.max(e, close + 1);
          continue;
        }
        const bodyClose = toks[body].mate;
        let from = cq;
        if (name !== null) {
          const piece = c.piece({ kind: 'method', name, parent: cq, qual, start: toks[first].pos, end: endOf(bodyClose + 1), sig: prefix + name + text.slice(toks[open].pos, toks[body].pos), exported: false });
          list.push({ piece, hidden: mem.hidden });
          from = piece.qual;
        }
        scanRefs(toks, open + 1, Math.min(bodyClose, b), from);
        i = bodyClose + 1;
        continue;
      }
      let j = i;
      if (ts && P(toks[j], ':')) j = typeEnd(j + 1, b);
      if (j < b && P(toks[j], '=')) {
        const v = j + 1;
        const made = name !== null ? valuePiece(name, first, v, { parent: cq, kind: 'method', exported: false, prefix: mem.static ? 'static ' : '', classOk: false }) : null;
        if (made) {
          list.push({ piece: made.piece, hidden: mem.hidden });
          i = made.end;
        } else {
          const e = stmtEnd(toks, v, b, false);
          scanRefs(toks, v, e, cq);
          i = e;
        }
      } else i = Math.max(j, i);
      if (P(toks[i], ';')) i += 1;
      if (i <= startI) i = startI + 1;
    }
  }

  // ── declarations at the top of the file ────────────────────────────────────

  // TypeScript: the index where the type that starts at j ends.
  function typeEnd(start, b) {
    let j = start;
    while (j < b) {
      const u = toks[j];
      if (j > start && lineEndsStatement(toks[j - 1], u)) break;
      if (u.t === 'punct') {
        if (u.v === '=' || u.v === ',' || u.v === ';' || isClose(u)) break;
        if (isOpen(u)) {
          j = u.mate + 1;
          continue;
        }
        if (u.v === '<') {
          const e = skipAngles(toks, j);
          if (e > 0) {
            j = e;
            continue;
          }
        }
      }
      j += 1;
    }
    return Math.min(j, b);
  }

  function declarators(k, mods) {
    const kw = toks[k].v;
    let j = k + 1;
    if (ts && W(toks[j], 'enum')) return typePiece(j, mods, 'enum');
    let firstOne = true;
    for (let guard = 0; guard < 5000 && j < n; guard++) {
      const startTok = firstOne ? mods.start : j;
      const t = toks[j];
      let names = [];
      if (t.t === 'word') {
        names = [t.v];
        j += 1;
      } else if ((P(t, '{') || P(t, '[')) && t.mate < n) {
        names = patternNames(toks, j).map((p) => p.local);
        j = t.mate + 1;
      } else break;
      if (P(toks[j], '!')) j += 1;
      let typeText = '';
      if (ts && P(toks[j], ':')) {
        const a = j;
        j = typeEnd(j + 1, n);
        typeText = text.slice(toks[a].pos, endOf(j));
      }
      let end = j;
      let made = null;
      const hasValue = P(toks[j], '=');
      if (hasValue) {
        if (t.t === 'word') made = valuePiece(t.v, startTok, j + 1, { parent: null, kind: 'function', exported: mods.exported, prefix: '', classOk: true });
        end = made ? made.end : stmtEnd(toks, j + 1, n, true);
      }
      if (made) register(t.v, made.piece);
      else {
        const made2 = names.map((name) => c.piece({ kind: 'variable', name, start: toks[startTok].pos, end: endOf(end), sig: `${kw} ${name}${names.length === 1 ? typeText : ''}`, exported: mods.exported }));
        for (const p of made2) {
          register(p.name, p);
          variables.push(p);
        }
        if (hasValue) scanRefs(toks, j + 1, end, made2.length ? made2[0].qual : '');
      }
      j = Math.max(end, j);
      firstOne = false;
      if (!P(toks[j], ',')) break;
      j += 1;
    }
    if (P(toks[j], ';')) j += 1;
    return Math.max(j, k + 1);
  }

  // TypeScript: `type A = …`, `interface A { … }`, `enum A { … }` at k (the word itself).
  function typePiece(k, mods, word) {
    const name = toks[k + 1] && toks[k + 1].t === 'word' ? toks[k + 1].v : null;
    if (name === null) return k + 1;
    let end;
    const bases = [];
    if (word === 'type') end = stmtEnd(toks, k + 2, n, false);
    else {
      let j = k + 2;
      if (P(toks[j], '<')) {
        const e = skipAngles(toks, j);
        if (e > 0) j = e;
      }
      for (let guard = 0; guard < 200 && j < n && !P(toks[j], '{'); guard++) {
        const t = toks[j];
        if (t.t === 'punct' && (t.v === ';' || isClose(t))) return k + 1;
        if (t.t === 'word' && t.v !== 'extends') {
          let e = j;
          while (isDot(toks[e + 1]) && toks[e + 2] && toks[e + 2].t === 'word') e += 2;
          bases.push({ name: toks[e].v, on: e > j ? text.slice(toks[j].pos, toks[e - 1].pos).replace(/\s+/g, '') : null, pos: toks[j].pos });
          j = e + 1;
          if (P(toks[j], '<')) {
            const a = skipAngles(toks, j);
            if (a > 0) j = a;
          }
          continue;
        }
        j += 1;
      }
      if (!P(toks[j], '{')) return k + 1;
      end = toks[j].mate + 1;
    }
    const piece = c.piece({ kind: 'type', name, start: toks[mods.start].pos, end: endOf(end), sig: '', exported: mods.exported });
    piece.sig = `${word} ${name} #${piece.body.toString('hex').slice(0, 16)}`;
    register(name, piece);
    for (const b of bases) c.ref('extends', piece.qual, b.name, b.pos, { on: b.on });
    if (P(toks[end], ';')) end += 1;
    return Math.max(Math.min(end, n), k + 2);
  }

  // The names between the braces of an import or an export: [{ name, as }].
  function specifiers(open) {
    const out = [];
    for (const [s, e] of splitArgs(toks, open + 1, Math.min(toks[open].mate, n))) {
      let j = s;
      if (ts && W(toks[j], 'type') && e - j > 1 && !W(toks[j + 1], 'as')) j += 1;
      const t = toks[j];
      if (!t || !(t.t === 'word' || t.t === 'str')) continue;
      const other = W(toks[j + 1], 'as') && j + 2 < e ? toks[j + 2].v : null;
      out.push({ name: t.v, as: other !== null && other !== t.v ? other : null });
    }
    return out;
  }

  function afterImport(at) {
    let j = at;
    if ((W(toks[j], 'with') || W(toks[j], 'assert')) && P(toks[j + 1], '{')) j = toks[j + 1].mate + 1;
    if (P(toks[j], ';')) j += 1;
    return j;
  }

  function importStatement(k) {
    const pos = toks[k].pos;
    let j = k + 1;
    if (ts && W(toks[j], 'type') && toks[j + 1] && !W(toks[j + 1], 'from') && !P(toks[j + 1], ',') && !P(toks[j + 1], '=')) j += 1;
    const t = toks[j];
    if (t && t.t === 'str') {
      c.ref('import', '', '', pos, { module: t.v });
      return afterImport(j + 1);
    }
    const names = [];
    if (t && t.t === 'word' && P(toks[j + 1], '=')) {
      const s = toks[j + 4];
      if (W(toks[j + 2], 'require') && P(toks[j + 3], '(') && s && s.t === 'str') {
        c.ref('import', '', '*', pos, { module: s.v, as: t.v });
        return afterImport(j + 6);
      }
      return k + 1;
    }
    if (t && t.t === 'word' && (W(toks[j + 1], 'from') || P(toks[j + 1], ','))) {
      names.push({ name: 'default', as: t.v });
      j += 1;
      if (P(toks[j], ',')) j += 1;
    }
    if (P(toks[j], '*') && W(toks[j + 1], 'as') && toks[j + 2] && toks[j + 2].t === 'word') {
      names.push({ name: '*', as: toks[j + 2].v });
      j += 3;
    } else if (P(toks[j], '{') && toks[j].mate < n) {
      for (const s of specifiers(j)) names.push(s);
      j = toks[j].mate + 1;
    }
    const m = toks[j + 1];
    if (!W(toks[j], 'from') || !m || m.t !== 'str') {
      c.problem(pos, 'an import statement could not be read');
      return k + 1;
    }
    if (!names.length) names.push({ name: '', as: null });
    for (const s of names) c.ref('import', '', s.name, pos, { module: m.v, as: s.as });
    return afterImport(j + 2);
  }

  // `export { a, b as c }`, `export { a } from 'm'`, `export * from 'm'` at k.
  function exportList(k) {
    const pos = toks[k].pos;
    let j = k + 1;
    if (W(toks[j], 'type')) j += 1;
    if (P(toks[j], '*')) {
      let other = null;
      j += 1;
      if (W(toks[j], 'as') && toks[j + 1]) {
        other = toks[j + 1].v;
        j += 2;
      }
      const m = toks[j + 1];
      if (!W(toks[j], 'from') || !m || m.t !== 'str') return k + 1;
      c.ref('import', '', '*', pos, { module: m.v, as: other, re: true });
      return afterImport(j + 2);
    }
    if (!P(toks[j], '{') || toks[j].mate >= n) return k + 1;
    const list = specifiers(j);
    j = toks[j].mate + 1;
    const m = toks[j + 1];
    if (W(toks[j], 'from') && m && m.t === 'str') {
      for (const s of list) c.ref('import', '', s.name, pos, { module: m.v, as: s.as, re: true });
      return afterImport(j + 2);
    }
    for (const s of list) exportedNames.add(s.name);
    if (P(toks[j], ';')) j += 1;
    return j;
  }

  const isBareName = (v) => toks[v].t === 'word' && !KEYWORDS.has(toks[v].v) && (v + 1 >= n || P(toks[v + 1], ';') || toks[v + 1].nl);

  // The members of `module.exports = { … }`: toks[open] is its "{".
  function objectExports(open) {
    const close = toks[open].mate;
    for (const [s, e] of splitArgs(toks, open + 1, close)) {
      let j = s;
      if (P(toks[j], '...')) {
        scanRefs(toks, s, e, '');
        continue;
      }
      let isAsync = false;
      if (W(toks[j], 'async') && e - j > 1 && toks[j + 1].t === 'word') {
        isAsync = true;
        j += 1;
      }
      const key = toks[j];
      if (!(key.t === 'word' || key.t === 'str')) {
        scanRefs(toks, s, e, '');
        continue;
      }
      if (e - j === 1) {
        exportedNames.add(key.v);
        continue;
      }
      if (P(toks[j + 1], ':')) {
        const v = j + 2;
        if (e - v === 1 && toks[v].t === 'word') {
          exportedNames.add(toks[v].v);
          continue;
        }
        const made = v < e ? valuePiece(key.v, j, v, { parent: null, kind: 'function', exported: true, prefix: '', classOk: false }) : null;
        if (made) {
          register(key.v, made.piece);
          continue;
        }
        const piece = c.piece({ kind: 'variable', name: key.v, start: key.pos, end: endOf(e), sig: `exports.${key.v}`, exported: true });
        register(key.v, piece);
        scanRefs(toks, v, e, piece.qual);
        continue;
      }
      if (P(toks[j + 1], '(')) {
        const pclose = toks[j + 1].mate;
        const body = pclose < e ? bodyAfter(pclose + 1, e) : -1;
        if (body >= 0) {
          const bodyClose = toks[body].mate;
          const piece = c.piece({ kind: 'function', name: key.v, start: toks[s].pos, end: endOf(bodyClose + 1), sig: `${isAsync ? 'async ' : ''}${key.v}${text.slice(toks[j + 1].pos, toks[body].pos)}`, exported: true });
          register(key.v, piece);
          scanRefs(toks, j + 2, Math.min(bodyClose, e), piece.qual);
          continue;
        }
      }
      scanRefs(toks, s, e, '');
    }
  }

  // `module.exports = …`, `module.exports.name = …`, `exports.name = …` at k.
  // Returns the index after it, or -1 when it is none of them.
  function cjsExport(k) {
    let j = k;
    let prop = null;
    if (W(toks[j], 'module')) {
      if (!(P(toks[j + 1], '.') && W(toks[j + 2], 'exports'))) return -1;
      j += 3;
    } else j += 1;
    if (P(toks[j], '.') && toks[j + 1] && toks[j + 1].t === 'word') {
      prop = toks[j + 1].v;
      j += 2;
    }
    if (!P(toks[j], '=')) return -1;
    if (prop === null && W(toks[k], 'exports')) return -1;
    const v = j + 1;
    const vt = toks[v];
    if (!vt) return -1;
    if (isBareName(v)) {
      exportedNames.add(vt.v);
      return P(toks[v + 1], ';') ? v + 2 : v + 1;
    }
    if (prop === null && P(vt, '{') && vt.mate < n) {
      objectExports(v);
      return vt.mate + 1;
    }
    let name = prop;
    if (name === null) {
      let o = v;
      if (W(toks[o], 'async')) o += 1;
      if (W(toks[o], 'function') || W(toks[o], 'class')) {
        o += 1;
        if (P(toks[o], '*')) o += 1;
        if (toks[o] && toks[o].t === 'word' && toks[o].v !== 'extends') name = toks[o].v;
      }
      if (name === null) name = 'default';
    }
    const made = valuePiece(name, k, v, { parent: null, kind: 'function', exported: true, prefix: '', classOk: true });
    if (made) {
      made.piece.exported = true;
      register(name, made.piece);
      return made.end;
    }
    if (prop === null) return -1;
    const e = stmtEnd(toks, v, n, false);
    const piece = c.piece({ kind: 'variable', name: prop, start: toks[k].pos, end: endOf(e), sig: `exports.${prop}`, exported: true });
    register(prop, piece);
    scanRefs(toks, v, e, piece.qual);
    return P(toks[e], ';') ? e + 1 : Math.max(e, v);
  }

  // What follows `export default` at k when it is no function and no class declaration.
  function defaultExport(k, mods) {
    if (k >= n) return k;
    if (isBareName(k)) {
      exportedNames.add(toks[k].v);
      return P(toks[k + 1], ';') ? k + 2 : k + 1;
    }
    const made = valuePiece('default', mods.start, k, { parent: null, kind: 'function', exported: true, prefix: '', classOk: false });
    if (made) {
      register('default', made.piece);
      return made.end;
    }
    const e = stmtEnd(toks, k, n, false);
    const piece = c.piece({ kind: 'variable', name: 'default', start: toks[mods.start].pos, end: endOf(e), sig: 'export default', exported: true });
    register('default', piece);
    scanRefs(toks, k, e, piece.qual);
    return P(toks[e], ';') ? e + 1 : Math.max(e, k + 1);
  }

  // One statement at the top of the file. Returns the index after what it read.
  function statement(i) {
    const t = toks[i];
    if (t.t === 'punct') {
      if (t.v === '@') return decorator(i, '');
      if (isOpen(t)) {
        scanRefs(toks, i + 1, Math.min(t.mate, n), '');
        return t.mate + 1;
      }
      return i + 1;
    }
    if (t.t !== 'word' || isDot(toks[i - 1])) return Math.max(i + 1, scanRefs(toks, i, i + 1, ''));
    const mods = { exported: false, isDefault: false, isAsync: false, declared: false, start: i };
    let k = i;
    while (k < n) {
      const w = toks[k];
      const nx = toks[k + 1];
      if (w.t !== 'word' || !nx) break;
      if (w.v === 'export' && !mods.exported) {
        if (P(nx, '{') || P(nx, '*') || (ts && W(nx, 'type') && P(toks[k + 2], '{'))) return exportList(k);
        if (P(nx, '=')) {
          if (toks[k + 2] && toks[k + 2].t === 'word') exportedNames.add(toks[k + 2].v);
          return k + 3;
        }
        mods.exported = true;
      } else if (w.v === 'default' && mods.exported && !mods.isDefault) mods.isDefault = true;
      else if (w.v === 'async' && W(nx, 'function') && !nx.nl) mods.isAsync = true;
      else if (ts && w.v === 'declare' && nx.t === 'word' && !nx.nl) mods.declared = true;
      else if (ts && w.v === 'abstract' && W(nx, 'class')) mods.isAbstract = true;
      else break;
      k += 1;
    }
    const w = toks[k];
    const nx = toks[k + 1];
    if (w && w.t === 'word') {
      if (w.v === 'import' && k === i && nx && !P(nx, '.') && !P(nx, '(')) return importStatement(k);
      if (w.v === 'function') {
        const e = functionDecl(k, mods);
        if (e > k) return e;
      } else if (w.v === 'class') {
        const made = classDecl(k, mods, null);
        if (made) return made.end;
      } else if ((w.v === 'const' || w.v === 'let' || w.v === 'var') && nx && (nx.t === 'word' || P(nx, '{') || P(nx, '['))) return declarators(k, mods);
      else if (k === i && (w.v === 'module' || w.v === 'exports')) {
        const e = cjsExport(k);
        if (e > k) return e;
      } else if (ts && nx && nx.t === 'word') {
        if (w.v === 'type' && (P(toks[k + 2], '=') || P(toks[k + 2], '<'))) return typePiece(k, mods, 'type');
        if (w.v === 'interface' || w.v === 'enum') return typePiece(k, mods, w.v);
      }
    }
    if (mods.isDefault && k < n) return defaultExport(k, mods);
    if (k > i) {
      scanRefs(toks, i, k, '');
      return k;
    }
    return Math.max(i + 1, scanRefs(toks, i, i + 1, ''));
  }

  let i = 0;
  while (i < n) {
    const e = statement(i);
    i = e > i ? e : i + 1;
  }

  for (const name of exportedNames) {
    const piece = top.get(name);
    if (piece) piece.exported = true;
  }
  for (const [cls, list] of members) for (const m of list) m.piece.exported = cls.exported && !m.hidden;
  for (const v of variables) if (!v.exported) c.drop(v);
}
