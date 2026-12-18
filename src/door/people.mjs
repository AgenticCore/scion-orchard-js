// The door's side of the builders, the teams and who reports to whom. The state is worked out in truth/people.mjs; the person card is
// truth/card.mjs.
//
// Acts (log "people"; each is on the short list of the admin log):
//   builder-add  { key, card, fn, team, manager, as, why }   the owner or an admin. It names
//                the keys of that person: every live key with that person word is tied to
//                the builder. By the owner (as 'owner') it applies at once; by an admin (as
//                'admin') the function, team and manager wait for an approval: admins only
//                carry out.
//   builder-off  { person, why }      the owner, an admin or a holder of the right hr: a
//                leaver's access stops at once; the answer names the keys refused from now on.
//                A builder who holds the admin role or is the auditor: only the owner key, or
//                two admins in one request (one admin alone must not switch another admin off, with no
//                review and no way back).
//                One admin alone uses the emergency path first (door/emergency.mjs), which
//                is reviewed and gives back on a "no".
//   builder-on   { person, why }      the owner key switches a builder on again who was
//                switched off by mistake; a reason, an alert to all; nothing is erased
//   team-add     { team, why }        the owner or an admin
//   tree-propose { person, manager, team, fn, why }   one kind of proposal
//   team-member  { person, team, put, why }   put true: files the proposal; put false: out
//                at once, by the builder's manager or that team's approver for the builder
//   hr-fact      { person, fact, team, manager, fn, why, held? }   a signed fact from the HR
//                system. A "left" about an admin or the auditor (not from the owner key) is
//                sent with held: true: it switches nobody off and waits for the owner
//   top-set      { person }           the owner names the top of the tree (and who approves
//                for the owner); the owner's own person word sets it back
// A decision is the act approval-decide of door/approvals.mjs; truth/people.mjs applies it.
//
// Asks: builder.list, builder.show, team.list, tree.show, tree.gaps, hr.view. Each reads
// through the one read check with points of the kinds builder, team, tree, hr and card.
//
// THE RULES AND THE CODE THAT HOLDS EACH
//
// The rules of the tree:
//   1 Nobody is given a level; a function, teams, a manager:  the builder shape (truth/
//     people.mjs, frozen); no field "level" exists in any record.
//   2 What a builder reads:  not here: the read rules of door/rights.mjs ask builderOf(…).teams; the
//     items (door/items.mjs) and shares (door/shares.mjs) ask isAbove, reportsOf, upLine.
//   3 Private things and the person:  the card point { kind: 'card', owner } (cardShown);
//     hr.view gives no content (hrView).
//   4 The worked-out words, nothing set by hand, a title gives nothing:  wordV and mayDo
//     (truth/people.mjs); no act sets a word.
//   5 Proposed by a manager, approved one step up, nobody their own, the owner for the top,
//     widening waits, narrowing at once, HR never widens:  proposeChange, decidersV
//     (truth/people.mjs), whyNotDecide (truth/approvals.mjs), teamMember (out at once),
//     hrFact.
//   6 A missing or switched-off manager gives no extra reading; a list for a named person:
//     lineV (isAbove stops at the break), gapsOf, gapRows; the ask tree.gaps (gapWatcher).
//   7 Restricted:  the read rules (door/rights.mjs), not this file.
//   8 The notice, the list, the review:  door/rights.mjs and door/cycles.mjs.
//
// The rules of a change to the tree:
//   1 One kind of proposal, an approval record, on the board of who may decide:
//     tree-propose (proposeChange); registerSubject('tree-change') (truth/people.mjs); the
//     approvals source of the board (truth/board.mjs) shows it.
//   2 The manager proposes; for a move the new manager; never the builder:  proposeChange
//     (proposerCheck).
//   3 The approver is one step above the proposer; for the top, the owner or the named top:
//     approverOfV, decidersV (truth/people.mjs); top-set (setTop).
//   4 Putting in waits; taking out applies at once by the manager or the team's approver:
//     teamMember; the fold "team-member" (truth/people.mjs).
//   5 The old manager sees the move and cannot block it:  decidersV leaves the old manager
//     out; the notice source "people-moves" (movesSeenBy); the old manager may still take the
//     builder out of a team (teamMember).
//   6 A change of function waits:  every change of function is a proposal (proposeChange,
//     hrFact).
//   7 A mixed change is one proposal with one approval:  partsOf (truth/people.mjs).
//   8 After 3 working days the person one step above the approver may also decide, not
//     higher than the owner:  decidersV (STEP_UP_DAYS, addWorkingDays).
//   9 Admins only carry out; nothing changes without an approval record but a narrowing:
//     builder-add by an admin (as 'admin') opens the approval; tree-propose and team-member
//     take no admin role into account; the fold applies a change only at its "yes".
//   10 HR may narrow or switch off at once, never widen:  hrFact and the fold "hr-fact".
//   11 A log row for every proposal, decision and narrowing; an alert to the auditor when a
//     change widens reading of an internal or notes store:  "admin" on every act here (about:
//     builder, proposer, approvers); decide of registerSubject('tree-change') (the alert
//     "tree-widen"); widenAlerts for a builder added by the owner. (A decision gets its row
//     only when it raises an alert: approval-decide is not on the short list; see the reply.)

