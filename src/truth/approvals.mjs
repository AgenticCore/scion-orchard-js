// The approval record: ONE kind of record for every approval.
//
// An approval has two halves, and both are records of the ledger:
//   - the ASK: the record that asks for something that needs a second person. It is the
//     record of the thing itself: the proposal to move a builder in the tree, the share that
//     waits to be confirmed, the hand-over of the store, the release of a lock. It lives in
//     the log of its own area. (A stand-alone ask, for an approval that belongs to no
//     area, is the kind "approval-ask" in the log "approvals".)
//   - the DECISION: one record of the kind "approval-decide", the same for every approval:
//     { log, approval: the id of the ask, answer: 'yes' | 'no', why: the typed reason }.
//     It is kept in the same log as its ask, so that an area works its state out from one
//     log. It is written by door/approvals.mjs and by nothing else.
//
// So an approval says: what is approved (the id of the ask, and the exact version of the
// thing: the ask is a signed record and never changes), who may decide (named persons, or
// the holders of a named right), who decided, when, the answer, and the reason given.
//
// Each area that has approvals tells this file how to find them (registerSubject). The
// To-do board, the count line and "approval list" then show every approval of every area
// in one way.
//
//   registerSubject(kind, {
//     log,                          the ledger log of the area
//     open(store, now)  -> [a]      every approval of this kind that is still open
//     get(store, id)    -> a | null one approval by the id of its ask, open or decided
//     decide(ctx, a, answer) -> { about?, alerts?, also?, then? }   (optional) the area's own
//                                   check when a decision comes in; it may refuse. The effect
//                                   of the decision itself is applied by the area's state,
//                                   when it reads the "approval-decide" record in its log.
//   })
//
//   a = {
//     id          the id of the ask (r_…)
//     kind        the kind of approval, a word ("tree-change", "share-confirm", "handover", …)
//     log         the log it lives in
//     subject     { id, version }: what is approved, as ids or words (never content)
//     title       a few words of the program for the board ("move a builder", "confirm a
//                 share"); never a name, never content
//     about       the person word of the builder it is about, or null
//     asked       when it was asked (milliseconds)
//     by          the person word of the one who asked
//     deciders    [person words] who may decide it NOW, worked out when it is read (so a
//                 rule such as "after 3 working days the person one step further up may
//                 also decide" is a matter of the time handed in)
//     right       a right whose holders may decide as well, or null
//     state       'open' | 'yes' | 'no' | 'lapsed' | 'stopped'
//     decided     { by: person word, key, at, answer, why: content id | null } | null
//     due         when it lapses or is late (milliseconds), or null
//   }
//
// Who may decide never changes because time passed, unless the rule of that kind of
// approval says so itself (the kinds that do are named in their own files).

import { fail } from '../base/errors.mjs';
import { idFromBytes } from '../base/hash.mjs';
import { ledgerMemory } from './ledger.mjs';
import { registerOf } from './registry.mjs';

const subjects = new Map(); // kind -> spec
const byLog = new Map(); // log -> [kind, …]

export function registerSubject(kind, spec) {
  if (subjects.has(kind)) fail('FAULT', `the kind of approval "${kind}" is defined twice`);
  if (typeof spec.open !== 'function' || typeof spec.get !== 'function' || typeof spec.log !== 'string') fail('FAULT', `the kind of approval "${kind}" must say its log, how its open approvals are found, and how one is found`);
  subjects.set(kind, Object.freeze({ ...spec, kind }));
  byLog.set(spec.log, [...(byLog.get(spec.log) || []), kind]);
}

export function subjectKinds() {
  return [...subjects.keys()].sort();
}

export function subjectOf(kind) {
  return subjects.get(kind) || null;
}

// Every open approval of every area, oldest first.
export function openApprovals(store, now) {
  const out = [];
  for (const spec of subjects.values()) out.push(...spec.open(store, now));
  return out.sort((a, b) => a.asked - b.asked || (a.id < b.id ? -1 : 1));
}

// One approval by the id of its ask. log: the log it lives in, when known. now: the time,
// for a kind whose state depends on it (a hand-over that lapsed).
export function approvalOf(store, id, log = null, now = undefined) {
  for (const spec of subjects.values()) {
    if (log && spec.log !== log) continue;
    const a = spec.get(store, id, now);
    if (a) return a;
  }
  return null;
}

// May this key decide this approval now? Returns null when it may, else the reason why not
// (a sentence for the refusal). who: the key row of the register.
export function whyNotDecide(store, a, who) {
  if (a.state !== 'open') return `this was decided already (${a.state})`;
  if (who.kind !== 'person') return 'an approval is decided by a person, with their own key; the key of an AI actor or of a machine cannot decide';
  if (who.person === a.by && !a.selfDecide) return 'nobody decides what they asked for themselves; another person must';
  if (a.deciders.includes(who.person)) return null;
  if (a.right && registerOf(store).holders(a.right).has(who.person)) return null;
  return 'this key is not among those who may decide this';
}

// ── The stand-alone ask (log "approvals") ────────────────────────────────────
// An approval that belongs to no area: one person asks, named persons or the holders of a
// named right decide. Its state is worked out here.

const fresh = () => ({ asks: new Map() });

function apply(state, e) {
  if (e.kind === 'approval-ask') {
    const p = e.payload;
    state.asks.set(e.id, {
      id: e.id,
      kind: 'ask',
      log: 'approvals',
      subject: { id: p.subject instanceof Uint8Array && p.subject.length === 33 ? safeId(p.subject) : String(p.subject ?? ''), version: p.version instanceof Uint8Array && p.version.length === 33 ? safeId(p.version) : p.version ?? null },
      title: typeof p.what === 'string' ? p.what : 'approval',
      about: null,
      asked: e.time,
      by: null,
      byKey: e.who,
      deciders: Array.isArray(p.deciders) ? p.deciders.filter((d) => typeof d === 'string') : [],
      right: typeof p.right === 'string' ? p.right : null,
      why: p.why instanceof Uint8Array ? safeId(p.why) : null,
      state: 'open',
      decided: null,
      due: null,
    });
  } else if (e.kind === 'approval-decide') {
    const id = e.payload.approval instanceof Uint8Array ? safeId(e.payload.approval) : null;
    const a = id ? state.asks.get(id) : null;
    if (a && a.state === 'open') {
      a.state = e.payload.answer === 'yes' ? 'yes' : 'no';
      a.decided = { by: null, key: e.who, at: e.time, answer: a.state, why: e.payload.why instanceof Uint8Array ? safeId(e.payload.why) : null };
    }
  }
}

function safeId(bytes) {
  try {
    return idFromBytes(bytes);
  } catch {
    return null;
  }
}

const asksOf = ledgerMemory('approvals', fresh, apply);

// The person words are looked up when the approval is handed out: the register may have
// changed since the record was written, the record has not.
function shown(store, a) {
  const register = registerOf(store);
  return { ...a, by: register.personOf(a.byKey), deciders: [...a.deciders], decided: a.decided ? { ...a.decided, by: register.personOf(a.decided.key) } : null };
}

registerSubject('ask', {
  log: 'approvals',
  open: (store) => [...asksOf(store).asks.values()].filter((a) => a.state === 'open').map((a) => shown(store, a)),
  get: (store, id) => {
    const a = asksOf(store).asks.get(id);
    return a ? shown(store, a) : null;
  },
});
