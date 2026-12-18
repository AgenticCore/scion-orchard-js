// Builders: who they are in the records.
//
// THE CHECK OF WHERE A NAME CAN STAND (checked against cleanBody in truth/registry.mjs,
// truth/admin-rows.mjs and truth/change.mjs):
//   - A key record (the key event "add") holds "name" (free text of 1 to 100
//     characters, the label of the key) and "person" (a short word). A key event "revoke"
//     holds "why", a free text of 3 to 200 characters.
//   - A row of the admin log holds key ids, numbers and short words; a person word can
//     stand in it.
//   - A change record holds the key id of its author, no name. (Its paths and its tags are
//     what the author typed.)
// So a real name can only be in a key's "name", in the reason of a revoke, or be used as the
// "person" word, when the one who added the key typed it there. Those records are signed and
// stay. "builder add" works with a made-up person word:
// "p-" and the first 10 hex letters of the key id of the person's first key (personWordOf);
// "key add" uses that word when no --person is given and names the key "key" when no --name
// is given. A real name belongs into the person card (truth/card.mjs), never into a record.
//
// A builder is a person who works in the company. In the key register a person is a short
// word (the "person" of a key, such as "p-7f3a"); every key of that person, and every AI
// actor and machine that person answers for, carries that word. The builder record ties that
// word to a function, teams and a manager, and to the person card.
//
// THE CONTRACT that the other areas build on (do not change the names or the shapes):
//
//   builderOfKey(store, keyId) -> builder | null
//       The builder the key belongs to: for a person's own key, that person; for the key of
//       an AI actor or a machine, the person who answers for it. null when the person of the
//       key has no builder record.
//   builderOf(store, person)   -> builder | null       by the person word
//   builders(store)            -> [builder, …]          every builder, also switched off
//
//   builder = {
//     person,      the person word of the key register (the id of the builder)
//     card,        the content id of the person card, or null (name, e-mail, handle)
//     fn,          the function, a word ("video-editor"), or null
//     teams,       [team words], sorted
//     manager,     the person word of the manager, or null (reports to the top)
//     off,         true when switched off (a leaver): every key tied to the builder is refused
//     since,       the time the builder was added
//   }
//
// The tree (who reports to whom), also part of the contract; this file writes them,
// and the shares, the items, the reviews and the emergency path call them:
//
//   topOf(store)                 -> the person word at the top of the tree: the owner's
//                                   person, or the builder the owner named as the top
//   managerOf(store, person)     -> the person word one step up, or null at the top
//   stepUp(store, person)        -> who approves for this person: their manager; for a
//                                   builder who reports to the top, the top (the owner)
//   reportsOf(store, person)     -> [person words] who report to them directly
//   isAbove(store, a, b)         -> true when a is above b in the reporting line
//   wordOf(store, person)        -> 'junior' | 'lead' | 'manager' | 'director'
//                                   (where two fit, the higher word holds)
//   teamMembers(store, team)     -> [person words]
//   sameTeam(store, a, b)        -> true when they share a team
//   gapsOf(store)                -> [person words] whose manager is missing or switched off
//
// Until the log "people" holds a builder record, nobody has one: a key of a live
// person then stands for a builder with no team and no manager, so that the approval
// record and the To-do board work with the plain rights of the key.
// (Exactly: while the log "people" holds no builder record, every person of the key register
// stands for such a builder. A team made before the first builder changes nothing of that.)
//
// ── What this file adds beyond the contract (for the shares, the items, the read rules) ──────
//
//   upLine(store, person)        -> { line: [person words up to the top, then the owner when
//                                   the top is another builder], broken: true when the line
//                                   stops at a manager who is missing, switched off or in a
//                                   loop }. A broken line gives nobody above the break extra
//                                   reading: isAbove walks only the unbroken part.
//   lineBroken(store, person)    -> upLine(…).broken
//   ownerPersonOf(store)         -> the person word of the owner key
//   teams(store)                 -> [{ team, since, by, members }]
//   teamOf(store, team)          -> { team, since, by } | null
//   isBuilder(store, person)     -> a builder record exists and is switched on
//   keysOf(store, person)        -> [key ids] every live key with that person word (the keys
//                                   tied to the builder: their own, their AI actors, their
//                                   machines)
//   mayDo(word)                  -> [words of what the worked-out word lets them decide]
//   changesOf(store, now)        -> [approval] every tree change, open or decided
//   changeOf(store, id, now)     -> approval | null
//   draftDeciders(store, draft, now) -> who would decide a change that is about to be asked
//   hrEvents(store)              -> [{ id, at, what: 'joined'|'moved'|'left', person, by,
//                                   via, teams, out, manager, fn }] (who joined, moved, left)
//   hrFacts(store)               -> [{ id, at, fact, person, by, effect, change, … }]
//   narrowingsOf(store, person)  -> [{ id, at, by, what, team }] reading made narrower
//   movesSeenBy(store, person, now) -> [approval] open moves away from this old manager
//
// The records of the log "people" (each the signed request itself, truth/ledger.mjs):
//   builder-add  { key, card, fn, team, manager, as, why }   as: 'owner' | 'admin'
//   builder-off  { person, why }
//   builder-on   { person, why }     the owner switches a builder on again (it adds the event "back" to hrEvents; nothing is erased)
//   team-add     { team, why }
//   tree-propose { person, manager, team, fn, why }
//   team-member  { person, team, put, why }
//   hr-fact      { person, fact, team, manager, fn, why, held? }   held: true on a "left"
//                                    about an admin or the auditor: it waits for the owner
//   top-set      { person }
//   approval-decide (door/approvals.mjs) { log: 'people', approval, answer, why }
// (key: a 33-byte key id; card, why: a 33-byte content id; team: a word or a list of words;
// every other value: a word, a person word, true / false, or null.)
//
// The state is worked out from the log AND the key register (the person word of a key of a
// builder-add is read from the register). Nothing in the fold depends on who holds the owner
// key now: a builder-add says in "as" whether it was the owner's (applies at once) or an
// admin's (its function, team and manager wait for an approval).

