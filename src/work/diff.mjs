// The changed lines between two versions of a file: our own line diff.
//
// The measure is Git: for a repository brought in by the Git door, the changed lines are the
// ones "git diff" reports with its default settings. So this file does what Git's own line
// diff (xdiff) does, step by step, written new:
//   1. A file is a list of lines; each line keeps its ending ("\n"), so a last line without
//      one is another line than the same words with one ("\ No newline at end of file").
//   2. The lines both versions share at the start and at the end are set aside.
//   3. A line that the other version does not hold at all is changed for certain and is
//      left out of the search; a line that the other version holds very often is left out
//      too when it stands between such lines (as Git does, to keep the search small).
//   4. Myers' difference search, from both ends at once, with Git's limits on the cost: a
//      very large difference is split at a good place instead of the smallest one.
//   5. Each block of changed lines is slid up and down where the lines allow it, and put
//      where Git puts it: next to a block of the other version when it can, else where the
//      indentation reads best (Git's "indent heuristic", on by default since Git 2.14).
//   6. The blocks are shown as hunks with three lines of context, in the unified form, with
//      the line Git shows after "@@" (the nearest line above that starts with a letter, "_"
//      or "$").
// A file with a zero byte in its first 8000 bytes is binary: "Binary files … differ".
// Hidden content is shown as the placeholder of the gate (truth/gate.mjs), never its bytes.
//
// Nothing here changes anything.

import { fail } from '../base/errors.mjs';
import { viewOf } from '../door/local-view.mjs';
import { show } from '../truth/gate.mjs';

const BINARY_WINDOW = 8000;
export const CONTEXT = 3;

export const isBinary = (bytes) => bytes.subarray(0, Math.min(bytes.length, BINARY_WINDOW)).includes(0);

// The lines of a content, each with its "\n", as latin1 text (so that every byte is kept).
export function recordsOf(bytes) {
  const s = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('latin1');
  const out = [];
  let at = 0;
  while (at < s.length) {
    const nl = s.indexOf('\n', at);
    if (nl < 0) {
      out.push(s.slice(at));
      break;
    }
    out.push(s.slice(at, nl + 1));
    at = nl + 1;
  }
  return out;
}

// ── The search (Git's xdiff, written new) ────────────────────────────────────

const MAX_EQLIMIT = 1024;
const SIMSCAN_WINDOW = 100;
const KPDIS_RUN = 4;
const MAX_COST_MIN = 256;
const SNAKE_CNT = 20;
const HEUR_MIN_COST = 256;
const K_HEUR = 4;
const LINE_MAX = 0x3fffffff;

function bogosqrt(n) {
  let i = 1;
  for (let m = n; m > 0; m >>= 2) i <<= 1;
  return i;
}

// Is a line that the other version holds many times to be left out of the search?
function cleanMmatch(dis, i, s0, e0) {
  let s = s0;
  let e = e0;
  if (i - s > SIMSCAN_WINDOW) s = i - SIMSCAN_WINDOW;
  if (e - i > SIMSCAN_WINDOW) e = i + SIMSCAN_WINDOW;
  let rdis0 = 0;
  let rpdis0 = 1;
  for (let r = 1; i - r >= s; r++) {
    if (!dis[i - r]) rdis0++;
    else if (dis[i - r] === 2) rpdis0++;
    else break;
  }
  if (rdis0 === 0) return false;
  let rdis1 = 0;
  let rpdis1 = 1;
  for (let r = 1; i + r <= e; r++) {
    if (!dis[i + r]) rdis1++;
    else if (dis[i + r] === 2) rpdis1++;
    else break;
  }
  if (rdis1 === 0) return false;
  rdis1 += rdis0;
  rpdis1 += rpdis0;
  return rpdis1 * KPDIS_RUN < rpdis1 + rdis1;
}

