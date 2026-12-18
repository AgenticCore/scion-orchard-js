// The records of a sync by file between two stores.
//
// Act:
//   sync-took { from, change, as, author }   "the change `change` of the store `from` came in
//             as the change `as` of this store" (truth/sync.mjs). Sent by the person who ran
//             the sync, right after the door landed the change. With it a second sync takes
//             nothing twice, and the same change sent twice is written down once (a second
//             record of the same change of the same store is refused).
// Ask:
//   sync.took { from }   -> { from, took: [[change, as], …] }   what this store took in from
//             the store `from`. The sync asks it of both sides, so that it works the same on
//             a store of this machine and on a clone (whose copy holds no log "sync").
//
// The changes themselves land through the one door (door/door.mjs propose), like every
// change: work/sync.mjs builds them. Nothing here writes past the door.

import { fail } from '../base/errors.mjs';
import { idToBytes } from '../base/hash.mjs';
import { idOut } from '../truth/ledger.mjs';
import { takenFrom, tookAs } from '../truth/sync.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { checkWrite } from './reading.mjs';

const MAX_TOOK = 200000; // what one answer of sync.took carries at most

export const syncTook = defineAct('sync-took', {
  log: 'sync',
  fields: ['from', 'change', 'as', 'author'],
  by: 'person',
  run(ctx) {
    const p = ctx.payload;
    const from = idOut(p.from, 'record', 'the other store');
    const change = idOut(p.change, 'change', 'the change of the other store');
    const as = idOut(p.as, 'change', 'the change it came in as');
    const author = p.author === null || p.author === undefined ? null : idOut(p.author, 'key', 'the author of the change in the other store');
    if (from === ctx.store.id) fail('USAGE', 'a store does not take changes in from itself');
    if (!ctx.store.change(as)) fail('UNKNOWN', `there is no change ${as} in this store; the record is written after the change landed`);
    // Only someone who may write this store writes down what came into it.
    checkWrite(ctx.store, ctx.who, '', ctx.now);
    const had = tookAs(ctx.store, from, change);
    if (had) fail('EXISTS', `the change ${change} of the store ${from} came in already, as ${had}`);
    return { result: { from, change, as, author } };
  },
});

// askTook(store, signer, { from }, now)
export const askTook = defineAsk('sync.took', {
  run(ctx, args) {
    let from;
    try {
      from = idOut(args.from, 'record', 'the other store');
    } catch {
      fail('BAD_ID', 'name the other store by its id (r_…)');
    }
    ctx.read({ kind: 'log', id: 'sync' });
    const list = takenFrom(ctx.store, from);
    if (list.length > MAX_TOOK) fail('TOO_BIG', `this store took ${list.length} changes from that store; more than one answer carries`);
    return { from: idToBytes(from, 'record'), took: list.map((t) => [idToBytes(t.change, 'change'), idToBytes(t.as, 'change')]) };
  },
});
