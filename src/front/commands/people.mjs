// The commands of the builders, the teams and who reports to whom:
//   builder add, builder list, builder show, builder off, builder on
//   team add, team list, team member
//   tree show, tree propose, tree gaps, tree top
//   hr fact, hr view
// A person's name, e-mail address and handle are typed only on "builder add" (--name,
// --email, --handle): they become the person card, a content, and no record holds them.
// (tree top is the command of the act top-set: the owner names the top of the tree.)

import { fail } from '../../base/errors.mjs';
import { idToBytes } from '../../base/hash.mjs';
import { stageBytes } from '../../door/intake.mjs';
import { encodeCard } from '../../truth/card.mjs';
import { HR_FACTS } from '../../truth/people.mjs';
import { registerOf } from '../../truth/registry.mjs';
import { ALSO, REASON, WHO, arg, day, idBytes, opt, table, textId } from './kit.mjs';

const NEED_REASON = { ...REASON, need: true };
const FUNCTION = opt('function', 'text', 'the function of the builder, a short word such as video-editor (function, role and persona are one thing)');
const TEAM = opt('team', 'text', 'a team word, as "orchard team list" shows it');
const MANAGER = opt('manager', 'text', 'the person word of the manager (the one they report to)');
const ALL_FLAG = opt('all', 'flag', 'also the builders who are switched off');

const list = (l) => (l && l.length ? l.join(', ') : '-');

// The person card, staged as a content: its id for the payload.
function cardId(env, input) {
  if (input.name === undefined || input.name === null) {
    if (input.email || input.handle) fail('USAGE', 'a person card needs the name too: --name "…"');
    return null;
  }
  const bytes = encodeCard({ name: input.name, email: input.email ?? null, handle: input.handle ?? null });
  const out = stageBytes(env.store, bytes, { path: '(the person card)', now: env.now, who: env.needSigner().keyId });
  if (out.held) fail(out.held === 'hidden-content' ? 'HIDDEN_CONTENT' : 'SECRET', `the person card was not taken (${out.held})`);
  if (out.masked && out.masked.length) fail('SECRET', 'the person card holds a secret-looking value; write it without the secret');
  env.store.flush();
  return idToBytes(out.id, 'content');
}

const cardLine = (c) => {
  if (!c || c.state === 'none') return 'person card: none';
  if (c.state === 'removed') return 'person card: name removed';
  if (c.state !== 'shown') return `person card: ${c.state === 'not-shown' ? 'not shown to you' : c.state}`;
  return `person card: ${c.name}${c.email ? `  <${c.email}>` : ''}${c.handle ? `  @${c.handle}` : ''}`;
};

export const GROUP = { name: 'people', title: 'Builders, teams and who reports to whom' };

