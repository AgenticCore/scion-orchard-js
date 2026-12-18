// The door's side of all data about one person.
// The state, the counts and the one function that shows a person are truth/persons.mjs.
//
// THE NUMBERED POINTS AND THE FUNCTION THAT HOLDS EACH
//
//   1  A name, an e-mail address and a handle live only in the person card; records hold
//      key ids and person words:  truth/card.mjs (encodeCard, cardOf) and "builder add".
//      Here: every act below takes a person word and ids only (personIn,
//      reasonOf); the admin log gets "about" with words and ids (truth/admin-rows.mjs refuses
//      anything else).
//   2  "person report" lists places and counts, never content and never the title of a
//      private thing:  reportOf (truth/persons.mjs: it hands out numbers, key ids, content
//      ids and words; no name, title, path or text), asked through the ask person.report.
//      Imported Git history with a matching old name, "kept as written":  reportOf
//      (imported), oldAuthorOf, carries.
//   3  Who may run it: the person about themselves; HR or the owner about someone else with a
//      typed reason, as a recorded HR process; never an admin alone, a manager or the key of
//      an AI actor:  mayReportAbout, the act person-report (the recorded process) and the
//      ask person.report (by: 'person'; stepFor). Every run is a log row:  the row of the
//      admin log of person-report, and the row of the access log of every run (the read of
//      the point reportPoint). The person is told, unless a hold names them:  the notice
//      source "person-reports" (holdOn).
//   4  "person forget": only a switched-off builder; asked by the person, HR or the owner
//      with a typed reason; an approval record; a second person decides (the owner, or HR
//      when the owner asked); nobody decides their own:  the act person-forget;
//      approvalOfRequest and registerSubject('person-forget') (truth/persons.mjs);
//      whyNotDecide (truth/approvals.mjs) and the act approval-decide (door/approvals.mjs).
//   5  After a yes an admin carries it out; the card, the drafts, the AI memory and the
//      personal notes are hidden with the built hide (priority "personal"); from then on
//      the key id and "name removed":  forgetReady and forgetContents (truth/persons.mjs),
//      the ask person.forget-plan, the command "person forget-now" (front/commands/
//      persons.mjs: it calls hide of door/gray.mjs for each content), the act
//      person-forgotten (it refuses while a content of the plan is not hidden), showPerson
//      (truth/persons.mjs). After the grace period of the leaver's workspace, or earlier on
//      the owner's order:  forgetReady (graceEndOf) and the act person-forget-early. The
//      sealed copies are purged by the built two-admin step, and a hold stops it:  askPurge
//      and purge of door/gray.mjs (refuseHeld). (A hold that names the BUILDER does not
//      reach a card that stands in no change: forgottenOwnerOf is written for it, and the
//      two lines for door/gray.mjs are in forgottenOwnerOf.)
//   6  What always stays: every signed record, who signed a change as a key id, every log
//      row, anything under a hold:  no act here changes or removes a record; the acts only
//      add records to the log "persons"; hide leaves ids and marks (door/gray.mjs).
//   7  Imported Git history keeps its old names as written, and the report says so; a name
//      written by hand inside a note or a file is found only by a search and goes only by
//      hiding that content:  reportOf (imported.says), STAYS (truth/persons.mjs).
//   8  Names that were written into signed key records stay, said plainly:  STAYS; the
//      label of a key is shown as "name removed" for a forgotten person (showKeyName), the
//      record keeps it.
//   9  The honest sentence:  HONEST (truth/persons.mjs), printed by every report.
//
// Acts (log "persons"; each a row of the admin log):
//   person-report        { person, why }
//   person-report-ask    { person }      a switched-off builder asks for their own report
//   person-forget        { person, why }
//   person-forget-early  { request, why }
//   person-forgotten     { request, home, person, contents }
// Asks: person.report, person.forgets, person.forget-plan.

