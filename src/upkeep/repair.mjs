// The repair after damage as the upkeep runs it: the plan, which changes
// nothing, and the repair, which does only what one plan lists. The acts and the functions
// that put things back are in door/repair.mjs (its header lists every point of the repair with the
// code that holds it); the names of the parts and the files of a repair in truth/repair.mjs.
//
//   repairPlan(store, sources, now)
//     Looks at the store and changes nothing. Lists each damaged part by its kind and id
//     (never its content), with where a proven copy would come from, or "none". The plan
//     has an id: the hash of its own list and of the ends of every log at that moment, so a
//     plan made before the last change is known as stale.
//   runRepair(store, planId, sources, { signer, why, now })
//     Works the plan out again: its id must be the one given (else STALE). Then, with a
//     journal beside the records (truth/repair.mjs), in this order: a records file put back
//     whole (the store is closed for it and opened again), the contents put back, the
//     worked-out data built again, the list of parts with no proven copy written (they hold
//     the store read-only until each is signed as lost), the record "repair-run" of the
//     admin written through the door. A run that was cut off is finished by the next run of
//     the same plan. Returns the store that is open at the end (the one handed in, or, when
//     a records file was put back, a new one: the one handed in is closed then).
//
// sources: {
//   backups:  [folders of backups]: each counts only when it passes "backup check"
//   clones:   [folders of other copies of the same store] (another machine's clone): for
//             contents only, each checked by its hash
//   server:   for a clone: { lacks(ids) -> ids the server does not have, refetch(store, ids) }
//   logsCopy: the auditor's copy of the anchors outside the store (the copy of the logs
//             where admin keys do not work): a records file must fit it too
// }
//
// Where a proven copy comes from ("from" of a part):
//   backup / clone   a content whose bytes there hash to its id; for a row, an end of a log
//                    or a line: the whole records file of a backup that fits (recordsFit)
//   server           a content a clone fetches again
//   rebuild          the worked-out data
//   moves            a line that the log "moves" places elsewhere: not done by a repair yet
//                    (writing the map "refs" is the landing step's alone; door/repair.mjs)
//   lost             signed as lost already; nothing to do, verify reports it
//   never            a content that is hidden or purged: never put back
//   unused           a damaged piece that no content uses: the clean-up takes it
//   none             no proven copy: the store stays read-only until it is signed as lost

import fs from 'node:fs';
import path from 'node:path';
import { encode } from '../base/enc.mjs';
import { fail } from '../base/errors.mjs';
import { idFromRaw, idOf, idToBytes, parseId } from '../base/hash.mjs';
import { chunkId, decodeManifest } from '../storage/content.mjs';
import { stageBytes } from '../door/intake.mjs';
import { asideFolder, dropJournal, endsOf, fileHash, putBackContents, putBackRecordsFile, rebuildDerived, repairRun, writeHold, writeJournal } from '../door/repair.mjs';
import { makeRequest } from '../door/request.mjs';
import { ANCHOR_LOG, anchorsOf, checkAnchors, headsOf, readAnchor, readAnchorCopy } from '../truth/anchors.mjs';
import { contentsOf, decodeChange } from '../truth/change.mjs';
import { grayOf } from '../truth/gray.mjs';
import { hiddenNow } from '../truth/hidden-list.mjs';
import { decodeMove, decodeRef } from '../truth/refs.mjs';
import { registerOf } from '../truth/registry.mjs';
import { ASIDE_DIR, REPAIR_FORMAT, damagedRows, isLost, journalOf, partKey, partOfKey, partToPayload, repairRuns } from '../truth/repair.mjs';
import { openStore } from '../truth/store.mjs';
import { readRoot } from '../truth/tree.mjs';
import { replay } from '../truth/verify.mjs';
import { checkBackup } from './backup.mjs';

const PAGE = 500;
const CONTENT_KINDS = ['content', 'piece', 'list'];
const RECORD_KINDS = ['row', 'log-end', 'map'];

function* rowsOf(records, log) {
  for (let after = 0; ; ) {
    const rows = records.range(log, after, PAGE);
    if (!rows.length) return;
    yield* rows;
    after = rows[rows.length - 1].seq;
  }
}

// ── The sources ──────────────────────────────────────────────────────────────