import { fail } from '../base/errors.mjs';
import { cardOf, isCard } from '../truth/card.mjs';
import { idOut, wordIn } from '../truth/ledger.mjs';
import { registerNoticeSource } from '../truth/notices.mjs';
import {
  HR_FACTS,
  HR_RIGHT,
  WIDE_CLASSES,
  builderOf,
  builders,
  changesOf,
  draftDeciders,
  gapRows,
  hrEvents,
  hrFacts,
  isAbove,
  isBuilder,
  isPerson,
  keysOf,
  managerOf,
  mayDo,
  movesSeenBy,
  narrowingsOf,
  ownerPersonOf,
  partsOf,
  peopleState,
  reportsOf,
  stepUp,
  teamMembers,
  teamOf,
  teams,
  teamsIn,
  topOf,
  treeRows,
  upLine,
  wordOf,
} from '../truth/people.mjs';
import { showPerson } from '../truth/persons.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';

const LOG = 'people';
const ALL = Object.freeze(['owner', 'auditor', 'admins']);
const MIN_REASON = 3;
const MAX_LIST = 50;

// ── Helpers ──────────────────────────────────────────────────────────────────

const isOwnerKey = (ctx) => ctx.who.id === ctx.register.owner;
const isAdmin = (ctx) => ctx.who.roles.includes('admin');
const holdsHr = (ctx) => ctx.who.rights.includes(HR_RIGHT);

