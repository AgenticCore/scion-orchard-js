// The emergency path. The state is worked out in
// truth/holds.mjs (log "holds"); who may sign which key event is judged in truth/registry.mjs
// (judge: the ways of SET_ROUTES), again whenever the register is read.
//
// Acts (log "holds"; each on the short list of the admin log):
//   emergency-take   { key, what, why, event }   one admin, or the owner key, takes the admin
//                    role or rights from ANOTHER admin's key, at once, with a typed reason, while
//                    no second admin can sign. The key event "set" (way "emergency") is written
//                    in the same step. An alert to the owner and the auditor. It is an approval
//                    record of the kind "emergency" (truth/holds.mjs).
//   emergency-back   { emergency, why, event }   the "no" of a use: another admin or the owner
//                    gives back exactly what it took (the key event "set", way "give-back"),
//                    with a reason. (The "yes" is approval-decide, door/approvals.mjs.)
//   emergency-allow  { person, why }   the owner key lets a person use the path again after a "no"
//   emergency-late   { emergency }     the mark that a use nobody decided in 7 days was shown to
//                    the owner and the auditor again (written once, by the first command that
//                    sees it and may write)
// Asks:
//   emergency.list   { all? }   the uses: for the owner, the admins and the auditor
// event: the signatures of the key event written in the same step, [[33-byte key id, 64-byte
// signature]], made by the same key as the request, over the event as makeKeyEvent makes it
// with the time of the request ("at"); the body is made by takeBody / backBody below, by the
// command and by the act alike.
//
// The points that say who may do something or what is refused, each with the
// code that holds it:
//   1  a builder narrows or revokes their own key alone, at once (not this path):  judge
//      (truth/registry.mjs: "a holder narrows or revokes their own key")
//   2  taking a right from a key with no admin or auditor role: one admin alone, at once, an
//      alert to the owner and the auditor (not this path):  judge ("onlyTakes"); the alert of
//      every key event (keyEvent, door/door.mjs)
//   3  the path covers one act: one admin or the owner takes the admin role or a right from
//      ANOTHER admin's key:  emergency-take (signers, target checks), #judgeRoute 'emergency'
//   4  never a purge, a secret drop, giving a role or right, a key with a role, making an
//      admin, log settings, the auditor role, the owner's key, a hand-over, revoking another's
//      key, lifting a block:  emergency-take only takes from one admin key (takeBody: roles and
//      rights only shrink; 'auditor', 'owner' and spare-owner are refused); #judgeRoute
//      ('emergency' only takes, never the auditor role, never the owner key); no other act
//      of the program reads this way (purge, secret drop: door/gray.mjs two different admins)
//   5  a typed reason; never the key of an AI actor:  reasonOf; by 'person' (defineAct)
//   6  applies at once, written in the admin log as an emergency use, alert to the owner and
//      the auditor:  commit keyEvent; admin 'emergency-take'; alerts
//   7  an approval record on the board of every admin and the owner, except the one who used
//      it and the one narrowed; any one of them decides within 7 days:  registerSubject
//      ('emergency') and useView (deciders) in truth/holds.mjs; whyNotDecide
//   8  a "no" gives back exactly what was taken, and nothing more; the user may not use the
//      path again until the owner allows it with a signed record:  emergency-back (backBody),
//      #judgeRoute 'give-back' (exact), emergencyBlocked, emergency-allow
//   9  nobody decided within 7 days: the narrowing stays, marked late in admin summary and
//      health, shown to the owner and the auditor again:  useView (late), lateNow (truth/
//      cycles.mjs) read by upkeep/health.mjs and the row "admin summary"; emergency-late
//   10 one undecided emergency use per admin at a time:  emergency-take (open use refused)
//   11 the owner as the only admin: every two-admin act is refused, health says "one admin:
//      weaker mode"; hidden content waits for a second admin; health says when no auditor is
//      named:  purge and secret drop need two different admins (door/gray.mjs); judge keeps
//      the owner's bootstrap (the owner alone while fewer than two admins exist:
//      the only way to get a second admin); healthReport (upkeep/health.mjs: "one-admin",
//      "no-auditor")

