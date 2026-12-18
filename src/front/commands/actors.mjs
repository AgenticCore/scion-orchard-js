// The commands of the AI actors and of the builder's signature on an actor's change:
//   actor define, actor add, actor list, actor show, actor off
//   grant give, grant list, grant end, grant check
//   sign list, sign show, sign, sign refuse, sign tries
// Each reads through the server (env.ask, the one read check) or sends a signed act
// (env.act). The acts are in door/actors.mjs and door/actor-change.mjs; the signature and
// the builder's refusal are the one act of every approval, approval-decide, on the approval
// kind "actor-change" (log "offers").
//
// "grant check" is not in the command list of the plan: it is the one command that shows,
// for the key that runs it (also the key of an AI actor), whether a path is read now, through
// the one read check and with a row in the access log.

import { fail } from '../../base/errors.mjs';
import { idToBytes, isId } from '../../base/hash.mjs';
import { REASON, WHO, arg, day, idBytes, opt, short, table, textId } from './kit.mjs';

const ROW = { group: 'actors', store: 'write', key: true };
const ACTOR = arg('actor', 'the AI actor: its key id (y_…), or the name of one of your own actors (such as researcher)');
const CHANGE = arg('change', 'the change the AI actor offered (p_…), as "orchard sign list" shows it');
const ALL = opt('all', 'flag', 'every AI actor of the store, not only yours (the owner, an admin or the auditor)');
const OPTION = opt('option', 'list', 'an option the AI actor offered, in a few words (give it once for each); kept with your decision');

const clock = (ms) => (Number.isSafeInteger(ms) ? `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '-');

// The key id of an actor: as typed, or one of the asker's own actors by its name.
function actorIn(env, text) {
  if (isId(text, 'key')) return text;
  const mine = env.ask('actor.list', {}).actors.filter((a) => a.name === text && !a.off);
  if (mine.length !== 1) fail('UNKNOWN', `you have no AI actor named "${String(text).slice(0, 40)}"; see "orchard actor list", or give its key id (y_…)`);
  return mine[0].id;
}

function actorLines(a) {
  const lines = [`${a.id}  ${a.name}  works for ${a.person ?? '-'}  ${a.state}`];
  if (a.why) lines.push(`  ${a.why}`);
  if (a.state === 'paused' && a.ask) lines.push(`  Ask ${a.ask} to keep it.`);
  lines.push(`  its own side line: ${a.line ?? '-'}`);
  lines.push(a.grant ? `  grant ${a.grant.id} until ${clock(a.grant.until)}: ${scopeWords(a.grant)}` : '  no live grant: it reads nothing and offers nothing');
  return lines;
}

const scopeWords = (g) => (g.folders === null ? 'everything its builder reaches' : [...g.folders, ...g.points].join(', ')) + (g.item ? `; for the item ${short(g.item)}` : '');

// The words kept with a decision: the reason alone, or the reason with the options the actor
// offered, the one picked and the changes asked for, each under its own word.
function decisionText(input) {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  const options = (input.option || []).map((o) => String(o).trim()).filter(Boolean);
  const pick = typeof input.pick === 'string' ? input.pick.trim() : '';
  const asked = typeof input['ask-for'] === 'string' ? input['ask-for'].trim() : '';
  if (!options.length && !pick && !asked) return reason;
  const lines = [];
  if (reason) lines.push(`reason: ${reason}`);
  if (options.length) lines.push('options the actor offered:', ...options.map((o) => `- ${o}`));
  if (pick) lines.push(`picked: ${pick}`);
  if (asked) lines.push(`changes asked for: ${asked}`);
  return lines.join('\n');
}

function showLines(d) {
  const lines = [
    `Change ${d.proposal} by the AI actor "${d.name ?? '-'}" (${short(d.actor)}), who works for ${d.builder ?? '-'}`,
    `  line: ${d.line}   version ${d.version}   state: ${d.state}${d.change ? ` (landed as ${d.change})` : ''}${d.closed ? ` (${d.closed})` : ''}`,
    `  reason of the change: ${d.reason ?? '(not shown)'}`,
    `  the builder's signature: ${d.signature === 'open' ? 'waited for' : d.signature === 'yes' ? 'given' : d.signature === 'no' ? 'refused' : 'this version no longer stands'}`,
  ];
  if (d.votes) lines.push(`  other persons: ${d.votes.yes.length} of ${d.votes.needed} needed said yes${d.votes.no.length ? `; no: ${d.votes.no.join(', ')}` : ''}`);
  if (d.tries) lines.push(`  offers for this piece of work: ${d.tries.used} of ${d.tries.limit}`);
  lines.push(`  files (${d.files.length}${d.left ? `, and ${d.left} you may not read` : ''}):`);
  for (const f of d.files) {
    lines.push(`    ${f.what}  ${f.path}${f.size !== null && f.size !== undefined ? `  ${f.size} bytes` : ''}`);
    if (typeof f.text === 'string') lines.push(...f.text.split('\n').map((l) => `      | ${l}`));
  }
  for (const x of d.decisions) {
    lines.push(`  decided: ${x.answer} by ${x.by ?? '-'} on ${day(x.at)} (version ${x.version}${x.second ? ', a second person' : ''}; record ${x.record})`);
    if (typeof x.text === 'string') lines.push(...x.text.split('\n').map((l) => `      ${l}`));
  }
  if (d.mine && d.state === 'held' && d.signature === 'open') lines.push(`Sign it: orchard sign ${d.proposal}. Say no: orchard sign refuse ${d.proposal} --reason "…"`);
  return lines;
}

