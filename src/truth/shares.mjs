// Named shares.
//
// A share gives named points (a folder, a file, an item) to one builder, until an end date.
// It never holds more than its giver reaches: that is checked by the door when it is
// given (door/shares.mjs) and again at every read (the read rule "named-share", order 15).
// This file holds the state of the log "shares" and works out, at a time handed in, what
// each share is now. It only reads.
//
// The records (each the signed request itself, truth/ledger.mjs):
//   share-give  { to, points, until, pass, why }
//   share-pass  { share, to, points, until, pass, why }   passed on from the share "share"
//   share-end   { share, why }      ends a share (or withdraws / answers a share-ask)
//   share-ask   { point, why }      the request button: asks the one who could share it
//   approval-decide (door/approvals.mjs) { log: 'shares', approval: a share id, answer, why }
//                                   the confirmation of a share that waits ("share-confirm")
// to: a person word; points: [{ kind: 'folder' | 'file' | 'item', id }] (a path as text, an
// item by its 33-byte id); until: milliseconds or null (a passed-on share: null keeps the end
// of the share it came from); pass: true / false; share: a 33-byte record id; why: the
// 33-byte id of the typed reason. A share-pass with no points passes on all of them.
//
// THE STATE OF A SHARE AT `now` (worked out when read, never written by a timer):
//   live         it opens its points (while its giver still reaches them)
//   to-confirm   its giver (or whoever confirmed it last) moved to another manager, left a
//                team or was switched off after the share began. It keeps working for
//                the grace period (rule book "shares.grace_days", 7 to 60, default 30) and
//                waits for the person who must confirm it: the one one step up from the giver
//                (truth/people.mjs stepUp), climbing past the giver, the receiver and anyone
//                switched off, in the end the owner. A "yes" makes the confirmer the new
//                holder of the share (it is then judged by the confirmer's reach);
//                a "no" ends it; no answer in the grace period ends it.
//   ended        by its end date, by a share-end, by the end of the share it came from, by a
//                "no", or because nobody confirmed it in time.
// The moves and switch-offs are read from the people state (truth/people.mjs hrEvents), at
// the time they happened; this log never holds a copy of them.
//
// Each step only narrows: a passed-on share has no point its parent has not (points that are
// not inside the parent's are dropped when read), ends no later than its parent, may pass on
// only when its parent may, and ends when its parent ends. No record is written for a child.
//
//   shareView(store, id, now)              -> view | null
//   sharesFor(store, person, now)          -> [view] every share given to this person
//   sharesBy(store, person, now)           -> [view] every share this person gave or holds
//   allShares(store, now)                  -> [view]
//   sharesOpening(store, person, point, now) -> [view] the shares to this person that are not
//                                             ended and whose points open this point
//   shareOpening(store, person, point, now)  -> the first of them, or null. (Whether the giver
//                                             still reaches the point is the door's check.)
//   sharedWith(store, point, now)          -> [person words] the receivers of the shares that
//                                             are not ended and name this point, something in
//                                             it, or something it lies in
//   asksOf(store)                          -> [ask] the requests (share-ask)
//   graceDays(store)                       -> the grace period in days
//   endingDates(view)                      -> [{ step: 7 | 1 | 0, date, end }] for the notices
//
//   view = { id, parent, giver, giverKey, holder, to, points, until, pass, why, at,
//            state, end: { at, how, by } | null, wait: { from, due, deciders, holder } | null,
//            waits: [{ from, due, holder, state, decided }], lastWait }
//   how: 'ended' | 'expired' | 'chain' | 'not-confirmed' | 'lapsed'

import { DAY_MS, ledgerMemory, safeId } from './ledger.mjs';
import { builderOf, isPerson, ownerPersonOf, peopleState, stepUp } from './people.mjs';
import { registerOf } from './registry.mjs';
import { cleanPath, covers } from './rights.mjs';
import { rulesOf } from './rulebook.mjs';

export const SHARES_LOG = 'shares';
export const SHARE_KINDS = Object.freeze(['folder', 'file', 'item']);
export const MAX_POINTS = 50;
export const GRACE_DAYS = 30;
export const GRACE_MIN = 7;
export const GRACE_MAX = 60;
export const GRACE_RULE = 'shares.grace_days';
export const ENDING_STEPS = Object.freeze([7, 1, 0]);
// The kinds of point a share can open when they are read.
export const OPENED_KINDS = Object.freeze(['folder', 'file', 'content', 'node', 'item']);
const MAX_CHAIN = 32;

