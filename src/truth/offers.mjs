// The builder's signature on an AI actor's change, the refusal, and the count of offers
// This file only reads and judges: the door writes
// (door/door.mjs holds and lands the change; door/actor-change.mjs writes the records).
//
// THE RULE. A change offered by the key of an AI actor lands in no store without the
// signature of the builder behind the actor. The one line it reaches alone is the actor's own
// side line (actor/<person word>/<actor name>, truth/actors.mjs): its edits are saved there.
// On every other line the change is HELD as a proposal (truth/proposals.mjs), and
// it lands when both are there:
//   - the builder's signature on its final version, and
//   - the votes of other persons that the line needs: on a guarded line what the store asks
//     of any change that is held (code.approvals of holders of the code right, or
//     votes.required); on a side line of a code store one other person; on a side line of
//     another store none. The builder and their actors are one voter (tally), so the builder
//     never is that other person.
//
// HOW THE APPROVAL OF AN ACTOR'S CHANGE IS FOUND. The ask of this approval is the proposal
// itself, in its exact version; no second record is written for it. Its id is worked out:
//
//   approval id = r_ + hash(['orchard-actor-change', store id, proposal id, version number])
//
// The version number counts every change of the proposal (as the votes do), so a proposal
// that was changed has a new approval, and what was signed before is the approval of a
// version that no longer stands: a changed proposal loses its signature. The decision is the
// one act of every approval, approval-decide { log: 'offers', approval, answer, why }, kept in
// the log "offers". Given an approval id, the proposal and the version are found in an index
// that is worked out from the log "proposals" (every version of every proposal an AI actor
// offered), so a decided approval is read back long after the proposal was closed.
//
// The records of the log "offers" (each the signed request itself, truth/ledger.mjs):
//   approval-decide { log: 'offers', approval, answer, why }
//                   the builder: "yes" is the signature (why: the reason, the options the
//                   actor offered and the one picked, as a content, or none); "no" is the
//                   refusal (why: the written reason and the changes asked for, a content)
//   offer-refuse    { approval, why }   a code store: another person says no, with a reason;
//                   the reason is for the builder, never for the actor
//   offer-limit     { actor, limit, why }   the builder lowers the number of offers of their
//                   own actor for one piece of work
//   offer-more      { actor, work, why }    the builder allows one more offer for one piece
//                   of work, with a reason
//   offer-note      { refusal }   the builder asks for another try: the reason of this
//                   refusal is handed to the actor at the start of its next session, as a
//                   note to read (notesFor hands it over)
// (approval, work, refusal: a 33-byte record id; actor: a 33-byte key id; why: a content id.)
//
// THE COUNT OF OFFERS. The piece of work of an offer is the piece in a
// run the actor was at work on, or else the item its grant was given for, or else the grant
// itself (workAt). The
// grant of an offer is the grant of the actor that was live when the offer reached the door:
// worked out from the two logs, written nowhere. Every proposal of the actor outside its own
// side line is one offer, whatever became of it. The limit is the setting actors.offers (or
// the lower number its builder set), plus one for each offer-more of that piece of work.

import { encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idOf } from '../base/hash.mjs';
import { actorFault, actorOf, grantAt, liveGrant, pathInScope } from './actors.mjs';
import { actorReviewOf } from './cycles.mjs';
import { ledgerMemory, safeId } from './ledger.mjs';
import { logMemory } from './log-cache.mjs';
import { decodeEvent, decodePacket } from './proposals.mjs';
import { registerOf } from './registry.mjs';
import { CODE_RIGHT } from './reviews.mjs';
import { isGuarded, rulesOf } from './rulebook.mjs';
import { pieceWorkAt } from './runs.mjs';

export const OFFERS_LOG = 'offers';
export const ACTOR_CHANGE = 'actor-change';


export const approvalIdOf = (store, proposal, version) => idOf('record', encode(['orchard-actor-change', store.id, proposal, version]));

// ── The standing of an actor ─────────────────────────────────────────────────

