// The three-way line merge: when two people changed the same file, merge their two versions
// by lines against the base, or say exactly where they collide (as line numbers, never as
// conflict markers written into the bytes).
//
// A file is a list of tokens: each line's words, and each line's ending ("\n" or "\r\n"), are
// separate tokens. So a changed ending and changed words on the same line collide on that line
// only, and a missing final newline is kept exactly as one side made it.
// Only text is merged: a zero byte in the first 8 KiB makes a side binary.

import { fail } from '../base/errors.mjs';

export const MERGE_LIMITS = Object.freeze({ maxBytes: 1 << 20, maxLines: 20000 });
const BINARY_WINDOW = 8192;
// Above this many steps in one part, the difference search stops looking for the smallest
// answer and takes a good split instead (the result is still right, only maybe less small).
const COST_CAP = 2048;
// A changed block of lines is looked at token by token only up to this many tokens.
const REFINE_MAX = 4000;

// ---------------------------------------------------------------- tokens

// The tokens of a file: line words and line endings, alternating, as latin1 text so every byte is kept.
export function lineTokens(bytes) {
  const s = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('latin1');
  const out = [];
  let at = 0;
  while (at < s.length) {
    const nl = s.indexOf('\n', at);
    if (nl < 0) {
      out.push(s.slice(at));
      break;
    }
    const cr = nl > at && s.charCodeAt(nl - 1) === 13;
    out.push(s.slice(at, cr ? nl - 1 : nl), cr ? '\r\n' : '\n');
    at = nl + 1;
  }
  return out;
}

// ---------------------------------------------------------------- difference (Myers, linear space)

// Finds a point that a smallest edit path from (0,0) to (N,M) passes through, by searching
// from both ends at once. Gives null when no split is found.
function bisect(A, ax, N, B, by, M) {
  const maxD = Math.ceil((N + M) / 2);
  // The loop exits early at d = COST_CAP, so the arrays only need to be wide enough
  // to hold k-offsets in the range [-COST_CAP, COST_CAP]. Capping the allocation here
  // avoids allocating large buffers (up to 400 KB each) for files that differ heavily.
  const off = Math.min(maxD, COST_CAP) + 1;
  const len = 2 * off + 1;
  const v1 = new Int32Array(len).fill(-1);
  const v2 = new Int32Array(len).fill(-1);
  v1[off + 1] = 0;
  v2[off + 1] = 0;
  const delta = N - M;
  const front = (delta & 1) !== 0;
  let k1start = 0;
  let k1end = 0;
  let k2start = 0;
  let k2end = 0;
  for (let d = 0; d < maxD; d++) {
    let bestX = -1;
    let bestY = -1;
    for (let k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
      const i = off + k1;
      let x1 = k1 === -d || (k1 !== d && v1[i - 1] < v1[i + 1]) ? v1[i + 1] : v1[i - 1] + 1;
      let y1 = x1 - k1;
      while (x1 < N && y1 < M && A[ax + x1] === B[by + y1]) {
        x1++;
        y1++;
      }
      v1[i] = x1;
      if (x1 > N) k1end += 2;
      else if (y1 > M) k1start += 2;
      else {
        if (x1 + y1 > bestX + bestY) {
          bestX = x1;
          bestY = y1;
        }
        if (front) {
          const j = off + delta - k1;
          if (j >= 0 && j < len && v2[j] !== -1 && x1 >= N - v2[j]) return [x1, y1];
        }
      }
    }
    for (let k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
      const i = off + k2;
      let x2 = k2 === -d || (k2 !== d && v2[i - 1] < v2[i + 1]) ? v2[i + 1] : v2[i - 1] + 1;
      let y2 = x2 - k2;
      while (x2 < N && y2 < M && A[ax + N - 1 - x2] === B[by + M - 1 - y2]) {
        x2++;
        y2++;
      }
      v2[i] = x2;
      if (x2 > N) k2end += 2;
      else if (y2 > M) k2start += 2;
      else if (!front) {
        const j = off + delta - k2;
        if (j >= 0 && j < len && v1[j] !== -1) {
          const x1 = v1[j];
          if (x1 >= N - x2) return [x1, x1 - (delta - k2)];
        }
      }
    }
    if (d >= COST_CAP && bestX >= 0) return [bestX, bestY];
  }
  return null;
}

