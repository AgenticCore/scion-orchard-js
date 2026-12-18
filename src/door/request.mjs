// Signed requests: how anyone asks the door for anything.
//
// A request ("request", format 1) is bytes plus signatures:
//   body = encode([1, kind, store id, payload])
//   sigs = [[key id, signature over body], …]     the first signer is the one who acts
// The door accepts a request only when every signature verifies against a key that is
// registered in this store and not revoked. A name without its key proves nothing.
// The same shape will travel over the network; nothing here assumes one process.

import { decode, encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromBytes, idOf, idToBytes } from '../base/hash.mjs';
import { verifySignature } from '../truth/keys.mjs';
import { builderOfKey } from '../truth/people.mjs';
import { cleanBody, registerOf, signedBytes } from '../truth/registry.mjs';
import { cleanRules, signedRules } from '../truth/rulebook.mjs';
import { SPARE_RIGHT, auditorMaySend, fieldsOf, registerKind, spareMaySend } from './kinds.mjs';

export const REQUEST_FORMAT = 1;
export const MAX_REQUEST_BYTES = 32 * 1024 * 1024; // room for a change of some 300,000 files
export const REQUEST_KINDS = Object.freeze(['propose', 'revise', 'vote', 'withdraw', 'review', 'undo', 'redo', 'hide', 'sweep', 'purge-ask', 'purge', 'secret-drop', 'send', 'release', 'anchor', 'audit-read', 'publish-release', 'publish-approve', 'publish-withdraw', 'ci-event', 'clean-up']);
// What the key of the auditor may ask for, and nothing else: it reads every log, signs
// anchors, and changes nothing.
export const AUDITOR_KINDS = Object.freeze(['anchor', 'audit-read']);

// What each kind of request may hold, and nothing else. (A vote is kept with its whole signed request, so a field nobody reads would be kept
// in the records too, with whatever was put into it.)
const PAYLOAD = Object.freeze({
  propose: ['packet', 'why'],
  revise: ['proposal', 'packet'],
  vote: ['proposal', 'packet', 'version', 'round', 'verdict', 'note'],
  withdraw: ['proposal'],
  review: ['change', 'verdict', 'note'],
  undo: ['ref', 'expect'],
  redo: ['ref', 'expect'],
  hide: ['content', 'why', 'priority', 'keep'],
  sweep: ['ref', 'days', 'why', 'priority'],
  'purge-ask': ['content', 'why'],
  purge: ['content', 'ask'],
  'secret-drop': ['seq', 'why'],
  // Asks the outbound check to send through one outside door (boundary/outbound.mjs).
  // at: when it was signed; a request is good for a few minutes.
  send: ['door', 'at'],
  // Releases one labelled change for this store (door/labels.mjs): the change itself
  // (its packet), and the typed reason.
  release: ['packet', 'why'],
  // The auditor (door/audit.mjs). An anchor: the ends of the logs as the signer saw them.
  // A read of one log, which is written down itself.
  anchor: ['at', 'heads'],
  'audit-read': ['log', 'after', 'limit'],
  // The public release path (door/publish.mjs).
  'publish-release': ['ref', 'path', 'content', 'kind', 'batch', 'why'],
  'publish-approve': ['releases', 'batch', 'not_before'],
  'publish-withdraw': ['release', 'why'],
  // The CI door, inbound (door/ci.mjs): a signed event of a CI machine, and
  // its result, recorded on a version.
  'ci-event': ['change', 'name', 'state', 'at', 'summary', 'artifacts'],
  // The clean-up of contents nothing uses any more (door/cleanup.mjs).
  // round: the number of the clean-up round this request is for (so that two requests
  // with the same words are two requests, and an old one cannot be sent again).
  'clean-up': ['why', 'contents', 'round'],
});

// The time a signed thing says is the time it reached the door, give or take ten minutes
// (door/door.mjs hands this value on under the same name).
export const SIGNED_WINDOW_MS = 10 * 60 * 1000;

// The kinds of the first group that change something and do not name the exact state they act on
// (a vote names its version and its round, an undo the head it saw, a clean-up its round; a
// "propose" sent twice lands once). Each of these may carry "at": the time it was signed.
// When it is there, the door takes the request only within ten minutes of that time, as
// every act of the areas does (door/acts.mjs), so that a request signed long ago cannot be
// used later. The commands of this program always send it. A request WITHOUT "at" is still
// taken: the format of a request did not change (REQUEST_FORMAT stays 1), and the requests
// that are stored (a review keeps its signed request) and those signed by an older program
// stay valid. (Otherwise a "withdraw" signed 200 days before could take effect.)
export const SIGNED_AT_KINDS = Object.freeze(['revise', 'withdraw', 'review', 'hide', 'sweep', 'purge-ask', 'purge', 'secret-drop', 'release', 'publish-release', 'publish-approve', 'publish-withdraw']);

// These kinds are registered in the one list of kinds (kinds.mjs). The areas of the
// program register theirs there too, each from its own file.
for (const kind of REQUEST_KINDS) registerKind(kind, SIGNED_AT_KINDS.includes(kind) ? [...PAYLOAD[kind], 'at'] : PAYLOAD[kind], { auditor: AUDITOR_KINDS.includes(kind) });

// Made by the one who asks. signers: one or more signers (see keys.mjs).
export function makeRequest(signers, kind, storeId, payload) {
  const list = Array.isArray(signers) ? signers : [signers];
  const body = encode([REQUEST_FORMAT, kind, idToBytes(storeId, 'record'), payload]);
  return { kind, body, sigs: list.map((s) => [s.keyId, s.sign(body)]) };
}

