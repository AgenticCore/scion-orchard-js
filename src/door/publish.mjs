// The public release path at the door. What a release is, and its states:
// truth/publish.mjs.
//
//   releaseForPublishing  step 1. A person who holds the right over the item's tightest
//                         source ("release-notes", "release-internal": the same right as
//                         for a labelled change), with a typed reason. The item is
//                         one exact version: a path on a line, with the content that
//                         stands there now.
//   approvePublishing     step 2, by another person, who holds the right "publish"; and,
//                         for the kinds of item the rule book names, step 3, by a third
//                         person, who holds the right "publish-third". One request may
//                         cover several releases (a named batch). Step 2 may carry a "not
//                         before" time.
//   withdrawPublishing    the mark that stops any further sending.
// One person never does two of the steps for the same release. Every step is a signed
// request, written into the log "publish" and into the admin log, also while the release
// path is switched off ("publish.on"). Whether anything is sent is decided by the outbound
// check, at the moment of sending.

import { fail } from '../base/errors.mjs';
import { idFromBytes, idOf, isId } from '../base/hash.mjs';
import { grayOf } from '../truth/gray.mjs';
import { isTighter, readLabel, releaseRight } from '../truth/labels.mjs';
import { encodeEvent } from '../truth/proposals.mjs';
import { PUBLISH_LOG, PUBLISH_RIGHT, THIRD_RIGHT, needsThird, publicStateOf, publicVersionState, releaseForPublic } from '../truth/publish.mjs';
import { writerOf } from '../truth/record-writer.mjs';
import { readRef } from '../truth/refs.mjs';
import { rulesOf } from '../truth/rulebook.mjs';
import { logAct } from './admin-log.mjs';
import { plainWords, writable } from './door.mjs';
import { openRequest } from './request.mjs';

const WORD = /^[a-z][a-z0-9-]{0,29}$/;

// now: the time of the door (a request that says when it was signed is taken only near it).
function onePerson(store, request, kind, now) {
  writable(store);
  const opened = openRequest(store, request, kind, now);
  if (opened.signers.length !== 1 || opened.who.kind !== 'person') fail('NOT_ALLOWED', 'a step of the public release path is signed by one person, with their own key; an AI actor or a machine never releases or approves');
  return opened;
}

function typedReason(store, why, what) {
  const min = rulesOf(store)['release.min_chars'];
  const text = typeof why === 'string' ? why.trim() : '';
  if ([...text].length < min) fail('NEEDS_REASON', `${what} needs a typed reason of at least ${min} characters`);
  if (text.length > 1000) fail('TOO_BIG', `the typed reason of ${what} is at most 1000 characters`);
  plainWords(text, `the typed reason of ${what}`, store);
  return text;
}

// The tightest class the item has: the class of the store, or, when the change that put
// this content at this path was made from tighter material, the class of its label.
// The first-parent line is walked back, one change at a time and with no cap, until the
// change that put this version at the path is found (a release is a rare act of a person);
// when that change cannot be found, the class cannot be told, and nothing is released
// (never the looser class of the store instead).
function tightestOf(store, head, path, content) {
  const mine = store.genesis.cls;
  for (let cur = head; cur; ) {
    const c = store.change(cur);
    if (!c) break;
    const e = c.entries.find((x) => x.path === path);
    if (e) {
      // The newest change that touched the path is the one that put this version there.
      if (e.hash !== content || c.extra.c === undefined) return mine;
      const label = readLabel(c.extra.c);
      return isTighter(label.cls, mine) ? label.cls : mine;
    }
    cur = c.parents[0] || null;
  }
  fail('DAMAGED', 'the change that put this version of the item at its path is not in the history of the line, so the class of the item cannot be told; nothing was released. Verify the store');
}

