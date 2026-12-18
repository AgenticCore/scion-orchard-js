// What a store took in from another store by a sync.
//
// Two stores (two servers, or two store folders on one machine) hold the same project and
// both took edits. A sync (work/sync.mjs) offers the changes one side lacks to the door of
// the other, one by one, signed by the person who runs the sync. A change that comes in
// becomes a change of its own in the receiving store (its author is the signer, its parent
// is a change of this store), so it has an id of its own. What came in as what is written
// down here, so that a second sync takes nothing twice:
//
//   sync-took { from, change, as, author }
//     from     the id of the other store (r_…, 33 bytes)
//     change   the change of the other store (c_…, 33 bytes)
//     as       the change of this store it came in as (c_…, 33 bytes)
//     author   the key that made the change in the other store (y_…, 33 bytes), named as a
//              fact, as written there and not proved here (as the old authors of an import)
//
// The record is the signed request whole (truth/ledger.mjs), in the log "sync".
//
// This file only reads. The door writes (door/sync.mjs).

import { idFromBytes } from '../base/hash.mjs';
import { ledgerMemory } from './ledger.mjs';

export const SYNC_LOG = 'sync';

const optId = (bytes, domain) => {
  if (!(bytes instanceof Uint8Array)) return null;
  try {
    return idFromBytes(bytes, domain);
  } catch {
    return null;
  }
};

// state: Map(from store id -> { byChange: Map(change -> took), byAs: Map(as -> took) })
const stateOf = ledgerMemory(SYNC_LOG, () => new Map(), (state, entry) => {
  if (entry.kind !== 'sync-took') return;
  const from = optId(entry.payload.from, 'record');
  const change = optId(entry.payload.change, 'change');
  const as = optId(entry.payload.as, 'change');
  if (!from || !change || !as) return;
  let side = state.get(from);
  if (!side) {
    side = { byChange: new Map(), byAs: new Map() };
    state.set(from, side);
  }
  // The first record of a change counts; the door refuses a second one.
  if (side.byChange.has(change)) return;
  const took = Object.freeze({ id: entry.id, from, change, as, author: optId(entry.payload.author, 'key'), by: entry.who, time: entry.time });
  side.byChange.set(change, took);
  if (!side.byAs.has(as)) side.byAs.set(as, took);
});

// The change of this store that the change `change` of the store `from` came in as, or null.
export function tookAs(store, from, change) {
  const side = stateOf(store).get(from);
  const t = side ? side.byChange.get(change) : null;
  return t ? t.as : null;
}

// The change of the store `from` that the change `as` of this store came in from, or null.
export function tookFrom(store, from, as) {
  const side = stateOf(store).get(from);
  const t = side ? side.byAs.get(as) : null;
  return t ? t.change : null;
}

// Every record of what came in from the store `from`, oldest first:
// [{ id, from, change, as, author, by, time }]
export function takenFrom(store, from) {
  const side = stateOf(store).get(from);
  if (!side) return [];
  return [...side.byChange.values()].sort((a, b) => a.time - b.time || (a.id < b.id ? -1 : 1)).map((t) => ({ ...t }));
}

// The stores this store took changes from, with how many: [{ from, changes }]
export function syncSources(store) {
  return [...stateOf(store).entries()].map(([from, side]) => ({ from, changes: side.byChange.size })).sort((a, b) => (a.from < b.from ? -1 : 1));
}
