// The health report: the facts an owner wants to see about one store, as
// data. The command line prints it; nothing here writes, except that the check of
// the logs against the auditor's anchors raises its alert "log-tamper" when it finds
// something (door/audit.mjs; the health report runs it).
//
// It reads, and it reads what is cheap to read: counts, heads, the open lists. It does not
// read every content again (that is verify, upkeep/verify.mjs) and it does not work out
// what the clean-up could take (that is the plan of the clean-up, upkeep/cleanup.mjs).

import fs from 'node:fs';
import path from 'node:path';
import { checkTheLogs } from '../door/audit.mjs';
import { ADMIN_LOG, decodeAdmin } from '../truth/admin-rows.mjs';
import { ANCHOR_LOG, anchorsOf, headsOf, readAnchor, readAnchorCopy } from '../truth/anchors.mjs';
import { kindMarks } from '../truth/company.mjs';
import { PRIORITIES, grayQueue } from '../truth/gray.mjs';
import { lateNow } from '../truth/cycles.mjs';
import { NO_SPARE_WARNING, spareOf } from '../truth/handover.mjs';
import { holdsOf } from '../truth/holds.mjs';
import { proposalOf } from '../truth/proposals.mjs';
import { listRefs } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { ASIDE_DIR, REPAIR_DIR, lostParts, pendingHold } from '../truth/repair.mjs';
import { landingMode, openReviews } from '../truth/reviews.mjs';
import { isGuarded, rulesOf } from '../truth/rulebook.mjs';
import { vaultFiles } from '../truth/vault.mjs';
import { diskUse, processGone, staleMarkers } from './disk.mjs';

const PAGE = 500;

function* rowsOf(store, log, after = 0) {
  for (let at = after; ; ) {
    const rows = store.records.range(log, at, PAGE);
    if (!rows.length) return;
    yield* rows;
    at = rows[rows.length - 1].seq;
  }
}

// The changes that wait for votes, and the stored conflicts: one walk of the proposals.
function waitingOf(store, now) {
  const seen = new Set();
  const held = [];
  const conflicts = [];
  for (const row of rowsOf(store, 'proposals')) {
    if (seen.has(row.key)) continue;
    seen.add(row.key);
    const p = proposalOf(store, row.key);
    if (!p || !p.packet) continue;
    const item = { proposal: p.id, ref: p.packet.ref, author: p.packet.author, version: p.version, round: p.round, deadline: p.deadline, opened: p.opened ?? null };
    if (p.state === 'held') held.push({ ...item, late: p.deadline !== null && p.deadline < now });
    else if (p.state === 'conflict') conflicts.push({ ...item, files: (p.conflicts || []).length });
  }
  return { held, conflicts };
}

// The newest anchor, and how many rows of each log came after it.
function anchorFacts(store, anchorCopy) {
  const own = anchorsOf(store);
  let outside = null;
  if (anchorCopy) {
    try {
      outside = { count: readAnchorCopy(anchorCopy).length, readable: true };
    } catch (err) {
      outside = { count: 0, readable: false, why: err.message };
    }
  }
  const heads = headsOf(store);
  if (!own.length) return { count: 0, newest: null, after: Object.fromEntries(heads.map(([log, rows]) => [log, rows])), unanchored: heads.map(([log]) => log), outside };
  let newest = null;
  try {
    newest = readAnchor(own[own.length - 1]);
  } catch {
    newest = null; // verify says so
  }
  const anchored = new Map((newest ? newest.heads : []).map(([log, rows]) => [log, rows]));
  // The rows that the newest anchor wrote itself do not count as "after it": its own row in
  // the log of anchors, and its row in the admin log (an anchor cannot name the rows it
  // writes). Without this, the report said "2 rows came after it" right after every anchor.
  const writtenByAnchor = (log) => {
    if (!newest) return 0;
    if (log === ANCHOR_LOG) return 1;
    if (log !== ADMIN_LOG) return 0;
    for (const row of rowsOf(store, ADMIN_LOG, anchored.get(ADMIN_LOG) || 0)) {
      try {
        const r = decodeAdmin(row.body);
        if (r.act === 'anchor' && r.about.number === own.length) return 1;
      } catch {
        // verify says so
      }
    }
    return 0;
  };
  const after = {};
  const unanchored = [];
  for (const [log, rows] of heads) {
    const later = Math.max(0, rows - (anchored.get(log) || 0) - writtenByAnchor(log));
    if (!anchored.has(log) && later > 0) unanchored.push(log);
    after[log] = later;
  }
  return { count: own.length, newest: newest && { number: own.length, at: newest.at, signer: newest.key, logs: newest.heads.length }, after, unanchored, outside };
}

