// The door of the list of stores: the acts by which a store joins
// the company, gets another name, is put away and is brought back, and the asks that read
// the list. truth/company.mjs is the contract; truth/stores.mjs says what a record means.
//
//   store-add     { id, kind, cls, name, team, why }   by the owner of the home store. In the
//                                                      store itself (id is the store the
//                                                      request is for): ITS OWN MARK of the
//                                                      kind, by its owner, so that it knows
//                                                      its kind when it is opened alone
//                                                      (truth/stores.mjs, ownKind)
//   store-rename  { id, name, why }                    by the owner of the home store
//   store-archive { id, home, why }                    in the list: by the owner of the home
//                                                      store. In the store itself (id is the
//                                                      store the request is for): by ITS owner
//   store-restore { id, of, why }                      the same two places
//
// Each is on the short list of the admin log and raises an alert to the owner, the auditor
// and the admins. Never the key of an AI actor or a machine.
//
//   stores.list { all, name }   the list. An archived store is left out, unless `all` is
//                               true or `name` is its name
//   stores.show { store }       one entry by id or name, and which outside doors refuse it
//
// WHAT NEVER CHANGES. The id of a store is the hash of its first record, so a rename keeps
// the id, the history, the class and the access rules: `store-rename` writes one word into
// the list of the home store and touches nothing of the store that is renamed. The class of
// a store is in its first record and has no act that changes it:
//   - cleanRules (truth/rulebook.mjs) refuses a rule book that names "store.class" or
//     "class", and rulesOf shows the class from the first record;
//   - `store-add` here refuses a kind whose class is not the class the store has, refuses a
//     store that is on the list already (so its kind, and with it its class, is never said
//     a second time), and a store whose own class is not the one the list says is no member
//     of the company (truth/company.mjs).
//
// ARCHIVED. `writable` (door/door.mjs), which every writing function of the door calls,
// refuses every write to a store whose own log says it is archived (isArchived of
// truth/company.mjs). Nothing in it is removed.
//
// THE BORDER, DOOR BY DOOR: which function refuses a store of class `internal` or `notes`
// (the product store, the design asset store, the Playbook store, every notes store).
//
//   the Git door      openOutbound (boundary/outbound.mjs), the guard "class": every way out
//                     of the Git door opens one session there first: the commands
//                     "git bundle" and "git serve" (sendToNewFile and the gateway,
//                     front/commands.mjs, front/git-gateway.mjs) and the call 'door' of the
//                     server (answerDoor, server/table.mjs). A store that is not of class
//                     code is refused when the session is opened, before any line is read.
//   the CI door       openOutbound, the same guard: "ci changes", "ci export", "ci fetch",
//                     and the call 'door'. The one thing that can leave a store that is not
//                     code is the exact version of an item that two people released for
//                     publishing, through the CI door only, and only while the rule
//                     "publish.on" is on. It is off by default, and openOutbound then refuses
//                     the whole session.
//   the outside AI    openOutbound (the door "ai", server/model-link.mjs); and the act
//   door              model-set (door/models.mjs) refuses to name an outside model in a store
//                     that is not code.
//   the object side   insideOnly (server/table.mjs): a key that holds only the right of an
//                     outside door is answered no ask at all, so none of objects.* and none
//                     of sync.* (door/remote.mjs), for a store of any class. An inside key
//                     reads through the one read check.
//   every cache       forwardFor (server/cache.mjs): an outside call ('door') to a cache of a
//                     store that is not code is refused there; for a code store it is handed
//                     on to the server, whose openOutbound answers. An ask of an outside key
//                     is refused by insideOnly on the cache too.
//   every seed        a seed is a clone made with the seed's own machine key and is read by
//                     inside keys only: an outside key gets nothing of it (insideOnly, and
//                     the checks of useSeed, server/seed.mjs). The act seed-make
//                     (door/parts.mjs) refuses a seed of a store that is not code to
//                     everybody but the owner, who must name the store by its id.
//   a sync            mayCarry (work/sync.mjs): never into a looser class.
//   the local search  work/local-search.mjs refuses a store that is not code.
//
// doorsOf below says the same per store, for "orchard store show".

