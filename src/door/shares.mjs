// Named shares: the acts, the asks, the read rule "named-share", the approval "share-confirm"
// and the notices. The state is
// worked out in truth/shares.mjs.
//
// Acts (each signed by a person's own key: the key of an AI actor or a machine gives, passes,
// ends, asks and confirms nothing):
//   share-give { to, points, until, pass, why }
//       A builder (or the owner) gives named points to another builder until an end date.
//       Refused when the receiver is no builder who is switched on (a key tied to no builder),
//       when one point is not reached by the giver now by their own reach (a share is never
//       wider than its giver; what the giver reaches only through a share is passed on with
//       share-pass), and when a builder with nobody reporting to them (a Junior)
//       names a point that belongs to the team and not to them. A point is the giver's own
//       when they read it as their own thing ("own"), take part in the item ("item"), or hold
//       a right named for them that covers it; everything else they reach (by their team, a
//       right for a team or for all, the default rights) belongs to the team. Setting a
//       restricted mark gives no reach and makes nothing "own": a thing the giver marked
//       themselves is judged by the reach they would have without the mark (markedReach).
//   share-pass { share, to, points, until, pass, why }
//       The receiver passes a share on. Refused without the mark "may pass on", while the
//       share waits to be confirmed (no widening), with a point outside the
//       share, an end after the share's end, and when the share no longer opens the point.
//       No points: all of them. until null: the share's own end.
//   share-end { share, why }
//       Ends a share, and so everything passed on from it. By its giver, its holder (who
//       confirmed it), the one who must confirm it now, anyone above the giver or the holder
//       in the reporting line, or the giver of a share it was passed on from. The same act
//       withdraws a request (the one who asked) or answers it with a no (the one asked).
//   share-ask { point, why }
//       The request button: a to-do notice for the one who could share it: the
//       giver of a share the asker holds that touches the point, else the first person up the
//       asker's reporting line who reaches it. It gives nothing; it is gone when the asker can
//       read the point, when it is withdrawn or answered no.
//   approval-decide on the kind "share-confirm" (door/approvals.mjs): the person who must
//       confirm a share that waits answers yes (they must reach every point themselves
//       rule 3, and become its holder) or no (it ends).
// Asks:
//   share.list   the shares I gave or hold (args.all: also those that ended)
//   share.inbox  the shares given to me, and nothing else (args.all: also those that ended);
//                each says whether it opens its points now
//
// THE READ RULE "named-share" (order 15, before "restricted" at 20): it opens a point of the
// kinds folder, file, content, node and item when a share to the asker that is not ended
// names it (a folder share opens what lies in it), AND whoever answers for the share still
// reaches that very point now: for a share that is live, its holder (its giver, or who
// confirmed it), by their own reach; for a passed-on share still held by its giver, the share
// it came from, judged the same way up the chain; while it waits to be confirmed, also the
// one who must confirm it (it keeps working). It answers { via: 'share', share }
// so the access log names the share. A chain is walked at most MAX_DEPTH steps, and a share
// is never looked at twice in one judgment (a guard against a ring).
//
// The board: a share that waits is an open approval of the kind "share-confirm", so the
// approvals source of truth/board.mjs puts it on the board of the one who must confirm it.
// The notices (source "shares"): "share-ends-in-7", "share-ends-in-1" and "share-ends-today"
// (to-know, for the receiver and the holder: 7 days before the day it ends, 1 day before, and
// that day; the end is its end date, or the end of its grace period while it waits);
// "share-to-confirm" (to-know, for the receiver, when its giver moved or left). A request
// ("share-asked") is a card to do on the board of the one asked (the board source "shares").

