// Who may read and write: the access rules and every read checked and logged.
//
// Acts:
//   access-set        { whom, name, folder, mode, why }   the owner, or two different admins
//                     in one request (as for a default right). An alert to the owner and
//                     the auditor; a row of the admin log ("access-set").
//   restricted-add    { kind, id, why }   a builder (for what they can read) or an admin marks
//                     an item, a folder or a file "restricted"
//   restricted-remove { mark, why }       the one who set the mark, or the owner, takes it off
// Asks:
//   access.show     the rights that stand (all of them for the owner, an admin, the auditor;
//                   the rights that count for them for a builder)
//   access.check    could this person read or write this path, and why (howRead)
//   access.history  every change of a right, with its signers and its reason
//   access.log      the rows of the access log: every row for the auditor and the owner; a
//                   builder their own rows
//   restricted.list the restricted marks (your own; all of them for the owner, an admin, the
//                   auditor)
//
// THE RULES OF READING. They are added to the one read check (door/reading.mjs); there is no
// second check. A point: { kind, id, folder?, owner?, team?, restricted?, label? }. The rules
// are asked in the order of their number; the first that opens or denies decides; with no
// yes the read is refused.
//
//   10  (the core)   a switched-off builder reads nothing
//   12  actor        the key of an AI actor reads only what its builder could read: the
//                    builder is judged (howRead for their person).
//   15  named-share  a share by name opens a point, also a restricted one
//   20  restricted   a restricted point (point.restricted, or a mark of the log "restricted":
//                    truth/restricted.mjs) is denied to everyone it was not shared with by
//                    name, at every height, also the owner and the top of the tree. Only the
//                    builder whose own thing it is (point.owner, not a board) still reads it.
//                    Whoever set the mark reads nothing by it, and shares the thing only
//                    while their own reach would cover it without the mark (ownReach below).
//                    (shelf-own of door/lines.mjs also stands at 20.)
//   30  private      owner set and not the asker: denied (drafts, personal notes, another
//                    builder's board, notices and card), unless a recorded HR step opens
//                    it: for the kinds hr and card, the right hr, the owner, or a builder
//                    above them in an unbroken reporting line
//   40  own          owner set and equal to the asker (a person's own key): own. A card or a
//                    notice of the To-do board (kind board) carries the fields of the point
//                    of its thing: when its folder or its team is no longer readable to the
//                    builder (their reading was narrowed), the card and the notice are gone.
//   50  role         the logs: the admin side (admin, anchors, outbound, cleanup, gray,
//                    access) only to the owner, an admin or the auditor; these three read
//                    every log and reach the store as a whole (its records), by their role.
//                    No content by role: once rights are set, the auditor is refused every
//                    content, and the owner and the admins read content only through a right
//                    they hold like anyone else.
//   60  right        the rights of this package: store (reached when the builder holds any
//                    right in it), log (the same), folder and file (a right covers the
//                    path), content with a folder (a right covers it), content with NO folder
//                    (a clone fetching by id: needs a right on the whole store)
//   65  directory    the points of the asks that check their own permission first: builder,
//                    team, tree (every builder, the owner, an admin, the auditor), hr (the
//                    right hr, the owner, the manager line), handover (the owner, an admin,
//                    the auditor; the new key its own), right, restricted, access (the owner,
//                    an admin, the auditor; a right also to whom it counts for)
//   70  team         a point with team: read by the members of that team
//   80  item         a point of an item
//   fallback         WHILE THE LOG "rights" IS EMPTY the store works as by default: every
//                    live registered key reads the points of the kinds store, folder, file,
//                    content and log (the reader logs), and the fallback opens nothing else.
//                    AS SOON AS ONE RIGHT WAS SET, only the rules above decide.
//
// A node of the knowledge graph is read through the same check, as the point
//   { kind: 'node', id, folder: the path of the file it was made from, team, label }
// It is judged by the same rules: restricted by its file (20), the right that covers its
// file (60), its team (70), its label (the rule of the labels).
//
// THE RULE OF WRITING (checkWrite): once a right was set, a key writes a path only when a
// write right for the person, one of their teams or all covers it; '' (the store as a
// whole: sending a content) needs a write right somewhere in the store. Until then, as by
// default (only the path policy of the rule book, door/checks.mjs).

