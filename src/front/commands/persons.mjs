// The commands of all data about one person:
//   person report        where things about one person are: places and counts, never content
//   person forget        ask for a switched-off builder to be forgotten (a second person decides
//                        it with "orchard approval decide")
// and, beyond the list of commands (steps the list has no name for):
//   person forget-list   the requests to forget, and where each stands
//   person forget-early  the owner's order to carry one out before the grace period ended
//   person forget-now    an admin carries an approved request out: hides the person card, the
//                        drafts, the AI memory and the personal notes with the built hide
//
// A report about someone else is two steps of one command: the recorded HR process (the act
// person-report, with the typed reason), then the report itself, which names that record.
// The further stores of the company are opened with --with FOLDER; each answers through its
// own read check, and a person is matched across stores by key id.

import { OrchardError, fail } from '../../base/errors.mjs';
import { idToBytes } from '../../base/hash.mjs';
import { hide } from '../../door/via.mjs';
import { forgottenPayload } from '../../door/persons.mjs';
import { makeRequest } from '../../door/request.mjs';
import { memberOf } from '../../truth/company.mjs';
import { grayOf } from '../../truth/gray.mjs';
import { registerOf } from '../../truth/registry.mjs';
import { REASON, WHO, YES, arg, day, idBytes, opt, short, table, textId } from './kit.mjs';

const ROW = { group: 'people', store: 'write', key: true };
const PERSONAL = 1; // the priority "personal" of a hide (truth/gray.mjs PRIORITIES)
const HIDE_WHY = 'Forgetting a builder who left, on an approved request (the person card and private material)';

const nameOfStore = (s) => {
  const row = memberOf(s);
  return row ? row.name : short(s.id);
};

function storeLines(s) {
  const lines = [`In the store ${s.name || short(s.store)} (${s.cls})${s.home ? ', the home store' : ''}: known as ${s.forgotten ? 'a forgotten person' : s.person}`];
  lines.push(`  keys in the key register: ${s.keys.length}${s.keys.length ? ` (${s.keys.map((k) => `${k.key} ${k.kind} ${k.state}`).join('; ')})` : ''}`);
  lines.push(s.builder.record ? `  builder record (log people): yes, ${s.builder.off ? 'switched off' : 'switched on'}, since ${day(s.builder.since)}; in ${s.builder.teams} team${s.builder.teams === 1 ? '' : 's'}` : '  builder record (log people): none');
  lines.push(`  person card: ${s.card.state === 'none' ? 'none' : s.card.state === 'removed' ? `hidden (name removed), ${s.card.content}` : `${s.card.state}, the content ${s.card.content}`}`);
  lines.push(`  HR facts (log people): ${s.hr.facts}; joined, moved, left: ${s.hr.events}`);
  lines.push(`  change records their keys signed (log changes): ${s.changes.signed}`);
  lines.push(`  items (log items): ${s.items.given} given, ${s.items.received} received`);
  lines.push(`  shares (log shares): ${s.shares.given} given, ${s.shares.received} received`);
  lines.push(`  workspace (log workspace): ${s.workspace.drafts} draft${s.workspace.drafts === 1 ? '' : 's'}, ${s.workspace.memory} AI memory entr${s.workspace.memory === 1 ? 'y' : 'ies'}`);
  if (s.cls === 'notes') lines.push(`  notes: ${s.notes.wrote} file${s.notes.wrote === 1 ? '' : 's'} they wrote a version of; ${s.notes.personal} personal`);
  lines.push(`  rows of the access log: ${s.access.rows}`);
  lines.push(`  imported Git history with a matching old name: ${s.imported.names} name${s.imported.names === 1 ? '' : 's'}, ${s.imported.changes} change${s.imported.changes === 1 ? '' : 's'} (${s.imported.says})`);
  lines.push(`  reports made about them (log persons): ${s.reports}`);
  if (s.forget) lines.push(`  forgetting: ${s.forget.state} (${day(s.forget.at)}${s.forget.state === 'carried-out' ? `; ${s.forget.hidden} contents hidden` : ''})`);
  return lines;
}

