// The door's side of goals and items: work given down the reporting line. The state is worked out in truth/items.mjs.
//
// Acts (log "items"; every one by: 'builder': a person's own key, tied to a builder who is
// switched on. The key of an AI actor or a machine, and a key tied to no builder, are refused
// by defineAct before any check here runs):
//   goal-set      { text, title, about }              the owner, or a Director for their part
//   goal-close    { goal, how, why, yes, list }       the setter (or who took over a leaver)
//   goal-replace  { goal, text, title, why }          the same; the open items move under it
//   item-add      { text, title, above, about }       any builder, an item of their own
//   item-give     { text, title, to, above, again, about }   to a direct report only
//   item-ask      { text, title, to, above, about }   to a builder of the same team
//   item-agree    { item, answer, correction }        the receiver: yes or no to an ask, or
//                                                     to a correction that waits
//   item-plan, item-start  { item }                   the receiver moves it on their board
//   item-hand     { item, result }                    the receiver hands the result in
//   item-accept   { item }                            only its giver: then it is Done
//   item-return   { item, changes }                   only its giver, with the changes asked for
//   item-end      { item, why, yes, list }            only its giver (or who took over a leaver)
//   item-decline  { item, why }                       the receiver hands it back with a reason
//   item-correct  { item, text, title, why }          the giver: a new version of the words
// Asks: item.list, item.show, item.chain. The read rule "item" (order 80). The board source
// "items" and the notice source "items".
//
// A point of an item for the one read check: { kind: 'item', id, part: 'words' | 'result' |
// 'title' }. It carries no "owner" (an item is read by two people, its giver and its
// receiver); the rule "item" below judges it.
//
// THE RULES AND THE CODE THAT HOLDS EACH
//
// The board rules:
//   1 One board, five columns, an item in exactly one column:  columnOf (truth/items.mjs)
//     gives one column or none for each person; the board source "items" hands one card per
//     item (cardId), and boardOf keeps the first card of an id.
//   2 What an item says; a goal has nothing above it, set by the owner or a Director; anyone
//     adds an item of their own:  newItem (truth/items.mjs: words, giver, receiver, above,
//     about); goalSet (mayGoal); itemAdd; wordsOf refuses an item with nothing wanted;
//     defineAct (by: 'builder') refuses a key with no builder, so no item is without a giver.
//   3 Work goes down to a direct report only:  itemGive (reportsOf); liveTo refuses a
//     receiver who is no builder; aboveIn keeps the giver's own item as the item above.
//   4 Results come back up; Done only after the giver accepted; sent back with the changes:
//     itemHand, itemAccept (giver only, from "handed"), itemReturn (changes needed); columnOf
//     ("handed" is In Review on the giver's board).
//   5 An AI actor's work on its builder's board:  not handled in this file; an actor's key
//     can do none of these acts (by: 'builder').
//   6 Asking a builder of the same team, who says yes first:  itemAsk (sameTeam); the state
//     "asked" moves nothing; itemAgree; the item may not be planned, started or handed
//     before the yes (receiverMoves).
//   7 Playbooks connect through items:  "about" names the Playbook, version, phase, piece
//     and run of an item that stands for a piece of work (aboutIn); belongsOf shows it.
//   8 A link up to the goal; the chain sees title and state, the content only giver and
//     receiver:  chainOf, chainPeople (truth/items.mjs); the read rule "item" (itemRule); the
//     asks item.chain (titles and states only) and item.show (the part "words"); the title is
//     the first line, checked as plain words (wordsOf, titleFrom).
//   9 The board also shows what else waits:  door/board.mjs; here the card of a correction
//     that waits for the receiver's yes (board source "items").
//   10 A leaver's open items go to their manager's Backlog; the items they gave come to their
//     manager for review:  holderOf and columnOf (truth/items.mjs), worked out when read;
//     every act here judges the holder (holderGiver, holderReceiver).
//
// The ending rules:
//   1 The giver ends an item before it is Done, with a reason; nothing erased; a result
//     handed in stays readable:  itemEnd (giver, not Done, reasonOf); endOne keeps the
//     record and notes "result" (truth/items.mjs); item.show still shows words and result.
//   2 A builder ends an item of their own:  itemEnd (the giver of an own item is its builder).
//   3 The open items below are listed and end on the giver's plain yes; Done stays Done;
//     each builder in between is told:  listCheck (yes and the very list shown), openBelow;
//     endOne ends only open items; the notice "item-ended" to giver and receiver of each.
//   4 The receiver hands an item back with a reason, into the giver's Backlog; a no to a
//     team-mate's ask stays with item agree:  itemDecline; columnOf ("declined"); itemGive
//     with "again" gives it again, linked.
//   5 Only the setter closes a goal; a leaver's goal by their manager; the owner's goal only
//     by the owner:  closerCheck.
//   6 A goal dropped ends its open items on the closer's yes to the shown list:  goalClose
//     (listCheck, openBelow).
//   7 A goal met ends nothing; each giver below is told:  goalClose (no list for "met"); the
//     notice "goal-closed" to everyone in its chain.
//   8 The words of a goal are never changed; goal replace sets a new one with a link, the
//     open items directly under it move, the old one stays readable, closed as replaced:
//     itemCorrect refuses a goal; goalReplace; the fold "goal-replace" (truth/items.mjs).
//   9 The giver corrects the words as a new version; the old stays readable; the receiver is
//     told; once In Progress or later it counts only after the receiver's yes:  itemCorrect;
//     the fold "item-correct" (waits); itemAgree with the correction; the card "correction"
//     and the notice "item-corrected".
//   10 A reason that holds a secret is refused:  reasonOf (ctx.contentId scans it).
//   11 Whoever took over a leaver's items may end, correct or close them:  holderGiver,
//     closerCheck (holderOf, truth/items.mjs).
//   12 The key of an AI actor never ends, declines, corrects, closes or replaces:  every act
//     here is by: 'builder' (door/acts.mjs).
//   13 Every one of these acts writes a log row without content; the reason stays in the
//     item record; the chain sees only the new state:  "admin" on item-end, item-decline,
//     item-correct, goal-close and goal-replace (about: ids, words, numbers only); the read
//     rule gives the chain the part "title" only.