import { fail } from '../base/errors.mjs';
import { isId } from '../base/hash.mjs';
import { accessRows } from '../truth/access-rows.mjs';
import { approvalOf, openApprovals } from '../truth/approvals.mjs';
import { boardPoint, decidersOf } from '../truth/board.mjs';
import { grayOf } from '../truth/gray.mjs';
import { noticeId, registerNoticeSource } from '../truth/notices.mjs';
import { proposalOf } from '../truth/proposals.mjs';
import { handoverOf } from '../truth/handover.mjs';
import { idOut, wordIn } from '../truth/ledger.mjs';
import { privateOwner } from '../truth/lines.mjs';
import { listRefs, readRef } from '../truth/refs.mjs';
import { HR_RIGHT, builderOf, isAbove, isPerson, ownerPersonOf, peopleState, teamOf } from '../truth/people.mjs';
import { SPARE_KEY_RIGHT } from '../truth/registry.mjs';
import { MARK_KINDS, markOf, marksOf, restrictedOf } from '../truth/restricted.mjs';
import { sharedWith } from '../truth/shares.mjs';
import {
  MODES,
  WHOM,
  appliesTo,
  holderOf,
  mayReadPath,
  mayWritePath,
  pathIn,
  readsAnything,
  readsWholeStore,
  rightAt,
  rightsHistory,
  rightsOf,
  rightsSet,
} from '../truth/rights.mjs';
import { defineAct } from './acts.mjs';
import { defineAsk } from './asks.mjs';
import { pathDenied, policyAllows } from './checks.mjs';
import { guardedStore } from './local-view.mjs';
import { addRule, checkWrite, couldRead, howRead, setFallbackRule, setWriteRule } from './reading.mjs';

const MIN_REASON = 3;
const MAX_ROWS = 1000;
const TO_TOP = Object.freeze(['owner', 'auditor']);

// The logs of the admin side (truth/replica.mjs ADMIN_LOGS, and the access log).
export const ADMIN_SIDE_LOGS = Object.freeze(['admin', 'anchors', 'outbound', 'cleanup', 'gray', 'access']);
// What the default opens.
const STAGE1_KINDS = Object.freeze(['store', 'folder', 'file', 'content', 'log']);
// What the auditor never reads once rights are set.
const CONTENT_KINDS = Object.freeze(['content', 'file', 'folder', 'node']);

// ── Who is asking ────────────────────────────────────────────────────────────

// The owner: the owner key, or another key of a person with the owner's person word (not the
// spare owner key). Judged by the person, so that howRead for the owner says the same.
function isOwner(ctx) {
  if (ctx.who.id === ctx.register.owner) return true;
  return ctx.who.kind === 'person' && !ctx.who.rights.includes(SPARE_KEY_RIGHT) && ctx.person === ownerPersonOf(ctx.store);
}
const isAdmin = (ctx) => ctx.who.kind === 'person' && ctx.who.roles.includes('admin');
const isAuditor = (ctx) => ctx.who.kind === 'person' && ctx.who.roles.includes('auditor');
const holdsHr = (ctx) => ctx.who.kind !== 'actor' && ctx.who.rights.includes(HR_RIGHT);
const onTop = (ctx) => isOwner(ctx) || isAdmin(ctx) || isAuditor(ctx);

// Who the asker is for the rights: their builder record, or (no builder record) their person
// word alone, for whom only the rights named for that person count.
const holder = (ctx) => ctx.builder || { person: ctx.person, teams: [], all: false };

// The person an entry of the HR view is about (its point names the entry only).
const hrMaps = new WeakMap(); // the state of the log "people" -> Map(point id -> person)
function hrPersonOf(store, id) {
  const s = peopleState(store);
  let m = hrMaps.get(s);
  if (!m || m.n !== s.events.length + s.facts.length) {
    const map = new Map();
    for (const e of s.events) if (!map.has(e.id)) map.set(e.id, e.person);
    for (const f of s.facts) map.set(`fact:${f.id}`, f.person);
    m = { n: s.events.length + s.facts.length, map };
    hrMaps.set(s, m);
  }
  return m.map.get(id) || null;
}

// ── A builder's OWN reach ────────────────────────────────────────────────────
// What a builder reads without any named share: through a right, a team, or as their own
// thing. It is what a share is measured against (a share is never wider than its giver)
// and what lets a builder set a restricted mark. While `noShares` is above 0 the rule
// "named-share" (door/shares.mjs) opens nothing; while `noMarks` is above 0 the rule
// "restricted" below denies nothing.
//
// opts.unmarked: judge as if no restricted mark stood on the point. SETTING A MARK GIVES NO
// REACH (found by the cross-check: an admin with no right marked a folder and shared it; a
// receiver of a share marked the file and shared it on). So a restricted thing is shared by
// the builder who marked it only while they would reach it by their own reach were the mark
// not there; the mark itself counts for nothing.
let noShares = 0;
let noMarks = 0;
export const judgingOwnReach = () => noShares > 0;
export function ownReach(store, person, point, now, opts = {}) {
  const unmarked = opts.unmarked === true;
  noShares += 1;
  if (unmarked) noMarks += 1;
  try {
    return howRead(store, person, point, now);
  } finally {
    noShares -= 1;
    if (unmarked) noMarks -= 1;
  }
}