// Marks the changed items of two lists of numbers, then gives the changed regions.
function diffIds(A, B) {
  const ca = new Uint8Array(A.length);
  const cb = new Uint8Array(B.length);
  const stack = [[0, A.length, 0, B.length]];
  while (stack.length) {
    let [x0, x1, y0, y1] = stack.pop();
    while (x0 < x1 && y0 < y1 && A[x0] === B[y0]) {
      x0++;
      y0++;
    }
    while (x1 > x0 && y1 > y0 && A[x1 - 1] === B[y1 - 1]) {
      x1--;
      y1--;
    }
    if (x0 === x1 || y0 === y1) {
      ca.fill(1, x0, x1);
      cb.fill(1, y0, y1);
      continue;
    }
    const n = x1 - x0;
    const m = y1 - y0;
    const split = bisect(A, x0, n, B, y0, m);
    if (!split || (split[0] === 0 && split[1] === 0) || (split[0] === n && split[1] === m)) {
      ca.fill(1, x0, x1);
      cb.fill(1, y0, y1);
      continue;
    }
    stack.push([x0 + split[0], x1, y0 + split[1], y1], [x0, x0 + split[0], y0, y0 + split[1]]);
  }
  const hunks = [];
  let i = 0;
  let j = 0;
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && !ca[i] && !cb[j]) {
      i++;
      j++;
      continue;
    }
    const h = { aStart: i, aEnd: i, bStart: j, bEnd: j };
    while (i < A.length && ca[i]) i++;
    while (j < B.length && cb[j]) j++;
    h.aEnd = i;
    h.bEnd = j;
    hunks.push(h);
  }
  return hunks;
}

function intern(lists) {
  const ids = new Map();
  return lists.map((list) => {
    const out = new Int32Array(list.length);
    for (let i = 0; i < list.length; i++) {
      let id = ids.get(list[i]);
      if (id === undefined) {
        id = ids.size;
        ids.set(list[i], id);
      }
      out[i] = id;
    }
    return out;
  });
}

// The changed regions between two token lists, as { aStart, aEnd, bStart, bEnd } (ends excluded),
// in order and apart from each other. A smallest list of changes (Myers' difference algorithm),
// except for very large differences, where a good split is taken to keep the time bounded.
export function diffLines(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) fail('USAGE', 'diffLines takes two lists of tokens.');
  const [A, B] = intern([a, b]);
  return diffIds(A, B);
}

// ---------------------------------------------------------------- merge

const contentIds = (T) => T.filter((_, i) => i % 2 === 0);

// The changes from base tokens to side tokens. Lines are matched by their words first, so a
// change of endings alone never moves the matching; changed blocks are then looked at token by token.
function sideDiff(Bt, St) {
  const lineHunks = diffIds(contentIds(Bt), contentIds(St));
  const raw = [];
  const endingOf = (T, line) => (2 * line + 1 < T.length ? T[2 * line + 1] : -1);
  const matchedEndings = (fromA, toA, fromB) => {
    for (let i = fromA, j = fromB; i < toA; i++, j++) {
      if (endingOf(Bt, i) !== endingOf(St, j)) raw.push({ aStart: 2 * i + 1, aEnd: Math.min(2 * i + 2, Bt.length), bStart: 2 * j + 1, bEnd: Math.min(2 * j + 2, St.length) });
    }
  };
  let la = 0;
  let lb = 0;
  for (const h of lineHunks) {
    matchedEndings(la, h.aStart, lb);
    const a0 = 2 * h.aStart;
    const a1 = Math.min(2 * h.aEnd, Bt.length);
    const b0 = 2 * h.bStart;
    const b1 = Math.min(2 * h.bEnd, St.length);
    if (a1 > a0 && b1 > b0 && a1 - a0 + b1 - b0 <= REFINE_MAX) {
      for (const s of diffIds(Bt.subarray(a0, a1), St.subarray(b0, b1))) raw.push({ aStart: a0 + s.aStart, aEnd: a0 + s.aEnd, bStart: b0 + s.bStart, bEnd: b0 + s.bEnd });
    } else {
      raw.push({ aStart: a0, aEnd: a1, bStart: b0, bEnd: b1 });
    }
    la = h.aEnd;
    lb = h.bEnd;
  }
  matchedEndings(la, Math.ceil(Bt.length / 2), lb);
  // Changes that touch on the same side are one change.
  const hunks = [];
  for (const h of raw) {
    const last = hunks[hunks.length - 1];
    if (last && last.aEnd === h.aStart && last.bEnd === h.bStart) {
      last.aEnd = h.aEnd;
      last.bEnd = h.bEnd;
    } else hunks.push({ ...h });
  }
  slideToLineStarts(hunks, Bt, St);
  return hunks;
}