export const GROUP = { name: 'actors', title: 'AI actors and the builder\'s signature' };

export const ROWS = [
  {
    ...ROW,
    name: 'actor define',
    summary: 'Make an actor definition, such as "researcher". Each builder gets an own actor from it, and those actors share nothing.',
    who: WHO.ownerOrAdmin,
    args: [arg('name', 'the name of the definition: a short word (small letters, digits, dashes)')],
    options: [REASON],
    run(input, env) {
      const payload = { name: input.name };
      if (input.reason) payload.why = textId(env, input.reason, 'the reason');
      return env.act('actor-define', payload);
    },
    text: (d) => `Made the actor definition "${d.name}" (${d.id}). A builder gets their own actor from it: orchard actor add KEY --as ${d.name}`,
  },
  {
    ...ROW,
    name: 'actor add',
    summary: 'Register an AI actor with its own identity and the builder behind it: you. It has no access of its own; it reads only with a grant from you.',
    who: 'the builder behind the actor: the person the key of the actor answers to',
    args: [arg('key', 'the key id (y_…) of a key of the kind actor that names you as its person (orchard key add --kind actor --person YOU)')],
    options: [opt('as', 'text', 'the actor definition it is made from, such as researcher', { need: true }), REASON],
    run(input, env) {
      const payload = { key: idBytes(input.key, 'key', 'a key id'), def: input.as };
      if (input.reason) payload.why = textId(env, input.reason, 'the reason');
      return env.act('actor-add', payload);
    },
    text: (d) => `Registered the AI actor "${d.name}" (${d.actor}) for ${d.person}. Its own side line is ${d.line}. It reads nothing until you give it a grant: orchard grant give ${d.name}`,
  },
  {
    ...ROW,
    name: 'actor list',
    summary: 'See the AI actors and the builder each works for: yours, or with --all every actor.',
    who: WHO.person,
    args: [],
    options: [ALL],
    run(input, env) {
      return env.ask('actor.list', { all: Boolean(input.all) });
    },
    text: (d) => {
      const defs = d.definitions.length ? `Actor definitions: ${d.definitions.map((x) => x.name).join(', ')}` : 'There is no actor definition yet (orchard actor define).';
      if (!d.actors.length) return `${defs}\n${d.all ? 'No AI actor is registered.' : 'You have no AI actor.'}`;
      return [defs, ...d.actors.flatMap(actorLines)].join('\n');
    },
  },
  {
    ...ROW,
    name: 'actor show',
    summary: 'See one AI actor: its builder, its state, its grants and its own side line.',
    who: 'the builder behind the actor; the owner, an admin or the auditor',
    args: [ACTOR],
    options: [],
    run(input, env) {
      return env.ask('actor.show', { actor: idToBytes(actorIn(env, input.actor), 'key') });
    },
    text: (d) => [...actorLines(d), `  a grant stands at most ${d.minutes} minutes`, ...(d.grants.length ? ['  the last grants:', ...table(['grant', 'from', 'until', 'state', 'scope'], d.grants.map((g) => [g.id, clock(g.from), clock(g.until), g.live ? 'live' : g.ended ? 'ended' : 'ran out', scopeWords(g)])).map((l) => `    ${l}`)] : [])].join('\n'),
  },
  {
    ...ROW,
    name: 'actor off',
    summary: 'Switch an AI actor off, with a reason. It is also switched off, by itself, when the builder behind it leaves.',
    who: 'the builder behind the actor, the owner or an admin',
    args: [ACTOR],
    options: [{ ...REASON, need: true }],
    run(input, env) {
      const actor = idToBytes(actorIn(env, input.actor), 'key');
      return env.act('actor-off', { actor, why: textId(env, input.reason, 'the reason', { min: 3 }) });
    },
    text: (d) => `Switched off the AI actor "${d.name}" (${d.actor}) of ${d.person}. It reads nothing and offers nothing from now on.`,
  },
  {
    ...ROW,
    name: 'grant give',
    summary: 'Give your AI actor a short-lived grant, so it can work with your access for a limited time and never with more. A new grant ends the one before it.',
    who: 'the builder behind the actor, with their own key',
    args: [ACTOR],
    options: [
      opt('minutes', 'number', 'how long the grant stands (default and most: the rule book, actors.grant_minutes)'),
      opt('scope', 'list', 'only this folder or file of what you reach, such as docs or src/app (give it once for each); without it: everything you reach'),
      opt('exact', 'list', 'one more thing the grant names, as kind:id, such as item:r_… (give it once for each)'),
      opt('item', 'text', 'the item (r_…) this grant is for: the offers of the actor are counted for that piece of work'),
    ],
    run(input, env) {
      const actor = actorIn(env, input.actor);
      const most = env.ask('actor.show', { actor: idToBytes(actor, 'key') }).minutes;
      const minutes = input.minutes === undefined ? most : input.minutes;
      if (!Number.isSafeInteger(minutes) || minutes < 1) fail('USAGE', '--minutes is a whole number of minutes');
      const narrowed = (input.scope && input.scope.length) || (input.exact && input.exact.length);
      const scope = narrowed ? { folders: (input.scope || []).map((f) => String(f).replace(/\/+$/, '')), points: input.exact || [] } : null;
      return env.act('grant-give', { actor: idToBytes(actor, 'key'), until: env.now + minutes * 60000, scope, item: input.item ? idBytes(input.item, 'record', 'an item id') : null });
    },
    text: (d) => `Gave the AI actor "${d.name}" the grant ${d.grant} until ${clock(d.until)}: ${d.scope ? [...d.scope.folders, ...d.scope.points].join(', ') : 'everything you reach'}.${d.ended ? ` The grant before it (${d.ended}) ended.` : ''}`,
  },
  {
    ...ROW,
    name: 'grant list',
    summary: 'See the open grants of your AI actors and when each ends.',
    who: WHO.person,
    args: [],
    options: [ALL, opt('ended', 'flag', 'also the grants that ended or ran out')],
    run(input, env) {
      return env.ask('grant.list', { all: Boolean(input.all), ended: Boolean(input.ended) });
    },
    text: (d) => (d.grants.length ? table(['grant', 'actor', 'builder', 'until', 'state', 'scope'], d.grants.map((g) => [g.id, g.name, g.person, clock(g.until), g.live ? 'live' : g.ended ? 'ended' : 'ran out', scopeWords(g)])).join('\n') : 'No grant is open.'),
  },
  {
    ...ROW,
    name: 'grant end',
    summary: 'End a grant now. The actor reads nothing from that moment.',
    who: 'the builder who gave it, the owner or an admin',
    args: [arg('grant', 'the id of the grant (r_…), as "orchard grant list" shows it')],
    options: [],
    run(input, env) {
      return env.act('grant-end', { grant: idBytes(input.grant, 'record', 'the id of a grant') });
    },
    text: (d) => `Ended the grant ${d.grant}. The AI actor ${d.actor} reads nothing from now on.`,
  },
  {
    ...ROW,
    name: 'grant check',
    summary: 'Ask whether the key that runs this may read a folder or a file now. For the key of an AI actor: only with a live grant, inside it, and never more than its builder. The read is logged.',
    who: WHO.key,
    args: [arg('path', 'a folder (docs/, with the "/") or a file (docs/plan.md)')],
    options: [],
    run(input, env) {
      return env.ask('grant.check', { path: input.path });
    },
    text: (d) => `Yes: "${d.path}" is read (${d.via})${d.actor ? `, as the AI actor ${short(d.actor)} for ${d.person}, under the grant ${d.grant} until ${clock(d.until)}` : ''}.`,
  },
  {
    ...ROW,
    name: 'sign list',
    summary: 'See the changes your AI actors made that wait for your signature.',
    who: WHO.builder,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('sign.list', {});
    },
    text: (d) => (d.changes.length ? [...table(['change', 'actor', 'line', 'version', 'since'], d.changes.map((c) => [c.proposal, c.name ?? short(c.actor), c.line, c.version, day(c.asked)])), 'Look at one: orchard sign show CHANGE'].join('\n') : 'No change of an AI actor waits for your signature.'),
  },
  {
    ...ROW,
    name: 'sign show',
    summary: 'See the final version of a change your AI actor made, before you sign it: its line, its reason, its files, and every decision so far.',
    who: 'the builder behind the actor; another builder who may read a file the change touches',
    args: [CHANGE],
    options: [opt('no-text', 'flag', 'list the files without their text')],
    run(input, env) {
      return env.ask('sign.show', { proposal: idBytes(input.change, 'proposal', 'the id of a change that waits (p_…)'), text: !input['no-text'] });
    },
    text: (d) => showLines(d).join('\n'),
  },
  {
    ...ROW,
    name: 'sign',
    summary: 'Sign a change your AI actor made, so a named person carries it. The signature can hold your reason, the options the actor offered and the one you picked. No actor change lands without it; the code store adds a second person.',
    who: 'the builder behind the actor, with their own key',
    args: [CHANGE],
    options: [REASON, OPTION, opt('pick', 'text', 'the option you picked')],
    run(input, env) {
      const proposal = idBytes(input.change, 'proposal', 'the id of a change that waits (p_…)');
      const shown = env.ask('sign.show', { proposal, text: false });
      if (!shown.mine) fail('NOT_ALLOWED', `this change was made by the AI actor of ${shown.builder}; only that builder signs it. Another person approves it with: orchard vote ${shown.proposal} yes`);
      const payload = { log: 'offers', approval: idToBytes(shown.approval, 'record'), answer: 'yes' };
      const words = decisionText(input);
      if (words) payload.why = textId(env, words, 'the reason of the signature');
      const done = env.act('approval-decide', payload);
      const after = env.ask('sign.show', { proposal, text: false });
      return { id: done.id, proposal: shown.proposal, state: after.state, change: after.change, closed: after.closed, votes: after.votes, line: after.line };
    },
    text: (d) => {
      if (d.state === 'landed') return `Signed (${d.id}). The change landed on "${d.line}" as ${d.change}.`;
      if (d.state === 'held') return `Signed (${d.id}). The change still waits on "${d.line}"${d.votes ? ` for ${Math.max(0, d.votes.needed - d.votes.yes.length)} other person${d.votes.needed - d.votes.yes.length === 1 ? '' : 's'}: your signature alone is not enough here (orchard vote ${d.proposal} yes, by another person)` : ''}.`;
      return `Signed (${d.id}). The change is ${d.state}${d.closed ? `: ${d.closed}` : ''}.`;
    },
  },
  {
    ...ROW,
    name: 'sign refuse',
    summary: 'Say no to a change of an AI actor, with your written reason. The change never lands and stays readable with the decision. The reason reaches the actor only when its builder asks for another try, as a note to read.',
    who: 'the builder behind the actor, alone; in a code store also another person, whose reason goes to that builder',
    args: [CHANGE],
    options: [{ ...REASON, need: true }, opt('ask-for', 'text', 'the changes you ask for'), OPTION, opt('retry', 'flag', 'ask for another try: your reason is handed to the actor at the start of its next session, as a note to read')],
    run(input, env) {
      const proposal = idBytes(input.change, 'proposal', 'the id of a change that waits (p_…)');
      if (typeof input.reason !== 'string' || [...input.reason.trim()].length < 3) fail('NEEDS_REASON', 'a refusal needs a written reason, in at least 3 characters');
      const shown = env.ask('sign.show', { proposal, text: false });
      const approval = idToBytes(shown.approval, 'record');
      const why = textId(env, decisionText(input), 'the written reason of the refusal', { min: 3 });
      if (!shown.mine) {
        if (input.retry) fail('USAGE', '--retry is for the builder behind the actor: only they pass a reason on');
        const done = env.act('offer-refuse', { approval, why });
        return { id: done.id, proposal: shown.proposal, state: done.state, second: true, to: done.to, passed: false };
      }
      const done = env.act('approval-decide', { log: 'offers', approval, answer: 'no', why });
      let passed = false;
      if (input.retry) {
        env.act('offer-note', { refusal: idToBytes(done.id, 'record') });
        passed = true;
      }
      const after = env.ask('sign.show', { proposal, text: false });
      return { id: done.id, proposal: shown.proposal, state: after.state, second: false, to: null, passed };
    },
    text: (d) => {
      const head = `Refused (${d.id}). The change ${d.proposal} is ${d.state === 'rejected' ? 'closed and never lands' : d.state}; it stays readable: orchard sign show ${d.proposal}`;
      if (d.second) return `${head}\nYour reason goes to ${d.to}, the builder behind the actor, and not to the actor.`;
      return `${head}\n${d.passed ? 'Your reason is handed to the actor at the start of its next session, as a note to read.' : 'The actor does not get your reason. To ask for another try: orchard sign tries ACTOR --pass-on ' + d.id}`;
    },
  },
  {
    ...ROW,
    name: 'sign tries',
    summary: 'See the tries of your AI actor for a piece of work; lower the number of tries it gets, allow one more try with a reason, or pass the reason of a refusal on to it. The owner sets the usual number in the rule book (3 to start).',
    who: 'the builder behind the actor, with their own key',
    args: [ACTOR],
    options: [
      opt('tries', 'number', 'the number of tries your actor gets for one piece of work from now on: 1 to the number of the rule book (actors.offers)'),
      opt('more', 'flag', 'allow one more try for one piece of work whose tries are used up (with --reason)'),
      opt('work', 'text', 'the piece of work: the id of the item, or of the grant (r_…); default: that of the live grant'),
      opt('pass-on', 'text', 'the record of a refusal (r_…), as "orchard sign show" shows it: its reason is handed to the actor at the start of its next session, as a note to read'),
      REASON,
    ],
    run(input, env) {
      const actorId = actorIn(env, input.actor);
      const actor = idToBytes(actorId, 'key');
      const asked = [input.tries !== undefined, Boolean(input.more), Boolean(input['pass-on'])].filter(Boolean).length;
      if (asked > 1) fail('USAGE', 'give one of --tries, --more or --pass-on');
      if (input.tries !== undefined) {
        const payload = { actor, limit: input.tries };
        if (input.reason) payload.why = textId(env, input.reason, 'the reason');
        const done = env.act('offer-limit', payload);
        return { did: 'limit', ...done };
      }
      if (input['pass-on']) {
        const done = env.act('offer-note', { refusal: idBytes(input['pass-on'], 'record', 'the record of a refusal') });
        return { did: 'note', ...done };
      }
      const args = { actor };
      if (input.work) args.work = idBytes(input.work, 'record', 'the id of an item or a grant');
      const seen = env.ask('sign.tries', args);
      if (!input.more) return { did: 'show', ...seen };
      if (!seen.work) fail('USAGE', 'name the piece of work: --work ID (the id of the item, or of the grant; "orchard sign show CHANGE" names it)');
      const why = textId(env, input.reason, 'the reason for one more try', { min: 3 });
      const done = env.act('offer-more', { actor, work: idToBytes(seen.work, 'record'), why });
      return { did: 'more', ...done };
    },
    text: (d) => {
      if (d.did === 'limit') return `The AI actor "${d.name}" gets ${d.limit} tr${d.limit === 1 ? 'y' : 'ies'} for one piece of work from now on (the rule book says ${d.base}).`;
      if (d.did === 'note') return `The reason of the refusal ${d.refusal} is handed to the actor ${short(d.actor)} at the start of its next session, as a note to read.`;
      if (d.did === 'more') return `Allowed one more try for the piece of work ${d.work}: the AI actor "${d.name}" used ${d.used} of ${d.limit} now.`;
      const head = `The AI actor "${d.name}": ${d.lowered ? `${d.lowered} tries for one piece of work (you lowered it; the rule book says ${d.base})` : `${d.base} tries for one piece of work (the rule book)`}.`;
      if (!d.work) return `${head}\nIt has no live grant, so no piece of work is open now; name one with --work ID.`;
      return [head, `Piece of work ${d.work}: ${d.used} of ${d.limit} tries used${d.more ? ` (${d.more} more allowed by you)` : ''}.`, ...d.offers.map((o) => `  ${o.proposal}  ${o.line}  ${day(o.opened)}  ${o.state}`)].join('\n');
    },
  },
];
