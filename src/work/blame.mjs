// The last change of each line of a file ("blame", also across renames).
//
// For each line of a file at a version: the change that last changed it, who made it (the
// key id and its person word) and why (the first line of its reason, read through the gate:
// a hidden reason shows the placeholder).
//
// As Git does it ("git blame", which follows a whole-file rename by default):
//   - start at the version asked for, with every line still to be told;
//   - walk first parents. A change that does not touch the file passes every line on to its
//     parent. A change that does: its version and its parent's are compared line by line
//     (the same line diff as "file diff", diff.mjs); the lines the change made are its own,
//     the others pass on, at the place they have in the parent's version;
//   - a change in which the file appears: when its parent held it under another name (a
//     rename record, or Git's rename detection: follow.mjs), the lines pass on to that name;
//     else every line still to be told is this change's;
//   - the first change (no parent) owns every line that is left.
// For an imported change the old Git author and date are shown too, "as written, imported,
// not proved" (history.mjs gitAuthorOf).
//
// Nothing here changes anything.

import { fail } from '../base/errors.mjs';
import { show } from '../truth/gate.mjs';
import { registerOf } from '../truth/registry.mjs';
import { diffRecords, fileIn, isBinary, recordsOf, shownBytes } from './diff.mjs';
import { viewOf } from '../door/local-view.mjs';
import { renamedFrom } from './follow.mjs';
import { gitAuthorOf } from './history.mjs';

const firstLine = (text) => {
  if (typeof text !== 'string') return null;
  const line = text.split('\n').find((l) => l.trim() !== '');
  return line === undefined ? '' : line.trim();
};

// head: a change id. Returns { at, path, binary, hidden, lines: [{ line, text, change, path,
// author, person, time, why, imported }], changes: number of different changes }.
export function blame(store, head, path, opts = {}) {
  const register = registerOf(store);
  // Judged before anything about the file is said, also that it is not there.
  viewOf(store).file(path);
  const root = store.rootOf(head);
  const f = fileIn(store, root, path);
  if (!f) fail('UNKNOWN', `there is no file "${String(path).slice(0, 200)}" at ${head}`);
  const top = shownBytes(store, f.hash, `"${path}" at ${head}`);
  const out = { at: head, path, binary: false, hidden: top.hidden, lines: [], changes: 0 };
  if (isBinary(top.bytes)) {
    out.binary = true;
    return out;
  }
  const finalLines = recordsOf(top.bytes);
  const owner = new Array(finalLines.length).fill(null);
  const pathAt = new Array(finalLines.length).fill(path);
  // [index in the version looked at, index in the version asked for], in order.
  let pending = finalLines.map((_, i) => [i, i]);
  let cur = head;
  let curPath = path;
  let curHash = f.hash;
  let curLines = finalLines;
  const give = (changeId, list) => {
    for (const [, fi] of list) {
      owner[fi] = changeId;
      pathAt[fi] = curPath;
    }
  };
  const limit = Number.isSafeInteger(opts.limit) ? opts.limit : 1000000;
  for (let steps = 0; pending.length && cur; steps++) {
    if (steps > limit) fail('TOO_BIG', `the history of "${path}" is longer than ${limit} changes`);
    const c = store.change(cur);
    if (!c) fail('DAMAGED', `the change ${cur} is named by the history and is not in the store`);
    const parent = c.parents[0] || null;
    const e = c.entries.find((x) => x.path === curPath);
    if (!e) {
      if (!parent) {
        give(c.id, pending);
        pending = [];
        break;
      }
      cur = parent;
      continue;
    }
    const proot = parent ? store.rootOf(parent) : null;
    let ppath = curPath;
    let pf = fileIn(store, proot, curPath);
    if (!pf && parent) {
      const from = renamedFrom(store, c.id, curPath, opts);
      if (from) {
        ppath = from.path;
        pf = fileIn(store, proot, ppath);
      }
    }
    if (!pf) {
      give(c.id, pending);
      pending = [];
      break;
    }
    if (pf.hash === curHash) {
      cur = parent;
      curPath = ppath;
      continue;
    }
    const older = shownBytes(store, pf.hash, `"${ppath}" at ${parent}`);
    const olderLines = isBinary(older.bytes) ? [] : recordsOf(older.bytes);
    const blocks = diffRecords(olderLines, curLines);
    const next = [];
    const mine = [];
    let h = 0;
    let shift = 0;
    for (const pair of pending) {
      const [ci] = pair;
      while (h < blocks.length && blocks[h].bEnd <= ci) {
        shift = blocks[h].aEnd - blocks[h].bEnd;
        h++;
      }
      if (h < blocks.length && blocks[h].bStart <= ci) mine.push(pair);
      else next.push([ci + shift, pair[1]]);
    }
    give(c.id, mine);
    pending = next;
    cur = parent;
    curPath = ppath;
    curHash = pf.hash;
    curLines = olderLines;
  }
  if (pending.length) give(cur, pending);

  const info = new Map();
  const about = (changeId) => {
    let v = info.get(changeId);
    if (v) return v;
    const c = changeId ? store.change(changeId) : null;
    const key = c ? register.get(c.author) : null;
    const reason = c ? show(store, c.reason) : null;
    v = {
      change: changeId,
      author: c ? c.author : null,
      person: key ? key.person : null,
      time: c ? c.time : null,
      why: reason && reason.bytes ? firstLine(reason.bytes.toString('utf8')) : null,
      imported: c ? gitAuthorOf(store, changeId) : null,
    };
    info.set(changeId, v);
    return v;
  };
  out.lines = finalLines.map((text, i) => {
    const v = about(owner[i]);
    return { line: i + 1, text: Buffer.from(text.endsWith('\n') ? text.slice(0, -1) : text, 'latin1').toString('utf8'), change: v.change, path: pathAt[i], author: v.author, person: v.person, time: v.time, why: v.why, imported: v.imported };
  });
  out.changes = info.size;
  return out;
}
