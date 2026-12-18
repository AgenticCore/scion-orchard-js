// The records of a clone: a copy of the server's records, row for row.
//
// A clone is a store on a person's machine that follows a store on a server. The server is
// the one authority of the records: a clone never writes a record by itself (its door hands
// every request on, door/forward.mjs). What a clone holds of the records is what it fetched:
// for each log, the rows 1 to n exactly as the server has them, in the same order. Because
// the chain value of a row is worked out from every row before it, a clone can check each
// row it is handed: when the chain value it works out differs from the one the server
// named, the copy and the server disagree, and nothing more is taken.
//
// Which logs a clone gets is decided by the server, per asker (server/sync.mjs). This file
// only knows how rows and maps are taken in.
//
// The layering test lets only this file, beside the landing step, write the change records,
// the line moves and the lines without the door: it writes nothing of its own, only what
// the server's door wrote.

import { fail } from '../base/errors.mjs';
import { withLandingPass } from './landing-pass.mjs';
import { writerOf } from './record-writer.mjs';

// The logs a reader of the store gets, and the further ones for the owner, an admin and
// the auditor. Not copied to anyone: the sealed values of secrets, the marks of hidden text
// and their key, the access log (it is read through the auditor's own request), and the
// logs of the ledger (they are read through the server, each read checked: door/asks.mjs).
export const READER_LOGS = Object.freeze(['keys', 'rulebook', 'changes', 'moves', 'proposals', 'reviews', 'releases', 'publish', 'ci-results']);
export const ADMIN_LOGS = Object.freeze(['admin', 'anchors', 'outbound', 'cleanup', 'gray']);
export const REPLICA_MAPS = Object.freeze(['refs', 'landed', 'open', 'undone']);
// The logs of the ledger a registered part (a cache) is handed besides the reader
// logs, so that it checks an asker the same way as the server: the read check runs on its
// copy of the rights, the builders, the shares, the restricted marks and the regular reviews
// (a reader that a review removed must not go on reading from a cache: the read rule
// "review-removed" of door/cycles.mjs is worked out from the log "reviews2"), and the register of parts names the key that signs the hidden list. Only a
// key that is a registered part gets them (door/remote.mjs), and only with a read right on
// the whole store, like any reader.
export const PART_LOGS = Object.freeze(['rights', 'people', 'shares', 'restricted', 'reviews2', 'parts']);

const same = (a, b) => Buffer.compare(a, b) === 0;

// Takes rows of one log in. rows: [{ seq, key, body, chain }], the rows that follow the ones
// the clone has. Returns how many were written.
export function takeRows(store, log, rows) {
  if (!READER_LOGS.includes(log) && !ADMIN_LOGS.includes(log) && !PART_LOGS.includes(log)) fail('FAULT', `the log "${log}" is not copied to a clone`);
  if (!rows.length) return 0;
  const w = writerOf(store);
  return withLandingPass(store, () => w.transaction(() => {
    let head = store.records.head(log);
    let n = 0;
    for (const row of rows) {
      if (row.seq <= head.seq) continue; // sent twice: it is here already
      if (row.seq !== head.seq + 1) fail('STALE', `the rows of the log "${log}" do not follow the ones this copy has; fetch again`);
      const out = w.append(log, row.key, row.body);
      if (out.seq !== row.seq || !same(out.chain, row.chain)) fail('DAMAGED', `row ${row.seq} of the log "${log}" is not what the server says it is: this copy and the server disagree. Make a new clone`);
      head = out;
      n += 1;
    }
    return n;
  }));
}

// Makes one map of the clone equal to the server's. rows: [{ key, value }], all of them.
export function takeMap(store, map, rows) {
  if (!REPLICA_MAPS.includes(map)) fail('FAULT', `the map "${map}" is not copied to a clone`);
  const w = writerOf(store);
  return withLandingPass(store, () => w.transaction(() => {
    const want = new Map(rows.map((r) => [r.key, r.value]));
    let n = 0;
    for (const have of store.records.keys(map, '', 1000000)) {
      const value = want.get(have.key);
      if (value === undefined) {
        w.del(map, have.key);
        n += 1;
      } else {
        if (!same(value, have.value)) {
          w.set(map, have.key, value);
          n += 1;
        }
        want.delete(have.key);
      }
    }
    for (const [key, value] of want) {
      w.set(map, key, value);
      n += 1;
    }
    return n;
  }));
}