// Opens the sources. Returns { list: [{ kind, where, ok, why?, store? }], outside: anchors
// of the outside copy (bytes), server }. Close with closeSources.
function openSources(store, sources = {}) {
  const list = [];
  const home = path.resolve(store.dir);
  for (const dir of sources.backups || []) {
    const where = path.resolve(dir);
    try {
      if (where === home) throw new Error('it is the folder of the store itself');
      const c = checkBackup(where);
      if (c.store !== store.id) throw new Error('it is a backup of another store');
      list.push({ kind: 'backup', where, ok: true, store: openStore(where, { readOnly: true, immutable: true }) });
    } catch (err) {
      list.push({ kind: 'backup', where, ok: false, why: err.message });
    }
  }
  for (const dir of sources.clones || []) {
    const where = path.resolve(dir);
    let s = null;
    try {
      if (where === home) throw new Error('it is the folder of the store itself');
      s = openStore(where, { readOnly: true, immutable: true });
      if (s.id !== store.id) throw new Error('it is a copy of another store');
      list.push({ kind: 'clone', where, ok: true, store: s });
    } catch (err) {
      if (s) s.close();
      list.push({ kind: 'clone', where, ok: false, why: err.message });
    }
  }
  let outside = [];
  if (sources.logsCopy) {
    try {
      outside = readAnchorCopy(path.resolve(sources.logsCopy));
      list.push({ kind: 'logs-copy', where: path.resolve(sources.logsCopy), ok: true, anchors: outside.length });
    } catch (err) {
      list.push({ kind: 'logs-copy', where: path.resolve(sources.logsCopy), ok: false, why: err.message });
    }
  }
  let server = null;
  if (sources.server) {
    if (store.replica) {
      server = sources.server;
      list.push({ kind: 'server', where: 'the server this clone follows', ok: true });
    } else list.push({ kind: 'server', where: 'the server', ok: false, why: 'this store is no clone: it is the store a server serves, and has no server of its own' });
  }
  return { list, outside, server };
}

function closeSources(opened) {
  for (const s of opened.list) {
    if (s.store) s.store.close();
  }
}

const sourceView = (s) => ({ kind: s.kind, where: s.where, ok: s.ok, why: s.why || null, ...(s.anchors !== undefined ? { anchors: s.anchors } : {}) });

// ── Finding the damage ───────────────────────────────────────────────────────

