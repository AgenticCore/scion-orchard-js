// The door's side of the hold. The state is worked out in truth/holds.mjs.
//
// Acts (log "holds"; each is on the short list of the admin log and raises an alert to the
// owner and the auditor):
//   hold-set     { on, name, case, why, from?, to? }   the owner or any admin, alone, at once
//   hold-end     { hold, why }                         asks for the end: an approval record of
//                                                      the kind "hold-end"
//   hold-narrow  { hold, on, name, from, to, why }     asks to make a hold smaller: the same kind
// The end or the narrowing is decided with approval-decide (door/approvals.mjs) by another
// person: another admin or the owner, never the one who asked.
// Asks:
//   hold.list    { all? }   the holds (and the asks to end or narrow them): for the owner, the
//                           admins and the auditor only
//
// What a hold stops, and where:
//   purge ask, purge          door/gray.mjs (askPurge, purge): refused with ON_HOLD, the hold
//                             named by its case word, and the refusal is a row of the admin log
//   the clean-up              door/cleanup.mjs (cleanupPlan, cleanUp): held contents are kept,
//                             and the plan shows them as kept
//   everything that leaves a copy (hide, sweep to gray, the end of a keeping time, the end
//   date of an asset) goes on: nothing here or there asks for a hold.
//
// The points that say who may do something or what is refused, each with the code
// that holds it:
//   1  a hold names a store, a folder or a builder, with an optional time span, a typed
//      reason and a case word (no case details):  hold-set (scopeOf in truth/holds.mjs,
//      wordIn for the case, reasonOf), names / holdOn (truth/holds.mjs)
//   2  the owner or any admin sets it alone, at once; not the auditor, not an AI actor:
//      hold-set (mayHold; by 'person' in defineAct; openRequest refuses the auditor's key)
//   3  ending or narrowing is an approval record; one asks, a second different person (an
//      admin or the owner) decides; nobody ends what they asked to end; with one admin only
//      the hold stays:  hold-end, hold-narrow (holdDeciders: refused when nobody else could
//      decide), registerSubject('hold-end') and its decide (truth/holds.mjs), whyNotDecide
//      (truth/approvals.mjs: never the asker)
//   4  purge ask and purge are refused for what it names; the clean-up keeps it:  askPurge,
//      purge (door/gray.mjs), cleanupPlan, cleanUp (door/cleanup.mjs), heldContents
//   5  hiding and everything that leaves a copy go on:  hide, sweep (door/gray.mjs) ask no hold
//   6  a hold opens nothing:  no read rule of this file opens a point of the store
//   7  builders are not told; the owner, the admins and the auditor list holds:  no notice
//      source here; hold.list (watches)
//   8  set, narrow, end are on the short list and raise an alert; every refusal caused by a
//      hold is a log row with the hold's id:  admin on each act, the alerts; refuseHeld
//      (door/gray.mjs) writes the row of a refused purge
//   9  open holds are reviewed every 3 months on the owner's board:  the kind "holds" of
//      truth/cycles.mjs (placesOf)

import { fail } from '../base/errors.mjs';
import { idOut, wordIn } from '../truth/ledger.mjs';
import { builderOf, isPerson, ownerPersonOf } from '../truth/people.mjs';
import { HOLD_ON, holdAsksOf, holdDeciders, holdOf, holdsOf, scopeOf, scopeWithin } from '../truth/holds.mjs';
import { pathIn } from '../truth/rights.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { addRule } from './reading.mjs';

const TO_TOP = Object.freeze(['owner', 'auditor']);

const isOwnerKey = (ctx) => ctx.who.id === ctx.register.owner;
const isAdmin = (ctx) => ctx.who.kind === 'person' && ctx.who.roles.includes('admin');

