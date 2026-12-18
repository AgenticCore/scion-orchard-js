// Landing rules by store, and the list of reviews that are owed.
// This file only reads and judges. The door writes.
//
// How a change reaches a guarded line depends on the store:
//
//   code store, two or more persons hold the "code" right        mode "second-person"
//       No person is a trusted source. A change waits until another person who holds the
//       code right approved its final version. Two narrow ways around:
//         - a machine-checked kind the owner listed in the rule book (a clean revert);
//         - break-glass: a typed reason, an alert, and a review by another person afterwards.
//           Until that review says "ok", the change may not leave the company.
//   code store, fewer than two persons hold the "code" right     mode "weaker"
//       The rule above cannot work. A trusted person lands at once; every such landing is
//       put on the review list for another registered person. The system says plainly that
//       it runs in this weaker mode.
//   every other store                                             mode "trusted-sources"
//       A trusted person lands at once; every such landing is put on the review list.
//
// The review list is the log "reviews". The rows with the id of a change are the life of its
// review (the event encoding of proposals.mjs, "proposal-event" format 1):
//   need   { why, ref, due, note }   the change landed without votes and is owed a review.
//                                    why: "trusted", "weaker" or "break-glass"; due: the time
//                                    by which it must be done; note: the typed reason of a
//                                    break-glass landing
//   done   { verdict, note, request, sig }   one signed review by another person: "ok" or
//                                    "not-ok". Only "ok" ends the review.
// Which reviews are still owed is worked out from this log alone (see openReviews).
//
// A person with a review that is overdue loses the right to land without votes until it is
// done, as long as there is another person in the store who could do it.

import { logMemory } from './log-cache.mjs';
import { decodeEvent } from './proposals.mjs';
import { registerOf } from './registry.mjs';

export const REVIEW_KINDS = Object.freeze(['trusted', 'weaker', 'break-glass']);
// The kinds of landing a change record may name in its extra key "k".
export const LANDING_KINDS = Object.freeze(['revert', 'break-glass']);
// The kinds the door can check by itself. The owner lists the ones he approves in the rule book.
export const MACHINE_CHECKED = Object.freeze(['revert']);
export const CODE_RIGHT = 'code';

const DAY = 86400000;

// `days` working days after `time`. Saturday and Sunday (UTC) are not working days.
export function addWorkingDays(time, days) {
  let t = time;
  for (let left = days; left > 0; ) {
    t += DAY;
    const weekday = new Date(t).getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return t;
}

// The mode a store runs in, said plainly. register: the key register as it is now.
export function landingMode(store, register) {
  if (store.genesis.cls !== 'code') {
    return { mode: 'trusted-sources', holders: [], says: 'In this store the changes of trusted persons land at once on a guarded line. Each is put on the review list and reviewed afterwards by another person.' };
  }
  const holders = [...register.holders(CODE_RIGHT)].sort();
  if (holders.length >= 2) {
    return { mode: 'second-person', holders, says: `A change reaches a guarded line of this code store only after another person with the code right approved it. ${holders.length} persons hold the code right.` };
  }
  return {
    mode: 'weaker',
    holders,
    says: `WEAKER MODE. ${holders.length === 0 ? 'Nobody holds' : `Only ${holders[0]} holds`} the code right in this code store, so a change cannot wait for a second person with that right. Changes of trusted persons land at once and are reviewed afterwards by another registered person. To leave this mode, give the "code" right to at least two persons.`,
  };
}

// The reviews that are still owed: [{ change, why, person, due }], oldest first.
// They are read from the review log and from nothing else. The log can only grow, and it is
// chained like every log; so nothing a program can do through the store takes a change off
// this list except a signed review that says "ok". (A small map
// that named the owed reviews could be changed, and the hold of a break-glass change would
// then be gone.) What was read is remembered while the store is open, and
// only new rows are read again.
const owedReviews = logMemory('reviews', () => new Map(), (owed, row) => {
  const ev = decodeEvent(row.body);
  if (ev.kind === 'need' && REVIEW_KINDS.includes(ev.data.why) && !owed.has(row.key)) owed.set(row.key, { change: row.key, why: ev.data.why, by: ev.who, due: ev.data.due });
  else if (ev.kind === 'done' && ev.data.verdict === 'ok') owed.delete(row.key);
});

export function openReviews(store) {
  const register = registerOf(store);
  return [...owedReviews(store).values()].map((r) => ({ change: r.change, why: r.why, person: register.personOf(r.by), due: r.due }));
}

// The whole review of one change, from its events. null when the change owes none.
//   { change, why, ref, due, note, time, by, state: 'open' | 'done', reviews: [{ reviewer, verdict, note, time }] }
//   by: the key that landed the change
export function reviewOf(store, changeId) {
  const rows = store.records.find('reviews', changeId);
  if (!rows.length) return null;
  const r = { change: changeId, state: 'open', reviews: [] };
  for (const row of rows) {
    const ev = decodeEvent(row.body);
    if (ev.kind === 'need') Object.assign(r, { why: ev.data.why, ref: ev.data.ref, due: ev.data.due, note: ev.data.note || '', time: ev.time, by: ev.who });
    else if (ev.kind === 'done') {
      r.reviews.push({ reviewer: ev.who, verdict: ev.data.verdict, note: ev.data.note || '', time: ev.time });
      if (ev.data.verdict === 'ok') r.state = 'done';
    }
  }
  return r;
}

// The reviews of this person's landings that are overdue at `now`, when another person is
// there who could do them. (In a store with one person only, nobody can review: the list is
// then reported, and the person keeps the right.)
export function overdueOf(store, register, person, now) {
  if (register.personsWith(() => true).size < 2) return [];
  return openReviews(store).filter((r) => r.person === person && r.due < now);
}

// The break-glass changes among the history of `head` that may not leave the company yet.
// Every way out of the company asks this (the outbound check).
export function heldFromLeaving(store, head) {
  const held = new Set(openReviews(store).filter((r) => r.why === 'break-glass').map((r) => r.change));
  const found = [];
  if (!held.size || !head) return found;
  const seen = new Set();
  const todo = [head];
  while (todo.length && found.length < held.size) {
    const id = todo.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    if (held.has(id)) found.push(id);
    const c = store.change(id);
    if (c) for (const p of c.parents) todo.push(p);
  }
  return found.sort();
}

// For the auditor: how many changes each person landed without votes in this
// store, and how many of those reviews are still owed or overdue.
//   { person: { landed, open, overdue } }
export function noVoteCounts(store, register, now) {
  const out = {};
  const open = new Map(openReviews(store).map((r) => [r.change, r]));
  const row = (person) => (out[person] ||= { landed: 0, open: 0, overdue: 0 });
  let after = 0;
  for (;;) {
    const rows = store.records.range('reviews', after, 500);
    if (!rows.length) break;
    for (const r of rows) {
      after = r.seq;
      const ev = decodeEvent(r.body);
      if (ev.kind !== 'need') continue;
      const change = store.change(r.key);
      const person = (change && register.personOf(change.author)) || '(unknown)';
      const mine = row(person);
      mine.landed += 1;
      const still = open.get(r.key);
      if (still) {
        mine.open += 1;
        if (still.due < now) mine.overdue += 1;
      }
    }
  }
  return out;
}