import { fail } from '../base/errors.mjs';
import { emergenciesOf, emergencyBlocked, emergencyOf } from '../truth/holds.mjs';
import { idOut } from '../truth/ledger.mjs';
import { isPerson } from '../truth/people.mjs';
import { SPARE_KEY_RIGHT, cleanBody } from '../truth/registry.mjs';
import { whyNotDecide } from '../truth/approvals.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { keyEvent, takeRoutePass } from './door.mjs';

// A key event of the emergency path is written only by the acts of this file, in one step
// with their record (door/door.mjs, takeRoutePass): sent by itself it is refused.
const ROUTE_PASS = takeRoutePass('emergency');
import { watches } from './holds.mjs';

const TO_TOP = Object.freeze(['owner', 'auditor']);
const NEVER = Object.freeze(['auditor', 'owner', SPARE_KEY_RIGHT]);

// ── The bodies of the key events (the command signs the same bytes) ─────────

// The key event of an emergency use: the key keeps its roles and rights but those taken.
// what: ['admin'] and / or rights the key holds.
export function takeBody(register, keyId, what) {
  const k = register.get(keyId);
  if (!k || k.revoked) fail('UNKNOWN', `there is no live key ${keyId} in this store`);
  if (!Array.isArray(what) || !what.length || what.length > 20 || what.some((w) => typeof w !== 'string')) fail('USAGE', 'say what is taken: the role admin and / or rights of the key, at most 20');
  for (const w of what) {
    if (NEVER.includes(w)) fail('NOT_ALLOWED', `the emergency path never touches ${w === 'auditor' ? 'the auditor role' : w === 'owner' ? 'the owner key' : 'the spare owner key'}`);
    if (w === 'admin' ? !k.roles.includes('admin') : !k.rights.includes(w)) fail('USAGE', `the key ${keyId} does not hold ${w === 'admin' ? 'the admin role' : `the right "${w}"`}`);
  }
  const roles = k.roles.filter((r) => r !== 'owner' && !what.includes(r));
  const rights = k.rights.filter((r) => !what.includes(r));
  return cleanBody('set', { id: keyId, roles, rights, route: 'emergency' });
}

// The number of the register's emergency use that an act "emergency-take" wrote (the same
// key, the same time), or null.
export function takeNumber(register, use) {
  const t = register.emergencies().find((x) => x.key === use.key && x.time === use.at);
  return t ? t.n : null;
}

// The key event that gives back exactly what emergency use number n took.
export function backBody(register, n) {
  const t = register.emergencies()[n];
  if (!t || t.back) fail('STALE', 'what this emergency use took was given back already');
  const k = register.get(t.key);
  if (!k || k.revoked) fail('STALE', 'the key this emergency use narrowed was revoked since; there is nothing to give back');
  const roles = [...new Set([...k.roles.filter((r) => r !== 'owner'), ...t.roles])];
  const rights = [...new Set([...k.rights, ...t.rights])];
  return cleanBody('set', { id: t.key, roles, rights, route: 'give-back', take: n });
}

// The key event of this request: its body (made here), the signatures it carries, the time of
// the request. Signed by exactly the keys that signed the request. (As door/handover.mjs.)
export function eventFrom(ctx, kind, body) {
  const list = ctx.payload.event;
  const pair = (s) => Array.isArray(s) && s.length === 2 && s[0] instanceof Uint8Array && s[1] instanceof Uint8Array;
  if (!Array.isArray(list) || !list.length || list.length > 20 || !list.every(pair)) fail('USAGE', 'the request carries the signatures of its key event ("event")');
  const signatures = list.map(([id, sig]) => [idOut(id, 'key', 'a key of the key event'), sig]);
  const ids = new Set(signatures.map(([id]) => id));
  if (ids.size !== ctx.signers.length || ctx.signers.some((id) => !ids.has(id))) fail('NOT_ALLOWED', 'the key event is signed by the same keys as the request, and by no other');
  return { kind, body, time: ctx.payload.at, signatures };
}

