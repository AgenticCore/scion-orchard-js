// The reader for C#. Built on ./tokens.mjs: read its header first.
//
// WHAT IT FINDS
//   pieces  namespace A.B { … } and namespace A.B;   -> 'type' with the name "A.B"; what
//                                             stands in it has it as parent ("A.B.Shop.Find")
//           class, struct, record          -> 'class'
//           interface, enum, delegate      -> 'type'
//           a method, the maker of a class (the method with the class's name), an operator
//                                          -> 'method' in its class
//           a field (every name of `int a, b;`), a property, an event, a member of an enum
//                                          -> 'variable' in its class
//           at the top of a file with top-level statements: `var x = …;` -> 'variable',
//           a local function -> 'function'
//           app.MapGet("/x", h) with a plain path -> 'route', qual "GET /x"
//           CREATE TABLE in a string       -> 'table' (the collector's)
//   exported: `public`; a member of an interface that is not `private`; a member of an
//           enum when the enum is; a namespace.
//   refs    import: `using A.B;` -> name "*", module "A.B"; `using static A.B.C;` the same;
//                   `using X = A.B.C;` -> name "C", module "A.B", as "X"
//           call:   name(, x.name(, name<T>(, `new X(` and `new X {` (name "X")
//           extends: what stands after ":" in the head of a class, struct, record, interface
//           route:  [HttpGet("x")], [HttpPost], … on a method, joined to the [Route("…")]
//                   of its class ("[controller]" is the class's name without "Controller",
//                   "[action]" the method's name, as the framework fills them in); the ref
//                   stands in the method. app.MapGet / MapPost / MapPut / MapDelete /
//                   MapPatch("/x", h), with the prefix of `var g = app.MapGroup("/p")`.
//           http-call: GetAsync, GetStringAsync, GetFromJsonAsync, PostAsync,
//                   PostAsJsonAsync, PutAsync, PutAsJsonAsync, DeleteAsync, PatchAsync with
//                   a plain string that starts at the root or is a full address
//           sql:    every string that is SQL (also @"…", $"…" and """…""")
//           key-read / key-write: Environment.GetEnvironmentVariable / SetEnvironmentVariable,
//                   GetConnectionString("n") (the key "ConnectionStrings:n"),
//                   x.GetValue<T>("k"), x.GetSection("k"), Preferences.Get / Set
//           event-emit / event-on: SendAsync("n", …), InvokeAsync("n", …), Publish("n"),
//                   Emit("n"), On("n", …), On<T>("n", …), Subscribe("n", …)
//           middleware: app.UseX(…) and app.UseMiddleware<T>(), in the order written
//
// WHAT IT DOES NOT FIND (it does not guess)
//   - an address like "api/items" that hangs on a base address set elsewhere;
//   - a path with a hole ($"/items/{id}"), a path or key that is a constant;
//   - C# events (`x.Changed += h`): without the types `+=` cannot be told from a sum;
//   - routes by convention (no template anywhere), routes of a group that is not a name
//     of this file; local functions and classes inside a method;
//   - the types named in parameters and fields.

import { tokenize, readQuoted, matchBrackets, splitArgs, skipAngles, receiverOf, lastSegment, isWord, isPunct, httpName, clip, collector } from './tokens.mjs';

export const LANGUAGE = 'csharp';
export const EXTENSIONS = ['.cs'];

