// THE STORES ONE ASK OF THE BRAIN READS, EACH BEHIND ITS OWN READ CHECK.
//
// "The brain" here is the main knowledge base over several stores, not the LLM. An ask
// of the brain is sent to the home store of the company and reads the other stores through
// this file. It holds the one rule of reading across stores, in one place:
//
//   A THING IS READ THROUGH THE READ CHECK OF THE STORE IT IS IN, with the asker's key AS IT
//   IS REGISTERED THERE, and the read is a row of the access log OF THAT STORE. A key that a
//   store does not know, or that is revoked there, reads nothing of it: that store is not
//   among the stores of the ask, nothing of it is counted, and nothing is said about it. A
//   person is matched across stores by the id of their key, never by a name. A store is
//   never read with the rights its asker has somewhere else.
//
//   openStores(ctx, names = [], opts = {}) -> { parts, close() }
//     ctx     the ctx of the ask (door/asks.mjs), sent to a store of the company
//     names   the stores that were asked for BY NAME (their name on the list of stores, or
//             their id). AN ARCHIVED STORE IS AMONG THE PARTS ONLY WHEN IT IS NAMED HERE
//             (truth/company.mjs searchable).
//     opts.only   true (default when names are given): only the named stores.
//                 false: every store of a normal search, and the named archived ones.
//     parts   [{ store, id, name, kind, cls, home, archived, own, who, filter }]
//               own      this is the store the ask was sent to: its reads go through the
//                        reader of the ask itself (ctx.filter), which the ask closes
//               who      the asker's key row as THAT store's register holds it
//               filter   the one read check of that store: points -> the points that may be
//                        read, each written down as a read
//     close() writes the rows of the access logs of the other stores. It is called before
//             the answer leaves, also after a refusal (run it in a `finally`).
//
//   storeNames(value) -> [text]   what an asker sent as store names, checked
//
// This file writes no record of the truth and defines no act and no ask: the asks of the
// brain read the graph and are defined in the graph layer (graph/brain.mjs).

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { memberById, memberByName, searchable } from '../truth/company.mjs';
import { registerOf } from '../truth/registry.mjs';
import { openReader } from './reading.mjs';

export const STORES_NAMED_MAX = 12;

// One name, or a list of names. Anything else is refused: an asker is not trusted.
export function storeNames(value) {
  if (value === undefined || value === null || value === '') return [];
  const list = Array.isArray(value) ? value : [value];
  if (list.length > STORES_NAMED_MAX) fail('USAGE', `at most ${STORES_NAMED_MAX} stores are named in one question`);
  for (const name of list) {
    if (typeof name !== 'string' || !name || name.length > 200) fail('USAGE', 'a store is named by its name on the list of stores, or by its id');
  }
  return [...new Set(list)];
}

export function openStores(ctx, names = [], opts = {}) {
  const asked = [];
  for (const name of names) {
    const row = isId(name, 'record') ? memberById(ctx.store, name) : memberByName(ctx.store, name);
    if (!row) fail('UNKNOWN', `no store "${name.slice(0, 60)}" of this company is open here. See the list (orchard store list) and give the folder of the store with --with FOLDER`);
    asked.push(row);
  }
  const only = opts.only === undefined ? asked.length > 0 : Boolean(opts.only);
  const wanted = new Set(asked.map((r) => r.id));
  // The rows of the list in their order: the home store first, then by name.
  const rows = searchable(ctx.store, asked.map((r) => r.name)).filter((r) => !only || wanted.has(r.id));
  const parts = [];
  const readers = [];
  for (const r of rows) {
    const own = r.store === ctx.store;
    let who = ctx.who;
    let filter = ctx.filter;
    if (!own) {
      // The asker's key as this store knows it. Unknown or revoked there: the store is not
      // there for this asker.
      who = registerOf(r.store).get(ctx.who.id);
      if (!who || who.revoked) continue;
      let reader;
      try {
        reader = openReader(r.store, who, ctx.now);
      } catch {
        continue;
      }
      readers.push(reader);
      filter = reader.filter;
    }
    parts.push(Object.freeze({ store: r.store, id: r.id, name: r.name, kind: r.kind, cls: r.cls, home: r.home, archived: r.archived, own, who, filter }));
  }
  return {
    parts,
    close() {
      let first = null;
      for (const reader of readers) {
        try {
          reader.close();
        } catch (err) {
          first = first || err;
        }
      }
      if (first) throw first;
    },
  };
}