// Step 1. request: makeRequest(signer, 'publish-release', store.id, { ref, path, content, kind, batch, why }).
//   kind: what kind of item it is (a word, such as "promo", "press", "logo")
//   batch: the campaign it belongs to (a word), or left out
// Returns { release: its id, state: 'released', needsThird, alerts }.
export function releaseForPublishing(store, request, now) {
  const { payload, who } = onePerson(store, request, 'publish-release', now);
  const mine = store.genesis.cls;
  if (mine === 'code') fail('USAGE', 'this is a code store: what is in it leaves by the rules of the code store. The public release path is for one item of a notes or internal store');
  if (typeof payload.ref !== 'string' || typeof payload.path !== 'string' || !(payload.content instanceof Uint8Array)) fail('USAGE', 'a release for publishing names its item: the line, the path, and the exact content');
  if (typeof payload.kind !== 'string' || !WORD.test(payload.kind)) fail('USAGE', 'a release for publishing says what kind of item it is, in one word (such as "promo", "press", "logo")');
  if (payload.batch !== undefined && (typeof payload.batch !== 'string' || !WORD.test(payload.batch))) fail('USAGE', 'the batch of a release is named by one word');
  // Kept in the clear in the publish log and the admin log: looked at like the typed reason.
  plainWords(payload.kind, 'the kind of a release for publishing', store);
  if (payload.batch !== undefined) plainWords(payload.batch, 'the batch of a release for publishing', store);
  const content = idFromBytes(payload.content, 'content');
  const line = readRef(store, payload.ref);
  if (!line || !line.target) fail('UNKNOWN', `there is no line named "${payload.ref.slice(0, 80)}"`);
  // One exact version of one named item: never a folder, never "whatever is there later".
  const entry = store.trees.get(store.rootOf(line.target), payload.path);
  if (!entry || entry.mode === 'dir') fail('UNKNOWN', 'there is no file at that path on that line; a release is for one file, never for a folder');
  if (entry.hash !== content) fail('STALE', 'the file at that path has another content now than the release names; look at it again and release the version you mean');
  if (grayOf(store, content)) fail('HIDDEN_CONTENT', 'this content is hidden; hidden content is never released');
  // A withdrawn mark stops that exact version for good, also when the same
  // request is sent again.
  if (publicVersionState(store, content, payload.path, now)?.state === 'withdrawn') fail('STALE', 'this exact version of the item, at this path, was withdrawn from publishing; a withdrawn version is not released again. Release a new version of the item');
  const cls = tightestOf(store, line.target, payload.path, content);
  const right = releaseRight(cls);
  if (!who.rights.includes(right)) fail('NOT_ALLOWED', `releasing a ${cls} item for publishing needs the right "${right}"; ${who.person} does not hold it. The owner, or two admins, can give it`);
  const why = typedReason(store, payload.why, 'a release for publishing');
  const id = idOf('record', request.body);
  if (releaseForPublic(store, id)) return { release: id, state: 'released', already: true, alerts: [] };
  const third = needsThird(store, payload.kind);
  const alerts = [{ kind: 'publish-release', to: ['owner', 'auditor'], by: who.person, release: id, content, cls, item: payload.kind }];
  writerOf(store).transaction(() => {
    writerOf(store).append(PUBLISH_LOG, id, encodeEvent({ kind: 'release', time: now, who: who.id, data: { ref: payload.ref, path: payload.path, content, kind: payload.kind, batch: payload.batch || null, cls, why, request: Buffer.from(request.body), sig: Buffer.from(request.sigs[0][1]) } }));
    logAct(store, 'publish-release', now, [who.id], { release: id, content, cls, kind: payload.kind, batch: payload.batch, on: rulesOf(store)['publish.on'] }, alerts);
  });
  return { release: id, state: 'released', cls, needsThird: third, alerts };
}

