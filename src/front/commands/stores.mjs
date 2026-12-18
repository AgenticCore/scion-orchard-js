// The commands of the stores of a company:
//   store add, store list, store show, store rename, store archive, store restore
//
// The store of --store is the home store: it holds the list. A further store of the company
// is opened beside it with --with FOLDER (an option of every command). truth/company.mjs is
// the contract.
//
// Archive and restore write two records each: one into the list of the home store, one into
// the store itself (so that it is read-only also when it is opened alone). The store itself
// is reached only when it is open beside the home store: give its folder with --with. Each
// command looks first at what is done already and does only the rest, so that it can be run
// again after a step was refused.

import path from 'node:path';
import { fail } from '../../base/errors.mjs';
import { storeIdBytes } from '../../door/stores.mjs';
import { idToBytes } from '../../base/hash.mjs';
import { STORE_KINDS, liftsOf, ownArchive } from '../../truth/stores.mjs';
import { openStore } from '../../truth/store.mjs';
import { REASON, WHO, arg, day, opt, short, table, textId } from './kit.mjs';

export const GROUP = { name: 'stores', title: 'The stores of a company' };

const WITH = 'Its folder is given with --with FOLDER';
// The reason of a change to the list of stores is needed (the act refuses without one), so
// the help says so.
const NEED_REASON = { ...REASON, about: 'why, in a sentence of at least 3 characters', need: true };
const reasonIn = (env, store, text) => textId({ store, now: env.now, needSigner: env.needSigner }, text, 'the reason', { min: 3 });
const kindNote = (r) => (r.home || r.says === undefined || r.says === r.kind ? '' : r.says === null ? '; the store itself does not say its kind (run "store add" again with --with)' : `; the store itself says "${r.says}"`);
const stateOf = (r) => `${r.archived ? 'archived' : r.marked === true ? 'archived (the store itself says so; the list does not)' : 'in use'}${kindNote(r)}`;

// The id and the class of the store in a folder, as the store itself says them.
function lookAt(env, folder) {
  const dir = path.resolve(env.cwd, folder);
  const open = [env.store, ...env.with].find((s) => path.resolve(s.dir) === dir);
  if (open) return { id: open.id, cls: open.genesis.cls, dir };
  const store = openStore(dir, { readOnly: true });
  try {
    return { id: store.id, cls: store.genesis.cls, dir };
  } finally {
    store.close();
  }
}

