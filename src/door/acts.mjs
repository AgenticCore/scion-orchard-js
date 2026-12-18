// Acts: the one way a record of the ledger is written (truth/ledger.mjs).
//
// An area (the approval record, the builders, the shares, the items, …) defines each of its
// acts here with defineAct. The act is then a function of the door like every other:
//
//   act(store, request, now) -> { id, …result, alerts }
//
// and it always does the same steps, in the same order:
//   1. a clone hands the request on to its server (forward.mjs);
//   2. the request is opened: the kind is known, its payload holds only the fields of the
//      kind, every signature is of a live registered key (request.mjs);
//   3. it was signed now (payload.at within ten minutes of the door's time), so an old
//      signed request cannot be used later;
//   4. the same request a second time changes nothing and gets the first answer's id;
//   5. the first signer is what the act needs: a person with their own key (never the key
//      of an AI actor or a machine, unless the act says so), and, where the act needs a
//      builder, a key that is tied to a builder who is switched on;
//   6. the area's own check runs (spec.run); it refuses with a code, or says what to write;
//   7. in ONE step: the record is added to the area's log, with whatever else the act
//      writes, and its row of the admin log when the act is on the short list.
//
// spec:
//   log      the ledger log of the area (LEDGER_LOGS)
//   fields   the fields of the payload, besides "at"
//   by       'person' (default) | 'builder' | 'any'
//            person: the first signer is a person's own key. builder: and that person is a
//            builder who is switched on. any: also an AI actor or a machine may send it.
//   admin    the name of the act in the admin log, when it is on the short list; a
//            row is also written whenever the act raises an alert
//   run(ctx) the check. ctx: { store, kind, id, payload, who, signers, register, rules, now,
//            builder (the builder record of the first signer, or null),
//            contentId(bytes, what) -> the id of a content the store holds (a reason, the
//            words of an item, a person card), textOf(id) -> its text }
//            Returns { result?, about?, alerts?, also?, commit? }:
//              commit  (write) => anything. For an act that also moves a line, lands a
//                      change or writes a key event: it calls the door's own function
//                      (moveRef, landChange, keyEvent, setRules) and hands it `write` as
//                      that function's "also", so both happen in one step. See below.
//              result  what the caller gets back, beside the id (or a function of what
//                      commit returned)
//              about   the facts for the admin log (ids, numbers, words: admin-rows.mjs)
//              alerts  [{ kind, to?: ['owner', 'auditor', 'admins'], … }]
//              also    [[log, key, bytes], …] further rows written in the same step
//                      (only rows of the ledger; an area never writes another area's log)
//
// Nothing else writes a ledger log: the layering test lets only this file append to them.

import { fail } from '../base/errors.mjs';
import { idFromBytes } from '../base/hash.mjs';
import { grayOf } from '../truth/gray.mjs';
import { LEDGER_LOGS, encodeEntry } from '../truth/ledger.mjs';
import { builderOfKey } from '../truth/people.mjs';
import { writerOf } from '../truth/record-writer.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { logAct } from './admin-log.mjs';
import { SIGNED_WINDOW_MS, writable } from './door.mjs';
import { forwardOf } from './forward.mjs';
import { knownTo, markScanned, scanOptions, scanStored, storedHoldsHidden, usedUp, vouch, wasScanned } from './intake.mjs';
import { registerKind } from './kinds.mjs';
import { openRequest, requestId } from './request.mjs';

const acts = new Map(); // kind -> act function
const specs = new Map(); // kind -> spec