// Finds where a path of the difference crosses the middle (xdl_split).
function split(ha1, off1, lim1, ha2, off2, lim2, kvdf, kvdb, k0, needMin, env) {
  const dmin = off1 - lim2;
  const dmax = lim1 - off2;
  const fmid = off1 - off2;
  const bmid = lim1 - lim2;
  const odd = ((fmid - bmid) & 1) !== 0;
  let fmin = fmid;
  let fmax = fmid;
  let bmin = bmid;
  let bmax = bmid;
  kvdf[k0 + fmid] = off1;
  kvdb[k0 + bmid] = lim1;
  for (let ec = 1; ; ec++) {
    let gotSnake = false;
    if (fmin > dmin) kvdf[k0 + --fmin - 1] = -1;
    else ++fmin;
    if (fmax < dmax) kvdf[k0 + ++fmax + 1] = -1;
    else --fmax;
    for (let d = fmax; d >= fmin; d -= 2) {
      let i1 = kvdf[k0 + d - 1] >= kvdf[k0 + d + 1] ? kvdf[k0 + d - 1] + 1 : kvdf[k0 + d + 1];
      const prev1 = i1;
      let i2 = i1 - d;
      while (i1 < lim1 && i2 < lim2 && ha1[i1] === ha2[i2]) {
        i1++;
        i2++;
      }
      if (i1 - prev1 > env.snakeCnt) gotSnake = true;
      kvdf[k0 + d] = i1;
      if (odd && bmin <= d && d <= bmax && kvdb[k0 + d] <= i1) return { i1, i2, minLo: true, minHi: true };
    }
    if (bmin > dmin) kvdb[k0 + --bmin - 1] = LINE_MAX;
    else ++bmin;
    if (bmax < dmax) kvdb[k0 + ++bmax + 1] = LINE_MAX;
    else --bmax;
    for (let d = bmax; d >= bmin; d -= 2) {
      let i1 = kvdb[k0 + d - 1] < kvdb[k0 + d + 1] ? kvdb[k0 + d - 1] : kvdb[k0 + d + 1] - 1;
      const prev1 = i1;
      let i2 = i1 - d;
      while (i1 > off1 && i2 > off2 && ha1[i1 - 1] === ha2[i2 - 1]) {
        i1--;
        i2--;
      }
      if (prev1 - i1 > env.snakeCnt) gotSnake = true;
      kvdb[k0 + d] = i1;
      if (!odd && fmin <= d && d <= fmax && i1 <= kvdf[k0 + d]) return { i1, i2, minLo: true, minHi: true };
    }
    if (needMin) continue;
    if (gotSnake && ec > env.heurMin) {
      let best = 0;
      let found = null;
      for (let d = fmax; d >= fmin; d -= 2) {
        const dd = d > fmid ? d - fmid : fmid - d;
        const i1 = kvdf[k0 + d];
        const i2 = i1 - d;
        const v = i1 - off1 + (i2 - off2) - dd;
        if (v > K_HEUR * ec && v > best && off1 + env.snakeCnt <= i1 && i1 < lim1 && off2 + env.snakeCnt <= i2 && i2 < lim2) {
          for (let k = 1; ha1[i1 - k] === ha2[i2 - k]; k++) {
            if (k === env.snakeCnt) {
              best = v;
              found = { i1, i2 };
              break;
            }
          }
        }
      }
      if (best > 0) return { i1: found.i1, i2: found.i2, minLo: true, minHi: false };
      best = 0;
      for (let d = bmax; d >= bmin; d -= 2) {
        const dd = d > bmid ? d - bmid : bmid - d;
        const i1 = kvdb[k0 + d];
        const i2 = i1 - d;
        const v = lim1 - i1 + (lim2 - i2) - dd;
        if (v > K_HEUR * ec && v > best && off1 < i1 && i1 <= lim1 - env.snakeCnt && off2 < i2 && i2 <= lim2 - env.snakeCnt) {
          for (let k = 0; ha1[i1 + k] === ha2[i2 + k]; k++) {
            if (k === env.snakeCnt - 1) {
              best = v;
              found = { i1, i2 };
              break;
            }
          }
        }
      }
      if (best > 0) return { i1: found.i1, i2: found.i2, minLo: false, minHi: true };
    }
    if (ec >= env.mxcost) {
      let fbest = -1;
      let fbest1 = -1;
      for (let d = fmax; d >= fmin; d -= 2) {
        let i1 = Math.min(kvdf[k0 + d], lim1);
        let i2 = i1 - d;
        if (lim2 < i2) {
          i1 = lim2 + d;
          i2 = lim2;
        }
        if (fbest < i1 + i2) {
          fbest = i1 + i2;
          fbest1 = i1;
        }
      }
      let bbest = LINE_MAX;
      let bbest1 = LINE_MAX;
      for (let d = bmax; d >= bmin; d -= 2) {
        let i1 = Math.max(off1, kvdb[k0 + d]);
        let i2 = i1 - d;
        if (i2 < off2) {
          i1 = off2 + d;
          i2 = off2;
        }
        if (i1 + i2 < bbest) {
          bbest = i1 + i2;
          bbest1 = i1;
        }
      }
      if (lim1 + lim2 - bbest < fbest - (off1 + off2)) return { i1: fbest1, i2: fbest - fbest1, minLo: true, minHi: false };
      return { i1: bbest1, i2: bbest - bbest1, minLo: false, minHi: true };
    }
  }
}

