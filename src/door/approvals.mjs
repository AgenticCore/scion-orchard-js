// The door's side of the approval record (truth/approvals.mjs says what an
// approval is). Two acts, the same for every kind of approval of every area:
//
//   approval-ask     { what, subject, version, deciders, right, why }
//       a stand-alone ask: "this needs the yes of one of these persons (or of a holder of
//       this right)". what: a word for the board. subject: the id of the thing; version:
//       its exact version (an id) or null. why: the typed reason, a content.
//
//   approval-decide  { log, approval, answer, why }
//       the decision of ANY approval: the id of its ask, 'yes' or 'no', and the typed
//       reason (a content; needed for a "no"). It is refused when the signer may not decide
//       (truth/approvals.mjs, whyNotDecide), when the approval is not open, when a "no"
//       gives no reason, and when the key is the key of an AI actor or of a machine. The
//       record is kept in the log of its ask; the area of that log applies what the
//       decision means when it reads the record.
//
// An area never writes a decision itself, and never decides in its own way: every
// area that adds a kind of approval registers it (registerSubject) and gets this act.

import { fail } from '../base/errors.mjs';
import { approvalOf, subjectOf, whyNotDecide } from '../truth/approvals.mjs';
import { LEDGER_LOGS, idOut, isWord } from '../truth/ledger.mjs';
import { defineAct } from './acts.mjs';

const MIN_REASON = 3;

export const askApproval = defineAct('approval-ask', {
  log: 'approvals',
  fields: ['what', 'subject', 'version', 'deciders', 'right', 'why'],
  by: 'person',
  run(ctx) {
    const p = ctx.payload;
    if (!isWord(p.what)) fail('USAGE', 'an approval says what it is for in one short word');
    if (!(p.subject instanceof Uint8Array) || p.subject.length !== 33) fail('USAGE', 'an approval names the thing it is about by its id');
    if (p.version !== null && p.version !== undefined && (!(p.version instanceof Uint8Array) || p.version.length !== 33)) fail('USAGE', 'the exact version of the thing is named by an id');
    const deciders = Array.isArray(p.deciders) ? p.deciders : [];
    if (deciders.length > 50 || deciders.some((d) => !isWord(d))) fail('USAGE', 'those who may decide are named by their person words, at most 50');
    if (p.right !== null && p.right !== undefined && !isWord(p.right)) fail('USAGE', 'a right is a short word');
    if (!deciders.length && !p.right) fail('USAGE', 'an approval says who may decide: named persons, or the holders of a named right');
    // Somebody other than the asker must be able to decide: nobody decides their own.
    const others = new Set(deciders.filter((d) => d !== ctx.who.person));
    if (p.right) for (const person of ctx.register.holders(p.right)) if (person !== ctx.who.person) others.add(person);
    if (!others.size) fail('NOT_ALLOWED', 'nobody but you could decide this; an approval needs another person');
    for (const person of deciders) if (!ctx.register.personsWith(() => true).has(person)) fail('UNKNOWN', `there is no person "${person}" with a live key in this store`);
    const why = ctx.contentId(p.why, 'the reason of the approval');
    return { result: { state: 'open', deciders: [...others].sort(), why } };
  },
});

export const decideApproval = defineAct('approval-decide', {
  log: (payload) => (typeof payload.log === 'string' ? payload.log : ''),
  fields: ['log', 'approval', 'answer', 'why'],
  // Looked at below, with words of its own: the key of an AI actor cannot decide.
  by: 'any',
  run(ctx) {
    const p = ctx.payload;
    if (!Object.hasOwn(LEDGER_LOGS, p.log)) fail('USAGE', 'a decision names the log of the thing it decides');
    const id = idOut(p.approval, 'record', 'the approval');
    if (p.answer !== 'yes' && p.answer !== 'no') fail('USAGE', 'the answer of a decision is "yes" or "no"');
    const a = approvalOf(ctx.store, id, p.log, ctx.now);
    if (!a) fail('UNKNOWN', `there is no approval ${id} in this store`);
    const no = whyNotDecide(ctx.store, a, ctx.who);
    if (no) fail(a.state === 'open' ? 'NOT_ALLOWED' : 'STALE', no);
    if (ctx.builder && ctx.builder.off) fail('NOT_ALLOWED', 'this builder is switched off');
    let why = null;
    if (p.why !== null && p.why !== undefined) {
      why = ctx.contentId(p.why, 'the reason of the decision');
      const text = ctx.textOf(why) || '';
      if (p.answer === 'no' && [...text.trim()].length < MIN_REASON) fail('NEEDS_REASON', 'a "no" needs a reason: say what is wrong');
    } else if (p.answer === 'no') fail('NEEDS_REASON', 'a "no" needs a reason: say what is wrong');
    // The area's own check (it may refuse, and may add what it writes in the same step).
    const spec = subjectOf(a.kind);
    const more = spec && typeof spec.decide === 'function' ? spec.decide(ctx, a, p.answer) || {} : {};
    return {
      result: { approval: id, kind: a.kind, answer: p.answer },
      about: more.about,
      // An area that hands facts back wants its decision in the admin log.
      logged: Boolean(more.about),
      alerts: more.alerts,
      also: more.also,
      commit: more.commit,
    };
  },
});
