// The admin's acts on content: hide, move old deleted files to gray, purge, and drop the
// sealed copy of a masked secret. Each is a signed request; none is ever automatic.
// (What "red", "gray" and "purged" mean: truth/gray.mjs.)
//
//   hide         one admin. The content's plain bytes leave the file store; a sealed copy
//                goes to the vault for the admins; marks stay, so the text does not come
//                back (truth/marks.mjs); every read gives the placeholder from now on.
//                The answer names the other contents of the store that hold most of the
//                same text: they are not hidden by themselves, the admin decides.
//   sweep        one admin moves to gray the files of a line that were deleted more than a
//                given number of days ago. Bytes that are still in use stay where they
//                are, and the answer says so: by a live file, an older version of a live
//                file or a younger deleted file, on this line or on any other line, or by
//                a change that waits for votes or is kept as one side of a conflict.
//   purge        two different admins: one asks, another agrees to that very ask. The
//                sealed copy is gone for good. The id and the marks stay.
//   secret drop  two different admins sign one request. The sealed copy of a masked secret
//                is gone; the record that there was one stays.
// "Two different admins" are two admins who are not the owner (as in the key register).
// The owner together with one admin is the emergency path: it works, and it raises an
// alert of its own.
// Every act raises an alert for the owner and the auditor.