// Marks the changed lines of the two reduced lists (xdl_recs_cmp), without recursion.
function compare(d1, d2, env) {
  const n1 = d1.ha.length;
  const n2 = d2.ha.length;
  const size = n1 + n2 + 3;
  const kvdf = new Int32Array(size);
  const kvdb = new Int32Array(size);
  const k0 = n2 + 1;
  const stack = [[0, n1, 0, n2, false]];
  while (stack.length) {
    let [off1, lim1, off2, lim2, needMin] = stack.pop();
    while (off1 < lim1 && off2 < lim2 && d1.ha[off1] === d2.ha[off2]) {
      off1++;
      off2++;
    }
    while (off1 < lim1 && off2 < lim2 && d1.ha[lim1 - 1] === d2.ha[lim2 - 1]) {
      lim1--;
      lim2--;
    }
    if (off1 === lim1) {
      for (let i = off2; i < lim2; i++) d2.rchg[d2.rindex[i] + 1] = 1;
    } else if (off2 === lim2) {
      for (let i = off1; i < lim1; i++) d1.rchg[d1.rindex[i] + 1] = 1;
    } else {
      const s = split(d1.ha, off1, lim1, d2.ha, off2, lim2, kvdf, kvdb, k0, needMin, env);
      stack.push([s.i1, lim1, s.i2, lim2, s.minHi]);
      stack.push([off1, s.i1, off2, s.i2, s.minLo]);
    }
  }
}

// ── Where a block of changed lines is put (xdl_change_compact) ───────────────

const MAX_INDENT = 200;
const MAX_BLANKS = 20;
const START_OF_FILE_PENALTY = 1;
const END_OF_FILE_PENALTY = 21;
const TOTAL_BLANK_WEIGHT = -30;
const POST_BLANK_WEIGHT = 6;
const RELATIVE_INDENT_PENALTY = -4;
const RELATIVE_INDENT_WITH_BLANK_PENALTY = 10;
const RELATIVE_OUTDENT_PENALTY = 24;
const RELATIVE_OUTDENT_WITH_BLANK_PENALTY = 17;
const RELATIVE_DEDENT_PENALTY = 23;
const RELATIVE_DEDENT_WITH_BLANK_PENALTY = 17;
const INDENT_WEIGHT = 60;
const INDENT_HEURISTIC_MAX_SLIDING = 100;

const isSpace = (code) => code === 32 || (code >= 9 && code <= 13);

// The indentation of a line (a tab counts to the next multiple of 8), or -1 for a line of
// white space only.
function indentOf(line) {
  let ret = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (!isSpace(c)) return ret;
    if (c === 32) ret += 1;
    else if (c === 9) ret += 8 - (ret % 8);
    if (ret >= MAX_INDENT) return MAX_INDENT;
  }
  return -1;
}

