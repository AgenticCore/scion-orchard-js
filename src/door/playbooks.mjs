// THE DOOR OF THE PLAYBOOKS. truth/playbooks.mjs
// says what a Playbook is, the layout of its folder, the blocking rules and the records;
// this file writes the records and answers the asks. The team places: door/places.mjs.
//
// POINT BY POINT, AND THE FUNCTION THAT HOLDS EACH:
//
//   1. Only a person can own a Playbook: a builder who is switched on and may read the
//      Playbook store. An AI actor can never own one or be offered one.
//        whyNotOwner (truth/playbooks.mjs): asked by the act playbook-publish for the first
//        owner (firstOwner), by the act playbook-owner-set for the named person (newOwner),
//        and again when the hand-over is decided (the subject "playbook-owner", decide).
//        The key of an AI actor: every act here is `by: 'builder'` or `by: 'person'`
//        (door/acts.mjs refuses the key of an actor or a machine), and newOwner refuses a
//        key of the kind actor that is named as the new owner.
//   2. Hand-over by the owner: an approval record that only the named person decides;
//      ownership moves when they say yes; no second person; the reviewers stay.
//        the act playbook-owner-set with the route "owner" (ownerSet); the decision is the
//        act approval-decide (door/approvals.mjs) on the subject "playbook-owner"; the state
//        moves the owner when the yes is in the log (truth/playbooks.mjs, fold), and the
//        fold never touches the reviewers.
//   3. When an owner is switched off, their manager is the owner of each of their
//      Playbooks; it is logged and shows on the manager's To-do board; if the manager cannot
//      read the Playbook, or there is none, the Playbook has no owner and is on the list of
//      gaps.
//        ownerV (truth/playbooks.mjs): worked out when it is asked, from the record
//        builder-off of the log "people" (that record is the log row; the same way the open
//        items of a leaver go to their manager, truth/items.mjs holderOf). The notice source
//        "playbooks" below puts it on the manager's board; ownerGaps is the list of gaps
//        (the part "playbooks" of the ask tree.gaps).
//   4. An owner who moved and can no longer read the Playbook store: as if they had left.
//        ownerV, through whyNotOwner ('cannot-read'), with the one read check (couldRead).
//   5. The owner is away or must be replaced: their manager uses playbook-owner-set with a
//      typed reason; the person one step above that manager and the named new owner must
//      both say yes; the old owner sees the proposal on their board.
//        the act playbook-owner-set with the route "manager" (ownerSet: the reason, and `up`
//        is checked against stepUp); the fold needs the yes of both; the notice source
//        "playbooks" shows the open proposal to the old owner.
//   6. A Playbook with no owner is still read, run and derived from; its reviewers still
//      publish; an admin still removes a reviewer; nobody adds one; no owner is named except
//      as in rules 2 to 5.
//        whyNotPublish (truth/playbooks.mjs: a reviewer publishes); the act
//        playbook-reviewer-remove (an admin); the act playbook-reviewer-add (refused with no
//        owner); ownerSet (only the two routes). Nothing here stops a read.
//   7. Retire and bring back: by the owner, or by the owner's manager when the Playbook has
//      none; with a reason; never by an admin; nothing is deleted, every version stays
//      readable.
//        the act playbook-retire (mayRetire). A retired Playbook publishes no version
//        (whyNotPublish) and starts no run (the runs ask playbookOf(...).retired); versionOf
//        and definitionOf read a retired Playbook like any other.
//   8. Every owner change, retirement and return writes a log row with the old owner, the
//      new owner, who approved and the reason; the lists show which have no owner or are
//      retired.
//        the row of the admin log: `admin` + `about` of playbook-owner-set and
//        playbook-retire, and the `about` the subject "playbook-owner" hands back when the
//        hand-over is decided. The asks playbook.list and playbook.reviewers, and the part
//        "playbooks" of hr.view (below).
//
// The acts (log "playbooks"):
//   playbook-publish          { name, change, folder, from, why }   by a builder: the first
//        publish makes the Playbook and its owner; later only its owner or a reviewer
//   playbook-reviewer-add     { name, person, key, why }   by the owner of the Playbook
//   playbook-reviewer-remove  { name, person, why }        by its owner or any admin, at once
//   playbook-owner-set        { name, to, key, route, up, why }
//   playbook-retire           { name, back, why }
// The asks: playbook.list, playbook.show, playbook.reviewers, playbook.files.

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { boardPoint } from '../truth/board.mjs';
import { grayOf } from '../truth/gray.mjs';
import { idOut } from '../truth/ledger.mjs';
import { noticeId, registerNoticeSource } from '../truth/notices.mjs';
import { isPerson, stepUp } from '../truth/people.mjs';
import { fillingsOf } from '../truth/places.mjs';
import {
  PLAYBOOKS_LOG,
  REFUSAL,
  definitionAt,
  handoversOf,
  isPlaybookFolder,
  isPlaybookName,
  isPlaybookStore,
  managerBehind,
  ownerGaps,
  playbookAt,
  playbookOf,
  playbooksOf,
  pluginEntries,
  setPlaybookReader,
  versionOf,
  whyNotAsker,
  whyNotOwner,
  whyNotPublish,
} from '../truth/playbooks.mjs';
import { whyNotPublishChange } from '../truth/runs.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { addViewPart } from './people.mjs';
import { couldRead } from './reading.mjs';