function reportText(d) {
  if (d.asked) return `Asked for the report about you (${d.request}). You are switched off, so your key reads nothing: ${d.runs.length ? d.runs.join(', ') : 'a holder of the right hr or the owner'} can run it (orchard person report ${d.person} --reason "…") and hand it to you.`;
  const lines = [d.self ? `Where things about you (${d.shown}) are: places and counts, never content.` : `Where things about ${d.shown} are: places and counts, never content. This run is a recorded HR step (${d.record}).`];
  for (const s of d.stores) lines.push(...storeLines(s));
  if (d.left) lines.push(`${d.left} other open store${d.left === 1 ? '' : 's'} gave no answer to your key.`);
  if (!d.self) lines.push(d.told ? 'The person reads in their notices that this report was made.' : 'A hold names this person: they get no notice of this report.');
  lines.push('Content is opened afterwards with the normal commands, under the normal access rules.', ...d.stays, d.says);
  return lines.join('\n');
}

export const ROWS = [
  {
    ...ROW,
    name: 'person report',
    summary: 'See where things about one person are: places and counts, never content. About yourself at any time; about someone else only HR or the owner, with a reason.',
    who: 'a person about themselves; a holder of the right hr or the owner about someone else',
    args: [arg('person', 'the person word of the builder (leave it out for yourself)', { need: false })],
    options: [REASON, opt('request', 'flag', 'for a builder who is switched off (who can read nothing any more): sign a request for the report about yourself; a holder of the right hr or the owner runs it and hands it to you')],
    run(input, env) {
      const key = registerOf(env.store).get(env.needSigner().keyId);
      const person = input.person || null;
      if (input.request) {
        if (!key) fail('NOT_ALLOWED', 'this key is not registered in this store');
        if (person && person !== key.person) fail('USAGE', '--request asks for the report about yourself; leave the person out');
        return { asked: true, ...env.act('person-report-ask', { person: key.person }) };
      }
      if (!person || (key && key.person === person)) return env.ask('person.report', {});
      // Without a reason the server says who may ask and that a reason is needed.
      if (typeof input.reason !== 'string' || !input.reason.trim()) return env.ask('person.report', { person });
      const why = textId(env, input.reason, 'the reason of the report', { min: 3 });
      const done = env.act('person-report', { person, why });
      return env.ask('person.report', { person, record: idToBytes(done.id, 'record') });
    },
    text: reportText,
  },
  {
    ...ROW,
    name: 'person forget',
    summary: 'Ask for a builder who left to be forgotten: their person card and private material are hidden. A second person must decide. Signed records never change.',
    who: 'the person themselves, a holder of the right hr, or the owner',
    args: [arg('person', 'the person word of the builder, who is switched off')],
    options: [{ ...REASON, need: true }],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason of the request', { min: 3 });
      return env.act('person-forget', { person: input.person, why });
    },
    text: (d) => [`Asked for ${d.person} to be forgotten (${d.request}). Nothing is hidden yet.`, `A second person decides it: ${d.right ? `a holder of the right ${d.right}` : 'the owner'}${d.deciders.length ? ` (${d.deciders.join(', ')})` : ''}: orchard approval decide ${d.request} yes|no --reason "…"`, 'After a yes an admin carries it out: orchard person forget-now REQUEST --yes'].join('\n'),
  },
  {
    ...ROW,
    name: 'person forget-list',
    summary: 'See the requests to forget a builder: asked, approved, carried out.',
    who: 'the owner, an admin, the auditor, a holder of the right hr; a person the request about themselves',
    args: [],
    options: [opt('all', 'flag', 'also the requests that were refused or carried out')],
    run(input, env) {
      return env.ask('person.forgets', input.all ? { all: true } : {});
    },
    text: (d) => (d.requests.length ? table(['REQUEST', 'BUILDER', 'STATE', 'ASKED', 'BY', 'MAY DECIDE', 'EARLY'], d.requests.map((r) => [r.id, r.shown, r.state, day(r.asked), r.by ?? '-', r.state === 'open' ? (r.right ? `holders of ${r.right}` : r.deciders.join(', ') || '-') : '-', r.early ? 'ordered' : '-'])).join('\n') : 'No request to forget a builder waits.'),
  },
  {
    ...ROW,
    name: 'person forget-early',
    summary: "Order that an approved forgetting is carried out before the grace period of the leaver's workspace has ended.",
    who: WHO.owner,
    args: [arg('request', 'the id of the request (r_…), as "orchard person forget-list" shows it')],
    options: [{ ...REASON, need: true }],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason of the order', { min: 3 });
      return env.act('person-forget-early', { request: idBytes(input.request, 'record', 'the id of a request'), why });
    },
    text: (d) => `Ordered: the forgetting of ${d.person} (${d.request}) may be carried out before the grace period has ended${d.state === 'yes' ? '' : ', once it is approved'}.`,
  },
  {
    ...ROW,
    name: 'person forget-now',
    summary: 'Carry out an approved forgetting: hide the person card, the drafts, the AI memory and the personal notes of the builder. From then on every command shows the key id and "name removed".',
    who: WHO.admin,
    args: [arg('request', 'the id of the approved request (r_…)')],
    options: [YES],
    run(input, env) {
      const request = idBytes(input.request, 'record', 'the id of a request');
      const signer = env.needSigner();
      const out = { request: input.request, done: Boolean(input.yes), stores: [], left: [] };
      // The home store first (it refuses what is not approved or too early); then each
      // further store that is open, which answers for itself.
      for (const s of [env.store, ...env.with]) {
        let plan;
        try {
          plan = env.ask('person.forget-plan', { request }, { store: s });
        } catch (err) {
          if (s === env.store || !(err instanceof OrchardError) || err.code === 'FAULT') throw err;
          out.left.push({ name: nameOfStore(s), code: err.code });
          continue;
        }
        const row = { name: nameOfStore(s), person: plan.person, card: Boolean(plan.card), drafts: plan.drafts, memory: plan.memory, notes: plan.notes, todo: plan.todo.length, hidden: 0, hold: plan.hold, record: null, shown: plan.shown };
        if (input.yes) {
          for (const id of plan.todo) hide(s, makeRequest(signer, 'hide', s.id, { content: idToBytes(id, 'content'), why: HIDE_WHY, priority: PERSONAL, at: env.now }), env.now);
          const hidden = plan.all.filter((id) => grayOf(s, id));
          const d = env.act('person-forgotten', forgottenPayload(plan, hidden), { store: s });
          row.hidden = d.hidden;
          row.record = d.id;
          row.shown = d.shown;
        }
        out.stores.push(row);
      }
      if (!out.stores.length) fail('UNKNOWN', 'no open store could carry this request out');
      return out;
    },
    text: (d) =>
      [
        ...d.stores.map((s) =>
          d.done
            ? `In the store ${s.name}: hid ${s.hidden} content${s.hidden === 1 ? '' : 's'} (the person card${s.card ? '' : ': none'}, ${s.drafts} draft version${s.drafts === 1 ? '' : 's'}, ${s.memory} of AI memory, ${s.notes} of personal notes), priority personal. The record is ${s.record}. From now on this person is shown as: ${s.shown}`
            : `In the store ${s.name}: would hide ${s.todo} content${s.todo === 1 ? '' : 's'} (the person card${s.card ? '' : ': none'}, ${s.drafts} draft version${s.drafts === 1 ? '' : 's'}, ${s.memory} of AI memory, ${s.notes} of personal notes).`,
        ),
        ...d.stores.filter((s) => s.hold).map((s) => `A hold names this builder in the store ${s.name}: the sealed copies are not purged while it stands.`),
        ...d.left.map((x) => `The store "${x.name}" carried nothing out (${x.code}).`),
        d.done ? 'Signed records and log rows did not change. The sealed copies are purged later by the two-admin step (orchard purge).' : 'Nothing was hidden. To carry it out: add --yes',
      ].join('\n'),
  },
];
