// The door's side of the owner's key: a spare, and a hand-over that waits.
// The state is worked out in truth/handover.mjs; who may sign which key event is judged in
// truth/registry.mjs (judge), again whenever the register is read.
//
// Acts (log "handover"; each is on the short list of the admin log and raises an alert to
// the owner, the auditor and every admin):
//   spare-set       { key, event }               the owner registers the first spare, at once
//   spare-replace   { key, why }                 the owner starts replacing the spare (waits 7 days)
//   spare-replace   { replace, event }           the owner takes a replacement that waited
//   handover-start  { key, why, owner, route, event? }   the owner key, the spare key, both,
//                                                or two admins start a hand-over (waits)
//   handover-stop   { handover, why }            the owner key, the spare key or one admin stops it
//   handover-accept { handover, event }          the new owner key takes the store over
//   owner-revoke    { why, since, event }        the spare key revokes the owner key at once
// event: the signatures of the key event that is written in the same step, [[33-byte key
// id, 64-byte signature], …], made by the same keys as the request, over the event as
// makeKeyEvent makes it with the time of the request ("at"). The bodies of those key events
// are made by the functions below (spareBody, …), by the command and by the act alike.
// The key event goes through keyEvent with its pass (door/door.mjs, takeKeyPass): a key
// event of these kinds that comes in by itself is refused.
//
// Asks:
//   handover.list  { all? }        the spare and the hand-overs: for the owner key, an admin
//                                  and the auditor; the holder of a new key sees its own
//   handover.show  { handover }    one, with its start record (the new key signs over it)
//
// The 14 rules of the owner's key, each with the code that holds it:
//   1  One spare, registered at the start; until then a warning:  spareSet; Register.spare
//      and the apply of "add" (truth/registry.mjs: a new spare revokes the one before);
//      hasSpare (truth/handover.mjs), read by upkeep/health.mjs, upkeep/verify.mjs and the
//      rows init, health and verify (front/commands.mjs).
//   2  The spare starts, stops, revokes the owner key, nothing else:  spare: true on exactly
//      handover-start, handover-stop, owner-revoke (openRequest, door/request.mjs); judge
//      (registry.mjs: the spare signs no key event but the revoke of the owner key);
//      judgeRules (truth/rulebook.mjs: the spare never signs the rule book).
//   3  The first spare at once; a replacement waits 7 days and the spare can stop it:
//      spareSet (hadSpare), replaceStart, replaceTake (state "ready"), stopOne (mayStop).
//   4  Two steps, reason, approval record, 7 days, the new key accepts, lapse in 30 days:
//      startHandover, acceptHandover, viewOf and registerSubject('handover') (truth/
//      handover.mjs), checkConsent (registry.mjs), passNeeded (door.mjs).
//   5  Who is told: the alert of every act below to ['owner', 'auditor', 'admins'] (ALL),
//      with who started it, the new key and the earliest date (startHandover).
//   6  Who stops: the owner key, the spare, one admin; not the auditor; not an admin when
//      both owner and spare signed:  stoppersOf (truth/handover.mjs), stopOne.
//   7  Lost owner key: the spare revokes it at once and starts a hand-over:  revokeOwner,
//      startHandover (route "spare").
//   8  Stolen owner key: the spare revokes it at once; then it signs no rule book:
//      revokeOwner; goodSigners (live keys only) in judgeRules.
//   9  A revoked owner key may stop a hand-over the spare started:  stoppersOf
//      ('revoked-owner'), openStop (its own opening of the request), stopOne.
//   10 Two admins, neither with the owner key, revoke the spare and start one that waits
//      14 days; a revoked key cannot stop it:  routeOf, startHandover (the revoke of the
//      spare in the same step), judge (revoke of the spare), stoppersOf.
//   11 Owner as the only admin: only rules 1 to 9:  routeOf (two admins who are not the
//      owner key are needed for rule 10).
//   12 Old signatures stay valid; the date of suspected misuse:  revokeOwner (since); a
//      revoke counts from its place in the log (checkedRegister, registry.mjs).
//   13 Never by machines:  signersOf, newKeyOf, judge (only persons sign key events, and
//      the spare is a key of a person), checkConsent.
//   14 Every step in the admin log:  "admin" on each act below, and the key event's own row
//      (keyEvent). A lapse is worked out when it is read; its row is written once, by the
//      first command that sees it and may write (the act handover-lapse below).
//
// Notices: a stop and an acceptance are told to the persons who started the hand-over, as
// a "to know" notice (the notice source "handover" below).

