// The workspace per builder: the acts, the asks, the read rules and the notices. The state, the shape of an entry
// and the keeping time are worked out in truth/workspace.mjs: read its header first.
//
// Acts (log "workspace"):
//   workspace-save     { kind, content, name, actor, sources }
//       A builder saves a draft, or a memory entry for one of their own AI actors; or the
//       key of an AI actor (in good standing, with a live grant) saves a memory entry or a
//       draft for the builder behind it. The entry belongs to that builder. A machine never.
//   workspace-edit     { entry, content, sources }   the builder, for every entry of theirs;
//       an AI actor only for its own memory entries. The sources are added, never dropped.
//   workspace-delete   { entry, why }   the builder alone, with their own key. It is a hide,
//       not a purge. No hold is asked: a builder's own hiding works while a hold names them,
//       because nothing is destroyed.
//   workspace-restore  { entry }        the builder brings a hidden or expired entry back,
//       while an admin has not hidden its bytes.
//   workspace-pin      { entry, on, why }   kept past its keeping time (a reason is needed
//       to set it), or no longer.
//   workspace-use      { entry }        the builder, or the actor for its own memory: used now
//   workspace-expire   { entries }      carries out what the time worked out: every entry
//       named must have expired at this moment (else the whole request is refused). By the
//       builder for their own entries, or by an admin or the owner for anyone's. Never a
//       timer. A row of the admin log when it reaches the entries of other people.
//   workspace-handover { person, to, why }   a recorded HR step: a key with the
//       right hr, or the owner, opens the workspace of a builder who left to one builder for
//       the grace period of the rule book. Always a row of the admin log and an alert to the
//       owner and the auditor.
// Asks:
//   workspace.list     { person, all }  my entries (all: also hidden and expired ones); with
//                      person: what of that builder's workspace I may read (a named share, a
//                      hand-over). The key of an AI actor sees its own memory entries only.
//   workspace.show     { entry }        one entry with its text, its label and its sources
//   workspace.expired  {}               what waits to be carried out: my expired entries;
//                      for an admin or the owner those of everyone, and the texts of hidden
//                      entries whose bytes are still in the store
//
// THE READ RULES. An entry is read as the point { kind: 'item', id, part: 'workspace',
// owner } (truth/workspace.mjs entryPoint). The rules of door/rights.mjs hold it: "private"
// (30) denies it to everyone but its builder, at every height: a manager, an admin, the owner.
// Two rules of this file stand around the rule "named-share" (15):
//   9   workspace       a text of an entry asked for as a plain content: denied (it is read
//                       through the workspace only). An entry that is hidden or expired:
//                       denied. The key of a machine: denied. The key of an AI actor: only
//                       the memory entries of that very actor of the builder behind it (the
//                       grant and the builder are judged next, rules 11 and 12). THE SOURCES:
//                       every source of the entry is judged again for the
//                       asker through couldRead; one source the asker may not read, or one
//                       that was hidden, and the entry is denied, also to its own builder
//                       and also under a share. A source of another store cannot be judged
//                       here: such an entry is read by its own builder only.
//   16  workspace-own   after the named share had its say: the builder reads their own
//                       entry; the receiver of a live hand-over reads it (not when it is
//                       marked restricted); everyone else is denied.
// A NAMED SHARE of an entry is a share of the kind "item" with the id of the entry
// (orchard share give PERSON r_…): the rule "named-share" opens the point by its id, and
// rule 16 lets the builder count as reaching their own entry when the share is given.
//
// A READ OF ANOTHER PERSON'S WORKSPACE is on the short list of the admin log:
// whenever an ask hands out an entry, or a list of entries, of a builder who is not the
// asker (under a share or a hand-over), the row "workspace-read" is written with an alert to
// the owner and the auditor, before the answer leaves.
//
// The notices (source "workspace"): "draft-expires-in-7" and "memory-expires-in-7"
// (to-know, for the builder, from 7 days before the entry expires; none for a pinned entry,
// and none for an entry the builder may not read now).

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { actorOf, actorsFor } from '../truth/actors.mjs';
import { boardPoint } from '../truth/board.mjs';
import { grayOf } from '../truth/gray.mjs';
import { holdOn } from '../truth/holds.mjs';
import { SOURCE_CLASSES } from '../truth/labels.mjs';
import { DAY_MS, idOut, isWord } from '../truth/ledger.mjs';
import { noticeId, registerNoticeSource } from '../truth/notices.mjs';
import { actorStanding } from '../truth/offers.mjs';
import { HR_RIGHT, builderOf, isPerson } from '../truth/people.mjs';
import { writerOf } from '../truth/record-writer.mjs';
import { restrictedOf } from '../truth/restricted.mjs';
import { grantToActWith } from '../truth/sessions.mjs';
import { graceDays } from '../truth/shares.mjs';
import {
  ENTRY_KINDS,
  MAX_ENTRY_BYTES,
  MAX_ENTRY_SOURCES,
  MAX_EXPIRE,
  WORKSPACE_LOG,
  allEntries,
  classOfSources,
  entriesOf,
  entryOf,
  entryOfContent,
  entryPoint,
  handoverFor,
  handoversOf,
  hasWorkspace,
  keepDays,
  sourcesOf,
  unpackEntry,
} from '../truth/workspace.mjs';
import { defineAct } from './acts.mjs';
import { logAct } from './admin-log.mjs';
import { defineAsk } from './asks.mjs';
import { addRule, couldRead } from './reading.mjs';