import { fail } from '../base/errors.mjs';
import { registerSubject } from './approvals.mjs';
import { addWorkingDays, isWord, ledgerMemory, safeId } from './ledger.mjs';
import { registerOf } from './registry.mjs';

export const PEOPLE_LOG = 'people';
export const STEP_UP_DAYS = 3; // working days before the next person up may decide
export const HR_RIGHT = 'hr';
export const WORDS = Object.freeze(['junior', 'lead', 'manager', 'director']);
export const HR_FACTS = Object.freeze(['joined', 'moved', 'left', 'team-in', 'team-out', 'manager', 'function']);
export const WIDE_CLASSES = Object.freeze(['internal', 'notes']);

const PERSON_RE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export const isPerson = (w) => typeof w === 'string' && PERSON_RE.test(w);

// The person word "builder add" works with: never random, never a name.
export function personWordOf(keyId) {
  if (typeof keyId !== 'string' || !/^y_[0-9a-f]{64}$/.test(keyId)) fail('BAD_ID', 'a person word is made from the id of a key (y_…)');
  return `p-${keyId.slice(2, 12)}`;
}

// What each word lets a builder decide, and nothing else.
const MAY_DO = Object.freeze({
  junior: Object.freeze(['share-own-work']),
  lead: Object.freeze(['share-own-work', 'share-team-work', 'release-lock-of-report']),
  manager: Object.freeze(['share-own-work', 'share-team-work', 'release-lock-of-report', 'approve-tree-change']),
  director: Object.freeze(['share-own-work', 'share-team-work', 'release-lock-of-report', 'approve-tree-change', 'narrow-register-for-actors']),
});
export const mayDo = (word) => [...(MAY_DO[word] || MAY_DO.junior)];

// ── The fold ─────────────────────────────────────────────────────────────────

const rawOf = ledgerMemory(PEOPLE_LOG, () => ({ entries: [] }), (raw, e) => {
  raw.entries.push({ id: e.id, kind: e.kind, payload: e.payload, who: e.who, time: e.time });
});

const wordOrNull = (w) => (isWord(w) ? w : null);
const personOrNull = (w) => (isPerson(w) ? w : null);