import { decode } from '../base/enc.mjs';
import { fail, isCode } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { boardPoint } from '../truth/board.mjs';
import { hadSpare, handoverOf, handoversOf, spareOf, startOf } from '../truth/handover.mjs';
import { keyIdOf, verifySignature } from '../truth/keys.mjs';
import { DAY_MS, idOut } from '../truth/ledger.mjs';
import { noticeId, registerNoticeSource } from '../truth/notices.mjs';
import { HANDOVER_DAYS, cleanBody, registerOf } from '../truth/registry.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { keyEvent, takeKeyPass } from './door.mjs';
import { SPARE_RIGHT, fieldsOf } from './kinds.mjs';
import { REQUEST_FORMAT, openRequest } from './request.mjs';

const PASS = takeKeyPass();
const ALL = Object.freeze(['owner', 'auditor', 'admins']);
const SPARE_NAME = 'spare owner key';
const SPARE_REVOKE_WHY = 'revoked by two admins as they started a hand-over';
const OWNER_REVOKE_WHY = 'revoked by the spare owner key';
const MAX_REQUEST = 64 * 1024;

// ── The bodies of the key events (the command signs the same bytes) ─────────

// The spare owner key: a key of a person, in the owner's person word, the one right.
export function spareBody(register, publicKey) {
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== 32) fail('USAGE', 'the spare owner key is named by its 32-byte public key');
  const owner = register.get(register.owner);
  return cleanBody('add', { key: publicKey, name: SPARE_NAME, kind: 'person', person: owner.person, roles: [], rights: [SPARE_RIGHT], vault: null });
}

// The revokes, in the form makeKeyEvent takes (the key named by its id in text); the act
// cleans them (cleanBody turns the id into its bytes).
export const spareRevokeRaw = (spareId) => ({ id: spareId, why: SPARE_REVOKE_WHY });
export const ownerRevokeRaw = (ownerId) => ({ id: ownerId, why: OWNER_REVOKE_WHY });

// start: { body, sigs } of the record "handover-start" (truth/handover.mjs, startOf).
export function ownerBody(publicKey, start) {
  if (!start) fail('UNKNOWN', 'the start of this hand-over is not in the store');
  return cleanBody('owner', { key: publicKey, handover: [start.body, start.sigs] });
}

// The signatures of a key event as a payload holds them.
export const eventSigs = (ev) => ev.signatures.map(([id, sig]) => [idToBytes(id, 'key'), Buffer.from(sig)]);

// ── Helpers of the acts ──────────────────────────────────────────────────────

// The key event of this request: its body (made here), the signatures it carries, the time
// of the request. Signed by exactly the keys that signed the request.
function eventOf(ctx, kind, body) {
  const list = ctx.payload.event;
  const pair = (s) => Array.isArray(s) && s.length === 2 && s[0] instanceof Uint8Array && s[1] instanceof Uint8Array;
  if (!Array.isArray(list) || !list.length || list.length > 20 || !list.every(pair)) fail('USAGE', 'the request carries the signatures of its key event ("event")');
  const signatures = list.map(([id, sig]) => [idOut(id, 'key', 'a key of the key event'), sig]);
  const ids = new Set(signatures.map(([id]) => id));
  if (ids.size !== ctx.signers.length || ctx.signers.some((id) => !ids.has(id))) fail('NOT_ALLOWED', 'the key event is signed by the same keys as the request, and by no other');
  return { kind, body, time: ctx.payload.at, signatures };
}

