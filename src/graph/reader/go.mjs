// The reader for Go. Built on ./tokens.mjs: read its header first.
//
// WHAT IT FINDS
//   pieces  func Name(...)                 -> 'function'
//           func (r *Recv) Name(...)       -> 'method', qual "Recv.Name"; its parent is "Recv"
//                                             when the type stands in this file, else null
//                                             (in Go a method may stand in another file of
//                                             the package than its type)
//           type X struct                  -> 'class'
//           type X interface, type X = Y,
//           type X Y                       -> 'type'
//           a method line of an interface  -> 'method' in that interface
//           const and var at the top       -> 'variable' (every name of `a, b = 1, 2`)
//           a route with a plain path      -> 'route', qual "GET /login" (as the JavaScript reader)
//           CREATE TABLE in a string       -> 'table' (the collector's)
//   exported: the first letter of the name is a capital letter.
//   refs    import (alone, in a group, with a local name; `_ "x"` names nothing: name "")
//           call: name( and recv.name( ; the receiver as written in `on`
//           extends: a struct or an interface that embeds another type
//           route:  http.HandleFunc("/x", h), mux.Handle("GET /x", h) (the method in the
//                   pattern, Go 1.22), r.HandleFunc("/x", h).Methods("POST"),
//                   r.GET("/x", h) and r.Get("/x", h) (gin, echo, chi, fiber);
//                   a path prefix of r.Group("/api") and r.Route("/api", func…) is joined
//                   when the group is a name of this file or the call stands in its block
//           http-call: http.Get / Head / Post / PostForm and http.NewRequest with a plain
//                   string (any receiver when the string is a full address)
//           sql:    every string that is SQL
//           key-read / key-write: os.Getenv, os.LookupEnv, os.Setenv, os.Unsetenv,
//                   viper.Get…("k"), viper.Set("k", …)
//           event-emit / event-on: x.Publish("n", …), x.Emit("n", …), x.Subscribe("n", …)
//           middleware: r.Use(a, b), in the order written
//
// WHAT IT DOES NOT FIND (it does not guess)
//   - which interface a type satisfies (Go does not write it down);
//   - struct fields, local names, pieces inside a function body;
//   - a route or an address that is put together (fmt.Sprintf, "+", a constant);
//   - a method of a route with no method in it: such a route has the method "ALL" (the
//     word the JavaScript reader gives app.all);
//   - calls of the built-in functions and conversions to the built-in types.

import { tokenize, matchBrackets, splitArgs, receiverOf, isWord, isPunct, httpName, clip, collector } from './tokens.mjs';

export const LANGUAGE = 'go';
export const EXTENSIONS = ['.go'];

const OPTIONS = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  quotes: ['"', "'"],
  rawQuotes: ['`'],
  puncts: [':=', '...', '&&', '||', '==', '!=', '<=', '>='],
};

