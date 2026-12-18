// The ledger: ONE shape of signed record for all the working data.
//
// The tree and the teams, the approval records, the items and boards, the shares, the access
// rights, the holds, the import records: each is a signed record in the records store,
// append-only like every record ("nothing of this is kept in a second place").
// They all have the same shape, so there is one way to write one, one way to read one, and
// one way to check one.
//
// A record of the ledger ("ledger", format 1) is the signed request that asked for it, kept
// whole, with the time of the door:
//
//   row key  = the id of the record: r_ + hash of the signed bytes (request.body)
//   row body = encode([1, body, [[key id (33 bytes), signature], …], time of the door])
//
//   body is the bytes that were signed: encode([1, kind, store id, payload]) (door/request.mjs).
//
// So a record says by itself who signed it and for which store, it cannot be moved to another
// store, and the same words signed at the same moment are one record (its id is the hash of
// what was signed). Every payload of the ledger holds "at": the time its signer signed.
//
// A record holds ids and words of the program only: key ids, builder ids, team words, content
// ids. It never holds a person's name, e-mail address or handle: those live in the
// person card, a content, which a record names by its id. A typed reason or the words of an
// item are kept as a content too and named by id, so that hiding works on them.
//
// Each area keeps its records in a log of its own (LEDGER_LOGS) and works its state out
// from that log with ledgerMemory: the state is never stored, it is built again from the
// records whenever they changed.
//
// This file only reads. The door writes (door/acts.mjs).

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idOf, idToBytes } from '../base/hash.mjs';
import { logMemory } from './log-cache.mjs';

export const LEDGER_FORMAT = 1;

// The logs of the ledger, and what each holds. A log is added here by the area that
// first writes it. (The leak detector, verify and the backup go through this list.)
export const LEDGER_LOGS = Object.freeze({
  approvals: 'approval records: asked, decided',
  notices: 'what a builder marked as seen, and the switch of the count line',
  named: 'named versions: added, moved, removed',
  lines: 'lines of work made, removed and brought back, with who and why',
  imports: 'import records and the matches of old Git authors',
  handover: 'the spare owner key and the hand-overs of the store',
  rights: 'the rights to read and write a store or a folder. (The log "access" is the access log: access-rows.mjs)',
  people: 'builders, teams, who reports to whom, HR facts',
  shares: 'named shares: given, passed on, confirmed, ended, asked for',
  restricted: 'things marked restricted',
  items: 'goals and items: set, given, started, handed in, accepted, sent back, ended',
  reviews2: 'the regular reviews and their settings',
  holds: 'holds and uses of the emergency path',
  parts: 'caches and seeds: registered, removed',
  repair: 'repair plans, repairs done, parts signed as lost',
  sync: 'what was taken in from another store by a sync',
  assets: 'design assets: states, locks, end dates',
  // AI actors, the graph and the register.
  nodes: 'a person\'s corrections of the graph: these two pieces are the same, or are not; a hand-made link or tag',
  actors: 'AI actors: the register with identity and sponsor, grants, reviews of a registration',
  register: 'the register of Skills, Connectors and Plugins: entries, reviews, picks; the reviewer role',
  deny: 'the deny list of the register: blocks and lifts; it only grows',
  workspace: 'drafts and actor memory of a builder: made, edited, pinned, deleted',
  offers: 'the builder\'s signature on an actor\'s change, refusals, and the count of offers',
  models: 'the model register: each LLM named as inside or outside, with its address; taken out',
  sessions: 'sessions of AI actors: started, ended, permission requests, notes handed over',
  // The company, Playbooks and persons.
  stores: 'the stores of a company: registered, renamed, archived; which builder holds which',
  cards: 'feature cards and release cards: written, approved, marked public',
  playbooks: 'Playbooks: published versions, owners, reviewers, retired',
  runs: 'runs of a Playbook: opened, pieces of work, judgments, state',
  persons: 'reports about a person and requests to forget one',
});

export function encodeEntry({ body, sigs, time }) {
  if (!(body instanceof Uint8Array) || !Array.isArray(sigs) || !sigs.length) fail('FAULT', 'a record of the ledger is a signed request');
  if (!Number.isSafeInteger(time)) fail('FAULT', 'a record of the ledger needs the time of the door');
  return encode([LEDGER_FORMAT, Buffer.from(body), sigs.map(([id, sig]) => [idToBytes(id, 'key'), Buffer.from(sig)]), time]);
}

