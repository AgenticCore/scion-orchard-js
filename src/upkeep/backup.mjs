// Backup and restore.
//
// A backup is a store folder of its own, plus a list of its files with their hashes
// (backup.json, "backup" format 1). It is taken while the store is in use, it is verified
// before it counts, and it never goes over anything: it is written into a new folder beside
// the target and renamed into place only when it checks.
//
// What is copied, and nothing else (a list of what is allowed, never "everything but"):
//   store.json, records.sqlite, files/packs/p<number>.pack, files/packs/next,
//   files/packs/removed.list, and the sealed copies vault/<content id>.sealed.
// The worked-out data (derived.sqlite) is not copied: it is built again from the truth. The
// index of the pack files is built again from the packs in the copy. The marks of open
// writers are not copied. A private key never lives in a store folder; and whatever else
// lies there (a key file put there by mistake) is not on the list, so it is never copied.
//
// Hidden content stays hidden: its plain bytes are not in the store, so they are not in the
// copy; its sealed copy is (vault/), and only an admin's vault key opens it. When the store
// hides, purges or drops a secret while the copy is made, the copy is made again: a backup
// that is finished never holds what the store had hidden by then.
//
// A consistent copy while writers go on:
//   1. The records, first. THE STORE OFFERS NO METHOD FOR A CONSISTENT COPY OF ITS RECORDS
//      (records.copyInto(file), which the SQLite backend
//      would do with "VACUUM INTO"). It is used when the store has it. Until then the file
//      and its write-ahead file are copied, as they lie, inside one fixed view of the records
//      (records.snapshot): while a reader holds a view, SQLite does not write over the pages
//      that view needs, and does not start its write-ahead file again, so the two files
//      together give one state that was committed (at that view or after it). This rests on
//      how SQLite keeps its write-ahead file; the checks below are what make it safe to rely on.
//   2. The file store, after the records: everything the copied records name was in the
//      packs before (a landing writes its contents first). Pack files only grow; bytes
//      after their last seal are cut off by the copy's own index. A removal while the packs
//      are copied (the list of removed objects grew) or a pack that went away: copied again.
//   3. The copy is opened for writing once, by itself (its records are folded into one file,
//      the index of its packs is built, a removal that was under way is finished in it), and
//      then checked: verify, deep (every content the changes name reads back), the leak
//      detector, every log of the copy is the start of the same log of the store, and nothing
//      the store has hidden or purged by now is readable in it. Not good: made again, up to a
//      number of tries and a time limit.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fail } from '../base/errors.mjs';
import { grayQueue, secretDropped } from '../truth/gray.mjs';
import { findLeaks } from '../truth/leaks.mjs';
import { openStore } from '../truth/store.mjs';
import { vaultFileOf, vaultFiles } from '../truth/vault.mjs';
import { verifyStore } from '../truth/verify.mjs';
import { copyFile, emptyOrAbsent, hashFile, removeFolder, renameFolder, syncFolder, walkFiles } from './disk.mjs';

export const BACKUP_FORMAT = 1;
export const BACKUP_FILE = 'backup.json';
const KIND = 'scion-orchard backup';
// The only files a backup holds (besides backup.json).
const ALLOWED = [/^store\.json$/, /^records\.sqlite$/, /^files\/index\.sqlite$/, /^files\/packs\/p\d{6}\.pack$/, /^files\/packs\/next$/, /^files\/packs\/removed\.list$/, /^vault\/f_[0-9a-f]{64}\.sealed$/];
const allowed = (rel) => ALLOWED.some((re) => re.test(rel));
const PACK_RE = /^p\d{6}\.pack$/;

function readStoreJson(dir) {
  let info;
  try {
    info = JSON.parse(fs.readFileSync(path.join(dir, 'store.json'), 'utf8'));
  } catch {
    fail('NO_STORE', `there is no readable store.json in ${dir}; give the folder of a store`);
  }
  // The copy knows the files of the two built-in backends only.
  if (info.records !== 'sqlite' || info.files !== 'packs') fail('USAGE', `this store keeps its records in "${info.records}" and its files in "${info.files}"; a backup is made here only of the built-in backends (sqlite, packs). Use the backup of that storage system`);
  return info;
}

