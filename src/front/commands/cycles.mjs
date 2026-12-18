// The commands of who can read what, and of the regular reviews:
//   readers list     who can read an item, a folder or a file, with one reason each; or who
//                    reads the work of one builder, and by which way
//   readers review   the reviews open for you (admins, the auditor, trusted sources, what is
//                    public, open holds, who reads the work of the builders who report to you);
//                    with an id: keep it (until a date), or remove one reader / the place
//   readers notice   the plain notice for staff: every way in which your work can be read
// A "keep" can also be given with "orchard approval decide REVIEW yes": a keep of one
// cycle. A "remove" that narrows something is given here, because it names what it takes.

import { fail } from '../../base/errors.mjs';
import { idToBytes } from '../../base/hash.mjs';
import { reviewRemoveBody } from '../../door/cycles.mjs';
import { eventSigs } from '../../door/handover.mjs';
import { makeKeyEvent } from '../../door/request.mjs';
import { registerOf } from '../../truth/registry.mjs';
import { REASON, WHO, arg, dateOf, day, idBytes, needId, opt, short, table, textId } from './kit.mjs';

const WAYS = ['team', 'item', 'share', 'right', 'hr'];

// A point as the user typed it: an item id (r_…), a folder (ending in /) or a file.
function pointIn(text) {
  const t = String(text ?? '').trim();
  if (!t) fail('USAGE', 'name an item (r_…), a folder (docs/) or a file (docs/plan.md); or give --person');
  if (t.startsWith('r_')) return { kind: 'item', id: idBytes(t, 'record', 'the id of an item') };
  return { kind: t.endsWith('/') ? 'folder' : 'file', id: t };
}

const REASON_WORDS = { team: 'a team they are in', item: 'an item given to them or returned by them', share: 'a share by name', right: 'a right to read', hr: 'a recorded HR process', label: 'a label', own: 'it is their own', role: 'their role (logs only)', registered: 'every registered key (no rights set yet)' };

function reviewLine(r) {
  const what = r.kind === 'readers' ? `who reads the work of ${r.person}` : r.kind === 'admins' ? `the admin ${r.person} (key ${short(r.key)})` : r.kind === 'auditor' ? `the auditor ${r.person} (key ${short(r.key)})` : r.kind === 'trusted' ? `the trusted source ${r.person}` : r.kind === 'holds' ? `the open hold ${short(r.hold)}` : r.kind === 'actors' ? `the registration of the AI actor ${short(r.key)} of ${r.person}` : 'what is public';
  const state = r.paused ? (r.kind === 'actors' ? 'late, the actor is paused' : 'late, the no-vote right is paused') : r.late ? 'late' : 'open';
  return `${r.id}  ${what}: due since ${day(r.asked)}, ${state}; decided by ${r.deciders.join(', ')}`;
}

