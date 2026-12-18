// Holds and the uses of the emergency path: the state of the
// log "holds", worked out from its records each time they changed. Nothing of it is stored,
// and nothing is written by a timer: "late after 7 days" is worked out from the time handed in.
// The door writes the records (door/holds.mjs, door/emergency.mjs); this file only reads.
//
// The records (each the signed request itself, truth/ledger.mjs):
//   hold-set          { on, name, case, why, from, to }   a hold, at once
//   hold-end          { hold, why }                        asks for the end of a hold
//   hold-narrow       { hold, on, name, from, to, why }    asks to make a hold smaller
//   emergency-take    { key, what, why, event }            one emergency use (applied at once)
//   emergency-back    { emergency, why, event }            the "no" of a use: gives back what it took
//   emergency-allow   { person, why }                      the owner lets a person use the path again
//   emergency-late    { emergency }                        the mark that the lateness was told once
//   approval-decide   (door/approvals.mjs) { log: 'holds', approval, answer, why }
//                     the decision of a hold-end or hold-narrow ask ("hold-end"), and the "yes"
//                     of an emergency use ("emergency")
// on: 'store' | 'folder' | 'builder'; name: null (the store), a path, or a person word; case: a
// word; from, to: milliseconds or null (the time span of what is kept); why: a content id;
// key: a 33-byte key id; what: [words]: 'admin' (the role) and the rights taken.
//
// A hold names what it keeps: the whole store, one folder, or one builder
// (everything their keys signed), each with an optional time span: then only what was made
// in that span (the time of the change that holds the content). A content that stands in no
// change is kept by a hold on the store whatever its span (it cannot be dated).
//
//   holdOn(store, { content?, path?, person? }, now)  -> the hold that names it, or null
//   holdsOf(store)                                     -> [hold view], oldest first
//   holdOf(store, id)                                  -> hold view | null
//   heldContents(store, ids)                           -> Map content id -> hold view (one walk)
//   emergenciesOf(store, now)                          -> [use view], oldest first
//   emergencyOf(store, id, now)                        -> use view | null
//   emergencyBlocked(store, person)                    -> the "no" that blocks this person, or null
//   holdDeciders(store, askerPerson)                   -> who may decide the end of a hold
//   EMERGENCY_DAYS                                     -> 7

import { fail } from '../base/errors.mjs';
import { registerSubject } from './approvals.mjs';
import { DAY_MS, isWord, ledgerMemory, safeId } from './ledger.mjs';
import { isPerson, ownerPersonOf } from './people.mjs';
import { registerOf } from './registry.mjs';
import { cleanPath, covers } from './rights.mjs';

export const HOLDS_LOG = 'holds';
export const HOLD_ON = Object.freeze(['store', 'folder', 'builder']);
export const EMERGENCY_DAYS = 7;

const timeOrNull = (v) => (Number.isSafeInteger(v) ? v : null);

// The scope of a hold or of a narrowing as a record holds it, or null when it is not one.
export function scopeOf(p) {
  if (!p || !HOLD_ON.includes(p.on)) return null;
  let name = null;
  if (p.on === 'folder') {
    name = cleanPath(p.name);
    if (!name) return null;
  } else if (p.on === 'builder') {
    if (!isPerson(p.name)) return null;
    name = p.name;
  }
  const from = timeOrNull(p.from);
  const to = timeOrNull(p.to);
  if (from !== null && to !== null && from > to) return null;
  return { on: p.on, name, from, to };
}

// Is the scope `inner` inside the scope `outer`? (A narrowing never widens a hold.)
export function scopeWithin(inner, outer) {
  if (outer.from !== null && (inner.from === null || inner.from < outer.from)) return false;
  if (outer.to !== null && (inner.to === null || inner.to > outer.to)) return false;
  if (outer.on === 'store') return true;
  if (outer.on === 'folder') return inner.on === 'folder' && covers(outer.name, inner.name);
  return inner.on === 'builder' && inner.name === outer.name;
}

// ── The fold ─────────────────────────────────────────────────────────────────

const fresh = () => ({ holds: new Map(), asks: new Map(), uses: new Map(), allows: [] });