const MIN_REASON = 3;
const MAX_DEPTH = 8;
const TO_TOP = Object.freeze(['owner', 'auditor']);

const isOwnerKey = (ctx) => ctx.who.id === ctx.register.owner;
const isAdmin = (ctx) => ctx.who.kind === 'person' && ctx.who.roles.includes('admin');
const onTop = (ctx) => isOwnerKey(ctx) || isAdmin(ctx);
const none = (v) => v === null || v === undefined;

// ── The read rules ───────────────────────────────────────────────────────────

// Why this person may not read the entry because of what it was made from; null when every
// source is readable to them now.
let depth = 0;
function sourcesFault(store, person, v, now) {
  if (!v.sources.length) return null;
  if (depth >= MAX_DEPTH) return 'its sources name each other too deep to be judged';
  depth += 1;
  try {
    const own = new Set(v.versions.map((x) => x.content));
    for (const s of v.sources) {
      if (s.store !== store.id) {
        if (person !== v.owner) return 'it was made from material of another store, which this store cannot judge for you';
        continue;
      }
      if (own.has(s.content)) continue;
      if (grayOf(store, s.content)) return 'a source it was made from was hidden';
      const innerId = entryOfContent(store, s.content);
      const inner = innerId ? entryOf(store, innerId, now) : null;
      const point = inner ? entryPoint(inner) : s.path ? { kind: 'content', id: s.content, folder: s.path } : { kind: 'content', id: s.content };
      if (!couldRead(store, person, point, now)) return `it was made from ${s.cls} material this builder may not read`;
    }
    return null;
  } finally {
    depth -= 1;
  }
}

addRule(
  'workspace',
  (ctx, point) => {
    if (!hasWorkspace(ctx.store)) return null;
    if (point.kind === 'content') {
      if (typeof point.id === 'string' && entryOfContent(ctx.store, point.id)) return { deny: 'this is the text of a draft or a memory entry: it is read through the workspace of its builder' };
      return null;
    }
    if (point.kind !== 'item' || typeof point.id !== 'string') return null;
    const v = entryOf(ctx.store, point.id, ctx.now);
    if (!v) return null;
    if (v.state !== 'live') return { deny: v.hidden && v.hidden.how === 'deleted' ? 'this entry was deleted by its builder: it is hidden' : 'the keeping time of this entry ended: it is hidden' };
    if (ctx.who.kind === 'machine') return { deny: 'a workspace is read by its builder, never by the key of a machine' };
    if (ctx.who.kind === 'actor') {
      const a = actorOf(ctx.store, ctx.who.id);
      if (!a || a.person !== v.owner || v.kind !== 'memory' || v.actor !== a.name) return { deny: 'an AI actor reads only its own memory entries, of the builder behind it' };
      return null; // the grant (11) and the builder (12) are judged next
    }
    const fault = sourcesFault(ctx.store, ctx.person, v, ctx.now);
    return fault ? { deny: fault } : null;
  },
  9,
);

