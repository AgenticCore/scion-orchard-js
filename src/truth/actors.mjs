// AI actors: the register and the grants.
// This file only reads: the door writes the records (door/actors.mjs).
//
// An AI actor is a key of the kind "actor" in the key register; its "person" there is the
// builder behind it (its sponsor), exactly one, and nothing changes that. The key alone is
// not an actor yet: it enters THE ACTOR REGISTER with the record actor-add, under an actor
// definition (a word such as "researcher"). One definition gives each builder an own actor:
// the actors of two builders made from the same definition share nothing.
//
// An actor has NO ACCESS OF ITS OWN. What it may reach comes from a GRANT of its builder:
// short-lived (the setting actors.grant_minutes), and it can only narrow: the whole reach of
// the builder, or only some folders and points of it. With no live grant the actor reads
// nothing and offers nothing. One actor has at most one live grant: a new grant ends the
// one before it (a session that starts again gets a new grant, and the old one is refused).
// A scheduled run carries a grant like every other run: there is no way to act without one.
//
// The records of the log "actors" (each the signed request itself, truth/ledger.mjs):
//   actor-define { name, why }                 an actor definition; the owner or an admin
//   actor-add    { key, def, why }             the builder behind the key registers it as
//                                              their own actor of that definition
//   actor-off    { actor, why }                switched off: by its builder, the owner or an admin
//   grant-give   { actor, until, scope, item } by the builder. scope: null (everything the
//                                              builder reaches) or { folders: [paths],
//                                              points: ['kind:id'] }; item: the item this
//                                              grant is for (the piece of work), or null
//   grant-end    { grant }                     by the builder, the owner or an admin
// (key, actor: a 33-byte key id; grant, item: a 33-byte record id; why: a content id.)
//
// SWITCHED OFF WHEN THE SPONSOR LEAVES: nothing is written for that. An actor whose builder
// has no builder record any more, or is switched off, is off when it is asked (actorFault).
// The regular review of a registration and its pause are worked out in truth/cycles.mjs
// (the kind "actors"); truth/offers.mjs puts both together (actorStanding).
//
// THE ACTOR'S OWN SIDE LINE: actor/<person word>/<actor name>. Its edits are
// saved there and nowhere else without its builder's signature (door/door.mjs, routeOf).

import { isWord, ledgerMemory, safeId } from './ledger.mjs';
import { builderOf } from './people.mjs';
import { registerOf } from './registry.mjs';
import { covers } from './rights.mjs';

export const ACTORS_LOG = 'actors';
// The name of a definition is one part of a line name and a short word.
export const ACTOR_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const MAX_SCOPE = 50;
// The kinds of point a grant may name one by one (beside folders).
export const SCOPE_POINT = /^[a-z][a-z0-9-]{0,29}:.{1,200}$/;

export const actorLine = (person, name) => `actor/${person}/${name}`;

// ── The fold ─────────────────────────────────────────────────────────────────

const fresh = () => ({ defs: new Map(), actors: new Map(), grants: new Map(), byActor: new Map() });

function scopeOf(v) {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) return { folders: null, points: [] };
  const folders = Array.isArray(v.folders) ? v.folders.filter((f) => typeof f === 'string' && f) : [];
  const points = Array.isArray(v.points) ? v.points.filter((p) => typeof p === 'string' && SCOPE_POINT.test(p)) : [];
  return { folders, points };
}

function apply(s, e) {
  const p = e.payload;
  if (e.kind === 'actor-define') {
    if (typeof p.name === 'string' && ACTOR_NAME.test(p.name) && !s.defs.has(p.name)) s.defs.set(p.name, { name: p.name, id: e.id, at: e.time, by: e.who, why: safeId(p.why, 'content') });
  } else if (e.kind === 'actor-add') {
    const key = safeId(p.key, 'key');
    if (!key || s.actors.has(key) || typeof p.def !== 'string' || !s.defs.has(p.def)) return;
    s.actors.set(key, { id: key, def: p.def, name: p.def, record: e.id, since: e.time, by: e.who, why: safeId(p.why, 'content'), off: null });
  } else if (e.kind === 'actor-off') {
    const a = s.actors.get(safeId(p.actor, 'key'));
    if (a && !a.off) a.off = { at: e.time, by: e.who, why: safeId(p.why, 'content'), record: e.id };
  } else if (e.kind === 'grant-give') {
    const actor = safeId(p.actor, 'key');
    if (!actor || !s.actors.has(actor) || !Number.isSafeInteger(p.until) || p.until <= e.time) return;
    const list = s.byActor.get(actor) || [];
    // One live grant for one actor: the one before ends at this moment.
    for (const g of list) if (!g.ended && g.until > e.time) g.ended = { at: e.time, by: e.who, replaced: e.id };
    const g = { id: e.id, actor, from: e.time, until: p.until, ...scopeOf(p.scope), item: safeId(p.item, 'record'), by: e.who, ended: null };
    s.grants.set(e.id, g);
    list.push(g);
    s.byActor.set(actor, list);
  } else if (e.kind === 'grant-end') {
    const g = s.grants.get(safeId(p.grant, 'record'));
    if (g && !g.ended) g.ended = { at: e.time, by: e.who, replaced: null };
  }
}

