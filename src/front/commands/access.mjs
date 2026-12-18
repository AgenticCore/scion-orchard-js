// The commands of the access rules and the access log:
//   access show, access set, access check, access history, access log
//   restricted add, restricted remove, restricted list
// Every one of them goes through the server (env.ask or env.act): the rights, the marks and
// the access log are judged there, and every read is written into the access log.
//
// Until the first right is set, a store works without rights: every live registered key reads
// it. From the first right on, only the rights decide (door/rights.mjs).

import { fail } from '../../base/errors.mjs';
import { ALSO, LIMIT, REASON, WHO, arg, day, idBytes, opt, short, table, textId } from './kit.mjs';

const NEED_REASON = { ...REASON, need: true };
const PERSON = opt('person', 'text', 'the person word of a builder, such as p-7f3a9c21e0');
const PATH = opt('path', 'text', 'a folder or a file of the store, such as docs or src/app (end it with / to ask about a folder)');
const AFTER = opt('after', 'number', 'start after this row number (default: 0)');

const list = (l) => (l && l.length ? l.join(', ') : '-');
const whomText = (r) => (r.whom === 'all' ? 'all builders' : `${r.whom} ${r.name}`);
const where = (folder) => folder ?? '(the whole store)';

const STAGE1 = 'No right was set in this store yet: as long as no right was set, every live registered key reads it. From the first right on, only the rights decide.';

export const GROUP = { name: 'access', title: 'Who may read and write' };