function measureSplit(f, at) {
  const m = { endOfFile: false, indent: -1, preBlank: 0, preIndent: -1, postBlank: 0, postIndent: -1 };
  if (at >= f.n) m.endOfFile = true;
  else m.indent = indentOf(f.lines[at]);
  for (let i = at - 1; i >= 0; i--) {
    m.preIndent = indentOf(f.lines[i]);
    if (m.preIndent !== -1) break;
    m.preBlank += 1;
    if (m.preBlank === MAX_BLANKS) {
      m.preIndent = 0;
      break;
    }
  }
  for (let i = at + 1; i < f.n; i++) {
    m.postIndent = indentOf(f.lines[i]);
    if (m.postIndent !== -1) break;
    m.postBlank += 1;
    if (m.postBlank === MAX_BLANKS) {
      m.postIndent = 0;
      break;
    }
  }
  return m;
}

function scoreAddSplit(m, s) {
  if (m.preIndent === -1 && m.preBlank === 0) s.penalty += START_OF_FILE_PENALTY;
  if (m.endOfFile) s.penalty += END_OF_FILE_PENALTY;
  const postBlank = m.indent === -1 ? 1 + m.postBlank : 0;
  const totalBlank = m.preBlank + postBlank;
  s.penalty += TOTAL_BLANK_WEIGHT * totalBlank;
  s.penalty += POST_BLANK_WEIGHT * postBlank;
  const indent = m.indent !== -1 ? m.indent : m.postIndent;
  const anyBlanks = totalBlank !== 0;
  s.effectiveIndent += indent;
  if (indent === -1 || m.preIndent === -1) return;
  if (indent > m.preIndent) s.penalty += anyBlanks ? RELATIVE_INDENT_WITH_BLANK_PENALTY : RELATIVE_INDENT_PENALTY;
  else if (indent === m.preIndent) return;
  else if (m.postIndent !== -1 && m.postIndent > indent) s.penalty += anyBlanks ? RELATIVE_OUTDENT_WITH_BLANK_PENALTY : RELATIVE_OUTDENT_PENALTY;
  else s.penalty += anyBlanks ? RELATIVE_DEDENT_WITH_BLANK_PENALTY : RELATIVE_DEDENT_PENALTY;
}

const scoreCmp = (a, b) => INDENT_WEIGHT * (Math.sign(a.effectiveIndent - b.effectiveIndent)) + (a.penalty - b.penalty);

// A file for the sliding: { ha, lines, n, rchg } with rchg[i + 1] for line i (and a zero
// before the first and after the last line).
const changed = (f, i) => f.rchg[i + 1] === 1;
const mark = (f, i, v) => {
  f.rchg[i + 1] = v;
};

function groupInit(f) {
  const g = { start: 0, end: 0 };
  while (changed(f, g.end)) g.end++;
  return g;
}
function groupNext(f, g) {
  if (g.end === f.n) return false;
  g.start = g.end + 1;
  g.end = g.start;
  while (changed(f, g.end)) g.end++;
  return true;
}
function groupPrevious(f, g) {
  if (g.start === 0) return false;
  g.end = g.start - 1;
  g.start = g.end;
  while (changed(f, g.start - 1)) g.start--;
  return true;
}
function slideDown(f, g) {
  if (g.end < f.n && f.ha[g.start] === f.ha[g.end]) {
    mark(f, g.start, 0);
    g.start++;
    mark(f, g.end, 1);
    g.end++;
    while (changed(f, g.end)) g.end++;
    return true;
  }
  return false;
}
function slideUp(f, g) {
  if (g.start > 0 && f.ha[g.start - 1] === f.ha[g.end - 1]) {
    g.start--;
    mark(f, g.start, 1);
    g.end--;
    mark(f, g.end, 0);
    while (changed(f, g.start - 1)) g.start--;
    return true;
  }
  return false;
}

