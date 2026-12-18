// The commands of the Playbooks and of their team places.
// The names are those of the command list:
//   playbook check, playbook publish, playbook list, playbook show, playbook derive,
//   playbook reviewers, playbook retire, teamplace list, teamplace fill, teamplace clear,
//   teamplace empty
// with another spelling than the list, because a name of the command table is one or two
// words (as "register reviewer-give"):
//   playbook reviewer-add, playbook reviewer-remove   (the list: "playbook reviewer add",
//                                                      "playbook reviewer remove")
//   playbook owner-set                                (the list: "playbook owner set")
// and, beyond the list:
//   playbook graph   the parts of a Playbook as the graph holds them, each with its source,
//                    and "what depends on this piece" (the plan asks for that answer from the
//                    graph, and the list has no command for it)
//   playbook users   "who uses this?" for a Plugin: the Playbooks that name it
//
// WHICH STORE. Everything of a Playbook is in the Playbook store. A command finds it among
// the stores that are open: the store of --store when it is the Playbook store, else the
// one store of the kind "playbooks" that the list of the home store names and that was
// opened beside it with --with FOLDER. Every act and every ask is sent to that store.
//
// A Playbook comes into the store like every other file: "orchard read" in its working
// folder, with --store set to the Playbook store. "playbook publish" then names the change.

import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../../base/errors.mjs';
import { idToBytes, isId } from '../../base/hash.mjs';
import { storesOfKind } from '../../truth/company.mjs';
import { PHASES_DIR, PLAYBOOK_FILE, REFUSAL, TEAM_FILE, definitionAt, isPlaybookName, isPlaybookStore, parsePlaybook, playbookOf } from '../../truth/playbooks.mjs';
import { resolve } from '../../truth/refs.mjs';
import { MAIN_LINE as LINE, REASON, WHO, arg, day, opt, short, table, textId } from './kit.mjs';

export const GROUP = { name: 'playbooks', title: 'Playbooks and team places' };

const ROW = { group: 'playbooks', store: 'write', key: true };
const NAME = arg('playbook', 'the name of the Playbook, such as video-editor');
const VERSION = opt('version', 'text', 'the number of a published version (default: the newest)');

// The Playbook store among the open stores.
function playbookStore(env) {
  if (isPlaybookStore(env.store)) return env.store;
  const found = storesOfKind(env.store, 'playbooks').filter((s) => s !== env.store);
  if (found.length === 1) return found[0];
  if (found.length > 1) fail('USAGE', 'more than one Playbook store is open; open one (--with FOLDER), or name it with --store');
  return fail('USAGE', 'no Playbook store is open. Give its folder with --with FOLDER beside the home store, or with --store. A Playbook store is a store of class internal that the list of stores names with the kind "playbooks" (orchard store add FOLDER --store-kind playbooks --name NAME)');
}

const reasonIn = (env, store, text, min = 3) => textId({ store, now: env.now, needSigner: env.needSigner }, text, 'the reason', { min });
const optReason = (env, store, text) => (text === undefined ? undefined : reasonIn(env, store, text, 1));

function versionIn(text) {
  if (text === undefined) return undefined;
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 1) fail('USAGE', 'a version of a Playbook is a number, such as 2');
  return n;
}

// A person named on the command line: a person word, or the id of one of their keys.
function whoIn(text, field) {
  if (isId(text, 'key')) return { key: idToBytes(text, 'key') };
  return { [field]: String(text) };
}

const ownerText = (r) => (r.owner ? `${r.owner}${r.ownerVia === 'manager' ? ` (took it over from ${r.recordedOwner})` : ''}` : `NO OWNER (was ${r.recordedOwner}${r.manager ? `; waits for ${r.manager}` : ''})`);

// ── playbook check: a folder on this computer ────────────────────────────────

