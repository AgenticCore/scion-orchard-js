// Gray: hidden and purged content. This file reads and judges; the door writes
// (door/gray.mjs).
//
//   red     a deleted version of a file: kept, with who deleted it and why (that is simply
//           the change that deleted it).
//   gray    hidden content: never shown, never searched, never sent. Its plain bytes are not
//           in the file store any more. A sealed copy is in the vault, for the admins.
//   purged  the sealed copy is gone as well. Only the id stays, so every change that names
//           the content stays valid.
// A file becomes gray by an admin's own act, never automatically. A purge needs two
// different admins. The same bytes are never taken into the store again.
//
// The log "gray" (the event encoding of proposals.mjs, "proposal-event" format 1), rows
// under the id of a content:
//   hide   { why, priority, size, request, sig }    by an admin
//   ask    { why, request, sig }                    an admin asks for the purge
//   purge  { request, sig }                         another admin agrees: it is purged
// and under "secret-<number of a secret record>":
//   drop   { requests: [[request, sig], [request, sig]] }   two admins dropped the sealed
//                                                            copy of a masked secret
// The state of every content is worked out from this log alone.

import { logMemory } from './log-cache.mjs';
import { decodeEvent } from './proposals.mjs';
import { removerOf, writerOf } from './record-writer.mjs';
import { dropVault, tidyVault } from './vault.mjs';

// What every read of hidden or purged content gives instead of the content.
export const PLACEHOLDER = '[hidden by scion-orchard]';
export const PRIORITIES = Object.freeze(['secret', 'personal', 'legal', 'other']); // 0 to 3: what to purge first

// Read from the log "gray" and from nothing else; what was read is remembered where no
// other code can change it (see log-cache.mjs).
const known = logMemory('gray', () => ({ contents: new Map(), secrets: new Set() }), (cache, row) => {
  const ev = decodeEvent(row.body);
  if (ev.kind === 'hide' && !cache.contents.has(row.key)) cache.contents.set(row.key, { content: row.key, state: 'hidden', why: ev.data.why, priority: ev.data.priority, size: ev.data.size, marks: ev.data.marks ?? null, by: ev.who, time: ev.time, asked: null, purged: null });
  else if (ev.kind === 'ask' && cache.contents.has(row.key)) cache.contents.get(row.key).asked = { by: ev.who, time: ev.time, why: ev.data.why, seq: row.seq };
  else if (ev.kind === 'purge' && cache.contents.has(row.key)) Object.assign(cache.contents.get(row.key), { state: 'purged', purged: { by: ev.who, time: ev.time } });
  else if (ev.kind === 'drop') cache.secrets.add(row.key);
});

// What is known about a content: null (not gray), or { state: 'hidden' | 'purged', why, … }.
export function grayOf(store, id) {
  if (store.records.head('gray').seq === 0) return null;
  const e = known(store).contents.get(id);
  return e ? copyOf(e) : null; // a copy: what is remembered stays as the log says
}

// Bulk variant of grayOf: given an array of ids, returns a Map<id, gray> containing
// only the ids that are gray. A single log-state check and one Map scan covers them
// all, so this is cheaper than calling grayOf once per id when many ids are needed.
export function graysOf(store, ids) {
  const out = new Map();
  if (!ids || !ids.length || store.records.head('gray').seq === 0) return out;
  const contents = known(store).contents;
  for (const id of ids) {
    const e = contents.get(id);
    if (e) out.set(id, copyOf(e));
  }
  return out;
}

// A copy all the way down. (A copy one level deep would leave "who asked for this purge"
// as the remembered object. After grayOf(store, id).asked.by = <another admin>, one admin
// alone could agree to her own ask.)
function copyOf(v) {
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (Array.isArray(v)) return v.map(copyOf);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copyOf(x)]));
  return v;
}

// The gray queue, oldest first. Only admins are shown it.
export function grayQueue(store) {
  return [...known(store).contents.values()].map(copyOf);
}

// Is the sealed value of this masked secret gone? It is when two admins dropped it, and
// when the content it was masked in was purged (a purge takes everything of a content).
export function secretDropped(store, seq) {
  if (store.records.head('gray').seq === 0) return false;
  const k = known(store);
  if (k.secrets.has(`secret-${seq}`)) return true;
  const row = store.records.at('secrets', seq);
  return Boolean(row && k.contents.get(row.key)?.state === 'purged');
}

// Finishes what a killed writer left half done: the bytes of hidden and purged contents
// leave the file store, and the sealed copy of a purged content leaves the vault.
// Returns how many contents it had to finish.
export function finishGray(store) {
  if (store.readOnly || store.records.head('gray').seq === 0) return 0;
  let n = 0;
  const purged = new Set();
  for (const e of known(store).contents.values()) {
    if (store.content.state(e.content) === 'present') {
      removerOf(store).remove(e.content);
      n += 1;
    }
    if (e.state === 'purged') purged.add(e.content);
  }
  dropVault(store, purged);
  // The sealed values of the secrets that were masked in a purged content go with it.
  // (Otherwise an admin key would still open them after the purge.)
  for (const id of purged) {
    for (const row of store.records.find('secrets', id)) {
      if (store.records.get('seals', String(row.seq))) writerOf(store).del('seals', String(row.seq));
    }
  }
  tidyVault(store); // what a writer that was killed left half-written
  return n;
}