// A team field: one word or a list of words.
export function teamsIn(v) {
  if (v === null || v === undefined) return [];
  const list = Array.isArray(v) ? v : [v];
  return [...new Set(list.filter(isWord))].sort();
}

// What a record asks to set: { manager, setManager, teams, fn, setFn } or null for nothing.
export function partsOf(p) {
  const manager = personOrNull(p.manager);
  const fn = wordOrNull(p.fn);
  const teams = teamsIn(p.team);
  if (!manager && !fn && !teams.length) return null;
  return { manager, setManager: Boolean(manager), teams, fn, setFn: Boolean(fn) };
}

// The personas (truth/personas.mjs) import this file, so this
// file cannot import them: they hand their judge in, once, when they are loaded:
//   judge(store, oldFn, newFn, time) -> true when the change of function gives the builder's
//   AI actors no new Plugin. It reads only records older than `time`, so the state stays a
//   pure function of the records. With no judge handed in, every change of function waits.
let functionJudge = null;
export let FUNCTION_AT_ONCE = false;
export function setFunctionJudge(fn) {
  if (typeof fn !== 'function' || functionJudge) fail('FAULT', 'the judge of a change of function is handed in once, as a function');
  functionJudge = fn;
  FUNCTION_AT_ONCE = true;
}

function applyParts(s, b, parts) {
  if (parts.setManager) b.manager = parts.manager;
  for (const t of parts.teams) if (s.teams.has(t)) b.teams.add(t);
  if (parts.setFn) b.fn = parts.fn;
}

function openChange(s, e, b, parts, route) {
  s.changes.set(e.id, {
    id: e.id,
    source: e.kind,
    route,
    person: b.person,
    parts,
    oldManager: b.manager,
    byKey: e.who,
    asked: e.time,
    state: 'open',
    decided: null,
  });
}

function switchOff(s, b, e, via) {
  b.off = true;
  b.offAt = e.time;
  b.offBy = e.who;
  s.events.push({ id: e.id, at: e.time, what: 'left', person: b.person, by: e.who, via, teams: [], out: [], manager: null, fn: null });
  s.narrowed.push({ id: e.id, at: e.time, person: b.person, by: e.who, what: 'switched-off', team: null });
}

function takeOut(s, b, team, e, via) {
  if (!b.teams.delete(team)) return false;
  s.events.push({ id: e.id, at: e.time, what: 'moved', person: b.person, by: e.who, via, teams: [], out: [team], manager: null, fn: null });
  s.narrowed.push({ id: e.id, at: e.time, person: b.person, by: e.who, what: 'team-out', team });
  return true;
}