export const ROWS = [
  {
    name: 'readers list',
    group: 'access',
    summary: 'See who can read an item, a folder or a file, with one reason for each reader; or, with --person, who reads the work of a builder and how. No content.',
    who: 'a builder who can read it (the owner, an admin or the auditor: anything); for --person: that builder, their managers, the owner, an admin, the auditor',
    store: 'write',
    key: true,
    args: [arg('point', 'an item (r_…), a folder (docs/, with the "/") or a file (docs/plan.md)', { need: false })],
    options: [opt('person', 'text', 'the person word of a builder: who reads their work, and how')],
    run(input, env) {
      if (input.person) return env.ask('readers.list', { person: input.person });
      return env.ask('readers.list', pointIn(input.point));
    },
    text: (d) => {
      if (d.person) {
        if (!d.readers.length) return `Nobody but ${d.person} reads their work.`;
        return table(['reader', 'way', 'what', 'removed'], d.readers.map((r) => [r.reader, r.way, r.what, r.removed ? 'yes, by a review' : '-'])).join('\n');
      }
      if (!d.readers.length) return 'Nobody can read it now.';
      return table(['reader', 'reason'], d.readers.map((r) => [r.person, `${REASON_WORDS[r.reason] || r.reason}${r.titleOnly ? ' (the title and the state only)' : ''}`])).join('\n');
    },
  },
  {
    name: 'readers review',
    group: 'access',
    summary: 'The regular reviews open for you; with an id, keep the place (until a date) or remove it, or one reader of it, with a reason. A remove narrows at once.',
    who: 'the reviewer of the place: the manager, the owner, or the person the owner named',
    store: 'write',
    key: true,
    args: [arg('review', 'the id of the review (r_…), as the list shows it; without it, the list', { need: false })],
    options: [
      opt('remove', 'flag', 'answer "remove" (with a reason): the reader or the place loses what it had, at once'),
      opt('reader', 'text', 'for a review of who reads a builder\'s work: the person word of the reader to remove'),
      opt('way', 'text', `the way that reader reads, as "orchard readers list --person" shows it: ${WAYS.join(', ')}`),
      opt('ref', 'text', 'what the way names: the team word, or the id of the item, the share or the right (r_…); nothing for hr'),
      opt('until', 'text', 'the "kept until" date of a keep, such as 2027-05-31 (default: one cycle)'),
      REASON,
      opt('all', 'flag', 'every open review (for the owner, an admin, the auditor)'),
    ],
    run(input, env) {
      if (!input.review) {
        const out = env.ask('readers.review', { all: Boolean(input.all) });
        // A late review is told to the owner and the auditor once: the first
        // command that sees it and may write raises that alert.
        const told = [];
        for (const r of out.reviews) {
          if (!r.late || r.lateTold) continue;
          try {
            env.act('review-late', { review: idToBytes(r.id, 'record') });
            told.push(r.id);
          } catch {
            // (an auditor's key, or another command told it a moment before)
          }
        }
        return { list: true, ...out, told };
      }
      const id = needId(input.review, 'record', 'the id of a review');
      const review = idToBytes(id, 'record');
      if (!input.remove) {
        for (const f of ['reader', 'way', 'ref']) if (input[f]) fail('USAGE', `--${f} belongs to a remove`);
        const payload = { review, answer: 'keep', until: input.until ? dateOf(input.until, 'the "kept until" date') : null };
        if (input.reason) payload.why = textId(env, input.reason, 'the reason of the keep', { min: 3 });
        return env.act('review-answer', payload);
      }
      if (input.until) fail('USAGE', 'a remove has no "kept until" date');
      const why = textId(env, input.reason, 'the reason of the remove', { min: 3 });
      const open = env.ask('readers.review', { all: false }).reviews.find((r) => r.id === id);
      if (!open) fail('UNKNOWN', `there is no open review ${id} for you to decide`);
      const payload = { review, answer: 'remove', why };
      if (open.kind === 'readers') {
        if (!input.reader || !WAYS.includes(input.way)) fail('USAGE', `a remove of a reader names --reader and --way (${WAYS.join(', ')})`);
        payload.reader = input.reader;
        payload.way = input.way;
        if (input.way === 'team') payload.ref = input.ref;
        else if (input.way === 'hr') payload.ref = open.person;
        else payload.ref = idBytes(input.ref, 'record', `the id of the ${input.way}`);
      } else if ((open.kind === 'admins' || open.kind === 'auditor') && open.ownerKey) {
        const body = reviewRemoveBody(registerOf(env.store), open.key, open.kind === 'admins' ? 'admin' : 'auditor');
        payload.event = eventSigs(makeKeyEvent(env.store, [env.needSigner()], 'set', { ...body, id: open.key }, env.now));
      }
      return env.act('review-answer', payload);
    },
    text: (d) => {
      if (d.list) {
        if (!d.reviews.length) return 'No review is open for you.';
        const lines = d.reviews.map(reviewLine);
        for (const r of d.reviews) if (r.kind === 'readers' && r.readers.length) lines.push(...r.readers.map((x) => `    ${x.reader} reads by ${x.way}${x.way === 'hr' ? '' : ` (${x.ref})`}: ${x.what}`));
        if (d.told.length) lines.push(`Told the owner and the auditor of ${d.told.length} late reviews.`);
        lines.push('Keep: orchard readers review ID [--until DATE]. Remove: orchard readers review ID --remove --reason "…" (for readers also --reader, --way, --ref).');
        return lines.join('\n');
      }
      if (d.answer === 'keep') return `Kept (${d.kind}) until ${day(d.until)}. The review is ${d.review}.`;
      const what = d.reader ? `${d.reader} no longer reads by ${d.way}` : d.taken ? `the key ${d.key} lost the role` : d.kind === 'trusted' ? `${d.person} is no trusted source any more` : d.kind === 'public' ? 'withdraw the releases with orchard publish withdraw' : 'written';
      return `Removed (${d.kind}): ${what}. The owner and the auditor are told.`;
    },
  },
  {
    name: 'readers notice',
    group: 'access',
    summary: 'The plain notice for staff: every way in which your work can be read, and by whom.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('readers.notice', {});
    },
    text: (d) => d.says.join('\n'),
  },
];
