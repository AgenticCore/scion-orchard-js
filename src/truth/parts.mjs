// The register of parts: caches and seeds.
//
// A cache is a copy near CI that reads through to the server; a seed is a ready starter for a
// new machine. Both are registered parts with an identity of their own: a key of the kind
// "machine" in the key register, and a record in the log "parts". A part gets NOTHING by
// being a part: what it may read is what a right of the access rules gives its key (door/
// rights.mjs), like any reader. (The careful way: the owner, or two admins, give the part's
// key a read right on the whole store with "orchard access set read --person WORD".) That is
// why the key of a part has a person word of its own: a right given to that word is given to
// that part alone.
//
// The records (signed requests, door/parts.mjs):
//   cache-add    { key, why }           the owner or an admin registers a cache
//   cache-remove { part, why }          the owner or an admin takes it out
//   seed-make    { key, store, why }    the owner or an admin registers a seed; a seed of a
//                                       store whose class is not "code" only by the owner,
//                                       who names the store (store: its id)
//   seed-remove  { part, why }          the owner or an admin takes it out: from then on it
//                                       serves nothing
//   server-key   { key, why }           the owner names the machine key that signs the hidden
//                                       list (truth/hidden-list.mjs)
//   part-report  { list, count, held }  a part says what it holds, signed by its own key: the
//                                       number of the hidden list it has applied, how many
//                                       contents it holds, and their ids (held: null when the
//                                       ids are the same as in its last report). Sent each
//                                       time it fetches the hidden list. The newest counts.
// why: the 33-byte id of the typed reason. key: a key id; part: the id of the record that
// registered the part (its "part id").
//
// Reading:
//   partsOf(store)                 -> [part] every part ever registered, oldest first
//   partOf(store, id)              -> part | null
//   livePartOfKey(store, keyId)    -> the part this key is, while it is registered, or null
//   serverKeyOf(store)             -> the key id that signs the hidden list, or null
//   holdersOf(store, contentId)    -> [part] the live parts whose newest report holds it
//   stillHolding(store, contentId) -> [part] the live parts that may still hold a hidden or
//                                     purged content: they have not reported a list made at or
//                                     after the row of the gray log that hid (or purged) it.
//                                     A purge is "done everywhere" when this is empty
//   hiddenSince(store, contentId)  -> that row's number (0: not hidden)
//   isOutsideKey(key)              -> a key that holds the right of an outside door and nothing
//                                     else: it gets truth only, through the outbound
//                                     check, never an inside answer
// part: { id, kind: 'cache' | 'seed', key, person, store, at, by, why, removed: null |
//         { id, at, by, why }, report: null | { id, at, list, count }, held: [content ids] }

import { ledgerMemory, safeId } from './ledger.mjs';
import { decodeEvent } from './proposals.mjs';

export const PARTS_LOG = 'parts';
export const PART_KINDS = Object.freeze(['cache', 'seed']);
export const MAX_HELD = 200000; // ids in one report
// The rights of the outside doors (boundary/outbound.mjs names them rightOf('git'),
// rightOf('ci'); the truth layer is below the boundary and cannot import it).
export const OUTSIDE_RIGHTS = Object.freeze(['door-ci', 'door-git']);

const ADDS = Object.freeze({ 'cache-add': 'cache', 'seed-make': 'seed' });
const REMOVES = Object.freeze({ 'cache-remove': 'cache', 'seed-remove': 'seed' });