// ── What a path is in the lines ──────────────────────────────────────────────
// A path that a person names (to share it, to mark it, to ask about it) is a folder or a
// file by what it is in the lines of the store, never by a "/" at its end: "src/truth" and
// "src/truth/" are the same folder. (Before, a path without the "/" was taken for a file,
// and a share of a folder opened nothing.)
// line: the one line to look in, or null for every line the person may see (the private
// lines of other persons are left out, and never named).
// Returns { folder: [line names], file: [line names] }: where the path is a folder, where a file.
export function pathKinds(store, person, path, line = null) {
  let names;
  if (line !== null && line !== undefined) {
    if (typeof line !== 'string' || !line) fail('USAGE', 'the line is a name, such as main');
    const owner = privateOwner(line);
    const ref = owner === null || owner === person ? readRef(store, line) : null;
    if (!ref || !ref.target) fail('UNKNOWN', `there is no line named "${line}"`);
    names = [line];
  } else {
    names = listRefs(store)
      .filter((r) => r.target && (privateOwner(r.name) === null || privateOwner(r.name) === person))
      .map((r) => r.name);
  }
  const out = { folder: [], file: [] };
  for (const name of names) {
    const ref = readRef(store, name);
    const e = ref && ref.target ? store.trees.get(store.rootOf(ref.target), path) : null;
    if (e) (e.mode === 'dir' ? out.folder : out.file).push(name);
  }
  return out;
}

// The words for where a path was looked for.
const whereText = (line) => (line ? `in the line ${line}` : 'in any line of this store');
// "in the line work", "in the lines a, b and 3 more".
const linesText = (names) => {
  const shown = names.slice(0, 5).join(', ');
  const more = names.length > 5 ? ` and ${names.length - 5} more` : '';
  return `in the line${names.length > 1 ? 's' : ''} ${shown}${more}`;
};

// The point of a path as the person meant it: { kind: 'folder' | 'file', id, line }.
// want: 'folder' or 'file' when the person said so ("folder:", "file:", a "/" at the end),
// or 'path' when they did not. A path that is neither a file nor a folder is refused, and so
// is a path that is not what the person said, and a path that is a folder in one line and a
// file in another while the person did not say which.
// line (in the answer): the line where it was found ("main" first, when it is there);
// lines: every line where it is what it is.
// say: how the person writes a folder and a file in this command ({ folder, file }: words).
export function pathPoint(store, person, path, want, line = null, say = null) {
  const k = pathKinds(store, person, path, line);
  const where = whereText(line);
  if (!k.folder.length && !k.file.length) fail('UNKNOWN', `there is no file or folder ${path} ${where}`);
  const pick = (names) => (names.includes('main') ? 'main' : names[0]);
  const asFolder = say ? ` (${say.folder})` : '';
  const asFile = say ? ` (${say.file})` : '';
  if (want === 'folder' && !k.folder.length) fail('USAGE', `${path} is a file ${linesText(k.file)}, not a folder${asFile}`);
  if (want === 'file' && !k.file.length) fail('USAGE', `${path} is a folder ${linesText(k.folder)}, not a file${asFolder}`);
  if (want === 'path' && k.folder.length && k.file.length) {
    fail('USAGE', `${path} is a folder ${linesText(k.folder)} and a file ${linesText(k.file)}: say which one you mean${say ? ` (${say.folder}; ${say.file})` : ''}`);
  }
  const kind = want === 'folder' || want === 'file' ? want : k.folder.length ? 'folder' : 'file';
  const lines = kind === 'folder' ? k.folder : k.file;
  return { kind, id: path, line: pick(lines), lines };
}

// How many files lie under a folder of a line (1 for a file), counted up to `max`.
// Returns { files, more }: more is true when there were more than max.
export function filesUnder(store, line, path, max, keep = () => true) {
  const ref = readRef(store, line);
  if (!ref || !ref.target) return { files: 0, more: false };
  let files = 0;
  for (const f of store.trees.list(store.rootOf(ref.target), path)) {
    if (!keep(f.path)) continue;
    if (files >= max) return { files, more: true };
    files += 1;
  }
  return { files, more: false };
}