function compact(f, o) {
  const g = groupInit(f);
  const go = groupInit(o);
  for (;;) {
    if (g.end !== g.start) {
      let groupsize;
      let earliestEnd;
      let endMatchingOther;
      do {
        groupsize = g.end - g.start;
        endMatchingOther = -1;
        while (slideUp(f, g)) groupPrevious(o, go);
        earliestEnd = g.end;
        if (go.end > go.start) endMatchingOther = g.end;
        for (;;) {
          if (!slideDown(f, g)) break;
          groupNext(o, go);
          if (go.end > go.start) endMatchingOther = g.end;
        }
      } while (groupsize !== g.end - g.start);
      if (g.end === earliestEnd) {
        // it could not be moved
      } else if (endMatchingOther !== -1) {
        while (go.end === go.start) {
          slideUp(f, g);
          groupPrevious(o, go);
        }
      } else {
        let shift = earliestEnd;
        if (g.end - groupsize - 1 > shift) shift = g.end - groupsize - 1;
        if (g.end - INDENT_HEURISTIC_MAX_SLIDING > shift) shift = g.end - INDENT_HEURISTIC_MAX_SLIDING;
        let bestShift = -1;
        let best = null;
        for (; shift <= g.end; shift++) {
          const score = { effectiveIndent: 0, penalty: 0 };
          scoreAddSplit(measureSplit(f, shift), score);
          scoreAddSplit(measureSplit(f, shift - groupsize), score);
          if (bestShift === -1 || scoreCmp(score, best) <= 0) {
            best = score;
            bestShift = shift;
          }
        }
        while (g.end > bestShift) {
          slideUp(f, g);
          groupPrevious(o, go);
        }
      }
    }
    if (!groupNext(f, g)) break;
    groupNext(o, go);
  }
}

// The changed blocks between two lists of lines: [{ aStart, aEnd, bStart, bEnd }] (from 0,
// ends not included), in order.
export function diffRecords(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) fail('USAGE', 'diffRecords takes two lists of lines');
  const classes = new Map();
  const classOf = (line) => {
    let id = classes.get(line);
    if (id === undefined) {
      id = classes.size;
      classes.set(line, id);
    }
    return id;
  };
  const ha1 = Int32Array.from(a, classOf);
  const ha2 = Int32Array.from(b, classOf);
  const n1 = a.length;
  const n2 = b.length;
  const count1 = new Int32Array(classes.size);
  const count2 = new Int32Array(classes.size);
  for (const x of ha1) count1[x]++;
  for (const x of ha2) count2[x]++;
  const f1 = { ha: ha1, lines: a, n: n1, rchg: new Uint8Array(n1 + 2) };
  const f2 = { ha: ha2, lines: b, n: n2, rchg: new Uint8Array(n2 + 2) };

  // The lines both share at the start and at the end.
  const lim = Math.min(n1, n2);
  let dstart = 0;
  while (dstart < lim && ha1[dstart] === ha2[dstart]) dstart++;
  let tail = 0;
  while (tail < lim - dstart && ha1[n1 - 1 - tail] === ha2[n2 - 1 - tail]) tail++;
  const dend1 = n1 - tail - 1;
  const dend2 = n2 - tail - 1;

  // What is left out of the search.
  const reduce = (f, dend, counts, total) => {
    const dis = new Uint8Array(f.n + 1);
    const mlim = Math.min(bogosqrt(total), MAX_EQLIMIT);
    for (let i = dstart; i <= dend; i++) {
      const nm = counts[f.ha[i]];
      dis[i] = nm === 0 ? 0 : nm >= mlim ? 2 : 1;
    }
    const rindex = [];
    const ha = [];
    for (let i = dstart; i <= dend; i++) {
      if (dis[i] === 1 || (dis[i] === 2 && !cleanMmatch(dis, i, dstart, dend))) {
        rindex.push(i);
        ha.push(f.ha[i]);
      } else mark(f, i, 1);
    }
    return { ha: Int32Array.from(ha), rindex, rchg: f.rchg };
  };
  const d1 = reduce(f1, dend1, count2, n1);
  const d2 = reduce(f2, dend2, count1, n2);
  const ndiags = d1.ha.length + d2.ha.length + 3;
  const env = { mxcost: Math.max(bogosqrt(ndiags), MAX_COST_MIN), snakeCnt: SNAKE_CNT, heurMin: HEUR_MIN_COST };
  compare(d1, d2, env);
  compact(f1, f2);
  compact(f2, f1);

  const hunks = [];
  let i = 0;
  let j = 0;
  while (i < n1 || j < n2) {
    if (!changed(f1, i) && !changed(f2, j)) {
      i++;
      j++;
      continue;
    }
    const h = { aStart: i, aEnd: i, bStart: j, bEnd: j };
    while (i < n1 && changed(f1, i)) i++;
    while (j < n2 && changed(f2, j)) j++;
    h.aEnd = i;
    h.bEnd = j;
    hunks.push(h);
  }
  return hunks;
}

