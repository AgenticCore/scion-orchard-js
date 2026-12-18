// The commands of goals and items: work given down the reporting line:
//   goal set, goal close, goal replace
//   item add, item give, item ask, item agree, item plan, item start, item hand,
//   item accept, item return, item end, item decline, item correct
//   item list, item show, item chain
// The words of an item are typed text: they are kept as a content and named by its id. The
// first line of the words is the title: everyone in the chain of the item sees it.
// A row that ends several items (item end, goal close --dropped) shows the open items below
// first and acts only with --yes; the act then carries the ids of that list, and the door
// refuses when the list changed meanwhile.

import { fail } from '../../base/errors.mjs';
import { titleFrom } from '../../truth/items.mjs';
import { REASON, WHO, YES, arg, day, idBytes, opt, table, textId } from './kit.mjs';

const NEED_REASON = { ...REASON, need: true };
const ITEM = arg('item', 'the id of the item (r_…), as "orchard item list" shows it');
const GOAL = arg('goal', 'the id of the goal (r_…), as "orchard item list" shows it');
const TO = arg('to', 'the person word of the builder who receives it');
const WORDS = arg('words', 'what is wanted (put it in quotes). The first line is the title, at most 80 characters: everyone in the chain of the item sees it', { many: true });
const ABOVE = opt('above', 'text', 'the item (r_…) this one comes from: one given to you, one of your own, or your goal');
const MET = opt('met', 'flag', 'the goal was met: nothing ends; each giver below is told');
const DROPPED = opt('dropped', 'flag', 'the goal is dropped: its open items end too, after your yes to the list');

const list = (l) => (l && l.length ? l.join(', ') : '-');
const wordsOf = (input) => (Array.isArray(input.words) ? input.words.join(' ') : String(input.words ?? ''));

// The words as a content, and the title beside it.
function wordsIn(env, input, what) {
  const text = wordsOf(input);
  const title = titleFrom(text);
  if (!title) fail('USAGE', `${what} are needed: say what is wanted`);
  return { text: textId(env, text, what, { max: 4000 }), title };
}

const aboveOf = (input) => (input.above ? idBytes(input.above, 'record', 'an item id') : null);

// The open items below, as the chain shows them (title and state only).
function openBelowOf(env, id) {
  const chain = env.ask('item.chain', { item: idBytes(id, 'record', 'an item id') });
  const byId = new Map(chain.down.map((r) => [r.id, r]));
  return chain.openBelow.map((x) => byId.get(x) || { id: x, title: '-', state: '-' });
}

const shownList = (rows) => table(['item', 'state', 'title'], rows.map((r) => [r.id, r.state, r.title]));

const ROW = { store: 'write', key: true };

export const GROUP = { name: 'items', title: 'Goals and items' };