// The damaged parts of a store: [{ key, kind, id?, log?, row?, map?, what }]. outside: the
// anchors of the outside copy.
function findDamage(store, outside) {
  const parts = [];
  const notes = [];
  const keys = new Set();
  const add = (p) => {
    const key = partKey(p);
    if (keys.has(key)) return;
    keys.add(key);
    parts.push({ key, ...p });
  };
  const records = store.records;

  // 1. Every row of every log: its chain value must follow from the row before it.
  for (const log of records.logs().sort()) {
    for (const row of damagedRows(records, log)) add({ kind: 'row', log, row, what: 'its chain value does not follow from the row before it and its own bytes' });
  }

  // 2. The ends of the logs as the auditor's anchors name them.
  let anchorProblems = [];
  try {
    anchorProblems = checkAnchors(store, outside);
  } catch (err) {
    anchorProblems = [`the anchors could not be checked: ${err.message}`];
  }
  if (anchorProblems.length) {
    const own = anchorsOf(store);
    const ownHex = new Set(own.map((b) => Buffer.from(b).toString('hex')));
    const all = [...own, ...outside.filter((b) => !ownHex.has(Buffer.from(b).toString('hex')))];
    let found = 0;
    for (const bytes of all) {
      let a;
      try {
        a = readAnchor(bytes);
      } catch {
        continue;
      }
      if (a.storeId !== store.id) continue;
      for (const [log, rows, chain] of a.heads) {
        if (rows === 0) continue;
        const row = records.at(log, rows);
        if (row && Buffer.compare(row.chain, chain) === 0) continue;
        found += 1;
        add({ kind: 'log-end', log, row: rows, what: row ? `the log is not what was anchored: a row at or before number ${rows} was changed` : `the log had ${rows} rows when it was anchored and has fewer now: it was cut short` });
      }
    }
    if (!found) for (const p of anchorProblems) notes.push(`anchors: ${p}`);
  }

  // 3. Every stored object of the file store reads back with its hash.
  let v = { bad: [] };
  try {
    v = store.files.verify ? store.files.verify() : { bad: [] };
  } catch (err) {
    notes.push(`the file store could not be read through: ${err.message}`);
  }
  for (const b of v.bad || []) {
    const kind = { f: 'content', k: 'piece', m: 'list' }[b.id[0]];
    if (kind) add({ kind, id: b.id, what: 'its stored bytes do not read back with their hash' });
  }

  // 4. Every content a change names is here (a clone holds only what it fetched).
  if (!store.replica) {
    const looked = new Set();
    for (const row of rowsOf(records, 'changes')) {
      let c;
      try {
        c = decodeChange(row.body);
      } catch {
        continue;
      }
      for (const id of contentsOf(c)) {
        if (looked.has(id)) continue;
        looked.add(id);
        let state = 'absent';
        try {
          state = store.content.state(id);
        } catch {
          state = 'absent';
        }
        if (state === 'present' || grayOf(store, id)) continue;
        add({ kind: 'content', id, what: 'a change names it and it is not in the store' });
      }
    }
  }

  // 5. Every line is where the log "moves" places it.
  const replayed = new Map();
  for (const row of rowsOf(records, 'moves')) {
    let m;
    try {
      m = decodeMove(row.body);
    } catch {
      continue;
    }
    const s = replayed.get(m.ref) || { target: null, moves: 0 };
    replayed.set(m.ref, { target: m.to, moves: s.moves + 1 });
  }
  const named = new Set();
  for (const row of records.keys('refs')) {
    named.add(row.key);
    let ref = null;
    try {
      ref = decodeRef(row.value);
    } catch {
      ref = null;
    }
    const want = replayed.get(row.key);
    if (!ref || !want || want.target !== ref.target || want.moves !== ref.moves) add({ kind: 'map', map: 'refs', key: row.key, what: ref ? 'the line is not where the log "moves" places it' : 'the place of the line is not readable' });
  }
  for (const name of replayed.keys()) if (!named.has(name)) add({ kind: 'map', map: 'refs', key: name, what: 'the log "moves" moves the line, and the map of lines has no place for it' });

  // 6. The worked-out data says what the change records say.
  try {
    const again = replay(store);
    for (const [changeId, root] of again.roots) {
      const kept = readRoot(store.derived, changeId);
      if (kept !== undefined && kept !== root) {
        add({ kind: 'derived', what: 'the worked-out data holds another folder listing than the change records give' });
        break;
      }
    }
  } catch {
    add({ kind: 'derived', what: 'the worked-out data cannot be read' });
  }
  return { parts, notes };
}

// ── Proven copies ────────────────────────────────────────────────────────────

// The contents a damaged object belongs to.
function ownersOf(store, part, manifests) {
  if (part.kind === 'content') return [part.id];
  if (part.kind === 'list') return [idFromRaw('content', parseId(part.id, 'manifest').raw)];
  return manifests().get(part.id) || [];
}

// piece id -> [content ids whose list names it], read once when it is first needed.
function pieceOwners(store) {
  let map = null;
  return () => {
    if (map) return map;
    map = new Map();
    for (const o of store.files.list()) {
      if (!o.id.startsWith('m_')) continue;
      let m;
      try {
        m = decodeManifest(store.files.get(o.id));
      } catch {
        continue;
      }
      const owner = idFromRaw('content', parseId(o.id, 'manifest').raw);
      for (const p of m.pieces) {
        const kid = chunkId(p.raw);
        const list = map.get(kid) || [];
        if (!list.includes(owner)) list.push(owner);
        map.set(kid, list);
      }
    }
    return map;
  };
}

// The first source (backup or clone) that holds the content with bytes that hash to its id.
function copyOf(list, id) {
  for (const s of list) {
    if (!s.ok || !s.store || (s.kind !== 'backup' && s.kind !== 'clone')) continue;
    try {
      if (s.store.content.state(id) !== 'present') continue;
      const bytes = s.store.content.get(id);
      if (bytes && idOf('content', bytes) === id) return s;
    } catch {
      // that copy is damaged too: it does not count
    }
  }
  return null;
}

