// AI actors: the register, the grants and the read rule of the grant. The state is worked out in truth/actors.mjs (log "actors"); the
// review of a registration in truth/cycles.mjs (the kind "actors"); both together in
// truth/offers.mjs (actorStanding).
//
// Acts (log "actors"):
//   actor-define { name, why }   an actor definition ("researcher"): the owner or an admin.
//                 One definition gives each builder an own actor; they share nothing.
//   actor-add    { key, def, why }   a builder registers a key of the kind "actor" whose
//                 person they are (the key register says who answers for it, and nothing
//                 changes that) as their own actor of that definition. One actor of a
//                 definition for one builder.
//   actor-off    { actor, why }   its builder, the owner or an admin switches it off. It
//                 stays off: a new actor is a new key.
//   grant-give   { actor, until, scope, item }   the builder behind the actor, with their own
//                 key. until: at most actors.grant_minutes from the signing. scope: null (all
//                 the builder reaches) or { folders, points }: it can only narrow, and each
//                 folder must be one the builder reads now. item: the item the grant is for.
//                 A new grant ends the grant before it.
//   grant-end    { grant }   the builder, the owner or an admin; the actor reads nothing
//                 from that moment
// The key of an AI actor or of a machine sends none of them (defineAct: by person, by builder).
//
// Asks:
//   actor.list   your own actors (every actor for the owner, an admin, the auditor)
//   actor.show   one actor: its builder, its state, its grants, its side line
//   grant.list   the grants of your actors
//   grant.check  { path }   may the asking key read this path now? For the key of an AI
//                actor this asks the grant and then the builder; the read is logged with
//                both names
//
// THE READ RULE "actor-grant" (order 11, before the rule "actor" of door/rights.mjs at 12):
//   the key of an AI actor that is not in the actor register, is switched off (also: its
//   builder left), or is paused by a late review of its registration, reads nothing;
//   with no live grant it reads nothing;
//   with a grant it reads only inside the scope of the grant;
//   and inside the scope nothing is opened here: the rule "actor" then judges the builder,
//   so an actor never reaches more than its builder.
// Every row of the access log names both: the actor's key and the builder (door/reading.mjs).
//
// A registration that is paused: the builder is shown whom to ask, in the refusal itself, in
// "actor list" and "actor show", and as a notice on their board (the source "actors").

import { fail } from '../base/errors.mjs';
import { SCOPE_POINT, MAX_SCOPE, actorDef, actorLine, actorDefs, actorOf, actorsFor, actorsOf, grantOf, grantsOf, isActorName, liveGrant, scopeCovers } from '../truth/actors.mjs';
import { boardPoint } from '../truth/board.mjs';
import { actorReviewOf } from '../truth/cycles.mjs';
import { itemOf } from '../truth/items.mjs';
import { idOut } from '../truth/ledger.mjs';
import { noticeId, registerNoticeSource } from '../truth/notices.mjs';
import { actorStanding } from '../truth/offers.mjs';
import { pathIn } from '../truth/rights.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { addRule, howRead } from './reading.mjs';

const MIN_REASON = 3;
const MINUTE = 60000;
const none = (v) => v === undefined || v === null;

const isOwner = (ctx) => ctx.who.id === ctx.register.owner;
const isAdmin = (ctx) => ctx.who.kind === 'person' && ctx.who.roles.includes('admin');
const onTop = (ctx) => isOwner(ctx) || isAdmin(ctx) || (ctx.who.kind === 'person' && ctx.who.roles.includes('auditor'));