import { fail } from '../base/errors.mjs';
import { idFromBytes, idToBytes } from '../base/hash.mjs';
import { finishGray, grayOf, secretDropped } from '../truth/gray.mjs';
import { holdOn } from '../truth/holds.mjs';
import { isMarked, marksFor, sharedMarks } from '../truth/marks.mjs';
import { holdersOf } from '../truth/parts.mjs';
import { forgottenOwnerOf } from '../truth/persons.mjs';
import { encodeEvent, waitingContents } from '../truth/proposals.mjs';
import { writerOf } from '../truth/record-writer.mjs';
import { listRefs, readRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { readVault, sealedThere, writeVault } from '../truth/vault.mjs';
import { logAct } from './admin-log.mjs';
import { plainWords, writable } from './door.mjs';
import { graphIfLoaded } from './nodes.mjs';
import { openRequest } from './request.mjs';

const DAY = 86400000;

// now: the time of the door (a request that says when it was signed is taken only near it).
function asAdmin(store, request, kind, now) {
  writable(store);
  const opened = openRequest(store, request, kind, now);
  const admins = opened.signers.map((id) => opened.register.live(id));
  if (admins.some((k) => k.kind !== 'person' || !k.roles.includes('admin'))) fail('NOT_ALLOWED', 'this is an act of an admin, signed with the admin\'s own key');
  return { ...opened, admins };
}

// The reason of an admin act is kept in the records in the clear, for ever: it holds no
// secret, and nothing of what was hidden.
function checkWhy(store, why, what) {
  if (typeof why !== 'string' || [...why.trim()].length < 8 || why.length > 500) fail('NEEDS_REASON', `${what} needs a reason of 8 to 500 characters`);
  plainWords(why, `the reason of ${what}`, store);
  return why.trim();
}

// Two persons acted as "two admins". When one of them is the owner, that is the emergency
// path of the key register: it works, and it is said.
function emergencyOf(register, persons) {
  const owner = register.get(register.owner).person;
  return persons.includes(owner) ? [{ kind: 'admin-emergency', to: ['owner', 'auditor'], why: 'the owner and one admin acted without a second admin' }] : [];
}

// The paths at which contents stand or stood, in any change of the store: one walk for all
// of them. ids: a list of content ids. Returns Map id -> sorted paths.
function pathsOfAll(store, ids) {
  const paths = new Map(ids.map((id) => [id, new Set()]));
  for (let after = 0; ; ) {
    const rows = store.records.range('changes', after, 500);
    if (!rows.length) break;
    for (const row of rows) {
      after = row.seq;
      for (const e of store.change(row.key).entries) if (e.hash && paths.has(e.hash)) paths.get(e.hash).add(e.path);
    }
  }
  return new Map([...paths].map(([id, set]) => [id, [...set].sort()]));
}
const pathsOf = (store, id) => pathsOfAll(store, [id]).get(id);

// Every other content that stays in the store, for the marks: visit(id, eachPart).
function otherContents(store, visit) {
  for (const o of store.files.list()) {
    if (o.id.startsWith('k_')) continue; // one piece of a large content: looked at as part of the whole
    const id = o.id.startsWith('m_') ? `f_${o.id.slice(2)}` : o.id;
    if (grayOf(store, id)) continue;
    visit(id, (onPart) => store.content.read(id, onPart));
  }
}

// Hides one content. The event of the gray log names the admin and carries the signed request.
//   opts.keep     contents the admin named as kept
//   opts.sweep    the hide is part of a sweep: { keptMarks, paths }, worked out once for
//                 the whole sweep (what contents that are still in use share with the swept
//                 files is not marked; where each swept content stood)
// Returns the answer of the hide, with its alerts.
function hideContent(store, id, who, request, now, why, priority, register, opts = {}) {
  const have = grayOf(store, id);
  if (have) return { content: id, state: have.state, already: true, alerts: [] };
  if (store.content.state(id) !== 'present') fail('NOT_LOCAL', `the content ${id} is not in this store; there is nothing to hide`);
  const readers = register.list().filter((k) => !k.revoked && k.kind === 'person' && k.roles.includes('admin') && k.vault).map((k) => ({ id: k.id, vault: k.vault }));
  if (!readers.length) fail('NOT_ALLOWED', 'no admin has a vault key in this store, so there is nobody to seal the hidden content for; register an admin key with a vault key first');
  const keep = opts.keep || [];
  for (const k of keep) if (store.content.state(k) !== 'present' || grayOf(store, k)) fail('UNKNOWN', `the content ${k}, named as kept, is not a readable content of this store`);
  const size = store.content.sizeOf(id);
  const eachPart = (onPart) => store.content.read(id, onPart);
  // 1. The marks of the text, and the sealed copy. Both can be made again after a kill.
  const paths = opts.sweep ? opts.sweep.paths.get(id) || [] : pathsOf(store, id);
  const marks = opts.sweep ? marksFor(store, id, eachPart, { paths, keptMarks: opts.sweep.keptMarks }) : marksFor(store, id, eachPart, { paths, keep, others: (visit) => otherContents(store, visit) });
  // The reason is kept in the clear for ever: it must not repeat what is being hidden.
  // (The text is not marked yet, so the look for hidden text in checkWhy cannot know it.)
  if (marks.test(Buffer.from(why, 'utf8'))) fail('HIDDEN_CONTENT', 'the reason of the hide holds text of the content it hides; say it in other words');
  writeVault(store, id, readers, eachPart);
  // What the owner, the auditor and the admins are told.
  const alerts = [{ kind: 'hide', to: ['owner', 'auditor'], by: who.person, content: id, priority }];
  if (marks.alsoHolds.length || marks.sharing) {
    alerts.push({ kind: 'hidden-text-elsewhere', to: ['owner', 'auditor', 'admins'], content: id, contents: marks.alsoHolds, shares: marks.shares, sharing: marks.sharing, says: 'other contents of the store hold lines of what was hidden (those named hold half or more of it). They are still readable, and a change to them is refused from now on. Hide them too; or, where their text is no secret, say so with "keep" before a hide' });
  }
  if (keep.length) alerts.push({ kind: 'hide-kept', to: ['owner', 'auditor'], content: id, kept: keep, marksLeftOut: marks.counts.kept, says: 'the admin named contents that stay: what the hidden content shares with them is not marked' });
  if (!opts.sweep && marks.counts.lines + marks.counts.runs === 0) alerts.push({ kind: 'hide-without-marks', to: ['owner', 'auditor', 'admins'], content: id, says: 'nothing of this content is marked (all of it is in contents named as kept, or it is too short): the same text under another id would not be known again' });
  // 2. From this one step on the content is hidden.
  const fresh = marks.rows.filter((m) => !isMarked(store, m.key));
  writerOf(store).transaction(() => {
    // The sealed copy was written before this step. A clean-up in another process may have
    // taken it away meanwhile (it looked like a copy that belongs to nothing, because the
    // row below was not there yet). Hidden without its copy would be a purge by nobody.
    if (!sealedThere(store, id)) fail('BUSY', 'the sealed copy of this content was taken away while it was being hidden (a clean-up of sealed copies that belong to nothing ran at the same moment); nothing was hidden: hide it again');
    writerOf(store).append('gray', id, encodeEvent({ kind: 'hide', time: now, who: who.id, data: { why, priority, size, marks: fresh.length, kept: keep.map((k) => idToBytes(k, 'content')), request: Buffer.from(request.body), sig: Buffer.from(request.sigs[0][1]) } }));
    for (const m of fresh) writerOf(store).append('marks', m.key, m.body);
    logAct(store, 'hide', now, [who.id], { content: id, priority, marks: fresh.length, kept: keep.slice(0, 50), keptcount: keep.length, holders: marks.alsoHolds.length, sharing: marks.sharing, sweep: Boolean(opts.sweep) }, alerts);
  });
  // 3. The plain bytes leave the file store. (A kill before this line is finished at the next open.)
  finishGray(store);
  // 4. What the knowledge graph read from this content is dropped now: hidden
  // content is never indexed, searched or put into a context. The graph is worked-out data:
  // when this step fails or no graph is loaded, the graph drops it itself at its next use.
  try {
    const graph = graphIfLoaded();
    if (graph && typeof graph.dropHidden === 'function') graph.dropHidden(store);
  } catch {
    // dropped at the next use of the graph
  }
  return { content: id, state: 'hidden', size, sealedFor: readers.length, paths, marks: marks.counts, alsoHolds: marks.alsoHolds, shares: marks.shares, sharing: marks.sharing, alerts };
}

// What a hide of this content would do, without doing it: where the content stands, how
// much of it would be marked, and which other contents hold lines of it (so that the admin
// can decide, before the hide, to hide them too or to name them as kept).
//   keep: content ids, as in the hide.
// Returns { content, paths, marks: { lines, runs, words, paths, kept }, alsoHolds, shares, sharing,
// copies }.
// copies: every registered cache and seed that holds the content, by the
// newest report of each part: [{ part, kind, key }]. A hide reaches them through the signed
// hidden list: each wipes the content when it next fetches the list (a seed: it is taken out
// of the register, or made again).
export function hidePlan(store, id, keep = []) {
  if (store.content.state(id) !== 'present') fail('NOT_LOCAL', `the content ${id} is not in this store; there is nothing to hide`);
  const paths = pathsOf(store, id);
  const marks = marksFor(store, id, (onPart) => store.content.read(id, onPart), { paths, keep, plan: true, others: (visit) => otherContents(store, visit) });
  const copies = holdersOf(store, id).map((p) => ({ part: p.id, kind: p.kind, key: p.key }));
  return { content: id, paths, marks: marks.counts, alsoHolds: marks.alsoHolds, shares: marks.shares, sharing: marks.sharing, copies };
}

// request: makeRequest(adminSigner, 'hide', store.id, { content, why, priority, keep }).
// priority: 0 a secret, 1 personal data, 2 a legal matter, 3 other (what to purge first).
// keep: contents that stay, and whose text is no secret (a file with the same licence text
//       at its top; an older version without the line that must go): what the hidden
//       content shares with them is not marked, so they and their later versions are not
//       refused. The list is written down with the hide, and the owner and the auditor
//       are told.
// Returns { content, state: 'hidden', size, sealedFor, paths, marks: { lines, runs, words,
// paths, kept }, alsoHolds: [other contents that hold half or more of the hidden text],
// shares: [{ content, lines }], sharing, alerts }.
export function hide(store, request, now) {
  const { payload, who, register } = asAdmin(store, request, 'hide', now);
  const id = idFromBytes(payload.content, 'content');
  const priority = payload.priority ?? 3;
  if (![0, 1, 2, 3].includes(priority)) fail('USAGE', 'the priority of a hide is 0 (a secret), 1 (personal data), 2 (a legal matter) or 3 (other)');
  if (payload.keep !== undefined && (!Array.isArray(payload.keep) || payload.keep.length > 1000)) fail('USAGE', 'the contents to keep are a list of at most 1000 content ids');
  const keep = [...new Set((payload.keep || []).map((raw) => idFromBytes(raw, 'content')))].sort();
  const why = checkWhy(store, payload.why, 'a hide');
  return hideContent(store, id, who, request, now, why, priority, register, { keep });
}

// What one line uses, and what on it is deleted. Walks the history of the line once.
//   cutoff: a file deleted at or before this time is old enough.
// Returns { versions: Map path -> Set of content ids it ever had,
//           deletedAt: Map path -> time of the newest change that deleted it (paths not live) }.
function lineUse(store, head) {
  const live = new Set([...store.trees.list(store.rootOf(head))].map((f) => f.path));
  const versions = new Map();
  const deletedAt = new Map();
  for (let cur = head; cur; ) {
    const c = store.change(cur);
    for (const e of c.entries) {
      if (e.hash) {
        if (!versions.has(e.path)) versions.set(e.path, new Set());
        versions.get(e.path).add(e.hash);
      } else if (!live.has(e.path) && !deletedAt.has(e.path)) deletedAt.set(e.path, c.time);
    }
    cur = c.parents[0] || null;
  }
  return { versions, deletedAt };
}

// The files of a line that are deleted, with what a sweep would do with each.
// Returns { hide: [{ path, contents: [ids] }], stay: [{ path, why }] }.
function redFiles(store, ref, cutoff) {
  const line = readRef(store, ref);
  if (!line || !line.target) fail('UNKNOWN', `there is no line named "${ref}"; a sweep names a line (never a single change: the line as it is now decides what is still in use)`);
  // Bytes that are still in use: by a live file (any of its versions) or by a file that was
  // deleted too recently, on any line of the store; and by a change that waits.
  // (Not only the swept line is looked at.)
  const inUse = new Map(); // content id -> who uses it, in words
  let mine = null;
  for (const r of listRefs(store)) {
    if (!r.target) continue;
    const use = lineUse(store, r.target);
    if (r.name === ref) mine = use;
    for (const [path, ids] of use.versions) {
      const old = use.deletedAt.has(path) && use.deletedAt.get(path) <= cutoff;
      if (!old) for (const id of ids) if (!inUse.has(id)) inUse.set(id, r.name === ref ? `"${path}"` : `"${path}" on the line "${r.name}"`);
    }
  }
  for (const [id, proposal] of waitingContents(store)) if (!inUse.has(id)) inUse.set(id, `a change that waits (proposal ${proposal})`);
  const out = { hide: [], stay: [] };
  for (const [path, when] of [...mine.deletedAt].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (when > cutoff) continue; // too young: red
    const ids = [...(mine.versions.get(path) || [])].sort();
    const free = ids.filter((id) => !inUse.has(id) && !grayOf(store, id) && store.content.state(id) === 'present');
    const used = ids.filter((id) => inUse.has(id));
    if (used.length) out.stay.push({ path, why: `its bytes are still used by ${inUse.get(used[0])}`, contents: used });
    if (free.length) out.hide.push({ path, contents: free });
  }
  return { ...out, inUse: [...inUse.keys()] };
}

// What a sweep would do, without doing it. Anyone who may read the store may ask.
export function sweepPlan(store, ref, days, now) {
  const { hide, stay } = redFiles(store, ref, now - days * DAY);
  return { hide, stay };
}

// request: makeRequest(adminSigner, 'sweep', store.id, { ref, days, why, priority }).
// Moves to gray every file of the line that was deleted more than `days` days ago.
// Returns { hidden: [{ path, contents }], stay: [{ path, why }], alerts }.
export function sweep(store, request, now) {
  const { payload, who, register } = asAdmin(store, request, 'sweep', now);
  if (typeof payload.ref !== 'string') fail('USAGE', 'a sweep names its line');
  if (!Number.isSafeInteger(payload.days) || payload.days < 0 || payload.days > 36500) fail('USAGE', 'a sweep says how many days a file must have been deleted (0 to 36500)');
  const priority = payload.priority ?? 3;
  if (![0, 1, 2, 3].includes(priority)) fail('USAGE', 'the priority is 0, 1, 2 or 3');
  const why = checkWhy(store, payload.why, 'a sweep');
  const plan = redFiles(store, payload.ref, now - payload.days * DAY);
  const hidden = [];
  const alerts = plan.hide.length ? [{ kind: 'sweep', to: ['owner', 'auditor'], by: who.person, files: plan.hide.length }] : [];
  // The sweep itself is written down first; then every file it hides, each in its own step.
  if (plan.hide.length) logAct(store, 'sweep', now, [who.id], { ref: payload.ref, days: payload.days, files: plan.hide.length, priority }, alerts);
  // Worked out once for the whole sweep, in one walk: where each swept content stood, and
  // which of its text the contents that are still in use hold too (that text is not marked:
  // nothing that is in use must be refused because of a sweep). A content that is stored
  // and in no line and no waiting change does not count.
  const ids = [...new Set(plan.hide.flatMap((f) => f.contents))];
  const readOf = (id) => (onPart) => store.content.read(id, onPart);
  const once = !ids.length
    ? null
    : {
        paths: pathsOfAll(store, ids),
        keptMarks: sharedMarks(store, ids.map(readOf), (visit) => {
          for (const id of plan.inUse) if (store.content.state(id) === 'present' && !grayOf(store, id)) visit(readOf(id));
        }),
      };
  for (const f of plan.hide) {
    for (const id of f.contents) hideContent(store, id, who, request, now, `${why} (deleted file "${f.path}")`.slice(0, 500), priority, register, { sweep: once });
    hidden.push(f);
  }
  return { hidden, stay: plan.stay, alerts };
}

// A hold: while a hold names this content, a purge ask and a
// purge are refused with ON_HOLD, the hold named by its case word, and the refusal is a row
// of the admin log with the hold's id (written before the refusal is told). The sealed copy
// of a leaked secret that was hidden in a held store waits the same way until the hold ends.
// A hold that names a builder also keeps what was hidden when that builder was forgotten
// (the person card, the drafts, the AI memory, the personal notes): such a
// content may stand in no change, so the hold is asked by the person it belonged to as well.
function refuseHeld(store, by, now, content, act) {
  const owner = forgottenOwnerOf(store, content);
  const h = holdOn(store, { content }, now) || (owner ? holdOn(store, { person: owner }, now) : null);
  if (!h) return;
  writerOf(store).transaction(() => logAct(store, 'hold-refused', now, [by], { content, hold: h.id, case: h.case, act }, []));
  fail('ON_HOLD', `a hold stands on this content (case "${h.case}", hold ${h.id}): nothing of it is purged while the hold stands. Its sealed copy stays`);
}

// Phase one of a purge. request: makeRequest(adminSigner, 'purge-ask', store.id, { content, why }).
// Returns { content, state: 'hidden', asked, ask: the number of this ask, alerts }.
export function askPurge(store, request, now) {
  const { payload, who } = asAdmin(store, request, 'purge-ask', now);
  const id = idFromBytes(payload.content, 'content');
  const g = grayOf(store, id);
  if (!g) fail('UNKNOWN', `the content ${id} is not hidden; only hidden content is purged (hide it first)`);
  if (g.state === 'purged') fail('STALE', 'this content is purged already');
  refuseHeld(store, who.id, now, id, 'purge-ask');
  const why = checkWhy(store, payload.why, 'a purge');
  return writerOf(store).transaction(() => {
    const row = writerOf(store).append('gray', id, encodeEvent({ kind: 'ask', time: now, who: who.id, data: { why, request: Buffer.from(request.body), sig: Buffer.from(request.sigs[0][1]) } }));
    const alerts = [{ kind: 'purge-asked', to: ['owner', 'auditor'], by: who.person, content: id, ask: row.seq }];
    logAct(store, 'purge-ask', now, [who.id], { content: id, ask: row.seq }, alerts);
    return { content: id, state: 'hidden', asked: who.person, ask: row.seq, alerts };
  });
}

// Phase two: another admin agrees to that ask.
// request: makeRequest(adminSigner, 'purge', store.id, { content, ask: the number of the ask }).
// The agreement is good for the one ask it names: not for an ask that comes later, and it
// cannot be signed before anybody asked.
// The sealed copy is gone for good; the id and the marks stay.
export function purge(store, request, now) {
  const { payload, who, register } = asAdmin(store, request, 'purge', now);
  const id = idFromBytes(payload.content, 'content');
  const g = grayOf(store, id);
  if (!g) fail('UNKNOWN', `the content ${id} is not hidden; only hidden content is purged`);
  if (g.state === 'purged') return { content: id, state: 'purged', already: true, alerts: [] };
  refuseHeld(store, who.id, now, id, 'purge');
  if (!g.asked) fail('NOT_ALLOWED', 'a purge has two steps: one admin asks for it, then another admin agrees. Nobody has asked yet');
  if (!Number.isSafeInteger(payload.ask)) fail('USAGE', 'the agreement to a purge names the ask it agrees to (its number, from the answer to the ask)');
  if (payload.ask !== g.asked.seq) fail('STALE', `this agreement is for the ask number ${payload.ask}; the purge that is asked for now is number ${g.asked.seq}. Look at that ask and sign for it`);
  const asker = register.get(g.asked.by);
  if (!asker || asker.revoked || !asker.roles.includes('admin')) fail('NOT_ALLOWED', 'the admin who asked for this purge is no admin any more; it must be asked for again');
  if (asker.person === who.person) fail('NOT_ALLOWED', 'a purge needs two different admins: the one who asked cannot be the one who agrees');
  const alerts = [{ kind: 'purge', to: ['owner', 'auditor'], by: who.person, asked: asker.person, content: id }, ...emergencyOf(register, [asker.person, who.person])];
  writerOf(store).transaction(() => {
    writerOf(store).append('gray', id, encodeEvent({ kind: 'purge', time: now, who: who.id, data: { ask: payload.ask, request: Buffer.from(request.body), sig: Buffer.from(request.sigs[0][1]) } }));
    logAct(store, 'purge', now, [g.asked.by, who.id], { content: id, ask: payload.ask }, alerts);
  });
  // The sealed copy leaves the vault, and with it the sealed values of the secrets that
  // were masked in this content. (A kill before this line is finished at the next open.)
  finishGray(store);
  store.records.settle();
  return { content: id, state: 'purged', alerts };
}

// Reads the sealed copy of one hidden content back, for an admin with the admin's own vault
// key (the command line may not reach the vault itself). It reads, and writes
// nothing: the admin opens the copy on the admin's own machine, so the program
// cannot write the read down.
//   adminKeyId: the id of the admin's signing key; vaultPrivate: the admin's private vault key.
// Returns the plain bytes. Refuses a key that is not a live admin, and a content that is not
// hidden (or was purged).
export function readHidden(store, id, adminKeyId, vaultPrivate) {
  const k = registerOf(store).live(adminKeyId);
  if (k.kind !== 'person' || !k.roles.includes('admin')) fail('NOT_ALLOWED', `the key "${k.name}" is not the key of an admin; only an admin opens the sealed copy of hidden content`);
  const g = grayOf(store, id);
  if (!g) fail('UNKNOWN', `the content ${id} is not hidden, so there is no sealed copy of it; read it as any file is read`);
  if (g.state === 'purged') fail('UNKNOWN', `the content ${id} was purged by two admins; its sealed copy is gone for good`);
  return readVault(store, id, adminKeyId, vaultPrivate);
}

// Drops the sealed copy of one masked secret. One request, signed by two different admins:
// makeRequest([adminA, adminB], 'secret-drop', store.id, { seq, why }).
export function dropSecret(store, request, now) {
  const { payload, admins, register } = asAdmin(store, request, 'secret-drop', now);
  const persons = [...new Set(admins.map((k) => k.person))];
  if (persons.length < 2) fail('NOT_ALLOWED', 'dropping the sealed copy of a secret needs the signatures of two different admins');
  if (!Number.isSafeInteger(payload.seq) || !store.records.at('secrets', payload.seq)) fail('UNKNOWN', 'there is no such secret record');
  if (secretDropped(store, payload.seq)) return { seq: payload.seq, dropped: true, already: true, alerts: [] };
  // The sealed copy of a secret is not dropped while a hold names the content it was
  // masked in (the record of a secret is kept under the id of that masked content). The
  // refusal is a row of the admin log with the hold's id, as for a purge.
  const masked = store.records.at('secrets', payload.seq).key;
  const h = typeof masked === 'string' ? holdOn(store, { content: masked }, now) : null;
  if (h) {
    writerOf(store).transaction(() => logAct(store, 'hold-refused', now, admins.map((k) => k.id), { content: masked, seq: payload.seq, hold: h.id, case: h.case, act: 'secret-drop' }, []));
    fail('ON_HOLD', `a hold stands on the content this secret was found in (case "${h.case}", hold ${h.id}): its sealed copy is not dropped while the hold stands`);
  }
  const why = checkWhy(store, payload.why, 'dropping a sealed secret');
  const alerts = [{ kind: 'secret-drop', to: ['owner', 'auditor'], by: persons.sort(), seq: payload.seq }, ...emergencyOf(register, persons)];
  writerOf(store).transaction(() => {
    writerOf(store).append('gray', `secret-${payload.seq}`, encodeEvent({ kind: 'drop', time: now, who: admins[0].id, data: { why, request: Buffer.from(request.body), sigs: request.sigs.map(([id, sig]) => [id, Buffer.from(sig)]) } }));
    writerOf(store).del('seals', String(payload.seq));
    logAct(store, 'secret-drop', now, admins.map((k) => k.id), { seq: payload.seq }, alerts);
  });
  // The sealed value leaves the records file itself now, not only at the next close.
  store.records.settle();
  return { seq: payload.seq, dropped: true, alerts };
}