// Who may set a hold and ask for its end: the owner key or an admin, with their own key; the
// key of the auditor never (also the owner's key while it holds the auditor role).
function mayHold(ctx, what) {
  if (ctx.who.kind !== 'person') fail('NOT_ALLOWED', `the key of an AI actor or of a machine never ${what} a hold`);
  if (ctx.who.roles.includes('auditor')) fail('NOT_ALLOWED', `the auditor reads and changes nothing: the key of the auditor never ${what} a hold`);
  if (!isOwnerKey(ctx) && !isAdmin(ctx)) fail('NOT_ALLOWED', `the owner or an admin ${what} a hold`);
}

function reasonOf(ctx, bytes, what) {
  if (!(bytes instanceof Uint8Array)) fail('NEEDS_REASON', `${what} is needed`);
  // The reason is 3 to 200 characters, as for other typed reasons.
  const id = ctx.contentId(bytes, what);
  const n = [...(ctx.textOf(id) || '').trim()].length;
  if (n < 3) fail('NEEDS_REASON', `${what} is needed, in at least 3 characters`);
  if (n > 200) fail('TOO_BIG', `${what} is at most 200 characters`);
  return id;
}

// The scope of a request: refuses what is not one.
function scopeIn(ctx, p) {
  if (!HOLD_ON.includes(p.on)) fail('USAGE', `a hold is on one of: ${HOLD_ON.join(', ')}`);
  let name = null;
  if (p.on === 'store') {
    if (p.name !== null && p.name !== undefined && p.name !== '' && p.name !== ctx.store.id) fail('USAGE', 'a hold on the store names no folder and no builder (or the id of this store)');
  } else if (p.on === 'folder') name = pathIn(p.name, 'the folder');
  else {
    if (!isPerson(p.name)) fail('USAGE', 'a hold on a builder names their person word, such as p-7f3a9c21e0');
    if (!builderOf(ctx.store, p.name) && !ctx.register.list().some((k) => k.person === p.name)) fail('UNKNOWN', `there is no builder "${p.name}" in this store`);
    name = p.name;
  }
  for (const f of ['from', 'to']) if (p[f] !== null && p[f] !== undefined && (!Number.isSafeInteger(p[f]) || p[f] < 0)) fail('USAGE', `"${f}" of the time span is a time in milliseconds`);
  const scope = scopeOf({ on: p.on, name, from: p.from ?? null, to: p.to ?? null });
  if (!scope) fail('USAGE', 'the time span of a hold starts before it ends');
  return scope;
}

// ── hold-set (rules 1, 2, 8) ─────────────────────────────────────────────

defineAct('hold-set', {
  log: 'holds',
  fields: ['on', 'name', 'case', 'why', 'from', 'to'],
  by: 'person',
  admin: 'hold-set',
  run(ctx) {
    const p = ctx.payload;
    mayHold(ctx, 'sets');
    const scope = scopeIn(ctx, p);
    const kase = wordIn(p.case, 'the case name (a word, never the details of the case)');
    const why = reasonOf(ctx, p.why, 'the reason of the hold');
    // (The admin log holds no path: a folder is named by the hold's id.)
    return {
      result: { hold: ctx.id, ...scope, case: kase, why },
      about: { hold: ctx.id, on: scope.on, case: kase, builder: scope.on === 'builder' ? scope.name : null, span: scope.from !== null || scope.to !== null },
      alerts: [{ kind: 'hold-set', to: [...TO_TOP], hold: ctx.id, case: kase }],
    };
  },
});

// ── hold-end, hold-narrow (rules 3, 8) ───────────────────────────────────

function standingHold(ctx, bytes) {
  const id = idOut(bytes, 'record', 'the hold');
  const h = holdOf(ctx.store, id);
  if (!h) fail('UNKNOWN', `there is no hold ${id} in this store`);
  if (h.state !== 'standing') fail('STALE', `the hold ${id} was ended already`);
  const open = holdAsksOf(ctx.store).find((a) => a.hold === id && a.state === 'open');
  if (open) fail('WAITS', `an ask to ${open.what} this hold waits already (${open.id}); it is decided first (orchard approval decide)`);
  // A second, different person decides. With one admin only, nobody can.
  if (!holdDeciders(ctx.store, ctx.who.person).length) fail('NOT_ALLOWED', 'with one admin only, a hold stays until a second admin exists: nobody else could decide its end');
  return h;
}

