// The commands of the To-do board and the approvals:
//   todo list, todo show, todo seen, todo count
//   approval list, approval show, approval decide
// Each reads through the server (env.ask, the one read check) or sends a signed act
// (env.act). Each shows the asker's own board only.

import { fail } from '../../base/errors.mjs';
import { idToBytes, isId } from '../../base/hash.mjs';
import { proposalOf } from '../../truth/proposals.mjs';
import { REASON, WHO, arg, day, idBytes, opt, readableFor, startsFileLines, startsOf, table, textId } from './kit.mjs';

const COLUMN_NAMES = ['backlog', 'todo', 'progress', 'review', 'done'];
const COLUMN_TITLES = { backlog: 'Backlog', todo: 'To Do', progress: 'In Progress', review: 'In Review', done: 'Done' };

// How long something has waited, in a few words.
function waited(ms) {
  if (!Number.isSafeInteger(ms) || ms < 0) return '-';
  const hours = Math.floor(ms / 3600000);
  if (hours < 1) return 'under an hour';
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`;
  return `${Math.floor(hours / 24)} days`;
}

const who = (list) => (list && list.length ? list.join(', ') : '-');

// A card about a proposal that starts a line: what a yes lands is said on the card (a vote
// on it would otherwise look like a vote on nothing). Read from the records of this store
// when they are here; else the card stays as the board gave it.
function withStarts(env, card) {
  if (!card || !card.thing || card.thing.kind !== 'proposal') return card;
  try {
    const p = proposalOf(env.store, card.thing.id);
    const s = p && p.state === 'held' ? startsOf(env, p.packet, readableFor(env)) : null;
    return s ? { ...card, starts: s } : card;
  } catch {
    return card;
  }
}

function cardLines(c) {
  const lines = [`${c.id}  ${c.title}`, `  ${c.thing.kind} ${c.thing.id}  since ${day(c.date)}`];
  if (c.starts) lines.push(`  it ${c.starts.says}`);
  if (c.column === 'review' || c.column === 'backlog' || c.column === 'progress') lines.push(`  waited ${waited(c.waitedMs)}, on ${who(c.waitsOn)}`);
  else lines.push(`  ask: ${who(c.ask)}`);
  return lines;
}

const noticeLine = (n) => `${n.id}  ${n.kind}  ${n.what}  ${n.name}  ${day(n.date)}  ask: ${who(n.ask)}`;

function approvalLines(a) {
  return [
    `${a.id}  ${a.title} (${a.kind})  ${a.state}`,
    `  what: ${a.subject.id ?? '-'}${a.subject.version ? `  version ${a.subject.version}` : ''}`,
    `  asked by ${a.by ?? '-'} on ${day(a.asked)}${a.waitedMs !== null ? `, waiting ${waited(a.waitedMs)}` : ''}`,
    `  may decide: ${who(a.deciders)}${a.right ? `, and the holders of the right ${a.right}` : ''}`,
    ...(a.decided ? [`  decided: ${a.decided.answer} by ${a.decided.by ?? a.decided.key} on ${day(a.decided.at)}${a.decided.why ? `  (reason ${a.decided.why})` : ''}`] : []),
    ...(a.due ? [`  due: ${day(a.due)}`] : []),
  ];
}

export const GROUP = { name: 'board', title: 'The To-do board and approvals' };

export const ROWS = [
  {
    name: 'todo list',
    group: 'board',
    summary: 'Show your To-do board: Backlog, To Do, In Progress, In Review, Done, and the notices; what you asked for shows how long it has waited, and on whom.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [],
    options: [opt('column', 'choice', 'show one column only', { choices: [...COLUMN_NAMES] }), opt('notices', 'flag', 'show the notices to know only')],
    run(input, env) {
      if (input.column && input.notices) fail('USAGE', 'give --column or --notices, not both');
      const args = {};
      if (input.column) args.column = input.column;
      if (input.notices) args.notices = true;
      const d = env.ask('board.list', args);
      if (!d || !d.columns) return d;
      return { ...d, columns: Object.fromEntries(Object.entries(d.columns).map(([k, cards]) => [k, Array.isArray(cards) ? cards.map((c) => withStarts(env, c)) : cards])) };
    },
    text: (d) => {
      const lines = [];
      for (const c of COLUMN_NAMES) {
        const cards = d.columns[c] || [];
        if (!cards.length) continue;
        lines.push(`${COLUMN_TITLES[c]} (${cards.length})`);
        for (const card of cards) lines.push(...cardLines(card).map((l) => `  ${l}`));
      }
      if (d.notices.length) {
        lines.push(`To know (${d.notices.length})`);
        for (const n of d.notices) lines.push(`  ${noticeLine(n)}`);
      }
      if (!lines.length) lines.push('Nothing waits for you.');
      if (!d.line) lines.push('(The count line after every command is off for you: orchard todo count on)');
      return lines.join('\n');
    },
  },
  {
    name: 'todo show',
    group: 'board',
    summary: 'Show one entry of your board in full: what it is about, who to ask, and where it stands.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [arg('id', 'the id of the card or notice (r_…), as "orchard todo list" prints it')],
    options: [],
    run(input, env) {
      const d = env.ask('board.show', { id: idBytes(input.id, 'record', 'the id of a card or notice') });
      return d && d.card ? { ...d, card: withStarts(env, d.card) } : d;
    },
    text: (d) => {
      if (d.card) {
        const c = d.card;
        return [`${c.id}  ${COLUMN_TITLES[c.column]}  (${c.kind}, from ${c.source})`, `  ${c.title}`, `  ${c.thing.kind} ${c.thing.id}`, ...(c.starts ? [`  it ${c.starts.says}`, ...startsFileLines(c.starts).map((l) => `  ${l}`)] : []), `  since ${day(c.date)}, waited ${waited(c.waitedMs)}`, `  waits on: ${who(c.waitsOn)}`, `  ask: ${who(c.ask)}`].join('\n');
      }
      const n = d.notice;
      return [`${n.id}  notice ${n.kind}`, `  ${n.what}  ${n.name}`, `  ${day(n.date)}`, `  ask: ${who(n.ask)}`].join('\n');
    },
  },
  {
    name: 'todo seen',
    group: 'board',
    summary: 'Mark a notice that is only "to know" as read, so it leaves your board. A thing you must still do stays until you did it.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [arg('notice', 'the id of the notice (r_…), as "orchard todo list" prints it')],
    options: [],
    run(input, env) {
      const notice = idBytes(input.notice, 'record', 'the id of a notice');
      const shown = env.ask('board.show', { id: notice });
      if (shown.card) return { notice: input.notice, stays: true, marked: null };
      const done = env.act('notice-seen', { notice });
      return { notice: input.notice, stays: false, marked: done.id };
    },
    text: (d) => (d.stays ? `${d.notice} is a thing to do: it stays on your board until it is handled.` : `Marked ${d.notice} as seen (${d.marked}).`),
  },
  {
    name: 'todo count',
    group: 'board',
    summary: 'Switch the one short line that every command prints when something waits for you on or off, for yourself; with no word, show the count.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [arg('switch', 'on or off (leave it out to see the count and whether the line is on)', { need: false })],
    options: [],
    run(input, env) {
      if (input.switch === undefined || input.switch === null) return { switched: false, ...env.ask('board.count', {}) };
      if (input.switch !== 'on' && input.switch !== 'off') fail('USAGE', 'the count line is switched "on" or "off"');
      const done = env.act('notice-line', { on: input.switch === 'on' });
      return { switched: true, line: input.switch === 'on', id: done.id };
    },
    text: (d) =>
      d.switched
        ? `The count line is ${d.line ? 'on' : 'off'} for you now (${d.id}).`
        : `${d.total} ${d.total === 1 ? 'thing waits' : 'things wait'} for you: ${d.todo} to do, ${d.toKnow} to know. The count line is ${d.line ? 'on' : 'off'}.`,
  },
  {
    name: 'approval list',
    group: 'board',
    summary: 'See the approvals that wait for your decision, so nothing waits unseen.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('approval.list', {});
    },
    text: (d) =>
      d.approvals.length
        ? table(
            ['approval', 'kind', 'what', 'asked by', 'since', 'waiting'],
            d.approvals.map((a) => [a.id, a.kind, a.title, a.by ?? '-', day(a.asked), waited(a.waitedMs)]),
          ).join('\n')
        : 'No approval waits for your decision.',
  },
  {
    name: 'approval show',
    group: 'board',
    summary: 'See one approval: what exactly is to be approved (its id and exact version), who may decide, and what was decided.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [arg('approval', 'the id of the approval (r_…)')],
    options: [],
    run(input, env) {
      return env.ask('approval.show', { approval: idBytes(input.approval, 'record', 'the id of an approval') });
    },
    text: (d) => [...approvalLines(d), ...(d.mayDecide ? [`  You may decide it: orchard approval decide ${d.id} yes|no --reason "…"`] : [])].join('\n'),
  },
  {
    name: 'approval ask',
    group: 'board',
    summary: 'Ask for an approval of a thing by its id: named persons, or the holders of a named right, may then say yes or no. Nobody decides their own.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [arg('what', 'what the approval is for, in one short word (such as budget or release)'), arg('subject', 'the id of the thing it is about (a change, a content, a record)')],
    options: [
      opt('decider', 'list', 'the person word of someone who may decide (give it once for each)'),
      opt('holders', 'text', 'a right: every person who holds it may decide as well'),
      opt('version', 'text', 'the id of the exact version of the thing, when it has versions'),
      { ...REASON, need: true },
    ],
    run(input, env) {
      if (!isId(input.subject)) fail('BAD_ID', 'the thing is named by its id; copy it from the command that printed it');
      if (input.version !== undefined && !isId(input.version)) fail('BAD_ID', 'the exact version is named by an id');
      const why = textId(env, input.reason, 'the reason of the approval', { min: 3 });
      const done = env.act('approval-ask', {
        what: input.what,
        subject: idToBytes(input.subject),
        version: input.version ? idToBytes(input.version) : null,
        deciders: input.decider || [],
        right: input.holders || null,
        why,
      });
      return { id: done.id, what: input.what, deciders: done.deciders || [] };
    },
    text: (d) => `Asked (${d.id}). It is now on the To-do board of: ${d.deciders.length ? d.deciders.join(', ') : 'those who may decide'}.`,
  },
  {
    name: 'approval decide',
    group: 'board',
    summary: 'Say yes or no to an approval, with your reason. Only a person who may decide can; a no needs a reason; an AI actor\'s key never can.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [arg('approval', 'the id of the approval (r_…)'), arg('answer', 'yes or no')],
    options: [REASON],
    run(input, env) {
      if (input.answer !== 'yes' && input.answer !== 'no') fail('USAGE', 'the answer is "yes" or "no"');
      const approval = idBytes(input.approval, 'record', 'the id of an approval');
      const shown = env.ask('approval.show', { approval });
      if (input.answer === 'no' && (typeof input.reason !== 'string' || !input.reason.trim())) fail('NEEDS_REASON', 'a "no" needs a reason: --reason "what is wrong"');
      const why = typeof input.reason === 'string' && input.reason.trim() ? textId(env, input.reason, 'the reason of the decision', { min: 3 }) : null;
      const done = env.act('approval-decide', { log: shown.log, approval, answer: input.answer, why });
      return { id: done.id, approval: input.approval, kind: shown.kind, answer: input.answer };
    },
    text: (d) => `Decided ${d.answer} on ${d.approval} (${d.kind}); the decision is ${d.id}.`,
  },
];