addRule(
  'workspace-own',
  (ctx, point) => {
    if (point.kind === 'workspace-upkeep') {
      if (typeof point.owner === 'string') return null; // a builder's own list: the rules "private" and "own"
      return onTop(ctx) ? { via: 'role' } : { deny: 'what waits in every workspace is listed for an admin and the owner' };
    }
    if (point.kind !== 'item' || typeof point.id !== 'string' || !hasWorkspace(ctx.store)) return null;
    const v = entryOf(ctx.store, point.id, ctx.now);
    if (!v) return null;
    if (ctx.who.kind !== 'person') return { deny: 'an entry of a workspace is read with a person\'s own key, or by the AI actor it belongs to' };
    if (v.owner === ctx.person) return { via: 'own' };
    if (handoverFor(ctx.store, v.owner, ctx.person, ctx.now)) {
      if (restrictedOf(ctx.store, point)) return { deny: 'this is restricted: it is read only by those it was shared with by name' };
      return { via: 'handover' };
    }
    return { deny: 'this belongs to another builder: a draft or a memory entry is opened only by a named share of that builder' };
  },
  16,
);

// ── Helpers of the acts ──────────────────────────────────────────────────────

function reasonOf(ctx, bytes, what, need) {
  if (none(bytes)) {
    if (need) fail('NEEDS_REASON', `${what} is needed`);
    return null;
  }
  if (!(bytes instanceof Uint8Array)) fail('USAGE', `${what} is named by the id of its text`);
  const id = ctx.contentId(bytes, what);
  if (need && [...(ctx.textOf(id) || '').trim()].length < MIN_REASON) fail('NEEDS_REASON', `${what} is needed, in at least ${MIN_REASON} characters`);
  return id;
}

// Who writes into which workspace: { person, actor } (actor: the name of the AI actor whose
// key signed, or null for a builder's own key).
function writerIn(ctx) {
  if (ctx.who.kind === 'actor') {
    const s = actorStanding(ctx.store, ctx.who.id, ctx.now);
    if (!s.ok || !s.actor) fail('NOT_ALLOWED', s.why || 'this key is not in the actor register');
    // The live grant, and not one that a session used up (truth/sessions.mjs).
    const g = grantToActWith(ctx.store, ctx.who.id, ctx.now);
    if (!g.grant) fail('NOT_ALLOWED', `it writes nothing into the workspace: ${g.why}`);
    return { person: ctx.who.person, actor: s.actor.name };
  }
  if (ctx.who.kind !== 'person') fail('NOT_ALLOWED', 'a workspace belongs to a builder; the key of a machine keeps nothing in one');
  if (!ctx.builder || ctx.builder.off) fail('NOT_ALLOWED', ctx.builder ? 'this builder is switched off' : `a workspace belongs to a builder; the key "${ctx.who.name}" is tied to no builder (orchard builder add)`);
  return { person: ctx.who.person, actor: null };
}

// The entry a payload names, when it is in the signer's own workspace. An entry of another
// builder is answered like one that does not exist.
function ownEntry(ctx, bytes, person) {
  const id = idOut(bytes, 'record', 'the entry');
  const v = entryOf(ctx.store, id, ctx.now);
  if (!v || v.owner !== person) fail('UNKNOWN', `there is no entry ${id} in your workspace (orchard workspace list)`);
  return v;
}

// An actor touches only the memory entries of that very actor.
function actorMay(w, v) {
  if (w.actor && (v.kind !== 'memory' || v.actor !== w.actor)) fail('NOT_ALLOWED', 'an AI actor changes only its own memory entries; the builder changes every entry of their workspace');
}

function needLive(v) {
  if (v.state === 'hidden') fail('STALE', `this entry is hidden (${v.hidden.how}); its builder brings it back first (orchard workspace restore)`);
  if (v.state === 'expired') fail('STALE', 'the keeping time of this entry ended; its builder brings it back first (orchard workspace restore)');
}

// The text of an entry: a content of the store that carries the first line of an entry of
// this builder and this kind (truth/workspace.mjs packEntry), and is the text of no entry yet.
function textIn(ctx, bytes, person, kind) {
  if (!(bytes instanceof Uint8Array)) fail('USAGE', 'the text of an entry is named by the id of its content');
  const id = ctx.contentId(bytes, 'the text of the entry');
  const size = ctx.store.content.sizeOf(id);
  if (size === null || size > MAX_ENTRY_BYTES) fail('TOO_BIG', `the text of an entry is at most ${MAX_ENTRY_BYTES} bytes`);
  const raw = ctx.store.content.get(id);
  const u = raw ? unpackEntry(raw) : null;
  if (!u) fail('USAGE', 'the text of an entry is stored with the first line of a workspace entry (orchard workspace save does that)');
  if (u.person !== person || u.kind !== kind) fail('NOT_ALLOWED', 'this text was stored for another builder or another kind of entry');
  if (!u.text.length) fail('USAGE', 'an entry holds some text');
  if (entryOfContent(ctx.store, id)) fail('EXISTS', 'this very text is an entry already; store it again (orchard workspace save)');
  return id;
}