// row: a row of a ledger log ({ seq, key, body }). Returns the record:
//   { id, seq, kind, payload, by: [key ids], who: the first signer, time, at, body, sigs }
export function decodeEntry(row) {
  let v;
  try {
    v = decode(row.body);
  } catch {
    fail('DAMAGED', `record ${row.key} of the ledger is not readable`);
  }
  if (!Array.isArray(v) || v.length !== 4 || !(v[1] instanceof Uint8Array) || !Array.isArray(v[2])) fail('DAMAGED', `record ${row.key} of the ledger is not readable`);
  if (v[0] > LEDGER_FORMAT) fail('BAD_FORMAT', `a record of the ledger has format ${v[0]}; this program reads up to ${LEDGER_FORMAT}`);
  if (idOf('record', v[1]) !== row.key) fail('DAMAGED', `record ${row.key} of the ledger does not hash to its id`);
  const inner = decode(v[1]);
  if (!Array.isArray(inner) || inner.length !== 4 || inner[3] === null || typeof inner[3] !== 'object') fail('DAMAGED', `record ${row.key} of the ledger is not readable`);
  const sigs = v[2].map(([id, sig]) => [idFromBytes(id, 'key'), sig]);
  const by = [];
  for (const [id] of sigs) if (!by.includes(id)) by.push(id);
  return {
    id: row.key,
    seq: row.seq,
    kind: inner[1],
    store: idFromBytes(inner[2], 'record'),
    payload: inner[3],
    by,
    who: by[0],
    time: v[3],
    at: Number.isSafeInteger(inner[3].at) ? inner[3].at : v[3],
    body: v[1],
    sigs,
  };
}

// The state of one area, worked out from its log and kept in memory while the log stands.
//   fresh()              the empty state
//   apply(state, entry)  takes one record in (entry: see decodeEntry)
// Returns stateOf(store). The state is the area's own; hand out copies or frozen views.
export function ledgerMemory(log, fresh, apply) {
  if (!Object.hasOwn(LEDGER_LOGS, log)) fail('FAULT', `"${log}" is not a log of the ledger; add it to LEDGER_LOGS`);
  return logMemory(log, fresh, (state, row) => apply(state, decodeEntry(row)));
}

// One record by its id, or null.
export function entryOf(store, log, id) {
  const row = store.records.last(log, id);
  return row ? decodeEntry(row) : null;
}

// The records of a log, oldest first. opts: { after: row number, limit }.
export function entriesOf(store, log, opts = {}) {
  return store.records.range(log, opts.after || 0, opts.limit || 1000).map(decodeEntry);
}

// Calls each(entry) for every record of a log, oldest first, in batches.
export function eachEntry(store, log, each) {
  for (let after = 0; ; ) {
    const rows = store.records.range(log, after, 500);
    if (!rows.length) return;
    for (const row of rows) {
      after = row.seq;
      each(decodeEntry(row));
    }
  }
}

// ── Small helpers for the areas ──────────────────────────────────────────────

// Safely decodes a 33-byte id from a payload field. Returns the string id, or null
// when the bytes are absent, the wrong type, or the wrong domain. Used throughout
// the truth layer to tolerate damaged or future-format records without throwing.
export const safeId = (bytes, domain) => {
  if (!(bytes instanceof Uint8Array)) return null;
  try {
    return idFromBytes(bytes, domain);
  } catch {
    return null;
  }
};

// An id inside a payload is kept as its 33 bytes. These turn it back and forth, and refuse
// what is not an id of the kind asked for.
export function idIn(text, domain, what) {
  try {
    return idToBytes(text, domain);
  } catch {
    fail('BAD_ID', `${what} is not a valid id; copy it again from the command that printed it`);
  }
}

export function idOut(bytes, domain, what = 'an id in a record') {
  if (!(bytes instanceof Uint8Array)) fail('USAGE', `${what} is missing`);
  try {
    return idFromBytes(bytes, domain);
  } catch {
    fail('BAD_ID', `${what} is not a valid id`);
  }
}

// A short word of the program (a kind, a team, a function, a right): small letters, digits,
// dot, dash, underscore. Never a sentence, never a person's name.
const WORD = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export function wordIn(text, what) {
  if (typeof text !== 'string' || !WORD.test(text)) fail('USAGE', `${what} is a short word: small letters, digits, dot, dash or underscore, at most 64`);
  return text;
}
export const isWord = (text) => typeof text === 'string' && WORD.test(text);

// Working days (the same count as review.window_days): Saturday and
// Sunday in UTC are not working days; holidays are not known.
const DAY = 24 * 60 * 60 * 1000;
export function addWorkingDays(time, days) {
  let t = time;
  for (let left = days; left > 0; ) {
    t += DAY;
    const d = new Date(t).getUTCDay();
    if (d !== 0 && d !== 6) left -= 1;
  }
  return t;
}
export const addDays = (time, days) => time + days * DAY;
export const DAY_MS = DAY;