const STEPS = {
  'builder-add'(s, e, register) {
    const p = e.payload;
    const key = safeId(p.key, 'key');
    const k = key ? register.get(key) : null;
    if (!k || k.kind !== 'person' || !isPerson(k.person) || s.builders.has(k.person)) return;
    const b = { person: k.person, card: safeId(p.card, 'content'), fn: null, teams: new Set(), manager: null, off: false, since: e.time, key, by: e.who, offAt: null, offBy: null };
    s.builders.set(b.person, b);
    const parts = partsOf(p);
    const now = Boolean(parts) && p.as === 'owner';
    if (now) applyParts(s, b, parts);
    s.events.push({ id: e.id, at: e.time, what: 'joined', person: b.person, by: e.who, via: 'builder-add', teams: [...b.teams].sort(), out: [], manager: b.manager, fn: b.fn });
    if (parts && !now) openChange(s, e, b, parts, 'review');
  },
  'builder-off'(s, e) {
    const b = s.builders.get(e.payload.person);
    if (b && !b.off) switchOff(s, b, e, 'builder-off');
  },
  // The owner switches a builder on again who was switched off by mistake. Nothing is
  // erased: the switch-off stays in the events, and a change of the tree that was open
  // when the builder was switched off stays stopped (it is asked anew).
  'builder-on'(s, e) {
    const b = s.builders.get(e.payload.person);
    if (!b || !b.off) return;
    for (const c of s.changes.values()) {
      if (c.person === b.person && c.state === 'open') {
        c.state = 'stopped';
        c.stoppedBy = { key: b.offBy, at: b.offAt };
      }
    }
    b.off = false;
    b.offAt = null;
    b.offBy = null;
    s.events.push({ id: e.id, at: e.time, what: 'back', person: b.person, by: e.who, via: 'builder-on', teams: [...b.teams].sort(), out: [], manager: b.manager, fn: b.fn });
  },
  'team-add'(s, e) {
    const team = wordOrNull(e.payload.team);
    if (team && !s.teams.has(team)) s.teams.set(team, { team, since: e.time, by: e.who });
  },
  'tree-propose'(s, e, register, store) {
    const b = s.builders.get(e.payload.person);
    const parts = partsOf(e.payload);
    if (!b || b.off || !parts) return;
    // A change of function alone that gives the builder's AI actors no new
    // Plugin applies at once (judged on the personas as they stood before this record).
    const alone = parts.setFn && !parts.setManager && !parts.teams.length;
    if (alone && functionJudge && functionJudge(store, b.fn, parts.fn, e.time) === true) {
      applyParts(s, b, parts);
      s.events.push({ id: e.id, at: e.time, what: 'moved', person: b.person, by: e.who, via: 'tree-propose', teams: [], out: [], manager: null, fn: parts.fn });
      return;
    }
    openChange(s, e, b, parts, 'proposed');
  },
  'team-member'(s, e) {
    const p = e.payload;
    const b = s.builders.get(p.person);
    const team = wordOrNull(p.team);
    if (!b || b.off || !team) return;
    if (p.put === true) openChange(s, e, b, { manager: null, setManager: false, teams: [team], fn: null, setFn: false }, 'proposed');
    else if (p.put === false) takeOut(s, b, team, e, 'team-member');
  },
  'hr-fact'(s, e) {
    const p = e.payload;
    const fact = HR_FACTS.includes(p.fact) ? p.fact : null;
    const b = s.builders.get(p.person);
    if (!fact || !isPerson(p.person)) return;
    const row = { id: e.id, at: e.time, fact, person: p.person, by: e.who, teams: teamsIn(p.team), manager: personOrNull(p.manager), fn: wordOrNull(p.fn), effect: 'noted', change: null };
    s.facts.push(row);
    if (!b || b.off) return;
    if (fact === 'left') {
      // A fact "left" about an admin or the auditor is sent as held (door/people.mjs): it
      // switches nobody off and waits for the owner. (A record written before this field
      // existed has none and switched the builder off, as it still does here.)
      if (p.held === true) {
        row.effect = 'waits';
        return;
      }
      switchOff(s, b, e, 'hr-fact');
      row.effect = 'applied';
      return;
    }
    if (fact === 'team-out') {
      let any = false;
      for (const t of row.teams) any = takeOut(s, b, t, e, 'hr-fact') || any;
      row.effect = any ? 'applied' : 'noted';
      return;
    }
    // Everything else would widen (or move): it changes nothing and opens a review.
    const parts = partsOf(p);
    if (!parts) return;
    openChange(s, e, b, parts, 'review');
    row.effect = 'review';
    row.change = e.id;
  },
  'top-set'(s, e) {
    const person = personOrNull(e.payload.person);
    if (person) s.top = { person, at: e.time, by: e.who };
  },
  'approval-decide'(s, e) {
    const id = safeId(e.payload.approval, 'record');
    const c = id ? s.changes.get(id) : null;
    if (!c || c.state !== 'open') return;
    const yes = e.payload.answer === 'yes';
    c.state = yes ? 'yes' : 'no';
    c.decided = { id: e.id, key: e.who, at: e.time, answer: c.state, why: safeId(e.payload.why, 'content') };
    const b = s.builders.get(c.person);
    if (!yes || !b || b.off) return;
    const before = new Set(b.teams);
    applyParts(s, b, c.parts);
    s.events.push({
      id: e.id,
      at: e.time,
      what: c.source === 'builder-add' ? 'joined' : 'moved',
      person: b.person,
      by: e.who,
      via: c.source,
      teams: [...b.teams].filter((t) => !before.has(t)).sort(),
      out: [],
      manager: c.parts.setManager ? c.parts.manager : null,
      fn: c.parts.setFn ? c.parts.fn : null,
    });
  },
};