import { fail } from '../base/errors.mjs';
import { handedIn, isArchived, membersOf } from '../truth/company.mjs';
import { idIn, idOut, isWord } from '../truth/ledger.mjs';
import { registerOf } from '../truth/registry.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { KIND_CLASS, STORES_LOG, STORE_KINDS, entryOfStore, holdsOthers, isStoreName, listOf, liftsOf, ownArchive, ownKind } from '../truth/stores.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { plainWords } from './door.mjs';

const MIN_REASON = 3;
const TOLD = Object.freeze(['owner', 'auditor', 'admins']);
const NAME_WORDS = 'the name of a store is a short word: small letters, digits, dot, dash or underscore, at most 40 (such as marketing-notes)';

function needOwner(ctx, what) {
  if (ctx.who.id !== ctx.register.owner) fail('NOT_ALLOWED', `${what} by the owner of this store`);
}

function reasonOf(ctx) {
  const why = ctx.contentId(ctx.payload.why, 'the reason');
  if ([...(ctx.textOf(why) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `the reason is needed, in at least ${MIN_REASON} characters`);
  return why;
}

const storeIdOf = (ctx) => idOut(ctx.payload.id, 'record', 'the id of the store');

function needEntry(ctx, id) {
  const e = listOf(ctx.store).find((x) => x.id === id && !x.implicit);
  if (!e) fail('UNKNOWN', id === ctx.store.id ? 'this store holds the list and is not named in it yet; add it first (orchard store add FOLDER --store-kind KIND --name NAME, with its own folder)' : `the store ${id} is not on the list of this store (orchard store list --all)`);
  return e;
}

function freeName(ctx, name, but) {
  if (!isStoreName(name)) fail('USAGE', NAME_WORDS);
  plainWords(name, 'the name of the store', ctx.store);
  const taken = listOf(ctx.store).find((e) => e.name === name && e.id !== but && !e.implicit);
  if (taken) fail('EXISTS', `the name "${name}" is the name of the store ${taken.id}; a name is given to one store`);
}

defineAct('store-add', {
  log: 'stores',
  fields: ['id', 'kind', 'cls', 'name', 'team', 'why'],
  by: 'person',
  admin: 'store-add',
  run(ctx) {
    const p = ctx.payload;
    needOwner(ctx, 'a store is added to the list');
    const id = storeIdOf(ctx);
    if (!STORE_KINDS.includes(p.kind)) fail('USAGE', `a store is of one kind: ${STORE_KINDS.join(', ')}`);
    const cls = KIND_CLASS[p.kind];
    if (p.cls !== cls) fail('NOT_ALLOWED', `a store of the kind "${p.kind}" is of class "${cls}", and this store is of class "${String(p.cls).slice(0, 20)}". The class of a store is set when it is made and never changes: make a new store of class ${cls} (orchard init --class ${cls})`);
    // The store itself, when it is open here, says its class; the list never says another.
    const open = handedIn(ctx.store).find((s) => s.id === id);
    if (open && open.genesis.cls !== cls) fail('NOT_ALLOWED', `the store ${id} is of class "${open.genesis.cls}"; a store of the kind "${p.kind}" is of class "${cls}". The class of a store never changes`);
    const have = listOf(ctx.store).find((e) => e.id === id && !e.implicit);
    if (have) fail('EXISTS', `the store ${id} is on the list already, as "${have.name}" (${have.kind}). Its kind and its class are never said a second time; another name is given with "orchard store rename"`);
    freeName(ctx, p.name, id);
    let team = null;
    if (p.kind === 'notes') {
      if (!isWord(p.team)) fail('USAGE', 'a notes store belongs to one team: name the team (--team WORD)');
      team = p.team;
      const other = listOf(ctx.store).find((e) => e.kind === 'notes' && e.team === team && !e.archived);
      if (other) fail('EXISTS', `the team "${team}" has a notes store already ("${other.name}"); there is one per team`);
    } else if (p.team !== undefined && p.team !== null && p.team !== '') fail('USAGE', 'only a notes store names a team');
    reasonOf(ctx);
    return {
      result: { store: id, kind: p.kind, class: cls, name: p.name, team, open: Boolean(open) },
      about: { store: id, kind: p.kind, cls, name: p.name },
      alerts: [{ kind: 'store-add', to: [...TOLD] }],
    };
  },
});

defineAct('store-rename', {
  log: 'stores',
  fields: ['id', 'name', 'why'],
  by: 'person',
  admin: 'store-rename',
  run(ctx) {
    needOwner(ctx, 'a store is renamed');
    const id = storeIdOf(ctx);
    const e = needEntry(ctx, id);
    if (e.name === ctx.payload.name) fail('EXISTS', `the store is named "${e.name}" already`);
    freeName(ctx, ctx.payload.name, id);
    reasonOf(ctx);
    return {
      result: { store: id, name: ctx.payload.name, was: e.name, kind: e.kind, class: e.cls },
      about: { store: id, name: ctx.payload.name, was: e.name },
      alerts: [{ kind: 'store-rename', to: [...TOLD] }],
    };
  },
});

defineAct('store-archive', {
  log: 'stores',
  fields: ['id', 'home', 'why'],
  by: 'person',
  admin: 'store-archive',
  run(ctx) {
    const p = ctx.payload;
    const id = storeIdOf(ctx);
    if (id === ctx.store.id) {
      // The store's own mark.
      needOwner(ctx, 'a store is archived');
      if (ownArchive(ctx.store)) fail('EXISTS', 'this store is archived already');
      if (holdsOthers(ctx.store)) fail('NOT_ALLOWED', 'this store holds the list of the stores of its company; the home store is not archived');
      const home = p.home === undefined || p.home === null ? null : idOut(p.home, 'record', 'the id of the home store');
      if (home === id) fail('USAGE', 'the home store named is this store itself');
      reasonOf(ctx);
      return { result: { store: id, own: true, home }, about: { store: id, own: true }, alerts: [{ kind: 'store-archive', to: [...TOLD] }] };
    }
    needOwner(ctx, 'a store is archived');
    const e = needEntry(ctx, id);
    if (e.archived) fail('EXISTS', `the store "${e.name}" is archived already on this list`);
    reasonOf(ctx);
    return { result: { store: id, own: false, name: e.name }, about: { store: id, own: false, name: e.name }, alerts: [{ kind: 'store-archive', to: [...TOLD] }] };
  },
});

defineAct('store-restore', {
  log: 'stores',
  fields: ['id', 'of', 'why'],
  by: 'person',
  admin: 'store-restore',
  run(ctx) {
    const p = ctx.payload;
    const id = storeIdOf(ctx);
    if (id === ctx.store.id) {
      // The store's own mark. (This request reaches here only while the list of the home
      // store has lifted the mark: before that, `writable` refuses it like every write.)
      needOwner(ctx, 'a store is brought back');
      if (!ownArchive(ctx.store)) fail('UNKNOWN', 'this store is not archived');
      reasonOf(ctx);
      return { result: { store: id, own: true }, about: { store: id, own: true }, alerts: [{ kind: 'store-restore', to: [...TOLD] }] };
    }
    needOwner(ctx, 'a store is brought back');
    const e = needEntry(ctx, id);
    const of = p.of === undefined || p.of === null ? null : idOut(p.of, 'record', 'the id of the archive record of the store');
    const lifts = Boolean(of) && !liftsOf(ctx.store).has(of);
    if (!e.archived && !lifts) fail('UNKNOWN', `the store "${e.name}" is not archived on this list`);
    reasonOf(ctx);
    return { result: { store: id, own: false, name: e.name, of }, about: { store: id, own: false, name: e.name }, alerts: [{ kind: 'store-restore', to: [...TOLD] }] };
  },
});

// ── The asks ─────────────────────────────────────────────────────────────────

// Which outside doors refuse a store of this class, and which function holds each (the
// comment at the top of this file). rules: the rule book of the store when the asker may
// see it, else null.
export function doorsOf(cls, rules = null) {
  const code = cls === 'code';
  const on = (door) => (rules ? rules['doors.on'].includes(door) : null);
  const publish = rules ? Boolean(rules['publish.on']) : null;
  const out = (door, held, refuses, why, more = {}) => ({ door, held, refuses, why, ...more });
  const stays = `a store of class "${cls}" never leaves`;
  return [
    out('git', 'openOutbound', !code, code ? 'a code store is sent through the outbound check, to a key that holds the right door-git' : stays, { on: on('git') }),
    out('ci', 'openOutbound', !code, code ? 'a code store is sent through the outbound check, to a key that holds the right door-ci' : `${stays}; only an item that two people released for publishing, and only while the rule publish.on is on`, { on: on('ci'), publish }),
    out('ai', 'openOutbound', !code, code ? 'an outside model gets files of a code store only, through the outbound check' : stays, { on: on('ai') }),
    out('objects', 'insideOnly', true, 'a key of an outside door is answered no ask: the object side is for inside keys, through the read check'),
    out('cache', 'forwardFor', !code, code ? 'an outside call to a cache is handed on to the server and its outbound check' : stays),
    out('seed', 'seed-make', true, code ? 'a seed is read by inside keys only' : 'a seed is read by inside keys only; of this store only the owner makes one, naming the store'),
  ];
}

// The asker's key as this store has it, when it is registered there and not revoked.
function knownIn(store, keyId) {
  const key = registerOf(store).get(keyId);
  return key && !key.revoked ? key : null;
}

function rowOf(ctx, e, members) {
  const m = members.get(e.id) || null;
  const row = {
    id: e.id,
    kind: e.kind,
    class: e.cls,
    name: e.name,
    first: e.first,
    team: e.team,
    home: e.home,
    archived: e.archived,
    archivedAt: e.archivedAt,
    added: e.added ? e.added.at : null,
    by: e.added ? ctx.register.personOf(e.added.who) : null,
    renamed: Math.max(0, e.names.length - 1),
    open: Boolean(m),
  };
  // What the store itself says is told only to a key that store knows.
  if (m && knownIn(m.store, ctx.who.id)) {
    row.marked = isArchived(m.store);
    // The kind the store itself says (its own mark): null while it says none.
    const own = ownKind(m.store);
    row.says = own ? own.kind : null;
  }
  return row;
}

function listFor(ctx) {
  ctx.read({ kind: 'log', id: STORES_LOG });
  const members = new Map(membersOf(ctx.store).map((m) => [m.id, m]));
  return { members, rows: listOf(ctx.store).map((e) => rowOf(ctx, e, members)) };
}

defineAsk('stores.list', {
  run(ctx, args) {
    const all = args.all === true;
    const name = typeof args.name === 'string' && isStoreName(args.name) ? args.name : null;
    const { rows } = listFor(ctx);
    const shown = rows.filter((r) => all || !r.archived || r.name === name).filter((r) => !name || all || r.name === name);
    return { home: ctx.store.id, rows: shown, archived: all || name ? 0 : rows.length - shown.length };
  },
});

defineAsk('stores.show', {
  run(ctx, args) {
    if (typeof args.store !== 'string' || !args.store || args.store.length > 80) fail('USAGE', 'name the store by its name or its id');
    const { rows, members } = listFor(ctx);
    const e = entryOfStore(ctx.store, args.store);
    const row = e ? rows.find((r) => r.id === e.id) : null;
    if (!row) fail('UNKNOWN', `there is no store "${args.store.slice(0, 40)}" on the list (orchard store list --all)`);
    const m = members.get(row.id) || null;
    const rules = m && knownIn(m.store, ctx.who.id) ? rulesOf(m.store) : null;
    return {
      ...row,
      names: e.names.map((n) => ({ name: n.name, at: n.at, by: ctx.register.personOf(n.who) })),
      mayLeave: row.class === 'code',
      doors: doorsOf(row.class, rules),
    };
  },
});

// For the commands: the 33 bytes of a store id.
export const storeIdBytes = (id) => idIn(id, 'record', 'the id of the store');