const stateOf = ledgerMemory(PARTS_LOG, () => ({ parts: new Map(), byKey: new Map(), serverKey: null }), (s, e) => {
  const p = e.payload;
  if (Object.hasOwn(ADDS, e.kind)) {
    const key = safeId(p.key, 'key');
    if (!key) return;
    s.parts.set(e.id, { id: e.id, kind: ADDS[e.kind], key, store: safeId(p.store, 'record'), at: e.time, by: e.who, why: safeId(p.why, 'content'), removed: null, report: null, held: new Set() });
    s.byKey.set(key, e.id);
    return;
  }
  if (Object.hasOwn(REMOVES, e.kind)) {
    const id = safeId(p.part, 'record');
    const part = id ? s.parts.get(id) : null;
    if (!part || part.removed || part.kind !== REMOVES[e.kind]) return;
    part.removed = { id: e.id, at: e.time, by: e.who, why: safeId(p.why, 'content') };
    if (s.byKey.get(part.key) === part.id) s.byKey.delete(part.key);
    return;
  }
  if (e.kind === 'server-key') {
    const key = safeId(p.key, 'key');
    if (key) s.serverKey = { key, id: e.id, at: e.time };
    return;
  }
  if (e.kind === 'part-report') {
    const id = s.byKey.get(e.who);
    const part = id ? s.parts.get(id) : null;
    if (!part || part.removed) return;
    if (!Number.isSafeInteger(p.list) || !Number.isSafeInteger(p.count)) return;
    part.report = { id: e.id, at: e.time, list: p.list, count: p.count };
    if (Array.isArray(p.held)) part.held = new Set(p.held.map((raw) => safeId(raw, 'content')).filter(Boolean));
  }
});

const copyOf = (part, register) => ({
  id: part.id,
  kind: part.kind,
  key: part.key,
  person: register ? register.personOf(part.key) : null,
  store: part.store,
  at: part.at,
  by: part.by,
  why: part.why,
  removed: part.removed ? { ...part.removed } : null,
  report: part.report ? { ...part.report } : null,
  held: [...part.held].sort(),
});

export function partsOf(store, register = null) {
  return [...stateOf(store).parts.values()].map((p) => copyOf(p, register));
}

export function partOf(store, id, register = null) {
  const p = stateOf(store).parts.get(id);
  return p ? copyOf(p, register) : null;
}

export function livePartOfKey(store, keyId) {
  const s = stateOf(store);
  const id = s.byKey.get(keyId);
  const p = id ? s.parts.get(id) : null;
  return p && !p.removed ? copyOf(p) : null;
}

// Is this key a registered part (without a copy of its list)?
export function isPartKey(store, keyId) {
  const s = stateOf(store);
  const id = s.byKey.get(keyId);
  const p = id ? s.parts.get(id) : null;
  return Boolean(p && !p.removed);
}

export function serverKeyOf(store) {
  const k = stateOf(store).serverKey;
  return k ? k.key : null;
}

export function holdersOf(store, contentId) {
  return [...stateOf(store).parts.values()].filter((p) => !p.removed && p.held.has(contentId)).map((p) => copyOf(p));
}

// The row of the gray log from which a content is hidden (or, once purged, purged): its number.
// 0 when the content is not hidden.
export function hiddenSince(store, contentId) {
  let seq = 0;
  for (const row of store.records.find('gray', contentId)) {
    let ev;
    try {
      ev = decodeEvent(row.body);
    } catch {
      continue;
    }
    if (ev.kind === 'hide' && !seq) seq = row.seq;
    if (ev.kind === 'purge') seq = row.seq;
  }
  return seq;
}

export function stillHolding(store, contentId) {
  const since = hiddenSince(store, contentId);
  if (!since) return [];
  const out = [];
  for (const p of stateOf(store).parts.values()) {
    if (p.removed) continue;
    // A part that never reported may hold anything. A cache whose newest report was made
    // from a list before the hide may have fetched it since (it reads through), so it counts
    // until it reports a newer list. A seed does not change after it was made: it holds what
    // its report named.
    if (!p.report) out.push(copyOf(p));
    else if (p.report.list < since && (p.kind === 'cache' || p.held.has(contentId))) out.push(copyOf(p));
  }
  return out;
}

export function isOutsideKey(key) {
  if (!key || !Array.isArray(key.rights) || !Array.isArray(key.roles)) return false;
  return key.roles.length === 0 && key.rights.length > 0 && key.rights.every((r) => OUTSIDE_RIGHTS.includes(r));
}