function apply(s, e) {
  const p = e.payload;
  switch (e.kind) {
    case 'hold-set': {
      const scope = scopeOf(p);
      if (!scope || !isWord(p.case)) return;
      s.holds.set(e.id, { id: e.id, first: scope, scope, case: p.case, why: safeId(p.why, 'content'), at: e.time, key: e.who, ended: null, narrowed: [] });
      return;
    }
    case 'hold-end':
    case 'hold-narrow': {
      const hold = safeId(p.hold, 'record');
      if (!hold || !s.holds.has(hold)) return;
      const scope = e.kind === 'hold-narrow' ? scopeOf(p) : null;
      if (e.kind === 'hold-narrow' && !scope) return;
      s.asks.set(e.id, { id: e.id, what: e.kind === 'hold-end' ? 'end' : 'narrow', hold, scope, why: safeId(p.why, 'content'), at: e.time, key: e.who, state: 'open', decided: null });
      return;
    }
    case 'emergency-take': {
      const key = safeId(p.key, 'key');
      if (!key) return;
      const what = Array.isArray(p.what) ? p.what.filter((w) => typeof w === 'string') : [];
      s.uses.set(e.id, { id: e.id, key, what, why: safeId(p.why, 'content'), at: e.at, time: e.time, by: e.who, state: 'open', decided: null, lateTold: null });
      return;
    }
    case 'emergency-back': {
      const u = s.uses.get(safeId(p.emergency, 'record'));
      if (!u || u.state !== 'open') return;
      u.state = 'no';
      u.decided = { key: e.who, at: e.time, answer: 'no', why: safeId(p.why, 'content'), back: Array.isArray(p.event) && p.event.length > 0 };
      return;
    }
    case 'emergency-allow':
      if (isPerson(p.person)) s.allows.push({ id: e.id, person: p.person, at: e.time, key: e.who });
      return;
    case 'emergency-late': {
      const u = s.uses.get(safeId(p.emergency, 'record'));
      if (u && !u.lateTold) u.lateTold = { at: e.time, key: e.who };
      return;
    }
    case 'approval-decide': {
      const id = safeId(p.approval, 'record');
      const answer = p.answer === 'yes' ? 'yes' : 'no';
      const decided = { key: e.who, at: e.time, answer, why: safeId(p.why, 'content') };
      const a = s.asks.get(id);
      if (a && a.state === 'open') {
        a.state = answer;
        a.decided = decided;
        const h = s.holds.get(a.hold);
        if (answer === 'yes' && h && !h.ended) {
          if (a.what === 'end') h.ended = { at: e.time, ask: a.id, decision: e.id };
          else {
            h.scope = a.scope;
            h.narrowed.push({ at: e.time, ask: a.id, scope: a.scope });
          }
        }
        return;
      }
      const u = s.uses.get(id);
      if (u && u.state === 'open') {
        u.state = answer;
        u.decided = { ...decided, back: false };
      }
      return;
    }
    default:
  }
}

const stateOf = ledgerMemory(HOLDS_LOG, fresh, apply);

// ── Holds ────────────────────────────────────────────────────────────────────

const personOfKey = (register, key) => register.personOf(key);

function holdView(store, h) {
  const register = registerOf(store);
  return {
    id: h.id,
    on: h.scope.on,
    name: h.scope.name,
    from: h.scope.from,
    to: h.scope.to,
    first: { ...h.first },
    case: h.case,
    why: h.why,
    at: h.at,
    by: personOfKey(register, h.key),
    key: h.key,
    state: h.ended ? 'ended' : 'standing',
    ended: h.ended ? { ...h.ended } : null,
    narrowed: h.narrowed.map((n) => ({ at: n.at, ask: n.ask, scope: { ...n.scope } })),
  };
}

export function holdsOf(store) {
  return [...stateOf(store).holds.values()].map((h) => holdView(store, h));
}

export function holdOf(store, id) {
  const h = typeof id === 'string' ? stateOf(store).holds.get(id) : null;
  return h ? holdView(store, h) : null;
}

const standing = (store) => [...stateOf(store).holds.values()].filter((h) => !h.ended);