import { decode } from '../base/enc.mjs';
import { fail, isCode } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { companyOf, memberOf } from '../truth/company.mjs';
import { grayOf } from '../truth/gray.mjs';
import { holdOn } from '../truth/holds.mjs';
import { verifySignature } from '../truth/keys.mjs';
import { idOut } from '../truth/ledger.mjs';
import { registerNoticeSource } from '../truth/notices.mjs';
import { HR_RIGHT, builderOfKey, isPerson, ownerPersonOf, peopleState } from '../truth/people.mjs';
import {
  HONEST,
  MAX_FORGET_CONTENTS,
  PERSONS_LOG,
  REPORT_WINDOW_MS,
  STAYS,
  forgetContents,
  forgetReady,
  forgetRequest,
  forgetRequests,
  isForgotten,
  keysOfPerson,
  personAcross,
  removedText,
  reportAsks,
  reportOf,
  reportRecord,
  reportsAbout,
  showPerson,
  standingRequest,
} from '../truth/persons.mjs';
import { registerOf, SPARE_KEY_RIGHT } from '../truth/registry.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { fieldsOf } from './kinds.mjs';
import { openReader } from './reading.mjs';
import { REQUEST_FORMAT, openRequest } from './request.mjs';

const MIN_REASON = 3;
const TOP = Object.freeze(['owner', 'auditor']);

// ── Who is asking ────────────────────────────────────────────────────────────

function isOwner(ctx) {
  if (ctx.who.id === ctx.register.owner) return true;
  return ctx.who.kind === 'person' && !ctx.who.rights.includes(SPARE_KEY_RIGHT) && ctx.who.person === ownerPersonOf(ctx.store);
}
const holdsHr = (ctx) => ctx.who.kind === 'person' && ctx.who.rights.includes(HR_RIGHT);
const isAdmin = (ctx) => ctx.who.kind === 'person' && ctx.who.roles.includes('admin');
const isAuditor = (ctx) => ctx.who.kind === 'person' && ctx.who.roles.includes('auditor');

