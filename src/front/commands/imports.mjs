// The commands of the imports from Git:
//   import list, import show, author match, author confirm, author unmatch
// Each reads through the server (env.ask: imports.list, imports.show) or sends a signed act
// (env.act). An old Git name is typed as it is written in the history ("Ann Lee
// <ann@example.com>"); it is kept as a content and named by its id. A match changes only the
// name shown next to an imported change: no right, no access, no vote.

import { REASON, WHO, arg, day, idBytes, table, textId } from './kit.mjs';

const NEEDED_REASON = { ...REASON, need: true };
const sigText = (s) => `${s.checked} checked, ${s.failed} failed, ${s.notChecked} not checked`;

export const ROWS = [
  {
    name: 'import list',
    group: 'git',
    summary: 'See every import from Git that ever happened: who ran it and when, where it landed and how many changes came in.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('imports.list', {});
    },
    text: (d) => {
      if (!d.imports.length) return 'No import from Git has happened in this store.';
      const lines = table(
        ['record', 'by', 'when', 'line', 'changes', 'old signatures'],
        d.imports.map((r) => [r.id, r.by ?? r.key, day(r.time), r.line, r.count, sigText(r.sigs)]),
      );
      const open = d.matches.filter((m) => m.state === 'open').length;
      if (open) lines.push(`${open} match${open === 1 ? '' : 'es'} of old Git names wait${open === 1 ? 's' : ''} for the person named to confirm.`);
      return lines.join('\n');
    },
  },
  {
    name: 'import show',
    group: 'git',
    summary: 'Read one import record in full: where the history came from, its last commit, how many changes, the old authors, and whether old Git signatures were checked.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [arg('record', 'the id of the import record (r_…), as "orchard import list" prints it')],
    options: [],
    run(input, env) {
      return env.ask('imports.show', { id: idBytes(input.record, 'record', 'the id of an import record') });
    },
    text: (d) => {
      const lines = [
        `Import ${d.id}`,
        `  run by ${d.by ?? d.key} on ${day(d.time)}, signed with ${d.key}`,
        ...(d.source ? d.source.trim().split('\n').map((l) => `  ${l}`) : []),
        `  last commit: ${d.tip}`,
        `  landed on "${d.line}"${d.head ? ` (now at ${d.head})` : ''}: ${d.count} change${d.count === 1 ? '' : 's'}`,
        `  old Git signatures: ${sigText(d.sigs)} (a fact only: no trust, no right, no vote)`,
        ...(d.odd ? [`  ${d.odd} commit${d.odd === 1 ? '' : 's'} will not come out with the same id on export (a secret kept masked, a message withheld, or a file that did not come in)`] : []),
        `  tags brought in as named versions: ${d.tags}`,
        `  old Git authors (as written, imported, not proved): ${d.authorsAll}`,
      ];
      for (const a of d.authors) lines.push(`    ${a.name}${a.shown ? `  -> shown as ${a.shown} (confirmed)` : ''}${a.matches.filter((m) => m.state === 'open').map((m) => `  (match ${m.id} waits for ${m.person})`).join('')}`);
      if (d.authorsAll > d.authors.length) lines.push(`    … and ${d.authorsAll - d.authors.length} more (they are all in the content ${d.authorsContent})`);
      return lines.join('\n');
    },
  },
  {
    name: 'author match',
    group: 'git',
    summary: 'As the person who ran the import, or as an admin, propose that a name in old Git history is one of today\'s people. It does nothing until that person confirms it.',
    who: 'the person who ran the import, or an admin',
    store: 'write',
    key: true,
    args: [arg('name', 'the old Git name exactly as written in the history, such as "Ann Lee <ann@example.com>"'), arg('person', 'the person word of the registered person')],
    options: [NEEDED_REASON],
    run(input, env) {
      const author = textId(env, input.name, 'the old Git name as written', { max: 300 });
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      const done = env.act('author-match', { author, person: input.person, why });
      return { match: done.id, name: input.name, person: input.person, state: done.state || 'open' };
    },
    text: (d) => `Proposed (${d.match}): "${d.name}" is ${d.person}. It does nothing until ${d.person} confirms it with their own key: orchard author confirm ${d.match}`,
  },
  {
    name: 'author confirm',
    group: 'git',
    summary: 'Confirm with your own key that an old Git name is you. Only then is your name shown. It gives no right and no vote.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [arg('match', 'the id of the match (r_…), as your To-do board or "orchard author match" shows it')],
    options: [],
    run(input, env) {
      const done = env.act('author-confirm', { match: idBytes(input.match, 'record', 'the id of a match') });
      return { id: done.id, match: input.match, person: done.person, state: 'confirmed' };
    },
    text: (d) => `Confirmed (${d.id}): the old Git name of the match ${d.match} is shown as ${d.person} from now on. It gives no right and no vote.`,
  },
  {
    name: 'author unmatch',
    group: 'git',
    summary: 'Take a wrong match of an old Git name back. The old record stays readable.',
    who: 'the person who proposed the match, the person it names, or an admin',
    store: 'write',
    key: true,
    args: [arg('match', 'the id of the match (r_…)')],
    options: [NEEDED_REASON],
    run(input, env) {
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      const done = env.act('author-unmatch', { match: idBytes(input.match, 'record', 'the id of a match'), why });
      return { id: done.id, match: input.match, was: done.was };
    },
    text: (d) => `Taken back (${d.id}): the match ${d.match} (it was ${d.was}) no longer changes the name shown. The old records stay readable.`,
  },
];