// ── The rules of reading ─────────────────────────────────────────────────────

// ── What a card or a notice is about ─────────────────────────────────────────
// The files a thing of the To-do board stands for, as points of the read check, found from
// the id of the thing alone (so no source of cards has to say it): a change (its files), a
// held change (the files it offers), an approval that names one of them as its subject.
// null: the thing names no files (a move in the tree, a hand-over, a share, an item: those
// go only to the persons who are part of them), and nothing more is judged.
const MAX_ABOUT = 5000;
export function aboutOf(store, id, now, depth = 0) {
  let entries = null;
  if (isId(id, 'change')) {
    const c = store.change(id);
    entries = c ? c.entries : null;
  } else if (isId(id, 'proposal')) {
    const p = proposalOf(store, id);
    entries = p && p.packet ? p.packet.entries : null;
  } else if (isId(id, 'record') && depth === 0) {
    const a = approvalOf(store, id, null, now);
    const subject = a && a.subject ? a.subject : null;
    if (!subject) return null;
    return (typeof subject.id === 'string' ? aboutOf(store, subject.id, now, 1) : null) || (typeof subject.version === 'string' ? aboutOf(store, subject.version, now, 1) : null);
  }
  if (!entries || !entries.length) return null;
  return entries.slice(0, MAX_ABOUT).map((e) => ({ kind: 'file', id: e.path }));
}

// AN APPROVAL THAT NOBODY WHO MAY DECIDE IT CAN READ ANY MORE is not lost. While another
// decider still reads its files, it waits on their board as before. When none of those who
// may decide reads any of its files now, it is reported to the board of the owner, as a
// notice that names the approval by its id and nothing of its files.
registerNoticeSource('approvals-no-reader', (store, person, now) => {
  if (person !== ownerPersonOf(store) || !guardedStore(store)) return [];
  const out = [];
  for (const a of openApprovals(store, now)) {
    const about = aboutOf(store, a.id, now);
    if (!about) continue;
    if (decidersOf(store, a).some((d) => about.some((pt) => couldRead(store, d, pt, now)))) continue;
    out.push({ id: noticeId('approval-no-reader', a.id), kind: 'to-know', what: 'approval-no-reader', name: a.id, date: a.asked, ask: a.by && a.by !== person ? [a.by] : [], point: boardPoint(person, a.id, { report: true }) });
  }
  return out;
});

addRule(
  'actor',
  (ctx, point) => {
    if (ctx.who.kind !== 'actor') return null;
    const out = howRead(ctx.store, ctx.person, point, ctx.now);
    if (out.via) return { via: out.via, share: out.share || null };
    return { deny: `the builder this AI actor works for may not read it (${out.deny})` };
  },
  12,
);

addRule(
  'restricted',
  (ctx, point) => {
    if (noMarks > 0) return null;
    const marked = point.restricted === true || Boolean(restrictedOf(ctx.store, point));
    if (!marked) return null;
    if (point.kind !== 'board' && typeof point.owner === 'string' && point.owner === ctx.person && ctx.who.kind === 'person') return null;
    return { deny: 'this is restricted: it is read only by those it was shared with by name' };
  },
  20,
);

addRule(
  'private',
  (ctx, point) => {
    if (typeof point.owner !== 'string' || !point.owner || point.owner === ctx.person) return null;
    if (point.kind === 'hr' || point.kind === 'card') {
      if (holdsHr(ctx)) return { via: 'hr' };
      if (isOwner(ctx)) return { via: 'role' };
      if (ctx.who.kind === 'person' && isAbove(ctx.store, ctx.person, point.owner)) return { via: 'line' };
    }
    return { deny: 'this belongs to another builder' };
  },
  30,
);