function fold(entries, register, store) {
  const s = { builders: new Map(), teams: new Map(), changes: new Map(), events: [], facts: [], narrowed: [], top: null };
  for (const e of entries) {
    const step = Object.hasOwn(STEPS, e.kind) ? STEPS[e.kind] : null;
    if (step) step(s, e, register, store);
  }
  return s;
}

const built = new WeakMap(); // raw -> { n, register, state }

function stateOf(store) {
  const raw = rawOf(store);
  const register = registerOf(store);
  const m = built.get(raw);
  if (m && m.n === raw.entries.length && m.register === register) return m.state;
  const state = fold(raw.entries, register, store);
  built.set(raw, { n: raw.entries.length, register, state });
  return state;
}

// For the door: the state as it is (read only; never change it).
export function peopleState(store) {
  return stateOf(store);
}

// (Kept from the stand-in: nothing registers further kinds of record here.)
export function onPeopleRecord() {
  fail('FAULT', 'the records of the log "people" are worked out in truth/people.mjs itself');
}

// ── The builders ─────────────────────────────────────────────────────────────

const frozen = (b) => Object.freeze({ person: b.person, card: b.card, fn: b.fn, teams: Object.freeze([...b.teams].sort()), manager: b.manager, off: b.off, since: b.since });
const plain = (person) => Object.freeze({ person, card: null, fn: null, teams: Object.freeze([]), manager: null, off: false, since: 0 });

export function builderOf(store, person) {
  if (typeof person !== 'string') return null;
  const state = stateOf(store);
  const b = state.builders.get(person);
  if (b) return frozen(b);
  // The owner is the top of the tree and stands for a builder also without a
  // record of their own: the owner sets the company's goal, approves for the builders who
  // report to the top, and nobody adds the owner. (Otherwise, after the
  // first builder was added, the owner's own key would be "tied to no builder" and could not
  // set a goal.)
  if (person === registerOf(store).personOf(registerOf(store).owner)) return plain(person);
  if (state.builders.size) return null;
  // Before any builder was added (the plain rights of the key): every person of the register.
  return registerOf(store).list().some((k) => k.person === person) ? plain(person) : null;
}

export function builderOfKey(store, keyId) {
  const key = registerOf(store).get(keyId);
  if (!key) return null;
  return builderOf(store, key.person);
}

export function builders(store) {
  return [...stateOf(store).builders.values()].map(frozen);
}

export function isBuilder(store, person) {
  const b = stateOf(store).builders.get(person);
  return Boolean(b && !b.off);
}

export function keysOf(store, person) {
  return registerOf(store)
    .list()
    .filter((k) => !k.revoked && k.person === person)
    .map((k) => k.id)
    .sort();
}

export function ownerPersonOf(store) {
  const register = registerOf(store);
  const owner = register.get(register.owner);
  return owner ? owner.person : null;
}

export function teamOf(store, team) {
  const t = stateOf(store).teams.get(team);
  return t ? { ...t } : null;
}

export function teams(store) {
  const s = stateOf(store);
  return [...s.teams.values()].sort((a, b) => (a.team < b.team ? -1 : 1)).map((t) => ({ ...t, members: membersOf(s, t.team) }));
}

const membersOf = (s, team) => [...s.builders.values()].filter((b) => !b.off && b.teams.has(team)).map((b) => b.person).sort();

// ── The tree ─────────────────────────────────────────────────────────────────

// One look at the tree: the state, the owner's person and the top.
function viewOf(store) {
  const s = stateOf(store);
  const register = registerOf(store);
  const ownerKey = register.get(register.owner);
  const owner = ownerKey ? ownerKey.person : null;
  let top = owner;
  if (s.top && s.top.person !== owner) {
    const b = s.builders.get(s.top.person);
    if (b && !b.off) top = s.top.person;
  }
  return { s, register, owner, top };
}