function reasonOf(ctx, bytes, what) {
  if (!(bytes instanceof Uint8Array)) fail('NEEDS_REASON', `${what} is needed`);
  const id = ctx.contentId(bytes, what);
  if ([...(ctx.textOf(id) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `${what} is needed, in at least ${MIN_REASON} characters`);
  return id;
}

function personIn(text, what) {
  if (!isPerson(text)) fail('USAGE', `${what} is a person word, such as p-7f3a9c21e0`);
  return text;
}

function liveBuilder(store, person, what = 'the builder') {
  const b = builderOf(store, personIn(person, what));
  if (!b || !peopleState(store).builders.has(person)) fail('UNKNOWN', `there is no builder "${person}"; add one first (orchard builder add)`);
  if (b.off) fail('NOT_ALLOWED', `the builder "${person}" is switched off`);
  return b;
}

// The role that makes switching this person off a dangerous act: 'admin' or 'auditor'
// when a live key of theirs holds it, else null.
function roleHeld(register, person) {
  const keys = register.list().filter((k) => !k.revoked && k.kind === 'person' && k.person === person);
  if (keys.some((k) => k.roles.includes('admin'))) return 'admin';
  return keys.some((k) => k.roles.includes('auditor')) ? 'auditor' : null;
}

// How many different admins signed this request, the builder it is about not counted.
const twoAdmins = (ctx, about) => new Set(ctx.signers.map((id) => ctx.register.get(id)).filter((k) => k && !k.revoked && k.kind === 'person' && k.roles.includes('admin') && k.person !== about).map((k) => k.person)).size;

const optWord = (v, what) => (v === null || v === undefined ? null : wordIn(v, what));
const optPerson = (v, what) => (v === null || v === undefined ? null : personIn(v, what));

function teamsOf(ctx, v) {
  if (v === null || v === undefined) return [];
  const list = Array.isArray(v) ? v : [v];
  if (list.length > 20) fail('USAGE', 'at most 20 teams at a time');
  for (const t of list) {
    wordIn(t, 'a team');
    if (!teamOf(ctx.store, t)) fail('UNKNOWN', `there is no team "${t}"; make it first (orchard team add)`);
  }
  return teamsIn(list);
}

// A manager named in a request: a builder who is switched on, or the top, or the owner.
function managerIn(ctx, person, of) {
  const top = topOf(ctx.store);
  const owner = ownerPersonOf(ctx.store);
  if (person === of) fail('NOT_ALLOWED', 'nobody is their own manager');
  if (person !== top && person !== owner && !isBuilder(ctx.store, person)) fail('UNKNOWN', `the manager "${person}" is not a builder who is switched on`);
  if (of && isAbove(ctx.store, of, person)) fail('NOT_ALLOWED', `this would make a loop: "${person}" reports to "${of}"`);
  return person;
}

const widenAlerts = (ctx, widens, builder) => (widens && WIDE_CLASSES.includes(ctx.rules['store.class']) ? [{ kind: 'tree-widen', to: ['auditor'], builder }] : []);

const capped = (list) => list.slice(0, MAX_LIST);

// Further parts of the HR view and of the list of gaps (the empty
// team places, the Playbooks with no owner or retired). Another area adds a part with
// addViewPart(ask, name, fn): fn(ctx, scope) -> plain data, facts only, read through
// ctx.filter. scope of 'hr.view': { whole, mine(person), only }; of 'tree.gaps': {}.
const viewParts = { 'hr.view': [], 'tree.gaps': [] };
export function addViewPart(ask, name, fn) {
  if (!Object.hasOwn(viewParts, ask) || typeof name !== 'string' || typeof fn !== 'function') fail('FAULT', 'a part of a view names its ask, its name and its function');
  if (viewParts[ask].some((p) => p.name === name)) fail('FAULT', `the part "${name}" of ${ask} is defined twice`);
  viewParts[ask].push({ name, fn });
}
const viewPartsOf = (ask, ctx, scope) => Object.fromEntries(viewParts[ask].map((p) => [p.name, p.fn(ctx, scope)]));

// ── builder-add ──────────────────────────────────────────────────────────────

defineAct('builder-add', {
  log: LOG,
  fields: ['key', 'card', 'fn', 'team', 'manager', 'as', 'why'],
  by: 'person',
  admin: 'builder-add',
  run(ctx) {
    const p = ctx.payload;
    const as = isOwnerKey(ctx) ? 'owner' : isAdmin(ctx) ? 'admin' : null;
    if (!as) fail('NOT_ALLOWED', 'a builder is added by the owner or an admin');
    if (p.as !== as) fail('USAGE', `the request says it is sent as "${String(p.as).slice(0, 20)}", but it is signed as "${as}"`);
    const keyId = idOut(p.key, 'key', 'the key of the builder');
    const k = ctx.register.get(keyId);
    if (!k || k.revoked) fail('UNKNOWN', `the key ${keyId} is not a live key of this store; register it first (orchard key add)`);
    if (k.kind !== 'person') fail('NOT_ALLOWED', 'a builder is added with a key of a person; an AI actor or a machine works for a builder');
    const person = k.person;
    if (peopleState(ctx.store).builders.has(person)) fail('EXISTS', `"${person}" is a builder already (orchard builder show ${person})`);
    let card = null;
    if (p.card !== null && p.card !== undefined) {
      card = ctx.contentId(p.card, 'the person card');
      if (!isCard(ctx.store.content.get(card))) fail('USAGE', 'the person card is not in the form of a person card');
    }
    const fn = optWord(p.fn, 'the function');
    const team = teamsOf(ctx, p.team);
    const manager = optPerson(p.manager, 'the manager');
    if (manager) managerIn(ctx, manager, person);
    const why = reasonOf(ctx, p.why, 'the reason');
    const parts = partsOf({ fn, team, manager });
    const keys = keysOf(ctx.store, person);
    const waits = Boolean(parts) && as === 'admin';
    const d = waits ? draftDeciders(ctx.store, { person, parts, route: 'review', by: ctx.who.person }, ctx.now) : null;
    return {
      result: { person, keys, card, fn, teams: team, manager, applied: !waits, change: waits ? ctx.id : null, deciders: d ? d.deciders : [], why },
      about: { builder: person, key: keyId, keys: capped(keys), fn, team, manager, as, approvers: d ? d.deciders : null },
      alerts: waits ? [] : widenAlerts(ctx, team.length > 0, person),
    };
  },
});

// ── builder-off ──────────────────────────────────────────────────────────────

defineAct('builder-off', {
  log: LOG,
  fields: ['person', 'why'],
  by: 'person',
  admin: 'builder-off',
  run(ctx) {
    if (!isOwnerKey(ctx) && !isAdmin(ctx) && !holdsHr(ctx)) fail('NOT_ALLOWED', 'a builder is switched off by the owner, an admin or a holder of the right hr');
    const person = ctx.payload.person;
    liveBuilder(ctx.store, person);
    if (person === ownerPersonOf(ctx.store)) fail('NOT_ALLOWED', 'the owner is not switched off: the store is handed over first (orchard key handover)');
    // Switching off an admin or the auditor stops every key of theirs: it is an act on an
    // admin or the auditor, one of the dangerous acts.
    const role = roleHeld(ctx.register, person);
    if (role && !ctx.signers.includes(ctx.register.owner) && twoAdmins(ctx, person) < 2) {
      fail(
        'NOT_ALLOWED',
        role === 'admin'
          ? `"${person}" holds the admin role: switching them off is an act of the owner, or of two admins together (orchard builder off … --also KEY-FILE). One admin alone first takes the admin role by the emergency path, which is reviewed (orchard key take), and then switches the builder off`
          : `"${person}" is the auditor: switching them off is an act of the owner, or of two admins together (orchard builder off … --also KEY-FILE)`,
      );
    }
    const why = reasonOf(ctx, ctx.payload.why, 'the reason');
    const keys = keysOf(ctx.store, person);
    return {
      result: { person, keys, why },
      about: { builder: person, keys: capped(keys), count: keys.length },
      alerts: [{ kind: 'builder-off', to: [...ALL], builder: person }],
    };
  },
});

// ── builder-on ───────────────────────────────────────────────────────────────

// A builder who was switched off by mistake is switched on again by the owner key, with a
// reason; the owner, the auditor and every admin are told. Nothing is erased: the record of
// the switch-off stays, and so does what it ended (a change of the tree that waited then
// stays stopped; a share that ended stays ended; a key that was revoked stays revoked).
defineAct('builder-on', {
  log: LOG,
  fields: ['person', 'why'],
  by: 'person',
  admin: 'builder-on',
  run(ctx) {
    if (!isOwnerKey(ctx)) fail('NOT_ALLOWED', 'a builder who was switched off is switched on again by the owner key');
    const person = personIn(ctx.payload.person, 'the builder');
    const b = peopleState(ctx.store).builders.get(person);
    if (!b) fail('UNKNOWN', `there is no builder "${person}"`);
    if (!b.off) fail('USAGE', `the builder "${person}" is switched on`);
    const why = reasonOf(ctx, ctx.payload.why, 'the reason');
    const keys = keysOf(ctx.store, person);
    return {
      result: { person, keys, why },
      about: { builder: person, keys: capped(keys), count: keys.length },
      alerts: [{ kind: 'builder-on', to: [...ALL], builder: person }],
    };
  },
});

// ── team-add ─────────────────────────────────────────────────────────────────

defineAct('team-add', {
  log: LOG,
  fields: ['team', 'why'],
  by: 'person',
  admin: 'team-add',
  run(ctx) {
    if (!isOwnerKey(ctx) && !isAdmin(ctx)) fail('NOT_ALLOWED', 'a team is made by the owner or an admin');
    const team = wordIn(ctx.payload.team, 'the team');
    if (teamOf(ctx.store, team)) fail('EXISTS', `the team "${team}" exists already`);
    const why = reasonOf(ctx, ctx.payload.why, 'the reason');
    return { result: { team, why }, about: { team } };
  },
});

// ── tree-propose (and team-member put in) ───────────────────────────────────

// Tree-change rule 2: who may propose this change of this builder.
function proposerCheck(ctx, b, parts) {
  const me = ctx.who.person;
  if (me === b.person) fail('NOT_ALLOWED', 'nobody proposes a change of their own manager, team or function; your manager does');
  if (parts.setManager) {
    if (me !== parts.manager) fail('NOT_ALLOWED', `a move to a new manager is proposed by the new manager ("${parts.manager}")`);
    return;
  }
  const manager = managerOf(ctx.store, b.person) ?? topOf(ctx.store);
  if (me !== manager) fail('NOT_ALLOWED', `a change of team or function of "${b.person}" is proposed by their manager ("${manager}")`);
}

function proposeChange(ctx, person, raw) {
  const b = liveBuilder(ctx.store, person);
  const fn = optWord(raw.fn, 'the function');
  const team = teamsOf(ctx, raw.team);
  const manager = optPerson(raw.manager, 'the new manager');
  if (manager) {
    managerIn(ctx, manager, b.person);
    if (manager === (b.manager ?? topOf(ctx.store))) fail('USAGE', `"${b.person}" reports to "${manager}" already`);
  }
  for (const t of team) if (b.teams.includes(t)) fail('USAGE', `"${b.person}" is in the team "${t}" already`);
  if (fn && fn === b.fn) fail('USAGE', `"${b.person}" has the function "${fn}" already`);
  const parts = partsOf({ fn, team, manager });
  if (!parts) fail('USAGE', 'say what changes: a new manager, a team or a function');
  proposerCheck(ctx, b, parts);
  const d = draftDeciders(ctx.store, { person: b.person, parts, route: 'proposed', by: ctx.who.person }, ctx.now);
  if (!d.deciders.length) fail('NOT_ALLOWED', 'nobody could approve this change; the owner names the top of the tree first (orchard tree top)');
  return {
    result: { change: ctx.id, person: b.person, state: 'open', manager, teams: team, fn, deciders: d.deciders },
    about: { builder: b.person, proposer: ctx.who.person, approvers: d.deciders, manager, team, fn, old: manager ? b.manager : null },
  };
}

// Tree-change rule 6: a change of function alone that gives the builder's AI
// actors no new Plugin applies at once; one that gives a new Plugin waits. The personas
// (door/personas.mjs) hand the rule in: fn(ctx, change) -> null | { atOnce, gives, unlimited,
// held }. With no rule handed in, every change of function waits, as before. The change is
// carried out by the fold of the log (truth/people.mjs), never by this answer.
let functionRule = null;
export function setFunctionRule(fn) {
  if (typeof fn !== 'function' || functionRule) fail('FAULT', 'the rule of a change of function is handed in once, as a function');
  functionRule = fn;
}

defineAct('tree-propose', {
  log: LOG,
  fields: ['person', 'manager', 'team', 'fn', 'why'],
  by: 'person',
  admin: 'tree-propose',
  run(ctx) {
    const p = ctx.payload;
    const out = proposeChange(ctx, p.person, p);
    const why = reasonOf(ctx, p.why, 'the reason of the change');
    const rule = functionRule ? functionRule(ctx, out.result) : null;
    if (rule && rule.atOnce) return { result: { ...out.result, state: 'applied', applied: true, deciders: [], gives: [], why }, about: { ...out.about, approvers: null, applied: true } };
    return { ...out, result: { ...out.result, applied: false, gives: rule ? rule.gives : [], unlimited: Boolean(rule && rule.unlimited), why } };
  },
});

// ── team-member ──────────────────────────────────────────────────────────────

defineAct('team-member', {
  log: LOG,
  fields: ['person', 'team', 'put', 'why'],
  by: 'person',
  admin: 'team-member',
  run(ctx) {
    const p = ctx.payload;
    if (typeof p.put !== 'boolean') fail('USAGE', 'say whether the builder is put in (true) or taken out (false)');
    const team = wordIn(p.team, 'the team');
    if (p.put) {
      const out = proposeChange(ctx, p.person, { team });
      const why = reasonOf(ctx, p.why, 'the reason');
      return { ...out, result: { ...out.result, put: true, applied: false, why } };
    }
    const b = liveBuilder(ctx.store, p.person);
    if (!b.teams.includes(team)) fail('USAGE', `"${b.person}" is not in the team "${team}"`);
    // Tree-change rule 4: the builder's manager, or that team's approver for this builder (the one
    // who would approve putting them in: one step above their manager).
    const manager = managerOf(ctx.store, b.person) ?? topOf(ctx.store);
    const approver = stepUp(ctx.store, manager) ?? ownerPersonOf(ctx.store);
    const me = ctx.who.person;
    if (me !== manager && me !== approver) fail('NOT_ALLOWED', `a builder is taken out of a team by their manager ("${manager}") or that team's approver ("${approver}")`);
    const why = reasonOf(ctx, p.why, 'the reason');
    return {
      result: { person: b.person, team, put: false, applied: true, why },
      about: { builder: b.person, team, by: me, narrows: true },
    };
  },
});

// ── hr-fact ──────────────────────────────────────────────────────────────────

defineAct('hr-fact', {
  log: LOG,
  fields: ['person', 'fact', 'team', 'manager', 'fn', 'why', 'held'],
  by: 'person',
  admin: 'hr-fact',
  run(ctx) {
    const p = ctx.payload;
    if (p.held !== undefined && p.held !== null && (p.held !== true || p.fact !== 'left')) fail('USAGE', 'only a fact "left" can be sent as held, and then it says held: true');
    if (!holdsHr(ctx) && !isOwnerKey(ctx)) fail('NOT_ALLOWED', `a fact from the HR system is brought in by a key with the right ${HR_RIGHT}, or by the owner`);
    if (!HR_FACTS.includes(p.fact)) fail('USAGE', `an HR fact is one of: ${HR_FACTS.join(', ')}`);
    const person = personIn(p.person, 'the builder');
    const why = reasonOf(ctx, p.why, 'the reason');
    const fn = optWord(p.fn, 'the function');
    const team = teamsOf(ctx, p.team);
    const manager = optPerson(p.manager, 'the manager');
    const state = peopleState(ctx.store);
    const b = state.builders.get(person);
    const base = { builder: person, fact: p.fact, by: ctx.who.person };
    if (!b || b.off) {
      if (p.fact !== 'joined') fail(b ? 'NOT_ALLOWED' : 'UNKNOWN', b ? `the builder "${person}" is switched off` : `there is no builder "${person}"`);
      if (team.length || manager || fn) fail('USAGE', 'a fact "joined" for a person who is not a builder yet is noted only: the owner or an admin adds the builder (orchard builder add)');
      return { result: { person, fact: p.fact, effect: 'noted', change: null, deciders: [], keys: [], why }, about: { ...base, effect: 'noted' } };
    }
    if (p.fact === 'left') {
      if (person === ownerPersonOf(ctx.store)) fail('NOT_ALLOWED', 'the owner is not switched off: the store is handed over first (orchard key handover)');
      // A fact "left" about an admin or the auditor, from anyone but the owner key, switches
      // nobody off: it is kept ("held") and waits for the owner, who is told and switches
      // the builder off (orchard builder off). The request says so itself (held: true), so
      // that the record alone tells what it did, whatever roles the builder holds later.
      const role = isOwnerKey(ctx) ? null : roleHeld(ctx.register, person);
      if (Boolean(role) !== (p.held === true)) {
        fail(role ? 'NOT_ALLOWED' : 'USAGE', role ? `"${person}" ${role === 'admin' ? 'holds the admin role' : 'is the auditor'}: a fact "left" about them switches nobody off by itself; it waits for the owner. Send it as a held fact (orchard hr fact sends it so)` : 'a fact is sent as held only when it is a "left" about an admin or the auditor, from another key than the owner key');
      }
      if (role) {
        return {
          result: { person, fact: 'left', effect: 'waits', change: null, deciders: [ownerPersonOf(ctx.store)], keys: [], why },
          about: { ...base, effect: 'waits' },
          alerts: [{ kind: 'hr-left-waits', to: ['owner'], builder: person }],
        };
      }
      const keys = keysOf(ctx.store, person);
      return {
        result: { person, fact: 'left', effect: 'applied', change: null, deciders: [], keys, why },
        about: { ...base, effect: 'applied', keys: capped(keys) },
        alerts: [{ kind: 'builder-off', to: [...ALL], builder: person }],
      };
    }
    if (p.fact === 'team-out') {
      if (!team.length) fail('USAGE', 'a fact "team-out" names the team');
      const out = team.filter((t) => b.teams.has(t));
      return { result: { person, fact: 'team-out', effect: out.length ? 'applied' : 'noted', change: null, deciders: [], keys: [], why }, about: { ...base, effect: out.length ? 'applied' : 'noted', team: out, narrows: out.length > 0 } };
    }
    if (p.fact === 'team-in' && !team.length) fail('USAGE', 'a fact "team-in" names the team');
    if (p.fact === 'manager' && !manager) fail('USAGE', 'a fact "manager" names the manager');
    if (p.fact === 'function' && !fn) fail('USAGE', 'a fact "function" names the function');
    if (manager) managerIn(ctx, manager, person);
    const parts = partsOf({ fn, team: team.filter((t) => !b.teams.has(t)), manager: manager && manager !== (b.manager ?? topOf(ctx.store)) ? manager : null });
    if (!parts) return { result: { person, fact: p.fact, effect: 'noted', change: null, deciders: [], keys: [], why }, about: { ...base, effect: 'noted' } };
    // An HR fact never widens; it opens a review one step up.
    const d = draftDeciders(ctx.store, { person, parts, route: 'review', by: ctx.who.person }, ctx.now);
    return {
      result: { person, fact: p.fact, effect: 'review', change: ctx.id, deciders: d.deciders, keys: [], why },
      about: { ...base, effect: 'review', approvers: d.deciders, team: parts.teams, manager: parts.manager, fn: parts.fn },
    };
  },
});

// ── top-set ──────────────────────────────────────────────────────────────────

defineAct('top-set', {
  log: LOG,
  fields: ['person'],
  by: 'person',
  admin: 'top-set',
  run(ctx) {
    if (!isOwnerKey(ctx)) fail('NOT_ALLOWED', 'the top of the tree is named by the owner key');
    const person = personIn(ctx.payload.person, 'the top of the tree');
    const owner = ownerPersonOf(ctx.store);
    if (person !== owner && !isBuilder(ctx.store, person)) fail('UNKNOWN', `"${person}" is not a builder who is switched on`);
    return {
      result: { top: person, before: topOf(ctx.store) },
      about: { top: person, before: topOf(ctx.store) },
      alerts: [{ kind: 'top-set', to: [...ALL], top: person }],
    };
  },
});

// ── Asks ─────────────────────────────────────────────────────────────────────

const builderPoint = (person) => ({ kind: 'builder', id: person });

function builderOut(store, b) {
  const word = wordOf(store, b.person);
  // shown: the builder as a command prints them: the person
  // word; for a forgotten person the key id and "name removed".
  return { person: b.person, shown: showPerson(store, b.person), fn: b.fn, teams: [...b.teams], manager: b.manager ?? (b.person === topOf(store) ? null : topOf(store)), word, off: b.off, since: b.since };
}

// The card's words when the asker may read the card; else the person word only.
function cardShown(ctx, b) {
  if (!b.card) return { state: 'none', name: null, email: null, handle: null };
  const c = cardOf(ctx.store, b.card);
  if (c.state === 'removed') return c;
  const kept = ctx.filter([{ kind: 'card', id: b.card, owner: b.person }]);
  if (!kept.length || c.state !== 'shown') return { state: kept.length ? c.state : 'not-shown', name: null, email: null, handle: null };
  return c;
}

defineAsk('builder.list', {
  run(ctx, args) {
    const all = args.all === true;
    const list = builders(ctx.store).filter((b) => all || !b.off);
    const kept = new Set(ctx.filter(list.map((b) => builderPoint(b.person))).map((pt) => pt.id));
    return { builders: list.filter((b) => kept.has(b.person)).map((b) => builderOut(ctx.store, b)) };
  },
});

defineAsk('builder.show', {
  run(ctx, args) {
    const person = personIn(args.person, 'the builder');
    const b = builderOf(ctx.store, person);
    if (!b || !peopleState(ctx.store).builders.has(person)) fail('UNKNOWN', `there is no builder "${person}"`);
    ctx.read(builderPoint(person));
    const out = builderOut(ctx.store, b);
    const line = upLine(ctx.store, person);
    return {
      ...out,
      reports: reportsOf(ctx.store, person),
      mayDo: mayDo(out.word),
      line: line.line,
      broken: line.broken,
      keys: keysOf(ctx.store, person),
      card: cardShown(ctx, b),
    };
  },
});

defineAsk('team.list', {
  run(ctx) {
    const list = teams(ctx.store);
    const kept = new Set(ctx.filter(list.map((t) => ({ kind: 'team', id: t.team }))).map((pt) => pt.id));
    return { teams: list.filter((t) => kept.has(t.team)).map((t) => ({ team: t.team, since: t.since, members: teamMembers(ctx.store, t.team) })) };
  },
});

defineAsk('tree.show', {
  run(ctx) {
    const rows = treeRows(ctx.store);
    const kept = new Set(ctx.filter(rows.map((r) => ({ kind: 'tree', id: r.person }))).map((pt) => pt.id));
    return { top: topOf(ctx.store), owner: ownerPersonOf(ctx.store), rows: rows.filter((r) => kept.has(r.person)) };
  },
});

// Who gets the list of gaps: the owner, and the builder the owner named as the
// top of the tree (who approves for the owner).
const gapWatcher = (ctx) => ctx.who.id === ctx.register.owner || ctx.person === ownerPersonOf(ctx.store) || ctx.person === topOf(ctx.store);

defineAsk('tree.gaps', {
  by: 'person',
  run(ctx) {
    if (!gapWatcher(ctx)) fail('NOT_ALLOWED', 'the list of gaps in the tree is for the owner, or for the builder the owner named as the top');
    const rows = gapRows(ctx.store);
    const kept = new Set(ctx.filter(rows.map((r) => ({ kind: 'tree', id: r.person }))).map((pt) => pt.id));
    return { for: topOf(ctx.store), gaps: rows.filter((r) => kept.has(r.person)), ...viewPartsOf('tree.gaps', ctx, {}) };
  },
});

// The HR view: who joined, moved and left; the HR facts and what each did. Facts
// only, no content. For a key with the right hr, the owner, and each manager for their line.
defineAsk('hr.view', {
  by: 'person',
  run(ctx, args) {
    const whole = holdsHr(ctx) || ctx.who.id === ctx.register.owner;
    const me = ctx.person;
    const only = args.person === undefined || args.person === null ? null : personIn(args.person, 'the builder');
    const mine = (person) => whole || isAbove(ctx.store, me, person);
    if (!whole && !reportsOf(ctx.store, me).length) fail('NOT_ALLOWED', `the HR view is for a key with the right ${HR_RIGHT}, the owner, and each manager for their own line`);
    const pick = (list) => list.filter((e) => (!only || e.person === only) && mine(e.person));
    const events = pick(hrEvents(ctx.store));
    const facts = pick(hrFacts(ctx.store));
    const keptE = new Set(ctx.filter(events.map((e) => ({ kind: 'hr', id: e.id }))).map((pt) => pt.id));
    const keptF = new Set(ctx.filter(facts.map((f) => ({ kind: 'hr', id: `fact:${f.id}` }))).map((pt) => pt.id));
    const changes = changesOf(ctx.store, ctx.now).filter((a) => a.state === 'open' && (!only || a.about === only) && mine(a.about));
    return {
      events: events.filter((e) => keptE.has(e.id)).map((e) => ({ id: e.id, at: e.at, what: e.what, person: e.person, by: e.by, via: e.via, teams: e.teams, out: e.out, manager: e.manager, fn: e.fn })),
      facts: facts.filter((f) => keptF.has(`fact:${f.id}`)).map((f) => ({ id: f.id, at: f.at, fact: f.fact, person: f.person, by: f.by, effect: f.effect, change: f.change })),
      waiting: changes.map((a) => ({ id: a.id, title: a.title, person: a.about, asked: a.asked, by: a.by, deciders: a.deciders })),
      ...viewPartsOf('hr.view', ctx, { whole, mine, only }),
    };
  },
});

// ── Notices: to know ───────────────────────────────────────────────────

// A builder whose reading was made narrower is told.
registerNoticeSource('people-narrowed', (store, person) =>
  narrowingsOf(store, person).map((n) => ({ kind: 'to-know', what: 'reading-narrowed', name: n.id, date: n.at, ask: n.by && n.by !== person ? [n.by] : [] })),
);

// The old manager sees the waiting move of a builder away from them, and cannot block it.
registerNoticeSource('people-moves', (store, person, now) =>
  movesSeenBy(store, person, now).map((a) => ({ kind: 'to-know', what: 'move-waiting', name: a.id, date: a.asked, ask: a.by ? [a.by] : [] })),
);