const MIN_REASON = 3;
const TO_TOP = Object.freeze(['owner', 'auditor']);
const none = (v) => v === undefined || v === null;

// "May read the Playbook store" is the one read check, asked for the folder of the Playbook.
export const folderPoint = (folder) => ({ kind: 'folder', id: folder });
setPlaybookReader((store, person, folder, now) => couldRead(store, person, folderPoint(folder), now));

const isAdminKey = (k) => k.kind === 'person' && k.roles.includes('admin');

function reasonOf(ctx, need = true) {
  const bytes = ctx.payload.why;
  if (none(bytes)) {
    if (need) fail('NEEDS_REASON', 'the reason is needed');
    return null;
  }
  const id = ctx.contentId(bytes, 'the reason');
  if (need && [...(ctx.textOf(id) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `the reason is needed, in at least ${MIN_REASON} characters`);
  return id;
}

export function inPlaybookStore(store) {
  if (!isPlaybookStore(store)) fail('NOT_ALLOWED', 'Playbooks live in the Playbook store: a store of class internal that the list of stores names with the kind "playbooks" (orchard store add FOLDER --store-kind playbooks --name NAME). Send this to that store');
}

export function nameIn(v) {
  if (!isPlaybookName(v)) fail('USAGE', 'a Playbook is named by a short word: small letters, digits and dashes, at most 40 (such as video-editor)');
  return v;
}

// The Playbook of a request, or a refusal.
export function needPlaybook(ctx, name = ctx.payload.name) {
  inPlaybookStore(ctx.store);
  const pb = playbookOf(ctx.store, nameIn(name), ctx.now);
  if (!pb) fail('UNKNOWN', `there is no Playbook "${name}" in this store (orchard playbook list); a Playbook is there from its first published version`);
  return pb;
}

const NOT_OWNER_WORDS = Object.freeze({
  'no-person': 'no person was named',
  'no-builder': 'is not a registered builder of this store',
  'switched-off': 'is a builder who is switched off',
  'no-key': 'has no live key of their own in this store',
  'cannot-read': 'may not read the folder of the Playbook in this store',
});

// Point 1, for the first owner (the one who publishes the first version).
function firstOwner(ctx, folder) {
  const no = whyNotOwner(ctx.store, ctx.who.person, folder, ctx.now);
  if (no) fail('NOT_ALLOWED', `the first version of a Playbook is published by the builder whose Playbook it is, and "${ctx.who.person}" ${NOT_OWNER_WORDS[no] || no}`);
}

// Point 1, for a person who is named as the new owner. Returns the person word.
function newOwner(ctx, pb) {
  const p = ctx.payload;
  let person = p.to;
  if (!none(p.key)) {
    const key = ctx.register.get(idOut(p.key, 'key', 'the key of the new owner'));
    if (!key || key.revoked) fail('UNKNOWN', 'the key named as the new owner is not a live key of this store');
    if (key.kind !== 'person') fail('NOT_ALLOWED', `only a person can own a Playbook; "${key.name}" is the key of ${key.kind === 'actor' ? 'an AI actor' : 'a machine'}, and an AI actor is never offered one`);
    if (!none(person) && person !== key.person) fail('USAGE', 'the key and the person word named as the new owner are not the same person');
    person = key.person;
  }
  if (!isPerson(person)) fail('USAGE', 'the new owner is named by their person word, such as p-7f3a9c21e0');
  const no = whyNotOwner(ctx.store, person, pb.folder, ctx.now);
  if (no) fail('NOT_ALLOWED', `"${person}" cannot own the Playbook "${pb.name}": this person ${NOT_OWNER_WORDS[no] || no}. The owner of a Playbook is a builder who is switched on and may read the Playbook store`);
  return person;
}

// ── playbook-publish ─────────────────────────────────────────────────────────

defineAct('playbook-publish', {
  log: PLAYBOOKS_LOG,
  fields: ['name', 'change', 'folder', 'from', 'why'],
  by: 'builder',
  admin: 'playbook-publish',
  run(ctx) {
    const p = ctx.payload;
    inPlaybookStore(ctx.store);
    const name = nameIn(p.name);
    const change = idOut(p.change, 'change', 'the change that is published');
    if (!isPlaybookFolder(p.folder)) fail('USAGE', 'a published version names the folder of the Playbook in the store, such as video-editor');
    if (!ctx.store.change(change)) fail('UNKNOWN', `there is no change ${change} in this store; read the folder in first (orchard read)`);
    // A change that came through an AI actor is published only after the builder
    // behind the actor signed it; a refused next version is never published (truth/runs.mjs).
    const unsigned = whyNotPublishChange(ctx.store, name, change, p.folder, ctx.now);
    if (unsigned) fail('NOT_ALLOWED', unsigned);
    const pb = playbookOf(ctx.store, name, ctx.now);
    if (pb) {
      const no = whyNotPublish(pb, ctx.who.person);
      if (no) fail('NOT_ALLOWED', no);
      const have = pb.versions.find((v) => v.change === change && v.folder === p.folder);
      if (have) fail('EXISTS', `the change ${change} is version ${have.n} of the Playbook "${name}" already. A published version never changes: a new version is a new change`);
    } else {
      const other = playbookAt(ctx.store, p.folder, ctx.now);
      if (other) fail('EXISTS', `the folder "${p.folder}" is the folder of the Playbook "${other.name}"`);
      firstOwner(ctx, p.folder);
    }
    // The published version is exactly this change: the folder is judged as it is there.
    const { def, problems } = definitionAt(ctx.store, change, p.folder);
    if (problems.length) fail(REFUSAL, `${problems[0].rule}: ${problems[0].message}. Next step: ${problems[0].next}.`, { rule: problems[0].rule, playbook: p.folder, next: problems[0].next });
    if (def.name !== name) fail('USAGE', `the folder "${p.folder}" holds the Playbook "${def.name}", not "${name}"`);
    // Where it came from: said once, with the first version, and it must be true.
    const said = def.from ? `${def.from.name}@${def.from.n}` : null;
    if ((none(p.from) ? null : p.from) !== (pb ? null : said)) fail('USAGE', pb ? 'where a Playbook came from is said with its first version only' : `the request names "${String(p.from).slice(0, 60)}" as where the Playbook came from, and its ${said ? `key "from" says "${said}"` : 'files name nothing'}`);
    if (!pb && def.from) {
      if (def.from.name === name) fail('USAGE', 'a Playbook does not come from itself');
      if (!versionOf(ctx.store, def.from.name, def.from.n)) fail('UNKNOWN', `the Playbook "${name}" says it came from version ${def.from.n} of "${def.from.name}", and there is no such published version in this store`);
    }
    const why = reasonOf(ctx);
    const n = pb ? pb.newest + 1 : 1;
    return {
      result: { name, version: n, change, folder: p.folder, first: !pb, owner: pb ? pb.owner : ctx.who.person, from: pb ? null : said, why },
      about: { playbook: name, version: n, change, first: !pb, by: ctx.who.person },
    };
  },
});

// ── The reviewers ───────────────────────────────────────────────

defineAct('playbook-reviewer-add', {
  log: PLAYBOOKS_LOG,
  fields: ['name', 'person', 'key', 'why'],
  by: 'builder',
  admin: 'playbook-reviewer-add',
  run(ctx) {
    const p = ctx.payload;
    const pb = needPlaybook(ctx);
    if (!pb.owner) fail('NOT_ALLOWED', `the Playbook "${pb.name}" has no owner now, and only its owner adds a reviewer. ${pb.manager ? `The manager it waits for (${pb.manager}) names a new owner first (orchard playbook owner-set)` : 'A new owner is named first (orchard playbook owner-set)'}`);
    if (pb.owner !== ctx.who.person) fail('NOT_ALLOWED', `a reviewer of the Playbook "${pb.name}" is added by its owner (${pb.owner})`);
    let person = p.person;
    if (!none(p.key)) {
      const key = ctx.register.get(idOut(p.key, 'key', 'the key of the reviewer'));
      if (!key || key.revoked) fail('UNKNOWN', 'the key named as the reviewer is not a live key of this store');
      if (key.kind !== 'person') fail('NOT_ALLOWED', `a reviewer of a Playbook is a person, never an AI actor; "${key.name}" is the key of ${key.kind === 'actor' ? 'an AI actor' : 'a machine'}`);
      if (!none(person) && person !== key.person) fail('USAGE', 'the key and the person word named as the reviewer are not the same person');
      person = key.person;
    }
    if (!isPerson(person)) fail('USAGE', 'a reviewer is named by their person word, such as p-7f3a9c21e0');
    if (person === pb.owner) fail('USAGE', 'the owner of a Playbook publishes it already; a reviewer is another person');
    const no = whyNotOwner(ctx.store, person, pb.folder, ctx.now);
    if (no) fail('NOT_ALLOWED', `"${person}" cannot be a reviewer of the Playbook "${pb.name}": this person ${NOT_OWNER_WORDS[no] || no}`);
    if (pb.reviewers.some((r) => r.person === person)) fail('EXISTS', `"${person}" is a reviewer of the Playbook "${pb.name}" already`);
    const why = reasonOf(ctx, false);
    return { result: { name: pb.name, person, reviewers: [...pb.reviewers.map((r) => r.person), person].sort(), why }, about: { playbook: pb.name, reviewer: person, by: ctx.who.person } };
  },
});

defineAct('playbook-reviewer-remove', {
  log: PLAYBOOKS_LOG,
  fields: ['name', 'person', 'why'],
  by: 'person',
  admin: 'playbook-reviewer-remove',
  run(ctx) {
    const p = ctx.payload;
    const pb = needPlaybook(ctx);
    const asOwner = Boolean(pb.owner) && pb.owner === ctx.who.person && Boolean(ctx.builder) && !ctx.builder.off;
    const asAdmin = isAdminKey(ctx.who);
    if (!asOwner && !asAdmin) fail('NOT_ALLOWED', `a reviewer of the Playbook "${pb.name}" is removed by its owner${pb.owner ? ` (${pb.owner})` : ''} or by any admin; a reviewer does not remove another reviewer`);
    if (!isPerson(p.person) || !pb.reviewers.some((r) => r.person === p.person)) fail('UNKNOWN', `"${String(p.person).slice(0, 60)}" is not a reviewer of the Playbook "${pb.name}" (orchard playbook reviewers ${pb.name})`);
    const why = reasonOf(ctx);
    return {
      result: { name: pb.name, person: p.person, as: asOwner ? 'owner' : 'admin', reviewers: pb.reviewers.map((r) => r.person).filter((x) => x !== p.person), why },
      about: { playbook: pb.name, reviewer: p.person, by: ctx.who.person, as: asOwner ? 'owner' : 'admin', reason: why },
    };
  },
});

// ── The owner (points 2 and 5) ────────────────────────────────────────────

defineAct('playbook-owner-set', {
  log: PLAYBOOKS_LOG,
  fields: ['name', 'to', 'key', 'route', 'up', 'why'],
  by: 'builder',
  admin: 'playbook-owner-set',
  run(ctx) {
    const p = ctx.payload;
    const pb = needPlaybook(ctx);
    const me = ctx.who.person;
    const to = newOwner(ctx, pb);
    if (to === me) fail('USAGE', 'the new owner is another person than the one who asks');
    if (to === pb.owner) fail('EXISTS', `"${to}" is the owner of the Playbook "${pb.name}" already`);
    let up = null;
    let why;
    if (p.route === 'owner') {
      // Rule 2: the owner hands it over; the named person alone decides.
      const no = whyNotAsker(ctx.store, pb, 'owner', me);
      if (no) fail('NOT_ALLOWED', `${no}. A Playbook is handed over by its owner${pb.manager ? `; when the owner is away, their manager (${pb.manager}) names a new owner` : ''}`);
      if (!none(p.up)) fail('USAGE', 'a hand-over by the owner needs no second person');
      why = reasonOf(ctx, false);
    } else if (p.route === 'manager') {
      // Rule 5: the manager of the owner, with a typed reason, and the person one step up.
      const no = whyNotAsker(ctx.store, pb, 'manager', me);
      if (no) fail('NOT_ALLOWED', `${no}. A new owner is named by the owner, or by the manager of the owner (${managerBehind(ctx.store, pb.recordedOwner) || 'there is none'})`);
      why = reasonOf(ctx, true);
      up = stepUp(ctx.store, me);
      if (up === me) up = null;
      if ((none(p.up) ? null : p.up) !== up) fail(up ? 'NOT_ALLOWED' : 'USAGE', up ? `when a manager names a new owner, the person one step above that manager must approve: here "${up}". The request must name that person` : 'nobody stands one step above you in this store; the request names no such person');
    } else fail('USAGE', 'a new owner is named by the owner (route "owner") or by the manager of the owner (route "manager")');
    const needs = up && up !== to ? [to, up] : [to];
    return {
      result: { name: pb.name, to, route: p.route, up, deciders: needs.sort(), state: 'open', from: pb.recordedOwner, why },
      about: { playbook: pb.name, from: pb.recordedOwner, to, route: p.route, up, proposer: me, reason: why },
    };
  },
});

// ── Retire and bring back (point 7) ───────────────────────────────────────

// The owner, or the owner's manager when the Playbook has no owner. Never an admin.
function mayRetire(ctx, pb) {
  const me = ctx.who.person;
  if (pb.owner) {
    if (pb.owner !== me) fail('NOT_ALLOWED', `the Playbook "${pb.name}" is retired or brought back by its owner (${pb.owner}); an admin can do neither`);
    return 'owner';
  }
  if (!pb.manager || pb.manager !== me) fail('NOT_ALLOWED', `the Playbook "${pb.name}" has no owner now; it is retired or brought back by the manager of its last owner${pb.manager ? ` (${pb.manager})` : ' (there is none)'}; an admin can do neither`);
  return 'manager';
}

defineAct('playbook-retire', {
  log: PLAYBOOKS_LOG,
  fields: ['name', 'back', 'why'],
  by: 'builder',
  admin: 'playbook-retire',
  run(ctx) {
    const p = ctx.payload;
    const pb = needPlaybook(ctx);
    const back = p.back === true;
    if (!none(p.back) && typeof p.back !== 'boolean') fail('USAGE', 'whether a Playbook is brought back is true or false');
    const as = mayRetire(ctx, pb);
    if (back && !pb.retired) fail('UNKNOWN', `the Playbook "${pb.name}" is not retired`);
    if (!back && pb.retired) fail('EXISTS', `the Playbook "${pb.name}" is retired already (bring it back with: orchard playbook retire ${pb.name} --back)`);
    const why = reasonOf(ctx);
    return {
      result: { name: pb.name, retired: !back, as, versions: pb.newest, why },
      about: { playbook: pb.name, back, owner: pb.owner, was: pb.recordedOwner, by: ctx.who.person, as, reason: why },
      alerts: [{ kind: back ? 'playbook-back' : 'playbook-retire', to: [...TO_TOP] }],
    };
  },
});

// ── Notices (points 3 and 5) ─────────────────────────────────────────

registerNoticeSource('playbooks', (store, person, now) => {
  if (!isPlaybookStore(store)) return [];
  const out = [];
  for (const pb of playbooksOf(store, now)) {
    const point = boardPoint(person, pb.name, { folder: pb.folder });
    const date = Number.isSafeInteger(pb.ownerSince) ? pb.ownerSince : pb.created;
    // The manager who became the owner when the owner left, or could no longer read.
    if (pb.ownerVia === 'manager' && pb.owner === person) out.push({ id: noticeId('playbook-taken-over', `${pb.name}:${pb.recordedOwner}`), kind: 'to-know', what: 'playbook-taken-over', name: pb.name, date, ask: [], point });
    // The manager a Playbook with no owner waits for.
    if (!pb.owner && pb.manager === person) out.push({ id: noticeId('playbook-no-owner', `${pb.name}:${pb.recordedOwner}`), kind: 'to-know', what: 'playbook-no-owner', name: pb.name, date, ask: [], point });
  }
  // The old owner sees the proposal of their manager.
  for (const a of handoversOf(store)) {
    if (a.state !== 'open' || a.route !== 'manager') continue;
    const pb = playbookOf(store, a.playbook, now);
    if (!pb || pb.recordedOwner !== person) continue;
    out.push({ id: noticeId('playbook-owner-proposed', a.id), kind: 'to-know', what: 'playbook-owner-proposed', name: a.id, date: a.asked, ask: a.by ? [a.by] : [], point: boardPoint(person, a.id, { folder: pb.folder }) });
  }
  return out;
});

// ── Asks ─────────────────────────────────────────────────────────────────────

// The Playbooks the asker may read (the one read check, on the folder of each).
function readable(ctx) {
  const all = playbooksOf(ctx.store, ctx.now);
  const kept = new Set(ctx.filter(all.map((pb) => folderPoint(pb.folder))).map((pt) => pt.id));
  return all.filter((pb) => kept.has(pb.folder));
}

const rowOf = (pb) => {
  const newest = pb.versions[pb.versions.length - 1] || null;
  return {
    name: pb.name,
    folder: pb.folder,
    owner: pb.owner,
    ownerVia: pb.ownerVia,
    recordedOwner: pb.recordedOwner,
    noOwner: !pb.owner,
    manager: pb.manager,
    retired: Boolean(pb.retired),
    retiredAt: pb.retired ? pb.retired.at : null,
    versions: pb.newest,
    newest: newest ? { n: newest.n, change: newest.change, at: newest.at, by: newest.by } : null,
    reviewers: pb.reviewers.map((r) => r.person),
    from: pb.from,
  };
};

defineAsk('playbook.list', {
  run(ctx) {
    if (!isPlaybookStore(ctx.store)) return { store: false, rows: [], noOwner: 0, retired: 0 };
    const rows = readable(ctx).map(rowOf);
    return { store: true, rows, noOwner: rows.filter((r) => r.noOwner).length, retired: rows.filter((r) => r.retired).length };
  },
});

function shownPlaybook(ctx, args) {
  inPlaybookStore(ctx.store);
  const pb = playbookOf(ctx.store, nameIn(args.name), ctx.now);
  if (!pb) fail('UNKNOWN', `there is no Playbook "${args.name}" in this store (orchard playbook list)`);
  ctx.read(folderPoint(pb.folder));
  return pb;
}

defineAsk('playbook.show', {
  run(ctx, args) {
    const pb = shownPlaybook(ctx, args);
    let n = null;
    if (!none(args.version)) {
      if (!Number.isSafeInteger(args.version) || args.version < 1 || args.version > pb.newest) fail('UNKNOWN', `the Playbook "${pb.name}" has the versions 1 to ${pb.newest}`);
      n = args.version;
    }
    const version = versionOf(ctx.store, pb.name, n);
    const { def, problems } = definitionAt(ctx.store, version.change, version.folder);
    const fills = new Map(fillingsOf(ctx.store, pb.name, ctx.now, version.n).map((r) => [r.place, r]));
    const me = ctx.person;
    const route = pb.owner === me ? 'owner' : managerBehind(ctx.store, pb.recordedOwner) === me ? 'manager' : null;
    const up = route === 'manager' ? stepUp(ctx.store, me) : null;
    return {
      ...rowOf(pb),
      ownerWhy: pb.ownerWhy,
      retiredBy: pb.retired ? pb.retired.by : null,
      version: { n: version.n, change: version.change, folder: version.folder, by: version.by, at: version.at, record: version.record },
      all: pb.versions.map((v) => ({ n: v.n, change: v.change, at: v.at, by: v.by })),
      title: def ? def.title : null,
      description: def ? def.description : null,
      goal: def ? def.goal : null,
      builder: def ? def.builder : null,
      plugins: pluginEntries(ctx.store, def),
      phases: def ? def.phases.map((ph) => ({ name: ph.name, path: ph.path, after: ph.after, accountable: ph.accountable, readOnly: ph.readOnly, output: ph.output, doneWhen: ph.doneWhen, pieces: ph.pieces.map((x) => ({ id: x.id, name: x.name, actor: x.actor, builder: x.builder, after: x.after, doneWhen: x.doneWhen, does: x.does, line: x.line })) })) : [],
      places: def ? def.places.map((pl) => ({ name: pl.name, kind: pl.kind, persona: pl.persona, of: pl.of, does: pl.does, filled: Boolean(fills.get(pl.name) && fills.get(pl.name).filled), person: fills.get(pl.name) ? fills.get(pl.name).person : null, actor: fills.get(pl.name) ? fills.get(pl.name).actor : null, why: fills.get(pl.name) ? fills.get(pl.name).why : 'not-filled' })) : [],
      problems: problems.map((x) => ({ rule: x.rule, message: x.message, next: x.next })),
      events: pb.events.map((e) => ({ what: e.what, at: e.at ?? null, by: e.by ?? null, from: e.from ?? null, to: e.to ?? null, person: e.person ?? null, n: e.n ?? null, route: e.route ?? null, approved: e.approved ?? [], why: e.why ?? null, record: e.record ?? null })),
      me: { person: me, route, up: up && up !== me ? up : null, mayPublish: !whyNotPublish(pb, me) },
    };
  },
});

defineAsk('playbook.reviewers', {
  run(ctx, args) {
    const pb = shownPlaybook(ctx, args);
    const open = handoversOf(ctx.store).filter((a) => a.playbook === pb.name && a.state === 'open');
    return {
      ...rowOf(pb),
      ownerWhy: pb.ownerWhy,
      reviewers: pb.reviewers.map((r) => ({ person: r.person, by: r.by, at: r.at, can: !whyNotOwner(ctx.store, r.person, pb.folder, ctx.now) })),
      mayAdd: Boolean(pb.owner),
      handovers: open.map((a) => ({ id: a.id, to: a.to, by: a.by, route: a.route, asked: a.asked, deciders: a.deciders, yes: a.yes })),
    };
  },
});

// The files of one published version, for "orchard playbook derive" (a new
// Playbook made from another one in order to change it is a new thing, and names where it
// came from). Each file is read through the one read check; a file that is hidden, not
// text or too large is named and not handed out.
const MAX_FILES = 500;
const MAX_TEXT = 256 * 1024;
defineAsk('playbook.files', {
  by: 'builder',
  run(ctx, args) {
    const pb = shownPlaybook(ctx, args);
    let n = null;
    if (!none(args.version)) {
      if (!Number.isSafeInteger(args.version) || args.version < 1 || args.version > pb.newest) fail('UNKNOWN', `the Playbook "${pb.name}" has the versions 1 to ${pb.newest}`);
      n = args.version;
    }
    const version = versionOf(ctx.store, pb.name, n);
    const all = [];
    for (const f of ctx.store.trees.list(ctx.store.rootOf(version.change), version.folder)) {
      all.push(f);
      if (all.length > MAX_FILES) fail('TOO_BIG', `version ${version.n} of the Playbook "${pb.name}" holds more than ${MAX_FILES} files`);
    }
    const kept = new Set(ctx.filter(all.map((f) => ({ kind: 'file', id: f.path }))).map((pt) => pt.id));
    const files = [];
    const left = [];
    for (const f of all) {
      if (!kept.has(f.path)) continue;
      const rel = f.path.slice(version.folder.length + 1);
      const size = ctx.store.content.sizeOf(f.hash);
      const bytes = size !== null && size <= MAX_TEXT && !grayOf(ctx.store, f.hash) ? ctx.store.content.get(f.hash) : null;
      if (!bytes || Buffer.from(bytes).includes(0)) left.push(rel);
      else files.push({ path: rel, text: Buffer.from(bytes).toString('utf8') });
    }
    return { name: pb.name, version: version.n, change: version.change, folder: version.folder, files, left };
  },
});

// ── The HR view and the list of gaps (points 3 and 8) ─────────────────────

// Facts only: the name of a Playbook, a state, person words.
addViewPart('hr.view', 'playbooks', (ctx, scope) => {
  if (!isPlaybookStore(ctx.store)) return [];
  const rows = playbooksOf(ctx.store, ctx.now).filter((pb) => (!pb.owner || pb.retired) && (!scope.only || pb.recordedOwner === scope.only) && (scope.whole || scope.mine(pb.recordedOwner)));
  const kept = new Set(ctx.filter(rows.map((pb) => ({ kind: 'tree', id: pb.recordedOwner }))).map((pt) => pt.id));
  return rows.filter((pb) => kept.has(pb.recordedOwner)).map((pb) => ({ playbook: pb.name, noOwner: !pb.owner, retired: Boolean(pb.retired), was: pb.recordedOwner, why: pb.owner ? null : pb.ownerWhy, manager: pb.manager }));
});

addViewPart('tree.gaps', 'playbooks', (ctx) => {
  if (!isPlaybookStore(ctx.store)) return [];
  const rows = ownerGaps(ctx.store, ctx.now);
  const kept = new Set(ctx.filter(rows.map((r) => ({ kind: 'tree', id: r.was }))).map((pt) => pt.id));
  return rows.filter((r) => kept.has(r.was));
});

// (For the commands and for the runs: is this text the id of a change?)
export const isChangeId = (v) => isId(v, 'change');
