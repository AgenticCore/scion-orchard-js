// The access log: one row for every read that the server let through, and
// one for every read it refused. "A read that is not logged does not happen."
//
// The log "access" is append-only and chained like every log; the auditor reads it and
// anchors it with the others. A row holds facts, never content:
//
//   one row ("access", format 1): encode([1, time, key, person, actor, kind, point, via, share, ok])
//     time    milliseconds, the time of the server
//     key     the key that asked (33 bytes)
//     person  the person word of the builder the read is counted for
//     actor   the key of the AI actor that read for that builder (33 bytes), or null
//     kind    what kind of point was read: a word ("store", "folder", "file", "content",
//             "log", "board", "hr", "item", "share", "node", …)
//     point   which one: an id, a path, a word. (A graph node is named here by
//             its id; that is why this is called a point.)
//     via     why the read was allowed: "team", "item", "label", "share", "right", "own",
//             "role", "registered"; for a refusal the word "refused"
//     share   the id of the share that opened it (33 bytes), or null
//     ok      true: let through; false: refused
//   row key = the person word (so "what did this builder read" is one look-up)
//
// This file only encodes and reads. The row is written by the one read check
// (door/reading.mjs), and by nothing else.

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';

export const ACCESS_FORMAT = 1;
export const ACCESS_LOG = 'access';
const WORD = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const MAX_POINT = 1024;

export function encodeAccess({ time, key, person, actor = null, kind, point, via, share = null, ok }) {
  if (!Number.isSafeInteger(time)) fail('FAULT', 'a row of the access log needs its time');
  if (typeof kind !== 'string' || !WORD.test(kind) || typeof via !== 'string' || !WORD.test(via)) fail('FAULT', 'the kind of a point and the way it was reached are short words');
  if (typeof point !== 'string' || !point || Buffer.byteLength(point) > MAX_POINT) fail('FAULT', `a point of the access log is named by an id, a path or a word of at most ${MAX_POINT} bytes`);
  return encode([ACCESS_FORMAT, time, idToBytes(key, 'key'), String(person || ''), actor ? idToBytes(actor, 'key') : null, kind, point, via, share ? idToBytes(share, 'record') : null, Boolean(ok)]);
}

export function decodeAccess(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 10) fail('DAMAGED', 'a row of the access log is not readable');
  if (v[0] > ACCESS_FORMAT) fail('BAD_FORMAT', `a row of the access log has format ${v[0]}`);
  return { time: v[1], key: idFromBytes(v[2], 'key'), person: v[3], actor: v[4] ? idFromBytes(v[4], 'key') : null, kind: v[5], point: v[6], via: v[7], share: v[8] ? idFromBytes(v[8], 'record') : null, ok: v[9] };
}

// The rows of the access log, oldest first. opts: { after, limit, person }.
export function accessRows(store, opts = {}) {
  const rows = opts.person ? store.records.find(ACCESS_LOG, opts.person) : store.records.range(ACCESS_LOG, opts.after || 0, opts.limit || 1000);
  const out = rows.map((row) => ({ seq: row.seq, ...decodeAccess(row.body) }));
  return opts.person ? out.filter((r) => r.seq > (opts.after || 0)).slice(0, opts.limit || 1000) : out;
}

export function accessCount(store) {
  return store.records.head(ACCESS_LOG).seq;
}