// Step 1: the records. Returns how they were copied.
function copyRecords(store, tmp, deadline) {
  const target = path.join(tmp, 'records.sqlite');
  // MISSING METHOD: a consistent copy of the records by the backend.
  if (typeof store.records.copyInto === 'function') {
    store.records.copyInto(target);
    return 'copy-into';
  }
  const from = path.join(store.dir, 'records.sqlite');
  store.records.snapshot(() => {
    // SQLite takes the reader's lock at the first read of a view, not at its beginning.
    store.records.head('genesis');
    copyFile(from, target, { deadline, sqlite: true });
    if (fs.existsSync(`${from}-wal`)) copyFile(`${from}-wal`, `${target}-wal`, { deadline });
  });
  return 'file-copy-in-one-view';
}

// Step 2: the file store. Returns null, or why it must be copied again.
function copyPacks(store, tmp, deadline) {
  const from = path.join(store.dir, 'files', 'packs');
  const to = path.join(tmp, 'files', 'packs');
  fs.mkdirSync(to, { recursive: true });
  const removedList = path.join(from, 'removed.list');
  const sizeOfList = () => (fs.existsSync(removedList) ? fs.statSync(removedList).size : -1);
  const before = sizeOfList();
  for (const name of fs.readdirSync(from).filter((n) => PACK_RE.test(n)).sort()) {
    try {
      copyFile(path.join(from, name), path.join(to, name), { deadline });
    } catch (err) {
      if (err.code === 'ENOENT') return `the pack ${name} was rewritten while it was copied`;
      throw err;
    }
  }
  if (fs.existsSync(path.join(from, 'next'))) copyFile(path.join(from, 'next'), path.join(to, 'next'), { deadline });
  if (before >= 0) copyFile(removedList, path.join(to, 'removed.list'), { deadline });
  if (sizeOfList() !== before) return 'contents were taken out of the store while its files were copied';
  return null;
}

// The sealed copies of hidden content. Only whole ones (a half-written one is no copy yet),
// and only under the name of a sealed copy of a content: whatever else lies in the vault
// folder is not on the list of what a backup holds, so it is not copied (it would stop
// every backup).
function copyVault(store, tmp, deadline) {
  let n = 0;
  for (const f of vaultFiles(store)) {
    if (!f.content || f.tmp !== null || !allowed(`vault/${f.name}`)) continue;
    fs.mkdirSync(path.join(tmp, 'vault'), { recursive: true });
    try {
      copyFile(f.file, path.join(tmp, 'vault', f.name), { deadline });
      n += 1;
    } catch (err) {
      if (err.code !== 'ENOENT') throw err; // purged meanwhile: it is not copied
    }
  }
  return n;
}

// The ends of the logs of a store: [[log, rows, chain in hex]], by name.
const headsOf = (s) =>
  s.records
    .logs()
    .sort()
    .map((log) => {
      const h = s.records.head(log);
      return [log, h.seq, Buffer.from(h.chain).toString('hex')];
    });

// What a check of the copy found, in words. live: the store the copy was made of (null for a
// backup that is checked by itself).
//   problems: the copy is not whole (verify, the leak detector, another store)
//   moved:    the copy is whole, but the store did something meanwhile that the copy must
//             not miss (a hide, a purge, a dropped secret); or the copy is no state of it
// Returns { problems, moved, counts, notes, heads }.
function checkCopy(copy, live, storeId) {
  const problems = [];
  const moved = [];
  if (copy.id !== storeId) problems.push('the copy is of another store');
  const v = verifyStore(copy, { deep: true });
  for (const p of v.problems) problems.push(`verify: ${p}`);
  if (live) {
    // Every log of the copy is the start of the same log of the store.
    for (const log of copy.records.logs()) {
      const head = copy.records.head(log);
      const there = live.records.at(log, head.seq);
      if (head.seq > 0 && (!there || Buffer.compare(there.chain, head.chain) !== 0)) moved.push(`the log "${log}" of the copy is not a state of the store`);
    }
    // Nothing the store has hidden or purged by now, and no secret two admins dropped, is
    // readable in the copy.
    for (const e of grayQueue(live)) {
      if (copy.content.state(e.content) === 'present') moved.push(`the content ${e.content} was hidden while the copy was made`);
      if (e.state === 'purged' && fs.existsSync(vaultFileOf(copy, e.content))) moved.push(`the content ${e.content} was purged while the copy was made`);
    }
    for (let after = 0; ; ) {
      const rows = live.records.range('secrets', after, 500);
      if (!rows.length) break;
      for (const row of rows) {
        after = row.seq;
        if (copy.records.get('seals', String(row.seq)) && secretDropped(live, row.seq)) moved.push(`the sealed value of secret ${row.seq} was dropped while the copy was made`);
      }
    }
  }
  const l = findLeaks(copy);
  for (const x of l.leaks) problems.push(`leak: ${x.where}: ${x.what}`);
  return { problems, moved, counts: v.counts, notes: l.notes.length, heads: headsOf(copy) };
}