// A builder who was switched off (a leaver): every key tied to that
// builder is refused from that moment, the builder's own keys and those of the AI actors
// and machines the builder answers for. Everything that takes a signature asks here: a
// request (openRequest below), a key event and a version of the rule book (door/door.mjs).
// (A switched-off admin must not sign key events just because only
// the requests asked.)  key: the key row of the register.
export function refuseSwitchedOff(store, key) {
  const builder = builderOfKey(store, key.id);
  if (builder && builder.off) fail('NOT_ALLOWED', `the builder of the key "${key.name}" is switched off; every key tied to that builder is refused`);
}

// Checked by the door. Returns { kind, payload, signers: [key ids], who: the first signer's key }.
// now: the time of the door. The doors of the kinds of SIGNED_AT_KINDS hand it in: a
// request of such a kind that says when it was signed ("at") is taken only near that time.
export function openRequest(store, request, wantKind, now = null) {
  if (!request || !(request.body instanceof Uint8Array) || !Array.isArray(request.sigs) || request.sigs.length === 0) fail('BAD_SIGNATURE', 'a request must be signed');
  // Looked at before anything of it is decoded or verified: a request has a largest size.
  if (request.body.length > MAX_REQUEST_BYTES) fail('TOO_BIG', `the request has ${request.body.length} bytes; the largest request is ${MAX_REQUEST_BYTES} bytes. Split the change into smaller ones`);
  if (request.sigs.length > 20) fail('TOO_BIG', 'a request carries at most 20 signatures');
  let parts;
  try {
    parts = decode(request.body);
  } catch {
    fail('USAGE', 'the request is not readable');
  }
  if (!Array.isArray(parts) || parts.length !== 4) fail('USAGE', 'the request is not readable');
  if (parts[0] !== REQUEST_FORMAT) fail('BAD_FORMAT', `the request has format ${parts[0]}`);
  const kind = parts[1];
  const fields = fieldsOf(kind);
  if (!fields || (wantKind && kind !== wantKind)) fail('USAGE', wantKind ? `this is not a "${wantKind}" request` : 'this kind of request is not known to the door');
  if (idFromBytes(parts[2], 'record') !== store.id) fail('NOT_ALLOWED', 'the request was made for another store');
  const payload = parts[3];
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || payload instanceof Uint8Array) fail('USAGE', 'the request is not readable');
  const stray = Object.keys(payload).filter((k) => !fields.includes(k));
  if (stray.length) fail('USAGE', `a "${kind}" request holds only: ${fields.join(', ')}. It also holds a field the door does not know`);
  if (SIGNED_AT_KINDS.includes(kind) && payload.at !== undefined) {
    if (!Number.isSafeInteger(now)) fail('USAGE', 'a request is handed to the door with the time of the door');
    if (!Number.isSafeInteger(payload.at) || Math.abs(now - payload.at) > SIGNED_WINDOW_MS) fail('STALE', 'the request was signed too long ago (or its time is not this time); sign it again');
  }
  const register = registerOf(store);
  const signers = [];
  for (const [id, sig] of request.sigs) {
    const key = register.live(id);
    if (!verifySignature(key.publicKey, request.body, sig)) fail('BAD_SIGNATURE', `the signature of "${key.name}" does not verify`);
    if (!signers.includes(id)) signers.push(id);
    refuseSwitchedOff(store, key);
    // The key of the auditor changes nothing. (A person who is the owner and the auditor,
    // which is allowed while the owner holds no admin key, still acts as the owner.)
    // The spare owner key starts and stops a hand-over and revokes the owner key, and
    // nothing else.
    if (key.rights.includes(SPARE_RIGHT) && !spareMaySend(kind)) fail('NOT_ALLOWED', `"${key.name}" is the spare owner key: it starts a hand-over of the store, stops one, and revokes the owner key. It signs nothing else`);
    if (key.roles.includes('auditor') && !key.roles.includes('owner') && !auditorMaySend(kind)) fail('NOT_ALLOWED', `"${key.name}" is the key of the auditor: it reads every log and signs anchors, and it changes nothing`);
  }
  return { kind, payload: parts[3], signers, who: register.get(signers[0]), register };
}

// The id of a signed request: the hash of the bytes that were signed. Two requests with the
// same words, signed at the same time, are one request.
export function requestId(request) {
  return idOf('record', request.body);
}

// A key event, signed for the register as it stands now (see registry.mjs).
export function makeKeyEvent(store, signers, kind, rawBody, time) {
  const list = Array.isArray(signers) ? signers : [signers];
  const body = cleanBody(kind, rawBody);
  const message = signedBytes(store.id, store.records.head('keys').chain, kind, body, time);
  return { kind, body, time, signatures: list.map((s) => [s.keyId, s.sign(message)]) };
}

// A new version of the rule book, signed for the rule book as it stands now (see rulebook.mjs).
export function makeRules(store, signers, changes, time) {
  const list = Array.isArray(signers) ? signers : [signers];
  const rules = cleanRules(changes);
  const keysSeq = store.records.head('keys').seq;
  const message = signedRules(store.id, store.records.head('rulebook').chain, keysSeq, rules, time);
  return { rules, time, keysSeq, signatures: list.map((s) => [s.keyId, s.sign(message)]) };
}