export const ROWS = [
  {
    name: 'access show',
    group: 'access',
    summary: 'See who may read and write which store and folder.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [],
    options: [{ ...PERSON, about: 'only the rights that count for this builder (the owner, an admin or the auditor; you see your own anyway)' }],
    run(input, env) {
      return env.ask('access.show', input.person ? { person: input.person } : {});
    },
    text: (d) => {
      if (!d.set) return STAGE1;
      if (!d.rights.length) return d.person ? `No right counts for ${d.person}.` : 'No right stands now. Only the rights decide: nobody reads the contents of this store.';
      return table(['for', 'where', 'mode', 'since', 'set by'], d.rights.map((r) => [whomText(r), where(r.folder), r.mode, day(r.since), list(r.by)])).join('\n');
    },
  },
  {
    name: 'access set',
    group: 'access',
    summary: 'Give or take the right to read or write the store or a folder. Until the first right is set, every live registered key reads the store; from the first right on only the rights decide, so give yourself one too.',
    who: 'the owner, or two different admins (--also)',
    store: 'write',
    key: true,
    args: [arg('mode', 'read, write (includes reading) or none (takes the right away)')],
    options: [
      { ...PERSON, about: 'the right is for this builder (a person word)' },
      opt('team', 'text', 'a team word, as "orchard team list" shows it'),
      opt('everyone', 'flag', 'the right is for every builder of the store who is switched on'),
      { ...PATH, about: 'the folder or file the right covers, with everything below it (default: the whole store)' },
      ALSO,
      NEED_REASON,
    ],
    run(input, env) {
      if (!['read', 'write', 'none'].includes(input.mode)) fail('USAGE', 'the mode is read, write or none');
      const named = [input.person ? 'person' : null, input.team ? 'team' : null, input.everyone ? 'all' : null].filter(Boolean);
      if (named.length !== 1) fail('USAGE', 'say for whom the right is: --person P, --team T or --everyone (one of them)');
      const whom = named[0];
      const name = whom === 'person' ? input.person : whom === 'team' ? input.team : null;
      const why = textIdOf(env, input.reason);
      return env.act('access-set', { whom, name, folder: input.path ?? null, mode: input.mode, why }, { also: input.also || [] });
    },
    text: (d) =>
      [
        `${d.mode === 'none' ? 'Took away' : 'Set'} the right of ${whomText(d)} on ${where(d.folder)}: ${d.mode} (before: ${d.before}).`,
        d.first ? 'This was the first right of this store: from now on only the rights decide who reads and writes it.' : null,
        'The owner and the auditor are told.',
      ]
        .filter(Boolean)
        .join('\n'),
  },
  {
    name: 'access check',
    group: 'access',
    summary: 'Ask whether one builder may read or write one thing, and for which reason: own, team, right, share, item or label.',
    who: 'you for yourself; the owner, an admin or the auditor for anyone',
    store: 'write',
    key: true,
    args: [arg('person', 'the person word of the builder (default: you)', { need: false })],
    options: [{ ...PATH, about: 'the folder or file to ask about (default: the store as a whole); end it with / for a folder' }],
    run(input, env) {
      return env.ask('access.check', { person: input.person ?? null, path: input.path ?? null });
    },
    text: (d) =>
      [
        `${d.person} and ${d.path ?? '(the store as a whole)'}${d.set ? '' : '  (no right was set yet: every live registered key reads)'}`,
        `  read:  ${d.read.ok ? `yes (${d.read.via}${d.read.share ? `, share ${d.read.share}` : ''})` : `no: ${d.read.why}`}`,
        `  write: ${d.write.ok ? 'yes' : `no: ${d.write.why}`}`,
      ].join('\n'),
  },
  {
    name: 'access history',
    group: 'access',
    summary: 'See who changed an access right, when and why. The access log shows who read; this shows who changed the rules of reading.',
    who: 'the owner, an admin or the auditor',
    store: 'write',
    key: true,
    args: [],
    options: [LIMIT],
    run(input, env) {
      return env.ask('access.history', input.limit ? { limit: input.limit } : {});
    },
    text: (d) => (d.changes.length ? table(['when', 'for', 'where', 'mode', 'before', 'signed by', 'reason'], d.changes.map((h) => [day(h.at), whomText(h), where(h.folder), h.mode, h.before, list(h.by), typeof h.why === 'string' ? h.why : `(not shown: ${short(h.whyId)})`])).join('\n') : 'No right was ever set in this store.'),
  },
  {
    name: 'access log',
    group: 'access',
    summary: 'See who read what: builder, AI actor, point, share and time; a refusal is a row too. A read that is not logged does not happen.',
    who: 'the auditor and the owner (every row); a builder (their own rows)',
    store: 'write',
    key: true,
    args: [],
    options: [{ ...PERSON, about: 'only the rows of this builder' }, AFTER, LIMIT],
    run(input, env) {
      const args = {};
      if (input.person) args.person = input.person;
      if (input.after) args.after = input.after;
      if (input.limit) args.limit = input.limit;
      return env.ask('access.log', args);
    },
    text: (d) =>
      d.rows.length
        ? table(['row', 'when', 'builder', 'actor', 'kind', 'point', 'via', 'share'], d.rows.map((r) => [r.seq, new Date(r.time).toISOString().slice(0, 19), r.person || '-', r.actor ? short(r.actor) : '-', r.kind, r.point, r.ok ? r.via : 'REFUSED', r.share ? short(r.share) : '-'])).join('\n')
        : 'No row.',
  },
  {
    name: 'restricted add',
    group: 'access',
    summary: 'Mark an item, a folder or a file "restricted": it is then read only by those it was shared with by name, at every height, also at the top.',
    who: 'a builder (for what they can read) or an admin',
    store: 'write',
    key: true,
    args: [arg('what', 'item, folder or file'), arg('thing', 'the item id (r_…), or the path of the folder or the file')],
    options: [NEED_REASON],
    run(input, env) {
      if (!['item', 'folder', 'file'].includes(input.what)) fail('USAGE', 'say what is marked: item, folder or file');
      const id = input.what === 'item' ? idBytes(input.thing, 'record', 'an item id') : input.thing;
      const why = textIdOf(env, input.reason);
      return env.act('restricted-add', { kind: input.what, id, why });
    },
    text: (d) => `Marked the ${d.kind} ${d.item ?? d.path} restricted (${d.mark}). Only those it is shared with by name read it now.`,
  },
  {
    name: 'restricted remove',
    group: 'access',
    summary: 'Take the "restricted" mark off again.',
    who: 'the one who set the mark, or the owner',
    store: 'write',
    key: true,
    args: [arg('mark', 'the id of the mark (r_…), as "orchard restricted list" shows it')],
    options: [NEED_REASON],
    run(input, env) {
      const why = textIdOf(env, input.reason);
      return env.act('restricted-remove', { mark: idBytes(input.mark, 'record', 'the id of a mark'), why });
    },
    text: (d) => `Took the restricted mark ${d.mark} off the ${d.kind} ${d.item ?? d.path}. The owner and the auditor are told.`,
  },
  {
    name: 'restricted list',
    group: 'access',
    summary: 'See what you marked "restricted" (the owner, an admin or the auditor: every mark).',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [],
    options: [opt('all', 'flag', 'every mark of the store, not only yours (the owner, an admin or the auditor)')],
    run(input, env) {
      return env.ask('restricted.list', input.all ? { all: true } : {});
    },
    text: (d) => (d.marks.length ? table(['mark', 'kind', 'what', 'since', 'by'], d.marks.map((m) => [m.id, m.kind, m.item ?? m.path, day(m.at), m.by ?? '-'])).join('\n') : 'Nothing is marked restricted.'),
  },
];

// The typed reason, kept as a content (kit.mjs textId), at least 3 characters.
function textIdOf(env, text) {
  return textId(env, text, 'the reason', { min: 3 });
}
