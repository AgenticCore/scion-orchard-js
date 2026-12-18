// The reader for HTML. Built on ./tokens.mjs and the JavaScript reader.
//
// It is our own small reader of tags, not a browser: start tags with their attributes,
// end tags, comments, and the raw text of <script>, <style>, <textarea> and <title>.
//
// WHAT IT FINDS
//   pieces  every element with an id -> 'element', name the id, qual "#id" (flat: an id
//           is one name in the whole page), parent the nearest element with an id around
//           it. The span runs from its start tag to its end tag (an element with no end
//           tag, such as <input>, is its start tag). The sig is "tag#id". Exported (a
//           script or a style sheet can reach it).
//           the pieces of every inline <script> (see below).
//   refs    <script src="app.js">             -> 'import', name "*", module "app.js"
//           <link rel="stylesheet" href="a.css"> -> 'import', name "*", module "a.css"
//           <link href="…"> of another kind (icon, manifest, preload) -> 'import', name ""
//           <form action="/login" method="post"> -> 'http-call', name "POST /login" (no
//                                                method written: GET)
//           <button formaction="/x" formmethod="post"> -> 'http-call' (no formmethod: the
//                                                method of the form around it)
//           onclick="login()" and every other on… attribute -> the refs the JavaScript
//                                                reader finds in that text: a 'call' with
//                                                the name "login", and channel points
//           Each of these stands in the element it is written on when that has an id,
//           else in the nearest element with an id around it, else in the file.
//   inline <script> … </script> (no src; no type, or a JavaScript type, or "module"):
//           the text is handed to the JavaScript reader, and its pieces, refs and
//           problems are taken over with their lines and offsets shifted to the page. A
//           name that is already taken in the page gets "#2".
//
// WHAT IT DOES NOT FIND
//   - an element with no id: it is not a piece (a form or a button with no id gives its
//     refs to the element around it or to the file: a position is not an identity);
//   - a form with no action (it posts to its own page, which is not written);
//   - an address that is not a path from the root or a full address ("save.php",
//     "{{ url }}"): not guessed (the rule of httpName);
//   - class names, <a href>, <img src>: not refs;
//   - the text of <style> (it is not handed to the CSS reader), of a <script> of another
//     type (JSON, a template), and of a <script> that has a src;
//   - an id put together by a template ("item-{{ id }}").

import { collector, httpName, clip, work, EVIDENCE_MAX } from './tokens.mjs';
import { read as readJavaScript } from './javascript.mjs';

export const LANGUAGE = 'html';
export const EXTENSIONS = ['.html', '.htm'];

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title']);
// An open element of this kind ends when the next one of the same kind starts.
const ENDS_ITSELF = new Set(['p', 'li', 'option', 'tr', 'td', 'th', 'dt', 'dd']);
const SCRIPT_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript', 'text/ecmascript', 'application/ecmascript']);
// A <link> of these kinds points to another page or host, not to a file this page loads.
const PAGE_LINKS = new Set(['canonical', 'alternate', 'next', 'prev', 'author', 'license', 'help', 'search', 'dns-prefetch', 'preconnect', 'me', 'pingback']);
const TAG_NAME = /[A-Za-z][^\s/>]*/y;
const SUBS_MAX = 2000;

const isSpace = (ch) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';

function decodeEntities(s) {
  if (!s.includes('&')) return s;
  return s.replace(/&(quot|apos|amp|lt|gt|#39|#34|#x27|#x22);/gi, (whole, name) => {
    const k = name.toLowerCase();
    if (k === 'quot' || k === '#34' || k === '#x22') return '"';
    if (k === 'apos' || k === '#39' || k === '#x27') return "'";
    if (k === 'amp') return '&';
    return k === 'lt' ? '<' : '>';
  });
}

export function read(text, { path } = {}) {
  const source = typeof text === 'string' ? text : '';
  const c = collector(source, path);
  const subs = []; // what the JavaScript reader found in a script or in an attribute
  try {
    readHtml(source, typeof path === 'string' ? path : '', c, subs);
  } catch (err) {
    c.problem(0, `the reader stopped: ${clip(String(err && err.message ? err.message : err), 120)}`);
  }
  const out = c.done();
  try {
    merge(out, subs, c);
  } catch (err) {
    out.problems.push({ line: 1, what: `the reader stopped: ${clip(String(err && err.message ? err.message : err), 120)}` });
  }
  return out;
}

