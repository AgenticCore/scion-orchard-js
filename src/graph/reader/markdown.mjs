// The reader for Markdown. Built on ./tokens.mjs, the key list of
// ./json.mjs and the YAML reader (for the keys at the top of a note).
//
// WHAT IT FINDS
//   keys    the block between two "---" lines at the very top of the file (as in SKILL.md
//           and PLAYBOOK.md), read as YAML: handed back as the plain map `keys` AND
//           as pieces of the kind 'key' (qual "name", "metadata.version"), so that a link
//           can end at one.
//   pieces  headings -> 'heading': "# Title" to "###### Title", and a line underlined
//           with "===" or "---". The qual is the path of headings: "Guide/Install". The
//           parent is the nearest heading above with fewer marks. The span is the whole
//           section: from the heading to the next heading of the same or a higher rank.
//           The sig is the marks and the text ("## Install"). Headings are exported.
//   refs    all of the kind 'ref', standing in the heading they are written under ('' for
//           the file), with the target AS WRITTEN (a link to a note that is not there is
//           kept, never dropped: the notebook builds on this):
//           [text](target), ![alt](target)   -> name "target" (a title behind it is left out)
//           [label]: target                  -> name "target"
//           <https://…>                      -> name "https://…"
//           [[note]], [[note#Heading]]       -> name "note", "note#Heading"
//           [[note|other name]]              -> name "note", as "other name"
//           #tag, #area/topic                -> name "#tag" (with its mark, so that a tag
//                                               is never taken for a note)
//           `readText`, `User.login`, `readText(path, text)`, `src/graph/build.mjs`
//                                            -> name "readText", "User.login", "readText",
//                                               "src/graph/build.mjs": a code name or a
//                                               path in backticks, once per section
//
// WHAT IT DOES NOT FIND
//   - anything inside a code block between ``` or ~~~ lines (no heading, no link, no tag);
//   - a link that runs over more than one line; `[text][label]` (the line that defines
//     the label is read); a bare address without brackets;
//   - text in backticks that is not one name: a command with spaces, an option ("--help"),
//     a number;
//   - a heading underlined with "===" whose text runs over more than one line;
//   - what a link points to: resolving is the work of the links and of the notebook.
//
// A block of keys that is not closed by a second "---" line is not a block of keys. A
// block that cannot be read as YAML gives the keys up to the fault and one problem, and
// the rest of the note is read all the same.

import { collector, clip, work } from './tokens.mjs';
import { keyList } from './json.mjs';
import { parseYaml } from './yaml.mjs';

export const LANGUAGE = 'markdown';
export const EXTENSIONS = ['.md', '.markdown'];