const live = (v, person) => {
  const b = v.s.builders.get(person);
  return Boolean(b && !b.off);
};

function managerV(v, person) {
  if (person === v.top) return null;
  const b = v.s.builders.get(person);
  if (!b) return null;
  return b.manager ?? v.top;
}

function stepUpV(v, person) {
  if (person === v.top) return v.top !== v.owner ? v.owner : null;
  return managerV(v, person);
}

// The line above a person, as far as it holds. at: the person whose manager is the problem.
function lineV(v, person) {
  const line = [];
  const seen = new Set([person]);
  let cur = person;
  for (;;) {
    if (cur === v.owner && v.top !== v.owner) return { line, broken: false, at: null };
    if (cur === v.top) {
      if (v.top !== v.owner) line.push(v.owner);
      return { line, broken: false, at: null };
    }
    const b = v.s.builders.get(cur);
    if (!b || b.off) return { line, broken: true, at: null };
    const up = b.manager ?? v.top;
    if (seen.has(up)) return { line, broken: true, at: cur };
    seen.add(up);
    if (up !== v.top && up !== v.owner && !live(v, up)) return { line, broken: true, at: cur };
    line.push(up);
    cur = up;
  }
}

function reportsV(v, person) {
  return [...v.s.builders.values()].filter((b) => !b.off && b.person !== person && b.person !== v.top && (b.manager ?? v.top) === person).map((b) => b.person).sort();
}

function wordV(v, person) {
  if (person === v.top) return 'director';
  const b = v.s.builders.get(person);
  if (!b || b.off) return 'junior';
  const up = b.manager ?? v.top;
  if (up === v.top || up === v.owner) return 'director';
  const reps = reportsV(v, person);
  if (!reps.length) return 'junior';
  if (reps.some((r) => reportsV(v, r).length)) return 'manager';
  return 'lead';
}

export const topOf = (store) => viewOf(store).top;
export const managerOf = (store, person) => managerV(viewOf(store), person);
export const stepUp = (store, person) => stepUpV(viewOf(store), person);
export const reportsOf = (store, person) => reportsV(viewOf(store), person);
export const wordOf = (store, person) => wordV(viewOf(store), person);

export function upLine(store, person) {
  const { line, broken } = lineV(viewOf(store), person);
  return { line, broken };
}
export const lineBroken = (store, person) => lineV(viewOf(store), person).broken;

export function isAbove(store, a, b) {
  if (a === b || typeof a !== 'string') return false;
  return lineV(viewOf(store), b).line.includes(a);
}

export function teamMembers(store, team) {
  return membersOf(stateOf(store), team);
}

export function sameTeam(store, a, b) {
  const s = stateOf(store);
  const x = s.builders.get(a);
  const y = s.builders.get(b);
  if (!x || !y || x.off || y.off) return false;
  for (const t of x.teams) if (y.teams.has(t)) return true;
  return false;
}

// Builders whose manager is missing, switched off or in a loop.
export function gapsOf(store) {
  const v = viewOf(store);
  return [...v.s.builders.values()].filter((b) => !b.off && lineV(v, b.person).at === b.person).map((b) => b.person).sort();
}

// The same, with the reason, for "tree gaps".
export function gapRows(store) {
  const v = viewOf(store);
  return gapsOf(store).map((person) => {
    const b = v.s.builders.get(person);
    const m = v.s.builders.get(b.manager);
    return { person, manager: b.manager, why: !m ? 'missing' : m.off ? 'switched-off' : 'loop' };
  });
}

// The whole tree from the top down: [{ person, manager, word, depth }]; then whoever is not
// reached from the top (a broken line), with depth -1.
export function treeRows(store) {
  const v = viewOf(store);
  const out = [];
  const seen = new Set();
  const walk = (person, depth) => {
    if (seen.has(person)) return;
    seen.add(person);
    out.push({ person, manager: managerV(v, person), word: wordV(v, person), depth });
    for (const r of reportsV(v, person)) walk(r, depth + 1);
  };
  walk(v.top, 0);
  for (const b of v.s.builders.values()) if (!b.off && !seen.has(b.person)) out.push({ person: b.person, manager: b.manager, word: wordV(v, b.person), depth: -1 });
  return out;
}

