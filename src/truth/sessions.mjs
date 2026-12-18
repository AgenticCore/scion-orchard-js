// The sessions of AI actors. This file only reads
// and judges: the door writes the records (door/sessions.mjs), and front/session.mjs is what
// the AI tool server and the command "session event" call.
//
// A SESSION is one run of an AI agent under the identity of one AI actor. It is started with
// THE LIVE GRANT of the builder behind the actor (truth/actors.mjs), and one grant starts
// exactly one session: a session that starts again needs a new grant, and the old one is
// refused. Nothing of a session is kept anywhere else: its state is worked out from the log
// "sessions", and "open" is worked out at the moment it is asked:
//
//   a session is OPEN  while no session-end names it AND its grant is live
//                      (not run out, not ended, not followed by a newer grant).
//
// The records of the log "sessions" (each the signed request itself, truth/ledger.mjs):
//   session-start  { grant }                  the key of the AI actor; grant: its live grant
//   session-ask    { session, entry, tool, what, text }
//                    a permission request to the builder behind the actor. what: 'call' (a
//                    tool of an entry of the register that changes something) or 'question'
//                    (a Connector asks for input that is a decision). text: the question, a
//                    content, or null. It is the ask of an approval of the kind
//                    "session-permission"; the builder decides it.
//   approval-decide { log: 'sessions', approval, answer, why }   the builder's answer
//   session-helper { session, helper, on }    a helper AI started (true) or stopped (false).
//                    A helper has no identity and no grant of its own.
//   session-hand   { session, what, text }    something is handed to the builder: what:
//                    'stop' (the result of a turn), 'failure' (the turn broke off), 'notice'
//                    (a notification). text: a content, or null. It is a card on their board.
//   session-end    { session }                the session ended; its grant is spent
// (grant, session, entry: a 33-byte record id; text, why: a content id; tool, helper: a word.)
//
// THE NOTE OF THE BUILDER. The reason of a refused change reaches the actor only
// when its builder asked for another try (the record offer-note, truth/offers.mjs), and it is
// handed over in the NEXT session only: worked out, written nowhere. A note belongs to the
// first session of that actor that started at or after the moment the builder passed it on.

import { actorOf, grantOf, liveGrant } from './actors.mjs';
import { isWord, ledgerMemory, safeId } from './ledger.mjs';
import { notesFor, setGrantSpent } from './offers.mjs';
import { registerOf } from './registry.mjs';

export const SESSIONS_LOG = 'sessions';
export const SESSION_PERMISSION = 'session-permission';
export const ASK_KINDS = Object.freeze(['call', 'question']);
export const HAND_KINDS = Object.freeze(['stop', 'failure', 'notice']);
// How long a handed result stays a card of the board (as a "to know" notice does).
export const HAND_DAYS = 30;
export const MAX_OPEN_ASKS = 20;
export const MAX_HANDS = 200;
export const MAX_HELPERS = 50;

// ── The fold ─────────────────────────────────────────────────────────────────

const fresh = () => ({ sessions: new Map(), byGrant: new Map(), byActor: new Map(), asks: new Map(), hands: new Map() });

function apply(s, e) {
  const p = e.payload;
  if (e.kind === 'session-start') {
    const grant = safeId(p.grant, 'record');
    if (!grant || s.byGrant.has(grant)) return; // one grant, one session
    const x = { id: e.id, actor: e.who, grant, at: e.time, ended: null, asks: [], hands: [], helpers: new Map(), events: [] };
    s.sessions.set(e.id, x);
    s.byGrant.set(grant, e.id);
    s.byActor.set(e.who, [...(s.byActor.get(e.who) || []), e.id]);
    return;
  }
  if (e.kind === 'approval-decide') {
    const a = s.asks.get(safeId(p.approval, 'record'));
    if (a && !a.decided) a.decided = { answer: p.answer === 'yes' ? 'yes' : 'no', key: e.who, at: e.time, why: safeId(p.why, 'content'), record: e.id };
    return;
  }
  const x = s.sessions.get(safeId(p.session, 'record'));
  if (!x) return;
  if (e.kind === 'session-end') {
    if (!x.ended) x.ended = { at: e.time, by: e.who, record: e.id };
  } else if (e.kind === 'session-ask') {
    const a = { id: e.id, session: x.id, actor: x.actor, entry: safeId(p.entry, 'record'), tool: isWord(p.tool) ? p.tool : '', what: p.what === 'question' ? 'question' : 'call', text: safeId(p.text, 'content'), at: e.time, decided: null };
    s.asks.set(e.id, a);
    x.asks.push(e.id);
  } else if (e.kind === 'session-helper') {
    if (!isWord(p.helper)) return;
    x.helpers.set(p.helper, { on: p.on === true, at: e.time });
    x.events.push({ what: p.on === true ? 'helper-start' : 'helper-stop', helper: p.helper, at: e.time, record: e.id });
  } else if (e.kind === 'session-hand') {
    const h = { id: e.id, session: x.id, actor: x.actor, what: HAND_KINDS.includes(p.what) ? p.what : 'notice', text: safeId(p.text, 'content'), at: e.time };
    s.hands.set(e.id, h);
    x.hands.push(e.id);
  }
}