addRule(
  'own',
  (ctx, point) => {
    if (typeof point.owner !== 'string' || point.owner !== ctx.person || ctx.who.kind !== 'person') return null;
    if (point.kind === 'board') {
      // The card or notice is about a thing: what the builder may no longer read of it is gone.
      if (typeof point.folder === 'string' && rightsSet(ctx.store) && !mayReadPath(ctx.store, holder(ctx), point.folder)) return { deny: 'this is about a thing this builder may no longer read' };
      if (typeof point.team === 'string' && !(ctx.builder && ctx.builder.teams.includes(point.team))) return { deny: 'this is about a thing of a team this builder is no longer in' };
      // Every card and notice that is about files (a change, a held change, an approval of
      // one of them) is judged when the board is shown: once the builder may read none of
      // those files, it is gone. A report to the owner (point.report) says only that
      // something waits, and stays.
      if (point.report !== true && typeof point.id === 'string' && guardedStore(ctx.store)) {
        const about = aboutOf(ctx.store, point.id, ctx.now);
        if (about && !about.some((pt) => Boolean(howRead(ctx.store, ctx.person, pt, ctx.now).via))) return { deny: 'this is about a thing this builder may no longer read' };
      }
    }
    return { via: 'own' };
  },
  40,
);

addRule(
  'role',
  (ctx, point) => {
    const top = onTop(ctx);
    if (point.kind === 'log') {
      if (top) return { via: 'role' };
      if (ADMIN_SIDE_LOGS.includes(point.id)) return { deny: 'this log is read by the owner, the admins and the auditor' };
      return null;
    }
    if (point.kind === 'store' && top) return { via: 'role' };
    if (isAuditor(ctx) && CONTENT_KINDS.includes(point.kind) && rightsSet(ctx.store)) return { deny: 'the auditor reads the logs, never content' };
    return null;
  },
  50,
);

addRule(
  'right',
  (ctx, point) => {
    if (!rightsSet(ctx.store)) return null;
    const b = holder(ctx);
    const yes = { via: 'right' };
    switch (point.kind) {
      case 'store':
      case 'log':
        return readsAnything(ctx.store, b) ? yes : null;
      case 'folder':
      case 'file':
        return typeof point.id === 'string' && mayReadPath(ctx.store, b, point.id) ? yes : null;
      case 'content':
        if (typeof point.folder === 'string') return mayReadPath(ctx.store, b, point.folder) ? yes : null;
        return readsWholeStore(ctx.store, b) ? yes : null;
      case 'node':
        return typeof point.folder === 'string' && mayReadPath(ctx.store, b, point.folder) ? yes : null;
      default:
        return null;
    }
  },
  60,
);

addRule(
  'directory',
  (ctx, point) => {
    const top = onTop(ctx);
    switch (point.kind) {
      case 'builder':
      case 'team':
      case 'tree':
        if (top) return { via: 'role' };
        return ctx.builder ? { via: 'registered' } : null;
      case 'hr': {
        if (holdsHr(ctx)) return { via: 'hr' };
        if (isOwner(ctx)) return { via: 'role' };
        if (ctx.who.kind !== 'person') return null;
        const person = hrPersonOf(ctx.store, String(point.id));
        return person && isAbove(ctx.store, ctx.person, person) ? { via: 'line' } : null;
      }
      case 'handover': {
        if (top) return { via: 'role' };
        const v = typeof point.id === 'string' ? handoverOf(ctx.store, point.id, ctx.now) : null;
        return v && v.key === ctx.who.id ? { via: 'own' } : null;
      }
      case 'right': {
        if (top) return { via: 'role' };
        const r = rightsOf(ctx.store).find((x) => x.id === point.id);
        return r && appliesTo(r, holder(ctx)) ? { via: 'right' } : null;
      }
      case 'restricted':
      case 'access':
        return top ? { via: 'role' } : null;
      default:
        return null;
    }
  },
  65,
);

addRule(
  'team',
  (ctx, point) => {
    if (typeof point.team !== 'string' || !ctx.builder) return null;
    return ctx.builder.teams.includes(point.team) ? { via: 'team' } : null;
  },
  70,
);

// While no right was ever set: the default rights (every live registered key reads the
// store, its folders, files, contents and reader logs). After the first right: nothing.
setFallbackRule((ctx, point) => {
  if (rightsSet(ctx.store)) return null;
  if (!STAGE1_KINDS.includes(point.kind)) return null;
  if (point.kind === 'log' && ADMIN_SIDE_LOGS.includes(point.id)) return null;
  return { via: 'registered' };
});

setWriteRule((ctx, path) => {
  if (!rightsSet(ctx.store)) return null;
  if (mayWritePath(ctx.store, holder(ctx), path)) return null;
  return { deny: path ? 'no write right of this builder covers this path' : 'this builder holds no write right in this store' };
});

// ── Helpers of the acts and asks ─────────────────────────────────────────────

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