// Steps 2 and 3. request: makeRequest(signer, 'publish-approve', store.id, { releases: [ids as bytes], batch, not_before }).
// For each release the request does the step that is open: the approval (right "publish"),
// or the third approval (right "publish-third"). All of them, or none.
//   batch: when given, every release named must belong to that batch
//   not_before: a time in milliseconds; nothing of these releases is sent before it
// Returns { approved: [{ release, step, state }], alerts }.
export function approvePublishing(store, request, now) {
  const { payload, who, register } = onePerson(store, request, 'publish-approve', now);
  if (!Array.isArray(payload.releases) || payload.releases.length < 1 || payload.releases.length > 500) fail('USAGE', 'an approval names the releases it approves (1 to 500)');
  if (payload.batch !== undefined && (typeof payload.batch !== 'string' || !WORD.test(payload.batch))) fail('USAGE', 'the batch of an approval is named by one word');
  if (payload.batch !== undefined) plainWords(payload.batch, 'the batch of an approval', store);
  const notBefore = payload.not_before ?? 0;
  if (!Number.isSafeInteger(notBefore) || notBefore < 0) fail('USAGE', 'the "not before" time of an approval is a time in milliseconds');
  const ids = [...new Set(payload.releases.map((raw) => idFromBytes(raw, 'record')))];
  const steps = [];
  for (const id of ids) {
    const r = releaseForPublic(store, id);
    if (!r) fail('UNKNOWN', `there is no release for publishing ${id}`);
    if (r.withdrawn) fail('STALE', `the release ${id} was withdrawn; it cannot be approved`);
    if (publicVersionState(store, r.content, r.path, now).state === 'withdrawn') fail('STALE', `the release ${id} is of a version (this content at "${r.path}") that was withdrawn under another release; a withdrawn version is not published again. Release a new version of the item`);
    if (payload.batch !== undefined && r.batch !== payload.batch) fail('NOT_ALLOWED', `the release ${id} does not belong to the batch "${payload.batch}"; an approval of a batch covers the releases of that batch only`);
    const releaser = register.personOf(r.by);
    if (who.person === releaser) fail('NOT_ALLOWED', 'the person who released an item cannot approve its publishing: the two steps are done by two different people');
    if (!r.approved) {
      if (!who.rights.includes(PUBLISH_RIGHT)) fail('NOT_ALLOWED', `approving a release for publishing needs the right "${PUBLISH_RIGHT}"; ${who.person} does not hold it`);
      steps.push({ id, step: 'approve', r });
    } else if (needsThird(store, r.kind) && !r.third) {
      if (who.person === register.personOf(r.approved.by)) fail('NOT_ALLOWED', 'the third approval is given by a third person: not the one who released, and not the one who approved');
      if (!who.rights.includes(THIRD_RIGHT)) fail('NOT_ALLOWED', `the third approval of a "${r.kind}" item needs the right "${THIRD_RIGHT}"; ${who.person} does not hold it`);
      steps.push({ id, step: 'third', r });
    } else fail('STALE', `the release ${id} has every approval it needs already`);
  }
  const alerts = [{ kind: 'publish-approve', to: ['owner', 'auditor'], by: who.person, releases: ids, notBefore }];
  writerOf(store).transaction(() => {
    for (const s of steps) {
      writerOf(store).append(PUBLISH_LOG, s.id, encodeEvent({ kind: s.step, time: now, who: who.id, data: { not_before: notBefore, batch: payload.batch || null, request: Buffer.from(request.body), sig: Buffer.from(request.sigs[0][1]) } }));
    }
    logAct(store, 'publish-approve', now, [who.id], { releases: ids.slice(0, 50), count: ids.length, batch: payload.batch, notbefore: notBefore, on: rulesOf(store)['publish.on'] }, alerts);
  });
  return { approved: steps.map((s) => ({ release: s.id, step: s.step, state: publicStateOf(store, releaseForPublic(store, s.id), now) })), alerts };
}

// The withdrawn mark. request: makeRequest(signer, 'publish-withdraw', store.id, { release, why }).
// By the one who released, one who approved, the owner or an admin. It stops any further
// sending; what was sent before cannot be called back.
export function withdrawPublishing(store, request, now) {
  const { payload, who, register } = onePerson(store, request, 'publish-withdraw', now);
  if (!(payload.release instanceof Uint8Array) || !isId(idFromBytes(payload.release, 'record'))) fail('USAGE', 'a withdrawal names its release');
  const id = idFromBytes(payload.release, 'record');
  const r = releaseForPublic(store, id);
  if (!r) fail('UNKNOWN', `there is no release for publishing ${id}`);
  const involved = [r.by, r.approved && r.approved.by, r.third && r.third.by].filter(Boolean).map((k) => register.personOf(k));
  if (!involved.includes(who.person) && !who.roles.includes('owner') && !who.roles.includes('admin')) fail('NOT_ALLOWED', 'a release is withdrawn by a person who released or approved it, by the owner, or by an admin');
  const why = typedReason(store, payload.why, 'a withdrawal');
  if (r.withdrawn) return { release: id, state: 'withdrawn', already: true, alerts: [] };
  const alerts = [{ kind: 'publish-withdraw', to: ['owner', 'auditor'], by: who.person, release: id }];
  writerOf(store).transaction(() => {
    writerOf(store).append(PUBLISH_LOG, id, encodeEvent({ kind: 'withdraw', time: now, who: who.id, data: { why, request: Buffer.from(request.body), sig: Buffer.from(request.sigs[0][1]) } }));
    logAct(store, 'publish-withdraw', now, [who.id], { release: id, content: r.content }, alerts);
  });
  return { release: id, state: 'withdrawn', alerts };
}