const noEvent = (ctx) => {
  if (ctx.payload.event !== undefined && ctx.payload.event !== null) fail('USAGE', 'this step writes no key event; send it without "event"');
};

// The signers of the request, sorted by what they are (rules 2, 10, 13).
const signersOf = (ctx) => sortSigners(ctx.register, ctx.signers);

export function sortSigners(r, ids) {
  const keys = ids.map((id) => r.get(id));
  if (keys.some((k) => !k || k.kind !== 'person')) fail('NOT_ALLOWED', 'the key of an AI actor or of a machine has no part in the owner\'s key: it starts, stops and accepts no hand-over and revokes no owner key');
  const owner = keys.some((k) => k.id === r.owner);
  const spare = keys.some((k) => k.rights.includes(SPARE_RIGHT));
  // "Two admins" are two different PERSONS, neither of them the owner: a further key in the
  // owner's person word that holds the admin role is the owner again, not an admin of
  // rule 10. (Otherwise such a key and one admin would start a hand-over as
  // "two admins" and revoke the spare.) It counts as a plain key here, which starts nothing.
  const ownerPerson = r.personOf(r.owner);
  const isAdmin = (k) => k.id !== r.owner && k.person !== ownerPerson && k.roles.includes('admin');
  const admins = new Set(keys.filter(isAdmin).map((k) => k.person));
  const plain = keys.filter((k) => k.id !== r.owner && !k.rights.includes(SPARE_RIGHT) && !isAdmin(k));
  return { keys, owner, spare, admins, plain, ownerPerson };
}

// How a hand-over is started, from its signers, or null (rules 4 and 10).
export function routeOf(s) {
  if (s.owner && !s.spare && s.keys.length === 1) return 'owner';
  if (s.spare && !s.owner && s.keys.length === 1) return 'spare';
  if (s.owner && s.spare && s.keys.length === 2) return 'both';
  if (!s.owner && !s.spare && !s.plain.length && s.admins.size >= 2) return 'admins';
  return null;
}

export function refuseNoRoute(s) {
  if (!s.owner && s.keys.some((k) => k.person === s.ownerPerson && k.roles.includes('admin'))) fail('NOT_ALLOWED', 'a further key of the owner is not one of the "two admins" of a hand-over: they are two different persons, neither of them the owner. The owner starts a hand-over with the owner key');
  if (s.admins.size === 1 && !s.owner && !s.spare) fail('NOT_ALLOWED', 'an admin alone cannot start a hand-over; two admins together can, neither using the owner key (it waits 14 days)');
  fail('NOT_ALLOWED', 'a hand-over is started by the owner key, the spare owner key, both of them in one request, or two admins together who are not the owner key');
}

// The new owner key: a live registered key of a person, not the spare, not the auditor.
function newKeyOf(ctx, bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) fail('USAGE', 'the new key is named by its 32-byte public key');
  const id = keyIdOf(bytes);
  const k = ctx.register.get(id);
  if (!k || k.revoked) fail('NOT_ALLOWED', `the new owner key ${id} must be a live registered key: register it first (orchard key add), then start the hand-over`);
  if (k.kind !== 'person') fail('NOT_ALLOWED', 'the key of an AI actor or of a machine never becomes the owner key');
  if (k.rights.includes(SPARE_RIGHT)) fail('NOT_ALLOWED', 'the spare owner key never becomes the owner key; make a new key for the new owner');
  if (k.roles.includes('auditor')) fail('NOT_ALLOWED', 'the key of the auditor never becomes the owner key');
  if (id === ctx.register.owner) fail('NOT_ALLOWED', 'this key is the owner key already');
  return k;
}