import { fail } from '../base/errors.mjs';
import { registerSubject } from '../truth/approvals.mjs';
import { boardPoint, registerBoardSource } from '../truth/board.mjs';
import { idOut } from '../truth/ledger.mjs';
import { noticeId, registerNoticeSource } from '../truth/notices.mjs';
import { builderOf, isAbove, isPerson, ownerPersonOf, upLine, wordOf } from '../truth/people.mjs';
import { restrictedOf } from '../truth/restricted.mjs';
import { covers, pathIn, rightsOf } from '../truth/rights.mjs';
import {
  MAX_POINTS,
  OPENED_KINDS,
  SHARES_LOG,
  SHARE_KINDS,
  allShares,
  askOf,
  asksOf,
  endingDates,
  opensPoint,
  pointWithin,
  shareView,
  sharesBy,
  sharesFor,
  sharesOpening,
} from '../truth/shares.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { addRule, couldRead } from './reading.mjs';
import { filesUnder, judgingOwnReach, ownReach, pathPoint } from './rights.mjs';

const MIN_REASON = 3;
const MAX_DEPTH = 16;

// ── Reach ────────────────────────────────────────────────────────────────────

// A builder's OWN reach (what they read without any share) is judged by ownReach of
// door/rights.mjs: while it runs, the rule "named-share" below opens nothing.

// The owner, or a builder who is switched on.
function liveHolder(store, person) {
  if (typeof person !== 'string' || !person) return false;
  if (person === ownerPersonOf(store)) return true;
  const b = builderOf(store, person);
  return Boolean(b && !b.off);
}

// A restricted point is read by nobody without a share. SETTING THE MARK GIVES NO REACH
// (found by the cross-check: an admin with no right, and a receiver of a share, each marked
// a thing and then shared it wider than they reached). The builder who set the mark shares
// the thing only while their own reach would cover it were the mark not there: a right, a
// team, their own thing, never a share and never the mark. Returns that reach ({ via }) or
// null. An admin or the owner who marked without a right gets null: they neither read nor
// share what they marked.
function markedReach(store, person, point, now) {
  const m = restrictedOf(store, point);
  if (!m || m.by !== person || !liveHolder(store, person)) return null;
  const r = ownReach(store, person, point, now, { unmarked: true });
  return r.via ? r : null;
}

function holds(store, person, point, now) {
  return Boolean(ownReach(store, person, point, now).via) || Boolean(markedReach(store, person, point, now));
}

// The point of the read check for a point of a share. (An item is judged by its words.)
export function readPointOf(p) {
  return p.kind === 'item' ? { kind: 'item', id: p.id, part: 'words' } : { kind: p.kind, id: p.id };
}

// Does whoever answers for this share still reach the point now?
function reaches(store, v, point, now, depth, seen) {
  if (depth > MAX_DEPTH || seen.has(v.id)) return false;
  seen.add(v.id);
  const who = v.state === 'to-confirm' && v.wait ? [v.holder, ...v.wait.deciders] : [v.holder];
  for (const person of who) {
    if (!person) continue;
    if (v.parent && person === v.giver && person === v.holder) {
      if (!liveHolder(store, person)) continue;
      const up = shareView(store, v.parent, now);
      if (up && up.state !== 'ended' && up.to === person && up.points.some((p) => opensPoint(p, point)) && reaches(store, up, point, now, depth + 1, seen)) return true;
    } else if (holds(store, person, point, now)) return true;
  }
  return false;
}

// ── The read rule ────────────────────────────────────────────────────────────

addRule(
  'named-share',
  (ctx, point) => {
    if (judgingOwnReach() || ctx.who.kind === 'actor') return null;
    if (!point || !OPENED_KINDS.includes(point.kind)) return null;
    for (const v of sharesOpening(ctx.store, ctx.person, point, ctx.now)) {
      if (reaches(ctx.store, v, point, ctx.now, 0, new Set())) return { via: 'share', share: v.id };
    }
    return null;
  },
  15,
);

// ── The approval "share-confirm" ───────────────────────────────────────

