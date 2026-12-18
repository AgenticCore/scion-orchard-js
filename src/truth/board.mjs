// The To-do board: one board for each builder, worked
// out from the records each time it is read. Nothing of it is stored.
//
// Five columns: backlog, todo, progress, review, done. A card is in exactly one column.
//
//   registerBoardSource(name, (store, person, now) => [card])
//       Other areas add their own cards (the items; the shares to confirm).
//   boardOf(store, person, now) -> { backlog: [card], todo: [...], progress: [...], review: [...], done: [...] }
//       person: the person word of the builder whose board it is.
//
//   card = {
//     id        a stable id (r_…): the same thing on the same source gives the same id
//     source    the name of the source that made it
//     kind      a word: 'approval', 'vote', 'review', …
//     column    one of COLUMNS
//     title     a few words of the program; never a name, never content
//     thing     { kind, id }: what the card is about, by its id
//     date      when the thing began to wait (milliseconds)
//     waitsOn   [person words] on whom it waits now
//     waitedMs  how long it has waited at `now`
//     ask       [person words] whom to ask about it
//     point     the point the one read check is asked for before the card is shown or
//               counted: { kind: 'board', id: <thing id>, owner: <person>, … } plus the
//               fields of the point of the thing itself, where it has one
//   }
//
// This file only reads. It does not apply the read check (that is the door's, and the
// count line's): it hands every card with its point, and the reader drops what may not be
// read, so that it is neither shown nor counted.
//
// The sources of this file:
//   approvals   every open approval this person may decide -> todo; every open approval this
//               person asked -> review, with how long it has waited and on whom.
//               (Who may decide is the approval's own "deciders", worked out by its area; it
//               never changes here because time passed.)
//   votes       every held change this person may vote on -> todo; every held
//               change this person offered -> review.
//   reviews     every review this person may give -> todo.
// The votes and reviews keep their own records; they are read as they are.

import { encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idOf } from '../base/hash.mjs';
import { openApprovals, whyNotDecide } from './approvals.mjs';
import { openProposals } from './proposals.mjs';
import { registerOf } from './registry.mjs';
import { CODE_RIGHT, landingMode, openReviews, reviewOf } from './reviews.mjs';
import { isGuarded, rulesOf } from './rulebook.mjs';

export const COLUMNS = Object.freeze(['backlog', 'todo', 'progress', 'review', 'done']);

const sources = []; // [{ name, fn }] in the order they were registered

export function registerBoardSource(name, fn) {
  if (typeof name !== 'string' || !name) fail('FAULT', 'a source of the To-do board has a name');
  if (typeof fn !== 'function') fail('FAULT', `the source "${name}" of the To-do board has no function`);
  if (sources.some((s) => s.name === name)) fail('FAULT', `the source "${name}" of the To-do board is defined twice`);
  sources.push({ name, fn });
}

// The stable id of a card: the same thing on the same source gives the same id.
export function cardId(source, thingKind, thingId) {
  return idOf('record', encode(['orchard-board-card', String(source), String(thingKind), String(thingId)]));
}

// The point of a card for the read check. more: the fields of the point of the thing itself.
export function boardPoint(person, thingId, more = {}) {
  return { ...more, kind: 'board', id: String(thingId), owner: person };
}

const whole = (n) => (Number.isSafeInteger(n) ? n : 0);
const words = (list) => [...new Set((list || []).filter((w) => typeof w === 'string' && w))].sort();

// A card in its one shape: only the fields of the shape, plain values.
function cardOf(source, c, person, now) {
  if (!c || !COLUMNS.includes(c.column)) return null;
  if (!c.thing || typeof c.thing.kind !== 'string' || typeof c.thing.id !== 'string') return null;
  const date = whole(c.date);
  return {
    id: typeof c.id === 'string' ? c.id : cardId(source, c.thing.kind, c.thing.id),
    source,
    kind: typeof c.kind === 'string' ? c.kind : c.thing.kind,
    column: c.column,
    title: typeof c.title === 'string' ? c.title : c.thing.kind,
    thing: { kind: c.thing.kind, id: c.thing.id },
    date,
    waitsOn: words(c.waitsOn),
    waitedMs: Number.isSafeInteger(c.waitedMs) ? c.waitedMs : Math.max(0, now - date),
    ask: words(c.ask),
    point: c.point && typeof c.point === 'object' ? { ...c.point, kind: 'board', id: c.thing.id, owner: person } : boardPoint(person, c.thing.id),
  };
}

// Every card of this person's board, by column, oldest first in each column. A card is in
// exactly one column: when two cards have the same id, the first one stands.
export function boardOf(store, person, now) {
  if (!Number.isSafeInteger(now)) fail('USAGE', 'the board is worked out at a time that is handed in');
  const board = Object.fromEntries(COLUMNS.map((c) => [c, []]));
  if (typeof person !== 'string' || !person) return board;
  const seen = new Set();
  for (const s of sources) {
    for (const raw of s.fn(store, person, now) || []) {
      const card = cardOf(s.name, raw, person, now);
      if (!card || seen.has(card.id)) continue;
      seen.add(card.id);
      board[card.column].push(card);
    }
  }
  for (const c of COLUMNS) board[c].sort((a, b) => a.date - b.date || (a.id < b.id ? -1 : 1));
  return board;
}

