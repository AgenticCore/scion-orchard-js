// The regular reviews and the list of who can read what. The state is worked out in truth/cycles.mjs (log "reviews2") and truth/readers.mjs.
//
// It holds the check of trusted-source status every 3 months and the owner's re-approval
// of the list of admins.
//
// Acts (log "reviews2"):
//   review-answer  { review, answer: 'keep' | 'remove', until, reader, way, ref, why, event }
//                  keep: a "yes" with a signed "kept until" date (at most one cycle ahead;
//                  default one cycle). remove: a "no" with a reason that narrows at once:
//                    readers   the reader named, by the way named (team, item, share, right,
//                              hr), reads that no more: the read rule "review-removed" (order
//                              14) denies it from this record on. The record of the team, the
//                              item, the share or the right itself is not changed (another
//                              area's log); its own act ends it later
//                    admins, auditor   the owner key takes that role from the key, in the
//                              same step: the key event "set" (way "review", truth/registry.mjs).
//                              Where the owner is the auditor, the second named person decides,
//                              and a "remove" is then written without a key event
//                    trusted   the source lands without votes no more (routeOf, door/door.mjs)
//                    public    written; the release itself is withdrawn with orchard publish withdraw
//                    holds     refused: a hold ends only by two people (orchard hold end)
//                  The same review decided with approval-decide: a "yes" is a keep of one
//                  cycle; a "no" only where it needs nothing more (trusted, public).
//   review-late    { review }   the mark that a late review was told to the owner and the
//                  auditor (an alert, once; written by the first command that sees it and may write)
// Asks:
//   readers.list    { kind, id } | { person }   who can read an item, a folder or a file, with
//                   one reason each; or who reads the work of one builder, and how
//   readers.review  { all? }    the reviews open for you (all of them for the owner, an admin,
//                   the auditor), with the readers of each place
//   readers.notice  {}          the plain notice for staff, for the one who asks
//
// The points that say who may do something or what is refused, each with the
// code that holds it:
//   - a review is an approval record of the kind "review" on the reviewer's board; keep is
//      a yes with a signed "kept until"; remove is a no with a reason and narrows at once:
//      registerSubject('review') (truth/cycles.mjs), review-answer (keepOf, removeOf), the
//      read rule "review-removed", trustOf in routeOf (door/door.mjs), the key event "review"
//   - who reviews what, how often:  placesOf (truth/cycles.mjs; the settings reviews.months,
//      reviews.powerful_months); the AI actor registrations follow
//   - the owner may name another person for any kind but the admins and the auditor; nobody
//      reviews their own place; with the owner as the only admin there is no review of the
//      admins:  the setting reviews.named (its check refuses admins and auditor), pick in
//      placesOf, the place person left out of the deciders, whyNotDecide in review-answer
//   - open 14 days, then late: in admin summary, in health, one step up, an alert to the
//      owner and the auditor:  reviewOfPlace (late, deciders + stepUp), lateNow (read by
//      upkeep/health.mjs and the row "admin summary"), review-late (the alert, once)
//   - a trusted source still open on day 28 is paused, not removed, until a keep; the builder
//      is shown whom to ask; admins, the auditor, ordinary readers and public items are never
//      paused:  reviewOfPlace (paused, trusted only), trustOf, routeOf (door/door.mjs)

import { fail } from '../base/errors.mjs';
import { whyNotDecide } from '../truth/approvals.mjs';
import { READER_WAYS, addMonths, openReviews, removalsFor, reviewOf } from '../truth/cycles.mjs';
import { idOut, wordIn } from '../truth/ledger.mjs';
import { isAbove, isPerson, ownerPersonOf } from '../truth/people.mjs';
import { noticeOf, readersOf, workReaders } from '../truth/readers.mjs';
import { cleanBody } from '../truth/registry.mjs';
import { covers, pathIn, rightsOf } from '../truth/rights.mjs';
import { opensPoint, shareView } from '../truth/shares.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { keyEvent, takeRoutePass } from './door.mjs';

// The key event of a review that says "remove" is written only by the act of this file, in
// one step with its record (door/door.mjs, takeRoutePass): sent by itself it is refused.
const ROUTE_PASS = takeRoutePass('cycles');
import { eventFrom } from './emergency.mjs';
import { addRule, howRead } from './reading.mjs';