// A typed reason, at least as long as the rule book asks (rule 5).
function reasonOf(ctx, bytes, what) {
  if (!(bytes instanceof Uint8Array)) fail('NEEDS_REASON', `${what} is needed: an emergency use without a typed reason is refused`);
  const id = ctx.contentId(bytes, what);
  const min = Number.isSafeInteger(ctx.rules['reason.min_chars']) ? Math.max(3, Math.min(ctx.rules['reason.min_chars'], 200)) : 8;
  if ([...(ctx.textOf(id) || '').trim()].length < min) fail('NEEDS_REASON', `${what} is needed, in at least ${min} characters`);
  return id;
}

const ownerKey = (ctx) => ctx.who.id === ctx.register.owner;
const adminKey = (ctx) => ctx.who.kind === 'person' && ctx.who.roles.includes('admin');

// ── emergency-take (rules 3 to 7, 10) ────────────────────────────────────

defineAct('emergency-take', {
  log: 'holds',
  fields: ['key', 'what', 'why', 'event'],
  by: 'person',
  admin: 'emergency-take',
  run(ctx) {
    const p = ctx.payload;
    if (ctx.signers.length !== 1) fail('NOT_ALLOWED', 'the emergency path is one admin, or the owner, alone; two admins sign the ordinary key change instead (orchard key change)');
    if (!ownerKey(ctx) && !adminKey(ctx)) fail('NOT_ALLOWED', 'the emergency path is used by one admin, or the owner key');
    const me = ctx.who.person;
    const blocked = emergencyBlocked(ctx.store, me);
    if (blocked) fail('NOT_ALLOWED', `after the "no" to your emergency use ${blocked}, you may use the path again only when the owner allows it (orchard key take-allow)`);
    const open = emergenciesOf(ctx.store, ctx.now).find((u) => u.state === 'open' && u.user === me);
    if (open) fail('NOT_ALLOWED', `you have an emergency use that is not decided yet (${open.id}); an admin has one at a time`);
    const key = idOut(p.key, 'key', 'the key');
    const target = ctx.register.get(key);
    if (!target || target.revoked) fail('UNKNOWN', `there is no live key ${key} in this store`);
    if (target.id === ctx.register.owner) fail('NOT_ALLOWED', 'the emergency path never touches the owner key');
    if (target.kind !== 'person' || !target.roles.includes('admin')) fail('NOT_ALLOWED', 'the emergency path is for the key of another admin; a right of a key with no admin or auditor role is taken by one admin with orchard key change');
    if (target.person === me) fail('NOT_ALLOWED', 'your own key you narrow or revoke alone, without the emergency path (orchard key change, orchard key revoke)');
    const what = Array.isArray(p.what) ? [...new Set(p.what)] : [];
    const body = takeBody(ctx.register, key, what);
    const why = reasonOf(ctx, p.why, 'the reason of the emergency use');
    const ev = eventFrom(ctx, 'set', body);
    const due = ctx.now + 7 * 24 * 60 * 60 * 1000;
    return {
      result: { emergency: ctx.id, key, person: target.person, what, due, why },
      about: { emergency: ctx.id, key, person: target.person, what },
      alerts: [{ kind: 'emergency-take', to: [...TO_TOP], emergency: ctx.id, key, by: me }],
      commit: (write) => keyEvent(ctx.store, ev, ctx.now, write, ROUTE_PASS),
    };
  },
});

// ── emergency-back: the "no" (rule 8) ────────────────────────────────────