import { fail } from '../base/errors.mjs';
import { boardPoint, cardId, registerBoardSource } from '../truth/board.mjs';
import { grayOf } from '../truth/gray.mjs';
import { LIVE_STATES, MAX_RESULT, OPEN_STATES, STARTED_STATES, allItems, chainOf, chainPeople, columnOf, itemOf, itemsFor, openBelow, titleFrom } from '../truth/items.mjs';
import { idOut } from '../truth/ledger.mjs';
import { registerNoticeSource } from '../truth/notices.mjs';
import { builderOf, isPerson, ownerPersonOf, reportsOf, sameTeam, wordOf } from '../truth/people.mjs';
import { isPieceId, pieceIn, runOf, runsOfItem } from '../truth/runs.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { plainWords } from './door.mjs';
import { addRule, couldRead } from './reading.mjs';

const LOG = 'items';
const MIN_REASON = 3;
const MAX_LIST = 50;
const MAX_SHOWN = 64 * 1024;
const RECEIVER_OPEN = Object.freeze(['given', 'planned', 'started', 'returned']);

// ── Helpers ──────────────────────────────────────────────────────────────────

const capped = (list) => list.slice(0, MAX_LIST);
const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array);

function reasonOf(ctx, bytes, what) {
  if (!(bytes instanceof Uint8Array)) fail('NEEDS_REASON', `${what} is needed`);
  const id = ctx.contentId(bytes, what);
  if ([...(ctx.textOf(id) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `${what} is needed, in at least ${MIN_REASON} characters`);
  return id;
}

// The words of an item (a content) and its title (the first line, kept as text beside it).
function wordsOf(ctx, p) {
  if (!(p.text instanceof Uint8Array)) fail('USAGE', 'an item says what is wanted: its words are needed');
  const content = ctx.contentId(p.text, 'the words of the item');
  const text = ctx.textOf(content) || '';
  const title = titleFrom(text);
  if (!title) fail('USAGE', 'an item says what is wanted: its words are empty');
  if (p.title !== title) fail('USAGE', 'the title of an item is the first line of its words (at most 80 characters)');
  plainWords(title, 'the title of the item', ctx.store);
  return { content, title };
}

// "about": where an item belongs. Empty, or, for an item that stands for a piece
// of work of a run handed to another builder (to), exactly { playbook, version, phase,
// piece, run }: checked against the run, so that an item never names a run it is not of.
const ABOUT_KEYS = Object.freeze(['phase', 'piece', 'playbook', 'run', 'version']);
function aboutIn(ctx, v, to = null) {
  if (v === undefined || v === null) return;
  if (!isMap(v)) fail('USAGE', 'the field "about" of an item is a map');
  const keys = Object.keys(v).sort();
  if (!keys.length) return;
  if (!to) fail('USAGE', 'only an item that stands for a piece of work of a run names a Playbook and a phase (orchard piece give)');
  if (keys.length !== ABOUT_KEYS.length || keys.some((k, i) => k !== ABOUT_KEYS[i])) fail('USAGE', 'an item of a piece of work names the Playbook, its version, the phase, the piece and the run, and nothing else');
  const id = idOut(v.run, 'record', 'the run of the item');
  const run = runOf(ctx.store, id, ctx.now);
  if (!run || run.state === 'closed') fail('UNKNOWN', `there is no open run ${id} in this store`);
  if (ctx.who.person !== run.builder && ctx.who.person !== run.opener) fail('NOT_ALLOWED', `a piece of a run is given to another builder by the builder of the run (${run.builder || run.opener})`);
  const piece = isPieceId(v.piece) ? pieceIn(run, v.piece) : null;
  if (v.playbook !== run.playbook || v.version !== run.version || !piece || piece.phase !== v.phase) fail('USAGE', `the item names a Playbook, version, phase or piece that the run ${id} does not have`);
  if (piece.builder !== to) fail('NOT_ALLOWED', `the piece "${piece.id}" is for its allotted builder (${piece.builder || 'nobody yet'}), not for "${to}"`);
}

// Where an item belongs, for the lists and the board: what its own record says (a piece
// handed to another builder), or else the newest run that was opened from it, with the
// phase that run stands in now. null: it belongs to no run. Worked out when it is read.
function belongsOf(store, v, now) {
  if (v.about && v.about.run) return { playbook: v.about.playbook, version: v.about.version, phase: v.about.phase, piece: v.about.piece, run: v.about.run };
  const ids = runsOfItem(store, v.id);
  const run = ids.length ? runOf(store, ids[ids.length - 1], now) : null;
  if (!run) return null;
  const at = run.phases.find((ph) => !ph.done);
  return { playbook: run.playbook, version: run.version, phase: at ? at.name : null, piece: null, run: run.id };
}
const belongsText = (b) => (b ? ` [${b.playbook} v${b.version}${b.phase ? `, ${b.phase}` : ''}]` : '');

function personIn(text, what) {
  if (!isPerson(text)) fail('USAGE', `${what} is a person word, such as p-7f3a9c21e0`);
  return text;
}

// A receiver: a builder who is switched on (an item for a key tied to no builder is refused).
function liveTo(ctx, person) {
  const b = builderOf(ctx.store, personIn(person, 'the receiver'));
  if (!b) fail('UNKNOWN', `"${person}" is not a builder; an item goes to a builder (orchard builder list)`);
  if (b.off) fail('NOT_ALLOWED', `the builder "${person}" is switched off`);
  if (person === ctx.who.person) fail('USAGE', 'an item for yourself is added with orchard item add');
  return person;
}

const takesPart = (v, person) => [v.giver, v.receiver, v.holder.giver, v.holder.receiver].includes(person);

// An item named in a request, as its view; to anyone who has no part in it, it is not there.
function itemIn(ctx, bytes, what = 'the item') {
  const id = idOut(bytes, 'record', what);
  const v = itemOf(ctx.store, id, ctx.now);
  if (!v || !takesPart(v, ctx.who.person)) fail('UNKNOWN', `there is no item ${id} for you`);
  return v;
}

function holderGiver(ctx, v, what) {
  if (v.holder.giver !== ctx.who.person) fail('NOT_ALLOWED', `${what} only the giver of the item ("${v.holder.giver}")`);
}

function holderReceiver(ctx, v, what) {
  if (v.holder.receiver !== ctx.who.person) fail('NOT_ALLOWED', `${what} only the receiver of the item ("${v.holder.receiver}")`);
}

function noGoal(v) {
  if (v.kind === 'goal') fail('USAGE', 'this is a goal; a goal is closed (orchard goal close) or replaced (orchard goal replace)');
}

// The item above a new item: one the sender holds themselves and that is still open.
function aboveIn(ctx, bytes) {
  if (bytes === undefined || bytes === null) return null;
  const v = itemIn(ctx, bytes, 'the item above');
  if (v.holder.receiver !== ctx.who.person) fail('NOT_ALLOWED', 'an item is put below an item you hold yourself: one given to you, one of your own, or your goal');
  if (!LIVE_STATES.includes(v.state)) fail('NOT_ALLOWED', `the item above is ${v.state}; nothing new is put below it`);
  return v.id;
}

// Ending rules 3 and 6: the open items below end only on a plain yes to the very list shown.
function listCheck(p, current) {
  const shown = Array.isArray(p.list) ? p.list.map((b) => idOut(b, 'record', 'an item of the list shown')) : [];
  if (!current.length && !shown.length) return [];
  if (current.length && p.yes !== true) fail('USAGE', `${current.length} open item(s) below end in the same step: the command shows them first and acts only on your yes (--yes)`);
  const same = shown.length === current.length && new Set(shown).size === shown.length && shown.every((id) => current.includes(id));
  if (!same) fail('STALE', 'the open items below changed since the list was shown; look at the list again');
  return current;
}

// Ending rules 5 and 11: who closes or replaces a goal.
function closerCheck(ctx, v) {
  const me = ctx.who.person;
  const owner = ownerPersonOf(ctx.store);
  if (v.giver === owner) {
    if (me !== owner) fail('NOT_ALLOWED', 'a goal set by the owner is closed or replaced only by the owner');
    return;
  }
  if (me === v.giver) return;
  if (v.takenOver.giver !== null && v.holder.giver === me) return;
  fail('NOT_ALLOWED', `only the builder who set this goal ("${v.giver}") closes or replaces it while they are active`);
}

function goalIn(ctx, bytes) {
  const v = itemIn(ctx, bytes, 'the goal');
  if (v.kind !== 'goal') fail('USAGE', 'this is an item, not a goal; an item is ended (orchard item end)');
  if (v.state !== 'open') fail('STALE', `this goal is closed already (${v.state})`);
  closerCheck(ctx, v);
  return v;
}

// Board rule 2: a goal is set by the owner for the whole company, or by a Director for their part.
function mayGoal(ctx) {
  const me = ctx.who.person;
  if (ctx.who.id === ctx.register.owner || me === ownerPersonOf(ctx.store)) return;
  if (wordOf(ctx.store, me) === 'director') return;
  fail('NOT_ALLOWED', 'a goal is set by the owner for the whole company, or by a Director for their part; add an item of your own instead (orchard item add)');
}

// ── Goals ────────────────────────────────────────────────────────────────────

defineAct('goal-set', {
  log: LOG,
  fields: ['text', 'title', 'about'],
  by: 'builder',
  run(ctx) {
    mayGoal(ctx);
    aboutIn(ctx, ctx.payload.about);
    const w = wordsOf(ctx, ctx.payload);
    return { result: { goal: ctx.id, title: w.title, words: w.content } };
  },
});

defineAct('goal-close', {
  log: LOG,
  fields: ['goal', 'how', 'why', 'yes', 'list'],
  by: 'builder',
  admin: 'goal-close',
  run(ctx) {
    const p = ctx.payload;
    const v = goalIn(ctx, p.goal);
    if (p.how !== 'met' && p.how !== 'dropped') fail('USAGE', 'a goal is closed as met or as dropped');
    const why = reasonOf(ctx, p.why, 'the reason');
    // Ending rule 7: met ends nothing. Rule 6: dropped ends the open items on the yes.
    const ended = p.how === 'dropped' ? listCheck(p, openBelow(ctx.store, v.id)) : [];
    if (p.how === 'met' && Array.isArray(p.list) && p.list.length) fail('USAGE', 'a goal closed as met ends nothing; send no list');
    return {
      result: { goal: v.id, how: p.how, ended, why },
      about: { goal: v.id, how: p.how, by: ctx.who.person, count: ended.length, items: capped(ended) },
    };
  },
});

defineAct('goal-replace', {
  log: LOG,
  fields: ['goal', 'text', 'title', 'why'],
  by: 'builder',
  admin: 'goal-replace',
  run(ctx) {
    const p = ctx.payload;
    const v = goalIn(ctx, p.goal);
    const w = wordsOf(ctx, p);
    const why = reasonOf(ctx, p.why, 'the reason');
    const moved = chainOf(ctx.store, v.id)
      .down.filter((d) => d.depth === 1)
      .map((d) => itemOf(ctx.store, d.id, ctx.now))
      .filter((x) => x && OPEN_STATES.includes(x.state))
      .map((x) => x.id);
    return {
      result: { goal: ctx.id, replaces: v.id, title: w.title, moved, why },
      about: { goal: ctx.id, replaces: v.id, by: ctx.who.person, count: moved.length, items: capped(moved) },
    };
  },
});

// ── Items: made, given, asked ────────────────────────────────────────────────

defineAct('item-add', {
  log: LOG,
  fields: ['text', 'title', 'above', 'about'],
  by: 'builder',
  run(ctx) {
    const p = ctx.payload;
    aboutIn(ctx, p.about);
    const above = aboveIn(ctx, p.above);
    const w = wordsOf(ctx, p);
    return { result: { item: ctx.id, title: w.title, above, giver: ctx.who.person, receiver: ctx.who.person } };
  },
});

defineAct('item-give', {
  log: LOG,
  fields: ['text', 'title', 'to', 'above', 'again', 'about'],
  by: 'builder',
  run(ctx) {
    const p = ctx.payload;
    const me = ctx.who.person;
    const to = liveTo(ctx, p.to);
    aboutIn(ctx, p.about, to);
    // Board rule 3: only to a builder who reports to the giver directly.
    if (!reportsOf(ctx.store, me).includes(to)) fail('NOT_ALLOWED', `"${to}" does not report to you directly; give the item to the builder in between, who passes it on`);
    let again = null;
    if (p.again !== undefined && p.again !== null) {
      const old = itemIn(ctx, p.again, 'the item given again');
      if (old.state !== 'declined' || old.holder.giver !== me) fail('NOT_ALLOWED', 'only an item that was handed back to you is given again');
      again = old.id;
    }
    const above = aboveIn(ctx, p.above);
    const w = wordsOf(ctx, p);
    return { result: { item: ctx.id, title: w.title, above, again, giver: me, receiver: to } };
  },
});

defineAct('item-ask', {
  log: LOG,
  fields: ['text', 'title', 'to', 'above', 'about'],
  by: 'builder',
  run(ctx) {
    const p = ctx.payload;
    const me = ctx.who.person;
    const to = liveTo(ctx, p.to);
    aboutIn(ctx, p.about, to);
    // Board rule 6: a builder of the same team, who must say yes first.
    if (!sameTeam(ctx.store, me, to)) fail('NOT_ALLOWED', `"${to}" is not in a team of yours; ask a builder of your own team, or ask your manager`);
    const above = aboveIn(ctx, p.above);
    const w = wordsOf(ctx, p);
    return { result: { item: ctx.id, title: w.title, above, giver: me, receiver: to, state: 'asked' } };
  },
});

defineAct('item-agree', {
  log: LOG,
  fields: ['item', 'answer', 'correction'],
  by: 'builder',
  run(ctx) {
    const p = ctx.payload;
    const v = itemIn(ctx, p.item);
    holderReceiver(ctx, v, 'says yes or no:');
    if (p.answer !== 'yes' && p.answer !== 'no') fail('USAGE', 'the answer is yes or no');
    if (p.correction === undefined || p.correction === null) {
      if (v.state !== 'asked') fail('STALE', 'this item waits for no yes of yours; to hand it back, use orchard item decline');
      return { result: { item: v.id, answer: p.answer, correction: null, state: p.answer === 'yes' ? 'given' : 'refused' } };
    }
    const vid = idOut(p.correction, 'record', 'the correction');
    if (!v.waiting || v.waiting.id !== vid) fail('STALE', 'this correction does not wait for your yes (a newer one came, or it was answered)');
    return { result: { item: v.id, answer: p.answer, correction: vid } };
  },
});

// ── Items: the receiver moves them ───────────────────────────────────────────

// The receiver moves an item only after any yes it needs (an asked item waits).
function receiverMoves(ctx, v, what) {
  noGoal(v);
  holderReceiver(ctx, v, `${what}:`);
  if (v.state === 'asked') fail('WAITS', 'this item was asked by a team-mate: say yes first (orchard item agree ITEM yes)');
  if (!RECEIVER_OPEN.includes(v.state)) fail('STALE', `this item is ${v.state}; it is not moved any more`);
}

defineAct('item-plan', {
  log: LOG,
  fields: ['item'],
  by: 'builder',
  run(ctx) {
    const v = itemIn(ctx, ctx.payload.item);
    receiverMoves(ctx, v, 'plans it');
    if (columnOf(v, ctx.who.person) !== 'backlog') fail('STALE', 'only an item in your Backlog is planned');
    return { result: { item: v.id, state: 'planned', column: 'todo' } };
  },
});

defineAct('item-start', {
  log: LOG,
  fields: ['item'],
  by: 'builder',
  run(ctx) {
    const v = itemIn(ctx, ctx.payload.item);
    receiverMoves(ctx, v, 'starts it');
    const col = columnOf(v, ctx.who.person);
    if (col !== 'backlog' && col !== 'todo') fail('STALE', 'this item is In Progress already');
    return { result: { item: v.id, state: 'started', column: 'progress' } };
  },
});

// The file at a path of a change, or null.
function fileAt(store, change, path) {
  const root = store.rootOf(change);
  if (!root) return null;
  const e = store.trees.get(root, path);
  return e && typeof e.hash === 'string' && e.hash.startsWith('f_') ? e.hash : null;
}

// Board rule 4: the result is what the receiver hands in, and nothing else of
// the receiver is ever opened to the giver.
function resultOf(ctx, r) {
  if (!isMap(r)) fail('USAGE', 'the result names the contents or the files of a change that you hand in');
  const named = Array.isArray(r.contents) ? r.contents : [];
  const paths = Array.isArray(r.paths) ? r.paths : [];
  if (named.length > MAX_RESULT || paths.length > MAX_RESULT) fail('TOO_BIG', `a result names at most ${MAX_RESULT} contents and ${MAX_RESULT} files`);
  const contents = [];
  for (const b of named) {
    const id = ctx.contentId(b, 'a content of the result');
    if (!contents.includes(id)) contents.push(id);
  }
  let change = null;
  if (r.change !== undefined && r.change !== null) {
    change = idOut(r.change, 'change', 'the change of the result');
    if (!ctx.store.change(change)) fail('UNKNOWN', `there is no change ${change} in this store`);
  }
  if (paths.length && !change) fail('USAGE', 'files of the result are named with the change they are in');
  const seen = new Set();
  for (const path of paths) {
    if (typeof path !== 'string' || !path || seen.has(path)) fail('USAGE', 'a file of the result is a path, named once');
    seen.add(path);
    if (!fileAt(ctx.store, change, path)) fail('UNKNOWN', `"${path.slice(0, 200)}" is not a file of the change ${change}`);
    if (!couldRead(ctx.store, ctx.who.person, { kind: 'file', id: path }, ctx.now)) fail('NOT_ALLOWED', `you may not read "${path.slice(0, 200)}"; a result holds only what you can read yourself`);
  }
  if (!contents.length && !paths.length) fail('USAGE', 'the result names at least one content or one file');
  return { contents, change, paths: [...paths] };
}

defineAct('item-hand', {
  log: LOG,
  fields: ['item', 'result'],
  by: 'builder',
  run(ctx) {
    const v = itemIn(ctx, ctx.payload.item);
    receiverMoves(ctx, v, 'hands it in');
    const result = resultOf(ctx, ctx.payload.result);
    return { result: { item: v.id, state: 'handed', column: 'review', giver: v.holder.giver, ...result } };
  },
});

// ── Items: the giver judges them ─────────────────────────────────────────────

const ownItem = (v) => v.giver === v.receiver;

defineAct('item-accept', {
  log: LOG,
  fields: ['item'],
  by: 'builder',
  run(ctx) {
    const v = itemIn(ctx, ctx.payload.item);
    noGoal(v);
    holderGiver(ctx, v, 'accepts it:');
    // An item of one's own is Done when its builder says so; any other only from In Review.
    const ok = ownItem(v) ? RECEIVER_OPEN.includes(v.state) || v.state === 'handed' : v.state === 'handed';
    if (!ok) fail('STALE', v.state === 'done' ? 'this item is Done already' : `this item is ${v.state}; it is accepted only when its result was handed in`);
    return { result: { item: v.id, state: 'done', column: 'done' } };
  },
});

defineAct('item-return', {
  log: LOG,
  fields: ['item', 'changes'],
  by: 'builder',
  run(ctx) {
    const v = itemIn(ctx, ctx.payload.item);
    noGoal(v);
    holderGiver(ctx, v, 'sends it back:');
    if (ownItem(v)) fail('USAGE', 'an item of your own is not sent back; start it again (orchard item start)');
    if (v.state !== 'handed') fail('STALE', `this item is ${v.state}; only an item In Review is sent back`);
    const changes = reasonOf(ctx, ctx.payload.changes, 'the changes asked for');
    return { result: { item: v.id, state: 'returned', receiver: v.holder.receiver, changes } };
  },
});

defineAct('item-end', {
  log: LOG,
  fields: ['item', 'why', 'yes', 'list'],
  by: 'builder',
  admin: 'item-end',
  run(ctx) {
    const p = ctx.payload;
    const v = itemIn(ctx, p.item);
    noGoal(v);
    holderGiver(ctx, v, 'ends it:');
    if (v.state === 'done') fail('NOT_ALLOWED', 'a Done item is never ended');
    if (!OPEN_STATES.includes(v.state)) fail('STALE', `this item is ${v.state} already`);
    const why = reasonOf(ctx, p.why, 'the reason');
    const below = listCheck(p, openBelow(ctx.store, v.id));
    return {
      result: { item: v.id, state: 'ended', below, result: Boolean(v.result), why },
      about: { item: v.id, by: ctx.who.person, receiver: v.holder.receiver, count: below.length, items: capped(below) },
    };
  },
});

defineAct('item-decline', {
  log: LOG,
  fields: ['item', 'why'],
  by: 'builder',
  admin: 'item-decline',
  run(ctx) {
    const v = itemIn(ctx, ctx.payload.item);
    noGoal(v);
    holderReceiver(ctx, v, 'hands it back:');
    if (ownItem(v) || v.holder.giver === ctx.who.person) fail('USAGE', 'an item of your own is ended, not handed back (orchard item end)');
    if (v.state === 'asked') fail('USAGE', 'a team-mate asked for this item: say no with orchard item agree ITEM no');
    if (!RECEIVER_OPEN.includes(v.state)) fail('STALE', `this item is ${v.state}; it is not handed back`);
    const why = reasonOf(ctx, ctx.payload.why, 'the reason');
    return {
      result: { item: v.id, state: 'declined', giver: v.holder.giver, why },
      about: { item: v.id, by: ctx.who.person, giver: v.holder.giver },
    };
  },
});

defineAct('item-correct', {
  log: LOG,
  fields: ['item', 'text', 'title', 'why'],
  by: 'builder',
  admin: 'item-correct',
  run(ctx) {
    const p = ctx.payload;
    const v = itemIn(ctx, p.item);
    if (v.kind === 'goal') fail('NOT_ALLOWED', 'the words of a goal are never changed; set a new goal in its place (orchard goal replace)');
    holderGiver(ctx, v, 'corrects it:');
    if (v.state === 'declined') fail('USAGE', 'this item was handed back to you; give it again with new words (orchard item give … --again ITEM), or end it');
    if (!OPEN_STATES.includes(v.state)) fail('STALE', `this item is ${v.state}; its words are not corrected any more`);
    const w = wordsOf(ctx, p);
    const why = reasonOf(ctx, p.why, 'the reason');
    const waits = STARTED_STATES.includes(v.state) && !ownItem(v);
    return {
      result: { item: v.id, version: ctx.id, title: w.title, waits, receiver: v.holder.receiver, why },
      about: { item: v.id, by: ctx.who.person, receiver: v.holder.receiver, waits },
    };
  },
});

// ── The read rule "item" (order 80) ──────────────────────────────────────────

// The giver and the receiver (and who holds it for a leaver) read the item and its result; a
// builder in the chain reads the title and the state; nobody else reads anything of it.
function itemRule(ctx, point) {
  if (point.kind !== 'item') return null;
  const v = itemOf(ctx.store, String(point.id ?? ''), ctx.now);
  if (!v) return { deny: 'there is no such item' };
  const part = point.part;
  if (part !== 'words' && part !== 'result' && part !== 'title') return { deny: 'a point of an item names its part: words, result or title' };
  if (takesPart(v, ctx.person)) return { via: 'item' };
  if (part === 'title' && chainPeople(ctx.store, v.id, ctx.now).has(ctx.person)) return { via: 'item-chain' };
  return { deny: part === 'title' ? 'this builder is not in the chain of this item' : 'the content of an item is read only by its giver and its receiver' };
}
addRule('item', itemRule, 80);

// ── The board and the notices (board rules 1 and 9) ───────────────────────

registerBoardSource('items', (store, person, now) => {
  const out = [];
  for (const v of itemsFor(store, person, now)) {
    const column = columnOf(v, person);
    const g = v.holder.giver;
    const r = v.holder.receiver;
    if (column) {
      const atGiver = column === 'review' || column === 'done' ? person === g : v.state === 'declined';
      const waitsOn = column === 'done' ? [] : column === 'review' || atGiver ? [g] : [r];
      const other = person === g ? r : g;
      out.push({ id: cardId('items', v.kind, v.id), kind: v.kind, column, title: `${v.kind}: ${v.title}${belongsText(belongsOf(store, v, now))}`, thing: { kind: v.kind, id: v.id }, date: v.moved, waitsOn, ask: other && other !== person ? [other] : [], point: boardPoint(person, v.id) });
    }
    // A correction that waits for the receiver's yes: a card to do.
    if (v.waiting && person === r && person !== g) {
      out.push({ id: cardId('items', 'correction', v.waiting.id), kind: 'correction', column: 'todo', title: `agree to a correction: ${v.title}`, thing: { kind: 'correction', id: v.waiting.id }, date: v.waiting.at, waitsOn: [r], ask: [g], point: boardPoint(person, v.waiting.id) });
    }
  }
  return out;
});

const told = (what, name, date, by, person) => ({ kind: 'to-know', what, name, date, ask: by && by !== person ? [by] : [], point: boardPoint(person, name) });

registerNoticeSource('items', (store, person, now) => {
  const out = [];
  for (const v of itemsFor(store, person, now)) {
    const mine = person === v.holder.giver || person === v.holder.receiver;
    if (v.ended && mine && v.ended.by !== person) out.push(told('item-ended', v.id, v.ended.at, v.ended.by, person));
    if (v.declined && person === v.holder.giver && v.declined.by !== person) out.push(told('item-declined', v.id, v.declined.at, v.declined.by, person));
    if (person === v.holder.receiver) {
      for (const x of v.versions) if (x.id !== v.id && x.by !== person && x.state !== 'dropped') out.push(told('item-corrected', x.id, x.at, x.by, person));
    }
  }
  // A goal closed or replaced: everyone in its chain is told (ending rules 7 and 8).
  for (const g of allItems(store)) {
    if (g.kind !== 'goal' || !g.closed || g.closed.by === person) continue;
    const inChain = chainPeople(store, g.id, now).has(person) || (g.replacedBy && chainPeople(store, g.replacedBy, now).has(person));
    if (inChain) out.push(told(g.closed.how === 'replaced' ? 'goal-replaced' : 'goal-closed', g.id, g.closed.at, g.closed.by, person));
  }
  return out;
});

// ── Asks ─────────────────────────────────────────────────────────────────────

function needPerson(ctx) {
  if (typeof ctx.person !== 'string' || !ctx.person) fail('NOT_ALLOWED', 'this key belongs to no person; items are read by a builder');
  return ctx.person;
}

// The refusal is written into the access log, then the item is "not there" for the asker.
function refuseQuietly(ctx, point) {
  try {
    ctx.read(point);
  } catch (err) {
    void err;
  }
}

// Reads a point of an item through the one read check; to whoever may not read it, the item
// is not there (they do not learn that it exists).
function see(ctx, v, id, part) {
  const point = { kind: 'item', id, part };
  if (!v || !ctx.may(point)) {
    if (v) refuseQuietly(ctx, point);
    fail('UNKNOWN', `there is no item ${id} for you`);
  }
  ctx.read(point);
}

// A text of the item (its words, a reason, the changes asked for), or null when it is hidden
// or not in this store.
function textOf(store, id) {
  if (!id || grayOf(store, id)) return null;
  const size = store.content.sizeOf(id);
  if (size === null || size === undefined || size > MAX_SHOWN) return null;
  const bytes = store.content.get(id);
  return bytes ? Buffer.from(bytes).toString('utf8') : null;
}

const rowOf = (v, person) => ({
  id: v.id,
  kind: v.kind,
  title: v.title,
  state: v.state,
  column: columnOf(v, person),
  giver: v.holder.giver,
  receiver: v.holder.receiver,
  gaveFirst: v.giver,
  receivedFirst: v.receiver,
  above: v.above,
  date: v.moved,
  created: v.created,
  waiting: v.waiting ? v.waiting.id : null,
});

defineAsk('item.list', {
  by: 'builder',
  run(ctx, args) {
    const me = needPerson(ctx);
    const all = args.all === true;
    const list = itemsFor(ctx.store, me, ctx.now).filter((v) => all || OPEN_STATES.includes(v.state) || v.state === 'done' || v.state === 'met');
    const points = list.map((v) => ({ kind: 'item', id: v.id, part: 'title' }));
    const kept = new Set(ctx.filter(points).map((pt) => pt.id));
    return { person: me, items: list.filter((v) => kept.has(v.id)).map((v) => ({ ...rowOf(v, me), about: belongsOf(ctx.store, v, ctx.now) })) };
  },
});

// The contents of every result handed in for an item, with the files of a change resolved.
function resultOut(store, r) {
  return {
    id: r.id,
    by: r.by,
    at: r.at,
    contents: r.contents.map((id) => ({ id, size: store.content.sizeOf(id) ?? null })),
    change: r.change,
    paths: r.paths.map((path) => ({ path, content: r.change ? fileAt(store, r.change, path) : null })),
  };
}

defineAsk('item.show', {
  by: 'builder',
  run(ctx, args) {
    const me = needPerson(ctx);
    const id = idOut(args.item, 'record', 'the item');
    const v = itemOf(ctx.store, id, ctx.now);
    see(ctx, v, id, 'words');
    const store = ctx.store;
    const results = v.results.map((r) => resultOut(store, r));
    if (results.length) ctx.read({ kind: 'item', id, part: 'result' });
    let content = null;
    if (args.content !== undefined && args.content !== null) {
      const cid = idOut(args.content, 'content', 'the content');
      const handed = new Set();
      for (const r of results) {
        for (const c of r.contents) handed.add(c.id);
        for (const f of r.paths) if (f.content) handed.add(f.content);
      }
      // Only what was handed in as the result is opened, never another file of the receiver.
      if (!handed.has(cid)) fail('UNKNOWN', `the content ${cid} is not part of the result of this item`);
      if (grayOf(store, cid)) fail('HIDDEN_CONTENT', `the content ${cid} was hidden in this store`);
      const size = store.content.sizeOf(cid);
      const text = textOf(store, cid);
      content = { id: cid, size: size ?? null, text, shown: text !== null };
    }
    const why = (x) => (x ? textOf(store, x) : null);
    return {
      ...rowOf(v, me),
      how: v.how,
      firstAbove: v.firstAbove,
      movedFrom: v.movedFrom,
      replaces: v.replaces,
      replacedBy: v.replacedBy,
      again: v.again,
      againBy: v.againBy,
      takenOver: { giver: v.takenOver.giver, receiver: v.takenOver.receiver },
      words: textOf(store, v.words),
      version: v.version,
      versions: v.versions.map((x) => ({ id: x.id, title: x.title, text: textOf(store, x.content), by: x.by, at: x.at, state: x.state, why: why(x.why), answer: x.answer ? x.answer.answer : null })),
      result: results.length ? results[results.length - 1] : null,
      results: results.length,
      returns: v.returns.map((x) => ({ id: x.id, by: x.by, at: x.at, changes: why(x.changes) })),
      ended: v.ended ? { by: v.ended.by, at: v.ended.at, why: why(v.ended.why), from: v.ended.from, result: v.ended.result } : null,
      declined: v.declined ? { by: v.declined.by, at: v.declined.at, why: why(v.declined.why) } : null,
      closed: v.closed ? { how: v.closed.how, by: v.closed.by, at: v.closed.at, why: why(v.closed.why) } : null,
      agreed: v.agreed ? { answer: v.agreed.answer, by: v.agreed.by, at: v.agreed.at } : null,
      events: v.events.map((x) => ({ id: x.id, what: x.what, by: x.by, at: x.at })),
      about: belongsOf(store, v, ctx.now) || {},
      content,
    };
  },
});

defineAsk('item.chain', {
  by: 'builder',
  run(ctx, args) {
    needPerson(ctx);
    const id = idOut(args.item, 'record', 'the item');
    const v = itemOf(ctx.store, id, ctx.now);
    see(ctx, v, id, 'title');
    const { up, down } = chainOf(ctx.store, id);
    const rows = [...up.map((x, i) => ({ id: x, depth: -(i + 1) })).reverse(), ...down];
    const kept = new Set(ctx.filter(rows.map((r) => ({ kind: 'item', id: r.id, part: 'title' }))).map((pt) => pt.id));
    const show = (x, depth) => {
      const it = itemOf(ctx.store, x, ctx.now);
      return it ? { id: it.id, kind: it.kind, title: it.title, state: it.state, above: it.above, depth } : null;
    };
    const open = new Set(openBelow(ctx.store, id));
    return {
      item: show(id, 0),
      up: rows.filter((r) => r.depth < 0 && kept.has(r.id)).map((r) => show(r.id, r.depth)).filter(Boolean),
      down: rows.filter((r) => r.depth > 0 && kept.has(r.id)).map((r) => show(r.id, r.depth)).filter(Boolean),
      openBelow: [...open].filter((x) => kept.has(x)),
    };
  },
});