// The places where contents stand or stood, in every change of the store: one walk for all
// of them. Returns Map content id -> [{ path, author: key id, time }].
export function contentPlaces(store, ids) {
  const want = new Set(ids);
  const out = new Map([...want].map((id) => [id, []]));
  if (!want.size) return out;
  for (let after = 0; ; ) {
    const rows = store.records.range('changes', after, 500);
    if (!rows.length) break;
    for (const row of rows) {
      after = row.seq;
      const c = store.change(row.key);
      if (!c) continue;
      for (const en of c.entries) if (en.hash && want.has(en.hash)) out.get(en.hash).push({ path: en.path, author: c.author, time: c.time });
    }
  }
  return out;
}

const inSpan = (scope, t) => (scope.from === null || t >= scope.from) && (scope.to === null || t <= scope.to);

// Does this hold name this selection? places: the places of the content (contentPlaces).
function names(register, h, sel, places) {
  const s = h.scope;
  if (s.on === 'store') {
    if (typeof sel.content !== 'string' || (s.from === null && s.to === null)) return true;
    return !places.length || places.some((p) => inSpan(s, p.time));
  }
  if (s.on === 'folder') {
    if (typeof sel.path === 'string' && covers(s.name, cleanPath(sel.path))) return true;
    return typeof sel.content === 'string' && places.some((p) => covers(s.name, p.path) && inSpan(s, p.time));
  }
  if (typeof sel.person === 'string' && sel.person === s.name) return true;
  return typeof sel.content === 'string' && places.some((p) => personOfKey(register, p.author) === s.name && inSpan(s, p.time));
}

// The standing hold that names a content, a path or a person, or null. (now is taken for the
// shape of every reader; a hold stands until its end was decided, not until a time.)
export function holdOn(store, sel = {}, now = null) {
  void now;
  const list = standing(store);
  if (!list.length || !sel || typeof sel !== 'object') return null;
  const register = registerOf(store);
  const needPlaces = typeof sel.content === 'string' && list.some((h) => h.scope.on !== 'store' || h.scope.from !== null || h.scope.to !== null);
  const places = needPlaces ? contentPlaces(store, [sel.content]).get(sel.content) : [];
  for (const h of list) if (names(register, h, sel, places)) return holdView(store, h);
  return null;
}

// The holds that keep each of these contents (for the clean-up): Map content id -> hold view.
export function heldContents(store, ids) {
  const out = new Map();
  const list = standing(store);
  if (!list.length || !ids.length) return out;
  const register = registerOf(store);
  const needPlaces = list.some((h) => h.scope.on !== 'store' || h.scope.from !== null || h.scope.to !== null);
  const places = needPlaces ? contentPlaces(store, ids) : new Map();
  for (const id of ids) {
    const h = list.find((x) => names(register, x, { content: id }, places.get(id) || []));
    if (h) out.set(id, holdView(store, h));
  }
  return out;
}

// Who may decide the end or the narrowing of a hold: another admin or the owner.
// The asker is left out; with one admin only there is nobody, and the hold stays.
export function holdDeciders(store, asker) {
  const register = registerOf(store);
  const out = new Set(register.admins());
  const owner = ownerPersonOf(store);
  if (owner) out.add(owner);
  out.delete(asker);
  return [...out].sort();
}

function askView(store, a) {
  const register = registerOf(store);
  const by = personOfKey(register, a.key);
  return {
    id: a.id,
    kind: 'hold-end',
    log: HOLDS_LOG,
    subject: { id: a.hold, version: null },
    title: a.what === 'end' ? 'end a hold' : 'narrow a hold',
    about: null,
    asked: a.at,
    by,
    deciders: a.state === 'open' ? holdDeciders(store, by) : [],
    right: null,
    state: a.state,
    decided: a.decided ? { by: personOfKey(register, a.decided.key), key: a.decided.key, at: a.decided.at, answer: a.decided.answer, why: a.decided.why } : null,
    due: null,
    what: a.what,
    hold: a.hold,
    scope: a.scope ? { ...a.scope } : null,
    why: a.why,
  };
}

export function holdAsksOf(store) {
  return [...stateOf(store).asks.values()].map((a) => askView(store, a));
}