// Can this key act as an AI actor now? { ok, why, actor, paused, ask }. why: the words of
// the refusal; ask: the person to ask when the registration is paused.
const standings = new WeakMap(); // store -> { stamp, map }
const WATCHED = ['actors', 'reviews2', 'people', 'keys', 'rulebook'];
export function actorStanding(store, keyId, now) {
  const stamp = `${now}|${WATCHED.map((log) => store.records.head(log).seq).join('|')}`;
  let m = standings.get(store);
  if (!m || m.stamp !== stamp) {
    m = { stamp, map: new Map() };
    standings.set(store, m);
  }
  if (!m.map.has(keyId)) m.map.set(keyId, Object.freeze(standingOf(store, keyId, now)));
  return m.map.get(keyId);
}

function standingOf(store, keyId, now) {
  const actor = actorOf(store, keyId);
  const fault = actorFault(store, keyId);
  if (fault) return { ok: false, why: fault, actor, paused: false, ask: null };
  const r = actorReviewOf(store, keyId, now);
  if (r.removed) return { ok: false, why: 'the review of the registration of this AI actor answered "remove"', actor, paused: false, ask: r.reviewer };
  if (r.paused) return { ok: false, why: `the registration of this AI actor is paused, not removed: its regular review is late. Its builder asks ${r.reviewer || 'the owner'} to keep it (orchard readers review)`, actor, paused: true, ask: r.reviewer };
  return { ok: true, why: null, actor, paused: false, ask: null };
}

// ── What the log "proposals" says about offers ───────────────────────────────

const freshP = () => ({ byId: new Map(), versions: 0 });

function applyP(s, row) {
  let ev;
  try {
    ev = decodeEvent(row.body);
  } catch {
    return; // verify says so
  }
  if (ev.kind === 'open' || ev.kind === 'revise') {
    let packet;
    try {
      packet = decodePacket(ev.data.packet);
    } catch {
      return;
    }
    const p = s.byId.get(row.key);
    if (ev.kind === 'open' && !p) s.byId.set(row.key, { id: row.key, author: packet.author, ref: packet.ref, opened: ev.time, versions: [{ packet: packet.id, at: ev.time }], state: 'held', closed: null });
    else if (ev.kind === 'revise' && p) p.versions.push({ packet: packet.id, at: ev.time });
    else return;
    s.versions += 1;
    return;
  }
  const p = s.byId.get(row.key);
  if (!p) return;
  const states = { land: 'landed', reject: 'rejected', withdraw: 'withdrawn', conflict: 'conflict' };
  if (states[ev.kind]) {
    p.state = states[ev.kind];
    p.closed = ev.time;
  }
}

const proposalsOf = logMemory('proposals', freshP, applyP);

// approval id -> { proposal, version }, for every version of every proposal an AI actor offered.
const indexes = new WeakMap(); // the state of the log "proposals" -> { n, map }
function indexOf(store) {
  const s = proposalsOf(store);
  let x = indexes.get(s);
  if (x && x.n === s.versions) return x.map;
  const register = registerOf(store);
  const map = new Map();
  for (const p of s.byId.values()) {
    const key = register.get(p.author);
    if (!key || key.kind !== 'actor') continue;
    for (let v = 1; v <= p.versions.length; v++) map.set(approvalIdOf(store, p.id, v), { proposal: p.id, version: v });
  }
  x = { n: s.versions, map };
  indexes.set(s, x);
  return map;
}

// ── The fold of the log "offers" ─────────────────────────────────────────────

const fresh = () => ({ decisions: new Map(), byRecord: new Map(), limits: new Map(), more: [], notes: new Map() });