// The strings only C# has: @"…" (a quote is written twice), $"…" (holes in braces, which
// may hold strings), """…""" (ends at the same number of quotes). A plain "…" is the kit's.
function special(text, i, to, out, push) {
  const first = text[i];
  if (first !== '"' && first !== '$' && first !== '@') return -1;
  let j = i;
  let verbatim = false;
  let interp = false;
  while (j < to && j - i < 4 && (text[j] === '$' || text[j] === '@')) {
    if (text[j] === '@') verbatim = true;
    else interp = true;
    j += 1;
  }
  if (text[j] !== '"') return -1;
  let run = 0;
  while (j + run < to && text[j + run] === '"') run += 1;
  if (run >= 3) {
    const mark = '"'.repeat(run);
    const close = text.indexOf(mark, j + run);
    const stop = close < 0 || close > to ? to : close;
    const end = Math.min(stop + (stop === close ? run : 0), to);
    push('str', text.slice(j + run, stop), i, end, { q: mark, interp });
    return end;
  }
  if (j === i) return -1;
  let k = j + 1;
  let depth = 0;
  while (k < to) {
    const ch = text[k];
    if (ch === '"') {
      if (verbatim && text[k + 1] === '"') {
        k += 2;
        continue;
      }
      if (depth === 0 || verbatim) break;
      k = readQuoted(text, k, to, '"');
      continue;
    }
    if (!verbatim && ch === '\\') {
      k += 2;
      continue;
    }
    if (!verbatim && ch === '\n') break;
    if (interp && ch === '{') {
      if (text[k + 1] === '{') {
        k += 2;
        continue;
      }
      depth += 1;
    } else if (interp && ch === '}' && depth > 0) depth -= 1;
    k += 1;
  }
  const stop = Math.min(k, to);
  const end = stop < to && text[stop] === '"' ? stop + 1 : stop;
  push('str', text.slice(j + 1, stop), i, end, { q: '"', interp });
  return end;
}

const OPTIONS = {
  lineComments: ['//', '#'],
  blockComments: [['/*', '*/']],
  quotes: ['"', "'"],
  puncts: ['=>', '??', '?.', '::', '==', '!=', '<=', '>=', '&&', '||', '+=', '-='],
  special,
};

const MODIFIERS = new Set(['public', 'private', 'protected', 'internal', 'static', 'readonly', 'const', 'abstract', 'sealed', 'virtual', 'override', 'async', 'partial', 'extern', 'unsafe', 'volatile', 'required', 'file', 'event', 'implicit', 'explicit']);
const KEYWORDS = new Set(['if', 'for', 'foreach', 'while', 'switch', 'catch', 'using', 'lock', 'fixed', 'return', 'throw', 'typeof', 'sizeof', 'nameof', 'default', 'checked', 'unchecked', 'when', 'await', 'base', 'this', 'stackalloc', 'is', 'in', 'out', 'ref', 'new', 'else', 'do', 'case', 'var', 'get', 'set', 'add', 'remove', 'not', 'or', 'and']);
const TYPE_WORDS = new Set(['class', 'struct', 'interface', 'enum', 'record']);
const HTTP_ATTRS = new Map([['HttpGet', 'GET'], ['HttpPost', 'POST'], ['HttpPut', 'PUT'], ['HttpDelete', 'DELETE'], ['HttpPatch', 'PATCH'], ['HttpHead', 'HEAD'], ['HttpOptions', 'OPTIONS']]);
const MAP_CALLS = new Map([['MapGet', 'GET'], ['MapPost', 'POST'], ['MapPut', 'PUT'], ['MapDelete', 'DELETE'], ['MapPatch', 'PATCH']]);
const CLIENT_CALLS = new Map([['GetAsync', 'GET'], ['GetStringAsync', 'GET'], ['GetStreamAsync', 'GET'], ['GetByteArrayAsync', 'GET'], ['GetFromJsonAsync', 'GET'], ['PostAsync', 'POST'], ['PostAsJsonAsync', 'POST'], ['PutAsync', 'PUT'], ['PutAsJsonAsync', 'PUT'], ['DeleteAsync', 'DELETE'], ['DeleteFromJsonAsync', 'DELETE'], ['PatchAsync', 'PATCH'], ['PatchAsJsonAsync', 'PATCH']]);
const USE_CALL = /^Use[A-Z]/;

const joinPath = (prefix, path) => `/${prefix}/${path}`.replace(/\/{2,}/g, '/');

export function read(text, { path } = {}) {
  const source = typeof text === 'string' ? text : '';
  const c = collector(source, path);
  try {
    const toks = tokenize(source, OPTIONS);
    for (const p of matchBrackets(toks)) c.problem(p.pos, p.what);
    readCsharp(source, toks, c);
  } catch (err) {
    c.problem(0, `the reader stopped: ${err && err.message}`);
  }
  return c.done();
}

