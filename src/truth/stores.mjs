// The list of stores and the archive mark of a store. This file
// reads and judges; the door writes (door/stores.mjs). truth/company.mjs is the contract of
// how the stores of a company are found; read its header first.
//
// The log `stores` of a store holds two things, told apart by the id a record names:
//
//   a record that names ANOTHER store (or, for store-add and store-rename, any store) is a
//   line of THE LIST OF STORES: this store is the home store of a company.
//
//   a store-archive or store-restore that names THE STORE ITSELF is its OWN MARK: the store
//   is archived (read-only) or brought back. It is in the store's own log so that the store
//   is read-only also when it is opened alone.
//
//   store-add     { id, kind, cls, name, team, why }
//   store-rename  { id, name, why }
//   store-archive { id, home, why }     home: for the own mark, the id of the home store
//                                       whose list may bring the store back
//   store-restore { id, of, why }       of: in the list, the id of the store's own archive
//                                       record that this restore lifts
//
// id, home and of are ids kept as their 33 bytes; kind, cls, name and team are short words;
// why is the id of the content that holds the typed reason. A record that does not have the
// shape is not applied (the door refuses it; this is for a log written by another version).
//
// Nothing is erased: an entry that was renamed or archived keeps its first record, and the
// log shows every step.
//
//   listOf(store)         -> the entries of the list, the home store first, then by name
//                            { id, kind, cls, name, first, team, home, implicit, archived,
//                              archivedAt, added, names }   (copies)
//   entryOfStore(store, word) -> one entry by the id or the name of a store, or null
//   liftsOf(store)        -> the ids of the own archive records that this list has lifted
//   ownArchive(store)     -> { record, home, who, at } while the store's own log says it is
//                            archived, else null
//   ownKind(store)        -> the kind the store's own log says it has (its own mark), or null
//   KIND_CLASS, STORE_KINDS, isStoreName, classOfKind, kindOfClass

import { idOut, isWord, ledgerMemory } from './ledger.mjs';

export const STORES_LOG = 'stores';
export const STORE_KINDS = Object.freeze(['code', 'product', 'notes', 'assets', 'playbooks']);
export const STORE_CLASSES = Object.freeze(['code', 'internal', 'notes']);
// The class a store of each kind has. The Playbook store is `internal`.
export const KIND_CLASS = Object.freeze({ code: 'code', product: 'internal', notes: 'notes', assets: 'internal', playbooks: 'internal' });
export const NAME_MAX = 40;

export const isStoreName = (text) => isWord(text) && text.length <= NAME_MAX;
export const classOfKind = (kind) => (Object.hasOwn(KIND_CLASS, kind) ? KIND_CLASS[kind] : null);
// The kind the home store has while its list does not name it.
export const kindOfClass = (cls) => (cls === 'code' ? 'code' : cls === 'notes' ? 'notes' : 'product');

function idOrNull(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  try {
    return idOut(bytes, 'record');
  } catch {
    return null;
  }
}

const fresh = () => ({ entries: new Map(), lifts: new Set(), own: null });

function apply(state, entry) {
  const p = entry.payload;
  const id = idOrNull(p.id);
  if (!id) return;
  const mine = id === entry.store;
  if (entry.kind === 'store-add') {
    if (state.entries.has(id) || !STORE_KINDS.includes(p.kind) || classOfKind(p.kind) !== p.cls || !isStoreName(p.name)) return;
    const team = isWord(p.team) ? p.team : null;
    state.entries.set(id, { id, kind: p.kind, cls: p.cls, name: p.name, first: p.name, team, archived: null, added: { record: entry.id, who: entry.who, at: entry.at }, names: [{ name: p.name, record: entry.id, who: entry.who, at: entry.at }] });
    return;
  }
  if (entry.kind === 'store-rename') {
    const e = state.entries.get(id);
    if (!e || !isStoreName(p.name)) return;
    e.name = p.name;
    e.names.push({ name: p.name, record: entry.id, who: entry.who, at: entry.at });
    return;
  }
  if (entry.kind === 'store-archive') {
    if (mine) {
      state.own = { record: entry.id, home: idOrNull(p.home), who: entry.who, at: entry.at };
      return;
    }
    const e = state.entries.get(id);
    if (e) e.archived = { record: entry.id, who: entry.who, at: entry.at };
    return;
  }
  if (entry.kind === 'store-restore') {
    if (mine) {
      state.own = null;
      return;
    }
    const of = idOrNull(p.of);
    if (of) state.lifts.add(of);
    const e = state.entries.get(id);
    if (e) e.archived = null;
  }
}