// ── Tree changes: one kind of approval ─────────────────────────────────

// Who approves what this person proposes: one step above them; for the top, the
// owner. null when nobody stands above (the owner at the top).
function approverOfV(v, proposer) {
  if (proposer === v.owner) return null;
  return stepUpV(v, proposer);
}

// Up the line from x until someone who is not left out; null when the line ends.
function climb(v, x, out) {
  let cur = x;
  for (let i = 0; cur && out.has(cur) && i < 64; i += 1) cur = stepUpV(v, cur);
  return cur && !out.has(cur) ? cur : null;
}

// Who should have proposed this change: the one who asked it, or for a review (an HR fact,
// a builder added by an admin) the one who would propose it.
function proposerOfV(v, c, by) {
  if (c.route === 'proposed') return by;
  return c.parts.setManager ? c.parts.manager : managerV(v, c.person) ?? v.top;
}

// The deciders of an open change at `now`:
//   the person one step above the proposer; never the builder, the old manager of a move
//   (unless that is the owner) or the asker; when that leaves nobody, the next one up, and
//   in the end the owner. When the owner asks and nobody stands above, the owner confirms
//   in a second record (selfDecide). After 3 working days the person one step above that
//   approver may also decide, never higher than the owner.
function decidersV(v, c, by, now) {
  const out = new Set([c.person]);
  if (by) out.add(by);
  const old = c.oldManager ?? v.top;
  if (c.parts.setManager && old !== c.parts.manager && old !== v.owner) out.add(old);
  const proposer = proposerOfV(v, c, by);
  let approver = climb(v, approverOfV(v, proposer), out);
  if (!approver && v.owner && !out.has(v.owner)) approver = v.owner;
  if (!approver) return { deciders: by === v.owner && v.owner ? [v.owner] : [], selfDecide: by === v.owner, approver: null, proposer };
  const deciders = [approver];
  if (Number.isSafeInteger(now) && now >= addWorkingDays(c.asked, STEP_UP_DAYS) && approver !== v.owner) {
    const next = climb(v, stepUpV(v, approver), out);
    if (next && next !== approver) deciders.push(next);
  }
  return { deciders: deciders.sort(), selfDecide: false, approver, proposer };
}

function titleOf(c) {
  if (c.source === 'hr-fact') return 'review an HR fact';
  if (c.source === 'builder-add') return 'place a new builder';
  const p = c.parts;
  const n = (p.setManager ? 1 : 0) + (p.teams.length ? 1 : 0) + (p.setFn ? 1 : 0);
  if (n > 1) return 'change the tree';
  if (p.setManager) return 'move a builder';
  if (p.teams.length) return 'put a builder into a team';
  return 'change a function';
}

function approvalV(v, c, now) {
  const b = v.s.builders.get(c.person);
  let state = c.state;
  if (state === 'open' && (!b || b.off)) state = 'stopped';
  const by = v.register.personOf(c.byKey);
  const d = state === 'open' ? decidersV(v, c, by, now) : { deciders: [], selfDecide: false, approver: null, proposer: proposerOfV(v, c, by) };
  let decided = null;
  if (c.decided) decided = { by: v.register.personOf(c.decided.key), key: c.decided.key, at: c.decided.at, answer: c.decided.answer, why: c.decided.why };
  else if (state === 'stopped') {
    // Stopped by the switch-off of its builder: the one that stands, or one that was taken
    // back since (builder-on keeps who switched off, and when, in the change).
    const off = c.stoppedBy || (b ? { key: b.offBy, at: b.offAt } : { key: null, at: null });
    decided = { by: off.key ? v.register.personOf(off.key) : null, key: off.key ?? null, at: off.at ?? null, answer: 'no', why: null };
  }
  return {
    id: c.id,
    kind: 'tree-change',
    log: PEOPLE_LOG,
    subject: { id: c.id, version: null },
    title: titleOf(c),
    about: c.person,
    asked: c.asked,
    by,
    byKey: c.byKey,
    deciders: d.deciders,
    right: null,
    state,
    decided,
    due: state === 'open' ? addWorkingDays(c.asked, STEP_UP_DAYS) : null,
    selfDecide: d.selfDecide,
    source: c.source,
    change: { person: c.person, manager: c.parts.setManager ? c.parts.manager : null, teams: [...c.parts.teams], fn: c.parts.setFn ? c.parts.fn : null },
    oldManager: c.oldManager,
    proposer: d.proposer ?? null,
    approver: d.approver,
  };
}

