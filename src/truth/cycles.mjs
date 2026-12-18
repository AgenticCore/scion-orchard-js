// The regular reviews. This file only reads: the door writes the records (door/cycles.mjs).
//
// It serves two checks: the check of trusted-source status every 3
// months (the kind "trusted" below, and its pause in routeOf, door/door.mjs) and
// the owner's re-approval of the list of admins (the kind "admins" below).
//
// A REVIEW is an approval record of the kind "review" (truth/approvals.mjs) on the board of
// the person who decides it. Nothing is written when a review comes due: it is worked out
// from the time handed in and the last decision on that place (nothing is
// written by a timer). Its id is r_ + the hash of (store, place, its number): the first
// review of a place is number 0, the next one number 1, and so on; so the same review has
// the same id on every reading, and a decision names it.
//
// The places and who reviews them (the cycle is a setting of the rule book):
//   readers:<person>   who can read the work of one builder; reviewed by their manager every
//                      "reviews.months" (6) months and at every move. The top of the tree is
//                      reviewed by the owner, or by the person the owner named
//                      ("reviews.named": readers=…)
//   admins:<key>       one admin key (not the owner's); by the owner every
//                      "reviews.powerful_months" (3). While the owner is the only admin there is none
//   auditor:<key>      one auditor key; by the owner every 3 months; where the owner is the
//                      auditor, by the second named person ("auditor.second")
//   trusted:<person>   one trusted source of the rule book; by the owner (or the named person) every 3 months
//   public:store       what is public now; by the owner (or the named person) every 6 months
//   holds:<hold>       one open hold; by the owner (or the named person) every 3 months
//   actors:<key>       the registration of one AI actor; by the manager of
//                      the builder behind it (at the top of the tree: the owner) every 3 months
// Nobody reviews their own place: such a place goes to the owner, or to the
// named person; when nobody else is left, the place has no review (and health says so).
//
// Due, late, paused (worked out from now):
//   due      the last decision was "keep": its "kept until" date; was "remove": a cycle after
//            it; none yet: a cycle after the place began (the builder was added, the key got
//            its role, the source was named trusted, the hold was set). A move of a builder
//            after the last review makes the review of their readers due at once.
//   late     open "reviews.window_days" (14) days: shown in admin summary, in
//            health and on the board one step up (for the readers: the reviewer's own step
//            up); told to the owner and the auditor once (the record review-late).
//   paused   a review of a trusted source still open on "reviews.pause_day" (28): the no-vote right is paused, not removed, until someone answers "keep".
//            The same for the registration of an AI actor: paused, not removed.
//            Admins, the auditor, ordinary readers and public items are never paused.
//
// The records of the log "reviews2" (each the signed request itself):
//   review-answer    { review, answer: 'keep' | 'remove', until, reader, way, ref, why, event }
//   review-late      { review }
//   approval-decide  (door/approvals.mjs) { log: 'reviews2', approval: a review id, answer, why }
//                    a "yes" is a keep until one cycle from now
// review: a 33-byte review id; until: milliseconds or null; reader: a person word; way: one of
// READER_WAYS; ref: a team word, a person word, or a 33-byte record id; why: a content id.

import { encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idOf } from '../base/hash.mjs';
import { actorsOf } from './actors.mjs';
import { registerSubject } from './approvals.mjs';
import { emergenciesOf, holdsOf } from './holds.mjs';
import { keyIdOf } from './keys.mjs';
import { DAY_MS, ledgerMemory, safeId } from './ledger.mjs';
import { builders, hrEvents, isPerson, managerOf, ownerPersonOf, stepUp } from './people.mjs';
import { publicNow } from './publish.mjs';
import { decodeKeyEvent, registerOf } from './registry.mjs';
import { decodeRules, rulesOf } from './rulebook.mjs';

export const REVIEWS_LOG = 'reviews2';
export const REVIEW_KINDS = Object.freeze(['readers', 'admins', 'auditor', 'trusted', 'public', 'holds', 'actors']);
// The ways a reader reads the work of a builder, as a "remove" names them.
export const READER_WAYS = Object.freeze(['team', 'item', 'share', 'right', 'hr']);
const TITLES = Object.freeze({ readers: 'who can read the work of a builder', admins: 'an admin', auditor: 'the auditor', trusted: 'a trusted source', public: 'what is public', holds: 'an open hold', actors: 'the registration of an AI actor' });

