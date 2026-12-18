// The cold tier: old versions of files on a second, cheaper place, still
// readable, more slowly.
//
// What can be built today, and is built here: the list of what may go cold and what stays
// hot ("cold list" of the first engine). A content may go cold when no line has it in its
// files now, no change that waits for votes and no stored conflict names it, it is not
// hidden, and on every line that had it, it left the files long enough ago: at least
// `afterChanges` changes of that line, and (when given) `afterDays` days.
// What stays hot, always: the files at the head of every line, the reasons of changes and
// their Git heads (every export to Git reads them), and anything a waiting change needs.
//
// What cannot be built without changing the storage layer, and is not built (nothing is
// pretended): the move itself. The file-store contract (storage/contract.mjs) has no notion
// of a second place: an object is in the file store or it is not. Missing, exactly:
//   - in the file-store contract: tierOf(id) -> 'hot' | 'cold', and moveCold(ids) -> the ids
//     moved: each object written to the cold place, made durable, read back and checked
//     against its id, and only then wiped from the hot packs, as one step that a kill can
//     interrupt anywhere (the next writer finishes or undoes it); get(id), has(id),
//     state(id), sizeOf(id) and verify() that also answer from the cold place; remove(id)
//     and removeAll() that wipe a cold copy too (a hide must reach the cold place);
//   - where the cold place is: a backend option of the pack store, written in store.json, and
//     the owner's rule for what is old (rule book settings such as "storage.cold_after");
//   - the act: a signed request of an admin (a request kind such as "cold-move") at the door,
//     with a row in the admin log, because moving bytes away is never automatic.
// The list below is what such a move would be given.

import { fail } from '../base/errors.mjs';
import { grayOf } from '../truth/gray.mjs';
import { proposalOf } from '../truth/proposals.mjs';
import { listRefs } from '../truth/refs.mjs';

const DAY = 86400000;

export const COLD_MISSING = Object.freeze([
  'file-store contract: tierOf(id) -> "hot" | "cold"',
  'file-store contract: moveCold(ids): write to the cold place, make durable, read back and check, then wipe the hot copy, as one step that survives a kill',
  'file-store contract: get, has, state, sizeOf, verify answer from the cold place too; remove and removeAll wipe the cold copy too',
  'store.json / storage/open.mjs: the folder of the cold place, as a backend option of the pack store',
  'rule book: the owner\'s rule for what is old (for example "storage.cold_after")',
  'door: a signed request of an admin to move bytes to the cold place, with its row in the admin log',
]);

// The first-parent history of a line, oldest first (change records).
function historyOf(store, head) {
  const out = [];
  for (let cur = head; cur; ) {
    const c = store.change(cur);
    if (!c) break;
    out.push(c);
    cur = c.parents[0] || null;
  }
  return out.reverse();
}