// The owner signed, or two different admins (two persons with an admin key) signed.
function strongSigners(ctx) {
  if (ctx.signers.includes(ctx.register.owner)) return true;
  const admins = new Set();
  for (const id of ctx.signers) {
    const k = ctx.register.get(id);
    if (k && !k.revoked && k.kind === 'person' && k.roles.includes('admin')) admins.add(k.person);
  }
  return admins.size >= 2;
}

const knownPerson = (ctx, person) => Boolean(builderOf(ctx.store, person)) || ctx.register.list().some((k) => !k.revoked && k.person === person);

const rightOut = (r) => ({ id: r.id, whom: r.whom, name: r.name, folder: r.folder, mode: r.mode, since: r.since, by: [...r.by] });

const markOut = (m) => ({
  id: m.id,
  kind: m.kind,
  item: m.item,
  path: m.path,
  at: m.at,
  by: m.by,
  why: m.why,
  removed: m.removed ? { id: m.removed.id, at: m.removed.at, by: m.removed.by, why: m.removed.why } : null,
});

const countIn = (v, dflt) => (Number.isSafeInteger(v) && v > 0 ? Math.min(v, MAX_ROWS) : dflt);

// ── access-set ───────────────────────────────────────────────────────────────

defineAct('access-set', {
  log: 'rights',
  fields: ['whom', 'name', 'folder', 'mode', 'why'],
  by: 'person',
  admin: 'access-set',
  run(ctx) {
    const p = ctx.payload;
    if (!strongSigners(ctx)) fail('NOT_ALLOWED', 'a right to read or write is set by the owner, or by two different admins in one request (--also)');
    if (!WHOM.includes(p.whom)) fail('USAGE', `a right is for one of: ${WHOM.join(', ')}`);
    if (!MODES.includes(p.mode)) fail('USAGE', `the mode of a right is one of: ${MODES.join(', ')}`);
    let name = null;
    if (p.whom === 'person') {
      name = personIn(p.name, 'the person');
      if (!knownPerson(ctx, name)) fail('UNKNOWN', `there is no person "${name}" in this store`);
    } else if (p.whom === 'team') {
      name = wordIn(p.name, 'the team');
      if (!teamOf(ctx.store, name)) fail('UNKNOWN', `there is no team "${name}"; make it first (orchard team add)`);
    } else if (p.name !== null && p.name !== undefined) fail('USAGE', 'a right for all builders names nobody');
    const folder = p.folder === null || p.folder === undefined || p.folder === '' ? null : pathIn(p.folder, 'the folder');
    const had = rightAt(ctx.store, p.whom, name, folder);
    const before = had ? had.mode : 'none';
    if (before === p.mode) fail('USAGE', p.mode === 'none' ? 'there is no such right to take away' : `this right is "${p.mode}" already`);
    const why = reasonOf(ctx, p.why, 'the reason');
    const first = !rightsSet(ctx.store);
    return {
      result: { whom: p.whom, name, folder, mode: p.mode, before, first, why },
      about: { whom: p.whom, name, mode: p.mode, before, whole: folder === null, first, right: ctx.id },
      alerts: [{ kind: 'access-set', to: [...TO_TOP] }],
    };
  },
});

// ── restricted-add, restricted-remove ────────────────────────────────────────

defineAct('restricted-add', {
  log: 'restricted',
  fields: ['kind', 'id', 'why'],
  by: 'person',
  admin: 'restricted-add',
  run(ctx) {
    const p = ctx.payload;
    if (!MARK_KINDS.includes(p.kind)) fail('USAGE', `a restricted mark is set on one of: ${MARK_KINDS.join(', ')}`);
    let item = null;
    let path = null;
    let point;
    if (p.kind === 'item') {
      item = idOut(p.id, 'record', 'the item');
      point = { kind: 'item', id: item };
    } else {
      path = pathIn(p.id, `the ${p.kind}`);
      point = { kind: p.kind, id: path };
    }
    // An admin or the owner marks without reading: the mark gives them nothing, they still
    // cannot read the thing and cannot share it. A builder marks only what they read by their
    // own reach (a right, a team, their own thing), never what they read through a share:
    // what was shared with them is not theirs to close or to hand on.
    const admin = isAdmin(ctx) || ctx.who.id === ctx.register.owner;
    if (!admin) {
      if (!ctx.builder || ctx.builder.off) fail('NOT_ALLOWED', 'a thing is marked restricted by a builder or an admin');
      if (!ownReach(ctx.store, ctx.who.person, point, ctx.now).via) {
        fail('NOT_ALLOWED', couldRead(ctx.store, ctx.who.person, point, ctx.now) ? 'you read this only through a share: a builder marks restricted only what they read through a right, a team or as their own' : 'a builder marks restricted only what they can read');
      }
    }
    // A mark on a folder or a file names what is there: "folder src" where src is a file,
    // "file src" where src is a folder, and a path that is neither are refused, so that a
    // mark never stands on nothing by a slip.
    if (path) pathPoint(ctx.store, ctx.who.person, path, p.kind, null, { folder: `mark it with: orchard restricted add folder ${path}`, file: `mark it with: orchard restricted add file ${path}` });
    const have = marksOf(ctx.store).find((m) => m.kind === p.kind && (item ? m.item === item : m.path.toLowerCase() === path.toLowerCase()));
    if (have) fail('EXISTS', `this is marked restricted already (${have.id})`);
    const why = reasonOf(ctx, p.why, 'the reason');
    return {
      result: { mark: ctx.id, kind: p.kind, item, path, why },
      about: { kind: p.kind, mark: ctx.id, item },
    };
  },
});