export function addMonths(time, months) {
  const d = new Date(time);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.getTime();
}

// The id of review number n of a place.
export const reviewIdOf = (store, place, n) => idOf('record', encode(['orchard-review', store.id, place, n]));

// ── The fold ─────────────────────────────────────────────────────────────────

const fresh = () => ({ decisions: new Map(), late: new Map(), removals: [] });

function apply(s, e) {
  const p = e.payload;
  if (e.kind === 'approval-decide') {
    const id = safeId(p.approval, 'record');
    if (!id || s.decisions.has(id)) return;
    s.decisions.set(id, { id, answer: p.answer === 'yes' ? 'yes' : 'no', until: null, at: e.time, key: e.who, why: safeId(p.why, 'content'), record: e.id });
  } else if (e.kind === 'review-answer') {
    const id = safeId(p.review, 'record');
    if (!id || s.decisions.has(id) || (p.answer !== 'keep' && p.answer !== 'remove')) return;
    const answer = p.answer === 'keep' ? 'yes' : 'no';
    s.decisions.set(id, { id, answer, until: answer === 'yes' && Number.isSafeInteger(p.until) ? p.until : null, at: e.time, key: e.who, why: safeId(p.why, 'content'), record: e.id });
    if (answer === 'no' && isPerson(p.reader) && READER_WAYS.includes(p.way)) {
      const ref = typeof p.ref === 'string' ? p.ref : safeId(p.ref, 'record');
      if (ref) s.removals.push({ review: id, reader: p.reader, way: p.way, ref, at: e.time, record: e.id });
    }
  } else if (e.kind === 'review-late') {
    const id = safeId(p.review, 'record');
    if (id && !s.late.has(id)) s.late.set(id, { at: e.time, key: e.who });
  }
}

const stateOf = ledgerMemory(REVIEWS_LOG, fresh, apply);

// ── The places ───────────────────────────────────────────────────────────────

// "kind=person" of the rule book -> Map kind -> person.
function namedOf(rules) {
  const out = new Map();
  for (const x of rules['reviews.named'] || []) {
    const [kind, person] = String(x).split('=');
    if (kind && isPerson(person)) out.set(kind, person);
  }
  return out;
}

// When each key got a role (the key event that gave it): Map key id -> time.
function roleSince(store, role) {
  const since = new Map();
  for (let after = 0; ; ) {
    const rows = store.records.range('keys', after, 500);
    if (!rows.length) break;
    for (const row of rows) {
      after = row.seq;
      let ev;
      try {
        ev = decodeKeyEvent(row.body);
      } catch {
        continue; // verify says so
      }
      let id = null;
      if (ev.kind === 'add' && ev.body.key instanceof Uint8Array) id = keyIdOf(ev.body.key);
      else if (ev.kind === 'set') id = safeId(ev.body.id, 'key');
      if (!id) continue;
      const roles = Array.isArray(ev.body.roles) ? ev.body.roles : [];
      if (roles.includes(role)) {
        if (!since.has(id)) since.set(id, ev.time);
      } else since.delete(id);
    }
  }
  return since;
}

// When each person was named a trusted source in the rule book: Map person -> time.
function trustedSince(store) {
  const since = new Map();
  for (const row of store.records.range('rulebook', 0, 100000)) {
    let v;
    try {
      v = decodeRules(row.body);
    } catch {
      continue; // verify says so
    }
    if (!Array.isArray(v.rules.trusted)) continue;
    for (const p of v.rules.trusted) if (!since.has(p)) since.set(p, v.time);
    for (const p of [...since.keys()]) if (!v.rules.trusted.includes(p)) since.delete(p);
  }
  return since;
}