// ── Points ───────────────────────────────────────────────────────────────────

// One point of a record: { kind, id } with a clean path or an item id; null when it is not.
export function pointOf(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw instanceof Uint8Array) return null;
  if (!SHARE_KINDS.includes(raw.kind)) return null;
  if (raw.kind === 'item') {
    const id = typeof raw.id === 'string' ? raw.id : safeId(raw.id, 'record');
    return id ? { kind: 'item', id } : null;
  }
  const path = cleanPath(raw.id);
  return path ? { kind: raw.kind, id: path } : null;
}

const pointKey = (p) => `${p.kind}|${p.id}`;

// The points of a record, without doubles; null when one of them is not a point.
export function pointsOf(list) {
  if (!Array.isArray(list) || list.length > MAX_POINTS) return null;
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const p = pointOf(raw);
    if (!p) return null;
    if (seen.has(pointKey(p))) continue;
    seen.add(pointKey(p));
    out.push(p);
  }
  return out;
}

// Does the share point `outer` hold the share point `inner`? (A folder holds the folders and
// files below it; a file and an item hold only themselves.)
export function pointWithin(inner, outer) {
  if (outer.kind === 'item') return inner.kind === 'item' && inner.id === outer.id;
  if (inner.kind === 'item') return false;
  if (outer.kind === 'file') return inner.kind === 'file' && inner.id === outer.id;
  return covers(outer.id, inner.id);
}

// The paths a point of the read check names.
function pathsOfPoint(point) {
  const out = [];
  if ((point.kind === 'folder' || point.kind === 'file') && typeof point.id === 'string') out.push(point.id);
  if (typeof point.folder === 'string') out.push(point.folder);
  if (typeof point.file === 'string') out.push(point.file);
  return out.map(cleanPath).filter(Boolean);
}

// Does the share point p open the point of the read check? A folder opens what lies in it.
export function opensPoint(p, point) {
  if (!point || !OPENED_KINDS.includes(point.kind)) return false;
  if (p.kind === 'item') return (point.kind === 'item' && point.id === p.id) || point.item === p.id;
  const paths = pathsOfPoint(point);
  if (p.kind === 'file') return paths.includes(p.id);
  return paths.some((path) => covers(p.id, path));
}

// ── The fold ─────────────────────────────────────────────────────────────────

const fresh = () => ({ shares: new Map(), byTo: new Map(), asks: new Map() });

function addShare(s, e, parent) {
  const p = e.payload;
  if (!isPerson(p.to)) return;
  const points = pointsOf(p.points);
  if (!points || (!points.length && !parent)) return;
  const until = Number.isSafeInteger(p.until) ? p.until : null;
  if (!parent && until === null) return;
  s.shares.set(e.id, { id: e.id, parent, key: e.who, to: p.to, points, until, pass: p.pass === true, why: safeId(p.why, 'content'), at: e.time, ended: null, decisions: [] });
  if (!s.byTo.has(p.to)) s.byTo.set(p.to, []);
  s.byTo.get(p.to).push(e.id);
}

const stateOf = ledgerMemory(SHARES_LOG, fresh, (s, e) => {
  const p = e.payload;
  if (e.kind === 'share-give') addShare(s, e, null);
  else if (e.kind === 'share-pass') {
    const parent = safeId(p.share, 'record');
    if (parent && s.shares.has(parent)) addShare(s, e, parent);
  } else if (e.kind === 'share-end') {
    const id = safeId(p.share, 'record');
    const rec = id ? s.shares.get(id) || s.asks.get(id) : null;
    if (rec && !rec.ended) rec.ended = { at: e.time, key: e.who, why: safeId(p.why, 'content') };
  } else if (e.kind === 'share-ask') {
    const point = pointOf(p.point);
    if (point) s.asks.set(e.id, { id: e.id, key: e.who, point, at: e.time, why: safeId(p.why, 'content'), ended: null });
  } else if (e.kind === 'approval-decide') {
    const id = safeId(p.approval, 'record');
    const rec = id ? s.shares.get(id) : null;
    if (rec && (p.answer === 'yes' || p.answer === 'no')) rec.decisions.push({ at: e.time, key: e.who, answer: p.answer, why: safeId(p.why, 'content') });
  }
});

// ── Moves and switch-offs, from the people state ─────────────────────────────

