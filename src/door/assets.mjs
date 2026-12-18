// The design asset store. The state of each
// version, the edit lock, the end date; and the read rule "asset".
//
// Acts (each in the log "assets", truth/assets.mjs):
//   asset-state  { path, content, state, why, team }   a builder of the team that holds the
//                asset. "approved" and "archived", and every change away from a state that
//                is not "working", only by a Lead and above of that team (wordOf), never by
//                the key of an AI actor. The first state of a path names its team ("team",
//                a team the signer is in).
//   asset-lock   { path, minutes, why }   a builder who may write the path takes its edit
//                lock, for at most "assets.lock_minutes" minutes. While it stands, a change
//                to the path by anyone but the holder is refused at the door (checks.mjs).
//                The holder may take it again (a new time from now).
//   asset-unlock { path, why }   the holder; or, before its time, a Lead and above of the
//                holder's line (isAbove), or an admin: then a row of the admin log
//                ("asset-unlock") and an alert to the owner and the auditor.
//   asset-end    { path, until, why }   a Lead and above of the team: the end date of the
//                asset (the end of a licence or a campaign). Past it, the asset counts as
//                archived and drops out of the normal list. until: null takes it off.
// Asks:
//   assets.list  { all, line, path }  the assets the asker may see, each with the version
//                they see: the members of the team the version at the head of the line (any
//                state); everyone else the newest approved version. all: also those past
//                their end date. path: that one asset only.
//   assets.open  { path, content, line }  which version of an asset the asker reads (the
//                bytes are then fetched and written by the command): read through the read
//                check, written into the access log
//   assets.locks {}  the locks that stand now
//
// THE READ RULE "asset" (order 62, between "right" (60) and "directory" (65)): a point
//   { kind: 'asset', id: path, content, folder: path }
// is read by whoever may read the file at that path, when the version is approved; a
// version that is not approved only by the members of the asset's own team. The asks of
// this area hand out a version only through such a point.
//
// A design asset store is a store of class "internal": the acts are refused in
// a store of another class.

import { fail } from '../base/errors.mjs';
import { grayOf } from '../truth/gray.mjs';
import { idOut, wordIn } from '../truth/ledger.mjs';
import { isAbove, teamOf, wordOf } from '../truth/people.mjs';
import { ASSET_CLASS, ASSET_STATES, assetAt, assetVersionsOf, assetPathIn, assets, contentAt, hasState, lockOn, locksNow, stateOfVersion, stoodAt } from '../truth/assets.mjs';
import { checkRefName } from '../truth/refs.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { pathDenied, policyAllows } from './checks.mjs';
import { addRule, checkWrite, howRead } from './reading.mjs';

const MIN_REASON = 3;
const LEAD_UP = Object.freeze(['lead', 'manager', 'director']);
const TO_TOP = Object.freeze(['owner', 'auditor']);

// ── Helpers ──────────────────────────────────────────────────────────────────

function assetStore(ctx) {
  const cls = ctx.store.genesis.cls;
  if (cls !== ASSET_CLASS) fail('NOT_ALLOWED', `design assets are kept in a store of class "${ASSET_CLASS}"; this store is of class "${cls}"`);
}