// Every place that is reviewed now: [{ place, kind, person, key, hold, reviewer, months, since }].
// person: whose place it is (nobody reviews their own place), or null.
export function placesOf(store, now) {
  const rules = rulesOf(store);
  const register = registerOf(store);
  const owner = ownerPersonOf(store);
  const named = namedOf(rules);
  const months = rules['reviews.months'] ?? 6;
  const powerful = rules['reviews.powerful_months'] ?? 3;
  const out = [];
  // Who reviews, with "nobody reviews their own place": the first of the list that is not the
  // person of the place.
  const pick = (person, ...list) => list.find((r) => typeof r === 'string' && r && r !== person) || null;
  const add = (x) => {
    if (x.reviewer) out.push(x);
  };

  // (A key of a person with no builder record has no place in the tree: no review of its
  // readers. The latest move of each builder makes their review due at once.)
  const moves = new Map();
  for (const e of hrEvents(store)) if (e.what === 'moved' && Number.isSafeInteger(e.at)) moves.set(e.person, Math.max(moves.get(e.person) ?? 0, e.at));
  for (const b of builders(store)) {
    if (b.off || !Number.isSafeInteger(b.since)) continue;
    const manager = managerOf(store, b.person);
    add({ place: `readers:${b.person}`, kind: 'readers', person: b.person, key: null, hold: null, reviewer: pick(b.person, manager, named.get('readers'), owner), months, since: b.since, moved: moves.get(b.person) ?? null });
  }
  const admins = roleSince(store, 'admin');
  const auditors = roleSince(store, 'auditor');
  for (const k of register.list()) {
    if (k.revoked || k.kind !== 'person' || k.id === register.owner) continue;
    if (k.roles.includes('admin') && k.person !== owner) add({ place: `admins:${k.id}`, kind: 'admins', person: k.person, key: k.id, hold: null, reviewer: pick(k.person, owner), months: powerful, since: admins.get(k.id) ?? 0 });
    if (k.roles.includes('auditor')) {
      const reviewer = k.person === owner ? pick(k.person, rules['auditor.second']) : pick(k.person, owner);
      add({ place: `auditor:${k.id}`, kind: 'auditor', person: k.person, key: k.id, hold: null, reviewer, months: powerful, since: auditors.get(k.id) ?? 0 });
    }
  }
  // The owner key itself holding the auditor role: reviewed by the second person.
  const ownerKey = register.get(register.owner);
  if (ownerKey && !ownerKey.revoked && ownerKey.roles.includes('auditor')) {
    add({ place: `auditor:${ownerKey.id}`, kind: 'auditor', person: ownerKey.person, key: ownerKey.id, hold: null, reviewer: pick(ownerKey.person, rules['auditor.second']), months: powerful, since: auditors.get(ownerKey.id) ?? 0 });
  }
  const trusted = trustedSince(store);
  for (const person of rules.trusted || []) {
    add({ place: `trusted:${person}`, kind: 'trusted', person, key: null, hold: null, reviewer: pick(person, named.get('trusted'), owner), months: powerful, since: trusted.get(person) ?? 0 });
  }
  const pub = publicNow(store, now);
  if (pub.length) {
    const since = Math.min(...pub.map((r) => (r.approved && Number.isSafeInteger(r.approved.time) ? r.approved.time : r.time)));
    add({ place: 'public:store', kind: 'public', person: null, key: null, hold: null, reviewer: pick(null, named.get('public'), owner), months, since });
  }
  for (const h of holdsOf(store)) {
    if (h.state !== 'standing') continue;
    add({ place: `holds:${h.id}`, kind: 'holds', person: null, key: null, hold: h.id, reviewer: pick(null, named.get('holds'), owner), months: powerful, since: h.at });
  }
  // The registration of each AI actor that is switched on: by the manager of
  // the builder behind it; nobody reviews the registration of their own actor.
  for (const a of actorsOf(store)) {
    if (a.off || a.revoked || !a.person) continue;
    add({ place: `actors:${a.id}`, kind: 'actors', person: a.person, key: a.id, hold: null, reviewer: pick(a.person, managerOf(store, a.person), owner), months: powerful, since: a.since });
  }
  return out;
}

// The last decision on a place and the number of its next review.
function chainOf(store, place) {
  const s = stateOf(store);
  let last = null;
  let n = 0;
  for (;;) {
    const d = s.decisions.get(reviewIdOf(store, place, n));
    if (!d) break;
    last = { ...d, n };
    n += 1;
    if (n > 100000) break;
  }
  return { n, last };
}

