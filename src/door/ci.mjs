// The CI door, inbound: a CI machine's signed result, recorded on a version.
//
// A CI machine (a registered key of the kind "machine" that holds the right "door-ci", the
// same right the outbound check asks of it to send) signs an event about one change: the
// name of what ran ("unit-tests", "build", "deploy-staging"), its state, a short summary,
// and the hashes of what it made (its artifacts). The door checks the event like every
// request: signed by a live key of this store, made for this store, only the fields of a
// "ci-event", signed a few minutes ago at most. Then it is written into the log "ci-results"
// under the id of the change, whole (the signed request is kept with it, so it can be
// checked again from the log alone), and nothing else changes:
//
//   - A result is a fact about a version, never content. It is not stored as a file, it
//     changes no line, it is no vote and no approval, and it lets nothing leave.
//   - The words kept in the clear (the name and the summary) hold no secret, no character
//     that is not text, and no text that was hidden in this store (plainWords).
//   - The artifacts are named by their content ids only; their bytes are not taken in.
//   - The same signed event sent twice is recorded once.
//
// Anybody who may read the store can list the results of a version (ciResults).

import { fail } from '../base/errors.mjs';
import { idFromBytes, idOf, idToBytes, parseId } from '../base/hash.mjs';
import { decodeEvent, encodeEvent } from '../truth/proposals.mjs';
import { writerOf } from '../truth/record-writer.mjs';
import { plainWords, writable } from './door.mjs';
import { openRequest } from './request.mjs';

export const CI_LOG = 'ci-results';
// The right a CI machine holds. It is the right of the outside door "ci" (boundary/outbound.mjs
// names it rightOf('ci'); the door layer is below the boundary and cannot import it).
export const CI_RIGHT = 'door-ci';
export const CI_STATES = Object.freeze(['started', 'passed', 'failed', 'cancelled']);
export const CI_WINDOW_MS = 10 * 60 * 1000; // how old the signed event may be when it reaches the door
export const MAX_RESULTS = 1000; // results on one version
const MAX_SUMMARY = 1000;
const MAX_ARTIFACTS = 100;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

// request: makeRequest(machine, 'ci-event', store.id, { change: id bytes, name, state, at,
// summary, artifacts: [content id bytes] }).
// Returns { result: its id, change, name, state, already? }.
export function recordCiEvent(store, request, now) {
  writable(store);
  if (!Number.isSafeInteger(now)) fail('USAGE', 'the door needs the time');
  const { payload, who, signers } = openRequest(store, request, 'ci-event');
  if (signers.length !== 1) fail('NOT_ALLOWED', 'a CI result is signed by the one CI machine that reports it');
  if (who.kind !== 'machine') fail('NOT_ALLOWED', `"${who.name}" is not a machine; a CI result is reported by a registered CI machine with its own key, never by a person or an AI actor`);
  if (!who.rights.includes(CI_RIGHT)) fail('NOT_ALLOWED', `the machine "${who.name}" is not registered for the CI door (it does not hold the right "${CI_RIGHT}"); the owner, or two admins, can give it`);
  if (!(payload.change instanceof Uint8Array)) fail('USAGE', 'a CI result names the change it ran on: its id, as bytes');
  const change = idFromBytes(payload.change, 'change');
  if (!store.change(change)) fail('UNKNOWN', `there is no change ${change} in this store; report the result on a change that landed here`);
  if (!Number.isSafeInteger(payload.at) || Math.abs(now - payload.at) > CI_WINDOW_MS) fail('STALE', 'the CI result was signed too long ago (or its time is not this time); sign it again when you send it');
  const name = payload.name;
  if (typeof name !== 'string' || !NAME.test(name)) fail('USAGE', 'the name of what ran is 1 to 100 letters, digits and . _ : / - (for example "unit-tests"), starting with a letter or a digit');
  plainWords(name, 'the name of the CI result', store);
  if (!CI_STATES.includes(payload.state)) fail('USAGE', `the state of a CI result is one of: ${CI_STATES.join(', ')}`);
  const summary = payload.summary === undefined ? '' : payload.summary;
  if (typeof summary !== 'string') fail('USAGE', 'the summary of a CI result is text');
  if (summary.length > MAX_SUMMARY) fail('TOO_BIG', `the summary of a CI result is at most ${MAX_SUMMARY} characters; put the full report into an artifact and name its hash`);
  if (summary !== '') plainWords(summary, 'the summary of the CI result', store);
  const raw = payload.artifacts === undefined ? [] : payload.artifacts;
  if (!Array.isArray(raw)) fail('USAGE', 'the artifacts of a CI result are a list of content ids, as bytes');
  if (raw.length > MAX_ARTIFACTS) fail('TOO_BIG', `a CI result names at most ${MAX_ARTIFACTS} artifacts; pack more into one archive and name its hash`);
  const artifacts = [];
  for (const a of raw) {
    const id = idFromBytes(a, 'content');
    if (!artifacts.includes(id)) artifacts.push(id);
  }

  // The same signed event again: recorded once.
  // (Only a row that holds the 33 bytes of the id is decoded: decoding every row made
  // each result slower than the one before, 22 ms at 1000.)
  const id = idOf('record', request.body);
  const idBytes = idToBytes(id, 'record');
  const rows = store.records.find(CI_LOG, change);
  for (const row of rows) {
    if (!Buffer.from(row.body.buffer, row.body.byteOffset, row.body.length).includes(idBytes)) continue;
    const ev = decodeEvent(row.body);
    if (idFromBytes(ev.data.id, 'record') === id) return { result: id, change, name, state: payload.state, already: true };
  }
  if (rows.length >= MAX_RESULTS) fail('TOO_BIG', `the change ${change} has ${MAX_RESULTS} CI results already, the most one version keeps; report on a newer change`);
  writerOf(store).transaction(() => {
    writerOf(store).append(
      CI_LOG,
      change,
      encodeEvent({
        kind: 'result',
        time: now,
        who: who.id,
        data: { id: idToBytes(id, 'record'), name, state: payload.state, at: payload.at, summary, artifacts: artifacts.map((x) => idToBytes(x, 'content')), request: Buffer.from(request.body), sig: Buffer.from(request.sigs[0][1]) },
      }),
    );
  });
  return { result: id, change, name, state: payload.state };
}

// The CI results of one version, oldest first:
//   [{ result, change, name, state, at, time, by, summary, artifacts }]
//   at: when the machine signed it; time: when the door recorded it; by: the machine's key.
// opts.latest: only the newest result of each name.
export function ciResults(store, change, opts = {}) {
  parseId(change, 'change');
  if (!store.change(change)) fail('UNKNOWN', `there is no change ${change} in this store`);
  const out = [];
  for (const row of store.records.find(CI_LOG, change)) {
    const ev = decodeEvent(row.body);
    if (ev.kind !== 'result') continue;
    const d = ev.data;
    out.push({ result: idFromBytes(d.id, 'record'), change, name: d.name, state: d.state, at: d.at, time: ev.time, by: ev.who, summary: d.summary, artifacts: d.artifacts.map((a) => idFromBytes(a, 'content')) });
  }
  if (!opts.latest) return out;
  const last = new Map();
  for (const r of out) last.set(r.name, r);
  return out.filter((r) => last.get(r.name) === r);
}