function reasonOf(ctx, bytes, what) {
  if (!(bytes instanceof Uint8Array)) fail('NEEDS_REASON', `${what} is needed`);
  const id = ctx.contentId(bytes, what);
  if ([...(ctx.textOf(id) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `${what} is needed, in at least ${MIN_REASON} characters`);
  return id;
}

function personIn(text, what = 'the person') {
  if (!isPerson(text)) fail('USAGE', `${what} is named by a person word, such as p-7f3a9c21e0`);
  return text;
}

// Is this person word known to the store: a builder record, or a key of the register?
const known = (store, person) => peopleState(store).builders.has(person) || keysOfPerson(store, person).length > 0;

// Point 3: may this asker run a report about this person? Returns null, or the refusal.
function mayReportAbout(ctx, person) {
  if (ctx.who.kind !== 'person') return 'a report about a person is asked by a person, with their own key; the key of an AI actor or of a machine may not';
  if (person === ctx.who.person) return null;
  if (holdsHr(ctx) || isOwner(ctx)) return null;
  return `a report about someone else is run by a holder of the right ${HR_RIGHT} or by the owner, with a typed reason. An admin alone and a manager may not`;
}

// The point the one read check is asked for, and the access log names, for a report.
const reportPoint = (person) => ({ kind: 'hr', id: `report:${person}`, owner: person });

// ── person-report: the recorded HR process ───────────────────────────────────

defineAct('person-report', {
  log: PERSONS_LOG,
  fields: ['person', 'why'],
  by: 'person',
  admin: 'person-report',
  run(ctx) {
    const person = personIn(ctx.payload.person);
    if (person === ctx.who.person) fail('USAGE', 'a report about yourself needs no recorded HR step: orchard person report');
    const no = mayReportAbout(ctx, person);
    if (no) fail('NOT_ALLOWED', no);
    if (!known(ctx.store, person)) fail('UNKNOWN', `this store knows no person "${person}"`);
    const why = reasonOf(ctx, ctx.payload.why, 'the reason of the report');
    return {
      result: { record: ctx.id, person, why },
      about: { builder: person, by: ctx.who.person, as: holdsHr(ctx) ? 'hr' : 'owner' },
    };
  },
});

// ── The one request a switched-off builder still signs ───────────────────────

// The door refuses every request of a key whose builder is switched off (openRequest,
// door/request.mjs). A leaver may do two things all the same: ask to be forgotten
// (person-forget) and ask for the report about themselves (person-report-ask). Those two
// requests are opened here instead, for exactly that case: ONE signature, of a live key of
// a person, whose builder is switched off; with the same checks as openRequest (size,
// format, kind, store, fields, signature). Everything else stays refused. (The way
// handover-stop does it for a revoked owner key: acts.mjs uses spec.open when it is given.)
const MAX_LEAVER_REQUEST = 64 * 1024;
function openLeaver(store, request, kind) {
  try {
    return openRequest(store, request, kind);
  } catch (err) {
    if (!isCode(err, 'NOT_ALLOWED')) throw err;
    const register = registerOf(store);
    const sigs = request && Array.isArray(request.sigs) ? request.sigs : [];
    if (sigs.length !== 1 || !Array.isArray(sigs[0]) || !(request.body instanceof Uint8Array) || request.body.length > MAX_LEAVER_REQUEST) throw err;
    const key = register.get(sigs[0][0]);
    if (!key || key.revoked || key.kind !== 'person' || key.rights.includes(SPARE_KEY_RIGHT) || key.roles.includes('auditor')) throw err;
    const b = builderOfKey(store, key.id);
    if (!b || !b.off) throw err;
    let parts;
    try {
      parts = decode(request.body);
    } catch {
      throw err;
    }
    if (!Array.isArray(parts) || parts.length !== 4 || parts[0] !== REQUEST_FORMAT || parts[1] !== kind) throw err;
    let storeId = null;
    try {
      storeId = idFromBytes(parts[2], 'record');
    } catch {
      throw err;
    }
    if (storeId !== store.id) throw err;
    const payload = parts[3];
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || payload instanceof Uint8Array) throw err;
    const fields = fieldsOf(kind) || [];
    if (Object.keys(payload).some((k) => !fields.includes(k))) throw err;
    if (!(sigs[0][1] instanceof Uint8Array) || !verifySignature(key.publicKey, request.body, sigs[0][1])) fail('BAD_SIGNATURE', `the signature of "${key.name}" does not verify`);
    return { kind, payload, signers: [key.id], who: key, register };
  }
}

// ── person-report-ask: a switched-off builder asks for their own report ─────
//
// Point 3: a builder may run the report about themselves at any time. A leaver is
// switched off, and every read of theirs is refused (the one read check). The careful
// reading: they SIGN A REQUEST with their own key (as they may sign person-forget); a
// holder of the right hr or the owner sees it in their notices, runs the report as the
// recorded HR step (person-report, with a reason that names the request) and hands the
// result to the person outside the program. Nothing is read by the switched-off key.
defineAct('person-report-ask', {
  log: PERSONS_LOG,
  fields: ['person'],
  // A person's own key. (Not 'builder': the one who asks is switched off.)
  by: 'person',
  admin: 'person-report-ask',
  open: openLeaver,
  run(ctx) {
    const person = personIn(ctx.payload.person);
    if (person !== ctx.who.person) fail('NOT_ALLOWED', 'this request is signed by the person the report is about, with their own key; HR or the owner runs a report about someone else with: orchard person report PERSON --reason "…"');
    const b = peopleState(ctx.store).builders.get(person);
    if (!b) fail('UNKNOWN', `there is no builder "${person}"`);
    if (!b.off) fail('USAGE', 'you are switched on: run the report about yourself at once (orchard person report)');
    const open = reportAsks(ctx.store, person).find((a) => !a.answered);
    if (open) fail('EXISTS', `your request for your report waits already (${open.id}); a holder of the right ${HR_RIGHT} or the owner runs it`);
    const hr = [...ctx.register.holders(HR_RIGHT)].filter((p) => p !== person).sort();
    return {
      result: { request: ctx.id, person, runs: [...new Set([ownerPersonOf(ctx.store), ...hr])] },
      about: { builder: person, asker: person },
      alerts: [{ kind: 'person-report-asked', to: [...TOP], builder: person }],
    };
  },
});

// The request is told to those who may run the report: the owner and the holders of hr.
registerNoticeSource('person-report-asks', (store, person) => {
  const register = registerOf(store);
  if (person !== ownerPersonOf(store) && ![...register.holders(HR_RIGHT)].includes(person)) return [];
  return reportAsks(store)
    .filter((a) => !a.answered && a.person !== person)
    .map((a) => ({ kind: 'to-know', what: 'report-asked', name: a.id, date: a.at, ask: [] }));
});

// The recorded process that opens a report about someone else: the asker's own, about this
// person, written a short while ago. One process, one sitting.
function stepFor(ctx, person, raw) {
  if (!(raw instanceof Uint8Array)) fail('NEEDS_REASON', 'a report about someone else is a recorded HR step: give the reason (orchard person report PERSON --reason "…")');
  const r = reportRecord(ctx.store, idOut(raw, 'record', 'the recorded HR step'));
  if (!r || r.person !== person || r.key !== ctx.who.id) fail('NOT_ALLOWED', 'this is not your recorded HR step for a report about this person');
  if (ctx.now - r.at > REPORT_WINDOW_MS || ctx.now < r.at) fail('STALE', 'this recorded HR step is too old to open a report; record a new one with a reason');
  return r;
}

// ── person.report ────────────────────────────────────────────────────────────

const nameOf = (store) => {
  const row = memberOf(store);
  return row ? row.name : null;
};

defineAsk('person.report', {
  by: 'person',
  run(ctx, args) {
    const person = args.person === undefined || args.person === null ? ctx.who.person : personIn(args.person);
    const no = mayReportAbout(ctx, person);
    if (no) fail('NOT_ALLOWED', no);
    const self = person === ctx.who.person;
    if (!known(ctx.store, person)) fail('UNKNOWN', `this store knows no person "${person}"`);
    const hrStep = self ? null : stepFor(ctx, person, args.record);
    // The read of the report: one row of the access log (also for a refusal).
    ctx.read(reportPoint(person));
    const stores = [{ name: nameOf(ctx.store), home: true, ...reportOf(ctx.store, person, ctx.now) }];
    let left = 0;
    // The other open stores of the company, each through its own read check, with the
    // asker's key as it is registered THERE; the person is matched by key id.
    for (const other of companyOf(ctx.store)) {
      if (other === ctx.store) continue;
      const key = registerOf(other).get(ctx.who.id);
      const there = personAcross(ctx.store, person, other);
      if (!key || key.revoked) {
        left += 1;
        continue;
      }
      if (!there) continue;
      const reader = openReader(other, key, ctx.now);
      let kept;
      try {
        kept = reader.filter([reportPoint(there)]);
      } finally {
        reader.close();
      }
      if (!kept.length) {
        left += 1;
        continue;
      }
      stores.push({ name: nameOf(other), home: false, ...reportOf(other, there, ctx.now) });
    }
    return {
      person,
      shown: showPerson(ctx.store, person),
      self,
      record: hrStep ? hrStep.id : null,
      at: ctx.now,
      stores,
      left,
      told: self ? null : !holdOn(ctx.store, { person }, ctx.now),
      says: HONEST,
      stays: [...STAYS],
    };
  },
});

// The person reads that a report was made about them, unless a hold names them (point 3).
// A report they ran about themselves is no news to them.
registerNoticeSource('person-reports', (store, person, now) => {
  const list = reportsAbout(store, person).filter((r) => r.by !== person);
  if (!list.length || holdOn(store, { person }, now)) return [];
  return list.map((r) => ({ kind: 'to-know', what: 'report-made', name: r.id, date: r.at, ask: r.by ? [r.by] : [] }));
});

// ── person-forget: the request ───────────────────────────────────────────────

defineAct('person-forget', {
  log: PERSONS_LOG,
  fields: ['person', 'why'],
  // A person's own key. (Not 'builder': the leaver, who is switched off, may ask for it;
  // openLeaver opens that one request, which the door refuses otherwise.)
  by: 'person',
  admin: 'person-forget',
  open: openLeaver,
  run(ctx) {
    const person = personIn(ctx.payload.person, 'the builder');
    const b = peopleState(ctx.store).builders.get(person);
    if (!b) fail('UNKNOWN', `there is no builder "${person}"`);
    if (!b.off) fail('NOT_ALLOWED', `the builder "${person}" is still switched on: only a builder who is switched off can be forgotten (orchard builder off)`);
    const self = person === ctx.who.person;
    if (!self && !holdsHr(ctx) && !isOwner(ctx)) fail('NOT_ALLOWED', `a forgetting is asked for by the person themselves, by a holder of the right ${HR_RIGHT} or by the owner`);
    if (isForgotten(ctx.store, person)) fail('STALE', 'this builder was forgotten already');
    const open = standingRequest(ctx.store, person);
    if (open) fail('EXISTS', `a request to forget this builder ${open.state === 'open' ? 'waits for its decision' : 'was approved and waits to be carried out'} already (${open.id})`);
    const why = reasonOf(ctx, ctx.payload.why, 'the reason of the request');
    // Who will decide (point 4): the owner, or HR when the owner asked. Somebody other
    // than the asker must be there.
    const owner = ownerPersonOf(ctx.store);
    const ownerAsked = isOwner(ctx);
    const deciders = ownerAsked ? [...ctx.register.holders(HR_RIGHT)].filter((p) => p !== ctx.who.person && p !== person).sort() : [owner];
    if (!deciders.length) fail('NOT_ALLOWED', `nobody but you could decide this: when the owner asks, a holder of the right ${HR_RIGHT} decides, and no other person holds it`);
    return {
      result: { request: ctx.id, person, state: 'open', deciders, right: ownerAsked ? HR_RIGHT : null, why },
      about: { builder: person, asker: ctx.who.person, as: self ? 'self' : ownerAsked ? 'owner' : 'hr' },
      alerts: [{ kind: 'person-forget-asked', to: [...TOP], builder: person }],
    };
  },
});

// ── person-forget-early: the owner's order ───────────────────────────────────

defineAct('person-forget-early', {
  log: PERSONS_LOG,
  fields: ['request', 'why'],
  by: 'person',
  admin: 'person-forget-early',
  run(ctx) {
    if (!isOwner(ctx)) fail('NOT_ALLOWED', "a forgetting is carried out before the grace period of the leaver's workspace has ended only on the owner's order");
    const id = idOut(ctx.payload.request, 'record', 'the request');
    const a = forgetRequest(ctx.store, id);
    if (!a) fail('UNKNOWN', `there is no request to forget ${id} in this store`);
    if (a.state === 'no') fail('STALE', 'this request was refused');
    if (a.done) fail('STALE', 'this request was carried out already');
    if (a.early) fail('EXISTS', 'the owner ordered this already');
    const why = reasonOf(ctx, ctx.payload.why, 'the reason of the order');
    return {
      result: { request: id, person: a.about, state: a.state, why },
      about: { builder: a.about, request: id },
      alerts: [{ kind: 'person-forget-early', to: [...TOP], builder: a.about }],
    };
  },
});

// ── Carrying it out ──────────────────────────────────────────────────────────

function ready(ctx, raw) {
  const id = idOut(raw, 'record', 'the request');
  const out = forgetReady(ctx.store, id, ctx.now);
  if (out.no) fail(out.no[0], out.no[1]);
  return out;
}

// What the admin is shown before anything is hidden: the ids to hide, never a word of them.
defineAsk('person.forget-plan', {
  by: 'person',
  run(ctx, args) {
    if (!isAdmin(ctx)) fail('NOT_ALLOWED', 'a forgetting is carried out by an admin, with the admin\'s own key');
    ctx.read({ kind: 'log', id: PERSONS_LOG });
    const r = ready(ctx, args.request);
    const plan = forgetContents(ctx.store, r.person, ctx.now);
    return {
      request: r.request.id,
      home: r.home.id,
      person: r.person,
      shown: showPerson(ctx.store, r.person),
      early: r.early,
      graceEnd: r.graceEnd,
      card: plan.card,
      drafts: plan.drafts.length,
      memory: plan.memory.length,
      notes: plan.notes.length,
      all: plan.all,
      todo: plan.todo,
      hold: Boolean(holdOn(ctx.store, { person: r.person }, ctx.now)),
    };
  },
});

defineAct('person-forgotten', {
  log: PERSONS_LOG,
  fields: ['request', 'home', 'person', 'contents'],
  by: 'person',
  admin: 'person-forgotten',
  run(ctx) {
    const p = ctx.payload;
    if (!isAdmin(ctx)) fail('NOT_ALLOWED', 'a forgetting is carried out by an admin, with the admin\'s own key');
    const r = ready(ctx, p.request);
    if (idOut(p.home, 'record', 'the store of the request') !== r.home.id) fail('USAGE', 'the request names another store than the one that holds it');
    if (p.person !== r.person) fail('USAGE', `the request is about "${r.person}" in this store`);
    if (!Array.isArray(p.contents) || p.contents.length > MAX_FORGET_CONTENTS) fail('USAGE', `the hidden contents are a list of at most ${MAX_FORGET_CONTENTS} content ids`);
    const named = new Set(p.contents.map((c) => idOut(c, 'content', 'a hidden content')));
    const plan = forgetContents(ctx.store, r.person, ctx.now);
    if (plan.todo.length) fail('NOT_ALLOWED', `${plan.todo.length} content${plan.todo.length === 1 ? '' : 's'} of this builder (the person card, drafts, AI memory, personal notes) ${plan.todo.length === 1 ? 'is' : 'are'} not hidden yet; hide them first (orchard person forget-now does it)`);
    const all = new Set(plan.all);
    for (const id of named) {
      if (!all.has(id)) fail('USAGE', `the content ${id} is not part of what is forgotten for this builder`);
      if (!grayOf(ctx.store, id)) fail('NOT_ALLOWED', `the content ${id} is not hidden`);
    }
    const hidden = plan.all.filter((id) => grayOf(ctx.store, id));
    return {
      // (shown: as every command shows this person once this record is written.)
      result: { request: r.request.id, person: r.person, shown: removedText(ctx.store, r.person), hidden: hidden.length, card: Boolean(plan.card && grayOf(ctx.store, plan.card)), early: r.early },
      about: { builder: r.person, request: r.request.id, hidden: hidden.length, early: r.early, contents: hidden.slice(0, 50) },
      alerts: [{ kind: 'person-forgotten', to: [...TOP], builder: r.person }],
    };
  },
});

// The payload of a record person-forgotten (for the command). plan: the answer of
// person.forget-plan; hidden: the ids of its contents that are hidden now.
export const forgottenPayload = (plan, hidden) => ({ request: idToBytes(plan.request, 'record'), home: idToBytes(plan.home, 'record'), person: plan.person, contents: hidden.slice(0, MAX_FORGET_CONTENTS).map((id) => idToBytes(id, 'content')) });

// ── person.forgets: the requests ─────────────────────────────────────────────

defineAsk('person.forgets', {
  by: 'person',
  run(ctx, args) {
    const all = args.all === true;
    const top = isOwner(ctx) || isAdmin(ctx) || isAuditor(ctx);
    let list = forgetRequests(ctx.store).filter((a) => all || a.state === 'open' || (a.state === 'yes' && !a.done));
    if (top) ctx.read({ kind: 'log', id: PERSONS_LOG });
    else {
      // HR sees every request; a person sees the request about themselves.
      list = list.filter((a) => holdsHr(ctx) || a.about === ctx.who.person);
      const kept = new Set(ctx.filter(list.map((a) => ({ kind: 'hr', id: `forget:${a.id}`, owner: a.about }))).map((pt) => pt.id));
      list = list.filter((a) => kept.has(`forget:${a.id}`));
    }
    return {
      requests: list.map((a) => ({
        id: a.id,
        person: a.about,
        shown: showPerson(ctx.store, a.about),
        asked: a.asked,
        by: a.by,
        state: a.done ? 'carried-out' : a.state,
        deciders: a.deciders,
        right: a.right,
        decided: a.decided ? { by: a.decided.by, at: a.decided.at, answer: a.decided.answer } : null,
        early: Boolean(a.early),
        done: a.done ? { by: a.done.by, at: a.done.at } : null,
      })),
    };
  },
});