const stateOf = ledgerMemory(ACTORS_LOG, fresh, apply);

// ── The register ─────────────────────────────────────────────────────────────

export function actorDefs(store) {
  return [...stateOf(store).defs.values()].map((d) => ({ ...d }));
}

export const actorDef = (store, name) => {
  const d = typeof name === 'string' ? stateOf(store).defs.get(name) : null;
  return d ? { ...d } : null;
};

// An actor as it is handed out: with the builder behind it (the person of its key) and its
// own side line.
function shown(store, a) {
  const key = registerOf(store).get(a.id);
  const person = key ? key.person : null;
  return { id: a.id, def: a.def, name: a.name, person, line: person ? actorLine(person, a.name) : null, record: a.record, since: a.since, off: a.off ? { ...a.off } : null, revoked: Boolean(!key || key.revoked) };
}

export function actorOf(store, keyId) {
  const a = typeof keyId === 'string' ? stateOf(store).actors.get(keyId) : null;
  return a ? shown(store, a) : null;
}

export function actorsOf(store) {
  return [...stateOf(store).actors.values()].map((a) => shown(store, a));
}

export const actorsFor = (store, person) => actorsOf(store).filter((a) => a.person === person);

// Why this key cannot act as an AI actor now, in words; null when it can (the review of its
// registration is not looked at here: truth/offers.mjs, actorStanding).
export function actorFault(store, keyId) {
  const key = registerOf(store).get(keyId);
  if (!key) return 'this key is not registered in this store';
  if (key.revoked) return 'this key was revoked';
  if (key.kind !== 'actor') return 'this key is not the key of an AI actor';
  const a = stateOf(store).actors.get(keyId);
  if (!a) return 'this key is not in the actor register; the builder behind it registers it first (orchard actor add)';
  if (a.off) return 'this AI actor was switched off';
  const b = builderOf(store, key.person);
  if (!b || b.off) return 'the builder behind this AI actor left or is switched off, so the actor is switched off too';
  return null;
}

// ── The grants ───────────────────────────────────────────────────────────────

const liveAt = (g, t) => g.from <= t && t < g.until && (!g.ended || t < g.ended.at);

function grantOut(g, now) {
  return {
    id: g.id,
    actor: g.actor,
    from: g.from,
    until: g.until,
    folders: g.folders ? [...g.folders] : null,
    points: [...g.points],
    item: g.item,
    by: g.by,
    ended: g.ended ? { ...g.ended } : null,
    live: Number.isSafeInteger(now) ? liveAt(g, now) : false,
  };
}

export function grantOf(store, id, now) {
  const g = typeof id === 'string' ? stateOf(store).grants.get(id) : null;
  return g ? grantOut(g, now) : null;
}

// The grants of one actor, oldest first.
export function grantsOf(store, actor, now) {
  return (stateOf(store).byActor.get(actor) || []).map((g) => grantOut(g, now));
}

// The grant of this actor that was live at the time t (now, or the time a change was
// offered), or null.
export function grantAt(store, actor, t) {
  if (!Number.isSafeInteger(t)) return null;
  const list = stateOf(store).byActor.get(actor) || [];
  for (let i = list.length - 1; i >= 0; i--) if (liveAt(list[i], t)) return grantOut(list[i], t);
  return null;
}

export const liveGrant = (store, actor, now) => grantAt(store, actor, now);

// Is this path inside the grant? A grant with no list of folders reaches everything its
// builder reaches.
export function pathInScope(grant, path) {
  if (!grant) return false;
  if (grant.folders === null) return true;
  return typeof path === 'string' && grant.folders.some((f) => covers(f, path));
}

// Is this point of the one read check inside the grant? A folder, a file, and anything that
// stands at a path (a content, a node) by its path; any other point only when the grant names
// it ("kind:id").
export function scopeCovers(grant, point) {
  if (!grant) return false;
  if (grant.folders === null) return true;
  if (!point || typeof point.kind !== 'string') return false;
  if (grant.points.includes(`${point.kind}:${String(point.id ?? '')}`)) return true;
  const path = (point.kind === 'folder' || point.kind === 'file') && typeof point.id === 'string' ? point.id : typeof point.folder === 'string' ? point.folder : null;
  return path !== null && grant.folders.some((f) => covers(f, path));
}

export const isActorName = (v) => typeof v === 'string' && ACTOR_NAME.test(v) && isWord(v);