// decide: the decision of the end or the narrowing of a hold (approval-decide): the hold must
// still stand; the key of the auditor never decides it (openRequest refuses it already).
registerSubject('hold-end', {
  log: HOLDS_LOG,
  open: (store) => [...stateOf(store).asks.values()].filter((a) => a.state === 'open').map((a) => askView(store, a)),
  get: (store, id) => {
    const a = stateOf(store).asks.get(id);
    return a ? askView(store, a) : null;
  },
  decide(ctx, a, answer) {
    const h = stateOf(ctx.store).holds.get(a.hold);
    if (!h || h.ended) fail('STALE', 'this hold was ended already');
    if (ctx.who.roles.includes('auditor')) fail('NOT_ALLOWED', 'the auditor does not end or narrow a hold');
    return {
      about: { hold: a.hold, ask: a.id, answer, what: a.what },
      alerts: [{ kind: a.what === 'end' ? 'hold-end' : 'hold-narrow', to: ['owner', 'auditor'], hold: a.hold, answer }],
    };
  },
});

// ── The emergency path ───────────────────────────────────────────────────────

// A use as an approval. Its "by" is null, so that the use is on no board of the one who used
// the path (the board shows an asker the approvals that wait on others); "user"
// is that person.
function useView(store, u, now) {
  const register = registerOf(store);
  const by = personOfKey(register, u.by);
  const target = personOfKey(register, u.key);
  const due = u.time + EMERGENCY_DAYS * DAY_MS;
  const owner = ownerPersonOf(store);
  const deciders = new Set(register.admins());
  if (owner) deciders.add(owner);
  deciders.delete(by);
  deciders.delete(target);
  const late = u.state === 'open' && Number.isSafeInteger(now) && now >= due;
  return {
    id: u.id,
    kind: 'emergency',
    log: HOLDS_LOG,
    subject: { id: u.key, version: null },
    title: 'review an emergency use',
    about: target,
    asked: u.time,
    by: null,
    user: by,
    deciders: u.state === 'open' ? [...deciders].sort() : [],
    right: null,
    state: u.state,
    decided: u.decided ? { by: personOfKey(register, u.decided.key), key: u.decided.key, at: u.decided.at, answer: u.decided.answer, why: u.decided.why } : null,
    due,
    late,
    lateTold: u.lateTold ? { ...u.lateTold } : null,
    key: u.key,
    what: [...u.what],
    why: u.why,
    at: u.at,
    givenBack: Boolean(u.decided && u.decided.back),
  };
}

export function emergenciesOf(store, now) {
  return [...stateOf(store).uses.values()].map((u) => useView(store, u, now));
}

export function emergencyOf(store, id, now) {
  const u = typeof id === 'string' ? stateOf(store).uses.get(id) : null;
  return u ? useView(store, u, now) : null;
}

// After a "no", the person who used the path may not use it again until the owner allows it.
// Returns the use whose "no" blocks this person, or null.
export function emergencyBlocked(store, person) {
  const s = stateOf(store);
  const register = registerOf(store);
  const allowed = s.allows.filter((a) => a.person === person).reduce((t, a) => Math.max(t, a.at), -1);
  for (const u of [...s.uses.values()].reverse()) {
    if (u.state === 'no' && personOfKey(register, u.by) === person && u.decided.at > allowed) return u.id;
  }
  return null;
}

// decide: a "yes" keeps the narrowing. A "no" gives back what was taken, with a key event that
// the decider signs: that is the act emergency-back (orchard key restore), not approval-decide.
registerSubject('emergency', {
  log: HOLDS_LOG,
  open: (store, now) => [...stateOf(store).uses.values()].filter((u) => u.state === 'open').map((u) => useView(store, u, now)),
  get: (store, id, now) => emergencyOf(store, id, now),
  decide(ctx, a, answer) {
    if (answer === 'no') fail('USAGE', `a "no" gives back exactly what this use took, with a key event you sign: orchard key restore ${a.id} --reason "…"`);
    return { about: { emergency: a.id, key: a.key, answer }, alerts: [{ kind: 'emergency-kept', to: ['owner', 'auditor'], emergency: a.id }] };
  },
});