function reasonOf(ctx, bytes, what, need) {
  if (none(bytes)) {
    if (need) fail('NEEDS_REASON', `${what} is needed`);
    return null;
  }
  const id = ctx.contentId(bytes, what);
  if (need && [...(ctx.textOf(id) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `${what} is needed, in at least ${MIN_REASON} characters`);
  return id;
}

// The actor a payload names, when it is the signer's own.
function ownActor(ctx, bytes) {
  const id = idOut(bytes, 'key', 'the AI actor');
  const a = actorOf(ctx.store, id);
  if (!a) fail('UNKNOWN', `there is no AI actor ${id} in the actor register (orchard actor list)`);
  if (a.person !== ctx.who.person) fail('NOT_ALLOWED', 'this is the AI actor of another builder; only the builder behind an actor does this');
  return a;
}

// ── The read rule of the grant ───────────────────────────────────────────────

addRule(
  'actor-grant',
  (ctx, point) => {
    if (ctx.who.kind !== 'actor') return null;
    const s = actorStanding(ctx.store, ctx.who.id, ctx.now);
    if (!s.ok) return { deny: s.why };
    const grant = liveGrant(ctx.store, ctx.who.id, ctx.now);
    if (!grant) return { deny: 'this AI actor has no live grant from the builder behind it; an AI actor has no access of its own' };
    if (!scopeCovers(grant, point)) return { deny: 'this lies outside the grant of this AI actor' };
    return null; // inside the grant: the rule "actor" judges the builder next
  },
  11,
);

// ── actor-define, actor-add, actor-off ───────────────────────────────────────

defineAct('actor-define', {
  log: 'actors',
  fields: ['name', 'why'],
  by: 'person',
  run(ctx) {
    const p = ctx.payload;
    if (!isOwner(ctx) && !isAdmin(ctx)) fail('NOT_ALLOWED', 'an actor definition is made by the owner or an admin');
    if (!isActorName(p.name)) fail('USAGE', 'the name of an actor definition is a short word: small letters, digits and dashes, at most 40 (such as researcher)');
    if (actorDef(ctx.store, p.name)) fail('EXISTS', `there is an actor definition "${p.name}" already`);
    const why = reasonOf(ctx, p.why, 'the reason', false);
    return { result: { name: p.name, why } };
  },
});

defineAct('actor-add', {
  log: 'actors',
  fields: ['key', 'def', 'why'],
  by: 'builder',
  run(ctx) {
    const p = ctx.payload;
    const id = idOut(p.key, 'key', 'the key of the AI actor');
    const key = ctx.register.get(id);
    if (!key) fail('UNKNOWN', `the key ${id} is not registered in this store; the owner, or an admin together with you, registers it first: orchard key add --kind actor --person ${ctx.who.person}`);
    if (key.revoked) fail('NOT_ALLOWED', `the key ${id} was revoked; a revoked key is never an actor again`);
    if (key.kind !== 'actor') fail('NOT_ALLOWED', `the key ${id} is the key of a ${key.kind}; an AI actor has a key of the kind actor, a key of its own`);
    // Exactly one builder behind an actor: the person of its key, who signs this themselves.
    if (key.person !== ctx.who.person) fail('NOT_ALLOWED', `the key ${id} answers to ${key.person}; the builder behind an AI actor registers it themselves`);
    if (!isActorName(p.def) || !actorDef(ctx.store, p.def)) fail('UNKNOWN', `there is no actor definition "${String(p.def).slice(0, 40)}"; the owner or an admin makes one (orchard actor define)`);
    if (actorOf(ctx.store, id)) fail('EXISTS', 'this key is in the actor register already');
    const twin = actorsFor(ctx.store, ctx.who.person).find((a) => a.def === p.def && !a.off && !a.revoked);
    if (twin) fail('EXISTS', `you have an actor "${p.def}" already (${twin.id}); one definition gives each builder one actor`);
    const why = reasonOf(ctx, p.why, 'the reason', false);
    return { result: { actor: id, name: p.def, person: key.person, line: actorLine(key.person, p.def), why } };
  },
});

defineAct('actor-off', {
  log: 'actors',
  fields: ['actor', 'why'],
  by: 'person',
  run(ctx) {
    const id = idOut(ctx.payload.actor, 'key', 'the AI actor');
    const a = actorOf(ctx.store, id);
    if (!a) fail('UNKNOWN', `there is no AI actor ${id} in the actor register`);
    if (a.off) fail('STALE', 'this AI actor is switched off already');
    if (a.person !== ctx.who.person && !isOwner(ctx) && !isAdmin(ctx)) fail('NOT_ALLOWED', 'an AI actor is switched off by the builder behind it, the owner or an admin');
    if (ctx.builder && ctx.builder.off) fail('NOT_ALLOWED', 'this builder is switched off');
    const why = reasonOf(ctx, ctx.payload.why, 'the reason', true);
    return { result: { actor: id, name: a.name, person: a.person, why } };
  },
});

// ── grant-give, grant-end ────────────────────────────────────────────────────

// The scope of a grant in its one form, or null for "everything the builder reaches". It can
// only narrow: every folder must be one the builder reads now (and what the builder may read
// inside it is still judged at every read, by the rule "actor").
function scopeIn(ctx, v) {
  if (none(v)) return null;
  if (typeof v !== 'object' || Array.isArray(v) || v instanceof Uint8Array || Object.keys(v).some((k) => k !== 'folders' && k !== 'points')) fail('USAGE', 'the scope of a grant is { folders: [paths], points: ["kind:id"] }, or nothing for everything you reach');
  const folders = none(v.folders) ? [] : v.folders;
  const points = none(v.points) ? [] : v.points;
  if (!Array.isArray(folders) || !Array.isArray(points)) fail('USAGE', 'the folders and the points of a scope are lists');
  if (!folders.length && !points.length) fail('USAGE', 'a scope names at least one folder or point; leave it out for everything you reach');
  if (folders.length + points.length > MAX_SCOPE) fail('TOO_BIG', `a scope names at most ${MAX_SCOPE} folders and points`);
  if (new Set(folders).size !== folders.length || new Set(points).size !== points.length) fail('USAGE', 'a scope names each folder and point once');
  for (const f of folders) {
    if (pathIn(f, 'a folder of the scope') !== f) fail('USAGE', `"${String(f).slice(0, 80)}" is not a path in its plain form (docs, src/app)`);
    const r = howRead(ctx.store, ctx.who.person, { kind: 'folder', id: f }, ctx.now);
    if (!r.via) fail('NOT_ALLOWED', `you do not read "${f}" yourself, so your AI actor cannot be given it: a grant is never more than its builder reaches`);
  }
  for (const pt of points) if (typeof pt !== 'string' || !SCOPE_POINT.test(pt)) fail('USAGE', 'a point of a scope is "kind:id", such as item:r_…');
  return { folders: [...folders], points: [...points] };
}

defineAct('grant-give', {
  log: 'actors',
  fields: ['actor', 'until', 'scope', 'item'],
  by: 'builder',
  run(ctx) {
    const p = ctx.payload;
    const a = ownActor(ctx, p.actor);
    const s = actorStanding(ctx.store, a.id, ctx.now);
    if (!s.ok) fail('NOT_ALLOWED', `no grant is given: ${s.why}`);
    const most = ctx.rules['actors.grant_minutes'];
    if (!Number.isSafeInteger(p.until) || p.until <= ctx.now) fail('USAGE', 'a grant ends at a time after now');
    if (p.until > p.at + most * MINUTE) fail('USAGE', `a grant is short-lived: at most ${most} minutes (the setting actors.grant_minutes)`);
    const scope = scopeIn(ctx, p.scope);
    let item = null;
    if (!none(p.item)) {
      item = idOut(p.item, 'record', 'the item');
      const v = itemOf(ctx.store, item, ctx.now);
      if (!v) fail('UNKNOWN', `there is no item ${item}`);
      if (v.holder.receiver !== ctx.who.person && v.holder.giver !== ctx.who.person) fail('NOT_ALLOWED', 'a grant is given for an item you hold or gave');
    }
    const before = liveGrant(ctx.store, a.id, ctx.now);
    return { result: { grant: ctx.id, actor: a.id, name: a.name, until: p.until, scope, item, ended: before ? before.id : null } };
  },
});

defineAct('grant-end', {
  log: 'actors',
  fields: ['grant'],
  by: 'person',
  run(ctx) {
    const id = idOut(ctx.payload.grant, 'record', 'the grant');
    const g = grantOf(ctx.store, id, ctx.now);
    if (!g) fail('UNKNOWN', `there is no grant ${id}`);
    const a = actorOf(ctx.store, g.actor);
    if ((!a || a.person !== ctx.who.person) && !isOwner(ctx) && !isAdmin(ctx)) fail('NOT_ALLOWED', 'a grant is ended by the builder who gave it, the owner or an admin');
    if (!g.live) fail('STALE', g.ended ? 'this grant was ended already' : 'this grant ran out already');
    return { result: { grant: id, actor: g.actor } };
  },
});

// ── A paused registration: the builder is shown whom to ask ──────────────────

registerNoticeSource('actors', (store, person, now) => {
  const out = [];
  for (const a of actorsFor(store, person)) {
    if (a.off || a.revoked) continue;
    const r = actorReviewOf(store, a.id, now);
    if (!r.paused || !Number.isSafeInteger(r.pausedAt)) continue;
    out.push({ id: noticeId('actor-paused', `${a.id}:${r.review}`), kind: 'to-know', what: 'actor-paused', name: a.id, date: r.pausedAt, ask: r.reviewer ? [r.reviewer] : [], point: boardPoint(person, a.id) });
  }
  return out;
});

// ── Asks ─────────────────────────────────────────────────────────────────────

function actorOut(store, a, now) {
  const s = actorStanding(store, a.id, now);
  const review = a.off || a.revoked ? null : actorReviewOf(store, a.id, now);
  const g = liveGrant(store, a.id, now);
  return {
    id: a.id,
    name: a.name,
    person: a.person,
    line: a.line,
    since: a.since,
    state: s.ok ? 'on' : s.paused ? 'paused' : 'off',
    why: s.why,
    ask: s.ask,
    off: a.off ? { at: a.off.at, why: a.off.why } : null,
    review: review ? { id: review.review, reviewer: review.reviewer } : null,
    grant: g ? grantRow(g) : null,
  };
}

const grantRow = (g) => ({ id: g.id, actor: g.actor, from: g.from, until: g.until, folders: g.folders, points: g.points, item: g.item, live: g.live, ended: g.ended ? { at: g.ended.at, replaced: g.ended.replaced } : null });

// The actors the asker may see: their own; with all, every actor (the owner, an admin, the
// auditor). Each passes the one read check as a thing of its builder.
function visible(ctx, all) {
  if (all && !onTop(ctx)) fail('NOT_ALLOWED', 'every AI actor is listed for the owner, an admin and the auditor; you see your own');
  const list = all ? actorsOf(ctx.store) : actorsFor(ctx.store, ctx.person);
  const points = list.map((a) => ({ a, point: all ? { kind: 'access', id: `actor-${a.id}` } : { kind: 'board', id: a.id, owner: ctx.person } }));
  const kept = new Set(ctx.filter(points.map((x) => x.point)));
  return points.filter((x) => kept.has(x.point)).map((x) => x.a);
}

defineAsk('actor.list', {
  by: 'person',
  run(ctx, args) {
    const all = args.all === true;
    return { all, definitions: actorDefs(ctx.store).map((d) => ({ name: d.name, at: d.at })), actors: visible(ctx, all).map((a) => actorOut(ctx.store, a, ctx.now)) };
  },
});

defineAsk('actor.show', {
  by: 'person',
  run(ctx, args) {
    const id = idOut(args.actor, 'key', 'the AI actor');
    const a = actorOf(ctx.store, id);
    if (!a) fail('UNKNOWN', `there is no AI actor ${id} in the actor register`);
    if (a.person === ctx.person) ctx.read({ kind: 'board', id: a.id, owner: ctx.person });
    else if (onTop(ctx)) ctx.read({ kind: 'access', id: `actor-${a.id}` });
    else fail('NOT_ALLOWED', 'you see your own AI actors; the owner, an admin and the auditor see every actor');
    const grants = grantsOf(ctx.store, a.id, ctx.now);
    return { ...actorOut(ctx.store, a, ctx.now), grants: grants.slice(-20).map(grantRow), minutes: ctx.rules['actors.grant_minutes'] };
  },
});

defineAsk('grant.list', {
  by: 'person',
  run(ctx, args) {
    const all = args.all === true;
    const out = [];
    for (const a of visible(ctx, all)) for (const g of grantsOf(ctx.store, a.id, ctx.now)) if (g.live || args.ended === true) out.push({ ...grantRow(g), name: a.name, person: a.person });
    return { all, grants: out.sort((x, y) => x.from - y.from) };
  },
});

defineAsk('grant.check', {
  by: 'any',
  run(ctx, args) {
    if (typeof args.path !== 'string') fail('USAGE', 'name a folder (docs/) or a file (docs/plan.md)');
    const path = pathIn(args.path, 'the path');
    const point = { kind: args.path.endsWith('/') ? 'folder' : 'file', id: path };
    const grant = ctx.who.kind === 'actor' ? liveGrant(ctx.store, ctx.who.id, ctx.now) : null;
    // The one read check: a refusal is written into the access log and told with its reason.
    const out = ctx.read(point);
    return { path, point: point.kind, via: out.via, actor: ctx.who.kind === 'actor' ? ctx.who.id : null, person: ctx.person, grant: grant ? grant.id : null, until: grant ? grant.until : null };
  },
});
