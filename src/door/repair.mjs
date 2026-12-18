// The repair after damage: the acts, and the door functions that put
// things back. The plan, and the order of the steps of a repair, are in upkeep/repair.mjs;
// what the log "repair" says, the names of the parts and the files of a repair are in
// truth/repair.mjs.
//
// Acts (log "repair"; each on the short list of the admin log):
//   repair-run   { plan, parts, why }   one admin carried out the repair plan "plan" (r_…);
//                parts: the parts it put back or built again ({ kind, id | log, row | map,
//                key }); why: the id of the typed reason. Refused without a plan, and with a
//                plan made before the last change: the repair of that plan must be finished on
//                this machine (its journal says "done") and the ends of every log must be the
//                ends the journal took when the work was done. An alert to the owner and the
//                auditor when a records file (and so a signed record or a log row) was put back.
//   repair-lost  { part, why }   a part the last repair found damaged with no proven copy is
//                signed as lost: by two different admins; with the owner as the only admin
//                (fewer than two admins, as truth/registry.mjs judges the bootstrap), by the
//                owner alone, which is the one act of two admins that the weaker mode allows
//                (point 7 below; the health report says so). Always an alert to the owner and
//                the auditor.
//
// The points that say who may do something or what is refused, each with the code
// that holds it:
//   1  "repair plan" changes nothing, names each part by id and kind, never its content, with
//      where a proven copy would come from and what would be set aside; anyone who may run
//      verify runs it:  repairPlan (upkeep/repair.mjs; it opens the store read-only), the row
//      "repair plan" (front/commands/repair.mjs, who: anyone)
//   2  "repair PLAN" is run by one admin and does only what that plan lists; a plan made
//      before the last change is refused:  runRepair (plan id worked out again and compared,
//      mayRun), repair-run (journal of that plan "done", ends of the logs now = the ends the
//      journal took, one signer who is an admin or the owner)
//   3  what a repair may do: put back a content whose hash is exactly the same
//      (putBackContents: the hash is checked first, the file store's own putBytes refuses
//      other bytes as well); put back a signed record or a log row from a byte-for-byte copy
//      whose signatures check and that fits the chain and the anchors (putBackRecordsFile:
//      the whole records file of a backup that passes "backup check", that holds every row
//      the store holds, byte for byte where the store's row checks, and that fits every
//      anchor: recordsFit in upkeep/repair.mjs); build worked-out data again
//      (rebuildDerived; after a records file was put back, derived.sqlite is deleted)
//   4  never edit, invent or sign again a record or a log row; never change a hash to fit;
//      never write over a part that checks as good; never put back hidden or purged content:
//      nothing here appends to a log but the two acts; a log row is never written, only a
//      whole records file is put back (see "What a repair cannot do" below);
//      putBackContents refuses a content that checks as good (EXISTS) and a content that
//      grayOf or the hidden list names (HIDDEN_CONTENT), whatever source it comes from
//   5  copies come from a backup that passes "backup check", the server, another machine,
//      the copy of the logs where admin keys do not work; a copy counts only when its hash
//      or signature checks:  openSources and copyOf in upkeep/repair.mjs; refetch in
//      server/clone.mjs (only bytes that hash right are put)
//   6  damaged bytes are not deleted, they are set aside:  setAsidePacks (the pack files
//      that held them, copied whole into <store>/damaged/<time>-<part> before anything is
//      taken out), putBackRecordsFile (the damaged records file is moved there whole).
//      (There is no clean-up of the folder "damaged" after 90 days here: the clean-up of
//      door/cleanup.mjs does not take it.)
//   7  while a part is damaged with no proven copy, the store is read-only; two admins (the
//      owner alone when the owner is the only admin) sign it as lost; then it opens for
//      writing again, a read of it gives DAMAGED, verify reports it every time:  writeHold
//      (hold.json, by runRepair), pendingHold (truth/repair.mjs) read by openStore
//      (truth/store.mjs), repair-lost (whoSigns), lostContent in truth/store.mjs,
//      checkStore (upkeep/verify.mjs: "known lost"), healthReport (upkeep/health.mjs)
//   8  a write cut off in the middle is finished or undone at the next start:  writeWhole
//      (a new file, flushed, then renamed), the journal (writeJournal; runRepair finishes the
//      plan of a journal that is there; while it is there the store opens read-only), the
//      plan lists the left-overs (leftoversOf in upkeep/repair.mjs)
//   9  on another machine a copy that fails a check is set aside and fetched again from the
//      server, and nothing is written to the server:  setAsideBad, refetch
//      (server/clone.mjs: asks only); repair-lost and repair-run are refused on a clone
//   10 every repair is a row of the admin log (the plan, what was put back, from where, who
//      ran it); an alert to the owner and the auditor when a signed record or a log row was
//      put back, or a part was signed as lost:  repair-run (admin 'repair', about, alert
//      'repair-records'), repair-lost (admin 'repair-lost', alert 'part-lost')
//   11 the next step of DAMAGED and BAD_ENCODING is "Run 'orchard repair plan'":
//      base/errors.mjs
//
// What a repair cannot do, as written (point 3 and the records contract):
//   A log only appends: the records contract has no way to put one row back in its place,
//   and the door never writes a log row other than by appending. So a damaged row is never
//   put back by itself. The careful way is built instead: the damaged records file is set
//   aside whole and a byte-for-byte copy is put in its place, as one file, and only when
//   that copy holds every row the store holds (so a backup made before the newest row of
//   any log, the access log included, does not fit, and the part stays without a proven
//   copy), its rows check, the rows that check in the store are the same bytes in it, and
//   it fits every anchor of the store and of the auditor's outside copy. The copy of the
//   logs where admin keys do not work (the anchors file, truth/anchors.mjs) holds the
//   signed ends of the logs, not the rows: it proves a copy, it is no copy itself.
//   A line (the map "refs") is not a signed record (truth/lines.mjs). A repair may only work
//   the map out again from the log "moves", never invent a place. Writing the map is the
//   landing step's alone (truth/landing-pass.mjs), so a damaged line is put back here only
//   with a whole records file that fits; working it out from the moves needs a function of
//   the landing step that is not built yet (see the build record).

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { idOf } from '../base/hash.mjs';
import { chunkId, manifestId } from '../storage/content.mjs';
import { headsOf } from '../truth/anchors.mjs';
import { grayOf } from '../truth/gray.mjs';
import { hiddenNow } from '../truth/hidden-list.mjs';
import { idOut } from '../truth/ledger.mjs';
import { derivedWriterOf, removerOf } from '../truth/record-writer.mjs';
import { ASIDE_DIR, REPAIR_FORMAT, holdFileOf, holdOf, isLost, journalFileOf, journalOf, partFromPayload, partKey } from '../truth/repair.mjs';
import { defineAct } from './acts.mjs';
import { writable } from './door.mjs';

