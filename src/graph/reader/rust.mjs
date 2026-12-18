// The reader for Rust. Built on ./tokens.mjs: read its header first.
//
// WHAT IT FINDS
//   pieces  fn at the top or in a `mod`    -> 'function'
//           fn in an `impl` block          -> 'method', qual "Type.name"; its parent is the
//                                             type when the type stands in this file, else
//                                             the module around the block (or null)
//           fn in a trait                  -> 'method' in the trait
//           struct, union                  -> 'class'
//           enum, trait, type alias        -> 'type'; a variant of an enum -> 'variable'
//           const, static (also in an impl or a trait) -> 'variable'
//           mod name { … }                 -> 'type'; what stands in it has it as parent
//           macro_rules! name              -> 'function'
//           .route("/x", get(h)) with a plain path -> 'route', qual "GET /x" (any(h): "ALL /x")
//           CREATE TABLE in a string       -> 'table' (the collector's)
//   exported: `pub` (also pub(crate)); a variant when its enum is; a method of a trait when
//           the trait is; every method of `impl Trait for Type` (it is as open as the
//           trait); a macro with #[macro_export].
//   refs    import: `use a::b::c;` -> name "c", module "a::b"; `use a::{b, c as d};` one
//                   each; `use a::*;` -> name "*"; `use a::b::{self};` -> name "b";
//                   `pub use` has re true; `mod auth;` -> name "auth", module "self" (it
//                   brings the file of that module in); `extern crate x;` -> name "x"
//           call:   name(, x.name(, Type::name(, name::<T>( ; the receiver as written in
//                   `on` ("Type", "a::b"). A macro (name!) is not a call; what stands in
//                   its brackets is read.
//           extends: `impl Trait for Type` (from the type) and the traits a trait builds on
//           route:  .route("/x", get(h)) and .route("/x", get(a).post(b)) (axum),
//                   .route("/x", web::get().to(h)) (actix), #[get("/x")] … on a fn (actix,
//                   rocket): that ref stands in the fn
//           http-call: reqwest::get("…"), x.get("http://…") … with one plain string
//           sql:    every string that is SQL (also r"…" and r#"…"#)
//           key-read / key-write: env::var, env::var_os, env::set_var, env::remove_var
//           event-emit / event-on: x.emit("n", …), x.emit_all("n", …), x.publish("n", …),
//                   x.listen("n", h), x.subscribe("n", h)
//           middleware: .layer(x) and .wrap(x), in the order written
//
// WHAT IT DOES NOT FIND (it does not guess)
//   - #[derive(…)] as a trait impl; what a macro makes;
//   - the prefix of .nest("/api", …) and web::scope("/api"): the routes stand elsewhere;
//   - fields, local names, pieces inside a function body;
//   - a path or a key that is a constant or is put together (format!).

import { tokenize, readQuoted, matchBrackets, splitArgs, skipAngles, receiverOf, isWord, isPunct, httpName, clip, collector, HTTP_METHODS } from './tokens.mjs';

export const LANGUAGE = 'rust';
export const EXTENSIONS = ['.rs'];

const RAW_START = /^(b?r)(#*)"/;

// What only Rust has: 'a' (a character) against 'a (a lifetime), r"…", r#"…"#, b"…", b'x'.
function special(text, i, to, out, push) {
  const ch = text[i];
  if (ch === "'") {
    if (text[i + 1] === '\\') {
      const end = readQuoted(text, i, to, "'");
      push('str', text.slice(i + 1, Math.max(i + 1, end - 1)), i, end, { q: "'" });
      return end;
    }
    const code = text.codePointAt(i + 1);
    const len = code !== undefined && code > 0xffff ? 2 : 1;
    if (text[i + 1 + len] === "'" && i + 2 + len <= to) {
      push('str', text.slice(i + 1, i + 1 + len), i, i + 2 + len, { q: "'" });
      return i + 2 + len;
    }
    push('punct', "'", i, i + 1);
    return i + 1;
  }
  if (ch !== 'r' && ch !== 'b') return -1;
  const raw = RAW_START.exec(text.slice(i, i + 40));
  if (raw) {
    const close = `"${raw[2]}`;
    const from = i + raw[0].length;
    const at = text.indexOf(close, from);
    const stop = at < 0 || at > to ? to : at;
    const end = stop === at ? Math.min(at + close.length, to) : to;
    push('str', text.slice(from, stop), i, end, { q: raw[0] });
    return end;
  }
  if (ch === 'b' && (text[i + 1] === '"' || text[i + 1] === "'")) {
    const quote = text[i + 1];
    const end = readQuoted(text, i + 1, to, quote, { multiline: quote === '"' });
    push('str', text.slice(i + 2, Math.max(i + 2, end - 1)), i, end, { q: quote });
    return end;
  }
  return -1;
}

const OPTIONS = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  nestedComments: true,
  multilineQuotes: ['"'],
  puncts: ['::', '->', '=>', '..=', '...', '..', '==', '!=', '<=', '>=', '&&', '||'],
  special,
};