export function changesOf(store, now) {
  const v = viewOf(store);
  return [...v.s.changes.values()].map((c) => approvalV(v, c, now));
}

export function changeOf(store, id, now) {
  const v = viewOf(store);
  const c = v.s.changes.get(id);
  return c ? approvalV(v, c, now) : null;
}

// Who would decide a change that is about to be asked. draft: { person, parts, route, by }.
export function draftDeciders(store, draft, now) {
  const v = viewOf(store);
  const b = v.s.builders.get(draft.person);
  const c = { person: draft.person, parts: draft.parts, route: draft.route, oldManager: b ? b.manager : null, asked: now };
  return decidersV(v, c, draft.by, now);
}

// Does this change widen someone's reading (a team put in, a move to a new manager)?
export const widens = (change) => Boolean(change && (change.teams.length || change.manager));

registerSubject('tree-change', {
  log: PEOPLE_LOG,
  open: (store, now) => changesOf(store, now).filter((a) => a.state === 'open'),
  get: (store, id, now) => changeOf(store, id, now),
  // The checks when a decision comes in (door/approvals.mjs has checked who may decide).
  decide(ctx, a, answer) {
    const about = { builder: a.about, proposer: a.by, approver: ctx.who.person, answer, change: a.id };
    if (answer !== 'yes') return { about };
    const v = viewOf(ctx.store);
    const ch = a.change;
    if (!live(v, ch.person)) fail('STALE', 'this builder is switched off; the change no longer counts');
    if (ch.manager) {
      if (ch.manager !== v.top && ch.manager !== v.owner && !live(v, ch.manager)) fail('STALE', `the new manager "${ch.manager}" is no longer a builder who is switched on`);
      if (ch.manager === ch.person || lineV(v, ch.manager).line.includes(ch.person)) fail('NOT_ALLOWED', 'this move would make a loop in the tree: the new manager reports to this builder now');
    }
    for (const t of ch.teams) if (!v.s.teams.has(t)) fail('STALE', `there is no team "${t}" any more`);
    const cls = ctx.rules['store.class'];
    const alerts = widens(ch) && WIDE_CLASSES.includes(cls) ? [{ kind: 'tree-widen', to: ['auditor'], builder: ch.person }] : [];
    return { about: { ...about, widens: widens(ch), class: typeof cls === 'string' ? cls : null }, alerts };
  },
});

// ── HR ────────────────────────────────────────────────────────────

const byPerson = (register, key) => (key ? register.personOf(key) : null);

export function hrEvents(store) {
  const s = stateOf(store);
  const register = registerOf(store);
  return s.events.map((e) => ({ ...e, by: byPerson(register, e.by), byKey: e.by, teams: [...e.teams], out: [...e.out] }));
}

export function hrFacts(store) {
  const s = stateOf(store);
  const register = registerOf(store);
  return s.facts.map((f) => ({ ...f, by: byPerson(register, f.by), byKey: f.by, teams: [...f.teams] }));
}

// Where the reading of this builder was made narrower: for their notices.
export function narrowingsOf(store, person) {
  const s = stateOf(store);
  const register = registerOf(store);
  return s.narrowed.filter((n) => n.person === person && n.what !== 'switched-off').map((n) => ({ id: n.id, at: n.at, by: byPerson(register, n.by), what: n.what, team: n.team }));
}

// The open moves of builders away from this person (the old manager sees them).
export function movesSeenBy(store, person, now) {
  return changesOf(store, now).filter((a) => a.state === 'open' && a.change.manager && (a.oldManager ?? topOf(store)) === person && a.change.manager !== person);
}