// The sources the caller says the entry was made from, checked as far as this store can:
// their form; one class for one store; a source of this store carries this store's class;
// a path that is given is true (that content stands at that path in that change).
function sourcesIn(ctx, list) {
  if (none(list)) return [];
  if (!Array.isArray(list)) fail('USAGE', 'the sources of an entry are a list');
  if (list.length > MAX_ENTRY_SOURCES) fail('TOO_BIG', `an entry names at most ${MAX_ENTRY_SOURCES} sources`);
  const out = sourcesOf(list);
  if (!out) fail('USAGE', `a source is [class, store id, content id, path, change id]: the class is one of ${SOURCE_CLASSES.join(', ')}, the path and the change go together or are both left out, and one store has one class`);
  const { store } = ctx;
  const mine = store.genesis.cls;
  const want = SOURCE_CLASSES.includes(mine) ? mine : SOURCE_CLASSES[0];
  for (const s of out) {
    if (s.store !== store.id) continue;
    if (s.cls !== want) fail('NOT_ALLOWED', `a source of this store carries the class of this store ("${want}"): the class of a label is never chosen`);
    if (!s.path) continue;
    const at = store.change(s.change) ? store.trees.get(store.rootOf(s.change), s.path) : null;
    if (!at || at.hash !== s.content) fail('UNKNOWN', `the source "${s.path}" does not hold that content in the change ${s.change}`);
  }
  return out;
}

// ── workspace-save, workspace-edit ───────────────────────────────────────────

defineAct('workspace-save', {
  log: WORKSPACE_LOG,
  fields: ['kind', 'content', 'name', 'actor', 'sources'],
  by: 'any',
  run(ctx) {
    const p = ctx.payload;
    const w = writerIn(ctx);
    if (!ENTRY_KINDS.includes(p.kind)) fail('USAGE', `an entry of a workspace is one of: ${ENTRY_KINDS.join(', ')}`);
    let actor = null;
    if (w.actor) {
      // What an AI actor keeps is its memory (a builder keeps drafts, an actor keeps memory): a draft is
      // written by a builder with their own key.
      if (p.kind !== 'memory') fail('NOT_ALLOWED', `the key of an AI actor keeps memory entries only; a ${p.kind} is written by the builder, with their own key`);
      if (!none(p.actor) && p.actor !== w.actor) fail('NOT_ALLOWED', `this key is the AI actor "${w.actor}"; it writes under that name only`);
      if (p.actor !== w.actor) fail('USAGE', `an entry written by an AI actor names the actor ("${w.actor}")`);
      actor = w.actor;
    } else if (p.kind === 'memory') {
      if (typeof p.actor !== 'string' || !actorsFor(ctx.store, w.person).some((a) => a.name === p.actor)) fail('UNKNOWN', 'a memory entry names one of your own AI actors, such as researcher (orchard actor list)');
      actor = p.actor;
    } else if (!none(p.actor)) fail('USAGE', 'a draft you write yourself names no AI actor');
    if (!none(p.name) && !isWord(p.name)) fail('USAGE', 'the name of an entry is a short word: small letters, digits, dot, dash or underscore');
    const content = textIn(ctx, p.content, w.person, p.kind);
    const sources = sourcesIn(ctx, p.sources);
    return { result: { entry: ctx.id, kind: p.kind, owner: w.person, actor, name: none(p.name) ? null : p.name, label: classOfSources(sources), sources: sources.length, content, expires: ctx.now + keepDays(ctx.store) * DAY_MS } };
  },
});

defineAct('workspace-edit', {
  log: WORKSPACE_LOG,
  fields: ['entry', 'content', 'sources'],
  by: 'any',
  run(ctx) {
    const w = writerIn(ctx);
    const v = ownEntry(ctx, ctx.payload.entry, w.person);
    actorMay(w, v);
    needLive(v);
    const content = textIn(ctx, ctx.payload.content, w.person, v.kind);
    const added = sourcesIn(ctx, ctx.payload.sources);
    const classes = new Map(v.sources.map((s) => [s.store, s.cls]));
    for (const s of added) if (classes.has(s.store) && classes.get(s.store) !== s.cls) fail('USAGE', 'a source gives a store another class than the entry has for it');
    return { result: { entry: v.id, kind: v.kind, owner: w.person, version: v.versions.length + 1, label: classOfSources([...v.sources, ...added]), content, expires: v.pinned ? null : ctx.now + keepDays(ctx.store) * DAY_MS } };
  },
});