// The anchors of the store whose rows are not damaged themselves (bytes).
function goodAnchors(store, damaged) {
  const out = [];
  for (const row of rowsOf(store.records, ANCHOR_LOG)) if (!damaged.has(`row:${ANCHOR_LOG}:${row.seq}`)) out.push(Buffer.from(row.body));
  return out;
}

// Does the records file of `copy` (a backup that passed "backup check") fit the store, so
// that it may be put in the place of the store's records whole? null when it fits, else why
// not. It fits when: it is of the built-in backend; every row of it checks (its chain); it
// holds at least every row of every log the store holds; every row that checks in the store
// is the same bytes in the copy; and it fits every anchor of the store and of the outside
// copy (signed by the auditor of its time).
function recordsFit(store, copy, damaged, outside) {
  if (store.records.info().backend !== 'sqlite' || copy.records.info().backend !== 'sqlite') return 'a records file is put back whole only for the built-in backend (sqlite)';
  for (const log of copy.records.logs()) if (damagedRows(copy.records, log, 1).length) return `the log "${log}" of the copy does not check`;
  for (const log of store.records.logs()) {
    const lh = store.records.head(log).seq;
    const ch = copy.records.head(log).seq;
    if (ch < lh) return `the copy holds ${ch} rows of the log "${log}" and the store ${lh}: it does not hold every row the store holds`;
    for (let after = 0; after < lh; ) {
      const a = store.records.range(log, after, PAGE);
      if (!a.length) break;
      const b = copy.records.range(log, after, PAGE);
      for (let i = 0; i < a.length; i += 1) {
        const r = a[i];
        if (damaged.has(`row:${log}:${r.seq}`)) continue;
        const c = b[i] && b[i].seq === r.seq ? b[i] : copy.records.at(log, r.seq);
        if (!c || c.key !== r.key || Buffer.compare(c.body, r.body) !== 0) return `row ${r.seq} of the log "${log}" checks in the store and is not the same in the copy`;
      }
      after = a[a.length - 1].seq;
    }
  }
  let problems;
  try {
    problems = checkAnchors(copy, [...goodAnchors(store, damaged), ...outside]);
  } catch (err) {
    problems = [err.message];
  }
  if (problems.length) return `the copy does not fit the anchors: ${problems[0]}`;
  return null;
}

// ── Left-overs of a write that was cut off ─────────────────────

function leftoversOf(dir) {
  const out = [];
  const j = journalOf(dir);
  if (j) out.push({ what: 'journal', says: `a repair of the plan ${j.plan || '(unreadable)'} was cut off at the step "${j.state || '?'}": run "orchard repair ${j.plan || 'PLAN'} --yes" with the same sources to finish it` });
  if (fs.existsSync(path.join(dir, 'records.sqlite.repair-tmp'))) out.push({ what: 'records-copy', says: 'a copy of a records file that a repair was putting in place is still there (records.sqlite.repair-tmp); the repair that was cut off takes it in or away' });
  const aside = path.join(dir, ASIDE_DIR);
  if (fs.existsSync(aside)) {
    const n = fs.readdirSync(aside).length;
    if (n) out.push({ what: 'set-aside', says: `${n} sets of damaged bytes are set aside in ${aside}` });
  }
  return out;
}

// ── The plan ─────────────────────────────────────────────────────────────────

function planIdOf(store, parts, ends) {
  const list = parts.map((p) => [p.key, p.from, p.source || '']);
  return idOf('record', encode([REPAIR_FORMAT, 'repair-plan', idToBytes(store.id, 'record'), list, ends]));
}