function apply(s, e) {
  const p = e.payload;
  if (e.kind === 'approval-decide' || e.kind === 'offer-refuse') {
    const id = safeId(p.approval, 'record');
    if (!id || s.decisions.has(id)) return; // the first decision of a version stands
    const second = e.kind === 'offer-refuse';
    s.decisions.set(id, { approval: id, answer: !second && p.answer === 'yes' ? 'yes' : 'no', second, key: e.who, at: e.time, why: safeId(p.why, 'content'), record: e.id });
    s.byRecord.set(e.id, id);
  } else if (e.kind === 'offer-limit') {
    const actor = safeId(p.actor, 'key');
    if (actor && Number.isSafeInteger(p.limit) && p.limit >= 1) s.limits.set(actor, { limit: p.limit, at: e.time, by: e.who, record: e.id });
  } else if (e.kind === 'offer-more') {
    const actor = safeId(p.actor, 'key');
    const work = safeId(p.work, 'record');
    if (actor && work) s.more.push({ actor, work, at: e.time, by: e.who, why: safeId(p.why, 'content'), record: e.id });
  } else if (e.kind === 'offer-note') {
    const refusal = safeId(p.refusal, 'record');
    if (refusal && !s.notes.has(refusal)) s.notes.set(refusal, { at: e.time, by: e.who, record: e.id });
  }
}

const stateOf = ledgerMemory(OFFERS_LOG, fresh, apply);

// ── The approval "actor-change" ──────────────────────────────────────────────

function approvalFor(store, rec, version) {
  const register = registerOf(store);
  const sponsor = register.personOf(rec.author);
  const id = approvalIdOf(store, rec.id, version);
  const d = stateOf(store).decisions.get(id);
  const stands = version === rec.versions.length && rec.state === 'held';
  const v = rec.versions[version - 1];
  return {
    id,
    kind: ACTOR_CHANGE,
    log: OFFERS_LOG,
    // What is approved: the proposal, in exactly this version (the id of its packet).
    subject: { id: rec.id, version: v.packet },
    title: 'sign a change of your AI actor',
    about: sponsor,
    asked: v.at,
    // The one who asks is the builder's own actor, so the builder decides what "they asked".
    by: sponsor,
    selfDecide: true,
    deciders: sponsor ? [sponsor] : [],
    right: null,
    state: d ? d.answer : stands ? 'open' : 'stopped',
    decided: d ? { by: register.personOf(d.key), key: d.key, at: d.at, answer: d.answer, why: d.why, second: d.second, record: d.record } : null,
    due: null,
    proposal: rec.id,
    version,
    versions: rec.versions.length,
    actor: rec.author,
    line: rec.ref,
  };
}

// Every change of an AI actor that waits for its builder's signature, oldest first.
export function openActorChanges(store) {
  const s = proposalsOf(store);
  const register = registerOf(store);
  const out = [];
  for (const row of store.records.keys('open')) {
    const rec = s.byId.get(row.key);
    if (!rec || rec.state !== 'held') continue;
    const key = register.get(rec.author);
    if (!key || key.kind !== 'actor') continue;
    const a = approvalFor(store, rec, rec.versions.length);
    if (a.state === 'open') out.push(a);
  }
  return out.sort((a, b) => a.asked - b.asked || (a.id < b.id ? -1 : 1));
}

// One approval by its id, open or decided, or null.
export function actorChangeOf(store, id) {
  if (typeof id !== 'string') return null;
  const at = indexOf(store).get(id);
  if (!at) return null;
  const rec = proposalsOf(store).byId.get(at.proposal);
  return rec ? approvalFor(store, rec, at.version) : null;
}

// The approval of the version of a proposal that stands now, or null when the proposal is
// not the offer of an AI actor.
export function actorChangeFor(store, proposalId) {
  const rec = proposalsOf(store).byId.get(proposalId);
  if (!rec) return null;
  const key = registerOf(store).get(rec.author);
  if (!key || key.kind !== 'actor') return null;
  return approvalFor(store, rec, rec.versions.length);
}

// Every approval of one proposal, one for each of its versions, oldest first.
export function actorChangeHistory(store, proposalId) {
  const rec = proposalsOf(store).byId.get(proposalId);
  if (!rec) return [];
  const key = registerOf(store).get(rec.author);
  if (!key || key.kind !== 'actor') return [];
  return rec.versions.map((_, i) => approvalFor(store, rec, i + 1));
}