let memory = null;
function stateOf(store) {
  if (!memory) memory = ledgerMemory(STORES_LOG, fresh, apply);
  return memory(store);
}

const empty = (store) => store.records.head(STORES_LOG).seq === 0;

// The first name of a store as a word of the list (for the home store while its list does
// not name it).
function wordOfName(name) {
  const word = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, NAME_MAX);
  return word || 'home';
}

const copy = (e, home) => ({
  id: e.id,
  kind: e.kind,
  cls: e.cls,
  name: e.name,
  first: e.first,
  team: e.team,
  home,
  implicit: false,
  archived: Boolean(e.archived),
  archivedAt: e.archived ? e.archived.at : null,
  archivedBy: e.archived ? e.archived.who : null,
  added: e.added ? { ...e.added } : null,
  names: e.names.map((n) => ({ ...n })),
});

export function listOf(store) {
  const entries = empty(store) ? [] : [...stateOf(store).entries.values()];
  const out = entries.filter((e) => e.id !== store.id).map((e) => copy(e, false));
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const own = entries.find((e) => e.id === store.id);
  if (own) out.unshift(copy(own, true));
  else {
    const g = store.genesis;
    const name = wordOfName(g.name);
    out.unshift({ id: store.id, kind: kindOfClass(g.cls), cls: g.cls, name, first: name, team: null, home: true, implicit: true, archived: false, archivedAt: null, archivedBy: null, added: null, names: [] });
  }
  return out;
}

export function entryOfStore(store, word) {
  if (typeof word !== 'string' || !word) return null;
  const all = listOf(store);
  return all.find((e) => e.id === word) || all.find((e) => e.name === word) || null;
}

export function liftsOf(store) {
  return empty(store) ? new Set() : new Set(stateOf(store).lifts);
}

export function ownArchive(store) {
  if (empty(store)) return null;
  const own = stateOf(store).own;
  return own ? { ...own } : null;
}

// THE OWN MARK OF THE KIND. A `store-add` that names THE STORE ITSELF, in the store's
// own log, says the kind of the store, so that the store knows its kind also when it is opened
// alone (a Playbook store opened with --store, by the tool server, by a server that serves
// this one store). `store add` writes it in the same command as the line of the home store's
// list. It makes the store the first entry of its own list, as it always was (the home store
// of a company of one); the company of another home store is read from THAT store's list only
// (truth/company.mjs, rowsOf), so a member never counts as a home store there.
//   ownKind(store) -> { kind, cls, name, record, who, at } | null
export function ownKind(store) {
  if (empty(store)) return null;
  const e = stateOf(store).entries.get(store.id);
  return e ? { kind: e.kind, cls: e.cls, name: e.name, record: e.added.record, who: e.added.who, at: e.added.at } : null;
}

// THE KIND A CLONE WAS TOLD. A clone holds no ledger log, so it has no own mark to
// read; a link holds no record at all. The server says the kind of the store with every
// fetch, and the clone keeps it (server/clone.mjs sets the source here: this layer cannot
// import the server). It decides nothing on this machine: every ask and every act is judged
// by the server from its own records; the kind only tells a command which store to send to.
//   setServerKind(store, () => kind word | null | undefined)   undefined: not known
//   serverKind(store) -> the kind word, null (the server names no kind), or undefined
const toldKinds = new WeakMap();
export function setServerKind(store, source) {
  toldKinds.set(store, source);
}
export function serverKind(store) {
  const source = toldKinds.get(store);
  if (!source) return undefined;
  const kind = source();
  return kind === null || STORE_KINDS.includes(kind) ? kind : undefined;
}

// True while this store is the home store of other stores (its list names another store).
export function holdsOthers(store) {
  return listOf(store).some((e) => !e.home);
}