function readFolderFiles(dir) {
  const files = new Map();
  const take = (rel) => {
    const full = path.join(dir, ...rel.split('/'));
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      return;
    }
    if (!stat.isFile()) return;
    if (stat.size > 256 * 1024) {
      files.set(rel, null);
      return;
    }
    const bytes = fs.readFileSync(full);
    files.set(rel, bytes.includes(0) ? null : bytes.toString('utf8'));
  };
  take(PLAYBOOK_FILE);
  take(TEAM_FILE);
  let names = [];
  try {
    names = fs.readdirSync(path.join(dir, PHASES_DIR)).sort();
  } catch {
    names = [];
  }
  for (const name of names) if (name.endsWith('.md')) take(`${PHASES_DIR}/${name}`);
  return files;
}

// A PLAYBOOK.md in a folder above, or in a folder below (at most 6 deep, 5000 folders).
function nestedOnDisk(dir) {
  let up = path.dirname(dir);
  for (let i = 0; i < 40 && up !== path.dirname(up); i += 1, up = path.dirname(up)) {
    if (fs.existsSync(path.join(up, PLAYBOOK_FILE))) return { inner: dir, outer: up };
  }
  let seen = 0;
  const walk = (abs, depth) => {
    if (depth > 6 || seen > 5000) return null;
    let entries = [];
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      seen += 1;
      const full = path.join(abs, e.name);
      if (fs.existsSync(path.join(full, PLAYBOOK_FILE))) return { inner: full, outer: dir };
      const hit = walk(full, depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  return walk(dir, 0);
}

// ── playbook derive: the files of a version, written into a new folder ───────

// The top of PLAYBOOK.md with another name and the key "from".
function renamedTop(text, name, from) {
  const lines = text.split(/\r?\n/);
  if (lines[0].trim() !== '---') fail('FAULT', 'the PLAYBOOK.md of a published version has no block of keys');
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  const out = [];
  for (let i = 1; i < end; i += 1) {
    if (/^from:/.test(lines[i])) continue;
    if (/^name:/.test(lines[i])) {
      out.push(`name: ${name}`, `from: ${from}`);
      continue;
    }
    out.push(lines[i]);
  }
  return ['---', ...out, ...lines.slice(end)].join('\n');
}

const placeText = (r) => (r.filled ? (r.kind === 'actor' ? `${r.actorName || 'actor'} ${short(r.actor)} (of ${r.person})` : r.person) : `EMPTY (${r.why})`);

export const ROWS = [
  {
    name: 'playbook check',
    group: 'playbooks',
    summary: 'Check a Playbook folder on this computer before it is offered: an exact version for each Plugin, no circle in the phases, no Playbook inside another, one accountable builder per phase.',
    who: WHO.anyone,
    store: 'none',
    key: false,
    args: [arg('folder', 'the folder of the Playbook (default: the current folder)', { need: false })],
    options: [],
    run(input, env) {
      const dir = path.resolve(env.cwd, input.folder || '.');
      if (!fs.existsSync(path.join(dir, PLAYBOOK_FILE))) fail('UNKNOWN', `${dir} holds no ${PLAYBOOK_FILE}; a Playbook is a folder with that file`);
      const { def, problems } = parsePlaybook(path.basename(dir), readFolderFiles(dir));
      const nested = nestedOnDisk(dir);
      if (nested) problems.unshift({ rule: 'PLAYBOOK_NESTED', message: `the Playbook folder ${nested.inner} stands inside the Playbook folder ${nested.outer}; a Playbook is never put inside another`, next: 'move the inner folder out, beside the other; a Playbook that starts from another one names it with the key "from" (orchard playbook derive)' });
      if (problems.length) fail(REFUSAL, `${problems[0].rule}: ${problems[0].message}. Next step: ${problems[0].next}.${problems.length > 1 ? ` (${problems.length - 1} more: see the detail.)` : ''}`, { rule: problems[0].rule, next: problems[0].next, problems: problems.map((p) => ({ rule: p.rule, message: p.message, next: p.next })) });
      return { folder: dir, name: def.name, ok: true, phases: def.phases.map((p) => p.name), places: def.places.length, pieces: def.phases.reduce((n, p) => n + p.pieces.length, 0), plugins: def.plugins.map((p) => `${p.name}@${p.version}`) };
    },
    text: (d) => [`The Playbook "${d.name}" in ${d.folder} breaks no blocking rule.`, `Phases, in order: ${d.phases.join(', ')}. ${d.places} team place${d.places === 1 ? '' : 's'}, ${d.pieces} piece${d.pieces === 1 ? '' : 's'} of work.`, `Plugins: ${d.plugins.length ? d.plugins.join(', ') : 'none'}.`, 'Read it into the Playbook store (orchard read), then publish a version: orchard playbook publish NAME'].join('\n'),
  },
  {
    ...ROW,
    name: 'playbook publish',
    summary: 'Publish a version of a Playbook: the files of its folder at exactly one change. Only its owner or a reviewer can; a published version never changes. The first version makes you its owner.',
    who: 'the owner of the Playbook, or one of its reviewers',
    args: [NAME],
    options: [opt('change', 'text', 'the change that is published (default: the head of the line of --line)'), LINE, opt('path', 'text', 'the folder of the Playbook in the store (default: its name)'), REASON],
    run(input, env) {
      const s = playbookStore(env);
      if (input.change && input.line) fail('USAGE', 'name the change, or the line whose head is published, not both');
      const change = input.change || resolve(s, input.line || 'main');
      if (!isId(change, 'change')) fail('BAD_ID', `"${String(change).slice(0, 80)}" is not the id of a change (c_…)`);
      const have = isPlaybookName(input.playbook) ? playbookOf(s, input.playbook, env.now) : null;
      const folder = input.path || (have ? have.folder : input.playbook);
      const payload = { name: input.playbook, change: idToBytes(change, 'change'), folder, why: reasonIn(env, s, input.reason) };
      if (!have && s.change(change)) {
        // Where it came from is said with the first version, as its files say it.
        const { def } = definitionAt(s, change, folder);
        if (def && def.from) payload.from = `${def.from.name}@${def.from.n}`;
      }
      return env.act('playbook-publish', payload, { store: s });
    },
    text: (d) => [`Published version ${d.version} of the Playbook "${d.name}": the folder ${d.folder} at the change ${d.change}.`, d.first ? `It is a new Playbook, and you (${d.owner}) are its owner.${d.from ? ` It came from ${d.from}.` : ''}` : `Its owner: ${d.owner || 'nobody now'}.`, 'This version never changes. Fill its team places: orchard teamplace list ' + d.name].join('\n'),
  },
  {
    ...ROW,
    name: 'playbook list',
    summary: 'See the Playbooks you may read, each with its owner and newest version, and which have no owner or are retired.',
    who: WHO.key,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('playbook.list', {}, { store: playbookStore(env) });
    },
    text: (d) =>
      [
        ...(d.rows.length ? table(['PLAYBOOK', 'OWNER', 'VERSION', 'PUBLISHED', 'REVIEWERS', 'STATE'], d.rows.map((r) => [r.name, ownerText(r), r.versions, r.newest ? day(r.newest.at) : '-', r.reviewers.length, [r.retired ? 'RETIRED' : 'in use', r.noOwner ? 'no owner' : null].filter(Boolean).join(', ')])) : ['No Playbook is published in this store yet.']),
        ...(d.noOwner ? [`${d.noOwner} Playbook${d.noOwner === 1 ? ' has' : 's have'} no owner: the manager named names a new one (orchard playbook owner-set).`] : []),
        ...(d.retired ? [`${d.retired} ${d.retired === 1 ? 'is' : 'are'} retired: no new run starts on a retired Playbook; every version stays readable.`] : []),
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'playbook show',
    summary: 'See one Playbook: its phases in order, its team places, the exact versions of its Plugins, and where it came from.',
    who: WHO.key,
    args: [NAME],
    options: [VERSION],
    run(input, env) {
      const args = { name: input.playbook };
      const n = versionIn(input.version);
      if (n !== undefined) args.version = n;
      return env.ask('playbook.show', args, { store: playbookStore(env) });
    },
    text: (d) =>
      [
        `The Playbook "${d.name}"${d.title && d.title !== d.name ? ` (${d.title})` : ''}: version ${d.version.n} of ${d.versions}, published ${day(d.version.at)} by ${d.version.by}; the folder ${d.version.folder} at the change ${d.version.change}.`,
        `Owner: ${ownerText(d)}. Reviewers: ${d.reviewers.length ? d.reviewers.join(', ') : 'none'}.${d.retired ? ` RETIRED since ${day(d.retiredAt)}.` : ''}`,
        d.from ? `It came from version ${d.from.n} of the Playbook "${d.from.name}".` : 'It was started new (it names no Playbook it came from).',
        ...(d.goal ? [`Goal: ${d.goal}`] : []),
        `The builder whose Playbook it is: the place "${d.builder}".`,
        'Plugins, each with its one exact version:',
        ...(d.plugins.length ? table(['  PLUGIN', 'VERSION', 'IN THE REGISTER'], d.plugins.map((p) => [`  ${p.name}`, p.version, p.entry ? p.state : 'no'])) : ['  none']),
        'Phases, in order:',
        ...d.phases.flatMap((ph, i) => [
          `  ${i + 1}. ${ph.name}${ph.readOnly ? ' (read-only)' : ''}: accountable ${ph.accountable || '-'}${ph.after.length ? `; after ${ph.after.join(', ')}` : ''}. Done when: ${ph.doneWhen || '-'}`,
          ...ph.pieces.map((x) => `       ${x.id}: ${x.actor ? `AI actor ${x.actor}, ` : ''}builder ${x.builder || '-'}${x.after.length ? `; after ${x.after.join(', ')}` : ''}. Done when: ${x.doneWhen || '-'}`),
        ]),
        'Team places:',
        ...table(['  PLACE', 'KIND', 'PERSONA', 'OF', 'FILLED BY'], d.places.map((r) => [`  ${r.name}`, r.kind, r.persona || '-', r.of || '-', r.filled ? (r.kind === 'actor' ? `${short(r.actor)} (of ${r.person})` : r.person) : `EMPTY (${r.why})`])),
        ...d.problems.map((p) => `Problem: ${p.rule}: ${p.message}.`),
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'playbook derive',
    summary: 'Start a new Playbook from an existing one: its files are written into a new folder of your working folder, with the key "from", so its origin is always known. Read the folder in and publish it as a Playbook of its own.',
    who: WHO.builder,
    folder: true,
    args: [arg('from', 'the Playbook to start from'), arg('name', 'the name of the new Playbook: small letters, digits and dashes')],
    options: [VERSION],
    run(input, env) {
      if (!isPlaybookName(input.name)) fail('USAGE', 'a Playbook is named by a short word: small letters, digits and dashes, at most 40');
      if (input.name === input.from) fail('USAGE', 'the new Playbook has another name than the one it starts from');
      const s = playbookStore(env);
      const dir = path.join(env.folder, input.name);
      if (fs.existsSync(dir)) fail('EXISTS', `${dir} is there already; nothing is overwritten`);
      const args = { name: input.from };
      const n = versionIn(input.version);
      if (n !== undefined) args.version = n;
      const got = env.ask('playbook.files', args, { store: s });
      const from = `${got.name}@${got.version}`;
      const written = [];
      for (const f of got.files) {
        const parts = f.path.split('/');
        if (parts.some((part) => !part || part === '.' || part === '..' || /[\\:]/.test(part))) continue;
        const full = path.join(dir, ...parts);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, f.path === PLAYBOOK_FILE ? renamedTop(f.text, input.name, from) : f.text, { flag: 'wx' });
        written.push(f.path);
      }
      return { name: input.name, from, folder: dir, written: written.length, left: got.left };
    },
    text: (d) => [`Wrote ${d.written} file${d.written === 1 ? '' : 's'} of ${d.from} into ${d.folder}, as the new Playbook "${d.name}". Its PLAYBOOK.md says where it came from (from: ${d.from}).`, ...(d.left.length ? [`Not written (hidden, not text or too large): ${d.left.join(', ')}`] : []), `Change it, then: orchard playbook check ${d.folder}; orchard read (into the Playbook store); orchard playbook publish ${d.name}`].join('\n'),
  },
  {
    ...ROW,
    name: 'playbook reviewers',
    summary: 'See the owner and the reviewers of a Playbook. Only they may publish a version of it. It also shows a Playbook with no owner, a retired one, and a hand-over that waits.',
    who: WHO.key,
    args: [NAME],
    options: [],
    run(input, env) {
      return env.ask('playbook.reviewers', { name: input.playbook }, { store: playbookStore(env) });
    },
    text: (d) =>
      [
        `The Playbook "${d.name}": owner ${ownerText(d)}.${d.retired ? ` RETIRED since ${day(d.retiredAt)}.` : ''}`,
        ...(d.reviewers.length ? table(['REVIEWER', 'ADDED', 'BY', 'CAN PUBLISH NOW'], d.reviewers.map((r) => [r.person, day(r.at), r.by || '-', r.can ? 'yes' : 'no'])) : ['It has no reviewer.']),
        ...(d.mayAdd ? [] : ['It has no owner, so no reviewer is added; its reviewers still publish, and an admin still removes one.']),
        ...d.handovers.map((h) => `A hand-over to ${h.to} waits (${short(h.id)}, asked ${day(h.asked)} by ${h.by}): for the yes of ${h.deciders.join(' and ')}.`),
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'playbook reviewer-add',
    summary: 'As the owner of a Playbook, name a person as one of its reviewers. A reviewer is always a person, never an AI actor.',
    who: 'the owner of the Playbook',
    args: [NAME, arg('person', 'the person word of the reviewer, or the id of one of their keys (y_…)')],
    options: [REASON],
    run(input, env) {
      const s = playbookStore(env);
      const payload = { name: input.playbook, ...whoIn(input.person, 'person') };
      const why = optReason(env, s, input.reason);
      if (why) payload.why = why;
      return env.act('playbook-reviewer-add', payload, { store: s });
    },
    text: (d) => `${d.person} is a reviewer of the Playbook "${d.name}" now and may publish a version of it. Its reviewers: ${d.reviewers.join(', ')}.`,
  },
  {
    ...ROW,
    name: 'playbook reviewer-remove',
    summary: 'Take a reviewer off a Playbook at once: its owner, or any admin.',
    who: 'the owner of the Playbook, or an admin',
    args: [NAME, arg('person', 'the person word of the reviewer')],
    options: [REASON],
    run(input, env) {
      const s = playbookStore(env);
      return env.act('playbook-reviewer-remove', { name: input.playbook, person: input.person, why: reasonIn(env, s, input.reason) }, { store: s });
    },
    text: (d) => `${d.person} is no reviewer of the Playbook "${d.name}" any more (removed as ${d.as === 'admin' ? 'an admin' : 'its owner'}). Its reviewers: ${d.reviewers.length ? d.reviewers.join(', ') : 'none'}. What that person published stays.`,
  },
  {
    ...ROW,
    name: 'playbook owner-set',
    summary: 'Name a new owner for a Playbook. It counts only when that person says yes (orchard approval decide); when a manager does it for an owner who is away, the person one step up must approve too.',
    who: 'the owner of the Playbook, or the manager of its owner (with a reason)',
    args: [NAME, arg('person', 'the person word of the new owner, or the id of one of their keys (y_…)')],
    options: [REASON],
    run(input, env) {
      const s = playbookStore(env);
      const shown = env.ask('playbook.show', { name: input.playbook }, { store: s });
      const route = shown.me.route === 'manager' ? 'manager' : 'owner';
      const payload = { name: input.playbook, ...whoIn(input.person, 'to'), route };
      if (route === 'manager') {
        if (shown.me.up) payload.up = shown.me.up;
        payload.why = reasonIn(env, s, input.reason);
      } else {
        const why = optReason(env, s, input.reason);
        if (why) payload.why = why;
      }
      return env.act('playbook-owner-set', payload, { store: s });
    },
    text: (d) => [`Asked: ${d.to} becomes the owner of the Playbook "${d.name}" (${d.id}).`, `Nothing moves until ${d.deciders.join(' and ')} said yes: orchard approval decide ${d.id} yes`, d.route === 'manager' ? `You asked as the manager of its owner (${d.from}); the old owner sees it on their board.` : 'Its reviewers stay as they are.'].join('\n'),
  },
  {
    ...ROW,
    name: 'playbook retire',
    summary: 'Retire a Playbook that is no longer used, with a reason, or bring it back (--back). No new run starts on a retired one; nothing is deleted. By its owner, or by the owner\'s manager when it has none; never by an admin.',
    who: 'the owner of the Playbook, or the manager of its last owner when it has none',
    args: [NAME],
    options: [opt('back', 'flag', 'bring a retired Playbook back'), REASON],
    run(input, env) {
      const s = playbookStore(env);
      const payload = { name: input.playbook, why: reasonIn(env, s, input.reason) };
      if (input.back) payload.back = true;
      return env.act('playbook-retire', payload, { store: s });
    },
    text: (d) => (d.retired ? `Retired the Playbook "${d.name}". No new run starts on it; runs under way finish on their version; its ${d.versions} version${d.versions === 1 ? '' : 's'} stay readable. Bring it back with: orchard playbook retire ${d.name} --back --reason "…"` : `Brought the Playbook "${d.name}" back: runs start on it again.`),
  },
  {
    ...ROW,
    name: 'playbook graph',
    summary: 'See a Playbook as the graph holds it: its phases, its Plugins, its team places and its pieces of work, each with its source; with a piece (phase/piece), what depends on that piece.',
    who: WHO.key,
    args: [NAME, arg('piece', 'a piece of work, as phase/piece: show what depends on it', { need: false })],
    options: [LINE],
    run(input, env) {
      const args = { name: input.playbook };
      if (input.line) args.line = input.line;
      if (input.piece) args.piece = input.piece;
      return env.ask('playbook.graph', args, { store: playbookStore(env) });
    },
    text: (d) =>
      [
        `The Playbook "${d.playbook.name}" on the line ${d.line} (${d.playbook.source.path}):`,
        ...table(['  KIND', 'NAME', 'SOURCE', 'LINKS'], [
          ...d.phases.map((p) => ['  phase', p.name, `${p.source.path}:${p.source.line}`, [p.accountable ? `accountable ${p.accountable}` : null, p.waitsFor.length ? `waits for ${p.waitsFor.join(', ')}` : null].filter(Boolean).join('; ')]),
          ...d.plugins.map((p) => ['  plugin', `${p.name}@${p.version || '?'}`, `${p.source.path}:${p.source.line}`, p.file ? `its file: ${p.file.path}` : '']),
          ...d.places.map((p) => ['  place', p.name, `${p.source.path}:${p.source.line}`, p.worksFor ? `works for ${p.worksFor}` : '']),
          ...d.pieces.map((p) => ['  piece', p.id, `${p.source.path}:${p.source.line}`, [p.actor ? `done by ${p.actor}` : null, p.builder ? `allotted to ${p.builder}` : null, p.dependsOn.length ? `depends on ${p.dependsOn.join(', ')}` : null].filter(Boolean).join('; ')]),
        ]),
        ...(d.piece ? [d.dependents.length ? `What depends on ${d.piece}: ${d.dependents.map((x) => `${x.id} (${x.source.path}:${x.source.line})`).join(', ')}` : `Nothing depends on ${d.piece}.`] : []),
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'playbook users',
    summary: 'Who uses this? For a Plugin: the Playbooks whose newest version names it, before anyone changes or removes it.',
    who: WHO.key,
    args: [arg('plugin', 'the name of the Plugin')],
    options: [opt('version', 'text', 'only this exact version of the Plugin'), LINE],
    run(input, env) {
      const args = { plugin: input.plugin };
      if (input.version) args.version = input.version;
      if (input.line) args.line = input.line;
      return env.ask('playbook.users', args, { store: playbookStore(env) });
    },
    text: (d) =>
      [
        d.playbooks.length ? `The Plugin "${d.plugin}"${d.version ? ` ${d.version}` : ''} is used by:` : `No published Playbook you may read names the Plugin "${d.plugin}"${d.version ? ` ${d.version}` : ''}.`,
        ...(d.playbooks.length ? table(['  PLAYBOOK', 'VERSION', 'NAMES', 'OWNER', 'STATE'], d.playbooks.map((p) => [`  ${p.name}`, p.version, `${p.plugin}@${p.pluginVersion}`, p.owner || 'no owner', p.retired ? 'RETIRED' : 'in use'])) : []),
        ...d.nodes.map((n) => `On the line ${d.line}: ${n.path}:${n.line} names ${n.names}.`),
      ].join('\n'),
  },
  {
    ...ROW,
    name: 'teamplace list',
    summary: 'See the team places of a Playbook and who fills each: a registered builder or a registered AI actor.',
    who: WHO.key,
    args: [NAME],
    options: [VERSION],
    run(input, env) {
      const args = { name: input.playbook };
      const n = versionIn(input.version);
      if (n !== undefined) args.version = n;
      return env.ask('places.list', args, { store: playbookStore(env) });
    },
    text: (d) => [`The team places of the Playbook "${d.name}", version ${d.version}:`, ...table(['PLACE', 'KIND', 'PERSONA', 'OF', 'FILLED BY'], d.rows.map((r) => [r.place, r.kind, r.persona || '-', r.of || '-', placeText(r)])), d.empty ? `${d.empty} place${d.empty === 1 ? ' is' : 's are'} empty: no run starts until each is filled (orchard teamplace fill ${d.name} PLACE WHO).` : 'Every place is filled.'].join('\n'),
  },
  {
    ...ROW,
    name: 'teamplace fill',
    summary: 'Fill a team place with a registered builder (a builder place) or a registered AI actor of the allotted builder (an AI actor place). A builder place is never filled by an AI actor.',
    who: 'the owner of the Playbook; for an AI actor place also the builder behind it',
    args: [NAME, arg('place', 'the team place'), arg('who', 'for a builder place: the person word of the builder; for an AI actor place: the key id of the AI actor (y_…)')],
    options: [REASON],
    run(input, env) {
      const s = playbookStore(env);
      const payload = { name: input.playbook, place: input.place };
      if (isId(input.who, 'key')) payload.actor = idToBytes(input.who, 'key');
      else payload.person = input.who;
      const why = optReason(env, s, input.reason);
      if (why) payload.why = why;
      return env.act('place-fill', payload, { store: s });
    },
    text: (d) => [`The place "${d.place}" (${d.kind}, ${d.persona || 'no persona'}) of the Playbook "${d.name}" is filled by ${d.kind === 'actor' ? `the AI actor ${d.actorName} ${short(d.actor)} of ${d.person}` : d.person}.`, d.empty.length ? `Still empty: ${d.empty.join(', ')}.` : 'Every place is filled.'].join('\n'),
  },
  {
    ...ROW,
    name: 'teamplace clear',
    summary: 'Empty a team place. It goes on the list of places to fill.',
    who: 'the owner of the Playbook, or the builder who fills the place',
    args: [NAME, arg('place', 'the team place')],
    options: [REASON],
    run(input, env) {
      const s = playbookStore(env);
      const payload = { name: input.playbook, place: input.place };
      const why = optReason(env, s, input.reason);
      if (why) payload.why = why;
      return env.act('place-clear', payload, { store: s });
    },
    text: (d) => `The place "${d.place}" of the Playbook "${d.name}" is empty and on the list of places to fill (orchard teamplace empty).`,
  },
  {
    ...ROW,
    name: 'teamplace empty',
    summary: 'List the empty team places that someone must fill, each with the Playbook and the person it waits for.',
    who: WHO.key,
    args: [],
    options: [],
    run(input, env) {
      return env.ask('places.empty', {}, { store: playbookStore(env) });
    },
    text: (d) => (d.rows.length ? table(['PLAYBOOK', 'PLACE', 'KIND', 'PERSONA', 'OF', 'WHY EMPTY', 'WAITS FOR'], d.rows.map((r) => [r.playbook, r.place, r.kind, r.persona || '-', r.of || '-', r.why, r.for || 'nobody'])).join('\n') : 'No team place is empty.'),
  },
];