// The alerts of the admin log, by kind. since: only rows after this number.
function alertFacts(store, since = 0) {
  const byKind = {};
  const byAct = {};
  let rows = 0;
  let total = 0;
  let newest = 0;
  for (const row of rowsOf(store, ADMIN_LOG, since)) {
    rows += 1;
    newest = row.seq;
    let r;
    try {
      r = decodeAdmin(row.body);
    } catch {
      continue; // verify says so
    }
    byAct[r.act] = (byAct[r.act] || 0) + 1;
    for (const kind of r.alerts) {
      byKind[kind] = (byKind[kind] || 0) + 1;
      total += 1;
    }
  }
  return { since, rows, total, byKind, byAct, newest };
}

// opts: { now, anchorCopy: the auditor's outside copy, checkLogs (default true), alertsSince:
//   count the alerts after this row of the admin log only }
// Returns { store, disk, counts, lines, waiting, conflicts, reviews, hidden, vault, landing,
//   anchors, logs, alerts, cutShort, keys (with spare), needs: [{ what, why }],
//   warnings: [{ what, why }] (no spare owner key), says }.
export function healthReport(store, { now = Date.now(), anchorCopy = null, checkLogs = true, alertsSince = 0 } = {}) {
  const g = store.genesis;
  const register = registerOf(store);
  const rules = rulesOf(store);
  const needs = [];
  const need = (what, why) => needs.push({ what, why });

  const out = { store: { id: store.id, name: g.name, cls: g.cls, dir: store.dir, readOnly: store.readOnly, damaged: store.damaged ? [...store.damaged] : null } };
  // The repair after damage: what holds the store
  // read-only (a part damaged with no proven copy, a repair cut off), and the parts signed
  // as lost, which every check reports.
  let holding = [];
  let lostNow = [];
  try {
    holding = pendingHold(store);
    lostNow = lostParts(store);
  } catch {
    // the log of the repair does not read: verify says so
  }
  const asideDir = path.join(store.dir, ASIDE_DIR);
  out.repair = { held: holding, lost: lostNow.map((l) => l.key), aside: fs.existsSync(asideDir) ? fs.readdirSync(asideDir).length : 0 };
  if (store.damaged && store.damaged.some((d) => !holding.includes(d))) need('damaged', `the store did not verify after a writer died and is open read-only: ${store.damaged[0]}. Run verify; restore from a backup`);
  if (holding.length) need('repair-hold', `the store is read-only for everything but the repair: ${holding.join('; ')}`);
  if (lostNow.length) need('known-lost', `${lostNow.length} parts are signed as lost and have no proven copy (${lostNow.slice(0, 5).map((l) => l.key).join(', ')}${lostNow.length > 5 ? ', …' : ''}); a read of them is refused, and every verify reports them`);
  if (out.repair.aside) need('damaged-aside', `${out.repair.aside} sets of damaged bytes are set aside in ${asideDir}; they are kept, never deleted by a repair`);

  // Sizes on disk, by part; and what the file store says about itself. (The folders of a
  // repair, "repair" and "damaged", are a part of the store folder.)
  out.disk = diskUse(store.dir);
  out.disk.other = out.disk.other.filter((rel) => !rel.startsWith(`${REPAIR_DIR}/`) && !rel.startsWith(`${ASIDE_DIR}/`));
  if (out.disk.other.length) need('unknown-files', `the store folder holds files that are no part of a store (${out.disk.other.slice(0, 5).join(', ')}${out.disk.other.length > 5 ? ', …' : ''}); look at them: a key file never belongs here`);
  if (out.disk.parts['packs-leaving']) need('pack-leaving', 'a pack file that a clean-up of the file store was emptying is still there; the next writer takes it away');
  const logs = {};
  for (const log of store.records.logs()) logs[log] = store.records.head(log).seq;
  out.counts = { logs, changes: logs.changes || 0, moves: logs.moves || 0, files: store.files.stats() };

  // Lines and their heads.
  out.lines = listRefs(store).map((r) => ({ name: r.name, head: r.target, moves: r.moves, guarded: isGuarded(rules, r.name) }));

  // Changes that wait for votes, stored conflicts.
  const { held, conflicts } = waitingOf(store, now);
  out.waiting = held;
  out.conflicts = conflicts;
  if (held.some((p) => p.late)) need('votes-late', `${held.filter((p) => p.late).length} changes wait for votes past their deadline (the next tick opens a second round or closes them)`);
  if (conflicts.length) need('conflicts', `${conflicts.length} changes are kept as stored conflicts; their persons must offer them again on the line as it is now`);

  // Reviews.
  const open = openReviews(store);
  const overdue = open.filter((r) => r.due < now);
  out.reviews = { open, overdue };
  if (overdue.length) need('reviews-overdue', `${overdue.length} reviews of changes that landed without votes are overdue; until they are done their persons may not land without votes`);
  if (open.some((r) => r.why === 'break-glass')) need('break-glass', 'a break-glass change waits for its review; until another person with the code right says "ok", it does not leave the company');

  // The hidden queue: only COUNTS. The report is for anyone, so it names no content id, no
  // reason and no person of the queue; an admin sees the queue itself with "hidden list".
  const queue = grayQueue(store);
  const byPriority = Object.fromEntries(PRIORITIES.map((p) => [p, 0]));
  for (const e of queue) if (e.state === 'hidden' && PRIORITIES[e.priority]) byPriority[PRIORITIES[e.priority]] += 1;
  const asked = queue.filter((e) => e.state === 'hidden' && e.asked);
  const hiddenOnes = queue.filter((e) => e.state === 'hidden');
  out.hidden = {
    hidden: hiddenOnes.length,
    purged: queue.filter((e) => e.state === 'purged').length,
    byPriority,
    purgeAsked: asked.length,
    bytes: hiddenOnes.reduce((n, e) => n + (Number.isSafeInteger(e.size) ? e.size : 0), 0),
  };
  if (asked.length) need('purge-asked', `${asked.length} purges were asked for and wait for a second admin`);

  // The vault: sealed copies, and what does not belong there. Counts, for the same reason
  // (a sealed copy is named by the id of its hidden content).
  const state = new Map(queue.map((e) => [e.content, e.state]));
  const files = vaultFiles(store);
  const sealed = files.filter((f) => f.content && f.tmp === null);
  const halfWritten = files.filter((f) => f.tmp !== null).map((f) => ({ writerGone: processGone(f.tmp) }));
  out.vault = {
    sealed: sealed.filter((f) => state.get(f.content) === 'hidden').length,
    orphans: sealed.filter((f) => !state.has(f.content)).length,
    purgedLeft: sealed.filter((f) => state.get(f.content) === 'purged').length,
    missing: hiddenOnes.filter((e) => !sealed.some((f) => f.content === e.content)).length,
    halfWritten: halfWritten.length,
    halfWrittenWriterGone: halfWritten.filter((h) => h.writerGone).length,
    strange: files.filter((f) => f.content === null).map((f) => f.name),
  };
  if (out.vault.purgedLeft) need('vault-purged-left', `${out.vault.purgedLeft} sealed copies of purged content are still in the vault; open the store for writing once (that finishes the purge), then run verify`);
  if (out.vault.missing) need('vault-missing', `${out.vault.missing} hidden contents have no sealed copy; run verify and tell the admins`);
  if (out.vault.orphans) need('vault-orphans', `${out.vault.orphans} sealed copies belong to no hidden content (a hide that was cut short); hide the content again, or let the clean-up take them`);
  if (out.vault.strange.length) need('vault-strange', `files in the vault that are no sealed copy: ${out.vault.strange.slice(0, 5).join(', ')}`);

  // The landing mode.
  out.landing = landingMode(store, register);
  if (out.landing.mode === 'weaker') need('weaker-mode', out.landing.says);

  // Keys: the admins who can open sealed copies, the auditor.
  const live = register.list().filter((k) => !k.revoked);
  out.keys = {
    live: live.length,
    revoked: register.list().length - live.length,
    admins: [...register.admins()].sort(),
    adminsWithVault: [...new Set(live.filter((k) => k.kind === 'person' && k.roles.includes('admin') && k.vault).map((k) => k.person))].sort(),
    auditors: [...new Set(live.filter((k) => k.roles.includes('auditor')).map((k) => k.person))].sort(),
  };
  if (!out.keys.adminsWithVault.length) need('no-vault-admin', 'no admin has a vault key: a secret that is found is masked and its value is kept nowhere, and nothing can be hidden. Register an admin with a vault key');
  if (!out.keys.auditors.length) need('no-auditor', 'the store has no auditor: nobody signs anchors, so the logs are tamper-evident only by their chains. The company must name one, who may be a trusted outside person');
  // With fewer than two admins, every act that needs two different
  // admins is refused (a purge, a secret drop, a change to an admin key); hidden content stays
  // sealed until a second admin exists.
  if (out.keys.admins.length < 2) need('one-admin', `one admin: weaker mode. ${out.keys.admins.length ? `The only admin is ${out.keys.admins[0]}` : 'There is no admin'}: every act that needs two different admins is refused, and hidden content waits sealed for a second admin before it can be purged. The one exception: a damaged part with no proven copy is signed as lost by the owner alone, so that the store does not stay read-only for ever`);
  // The regular reviews and the emergency uses that are late, and the holds.
  // (Counts and kinds only: the report is for anyone; "admin summary" names them.)
  const late = lateNow(store, now);
  out.late = { reviews: late.reviews.length, kinds: [...new Set(late.reviews.map((r) => r.kind))].sort(), emergencies: late.emergencies.length };
  if (out.late.reviews) need('reviews-late', `${out.late.reviews} regular reviews are late (open more than ${rules['reviews.window_days'] ?? 14} days): ${out.late.kinds.join(', ')}. Their reviewers decide them with orchard readers review`);
  if (out.late.emergencies) need('emergency-late', `${out.late.emergencies} uses of the emergency path were not decided within 7 days and are late; the narrowing stays. Another admin or the owner decides each (orchard key takes)`);
  out.holds = holdsOf(store).filter((h) => h.state === 'standing').length;
  // The kind of each store of the company that is open here: the list of the home
  // store and the store's own mark must say the same, or the store does not know its kind
  // when it is opened alone (a Playbook store then shows nothing of its runs).
  out.storeKinds = kindMarks(store);
  for (const m of out.storeKinds) need('store-kind', m.what === 'missing' ? `the store "${m.name}" is on the list as "${m.listed}" and does not say its kind itself, so opened alone it does not know it. The owner writes the missing mark: orchard store add FOLDER --store-kind ${m.listed} --name ${m.name} --with FOLDER` : `the store "${m.name}" is on the list as "${m.listed}", and the store itself says "${m.own}"; the kind of a store is never said a second time, so one of the two records is wrong: tell the owner`);
  // The spare owner key: while there is none, a warning (not a need, not a failure).
  out.keys.spare = spareOf(store);
  out.warnings = out.keys.spare ? [] : [{ what: 'no-spare', why: NO_SPARE_WARNING }];

  // The anchors: the newest one, and the rows of each log that came after it.
  out.anchors = anchorFacts(store, anchorCopy);
  if (!out.anchors.count) need('no-anchor', 'the auditor never signed an anchor of this store; ask the auditor for one, and keep its copy outside the store');
  else if (Object.values(out.anchors.after).some((n) => n > 0)) out.anchors.rowsAfterNewest = Object.values(out.anchors.after).reduce((a, b) => a + b, 0);
  if (out.anchors.outside && !out.anchors.outside.readable) need('anchor-copy', `the outside copy of the anchors cannot be read: ${out.anchors.outside.why}`);

  // The logs against every anchor (writes the alert "log-tamper" when it finds something).
  out.logs = null;
  if (checkLogs) {
    try {
      out.logs = checkTheLogs(store, now, anchorCopy);
    } catch (err) {
      out.logs = { ok: false, problems: [`the check could not run: ${err.message}`], alerts: [] };
    }
    if (!out.logs.ok) need('log-tamper', `${out.logs.problems.length} problems: a log does not end as the auditor signed it. ${out.logs.problems[0]}`);
  }

  // The alerts of the admin log, by kind.
  out.alerts = alertFacts(store, alertsSince);

  // What was cut short: writers that died with the store open, half-written sealed copies.
  out.cutShort = { markers: staleMarkers(store.dir), vault: out.vault.halfWrittenWriterGone };
  if (out.cutShort.markers.length) need('writer-died', `${out.cutShort.markers.length} writers died with the store open; the next writer verifies the records before it goes on`);

  out.needs = needs;
  const says = [
    `Store "${g.name}" (${g.cls}), ${out.counts.changes} changes on ${out.lines.length} lines, ${out.disk.total} bytes on disk (file contents ${(out.disk.parts.packs || { bytes: 0 }).bytes}, records ${(out.disk.parts.records || { bytes: 0 }).bytes}).`,
    out.landing.says,
    `${held.length} changes wait for votes; ${open.length} reviews are open (${overdue.length} overdue); ${out.hidden.hidden} contents are hidden, ${out.hidden.purged} purged.`,
    out.anchors.count ? `The newest of ${out.anchors.count} anchors names ${out.anchors.newest ? out.anchors.newest.logs : 0} logs; ${out.anchors.rowsAfterNewest || 0} rows came after it.` : 'No anchor was ever signed.',
    needs.length ? `${needs.length} things need a person: ${needs.map((n) => n.what).join(', ')}.` : 'Nothing needs a person.',
    ...out.warnings.map((w) => `Warning: ${w.why}.`),
  ];
  out.says = says;
  return out;
}
