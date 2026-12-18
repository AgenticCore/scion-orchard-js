// The reader for Java. Built on ./tokens.mjs: read its header first.
//
// WHAT IT FINDS
//   pieces  class, record                  -> 'class'
//           interface, enum, @interface    -> 'type'
//           a method and the maker of a class (the method with the class's name)
//                                          -> 'method' in its class ("Shop.find")
//           a field (every name of `int a, b;`) and a constant of an enum
//                                          -> 'variable' in its class
//           CREATE TABLE in a string       -> 'table' (the collector's)
//           Classes inside classes are read the same way ("Outer.Inner.run").
//   exported: `public`; a member of an interface that is not `private`; a constant of an
//           enum when the enum is.
//   refs    import: `import a.b.C;` -> name "C", module "a.b"; `import a.b.*;` -> name "*";
//                   `import static a.b.C.max;` -> name "max", module "a.b.C"
//           call:   name(, x.name(, `new X(` (name "X"); `X::name` is a 'ref'
//           extends: `extends` and `implements` (both are the kind 'extends')
//           route:  @GetMapping, @PostMapping, @PutMapping, @DeleteMapping, @PatchMapping,
//                   @RequestMapping (with `method = RequestMethod.X`, else "ALL") on a
//                   method, joined to the @RequestMapping of its class; @GET … with @Path
//                   (JAX-RS). The ref stands in the method: the method is the handler.
//           http-call: getForObject, getForEntity, postForObject, postForEntity,
//                   postForLocation with a plain string; x.get().uri("/path") (WebClient)
//           sql:    every string and text block that is SQL
//           key-read / key-write: System.getenv, System.getProperty, System.setProperty,
//                   env.getProperty("k"), @Value("${k}")
//           event-emit / event-on: publishEvent(new X(…)) and @EventListener (the name is
//                   the class of the event), emit("n"), publish("n"), subscribe("n", …),
//                   on("n", …), @KafkaListener(topics), @RabbitListener(queues),
//                   @JmsListener(destination)
//           middleware: addInterceptor(x), addFilter(x), addFilterBefore(x, …),
//                   addFilterAfter(x, …), in the order written
//
// WHAT IT DOES NOT FIND (it does not guess)
//   - the package as a piece (a qual does not hold it); local and anonymous classes;
//   - a path, a key or an event that is a constant or is put together;
//   - the types named in parameters and fields (only calls, `new`, extends and implements);
//   - HTTP calls of builders that name the method far from the address (OkHttp, HttpClient).

import { tokenize, matchBrackets, splitArgs, skipAngles, receiverOf, lastSegment, isWord, isPunct, httpName, clip, collector } from './tokens.mjs';

export const LANGUAGE = 'java';
export const EXTENSIONS = ['.java'];

const OPTIONS = {
  lineComments: ['//'],
  blockComments: [['/*', '*/']],
  tripleQuotes: ['"""'],
  quotes: ['"', "'"],
  puncts: ['->', '::', '...', '==', '!=', '<=', '>=', '&&', '||'],
  wordChars: '$',
};

const MODIFIERS = new Set(['public', 'protected', 'private', 'static', 'final', 'abstract', 'native', 'synchronized', 'transient', 'volatile', 'strictfp', 'default', 'sealed']);
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'try', 'return', 'throw', 'super', 'this', 'assert', 'do', 'else', 'new', 'instanceof', 'case', 'yield']);
const TYPE_WORDS = new Set(['class', 'record', 'interface', 'enum']);
const MAPPINGS = new Map([['GetMapping', 'GET'], ['PostMapping', 'POST'], ['PutMapping', 'PUT'], ['DeleteMapping', 'DELETE'], ['PatchMapping', 'PATCH'], ['RequestMapping', null]]);
const VERBS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);
const CLIENT_CALLS = new Map([['getForObject', 'GET'], ['getForEntity', 'GET'], ['postForObject', 'POST'], ['postForEntity', 'POST'], ['postForLocation', 'POST']]);
const LISTENERS = new Map([['KafkaListener', 'topics'], ['RabbitListener', 'queues'], ['JmsListener', 'destination']]);
const FILTER_CALLS = new Set(['addInterceptor', 'addFilter', 'addFilterBefore', 'addFilterAfter']);
const AFTER_VERB = /\.(get|post|put|delete|patch|head|options)\(\)$/;
const HOLE = /^\$\{([^:}]+)(?::[^}]*)?\}$/;