// ── The unified form ─────────────────────────────────────────────────────────

const FUNC_MAX = 80;

// The line Git shows after "@@": one that starts with a letter, "_" or "$", without the
// white space at its end, at most 80 bytes.
function funcLine(line) {
  if (!line || !/^[A-Za-z_$]/.test(line)) return null;
  return line.slice(0, FUNC_MAX).replace(/[\t\n\v\f\r ]+$/, '');
}

const utf8 = (latin) => Buffer.from(latin, 'latin1').toString('utf8');
const bare = (line) => (line.endsWith('\n') ? line.slice(0, -1) : line);

// The hunks of two lists of lines, as Git groups them (changes less than 2 x context lines
// apart are one hunk). Each: { oldStart, oldCount, newStart, newCount, func, lines: [{ kind:
// ' ' | '-' | '+', old, new, text, end }] }; end: false for a last line without "\n".
export function hunksOf(a, b, blocks, context = CONTEXT) {
  const out = [];
  let funcPrev = -1;
  let func = '';
  for (let k = 0; k < blocks.length; ) {
    let last = k;
    while (last + 1 < blocks.length && blocks[last + 1].aStart - blocks[last].aEnd <= 2 * context) last++;
    const first = blocks[k];
    const end = blocks[last];
    const s1 = Math.max(first.aStart - context, 0);
    const s2 = Math.max(first.bStart - context, 0);
    const lctx = Math.min(context, a.length - end.aEnd, b.length - end.bEnd);
    const e1 = end.aEnd + lctx;
    const e2 = end.bEnd + lctx;
    for (let l = s1 - 1; l !== funcPrev && l >= 0 && l < a.length; l--) {
      const fl = funcLine(a[l]);
      if (fl !== null) {
        func = fl;
        break;
      }
    }
    funcPrev = s1 - 1;
    const lines = [];
    let i = s1;
    let j = s2;
    const keep = (kind, text, oldNo, newNo) => lines.push({ kind, old: oldNo, new: newNo, text: utf8(bare(text)), end: text.endsWith('\n') });
    for (let n = k; n <= last; n++) {
      const blk = blocks[n];
      while (i < blk.aStart) {
        keep(' ', a[i], i + 1, j + 1);
        i++;
        j++;
      }
      for (; i < blk.aEnd; i++) keep('-', a[i], i + 1, null);
      for (; j < blk.bEnd; j++) keep('+', b[j], null, j + 1);
    }
    while (i < e1) {
      keep(' ', a[i], i + 1, j + 1);
      i++;
      j++;
    }
    const c1 = e1 - s1;
    const c2 = e2 - s2;
    out.push({ oldStart: c1 ? s1 + 1 : s1, oldCount: c1, newStart: c2 ? s2 + 1 : s2, newCount: c2, func: utf8(func), lines });
    k = last + 1;
  }
  return out;
}

export function hunkHeader(h) {
  const side = (start, n) => `${start}${n === 1 ? '' : `,${n}`}`;
  return `@@ -${side(h.oldStart, h.oldCount)} +${side(h.newStart, h.newCount)} @@${h.func ? ` ${h.func}` : ''}`;
}

export function hunkText(h) {
  const rows = [hunkHeader(h)];
  for (const l of h.lines) {
    rows.push(`${l.kind}${l.text}`);
    if (!l.end) rows.push('\\ No newline at end of file');
  }
  return rows;
}

// ── One file between two versions ────────────────────────────────────────────

const GIT_MODES = Object.freeze({ file: '100644', exec: '100755', link: '120000', gitlink: '160000' });