// The review of a place as an approval, worked out at now: { open: a | null, last, due }.
function reviewOfPlace(store, x, now, rules) {
  const { n, last } = chainOf(store, x.place);
  let due;
  if (last) due = last.answer === 'yes' && Number.isSafeInteger(last.until) ? last.until : addMonths(last.at, x.months);
  else due = addMonths(x.since, x.months);
  if (x.kind === 'readers' && Number.isSafeInteger(x.moved) && x.moved > (last ? last.at : x.since)) due = Math.min(due, x.moved);
  if (!Number.isSafeInteger(now) || now < due) return { open: null, last, due };
  const window = rules['reviews.window_days'] ?? 14;
  const pauseDay = Math.max(rules['reviews.pause_day'] ?? 28, window);
  const id = reviewIdOf(store, x.place, n);
  const late = now >= due + window * DAY_MS;
  const deciders = new Set([x.reviewer]);
  // A late review is also on the board one step up (for the owner: nobody).
  if (late && x.kind === 'readers' && x.reviewer !== ownerPersonOf(store)) {
    const up = stepUp(store, x.reviewer);
    if (up) deciders.add(up);
  }
  if (x.person) deciders.delete(x.person);
  const s = stateOf(store);
  return {
    last,
    due,
    open: {
      id,
      kind: 'review',
      log: REVIEWS_LOG,
      subject: { id: x.place, version: null },
      title: `review: ${TITLES[x.kind]}`,
      about: x.person,
      asked: due,
      by: null,
      deciders: [...deciders].filter(Boolean).sort(),
      right: null,
      state: 'open',
      decided: null,
      due: due + window * DAY_MS,
      n,
      place: x.place,
      reviewKind: x.kind,
      reviewer: x.reviewer,
      key: x.key,
      hold: x.hold,
      months: x.months,
      late,
      paused: (x.kind === 'trusted' || x.kind === 'actors') && now >= due + pauseDay * DAY_MS,
      lateTold: s.late.has(id),
    },
  };
}

// Every review that is open now, oldest first.
export function openReviews(store, now) {
  const rules = rulesOf(store);
  const out = [];
  for (const x of placesOf(store, now)) {
    const r = reviewOfPlace(store, x, now, rules);
    if (r.open) out.push(r.open);
  }
  return out.sort((a, b) => a.asked - b.asked || (a.id < b.id ? -1 : 1));
}

// Every place with its state now: [{ place, kind, person, reviewer, due, open, last }].
export function reviewPlaces(store, now) {
  const rules = rulesOf(store);
  const register = registerOf(store);
  return placesOf(store, now).map((x) => {
    const r = reviewOfPlace(store, x, now, rules);
    return { place: x.place, kind: x.kind, person: x.person, key: x.key, hold: x.hold, reviewer: x.reviewer, due: r.due, open: r.open, last: r.last ? { review: r.last.id, answer: r.last.answer, until: r.last.until, at: r.last.at, by: register.personOf(r.last.key) } : null };
  });
}

function decidedView(store, d) {
  const register = registerOf(store);
  return { by: register.personOf(d.key), key: d.key, at: d.at, answer: d.answer, why: d.why };
}

// One review by its id, open or decided, or null.
export function reviewOf(store, id, now) {
  if (typeof id !== 'string') return null;
  const s = stateOf(store);
  const d = s.decisions.get(id);
  const rules = rulesOf(store);
  for (const x of placesOf(store, now)) {
    const r = reviewOfPlace(store, x, now, rules);
    if (r.open && r.open.id === id) return r.open;
    if (d) {
      for (let n = 0; n < 100000; n++) {
        const rid = reviewIdOf(store, x.place, n);
        if (rid === id) return { id, kind: 'review', log: REVIEWS_LOG, subject: { id: x.place, version: null }, title: `review: ${TITLES[x.kind]}`, about: x.person, asked: d.at, by: null, deciders: [], right: null, state: d.answer, decided: decidedView(store, d), due: null, n, place: x.place, reviewKind: x.kind, reviewer: x.reviewer, key: x.key, hold: x.hold, until: d.until };
        if (!s.decisions.has(rid)) break;
      }
    }
  }
  // A decided review of a place that is no longer reviewed (an admin who is no admin any more).
  if (d) return { id, kind: 'review', log: REVIEWS_LOG, subject: { id: null, version: null }, title: 'review', about: null, asked: d.at, by: null, deciders: [], right: null, state: d.answer, decided: decidedView(store, d), due: null, until: d.until };
  return null;
}