const joinPath = (prefix, path) => `/${prefix}/${path}`.replace(/\/{2,}/g, '/');

export function read(text, { path } = {}) {
  const source = typeof text === 'string' ? text : '';
  const c = collector(source, path);
  try {
    const toks = tokenize(source, OPTIONS);
    for (const p of matchBrackets(toks)) c.problem(p.pos, p.what);
    readJava(source, toks, c);
  } catch (err) {
    c.problem(0, `the reader stopped: ${err && err.message}`);
  }
  return c.done();
}

function readJava(text, toks, c) {
  const n = toks.length;
  const skip = new Uint8Array(n); // 1: this word is the name of a declaration, not a call
  const spans = []; // [first token, last token, qual] of every piece that can hold refs

  const isOpen = (t) => Boolean(t) && t.t === 'punct' && t.v.length === 1 && '([{'.includes(t.v);
  const closeOf = (k) => (toks[k].mate > k ? Math.min(toks[k].mate, n) : n);
  const lastOf = (k) => Math.min(Math.max(k, 0), n - 1);
  const slice = (a, b) => (b > a && a < n ? text.slice(toks[a].pos, toks[lastOf(b - 1)].end) : '');
  const afterAngles = (k) => {
    const e = skipAngles(toks, k);
    return e > 0 ? e : k + 1;
  };

  // The index after the next ";" outside brackets, at most `limit`.
  const endOf = (k, limit) => {
    let j = k;
    while (j < limit) {
      if (isPunct(toks[j], ';')) return j + 1;
      j = isOpen(toks[j]) ? closeOf(j) + 1 : j + 1;
    }
    return limit;
  };

  // The annotations that start at k: [[{ name, open, pos }], the index after them].
  const annotations = (k, limit) => {
    const list = [];
    let j = k;
    while (j < limit && isPunct(toks[j], '@') && isWord(toks[j + 1]) && toks[j + 1].v !== 'interface') {
      let e = j + 1;
      while (isPunct(toks[e + 1], '.') && isWord(toks[e + 2])) e += 2;
      const found = { name: toks[e].v, open: -1, pos: toks[j].pos };
      j = e + 1;
      if (isPunct(toks[j], '(')) {
        found.open = j;
        j = closeOf(j) + 1;
      }
      list.push(found);
    }
    return [list, j];
  };

  // The parts of an annotation: [{ key, a, b }]; a part with no name has the key "value".
  const partsOf = (anno) => {
    if (anno.open < 0) return [];
    return splitArgs(toks, anno.open + 1, closeOf(anno.open)).map(([a, b]) => (isWord(toks[a]) && isPunct(toks[a + 1], '=') ? { key: toks[a].v, a: a + 2, b } : { key: 'value', a, b }));
  };

  // The plain strings an annotation gives under one of the keys; null when it gives
  // something there that is not a plain string (a constant: not guessed).
  const stringsOf = (anno, keys) => {
    const out = [];
    for (const part of partsOf(anno)) {
      if (!keys.includes(part.key)) continue;
      if (isPunct(toks[part.a], '{')) {
        for (const [p, q] of splitArgs(toks, part.a + 1, closeOf(part.a))) {
          if (q - p !== 1 || toks[p].t !== 'str') return null;
          out.push(toks[p].v);
        }
      } else if (part.b - part.a === 1 && toks[part.a].t === 'str') out.push(toks[part.a].v);
      else return null;
    }
    return out;
  };

  // A list of types after `extends` or `implements`: one 'extends' ref each.
  const typeList = (x, limit, from) => {
    let j = x;
    while (j < limit && isWord(toks[j])) {
      let last = j;
      while (isPunct(toks[last + 1], '.') && isWord(toks[last + 2])) last += 2;
      c.ref('extends', from, toks[last].v, toks[last].pos, { on: last > j ? slice(j, last - 1) : null });
      j = last + 1;
      if (isPunct(toks[j], '<')) {
        const e = skipAngles(toks, j);
        if (e < 0) break;
        j = e;
      }
      if (!isPunct(toks[j], ',')) break;
      j += 1;
    }
  };

  // The route prefix a class gives: "" when it gives none, null when it is not plain.
  const prefixOf = (annos) => {
    for (const anno of annos) {
      if (anno.name !== 'RequestMapping' && anno.name !== 'Path') continue;
      const paths = stringsOf(anno, ['value', 'path']);
      if (paths === null) return null;
      if (paths.length > 0) return paths[0];
    }
    return '';
  };

  // The channel points the annotations of a method name.
  const pointsOf = (annos, piece, info, paramsOpen) => {
    const route = (method, path, pos) => {
      const point = httpName(method, joinPath(info.prefix, path));
      if (point) c.ref('route', piece.qual, point, pos);
    };
    const pathAnno = annos.find((anno) => anno.name === 'Path');
    for (const anno of annos) {
      if (MAPPINGS.has(anno.name) && info.prefix !== null) {
        const paths = stringsOf(anno, ['value', 'path']);
        if (paths === null) continue;
        let methods = [MAPPINGS.get(anno.name)];
        if (methods[0] === null) {
          methods = [];
          for (const part of partsOf(anno)) {
            if (part.key !== 'method') continue;
            for (let i = part.a; i < part.b; i++) if (isWord(toks[i]) && VERBS.has(toks[i].v)) methods.push(toks[i].v);
          }
          if (methods.length === 0) methods = ['ALL'];
        }
        for (const method of methods) for (const p of paths.length > 0 ? paths : ['']) route(method, p, anno.pos);
      } else if (VERBS.has(anno.name) && anno.open < 0 && info.prefix !== null) {
        const own = pathAnno ? stringsOf(pathAnno, ['value']) : [];
        if (own !== null) route(anno.name, own.length > 0 ? own[0] : '', anno.pos);
      } else if (LISTENERS.has(anno.name)) {
        for (const name of stringsOf(anno, [LISTENERS.get(anno.name)]) || []) c.ref('event-on', piece.qual, name, anno.pos);
      } else if (anno.name === 'EventListener') {
        const named = [];
        if (anno.open >= 0) {
          for (let i = anno.open + 1; i < closeOf(anno.open); i++) if (isWord(toks[i]) && isPunct(toks[i + 1], '.') && isWord(toks[i + 2], 'class')) named.push(toks[i].v);
        } else if (paramsOpen >= 0) {
          let i = paramsOpen + 1;
          const close = closeOf(paramsOpen);
          while (i < close && (isWord(toks[i], 'final') || isPunct(toks[i], '@') || isPunct(toks[i - 1], '@'))) i += 1;
          while (i < close && isWord(toks[i]) && isPunct(toks[i + 1], '.') && isWord(toks[i + 2])) i += 2;
          if (i < close && isWord(toks[i]) && !isPunct(toks[i + 1], ')')) named.push(toks[i].v);
        }
        for (const name of named) c.ref('event-on', piece.qual, name, anno.pos);
      }
    }
  };

  // The constants at the start of the body of an enum; the index after them.
  const enumConstants = (a, b, parent, exported) => {
    let k = a;
    while (k < b) {
      k = annotations(k, b)[1];
      if (!isWord(toks[k])) break;
      const first = k;
      skip[first] = 1;
      let e = k + 1;
      if (isPunct(toks[e], '(')) e = closeOf(e) + 1;
      if (isPunct(toks[e], '{')) e = closeOf(e) + 1;
      c.piece({ kind: 'variable', name: toks[first].v, parent, start: toks[first].pos, end: toks[lastOf(e - 1)].end, sig: toks[first].v, exported });
      k = e;
      if (!isPunct(toks[k], ',')) break;
      k += 1;
    }
    if (k < b && isPunct(toks[k], ';')) k += 1;
    return Math.min(k, b);
  };

  const typeDecl = (start, modsAt, at, b, parent, info, annos, mods, typeWord) => {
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
    const kind = typeWord === 'class' || typeWord === 'record' ? 'class' : 'type';
    const piece = c.piece({ kind, name, parent, start: toks[start].pos, end: toks[last].end, sig: slice(modsAt, Math.min(open, b)), exported });
    spans.push([start, last, piece.qual]);
    for (let i = j; i < open; i++) {
      if (isWord(toks[i], 'extends') || isWord(toks[i], 'implements')) typeList(i + 1, open, piece.qual);
    }
    if (hasBody) {
      const close = closeOf(open);
      const from = typeWord === 'enum' ? enumConstants(open + 1, close, piece.qual, exported) : open + 1;
      members(from, close, piece.qual, { memberPublic: typeWord === 'interface', prefix: prefixOf(annos) });
    }
    return last + 1;
  };

  // A method or a field that starts at k (after its annotations and modifiers).
  const member = (start, modsAt, k, b, parent, info, annos, mods) => {
    let j = k;
    if (isPunct(toks[j], '<')) j = afterAngles(j);
    let name = -1;
    let stop = -1;
    while (j < b) {
      const t = toks[j];
      if (t.t === 'word') {
        name = j;
        j += 1;
      } else if (isPunct(t, '<')) j = afterAngles(j);
      else if (isPunct(t, '[')) j = closeOf(j) + 1;
      else if (isPunct(t, '.') || isPunct(t, '...') || isPunct(t, '?') || isPunct(t, '&')) j += 1;
      else {
        stop = j;
        break;
      }
    }
    if (stop < 0 || name < 0 || parent === null) return Math.max(endOf(k, b), k + 1);
    const exported = mods.has('public') || (info.memberPublic && !mods.has('private'));
    if (isPunct(toks[stop], '(')) {
      skip[name] = 1;
      let e = closeOf(stop) + 1;
      while (e < b && !isPunct(toks[e], '{') && !isPunct(toks[e], ';')) e = isOpen(toks[e]) ? closeOf(e) + 1 : e + 1;
      const last = lastOf(e < b && isPunct(toks[e], '{') ? closeOf(e) : Math.min(e, b - 1));
      const piece = c.piece({ kind: 'method', name: toks[name].v, parent, start: toks[start].pos, end: toks[last].end, sig: slice(modsAt, Math.min(e, b)), exported });
      spans.push([start, last, piece.qual]);
      pointsOf(annos, piece, info, stop);
      return last + 1;
    }
    if (isPunct(toks[stop], '=') || isPunct(toks[stop], ';') || isPunct(toks[stop], ',')) {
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
    if (isPunct(toks[stop], '{')) return closeOf(stop) + 1;
    return Math.max(endOf(stop, b), k + 1);
  };

  // What stands in toks[a .. b): the top of the file (parent null) or the body of a type.
  function members(a, b, parent, info) {
    let k = a;
    while (k < b) {
      if (isPunct(toks[k], ';')) {
        k += 1;
        continue;
      }
      const start = k;
      const [annos, afterAnnos] = annotations(k, b);
      k = afterAnnos;
      const modsAt = k;
      const mods = new Set();
      while (k < b && isWord(toks[k]) && MODIFIERS.has(toks[k].v)) {
        mods.add(toks[k].v);
        k += 1;
      }
      if (k >= b) break;
      const w = toks[k];
      if (parent === null && isWord(w, 'package')) {
        k = endOf(k, b);
        continue;
      }
      if (parent === null && isWord(w, 'import')) {
        const end = endOf(k, b);
        const parts = [];
        for (let i = k + 1; i < end; i++) if ((toks[i].t === 'word' && toks[i].v !== 'static') || isPunct(toks[i], '*')) parts.push(toks[i].v);
        if (parts.length > 0) c.ref('import', '', parts[parts.length - 1], w.pos, { module: parts.slice(0, -1).join('.') });
        k = end;
        continue;
      }
      if (isPunct(w, '@') && isWord(toks[k + 1], 'interface') && isWord(toks[k + 2])) {
        k = typeDecl(start, modsAt, k + 1, b, parent, info, annos, mods, 'interface');
        continue;
      }
      if (isWord(w) && TYPE_WORDS.has(w.v) && isWord(toks[k + 1]) && (w.v !== 'record' || isPunct(toks[k + 2], '(') || isPunct(toks[k + 2], '<'))) {
        k = typeDecl(start, modsAt, k, b, parent, info, annos, mods, w.v);
        continue;
      }
      if (isPunct(w, '{')) {
        k = closeOf(k) + 1;
        continue;
      }
      k = member(start, modsAt, k, b, parent, info, annos, mods);
    }
  }

  members(0, n, null, { memberPublic: false, prefix: '' });

  // Which piece every token stands in: the outer pieces first, the inner ones over them.
  const owner = new Array(n).fill('');
  spans.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  for (const [a, b, qual] of spans) for (let i = Math.max(a, 0); i <= b && i < n; i++) owner[i] = qual;

  const channel = (at, on, from) => {
    const name = toks[at].v;
    const open = at + 1;
    const args = splitArgs(toks, open + 1, closeOf(open));
    const plain = (i) => (args[i] && args[i][1] - args[i][0] === 1 && toks[args[i][0]].t === 'str' ? toks[args[i][0]].v : null);
    const s0 = plain(0);
    const pos = toks[at].pos;
    // `new X(…)` or a chain of names as an argument: the last name.
    const named = (part) => {
      if (!part) return null;
      let x = part[0];
      if (isWord(toks[x], 'new')) x += 1;
      let last = -1;
      while (x < part[1] && isWord(toks[x])) {
        last = x;
        if (isPunct(toks[x + 1], '.') && x + 2 < part[1]) x += 2;
        else break;
      }
      return last >= 0 ? toks[last].v : null;
    };
    if (CLIENT_CALLS.has(name) && s0 !== null) {
      const point = httpName(CLIENT_CALLS.get(name), s0);
      if (point) c.ref('http-call', from, point, pos, { on });
    } else if (name === 'uri' && s0 !== null && on !== null && AFTER_VERB.test(on)) {
      const point = httpName(AFTER_VERB.exec(on)[1], s0);
      if (point) c.ref('http-call', from, point, pos, { on });
    } else if (on === 'System' && s0 !== null && (name === 'getenv' || name === 'getProperty')) c.ref('key-read', from, s0, pos, { on });
    else if (on === 'System' && s0 !== null && (name === 'setProperty' || name === 'clearProperty')) c.ref('key-write', from, s0, pos, { on });
    else if (name === 'getProperty' && s0 !== null && ['env', 'environment'].includes(lastSegment(on))) c.ref('key-read', from, s0, pos, { on });
    else if (name === 'publishEvent' && args[0] && isWord(toks[args[0][0]], 'new') && named(args[0])) c.ref('event-emit', from, named(args[0]), pos, { on });
    else if ((name === 'emit' || name === 'publish') && s0 !== null) c.ref('event-emit', from, s0, pos, { on });
    else if ((name === 'subscribe' || name === 'on') && s0 !== null && args.length >= 2) c.ref('event-on', from, s0, pos, { on });
    else if (FILTER_CALLS.has(name) && named(args[0])) c.ref('middleware', from, named(args[0]), pos, { on });
  };

  // The refs: strings that are SQL, calls, `new`, method references, and channel points.
  for (let i = 0; i < n; i++) {
    const t = toks[i];
    const from = owner[i];
    if (t.t === 'str') {
      c.sql(t.v, t.pos, t.end, from);
      continue;
    }
    if (isPunct(t, '::') && isWord(toks[i + 1]) && toks[i + 1].v !== 'new') {
      c.ref('ref', from, toks[i + 1].v, toks[i + 1].pos, { on: receiverOf(text, toks, i + 1, ['.', '::']) });
      continue;
    }
    if (t.t !== 'word') continue;
    if (t.v === 'new') {
      let j = i + 1;
      let last = -1;
      while (isWord(toks[j])) {
        last = j;
        if (isPunct(toks[j + 1], '.') && isWord(toks[j + 2])) j += 2;
        else {
          j += 1;
          break;
        }
      }
      if (last < 0) continue;
      if (isPunct(toks[j], '<')) j = afterAngles(j);
      if (!isPunct(toks[j], '(')) continue;
      skip[last] = 1;
      c.ref('call', from, toks[last].v, toks[last].pos, { on: last > i + 1 ? clip(slice(i + 1, last - 1).replace(/\s+/g, ''), 80) : null });
      continue;
    }
    if (isPunct(toks[i - 1], '@')) {
      const hole = t.v === 'Value' && isPunct(toks[i + 1], '(') && toks[i + 2] && toks[i + 2].t === 'str' && isPunct(toks[i + 3], ')') ? HOLE.exec(toks[i + 2].v) : null;
      if (hole) c.ref('key-read', from, hole[1].trim(), t.pos);
      continue;
    }
    if (skip[i] === 1 || KEYWORDS.has(t.v) || !isPunct(toks[i + 1], '(')) continue;
    const on = receiverOf(text, toks, i);
    c.ref('call', from, t.v, t.pos, { on });
    channel(i, on, from);
  }
}