export function defineAct(kind, spec) {
  // (spec.log may be a function of the payload: the decision of an approval is kept in the
  // log of the thing it decides, door/approvals.mjs.)
  if (typeof spec.log !== 'function' && !Object.hasOwn(LEDGER_LOGS, spec.log)) fail('FAULT', `the act "${kind}" names "${spec.log}", which is not a log of the ledger`);
  if (typeof spec.run !== 'function') fail('FAULT', `the act "${kind}" has no check`);
  if (acts.has(kind)) fail('FAULT', `the act "${kind}" is defined twice`);
  // spec.spare: the spare owner key may send this kind; spec.auditor: the auditor may.
  registerKind(kind, [...spec.fields, 'at'], { spare: Boolean(spec.spare), auditor: Boolean(spec.auditor) });
  const by = spec.by || 'person';
  const act = (store, request, now) => {
    const forward = forwardOf(store);
    if (forward) return forward('act', request, now);
    writable(store);
    if (!Number.isSafeInteger(now)) fail('USAGE', 'a request is handed to the door with the time of the door');
    // (spec.open: an act with its own opening, for the one request that a key which is no
    // longer live may send: a revoked owner key stops a hand-over. It returns
    // what openRequest returns.)
    const { payload, who, signers, register } = typeof spec.open === 'function' ? spec.open(store, request, kind) : openRequest(store, request, kind);
    if (!Number.isSafeInteger(payload.at) || Math.abs(now - payload.at) > SIGNED_WINDOW_MS) fail('STALE', 'the request was signed too long ago (or its time is not this time); sign it again');
    const id = requestId(request);
    const log = typeof spec.log === 'function' ? spec.log(payload) : spec.log;
    if (!Object.hasOwn(LEDGER_LOGS, log)) fail('USAGE', 'the request names a log that is not a log of the ledger');
    if (store.records.last(log, id)) return { id, repeated: true, alerts: [] };
    if (by !== 'any' && who.kind !== 'person') fail('NOT_ALLOWED', `this is decided by a person, signing with their own key; "${who.name}" is the key of ${who.kind === 'actor' ? 'an AI actor' : 'a machine'}`);
    const builder = builderOfKey(store, who.id);
    if (by === 'builder' && (!builder || builder.off)) fail('NOT_ALLOWED', builder ? 'this builder is switched off' : `the key "${who.name}" is tied to no builder; an admin adds the builder first (orchard builder add)`);
    const ctx = {
      store,
      kind,
      id,
      payload,
      who,
      signers,
      register,
      rules: rulesOf(store),
      now,
      builder,
      contentId: (bytes, what) => contentIdOf(store, who, bytes, what, now),
      textOf: (contentId) => textOfContent(store, contentId),
    };
    const out = spec.run(ctx) || {};
    const alerts = out.alerts || [];
    const w = writerOf(store);
    let written = false;
    const write = () => {
      if (written) fail('FAULT', `the record of the act "${kind}" was written twice`);
      written = true;
      w.append(log, id, encodeEntry({ body: request.body, sigs: request.sigs, time: now }));
      for (const [alsoLog, key, bytes] of out.also || []) {
        if (!Object.hasOwn(LEDGER_LOGS, alsoLog)) fail('FAULT', `the act "${kind}" writes "${alsoLog}", which is not a log of the ledger`);
        w.append(alsoLog, key, bytes);
      }
      // (out.logged: an act that is not always on the short list says so for this one
      // record: the decision of an approval whose area wants a row.)
      if (spec.admin || alerts.length || out.logged) logAct(store, spec.admin || kind, now, signers, out.about || {}, alerts);
    };
    // An act that also moves a line, lands a change or writes a key event does that with
    // the door's own function, which is one step by itself (a transaction cannot stand
    // inside another). Such an act returns commit(write): it calls the door's function and
    // hands it write as the "also" of that step, so the record and the move happen together
    // or not at all.  Example: commit: (write) => moveRef(store, { …, also: write })
    let extra;
    if (typeof out.commit === 'function') {
      extra = out.commit(write);
      if (!written) fail('FAULT', `the act "${kind}" did its step without writing its record`);
    } else w.transaction(write);
    const result = typeof out.result === 'function' ? out.result(extra) : out.result || {};
    return { id, ...result, alerts };
  };
  acts.set(kind, act);
  specs.set(kind, Object.freeze({ ...spec, by }));
  return act;
}

// The act of a kind, or null. (The server and the command line find an act by the kind of
// the request they were handed.)
export function actOf(kind) {
  return acts.get(kind) || null;
}

export function actKinds() {
  return [...acts.keys()].sort();
}

export function actSpec(kind) {
  return specs.get(kind) || null;
}

// A content a record names (a typed reason, the words of an item, a person card): it must
// be in the store, looked at for secrets and hidden text, and not hidden itself.
//
// PROOF OF POSSESSION (door/intake.mjs). The sending key must
// have shown that it HOLDS the bytes (it staged them: every command stages the texts it sends
// with its own key, and a clone sends them to objects.put before the act) or that it MAY
// READ them by their id (a file content the one read check opens to it: vouch). Knowing the
// id of a content is never enough: until this check a builder named the id of a file he
// could not read as the reason of his own act, and the ask of that area showed him the text.
// It is asked BEFORE anything is said about the content, with one answer for "not in the
// store", "hidden" and "not yours", so that nothing is learned about a content by naming it.
function contentIdOf(store, who, bytes, what, now) {
  let id;
  try {
    id = idFromBytes(bytes, 'content');
  } catch {
    fail('BAD_ID', `${what} is named by the id of a content`);
  }
  const known = () => {
    if (knownTo(store, who, id)) return true;
    // Not sent by this key: a file content it may read by its id (the index of the file
    // contents is brought up first, truth/used.mjs), as objects.put vouches for a clone.
    usedUp(store);
    return vouch(store, who, [[id, null, null]], now) > 0;
  };
  if (!known()) fail('NOT_ALLOWED', `this request names a content that you have not sent and may not read: ${what}. Type it again with your own key (the text is stored first, by the key that signs)`);
  if (grayOf(store, id)) fail('HIDDEN_CONTENT', `${what} was hidden in this store`);
  if (!store.content.has(id)) fail('NOT_LOCAL', `${what} is not in the store; store the text first`);
  if (!wasScanned(store, id)) {
    if (scanStored(store, id, scanOptions(store)).length) fail('SECRET', `${what} holds a secret; write it without the secret`);
    if (storedHoldsHidden(store, id, undefined)) fail('HIDDEN_CONTENT', `${what} holds text that was hidden in this store; say it in other words`);
    markScanned(store, id, store.content.sizeOf(id) || 0);
  }
  return id;
}

export const MAX_TEXT = 64 * 1024;
function textOfContent(store, id) {
  const size = store.content.sizeOf(id);
  if (size === null) return null;
  if (size > MAX_TEXT) fail('TOO_BIG', `a text of a record is at most ${MAX_TEXT} bytes`);
  const bytes = store.content.get(id);
  return bytes ? Buffer.from(bytes).toString('utf8') : null;
}