// ── workspace-delete, workspace-restore, workspace-pin, workspace-use ────────

defineAct('workspace-delete', {
  log: WORKSPACE_LOG,
  fields: ['entry', 'why'],
  by: 'builder',
  run(ctx) {
    const v = ownEntry(ctx, ctx.payload.entry, ctx.who.person);
    if (v.state === 'hidden') fail('STALE', `this entry is hidden already (${v.hidden.how})`);
    const why = reasonOf(ctx, ctx.payload.why, 'the reason', false);
    // No hold is asked here: this is a hide. The text stays in the store until
    // an admin hides its bytes, and only two admins purge them, which a hold stops.
    return { result: { entry: v.id, kind: v.kind, state: 'hidden', how: 'deleted', why } };
  },
});

defineAct('workspace-restore', {
  log: WORKSPACE_LOG,
  fields: ['entry'],
  by: 'builder',
  run(ctx) {
    const v = ownEntry(ctx, ctx.payload.entry, ctx.who.person);
    if (v.state === 'live') fail('USAGE', 'this entry is not hidden');
    if (grayOf(ctx.store, v.content) || ctx.store.content.state(v.content) !== 'present') fail('HIDDEN_CONTENT', 'an admin has hidden the bytes of this entry; it cannot be brought back');
    return { result: { entry: v.id, kind: v.kind, state: 'live', expires: v.pinned ? null : ctx.now + keepDays(ctx.store) * DAY_MS } };
  },
});

defineAct('workspace-pin', {
  log: WORKSPACE_LOG,
  fields: ['entry', 'on', 'why'],
  by: 'builder',
  run(ctx) {
    const p = ctx.payload;
    const v = ownEntry(ctx, p.entry, ctx.who.person);
    needLive(v);
    if (typeof p.on !== 'boolean') fail('USAGE', 'a pin is set (true) or taken off (false)');
    if (p.on === Boolean(v.pinned)) fail('USAGE', p.on ? 'this entry is pinned already' : 'this entry is not pinned');
    const why = reasonOf(ctx, p.why, 'the reason of the pin', p.on);
    return { result: { entry: v.id, kind: v.kind, pinned: p.on, why, expires: p.on ? null : ctx.now + keepDays(ctx.store) * DAY_MS } };
  },
});

defineAct('workspace-use', {
  log: WORKSPACE_LOG,
  fields: ['entry'],
  by: 'any',
  run(ctx) {
    const w = writerIn(ctx);
    const v = ownEntry(ctx, ctx.payload.entry, w.person);
    actorMay(w, v);
    needLive(v);
    return { result: { entry: v.id, kind: v.kind, expires: v.pinned ? null : ctx.now + keepDays(ctx.store) * DAY_MS } };
  },
});

// ── workspace-expire ─────────────────────────────────────────────────────────

defineAct('workspace-expire', {
  log: WORKSPACE_LOG,
  fields: ['entries'],
  by: 'person',
  run(ctx) {
    const list = ctx.payload.entries;
    if (!Array.isArray(list) || !list.length) fail('USAGE', 'the entries to move to hidden are a list of at least one');
    if (list.length > MAX_EXPIRE) fail('TOO_BIG', `one request moves at most ${MAX_EXPIRE} entries to hidden; send several`);
    const top = onTop(ctx);
    if (!top && (!ctx.builder || ctx.builder.off)) fail('NOT_ALLOWED', 'expired entries are moved to hidden by their builder, an admin or the owner');
    const seen = new Set();
    let others = 0;
    for (const raw of list) {
      const id = idOut(raw, 'record', 'an entry');
      if (seen.has(id)) fail('USAGE', 'an entry is named twice');
      seen.add(id);
      const v = entryOf(ctx.store, id, ctx.now);
      const mine = Boolean(v) && v.owner === ctx.who.person;
      if (!v || (!mine && !top)) fail('UNKNOWN', `there is no entry ${id} in your workspace`);
      if (v.state !== 'expired') fail('STALE', v.state === 'hidden' ? `the entry ${id} is hidden already` : `the keeping time of the entry ${id} has not ended (or it is pinned): nothing is hidden before its time`);
      if (!mine) others += 1;
    }
    const out = { result: { entries: [...seen], hidden: seen.size, others } };
    if (others) {
      out.logged = true;
      out.about = { count: seen.size, others };
    }
    return out;
  },
});

