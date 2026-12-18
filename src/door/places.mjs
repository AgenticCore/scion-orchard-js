// THE DOOR OF THE TEAM PLACES. truth/places.mjs says what a
// team place is and when it counts as filled; this file writes the records and answers the
// asks.
//
//   place-fill   { name, place, person, actor, why }
//        Who may fill a place: the owner of the Playbook; with no owner, the manager it
//        waits for; and, for an AI actor place, the builder who fills the builder place
//        behind it (they put in their own actor).
//        Refused:
//          a builder place named an AI actor               (a builder place is filled only
//                                                           by a registered builder)
//          a builder place named a person who is no registered builder, or is switched off
//          an AI actor place named a person                (only an actor of the register)
//          an AI actor place named a key that is not in the actor register, or cannot act
//          an AI actor place whose builder place is empty  (fill that one first)
//          an AI actor place named an actor of ANOTHER builder than the one who fills the
//          builder place behind it
//   place-clear  { name, place, why }     by the same people, and by the builder who fills
//        the place (for an actor place: the builder behind the actor)
//
//   places.list  { name, version }   the places of a Playbook with who fills each
//   places.empty { }                 THE LIST OF PLACES TO FILL: every empty place of every
//                                    Playbook the asker may read
// The same list is the part "places" of the HR view (door/people.mjs, addViewPart).

import { fail } from '../base/errors.mjs';
import { actorFault, actorOf } from '../truth/actors.mjs';
import { idOut } from '../truth/ledger.mjs';
import { builderOf, isPerson } from '../truth/people.mjs';
import { emptyPlaces, fillingsOf, recordedFilling } from '../truth/places.mjs';
import { PART_NAME, PLAYBOOKS_LOG, definitionOf, isPlaybookStore, placeOf, playbookOf, playbooksOf } from '../truth/playbooks.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { addViewPart } from './people.mjs';
import { folderPoint, inPlaybookStore, nameIn, needPlaybook } from './playbooks.mjs';

const none = (v) => v === undefined || v === null;

function reasonOf(ctx) {
  return none(ctx.payload.why) ? null : ctx.contentId(ctx.payload.why, 'the reason');
}

// The place of a request in the newest version of its Playbook.
function needPlace(ctx, pb) {
  const word = ctx.payload.place;
  if (typeof word !== 'string' || !PART_NAME.test(word)) fail('USAGE', 'a team place is named by a short word, such as researcher');
  const d = definitionOf(ctx.store, pb.name);
  const place = d ? placeOf(d.def, word) : null;
  if (!place) fail('UNKNOWN', `the Playbook "${pb.name}" has no team place "${word}" in its newest version (orchard teamplace list ${pb.name})`);
  return place;
}

// Who stands for the Playbook: its owner, or with no owner the manager it waits for.
const standsFor = (pb, person) => (pb.owner ? pb.owner === person : Boolean(pb.manager) && pb.manager === person);

defineAct('place-fill', {
  log: PLAYBOOKS_LOG,
  fields: ['name', 'place', 'person', 'actor', 'why'],
  by: 'builder',
  run(ctx) {
    const p = ctx.payload;
    const pb = needPlaybook(ctx);
    const place = needPlace(ctx, pb);
    const me = ctx.who.person;
    const rows = fillingsOf(ctx.store, pb.name, ctx.now);
    const behind = place.kind === 'actor' ? rows.find((r) => r.place === place.of) || null : null;
    const own = Boolean(behind && behind.filled && behind.person === me);
    if (!standsFor(pb, me) && !own) fail('NOT_ALLOWED', `a team place of the Playbook "${pb.name}" is filled by its owner${pb.owner ? ` (${pb.owner})` : pb.manager ? ` (it has none now: by ${pb.manager})` : ''}${place.kind === 'actor' ? `, and an AI actor place also by the builder of the place "${place.of}", with their own actor` : ''}`);
    let person = null;
    let actor = null;
    let actorName = null;
    if (place.kind === 'builder') {
      // A builder place: only a registered builder, never an AI actor.
      if (!none(p.actor)) fail('NOT_ALLOWED', `"${place.name}" is a builder place; a builder place is filled by a registered builder, never by an AI actor`);
      if (!isPerson(p.person)) fail('USAGE', 'a builder place is filled with the person word of a builder, such as p-7f3a9c21e0');
      const b = builderOf(ctx.store, p.person);
      if (!b) fail('UNKNOWN', `"${p.person}" is not a registered builder of this store; a place is filled only by a registered builder (orchard builder add)`);
      if (b.off) fail('NOT_ALLOWED', `the builder "${p.person}" is switched off`);
      person = p.person;
    } else {
      // An AI actor place: only an actor of the register, and only one of the builder who
      // fills the builder place behind it.
      if (none(p.actor)) fail('NOT_ALLOWED', `"${place.name}" is an AI actor place; it is filled by a registered AI actor, named by the id of its key (orchard actor list)`);
      actor = idOut(p.actor, 'key', 'the key of the AI actor');
      if (!none(p.person)) fail('USAGE', 'an AI actor place names the actor only; the builder behind it is the builder of its builder place');
      const a = actorOf(ctx.store, actor);
      if (!a) fail('UNKNOWN', `the key ${actor} is not an AI actor of the actor register of this store (orchard actor add); a place is filled only by a registered actor`);
      const fault = actorFault(ctx.store, actor);
      if (a.off || a.revoked || fault) fail('NOT_ALLOWED', `the AI actor "${a.name}" cannot act now${fault ? `: ${fault}` : ''}`);
      if (!behind || !behind.filled) fail('NOT_ALLOWED', `the AI actor place "${place.name}" works for the builder of the place "${place.of}", and that place is empty; fill it first (orchard teamplace fill ${pb.name} ${place.of} PERSON)`);
      if (a.person !== behind.person) fail('NOT_ALLOWED', `the AI actor "${a.name}" is an actor of the builder "${a.person}"; the place "${place.name}" takes only an actor of the allotted builder "${behind.person}" (the builder of the place "${place.of}")`);
      person = a.person;
      actorName = a.name;
    }
    const why = reasonOf(ctx);
    const left = rows.filter((r) => !r.filled && r.place !== place.name).map((r) => r.place);
    return { result: { name: pb.name, place: place.name, kind: place.kind, persona: place.persona, person, actor, actorName, empty: left, why } };
  },
});

