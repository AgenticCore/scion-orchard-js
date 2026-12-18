// The rights to read and write a store and its folders.
//
// The state of the log "rights", worked out from its records (truth/ledger.mjs). The door
// writes them (door/rights.mjs, the act access-set); this file only reads and judges.
//
// A right names:
//   whom    'person' (name: a person word), 'team' (name: a team word), or 'all' (name: null;
//           every builder of the store who is switched on)
//   folder  null for the whole store, or a path in the store ("docs", "src/app"): the right
//           covers that folder and everything below it (or that one file)
//   mode    'read', 'write' (writing includes reading), or 'none' (takes the right away)
// One right stands for each (whom, name, folder); the last record for it decides. A right
// set to 'none' is gone. There is no right that subtracts: a narrower 'none' does not cut a
// hole into a wider right; it only takes away the right of exactly that (whom, name, folder).
//
// The record (one signed request, the act access-set):
//   access-set { whom, name, folder, mode, why }   why: the 33-byte id of the typed reason
//
// WHILE THE LOG IS EMPTY the store works without rights (door/rights.mjs, the fallback rule):
// every live registered key reads it. As soon as one right was set (rightsSet), only the
// rules of the one read check decide, also when every right was taken away again later.
//
// Reading:
//   rightsSet(store)                     -> true once any right was ever set
//   rightsOf(store)                      -> [right] the rights that stand now
//   rightsHistory(store)                 -> [change] every change that was made, oldest
//                                           first, each with its signers and its reason id
//   holderOf(store, person)              -> { person, teams, all } who a person is for the
//                                           rights (all: true when they are a builder who is
//                                           switched on)
//   mayReadPath(store, builder, path)    -> true when a right of the builder covers the path
//   mayWritePath(store, builder, path)   -> the same for a write right; path '' (the store as
//                                           a whole: sending a content) needs a write right
//                                           somewhere in the store
//   readsWholeStore(store, builder)      -> a right of the builder covers the whole store
//   readsAnything(store, builder)        -> the builder holds some right in this store
// builder: a builder record (truth/people.mjs) or what holderOf returns.

import { fail } from '../base/errors.mjs';
import { ledgerMemory, safeId } from './ledger.mjs';
import { builderOf, isPerson } from './people.mjs';
import { registerOf } from './registry.mjs';

export const RIGHTS_LOG = 'rights';
export const WHOM = Object.freeze(['person', 'team', 'all']);
export const MODES = Object.freeze(['read', 'write', 'none']);
const MAX_PATH = 512;
const WORD = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// A path of a folder or a file as a right or a mark names it: parts split by "/", no empty
// part, no "." or "..", no backslash, no control character. Returns the clean path or null.
export function cleanPath(text) {
  if (typeof text !== 'string') return null;
  const path = text.replace(/^\/+|\/+$/g, '');
  if (!path || Buffer.byteLength(path) > MAX_PATH) return null;
  if (/[\x00-\x1f\x7f\\]/.test(path)) return null;
  if (path.split('/').some((p) => !p || p === '.' || p === '..')) return null;
  return path;
}

// The same for a request: refuses what is not a path.
export function pathIn(text, what) {
  const path = cleanPath(text);
  if (!path) fail('USAGE', `${what} is a path in the store such as docs or src/app (no "..", no backslash, at most ${MAX_PATH} bytes)`);
  return path;
}

// Does the path lie at or below the folder? null: the whole store covers every path.
export function covers(folder, path) {
  if (folder === null) return true;
  if (typeof path !== 'string' || !path) return false;
  return path === folder || path.startsWith(`${folder}/`);
}


const keyOf = (whom, name, folder) => `${whom}|${name ?? ''}|${folder ?? ''}`;