// decide: approval-decide on a review. A "yes" keeps the place until one cycle from now. A
// "remove" that narrows something needs what it narrows: that is the act review-answer
// (orchard readers review), except for the kinds whose "remove" needs nothing more.
registerSubject('review', {
  log: REVIEWS_LOG,
  open: (store, now) => (Number.isSafeInteger(now) ? openReviews(store, now) : []),
  get: (store, id, now) => reviewOf(store, id, now),
  decide(ctx, a, answer) {
    if (answer === 'no' && !['trusted', 'public', 'actors'].includes(a.reviewKind)) {
      if (a.reviewKind === 'holds') fail('USAGE', 'a hold is not ended by its review: keep it, or ask for its end (orchard hold end, two people)');
      fail('USAGE', `a "remove" says what it takes away: orchard readers review ${a.id} --remove …`);
    }
    return { about: { review: a.id, kind: a.reviewKind, answer } };
  },
});

// ── What the other areas ask ─────────────────────────────────────────────────

// A trusted source and its review now: { paused, removed, reviewer,
// review } or null when the person is no trusted source of the rule book.
export function trustOf(store, person, now) {
  const rules = rulesOf(store);
  if (!(rules.trusted || []).includes(person)) return null;
  const x = placesOf(store, now).find((p) => p.kind === 'trusted' && p.person === person);
  if (!x) return { paused: false, removed: false, reviewer: null, review: null };
  const r = reviewOfPlace(store, x, now, rules);
  return { paused: Boolean(r.open && r.open.paused), removed: Boolean(r.last && r.last.answer === 'no'), reviewer: x.reviewer, review: r.open ? r.open.id : null };
}

// The registration of an AI actor and its review now: { paused, removed,
// reviewer, review }. paused: the review is still open on day "reviews.pause_day": the actor
// stops until someone keeps it, and its builder is shown whom to ask. removed: the last
// review answered "remove". An actor nobody else can review has no review.
export function actorReviewOf(store, key, now) {
  const x = placesOf(store, now).find((p) => p.kind === 'actors' && p.key === key);
  if (!x) return { paused: false, removed: false, reviewer: null, review: null, pausedAt: null };
  const rules = rulesOf(store);
  const r = reviewOfPlace(store, x, now, rules);
  const paused = Boolean(r.open && r.open.paused);
  const pauseDay = Math.max(rules['reviews.pause_day'] ?? 28, rules['reviews.window_days'] ?? 14);
  return { paused, removed: Boolean(r.last && r.last.answer === 'no'), reviewer: x.reviewer, review: r.open ? r.open.id : null, pausedAt: paused ? r.due + pauseDay * DAY_MS : null };
}

// The removals by a review that stand for this reader (the read rule "review-removed").
export function removalsFor(store, reader) {
  return stateOf(store).removals.filter((r) => r.reader === reader).map((r) => ({ ...r }));
}

export function removalsOf(store) {
  return stateOf(store).removals.map((r) => ({ ...r }));
}

// What is late now, for health and the admin summary:
// { reviews: [{ id, kind, place, reviewer, asked, due, told }], emergencies: [{ id, key, by, asked, due, told }] }.
export function lateNow(store, now) {
  const reviews = openReviews(store, now)
    .filter((a) => a.late)
    .map((a) => ({ id: a.id, kind: a.reviewKind, place: a.place, reviewer: a.reviewer, asked: a.asked, due: a.due, told: a.lateTold }));
  const emergencies = emergenciesOf(store, now)
    .filter((u) => u.late)
    .map((u) => ({ id: u.id, key: u.key, by: u.user, asked: u.asked, due: u.due, told: Boolean(u.lateTold) }));
  return { reviews, emergencies };
}