const stateOf = ledgerMemory(SESSIONS_LOG, fresh, apply);

// ── A session ────────────────────────────────────────────────────────────────

// When the session stopped being open: its own end, or the moment its grant ended or ran
// out; null while it is open at `now`.
function closedAt(store, x, now) {
  const g = grantOf(store, x.grant, now);
  const byGrant = !g ? x.at : g.ended ? g.ended.at : g.until <= now ? g.until : null;
  if (x.ended && (byGrant === null || x.ended.at <= byGrant)) return { at: x.ended.at, how: 'ended' };
  if (byGrant !== null) return { at: byGrant, how: g && g.ended && g.ended.replaced ? 'new-grant' : g && g.ended ? 'grant-ended' : 'grant-ran-out' };
  return null;
}

function shown(store, x, now) {
  const closed = closedAt(store, x, now);
  const a = actorOf(store, x.actor);
  const person = registerOf(store).personOf(x.actor);
  return {
    id: x.id,
    actor: x.actor,
    name: a ? a.name : null,
    person,
    grant: x.grant,
    at: x.at,
    open: closed === null,
    closed,
    ended: x.ended ? { ...x.ended } : null,
    asks: [...x.asks],
    hands: [...x.hands],
    helpers: [...x.helpers].filter(([, h]) => h.on).map(([name]) => name).sort(),
  };
}

export function sessionOf(store, id, now) {
  const x = typeof id === 'string' ? stateOf(store).sessions.get(id) : null;
  return x ? shown(store, x, now) : null;
}

// The session a grant started, or null: a grant starts one session and no second.
export function sessionOfGrant(store, grantId, now) {
  const id = typeof grantId === 'string' ? stateOf(store).byGrant.get(grantId) : null;
  return id ? sessionOf(store, id, now) : null;
}

// Was this grant used up by a session that ended? (Such a grant opens nothing any more,
// although its time has not run out: the read rule "session" and the gate of every call.)
export function grantSpent(store, grantId) {
  const s = stateOf(store);
  const id = typeof grantId === 'string' ? s.byGrant.get(grantId) : null;
  return Boolean(id && s.sessions.get(id).ended);
}
// For actorGate of truth/offers.mjs (this file imports that one, so it is handed over).
setGrantSpent(grantSpent);

// THE LIVE, UNSPENT GRANT OF THIS ACTOR KEY: the one question every place asks before the
// key of an AI actor writes, offers or proposes anything (the workspace, the register, a
// release card, an artifact of a run, the read rule of the grant). A grant whose session
// ended is dead although its time has not run out ("at the end the grant ends").
//   { grant, why }   grant: the grant the actor can act with now, or null; why: when there
//                    is none, the reason in words (no live grant, or a spent one).
// A new place asks this, never liveGrant by itself: liveGrant is for showing a grant and
// for starting its one session.
export function grantToActWith(store, actorKey, now) {
  const g = liveGrant(store, actorKey, now);
  if (!g) return { grant: null, why: 'this AI actor has no live grant from the builder behind it, and an AI actor has no access of its own; the builder gives one (orchard grant give)' };
  if (grantSpent(store, g.id)) return { grant: null, why: 'the session of the grant of this AI actor ended, and with it the grant; the builder behind it gives a new one (orchard grant give)' };
  return { grant: g, why: null };
}
export const usableGrant = (store, actorKey, now) => grantToActWith(store, actorKey, now).grant;

// The open session of this AI actor at `now`, or null: the session of its live grant.
export function openSessionOf(store, actorKey, now) {
  const g = liveGrant(store, actorKey, now);
  if (!g) return null;
  const x = sessionOfGrant(store, g.id, now);
  return x && x.open ? x : null;
}

// The sessions of one actor, oldest first.
export function sessionsOfActor(store, actorKey, now) {
  return (stateOf(store).byActor.get(actorKey) || []).map((id) => sessionOf(store, id, now));
}