defineAct('place-clear', {
  log: PLAYBOOKS_LOG,
  fields: ['name', 'place', 'why'],
  by: 'builder',
  run(ctx) {
    const pb = needPlaybook(ctx);
    const place = needPlace(ctx, pb);
    const me = ctx.who.person;
    const f = recordedFilling(ctx.store, pb.name, place.name);
    if (!f) fail('UNKNOWN', `the team place "${place.name}" of the Playbook "${pb.name}" is empty already`);
    const holder = f.actor ? (actorOf(ctx.store, f.actor) || { person: null }).person : f.person;
    if (!standsFor(pb, me) && holder !== me) fail('NOT_ALLOWED', `a team place of the Playbook "${pb.name}" is emptied by its owner${pb.owner ? ` (${pb.owner})` : pb.manager ? ` (it has none now: by ${pb.manager})` : ''}, or by the builder who fills it`);
    const why = reasonOf(ctx);
    return { result: { name: pb.name, place: place.name, kind: place.kind, was: { person: f.person, actor: f.actor }, why } };
  },
});

// ── Asks ─────────────────────────────────────────────────────────────────────

const rowOut = (r) => ({ playbook: r.playbook, place: r.place, kind: r.kind, persona: r.persona, of: r.of, does: r.does, filled: r.filled, person: r.person, actor: r.actor, actorName: r.actorName, why: r.why, at: r.at });

defineAsk('places.list', {
  run(ctx, args) {
    inPlaybookStore(ctx.store);
    const pb = playbookOf(ctx.store, nameIn(args.name), ctx.now);
    if (!pb) fail('UNKNOWN', `there is no Playbook "${args.name}" in this store (orchard playbook list)`);
    ctx.read(folderPoint(pb.folder));
    let n = null;
    if (!none(args.version)) {
      if (!Number.isSafeInteger(args.version) || args.version < 1 || args.version > pb.newest) fail('UNKNOWN', `the Playbook "${pb.name}" has the versions 1 to ${pb.newest}`);
      n = args.version;
    }
    const rows = fillingsOf(ctx.store, pb.name, ctx.now, n).map(rowOut);
    return { name: pb.name, version: n ?? pb.newest, owner: pb.owner, retired: Boolean(pb.retired), rows, empty: rows.filter((r) => !r.filled).length };
  },
});

// The empty places of the Playbooks the asker may read (the one read check, on the folder
// of each Playbook, before anything is counted).
function emptyFor(ctx) {
  const all = playbooksOf(ctx.store, ctx.now);
  const kept = new Set(ctx.filter(all.map((pb) => folderPoint(pb.folder))).map((pt) => pt.id));
  return emptyPlaces(ctx.store, ctx.now).filter((r) => kept.has(r.folder));
}

const emptyOut = (r) => ({ playbook: r.playbook, place: r.place, kind: r.kind, persona: r.persona, of: r.of, why: r.why, for: r.for });

defineAsk('places.empty', {
  run(ctx) {
    if (!isPlaybookStore(ctx.store)) return { store: false, rows: [] };
    return { store: true, rows: emptyFor(ctx).map(emptyOut) };
  },
});

// The HR view: the empty team places, as facts. A manager sees the places that wait
// for a builder of their line; HR and the owner see all.
addViewPart('hr.view', 'places', (ctx, scope) => {
  if (!isPlaybookStore(ctx.store)) return [];
  const rows = emptyPlaces(ctx.store, ctx.now).filter((r) => (!scope.only || r.for === scope.only) && (scope.whole || (r.for !== null && (r.for === ctx.person || scope.mine(r.for)))));
  const pointOf = (r) => ({ kind: 'tree', id: r.for || 'nobody' });
  const kept = new Set(ctx.filter(rows.map(pointOf)).map((pt) => pt.id));
  return rows.filter((r) => kept.has(pointOf(r).id)).map(emptyOut);
});
