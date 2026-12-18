// The company: the stores that belong together, open in one process.
// THIS HEADER IS THE CONTRACT that everything built on the company relies on (the
// brain, the Files space, "who uses this?" across stores, Playbooks, runs).
//
// SEPARATE STORES, ONE COMPANY. A store is one folder with its own records, files, rule book,
// key register and access rules, and its class never changes. Nothing of one store is ever
// copied into another, and a link between two stores is worked out when it is asked for and
// never written into either. What ties the stores together is one list.
//
// THE LIST OF STORES is the log `stores` of ONE store, the company's HOME STORE (the code
// store, or the store the owner names). It holds signed records (truth/stores.mjs says the
// fields, door/stores.mjs writes them):
//
//   store-add     { id, kind, cls, name, team, why }   a store joins the company
//   store-rename  { id, name, why }                    another name; id, history, class, rights stay
//   store-archive { id, home, why }                    put away: read-only, out of normal search
//   store-restore { id, of, why }                      brought back
//
//   id     the id of the store (r_…): the hash of its first record. It never changes, so a
//          rename or a move of the folder changes nothing for anyone who holds the id.
//   kind   a word of the list: 'code' | 'product' | 'notes' (one per team) | 'assets' (the
//          design asset store) | 'playbooks'
//   cls    the class of the store, as the store itself says it in its first record: 'code' |
//          'internal' | 'notes'. The kind fixes it (KIND_CLASS: code -> code; product, assets,
//          playbooks -> internal; notes -> notes). The class is the store's own and decides
//          what may leave; the list only repeats it, and a store whose own class is not the
//          one the list says is NOT a member (the class of a store never changes).
//   name   a short word (small letters, digits, dot, dash, underscore, at most 40), one per
//          store of the list. The first record of a store, which holds its first name, never
//          changes.
//   team   for a notes store: the team word it belongs to
//
// The home store is always the first member of its own company, also with an empty list.
// Its kind and name come from a `store-add` record that names its own id, else they are
// worked out from its first record (class code -> kind 'code', internal -> 'product',
// notes -> 'notes').
//
// SEVERAL STORES IN ONE PROCESS.
//
//   setCompany(stores)        stores: open stores; THE FIRST IS THE HOME STORE. Called by the
//                             server for the stores it serves (server/listen.mjs) and by the
//                             command line for `--store HOME --with FOLDER --with FOLDER`
//                             (front/cli.mjs). Returns the frozen list. A store that is in no
//                             company is a company of one: itself, as the home store.
//   companyOf(store)       -> the open stores of the same company: the home store first, then
//                             every other store that was handed in AND that the home store's
//                             list names with the class the store itself has, by name. A
//                             folder that was handed in but is not on the list is not in it
//                             (strangersOf). ARCHIVED STORES ARE IN IT: use searchable() for
//                             a normal search.
//   membersOf(store)       -> the same, with what the list says of each:
//                             [{ store, id, kind, cls, name, team, home, archived }] (frozen)
//   homeOf(store)          -> the home store of its company
//   memberOf(store)        -> the member row of this store itself, or null (a stranger)
//
//   A store of the company is found
//     by its id:    storeById(store, id)      -> the open store | null   (memberById: the row)
//     by its kind:  storesOfKind(store, kind) -> [open store], by name   (membersOfKind: rows)
//     by its name:  memberByName(store, name) -> the row | null
//   `store` is any store of the company (an ask is sent to the home store and passes its
//   ctx.store).
//
//   searchable(store, names) -> the rows a normal search goes through: every member that is
//                             not archived, and an archived one only when `names` holds its
//                             name (an archived store is found only when a search asks
//                             for it by name).
//   strangersOf(store)     -> the stores that were handed in and are not on the list
//   isArchived(store)      -> true when the store's own log says it is archived (below)
//   kindMarks(store)       -> the open members whose own mark of the kind and the list differ
//
// HOW AN ASK READS ACROSS STORES. It is sent to the home store, takes the others from
// companyOf(ctx.store), and reads each thing THROUGH THE READ CHECK OF THE STORE THE THING IS
// IN: openReader(thatStore, key, now) of door/reading.mjs, with the asker's key AS IT IS
// REGISTERED THERE (registerOf(thatStore).get(ctx.who.id); a key that store does not know, or
// that is revoked there, reads nothing of it and is told nothing about it), reader.filter /
// reader.read, and reader.close() at the end, so that the read is a row of the access log of
// that store. A store is never read with the rights its asker has somewhere else.
//
// ARCHIVED. An archived store learns it from a record of ITS OWN log `stores` (a
// `store-archive` whose id is the store itself), so it is read-only also when it is opened
// alone: `writable` of door/door.mjs asks isArchived. The list of the home store holds a
// record of the same kind for its entry. Bringing it back is first a `store-restore` in the
// list, which names the store's own archive record (`of`), and then a `store-restore` in the
// store itself. Between the two the store counts as brought back when it is open beside the
// home store its archive record names and that list holds the restore of exactly that
// record: that is how the second record can be written into a read-only store.
//
// This file reads and judges. It holds no state but which open stores were handed in
// together; nothing here is stored.