export function fileIn(store, root, path) {
  if (!root) return null;
  const e = store.trees.get(root, path);
  return e && e.mode !== 'dir' ? e : null;
}

// The bytes of a version as a person may see them: the content, or the placeholder of the
// gate when it was hidden. NOT_LOCAL when the store does not hold it (and could not get it).
export function shownBytes(store, hash, what) {
  const s = show(store, hash);
  if (s.state === 'missing') fail('NOT_LOCAL', `the content of ${what} is not in this store`);
  return { bytes: s.bytes, hidden: s.state !== 'ok' };
}

// The changed lines of one file between two versions.
//   from, to   change ids (from may be null: before the first change); the caller resolves
//              what a person typed (truth/named.mjs resolveAny)
//   path       the path of the file at "to"; opts.fromPath: its path at "from" (a renamed file)
//   opts.context  lines of context (default 3)
// Returns { path, fromPath, from, to, what: 'same' | 'added' | 'deleted' | 'changed' | 'mode' | 'renamed',
//           before: { mode, hash } | null, after, binary, hidden: [sides], added, removed,
//           hunks, text: [lines of the unified form] }
export function fileDiff(store, from, to, path, opts = {}) {
  const fromPath = opts.fromPath || path;
  // The lines of a file are shown only to a reader who may read it, under both of its names.
  viewOf(store).file(path);
  if (fromPath !== path) viewOf(store).file(fromPath);
  const context =Number.isSafeInteger(opts.context) && opts.context >= 0 ? opts.context : CONTEXT;
  const before = from ? fileIn(store, store.rootOf(from), fromPath) : null;
  const after = to ? fileIn(store, store.rootOf(to), path) : null;
  if (!before && !after) fail('UNKNOWN', `neither version holds the file "${String(path).slice(0, 200)}"`);
  const out = { path, fromPath, from, to, what: 'changed', before, after, binary: false, hidden: [], added: 0, removed: 0, hunks: [], text: [] };
  if (before && after && before.hash === after.hash && before.mode === after.mode && fromPath === path) {
    out.what = 'same';
    return out;
  }
  const head = [`diff --git a/${fromPath} b/${path}`];
  if (!before) head.push(`new file mode ${GIT_MODES[after.mode]}`);
  else if (!after) head.push(`deleted file mode ${GIT_MODES[before.mode]}`);
  else {
    if (before.mode !== after.mode) head.push(`old mode ${GIT_MODES[before.mode]}`, `new mode ${GIT_MODES[after.mode]}`);
    if (fromPath !== path) head.push(`rename from ${fromPath}`, `rename to ${path}`);
  }
  out.what = !before ? 'added' : !after ? 'deleted' : before.hash !== after.hash ? 'changed' : before.mode !== after.mode ? 'mode' : 'renamed';
  if (before && after && before.hash === after.hash) {
    out.text = head;
    return out;
  }
  const empty = Buffer.alloc(0);
  const old = before ? shownBytes(store, before.hash, `"${fromPath}" at ${from}`) : { bytes: empty, hidden: false };
  const now = after ? shownBytes(store, after.hash, `"${path}" at ${to}`) : { bytes: empty, hidden: false };
  if (old.hidden) out.hidden.push('before');
  if (now.hidden) out.hidden.push('after');
  const aName = before ? `a/${fromPath}` : '/dev/null';
  const bName = after ? `b/${path}` : '/dev/null';
  if (isBinary(old.bytes) || isBinary(now.bytes)) {
    out.binary = true;
    out.text = [...head, `Binary files ${aName} and ${bName} differ`];
    return out;
  }
  const a = recordsOf(old.bytes);
  const b = recordsOf(now.bytes);
  const blocks = diffRecords(a, b);
  for (const blk of blocks) {
    out.removed += blk.aEnd - blk.aStart;
    out.added += blk.bEnd - blk.bStart;
  }
  out.hunks = hunksOf(a, b, blocks, context);
  out.text = [...head, `--- ${aName}`, `+++ ${bName}`, ...out.hunks.flatMap(hunkText)];
  return out;
}