const TO_TOP = Object.freeze(['owner', 'auditor']);

// The key event of a "remove" of the review of an admin or the auditor: the key keeps its
// rights and its other roles; the role of the place goes (way "review", truth/registry.mjs).
export function reviewRemoveBody(register, keyId, role) {
  const k = register.get(keyId);
  if (!k || k.revoked) fail('STALE', `the key ${keyId} was revoked since; there is nothing to remove`);
  if (!k.roles.includes(role)) fail('STALE', `the key ${keyId} holds the ${role} role no more`);
  return cleanBody('set', { id: keyId, roles: k.roles.filter((r) => r !== 'owner' && r !== role), rights: [...k.rights], route: 'review' });
}

function reasonOf(ctx, bytes, what) {
  if (!(bytes instanceof Uint8Array)) fail('NEEDS_REASON', `${what} is needed`);
  const id = ctx.contentId(bytes, what);
  if ([...(ctx.textOf(id) || '').trim()].length < 3) fail('NEEDS_REASON', `${what} is needed, in at least 3 characters`);
  return id;
}

const none = (v) => v === undefined || v === null;

// ── review-answer ──────────────────────────────────────────────

function keepOf(ctx, a) {
  const p = ctx.payload;
  for (const f of ['reader', 'way', 'ref', 'event']) if (!none(p[f])) fail('USAGE', `a keep names no "${f}"`);
  const most = addMonths(ctx.now, a.months || 6);
  let until = most;
  if (!none(p.until)) {
    if (!Number.isSafeInteger(p.until) || p.until <= ctx.now) fail('USAGE', 'the "kept until" date is a date after today');
    if (p.until > most) fail('USAGE', `a keep reaches at most one cycle ahead (${a.months} months), to ${new Date(most).toISOString().slice(0, 10)}`);
    until = p.until;
  }
  const why = none(p.why) ? null : ctx.contentId(p.why, 'the reason of the keep');
  return {
    result: { review: a.id, kind: a.reviewKind, answer: 'keep', until, why },
    about: { review: a.id, kind: a.reviewKind, answer: 'keep', until, person: a.about || null },
    logged: true,
  };
}

function readerRemove(ctx, a) {
  const p = ctx.payload;
  if (!isPerson(p.reader)) fail('USAGE', 'a "remove" names the reader by their person word');
  if (!READER_WAYS.includes(p.way)) fail('USAGE', `a "remove" names the way the reader reads: ${READER_WAYS.join(', ')}`);
  let ref;
  if (p.way === 'team') ref = wordIn(p.ref, 'the team');
  else if (p.way === 'hr') {
    if (p.ref !== a.about) fail('USAGE', `for the way hr, the ref is the person word of the builder whose place is reviewed (${a.about})`);
    ref = a.about;
  }
  else ref = idOut(p.ref, 'record', `the ${p.way}`);
  const known = workReaders(ctx.store, a.about, ctx.now).some((r) => r.reader === p.reader && r.way === p.way && r.ref === ref);
  if (!known) fail('USAGE', `"${p.reader}" does not read the work of ${a.about} that way now (orchard readers list --person ${a.about})`);
  return { reader: p.reader, way: p.way, ref };
}