// A pure insert or delete that starts inside a line (between its words and its ending) is moved
// by one token to a line start when the tokens allow it: the same change, a clearer place.
function slideToLineStarts(hunks, A, B) {
  for (let k = 0; k < hunks.length; k++) {
    const h = hunks[k];
    if (h.aStart % 2 === 0) continue;
    const prev = hunks[k - 1];
    const next = hunks[k + 1];
    const ins = h.aStart === h.aEnd;
    const del = h.bStart === h.bEnd;
    if (!ins && !del) continue;
    const [X, s, e] = ins ? [B, h.bStart, h.bEnd] : [A, h.aStart, h.aEnd];
    const otherLen = ins ? A.length : B.length;
    const otherAt = ins ? h.aStart : h.bStart;
    const roomDown = e < X.length && otherAt < otherLen && (!next || (next.aStart > h.aEnd + 1 && next.bStart > h.bEnd + 1));
    if (roomDown && X[s] === X[e]) {
      h.aStart++;
      h.aEnd++;
      h.bStart++;
      h.bEnd++;
      continue;
    }
    const roomUp = s > 0 && otherAt > 0 && (!prev || (prev.aEnd < h.aStart - 1 && prev.bEnd < h.bStart - 1));
    if (roomUp && X[s - 1] === X[e - 1]) {
      h.aStart--;
      h.aEnd--;
      h.bStart--;
      h.bEnd--;
    }
  }
}

const endingOnly = (h) => h.aEnd - h.aStart === 1 && h.aStart % 2 === 1 && h.bEnd - h.bStart === 1;

// Whether a change of ours and a change of theirs collide: they overlap, or they touch
// (one ends where the other begins), inserts at the same place included. One exception: touching
// at a line start is not a collision when one of the two only changed the ending of the line
// before it, so a change of endings never spreads to the next line.
function collide(x, y) {
  if (x.aStart < y.aEnd && y.aStart < x.aEnd) return true;
  let p = -1;
  if (x.aEnd === y.aStart) p = x.aEnd;
  else if (y.aEnd === x.aStart) p = y.aEnd;
  if (p < 0) return false;
  if (p % 2 === 1) return true;
  return !(endingOnly(x) || endingOnly(y));
}

// Token range -> line numbers: { start, count }, start from 1. Count 0 is the place before line start.
function lines(s, e) {
  if (s === e) return { start: Math.floor(s / 2) + 1, count: s % 2 };
  const start = Math.floor(s / 2) + 1;
  return { start, count: Math.floor((e - 1) / 2) + 1 - start + 1 };
}

const sameIds = (X, xs, xe, Y, ys, ye) => {
  if (xe - xs !== ye - ys) return false;
  for (let i = 0; i < xe - xs; i++) if (X[xs + i] !== Y[ys + i]) return false;
  return true;
};

function asBytes(v, what) {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v.buffer, v.byteOffset, v.length);
  return fail('USAGE', `merge3 needs ${what} as bytes.`);
}

