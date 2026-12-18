// The commands of the register of Skills, Connectors and Plugins, of its reviewers, of the
// deny list and of the tool log:
//   register add, register review, register reviewers, register waiting, register list,
//   register show, register deny, register undeny, register denied, register allow,
//   register take, register remove, tool log, uses              (the names of the command list)
// and, beyond the list:
//   register reviewer-give, register reviewer-take   give and take the role "reviewer". The
//       command list puts this into "key change"; a key event of this role is written only
//       together with its record (door/register.mjs), so it has its own two commands.
//   register file     one file of an entry, as a reviewer reads it
//   register picks    what the Director above you picked for the AI actors
//   register check    the answer of "may this be used?" for an entry and an AI actor
// Each reads through the server (env.ask, the one read check) or sends a signed act
// (env.act). The acts are in door/register.mjs; a reviewer's signature is the one act of
// every approval, approval-decide, on the approval kind "register-entry" (log "register").

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../../base/errors.mjs';
import { idToBytes, isId } from '../../base/hash.mjs';
import { eventSigs } from '../../door/handover.mjs';
import { stageBytes } from '../../door/intake.mjs';
import { reviewerBody } from '../../door/register.mjs';
import { makeKeyEvent } from '../../door/request.mjs';
import { DEFINITION_FILE, ENTRY_KINDS, MAX_FILES, definitionOf, manifestBytes } from '../../truth/register.mjs';
import { registerOf } from '../../truth/registry.mjs';
import { ALSO, LIMIT, MAIN_LINE as LINE, REASON, WHO, arg, day, idBytes, opt, short, table, textId } from './kit.mjs';

const ROW = { group: 'register', store: 'write', key: true };
const ENTRY = arg('entry', 'the entry: its id (r_…), or its name and exact version as name@1.0.0 (with its kind in front where two kinds share a name: skill:name@1.0.0)');
const KEY = arg('key', 'the key id (y_…) of a key of a person');
const TO_TOP = 'The owner and the auditor are told.';