// A typed reason (a content), at least as long as the rule book asks.
function reasonOf(ctx, bytes, what) {
  if (!(bytes instanceof Uint8Array)) fail('NEEDS_REASON', `${what} is needed`);
  const id = ctx.contentId(bytes, what);
  const min = Number.isSafeInteger(ctx.rules['reason.min_chars']) ? ctx.rules['reason.min_chars'] : 8;
  if ([...(ctx.textOf(id) || '').trim()].length < min) fail('NEEDS_REASON', `${what} is needed, in at least ${min} characters`);
  return id;
}

const isOpen = (v) => v.state === 'waiting' || v.state === 'ready';
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

// Why a hand-over or a replacement cannot be taken now, or nothing.
function mustBeReady(v, at, what) {
  if (v.state === 'waiting') fail('WAITS', `this ${what} waits until ${dayOf(v.earliest)} (UTC); it never takes effect before`);
  if (v.state === 'stopped') fail('NOT_ALLOWED', `this ${what} was stopped${v.what === 'spare' ? ' (the current spare, the owner or an admin said no)' : ''}; it never takes effect`);
  if (v.state === 'lapsed') fail('NOT_ALLOWED', v.ended ? `this ${what} no longer counts: ${v.ended}` : `this ${what} lapsed: it was not taken within ${HANDOVER_DAYS.lapse} days of its start`);
  if (v.state === 'accepted') fail('STALE', `this ${what} took effect already`);
  // The register counts the wait from the time the start was signed (truth/registry.mjs).
  if (at < v.at + v.wait * DAY_MS) fail('WAITS', `this ${what} waits until ${dayOf(v.at + v.wait * DAY_MS)} (UTC)`);
}

// ── spare-set: the first spare, at once (rules 1 and 3) ─────────────────

export const spareSet = defineAct('spare-set', {
  log: 'handover',
  fields: ['key', 'event'],
  by: 'person',
  admin: 'spare-set',
  run(ctx) {
    const s = signersOf(ctx);
    if (!s.owner || s.keys.length !== 1) fail('NOT_ALLOWED', 'the spare owner key is registered by the owner key alone');
    if (hadSpare(ctx.store)) fail('NOT_ALLOWED', 'a spare owner key was registered before: a new one replaces it, and that waits 7 days (orchard key spare --public … --reason "…")');
    const body = spareBody(ctx.register, ctx.payload.key);
    const key = keyIdOf(body.key);
    if (ctx.register.get(key)) fail('EXISTS', `the key ${key} is registered already; the spare is a key of its own, made on another computer`);
    const ev = eventOf(ctx, 'add', body);
    return {
      result: { spare: key },
      about: { key },
      alerts: [{ kind: 'spare-set', to: [...ALL], key }],
      commit: (write) => keyEvent(ctx.store, ev, ctx.now, write, PASS),
    };
  },
});

// ── spare-replace: a replacement waits like a hand-over (rule 3) ────────

function replaceStart(ctx) {
  const p = ctx.payload;
  const s = signersOf(ctx);
  if (!s.owner || s.keys.length !== 1) fail('NOT_ALLOWED', 'the spare owner key is replaced by the owner key; the current spare can stop it during its 7 days');
  if (!hadSpare(ctx.store)) fail('USAGE', 'no spare owner key was ever registered: the first one is registered at once (orchard key spare --public …)');
  noEvent(ctx);
  if (!(p.key instanceof Uint8Array) || p.key.length !== 32) fail('USAGE', 'the new spare owner key is named by its 32-byte public key');
  const key = keyIdOf(p.key);
  if (ctx.register.get(key)) fail('EXISTS', `the key ${key} is registered already; the spare is a key of its own, made on another computer`);
  const open = handoversOf(ctx.store, ctx.now).filter((v) => v.what === 'spare' && isOpen(v));
  if (open.length) fail('NOT_ALLOWED', `a replacement of the spare waits already (${open[0].id}); stop it first (orchard handover stop)`);
  const why = reasonOf(ctx, p.why, 'the reason of the replacement');
  const earliest = ctx.now + HANDOVER_DAYS.wait * DAY_MS;
  const lapses = ctx.now + HANDOVER_DAYS.lapse * DAY_MS;
  const spare = ctx.register.spare();
  return {
    result: { replace: ctx.id, key, earliest, lapses, why, spare: spare ? spare.id : null },
    about: { replace: ctx.id, key, earliest, old: spare ? spare.id : null },
    alerts: [{ kind: 'spare-replace-start', to: [...ALL], key, earliest }],
  };
}

