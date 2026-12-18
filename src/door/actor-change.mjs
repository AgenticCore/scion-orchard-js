// The builder's signature on an AI actor's change, the refusal, and the count of offers:
// the door's side. truth/offers.mjs says the whole rule and
// how the approval of an actor's change is found; door/door.mjs holds the change (routeOf)
// and lands it only with the signature (settle).
//
// The approval kind "actor-change" (truth/approvals.mjs): its ask is the held proposal
// itself, in its exact version; its decision is the one act of every approval:
//   approval-decide { log: 'offers', approval, answer, why }
//     "yes"  the SIGNATURE of the builder behind the actor, alone, with their own key. why
//            (a content, or none): the builder's reason, the options the actor offered and
//            the one picked. The change lands in the same call when the line needs nothing
//            more; in a code store it waits for one other person (orchard vote).
//     "no"   the REFUSAL, by the builder alone, with a written reason (a content: scanned
//            for secrets and hidden text like every reason; without it the act is refused).
//            The change is closed in the same call: it never lands, and it stays readable in
//            the approval record (the proposal, its version, the reason, who and when).
//   Only the builder decides: the key of an AI actor or a machine is refused by
//   approval-decide itself, and nobody else is among the deciders.
//
// Acts of this file (log "offers"):
//   offer-refuse { approval, why }   a code store only: another person (never the builder
//                 behind the actor, never an AI actor) says no with a reason. The change is
//                 closed. The reason goes to the builder: only they (and its writer) read it.
//   offer-limit  { actor, limit, why }   the builder lowers the number of offers of their
//                 own actor for one piece of work (1 to the setting actors.offers)
//   offer-more   { actor, work, why }    the builder allows ONE more offer for one piece of
//                 work, with a reason, when the offers are used up
//   offer-note   { refusal }   the builder asks for another try: the reason of this refusal
//                 is handed to the actor at the start of its next session, as a note
//                 to read. Without this record the actor never gets a reason.
//
// Asks:
//   sign.list    the changes of your AI actors that wait for your signature
//   sign.show    { proposal }   the final version of one such change: its line, its reason,
//                its files (with their text, where it is small text and the asker may read
//                the file), the votes, the offers used, and every decision so far
//   sign.tries   { actor, work }   the offers an actor used for a piece of work, and its limit

import { OrchardError, fail } from '../base/errors.mjs';
import { actorOf, liveGrant } from '../truth/actors.mjs';
import { registerSubject } from '../truth/approvals.mjs';
import { grayOf } from '../truth/gray.mjs';
import { idOut } from '../truth/ledger.mjs';
import { ACTOR_CHANGE, OFFERS_LOG, actorChangeFor, actorChangeHistory, actorChangeOf, limitOf, offersFor, openActorChanges, refusalOf, triesOf, workAt } from '../truth/offers.mjs';
import { proposalOf } from '../truth/proposals.mjs';
import { writerOf } from '../truth/record-writer.mjs';
import { CODE_RIGHT, landingMode } from '../truth/reviews.mjs';
import { isGuarded } from '../truth/rulebook.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { countVotes, settle } from './door.mjs';

const MIN_REASON = 3;
const MAX_FILE_TEXT = 32 * 1024;
const MAX_ALL_TEXT = 256 * 1024;
const none = (v) => v === undefined || v === null;

// Writes the record of a decision and looks at the held change again in the same call: it
// lands when it now has everything, and it is closed when the decision was a "no". When the
// look itself is refused (the line is busy), the record stands and the next look finishes it
// (door/door.mjs, tick).
function decideAndSettle(ctx, proposal, write) {
  writerOf(ctx.store).transaction(write);
  try {
    return settle(ctx.store, proposal, ctx.now);
  } catch (err) {
    if (!(err instanceof OrchardError) || err.code === 'FAULT') throw err;
    return null;
  }
}

registerSubject(ACTOR_CHANGE, {
  log: OFFERS_LOG,
  open: (store) => openActorChanges(store),
  get: (store, id) => actorChangeOf(store, id),
  decide(ctx, a) {
    // (That the signer is a person, with their own key, and the builder behind the actor:
    // whyNotDecide of truth/approvals.mjs, from the deciders of the approval. That a "no"
    // has a reason: door/approvals.mjs.)
    if (ctx.who.person !== a.about) fail('NOT_ALLOWED', 'the change of an AI actor is signed or refused by the builder behind that actor');
    return { commit: (write) => decideAndSettle(ctx, a.proposal, write) };
  },
});