const KEYWORDS = new Set(['break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var']);
const BUILTINS = new Set(['append', 'cap', 'clear', 'close', 'complex', 'copy', 'delete', 'imag', 'len', 'make', 'max', 'min', 'new', 'panic', 'print', 'println', 'real', 'recover', 'string', 'int', 'int8', 'int16', 'int32', 'int64', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr', 'float32', 'float64', 'complex64', 'complex128', 'byte', 'rune', 'bool', 'error', 'any']);
const CLIENT_CALLS = new Map([['Get', 'GET'], ['Head', 'HEAD'], ['Post', 'POST'], ['PostForm', 'POST']]);
const ROUTE_CALLS = new Map([['Any', 'ALL']]);
for (const m of ['Get', 'Post', 'Put', 'Delete', 'Patch', 'Head', 'Options']) {
  ROUTE_CALLS.set(m, m.toUpperCase());
  ROUTE_CALLS.set(m.toUpperCase(), m.toUpperCase());
}
const HANDLE_CALLS = new Set(['HandleFunc', 'Handle']);
const GROUP_CALLS = new Set(['Group', 'Route', 'PathPrefix']);
const FULL_ADDRESS = /^[a-z][a-z0-9+.-]*:\/\//i;

const isCapital = (name) => /^\p{Lu}/u.test(name);
const joinPath = (prefix, path) => `${prefix}/${path}`.replace(/\/{2,}/g, '/');

export function read(text, { path } = {}) {
  const source = typeof text === 'string' ? text : '';
  const c = collector(source, path);
  try {
    const toks = tokenize(source, OPTIONS);
    for (const p of matchBrackets(toks)) c.problem(p.pos, p.what);
    readGo(source, toks, c);
  } catch (err) {
    c.problem(0, `the reader stopped: ${err && err.message}`);
  }
  return c.done();
}

function readGo(text, toks, c) {
  const n = toks.length;
  const skip = new Uint8Array(n); // 1: this word is the name of a declaration, not a call
  const spans = []; // [first token, last token, qual] of every piece that can hold refs
  const types = new Set(); // the names of the types of this file
  const methods = []; // methods with a receiver: made after the walk, when the types are known

  const isOpen = (t) => t.t === 'punct' && t.v.length === 1 && '([{'.includes(t.v);
  const isCloser = (t) => t.t === 'punct' && t.v.length === 1 && ')]}'.includes(t.v);
  const closeOf = (k) => (toks[k].mate > k ? Math.min(toks[k].mate, n) : n);
  const lastOf = (k) => Math.min(Math.max(k, 0), n - 1);
  const slice = (a, b) => (b > a ? text.slice(toks[a].pos, toks[lastOf(b - 1)].end) : '');

  // The index after the statement that starts at k: the next token on a new line outside
  // brackets. A line that ends in an operator or a comma goes on.
  const lineEnd = (k, limit) => {
    let j = k;
    while (j < limit) {
      if (j > k && toks[j].nl) {
        const before = toks[j - 1];
        if (before.t !== 'punct' || isCloser(before)) break;
      }
      j = isOpen(toks[j]) ? closeOf(j) + 1 : j + 1;
    }
    return Math.min(j, limit);
  };

  // A chain of names with dots ("a.b.c") in toks[a .. b), as written; else null.
  const chain = (a, b) => {
    if (b <= a || (b - a) % 2 === 0) return null;
    for (let i = a; i < b; i++) {
      const fine = (i - a) % 2 === 0 ? toks[i].t === 'word' : isPunct(toks[i], '.');
      if (!fine) return null;
    }
    return clip(slice(a, b).replace(/\s+/g, ''), 80);
  };

  // `keyword spec` or `keyword ( spec … )`: calls spec(first, after, start) for each.
  const group = (k, spec) => {
    if (isPunct(toks[k + 1], '(')) {
      const close = closeOf(k + 1);
      let a = k + 2;
      while (a < close) {
        const b = Math.max(lineEnd(a, close), a + 1);
        spec(a, b, a);
        a = b;
      }
      return close + 1;
    }
    if (k + 1 >= n) return n;
    const b = Math.max(lineEnd(k + 1, n), k + 2);
    spec(k + 1, Math.min(b, n), k);
    return b;
  };

  const importSpec = (a, b) => {
    let j = a;
    let alias = null;
    if (j < b && (toks[j].t === 'word' || isPunct(toks[j], '.'))) {
      alias = toks[j].v;
      j += 1;
    }
    if (j >= b || toks[j].t !== 'str') return;
    const local = alias && alias !== '_' && alias !== '.' ? alias : null;
    c.ref('import', '', alias === '_' ? '' : '*', toks[j].pos, { module: toks[j].v, as: local });
  };

  // An embedded type in toks[a .. b): `Base`, `*Base`, `pkg.Base` (a tag may follow).
  const embedded = (a, b, qual) => {
    let x = a;
    let y = b;
    if (x < y && isPunct(toks[x], '*')) x += 1;
    if (y > x && toks[y - 1].t === 'str') y -= 1;
    if (y - x === 1 && toks[x].t === 'word' && !KEYWORDS.has(toks[x].v) && !BUILTINS.has(toks[x].v)) c.ref('extends', qual, toks[x].v, toks[x].pos);
    else if (y - x === 3 && toks[x].t === 'word' && isPunct(toks[x + 1], '.') && toks[x + 2].t === 'word') c.ref('extends', qual, toks[x + 2].v, toks[x + 2].pos, { on: toks[x].v });
  };

  const typeSpec = (a, b, start) => {
    const nameTok = toks[a];
    if (!isWord(nameTok) || KEYWORDS.has(nameTok.v)) return;
    let j = a + 1;
    if (j < b && isPunct(toks[j], '[') && isWord(toks[j + 1]) && !isPunct(toks[j + 2], ']')) j = closeOf(j) + 1;
    if (j < b && isPunct(toks[j], '=')) j += 1;
    const shape = j < b && toks[j].t === 'word' ? toks[j].v : '';
    const kind = shape === 'struct' ? 'class' : 'type';
    const sigEnd = shape === 'struct' || shape === 'interface' ? j + 1 : b;
    const piece = c.piece({ kind, name: nameTok.v, start: toks[start].pos, end: toks[lastOf(b - 1)].end, sig: `type ${slice(a, sigEnd)}`, exported: isCapital(nameTok.v) });
    types.add(nameTok.v);
    skip[a] = 1;
    spans.push([start, b - 1, piece.qual]);
    if ((shape !== 'struct' && shape !== 'interface') || !isPunct(toks[j + 1], '{')) return;
    const close = closeOf(j + 1);
    let x = j + 2;
    while (x < close) {
      const e = Math.max(lineEnd(x, close), x + 1);
      if (shape === 'interface' && isWord(toks[x]) && isPunct(toks[x + 1], '(')) {
        const m = c.piece({ kind: 'method', name: toks[x].v, parent: piece.qual, start: toks[x].pos, end: toks[lastOf(e - 1)].end, sig: slice(x, e), exported: isCapital(toks[x].v) });
        skip[x] = 1;
        spans.push([x, e - 1, m.qual]);
      } else embedded(x, e, piece.qual);
      x = e;
    }
  };

  const valueSpec = (a, b, start, word) => {
    const names = [];
    let j = a;
    while (j < b && isWord(toks[j]) && !KEYWORDS.has(toks[j].v)) {
      names.push(j);
      j += 1;
      if (j < b && isPunct(toks[j], ',')) j += 1;
      else break;
    }
    let eq = j;
    while (eq < b && !isPunct(toks[eq], '=')) eq = isOpen(toks[eq]) ? closeOf(eq) + 1 : eq + 1;
    const typeText = slice(j, Math.min(eq, b));
    let first = true;
    for (const at of names) {
      const name = toks[at].v;
      if (name === '_') continue;
      const piece = c.piece({ kind: 'variable', name, start: toks[start].pos, end: toks[lastOf(b - 1)].end, sig: `${word} ${name} ${typeText}`, exported: isCapital(name) });
      if (first) spans.push([start, b - 1, piece.qual]);
      first = false;
    }
  };

  const func = (k) => {
    let j = k + 1;
    let recv = null;
    if (isPunct(toks[j], '(')) {
      const close = closeOf(j);
      for (let i = j + 1; i < close; i++) {
        if (isOpen(toks[i])) {
          i = closeOf(i);
          continue;
        }
        if (toks[i].t === 'word') recv = toks[i].v;
      }
      j = close + 1;
    }
    if (!isWord(toks[j]) || KEYWORDS.has(toks[j].v)) return k + 1;
    const nameAt = j;
    skip[nameAt] = 1;
    j += 1;
    if (isPunct(toks[j], '[')) j = closeOf(j) + 1;
    if (!isPunct(toks[j], '(')) return k + 1;
    j = closeOf(j) + 1;
    let body = -1;
    let e = j;
    while (e < n) {
      const t = toks[e];
      if (t.nl) break;
      if (isPunct(t, '{')) {
        if (isWord(toks[e - 1], 'interface') || isWord(toks[e - 1], 'struct')) {
          e = closeOf(e) + 1;
          continue;
        }
        body = e;
        break;
      }
      e = isOpen(t) ? closeOf(e) + 1 : e + 1;
    }
    const last = lastOf(body >= 0 ? closeOf(body) : e - 1);
    const name = toks[nameAt].v;
    const sig = body >= 0 ? slice(k, body) : slice(k, last + 1);
    const made = { name, start: toks[k].pos, end: toks[last].end, sig, exported: isCapital(name) };
    if (recv === null) {
      const piece = c.piece({ kind: 'function', ...made });
      spans.push([k, last, piece.qual]);
    } else methods.push({ recv, made, first: k, last });
    return last + 1;
  };

  // The declarations at the top of the file.
  let k = 0;
  while (k < n) {
    const t = toks[k];
    if (isWord(t, 'import')) k = group(k, importSpec);
    else if (isWord(t, 'func')) k = func(k);
    else if (isWord(t, 'type')) k = group(k, typeSpec);
    else if (isWord(t, 'const') || isWord(t, 'var')) k = group(k, (a, b, start) => valueSpec(a, b, start, t.v));
    else k = isOpen(t) ? closeOf(k) + 1 : k + 1;
  }
  for (const m of methods) {
    const piece = c.piece({ kind: 'method', ...m.made, qual: `${m.recv}.${m.made.name}`, parent: types.has(m.recv) ? m.recv : null });
    spans.push([m.first, m.last, piece.qual]);
  }

  // Which piece every token stands in: the outer pieces first, the inner ones over them.
  const owner = new Array(n).fill('');
  spans.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  for (const [a, b, qual] of spans) for (let i = Math.max(a, 0); i <= b && i < n; i++) owner[i] = qual;

  const blocks = []; // [first token, last token, prefix]: the block of r.Route("/api", func…)
  const groupNames = new Map(); // api := r.Group("/api")  ->  "api" has the prefix "/api"

  const prefixOf = (k2, on) => {
    for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i][0] <= k2 && k2 <= blocks[i][1]) return blocks[i][2];
    return (on && groupNames.get(on)) || '';
  };

  const channel = (at, on, from) => {
    const name = toks[at].v;
    const open = at + 1;
    const close = closeOf(open);
    const args = splitArgs(toks, open + 1, close);
    const plain = (i) => (args[i] && args[i][1] - args[i][0] === 1 && toks[args[i][0]].t === 'str' ? toks[args[i][0]].v : null);
    const s0 = plain(0);
    const pos = toks[at].pos;
    const call = (method, url) => {
      const point = httpName(method, url);
      if (point) c.ref('http-call', from, point, pos, { on });
    };
    const route = (method, path, handler) => {
      const point = httpName(method, path);
      if (!point) return;
      const piece = c.piece({ kind: 'route', name: point, qual: point, parent: from || null, start: pos, end: toks[lastOf(close)].end, sig: point });
      c.ref('route', piece.qual, point, pos, { as: handler });
      for (let i = open; i <= close && i < n; i++) owner[i] = piece.qual;
    };

    if (CLIENT_CALLS.has(name) && s0 !== null && (on === 'http' || FULL_ADDRESS.test(s0))) {
      call(CLIENT_CALLS.get(name), s0);
      return;
    }
    if (name === 'NewRequest' || name === 'NewRequestWithContext') {
      const m = name === 'NewRequest' ? 0 : 1;
      let method = plain(m);
      const part = args[m];
      if (method === null && part && part[1] - part[0] === 3 && isWord(toks[part[0]], 'http') && toks[part[0] + 2].v.startsWith('Method')) method = toks[part[0] + 2].v.slice(6);
      const url = plain(m + 1);
      if (method && url !== null) call(method, url);
      return;
    }
    if (on === 'os' && s0 !== null) {
      if (name === 'Getenv' || name === 'LookupEnv') c.ref('key-read', from, s0, pos, { on });
      else if (name === 'Setenv' || name === 'Unsetenv') c.ref('key-write', from, s0, pos, { on });
      return;
    }
    if (on === 'viper' && s0 !== null) {
      if (name.startsWith('Get')) c.ref('key-read', from, s0, pos, { on });
      else if (name === 'Set' || name === 'SetDefault') c.ref('key-write', from, s0, pos, { on });
      return;
    }
    if (on !== null && s0 !== null && (name === 'Publish' || name === 'Emit')) {
      c.ref('event-emit', from, s0, pos, { on });
      return;
    }
    if (on !== null && s0 !== null && (name === 'Subscribe' || name === 'QueueSubscribe')) {
      c.ref('event-on', from, s0, pos, { on });
      return;
    }
    if (on !== null && name === 'Use') {
      for (const [a, b] of args) {
        let x = a;
        while (x < b && (isPunct(toks[x], '&') || isPunct(toks[x], '*'))) x += 1;
        let y = x;
        while (y < b && (toks[y].t === 'word' || isPunct(toks[y], '.'))) y += 1;
        if (y === x || toks[y - 1].t !== 'word') continue;
        const before = y - 1 > x ? chain(x, y - 2) : null;
        c.ref('middleware', from, toks[y - 1].v, toks[x].pos, { on: before });
      }
      return;
    }
    if (on !== null && GROUP_CALLS.has(name) && s0 !== null && s0.startsWith('/')) {
      const full = joinPath(prefixOf(at, on), s0);
      const lastArg = args[args.length - 1];
      if (args.length >= 2 && isWord(toks[lastArg[0]], 'func')) blocks.push([open, close, full]);
      let s = at - 1;
      while (s - 1 >= 0 && (toks[s - 1].t === 'word' || isPunct(toks[s - 1], '.'))) s -= 1;
      if (s >= 2 && (isPunct(toks[s - 1], ':=') || isPunct(toks[s - 1], '=')) && isWord(toks[s - 2])) groupNames.set(toks[s - 2].v, full);
      return;
    }
    if (HANDLE_CALLS.has(name) && s0 !== null && args.length >= 2) {
      const withMethod = /^([A-Z]+) +(\S.*)$/.exec(s0);
      let methodsOf = [withMethod ? withMethod[1] : 'ALL'];
      let pattern = withMethod ? withMethod[2] : s0;
      if (!pattern.startsWith('/') && pattern.includes('/')) pattern = pattern.slice(pattern.indexOf('/'));
      if (isPunct(toks[close + 1], '.') && isWord(toks[close + 2], 'Methods') && isPunct(toks[close + 3], '(')) {
        const named = splitArgs(toks, close + 4, closeOf(close + 3)).filter(([a, b]) => b - a === 1 && toks[a].t === 'str').map(([a]) => toks[a].v);
        if (named.length > 0) methodsOf = named;
      }
      const handler = chain(args[1][0], args[1][1]);
      for (const method of methodsOf) route(method, joinPath(prefixOf(at, on), pattern), handler);
      return;
    }
    if (on !== null && ROUTE_CALLS.has(name) && s0 !== null && s0.startsWith('/') && args.length >= 2 && plain(args.length - 1) === null) {
      const lastArg = args[args.length - 1];
      route(ROUTE_CALLS.get(name), joinPath(prefixOf(at, on), s0), chain(lastArg[0], lastArg[1]));
    }
  };

  // The refs: strings that are SQL, calls, and the channel points a call names.
  for (let i = 0; i < n; i++) {
    const t = toks[i];
    if (t.t === 'str') {
      c.sql(t.v, t.pos, t.end, owner[i]);
      continue;
    }
    if (t.t !== 'word' || skip[i] === 1 || !isPunct(toks[i + 1], '(')) continue;
    if (KEYWORDS.has(t.v) || BUILTINS.has(t.v)) continue;
    const on = receiverOf(text, toks, i);
    c.ref('call', owner[i], t.v, t.pos, { on });
    channel(i, on, owner[i]);
  }
}
