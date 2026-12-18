// The reader for CSS. Built on ./tokens.mjs: read its header first.
//
// WHAT IT FINDS
//   pieces  every selector of a rule -> 'selector'. A rule with a list ("h1, .title { … }")
//           gives one piece per selector, each spanning the whole rule. The qual is the
//           selector as written, with single spaces. A rule inside "@media (…)" (and
//           @supports, @layer, @container, @scope) has that line before it:
//           "@media (max-width: 600px)/.card"; a rule nested in a rule has the outer
//           selector before it and the outer selector as its parent: ".card/&:hover".
//           The sig is the selector. Selectors are exported (a page can use them).
//           custom properties ("--name: value") -> 'key', name "--name", qual
//           ":root/--name", parent the selector they are set in. "@property --name { … }"
//           gives the key "@property/--name".
//   refs    @import "a.css", @import url(a.css)  -> 'import', name "*", module "a.css"
//           var(--name)                          -> 'ref', name "--name", standing in the
//                                                   selector (or in the custom property)
//                                                   that uses it
//
// WHAT IT DOES NOT FIND
//   - the steps of @keyframes ("from", "50%") and the blocks of @font-face and @page are
//     not selectors: only the var(--name) inside them is read;
//   - plain properties (color, margin): not pieces;
//   - url(…) of an image or a font: not a ref;
//   - which element a selector matches: that is the work of the links.
//   - Sass and Less (".scss", ".less") are other languages: not read by this reader.

import { tokenize, matchBrackets, splitArgs, isWord, isPunct, clip, collector } from './tokens.mjs';

export const LANGUAGE = 'css';
export const EXTENSIONS = ['.css'];

const OPTIONS = { blockComments: [['/*', '*/']], quotes: ['"', "'"], wordChars: '-' };
const GROUPS = new Set(['media', 'supports', 'layer', 'container', 'scope', 'document', 'starting-style']);
const SELECTOR_MAX = 150;

// A text with every comment "/* … */" turned into one space. A "/*" that is never closed
// stays as it is, and so does everything after it. (A plain loop: the pattern
// /\/\*[\s\S]*?\*\//g looked for the end again from every "/*" of a text that closes none,
// and took time that grew with the square of the text.)
function withoutComments(s) {
  let open = s.indexOf('/*');
  if (open < 0) return s;
  let out = '';
  let from = 0;
  while (open >= 0) {
    const close = s.indexOf('*/', open + 2);
    if (close < 0) break;
    out += `${s.slice(from, open)} `;
    from = close + 2;
    open = s.indexOf('/*', from);
  }
  return out + s.slice(from);
}

export function read(text, { path } = {}) {
  const source = typeof text === 'string' ? text : '';
  const c = collector(source, path);
  try {
    const toks = tokenize(source, OPTIONS);
    for (const p of matchBrackets(toks)) c.problem(p.pos, p.what);
    readCss(source, toks, c);
  } catch (err) {
    c.problem(0, `the reader stopped: ${clip(String(err && err.message ? err.message : err), 120)}`);
  }
  return c.done();
}