// ── workspace-handover ───────────────────────────────────────────────────────

defineAct('workspace-handover', {
  log: WORKSPACE_LOG,
  fields: ['person', 'to', 'why'],
  by: 'person',
  admin: 'workspace-handover',
  run(ctx) {
    const p = ctx.payload;
    if (!isOwnerKey(ctx) && !ctx.who.rights.includes(HR_RIGHT)) fail('NOT_ALLOWED', `the hand-over of a workspace is a recorded HR step: it is signed by a key with the right ${HR_RIGHT}, or by the owner`);
    if (!isPerson(p.person) || !isPerson(p.to)) fail('USAGE', 'the builder who left and the receiver are person words, such as p-7f3a9c21e0');
    if (p.person === p.to) fail('USAGE', 'a workspace is handed over to another builder');
    if (p.to === ctx.who.person) fail('NOT_ALLOWED', 'nobody hands a workspace over to themselves; another holder of the right hr, or the owner, signs it');
    const left = builderOf(ctx.store, p.person);
    if (!left) fail('UNKNOWN', `there is no builder "${p.person}"`);
    if (!left.off) fail('NOT_ALLOWED', 'a workspace is handed over only after its builder left (was switched off); a builder who is here shares by name what they want to share');
    const to = builderOf(ctx.store, p.to);
    const key = ctx.register.list().some((k) => !k.revoked && k.kind === 'person' && k.person === p.to);
    if (!to || to.off || !key) fail('NOT_ALLOWED', `"${p.to}" is not a builder who is switched on`);
    if (handoverFor(ctx.store, p.person, p.to, ctx.now)) fail('EXISTS', 'this workspace is handed over to that builder already');
    const why = reasonOf(ctx, p.why, 'the reason of the hand-over', true);
    const entries = entriesOf(ctx.store, p.person, ctx.now).filter((v) => v.state === 'live').length;
    const until = ctx.now + graceDays(ctx.store) * DAY_MS;
    return {
      result: { handover: ctx.id, person: p.person, to: p.to, until, entries, why },
      about: { person: p.person, to: p.to, handover: ctx.id, entries },
      alerts: [{ kind: 'workspace-handover', to: [...TO_TOP] }],
    };
  },
});

// ── Notices ────────────────────────────────────────────────────────────

registerNoticeSource('workspace', (store, person, now) => {
  if (!hasWorkspace(store)) return [];
  const out = [];
  for (const v of entriesOf(store, person, now)) {
    if (v.state !== 'live' || v.expires === null || now < v.warnFrom) continue;
    if (!couldRead(store, person, entryPoint(v), now)) continue;
    const what = v.kind === 'memory' ? 'memory-expires-in-7' : 'draft-expires-in-7';
    out.push({ id: noticeId(what, `${v.id}:${v.expires}`), kind: 'to-know', what, name: v.id, date: v.warnFrom, ask: [], point: boardPoint(person, v.id) });
  }
  return out;
});

// ── Asks ─────────────────────────────────────────────────────────────────────

// The row of the admin log for a read of another person's workspace, with its
// alert. It is written before the answer leaves; when it cannot be written, nothing is read.
function noteRead(ctx, owner, about) {
  const w = writerOf(ctx.store);
  w.transaction(() => logAct(ctx.store, 'workspace-read', ctx.now, [ctx.who.id], { owner, reader: ctx.person, ...about }, [{ kind: 'workspace-read', to: [...TO_TOP] }]));
}

const entryOut = (v) => ({
  id: v.id,
  kind: v.kind,
  owner: v.owner,
  actor: v.actor,
  name: v.name,
  label: v.label,
  sources: v.sources.length,
  versions: v.versions.length,
  at: v.at,
  used: v.used,
  pinned: Boolean(v.pinned),
  expires: v.expires,
  state: v.state,
  how: v.hidden ? v.hidden.how : null,
});

function askerOf(ctx) {
  if (ctx.who.kind === 'machine' || typeof ctx.person !== 'string' || !ctx.person) fail('NOT_ALLOWED', 'a workspace is read by a builder, or by an AI actor of that builder');
  return ctx.who.kind === 'actor' ? actorOf(ctx.store, ctx.who.id) : null;
}

