// A renamed or moved file keeps its history.
//
// Where did a file come from, when it appears in a change? Two ways to know:
//   1. The change says so: its rename records (extra "r" of the change record,
//      truth/change.mjs: [[from path, to path], …]). A change made here can carry them.
//   2. An imported Git history carries none. Then the rename is found the way Git finds it
//      when it is asked to follow a file ("git log --follow", and "git blame", which follows
//      renames by default): the file appears in this change (its first parent does not hold
//      it), and in the same change a file disappears whose content is the same, or similar
//      enough: at least 50% (Git's default threshold), counted as Git counts it (the bytes of
//      the lines, cut at 64 bytes, that both hold; a "\r" before a "\n" of a text does not
//      count; the score is what they share, against the larger of the two).
// The same rule serves the versions of a file and the last change of each line (blame.mjs).
//
// versionsOf (history.mjs) stays as it was: the versions under one name.
// versionsFollowing gives them across renames.
// The list of files that differ between two versions ("diff") pairs its deleted and added
// files the same way (filesBetween, at the end of this file).
//
// Nothing here changes anything.

import { grayOf } from '../truth/gray.mjs';
import { viewOf } from '../door/local-view.mjs';
import { show } from '../truth/gate.mjs';
import { registerOf } from '../truth/registry.mjs';
import { fileIn, isBinary } from './diff.mjs';
import { changedBetween } from './history.mjs';

export const RENAME_SCORE = 50; // percent

const MAX_SIMILAR_BYTES = 64 * 1024 * 1024; // a pair larger than this is not compared
const MAX_CANDIDATES = 1000; // the most files of one change a similar one is looked for among

const base = (p) => p.slice(p.lastIndexOf('/') + 1);

// The pieces of a content, as Git's rename detection counts them: Map piece -> bytes.
function piecesOf(bytes) {
  const text = !isBinary(bytes);
  const map = new Map();
  let chunk = [];
  const flush = () => {
    if (!chunk.length) return;
    const key = Buffer.from(chunk).toString('latin1');
    map.set(key, (map.get(key) || 0) + chunk.length);
    chunk = [];
  };
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (text && c === 13 && i + 1 < bytes.length && bytes[i + 1] === 10) continue;
    chunk.push(c);
    if (c === 10 || chunk.length >= 64) flush();
  }
  flush();
  return map;
}

// A content made ready to be scored many times: { size, pieces } (pieces made when first asked).
const scored = (bytes) => {
  let pieces = null;
  return { size: bytes.length, pieces: () => pieces || (pieces = piecesOf(bytes)) };
};

// How similar two contents are, in percent (0 to 100), as Git scores a rename.
export function similarity(a, b) {
  return similarityOf(scored(a), scored(b));
}

// The same score, of two contents made ready by scored() (their pieces are counted once).
function similarityOf(x, y) {
  if (!x.size || !y.size) return 0;
  const max = Math.max(x.size, y.size);
  const min = Math.min(x.size, y.size);
  // Git does not even look when the sizes alone rule the threshold out.
  if (min * (100 - RENAME_SCORE) < (max - min) * 100) return 0;
  const pa = x.pieces();
  const pb = y.pieces();
  let copied = 0;
  for (const [key, n] of pa) {
    const m = pb.get(key);
    if (m) copied += Math.min(n, m);
  }
  return Math.floor((copied * 100) / max);
}

const bytesOf = (store, hash) => {
  if (grayOf(store, hash)) return null;
  const s = show(store, hash);
  return s.state === 'ok' ? s.bytes : null;
};

// The path a file came from when it appears under `path` in this change, or null.
// Returns { path, how: 'record' | 'same' | 'similar', score } or null.
//   opts.similar  false: only a rename record or the very same content counts
export function renamedFrom(store, changeId, path, opts = {}) {
  const c = store.change(changeId);
  if (!c) return null;
  const parent = c.parents[0] || null;
  if (!parent) return null;
  const proot = store.rootOf(parent);
  // A file is followed only to a name the reader of this computer may read
  // (door/local-view.mjs): an older name that is not for them is no older name.
  const sees = viewOf(store).sees;
  for (const [from, to] of c.extra.r || []) if (to === path && sees(from) && fileIn(store, proot, from)) return { path: from, how: 'record', score: 100 };
  const e = c.entries.find((x) => x.path === path);
  if (!e || !e.hash || fileIn(store, proot, path)) return null;
  const gone = [];
  for (const d of c.entries) {
    if (d.hash || !sees(d.path)) continue;
    const was = fileIn(store, proot, d.path);
    if (was) gone.push({ path: d.path, hash: was.hash, mode: was.mode });
  }
  if (!gone.length) return null;
  const same = gone.filter((g) => g.hash === e.hash);
  if (same.length) {
    const pick = same.find((g) => base(g.path) === base(path)) || same[0];
    return { path: pick.path, how: 'same', score: 100 };
  }
  if (opts.similar === false || e.mode === 'link' || e.mode === 'gitlink') return null;
  const mine = bytesOf(store, e.hash);
  if (!mine || !mine.length || mine.length > MAX_SIMILAR_BYTES) return null;
  let best = null;
  for (const g of gone.slice(0, MAX_CANDIDATES)) {
    if (g.mode === 'link' || g.mode === 'gitlink') continue;
    const size = store.content.sizeOf(g.hash);
    if (!size || size > MAX_SIMILAR_BYTES) continue;
    if (Math.min(size, mine.length) * (100 - RENAME_SCORE) < Math.abs(size - mine.length) * 100) continue;
    const theirs = bytesOf(store, g.hash);
    if (!theirs) continue;
    const score = similarity(theirs, mine);
    if (score >= RENAME_SCORE && (!best || score > best.score || (score === best.score && base(g.path) === base(path) && base(best.path) !== base(path)))) best = { path: g.path, how: 'similar', score };
  }
  return best;
}