export const ROWS = [
  {
    name: 'store add',
    group: 'stores',
    summary: 'Put a store on the list of the stores of this company, with its kind. Its class is the one it was made with (orchard init --class) and decides whether its content may ever leave. Give the folder of the store with --with as well: the store then gets its own mark of the kind, so that it knows its kind when it is opened alone. For a store the list names already with the same kind, this writes only the missing mark.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('folder', 'the folder of the store that joins (it was made with "orchard init")')],
    options: [
      opt('store-kind', 'choice', 'the kind of the store: code, product (internal), notes (one per team), assets (the design asset store, internal) or playbooks (internal)', { need: true, choices: [...STORE_KINDS] }),
      opt('name', 'text', 'the name of the store on the list: a short word, such as marketing-notes', { need: true }),
      opt('team', 'text', 'for a notes store: the team it belongs to'),
      NEED_REASON,
    ],
    run(input, env) {
      const seen = lookAt(env, input.folder);
      const kind = input['store-kind'];
      const payloadFor = (store) => {
        const payload = { id: storeIdBytes(seen.id), kind, cls: seen.cls, name: input.name, why: reasonIn(env, store, input.reason) };
        if (input.team !== undefined) payload.team = input.team;
        return payload;
      };
      // Two records: the line of the list of the home store, and the store's own
      // mark of its kind in its own log, so that it knows its kind when it is opened alone.
      // Each is written only when it is missing, so the command can be run again.
      const target = env.with.find((s) => s.id === seen.id) || null;
      const explicit = (store) => env.ask('stores.list', { all: true }, store ? { store } : {}).rows.find((r) => r.id === seen.id && r.added !== null) || null;
      const have = explicit(null);
      let listed = null;
      let marked = null;
      // (A store of another kind on the list: the door refuses it with its own words.)
      if (!have || have.kind !== kind) listed = env.act('store-add', payloadFor(env.store));
      if (target) {
        const own = explicit(target);
        if (own && own.kind !== kind) fail('EXISTS', `the store itself says that it is of the kind "${own.kind}", and the kind of a store is never said a second time; the list ${listed ? 'now says' : 'says'} "${kind}". See: orchard health`);
        if (!own) marked = env.act('store-add', payloadFor(target), { store: target });
      }
      if (!listed && !marked) fail('EXISTS', target || seen.id === env.store.id ? `the store ${seen.id} is on the list already, as "${have.name}" (${have.kind}), and the store itself says so too` : `the store ${seen.id} is on the list already, as "${have.name}" (${have.kind}). To write the store's own mark of its kind as well, run this again with its folder: --with FOLDER`);
      const said = listed || marked;
      const own = seen.id === env.store.id;
      return { folder: seen.dir, store: seen.id, kind: said.kind, class: said.class, name: listed ? said.name : have.name, team: said.team, listed: Boolean(listed), marked: Boolean(marked) || own, open: Boolean(target) || own };
    },
    text: (d) =>
      [
        d.listed ? `Added the store "${d.name}" (${d.kind}, class ${d.class}${d.team ? `, team ${d.team}` : ''}) to the list.` : `The store "${d.name}" (${d.kind}) was on the list already; wrote the mark of its kind into the store itself.`,
        `Its id: ${d.store}`,
        ...(d.listed && d.marked ? ['The store itself says its kind too, so it knows it when it is opened alone.'] : []),
        ...(d.open ? [] : [`The store itself was not open, so it does not say its kind yet: opened alone it does not know it. Run this again with its folder: --with "${d.folder}"`]),
        d.class === 'code' ? 'A code store may leave through the Git door and the CI door, after the outbound check.' : `A store of class ${d.class} never leaves: every outside door refuses it (orchard store show ${d.name}).`,
        `Open it beside this store with: --with "${d.folder}"`,
      ].join('\n'),
  },
  {
    name: 'store list',
    group: 'stores',
    summary: 'List the stores of this company, each with its kind and class. An archived store is shown only with --all, or when it is asked for by name.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [],
    options: [opt('all', 'flag', 'also what is archived, removed or ended'), opt('name', 'text', 'only the store of this name, also when it is archived')],
    run(input, env) {
      const args = {};
      if (input.all) args.all = true;
      if (input.name !== undefined) args.name = input.name;
      return env.ask('stores.list', args);
    },
    text: (d) =>
      [
        ...(d.rows.length ? table(['NAME', 'KIND', 'CLASS', 'TEAM', 'STATE', 'OPEN', 'ID'], d.rows.map((r) => [`${r.name}${r.home ? ' (home)' : ''}`, r.kind, r.class, r.team || '-', stateOf(r), r.open ? 'yes' : 'no', r.id])) : ['No store of that name is on the list.']),
        ...(d.archived ? [`${d.archived} archived store${d.archived === 1 ? ' is' : 's are'} not shown (--all).`] : []),
      ].join('\n'),
  },
  {
    name: 'store show',
    group: 'stores',
    summary: 'Show one store of the list: its kind, its class, its names, and which outside doors refuse it.',
    who: WHO.key,
    store: 'write',
    key: true,
    args: [arg('store', 'the name or the id of the store')],
    options: [],
    run(input, env) {
      return env.ask('stores.show', { store: input.store });
    },
    text: (d) =>
      [
        `The store "${d.name}"${d.home ? ' (the home store: it holds the list)' : ''}: kind ${d.kind}, class ${d.class}${d.team ? `, team ${d.team}` : ''}; ${stateOf(d)}${d.archivedAt ? ` since ${day(d.archivedAt)}` : ''}.`,
        `Its id: ${d.id}`,
        d.added ? `On the list since ${day(d.added)}${d.by ? `, added by ${d.by}` : ''}. First name: ${d.first}.${d.renamed ? ` Renamed ${d.renamed} time${d.renamed === 1 ? '' : 's'}: ${d.names.map((n) => `${n.name} (${day(n.at)})`).join(', ')}.` : ''}` : 'It is not named in the list yet: its kind and name are worked out from its first record.',
        d.open ? 'It is open here.' : `It is not open here. ${WITH}.`,
        d.mayLeave ? 'Its content may leave through the Git door and the CI door, after the outbound check.' : `Its content never leaves: the class of a store is never changed.`,
        ...table(['OUTSIDE DOOR', 'REFUSES IT', 'HELD BY', 'WHY'], d.doors.map((x) => [x.door, x.refuses ? 'yes' : x.on === false ? 'closed (rule doors.on)' : 'no', x.held, x.why])),
        'Who reads and writes it is in its own access rules: orchard access show --store FOLDER',
      ].join('\n'),
  },
  {
    name: 'store rename',
    group: 'stores',
    summary: 'Give a store another name on the list. Its id, its history, its class and its access rules stay as they are.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('store', 'the name or the id of the store'), arg('to', 'the new name: a short word')],
    options: [NEED_REASON],
    run(input, env) {
      const shown = env.ask('stores.show', { store: input.store });
      return env.act('store-rename', { id: storeIdBytes(shown.id), name: input.to, why: reasonIn(env, env.store, input.reason) });
    },
    text: (d) => `The store "${d.was}" is now named "${d.name}" (${d.kind}, class ${d.class}). Its id is the same: ${d.store}`,
  },
  {
    name: 'store archive',
    group: 'stores',
    summary: 'Put a store away: it becomes read-only and leaves normal search. Nothing in it is removed, and it can be brought back.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('store', 'the name or the id of the store')],
    options: [NEED_REASON],
    run(input, env) {
      const shown = env.ask('stores.show', { store: input.store });
      const target = env.with.find((s) => s.id === shown.id) || null;
      const id = storeIdBytes(shown.id);
      let listed = false;
      let marked = false;
      if (!shown.archived) {
        env.act('store-archive', { id, why: reasonIn(env, env.store, input.reason) });
        listed = true;
      }
      if (target && !ownArchive(target)) {
        env.act('store-archive', { id, home: idToBytes(env.store.id, 'record'), why: reasonIn(env, target, input.reason) }, { store: target });
        marked = true;
      }
      if (!listed && !marked) fail('EXISTS', target ? `the store "${shown.name}" is archived already` : `the store "${shown.name}" is archived on the list already. To mark the store itself as well, run this again with its folder: --with FOLDER`);
      return { store: shown.id, name: shown.name, listed, marked, open: Boolean(target) };
    },
    text: (d) => [`Archived the store "${d.name}" (${short(d.store)}): ${[d.listed ? 'the list says so' : null, d.marked ? 'the store itself is read-only now' : null].filter(Boolean).join(', and ')}. Nothing in it was removed.`, ...(d.open ? [] : [`The store itself was not open, so it is not marked yet and still takes writes when it is opened alone. Run this again with its folder: --with FOLDER`]), `Bring it back with: orchard store restore ${d.name}`].join('\n'),
  },
  {
    name: 'store restore',
    group: 'stores',
    summary: 'Bring an archived store back: it takes writes again and is in normal search again.',
    who: WHO.owner,
    store: 'write',
    key: true,
    args: [arg('store', 'the name or the id of the store')],
    options: [NEED_REASON],
    run(input, env) {
      const shown = env.ask('stores.show', { store: input.store });
      const target = env.with.find((s) => s.id === shown.id) || null;
      const own = target ? ownArchive(target) : null;
      const id = storeIdBytes(shown.id);
      let listed = false;
      let marked = false;
      // First the list: it names the store's own archive record, and that lifts the mark
      // far enough for the second record to be written into the store itself.
      if (shown.archived || (own && !liftsOf(env.store).has(own.record))) {
        const payload = { id, why: reasonIn(env, env.store, input.reason) };
        if (own) payload.of = idToBytes(own.record, 'record');
        env.act('store-restore', payload);
        listed = true;
      }
      if (target && own) {
        env.act('store-restore', { id, why: reasonIn(env, target, input.reason) }, { store: target });
        marked = true;
      }
      if (!listed && !marked) fail('UNKNOWN', `the store "${shown.name}" is not archived`);
      return { store: shown.id, name: shown.name, listed, marked, open: Boolean(target) };
    },
    text: (d) => [`Brought the store "${d.name}" (${short(d.store)}) back${d.marked ? ': it takes writes again' : ' on the list'}.`, ...(d.open ? [] : [`The store itself was not open. If it was marked as archived, it is still read-only: run this again with its folder (--with FOLDER).`])].join('\n'),
  },
];