// The plan, worked out with sources already open.
function planWith(store, opened, now) {
  const { parts, notes } = findDamage(store, opened.outside);
  const hidden = new Set(hiddenNow(store).ids);
  const isHidden = (id) => hidden.has(id) || Boolean(grayOf(store, id));
  const manifests = pieceOwners(store);
  const copies = opened.list.filter((s) => s.ok && s.store);

  // The records file: one for all the damaged rows, ends of logs and lines.
  const damagedRowKeys = new Set(parts.filter((p) => p.kind === 'row').map((p) => p.key));
  let records = null;
  const refused = [];
  if (parts.some((p) => RECORD_KINDS.includes(p.kind)) && !store.replica) {
    for (const s of copies.filter((c) => c.kind === 'backup')) {
      const why = recordsFit(store, s.store, damagedRowKeys, opened.outside);
      if (why) {
        refused.push(`the records of the backup in ${s.where} do not fit: ${why}`);
        continue;
      }
      records = { from: s.where, ...fileHash(path.join(s.where, 'records.sqlite')) };
      break;
    }
  }

  for (const p of parts) {
    p.source = null;
    p.item = null;
    p.can = false;
    p.aside = null;
    if (CONTENT_KINDS.includes(p.kind)) {
      const owners = ownersOf(store, p, manifests);
      const open = owners.filter((id) => !isHidden(id));
      if (!owners.length) p.from = 'unused';
      else if (!open.length) p.from = 'never';
      else {
        let got = null;
        for (const id of open) {
          const s = copyOf(copies, id);
          if (s) {
            got = { from: s.kind, source: s.where, item: id };
            break;
          }
        }
        if (!got && opened.server) {
          let lacking = open;
          try {
            lacking = opened.server.lacks(open);
          } catch (err) {
            notes.push(`the server could not be asked: ${err.message}`);
          }
          const there = open.find((id) => !lacking.includes(id));
          if (there) got = { from: 'server', source: 'server', item: there };
        }
        if (got) Object.assign(p, got, { can: true, aside: p.what.startsWith('a change names') ? null : 'the pack files that hold its damaged bytes, copied whole' });
        else if (store.replica) {
          // A clone fetches its copy again from its server; it never holds itself.
          p.from = 'server';
          p.what += opened.server ? '; the server does not have it' : '; give --from-server to fetch it again from the server';
        } else p.from = isLost(store, p.key) ? 'lost' : 'none';
      }
    } else if (RECORD_KINDS.includes(p.kind)) {
      if (store.replica) {
        p.from = 'server';
        p.what += '; a clone takes its records only from its server: make a new clone (orchard clone), this repair does not';
      } else if (records) Object.assign(p, { from: 'backup', source: records.from, can: true, aside: 'the damaged records file, whole' });
      else if (p.kind === 'map') p.from = 'moves';
      else p.from = isLost(store, p.key) ? 'lost' : 'none';
    } else {
      Object.assign(p, { from: 'rebuild', can: true });
    }
  }
  const ends = headsOf(store);
  const id = planIdOf(store, parts, ends);
  const held = parts.filter((p) => p.from === 'none').map((p) => p.key);
  const leftovers = leftoversOf(store.dir);
  const says = [];
  if (!parts.length) says.push('Nothing is damaged: every row of every log checks, every stored object reads back with its hash, every line is where its moves place it, and the worked-out data says what the records say.');
  else {
    const n = (from) => parts.filter((p) => p.from === from).length;
    says.push(`${parts.length} damaged parts. A repair of this plan puts back ${parts.filter((p) => p.can && p.kind !== 'derived').length} of them from proven copies${n('rebuild') ? ' and builds the worked-out data again' : ''}.`);
    if (records) says.push(`The records file is put back whole from the backup in ${records.from}: it holds every row of the store, its rows check, and it fits every anchor. The damaged file is set aside.`);
    if (held.length) says.push(`${held.length} parts have no proven copy. After the repair the store stays read-only until each is signed as lost by two different admins (orchard repair lost; with the owner as the only admin, by the owner alone).`);
    if (n('lost')) says.push(`${n('lost')} parts were signed as lost already; they stay reported.`);
    if (n('never')) says.push(`${n('never')} parts belong to content that is hidden or purged: they are never put back.`);
    if (n('moves')) says.push(`${n('moves')} lines are not where the log "moves" places them; a repair works them out again only with a records file that fits (writing a line is the landing step's alone).`);
    if (n('server') && store.replica && parts.some((p) => p.from === 'server' && RECORD_KINDS.includes(p.kind))) says.push('The records of this clone do not check: make a new clone of the server.');
  }
  for (const r of refused) notes.push(r);
  if (leftovers.length) says.push(`Left-overs of a write that was cut off: ${leftovers.map((l) => l.says).join('; ')}.`);
  says.push(`The id of this plan is ${id}. It holds while nothing changes in the store; run it with: orchard repair ${id} --yes (with the same sources).`);
  return {
    id,
    store: store.id,
    at: now,
    ends: ends.map(([log, rows, chain]) => [log, rows, Buffer.from(chain).toString('hex')]),
    parts: parts.map((p) => ({ key: p.key, kind: p.kind, id: p.id ?? null, log: p.log ?? null, row: p.row ?? null, map: p.map ?? null, line: p.kind === 'map' ? p.key.slice('map:refs:'.length) : null, what: p.what, from: p.from, source: p.source, item: p.item, can: p.can, aside: p.aside })),
    records,
    held,
    sources: opened.list.map(sourceView),
    leftovers,
    notes,
    says,
  };
}