function reasonOf(ctx, bytes, what = 'the reason') {
  if (!(bytes instanceof Uint8Array)) fail('NEEDS_REASON', `${what} is needed`);
  const id = ctx.contentId(bytes, what);
  if ([...(ctx.textOf(id) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `${what} is needed, in at least ${MIN_REASON} characters`);
  return id;
}

const inTeam = (builder, team) => Boolean(builder && !builder.off && team && builder.teams.includes(team));
const leadUp = (store, person) => LEAD_UP.includes(wordOf(store, person));
const isAdmin = (who) => who.kind === 'person' && who.roles.includes('admin');
const when = (ms) => new Date(ms).toISOString();

// May this key write the bytes of this path? The rule book's path policy and the rights.
function mayWrite(ctx, path) {
  if (pathDenied(ctx.rules, path)) fail('NOT_ALLOWED', `nobody may write "${path}": the rule book denies that path`);
  if (!policyAllows(ctx.rules.policy, ctx.who.person, path, ctx.rules['paths.portable'])) fail('NOT_ALLOWED', `the rules of this store do not let ${ctx.who.person} write "${path}"`);
  checkWrite(ctx.store, ctx.who, path, ctx.now);
}

// ── The read rules ───────────────────────────────────────────────────────────

// "asset-working" (order 55, before the rights at 60): a file or a content that is a version
// of an asset, and is not approved, is denied to everyone who is not a member of the asset's
// team (also the owner, an admin, the auditor): "file show", "checkout", a clone's fetch.
// The members go on to the later rules. What no state record makes an asset version is left
// to the other rules. (The points of this area that ask about a path only, not about its
// bytes, carry pathOnly: true and are left alone: the rule "asset" below judges the bytes.)
addRule(
  'asset-working',
  (ctx, point) => {
    if ((point.kind !== 'file' && point.kind !== 'content') || point.pathOnly === true) return null;
    const list = assetVersionsOf(ctx.store, point, ctx.now);
    for (const v of list) {
      if (v.state === 'approved' || inTeam(ctx.builder, v.team)) continue;
      return { deny: `this is a version of the design asset "${v.path}" that is ${v.state}; outside the team "${v.team}" only approved versions are read` };
    }
    return null;
  },
  55,
);

addRule(
  'asset',
  (ctx, point) => {
    if (point.kind !== 'asset') return null;
    if (ctx.who.kind !== 'person') return { deny: 'a design asset is read by a person or by the AI actor of one' };
    const path = typeof point.id === 'string' ? point.id : null;
    if (!path) return { deny: 'the point names no asset' };
    const file = howRead(ctx.store, ctx.person, { kind: 'file', id: path, pathOnly: true }, ctx.now);
    if (!file.via) return { deny: file.deny || 'this file may not be read' };
    const a = assetAt(ctx.store, path, ctx.now);
    if (!a || !a.team) return { via: file.via, share: file.share || null };
    const state = typeof point.content === 'string' ? stateOfVersion(ctx.store, path, point.content, ctx.now) : 'working';
    if (state === 'approved') return { via: file.via, share: file.share || null };
    if (inTeam(ctx.builder, a.team)) return { via: 'team' };
    return { deny: `this version is ${state}; outside the team "${a.team}" only approved versions are read` };
  },
  62,
);

// ── Acts ─────────────────────────────────────────────────────────────────────

defineAct('asset-state', {
  log: 'assets',
  fields: ['path', 'content', 'state', 'why', 'team'],
  by: 'builder',
  run(ctx) {
    assetStore(ctx);
    const p = ctx.payload;
    const path = assetPathIn(p.path);
    const content = idOut(p.content, 'content', 'the version (the content id)');
    if (!ASSET_STATES.includes(p.state)) fail('USAGE', `the state of a version is one of: ${ASSET_STATES.join(', ')}`);
    const a = assetAt(ctx.store, path, ctx.now);
    let team = a && a.team ? a.team : null;
    const named = p.team === null || p.team === undefined ? null : wordIn(p.team, 'the team');
    if (team && named && named !== team) fail('USAGE', `the asset "${path}" is held by the team "${team}"; a later state names that team or none`);
    if (!team) {
      const mine = ctx.builder ? [...ctx.builder.teams] : [];
      if (!named) fail('USAGE', `the first state of "${path}" names the team that holds it (--team)${mine.length ? `; you are in: ${mine.join(', ')}` : '; you are in no team yet'}`);
      if (!teamOf(ctx.store, named)) fail('UNKNOWN', `there is no team "${named}"`);
      if (!mine.includes(named)) fail('NOT_ALLOWED', `an asset is given to a team its first state is set by a member of; you are not in the team "${named}"`);
      team = named;
    }
    if (!inTeam(ctx.builder, team)) fail('NOT_ALLOWED', `the state of "${path}" is set by the team that holds it ("${team}")`);
    if (!stoodAt(ctx.store, path, content)) fail('UNKNOWN', `the content ${content} never stood at "${path}" on a line of this store`);
    if (grayOf(ctx.store, content)) fail('HIDDEN_CONTENT', 'this version was hidden in this store');
    const before = a && hasState(ctx.store, path, content) ? a.versions.find((v) => v.content === content).set : 'working';
    if (hasState(ctx.store, path, content) && before === p.state) fail('USAGE', `this version of "${path}" is "${p.state}" already`);
    // Approving, archiving and every step back from those: a Lead and above of the team.
    if ((p.state !== 'working' || before !== 'working') && !leadUp(ctx.store, ctx.who.person)) fail('NOT_ALLOWED', `a version is ${p.state === 'working' ? 'set back to working' : p.state} by a Lead or above of the team "${team}" (builders report to them); you are "${wordOf(ctx.store, ctx.who.person)}"`);
    const why = reasonOf(ctx, p.why);
    return { result: { path, content, state: p.state, before, team, why } };
  },
});

defineAct('asset-lock', {
  log: 'assets',
  fields: ['path', 'minutes', 'why'],
  by: 'builder',
  run(ctx) {
    assetStore(ctx);
    const p = ctx.payload;
    const path = assetPathIn(p.path);
    const most = ctx.rules['assets.lock_minutes'];
    if (!Number.isSafeInteger(p.minutes) || p.minutes < 1 || p.minutes > most) fail('USAGE', `a lock stands 1 to ${most} minutes (the rule book: assets.lock_minutes)`);
    mayWrite(ctx, path);
    const held = lockOn(ctx.store, path, ctx.now);
    if (held && held.holder !== ctx.who.person) fail('NOT_ALLOWED', `"${path}" is locked by ${held.holder || 'another person'} until ${when(held.until)}`);
    const why = reasonOf(ctx, p.why);
    const until = ctx.now + p.minutes * 60 * 1000;
    return { result: { path, holder: ctx.who.person, since: ctx.now, until, minutes: p.minutes, renewed: Boolean(held), why } };
  },
});

defineAct('asset-unlock', {
  log: 'assets',
  fields: ['path', 'why'],
  by: 'person',
  run(ctx) {
    assetStore(ctx);
    const path = assetPathIn(ctx.payload.path);
    const held = lockOn(ctx.store, path, ctx.now);
    if (!held) fail('UNKNOWN', `no lock stands on "${path}" (a lock ends by itself after its time)`);
    const why = reasonOf(ctx, ctx.payload.why);
    const result = { path, holder: held.holder, lock: held.id, by: ctx.who.person, why };
    if (held.holder === ctx.who.person) return { result: { ...result, own: true } };
    const admin = isAdmin(ctx.who);
    const above = Boolean(held.holder) && isAbove(ctx.store, ctx.who.person, held.holder) && leadUp(ctx.store, ctx.who.person);
    if (!admin && !above) fail('NOT_ALLOWED', `the lock of "${path}" is ${held.holder || 'another person'}'s; before its time it is released by them, by a Lead or above of their line, or by an admin`);
    return {
      result: { ...result, own: false, as: admin ? 'admin' : 'line' },
      about: { lock: held.id, holder: held.holder || null, as: admin ? 'admin' : 'line' },
      alerts: [{ kind: 'asset-unlock', to: [...TO_TOP] }],
    };
  },
});

defineAct('asset-end', {
  log: 'assets',
  fields: ['path', 'until', 'why'],
  by: 'builder',
  run(ctx) {
    assetStore(ctx);
    const p = ctx.payload;
    const path = assetPathIn(p.path);
    const a = assetAt(ctx.store, path, ctx.now);
    if (!a || !a.team) fail('UNKNOWN', `"${path}" is not a design asset of this store (no version of it has a state)`);
    if (!inTeam(ctx.builder, a.team) || !leadUp(ctx.store, ctx.who.person)) fail('NOT_ALLOWED', `the end date of "${path}" is set by a Lead or above of the team "${a.team}"`);
    const until = p.until === null || p.until === undefined ? null : p.until;
    if (until !== null && (!Number.isSafeInteger(until) || until <= 0)) fail('USAGE', 'the end date is a time in milliseconds, or nothing to take it off');
    const had = a.end ? a.end.until : null;
    if (had === until) fail('USAGE', until === null ? `"${path}" has no end date` : `"${path}" ends at ${when(until)} already`);
    const why = reasonOf(ctx, p.why);
    return { result: { path, until, before: had, team: a.team, why } };
  },
});

// ── Asks ─────────────────────────────────────────────────────────────────────

const lineIn = (v) => {
  const line = v === undefined || v === null ? 'main' : v;
  if (typeof line !== 'string') fail('USAGE', 'the line is a name');
  checkRefName(line);
  return line;
};

const pointOf = (path, content) => ({ kind: 'asset', id: path, content, folder: path });

// The version of an asset the asker sees: the members of its team the one at the head of
// the line; everyone else the newest approved one (or none).
function versionFor(ctx, a, line) {
  if (inTeam(ctx.builder, a.team)) return { content: contentAt(ctx.store, line, a.path), member: true };
  return { content: a.approved, member: false };
}

const lockOut = (l) => (l ? { holder: l.holder, since: l.since, until: l.until, lock: l.id } : null);

defineAsk('assets.list', {
  run(ctx, args) {
    const all = args.all === true;
    const line = lineIn(args.line);
    const only = args.path === undefined || args.path === null ? null : assetPathIn(args.path);
    let list = assets(ctx.store, ctx.now);
    if (only) list = list.filter((a) => a.path.toLowerCase() === only.toLowerCase());
    const rows = [];
    for (const a of list) {
      if (a.ended && !all) continue;
      const v = versionFor(ctx, a, line);
      if (!v.content) {
        if (!v.member) continue;
        if (!ctx.may({ kind: 'file', id: a.path, pathOnly: true })) continue;
      }
      rows.push({ a, v });
    }
    const points = rows.filter((r) => r.v.content).map((r) => pointOf(r.a.path, r.v.content));
    const kept = new Set(ctx.filter(points).map((pt) => `${pt.id}\n${pt.content}`));
    const out = [];
    for (const { a, v } of rows) {
      if (v.content && !kept.has(`${a.path}\n${v.content}`)) continue;
      const version = v.content ? a.versions.find((x) => x.content === v.content) : null;
      out.push({
        path: a.path,
        team: a.team,
        member: v.member,
        content: v.content,
        state: v.content ? stateOfVersion(ctx.store, a.path, v.content, ctx.now) : null,
        recorded: Boolean(version),
        size: v.content ? ctx.store.content.sizeOf(v.content) : null,
        approved: v.member ? a.approved : v.content,
        until: a.end ? a.end.until : null,
        ended: a.ended,
        lock: lockOut(a.lock),
        versions: v.member ? a.versions.map((x) => ({ content: x.content, state: x.state, by: x.by, at: x.at })) : [],
      });
    }
    return { line, all, assets: out };
  },
});

defineAsk('assets.open', {
  run(ctx, args) {
    const path = assetPathIn(args.path);
    const line = lineIn(args.line);
    const a = assetAt(ctx.store, path, ctx.now);
    if (!a || !a.team) fail('UNKNOWN', `"${path}" is not a design asset of this store`);
    let content;
    if (args.content !== undefined && args.content !== null) {
      content = idOut(args.content, 'content', 'the version (the content id)');
      if (!stoodAt(ctx.store, path, content)) fail('UNKNOWN', `the content ${content} never stood at "${path}" on a line of this store`);
    } else {
      content = versionFor(ctx, a, line).content;
      if (!content) fail('UNKNOWN', inTeam(ctx.builder, a.team) ? `"${path}" is not on the line "${line}"` : `"${path}" has no approved version yet; outside the team "${a.team}" only approved versions are read`);
    }
    ctx.read(pointOf(path, content));
    if (grayOf(ctx.store, content)) fail('HIDDEN_CONTENT', 'this version was hidden in this store');
    return {
      path,
      team: a.team,
      content,
      state: stateOfVersion(ctx.store, path, content, ctx.now),
      size: ctx.store.content.sizeOf(content),
      ended: a.ended,
      lock: lockOut(a.lock),
    };
  },
});

defineAsk('assets.locks', {
  run(ctx) {
    const list = locksNow(ctx.store, ctx.now);
    const kept = new Set(ctx.filter(list.map((l) => ({ kind: 'file', id: l.path, pathOnly: true }))).map((pt) => pt.id));
    return { locks: list.filter((l) => kept.has(l.path)).map((l) => ({ path: l.path, holder: l.holder, since: l.since, until: l.until, lock: l.id, why: l.why })) };
  },
});