// person -> [times] when the builder moved to another manager, left a team or was switched off.
const movesMemo = new WeakMap();
function movesOf(store) {
  const ps = peopleState(store);
  const had = movesMemo.get(ps);
  if (had && had.n === ps.events.length) return had.map;
  const map = new Map();
  for (const ev of ps.events) {
    const moved = ev.what === 'left' || (ev.what === 'moved' && ((ev.out && ev.out.length) || ev.manager));
    if (!moved) continue;
    if (!map.has(ev.person)) map.set(ev.person, []);
    map.get(ev.person).push(ev.at);
  }
  for (const list of map.values()) list.sort((a, b) => a - b);
  movesMemo.set(ps, { n: ps.events.length, map });
  return map;
}

export function graceDays(store) {
  const v = rulesOf(store)[GRACE_RULE];
  return Number.isSafeInteger(v) && v >= GRACE_MIN && v <= GRACE_MAX ? v : GRACE_DAYS;
}

// Who must confirm a share whose holder moved or left: one step up from the holder, past the
// holder, the receiver and anyone switched off; in the end the owner. [] when nobody is left.
export function confirmersOf(store, holder, receiver) {
  const owner = ownerPersonOf(store);
  const left = new Set([holder, receiver]);
  const gone = (p) => {
    if (p === owner) return false;
    const b = builderOf(store, p);
    return !b || b.off;
  };
  let c = stepUp(store, holder);
  for (let i = 0; i < 64 && c && (left.has(c) || gone(c)); i += 1) c = stepUp(store, c);
  if (!c || left.has(c) || gone(c)) c = owner && !left.has(owner) ? owner : null;
  return c ? [c] : [];
}

// ── The view of a share at `now` ─────────────────────────────────────────────

function lookOf(store, now) {
  return { store, now, s: stateOf(store), register: registerOf(store), grace: graceDays(store) * DAY_MS, moves: movesOf(store), memo: new Map() };
}

const earliest = (a, b) => (!a ? b : !b ? a : b.at < a.at ? b : a);

function viewIn(look, id, depth = 0) {
  if (look.memo.has(id)) return look.memo.get(id);
  const rec = look.s.shares.get(id);
  if (!rec || depth > MAX_CHAIN) return null;
  look.memo.set(id, null); // a ring of records is not possible; this guards it anyway
  const { now, register } = look;
  const parent = rec.parent ? viewIn(look, rec.parent, depth + 1) : null;
  if (rec.parent && !parent) return null;
  const giver = register.personOf(rec.key);
  const points = parent ? (rec.points.length ? rec.points.filter((p) => parent.points.some((q) => pointWithin(p, q))) : parent.points.map((p) => ({ ...p }))) : rec.points.map((p) => ({ ...p }));
  let until = rec.until;
  if (parent && parent.until !== null && (until === null || parent.until < until)) until = parent.until;
  const pass = rec.pass && (!parent || parent.pass);

  // What ends the share by itself: its own end, its end date, the end of its parent.
  let hard = null;
  if (rec.ended) hard = earliest(hard, { at: rec.ended.at, how: 'ended', by: register.personOf(rec.ended.key), why: rec.ended.why });
  if (until !== null) hard = earliest(hard, { at: until, how: 'expired', by: null, why: null });
  if (parent && parent.end) hard = earliest(hard, { at: parent.end.at, how: 'chain', by: parent.end.by, why: null });
  const before = (t) => t <= now && (!hard || t < hard.at);

  // The waits for a confirmation, one after the other.
  let holder = giver;
  let since = rec.at;
  let end = null;
  let wait = null;
  const waits = [];
  for (let guard = 0; guard < 256; guard += 1) {
    const ev = (look.moves.get(holder) || []).find((t) => t > since && before(t));
    if (ev === undefined) break;
    const due = ev + look.grace;
    const d = rec.decisions.find((x) => x.at >= ev && x.at < due && before(x.at));
    const w = { from: ev, due, holder, holderKey: null, deciders: [], state: 'open', decided: null };
    if (d) {
      const by = register.personOf(d.key);
      w.state = d.answer;
      w.decided = { by, key: d.key, at: d.at, answer: d.answer, why: d.why };
      waits.push(w);
      if (d.answer === 'no') {
        end = { at: d.at, how: 'not-confirmed', by, why: d.why };
        break;
      }
      holder = by;
      since = d.at;
      continue;
    }
    if (before(due)) {
      w.state = 'lapsed';
      waits.push(w);
      end = { at: due, how: 'lapsed', by: null, why: null };
      break;
    }
    if (hard && hard.at <= now) {
      w.state = 'stopped';
      w.decided = { by: hard.by, key: hard.how === 'ended' ? rec.ended.key : null, at: hard.at, answer: 'no', why: hard.why };
      waits.push(w);
      break;
    }
    w.deciders = confirmersOf(look.store, holder, rec.to);
    waits.push(w);
    wait = w;
    break;
  }
  if (!end && !wait && hard && hard.at <= now) end = hard;
  const state = end ? 'ended' : wait ? 'to-confirm' : 'live';
  const v = {
    id: rec.id,
    parent: rec.parent,
    giver,
    giverKey: rec.key,
    holder,
    to: rec.to,
    points,
    until,
    pass,
    why: rec.why,
    at: rec.at,
    state,
    end: end ? { at: end.at, how: end.how, by: end.by } : null,
    wait: wait ? { from: wait.from, due: wait.due, deciders: [...wait.deciders], holder: wait.holder } : null,
    waits: waits.map((w) => ({ from: w.from, due: w.due, holder: w.holder, state: w.state, decided: w.decided ? { ...w.decided } : null })),
    lastWait: null,
  };
  v.lastWait = v.waits.length ? { ...v.waits[v.waits.length - 1], deciders: wait ? [...wait.deciders] : [] } : null;
  look.memo.set(id, v);
  return v;
}