export const ROWS = [
  {
    ...ROW,
    name: 'goal set',
    group: 'items',
    summary: 'Set a goal at the top: the owner for the whole company, or a Director for their part. Every item below keeps a link up to it.',
    who: 'the owner, or a Director for their part',
    args: [WORDS],
    options: [],
    run(input, env) {
      const w = wordsIn(env, input, 'the words of the goal');
      return env.act('goal-set', { text: w.text, title: w.title, about: {} });
    },
    text: (d) => `Set the goal ${d.goal}: ${d.title}`,
  },
  {
    ...ROW,
    name: 'goal close',
    group: 'items',
    summary: 'Close a goal you set, as met or as dropped, with your reason. A dropped goal ends its open items after you said yes to the list.',
    who: 'the builder who set the goal (when they left, their manager; a goal of the owner: only the owner)',
    args: [GOAL],
    options: [MET, DROPPED, NEED_REASON, YES],
    run(input, env) {
      if (Boolean(input.met) === Boolean(input.dropped)) fail('USAGE', 'say how the goal ends: --met or --dropped');
      const how = input.met ? 'met' : 'dropped';
      const below = how === 'dropped' ? openBelowOf(env, input.goal) : [];
      if (below.length && !input.yes) return { shown: true, goal: input.goal, how, below };
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      const out = env.act('goal-close', { goal: idBytes(input.goal, 'record', 'a goal id'), how, why, yes: below.length > 0, list: below.map((r) => idBytes(r.id, 'record', 'an item id')) });
      return { ...out, shown: false, below };
    },
    text: (d) => {
      if (d.shown) return [`Dropping the goal ${d.goal} ends these ${d.below.length} open item(s) below it, with the same reason (Done items stay Done):`, ...shownList(d.below), 'Run the command again with --yes to close it.'].join('\n');
      return d.how === 'met' ? `Closed the goal ${d.goal} as met. Nothing ended; each giver of an open item below is told.` : `Closed the goal ${d.goal} as dropped; ${d.ended.length} open item(s) below ended.`;
    },
  },
  {
    ...ROW,
    name: 'goal replace',
    group: 'items',
    summary: 'Set a new goal in place of an old one. The words of a goal are never changed; the old one stays readable, with a link.',
    who: 'the builder who set the goal (when they left, their manager; a goal of the owner: only the owner)',
    args: [GOAL, WORDS],
    options: [NEED_REASON],
    run(input, env) {
      const w = wordsIn(env, input, 'the words of the new goal');
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('goal-replace', { goal: idBytes(input.goal, 'record', 'a goal id'), text: w.text, title: w.title, why });
    },
    text: (d) => `Set the goal ${d.goal} in place of ${d.replaces} (closed as replaced, still readable). ${d.moved.length} open item(s) moved under the new goal.`,
  },
  {
    ...ROW,
    name: 'item add',
    group: 'items',
    summary: 'Add an item of your own to your board: what is wanted and why.',
    who: WHO.builder,
    args: [WORDS],
    options: [ABOVE],
    run(input, env) {
      const above = aboveOf(input);
      const w = wordsIn(env, input, 'the words of the item');
      return env.act('item-add', { text: w.text, title: w.title, above, about: {} });
    },
    text: (d) => `Added the item ${d.item} to your Backlog: ${d.title}`,
  },
  {
    ...ROW,
    name: 'item give',
    group: 'items',
    summary: 'Give an item to a builder who reports to you directly; it lands in their Backlog. Its first line (the title) is seen by everyone in the chain.',
    who: 'a builder, to a builder who reports to them directly',
    args: [TO, WORDS],
    options: [ABOVE, opt('again', 'text', 'an item (r_…) that was handed back to you: this gives it again, with a link to the old one')],
    run(input, env) {
      const above = aboveOf(input);
      const again = input.again ? idBytes(input.again, 'record', 'an item id') : null;
      const w = wordsIn(env, input, 'the words of the item');
      return env.act('item-give', { text: w.text, title: w.title, to: input.to, above, again, about: {} });
    },
    text: (d) => `Gave the item ${d.item} to ${d.receiver}; it is in their Backlog: ${d.title}${d.again ? ` (given again in place of ${d.again})` : ''}`,
  },
  {
    ...ROW,
    name: 'item ask',
    group: 'items',
    summary: 'Ask a builder of your own team to take an item. It does nothing until they say yes. Its first line is seen by everyone in the chain.',
    who: 'a builder, to a builder of the same team',
    args: [TO, WORDS],
    options: [ABOVE],
    run(input, env) {
      const above = aboveOf(input);
      const w = wordsIn(env, input, 'the words of the item');
      return env.act('item-ask', { text: w.text, title: w.title, to: input.to, above, about: {} });
    },
    text: (d) => `Asked ${d.receiver} to take the item ${d.item}; it does nothing until they say yes: ${d.title}`,
  },
  {
    ...ROW,
    name: 'item agree',
    group: 'items',
    summary: 'Say yes or no to an item a team-mate asked you to take, or to a correction of an item you work on.',
    who: 'the receiver of the item',
    args: [ITEM, arg('answer', 'yes or no')],
    options: [],
    run(input, env) {
      if (input.answer !== 'yes' && input.answer !== 'no') fail('USAGE', 'the answer is yes or no');
      const item = idBytes(input.item, 'record', 'an item id');
      const s = env.ask('item.show', { item });
      let correction = null;
      if (s.state !== 'asked') {
        if (!s.waiting) fail('STALE', 'this item waits for no yes of yours');
        correction = idBytes(s.waiting, 'record', 'a correction id');
      }
      return env.act('item-agree', { item, answer: input.answer, correction });
    },
    text: (d) => {
      if (d.correction) return d.answer === 'yes' ? `The correction ${d.correction} of ${d.item} counts from now on.` : `You said no to the correction ${d.correction}; the old words of ${d.item} still count.`;
      return d.answer === 'yes' ? `You took the item ${d.item}; it is in your Backlog.` : `You said no to the item ${d.item}.`;
    },
  },
  {
    ...ROW,
    name: 'item plan',
    group: 'items',
    summary: 'Move an item from Backlog to To Do: you plan to do it next.',
    who: 'the receiver of the item',
    args: [ITEM],
    options: [],
    run(input, env) {
      return env.act('item-plan', { item: idBytes(input.item, 'record', 'an item id') });
    },
    text: (d) => `The item ${d.item} is in To Do.`,
  },
  {
    ...ROW,
    name: 'item start',
    group: 'items',
    summary: 'Take an item into work: it moves to In Progress on your board.',
    who: 'the receiver of the item',
    args: [ITEM],
    options: [],
    run(input, env) {
      return env.act('item-start', { item: idBytes(input.item, 'record', 'an item id') });
    },
    text: (d) => `The item ${d.item} is In Progress.`,
  },
  {
    ...ROW,
    name: 'item hand',
    group: 'items',
    summary: 'Hand the result of an item back to its giver. It is In Review with the giver; only what you name here is opened to them.',
    who: 'the receiver of the item',
    args: [ITEM],
    options: [
      opt('content', 'list', 'a content id (f_…) you hand in as the result (give it once for each)'),
      opt('change', 'text', 'the change (c_…) the files of the result are in'),
      opt('result-file', 'list', 'the path of a file of that change you hand in as the result (give it once for each)'),
    ],
    run(input, env) {
      const contents = (input.content || []).map((c) => idBytes(c, 'content', 'a content id'));
      const change = input.change ? idBytes(input.change, 'change', 'a change id') : null;
      return env.act('item-hand', { item: idBytes(input.item, 'record', 'an item id'), result: { contents, change, paths: [...(input['result-file'] || [])] } });
    },
    text: (d) => `Handed in the result of ${d.item} (${d.contents.length} content(s), ${d.paths.length} file(s)); it is In Review with ${d.giver}.`,
  },
  {
    ...ROW,
    name: 'item accept',
    group: 'items',
    summary: 'Accept the result of an item you gave. Only then is it Done.',
    who: 'the giver of the item',
    args: [ITEM],
    options: [],
    run(input, env) {
      return env.act('item-accept', { item: idBytes(input.item, 'record', 'an item id') });
    },
    text: (d) => `The item ${d.item} is Done.`,
  },
  {
    ...ROW,
    name: 'item return',
    group: 'items',
    summary: 'Send an item back to its receiver and name the changes you ask for.',
    who: 'the giver of the item',
    args: [ITEM, arg('changes', 'the changes you ask for (put them in quotes)', { many: true })],
    options: [],
    run(input, env) {
      const text = Array.isArray(input.changes) ? input.changes.join(' ') : String(input.changes ?? '');
      const changes = textId(env, text, 'the changes asked for', { min: 3 });
      return env.act('item-return', { item: idBytes(input.item, 'record', 'an item id'), changes });
    },
    text: (d) => `Sent the item ${d.item} back to ${d.receiver} with the changes you asked for.`,
  },
  {
    ...ROW,
    name: 'item end',
    group: 'items',
    summary: 'As the giver, end an item before it is Done, with your reason. Nothing is erased; the open items below it end too, after you said yes to the list.',
    who: 'the giver of the item (or who took over a leaver\'s items)',
    args: [ITEM],
    options: [NEED_REASON, YES],
    run(input, env) {
      const below = openBelowOf(env, input.item);
      if (below.length && !input.yes) return { shown: true, item: input.item, below };
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      const out = env.act('item-end', { item: idBytes(input.item, 'record', 'an item id'), why, yes: below.length > 0, list: below.map((r) => idBytes(r.id, 'record', 'an item id')) });
      return { ...out, shown: false };
    },
    text: (d) => {
      if (d.shown) return [`Ending ${d.item} also ends these ${d.below.length} open item(s) below it, with the same reason (Done items stay Done):`, ...shownList(d.below), 'Run the command again with --yes to end them.'].join('\n');
      return `Ended the item ${d.item}${d.below.length ? ` and ${d.below.length} open item(s) below it` : ''}. Nothing is erased${d.result ? '; the result handed in stays readable' : ''}.`;
    },
  },
  {
    ...ROW,
    name: 'item decline',
    group: 'items',
    summary: 'Hand an item back to the person who gave it, with your reason, instead of a flat no. The giver then decides what happens.',
    who: 'the receiver of the item',
    args: [ITEM],
    options: [NEED_REASON],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('item-decline', { item: idBytes(input.item, 'record', 'an item id'), why });
    },
    text: (d) => `Handed the item ${d.item} back to ${d.giver}, with your reason. It is in their Backlog.`,
  },
  {
    ...ROW,
    name: 'item correct',
    group: 'items',
    summary: 'As the giver, correct the words of an item. The old words stay readable; once work has started, the receiver must say yes first.',
    who: 'the giver of the item (or who took over a leaver\'s items)',
    args: [ITEM, WORDS],
    options: [NEED_REASON],
    run(input, env) {
      const w = wordsIn(env, input, 'the new words of the item');
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('item-correct', { item: idBytes(input.item, 'record', 'an item id'), text: w.text, title: w.title, why });
    },
    text: (d) => (d.waits ? `Corrected ${d.item} (${d.version}); the work has started, so the new words count only after ${d.receiver} says yes (orchard item agree).` : `Corrected ${d.item} (${d.version}); the new words count now and ${d.receiver} is told.`),
  },
  {
    ...ROW,
    name: 'item list',
    group: 'items',
    summary: 'See the items you gave and the items given to you, with their state; with --all also the ones taken back, handed back or closed.',
    who: WHO.builder,
    args: [],
    options: [opt('all', 'flag', 'also the items that were ended, handed back, refused or closed')],
    run(input, env) {
      return env.ask('item.list', input.all ? { all: true } : {});
    },
    text: (d) => (d.items.length ? table(['item', 'kind', 'state', 'column', 'giver', 'receiver', 'since', 'belongs to', 'title'], d.items.map((x) => [x.id, x.kind, `${x.state}${x.waiting ? ' (a correction waits)' : ''}`, x.column ?? '-', x.giver, x.receiver, day(x.date), x.about ? `${x.about.playbook} v${x.about.version}${x.about.phase ? ` ${x.about.phase}` : ''}` : '-', x.title])).join('\n') : 'No item yet: orchard item add "what is wanted"'),
  },
  {
    ...ROW,
    name: 'item show',
    group: 'items',
    summary: 'See one item: what is wanted, who gave it, for whom, and the result that came back.',
    who: 'the giver or the receiver of the item',
    args: [ITEM, arg('content', 'a content id (f_…) of the result to read', { need: false })],
    options: [],
    run(input, env) {
      const args = { item: idBytes(input.item, 'record', 'an item id') };
      if (input.content) args.content = idBytes(input.content, 'content', 'a content id');
      return env.ask('item.show', args);
    },
    text: (d) => {
      const lines = [`${d.id}  ${d.kind}  ${d.state}${d.column ? ` (${d.column})` : ''}`, `  title: ${d.title}`, `  giver: ${d.giver}${d.gaveFirst !== d.giver ? ` (for ${d.gaveFirst}, who left)` : ''}; receiver: ${d.receiver}${d.receivedFirst !== d.receiver ? ` (for ${d.receivedFirst}, who left)` : ''}`];
      if (d.above) lines.push(`  above: ${d.above}${d.movedFrom ? ` (moved from ${d.movedFrom})` : ''}`);
      if (d.about && d.about.run) lines.push(`  belongs to: the Playbook "${d.about.playbook}", version ${d.about.version}${d.about.phase ? `, phase ${d.about.phase}` : ''}${d.about.piece ? `, piece ${d.about.piece}` : ''} (run ${d.about.run})`);
      if (d.replaces) lines.push(`  replaces: ${d.replaces}`);
      if (d.replacedBy) lines.push(`  replaced by: ${d.replacedBy}`);
      if (d.again) lines.push(`  given again in place of: ${d.again}`);
      lines.push('  words:', ...String(d.words ?? '(not shown)').split('\n').map((l) => `    ${l}`));
      for (const v of d.versions.slice(1)) lines.push(`  version ${v.id}  ${day(v.at)}  ${v.state}${v.answer ? ` (${v.answer})` : ''}: ${v.title}`);
      if (d.result) {
        lines.push(`  result (${day(d.result.at)}, by ${d.result.by}):`);
        for (const c of d.result.contents) lines.push(`    ${c.id}${c.size !== null ? `  ${c.size} bytes` : ''}`);
        for (const f of d.result.paths) lines.push(`    ${f.path}  ${f.content ?? '-'}  (change ${d.result.change})`);
      }
      for (const r of d.returns) lines.push(`  sent back ${day(r.at)} by ${r.by}: ${r.changes ?? '-'}`);
      if (d.declined) lines.push(`  handed back ${day(d.declined.at)} by ${d.declined.by}: ${d.declined.why ?? '-'}`);
      if (d.ended) lines.push(`  taken back ${day(d.ended.at)} by ${d.ended.by}: ${d.ended.why ?? '-'}${d.ended.result ? ' (a result was handed in; it stays readable)' : ''}`);
      if (d.closed) lines.push(`  closed as ${d.closed.how} ${day(d.closed.at)} by ${d.closed.by}: ${d.closed.why ?? '-'}`);
      if (d.content) lines.push(`  content ${d.content.id}:`, ...(d.content.shown ? String(d.content.text).split('\n').map((l) => `    ${l}`) : ['    (not shown as text; it is too large or not text)']));
      return lines.join('\n');
    },
  },
  {
    ...ROW,
    name: 'item chain',
    group: 'items',
    summary: 'See the items above and below one item, up to the goal: title and state only, never their content.',
    who: 'a builder in the chain of the item',
    args: [ITEM],
    options: [],
    run(input, env) {
      return env.ask('item.chain', { item: idBytes(input.item, 'record', 'an item id') });
    },
    text: (d) => {
      const pad = (depth) => '  '.repeat(Math.max(0, depth + d.up.length));
      const line = (r) => `${pad(r.depth)}${r.id}  ${r.kind}  ${r.state}  ${r.title}`;
      return [...d.up.map(line), `${line(d.item)}  <- this one`, ...d.down.map(line), `open below: ${list(d.openBelow)}`].join('\n');
    },
  },
];
