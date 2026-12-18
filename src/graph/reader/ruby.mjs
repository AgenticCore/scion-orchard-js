// The reader for Ruby. Built on ./tokens.mjs: read its header first.
//
// Ruby closes its blocks with the word `end`, not with a bracket. So this reader first
// gives every opening word (class, module, def, if, unless, while, until, case, begin, for,
// do) its `end`, and then reads the pieces.
//
// WHAT IT FINDS
//   pieces  class X, class A::B            -> 'class' (name as written: "A::B")
//           module X                       -> 'type'; what stands in it has it as parent
//           def name in a class or module  -> 'method' ("User.save!"); `def self.name` and a
//                                             def inside `class << self` have the name
//                                             "self.name" ("User.self.find")
//           def name at the top            -> 'function'
//           attr_reader / attr_writer / attr_accessor :a  -> 'method' "a" (a writer: "a=")
//           NAME = …                       -> 'variable'
//           get '/x' do … end, get '/x', to: 'a#b', resources :x, root 'a#b'
//                                          -> 'route', qual "GET /x"
//           CREATE TABLE in a string       -> 'table' (the collector's)
//   exported: everything that does not stand under `private` or `protected` (a bare line,
//           `private def x`, `private :x`, private_constant :X, private_class_method :x).
//   refs    import: require 'x' -> name "*", module "x"; require_relative 'x' -> module
//                   "./x" (the dot says: beside this file); load 'x.rb'; autoload :X, 'x'
//           call:   name(…), x.name, x.name(…), and a command with what it is given
//                   (`render json: x`, `find_user id`); the receiver as written in `on`
//           extends: class X < Base; include / extend / prepend M (a mixin)
//           route:  get / post / put / patch / delete / head / options with a plain path
//                   (Sinatra with a block: what stands in the block stands in the route;
//                   Rails with `to: 'users#show'` or `'/x' => 'users#show'`: the handler in
//                   `as`), resources :x and resource :x (their usual routes, `only:` and
//                   `except:` kept, `path:` kept), root, inside namespace :x do, scope '/x'
//                   do and resources :x do (the prefix is joined)
//           http-call: HTTParty / Faraday / RestClient / Excon / Typhoeus / HTTP .get('…')
//                   …, Net::HTTP.get(URI('…')); in a test file (a name that ends in
//                   _spec.rb or _test.rb or starts with test_) `get '/x'` is a call and
//                   not a route
//           sql:    every string and heredoc that is SQL
//           key-read / key-write: ENV['K'], ENV.fetch('K'), session[:k], cookies[:k]
//                   (written when `=` follows), x.cache.read / fetch / write / delete('k')
//           event-emit / event-on: Notifications.instrument / subscribe, x.broadcast("n"),
//                   stream_from "n", x.publish("n"), x.emit("n"), x.subscribe("n") { … }
//           middleware: use X, config.middleware.use X, before_action :x, in the order written
//
// WHAT IT DOES NOT FIND (it does not guess)
//   - a call with no brackets, no receiver and nothing after it (`save`): it cannot be
//     told from a local name; a method made by define_method or method_missing;
//   - `x.get('/path')` on a connection object (the receiver is not a known client);
//   - the controller of `resource :x` (Rails makes its name plural), a route whose
//     `only:` or `path:` is not written out; the name of a path parameter of nested
//     resources is written ":x_id" with the name as written (Rails makes it singular);
//   - a string with #{…} as a path or a key; calls inside #{…} of a string.

import { tokenize, matchBrackets, splitArgs, receiverOf, lastSegment, isWord, isPunct, httpName, clip, collector, work } from './tokens.mjs';

export const LANGUAGE = 'ruby';
export const EXTENSIONS = ['.rb', '.rake'];