export function shareView(store, id, now) {
  if (typeof id !== 'string') return null;
  return viewIn(lookOf(store, now), id);
}

export function allShares(store, now) {
  const look = lookOf(store, now);
  return [...look.s.shares.keys()].map((id) => viewIn(look, id)).filter(Boolean);
}

export function sharesFor(store, person, now) {
  const look = lookOf(store, now);
  return (look.s.byTo.get(person) || []).map((id) => viewIn(look, id)).filter((v) => v && v.to === person);
}

export function sharesBy(store, person, now) {
  return allShares(store, now).filter((v) => v.giver === person || v.holder === person);
}

export function sharesOpening(store, person, point, now) {
  if (typeof person !== 'string' || !point || !OPENED_KINDS.includes(point.kind)) return [];
  const s = stateOf(store);
  const ids = s.byTo.get(person);
  if (!ids || !ids.length) return [];
  const look = lookOf(store, now);
  const out = [];
  for (const id of ids) {
    const v = viewIn(look, id);
    if (v && v.state !== 'ended' && v.points.some((p) => opensPoint(p, point))) out.push(v);
  }
  return out;
}

export function shareOpening(store, person, point, now) {
  return sharesOpening(store, person, point, now)[0] || null;
}

// The receivers of the shares that are not ended and name this point (a mark's point:
// { kind: 'folder' | 'file' | 'item', id }), something inside it, or something it lies in.
export function sharedWith(store, point, now) {
  const p = pointOf(point);
  if (!p) return [];
  const out = new Set();
  for (const v of allShares(store, now)) {
    if (v.state === 'ended') continue;
    if (v.points.some((q) => pointWithin(q, p) || pointWithin(p, q))) out.add(v.to);
  }
  return [...out].sort();
}

// ── Requests (the request button) ────────────────────────────────────────────

export function asksOf(store) {
  const register = registerOf(store);
  return [...stateOf(store).asks.values()].map((a) => ({
    id: a.id,
    key: a.key,
    asker: register.personOf(a.key),
    point: { ...a.point },
    at: a.at,
    why: a.why,
    ended: a.ended ? { at: a.ended.at, by: register.personOf(a.ended.key), why: a.ended.why } : null,
  }));
}

export function askOf(store, id) {
  return asksOf(store).find((a) => a.id === id) || null;
}

// ── Notices of a share that will end ───────────────────────

// The end a share is heading for (its end date, or the end of its grace period), and the
// three dates of its notices: 7 days before the day it ends, 1 day before, and that day.
export function endingDates(v) {
  let end = null;
  if (v.state === 'ended') end = v.end && (v.end.how === 'expired' || v.end.how === 'lapsed') ? v.end.at : null;
  else if (v.state === 'to-confirm') end = v.until === null ? v.wait.due : Math.min(v.until, v.wait.due);
  else end = v.until;
  if (!Number.isSafeInteger(end)) return [];
  const day0 = Math.floor(end / DAY_MS) * DAY_MS;
  return ENDING_STEPS.map((step) => ({ step, date: day0 - step * DAY_MS, end }));
}