function reasonOf(ctx, bytes, what) {
  if (none(bytes)) fail('NEEDS_REASON', `${what} is needed`);
  const id = ctx.contentId(bytes, what);
  if ([...(ctx.textOf(id) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `${what} is needed, in at least ${MIN_REASON} characters`);
  return id;
}

function ownActor(ctx, bytes) {
  const id = idOut(bytes, 'key', 'the AI actor');
  const a = actorOf(ctx.store, id);
  if (!a) fail('UNKNOWN', `there is no AI actor ${id} in the actor register (orchard actor list)`);
  if (a.person !== ctx.who.person) fail('NOT_ALLOWED', 'this is the AI actor of another builder; only the builder behind an actor does this');
  return a;
}

// ── offer-refuse: the "no" of a second person in a code store ───

defineAct('offer-refuse', {
  log: 'offers',
  fields: ['approval', 'why'],
  by: 'builder',
  run(ctx) {
    const id = idOut(ctx.payload.approval, 'record', 'the approval');
    const a = actorChangeOf(ctx.store, id);
    if (!a) fail('UNKNOWN', `there is no change of an AI actor with the approval ${id}`);
    if (a.state !== 'open') fail('STALE', a.state === 'stopped' ? 'this version of the change no longer stands; look at the change again' : `this was decided already (${a.state})`);
    if (ctx.who.person === a.about) fail('USAGE', 'this is the change of your own AI actor: refuse it with orchard sign refuse (your own signature, your written reason)');
    if (ctx.store.genesis.cls !== 'code') fail('NOT_ALLOWED', 'a second person refuses the change of an AI actor in a code store only; in this store the builder behind the actor decides alone');
    const strict = landingMode(ctx.store, ctx.register).mode === 'second-person' && isGuarded(ctx.rules, a.line);
    if (strict && !ctx.register.holders(CODE_RIGHT).has(ctx.who.person)) fail('NOT_ALLOWED', `a change to the guarded line "${a.line}" of this code store is refused by a person who holds the code right`);
    const why = reasonOf(ctx, ctx.payload.why, 'the written reason of the refusal');
    return {
      result: (settled) => ({ approval: id, proposal: a.proposal, answer: 'no', state: settled ? settled.state : 'held', to: a.about, why }),
      commit: (write) => decideAndSettle(ctx, a.proposal, write),
    };
  },
});

// ── offer-limit, offer-more, offer-note ───────────────

defineAct('offer-limit', {
  log: 'offers',
  fields: ['actor', 'limit', 'why'],
  by: 'builder',
  run(ctx) {
    const p = ctx.payload;
    const a = ownActor(ctx, p.actor);
    const base = ctx.rules['actors.offers'];
    if (!Number.isSafeInteger(p.limit) || p.limit < 1 || p.limit > base) fail('USAGE', `the number of offers of your AI actor is 1 to ${base} (the setting actors.offers of the rule book); to allow one more offer for one piece of work, use --more`);
    const why = none(p.why) ? null : ctx.contentId(p.why, 'the reason');
    return { result: { actor: a.id, name: a.name, limit: p.limit, base, why } };
  },
});

defineAct('offer-more', {
  log: 'offers',
  fields: ['actor', 'work', 'why'],
  by: 'builder',
  run(ctx) {
    const p = ctx.payload;
    const a = ownActor(ctx, p.actor);
    const work = idOut(p.work, 'record', 'the piece of work (the id of the item, or of the grant)');
    const t = triesOf(ctx.store, a.id, work);
    if (!t.used) fail('UNKNOWN', `the AI actor "${a.name}" made no offer for the piece of work ${work}`);
    if (t.used < t.limit) fail('USAGE', `the AI actor "${a.name}" has ${t.limit - t.used} of ${t.limit} offers left for this piece of work; one more is allowed when they are used up, one at a time`);
    const why = reasonOf(ctx, p.why, 'the reason for one more offer');
    return { result: { actor: a.id, name: a.name, work, used: t.used, limit: t.limit + 1, why } };
  },
});

defineAct('offer-note', {
  log: 'offers',
  fields: ['refusal'],
  by: 'builder',
  run(ctx) {
    const id = idOut(ctx.payload.refusal, 'record', 'the refusal');
    const r = refusalOf(ctx.store, id);
    if (!r) fail('UNKNOWN', `there is no refusal ${id} of a change of an AI actor`);
    if (r.person !== ctx.who.person) fail('NOT_ALLOWED', 'the reason of a refusal is passed on by the builder behind the actor, and by nobody else');
    if (r.passed) fail('STALE', 'the reason of this refusal was passed on already');
    return { result: { refusal: id, proposal: r.proposal, actor: r.actor, second: r.second } };
  },
});

// ── Asks ─────────────────────────────────────────────────────────────────────

// The text of a small content, or null: never a hidden one, never bytes that are not text.
function smallText(store, id, max) {
  if (typeof id !== 'string' || grayOf(store, id)) return null;
  const size = store.content.sizeOf(id);
  if (size === null || size > max) return null;
  const bytes = store.content.get(id);
  if (!bytes) return null;
  const buf = Buffer.from(bytes);
  if (buf.includes(0)) return null;
  const text = buf.toString('utf8');
  return text.includes('�') ? null : text;
}

function rowOf(store, a) {
  const actor = actorOf(store, a.actor);
  return { approval: a.id, proposal: a.proposal, version: a.version, actor: a.actor, name: actor ? actor.name : null, line: a.line, asked: a.asked, state: a.state };
}

defineAsk('sign.list', {
  by: 'builder',
  run(ctx) {
    const list = openActorChanges(ctx.store).filter((a) => a.about === ctx.person);
    const points = list.map((a) => ({ a, point: { kind: 'board', id: a.id, owner: ctx.person } }));
    const kept = new Set(ctx.filter(points.map((x) => x.point)));
    return { changes: points.filter((x) => kept.has(x.point)).map((x) => rowOf(ctx.store, x.a)) };
  },
});

defineAsk('sign.show', {
  by: 'builder',
  run(ctx, args) {
    const id = idOut(args.proposal, 'proposal', 'the change');
    const a = actorChangeFor(ctx.store, id);
    const p = a ? proposalOf(ctx.store, id) : null;
    if (!a || !p) fail('UNKNOWN', `there is no change ${id} offered by an AI actor`);
    const mine = a.about === ctx.person;
    if (mine) ctx.read({ kind: 'board', id: a.id, owner: ctx.person });
    // The files: each one through the one read check. What the asker may not read is not
    // there for them.
    const filePoints = p.packet.entries.map((e) => ({ kind: 'file', id: e.path }));
    const readable = new Set(ctx.filter(filePoints).map((pt) => pt.id));
    if (!mine && !readable.size) fail('NOT_ALLOWED', 'you see the change of an AI actor when you are the builder behind it, or when you may read a file it touches');
    let budget = MAX_ALL_TEXT;
    const files = [];
    for (const e of p.packet.entries) {
      if (!readable.has(e.path)) continue;
      const size = e.hash ? ctx.store.content.sizeOf(e.hash) : null;
      const text = e.hash && args.text !== false ? smallText(ctx.store, e.hash, Math.min(MAX_FILE_TEXT, budget)) : null;
      if (text !== null) budget -= Buffer.byteLength(text);
      files.push({ path: e.path, what: e.hash ? 'written' : 'deleted', content: e.hash || null, size, text });
    }
    const count = p.state === 'held' ? countVotes(ctx.store, ctx.register, ctx.rules, p) : null;
    const work = workAt(ctx.store, a.actor, p.opened);
    const tries = work ? triesOf(ctx.store, a.actor, work) : null;
    const actor = actorOf(ctx.store, a.actor);
    return {
      proposal: id,
      approval: a.id,
      state: p.state,
      closed: p.state === 'rejected' ? p.why : null,
      change: p.change,
      version: a.version,
      packet: a.subject.version,
      actor: a.actor,
      name: actor ? actor.name : null,
      builder: a.about,
      mine,
      line: a.line,
      base: p.packet.base,
      reason: smallText(ctx.store, p.packet.reason, MAX_FILE_TEXT),
      files,
      left: p.packet.entries.length - files.length,
      signature: a.state,
      votes: count ? { state: count.state, needed: count.needed, yes: count.yes, no: count.no } : null,
      work,
      tries: tries ? { used: tries.used, limit: tries.limit } : null,
      // Every decision so far, one for each version. The reason of a decision is read by the
      // builder behind the actor and by the one who wrote it; by nobody else.
      decisions: actorChangeHistory(ctx.store, id)
        .filter((h) => h.decided)
        .map((h) => {
          const d = h.decided;
          const may = mine || d.by === ctx.person;
          return { approval: h.id, version: h.version, packet: h.subject.version, answer: d.answer, by: d.by, at: d.at, second: d.second, record: d.record, why: may ? d.why : null, text: may && d.why ? smallText(ctx.store, d.why, MAX_FILE_TEXT) : null };
        }),
    };
  },
});

defineAsk('sign.tries', {
  by: 'builder',
  run(ctx, args) {
    const id = idOut(args.actor, 'key', 'the AI actor');
    const a = actorOf(ctx.store, id);
    if (!a) fail('UNKNOWN', `there is no AI actor ${id} in the actor register`);
    if (a.person !== ctx.person) fail('NOT_ALLOWED', 'you see the offers of your own AI actors');
    ctx.read({ kind: 'board', id: a.id, owner: ctx.person });
    const grant = liveGrant(ctx.store, id, ctx.now);
    const work = none(args.work) ? (grant ? workAt(ctx.store, id, ctx.now) || grant.item || grant.id : null) : idOut(args.work, 'record', 'the piece of work');
    const low = limitOf(ctx.store, id);
    const t = triesOf(ctx.store, id, work);
    return { actor: id, name: a.name, base: t.base, lowered: low ? t.lowered : null, work, used: t.used, limit: t.limit, more: t.more, offers: work ? offersFor(ctx.store, id, work) : [] };
  },
});
