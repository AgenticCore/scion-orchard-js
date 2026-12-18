// One landed change in full: its reason, who made it, its signature
// facts, its files and their changed lines.
//
// It gives the same reason, author and lines as "history" and "file diff" give one by one,
// because it calls the same functions: history() for the change itself, fileDiff() for each
// of its files.
//
// The signature facts are what the store kept:
//   - the author: the registered key that made the change (the change record names it; the
//     door checked its signature on the request before it landed);
//   - a change that waited for approval names its proposal: the signed votes of that
//     proposal are kept in the log "proposals", each with its voter's signed request;
//   - signatures on the final version (extra "s"), when the change carries them;
//   - a change that landed at once (a side line, a trusted source) keeps nothing beyond its
//     change record: the signed request of that landing is not kept. Said so.
//   - a review owed or done after a landing without votes (log "reviews").
// For an imported change also the old Git author, "as written, imported, not proved".
//
// Nothing here changes anything.

import { fail } from '../base/errors.mjs';
import { packetOfChange, proposalOf } from '../truth/proposals.mjs';
import { listRefs } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { reviewOf } from '../truth/reviews.mjs';
import { fileDiff } from './diff.mjs';
import { renamedFrom } from './follow.mjs';
import { changedBetween, gitAuthorOf, history } from './history.mjs';

// changeId: a change id. opts.context: lines of context. opts.lines: false to leave the
// changed lines out (only the list of files).
export function showChange(store, changeId, opts = {}) {
  const c = store.change(changeId);
  if (!c) fail('UNKNOWN', `there is no change ${changeId}`);
  const register = registerOf(store);
  const [h] = history(store, changeId, { limit: 1 });
  const parent = c.parents[0] || null;
  const key = register.get(c.author);

  // The files, as the history of each file sees them, with a rename followed.
  const diffs = changedBetween(store, parent, changeId);
  const renames = new Map();
  for (const d of diffs) {
    if (d.before || !d.after) continue;
    const from = renamedFrom(store, changeId, d.path);
    if (from && diffs.some((x) => x.path === from.path && x.before && !x.after)) renames.set(d.path, from);
  }
  const gone = new Set([...renames.values()].map((r) => r.path));
  const files = [];
  for (const d of diffs) {
    if (gone.has(d.path)) continue;
    const from = renames.get(d.path);
    const diff = fileDiff(store, parent, changeId, d.path, { context: opts.context, fromPath: from ? from.path : undefined });
    const row = { path: d.path, what: diff.what, before: diff.before, after: diff.after, added: diff.added, removed: diff.removed, binary: diff.binary, hidden: diff.hidden };
    if (from) row.renamedFrom = from;
    if (opts.lines !== false) {
      row.hunks = diff.hunks;
      row.text = diff.text;
    }
    files.push(row);
  }

  // The signature facts.
  const signed = { author: c.author, person: key ? key.person : null, kind: key ? key.kind : null, revoked: key ? Boolean(key.revoked) : null, proposal: null, votes: [], signatures: [], review: null, says: [] };
  // The proposal of the change: named by the change itself (extra "p", after a rebase), or,
  // for a change that landed by votes exactly as it was offered (extra "a" only), found
  // again from the change record and the line it landed on (packetOfChange).
  let proposalId = c.extra.p || null;
  if (!proposalId && (c.extra.a || []).length) {
    for (const ref of listRefs(store)) {
      const id = packetOfChange(store.id, ref.name, c).id;
      const found = proposalOf(store, id);
      if (found && found.change === c.id) {
        proposalId = id;
        break;
      }
    }
  }
  if (proposalId) {
    const p = proposalOf(store, proposalId);
    signed.proposal = proposalId;
    const counted = new Set(c.extra.a || []);
    if (p) {
      signed.votes = p.votes
        .filter((v) => counted.has(v.id) || (v.version === p.version && v.round === p.round))
        .map((v) => ({ vote: v.id, voter: v.voter, person: register.personOf(v.voter), verdict: v.verdict, counted: counted.has(v.id), time: v.time }));
      signed.says.push(counted.size ? `It waited for approval; ${counted.size} signed vote${counted.size === 1 ? '' : 's'} let it land (each kept with the voter's signed request in the log "proposals").` : 'It names its proposal; no vote was needed for it to land.');
    } else signed.says.push('It names its proposal, which this store does not hold.');
  } else if ((c.extra.a || []).length) {
    signed.says.push(`It waited for approval; ${c.extra.a.length} signed vote${c.extra.a.length === 1 ? '' : 's'} let it land. Its proposal was not found again on a line of this store, so the votes are not listed here.`);
  } else {
    signed.says.push('It landed at once: the store keeps its change record, which names the key that made it (the door checked that key\'s signature before it landed). The signed request of the landing itself is not kept.');
  }
  for (const [k] of c.extra.s || []) signed.signatures.push({ key: k, person: register.personOf(k) });
  const r = reviewOf(store, changeId);
  if (r) signed.review = { state: r.state, why: r.why, due: r.due, reviews: r.reviews.map((x) => ({ reviewer: x.reviewer, person: register.personOf(x.reviewer), verdict: x.verdict, time: x.time })) };

  return {
    change: c.id,
    parents: c.parents,
    author: h.author,
    person: h.person,
    time: h.time,
    reason: h.reason,
    kind: h.kind,
    builtOn: h.builtOn,
    label: h.label,
    imported: gitAuthorOf(store, changeId),
    signed,
    files,
  };
}