// All cards in one list (the columns one after the other).
export function cardsOf(store, person, now) {
  const board = boardOf(store, person, now);
  return COLUMNS.flatMap((c) => board[c]);
}

// ── The sources of this file ──────────────────────────────────────────────

// The persons who may decide an approval now, the asker left out (unless the kind of
// approval lets the asker decide). Read from the approval as its area worked it out.
export function decidersOf(store, a) {
  const out = new Set(a.deciders || []);
  if (a.right) for (const p of registerOf(store).holders(a.right)) out.add(p);
  if (!a.selfDecide) out.delete(a.by);
  return [...out].sort();
}

// May this person decide this approval now? The same judgment as the door's (whyNotDecide),
// for the person's own key.
export function mayDecide(store, a, person) {
  return whyNotDecide(store, a, { kind: 'person', person }) === null;
}

registerBoardSource('approvals', (store, person, now) => {
  const out = [];
  for (const a of openApprovals(store, now)) {
    const thing = { kind: 'approval', id: a.id };
    const base = { kind: 'approval', thing, date: a.asked, waitedMs: Math.max(0, now - whole(a.asked)), point: boardPoint(person, a.id) };
    // One card for one approval: whoever may decide it has it to do; otherwise the one who
    // asked sees it waiting on others.
    if (mayDecide(store, a, person)) out.push({ ...base, id: cardId('approvals', 'approval', a.id), column: 'todo', title: `decide: ${a.title}`, waitsOn: [person], ask: a.by ? [a.by] : [] });
    else if (a.by === person) {
      const on = decidersOf(store, a);
      out.push({ ...base, id: cardId('approvals', 'approval', a.id), column: 'review', title: `asked: ${a.title}`, waitsOn: on, ask: on });
    }
  }
  return out;
});

// Does this vote of a held change count for strict landing (a guarded line of a code store
// with two or more holders of the code right)? Copied from the door's tally.
function strictOf(store, register, p) {
  return landingMode(store, register).mode === 'second-person' && isGuarded(rulesOf(store), p.packet.ref);
}

function votedOn(register, p, person) {
  return p.votes.some((v) => {
    if (v.version !== p.version || v.round !== p.round) return false;
    const k = register.get(v.voter);
    return Boolean(k && !k.revoked && k.kind === 'person' && k.person === person);
  });
}

// The persons who could still vote on a held change and be counted.
export function votersOf(store, p) {
  const register = registerOf(store);
  const proposer = register.personOf(p.packet.author);
  const strict = strictOf(store, register, p);
  const holders = strict ? register.holders(CODE_RIGHT) : null;
  return [...register.personsWith(() => true)].filter((person) => person !== proposer && (!holders || holders.has(person)) && !votedOn(register, p, person)).sort();
}

registerBoardSource('votes', (store, person, now) => {
  const register = registerOf(store);
  const out = [];
  for (const p of openProposals(store)) {
    if (!p || p.state !== 'held' || !p.packet) continue;
    const proposer = register.personOf(p.packet.author);
    const thing = { kind: 'proposal', id: p.id };
    const date = whole(p.opened);
    const base = { kind: 'vote', thing, date, waitedMs: Math.max(0, now - date), point: boardPoint(person, p.id) };
    const voters = votersOf(store, p);
    if (proposer === person) out.push({ ...base, column: 'review', title: 'offered: a held change waits for votes', waitsOn: voters, ask: voters });
    else if (voters.includes(person)) out.push({ ...base, column: 'todo', title: 'vote on a held change', waitsOn: [person], ask: proposer ? [proposer] : [] });
  }
  return out;
});

registerBoardSource('reviews', (store, person, now) => {
  const register = registerOf(store);
  if (!register.personsWith(() => true).has(person)) return [];
  let strictMode = null;
  const out = [];
  for (const r of openReviews(store)) {
    const change = store.change(r.change);
    const author = change ? register.personOf(change.author) : r.person;
    if (!author || author === person) continue;
    if (r.why === 'break-glass') {
      if (strictMode === null) strictMode = landingMode(store, register).mode === 'second-person';
      if (strictMode && !register.holders(CODE_RIGHT).has(person)) continue;
    }
    const full = reviewOf(store, r.change);
    const date = whole(full && Number.isSafeInteger(full.time) ? full.time : r.due);
    out.push({ kind: 'review', column: 'todo', title: `review a change that landed without votes (${r.why})`, thing: { kind: 'change', id: r.change }, date, waitedMs: Math.max(0, now - date), waitsOn: [person], ask: [author], point: boardPoint(person, r.change) });
  }
  return out;
});
