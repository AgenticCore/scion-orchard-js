// The limits of the server and of its clients, in one place.
//
// Each limit has its name, its default, its range and what happens when a call breaks it:
// the code of its refusal (base/errors.mjs). A limit is never a hang: a call that breaks one
// is refused or cut off, and the server goes on answering the others.
//
// The numbers are used from here by listen.mjs (DEFAULT_LIMITS), wire.mjs (the largest call
// and the largest answer) and client.mjs (the time limit of a call).
//
// Three more limits live in the door layer, in door/remote.mjs, because that layer is below
// this one and may not import from it. They are named in LIMITS below with where: 'door':
//   MAX_ROWS = 5000               rows of a log in one answer of "sync.rows" (more is cut off,
//                                 and the clone asks again from where the answer ended)
//   MAX_BATCH_BYTES = 16 MiB      what one answer carries of rows or contents (the rest is
//                                 named and asked for in the next batch)
//   MAX_WANT = 50000              contents named in one batch of "objects.want" or
//                                 "objects.lack" (more is refused: TOO_BIG)
// When one of those three is changed there, change its row here too.
//
// The retry of a clone (server/clone.mjs, followServer) has its own small numbers there:
// at most three tries in all, for CAS, OVERLOAD and BUSY only, with a short growing wait.

import { fail } from '../base/errors.mjs';

const MIB = 1024 * 1024;

export const MAX_CALL_BYTES = 48 * MIB;
export const MAX_ANSWER_BYTES = 64 * MIB;
export const MAX_WAITING = 256;
export const CALL_TIMEOUT_MS = 120000;
export const IDLE_MS = 30000;
export const CLIENT_TIMEOUT_MS = 120000;

// What startServer uses when it is given no limits of its own.
export const DEFAULT_LIMITS = Object.freeze({ maxWaiting: MAX_WAITING, callTimeoutMs: CALL_TIMEOUT_MS, idleMs: IDLE_MS, maxCallBytes: MAX_CALL_BYTES });

// The table of every limit. min and max: the range a limit may be set to (in the unit of
// the limit). code: the refusal a call gets that breaks it; null when the connection is cut
// without an answer (the client then says OFFLINE).
export const LIMITS = Object.freeze(
  [
    { name: 'maxCallBytes', where: 'server', unit: 'bytes', value: MAX_CALL_BYTES, min: 1 * MIB, max: 256 * MIB, code: 'TOO_BIG', what: 'the largest call a client may send; a larger one is refused and its bytes are not kept' },
    { name: 'maxWaiting', where: 'server', unit: 'calls', value: MAX_WAITING, min: 1, max: 4096, code: 'OVERLOAD', what: 'the most calls that may wait for their turn at once; the next one is refused and nothing of it is taken' },
    { name: 'callTimeoutMs', where: 'server', unit: 'ms', value: CALL_TIMEOUT_MS, min: 1000, max: 3600000, code: null, what: 'the time a client has to finish sending its call; then the connection is cut (the client sees OFFLINE)' },
    { name: 'idleMs', where: 'server', unit: 'ms', value: IDLE_MS, min: 1000, max: 600000, code: null, what: 'how long a connection may send nothing before it is closed (the client sees OFFLINE)' },
    { name: 'maxAnswerBytes', where: 'client', unit: 'bytes', value: MAX_ANSWER_BYTES, min: 1 * MIB, max: 512 * MIB, code: 'TOO_BIG', what: 'the largest answer a client takes from a server' },
    { name: 'clientTimeoutMs', where: 'client', unit: 'ms', value: CLIENT_TIMEOUT_MS, min: 1000, max: 3600000, code: 'OFFLINE', what: 'the time a client waits for the answer to one call' },
    { name: 'maxRows', where: 'door', unit: 'rows', value: 5000, min: 1, max: 5000, code: null, what: 'rows of a log in one answer; more is cut off and asked for again (door/remote.mjs)' },
    { name: 'maxBatchBytes', where: 'door', unit: 'bytes', value: 16 * MIB, min: 1 * MIB, max: 16 * MIB, code: null, what: 'what one answer carries of rows or contents; the rest is named and asked for in the next batch (door/remote.mjs)' },
    { name: 'maxWant', where: 'door', unit: 'contents', value: 50000, min: 1, max: 50000, code: 'TOO_BIG', what: 'contents named in one batch; more is refused (door/remote.mjs)' },
  ].map((row) => Object.freeze(row)),
);

// Checks limits handed to a server against their ranges. given: { name: value }, as in
// startServer's opts.limits. Returns the full set (DEFAULT_LIMITS with the given ones).
// Refuses (USAGE) the first limit that is not a limit of the server or is out of its range.
export function limitsOf(given = {}) {
  const out = { ...DEFAULT_LIMITS };
  for (const [name, value] of Object.entries(given || {})) {
    const row = LIMITS.find((l) => l.name === name && l.where === 'server');
    if (!row) fail('USAGE', `"${String(name).slice(0, 40)}" is not a limit of the server`);
    if (!Number.isSafeInteger(value) || value < row.min || value > row.max) fail('USAGE', `the limit ${name} is a whole number from ${row.min} to ${row.max} (${row.unit})`);
    out[name] = value;
  }
  return Object.freeze(out);
}