const clock = (ms) => (Number.isSafeInteger(ms) ? `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '-');
const named = (e) => `${e.kind} "${e.name}" ${e.version}`;

// What an entry argument names, as the arguments of an ask.
function entryArgs(text) {
  if (isId(text, 'record')) return { entry: text };
  const m = /^(?:(skill|connector|plugin):)?([a-z0-9][a-z0-9-]{0,39})@([0-9][0-9a-z.-]{0,39})$/.exec(String(text));
  if (!m) fail('USAGE', `"${String(text).slice(0, 80)}" names no entry: give its id (r_…), or name@version such as review-change@1.0.0`);
  return m[1] ? { kind: m[1], name: m[2], version: m[3] } : { name: m[2], version: m[3] };
}

// The id of the entry an argument names (asked from the server when it is given by name).
function entryId(env, text) {
  if (isId(text, 'record')) return text;
  return env.ask('register.show', entryArgs(text)).id;
}

// The files of a folder, as paths from that folder with "/", sorted. Links are not
// followed and names that start with a dot are left out.
function filesOf(dir) {
  const out = [];
  const skipped = [];
  const walk = (abs, rel, depth) => {
    if (depth > 12) fail('TOO_BIG', 'the folder of an entry is at most 12 folders deep');
    const names = fs.readdirSync(abs).sort();
    for (const name of names) {
      const full = path.join(abs, name);
      const at = rel ? `${rel}/${name}` : name;
      const stat = fs.lstatSync(full);
      if (name.startsWith('.') || stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) {
        skipped.push(at);
        continue;
      }
      if (stat.isDirectory()) walk(full, at, depth + 1);
      else {
        if (out.length >= MAX_FILES) fail('TOO_BIG', `an entry of the register holds at most ${MAX_FILES} files`);
        out.push({ path: at, bytes: fs.readFileSync(full) });
      }
    }
  };
  let stat = null;
  try {
    stat = fs.statSync(dir);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isDirectory()) fail('UNKNOWN', `there is no folder ${dir}`);
  walk(dir, '', 0);
  return { files: out, skipped };
}

// Keeps bytes as a content of the store. A file that holds a secret is refused: an entry
// is reviewed as it is, never with a masked value in it.
function keep(env, bytes, what) {
  const out = stageBytes(env.store, bytes, { path: what, now: env.now, who: env.needSigner().keyId });
  if (out.held) fail(out.held === 'hidden-content' ? 'HIDDEN_CONTENT' : out.held === 'too-large' ? 'TOO_BIG' : 'SECRET', `${what} was not taken (${out.held})`);
  if (out.masked && out.masked.length) fail('SECRET', `${what} holds a secret-looking value (${out.masked[0].rule}, line ${out.masked[0].line}); take it out, an entry of the register holds no secret`);
  return out.id;
}

const signedEvent = (env, signers, body, keyId) => eventSigs(makeKeyEvent(env.store, signers, 'set', { ...body, id: keyId }, env.now));
const signersOf = (env, also) => [env.needSigner(), ...(also || []).map((name) => env.signerOf(name))];

function entryLine(e) {
  return [short(e.id), e.kind, e.name, e.version, e.blocked ? 'BLOCKED' : e.state, e.state === 'waiting' ? `${e.signed} of 2` : '-', e.proposer ?? '-', day(e.at)];
}
const ENTRY_HEAD = ['ID', 'KIND', 'NAME', 'VERSION', 'STATE', 'SIGNED', 'PROPOSER', 'DAY'];

function showLines(d) {
  const lines = [`${d.id}`, `  ${named(d)}   state: ${d.blocked ? 'BLOCKED (on the deny list)' : d.state}`, `  pinned to the hash ${d.hash}`, `  proposed by ${d.proposer ?? '-'}${d.actor ? ` (through the AI actor ${short(d.actor)})` : ''} on ${day(d.at)}${d.fix ? ', as a security fix' : ''}${d.wrote.length ? `; written by ${d.wrote.join(', ')}` : ''}`];
  if (d.files) lines.push(`  files (${d.files.length}):`, ...d.files.map((f) => `    ${f.path}  ${f.size ?? '?'} bytes`));
  else lines.push('  its content is not in the store any more, or no longer matches its hash');
  if (d.toolList.length) lines.push('  tools:', ...d.toolList.map((t) => `    ${t.name}  ${t.mark}`));
  if (d.memberList.length) lines.push('  bundles:', ...d.memberList.map((m) => `    ${named(m)}  ${m.blocked ? 'BLOCKED' : m.state}  ${m.id}`));
  lines.push(`  reviewers: ${d.signs.length ? d.signs.map((g) => `${g.person} (${day(g.at)})`).join(', ') : 'none yet'}${d.state === 'waiting' ? `; review wanted by ${day(d.due)}${d.late ? ' (late)' : ''}; may sign: ${d.maySign.join(', ') || 'nobody (the pool, without the proposer, the writers and those who signed)'}` : ''}`);
  if (d.refused) lines.push(`  refused by ${d.refused.person} on ${day(d.refused.at)}`);
  if (d.removed) lines.push(`  taken out by ${d.removed.person} on ${day(d.removed.at)}`);
  for (const b of d.blocks) lines.push(`  block ${b.id} by ${b.by} on ${day(b.at)}${b.lift ? `; lifted by ${b.lift.by.join(' and ')} on ${day(b.lift.at)} (${b.lift.id})` : '; it stands'}`);
  for (const b of d.otherBlocks) lines.push(`  another version (${b.version}) ${b.lift ? 'was blocked' : 'IS BLOCKED'} by ${b.by} on ${day(b.at)}: read why before you sign (orchard register denied)`);
  if (d.older.length) lines.push(`  follows: ${d.older.join(', ')}${d.told.length ? `; told about this version: ${d.told.join(', ')}` : ''}`);
  if (!d.usable.ok) lines.push(`  it does not run: ${d.usable.says}${d.usable.ask && d.usable.ask.length ? ` Ask ${d.usable.ask.join(', ')}.` : ''}`);
  return lines;
}

export const GROUP = { name: 'register', title: 'The register of Skills, Connectors and Plugins' };

export const ROWS = [
  {
    ...ROW,
    name: 'register add',
    summary: 'Enter a Skill, a Connector or a Plugin into the one register, fixed to one version and its hash. It waits for two reviewers; nothing outside the register runs or loads.',
    who: 'a builder, with their own key (or the AI actor of a builder, with a grant)',
    args: [arg('folder', 'the folder of the entry: it holds SKILL.md, CONNECTOR.md or PLUGIN.md at its top')],
    options: [
      opt('wrote', 'list', 'the person word of a builder who wrote the entry (give it once for each); they cannot sign it as reviewers'),
      opt('fix', 'flag', 'this version is a security fix: it gets the shorter target time for its review'),
      REASON,
    ],
    run(input, env) {
      const dir = path.resolve(env.cwd, input.folder);
      const { files, skipped } = filesOf(dir);
      const kinds = ENTRY_KINDS.filter((k) => files.some((f) => f.path === DEFINITION_FILE[k]));
      if (kinds.length !== 1) fail('USAGE', `the folder holds ${kinds.length ? 'more than one' : 'none'} of SKILL.md, CONNECTOR.md and PLUGIN.md at its top; an entry is exactly one of the three`);
      const kind = kinds[0];
      const def = definitionOf(kind, files.find((f) => f.path === DEFINITION_FILE[kind]).bytes.toString('utf8'));
      const bare = def.tools.find((t) => !t.mark);
      if (bare) fail('USAGE', `the tool "${bare.name}" has no "reads" or "changes" mark in CONNECTOR.md; write it as "${bare.name}: reads" or "${bare.name}: changes"`);
      // A Plugin points to its members: each must be in the register (or proposed) already.
      const members = [];
      if (def.members.length) {
        const known = env.ask('register.list', {}).entries;
        for (const m of def.members) {
          const hits = known.filter((e) => e.kind === m.kind && e.name === m.name && e.version === m.version && (e.state === 'in' || e.state === 'waiting'));
          const hit = hits.find((e) => e.state === 'in') || hits.at(-1);
          if (!hit) fail('UNKNOWN', `the ${m.kind} "${m.name}" ${m.version} is not in the register; enter it first (orchard register add), a Plugin points to its members`);
          members.push(hit.id);
        }
      }
      const kept = files.map((f) => ({ path: f.path, id: keep(env, f.bytes, `the file ${f.path}`) }));
      const content = keep(env, manifestBytes({ kind, name: def.name, version: def.version, files: kept, tools: def.tools, members }), 'the manifest of the entry');
      env.store.flush();
      const payload = {
        kind,
        name: def.name,
        version: def.version,
        content: idToBytes(content, 'content'),
        tools: def.tools.map((t) => [t.name, t.mark]),
        members: members.map((id) => idToBytes(id, 'record')),
        wrote: input.wrote || [],
        fix: Boolean(input.fix),
      };
      if (input.reason) payload.why = textId(env, input.reason, 'the reason');
      return { ...env.act('register-propose', payload), skipped };
    },
    text: (d) =>
      [
        `Proposed the ${named(d)} for the register: ${d.entry}`,
        `  pinned to the hash ${d.hash} (${d.files} files${d.tools.length ? `, ${d.tools.length} tools` : ''}${d.members.length ? `, ${d.members.length} members` : ''})`,
        d.stopped ? `  The pool holds ${d.pool} reviewer${d.pool === 1 ? '' : 's'}: with fewer than two no entry enters. The owner names reviewers (orchard register reviewer-give).` : '  It enters when two different reviewers have signed it (orchard register review).',
        ...(d.blockedVersions.length ? [`  Another version of it is blocked (${d.blockedVersions.join(', ')}); its reviewers are shown the block.`] : []),
        ...(d.skipped.length ? [`  Left out (links and names that start with a dot): ${d.skipped.join(', ')}`] : []),
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'register review',
    summary: 'Sign a register entry as one of its two reviewers, or refuse it with a reason. You must hold the reviewer role, and you may not be the one who proposed it or who wrote it.',
    who: 'a reviewer of the register (a person whose key holds the role reviewer)',
    args: [ENTRY],
    options: [opt('no', 'flag', 'refuse the entry (with --reason): it does not enter, and a changed entry is proposed as a new version'), REASON],
    run(input, env) {
      const shown = env.ask('register.show', entryArgs(input.entry));
      const answer = input.no ? 'no' : 'yes';
      if (answer === 'no' && (typeof input.reason !== 'string' || !input.reason.trim())) fail('NEEDS_REASON', 'a refusal needs a reason: --reason "what is wrong"');
      const why = typeof input.reason === 'string' && input.reason.trim() ? textId(env, input.reason, 'the reason of the decision', { min: 3 }) : null;
      const done = env.act('approval-decide', { log: 'register', approval: idToBytes(shown.id, 'record'), answer, why });
      const after = env.ask('register.show', { entry: shown.id });
      return { id: done.id, entry: shown.id, kind: shown.kind, name: shown.name, version: shown.version, answer, state: after.state, signed: after.signed, otherBlocks: shown.otherBlocks, told: after.told };
    },
    text: (d) =>
      [
        d.answer === 'no' ? `Refused the ${named(d)} (${d.entry}); the decision is ${d.id}.` : `Signed the ${named(d)} (${d.entry}); the signature is ${d.id}.`,
        d.state === 'in' ? '  It is in the register now.' : d.state === 'waiting' ? `  ${d.signed} of 2 reviewers signed: it is not in the register yet.` : `  State: ${d.state}.`,
        ...(d.otherBlocks.length ? [`  Note: ${d.otherBlocks.length} block${d.otherBlocks.length === 1 ? '' : 's'} on other versions of it (orchard register show ${d.entry}).`] : []),
        ...(d.state === 'in' && d.told.length ? [`  Told about the newer version: ${d.told.join(', ')}`] : []),
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'register reviewers',
    summary: 'See the pool of reviewers and how many are in it. It warns when fewer than two are left, because then no new entry can enter.',
    who: WHO.person,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('register.reviewers', {});
    },
    text: (d) =>
      [
        `Reviewers of the register: ${d.have} (wanted: ${d.want}; target for a review: ${d.reviewDays} working days, for a security fix: ${d.fixDays})`,
        ...d.reviewers.map((r) => `  ${r.person}  ${r.keys.map(short).join(', ')}`),
        ...(d.stopped ? ['WARNING: fewer than two reviewers. No new entry and no new version enters the register; what is in it keeps running, and the deny list still works.'] : d.low ? [`Note: the pool is below the number wanted (${d.want}).`] : []),
        `The role is given by the owner${d.adminsGive ? ' or by two admins' : ''} (orchard register reviewer-give) and taken away by one admin or the owner (orchard register reviewer-take).`,
        ...d.events.map((e) => `  ${clock(e.at)}  ${e.what === 'give' ? 'given to' : 'taken from'} ${e.person ?? short(e.key)} by ${e.by.join(' and ')}`),
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'register waiting',
    summary: 'See the entries that wait for a review, so a reviewer who is free can take one. Orchard never assigns a reviewer.',
    who: WHO.person,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('register.waiting', {});
    },
    text: (d) => {
      const head = d.pool.stopped ? `The pool holds ${d.pool.have} reviewer${d.pool.have === 1 ? '' : 's'}: no entry can enter until there are two.` : `Reviewers in the pool: ${d.pool.have}.`;
      if (!d.entries.length) return `${head}\nNo entry waits for a review.`;
      return [
        head,
        ...table(['ID', 'KIND', 'NAME', 'VERSION', 'SIGNED', 'WANTED BY', 'YOU', 'NOTE'], d.entries.map((e) => [e.id, e.kind, e.name, e.version, `${e.signed} of 2`, `${day(e.due)}${e.late ? ' late' : ''}`, e.mine ? 'may sign' : '-', [e.fix ? 'security fix' : '', e.otherBlocks.length ? 'another version is blocked' : ''].filter(Boolean).join('; ') || '-'])),
        'Read it: orchard register show ID, orchard register file ID PATH. Sign it: orchard register review ID.',
      ].join('\n');
    },
  },
  {
    ...ROW,
    name: 'register list',
    summary: 'See every Skill, Connector and Plugin in the register, with version and state.',
    who: WHO.person,
    args: [],
    options: [opt('type', 'text', 'only this kind: skill, connector or plugin'), opt('state', 'text', 'only this state: waiting, in, refused or removed')],
    run(input, env) {
      const args = {};
      if (input.type) args.kind = input.type;
      if (input.state) args.state = input.state;
      return env.ask('register.list', args);
    },
    text: (d) => (d.entries.length ? table(ENTRY_HEAD, d.entries.map(entryLine)).join('\n') : 'The register holds no entry (orchard register add FOLDER).'),
  },
  {
    ...ROW,
    name: 'register show',
    summary: 'See one entry: its files, its members, its version, its reviewers, for a Connector which tools read and which change, and whether it is blocked, with the history of its blocks.',
    who: WHO.person,
    args: [ENTRY],
    options: [],
    run(input, env) {
      return env.ask('register.show', entryArgs(input.entry));
    },
    text: (d) => showLines(d).join('\n'),
  },
  {
    ...ROW,
    name: 'register file',
    summary: 'Read one file of an entry, as it is pinned: a review reads the code and the descriptions.',
    who: WHO.person,
    args: [ENTRY, arg('path', 'the path of the file inside the entry, as "orchard register show" lists it')],
    options: [],
    run(input, env) {
      return env.ask('register.file', { ...entryArgs(input.entry), path: input.path });
    },
    text: (d) => (typeof d.text === 'string' ? d.text : `${d.path}: ${d.size} bytes, not shown as text (${d.id})`),
  },
  {
    ...ROW,
    name: 'register deny',
    summary: 'Block one exact version of an entry at once, with a reason: any admin, any reviewer of the register, or the owner, alone. The deny list always wins.',
    who: 'an admin, a reviewer of the register, or the owner',
    args: [ENTRY],
    options: [REASON],
    run(input, env) {
      const id = entryId(env, input.entry);
      const why = textId(env, input.reason, 'the reason of the block', { min: 3 });
      return env.act('deny-block', { entry: idToBytes(id, 'record'), why });
    },
    text: (d) =>
      [
        `Blocked the ${named(d)} (${d.entry}): the block is ${d.block}. Its next call is refused.`,
        ...(d.plugins.length ? [`  These Plugins hold it and stop too: ${d.plugins.join(', ')}`] : []),
        `  ${TO_TOP}${d.told.length ? ` Told too: ${d.told.join(', ')}.` : ''} Each builder whose AI actor used it has a notice.`,
        `  A lift needs two different people: orchard register undeny ${d.block} --also KEYFILE --reason "…"`,
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'register undeny',
    summary: 'Lift a block from the deny list. It always takes two different people: an admin or the owner, plus a second admin, the owner or a reviewer. The block stays readable in the list.',
    who: 'two different people: an admin or the owner, and a second admin, the owner or a reviewer of the register',
    args: [arg('block', 'the id of the block (r_…), as "orchard register denied" shows it; or the entry it stands on')],
    options: [REASON, ALSO],
    run(input, env) {
      let block = input.block;
      if (!isId(block, 'record') || !env.ask('register.denied', {}).lines.some((l) => l.what === 'block' && l.id === block)) {
        const shown = env.ask('register.show', entryArgs(input.block));
        const standing = shown.blocks.find((b) => !b.lift);
        if (!standing) fail('UNKNOWN', `no block stands on the ${named(shown)}`);
        block = standing.id;
      }
      const why = textId(env, input.reason, 'the reason of the lift', { min: 3 });
      return env.act('deny-lift', { block: idToBytes(block, 'record'), why }, { also: input.also || [] });
    },
    text: (d) => `Lifted the block ${d.block} on the ${d.kind} "${d.name}" ${d.version} (${d.entry}), signed by ${d.by.join(' and ')}: ${d.lift}. The block stays in the list. ${TO_TOP}${d.told.length ? ` Told too: ${d.told.join(', ')}.` : ''}`,
  },
  {
    ...ROW,
    name: 'register denied',
    summary: 'See every block and every lift: who, when, which entry and version, and why.',
    who: WHO.person,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('register.denied', {});
    },
    text: (d) =>
      d.lines.length
        ? table(['WHEN', 'WHAT', 'ENTRY', 'VERSION', 'BY', 'BLOCK', 'REASON'], d.lines.map((l) => [clock(l.at), l.what === 'block' ? (l.standing ? 'block (stands)' : 'block (lifted)') : 'lift', `${l.kind ?? '?'} ${l.name ?? short(l.entry)}`, l.version ?? '-', l.by.join(' and '), short(l.block), l.why ? `orchard file show ${short(l.why)}` : '-'])).join('\n')
        : 'The deny list is empty.',
  },
  {
    ...ROW,
    name: 'register allow',
    summary: 'As the Director of a part of the tree, pick a register entry for the AI actors under you. You can only pick what is in the register.',
    who: 'the Director of a part of the tree (the builder who reports to the top)',
    args: [ENTRY],
    options: [REASON],
    run(input, env) {
      const payload = { entry: idToBytes(entryId(env, input.entry), 'record'), on: true };
      if (input.reason) payload.why = textId(env, input.reason, 'the reason');
      return env.act('register-pick', payload);
    },
    text: (d) => `Picked the ${named(d)} for the AI actors under you (${d.actors} now). ${d.kind === 'plugin' ? 'Its members come with it.' : ''}`.trim(),
  },
  {
    ...ROW,
    name: 'register take',
    summary: 'Take an entry away from the AI actors under you.',
    who: 'the Director of a part of the tree (the builder who reports to the top)',
    args: [ENTRY],
    options: [REASON],
    run(input, env) {
      const payload = { entry: idToBytes(entryId(env, input.entry), 'record'), on: false };
      if (input.reason) payload.why = textId(env, input.reason, 'the reason');
      return env.act('register-pick', payload);
    },
    text: (d) => `Took the ${named(d)} away from the AI actors under you: their next call of it is refused.`,
  },
  {
    ...ROW,
    name: 'register picks',
    summary: 'See what the Director above you picked from the register: what your AI actors may use.',
    who: WHO.person,
    args: [],
    options: [opt('person', 'text', 'the pick that holds for this builder (the owner, an admin or the auditor)')],
    run(input, env) {
      return env.ask('register.picks', input.person ? { person: input.person } : {});
    },
    text: (d) =>
      [
        d.director ? `The Director for ${d.person}: ${d.director}${d.isDirector ? ` (${d.actors} AI actors under them)` : ''}` : `No Director stands above ${d.person} (the reporting line is broken): their AI actors may use nothing.`,
        ...(d.entries.length ? table(ENTRY_HEAD, d.entries.map(entryLine)) : ['Nothing is picked: the AI actors may use nothing of the register.']),
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'register check',
    summary: 'Ask whether an entry may be used now, by one AI actor or at all: in the register, reviewed, not blocked, its content unchanged, picked.',
    who: WHO.key,
    args: [ENTRY],
    options: [opt('actor', 'text', 'the key id (y_…) of the AI actor that would use it'), opt('hash', 'text', 'the hash (f_…) of what is about to be loaded; it must equal the pinned one')],
    run(input, env) {
      const args = entryArgs(input.entry);
      if (input.actor) args.actor = input.actor;
      if (input.hash) args.hash = input.hash;
      return env.ask('register.usable', args);
    },
    text: (d) => (d.ok ? `Yes: the ${named(d.entry)} may be used${d.actor ? ` by ${short(d.actor)}` : ''}.` : `No (${d.why}): ${d.says}${d.ask.length ? ` Ask ${d.ask.join(', ')}.` : ''}`),
  },
  {
    ...ROW,
    name: 'register remove',
    summary: 'Remove an entry from the register. If something still uses it, the removal is refused and the users are listed.',
    who: 'the owner or an admin (the proposer, for an entry that is not in the register yet)',
    args: [ENTRY],
    options: [REASON],
    run(input, env) {
      const id = entryId(env, input.entry);
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('register-remove', { entry: idToBytes(id, 'record'), why });
    },
    text: (d) => `Took the ${named(d)} out of the register (${d.entry}; it was ${d.was}). The record stays readable.`,
  },
  {
    ...ROW,
    name: 'register reviewer-give',
    summary: 'Give the role "reviewer" to a key of a person: the owner (two admins only if the rule book allows it). Every giving is logged.',
    who: 'the owner (or two different admins, where the rule book allows it)',
    args: [KEY],
    options: [REASON, ALSO],
    run(input, env) {
      const key = idBytes(input.key, 'key', 'a key id');
      const body = reviewerBody(registerOf(env.store), input.key, true);
      const payload = { key, event: signedEvent(env, signersOf(env, input.also), body, input.key) };
      if (input.reason) payload.why = textId(env, input.reason, 'the reason');
      return env.act('reviewer-give', payload, { also: input.also || [] });
    },
    text: (d) => `The key ${d.key} (${d.person}) holds the reviewer role now. The pool holds ${d.pool} reviewer${d.pool === 1 ? '' : 's'} (wanted: ${d.want})${d.pool < 2 ? '; with fewer than two no entry enters' : ''}. ${TO_TOP}`,
  },
  {
    ...ROW,
    name: 'register reviewer-take',
    summary: 'Take the role "reviewer" away from a key at once, with a reason: one admin or the owner. What that person signed before stays.',
    who: 'one admin, or the owner',
    args: [KEY],
    options: [REASON],
    run(input, env) {
      const key = idBytes(input.key, 'key', 'a key id');
      const body = reviewerBody(registerOf(env.store), input.key, false);
      const why = textId(env, input.reason, 'the reason', { min: 3 });
      return env.act('reviewer-take', { key, why, event: signedEvent(env, [env.needSigner()], body, input.key) });
    },
    text: (d) => `Took the reviewer role from the key ${d.key} (${d.person}). The pool holds ${d.pool} reviewer${d.pool === 1 ? '' : 's'} (wanted: ${d.want})${d.pool < 2 ? '; with fewer than two no new entry enters, and what is in the register keeps running' : ''}. ${TO_TOP}`,
  },
  {
    ...ROW,
    name: 'tool log',
    summary: 'See the tool calls: builder, AI actor, entry, version, tool, reads or changes, time, allowed or denied. Yours, or with --all every call.',
    who: 'a builder for their own AI actors; the owner, an admin or the auditor for every call',
    args: [],
    options: [opt('all', 'flag', 'every tool call of the store (the owner, an admin or the auditor)'), opt('person', 'text', 'the calls of the AI actors of this builder (a person word)'), opt('after', 'number', 'start after this row number (default: 0)'), LIMIT],
    run(input, env) {
      const args = { all: Boolean(input.all) };
      if (input.person) args.person = input.person;
      if (Number.isSafeInteger(input.after)) args.after = input.after;
      if (Number.isSafeInteger(input.limit)) args.limit = input.limit;
      return env.ask('tools.log', args);
    },
    text: (d) =>
      d.rows.length
        ? table(['ROW', 'WHEN', 'BUILDER', 'ACTOR', 'ENTRY', 'VERSION', 'TOOL', 'MARK', 'RESULT'], d.rows.map((r) => [r.seq, clock(r.time), r.person, r.actor ? short(r.actor) : '-', r.name ? `${r.kind ?? 'unknown'} ${r.name}` : '-', r.version ?? '-', r.tool ?? '(load)', r.mark, r.ok ? 'allowed' : `denied (${r.why ?? '-'})`])).join('\n')
        : 'No tool call is written down.',
  },
  {
    ...ROW,
    name: 'uses',
    summary: 'Ask "who uses this?" for a Skill, a Connector or a Plugin: the Plugins that bundle it and the AI actors that may use it. So a thing in use is never removed without its users being named.',
    who: WHO.person,
    args: [ENTRY],
    options: [LINE],
    run(input, env) {
      const args = entryArgs(input.entry);
      if (input.line) args.line = input.line;
      return env.ask('register.users', args);
    },
    text: (d) => {
      const lines = [`Who uses the ${named(d.entry)} (${d.entry.id}, ${d.entry.state})?`];
      if (!d.used) lines.push('  Nothing that you may see uses it.');
      for (const p of d.plugins) lines.push(`  the Plugin "${p.name}" ${p.version} bundles it (${p.id}, ${p.state})`);
      for (const p of d.pickers) lines.push(`  the Director ${p} picked it`);
      for (const a of d.actors) lines.push(`  the AI actor ${a.name} of ${a.person} may use it${a.via !== d.entry.id ? ` (through ${short(a.via)})` : ''}`);
      if (d.graph) {
        for (const n of d.graph.nodes) lines.push(`  on the line ${d.graph.line}: ${n.path} (${n.id})`);
        for (const l of d.graph.bundledBy) lines.push(`  on the line ${d.graph.line}: ${l.path} bundles it`);
      }
      return lines.join('\n');
    },
  },
];