// Takes away what a writable open of the copy leaves behind and what is no part of a backup.
function tidyCopy(tmp) {
  for (const name of ['derived.sqlite', 'derived.sqlite-wal', 'derived.sqlite-shm', 'records.sqlite-shm', path.join('files', 'index.sqlite-shm')]) fs.rmSync(path.join(tmp, name), { force: true });
  for (const name of ['records.sqlite-wal', path.join('files', 'index.sqlite-wal')]) {
    const f = path.join(tmp, name);
    if (fs.existsSync(f) && fs.statSync(f).size === 0) fs.rmSync(f, { force: true });
  }
  try {
    fs.rmdirSync(path.join(tmp, 'open'));
  } catch {
    // not there, or not empty: the list below says so
  }
}

// The list of the files of a backup folder: [{ path, size, sha256 }].
function listOf(dir) {
  return walkFiles(dir)
    .filter((f) => f.rel !== BACKUP_FILE)
    .map((f) => {
      if (f.link) fail('DAMAGED', `${f.rel} in ${dir} is a link; a backup holds plain files only. Make the backup again`);
      return { path: f.rel, ...hashFile(f.full) };
    });
}

// Makes a backup of an open store into dest (a new or empty folder).
//   opts: { now, timeLimitMs (default 30 minutes), tries (default 5) }
// The sealed copies of hidden content are always in the backup: without them a backup could
// not be restored into a store that verifies (a hidden content without its sealed copy is
// what only a purge by two admins may leave), and a restore would be a purge by nobody.
// Returns { dir, store, time, files, bytes, tries, records: how they were copied, counts, vault, says }.
export function backupStore(store, dest, { now = Date.now(), timeLimitMs = 30 * 60000, tries = 5 } = {}) {
  const info = readStoreJson(store.dir);
  if (info.id !== store.id) fail('DAMAGED', 'store.json does not name the store that is open; open the store from its own folder and try again');
  if (store.damaged) fail('DAMAGED', `the store did not verify after a writer died: ${store.damaged[0]}. A backup of a damaged store is not made; restore it from an older backup`);
  const target = path.resolve(dest);
  const home = path.resolve(store.dir);
  if (target === home || target.startsWith(home + path.sep) || home.startsWith(target + path.sep)) fail('USAGE', 'a backup goes into a folder outside the store folder; give another folder');
  const there = emptyOrAbsent(target, 'a backup');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const deadline = Date.now() + timeLimitMs;
  const why = [];
  let lastWhole = null;
  for (let attempt = 1; attempt <= tries; attempt++) {
    if (Date.now() > deadline) break;
    const tmp = `${target}.part-${process.pid}-${randomBytes(4).toString('hex')}`;
    fs.mkdirSync(tmp);
    let done = false;
    try {
      copyFile(path.join(store.dir, 'store.json'), path.join(tmp, 'store.json'), { deadline });
      const how = copyRecords(store, tmp, deadline);
      const changed = copyPacks(store, tmp, deadline);
      if (changed) {
        why.push(changed);
        continue;
      }
      const sealed = copyVault(store, tmp, deadline);
      // 3. Folded and checked by itself.
      openStore(tmp, { sync: 'full' }).close();
      tidyCopy(tmp);
      if (fs.existsSync(path.join(tmp, 'records.sqlite-wal'))) {
        why.push('the records of the copy could not be folded into one file');
        continue;
      }
      const copy = openStore(tmp, { readOnly: true, immutable: true });
      let check;
      try {
        check = checkCopy(copy, store, store.id);
      } finally {
        copy.close();
      }
      tidyCopy(tmp);
      if (check.problems.length) {
        why.push(check.problems[0]);
        // The same problem twice: it is in the store itself, not in the moment of the copy.
        if (lastWhole === check.problems[0]) fail('DAMAGED', `the backup does not check, twice for the same reason: ${check.problems[0]}. Run verify on the store`, { problems: check.problems.slice(0, 20) });
        lastWhole = check.problems[0];
        continue;
      }
      if (check.moved.length) {
        why.push(check.moved[0]);
        continue;
      }
      // The list of the files, with their hashes, and the heads of the logs.
      const heads = check.heads;
      const files = listOf(tmp);
      const strange = files.filter((f) => !allowed(f.path));
      if (strange.length) fail('FAULT', `the backup holds a file that is no part of one: ${strange[0].path}. Report this; no backup was made`);
      const g = store.genesis;
      const manifest = { format: BACKUP_FORMAT, kind: KIND, store: store.id, name: g.name, cls: g.cls, time: now, records: how, sealed, heads, counts: check.counts, files };
      const mfile = path.join(tmp, BACKUP_FILE);
      const fd = fs.openSync(mfile, 'wx');
      try {
        fs.writeFileSync(fd, `${JSON.stringify(manifest, null, 1)}\n`);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      for (const d of new Set(files.map((f) => path.dirname(path.join(tmp, f.path))))) syncFolder(d);
      syncFolder(tmp);
      if (there) fs.rmdirSync(target);
      renameFolder(tmp, target);
      syncFolder(path.dirname(target));
      done = true;
      const bytes = files.reduce((n, f) => n + f.size, 0);
      return {
        dir: target,
        store: store.id,
        time: now,
        files: files.length,
        bytes,
        tries: attempt,
        records: how,
        counts: check.counts,
        vault: { sealed },
        says: `A backup of "${g.name}" is in ${target}: ${files.length} files, ${bytes} bytes, ${check.counts.changes} changes; it verifies (deep), holds no hidden text, and every log in it is a state of the store${attempt > 1 ? ` (made ${attempt} times: the store changed while it was copied)` : ''}.`,
      };
    } finally {
      if (!done) removeFolder(tmp);
    }
  }
  fail('BUSY', `no backup could be made: the store changed every time while it was copied (${why.slice(-1)[0] || 'the time limit ran out'}). Try again when fewer writers are at work, or give a longer time limit`, { tries: why });
}

// Reads and checks the list of a backup folder: every file on it is there with its size and
// hash, nothing else is there, nothing on it is outside what a backup may hold.
function readManifest(dir) {
  let m;
  try {
    m = JSON.parse(fs.readFileSync(path.join(dir, BACKUP_FILE), 'utf8'));
  } catch {
    fail('DAMAGED', `${dir} holds no readable ${BACKUP_FILE}; it is not a backup. Give the folder of a backup`);
  }
  if (m.kind !== KIND || !Number.isInteger(m.format) || !Array.isArray(m.files) || !Array.isArray(m.heads)) fail('DAMAGED', `${path.join(dir, BACKUP_FILE)} is not the list of a backup; use another backup`);
  if (m.format > BACKUP_FORMAT) fail('BAD_FORMAT', `the backup has format ${m.format}; this program reads up to ${BACKUP_FORMAT}. Use a newer scion-orchard`);
  for (const f of m.files) {
    if (!f || typeof f.path !== 'string' || !allowed(f.path) || !Number.isSafeInteger(f.size) || typeof f.sha256 !== 'string') fail('DAMAGED', `the list of the backup names a file that is no part of a backup (${String(f && f.path).slice(0, 100)}); it was changed after it was made. Use another backup`);
  }
  return m;
}

function checkFiles(dir, m) {
  const want = new Map(m.files.map((f) => [f.path, f]));
  const have = walkFiles(dir).filter((f) => f.rel !== BACKUP_FILE);
  for (const f of have) {
    if (!want.has(f.rel)) fail('DAMAGED', `the backup holds ${f.rel}, which is not on its list; it was changed after it was made. Use another backup`);
    if (f.link) fail('DAMAGED', `${f.rel} in the backup is a link; it was changed after it was made. Use another backup`);
  }
  for (const f of m.files) {
    const full = path.join(dir, ...f.path.split('/'));
    if (!fs.existsSync(full)) fail('DAMAGED', `${f.path} of the backup is missing; use another backup`);
    const h = hashFile(full);
    if (h.size !== f.size || h.sha256 !== f.sha256) fail('DAMAGED', `${f.path} of the backup is not what was written (its hash differs); use another backup`);
  }
}

// Checks a backup folder where it lies, and changes nothing in it.
// Returns { ok: true, store, time, files, counts, says } or refuses with DAMAGED.
export function checkBackup(dir) {
  const m = readManifest(dir);
  checkFiles(dir, m);
  const copy = openStore(dir, { readOnly: true, immutable: true });
  try {
    const check = checkCopy(copy, null, m.store);
    if (JSON.stringify(check.heads) !== JSON.stringify(m.heads)) check.problems.push('the logs of the backup do not end as its list says');
    if (check.problems.length) fail('DAMAGED', `the backup does not check: ${check.problems[0]}. Use another backup`, { problems: check.problems.slice(0, 20) });
    return { ok: true, store: m.store, time: m.time, files: m.files.length, counts: check.counts, says: `The backup of "${m.name}" made at ${m.time} is whole: every file has its hash, it verifies (deep) and holds no hidden text.` };
  } finally {
    copy.close();
  }
}

// Puts a backup into a new or empty folder, and checks it there. It never writes over a
// store or into a folder that holds anything. A restore that does not check is taken away
// again, whole.
//   opts: { timeLimitMs (default 30 minutes) }
// Returns { dir, store, time, files, counts, says }.
export function restoreBackup(backupDir, targetDir, { timeLimitMs = 30 * 60000 } = {}) {
  const from = path.resolve(backupDir);
  const target = path.resolve(targetDir);
  if (target === from || target.startsWith(from + path.sep)) fail('USAGE', 'a backup is restored into a folder outside the backup; give another folder');
  const m = readManifest(from);
  checkFiles(from, m);
  const there = emptyOrAbsent(target, 'a restore');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const deadline = Date.now() + timeLimitMs;
  const tmp = `${target}.restore-${process.pid}-${randomBytes(4).toString('hex')}`;
  fs.mkdirSync(tmp);
  let done = false;
  try {
    // The list names files only. The folder of the pack files is there also when it holds
    // no pack yet (a store with no content): without it the store does not open.
    fs.mkdirSync(path.join(tmp, 'files', 'packs'), { recursive: true });
    for (const f of m.files) {
      const to = path.join(tmp, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      copyFile(path.join(from, ...f.path.split('/')), to, { deadline });
    }
    // The copy is the backup, byte for byte.
    checkFiles(tmp, m);
    const copy = openStore(tmp, { readOnly: true, immutable: true });
    let check;
    try {
      check = checkCopy(copy, null, m.store);
      if (JSON.stringify(check.heads) !== JSON.stringify(m.heads)) check.problems.push('the logs of the restored store do not end as the backup says');
    } finally {
      copy.close();
    }
    if (check.problems.length) fail('DAMAGED', `the restored store does not check, so it was taken away again: ${check.problems[0]}. Use another backup`, { problems: check.problems.slice(0, 20) });
    for (const d of new Set(m.files.map((f) => path.dirname(path.join(tmp, ...f.path.split('/')))))) syncFolder(d);
    syncFolder(tmp);
    if (there) fs.rmdirSync(target);
    renameFolder(tmp, target);
    syncFolder(path.dirname(target));
    done = true;
    return { dir: target, store: m.store, time: m.time, files: m.files.length, counts: check.counts, says: `The backup of "${m.name}" made at ${m.time} is restored in ${target}; it verifies (deep) and holds no hidden text. Open it as a store.` };
  } finally {
    if (!done) removeFolder(tmp);
  }
}