function readCss(text, toks, c) {
  const n = toks.length;
  const closeOf = (k) => (toks[k].mate > k ? Math.min(toks[k].mate, n) : n);
  const endPos = (k) => (n === 0 ? 0 : toks[Math.min(Math.max(k, 0), n - 1)].end);
  // The text of toks[a .. b) with comments taken out and single spaces.
  const clean = (a, b) => {
    if (b <= a || a >= n) return '';
    return withoutComments(text.slice(toks[a].pos, toks[Math.min(b, n) - 1].end)).replace(/\s+/g, ' ').trim();
  };

  // Where the statement that starts at k ends: [index, ';' | '{' | 'end']. Round and
  // square brackets are stepped over; curly ones too when they are part of a value.
  const scan = (k, limit, bracesAreValue) => {
    let j = k;
    while (j < limit) {
      const t = toks[j];
      if (t.t === 'punct') {
        if (t.v === ';') return [j, ';'];
        if (t.v === '{') {
          if (!bracesAreValue) return [j, '{'];
          j = closeOf(j) + 1;
          continue;
        }
        if (t.v === '(' || t.v === '[') {
          j = closeOf(j) + 1;
          continue;
        }
      }
      j += 1;
    }
    return [limit, 'end'];
  };

  const varRefs = (a, b, owner) => {
    for (let i = a; i < b && i + 2 < n; i++) {
      if (isWord(toks[i], 'var') && isPunct(toks[i + 1], '(') && isWord(toks[i + 2]) && toks[i + 2].v.startsWith('--')) c.ref('ref', owner, toks[i + 2].v, toks[i].pos);
    }
  };

  const joined = (prefix, name) => (prefix === '' ? name : `${prefix}/${name}`);

  let block = null;

  // toks[k] is "@".
  const atRule = (k, limit, ctx) => {
    if (!isWord(toks[k + 1])) return k + 1;
    const name = toks[k + 1].v.toLowerCase();
    const [stop, how] = scan(k + 2, limit, false);
    if (name === 'import') {
      for (let i = k + 2; i < stop; i++) {
        const t = toks[i];
        if (t.t === 'str') {
          c.ref('import', '', '*', toks[k].pos, { module: t.v });
          break;
        }
        if (isWord(t, 'url') && isPunct(toks[i + 1], '(')) {
          const close = closeOf(i + 1);
          const inside = toks[i + 2] && toks[i + 2].t === 'str' ? toks[i + 2].v : clean(i + 2, close);
          if (inside !== '') c.ref('import', '', '*', toks[k].pos, { module: inside });
          break;
        }
      }
    }
    if (how !== '{') return how === ';' ? stop + 1 : stop;
    const close = closeOf(stop);
    const inner = Math.min(close, n);
    const prelude = clean(k + 2, stop);
    if (GROUPS.has(name)) {
      const label = clip(prelude === '' ? `@${name}` : `@${name} ${prelude}`, SELECTOR_MAX);
      block(stop + 1, inner, { ...ctx, prefix: joined(ctx.prefix, label) });
    } else if (name === 'property' && prelude.startsWith('--')) {
      const piece = c.piece({ kind: 'key', name: prelude, qual: `@property/${prelude}`, parent: null, start: toks[k].pos, end: endPos(close), sig: prelude, exported: true });
      varRefs(stop + 1, inner, piece.qual);
    } else block(stop + 1, inner, { ...ctx, pieces: false });
    return close + 1;
  };

  // toks[k .. open) is a list of selectors and toks[open] is "{".
  const rule = (k, open, ctx) => {
    const close = closeOf(open);
    const inner = Math.min(close, n);
    if (!ctx.pieces) {
      block(open + 1, inner, ctx);
      return close + 1;
    }
    let first = null;
    for (const [a, b] of splitArgs(toks, k, open)) {
      const selector = clip(clean(a, b), SELECTOR_MAX);
      if (selector === '') continue;
      const piece = c.piece({ kind: 'selector', name: selector, qual: joined(ctx.prefix, selector), parent: ctx.parent, start: toks[k].pos, end: endPos(close), sig: selector, exported: true });
      if (!first) first = piece;
    }
    block(open + 1, inner, first ? { prefix: first.qual, parent: first.qual, owner: first.qual, pieces: true } : ctx);
    return close + 1;
  };

  // The statements of toks[a .. b): the top of the file, or the inside of one block.
  block = (a, b, ctx) => {
    let k = a;
    while (k < b) {
      const t = toks[k];
      if (isPunct(t, ';') || isPunct(t, '}')) {
        k += 1;
        continue;
      }
      if (isPunct(t, '@')) {
        k = Math.max(atRule(k, b, ctx), k + 1);
        continue;
      }
      const custom = t.t === 'word' && t.v.length > 2 && t.v.startsWith('--') && isPunct(toks[k + 1], ':');
      const [stop, how] = scan(k, b, custom);
      if (how === '{') {
        k = Math.max(rule(k, stop, ctx), k + 1);
        continue;
      }
      let owner = ctx.owner;
      if (custom && ctx.pieces) {
        const end = how === ';' ? toks[stop].end : endPos(stop - 1);
        const piece = c.piece({ kind: 'key', name: t.v, qual: joined(ctx.prefix, t.v), parent: ctx.parent, start: t.pos, end, sig: t.v, exported: true });
        owner = piece.qual;
      }
      varRefs(k, stop, owner);
      k = Math.max(how === ';' ? stop + 1 : stop, k + 1);
    }
  };

  block(0, n, { prefix: '', parent: null, owner: '', pieces: true });
}
