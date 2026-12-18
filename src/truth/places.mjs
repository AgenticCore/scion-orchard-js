// THE TEAM PLACES OF A PLAYBOOK. This file reads and judges;
// the door writes the records (door/places.mjs).
//
// The team of a Playbook is the builder whose Playbook it is, the AI actors that work with
// that builder in each phase, and the other builders that builder works with. Each of them
// is a TEAM PLACE of the file team.md of the Playbook (truth/playbooks.mjs says the layout):
// it names a persona and says whether a builder or an AI actor fills it. The company puts
// its own registered builder, or its own registered AI actor, into each place.
//
// The records, in the log "playbooks" (each the signed request itself):
//   place-fill   { name, place, person, actor, why }
//        name: the Playbook; place: the team place. A builder place names `person` (the
//        person word of a registered builder); an AI actor place names `actor` (the 33-byte
//        key id of an actor of the actor register). Exactly one of the two.
//   place-clear  { name, place, why }     the place is empty again
//
// A filling belongs to the Playbook, not to one version of it: a new version that keeps a
// place keeps who fills it. The places themselves are read from the newest published
// version (or from the version asked for: a run reads the places of ITS version).
//
// WHETHER A PLACE IS FILLED IS WORKED OUT WHEN IT IS ASKED, never written by a timer:
//   a builder place   is filled while the builder named is a builder who is switched on
//   an AI actor place is filled while the actor named is in the actor register, can act
//                     (truth/actors.mjs, actorFault), and is an actor OF THE BUILDER WHO FILLS
//                     THE BUILDER PLACE BEHIND IT (the key "of"). When that
//                     builder place is empty or gets another builder, the actor place is
//                     empty again, and says why.
// An empty place is on THE LIST OF PLACES TO FILL (emptyPlaces; the ask places.empty and the
// HR view show it), for the owner of the Playbook, or the manager it waits for.
//
// WHAT THE RUNS READ:
//   fillingsOf(store, name, now, n?)   every place of a version with who fills it
//   placesReady(store, name, now, n?)  { ready, empty: [rows] }: may a run start?
//   holderOfPlace(store, name, place, now, n?) -> { person, actor } | null
//        for a builder place: the builder (actor null); for an actor place: the actor's key
//        id and the builder behind it

import { actorFault, actorOf } from './actors.mjs';
import { ledgerMemory, safeId } from './ledger.mjs';
import { builderOf } from './people.mjs';
import { PART_NAME, PLAYBOOKS_LOG, definitionOf, isPlaybookName, playbooksOf } from './playbooks.mjs';

export const PLACES_FORMAT = 1;

const fresh = () => ({ fills: new Map(), events: [] });

function apply(state, e) {
  if (e.kind !== 'place-fill' && e.kind !== 'place-clear') return;
  const p = e.payload;
  if (!isPlaybookName(p.name) || typeof p.place !== 'string' || !PART_NAME.test(p.place)) return;
  if (!state.fills.has(p.name)) state.fills.set(p.name, new Map());
  const mine = state.fills.get(p.name);
  if (e.kind === 'place-clear') {
    if (!mine.has(p.place)) return;
    mine.delete(p.place);
    state.events.push({ what: 'cleared', playbook: p.name, place: p.place, by: e.who, at: e.time, record: e.id });
    return;
  }
  const actor = safeId(p.actor, 'key');
  const person = !actor && typeof p.person === 'string' ? p.person : null;
  if (!actor && !person) return;
  mine.set(p.place, { person, actor, by: e.who, at: e.time, record: e.id });
  state.events.push({ what: 'filled', playbook: p.name, place: p.place, person, actor, by: e.who, at: e.time, record: e.id });
}

const stateOf = ledgerMemory(PLAYBOOKS_LOG, fresh, apply);

// What the records say fills a place, whether or not it still counts: { person, actor, by,
// at, record } or null.
export function recordedFilling(store, name, place) {
  const mine = stateOf(store).fills.get(name);
  const f = mine ? mine.get(place) : null;
  return f ? { ...f } : null;
}

// Every place of a version of a Playbook (without n: the newest), in the order of team.md:
//   { playbook, place, kind, persona, of, does, filled, person, actor, actorName, why,
//     by (key id), at, record }
// person: for a builder place the builder; for an actor place the builder behind the actor.
// why: when not filled, a word: 'not-filled' | 'no-builder' | 'switched-off' |
// 'not-registered' | 'actor-off' | 'builder-place-empty' | 'actor-of-another-builder'.
export function fillingsOf(store, name, now, n = null) {
  void now;
  const d = definitionOf(store, name, n);
  if (!d || !d.def) return [];
  const mine = stateOf(store).fills.get(name) || new Map();
  const rows = new Map();
  const row = (place, f) => ({ playbook: name, place: place.name, kind: place.kind, persona: place.persona, of: place.of, does: place.does, filled: false, person: null, actor: null, actorName: null, why: 'not-filled', by: f ? f.by : null, at: f ? f.at : null, record: f ? f.record : null });
  for (const place of d.def.places) {
    if (place.kind !== 'builder') continue;
    const f = mine.get(place.name) || null;
    const r = row(place, f);
    rows.set(place.name, r);
    if (!f || !f.person) continue;
    r.person = f.person;
    const b = builderOf(store, f.person);
    if (!b) r.why = 'no-builder';
    else if (b.off) r.why = 'switched-off';
    else {
      r.filled = true;
      r.why = null;
    }
  }
  for (const place of d.def.places) {
    if (place.kind !== 'actor') continue;
    const f = mine.get(place.name) || null;
    const r = row(place, f);
    rows.set(place.name, r);
    if (!f || !f.actor) continue;
    r.actor = f.actor;
    const a = actorOf(store, f.actor);
    const behind = rows.get(place.of);
    if (!a) r.why = 'not-registered';
    else {
      r.actorName = a.name;
      r.person = a.person;
      if (a.off || a.revoked || actorFault(store, f.actor)) r.why = 'actor-off';
      else if (!behind || !behind.filled) r.why = 'builder-place-empty';
      else if (a.person !== behind.person) r.why = 'actor-of-another-builder';
      else {
        r.filled = true;
        r.why = null;
      }
    }
  }
  return d.def.places.map((place) => rows.get(place.name)).filter(Boolean);
}

// May a run of this version start, as far as the places go?
export function placesReady(store, name, now, n = null) {
  const rows = fillingsOf(store, name, now, n);
  const empty = rows.filter((r) => !r.filled);
  return { ready: rows.length > 0 && empty.length === 0, empty, rows };
}

export function holderOfPlace(store, name, place, now, n = null) {
  const r = fillingsOf(store, name, now, n).find((x) => x.place === place);
  return r && r.filled ? { person: r.person, actor: r.actor } : null;
}

// THE LIST OF PLACES TO FILL: every empty place of the newest version of every
// Playbook that is not retired, with the person it waits for (`for`: the owner of the
// Playbook, else the manager the Playbook waits for, else null).
export function emptyPlaces(store, now) {
  const out = [];
  for (const pb of playbooksOf(store, now)) {
    if (pb.retired || !pb.newest) continue;
    for (const r of fillingsOf(store, pb.name, now)) {
      if (r.filled) continue;
      out.push({ playbook: pb.name, place: r.place, kind: r.kind, persona: r.persona, of: r.of, why: r.why, for: pb.owner || pb.manager || null, folder: pb.folder });
    }
  }
  return out;
}

// What happened to the places of a Playbook, oldest first.
export function placeEvents(store, name) {
  return stateOf(store).events.filter((e) => e.playbook === name).map((e) => ({ ...e }));
}
