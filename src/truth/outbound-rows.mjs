// The outbound log: what it holds, and how it is read.
//
// Every send through an outside door and every refusal is one row of the log "outbound" of
// the store it concerns. A row holds facts and no content: what was sent or refused
// (by its hash or id), to which key, through which door, when, and which guard said no.
// The log is append-only and chained like every log of the records store. It is written by
// the outbound check alone (outbound-log.mjs); anybody who may read the store's records
// reads it with this file (the commands show it to admins and to the auditor).
//
// One row ("outbound", format 1), encoded with the fixed encoding:
//   [ 1, what, door, key, time, guard, code, about ]
//   what    "send" or "refuse"
//   door    the name of the outside door ("git", "ci")
//   key     the id of the key that asked (33 bytes), or null when the asker showed none
//   time    milliseconds
//   guard   for a refusal: which guard said no ("key", "door", "class", "secrets",
//           "hidden", "break-glass", "not-before", "unknown"); null for a send
//   code    for a refusal: the error code; null for a send
//   about   a small map of facts: { kind, id, of: [ids], contents, bytes, hash }
//             kind      what kind of thing ("open", "head", "change", "files", "content",
//                       "words", "response")
//             id        the id of the thing a refusal is about
//             of        for a send: the changes the response was made from (the first 20)
//             changes   for a send: how many changes the door named for the response
//             contents  for a send: how many contents were handed out for it
//             bytes     for a send: how many bytes left
//             hash      for a send: the SHA-256 of the bytes that left

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';

export const OUTBOUND_FORMAT = 1;
export const OUTBOUND_LOG = 'outbound';
export const GUARDS = Object.freeze(['key', 'door', 'class', 'secrets', 'hidden', 'break-glass', 'not-before', 'unknown']);

// (Ids inside "about" are kept as their 33 bytes, like every id inside a record.)
export function encodeOutbound({ what, door, key = null, time, guard = null, code = null, about = {} }) {
  if (what !== 'send' && what !== 'refuse') fail('FAULT', 'an outbound row is a send or a refusal');
  if (what === 'refuse' && !GUARDS.includes(guard)) fail('FAULT', `unknown guard of the outbound check: ${guard}`);
  const facts = { ...about };
  if (facts.id !== undefined) facts.id = idToBytes(facts.id);
  if (facts.of !== undefined) facts.of = facts.of.map((id) => idToBytes(id));
  return encode([OUTBOUND_FORMAT, what, String(door), key ? idToBytes(key, 'key') : null, time, guard, code, facts]);
}

export function decodeOutbound(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 8 || v[7] === null || typeof v[7] !== 'object') fail('DAMAGED', 'a row of the outbound log is not readable');
  if (v[0] > OUTBOUND_FORMAT) fail('BAD_FORMAT', `a row of the outbound log has format ${v[0]}`);
  const about = { ...v[7] };
  if (about.id !== undefined) about.id = idFromBytes(about.id);
  if (about.of !== undefined) about.of = about.of.map((id) => idFromBytes(id));
  return { what: v[1], door: v[2], key: v[3] ? idFromBytes(v[3], 'key') : null, time: v[4], guard: v[5], code: v[6], about };
}

// The rows of the outbound log, oldest first. opts: { after: a row number, limit }.
// Each: { seq, what, door, key, time, guard, code, about }.
export function outboundRows(store, opts = {}) {
  return store.records.range(OUTBOUND_LOG, opts.after || 0, opts.limit || 1000).map((row) => ({ seq: row.seq, ...decodeOutbound(row.body) }));
}