function replaceTake(ctx) {
  const p = ctx.payload;
  if ((p.key !== undefined && p.key !== null) || (p.why !== undefined && p.why !== null)) fail('USAGE', 'a replacement that waited is taken by its id alone');
  const s = signersOf(ctx);
  if (!s.owner || s.keys.length !== 1) fail('NOT_ALLOWED', 'a replacement of the spare is taken by the owner key alone');
  const id = idOut(p.replace, 'record', 'the replacement');
  const v = handoverOf(ctx.store, id, ctx.now);
  if (!v || v.what !== 'spare') fail('UNKNOWN', `there is no replacement of the spare ${id} in this store`);
  mustBeReady(v, p.at, 'replacement of the spare');
  const body = spareBody(ctx.register, Buffer.from(v.public, 'hex'));
  const ev = eventOf(ctx, 'add', body);
  const old = ctx.register.spare();
  return {
    result: { replace: id, spare: v.key, old: old ? old.id : null },
    about: { replace: id, key: v.key, old: old ? old.id : null },
    alerts: [{ kind: 'spare-replace', to: [...ALL], key: v.key }],
    commit: (write) => keyEvent(ctx.store, ev, ctx.now, write, PASS),
  };
}

export const spareReplace = defineAct('spare-replace', {
  log: 'handover',
  fields: ['key', 'why', 'replace', 'event'],
  by: 'person',
  admin: 'spare-replace',
  run: (ctx) => (ctx.payload.replace === undefined || ctx.payload.replace === null ? replaceStart(ctx) : replaceTake(ctx)),
});

// ── handover-start (rules 4, 5, 7 and 10) ───────────────────────────────

export const startHandover = defineAct('handover-start', {
  log: 'handover',
  fields: ['key', 'why', 'owner', 'route', 'event'],
  by: 'person',
  admin: 'handover-start',
  spare: true,
  run(ctx) {
    const p = ctx.payload;
    const s = signersOf(ctx);
    const route = routeOf(s) || refuseNoRoute(s);
    if (p.route !== route) fail('USAGE', `the request says it was started as "${String(p.route).slice(0, 20)}", but its signers make it "${route}"`);
    if (idOut(p.owner, 'key', 'the owner key') !== ctx.register.owner) fail('STALE', 'the owner key changed since this was signed; start the hand-over again');
    const next = newKeyOf(ctx, p.key);
    const open = handoversOf(ctx.store, ctx.now).filter((v) => v.what === 'owner' && isOpen(v));
    if (open.length) fail('NOT_ALLOWED', `a hand-over waits already (${open[0].id}); it is stopped first (orchard handover stop)`);
    const why = reasonOf(ctx, p.why, 'the reason of the hand-over');
    const wait = route === 'admins' ? HANDOVER_DAYS.admins : HANDOVER_DAYS.wait;
    const earliest = ctx.now + wait * DAY_MS;
    const lapses = ctx.now + HANDOVER_DAYS.lapse * DAY_MS;
    // Two admins revoke the spare as they start (rule 10), in the same step.
    const spare = route === 'admins' ? ctx.register.spare() : null;
    const out = {
      result: { handover: ctx.id, key: next.id, route, wait, earliest, lapses, why, spareRevoked: spare ? spare.id : null },
      about: { handover: ctx.id, key: next.id, route, earliest, lapses, spare: spare ? spare.id : null },
      alerts: [{ kind: 'handover-start', to: [...ALL], handover: ctx.id, key: next.id, route, by: s.keys.map((k) => k.id), earliest }],
    };
    if (!spare) {
      noEvent(ctx);
      return out;
    }
    const ev = eventOf(ctx, 'revoke', cleanBody('revoke', spareRevokeRaw(spare.id)));
    return { ...out, commit: (write) => keyEvent(ctx.store, ev, ctx.now, write, PASS) };
  },
});