// opts: { afterChanges (default 20), afterDays (default none), now, limit: how many of the
//   contents that may go cold are listed (default 1000; the counts are always whole) }
// Returns { rule, lines, cold: [{ content, bytes, changesSince, daysSince }] (largest first),
//   coldCount, coldBytes, hot: { count, why: { head, waiting, recent } }, canMove: false,
//   missing: COLD_MISSING, says }.
export function coldPlan(store, { afterChanges = 20, afterDays = null, now = Date.now(), limit = 1000 } = {}) {
  if (afterChanges !== null && (!Number.isSafeInteger(afterChanges) || afterChanges < 1)) fail('USAGE', 'afterChanges is a whole number of changes, 1 or more (how many changes of a line ago a version left its files); give such a number');
  if (afterDays !== null && (!Number.isFinite(afterDays) || afterDays < 0)) fail('USAGE', 'afterDays is a number of days, 0 or more; give such a number, or leave it out');
  if (afterChanges === null && afterDays === null) fail('USAGE', 'say what is old: give afterChanges, afterDays, or both');
  const head = new Set(); // contents in the files of a line head
  const age = new Map(); // content -> { changes, days }: the youngest leave over all lines
  const refs = listRefs(store).filter((r) => r.target);
  for (const r of refs) {
    const history = historyOf(store, r.target);
    const standing = new Map(); // content -> at how many paths it stands now
    const at = new Map(); // path -> content
    const left = new Map(); // content -> index of the change at which it left the files
    const leave = (id, i) => {
      const n = (standing.get(id) || 0) - 1;
      if (n <= 0) {
        standing.delete(id);
        left.set(id, i);
      } else standing.set(id, n);
    };
    history.forEach((c, i) => {
      for (const e of c.entries) {
        const before = at.get(e.path);
        if (before === e.hash) continue;
        if (before) leave(before, i);
        if (e.hash) {
          at.set(e.path, e.hash);
          standing.set(e.hash, (standing.get(e.hash) || 0) + 1);
          left.delete(e.hash);
        } else at.delete(e.path);
      }
    });
    for (const id of standing.keys()) head.add(id);
    const last = history.length - 1;
    for (const [id, i] of left) {
      const a = { changes: last - i + 1, days: (now - history[i].time) / DAY };
      const was = age.get(id);
      if (!was) age.set(id, a);
      else age.set(id, { changes: Math.min(was.changes, a.changes), days: Math.min(was.days, a.days) });
    }
  }
  // What a change that waits, or a stored conflict, needs.
  const waiting = new Set();
  const seen = new Set();
  for (let after = 0; ; ) {
    const rows = store.records.range('proposals', after, 500);
    if (!rows.length) break;
    for (const row of rows) {
      after = row.seq;
      if (seen.has(row.key)) continue;
      seen.add(row.key);
      const p = proposalOf(store, row.key);
      if (!p || !p.packet || (p.state !== 'held' && p.state !== 'conflict')) continue;
      for (const e of p.packet.entries) if (e.hash) waiting.add(e.hash);
      for (const c of p.conflicts || []) for (const id of [c.base, c.ours, c.theirs]) if (id) waiting.add(id);
    }
  }
  // The pieces that hot large contents use stay hot, also when a cold content shares them.
  const hotPieces = new Set();
  const piecesOf = (id) => {
    if (store.files.sizeOf(id) !== null) return null; // one whole object
    const m = store.content.manifestOf(id);
    return m ? m.pieces.map((p) => [`k_${Buffer.from(p.raw).toString('hex')}`, p.len]) : null;
  };
  for (const id of [...head, ...waiting]) for (const [k] of piecesOf(id) || []) hotPieces.add(k);
  const cold = [];
  const why = { head: head.size, waiting: 0, recent: 0 };
  const counted = new Set();
  for (const [id, a] of age) {
    if (head.has(id)) continue;
    if (waiting.has(id)) {
      why.waiting += 1;
      continue;
    }
    if (grayOf(store, id) || store.content.state(id) !== 'present') continue;
    const old = (afterChanges === null || a.changes >= afterChanges) && (afterDays === null || a.days >= afterDays);
    if (!old) {
      why.recent += 1;
      continue;
    }
    const pieces = piecesOf(id);
    let bytes = 0;
    if (!pieces) bytes = store.content.sizeOf(id) ?? 0;
    else for (const [k, len] of pieces) if (!hotPieces.has(k) && !counted.has(k)) {
      counted.add(k);
      bytes += len;
    }
    cold.push({ content: id, bytes, changesSince: a.changes, daysSince: Math.floor(a.days) });
  }
  cold.sort((x, y) => y.bytes - x.bytes || (x.content < y.content ? -1 : 1));
  const coldBytes = cold.reduce((n, c) => n + c.bytes, 0);
  return {
    rule: { afterChanges, afterDays },
    lines: refs.length,
    cold: cold.slice(0, limit),
    coldCount: cold.length,
    coldBytes,
    hot: { count: why.head + why.waiting + why.recent, why },
    canMove: false,
    missing: COLD_MISSING,
    says: `${cold.length} old versions (${coldBytes} bytes) could go to a cold place; ${why.head} contents are in the files of a line head, ${why.waiting} are needed by a change that waits, ${why.recent} left the files too recently. Nothing is moved: the file store has no second place yet (see "missing").`,
  };
}