defineAsk('workspace.list', {
  run(ctx, args) {
    const actor = askerOf(ctx);
    if (ctx.who.kind === 'actor' && !actor) fail('NOT_ALLOWED', 'this key is not in the actor register');
    const person = none(args.person) ? ctx.person : args.person;
    if (!isPerson(person)) fail('USAGE', 'the person is a person word, such as p-7f3a9c21e0');
    const all = args.all === true;
    const mine = person === ctx.person;
    if (actor && !mine) fail('NOT_ALLOWED', 'an AI actor reads only its own memory entries');
    let list = entriesOf(ctx.store, person, ctx.now);
    if (actor) list = list.filter((v) => v.kind === 'memory' && v.actor === actor.name);
    const live = list.filter((v) => v.state === 'live');
    const kept = new Set(ctx.filter(live.map(entryPoint)).map((pt) => pt.id));
    // My own hidden and expired entries: only that they are there, never their text.
    if (mine && all) for (const pt of ctx.filter(list.filter((v) => v.state !== 'live').map((v) => ({ kind: 'workspace', id: v.id, owner: v.owner })))) kept.add(pt.id);
    const shown = list.filter((v) => kept.has(v.id));
    if (!mine && shown.length) noteRead(ctx, person, { entries: shown.length });
    return { person, all: mine && all, keepDays: keepDays(ctx.store), entries: shown.map(entryOut) };
  },
});

defineAsk('workspace.show', {
  run(ctx, args) {
    askerOf(ctx);
    if (!isId(args.entry, 'record')) fail('BAD_ID', 'an entry is named by its id (r_…), as "orchard workspace list" shows it');
    const v = entryOf(ctx.store, args.entry, ctx.now);
    if (!v) fail('UNKNOWN', 'there is no such entry in a workspace you can read');
    if (v.state !== 'live' && v.owner === ctx.person) fail('STALE', `this entry is hidden (${v.hidden.how}); bring it back to read it (orchard workspace restore)`);
    const how = ctx.read(entryPoint(v));
    if (v.owner !== ctx.person) noteRead(ctx, v.owner, { entry: v.id, via: how.via });
    const raw = ctx.store.content.get(v.content);
    const u = raw ? unpackEntry(raw) : null;
    if (!u) fail('NOT_LOCAL', 'the text of this entry is not in the store');
    return {
      ...entryOut(v),
      via: how.via,
      share: how.share,
      pin: v.pinned ? { at: v.pinned.at, by: v.pinned.by, why: v.pinned.why } : null,
      made: v.sources.map((s) => ({ cls: s.cls, store: s.store, content: s.content, path: s.path })),
      text: Buffer.from(u.text),
    };
  },
});

defineAsk('workspace.expired', {
  by: 'person',
  run(ctx) {
    const top = onTop(ctx);
    ctx.read(top ? { kind: 'workspace-upkeep', id: ctx.store.id } : { kind: 'workspace-upkeep', id: ctx.person, owner: ctx.person });
    const list = top ? allEntries(ctx.store, ctx.now) : entriesOf(ctx.store, ctx.person, ctx.now);
    const due = list.filter((v) => v.state === 'expired').map((v) => ({ id: v.id, kind: v.kind, owner: v.owner, since: v.expires }));
    // For an admin: the hidden entries whose bytes are still in the store. Hiding the bytes
    // is the admin's own act (door/gray.mjs); the purge after it needs two admins, and waits
    // while a hold names the builder.
    const waiting = [];
    if (top) {
      for (const v of list) {
        if (v.state === 'live') continue;
        const contents = v.versions.map((x) => x.content).filter((id) => !grayOf(ctx.store, id) && ctx.store.content.state(id) === 'present');
        if (contents.length) waiting.push({ id: v.id, kind: v.kind, owner: v.owner, how: v.hidden.how, recorded: v.state === 'hidden', contents, held: Boolean(holdOn(ctx.store, { person: v.owner }, ctx.now)) });
      }
    }
    const handovers = top ? handoversOf(ctx.store, ctx.now).filter((h) => h.live).map((h) => ({ id: h.id, person: h.person, to: h.to, until: h.until })) : [];
    return { all: top, keepDays: keepDays(ctx.store), due, waiting, handovers };
  },
});