import { fail } from '../base/errors.mjs';
import { listOf, liftsOf, ownArchive, ownKind } from './stores.mjs';

const companies = new WeakMap(); // an open store -> the frozen list it was handed in with

export function setCompany(stores) {
  const list = Array.isArray(stores) ? stores.filter(Boolean) : [];
  if (!list.length) fail('USAGE', 'a company is at least its home store');
  const ids = new Set();
  for (const s of list) {
    if (typeof s.id !== 'string' || !s.records) fail('FAULT', 'a company is a list of open stores');
    if (ids.has(s.id)) fail('USAGE', `the store ${s.id} was named twice; name each store of the company once`);
    ids.add(s.id);
  }
  const frozen = Object.freeze([...list]);
  for (const s of frozen) companies.set(s, frozen);
  return frozen;
}

// Every store that was handed in together with this one, the home store first: also the
// ones the list does not name. (For the door of the list, which checks a store that is
// being added against the store itself when it is open here.)
export function handedIn(store) {
  return companies.get(store) || Object.freeze([store]);
}

export function homeOf(store) {
  return handedIn(store)[0];
}

export function isArchived(store) {
  const own = ownArchive(store);
  if (!own) return false;
  const home = homeOf(store);
  // The bridge of a restore (see the header): the list of the home store this archive record
  // names holds the restore of exactly this record.
  if (home !== store && own.home === home.id && liftsOf(home).has(own.record)) return false;
  return true;
}

function rowsOf(store) {
  const all = handedIn(store);
  const home = all[0];
  const entries = new Map(listOf(home).map((e) => [e.id, e]));
  const rows = [];
  for (const s of all) {
    const e = entries.get(s.id);
    if (!e || e.cls !== s.genesis.cls) continue;
    rows.push(Object.freeze({ store: s, id: s.id, kind: e.kind, cls: e.cls, name: e.name, team: e.team, home: s === home, archived: e.archived || isArchived(s) }));
  }
  const rank = (r) => (r.home ? 0 : 1);
  return rows.sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function membersOf(store) {
  return rowsOf(store);
}

export function companyOf(store) {
  return rowsOf(store).map((r) => r.store);
}

export function memberOf(store) {
  return rowsOf(store).find((r) => r.store === store) || null;
}

export function memberById(store, id) {
  return rowsOf(store).find((r) => r.id === id) || null;
}

export function storeById(store, id) {
  const row = memberById(store, id);
  return row ? row.store : null;
}

export function memberByName(store, name) {
  return rowsOf(store).find((r) => r.name === name) || null;
}

export function membersOfKind(store, kind) {
  return rowsOf(store).filter((r) => r.kind === kind);
}

export function storesOfKind(store, kind) {
  return membersOfKind(store, kind).map((r) => r.store);
}

export function searchable(store, names = []) {
  const asked = new Set(Array.isArray(names) ? names : [names]);
  return rowsOf(store).filter((r) => !r.archived || asked.has(r.name));
}

// The stores, open here, whose OWN MARK of the kind (truth/stores.mjs, ownKind) and the list
// of the home store do not agree: a member the list names with a kind the store
// itself does not say ('missing': it does not know its kind when it is opened alone), or says
// differently ('differs'). [{ id, name, listed, own, what }]. The home store has no second
// place to disagree with.
export function kindMarks(store) {
  const out = [];
  for (const r of rowsOf(store)) {
    if (r.home) continue;
    const own = ownKind(r.store);
    if (!own) out.push({ id: r.id, name: r.name, listed: r.kind, own: null, what: 'missing' });
    else if (own.kind !== r.kind) out.push({ id: r.id, name: r.name, listed: r.kind, own: own.kind, what: 'differs' });
  }
  return out;
}

export function strangersOf(store) {
  const members = new Set(rowsOf(store).map((r) => r.store));
  return handedIn(store).filter((s) => !members.has(s));
}