const KEYWORDS = new Set(['if', 'while', 'match', 'for', 'return', 'loop', 'fn', 'Fn', 'FnMut', 'FnOnce', 'pub', 'in', 'as', 'move', 'let', 'else', 'where', 'impl', 'dyn', 'self', 'Self', 'crate', 'super', 'mut', 'ref', 'break', 'unsafe', 'async', 'await', 'use', 'Some', 'Ok', 'Err']);
const ITEM_MODIFIERS = new Set(['async', 'unsafe', 'default', 'extern']);
const FULL_ADDRESS = /^[a-z][a-z0-9+.-]*:\/\//i;
const ON_REQWEST = /(^|::)reqwest(::blocking)?$/;
const ON_ENV = /(^|::)env$/;

export function read(text, { path } = {}) {
  const source = typeof text === 'string' ? text : '';
  const c = collector(source, path);
  try {
    const toks = tokenize(source, OPTIONS);
    for (const p of matchBrackets(toks)) c.problem(p.pos, p.what);
    readRust(source, toks, c);
  } catch (err) {
    c.problem(0, `the reader stopped: ${err && err.message}`);
  }
  return c.done();
}

function readRust(text, toks, c) {
  const n = toks.length;
  const skip = new Uint8Array(n); // 1: this word is a declared name or stands in an attribute, not a call
  const spans = []; // [first token, last token, qual] of every piece that can hold refs
  const types = new Set(); // the quals of the types of this file
  const late = []; // what stands in an impl block: made after the walk, when the types are known
  const impls = []; // `impl Trait for Type`: the 'extends' refs, made after the walk

  const isOpen = (t) => Boolean(t) && t.t === 'punct' && t.v.length === 1 && '([{'.includes(t.v);
  const closeOf = (k) => (toks[k].mate > k ? Math.min(toks[k].mate, n) : n);
  const lastOf = (k) => Math.min(Math.max(k, 0), n - 1);
  const slice = (a, b) => (b > a && a < n ? text.slice(toks[a].pos, toks[lastOf(b - 1)].end) : '');
  const afterAngles = (k) => {
    const e = skipAngles(toks, k);
    return e > 0 ? e : k + 1;
  };
  const isPathDot = (t) => isPunct(t, '::') || isPunct(t, '.');

  // The index after the next ";" outside brackets, at most `limit`.
  const endOf = (k, limit) => {
    let j = k;
    while (j < limit) {
      if (isPunct(toks[j], ';')) return j + 1;
      j = isOpen(toks[j]) ? closeOf(j) + 1 : j + 1;
    }
    return limit;
  };

  // The index after an item this reader does not know: after its ";" or its first block.
  const afterItem = (k, limit) => {
    let j = k;
    while (j < limit) {
      if (isPunct(toks[j], ';')) return j + 1;
      if (isPunct(toks[j], '{')) return closeOf(j) + 1;
      j = isOpen(toks[j]) ? closeOf(j) + 1 : j + 1;
    }
    return limit;
  };

  // The index of the "{" or the ";" that ends the head of an item, at most `limit`.
  const headEnd = (k, limit) => {
    let j = k;
    while (j < limit && !isPunct(toks[j], '{') && !isPunct(toks[j], ';')) {
      if (isPunct(toks[j], '<')) j = afterAngles(j);
      else j = isOpen(toks[j]) ? closeOf(j) + 1 : j + 1;
    }
    return Math.min(j, limit);
  };

  // A chain of names ("a::b", "a.b") in toks[a .. b), as written; else null.
  const chain = (a, b) => {
    if (b <= a || (b - a) % 2 === 0) return null;
    for (let i = a; i < b; i++) {
      const fine = (i - a) % 2 === 0 ? toks[i].t === 'word' : isPathDot(toks[i]);
      if (!fine) return null;
    }
    return clip(slice(a, b).replace(/\s+/g, ''), 80);
  };

  // The path of a type or a trait that starts at a: { name, on, pos, after } or null.
  const pathAt = (a, b) => {
    let j = a;
    while (j < b && (isPunct(toks[j], '&') || isPunct(toks[j], '!') || isPunct(toks[j], '*') || isPunct(toks[j], '?') || isPunct(toks[j], "'") || isWord(toks[j], 'mut') || isWord(toks[j], 'dyn') || (isWord(toks[j]) && isPunct(toks[j - 1], "'")))) j += 1;
    const first = j;
    let last = -1;
    while (j < b && isWord(toks[j])) {
      last = j;
      if (isPunct(toks[j + 1], '::') && j + 2 < b && isWord(toks[j + 2])) j += 2;
      else break;
    }
    if (last < 0) return null;
    return { name: toks[last].v, on: last > first ? clip(slice(first, last - 1).replace(/\s+/g, ''), 80) : null, pos: toks[last].pos, after: last + 1 };
  };

  // The attributes that start at k: [[{ name, open, pos }], the index after them].
  const attributes = (k, limit) => {
    const list = [];
    let j = k;
    while (j < limit && isPunct(toks[j], '#')) {
      const open = isPunct(toks[j + 1], '!') ? j + 2 : j + 1;
      if (!isPunct(toks[open], '[')) break;
      const close = closeOf(open);
      for (let i = open; i <= close && i < n; i++) skip[i] = 1;
      const path = pathAt(open + 1, close);
      if (path) list.push({ name: path.name, open: isPunct(toks[path.after], '(') && path.after < close ? path.after : -1, pos: toks[j].pos });
      j = close + 1;
    }
    return [list, j];
  };

  // The routes the attributes of a fn name: #[get("/x")], #[route("/x", method = "GET")].
  const routesOf = (attrs, qual) => {
    for (const attr of attrs) {
      const name = attr.name.toLowerCase();
      if (attr.open < 0 || (!HTTP_METHODS.includes(name) && name !== 'route')) continue;
      const parts = splitArgs(toks, attr.open + 1, closeOf(attr.open));
      if (parts.length === 0 || parts[0][1] - parts[0][0] !== 1 || toks[parts[0][0]].t !== 'str') continue;
      const path = toks[parts[0][0]].v;
      const methods = [];
      if (name === 'route') {
        for (const [a, b] of parts) if (b - a === 3 && isWord(toks[a], 'method') && isPunct(toks[a + 1], '=') && toks[a + 2].t === 'str') methods.push(toks[a + 2].v);
      } else methods.push(name);
      for (const method of methods) {
        const point = httpName(method, path);
        if (point) c.ref('route', qual, point, attr.pos);
      }
    }
  };

  // One `use` tree in toks[a .. b): a ref for every name it brings in.
  const useTree = (a, b, prefix, from, re) => {
    const segs = prefix.slice();
    let j = a;
    if (isPunct(toks[j], '::')) j += 1;
    while (j < b) {
      const t = toks[j];
      if (isPunct(t, '{')) {
        for (const [x, y] of splitArgs(toks, j + 1, closeOf(j))) useTree(x, y, segs, from, re);
        return;
      }
      if (isPunct(t, '*')) {
        c.ref('import', from, '*', t.pos, { module: segs.join('::'), re });
        return;
      }
      if (!isWord(t)) return;
      if (isPunct(toks[j + 1], '::') && j + 2 < b) {
        segs.push(t.v);
        j += 2;
        continue;
      }
      const alias = isWord(toks[j + 1], 'as') && isWord(toks[j + 2]) && toks[j + 2].v !== '_' ? toks[j + 2].v : null;
      if (t.v === 'self' && segs.length > 0) c.ref('import', from, segs[segs.length - 1], t.pos, { module: segs.slice(0, -1).join('::'), as: alias, re });
      else c.ref('import', from, t.v, t.pos, { module: segs.join('::'), as: alias, re });
      return;
    }
  };

  // Makes a piece now, or keeps it for later when it stands in an impl block.
  const make = (made, parent, ctx, first, last, attrs) => {
    if (ctx.kind === 'impl') {
      late.push({ made, typeQual: ctx.type, around: parent, first, last, attrs });
      return null;
    }
    const piece = c.piece({ ...made, parent });
    spans.push([first, last, piece.qual]);
    if (attrs) routesOf(attrs, piece.qual);
    return piece;
  };

  const named = (k, b) => (k < b && isWord(toks[k]) && toks[k].v !== '_' ? toks[k].v : null);

  // What stands in toks[a .. b): the file or a `mod` (ctx.kind 'mod'), an impl block, a trait.
  function items(a, b, parent, ctx) {
    let k = a;
    while (k < b) {
      if (isPunct(toks[k], ';')) {
        k += 1;
        continue;
      }
      const start = k;
      const [attrs, afterAttrs] = attributes(k, b);
      k = afterAttrs;
      if (k >= b) break;
      const sigAt = k;
      let pub = false;
      if (isWord(toks[k], 'pub')) {
        pub = true;
        k += 1;
        if (isPunct(toks[k], '(')) k = closeOf(k) + 1;
      }
      while (k < b && isWord(toks[k]) && (ITEM_MODIFIERS.has(toks[k].v) || (toks[k].v === 'const' && isWord(toks[k + 1]) && (toks[k + 1].v === 'fn' || ITEM_MODIFIERS.has(toks[k + 1].v))))) {
        k += 1;
        if (k < b && toks[k].t === 'str') k += 1;
      }
      const w = toks[k];
      const word = k < b && isWord(w) ? w.v : '';
      const exported = ctx.kind === 'trait' ? ctx.exported : pub || ctx.open === true;
      if (word === 'use') {
        const end = endOf(k, b);
        useTree(k + 1, end - 1, [], parent || '', pub);
        k = Math.max(end, k + 1);
      } else if (word === 'crate' && named(k + 1, b)) {
        c.ref('import', parent || '', toks[k + 1].v, toks[k + 1].pos, { module: '' });
        k = Math.max(endOf(k, b), k + 1);
      } else if (word === 'mod' && named(k + 1, b)) {
        skip[k + 1] = 1;
        if (isPunct(toks[k + 2], '{')) {
          const close = closeOf(k + 2);
          const last = lastOf(close);
          const piece = make({ kind: 'type', name: toks[k + 1].v, start: toks[start].pos, end: toks[last].end, sig: slice(sigAt, k + 2), exported: pub }, parent, { kind: 'mod' }, start, last, null);
          items(k + 3, close, piece.qual, { kind: 'mod' });
          k = last + 1;
        } else {
          c.ref('import', parent || '', toks[k + 1].v, toks[k + 1].pos, { module: 'self', re: pub });
          k = Math.max(endOf(k, b), k + 1);
        }
      } else if (word === 'fn' && named(k + 1, b)) {
        skip[k + 1] = 1;
        let j = k + 2;
        if (isPunct(toks[j], '<')) j = afterAngles(j);
        if (!isPunct(toks[j], '(')) {
          k = Math.max(afterItem(k, b), k + 1);
          continue;
        }
        const e = headEnd(closeOf(j) + 1, b);
        const last = lastOf(e < b && isPunct(toks[e], '{') ? closeOf(e) : Math.min(e, b - 1));
        make({ kind: ctx.kind === 'mod' ? 'function' : 'method', name: toks[k + 1].v, start: toks[start].pos, end: toks[last].end, sig: slice(sigAt, e), exported }, parent, ctx, start, last, attrs);
        k = last + 1;
      } else if ((word === 'struct' || word === 'union' || word === 'enum') && named(k + 1, b)) {
        skip[k + 1] = 1;
        const e = headEnd(k + 2, b);
        const block = e < b && isPunct(toks[e], '{');
        const last = lastOf(block ? closeOf(e) : Math.min(e, b - 1));
        const sigEnd = isPunct(toks[k + 2], '<') ? afterAngles(k + 2) : k + 2;
        const piece = make({ kind: word === 'enum' ? 'type' : 'class', name: toks[k + 1].v, start: toks[start].pos, end: toks[last].end, sig: slice(sigAt, sigEnd), exported }, parent, { kind: 'mod' }, start, last, null);
        types.add(piece.qual);
        if (word === 'enum' && block) {
          for (const [x, y] of splitArgs(toks, e + 1, closeOf(e))) {
            const s = attributes(x, y)[1];
            if (s >= y || !isWord(toks[s])) continue;
            skip[s] = 1;
            c.piece({ kind: 'variable', name: toks[s].v, parent: piece.qual, start: toks[s].pos, end: toks[lastOf(y - 1)].end, sig: toks[s].v, exported });
          }
        }
        k = last + 1;
      } else if (word === 'trait' && named(k + 1, b)) {
        skip[k + 1] = 1;
        let j = k + 2;
        if (isPunct(toks[j], '<')) j = afterAngles(j);
        const e = headEnd(j, b);
        const block = e < b && isPunct(toks[e], '{');
        const last = lastOf(block ? closeOf(e) : Math.min(e, b - 1));
        const piece = make({ kind: 'type', name: toks[k + 1].v, start: toks[start].pos, end: toks[last].end, sig: slice(sigAt, e), exported: pub }, parent, { kind: 'mod' }, start, last, null);
        types.add(piece.qual);
        if (isPunct(toks[j], ':')) {
          let x = j + 1;
          while (x < e && !isWord(toks[x], 'where')) {
            const path = pathAt(x, e);
            if (!path) break;
            c.ref('extends', piece.qual, path.name, path.pos, { on: path.on });
            x = path.after;
            while (x < e && !isPunct(toks[x], '+') && !isWord(toks[x], 'where')) x = isPunct(toks[x], '<') ? afterAngles(x) : x + 1;
            if (isPunct(toks[x], '+')) x += 1;
          }
        }
        if (block) items(e + 1, closeOf(e), piece.qual, { kind: 'trait', exported: pub });
        k = last + 1;
      } else if (word === 'impl') {
        let j = k + 1;
        if (isPunct(toks[j], '<')) j = afterAngles(j);
        const e = headEnd(j, b);
        let forAt = -1;
        for (let i = j; i < e; i++) {
          if (isPunct(toks[i], '<')) i = afterAngles(i) - 1;
          else if (isWord(toks[i], 'for')) {
            forAt = i;
            break;
          } else if (isWord(toks[i], 'where')) break;
        }
        const target = pathAt(forAt >= 0 ? forAt + 1 : j, e);
        const trait = forAt >= 0 ? pathAt(j, forAt) : null;
        if (target && e < b && isPunct(toks[e], '{')) {
          const typeQual = parent ? `${parent}.${target.name}` : target.name;
          if (trait) impls.push({ typeQual, around: parent, trait });
          items(e + 1, closeOf(e), parent, { kind: 'impl', type: typeQual, open: trait !== null });
        }
        k = Math.max(e < b && isPunct(toks[e], '{') ? closeOf(e) + 1 : e + 1, k + 1);
      } else if ((word === 'const' || word === 'static' || word === 'type') && k + 1 < b) {
        const at = isWord(toks[k + 1], 'mut') ? k + 2 : k + 1;
        const end = endOf(k, b);
        const last = lastOf(end - 1);
        if (named(at, b)) {
          let eq = at + 1;
          while (eq < end - 1 && !isPunct(toks[eq], '=')) eq = isPunct(toks[eq], '<') ? afterAngles(eq) : isOpen(toks[eq]) ? closeOf(eq) + 1 : eq + 1;
          const piece = make({ kind: word === 'type' ? 'type' : 'variable', name: toks[at].v, start: toks[start].pos, end: toks[last].end, sig: slice(sigAt, Math.min(eq, end - 1)), exported }, parent, ctx, start, last, null);
          if (piece && word === 'type') types.add(piece.qual);
        }
        k = Math.max(end, k + 1);
      } else if (word === 'macro_rules' && isPunct(toks[k + 1], '!') && named(k + 2, b)) {
        const end = afterItem(k + 3, b);
        const last = lastOf(end - 1);
        make({ kind: 'function', name: toks[k + 2].v, start: toks[start].pos, end: toks[last].end, sig: `macro_rules! ${toks[k + 2].v}`, exported: attrs.some((attr) => attr.name === 'macro_export') }, parent, { kind: 'mod' }, start, last, null);
        k = Math.max(end, k + 1);
      } else k = Math.max(afterItem(k, b), k + 1);
    }
  }

  items(0, n, null, { kind: 'mod' });

  for (const m of late) {
    const parent = types.has(m.typeQual) ? m.typeQual : m.around;
    const piece = c.piece({ ...m.made, qual: `${m.typeQual}.${m.made.name}`, parent });
    spans.push([m.first, m.last, piece.qual]);
    if (m.attrs) routesOf(m.attrs, piece.qual);
  }
  for (const m of impls) c.ref('extends', types.has(m.typeQual) ? m.typeQual : m.around || '', m.trait.name, m.trait.pos, { on: m.trait.on });

  // Which piece every token stands in: the outer pieces first, the inner ones over them.
  const owner = new Array(n).fill('');
  spans.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  for (const [a, b, qual] of spans) for (let i = Math.max(a, 0); i <= b && i < n; i++) owner[i] = qual;

  const channel = (at, open, on, from) => {
    const name = toks[at].v;
    const close = closeOf(open);
    const args = splitArgs(toks, open + 1, close);
    const plain = (i) => (args[i] && args[i][1] - args[i][0] === 1 && toks[args[i][0]].t === 'str' && toks[args[i][0]].q !== "'" ? toks[args[i][0]].v : null);
    const s0 = plain(0);
    const pos = toks[at].pos;
    if (name === 'route' && on !== null && s0 !== null && args.length >= 2) {
      for (let x = args[1][0]; x < args[1][1]; x++) {
        const method = isWord(toks[x]) ? toks[x].v : '';
        if ((!HTTP_METHODS.includes(method) && method !== 'any') || !isPunct(toks[x + 1], '(')) continue;
        const inner = closeOf(x + 1);
        let handler = chain(x + 2, inner);
        if (handler === null && inner === x + 2 && isPunct(toks[inner + 1], '.') && isWord(toks[inner + 2], 'to') && isPunct(toks[inner + 3], '(')) handler = chain(inner + 4, closeOf(inner + 3));
        const point = httpName(method === 'any' ? 'ALL' : method, s0);
        if (point) {
          const piece = c.piece({ kind: 'route', name: point, qual: point, parent: from || null, start: pos, end: toks[lastOf(close)].end, sig: point });
          c.ref('route', piece.qual, point, pos, { as: handler });
          for (let i = open; i <= close && i < n; i++) owner[i] = piece.qual;
        }
        x = inner;
      }
    } else if (HTTP_METHODS.includes(name) && s0 !== null && args.length === 1 && (FULL_ADDRESS.test(s0) || (on !== null && ON_REQWEST.test(on)))) {
      const point = httpName(name, s0);
      if (point) c.ref('http-call', from, point, pos, { on });
    } else if (on !== null && ON_ENV.test(on) && s0 !== null && (name === 'var' || name === 'var_os')) c.ref('key-read', from, s0, pos, { on });
    else if (on !== null && ON_ENV.test(on) && s0 !== null && (name === 'set_var' || name === 'remove_var')) c.ref('key-write', from, s0, pos, { on });
    else if (on !== null && s0 !== null && (name === 'emit' || name === 'emit_all' || name === 'publish')) c.ref('event-emit', from, s0, pos, { on });
    else if (on !== null && s0 !== null && args.length >= 2 && (name === 'listen' || name === 'subscribe')) c.ref('event-on', from, s0, pos, { on });
    else if (on !== null && args.length === 1 && (name === 'layer' || name === 'wrap')) {
      const words = [];
      for (let x = args[0][0]; x < args[0][1] && (isWord(toks[x]) || isPathDot(toks[x])); x++) if (isWord(toks[x])) words.push(toks[x].v);
      if (words.length === 0) return;
      const tail = words[words.length - 1];
      const before = words.length > 1 ? words[words.length - 2] : '';
      c.ref('middleware', from, /^[a-z_]/.test(tail) && /^[A-Z]/.test(before) ? before : tail, pos);
    }
  };

  // The refs: strings that are SQL, calls, and the channel points a call names.
  for (let i = 0; i < n; i++) {
    const t = toks[i];
    if (t.t === 'str') {
      c.sql(t.v, t.pos, t.end, owner[i]);
      continue;
    }
    if (t.t !== 'word' || skip[i] === 1 || KEYWORDS.has(t.v)) continue;
    let open = i + 1;
    if (isPunct(toks[open], '::') && isPunct(toks[open + 1], '<')) {
      const e = skipAngles(toks, open + 1);
      if (e < 0) continue;
      open = e;
    }
    if (!isPunct(toks[open], '(')) continue;
    const on = receiverOf(text, toks, i, ['.', '::']);
    c.ref('call', owner[i], t.v, t.pos, { on });
    channel(i, open, on, owner[i]);
  }
}