defineAct('hold-end', {
  log: 'holds',
  fields: ['hold', 'why'],
  by: 'person',
  admin: 'hold-end-ask',
  run(ctx) {
    mayHold(ctx, 'ends');
    const h = standingHold(ctx, ctx.payload.hold);
    const why = reasonOf(ctx, ctx.payload.why, 'the reason of the end');
    const deciders = holdDeciders(ctx.store, ctx.who.person);
    return {
      result: { ask: ctx.id, hold: h.id, case: h.case, what: 'end', deciders, why },
      about: { ask: ctx.id, hold: h.id, case: h.case },
      alerts: [{ kind: 'hold-end-ask', to: [...TO_TOP], hold: h.id }],
    };
  },
});

defineAct('hold-narrow', {
  log: 'holds',
  fields: ['hold', 'on', 'name', 'from', 'to', 'why'],
  by: 'person',
  admin: 'hold-narrow-ask',
  run(ctx) {
    mayHold(ctx, 'narrows');
    const h = standingHold(ctx, ctx.payload.hold);
    const scope = scopeIn(ctx, ctx.payload);
    const now = { on: h.on, name: h.name, from: h.from, to: h.to };
    if (!scopeWithin(scope, now)) fail('NOT_ALLOWED', 'a narrowing only makes a hold smaller: the same or a smaller place, a time span inside the one it has');
    if (scopeWithin(now, scope)) fail('USAGE', 'this names exactly what the hold keeps now; there is nothing to narrow');
    const why = reasonOf(ctx, ctx.payload.why, 'the reason of the narrowing');
    const deciders = holdDeciders(ctx.store, ctx.who.person);
    return {
      result: { ask: ctx.id, hold: h.id, case: h.case, what: 'narrow', ...scope, deciders, why },
      about: { ask: ctx.id, hold: h.id, case: h.case, on: scope.on },
      alerts: [{ kind: 'hold-narrow-ask', to: [...TO_TOP], hold: h.id }],
    };
  },
});

// ── Reading: holds and emergency uses are for the owner, the admins and the auditor ──

// The owner (the owner key, or another key of the owner's person that is not the spare), an
// admin, the auditor.
export function watches(ctx) {
  if (ctx.who.id === ctx.register.owner) return true;
  if (ctx.who.kind !== 'person') return false;
  if (ctx.who.roles.includes('admin') || ctx.who.roles.includes('auditor')) return true;
  return ctx.who.roles.length === 0 && ctx.person === ownerPersonOf(ctx.store) && !ctx.who.rights.includes('spare-owner');
}

addRule(
  'holds-side',
  (ctx, point) => {
    if (point.kind !== 'hold' && point.kind !== 'emergency') return null;
    return watches(ctx) ? { via: 'role' } : { deny: 'holds and emergency uses are seen by the owner, the admins and the auditor' };
  },
  66,
);

// ── hold.list (rule 7) ───────────────────────────────────────────────────

defineAsk('hold.list', {
  by: 'person',
  run(ctx, args) {
    if (!watches(ctx)) {
      // A refusal is a row of the access log too.
      ctx.refuse({ kind: 'hold', id: 'list' });
      fail('NOT_ALLOWED', 'holds are listed for the owner, the admins and the auditor');
    }
    const all = args.all === true;
    const list = holdsOf(ctx.store).filter((h) => all || h.state === 'standing');
    const kept = new Set(ctx.filter(list.map((h) => ({ kind: 'hold', id: h.id }))).map((pt) => pt.id));
    const asks = holdAsksOf(ctx.store).filter((a) => kept.has(a.hold) && (all || a.state === 'open'));
    return {
      holds: list.filter((h) => kept.has(h.id)),
      asks: asks.map((a) => ({ id: a.id, hold: a.hold, what: a.what, by: a.by, asked: a.asked, state: a.state, deciders: a.deciders, scope: a.scope, decided: a.decided })),
    };
  },
});