// ── handover-stop (rules 3, 6, 9 and 10) ────────────────────────────────

// A revoked owner key may still stop a hand-over the spare started (rule 9). A revoked key
// is not live, so openRequest refuses it: this one request is opened here instead, for that
// key alone, with the same checks as openRequest (format, kind, store, fields, signature).
// (acts.mjs uses spec.open when it is given.)
function openStop(store, request, kind) {
  try {
    return openRequest(store, request, kind);
  } catch (err) {
    if (!isCode(err, 'NOT_ALLOWED')) throw err;
    const register = registerOf(store);
    const owner = register.get(register.owner);
    const sigs = request && Array.isArray(request.sigs) ? request.sigs : [];
    if (!owner || !owner.revoked || sigs.length !== 1 || !Array.isArray(sigs[0]) || sigs[0][0] !== owner.id) throw err;
    if (!(request.body instanceof Uint8Array) || request.body.length > MAX_REQUEST) throw err;
    let parts;
    try {
      parts = decode(request.body);
    } catch {
      throw err;
    }
    if (!Array.isArray(parts) || parts.length !== 4 || parts[0] !== REQUEST_FORMAT || parts[1] !== kind) throw err;
    let storeId = null;
    try {
      storeId = idFromBytes(parts[2], 'record');
    } catch {
      throw err;
    }
    if (storeId !== store.id) throw err;
    const payload = parts[3];
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || payload instanceof Uint8Array) throw err;
    const fields = fieldsOf(kind) || [];
    if (Object.keys(payload).some((k) => !fields.includes(k))) throw err;
    if (!(sigs[0][1] instanceof Uint8Array) || !verifySignature(owner.publicKey, request.body, sigs[0][1])) fail('BAD_SIGNATURE', `the signature of "${owner.name}" does not verify`);
    return { kind, payload, signers: [owner.id], who: owner, register };
  }
}

export const stopHandover = defineAct('handover-stop', {
  log: 'handover',
  fields: ['handover', 'why'],
  by: 'person',
  admin: 'handover-stop',
  spare: true,
  open: openStop,
  run(ctx) {
    const id = idOut(ctx.payload.handover, 'record', 'the hand-over');
    const v = handoverOf(ctx.store, id, ctx.now);
    if (!v) fail('UNKNOWN', `there is no hand-over ${id} in this store`);
    if (!isOpen(v)) fail('STALE', `this ${v.what === 'owner' ? 'hand-over' : 'replacement of the spare'} is ${v.state} already; there is nothing to stop`);
    if (ctx.signers.length !== 1) fail('NOT_ALLOWED', 'a hand-over is stopped by one key: the owner key, the spare owner key or one admin');
    const k = ctx.register.get(ctx.who.id);
    if (!k || k.kind !== 'person') fail('NOT_ALLOWED', 'the key of an AI actor or of a machine stops no hand-over');
    if (k.roles.includes('auditor') && k.id !== ctx.register.owner) fail('NOT_ALLOWED', 'the auditor changes nothing and does not stop a hand-over; the auditor tells the owner in person');
    let as = null;
    if (k.id === ctx.register.owner) as = k.revoked ? 'revoked-owner' : 'owner';
    else if (!k.revoked && k.rights.includes(SPARE_RIGHT)) as = 'spare';
    else if (!k.revoked && k.roles.includes('admin')) as = 'admins';
    if (!as) fail('NOT_ALLOWED', 'a hand-over is stopped by the owner key, the spare owner key or an admin');
    if (!v.mayStop.includes(as)) {
      if (as === 'admins') fail('NOT_ALLOWED', 'a hand-over that both the owner key and the spare owner key signed cannot be stopped by an admin; it still waits its days');
      if (as === 'revoked-owner' && v.route === 'admins') fail('NOT_ALLOWED', 'a hand-over started by two admins cannot be stopped by a revoked key');
      if (as === 'revoked-owner') fail('NOT_ALLOWED', 'a revoked owner key stops only a hand-over that the spare owner key started');
      fail('NOT_ALLOWED', 'this key may not stop this hand-over');
    }
    const why = reasonOf(ctx, ctx.payload.why, 'the reason of the stop');
    return {
      result: { handover: id, what: v.what, state: 'stopped', as, why },
      about: { handover: id, what: v.what, as },
      alerts: [{ kind: 'handover-stop', to: [...ALL], handover: id, as }],
    };
  },
});