function removeOf(ctx, a) {
  const p = ctx.payload;
  if (!none(p.until)) fail('USAGE', 'a "remove" has no "kept until" date');
  const why = reasonOf(ctx, p.why, 'the reason of the remove');
  const base = { review: a.id, kind: a.reviewKind, answer: 'remove', why };
  const alerts = [{ kind: 'review-remove', to: [...TO_TOP], review: a.id, place: a.reviewKind }];
  if (a.reviewKind === 'holds') fail('USAGE', 'a hold is not ended by its review: keep it, or ask for its end (orchard hold end, two people)');
  if (a.reviewKind === 'readers') {
    if (!none(p.event)) fail('USAGE', 'the remove of a reader writes no key event');
    const r = readerRemove(ctx, a);
    return { result: { ...base, ...r }, about: { review: a.id, kind: 'readers', answer: 'remove', person: a.about, reader: r.reader, way: r.way }, alerts };
  }
  for (const f of ['reader', 'way', 'ref']) if (!none(p[f])) fail('USAGE', `this remove names no "${f}"`);
  if (a.reviewKind === 'admins' || a.reviewKind === 'auditor') {
    const role = a.reviewKind === 'admins' ? 'admin' : 'auditor';
    const about = { review: a.id, kind: a.reviewKind, answer: 'remove', key: a.key, person: a.about };
    // Where the owner is the auditor, the second named person reviews; that person holds no
    // power to take a role, so the "no" is written and the owner is told (see the reply).
    if (ctx.who.id !== ctx.register.owner) {
      if (!none(p.event)) fail('NOT_ALLOWED', 'a role is taken by a review only with the owner key');
      return { result: { ...base, key: a.key, taken: false }, about: { ...about, taken: false }, alerts };
    }
    const ev = eventFrom(ctx, 'set', reviewRemoveBody(ctx.register, a.key, role));
    return { result: { ...base, key: a.key, taken: true }, about: { ...about, taken: true }, alerts, commit: (write) => keyEvent(ctx.store, ev, ctx.now, write, ROUTE_PASS) };
  }
  if (!none(p.event)) fail('USAGE', 'this remove writes no key event');
  return { result: { ...base, person: a.about || null }, about: { review: a.id, kind: a.reviewKind, answer: 'remove', person: a.about || null }, alerts };
}

defineAct('review-answer', {
  log: 'reviews2',
  fields: ['review', 'answer', 'until', 'reader', 'way', 'ref', 'why', 'event'],
  by: 'person',
  run(ctx) {
    const id = idOut(ctx.payload.review, 'record', 'the review');
    const a = reviewOf(ctx.store, id, ctx.now);
    if (!a) fail('UNKNOWN', `there is no review ${id} in this store`);
    const no = whyNotDecide(ctx.store, a, ctx.who);
    if (no) fail(a.state === 'open' ? 'NOT_ALLOWED' : 'STALE', no);
    if (a.about && a.about === ctx.who.person) fail('NOT_ALLOWED', 'nobody reviews their own place');
    if (ctx.builder && ctx.builder.off) fail('NOT_ALLOWED', 'this builder is switched off');
    if (ctx.payload.answer === 'keep') return keepOf(ctx, a);
    if (ctx.payload.answer === 'remove') return removeOf(ctx, a);
    fail('USAGE', 'the answer of a review is "keep" or "remove"');
  },
});

// ── review-late ────────────────────────────────────────────────

defineAct('review-late', {
  log: 'reviews2',
  fields: ['review'],
  by: 'person',
  admin: 'review-late',
  run(ctx) {
    const id = idOut(ctx.payload.review, 'record', 'the review');
    const a = reviewOf(ctx.store, id, ctx.now);
    if (!a || a.state !== 'open') fail('UNKNOWN', `there is no open review ${id}`);
    if (!a.late) fail('USAGE', 'this review is not late');
    if (a.lateTold) fail('STALE', 'that this review is late was told already');
    return {
      result: { review: id, kind: a.reviewKind, due: a.due },
      about: { review: id, kind: a.reviewKind, person: a.about || null },
      alerts: [{ kind: 'review-late', to: [...TO_TOP], review: id }],
    };
  },
});

// ── The read rule "review-removed" (order 14: before every rule that opens) ──

function pathsOfPoint(point) {
  const out = [];
  if ((point.kind === 'folder' || point.kind === 'file') && typeof point.id === 'string') out.push(point.id);
  if (typeof point.folder === 'string') out.push(point.folder);
  return out;
}

function removes(ctx, r, point) {
  switch (r.way) {
    case 'team':
      return point.team === r.ref;
    case 'item':
      return point.kind === 'item' && String(point.id) === r.ref;
    case 'hr':
      return (point.kind === 'hr' || point.kind === 'card') && point.owner === r.ref;
    case 'share': {
      const v = shareView(ctx.store, r.ref, ctx.now);
      return Boolean(v && v.points.some((p) => opensPoint(p, point)));
    }
    case 'right': {
      const right = rightsOf(ctx.store).find((x) => x.id === r.ref);
      if (!right) return false;
      return pathsOfPoint(point).some((path) => covers(right.folder, path));
    }
    default:
      return false;
  }
}