// Every version one file had, newest first, following it across renames, walking first
// parents from the change `head` (a change id).
// [{ change, path, colour, hash, person, time, why, renamedFrom?: { path, how, score } }]
// colour as in versionsOf: yellow (the live version), green (older), red (deleted), gray (hidden).
export function versionsFollowing(store, head, path, opts = {}) {
  viewOf(store).file(path);
  const register = registerOf(store);
  const out = [];
  let at = path;
  for (let cur = head; cur; ) {
    const c = store.change(cur);
    if (!c) break;
    const e = c.entries.find((x) => x.path === at);
    if (e) {
      const key = register.get(c.author);
      const reason = show(store, c.reason);
      const colour = !e.hash ? 'red' : grayOf(store, e.hash) ? 'gray' : out.length === 0 ? 'yellow' : 'green';
      const v = { change: c.id, path: at, colour, hash: e.hash || null, person: key ? key.person : null, time: c.time, why: reason.bytes ? reason.bytes.toString('utf8') : null };
      const from = e.hash ? renamedFrom(store, c.id, at, opts) : null;
      if (from) {
        v.renamedFrom = from;
        at = from.path;
      }
      out.push(v);
    }
    cur = c.parents[0] || null;
  }
  return out;
}

// ── Renames between two versions (the list of files that differ: "diff") ───
//
// Git pairs a deleted file with an added file when they are one file under a new name
// ("git diff", rename detection on by default). The same here, in two steps:
//   1. the very same content (the same hash): it costs nothing, nothing is read;
//   2. a similar content, at least RENAME_SCORE percent (similarity above), but only while the
//      files left over are not too many: deleted × added at most RENAME_LIMIT × RENAME_LIMIT
//      (Git's rename limit). Above it only step 1 is done, and the answer says so.
// The list handed in is already cut to what the reader may read (history.mjs changedBetween
// keeps only the paths the reader may see), so a pairing never names a path the reader may
// not read. A hidden content is never read: it can be paired by its hash only.
// Each file is paired at most once. The best score wins; a tie goes to the same base name,
// then to the order of the new path, then of the old path: the same answer every time.
// A link pairs only with a link and only by its hash; a submodule (gitlink) and an empty file
// are never paired (Git does not pair them either).
export const RENAME_LIMIT = 1000;

const byPath = (x, y) => (x < y ? -1 : x > y ? 1 : 0);

// The kind a file is paired as: 'file' (a file, executable or not), 'link', or null (never).
function pairKind(store, e) {
  if (e.mode === 'gitlink' || !e.hash) return null;
  if (store.content.sizeOf(e.hash) === 0) return null;
  return e.mode === 'link' ? 'link' : 'file';
}