const HEREDOC = /^<<([~-]?)(["'`]?)([A-Za-z_][A-Za-z0-9_]*)\2/;
const PERCENT = /^%([wWiIqQr]?)([(\[{<|!\/])/;
const PERCENT_CLOSE = new Map([['(', ')'], ['[', ']'], ['{', '}'], ['<', '>']]);
const REGEX_AFTER = new Set(['if', 'unless', 'when', 'and', 'or', 'not', 'return', 'while', 'until', 'elsif', 'then', 'puts', 'in']);

const isLetterCode = (code) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code > 127;
const isWordCode = (code) => isLetterCode(code) || (code >= 48 && code <= 57);

// What only Ruby has: =begin … =end, heredocs, /regular expressions/, %w[…] and the like,
// and names that end in "?" or "!". One reader per file: it remembers the heredoc bodies
// that start on the next line.
function makeSpecial() {
  let pending = null; // { from, to }: the text of heredoc bodies still to step over
  return (text, i, to, out, push) => {
    if (pending && i >= pending.from) {
      const j = pending.to;
      pending = null;
      if (j > i) return j;
    }
    const code = text.charCodeAt(i);
    if (code === 61 && (i === 0 || text[i - 1] === '\n') && text.startsWith('=begin', i)) {
      const e = text.indexOf('\n=end', i);
      if (e < 0) return to;
      const stop = text.indexOf('\n', e + 1);
      return stop < 0 || stop > to ? to : stop;
    }
    if (code === 60 && text[i + 1] === '<') {
      const m = HEREDOC.exec(text.slice(i, i + 80));
      const before = i > 0 ? text[i - 1] : ' ';
      if (!m || (m[1] === '' && m[2] === '' && !(/^[A-Z]/.test(m[3]) && ' (,=['.includes(before)))) return -1;
      let lineEnd = text.indexOf('\n', i);
      if (lineEnd < 0 || lineEnd > to) lineEnd = to;
      const bodyStart = pending ? Math.min(pending.to + 1, to) : Math.min(lineEnd + 1, to);
      let lineStart = bodyStart;
      let bodyEnd = to;
      let after = to;
      while (lineStart < to) {
        let stop = text.indexOf('\n', lineStart);
        if (stop < 0 || stop > to) stop = to;
        const line = text.slice(lineStart, stop).replace(/\r$/, '');
        if ((m[1] === '' ? line : line.trim()) === m[3]) {
          bodyEnd = lineStart;
          after = stop;
          break;
        }
        if (stop >= to) break;
        lineStart = stop + 1;
      }
      push('str', text.slice(bodyStart, bodyEnd), i, i + m[0].length, { q: '<<', raw: m[2] === "'" });
      pending = { from: pending ? pending.from : bodyStart, to: after };
      return i + m[0].length;
    }
    if (code === 47) {
      const prev = out[out.length - 1];
      const spaced = i > 0 && (text[i - 1] === ' ' || text[i - 1] === '\t');
      const next = text[i + 1];
      const allowed = !prev || (prev.t === 'punct' && !')]}'.includes(prev.v)) || (prev.t === 'word' && (REGEX_AFTER.has(prev.v) || (spaced && next !== ' ' && next !== '=')));
      if (!allowed) return -1;
      let j = i + 1;
      let inClass = false;
      while (j < to && text[j] !== '\n') {
        const d = text[j];
        if (d === '\\') {
          j += 2;
          continue;
        }
        if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) break;
        j += 1;
      }
      if (j >= to || text[j] !== '/') return -1;
      j += 1;
      while (j < to && isLetterCode(text.charCodeAt(j)) && text[j] !== '_') j += 1;
      push('regex', text.slice(i, j), i, j);
      return j;
    }
    if (code === 37) {
      const m = PERCENT.exec(text.slice(i, i + 3));
      if (!m) return -1;
      const prev = out[out.length - 1];
      const before = i > 0 ? text[i - 1] : ' ';
      const starts = !prev || (prev.t === 'punct' && !')]}'.includes(prev.v)) || (m[1] !== '' && ' \t\n(,[='.includes(before));
      if (!starts) return -1;
      const open = m[2];
      const close = PERCENT_CLOSE.get(open) || open;
      let j = i + m[0].length;
      let depth = 1;
      while (j < to) {
        const d = text[j];
        if (d === '\\') {
          j += 2;
          continue;
        }
        if (d === close) {
          depth -= 1;
          if (depth === 0) break;
        } else if (d === open) depth += 1;
        j += 1;
      }
      const body = text.slice(i + m[0].length, Math.min(j, to));
      let end = Math.min(j + 1, to);
      if (m[1] === 'r') {
        while (end < to && isLetterCode(text.charCodeAt(end)) && text[end] !== '_') end += 1;
        push('regex', text.slice(i, end), i, end);
      } else push('str', body, i, end, { q: '%', words: m[1] !== '' && 'wWiI'.includes(m[1]) ? body.split(/\s+/).filter(Boolean) : null });
      return end;
    }
    if (isLetterCode(code)) {
      let j = i + 1;
      while (j < to && isWordCode(text.charCodeAt(j))) j += 1;
      if (j < to && (text[j] === '?' || text[j] === '!') && text[j + 1] !== '=') j += 1;
      push('word', text.slice(i, j), i, j);
      return j;
    }
    return -1;
  };
}

const PUNCTS = ['::', '=>', '<<', '&.', '==', '!=', '<=', '>=', '+=', '-=', '||', '&&', '**', '->', '=~', '...', '..'];

const STRUCT = new Set(['class', 'module', 'def', 'if', 'unless', 'while', 'until', 'case', 'begin', 'for', 'do', 'end']);
const AFTER_OPENS = new Set(['then', 'else', 'elsif', 'do', 'and', 'or', 'not', 'begin', 'ensure', 'when']);
const KEYWORDS = new Set(['alias', 'and', 'begin', 'BEGIN', 'break', 'case', 'class', 'def', 'defined?', 'do', 'else', 'elsif', 'end', 'END', 'ensure', 'false', 'for', 'if', 'in', 'module', 'next', 'nil', 'not', 'or', 'redo', 'rescue', 'retry', 'return', 'self', 'super', 'then', 'true', 'undef', 'unless', 'until', 'when', 'while', 'yield']);
const ARG_STOP = new Set(['do', 'if', 'unless', 'while', 'until', 'and', 'or', 'then', 'rescue', 'in', 'end', 'else', 'elsif', 'when', 'ensure']);
const STARTS_AFTER = new Set(['do', 'then', 'else', 'and', 'or', 'not', 'if', 'unless', 'while', 'until', 'return', 'when', 'elsif']);
const BUILTINS = new Set(['puts', 'print', 'p', 'pp', 'raise', 'fail', 'loop', 'lambda', 'proc', 'format', 'sprintf', 'printf', 'sleep', 'exit', 'abort', 'warn', 'gets', 'rand', 'catch', 'throw', 'binding', 'attr_reader', 'attr_writer', 'attr_accessor', 'private', 'public', 'protected', 'private_constant', 'private_class_method', 'module_function', 'block_given?']);
const VISIBILITY = new Set(['private', 'protected', 'public']);
const ATTRS = new Set(['attr_reader', 'attr_writer', 'attr_accessor']);
const IMPORT_WORDS = new Set(['require', 'require_relative', 'load', 'autoload']);
const MIXINS = new Set(['include', 'extend', 'prepend']);
const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
const CLIENTS = new Set(['HTTParty', 'Faraday', 'RestClient', 'Excon', 'Typhoeus', 'HTTP']);
const NET_CALLS = new Map([['get', 'GET'], ['get_response', 'GET'], ['post', 'POST'], ['post_form', 'POST']]);
const STORES = new Set(['ENV', 'session', 'cookies']);
const MANY = [['index', 'GET', ''], ['new', 'GET', '/new'], ['create', 'POST', ''], ['show', 'GET', '/:id'], ['edit', 'GET', '/:id/edit'], ['update', 'PATCH', '/:id'], ['update', 'PUT', '/:id'], ['destroy', 'DELETE', '/:id']];
const ONE = [['new', 'GET', '/new'], ['create', 'POST', ''], ['show', 'GET', ''], ['edit', 'GET', '/edit'], ['update', 'PATCH', ''], ['update', 'PUT', ''], ['destroy', 'DELETE', '']];
const TEST_FILE = /(_spec|_test)\.rb$|(^|[\\/])test_[^\\/]*\.rb$/;
const CONST_PATH = /^[A-Z][A-Za-z0-9_]*(::[A-Z][A-Za-z0-9_]*)*$/;

const joinPath = (prefix, path) => `/${prefix}/${path}`.replace(/\/{2,}/g, '/');

export function read(text, { path } = {}) {
  const source = typeof text === 'string' ? text : '';
  const c = collector(source, path);
  try {
    const toks = tokenize(source, { lineComments: ['#'], quotes: ['"', "'", '`'], puncts: PUNCTS, wordChars: '@$', special: makeSpecial() });
    for (const p of matchBrackets(toks)) c.problem(p.pos, p.what);
    readRuby(source, toks, c, TEST_FILE.test(String(path || '')));
  } catch (err) {
    c.problem(0, `the reader stopped: ${err && err.message}`);
  }
  return c.done();
}

function readRuby(text, toks, c, isTest) {
  const n = toks.length;
  const skip = new Uint8Array(n); // 1: this word is part of the head of a declaration, not a call
  const spans = []; // [first token, last token, qual] of every piece that can hold refs
  const ender = new Int32Array(n).fill(-1); // for an opening word: the index of its `end`
  const heads = new Map(); // the index of a `def` -> its head

  const isOpen = (t) => Boolean(t) && t.t === 'punct' && t.v.length === 1 && '([{'.includes(t.v);
  const isCloser = (t) => Boolean(t) && t.t === 'punct' && t.v.length === 1 && ')]}'.includes(t.v);
  const closeOf = (k) => (toks[k].mate > k ? Math.min(toks[k].mate, n) : n);
  const lastOf = (k) => Math.min(Math.max(k, 0), n - 1);
  const slice = (a, b) => (b > a && a < n ? text.slice(toks[a].pos, toks[lastOf(b - 1)].end) : '');
  const adjacent = (a, b) => Boolean(a) && Boolean(b) && a.end === b.pos;
  const afterDot = (k) => isPunct(toks[k - 1], '.') || isPunct(toks[k - 1], '&.');
  // `:name` is a symbol; `name: value` is a key of a hash.
  const endsValue = (t) => Boolean(t) && (t.t === 'word' || t.t === 'str' || t.t === 'num' || isCloser(t));
  const isSymbolAt = (k) => isPunct(toks[k - 1], ':') && adjacent(toks[k - 1], toks[k]) && !(adjacent(toks[k - 2], toks[k - 1]) && endsValue(toks[k - 2]));
  const isKeyAt = (k) => isPunct(toks[k + 1], ':') && adjacent(toks[k], toks[k + 1]) && !adjacent(toks[k + 1], toks[k + 2]);
  const isKeywordAt = (k) => !afterDot(k) && !isSymbolAt(k) && !isKeyAt(k);

  // The head of a def that starts at k: its name, whether it is `def self.x`, the index
  // after its parameters, and whether it is `def x = …` (no `end`).
  const defHead = (k) => {
    let j = k + 1;
    let onReceiver = false;
    if (isWord(toks[j]) && isPunct(toks[j + 1], '.')) {
      onReceiver = true;
      j += 2;
    }
    const nameAt = j;
    let name = '';
    if (isWord(toks[j])) {
      name = toks[j].v;
      j += 1;
      if (isPunct(toks[j], '=') && adjacent(toks[j - 1], toks[j]) && isPunct(toks[j + 1], '(')) {
        name += '=';
        j += 1;
      }
    } else {
      while (j < n && toks[j].t === 'punct' && (j === nameAt || adjacent(toks[j - 1], toks[j])) && !(isPunct(toks[j], '(') && j > nameAt && !isPunct(toks[j - 1], '['))) {
        name += toks[j].v;
        j += 1;
      }
    }
    let after = j;
    let endless = false;
    if (j < n && isPunct(toks[j], '(') && !toks[j].nl) {
      after = closeOf(j) + 1;
      endless = after < n && isPunct(toks[after], '=') && !toks[after].nl;
    } else if (j < n && isPunct(toks[j], '=') && !toks[j].nl) endless = true;
    else while (after < n && !toks[after].nl && !isPunct(toks[after], ';')) after = isOpen(toks[after]) ? closeOf(after) + 1 : after + 1;
    return { name, self: onReceiver, nameAt, after: Math.min(after, n), endless };
  };

  // Every opening word gets its `end`.
  const stack = [];
  let loopLine = false; // a `do` on the line of while / until / for belongs to that loop
  for (let k = 0; k < n; k++) {
    const t = toks[k];
    if (t.nl) loopLine = false;
    if (t.t !== 'word' || !STRUCT.has(t.v) || !isKeywordAt(k)) continue;
    const prev = toks[k - 1];
    if (t.v === 'end') {
      if (stack.length > 0) ender[stack.pop()] = k;
      else c.problem(t.pos, 'an end has no opening word');
    } else if (t.v === 'def') {
      const head = defHead(k);
      if (head.name === '') continue;
      heads.set(k, head);
      if (!head.endless) stack.push(k);
      k = Math.max(k, Math.min(head.nameAt, n - 1));
    } else if (t.v === 'class' || t.v === 'module' || t.v === 'case' || t.v === 'begin') stack.push(k);
    else if (t.v === 'for') {
      stack.push(k);
      loopLine = true;
    } else if (t.v === 'do') {
      if (loopLine) loopLine = false;
      else stack.push(k);
    } else if (t.nl || !prev || (prev.t === 'punct' && !isCloser(prev)) || (prev.t === 'word' && AFTER_OPENS.has(prev.v))) {
      stack.push(k);
      if (t.v === 'while' || t.v === 'until') loopLine = true;
    }
  }
  for (const k of stack) {
    ender[k] = n - 1;
    c.problem(toks[k].pos, `the block that ${toks[k].v} opens has no end`);
  }

  // The last token of the line (the statement) that token k stands in. Where the walk
  // from a token ends depends on that token alone, so it is kept for every token the walk
  // stood at (lastOfLine): a statement that goes on over many lines, asked about again at
  // each of its lines, took time that grew with the square of its length.
  const lastOfLine = new Int32Array(n).fill(-1);
  const lineLast = (k) => {
    const stood = [];
    let out = n - 1;
    let j = k;
    while (j < n) {
      if (lastOfLine[j] >= 0) {
        out = lastOfLine[j];
        break;
      }
      stood.push(j);
      const t = toks[j];
      if (isOpen(t) && t.mate > j && t.mate < n) j = t.mate;
      else if (t.t === 'word' && ender[j] > j && isKeywordAt(j)) j = ender[j];
      const next = toks[j + 1];
      if (!next) {
        out = j;
        break;
      }
      if (next.nl) {
        const cur = toks[j];
        const goesOn = (cur.t === 'punct' && !isCloser(cur)) || isPunct(next, '.') || isPunct(next, '&.');
        if (!goesOn) {
          out = j;
          break;
        }
      }
      j += 1;
    }
    work(stood.length + 1);
    for (const p of stood) lastOfLine[p] = out;
    return out;
  };

  // A name of constants ("A::B") that starts at k: [the index of its last name, the index after it].
  const constChain = (k, limit = n) => {
    let j = isPunct(toks[k], '::') ? k + 1 : k;
    let last = -1;
    while (j < limit && isWord(toks[j]) && /^[A-Z]/.test(toks[j].v)) {
      last = j;
      if (isPunct(toks[j + 1], '::') && isWord(toks[j + 2]) && /^[A-Z]/.test(toks[j + 2].v)) j += 2;
      else {
        j += 1;
        break;
      }
    }
    return [last, last < 0 ? k : j];
  };

  // The symbols on the rest of the line that starts at k: [the index of each name].
  const symbolsFrom = (k) => {
    const out = [];
    const last = lineLast(k);
    for (let i = k; i <= last; i++) if (isWord(toks[i]) && isSymbolAt(i)) out.push(i);
    return out;
  };

  // The pieces in toks[a .. b). `cls` is the class or module around them, or null.
  function walk(a, b, parent, cls) {
    let k = a;
    while (k < b) {
      const t = toks[k];
      if (t.t !== 'word' || !isKeywordAt(k)) {
        k += 1;
        continue;
      }
      const stop = ender[k];
      if (t.v === 'class' && stop > k && isPunct(toks[k + 1], '<<')) {
        if (cls) walk(k + 3, stop, parent, { ...cls, mode: 'public', self: true });
        k = stop + 1;
        continue;
      }
      if ((t.v === 'class' || t.v === 'module') && stop > k) {
        const [last, after] = constChain(k + 1, stop);
        if (last < 0) {
          k += 1;
          continue;
        }
        const name = slice(k + 1, after).replace(/\s+/g, '');
        for (let i = k + 1; i < after; i++) skip[i] = 1;
        const [base, afterBase] = t.v === 'class' && isPunct(toks[after], '<') ? constChain(after + 1, stop) : [-1, after];
        const piece = c.piece({ kind: t.v === 'class' ? 'class' : 'type', name, parent, start: t.pos, end: toks[stop].end, sig: slice(k, base >= 0 ? afterBase : after), exported: true });
        if (base >= 0) c.ref('extends', piece.qual, toks[base].v, toks[base].pos, { on: base > after + 1 ? clip(slice(after + 1, base - 1).replace(/\s+/g, ''), 80) : null });
        spans.push([k, stop, piece.qual]);
        walk(after, stop, piece.qual, { qual: piece.qual, mode: 'public', self: false, methods: new Map(), consts: new Map() });
        k = stop + 1;
        continue;
      }
      if (t.v === 'def' && heads.has(k)) {
        const head = heads.get(k);
        const last = lastOf(head.endless ? lineLast(head.after) : stop > k ? stop : lineLast(k));
        const onSelf = head.self || Boolean(cls && cls.self);
        const name = onSelf ? `self.${head.name}` : head.name;
        const before = toks[k - 1];
        const hidden = !t.nl && isWord(before) && (before.v === 'private' || before.v === 'protected' || before.v === 'private_class_method');
        const exported = !hidden && (!cls || cls.mode === 'public' || (head.self && !cls.self));
        const piece = c.piece({ kind: parent ? 'method' : 'function', name, parent, start: t.pos, end: toks[last].end, sig: slice(k, head.after), exported });
        if (cls) cls.methods.set(name, piece);
        for (let i = k + 1; i < head.after; i++) skip[i] = 1;
        spans.push([k, last, piece.qual]);
        k = last + 1;
        continue;
      }
      if (cls && t.nl && VISIBILITY.has(t.v)) {
        const next = toks[k + 1];
        if (!next || next.nl) cls.mode = t.v;
        else if (!isWord(next, 'def')) {
          for (const i of symbolsFrom(k + 1)) {
            const piece = cls.methods.get(cls.self ? `self.${toks[i].v}` : toks[i].v);
            if (piece) piece.exported = t.v === 'public';
          }
        }
      } else if (cls && t.nl && t.v === 'private_constant') {
        for (const i of symbolsFrom(k + 1)) if (cls.consts.has(toks[i].v)) cls.consts.get(toks[i].v).exported = false;
      } else if (cls && t.nl && t.v === 'private_class_method' && !isWord(toks[k + 1], 'def')) {
        for (const i of symbolsFrom(k + 1)) if (cls.methods.has(`self.${toks[i].v}`)) cls.methods.get(`self.${toks[i].v}`).exported = false;
      } else if (cls && t.nl && ATTRS.has(t.v)) {
        for (const i of symbolsFrom(k + 1)) {
          const name = t.v === 'attr_writer' ? `${toks[i].v}=` : toks[i].v;
          const piece = c.piece({ kind: 'method', name, parent: cls.qual, start: toks[i].pos, end: toks[i].end, sig: `${t.v} ${name}`, exported: cls.mode === 'public' });
          cls.methods.set(name, piece);
        }
      } else if (t.nl && /^[A-Z]/.test(t.v) && isPunct(toks[k + 1], '=')) {
        const last = lineLast(k + 1);
        const piece = c.piece({ kind: 'variable', name: t.v, parent, start: t.pos, end: toks[last].end, sig: t.v, exported: true });
        if (cls) cls.consts.set(t.v, piece);
        skip[k] = 1;
        spans.push([k, last, piece.qual]);
      }
      k += 1;
    }
  }

  walk(0, n, null, null);

  // Which piece every token stands in: the outer pieces first, the inner ones over them.
  const owner = new Array(n).fill('');
  spans.sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  for (const [a, b, qual] of spans) for (let i = Math.max(a, 0); i <= b && i < n; i++) owner[i] = qual;

  const scopes = []; // [first token, last token, path prefix, controller prefix] of namespace / scope / resources blocks
  const scopeAt = (k) => {
    for (let i = scopes.length - 1; i >= 0; i--) if (scopes[i][0] <= k && k <= scopes[i][1]) return { prefix: scopes[i][2], module: scopes[i][3] };
    return { prefix: '', module: '' };
  };

  // Can toks[j] start what a command is given (`render x`, `get '/x'`, `resources :users`)?
  const startsArg = (j) => {
    const x = toks[j];
    if (!x) return false;
    if (x.t === 'str' || x.t === 'num' || x.t === 'regex') return true;
    if (x.t === 'word') return !(ARG_STOP.has(x.v) && isKeywordAt(j)) && !KEYWORDS.has(x.v);
    if (isPunct(x, '->')) return true;
    return isPunct(x, ':') && isWord(toks[j + 1]) && adjacent(x, toks[j + 1]) && !adjacent(toks[j - 1], x);
  };

  // WHERE WHAT A COMMAND IS GIVEN ENDS. A command without brackets takes what follows it up
  // to the end of its statement, and so does every command inside that ("a b c d" is
  // a(b(c(d)))): all of them end at the same token. Walking to that token again for each
  // command took time that grew with the square of a long statement. So the walk is done
  // once: for a token j that is not the first one a command is given, argStop[j] is the
  // token the walk from j stops at, and argComma[j] the first comma it passes on the way
  // (-1: none). Whether the walk stops at j depends on j alone.
  const argStop = new Int32Array(n + 1).fill(-1);
  const argComma = new Int32Array(n + 1).fill(-1);
  const stopsArgs = (j) => {
    const x = toks[j];
    if (x.nl && !isPunct(toks[j - 1], ',')) return true;
    if (x.t === 'word' && ARG_STOP.has(x.v) && isKeywordAt(j)) return true;
    if (isPunct(x, ';')) return true;
    if (isPunct(x, '{') && (toks[j - 1].t === 'str' || toks[j - 1].t === 'word' || isPunct(toks[j - 1], ')'))) return true;
    return isCloser(x);
  };
  const walkArgs = (from) => {
    const passed = [];
    let j = from;
    while (j < n && argStop[j] < 0 && !stopsArgs(j)) {
      passed.push(j);
      j = isOpen(toks[j]) ? closeOf(j) + 1 : j + 1;
    }
    j = Math.min(j, n);
    let stop = j;
    let comma = -1;
    if (j < n && argStop[j] >= 0) {
      stop = argStop[j];
      comma = argComma[j];
    } else if (j < n) argStop[j] = j;
    for (let p = passed.length - 1; p >= 0; p--) {
      const q = passed[p];
      if (isPunct(toks[q], ',')) comma = q;
      argStop[q] = stop;
      argComma[q] = comma;
    }
  };
  // The first comma the walk from j passes, or -1.
  const commaFrom = (j) => {
    if (j >= n) return -1;
    if (argStop[j] < 0) walkArgs(j);
    return argComma[j];
  };

  // What a command without brackets is given: { parts, end }. The parts are those
  // splitArgs gives for toks[i + 1 .. end), read off the commas the walk passed.
  const commandArgs = (i) => {
    const first = toks[i + 1];
    if (!first || first.nl || !startsArg(i + 1)) return { parts: [], end: Math.min(i + 1, n) };
    // (The first token is what starts an argument: the walk never stops at it, and it is
    // no bracket and no comma.)
    const next = i + 2;
    let end = n;
    if (next < n) {
      if (argStop[next] < 0) walkArgs(next);
      end = argStop[next];
    }
    const parts = [];
    let start = i + 1;
    for (let k = commaFrom(next); k >= 0 && k < end; k = commaFrom(k + 1)) {
      work(4);
      if (k > start) parts.push([start, k]);
      start = k + 1;
    }
    if (start < end) parts.push([start, Math.min(end, n)]);
    return { parts, end };
  };

  const blockAt = (j) => {
    const x = toks[j];
    if (!x || x.nl) return -1;
    if (isWord(x, 'do') && ender[j] > j && isKeywordAt(j)) return j;
    return isPunct(x, '{') ? j : -1;
  };

  // ENV['K'], session[:k]: a read, or a write when `=` follows.
  const storeKey = (i, from) => {
    const open = i + 1;
    const close = closeOf(open);
    let name = null;
    if (close - open === 2 && toks[open + 1].t === 'str' && !toks[open + 1].v.includes('#{')) name = toks[open + 1].v;
    else if (close - open === 3 && isPunct(toks[open + 1], ':') && isWord(toks[open + 2])) name = toks[open + 2].v;
    if (name === null || name === '') return;
    const next = toks[close + 1];
    const written = isPunct(next, '=') || isPunct(next, '+=') || isPunct(next, '-=') || (isPunct(next, '||') && isPunct(toks[close + 2], '=') && adjacent(next, toks[close + 2]));
    c.ref(written ? 'key-write' : 'key-read', from, name, toks[i].pos, { on: toks[i].v });
  };

  const channel = (i, name, on, from, parts, end) => {
    const pos = toks[i].pos;
    const plainAt = (a, b) => {
      if (b - a !== 1 || toks[a].t !== 'str') return null;
      const t = toks[a];
      if (t.v.includes('#{') && t.q !== "'" && t.raw !== true) return null;
      return t.v;
    };
    const plain = (part) => (part ? plainAt(part[0], part[1]) : null);
    const symbol = (part) => (part && part[1] - part[0] === 2 && isPunct(toks[part[0]], ':') && isWord(toks[part[0] + 1]) ? toks[part[0] + 1].v : null);
    // The value of `key: …` (or `:key => …`) among what the call is given: [a, b) or null.
    const keyed = (key) => {
      for (const [a, b] of parts) {
        if (isWord(toks[a], key) && isPunct(toks[a + 1], ':') && b > a + 2) return [a + 2, b];
        if (isPunct(toks[a], ':') && isWord(toks[a + 1], key) && isPunct(toks[a + 2], '=>') && b > a + 3) return [a + 3, b];
      }
      return null;
    };
    // A list of names: undefined when the key is not there, null when it cannot be read.
    const names = (key) => {
      const range = keyed(key);
      if (!range) return undefined;
      const [a, b] = range;
      const one = symbol(range);
      if (one !== null) return [one];
      if (b - a === 1 && toks[a].t === 'str' && Array.isArray(toks[a].words)) return toks[a].words;
      if (isPunct(toks[a], '[') && closeOf(a) === b - 1) {
        const list = splitArgs(toks, a + 1, b - 1).map((part) => symbol(part) ?? plain(part));
        return list.includes(null) ? null : list;
      }
      return null;
    };
    const s0 = plain(parts[0]);
    const block = blockAt(end);
    const blockEnd = block < 0 ? -1 : isWord(toks[block], 'do') ? ender[block] : closeOf(block);
    const callLast = lastOf(Math.max(end - 1, i));
    const route = (point, handler, last, inside) => {
      const piece = c.piece({ kind: 'route', name: point, qual: point, parent: from || null, start: pos, end: toks[lastOf(last)].end, sig: point });
      c.ref('route', piece.qual, point, pos, { as: handler });
      if (inside) for (let x = i + 1; x <= last && x < n; x++) owner[x] = piece.qual;
    };

    if (on === null && VERBS.has(name)) {
      let path = s0;
      let handler = null;
      const first = parts[0];
      if (path === null && first && first[1] - first[0] === 3 && isPunct(toks[first[0] + 1], '=>')) {
        path = plainAt(first[0], first[0] + 1);
        handler = plainAt(first[0] + 2, first[0] + 3);
      }
      if (path === null) return;
      const to = keyed('to');
      if (to) handler = plainAt(to[0], to[1]);
      const scope = scopeAt(i);
      const point = httpName(name, joinPath(scope.prefix, path));
      if (!point) return;
      if (isTest) c.ref('http-call', from, point, pos);
      else route(point, handler && handler.includes('#') ? `${scope.module}${handler}` : handler, blockEnd >= 0 ? blockEnd : callLast, blockEnd >= 0);
      return;
    }
    if (on === null && name === 'root' && !isTest) {
      const to = keyed('to');
      const handler = s0 !== null ? s0 : to ? plainAt(to[0], to[1]) : null;
      const scope = scopeAt(i);
      const point = handler && handler.includes('#') ? httpName('GET', joinPath(scope.prefix, '/')) : null;
      if (point) route(point, `${scope.module}${handler}`, callLast, false);
      return;
    }
    if (on === null && (name === 'resources' || name === 'resource') && !isTest) {
      const only = names('only');
      const except = names('except');
      const pathKey = keyed('path');
      const pathName = pathKey ? plainAt(pathKey[0], pathKey[1]) : undefined;
      if (only === null || except === null || pathName === null) return;
      const scope = scopeAt(i);
      const many = name === 'resources';
      for (const part of parts) {
        const res = symbol(part);
        if (res === null) continue;
        const base = joinPath(scope.prefix, pathName === undefined ? res : pathName);
        for (const [action, method, tail] of many ? MANY : ONE) {
          if ((only && !only.includes(action)) || (except && except.includes(action))) continue;
          const point = httpName(method, `${base}${tail}`);
          if (point) route(point, many ? `${scope.module}${res}#${action}` : null, callLast, false);
        }
        if (block >= 0 && isWord(toks[block], 'do')) scopes.push([block, blockEnd, many ? joinPath(base, `:${res}_id`) : base, scope.module]);
      }
      return;
    }
    if (on === null && (name === 'namespace' || name === 'scope') && block >= 0 && isWord(toks[block], 'do') && !isTest) {
      const scope = scopeAt(i);
      const first = symbol(parts[0]) ?? s0;
      let prefix = scope.prefix;
      let controllers = scope.module;
      if (name === 'namespace') {
        if (first === null) return;
        prefix = joinPath(prefix, first);
        controllers = `${controllers}${first}/`;
      } else {
        const pathKey = keyed('path');
        const moduleKey = keyed('module');
        const p = first !== null ? first : pathKey ? plainAt(pathKey[0], pathKey[1]) : null;
        if (p !== null) prefix = joinPath(prefix, p);
        const m = moduleKey ? (symbol(moduleKey) ?? plainAt(moduleKey[0], moduleKey[1])) : null;
        if (m !== null) controllers = `${controllers}${m}/`;
      }
      scopes.push([block, blockEnd, prefix, controllers]);
      return;
    }
    if (on !== null && on !== 'Net::HTTP' && VERBS.has(name) && s0 !== null && CONST_PATH.test(on) && CLIENTS.has(on.split('::').pop())) {
      const point = httpName(name, s0);
      if (point) c.ref('http-call', from, point, pos, { on });
      return;
    }
    if (on === 'Net::HTTP' && NET_CALLS.has(name) && parts[0]) {
      const [a, b] = parts[0];
      let url = null;
      if (b - a === 4 && isWord(toks[a], 'URI') && isPunct(toks[a + 1], '(')) url = plainAt(a + 2, a + 3);
      else if (b - a === 6 && isWord(toks[a], 'URI') && isWord(toks[a + 2], 'parse')) url = plainAt(a + 4, a + 5);
      const point = url === null ? null : httpName(NET_CALLS.get(name), url);
      if (point) c.ref('http-call', from, point, pos, { on });
      return;
    }
    if (s0 !== null && on === 'ENV' && name === 'fetch') c.ref('key-read', from, s0, pos, { on });
    else if (s0 !== null && lastSegment(on) === 'cache' && (name === 'read' || name === 'fetch' || name === 'exist?')) c.ref('key-read', from, s0, pos, { on });
    else if (s0 !== null && lastSegment(on) === 'cache' && (name === 'write' || name === 'delete')) c.ref('key-write', from, s0, pos, { on });
    else if (s0 !== null && on !== null && (name === 'instrument' || name === 'broadcast' || name === 'publish' || name === 'emit')) c.ref('event-emit', from, s0, pos, { on });
    else if (s0 !== null && on === null && name === 'stream_from') c.ref('event-on', from, s0, pos);
    else if (s0 !== null && on !== null && name === 'subscribe' && (block >= 0 || parts.length >= 2)) c.ref('event-on', from, s0, pos, { on });
    else if (name === 'use' && (on === null || lastSegment(on) === 'middleware') && parts[0]) {
      const [last] = constChain(parts[0][0], parts[0][1]);
      if (last >= 0) c.ref('middleware', from, toks[last].v, pos, { on: last > parts[0][0] ? clip(slice(parts[0][0], last - 1).replace(/\s+/g, ''), 80) : null });
    } else if (on === null && name === 'before_action') {
      for (const part of parts) if (symbol(part) !== null) c.ref('middleware', from, symbol(part), pos);
    }
  };

  // The refs: strings that are SQL, imports, mixins, calls, and the channel points.
  for (let i = 0; i < n; i++) {
    const t = toks[i];
    const from = owner[i];
    if (t.t === 'str') {
      c.sql(t.v, t.pos, t.end, from);
      continue;
    }
    if (t.t !== 'word' || skip[i] === 1 || isSymbolAt(i) || isKeyAt(i)) continue;
    const dotted = afterDot(i);
    const scoped = isPunct(toks[i - 1], '::');
    if (!dotted && !scoped && KEYWORDS.has(t.v)) continue;
    const bracket = isPunct(toks[i + 1], '(') && adjacent(t, toks[i + 1]);
    if (!dotted && !scoped && STORES.has(t.v) && isPunct(toks[i + 1], '[') && adjacent(t, toks[i + 1])) {
      storeKey(i, from);
      continue;
    }
    let given;
    if (bracket) given = { parts: splitArgs(toks, i + 2, closeOf(i + 1)), end: Math.min(closeOf(i + 1) + 1, n) };
    else if (scoped) continue;
    else if (dotted) given = commandArgs(i);
    else {
      const prev = toks[i - 1];
      const starts = t.nl || !prev || (prev.t === 'punct' && !isCloser(prev) && prev.v !== ':') || (prev.t === 'word' && STARTS_AFTER.has(prev.v));
      if (!starts || !/^[a-z_]/.test(t.v)) continue;
      given = commandArgs(i);
      if (given.parts.length === 0 && blockAt(given.end) < 0) continue;
    }
    const on = dotted || scoped ? receiverOf(text, toks, i, ['.', '&.', '::']) : null;
    if (on === null && IMPORT_WORDS.has(t.v)) {
      const first = given.parts[0];
      const second = given.parts[1];
      const one = (part) => (part && part[1] - part[0] === 1 && toks[part[0]].t === 'str' && !toks[part[0]].v.includes('#{') ? toks[part[0]].v : null);
      if (t.v === 'autoload') {
        if (first && first[1] - first[0] === 2 && isWord(toks[first[0] + 1]) && one(second) !== null) c.ref('import', from, toks[first[0] + 1].v, t.pos, { module: one(second) });
      } else if (one(first) !== null) {
        const target = one(first);
        c.ref('import', from, '*', t.pos, { module: t.v === 'require_relative' && !target.startsWith('.') ? `./${target}` : target });
      }
      continue;
    }
    if (on === null && MIXINS.has(t.v)) {
      for (const [a, b] of given.parts) {
        const [last] = constChain(a, b);
        if (last >= 0) c.ref('extends', from, toks[last].v, toks[last].pos, { on: last > a ? clip(slice(a, last - 1).replace(/\s+/g, ''), 80) : null });
      }
      continue;
    }
    if (on === null && BUILTINS.has(t.v)) continue;
    c.ref('call', from, t.v, t.pos, { on });
    channel(i, t.v, on, from, given.parts, given.end);
  }
}