const TO_TOP = Object.freeze(['owner', 'auditor']);
const PACK_RE = /^p\d{6}\.pack$/;

// ── Files written whole ──────────────────────────────────────────────────────

function syncDir(dir) {
  let fd = null;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch {
    // a folder cannot be flushed on every system; the rename is what makes a file whole
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

// Writes a file as a whole: a new file, flushed, then renamed into place. A writer killed at
// any step leaves the old file or the new one, never a part of one.
export function writeWhole(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}-new`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  syncDir(path.dirname(file));
}

// Copies a file as a whole (the same way), and flushes the copy.
export function copyWhole(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const tmp = `${to}.${process.pid}-new`;
  fs.rmSync(tmp, { force: true });
  fs.copyFileSync(from, tmp, fs.constants.COPYFILE_EXCL);
  const fd = fs.openSync(tmp, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, to);
  syncDir(path.dirname(to));
}

// { size, sha256 } of a file, read in blocks.
export function fileHash(file) {
  const h = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  let size = 0;
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      h.update(buf.subarray(0, n));
      size += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return { size, sha256: h.digest('hex') };
}

const sameFile = (file, want) => {
  if (!fs.existsSync(file)) return false;
  const h = fileHash(file);
  return h.size === want.size && h.sha256 === want.sha256;
};

// ── The journal and the hold ─────────────────────────────────────────────────

export function writeJournal(dir, journal) {
  writeWhole(journalFileOf(dir), `${JSON.stringify({ format: REPAIR_FORMAT, ...journal }, null, 1)}\n`);
}

export function dropJournal(dir) {
  fs.rmSync(journalFileOf(dir), { force: true });
  syncDir(path.dirname(journalFileOf(dir)));
}

// The parts found damaged with no proven copy (part keys). None: the hold is taken away.
export function writeHold(dir, plan, keys) {
  if (!keys.length) {
    fs.rmSync(holdFileOf(dir), { force: true });
    return;
  }
  writeWhole(holdFileOf(dir), `${JSON.stringify({ format: REPAIR_FORMAT, plan, parts: [...keys].sort() }, null, 1)}\n`);
}

// The folder that damaged bytes are set aside in: <store>/damaged/<time>-<part>.
export function asideFolder(dir, now, what) {
  const name = `${now}-${String(what).replace(/[^A-Za-z0-9_.-]+/g, '-').slice(0, 120)}`;
  return path.join(dir, ASIDE_DIR, name);
}

// ── Setting damaged bytes aside ──────────────────────────────────────────────

// Copies the pack files of the file store (and its list of removed objects), whole, into a
// new folder (the one named, or, when that holds something already, the next free one: a
// set of damaged bytes set aside before is never written over). Returns { names, folder }.
// Only the built-in file store keeps its objects in pack files: for another, the damaged
// bytes could not be set aside, so nothing is taken out.
export function setAsidePacks(store, folder) {
  if (store.files.info().backend !== 'packs') fail('USAGE', `this store keeps its contents in "${store.files.info().backend}": the damaged bytes can be set aside only for the built-in file store (packs). Repair it with the tools of that storage system`);
  const from = path.join(store.dir, 'files', 'packs');
  const names = fs.existsSync(from) ? fs.readdirSync(from).filter((n) => PACK_RE.test(n) || n === 'removed.list').sort() : [];
  let to = folder;
  for (let n = 2; fs.existsSync(to) && fs.readdirSync(to).length; n += 1) to = `${folder}-${n}`;
  fs.mkdirSync(to, { recursive: true });
  for (const name of names) copyWhole(path.join(from, name), path.join(to, name));
  return { names, folder: to };
}

// After the damaged objects were taken out: the copies of the packs that are byte for byte
// the same as the pack is now hold nothing that was taken out, and are not kept twice.
function dropUnchanged(store, folder, names) {
  const from = path.join(store.dir, 'files', 'packs');
  for (const name of names) {
    const copy = path.join(folder, name);
    const live = path.join(from, name);
    if (fs.existsSync(live) && sameFile(copy, fileHash(live))) fs.rmSync(copy, { force: true });
  }
  try {
    if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
  } catch {
    // kept: it holds what was taken out
  }
}

// The objects of a content that are here and do not read back (f_, k_, m_ ids). A content
// that is not here, or only partly here (a clone holds what it fetched), has none.
export function badObjectsOf(store, id) {
  const reads = (oid) => {
    try {
      store.files.get(oid);
      return true;
    } catch {
      return false;
    }
  };
  if (store.files.has(id)) return reads(id) ? [] : [id];
  const mid = manifestId(id);
  if (!store.files.has(mid)) return [];
  let m;
  try {
    m = store.content.manifestOf(id);
  } catch {
    return [mid];
  }
  if (!m) return [mid];
  const out = [];
  let all = true;
  for (const p of m.pieces) {
    const kid = chunkId(p.raw);
    if (!store.files.has(kid)) all = false;
    else if (!reads(kid) || store.files.sizeOf(kid) !== p.len) out.push(kid);
  }
  if (out.length || !all) return out;
  // Every piece reads: then the whole must hash to its id, or the list is wrong.
  try {
    store.content.read(id, () => {});
  } catch {
    out.push(mid);
  }
  return out;
}

function refuseHidden(store, id) {
  if (grayOf(store, id) || hiddenNow(store).ids.includes(id)) fail('HIDDEN_CONTENT', `the content ${id} was hidden or purged in this store: a repair never puts it back, also not from a backup or another machine`);
}

// Takes the damaged objects of contents out of the file store (their packs were set aside
// first). list: [{ id, bad: Set of object ids }]. An object stored as a small difference
// from a damaged one is damaged too and must go first, so this takes several rounds.
// A damaged list of pieces is not taken out: putBytes replaces a wrong list by itself.
// Returns the entries that could not be taken out: [{ id, why }].
function takeOut(store, list) {
  const remover = removerOf(store);
  const stuck = [];
  let left = [];
  for (const t of list) {
    const mid = manifestId(t.id);
    const pieces = [...t.bad].filter((o) => o.startsWith('k_'));
    if (t.bad.has(mid) && pieces.length) stuck.push({ id: t.id, why: 'its list of pieces and some of its pieces are damaged; the file store cannot take them out one by one' });
    else if (!t.bad.has(mid) || t.bad.has(t.id)) left.push(t);
  }
  for (let round = 0; left.length && round < 16; round += 1) {
    const next = [];
    for (const t of left) {
      try {
        remover.remove(t.id, (piece) => !t.bad.has(piece));
      } catch (err) {
        next.push({ ...t, why: err.message });
      }
    }
    if (next.length === left.length) {
      left = next;
      break;
    }
    left = next;
  }
  for (const t of left) stuck.push({ id: t.id, why: t.why || 'the file store did not take it out' });
  return stuck;
}

// ── Putting contents back ────────────────────────────────────────────────────

// Puts back contents from proven copies. items: [{ id: content id, read(): its bytes from
// the copy }]. opts: { folder: where the damaged bytes are set aside, again: true on the
// second run of a repair that was cut off (a content that checks as good is then passed) }.
// Every item is checked before anything is touched: the bytes of the copy hash to the id,
// the content is not hidden or purged, and it is damaged or missing here. Returns { put,
// passed, aside }.
export function putBackContents(store, items, { folder, again = false } = {}) {
  writable(store);
  const remover = removerOf(store);
  const todo = [];
  const passed = [];
  for (const item of items) {
    const bytes = item.read();
    if (!bytes || idOf('content', bytes) !== item.id) fail('BAD_ID', `the copy of ${item.id} does not hash to its id: a replacement whose hash differs is refused`);
    refuseHidden(store, item.id);
    const bad = badObjectsOf(store, item.id);
    const missing = store.content.state(item.id) !== 'present';
    if (!bad.length && !missing) {
      if (again) {
        passed.push(item.id);
        continue;
      }
      fail('EXISTS', `the content ${item.id} checks as good here: a repair never writes over it`);
    }
    todo.push({ ...item, bad: new Set(bad) });
  }
  let aside = null;
  const damaged = todo.filter((t) => t.bad.size);
  if (damaged.length) {
    const set = setAsidePacks(store, folder);
    aside = set.folder;
    const stuck = takeOut(store, damaged);
    dropUnchanged(store, set.folder, set.names);
    if (stuck.length) fail('DAMAGED', `the damaged bytes of ${stuck[0].id} could not be taken out by the file store (${stuck[0].why}); they are set aside in ${set.folder}. Restore the store from a backup that checks`);
  }
  for (const t of todo) {
    const bytes = t.read();
    if (!bytes || idOf('content', bytes) !== t.id) fail('BAD_ID', `the copy of ${t.id} changed while it was read: nothing more was put back`);
    if (remover.putBytes(bytes) !== t.id) fail('FAULT', `the file store stored the copy of ${t.id} under another id`);
  }
  remover.flush();
  for (const t of todo) {
    if (store.content.state(t.id) !== 'present' || badObjectsOf(store, t.id).length) fail('DAMAGED', `the content ${t.id} does not read back with the right hash after it was put back`);
  }
  return { put: todo.map((t) => t.id), passed, aside };
}

// A clone (point 9): the contents of `ids` whose bytes here fail their check are set
// aside and taken out, so that they can be fetched again from the server. Hidden content is
// passed over. Returns { ids: taken out, stuck: [{ id, why }], folder }.
export function setAsideBad(store, ids, now) {
  const list = [];
  for (const id of new Set(ids)) {
    if (grayOf(store, id)) continue;
    const bad = badObjectsOf(store, id);
    if (bad.length) list.push({ id, bad: new Set(bad) });
  }
  if (!list.length) return { ids: [], stuck: [], folder: null };
  const set = setAsidePacks(store, asideFolder(store.dir, now, list.length === 1 ? `content-${list[0].id}` : `contents-${list.length}`));
  const stuck = takeOut(store, list);
  dropUnchanged(store, set.folder, set.names);
  const gone = new Set(stuck.map((s) => s.id));
  return { ids: list.map((t) => t.id).filter((id) => !gone.has(id)), stuck, folder: set.folder };
}

// ── Worked-out data, built again ─────────────────────────────────────────────

// Empties the derived store (folder listings, roots, scan marks): everything in it is worked
// out again from the truth when it is asked for. Its layout mark stays.
export function rebuildDerived(store) {
  const d = derivedWriterOf(store);
  let rows = 0;
  d.transaction(() => {
    for (const map of d.maps()) {
      if (map === 'meta') continue;
      for (let round = 0; round < 100000; round += 1) {
        const batch = d.keys(map, '', 5000);
        if (!batch.length) break;
        for (const r of batch) d.del(map, r.key);
        rows += batch.length;
      }
    }
  });
  return { rows };
}

// ── A records file put back whole ────────────────────────────────────────────

const RECORDS_FILES = ['records.sqlite', 'records.sqlite-wal', 'records.sqlite-shm', 'records.sqlite-journal'];

// Puts the records file `from` (a byte-for-byte copy, want: { size, sha256 }) in the place
// of the records of the store in `dir`, which must be closed. The damaged file (with its
// write-ahead file) is moved whole into `folder`. Every step can be taken again: a run that
// was cut off is finished by the next one. Returns { put: true } or { put: false } when the
// copy was in place already.
export function putBackRecordsFile(dir, from, folder, want) {
  const live = path.join(dir, 'records.sqlite');
  const tmp = `${live}.repair-tmp`;
  if (sameFile(live, want) && !fs.existsSync(`${live}-wal`)) {
    fs.rmSync(tmp, { force: true });
    return { put: false };
  }
  const marks = path.join(dir, 'open');
  const names = fs.existsSync(marks) ? fs.readdirSync(marks, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name) : [];
  for (const name of names) {
    const pid = Number(name.split('-')[0]);
    if (pid && pid !== process.pid && alive(pid)) fail('BUSY', 'another program has the store open for writing (a server, or another command): stop it first. The records are put back only while nobody writes');
  }
  if (!sameFile(tmp, want)) {
    fs.rmSync(tmp, { force: true });
    copyWhole(from, tmp);
    if (!sameFile(tmp, want)) {
      fs.rmSync(tmp, { force: true });
      fail('DAMAGED', `the records file of the copy in ${from} is not what the plan checked (it changed): nothing was put back. Make a new plan`);
    }
  }
  fs.mkdirSync(folder, { recursive: true });
  for (const name of RECORDS_FILES) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) continue;
    let to = path.join(folder, name);
    for (let n = 1; fs.existsSync(to); n += 1) to = path.join(folder, `${name}.${n}`);
    fs.renameSync(file, to);
  }
  syncDir(folder);
  fs.renameSync(tmp, live);
  syncDir(dir);
  return { put: true };
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// ── The acts ─────────────────────────────────────────────────────────────────

// The ends of every log as a journal keeps them: [[log, rows, chain in hex]].
export const endsOf = (store) => headsOf(store).map(([log, rows, chain]) => [log, rows, Buffer.from(chain).toString('hex')]);

// A typed reason, at least as long as the rule book asks.
function reasonOf(ctx, bytes, what) {
  if (!(bytes instanceof Uint8Array)) fail('NEEDS_REASON', `${what} is needed`);
  const id = ctx.contentId(bytes, what);
  const min = Number.isSafeInteger(ctx.rules['reason.min_chars']) ? Math.max(3, Math.min(ctx.rules['reason.min_chars'], 200)) : 8;
  if ([...(ctx.textOf(id) || '').trim()].length < min) fail('NEEDS_REASON', `${what} is needed, in at least ${min} characters`);
  return id;
}

const noClone = (store, what) => {
  if (store.replica) fail('NOT_ALLOWED', `${what} is written where the store lies (on the server), never by a clone`);
};

// repair-run (points 2 and 10).
export const repairRun = defineAct('repair-run', {
  log: 'repair',
  fields: ['plan', 'parts', 'why'],
  admin: 'repair',
  run(ctx) {
    const { store, payload, who, register } = ctx;
    noClone(store, 'the record of a repair');
    if (ctx.signers.length !== 1) fail('NOT_ALLOWED', 'a repair is run and signed by one admin alone');
    if (!(who.roles.includes('admin') || who.id === register.owner)) fail('NOT_ALLOWED', 'a repair is run by an admin');
    const plan = idOut(payload.plan, 'record', 'the plan of a repair');
    if (!Array.isArray(payload.parts) || payload.parts.length > 1000) fail('USAGE', 'a repair names the parts it carried out (at most 1000)');
    const parts = payload.parts.map((p) => partKey(partFromPayload(p)));
    reasonOf(ctx, payload.why, 'the reason of the repair');
    const j = journalOf(store.dir);
    if (!j || j.unreadable || j.plan !== plan || j.state !== 'done') fail('STALE', 'there is no finished repair of this plan where the store lies. A repair is refused without a plan and with a plan made before the last change: make a plan (orchard repair plan) and run it (orchard repair PLAN --yes) on the machine of the store');
    if (JSON.stringify(j.parts) !== JSON.stringify(parts)) fail('STALE', 'the repair names other parts than its plan carried out');
    if (JSON.stringify(j.endsAfter) !== JSON.stringify(endsOf(store))) fail('STALE', 'the store changed since the repair was carried out; make a new plan');
    const records = Boolean(j.records);
    const rows = parts.filter((k) => /^(row|log-end|map):/.test(k)).length;
    const from = [...new Set((j.from || []).filter((w) => typeof w === 'string' && /^[a-z][a-z-]{0,20}$/.test(w)))].slice(0, 20);
    const alerts = records || rows ? [{ kind: 'repair-records', to: TO_TOP }] : [];
    const about = { plan, parts: parts.length, contents: Array.isArray(j.contents) ? j.contents.length : 0, rows, records, derived: Boolean(j.derived), from };
    return { about, alerts, result: { plan, parts: parts.length, records } };
  },
});

// Who signs a part as lost (point 7), judged as truth/registry.mjs judges an act of two
// admins: "two different admins" are two admins who are not the owner; the owner alone
// while fewer than two admins exist (the weaker mode); the owner and one admin who is
// another person (never silent). Returns the way: 'two-admins' | 'owner-alone' | 'owner-and-admin'.
function whoSigns(ctx) {
  const register = ctx.register;
  const people = ctx.signers.map((id) => register.get(id));
  if (people.some((k) => !k || k.revoked || k.kind !== 'person')) fail('NOT_ALLOWED', 'a part is signed as lost by persons, each with their own key');
  const ownerSigned = ctx.signers.includes(register.owner);
  const ownerPerson = register.get(register.owner).person;
  const admins = new Set(people.filter((k) => k.roles.includes('admin')).map((k) => k.person));
  const otherAdmins = [...admins].filter((p) => p !== ownerPerson).length;
  if (otherAdmins >= 2) return 'two-admins';
  if (ownerSigned && register.admins().size < 2) return 'owner-alone';
  if (ownerSigned && otherAdmins >= 1) return 'owner-and-admin';
  return fail('NEVER_AUTOMATIC', 'a part is signed as lost by two different admins (with the owner as the only admin, by the owner alone): give the key of the second admin with --also');
}

// repair-lost (points 7 and 10).
export const repairLost = defineAct('repair-lost', {
  log: 'repair',
  fields: ['part', 'why'],
  admin: 'repair-lost',
  run(ctx) {
    const { store, payload } = ctx;
    noClone(store, 'a part signed as lost');
    const part = partFromPayload(payload.part);
    const key = partKey(part);
    if (isLost(store, key)) fail('EXISTS', `the part ${key} was signed as lost already`);
    const hold = holdOf(store.dir);
    if (!hold || !hold.parts.includes(key)) fail('UNKNOWN', `the part ${key} is not on the list of damaged parts with no proven copy. A part is signed as lost only when a repair found no proven copy of it: run "orchard repair plan" and "orchard repair" first`);
    const way = whoSigns(ctx);
    reasonOf(ctx, payload.why, 'the reason the part is lost');
    const alerts = [{ kind: 'part-lost', to: TO_TOP }];
    if (way !== 'two-admins') alerts.push({ kind: `lost-${way}`, to: TO_TOP });
    const lineName = part.kind === 'map' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(part.key) ? part.key : undefined;
    const about = { part: part.kind, id: part.id, log: part.log, row: part.row, ref: lineName, way };
    return { about, alerts, result: { part: key, way } };
  },
});
