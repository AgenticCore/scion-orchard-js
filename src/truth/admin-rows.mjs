// The admin log: what it holds, and how it is read.
//
// Every act that is on the short list (a hide, a sweep, a purge and its ask, a dropped
// secret, a key event, a new rule book, a release, a break-glass landing, an undo or redo,
// a review that says "not ok", a read by the auditor, an anchor, a found tampering) is one
// row of the log "admin" of the store. The row is written by the door in the same step as
// the act itself: when the row cannot be written, the act does not happen. Nobody has a
// way to change, shorten, hide or stop this log: nothing but the door writes records, no
// request of the door removes a row, and hiding works on file contents, which this log
// does not hold.
//
// A row holds facts and no content: who, what, when, which item. So a field
// of "about" can be only
//   - an id (a key, a content, a change, a proposal; kept as its 33 bytes),
//   - a whole number, or true / false,
//   - a short word of the program's own (a kind, a class, the name of a setting, a role, a
//     right, a door; a person's handle),
//   - under the name "ref": the name of a line,
//   - a list of at most 50 of those.
// A typed reason, a path, a file name, a note: never. The reason of an act is kept with
// the act itself (the gray log, the release log), where the rules for content apply; the
// admin log names the item, and the reader follows it. encodeAdmin refuses anything else,
// so a row with content in it cannot be written at all.
//
// One row ("admin", format 1), in the fixed encoding:
//   [ 1, act, time, by, about, alerts, to ]
//   act     what was done ("hide", "purge", "key-add", "rulebook", "anchor", …)
//   time    milliseconds
//   by      the keys that signed for it (33 bytes each); empty for a finding of the program
//   about   the facts, as above
//   alerts  the alerts the act raised (their kinds)
//   to      who is told: roles ("owner", "auditor", "admins")
//
// The log is chained like every log. What ties it down against someone who can write the
// files of the store: the auditor's anchors (anchors.mjs).

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes, isId } from '../base/hash.mjs';

export const ADMIN_FORMAT = 1;
export const ADMIN_LOG = 'admin';

const WORD = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const MAX_LIST = 50;

function factIn(name, value) {
  if (isId(value)) return idToBytes(value);
  if (Number.isSafeInteger(value) || value === true || value === false) return value;
  if (typeof value === 'string' && (name === 'ref' ? REF.test(value) : WORD.test(value))) return value;
  fail('FAULT', `the admin log holds facts and no content: "${name}" is not an id, a number, a word of the program or the name of a line`);
}

function factOut(value) {
  return value instanceof Uint8Array ? idFromBytes(value) : value;
}

export function encodeAdmin({ act, time, by = [], about = {}, alerts = [], to = [] }) {
  if (typeof act !== 'string' || !WORD.test(act)) fail('FAULT', 'an act of the admin log is named by a short word');
  if (!Number.isSafeInteger(time)) fail('FAULT', 'a row of the admin log needs its time');
  const facts = {};
  for (const name of Object.keys(about).sort()) {
    if (!WORD.test(name)) fail('FAULT', 'a fact of the admin log is named by a short word');
    const value = about[name];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      if (value.length > MAX_LIST) fail('FAULT', `a list in the admin log holds at most ${MAX_LIST} items`);
      facts[name] = value.map((v) => factIn(name, v));
    } else facts[name] = factIn(name, value);
  }
  for (const word of [...alerts, ...to]) if (typeof word !== 'string' || !WORD.test(word)) fail('FAULT', 'an alert and the one it goes to are named by short words');
  return encode([ADMIN_FORMAT, act, time, by.map((id) => idToBytes(id, 'key')), facts, [...alerts], [...to]]);
}

export function decodeAdmin(bytes) {
  const v = decode(bytes);
  if (!Array.isArray(v) || v.length !== 7 || !Array.isArray(v[3]) || v[4] === null || typeof v[4] !== 'object' || !Array.isArray(v[5]) || !Array.isArray(v[6])) fail('DAMAGED', 'a row of the admin log is not readable');
  if (v[0] > ADMIN_FORMAT) fail('BAD_FORMAT', `a row of the admin log has format ${v[0]}`);
  const about = {};
  for (const [name, value] of Object.entries(v[4])) about[name] = Array.isArray(value) ? value.map(factOut) : factOut(value);
  return { act: v[1], time: v[2], by: v[3].map((b) => idFromBytes(b, 'key')), about, alerts: v[5], to: v[6] };
}

// The rows of the admin log, oldest first. opts: { after, limit, to: only rows that tell this role }.
// Each: { seq, act, time, by, about, alerts, to }.
export function adminRows(store, opts = {}) {
  const rows = store.records.range(ADMIN_LOG, opts.after || 0, opts.limit || 1000).map((row) => ({ seq: row.seq, ...decodeAdmin(row.body) }));
  return opts.to ? rows.filter((r) => r.alerts.length && r.to.includes(opts.to)) : rows;
}

// A short summary for the owner: how often each act happened, and by whom,
// since a row number. { rows, acts: { act: n }, keys: { key id: n }, alerts: n }.
export function adminSummary(store, after = 0) {
  const out = { rows: 0, acts: {}, keys: {}, alerts: 0 };
  for (let at = after; ; ) {
    const rows = store.records.range(ADMIN_LOG, at, 500);
    if (!rows.length) break;
    for (const row of rows) {
      at = row.seq;
      const r = decodeAdmin(row.body);
      out.rows += 1;
      out.acts[r.act] = (out.acts[r.act] || 0) + 1;
      for (const key of r.by) out.keys[key] = (out.keys[key] || 0) + 1;
      out.alerts += r.alerts.length;
    }
  }
  return out;
}