// The plan of a repair. Changes nothing.
export function repairPlan(store, sources = {}, now = Date.now()) {
  const opened = openSources(store, sources);
  try {
    return planWith(store, opened, now);
  } finally {
    closeSources(opened);
  }
}

// ── The repair ───────────────────────────────────────────────────────────────

// May this key run a repair? One admin (or the owner). A clone only fetches
// its own copies again and writes nothing on the server: any of its keys may.
function mayRun(store, recordsFrom, signer) {
  if (!signer) fail('USAGE', 'a repair is signed: say which key (--key NAME)');
  if (store.replica) return;
  let register;
  try {
    register = registerOf(store);
  } catch (err) {
    // The key register of the store itself does not read: the one of the proven copy says.
    if (!recordsFrom) throw err;
    const copy = openStore(recordsFrom, { readOnly: true, immutable: true });
    try {
      register = registerOf(copy);
    } finally {
      copy.close();
    }
  }
  const k = register.get(signer.keyId);
  if (!k || k.revoked || k.kind !== 'person' || !(k.roles.includes('admin') || k.id === register.owner)) fail('NOT_ALLOWED', 'a repair is run by one admin, with their own key');
}

const STEPS = ['begun', 'records-in', 'contents-done', 'done'];
const reached = (j, step) => STEPS.indexOf(j.state) >= STEPS.indexOf(step);

