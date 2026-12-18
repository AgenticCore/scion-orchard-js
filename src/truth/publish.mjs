// The public release path: what is released for publishing, and its state.
//
// Notes and everything made from them never leave the company. The one exception:
// one exact version of one named item that two different people released for publishing,
// and only while the owner has the release path switched on in the rule book
// ("publish.on"; it is off until the owner turns it on). Such a version has the fourth
// class, "public". It leaves through the CI door, through the outbound check, and not
// before the time its approval names.
//
// Everything is one log of the store that holds the item, "publish", keyed by the id of
// the release (the hash of its signed request). The steps (door/publish.mjs writes them):
//   release   step 1: a person with the right over the item's tightest source, with a
//             typed reason. It names the item: the line, the path, the exact content, the
//             kind of item (a word), and, when it is part of a campaign, a batch (a word).
//   approve   step 2: another person, with the right to publish. It may carry a "not
//             before" time. One approval may cover several releases (a named batch): it
//             lists them, so nothing that comes later is covered by it.
//   third     a third person, for the kinds of item the rule book names ("publish.third_for").
//   withdraw  the mark that stops any further sending. A release that was sent cannot be
//             taken back; the mark is what the system can do.
// Every step is written down, also while the path is switched off: then nothing is sent,
// and the log still says who released and approved what.
//
// A release is "public" (may be sent) when it is approved by a second person (and by a
// third where the rules ask for one), is not withdrawn, its "not before" time has come,
// and the path is on. What is sent is one exact version (a content at a path), and it is
// judged over all the releases of that version: publicVersionState.

import { decodeEvent } from './proposals.mjs';
import { logMemory } from './log-cache.mjs';
import { rulesOf } from './rulebook.mjs';

export const PUBLISH_LOG = 'publish';
export const PUBLISH_RIGHT = 'publish';
export const THIRD_RIGHT = 'publish-third';

const known = logMemory(PUBLISH_LOG, () => new Map(), (all, row) => {
  const ev = decodeEvent(row.body);
  if (ev.kind === 'release' && !all.has(row.key)) {
    all.set(row.key, { release: row.key, ref: ev.data.ref, path: ev.data.path, content: ev.data.content, kind: ev.data.kind, batch: ev.data.batch || null, cls: ev.data.cls, why: ev.data.why, by: ev.who, time: ev.time, approved: null, third: null, withdrawn: null });
    return;
  }
  const r = all.get(row.key);
  if (!r) return;
  if (ev.kind === 'approve' && !r.approved) r.approved = { by: ev.who, time: ev.time, notBefore: ev.data.not_before || 0 };
  else if (ev.kind === 'third' && !r.third) r.third = { by: ev.who, time: ev.time };
  else if (ev.kind === 'withdraw' && !r.withdrawn) r.withdrawn = { by: ev.who, time: ev.time, why: ev.data.why };
});

const copy = (r) => ({ ...r, approved: r.approved && { ...r.approved }, third: r.third && { ...r.third }, withdrawn: r.withdrawn && { ...r.withdrawn } });

// One release by its id, or null. (A copy: what is remembered stays as the log says.)
export function releaseForPublic(store, id) {
  const r = known(store).get(id);
  return r ? copy(r) : null;
}

// Every release of the store, oldest first.
export function publicReleases(store) {
  return [...known(store).values()].map(copy);
}

// Does this kind of item need a third approver?
export function needsThird(store, kind) {
  return rulesOf(store)['publish.third_for'].includes(kind);
}

// The state of a release at a time:
//   'released'   step 1 only            'waits-third'  approved, the third approver is missing
//   'not-yet'    approved, before its "not before" time
//   'public'     may be sent (when the path is on)
//   'withdrawn'
export function publicStateOf(store, r, now) {
  if (r.withdrawn) return 'withdrawn';
  if (!r.approved) return 'released';
  if (needsThird(store, r.kind) && !r.third) return 'waits-third';
  if (r.approved.notBefore > now) return 'not-yet';
  return 'public';
}

// The state of one exact version (a content at a path), judged over all its releases: the same bytes at the same path can be released more than once.
//   null          no release of this version
//   'withdrawn'   any release of it is withdrawn: that exact version is not sent again, for good
//   'not-yet'     any approved release of it is before its "not before" time; notBefore is the
//                 latest of these times (no other approval sends it earlier)
//   'waits-third' any approved release of it still waits for its third approver
//   'public'      a release of it may be sent (when the path is on)
//   'released'    step 1 only, every release of it
// A release that has only step 1 does not hold back another, fully approved release: one
// person alone never blocks publishing.
// Returns { state, release (the release that decides it), notBefore } or null.
export function publicVersionState(store, content, path, now) {
  return versionStateOf(store, publicReleases(store).filter((r) => r.content === content && r.path === path), now);
}

function versionStateOf(store, mine, now) {
  if (!mine.length) return null;
  const states = mine.map((r) => [r, publicStateOf(store, r, now)]);
  const withdrawn = states.find(([, s]) => s === 'withdrawn');
  if (withdrawn) return { state: 'withdrawn', release: withdrawn[0], notBefore: 0 };
  const early = states.filter(([, s]) => s === 'not-yet').map(([r]) => r);
  if (early.length) {
    const last = early.reduce((a, b) => (b.approved.notBefore > a.approved.notBefore ? b : a));
    return { state: 'not-yet', release: last, notBefore: last.approved.notBefore };
  }
  for (const want of ['waits-third', 'public']) {
    const hit = states.find(([, s]) => s === want);
    if (hit) return { state: want, release: hit[0], notBefore: 0 };
  }
  return { state: 'released', release: mine[0], notBefore: 0 };
}

// The releases that may be sent now: the path is on, the release is public, and so is its
// version (no other release of the same content at the same path is withdrawn, before its
// "not before" time, or waiting for its third approver).
export function publicNow(store, now) {
  if (!rulesOf(store)['publish.on']) return [];
  const all = publicReleases(store);
  const byVersion = new Map();
  for (const r of all) {
    const key = `${r.content}\n${r.path}`;
    if (!byVersion.has(key)) byVersion.set(key, []);
    byVersion.get(key).push(r);
  }
  const state = new Map();
  for (const [key, mine] of byVersion) state.set(key, versionStateOf(store, mine, now).state);
  return all.filter((r) => publicStateOf(store, r, now) === 'public' && state.get(`${r.content}\n${r.path}`) === 'public');
}