defineAct('restricted-remove', {
  log: 'restricted',
  fields: ['mark', 'why'],
  by: 'person',
  admin: 'restricted-remove',
  run(ctx) {
    const id = idOut(ctx.payload.mark, 'record', 'the mark');
    const m = markOf(ctx.store, id);
    if (!m) fail('UNKNOWN', `there is no restricted mark ${id}`);
    if (m.removed) fail('STALE', `the mark ${id} was taken off already`);
    if (m.by !== ctx.who.person && ctx.who.id !== ctx.register.owner) fail('NOT_ALLOWED', 'a restricted mark is taken off by the one who set it, or by the owner');
    const why = reasonOf(ctx, ctx.payload.why, 'the reason');
    return {
      result: { mark: id, kind: m.kind, item: m.item, path: m.path, why },
      about: { mark: id, kind: m.kind, by: m.by },
      alerts: [{ kind: 'restricted-remove', to: [...TO_TOP] }],
    };
  },
});

// ── Asks ─────────────────────────────────────────────────────────────────────

defineAsk('access.show', {
  by: 'person',
  run(ctx, args) {
    const top = onTop(ctx);
    const only = args.person === undefined || args.person === null ? null : personIn(args.person, 'the person');
    if (only && only !== ctx.person && !top) {
      ctx.refuse({ kind: 'access', id: only });
      fail('NOT_ALLOWED', 'you see the rights that count for you; the owner, an admin or the auditor sees those of anyone');
    }
    let list = rightsOf(ctx.store);
    const forWhom = only || (top ? null : ctx.person);
    if (forWhom) {
      const b = holderOf(ctx.store, forWhom);
      list = list.filter((r) => appliesTo(r, b));
    }
    const kept = new Set(ctx.filter(list.map((r) => ({ kind: 'right', id: r.id }))).map((pt) => pt.id));
    return { set: rightsSet(ctx.store), person: forWhom, rights: list.filter((r) => kept.has(r.id)).map(rightOut) };
  },
});

// May this person write this path, and if not, why: the rule book's default path policy
// and the write rule of this package, both as the door asks them.
function writeOf(ctx, person, path) {
  const key = ctx.register.list().find((k) => !k.revoked && k.kind === 'person' && k.person === person);
  if (!key) return { ok: false, why: 'this person has no live key in this store' };
  if (path && pathDenied(ctx.rules, path)) return { ok: false, why: 'the rule book denies this path to everybody' };
  if (path && !policyAllows(ctx.rules.policy, person, path, ctx.rules['paths.portable'])) return { ok: false, why: 'the path policy of the rule book does not let this person write it' };
  try {
    checkWrite(ctx.store, key, path, ctx.now);
  } catch (e) {
    if (e && e.code === 'NOT_ALLOWED') return { ok: false, why: e.message };
    throw e;
  }
  return { ok: true, why: null };
}