// ── handover-accept (rule 4) ─────────────────────────────────────────────

export const acceptHandover = defineAct('handover-accept', {
  log: 'handover',
  fields: ['handover', 'event'],
  by: 'person',
  admin: 'handover-accept',
  run(ctx) {
    const id = idOut(ctx.payload.handover, 'record', 'the hand-over');
    const v = handoverOf(ctx.store, id, ctx.now);
    if (!v || v.what !== 'owner') fail('UNKNOWN', `there is no hand-over ${id} in this store`);
    if (ctx.who.id !== v.key || ctx.signers.length !== 1) fail('NOT_ALLOWED', 'a hand-over is accepted only by its new owner key, signing alone; the owner key, the spare and an admin cannot accept it');
    mustBeReady(v, ctx.payload.at, 'hand-over');
    const from = ctx.register.owner;
    const ev = eventOf(ctx, 'owner', ownerBody(Buffer.from(v.public, 'hex'), startOf(ctx.store, id)));
    // The spare of the owner before ends with this step (truth/registry.mjs, apply "owner"):
    // the new owner is told, and registers a spare of their own (orchard key spare).
    const spare = ctx.register.spare();
    return {
      result: { handover: id, owner: v.key, from, spareRevoked: spare ? spare.id : null },
      about: { handover: id, key: v.key, from, spare: spare ? spare.id : null },
      alerts: [{ kind: 'handover-accept', to: [...ALL], handover: id, key: v.key, spareRevoked: spare ? spare.id : null }],
      commit: (write) => keyEvent(ctx.store, ev, ctx.now, write, PASS),
    };
  },
});

// ── owner-revoke (rules 7, 8 and 12) ─────────────────────────────────────

export const revokeOwner = defineAct('owner-revoke', {
  log: 'handover',
  fields: ['why', 'since', 'event'],
  by: 'person',
  admin: 'owner-revoke',
  spare: true,
  run(ctx) {
    const p = ctx.payload;
    const s = signersOf(ctx);
    if (!s.spare || s.keys.length !== 1) fail('NOT_ALLOWED', 'the owner key is revoked by the spare owner key alone; no admin, no auditor and no other key revokes it');
    const owner = ctx.register.get(ctx.register.owner);
    if (owner.revoked) fail('STALE', 'the owner key was revoked already');
    let since = null;
    if (p.since !== undefined && p.since !== null) {
      if (!Number.isSafeInteger(p.since) || p.since < 0 || p.since > ctx.now) fail('USAGE', 'the date from which misuse is suspected is a time in the past, in milliseconds');
      since = p.since;
    }
    const why = reasonOf(ctx, p.why, 'the reason of the revoke');
    const ev = eventOf(ctx, 'revoke', cleanBody('revoke', ownerRevokeRaw(owner.id)));
    return {
      result: { key: owner.id, since, why },
      about: { key: owner.id, since },
      alerts: [{ kind: 'owner-revoke', to: [...ALL], key: owner.id, since }],
      commit: (write) => keyEvent(ctx.store, ev, ctx.now, write, PASS),
    };
  },
});

// ── handover-lapse: the row of the admin log for a lapse (rule 14) ───────