const HEADING_NAME_MAX = 150;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const NOT_A_PARAGRAPH = /^(?: {4}|\t| {0,3}(?:>|[-*+][ \t]|\d+[.)][ \t]|\||<|#{1,6}(?:[ \t]|$)|`{3}|~{3}|(?:[-*_][ \t]*){3,}$))/;
const DEFINITION = /^ {0,3}\[([^\]^][^\]]*)\]:[ \t]*(\S+)/;
const AUTOLINK = /^<([a-z][a-z0-9+.-]*:\/\/[^\s<>]+)>/i;
const TAG = /^#([A-Za-z0-9_][A-Za-z0-9_/-]*)/;
const CODE_NAME = /^[A-Za-z_$@.][\w$@.-]*(?:(?:\/|\\|::|#)[\w$@.-]+)*$/;
const CALL_FORM = /^([^\s()]+)\(.*\)$/;

// The text of a heading without the "#" marks that close it ("## Title ##"): the marks at
// the end go, with the spaces and tabs before them, when at least one stands before them.
// (A plain loop: the pattern /[ \t]+#+$/ starts again at every space of a long run inside
// the heading, and took time that grew with the square of the run.)
function withoutClosingMarks(name) {
  let marks = name.length;
  while (marks > 0 && name[marks - 1] === '#') marks -= 1;
  if (marks === name.length || marks === 0) return name;
  let end = marks;
  while (end > 0 && (name[end - 1] === ' ' || name[end - 1] === '\t')) end -= 1;
  return end === marks ? name : name.slice(0, end);
}

// The name a text in backticks gives, or null when it is not one code name or path.
function codeName(span) {
  let s = span.trim();
  const call = CALL_FORM.exec(s);
  if (call) s = call[1];
  if (s.length < 2 || s.length > 200 || !CODE_NAME.test(s) || !/[A-Za-z]/.test(s)) return null;
  return s.replace(/[.]+$/, '') || null;
}

export function read(text, { path } = {}) {
  const source = typeof text === 'string' ? text : '';
  const c = collector(source, path);
  let keys = null;
  try {
    keys = readMarkdown(source, c);
  } catch (err) {
    c.problem(0, `the reader stopped: ${clip(String(err && err.message ? err.message : err), 120)}`);
  }
  return c.done(keys);
}

function readMarkdown(source, c) {
  const lines = [];
  for (let p = source.charCodeAt(0) === 0xfeff ? 1 : 0; ; ) {
    let e = source.indexOf('\n', p);
    if (e < 0) e = source.length;
    let raw = source.slice(p, e);
    if (raw.endsWith('\r')) raw = raw.slice(0, -1);
    lines.push({ start: p, raw });
    if (e >= source.length) break;
    p = e + 1;
  }

  // ── the keys at the top ──
  let keys = null;
  let bodyFrom = 0;
  if (lines[0].raw.trimEnd() === '---') {
    let close = -1;
    for (let k = 1; k < lines.length; k++) {
      const t = lines[k].raw.trimEnd();
      if (t === '---' || t === '...') {
        close = k;
        break;
      }
    }
    if (close > 0) {
      const list = keyList();
      const got = parseYaml(source, lines[1].start, lines[close].start, list);
      if (got.problem) c.problem(got.problem.pos, `the keys at the top: ${got.problem.what}`);
      list.emit(c, got.stop, Boolean(got.problem));
      if (got.value && typeof got.value === 'object' && !Array.isArray(got.value)) keys = got.value;
      bodyFrom = close + 1;
    }
  }

  // ── headings and refs ──
  const heads = []; // every heading in the order of the file
  const open = []; // the headings the current line stands in
  const found = []; // [heading or null, name, position, more]
  const named = new Set(); // code names already taken, per heading

  const ownerNow = () => (open.length > 0 ? open[open.length - 1] : null);
  const addRef = (name, pos, more) => {
    const target = String(name).trim();
    if (target !== '') found.push([ownerNow(), clip(target, 200), pos, more || null]);
  };
  const addCode = (span, pos) => {
    const name = codeName(span);
    if (name === null) return;
    const owner = ownerNow();
    const mark = `${owner ? owner.n : -1} ${name}`;
    if (named.has(mark)) return;
    named.add(mark);
    addRef(name, pos);
  };

  // The refs of one line (or of the text of a heading). `base` is the position of raw[0].
  const scan = (raw, base) => {
    const n = raw.length;
    const jumps = new Map(); // the start of a link target -> the index behind it
    // EVERY LOOP OF THIS SCAN TAKES TIME THAT GROWS WITH THE LINE, not with its square. Two
    // things are worked out once for the whole line instead of again at every bracket:
    // which "]" closes which "[" (closes), and where the next "]]" stands (wikiEnd). What
    // is left (a link target without its ")", a run of backticks that is never closed)
    // is counted as work of the reading (tokens.mjs: the bound on the work), so that a
    // line written to stall the reader is given up.
    let closes = null; // for the "[" at an index: the index of the "]" that closes it, or -1
    const closeOf = (at) => {
      if (!closes) {
        work(n);
        closes = new Int32Array(n).fill(-1);
        const opened = [];
        for (let k = 0; k < n; k++) {
          const d = raw[k];
          if (d === '\\') k += 1;
          else if (d === '[') opened.push(k);
          else if (d === ']' && opened.length > 0) closes[opened.pop()] = k;
        }
      }
      return closes[at];
    };
    let wikiEnd = -2; // the first "]]" at or behind the last place asked; -1: none follows; -2: not asked yet
    let i = 0;
    while (i < n) {
      work(1);
      if (jumps.has(i)) {
        i = jumps.get(i);
        continue;
      }
      const ch = raw[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '`') {
        let run = 1;
        while (raw[i + run] === '`') run += 1;
        let k = i + run;
        let closeAt = -1;
        while (k < n) {
          work(1);
          if (raw[k] !== '`') {
            k += 1;
            continue;
          }
          let len = 1;
          while (raw[k + len] === '`') len += 1;
          work(len);
          if (len === run) {
            closeAt = k;
            break;
          }
          k += len;
        }
        if (closeAt < 0) {
          i += run;
          continue;
        }
        addCode(raw.slice(i + run, closeAt), base + i);
        i = closeAt + run;
        continue;
      }
      if (ch === '[' && raw[i + 1] === '[') {
        if (wikiEnd === -2 || (wikiEnd >= 0 && wikiEnd < i + 2)) wikiEnd = raw.indexOf(']]', i + 2);
        const closeAt = wikiEnd;
        // A "[" inside is no wiki link: looked for first, so that the text between is cut
        // out only for a link that can be one.
        const openAt = closeAt >= 0 ? raw.indexOf('[', i + 2) : -1;
        const inner = closeAt >= 0 && !(openAt >= 0 && openAt < closeAt) ? raw.slice(i + 2, closeAt) : null;
        if (inner !== null && inner.trim() !== '') {
          const bar = inner.indexOf('|');
          const target = bar >= 0 ? inner.slice(0, bar) : inner;
          const other = bar >= 0 ? inner.slice(bar + 1).trim() : '';
          addRef(target, base + i, other !== '' ? { as: clip(other, 200) } : null);
          i = closeAt + 2;
          continue;
        }
        i += 2;
        continue;
      }
      if (ch === '[') {
        const closeAt = closeOf(i);
        if (closeAt > 0 && raw[closeAt + 1] === '(') {
          let j = closeAt + 2;
          while (raw[j] === ' ' || raw[j] === '\t') j += 1;
          work(j - closeAt);
          let target = '';
          if (raw[j] === '<') {
            const gt = raw.indexOf('>', j + 1);
            work(gt > 0 ? gt - j : n - j);
            if (gt > 0) {
              target = raw.slice(j + 1, gt);
              j = gt + 1;
            }
          } else {
            const from = j;
            let parens = 0;
            while (j < n) {
              work(1);
              const d = raw[j];
              if (d === '\\') {
                j += 2;
                continue;
              }
              if (d === ' ' || d === '\t') break;
              if (d === '(') parens += 1;
              else if (d === ')') {
                if (parens === 0) break;
                parens -= 1;
              }
              j += 1;
            }
            target = raw.slice(from, Math.min(j, n));
          }
          const end = raw.indexOf(')', Math.min(j, n));
          work(end >= 0 ? end - Math.min(j, n) : n - Math.min(j, n));
          if (end >= 0) {
            addRef(target, base + i);
            jumps.set(closeAt + 1, end + 1);
          }
        }
        i += 1;
        continue;
      }
      if (ch === '<') {
        const auto = AUTOLINK.exec(raw.slice(i, i + 2000));
        if (auto) {
          addRef(auto[1], base + i);
          i += auto[0].length;
          continue;
        }
        i += 1;
        continue;
      }
      if (ch === '#' && (i === 0 || /[\s(]/.test(raw[i - 1]))) {
        const tag = TAG.exec(raw.slice(i, i + 200));
        if (tag && /[^0-9]/.test(tag[1])) {
          addRef(`#${tag[1]}`, base + i);
          i += tag[0].length;
          continue;
        }
      }
      i += 1;
    }
  };

  const openHeading = (level, name, start) => {
    while (open.length > 0 && open[open.length - 1].level >= level) open.pop().end = start;
    const rec = { n: heads.length, level, name: clip(name, HEADING_NAME_MAX), start, end: -1, parent: ownerNow(), piece: null };
    heads.push(rec);
    open.push(rec);
  };

  let fence = null; // inside a code block: its mark and its length
  let paragraph = false; // the line before was a line of plain text
  for (let k = bodyFrom; k < lines.length; k++) {
    const { raw, start } = lines[k];
    if (fence) {
      const t = raw.trim();
      if (t.length >= fence.length && t === fence.mark.repeat(t.length)) fence = null;
      continue;
    }
    const fenced = FENCE.exec(raw);
    if (fenced && !(fenced[1][0] === '`' && fenced[2].includes('`'))) {
      fence = { mark: fenced[1][0], length: fenced[1].length };
      paragraph = false;
      continue;
    }
    const atx = ATX.exec(raw);
    if (atx) {
      let name = (atx[2] || '').trim();
      name = /^#+$/.test(name) ? '' : withoutClosingMarks(name).trim();
      paragraph = false;
      if (name === '') continue;
      openHeading(atx[1].length, name, start);
      scan(name, start + raw.indexOf(name));
      continue;
    }
    if (raw.trim() === '') {
      paragraph = false;
      continue;
    }
    const plainLine = !NOT_A_PARAGRAPH.test(raw);
    const under = plainLine && !paragraph && k + 1 < lines.length ? UNDERLINE.exec(lines[k + 1].raw) : null;
    if (under) {
      const name = raw.trim();
      openHeading(under[1][0] === '=' ? 1 : 2, name, start);
      scan(name, start + raw.indexOf(name));
      paragraph = false;
      k += 1;
      continue;
    }
    paragraph = plainLine;
    const def = DEFINITION.exec(raw);
    if (def) {
      addRef(def[2].replace(/^<|>$/g, ''), start);
      continue;
    }
    scan(raw, start);
  }

  for (const rec of heads) {
    const parentQual = rec.parent && rec.parent.piece ? rec.parent.piece.qual : '';
    rec.piece = c.piece({
      kind: 'heading',
      name: rec.name,
      qual: parentQual === '' ? rec.name : `${parentQual}/${rec.name}`,
      parent: parentQual === '' ? null : parentQual,
      start: rec.start,
      end: rec.end >= 0 ? rec.end : source.length,
      sig: `${'#'.repeat(rec.level)} ${rec.name}`,
      exported: true,
    });
  }
  for (const [owner, name, pos, more] of found) c.ref('ref', owner && owner.piece ? owner.piece.qual : '', name, pos, more || {});
  return keys;
}