// The sessions of the actors of one builder (or of every actor: person null), oldest first.
export function sessionsFor(store, person, now) {
  const register = registerOf(store);
  const out = [];
  for (const x of stateOf(store).sessions.values()) if (person === null || register.personOf(x.actor) === person) out.push(shown(store, x, now));
  return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

// What happened in a session beside its tool calls, oldest first: the helpers that started
// and stopped.
export function helperEvents(store, id) {
  const x = typeof id === 'string' ? stateOf(store).sessions.get(id) : null;
  return x ? x.events.map((ev) => ({ ...ev })) : [];
}

// ── Permission requests ──────────────────────────────────────────────────────

export function askOf(store, id) {
  const a = typeof id === 'string' ? stateOf(store).asks.get(id) : null;
  return a ? { ...a, decided: a.decided ? { ...a.decided } : null } : null;
}

export function asksOf(store, sessionId) {
  const x = typeof sessionId === 'string' ? stateOf(store).sessions.get(sessionId) : null;
  return x ? x.asks.map((id) => askOf(store, id)) : [];
}

// What the builder said about calling this tool of this entry in this session:
// { state: 'yes' | 'no' | 'open', ask } for the last request about it, or null when the
// builder was never asked. A yes and a no both hold for this one session.
export function permissionOf(store, sessionId, entry, tool) {
  const list = asksOf(store, sessionId).filter((a) => a.what === 'call' && a.entry === entry && a.tool === (tool || ''));
  const a = list.at(-1);
  if (!a) return null;
  return { state: a.decided ? a.decided.answer : 'open', ask: a.id };
}

// The approval of one permission request (truth/approvals.mjs says the shape).
function approvalFor(store, a, now) {
  const register = registerOf(store);
  const sponsor = register.personOf(a.actor);
  const session = sessionOf(store, a.session, now);
  const d = a.decided;
  return {
    id: a.id,
    kind: SESSION_PERMISSION,
    log: SESSIONS_LOG,
    // What is approved: this tool of this exact entry (an entry is one exact version), or,
    // for a question, the session it was asked in.
    subject: { id: a.entry || a.session, version: a.tool || null },
    title: a.what === 'question' ? 'answer a question of your AI actor' : 'allow a call of your AI actor',
    about: sponsor,
    asked: a.at,
    // No person asked: the builder's own actor did. The builder alone decides.
    by: null,
    deciders: sponsor ? [sponsor] : [],
    right: null,
    // With no answer the call does not run; when the session is over, the request is over.
    state: d ? d.answer : session && session.open ? 'open' : 'stopped',
    decided: d ? { by: register.personOf(d.key), key: d.key, at: d.at, answer: d.answer, why: d.why, record: d.record } : null,
    due: null,
    session: a.session,
    actor: a.actor,
    entry: a.entry,
    tool: a.tool,
    what: a.what,
    text: a.text,
  };
}

export function openPermissions(store, now) {
  const out = [];
  for (const a of stateOf(store).asks.values()) {
    if (a.decided) continue;
    const v = approvalFor(store, a, now);
    if (v.state === 'open') out.push(v);
  }
  return out.sort((a, b) => a.asked - b.asked || (a.id < b.id ? -1 : 1));
}

export function permissionApproval(store, id, now) {
  const a = typeof id === 'string' ? stateOf(store).asks.get(id) : null;
  return a ? approvalFor(store, a, now) : null;
}

// ── What was handed to the builder ───────────────────────────────────────────

export function handOf(store, id) {
  const h = typeof id === 'string' ? stateOf(store).hands.get(id) : null;
  return h ? { ...h } : null;
}

export function handsOf(store, sessionId) {
  const x = typeof sessionId === 'string' ? stateOf(store).sessions.get(sessionId) : null;
  return x ? x.hands.map((id) => handOf(store, id)) : [];
}

// Everything the AI actors of this builder handed to them, oldest first.
export function handsFor(store, person) {
  const register = registerOf(store);
  const out = [];
  for (const h of stateOf(store).hands.values()) if (register.personOf(h.actor) === person) out.push({ ...h });
  return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

// ── The note of the builder about a refused change ───────────────────────────

// The notes this session is handed: the refusals whose reason the builder passed on, and
// for which this is the first session of the actor that started at or after that moment.
// Each { record, approval, proposal, version, why: the content id of the reason, second, at }.
export function notesOfSession(store, sessionId) {
  const s = stateOf(store);
  const x = typeof sessionId === 'string' ? s.sessions.get(sessionId) : null;
  if (!x) return [];
  const mine = (s.byActor.get(x.actor) || []).map((id) => s.sessions.get(id));
  return notesFor(store, x.actor).filter((n) => {
    const first = mine.find((y) => y.at >= n.at);
    return Boolean(first && first.id === x.id);
  });
}