function approvalOfView(v) {
  const w = v.lastWait;
  if (!w) return null;
  let state = w.state;
  if (state === 'open' && v.state !== 'to-confirm') state = 'stopped';
  return {
    id: v.id,
    kind: 'share-confirm',
    log: SHARES_LOG,
    subject: { id: v.id, version: null },
    title: 'confirm a share',
    about: w.holder,
    asked: w.from,
    by: w.holder,
    byKey: null,
    deciders: state === 'open' ? [...w.deciders] : [],
    right: null,
    state,
    decided: w.decided ? { by: w.decided.by, key: w.decided.key, at: w.decided.at, answer: w.decided.answer, why: w.decided.why } : null,
    due: w.due,
    selfDecide: false,
    share: { to: v.to, parent: v.parent, until: v.until, points: v.points.map((p) => ({ kind: p.kind, id: p.id })) },
  };
}

const pointText = (p) => (p.kind === 'item' ? `the item ${p.id}` : `the ${p.kind} "${p.id}"`);

registerSubject('share-confirm', {
  log: SHARES_LOG,
  open: (store, now) => (Number.isSafeInteger(now) ? allShares(store, now).filter((v) => v.state === 'to-confirm').map(approvalOfView).filter(Boolean) : []),
  get: (store, id, now) => {
    if (!Number.isSafeInteger(now)) return null;
    const v = shareView(store, id, now);
    return v ? approvalOfView(v) : null;
  },
  decide(ctx, a, answer) {
    if (answer !== 'yes') return {};
    const v = shareView(ctx.store, a.id, ctx.now);
    if (!v || v.state !== 'to-confirm') fail('STALE', 'this share no longer waits to be confirmed');
    for (const p of v.points) {
      if (!holds(ctx.store, ctx.who.person, readPointOf(p), ctx.now)) fail('NOT_ALLOWED', `you do not reach ${pointText(p)} yourself, so you cannot hold this share (a share never holds more than its holder reaches); answer no, or end it (orchard share end)`);
    }
    return {};
  },
});

// ── Helpers of the acts ──────────────────────────────────────────────────────