addRule(
  'review-removed',
  (ctx, point) => {
    // A machine reads for the person who answers for it (its person word): that person is
    // judged, so a way of reading that a review removed is closed to their machine too. (A
    // cache, a seed or the server has a person word of its own; no review names it.)
    const list = removalsFor(ctx.store, ctx.person);
    for (const r of list) if (removes(ctx, r, point)) return { deny: `a review removed this way of reading it (${r.way}, ${r.review})` };
    return null;
  },
  14,
);

// ── Asks ─────────────────────────────────────────────────────────────────────

const onTop = (ctx) => ctx.who.id === ctx.register.owner || (ctx.who.kind === 'person' && (ctx.who.roles.includes('admin') || ctx.who.roles.includes('auditor')));

function pointIn(args) {
  const kind = args.kind;
  if (kind === 'item') return { kind, id: idOut(args.id, 'record', 'the item') };
  if (kind === 'folder' || kind === 'file') return { kind, id: pathIn(args.id, `the ${kind}`) };
  fail('USAGE', 'the list of readers is for an item, a folder or a file, or for the work of one builder (person)');
}

defineAsk('readers.list', {
  by: 'person',
  run(ctx, args) {
    if (!none(args.person)) {
      if (!isPerson(args.person)) fail('USAGE', 'the builder is named by their person word');
      const person = args.person;
      if (person === ctx.person) ctx.read({ kind: 'access', id: person, owner: person });
      else if (onTop(ctx)) ctx.read({ kind: 'access', id: person });
      else if (isAbove(ctx.store, ctx.person, person)) ctx.read({ kind: 'access', id: person, owner: ctx.person });
      else fail('NOT_ALLOWED', 'you see who reads your own work, and the work of the builders below you; the owner, an admin and the auditor see anyone\'s');
      const removed = new Set();
      for (const r of workReaders(ctx.store, person, ctx.now)) for (const x of removalsFor(ctx.store, r.reader)) if (x.way === r.way && x.ref === r.ref) removed.add(`${r.reader}|${r.way}|${r.ref}`);
      return { person, readers: workReaders(ctx.store, person, ctx.now).map((r) => ({ ...r, removed: removed.has(`${r.reader}|${r.way}|${r.ref}`) })) };
    }
    const point = pointIn(args);
    // The asker reads the point (its title, for an item), or is the owner, an admin or the auditor.
    if (onTop(ctx)) ctx.read({ kind: 'access', id: 'readers' });
    else ctx.read(point.kind === 'item' ? { ...point, part: 'title' } : point);
    return { point, readers: readersOf(ctx.store, point, ctx.now, howRead) };
  },
});

defineAsk('readers.review', {
  by: 'person',
  run(ctx, args) {
    const all = args.all === true;
    if (all && !onTop(ctx)) fail('NOT_ALLOWED', 'every open review is listed for the owner, an admin and the auditor; you see the reviews you decide');
    if (all) ctx.read({ kind: 'access', id: 'reviews' });
    const list = openReviews(ctx.store, ctx.now).filter((a) => all || a.deciders.includes(ctx.person));
    const points = list.map((a) => ({ a, point: all ? { kind: 'access', id: `review-${a.id}` } : { kind: 'board', id: a.id, owner: ctx.person } }));
    const kept = new Set(ctx.filter(points.map((x) => x.point)));
    const owner = ownerPersonOf(ctx.store);
    return {
      reviews: points
        .filter((x) => kept.has(x.point))
        .map(({ a }) => ({
          id: a.id,
          kind: a.reviewKind,
          place: a.place,
          person: a.about,
          key: a.key,
          hold: a.hold,
          reviewer: a.reviewer,
          deciders: a.deciders,
          asked: a.asked,
          due: a.due,
          late: a.late,
          paused: a.paused,
          lateTold: a.lateTold,
          months: a.months,
          readers: a.reviewKind === 'readers' && a.about ? workReaders(ctx.store, a.about, ctx.now) : [],
          ownerKey: a.reviewKind === 'admins' || a.reviewKind === 'auditor' ? ctx.who.id === ctx.register.owner : false,
        })),
      owner,
    };
  },
});

defineAsk('readers.notice', {
  by: 'person',
  run(ctx) {
    ctx.read({ kind: 'access', id: ctx.person, owner: ctx.person });
    return noticeOf(ctx.store, ctx.person, ctx.now);
  },
});