defineAct('emergency-back', {
  log: 'holds',
  fields: ['emergency', 'why', 'event'],
  by: 'person',
  admin: 'emergency-back',
  run(ctx) {
    const p = ctx.payload;
    const id = idOut(p.emergency, 'record', 'the emergency use');
    const u = emergencyOf(ctx.store, id, ctx.now);
    if (!u) fail('UNKNOWN', `there is no emergency use ${id} in this store`);
    if (ctx.signers.length !== 1) fail('NOT_ALLOWED', 'the answer to an emergency use is signed by one person');
    const no = whyNotDecide(ctx.store, u, ctx.who);
    if (no) fail(u.state === 'open' ? 'NOT_ALLOWED' : 'STALE', no);
    if (ctx.builder && ctx.builder.off) fail('NOT_ALLOWED', 'this builder is switched off');
    const why = reasonOf(ctx, p.why, 'the reason of the "no"');
    const n = takeNumber(ctx.register, u);
    const live = ctx.register.get(u.key);
    const out = {
      result: { emergency: id, key: u.key, answer: 'no', givenBack: false, why },
      about: { emergency: id, key: u.key, answer: 'no', back: false },
      alerts: [{ kind: 'emergency-no', to: [...TO_TOP], emergency: id, key: u.key }],
    };
    // A key that was revoked since gets nothing back; the "no" is still written (and blocks).
    if (n === null || !live || live.revoked) {
      if (p.event !== undefined && p.event !== null) fail('USAGE', 'the key this use narrowed was revoked since: there is nothing to give back; send the "no" without "event"');
      return out;
    }
    const ev = eventFrom(ctx, 'set', backBody(ctx.register, n));
    return {
      ...out,
      result: { ...out.result, givenBack: true },
      about: { ...out.about, back: true },
      commit: (write) => keyEvent(ctx.store, ev, ctx.now, write, ROUTE_PASS),
    };
  },
});

// ── emergency-allow (rule 8) ─────────────────────────────────────────────

defineAct('emergency-allow', {
  log: 'holds',
  fields: ['person', 'why'],
  by: 'person',
  admin: 'emergency-allow',
  run(ctx) {
    const p = ctx.payload;
    if (!ownerKey(ctx) || ctx.signers.length !== 1) fail('NOT_ALLOWED', 'after a "no", only the owner key lets a person use the emergency path again');
    if (!isPerson(p.person)) fail('USAGE', 'the person is named by their person word');
    const blocked = emergencyBlocked(ctx.store, p.person);
    if (!blocked) fail('USAGE', `"${p.person}" is not kept from the emergency path`);
    const why = reasonOf(ctx, p.why, 'the reason');
    return {
      result: { person: p.person, after: blocked, why },
      about: { person: p.person, emergency: blocked },
      alerts: [{ kind: 'emergency-allow', to: [...TO_TOP], person: p.person }],
    };
  },
});

// ── emergency-late (rule 9) ──────────────────────────────────────────────

defineAct('emergency-late', {
  log: 'holds',
  fields: ['emergency'],
  by: 'person',
  admin: 'emergency-late',
  run(ctx) {
    const id = idOut(ctx.payload.emergency, 'record', 'the emergency use');
    const u = emergencyOf(ctx.store, id, ctx.now);
    if (!u) fail('UNKNOWN', `there is no emergency use ${id} in this store`);
    if (!u.late) fail('USAGE', 'this emergency use is not late');
    if (u.lateTold) fail('STALE', 'that this use is late was told already');
    return {
      result: { emergency: id, due: u.due },
      about: { emergency: id, key: u.key },
      alerts: [{ kind: 'emergency-late', to: [...TO_TOP], emergency: id }],
    };
  },
});

// ── emergency.list ───────────────────────────────────────────────────────────

defineAsk('emergency.list', {
  by: 'person',
  run(ctx, args) {
    if (!watches(ctx)) fail('NOT_ALLOWED', 'the emergency uses are listed for the owner, the admins and the auditor');
    const all = args.all === true;
    const list = emergenciesOf(ctx.store, ctx.now).filter((u) => all || u.state === 'open');
    const kept = new Set(ctx.filter(list.map((u) => ({ kind: 'emergency', id: u.id }))).map((pt) => pt.id));
    return {
      uses: list.filter((u) => kept.has(u.id)).map((u) => ({ id: u.id, key: u.key, person: u.about, what: u.what, by: u.user, asked: u.asked, at: u.at, due: u.due, state: u.state, late: u.late, lateTold: Boolean(u.lateTold), deciders: u.deciders, decided: u.decided, givenBack: u.givenBack })),
      blocked: [...new Set(emergenciesOf(ctx.store, ctx.now).map((u) => u.user).filter((p) => p && emergencyBlocked(ctx.store, p)))].sort(),
    };
  },
});