// The signature on a held proposal of an AI actor, for the door (settle): p is the proposal
// as truth/proposals.mjs works it out. { state: 'signed' | 'refused' | 'waiting', approval, why }.
// why: the words the proposal is closed with. They never hold the reason itself: the reason
// is for the builder.
export function signatureOf(store, p) {
  const approval = approvalIdOf(store, p.id, p.version);
  const d = stateOf(store).decisions.get(approval);
  if (!d) return { state: 'waiting', approval };
  if (d.answer === 'yes') return { state: 'signed', approval, record: d.record };
  return { state: 'refused', approval, record: d.record, why: d.second ? 'refused by a second person; the reason went to the builder behind the AI actor' : 'refused by the builder behind the AI actor; the reason is kept in the approval record' };
}

// ── The count of offers ──────────────────────────────────────────────────────

// The piece of work an offer of this actor belongs to, when it reached the door at the time
// t: the piece in a run it was at work on then (the id of its piece-open record,
// truth/runs.mjs), or else the item its grant was given for, or else the grant. null with no
// grant at that time. The places of the run are read as they stood at t, so the answer is
// the same whenever it is worked out.
export function workAt(store, actorKey, t) {
  const g = grantAt(store, actorKey, t);
  if (!g) return null;
  return pieceWorkAt(store, actorKey, t, t) || g.item || g.id;
}

// The offers of an actor for one piece of work: every proposal outside its own side line.
export function offersFor(store, actorKey, work) {
  const actor = actorOf(store, actorKey);
  const own = actor ? actor.line : null;
  const out = [];
  for (const p of proposalsOf(store).byId.values()) {
    if (p.author !== actorKey || p.ref === own) continue;
    if (workAt(store, actorKey, p.opened) !== work) continue;
    out.push({ proposal: p.id, line: p.ref, opened: p.opened, state: p.state, versions: p.versions.length });
  }
  return out.sort((a, b) => a.opened - b.opened);
}

// { used, limit, base, lowered, more }: how many offers this actor made for this piece of
// work, and how many it may make.
export function triesOf(store, actorKey, work) {
  const s = stateOf(store);
  const base = rulesOf(store)['actors.offers'];
  const low = s.limits.get(actorKey);
  const lowered = low ? Math.min(low.limit, base) : null;
  const more = s.more.filter((m) => m.actor === actorKey && m.work === work).length;
  return { used: work ? offersFor(store, actorKey, work).length : 0, limit: (lowered ?? base) + more, base, lowered, more };
}

export const limitOf = (store, actorKey) => {
  const low = stateOf(store).limits.get(actorKey);
  return low ? { ...low } : null;
};

// ── What the door asks when an actor offers a change ─────────────────────────

// The sessions (truth/sessions.mjs) import this file, so this file cannot import them: they
// hand in their function grantSpent(store, grantId) when they are loaded.
let spentGrant = null;
export function setGrantSpent(fn) {
  if (typeof fn !== 'function' || spentGrant) fail('FAULT', 'the check of a spent grant is handed in once, as a function');
  spentGrant = fn;
}

// Refuses when this key cannot offer this change as an AI actor now: it is not in the
// register, it is off or paused, it has no live grant, its grant was used up by a session
// that ended, or the change reaches outside the grant. Returns { actor, grant }.
export function actorGate(store, who, packet, now) {
  const s = actorStanding(store, who.id, now);
  if (!s.ok) fail('NOT_ALLOWED', `the key "${who.name}" offers no change: ${s.why}`);
  const grant = liveGrant(store, who.id, now);
  if (!grant) fail('NOT_ALLOWED', `the AI actor "${who.name}" has no live grant; an AI actor has no access of its own. The builder behind it gives one (orchard grant give)`);
  // A grant that a session used up opens nothing any more, although its time has not run out.
  if (spentGrant && spentGrant(store, grant.id)) fail('NOT_ALLOWED', `the session of the grant of the AI actor "${who.name}" ended, and with it the grant; the builder behind it gives a new one (orchard grant give)`);
  for (const e of packet.entries) if (!pathInScope(grant, e.path)) fail('NOT_ALLOWED', `"${e.path}" lies outside the grant of the AI actor "${who.name}"; a grant can only narrow, and the actor writes only inside it`);
  return { actor: s.actor, grant };
}