defineAsk('access.check', {
  by: 'person',
  run(ctx, args) {
    const top = onTop(ctx);
    const person = args.person === undefined || args.person === null ? ctx.person : personIn(args.person, 'the person');
    if (person !== ctx.person && !top) {
      ctx.refuse({ kind: 'access', id: person });
      fail('NOT_ALLOWED', 'you check your own reading and writing; the owner, an admin or the auditor checks anyone');
    }
    const raw = args.path === undefined || args.path === null ? '' : args.path;
    if (typeof raw !== 'string') fail('USAGE', 'the path is a text');
    const path = raw === '' ? null : pathIn(raw, 'the path');
    ctx.read(person === ctx.person ? { kind: 'access', id: person, owner: person } : { kind: 'access', id: person });
    // A path is a folder by what it is in the lines, not only by a "/" at its end. A path
    // that is not there yet is still asked about (may this person write a new file?): then
    // the "/" decides, as before.
    let kind = raw.endsWith('/') ? 'folder' : 'file';
    if (path && kind === 'file') {
      const k = pathKinds(ctx.store, ctx.person, path);
      if (k.folder.length && !k.file.length) kind = 'folder';
    }
    const point = path ? { kind, id: path } : { kind: 'store', id: ctx.store.id };
    const r = howRead(ctx.store, person, point, ctx.now);
    return {
      person,
      path,
      point: point.kind,
      set: rightsSet(ctx.store),
      read: { ok: Boolean(r.via), via: r.via || null, share: r.share || null, why: r.deny || null },
      write: writeOf(ctx, person, path || ''),
    };
  },
});

// The reason of a change in words (as the reasons of an item are shown, door/items.mjs), or
// null when its content is hidden or is not in this store.
const REASON_SHOWN = 64 * 1024;
function reasonText(store, id) {
  if (typeof id !== 'string' || !id || grayOf(store, id)) return null;
  const size = store.content.sizeOf(id);
  if (size === null || size === undefined || size > REASON_SHOWN) return null;
  const bytes = store.content.get(id);
  return bytes ? Buffer.from(bytes).toString('utf8') : null;
}

defineAsk('access.history', {
  by: 'person',
  run(ctx, args) {
    if (!onTop(ctx)) {
      ctx.refuse({ kind: 'access', id: 'history' });
      fail('NOT_ALLOWED', 'the list of changes to the rights is for the owner, an admin and the auditor; "orchard access show" shows the rights that count for you');
    }
    const all = rightsHistory(ctx.store);
    const limit = countIn(args.limit, MAX_ROWS);
    const list = all.slice(Math.max(0, all.length - limit));
    const kept = new Set(ctx.filter(list.map((h) => ({ kind: 'right', id: h.id }))).map((pt) => pt.id));
    return {
      total: all.length,
      // why: the reason in words; whyId: the content that holds them (the words are null
      // when that content was hidden).
      changes: list.filter((h) => kept.has(h.id)).map((h) => ({ id: h.id, at: h.at, whom: h.whom, name: h.name, folder: h.folder, mode: h.mode, before: h.before, by: [...h.by], keys: [...h.keys], why: reasonText(ctx.store, h.why), whyId: h.why })),
    };
  },
});

defineAsk('access.log', {
  by: 'person',
  run(ctx, args) {
    const every = isAuditor(ctx) || isOwner(ctx);
    let person = args.person === undefined || args.person === null ? null : personIn(args.person, 'the person');
    if (!every) {
      if (person && person !== ctx.person) fail('NOT_ALLOWED', 'you read your own rows of the access log; the auditor and the owner read every row');
      person = ctx.person;
      ctx.read({ kind: 'log', id: 'access', owner: ctx.person });
    } else ctx.read({ kind: 'log', id: 'access' });
    const after = Number.isSafeInteger(args.after) && args.after >= 0 ? args.after : 0;
    const rows = accessRows(ctx.store, { after, limit: countIn(args.limit, 200), person: person || undefined });
    return {
      person,
      rows: rows.map((r) => ({ seq: r.seq, time: r.time, key: r.key, person: r.person, actor: r.actor, kind: r.kind, point: r.point, via: r.via, share: r.share, ok: r.ok })),
    };
  },
});

defineAsk('restricted.list', {
  by: 'person',
  run(ctx, args) {
    const top = onTop(ctx);
    if (args.all === true && !top) fail('NOT_ALLOWED', 'every restricted mark is listed for the owner, an admin and the auditor; you see your own');
    const every = args.all === true;
    const list = marksOf(ctx.store).filter((m) => every || m.by === ctx.person);
    const points = list.map((m) => (every ? { kind: 'restricted', id: m.id } : { kind: 'restricted', id: m.id, owner: ctx.person }));
    const kept = new Set(ctx.filter(points).map((pt) => pt.id));
    // With each mark: the builders it was shared with by name, who are the
    // only ones that read it beside the builder it belongs to.
    const shared = (m) => sharedWith(ctx.store, { kind: m.kind, id: m.kind === 'item' ? m.item : m.path }, ctx.now);
    return { all: every, marks: list.filter((m) => kept.has(m.id)).map((m) => ({ ...markOut(m), sharedWith: shared(m) })) };
  },
});