// list: [{ path, before, after }] as history.mjs changedBetween gives it.
// Returns { pairs: Map(new path -> { from, score, exact }), similar: true | false (step 2 done) }.
export function pairRenames(store, list) {
  const gone = list.filter((d) => d.before && !d.after && pairKind(store, d.before)).sort((x, y) => byPath(x.path, y.path));
  const fresh = list.filter((d) => !d.before && d.after && pairKind(store, d.after)).sort((x, y) => byPath(x.path, y.path));
  const pairs = new Map();
  const used = new Set();
  if (!gone.length || !fresh.length) return { pairs, similar: true };

  // Step 1: the same content. Within one content the same base name goes first, then the
  // order of the paths. Each list keeps a cursor past the files already paired.
  const groups = new Map();
  const add = (key, d) => {
    if (!groups.has(key)) groups.set(key, Object.assign([], { at: 0 }));
    groups.get(key).push(d);
  };
  for (const d of gone) {
    const key = `${pairKind(store, d.before)} ${d.before.hash}`;
    add(key, d);
    add(`${key} ${base(d.path)}`, d);
  }
  const next = (group) => {
    while (group.at < group.length && used.has(group[group.at].path)) group.at += 1;
    return group[group.at] || null;
  };
  for (const sameBase of [true, false]) {
    for (const a of fresh) {
      if (pairs.has(a.path)) continue;
      const key = `${pairKind(store, a.after)} ${a.after.hash}`;
      const group = groups.get(sameBase ? `${key} ${base(a.path)}` : key);
      const d = group ? next(group) : null;
      if (!d) continue;
      used.add(d.path);
      pairs.set(a.path, { from: d.path, score: 100, exact: true });
    }
  }

  // Step 2: a similar content, among the files (not links) left over, when they are not too many.
  const leftGone = gone.filter((d) => !used.has(d.path) && d.before.mode !== 'link');
  const leftFresh = fresh.filter((a) => !pairs.has(a.path) && a.after.mode !== 'link');
  if (!leftGone.length || !leftFresh.length) return { pairs, similar: true };
  if (leftGone.length * leftFresh.length > RENAME_LIMIT * RENAME_LIMIT) return { pairs, similar: false };
  const sizes = new Map();
  const sizeOf = (hash) => {
    if (!sizes.has(hash)) sizes.set(hash, store.content.sizeOf(hash));
    return sizes.get(hash);
  };
  const ready = new Map();
  const readyOf = (hash) => {
    if (!ready.has(hash)) {
      const bytes = bytesOf(store, hash);
      ready.set(hash, bytes && bytes.length ? scored(bytes) : null);
    }
    return ready.get(hash);
  };
  const found = [];
  for (const a of leftFresh) {
    const sa = sizeOf(a.after.hash);
    if (!sa || sa > MAX_SIMILAR_BYTES) continue;
    for (const d of leftGone) {
      const sd = sizeOf(d.before.hash);
      if (!sd || sd > MAX_SIMILAR_BYTES) continue;
      if (Math.min(sa, sd) * (100 - RENAME_SCORE) < Math.abs(sa - sd) * 100) continue;
      const x = readyOf(d.before.hash);
      const y = x ? readyOf(a.after.hash) : null;
      if (!y) continue;
      const score = similarityOf(x, y);
      if (score >= RENAME_SCORE) found.push({ from: d.path, to: a.path, score, same: base(d.path) === base(a.path) });
    }
  }
  found.sort((x, y) => y.score - x.score || Number(y.same) - Number(x.same) || byPath(x.to, y.to) || byPath(x.from, y.from));
  for (const f of found) {
    if (used.has(f.from) || pairs.has(f.to)) continue;
    used.add(f.from);
    pairs.set(f.to, { from: f.from, score: f.score, exact: false });
  }
  return { pairs, similar: true };
}

// The files that differ between two versions (from, to: a line name or a change id), as the
// command "diff" lists them, with the renames paired (opts.renames false: not paired, Git's
// --no-renames). Returns { files: [{ path, what, before, after, from?, score? }] sorted by
// path, renames: 'on' | 'exact only' (the limit was hit) | 'off' }.
//   what: 'added' | 'deleted' | 'changed' | 'mode' | 'renamed' (from: the old path, score: percent)
export function filesBetween(store, from, to, opts = {}) {
  const list = changedBetween(store, from, to);
  const row = (d) => ({ path: d.path, what: !d.before ? 'added' : !d.after ? 'deleted' : d.before.hash === d.after.hash ? 'mode' : 'changed', before: d.before, after: d.after });
  if (opts.renames === false) return { files: list.map(row), renames: 'off' };
  const { pairs, similar } = pairRenames(store, list);
  const old = new Map();
  for (const [to, p] of pairs) old.set(p.from, to);
  const at = new Map(list.map((d) => [d.path, d]));
  const files = [];
  for (const d of list) {
    if (old.has(d.path)) continue;
    const p = pairs.get(d.path);
    files.push(p ? { path: d.path, what: 'renamed', from: p.from, score: p.score, before: at.get(p.from).before, after: d.after } : row(d));
  }
  return { files, renames: similar ? 'on' : 'exact only' };
}

// The old path of a file that is under `path` at `to` and not at `from` because it was renamed
// between them (the same pairing as filesBetween), or null. from, to: change ids (from may be null).
export function renameBetween(store, from, to, path) {
  // A path the reader may not read is refused before any other file is looked at.
  viewOf(store).file(path);
  if (!from || !to || fileIn(store, store.rootOf(from), path) || !fileIn(store, store.rootOf(to), path)) return null;
  const p = pairRenames(store, changedBetween(store, from, to)).pairs.get(path);
  return p ? p.from : null;
}