const stateOf = ledgerMemory(RIGHTS_LOG, () => ({ rights: new Map(), history: [] }), (s, e) => {
  if (e.kind !== 'access-set') return;
  const p = e.payload;
  if (!WHOM.includes(p.whom) || !MODES.includes(p.mode)) return;
  const name = p.whom === 'all' ? null : p.name;
  if (p.whom === 'person' && !isPerson(name)) return;
  if (p.whom === 'team' && !(typeof name === 'string' && WORD.test(name))) return;
  const folder = p.folder === null || p.folder === undefined || p.folder === '' ? null : cleanPath(p.folder);
  if (p.folder && !folder) return;
  const key = keyOf(p.whom, name, folder);
  const had = s.rights.get(key);
  const before = had ? had.mode : 'none';
  if (p.mode === 'none') s.rights.delete(key);
  else s.rights.set(key, { id: e.id, whom: p.whom, name, folder, mode: p.mode, since: e.time, by: [...e.by] });
  s.history.push({ id: e.id, at: e.time, whom: p.whom, name, folder, mode: p.mode, before, by: [...e.by], why: safeId(p.why, 'content') });
});

export function rightsSet(store) {
  return stateOf(store).history.length > 0;
}

const personsOf = (register, keys) => [...new Set(keys.map((k) => register.personOf(k)).filter(Boolean))].sort();

const order = (a, b) => (a.whom < b.whom ? -1 : a.whom > b.whom ? 1 : (a.name ?? '') < (b.name ?? '') ? -1 : (a.name ?? '') > (b.name ?? '') ? 1 : (a.folder ?? '') < (b.folder ?? '') ? -1 : (a.folder ?? '') > (b.folder ?? '') ? 1 : 0);

export function rightsOf(store) {
  const register = registerOf(store);
  return [...stateOf(store).rights.values()].map((r) => ({ id: r.id, whom: r.whom, name: r.name, folder: r.folder, mode: r.mode, since: r.since, by: personsOf(register, r.by), keys: [...r.by] })).sort(order);
}

// One right as it stands, by whom, name and folder, or null.
export function rightAt(store, whom, name, folder) {
  const r = stateOf(store).rights.get(keyOf(whom, whom === 'all' ? null : name, folder));
  return r ? { ...r, by: [...r.by] } : null;
}

export function rightsHistory(store) {
  const register = registerOf(store);
  return stateOf(store).history.map((h) => ({ id: h.id, at: h.at, whom: h.whom, name: h.name, folder: h.folder, mode: h.mode, before: h.before, by: personsOf(register, h.by), keys: [...h.by], why: h.why }));
}

export function holderOf(store, person) {
  const b = builderOf(store, person);
  if (b) return { person, teams: [...b.teams], all: !b.off };
  return { person, teams: [], all: false };
}

// Does this right count for this builder?
export function appliesTo(right, builder) {
  if (!builder || typeof builder.person !== 'string') return false;
  if (right.whom === 'all') return builder.all === undefined ? !builder.off : Boolean(builder.all);
  if (right.whom === 'person') return right.name === builder.person;
  if (right.whom === 'team') return Array.isArray(builder.teams) && builder.teams.includes(right.name);
  return false;
}

const mine = (store, builder) => [...stateOf(store).rights.values()].filter((r) => appliesTo(r, builder));

export function mayReadPath(store, builder, path) {
  return mine(store, builder).some((r) => covers(r.folder, path));
}

export function mayWritePath(store, builder, path) {
  const list = mine(store, builder).filter((r) => r.mode === 'write');
  if (path === '' || path === null || path === undefined) return list.length > 0;
  return list.some((r) => covers(r.folder, path));
}

export function readsWholeStore(store, builder) {
  return mine(store, builder).some((r) => r.folder === null);
}

export function readsAnything(store, builder) {
  return mine(store, builder).length > 0;
}

// The rights that count for this builder now.
export function rightsFor(store, builder) {
  const ids = new Set(mine(store, builder).map((r) => r.id));
  return rightsOf(store).filter((r) => ids.has(r.id));
}