const isBinary = (b) => b.subarray(0, BINARY_WINDOW).includes(0);
const lineCount = (tokens) => Math.ceil(tokens.length / 2);

// Merges ours and theirs against base (null when both sides added the file).
// Gives { clean: true, bytes } or { clean: false, kind, conflicts }, where kind is 'lines',
// 'binary', 'too-large' or 'add-add', and each conflict is { base, ours, theirs } line ranges.
export function merge3(base, ours, theirs, limits = {}) {
  const o = asBytes(ours, 'ours');
  const t = asBytes(theirs, 'theirs');
  const b = base === null || base === undefined ? null : asBytes(base, 'the base');
  if (o.equals(t)) return { clean: true, bytes: Buffer.from(o) };
  if (b && b.equals(o)) return { clean: true, bytes: Buffer.from(t) };
  if (b && b.equals(t)) return { clean: true, bytes: Buffer.from(o) };
  const sides = b ? [b, o, t] : [o, t];
  if (sides.some(isBinary)) return { clean: false, kind: 'binary', conflicts: [] };
  const maxBytes = limits.maxBytes ?? MERGE_LIMITS.maxBytes;
  const maxLines = limits.maxLines ?? MERGE_LIMITS.maxLines;
  if (sides.some((s) => s.length > maxBytes)) return { clean: false, kind: 'too-large', conflicts: [] };
  const bt = b ? lineTokens(b) : [];
  const ot = lineTokens(o);
  const tt = lineTokens(t);
  if ([bt, ot, tt].some((x) => lineCount(x) > maxLines)) return { clean: false, kind: 'too-large', conflicts: [] };
  if (!b) return { clean: false, kind: 'add-add', conflicts: [{ base: { start: 1, count: 0 }, ours: lines(0, ot.length), theirs: lines(0, tt.length) }] };

  const [Bi, Oi, Ti] = intern([bt, ot, tt]);
  const all = [
    ...sideDiff(Bi, Oi).map((h) => ({ ...h, side: 0 })),
    ...sideDiff(Bi, Ti).map((h) => ({ ...h, side: 1 })),
  ].sort((x, y) => x.aStart - y.aStart || x.aEnd - y.aEnd || x.side - y.side);

  const clusters = [];
  for (const h of all) {
    const cur = clusters[clusters.length - 1];
    if (cur && cur.members.some((m) => m.side !== h.side && collide(m, h))) {
      cur.members.push(h);
      cur.lo = Math.min(cur.lo, h.aStart);
      cur.hi = Math.max(cur.hi, h.aEnd);
    } else clusters.push({ lo: h.aStart, hi: h.aEnd, members: [h] });
  }

  const sideTokens = [ot, tt];
  const delta = [0, 0];
  const out = [];
  const conflicts = [];
  let at = 0;
  for (const c of clusters) {
    const range = [0, 1].map((s) => {
      const start = c.lo + delta[s];
      for (const m of c.members) if (m.side === s) delta[s] += m.bEnd - m.bStart - (m.aEnd - m.aStart);
      return [start, c.hi + delta[s]];
    });
    const sidesIn = new Set(c.members.map((m) => m.side));
    let take = -1;
    if (sidesIn.size === 1) take = c.members[0].side;
    else if (sameIds(Oi, range[0][0], range[0][1], Ti, range[1][0], range[1][1])) take = 0;
    if (take < 0) {
      conflicts.push({ base: lines(c.lo, c.hi), ours: lines(range[0][0], range[0][1]), theirs: lines(range[1][0], range[1][1]) });
      continue;
    }
    if (conflicts.length) continue;
    for (let i = at; i < c.lo; i++) out.push(bt[i]);
    for (let i = range[take][0]; i < range[take][1]; i++) out.push(sideTokens[take][i]);
    at = c.hi;
  }
  if (conflicts.length) return { clean: false, kind: 'lines', conflicts };
  for (let i = at; i < bt.length; i++) out.push(bt[i]);
  return { clean: true, bytes: Buffer.from(out.join(''), 'latin1') };
}