// A lapse is worked out from the time and writes nothing by itself. The first command that
// sees a lapsed hand-over (or replacement) and may write sends this act, once: its record is
// the mark, and its row of the admin log is the row of the lapse (as review-late does it for
// a late review, door/cycles.mjs). It changes nothing else.
defineAct('handover-lapse', {
  log: 'handover',
  fields: ['handover'],
  by: 'person',
  admin: 'handover-lapse',
  run(ctx) {
    const id = idOut(ctx.payload.handover, 'record', 'the hand-over');
    const v = handoverOf(ctx.store, id, ctx.now);
    if (!v) fail('UNKNOWN', `there is no hand-over ${id} in this store`);
    if (ctx.who.id !== ctx.register.owner && !ctx.who.roles.includes('admin')) fail('NOT_ALLOWED', 'that a hand-over lapsed is written down by the owner key or an admin');
    if (v.state !== 'lapsed') fail('USAGE', `this ${v.what === 'owner' ? 'hand-over' : 'replacement of the spare'} is ${v.state}; it did not lapse`);
    if (v.lapseTold) fail('STALE', 'that this hand-over lapsed was written down already');
    return {
      result: { handover: id, what: v.what, state: 'lapsed', lapsed: v.ended ? null : v.lapses },
      about: { handover: id, what: v.what, key: v.key, lapsed: v.ended ? null : v.lapses, ended: Boolean(v.ended) },
      alerts: [{ kind: 'handover-lapse', to: [...ALL], handover: id }],
    };
  },
});

// ── Notices: a stop and an acceptance, for those who started it ────────

// The approval notices read only "approval-decide" records, and a hand-over is never decided
// by one: it is stopped or taken. So the persons who started a hand-over (or a replacement
// of the spare) are told here, as a "to know" notice, when another person stopped it or
// took it. Ids and words only.
registerNoticeSource('handover', (store, person, now) => {
  const register = registerOf(store);
  const out = [];
  for (const v of handoversOf(store, now)) {
    if (!v.by.some((id) => register.personOf(id) === person)) continue;
    const end = v.stopped ? { what: 'handover-stopped', ...v.stopped } : v.accepted ? { what: 'handover-accepted', ...v.accepted } : null;
    if (!end) continue;
    const by = register.personOf(end.key);
    if (by === person) continue;
    out.push({ id: noticeId(end.what, v.id), kind: 'to-know', what: end.what, name: v.id, date: end.at, ask: by ? [by] : [], point: boardPoint(person, v.id) });
  }
  return out;
});

// ── Asks ─────────────────────────────────────────────────────────────────────

// Who watches the hand-overs: the owner key, an admin, the auditor. The holder of the new
// key of a hand-over sees that one. (The spare key reads nothing: it sends no ask.)
const watches = (ctx) => ctx.who.id === ctx.register.owner || ctx.who.roles.includes('admin') || ctx.who.roles.includes('auditor');
const pointOf = (v) => ({ kind: 'handover', id: v.id });

defineAsk('handover.list', {
  by: 'person',
  run(ctx, args) {
    const all = args.all === true;
    const watcher = watches(ctx);
    let list = handoversOf(ctx.store, ctx.now);
    if (!watcher) list = list.filter((v) => v.key === ctx.who.id);
    if (!all) list = list.filter(isOpen);
    const points = list.map((v) => ({ v, point: pointOf(v) }));
    const kept = new Set(ctx.filter(points.map((x) => x.point)));
    return { spare: watcher ? spareOf(ctx.store) : null, handovers: points.filter((x) => kept.has(x.point)).map((x) => x.v) };
  },
});

defineAsk('handover.show', {
  by: 'person',
  run(ctx, args) {
    const id = idOut(args.handover, 'record', 'the hand-over');
    const v = handoverOf(ctx.store, id, ctx.now);
    if (!v || (!watches(ctx) && v.key !== ctx.who.id)) fail('UNKNOWN', `there is no hand-over ${id} for you`);
    ctx.read(pointOf(v));
    return { ...v, start: v.what === 'owner' ? startOf(ctx.store, id) : null };
  },
});