function readCsharp(text, toks, c) {
  const n = toks.length;
  const skip = new Uint8Array(n); // 1: this word is the name of a declaration or an attribute, not a call
  const spans = []; // [first token, last token, qual] of every piece that can hold refs

  const isOpen = (t) => Boolean(t) && t.t === 'punct' && t.v.length === 1 && '([{'.includes(t.v);
  const closeOf = (k) => (toks[k].mate > k ? Math.min(toks[k].mate, n) : n);
  const lastOf = (k) => Math.min(Math.max(k, 0), n - 1);
  const slice = (a, b) => (b > a && a < n ? text.slice(toks[a].pos, toks[lastOf(b - 1)].end) : '');
  const afterAngles = (k) => {
    const e = skipAngles(toks, k);
    return e > 0 ? e : k + 1;
  };
  const isMemberDot = (t) => isPunct(t, '.') || isPunct(t, '::');

  // The index after the next ";" outside brackets, at most `limit`.
  const endOf = (k, limit) => {
    let j = k;
    while (j < limit) {
      if (isPunct(toks[j], ';')) return j + 1;
      j = isOpen(toks[j]) ? closeOf(j) + 1 : j + 1;
    }
    return limit;
  };

  // The index after one statement: after its ";" or after its first block.
  const afterStatement = (k, limit) => {
    let j = k;
    while (j < limit) {
      if (isPunct(toks[j], ';')) return j + 1;
      if (isPunct(toks[j], '{')) return closeOf(j) + 1;
      j = isOpen(toks[j]) ? closeOf(j) + 1 : j + 1;
    }
    return limit;
  };

  // A chain of names with dots that starts at k: [the index of its last name, the index after it].
  const chainAt = (k, limit) => {
    let last = -1;
    let j = k;
    while (j < limit && isWord(toks[j])) {
      last = j;
      if (isMemberDot(toks[j + 1]) && j + 2 < limit && isWord(toks[j + 2])) j += 2;
      else {
        j += 1;
        break;
      }
    }
    return [last, j];
  };

  // The attributes that start at k: [[{ name, open, pos }], the index after them].
  const attributes = (k, limit) => {
    const list = [];
    let j = k;
    while (j < limit && isPunct(toks[j], '[')) {
      const close = closeOf(j);
      for (const [x, y] of splitArgs(toks, j + 1, close)) {
        const s = isWord(toks[x]) && isPunct(toks[x + 1], ':') ? x + 2 : x;
        const [last, after] = chainAt(s, y);
        if (last < 0) continue;
        skip[last] = 1;
        list.push({ name: toks[last].v.replace(/Attribute$/, ''), open: after < y && isPunct(toks[after], '(') ? after : -1, pos: toks[j].pos });
      }
      j = close + 1;
    }
    return [list, j];
  };

  // The first argument of an attribute: undefined when it has none, null when it is not
  // one plain string, else the string.
  const firstString = (attr) => {
    if (!attr || attr.open < 0) return undefined;
    const parts = splitArgs(toks, attr.open + 1, closeOf(attr.open)).filter(([a]) => !(isWord(toks[a]) && isPunct(toks[a + 1], '=')));
    if (parts.length === 0) return undefined;
    const [a, b] = parts[0];
    return b - a === 1 && toks[a].t === 'str' && toks[a].interp !== true ? toks[a].v : null;
  };

  const baseList = (x, limit, from) => {
    let j = x;
    while (j < limit && isWord(toks[j]) && toks[j].v !== 'where') {
      const [last, after] = chainAt(j, limit);
      c.ref('extends', from, toks[last].v, toks[last].pos, { on: last > j ? clip(slice(j, last - 1), 80) : null });
      j = after;
      if (isPunct(toks[j], '<')) {
        const e = skipAngles(toks, j);
        if (e < 0) break;
        j = e;
      }
      if (isPunct(toks[j], '(')) j = closeOf(j) + 1;
      if (!isPunct(toks[j], ',')) break;
      j += 1;
    }
  };

  // The routes the attributes of a method name. The ref stands in the method.
  const routesOf = (attrs, piece, info, methodName) => {
    const beside = firstString(attrs.find((attr) => attr.name === 'Route'));
    for (const attr of attrs) {
      if (!HTTP_ATTRS.has(attr.name)) continue;
      let template = firstString(attr);
      if (template === undefined) template = beside;
      if (template === null) continue;
      let full;
      if (template !== undefined && (template.startsWith('/') || template.startsWith('~/'))) full = template.replace(/^~/, '');
      else {
        if (info.prefix === null || (template === undefined && info.prefix === '')) continue;
        full = joinPath(info.prefix, template || '');
      }
      full = full.replace(/\[controller\]/gi, info.owner.replace(/Controller$/, '')).replace(/\[action\]/gi, methodName);
      const point = httpName(HTTP_ATTRS.get(attr.name), joinPath('', full));
      if (point) c.ref('route', piece.qual, point, attr.pos);
    }
  };

  const enumMembers = (a, b, parent, exported) => {
    for (const [x, y] of splitArgs(toks, a, b)) {
      let s = x;
      while (s < y && isPunct(toks[s], '[')) s = closeOf(s) + 1;
      if (s >= y || !isWord(toks[s])) continue;
      c.piece({ kind: 'variable', name: toks[s].v, parent, start: toks[x].pos, end: toks[lastOf(y - 1)].end, sig: toks[s].v, exported });
    }
  };

  const typeDecl = (start, modsAt, at, b, parent, info, attrs, mods) => {
    const typeWord = toks[at].v;
    const nameAt = at + 1;
    const name = toks[nameAt].v;
    skip[nameAt] = 1;
    let j = nameAt + 1;
    if (isPunct(toks[j], '<')) j = afterAngles(j);
    if (isPunct(toks[j], '(')) j = closeOf(j) + 1;
    let open = j;
    while (open < b && !isPunct(toks[open], '{') && !isPunct(toks[open], ';')) open = isOpen(toks[open]) ? closeOf(open) + 1 : open + 1;
    const hasBody = open < b && isPunct(toks[open], '{');
    const last = lastOf(hasBody ? closeOf(open) : Math.min(open, b - 1));
    const exported = mods.has('public') || (info.memberPublic && !mods.has('private'));
    const kind = typeWord === 'interface' || typeWord === 'enum' ? 'type' : 'class';
    const piece = c.piece({ kind, name, parent, start: toks[start].pos, end: toks[last].end, sig: slice(modsAt, Math.min(open, b)), exported });
    spans.push([start, last, piece.qual]);
    if (typeWord !== 'enum' && isPunct(toks[j], ':')) baseList(j + 1, open, piece.qual);
    if (!hasBody) return last + 1;
    const close = closeOf(open);
    if (typeWord === 'enum') enumMembers(open + 1, close, piece.qual, exported);
    else {
      const prefix = firstString(attrs.find((attr) => attr.name === 'Route'));
      members(open + 1, close, piece.qual, { memberPublic: typeWord === 'interface', prefix: prefix === undefined ? '' : prefix, owner: name, top: false });
    }
    return last + 1;
  };

  // A method, a property or a field that starts at k (after its attributes and modifiers).
  const member = (start, modsAt, k, b, parent, info, attrs, mods) => {
    let j = k;
    let name = -1;
    let words = 0;
    let dotted = false;
    let stop = -1;
    while (j < b) {
      const t = toks[j];
      if (t.t === 'word') {
        dotted = isMemberDot(toks[j - 1]);
        name = j;
        words += 1;
        j += 1;
        if (t.v === 'operator') {
          while (j < b && !isPunct(toks[j], '(') && !isPunct(toks[j], ';') && toks[j].t !== 'word') j += 1;
          if (isPunct(toks[j], '(')) {
            stop = j;
            break;
          }
        }
      } else if (isPunct(t, '<')) j = afterAngles(j);
      else if (isPunct(t, '[')) j = closeOf(j) + 1;
      else if (isPunct(t, '(') && name < 0) j = closeOf(j) + 1;
      else if (isMemberDot(t) || isPunct(t, '?') || isPunct(t, '*') || isPunct(t, '~')) j += 1;
      else {
        stop = j;
        break;
      }
    }
    if (stop < 0 || name < 0) return Math.max(afterStatement(k, b), k + 1);
    const declares = !info.top || (words >= 2 && !dotted);
    const exported = !info.top && (mods.has('public') || (info.memberPublic && !mods.has('private')));
    if (isPunct(toks[stop], '(') && declares) {
      skip[name] = 1;
      let e = closeOf(stop) + 1;
      let sigEnd = -1;
      let arrow = false;
      while (e < b) {
        const t = toks[e];
        if (isPunct(t, ';')) break;
        if (isPunct(t, '=>')) {
          arrow = true;
          if (sigEnd < 0) sigEnd = e;
        } else if (isPunct(t, '{') && !arrow) break;
        e = isOpen(t) ? closeOf(e) + 1 : e + 1;
      }
      if (sigEnd < 0) sigEnd = Math.min(e, b);
      const last = lastOf(e < b && isPunct(toks[e], '{') ? closeOf(e) : Math.min(e, b - 1));
      const shown = toks[name].v === 'operator' ? slice(name, stop).replace(/\s+/g, '') : toks[name].v;
      const piece = c.piece({ kind: info.top ? 'function' : 'method', name: shown, parent, start: toks[start].pos, end: toks[last].end, sig: slice(modsAt, sigEnd), exported });
      spans.push([start, last, piece.qual]);
      routesOf(attrs, piece, info, toks[name].v);
      return last + 1;
    }
    if ((isPunct(toks[stop], '{') || isPunct(toks[stop], '=>')) && !info.top) {
      let last;
      if (isPunct(toks[stop], '{')) {
        last = closeOf(stop);
        if (isPunct(toks[last + 1], '=')) last = endOf(last + 1, b) - 1;
      } else last = endOf(stop, b) - 1;
      last = lastOf(Math.min(last, b - 1));
      const piece = c.piece({ kind: 'variable', name: toks[name].v, parent, start: toks[start].pos, end: toks[last].end, sig: slice(modsAt, stop), exported });
      spans.push([start, last, piece.qual]);
      return last + 1;
    }
    if ((isPunct(toks[stop], '=') || isPunct(toks[stop], ';') || (isPunct(toks[stop], ',') && !info.top)) && declares) {
      const end = endOf(stop, b);
      const last = lastOf(end - 1);
      const typeText = slice(modsAt, name);
      const names = [name];
      let e = stop;
      while (e < end - 1) {
        if (isPunct(toks[e], ',') && isWord(toks[e + 1])) names.push(e + 1);
        if (isPunct(toks[e], '<')) e = afterAngles(e);
        else e = isOpen(toks[e]) ? closeOf(e) + 1 : e + 1;
      }
      let first = true;
      for (const at of names) {
        const piece = c.piece({ kind: 'variable', name: toks[at].v, parent, start: toks[start].pos, end: toks[last].end, sig: `${typeText} ${toks[at].v}`, exported });
        if (first) spans.push([start, last, piece.qual]);
        first = false;
      }
      return Math.max(end, k + 1);
    }
    return Math.max(afterStatement(k, b), k + 1);
  };

  // `using A.B;`, `using static A.B.C;`, `using X = A.B.C;`. A using statement is no import.
  const usingAt = (k, b, from) => {
    let j = k + 1;
    if (isWord(toks[j], 'static')) j += 1;
    const [last, after] = chainAt(j, b);
    if (last < 0) return afterStatement(k, b);
    if (isPunct(toks[after], ';')) {
      c.ref('import', from, '*', toks[k].pos, { module: slice(j, after).replace(/\s+/g, '') });
      return after + 1;
    }
    if (last === j && isPunct(toks[after], '=')) {
      const [target, end] = chainAt(after + 1, b);
      if (target >= 0 && isPunct(toks[end], ';')) {
        c.ref('import', from, toks[target].v, toks[k].pos, { module: target > after + 1 ? slice(after + 1, target - 1).replace(/\s+/g, '') : '', as: toks[j].v });
        return end + 1;
      }
    }
    return afterStatement(k, b);
  };

  // What stands in toks[a .. b): the top of the file, a namespace, or the body of a type.
  function members(a, b, parent, info) {
    let k = a;
    while (k < b) {
      if (isPunct(toks[k], ';')) {
        k += 1;
        continue;
      }
      const start = k;
      const [attrs, afterAttrs] = attributes(k, b);
      k = afterAttrs;
      const modsAt = k;
      const mods = new Set();
      while (k < b && isWord(toks[k]) && MODIFIERS.has(toks[k].v)) {
        mods.add(toks[k].v);
        k += 1;
      }
      if (k >= b) break;
      const w = toks[k];
      if (info.top && isWord(w, 'global') && isWord(toks[k + 1], 'using')) k += 1;
      if (info.top && isWord(toks[k], 'using')) {
        k = Math.max(usingAt(k, b, parent || ''), k + 1);
        continue;
      }
      if (info.top && isWord(w, 'namespace')) {
        const [last, after] = chainAt(k + 1, b);
        if (last < 0) {
          k += 1;
          continue;
        }
        const block = isPunct(toks[after], '{');
        const from = block ? after + 1 : Math.min(after + 1, b);
        const to = block ? closeOf(after) : b;
        const end = lastOf(block ? to : b - 1);
        const piece = c.piece({ kind: 'type', name: slice(k + 1, after).replace(/\s+/g, ''), parent, start: toks[start].pos, end: toks[end].end, sig: slice(k, after), exported: true });
        spans.push([start, end, piece.qual]);
        members(from, to, piece.qual, info);
        k = end + 1;
        continue;
      }
      if (isWord(w) && TYPE_WORDS.has(w.v) && isWord(toks[k + 1])) {
        const at = w.v === 'record' && (isWord(toks[k + 1], 'struct') || isWord(toks[k + 1], 'class')) && isWord(toks[k + 2]) ? k + 1 : k;
        k = typeDecl(start, modsAt, at, b, parent, info, attrs, mods);
        continue;
      }
      if (isWord(w, 'delegate')) {
        const end = endOf(k, b);
        let open = k;
        while (open < end && !isPunct(toks[open], '(')) open += 1;
        if (open < end && isWord(toks[open - 1])) {
          skip[open - 1] = 1;
          c.piece({ kind: 'type', name: toks[open - 1].v, parent, start: toks[start].pos, end: toks[lastOf(end - 1)].end, sig: slice(modsAt, end - 1), exported: mods.has('public') });
        }
        k = Math.max(end, k + 1);
        continue;
      }
      if (isPunct(w, '{')) {
        k = closeOf(k) + 1;
        continue;
      }
      k = member(start, modsAt, k, b, parent, info, attrs, mods);
    }
  }

  members(0, n, null, { memberPublic: false, prefix: '', owner: '', top: true });

  // Which piece every token stands in: the outer pieces first, the inner ones over them.
  const owner = new Array(n).fill('');
  spans.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  for (const [a, b, qual] of spans) for (let i = Math.max(a, 0); i <= b && i < n; i++) owner[i] = qual;

  const groups = new Map(); // var api = app.MapGroup("/api")  ->  "api" has the prefix "/api"

  // A chain of names with dots in toks[a .. b), as written; else null.
  const chain = (part) => {
    if (!part) return null;
    const [last, after] = chainAt(part[0], part[1]);
    return last >= 0 && after === part[1] ? clip(slice(part[0], part[1]).replace(/\s+/g, ''), 80) : null;
  };

  const channel = (at, open, on, from, generic) => {
    const name = toks[at].v;
    const close = closeOf(open);
    const args = splitArgs(toks, open + 1, close);
    const plain = (i) => (args[i] && args[i][1] - args[i][0] === 1 && toks[args[i][0]].t === 'str' && toks[args[i][0]].interp !== true ? toks[args[i][0]].v : null);
    const s0 = plain(0);
    const pos = toks[at].pos;
    if (MAP_CALLS.has(name) && on !== null && s0 !== null) {
      const point = httpName(MAP_CALLS.get(name), joinPath(groups.get(on) || '', s0));
      if (!point) return;
      const piece = c.piece({ kind: 'route', name: point, qual: point, parent: from || null, start: pos, end: toks[lastOf(close)].end, sig: point });
      c.ref('route', piece.qual, point, pos, { as: chain(args[1]) });
      for (let i = open; i <= close && i < n; i++) owner[i] = piece.qual;
    } else if (name === 'MapGroup' && on !== null && s0 !== null) {
      let s = at - 1;
      while (s - 1 >= 0 && (toks[s - 1].t === 'word' || isPunct(toks[s - 1], '.'))) s -= 1;
      if (s >= 2 && isPunct(toks[s - 1], '=') && isWord(toks[s - 2])) groups.set(toks[s - 2].v, joinPath(groups.get(on) || '', s0));
    } else if (CLIENT_CALLS.has(name) && s0 !== null) {
      const point = httpName(CLIENT_CALLS.get(name), s0);
      if (point) c.ref('http-call', from, point, pos, { on });
    } else if (on === 'Environment' && s0 !== null && name === 'GetEnvironmentVariable') c.ref('key-read', from, s0, pos, { on });
    else if (on === 'Environment' && s0 !== null && name === 'SetEnvironmentVariable') c.ref('key-write', from, s0, pos, { on });
    else if (name === 'GetConnectionString' && s0 !== null) c.ref('key-read', from, `ConnectionStrings:${s0}`, pos, { on });
    else if ((name === 'GetValue' || name === 'GetSection') && on !== null && s0 !== null) c.ref('key-read', from, s0, pos, { on });
    else if (on === 'Preferences' && s0 !== null && name === 'Get') c.ref('key-read', from, s0, pos, { on });
    else if (on === 'Preferences' && s0 !== null && name === 'Set') c.ref('key-write', from, s0, pos, { on });
    else if ((name === 'SendAsync' || name === 'InvokeAsync' || name === 'Publish' || name === 'Emit') && s0 !== null) c.ref('event-emit', from, s0, pos, { on });
    else if ((name === 'On' || name === 'Subscribe') && s0 !== null && args.length >= 2) c.ref('event-on', from, s0, pos, { on });
    else if (USE_CALL.test(name) && lastSegment(on) === 'app') {
      let shown = name;
      if (generic) for (let i = generic[0]; i < generic[1]; i++) if (isWord(toks[i])) shown = toks[i].v;
      c.ref('middleware', from, shown, pos, { on });
    }
  };

  // The refs: strings that are SQL, calls, `new`, and the channel points a call names.
  for (let i = 0; i < n; i++) {
    const t = toks[i];
    const from = owner[i];
    if (t.t === 'str') {
      c.sql(t.v, t.pos, t.end, from);
      continue;
    }
    if (t.t !== 'word') continue;
    if (t.v === 'new') {
      const [last, after] = chainAt(i + 1, n);
      if (last < 0) continue;
      let j = after;
      if (isPunct(toks[j], '<')) j = afterAngles(j);
      if (!isPunct(toks[j], '(') && !isPunct(toks[j], '{')) continue;
      skip[last] = 1;
      c.ref('call', from, toks[last].v, toks[last].pos, { on: last > i + 1 ? clip(slice(i + 1, last - 1).replace(/\s+/g, ''), 80) : null });
      continue;
    }
    if (skip[i] === 1 || KEYWORDS.has(t.v)) continue;
    let open = i + 1;
    let generic = null;
    if (isPunct(toks[open], '<')) {
      const e = skipAngles(toks, open);
      if (e < 0 || !isPunct(toks[e], '(')) continue;
      generic = [open + 1, e - 1];
      open = e;
    }
    if (!isPunct(toks[open], '(')) continue;
    const on = receiverOf(text, toks, i, ['.', '?.']);
    c.ref('call', from, t.v, t.pos, { on });
    channel(i, open, on, from, generic);
  }
}
