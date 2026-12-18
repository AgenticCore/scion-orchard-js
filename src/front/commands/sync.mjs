// The commands of a sync by file between two stores:
//   sync OTHER          bring this store and the other in line, both ways
//   sync status OTHER   what each side has that the other lacks; nothing is changed
// OTHER is a store folder on this computer (a store of its own or a clone), or a server: its
// address or the short name of a remote. Every change goes through the door of the side it
// comes into (work/sync.mjs); what came in is written down there (door/sync.mjs).

import { openOther } from '../../server/sync-link.mjs';
import { sync, syncPlan } from '../../work/sync.mjs';
import { LINE, WHO, arg, day, opt } from './kit.mjs';

const OTHER = arg('other', 'the other store: a store folder, or a server (http://127.0.0.1:PORT, or the name of a remote)');
const ID = opt('id', 'text', 'the id of the store, when the server serves more than one');
const PIN = opt('pin', 'text', 'for an https address given directly: the fingerprint of the server\'s certificate');

function withOther(input, env, fn) {
  const signer = env.needSigner();
  const other = openOther(input.other, { cwd: env.cwd, signer, clock: env.clock, keysDir: () => env.keysDir, storeId: input.id, pin: input.pin });
  try {
    return { where: other.where, kind: other.kind, ...fn(other.store, signer) };
  } finally {
    other.close();
  }
}

const rowText = (r) => {
  const head = `  ${r.change} -> ${r.state}${r.as ? ` as ${r.as}` : ''}${r.merged && r.merged.length ? ` (merged by lines: ${r.merged.join(', ')})` : ''}`;
  const more = [];
  if (r.state === 'held') more.push(`    it waits for votes there (proposal ${r.proposal}); what was built on it waits for it`);
  if (r.state === 'conflict') for (const c of r.conflicts || []) more.push(`    conflict (${c.kind}): ${c.path}; both sides are kept (proposal ${r.proposal})`);
  if (r.state === 'refused' && r.refused) more.push(`    refused (${r.refused.code}): ${r.refused.message}`);
  if (r.state === 'undone') more.push('    it landed there before and was undone; it is not landed again');
  for (const h of r.held) more.push(`    not carried: ${h.path} (${h.why})`);
  for (const p of r.masked) more.push(`    a secret-looking value was masked on the way in: ${p}`);
  return [head, ...more].join('\n');
};

const sideText = (title, d) => {
  if (!d.offered.length) return `${title}: nothing to bring.`;
  const lines = [`${title}: ${d.offered.length} of ${d.lacking} change${d.lacking === 1 ? '' : 's'} offered.`, ...d.offered.map(rowText)];
  if (d.stopped && d.stopped.left) lines.push(`  ${d.stopped.left} later change${d.stopped.left === 1 ? ' waits' : 's wait'} for ${d.stopped.change}.`);
  return lines.join('\n');
};

export const ROWS = [
  {
    name: 'sync',
    group: 'server',
    summary: 'Bring this store and another one in line, file by file, both ways: edits on both sides are both kept (merged), or become a stored conflict. Every change goes through the door of the side it comes into.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [OTHER],
    options: [LINE, ID, PIN],
    run(input, env) {
      return withOther(input, env, (other, signer) => sync(env.store, other, { line: input.line || 'main', signer, now: env.now }));
    },
    exit: (d) => ((d.toOther.stopped || d.toMine.stopped) && !d.same ? 2 : 0),
    text: (d) => {
      const lines = [`Sync of the line "${d.line}" with ${d.where} (${d.other.store}).`, sideText('To the other store', d.toOther), sideText('Into this store', d.toMine)];
      lines.push(d.same ? 'Both sides now hold the same files on this line.' : 'The two sides do not hold the same files yet: see above what waits or was not carried.');
      return lines.join('\n');
    },
  },
  {
    name: 'sync status',
    group: 'server',
    summary: 'See what this store and another one hold that the other lacks, line by line, before or after a sync. Nothing is changed.',
    who: WHO.person,
    store: 'write',
    key: true,
    args: [OTHER],
    options: [LINE, ID, PIN],
    run(input, env) {
      return withOther(input, env, (other, signer) => syncPlan(env.store, other, { line: input.line || 'main', signer, now: env.now }));
    },
    text: (d) => {
      const list = (rows) => rows.map((r) => `  ${r.change}  ${day(r.time)}  ${r.person || r.author}  ${r.files} file${r.files === 1 ? '' : 's'}`);
      const lines = [`The line "${d.line}" here (${d.mine.store}, class ${d.mine.cls}) and at ${d.where} (${d.other.store}, class ${d.other.cls}).`];
      lines.push(d.toOther.length ? `This store has ${d.toOther.length} change${d.toOther.length === 1 ? '' : 's'} the other lacks:` : 'The other store lacks nothing of this one.', ...list(d.toOther));
      if (d.toOther.length && !d.carries.toOther) lines.push('  (They cannot go there: the other store is of a looser class.)');
      lines.push(d.toMine.length ? `The other store has ${d.toMine.length} change${d.toMine.length === 1 ? '' : 's'} this one lacks:` : 'This store lacks nothing of the other.', ...list(d.toMine));
      if (d.toMine.length && !d.carries.toMine) lines.push('  (They cannot come here: this store is of a looser class.)');
      lines.push(d.same ? 'Both sides hold the same files on this line.' : 'The two sides hold different files on this line.');
      return lines.join('\n');
    },
  },
];