export const ROWS = [
  {
    name: 'builder add',
    group: 'people',
    summary: 'Add a builder: tie the keys of a person to a function, a team and a manager; their name goes into the person card. Nobody is given a level.',
    who: WHO.ownerOrAdmin,
    store: 'write',
    key: true,
    args: [arg('key-id', 'the key id (y_…) of a registered key of the person, as "orchard key list" shows it')],
    options: [
      FUNCTION,
      TEAM,
      MANAGER,
      opt('name', 'text', 'the name of the person, kept only in the person card (never in a signed record)'),
      opt('email', 'text', 'the e-mail address, kept only in the person card'),
      opt('handle', 'text', 'a handle in chat or on a code host, kept only in the person card'),
      NEED_REASON,
    ],
    run(input, env) {
      const register = registerOf(env.store);
      const signer = env.needSigner();
      const key = idBytes(input['key-id'], 'key', 'a key id');
      const card = cardId(env, input);
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      const as = signer.keyId === register.owner ? 'owner' : 'admin';
      return env.act('builder-add', { key, card, fn: input.function ?? null, team: input.team ?? null, manager: input.manager ?? null, as, why });
    },
    text: (d) =>
      [
        `Added the builder ${d.person}${d.card ? ' with a person card' : ''}.`,
        `Keys tied to the builder: ${list(d.keys)}.`,
        d.applied ? `Function: ${d.fn ?? '-'}; teams: ${list(d.teams)}; manager: ${d.manager ?? 'the top of the tree'}.` : `The function, team and manager wait for an approval (${d.change}); may decide: ${list(d.deciders)}.`,
      ].join('\n'),
  },
  {
    name: 'builder list',
    group: 'people',
    summary: 'See the builders, each with function, teams, manager and the word worked out for them (Junior, Lead, Manager, Director).',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [],
    options: [ALL_FLAG],
    run(input, env) {
      return env.ask('builder.list', input.all ? { all: true } : {});
    },
    text: (d) => (d.builders.length ? table(['builder', 'word', 'function', 'teams', 'manager', 'since'], d.builders.map((b) => [`${b.shown ?? b.person}${b.off ? ' (off)' : ''}`, b.word, b.fn ?? '-', list(b.teams), b.manager ?? '-', day(b.since)])).join('\n') : 'No builder yet: orchard builder add KEY-ID --reason "…"'),
  },
  {
    name: 'builder show',
    group: 'people',
    summary: 'See one builder: function, teams, manager, who reports to them, and what the worked-out word lets them decide.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [arg('person', 'the person word of the builder')],
    options: [],
    run(input, env) {
      return env.ask('builder.show', { person: input.person });
    },
    text: (d) =>
      [
        `${d.shown ?? d.person}  ${d.word}${d.off ? '  (switched off)' : ''}`,
        `  ${cardLine(d.card)}`,
        `  function: ${d.fn ?? '-'}; teams: ${list(d.teams)}`,
        `  reports to: ${d.manager ?? '- (the top of the tree)'}${d.broken ? '  (the line above is broken: it gives no extra reading)' : ''}`,
        `  reporting line: ${list(d.line)}`,
        `  reports: ${list(d.reports)}`,
        `  the word lets them: ${list(d.mayDo)}`,
        `  keys: ${list(d.keys)}`,
      ].join('\n'),
  },
  {
    name: 'builder off',
    group: 'people',
    summary: 'Switch a builder off when they leave: every key tied to them is refused from now on.',
    who: 'the owner, an admin or a holder of the right hr; for a builder who is an admin or the auditor: the owner, or two admins together (--also)',
    store: 'write',
    key: true,
    args: [arg('person', 'the person word of the builder')],
    options: [NEED_REASON, ALSO],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('builder-off', { person: input.person, why }, { also: input.also || [] });
    },
    text: (d) => [`Switched off the builder ${d.person}.`, `These keys are refused from now on: ${list(d.keys)}.`, 'The owner, the auditor and every admin are told. The owner can switch the builder on again: orchard builder on PERSON --reason "…"'].join('\n'),
  },
  {
    name: 'builder on',
    group: 'people',
    summary: 'Switch a builder on again who was switched off by mistake. Nothing is erased: the switch-off stays in the records.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('person', 'the person word of the builder')],
    options: [NEED_REASON],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('builder-on', { person: input.person, why });
    },
    text: (d) => [`Switched on the builder ${d.person} again.`, `These keys are taken again: ${list(d.keys)}.`, 'The owner, the auditor and every admin are told.'].join('\n'),
  },
  {
    name: 'team add',
    group: 'people',
    summary: 'Make a team, so that what a team holds can be read by its members.',
    who: WHO.ownerOrAdmin,
    store: 'write',
    key: true,
    args: [arg('team', 'the team word, such as video')],
    options: [NEED_REASON],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('team-add', { team: input.team, why });
    },
    text: (d) => `Made the team ${d.team} (${d.id}). Nobody is in it yet: orchard team member PERSON ${d.team} in --reason "…"`,
  },
  {
    name: 'team list',
    group: 'people',
    summary: 'See the teams and their members.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('team.list', {});
    },
    text: (d) => (d.teams.length ? table(['team', 'since', 'members'], d.teams.map((t) => [t.team, day(t.since), list(t.members)])).join('\n') : 'No team yet: orchard team add TEAM --reason "…"'),
  },
  {
    name: 'team member',
    group: 'people',
    summary: 'Put a builder into a team (that only files a proposal one step up must approve) or take them out (that applies at once).',
    who: WHO.manager,
    store: 'write',
    key: true,
    args: [arg('person', 'the person word of the builder'), arg('team', 'the team word'), arg('way', 'in or out')],
    options: [NEED_REASON],
    run(input, env) {
      if (input.way !== 'in' && input.way !== 'out') fail('USAGE', 'say "in" or "out"');
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('team-member', { person: input.person, team: input.team, put: input.way === 'in', why });
    },
    text: (d) => (d.put ? `Proposed to put ${d.person} into ${list(d.teams)} (${d.change}). Until it is approved they stay outside the team. May decide: ${list(d.deciders)}.` : `Took ${d.person} out of the team ${d.team}; it applies now.`),
  },
  {
    name: 'tree show',
    group: 'people',
    summary: 'See who reports to whom, from the owner at the top down.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('tree.show', {});
    },
    text: (d) => {
      const lines = [`top: ${d.top}${d.top !== d.owner ? ` (named by the owner ${d.owner})` : ' (the owner)'}`];
      for (const r of d.rows) {
        if (r.person === d.top) continue;
        lines.push(r.depth < 0 ? `  (not reached from the top) ${r.person}  ${r.word}  reports to ${r.manager ?? '-'}` : `${'  '.repeat(r.depth)}${r.person}  ${r.word}`);
      }
      return lines.join('\n');
    },
  },
  {
    name: 'tree propose',
    group: 'people',
    summary: 'Propose a change of a builder\'s manager, team or function. A second person one step up must approve; nobody approves their own.',
    who: 'the manager of the builder; for a move, the new manager',
    store: 'write',
    key: true,
    args: [arg('person', 'the person word of the builder')],
    options: [{ ...MANAGER, about: 'the person word of the new manager (you, when you propose a move to you)' }, TEAM, FUNCTION, NEED_REASON],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason of the change', { min: 3 });
      return env.act('tree-propose', { person: input.person, manager: input.manager ?? null, team: input.team ?? null, fn: input.function ?? null, why });
    },
    text: (d) => {
      if (d.applied) return `The function of ${d.person} is now ${d.fn} (${d.change}). It applies at once: it gives their AI actors no new Plugin.`;
      const waits = `Proposed a change of ${d.person} (${d.change}). Nothing changes until it is approved. May decide: ${list(d.deciders)}; after 3 working days also the person one step above.`;
      if (d.unlimited) return `${waits}\nIt waits because the new function limits no Plugin, and the old one did.`;
      return Array.isArray(d.gives) && d.gives.length ? `${waits}\nIt waits because it gives their AI actors new Plugins: ${list(d.gives)}.` : waits;
    },
  },
  {
    name: 'tree gaps',
    group: 'people',
    summary: 'List builders whose manager is missing or switched off. Such a gap gives nobody extra reading.',
    who: 'the owner, or the builder the owner named as the top',
    store: 'write',
    key: true,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('tree.gaps', {});
    },
    text: (d) => {
      const lines = d.gaps.length ? table(['builder', 'manager', 'why'], d.gaps.map((g) => [g.person, g.manager ?? '-', g.why])) : ['No gap in the tree.'];
      if (Array.isArray(d.playbooks) && d.playbooks.length) lines.push('Playbooks with no owner:', ...table(['playbook', 'owner was', 'why', 'waits for', 'since'], d.playbooks.map((r) => [r.playbook, r.was ?? '-', r.why ?? '-', r.manager ?? '-', r.since ? day(r.since) : '-'])).map((row) => `  ${row}`));
      return lines.join('\n');
    },
  },
  {
    name: 'tree top',
    group: 'people',
    summary: 'Name the builder at the top of the tree, who approves for the owner; your own person word sets it back to the owner.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('person', 'the person word of the builder')],
    options: [],
    run(input, env) {
      return env.act('top-set', { person: input.person });
    },
    text: (d) => `The top of the tree is now ${d.top} (before: ${d.before}). The owner, the auditor and every admin are told.`,
  },
  {
    name: 'hr fact',
    group: 'people',
    summary: 'Bring in a signed fact from the HR system. It may narrow or switch off at once; anything that would widen reading opens a review.',
    who: WHO.hr,
    store: 'write',
    key: true,
    args: [arg('person', 'the person word of the builder'), arg('fact', `one of: ${HR_FACTS.join(', ')}`)],
    options: [TEAM, MANAGER, FUNCTION, NEED_REASON],
    run(input, env) {
      if (!HR_FACTS.includes(input.fact)) fail('USAGE', `an HR fact is one of: ${HR_FACTS.join(', ')}`);
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      const payload = { person: input.person, fact: input.fact, team: input.team ?? null, manager: input.manager ?? null, fn: input.function ?? null, why };
      // A "left" about an admin or the auditor, from another key than the owner key, is sent
      // as a held fact: it waits for the owner (door/people.mjs says why).
      const register = registerOf(env.store);
      const roleKey = (k) => !k.revoked && k.kind === 'person' && k.person === input.person && (k.roles.includes('admin') || k.roles.includes('auditor'));
      if (input.fact === 'left' && env.needSigner().keyId !== register.owner && register.list().some(roleKey)) payload.held = true;
      return env.act('hr-fact', payload);
    },
    text: (d) => {
      if (d.effect === 'waits') return `Noted: ${d.person} left. They hold the admin role or are the auditor, so the fact switches nobody off: it waits for the owner (${list(d.deciders)}), who is told and switches the builder off (orchard builder off).`;
      if (d.effect === 'applied') return d.fact === 'left' ? `Switched off ${d.person}; these keys are refused from now on: ${list(d.keys)}.` : `Applied at once: ${d.person} (${d.fact}).`;
      if (d.effect === 'review') return `The fact changes nothing by itself; it opened a review (${d.change}). May decide: ${list(d.deciders)}.`;
      return `Noted: ${d.person} (${d.fact}); it changes nothing.`;
    },
  },
  {
    name: 'hr view',
    group: 'people',
    summary: 'Show who joined, moved and left, the HR facts and what each did, and the changes that wait. Facts only, no content.',
    who: 'a holder of the right hr, the owner, or a manager for their own line',
    store: 'write',
    key: true,
    args: [],
    options: [opt('person', 'text', 'only this builder (a person word)')],
    run(input, env) {
      return env.ask('hr.view', input.person ? { person: input.person } : {});
    },
    text: (d) => {
      const lines = [];
      if (d.events.length) lines.push(...table(['when', 'what', 'builder', 'by', 'teams', 'out', 'manager', 'function'], d.events.map((e) => [day(e.at), e.what, e.person, e.by ?? '-', list(e.teams), list(e.out), e.manager ?? '-', e.fn ?? '-'])));
      else lines.push('Nobody joined, moved or left yet.');
      if (d.facts.length) lines.push('HR facts:', ...d.facts.map((f) => `  ${day(f.at)}  ${f.fact}  ${f.person}  ${f.effect}${f.change ? ` (${f.change})` : ''}`));
      if (d.waiting.length) lines.push('Waiting:', ...d.waiting.map((a) => `  ${a.id}  ${a.title}  ${a.person}  may decide: ${list(a.deciders)}`));
      // The team places and Playbooks (they are there in a Playbook store).
      if (Array.isArray(d.places) && d.places.length) lines.push('Team places to fill:', ...table(['playbook', 'place', 'kind', 'persona', 'why', 'waits for'], d.places.map((r) => [r.playbook, r.place, r.kind ?? '-', r.persona ?? '-', r.why ?? '-', r.for ?? 'nobody'])).map((row) => `  ${row}`));
      if (Array.isArray(d.playbooks) && d.playbooks.length) lines.push('Playbooks with no owner, or retired:', ...table(['playbook', 'state', 'owner was', 'why', 'waits for'], d.playbooks.map((r) => [r.playbook, [r.noOwner ? 'no owner' : null, r.retired ? 'retired' : null].filter(Boolean).join(', '), r.was ?? '-', r.why ?? '-', r.manager ?? '-'])).map((row) => `  ${row}`));
      return lines.join('\n');
    },
  },
];