// Runs the plan planId. opts: { signer, why: the typed reason, now }.
// Returns { plan, put: { contents, records, derived }, held, passed, aside, id (of the record),
// alerts, says, store }.
export function runRepair(store, planId, sources = {}, { signer = null, why = '', now = Date.now() } = {}) {
  const dir = store.dir;
  if (!store.replica && (typeof why !== 'string' || [...why.trim()].length < 8)) fail('NEEDS_REASON', 'a repair needs a typed reason, in at least 8 characters (--why)');
  let open = store;
  let j = journalOf(dir);
  if (j) {
    if (j.unreadable || j.plan !== planId) fail('BUSY', `a repair of the plan ${j.plan || '(unreadable)'} was cut off: finish it first with "orchard repair ${j.plan || 'PLAN'} --yes" and the same sources`);
    mayRun(store, j.records ? j.records.from : null, signer);
  } else {
    const opened = openSources(store, sources);
    let plan;
    try {
      plan = planWith(store, opened, now);
    } finally {
      closeSources(opened);
    }
    if (plan.id !== planId) fail('STALE', 'the store changed since this plan was made, or the sources are not the same: a plan made before the last change is refused. Make a new plan (orchard repair plan) and run that one');
    const work = plan.parts.filter((p) => p.can);
    if (!work.length && !plan.held.length) fail('USAGE', 'this plan holds nothing a repair can do');
    mayRun(store, plan.records ? plan.records.from : null, signer);
    const items = new Map();
    for (const p of work) if (CONTENT_KINDS.includes(p.kind) && !items.has(p.item)) items.set(p.item, { id: p.item, from: p.from, source: p.source });
    j = {
      plan: planId,
      state: 'begun',
      at: now,
      aside: asideFolder(dir, now, `plan-${planId}`),
      records: plan.records,
      contents: [...items.values()],
      derived: work.some((p) => p.kind === 'derived'),
      parts: work.map((p) => p.key),
      held: plan.held,
      from: [...new Set(work.map((p) => p.from))],
    };
    writeJournal(dir, j);
  }
  const step = (state, more = {}) => {
    j = { ...j, ...more, state };
    writeJournal(dir, j);
  };
  try {
    // 1. A records file, whole (the store is closed for it).
    if (j.records && !reached(j, 'records-in')) {
      open.close();
      putBackRecordsFile(dir, path.join(j.records.from, 'records.sqlite'), j.aside, { size: j.records.size, sha256: j.records.sha256 });
      // The worked-out data was worked out from the damaged records: it is built again.
      for (const name of ['derived.sqlite', 'derived.sqlite-wal', 'derived.sqlite-shm']) fs.rmSync(path.join(dir, name), { force: true });
      step('records-in');
      open = openStore(dir, { repairing: true });
      if (open.readOnly) fail('DAMAGED', `the store does not open for writing after its records were put back: ${(open.damaged || ['it is read-only'])[0]}. The damaged records are set aside in ${j.aside}`);
    }
    // 2. The contents.
    let put = [];
    let passed = [];
    let aside = null;
    if (!reached(j, 'contents-done')) {
      const local = j.contents.filter((c) => c.from === 'backup' || c.from === 'clone');
      if (local.length) {
        const copies = new Map();
        try {
          const copyStore = (where) => {
            if (!copies.has(where)) copies.set(where, openStore(where, { readOnly: true, immutable: true }));
            return copies.get(where);
          };
          const items = local.map((c) => ({ id: c.id, read: () => copyStore(c.source).content.get(c.id) }));
          const r = putBackContents(open, items, { folder: path.join(j.aside, 'contents'), again: true });
          put = r.put;
          passed = r.passed;
          aside = r.aside;
        } finally {
          for (const s of copies.values()) s.close();
        }
      }
      const fromServer = j.contents.filter((c) => c.from === 'server');
      if (fromServer.length) {
        if (!sources.server) fail('USAGE', 'this repair fetches contents again from the server: give --from-server');
        const r = sources.server.refetch(open, fromServer.map((c) => c.id));
        put = [...put, ...(r.ids || [])];
        if (r.stuck && r.stuck.length) fail('DAMAGED', `the damaged bytes of ${r.stuck[0].id} could not be taken out (${r.stuck[0].why}); make a new clone`);
        if (r.folder) aside = r.folder;
      }
      step('contents-done');
    }
    // 3. The worked-out data (deleted already when a records file was put back).
    if (j.derived && !j.records) rebuildDerived(open);
    // 4. The parts with no proven copy hold the store until each is signed as lost.
    writeHold(dir, j.plan, j.held || []);
    // 5. The record of the admin (never on a clone: it writes nothing on the server).
    let answer = null;
    // (A run that was cut off after its record was written does not write it twice.)
    const recorded = repairRuns(open).find((r) => r.plan === j.plan);
    if (recorded) answer = { id: recorded.id, alerts: [] };
    else if (!open.replica) {
      const staged = stageBytes(open, Buffer.from(why.trim(), 'utf8'), { path: '(the reason of the repair)', now, who: signer.keyId });
      if (staged.held) fail(staged.held === 'hidden-content' ? 'HIDDEN_CONTENT' : 'SECRET', `the reason of the repair was not taken (${staged.held}); say it in other words`);
      if (staged.masked && staged.masked.length) fail('SECRET', 'the reason of the repair holds a secret-looking value; write it without the secret');
      open.flush();
      step('done', { endsAfter: endsOf(open) });
      const request = makeRequest([signer], 'repair-run', open.id, { plan: idToBytes(j.plan, 'record'), parts: j.parts.map((k) => partToPayload(partOfKey(k))), why: idToBytes(staged.id, 'content'), at: now });
      answer = repairRun(open, request, now);
    }
    dropJournal(dir);
    const says = [`The repair of the plan ${j.plan} is done${answer ? ` (record ${answer.id})` : ''}: ${put.length} contents put back${j.records ? ', the records file put back whole' : ''}${j.derived ? ', the worked-out data built again' : ''}.`];
    if (j.records) says.push(`The damaged records file is set aside in ${j.aside}. Run "orchard audit check" and ask the auditor for a new anchor.`);
    if (aside) says.push(`The damaged bytes are set aside in ${aside}.`);
    if ((j.held || []).length) says.push(`${j.held.length} parts have no proven copy: the store stays read-only until each is signed as lost (orchard repair lost PART --why … --also KEY).`);
    return { plan: j.plan, put: { contents: put, records: Boolean(j.records), derived: Boolean(j.derived) }, passed, held: j.held || [], aside: j.records ? j.aside : aside, id: answer ? answer.id : null, alerts: answer ? answer.alerts : [], says, store: open };
  } catch (err) {
    if (open !== store) open.close();
    throw err;
  }
}