function readHtml(text, path, c, subs) {
  const n = text.length;
  const elements = []; // every element with an id, in the order of the page
  // The open elements: { tag, rec, method, owner, form }. Each one carries the nearest
  // element with an id at or around it (owner) and the method of the nearest form at or
  // around it (form), and `opened` counts the open elements of each tag. So nothing here
  // walks down the stack: a page of elements that are never closed, or of end tags that
  // close nothing, took time that grew with the square of its size.
  const stack = [];
  const opened = new Map(); // tag -> how many elements of it are open
  const found = []; // [element record or null, kind, name, position, more]

  const ownerNow = () => (stack.length > 0 ? stack[stack.length - 1].owner : null);
  const formMethod = () => (stack.length > 0 ? stack[stack.length - 1].form : 'GET');
  const script = (code, at, owner, keepPieces) => {
    if (code.trim() === '' || subs.length >= SUBS_MAX) return;
    const got = readJavaScript(code, { path });
    subs.push({ got, lineShift: c.idx.lineOf(at) - 1, byteShift: c.idx.byteOf(at), owner, keepPieces });
  };
  const closeTop = (end) => {
    const top = stack.pop();
    opened.set(top.tag, opened.get(top.tag) - 1);
    if (top.rec) top.rec.end = end;
  };

  let i = 0;
  while (i < n) {
    work(1);
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    i = lt;
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      if (end < 0) {
        c.problem(i, 'a comment is not closed');
        break;
      }
      i = end + 3;
      continue;
    }
    const second = text[i + 1];
    if (second === '!' || second === '?') {
      const end = text.indexOf('>', i + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (second === '/') {
      TAG_NAME.lastIndex = i + 2;
      const m = TAG_NAME.exec(text);
      if (!m) {
        i += 2;
        continue;
      }
      const tag = m[0].toLowerCase();
      const gt = text.indexOf('>', i + 2);
      const end = gt < 0 ? n : gt + 1;
      // (Only when an element of this tag is open; every element the walk passes is closed
      // right after it.)
      let at = opened.get(tag) > 0 ? stack.length - 1 : -1;
      while (at >= 0 && stack[at].tag !== tag) at -= 1;
      if (at >= 0) {
        while (stack.length - 1 > at) closeTop(i);
        closeTop(end);
      }
      i = end;
      continue;
    }
    TAG_NAME.lastIndex = i + 1;
    const m = TAG_NAME.exec(text);
    if (!m) {
      i += 1;
      continue;
    }

    // ── a start tag: its attributes ──
    const tagStart = i;
    const tag = m[0].toLowerCase();
    const attrs = new Map(); // name -> { value, pos }
    let j = i + 1 + m[0].length;
    let closed = false;
    let selfClosed = false;
    while (j < n) {
      const ch = text[j];
      if (isSpace(ch)) {
        j += 1;
        continue;
      }
      if (ch === '>') {
        closed = true;
        j += 1;
        break;
      }
      if (ch === '/') {
        selfClosed = text[j + 1] === '>';
        j += 1;
        continue;
      }
      const nameStart = j;
      while (j < n && !isSpace(text[j]) && text[j] !== '=' && text[j] !== '>' && text[j] !== '/') j += 1;
      if (j === nameStart) {
        j += 1;
        continue;
      }
      const name = text.slice(nameStart, j).toLowerCase();
      let k = j;
      while (k < n && isSpace(text[k])) k += 1;
      let value = '';
      let pos = nameStart;
      if (text[k] === '=') {
        k += 1;
        while (k < n && isSpace(text[k])) k += 1;
        const q = text[k];
        if (q === '"' || q === "'") {
          const end = text.indexOf(q, k + 1);
          pos = k + 1;
          value = text.slice(k + 1, end < 0 ? n : end);
          k = end < 0 ? n : end + 1;
        } else {
          pos = k;
          while (k < n && !isSpace(text[k]) && text[k] !== '>') k += 1;
          value = text.slice(pos, k);
        }
        j = k;
      }
      if (!attrs.has(name)) attrs.set(name, { value, pos });
    }
    if (!closed) {
      c.problem(tagStart, `the tag <${clip(tag, 40)}> is not closed`);
      break;
    }
    const tagEnd = j;
    const valueOf = (name) => (attrs.has(name) ? decodeEntities(attrs.get(name).value).trim() : null);

    if (ENDS_ITSELF.has(tag) && stack.length > 0 && stack[stack.length - 1].tag === tag) closeTop(tagStart);

    // ── the piece ──
    const id = valueOf('id');
    let rec = null;
    if (id !== null && id !== '' && id.length <= 150 && !/[\s{}<>%$]/.test(id)) {
      rec = { id, tag, start: tagStart, end: -1, parent: ownerNow(), piece: null };
      elements.push(rec);
    }
    const owner = rec || ownerNow();

    // ── the refs of this tag ──
    if (tag === 'form') {
      const action = valueOf('action');
      const method = (valueOf('method') || 'get').toUpperCase();
      if (action !== null && action !== '' && method !== 'DIALOG') {
        const point = httpName(method, action);
        if (point) found.push([owner, 'http-call', point, attrs.get('action').pos, null]);
      }
    }
    const formAction = valueOf('formaction');
    if (formAction !== null && formAction !== '') {
      const point = httpName((valueOf('formmethod') || formMethod()).toUpperCase(), formAction);
      if (point) found.push([owner, 'http-call', point, attrs.get('formaction').pos, null]);
    }
    if (tag === 'link') {
      const href = valueOf('href');
      const rels = (valueOf('rel') || '').toLowerCase().split(/\s+/).filter((r) => r !== '');
      if (href !== null && href !== '' && !rels.some((r) => PAGE_LINKS.has(r))) found.push([null, 'import', rels.includes('stylesheet') ? '*' : '', tagStart, { module: href }]);
    }
    for (const [name, attr] of attrs) {
      if (name.length > 2 && name.startsWith('on') && attr.value.trim() !== '') script(decodeEntities(attr.value), attr.pos, owner, false);
    }

    // ── what the tag opens ──
    if (RAW_TEXT.has(tag) && !selfClosed) {
      const ender = new RegExp(`</${tag}(?![A-Za-z0-9-])`, 'gi');
      ender.lastIndex = tagEnd;
      const hit = ender.exec(text);
      const bodyEnd = hit ? hit.index : n;
      const gt = hit ? text.indexOf('>', bodyEnd) : -1;
      const end = hit ? (gt < 0 ? n : gt + 1) : n;
      if (!hit) c.problem(tagStart, `the element <${tag}> is not closed`);
      if (tag === 'script') {
        const src = valueOf('src');
        const type = (valueOf('type') || '').toLowerCase().split(';')[0].trim();
        if (src !== null && src !== '') found.push([null, 'import', '*', tagStart, { module: src }]);
        else if (SCRIPT_TYPES.has(type)) script(text.slice(tagEnd, bodyEnd), tagEnd, null, true);
      }
      if (rec) rec.end = end;
      i = end;
      continue;
    }
    if (VOID.has(tag) || selfClosed) {
      if (rec) rec.end = tagEnd;
    } else {
      const method = tag === 'form' ? (valueOf('method') || 'get').toUpperCase() : null;
      stack.push({ tag, rec, method, owner, form: tag === 'form' ? method : formMethod() });
      opened.set(tag, (opened.get(tag) || 0) + 1);
    }
    i = tagEnd;
  }
  while (stack.length > 0) closeTop(n);

  for (const rec of elements) {
    const parentQual = rec.parent && rec.parent.piece ? rec.parent.piece.qual : null;
    rec.piece = c.piece({ kind: 'element', name: rec.id, qual: `#${rec.id}`, parent: parentQual, start: rec.start, end: rec.end >= 0 ? rec.end : n, sig: `${rec.tag}#${rec.id}`, exported: true });
  }
  for (const [owner, kind, name, pos, more] of found) c.ref(kind, owner && owner.piece ? owner.piece.qual : '', name, pos, more || {});
  for (const sub of subs) sub.ownerQual = sub.owner && sub.owner.piece ? sub.owner.piece.qual : '';
}

// Takes what the JavaScript reader found into the reading of the page: lines and byte
// offsets shifted, the evidence taken from the line of the page, names made unique.
function merge(out, subs, c) {
  if (subs.length === 0) return;
  const taken = new Set(out.pieces.map((p) => p.qual));
  const file = out.pieces[0];
  const pieces = out.pieces.slice(1);
  for (const sub of subs) {
    const ownerQual = typeof sub.ownerQual === 'string' ? sub.ownerQual : '';
    const renamed = new Map();
    for (const p of sub.got.pieces) {
      if (p.kind === 'file') continue;
      if (!sub.keepPieces) {
        renamed.set(p.qual, ownerQual);
        continue;
      }
      let qual = p.qual;
      for (let k = 2; taken.has(qual); k++) qual = `${p.qual}#${k}`;
      taken.add(qual);
      renamed.set(p.qual, qual);
      const parent = p.parent === null ? null : renamed.has(p.parent) ? renamed.get(p.parent) : p.parent;
      pieces.push({ ...p, qual, parent, start: p.start + sub.byteShift, end: p.end + sub.byteShift, line: p.line + sub.lineShift, endLine: p.endLine + sub.lineShift });
    }
    for (const r of sub.got.refs) {
      const line = r.line + sub.lineShift;
      const from = r.from === '' ? ownerQual : renamed.has(r.from) ? renamed.get(r.from) : r.from;
      out.refs.push({ ...r, from, line, text: clip(c.idx.lineText(line).trim(), EVIDENCE_MAX) });
    }
    for (const p of sub.got.problems) out.problems.push({ line: p.line + sub.lineShift, what: p.what });
  }
  const order = new Map(pieces.map((p, k) => [p, k]));
  pieces.sort((a, b) => a.start - b.start || b.end - a.end || order.get(a) - order.get(b));
  const refOrder = new Map(out.refs.map((r, k) => [r, k]));
  out.refs.sort((a, b) => a.line - b.line || refOrder.get(a) - refOrder.get(b));
  out.pieces = [file, ...pieces];
}
