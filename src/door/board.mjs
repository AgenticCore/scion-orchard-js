// The door's side of the To-do board and the notices.
//
// Acts (log "notices"; signed by a person with their own key, and the record's signer is
// the person whose mark it is: a builder marks only their own notices and switches only
// their own line):
//   notice-seen  { notice }   the builder saw this notice (its id, 33 bytes). A to-do notice
//                             stays anyway: it goes only when the thing is handled.
//   notice-line  { on }       the count line after every command: on (true) or off (false)
//
// Asks (each reads for the asker's own person only: no argument names another builder):
//   board.list     { column?, notices? }  the board by column, and the to-know notices
//   board.show     { id }                 one card or one notice of the asker's board
//   board.count    {}                     how much waits, and whether the count line is on
//   approval.list  {}                     the open approvals the asker may decide
//   approval.show  { approval }           one approval the asker may decide, asked or decided
//
// Every card and notice is read through the one read check with its point: what the asker
// may not read is neither shown nor counted.

import { fail } from '../base/errors.mjs';
import { approvalOf, openApprovals } from '../truth/approvals.mjs';
import { COLUMNS, boardOf, boardPoint, decidersOf, mayDecide } from '../truth/board.mjs';
import { idOut } from '../truth/ledger.mjs';
import { lineIsOn, noticesOf } from '../truth/notices.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';

export const markSeen = defineAct('notice-seen', {
  log: 'notices',
  fields: ['notice'],
  by: 'person',
  run(ctx) {
    const id = idOut(ctx.payload.notice, 'record', 'the notice');
    return { result: { notice: id, person: ctx.who.person } };
  },
});

export const switchLine = defineAct('notice-line', {
  log: 'notices',
  fields: ['on'],
  by: 'person',
  run(ctx) {
    if (typeof ctx.payload.on !== 'boolean') fail('USAGE', 'the count line is switched on (true) or off (false)');
    return { result: { on: ctx.payload.on, person: ctx.who.person } };
  },
});

// What may be read of a list: each entry is read through the one read check with its point.
function readable(ctx, list) {
  const kept = new Set(ctx.filter(list.map((x) => x.point)));
  return list.filter((x) => kept.has(x.point));
}

// A card or a notice as it is handed out: without its point.
const cardOut = (c) => ({ id: c.id, source: c.source, kind: c.kind, column: c.column, title: c.title, thing: { kind: c.thing.kind, id: c.thing.id }, date: c.date, waitsOn: [...c.waitsOn], waitedMs: c.waitedMs, ask: [...c.ask] });
const noticeOut = (n) => ({ id: n.id, kind: n.kind, what: n.what, name: n.name, date: n.date, ask: [...n.ask] });

function needPerson(ctx) {
  if (typeof ctx.person !== 'string' || !ctx.person) fail('NOT_ALLOWED', 'this key belongs to no person; a board is read by a person with their own key');
  return ctx.person;
}

// The board and the notices of the asker, each card and notice read through the check once.
function visibleOf(ctx) {
  const person = needPerson(ctx);
  const board = boardOf(ctx.store, person, ctx.now);
  const cards = readable(ctx, COLUMNS.flatMap((c) => board[c]));
  // The to-do notices are the cards of the column "todo": read above already.
  const toKnow = readable(
    ctx,
    noticesOf(ctx.store, person, ctx.now).filter((n) => n.kind === 'to-know'),
  );
  return { person, cards, toKnow };
}

defineAsk('board.list', {
  by: 'person',
  run(ctx, args) {
    const column = args.column === undefined || args.column === null ? null : args.column;
    if (column !== null && !COLUMNS.includes(column)) fail('USAGE', `a column is one of: ${COLUMNS.join(', ')}`);
    const onlyNotices = args.notices === true;
    const { person, cards, toKnow } = visibleOf(ctx);
    const columns = Object.fromEntries(COLUMNS.map((c) => [c, []]));
    if (!onlyNotices) for (const c of cards) if (!column || c.column === column) columns[c.column].push(cardOut(c));
    const todo = cards.filter((c) => c.column === 'todo').length;
    return {
      person,
      columns,
      notices: column && !onlyNotices ? [] : toKnow.map(noticeOut),
      counts: { todo, toKnow: toKnow.length, total: todo + toKnow.length },
      line: lineIsOn(ctx.store, person),
    };
  },
});

defineAsk('board.show', {
  by: 'person',
  run(ctx, args) {
    const id = idOut(args.id, 'record', 'the card or notice');
    const person = needPerson(ctx);
    const card = Object.values(boardOf(ctx.store, person, ctx.now))
      .flat()
      .find((c) => c.id === id);
    if (card && readable(ctx, [card]).length) return { card: cardOut(card), notice: null };
    // A to-do notice has the id of its card; a to-know notice stands alone.
    const notice = noticesOf(ctx.store, person, ctx.now).find((n) => n.id === id && n.kind === 'to-know');
    if (notice && readable(ctx, [notice]).length) return { card: null, notice: noticeOut(notice) };
    fail('UNKNOWN', `there is no card or notice ${id} on your board`);
  },
});

defineAsk('board.count', {
  by: 'person',
  run(ctx) {
    const { person, cards, toKnow } = visibleOf(ctx);
    const todo = cards.filter((c) => c.column === 'todo').length;
    return { person, todo, toKnow: toKnow.length, total: todo + toKnow.length, line: lineIsOn(ctx.store, person) };
  },
});

// An approval as it is handed out: ids and words only, never content.
function approvalOut(store, a, person, now) {
  return {
    id: a.id,
    kind: a.kind,
    log: a.log,
    subject: { id: a.subject && a.subject.id !== undefined ? a.subject.id : null, version: a.subject && a.subject.version !== undefined ? a.subject.version : null },
    title: a.title,
    about: a.about ?? null,
    asked: a.asked,
    by: a.by ?? null,
    deciders: decidersOf(store, a),
    right: a.right ?? null,
    state: a.state,
    decided: a.decided ? { by: a.decided.by ?? null, key: a.decided.key ?? null, at: a.decided.at ?? null, answer: a.decided.answer ?? null, why: a.decided.why ?? null } : null,
    due: a.due ?? null,
    waitedMs: a.state === 'open' && Number.isSafeInteger(a.asked) ? Math.max(0, now - a.asked) : null,
    mayDecide: a.state === 'open' && mayDecide(store, a, person),
  };
}

defineAsk('approval.list', {
  by: 'person',
  run(ctx) {
    const person = needPerson(ctx);
    const mine = openApprovals(ctx.store, ctx.now)
      .filter((a) => mayDecide(ctx.store, a, person))
      .map((a) => ({ a, point: boardPoint(person, a.id) }));
    return { person, approvals: readable(ctx, mine).map((x) => approvalOut(ctx.store, x.a, person, ctx.now)) };
  },
});

defineAsk('approval.show', {
  by: 'person',
  run(ctx, args) {
    const person = needPerson(ctx);
    const id = idOut(args.approval, 'record', 'the approval');
    const a = approvalOf(ctx.store, id, null, ctx.now);
    // Shown to whoever asked it, may decide it, or decided it; to nobody else (and to them it
    // is not there: they do not learn that it exists).
    const mine = a && (a.by === person || (a.decided && a.decided.by === person) || (a.state === 'open' && mayDecide(ctx.store, a, person)));
    if (!mine || !readable(ctx, [{ point: boardPoint(person, a.id) }]).length) fail('UNKNOWN', `there is no approval ${id} for you`);
    return approvalOut(ctx.store, a, person, ctx.now);
  },
});