// How many other persons must say yes to an actor's change on a side line: one in a code
// store, none elsewhere (the builder's signature is still needed).
export const sideVotes = (store) => (store.genesis.cls === 'code' ? 1 : 0);

// How a change by the key of an AI actor reaches a line (door/door.mjs, routeOf): at once
// only on the actor's own side line; everywhere else it is held for its builder's signature
// (and the votes the line needs), or refused when the offers for its piece of work are used up.
// mode: landingMode(store, register).
export function offerRoute(store, rules, who, packet, mode, now) {
  if (packet.extra.k === 'break-glass') fail('NOT_ALLOWED', 'break-glass is open only to a person who holds the code right, signing with their own key; never to an AI actor');
  // An AI actor has no shelf: a shelf is the private side line of a builder's own folder
  // (work/shelf.mjs). The work of an actor is saved on the actor's own side line.
  if (typeof packet.ref === 'string' && packet.ref.startsWith('shelf/')) fail('NOT_ALLOWED', `an AI actor has no shelf, so it offers nothing on "${packet.ref}"; its work is saved on its own side line (actor/<builder>/<actor>), and a shelf is put aside by the builder, with their own key`);
  const { actor, grant } = actorGate(store, who, packet, now);
  const guarded = isGuarded(rules, packet.ref);
  if (!guarded && packet.ref === actor.line) return { land: true, mode: 'side-line' };
  const work = workAt(store, who.id, now) || grant.item || grant.id;
  const t = triesOf(store, who.id, work);
  if (t.used >= t.limit) fail('NOT_ALLOWED', `the AI actor "${who.name}" offered ${t.used} change${t.used === 1 ? '' : 's'} for this piece of work, and ${t.limit} is the limit. The builder behind it does the piece, changes the task, or allows one more offer with a reason (orchard sign tries ${who.id} --more --work ${work})`);
  const strict = guarded && mode.mode === 'second-person';
  return {
    land: false,
    mode: guarded ? mode.mode : 'side-line',
    needed: strict ? rules['code.approvals'] : guarded ? rules['votes.required'] : sideVotes(store),
    right: strict ? CODE_RIGHT : null,
    signature: { by: actor.person, work, offer: t.used + 1, limit: t.limit },
  };
}

// ── What the next session of an actor is handed ───────────────

// The refusals whose reason the builder passed on to this actor ("another try"): each
// { record, approval, proposal, version, why: the content id of the reason, second, at }.
// The session hands the text over marked as data to read, never as an order.
export function notesFor(store, actorKey) {
  const s = stateOf(store);
  const out = [];
  for (const [record, note] of s.notes) {
    const approval = s.byRecord.get(record);
    const d = approval ? s.decisions.get(approval) : null;
    const at = approval ? indexOf(store).get(approval) : null;
    const rec = at ? proposalsOf(store).byId.get(at.proposal) : null;
    if (!d || d.answer !== 'no' || !rec || rec.author !== actorKey) continue;
    out.push({ record, approval, proposal: rec.id, version: at.version, why: d.why, second: d.second, at: note.at });
  }
  return out.sort((a, b) => a.at - b.at);
}

// The refusal a record of the log "offers" stands for (a "no" of the builder, or of a second
// person), with the actor it was about; or null.
export function refusalOf(store, record) {
  const s = stateOf(store);
  const approval = typeof record === 'string' ? s.byRecord.get(record) : null;
  const d = approval ? s.decisions.get(approval) : null;
  if (!d || d.answer !== 'no') return null;
  const a = actorChangeOf(store, approval);
  return a ? { record, approval, proposal: a.proposal, actor: a.actor, person: a.about, second: d.second, why: d.why, passed: s.notes.has(record) } : null;
}