function reasonOf(ctx, bytes, what) {
  if (!(bytes instanceof Uint8Array)) fail('NEEDS_REASON', `${what} is needed`);
  const id = ctx.contentId(bytes, what);
  if ([...(ctx.textOf(id) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `${what} is needed, in at least ${MIN_REASON} characters`);
  return id;
}

// The one who acts: a builder who is switched on, or the owner.
function actorOf(ctx, what) {
  const person = ctx.who.person;
  if (ctx.builder && ctx.builder.off) fail('NOT_ALLOWED', 'this builder is switched off');
  if (ctx.builder || person === ownerPersonOf(ctx.store)) return person;
  fail('NOT_ALLOWED', `${what} by a builder (or the owner); the key "${ctx.who.name}" is tied to no builder`);
}

// The receiver: a builder who is switched on, with a live key of their own.
function receiverIn(ctx, to, giver) {
  if (!isPerson(to)) fail('USAGE', 'the receiver is the person word of a builder, such as p-7f3a9c21e0');
  if (to === giver) fail('USAGE', 'a share is given to another builder, not to yourself');
  const b = builderOf(ctx.store, to);
  const key = ctx.register.list().some((k) => !k.revoked && k.kind === 'person' && k.person === to);
  if (!b || b.off || !key) fail('NOT_ALLOWED', `"${to}" is not a builder who is switched on: a share goes only to a key that is tied to a builder`);
  return to;
}

// The points of a request: [{ kind, id }] with clean paths and item ids as text.
// withPath: the ask "share.points" also takes the kind "path" (see there).
function pointsIn(list, allowEmpty, withPath = false) {
  if (!Array.isArray(list)) fail('USAGE', 'the points of a share are a list');
  if (list.length > MAX_POINTS) fail('USAGE', `a share names at most ${MAX_POINTS} points`);
  if (!list.length && !allowEmpty) fail('USAGE', 'a share names at least one point: a folder, a file or an item');
  const out = [];
  const seen = new Set();
  for (const raw of list) out.push(pointIn(raw, withPath));
  return out.filter((p) => {
    const k = `${p.kind}|${p.id}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function pointIn(raw, withPath = false) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw instanceof Uint8Array) fail('USAGE', 'a point of a share is { kind, id }');
  if (withPath && raw.kind === 'path') return { kind: 'path', id: pathIn(raw.id, 'the path') };
  if (!SHARE_KINDS.includes(raw.kind)) fail('USAGE', `a point of a share is one of: ${SHARE_KINDS.join(', ')}`);
  if (raw.kind === 'item') return { kind: 'item', id: idOut(raw.id, 'record', 'the item') };
  return { kind: raw.kind, id: pathIn(raw.id, `the ${raw.kind}`) };
}

const SAY = (path) => ({ folder: `write it as ${path}/ or folder:${path}`, file: `write it as file:${path}` });

// The points with every path checked against what it is in the lines (rights.mjs
// pathPoint): a point "file" that is a folder there, a point "folder" that is a file, and a
// path that is neither are refused; a point "path" (only in the ask "share.points") becomes
// what it is. So a folder is shared as the folder whether or not it was written with a "/"
// at its end. A person who does not reach a path is told only that, never whether it is
// there. line: the line to look in, or null for every line.
// Returns [{ point, line }], without doubles; point is { kind, id } as it is kept.
function pathsOf(ctx, person, points, line) {
  const out = [];
  const seen = new Set();
  for (const p of points) {
    let found = { point: p, line: null, lines: [] };
    if (p.kind !== 'item') {
      const asked = p.kind === 'path' ? [{ kind: 'folder', id: p.id }, { kind: 'file', id: p.id }] : [p];
      const reached = asked.some((q) => Boolean(ownReach(ctx.store, person, q, ctx.now).via) || Boolean(markedReach(ctx.store, person, q, ctx.now)) || couldRead(ctx.store, person, q, ctx.now));
      const notReached = () => fail('NOT_ALLOWED', `you do not reach "${p.id}": a share is never wider than its giver`);
      if (!reached) notReached();
      let pt;
      try {
        pt = pathPoint(ctx.store, person, p.id, p.kind, line, SAY(p.id));
      } catch (err) {
        // "There is no such file or folder" is said only to a person who may read the folder
        // it would stand in. Anyone else gets the same words as for a path they do not
        // reach, so that the two cannot be told apart and nobody can try out which paths exist.
        const cut = p.id.replace(/\/+$/, '').lastIndexOf('/');
        const parent = { kind: 'folder', id: cut < 0 ? '' : p.id.slice(0, cut) };
        // (Judged by the person's own rights alone: a right that covers the folder, or the
        // path itself. A share or a mark that reaches other files gives no view of this one.)
        const seesParent = Boolean(ownReach(ctx.store, person, parent, ctx.now).via) || Boolean(ownReach(ctx.store, person, { kind: 'file', id: p.id }, ctx.now).via);
        if (err && err.code === 'UNKNOWN' && !seesParent) notReached();
        throw err;
      }
      found = { point: { kind: pt.kind, id: pt.id }, line: pt.line, lines: pt.lines };
    }
    const k = `${found.point.kind}|${found.point.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(found);
  }
  return out;
}

// What was shared, in words for the answer: each point with the line it was found in and,
// for a folder, how many files under it the giver reaches there (the receiver gets those).
// A folder that stands in several lines is counted in each of the first MAX_LINES of them,
// and the line with the most files is named.
const MAX_COUNTED = 10000;
const MAX_LINES = 10;
function shownOf(ctx, person, found) {
  return found.map(({ point, line, lines }) => {
    if (point.kind === 'item') return { kind: 'item', id: point.id, line: null, files: null, more: false };
    if (point.kind === 'file') return { kind: 'file', id: point.id, line, files: 1, more: false };
    const keep = (path) => Boolean(ownReach(ctx.store, person, { kind: 'file', id: path }, ctx.now).via) || Boolean(markedReach(ctx.store, person, { kind: 'file', id: path }, ctx.now));
    let best = null;
    for (const name of [line, ...lines.filter((n) => n !== line)].slice(0, MAX_LINES)) {
      const n = filesUnder(ctx.store, name, point.id, MAX_COUNTED, keep);
      if (!best || n.files > best.files) best = { line: name, ...n };
    }
    return { kind: 'folder', id: point.id, line: best.line, files: best.files, more: best.more };
  });
}

// The line a request names, or null.
function lineIn(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !v) fail('USAGE', 'the line is a name, such as main');
  return v;
}

function untilIn(ctx, v, what) {
  if (!Number.isSafeInteger(v)) fail('USAGE', `${what} is a time (milliseconds)`);
  if (v <= ctx.now) fail('USAGE', `${what} lies in the past`);
  return v;
}

// Is the path covered by a right named for this person (their own, not their team's)?
function personalRight(store, person, path) {
  return rightsOf(store).some((r) => r.whom === 'person' && r.name === person && r.mode !== 'none' && covers(r.folder, path));
}

// 'own' | 'team' for a point the giver reaches by their own reach; refuses when they do not.
function reachOfGiver(ctx, giver, p) {
  const pt = readPointOf(p);
  let r = ownReach(ctx.store, giver, pt, ctx.now);
  if (!r.via) {
    // A thing the giver marked restricted themselves: judged by the reach they would have
    // without the mark (the mark is no reach, and no "own work").
    const marked = markedReach(ctx.store, giver, pt, ctx.now);
    if (!marked) {
      if (couldRead(ctx.store, giver, pt, ctx.now)) fail('NOT_ALLOWED', `you reach ${pointText(p)} only through a share; pass it on (orchard share pass), when its giver marked it "may pass on"`);
      fail('NOT_ALLOWED', `you do not reach ${pointText(p)}: a share is never wider than its giver${restrictedOf(ctx.store, pt) ? ' (it is marked restricted; setting or holding a mark gives no reach)' : ''}`);
    }
    r = marked;
  }
  if (r.via === 'own' || r.via === 'item') return 'own';
  if (r.via === 'right' && p.kind !== 'item' && personalRight(ctx.store, giver, p.id)) return 'own';
  return 'team';
}

const pointOut = (p) => ({ kind: p.kind, id: p.id });

// The shares passed on from this one, at every step.
function descendantsOf(store, id, now) {
  const all = allShares(store, now);
  const out = [];
  const ids = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const v of all) {
      if (v.parent && ids.has(v.parent) && !ids.has(v.id)) {
        ids.add(v.id);
        out.push(v);
        grew = true;
      }
    }
  }
  return out;
}

// The one a request goes to: back to the giver of a share the asker holds that touches the
// point, else the first one up the asker's reporting line who reaches it.
export function askedOf(store, asker, point, now) {
  const mine = sharesFor(store, asker, now)
    .filter((v) => v.points.some((q) => pointWithin(point, q) || pointWithin(q, point)))
    .sort((a, b) => b.at - a.at);
  for (const v of mine) if (v.holder && v.holder !== asker && liveHolder(store, v.holder)) return v.holder;
  const pt = readPointOf(point);
  for (const p of upLine(store, asker).line) if (p !== asker && liveHolder(store, p) && couldRead(store, p, pt, now)) return p;
  return null;
}

// ── share-give ───────────────────────────────────────────────────────────────

defineAct('share-give', {
  log: SHARES_LOG,
  fields: ['to', 'points', 'until', 'pass', 'why', 'line'],
  by: 'person',
  run(ctx) {
    const p = ctx.payload;
    const giver = actorOf(ctx, 'a share is given');
    const to = receiverIn(ctx, p.to, giver);
    const line = lineIn(p.line);
    const asked = pointsIn(p.points, false);
    const until = untilIn(ctx, p.until, 'the end date of the share');
    if (typeof p.pass !== 'boolean') fail('USAGE', 'the mark "may pass on" is true or false');
    const found = pathsOf(ctx, giver, asked, line);
    const points = found.map((f) => f.point);
    const junior = wordOf(ctx.store, giver) === 'junior' && giver !== ownerPersonOf(ctx.store);
    for (const pt of points) {
      const reach = reachOfGiver(ctx, giver, pt);
      if (reach === 'team' && junior) fail('NOT_ALLOWED', `${pointText(pt)} belongs to the team, not to you; nobody reports to you, so you share only your own work (a Lead and above shares what belongs to the team)`);
    }
    const why = reasonOf(ctx, p.why, 'the reason of the share');
    return { result: { share: ctx.id, giver, to, points: points.map(pointOut), until, pass: p.pass, why, shown: shownOf(ctx, giver, found) } };
  },
});

// ── share.points ─────────────────────────────────────────────────────────────
// What the paths of a share are, before it is signed: the command asks this, then signs the
// points as they are. args: { points: [{ kind: 'folder' | 'file' | 'path' | 'item', id }],
// line: a line name or null, to: the receiver or null }. A point "path" is a path written without "folder:", "file:"
// or a "/" at its end: it becomes the folder or the file it is in the lines. The asker must
// reach each path (by their own reach or through a share); otherwise they are told only that.
// Answers { points: [{ kind, id, line }] }.
defineAsk('share.points', {
  by: 'person',
  run(ctx, args) {
    // With "to" (share give): the giver and the receiver are judged first, as
    // the act judges them, so the answer to a share that cannot be given at all is the same.
    if (args.to !== undefined && args.to !== null) receiverIn(ctx, args.to, actorOf(ctx, 'a share is given'));
    const line = lineIn(args.line);
    const found = pathsOf(ctx, ctx.person, pointsIn(args.points, false, true), line);
    return { points: found.map((f) => ({ kind: f.point.kind, id: f.point.id, line: f.line })) };
  },
});

// ── share-pass ───────────────────────────────────────────────────────────────

defineAct('share-pass', {
  log: SHARES_LOG,
  fields: ['share', 'to', 'points', 'until', 'pass', 'why'],
  by: 'person',
  run(ctx) {
    const p = ctx.payload;
    const me = actorOf(ctx, 'a share is passed on');
    const id = idOut(p.share, 'record', 'the share');
    const v = shareView(ctx.store, id, ctx.now);
    if (!v || v.to !== me) fail('UNKNOWN', `there is no share ${id} given to you`);
    if (v.state === 'ended') fail('STALE', `the share ${id} has ended`);
    if (v.state === 'to-confirm') fail('NOT_ALLOWED', 'this share waits to be confirmed (its giver moved or left); nothing is passed on from it until then');
    if (!v.pass) fail('NOT_ALLOWED', 'this share was not given with the mark "may pass on"; ask its giver to share it (orchard share ask)');
    const to = receiverIn(ctx, p.to, me);
    const asked = pathsOf(ctx, me, pointsIn(p.points, true), null).map((f) => f.point);
    for (const pt of asked) if (!v.points.some((q) => pointWithin(pt, q))) fail('NOT_ALLOWED', `${pointText(pt)} is not in the share you pass on: each step only narrows`);
    const points = asked.length ? asked : v.points.map(pointOut);
    let until = v.until;
    if (p.until !== null && p.until !== undefined) {
      until = untilIn(ctx, p.until, 'the end date');
      if (v.until !== null && until > v.until) fail('NOT_ALLOWED', 'a passed-on share ends no later than the share it comes from');
    }
    if (typeof p.pass !== 'boolean') fail('USAGE', 'the mark "may pass on" is true or false');
    for (const pt of points) {
      const rp = readPointOf(pt);
      if (!reaches(ctx.store, v, rp, ctx.now, 0, new Set())) fail('NOT_ALLOWED', `the share no longer opens ${pointText(pt)}: its giver does not reach it now`);
    }
    const why = reasonOf(ctx, p.why, 'the reason');
    return { result: { share: ctx.id, from: id, to, points: points.map(pointOut), until, pass: p.pass, why } };
  },
});

// ── share-end ────────────────────────────────────────────────────────────────

function mayEnd(store, me, v, now) {
  if (me === v.giver || me === v.holder) return true;
  if (v.wait && v.wait.deciders.includes(me)) return true;
  if (isAbove(store, me, v.giver) || (v.holder && isAbove(store, me, v.holder))) return true;
  for (let up = v.parent ? shareView(store, v.parent, now) : null, i = 0; up && i < MAX_DEPTH; i += 1) {
    if (me === up.giver || me === up.holder) return true;
    up = up.parent ? shareView(store, up.parent, now) : null;
  }
  return false;
}

defineAct('share-end', {
  log: SHARES_LOG,
  fields: ['share', 'why'],
  by: 'person',
  run(ctx) {
    const me = ctx.who.person;
    if (ctx.builder && ctx.builder.off) fail('NOT_ALLOWED', 'this builder is switched off');
    const id = idOut(ctx.payload.share, 'record', 'the share');
    const v = shareView(ctx.store, id, ctx.now);
    if (!v) {
      const a = askOf(ctx.store, id);
      if (!a) fail('UNKNOWN', `there is no share ${id}`);
      if (a.ended) fail('STALE', 'this request was answered or withdrawn already');
      if (a.asker !== me && askedOf(ctx.store, a.asker, a.point, ctx.now) !== me) fail('UNKNOWN', `there is no share ${id}`);
      const why = reasonOf(ctx, ctx.payload.why, 'the reason');
      return { result: { share: id, request: true, ended: 0, why } };
    }
    if (v.state === 'ended') fail('STALE', `the share ${id} has ended already`);
    if (!mayEnd(ctx.store, me, v, ctx.now)) fail('NOT_ALLOWED', 'a share is ended by its giver, its holder, the one who must confirm it, or someone above the giver in the reporting line');
    const why = reasonOf(ctx, ctx.payload.why, 'the reason');
    const below = descendantsOf(ctx.store, id, ctx.now).filter((x) => x.state !== 'ended').length;
    return { result: { share: id, request: false, ended: below + 1, why } };
  },
});

// ── share-ask ────────────────────────────────────────────────────────────────

defineAct('share-ask', {
  log: SHARES_LOG,
  fields: ['point', 'why'],
  by: 'person',
  run(ctx) {
    const me = actorOf(ctx, 'a share is asked for');
    const point = pointIn(ctx.payload.point);
    if (couldRead(ctx.store, me, readPointOf(point), ctx.now)) fail('USAGE', `you can read ${pointText(point)} already`);
    const to = askedOf(ctx.store, me, point, ctx.now);
    if (!to) fail('UNKNOWN', `nobody up your reporting line could share ${pointText(point)} with you; talk to your manager`);
    const why = reasonOf(ctx, ctx.payload.why, 'the reason');
    return { result: { ask: ctx.id, to, point: pointOut(point), why } };
  },
});

// ── Notices ────────────────────────────────────────────────────────────

const others = (list, person) => [...new Set(list.filter((p) => typeof p === 'string' && p && p !== person))].sort();

registerNoticeSource('shares', (store, person, now) => {
  const out = [];
  for (const v of allShares(store, now)) {
    const receiver = v.to === person;
    const holder = v.holder === person || v.giver === person;
    if (!receiver && !holder) continue;
    for (const d of endingDates(v)) {
      if (now < d.date || (d.date < v.at && d.step !== 0)) continue;
      if (v.end && v.end.at < d.date) continue;
      const what = d.step ? `share-ends-in-${d.step}` : 'share-ends-today';
      out.push({ id: noticeId(what, `${v.id}:${d.end}`), kind: 'to-know', what, name: v.id, date: d.date, ask: others(receiver ? [v.holder] : [v.to], person), point: boardPoint(person, v.id) });
    }
    if (receiver) {
      for (const w of v.waits) {
        if (w.from > now) continue;
        out.push({ id: noticeId('share-to-confirm', `${v.id}:${w.from}`), kind: 'to-know', what: 'share-to-confirm', name: v.id, date: w.from, ask: others(w.decided ? [w.decided.by] : v.wait ? v.wait.deciders : [], person), point: boardPoint(person, v.id) });
      }
    }
  }
  return out;
});

// A REQUEST IS A CARD TO DO on the board of the one asked, until it is shared or ended
// (the receiver asks, the giver answers). It is a card and not only a notice:
// the board shows the cards of its column "todo", and every such card is a to-do notice
// with the same id (truth/notices.mjs, the source "board"). (Until 2026-11-25 it was made
// as a to-do notice only, which no board ever showed: fault 15 of the test run.) The title
// holds no name and no path.
registerBoardSource('shares', (store, person, now) => {
  const out = [];
  for (const a of asksOf(store)) {
    if (a.ended || !a.asker || a.asker === person || !liveHolder(store, a.asker)) continue;
    if (askedOf(store, a.asker, a.point, now) !== person) continue;
    if (couldRead(store, a.asker, readPointOf(a.point), now)) continue;
    out.push({ id: noticeId('share-asked', a.id), kind: 'share-asked', column: 'todo', title: 'answer a request to share', thing: { kind: 'share-ask', id: a.id }, date: a.at, waitsOn: [person], ask: [a.asker], point: boardPoint(person, a.id) });
  }
  return out;
});

// ── Asks ─────────────────────────────────────────────────────────────────────

function shareOut(store, v, now, withWorks) {
  const out = {
    id: v.id,
    parent: v.parent,
    giver: v.giver,
    holder: v.holder,
    to: v.to,
    points: v.points.map(pointOut),
    until: v.until,
    pass: v.pass,
    at: v.at,
    state: v.state,
    end: v.end ? { at: v.end.at, how: v.end.how, by: v.end.by || null } : null,
    wait: v.wait ? { from: v.wait.from, due: v.wait.due, deciders: [...v.wait.deciders] } : null,
  };
  if (withWorks) out.works = v.state !== 'ended' && v.points.every((p) => reaches(store, v, readPointOf(p), now, 0, new Set()));
  return out;
}

function listed(ctx, list) {
  const kept = new Set(ctx.filter(list.map((v) => ({ kind: 'share', id: v.id, owner: ctx.person }))).map((pt) => pt.id));
  return list.filter((v) => kept.has(v.id));
}

defineAsk('share.list', {
  by: 'person',
  run(ctx, args) {
    if (typeof ctx.person !== 'string' || !ctx.person) fail('NOT_ALLOWED', 'this key belongs to no person');
    const all = args.all === true;
    const list = sharesBy(ctx.store, ctx.person, ctx.now).filter((v) => all || v.state !== 'ended');
    return { person: ctx.person, all, shares: listed(ctx, list).map((v) => shareOut(ctx.store, v, ctx.now, false)) };
  },
});

defineAsk('share.inbox', {
  by: 'person',
  run(ctx, args) {
    if (typeof ctx.person !== 'string' || !ctx.person) fail('NOT_ALLOWED', 'this key belongs to no person');
    const all = args.all === true;
    const list = sharesFor(ctx.store, ctx.person, ctx.now).filter((v) => all || v.state !== 'ended');
    return { person: ctx.person, all, shares: listed(ctx, list).map((v) => shareOut(ctx.store, v, ctx.now, true)) };
  },
});
